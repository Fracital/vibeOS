//! Native Rust Windows desktop engine for `vibe-wasm`.
//!
//! Backed directly by `vibe-win` (`NativeWindowsSession`, `dwm_exact`,
//! `explorer_hot`, `cmd_conhost_exact`, and `win_admin_cli_suite::powershell`)
//! for browser clients with 1:1 edition and interactive app parity.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use vibe_win::chrome_transitions_scrollbars::{
	RectI32 as SbRectI32, ScrollbarMetrics, ScrollbarOrientation, ScrollbarPolicy,
	ScrollbarVisibility, WinScrollbarState, WindowsEdition as ScrollbarEdition,
	compute_scrollbar_visibility, render_scrollbar_corner_rgba32, render_scrollbar_rgba32,
};
use vibe_win::cmd_conhost_exact::CmdRuntime;
use vibe_win::dwm_exact::{
	BlurScratch, ButtonState, CGlassColorizationParameters, CaptionButtonStates, DwmStyle,
	FrameMetrics, GaussianBlurScratch, Rect, Rgba8, Surface, WIN7_TASKBAR_HEIGHT,
	Win7AeroSpriteAtlas, Win7FrameMetrics, Win7TaskbarButton, Win7TaskbarSpec, Win7WindowSpec,
	WindowFrameSpec, compute_win7_taskbar_metrics, gaussian_blur_2pass_dirty, render_win7_taskbar,
	render_win7_udwm_window_with_sprites, render_window_frame, shade_win7_glass_pixel,
};
use vibe_win::explorer_hot::{ExplorerEdition, Rect as HotRect, StartHotController};
use vibe_win::luna_exact::{
	LunaColorScheme, LunaPart, LunaPartState, LunaThemeEngine, Rgb as LunaRgb,
};
use vibe_win::native_win_host::{NativeWindowsSession, WindowsEdition};
use vibe_win::vbs2_snapshot::{
	VBS2_HEAP_FLAG_DIRTY, VBS2_HEAP_FLAG_FIRST_PARTY, VBS2_REGION_SHELL_DESKTOP,
	Vbs2EditionMeta, Vbs2FontSmoothingMode, Vbs2HeapRegion, Vbs2HotResumeApp,
	Vbs2ShellHandles, Vbs2Snapshot, Vbs2WindowRecord, decode_vbs2_raw, edition_id_from_slug,
	encode_vbs2_raw,
};
use vibe_win::ported::bash::BashSession;
use vibe_win::ported::cli_sys_tools::{
	self, ProcessSample, ProcessState, SystemTelemetrySnapshot, VmSpecs,
	WindowsEdition as CliToolsEdition,
};
use vibe_win::ported::control_panel::{
	self, ControlPanelAction, ControlPanelEdition, ControlPanelState, Rect as CpRect,
};
use vibe_win::ported::display_personalization::{
	self, DisplayChangeAction, DisplayEdition, DisplayPersonalizationState,
	DisplaySettingsSnapshot,
};
use vibe_win::ported::dwm_snap_anim;
use vibe_win::ported::edition_app_variants::calc_variants::{
	self, CalcEdition, HistoryPanelHit, IDC_HISTORY_TOGGLE, compute_calc_history_panel_layout,
	compute_calc_layout, render_calc_variant_with_history_rgba32,
};
use vibe_win::full_app_catalog::{
	CatalogLaunchDispatch, lookup_entry as lookup_catalog_entry,
	resolve_launch as resolve_catalog_launch,
};
use vibe_win::ported::edition_app_variants::notepad_wordpad_variants::{
	NotepadEdition, compute_notepad_layout, format_notepad_status_bar, render_notepad_variant_rgba32,
};
use vibe_win::ported::edition_app_variants::paint_variants::{
	CLASSIC_PAINT_TOOLS, PaintEdition, compute_paint_layout, render_paint_variant_rgba32,
};
use vibe_win::ported::edition_app_variants::{Rect as VariantRect, Rgba as VariantRgba};
use vibe_win::ported::explorer::window_chrome::{
	ExplorerEra, ExplorerHitZone, ExplorerHitZones, ExplorerIconKind, ExplorerIconProvider,
	ExplorerItem, ExplorerNavState, ExplorerViewModel, apply_explorer_hit,
	explorer_entries_for_path, hit_col_divider, hit_test_explorer,
	render_explorer_window_with_icons_rgba32, sort_explorer_items,
};
use vibe_win::ported::help_support::{self, HelpEdition, HelpKey, HelpSupportState};
use vibe_win::ported::iexplore_edge::{self, BrowserAction, BrowserEdition, BrowserSession};
use vibe_win::ported::inline_rename::{
	InlineRenameEditor, KeyModifiers as RenameKeyModifiers, RenameDrawCall, RenameOutcome,
	RenameRect, RenameThemeEra, VK_A, VK_BACK, VK_C, VK_DELETE, VK_END, VK_ESCAPE, VK_HOME,
	VK_LEFT, VK_RETURN, VK_RIGHT, VK_V, VK_X,
};
use vibe_win::ported::modern_context_menu::{
	self, ContextMenuModel, ContextMenuState as ModernContextMenuState, ContextMenuTarget,
	ContextTarget, MenuEra, MenuEvent as ModernMenuEvent, MenuIcon as ModernMenuIcon,
	MenuItem as ModernMenuItem, build_context_menu_for_target, default_win11_quick_actions,
};
use vibe_win::ported::rounded_corners_sdf::{
	self, CornerRadii as SdfCornerRadii, Rect as SdfRect, Rgba as SdfRgba,
};
use vibe_win::ported::shell_dialogs::{
	self, DialogEra, RunDialogEvent, RunDialogOutcome, RunDialogState, RunKey,
	WindowsEdition as ShellDialogEdition, WinverDialogEvent, WinverDialogOutcome,
	WinverDialogState, WinverKey,
};
use vibe_win::ported::start_menu_exact::animations::{StartMenuAnimState, StartMenuEra};
use vibe_win::ported::start_menu_exact::profile_menu::{
	self, ProfileMenuAction, ProfileMenuEra, ProfileMenuLayout, ProfileMenuState,
};
use vibe_win::ported::start_menu_exact::{
	self, ClassicEdition as StartClassicEdition, Rect as StartRect, Rgba as StartRgba,
};
use vibe_win::ported::taskmgr::editions::{
	EraTab, EraTaskMgrAction, EraTaskMgrState, TaskMgrEra, render_era_taskmgr_rgba32,
};
use vibe_win::ported::text_render::{
	self as ported_text_render, TextStyle as PortedTextStyle, WindowsFontSmoothingMode,
};
use vibe_win::ported::tray_flyouts::calendar::{
	self, CalendarFlyoutState, TrayFlyoutEra as CalendarFlyoutEra,
};
use vibe_win::ported::tray_flyouts::icon_resample::{
	Rect as ResampleRect, blit_rgba_bilinear_premul, place_context_menu_rect,
};
use vibe_win::ported::tray_flyouts::network::{
	self, NetworkEra, NetworkFlyoutAction, NetworkFlyoutState,
};
use vibe_win::ported::tray_flyouts::volume_mixer::{self, VolumeEra, VolumeFlyoutState};
use vibe_win::ported::wordpad_regedit::{
	self, DwordBase, ParagraphAlignment as PortedParagraphAlignment,
	RegEditState as PortedRegEditState, RegValueKind as PortedRegValueKind, RulerTickKind,
	ValueEditorModal, WordPadChromeMode, WordPadState as PortedWordPadState,
	REGEDIT_LIST_COLUMNS, REGEDIT_MENUBAR,
};
use vibe_win::recomp::app_launcher::{RecompAppId, RecompAppInstance};
use vibe_win::recomp::DialogBaseUnits;
use vibe_win::recomp::applets::{
	win2k_freecell::Win2kFreeCellRecomp,
	win2k_games::Win2kSolRecomp,
	win2k_winmine::Win2kWinmineRecomp,
	winxp_charmap::WinXpCharmap,
	winxp_mplay32::WinXpMPlay32Recomp,
	winxp_mshearts::WinXpMsHeartsRecomp,
	winxp_osk::WinXpOskRecomp,
	winxp_sndvol32::WinXpSndVol32Recomp,
	winxp_spider::WinXpSpiderRecomp,
};
use vibe_win::recomp::gaps::comdlg32_choose_font::{
	ChooseFontDialog, ChooseFontOutcome, ChooseFontW, LogFontW,
};
use vibe_win::recomp::gaps::comdlg32_file_open_save::{
	self as comdlg32_fs, Comdlg32Session, DialogOutcome as FileDialogOutcome, ExplorerFileDialog,
	FileDialogKind,
};
use vibe_win::recomp::uxtheme::{NineSliceBitmap, SizingMargins, ThemeRect, draw_9slice_rgba32};
use vibe_win::win_admin_cli_suite::AdminEnv;
use vibe_win::win_admin_cli_suite::powershell::run_powershell;
use vibe_win::win_inbox_apps_extra::regedit::{
	RegFindOptions, RegMatchKind, RegValue, RegeditApp, RegistryHive,
};
use vibe_win::win10_11_modern_shell_exact::{
	ShellAppIcon, ShellThemeMode, TaskbarAppItem, TaskbarAppState, Win10StartHit,
	Win10StartMenuState, Win10StartRailItem, Win11StartHit, Win11StartMenuState,
	Win11TaskbarAlignment, Win11TaskbarConfig, Win11TaskbarHit, compute_win10_start_layout,
	compute_win11_start_layout, compute_win11_taskbar_layout, hit_test_win10_start,
	hit_test_win11_start, hit_test_win11_taskbar, render_win10_start_rgba32,
	render_win11_start_rgba32, render_win11_taskbar_rgba32,
};
use vibe_win::win81_metro_exact::{
	Win81CaptionButtonState, Win81StartHit, Win81StartScreen, Win81WindowFrameParams,
	render_win81_start_screen_rgba32, render_win81_window_frame_rgba32, win81_caption_button_rects,
	win81_client_rect,
};

const DEFAULT_WIDTH: u32 = 1024;
const DEFAULT_HEIGHT: u32 = 768;
const MIN_DIM: u32 = 320;
const MAX_DIM: u32 = 2560;
const DEFAULT_USER_NAME: &str = "Darcy Reed";
const DTT_GLOWSIZE: i32 = 12;

const ICON_ID_COMPUTER: u32 = 0;
#[allow(dead_code)]
const ICON_ID_RECYCLE_BIN: u32 = 1;
const ICON_ID_CMD: u32 = 2;
const ICON_ID_NOTEPAD: u32 = 3;
const ICON_ID_EXPLORER: u32 = 4;
const ICON_ID_FOLDER: u32 = 5;
const ICON_ID_CONTROL_PANEL: u32 = 6;
const ICON_ID_NETWORK: u32 = 7;
const ICON_ID_CALC: u32 = 8;
const ICON_ID_MSPAINT: u32 = 9;
const ICON_ID_TASKMGR: u32 = 10;
const ICON_ID_BROWSER: u32 = 11;
const ICON_ID_RUN: u32 = 12;
const ICON_ID_HELP: u32 = 13;
#[allow(dead_code)]
const ICON_ID_SEARCH: u32 = 14;
#[allow(dead_code)]
const ICON_ID_FAVORITES: u32 = 15;
const ICON_ID_LIBRARIES: u32 = 16;
const ICON_ID_HARD_DISK: u32 = 17;
#[allow(dead_code)]
const ICON_ID_CD_DRIVE: u32 = 18;
#[allow(dead_code)]
const ICON_ID_FLOPPY: u32 = 19;
const ICON_ID_USER_AVATAR: u32 = 20;
const ICON_ID_START_ORB_NORMAL: u32 = 21;
const ICON_ID_START_ORB_HOVER: u32 = 22;
const ICON_ID_START_ORB_PRESSED: u32 = 23;
const ICON_ID_START_FLAG: u32 = 24;
const ICON_ID_ABOUT_BANNER: u32 = 25;
const ICON_ID_POWERSHELL: u32 = 26;
const ICON_ID_AERO_CAP_MIN_NORMAL: u32 = 27;
const ICON_ID_AERO_CAP_MIN_HOVER: u32 = 28;
const ICON_ID_AERO_CAP_MIN_PRESSED: u32 = 29;
const ICON_ID_AERO_CAP_MIN_INACTIVE: u32 = 30;
const ICON_ID_AERO_CAP_MAX_NORMAL: u32 = 31;
const ICON_ID_AERO_CAP_MAX_HOVER: u32 = 32;
const ICON_ID_AERO_CAP_MAX_PRESSED: u32 = 33;
const ICON_ID_AERO_CAP_MAX_INACTIVE: u32 = 34;
const ICON_ID_AERO_CAP_RESTORE_NORMAL: u32 = 35;
const ICON_ID_AERO_CAP_RESTORE_HOVER: u32 = 36;
const ICON_ID_AERO_CAP_RESTORE_PRESSED: u32 = 37;
const ICON_ID_AERO_CAP_RESTORE_INACTIVE: u32 = 38;
const ICON_ID_AERO_CAP_CLOSE_NORMAL: u32 = 39;
const ICON_ID_AERO_CAP_CLOSE_HOVER: u32 = 40;
const ICON_ID_AERO_CAP_CLOSE_PRESSED: u32 = 41;
const ICON_ID_AERO_CAP_CLOSE_INACTIVE: u32 = 42;
const ICON_ID_VSCODE: u32 = 43;
const ICON_ID_CLAUDE: u32 = 44;
const ICON_ID_CURSOR: u32 = 45;
const ICON_ID_OPENCODE: u32 = 46;
const ICON_ID_ANTIGRAVITY: u32 = 47;
const ICON_ID_VESKTOP: u32 = 48;
const ICON_ID_PRISM_LAUNCHER: u32 = 49;
const ICON_ID_NOTEPADPP: u32 = 50;
const ICON_ID_DEVCPP: u32 = 51;
const ICON_ID_IDAFREE: u32 = 52;

pub const MSSTYLES_PART_TASKBAR_BG: u32 = 1;
pub const MSSTYLES_PART_START_BUTTON_NORMAL: u32 = 2;
pub const MSSTYLES_PART_START_BUTTON_HOT: u32 = 3;
pub const MSSTYLES_PART_START_BUTTON_PRESSED: u32 = 4;
pub const MSSTYLES_PART_TRAY_BG: u32 = 5;
pub const MSSTYLES_PART_TASKBAND_BTN_NORMAL: u32 = 6;
pub const MSSTYLES_PART_TASKBAND_BTN_HOT: u32 = 7;
pub const MSSTYLES_PART_TASKBAND_BTN_PRESSED: u32 = 8;
pub const MSSTYLES_PART_PUSHBUTTON_NORMAL: u32 = 9;
pub const MSSTYLES_PART_PUSHBUTTON_HOT: u32 = 10;
pub const MSSTYLES_PART_PUSHBUTTON_PRESSED: u32 = 11;

const WINDOW_ANIM_DURATION_MS: f32 = 150.0;
const TOOLTIP_INITIAL_DELAY_MS: f32 = 650.0;
const TOOLTIP_AUTOPOP_MS: f32 = 5000.0;
const TOOLTIP_HOVER_TOLERANCE_PX: i32 = 4;
const FONT_ATLAS_FIRST_CHAR: u8 = 32;
const FONT_ATLAS_CHAR_COUNT: usize = 95;

fn edition_id_for(edition: WindowsEdition) -> u32 {
	match edition {
		WindowsEdition::Win31 => 0,
		WindowsEdition::Win95 => 1,
		WindowsEdition::Win98 => 2,
		WindowsEdition::WinMe => 3,
		WindowsEdition::WinNt4 => 4,
		WindowsEdition::Win2000 => 5,
		WindowsEdition::WinXp => 6,
		WindowsEdition::WinVista => 7,
		WindowsEdition::Win7 => 8,
		WindowsEdition::Win8 | WindowsEdition::Win81 => 9,
		WindowsEdition::Win10 => 10,
		WindowsEdition::Win11 => 11,
	}
}

fn recomp_app_id_for(app: WasmAppKind) -> Option<RecompAppId> {
	match app {
		WasmAppKind::Explorer => Some(RecompAppId::WinFile),
		WasmAppKind::Calculator => Some(RecompAppId::Calculator),
		WasmAppKind::Notepad => Some(RecompAppId::Notepad),
		WasmAppKind::TaskManager => Some(RecompAppId::TaskManager),
		WasmAppKind::Paint => Some(RecompAppId::Paint),
		WasmAppKind::RegEdit => Some(RecompAppId::RegEdit),
		WasmAppKind::WordPad => Some(RecompAppId::WordPad),
		WasmAppKind::CmdPrompt => Some(RecompAppId::CmdPrompt),
		WasmAppKind::PowerShell => Some(RecompAppId::PowerShell),
		WasmAppKind::ControlPanel => Some(RecompAppId::Settings),
		WasmAppKind::DisplayProperties => Some(RecompAppId::Settings),
		WasmAppKind::FolderOptions => Some(RecompAppId::Settings),
		WasmAppKind::HelpAndSupport => Some(RecompAppId::WinVer),
		WasmAppKind::WinVer => Some(RecompAppId::WinVer),
		WasmAppKind::InternetExplorer => Some(RecompAppId::Edge),
		WasmAppKind::SystemInfo => Some(RecompAppId::DxDiag),
		WasmAppKind::ProgramManager => Some(RecompAppId::ProgMan),
		WasmAppKind::MsDosExecutive => Some(RecompAppId::WinFile),
		WasmAppKind::RunDialog => Some(RecompAppId::CmdPrompt),
		WasmAppKind::RecompApplet(kind) => Some(match kind {
			RecompAppletKind::Winmine => RecompAppId::Minesweeper,
			RecompAppletKind::FreeCell => RecompAppId::FreeCell,
			RecompAppletKind::Solitaire => RecompAppId::Solitaire,
			RecompAppletKind::Spider => RecompAppId::Spider,
			RecompAppletKind::Hearts => RecompAppId::Hearts,
			RecompAppletKind::Charmap => RecompAppId::CharMap,
			RecompAppletKind::SndVol32 => RecompAppId::SndVol32,
			RecompAppletKind::Osk => RecompAppId::Osk,
			RecompAppletKind::MPlay32 => RecompAppId::MPlay32,
		}),
	}
}

fn vab_bundle_id_for(exe_name: &str, edition_id: u32) -> Option<String> {
	if let Some(entry) = lookup_catalog_entry(exe_name, edition_id) {
		if let Some(bundle) = entry.host_bundle_id {
			return Some(bundle.to_string());
		}
		return Some(entry.id.to_string());
	}
	let stem = exe_name
		.trim()
		.rsplit(['\\', '/'])
		.next()
		.unwrap_or("")
		.to_ascii_lowercase();
	let base = stem
		.strip_suffix(".exe")
		.or_else(|| stem.strip_suffix(".cpl"))
		.or_else(|| stem.strip_suffix(".msc"))
		.unwrap_or(&stem);
	if base.is_empty() {
		None
	} else {
		Some(base.to_string())
	}
}

fn user_profile_dir(edition: WindowsEdition) -> &'static str {
	match edition {
		WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
			"C:\\Documents and Settings\\Darcy Reed"
		}
		_ => "C:\\Users\\Darcy Reed",
	}
}

fn users_root_dir(edition: WindowsEdition) -> &'static str {
	match edition {
		WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
			"C:\\Documents and Settings"
		}
		_ => "C:\\Users",
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WallpaperPreset {
	EditionDefault,
	NoneSolid,
	Bliss,
	Win7,
	Win81,
	Win10,
	Win11,
}

impl WallpaperPreset {
	#[cfg(test)]
	const ALL: [WallpaperPreset; 7] = [
		WallpaperPreset::EditionDefault,
		WallpaperPreset::NoneSolid,
		WallpaperPreset::Bliss,
		WallpaperPreset::Win7,
		WallpaperPreset::Win81,
		WallpaperPreset::Win10,
		WallpaperPreset::Win11,
	];

	fn id(self) -> u32 {
		match self {
			Self::EditionDefault => 0,
			Self::NoneSolid => 1,
			Self::Bliss => 2,
			Self::Win7 => 3,
			Self::Win81 => 4,
			Self::Win10 => 5,
			Self::Win11 => 6,
		}
	}

	#[cfg(test)]
	fn label(self) -> &'static str {
		match self {
			Self::EditionDefault => "Default Windows",
			Self::NoneSolid => "(None)",
			Self::Bliss => "Bliss",
			Self::Win7 => "Windows 7",
			Self::Win81 => "Windows 8.1",
			Self::Win10 => "Windows 10",
			Self::Win11 => "Windows 11",
		}
	}

	#[allow(dead_code)]
	fn preview_color(self, edition: WindowsEdition) -> Rgba8 {
		match self {
			Self::EditionDefault => Rgba8::new(0x28, 0x76, 0xB8, 0xFF),
			Self::NoneSolid => solid_desktop_color(edition),
			Self::Bliss => Rgba8::new(0x4C, 0xA8, 0x38, 0xFF),
			Self::Win7 => Rgba8::new(0x1E, 0x82, 0xCC, 0xFF),
			Self::Win81 => Rgba8::new(0x14, 0x72, 0xB8, 0xFF),
			Self::Win10 => Rgba8::new(0x00, 0x4E, 0x98, 0xFF),
			Self::Win11 => Rgba8::new(0x1A, 0x5C, 0xB8, 0xFF),
		}
	}
}

fn solid_desktop_color(edition: WindowsEdition) -> Rgba8 {
	match edition {
		WindowsEdition::Win31
		| WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4 => Rgba8::new(0x00, 0x80, 0x80, 0xFF),
		WindowsEdition::Win2000 => Rgba8::new(0x3A, 0x6E, 0xA5, 0xFF),
		_ => Rgba8::new(0x00, 0x00, 0x00, 0xFF),
	}
}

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
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4,
			_,
		) => Surface::new(width, height, Rgba8::new(0x00, 0x80, 0x80, 0xFF)),
		(WindowsEdition::Win98 | WindowsEdition::Win2000, _) => {
			Surface::new(width, height, Rgba8::new(0x55, 0xAA, 0xAA, 0xFF))
		}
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

fn build_wallpaper_with_preset(
	edition: WindowsEdition,
	sub: ClassicSubEdition,
	preset: WallpaperPreset,
	width: u32,
	height: u32,
) -> Surface {
	match preset {
		WallpaperPreset::EditionDefault => build_wallpaper(edition, sub, width, height),
		WallpaperPreset::NoneSolid => Surface::new(width, height, solid_desktop_color(edition)),
		WallpaperPreset::Bliss => build_wallpaper(WindowsEdition::WinXp, ClassicSubEdition::None, width, height),
		WallpaperPreset::Win7 => build_wallpaper(WindowsEdition::Win7, ClassicSubEdition::None, width, height),
		WallpaperPreset::Win81 => build_wallpaper(WindowsEdition::Win81, ClassicSubEdition::None, width, height),
		WallpaperPreset::Win10 => build_wallpaper(WindowsEdition::Win10, ClassicSubEdition::None, width, height),
		WallpaperPreset::Win11 => build_wallpaper(WindowsEdition::Win11, ClassicSubEdition::None, width, height),
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecompAppletKind {
	Winmine,
	FreeCell,
	Solitaire,
	Spider,
	Hearts,
	Charmap,
	SndVol32,
	Osk,
	MPlay32,
}

impl RecompAppletKind {
	fn title(self) -> &'static str {
		match self {
			Self::Winmine => "Minesweeper",
			Self::FreeCell => "FreeCell",
			Self::Solitaire => "Solitaire",
			Self::Spider => "Spider Solitaire",
			Self::Hearts => "The Microsoft Hearts Network",
			Self::Charmap => "Character Map",
			Self::SndVol32 => "Volume Control",
			Self::Osk => "On-Screen Keyboard",
			Self::MPlay32 => "Media Player",
		}
	}

	fn exe_name(self) -> &'static str {
		match self {
			Self::Winmine => "winmine.exe",
			Self::FreeCell => "freecell.exe",
			Self::Solitaire => "sol.exe",
			Self::Spider => "spider.exe",
			Self::Hearts => "mshearts.exe",
			Self::Charmap => "charmap.exe",
			Self::SndVol32 => "sndvol32.exe",
			Self::Osk => "osk.exe",
			Self::MPlay32 => "mplay32.exe",
		}
	}

	fn tag(self) -> &'static str {
		match self {
			Self::Winmine => "winmine",
			Self::FreeCell => "freecell",
			Self::Solitaire => "sol",
			Self::Spider => "spider",
			Self::Hearts => "mshearts",
			Self::Charmap => "charmap",
			Self::SndVol32 => "sndvol32",
			Self::Osk => "osk",
			Self::MPlay32 => "mplay32",
		}
	}

	fn default_size(self) -> (i32, i32) {
		match self {
			Self::Winmine => (280, 320),
			Self::FreeCell => (640, 460),
			Self::Solitaire => (620, 440),
			Self::Spider => (680, 480),
			Self::Hearts => (600, 440),
			Self::Charmap => (520, 400),
			Self::SndVol32 => (460, 280),
			Self::Osk => (560, 240),
			Self::MPlay32 => (420, 220),
		}
	}
}

#[derive(Clone, Debug)]
enum RecompAppletInstance {
	Winmine(Win2kWinmineRecomp),
	FreeCell(Win2kFreeCellRecomp),
	Solitaire(Win2kSolRecomp),
	Spider(WinXpSpiderRecomp),
	Hearts(WinXpMsHeartsRecomp),
	Charmap(WinXpCharmap),
	SndVol32(WinXpSndVol32Recomp),
	Osk(WinXpOskRecomp),
	MPlay32(WinXpMPlay32Recomp),
}

impl RecompAppletInstance {
	fn new(kind: RecompAppletKind, root_hwnd: u32) -> Self {
		match kind {
			RecompAppletKind::Winmine => Self::Winmine(Win2kWinmineRecomp::default()),
			RecompAppletKind::FreeCell => Self::FreeCell(Win2kFreeCellRecomp::new(root_hwnd)),
			RecompAppletKind::Solitaire => Self::Solitaire(Win2kSolRecomp::new(root_hwnd)),
			RecompAppletKind::Spider => Self::Spider(WinXpSpiderRecomp::new(root_hwnd)),
			RecompAppletKind::Hearts => Self::Hearts(WinXpMsHeartsRecomp::new(root_hwnd)),
			RecompAppletKind::Charmap => Self::Charmap(WinXpCharmap::new()),
			RecompAppletKind::SndVol32 => Self::SndVol32(WinXpSndVol32Recomp::default()),
			RecompAppletKind::Osk => Self::Osk(WinXpOskRecomp::new(root_hwnd)),
			RecompAppletKind::MPlay32 => Self::MPlay32(WinXpMPlay32Recomp::default()),
		}
	}

	fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
		match self {
			Self::Winmine(a) => a.render_rgba32(width, height),
			Self::FreeCell(a) => a.render_rgba32(width, height),
			Self::Solitaire(a) => a.render_rgba32(width, height),
			Self::Spider(a) => a.render_rgba32(width, height),
			Self::Hearts(a) => a.render_rgba32(width, height),
			Self::Charmap(a) => a.render_rgba32(width, height),
			Self::SndVol32(a) => a.render_rgba32(width, height),
			Self::Osk(a) => a.render_rgba32(width, height),
			Self::MPlay32(a) => a.render_rgba32(width, height),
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
	WordPad,
	Calculator,
	Paint,
	RegEdit,
	WinVer,
	SystemInfo,
	RunDialog,
	ProgramManager,
	MsDosExecutive,
	DisplayProperties,
	FolderOptions,
	HelpAndSupport,
	InternetExplorer,
	RecompApplet(RecompAppletKind),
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
				WindowsEdition::WinVista | WindowsEdition::Win7 => "Windows Explorer",
				_ => "File Explorer",
			},
			Self::TaskManager => match edition {
				WindowsEdition::Win8
				| WindowsEdition::Win81
				| WindowsEdition::Win10
				| WindowsEdition::Win11 => "Task Manager",
				_ => "Windows Task Manager",
			},
			Self::ControlPanel => "Control Panel",
			Self::Notepad => "Untitled - Notepad",
			Self::WordPad => "Document - WordPad",
			Self::Calculator => "Calculator",
			Self::Paint => "Untitled - Paint",
			Self::RegEdit => "Registry Editor",
			Self::WinVer => "About Windows",
			Self::SystemInfo => "System Information",
			Self::RunDialog => "Run",
			Self::ProgramManager => "Program Manager",
			Self::MsDosExecutive => "MS-DOS Executive",
			Self::DisplayProperties => match edition {
				WindowsEdition::WinVista
				| WindowsEdition::Win7
				| WindowsEdition::Win8
				| WindowsEdition::Win81
				| WindowsEdition::Win10
				| WindowsEdition::Win11 => "Personalization",
				_ => "Display Properties",
			},
			Self::FolderOptions => "Folder Options",
			Self::HelpAndSupport => help_edition_for(edition).window_title(),
			Self::InternetExplorer => browser_edition_for(edition).app_title(),
			Self::RecompApplet(kind) => kind.title(),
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
			Self::WordPad => "wordpad.exe",
			Self::Calculator => "calc.exe",
			Self::Paint => "mspaint.exe",
			Self::RegEdit => "regedit.exe",
			Self::WinVer => "winver.exe",
			Self::SystemInfo => "msinfo32.exe",
			Self::RunDialog => "run.exe",
			Self::ProgramManager => "progman.exe",
			Self::MsDosExecutive => "progman.exe",
			Self::DisplayProperties => "desk.cpl",
			Self::FolderOptions => "rundll32.exe",
			Self::HelpAndSupport => "HelpPane.exe",
			Self::InternetExplorer => "iexplore.exe",
			Self::RecompApplet(kind) => kind.exe_name(),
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
			Self::WordPad => "wordpad",
			Self::Calculator => "calc",
			Self::Paint => "paint",
			Self::RegEdit => "regedit",
			Self::WinVer => "winver",
			Self::SystemInfo => "msinfo32",
			Self::RunDialog => "run",
			Self::ProgramManager => "progman",
			Self::MsDosExecutive => "msdos_exec",
			Self::DisplayProperties => "display_properties",
			Self::FolderOptions => "folder_options",
			Self::HelpAndSupport => "help",
			Self::InternetExplorer => "iexplore",
			Self::RecompApplet(kind) => kind.tag(),
		}
	}

	fn from_command_name(raw: &str) -> Option<Self> {
		let token = raw
			.trim()
			.trim_matches('"')
			.rsplit(['\\', '/'])
			.next()
			.unwrap_or("")
			.to_ascii_lowercase();
		let base = token.strip_suffix(".exe").unwrap_or(&token);
		match base {
			"cmd" | "command" => Some(Self::CmdPrompt),
			"powershell" | "pwsh" => Some(Self::PowerShell),
			"explorer" => Some(Self::Explorer),
			"taskmgr" => Some(Self::TaskManager),
			"control" | "controlpanel" => Some(Self::ControlPanel),
			"notepad" => Some(Self::Notepad),
			"wordpad" | "write" => Some(Self::WordPad),
			"calc" | "calculator" => Some(Self::Calculator),
			"mspaint" | "paint" | "pbrush" => Some(Self::Paint),
			"regedit" | "regedt32" => Some(Self::RegEdit),
			"winver" => Some(Self::WinVer),
			"msinfo32" | "systeminfo" => Some(Self::SystemInfo),
			"run" => Some(Self::RunDialog),
			"progman" => Some(Self::ProgramManager),
			"desk" | "desk.cpl" | "display" | "personalize" => Some(Self::DisplayProperties),
			"folderoptions" | "folders" => Some(Self::FolderOptions),
			"helppane" | "help" | "helpctr" | "hh" | "winhlp32" => Some(Self::HelpAndSupport),
			"iexplore" | "ie" | "msedge" | "edge" | "browser" => Some(Self::InternetExplorer),
			"winmine" | "minesweeper" => Some(Self::RecompApplet(RecompAppletKind::Winmine)),
			"freecell" => Some(Self::RecompApplet(RecompAppletKind::FreeCell)),
			"sol" | "solitaire" => Some(Self::RecompApplet(RecompAppletKind::Solitaire)),
			"spider" => Some(Self::RecompApplet(RecompAppletKind::Spider)),
			"mshearts" | "hearts" => Some(Self::RecompApplet(RecompAppletKind::Hearts)),
			"charmap" => Some(Self::RecompApplet(RecompAppletKind::Charmap)),
			"sndvol32" | "sndvol" => Some(Self::RecompApplet(RecompAppletKind::SndVol32)),
			"osk" => Some(Self::RecompApplet(RecompAppletKind::Osk)),
			"mplay32" | "wmplayer" => Some(Self::RecompApplet(RecompAppletKind::MPlay32)),
			_ => None,
		}
	}

	fn host_app_id_for_command(raw: &str) -> Option<&'static str> {
		let token = raw
			.trim()
			.trim_matches('"')
			.rsplit(['\\', '/'])
			.next()
			.unwrap_or("")
			.to_ascii_lowercase();
		let base = token.strip_suffix(".exe").unwrap_or(&token);
		match base {
			"code" | "vscode" | "visual studio code" => Some("vscode"),
			"claude" | "claude-desktop" => Some("claude"),
			"cursor" => Some("cursor"),
			"opencode" | "opencode-desktop" => Some("opencode"),
			"antigravity" => Some("antigravity"),
			"vesktop" | "discord" => Some("vesktop"),
			"prism" | "prism-launcher" | "prismlauncher" | "minecraft" => Some("prism-launcher"),
			"vapp-idafree" | "idafree" | "ida" | "ida64" | "ida free" => Some("vapp-idafree"),
			"vapp-notepadpp" | "notepadpp" | "notepad++" => Some("vapp-notepadpp"),
			"vapp-dev-cpp" | "vapp-dev-cpp@win2k" | "devcpp" | "dev-cpp" | "dev-c++" | "devc++" | "dev c++" => Some("vapp-dev-cpp"),
			_ => None,
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TaskMgrTab {
	Applications,
	Processes,
	Performance,
	AppHistory,
	StartupApps,
	Users,
	Details,
	Services,
	Settings,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExplorerLoc {
	Computer,
	DriveC,
	WindowsDir,
	System32Dir,
	ProgramFilesDir,
	UsersDir,
	UserProfileDir,
	DesktopDir,
	DocumentsDir,
	DownloadsDir,
	PicturesDir,
	MusicDir,
	VideosDir,
	PublicDir,
	NetworkDir,
	ControlPanel,
	NetworkStatus,
}

impl ExplorerLoc {
	fn window_title(self, edition: WindowsEdition) -> &'static str {
		match self {
			Self::Computer => match edition {
				WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC",
				WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 => "Computer",
				_ => "My Computer",
			},
			Self::DriveC => "Local Disk (C:)",
			Self::WindowsDir => "Windows",
			Self::System32Dir => "System32",
			Self::ProgramFilesDir => "Program Files",
			Self::UsersDir => match edition {
				WindowsEdition::WinNt4 | WindowsEdition::Win2000 | WindowsEdition::WinXp => "Documents and Settings",
				_ => "Users",
			},
			Self::UserProfileDir => DEFAULT_USER_NAME,
			Self::DesktopDir => "Desktop",
			Self::DocumentsDir => "Documents",
			Self::DownloadsDir => "Downloads",
			Self::PicturesDir => "Pictures",
			Self::MusicDir => "Music",
			Self::VideosDir => "Videos",
			Self::PublicDir => "Public",
			Self::NetworkDir => "Network",
			Self::ControlPanel => "Control Panel",
			Self::NetworkStatus => "Network Connections",
		}
	}

	fn path_label(self, edition: WindowsEdition) -> &'static str {
		match self {
			Self::Computer => self.window_title(edition),
			Self::DriveC => "C:\\",
			Self::WindowsDir => "C:\\Windows",
			Self::System32Dir => "C:\\Windows\\System32",
			Self::ProgramFilesDir => "C:\\Program Files",
			Self::UsersDir => users_root_dir(edition),
			Self::UserProfileDir => user_profile_dir(edition),
			Self::DesktopDir => "C:\\Users\\Darcy Reed\\Desktop",
			Self::DocumentsDir => "C:\\Users\\Darcy Reed\\Documents",
			Self::DownloadsDir => "C:\\Users\\Darcy Reed\\Downloads",
			Self::PicturesDir => "C:\\Users\\Darcy Reed\\Pictures",
			Self::MusicDir => "C:\\Users\\Darcy Reed\\Music",
			Self::VideosDir => "C:\\Users\\Darcy Reed\\Videos",
			Self::PublicDir => "C:\\Users\\Public",
			Self::NetworkDir => "Network",
			Self::ControlPanel => "Control Panel",
			Self::NetworkStatus => "Control Panel\\Network and Internet\\Network Connections",
		}
	}

	fn parent(self) -> Self {
		match self {
			Self::Computer => Self::Computer,
			Self::DriveC | Self::NetworkDir | Self::ControlPanel => Self::Computer,
			Self::WindowsDir | Self::ProgramFilesDir | Self::UsersDir => Self::DriveC,
			Self::System32Dir => Self::WindowsDir,
			Self::UserProfileDir | Self::PublicDir => Self::UsersDir,
			Self::DesktopDir
			| Self::DocumentsDir
			| Self::DownloadsDir
			| Self::PicturesDir
			| Self::MusicDir
			| Self::VideosDir => Self::UserProfileDir,
			Self::NetworkStatus => Self::ControlPanel,
		}
	}

	fn entries(self) -> &'static [(&'static str, &'static str, Option<ExplorerLoc>)] {
		match self {
			Self::Computer => &[
				("Local Disk (C:)", "Local Disk - 12.4 GB free of 32.0 GB", Some(ExplorerLoc::DriveC)),
				("Network", "vibeDOS Virtual Ethernet Adapter", Some(ExplorerLoc::NetworkDir)),
			],
			Self::DriveC => &[
				("Program Files", "File Folder", Some(ExplorerLoc::ProgramFilesDir)),
				("Users", "File Folder", Some(ExplorerLoc::UsersDir)),
				("Windows", "File Folder", Some(ExplorerLoc::WindowsDir)),
				("pagefile.sys", "System File - 512 MB", None),
			],
			Self::WindowsDir => &[
				("System32", "File Folder", Some(ExplorerLoc::System32Dir)),
				("explorer.exe", "Application - 2,871 KB", None),
				("notepad.exe", "Application - 214 KB", None),
				("win.ini", "Configuration Settings - 1 KB", None),
			],
			Self::System32Dir => &[
				("calc.exe", "Windows Calculator", None),
				("cmd.exe", "Windows Command Processor", None),
				("gdi32.dll", "Application extension", None),
				("kernel32.dll", "Application extension", None),
				("mspaint.exe", "Microsoft Paint", None),
				("notepad.exe", "Notepad", None),
				("ntdll.dll", "Application extension", None),
				("powershell.exe", "Windows PowerShell", None),
				("taskmgr.exe", "Windows Task Manager", None),
				("user32.dll", "Application extension", None),
			],
			Self::ProgramFilesDir => &[
				("Command Prompt", "cmd.exe", None),
				("Windows PowerShell", "powershell.exe", None),
				("Windows Accessories", "wordpad.exe", None),
				("Registry Editor", "regedit.exe", None),
				("Visual Studio Code", "vscode", None),
				("Claude", "claude", None),
				("Cursor", "cursor", None),
				("OpenCode", "opencode", None),
				("Antigravity", "antigravity", None),
				("Vesktop", "vesktop", None),
				("Prism Launcher", "prism-launcher", None),
				("IDA Free", "vapp-idafree", None),
				("Notepad++", "vapp-notepadpp", None),
				("Dev-C++", "vapp-dev-cpp", None),
			],
			Self::UsersDir => &[
				(DEFAULT_USER_NAME, "User Profile Folder", Some(ExplorerLoc::UserProfileDir)),
				("Public", "Shared Folder", Some(ExplorerLoc::PublicDir)),
			],
			Self::UserProfileDir => &[
				("Desktop", "File Folder", Some(ExplorerLoc::DesktopDir)),
				("Documents", "File Folder", Some(ExplorerLoc::DocumentsDir)),
				("Downloads", "File Folder", Some(ExplorerLoc::DownloadsDir)),
				("Music", "File Folder", Some(ExplorerLoc::MusicDir)),
				("Pictures", "File Folder", Some(ExplorerLoc::PicturesDir)),
				("Videos", "File Folder", Some(ExplorerLoc::VideosDir)),
			],
			Self::DesktopDir => &[
				("readme.txt", "Text Document - 1 KB", None),
				("Local Disk (C:)", "Shortcut", Some(ExplorerLoc::DriveC)),
				("Control Panel", "System Settings", Some(ExplorerLoc::ControlPanel)),
			],
			Self::DocumentsDir => &[
				("readme.txt", "Text Document - 1 KB", None),
				("notes.txt", "Text Document - 1 KB", None),
			],
			Self::DownloadsDir => &[
				("vibeos-notes.txt", "Text Document - 1 KB", None),
			],
			Self::PicturesDir => &[
				("Sample Pictures", "File Folder", None),
			],
			Self::MusicDir => &[
				("Sample Music", "File Folder", None),
			],
			Self::VideosDir => &[
				("Sample Videos", "File Folder", None),
			],
			Self::PublicDir => &[
				("Public Documents", "File Folder", Some(ExplorerLoc::DocumentsDir)),
				("Public Pictures", "File Folder", Some(ExplorerLoc::PicturesDir)),
			],
			Self::NetworkDir => &[
				("vibeDOS Virtual Ethernet Adapter", "Connected - 1.0 Gbps (10.0.2.15)", Some(ExplorerLoc::NetworkStatus)),
				("VIBEDOS-PC", "Local Workstation", Some(ExplorerLoc::Computer)),
			],
			Self::ControlPanel => &[
				("System and Security", "Review your computer's status and System Properties", None),
				("Network and Internet", "vibeDOS Virtual Ethernet Adapter status", Some(ExplorerLoc::NetworkStatus)),
				("Hardware and Sound", "Adjust system volume and audio devices", None),
				("Appearance and Personalization", "Change the theme and desktop background", None),
				("Folder Options", "Customize file and folder click behavior", None),
				("Programs", "View installed applications in Program Files", Some(ExplorerLoc::ProgramFilesDir)),
				("User Accounts", "Darcy Reed (Administrator)", None),
				("Clock, Language, and Region", "View date and time settings", None),
			],
			Self::NetworkStatus => &[
				("vibeDOS Virtual Ethernet Adapter", "Status: Connected (IPv4)", None),
				("Link Speed", "1.0 Gbps Full Duplex", None),
				("IPv4 Address", "10.0.2.15", None),
				("Subnet Mask", "255.255.255.0", None),
				("Default Gateway", "10.0.2.2", None),
				("DNS Server", "1.1.1.1", None),
			],
		}
	}
}

const EXPLORER_NAV_ITEMS: [(&str, Option<ExplorerLoc>, bool); 11] = [
	("Favorites", None, true),
	("Desktop", Some(ExplorerLoc::DesktopDir), false),
	("Downloads", Some(ExplorerLoc::DownloadsDir), false),
	("Libraries", None, true),
	("Documents", Some(ExplorerLoc::DocumentsDir), false),
	("Pictures", Some(ExplorerLoc::PicturesDir), false),
	("Music", Some(ExplorerLoc::MusicDir), false),
	("Videos", Some(ExplorerLoc::VideosDir), false),
	("Computer", Some(ExplorerLoc::Computer), true),
	("Local Disk (C:)", Some(ExplorerLoc::DriveC), false),
	("Network", Some(ExplorerLoc::NetworkDir), true),
];

#[derive(Clone, Copy)]
struct ProgmanItem {
	label: &'static str,
	app: WasmAppKind,
	host_app_id: Option<&'static str>,
}

#[derive(Clone, Copy)]
struct ProgmanGroup {
	title: &'static str,
	items: &'static [ProgmanItem],
}

const PROGMAN_MAIN_ITEMS: [ProgmanItem; 8] = [
	ProgmanItem { label: "File Manager", app: WasmAppKind::Explorer, host_app_id: None },
	ProgmanItem { label: "Control Panel", app: WasmAppKind::ControlPanel, host_app_id: None },
	ProgmanItem { label: "Print Manager", app: WasmAppKind::SystemInfo, host_app_id: None },
	ProgmanItem { label: "Clipboard Viewer", app: WasmAppKind::Notepad, host_app_id: None },
	ProgmanItem { label: "MS-DOS Prompt", app: WasmAppKind::CmdPrompt, host_app_id: None },
	ProgmanItem { label: "Windows Setup", app: WasmAppKind::DisplayProperties, host_app_id: None },
	ProgmanItem { label: "PIF Editor", app: WasmAppKind::RegEdit, host_app_id: None },
	ProgmanItem { label: "Read Me", app: WasmAppKind::Notepad, host_app_id: None },
];

const PROGMAN_ACCESSORIES_ITEMS: [ProgmanItem; 6] = [
	ProgmanItem { label: "WordPad", app: WasmAppKind::WordPad, host_app_id: None },
	ProgmanItem { label: "Paintbrush", app: WasmAppKind::Paint, host_app_id: None },
	ProgmanItem { label: "Notepad", app: WasmAppKind::Notepad, host_app_id: None },
	ProgmanItem { label: "Calculator", app: WasmAppKind::Calculator, host_app_id: None },
	ProgmanItem { label: "Registry Editor", app: WasmAppKind::RegEdit, host_app_id: None },
	ProgmanItem { label: "Task List", app: WasmAppKind::TaskManager, host_app_id: None },
];

const PROGMAN_GAMES_ITEMS: [ProgmanItem; 1] = [
	ProgmanItem {
		label: "Prism Launcher (MC)",
		app: WasmAppKind::Explorer,
		host_app_id: Some("prism-launcher"),
	},
];

const PROGMAN_STARTUP_ITEMS: [ProgmanItem; 4] = [
	ProgmanItem { label: "VS Code", app: WasmAppKind::Notepad, host_app_id: Some("vscode") },
	ProgmanItem { label: "Dev-C++", app: WasmAppKind::Notepad, host_app_id: Some("vapp-dev-cpp") },
	ProgmanItem { label: "Notepad++", app: WasmAppKind::Notepad, host_app_id: Some("vapp-notepadpp") },
	ProgmanItem { label: "IDA Free", app: WasmAppKind::SystemInfo, host_app_id: Some("vapp-idafree") },
];

const PROGMAN_GROUPS: [ProgmanGroup; 4] = [
	ProgmanGroup { title: "Main", items: &PROGMAN_MAIN_ITEMS },
	ProgmanGroup { title: "Accessories", items: &PROGMAN_ACCESSORIES_ITEMS },
	ProgmanGroup { title: "Games", items: &PROGMAN_GAMES_ITEMS },
	ProgmanGroup { title: "StartUp", items: &PROGMAN_STARTUP_ITEMS },
];

fn explorer_era_for(edition: WindowsEdition) -> ExplorerEra {
	match edition {
		WindowsEdition::Win31 => ExplorerEra::Win31FileManager,
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => ExplorerEra::Classic9x2k,
		WindowsEdition::WinXp => ExplorerEra::WinXpLuna,
		WindowsEdition::WinVista | WindowsEdition::Win7 => ExplorerEra::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			ExplorerEra::Win81_10Ribbon
		}
		WindowsEdition::Win11 => ExplorerEra::Win11WinUi3,
	}
}

fn explorer_nav_labels(edition: WindowsEdition) -> Vec<&'static str> {
	EXPLORER_NAV_ITEMS
		.iter()
		.map(|(label, target_loc, _)| {
			if *target_loc == Some(ExplorerLoc::Computer) {
				ExplorerLoc::Computer.window_title(edition)
			} else if *label == "Favorites"
				&& matches!(edition, WindowsEdition::Win10 | WindowsEdition::Win11)
			{
				"Quick access"
			} else {
				*label
			}
		})
		.collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum ExplorerSortColumn {
	Name = 0,
	DateModified = 1,
	ItemType = 2,
	Size = 3,
}

impl ExplorerSortColumn {
	fn from_col_index(col: usize) -> Self {
		match col {
			1 => Self::DateModified,
			2 => Self::ItemType,
			3 => Self::Size,
			_ => Self::Name,
		}
	}

	fn as_index(self) -> usize {
		self as usize
	}
}

fn raw_entry_to_explorer_item(
	name: &str,
	detail: &str,
	next_loc: Option<ExplorerLoc>,
) -> ExplorerItem {
	let is_dir = next_loc.is_some()
		|| detail.to_ascii_lowercase().contains("folder")
		|| detail.to_ascii_lowercase().contains("disk");
	let (col_type, col_size) = if let Some((t, s)) = detail.split_once(" - ") {
		(t.trim().to_string(), s.trim().to_string())
	} else if is_dir {
		(detail.to_string(), String::new())
	} else if host_app_icon_id(detail).is_some() || detail.ends_with(".exe") {
		("Application".to_string(), String::new())
	} else {
		(detail.to_string(), String::new())
	};
	ExplorerItem {
		name: name.to_string(),
		is_dir,
		date_modified: "12/13/2026 9:00 AM".to_string(),
		item_type: col_type,
		size_label: col_size,
		selected: false,
	}
}

fn calendar_era_for(edition: WindowsEdition) -> CalendarFlyoutEra {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => CalendarFlyoutEra::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			CalendarFlyoutEra::Win10Fluent
		}
		WindowsEdition::Win11 => CalendarFlyoutEra::Win11Mica,
		_ => CalendarFlyoutEra::Classic2kXp,
	}
}

fn volume_era_for(edition: WindowsEdition) -> VolumeEra {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => VolumeEra::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			VolumeEra::Win10Fluent
		}
		WindowsEdition::Win11 => VolumeEra::Win11Mica,
		_ => VolumeEra::Classic2kXp,
	}
}

fn network_era_for(edition: WindowsEdition) -> NetworkEra {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => NetworkEra::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			NetworkEra::Win10Fluent
		}
		WindowsEdition::Win11 => NetworkEra::Win11Mica,
		_ => NetworkEra::Classic2kXp,
	}
}

fn profile_menu_era_for(edition: WindowsEdition) -> ProfileMenuEra {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => ProfileMenuEra::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			ProfileMenuEra::Win10Fluent
		}
		WindowsEdition::Win11 => ProfileMenuEra::Win11Mica,
		_ => ProfileMenuEra::WinXpLuna,
	}
}

fn fnv1a_mix_u64(mut hash: u64, val: u64) -> u64 {
	for b in val.to_le_bytes() {
		hash ^= b as u64;
		hash = hash.wrapping_mul(0x0000_0100_0000_01B3);
	}
	hash
}

fn fnv1a_mix_bytes(mut hash: u64, bytes: &[u8]) -> u64 {
	for &b in bytes {
		hash ^= b as u64;
		hash = hash.wrapping_mul(0x0000_0100_0000_01B3);
	}
	fnv1a_mix_u64(hash, bytes.len() as u64)
}

fn explorer_hovered_zone_idx(zones: &ExplorerHitZones, hover_rel: Option<(i32, i32)>) -> u32 {
	let Some((rx, ry)) = hover_rel else {
		return 0;
	};
	let in_vr = |r: VariantRect| rx >= r.x && ry >= r.y && rx < r.x + r.w && ry < r.y + r.h;
	if zones.back_btn.map(in_vr).unwrap_or(false) {
		return 1;
	}
	if zones.forward_btn.map(in_vr).unwrap_or(false) {
		return 2;
	}
	if zones.up_btn.map(in_vr).unwrap_or(false) {
		return 3;
	}
	if in_vr(zones.address_bar) {
		return 4;
	}
	if zones.search_box.map(in_vr).unwrap_or(false) {
		return 5;
	}
	for &(idx, r) in &zones.nav_rects {
		if in_vr(r) {
			return 100 + idx as u32;
		}
	}
	for (idx, (_, r)) in zones.command_btns.iter().enumerate() {
		if in_vr(*r) {
			return 200 + idx as u32;
		}
	}
	for &(col, r) in &zones.column_header_rects {
		if in_vr(r) {
			return 300 + col as u32;
		}
	}
	for &(row, r) in &zones.item_rects {
		if in_vr(r) {
			return 1000 + row as u32;
		}
	}
	0
}

fn explorer_loc_from_path(path: &str) -> Option<ExplorerLoc> {
	let lower = path.trim().replace('/', "\\").to_ascii_lowercase();
	match lower.as_str() {
		"this pc" | "computer" | "my computer" => Some(ExplorerLoc::Computer),
		"c:" | "c:\\" | "local disk (c:)" => Some(ExplorerLoc::DriveC),
		"c:\\windows" => Some(ExplorerLoc::WindowsDir),
		"c:\\windows\\system32" => Some(ExplorerLoc::System32Dir),
		"c:\\program files" | "program files" => Some(ExplorerLoc::ProgramFilesDir),
		"c:\\users" | "c:\\documents and settings" => Some(ExplorerLoc::UsersDir),
		"c:\\users\\darcy reed" | "c:\\documents and settings\\darcy reed" => Some(ExplorerLoc::UserProfileDir),
		"desktop" | "c:\\users\\darcy reed\\desktop" => Some(ExplorerLoc::DesktopDir),
		"documents" | "my documents" | "c:\\users\\darcy reed\\documents" => Some(ExplorerLoc::DocumentsDir),
		"downloads" | "c:\\users\\darcy reed\\downloads" => Some(ExplorerLoc::DownloadsDir),
		"pictures" | "my pictures" | "c:\\users\\darcy reed\\pictures" => Some(ExplorerLoc::PicturesDir),
		"music" | "my music" | "c:\\users\\darcy reed\\music" => Some(ExplorerLoc::MusicDir),
		"videos" | "my videos" | "c:\\users\\darcy reed\\videos" => Some(ExplorerLoc::VideosDir),
		"c:\\users\\public" => Some(ExplorerLoc::PublicDir),
		"network" => Some(ExplorerLoc::NetworkDir),
		"control panel" => Some(ExplorerLoc::ControlPanel),
		_ => None,
	}
}

fn explorer_items_for_window(win: &NativeWasmWindow, edition: WindowsEdition) -> Vec<ExplorerItem> {
	let mut items = explorer_entries_for_path(&win.explorer_nav.current_path, edition_id_for(edition));
	if items.is_empty() {
		let entries = NativeWinWasm::explorer_entries_for(win);
		items = entries
			.iter()
			.map(|(name, detail, next_loc)| raw_entry_to_explorer_item(name, detail, *next_loc))
			.collect();
	} else {
		for (loc, name) in &win.explorer_extra_folders {
			if *loc == win.explorer_loc
				&& !items.iter().any(|it| it.name.eq_ignore_ascii_case(name))
			{
				items.push(raw_entry_to_explorer_item(name, "File Folder", None));
			}
		}
		sort_explorer_items(&mut items, win.explorer_sort_col.as_index(), win.explorer_sort_asc);
	}
	for (i, item) in items.iter_mut().enumerate() {
		item.selected = i == win.selected_row;
	}
	items
}

fn render_explorer_for_window(
	win: &NativeWasmWindow,
	edition: WindowsEdition,
	width: u32,
	height: u32,
	hover_pos: Option<(i32, i32)>,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) -> (Vec<u8>, ExplorerHitZones) {
	let era = explorer_era_for(edition);
	let nav_labels = explorer_nav_labels(edition);
	let items = explorer_items_for_window(win, edition);
	let path_label = if win.explorer_nav.current_path.is_empty() {
		win.explorer_loc.path_label(edition)
	} else {
		win.explorer_nav.current_path.as_str()
	};
	let status_text = format!(
		"{} item{}",
		items.len(),
		if items.len() == 1 { "" } else { "s" }
	);
	let tab_title = path_label
		.rsplit('\\')
		.find(|s| !s.is_empty())
		.unwrap_or_else(|| win.explorer_loc.window_title(edition));
	let vm = ExplorerViewModel {
		era,
		current_path: path_label,
		address_text: path_label,
		search_text: "",
		nav_items: &nav_labels,
		items: &items,
		status_text: &status_text,
		can_back: win.explorer_nav.can_go_back() || !win.explorer_history.is_empty(),
		can_forward: win.explorer_nav.can_go_forward() || !win.explorer_forward_history.is_empty(),
		active_tab_title: tab_title,
		hover_pos,
		scroll_y: 0,
	};
	let provider = |kind: ExplorerIconKind| -> Option<(&[u8], u32, u32)> {
		let id = match kind {
			ExplorerIconKind::ThisPc => ICON_ID_COMPUTER,
			ExplorerIconKind::HardDrive => ICON_ID_HARD_DISK,
			ExplorerIconKind::Network | ExplorerIconKind::NetworkPc => ICON_ID_NETWORK,
			ExplorerIconKind::RecycleBin => ICON_ID_RECYCLE_BIN,
			ExplorerIconKind::QuickAccess => ICON_ID_FAVORITES,
			ExplorerIconKind::Documents
			| ExplorerIconKind::Downloads
			| ExplorerIconKind::Music
			| ExplorerIconKind::Pictures
			| ExplorerIconKind::Videos
			| ExplorerIconKind::Desktop
			| ExplorerIconKind::Folder => ICON_ID_FOLDER,
			ExplorerIconKind::Executable => ICON_ID_CMD,
			ExplorerIconKind::TextFile => ICON_ID_NOTEPAD,
			ExplorerIconKind::ImageFile => ICON_ID_MSPAINT,
			ExplorerIconKind::ArchiveFile => ICON_ID_EXPLORER,
		};
		real_icons.get(&id).map(|(w, h, px)| (px.as_slice(), *w, *h))
	};
	let icon_provider: Option<ExplorerIconProvider<'_>> =
		if real_icons.is_empty() { None } else { Some(&provider) };
	render_explorer_window_with_icons_rgba32(
		&vm,
		&win.explorer_nav,
		edition_id_for(edition),
		width,
		height,
		win.explorer_sort_col.as_index(),
		win.explorer_sort_asc,
		icon_provider,
	)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CalcRadix {
	Hex,
	Dec,
	Oct,
	Bin,
}

impl CalcRadix {
	fn base(self) -> u32 {
		match self {
			Self::Hex => 16,
			Self::Dec => 10,
			Self::Oct => 8,
			Self::Bin => 2,
		}
	}

	fn label(self) -> &'static str {
		match self {
			Self::Hex => "Hex",
			Self::Dec => "Dec",
			Self::Oct => "Oct",
			Self::Bin => "Bin",
		}
	}
}

#[derive(Clone)]
struct CalcState {
	display: String,
	accumulator: f64,
	pending_op: Option<char>,
	reset_on_digit: bool,
	scientific: bool,
	radix: CalcRadix,
	memory: f64,
	history: Vec<(String, String)>,
	history_open: bool,
}

impl Default for CalcState {
	fn default() -> Self {
		Self {
			display: "0".to_string(),
			accumulator: 0.0,
			pending_op: None,
			reset_on_digit: true,
			scientific: false,
			radix: CalcRadix::Dec,
			memory: 0.0,
			history: Vec::new(),
			history_open: false,
		}
	}
}

impl CalcState {
	fn current_value(&self) -> f64 {
		match self.radix {
			CalcRadix::Dec => self.display.parse::<f64>().unwrap_or(0.0),
			other => {
				let s = self.display.trim();
				let (neg, body) = if let Some(rest) = s.strip_prefix('-') {
					(true, rest)
				} else {
					(false, s)
				};
				let v = i64::from_str_radix(body, other.base()).unwrap_or(0);
				if neg { -(v as f64) } else { v as f64 }
			}
		}
	}

	fn set_value(&mut self, v: f64) {
		if !v.is_finite() {
			self.display = "Error".to_string();
			self.reset_on_digit = true;
			return;
		}
		self.display = match self.radix {
			CalcRadix::Dec => format_calc_value(v),
			CalcRadix::Hex => {
				let iv = v.trunc() as i64;
				if iv < 0 { format!("-{:X}", iv.wrapping_neg()) } else { format!("{:X}", iv) }
			}
			CalcRadix::Oct => {
				let iv = v.trunc() as i64;
				if iv < 0 { format!("-{:o}", iv.wrapping_neg()) } else { format!("{:o}", iv) }
			}
			CalcRadix::Bin => {
				let iv = v.trunc() as i64;
				if iv < 0 { format!("-{:b}", iv.wrapping_neg()) } else { format!("{:b}", iv) }
			}
		};
	}

	fn set_radix(&mut self, next: CalcRadix) {
		if self.radix == next {
			return;
		}
		let v = self.current_value();
		self.radix = next;
		self.set_value(v);
		self.reset_on_digit = true;
	}

	fn press_cmd(&mut self, cmd: &str) {
		match cmd {
			"MC" => self.memory = 0.0,
			"MR" => {
				let m = self.memory;
				self.set_value(m);
				self.reset_on_digit = true;
			}
			"MS" => {
				self.memory = self.current_value();
				self.reset_on_digit = true;
			}
			"M+" => {
				self.memory += self.current_value();
				self.reset_on_digit = true;
			}
			"M-" => {
				self.memory -= self.current_value();
				self.reset_on_digit = true;
			}
			"x^2" => {
				let v = self.current_value();
				self.set_value(v * v);
				self.reset_on_digit = true;
			}
			"CE" => {
				self.display = "0".to_string();
				self.reset_on_digit = true;
			}
			"C" => {
				let sci = self.scientific;
				let rad = self.radix;
				let mem = self.memory;
				let hist = core::mem::take(&mut self.history);
				let hist_open = self.history_open;
				*self = Self::default();
				self.scientific = sci;
				self.radix = rad;
				self.memory = mem;
				self.history = hist;
				self.history_open = hist_open;
			}
			"BS" => {
				if !self.reset_on_digit {
					self.display.pop();
					if self.display.is_empty() || self.display == "-" {
						self.display = "0".to_string();
						self.reset_on_digit = true;
					}
				}
			}
			"+/-" => {
				let v = -self.current_value();
				self.set_value(v);
			}
			"sqrt" => {
				let v = self.current_value();
				if v < 0.0 {
					self.display = "Error".to_string();
				} else {
					self.set_value(v.sqrt());
				}
				self.reset_on_digit = true;
			}
			"1/x" => {
				let v = self.current_value();
				if v.abs() < f64::EPSILON {
					self.display = "Error".to_string();
				} else {
					self.set_value(1.0 / v);
				}
				self.reset_on_digit = true;
			}
			"%" => {
				let cur = self.current_value();
				let pct = if self.pending_op.is_some() {
					self.accumulator * cur / 100.0
				} else {
					cur / 100.0
				};
				self.set_value(pct);
				self.reset_on_digit = true;
			}
			"sin" => {
				let v = self.current_value().to_radians().sin();
				self.set_value(v);
				self.reset_on_digit = true;
			}
			"cos" => {
				let v = self.current_value().to_radians().cos();
				self.set_value(v);
				self.reset_on_digit = true;
			}
			"tan" => {
				let v = self.current_value().to_radians().tan();
				self.set_value(v);
				self.reset_on_digit = true;
			}
			"log" => {
				let v = self.current_value();
				if v <= 0.0 {
					self.display = "Error".to_string();
				} else {
					self.set_value(v.log10());
				}
				self.reset_on_digit = true;
			}
			"ln" => {
				let v = self.current_value();
				if v <= 0.0 {
					self.display = "Error".to_string();
				} else {
					self.set_value(v.ln());
				}
				self.reset_on_digit = true;
			}
			"n!" => {
				let v = self.current_value();
				if v < 0.0 || v > 170.0 || (v - v.round()).abs() > 1e-9 {
					self.display = "Error".to_string();
				} else {
					let n = v.round() as u64;
					let mut acc = 1.0f64;
					for i in 2..=n {
						acc *= i as f64;
					}
					self.set_value(acc);
				}
				self.reset_on_digit = true;
			}
			"x^y" => self.press('^'),
			"Hex" => self.set_radix(CalcRadix::Hex),
			"Dec" => self.set_radix(CalcRadix::Dec),
			"Oct" => self.set_radix(CalcRadix::Oct),
			"Bin" => self.set_radix(CalcRadix::Bin),
			other => {
				if let Some(ch) = other.chars().next() {
					if other.len() == 1 {
						self.press(ch);
					}
				}
			}
		}
	}

	fn press(&mut self, token: char) {
		match token {
			'0'..='9' => {
				let d = (token as u8 - b'0') as u32;
				if d >= self.radix.base() {
					return;
				}
				if self.reset_on_digit || self.display == "0" || self.display == "Error" {
					self.display.clear();
					self.reset_on_digit = false;
				}
				if self.display.len() < 20 {
					self.display.push(token);
				}
			}
			'A'..='F' | 'a'..='f' => {
				if self.radix != CalcRadix::Hex {
					if matches!(token, 'c' | 'C') {
						self.press_cmd("C");
					}
					return;
				}
				let up = token.to_ascii_uppercase();
				if self.reset_on_digit || self.display == "0" || self.display == "Error" {
					self.display.clear();
					self.reset_on_digit = false;
				}
				if self.display.len() < 16 {
					self.display.push(up);
				}
			}
			'.' => {
				if self.radix != CalcRadix::Dec {
					return;
				}
				if self.reset_on_digit || self.display == "Error" {
					self.display = "0.".to_string();
					self.reset_on_digit = false;
				} else if !self.display.contains('.') {
					self.display.push('.');
				}
			}
			'+' | '-' | '*' | '/' | '^' => {
				let cur = self.current_value();
				if let Some(op) = self.pending_op {
					self.accumulator = apply_calc_op(self.accumulator, cur, op);
					self.set_value(self.accumulator);
				} else {
					self.accumulator = cur;
				}
				self.pending_op = Some(token);
				self.reset_on_digit = true;
			}
			'=' => {
				if let Some(op) = self.pending_op.take() {
					let lhs = self.accumulator;
					let cur = self.current_value();
					self.accumulator = apply_calc_op(lhs, cur, op);
					self.set_value(self.accumulator);
					let expr = format!("{} {} {} =", format_calc_value(lhs), op, format_calc_value(cur));
					let res = self.display.clone();
					self.history.insert(0, (expr, res));
					if self.history.len() > 20 {
						self.history.truncate(20);
					}
				}
				self.reset_on_digit = true;
			}
			'%' => self.press_cmd("%"),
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
				f64::NAN
			} else {
				a / b
			}
		}
		'^' => a.powf(b),
		_ => b,
	}
}

fn format_calc_value(v: f64) -> String {
	if !v.is_finite() {
		return "Error".to_string();
	}
	if (v - v.round()).abs() < 1e-9 && v.abs() < 1e12 {
		format!("{}", v.round() as i64)
	} else {
		let s = format!("{:.8}", v);
		s.trim_end_matches('0').trim_end_matches('.').to_string()
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PaintTool {
	FreeFormSelect,
	Select,
	Eraser,
	Fill,
	PickColor,
	Magnifier,
	Pencil,
	Brush,
	Airbrush,
	Text,
	Line,
	Curve,
	Rectangle,
	Polygon,
	Ellipse,
	RoundedRectangle,
}

impl PaintTool {
	const ALL: [PaintTool; 16] = [
		PaintTool::FreeFormSelect,
		PaintTool::Select,
		PaintTool::Eraser,
		PaintTool::Fill,
		PaintTool::PickColor,
		PaintTool::Magnifier,
		PaintTool::Pencil,
		PaintTool::Brush,
		PaintTool::Airbrush,
		PaintTool::Text,
		PaintTool::Line,
		PaintTool::Curve,
		PaintTool::Rectangle,
		PaintTool::Polygon,
		PaintTool::Ellipse,
		PaintTool::RoundedRectangle,
	];

	#[allow(dead_code)]
	fn short_label(self) -> &'static str {
		match self {
			Self::FreeFormSelect => "FS",
			Self::Select => "SL",
			Self::Eraser => "ER",
			Self::Fill => "FL",
			Self::PickColor => "PK",
			Self::Magnifier => "ZM",
			Self::Pencil => "PN",
			Self::Brush => "BR",
			Self::Airbrush => "AB",
			Self::Text => "A",
			Self::Line => "LN",
			Self::Curve => "CV",
			Self::Rectangle => "RC",
			Self::Polygon => "PG",
			Self::Ellipse => "EL",
			Self::RoundedRectangle => "RR",
		}
	}
}

#[derive(Clone)]
struct PaintState {
	canvas_w: u32,
	canvas_h: u32,
	pixels: Vec<Rgba8>,
	undo_stack: Vec<Vec<Rgba8>>,
	color_idx: usize,
	fg_color: Rgba8,
	bg_color: Rgba8,
	tool: PaintTool,
	zoom: u32,
	drag_start: Option<(i32, i32)>,
	drag_last: Option<(i32, i32)>,
	selection: Option<Rect>,
	freeform_pts: Vec<(i32, i32)>,
	polygon_pts: Vec<(i32, i32)>,
	text_anchor: Option<(i32, i32)>,
	text_buf: String,
	rng_state: u32,
}

const PAINT_PALETTE: [Rgba8; 16] = [
	Rgba8::new(0x00, 0x00, 0x00, 0xFF),
	Rgba8::new(0x80, 0x80, 0x80, 0xFF),
	Rgba8::new(0x80, 0x00, 0x00, 0xFF),
	Rgba8::new(0x80, 0x80, 0x00, 0xFF),
	Rgba8::new(0x00, 0x80, 0x00, 0xFF),
	Rgba8::new(0x00, 0x80, 0x80, 0xFF),
	Rgba8::new(0x00, 0x00, 0x80, 0xFF),
	Rgba8::new(0x80, 0x00, 0x80, 0xFF),
	Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
	Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF),
	Rgba8::new(0xFF, 0x00, 0x00, 0xFF),
	Rgba8::new(0xFF, 0xFF, 0x00, 0xFF),
	Rgba8::new(0x00, 0xFF, 0x00, 0xFF),
	Rgba8::new(0x00, 0xFF, 0xFF, 0xFF),
	Rgba8::new(0x00, 0x00, 0xFF, 0xFF),
	Rgba8::new(0xFF, 0x00, 0xFF, 0xFF),
];

impl PaintState {
	fn new(w: u32, h: u32) -> Self {
		Self {
			canvas_w: w,
			canvas_h: h,
			pixels: vec![Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF); (w * h) as usize],
			undo_stack: Vec::new(),
			color_idx: 0,
			fg_color: PAINT_PALETTE[0],
			bg_color: Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			tool: PaintTool::Pencil,
			zoom: 1,
			drag_start: None,
			drag_last: None,
			selection: None,
			freeform_pts: Vec::new(),
			polygon_pts: Vec::new(),
			text_anchor: None,
			text_buf: String::new(),
			rng_state: 0x5EED_1234,
		}
	}

	fn push_undo(&mut self) {
		if self.undo_stack.len() >= 16 {
			self.undo_stack.remove(0);
		}
		self.undo_stack.push(self.pixels.clone());
	}

	fn undo(&mut self) -> bool {
		if let Some(prev) = self.undo_stack.pop() {
			self.pixels = prev;
			self.selection = None;
			self.polygon_pts.clear();
			self.freeform_pts.clear();
			true
		} else {
			false
		}
	}

	fn set_px(&mut self, x: i32, y: i32, col: Rgba8) {
		if x >= 0 && y >= 0 && (x as u32) < self.canvas_w && (y as u32) < self.canvas_h {
			self.pixels[(y as u32 * self.canvas_w + x as u32) as usize] = col;
		}
	}

	fn get_px(&self, x: i32, y: i32) -> Option<Rgba8> {
		if x >= 0 && y >= 0 && (x as u32) < self.canvas_w && (y as u32) < self.canvas_h {
			Some(self.pixels[(y as u32 * self.canvas_w + x as u32) as usize])
		} else {
			None
		}
	}

	fn draw_disc(&mut self, cx: i32, cy: i32, radius: i32, col: Rgba8) {
		let r2 = radius * radius;
		for dy in -radius..=radius {
			for dx in -radius..=radius {
				if dx * dx + dy * dy <= r2 {
					self.set_px(cx + dx, cy + dy, col);
				}
			}
		}
	}

	fn draw_line_px(&mut self, mut x0: i32, mut y0: i32, x1: i32, y1: i32, radius: i32, col: Rgba8) {
		let dx = (x1 - x0).abs();
		let sx = if x0 < x1 { 1 } else { -1 };
		let dy = -(y1 - y0).abs();
		let sy = if y0 < y1 { 1 } else { -1 };
		let mut err = dx + dy;
		loop {
			if radius <= 0 {
				self.set_px(x0, y0, col);
			} else {
				self.draw_disc(x0, y0, radius, col);
			}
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

	fn draw_rect_px(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, col: Rgba8) {
		let lx = x0.min(x1);
		let rx = x0.max(x1);
		let ty = y0.min(y1);
		let by = y0.max(y1);
		for x in lx..=rx {
			self.set_px(x, ty, col);
			self.set_px(x, by, col);
		}
		for y in ty..=by {
			self.set_px(lx, y, col);
			self.set_px(rx, y, col);
		}
	}

	fn draw_rounded_rect_px(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, col: Rgba8) {
		let lx = x0.min(x1);
		let rx = x0.max(x1);
		let ty = y0.min(y1);
		let by = y0.max(y1);
		let rad = ((rx - lx).min(by - ty) / 4).clamp(1, 8);
		for x in (lx + rad)..=(rx - rad) {
			self.set_px(x, ty, col);
			self.set_px(x, by, col);
		}
		for y in (ty + rad)..=(by - rad) {
			self.set_px(lx, y, col);
			self.set_px(rx, y, col);
		}
		self.draw_line_px(lx, ty + rad, lx + rad, ty, 0, col);
		self.draw_line_px(rx - rad, ty, rx, ty + rad, 0, col);
		self.draw_line_px(lx, by - rad, lx + rad, by, 0, col);
		self.draw_line_px(rx - rad, by, rx, by - rad, 0, col);
	}

	fn draw_ellipse_px(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, col: Rgba8) {
		let cx = (x0 + x1) as f32 * 0.5;
		let cy = (y0 + y1) as f32 * 0.5;
		let rx = ((x1 - x0).abs() as f32 * 0.5).max(1.0);
		let ry = ((y1 - y0).abs() as f32 * 0.5).max(1.0);
		let steps = ((rx + ry) * 4.0).clamp(24.0, 720.0) as usize;
		for i in 0..steps {
			let ang = (i as f32 / steps as f32) * core::f32::consts::TAU;
			let px = (cx + rx * ang.cos()).round() as i32;
			let py = (cy + ry * ang.sin()).round() as i32;
			self.set_px(px, py, col);
		}
	}

	fn draw_curve_px(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, col: Rgba8) {
		let mx = (x0 + x1) as f32 * 0.5;
		let my = (y0 + y1) as f32 * 0.5;
		let dx = (x1 - x0) as f32;
		let dy = (y1 - y0) as f32;
		let cpx = mx - dy * 0.28;
		let cpy = my + dx * 0.28;
		let steps = 48usize;
		let mut prev = (x0, y0);
		for i in 1..=steps {
			let t = i as f32 / steps as f32;
			let u = 1.0 - t;
			let px = (u * u * x0 as f32 + 2.0 * u * t * cpx + t * t * x1 as f32).round() as i32;
			let py = (u * u * y0 as f32 + 2.0 * u * t * cpy + t * t * y1 as f32).round() as i32;
			self.draw_line_px(prev.0, prev.1, px, py, 0, col);
			prev = (px, py);
		}
	}

	fn flood_fill(&mut self, sx: i32, sy: i32, replacement: Rgba8) {
		let Some(target) = self.get_px(sx, sy) else {
			return;
		};
		if target == replacement {
			return;
		}
		let w = self.canvas_w as i32;
		let h = self.canvas_h as i32;
		let mut stack = vec![(sx, sy)];
		while let Some((x, y)) = stack.pop() {
			if x < 0 || y < 0 || x >= w || y >= h {
				continue;
			}
			let idx = (y as u32 * self.canvas_w + x as u32) as usize;
			if self.pixels[idx] != target {
				continue;
			}
			self.pixels[idx] = replacement;
			if x > 0 { stack.push((x - 1, y)); }
			if x + 1 < w { stack.push((x + 1, y)); }
			if y > 0 { stack.push((x, y - 1)); }
			if y + 1 < h { stack.push((x, y + 1)); }
		}
	}

	fn spray_airbrush(&mut self, cx: i32, cy: i32, col: Rgba8) {
		for _ in 0..14 {
			self.rng_state = self.rng_state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
			let ox = ((self.rng_state >> 16) % 13) as i32 - 6;
			self.rng_state = self.rng_state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
			let oy = ((self.rng_state >> 16) % 13) as i32 - 6;
			if ox * ox + oy * oy <= 36 {
				self.set_px(cx + ox, cy + oy, col);
			}
		}
	}

	fn stamp_text(&mut self, x: i32, y: i32, text: &str, col: Rgba8) {
		let mut cx = x;
		for ch in text.bytes() {
			let (adv, rows) = glyph_8x12(ch);
			for (row, bits) in rows.iter().enumerate() {
				for col_bit in 0..8 {
					if (bits & (0x80 >> col_bit)) != 0 {
						self.set_px(cx + col_bit, y + row as i32, col);
					}
				}
			}
			cx += adv as i32;
		}
	}

	fn begin_at(&mut self, x: i32, y: i32) {
		let col = self.fg_color;
		let bg = self.bg_color;
		match self.tool {
			PaintTool::Pencil => {
				self.push_undo();
				self.set_px(x, y, col);
				self.drag_start = Some((x, y));
				self.drag_last = Some((x, y));
			}
			PaintTool::Brush => {
				self.push_undo();
				self.draw_disc(x, y, 2, col);
				self.drag_start = Some((x, y));
				self.drag_last = Some((x, y));
			}
			PaintTool::Eraser => {
				self.push_undo();
				self.draw_disc(x, y, 4, bg);
				self.drag_start = Some((x, y));
				self.drag_last = Some((x, y));
			}
			PaintTool::Airbrush => {
				self.push_undo();
				self.spray_airbrush(x, y, col);
				self.drag_start = Some((x, y));
				self.drag_last = Some((x, y));
			}
			PaintTool::Fill => {
				self.push_undo();
				self.flood_fill(x, y, col);
			}
			PaintTool::PickColor => {
				if let Some(sampled) = self.get_px(x, y) {
					self.fg_color = sampled;
				}
			}
			PaintTool::Magnifier => {
				self.zoom = if self.zoom == 1 { 2 } else { 1 };
			}
			PaintTool::Text => {
				self.text_anchor = Some((x, y));
				self.text_buf.clear();
			}
			PaintTool::Polygon => {
				if let Some(&(fx, fy)) = self.polygon_pts.first() {
					if self.polygon_pts.len() >= 3 && (x - fx).abs() <= 6 && (y - fy).abs() <= 6 {
						let last = *self.polygon_pts.last().unwrap();
						self.push_undo();
						self.draw_line_px(last.0, last.1, fx, fy, 0, col);
						self.polygon_pts.clear();
						return;
					}
				}
				if let Some(&last) = self.polygon_pts.last() {
					self.push_undo();
					self.draw_line_px(last.0, last.1, x, y, 0, col);
				} else {
					self.set_px(x, y, col);
				}
				self.polygon_pts.push((x, y));
			}
			PaintTool::FreeFormSelect => {
				self.freeform_pts.clear();
				self.freeform_pts.push((x, y));
				self.drag_start = Some((x, y));
				self.drag_last = Some((x, y));
			}
			PaintTool::Select
			| PaintTool::Line
			| PaintTool::Curve
			| PaintTool::Rectangle
			| PaintTool::Ellipse
			| PaintTool::RoundedRectangle => {
				self.drag_start = Some((x, y));
				self.drag_last = Some((x, y));
			}
		}
	}

	fn move_at(&mut self, x: i32, y: i32) {
		let col = self.fg_color;
		let bg = self.bg_color;
		let prev = self.drag_last.unwrap_or((x, y));
		match self.tool {
			PaintTool::Pencil => {
				self.draw_line_px(prev.0, prev.1, x, y, 0, col);
				self.drag_last = Some((x, y));
			}
			PaintTool::Brush => {
				self.draw_line_px(prev.0, prev.1, x, y, 2, col);
				self.drag_last = Some((x, y));
			}
			PaintTool::Eraser => {
				self.draw_line_px(prev.0, prev.1, x, y, 4, bg);
				self.drag_last = Some((x, y));
			}
			PaintTool::Airbrush => {
				self.spray_airbrush(x, y, col);
				self.drag_last = Some((x, y));
			}
			PaintTool::FreeFormSelect => {
				self.freeform_pts.push((x, y));
				self.drag_last = Some((x, y));
			}
			PaintTool::Select
			| PaintTool::Line
			| PaintTool::Curve
			| PaintTool::Rectangle
			| PaintTool::Ellipse
			| PaintTool::RoundedRectangle => {
				self.drag_last = Some((x, y));
			}
			_ => {}
		}
	}

	fn finish_at(&mut self, x: i32, y: i32) {
		let Some((x0, y0)) = self.drag_start.take() else {
			return;
		};
		self.drag_last = None;
		let col = self.fg_color;
		match self.tool {
			PaintTool::Select => {
				let lx = x0.min(x);
				let ty = y0.min(y);
				let w = (x0 - x).abs().max(1);
				let h = (y0 - y).abs().max(1);
				self.selection = Some(Rect::new(lx, ty, w, h));
			}
			PaintTool::FreeFormSelect => {
				self.freeform_pts.push((x, y));
				let mut min_x = x0;
				let mut max_x = x0;
				let mut min_y = y0;
				let mut max_y = y0;
				for &(px, py) in &self.freeform_pts {
					min_x = min_x.min(px);
					max_x = max_x.max(px);
					min_y = min_y.min(py);
					max_y = max_y.max(py);
				}
				self.selection = Some(Rect::new(min_x, min_y, (max_x - min_x).max(1), (max_y - min_y).max(1)));
			}
			PaintTool::Line => {
				self.push_undo();
				self.draw_line_px(x0, y0, x, y, 0, col);
			}
			PaintTool::Curve => {
				self.push_undo();
				self.draw_curve_px(x0, y0, x, y, col);
			}
			PaintTool::Rectangle => {
				self.push_undo();
				self.draw_rect_px(x0, y0, x, y, col);
			}
			PaintTool::Ellipse => {
				self.push_undo();
				self.draw_ellipse_px(x0, y0, x, y, col);
			}
			PaintTool::RoundedRectangle => {
				self.push_undo();
				self.draw_rounded_rect_px(x0, y0, x, y, col);
			}
			_ => {}
		}
	}

	fn clear_canvas(&mut self) {
		self.push_undo();
		for px in &mut self.pixels {
			*px = self.bg_color;
		}
		self.selection = None;
		self.polygon_pts.clear();
		self.freeform_pts.clear();
	}

	fn flip_horizontal(&mut self) {
		self.push_undo();
		let w = self.canvas_w as usize;
		let h = self.canvas_h as usize;
		for y in 0..h {
			let row = &mut self.pixels[y * w..(y + 1) * w];
			row.reverse();
		}
	}

	fn flip_vertical(&mut self) {
		self.push_undo();
		let w = self.canvas_w as usize;
		let h = self.canvas_h as usize;
		for y in 0..(h / 2) {
			let top = y * w;
			let bot = (h - 1 - y) * w;
			for x in 0..w {
				self.pixels.swap(top + x, bot + x);
			}
		}
	}

	fn invert_colors(&mut self) {
		self.push_undo();
		for px in &mut self.pixels {
			px.r = 255 - px.r;
			px.g = 255 - px.g;
			px.b = 255 - px.b;
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WordPadAlign {
	Left,
	Center,
	Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WordPadLineFmt {
	bold: bool,
	italic: bool,
	underline: bool,
	font_size: u8,
	bullet: bool,
	align: WordPadAlign,
}

impl Default for WordPadLineFmt {
	fn default() -> Self {
		Self {
			bold: false,
			italic: false,
			underline: false,
			font_size: 11,
			bullet: false,
			align: WordPadAlign::Left,
		}
	}
}

#[derive(Clone)]
struct WordPadState {
	current: WordPadLineFmt,
	line_formats: Vec<WordPadLineFmt>,
	undo_stack: Vec<(Vec<String>, usize, usize, Vec<WordPadLineFmt>, WordPadLineFmt)>,
}

impl Default for WordPadState {
	fn default() -> Self {
		Self {
			current: WordPadLineFmt::default(),
			line_formats: vec![WordPadLineFmt::default()],
			undo_stack: Vec::new(),
		}
	}
}

impl WordPadState {
	fn ensure_len(&mut self, len: usize) {
		while self.line_formats.len() < len.max(1) {
			self.line_formats.push(self.current);
		}
		if self.line_formats.len() > len.max(1) {
			self.line_formats.truncate(len.max(1));
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RegInputMode {
	None,
	ModifyValue,
	RenameKey,
	RenameValue,
	Find,
}

#[derive(Clone)]
struct RegeditState {
	app: RegeditApp,
	selected_key_idx: usize,
	selected_val_idx: usize,
	focus_values: bool,
	input_mode: RegInputMode,
	input_buf: String,
	last_find_query: String,
	last_find_idx: usize,
	status_msg: String,
}

impl RegeditState {
	fn new() -> Self {
		Self {
			app: RegeditApp::new(),
			selected_key_idx: 2, // HKEY_LOCAL_MACHINE
			selected_val_idx: 0,
			focus_values: false,
			input_mode: RegInputMode::None,
			input_buf: String::new(),
			last_find_query: String::new(),
			last_find_idx: 0,
			status_msg: "Ready".to_string(),
		}
	}

	fn flattened_keys(&self) -> Vec<(String, usize)> {
		let mut out = Vec::new();
		for hive in [
			RegistryHive::HkeyClassesRoot,
			RegistryHive::HkeyCurrentUser,
			RegistryHive::HkeyLocalMachine,
			RegistryHive::HkeyUsers,
			RegistryHive::HkeyCurrentConfig,
		] {
			self.collect_key_tree(hive.full_name(), 0, &mut out);
		}
		out
	}

	fn collect_key_tree(&self, path: &str, depth: usize, out: &mut Vec<(String, usize)>) {
		out.push((path.to_string(), depth));
		if depth >= 4 {
			return;
		}
		if let Ok(subkeys) = self.app.list_subkeys(path) {
			for sub in subkeys {
				let child = format!("{}\\{}", path, sub);
				self.collect_key_tree(&child, depth + 1, out);
			}
		}
	}

	fn selected_key_path(&self) -> String {
		let keys = self.flattened_keys();
		if keys.is_empty() {
			return RegistryHive::HkeyLocalMachine.full_name().to_string();
		}
		let idx = self.selected_key_idx.min(keys.len() - 1);
		keys[idx].0.clone()
	}

	fn values_for_selected(&self) -> Vec<(String, String, String)> {
		let path = self.selected_key_path();
		let mut out = Vec::new();
		if let Ok(node) = self.app.get_key(&path) {
			let mut names: Vec<&String> = node.values.keys().collect();
			names.sort();
			for name in names {
				if let Some(val) = node.values.get(name) {
					let disp_name = if name.is_empty() { "(Default)".to_string() } else { name.clone() };
					out.push((disp_name, val.type_name().to_string(), val.display_data()));
				}
			}
		}
		if out.is_empty() {
			out.push(("(Default)".to_string(), "REG_SZ".to_string(), "(value not set)".to_string()));
		}
		out
	}

	fn create_new_key(&mut self) {
		let parent = self.selected_key_path();
		let mut n = 1usize;
		loop {
			let candidate = format!("{}\\New Key #{}", parent, n);
			if self.app.get_key(&candidate).is_err() {
				if self.app.create_key(&candidate).is_ok() {
					let keys = self.flattened_keys();
					if let Some(pos) = keys.iter().position(|(p, _)| *p == candidate) {
						self.selected_key_idx = pos;
						self.selected_val_idx = 0;
						self.focus_values = false;
					}
					self.status_msg = format!("Created {}", candidate);
				}
				break;
			}
			n += 1;
		}
	}

	fn create_new_value(&mut self, is_dword: bool) {
		let path = self.selected_key_path();
		let mut n = 1usize;
		loop {
			let name = format!("New Value #{}", n);
			if self.app.get_value(&path, &name).is_err() {
				let val = if is_dword { RegValue::Dword(0) } else { RegValue::Sz(String::new()) };
				if self.app.set_value(&path, &name, val).is_ok() {
					let vals = self.values_for_selected();
					if let Some(pos) = vals.iter().position(|(vn, _, _)| *vn == name) {
						self.selected_val_idx = pos;
						self.focus_values = true;
					}
					self.status_msg = format!("Created value {}", name);
				}
				break;
			}
			n += 1;
		}
	}

	fn begin_modify_value(&mut self) {
		let vals = self.values_for_selected();
		if let Some((name, _, data)) = vals.get(self.selected_val_idx) {
			self.input_mode = RegInputMode::ModifyValue;
			self.input_buf = if data == "(value not set)" { String::new() } else { data.clone() };
			self.status_msg = format!("Modify {}: type new data + Enter", name);
		}
	}

	fn begin_rename(&mut self) {
		if self.focus_values {
			let vals = self.values_for_selected();
			if let Some((name, _, _)) = vals.get(self.selected_val_idx) {
				if name != "(Default)" {
					self.input_mode = RegInputMode::RenameValue;
					self.input_buf = name.clone();
					self.status_msg = format!("Rename value {}: type new name + Enter", name);
				}
			}
		} else {
			let path = self.selected_key_path();
			if let Some((_, leaf)) = path.rsplit_once('\\') {
				self.input_mode = RegInputMode::RenameKey;
				self.input_buf = leaf.to_string();
				self.status_msg = format!("Rename key {}: type new name + Enter", leaf);
			}
		}
	}

	fn begin_find(&mut self) {
		self.input_mode = RegInputMode::Find;
		self.input_buf = self.last_find_query.clone();
		self.status_msg = "Find: type query + Enter".to_string();
	}

	fn delete_selected(&mut self) {
		let path = self.selected_key_path();
		if self.focus_values {
			let vals = self.values_for_selected();
			if let Some((name, _, _)) = vals.get(self.selected_val_idx) {
				let raw_name = if name == "(Default)" { "" } else { name.as_str() };
				if self.app.delete_value(&path, raw_name).is_ok() {
					self.selected_val_idx = self.selected_val_idx.saturating_sub(1);
					self.status_msg = format!("Deleted value {}", name);
				}
			}
		} else if path.contains('\\') && self.app.delete_key(&path).is_ok() {
			self.selected_key_idx = self.selected_key_idx.saturating_sub(1);
			self.selected_val_idx = 0;
			self.status_msg = format!("Deleted key {}", path);
		}
	}

	fn commit_input(&mut self) {
		let mode = self.input_mode;
		let text = self.input_buf.trim().to_string();
		self.input_mode = RegInputMode::None;
		match mode {
			RegInputMode::ModifyValue => {
				let path = self.selected_key_path();
				let vals = self.values_for_selected();
				if let Some((name, typ, _)) = vals.get(self.selected_val_idx) {
					let raw_name = if name == "(Default)" { "" } else { name.as_str() };
					let new_val = if typ == "REG_DWORD" {
						let parsed = if let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
							u32::from_str_radix(hex, 16).unwrap_or(0)
						} else {
							text.parse::<u32>().unwrap_or(0)
						};
						RegValue::Dword(parsed)
					} else {
						RegValue::Sz(text.clone())
					};
					if self.app.set_value(&path, raw_name, new_val).is_ok() {
						self.status_msg = format!("Updated {} = {}", name, text);
					}
				}
			}
			RegInputMode::RenameValue => {
				if text.is_empty() {
					return;
				}
				let path = self.selected_key_path();
				let vals = self.values_for_selected();
				if let Some((old_name, _, _)) = vals.get(self.selected_val_idx) {
					if old_name != "(Default)" && old_name != &text {
						if let Ok(existing) = self.app.get_value(&path, old_name).cloned() {
							let _ = self.app.set_value(&path, &text, existing);
							let _ = self.app.delete_value(&path, old_name);
							let updated = self.values_for_selected();
							if let Some(pos) = updated.iter().position(|(vn, _, _)| *vn == text) {
								self.selected_val_idx = pos;
							}
							self.status_msg = format!("Renamed value {} -> {}", old_name, text);
						}
					}
				}
			}
			RegInputMode::RenameKey => {
				if text.is_empty() || text.contains('\\') {
					return;
				}
				let old_path = self.selected_key_path();
				if let Some((parent, old_leaf)) = old_path.rsplit_once('\\') {
					if old_leaf != text {
						let new_path = format!("{}\\{}", parent, text);
						if let Ok(old_node) = self.app.get_key(&old_path).cloned() {
							if self.app.create_key(&new_path).is_ok() {
								for (vn, vv) in old_node.values {
									let _ = self.app.set_value(&new_path, &vn, vv);
								}
								let _ = self.app.delete_key(&old_path);
								let keys = self.flattened_keys();
								if let Some(pos) = keys.iter().position(|(p, _)| *p == new_path) {
									self.selected_key_idx = pos;
								}
								self.status_msg = format!("Renamed key {} -> {}", old_leaf, text);
							}
						}
					}
				}
			}
			RegInputMode::Find => {
				if !text.is_empty() {
					self.last_find_query = text;
					self.last_find_idx = 0;
					self.find_next();
				}
			}
			RegInputMode::None => {}
		}
	}

	fn find_next(&mut self) {
		if self.last_find_query.is_empty() {
			return;
		}
		let matches = self.app.find(&self.last_find_query, RegFindOptions::default());
		if matches.is_empty() {
			self.status_msg = format!("No match for '{}'", self.last_find_query);
			return;
		}
		let m = &matches[self.last_find_idx % matches.len()];
		self.last_find_idx = (self.last_find_idx + 1) % matches.len();
		let keys = self.flattened_keys();
		if let Some(kpos) = keys.iter().position(|(p, _)| *p == m.full_path) {
			self.selected_key_idx = kpos;
			match &m.kind {
				RegMatchKind::ValueName(vname) | RegMatchKind::ValueData(vname) => {
					let vals = self.values_for_selected();
					if let Some(vpos) = vals.iter().position(|(vn, _, _)| vn == vname) {
						self.selected_val_idx = vpos;
						self.focus_values = true;
					}
				}
				RegMatchKind::KeyName => {
					self.selected_val_idx = 0;
					self.focus_values = false;
				}
			}
		}
		self.status_msg = format!("Found in {}", m.full_path);
	}
}

#[derive(Clone)]
struct DesktopIcon {
	label: String,
	app: WasmAppKind,
	host_app_id: Option<&'static str>,
	rect: Rect,
	selected: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StartCategory {
	Accessories,
	SystemTools,
	DevelopmentTools,
	ElectronApps,
	Games,
	Internet,
	Multimedia,
}

impl StartCategory {
	const ALL: [Self; 7] = [
		Self::Accessories,
		Self::SystemTools,
		Self::DevelopmentTools,
		Self::ElectronApps,
		Self::Games,
		Self::Internet,
		Self::Multimedia,
	];

	fn label(self) -> &'static str {
		match self {
			Self::Accessories => "Accessories",
			Self::SystemTools => "System Tools",
			Self::DevelopmentTools => "Development Tools",
			Self::ElectronApps => "Electron Apps",
			Self::Games => "Games",
			Self::Internet => "Internet",
			Self::Multimedia => "Multimedia",
		}
	}

	fn items(self) -> &'static [(&'static str, WasmAppKind, Option<&'static str>)] {
		match self {
			Self::Accessories => &[
				("Calculator", WasmAppKind::Calculator, None),
				("Command Prompt", WasmAppKind::CmdPrompt, None),
				("Notepad", WasmAppKind::Notepad, None),
				("Paint", WasmAppKind::Paint, None),
				("WordPad", WasmAppKind::WordPad, None),
				("Windows Explorer", WasmAppKind::Explorer, None),
			],
			Self::SystemTools => &[
				("Task Manager", WasmAppKind::TaskManager, None),
				("Control Panel", WasmAppKind::ControlPanel, None),
				("Registry Editor", WasmAppKind::RegEdit, None),
				("Services", WasmAppKind::ControlPanel, Some("services.msc")),
				("System Information", WasmAppKind::SystemInfo, None),
				("Windows PowerShell", WasmAppKind::PowerShell, None),
				("Run...", WasmAppKind::RunDialog, None),
			],
			Self::DevelopmentTools => &[
				("VS Code", WasmAppKind::Notepad, Some("vscode")),
				("Cursor", WasmAppKind::Notepad, Some("cursor")),
				("OpenCode", WasmAppKind::CmdPrompt, Some("opencode")),
				("Antigravity", WasmAppKind::Notepad, Some("antigravity")),
				("IDA Free", WasmAppKind::SystemInfo, Some("vapp-idafree")),
				("Notepad++", WasmAppKind::Notepad, Some("vapp-notepadpp")),
				("Dev-C++", WasmAppKind::Notepad, Some("vapp-dev-cpp")),
			],
			Self::ElectronApps => &[
				("VS Code", WasmAppKind::Notepad, Some("vscode")),
				("Claude", WasmAppKind::Notepad, Some("claude")),
				("Cursor", WasmAppKind::Notepad, Some("cursor")),
				("OpenCode", WasmAppKind::CmdPrompt, Some("opencode")),
				("Antigravity", WasmAppKind::Notepad, Some("antigravity")),
				("Vesktop", WasmAppKind::Explorer, Some("vesktop")),
			],
			Self::Games => &[
				("Prism Launcher (MC)", WasmAppKind::Explorer, Some("prism-launcher")),
			],
			Self::Internet => &[
				("Vesktop", WasmAppKind::Explorer, Some("vesktop")),
				("Claude", WasmAppKind::Notepad, Some("claude")),
				("Windows Help and Support", WasmAppKind::HelpAndSupport, None),
			],
			Self::Multimedia => &[
				("Paint", WasmAppKind::Paint, None),
				("WordPad", WasmAppKind::WordPad, None),
			],
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ContextAction {
	DesktopView,
	DesktopViewSize(u8),
	DesktopSort,
	DesktopSortBy(u8),
	DesktopRefresh,
	DesktopNewFolder,
	DesktopNewTextDoc,
	DesktopNewShortcut,
	DesktopDisplaySettings,
	DesktopProperties,
	DesktopIconOpen(usize),
	DesktopIconRename(usize),
	ExplorerOpen,
	ExplorerCut,
	ExplorerCopy,
	ExplorerPaste,
	ExplorerNewFolder,
	ExplorerDelete,
	ExplorerRename,
	ExplorerRefresh,
	ExplorerProperties,
	ExplorerFolderOptions,
	EditUndo,
	EditCut,
	EditCopy,
	EditPaste,
	EditDelete,
	EditSelectAll,
	CalcStandard,
	CalcScientific,
	PaintNew,
	PaintOpen,
	PaintSaveAs,
	PaintUndo,
	PaintClearSelection,
	PaintFlipH,
	PaintFlipV,
	PaintInvert,
	PaintClear,
	PaintSwapColors,
	PaintResetPalette,
	RegNewKey,
	RegNewStringValue,
	RegNewDwordValue,
	RegModifyValue,
	RegDelete,
	RegRename,
	RegFind,
	TaskMgrEndProcess,
	TaskMgrEndProcessTree,
	TaskMgrSetPriority,
	TaskMgrGoToServices,
	TaskMgrProperties,
	TaskMgrAlwaysOnTop,
	TaskMgrNewTask,
	TaskMgrRefresh,
	TaskbarTaskMgr,
	TaskbarShowDesktop,
	TaskbarMinimizeAll,
	TaskbarCascade,
	TaskbarTileHorizontal,
	TaskbarTileVertical,
	TaskbarLockToggle,
	TaskbarProperties,
	StartOpen,
	StartExplore,
	StartSearch,
	StartRun,
	StartShutDown,
	TrayAdjustDateTime,
	TrayVolumeMixer,
	TrayNetworkSettings,
	CmdPaste,
	CmdClear,
	WindowRestore,
	WindowMove,
	WindowSize,
	WindowMinimize,
	WindowMaximize,
	WindowClose,
	NotepadNew,
	NotepadOpen,
	NotepadSave,
	NotepadSaveAs,
	NotepadFind,
	NotepadReplace,
	NotepadFont,
	NotepadWordWrap,
	NotepadStatusBar,
	NotepadAbout,
	OpenHelpSupport,
	NoOp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct MenuBarOpenState {
	win_id: u32,
	menu_idx: usize,
	selected_item: Option<usize>,
}

#[derive(Clone, Debug)]
struct ContextMenuItem {
	label: &'static str,
	action: ContextAction,
	separator_before: bool,
	enabled: bool,
	checked: bool,
	radio: bool,
	submenu: Vec<ContextMenuItem>,
}

impl ContextMenuItem {
	fn item(label: &'static str, action: ContextAction) -> Self {
		Self {
			label,
			action,
			separator_before: false,
			enabled: true,
			checked: false,
			radio: false,
			submenu: Vec::new(),
		}
	}

	fn sep(mut self) -> Self {
		self.separator_before = true;
		self
	}

	fn with_enabled(mut self, enabled: bool) -> Self {
		self.enabled = enabled;
		self
	}

	fn with_checked(mut self, checked: bool) -> Self {
		self.checked = checked;
		self
	}

	fn with_radio(mut self, radio: bool) -> Self {
		self.radio = radio;
		self
	}

	fn with_submenu(mut self, submenu: Vec<ContextMenuItem>) -> Self {
		self.submenu = submenu;
		self
	}
}

#[derive(Clone, Debug)]
struct ContextMenuState {
	x: i32,
	y: i32,
	width: i32,
	target_win_id: Option<u32>,
	items: Vec<ContextMenuItem>,
	selected_item: Option<usize>,
	open_submenu: Option<usize>,
	sub_selected_item: Option<usize>,
}

impl ContextMenuState {
	const ITEM_H: i32 = 22;

	fn rect(&self) -> Rect {
		let h = 8 + (self.items.len() as i32) * Self::ITEM_H;
		Rect::new(self.x, self.y, self.width, h)
	}

	fn submenu_rect(&self, screen_w: i32, usable_h: i32) -> Option<Rect> {
		let sub_idx = self.open_submenu?;
		let item = self.items.get(sub_idx)?;
		if item.submenu.is_empty() {
			return None;
		}
		let sub_w = compute_menu_width(&item.submenu);
		let sub_h = 8 + (item.submenu.len() as i32) * Self::ITEM_H;
		let parent_r = self.rect();
		let mut sx = parent_r.x + parent_r.w - 2;
		if sx + sub_w > screen_w - 2 {
			sx = (parent_r.x - sub_w + 2).max(2);
		}
		let mut sy = parent_r.y + (sub_idx as i32) * Self::ITEM_H;
		if sy + sub_h > usable_h - 2 {
			sy = (usable_h - sub_h - 2).max(2);
		}
		Some(Rect::new(sx, sy, sub_w, sub_h))
	}
}

#[derive(Clone, Debug)]
struct AltTabState {
	window_ids: Vec<u32>,
	selected_idx: usize,
}

#[derive(Clone, Debug)]
struct FindReplaceDialogState {
	win_id: u32,
	replace_mode: bool,
	find_query: String,
	replace_text: String,
	active_field: u8, // 0 = find, 1 = replace
	status: String,
}

fn vga_color_rgb(nibble: u8) -> u32 {
	match nibble & 0x0F {
		0x0 => 0x000000,
		0x1 => 0x000080,
		0x2 => 0x008000,
		0x3 => 0x008080,
		0x4 => 0x800000,
		0x5 => 0x800080,
		0x6 => 0x808000,
		0x7 => 0xC0C0C0,
		0x8 => 0x808080,
		0x9 => 0x0000FF,
		0xA => 0x00FF00,
		0xB => 0x00FFFF,
		0xC => 0xFF0000,
		0xD => 0xFF00FF,
		0xE => 0xFFFF00,
		0xF => 0xFFFFFF,
		_ => 0xC0C0C0,
	}
}

fn rgba_from_rgb24(rgb: u32) -> Rgba8 {
	Rgba8::new(((rgb >> 16) & 0xFF) as u8, ((rgb >> 8) & 0xFF) as u8, (rgb & 0xFF) as u8, 0xFF)
}

#[derive(Clone)]
struct NativeWasmWindow {
	id: u32,
	app: WasmAppKind,
	title: String,
	exe: String,
	bounds: Rect,
	anim_from: Option<(Rect, Rect, f32)>,
	maximized: bool,
	minimized: bool,
	desktop_idx: usize,
	resizable: bool,
	lines: Vec<String>,
	input_buf: String,
	cmd_cursor: usize,
	cmd_history: Vec<String>,
	cmd_history_idx: Option<usize>,
	cmd_fg: u32,
	cmd_bg: u32,
	cmd_scroll: usize,
	cmd_auto_scroll: bool,
	cmd_cwd: String,
	cmd_sel: Option<((usize, usize), (usize, usize))>,
	cursor_row: usize,
	cursor_col: usize,
	select_all: bool,
	undo_stack: Vec<(Vec<String>, usize, usize)>,
	explorer_loc: ExplorerLoc,
	explorer_nav: ExplorerNavState,
	explorer_history: Vec<ExplorerLoc>,
	explorer_forward_history: Vec<ExplorerLoc>,
	explorer_extra_folders: Vec<(ExplorerLoc, String)>,
	explorer_hit_zones: ExplorerHitZones,
	explorer_hit_zones_size: (i32, i32),
	explorer_sort_col: ExplorerSortColumn,
	explorer_sort_asc: bool,
	cached_frame_key: u64,
	cached_frame_rgba: Vec<u8>,
	cached_frame_w: u32,
	cached_frame_h: u32,
	cached_frame_rev: u64,
	progman_active_group: usize,
	progman_selected_item: Option<usize>,
	selected_row: usize,
	taskmgr_tab: TaskMgrTab,
	taskmgr_nav_collapsed: bool,
	taskmgr_perf_metric: usize,
	taskmgr_efficiency: Vec<String>,
	era_taskmgr: Option<EraTaskMgrState>,
	calc: CalcState,
	control_panel: ControlPanelState,
	paint: Option<PaintState>,
	wordpad: WordPadState,
	ported_wordpad: Option<PortedWordPadState>,
	regedit: Option<RegeditState>,
	ported_regedit: Option<PortedRegEditState>,
	browser: Option<BrowserSession>,
	help_support: Option<HelpSupportState>,
	display_props: Option<DisplayPersonalizationState>,
	run_dlg: Option<RunDialogState>,
	winver_dlg: Option<WinverDialogState>,
	notepad_word_wrap: bool,
	notepad_show_status_bar: bool,
	notepad_file_path: Option<String>,
	recomp_applet: Option<Box<RecompAppletInstance>>,
	recomp_app: Option<Rc<RefCell<RecompAppInstance>>>,
	pure_recomp_window: bool,
	exe_surface_rgba: Vec<u8>,
	exe_surface_w: u32,
	exe_surface_h: u32,
	exe_surface_rev: u64,
	exe_frames_rendered: u64,
	native_port_ticks: u64,
	exe_replacement_mode_primary: bool,
	vab_bundle_id: Option<String>,
}

impl NativeWasmWindow {
	fn invalidate_frame_cache(&mut self) {
		self.cached_frame_rev = self.cached_frame_rev.wrapping_add(1);
	}

	fn has_live_exe_surface(&self) -> bool {
		self.exe_surface_w > 0
			&& self.exe_surface_h > 0
			&& self.exe_surface_rgba.len()
				== (self.exe_surface_w as usize) * (self.exe_surface_h as usize) * 4
	}

	fn active_renderer_tag(&self) -> &'static str {
		if self.exe_replacement_mode_primary && self.has_live_exe_surface() {
			"real_exe_vab"
		} else if (self.pure_recomp_window
			|| matches!(self.app, WasmAppKind::SystemInfo | WasmAppKind::RecompApplet(_)))
			&& self.recomp_app.is_some()
		{
			"pe_recomp_lockstep"
		} else if self.recomp_app.is_some() {
			"native_port_recomp_lockstep"
		} else {
			"native_port_lockstep"
		}
	}
}

fn start_menu_item_label(default_label: &'static str, app: WasmAppKind, edition: WindowsEdition) -> &'static str {
	if app == WasmAppKind::Explorer {
		match edition {
			WindowsEdition::Win8
			| WindowsEdition::Win81
			| WindowsEdition::Win10
			| WindowsEdition::Win11 => "File Explorer",
			_ => "Windows Explorer",
		}
	} else {
		default_label
	}
}

fn to_scrollbar_edition(edition: WindowsEdition) -> ScrollbarEdition {
	match edition {
		WindowsEdition::Win31 => ScrollbarEdition::Win31,
		WindowsEdition::Win95 => ScrollbarEdition::Win95,
		WindowsEdition::Win98 => ScrollbarEdition::Win98,
		WindowsEdition::WinMe => ScrollbarEdition::WinMe,
		WindowsEdition::WinNt4 => ScrollbarEdition::WinNt4,
		WindowsEdition::Win2000 => ScrollbarEdition::Win2000,
		WindowsEdition::WinXp => ScrollbarEdition::WinXp,
		WindowsEdition::WinVista => ScrollbarEdition::WinVista,
		WindowsEdition::Win7 => ScrollbarEdition::Win7,
		WindowsEdition::Win8 | WindowsEdition::Win81 => ScrollbarEdition::Win8,
		WindowsEdition::Win10 => ScrollbarEdition::Win10,
		WindowsEdition::Win11 => ScrollbarEdition::Win11,
	}
}

#[allow(clippy::too_many_arguments)]
fn draw_exact_window_scrollbars(
	surf: &mut Surface,
	edition: WindowsEdition,
	viewport: Rect,
	content_w: i32,
	content_h: i32,
	scroll_x: i32,
	scroll_y: i32,
	v_policy: ScrollbarPolicy,
	h_policy: ScrollbarPolicy,
	pointer: (i32, i32),
) -> ScrollbarVisibility {
	let sb_ed = to_scrollbar_edition(edition);
	let thick = ScrollbarMetrics::for_edition(sb_ed).thickness;
	let vis = compute_scrollbar_visibility(
		viewport.w,
		viewport.h,
		content_w,
		content_h,
		v_policy,
		h_policy,
		thick,
	);
	let fw = surf.width as usize;
	let fh = surf.height as usize;

	if vis.show_v {
		let v_bar_rect = SbRectI32::new(
			viewport.x + viewport.w - thick,
			viewport.y,
			thick.min(viewport.w),
			vis.effective_viewport_h.max(1),
		);
		let mut st = WinScrollbarState::new(
			ScrollbarOrientation::Vertical,
			v_policy,
			content_h,
			vis.effective_viewport_h.max(1),
		);
		st.set_scroll_offset(scroll_y);
		if v_bar_rect.contains(pointer.0, pointer.1) {
			st.bar_hovered = true;
			st.expand_t = 1.0;
			st.hovered_part = st.hit_test(sb_ed, v_bar_rect, pointer.0, pointer.1);
		}
		render_scrollbar_rgba32(&mut surf.pixels, fw, fh, sb_ed, &st, v_bar_rect);
	}
	if vis.show_h {
		let h_bar_rect = SbRectI32::new(
			viewport.x,
			viewport.y + viewport.h - thick,
			vis.effective_viewport_w.max(1),
			thick.min(viewport.h),
		);
		let mut st = WinScrollbarState::new(
			ScrollbarOrientation::Horizontal,
			h_policy,
			content_w,
			vis.effective_viewport_w.max(1),
		);
		st.set_scroll_offset(scroll_x);
		if h_bar_rect.contains(pointer.0, pointer.1) {
			st.bar_hovered = true;
			st.expand_t = 1.0;
			st.hovered_part = st.hit_test(sb_ed, h_bar_rect, pointer.0, pointer.1);
		}
		render_scrollbar_rgba32(&mut surf.pixels, fw, fh, sb_ed, &st, h_bar_rect);
	}
	if vis.show_corner {
		let corner_rect = SbRectI32::new(
			viewport.x + viewport.w - thick,
			viewport.y + viewport.h - thick,
			thick.min(viewport.w),
			thick.min(viewport.h),
		);
		render_scrollbar_corner_rgba32(&mut surf.pixels, fw, fh, sb_ed, corner_rect);
	}
	vis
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

const WIN7_START_MENU_W: i32 = 404;
const WIN7_START_MENU_H: i32 = 376;
const WIN7_START_LEFT_W: i32 = 240;
const WIN7_START_MFU_TOP_OFF: i32 = 12;
const WIN7_START_MFU_ROW_H: i32 = 36;
const WIN7_START_RIGHT_X_OFF: i32 = 256;
const WIN7_START_RIGHT_W: i32 = 140;
const WIN7_START_RIGHT_TOP_OFF: i32 = 40;
const WIN7_START_RIGHT_ROW_H: i32 = 32;

const WIN7_START_PLACES: [(&str, u32, WasmAppKind); 8] = [
	(DEFAULT_USER_NAME, ICON_ID_USER_AVATAR, WasmAppKind::Explorer),
	("Documents", ICON_ID_LIBRARIES, WasmAppKind::Explorer),
	("Pictures", ICON_ID_LIBRARIES, WasmAppKind::Explorer),
	("Music", ICON_ID_LIBRARIES, WasmAppKind::Explorer),
	("Computer", ICON_ID_COMPUTER, WasmAppKind::Explorer),
	("Control Panel", ICON_ID_CONTROL_PANEL, WasmAppKind::ControlPanel),
	("Default Programs", ICON_ID_CONTROL_PANEL, WasmAppKind::ControlPanel),
	("Help and Support", ICON_ID_HELP, WasmAppKind::HelpAndSupport),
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
	action_center: Option<Rect>,
	show_desktop: Option<Rect>,
}

const NETWORK_LIST: [(&str, u8); 3] = [
	("Ethernet", 4),
	("HomeWiFi-5G", 4),
	("OfficeNet", 3),
];

#[derive(Clone, Debug)]
struct UploadedFontAtlas {
	atlas_w: u32,
	cell_w: u32,
	cell_h: u32,
	cov_rgb: Vec<[u8; 3]>,
	widths: [u8; FONT_ATLAS_CHAR_COUNT],
}

impl UploadedFontAtlas {
	fn advance_for(&self, ch: u8) -> i32 {
		if ch >= FONT_ATLAS_FIRST_CHAR && (ch - FONT_ATLAS_FIRST_CHAR) < FONT_ATLAS_CHAR_COUNT as u8 {
			self.widths[(ch - FONT_ATLAS_FIRST_CHAR) as usize].max(1) as i32
		} else {
			self.widths[0].max(4) as i32
		}
	}
}

thread_local! {
	static ACTIVE_FONT_ATLAS: RefCell<Option<Rc<UploadedFontAtlas>>> = const { RefCell::new(None) };
	static ACTIVE_FONT_ATLAS_BOLD: RefCell<Option<Rc<UploadedFontAtlas>>> = const { RefCell::new(None) };
	static ACTIVE_FONT_ATLAS_SMALL: RefCell<Option<Rc<UploadedFontAtlas>>> = const { RefCell::new(None) };
	static ACTIVE_FONT_ATLAS_LARGE: RefCell<Option<Rc<UploadedFontAtlas>>> = const { RefCell::new(None) };
	static ACTIVE_MONO_FONT_ATLAS: RefCell<Option<Rc<UploadedFontAtlas>>> = const { RefCell::new(None) };
}

struct FontAtlasGuard {
	prev: Option<Rc<UploadedFontAtlas>>,
	prev_bold: Option<Rc<UploadedFontAtlas>>,
	prev_small: Option<Rc<UploadedFontAtlas>>,
	prev_large: Option<Rc<UploadedFontAtlas>>,
	prev_mono: Option<Rc<UploadedFontAtlas>>,
}

impl FontAtlasGuard {
	#[cfg(test)]
	fn push(atlas: Option<Rc<UploadedFontAtlas>>, mono_atlas: Option<Rc<UploadedFontAtlas>>) -> Self {
		Self::push_all(atlas, None, None, None, mono_atlas)
	}

	fn push_all(
		atlas: Option<Rc<UploadedFontAtlas>>,
		bold_atlas: Option<Rc<UploadedFontAtlas>>,
		small_atlas: Option<Rc<UploadedFontAtlas>>,
		large_atlas: Option<Rc<UploadedFontAtlas>>,
		mono_atlas: Option<Rc<UploadedFontAtlas>>,
	) -> Self {
		let prev = ACTIVE_FONT_ATLAS.with(|slot| slot.replace(atlas));
		let prev_bold = ACTIVE_FONT_ATLAS_BOLD.with(|slot| slot.replace(bold_atlas));
		let prev_small = ACTIVE_FONT_ATLAS_SMALL.with(|slot| slot.replace(small_atlas));
		let prev_large = ACTIVE_FONT_ATLAS_LARGE.with(|slot| slot.replace(large_atlas));
		let prev_mono = ACTIVE_MONO_FONT_ATLAS.with(|slot| slot.replace(mono_atlas));
		Self {
			prev,
			prev_bold,
			prev_small,
			prev_large,
			prev_mono,
		}
	}
}

impl Drop for FontAtlasGuard {
	fn drop(&mut self) {
		let prev = self.prev.take();
		let prev_bold = self.prev_bold.take();
		let prev_small = self.prev_small.take();
		let prev_large = self.prev_large.take();
		let prev_mono = self.prev_mono.take();
		ACTIVE_FONT_ATLAS.with(|slot| {
			let _ = slot.replace(prev);
		});
		ACTIVE_FONT_ATLAS_BOLD.with(|slot| {
			let _ = slot.replace(prev_bold);
		});
		ACTIVE_FONT_ATLAS_SMALL.with(|slot| {
			let _ = slot.replace(prev_small);
		});
		ACTIVE_FONT_ATLAS_LARGE.with(|slot| {
			let _ = slot.replace(prev_large);
		});
		ACTIVE_MONO_FONT_ATLAS.with(|slot| {
			let _ = slot.replace(prev_mono);
		});
	}
}

fn edition_uses_aa_font(edition: WindowsEdition) -> bool {
	!matches!(edition, WindowsEdition::Win31)
}

/// Self-contained Windows desktop host exposed over the `vibe-wasm` C ABI.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SearchFilterTab {
	All,
	Apps,
	Documents,
	Web,
	More,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SearchMatchCategory {
	App,
	Settings,
	Document,
}

impl SearchMatchCategory {
	fn label(self) -> &'static str {
		match self {
			Self::App => "App",
			Self::Settings => "Control panel",
			Self::Document => "Document",
		}
	}

	fn section_header(self) -> &'static str {
		match self {
			Self::App => "Apps",
			Self::Settings => "Settings",
			Self::Document => "Documents",
		}
	}
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum SearchActionTarget {
	App(WasmAppKind),
	CatalogCmd(&'static str),
	HostApp(&'static str),
	ExplorerLoc(ExplorerLoc),
	Document {
		name: &'static str,
		folder: ExplorerLoc,
	},
}

#[derive(Clone, Debug)]
struct SearchEntry {
	title: &'static str,
	subtitle: &'static str,
	keywords: &'static str,
	category: SearchMatchCategory,
	icon_app: WasmAppKind,
	target: SearchActionTarget,
}

#[derive(Clone, Debug)]
struct SearchFlyoutLayout {
	panel: Rect,
	input_rect: Option<Rect>,
	tabs: Vec<(SearchFilterTab, &'static str, Rect)>,
	top_app_tiles: Vec<(usize, Rect)>,
	recent_rows: Vec<(usize, Rect)>,
	result_rows: Vec<(usize, Rect)>,
	preview_pane: Option<Rect>,
	action_open: Option<Rect>,
	action_admin: Option<Rect>,
	action_location: Option<Rect>,
}

struct ActiveFileDialog {
	owner_win_id: u32,
	owner_app: WasmAppKind,
	dialog: ExplorerFileDialog,
	bounds: Rect,
	last_click: Option<(i32, i32, f64)>,
}

struct ActiveFontDialog {
	owner_win_id: u32,
	dialog: ChooseFontDialog,
	bounds: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CaptionBtnKind {
	Minimize,
	Maximize,
	Close,
}

#[derive(Clone, Copy, Debug)]
struct DesktopIconDrag {
	idx: usize,
	offset_x: i32,
	offset_y: i32,
	start_x: i32,
	start_y: i32,
	active: bool,
}

const RESIZE_EDGE_LEFT: u8 = 1;
const RESIZE_EDGE_RIGHT: u8 = 2;
const RESIZE_EDGE_TOP: u8 = 4;
const RESIZE_EDGE_BOTTOM: u8 = 8;

#[derive(Clone, Copy, Debug)]
struct WindowResizeState {
	win_id: u32,
	edges: u8,
	start_x: i32,
	start_y: i32,
	start_bounds: Rect,
}

fn hit_test_resize_edges(bounds: Rect, x: i32, y: i32, edge: i32) -> u8 {
	if !rect_contains(bounds, x, y) {
		return 0;
	}
	let mut mask = 0u8;
	if (x - bounds.x) < edge {
		mask |= RESIZE_EDGE_LEFT;
	}
	if (bounds.x + bounds.w - 1 - x) < edge {
		mask |= RESIZE_EDGE_RIGHT;
	}
	if (y - bounds.y) < edge {
		mask |= RESIZE_EDGE_TOP;
	}
	if (bounds.y + bounds.h - 1 - y) < edge {
		mask |= RESIZE_EDGE_BOTTOM;
	}
	mask
}

fn window_min_size(app: WasmAppKind) -> (i32, i32) {
	match app {
		WasmAppKind::TaskManager => (360, 280),
		WasmAppKind::Explorer | WasmAppKind::ControlPanel | WasmAppKind::InternetExplorer => (360, 240),
		WasmAppKind::Paint | WasmAppKind::WordPad | WasmAppKind::RegEdit => (320, 220),
		_ => (240, 160),
	}
}

fn app_is_resizable(app: WasmAppKind) -> bool {
	!matches!(
		app,
		WasmAppKind::Calculator
			| WasmAppKind::RunDialog
			| WasmAppKind::WinVer
			| WasmAppKind::FolderOptions
	)
}

pub struct NativeWinWasm {
	edition: WindowsEdition,
	sub_edition: ClassicSubEdition,
	dwm_style: DwmStyle,
	luna_engine: LunaThemeEngine,
	luna_scheme: LunaColorScheme,
	win7_colorization: CGlassColorizationParameters,
	wallpaper_preset: WallpaperPreset,
	wallpaper_rgba: Option<(WallpaperPreset, u32, u32, Vec<u8>)>,
	wallpaper_cache: Option<(u32, u32, Vec<u32>)>,
	real_icons: HashMap<u32, (u32, u32, Vec<u8>)>,
	msstyles_parts: HashMap<u32, (u32, u32, [u16; 4], Vec<u8>)>,
	comdlg_session: Comdlg32Session,
	active_file_dialog: Option<ActiveFileDialog>,
	active_font_dialog: Option<ActiveFontDialog>,
	font_atlas: Option<Rc<UploadedFontAtlas>>,
	font_atlas_bold: Option<Rc<UploadedFontAtlas>>,
	font_atlas_small: Option<Rc<UploadedFontAtlas>>,
	font_atlas_large: Option<Rc<UploadedFontAtlas>>,
	mono_font_atlas: Option<Rc<UploadedFontAtlas>>,
	tooltip_hover_target: Option<u32>,
	tooltip_hover_ms: f32,
	tooltip_anchor_px: (i32, i32),
	cached_desktop_key: u64,
	cached_desktop_rgba: Vec<u8>,
	cached_desktop_rev: u64,
	explorer_single_click: bool,
	session: NativeWindowsSession,
	cmd: CmdRuntime,
	ps_env: AdminEnv,
	bash_session: BashSession,
	rename_editor: InlineRenameEditor,
	start_ctrl: Option<StartHotController>,
	width: u32,
	height: u32,
	wallpaper: Surface,
	framebuffer: Surface,
	blur_scratch: BlurScratch,
	gaussian_scratch: GaussianBlurScratch,
	glass_blur_surface: Surface,
	argb_scratch: Vec<u32>,
	scratch_rgba: Vec<u8>,
	desktop_icons: Vec<DesktopIcon>,
	hovered_desktop_icon: Option<usize>,
	dragging_icon: Option<DesktopIconDrag>,
	captured_caption_btn: Option<(u32, CaptionBtnKind)>,
	explorer_col_resizing: Option<u32>,
	win81_start: Win81StartScreen,
	win10_start: Win10StartMenuState,
	win11_start: Win11StartMenuState,
	start_anim: StartMenuAnimState,
	clock_year: u32,
	clock_month: u32,
	clock_day: u32,
	clock_hour: u32,
	clock_minute: u32,
	windows: Vec<NativeWasmWindow>,
	next_win_id: u32,
	active_win_id: Option<u32>,
	dragging: Option<(u32, i32, i32)>,
	resizing: Option<WindowResizeState>,
	maximized_drag_pending: Option<(u32, i32, i32)>,
	last_titlebar_click: Option<(u32, f64, i32, i32)>,
	open_menubar: Option<MenuBarOpenState>,
	painting_win: Option<u32>,
	cmd_selecting_win: Option<u32>,
	pointer_x: i32,
	pointer_y: i32,
	buttons: u8,
	start_open: bool,
	search_open: bool,
	task_view_open: bool,
	virtual_desktops: Vec<String>,
	active_desktop: usize,
	virtual_files: HashMap<String, Vec<String>>,
	search_query: String,
	search_tab: SearchFilterTab,
	search_selected_idx: usize,
	search_recent: Vec<String>,
	start_all_programs: bool,
	start_category: Option<StartCategory>,
	start_selected_idx: Option<usize>,
	start_hover_left: Option<usize>,
	start_hover_right: Option<usize>,
	win7_start_preview_icon: Option<u32>,
	start_sub_selected_idx: usize,
	pending_host_launch: Option<String>,
	pending_exe_events: Vec<String>,
	context_menu: Option<ContextMenuState>,
	desktop_icon_size: u8,
	desktop_sort_mode: u8,
	taskbar_locked: bool,
	alt_tab_state: Option<AltTabState>,
	shutdown_dialog_open: bool,
	find_replace_dialog: Option<FindReplaceDialogState>,
	rename_explorer_target: Option<(u32, usize)>,
	active_flyout: TrayFlyout,
	calendar_flyout: CalendarFlyoutState,
	volume_flyout: VolumeFlyoutState,
	network_flyout: NetworkFlyoutState,
	profile_menu: ProfileMenuState,
	volume_level: u8,
	volume_muted: bool,
	wifi_connected: bool,
	selected_network: usize,
	shift_held: bool,
	ctrl_held: bool,
	alt_held: bool,
	win_held: bool,
	clipboard: String,
	explorer_clipboard: Option<(String, bool)>,
	dirty: bool,
	frame_count: u64,
	elapsed_ms: f64,
	last_icon_click: Option<(usize, f64, i32, i32)>,
	last_explorer_click: Option<(u32, usize, f64)>,
	last_cpl_click: Option<(u32, i32, i32, f64)>,
	last_progman_click: Option<(u32, usize, f64)>,
	cpu_history: [u8; 40],
	mem_history: [u8; 40],
	status_json: String,
	snapshot_buf: Vec<u8>,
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
		let wallpaper_cache = Some(pack_surface_u32(&wallpaper));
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
			luna_scheme: LunaColorScheme::Blue,
			win7_colorization: CGlassColorizationParameters::win7_sky_default(),
			wallpaper_preset: WallpaperPreset::EditionDefault,
			wallpaper_rgba: None,
			wallpaper_cache,
			real_icons: HashMap::new(),
			msstyles_parts: HashMap::new(),
			comdlg_session: Comdlg32Session::default(),
			active_file_dialog: None,
			active_font_dialog: None,
			font_atlas: None,
			font_atlas_bold: None,
			font_atlas_small: None,
			font_atlas_large: None,
			mono_font_atlas: None,
			tooltip_hover_target: None,
			tooltip_hover_ms: 0.0,
			tooltip_anchor_px: (0, 0),
			cached_desktop_key: 0,
			cached_desktop_rgba: Vec::new(),
			cached_desktop_rev: 0,
			explorer_single_click: false,
			session,
			cmd: CmdRuntime::new(),
			ps_env: AdminEnv::default(),
			bash_session: BashSession::new(),
			rename_editor: InlineRenameEditor::new(),
			start_ctrl,
			width: w,
			height: h,
			wallpaper,
			framebuffer,
			blur_scratch: BlurScratch::new(),
			gaussian_scratch: GaussianBlurScratch::new(),
			glass_blur_surface: Surface::new(0, 0, Rgba8::default()),
			argb_scratch: Vec::new(),
			scratch_rgba: Vec::new(),
			desktop_icons,
			hovered_desktop_icon: None,
			dragging_icon: None,
			captured_caption_btn: None,
			explorer_col_resizing: None,
			win81_start: Win81StartScreen::new(w as i32, h as i32),
			win10_start: Win10StartMenuState::default_fluent(),
			win11_start: Win11StartMenuState::default_mica(),
			start_anim: StartMenuAnimState::new(start_menu_era_for(edition)),
			clock_year: 2026,
			clock_month: 1,
			clock_day: 1,
			clock_hour: 12,
			clock_minute: 0,
			windows: Vec::new(),
			next_win_id: 1,
			active_win_id: None,
			dragging: None,
			resizing: None,
			maximized_drag_pending: None,
			last_titlebar_click: None,
			open_menubar: None,
			painting_win: None,
			cmd_selecting_win: None,
			pointer_x: (w / 2) as i32,
			pointer_y: (h / 2) as i32,
			buttons: 0,
			start_open: false,
			search_open: false,
			task_view_open: false,
			virtual_desktops: vec!["Desktop 1".to_string()],
			active_desktop: 0,
			virtual_files: HashMap::new(),
			search_query: String::new(),
			search_tab: SearchFilterTab::All,
			search_selected_idx: 0,
			search_recent: vec![
				"Notepad".to_string(),
				"File Explorer".to_string(),
				"Command Prompt".to_string(),
				"readme.txt".to_string(),
			],
			start_all_programs: false,
			start_category: None,
			start_selected_idx: None,
			start_hover_left: None,
			start_hover_right: None,
			win7_start_preview_icon: None,
			start_sub_selected_idx: 0,
			pending_host_launch: None,
			pending_exe_events: Vec::new(),
			context_menu: None,
			desktop_icon_size: 1,
			desktop_sort_mode: 0,
			taskbar_locked: true,
			alt_tab_state: None,
			shutdown_dialog_open: false,
			find_replace_dialog: None,
			rename_explorer_target: None,
			active_flyout: TrayFlyout::None,
			calendar_flyout: CalendarFlyoutState::new(calendar_era_for(edition), 2026, 1, 1, 12, 0, 0),
			volume_flyout: {
				let mut vf = VolumeFlyoutState::new(volume_era_for(edition));
				vf.set_master_volume(72);
				vf
			},
			network_flyout: NetworkFlyoutState::new(network_era_for(edition)),
			profile_menu: ProfileMenuState::new(profile_menu_era_for(edition)),
			volume_level: 72,
			volume_muted: false,
			wifi_connected: true,
			selected_network: 0,
			shift_held: false,
			ctrl_held: false,
			alt_held: false,
			win_held: false,
			clipboard: String::new(),
			explorer_clipboard: None,
			dirty: true,
			frame_count: 0,
			elapsed_ms: 0.0,
			last_icon_click: None,
			last_explorer_click: None,
			last_cpl_click: None,
			last_progman_click: None,
			cpu_history,
			mem_history,
			status_json: String::new(),
			snapshot_buf: Vec::new(),
		};

		match (edition, sub_edition) {
			(WindowsEdition::Win31, ClassicSubEdition::Win101 | ClassicSubEdition::Win203) => {
				host.open_app_window(WasmAppKind::MsDosExecutive);
			}
			(WindowsEdition::Win31, ClassicSubEdition::Win30 | ClassicSubEdition::None) => {
				host.open_app_window(WasmAppKind::ProgramManager);
			}
			_ => {}
		}

		host.render_internal();
		host
	}

	pub fn edition_id(&self) -> u32 {
		edition_id_for(self.edition)
	}

	pub fn effective_edition_name(&self) -> &'static str {
		effective_edition_name(self.edition, self.sub_edition)
	}

	fn launch_app(&mut self, app: WasmAppKind) -> u32 {
		self.session.launch(app.exe_name());
		self.open_app_window(app)
	}

	fn enqueue_host_launch(&mut self, app_id: &str) {
		self.pending_host_launch = Some(app_id.to_string());
		self.dirty = true;
	}

	pub fn take_host_launch(&mut self) -> Option<String> {
		self.pending_host_launch.take()
	}

	fn push_exe_event(&mut self, event_json: String) {
		if self.pending_exe_events.len() >= 2048 {
			self.pending_exe_events.remove(0);
		}
		self.pending_exe_events.push(event_json);
	}

	fn emit_exe_open_event(&mut self, win_id: u32) {
		let edition = self.effective_edition_name().to_string();
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return;
		};
		let bounds = self.effective_bounds(win);
		let metrics = self.window_chrome_metrics(bounds, win.maximized);
		let cr = metrics.client_rect;
		let ev = serde_json::json!({
			"type": "open",
			"winId": win.id,
			"exe": win.exe,
			"bundleId": win.vab_bundle_id,
			"title": win.title,
			"edition": edition,
			"width": cr.w.max(1),
			"height": cr.h.max(1),
		})
		.to_string();
		self.push_exe_event(ev);
	}

	fn emit_exe_resize_event(&mut self, win_id: u32) {
		let edition = self.effective_edition_name().to_string();
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return;
		};
		let bounds = self.effective_bounds(win);
		let metrics = self.window_chrome_metrics(bounds, win.maximized);
		let cr = metrics.client_rect;
		let ev = serde_json::json!({
			"type": "resize",
			"winId": win.id,
			"exe": win.exe,
			"bundleId": win.vab_bundle_id,
			"edition": edition,
			"width": cr.w.max(1),
			"height": cr.h.max(1),
		})
		.to_string();
		self.push_exe_event(ev);
	}

	fn emit_exe_pointer_event(
		&mut self,
		win_id: u32,
		action: &str,
		rx: i32,
		ry: i32,
		buttons: u8,
	) {
		let edition = self.effective_edition_name().to_string();
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return;
		};
		let ev = serde_json::json!({
			"type": "pointer",
			"action": action,
			"winId": win.id,
			"exe": win.exe,
			"bundleId": win.vab_bundle_id,
			"edition": edition,
			"x": rx,
			"y": ry,
			"buttons": buttons,
		})
		.to_string();
		self.push_exe_event(ev);
	}

	fn emit_exe_key_event(&mut self, win_id: u32, scancode: u32, pressed: bool) {
		let edition = self.effective_edition_name().to_string();
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return;
		};
		let code = scancode & 0xFF;
		let ch = if pressed && code <= 0xFF {
			scancode_to_ascii(code as u8, self.shift_held).map(|c| c.to_string())
		} else {
			None
		};
		let ev = serde_json::json!({
			"type": "key",
			"winId": win.id,
			"exe": win.exe,
			"bundleId": win.vab_bundle_id,
			"edition": edition,
			"scancode": scancode,
			"pressed": pressed,
			"char": ch,
			"shift": self.shift_held,
			"ctrl": self.ctrl_held,
			"alt": self.alt_held,
		})
		.to_string();
		self.push_exe_event(ev);
	}

	fn emit_exe_close_event_for_window(&mut self, win: &NativeWasmWindow) {
		let edition = self.effective_edition_name().to_string();
		let ev = serde_json::json!({
			"type": "close",
			"winId": win.id,
			"exe": win.exe,
			"bundleId": win.vab_bundle_id,
			"edition": edition,
		})
		.to_string();
		self.push_exe_event(ev);
	}

	fn close_window_at(&mut self, pos: usize) -> Option<NativeWasmWindow> {
		if pos >= self.windows.len() {
			return None;
		}
		let removed = self.windows.remove(pos);
		self.emit_exe_close_event_for_window(&removed);
		Some(removed)
	}

	fn close_window_by_id(&mut self, id: u32) -> bool {
		if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
			self.close_window_at(pos);
			true
		} else {
			false
		}
	}

	pub fn set_exe_surface(&mut self, win_id: u32, w: u32, h: u32, rgba: Vec<u8>) -> bool {
		let Some(expected_len) = (w as usize)
			.checked_mul(h as usize)
			.and_then(|px| px.checked_mul(4))
		else {
			return false;
		};
		if w == 0 || h == 0 || rgba.len() != expected_len {
			return false;
		}
		let Some(win) = self.windows.iter_mut().find(|win| win.id == win_id) else {
			return false;
		};
		win.exe_surface_rgba = rgba;
		win.exe_surface_w = w;
		win.exe_surface_h = h;
		win.exe_surface_rev = win.exe_surface_rev.wrapping_add(1);
		win.invalidate_frame_cache();
		self.dirty = true;
		true
	}

	pub fn clear_exe_surface(&mut self, win_id: u32) -> bool {
		let Some(win) = self.windows.iter_mut().find(|win| win.id == win_id) else {
			return false;
		};
		win.exe_surface_rgba.clear();
		win.exe_surface_w = 0;
		win.exe_surface_h = 0;
		win.exe_surface_rev = win.exe_surface_rev.wrapping_add(1);
		win.invalidate_frame_cache();
		self.dirty = true;
		true
	}

	pub fn poll_exe_events_json(&mut self) -> String {
		if self.pending_exe_events.is_empty() {
			return "[]".to_string();
		}
		let drained: Vec<String> = self.pending_exe_events.drain(..).collect();
		format!("[{}]", drained.join(","))
	}

	pub fn poll_exe_events_into(&mut self, out: &mut [u8]) -> usize {
		if self.pending_exe_events.is_empty() || out.len() < 2 {
			return 0;
		}
		let mut buf = String::from("[");
		let mut count = 0usize;
		for ev in &self.pending_exe_events {
			let extra = if count == 0 { ev.len() } else { ev.len() + 1 };
			if buf.len() + extra + 1 > out.len() {
				break;
			}
			if count > 0 {
				buf.push(',');
			}
			buf.push_str(ev);
			count += 1;
		}
		if count == 0 {
			return 0;
		}
		buf.push(']');
		self.pending_exe_events.drain(..count);
		let bytes = buf.as_bytes();
		out[..bytes.len()].copy_from_slice(bytes);
		bytes.len()
	}

	fn open_app_window(&mut self, app: WasmAppKind) -> u32 {
		let id = self.open_app_window_internal(app, true);
		id
	}

	fn open_app_window_internal(&mut self, app: WasmAppKind, emit_open: bool) -> u32 {
		let eff_name = self.effective_edition_name();
		let offset = (self.windows.len() as i32 % 5) * 24;
		let (bx, by, bw, bh) = match app {
			WasmAppKind::Calculator => match self.edition {
				WindowsEdition::Win10 | WindowsEdition::Win11 => (180 + offset, 96 + offset, 320, 500),
				_ => (180 + offset, 96 + offset, 260, 322),
			},
			WasmAppKind::ControlPanel => (96 + offset, 48 + offset, 680, 460),
			WasmAppKind::Explorer => (92 + offset, 44 + offset, 760, 520),
			WasmAppKind::Paint => (96 + offset, 48 + offset, 580, 412),
			WasmAppKind::TaskManager => {
				if self.edition == WindowsEdition::Win11 {
					(100 + offset, 48 + offset, 760, 500)
				} else {
					(140 + offset, 64 + offset, 540, 412)
				}
			}
			WasmAppKind::Notepad => (120 + offset, 60 + offset, 580, 384),
			WasmAppKind::WordPad => (108 + offset, 48 + offset, 680, 440),
			WasmAppKind::RegEdit => (104 + offset, 52 + offset, 660, 424),
			WasmAppKind::DisplayProperties => {
				if display_edition_for(self.edition).is_classic_property_sheet() {
					(140 + offset, 48 + offset, 436, 472)
				} else {
					(96 + offset, 44 + offset, 760, 520)
				}
			}
			WasmAppKind::FolderOptions => (170 + offset, 96 + offset, 420, 260),
			WasmAppKind::RunDialog => (
				120 + offset,
				180 + offset,
				shell_dialogs::RUN_DLG_DEFAULT_WIDTH as i32 + 16,
				shell_dialogs::RUN_DLG_DEFAULT_HEIGHT as i32 + 38,
			),
			WasmAppKind::WinVer => (
				160 + offset,
				76 + offset,
				shell_dialogs::WINVER_DEFAULT_WIDTH as i32 + 16,
				shell_dialogs::WINVER_DEFAULT_HEIGHT as i32 + 38,
			),
			WasmAppKind::HelpAndSupport => (116 + offset, 48 + offset, 760, 520),
			WasmAppKind::InternetExplorer => (88 + offset, 44 + offset, 780, 520),
			WasmAppKind::MsDosExecutive => (64, 40, 560, 360),
			// Authentic Win 3.1 PROGMAN.INI default [Settings] Window=68 48 580 384 1 (512x336).
			WasmAppKind::ProgramManager => (68, 48, 512, 336),
			WasmAppKind::RecompApplet(kind) => {
				let (cw, ch) = kind.default_size();
				(120 + offset, 52 + offset, cw, ch)
			}
			_ => (108 + offset, 56 + offset, 580, 356),
		};

		let lines = match app {
			WasmAppKind::CmdPrompt => cmd_banner_lines(self.edition, self.sub_edition),
			WasmAppKind::PowerShell => vec![
				"Windows PowerShell".to_string(),
				"Copyright (C) Microsoft Corporation. All rights reserved.".to_string(),
				String::new(),
			],
			WasmAppKind::Notepad | WasmAppKind::WordPad => vec![String::new()],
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
			Some(PaintState::new(480, 280))
		} else {
			None
		};
		let regedit = if app == WasmAppKind::RegEdit {
			Some(RegeditState::new())
		} else {
			None
		};
		let ported_regedit = if app == WasmAppKind::RegEdit {
			Some(PortedRegEditState::new())
		} else {
			None
		};
		let ported_wordpad = if app == WasmAppKind::WordPad {
			Some(PortedWordPadState::new(wordpad_chrome_for(self.edition)))
		} else {
			None
		};
		let browser = if app == WasmAppKind::InternetExplorer {
			Some(BrowserSession::new(browser_edition_for(self.edition)))
		} else {
			None
		};
		let help_support = if app == WasmAppKind::HelpAndSupport {
			Some(HelpSupportState::new(help_edition_for(self.edition)))
		} else {
			None
		};
		let display_props = if app == WasmAppKind::DisplayProperties {
			Some(DisplayPersonalizationState::new(display_edition_for(self.edition)))
		} else {
			None
		};
		let run_dlg = if app == WasmAppKind::RunDialog {
			Some(RunDialogState::new(dialog_era_for(self.edition)))
		} else {
			None
		};
		let winver_dlg = if app == WasmAppKind::WinVer {
			Some(
				WinverDialogState::new(shell_dialog_edition_for(self.edition))
					.with_physical_memory_bytes(4 * 1024 * 1024 * 1024),
			)
		} else {
			None
		};
		let era_taskmgr = if app == WasmAppKind::TaskManager {
			Some(EraTaskMgrState::with_sample_data(taskmgr_era_for(self.edition)))
		} else {
			None
		};
		let explorer_loc = if app == WasmAppKind::ControlPanel {
			ExplorerLoc::ControlPanel
		} else {
			ExplorerLoc::Computer
		};
		let (cmd_bg, cmd_fg) = if app == WasmAppKind::PowerShell {
			(0x012456, 0xEEEDF0)
		} else {
			(0x000000, 0xC0C0C0)
		};

		let initial_title = if app == WasmAppKind::Explorer {
			explorer_loc.window_title(self.edition).to_string()
		} else {
			app.title(self.edition).to_string()
		};

		let win = NativeWasmWindow {
			id,
			app,
			title: initial_title,
			exe: app.exe_name().to_string(),
			bounds: Rect::new(
				bx.clamp(8, (self.width as i32 - 120).max(8)),
				by.clamp(8, (self.height as i32 - 120).max(8)),
				bw.min(max_w),
				bh.min(max_h),
			),
			anim_from: None,
			maximized: false,
			minimized: false,
			desktop_idx: self.active_desktop,
			resizable: app_is_resizable(app),
			lines,
			input_buf: String::new(),
			cmd_cursor: 0,
			cmd_history: Vec::new(),
			cmd_history_idx: None,
			cmd_fg,
			cmd_bg,
			cmd_scroll: 0,
			cmd_auto_scroll: true,
			cmd_cwd: user_profile_dir(self.edition).to_string(),
			cmd_sel: None,
			cursor_row: 0,
			cursor_col: 0,
			select_all: false,
			undo_stack: Vec::new(),
			explorer_loc,
			explorer_nav: ExplorerNavState::new(explorer_loc.path_label(self.edition)),
			explorer_history: Vec::new(),
			explorer_forward_history: Vec::new(),
			explorer_extra_folders: Vec::new(),
			explorer_hit_zones: ExplorerHitZones::default(),
			explorer_hit_zones_size: (0, 0),
			explorer_sort_col: ExplorerSortColumn::Name,
			explorer_sort_asc: true,
			cached_frame_key: 0,
			cached_frame_rgba: Vec::new(),
			cached_frame_w: 0,
			cached_frame_h: 0,
			cached_frame_rev: 0,
			progman_active_group: 0,
			progman_selected_item: None,
			selected_row: 0,
			taskmgr_tab: TaskMgrTab::Processes,
			taskmgr_nav_collapsed: false,
			taskmgr_perf_metric: 0,
			taskmgr_efficiency: Vec::new(),
			era_taskmgr,
			calc: CalcState::default(),
			control_panel: ControlPanelState::new(control_panel_edition_for(self.edition)),
			paint,
			wordpad: WordPadState::default(),
			ported_wordpad,
			regedit,
			ported_regedit,
			browser,
			help_support,
			display_props,
			run_dlg,
			winver_dlg,
			notepad_word_wrap: false,
			notepad_show_status_bar: true,
			notepad_file_path: None,
			recomp_applet: match app {
				WasmAppKind::RecompApplet(kind) => {
					Some(Box::new(RecompAppletInstance::new(kind, 0x0001_0000 + id * 0x100)))
				}
				_ => None,
			},
			recomp_app: recomp_app_id_for(app)
				.map(|aid| Rc::new(RefCell::new(RecompAppInstance::open(aid, self.edition_id())))),
			pure_recomp_window: matches!(app, WasmAppKind::SystemInfo | WasmAppKind::RecompApplet(_)),
			exe_surface_rgba: Vec::new(),
			exe_surface_w: 0,
			exe_surface_h: 0,
			exe_surface_rev: 0,
			exe_frames_rendered: 0,
			native_port_ticks: 0,
			exe_replacement_mode_primary: true,
			vab_bundle_id: vab_bundle_id_for(app.exe_name(), self.edition_id()),
		};
		self.windows.push(win);
		self.active_win_id = Some(id);
		self.clear_desktop_icon_selection();
		if emit_open {
			self.emit_exe_open_event(id);
		}
		self.dirty = true;
		id
	}

	fn clear_desktop_icon_selection(&mut self) {
		let mut changed = false;
		for ic in &mut self.desktop_icons {
			if ic.selected {
				ic.selected = false;
				changed = true;
			}
		}
		if changed {
			self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
		}
	}

	fn reflow_desktop_icons(&mut self) {
		if self.desktop_icons.is_empty() {
			return;
		}
		let (cell_w, cell_h, _) = desktop_icon_grid_metrics(self.edition);
		let left_margin = desktop_icon_left_margin(self.edition);
		let tb_h = taskbar_height_for(self.edition);
		let max_rows = ((self.height as i32 - tb_h - 16) / cell_h).max(1) as usize;
		let max_x = (self.width as i32 - cell_w).max(left_margin);
		for (i, icon) in self.desktop_icons.iter_mut().enumerate() {
			let col = (i / max_rows) as i32;
			let row = (i % max_rows) as i32;
			let x = (left_margin + col * cell_w).min(max_x);
			let y = 8 + row * cell_h;
			icon.rect = Rect::new(x, y, cell_w - 2, cell_h - 2);
		}
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
	}

	pub fn clear_wallpaper(&mut self) {
		self.wallpaper_rgba = None;
		self.rebuild_wallpaper();
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
		self.dirty = true;
	}

	pub fn handle_wheel(&mut self, notches: i32) -> bool {
		if notches == 0 {
			return false;
		}
		let target_pos = self
			.windows
			.iter()
			.rposition(|w| !w.minimized && rect_contains(self.effective_bounds(w), self.pointer_x, self.pointer_y))
			.or_else(|| {
				self.active_win_id.and_then(|aid| {
					self.windows.iter().position(|w| w.id == aid && !w.minimized)
				})
			});
		let Some(pos) = target_pos else {
			return false;
		};
		let bounds = self.effective_bounds(&self.windows[pos]);
		let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
		let win = &mut self.windows[pos];
		let changed = match win.app {
			WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
				let (visual_lines, _, _, _, visible_rows) = cmd_visual_lines(win, metrics.client_rect);
				let max_scroll = visual_lines.len().saturating_sub(visible_rows);
				let prev = win.cmd_scroll;
				if notches < 0 {
					win.cmd_scroll = win.cmd_scroll.saturating_sub((-notches as usize) * 3);
					win.cmd_auto_scroll = false;
				} else {
					win.cmd_scroll = (win.cmd_scroll + (notches as usize) * 3).min(max_scroll);
					if win.cmd_scroll >= max_scroll {
						win.cmd_auto_scroll = true;
					}
				}
				win.cmd_scroll != prev
			}
			WasmAppKind::Notepad | WasmAppKind::WordPad => {
				if win.lines.is_empty() {
					false
				} else {
					let prev = win.cursor_row;
					let max_r = win.lines.len().saturating_sub(1);
					if notches < 0 {
						win.cursor_row = win.cursor_row.saturating_sub((-notches as usize) * 3);
					} else {
						win.cursor_row = (win.cursor_row + (notches as usize) * 3).min(max_r);
					}
					win.cursor_row != prev
				}
			}
			WasmAppKind::Explorer => {
				let items = explorer_items_for_window(win, self.edition);
				if items.is_empty() {
					false
				} else {
					let prev = win.selected_row;
					let max_r = items.len().saturating_sub(1);
					if notches < 0 {
						win.selected_row = win.selected_row.saturating_sub((-notches) as usize);
					} else {
						win.selected_row = (win.selected_row + (notches as usize)).min(max_r);
					}
					if win.selected_row != prev {
						win.invalidate_frame_cache();
						true
					} else {
						false
					}
				}
			}
			_ => false,
		};
		if changed {
			self.dirty = true;
		}
		changed
	}

	pub fn resize(&mut self, width: u32, height: u32) {
		let w = width.clamp(MIN_DIM, MAX_DIM);
		let h = height.clamp(MIN_DIM, MAX_DIM);
		if w == self.width && h == self.height {
			return;
		}
		self.width = w;
		self.height = h;
		self.cached_desktop_key = 0;
		self.cached_desktop_rgba.clear();
		self.glass_blur_surface = Surface::new(1, 1, Rgba8::new(0, 0, 0, 255));
		self.rebuild_wallpaper();
		self.framebuffer = self.wallpaper.clone();
		self.reflow_desktop_icons();
		self.hovered_desktop_icon = None;
		self.win81_start.resize(w as i32, h as i32);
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
		let first_tok = trimmed.split_whitespace().next().unwrap_or(trimmed);
		// Prefer dedicated WasmAppKind builtins first, then full_app_catalog Recomp apps
		// (so Dev-C++, Notepad++, Audacity, EventVwr, Services, DiskMgmt, etc. open
		// natively in-process instead of falling back to cmd.exe), then host VAB bundles.
		if let Some(app) = WasmAppKind::from_command_name(first_tok) {
			let outcome = self.session.launch(app.exe_name());
			self.open_app_window(app);
			return outcome.pid as i32;
		}
		if let Some(plan) = resolve_catalog_launch(first_tok, self.edition_id())
			.or_else(|| resolve_catalog_launch(trimmed, self.edition_id()))
		{
			match plan.primary {
				CatalogLaunchDispatch::Recomp(recomp_id) => {
					let ed_id = self.edition_id();
					let outcome = self.session.launch(plan.entry.exe_name);
					let wid = self.open_app_window_internal(WasmAppKind::ControlPanel, false);
					if let Some(win) = self.windows.iter_mut().find(|w| w.id == wid) {
						win.title = plan.entry.display_name.to_string();
						win.exe = plan.entry.exe_name.to_string();
						win.resizable = true;
						win.pure_recomp_window = true;
						win.vab_bundle_id = plan
							.host_bundle_id
							.map(|b| b.to_string())
							.or_else(|| vab_bundle_id_for(plan.entry.exe_name, ed_id));
						win.recomp_app = Some(Rc::new(RefCell::new(
							RecompAppInstance::open(recomp_id, ed_id),
						)));
					}
					self.emit_exe_open_event(wid);
					return outcome.pid as i32;
				}
				CatalogLaunchDispatch::HostBundle(bundle_id) => {
					self.enqueue_host_launch(bundle_id);
					return 0;
				}
				CatalogLaunchDispatch::ShellBuiltin("explorer") => {
					let outcome = self.session.launch("explorer.exe");
					self.open_app_window(WasmAppKind::Explorer);
					return outcome.pid as i32;
				}
				CatalogLaunchDispatch::ShellBuiltin("control") => {
					let outcome = self.session.launch("control.exe");
					self.open_app_window(WasmAppKind::ControlPanel);
					return outcome.pid as i32;
				}
				CatalogLaunchDispatch::ShellBuiltin(_) => {}
			}
		}
		if let Some(host_id) = WasmAppKind::host_app_id_for_command(first_tok)
			.or_else(|| WasmAppKind::host_app_id_for_command(trimmed))
		{
			self.enqueue_host_launch(host_id);
			return 0;
		}
		let app = {
			let lower = trimmed.to_ascii_lowercase();
			if lower.contains("powershell") || lower.contains("pwsh") {
				WasmAppKind::PowerShell
			} else if lower.contains("notepad") {
				WasmAppKind::Notepad
			} else if lower.contains("wordpad") {
				WasmAppKind::WordPad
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
			} else if lower.contains("regedit") {
				WasmAppKind::RegEdit
			} else {
				WasmAppKind::CmdPrompt
			}
		};
		let outcome = self.session.launch(app.exe_name());
		self.open_app_window(app);
		outcome.pid as i32
	}

	fn is_win7_or_vista(&self) -> bool {
		matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7)
	}

	fn window_chrome_metrics(&self, bounds: Rect, maximized: bool) -> WindowChromeMetrics {
		match self.edition {
			WindowsEdition::Win31 => {
				let border = if maximized { 0 } else { 5 };
				let cap_y = bounds.y + border;
				let cap_h = 19;
				let close_btn = Rect::new(bounds.x + border, cap_y, 19, 19);
				let max_btn = Rect::new(bounds.x + bounds.w - border - 19, cap_y, 19, 19);
				let min_btn = Rect::new(max_btn.x - 20, cap_y, 19, 19);
				let client_rect = Rect::new(
					bounds.x + border,
					cap_y + cap_h + 1,
					(bounds.w - border * 2).max(0),
					(bounds.h - border * 2 - cap_h - 1).max(0),
				);
				WindowChromeMetrics {
					client_rect,
					min_btn,
					max_btn,
					close_btn,
					titlebar_height: border + cap_h + 1,
				}
			}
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
			WindowsEdition::Win8 | WindowsEdition::Win81 => {
				let (min_r, max_r, close_r) = win81_caption_button_rects(bounds.x, bounds.y, bounds.w);
				let cr = win81_client_rect(bounds.x, bounds.y, bounds.w, bounds.h);
				WindowChromeMetrics {
					client_rect: Rect::new(cr.x, cr.y, cr.w, cr.h),
					min_btn: Rect::new(min_r.x, min_r.y, min_r.w, min_r.h),
					max_btn: Rect::new(max_r.x, max_r.y, max_r.w, max_r.h),
					close_btn: Rect::new(close_r.x, close_r.y, close_r.w, close_r.h),
					titlebar_height: 30,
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

	pub fn set_clock(&mut self, year: u32, month: u32, day: u32, hour: u32, minute: u32) {
		self.clock_year = year.clamp(1985, 2100);
		self.clock_month = month.clamp(1, 12);
		self.clock_day = day.clamp(1, 31);
		self.clock_hour = hour % 24;
		self.clock_minute = minute % 60;
		self.calendar_flyout = CalendarFlyoutState::new(
			calendar_era_for(self.edition),
			self.clock_year as i32,
			self.clock_month as u8,
			self.clock_day as u8,
			self.clock_hour as u8,
			self.clock_minute as u8,
			0,
		);
		self.dirty = true;
	}

	fn sync_calendar_flyout_time(&mut self) {
		let elapsed_secs = (self.elapsed_ms / 1000.0) as u32;
		let total_secs = self.clock_hour * 3600 + self.clock_minute * 60 + elapsed_secs;
		self.calendar_flyout.hour = ((total_secs / 3600) % 24) as u8;
		self.calendar_flyout.minute = ((total_secs / 60) % 60) as u8;
		self.calendar_flyout.second = (total_secs % 60) as u8;
	}

	fn current_time_string(&self) -> String {
		let elapsed_mins = (self.elapsed_ms / 60_000.0) as u32;
		let total_mins = self.clock_hour * 60 + self.clock_minute + elapsed_mins;
		let h24 = (total_mins / 60) % 24;
		let min = total_mins % 60;
		let (h12, ampm) = if h24 == 0 {
			(12, "AM")
		} else if h24 < 12 {
			(h24, "AM")
		} else if h24 == 12 {
			(12, "PM")
		} else {
			(h24 - 12, "PM")
		};
		format!("{}:{:02} {}", h12, min, ampm)
	}

	fn current_date_string(&self) -> String {
		format!("{}/{}/{}", self.clock_month, self.clock_day, self.clock_year)
	}

	fn tray_metrics(&self, tb_y: i32, tb_h: i32) -> TrayMetrics {
		let w = self.width as i32;
		if self.edition == WindowsEdition::Win10 {
			// Exact live Windows 10 right-to-left taskbar tray metrics:
			// 5px Show Desktop + 1px #404040 divider, 40x40 Action Center,
			// 68x40 2-line clock/date, 24x40 Speaker, 24x40 Ethernet, 24x40 ^ chevron.
			let show_desktop = Some(Rect::new(w - 5, tb_y, 5, tb_h));
			let ac_x = (w - 6 - 40).max(8);
			let action_center = Some(Rect::new(ac_x, tb_y, 40, tb_h));
			let clock_x = (ac_x - 68).max(8);
			let vol_x = (clock_x - 24).max(4);
			let net_x = (vol_x - 24).max(4);
			let chev_x = (net_x - 24).max(4);
			let well = Rect::new(chev_x, tb_y, (w - chev_x).max(60), tb_h);
			return TrayMetrics {
				well,
				chevron: Rect::new(chev_x, tb_y, 24, tb_h),
				network: Rect::new(net_x, tb_y, 24, tb_h),
				volume: Rect::new(vol_x, tb_y, 24, tb_h),
				clock: Rect::new(clock_x, tb_y, 68, tb_h),
				action_center,
				show_desktop,
			};
		}

		let time_str = self.current_time_string();
		let tw = measure_text(&time_str);
		let show_desktop = if self.is_win7_or_vista() {
			Some(Rect::new(w - 15, tb_y, 15, tb_h))
		} else if matches!(
			self.edition,
			WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win11
		) {
			Some(Rect::new(w - 6, tb_y, 6, tb_h))
		} else {
			None
		};
		let right_pad = match self.edition {
			WindowsEdition::WinXp => 16,
			WindowsEdition::WinVista | WindowsEdition::Win7 => 24,
			WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win11 => 16,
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
			action_center: None,
			show_desktop,
		}
	}

	fn win10_taskbar_rects(&self, tb_y: i32, tb_h: i32) -> (Rect, Rect, Rect, i32) {
		let start_r = Rect::new(0, tb_y, 48, tb_h);
		let tray = self.tray_metrics(tb_y, tb_h);
		let avail = (tray.well.x - 48 - 48 - 48).max(0);
		let search_w = if avail >= 240 { 240 } else if avail >= 140 { avail } else { 0 };
		let search_r = Rect::new(48, tb_y + 2, search_w, (tb_h - 4).max(20));
		let tv_x = 48 + search_w;
		let task_view_r = Rect::new(tv_x, tb_y, 48, tb_h);
		let slots_x = tv_x + 48;
		(start_r, search_r, task_view_r, slots_x)
	}

	fn tray_flyout_rect(&self, tb_y: i32, tb_h: i32) -> Rect {
		let tm = self.tray_metrics(tb_y, tb_h);
		let max_w = (self.width as i32 - 16).max(120);
		let max_h = (tb_y - 16).max(120);
		let (fw, fh, anchor_cx) = match self.active_flyout {
			TrayFlyout::None => return Rect::new(0, 0, 0, 0),
			TrayFlyout::Overflow => (116, 86, tm.chevron.x + tm.chevron.w / 2),
			TrayFlyout::Network => {
				let (dw, dh) = self.network_flyout.era.default_dimensions();
				(dw.min(max_w), dh.min(max_h), tm.network.x + tm.network.w / 2)
			}
			TrayFlyout::Volume => {
				let (dw, dh) = self.volume_flyout.preferred_size();
				((dw as i32).min(max_w), (dh as i32).min(max_h), tm.volume.x + tm.volume.w / 2)
			}
			TrayFlyout::Clock => {
				let (dw, dh) = self.calendar_flyout.era.default_size();
				((dw as i32).min(max_w), (dh as i32).min(max_h), tm.clock.x + tm.clock.w / 2)
			}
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
			if target == TrayFlyout::Clock {
				self.sync_calendar_flyout_time();
			} else if target == TrayFlyout::Volume {
				self.volume_flyout.set_master_volume(self.volume_level);
				self.volume_flyout.muted = self.volume_muted;
			} else if target == TrayFlyout::Network {
				self.network_flyout.volume = self.volume_level;
				self.network_flyout.wifi_enabled = self.wifi_connected;
			}
		}
		self.network_flyout.open = self.active_flyout == TrayFlyout::Network;
		self.close_start_menu();
		self.search_open = false;
		self.task_view_open = false;
		self.dirty = true;
	}

	fn handle_tray_flyout_click(&mut self, fr: Rect) {
		let rx = self.pointer_x - fr.x;
		let ry = self.pointer_y - fr.y;
		match self.active_flyout {
			TrayFlyout::Volume => {
				let _ = self
					.volume_flyout
					.handle_click(rx, ry, fr.w.max(1) as u32, fr.h.max(1) as u32);
				self.volume_level = self.volume_flyout.master_volume;
				self.volume_muted = self.volume_flyout.muted;
				self.network_flyout.volume = self.volume_level;
				self.dirty = true;
			}
			TrayFlyout::Network => {
				let sdf_fr = SdfRect::new(fr.x, fr.y, fr.w, fr.h);
				if let Some(action) =
					self.network_flyout
						.handle_click(self.pointer_x, self.pointer_y, sdf_fr)
				{
					match action {
						NetworkFlyoutAction::CloseFlyout => {
							self.active_flyout = TrayFlyout::None;
							self.network_flyout.open = false;
						}
						NetworkFlyoutAction::OpenNetworkSettings
						| NetworkFlyoutAction::OpenNetworkAndSharingCenter => {
							self.active_flyout = TrayFlyout::None;
							self.network_flyout.open = false;
							self.launch_app(WasmAppKind::ControlPanel);
						}
						_ => {}
					}
					self.wifi_connected =
						self.network_flyout.wifi_enabled && !self.network_flyout.airplane_mode;
					self.selected_network = self.network_flyout.selected_network;
					self.volume_level = self.network_flyout.volume;
					self.volume_flyout.set_master_volume(self.volume_level);
					self.dirty = true;
				}
			}
			TrayFlyout::Clock => {
				let _ = calendar::handle_click(
					&mut self.calendar_flyout,
					rx,
					ry,
					fr.w.max(1) as u32,
					fr.h.max(1) as u32,
				);
				self.dirty = true;
			}
			TrayFlyout::Overflow | TrayFlyout::None => {}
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
				grouped_count: count,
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
		if self.context_menu.is_some()
			|| self.start_open
			|| self.search_open
			|| self.open_menubar.is_some()
		{
			return true;
		}
		let tb_h = taskbar_height_for(self.edition);
		if tb_h > 0 {
			let tb_y = self.height as i32 - tb_h;
			if y >= tb_y {
				return true;
			}
			if self.is_win7_or_vista() && x < 56 && y >= tb_y - 7 {
				return true;
			}
		}
		for win in self.windows.iter().rev() {
			if win.minimized || win.desktop_idx != self.active_desktop {
				continue;
			}
			let bounds = self.effective_bounds(win);
			if rect_contains(bounds, x, y) {
				let m = self.window_chrome_metrics(bounds, win.maximized);
				let bar_h = window_menubar_height(win.app, self.edition);
				if bar_h > 0 && y >= m.client_rect.y && y < m.client_rect.y + bar_h {
					return true;
				}
				return y < bounds.y + m.titlebar_height;
			}
		}
		false
	}

	fn close_start_menu(&mut self) {
		self.start_open = false;
		self.start_anim.close();
		self.start_all_programs = false;
		self.start_anim.set_all_programs(false);
		self.start_category = None;
		self.start_selected_idx = None;
		self.start_hover_left = None;
		self.start_hover_right = None;
		self.win7_start_preview_icon = None;
		self.start_sub_selected_idx = 0;
		self.profile_menu.close_menu();
	}

	fn start_profile_anchor_rect(&self, tb_y: i32, tb_h: i32) -> StartRect {
		match self.edition {
			WindowsEdition::Win10 => {
				let layout = compute_win10_start_layout(
					&self.win10_start,
					self.width as i32,
					self.height as i32,
					tb_h,
				);
				if let Some((_, r)) = layout
					.rail_items
					.iter()
					.find(|(item, _)| *item == Win10StartRailItem::UserProfile)
				{
					StartRect::new(r.x, r.y, r.w, r.h)
				} else {
					StartRect::new(0, (tb_y - 96).max(8), 48, 48)
				}
			}
			WindowsEdition::Win11 => {
				let layout = compute_win11_start_layout(
					&self.win11_start,
					self.width as i32,
					self.height as i32,
					Win11TaskbarAlignment::Center,
				);
				let r = layout.user_profile_rect;
				StartRect::new(r.x, r.y, r.w, r.h)
			}
			WindowsEdition::WinVista | WindowsEdition::Win7 => {
				let mr = self.start_menu_rect(tb_y);
				let rx = mr.x + 8 + WIN7_START_LEFT_W + 10;
				StartRect::new(rx + (WIN7_START_RIGHT_W - 54) / 2, (mr.y - 22).max(4), 54, 54)
			}
			WindowsEdition::WinXp => {
				let mr = self.start_menu_rect(tb_y);
				let sp = self.luna_engine.metrics().start_panel;
				let header_h = sp.header_height as i32;
				let av = (sp.avatar_size as i32 - 8).max(32);
				StartRect::new(mr.x + 8, mr.y + (header_h - av) / 2, av, av)
			}
			_ => {
				let mr = self.start_menu_rect(tb_y);
				StartRect::new(mr.x + 8, mr.y + 8, 40, 40)
			}
		}
	}

	fn current_profile_menu_layout(&self, tb_y: i32, tb_h: i32) -> ProfileMenuLayout {
		let anchor = self.start_profile_anchor_rect(tb_y, tb_h);
		profile_menu::compute_profile_menu_layout(
			self.profile_menu.era,
			anchor,
			self.width as i32,
			self.height as i32,
		)
	}

	fn handle_profile_menu_action(&mut self, action: ProfileMenuAction) {
		self.profile_menu.close_menu();
		self.close_start_menu();
		match action {
			ProfileMenuAction::ChangeAccountSettings
			| ProfileMenuAction::ManageMicrosoftAccount => {
				self.launch_app(WasmAppKind::ControlPanel);
			}
			ProfileMenuAction::Lock
			| ProfileMenuAction::SignOut
			| ProfileMenuAction::SwitchUser => {}
		}
		self.dirty = true;
	}

	fn set_start_open(&mut self, open: bool) {
		self.start_open = open;
		if open {
			self.start_anim.open();
		} else {
			self.start_anim.close();
		}
	}

	fn open_search_flyout(&mut self) {
		self.close_start_menu();
		self.task_view_open = false;
		self.active_flyout = TrayFlyout::None;
		self.context_menu = None;
		self.open_menubar = None;
		self.search_open = true;
		self.search_tab = SearchFilterTab::All;
		self.search_selected_idx = 0;
	}

	fn close_search_flyout(&mut self) {
		self.search_open = false;
		self.search_query.clear();
		self.search_selected_idx = 0;
	}

	fn open_task_view(&mut self) {
		if !matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
			return;
		}
		self.close_start_menu();
		self.close_search_flyout();
		self.active_flyout = TrayFlyout::None;
		self.network_flyout.open = false;
		self.context_menu = None;
		self.open_menubar = None;
		self.alt_tab_state = None;
		self.task_view_open = true;
	}

	fn close_task_view(&mut self) {
		self.task_view_open = false;
	}

	fn toggle_task_view(&mut self) {
		if !matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
			return;
		}
		if self.task_view_open {
			self.close_start_menu();
			self.close_task_view();
		} else {
			self.open_task_view();
		}
	}

	fn create_virtual_desktop(&mut self) -> usize {
		let next_num = self.virtual_desktops.len() + 1;
		self.virtual_desktops.push(format!("Desktop {}", next_num));
		let idx = self.virtual_desktops.len() - 1;
		self.switch_virtual_desktop(idx);
		idx
	}

	fn switch_virtual_desktop(&mut self, idx: usize) {
		if idx >= self.virtual_desktops.len() {
			return;
		}
		self.active_desktop = idx;
		self.active_win_id = self
			.windows
			.iter()
			.rev()
			.find(|w| !w.minimized && w.desktop_idx == idx)
			.map(|w| w.id);
	}

	fn close_virtual_desktop(&mut self, idx: usize) {
		if self.virtual_desktops.len() <= 1 || idx >= self.virtual_desktops.len() {
			return;
		}
		self.virtual_desktops.remove(idx);
		let fallback = idx.saturating_sub(1);
		for w in &mut self.windows {
			if w.desktop_idx == idx {
				w.desktop_idx = fallback;
			} else if w.desktop_idx > idx {
				w.desktop_idx -= 1;
			}
		}
		if self.active_desktop == idx {
			self.active_desktop = fallback;
		} else if self.active_desktop > idx {
			self.active_desktop -= 1;
		}
		self.active_win_id = self
			.windows
			.iter()
			.rev()
			.find(|w| !w.minimized && w.desktop_idx == self.active_desktop)
			.map(|w| w.id);
	}

	fn task_view_layout(&self) -> (Rect, Rect, Vec<(u32, Rect, Rect)>, Vec<(usize, Rect, Option<Rect>)>, Rect) {
		let tb_h = taskbar_height_for(self.edition);
		let work_h = if tb_h > 0 {
			(self.height as i32 - tb_h).max(160)
		} else {
			self.height as i32
		};
		let overlay_rect = Rect::new(0, 0, self.width as i32, work_h);
		let strip_h = 96i32.min(work_h / 3).max(68);
		let strip_y = work_h - strip_h;
		let strip_rect = Rect::new(0, strip_y, self.width as i32, strip_h);

		let active_wins: Vec<&NativeWasmWindow> = self
			.windows
			.iter()
			.filter(|w| w.desktop_idx == self.active_desktop)
			.collect();
		let mut window_cards = Vec::new();
		if !active_wins.is_empty() {
			let cols = 3i32.min(active_wins.len() as i32);
			let card_w = ((self.width as i32 - 80 - (cols - 1) * 20) / cols).clamp(160, 280);
			let avail_h = (strip_y - 76).max(120);
			let card_h = 156i32.min(avail_h);
			let total_w = cols * card_w + (cols - 1) * 20;
			let start_x = ((self.width as i32 - total_w) / 2).max(24);
			let start_y = 64i32;
			for (i, w) in active_wins.iter().enumerate() {
				let col = (i as i32) % cols;
				let row = (i as i32) / cols;
				let cx = start_x + col * (card_w + 20);
				let cy = start_y + row * (card_h + 20);
				if cy + card_h > strip_y - 12 {
					break;
				}
				let card_r = Rect::new(cx, cy, card_w, card_h);
				let close_r = Rect::new(cx + card_w - 24, cy + 4, 20, 20);
				window_cards.push((w.id, card_r, close_r));
			}
		}

		let desk_w = 136i32;
		let desk_h = (strip_h - 24).clamp(48, 68);
		let gap = 14i32;
		let desk_y = strip_y + (strip_h - desk_h) / 2;
		let mut dx = 24i32;
		let can_close = self.virtual_desktops.len() > 1;
		let mut desktop_cards = Vec::with_capacity(self.virtual_desktops.len());
		for idx in 0..self.virtual_desktops.len() {
			let r = Rect::new(dx, desk_y, desk_w, desk_h);
			let close_r = if can_close {
				Some(Rect::new(r.x + r.w - 18, r.y + 3, 15, 15))
			} else {
				None
			};
			desktop_cards.push((idx, r, close_r));
			dx += desk_w + gap;
		}
		let new_desktop_rect = Rect::new(dx, desk_y, desk_w, desk_h);
		(overlay_rect, strip_rect, window_cards, desktop_cards, new_desktop_rect)
	}

	fn handle_task_view_click(&mut self, x: i32, y: i32) -> bool {
		let (_, strip_rect, window_cards, desktop_cards, new_desktop_rect) = self.task_view_layout();
		if rect_contains(new_desktop_rect, x, y) {
			self.create_virtual_desktop();
			self.dirty = true;
			return true;
		}
		for (idx, dr, close_opt) in desktop_cards {
			if let Some(cr) = close_opt {
				if rect_contains(cr, x, y) {
					self.close_virtual_desktop(idx);
					self.dirty = true;
					return true;
				}
			}
			if rect_contains(dr, x, y) {
				self.switch_virtual_desktop(idx);
				self.dirty = true;
				return true;
			}
		}
		for (wid, card_r, close_r) in window_cards {
			if rect_contains(close_r, x, y) {
				self.windows.retain(|w| w.id != wid);
				if self.active_win_id == Some(wid) {
					self.active_win_id = self
						.windows
						.iter()
						.rev()
						.find(|w| !w.minimized && w.desktop_idx == self.active_desktop)
						.map(|w| w.id);
				}
				self.dirty = true;
				return true;
			}
			if rect_contains(card_r, x, y) {
				if let Some(pos) = self.windows.iter().position(|w| w.id == wid) {
					let mut w = self.windows.remove(pos);
					w.minimized = false;
					self.active_desktop = w.desktop_idx;
					self.windows.push(w);
					self.active_win_id = Some(wid);
				}
				self.close_task_view();
				self.dirty = true;
				return true;
			}
		}
		if !rect_contains(strip_rect, x, y) {
			self.close_task_view();
		}
		self.dirty = true;
		true
	}

	fn search_caret_visible(&self) -> bool {
		((self.elapsed_ms / 500.0) as u64) % 2 == 0
	}

	fn search_catalog(&self) -> Vec<SearchEntry> {
		vec![
			SearchEntry {
				title: "Notepad",
				subtitle: "notepad.exe",
				keywords: "notepad text editor txt note",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::App(WasmAppKind::Notepad),
			},
			SearchEntry {
				title: "File Explorer",
				subtitle: "explorer.exe",
				keywords: "file explorer files folders this pc computer drive",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Explorer,
				target: SearchActionTarget::App(WasmAppKind::Explorer),
			},
			SearchEntry {
				title: if browser_edition_for(self.edition).is_edge() {
					"Microsoft Edge"
				} else {
					"Internet Explorer"
				},
				subtitle: if browser_edition_for(self.edition).is_edge() {
					"msedge.exe"
				} else {
					"iexplore.exe"
				},
				keywords: "internet explorer edge browser web iexplore msedge http https",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::InternetExplorer,
				target: SearchActionTarget::App(WasmAppKind::InternetExplorer),
			},
			SearchEntry {
				title: "Command Prompt",
				subtitle: "cmd.exe",
				keywords: "cmd command prompt terminal shell dos console",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::CmdPrompt,
				target: SearchActionTarget::App(WasmAppKind::CmdPrompt),
			},
			SearchEntry {
				title: "Task Manager",
				subtitle: "taskmgr.exe",
				keywords: "task manager taskmgr processes cpu performance",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::TaskManager,
				target: SearchActionTarget::App(WasmAppKind::TaskManager),
			},
			SearchEntry {
				title: "Settings",
				subtitle: "Control panel",
				keywords: "settings control panel system preferences",
				category: SearchMatchCategory::Settings,
				icon_app: WasmAppKind::ControlPanel,
				target: SearchActionTarget::App(WasmAppKind::ControlPanel),
			},
			SearchEntry {
				title: "Calculator",
				subtitle: "calc.exe",
				keywords: "calculator calc math",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Calculator,
				target: SearchActionTarget::App(WasmAppKind::Calculator),
			},
			SearchEntry {
				title: "Paint",
				subtitle: "mspaint.exe",
				keywords: "paint mspaint draw image bitmap",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Paint,
				target: SearchActionTarget::App(WasmAppKind::Paint),
			},
			SearchEntry {
				title: "Windows PowerShell",
				subtitle: "powershell.exe",
				keywords: "powershell pwsh terminal script shell",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::PowerShell,
				target: SearchActionTarget::App(WasmAppKind::PowerShell),
			},
			SearchEntry {
				title: "WordPad",
				subtitle: "wordpad.exe",
				keywords: "wordpad write rtf document",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::WordPad,
				target: SearchActionTarget::App(WasmAppKind::WordPad),
			},
			SearchEntry {
				title: "Registry Editor",
				subtitle: "regedit.exe",
				keywords: "registry editor regedit hkey",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::RegEdit,
				target: SearchActionTarget::App(WasmAppKind::RegEdit),
			},
			SearchEntry {
				title: "System Information",
				subtitle: "msinfo32.exe",
				keywords: "system information msinfo32 specs hardware",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::SystemInfo,
				target: SearchActionTarget::App(WasmAppKind::SystemInfo),
			},
			SearchEntry {
				title: "About Windows",
				subtitle: "winver.exe",
				keywords: "winver about windows version build",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::WinVer,
				target: SearchActionTarget::App(WasmAppKind::WinVer),
			},
			SearchEntry {
				title: "Help and Support",
				subtitle: "HelpPane.exe",
				keywords: "help support manual",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::HelpAndSupport,
				target: SearchActionTarget::App(WasmAppKind::HelpAndSupport),
			},
			SearchEntry {
				title: "Control Panel",
				subtitle: "control.exe",
				keywords: "control panel settings applets",
				category: SearchMatchCategory::Settings,
				icon_app: WasmAppKind::ControlPanel,
				target: SearchActionTarget::App(WasmAppKind::ControlPanel),
			},
			SearchEntry {
				title: "Personalization",
				subtitle: "desk.cpl",
				keywords: "personalization display properties wallpaper theme background",
				category: SearchMatchCategory::Settings,
				icon_app: WasmAppKind::DisplayProperties,
				target: SearchActionTarget::App(WasmAppKind::DisplayProperties),
			},
			SearchEntry {
				title: "Folder Options",
				subtitle: "Control panel",
				keywords: "folder options explorer click view",
				category: SearchMatchCategory::Settings,
				icon_app: WasmAppKind::FolderOptions,
				target: SearchActionTarget::App(WasmAppKind::FolderOptions),
			},
			SearchEntry {
				title: "Network and Internet",
				subtitle: "Control panel",
				keywords: "network internet ethernet wifi adapter",
				category: SearchMatchCategory::Settings,
				icon_app: WasmAppKind::ControlPanel,
				target: SearchActionTarget::ExplorerLoc(ExplorerLoc::NetworkStatus),
			},
			SearchEntry {
				title: "Programs and Features",
				subtitle: "Control panel",
				keywords: "programs features apps installed uninstall",
				category: SearchMatchCategory::Settings,
				icon_app: WasmAppKind::ControlPanel,
				target: SearchActionTarget::ExplorerLoc(ExplorerLoc::ProgramFilesDir),
			},
			SearchEntry {
				title: "Visual Studio Code",
				subtitle: "C:\\Program Files\\VSCode",
				keywords: "visual studio code vscode ide editor electron",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::HostApp("vscode"),
			},
			SearchEntry {
				title: "Claude",
				subtitle: "C:\\Program Files\\Claude",
				keywords: "claude desktop ai electron",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::HelpAndSupport,
				target: SearchActionTarget::HostApp("claude"),
			},
			SearchEntry {
				title: "Cursor",
				subtitle: "C:\\Program Files\\Cursor",
				keywords: "cursor ide editor ai electron",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::HostApp("cursor"),
			},
			SearchEntry {
				title: "OpenCode",
				subtitle: "C:\\Program Files\\OpenCode",
				keywords: "opencode ide code electron",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::CmdPrompt,
				target: SearchActionTarget::HostApp("opencode"),
			},
			SearchEntry {
				title: "Antigravity",
				subtitle: "C:\\Program Files\\Antigravity",
				keywords: "antigravity ide electron",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::SystemInfo,
				target: SearchActionTarget::HostApp("antigravity"),
			},
			SearchEntry {
				title: "Vesktop",
				subtitle: "C:\\Program Files\\Vesktop",
				keywords: "vesktop discord chat electron",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::HelpAndSupport,
				target: SearchActionTarget::HostApp("vesktop"),
			},
			SearchEntry {
				title: "Prism Launcher",
				subtitle: "C:\\Program Files\\PrismLauncher",
				keywords: "prism launcher minecraft game",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Explorer,
				target: SearchActionTarget::HostApp("prism-launcher"),
			},
			SearchEntry {
				title: "IDA Free",
				subtitle: "C:\\Program Files\\IDA Freeware",
				keywords: "ida free disassembler reverse engineering hexrays",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::SystemInfo,
				target: SearchActionTarget::HostApp("vapp-idafree"),
			},
			SearchEntry {
				title: "Notepad++",
				subtitle: "C:\\Program Files\\Notepad++",
				keywords: "notepad++ notepadpp editor code text",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::HostApp("vapp-notepadpp"),
			},
			SearchEntry {
				title: "Dev-C++",
				subtitle: "C:\\Program Files\\Dev-Cpp",
				keywords: "dev-c++ devcpp ide compiler c cpp",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::HostApp("vapp-dev-cpp"),
			},
			SearchEntry {
				title: "Services",
				subtitle: "services.msc",
				keywords: "services msc mmc administrative system tools background",
				category: SearchMatchCategory::App,
				icon_app: WasmAppKind::ControlPanel,
				target: SearchActionTarget::CatalogCmd("services.msc"),
			},
			SearchEntry {
				title: "readme.txt",
				subtitle: "C:\\Users\\Darcy Reed\\Documents",
				keywords: "readme txt document text file",
				category: SearchMatchCategory::Document,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::Document {
					name: "readme.txt",
					folder: ExplorerLoc::DocumentsDir,
				},
			},
			SearchEntry {
				title: "notes.txt",
				subtitle: "C:\\Users\\Darcy Reed\\Documents",
				keywords: "notes txt document text file",
				category: SearchMatchCategory::Document,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::Document {
					name: "notes.txt",
					folder: ExplorerLoc::DocumentsDir,
				},
			},
			SearchEntry {
				title: "vibeos-notes.txt",
				subtitle: "C:\\Users\\Darcy Reed\\Downloads",
				keywords: "vibeos notes txt download document",
				category: SearchMatchCategory::Document,
				icon_app: WasmAppKind::Notepad,
				target: SearchActionTarget::Document {
					name: "vibeos-notes.txt",
					folder: ExplorerLoc::DownloadsDir,
				},
			},
		]
	}

	fn search_top_apps(&self) -> Vec<SearchEntry> {
		self.search_catalog().into_iter().take(7).collect()
	}

	fn search_recent_entries(&self) -> Vec<SearchEntry> {
		let catalog = self.search_catalog();
		let mut out = Vec::new();
		for name in &self.search_recent {
			if let Some(entry) = catalog.iter().find(|e| e.title.eq_ignore_ascii_case(name)) {
				out.push(entry.clone());
			}
		}
		out
	}

	fn search_matches(&self) -> Vec<SearchEntry> {
		let q = self.search_query.trim().to_ascii_lowercase();
		if self.search_tab == SearchFilterTab::Web {
			return Vec::new();
		}
		let mut scored: Vec<(u8, usize, SearchEntry)> = Vec::new();
		for (idx, entry) in self.search_catalog().into_iter().enumerate() {
			let cat_ok = match self.search_tab {
				SearchFilterTab::All | SearchFilterTab::More => true,
				SearchFilterTab::Apps => entry.category == SearchMatchCategory::App,
				SearchFilterTab::Documents => entry.category == SearchMatchCategory::Document,
				SearchFilterTab::Web => false,
			};
			if !cat_ok {
				continue;
			}
			if q.is_empty() {
				scored.push((0, idx, entry));
				continue;
			}
			let title_l = entry.title.to_ascii_lowercase();
			let sub_l = entry.subtitle.to_ascii_lowercase();
			let kw_l = entry.keywords.to_ascii_lowercase();
			if title_l.starts_with(&q) {
				scored.push((0, idx, entry));
			} else if title_l
				.split(|c: char| !c.is_ascii_alphanumeric())
				.any(|w| w.starts_with(&q))
				|| sub_l.starts_with(&q)
			{
				scored.push((1, idx, entry));
			} else if title_l.contains(&q) {
				scored.push((2, idx, entry));
			} else if kw_l.split_whitespace().any(|w| w.starts_with(&q)) {
				scored.push((3, idx, entry));
			} else if sub_l.contains(&q) || kw_l.contains(&q) {
				scored.push((4, idx, entry));
			}
		}
		scored.sort_by_key(|(rank, idx, _)| (*rank, *idx));
		scored.into_iter().map(|(_, _, e)| e).collect()
	}

	fn execute_search_entry(&mut self, entry: &SearchEntry, open_location: bool) {
		self.search_recent.retain(|r| !r.eq_ignore_ascii_case(entry.title));
		self.search_recent.insert(0, entry.title.to_string());
		self.search_recent.truncate(5);

		if open_location {
			let folder = match &entry.target {
				SearchActionTarget::Document { folder, .. } => *folder,
				SearchActionTarget::HostApp(_) => ExplorerLoc::ProgramFilesDir,
				SearchActionTarget::ExplorerLoc(loc) => *loc,
				SearchActionTarget::App(_) | SearchActionTarget::CatalogCmd(_) => ExplorerLoc::System32Dir,
			};
			let wid = self.launch_app(WasmAppKind::Explorer);
			if let Some(pos) = self.windows.iter().position(|w| w.id == wid) {
				self.set_explorer_loc(pos, folder, false);
			}
		} else {
			match &entry.target {
				SearchActionTarget::App(app) => {
					self.launch_app(*app);
				}
				SearchActionTarget::CatalogCmd(cmd) => {
					self.launch(cmd);
				}
				SearchActionTarget::HostApp(host_id) => {
					self.enqueue_host_launch(host_id);
				}
				SearchActionTarget::ExplorerLoc(loc) => {
					let wid = self.launch_app(WasmAppKind::Explorer);
					if let Some(pos) = self.windows.iter().position(|w| w.id == wid) {
						self.set_explorer_loc(pos, *loc, false);
					}
				}
				SearchActionTarget::Document { name, .. } => {
					self.open_notepad_file(name);
				}
			}
		}
		self.close_search_flyout();
		self.dirty = true;
	}

	fn search_flyout_layout(&self) -> SearchFlyoutLayout {
		let tb_h = taskbar_height_for(self.edition);
		let tb_y = self.height as i32 - tb_h;
		let is_win11 = self.edition == WindowsEdition::Win11;

		let panel = if is_win11 {
			let w = 640.min(self.width as i32 - 24).max(380);
			let h = 540.min(tb_y - 24).max(300);
			let x = ((self.width as i32 - w) / 2).max(8);
			let y = (tb_y - h - 12).max(8);
			Rect::new(x, y, w, h)
		} else {
			let w = 620.min(self.width as i32 - 16).max(360);
			let h = 520.min(tb_y - 8).max(300);
			let x = 0;
			let y = (tb_y - h).max(4);
			Rect::new(x, y, w, h)
		};

		let (input_rect, tab_y) = if is_win11 {
			let ir = Rect::new(panel.x + 20, panel.y + 18, panel.w - 40, 34);
			(Some(ir), ir.y + ir.h + 12)
		} else {
			(None, panel.y + 12)
		};

		let tab_specs: &[(SearchFilterTab, &str)] = if is_win11 {
			&[
				(SearchFilterTab::All, "All"),
				(SearchFilterTab::Apps, "Apps"),
				(SearchFilterTab::Documents, "Documents"),
				(SearchFilterTab::Web, "Web"),
			]
		} else {
			&[
				(SearchFilterTab::All, "All"),
				(SearchFilterTab::Apps, "Apps"),
				(SearchFilterTab::Documents, "Documents"),
				(SearchFilterTab::Web, "Web"),
				(SearchFilterTab::More, "More"),
			]
		};

		let mut tabs = Vec::with_capacity(tab_specs.len());
		let mut tx = panel.x + 18;
		for &(tab, label) in tab_specs {
			let tw = measure_text(label) + if is_win11 { 22 } else { 18 };
			tabs.push((tab, label, Rect::new(tx, tab_y, tw, 26)));
			tx += tw + if is_win11 { 8 } else { 4 };
		}

		let content_top = tab_y + 36;
		let mut top_app_tiles = Vec::new();
		let mut recent_rows = Vec::new();
		let mut result_rows = Vec::new();
		let mut preview_pane = None;
		let mut action_open = None;
		let mut action_admin = None;
		let mut action_location = None;

		let query_empty = self.search_query.trim().is_empty();
		if query_empty && self.search_tab == SearchFilterTab::All {
			let top_apps = self.search_top_apps();
			let cols = 4.min(top_apps.len().max(1));
			let pad = 18;
			let gap = 10;
			let tile_w = ((panel.w - pad * 2 - gap * (cols as i32 - 1)) / cols as i32).clamp(80, 140);
			let tile_h = 68;
			let tiles_y = content_top + 22;
			for i in 0..top_apps.len() {
				let row = (i / cols) as i32;
				let col = (i % cols) as i32;
				let r = Rect::new(
					panel.x + pad + col * (tile_w + gap),
					tiles_y + row * (tile_h + gap),
					tile_w,
					tile_h,
				);
				if r.y + r.h < panel.y + panel.h - 12 {
					top_app_tiles.push((i, r));
				}
			}
			let rows_used = ((top_apps.len() + cols - 1) / cols) as i32;
			let recent_top = tiles_y + rows_used * (tile_h + gap) + 28;
			let recents = self.search_recent_entries();
			for i in 0..recents.len() {
				let r = Rect::new(panel.x + 18, recent_top + (i as i32) * 34, panel.w - 36, 30);
				if r.y + r.h < panel.y + panel.h - 10 {
					recent_rows.push((i, r));
				}
			}
		} else {
			let matches = self.search_matches();
			let left_w = ((panel.w as f32) * 0.54) as i32;
			let left_x = panel.x + 12;
			let mut cy = content_top + 20;
			let mut last_cat: Option<SearchMatchCategory> = None;

			for (idx, entry) in matches.iter().enumerate() {
				if idx == 0 {
					let r = Rect::new(left_x, cy, left_w - 20, 48);
					if r.y + r.h < panel.y + panel.h - 10 {
						result_rows.push((idx, r));
					}
					cy += 58;
				} else {
					if last_cat != Some(entry.category) {
						cy += 20;
						last_cat = Some(entry.category);
					}
					let r = Rect::new(left_x, cy, left_w - 20, 32);
					if r.y + r.h >= panel.y + panel.h - 10 {
						break;
					}
					result_rows.push((idx, r));
					cy += 34;
				}
			}

			let right_x = panel.x + left_w;
			let right_w = panel.w - left_w - 12;
			let pane = Rect::new(right_x, content_top, right_w.max(120), (panel.y + panel.h - content_top - 12).max(120));
			preview_pane = Some(pane);
			if !matches.is_empty() {
				let btn_y = pane.y + 114;
				let btn_w = (pane.w - 24).max(80);
				action_open = Some(Rect::new(pane.x + 12, btn_y, btn_w, 30));
				action_admin = Some(Rect::new(pane.x + 12, btn_y + 34, btn_w, 30));
				action_location = Some(Rect::new(pane.x + 12, btn_y + 68, btn_w, 30));
			}
		}

		SearchFlyoutLayout {
			panel,
			input_rect,
			tabs,
			top_app_tiles,
			recent_rows,
			result_rows,
			preview_pane,
			action_open,
			action_admin,
			action_location,
		}
	}

	fn handle_search_flyout_click(&mut self, x: i32, y: i32) -> bool {
		let layout = self.search_flyout_layout();
		if !rect_contains(layout.panel, x, y) {
			self.close_search_flyout();
			self.dirty = true;
			return false;
		}
		for (tab, _, r) in &layout.tabs {
			if rect_contains(*r, x, y) {
				self.search_tab = *tab;
				self.search_selected_idx = 0;
				self.dirty = true;
				return true;
			}
		}
		if let Some(ir) = layout.input_rect {
			if rect_contains(ir, x, y) {
				self.dirty = true;
				return true;
			}
		}
		if self.search_query.trim().is_empty() && self.search_tab == SearchFilterTab::All {
			let top_apps = self.search_top_apps();
			for (idx, r) in &layout.top_app_tiles {
				if rect_contains(*r, x, y) {
					if let Some(entry) = top_apps.get(*idx) {
						self.execute_search_entry(entry, false);
					}
					return true;
				}
			}
			let recents = self.search_recent_entries();
			for (idx, r) in &layout.recent_rows {
				if rect_contains(*r, x, y) {
					if let Some(entry) = recents.get(*idx) {
						self.execute_search_entry(entry, false);
					}
					return true;
				}
			}
			return true;
		}

		let matches = self.search_matches();
		if !matches.is_empty() {
			let sel = self.search_selected_idx.min(matches.len() - 1);
			if let Some(r) = layout.action_open {
				if rect_contains(r, x, y) {
					self.execute_search_entry(&matches[sel], false);
					return true;
				}
			}
			if let Some(r) = layout.action_admin {
				if rect_contains(r, x, y) {
					self.execute_search_entry(&matches[sel], false);
					return true;
				}
			}
			if let Some(r) = layout.action_location {
				if rect_contains(r, x, y) {
					self.execute_search_entry(&matches[sel], true);
					return true;
				}
			}
			for (idx, r) in &layout.result_rows {
				if rect_contains(*r, x, y) {
					self.search_selected_idx = *idx;
					self.execute_search_entry(&matches[*idx], false);
					return true;
				}
			}
		}
		true
	}

	fn handle_search_key(&mut self, code: u8) -> bool {
		match code {
			0x01 => {
				self.close_search_flyout();
				self.dirty = true;
				true
			}
			0x0E => {
				self.search_query.pop();
				self.search_selected_idx = 0;
				self.dirty = true;
				true
			}
			0x48 => {
				let count = if self.search_query.trim().is_empty() && self.search_tab == SearchFilterTab::All {
					self.search_top_apps().len()
				} else {
					self.search_matches().len()
				};
				if count > 0 {
					self.search_selected_idx = if self.search_selected_idx == 0 {
						count - 1
					} else {
						self.search_selected_idx - 1
					};
					self.dirty = true;
				}
				true
			}
			0x50 => {
				let count = if self.search_query.trim().is_empty() && self.search_tab == SearchFilterTab::All {
					self.search_top_apps().len()
				} else {
					self.search_matches().len()
				};
				if count > 0 {
					self.search_selected_idx = (self.search_selected_idx + 1) % count;
					self.dirty = true;
				}
				true
			}
			0x1C => {
				let chosen = if self.search_query.trim().is_empty() && self.search_tab == SearchFilterTab::All {
					let top = self.search_top_apps();
					top.get(self.search_selected_idx.min(top.len().saturating_sub(1))).cloned()
				} else {
					let matches = self.search_matches();
					matches.get(self.search_selected_idx.min(matches.len().saturating_sub(1))).cloned()
				};
				if let Some(entry) = chosen {
					self.execute_search_entry(&entry, false);
				} else {
					self.close_search_flyout();
					self.dirty = true;
				}
				true
			}
			_ => {
				if !self.ctrl_held && !self.alt_held && !self.win_held {
					if let Some(ch) = scancode_to_ascii(code, self.shift_held) {
						if !ch.is_control() && self.search_query.len() < 64 {
							self.search_query.push(ch);
							self.search_selected_idx = 0;
							self.dirty = true;
						}
						return true;
					}
				}
				false
			}
		}
	}

	fn draw_search_flyout(&mut self) {
		let layout = self.search_flyout_layout();
		let is_win11 = self.edition == WindowsEdition::Win11;
		let panel = layout.panel;

		let (bg, border, fg_primary, fg_muted, card_bg, hover_bg, accent, divider) = if is_win11 {
			(
				Rgba8::new(0xF3, 0xF3, 0xF3, 0xF8),
				Rgba8::new(0xD6, 0xD6, 0xD6, 0xFF),
				Rgba8::new(0x18, 0x18, 0x18, 0xFF),
				Rgba8::new(0x5E, 0x5E, 0x5E, 0xFF),
				Rgba8::new(0xFA, 0xFA, 0xFA, 0xFF),
				Rgba8::new(0xE8, 0xF0, 0xFA, 0xFF),
				Rgba8::new(0x00, 0x67, 0xC0, 0xFF),
				Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF),
			)
		} else {
			(
				Rgba8::new(0x1F, 0x1F, 0x1F, 0xF8),
				Rgba8::new(0x3D, 0x3D, 0x3D, 0xFF),
				Rgba8::new(0xF5, 0xF5, 0xF5, 0xFF),
				Rgba8::new(0xAA, 0xAA, 0xAA, 0xFF),
				Rgba8::new(0x2B, 0x2B, 0x2B, 0xFF),
				Rgba8::new(0x38, 0x38, 0x38, 0xFF),
				Rgba8::new(0x00, 0x78, 0xD7, 0xFF),
				Rgba8::new(0x36, 0x36, 0x36, 0xFF),
			)
		};

		// Drop shadow
		let shadow_a = if is_win11 { 0x1E } else { 0x30 };
		blend_fill_rect(
			&mut self.framebuffer,
			Rect::new(panel.x + 2, panel.y + 4, panel.w, panel.h),
			Rgba8::new(0x00, 0x00, 0x00, shadow_a),
		);
		blend_fill_rect(&mut self.framebuffer, panel, bg);
		draw_rect_outline(&mut self.framebuffer, panel, border);

		// Win 11 top search input pill
		if let Some(ir) = layout.input_rect {
			self.framebuffer.fill_rect(ir, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			draw_rect_outline(&mut self.framebuffer, ir, Rgba8::new(0xD0, 0xD0, 0xD0, 0xFF));
			self.framebuffer.fill_rect(Rect::new(ir.x + 2, ir.y + ir.h - 2, ir.w - 4, 2), accent);
			let mx = ir.x + 15;
			let my = ir.y + ir.h / 2 - 1;
			let glass = Rgba8::new(0x2A, 0x2A, 0x2A, 0xFF);
			for dy in -4..=4i32 {
				for dx in -4..=4i32 {
					let d2 = dx * dx + dy * dy;
					if (12..=20).contains(&d2) {
						self.framebuffer.set_pixel(mx + dx, my + dy, glass);
					}
				}
			}
			for step in 3..=6i32 {
				self.framebuffer.set_pixel(mx - step, my + step, glass);
			}
			let text_x = ir.x + 32;
			let text_y = ir.y + ((ir.h - 11) / 2).max(2);
			if self.search_query.is_empty() {
				draw_text_clipped(
					&mut self.framebuffer,
					text_x,
					text_y,
					ir.x + ir.w - 10,
					"Type here to search",
					fg_muted,
				);
				if self.search_caret_visible() {
					self.framebuffer.fill_rect(Rect::new(text_x, ir.y + 7, 1, ir.h - 14), fg_primary);
				}
			} else {
				let clipped = truncate_to_width(&self.search_query, (ir.w - 46).max(20));
				draw_text_clipped(&mut self.framebuffer, text_x, text_y, ir.x + ir.w - 10, &clipped, fg_primary);
				if self.search_caret_visible() {
					let cx = (text_x + measure_text(&clipped) + 1).min(ir.x + ir.w - 8);
					self.framebuffer.fill_rect(Rect::new(cx, ir.y + 7, 1, ir.h - 14), fg_primary);
				}
			}
		}

		// Filter tab strip
		for (tab, label, r) in &layout.tabs {
			let active = *tab == self.search_tab;
			let hovered = rect_contains(*r, self.pointer_x, self.pointer_y);
			if is_win11 {
				if active {
					self.framebuffer.fill_rect(*r, accent);
				} else if hovered {
					self.framebuffer.fill_rect(*r, hover_bg);
				} else {
					self.framebuffer.fill_rect(*r, card_bg);
					draw_rect_outline(&mut self.framebuffer, *r, divider);
				}
				let col = if active { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) } else { fg_primary };
				let tw = measure_text(label);
				draw_text(
					&mut self.framebuffer,
					r.x + (r.w - tw) / 2,
					r.y + ((r.h - 11) / 2).max(2),
					label,
					col,
				);
			} else {
				if hovered && !active {
					blend_fill_rect(&mut self.framebuffer, *r, Rgba8::new(0xFF, 0xFF, 0xFF, 0x12));
				}
				let col = if active { fg_primary } else { fg_muted };
				let tw = measure_text(label);
				if active {
					draw_text_bold(
						&mut self.framebuffer,
						r.x + (r.w - tw) / 2,
						r.y + ((r.h - 11) / 2).max(2),
						label,
						col,
					);
					self.framebuffer.fill_rect(Rect::new(r.x + 2, r.y + r.h - 3, r.w - 4, 3), accent);
				} else {
					draw_text(
						&mut self.framebuffer,
						r.x + (r.w - tw) / 2,
						r.y + ((r.h - 11) / 2).max(2),
						label,
						col,
					);
				}
			}
		}

		let tab_bottom = layout.tabs.first().map(|(_, _, r)| r.y + r.h + 4).unwrap_or(panel.y + 42);
		self.framebuffer.fill_rect(Rect::new(panel.x + 12, tab_bottom, panel.w - 24, 1), divider);

		let query_empty = self.search_query.trim().is_empty();
		if query_empty && self.search_tab == SearchFilterTab::All {
			draw_text_bold(&mut self.framebuffer, panel.x + 18, tab_bottom + 10, "Top apps", fg_primary);
			let top_apps = self.search_top_apps();
			for (idx, r) in &layout.top_app_tiles {
				let Some(entry) = top_apps.get(*idx) else {
					continue;
				};
				let hovered = rect_contains(*r, self.pointer_x, self.pointer_y);
				let selected = self.search_selected_idx == *idx;
				self.framebuffer.fill_rect(*r, if hovered || selected { hover_bg } else { card_bg });
				if selected {
					draw_rect_outline(&mut self.framebuffer, *r, accent);
				} else {
					draw_rect_outline(&mut self.framebuffer, *r, divider);
				}
				let icon_r = Rect::new(r.x + (r.w - 24) / 2, r.y + 10, 24, 24);
				let drew_host = search_entry_icon_id(entry)
					.map(|id| try_blit_real_icon(&mut self.framebuffer, &self.real_icons, id, icon_r))
					.unwrap_or(false);
				if !drew_host && !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, entry.icon_app, icon_r) {
					draw_taskbar_app_glyph(&mut self.framebuffer, icon_r, entry.icon_app, &self.real_icons);
				}
				let lbl = truncate_to_width(entry.title, r.w - 10);
				let lw = measure_text(&lbl);
				draw_text(
					&mut self.framebuffer,
					r.x + (r.w - lw) / 2,
					r.y + 42,
					&lbl,
					fg_primary,
				);
			}

			if let Some((_, first_recent)) = layout.recent_rows.first() {
				draw_text_bold(&mut self.framebuffer, panel.x + 18, first_recent.y - 20, "Recent", fg_primary);
			}
			let recents = self.search_recent_entries();
			for (idx, r) in &layout.recent_rows {
				let Some(entry) = recents.get(*idx) else {
					continue;
				};
				let hovered = rect_contains(*r, self.pointer_x, self.pointer_y);
				if hovered {
					self.framebuffer.fill_rect(*r, hover_bg);
				}
				let icon_r = Rect::new(r.x + 6, r.y + 5, 20, 20);
				let drew_host = search_entry_icon_id(entry)
					.map(|id| try_blit_real_icon(&mut self.framebuffer, &self.real_icons, id, icon_r))
					.unwrap_or(false);
				if !drew_host && !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, entry.icon_app, icon_r) {
					draw_taskbar_app_glyph(&mut self.framebuffer, icon_r, entry.icon_app, &self.real_icons);
				}
				draw_text_clipped(&mut self.framebuffer, r.x + 34, r.y + 9, r.x + r.w - 10, entry.title, fg_primary);
			}
			return;
		}

		// Filtered results + right-hand Action Preview Pane
		let matches = self.search_matches();
		if self.search_tab == SearchFilterTab::Web {
			let msg = if query_empty {
				"Type to search the web".to_string()
			} else {
				format!("Search the web for \"{}\"", self.search_query.trim())
			};
			draw_text_bold(&mut self.framebuffer, panel.x + 18, tab_bottom + 14, "Web", fg_primary);
			draw_text_clipped(&mut self.framebuffer, panel.x + 18, tab_bottom + 38, panel.x + panel.w - 18, &msg, fg_muted);
			return;
		}

		if matches.is_empty() {
			draw_text_bold(&mut self.framebuffer, panel.x + 18, tab_bottom + 16, "No results found", fg_primary);
			let hint = format!("No local apps, settings, or documents matched \"{}\".", self.search_query.trim());
			draw_text_clipped(&mut self.framebuffer, panel.x + 18, tab_bottom + 38, panel.x + panel.w - 18, &hint, fg_muted);
			return;
		}

		let sel = self.search_selected_idx.min(matches.len() - 1);
		draw_text_bold(&mut self.framebuffer, panel.x + 14, tab_bottom + 10, "Best match", fg_primary);

		let mut last_cat: Option<SearchMatchCategory> = None;
		for (idx, r) in &layout.result_rows {
			let Some(entry) = matches.get(*idx) else {
				continue;
			};
			if *idx > 0 && last_cat != Some(entry.category) {
				draw_text_bold(
					&mut self.framebuffer,
					r.x + 4,
					r.y - 16,
					entry.category.section_header(),
					fg_muted,
				);
				last_cat = Some(entry.category);
			}
			let is_sel = *idx == sel;
			let hovered = rect_contains(*r, self.pointer_x, self.pointer_y);
			if is_sel {
				self.framebuffer.fill_rect(*r, if is_win11 { hover_bg } else { accent });
				if is_win11 {
					self.framebuffer.fill_rect(Rect::new(r.x + 2, r.y + 8, 3, (r.h - 16).max(8)), accent);
				}
			} else if hovered {
				self.framebuffer.fill_rect(*r, hover_bg);
			}
			let row_fg = if is_sel && !is_win11 {
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
			} else {
				fg_primary
			};
			let row_sub = if is_sel && !is_win11 {
				Rgba8::new(0xE0, 0xEC, 0xF8, 0xFF)
			} else {
				fg_muted
			};
			let icon_sz = if *idx == 0 { 28 } else { 20 };
			let icon_r = Rect::new(r.x + 8, r.y + (r.h - icon_sz) / 2, icon_sz, icon_sz);
			let drew_host = search_entry_icon_id(entry)
				.map(|id| try_blit_real_icon(&mut self.framebuffer, &self.real_icons, id, icon_r))
				.unwrap_or(false);
			if !drew_host && !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, entry.icon_app, icon_r) {
				draw_taskbar_app_glyph(&mut self.framebuffer, icon_r, entry.icon_app, &self.real_icons);
			}
			if *idx == 0 {
				draw_text_bold(&mut self.framebuffer, r.x + 44, r.y + 9, &truncate_to_width(entry.title, r.w - 52), row_fg);
				draw_text_clipped(&mut self.framebuffer, r.x + 44, r.y + 26, r.x + r.w - 8, entry.category.label(), row_sub);
			} else {
				draw_text_clipped(&mut self.framebuffer, r.x + 36, r.y + 10, r.x + r.w - 8, entry.title, row_fg);
			}
		}

		// Right-hand Action Preview Pane
		if let Some(pane) = layout.preview_pane {
			self.framebuffer.fill_rect(pane, card_bg);
			draw_rect_outline(&mut self.framebuffer, pane, divider);

			let entry = &matches[sel];
			let icon_r = Rect::new(pane.x + (pane.w - 32) / 2, pane.y + 18, 32, 32);
			let drew_host = search_entry_icon_id(entry)
				.map(|id| try_blit_real_icon(&mut self.framebuffer, &self.real_icons, id, icon_r))
				.unwrap_or(false);
			if !drew_host && !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, entry.icon_app, icon_r) {
				draw_taskbar_app_glyph(&mut self.framebuffer, icon_r, entry.icon_app, &self.real_icons);
			}
			let title_s = truncate_to_width(entry.title, pane.w - 20);
			let tw = measure_text(&title_s);
			draw_text_bold(&mut self.framebuffer, pane.x + (pane.w - tw) / 2, pane.y + 60, &title_s, fg_primary);
			let type_s = entry.category.label();
			let sw = measure_text(type_s);
			draw_text(&mut self.framebuffer, pane.x + (pane.w - sw) / 2, pane.y + 78, type_s, fg_muted);

			self.framebuffer.fill_rect(Rect::new(pane.x + 12, pane.y + 100, (pane.w - 24).max(20), 1), divider);

			let actions: [(Option<Rect>, &str); 3] = [
				(layout.action_open, "Open"),
				(layout.action_admin, "Run as administrator"),
				(layout.action_location, "Open file location"),
			];
			for (opt_r, label) in actions {
				let Some(ar) = opt_r else { continue };
				if rect_contains(ar, self.pointer_x, self.pointer_y) {
					self.framebuffer.fill_rect(ar, hover_bg);
				}
				draw_text_clipped(&mut self.framebuffer, ar.x + 10, ar.y + 9, ar.x + ar.w - 8, label, fg_primary);
			}
		}
	}

	fn open_context_menu(&mut self, x: i32, y: i32, target_win_id: Option<u32>, items: Vec<ContextMenuItem>) {
		let tb_h = taskbar_height_for(self.edition);
		let work_area = ResampleRect::new(0, 0, self.width as i32, self.height as i32);
		let taskbar_rect = if tb_h > 0 {
			ResampleRect::new(0, self.height as i32 - tb_h, self.width as i32, tb_h)
		} else {
			ResampleRect::new(0, 0, 0, 0)
		};
		let base_w = compute_menu_width(&items);
		let base_h = 8 + (items.len() as i32) * ContextMenuState::ITEM_H;
		let (width, height) = if let Some(era) = modern_menu_era_for(self.edition) {
			let probe = ContextMenuState {
				x,
				y,
				width: base_w,
				target_win_id,
				items: items.clone(),
				selected_item: None,
				open_submenu: None,
				sub_selected_item: None,
			};
			let usable_h = (self.height as i32 - tb_h).max(1);
			let modern = build_modern_context_menu(&probe, era, self.width as i32, usable_h, (x, y));
			let (mw, mh) = modern
				.levels
				.first()
				.map(|l| (l.rect.w, l.rect.h))
				.unwrap_or((base_w, base_h));
			(mw.max(base_w), mh.max(base_h))
		} else {
			(base_w, base_h)
		};
		let placed = place_context_menu_rect(x, y, width, height, work_area, taskbar_rect);
		self.context_menu = Some(ContextMenuState {
			x: placed.x,
			y: placed.y,
			width,
			target_win_id,
			items,
			selected_item: None,
			open_submenu: None,
			sub_selected_item: None,
		});
		self.close_start_menu();
		self.active_flyout = TrayFlyout::None;
		self.network_flyout.open = false;
		self.dirty = true;
	}

	fn open_system_menu(&mut self, win_id: u32, x: i32, y: i32) {
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return;
		};
		let can_restore = win.maximized || win.minimized;
		let can_move = !win.maximized && !win.minimized;
		let can_size = win.resizable && !win.maximized && !win.minimized;
		let can_minimize = !win.minimized;
		let can_maximize = win.resizable && !win.maximized;
		let items = vec![
			ContextMenuItem::item("&Restore", ContextAction::WindowRestore).with_enabled(can_restore),
			ContextMenuItem::item("&Move", ContextAction::WindowMove).with_enabled(can_move),
			ContextMenuItem::item("&Size", ContextAction::WindowSize).with_enabled(can_size),
			ContextMenuItem::item("Mi&nimize", ContextAction::WindowMinimize).with_enabled(can_minimize),
			ContextMenuItem::item("Ma&ximize", ContextAction::WindowMaximize).with_enabled(can_maximize),
			ContextMenuItem::item("&Close\tAlt+F4", ContextAction::WindowClose).sep(),
		];
		self.open_context_menu(x, y, Some(win_id), items);
	}

	fn cascade_windows(&mut self) {
		let tb_h = taskbar_height_for(self.edition);
		let usable_w = (self.width as i32).max(200);
		let usable_h = (self.height as i32 - tb_h).max(160);
		for (i, w) in self.windows.iter_mut().enumerate() {
			w.minimized = false;
			w.maximized = false;
			w.anim_from = None;
			let off = (i as i32 % 8) * 26;
			w.bounds.x = (32 + off).min((usable_w - 160).max(8));
			w.bounds.y = (28 + off).min((usable_h - 140).max(8));
			w.invalidate_frame_cache();
		}
		if let Some(last_id) = self.windows.last().map(|w| w.id) {
			self.active_win_id = Some(last_id);
		}
		self.dirty = true;
	}

	fn tile_windows_horizontal(&mut self) {
		let tb_h = taskbar_height_for(self.edition);
		let usable_w = (self.width as i32).max(200);
		let usable_h = (self.height as i32 - tb_h).max(160);
		let mut indices: Vec<usize> = self
			.windows
			.iter()
			.enumerate()
			.filter(|(_, w)| !w.minimized)
			.map(|(i, _)| i)
			.collect();
		if indices.is_empty() {
			indices = (0..self.windows.len()).collect();
		}
		let count = indices.len();
		if count == 0 {
			return;
		}
		let strip_h = (usable_h / count as i32).max(100);
		for (slot, idx) in indices.into_iter().enumerate() {
			let w = &mut self.windows[idx];
			w.minimized = false;
			w.maximized = false;
			w.anim_from = None;
			let y = (slot as i32) * strip_h;
			let h = if slot + 1 == count {
				(usable_h - y).max(100)
			} else {
				strip_h
			};
			w.bounds = Rect::new(0, y, usable_w, h);
			w.invalidate_frame_cache();
		}
		self.dirty = true;
	}

	fn tile_windows_vertical(&mut self) {
		let tb_h = taskbar_height_for(self.edition);
		let usable_w = (self.width as i32).max(200);
		let usable_h = (self.height as i32 - tb_h).max(160);
		let mut indices: Vec<usize> = self
			.windows
			.iter()
			.enumerate()
			.filter(|(_, w)| !w.minimized)
			.map(|(i, _)| i)
			.collect();
		if indices.is_empty() {
			indices = (0..self.windows.len()).collect();
		}
		let count = indices.len();
		if count == 0 {
			return;
		}
		let col_w = (usable_w / count as i32).max(140);
		for (slot, idx) in indices.into_iter().enumerate() {
			let w = &mut self.windows[idx];
			w.minimized = false;
			w.maximized = false;
			w.anim_from = None;
			let x = (slot as i32) * col_w;
			let width = if slot + 1 == count {
				(usable_w - x).max(140)
			} else {
				col_w
			};
			w.bounds = Rect::new(x, 0, width, usable_h);
			w.invalidate_frame_cache();
		}
		self.dirty = true;
	}

	fn minimize_all_windows(&mut self) {
		for w in &mut self.windows {
			w.minimized = true;
		}
		self.active_win_id = None;
		self.dirty = true;
	}

	fn reflow_desktop_icons_for_size(&mut self) {
		let (base_cw, base_ch, _) = desktop_icon_grid_metrics(self.edition);
		let (cell_w, cell_h) = match self.desktop_icon_size {
			0 => (64, 66),
			2 => (94, 102),
			_ => (base_cw, base_ch),
		};
		let tb_h = taskbar_height_for(self.edition);
		let usable_h = (self.height as i32 - tb_h - 16).max(cell_h);
		let rows_per_col = (usable_h / cell_h).max(1);
		for (i, icon) in self.desktop_icons.iter_mut().enumerate() {
			let col = (i as i32) / rows_per_col;
			let row = (i as i32) % rows_per_col;
			icon.rect = Rect::new(10 + col * cell_w, 10 + row * cell_h, cell_w - 4, cell_h - 4);
		}
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
	}

	fn sort_desktop_icons(&mut self, mode: u8) {
		self.desktop_sort_mode = mode;
		match mode {
			0 => self
				.desktop_icons
				.sort_by(|a, b| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase())),
			1 => self
				.desktop_icons
				.sort_by(|a, b| b.label.len().cmp(&a.label.len()).then_with(|| a.label.cmp(&b.label))),
			2 => self
				.desktop_icons
				.sort_by(|a, b| format!("{:?}", a.app).cmp(&format!("{:?}", b.app)).then_with(|| a.label.cmp(&b.label))),
			_ => self.desktop_icons.reverse(),
		}
		self.reflow_desktop_icons_for_size();
	}

	fn add_desktop_item_icon(&mut self, label: String, app: WasmAppKind) {
		let idx = self.desktop_icons.len();
		self.desktop_icons.push(DesktopIcon {
			label,
			app,
			host_app_id: None,
			rect: Rect::new(10, 10 + (idx as i32) * 80, 72, 74),
			selected: false,
		});
		self.reflow_desktop_icons_for_size();
	}

	fn begin_explorer_item_rename(&mut self, win_id: u32) {
		let Some(win) = self.windows.iter().find(|w| w.id == win_id && w.app == WasmAppKind::Explorer) else {
			return;
		};
		let row = win.selected_row;
		let entries = Self::explorer_entries_for(win);
		let Some((name, _, _)) = entries.get(row) else {
			return;
		};
		let bounds = self.effective_bounds(win);
		let metrics = self.window_chrome_metrics(bounds, win.maximized);
		let cr = metrics.client_rect;
		let edit_rect = win
			.explorer_hit_zones
			.item_rects
			.iter()
			.find(|&&(r_idx, _)| r_idx == row)
			.map(|&(_, r)| RenameRect::new(cr.x + r.x, cr.y + r.y, r.w.max(120), r.h.max(20)))
			.unwrap_or_else(|| RenameRect::new(cr.x + 140, cr.y + 80 + (row as i32) * 20, 160, 20));
		self.rename_explorer_target = Some((win_id, row));
		self.rename_editor
			.begin_rename(0x8000_0000u64 | (win_id as u64), name, false, edit_rect);
		self.dirty = true;
	}

	fn open_find_replace_dialog(&mut self, win_id: u32, replace_mode: bool) {
		self.find_replace_dialog = Some(FindReplaceDialogState {
			win_id,
			replace_mode,
			find_query: String::new(),
			replace_text: String::new(),
			active_field: 0,
			status: String::new(),
		});
		self.context_menu = None;
		self.open_menubar = None;
		self.dirty = true;
	}

	fn execute_find_next(&mut self) -> bool {
		let Some(dlg) = self.find_replace_dialog.as_mut() else {
			return false;
		};
		if dlg.find_query.is_empty() {
			dlg.status = "Enter text to find".to_string();
			return false;
		}
		let query_lower = dlg.find_query.to_ascii_lowercase();
		let win_id = dlg.win_id;
		let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) else {
			return false;
		};
		let n = w.lines.len();
		if n == 0 {
			return false;
		}
		let start_row = w.cursor_row.min(n - 1);
		let start_col = (w.cursor_col + 1).min(w.lines[start_row].len());
		for step in 0..=n {
			let row = (start_row + step) % n;
			let line_lower = w.lines[row].to_ascii_lowercase();
			let search_from = if step == 0 { start_col } else { 0 };
			if let Some(rel) = line_lower[search_from..].find(&query_lower) {
				w.cursor_row = row;
				w.cursor_col = search_from + rel;
				w.select_all = false;
				w.invalidate_frame_cache();
				if let Some(d) = self.find_replace_dialog.as_mut() {
					d.status = format!("Found at Ln {}, Col {}", row + 1, search_from + rel + 1);
				}
				self.dirty = true;
				return true;
			}
		}
		if let Some(d) = self.find_replace_dialog.as_mut() {
			d.status = format!("Cannot find \"{}\"", d.find_query);
		}
		self.dirty = true;
		false
	}

	fn execute_replace_current(&mut self) -> bool {
		let Some((win_id, query, replacement)) = self
			.find_replace_dialog
			.as_ref()
			.map(|d| (d.win_id, d.find_query.clone(), d.replace_text.clone()))
		else {
			return false;
		};
		if query.is_empty() {
			return false;
		}
		let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
			return false;
		};
		let query_lower = query.to_ascii_lowercase();
		let n = self.windows[pos].lines.len();
		for row in 0..n {
			let line_lower = self.windows[pos].lines[row].to_ascii_lowercase();
			if let Some(col) = line_lower.find(&query_lower) {
				self.notepad_push_undo(pos);
				let w = &mut self.windows[pos];
				w.lines[row].replace_range(col..col + query.len(), &replacement);
				w.cursor_row = row;
				w.cursor_col = col + replacement.len();
				w.invalidate_frame_cache();
				if let Some(d) = self.find_replace_dialog.as_mut() {
					d.status = format!("Replaced at Ln {}", row + 1);
				}
				self.dirty = true;
				return true;
			}
		}
		if let Some(d) = self.find_replace_dialog.as_mut() {
			d.status = format!("Cannot find \"{}\"", query);
		}
		self.dirty = true;
		false
	}

	fn execute_context_action(&mut self, action: ContextAction, target_win_id: Option<u32>) {
		match action {
			ContextAction::DesktopView => {
				self.desktop_icon_size = (self.desktop_icon_size + 1) % 3;
				self.reflow_desktop_icons_for_size();
			}
			ContextAction::DesktopViewSize(sz) => {
				self.desktop_icon_size = sz.min(2);
				self.reflow_desktop_icons_for_size();
			}
			ContextAction::DesktopSort => {
				let next = (self.desktop_sort_mode + 1) % 4;
				self.sort_desktop_icons(next);
			}
			ContextAction::DesktopSortBy(mode) => {
				self.sort_desktop_icons(mode);
			}
			ContextAction::DesktopRefresh => {
				self.desktop_icons = build_desktop_icons(self.edition, self.sub_edition, self.height);
				self.reflow_desktop_icons_for_size();
			}
			ContextAction::DesktopNewFolder => {
				let n = self
					.desktop_icons
					.iter()
					.filter(|ic| ic.label.starts_with("New Folder"))
					.count()
					+ 1;
				let name = if n == 1 {
					"New Folder".to_string()
				} else {
					format!("New Folder ({n})")
				};
				self.add_desktop_item_icon(name, WasmAppKind::Explorer);
			}
			ContextAction::DesktopNewTextDoc => {
				let n = self
					.desktop_icons
					.iter()
					.filter(|ic| ic.label.starts_with("New Text Document"))
					.count()
					+ 1;
				let name = if n == 1 {
					"New Text Document.txt".to_string()
				} else {
					format!("New Text Document ({n}).txt")
				};
				self.virtual_files
					.insert(name.to_ascii_lowercase(), vec![String::new()]);
				self.add_desktop_item_icon(name, WasmAppKind::Notepad);
			}
			ContextAction::DesktopNewShortcut => {
				let n = self
					.desktop_icons
					.iter()
					.filter(|ic| ic.label.starts_with("New Shortcut"))
					.count()
					+ 1;
				let name = if n == 1 {
					"New Shortcut".to_string()
				} else {
					format!("New Shortcut ({n})")
				};
				self.add_desktop_item_icon(name, WasmAppKind::RunDialog);
			}
			ContextAction::DesktopDisplaySettings | ContextAction::DesktopProperties | ContextAction::TaskbarProperties => {
				self.launch_app(WasmAppKind::DisplayProperties);
			}
			ContextAction::DesktopIconOpen(idx) => {
				if let Some(icon) = self.desktop_icons.get(idx).cloned() {
					if let Some(hid) = icon.host_app_id {
						self.enqueue_host_launch(hid);
					} else {
						self.launch_app(icon.app);
					}
				}
			}
			ContextAction::DesktopIconRename(idx) => {
				self.begin_desktop_icon_rename(idx);
			}
			ContextAction::TaskbarTaskMgr => {
				self.launch_app(WasmAppKind::TaskManager);
			}
			ContextAction::TaskbarShowDesktop => {
				let any_visible = self.windows.iter().any(|w| !w.minimized);
				for w in &mut self.windows {
					w.minimized = any_visible;
				}
				self.active_win_id = if any_visible {
					None
				} else {
					self.windows.last().map(|w| w.id)
				};
			}
			ContextAction::TaskbarMinimizeAll => {
				self.minimize_all_windows();
			}
			ContextAction::TaskbarCascade => {
				self.cascade_windows();
			}
			ContextAction::TaskbarTileHorizontal => {
				self.tile_windows_horizontal();
			}
			ContextAction::TaskbarTileVertical => {
				self.tile_windows_vertical();
			}
			ContextAction::TaskbarLockToggle => {
				self.taskbar_locked = !self.taskbar_locked;
			}
			ContextAction::StartOpen => {
				let id = self.launch_app(WasmAppKind::Explorer);
				if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
					self.set_explorer_loc(pos, ExplorerLoc::UserProfileDir, false);
				}
			}
			ContextAction::StartExplore => {
				let id = self.launch_app(WasmAppKind::Explorer);
				if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
					self.set_explorer_loc(pos, ExplorerLoc::Computer, false);
				}
			}
			ContextAction::StartSearch => {
				self.open_search_flyout();
			}
			ContextAction::StartRun => {
				self.launch_app(WasmAppKind::RunDialog);
			}
			ContextAction::StartShutDown => {
				self.shutdown_dialog_open = true;
				self.close_start_menu();
			}
			ContextAction::TrayAdjustDateTime => {
				self.active_flyout = TrayFlyout::Clock;
			}
			ContextAction::TrayVolumeMixer => {
				self.active_flyout = TrayFlyout::Volume;
			}
			ContextAction::TrayNetworkSettings => {
				self.active_flyout = TrayFlyout::Network;
				self.network_flyout.open = true;
			}
			ContextAction::ExplorerOpen => {
				if let Some(id) = target_win_id {
					self.explorer_activate_selected(id);
				}
			}
			ContextAction::ExplorerCut | ContextAction::ExplorerCopy => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter().find(|w| w.id == id) {
						let entries = Self::explorer_entries_for(w);
						if let Some((name, _, _)) = entries.get(w.selected_row) {
							self.explorer_clipboard = Some((name.clone(), action == ContextAction::ExplorerCut));
						}
					}
				}
			}
			ContextAction::ExplorerPaste => {
				if let (Some(id), Some((name, _))) = (target_win_id, self.explorer_clipboard.clone()) {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						let loc = w.explorer_loc;
						w.explorer_extra_folders.push((loc, format!("{name} - Copy")));
						w.invalidate_frame_cache();
					}
				}
			}
			ContextAction::ExplorerNewFolder => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						let loc = w.explorer_loc;
						let n = w.explorer_extra_folders.iter().filter(|(l, _)| *l == loc).count() + 1;
						w.explorer_extra_folders.push((loc, format!("New Folder ({n})")));
						w.invalidate_frame_cache();
					}
				}
			}
			ContextAction::ExplorerDelete => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						let base_len = w.explorer_loc.entries().len();
						if w.selected_row >= base_len {
							let extra_idx = w.selected_row - base_len;
							let loc = w.explorer_loc;
							let mut seen = 0usize;
							if let Some(rm_pos) = w.explorer_extra_folders.iter().position(|(l, _)| {
								if *l == loc {
									if seen == extra_idx {
										return true;
									}
									seen += 1;
								}
								false
							}) {
								w.explorer_extra_folders.remove(rm_pos);
								w.selected_row = w.selected_row.saturating_sub(1);
								w.invalidate_frame_cache();
							}
						}
					}
				}
			}
			ContextAction::ExplorerRename => {
				if let Some(id) = target_win_id {
					self.begin_explorer_item_rename(id);
				}
			}
			ContextAction::ExplorerRefresh => {}
			ContextAction::ExplorerProperties => {
				self.launch_app(WasmAppKind::SystemInfo);
			}
			ContextAction::ExplorerFolderOptions => {
				self.launch_app(WasmAppKind::FolderOptions);
			}
			ContextAction::CalcStandard | ContextAction::CalcScientific => {
				let sci = action == ContextAction::CalcScientific;
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.calc.scientific = sci;
						if !sci {
							w.calc.set_radix(CalcRadix::Dec);
						}
						let max_w = (self.width as i32 - 32).max(260);
						w.bounds.w = if sci { 456.min(max_w) } else { 280.min(max_w) };
						w.bounds.h = if sci { 356 } else { 344 };
					}
				}
			}
			ContextAction::PaintOpen => {
				if let Some(id) = target_win_id {
					self.open_comdlg_file_dialog(id, FileDialogKind::Open);
				}
			}
			ContextAction::PaintSaveAs => {
				if let Some(id) = target_win_id {
					self.open_comdlg_file_dialog(id, FileDialogKind::Save);
				}
			}
			ContextAction::PaintNew | ContextAction::PaintClear => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.clear_canvas();
						}
					}
				}
			}
			ContextAction::PaintUndo => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.undo();
						}
					}
				}
			}
			ContextAction::PaintClearSelection => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.selection = None;
							p.freeform_pts.clear();
						}
					}
				}
			}
			ContextAction::PaintFlipH => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.flip_horizontal();
						}
					}
				}
			}
			ContextAction::PaintFlipV => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.flip_vertical();
						}
					}
				}
			}
			ContextAction::PaintInvert => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.invert_colors();
						}
					}
				}
			}
			ContextAction::PaintSwapColors => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							core::mem::swap(&mut p.fg_color, &mut p.bg_color);
						}
					}
				}
			}
			ContextAction::PaintResetPalette => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(p) = w.paint.as_mut() {
							p.color_idx = 0;
							p.fg_color = PAINT_PALETTE[0];
							p.bg_color = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
						}
					}
				}
			}
			ContextAction::RegNewKey => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.create_new_key();
						}
						if let Some(preg) = w.ported_regedit.as_mut() {
							let _ = preg.create_new_key();
						}
					}
				}
			}
			ContextAction::RegNewStringValue => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.create_new_value(false);
						}
						if let Some(preg) = w.ported_regedit.as_mut() {
							let _ = preg.create_new_value(PortedRegValueKind::Sz);
						}
					}
				}
			}
			ContextAction::RegNewDwordValue => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.create_new_value(true);
						}
						if let Some(preg) = w.ported_regedit.as_mut() {
							let _ = preg.create_new_value(PortedRegValueKind::Dword);
						}
					}
				}
			}
			ContextAction::RegModifyValue => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.begin_modify_value();
						}
						if let Some(preg) = w.ported_regedit.as_mut() {
							let _ = preg.open_value_editor(false);
						}
					}
				}
			}
			ContextAction::RegDelete => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.delete_selected();
						}
						if let Some(preg) = w.ported_regedit.as_mut() {
							let _ = preg.execute_command(wordpad_regedit::ID_DELETE);
						}
					}
				}
			}
			ContextAction::RegRename => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.begin_rename();
						}
						if let Some(preg) = w.ported_regedit.as_mut() {
							let _ = preg.execute_command(wordpad_regedit::ID_RENAME);
						}
					}
				}
			}
			ContextAction::RegFind => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						if let Some(reg) = w.regedit.as_mut() {
							reg.begin_find();
						}
					}
				}
			}
			ContextAction::EditUndo => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						self.notepad_undo(pos);
					}
				}
			}
			ContextAction::EditCut => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						self.notepad_cut(pos);
					}
				}
			}
			ContextAction::EditCopy => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						self.notepad_copy(pos);
					}
				}
			}
			ContextAction::EditPaste => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						self.notepad_paste(pos);
					}
				}
			}
			ContextAction::EditDelete => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						self.notepad_delete(pos);
					}
				}
			}
			ContextAction::EditSelectAll => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.select_all = true;
					}
				}
			}
			ContextAction::TaskMgrEndProcess | ContextAction::TaskMgrEndProcessTree => {
				if let Some(id) = target_win_id {
					self.taskmgr_end_selected(id);
				}
			}
			ContextAction::TaskMgrSetPriority | ContextAction::TaskMgrGoToServices | ContextAction::TaskMgrAlwaysOnTop => {
				self.dirty = true;
			}
			ContextAction::TaskMgrProperties => {
				self.launch_app(WasmAppKind::SystemInfo);
			}
			ContextAction::TaskMgrNewTask => {
				self.launch_app(WasmAppKind::RunDialog);
			}
			ContextAction::TaskMgrRefresh => {
				self.cpu_history.rotate_left(1);
				self.cpu_history[39] = (10 + (self.windows.len() as u8 * 4)).min(90);
			}
			ContextAction::CmdPaste => {
				if let Some(id) = target_win_id {
					let clip = self.clipboard.replace(['\r', '\n'], " ");
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						let idx = w.cmd_cursor.min(w.input_buf.len());
						w.input_buf.insert_str(idx, &clip);
						w.cmd_cursor = idx + clip.len();
						w.cmd_auto_scroll = true;
					}
				}
			}
			ContextAction::CmdClear => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.lines.clear();
						w.cmd_scroll = 0;
						w.cmd_auto_scroll = true;
					}
				}
			}
			ContextAction::WindowRestore => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						let w = &mut self.windows[pos];
						w.maximized = false;
						w.minimized = false;
						w.anim_from = None;
						w.invalidate_frame_cache();
						self.active_win_id = Some(id);
					}
				}
			}
			ContextAction::WindowMove | ContextAction::WindowSize => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.minimized = false;
						self.active_win_id = Some(id);
					}
				}
			}
			ContextAction::WindowMinimize => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.minimized = true;
					}
					self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
				}
			}
			ContextAction::WindowMaximize => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						if self.windows[pos].resizable && !self.windows[pos].maximized {
							self.toggle_window_maximize(pos);
						}
					}
				}
			}
			ContextAction::WindowClose => {
				if let Some(id) = target_win_id {
					self.close_window_by_id(id);
					if self.open_menubar.map(|m| m.win_id == id).unwrap_or(false) {
						self.open_menubar = None;
					}
					self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
				}
			}
			ContextAction::NotepadNew => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						self.notepad_push_undo(pos);
						self.windows[pos].lines = vec![String::new()];
						self.windows[pos].cursor_row = 0;
						self.windows[pos].cursor_col = 0;
						self.windows[pos].select_all = false;
						self.windows[pos].notepad_file_path = None;
						self.windows[pos].title = if self.windows[pos].app == WasmAppKind::WordPad {
							"Document - WordPad".to_string()
						} else {
							"Untitled - Notepad".to_string()
						};
					}
				}
			}
			ContextAction::NotepadOpen => {
				if let Some(id) = target_win_id {
					self.open_comdlg_file_dialog(id, FileDialogKind::Open);
				}
			}
			ContextAction::NotepadSaveAs => {
				if let Some(id) = target_win_id {
					self.open_comdlg_file_dialog(id, FileDialogKind::Save);
				}
			}
			ContextAction::NotepadFind => {
				if let Some(id) = target_win_id {
					self.open_find_replace_dialog(id, false);
				}
			}
			ContextAction::NotepadReplace => {
				if let Some(id) = target_win_id {
					self.open_find_replace_dialog(id, true);
				}
			}
			ContextAction::NotepadFont => {
				if let Some(id) = target_win_id {
					self.open_comdlg_font_dialog(id);
				}
			}
			ContextAction::NotepadSave => {
				if let Some(id) = target_win_id {
					if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
						let path = self.windows[pos]
							.notepad_file_path
							.clone()
							.unwrap_or_else(|| "C:\\Users\\Darcy Reed\\Documents\\notes.txt".to_string());
						let fname = path.rsplit('\\').next().unwrap_or("notes.txt").to_string();
						let saved_lines = self.windows[pos].lines.clone();
						self.virtual_files.insert(fname.to_ascii_lowercase(), saved_lines);
						self.windows[pos].notepad_file_path = Some(path);
						let clean_title = self.windows[pos].title.trim_start_matches('*').to_string();
						if clean_title.starts_with("Untitled") {
							self.windows[pos].title = format!("{fname} - Notepad");
						} else {
							self.windows[pos].title = clean_title;
						}
					}
				}
			}
			ContextAction::NotepadWordWrap => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.notepad_word_wrap = !w.notepad_word_wrap;
					}
				}
			}
			ContextAction::NotepadStatusBar => {
				if let Some(id) = target_win_id {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == id) {
						w.notepad_show_status_bar = !w.notepad_show_status_bar;
					}
				}
			}
			ContextAction::NotepadAbout => {
				self.launch_app(WasmAppKind::WinVer);
			}
			ContextAction::OpenHelpSupport => {
				self.launch_app(WasmAppKind::HelpAndSupport);
			}
			ContextAction::NoOp => {}
		}
		self.dirty = true;
	}

	fn explorer_entries_for(win: &NativeWasmWindow) -> Vec<(String, String, Option<ExplorerLoc>)> {
		let mut raw: Vec<(String, String, Option<ExplorerLoc>)> = win
			.explorer_loc
			.entries()
			.iter()
			.map(|(n, d, loc)| ((*n).to_string(), (*d).to_string(), *loc))
			.collect();
		for (loc, name) in &win.explorer_extra_folders {
			if *loc == win.explorer_loc {
				raw.push((name.clone(), "File Folder".to_string(), None));
			}
		}
		if win.explorer_loc == ExplorerLoc::ControlPanel
			&& win.explorer_sort_col == ExplorerSortColumn::Name
			&& win.explorer_sort_asc
		{
			return raw;
		}
		let mut items: Vec<ExplorerItem> = raw
			.iter()
			.map(|(n, d, loc)| raw_entry_to_explorer_item(n, d, *loc))
			.collect();
		sort_explorer_items(&mut items, win.explorer_sort_col.as_index(), win.explorer_sort_asc);
		let mut used = vec![false; raw.len()];
		let mut out = Vec::with_capacity(raw.len());
		for item in &items {
			if let Some((idx, entry)) = raw
				.iter()
				.enumerate()
				.find(|(i, (n, _, _))| !used[*i] && *n == item.name)
			{
				used[idx] = true;
				out.push(entry.clone());
			}
		}
		out
	}

	fn set_explorer_loc(&mut self, pos: usize, next: ExplorerLoc, push_history: bool) {
		if pos >= self.windows.len() {
			return;
		}
		if push_history {
			let prev = self.windows[pos].explorer_loc;
			self.windows[pos].explorer_history.push(prev);
			self.windows[pos].explorer_forward_history.clear();
		}
		self.windows[pos].explorer_loc = next;
		let target_path = next.path_label(self.edition);
		if push_history {
			self.windows[pos].explorer_nav.navigate_to(target_path);
		} else {
			self.windows[pos].explorer_nav.current_path = target_path.to_string();
			self.windows[pos].explorer_nav.open_breadcrumb_dropdown = None;
		}
		self.windows[pos].selected_row = 0;
		if self.windows[pos].app == WasmAppKind::Explorer {
			self.windows[pos].title = next.window_title(self.edition).to_string();
		}
		self.windows[pos].invalidate_frame_cache();
		self.dirty = true;
	}

	fn virtual_file_lines(&self, filename: &str) -> Vec<String> {
		let base = filename.rsplit(['\\', '/']).next().unwrap_or(filename);
		let key = base.to_ascii_lowercase();
		if let Some(saved) = self.virtual_files.get(&key) {
			return saved.clone();
		}
		let ed_name = self.effective_edition_name().to_string();
		match key.as_str() {
			"win.ini" => vec![
				"; for 16-bit app support".to_string(),
				"[fonts]".to_string(),
				"[extensions]".to_string(),
				"[mci extensions]".to_string(),
				"[files]".to_string(),
				"[Mail]".to_string(),
				"MAPI=1".to_string(),
			],
			"readme.txt" => vec![
				format!("{} ({})", ed_name, DEFAULT_USER_NAME),
				"vibeOS native Windows desktop session.".to_string(),
				"Network adapter: vibeDOS Virtual Ethernet Adapter (10.0.2.15)".to_string(),
			],
			"notes.txt" => vec![
				"vibeOS Notes".to_string(),
				"Saved in C:\\Users\\Darcy Reed\\Documents\\notes.txt".to_string(),
			],
			"vibeos-notes.txt" => vec![
				"vibeOS Downloads Note".to_string(),
				"C:\\Users\\Darcy Reed\\Downloads\\vibeos-notes.txt".to_string(),
			],
			_ => vec![
				format!("File: {filename}"),
				String::new(),
				"Opened from File Explorer in vibeOS.".to_string(),
			],
		}
	}

	fn open_notepad_file(&mut self, filename: &str) {
		let lines = self.virtual_file_lines(filename);
		let base = filename.rsplit(['\\', '/']).next().unwrap_or(filename);
		let full_path = if filename.contains('\\') {
			filename.to_string()
		} else if base.eq_ignore_ascii_case("win.ini") {
			format!("C:\\Windows\\{base}")
		} else {
			format!("C:\\Users\\Darcy Reed\\Documents\\{base}")
		};
		let id = self.launch_app(WasmAppKind::Notepad);
		if let Some(win) = self.windows.iter_mut().find(|w| w.id == id) {
			win.title = format!("{base} - Notepad");
			win.lines = lines;
			win.notepad_file_path = Some(full_path);
			win.cursor_row = 0;
			win.cursor_col = 0;
		}
	}

	fn launch_modern_shell_app_id(&mut self, id: &str) {
		match id.to_ascii_lowercase().as_str() {
			"desktop" => {}
			"explorer" | "file_explorer" | "this_pc" | "computer" => {
				self.launch_app(WasmAppKind::Explorer);
			}
			"cmd" | "terminal" => {
				self.launch_app(WasmAppKind::CmdPrompt);
			}
			"powershell" => {
				self.launch_app(WasmAppKind::PowerShell);
			}
			"notepad" | "rec1" => {
				self.launch_app(WasmAppKind::Notepad);
			}
			"wordpad" | "rec2" => {
				self.launch_app(WasmAppKind::WordPad);
			}
			"calc" | "calculator" | "rec5" => {
				self.launch_app(WasmAppKind::Calculator);
			}
			"paint" | "mspaint" => {
				self.launch_app(WasmAppKind::Paint);
			}
			"taskmgr" | "task_manager" => {
				self.launch_app(WasmAppKind::TaskManager);
			}
			"settings" | "control" | "rec6" => {
				self.launch_app(WasmAppKind::ControlPanel);
			}
			"regedit" => {
				self.launch_app(WasmAppKind::RegEdit);
			}
			"services" | "services.msc" => {
				self.launch("services.msc");
			}
			"sysinfo" | "msinfo32" => {
				self.launch_app(WasmAppKind::SystemInfo);
			}
			"run" => {
				self.launch_app(WasmAppKind::RunDialog);
			}
			"clock" | "calendar" => {
				self.toggle_tray_flyout(TrayFlyout::Clock);
			}
			"rec3" => {
				self.launch_app(WasmAppKind::PowerShell);
			}
			"rec4" | "photos" => {
				let wid = self.launch_app(WasmAppKind::Explorer);
				if let Some(pos) = self.windows.iter().position(|w| w.id == wid) {
					self.set_explorer_loc(pos, ExplorerLoc::PicturesDir, false);
				}
			}
			other => {
				if let Some(host_id) = WasmAppKind::host_app_id_for_command(other) {
					self.enqueue_host_launch(host_id);
				} else if let Some(app) = WasmAppKind::from_command_name(other) {
					self.launch_app(app);
				} else {
					self.launch_app(WasmAppKind::Explorer);
				}
			}
		}
	}

	fn build_win11_taskbar_config(&self) -> (Win11TaskbarConfig, Vec<Win7TaskbarEntry>) {
		let entries = self.win7_taskbar_entries();
		let items: Vec<TaskbarAppItem> = entries
			.iter()
			.map(|entry| {
				let icon = match entry.app {
					WasmAppKind::Explorer => ShellAppIcon::FileExplorer,
					WasmAppKind::CmdPrompt => ShellAppIcon::CommandPrompt,
					WasmAppKind::PowerShell => ShellAppIcon::PowerShell,
					WasmAppKind::Notepad | WasmAppKind::WordPad => ShellAppIcon::Notepad,
					WasmAppKind::Calculator => ShellAppIcon::Calculator,
					WasmAppKind::Paint => ShellAppIcon::Paint,
					WasmAppKind::ControlPanel | WasmAppKind::DisplayProperties | WasmAppKind::FolderOptions => {
						ShellAppIcon::Settings
					}
					WasmAppKind::TaskManager => ShellAppIcon::TaskManager,
					_ => ShellAppIcon::Terminal,
				};
				let state = if entry.active {
					TaskbarAppState::RunningActive
				} else if entry.win_id.is_some() {
					TaskbarAppState::RunningInactive
				} else {
					TaskbarAppState::Pinned
				};
				TaskbarAppItem::new(entry.app.tag(), entry.app.title(self.edition), icon, state)
			})
			.collect();
		let mut cfg = Win11TaskbarConfig {
			screen_w: self.width as i32,
			screen_h: self.height as i32,
			dpi: 96,
			theme: ShellThemeMode::Light,
			alignment: Win11TaskbarAlignment::Center,
			accent_argb: 0xFF00_67C0,
			start_open: self.start_open,
			quick_settings_open: matches!(self.active_flyout, TrayFlyout::Volume | TrayFlyout::Network),
			notifications_open: self.active_flyout == TrayFlyout::Clock,
			has_unread_notifications: false,
			time_text: self.current_time_string(),
			date_text: self.current_date_string(),
			items,
		};
		let layout = compute_win11_taskbar_layout(&cfg);
		for (idx, slot) in layout.app_slots.iter().enumerate() {
			if slot.slot_rect.contains(self.pointer_x, self.pointer_y) {
				if let Some(item) = cfg.items.get_mut(idx) {
					item.hover = true;
				}
			}
		}
		(cfg, entries)
	}

	fn begin_desktop_icon_rename(&mut self, idx: usize) {
		let Some(icon) = self.desktop_icons.get(idx) else {
			return;
		};
		let (_, _, icon_px) = desktop_icon_grid_metrics(self.edition);
		let r = icon.rect;
		let edit_rect = RenameRect::new((r.x - 4).max(2), r.y + icon_px + 6, (r.w + 8).max(80), 20);
		self.rename_editor
			.begin_rename(idx as u64, &icon.label, false, edit_rect);
		self.dirty = true;
	}

	fn apply_rename_outcome(&mut self, outcome: RenameOutcome) {
		match outcome {
			RenameOutcome::Committed {
				target_id,
				new_name,
			} => {
				if let Some((win_id, row)) = self.rename_explorer_target.take() {
					if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
						let base_len = w.explorer_loc.entries().len();
						if row >= base_len {
							let extra_idx = row - base_len;
							let loc = w.explorer_loc;
							let mut seen = 0usize;
							for (l, name) in &mut w.explorer_extra_folders {
								if *l == loc {
									if seen == extra_idx {
										*name = new_name.clone();
										break;
									}
									seen += 1;
								}
							}
						}
						w.invalidate_frame_cache();
					}
				} else if let Some(icon) = self.desktop_icons.get_mut(target_id as usize) {
					icon.label = new_name;
				}
				self.dirty = true;
			}
			RenameOutcome::ClipboardWrite(text) => {
				self.clipboard = text;
				self.dirty = true;
			}
			RenameOutcome::Cancelled => {
				self.rename_explorer_target = None;
				self.dirty = true;
			}
			RenameOutcome::Active | RenameOutcome::InvalidName { .. } => {
				self.dirty = true;
			}
		}
	}

	fn dispatch_control_panel_applet(&mut self, cpl_file: &str, applet_id: &str, title: &str) {
		let cpl = cpl_file.to_ascii_lowercase();
		let id = applet_id.to_ascii_lowercase();
		let ttl = title.to_ascii_lowercase();
		if cpl == "desk.cpl"
			|| cpl == "themes.cpl"
			|| id.contains("display")
			|| id.contains("personaliz")
			|| id.contains("theme")
			|| id.contains("appearance")
		{
			self.launch_app(WasmAppKind::DisplayProperties);
		} else if id.contains("folder")
			|| ttl.contains("folder options")
			|| ttl.contains("file explorer options")
		{
			self.launch_app(WasmAppKind::FolderOptions);
		} else if cpl == "timedate.cpl" || id.contains("date") || id.contains("clock") {
			self.active_flyout = TrayFlyout::Clock;
			self.dirty = true;
		} else if cpl == "mmsys.cpl" || id.contains("sound") || id.contains("audio") {
			self.active_flyout = TrayFlyout::Volume;
			self.dirty = true;
		} else if cpl == "ncpa.cpl"
			|| cpl == "inetcpl.cpl"
			|| cpl == "netcpl.cpl"
			|| id.contains("network")
			|| id.contains("internet")
		{
			self.active_flyout = TrayFlyout::Network;
			self.dirty = true;
		} else if id.contains("help") || ttl.contains("help") {
			self.launch_app(WasmAppKind::HelpAndSupport);
		} else if id.contains("taskmgr") || ttl.contains("task manager") {
			self.launch_app(WasmAppKind::TaskManager);
		} else if id.contains("windowsupdate") || ttl.contains("windows update") {
			self.launch_app(WasmAppKind::WinVer);
		} else {
			self.launch_app(WasmAppKind::SystemInfo);
		}
	}

	fn ensure_explorer_hit_zones(&mut self, pos: usize, cr: Rect) {
		if pos >= self.windows.len() || self.windows[pos].app != WasmAppKind::Explorer {
			return;
		}
		if self.windows[pos].explorer_hit_zones_size != (cr.w, cr.h)
			|| self.windows[pos].explorer_hit_zones.address_bar.is_empty()
		{
			let (_, zones) = render_explorer_for_window(
				&self.windows[pos],
				self.edition,
				cr.w.max(1) as u32,
				cr.h.max(1) as u32,
				None,
				&self.real_icons,
			);
			self.windows[pos].explorer_hit_zones = zones;
			self.windows[pos].explorer_hit_zones_size = (cr.w, cr.h);
		}
	}

	fn explorer_activate_selected(&mut self, win_id: u32) {
		let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
			return;
		};
		let cur_loc = self.windows[pos].explorer_loc;
		let entries = Self::explorer_entries_for(&self.windows[pos]);
		let row = self.windows[pos].selected_row;
		if let Some((name, detail, next_loc)) = entries.get(row) {
			if cur_loc == ExplorerLoc::ControlPanel {
				match name.as_str() {
					"Appearance and Personalization" => {
						self.launch_app(WasmAppKind::DisplayProperties);
						return;
					}
					"System and Security" => {
						self.launch_app(WasmAppKind::SystemInfo);
						return;
					}
					"Network and Internet" => {
						self.set_explorer_loc(pos, ExplorerLoc::NetworkStatus, true);
						return;
					}
					"Hardware and Sound" => {
						self.active_flyout = TrayFlyout::Volume;
						self.dirty = true;
						return;
					}
					"Folder Options" => {
						self.launch_app(WasmAppKind::FolderOptions);
						return;
					}
					"User Accounts" => {
						self.set_explorer_loc(pos, ExplorerLoc::UserProfileDir, true);
						return;
					}
					"Clock, Language, and Region" => {
						self.active_flyout = TrayFlyout::Clock;
						self.dirty = true;
						return;
					}
					_ => {}
				}
			}
			if let Some(loc) = next_loc {
				self.set_explorer_loc(pos, *loc, true);
			} else {
				let lower = name.to_ascii_lowercase();
				if lower.ends_with(".txt") || lower.ends_with(".ini") || lower.ends_with(".log") {
					self.open_notepad_file(name);
				} else if let Some(host_id) = WasmAppKind::host_app_id_for_command(detail)
					.or_else(|| WasmAppKind::host_app_id_for_command(name))
				{
					self.enqueue_host_launch(host_id);
				} else if let Some(app) = WasmAppKind::from_command_name(name)
					.or_else(|| WasmAppKind::from_command_name(detail))
				{
					self.launch_app(app);
				}
			}
		}
	}

	fn rebuild_wallpaper(&mut self) {
		self.cached_desktop_key = 0;
		self.cached_desktop_rgba.clear();
		if self.wallpaper_preset != WallpaperPreset::NoneSolid {
			if let Some((preset, sw, sh, ref rgba)) = self.wallpaper_rgba {
				if preset == self.wallpaper_preset
					&& sw > 0
					&& sh > 0
					&& rgba.len() >= (sw as usize * sh as usize * 4)
				{
					let mut surf = Surface::new(self.width, self.height, Rgba8::new(0, 0, 0, 255));
					let dw = self.width.max(1) as f64;
					let dh = self.height.max(1) as f64;
					let sw_f = sw as f64;
					let sh_f = sh as f64;
					let scale = (dw / sw_f).max(dh / sh_f);
					let vis_w = dw / scale;
					let vis_h = dh / scale;
					let off_x = ((sw_f - vis_w) * 0.5).max(0.0);
					let off_y = ((sh_f - vis_h) * 0.5).max(0.0);
					let max_sx = (sw - 1) as f64;
					let max_sy = (sh - 1) as f64;
					for y in 0..self.height {
						let fy = (off_y + (y as f64 + 0.5) / scale - 0.5).clamp(0.0, max_sy);
						let y0 = fy.floor() as u32;
						let y1 = (y0 + 1).min(sh - 1);
						let wy = fy - y0 as f64;
						let row0 = (y0 * sw) as usize;
						let row1 = (y1 * sw) as usize;
						for x in 0..self.width {
							let fx = (off_x + (x as f64 + 0.5) / scale - 0.5).clamp(0.0, max_sx);
							let x0 = fx.floor() as u32;
							let x1 = (x0 + 1).min(sw - 1);
							let wx = fx - x0 as f64;
							let i00 = (row0 + x0 as usize) * 4;
							let i10 = (row0 + x1 as usize) * 4;
							let i01 = (row1 + x0 as usize) * 4;
							let i11 = (row1 + x1 as usize) * 4;
							let w00 = (1.0 - wx) * (1.0 - wy);
							let w10 = wx * (1.0 - wy);
							let w01 = (1.0 - wx) * wy;
							let w11 = wx * wy;
							let r = (rgba[i00] as f64 * w00
								+ rgba[i10] as f64 * w10
								+ rgba[i01] as f64 * w01
								+ rgba[i11] as f64 * w11
								+ 0.5)
								.clamp(0.0, 255.0) as u8;
							let g = (rgba[i00 + 1] as f64 * w00
								+ rgba[i10 + 1] as f64 * w10
								+ rgba[i01 + 1] as f64 * w01
								+ rgba[i11 + 1] as f64 * w11
								+ 0.5)
								.clamp(0.0, 255.0) as u8;
							let b = (rgba[i00 + 2] as f64 * w00
								+ rgba[i10 + 2] as f64 * w10
								+ rgba[i01 + 2] as f64 * w01
								+ rgba[i11 + 2] as f64 * w11
								+ 0.5)
								.clamp(0.0, 255.0) as u8;
							surf.set_pixel(x as i32, y as i32, Rgba8::new(r, g, b, 0xFF));
						}
					}
					self.wallpaper = surf;
					self.wallpaper_cache = Some(pack_surface_u32(&self.wallpaper));
					self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
					return;
				}
			}
		}
		self.wallpaper = build_wallpaper_with_preset(
			self.edition,
			self.sub_edition,
			self.wallpaper_preset,
			self.width,
			self.height,
		);
		self.wallpaper_cache = Some(pack_surface_u32(&self.wallpaper));
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
	}

	pub fn set_wallpaper_rgba(&mut self, w: u32, h: u32, rgba: Vec<u8>) -> bool {
		if w == 0 || h == 0 || rgba.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4) {
			return false;
		}
		if self.wallpaper_preset == WallpaperPreset::NoneSolid {
			self.wallpaper_preset = WallpaperPreset::EditionDefault;
		}
		let target_preset = self.wallpaper_preset;
		self.wallpaper_rgba = Some((target_preset, w, h, rgba));
		self.rebuild_wallpaper();
		self.dirty = true;
		true
	}

	pub fn set_font_atlas_rgba(
		&mut self,
		atlas_w: u32,
		atlas_h: u32,
		rgba: &[u8],
		widths: &[u8; FONT_ATLAS_CHAR_COUNT],
	) -> bool {
		self.set_font_atlas_variant_rgba(0, atlas_w, atlas_h, rgba, widths)
	}

	/// Uploads a proportional TrueType font atlas variant:
	/// `0 = Regular`, `1 = Bold`, `2 = Small`, `3 = Large`.
	pub fn set_font_atlas_variant_rgba(
		&mut self,
		variant: u32,
		atlas_w: u32,
		atlas_h: u32,
		rgba: &[u8],
		widths: &[u8; FONT_ATLAS_CHAR_COUNT],
	) -> bool {
		if variant > 3 {
			return false;
		}
		let cell_w = atlas_w / FONT_ATLAS_CHAR_COUNT as u32;
		if cell_w == 0 || atlas_h == 0 || cell_w * FONT_ATLAS_CHAR_COUNT as u32 != atlas_w {
			return false;
		}
		let Some(px_count) = (atlas_w as usize).checked_mul(atlas_h as usize) else {
			return false;
		};
		let Some(expected_bytes) = px_count.checked_mul(4) else {
			return false;
		};
		if rgba.len() < expected_bytes {
			return false;
		}
		let mut cov_rgb = Vec::with_capacity(px_count);
		for px in rgba[..expected_bytes].chunks_exact(4) {
			let cov = if px[3] == 0 {
				[0, 0, 0]
			} else if (px[0] == 255 && px[1] == 255 && px[2] == 255 && px[3] < 255)
				|| (px[0] == 0 && px[1] == 0 && px[2] == 0)
			{
				[px[3], px[3], px[3]]
			} else {
				[px[0], px[1], px[2]]
			};
			cov_rgb.push(cov);
		}
		let mut clamped_widths = *widths;
		let max_adv = cell_w.min(255) as u8;
		for adv in &mut clamped_widths {
			*adv = (*adv).clamp(1, max_adv);
		}
		// Scrub disconnected right-edge neighbor glyph bleed (for example 'j' with a negative
		// left side-bearing spilling into the right end of narrow cell 'i' in a shared strip).
		let cw_u = cell_w as usize;
		let ch_u = atlas_h as usize;
		let aw_u = atlas_w as usize;
		for (idx, &adv_u8) in clamped_widths.iter().enumerate() {
			let adv = adv_u8 as usize;
			if adv + 2 >= cw_u {
				continue;
			}
			let x0 = idx * cw_u;
			let mut has_ink_in_adv = false;
			'ink_scan: for row in 0..ch_u {
				let row_base = row * aw_u + x0;
				for col in 0..=adv.min(cw_u - 1) {
					if cov_rgb[row_base + col] != [0, 0, 0] {
						has_ink_in_adv = true;
						break 'ink_scan;
					}
				}
			}
			if !has_ink_in_adv {
				continue;
			}
			let mut gap_col: Option<usize> = None;
			for col in (adv + 1)..cw_u {
				let col_empty = (0..ch_u).all(|row| cov_rgb[row * aw_u + x0 + col] == [0, 0, 0]);
				if col_empty {
					gap_col = Some(col);
					break;
				}
			}
			if let Some(start_clear) = gap_col {
				for row in 0..ch_u {
					let row_base = row * aw_u + x0;
					for col in start_clear..cw_u {
						cov_rgb[row_base + col] = [0, 0, 0];
					}
				}
			}
		}
		let uploaded = Some(Rc::new(UploadedFontAtlas {
			atlas_w,
			cell_w,
			cell_h: atlas_h,
			cov_rgb,
			widths: clamped_widths,
		}));
		match variant {
			0 => self.font_atlas = uploaded,
			1 => self.font_atlas_bold = uploaded,
			2 => self.font_atlas_small = uploaded,
			3 => self.font_atlas_large = uploaded,
			_ => return false,
		}
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
		self.dirty = true;
		true
	}

	pub fn set_mono_font_atlas_rgba(
		&mut self,
		atlas_w: u32,
		atlas_h: u32,
		rgba: &[u8],
		cell_w: u32,
	) -> bool {
		if cell_w == 0 || atlas_h == 0 || cell_w.saturating_mul(FONT_ATLAS_CHAR_COUNT as u32) != atlas_w {
			return false;
		}
		let Some(px_count) = (atlas_w as usize).checked_mul(atlas_h as usize) else {
			return false;
		};
		let Some(expected_bytes) = px_count.checked_mul(4) else {
			return false;
		};
		if rgba.len() < expected_bytes {
			return false;
		}
		let mut cov_rgb = Vec::with_capacity(px_count);
		for px in rgba[..expected_bytes].chunks_exact(4) {
			let cov = if px[3] == 0 {
				[0, 0, 0]
			} else if (px[0] == 255 && px[1] == 255 && px[2] == 255 && px[3] < 255)
				|| (px[0] == 0 && px[1] == 0 && px[2] == 0)
			{
				[px[3], px[3], px[3]]
			} else {
				[px[0], px[1], px[2]]
			};
			cov_rgb.push(cov);
		}
		let adv = 8u8.min(cell_w.min(255) as u8).max(1);
		self.mono_font_atlas = Some(Rc::new(UploadedFontAtlas {
			atlas_w,
			cell_w,
			cell_h: atlas_h,
			cov_rgb,
			widths: [adv; FONT_ATLAS_CHAR_COUNT],
		}));
		self.dirty = true;
		true
	}

	pub fn set_icon_rgba(&mut self, icon_id: u32, w: u32, h: u32, rgba: Vec<u8>) -> bool {
		let Some(expected) = (w as usize)
			.checked_mul(h as usize)
			.and_then(|px| px.checked_mul(4))
		else {
			return false;
		};
		if w == 0 || h == 0 || rgba.len() < expected {
			return false;
		}
		self.real_icons.insert(icon_id, (w, h, rgba[..expected].to_vec()));
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
		self.dirty = true;
		true
	}

	pub fn set_msstyles_part_rgba(
		&mut self,
		part_id: u32,
		w: u32,
		h: u32,
		margins: [u16; 4],
		rgba: Vec<u8>,
	) -> bool {
		let Some(expected) = (w as usize)
			.checked_mul(h as usize)
			.and_then(|px| px.checked_mul(4))
		else {
			return false;
		};
		if w == 0 || h == 0 || rgba.len() < expected {
			return false;
		}
		let sm = SizingMargins::new(
			margins[0] as u32,
			margins[1] as u32,
			margins[2] as u32,
			margins[3] as u32,
		);
		let pixels = rgba[..expected].to_vec();
		if NineSliceBitmap::new(w, h, &pixels, sm).is_none() {
			return false;
		}
		self.msstyles_parts.insert(part_id, (w, h, margins, pixels));
		self.dirty = true;
		true
	}

	fn sync_virtual_files_to_comdlg_vfs(&mut self) {
		let my_docs = "C:\\Documents and Settings\\User\\My Documents";
		self.comdlg_session.vfs.add_dir(my_docs);
		for (name, lines) in &self.virtual_files {
			let full = comdlg32_fs::join_win_path(my_docs, name);
			let size: u64 = lines.iter().map(|l| l.len() as u64 + 2).sum();
			self.comdlg_session
				.vfs
				.add_file(&full, size.max(1), false, false, "2026-12-14 12:00");
		}
	}

	fn open_comdlg_file_dialog(&mut self, win_id: u32, kind: FileDialogKind) -> bool {
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return false;
		};
		let owner_app = win.app;
		let current_file = win.notepad_file_path.clone();
		let ofn = match (owner_app, kind) {
			(WasmAppKind::WordPad, FileDialogKind::Open) => comdlg32_fs::ofn_for_wordpad(
				comdlg32_fs::WORDPAD_ID_FILE_OPEN,
				win_id,
				current_file.as_deref(),
			),
			(WasmAppKind::WordPad, FileDialogKind::Save) => comdlg32_fs::ofn_for_wordpad(
				comdlg32_fs::WORDPAD_ID_FILE_SAVE_AS,
				win_id,
				current_file.as_deref(),
			),
			(WasmAppKind::Paint, FileDialogKind::Open) => comdlg32_fs::ofn_for_mspaint(
				comdlg32_fs::MSPAINT_ID_FILE_OPEN,
				win_id,
				current_file.as_deref(),
			),
			(WasmAppKind::Paint, FileDialogKind::Save) => comdlg32_fs::ofn_for_mspaint(
				comdlg32_fs::MSPAINT_ID_FILE_SAVE_AS,
				win_id,
				current_file.as_deref(),
			),
			(_, FileDialogKind::Open) => comdlg32_fs::ofn_for_notepad(
				comdlg32_fs::NOTEPAD_IDM_OPEN,
				win_id,
				current_file.as_deref(),
			),
			(_, FileDialogKind::Save) => comdlg32_fs::ofn_for_notepad(
				comdlg32_fs::NOTEPAD_IDM_SAVEAS,
				win_id,
				current_file.as_deref(),
			),
		};
		self.sync_virtual_files_to_comdlg_vfs();
		let res = match kind {
			FileDialogKind::Open => self.comdlg_session.begin_open_file_name_w(ofn),
			FileDialogKind::Save => self.comdlg_session.begin_save_file_name_w(ofn),
		};
		let Ok(dialog) = res else {
			return false;
		};
		let cw = dialog.tree.client_size.w.max(420);
		let ch = dialog.tree.client_size.h.max(280);
		let title_h = 26;
		let bw = (cw + 8).min(self.width as i32 - 16).max(320);
		let bh = (ch + title_h + 4).min(self.height as i32 - 36).max(240);
		let bx = ((self.width as i32 - bw) / 2).max(8);
		let by = ((self.height as i32 - bh - taskbar_height_for(self.edition)) / 2).max(8);
		self.active_font_dialog = None;
		self.active_file_dialog = Some(ActiveFileDialog {
			owner_win_id: win_id,
			owner_app,
			dialog,
			bounds: Rect::new(bx, by, bw, bh),
			last_click: None,
		});
		self.context_menu = None;
		self.open_menubar = None;
		self.dirty = true;
		true
	}

	fn open_comdlg_font_dialog(&mut self, win_id: u32) -> bool {
		let Some(win) = self.windows.iter().find(|w| w.id == win_id) else {
			return false;
		};
		let mut cf = ChooseFontW::default();
		cf.hwnd_owner = win_id;
		if win.app == WasmAppKind::WordPad {
			cf.log_font = LogFontW::from_point_tenths(
				"Times New Roman",
				(win.wordpad.current.font_size as i32) * 10,
				96,
			);
		}
		let Ok(dialog) = ChooseFontDialog::new(
			cf,
			0x0003_0000 + win_id * 0x100,
			DialogBaseUnits::TAHOMA_8,
		) else {
			return false;
		};
		let (cw, ch) = dialog.client_dimensions();
		let title_h = 26;
		let bw = (cw as i32 + 8).min(self.width as i32 - 16).max(300);
		let bh = (ch as i32 + title_h + 4).min(self.height as i32 - 36).max(220);
		let bx = ((self.width as i32 - bw) / 2).max(8);
		let by = ((self.height as i32 - bh - taskbar_height_for(self.edition)) / 2).max(8);
		self.active_file_dialog = None;
		self.active_font_dialog = Some(ActiveFontDialog {
			owner_win_id: win_id,
			dialog,
			bounds: Rect::new(bx, by, bw, bh),
		});
		self.context_menu = None;
		self.open_menubar = None;
		self.dirty = true;
		true
	}

	fn finish_file_dialog_if_done(&mut self) {
		let done_outcome = self
			.active_file_dialog
			.as_ref()
			.map(|d| d.dialog.outcome);
		let Some(outcome) = done_outcome else {
			return;
		};
		if outcome == FileDialogOutcome::Running {
			return;
		}
		let Some(active) = self.active_file_dialog.take() else {
			return;
		};
		if outcome == FileDialogOutcome::Accepted {
			let selected_path = active.dialog.ofn.lpstr_file.clone();
			if !selected_path.is_empty() {
				let fname = selected_path
					.rsplit('\\')
					.next()
					.unwrap_or(&selected_path)
					.to_string();
				if let Some(pos) = self.windows.iter().position(|w| w.id == active.owner_win_id) {
					let app_suffix = match active.owner_app {
						WasmAppKind::WordPad => "WordPad",
						WasmAppKind::Paint => "Paint",
						_ => "Notepad",
					};
					match active.dialog.kind {
						FileDialogKind::Open => {
							if matches!(active.owner_app, WasmAppKind::Notepad | WasmAppKind::WordPad) {
								let lines = self.virtual_file_lines(&fname);
								self.notepad_push_undo(pos);
								self.windows[pos].lines = lines;
								self.windows[pos].cursor_row = 0;
								self.windows[pos].cursor_col = 0;
								self.windows[pos].select_all = false;
							}
							self.windows[pos].notepad_file_path = Some(selected_path);
							self.windows[pos].title = format!("{fname} - {app_suffix}");
						}
						FileDialogKind::Save => {
							let saved_lines = self.windows[pos].lines.clone();
							let size: u64 = saved_lines.iter().map(|l| l.len() as u64 + 2).sum();
							self.virtual_files
								.insert(fname.to_ascii_lowercase(), saved_lines);
							self.comdlg_session.vfs.add_file(
								&selected_path,
								size.max(1),
								false,
								false,
								"2026-12-14 12:00",
							);
							self.windows[pos].notepad_file_path = Some(selected_path);
							self.windows[pos].title = format!("{fname} - {app_suffix}");
						}
					}
				}
			}
		}
		self.dirty = true;
	}

	fn finish_font_dialog_if_done(&mut self) {
		let done_outcome = self
			.active_font_dialog
			.as_ref()
			.map(|d| d.dialog.outcome);
		let Some(outcome) = done_outcome else {
			return;
		};
		if outcome == ChooseFontOutcome::Running {
			return;
		}
		let Some(active) = self.active_font_dialog.take() else {
			return;
		};
		if outcome == ChooseFontOutcome::Ok {
			let pt = (active.dialog.cf.i_point_size / 10).clamp(8, 72) as u8;
			let is_bold = active.dialog.cf.log_font.lf_weight >= 700;
			let is_italic = active.dialog.cf.log_font.lf_italic != 0;
			let is_underline = active.dialog.cf.log_font.lf_underline != 0;
			if let Some(w) = self.windows.iter_mut().find(|w| w.id == active.owner_win_id) {
				if w.app == WasmAppKind::WordPad {
					w.wordpad.current.font_size = pt;
					w.wordpad.current.bold = is_bold;
					w.wordpad.current.italic = is_italic;
					w.wordpad.current.underline = is_underline;
					let row = w.cursor_row.min(w.wordpad.line_formats.len().saturating_sub(1));
					if let Some(lf) = w.wordpad.line_formats.get_mut(row) {
						lf.font_size = pt;
						lf.bold = is_bold;
						lf.italic = is_italic;
						lf.underline = is_underline;
					}
				}
			}
		}
		self.dirty = true;
	}

	fn modal_dialog_client_rect(bounds: Rect) -> Rect {
		Rect::new(bounds.x + 4, bounds.y + 26, (bounds.w - 8).max(1), (bounds.h - 30).max(1))
	}

	fn modal_dialog_close_rect(bounds: Rect) -> Rect {
		Rect::new(bounds.x + bounds.w - 24, bounds.y + 5, 18, 16)
	}

	fn handle_modal_dialog_mouse(&mut self, left_pressed: bool) -> bool {
		if let Some(ref mut active) = self.active_file_dialog {
			if left_pressed {
				let close_r = Self::modal_dialog_close_rect(active.bounds);
				if rect_contains(close_r, self.pointer_x, self.pointer_y) {
					active.dialog.dlg_proc(
						comdlg32_fs::WM_COMMAND,
						comdlg32_fs::IDCANCEL as usize,
						0,
						&mut self.comdlg_session.vfs,
					);
					self.finish_file_dialog_if_done();
					return true;
				}
				let cr = Self::modal_dialog_client_rect(active.bounds);
				if rect_contains(cr, self.pointer_x, self.pointer_y) {
					let lx = self.pointer_x - cr.x;
					let ly = self.pointer_y - cr.y;
					let is_dbl = active
						.last_click
						.map(|(px, py, ts)| {
							(px - lx).abs() <= 4
								&& (py - ly).abs() <= 4
								&& (self.elapsed_ms - ts) <= 450.0
						})
						.unwrap_or(false);
					active.last_click = Some((lx, ly, self.elapsed_ms));
					let lparam = ((ly as i16 as u16 as usize) << 16 | (lx as i16 as u16 as usize))
						as isize;
					let msg = if is_dbl {
						comdlg32_fs::WM_LBUTTONDBLCLK
					} else {
						comdlg32_fs::WM_LBUTTONDOWN
					};
					active
						.dialog
						.dlg_proc(msg, 0, lparam, &mut self.comdlg_session.vfs);
					self.finish_file_dialog_if_done();
					self.dirty = true;
					return true;
				}
			}
			return true;
		}
		if let Some(ref mut active) = self.active_font_dialog {
			if left_pressed {
				let close_r = Self::modal_dialog_close_rect(active.bounds);
				if rect_contains(close_r, self.pointer_x, self.pointer_y) {
					active.dialog.handle_message(
						comdlg32_fs::WM_COMMAND,
						comdlg32_fs::IDCANCEL as usize,
						0,
					);
					self.finish_font_dialog_if_done();
					return true;
				}
				let cr = Self::modal_dialog_client_rect(active.bounds);
				if rect_contains(cr, self.pointer_x, self.pointer_y) {
					let lx = self.pointer_x - cr.x;
					let ly = self.pointer_y - cr.y;
					let lparam = ((ly as i16 as u16 as usize) << 16 | (lx as i16 as u16 as usize))
						as isize;
					active
						.dialog
						.handle_message(comdlg32_fs::WM_LBUTTONDOWN, 0, lparam);
					self.finish_font_dialog_if_done();
					self.dirty = true;
					return true;
				}
			}
			return true;
		}
		false
	}

	fn handle_modal_dialog_key(&mut self, code: u32) -> bool {
		if let Some(ref mut active) = self.active_file_dialog {
			match code {
				0x01 => {
					active.dialog.dlg_proc(
						comdlg32_fs::WM_KEYDOWN,
						comdlg32_fs::VK_ESCAPE as usize,
						0,
						&mut self.comdlg_session.vfs,
					);
				}
				0x1C => {
					if active.dialog.pending_prompt.is_some() {
						active
							.dialog
							.answer_prompt(comdlg32_fs::IDYES, &mut self.comdlg_session.vfs);
					} else {
						active.dialog.dlg_proc(
							comdlg32_fs::WM_KEYDOWN,
							comdlg32_fs::VK_RETURN as usize,
							0,
							&mut self.comdlg_session.vfs,
						);
					}
				}
				0x0E => {
					if !active.dialog.file_name_text.is_empty() {
						let mut next = active.dialog.file_name_text.clone();
						next.pop();
						active.dialog.set_file_name_text(next);
					} else {
						active.dialog.dlg_proc(
							comdlg32_fs::WM_KEYDOWN,
							comdlg32_fs::VK_BACK as usize,
							0,
							&mut self.comdlg_session.vfs,
						);
					}
				}
				0x48 => {
					active.dialog.dlg_proc(
						comdlg32_fs::WM_KEYDOWN,
						comdlg32_fs::VK_UP as usize,
						0,
						&mut self.comdlg_session.vfs,
					);
				}
				0x50 => {
					active.dialog.dlg_proc(
						comdlg32_fs::WM_KEYDOWN,
						comdlg32_fs::VK_DOWN as usize,
						0,
						&mut self.comdlg_session.vfs,
					);
				}
				_ => {
					if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
						let mut next = active.dialog.file_name_text.clone();
						next.push(ch);
						active.dialog.set_file_name_text(next);
					}
				}
			}
			self.finish_file_dialog_if_done();
			self.dirty = true;
			return true;
		}
		if let Some(ref mut active) = self.active_font_dialog {
			match code {
				0x01 => {
					active.dialog.handle_message(
						comdlg32_fs::WM_COMMAND,
						comdlg32_fs::IDCANCEL as usize,
						0,
					);
				}
				0x1C => {
					active.dialog.handle_message(
						comdlg32_fs::WM_COMMAND,
						comdlg32_fs::IDOK as usize,
						0,
					);
				}
				_ => {}
			}
			self.finish_font_dialog_if_done();
			self.dirty = true;
			return true;
		}
		false
	}

	fn render_modal_dialog_frame(
		&mut self,
		bounds: Rect,
		title: &str,
		client_rgba: &[u8],
		cw: u32,
		ch: u32,
	) {
		draw_soft_menu_shadow(&mut self.framebuffer, bounds, false, self.height as i32);
		let border_col = Rgba8::new(0x00, 0x3C, 0xA5, 0xFF);
		let title_bg = if self.edition == WindowsEdition::WinXp {
			Rgba8::new(0x00, 0x54, 0xE3, 0xFF)
		} else {
			Rgba8::new(0x0A, 0x24, 0x6A, 0xFF)
		};
		self.framebuffer
			.fill_rect(bounds, Rgba8::new(0xEC, 0xE9, 0xD8, 0xFF));
		draw_rect_outline(&mut self.framebuffer, bounds, border_col);
		let title_r = Rect::new(bounds.x + 2, bounds.y + 2, (bounds.w - 4).max(1), 22);
		self.framebuffer.fill_rect(title_r, title_bg);
		draw_text_bold(
			&mut self.framebuffer,
			title_r.x + 8,
			title_r.y + 5,
			title,
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		);
		let close_r = Self::modal_dialog_close_rect(bounds);
		self.framebuffer
			.fill_rect(close_r, Rgba8::new(0xD8, 0x48, 0x38, 0xFF));
		draw_rect_outline(&mut self.framebuffer, close_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xD0));
		draw_text_bold(
			&mut self.framebuffer,
			close_r.x + 5,
			close_r.y + 2,
			"X",
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		);
		let cr = Self::modal_dialog_client_rect(bounds);
		blit_rgba32_rect(&mut self.framebuffer, cr, client_rgba, cw, ch);
	}

	fn toggle_window_maximize(&mut self, pos: usize) {
		if pos >= self.windows.len() {
			return;
		}
		let win_id = self.windows[pos].id;
		let from_rect = self.effective_bounds(&self.windows[pos]);
		self.windows[pos].maximized = !self.windows[pos].maximized;
		let to_rect = self.target_bounds(&self.windows[pos]);
		self.windows[pos].anim_from = Some((from_rect, to_rect, 0.0));
		self.emit_exe_resize_event(win_id);
		self.dirty = true;
	}

	fn has_active_overlay(&self) -> bool {
		self.open_menubar.is_some()
			|| self.context_menu.is_some()
			|| self.start_open
			|| self.search_open
			|| self.task_view_open
			|| self.active_flyout != TrayFlyout::None
			|| self.profile_menu.open
			|| self.active_file_dialog.is_some()
			|| self.active_font_dialog.is_some()
			|| self.alt_tab_state.is_some()
			|| self.shutdown_dialog_open
			|| self.find_replace_dialog.is_some()
	}

	pub fn cursor_code(&self) -> u32 {
		let x = self.pointer_x;
		let y = self.pointer_y;
		let tb_h = taskbar_height_for(self.edition);
		let tb_y = self.height as i32 - tb_h;
		if tb_h > 0 && y >= tb_y {
			// Real Windows only uses IDC_IBEAM inside the Win10 taskbar search input;
			// Start button, Task View, taskbar buttons, and tray icons all keep IDC_ARROW.
			if self.edition == WindowsEdition::Win10 {
				let (_, search_r, _, _) = self.win10_taskbar_rects(tb_y, tb_h);
				if search_r.w > 0 && rect_contains(search_r, x, y) {
					return 1; // ibeam
				}
			}
			return 0; // arrow
		}
		if self.search_open && self.edition == WindowsEdition::Win11 {
			let layout = self.search_flyout_layout();
			if let Some(ir) = layout.input_rect {
				if rect_contains(ir, x, y) {
					return 1; // ibeam
				}
			}
		}
		if self.open_menubar.is_some()
			|| self.context_menu.is_some()
			|| self.start_open
			|| self.search_open
			|| self.task_view_open
		{
			return 0; // arrow over any open menu, flyout, Start Menu, Search, or Task View
		}
		for win in self.windows.iter().rev() {
			if win.minimized || win.desktop_idx != self.active_desktop {
				continue;
			}
			let b = self.effective_bounds(win);
			if !rect_contains(b, x, y) {
				continue;
			}
			if win.resizable && !win.maximized {
				let edge = 5;
				let near_l = (x - b.x) < edge;
				let near_r = (b.x + b.w - 1 - x) < edge;
				let near_t = (y - b.y) < edge;
				let near_b = (b.y + b.h - 1 - y) < edge;
				if (near_l && near_t) || (near_r && near_b) {
					return 5; // sizenwse
				}
				if (near_r && near_t) || (near_l && near_b) {
					return 6; // sizenesw
				}
				if near_l || near_r {
					return 3; // sizewe
				}
				if near_t || near_b {
					return 4; // sizens
				}
			}
			let m = self.window_chrome_metrics(b, win.maximized);
			// Window caption buttons (Minimize, Maximize, Close) always use IDC_ARROW in Windows.
			if rect_contains(m.min_btn, x, y)
				|| rect_contains(m.max_btn, x, y)
				|| rect_contains(m.close_btn, x, y)
			{
				return 0; // arrow
			}
			if rect_contains(m.client_rect, x, y) {
				let rx = x - m.client_rect.x;
				let ry = y - m.client_rect.y;
				let sb_w = ScrollbarMetrics::for_edition(to_scrollbar_edition(self.edition)).thickness;
				return match win.app {
					WasmAppKind::Notepad => {
						let status_h = if win.notepad_show_status_bar { 22 } else { 0 };
						if ry >= 22 && ry < m.client_rect.h - status_h && rx >= 0 && rx < m.client_rect.w - sb_w {
							1
						} else {
							0
						}
					}
					WasmAppKind::WordPad => {
						let status_h = if win.notepad_show_status_bar { 22 } else { 0 };
						if ry >= 44 && ry < m.client_rect.h - status_h && rx >= 0 && rx < m.client_rect.w - sb_w {
							1
						} else {
							0
						}
					}
					WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
						if rx >= 0 && rx < m.client_rect.w - sb_w && ry >= 0 && ry < m.client_rect.h {
							1
						} else {
							0
						}
					}
					WasmAppKind::HelpAndSupport => {
						if ry >= 50 && ry < 76 && rx >= 16 && rx < m.client_rect.w - 48 {
							1
						} else if ry >= 96 && ry < 96 + 5 * 30 && rx >= 16 && rx < 220.min(m.client_rect.w / 2) {
							2
						} else {
							0
						}
					}
					WasmAppKind::RunDialog => {
						if ry >= 42 && ry <= 68 { 1 } else { 0 }
					}
					WasmAppKind::RegEdit => {
						if win.regedit.as_ref().map(|r| r.input_mode != RegInputMode::None).unwrap_or(false)
							&& ry >= m.client_rect.h - 46
						{
							1
						} else {
							0
						}
					}
					WasmAppKind::ControlPanel => {
						let vp = CpRect::new(0, 0, m.client_rect.w.max(1), m.client_rect.h.max(1));
						if win.control_panel.hit_test(vp, rx, ry).is_some() { 2 } else { 0 }
					}
					WasmAppKind::Explorer => {
						let z = &win.explorer_hit_zones;
						let in_vr = |r: VariantRect| {
							rx >= r.x && ry >= r.y && rx < r.x + r.w && ry < r.y + r.h
						};
						if self.explorer_col_resizing == Some(win.id)
							|| hit_col_divider(z, rx, ry).is_some()
						{
							3 // sizewe column divider
						} else if in_vr(z.address_bar)
							|| z.search_box.map(in_vr).unwrap_or(false)
						{
							1 // address / search text box
						} else if z.back_btn.map(in_vr).unwrap_or(false)
							|| z.forward_btn.map(in_vr).unwrap_or(false)
							|| z.up_btn.map(in_vr).unwrap_or(false)
							|| z.nav_rects.iter().any(|(_, r)| in_vr(*r))
							|| z.command_btns.iter().any(|(_, r)| in_vr(*r))
							|| (self.explorer_single_click
								&& z.item_rects.iter().any(|(_, r)| in_vr(*r)))
						{
							2 // interactive link / toolbar button
						} else {
							0
						}
					}
					// Standard buttons (Calculator, WinVer, Display, Folder Options, Paint, Taskmgr) use IDC_ARROW.
					_ => 0,
				};
			}
			return 0;
		}
		if self.explorer_single_click && self.desktop_icons.iter().any(|ic| rect_contains(ic.rect, x, y)) {
			return 2;
		}
		0
	}

	fn apply_wallpaper_preset(&mut self, preset: WallpaperPreset) {
		self.wallpaper_preset = preset;
		self.win7_colorization = CGlassColorizationParameters::win7_sky_default();
		self.rebuild_wallpaper();
		self.dirty = true;
	}

	fn apply_display_snapshot(&mut self, snap: DisplaySettingsSnapshot) {
		if let Some(wp) = display_personalization::WALLPAPERS.get(snap.wallpaper_index) {
			let preset = match wp.id {
				"none" => WallpaperPreset::NoneSolid,
				"bliss" => WallpaperPreset::Bliss,
				"win7_harmony" => WallpaperPreset::Win7,
				"win81_lines" => WallpaperPreset::Win81,
				"win10_hero" => WallpaperPreset::Win10,
				"win11_bloom" => WallpaperPreset::Win11,
				_ => WallpaperPreset::EditionDefault,
			};
			self.apply_wallpaper_preset(preset);
		}
		if self.edition == WindowsEdition::WinXp {
			if let Some(cs) = display_personalization::COLOR_SCHEMES.get(snap.color_scheme_index) {
				let scheme = if cs.name.contains("Olive") {
					LunaColorScheme::OliveGreen
				} else if cs.name.contains("Silver") {
					LunaColorScheme::Silver
				} else {
					LunaColorScheme::Blue
				};
				self.luna_scheme = scheme;
				self.luna_engine = LunaThemeEngine::new(scheme);
			}
		}
		self.dirty = true;
	}

	fn apply_era_taskmgr_action(&mut self, win_id: u32, pos: usize, action: EraTaskMgrAction) {
		if let Some(tm) = self.windows.get(pos).and_then(|w| w.era_taskmgr.as_ref()) {
			let sel_row = tm.selected_row.unwrap_or(0);
			let nav_collapsed = !tm.nav_expanded;
			let mapped_tab = match tm.active_tab {
				EraTab::Applications => TaskMgrTab::Applications,
				EraTab::Processes => TaskMgrTab::Processes,
				EraTab::Performance => TaskMgrTab::Performance,
				EraTab::Networking => TaskMgrTab::Performance,
				EraTab::Users => TaskMgrTab::Users,
				EraTab::Services => TaskMgrTab::Services,
				EraTab::AppHistory => TaskMgrTab::AppHistory,
				EraTab::Startup => TaskMgrTab::StartupApps,
				EraTab::Details => TaskMgrTab::Details,
			};
			self.windows[pos].selected_row = sel_row;
			self.windows[pos].taskmgr_nav_collapsed = nav_collapsed;
			self.windows[pos].taskmgr_tab = mapped_tab;
		}
		match action {
			EraTaskMgrAction::NewTask => {
				self.launch_app(WasmAppKind::RunDialog);
			}
			EraTaskMgrAction::Cancel => {
				if matches!(
					self.edition,
					WindowsEdition::Win31 | WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe
				) {
					self.windows.retain(|w| w.id != win_id);
					if self.active_win_id == Some(win_id) {
						self.active_win_id = self.windows.last().map(|w| w.id);
					}
				}
			}
			EraTaskMgrAction::SwitchTo(_pid) => {
				self.taskmgr_switch_to_selected(win_id);
			}
			EraTaskMgrAction::EndTask(_pid) | EraTaskMgrAction::EndProcess(_pid) => {
				self.taskmgr_end_selected(win_id);
			}
			EraTaskMgrAction::ToggleEfficiencyMode(pid, on) => {
				let key = format!("pid:{pid}");
				if let Some(win) = self.windows.get_mut(pos) {
					if on {
						if !win.taskmgr_efficiency.iter().any(|k| k == &key) {
							win.taskmgr_efficiency.push(key);
						}
					} else {
						win.taskmgr_efficiency.retain(|k| k != &key);
					}
				}
			}
			EraTaskMgrAction::OpenServices => {
				self.launch("services.msc");
			}
			_ => {}
		}
	}

	fn taskmgr_switch_to_selected(&mut self, tm_win_id: u32) {
		let Some(pos) = self.windows.iter().position(|w| w.id == tm_win_id) else {
			return;
		};
		let tab = self.windows[pos].taskmgr_tab;
		let sel = self.windows[pos].selected_row;
		let target_id = match tab {
			TaskMgrTab::Applications => self.windows.get(sel).map(|w| w.id),
			TaskMgrTab::Processes | TaskMgrTab::Details => {
				let sys_count = 10usize;
				if sel >= sys_count {
					self.windows.get(sel - sys_count).map(|w| w.id)
				} else {
					None
				}
			}
			_ => None,
		};
		if let Some(id) = target_id {
			if let Some(tpos) = self.windows.iter().position(|w| w.id == id) {
				let mut target = self.windows.remove(tpos);
				target.minimized = false;
				self.windows.push(target);
				self.active_win_id = Some(id);
				self.dirty = true;
			}
		}
	}

	fn taskmgr_end_selected(&mut self, tm_win_id: u32) {
		let Some(pos) = self.windows.iter().position(|w| w.id == tm_win_id) else {
			return;
		};
		let tab = self.windows[pos].taskmgr_tab;
		let sel = self.windows[pos].selected_row;
		let target_id = match tab {
			TaskMgrTab::Applications => self.windows.get(sel).map(|w| w.id),
			TaskMgrTab::Processes | TaskMgrTab::Details => {
				let sys_count = 10usize;
				if sel >= sys_count {
					self.windows.get(sel - sys_count).map(|w| w.id)
				} else {
					None
				}
			}
			_ => None,
		};
		if let Some(kill_id) = target_id {
			self.windows.retain(|w| w.id != kill_id);
			self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
			self.dirty = true;
		}
	}

	pub fn handle_mouse(&mut self, x: i32, y: i32, buttons: u32) -> bool {
		let prev_x = self.pointer_x;
		let prev_y = self.pointer_y;
		let prev_buttons = self.buttons;
		let next_buttons = (buttons & 7) as u8;
		self.pointer_x = x.clamp(0, self.width as i32 - 1);
		self.pointer_y = y.clamp(0, self.height as i32 - 1);
		self.buttons = next_buttons;
		self.update_tooltip_hover();

		if (self.pointer_x != prev_x || self.pointer_y != prev_y)
			&& (self.pointer_in_interactive_chrome(prev_x, prev_y)
				|| self.pointer_in_interactive_chrome(self.pointer_x, self.pointer_y))
		{
			self.dirty = true;
		}

		if self.pointer_x != prev_x || self.pointer_y != prev_y {
			if !self.has_active_overlay()
				&& self.dragging.is_none()
				&& self.resizing.is_none()
				&& self.dragging_icon.is_none()
			{
				let hit_client = self.windows.iter().rev().find_map(|w| {
					if w.minimized {
						return None;
					}
					let bounds = self.effective_bounds(w);
					if !rect_contains(bounds, self.pointer_x, self.pointer_y) {
						return None;
					}
					let cr = self.window_chrome_metrics(bounds, w.maximized).client_rect;
					if rect_contains(cr, self.pointer_x, self.pointer_y) {
						Some((w.id, self.pointer_x - cr.x, self.pointer_y - cr.y))
					} else {
						None
					}
				});
				if let Some((hit_win_id, rx, ry)) = hit_client {
					self.emit_exe_pointer_event(hit_win_id, "move", rx, ry, next_buttons);
				}
			}
			let tb_h_now = taskbar_height_for(self.edition);
			let tb_y_now = self.height as i32 - tb_h_now;
			let over_overlay = self.has_active_overlay()
				|| (tb_h_now > 0 && self.pointer_y >= tb_y_now)
				|| self
					.windows
					.iter()
					.any(|w| !w.minimized && rect_contains(self.effective_bounds(w), self.pointer_x, self.pointer_y));
			let next_hover = if over_overlay {
				None
			} else {
				self.desktop_icons
					.iter()
					.position(|ic| rect_contains(ic.rect, self.pointer_x, self.pointer_y))
			};
			if next_hover != self.hovered_desktop_icon {
				self.hovered_desktop_icon = next_hover;
				self.dirty = true;
			}
			if self.start_open {
				match self.edition {
					WindowsEdition::Win8 | WindowsEdition::Win81 => {
						let hit = self.win81_start.hit_test(self.pointer_x, self.pointer_y);
						if hit != self.win81_start.hovered_hit {
							self.win81_start.hovered_hit = hit;
							self.dirty = true;
						}
					}
					WindowsEdition::Win10 => {
						let layout = compute_win10_start_layout(
							&self.win10_start,
							self.width as i32,
							self.height as i32,
							tb_h_now,
						);
						let hit = hit_test_win10_start(&layout, self.pointer_x, self.pointer_y);
						if hit != self.win10_start.hovered_hit {
							self.win10_start.hovered_hit = hit;
							self.dirty = true;
						}
					}
					WindowsEdition::Win11 => {
						let layout = compute_win11_start_layout(
							&self.win11_start,
							self.width as i32,
							self.height as i32,
							Win11TaskbarAlignment::Center,
						);
						let hit = hit_test_win11_start(&layout, self.pointer_x, self.pointer_y);
						if hit != self.win11_start.hovered_hit {
							self.win11_start.hovered_hit = hit;
							self.dirty = true;
						}
					}
					WindowsEdition::WinVista | WindowsEdition::Win7 => {
						let mr = self.start_menu_rect(tb_y_now);
						let ap_rect = self.start_all_programs_rect(mr);
						let ap_sel_idx = if self.start_all_programs {
							StartCategory::ALL.len()
						} else {
							START_MENU_ITEMS.len()
						};
						let mut next_left: Option<usize> = None;
						let mut next_right: Option<usize> = None;
						let right_x0 = mr.x + WIN7_START_RIGHT_X_OFF - 6;
						let in_right_pane = rect_contains(mr, self.pointer_x, self.pointer_y)
							&& self.pointer_x >= right_x0
							&& self.pointer_x < mr.x + mr.w - 4;
						if rect_contains(ap_rect, self.pointer_x, self.pointer_y) {
							next_left = Some(ap_sel_idx);
						} else if rect_contains(mr, self.pointer_x, self.pointer_y) {
							let left_x0 = mr.x + 8;
							let left_x1 = left_x0 + WIN7_START_LEFT_W;
							if self.pointer_x >= left_x0 && self.pointer_x < left_x1 && self.pointer_y < ap_rect.y {
								if self.start_all_programs {
									let rel_y = self.pointer_y - (mr.y + 36);
									if rel_y >= 0 {
										let idx = (rel_y / 28) as usize;
										if idx < StartCategory::ALL.len() {
											next_left = Some(idx);
										}
									}
								} else {
									let rel_y = self.pointer_y - (mr.y + WIN7_START_MFU_TOP_OFF);
									if rel_y >= 0 {
										let idx = (rel_y / WIN7_START_MFU_ROW_H) as usize;
										if idx < START_MENU_ITEMS.len() {
											next_left = Some(idx);
										}
									}
								}
							} else if in_right_pane {
								let rel_y = self.pointer_y - (mr.y + WIN7_START_RIGHT_TOP_OFF);
								if rel_y >= 0 {
									let idx = (rel_y / WIN7_START_RIGHT_ROW_H) as usize;
									if idx < WIN7_START_PLACES.len() {
										next_right = Some(idx);
									}
								}
							}
						}
						let next_preview = if next_right == Some(0) {
							None
						} else if let Some(idx) = next_right {
							WIN7_START_PLACES.get(idx).map(|(_, icon_id, _)| *icon_id)
						} else if in_right_pane {
							self.win7_start_preview_icon
						} else {
							None
						};
						if next_left != self.start_hover_left
							|| next_right != self.start_hover_right
							|| next_preview != self.win7_start_preview_icon
						{
							self.start_hover_left = next_left;
							self.start_hover_right = next_right;
							self.win7_start_preview_icon = next_preview;
							self.dirty = true;
						}
					}
					_ => {}
				}
				if self.profile_menu.open {
					let pm_layout = self.current_profile_menu_layout(tb_y_now, tb_h_now);
					let hit = profile_menu::hit_test(&pm_layout, self.pointer_x, self.pointer_y);
					let prev_row = self.profile_menu.hovered_index;
					let prev_av = self.profile_menu.avatar_hovered;
					self.profile_menu.apply_hover(hit);
					if self.profile_menu.hovered_index != prev_row
						|| self.profile_menu.avatar_hovered != prev_av
					{
						self.dirty = true;
					}
				}
			}
			if self.active_flyout == TrayFlyout::Volume && (next_buttons & 1) != 0 && tb_h_now > 0 {
				let fr = self.tray_flyout_rect(tb_y_now, tb_h_now);
				let rx = self.pointer_x - fr.x;
				let ry = self.pointer_y - fr.y;
				let _ = self
					.volume_flyout
					.handle_drag(rx, ry, fr.w.max(1) as u32, fr.h.max(1) as u32);
				self.volume_level = self.volume_flyout.master_volume;
				self.volume_muted = self.volume_flyout.muted;
				self.network_flyout.volume = self.volume_level;
				self.dirty = true;
			}
		}

		let left_down = (next_buttons & 1) != 0;
		let left_pressed = left_down && (prev_buttons & 1) == 0;
		let left_released = !left_down && (prev_buttons & 1) != 0;
		let right_down = (next_buttons & 2) != 0;
		let right_pressed = right_down && (prev_buttons & 2) == 0;

		if self.active_file_dialog.is_some() || self.active_font_dialog.is_some() {
			self.handle_modal_dialog_mouse(left_pressed);
			return self.dirty;
		}

		if left_released {
			self.volume_flyout.end_drag();
			if let Some((cap_win_id, kind)) = self.captured_caption_btn.take() {
				if let Some(pos) = self.windows.iter().position(|w| w.id == cap_win_id && !w.minimized) {
					let bounds = self.effective_bounds(&self.windows[pos]);
					let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
					let btn_rect = match kind {
						CaptionBtnKind::Minimize => metrics.min_btn,
						CaptionBtnKind::Maximize => metrics.max_btn,
						CaptionBtnKind::Close => metrics.close_btn,
					};
					if rect_contains(btn_rect, self.pointer_x, self.pointer_y) {
						match kind {
							CaptionBtnKind::Close => {
								self.close_window_at(pos);
								self.active_win_id = self
									.windows
									.iter()
									.rev()
									.find(|w| !w.minimized)
									.map(|w| w.id);
							}
							CaptionBtnKind::Minimize => {
								self.windows[pos].minimized = true;
								self.active_win_id = self
									.windows
									.iter()
									.rev()
									.find(|w| !w.minimized)
									.map(|w| w.id);
							}
							CaptionBtnKind::Maximize => {
								self.toggle_window_maximize(pos);
								self.active_win_id = Some(cap_win_id);
							}
						}
					}
				}
				self.dirty = true;
				return true;
			}
			if let Some(win_id) = self.explorer_col_resizing.take() {
				if let Some(pos) = self.windows.iter().position(|w| w.id == win_id) {
					self.windows[pos].explorer_nav.end_col_resize();
					self.windows[pos].invalidate_frame_cache();
				}
				self.dirty = true;
			}
			if let Some(drag) = self.dragging_icon.take() {
				if drag.active && drag.idx < self.desktop_icons.len() {
					let (cell_w, cell_h, _) = desktop_icon_grid_metrics(self.edition);
					let left_margin = desktop_icon_left_margin(self.edition);
					let tb_h = taskbar_height_for(self.edition);
					let max_rows = ((self.height as i32 - tb_h - 16) / cell_h).max(1);
					let max_cols = ((self.width as i32 - left_margin) / cell_w).max(1);
					let drop_x = self.pointer_x - drag.offset_x;
					let drop_y = self.pointer_y - drag.offset_y;
					let pref_col = ((drop_x - left_margin + cell_w / 2) / cell_w).clamp(0, max_cols - 1);
					let pref_row = ((drop_y - 8 + cell_h / 2) / cell_h).clamp(0, max_rows - 1);
					let mut best_slot = (pref_col, pref_row);
					let mut best_dist = i64::MAX;
					for col in 0..max_cols {
						for row in 0..max_rows {
							let slot_x = left_margin + col * cell_w;
							let slot_y = 8 + row * cell_h;
							let occupied = self.desktop_icons.iter().enumerate().any(|(j, ic)| {
								j != drag.idx
									&& (ic.rect.x - slot_x).abs() < cell_w / 2
									&& (ic.rect.y - slot_y).abs() < cell_h / 2
							});
							if !occupied {
								let dc = (col - pref_col) as i64;
								let dr = (row - pref_row) as i64;
								let d = dc * dc + dr * dr;
								if d < best_dist {
									best_dist = d;
									best_slot = (col, row);
								}
							}
						}
					}
					let (best_col, best_row) = best_slot;
					self.desktop_icons[drag.idx].rect = Rect::new(
						left_margin + best_col * cell_w,
						8 + best_row * cell_h,
						cell_w - 2,
						cell_h - 2,
					);
					self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
					// Finishing an icon drag must never arm or trigger a double-click launch.
					self.last_icon_click = None;
				} else if !drag.active && self.explorer_single_click && drag.idx < self.desktop_icons.len() {
					let app = self.desktop_icons[drag.idx].app;
					let host_id = self.desktop_icons[drag.idx].host_app_id;
					if let Some(hid) = host_id {
						self.enqueue_host_launch(hid);
					} else {
						self.launch_app(app);
					}
					self.last_icon_click = None;
				}
				self.dirty = true;
			}
			if let Some(win_id) = self.painting_win.take() {
				self.paint_finish_at_pointer(win_id);
				self.dirty = true;
			}
			if let Some(win_id) = self.cmd_selecting_win.take() {
				if let Some(w) = self.windows.iter_mut().find(|w| w.id == win_id) {
					if let Some((s, e)) = w.cmd_sel {
						if s == e {
							w.cmd_sel = None;
						}
					}
				}
				self.dirty = true;
			}
			if self.dragging.is_some() {
				self.dragging = None;
				self.dirty = true;
			}
			if self.resizing.is_some() {
				self.resizing = None;
				self.dirty = true;
			}
			if self.maximized_drag_pending.is_some() {
				self.maximized_drag_pending = None;
			}
			if !self.has_active_overlay() {
				let hit_client = self.windows.iter().rev().find_map(|w| {
					if w.minimized {
						return None;
					}
					let bounds = self.effective_bounds(w);
					if !rect_contains(bounds, self.pointer_x, self.pointer_y) {
						return None;
					}
					let cr = self.window_chrome_metrics(bounds, w.maximized).client_rect;
					if rect_contains(cr, self.pointer_x, self.pointer_y) {
						Some((w.id, self.pointer_x - cr.x, self.pointer_y - cr.y))
					} else {
						None
					}
				});
				if let Some((hit_win_id, rx, ry)) = hit_client {
					self.emit_exe_pointer_event(hit_win_id, "up", rx, ry, next_buttons);
				}
			}
		}

		// Authentic Windows menu bar hover-switch tracking and context menu submenu hover tracking.
		if !left_pressed && !right_pressed {
			if let Some(cm) = self.context_menu.as_mut() {
				let tb_h = taskbar_height_for(self.edition);
				let usable_h = (self.height as i32 - tb_h).max(1);
				let sub_rect = cm.submenu_rect(self.width as i32, usable_h);
				if let Some(sr) = sub_rect {
					if rect_contains(sr, self.pointer_x, self.pointer_y) {
						if let Some(sub_idx) = cm.open_submenu {
							let sub_len = cm.items.get(sub_idx).map(|i| i.submenu.len()).unwrap_or(0);
							let row = ((self.pointer_y - sr.y - 4).max(0) / ContextMenuState::ITEM_H) as usize;
							let next_sub = if row < sub_len { Some(row) } else { None };
							if cm.sub_selected_item != next_sub {
								cm.sub_selected_item = next_sub;
								self.dirty = true;
							}
						}
					}
				}
				let mr = cm.rect();
				if rect_contains(mr, self.pointer_x, self.pointer_y) {
					let row = ((self.pointer_y - mr.y - 4).max(0) / ContextMenuState::ITEM_H) as usize;
					if row < cm.items.len() {
						if cm.selected_item != Some(row) {
							cm.selected_item = Some(row);
							self.dirty = true;
						}
						if !cm.items[row].submenu.is_empty() && cm.items[row].enabled {
							if cm.open_submenu != Some(row) {
								cm.open_submenu = Some(row);
								cm.sub_selected_item = None;
								self.dirty = true;
							}
						} else if cm.open_submenu.is_some() {
							cm.open_submenu = None;
							cm.sub_selected_item = None;
							self.dirty = true;
						}
					}
				}
			}
			if let Some(mb) = self.open_menubar {
				if let Some(win) = self.windows.iter().find(|w| w.id == mb.win_id && !w.minimized) {
					let bounds = self.effective_bounds(win);
					let metrics = self.window_chrome_metrics(bounds, win.maximized);
					let cr = metrics.client_rect;
					let bar_h = window_menubar_height(win.app, self.edition);
					if bar_h > 0
						&& self.pointer_x >= cr.x
						&& self.pointer_x < cr.x + cr.w
						&& self.pointer_y >= cr.y
						&& self.pointer_y < cr.y + bar_h
					{
						let rx = self.pointer_x - cr.x;
						let headers = window_menubar_headers(win.app, self.edition);
						if let Some(new_idx) = headers
							.iter()
							.position(|(_, hx, hw)| rx >= *hx && rx < *hx + *hw)
						{
							if new_idx != mb.menu_idx {
								self.open_menubar = Some(MenuBarOpenState {
									win_id: mb.win_id,
									menu_idx: new_idx,
									selected_item: None,
								});
								self.dirty = true;
							}
						}
					} else if let Some(drop_r) = self.menubar_dropdown_rect(win, cr, mb.menu_idx) {
						if rect_contains(drop_r, self.pointer_x, self.pointer_y) {
							let items = window_menubar_items(win, mb.menu_idx, self.edition);
							let row = ((self.pointer_y - drop_r.y - 4).max(0) / ContextMenuState::ITEM_H) as usize;
							let next_sel = if row < items.len() { Some(row) } else { None };
							if next_sel != mb.selected_item {
								self.open_menubar = Some(MenuBarOpenState {
									win_id: mb.win_id,
									menu_idx: mb.menu_idx,
									selected_item: next_sel,
								});
								self.dirty = true;
							}
						}
					}
				}
			}
		}

		if right_pressed {
			let tb_h = taskbar_height_for(self.edition);
			let tb_y = self.height as i32 - tb_h;
			let usable_h = (self.height as i32 - tb_h).max(1);
			let ed_id = self.edition_id();
			let px = self.pointer_x;
			let py = self.pointer_y;

			if tb_h > 0 && py >= tb_y {
				let start_hit = if self.edition == WindowsEdition::Win11 {
					let (cfg, _) = self.build_win11_taskbar_config();
					let layout = compute_win11_taskbar_layout(&cfg);
					hit_test_win11_taskbar(&layout, px, py) == Win11TaskbarHit::StartButton
				} else {
					let sr = self.start_button_rect(tb_y, tb_h);
					rect_contains(sr, px, py)
				};
				let tray = self.tray_metrics(tb_y, tb_h);
				let tray_hit = !start_hit
					&& (rect_contains(tray.clock, px, py)
						|| rect_contains(tray.volume, px, py)
						|| rect_contains(tray.network, px, py)
						|| rect_contains(tray.well, px, py));
				let target = if start_hit {
					ContextMenuTarget::StartButton
				} else {
					ContextMenuTarget::TaskbarEmpty
				};
				if build_context_menu_for_target(ed_id, &target, px, py, self.width as i32, usable_h).is_none() {
					self.context_menu = None;
					self.dirty = true;
					return true;
				}
				let tb_props_label = match self.edition {
					WindowsEdition::Win10 | WindowsEdition::Win11 => "Taskbar settings",
					_ => "Properties",
				};
				let items = if start_hit {
					vec![
						ContextMenuItem::item("&Open", ContextAction::StartOpen),
						ContextMenuItem::item("&Explore", ContextAction::StartExplore),
						ContextMenuItem::item("&Search...", ContextAction::StartSearch),
						ContextMenuItem::item("&Run...", ContextAction::StartRun).sep(),
						ContextMenuItem::item("Task Manager", ContextAction::TaskbarTaskMgr).sep(),
						ContextMenuItem::item("Sh&ut Down...", ContextAction::StartShutDown).sep(),
						ContextMenuItem::item("&Desktop", ContextAction::TaskbarShowDesktop).sep(),
					]
				} else if tray_hit {
					vec![
						ContextMenuItem::item("Adjust &date/time", ContextAction::TrayAdjustDateTime),
						ContextMenuItem::item("Open &Volume Mixer", ContextAction::TrayVolumeMixer),
						ContextMenuItem::item("Open &Network Settings", ContextAction::TrayNetworkSettings),
						ContextMenuItem::item("Task Manager", ContextAction::TaskbarTaskMgr).sep(),
						ContextMenuItem::item("&Lock the taskbar", ContextAction::TaskbarLockToggle)
							.with_checked(self.taskbar_locked)
							.sep(),
						ContextMenuItem::item(tb_props_label, ContextAction::TaskbarProperties),
					]
				} else {
					vec![
						ContextMenuItem::item("&Cascade windows", ContextAction::TaskbarCascade),
						ContextMenuItem::item("Tile windows &horizontally", ContextAction::TaskbarTileHorizontal),
						ContextMenuItem::item("Tile windows &vertically", ContextAction::TaskbarTileVertical),
						ContextMenuItem::item("&Show the desktop", ContextAction::TaskbarShowDesktop).sep(),
						ContextMenuItem::item("&Minimize all windows", ContextAction::TaskbarMinimizeAll),
						ContextMenuItem::item("Task Manager", ContextAction::TaskbarTaskMgr).sep(),
						ContextMenuItem::item("&Lock the taskbar", ContextAction::TaskbarLockToggle)
							.with_checked(self.taskbar_locked)
							.sep(),
						ContextMenuItem::item(tb_props_label, ContextAction::TaskbarProperties),
					]
				};
				self.open_context_menu(px, py, None, items);
				return true;
			}

			let mut hit_idx: Option<usize> = None;
			for i in (0..self.windows.len()).rev() {
				if self.windows[i].minimized || self.windows[i].desktop_idx != self.active_desktop {
					continue;
				}
				let bounds = self.effective_bounds(&self.windows[i]);
				if rect_contains(bounds, px, py) {
					hit_idx = Some(i);
					break;
				}
			}

			if let Some(idx) = hit_idx {
				let win = self.windows.remove(idx);
				let win_id = win.id;
				let app = win.app;
				let maximized = win.maximized;
				let bounds = self.effective_bounds(&win);
				let metrics = self.window_chrome_metrics(bounds, maximized);
				let cr = metrics.client_rect;
				self.windows.push(win);
				self.active_win_id = Some(win_id);

				// 1. Window titlebar -> authentic system window menu.
				if py >= bounds.y && py < cr.y {
					let target = ContextMenuTarget::WindowTitleBar {
						can_restore: maximized,
						can_maximize: !maximized,
					};
					if build_context_menu_for_target(ed_id, &target, px, py, self.width as i32, usable_h).is_none() {
						self.context_menu = None;
						self.dirty = true;
						return true;
					}
					self.open_system_menu(win_id, px, py);
					return true;
				}

				if !rect_contains(cr, px, py) {
					// Window border/non-interactive chrome: never open a bogus menu.
					self.context_menu = None;
					self.dirty = true;
					return true;
				}

				if matches!(app, WasmAppKind::CmdPrompt | WasmAppKind::PowerShell) {
					let selected_opt = self
						.windows
						.last()
						.and_then(|w| cmd_selected_text(w, cr));
					if let Some(sel_text) = selected_opt {
						self.clipboard = sel_text;
						if let Some(w) = self.windows.last_mut() {
							w.cmd_sel = None;
						}
						self.dirty = true;
						return true;
					} else if !self.clipboard.is_empty() {
						let clip = self.clipboard.replace(['\r', '\n'], " ");
						if let Some(w) = self.windows.last_mut() {
							let cidx = w.cmd_cursor.min(w.input_buf.len());
							w.input_buf.insert_str(cidx, &clip);
							w.cmd_cursor = cidx + clip.len();
							w.cmd_auto_scroll = true;
						}
						self.dirty = true;
						return true;
					}
				}

				let target = match app {
					WasmAppKind::Explorer => {
						let rx = px - cr.x;
						let ry = py - cr.y;
						let hit_item = self.windows.last().and_then(|w| {
							let zones = &w.explorer_hit_zones;
							zones.item_rects.iter().find_map(|&(row, r)| {
								if rx >= r.x && ry >= r.y && rx < r.x + r.w && ry < r.y + r.h {
									let items = explorer_items_for_window(w, self.edition);
									items.get(row).map(|it| (it.name.clone(), it.is_dir))
								} else {
									None
								}
							})
						});
						if let Some((name, is_dir)) = hit_item {
							ContextMenuTarget::ExplorerItem { name, is_dir }
						} else {
							ContextMenuTarget::ExplorerBackground
						}
					}
					WasmAppKind::Notepad | WasmAppKind::WordPad => {
						let (has_sel, can_undo) = self
							.windows
							.last()
							.map(|w| (w.select_all, !w.undo_stack.is_empty()))
							.unwrap_or((false, false));
						ContextMenuTarget::EditControl {
							has_selection: has_sel,
							can_undo,
							has_clipboard: !self.clipboard.is_empty(),
						}
					}
					WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => ContextMenuTarget::EditControl {
						has_selection: false,
						can_undo: false,
						has_clipboard: !self.clipboard.is_empty(),
					},
					WasmAppKind::TaskManager => {
						let ry = py - cr.y;
						let btn_y0 = cr.h - 50;
						let total_proc_rows = 10 + self.windows.len();
						let hit_proc_row = self
							.windows
							.last()
							.filter(|w| w.taskmgr_tab == TaskMgrTab::Processes)
							.and_then(|_| {
								if ry >= 72 && ry < btn_y0 {
									let row = ((ry - 72) / 20) as usize;
									if row < total_proc_rows { Some(row) } else { None }
								} else {
									None
								}
							});
						if let Some(row) = hit_proc_row {
							if let Some(w) = self.windows.last_mut() {
								w.selected_row = row;
							}
							ContextMenuTarget::ExplorerItem {
								name: "process".to_string(),
								is_dir: false,
							}
						} else {
							ContextMenuTarget::ExplorerBackground
						}
					}
					WasmAppKind::RegEdit => ContextMenuTarget::ExplorerBackground,
					// Non-interactive chrome / blank dialog areas: suppress spurious context menus.
					_ => ContextMenuTarget::None,
				};

				if build_context_menu_for_target(ed_id, &target, px, py, self.width as i32, usable_h).is_none() {
					self.context_menu = None;
					self.dirty = true;
					return true;
				}

				let items = match app {
					WasmAppKind::Explorer => {
						let can_paste = self.explorer_clipboard.is_some();
						if matches!(target, ContextMenuTarget::ExplorerItem { .. }) {
							vec![
								ContextMenuItem::item("Open", ContextAction::ExplorerOpen),
								ContextMenuItem::item("Cut", ContextAction::ExplorerCut).sep(),
								ContextMenuItem::item("Copy", ContextAction::ExplorerCopy),
								ContextMenuItem::item("Paste", ContextAction::ExplorerPaste).with_enabled(can_paste),
								ContextMenuItem::item("Delete", ContextAction::ExplorerDelete).sep(),
								ContextMenuItem::item("Rename", ContextAction::ExplorerRename),
								ContextMenuItem::item("Properties", ContextAction::ExplorerProperties).sep(),
							]
						} else {
							vec![
								ContextMenuItem::item("Open", ContextAction::ExplorerOpen),
								ContextMenuItem::item("Cut", ContextAction::ExplorerCut).sep(),
								ContextMenuItem::item("Copy", ContextAction::ExplorerCopy),
								ContextMenuItem::item("Paste", ContextAction::ExplorerPaste).with_enabled(can_paste),
								ContextMenuItem::item("New Folder", ContextAction::ExplorerNewFolder).sep(),
								ContextMenuItem::item("Delete", ContextAction::ExplorerDelete),
								ContextMenuItem::item("Rename", ContextAction::ExplorerRename),
								ContextMenuItem::item("Refresh", ContextAction::ExplorerRefresh).sep(),
								ContextMenuItem::item("Properties", ContextAction::ExplorerProperties),
							]
						}
					}
					WasmAppKind::Notepad | WasmAppKind::WordPad => {
						let (can_undo, has_text) = self
							.windows
							.last()
							.map(|w| {
								let undo = !w.undo_stack.is_empty()
									|| (w.app == WasmAppKind::WordPad && !w.wordpad.undo_stack.is_empty());
								let text = w.select_all || w.lines.iter().any(|l| !l.is_empty());
								(undo, text)
							})
							.unwrap_or((false, false));
						let has_clip = !self.clipboard.is_empty();
						vec![
							ContextMenuItem::item("&Undo\tCtrl+Z", ContextAction::EditUndo).with_enabled(can_undo),
							ContextMenuItem::item("Cu&t\tCtrl+X", ContextAction::EditCut).sep().with_enabled(has_text),
							ContextMenuItem::item("&Copy\tCtrl+C", ContextAction::EditCopy).with_enabled(has_text),
							ContextMenuItem::item("&Paste\tCtrl+V", ContextAction::EditPaste).with_enabled(has_clip),
							ContextMenuItem::item("&Delete\tDel", ContextAction::EditDelete).with_enabled(has_text),
							ContextMenuItem::item("Select &All\tCtrl+A", ContextAction::EditSelectAll).sep().with_enabled(has_text),
						]
					}
					WasmAppKind::TaskManager => {
						if matches!(target, ContextMenuTarget::ExplorerItem { .. }) {
							vec![
								ContextMenuItem::item("End Process", ContextAction::TaskMgrEndProcess),
								ContextMenuItem::item("End Process Tree", ContextAction::TaskMgrEndProcessTree),
								ContextMenuItem::item("Set Priority", ContextAction::TaskMgrSetPriority).sep(),
								ContextMenuItem::item("Go to Service(s)", ContextAction::TaskMgrGoToServices),
								ContextMenuItem::item("Properties", ContextAction::TaskMgrProperties).sep(),
							]
						} else {
							vec![
								ContextMenuItem::item("New Task (Run...)", ContextAction::TaskMgrNewTask),
								ContextMenuItem::item("Refresh Now", ContextAction::TaskMgrRefresh),
								ContextMenuItem::item("Always On Top", ContextAction::TaskMgrAlwaysOnTop),
							]
						}
					}
					WasmAppKind::RegEdit => vec![
						ContextMenuItem::item("New Key", ContextAction::RegNewKey),
						ContextMenuItem::item("New String Value", ContextAction::RegNewStringValue),
						ContextMenuItem::item("New DWORD Value", ContextAction::RegNewDwordValue),
						ContextMenuItem::item("Modify...", ContextAction::RegModifyValue).sep(),
						ContextMenuItem::item("Rename", ContextAction::RegRename),
						ContextMenuItem::item("Delete", ContextAction::RegDelete),
						ContextMenuItem::item("Find...\tCtrl+F", ContextAction::RegFind).sep(),
					],
					WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => vec![
						ContextMenuItem::item("&Paste", ContextAction::CmdPaste).with_enabled(!self.clipboard.is_empty()),
						ContextMenuItem::item("Clear Screen", ContextAction::CmdClear),
						ContextMenuItem::item("&Close\tAlt+F4", ContextAction::WindowClose).sep(),
					],
					_ => {
						self.context_menu = None;
						self.dirty = true;
						return true;
					}
				};
				self.open_context_menu(px, py, Some(win_id), items);
				return true;
			}

			let prop_label = match self.edition {
				WindowsEdition::WinVista
				| WindowsEdition::Win7
				| WindowsEdition::Win8
				| WindowsEdition::Win81
				| WindowsEdition::Win10
				| WindowsEdition::Win11 => "Personalize",
				_ => "Properties",
			};
			if let Some(icon_idx) = self
				.desktop_icons
				.iter()
				.position(|ic| rect_contains(ic.rect, px, py))
			{
				for (i, icon) in self.desktop_icons.iter_mut().enumerate() {
					icon.selected = i == icon_idx;
				}
				let icon = &self.desktop_icons[icon_idx];
				let target = ContextMenuTarget::DesktopIcon {
					label: icon.label.clone(),
					is_system: matches!(icon.app, WasmAppKind::Explorer) && icon.host_app_id.is_none(),
				};
				if build_context_menu_for_target(ed_id, &target, px, py, self.width as i32, usable_h).is_none() {
					self.context_menu = None;
					self.dirty = true;
					return true;
				}
				let items = vec![
					ContextMenuItem::item("Open", ContextAction::DesktopIconOpen(icon_idx)),
					ContextMenuItem::item("Rename", ContextAction::DesktopIconRename(icon_idx)).sep(),
					ContextMenuItem::item(prop_label, ContextAction::DesktopProperties).sep(),
				];
				self.open_context_menu(px, py, None, items);
				return true;
			}
			let target = ContextMenuTarget::DesktopEmpty;
			if build_context_menu_for_target(ed_id, &target, px, py, self.width as i32, usable_h).is_none() {
				self.context_menu = None;
				self.dirty = true;
				return true;
			}
			let view_sub = vec![
				ContextMenuItem::item("&Large icons", ContextAction::DesktopViewSize(2))
					.with_radio(self.desktop_icon_size == 2),
				ContextMenuItem::item("&Medium icons", ContextAction::DesktopViewSize(1))
					.with_radio(self.desktop_icon_size == 1),
				ContextMenuItem::item("&Small icons", ContextAction::DesktopViewSize(0))
					.with_radio(self.desktop_icon_size == 0),
			];
			let sort_sub = vec![
				ContextMenuItem::item("&Name", ContextAction::DesktopSortBy(0))
					.with_radio(self.desktop_sort_mode == 0),
				ContextMenuItem::item("&Size", ContextAction::DesktopSortBy(1))
					.with_radio(self.desktop_sort_mode == 1),
				ContextMenuItem::item("&Item type", ContextAction::DesktopSortBy(2))
					.with_radio(self.desktop_sort_mode == 2),
				ContextMenuItem::item("&Date modified", ContextAction::DesktopSortBy(3))
					.with_radio(self.desktop_sort_mode == 3),
			];
			let new_sub = vec![
				ContextMenuItem::item("&Folder", ContextAction::DesktopNewFolder),
				ContextMenuItem::item("&Text Document", ContextAction::DesktopNewTextDoc),
				ContextMenuItem::item("&Shortcut", ContextAction::DesktopNewShortcut),
			];
			let items = vec![
				ContextMenuItem::item("View", ContextAction::DesktopView).with_submenu(view_sub),
				ContextMenuItem::item("Sort by", ContextAction::DesktopSort).with_submenu(sort_sub),
				ContextMenuItem::item("Refresh", ContextAction::DesktopRefresh),
				ContextMenuItem::item("New", ContextAction::DesktopNewFolder).sep().with_submenu(new_sub),
				ContextMenuItem::item("Display settings", ContextAction::DesktopDisplaySettings).sep(),
				ContextMenuItem::item(prop_label, ContextAction::DesktopProperties),
			];
			self.open_context_menu(px, py, None, items);
			return true;
		}

		if left_down {
			if self.captured_caption_btn.is_some() {
				self.dirty = true;
				return true;
			}
			if let Some(win_id) = self.explorer_col_resizing {
				if let Some(pos) = self.windows.iter().position(|w| w.id == win_id) {
					let bounds = self.effective_bounds(&self.windows[pos]);
					let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
					let rx = self.pointer_x - metrics.client_rect.x;
					self.windows[pos].explorer_nav.drag_col_resize(rx);
					self.windows[pos].invalidate_frame_cache();
					self.dirty = true;
				}
				return true;
			}
			if let Some(mut drag) = self.dragging_icon {
				if !drag.active
					&& ((self.pointer_x - drag.start_x).abs() >= 4
						|| (self.pointer_y - drag.start_y).abs() >= 4)
				{
					drag.active = true;
					self.last_icon_click = None;
				}
				self.dragging_icon = Some(drag);
				if drag.active {
					self.dirty = true;
					return true;
				}
			}
			if let Some(rz) = self.resizing {
				let mut did_resize = false;
				if let Some(win) = self.windows.iter_mut().find(|w| w.id == rz.win_id && !w.maximized) {
					let dx = self.pointer_x - rz.start_x;
					let dy = self.pointer_y - rz.start_y;
					let (min_w, min_h) = window_min_size(win.app);
					let tb_h = taskbar_height_for(self.edition);
					let max_screen_w = self.width as i32;
					let max_screen_h = (self.height as i32 - tb_h).max(min_h);
					let mut left = rz.start_bounds.x;
					let mut top = rz.start_bounds.y;
					let mut right = rz.start_bounds.x + rz.start_bounds.w;
					let mut bottom = rz.start_bounds.y + rz.start_bounds.h;
					if (rz.edges & RESIZE_EDGE_LEFT) != 0 {
						left = (rz.start_bounds.x + dx).clamp(0, right - min_w);
					}
					if (rz.edges & RESIZE_EDGE_RIGHT) != 0 {
						right = (rz.start_bounds.x + rz.start_bounds.w + dx).clamp(left + min_w, max_screen_w);
					}
					if (rz.edges & RESIZE_EDGE_TOP) != 0 {
						top = (rz.start_bounds.y + dy).clamp(0, bottom - min_h);
					}
					if (rz.edges & RESIZE_EDGE_BOTTOM) != 0 {
						bottom = (rz.start_bounds.y + rz.start_bounds.h + dy).clamp(top + min_h, max_screen_h);
					}
					let next = Rect::new(left, top, (right - left).max(min_w), (bottom - top).max(min_h));
					if next != win.bounds {
						win.bounds = next;
						win.anim_from = None;
						win.invalidate_frame_cache();
						self.dirty = true;
						did_resize = true;
					}
				}
				if did_resize {
					self.emit_exe_resize_event(rz.win_id);
				}
				return true;
			}
			// Maximized tear-off drag: >= 4px movement while left button held on a maximized titlebar
			// immediately restores pre-max bounds proportionally anchored under the cursor.
			if let Some((win_id, start_x, start_y)) = self.maximized_drag_pending {
				if (self.pointer_x - start_x).abs() >= 4 || (self.pointer_y - start_y).abs() >= 4 {
					self.maximized_drag_pending = None;
					if let Some(pos) = self.windows.iter().position(|w| w.id == win_id) {
						let max_b = self.effective_bounds(&self.windows[pos]);
						let frac_x = ((self.pointer_x - max_b.x) as f32 / max_b.w.max(1) as f32).clamp(0.0, 1.0);
						let orig_w = self.windows[pos].bounds.w;
						let new_x = (self.pointer_x as f32 - frac_x * orig_w as f32)
							.round()
							.clamp(0.0, (self.width as i32 - 64).max(0) as f32) as i32;
						let new_y = (self.pointer_y - 14).clamp(0, (self.height as i32 - 48).max(0));
						let win = &mut self.windows[pos];
						win.maximized = false;
						win.anim_from = None;
						win.bounds.x = new_x;
						win.bounds.y = new_y;
						self.dragging = Some((win_id, self.pointer_x - new_x, self.pointer_y - new_y));
						self.dirty = true;
					}
				}
				return self.dirty;
			}
			if let Some((win_id, ox, oy)) = self.dragging {
				if let Some(win) = self.windows.iter_mut().find(|w| w.id == win_id) {
					let nx = (self.pointer_x - ox).clamp(0, (self.width as i32 - 64).max(0));
					let ny = (self.pointer_y - oy).clamp(0, (self.height as i32 - 48).max(0));
					if win.bounds.x != nx || win.bounds.y != ny {
						win.bounds.x = nx;
						win.bounds.y = ny;
						win.anim_from = None;
						self.dirty = true;
					}
				}
				return self.dirty;
			}
			if let Some(win_id) = self.painting_win {
				self.paint_at_pointer(win_id);
				return self.dirty;
			}
			if let Some(win_id) = self.cmd_selecting_win {
				if let Some(pos) = self.windows.iter().position(|w| w.id == win_id) {
					let bounds = self.effective_bounds(&self.windows[pos]);
					let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
					let cell = cmd_cell_at(&self.windows[pos], metrics.client_rect, self.pointer_x, self.pointer_y);
					if let Some((start, _)) = self.windows[pos].cmd_sel {
						self.windows[pos].cmd_sel = Some((start, cell));
						self.dirty = true;
					}
				}
				return self.dirty;
			}
		}

		if left_pressed {
			if self.shutdown_dialog_open {
				let dw = 320;
				let dh = 156;
				let dx = ((self.width as i32 - dw) / 2).max(8);
				let dy = ((self.height as i32 - dh) / 2).max(8);
				let ok_r = Rect::new(dx + dw - 164, dy + dh - 34, 72, 24);
				let cancel_r = Rect::new(dx + dw - 84, dy + dh - 34, 72, 24);
				let close_r = Rect::new(dx + dw - 24, dy + 4, 18, 18);
				if rect_contains(ok_r, self.pointer_x, self.pointer_y) {
					self.shutdown_dialog_open = false;
					self.windows.clear();
					self.active_win_id = None;
					self.dirty = true;
					return true;
				}
				if rect_contains(cancel_r, self.pointer_x, self.pointer_y)
					|| rect_contains(close_r, self.pointer_x, self.pointer_y)
				{
					self.shutdown_dialog_open = false;
					self.dirty = true;
					return true;
				}
				return true;
			}

			if let Some(dlg) = self.find_replace_dialog.clone() {
				let dw = 340;
				let dh = if dlg.replace_mode { 148 } else { 114 };
				let dx = ((self.width as i32 - dw) / 2).max(8);
				let dy = ((self.height as i32 - dh) / 2).max(8);
				let close_r = Rect::new(dx + dw - 24, dy + 4, 18, 18);
				let find_btn = Rect::new(dx + dw - 86, dy + 34, 76, 22);
				let repl_btn = Rect::new(dx + dw - 86, dy + 62, 76, 22);
				let cancel_btn = Rect::new(dx + dw - 86, dy + dh - 30, 76, 22);
				let find_field = Rect::new(dx + 76, dy + 34, dw - 170, 22);
				let repl_field = Rect::new(dx + 76, dy + 62, dw - 170, 22);
				if rect_contains(close_r, self.pointer_x, self.pointer_y)
					|| rect_contains(cancel_btn, self.pointer_x, self.pointer_y)
				{
					self.find_replace_dialog = None;
					self.dirty = true;
					return true;
				}
				if rect_contains(find_btn, self.pointer_x, self.pointer_y) {
					self.execute_find_next();
					return true;
				}
				if dlg.replace_mode && rect_contains(repl_btn, self.pointer_x, self.pointer_y) {
					self.execute_replace_current();
					return true;
				}
				if rect_contains(find_field, self.pointer_x, self.pointer_y) {
					if let Some(d) = self.find_replace_dialog.as_mut() {
						d.active_field = 0;
					}
					self.dirty = true;
					return true;
				}
				if dlg.replace_mode && rect_contains(repl_field, self.pointer_x, self.pointer_y) {
					if let Some(d) = self.find_replace_dialog.as_mut() {
						d.active_field = 1;
					}
					self.dirty = true;
					return true;
				}
				return true;
			}

			if let Some(mb) = self.open_menubar {
				if let Some(win) = self.windows.iter().find(|w| w.id == mb.win_id && !w.minimized).cloned() {
					let bounds = self.effective_bounds(&win);
					let metrics = self.window_chrome_metrics(bounds, win.maximized);
					let cr = metrics.client_rect;
					if let Some(drop_r) = self.menubar_dropdown_rect(&win, cr, mb.menu_idx) {
						if rect_contains(drop_r, self.pointer_x, self.pointer_y) {
							let items = window_menubar_items(&win, mb.menu_idx, self.edition);
							let idx = ((self.pointer_y - drop_r.y - 4).max(0) / ContextMenuState::ITEM_H) as usize;
							if let Some(item) = items.get(idx) {
								if !item.enabled {
									return true;
								}
								self.open_menubar = None;
								self.dirty = true;
								self.execute_context_action(item.action, Some(mb.win_id));
							} else {
								self.open_menubar = None;
								self.dirty = true;
							}
							return true;
						}
					}
					let bar_h = window_menubar_height(win.app, self.edition);
					if bar_h > 0
						&& self.pointer_x >= cr.x
						&& self.pointer_x < cr.x + cr.w
						&& self.pointer_y >= cr.y
						&& self.pointer_y < cr.y + bar_h
					{
						let rx = self.pointer_x - cr.x;
						let headers = window_menubar_headers(win.app, self.edition);
						if let Some(clicked_idx) = headers
							.iter()
							.position(|(_, hx, hw)| rx >= *hx && rx < *hx + *hw)
						{
							if clicked_idx == mb.menu_idx {
								self.open_menubar = None;
							} else {
								self.open_menubar = Some(MenuBarOpenState {
									win_id: mb.win_id,
									menu_idx: clicked_idx,
									selected_item: None,
								});
							}
							self.dirty = true;
							return true;
						}
					}
				}
				self.open_menubar = None;
				self.dirty = true;
			}

			if self.rename_editor.is_active() {
				let mods = RenameKeyModifiers {
					ctrl: self.ctrl_held,
					shift: self.shift_held,
					alt: self.alt_held,
				};
				let outcome = self.rename_editor.on_mouse_down(self.pointer_x, self.pointer_y, mods);
				self.apply_rename_outcome(outcome);
				if self.rename_editor.is_active() {
					return true;
				}
			}

			if let Some(mut cm) = self.context_menu.clone() {
				let tb_h = taskbar_height_for(self.edition);
				let usable_h = (self.height as i32 - tb_h).max(1);
				// Check open submenu hit first (works across all editions).
				if let Some(sub_r) = cm.submenu_rect(self.width as i32, usable_h) {
					if rect_contains(sub_r, self.pointer_x, self.pointer_y) {
						if let Some(parent_idx) = cm.open_submenu {
							let sub_idx = ((self.pointer_y - sub_r.y - 4).max(0) / ContextMenuState::ITEM_H) as usize;
							if let Some(sub_item) = cm.items.get(parent_idx).and_then(|p| p.submenu.get(sub_idx)) {
								if !sub_item.enabled {
									return true;
								}
								self.context_menu = None;
								self.dirty = true;
								self.execute_context_action(sub_item.action, cm.target_win_id);
								return true;
							}
						}
					}
				}
				self.context_menu = None;
				self.dirty = true;
				if let Some(era) = modern_menu_era_for(self.edition) {
					let mut modern_cm = build_modern_context_menu(
						&cm,
						era,
						self.width as i32,
						usable_h,
						(self.pointer_x, self.pointer_y),
					);
					match modern_cm.on_mouse_down(self.pointer_x, self.pointer_y) {
						ModernMenuEvent::Invoked { command_id, .. } if command_id >= 1000 => {
							let p_idx = ((command_id - 1000) / 32) as usize;
							let c_idx = ((command_id - 1000) % 32) as usize;
							if let Some(sub_item) = cm.items.get(p_idx).and_then(|p| p.submenu.get(c_idx)) {
								if sub_item.enabled {
									self.execute_context_action(sub_item.action, cm.target_win_id);
								}
							}
							return true;
						}
						ModernMenuEvent::Invoked { command_id, .. } if command_id >= 100 => {
							let idx = (command_id - 100) as usize;
							if let Some(item) = cm.items.get(idx) {
								if !item.enabled {
									self.context_menu = Some(cm);
									return true;
								}
								if !item.submenu.is_empty() {
									cm.open_submenu = Some(idx);
									cm.selected_item = Some(idx);
									self.context_menu = Some(cm);
									return true;
								}
								self.execute_context_action(item.action, cm.target_win_id);
							}
							return true;
						}
						ModernMenuEvent::QuickActionInvoked { action, .. } => {
							let mapped = match action {
								modern_context_menu::QuickActionId::Cut => ContextAction::EditCut,
								modern_context_menu::QuickActionId::Copy => ContextAction::EditCopy,
								modern_context_menu::QuickActionId::Delete => ContextAction::EditDelete,
								modern_context_menu::QuickActionId::Rename => {
									cm.items
										.iter()
										.find(|it| it.label.to_ascii_lowercase().contains("rename"))
										.map(|it| it.action)
										.unwrap_or(ContextAction::NoOp)
								}
								modern_context_menu::QuickActionId::Share => ContextAction::NoOp,
							};
							self.execute_context_action(mapped, cm.target_win_id);
							return true;
						}
						ModernMenuEvent::Dismissed => {}
						_ => return true,
					}
				} else {
					let r = cm.rect();
					if rect_contains(r, self.pointer_x, self.pointer_y) {
						let idx = ((self.pointer_y - r.y - 4).max(0) / ContextMenuState::ITEM_H) as usize;
						if let Some(item) = cm.items.get(idx) {
							if !item.enabled {
								self.context_menu = Some(cm);
								return true;
							}
							if !item.submenu.is_empty() {
								cm.open_submenu = Some(idx);
								cm.selected_item = Some(idx);
								self.context_menu = Some(cm);
								return true;
							}
							self.execute_context_action(item.action, cm.target_win_id);
						}
						return true;
					}
				}
			}

			let tb_h = taskbar_height_for(self.edition);
			let tb_y = self.height as i32 - tb_h;

			if self.task_view_open && (tb_h == 0 || self.pointer_y < tb_y) {
				return self.handle_task_view_click(self.pointer_x, self.pointer_y);
			}

			// Win7/Vista Start Orb overflows 7px above the 40px taskbar.
			if tb_h > 0
				&& self.is_win7_or_vista()
				&& rect_contains(Rect::new(0, tb_y - 7, 56, 47), self.pointer_x, self.pointer_y)
			{
				self.clear_desktop_icon_selection();
				let next = !self.start_open;
				self.close_start_menu();
				self.set_start_open(next);
				self.active_flyout = TrayFlyout::None;
				if let Some(ctrl) = self.start_ctrl.as_mut() {
					ctrl.toggle();
				}
				self.dirty = true;
				return true;
			}

			if tb_h > 0 && self.pointer_y >= tb_y {
				self.clear_desktop_icon_selection();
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
						self.close_start_menu();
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
						let next = !self.start_open;
						self.close_start_menu();
						self.set_start_open(next);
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
								self.launch_app(entry.app);
							}
							self.close_start_menu();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
					}
					self.close_start_menu();
					self.active_flyout = TrayFlyout::None;
					self.dirty = true;
					return true;
				}

				if self.edition == WindowsEdition::Win10 {
					let (start_r, search_r, task_view_r, mut sx) = self.win10_taskbar_rects(tb_y, tb_h);
					if rect_contains(start_r, self.pointer_x, self.pointer_y) {
						let next = !self.start_open;
						self.close_start_menu();
						self.close_search_flyout();
						self.close_task_view();
						self.set_start_open(next);
						self.active_flyout = TrayFlyout::None;
						if let Some(ctrl) = self.start_ctrl.as_mut() {
							ctrl.toggle();
						}
						self.dirty = true;
						return true;
					}
					if search_r.w > 0 && rect_contains(search_r, self.pointer_x, self.pointer_y) {
						if !self.search_open {
							self.open_search_flyout();
						}
						self.dirty = true;
						return true;
					}
					if rect_contains(task_view_r, self.pointer_x, self.pointer_y) {
						self.toggle_task_view();
						self.dirty = true;
						return true;
					}
					let entries = self.win7_taskbar_entries();
					for entry in entries {
						if sx + 48 > tray.well.x {
							break;
						}
						let slot = Rect::new(sx, tb_y, 48, tb_h);
						if rect_contains(slot, self.pointer_x, self.pointer_y) {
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
								self.launch_app(entry.app);
							}
							self.close_start_menu();
							self.close_search_flyout();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						sx += 48;
					}
					self.close_start_menu();
					self.close_search_flyout();
					self.active_flyout = TrayFlyout::None;
					self.dirty = true;
					return true;
				}

				if self.edition == WindowsEdition::Win11 {
					let (cfg, entries) = self.build_win11_taskbar_config();
					let layout = compute_win11_taskbar_layout(&cfg);
					match hit_test_win11_taskbar(&layout, self.pointer_x, self.pointer_y) {
						Win11TaskbarHit::StartButton => {
							let next = !self.start_open;
							self.close_start_menu();
							self.close_search_flyout();
							self.close_task_view();
							self.set_start_open(next);
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						Win11TaskbarHit::SearchButton => {
							let next = !self.search_open;
							if next {
								self.open_search_flyout();
							} else {
								self.close_start_menu();
								self.active_flyout = TrayFlyout::None;
								self.context_menu = None;
								self.close_search_flyout();
							}
							self.dirty = true;
							return true;
						}
						Win11TaskbarHit::AppSlot(idx) => {
							if let Some(entry) = entries.get(idx) {
								if let Some(win_id) = entry.win_id {
									if let Some(pos) = self.windows.iter().position(|w| w.id == win_id) {
										if entry.active {
											self.windows[pos].minimized = true;
											self.active_win_id = self
												.windows
												.iter()
												.rev()
												.find(|w| !w.minimized && w.id != win_id)
												.map(|w| w.id);
										} else {
											let mut w = self.windows.remove(pos);
											w.minimized = false;
											self.windows.push(w);
											self.active_win_id = Some(win_id);
										}
									}
								} else {
									self.launch_app(entry.app);
								}
							}
							self.close_start_menu();
							self.close_search_flyout();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						Win11TaskbarHit::TrayChevron => {
							self.toggle_tray_flyout(TrayFlyout::Overflow);
							return true;
						}
						Win11TaskbarHit::QuickSettingsPill => {
							self.toggle_tray_flyout(TrayFlyout::Volume);
							return true;
						}
						Win11TaskbarHit::ClockAndBell => {
							self.toggle_tray_flyout(TrayFlyout::Clock);
							return true;
						}
						Win11TaskbarHit::TaskViewButton => {
							self.toggle_task_view();
							self.dirty = true;
							return true;
						}
						Win11TaskbarHit::ShowDesktop => {
							let any_visible = self.windows.iter().any(|w| !w.minimized);
							for w in &mut self.windows {
								w.minimized = any_visible;
							}
							self.active_win_id = if any_visible {
								None
							} else {
								self.windows.last().map(|w| w.id)
							};
							self.close_start_menu();
							self.close_search_flyout();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						_ => {
							self.close_start_menu();
							self.close_search_flyout();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
					}
				}

				let start_rect = self.start_button_rect(tb_y, tb_h);
				if rect_contains(start_rect, self.pointer_x, self.pointer_y) {
					let next = !self.start_open;
					self.close_start_menu();
					self.set_start_open(next);
					self.active_flyout = TrayFlyout::None;
					if let Some(ctrl) = self.start_ctrl.as_mut() {
						ctrl.toggle();
					}
					self.dirty = true;
					return true;
				}

				let mut bx = start_rect.x + start_rect.w + 8;
				if matches!(self.edition, WindowsEdition::WinXp | WindowsEdition::Win2000) {
					let ql_pitch = taskbar_pinned_pitch_px(self.edition);
					bx += 4;
					for app in PINNED_APPS {
						let pr = Rect::new(bx, tb_y + 3, ql_pitch - 2, (tb_h - 6).max(18));
						if rect_contains(pr, self.pointer_x, self.pointer_y) {
							self.launch_app(app);
							self.close_start_menu();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						bx += ql_pitch;
					}
					bx += 6;
				} else if matches!(
					self.edition,
					WindowsEdition::Win8
						| WindowsEdition::Win81
						| WindowsEdition::Win10
						| WindowsEdition::Win11
				) {
					let pin_pitch = taskbar_pinned_pitch_px(self.edition);
					for app in PINNED_APPS {
						let pr = Rect::new(bx, tb_y + 2, pin_pitch - 2, (tb_h - 4).max(20));
						if rect_contains(pr, self.pointer_x, self.pointer_y) {
							self.launch_app(app);
							self.close_start_menu();
							self.active_flyout = TrayFlyout::None;
							self.dirty = true;
							return true;
						}
						bx += pin_pitch;
					}
					bx += 4;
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
						self.close_start_menu();
						self.active_flyout = TrayFlyout::None;
						self.dirty = true;
						return true;
					}
					bx += 150;
				}
				self.close_start_menu();
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
				return true;
			}

			if self.active_flyout != TrayFlyout::None && tb_h > 0 {
				let fr = self.tray_flyout_rect(tb_y, tb_h);
				if rect_contains(fr, self.pointer_x, self.pointer_y) {
					self.handle_tray_flyout_click(fr);
					return true;
				}
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
			}

			if self.task_view_open {
				self.task_view_open = false;
				self.dirty = true;
				return true;
			}
			if self.search_open {
				if self.handle_search_flyout_click(self.pointer_x, self.pointer_y) {
					return true;
				}
			}

			if self.start_open {
				if self.profile_menu.open {
					let pm_layout = self.current_profile_menu_layout(tb_y, tb_h);
					if let Some(hit) = profile_menu::hit_test(&pm_layout, self.pointer_x, self.pointer_y) {
						if let Some(action) = hit.action() {
							self.handle_profile_menu_action(action);
						} else {
							self.dirty = true;
						}
						return true;
					}
					self.profile_menu.close_menu();
					self.dirty = true;
				}
				if matches!(self.edition, WindowsEdition::Win8 | WindowsEdition::Win81) {
					match self.win81_start.hit_test(self.pointer_x, self.pointer_y) {
						Win81StartHit::Tile(app_id) => {
							self.close_start_menu();
							self.launch_modern_shell_app_id(&app_id);
							self.dirty = true;
							return true;
						}
						Win81StartHit::AllAppsToggle => {
							self.win81_start.toggle_all_apps();
							self.dirty = true;
							return true;
						}
						Win81StartHit::DesktopTile | Win81StartHit::PowerButton | Win81StartHit::Background => {
							self.close_start_menu();
							self.dirty = true;
							return true;
						}
						Win81StartHit::SearchButton => {
							self.dirty = true;
							return true;
						}
					}
				}
				if self.edition == WindowsEdition::Win10 {
					let layout = compute_win10_start_layout(
						&self.win10_start,
						self.width as i32,
						self.height as i32,
						tb_h,
					);
					match hit_test_win10_start(&layout, self.pointer_x, self.pointer_y) {
						Win10StartHit::AllApp(idx) | Win10StartHit::SearchResult(idx) => {
							let app_id = self.win10_start.all_apps.get(idx).map(|a| a.id.clone());
							self.close_start_menu();
							if let Some(id) = app_id {
								self.launch_modern_shell_app_id(&id);
							}
							self.dirty = true;
							return true;
						}
						Win10StartHit::LiveTile(idx) => {
							let app_id = self.win10_start.live_tiles.get(idx).map(|t| t.id.clone());
							self.close_start_menu();
							if let Some(id) = app_id {
								self.launch_modern_shell_app_id(&id);
							}
							self.dirty = true;
							return true;
						}
						Win10StartHit::Rail(Win10StartRailItem::Hamburger) => {
							self.win10_start.rail_expanded = !self.win10_start.rail_expanded;
							self.dirty = true;
							return true;
						}
						Win10StartHit::Rail(Win10StartRailItem::Documents) => {
							self.close_start_menu();
							let wid = self.launch_app(WasmAppKind::Explorer);
							if let Some(p) = self.windows.iter().position(|w| w.id == wid) {
								self.set_explorer_loc(p, ExplorerLoc::DocumentsDir, false);
							}
							self.dirty = true;
							return true;
						}
						Win10StartHit::Rail(Win10StartRailItem::Pictures) => {
							self.close_start_menu();
							let wid = self.launch_app(WasmAppKind::Explorer);
							if let Some(p) = self.windows.iter().position(|w| w.id == wid) {
								self.set_explorer_loc(p, ExplorerLoc::PicturesDir, false);
							}
							self.dirty = true;
							return true;
						}
						Win10StartHit::Rail(Win10StartRailItem::Settings) => {
							self.close_start_menu();
							self.launch_app(WasmAppKind::ControlPanel);
							self.dirty = true;
							return true;
						}
						Win10StartHit::Rail(Win10StartRailItem::Power) => {
							self.close_start_menu();
							self.dirty = true;
							return true;
						}
						Win10StartHit::Rail(Win10StartRailItem::UserProfile) => {
							self.profile_menu.toggle();
							self.dirty = true;
							return true;
						}
						Win10StartHit::PanelBackground => {
							self.dirty = true;
							return true;
						}
						Win10StartHit::None => {
							self.close_start_menu();
							self.dirty = true;
						}
					}
				} else if self.edition == WindowsEdition::Win11 {
					let layout = compute_win11_start_layout(
						&self.win11_start,
						self.width as i32,
						self.height as i32,
						Win11TaskbarAlignment::Center,
					);
					match hit_test_win11_start(&layout, self.pointer_x, self.pointer_y) {
						Win11StartHit::PinnedApp(idx) => {
							let app_id = self.win11_start.pinned_apps.get(idx).map(|a| a.id.clone());
							self.close_start_menu();
							if let Some(id) = app_id {
								self.launch_modern_shell_app_id(&id);
							}
							self.dirty = true;
							return true;
						}
						Win11StartHit::AllAppRow(idx) => {
							let app_id = self.win11_start.all_apps.get(idx).map(|a| a.id.clone());
							self.close_start_menu();
							if let Some(id) = app_id {
								self.launch_modern_shell_app_id(&id);
							}
							self.dirty = true;
							return true;
						}
						Win11StartHit::RecommendedItem(idx) => {
							let app_id = self.win11_start.recommended_items.get(idx).map(|r| r.id.clone());
							self.close_start_menu();
							if let Some(id) = app_id {
								self.launch_modern_shell_app_id(&id);
							}
							self.dirty = true;
							return true;
						}
						Win11StartHit::AllAppsToggle => {
							self.win11_start.toggle_all_apps();
							self.dirty = true;
							return true;
						}
						Win11StartHit::PowerButton => {
							self.close_start_menu();
							self.dirty = true;
							return true;
						}
						Win11StartHit::UserProfile => {
							self.profile_menu.toggle();
							self.dirty = true;
							return true;
						}
						Win11StartHit::SearchPill | Win11StartHit::PanelBackground => {
							self.dirty = true;
							return true;
						}
						Win11StartHit::None => {
							self.close_start_menu();
							self.dirty = true;
						}
					}
				} else {
				if let Some(cat) = self.start_category {
					let sub_r = self.start_submenu_rect(tb_y, cat);
					if rect_contains(sub_r, self.pointer_x, self.pointer_y) {
						let idx = ((self.pointer_y - sub_r.y - 6).max(0) / 24) as usize;
						if let Some((_, app, host_id)) = cat.items().get(idx) {
							if let Some(hid) = host_id {
								if resolve_catalog_launch(hid, self.edition_id()).is_some() {
									self.launch(hid);
								} else {
									self.enqueue_host_launch(hid);
								}
							} else {
								self.launch_app(*app);
							}
						}
						self.close_start_menu();
						self.dirty = true;
						return true;
					}
				}

				let menu_rect = self.start_menu_rect(tb_y);
				if matches!(
					self.edition,
					WindowsEdition::WinXp | WindowsEdition::WinVista | WindowsEdition::Win7
				) {
					let av = self.start_profile_anchor_rect(tb_y, tb_h);
					let av_r = Rect::new(av.x, av.y, av.w, av.h);
					if rect_contains(av_r, self.pointer_x, self.pointer_y) {
						self.profile_menu.toggle();
						self.dirty = true;
						return true;
					}
				}
				if rect_contains(menu_rect, self.pointer_x, self.pointer_y) {
					let ap_rect = self.start_all_programs_rect(menu_rect);
					if rect_contains(ap_rect, self.pointer_x, self.pointer_y) {
						self.start_all_programs = !self.start_all_programs;
						self.start_category = None;
						self.start_selected_idx = Some(0);
						self.dirty = true;
						return true;
					}

					if self.edition == WindowsEdition::WinXp {
						let sp = self.luna_engine.metrics().start_panel;
						let rel_x = self.pointer_x - menu_rect.x;
						let rel_y = self.pointer_y - menu_rect.y - sp.header_height as i32 - 6;
						if rel_y >= 0 && self.pointer_y < ap_rect.y {
							if rel_x < sp.left_col_width as i32 {
								let idx = (rel_y / 28) as usize;
								if self.start_all_programs {
									if let Some(cat) = StartCategory::ALL.get(idx) {
										self.start_category = Some(*cat);
										self.start_sub_selected_idx = 0;
										self.dirty = true;
										return true;
									}
								} else if let Some((_, app)) = START_MENU_ITEMS.get(idx) {
									self.launch_app(*app);
								}
							} else {
								let places_targets: [(WasmAppKind, Option<ExplorerLoc>); 6] = [
									(WasmAppKind::Explorer, Some(ExplorerLoc::DocumentsDir)),
									(WasmAppKind::Explorer, Some(ExplorerLoc::PicturesDir)),
									(WasmAppKind::Explorer, Some(ExplorerLoc::Computer)),
									(WasmAppKind::ControlPanel, None),
									(WasmAppKind::CmdPrompt, None),
									(WasmAppKind::TaskManager, None),
								];
								let idx = (rel_y / 28) as usize;
								if let Some((app, loc_opt)) = places_targets.get(idx) {
									let id = self.launch_app(*app);
									if let Some(loc) = loc_opt {
										if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
											self.set_explorer_loc(pos, *loc, false);
										}
									}
								}
							}
						}
					} else {
						let is_aero = matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7);
						let left_limit = if is_aero {
							menu_rect.x + 8 + WIN7_START_LEFT_W
						} else {
							menu_rect.x + menu_rect.w
						};
						if is_aero && self.pointer_x >= left_limit {
							let rel_y = self.pointer_y - (menu_rect.y + WIN7_START_RIGHT_TOP_OFF);
							if rel_y >= 0 {
								let idx = (rel_y / WIN7_START_RIGHT_ROW_H) as usize;
								if let Some((_, _, app)) = WIN7_START_PLACES.get(idx) {
									let id = self.launch_app(*app);
									let loc_opt = match idx {
										0 => Some(ExplorerLoc::UserProfileDir),
										1 => Some(ExplorerLoc::DocumentsDir),
										2 => Some(ExplorerLoc::PicturesDir),
										3 => Some(ExplorerLoc::MusicDir),
										4 => Some(ExplorerLoc::Computer),
										_ => None,
									};
									if let Some(loc) = loc_opt {
										if let Some(pos) = self.windows.iter().position(|w| w.id == id) {
											self.set_explorer_loc(pos, loc, false);
										}
									}
								}
							}
						} else {
							let (top_off, row_h) = if is_aero && !self.start_all_programs {
								(WIN7_START_MFU_TOP_OFF, WIN7_START_MFU_ROW_H)
							} else {
								(36, 28)
							};
							let rel_y = self.pointer_y - (menu_rect.y + top_off);
							if rel_y >= 0 && self.pointer_y < ap_rect.y {
								let idx = (rel_y / row_h) as usize;
								if self.start_all_programs {
									if let Some(cat) = StartCategory::ALL.get(idx) {
										self.start_category = Some(*cat);
										self.start_sub_selected_idx = 0;
										self.dirty = true;
										return true;
									}
								} else if let Some((_, app)) = START_MENU_ITEMS.get(idx) {
									self.launch_app(*app);
								}
							}
						}
					}
					self.close_start_menu();
					self.dirty = true;
					return true;
				}
				self.close_start_menu();
				self.dirty = true;
				}
			}

			let mut hit_idx: Option<usize> = None;
			for i in (0..self.windows.len()).rev() {
				if self.windows[i].minimized || self.windows[i].desktop_idx != self.active_desktop {
					continue;
				}
				let bounds = self.effective_bounds(&self.windows[i]);
				if rect_contains(bounds, self.pointer_x, self.pointer_y) {
					hit_idx = Some(i);
					break;
				}
			}

			if let Some(idx) = hit_idx {
				self.clear_desktop_icon_selection();
				let mut win = self.windows.remove(idx);
				let bounds = self.effective_bounds(&win);
				let metrics = self.window_chrome_metrics(bounds, win.maximized);
				let id = win.id;
				if rect_contains(metrics.close_btn, self.pointer_x, self.pointer_y) {
					self.windows.push(win);
					self.active_win_id = Some(id);
					self.captured_caption_btn = Some((id, CaptionBtnKind::Close));
					self.dirty = true;
					return true;
				}
				if rect_contains(metrics.min_btn, self.pointer_x, self.pointer_y) {
					self.windows.push(win);
					self.active_win_id = Some(id);
					self.captured_caption_btn = Some((id, CaptionBtnKind::Minimize));
					self.dirty = true;
					return true;
				}
				if rect_contains(metrics.max_btn, self.pointer_x, self.pointer_y) {
					self.windows.push(win);
					self.active_win_id = Some(id);
					self.captured_caption_btn = Some((id, CaptionBtnKind::Maximize));
					self.dirty = true;
					return true;
				}
				if win.resizable && !win.maximized {
					let resize_edges = hit_test_resize_edges(bounds, self.pointer_x, self.pointer_y, 6);
					if resize_edges != 0 {
						win.anim_from = None;
						self.resizing = Some(WindowResizeState {
							win_id: id,
							edges: resize_edges,
							start_x: self.pointer_x,
							start_y: self.pointer_y,
							start_bounds: bounds,
						});
						self.last_titlebar_click = None;
						self.windows.push(win);
						self.active_win_id = Some(id);
						self.dirty = true;
						return true;
					}
				}
				let title_rect = Rect::new(bounds.x, bounds.y, bounds.w, metrics.titlebar_height);
				if rect_contains(title_rect, self.pointer_x, self.pointer_y) {
					let sys_icon_rect = Rect::new(bounds.x + 4, bounds.y + 2, 20, (metrics.titlebar_height - 2).max(16));
					let is_double = self
						.last_titlebar_click
						.map(|(prev_id, prev_ms, prev_x, prev_y)| {
							prev_id == id
								&& (self.elapsed_ms - prev_ms) <= 450.0
								&& (self.pointer_x - prev_x).abs() <= 6
								&& (self.pointer_y - prev_y).abs() <= 6
						})
						.unwrap_or(false);
					if rect_contains(sys_icon_rect, self.pointer_x, self.pointer_y) {
						self.windows.push(win);
						self.active_win_id = Some(id);
						if is_double {
							self.last_titlebar_click = None;
							self.context_menu = None;
							self.close_window_by_id(id);
							self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
							self.dirty = true;
						} else {
							self.last_titlebar_click = Some((id, self.elapsed_ms, self.pointer_x, self.pointer_y));
							self.open_system_menu(id, bounds.x + 4, bounds.y + metrics.titlebar_height);
						}
						return true;
					}
					if is_double {
						self.last_titlebar_click = None;
						self.dragging = None;
						self.maximized_drag_pending = None;
						self.windows.push(win);
						let pos = self.windows.len() - 1;
						self.toggle_window_maximize(pos);
						self.active_win_id = Some(id);
						return true;
					}
					self.last_titlebar_click = Some((id, self.elapsed_ms, self.pointer_x, self.pointer_y));
					if win.maximized {
						self.maximized_drag_pending = Some((id, self.pointer_x, self.pointer_y));
					} else {
						win.anim_from = None;
						self.dragging = Some((id, self.pointer_x - bounds.x, self.pointer_y - bounds.y));
					}
				} else {
					self.last_titlebar_click = None;
				}
				self.windows.push(win);
				self.active_win_id = Some(id);
				self.handle_client_click(id, metrics.client_rect);
				self.dirty = true;
				return true;
			}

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
					.map(|(prev_idx, prev_ms, prev_x, prev_y)| {
						prev_idx == idx
							&& (self.elapsed_ms - prev_ms) <= 600.0
							&& (self.pointer_x - prev_x).abs() <= 4
							&& (self.pointer_y - prev_y).abs() <= 4
					})
					.unwrap_or(false);
				if is_double && !self.explorer_single_click {
					let app = self.desktop_icons[idx].app;
					let host_id = self.desktop_icons[idx].host_app_id;
					if let Some(hid) = host_id {
						self.enqueue_host_launch(hid);
					} else {
						self.launch_app(app);
					}
					self.last_icon_click = None;
					self.dragging_icon = None;
				} else {
					self.last_icon_click = Some((idx, self.elapsed_ms, self.pointer_x, self.pointer_y));
					let r = self.desktop_icons[idx].rect;
					self.dragging_icon = Some(DesktopIconDrag {
						idx,
						offset_x: self.pointer_x - r.x,
						offset_y: self.pointer_y - r.y,
						start_x: self.pointer_x,
						start_y: self.pointer_y,
						active: false,
					});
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
		self.emit_exe_pointer_event(win_id, "down", rx, ry, self.buttons);
		self.windows[pos].invalidate_frame_cache();
		if self.windows[pos].pure_recomp_window {
			if let Some(recomp) = self.windows[pos].recomp_app.as_ref().cloned() {
				let changed = recomp
					.borrow_mut()
					.handle_click(rx, ry, cr.w.max(1) as u32, cr.h.max(1) as u32);
				if changed {
					self.windows[pos].invalidate_frame_cache();
					self.dirty = true;
				}
				return;
			}
		}
		let app = self.windows[pos].app;
		let bar_h = window_menubar_height(app, self.edition);
		if bar_h > 0 && ry < bar_h {
			let headers = window_menubar_headers(app, self.edition);
			if let Some(menu_idx) = headers
				.iter()
				.position(|(_, hx, hw)| rx >= *hx && rx < *hx + *hw)
			{
				self.open_menubar = Some(MenuBarOpenState {
					win_id,
					menu_idx,
					selected_item: None,
				});
				self.context_menu = None;
				self.close_start_menu();
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
				return;
			}
		}
		match app {
			WasmAppKind::TaskManager => {
				if let Some(action) = self.windows[pos]
					.era_taskmgr
					.as_mut()
					.map(|tm| tm.handle_click(rx, ry, cr.w.max(1), cr.h.max(1)))
				{
					self.apply_era_taskmgr_action(win_id, pos, action);
					self.dirty = true;
					return;
				}
			}
			WasmAppKind::ControlPanel => {
				let vp = CpRect::new(0, 0, cr.w.max(1), cr.h.max(1));
				let is_double = self
					.last_cpl_click
					.map(|(pw, px, py, pt)| {
						pw == win_id
							&& (px - rx).abs() <= 6
							&& (py - ry).abs() <= 6
							&& (self.elapsed_ms - pt) <= 600.0
					})
					.unwrap_or(false);
				let action = if is_double {
					self.last_cpl_click = None;
					self.windows[pos].control_panel.handle_double_click(vp, rx, ry)
				} else {
					self.last_cpl_click = Some((win_id, rx, ry, self.elapsed_ms));
					self.windows[pos].control_panel.handle_click(vp, rx, ry)
				};
				match action {
					ControlPanelAction::OpenCpl {
						cpl_file,
						applet_id,
						title,
						..
					} => {
						self.dispatch_control_panel_applet(cpl_file, applet_id, title);
					}
					ControlPanelAction::OpenExternal(label) => {
						self.dispatch_control_panel_applet("", label, label);
					}
					ControlPanelAction::SwitchView(_)
					| ControlPanelAction::EnterCategory(_)
					| ControlPanelAction::BackToHome
					| ControlPanelAction::None => {}
				}
			}
			WasmAppKind::Explorer => {
				self.ensure_explorer_hit_zones(pos, cr);
				let zones = self.windows[pos].explorer_hit_zones.clone();
				let in_vr = |r: VariantRect| rx >= r.x && ry >= r.y && rx < r.x + r.w && ry < r.y + r.h;

				if let Some(col_idx) = hit_col_divider(&zones, rx, ry) {
					let list_w = zones
						.column_header_rects
						.iter()
						.map(|(_, r)| r.w)
						.sum::<i32>()
						.max(cr.w - 180)
						.max(192);
					self.windows[pos].explorer_nav.begin_col_resize(col_idx, rx, list_w);
					self.explorer_col_resizing = Some(win_id);
					self.windows[pos].invalidate_frame_cache();
					self.dirty = true;
					return;
				}

				// Interactive ExplorerNavState hits: Back/Forward/Up, Nav tree carets,
				// Breadcrumb segments/chevrons/dropdown items, and Details/Preview/Nav pane toggles.
				if let Some(hit) = hit_test_explorer(&zones, rx, ry) {
					if let ExplorerHitZone::ColumnHeader { col } = hit {
						let clicked_col = ExplorerSortColumn::from_col_index(col);
						if self.windows[pos].explorer_sort_col == clicked_col {
							self.windows[pos].explorer_sort_asc = !self.windows[pos].explorer_sort_asc;
						} else {
							self.windows[pos].explorer_sort_col = clicked_col;
							self.windows[pos].explorer_sort_asc = true;
						}
						self.windows[pos].explorer_nav.sort_col = col;
						self.windows[pos].explorer_nav.sort_asc = self.windows[pos].explorer_sort_asc;
						self.windows[pos].explorer_nav.sort_overridden = true;
						self.windows[pos].invalidate_frame_cache();
						self.last_explorer_click = None;
						self.dirty = true;
						return;
					}
					let row_hit_idx = match hit {
						ExplorerHitZone::FileRow { index }
						| ExplorerHitZone::ThisPcTile { index, .. } => Some(index),
						_ => None,
					};
					if let Some(index) = row_hit_idx {
						let items = explorer_items_for_window(&self.windows[pos], self.edition);
						if index < items.len() {
							let is_control_panel =
								self.windows[pos].explorer_loc == ExplorerLoc::ControlPanel;
							let is_double = self
								.last_explorer_click
								.map(|(pw, pr, pt)| {
									pw == win_id && pr == index && (self.elapsed_ms - pt) <= 600.0
								})
								.unwrap_or(false);
							self.windows[pos].selected_row = index;
							self.windows[pos].invalidate_frame_cache();
							self.dirty = true;
							if is_control_panel || self.explorer_single_click || is_double {
								self.last_explorer_click = None;
								let clicked = &items[index];
								if clicked.is_dir {
									let cur = self.windows[pos].explorer_nav.current_path.clone();
									let next_path = if clicked.name.eq_ignore_ascii_case("Local Disk (C:)") {
										"C:\\".to_string()
									} else if cur.eq_ignore_ascii_case("This PC")
										|| cur.eq_ignore_ascii_case("Computer")
										|| cur.eq_ignore_ascii_case("My Computer")
									{
										clicked.name.clone()
									} else if cur.ends_with('\\') {
										format!("{}{}", cur, clicked.name)
									} else {
										format!("{}\\{}", cur, clicked.name)
									};
									if self.windows[pos].explorer_nav.navigate_to(&next_path) {
										if let Some(mapped) = explorer_loc_from_path(&next_path) {
											self.windows[pos].explorer_loc = mapped;
										}
										self.windows[pos].selected_row = 0;
										self.windows[pos].title = clicked.name.clone();
										self.windows[pos].invalidate_frame_cache();
										self.dirty = true;
									}
								} else {
									self.explorer_activate_selected(win_id);
								}
							} else {
								self.last_explorer_click = Some((win_id, index, self.elapsed_ms));
							}
						} else {
							self.last_explorer_click = None;
						}
						return;
					}
					let prev_path = self.windows[pos].explorer_nav.current_path.clone();
					if apply_explorer_hit(&mut self.windows[pos].explorer_nav, &hit) {
						let new_path = self.windows[pos].explorer_nav.current_path.clone();
						if new_path != prev_path {
							if let Some(mapped) = explorer_loc_from_path(&new_path) {
								self.windows[pos].explorer_loc = mapped;
								self.windows[pos].title = mapped.window_title(self.edition).to_string();
							} else {
								let title_seg = new_path
									.rsplit('\\')
									.find(|s| !s.is_empty())
									.unwrap_or(new_path.as_str());
								self.windows[pos].title = title_seg.to_string();
							}
							self.windows[pos].selected_row = 0;
						}
						self.windows[pos].invalidate_frame_cache();
						self.last_explorer_click = None;
						self.dirty = true;
						return;
					}
				}

				for &(idx, r) in &zones.nav_rects {
					if in_vr(r) {
						if let Some((_, Some(target_loc), _)) = EXPLORER_NAV_ITEMS.get(idx) {
							self.set_explorer_loc(pos, *target_loc, true);
						}
						return;
					}
				}
				for (lbl, r) in &zones.command_btns {
					if in_vr(*r) {
						let lower = lbl.to_ascii_lowercase();
						if lower.contains("new folder") || lower == "new" {
							let cur = self.windows[pos].explorer_loc;
							let n = self.windows[pos]
								.explorer_extra_folders
								.iter()
								.filter(|(l, _)| *l == cur)
								.count()
								+ 1;
							let folder_name = if n == 1 {
								"New Folder".to_string()
							} else {
								format!("New Folder ({})", n)
							};
							self.windows[pos].explorer_extra_folders.push((cur, folder_name));
							self.windows[pos].invalidate_frame_cache();
							self.dirty = true;
						} else if lower.contains("folder") || lower == "tools" || lower == "organize" || lower == "options" {
							self.open_context_menu(
								cr.x + r.x,
								cr.y + r.y + r.h,
								Some(win_id),
								vec![ContextMenuItem::item(
									"Folder Options...",
									ContextAction::ExplorerFolderOptions,
								)],
							);
						} else if lower == "c:" {
							self.set_explorer_loc(pos, ExplorerLoc::DriveC, true);
						} else if lower == "a:" || lower == "d:" {
							self.set_explorer_loc(pos, ExplorerLoc::Computer, true);
						}
						return;
					}
				}
				for &(col, r) in &zones.column_header_rects {
					if in_vr(r) {
						let clicked_col = ExplorerSortColumn::from_col_index(col);
						if self.windows[pos].explorer_sort_col == clicked_col {
							self.windows[pos].explorer_sort_asc = !self.windows[pos].explorer_sort_asc;
						} else {
							self.windows[pos].explorer_sort_col = clicked_col;
							self.windows[pos].explorer_sort_asc = true;
						}
						self.windows[pos].invalidate_frame_cache();
						self.last_explorer_click = None;
						self.dirty = true;
						return;
					}
				}
				self.last_explorer_click = None;
			}
			WasmAppKind::WordPad => {
				let is_ribbon = self.windows[pos]
					.ported_wordpad
					.as_ref()
					.map(|wp| wp.chrome_mode == WordPadChromeMode::Ribbon)
					.unwrap_or(false);
				if is_ribbon && ry < 24 {
					if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
						let mut tx = 8;
						for tab_spec in wordpad_regedit::WORDPAD_RIBBON_TABS {
							if rx >= tx && rx < tx + 56 {
								pwp.active_ribbon_tab = tab_spec.tab;
								break;
							}
							tx += 60;
						}
					}
					return;
				}
				let fmt_row_hit = if is_ribbon {
					ry >= 44 && ry < 72
				} else if let Some(layout) = self.windows[pos]
					.ported_wordpad
					.as_ref()
					.map(|wp| wp.compute_layout(cr.w, cr.h))
				{
					layout
						.format_toolbar
						.map(|r| ry >= r.y && ry < r.y + r.h)
						.unwrap_or(ry >= 22 && ry < 44)
				} else {
					ry >= 22 && ry < 44
				};
				if fmt_row_hit {
					self.notepad_push_undo(pos);
					let r = self.windows[pos].cursor_row;
					let nlines = self.windows[pos].lines.len().max(1);
					let wp = &mut self.windows[pos].wordpad;
					wp.ensure_len(nlines);
					let row = r.min(wp.line_formats.len() - 1);
					if rx >= 8 && rx < 32 {
						wp.current.bold = !wp.current.bold;
						wp.line_formats[row].bold = wp.current.bold;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.toggle_bold();
						}
					} else if rx >= 36 && rx < 60 {
						wp.current.italic = !wp.current.italic;
						wp.line_formats[row].italic = wp.current.italic;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.toggle_italic();
						}
					} else if rx >= 64 && rx < 88 {
						wp.current.underline = !wp.current.underline;
						wp.line_formats[row].underline = wp.current.underline;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.toggle_underline();
						}
					} else if rx >= 96 && rx < 122 {
						let sz = wp.current.font_size.saturating_sub(2).max(8);
						wp.current.font_size = sz;
						wp.line_formats[row].font_size = sz;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.set_font_size(u16::from(sz));
						}
					} else if rx >= 126 && rx < 152 {
						let sz = (wp.current.font_size + 2).min(24);
						wp.current.font_size = sz;
						wp.line_formats[row].font_size = sz;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.set_font_size(u16::from(sz));
						}
					} else if rx >= 162 && rx < 194 {
						wp.current.bullet = !wp.current.bullet;
						wp.line_formats[row].bullet = wp.current.bullet;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.toggle_bullets();
						}
					} else if rx >= 204 && rx < 228 {
						wp.current.align = WordPadAlign::Left;
						wp.line_formats[row].align = WordPadAlign::Left;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.set_alignment(PortedParagraphAlignment::Left);
						}
					} else if rx >= 232 && rx < 256 {
						wp.current.align = WordPadAlign::Center;
						wp.line_formats[row].align = WordPadAlign::Center;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.set_alignment(PortedParagraphAlignment::Center);
						}
					} else if rx >= 260 && rx < 284 {
						wp.current.align = WordPadAlign::Right;
						wp.line_formats[row].align = WordPadAlign::Right;
						if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
							pwp.set_alignment(PortedParagraphAlignment::Right);
						}
					}
				}
			}
			WasmAppKind::Calculator => {
				let calc_ed = calc_edition_for(self.edition);
				if calc_ed.has_win32_menubar() && ry < 20 {
					if rx >= 40 && rx < 82 {
						let sci = self.windows[pos].calc.scientific;
						self.open_context_menu(
							cr.x + 40,
							cr.y + 20,
							Some(win_id),
							vec![
								ContextMenuItem::item("&Standard", ContextAction::CalcStandard).with_radio(!sci),
								ContextMenuItem::item("&Scientific", ContextAction::CalcScientific).with_radio(sci),
							],
						);
					}
					return;
				}
				let sci = self.windows[pos].calc.scientific;
				if sci {
					if ry >= 58 && ry < 78 {
						let rw = ((cr.w - 20) / 4).max(36);
						let idx = ((rx - 10) / rw) as usize;
						let rads = [CalcRadix::Hex, CalcRadix::Dec, CalcRadix::Oct, CalcRadix::Bin];
						if let Some(&rad) = rads.get(idx) {
							self.windows[pos].calc.set_radix(rad);
						}
						return;
					}
					let keys: [[&str; 8]; 5] = [
						["sin", "log", "A", "MC", "MR", "MS", "M+", "BS"],
						["cos", "ln", "B", "7", "8", "9", "/", "sqrt"],
						["tan", "x^y", "C", "4", "5", "6", "*", "%"],
						["n!", "+/-", "D", "1", "2", "3", "-", "1/x"],
						["CE", "E", "F", "Clr", "0", ".", "+", "="],
					];
					let grid_y = 82;
					let btn_w = ((cr.w - 20) / 8).max(28);
					let btn_h = ((cr.h - grid_y - 10) / 5).max(24);
					if ry >= grid_y && rx >= 10 {
						let col = ((rx - 10) / btn_w) as usize;
						let row = ((ry - grid_y) / btn_h) as usize;
						if row < 5 && col < 8 {
							let tok = keys[row][col];
							if tok == "Clr" {
								self.windows[pos].calc.press_cmd("C");
							} else {
								self.windows[pos].calc.press_cmd(tok);
							}
						}
					}
				} else {
					let layout = compute_calc_layout(calc_ed, VariantRect::new(0, 0, cr.w.max(1), cr.h.max(1)));
					if layout.hit_test_chrome(rx, ry) == Some(IDC_HISTORY_TOGGLE) {
						self.windows[pos].calc.history_open = !self.windows[pos].calc.history_open;
					} else if self.windows[pos].calc.history_open {
						let panel = compute_calc_history_panel_layout(&layout, self.windows[pos].calc.history.len());
						match panel.hit_test(rx, ry) {
							HistoryPanelHit::Clear => {
								self.windows[pos].calc.history.clear();
							}
							HistoryPanelHit::Entry(idx) => {
								if let Some((_, res)) = self.windows[pos].calc.history.get(idx).cloned() {
									self.windows[pos].calc.display = res;
									self.windows[pos].calc.reset_on_digit = true;
								}
								self.windows[pos].calc.history_open = false;
							}
							HistoryPanelHit::InsidePanel => {}
							HistoryPanelHit::Outside => {
								self.windows[pos].calc.history_open = false;
							}
						}
					} else if let Some(btn) = layout.hit_test(rx, ry) {
						if let Some(cmd) = calc_cmd_for_control_id(btn.id) {
							self.windows[pos].calc.press_cmd(cmd);
						}
					}
				}
			}
			WasmAppKind::Paint => {
				let layout = compute_paint_layout(
					paint_edition_for(self.edition),
					VariantRect::new(0, 0, cr.w.max(1), cr.h.max(1)),
				);
				if layout.menu_or_tab_rect.contains_point(rx, ry) {
					if rx < 36 {
						self.open_context_menu(
							cr.x + 4,
							cr.y + layout.menu_or_tab_rect.bottom(),
							Some(win_id),
							vec![ContextMenuItem::item("&New\tCtrl+N", ContextAction::PaintNew)],
						);
					} else if rx < 74 {
						self.open_context_menu(
							cr.x + 38,
							cr.y + layout.menu_or_tab_rect.bottom(),
							Some(win_id),
							vec![
								ContextMenuItem::item("&Undo\tCtrl+Z", ContextAction::PaintUndo),
								ContextMenuItem::item("Clear Selection", ContextAction::PaintClearSelection).sep(),
							],
						);
					} else if rx < 122 {
						self.open_context_menu(
							cr.x + 76,
							cr.y + layout.menu_or_tab_rect.bottom(),
							Some(win_id),
							vec![
								ContextMenuItem::item("Flip &Horizontal", ContextAction::PaintFlipH),
								ContextMenuItem::item("Flip &Vertical", ContextAction::PaintFlipV),
								ContextMenuItem::item("&Invert Colors", ContextAction::PaintInvert).sep(),
								ContextMenuItem::item("&Clear Image", ContextAction::PaintClear),
							],
						);
					} else if rx < 176 {
						self.open_context_menu(
							cr.x + 124,
							cr.y + layout.menu_or_tab_rect.bottom(),
							Some(win_id),
							vec![
								ContextMenuItem::item("Swap Fg/Bg Colors", ContextAction::PaintSwapColors),
								ContextMenuItem::item("Reset Palette", ContextAction::PaintResetPalette),
							],
						);
					}
					return;
				}
				for sw in &layout.color_swatches {
					if sw.rect.contains_point(rx, ry) {
						if let Some(p) = self.windows[pos].paint.as_mut() {
							p.color_idx = sw.index as usize;
							p.fg_color = Rgba8::new(sw.color.r, sw.color.g, sw.color.b, 0xFF);
						}
						return;
					}
				}
				for slot in &layout.tool_slots {
					if slot.rect.contains_point(rx, ry) {
						if let Some(tool) = classic_id_to_paint_tool(slot.tool_id) {
							if let Some(p) = self.windows[pos].paint.as_mut() {
								p.tool = tool;
							}
						}
						return;
					}
				}
				let doc_r = layout.canvas_viewport_rect.inset(10, 10);
				if doc_r.contains_point(rx, ry) {
					self.painting_win = Some(win_id);
					let zoom = self.windows[pos].paint.as_ref().map(|p| p.zoom.max(1) as i32).unwrap_or(1);
					let px = (rx - doc_r.x) / zoom;
					let py = (ry - doc_r.y) / zoom;
					if let Some(p) = self.windows[pos].paint.as_mut() {
						p.begin_at(px, py);
					}
				}
			}
			WasmAppKind::RegEdit => {
				if let Some(reg) = self.windows[pos].ported_regedit.as_mut() {
					// If a value editor modal is open, route clicks to it first.
					if reg.active_modal.is_some() {
						let mw = 340.min(cr.w - 24).max(220);
						let mh = 168.min(cr.h - 24).max(130);
						let mx = (cr.w - mw) / 2;
						let my = (cr.h - mh) / 2;
						if ry >= my + mh - 32 && ry < my + mh - 6 {
							if rx >= mx + mw - 156 && rx < mx + mw - 88 {
								let _ = reg.commit_value_editor();
							} else if rx >= mx + mw - 80 && rx < mx + mw - 12 {
								reg.cancel_value_editor();
							}
						} else if ry >= my + 96 && ry < my + 116 {
							if let Some(modal) = reg.active_modal.as_mut() {
								if rx >= mx + 12 && rx < mx + 144 {
									let _ = modal.set_dword_base(DwordBase::Hexadecimal);
								} else if rx >= mx + 148 && rx < mx + mw - 12 {
									let _ = modal.set_dword_base(DwordBase::Decimal);
								}
							}
						}
						return;
					}
					let layout = reg.compute_layout(cr.w, cr.h);
					let tp = layout.tree_pane;
					let lp = layout.list_pane;
					if rx >= tp.x && rx < tp.x + tp.w && ry >= tp.y && ry < tp.y + tp.h {
						let row_idx = ((ry - tp.y - 4).max(0) / 18) as usize;
						let rows = reg.visible_tree_rows();
						if let Some(row) = rows.get(row_idx) {
							let box_x = tp.x + 6 + (row.depth as i32) * 14;
							if row.has_children && rx >= box_x - 2 && rx < box_x + 12 {
								let _ = reg.toggle_expand(&row.path);
							} else {
								let was_sel = row.selected;
								let _ = reg.select_key(&row.path);
								if was_sel && row.has_children {
									let _ = reg.toggle_expand(&row.path);
								}
							}
						}
					} else if rx >= lp.x && rx < lp.x + lp.w && ry >= lp.y + 20 && ry < lp.y + lp.h {
						let row_idx = ((ry - (lp.y + 22)).max(0) / 18) as usize;
						let rows = reg.visible_list_rows();
						if let Some(row) = rows.get(row_idx) {
							let was_sel = row.selected;
							let _ = reg.select_value(&row.raw_name);
							if was_sel {
								let _ = reg.open_value_editor(false);
							}
						}
					}
				}
			}
			WasmAppKind::DisplayProperties => {
				let act = self.windows[pos]
					.display_props
					.as_mut()
					.map(|dp| dp.handle_click(rx, ry, cr.w, cr.h))
					.unwrap_or(DisplayChangeAction::None);
				match act {
					DisplayChangeAction::Apply(snap) => {
						self.apply_display_snapshot(snap);
					}
					DisplayChangeAction::ApplyAndClose(snap) => {
						self.apply_display_snapshot(snap);
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					}
					DisplayChangeAction::Cancel => {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					}
					DisplayChangeAction::OpenSubDialog(_)
					| DisplayChangeAction::PreviewScreenSaver(_)
					| DisplayChangeAction::None => {}
				}
			}
			WasmAppKind::FolderOptions => {
				if ry >= 64 && ry < 92 {
					self.explorer_single_click = true;
				} else if ry >= 96 && ry < 124 {
					self.explorer_single_click = false;
				} else if ry >= cr.h - 38 {
					if rx >= cr.w - 168 && rx < cr.w - 92 {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					} else if rx >= cr.w - 86 {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					}
				}
			}
			WasmAppKind::RunDialog => {
				let outcome = self.windows[pos]
					.run_dlg
					.as_mut()
					.map(|rd| {
						rd.handle_event(
							RunDialogEvent::MouseDown { x: rx, y: ry },
							cr.w.max(1) as u32,
							cr.h.max(1) as u32,
						)
					})
					.unwrap_or(RunDialogOutcome::None);
				if let Some(input) = self.windows[pos].run_dlg.as_ref().map(|rd| rd.input.clone()) {
					self.windows[pos].input_buf = input;
				}
				match outcome {
					RunDialogOutcome::Execute(cmd) => {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
						if !cmd.trim().is_empty() {
							self.launch(cmd.trim());
						}
					}
					RunDialogOutcome::Cancelled => {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					}
					RunDialogOutcome::Redraw | RunDialogOutcome::None => {}
				}
			}
			WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
				let cell = cmd_cell_at(&self.windows[pos], cr, self.pointer_x, self.pointer_y);
				self.windows[pos].cmd_sel = Some((cell, cell));
				self.cmd_selecting_win = Some(win_id);
			}
			WasmAppKind::HelpAndSupport => {
				if let Some(hs) = self.windows[pos].help_support.as_mut() {
					hs.set_viewport(cr.w, cr.h);
					let _ = hs.handle_click(rx, ry);
				}
			}
			WasmAppKind::InternetExplorer => {
				if let Some(session) = self.windows[pos].browser.as_mut() {
					let act = iexplore_edge::handle_click(
						session,
						cr.w.max(1),
						cr.h.max(1),
						rx,
						ry,
					);
					if !matches!(act, BrowserAction::NoOp) {
						let tab_title = session.active_tab().title.clone();
						let app_title = session.edition.app_title();
						if !tab_title.is_empty() {
							self.windows[pos].title = format!("{} - {}", tab_title, app_title);
						}
					}
				}
			}
			WasmAppKind::WinVer => {
				let outcome = self.windows[pos]
					.winver_dlg
					.as_mut()
					.map(|wv| {
						wv.handle_event(
							WinverDialogEvent::MouseDown { x: rx, y: ry },
							cr.w.max(1) as u32,
							cr.h.max(1) as u32,
						)
					})
					.unwrap_or(WinverDialogOutcome::None);
				if outcome == WinverDialogOutcome::Closed {
					self.windows.remove(pos);
					self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
				}
			}
			WasmAppKind::MsDosExecutive => {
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
						self.launch_app(*target);
					}
				}
			}
			WasmAppKind::ProgramManager => {
				let active_group = self.windows[pos].progman_active_group % PROGMAN_GROUPS.len();
				let min_strip_y = (cr.h - 60).max(20);
				if ry >= min_strip_y {
					let mut slot = 0i32;
					for g_idx in 0..PROGMAN_GROUPS.len() {
						if g_idx == active_group {
							continue;
						}
						let gx = 16 + slot * 96;
						if rx >= gx && rx < gx + 84 {
							self.windows[pos].progman_active_group = g_idx;
							self.windows[pos].progman_selected_item = None;
							self.last_progman_click = None;
							self.dirty = true;
							return;
						}
						slot += 1;
					}
					return;
				}
				let mdi_x = 12;
				let mdi_y = 28;
				let mdi_w = (cr.w - 24).max(160);
				let mdi_h = (cr.h - 28 - 66).max(120);
				let inner_x = mdi_x + 5;
				let inner_y = mdi_y + 25;
				let inner_w = (mdi_w - 10).max(80);
				let inner_h = (mdi_h - 30).max(60);
				if rx >= inner_x && rx < inner_x + inner_w && ry >= inner_y && ry < inner_y + inner_h {
					let cols = ((inner_w - 16) / 76).max(1) as usize;
					let rel_x = rx - (inner_x + 8);
					let rel_y = ry - (inner_y + 8);
					if rel_x >= 0 && rel_y >= 0 {
						let col = (rel_x / 76) as usize;
						let row = (rel_y / 64) as usize;
						if col < cols {
							let idx = row * cols + col;
							let items = PROGMAN_GROUPS[active_group].items;
							if let Some(item) = items.get(idx) {
								let is_double = self
									.last_progman_click
									.map(|(pw, pi, pt)| {
										pw == win_id && pi == idx && (self.elapsed_ms - pt) <= 600.0
									})
									.unwrap_or(false);
								self.windows[pos].progman_selected_item = Some(idx);
								self.dirty = true;
								if is_double {
									self.last_progman_click = None;
									if let Some(hid) = item.host_app_id {
										self.enqueue_host_launch(hid);
									} else if item.label == "Read Me" {
										self.open_notepad_file("readme.txt");
									} else {
										self.launch_app(item.app);
									}
								} else {
									self.last_progman_click = Some((win_id, idx, self.elapsed_ms));
								}
								return;
							}
						}
					}
					self.windows[pos].progman_selected_item = None;
					self.last_progman_click = None;
					self.dirty = true;
				}
			}
			_ => {
				if let Some(recomp) = self.windows[pos].recomp_app.as_ref().cloned() {
					let changed = recomp
						.borrow_mut()
						.handle_click(rx, ry, cr.w.max(1) as u32, cr.h.max(1) as u32);
					if changed {
						self.windows[pos].invalidate_frame_cache();
						self.dirty = true;
					}
				}
			}
		}
	}

	fn paint_at_pointer(&mut self, win_id: u32) {
		let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
			return;
		};
		let bounds = self.effective_bounds(&self.windows[pos]);
		let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
		let cr = metrics.client_rect;
		let layout = compute_paint_layout(
			paint_edition_for(self.edition),
			VariantRect::new(0, 0, cr.w.max(1), cr.h.max(1)),
		);
		let doc_r = layout.canvas_viewport_rect.inset(10, 10);
		if let Some(p) = self.windows[pos].paint.as_mut() {
			let zoom = p.zoom.max(1) as i32;
			let max_x = (p.canvas_w as i32 - 1).max(0);
			let max_y = (p.canvas_h as i32 - 1).max(0);
			let px = ((self.pointer_x - cr.x - doc_r.x) / zoom).clamp(0, max_x);
			let py = ((self.pointer_y - cr.y - doc_r.y) / zoom).clamp(0, max_y);
			p.move_at(px, py);
			self.dirty = true;
		}
	}

	fn paint_finish_at_pointer(&mut self, win_id: u32) {
		let Some(pos) = self.windows.iter().position(|w| w.id == win_id) else {
			return;
		};
		let bounds = self.effective_bounds(&self.windows[pos]);
		let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
		let cr = metrics.client_rect;
		let layout = compute_paint_layout(
			paint_edition_for(self.edition),
			VariantRect::new(0, 0, cr.w.max(1), cr.h.max(1)),
		);
		let doc_r = layout.canvas_viewport_rect.inset(10, 10);
		let zoom = self.windows[pos].paint.as_ref().map(|p| p.zoom.max(1) as i32).unwrap_or(1);
		let px = (self.pointer_x - cr.x - doc_r.x) / zoom;
		let py = (self.pointer_y - cr.y - doc_r.y) / zoom;
		if let Some(p) = self.windows[pos].paint.as_mut() {
			p.finish_at(px.max(0), py.max(0));
			self.dirty = true;
		}
	}

	fn notepad_push_undo(&mut self, pos: usize) {
		let snap = (
			self.windows[pos].lines.clone(),
			self.windows[pos].cursor_row,
			self.windows[pos].cursor_col,
		);
		self.windows[pos].undo_stack.push(snap);
		if self.windows[pos].undo_stack.len() > 64 {
			self.windows[pos].undo_stack.remove(0);
		}
		if self.windows[pos].app == WasmAppKind::WordPad {
			let wp_snap = (
				self.windows[pos].lines.clone(),
				self.windows[pos].cursor_row,
				self.windows[pos].cursor_col,
				self.windows[pos].wordpad.line_formats.clone(),
				self.windows[pos].wordpad.current,
			);
			self.windows[pos].wordpad.undo_stack.push(wp_snap);
			if self.windows[pos].wordpad.undo_stack.len() > 64 {
				self.windows[pos].wordpad.undo_stack.remove(0);
			}
		}
	}

	fn notepad_undo(&mut self, pos: usize) {
		if self.windows[pos].app == WasmAppKind::WordPad {
			if let Some((lines, row, col, fmts, cur)) = self.windows[pos].wordpad.undo_stack.pop() {
				self.windows[pos].lines = if lines.is_empty() { vec![String::new()] } else { lines };
				self.windows[pos].cursor_row = row.min(self.windows[pos].lines.len() - 1);
				self.windows[pos].cursor_col = col.min(self.windows[pos].lines[self.windows[pos].cursor_row].len());
				self.windows[pos].wordpad.line_formats = fmts;
				self.windows[pos].wordpad.current = cur;
				self.windows[pos].select_all = false;
				self.dirty = true;
				return;
			}
		}
		if let Some((lines, row, col)) = self.windows[pos].undo_stack.pop() {
			self.windows[pos].lines = if lines.is_empty() { vec![String::new()] } else { lines };
			self.windows[pos].cursor_row = row.min(self.windows[pos].lines.len() - 1);
			self.windows[pos].cursor_col = col.min(self.windows[pos].lines[self.windows[pos].cursor_row].len());
			self.windows[pos].select_all = false;
			self.dirty = true;
		}
	}

	fn notepad_copy(&mut self, pos: usize) {
		let w = &self.windows[pos];
		if w.select_all {
			self.clipboard = w.lines.join("\n");
		} else if let Some(line) = w.lines.get(w.cursor_row) {
			self.clipboard = line.clone();
		}
	}

	fn notepad_cut(&mut self, pos: usize) {
		self.notepad_copy(pos);
		self.notepad_push_undo(pos);
		let w = &mut self.windows[pos];
		if w.select_all {
			w.lines = vec![String::new()];
			w.cursor_row = 0;
			w.cursor_col = 0;
			w.select_all = false;
		} else if w.cursor_row < w.lines.len() {
			w.lines[w.cursor_row].clear();
			w.cursor_col = 0;
		}
		self.dirty = true;
	}

	fn notepad_delete(&mut self, pos: usize) {
		self.notepad_push_undo(pos);
		let w = &mut self.windows[pos];
		if w.lines.is_empty() {
			w.lines.push(String::new());
		}
		if w.select_all {
			w.lines = vec![String::new()];
			w.cursor_row = 0;
			w.cursor_col = 0;
			w.select_all = false;
			self.dirty = true;
			return;
		}
		let r = w.cursor_row.min(w.lines.len() - 1);
		let c = w.cursor_col.min(w.lines[r].len());
		if c < w.lines[r].len() {
			w.lines[r].remove(c);
		} else if r + 1 < w.lines.len() {
			let next = w.lines.remove(r + 1);
			w.lines[r].push_str(&next);
		}
		self.dirty = true;
	}

	fn notepad_paste(&mut self, pos: usize) {
		if self.clipboard.is_empty() {
			return;
		}
		let clip = self.clipboard.clone();
		self.notepad_push_undo(pos);
		let w = &mut self.windows[pos];
		if w.select_all || w.lines.is_empty() {
			w.lines = vec![String::new()];
			w.cursor_row = 0;
			w.cursor_col = 0;
			w.select_all = false;
		}
		let mut r = w.cursor_row.min(w.lines.len() - 1);
		let mut c = w.cursor_col.min(w.lines[r].len());
		let parts: Vec<&str> = clip.split('\n').collect();
		if parts.len() == 1 {
			w.lines[r].insert_str(c, parts[0]);
			c += parts[0].len();
		} else {
			let tail = w.lines[r].split_off(c);
			w.lines[r].push_str(parts[0]);
			for mid in &parts[1..parts.len() - 1] {
				r += 1;
				w.lines.insert(r, (*mid).to_string());
			}
			let last = parts[parts.len() - 1];
			r += 1;
			let mut new_line = last.to_string();
			new_line.push_str(&tail);
			w.lines.insert(r, new_line);
			c = last.len();
		}
		w.cursor_row = r;
		w.cursor_col = c;
		self.dirty = true;
	}

	fn execute_cmd_line(&mut self, pos: usize, app: WasmAppKind, line: String) {
		let trimmed = line.trim().to_string();
		let cwd = self.windows[pos].cmd_cwd.clone();
		let prompt = if app == WasmAppKind::PowerShell {
			format!("PS {}> {}", cwd, line)
		} else {
			format!("{}>{}", cwd, line)
		};

		if !trimmed.is_empty() {
			if self.windows[pos].cmd_history.last().map(|s| s != &trimmed).unwrap_or(true) {
				self.windows[pos].cmd_history.push(trimmed.clone());
			}
			self.windows[pos].cmd_history_idx = None;
		}

		let mut parts = trimmed.split_whitespace();
		let verb = parts.next().unwrap_or("").to_ascii_lowercase();
		let rest = if trimmed.len() > verb.len() {
			trimmed[verb.len()..].trim()
		} else {
			""
		};

		if verb == "cls" || verb == "clear" || verb == "clear-host" {
			self.windows[pos].lines.clear();
			self.windows[pos].cmd_scroll = 0;
			self.windows[pos].cmd_auto_scroll = true;
			self.dirty = true;
			return;
		}
		if verb == "exit" {
			self.windows.remove(pos);
			self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
			self.dirty = true;
			return;
		}

		let mut out_lines = vec![prompt];
		let mut spawn_app: Option<WasmAppKind> = None;
		let mut kill_target: Option<(bool, String)> = None;

		if !trimmed.is_empty() {
			match verb.as_str() {
				"color" => {
					if rest.is_empty() {
						self.windows[pos].cmd_bg = 0x000000;
						self.windows[pos].cmd_fg = 0xC0C0C0;
					} else if rest == "/?" {
						out_lines.push("Sets the default console foreground and background colors.".to_string());
						out_lines.push("COLOR [attr]  (two hex digits: first=bg, second=fg, 0-F)".to_string());
					} else {
						let bytes = rest.as_bytes();
						let hex = |b: u8| -> Option<u8> {
							match b {
								b'0'..=b'9' => Some(b - b'0'),
								b'a'..=b'f' => Some(b - b'a' + 10),
								b'A'..=b'F' => Some(b - b'A' + 10),
								_ => None,
							}
						};
						if bytes.len() == 1 {
							if let Some(fg) = hex(bytes[0]) {
								if fg != 0 {
									self.windows[pos].cmd_bg = vga_color_rgb(0);
									self.windows[pos].cmd_fg = vga_color_rgb(fg);
								}
							}
						} else if bytes.len() == 2 {
							if let (Some(bg), Some(fg)) = (hex(bytes[0]), hex(bytes[1])) {
								if bg != fg {
									self.windows[pos].cmd_bg = vga_color_rgb(bg);
									self.windows[pos].cmd_fg = vga_color_rgb(fg);
								}
							}
						}
					}
				}
				"title" => {
					let new_title = if rest.is_empty() {
						"Command Prompt".to_string()
					} else {
						rest.to_string()
					};
					self.windows[pos].title = new_title;
				}
				"ver" => {
					let (maj, min, build) = effective_version_tuple(self.edition, self.sub_edition);
					out_lines.push(String::new());
					out_lines.push(format!(
						"{} [Version {}.{}.{}]",
						self.effective_edition_name(),
						maj,
						min,
						build
					));
				}
				"help" => {
					out_lines.push("CD        Displays the name of or changes the current directory.".to_string());
					out_lines.push("CLS       Clears the screen.".to_string());
					out_lines.push("COLOR     Sets the default console foreground and background colors.".to_string());
					out_lines.push("DIR       Displays a list of files and subdirectories in a directory.".to_string());
					out_lines.push("ECHO      Displays messages, or turns command echoing on or off.".to_string());
					out_lines.push("EXIT      Quits the CMD.EXE program.".to_string());
					out_lines.push("IPCONFIG  Displays IP network configuration.".to_string());
					out_lines.push("PING      Tests reachability of a network host.".to_string());
					out_lines.push("SET       Displays environment variables.".to_string());
					out_lines.push("START     Starts a separate window to run a specified program.".to_string());
					out_lines.push("TASKKILL  Terminates tasks by process id (PID) or image name.".to_string());
					out_lines.push("TASKLIST  Displays all currently running tasks.".to_string());
					out_lines.push("TITLE     Sets the window title for a CMD.EXE session.".to_string());
					out_lines.push("TREE      Graphically displays the directory structure.".to_string());
					out_lines.push("VER       Displays the Windows version.".to_string());
				}
				"echo" | "echo." | "write-output" => {
					if verb == "echo." {
						out_lines.push(String::new());
					} else if rest.is_empty() {
						out_lines.push("ECHO is on.".to_string());
					} else {
						out_lines.push(rest.trim_matches('"').trim_matches('\'').to_string());
					}
				}
				"hostname" => {
					out_lines.push("WINDOWS-PC".to_string());
				}
				"pwd" | "get-location" => {
					out_lines.push(String::new());
					out_lines.push("Path".to_string());
					out_lines.push("----".to_string());
					out_lines.push(cwd.clone());
				}
				"type" | "cat" | "get-content" => {
					if rest.is_empty() {
						out_lines.push("The syntax of the command is incorrect.".to_string());
					} else {
						let fname = rest.trim_matches('"').trim_matches('\'');
						for l in self.virtual_file_lines(fname) {
							out_lines.push(l);
						}
					}
				}
				"systeminfo" => {
					let (maj, min, build) = effective_version_tuple(self.edition, self.sub_edition);
					out_lines.push("Host Name:                 WINDOWS-PC".to_string());
					out_lines.push(format!("OS Name:                   {}", self.effective_edition_name()));
					out_lines.push(format!("OS Version:                {}.{}.{} N/A Build {}", maj, min, build, build));
					out_lines.push("OS Manufacturer:           Microsoft Corporation".to_string());
					out_lines.push(format!("Registered Owner:          {}", DEFAULT_USER_NAME));
					out_lines.push("System Type:               x64-based PC".to_string());
					out_lines.push("Total Physical Memory:     8,192 MB".to_string());
				}
				"cd" | "chdir" => {
					if rest.is_empty() {
						out_lines.push(cwd.clone());
					} else if rest == "\\" || rest == "/" {
						self.windows[pos].cmd_cwd = "C:\\".to_string();
					} else if rest == ".." {
						let trimmed_cwd = cwd.trim_end_matches('\\');
						if let Some(slash) = trimmed_cwd.rfind('\\') {
							let parent = &trimmed_cwd[..slash];
							self.windows[pos].cmd_cwd = if parent.ends_with(':') {
								format!("{parent}\\")
							} else {
								parent.to_string()
							};
						}
					} else if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
						self.windows[pos].cmd_cwd = rest.replace('/', "\\");
					} else {
						let base = cwd.trim_end_matches('\\');
						self.windows[pos].cmd_cwd = format!("{}\\{}", base, rest.replace('/', "\\"));
					}
				}
				"dir" | "ls" | "get-childitem" => {
					let target_dir = if rest.is_empty() {
						cwd.clone()
					} else {
						rest.replace('/', "\\")
					};
					out_lines.push(" Volume in drive C has no label.".to_string());
					out_lines.push(" Volume Serial Number is 4E2A-91C0".to_string());
					out_lines.push(String::new());
					out_lines.push(format!(" Directory of {}", target_dir));
					out_lines.push(String::new());
					let lower_dir = target_dir.to_ascii_lowercase();
					if lower_dir.contains("system32") {
						out_lines.push("12/13/2026  09:00 AM    <DIR>          .".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          ..".to_string());
						out_lines.push("12/13/2026  09:00 AM           345,088 cmd.exe".to_string());
						out_lines.push("12/13/2026  09:00 AM         1,124,352 kernel32.dll".to_string());
						out_lines.push("12/13/2026  09:00 AM         1,458,176 ntdll.dll".to_string());
						out_lines.push("12/13/2026  09:00 AM           214,528 notepad.exe".to_string());
						out_lines.push("12/13/2026  09:00 AM           852,992 taskmgr.exe".to_string());
						out_lines.push("               5 File(s)      3,995,136 bytes".to_string());
						out_lines.push("               2 Dir(s)  12,418,220,032 bytes free".to_string());
					} else if lower_dir.contains("windows") {
						out_lines.push("12/13/2026  09:00 AM    <DIR>          .".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          ..".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          System32".to_string());
						out_lines.push("12/13/2026  09:00 AM         2,871,808 explorer.exe".to_string());
						out_lines.push("12/13/2026  09:00 AM           214,528 notepad.exe".to_string());
						out_lines.push("12/13/2026  09:00 AM               512 win.ini".to_string());
						out_lines.push("               3 File(s)      3,086,848 bytes".to_string());
						out_lines.push("               3 Dir(s)  12,418,220,032 bytes free".to_string());
					} else {
						out_lines.push("12/13/2026  09:00 AM    <DIR>          .".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          ..".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          Desktop".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          Documents".to_string());
						out_lines.push("12/13/2026  09:00 AM    <DIR>          Downloads".to_string());
						out_lines.push("12/13/2026  09:00 AM             1,024 readme.txt".to_string());
						out_lines.push("               1 File(s)          1,024 bytes".to_string());
						out_lines.push("               5 Dir(s)  12,418,220,032 bytes free".to_string());
					}
				}
				"whoami" => {
					out_lines.push("windows-pc\\darcy reed".to_string());
				}
				"set" => {
					out_lines.push("COMPUTERNAME=WINDOWS-PC".to_string());
					out_lines.push("OS=Windows_NT".to_string());
					out_lines.push("PATH=C:\\Windows\\System32;C:\\Windows".to_string());
					out_lines.push("PROMPT=$P$G".to_string());
					out_lines.push("SYSTEMROOT=C:\\Windows".to_string());
					out_lines.push(format!("USERNAME={}", DEFAULT_USER_NAME));
					out_lines.push(format!("USERPROFILE={}", user_profile_dir(self.edition)));
					out_lines.push("WINDIR=C:\\Windows".to_string());
				}
				"tasklist" | "ps" | "get-process" => {
					out_lines.push("Image Name                     PID Session Name     Mem Usage".to_string());
					out_lines.push("========================= ======== ================ =========".to_string());
					out_lines.push("System Idle Process              0 Services              24 K".to_string());
					out_lines.push("System                           4 Services             268 K".to_string());
					out_lines.push("explorer.exe                  1024 Console           36,480 K".to_string());
					for w in &self.windows {
						let pid = 1200 + w.id * 16;
						out_lines.push(format!("{:<25} {:>8} Console           6,420 K", w.exe, pid));
					}
				}
				"taskkill" => {
					let tokens: Vec<&str> = rest.split_whitespace().collect();
					let mut i = 0;
					while i < tokens.len() {
						if tokens[i].eq_ignore_ascii_case("/IM") && i + 1 < tokens.len() {
							kill_target = Some((false, tokens[i + 1].to_string()));
							break;
						}
						if tokens[i].eq_ignore_ascii_case("/PID") && i + 1 < tokens.len() {
							kill_target = Some((true, tokens[i + 1].to_string()));
							break;
						}
						i += 1;
					}
					if kill_target.is_none() {
						out_lines.push("ERROR: Invalid syntax. Usage: TASKKILL /IM <name> | /PID <pid>".to_string());
					}
				}
				"ipconfig" => {
					out_lines.push(String::new());
					out_lines.push("Windows IP Configuration".to_string());
					out_lines.push(String::new());
					out_lines.push("Ethernet adapter Local Area Connection:".to_string());
					out_lines.push("   IPv4 Address. . . . . . . . . . . : 192.168.1.42".to_string());
					out_lines.push("   Subnet Mask . . . . . . . . . . . : 255.255.255.0".to_string());
					out_lines.push("   Default Gateway . . . . . . . . . : 192.168.1.1".to_string());
				}
				"ping" => {
					let host = if rest.is_empty() { "127.0.0.1" } else { rest };
					out_lines.push(format!("Pinging {} with 32 bytes of data:", host));
					for _ in 0..4 {
						out_lines.push(format!("Reply from {}: bytes=32 time<1ms TTL=128", host));
					}
					out_lines.push(format!("Ping statistics for {}: Packets: Sent = 4, Received = 4, Lost = 0 (0% loss)", host));
				}
				"tree" => {
					out_lines.push(format!("Folder PATH listing for {}", cwd));
					out_lines.push("C:.".to_string());
					out_lines.push("|---Desktop".to_string());
					out_lines.push("|---Documents".to_string());
					out_lines.push("|---Downloads".to_string());
					out_lines.push("\\---Windows".to_string());
					out_lines.push("    \\---System32".to_string());
				}
				"fastfetch" | "fastfetch.exe" | "top" | "top.exe" | "btop" | "btop.exe" | "btop++" => {
					let cli_ed = cli_tools_edition_for(self.edition);
					let mut specs = VmSpecs::for_edition(cli_ed);
					specs.display_width = self.width;
					specs.display_height = self.height;
					specs.uptime_secs = (self.elapsed_ms / 1000.0) as u64 + 60;
					specs.shell = if app == WasmAppKind::PowerShell {
						"PowerShell 7.4".to_string()
					} else {
						cli_ed.default_shell().to_string()
					};
					let mut snapshot = SystemTelemetrySnapshot::default_windows_vm(cli_ed);
					snapshot.uptime_secs = specs.uptime_secs;
					snapshot.clock_hms = (
						self.clock_hour as u8,
						self.clock_minute as u8,
						((self.elapsed_ms / 1000.0) as u64 % 60) as u8,
					);
					for win in &self.windows {
						snapshot.processes.push(ProcessSample {
							pid: 1200 + win.id * 16,
							ppid: 488,
							user: "darcy".to_string(),
							priority: 8,
							nice: 0,
							virt_kib: 65_536,
							res_kib: 18_432,
							shr_kib: 6_144,
							state: if self.active_win_id == Some(win.id) {
								ProcessState::Running
							} else {
								ProcessState::Sleeping
							},
							cpu_pct: if self.active_win_id == Some(win.id) { 2.4 } else { 0.3 },
							mem_pct: 0.4,
							cpu_time_cs: 320 + (win.id as u64 * 45),
							threads: 4,
							command: win.exe.clone(),
						});
					}
					let args: Vec<&str> = rest.split_whitespace().collect();
					if let Some(tool_out) =
						cli_sys_tools::dispatch_cli_tool(&verb, &args, &specs, &mut snapshot)
					{
						out_lines.extend(tool_out.plain_lines);
					}
				}
				"bash" | "bash.exe" | "sh" | "sh.exe" => {
					let script = parse_bash_cli_script(rest);
					if script.is_empty() {
						out_lines.push("GNU bash, version 5.2 (vibeOS) - usage: bash -c \"<command>\"".to_string());
					} else {
						let res = self.bash_session.exec(script);
						for l in res.stdout.replace("\r\n", "\n").lines() {
							out_lines.push(l.to_string());
						}
						for l in res.stderr.replace("\r\n", "\n").lines() {
							if !l.is_empty() {
								out_lines.push(l.to_string());
							}
						}
					}
				}
				"start" => {
					let target_tok = rest.split_whitespace().next().unwrap_or("");
					if let Some(target_app) = WasmAppKind::from_command_name(target_tok) {
						spawn_app = Some(target_app);
					} else if target_tok.is_empty() {
						spawn_app = Some(WasmAppKind::CmdPrompt);
					} else {
						out_lines.push(format!("Windows cannot find '{}'.", target_tok));
					}
				}
				_ => {
					if let Some(target_app) = WasmAppKind::from_command_name(&verb) {
						spawn_app = Some(target_app);
					} else if app == WasmAppKind::PowerShell {
						let res = run_powershell(&mut self.ps_env, &["-Command", &trimmed]);
						for l in res.stdout.replace("\r\n", "\n").split('\n') {
							if !l.is_empty() && l.trim() != trimmed {
								out_lines.push(l.to_string());
							}
						}
						for l in res.stderr.replace("\r\n", "\n").split('\n') {
							if !l.is_empty() {
								out_lines.push(l.to_string());
							}
						}
					} else {
						let batch_path = format!("{}\\interactive.cmd", user_profile_dir(self.edition));
						let silent_script = format!("@echo off\r\n{}", trimmed);
						let res = self.cmd.run_batch(&silent_script, &batch_path, &[]);
						let echo_match = format!("{}>{}", cwd, trimmed);
						for l in res.stdout.replace("\r\n", "\n").split('\n') {
							let lt = l.trim();
							if lt.is_empty()
								|| lt.eq_ignore_ascii_case("@echo off")
								|| lt == trimmed
								|| lt.eq_ignore_ascii_case(&echo_match)
							{
								continue;
							}
							out_lines.push(l.to_string());
						}
						for l in res.stderr.replace("\r\n", "\n").split('\n') {
							if !l.is_empty() {
								out_lines.push(l.to_string());
							}
						}
					}
				}
			}
		}

		if let Some((by_pid, target)) = kill_target {
			let mut killed = Vec::new();
			if by_pid {
				if let Ok(pid) = target.parse::<u32>() {
					self.windows.retain(|w| {
						let w_pid = 1200 + w.id * 16;
						if w_pid == pid {
							killed.push((w.exe.clone(), w_pid));
							false
						} else {
							true
						}
					});
				}
			} else {
				let want = target.to_ascii_lowercase();
				let want_exe = if want.ends_with(".exe") { want } else { format!("{want}.exe") };
				self.windows.retain(|w| {
					if w.exe.to_ascii_lowercase() == want_exe {
						killed.push((w.exe.clone(), 1200 + w.id * 16));
						false
					} else {
						true
					}
				});
			}
			if killed.is_empty() {
				out_lines.push(format!("ERROR: The process \"{}\" not found.", target));
			} else {
				for (exe, pid) in killed {
					out_lines.push(format!(
						"SUCCESS: The process \"{}\" with PID {} has been terminated.",
						exe, pid
					));
				}
			}
		}

		// Re-locate CMD window in case TASKKILL removed other windows or itself.
		if let Some(cmd_win) = self.windows.iter_mut().find(|w| w.app == app && self.active_win_id == Some(w.id)) {
			cmd_win.lines.extend(out_lines);
			if cmd_win.lines.len() > 400 {
				let drain = cmd_win.lines.len() - 400;
				cmd_win.lines.drain(0..drain);
			}
			cmd_win.cmd_auto_scroll = true;
		} else {
			self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
		}

		if let Some(target_app) = spawn_app {
			self.launch_app(target_app);
		}
		self.dirty = true;
	}

	pub fn handle_key(&mut self, scancode: u32, pressed: bool) -> bool {
		let code = scancode & 0xFF;
		if code == 0x2A || code == 0x36 {
			self.shift_held = pressed;
			return false;
		}
		if code == 0x1D {
			self.ctrl_held = pressed;
			return false;
		}
		if code == 0x38 {
			self.alt_held = pressed;
			if !pressed {
				if let Some(st) = self.alt_tab_state.take() {
					if let Some(&target_id) = st.window_ids.get(st.selected_idx) {
						if let Some(pos) = self.windows.iter().position(|w| w.id == target_id) {
							let mut win = self.windows.remove(pos);
							win.minimized = false;
							self.windows.push(win);
							self.active_win_id = Some(target_id);
						}
					}
					self.dirty = true;
					return true;
				}
			}
			return false;
		}
		if scancode == 0xE05B || scancode == 0xE05C || code == 0x5B || code == 0x5C {
			self.win_held = pressed;
			if pressed && taskbar_height_for(self.edition) > 0 {
				let next = !self.start_open;
				self.close_start_menu();
				self.set_start_open(next);
				self.context_menu = None;
				self.open_menubar = None;
				self.alt_tab_state = None;
				self.active_flyout = TrayFlyout::None;
				self.dirty = true;
				return true;
			}
			return false;
		}
		if !pressed {
			if !self.has_active_overlay() && !self.rename_editor.is_active() {
				if let Some(active_id) = self.active_win_id {
					if self.windows.iter().any(|w| w.id == active_id && !w.minimized) {
						self.emit_exe_key_event(active_id, scancode, false);
					}
				}
			}
			return false;
		}

		if self.active_file_dialog.is_some() || self.active_font_dialog.is_some() {
			return self.handle_modal_dialog_key(code);
		}

		if self.rename_editor.is_active() {
			let mods = RenameKeyModifiers {
				ctrl: self.ctrl_held,
				shift: self.shift_held,
				alt: self.alt_held,
			};
			let outcome = if self.ctrl_held && !self.alt_held {
				match code {
					0x1E => self.rename_editor.on_key_down(VK_A, mods),
					0x2E => self.rename_editor.on_key_down(VK_C, mods),
					0x2D => self.rename_editor.on_key_down(VK_X, mods),
					0x2F => {
						self.rename_editor.set_clipboard(&self.clipboard);
						self.rename_editor.on_key_down(VK_V, mods)
					}
					_ => RenameOutcome::Active,
				}
			} else {
				match code {
					0x1C => self.rename_editor.on_key_down(VK_RETURN, mods),
					0x01 => self.rename_editor.on_key_down(VK_ESCAPE, mods),
					0x0E => self.rename_editor.on_key_down(VK_BACK, mods),
					0x53 => self.rename_editor.on_key_down(VK_DELETE, mods),
					0x4B => self.rename_editor.on_key_down(VK_LEFT, mods),
					0x4D => self.rename_editor.on_key_down(VK_RIGHT, mods),
					0x47 => self.rename_editor.on_key_down(VK_HOME, mods),
					0x4F => self.rename_editor.on_key_down(VK_END, mods),
					_ => {
						if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
							self.rename_editor.on_char(ch)
						} else {
							RenameOutcome::Active
						}
					}
				}
			};
			self.apply_rename_outcome(outcome);
			return true;
		}

		if code == 0x3B && !self.ctrl_held && !self.alt_held && !self.win_held {
			self.close_start_menu();
			self.context_menu = None;
			self.launch_app(WasmAppKind::HelpAndSupport);
			return true;
		}

		if self.win_held && code == 0x13 {
			self.close_start_menu();
			self.context_menu = None;
			self.launch_app(WasmAppKind::RunDialog);
			return true;
		}

		if self.win_held && code == 0x1F {
			if matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
				if self.search_open {
					self.close_start_menu();
					self.close_search_flyout();
				} else {
					self.open_search_flyout();
				}
				self.dirty = true;
				return true;
			}
		}

		if self.win_held && code == 0x0F {
			if matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
				self.toggle_task_view();
				self.dirty = true;
				return true;
			}
		}

		if self.shutdown_dialog_open {
			match code {
				0x01 => {
					self.shutdown_dialog_open = false;
					self.dirty = true;
					return true;
				}
				0x1C => {
					self.shutdown_dialog_open = false;
					self.windows.clear();
					self.active_win_id = None;
					self.dirty = true;
					return true;
				}
				_ => return true,
			}
		}

		if self.find_replace_dialog.is_some() {
			match code {
				0x01 => {
					self.find_replace_dialog = None;
					self.dirty = true;
					return true;
				}
				0x0F => {
					if let Some(d) = self.find_replace_dialog.as_mut() {
						if d.replace_mode {
							d.active_field = if d.active_field == 0 { 1 } else { 0 };
						}
					}
					self.dirty = true;
					return true;
				}
				0x1C => {
					let is_replace = self
						.find_replace_dialog
						.as_ref()
						.map(|d| d.replace_mode && d.active_field == 1)
						.unwrap_or(false);
					if is_replace {
						self.execute_replace_current();
					} else {
						self.execute_find_next();
					}
					return true;
				}
				0x0E => {
					if let Some(d) = self.find_replace_dialog.as_mut() {
						if d.active_field == 1 && d.replace_mode {
							d.replace_text.pop();
						} else {
							d.find_query.pop();
						}
					}
					self.dirty = true;
					return true;
				}
				_ => {
					if !self.ctrl_held && !self.alt_held {
						if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
							if let Some(d) = self.find_replace_dialog.as_mut() {
								if d.active_field == 1 && d.replace_mode {
									d.replace_text.push(ch);
								} else {
									d.find_query.push(ch);
								}
							}
							self.dirty = true;
							return true;
						}
					}
					return true;
				}
			}
		}

		if self.alt_held && code == 0x0F {
			// Alt+Tab window switcher overlay.
			if let Some(st) = self.alt_tab_state.as_mut() {
				if !st.window_ids.is_empty() {
					let len = st.window_ids.len();
					st.selected_idx = if self.shift_held {
						if st.selected_idx == 0 { len - 1 } else { st.selected_idx - 1 }
					} else {
						(st.selected_idx + 1) % len
					};
				}
			} else {
				let ids: Vec<u32> = self.windows.iter().rev().map(|w| w.id).collect();
				if !ids.is_empty() {
					let sel = if ids.len() > 1 {
						if self.shift_held { ids.len() - 1 } else { 1 }
					} else {
						0
					};
					self.alt_tab_state = Some(AltTabState {
						window_ids: ids,
						selected_idx: sel,
					});
				}
			}
			self.context_menu = None;
			self.open_menubar = None;
			self.close_start_menu();
			self.dirty = true;
			return true;
		}

		if self.alt_held && code == 0x39 {
			// Alt+Space: open active window System Menu.
			if let Some(active_id) = self.active_win_id {
				if let Some(win) = self.windows.iter().find(|w| w.id == active_id && !w.minimized).cloned() {
					let bounds = self.effective_bounds(&win);
					let metrics = self.window_chrome_metrics(bounds, win.maximized);
					self.open_menubar = None;
					self.open_system_menu(active_id, bounds.x + 4, bounds.y + metrics.titlebar_height);
					return true;
				}
			}
			return false;
		}

		if self.alt_held && code == 0x3E {
			// Alt+F4: close active window, or open Shut Down dialog if no window is active.
			if let Some(active_id) = self.active_win_id {
				if self.windows.iter().any(|w| w.id == active_id && !w.minimized) {
					self.close_window_by_id(active_id);
					if self.open_menubar.map(|m| m.win_id == active_id).unwrap_or(false) {
						self.open_menubar = None;
					}
					self.context_menu = None;
					self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
					self.dirty = true;
					return true;
				}
			}
			self.shutdown_dialog_open = true;
			self.context_menu = None;
			self.open_menubar = None;
			self.close_start_menu();
			self.dirty = true;
			return true;
		}

		if code == 0x44 && !self.ctrl_held && !self.alt_held && !self.win_held {
			// F10: toggle/activate active window's menu bar.
			if self.open_menubar.is_some() {
				self.open_menubar = None;
				self.dirty = true;
				return true;
			}
			if let Some(active_id) = self.active_win_id {
				if let Some(win) = self.windows.iter().find(|w| w.id == active_id && !w.minimized) {
					if window_menubar_height(win.app, self.edition) > 0
						&& !window_menubar_headers(win.app, self.edition).is_empty()
					{
						self.context_menu = None;
						self.close_start_menu();
						self.open_menubar = Some(MenuBarOpenState {
							win_id: active_id,
							menu_idx: 0,
							selected_item: Some(0),
						});
						self.dirty = true;
						return true;
					}
				}
			}
		}

		if code == 0x01 {
			if self.alt_tab_state.is_some() {
				self.alt_tab_state = None;
				self.dirty = true;
				return true;
			}
			if self.open_menubar.is_some() {
				self.open_menubar = None;
				self.dirty = true;
				return true;
			}
			if let Some(cm) = self.context_menu.as_mut() {
				if cm.open_submenu.is_some() {
					cm.open_submenu = None;
					cm.sub_selected_item = None;
				} else {
					self.context_menu = None;
				}
				self.dirty = true;
				return true;
			}
			if self.active_flyout != TrayFlyout::None {
				self.active_flyout = TrayFlyout::None;
				self.network_flyout.open = false;
				self.dirty = true;
				return true;
			}
			if self.profile_menu.open {
				self.profile_menu.close_menu();
				self.dirty = true;
				return true;
			}
			if self.task_view_open {
				self.task_view_open = false;
				self.dirty = true;
				return true;
			}
			if self.search_open {
				self.close_search_flyout();
				self.dirty = true;
				return true;
			}
			if self.start_open {
				if self.start_category.is_some() {
					self.start_category = None;
				} else {
					self.close_start_menu();
				}
				self.dirty = true;
				return true;
			}
			if let Some(id) = self.active_win_id {
				if let Some(pos) = self.windows.iter().position(|w| w.id == id && !w.minimized) {
					match self.windows[pos].app {
						WasmAppKind::RunDialog | WasmAppKind::WinVer => {
							self.close_window_at(pos);
							self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
							self.dirty = true;
							return true;
						}
						WasmAppKind::Calculator => {
							self.windows[pos].calc.press('C');
							self.dirty = true;
							return true;
						}
						_ => {}
					}
				}
			}
			return false;
		}

		if let Some(mut cm) = self.context_menu.clone() {
			match code {
				0x48 => {
					// Up arrow in context menu or open submenu.
					if let Some(sub_idx) = cm.open_submenu {
						let len = cm.items.get(sub_idx).map(|i| i.submenu.len()).unwrap_or(0);
						if len > 0 {
							cm.sub_selected_item = Some(match cm.sub_selected_item {
								None | Some(0) => len - 1,
								Some(i) => i - 1,
							});
						}
					} else if !cm.items.is_empty() {
						let len = cm.items.len();
						cm.selected_item = Some(match cm.selected_item {
							None | Some(0) => len - 1,
							Some(i) => i - 1,
						});
					}
					self.context_menu = Some(cm);
					self.dirty = true;
					return true;
				}
				0x50 => {
					// Down arrow in context menu or open submenu.
					if let Some(sub_idx) = cm.open_submenu {
						let len = cm.items.get(sub_idx).map(|i| i.submenu.len()).unwrap_or(0);
						if len > 0 {
							cm.sub_selected_item = Some(match cm.sub_selected_item {
								None => 0,
								Some(i) => (i + 1) % len,
							});
						}
					} else if !cm.items.is_empty() {
						let len = cm.items.len();
						cm.selected_item = Some(match cm.selected_item {
							None => 0,
							Some(i) => (i + 1) % len,
						});
					}
					self.context_menu = Some(cm);
					self.dirty = true;
					return true;
				}
				0x4D => {
					// Right arrow: open submenu if selected item has one.
					if let Some(sel) = cm.selected_item {
						if let Some(it) = cm.items.get(sel) {
							if it.enabled && !it.submenu.is_empty() {
								cm.open_submenu = Some(sel);
								cm.sub_selected_item = Some(0);
								self.context_menu = Some(cm);
								self.dirty = true;
							}
						}
					}
					return true;
				}
				0x4B => {
					// Left arrow: close submenu.
					if cm.open_submenu.is_some() {
						cm.open_submenu = None;
						cm.sub_selected_item = None;
						self.context_menu = Some(cm);
						self.dirty = true;
					}
					return true;
				}
				0x1C => {
					// Enter: invoke highlighted item (in submenu or main menu).
					if let Some(sub_idx) = cm.open_submenu {
						let c_idx = cm.sub_selected_item.unwrap_or(0);
						if let Some(sub_item) = cm.items.get(sub_idx).and_then(|p| p.submenu.get(c_idx)) {
							if sub_item.enabled {
								self.context_menu = None;
								self.dirty = true;
								self.execute_context_action(sub_item.action, cm.target_win_id);
							}
						}
						return true;
					}
					let idx = cm.selected_item.unwrap_or(0);
					if let Some(item) = cm.items.get(idx) {
						if !item.enabled {
							return true;
						}
						if !item.submenu.is_empty() {
							cm.open_submenu = Some(idx);
							cm.sub_selected_item = Some(0);
							self.context_menu = Some(cm);
							self.dirty = true;
							return true;
						}
						self.context_menu = None;
						self.dirty = true;
						self.execute_context_action(item.action, cm.target_win_id);
					}
					return true;
				}
				_ => {
					// Mnemonic key dispatch (e.g. 'n' for Mi&nimize, 'x' for Ma&ximize, 'r' for &Restore, 'c' for &Close).
					if !self.ctrl_held && !self.alt_held {
						if let Some(ch) = scancode_to_ascii(code as u8, false) {
							let target_ch = ch.to_ascii_lowercase();
							let list = if let Some(sub_idx) = cm.open_submenu {
								cm.items.get(sub_idx).map(|p| p.submenu.as_slice()).unwrap_or(&[])
							} else {
								cm.items.as_slice()
							};
							if let Some((idx, item)) = list.iter().enumerate().find(|(_, it)| {
								it.enabled && menu_mnemonic_char(it.label) == Some(target_ch)
							}) {
								if !item.submenu.is_empty() && cm.open_submenu.is_none() {
									cm.open_submenu = Some(idx);
									cm.selected_item = Some(idx);
									cm.sub_selected_item = Some(0);
									self.context_menu = Some(cm);
									self.dirty = true;
								} else {
									let action = item.action;
									let win_id = cm.target_win_id;
									self.context_menu = None;
									self.dirty = true;
									self.execute_context_action(action, win_id);
								}
								return true;
							}
						}
					}
				}
			}
		}

		if let Some(mb) = self.open_menubar {
			if let Some(win) = self.windows.iter().find(|w| w.id == mb.win_id && !w.minimized).cloned() {
				let headers = window_menubar_headers(win.app, self.edition);
				let items = window_menubar_items(&win, mb.menu_idx, self.edition);
				if !headers.is_empty() {
					match code {
						0x4B => {
							// Left arrow: previous top-level menu
							let next_idx = if mb.menu_idx == 0 {
								headers.len() - 1
							} else {
								mb.menu_idx - 1
							};
							self.open_menubar = Some(MenuBarOpenState {
								win_id: mb.win_id,
								menu_idx: next_idx,
								selected_item: Some(0),
							});
							self.dirty = true;
							return true;
						}
						0x4D => {
							// Right arrow: next top-level menu
							let next_idx = (mb.menu_idx + 1) % headers.len();
							self.open_menubar = Some(MenuBarOpenState {
								win_id: mb.win_id,
								menu_idx: next_idx,
								selected_item: Some(0),
							});
							self.dirty = true;
							return true;
						}
						0x48 => {
							// Up arrow: previous dropdown item
							if !items.is_empty() {
								let next_item = match mb.selected_item {
									None | Some(0) => items.len() - 1,
									Some(i) => i - 1,
								};
								self.open_menubar = Some(MenuBarOpenState {
									win_id: mb.win_id,
									menu_idx: mb.menu_idx,
									selected_item: Some(next_item),
								});
								self.dirty = true;
							}
							return true;
						}
						0x50 => {
							// Down arrow: next dropdown item
							if !items.is_empty() {
								let next_item = match mb.selected_item {
									None => 0,
									Some(i) => (i + 1) % items.len(),
								};
								self.open_menubar = Some(MenuBarOpenState {
									win_id: mb.win_id,
									menu_idx: mb.menu_idx,
									selected_item: Some(next_item),
								});
								self.dirty = true;
							}
							return true;
						}
						0x1C => {
							// Enter: execute highlighted (or first) menu item
							let idx = mb.selected_item.unwrap_or(0);
							if let Some(item) = items.get(idx) {
								if item.enabled {
									self.open_menubar = None;
									self.dirty = true;
									self.execute_context_action(item.action, Some(mb.win_id));
								}
							} else {
								self.open_menubar = None;
								self.dirty = true;
							}
							return true;
						}
						_ => {}
					}
				}
			}
		}

		if self.search_open {
			return self.handle_search_key(code as u8);
		}

		if self.start_open {
			if let Some(cat) = self.start_category {
				let items = cat.items();
				match code {
					0x48 => {
						self.start_sub_selected_idx = if self.start_sub_selected_idx == 0 {
							items.len().saturating_sub(1)
						} else {
							self.start_sub_selected_idx - 1
						};
						self.dirty = true;
						return true;
					}
					0x50 => {
						self.start_sub_selected_idx = (self.start_sub_selected_idx + 1) % items.len().max(1);
						self.dirty = true;
						return true;
					}
					0x4B => {
						self.start_category = None;
						self.dirty = true;
						return true;
					}
					0x1C => {
						if let Some((_, app, host_id)) = items.get(self.start_sub_selected_idx) {
							if let Some(hid) = host_id {
								if resolve_catalog_launch(hid, self.edition_id()).is_some() {
									self.launch(hid);
								} else {
									self.enqueue_host_launch(hid);
								}
							} else {
								self.launch_app(*app);
							}
						}
						self.close_start_menu();
						self.dirty = true;
						return true;
					}
					_ => return false,
				}
			} else {
				let count = if self.start_all_programs {
					StartCategory::ALL.len() + 1
				} else {
					START_MENU_ITEMS.len() + 1
				};
				match code {
					0x48 => {
						let cur = self.start_selected_idx.unwrap_or(0);
						self.start_selected_idx = Some(if cur == 0 { count - 1 } else { cur - 1 });
						self.dirty = true;
						return true;
					}
					0x50 => {
						let cur = match self.start_selected_idx {
							Some(i) => (i + 1) % count,
							None => 0,
						};
						self.start_selected_idx = Some(cur);
						self.dirty = true;
						return true;
					}
					0x4D => {
						let cur = self.start_selected_idx.unwrap_or(0);
						if !self.start_all_programs && cur == START_MENU_ITEMS.len() {
							self.start_all_programs = true;
							self.start_selected_idx = Some(0);
							self.dirty = true;
							return true;
						} else if self.start_all_programs && cur < StartCategory::ALL.len() {
							self.start_category = Some(StartCategory::ALL[cur]);
							self.start_sub_selected_idx = 0;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x4B => {
						if self.start_all_programs {
							self.start_all_programs = false;
							self.start_selected_idx = Some(0);
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x1C => {
						let cur = self.start_selected_idx.unwrap_or(0);
						if self.start_all_programs {
							if cur == StartCategory::ALL.len() {
								self.start_all_programs = false;
								self.start_selected_idx = Some(0);
							} else if let Some(cat) = StartCategory::ALL.get(cur) {
								self.start_category = Some(*cat);
								self.start_sub_selected_idx = 0;
							}
						} else if cur == START_MENU_ITEMS.len() {
							self.start_all_programs = true;
							self.start_selected_idx = Some(0);
						} else if let Some((_, app)) = START_MENU_ITEMS.get(cur) {
							self.launch_app(*app);
							self.close_start_menu();
						}
						self.dirty = true;
						return true;
					}
					_ => return false,
				}
			}
		}

		let active_app = self
			.active_win_id
			.and_then(|id| self.windows.iter().find(|w| w.id == id && !w.minimized))
			.map(|w| (w.id, w.app));
		if code == 0x3C {
			if let Some((active_id, WasmAppKind::Explorer)) = active_app {
				self.begin_explorer_item_rename(active_id);
				return true;
			}
			if !matches!(active_app, Some((_, WasmAppKind::RegEdit))) {
				if let Some(idx) = self.desktop_icons.iter().position(|ic| ic.selected) {
					self.begin_desktop_icon_rename(idx);
					return true;
				}
			}
		}

		let Some(active_id) = self.active_win_id else {
			return false;
		};
		let Some(pos) = self.windows.iter().position(|w| w.id == active_id && !w.minimized) else {
			return false;
		};
		self.windows[pos].invalidate_frame_cache();
		self.emit_exe_key_event(active_id, scancode, true);
		if self.windows[pos].pure_recomp_window {
			if let Some(recomp) = self.windows[pos].recomp_app.as_ref().cloned() {
				let vk = match code {
					0x0E => 0x08u32,
					0x0F => 0x09u32,
					0x1C => 0x0Du32,
					0x01 => 0x1Bu32,
					0x39 => 0x20u32,
					0x48 => 0x26u32,
					0x50 => 0x28u32,
					0x4B => 0x25u32,
					0x4D => 0x27u32,
					0x53 => 0x2Eu32,
					_ => 0u32,
				};
				let ch = if code <= 0xFF {
					scancode_to_ascii(code as u8, self.shift_held)
				} else {
					None
				};
				let changed = recomp.borrow_mut().handle_key(vk, ch);
				if changed {
					self.windows[pos].invalidate_frame_cache();
					self.dirty = true;
				}
				return changed;
			}
		}
		let app = self.windows[pos].app;

		match app {
			WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
				if self.ctrl_held && code == 0x2E {
					// QuickEdit Ctrl+C: copy active selection if present, else cancel input line.
					let bounds = self.effective_bounds(&self.windows[pos]);
					let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
					if let Some(sel_text) = cmd_selected_text(&self.windows[pos], metrics.client_rect) {
						self.clipboard = sel_text;
						self.windows[pos].cmd_sel = None;
						self.dirty = true;
						return true;
					}
					let cwd = self.windows[pos].cmd_cwd.clone();
					let buf = std::mem::take(&mut self.windows[pos].input_buf);
					let line = if app == WasmAppKind::PowerShell {
						format!("PS {}> {}^C", cwd, buf)
					} else {
						format!("{}>{}^C", cwd, buf)
					};
					self.windows[pos].lines.push(line);
					self.windows[pos].cmd_cursor = 0;
					self.windows[pos].cmd_history_idx = None;
					self.windows[pos].cmd_auto_scroll = true;
					self.dirty = true;
					return true;
				}
				if self.ctrl_held && code == 0x2F {
					// Ctrl+V paste into CMD input line.
					let clip = self.clipboard.replace(['\r', '\n'], " ");
					let idx = self.windows[pos].cmd_cursor.min(self.windows[pos].input_buf.len());
					self.windows[pos].input_buf.insert_str(idx, &clip);
					self.windows[pos].cmd_cursor = idx + clip.len();
					self.windows[pos].cmd_auto_scroll = true;
					self.dirty = true;
					return true;
				}
				match code {
					0x48 => {
						// Up arrow: previous command history.
						let hlen = self.windows[pos].cmd_history.len();
						if hlen > 0 {
							let next_idx = match self.windows[pos].cmd_history_idx {
								None => hlen - 1,
								Some(0) => 0,
								Some(i) => i - 1,
							};
							self.windows[pos].cmd_history_idx = Some(next_idx);
							let cmd = self.windows[pos].cmd_history[next_idx].clone();
							self.windows[pos].cmd_cursor = cmd.len();
							self.windows[pos].input_buf = cmd;
							self.windows[pos].cmd_auto_scroll = true;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x50 => {
						// Down arrow: next command history.
						let hlen = self.windows[pos].cmd_history.len();
						if let Some(i) = self.windows[pos].cmd_history_idx {
							if i + 1 < hlen {
								let next_idx = i + 1;
								self.windows[pos].cmd_history_idx = Some(next_idx);
								let cmd = self.windows[pos].cmd_history[next_idx].clone();
								self.windows[pos].cmd_cursor = cmd.len();
								self.windows[pos].input_buf = cmd;
							} else {
								self.windows[pos].cmd_history_idx = None;
								self.windows[pos].input_buf.clear();
								self.windows[pos].cmd_cursor = 0;
							}
							self.windows[pos].cmd_auto_scroll = true;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x4B => {
						// Left arrow.
						if self.windows[pos].cmd_cursor > 0 {
							self.windows[pos].cmd_cursor -= 1;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x4D => {
						// Right arrow.
						if self.windows[pos].cmd_cursor < self.windows[pos].input_buf.len() {
							self.windows[pos].cmd_cursor += 1;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x47 => {
						// Home.
						self.windows[pos].cmd_cursor = 0;
						self.dirty = true;
						return true;
					}
					0x4F => {
						// End.
						self.windows[pos].cmd_cursor = self.windows[pos].input_buf.len();
						self.dirty = true;
						return true;
					}
					0x49 => {
						// PageUp: scroll up.
						self.windows[pos].cmd_auto_scroll = false;
						self.windows[pos].cmd_scroll = self.windows[pos].cmd_scroll.saturating_sub(5);
						self.dirty = true;
						return true;
					}
					0x51 => {
						// PageDown: scroll down.
						self.windows[pos].cmd_scroll = self.windows[pos].cmd_scroll.saturating_add(5);
						if self.windows[pos].cmd_scroll >= self.windows[pos].lines.len() {
							self.windows[pos].cmd_auto_scroll = true;
						}
						self.dirty = true;
						return true;
					}
					0x0E => {
						// Backspace at cmd_cursor.
						let cur = self.windows[pos].cmd_cursor.min(self.windows[pos].input_buf.len());
						if cur > 0 {
							self.windows[pos].input_buf.remove(cur - 1);
							self.windows[pos].cmd_cursor = cur - 1;
							self.windows[pos].cmd_auto_scroll = true;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x53 => {
						// Delete at cmd_cursor.
						let cur = self.windows[pos].cmd_cursor.min(self.windows[pos].input_buf.len());
						if cur < self.windows[pos].input_buf.len() {
							self.windows[pos].input_buf.remove(cur);
							self.windows[pos].cmd_auto_scroll = true;
							self.dirty = true;
							return true;
						}
						return false;
					}
					0x1C => {
						let bounds = self.effective_bounds(&self.windows[pos]);
						let metrics = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
						if let Some(sel_text) = cmd_selected_text(&self.windows[pos], metrics.client_rect) {
							self.clipboard = sel_text;
							self.windows[pos].cmd_sel = None;
							self.dirty = true;
							return true;
						}
						let line = std::mem::take(&mut self.windows[pos].input_buf);
						self.windows[pos].cmd_cursor = 0;
						self.windows[pos].cmd_sel = None;
						self.execute_cmd_line(pos, app, line);
						return true;
					}
					_ => {}
				}
				if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
					let cur = self.windows[pos].cmd_cursor.min(self.windows[pos].input_buf.len());
					self.windows[pos].input_buf.insert(cur, ch);
					self.windows[pos].cmd_cursor = cur + 1;
					self.windows[pos].cmd_sel = None;
					self.windows[pos].cmd_auto_scroll = true;
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::Notepad | WasmAppKind::WordPad => {
				if self.windows[pos].lines.is_empty() {
					self.windows[pos].lines.push(String::new());
				}
				if self.ctrl_held {
					match code {
						0x1E => {
							// Ctrl+A
							self.windows[pos].select_all = true;
							self.dirty = true;
							return true;
						}
						0x2E => {
							// Ctrl+C
							self.notepad_copy(pos);
							return true;
						}
						0x2D => {
							// Ctrl+X
							self.notepad_cut(pos);
							return true;
						}
						0x2F => {
							// Ctrl+V
							self.notepad_paste(pos);
							return true;
						}
						0x2C => {
							// Ctrl+Z
							self.notepad_undo(pos);
							if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
								let _ = pwp.execute_command(wordpad_regedit::ID_EDIT_UNDO);
							}
							return true;
						}
						0x18 => {
							// Ctrl+O -> Open File Dialog
							let win_id = self.windows[pos].id;
							self.open_comdlg_file_dialog(win_id, FileDialogKind::Open);
							return true;
						}
						0x1F => {
							// Ctrl+S -> Save
							let win_id = self.windows[pos].id;
							self.execute_context_action(ContextAction::NotepadSave, Some(win_id));
							return true;
						}
						0x31 => {
							// Ctrl+N -> New Document
							let win_id = self.windows[pos].id;
							self.execute_context_action(ContextAction::NotepadNew, Some(win_id));
							return true;
						}
						0x21 => {
							// Ctrl+F -> Find
							let win_id = self.windows[pos].id;
							self.open_find_replace_dialog(win_id, false);
							return true;
						}
						0x23 => {
							// Ctrl+H -> Replace
							let win_id = self.windows[pos].id;
							self.open_find_replace_dialog(win_id, true);
							return true;
						}
						0x30 if app == WasmAppKind::WordPad => {
							// Ctrl+B (Bold)
							self.notepad_push_undo(pos);
							let n = self.windows[pos].lines.len().max(1);
							let r = self.windows[pos].cursor_row;
							let wp = &mut self.windows[pos].wordpad;
							wp.ensure_len(n);
							wp.current.bold = !wp.current.bold;
							let row = r.min(wp.line_formats.len() - 1);
							wp.line_formats[row].bold = wp.current.bold;
							if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
								pwp.toggle_bold();
							}
							self.dirty = true;
							return true;
						}
						0x17 if app == WasmAppKind::WordPad => {
							// Ctrl+I (Italic)
							self.notepad_push_undo(pos);
							let n = self.windows[pos].lines.len().max(1);
							let r = self.windows[pos].cursor_row;
							let wp = &mut self.windows[pos].wordpad;
							wp.ensure_len(n);
							wp.current.italic = !wp.current.italic;
							let row = r.min(wp.line_formats.len() - 1);
							wp.line_formats[row].italic = wp.current.italic;
							if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
								pwp.toggle_italic();
							}
							self.dirty = true;
							return true;
						}
						0x16 if app == WasmAppKind::WordPad => {
							// Ctrl+U (Underline)
							self.notepad_push_undo(pos);
							let n = self.windows[pos].lines.len().max(1);
							let r = self.windows[pos].cursor_row;
							let wp = &mut self.windows[pos].wordpad;
							wp.ensure_len(n);
							wp.current.underline = !wp.current.underline;
							let row = r.min(wp.line_formats.len() - 1);
							wp.line_formats[row].underline = wp.current.underline;
							if let Some(pwp) = self.windows[pos].ported_wordpad.as_mut() {
								pwp.toggle_underline();
							}
							self.dirty = true;
							return true;
						}
						_ => {}
					}
				}
				match code {
					0x4B => {
						// Left
						let w = &mut self.windows[pos];
						w.select_all = false;
						if w.cursor_col > 0 {
							w.cursor_col -= 1;
						} else if w.cursor_row > 0 {
							w.cursor_row -= 1;
							w.cursor_col = w.lines[w.cursor_row].len();
						}
						self.dirty = true;
						return true;
					}
					0x4D => {
						// Right
						let w = &mut self.windows[pos];
						w.select_all = false;
						let r = w.cursor_row.min(w.lines.len() - 1);
						if w.cursor_col < w.lines[r].len() {
							w.cursor_col += 1;
						} else if r + 1 < w.lines.len() {
							w.cursor_row = r + 1;
							w.cursor_col = 0;
						}
						self.dirty = true;
						return true;
					}
					0x48 => {
						// Up
						let w = &mut self.windows[pos];
						w.select_all = false;
						if w.cursor_row > 0 {
							w.cursor_row -= 1;
							w.cursor_col = w.cursor_col.min(w.lines[w.cursor_row].len());
						}
						self.dirty = true;
						return true;
					}
					0x50 => {
						// Down
						let w = &mut self.windows[pos];
						w.select_all = false;
						if w.cursor_row + 1 < w.lines.len() {
							w.cursor_row += 1;
							w.cursor_col = w.cursor_col.min(w.lines[w.cursor_row].len());
						}
						self.dirty = true;
						return true;
					}
					0x47 => {
						// Home
						self.windows[pos].cursor_col = 0;
						self.windows[pos].select_all = false;
						self.dirty = true;
						return true;
					}
					0x4F => {
						// End
						let r = self.windows[pos].cursor_row.min(self.windows[pos].lines.len() - 1);
						self.windows[pos].cursor_col = self.windows[pos].lines[r].len();
						self.windows[pos].select_all = false;
						self.dirty = true;
						return true;
					}
					0x49 => {
						// PageUp
						self.windows[pos].cursor_row = self.windows[pos].cursor_row.saturating_sub(8);
						let r = self.windows[pos].cursor_row;
						self.windows[pos].cursor_col = self.windows[pos].cursor_col.min(self.windows[pos].lines[r].len());
						self.dirty = true;
						return true;
					}
					0x51 => {
						// PageDown
						let max_r = self.windows[pos].lines.len() - 1;
						self.windows[pos].cursor_row = (self.windows[pos].cursor_row + 8).min(max_r);
						let r = self.windows[pos].cursor_row;
						self.windows[pos].cursor_col = self.windows[pos].cursor_col.min(self.windows[pos].lines[r].len());
						self.dirty = true;
						return true;
					}
					0x0E => {
						// Backspace
						self.notepad_push_undo(pos);
						let w = &mut self.windows[pos];
						if w.select_all {
							w.lines = vec![String::new()];
							w.cursor_row = 0;
							w.cursor_col = 0;
							w.select_all = false;
							self.dirty = true;
							return true;
						}
						let r = w.cursor_row.min(w.lines.len() - 1);
						let c = w.cursor_col.min(w.lines[r].len());
						if c > 0 {
							w.lines[r].remove(c - 1);
							w.cursor_col = c - 1;
						} else if r > 0 {
							let tail = w.lines.remove(r);
							w.cursor_row = r - 1;
							w.cursor_col = w.lines[r - 1].len();
							w.lines[r - 1].push_str(&tail);
						}
						self.dirty = true;
						return true;
					}
					0x53 => {
						// Delete
						self.notepad_delete(pos);
						return true;
					}
					0x1C => {
						// Enter
						self.notepad_push_undo(pos);
						let w = &mut self.windows[pos];
						if w.select_all {
							w.lines = vec![String::new()];
							w.cursor_row = 0;
							w.cursor_col = 0;
							w.select_all = false;
						}
						let r = w.cursor_row.min(w.lines.len() - 1);
						let c = w.cursor_col.min(w.lines[r].len());
						let tail = w.lines[r].split_off(c);
						w.lines.insert(r + 1, tail);
						w.cursor_row = r + 1;
						w.cursor_col = 0;
						if let Some(pwp) = w.ported_wordpad.as_mut() {
							pwp.insert_text("\n");
						}
						self.dirty = true;
						return true;
					}
					0x0F => {
						// Tab
						self.notepad_push_undo(pos);
						let w = &mut self.windows[pos];
						let r = w.cursor_row.min(w.lines.len() - 1);
						let c = w.cursor_col.min(w.lines[r].len());
						w.lines[r].insert_str(c, "    ");
						w.cursor_col = c + 4;
						w.select_all = false;
						self.dirty = true;
						return true;
					}
					_ => {}
				}
				if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
					self.notepad_push_undo(pos);
					let w = &mut self.windows[pos];
					if w.select_all {
						w.lines = vec![String::new()];
						w.cursor_row = 0;
						w.cursor_col = 0;
						w.select_all = false;
						if let Some(pwp) = w.ported_wordpad.as_mut() {
							let end = pwp.total_char_len();
							pwp.select(0, end);
						}
					}
					let r = w.cursor_row.min(w.lines.len() - 1);
					let c = w.cursor_col.min(w.lines[r].len());
					w.lines[r].insert(c, ch);
					w.cursor_col = c + 1;
					if let Some(pwp) = w.ported_wordpad.as_mut() {
						let mut s = [0u8; 4];
						pwp.insert_text(ch.encode_utf8(&mut s));
					}
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::ControlPanel => {
				if code == 0x0E || (self.alt_held && code == 0x4B) {
					if self.windows[pos].control_panel.active_category.is_some() {
						self.windows[pos].control_panel.navigate_home();
						self.dirty = true;
						return true;
					}
				}
				false
			}
			WasmAppKind::Explorer => {
				if self.ctrl_held {
					let id = self.windows[pos].id;
					match code {
						0x2E => {
							// Ctrl+C
							self.execute_context_action(ContextAction::ExplorerCopy, Some(id));
							return true;
						}
						0x2D => {
							// Ctrl+X
							self.execute_context_action(ContextAction::ExplorerCut, Some(id));
							return true;
						}
						0x2F => {
							// Ctrl+V
							self.execute_context_action(ContextAction::ExplorerPaste, Some(id));
							return true;
						}
						0x1E => {
							// Ctrl+A
							self.windows[pos].select_all = true;
							self.dirty = true;
							return true;
						}
						0x31 => {
							// Ctrl+N: open new Explorer window
							self.launch_app(WasmAppKind::Explorer);
							return true;
						}
						0x21 => {
							// Ctrl+F: open Search
							self.search_open = true;
							self.dirty = true;
							return true;
						}
						_ => {}
					}
				}
				if self.alt_held && code == 0x4B {
					// Alt+Left: Back
					if let Some(prev) = self.windows[pos].explorer_history.pop() {
						self.set_explorer_loc(pos, prev, false);
						return true;
					}
					return false;
				}
				if (self.alt_held && code == 0x48) || code == 0x0E {
					// Alt+Up or Backspace: Up to parent folder
					let cur = self.windows[pos].explorer_loc;
					let parent = cur.parent();
					if parent != cur {
						self.set_explorer_loc(pos, parent, true);
						return true;
					}
					return false;
				}
				let count = Self::explorer_entries_for(&self.windows[pos]).len();
				match code {
					0x48 | 0x4B => {
						if count > 0 {
							self.windows[pos].selected_row = self.windows[pos].selected_row.saturating_sub(1);
							self.dirty = true;
							return true;
						}
						false
					}
					0x50 | 0x4D => {
						if count > 0 {
							self.windows[pos].selected_row = (self.windows[pos].selected_row + 1).min(count - 1);
							self.dirty = true;
							return true;
						}
						false
					}
					0x47 => {
						self.windows[pos].selected_row = 0;
						self.dirty = true;
						return true;
					}
					0x4F => {
						if count > 0 {
							self.windows[pos].selected_row = count - 1;
							self.dirty = true;
							return true;
						}
						false
					}
					0x1C => {
						let id = self.windows[pos].id;
						self.explorer_activate_selected(id);
						self.dirty = true;
						true
					}
					0x3F => {
						// F5: Refresh
						self.dirty = true;
						true
					}
					0x53 => {
						// Delete user-created folder
						let id = self.windows[pos].id;
						self.execute_context_action(ContextAction::ExplorerDelete, Some(id));
						true
					}
					_ => false,
				}
			}
			WasmAppKind::TaskManager => {
				let win_id = self.windows[pos].id;
				if code == 0x3F {
					self.cpu_history.rotate_left(1);
					self.cpu_history[39] = (12 + (self.windows.len() as u8 * 4)).min(90);
					if let Some(tm) = self.windows[pos].era_taskmgr.as_mut() {
						tm.cpu_history = self.cpu_history.to_vec();
						tm.mem_history = self.mem_history.to_vec();
					}
					self.dirty = true;
					return true;
				}
				let vk = match code {
					0x0E => 0x08u32, // VK_BACK
					0x1C => 0x0Du32, // VK_RETURN
					0x01 => 0x1Bu32, // VK_ESCAPE
					0x48 => 0x26u32, // VK_UP
					0x50 => 0x28u32, // VK_DOWN
					0x53 => 0x2Eu32, // VK_DELETE
					_ => 0u32,
				};
				let ch = if code <= 0xFF {
					scancode_to_ascii(code as u8, self.shift_held)
				} else {
					None
				};
				if let Some(action) = self.windows[pos]
					.era_taskmgr
					.as_mut()
					.map(|tm| tm.handle_key(vk, ch))
				{
					self.apply_era_taskmgr_action(win_id, pos, action);
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::RunDialog => {
				let key_opt = match code {
					0x0E => Some(RunKey::Backspace),
					0x53 => Some(RunKey::Delete),
					0x4B => Some(RunKey::Left),
					0x4D => Some(RunKey::Right),
					0x47 => Some(RunKey::Home),
					0x4F => Some(RunKey::End),
					0x48 => Some(RunKey::Up),
					0x50 => Some(if self.alt_held { RunKey::AltDown } else { RunKey::Down }),
					0x1C => Some(RunKey::Enter),
					0x01 => Some(RunKey::Escape),
					0x0F => Some(RunKey::Tab),
					0x3E => Some(RunKey::F4),
					_ => scancode_to_ascii(code as u8, self.shift_held).map(RunKey::Char),
				};
				if let Some(rk) = key_opt {
					let bounds = self.effective_bounds(&self.windows[pos]);
					let m = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
					let cw = m.client_rect.w.max(1) as u32;
					let ch = m.client_rect.h.max(1) as u32;
					let outcome = self.windows[pos]
						.run_dlg
						.as_mut()
						.map(|rd| rd.handle_event(RunDialogEvent::KeyDown(rk), cw, ch))
						.unwrap_or(RunDialogOutcome::None);
					if let Some((input, cur)) = self.windows[pos]
						.run_dlg
						.as_ref()
						.map(|rd| (rd.input.clone(), rd.cursor_pos))
					{
						self.windows[pos].input_buf = input;
						self.windows[pos].cmd_cursor = cur;
					}
					match outcome {
						RunDialogOutcome::Execute(cmd) => {
							self.windows.remove(pos);
							self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
							if !cmd.trim().is_empty() {
								self.launch(cmd.trim());
							}
						}
						RunDialogOutcome::Cancelled => {
							self.windows.remove(pos);
							self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
						}
						RunDialogOutcome::Redraw | RunDialogOutcome::None => {}
					}
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::WinVer => {
				let key_opt = match code {
					0x1C => Some(WinverKey::Enter),
					0x01 => Some(WinverKey::Escape),
					0x39 => Some(WinverKey::Space),
					_ => None,
				};
				if let Some(wk) = key_opt {
					let bounds = self.effective_bounds(&self.windows[pos]);
					let m = self.window_chrome_metrics(bounds, self.windows[pos].maximized);
					let outcome = self.windows[pos]
						.winver_dlg
						.as_mut()
						.map(|wv| {
							wv.handle_event(
								WinverDialogEvent::KeyDown(wk),
								m.client_rect.w.max(1) as u32,
								m.client_rect.h.max(1) as u32,
							)
						})
						.unwrap_or(WinverDialogOutcome::None);
					if outcome == WinverDialogOutcome::Closed {
						self.windows.remove(pos);
						self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
						self.dirty = true;
						return true;
					}
				}
				false
			}
			WasmAppKind::DisplayProperties => {
				let vk_opt = match code {
					0x4B => Some(0x25u32), // VK_LEFT
					0x48 => Some(0x26u32), // VK_UP
					0x4D => Some(0x27u32), // VK_RIGHT
					0x50 => Some(0x28u32), // VK_DOWN
					0x1C => Some(0x0Du32), // VK_RETURN
					0x01 => Some(0x1Bu32), // VK_ESCAPE
					_ => None,
				};
				if let Some(vk) = vk_opt {
					let act = self.windows[pos]
						.display_props
						.as_mut()
						.map(|dp| dp.handle_key_down(vk))
						.unwrap_or(DisplayChangeAction::None);
					match act {
						DisplayChangeAction::Apply(snap) => {
							self.apply_display_snapshot(snap);
						}
						DisplayChangeAction::ApplyAndClose(snap) => {
							self.apply_display_snapshot(snap);
							self.windows.remove(pos);
							self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
						}
						DisplayChangeAction::Cancel => {
							self.windows.remove(pos);
							self.active_win_id = self.windows.iter().rev().find(|w| !w.minimized).map(|w| w.id);
						}
						DisplayChangeAction::OpenSubDialog(_)
					| DisplayChangeAction::PreviewScreenSaver(_)
					| DisplayChangeAction::None => {}
					}
					self.dirty = true;
					return true;
				}
				false
			}
			WasmAppKind::HelpAndSupport => {
				let key_opt = match code {
					0x0E => Some(HelpKey::Backspace),
					0x1C => Some(HelpKey::Enter),
					0x01 => Some(HelpKey::Escape),
					0x4B if self.alt_held => Some(HelpKey::AltLeft),
					0x4D if self.alt_held => Some(HelpKey::AltRight),
					0x47 => Some(HelpKey::Home),
					0x49 => Some(HelpKey::PageUp),
					0x51 => Some(HelpKey::PageDown),
					_ => scancode_to_ascii(code as u8, self.shift_held).map(HelpKey::Char),
				};
				if let Some(hk) = key_opt {
					if let Some(hs) = self.windows[pos].help_support.as_mut() {
						let _ = hs.handle_key(hk);
						self.windows[pos].input_buf = hs.search_query.clone();
						self.dirty = true;
						return true;
					}
				}
				false
			}
			WasmAppKind::InternetExplorer => {
				if let Some(session) = self.windows[pos].browser.as_mut() {
					if self.ctrl_held && code == 0x26 {
						// Ctrl+L focuses address bar
						session.address_focused = true;
						self.dirty = true;
						return true;
					}
					if self.ctrl_held && code == 0x14 && session.edition.supports_tabs() {
						// Ctrl+T new tab
						session.new_tab(None);
						self.dirty = true;
						return true;
					}
					if self.ctrl_held && code == 0x11 && session.edition.supports_tabs() {
						// Ctrl+W close tab
						let idx = session.active_tab;
						session.close_tab(idx);
						self.dirty = true;
						return true;
					}
					if code == 0x3F {
						// F5 refresh
						session.refresh();
						self.dirty = true;
						return true;
					}
					if self.alt_held && code == 0x4B {
						session.go_back();
						self.dirty = true;
						return true;
					}
					if self.alt_held && code == 0x4D {
						session.go_forward();
						self.dirty = true;
						return true;
					}
					if session.address_focused {
						match code {
							0x1C => {
								let target = session.active_tab().address_input.clone();
								session.navigate(&target);
								session.address_focused = false;
								let tab_title = session.active_tab().title.clone();
								let app_title = session.edition.app_title();
								if !tab_title.is_empty() {
									self.windows[pos].title = format!("{} - {}", tab_title, app_title);
								}
								self.dirty = true;
								return true;
							}
							0x01 => {
								let cur_url = session.active_tab().url.clone();
								session.active_tab_mut().address_input = cur_url;
								session.address_focused = false;
								self.dirty = true;
								return true;
							}
							0x0E => {
								session.active_tab_mut().address_input.pop();
								self.dirty = true;
								return true;
							}
							_ => {
								if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
									session.active_tab_mut().address_input.push(ch);
									self.dirty = true;
									return true;
								}
							}
						}
					} else {
						match code {
							0x48 => {
								let tab = session.active_tab_mut();
								tab.scroll_y = (tab.scroll_y - 32).max(0);
								self.dirty = true;
								return true;
							}
							0x50 => {
								let tab = session.active_tab_mut();
								tab.scroll_y = (tab.scroll_y + 32).min(2000);
								self.dirty = true;
								return true;
							}
							0x49 => {
								let tab = session.active_tab_mut();
								tab.scroll_y = (tab.scroll_y - 160).max(0);
								self.dirty = true;
								return true;
							}
							0x51 => {
								let tab = session.active_tab_mut();
								tab.scroll_y = (tab.scroll_y + 160).min(2000);
								self.dirty = true;
								return true;
							}
							_ => {}
						}
					}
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
					self.windows[pos].calc.press_cmd("BS");
					self.dirty = true;
					return true;
				}
				if code == 0x53 || code == 0x01 {
					self.windows[pos].calc.press_cmd("C");
					self.dirty = true;
					return true;
				}
				if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
					if matches!(
						ch,
						'0'..='9' | 'a'..='f' | 'A'..='F' | '.' | '+' | '-' | '*' | '/' | '=' | '^' | '%'
					) {
						self.windows[pos].calc.press(ch);
						self.dirty = true;
						return true;
					}
				}
				false
			}
			WasmAppKind::Paint => {
				if self.ctrl_held && code == 0x2C {
					if let Some(p) = self.windows[pos].paint.as_mut() {
						if p.undo() {
							self.dirty = true;
							return true;
						}
					}
				}
				if let Some(p) = self.windows[pos].paint.as_mut() {
					if let Some((tx, ty)) = p.text_anchor {
						if code == 0x1C {
							let text = p.text_buf.clone();
							let col = p.fg_color;
							if !text.is_empty() {
								p.push_undo();
								p.stamp_text(tx, ty, &text, col);
							}
							p.text_anchor = None;
							p.text_buf.clear();
							self.dirty = true;
							return true;
						}
						if code == 0x0E {
							p.text_buf.pop();
							self.dirty = true;
							return true;
						}
						if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
							p.text_buf.push(ch);
							self.dirty = true;
							return true;
						}
					}
				}
				false
			}
			WasmAppKind::RegEdit => {
				if let Some(preg) = self.windows[pos].ported_regedit.as_mut() {
					if preg.active_modal.is_some() {
						match code {
							0x1C => {
								let _ = preg.commit_value_editor();
								self.dirty = true;
								return true;
							}
							0x01 => {
								preg.cancel_value_editor();
								self.dirty = true;
								return true;
							}
							0x0E => {
								if let Some(modal) = preg.active_modal.as_mut() {
									match modal {
										ValueEditorModal::EditString { text, .. }
										| ValueEditorModal::EditDword { text, .. } => {
											text.pop();
										}
										ValueEditorModal::EditMultiString { lines_text, .. } => {
											lines_text.pop();
										}
										ValueEditorModal::EditBinary { hex_text, .. } => {
											hex_text.pop();
										}
									}
								}
								self.dirty = true;
								return true;
							}
							_ => {
								if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
									if let Some(modal) = preg.active_modal.as_mut() {
										match modal {
											ValueEditorModal::EditString { text, .. }
											| ValueEditorModal::EditDword { text, .. } => {
												text.push(ch);
											}
											ValueEditorModal::EditMultiString { lines_text, .. } => {
												lines_text.push(ch);
											}
											ValueEditorModal::EditBinary { hex_text, .. } => {
												hex_text.push(ch);
											}
										}
									}
									self.dirty = true;
									return true;
								}
							}
						}
						return false;
					}
					if code == 0x1C {
						if preg.open_value_editor(false) {
							self.dirty = true;
							return true;
						}
					} else if code == 0x53 {
						if preg.execute_command(wordpad_regedit::ID_DELETE) {
							self.dirty = true;
							return true;
						}
					}
				}
				if let Some(reg) = self.windows[pos].regedit.as_mut() {
					if reg.input_mode != RegInputMode::None {
						match code {
							0x1C => {
								reg.commit_input();
								self.dirty = true;
								return true;
							}
							0x01 => {
								reg.input_mode = RegInputMode::None;
								reg.status_msg = "Cancelled".to_string();
								self.dirty = true;
								return true;
							}
							0x0E => {
								reg.input_buf.pop();
								self.dirty = true;
								return true;
							}
							_ => {
								if let Some(ch) = scancode_to_ascii(code as u8, self.shift_held) {
									reg.input_buf.push(ch);
									self.dirty = true;
									return true;
								}
							}
						}
						return false;
					}
					if self.ctrl_held && code == 0x21 {
						// Ctrl+F
						reg.begin_find();
						self.dirty = true;
						return true;
					}
					match code {
						0x3C => {
							// F2 rename
							reg.begin_rename();
							self.dirty = true;
							true
						}
						0x3D => {
							// F3 find next
							reg.find_next();
							self.dirty = true;
							true
						}
						0x53 => {
							// Delete
							reg.delete_selected();
							self.dirty = true;
							true
						}
						0x1C => {
							// Enter modifies selected value
							reg.begin_modify_value();
							self.dirty = true;
							true
						}
						0x48 => {
							if reg.focus_values {
								reg.selected_val_idx = reg.selected_val_idx.saturating_sub(1);
							} else {
								reg.selected_key_idx = reg.selected_key_idx.saturating_sub(1);
								reg.selected_val_idx = 0;
							}
							self.dirty = true;
							true
						}
						0x50 => {
							if reg.focus_values {
								let max_v = reg.values_for_selected().len().saturating_sub(1);
								reg.selected_val_idx = (reg.selected_val_idx + 1).min(max_v);
							} else {
								let max_k = reg.flattened_keys().len().saturating_sub(1);
								reg.selected_key_idx = (reg.selected_key_idx + 1).min(max_k);
								reg.selected_val_idx = 0;
							}
							self.dirty = true;
							true
						}
						_ => false,
					}
				} else {
					false
				}
			}
			_ => {
				if let Some(recomp) = self.windows[pos].recomp_app.as_ref().cloned() {
					let vk = match code {
						0x0E => 0x08u32,
						0x0F => 0x09u32,
						0x1C => 0x0Du32,
						0x01 => 0x1Bu32,
						0x39 => 0x20u32,
						0x48 => 0x26u32,
						0x50 => 0x28u32,
						0x4B => 0x25u32,
						0x4D => 0x27u32,
						0x53 => 0x2Eu32,
						_ => 0u32,
					};
					let ch = if code <= 0xFF {
						scancode_to_ascii(code as u8, self.shift_held)
					} else {
						None
					};
					let changed = recomp.borrow_mut().handle_key(vk, ch);
					if changed {
						self.windows[pos].invalidate_frame_cache();
						self.dirty = true;
					}
					changed
				} else {
					false
				}
			}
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
			for win in &mut self.windows {
				if let Some((from, to, elapsed)) = win.anim_from {
					let next = elapsed + dt_ms as f32;
					if next >= WINDOW_ANIM_DURATION_MS {
						win.anim_from = None;
					} else {
						win.anim_from = Some((from, to, next));
					}
					self.dirty = true;
				}
			}
			if self.rename_editor.is_active() {
				let prev_vis = self.rename_editor.session().map(|s| s.caret_visible);
				self.rename_editor.tick(dt_ms as u32);
				if self.rename_editor.session().map(|s| s.caret_visible) != prev_vis {
					self.dirty = true;
				}
			}
			if self.tooltip_hover_target.is_some() {
				let autopop_end = TOOLTIP_INITIAL_DELAY_MS + TOOLTIP_AUTOPOP_MS;
				let was_vis = self.tooltip_hover_ms >= TOOLTIP_INITIAL_DELAY_MS
					&& self.tooltip_hover_ms < autopop_end;
				if self.tooltip_hover_ms < autopop_end {
					self.tooltip_hover_ms += dt_ms as f32;
				}
				let now_vis = self.tooltip_hover_ms >= TOOLTIP_INITIAL_DELAY_MS
					&& self.tooltip_hover_ms < autopop_end;
				if now_vis != was_vis {
					self.dirty = true;
				}
			} else {
				self.tooltip_hover_ms = 0.0;
			}
			self.start_anim.set_all_programs(self.start_all_programs);
			if self.start_anim.is_animating() {
				self.start_anim.tick(dt_ms as f32);
				self.dirty = true;
			}
			if next_sec != prev_sec {
				for win in &mut self.windows {
					if let Some(tm) = win.era_taskmgr.as_mut() {
						tm.cpu_history = self.cpu_history.to_vec();
						tm.mem_history = self.mem_history.to_vec();
						win.invalidate_frame_cache();
					}
				}
			}
		}
		self.dirty
	}

	pub fn is_tooltip_visible(&self) -> bool {
		self.tooltip_hover_target.is_some()
			&& self.tooltip_hover_ms >= TOOLTIP_INITIAL_DELAY_MS
			&& self.tooltip_hover_ms < TOOLTIP_INITIAL_DELAY_MS + TOOLTIP_AUTOPOP_MS
			&& self
				.hover_tooltip_at(self.pointer_x, self.pointer_y)
				.map(|(id, _, _)| Some(id) == self.tooltip_hover_target)
				.unwrap_or(false)
	}

	fn update_tooltip_hover(&mut self) {
		let autopop_end = TOOLTIP_INITIAL_DELAY_MS + TOOLTIP_AUTOPOP_MS;
		let was_visible = self.tooltip_hover_target.is_some()
			&& self.tooltip_hover_ms >= TOOLTIP_INITIAL_DELAY_MS
			&& self.tooltip_hover_ms < autopop_end;
		let next_target = self.hover_tooltip_at(self.pointer_x, self.pointer_y).map(|(id, _, _)| id);
		let moved_beyond_hover_box =
			(self.pointer_x - self.tooltip_anchor_px.0).abs() > TOOLTIP_HOVER_TOLERANCE_PX
				|| (self.pointer_y - self.tooltip_anchor_px.1).abs() > TOOLTIP_HOVER_TOLERANCE_PX;
		if next_target != self.tooltip_hover_target || self.buttons != 0 || moved_beyond_hover_box {
			self.tooltip_hover_target = if self.buttons != 0 { None } else { next_target };
			self.tooltip_hover_ms = 0.0;
			self.tooltip_anchor_px = (self.pointer_x, self.pointer_y);
			if was_visible {
				self.dirty = true;
			}
		}
	}

	fn hover_tooltip_at(&self, x: i32, y: i32) -> Option<(u32, String, Rect)> {
		if self.dragging.is_some()
			|| self.context_menu.is_some()
			|| self.start_open
			|| self.search_open
			|| self.active_flyout != TrayFlyout::None
			|| self.open_menubar.is_some()
			|| self.alt_tab_state.is_some()
			|| self.buttons != 0
		{
			return None;
		}
		let tb_h = taskbar_height_for(self.edition);
		let tb_y = self.height as i32 - tb_h;
		if tb_h > 0 {
			if self.is_win7_or_vista() {
				let orb_r = Rect::new(0, tb_y - 7, 56, 47);
				if rect_contains(orb_r, x, y) {
					return Some((1, "Start".to_string(), orb_r));
				}
			} else {
				let start_r = self.start_button_rect(tb_y, tb_h);
				if rect_contains(start_r, x, y) {
					let tip = if self.edition == WindowsEdition::WinXp {
						"Click here to begin"
					} else {
						"Start"
					};
					return Some((1, tip.to_string(), start_r));
				}
			}
			if y >= tb_y {
				let tray = self.tray_metrics(tb_y, tb_h);
				if rect_contains(tray.chevron, x, y) {
					return Some((10, "Show hidden icons".to_string(), tray.chevron));
				}
				if rect_contains(tray.network, x, y) {
					let tip = if self.wifi_connected {
						"Internet access"
					} else {
						"Not connected"
					};
					return Some((11, tip.to_string(), tray.network));
				}
				if rect_contains(tray.volume, x, y) {
					let tip = if self.volume_muted {
						"Speakers: Muted".to_string()
					} else {
						format!("Speakers: {}%", self.volume_level)
					};
					return Some((12, tip, tray.volume));
				}
				if rect_contains(tray.clock, x, y) {
					return Some((13, "Sunday, December 13, 2026".to_string(), tray.clock));
				}
				if let Some(ac) = tray.action_center {
					if rect_contains(ac, x, y) {
						return Some((14, "Action Center".to_string(), ac));
					}
				}
				if let Some(sd) = tray.show_desktop {
					if rect_contains(sd, x, y) {
						return Some((15, "Show desktop".to_string(), sd));
					}
				}
				if self.is_win7_or_vista() {
					let entries = self.win7_taskbar_entries();
					let tm = compute_win7_taskbar_metrics(
						Rect::new(0, tb_y, self.width as i32, tb_h),
						entries.len(),
					);
					for (i, (rect, entry)) in tm.button_rects.iter().zip(entries.iter()).enumerate() {
						if rect_contains(*rect, x, y) {
							let tip = entry
								.win_id
								.and_then(|id| self.windows.iter().find(|w| w.id == id))
								.map(|w| w.title.clone())
								.unwrap_or_else(|| entry.app.title(self.edition).to_string());
							return Some((100 + i as u32, tip, *rect));
						}
					}
				} else if self.edition == WindowsEdition::Win10 {
					let (_, _, task_view_r, mut sx) = self.win10_taskbar_rects(tb_y, tb_h);
					if rect_contains(task_view_r, x, y) {
						return Some((2, "Task View".to_string(), task_view_r));
					}
					let entries = self.win7_taskbar_entries();
					for (i, entry) in entries.iter().enumerate() {
						if sx + 48 > tray.well.x {
							break;
						}
						let slot = Rect::new(sx, tb_y, 48, tb_h);
						if rect_contains(slot, x, y) {
							let tip = entry
								.win_id
								.and_then(|id| self.windows.iter().find(|w| w.id == id))
								.map(|w| w.title.clone())
								.unwrap_or_else(|| entry.app.title(self.edition).to_string());
							return Some((100 + i as u32, tip, slot));
						}
						sx += 48;
					}
				} else {
					let start_rect = self.start_button_rect(tb_y, tb_h);
					let mut bx = start_rect.x + start_rect.w + 8;
					if matches!(self.edition, WindowsEdition::WinXp | WindowsEdition::Win2000) {
						let ql_pitch = taskbar_pinned_pitch_px(self.edition);
						bx += 4;
						for (i, app) in PINNED_APPS.iter().enumerate() {
							let pr = Rect::new(bx, tb_y + 3, ql_pitch - 2, (tb_h - 6).max(18));
							if rect_contains(pr, x, y) {
								return Some((50 + i as u32, app.title(self.edition).to_string(), pr));
							}
							bx += ql_pitch;
						}
						bx += 6;
					} else if matches!(
						self.edition,
						WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win11
					) {
						let pin_pitch = taskbar_pinned_pitch_px(self.edition);
						bx += (PINNED_APPS.len() as i32) * pin_pitch + 4;
					}
					for win in &self.windows {
						if bx + 144 > tray.well.x - 4 {
							break;
						}
						let r = Rect::new(bx, tb_y + 3, 144, (tb_h - 6).max(16));
						if rect_contains(r, x, y) {
							return Some((100 + win.id, win.title.clone(), r));
						}
						bx += 150;
					}
				}
				return None;
			}
		}

		for win in self.windows.iter().rev() {
			if win.minimized || win.desktop_idx != self.active_desktop {
				continue;
			}
			let b = self.effective_bounds(win);
			if !rect_contains(b, x, y) {
				continue;
			}
			let m = self.window_chrome_metrics(b, win.maximized);
			if rect_contains(m.min_btn, x, y) {
				return Some((1000 + win.id * 4 + 1, "Minimize".to_string(), m.min_btn));
			}
			if rect_contains(m.max_btn, x, y) {
				let tip = if win.maximized { "Restore Down" } else { "Maximize" };
				return Some((1000 + win.id * 4 + 2, tip.to_string(), m.max_btn));
			}
			if rect_contains(m.close_btn, x, y) {
				return Some((1000 + win.id * 4 + 3, "Close".to_string(), m.close_btn));
			}
			return None;
		}
		None
	}

	fn target_bounds(&self, win: &NativeWasmWindow) -> Rect {
		if win.maximized {
			let tb_h = taskbar_height_for(self.edition);
			Rect::new(0, 0, self.width as i32, (self.height as i32 - tb_h).max(120))
		} else {
			win.bounds
		}
	}

	fn effective_bounds(&self, win: &NativeWasmWindow) -> Rect {
		if let Some((from, to, elapsed)) = win.anim_from {
			let t = (elapsed / WINDOW_ANIM_DURATION_MS).clamp(0.0, 1.0);
			let ease = dwm_snap_anim::dwm_ease_out(t);
			let lerp_i32 = |a: i32, b: i32| -> i32 { (a as f32 + (b - a) as f32 * ease).round() as i32 };
			return Rect::new(
				lerp_i32(from.x, to.x),
				lerp_i32(from.y, to.y),
				lerp_i32(from.w, to.w).max(64),
				lerp_i32(from.h, to.h).max(48),
			);
		}
		self.target_bounds(win)
	}

	fn menubar_dropdown_rect(&self, win: &NativeWasmWindow, cr: Rect, menu_idx: usize) -> Option<Rect> {
		let bar_h = window_menubar_height(win.app, self.edition);
		if bar_h <= 0 {
			return None;
		}
		let headers = window_menubar_headers(win.app, self.edition);
		let (_, hx, _) = *headers.get(menu_idx)?;
		let items = window_menubar_items(win, menu_idx, self.edition);
		if items.is_empty() {
			return None;
		}
		let width = 168;
		let h = 8 + (items.len() as i32) * ContextMenuState::ITEM_H;
		let dx = (cr.x + hx).clamp(2, (self.width as i32 - width - 2).max(2));
		let dy = (cr.y + bar_h).clamp(2, (self.height as i32 - h - 2).max(2));
		Some(Rect::new(dx, dy, width, h))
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
			WindowsEdition::Win10 => Rect::new(0, tb_y, 48, tb_h),
			WindowsEdition::Win8 | WindowsEdition::Win81 => Rect::new(0, tb_y, 44, tb_h),
			_ => Rect::new(2, tb_y + 3, 54, 22),
		}
	}

	fn start_menu_rect(&self, tb_y: i32) -> Rect {
		if self.edition == WindowsEdition::WinXp {
			let sp = self.luna_engine.metrics().start_panel;
			let menu_w = sp.width as i32;
			let body_h = (START_MENU_ITEMS.len() as i32) * 28 + 32;
			let menu_h = sp.header_height as i32 + body_h + sp.footer_height as i32;
			return Rect::new(0, (tb_y - menu_h).max(4), menu_w, menu_h);
		}
		let menu_w = if matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
			WIN7_START_MENU_W
		} else {
			264
		};
		let menu_h = if matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
			WIN7_START_MENU_H
		} else {
			36 + (START_MENU_ITEMS.len() as i32) * 28 + 32
		};
		let x = if matches!(self.edition, WindowsEdition::Win11) {
			((self.width as i32 - menu_w) / 2).max(8)
		} else {
			4
		};
		Rect::new(x, (tb_y - menu_h - 2).max(8), menu_w, menu_h)
	}

	fn start_all_programs_rect(&self, mr: Rect) -> Rect {
		if self.edition == WindowsEdition::WinXp {
			let sp = self.luna_engine.metrics().start_panel;
			let footer_y = mr.y + mr.h - sp.footer_height as i32;
			Rect::new(mr.x + 2, footer_y - 24, sp.left_col_width as i32 - 4, 22)
		} else if matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
			Rect::new(mr.x + 8, mr.y + mr.h - 62, WIN7_START_LEFT_W, 24)
		} else {
			Rect::new(mr.x + 4, mr.y + mr.h - 28, mr.w - 8, 24)
		}
	}

	fn start_submenu_rect(&self, tb_y: i32, cat: StartCategory) -> Rect {
		let mr = self.start_menu_rect(tb_y);
		let sub_w = 200;
		let sub_h = 12 + (cat.items().len() as i32) * 24;
		let cat_idx = StartCategory::ALL.iter().position(|c| *c == cat).unwrap_or(0) as i32;
		let sx = if mr.x + mr.w + sub_w + 4 <= self.width as i32 {
			mr.x + mr.w - 2
		} else {
			(mr.x - sub_w + 2).max(4)
		};
		let base_y = if self.edition == WindowsEdition::WinXp {
			mr.y + self.luna_engine.metrics().start_panel.header_height as i32 + 6 + cat_idx * 28
		} else {
			mr.y + 36 + cat_idx * 28
		};
		let sy = base_y.clamp(4, (tb_y - sub_h - 4).max(4));
		Rect::new(sx, sy, sub_w, sub_h)
	}

	fn caption_button_state_for(
		&self,
		win_id: u32,
		kind: CaptionBtnKind,
		rect: Rect,
		active: bool,
	) -> ButtonState {
		if let Some((cap_id, cap_kind)) = self.captured_caption_btn {
			if cap_id == win_id && cap_kind == kind && rect_contains(rect, self.pointer_x, self.pointer_y) {
				ButtonState::Pressed
			} else {
				ButtonState::Normal
			}
		} else if rect_contains(rect, self.pointer_x, self.pointer_y) {
			if (self.buttons & 1) != 0 {
				ButtonState::Normal
			} else {
				ButtonState::Hover
			}
		} else if active {
			ButtonState::Normal
		} else {
			ButtonState::Normal
		}
	}

	fn luna_button_state_for(
		&self,
		win_id: u32,
		kind: CaptionBtnKind,
		rect: Rect,
		active: bool,
	) -> LunaPartState {
		if let Some((cap_id, cap_kind)) = self.captured_caption_btn {
			if cap_id == win_id && cap_kind == kind && rect_contains(rect, self.pointer_x, self.pointer_y) {
				LunaPartState::Pressed
			} else if active {
				LunaPartState::Normal
			} else {
				LunaPartState::Inactive
			}
		} else if rect_contains(rect, self.pointer_x, self.pointer_y) {
			if (self.buttons & 1) != 0 {
				if active { LunaPartState::Normal } else { LunaPartState::Inactive }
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
		let _smoothing_guard = ported_text_render::install_font_smoothing_mode(
			WindowsFontSmoothingMode::from_edition_id(self.edition_id()),
		);
		let use_aa = edition_uses_aa_font(self.edition);
		let active_atlas = if use_aa { self.font_atlas.clone() } else { None };
		let active_bold_atlas = if use_aa { self.font_atlas_bold.clone() } else { None };
		let active_small_atlas = if use_aa { self.font_atlas_small.clone() } else { None };
		let active_large_atlas = if use_aa { self.font_atlas_large.clone() } else { None };
		let active_mono_atlas = self.mono_font_atlas.clone();
		let _font_guard = FontAtlasGuard::push_all(
			active_atlas,
			active_bold_atlas,
			active_small_atlas,
			active_large_atlas,
			active_mono_atlas,
		);
		let _ported_text_guard = ported_text_render::install_host_text_renderer(
			ported_host_draw_text,
			ported_host_measure_text,
		);

		if self.wallpaper_cache.as_ref().map(|(w, h, _)| (*w, *h)) != Some((self.width, self.height))
			|| self.wallpaper.width != self.width
			|| self.wallpaper.height != self.height
		{
			self.rebuild_wallpaper();
		}
		if self.framebuffer.width != self.width || self.framebuffer.height != self.height {
			self.framebuffer = self.wallpaper.clone();
		}

		// 60fps Desktop Layer Cache: cache wallpaper + desktop icons + text shadows.
		let mut desktop_key = 0xcbf2_9ce4_8422_2325u64;
		desktop_key = fnv1a_mix_u64(desktop_key, self.edition as u64);
		desktop_key = fnv1a_mix_u64(desktop_key, self.sub_edition as u64);
		desktop_key = fnv1a_mix_u64(desktop_key, self.wallpaper_preset as u64);
		desktop_key = fnv1a_mix_u64(desktop_key, self.width as u64);
		desktop_key = fnv1a_mix_u64(desktop_key, self.height as u64);
		desktop_key = fnv1a_mix_u64(
			desktop_key,
			self.hovered_desktop_icon.map(|i| i as u64 + 1).unwrap_or(0),
		);
		desktop_key = fnv1a_mix_u64(desktop_key, self.real_icons.len() as u64);
		desktop_key = fnv1a_mix_u64(
			desktop_key,
			self.wallpaper_rgba
				.as_ref()
				.map(|(p, w, h, buf)| (*p as u64) ^ ((*w as u64) << 16) ^ ((*h as u64) << 32) ^ (buf.len() as u64))
				.unwrap_or(0),
		);
		desktop_key = fnv1a_mix_u64(desktop_key, self.cached_desktop_rev);
		for icon in &self.desktop_icons {
			desktop_key = fnv1a_mix_bytes(desktop_key, icon.label.as_bytes());
			desktop_key = fnv1a_mix_u64(desktop_key, icon.selected as u64);
			desktop_key = fnv1a_mix_u64(desktop_key, (icon.rect.x as u64) ^ ((icon.rect.y as u64) << 16));
		}

		if self.cached_desktop_key == desktop_key
			&& self.cached_desktop_rgba.len() == self.framebuffer.pixels.len()
		{
			self.framebuffer.pixels.copy_from_slice(&self.cached_desktop_rgba);
		} else {
			self.framebuffer.pixels.copy_from_slice(&self.wallpaper.pixels);
			for (idx, icon) in self.desktop_icons.iter().enumerate() {
				let hovered = self.hovered_desktop_icon == Some(idx);
				draw_desktop_icon(&mut self.framebuffer, icon, hovered, self.edition, &self.real_icons);
			}
			self.cached_desktop_rgba.resize(self.framebuffer.pixels.len(), 0);
			self.cached_desktop_rgba.copy_from_slice(&self.framebuffer.pixels);
			self.cached_desktop_key = desktop_key;
		}
		if self.rename_editor.is_active() {
			draw_inline_rename(
				&mut self.framebuffer,
				&self.rename_editor,
				rename_theme_era_for(self.edition),
			);
		}
		if let Some(drag) = self.dragging_icon {
			if drag.active {
				if let Some(orig) = self.desktop_icons.get(drag.idx) {
					let gw = orig.rect.w.max(1) as u32;
					let gh = orig.rect.h.max(1) as u32;
					let needed = (gw as usize) * (gh as usize) * 4;
					let mut pixels = std::mem::take(&mut self.scratch_rgba);
					pixels.resize(needed, 0);
					pixels.fill(0);
					let mut ghost_surf = Surface {
						width: gw,
						height: gh,
						pixels,
					};
					let mut ghost_icon = orig.clone();
					ghost_icon.rect = Rect::new(0, 0, orig.rect.w, orig.rect.h);
					ghost_icon.selected = false;
					draw_desktop_icon(
						&mut ghost_surf,
						&ghost_icon,
						false,
						self.edition,
						&self.real_icons,
					);
					let gx0 = self.pointer_x - drag.offset_x;
					let gy0 = self.pointer_y - drag.offset_y;
					for ly in 0..gh as i32 {
						let dy = gy0 + ly;
						if dy < 0 || dy >= self.framebuffer.height as i32 {
							continue;
						}
						for lx in 0..gw as i32 {
							let dx = gx0 + lx;
							if dx < 0 || dx >= self.framebuffer.width as i32 {
								continue;
							}
							let o = ((ly as usize) * (gw as usize) + (lx as usize)) * 4;
							let a = ghost_surf.pixels[o + 3];
							if a > 0 {
								self.framebuffer.blend_pixel(
									dx,
									dy,
									Rgba8::new(
										ghost_surf.pixels[o],
										ghost_surf.pixels[o + 1],
										ghost_surf.pixels[o + 2],
										a / 2,
									),
								);
							}
						}
					}
					self.scratch_rgba = ghost_surf.pixels;
				}
			}
		}

		let active_id = self.active_win_id;
		let caret_on = ((self.elapsed_ms / 530.0) as u64) % 2 == 0;
		let overlay_active = self.has_active_overlay();
		for win_idx in 0..self.windows.len() {
			if self.windows[win_idx].minimized || self.windows[win_idx].desktop_idx != self.active_desktop {
				continue;
			}
			let bounds = self.effective_bounds(&self.windows[win_idx]);
			let win_id = self.windows[win_idx].id;
			let win_maximized = self.windows[win_idx].maximized;
			let win_app = self.windows[win_idx].app;
			let active = active_id == Some(win_id);
			let occluded_by_upper = self.windows[win_idx + 1..].iter().any(|upper| {
				!upper.minimized
					&& upper.desktop_idx == self.active_desktop
					&& rect_contains(self.effective_bounds(upper), self.pointer_x, self.pointer_y)
			});
			let suppress_win_hover = overlay_active || occluded_by_upper;
			let client_pointer = if suppress_win_hover {
				(-10_000, -10_000)
			} else {
				(self.pointer_x, self.pointer_y)
			};
			let saved_corners = save_window_corner_patches(
				&self.framebuffer,
				bounds,
				window_corner_radii(self.edition, win_maximized),
			);
			let cr = match self.edition {
				WindowsEdition::Win31 => {
					let m = self.window_chrome_metrics(bounds, win_maximized);
					let pressed_min = self.captured_caption_btn == Some((win_id, CaptionBtnKind::Minimize))
						&& rect_contains(m.min_btn, self.pointer_x, self.pointer_y);
					let pressed_max = self.captured_caption_btn == Some((win_id, CaptionBtnKind::Maximize))
						&& rect_contains(m.max_btn, self.pointer_x, self.pointer_y);
					draw_win31_window_frame(
						&mut self.framebuffer,
						bounds,
						&self.windows[win_idx].title,
						active,
						win_maximized,
						pressed_min,
						pressed_max,
					);
					m.client_rect
				}
				WindowsEdition::WinXp => {
					let m = self.window_chrome_metrics(bounds, win_maximized);
					let cap_state = if active {
						LunaPartState::Normal
					} else {
						LunaPartState::Inactive
					};
					let wm = self.luna_engine.metrics().window;
					let sc = self.luna_engine.metrics().sys_colors;

					blit_luna_sprite(
						&mut self.framebuffer,
						&self.luna_engine,
						LunaPart::WpCaption,
						cap_state,
						Rect::new(bounds.x, bounds.y, bounds.w, m.titlebar_height),
					);
					if !win_maximized {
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

					let min_st = self.luna_button_state_for(win_id, CaptionBtnKind::Minimize, m.min_btn, active);
					let max_st = self.luna_button_state_for(win_id, CaptionBtnKind::Maximize, m.max_btn, active);
					let close_st = self.luna_button_state_for(win_id, CaptionBtnKind::Close, m.close_btn, active);
					let max_part = if win_maximized {
						LunaPart::WpRestoreButton
					} else {
						LunaPart::WpMaxButton
					};
					blit_luna_sprite(&mut self.framebuffer, &self.luna_engine, LunaPart::WpMinButton, min_st, m.min_btn);
					blit_luna_sprite(&mut self.framebuffer, &self.luna_engine, max_part, max_st, m.max_btn);
					blit_luna_sprite(&mut self.framebuffer, &self.luna_engine, LunaPart::WpCloseButton, close_st, m.close_btn);

					let border_l = if win_maximized { 0 } else { wm.border_left as i32 };
					let icon_x = bounds.x + border_l + 4;
					let icon_y = bounds.y + ((m.titlebar_height - 16) / 2).max(2);
					draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win_app, &self.real_icons);
					let title_x = icon_x + 20;
					let title_y = bounds.y + ((m.titlebar_height - 11) / 2).max(4);
					let max_title_w = (m.min_btn.x - title_x - 8).max(24);
					let title_shown = truncate_to_width(&self.windows[win_idx].title, max_title_w);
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
					let m = Win7FrameMetrics::compute(bounds, win_maximized);
					let mut spec = Win7WindowSpec::new(bounds, active, "");
					spec.maximized = win_maximized;
					spec.colorization = self.win7_colorization;
					spec.draw_shadow = !win_maximized;
					spec.buttons = CaptionButtonStates {
						minimize: self.caption_button_state_for(win_id, CaptionBtnKind::Minimize, m.min_btn, active),
						maximize: self.caption_button_state_for(win_id, CaptionBtnKind::Maximize, m.max_btn, active),
						close: self.caption_button_state_for(win_id, CaptionBtnKind::Close, m.close_btn, active),
					};
					let get_icon = |id: u32| {
						self.real_icons.get(&id).map(|(w, h, px)| (px.as_slice(), *w, *h))
					};
					let aero_atlas = Win7AeroSpriteAtlas {
						min_normal: get_icon(ICON_ID_AERO_CAP_MIN_NORMAL),
						min_hover: get_icon(ICON_ID_AERO_CAP_MIN_HOVER),
						min_pressed: get_icon(ICON_ID_AERO_CAP_MIN_PRESSED),
						min_inactive: get_icon(ICON_ID_AERO_CAP_MIN_INACTIVE),
						max_normal: get_icon(ICON_ID_AERO_CAP_MAX_NORMAL),
						max_hover: get_icon(ICON_ID_AERO_CAP_MAX_HOVER),
						max_pressed: get_icon(ICON_ID_AERO_CAP_MAX_PRESSED),
						max_inactive: get_icon(ICON_ID_AERO_CAP_MAX_INACTIVE),
						restore_normal: get_icon(ICON_ID_AERO_CAP_RESTORE_NORMAL),
						restore_hover: get_icon(ICON_ID_AERO_CAP_RESTORE_HOVER),
						restore_pressed: get_icon(ICON_ID_AERO_CAP_RESTORE_PRESSED),
						restore_inactive: get_icon(ICON_ID_AERO_CAP_RESTORE_INACTIVE),
						close_normal: get_icon(ICON_ID_AERO_CAP_CLOSE_NORMAL),
						close_hover: get_icon(ICON_ID_AERO_CAP_CLOSE_HOVER),
						close_pressed: get_icon(ICON_ID_AERO_CAP_CLOSE_PRESSED),
						close_inactive: get_icon(ICON_ID_AERO_CAP_CLOSE_INACTIVE),
						start_orb_normal: get_icon(ICON_ID_START_ORB_NORMAL),
						start_orb_hover: get_icon(ICON_ID_START_ORB_HOVER),
						start_orb_pressed: get_icon(ICON_ID_START_ORB_PRESSED),
					};
					let rendered = render_win7_udwm_window_with_sprites(
						&self.wallpaper,
						&mut self.framebuffer,
						&spec,
						None,
						&mut self.gaussian_scratch,
						Some(&aero_atlas),
					);
					let icon_x = bounds.x + if win_maximized { 6 } else { 8 };
					let icon_y = bounds.y + ((m.caption_height - 16) / 2).max(2);
					draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win_app, &self.real_icons);

					let title_x = icon_x + 20;
					let title_y = bounds.y + ((m.caption_height - 11) / 2).max(4);
					let max_title_w = (m.min_btn.x - title_x - 10).max(16);
					let title_shown = truncate_to_width(&self.windows[win_idx].title, max_title_w);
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
					if win_app == WasmAppKind::Explorer && rendered.client_rect.w > 0 && rendered.client_rect.h > 32 {
						let glass_band = Rect::new(
							rendered.client_rect.x,
							rendered.client_rect.y,
							rendered.client_rect.w,
							32,
						)
						.clamp_to_bounds(self.framebuffer.width, self.framebuffer.height);
						if !glass_band.is_empty() {
							if self.glass_blur_surface.width != self.wallpaper.width
								|| self.glass_blur_surface.height != self.wallpaper.height
							{
								self.glass_blur_surface = Surface::new(
									self.wallpaper.width,
									self.wallpaper.height,
									Rgba8::default(),
								);
							}
							gaussian_blur_2pass_dirty(
								&self.wallpaper,
								&mut self.glass_blur_surface,
								glass_band,
								&mut self.gaussian_scratch,
							);
							for gy in glass_band.y..glass_band.bottom() {
								for gx in glass_band.x..glass_band.right() {
									let bg_px = self.glass_blur_surface.get_pixel(gx, gy);
									let gpx = shade_win7_glass_pixel(
										bg_px,
										&self.win7_colorization,
										active,
										gx,
										gy,
									);
									self.framebuffer.set_pixel(gx, gy, gpx);
								}
							}
						}
					}
					rendered.client_rect
				}
				WindowsEdition::Win8 | WindowsEdition::Win81 => {
					let (min_r, max_r, close_r) = win81_caption_button_rects(bounds.x, bounds.y, bounds.w);
					let to_win81_btn = |kind: CaptionBtnKind, r: vibe_win::win81_metro_exact::Win81Rect| -> Win81CaptionButtonState {
						let rr = Rect::new(r.x, r.y, r.w, r.h);
						if let Some((cap_id, cap_kind)) = self.captured_caption_btn {
							if cap_id == win_id && cap_kind == kind && rect_contains(rr, self.pointer_x, self.pointer_y) {
								Win81CaptionButtonState::Pressed
							} else {
								Win81CaptionButtonState::Normal
							}
						} else if !suppress_win_hover
							&& rect_contains(rr, self.pointer_x, self.pointer_y)
							&& (self.buttons & 1) == 0
						{
							Win81CaptionButtonState::Hovered
						} else {
							Win81CaptionButtonState::Normal
						}
					};
					let mut params = Win81WindowFrameParams::new(
						bounds.x,
						bounds.y,
						bounds.w,
						bounds.h,
						&self.windows[win_idx].title,
						active,
					);
					params.maximized = win_maximized;
					params.min_state = to_win81_btn(CaptionBtnKind::Minimize, min_r);
					params.max_state = to_win81_btn(CaptionBtnKind::Maximize, max_r);
					params.close_state = to_win81_btn(CaptionBtnKind::Close, close_r);
					with_argb32_surface(&mut self.framebuffer, &mut self.argb_scratch, |argb, w, h| {
						render_win81_window_frame_rgba32(argb, w as u32, h as u32, &params);
					});
					draw_app_icon_16(
						&mut self.framebuffer,
						bounds.x + 10,
						bounds.y + 7,
						win_app,
						&self.real_icons,
					);
					let cr81 = win81_client_rect(bounds.x, bounds.y, bounds.w, bounds.h);
					Rect::new(cr81.x, cr81.y, cr81.w, cr81.h)
				}
				_ => {
					let pre_m = FrameMetrics::for_style(self.dwm_style, bounds, win_maximized);
					let mut spec = match self.dwm_style {
						DwmStyle::AeroGlass7 => WindowFrameSpec::win7_default(bounds, active),
						DwmStyle::Acrylic10 => WindowFrameSpec::win10_acrylic(bounds, active, false),
						DwmStyle::Mica11 => WindowFrameSpec::win11_mica(bounds, active, false),
						DwmStyle::Classic => WindowFrameSpec::win7_default(bounds, active),
					};
					spec.maximized = win_maximized;
					spec.buttons = CaptionButtonStates {
						minimize: self.caption_button_state_for(win_id, CaptionBtnKind::Minimize, pre_m.min_btn, active),
						maximize: self.caption_button_state_for(win_id, CaptionBtnKind::Maximize, pre_m.max_btn, active),
						close: self.caption_button_state_for(win_id, CaptionBtnKind::Close, pre_m.close_btn, active),
					};
					spec.title_width = (measure_text(&self.windows[win_idx].title) as u32).max(64);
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
						draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win_app, &self.real_icons);
						let title_x = icon_x + 19;
						let title_y = cap_y + 4;
						let max_title_w = (metrics.min_btn.x - title_x - 6).max(16);
						let title_shown = truncate_to_width(&self.windows[win_idx].title, max_title_w);
						let title_col = if active {
							Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
						} else {
							Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF)
						};
						draw_text_bold(&mut self.framebuffer, title_x, title_y, &title_shown, title_col);
					} else {
						let icon_x = bounds.x + border_l + 8;
						let icon_y = bounds.y + ((metrics.titlebar_height as i32 - 16) / 2).max(2);
						draw_app_icon_16(&mut self.framebuffer, icon_x, icon_y, win_app, &self.real_icons);
						let title_x = icon_x + 20;
						let title_y = bounds.y + ((metrics.titlebar_height as i32 - 11) / 2).max(4);
						let max_title_w = (metrics.min_btn.x - title_x - 8).max(16);
						let title_shown = truncate_to_width(&self.windows[win_idx].title, max_title_w);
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
				let open_menu_idx = self
					.open_menubar
					.filter(|m| m.win_id == win_id)
					.map(|m| m.menu_idx);
				let window_count = self.windows.len();
				render_window_client(
					&mut self.framebuffer,
					cr,
					&mut self.windows[win_idx],
					self.edition,
					&self.luna_engine,
					self.luna_scheme,
					self.wallpaper_preset,
					self.explorer_single_click,
					active && caret_on,
					window_count,
					&self.cpu_history,
					&self.mem_history,
					&self.real_icons,
					open_menu_idx,
					client_pointer,
					&mut self.scratch_rgba,
				);
			}
			if let Some(saved) = saved_corners {
				apply_sdf_rounded_corners_and_border(
					&mut self.framebuffer,
					saved,
					window_sdf_border_color(self.edition, active),
				);
			}
		}

		if let Some(mb) = self.open_menubar {
			if let Some(win) = self.windows.iter().find(|w| w.id == mb.win_id && !w.minimized) {
				let bounds = self.effective_bounds(win);
				let metrics = self.window_chrome_metrics(bounds, win.maximized);
				let cr = metrics.client_rect;
				if let Some(drop_r) = self.menubar_dropdown_rect(win, cr, mb.menu_idx) {
					let items = window_menubar_items(win, mb.menu_idx, self.edition);
					draw_menubar_dropdown(
						&mut self.framebuffer,
						drop_r,
						&items,
						self.edition,
						mb.selected_item,
						(self.pointer_x, self.pointer_y),
					);
				}
			}
		}

		let tb_h = taskbar_height_for(self.edition);
		if tb_h > 0 {
			let tb_y = self.height as i32 - tb_h;
			let time_str = self.current_time_string();
			let date_str = self.current_date_string();
			let tray = self.tray_metrics(tb_y, tb_h);

			if self.edition == WindowsEdition::WinXp {
				let tb_rect = Rect::new(0, tb_y, self.width as i32, tb_h);
				if !try_blit_msstyles_part(
					&mut self.framebuffer,
					&self.msstyles_parts,
					MSSTYLES_PART_TASKBAR_BG,
					tb_rect,
				) {
					blit_luna_sprite(
						&mut self.framebuffer,
						&self.luna_engine,
						LunaPart::TbpBackgroundBottom,
						LunaPartState::Normal,
						tb_rect,
					);
				}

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
				let start_part = match start_state {
					LunaPartState::Pressed => MSSTYLES_PART_START_BUTTON_PRESSED,
					LunaPartState::Hot => MSSTYLES_PART_START_BUTTON_HOT,
					_ => MSSTYLES_PART_START_BUTTON_NORMAL,
				};
				if !try_blit_msstyles_part_with_fallback(
					&mut self.framebuffer,
					&self.msstyles_parts,
					start_part,
					MSSTYLES_PART_START_BUTTON_NORMAL,
					start_rect,
				) {
					blit_luna_sprite(
						&mut self.framebuffer,
						&self.luna_engine,
						LunaPart::StartButton,
						start_state,
						start_rect,
					);
				}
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

				if !try_blit_msstyles_part(
					&mut self.framebuffer,
					&self.msstyles_parts,
					MSSTYLES_PART_TRAY_BG,
					tray.well,
				) {
					blit_luna_sprite(
						&mut self.framebuffer,
						&self.luna_engine,
						LunaPart::TnpBackground,
						LunaPartState::Normal,
						tray.well,
					);
				}
				// Smooth XP Luna taskbar-to-tray bevel transition.
				let bevel_h = (tb_h - 4).max(8);
				blend_fill_rect(
					&mut self.framebuffer,
					Rect::new(tray.well.x - 1, tb_y + 2, 1, bevel_h),
					Rgba8::new(0x1E, 0x5B, 0xB8, 0x90),
				);
				blend_fill_rect(
					&mut self.framebuffer,
					Rect::new(tray.well.x, tb_y + 2, 1, bevel_h),
					Rgba8::new(0x10, 0x42, 0x94, 0xB0),
				);
				blend_fill_rect(
					&mut self.framebuffer,
					Rect::new(tray.well.x + 1, tb_y + 2, 1, bevel_h),
					Rgba8::new(0x78, 0xC4, 0xFA, 0x88),
				);

				let mut bx = start_rect.x + start_rect.w + 8;
				// Quick Launch bar (24px pitch per icon on Windows XP).
				let ql_pitch = taskbar_pinned_pitch_px(self.edition);
				blend_fill_rect(
					&mut self.framebuffer,
					Rect::new(bx, tb_y + 6, 1, (tb_h - 12).max(8)),
					Rgba8::new(0x16, 0x3A, 0x82, 0xB0),
				);
				blend_fill_rect(
					&mut self.framebuffer,
					Rect::new(bx + 1, tb_y + 6, 1, (tb_h - 12).max(8)),
					Rgba8::new(0x88, 0xB8, 0xF8, 0x90),
				);
				bx += 4;
				for app in PINNED_APPS {
					let pr = Rect::new(bx, tb_y + 3, ql_pitch - 2, (tb_h - 6).max(18));
					if rect_contains(pr, self.pointer_x, self.pointer_y) {
						blend_fill_rect(&mut self.framebuffer, pr, Rgba8::new(0xFF, 0xFF, 0xFF, 0x36));
						draw_rect_outline(&mut self.framebuffer, pr, Rgba8::new(0xC8, 0xE2, 0xFF, 0x90));
					}
					let ir = Rect::new(pr.x + (pr.w - 16) / 2, pr.y + (pr.h - 16) / 2, 16, 16);
					if !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, app, ir) {
						draw_pinned_taskbar_icon(&mut self.framebuffer, pr, app, &self.real_icons);
					}
					bx += ql_pitch;
				}
				bx += 6;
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
					let tb_btn_part = match st {
						LunaPartState::Pressed | LunaPartState::CheckedHot => {
							MSSTYLES_PART_TASKBAND_BTN_PRESSED
						}
						LunaPartState::Hot => MSSTYLES_PART_TASKBAND_BTN_HOT,
						_ => MSSTYLES_PART_TASKBAND_BTN_NORMAL,
					};
					if !try_blit_msstyles_part_with_fallback(
						&mut self.framebuffer,
						&self.msstyles_parts,
						tb_btn_part,
						MSSTYLES_PART_TASKBAND_BTN_NORMAL,
						r,
					) && !try_blit_msstyles_part(
						&mut self.framebuffer,
						&self.msstyles_parts,
						MSSTYLES_PART_PUSHBUTTON_NORMAL,
						r,
					) {
						blit_luna_sprite(
							&mut self.framebuffer,
							&self.luna_engine,
							LunaPart::TbpTaskbandButton,
							st,
							r,
						);
					}
					let has_icon = try_blit_app_icon(
						&mut self.framebuffer,
						&self.real_icons,
						win.app,
						Rect::new(r.x + 5, r.y + ((r.h - 16) / 2).max(2), 16, 16),
					);
					let text_x = if has_icon { r.x + 24 } else { r.x + 8 };
					let label = truncate_to_width(&win.title, (r.x + r.w - text_x - 6).max(16));
					draw_text(
						&mut self.framebuffer,
						text_x,
						r.y + ((r.h - 11) / 2).max(2),
						&label,
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
					);
					bx += 150;
				}
			} else if self.is_win7_or_vista() {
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
				let orb_hit = Rect::new(0, tb_y - 7, 56, 47);
				tb_spec.start_orb_state = if self.start_open {
					ButtonState::Pressed
				} else if rect_contains(orb_hit, self.pointer_x, self.pointer_y) {
					if (self.buttons & 1) != 0 {
						ButtonState::Pressed
					} else {
						ButtonState::Hover
					}
				} else {
					ButtonState::Normal
				};
				let orb_id = match tb_spec.start_orb_state {
					ButtonState::Hover => ICON_ID_START_ORB_HOVER,
					ButtonState::Pressed => ICON_ID_START_ORB_PRESSED,
					_ => ICON_ID_START_ORB_NORMAL,
				};
				if let Some((ow, oh, orgba)) = self
					.real_icons
					.get(&orb_id)
					.or_else(|| self.real_icons.get(&ICON_ID_START_ORB_NORMAL))
				{
					tb_spec.start_orb_rgba = Some((orgba.as_slice(), *ow, *oh));
				}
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

				for (rect, entry) in tm.button_rects.iter().zip(entries.iter()) {
					draw_taskbar_app_glyph(&mut self.framebuffer, *rect, entry.app, &self.real_icons);
				}
			} else if self.edition == WindowsEdition::Win10 {
				draw_win10_taskbar_bg(&mut self.framebuffer, self.width as i32, tb_y, tb_h);
				let (start_r, search_r, task_view_r, mut sx) = self.win10_taskbar_rects(tb_y, tb_h);
				let start_hover = rect_contains(start_r, self.pointer_x, self.pointer_y);
				draw_win10_start_button(&mut self.framebuffer, start_r, self.start_open, start_hover);
				if search_r.w > 0 {
					let search_hover = rect_contains(search_r, self.pointer_x, self.pointer_y);
					let caret_on = self.search_caret_visible();
					draw_win10_search_box(
						&mut self.framebuffer,
						search_r,
						search_hover,
						self.search_open,
						&self.search_query,
						caret_on,
					);
				}
				let tv_hover = self.task_view_open || rect_contains(task_view_r, self.pointer_x, self.pointer_y);
				draw_win10_task_view_button(&mut self.framebuffer, task_view_r, tv_hover);

				let entries = self.win7_taskbar_entries();
				for entry in &entries {
					if sx + 48 > tray.well.x {
						break;
					}
					let slot = Rect::new(sx, tb_y, 48, tb_h);
					let hovered = rect_contains(slot, self.pointer_x, self.pointer_y);
					let running = entry.win_id.is_some();
					if entry.active {
						blend_fill_rect(&mut self.framebuffer, slot, Rgba8::new(0xFF, 0xFF, 0xFF, 0x1F));
						self.framebuffer.fill_rect(
							Rect::new(slot.x, slot.y + slot.h - 2, 48, 2),
							Rgba8::new(0x76, 0xB9, 0xED, 0xFF),
						);
					} else if running {
						if hovered {
							blend_fill_rect(&mut self.framebuffer, slot, Rgba8::new(0xFF, 0xFF, 0xFF, 0x1A));
						}
						self.framebuffer.fill_rect(
							Rect::new(slot.x + 4, slot.y + slot.h - 2, 40, 2),
							Rgba8::new(0x76, 0xB9, 0xED, 0xFF),
						);
					} else if hovered {
						blend_fill_rect(&mut self.framebuffer, slot, Rgba8::new(0xFF, 0xFF, 0xFF, 0x18));
					}
					let icon_r = Rect::new(slot.x + 12, slot.y + (slot.h - 24) / 2, 24, 24);
					if !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, entry.app, icon_r) {
						draw_taskbar_app_glyph(&mut self.framebuffer, slot, entry.app, &self.real_icons);
					}
					sx += 48;
				}
			} else if self.edition == WindowsEdition::Win11 {
				let (cfg, entries) = self.build_win11_taskbar_config();
				let mut render_cfg = cfg.clone();
				render_cfg.time_text.clear();
				render_cfg.date_text.clear();
				let mut layout_out = None;
				with_argb32_surface(&mut self.framebuffer, &mut self.argb_scratch, |argb, w, h| {
					layout_out = Some(render_win11_taskbar_rgba32(argb, w, h, &render_cfg));
				});
				if let Some(layout) = layout_out {
					let is_dark_tb = matches!(cfg.theme, vibe_win::win10_11_modern_shell_exact::ShellThemeMode::Dark);
					for (idx, (slot, entry)) in layout.app_slots.iter().zip(entries.iter()).enumerate() {
						let ir = Rect::new(
							slot.icon_rect.x,
							slot.icon_rect.y,
							slot.icon_rect.w,
							slot.icon_rect.h,
						);
						let has_real = entry.app == WasmAppKind::PowerShell
							|| self.real_icons.contains_key(&app_icon_id(entry.app));
						if has_real {
							// Clear the crude placeholder square drawn by render_win11_taskbar_rgba32
							// before blitting the real PNG icon so colored edges never peek through.
							let item_active = cfg
								.items
								.get(idx)
								.map(|it| it.state == TaskbarAppState::RunningActive)
								.unwrap_or(false);
							let item_hover = cfg.items.get(idx).map(|it| it.hover).unwrap_or(false);
							let clear_col = if is_dark_tb {
								if item_active {
									Rgba8::new(0x36, 0x36, 0x36, 0xFF)
								} else if item_hover {
									Rgba8::new(0x2D, 0x2D, 0x2D, 0xFF)
								} else {
									Rgba8::new(0x20, 0x20, 0x20, 0xFF)
								}
							} else if item_active {
								Rgba8::new(0xFA, 0xFA, 0xFA, 0xFF)
							} else if item_hover {
								Rgba8::new(0xF6, 0xF6, 0xF6, 0xFF)
							} else {
								Rgba8::new(0xF3, 0xF3, 0xF3, 0xFF)
							};
							self.framebuffer.fill_rect(ir, clear_col);
							try_blit_app_icon(&mut self.framebuffer, &self.real_icons, entry.app, ir);
						}
					}
					// Vertically centered crisp ClearType Win 11 tray clock and date.
					let pill = layout.clock_bell_pill_rect;
					let text_w = (pill.w - 22).max(40);
					let text_fg = Rgba8::new(0x1B, 0x1B, 0x1B, 0xFF);
					let time_w = measure_text(&cfg.time_text);
					let date_w = measure_text(&cfg.date_text);
					let top_y = pill.y + ((pill.h - 26) / 2).max(2);
					let time_x = pill.x + (text_w - time_w).max(2);
					let date_x = pill.x + (text_w - date_w).max(2);
					draw_text(&mut self.framebuffer, time_x, top_y, &cfg.time_text, text_fg);
					draw_text(&mut self.framebuffer, date_x, top_y + 14, &cfg.date_text, text_fg);
				}
			} else {
				let tb_rect = Rect::new(0, tb_y, self.width as i32, tb_h);
				if !try_blit_msstyles_part(
					&mut self.framebuffer,
					&self.msstyles_parts,
					MSSTYLES_PART_TASKBAR_BG,
					tb_rect,
				) {
					draw_taskbar_bg(&mut self.framebuffer, self.width as i32, tb_y, tb_h, self.edition);
				}

				let start_rect = self.start_button_rect(tb_y, tb_h);
				let start_part = if self.start_open {
					MSSTYLES_PART_START_BUTTON_PRESSED
				} else if rect_contains(start_rect, self.pointer_x, self.pointer_y) {
					MSSTYLES_PART_START_BUTTON_HOT
				} else {
					MSSTYLES_PART_START_BUTTON_NORMAL
				};
				if !try_blit_msstyles_part_with_fallback(
					&mut self.framebuffer,
					&self.msstyles_parts,
					start_part,
					MSSTYLES_PART_START_BUTTON_NORMAL,
					start_rect,
				) {
					draw_start_button(
						&mut self.framebuffer,
						start_rect,
						self.edition,
						self.start_open,
						&self.real_icons,
					);
				}

				let mut bx = start_rect.x + start_rect.w + 8;
				if matches!(self.edition, WindowsEdition::Win98 | WindowsEdition::Win2000) {
					let ql_pitch = taskbar_pinned_pitch_px(self.edition);
					self.framebuffer.fill_rect(
						Rect::new(bx, tb_y + 4, 1, (tb_h - 8).max(8)),
						Rgba8::new(0x86, 0x8A, 0x8E, 0xFF),
					);
					self.framebuffer.fill_rect(
						Rect::new(bx + 1, tb_y + 4, 1, (tb_h - 8).max(8)),
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
					);
					bx += 4;
					for app in PINNED_APPS {
						let pr = Rect::new(bx, tb_y + 3, ql_pitch - 1, (tb_h - 6).max(18));
						if rect_contains(pr, self.pointer_x, self.pointer_y) {
							draw_classic_bevel_rect(
								&mut self.framebuffer,
								pr,
								Rgba8::new(0xC3, 0xC7, 0xCB, 0xFF),
								false,
							);
						}
						let ir = Rect::new(pr.x + (pr.w - 16) / 2, pr.y + (pr.h - 16) / 2, 16, 16);
						if !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, app, ir) {
							draw_pinned_taskbar_icon(&mut self.framebuffer, pr, app, &self.real_icons);
						}
						bx += ql_pitch;
					}
					self.framebuffer.fill_rect(
						Rect::new(bx + 2, tb_y + 4, 1, (tb_h - 8).max(8)),
						Rgba8::new(0x86, 0x8A, 0x8E, 0xFF),
					);
					self.framebuffer.fill_rect(
						Rect::new(bx + 3, tb_y + 4, 1, (tb_h - 8).max(8)),
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
					);
					bx += 8;
				} else if matches!(
					self.edition,
					WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win11
				) {
					let pin_pitch = taskbar_pinned_pitch_px(self.edition);
					for app in PINNED_APPS {
						let pr = Rect::new(bx, tb_y + 2, pin_pitch - 2, (tb_h - 4).max(20));
						draw_pinned_taskbar_icon(&mut self.framebuffer, pr, app, &self.real_icons);
						bx += pin_pitch;
					}
					bx += 4;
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
					let btn_part = if is_active {
						MSSTYLES_PART_PUSHBUTTON_PRESSED
					} else if rect_contains(r, self.pointer_x, self.pointer_y) {
						MSSTYLES_PART_PUSHBUTTON_HOT
					} else {
						MSSTYLES_PART_PUSHBUTTON_NORMAL
					};
					if !try_blit_msstyles_part_with_fallback(
						&mut self.framebuffer,
						&self.msstyles_parts,
						btn_part,
						MSSTYLES_PART_PUSHBUTTON_NORMAL,
						r,
					) {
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
							blend_fill_rect(&mut self.framebuffer, r, btn_bg);
							draw_rect_outline(&mut self.framebuffer, r, btn_border);
						}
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

			// Render era-authentic system tray (Win11 tray is drawn by render_win11_taskbar_rgba32).
			if self.edition != WindowsEdition::Win11 {
				draw_system_tray(
					&mut self.framebuffer,
					tray,
					self.edition,
					&time_str,
					&date_str,
					self.volume_muted,
					self.volume_level,
					self.wifi_connected,
					self.active_flyout,
					(self.pointer_x, self.pointer_y),
				);
			}

			if self.start_open && !self.start_anim.target_open {
				self.start_anim.target_open = true;
				self.start_anim.open_progress = 1.0;
			} else if !self.start_open && self.start_anim.target_open {
				self.start_anim.target_open = false;
				self.start_anim.open_progress = 0.0;
			}
			let start_frame = self.start_anim.current_frame();
			let start_unstepped_open = self.start_open && self.start_anim.open_progress <= 0.001;
			if self.start_open || start_frame.visible {
				let y_off = if start_unstepped_open {
					0
				} else {
					start_frame.translate_y_px.round() as i32
				};
				let anim_alpha = if start_unstepped_open { 1.0 } else { start_frame.alpha };
				let anim_scale = if start_unstepped_open { 1.0 } else { start_frame.scale };
				let direct_draw = anim_alpha >= 0.995
					&& y_off == 0
					&& (anim_scale - 1.0).abs() < 0.002;
				let mut anim_layer = if direct_draw {
					None
				} else {
					Some(Surface::new(self.width, self.height, Rgba8::new(0, 0, 0, 0)))
				};
				let mr = self.start_menu_rect(tb_y);
				let ap_rect = self.start_all_programs_rect(mr);
				let ed_name = self.effective_edition_name();
				let sub_r_opt = self.start_category.map(|cat| (cat, self.start_submenu_rect(tb_y, cat)));

				// Fast 2-pass backdrop blur behind Aero (Win 7/Vista) and Acrylic/Mica (Win 10/11) Start Menus.
				match self.edition {
					WindowsEdition::WinVista | WindowsEdition::Win7 => {
						blur_rect_2pass_with_scratch(&mut self.framebuffer, mr, 4, &mut self.scratch_rgba);
					}
					WindowsEdition::Win10 => {
						let layout = compute_win10_start_layout(
							&self.win10_start,
							self.width as i32,
							self.height as i32,
							tb_h,
						);
						let pr = Rect::new(
							layout.panel_rect.x,
							layout.panel_rect.y,
							layout.panel_rect.w,
							layout.panel_rect.h,
						);
						blur_rect_2pass_with_scratch(&mut self.framebuffer, pr, 6, &mut self.scratch_rgba);
					}
					WindowsEdition::Win11 => {
						let layout = compute_win11_start_layout(
							&self.win11_start,
							self.width as i32,
							self.height as i32,
							Win11TaskbarAlignment::Center,
						);
						let pr = Rect::new(
							layout.panel_rect.x,
							layout.panel_rect.y,
							layout.panel_rect.w,
							layout.panel_rect.h,
						);
						blur_rect_2pass_with_scratch(&mut self.framebuffer, pr, 6, &mut self.scratch_rgba);
					}
					_ => {}
				}

				let target_surf = anim_layer.as_mut().unwrap_or(&mut self.framebuffer);
				match self.edition {
					WindowsEdition::Win8 | WindowsEdition::Win81 => {
						let start_screen = &self.win81_start;
						with_argb32_surface(target_surf, &mut self.argb_scratch, |argb, w, h| {
							render_win81_start_screen_rgba32(argb, w as u32, h as u32, start_screen);
						});
					}
					WindowsEdition::Win10 => {
						let start_state = &self.win10_start;
						let mut layout_out = None;
						with_argb32_surface(target_surf, &mut self.argb_scratch, |argb, w, h| {
							layout_out = Some(render_win10_start_rgba32(argb, w, h, start_state, tb_h));
						});
						if let Some(layout) = layout_out {
							let dark = matches!(start_state.theme, vibe_win::win10_11_modern_shell_exact::ShellThemeMode::Dark);
							let row_bg = if dark { Rgba8::new(0x1F, 0x1F, 0x1F, 0xFF) } else { Rgba8::new(0xF2, 0xF2, 0xF2, 0xFF) };
							let row_hover = if dark { Rgba8::new(0x3B, 0x3B, 0x3B, 0xFF) } else { Rgba8::new(0xDA, 0xDA, 0xDA, 0xFF) };
							let in_search = start_state.mode == vibe_win::win10_11_modern_shell_exact::Win10StartMode::SearchResults
								|| !start_state.search_query.is_empty();
							if in_search {
								for &(idx, rect) in &layout.search_result_rows {
									if let Some(app) = start_state.all_apps.get(idx) {
										let ir = Rect::new(rect.x + 6, rect.y + 6, 24, 24);
										let bg = if start_state.hovered_hit == Win10StartHit::SearchResult(idx) { row_hover } else { row_bg };
										overlay_shell_app_real_icon(target_surf, &self.real_icons, app.icon, &app.id, ir, bg);
									}
								}
							} else {
								for &(idx, rect) in &layout.all_app_rows {
									if let Some(app) = start_state.all_apps.get(idx) {
										let ir = Rect::new(rect.x + 4, rect.y + 4, 24, 24);
										let bg = if start_state.hovered_hit == Win10StartHit::AllApp(idx) { row_hover } else { row_bg };
										overlay_shell_app_real_icon(target_surf, &self.real_icons, app.icon, &app.id, ir, bg);
									}
								}
								for &(idx, rect) in &layout.tile_rects {
									if let Some(tile) = start_state.live_tiles.get(idx) {
										let ir = Rect::new(rect.x + (rect.w - 32) / 2, rect.y + 22, 32, 32);
										let bg = Rgba8::new(
											((tile.bg_argb >> 16) & 0xFF) as u8,
											((tile.bg_argb >> 8) & 0xFF) as u8,
											(tile.bg_argb & 0xFF) as u8,
											0xFF,
										);
										overlay_shell_app_real_icon(target_surf, &self.real_icons, tile.icon, &tile.id, ir, bg);
									}
								}
							}
						}
					}
					WindowsEdition::Win11 => {
						let start_state = &self.win11_start;
						let mut layout_out = None;
						with_argb32_surface(target_surf, &mut self.argb_scratch, |argb, w, h| {
							layout_out = Some(render_win11_start_rgba32(
								argb,
								w,
								h,
								start_state,
								Win11TaskbarAlignment::Center,
							));
						});
						if let Some(layout) = layout_out {
							let dark = matches!(start_state.theme, vibe_win::win10_11_modern_shell_exact::ShellThemeMode::Dark);
							let panel_bg = if dark { Rgba8::new(0x24, 0x24, 0x24, 0xFF) } else { Rgba8::new(0xF3, 0xF3, 0xF3, 0xFF) };
							let hover_bg = if dark { Rgba8::new(0x36, 0x36, 0x36, 0xFF) } else { Rgba8::new(0xE6, 0xE6, 0xE6, 0xFF) };
							let effective_view = if !start_state.search_query.is_empty() {
								vibe_win::win10_11_modern_shell_exact::Win11StartView::SearchResults
							} else {
								start_state.view
							};
							if effective_view == vibe_win::win10_11_modern_shell_exact::Win11StartView::Pinned {
								for &(idx, rect) in &layout.pinned_slots {
									if let Some(app) = start_state.pinned_apps.get(idx) {
										let ir = Rect::new(rect.x + (rect.w - 32) / 2, rect.y + 12, 32, 32);
										let bg = if start_state.hovered_hit == Win11StartHit::PinnedApp(idx) { hover_bg } else { panel_bg };
										overlay_shell_app_real_icon(target_surf, &self.real_icons, app.icon, &app.id, ir, bg);
									}
								}
								for &(idx, rect) in &layout.recommended_slots {
									if let Some(rec) = start_state.recommended_items.get(idx) {
										let ir = Rect::new(rect.x + 8, rect.y + 9, 28, 28);
										let bg = if start_state.hovered_hit == Win11StartHit::RecommendedItem(idx) { hover_bg } else { panel_bg };
										overlay_shell_app_real_icon(target_surf, &self.real_icons, rec.icon, &rec.id, ir, bg);
									}
								}
							} else {
								for &(idx, rect) in &layout.all_app_rows {
									if let Some(app) = start_state.all_apps.get(idx) {
										let ir = Rect::new(rect.x + 8, rect.y + 6, 24, 24);
										let bg = if start_state.hovered_hit == Win11StartHit::AllAppRow(idx) { hover_bg } else { panel_bg };
										overlay_shell_app_real_icon(target_surf, &self.real_icons, app.icon, &app.id, ir, bg);
									}
								}
							}
						}
					}
					_ => {
						draw_start_menu(
							target_surf,
							mr,
							ap_rect,
							self.edition,
							ed_name,
							&self.luna_engine,
							self.start_all_programs,
							self.start_selected_idx,
							self.start_hover_left,
							self.start_hover_right,
							self.win7_start_preview_icon,
							&self.real_icons,
						);
						if let Some((cat, sub_r)) = sub_r_opt {
							draw_start_submenu(
								target_surf,
								sub_r,
								self.edition,
								cat,
								self.start_sub_selected_idx,
								(self.pointer_x, self.pointer_y),
								&self.real_icons,
							);
						}
					}
				}
				if let Some(layer) = anim_layer.as_ref() {
					composite_animated_start_surface(
						&mut self.framebuffer,
						layer,
						y_off,
						anim_alpha,
						anim_scale,
					);
				}
				if self.start_open && self.profile_menu.open {
					let pm_layout = self.current_profile_menu_layout(tb_y, tb_h);
					profile_menu::render_profile_menu_rgba32(
						&mut self.framebuffer.pixels,
						self.width,
						self.height,
						&pm_layout,
						&self.profile_menu,
					);
				}
			}

			if self.search_open && matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
				self.draw_search_flyout();
			}

			if self.task_view_open && matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
				let (overlay_rect, strip_rect, window_cards, desktop_cards, new_desktop_rect) = self.task_view_layout();
				let accent = if self.edition == WindowsEdition::Win11 {
					Rgba8::new(0x60, 0xCD, 0xFF, 0xFF)
				} else {
					Rgba8::new(0x00, 0x78, 0xD7, 0xFF)
				};
				blend_fill_rect(&mut self.framebuffer, overlay_rect, Rgba8::new(0x10, 0x14, 0x1E, 0xCC));
				let desk_name = self
					.virtual_desktops
					.get(self.active_desktop)
					.map(String::as_str)
					.unwrap_or("Desktop 1");
				let header = format!("Task View  |  {}", desk_name);
				draw_text_bold(
					&mut self.framebuffer,
					28,
					22,
					&header,
					Rgba8::new(0xF4, 0xF7, 0xFC, 0xFF),
				);
				if window_cards.is_empty() {
					draw_text(
						&mut self.framebuffer,
						28,
						64,
						"No open windows on this desktop",
						Rgba8::new(0xC8, 0xD2, 0xE0, 0xFF),
					);
				} else {
					for (wid, card_r, close_r) in &window_cards {
						let Some(w) = self.windows.iter().find(|win| win.id == *wid) else {
							continue;
						};
						let hovered = rect_contains(*card_r, self.pointer_x, self.pointer_y);
						let is_focused = self.active_win_id == Some(w.id);
						let bg = if hovered {
							Rgba8::new(0x2D, 0x37, 0x48, 0xF2)
						} else {
							Rgba8::new(0x1E, 0x24, 0x30, 0xEA)
						};
						blend_fill_rect(&mut self.framebuffer, *card_r, bg);
						draw_rect_outline(
							&mut self.framebuffer,
							*card_r,
							if hovered || is_focused {
								accent
							} else {
								Rgba8::new(0x52, 0x5C, 0x6E, 0xFF)
							},
						);
						let ic_r = Rect::new(card_r.x + 8, card_r.y + 6, 16, 16);
						if !try_blit_app_icon(&mut self.framebuffer, &self.real_icons, w.app, ic_r) {
							draw_taskbar_app_glyph(&mut self.framebuffer, ic_r, w.app, &self.real_icons);
						}
						let title = truncate_to_width(&w.title, (card_r.w - 60).max(40));
						draw_text(
							&mut self.framebuffer,
							card_r.x + 30,
							card_r.y + 8,
							&title,
							Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
						);
						if rect_contains(*close_r, self.pointer_x, self.pointer_y) {
							self.framebuffer.fill_rect(*close_r, Rgba8::new(0xC4, 0x2B, 0x1C, 0xFF));
						}
						draw_text(
							&mut self.framebuffer,
							close_r.x + 6,
							close_r.y + 4,
							"X",
							Rgba8::new(0xF5, 0xF5, 0xF5, 0xFF),
						);
						// Mini window chrome preview inside the thumbnail card.
						let preview_r = Rect::new(
							card_r.x + 8,
							card_r.y + 28,
							(card_r.w - 16).max(24),
							(card_r.h - 36).max(24),
						);
						self.framebuffer.fill_rect(preview_r, Rgba8::new(0xF4, 0xF6, 0xFA, 0xFF));
						let mini_tb = Rect::new(preview_r.x, preview_r.y, preview_r.w, 16);
						let tb_col = if is_focused {
							Rgba8::new(0x28, 0x4E, 0x7A, 0xFF)
						} else {
							Rgba8::new(0x3B, 0x42, 0x52, 0xFF)
						};
						self.framebuffer.fill_rect(mini_tb, tb_col);
						let dot_y = mini_tb.y + 5;
						self.framebuffer.fill_rect(
							Rect::new(mini_tb.x + mini_tb.w - 30, dot_y, 6, 6),
							Rgba8::new(0xC8, 0xD0, 0xDC, 0xFF),
						);
						self.framebuffer.fill_rect(
							Rect::new(mini_tb.x + mini_tb.w - 20, dot_y, 6, 6),
							Rgba8::new(0xC8, 0xD0, 0xDC, 0xFF),
						);
						self.framebuffer.fill_rect(
							Rect::new(mini_tb.x + mini_tb.w - 10, dot_y, 6, 6),
							Rgba8::new(0xE0, 0x54, 0x4B, 0xFF),
						);
						draw_text_clipped(
							&mut self.framebuffer,
							preview_r.x + 8,
							preview_r.y + 24,
							preview_r.x + preview_r.w - 8,
							&w.exe,
							Rgba8::new(0x30, 0x38, 0x48, 0xFF),
						);
						if preview_r.h >= 60 {
							let lw = (preview_r.w - 20).max(16);
							self.framebuffer.fill_rect(
								Rect::new(preview_r.x + 8, preview_r.y + 42, lw, 4),
								Rgba8::new(0xD8, 0xDE, 0xE8, 0xFF),
							);
							self.framebuffer.fill_rect(
								Rect::new(preview_r.x + 8, preview_r.y + 52, (lw * 3) / 4, 4),
								Rgba8::new(0xE2, 0xE7, 0xF0, 0xFF),
							);
						}
						draw_rect_outline(&mut self.framebuffer, preview_r, Rgba8::new(0x9A, 0xA6, 0xB8, 0xFF));
					}
				}

				// Virtual Desktop strip along the bottom of Task View.
				blend_fill_rect(&mut self.framebuffer, strip_rect, Rgba8::new(0x0B, 0x0F, 0x18, 0xE8));
				blend_fill_rect(
					&mut self.framebuffer,
					Rect::new(strip_rect.x, strip_rect.y, strip_rect.w, 1),
					Rgba8::new(0xFF, 0xFF, 0xFF, 0x30),
				);
				for (idx, dr, close_opt) in &desktop_cards {
					let active = *idx == self.active_desktop;
					let hovered = rect_contains(*dr, self.pointer_x, self.pointer_y);
					let bg = if active {
						Rgba8::new(0x28, 0x3C, 0x58, 0xF4)
					} else if hovered {
						Rgba8::new(0x26, 0x2E, 0x3C, 0xEE)
					} else {
						Rgba8::new(0x1A, 0x20, 0x2B, 0xE6)
					};
					let border = if active {
						accent
					} else if hovered {
						Rgba8::new(0x9A, 0xB2, 0xD0, 0xFF)
					} else {
						Rgba8::new(0x4C, 0x56, 0x6A, 0xFF)
					};
					blend_fill_rect(&mut self.framebuffer, *dr, bg);
					draw_rect_outline(&mut self.framebuffer, *dr, border);
					let name = self
						.virtual_desktops
						.get(*idx)
						.map(String::as_str)
						.unwrap_or("Desktop");
					let max_x = close_opt.map(|cr| cr.x - 4).unwrap_or(dr.x + dr.w - 6);
					draw_text_clipped(
						&mut self.framebuffer,
						dr.x + 8,
						dr.y + 6,
						max_x,
						name,
						Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
					);
					let thumb = Rect::new(dr.x + 8, dr.y + 22, (dr.w - 16).max(16), (dr.h - 28).max(14));
					self.framebuffer.fill_rect(
						thumb,
						if active {
							Rgba8::new(0x1E, 0x57, 0x99, 0xFF)
						} else {
							Rgba8::new(0x28, 0x36, 0x4A, 0xFF)
						},
					);
					let win_count = self.windows.iter().filter(|w| w.desktop_idx == *idx).count();
					if win_count > 0 {
						let badge = format!("{} win", win_count);
						draw_text_clipped(
							&mut self.framebuffer,
							thumb.x + 6,
							thumb.y + 6,
							thumb.x + thumb.w - 4,
							&badge,
							Rgba8::new(0xE8, 0xF2, 0xFF, 0xFF),
						);
					}
					if let Some(cr) = close_opt {
						if rect_contains(*cr, self.pointer_x, self.pointer_y) {
							self.framebuffer.fill_rect(*cr, Rgba8::new(0xC4, 0x2B, 0x1C, 0xFF));
						}
						draw_text(
							&mut self.framebuffer,
							cr.x + 4,
							cr.y + 2,
							"X",
							Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF),
						);
					}
				}
				// "+ New desktop" button card.
				let new_hover = rect_contains(new_desktop_rect, self.pointer_x, self.pointer_y);
				blend_fill_rect(
					&mut self.framebuffer,
					new_desktop_rect,
					if new_hover {
						Rgba8::new(0x2A, 0x34, 0x44, 0xF0)
					} else {
						Rgba8::new(0x1A, 0x20, 0x2B, 0xD8)
					},
				);
				draw_rect_outline(
					&mut self.framebuffer,
					new_desktop_rect,
					if new_hover { accent } else { Rgba8::new(0x5A, 0x66, 0x7A, 0xFF) },
				);
				draw_text_clipped(
					&mut self.framebuffer,
					new_desktop_rect.x + 16,
					new_desktop_rect.y + (new_desktop_rect.h - 12) / 2,
					new_desktop_rect.x + new_desktop_rect.w - 6,
					"+ New desktop",
					Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
				);
			}

			if self.active_flyout != TrayFlyout::None {
				let fr = self.tray_flyout_rect(tb_y, tb_h);
				match self.active_flyout {
					TrayFlyout::Clock => {
						self.sync_calendar_flyout_time();
						let fw = fr.w.max(1) as u32;
						let fh = fr.h.max(1) as u32;
						let rgba = calendar::render_calendar_flyout_rgba32(&self.calendar_flyout, fw, fh);
						blit_rgba32_rect(&mut self.framebuffer, fr, &rgba, fw, fh);
					}
					TrayFlyout::Volume => {
						let fw = fr.w.max(1) as u32;
						let fh = fr.h.max(1) as u32;
						let needed = (fw as usize) * (fh as usize) * 4;
						self.scratch_rgba.resize(needed, 0);
						self.scratch_rgba.fill(0);
						volume_mixer::render_volume_flyout_rgba32(&self.volume_flyout, &mut self.scratch_rgba, fw, fh);
						blit_rgba32_rect(&mut self.framebuffer, fr, &self.scratch_rgba, fw, fh);
					}
					TrayFlyout::Network => {
						self.network_flyout.open = true;
						let sdf_fr = SdfRect::new(fr.x, fr.y, fr.w, fr.h);
						network::render_network_flyout_rgba32(
							&mut self.framebuffer.pixels,
							self.width,
							self.height,
							sdf_fr,
							&self.network_flyout,
						);
					}
					TrayFlyout::Overflow => {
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
							&self.real_icons,
						);
					}
					TrayFlyout::None => {}
				}
			}
		}

		if let Some(cm) = self.context_menu.as_ref() {
			draw_context_menu(
				&mut self.framebuffer,
				cm,
				self.edition,
				(self.pointer_x, self.pointer_y),
			);
		}

		if let Some(st) = self.alt_tab_state.clone() {
			self.draw_alt_tab_overlay(&st);
		}

		if self.shutdown_dialog_open {
			self.draw_shutdown_dialog();
		}

		if let Some(dlg) = self.find_replace_dialog.clone() {
			self.draw_find_replace_dialog(&dlg);
		}

		// Render live modal comdlg32 File Open/Save or ChooseFont dialog above all windows.
		let dlg_era = vibe_win::recomp::era_from_edition_id(self.edition_id());
		if let Some(active) = self.active_file_dialog.as_ref() {
			let bounds = active.bounds;
			let cr = Self::modal_dialog_client_rect(bounds);
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let title = active.dialog.tree.title.clone();
			let needed = (cw as usize) * (ch as usize) * 4;
			let mut rgba = std::mem::take(&mut self.scratch_rgba);
			rgba.resize(needed, 0);
			rgba.fill(0);
			active.dialog.render_rgba32_themed(&mut rgba, cw, ch, dlg_era);
			self.render_modal_dialog_frame(bounds, &title, &rgba, cw, ch);
			self.scratch_rgba = rgba;
		} else if let Some(active) = self.active_font_dialog.as_ref() {
			let bounds = active.bounds;
			let cr = Self::modal_dialog_client_rect(bounds);
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let title = active.dialog.tree.title.clone();
			let needed = (cw as usize) * (ch as usize) * 4;
			let mut rgba = std::mem::take(&mut self.scratch_rgba);
			rgba.resize(needed, 0);
			rgba.fill(0);
			active.dialog.render_rgba32_themed(&mut rgba, cw, ch, dlg_era);
			self.render_modal_dialog_frame(bounds, &title, &rgba, cw, ch);
			self.scratch_rgba = rgba;
		}

		// Tooltip overlay: ONLY rendered after 650ms TTDT_INITIAL hover delay and before autopop.
		if self.tooltip_hover_target.is_some()
			&& self.tooltip_hover_ms >= TOOLTIP_INITIAL_DELAY_MS
			&& self.tooltip_hover_ms < TOOLTIP_INITIAL_DELAY_MS + TOOLTIP_AUTOPOP_MS
		{
			if let Some((id, label, anchor)) = self.hover_tooltip_at(self.pointer_x, self.pointer_y) {
				if Some(id) == self.tooltip_hover_target {
					draw_tooltip(&mut self.framebuffer, anchor, &label, self.edition);
				}
			}
		}

		self.frame_count += 1;
		self.dirty = false;
	}

	fn draw_alt_tab_overlay(&mut self, st: &AltTabState) {
		if st.window_ids.is_empty() {
			return;
		}
		let sel = st.selected_idx.min(st.window_ids.len() - 1);
		let sw = self.width as i32;
		let sh = self.height as i32;
		let is_classic_or_xp = matches!(
			self.edition,
			WindowsEdition::Win31
				| WindowsEdition::Win95
				| WindowsEdition::Win98
				| WindowsEdition::WinMe
				| WindowsEdition::WinNt4
				| WindowsEdition::Win2000
				| WindowsEdition::WinXp
		);
		if is_classic_or_xp {
			let cols = st.window_ids.len().min(7) as i32;
			let rows = ((st.window_ids.len() as i32) + cols - 1) / cols;
			let cell = 44i32;
			let pad = 14i32;
			let box_w = (pad * 2 + cols * cell).max(200).min((sw - 16).max(64));
			let box_h = (pad * 2 + rows * cell + 34).min((sh - 16).max(80));
			let bx = ((sw - box_w) / 2).max(4);
			let by = ((sh - box_h) / 2).max(4);
			let r = Rect::new(bx, by, box_w, box_h);

			let is_xp = self.edition == WindowsEdition::WinXp;
			let face = if is_xp {
				Rgba8::new(0xEC, 0xE9, 0xD8, 0xFF)
			} else {
				Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF)
			};
			let hi_border = if is_xp {
				Rgba8::new(0x31, 0x6A, 0xC5, 0xFF)
			} else {
				Rgba8::new(0x00, 0x00, 0x80, 0xFF)
			};
			let fg = Rgba8::new(0x00, 0x00, 0x00, 0xFF);

			draw_soft_menu_shadow(&mut self.framebuffer, r, true, sh);
			draw_classic_bevel_rect(&mut self.framebuffer, r, face, false);

			let grid_w = cols * cell;
			let start_x = bx + (box_w - grid_w) / 2;
			let start_y = by + pad;
			let mut selected_title = String::new();
			for (i, &wid) in st.window_ids.iter().enumerate() {
				let c = (i as i32) % cols;
				let row = (i as i32) / cols;
				let tile = Rect::new(start_x + c * cell + 2, start_y + row * cell + 2, cell - 4, cell - 4);
				if tile.bottom() > by + box_h - 34 {
					break;
				}
				if i == sel {
					draw_rect_outline(&mut self.framebuffer, tile, hi_border);
					draw_rect_outline(
						&mut self.framebuffer,
						Rect::new(tile.x + 1, tile.y + 1, tile.w - 2, tile.h - 2),
						hi_border,
					);
				}
				if let Some(w) = self.windows.iter().find(|w| w.id == wid) {
					if i == sel {
						selected_title = w.title.clone();
					}
					draw_app_icon_32(
						&mut self.framebuffer,
						tile.x + (tile.w - 32) / 2,
						tile.y + (tile.h - 32) / 2,
						w.app,
						&self.real_icons,
					);
				}
			}
			let label_r = Rect::new(bx + 10, by + box_h - 32, (box_w - 20).max(20), 22);
			draw_classic_bevel_rect(&mut self.framebuffer, label_r, face, true);
			let title_shown = truncate_to_width(&selected_title, (label_r.w - 12).max(0));
			draw_text(&mut self.framebuffer, label_r.x + 6, label_r.y + 5, &title_shown, fg);
			return;
		}

		let is_aero = matches!(self.edition, WindowsEdition::WinVista | WindowsEdition::Win7);
		let is_win11 = self.edition == WindowsEdition::Win11;
		let visible = st.window_ids.len().min(6);
		let card_w = if is_aero { 148 } else { 156 };
		let card_h = if is_aero { 104 } else { 112 };
		let gap = if is_aero { 12 } else { 14 };
		let pad = if is_aero { 18 } else { 20 };
		let header_h = if is_aero { 28 } else { 0 };
		let box_w = (pad * 2 + visible as i32 * card_w + (visible as i32 - 1).max(0) * gap)
			.max(200)
			.min((sw - 16).max(160));
		let box_h = (pad * 2 + header_h + card_h).min((sh - 16).max(120));
		let bx = ((sw - box_w) / 2).max(4);
		let by = ((sh - box_h) / 2).max(4);
		let container = Rect::new(bx, by, box_w, box_h);

		if is_aero {
			let radii = SdfCornerRadii::uniform(7.0);
			let sdf_r = SdfRect::new(container.x, container.y, container.w, container.h);
			draw_soft_menu_shadow(&mut self.framebuffer, container, false, sh);
			rounded_corners_sdf::fill_rounded_rect_sdf_rgba32(
				&mut self.framebuffer.pixels,
				self.framebuffer.width,
				self.framebuffer.height,
				sdf_r,
				radii,
				SdfRgba::new(0xC8, 0xDC, 0xF0, 0xDC),
			);
			blend_fill_rect(
				&mut self.framebuffer,
				Rect::new(container.x + 2, container.y + 2, (container.w - 4).max(0), (container.h / 3).max(1)),
				Rgba8::new(0xFF, 0xFF, 0xFF, 0x38),
			);
			rounded_corners_sdf::stroke_rounded_rect_sdf_rgba32(
				&mut self.framebuffer.pixels,
				self.framebuffer.width,
				self.framebuffer.height,
				sdf_r,
				radii,
				1.0,
				SdfRgba::new(0x1E, 0x3E, 0x62, 0xD8),
			);
			let inner_r = SdfRect::new(container.x + 1, container.y + 1, (container.w - 2).max(0), (container.h - 2).max(0));
			rounded_corners_sdf::stroke_rounded_rect_sdf_rgba32(
				&mut self.framebuffer.pixels,
				self.framebuffer.width,
				self.framebuffer.height,
				inner_r,
				SdfCornerRadii::uniform(6.0),
				1.0,
				SdfRgba::new(0xFF, 0xFF, 0xFF, 0xB8),
			);
			let selected_title = self
				.windows
				.iter()
				.find(|w| w.id == st.window_ids[sel])
				.map(|w| w.title.clone())
				.unwrap_or_default();
			let top_title = truncate_to_width(&selected_title, (container.w - 36).max(0));
			draw_text(
				&mut self.framebuffer,
				container.x + 19,
				container.y + 13,
				&top_title,
				Rgba8::new(0xFF, 0xFF, 0xFF, 0x90),
			);
			draw_text(
				&mut self.framebuffer,
				container.x + 18,
				container.y + 12,
				&top_title,
				Rgba8::new(0x12, 0x20, 0x30, 0xFF),
			);
		} else if is_win11 {
			let radii = SdfCornerRadii::uniform(10.0);
			let sdf_r = SdfRect::new(container.x, container.y, container.w, container.h);
			draw_soft_menu_shadow(&mut self.framebuffer, container, false, sh);
			rounded_corners_sdf::fill_rounded_rect_sdf_rgba32(
				&mut self.framebuffer.pixels,
				self.framebuffer.width,
				self.framebuffer.height,
				sdf_r,
				radii,
				SdfRgba::new(0x20, 0x20, 0x24, 0xE8),
			);
			rounded_corners_sdf::stroke_rounded_rect_sdf_rgba32(
				&mut self.framebuffer.pixels,
				self.framebuffer.width,
				self.framebuffer.height,
				sdf_r,
				radii,
				1.0,
				SdfRgba::new(0x45, 0x45, 0x45, 0xFF),
			);
		} else {
			draw_soft_menu_shadow(&mut self.framebuffer, container, false, sh);
			blend_fill_rect(&mut self.framebuffer, container, Rgba8::new(0x1E, 0x22, 0x2A, 0xE8));
			draw_rect_outline(&mut self.framebuffer, container, Rgba8::new(0x45, 0x45, 0x45, 0xFF));
		}

		let row_y = container.y + pad + header_h;
		let accent = if is_win11 {
			Rgba8::new(0x60, 0xCD, 0xFF, 0xFF)
		} else if is_aero {
			Rgba8::new(0x3B, 0x93, 0xE8, 0xFF)
		} else {
			Rgba8::new(0x00, 0x78, 0xD7, 0xFF)
		};

		for (i, &wid) in st.window_ids.iter().take(visible).enumerate() {
			let cx = container.x + pad + (i as i32) * (card_w + gap);
			if cx + card_w > container.right() - 4 {
				break;
			}
			let card = Rect::new(cx, row_y, card_w, card_h);
			if i == sel {
				let outer = Rect::new(card.x - 2, card.y - 2, card.w + 4, card.h + 4);
				if is_aero {
					blend_fill_rect(&mut self.framebuffer, outer, Rgba8::new(0x8E, 0xCA, 0xFF, 0x88));
					draw_rect_outline(&mut self.framebuffer, outer, Rgba8::new(0xFF, 0xFF, 0xFF, 0xE8));
					draw_rect_outline(
						&mut self.framebuffer,
						Rect::new(outer.x + 1, outer.y + 1, outer.w - 2, outer.h - 2),
						accent,
					);
				} else {
					draw_rect_outline(&mut self.framebuffer, outer, accent);
					draw_rect_outline(
						&mut self.framebuffer,
						Rect::new(outer.x + 1, outer.y + 1, outer.w - 2, outer.h - 2),
						accent,
					);
				}
			}

			let card_bg = if is_aero {
				Rgba8::new(0xF6, 0xFA, 0xFF, 0xF4)
			} else {
				Rgba8::new(0x2B, 0x2F, 0x38, 0xF2)
			};
			let card_border = if is_aero {
				Rgba8::new(0x68, 0x84, 0xA4, 0xD8)
			} else {
				Rgba8::new(0x45, 0x4A, 0x54, 0xFF)
			};
			blend_fill_rect(&mut self.framebuffer, card, card_bg);
			draw_rect_outline(&mut self.framebuffer, card, card_border);

			if let Some(w) = self.windows.iter().find(|w| w.id == wid) {
				let title_fg = if is_aero {
					Rgba8::new(0x14, 0x20, 0x30, 0xFF)
				} else {
					Rgba8::new(0xF4, 0xF6, 0xFA, 0xFF)
				};
				draw_app_icon_16(
					&mut self.framebuffer,
					card.x + 6,
					card.y + 5,
					w.app,
					&self.real_icons,
				);
				let lbl = truncate_to_width(&w.title, (card.w - 30).max(0));
				draw_text(&mut self.framebuffer, card.x + 26, card.y + 7, &lbl, title_fg);

				// Mini window preview body inside card.
				let prev = Rect::new(card.x + 6, card.y + 24, (card.w - 12).max(8), (card.h - 30).max(8));
				let (prev_bg, prev_bar, prev_line) = match w.app {
					WasmAppKind::CmdPrompt => (
						Rgba8::new(0x0C, 0x0C, 0x0C, 0xFF),
						Rgba8::new(0x20, 0x24, 0x2C, 0xFF),
						Rgba8::new(0xCC, 0xCC, 0xCC, 0xFF),
					),
					WasmAppKind::PowerShell => (
						Rgba8::new(0x01, 0x24, 0x56, 0xFF),
						Rgba8::new(0x1A, 0x4C, 0x8A, 0xFF),
						Rgba8::new(0xDC, 0xEC, 0xFF, 0xFF),
					),
					WasmAppKind::TaskManager => (
						Rgba8::new(0x10, 0x1E, 0x16, 0xFF),
						Rgba8::new(0x24, 0x42, 0x30, 0xFF),
						Rgba8::new(0x20, 0xD8, 0x60, 0xFF),
					),
					_ => (
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
						Rgba8::new(0xDC, 0xE6, 0xF4, 0xFF),
						Rgba8::new(0x98, 0xA8, 0xBC, 0xFF),
					),
				};
				self.framebuffer.fill_rect(prev, prev_bg);
				self.framebuffer.fill_rect(Rect::new(prev.x, prev.y, prev.w, 10.min(prev.h)), prev_bar);
				if prev.h > 26 {
					self.framebuffer.fill_rect(Rect::new(prev.x + 6, prev.y + 16, (prev.w - 18).max(4), 2), prev_line);
					self.framebuffer.fill_rect(Rect::new(prev.x + 6, prev.y + 22, (prev.w - 28).max(4), 2), prev_line);
				}
				if prev.h > 34 {
					self.framebuffer.fill_rect(Rect::new(prev.x + 6, prev.y + 28, (prev.w - 22).max(4), 2), prev_line);
				}
				draw_rect_outline(&mut self.framebuffer, prev, card_border);
			}
		}
	}

	fn draw_shutdown_dialog(&mut self) {
		let dw = 320i32;
		let dh = 156i32;
		let dx = ((self.width as i32 - dw) / 2).max(8);
		let dy = ((self.height as i32 - dh) / 2).max(8);
		let r = Rect::new(dx, dy, dw, dh);
		let bg = Rgba8::new(0xEC, 0xEC, 0xEC, 0xFF);
		let title_bg = Rgba8::new(0x0A, 0x24, 0x6A, 0xFF);
		let fg = Rgba8::new(0x10, 0x10, 0x10, 0xFF);
		draw_soft_menu_shadow(&mut self.framebuffer, r, false, self.height as i32);
		draw_classic_bevel_rect(&mut self.framebuffer, r, bg, false);
		self.framebuffer
			.fill_rect(Rect::new(dx + 3, dy + 3, dw - 6, 22), title_bg);
		draw_text_bold(
			&mut self.framebuffer,
			dx + 10,
			dy + 8,
			"Shut Down Windows",
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		);
		let close_r = Rect::new(dx + dw - 24, dy + 5, 18, 18);
		draw_classic_bevel_rect(&mut self.framebuffer, close_r, Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF), false);
		draw_text(&mut self.framebuffer, close_r.x + 5, close_r.y + 3, "X", fg);
		draw_text(
			&mut self.framebuffer,
			dx + 16,
			dy + 42,
			"What do you want the computer to do?",
			fg,
		);
		let combo_r = Rect::new(dx + 16, dy + 64, dw - 32, 22);
		self.framebuffer
			.fill_rect(combo_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		draw_rect_outline(&mut self.framebuffer, combo_r, Rgba8::new(0x70, 0x70, 0x70, 0xFF));
		draw_text(&mut self.framebuffer, combo_r.x + 6, combo_r.y + 5, "Shut down", fg);
		let ok_r = Rect::new(dx + dw - 164, dy + dh - 34, 72, 24);
		let cancel_r = Rect::new(dx + dw - 84, dy + dh - 34, 72, 24);
		draw_classic_bevel_rect(&mut self.framebuffer, ok_r, Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF), false);
		draw_text(&mut self.framebuffer, ok_r.x + 26, ok_r.y + 6, "OK", fg);
		draw_classic_bevel_rect(&mut self.framebuffer, cancel_r, Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF), false);
		draw_text(&mut self.framebuffer, cancel_r.x + 16, cancel_r.y + 6, "Cancel", fg);
	}

	fn draw_find_replace_dialog(&mut self, dlg: &FindReplaceDialogState) {
		let dw = 340i32;
		let dh = if dlg.replace_mode { 148 } else { 114 };
		let dx = ((self.width as i32 - dw) / 2).max(8);
		let dy = ((self.height as i32 - dh) / 2).max(8);
		let r = Rect::new(dx, dy, dw, dh);
		let bg = Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF);
		let title_bg = Rgba8::new(0x0A, 0x24, 0x6A, 0xFF);
		let fg = Rgba8::new(0x10, 0x10, 0x10, 0xFF);
		draw_soft_menu_shadow(&mut self.framebuffer, r, false, self.height as i32);
		draw_classic_bevel_rect(&mut self.framebuffer, r, bg, false);
		self.framebuffer
			.fill_rect(Rect::new(dx + 3, dy + 3, dw - 6, 22), title_bg);
		draw_text_bold(
			&mut self.framebuffer,
			dx + 10,
			dy + 8,
			if dlg.replace_mode { "Replace" } else { "Find" },
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		);
		let close_r = Rect::new(dx + dw - 24, dy + 5, 18, 18);
		draw_classic_bevel_rect(&mut self.framebuffer, close_r, Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF), false);
		draw_text(&mut self.framebuffer, close_r.x + 5, close_r.y + 3, "X", fg);

		draw_text(&mut self.framebuffer, dx + 12, dy + 39, "Find what:", fg);
		let find_field = Rect::new(dx + 76, dy + 34, dw - 170, 22);
		self.framebuffer
			.fill_rect(find_field, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		draw_rect_outline(
			&mut self.framebuffer,
			find_field,
			if dlg.active_field == 0 {
				Rgba8::new(0x00, 0x66, 0xCC, 0xFF)
			} else {
				Rgba8::new(0x80, 0x80, 0x80, 0xFF)
			},
		);
		draw_text_clipped(
			&mut self.framebuffer,
			find_field.x + 4,
			find_field.y + 5,
			find_field.x + find_field.w - 4,
			&dlg.find_query,
			fg,
		);
		let find_btn = Rect::new(dx + dw - 86, dy + 34, 76, 22);
		draw_classic_bevel_rect(&mut self.framebuffer, find_btn, Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF), false);
		draw_text(&mut self.framebuffer, find_btn.x + 10, find_btn.y + 5, "Find Next", fg);

		if dlg.replace_mode {
			draw_text(&mut self.framebuffer, dx + 12, dy + 67, "Replace:", fg);
			let repl_field = Rect::new(dx + 76, dy + 62, dw - 170, 22);
			self.framebuffer
				.fill_rect(repl_field, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			draw_rect_outline(
				&mut self.framebuffer,
				repl_field,
				if dlg.active_field == 1 {
					Rgba8::new(0x00, 0x66, 0xCC, 0xFF)
				} else {
					Rgba8::new(0x80, 0x80, 0x80, 0xFF)
				},
			);
			draw_text_clipped(
				&mut self.framebuffer,
				repl_field.x + 4,
				repl_field.y + 5,
				repl_field.x + repl_field.w - 4,
				&dlg.replace_text,
				fg,
			);
			let repl_btn = Rect::new(dx + dw - 86, dy + 62, 76, 22);
			draw_classic_bevel_rect(&mut self.framebuffer, repl_btn, Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF), false);
			draw_text(&mut self.framebuffer, repl_btn.x + 14, repl_btn.y + 5, "Replace", fg);
		}

		let cancel_btn = Rect::new(dx + dw - 86, dy + dh - 30, 76, 22);
		draw_classic_bevel_rect(&mut self.framebuffer, cancel_btn, Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF), false);
		draw_text(&mut self.framebuffer, cancel_btn.x + 18, cancel_btn.y + 5, "Cancel", fg);

		if !dlg.status.is_empty() {
			draw_text_clipped(
				&mut self.framebuffer,
				dx + 12,
				dy + dh - 24,
				dx + dw - 94,
				&dlg.status,
				Rgba8::new(0x40, 0x40, 0x40, 0xFF),
			);
		}
	}

	pub fn build_status_json(&mut self) -> usize {
		let summary = self.session.session_summary();
		let (maj, min, build) = effective_version_tuple(self.edition, self.sub_edition);
		let tb_h = taskbar_height_for(self.edition);
		let tb_y = self.height as i32 - tb_h;
		let mut popup_rects: Vec<serde_json::Value> = Vec::new();
		let push_popup = |out: &mut Vec<serde_json::Value>, r: Rect| {
			if r.w > 0 && r.h > 0 {
				out.push(serde_json::json!({
					"x": r.x,
					"y": r.y,
					"width": r.w,
					"height": r.h,
				}));
			}
		};
		if tb_h > 0 && (self.start_open || self.start_anim.current_frame().visible) {
			match self.edition {
				WindowsEdition::Win8 | WindowsEdition::Win81 => {
					push_popup(&mut popup_rects, Rect::new(0, 0, self.width as i32, self.height as i32));
				}
				WindowsEdition::Win10 => {
					let layout = compute_win10_start_layout(
						&self.win10_start,
						self.width as i32,
						self.height as i32,
						tb_h,
					);
					push_popup(
						&mut popup_rects,
						Rect::new(
							layout.panel_rect.x,
							layout.panel_rect.y,
							layout.panel_rect.w,
							layout.panel_rect.h,
						),
					);
				}
				WindowsEdition::Win11 => {
					let layout = compute_win11_start_layout(
						&self.win11_start,
						self.width as i32,
						self.height as i32,
						Win11TaskbarAlignment::Center,
					);
					push_popup(
						&mut popup_rects,
						Rect::new(
							layout.panel_rect.x,
							layout.panel_rect.y,
							layout.panel_rect.w,
							layout.panel_rect.h,
						),
					);
				}
				_ => {
					push_popup(&mut popup_rects, self.start_menu_rect(tb_y));
					if let Some(cat) = self.start_category {
						push_popup(&mut popup_rects, self.start_submenu_rect(tb_y, cat));
					}
				}
			}
		}
		if self.search_open && matches!(self.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
			let sf = self.search_flyout_layout();
			push_popup(&mut popup_rects, sf.panel);
		}
		if let Some(cm) = self.context_menu.as_ref() {
			push_popup(&mut popup_rects, cm.rect());
		}
		if tb_h > 0 && self.start_open && self.profile_menu.open {
			let pm_layout = self.current_profile_menu_layout(tb_y, tb_h);
			let r = pm_layout.menu_rect;
			push_popup(&mut popup_rects, Rect::new(r.x, r.y, r.w, r.h));
		}
		if tb_h > 0 && self.active_flyout != TrayFlyout::None {
			push_popup(&mut popup_rects, self.tray_flyout_rect(tb_y, tb_h));
		}
		if let Some(mb) = self.open_menubar {
			if let Some(win) = self.windows.iter().find(|w| w.id == mb.win_id && !w.minimized) {
				let bounds = self.effective_bounds(win);
				let metrics = self.window_chrome_metrics(bounds, win.maximized);
				if let Some(drop_r) = self.menubar_dropdown_rect(win, metrics.client_rect, mb.menu_idx) {
					push_popup(&mut popup_rects, drop_r);
				}
			}
		}
		if let Some(ref active) = self.active_file_dialog {
			push_popup(&mut popup_rects, active.bounds);
		}
		if let Some(ref active) = self.active_font_dialog {
			push_popup(&mut popup_rects, active.bounds);
		}
		self.status_json = serde_json::json!({
			"engine": "native-win",
			"edition": self.effective_edition_name(),
			"version": format!("{}.{}.{}", maj, min, build),
			"width": self.width,
			"height": self.height,
			"frames": self.frame_count,
			"startOpen": self.start_open,
			"searchOpen": self.search_open,
			"startAllPrograms": self.start_all_programs,
			"contextMenuOpen": self.context_menu.is_some(),
			"fileDialogOpen": self.active_file_dialog.is_some(),
			"fontDialogOpen": self.active_font_dialog.is_some(),
			"trayFlyout": self.active_flyout.tag(),
			"popupRects": popup_rects,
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
				"resizable": w.resizable,
				"exeReplacementMode": if w.exe_replacement_mode_primary { "real_exe_primary" } else { "native_port_only" },
				"activeRenderer": w.active_renderer_tag(),
				"exeFramesRendered": w.exe_frames_rendered,
				"nativePortTicks": w.native_port_ticks,
				"vabBundleId": w.vab_bundle_id,
			})).collect::<Vec<_>>(),
		})
		.to_string();
		self.status_json.len()
	}

	/// Serializes the active desktop, open windows (Z-order, bounds, maximize/minimize state,
	/// active focus), desktop icon positions, active wallpaper preset, clock, and edition into
	/// a raw VBS2 snapshot container with IEEE CRC-32 verification.
	pub fn save_snapshot(&self) -> Result<Vec<u8>, String> {
		let slug = vbs2_wasm_slug_for_edition(self.edition);
		let (maj, min, build) = self.edition.version_tuple();
		let family = if self.edition == WindowsEdition::Win31 {
			"win16"
		} else if matches!(
			self.edition,
			WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe
		) {
			"win9x"
		} else {
			"winnt"
		};
		let font_smoothing_mode = match self.edition {
			WindowsEdition::Win31
			| WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000 => Vbs2FontSmoothingMode::Aliased1Bit,
			WindowsEdition::WinXp | WindowsEdition::WinVista | WindowsEdition::Win7 => {
				Vbs2FontSmoothingMode::ClearTypeGdiRgb
			}
			WindowsEdition::Win8
			| WindowsEdition::Win81
			| WindowsEdition::Win10
			| WindowsEdition::Win11 => Vbs2FontSmoothingMode::DirectWriteClearType,
		};
		let dwm_enabled = matches!(
			self.edition,
			WindowsEdition::WinVista
				| WindowsEdition::Win7
				| WindowsEdition::Win8
				| WindowsEdition::Win81
				| WindowsEdition::Win10
				| WindowsEdition::Win11
		);
		let uxtheme_enabled = !matches!(
			self.edition,
			WindowsEdition::Win31
				| WindowsEdition::Win95
				| WindowsEdition::Win98
				| WindowsEdition::WinMe
				| WindowsEdition::WinNt4
				| WindowsEdition::Win2000
		);
		let tb_h = taskbar_height_for(self.edition).clamp(0, u8::MAX as i32) as u8;
		let titlebar_h: u8 = if !uxtheme_enabled {
			22
		} else if matches!(
			self.edition,
			WindowsEdition::WinXp | WindowsEdition::WinVista | WindowsEdition::Win7
		) {
			28
		} else {
			30
		};

		let mut windows = Vec::with_capacity(self.windows.len());
		let mut hot_resume_apps = Vec::with_capacity(self.windows.len());
		for (idx, win) in self.windows.iter().enumerate() {
			let class_name = encode_wasm_app_kind(win.app);
			windows.push(Vbs2WindowRecord {
				hwnd: win.id,
				parent_hwnd: 0,
				pid: 0x1000 + win.id,
				tid: 0x2000 + win.id,
				order: idx as u16,
				x: win.bounds.x.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
				y: win.bounds.y.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
				w: win.bounds.w.clamp(0, u16::MAX as i32) as u16,
				h: win.bounds.h.clamp(0, u16::MAX as i32) as u16,
				class_name: class_name.clone(),
				title: win.title.clone(),
			});
			hot_resume_apps.push(Vbs2HotResumeApp {
				default_hwnd: win.id,
				app_id: class_name.clone(),
				source_pe: win.exe.clone(),
				class_name,
				title: win.title.clone(),
			});
		}

		// Encode extended desktop + window state into VBS2_REGION_SHELL_DESKTOP ("NWW1" v1).
		let mut desktop_blob = Vec::with_capacity(256 + self.windows.len() * 64);
		desktop_blob.extend_from_slice(b"NWW1");
		desktop_blob.extend_from_slice(&1u16.to_le_bytes());
		desktop_blob.push(vbs2_wasm_sub_edition_to_u8(self.sub_edition));
		desktop_blob.push(self.wallpaper_preset.id() as u8);
		desktop_blob.extend_from_slice(&self.active_win_id.unwrap_or(0).to_le_bytes());
		desktop_blob.extend_from_slice(&self.clock_year.to_le_bytes());
		desktop_blob.extend_from_slice(&self.clock_month.to_le_bytes());
		desktop_blob.extend_from_slice(&self.clock_day.to_le_bytes());
		desktop_blob.extend_from_slice(&self.clock_hour.to_le_bytes());
		desktop_blob.extend_from_slice(&self.clock_minute.to_le_bytes());
		desktop_blob.push(self.desktop_icon_size);
		desktop_blob.push(self.desktop_sort_mode);
		desktop_blob.push(u8::from(self.taskbar_locked));

		let icon_count = u16::try_from(self.desktop_icons.len())
			.map_err(|_| "too many desktop icons for VBS2 snapshot".to_string())?;
		desktop_blob.extend_from_slice(&icon_count.to_le_bytes());
		for icon in &self.desktop_icons {
			let lbl = icon.label.as_bytes();
			let lbl_len = lbl.len().min(u16::MAX as usize) as u16;
			desktop_blob.extend_from_slice(&lbl_len.to_le_bytes());
			desktop_blob.extend_from_slice(&lbl[..lbl_len as usize]);
			for v in [icon.rect.x, icon.rect.y, icon.rect.w, icon.rect.h] {
				desktop_blob.extend_from_slice(&v.to_le_bytes());
			}
		}

		let win_ext_count = u16::try_from(self.windows.len())
			.map_err(|_| "too many windows for VBS2 snapshot".to_string())?;
		desktop_blob.extend_from_slice(&win_ext_count.to_le_bytes());
		for win in &self.windows {
			desktop_blob.extend_from_slice(&win.id.to_le_bytes());
			let wflags = (u8::from(win.maximized))
				| (u8::from(win.minimized) << 1)
				| (u8::from(win.resizable) << 2);
			desktop_blob.push(wflags);
			for v in [win.bounds.x, win.bounds.y, win.bounds.w, win.bounds.h] {
				desktop_blob.extend_from_slice(&v.to_le_bytes());
			}
			if win.app == WasmAppKind::Notepad {
				let line_count = win.lines.len().min(u16::MAX as usize) as u16;
				desktop_blob.extend_from_slice(&line_count.to_le_bytes());
				for line in win.lines.iter().take(line_count as usize) {
					let raw = line.as_bytes();
					let len = raw.len().min(u16::MAX as usize) as u16;
					desktop_blob.extend_from_slice(&len.to_le_bytes());
					desktop_blob.extend_from_slice(&raw[..len as usize]);
				}
			} else {
				desktop_blob.extend_from_slice(&0u16.to_le_bytes());
			}
		}

		let snap = Vbs2Snapshot {
			edition: Vbs2EditionMeta {
				edition_id: edition_id_from_slug(slug),
				id: slug.to_string(),
				name: self.edition.display_name().to_string(),
				family: family.to_string(),
				version: format!("{maj}.{min}"),
				build,
				theme_name: slug.to_string(),
				font_smoothing_mode,
				dwm_enabled,
				uxtheme_enabled,
				viewport_w: self.width.min(u16::MAX as u32) as u16,
				viewport_h: self.height.min(u16::MAX as u32) as u16,
				taskbar_h: tb_h,
				titlebar_h,
				wallpaper_id: format!("preset:{}", self.wallpaper_preset.id()),
				wallpaper_name: vbs2_wasm_wallpaper_name(self.wallpaper_preset).to_string(),
				era_frame: slug.to_string(),
			},
			shell_handles: Vbs2ShellHandles {
				tray: 0x0001_0002,
				start_btn: 0x0001_0003,
				task_band: 0x0001_0004,
				tray_notify: 0x0001_0005,
				tray_clock: 0x0001_0006,
				progman: 0x0001_0007,
				def_view: 0x0001_0008,
				list_view: 0x0001_0009,
			},
			next_hwnd: self.next_win_id,
			windows,
			hot_resume_apps,
			heap_regions: vec![Vbs2HeapRegion {
				region_id: VBS2_REGION_SHELL_DESKTOP,
				owner_hwnd: 0,
				base_addr: 0,
				flags: VBS2_HEAP_FLAG_DIRTY | VBS2_HEAP_FLAG_FIRST_PARTY,
				name: "shell.desktop.state".to_string(),
				data: desktop_blob,
			}],
		};

		encode_vbs2_raw(&snap).map_err(|e| e.to_string())
	}

	/// Restores the desktop, wallpaper preset, edition, clock, desktop icon positions (with
	/// selection cleared), and open windows from a raw VBS2 snapshot container.
	pub fn restore_snapshot(&mut self, bytes: &[u8]) -> Result<(), String> {
		let snap = decode_vbs2_raw(bytes).map_err(|e| e.to_string())?;
		let target_edition = vbs2_wasm_edition_from_slug(&snap.edition.id)
			.ok_or_else(|| format!("VBS2 unknown edition slug: {}", snap.edition.id))?;

		let ext = snap
			.heap_regions
			.iter()
			.find(|r| r.region_id == VBS2_REGION_SHELL_DESKTOP)
			.map(|r| parse_wasm_desktop_blob(&r.data))
			.transpose()?;

		let target_sub = ext
			.as_ref()
			.map(|e| e.sub_edition)
			.unwrap_or(ClassicSubEdition::None);
		let target_w = (snap.edition.viewport_w as u32).clamp(MIN_DIM, MAX_DIM);
		let target_h = (snap.edition.viewport_h as u32).clamp(MIN_DIM, MAX_DIM);

		if self.edition != target_edition || self.sub_edition != target_sub {
			let saved_font = self.font_atlas.clone();
			let saved_font_bold = self.font_atlas_bold.clone();
			let saved_font_small = self.font_atlas_small.clone();
			let saved_font_large = self.font_atlas_large.clone();
			let saved_mono = self.mono_font_atlas.clone();
			*self = Self::new_with_sub(target_edition, target_sub, target_w, target_h);
			self.font_atlas = saved_font;
			self.font_atlas_bold = saved_font_bold;
			self.font_atlas_small = saved_font_small;
			self.font_atlas_large = saved_font_large;
			self.mono_font_atlas = saved_mono;
		} else if self.width != target_w || self.height != target_h {
			self.resize(target_w, target_h);
		}

		// Clear existing windows and transient interactive state before rebuilding.
		self.windows.clear();
		self.active_win_id = None;
		self.dragging = None;
		self.resizing = None;
		self.maximized_drag_pending = None;
		self.last_titlebar_click = None;
		self.open_menubar = None;
		self.painting_win = None;
		self.cmd_selecting_win = None;
		self.captured_caption_btn = None;
		self.explorer_col_resizing = None;
		self.start_open = false;
		self.search_open = false;
		self.task_view_open = false;
		self.start_all_programs = false;
		self.start_category = None;
		self.start_selected_idx = None;
		self.start_hover_left = None;
		self.start_hover_right = None;
		self.context_menu = None;
		self.alt_tab_state = None;
		self.shutdown_dialog_open = false;
		self.find_replace_dialog = None;
		self.rename_explorer_target = None;
		self.active_flyout = TrayFlyout::None;
		self.hovered_desktop_icon = None;
		self.dragging_icon = None;
		self.pending_host_launch = None;

		if let Some(ref d) = ext {
			self.clock_year = d.clock_year;
			self.clock_month = d.clock_month;
			self.clock_day = d.clock_day;
			self.clock_hour = d.clock_hour;
			self.clock_minute = d.clock_minute;
			self.desktop_icon_size = d.desktop_icon_size;
			self.desktop_sort_mode = d.desktop_sort_mode;
			self.taskbar_locked = d.taskbar_locked;
			self.apply_wallpaper_preset(d.wallpaper_preset);

			for (idx, (lbl, rect)) in d.icon_positions.iter().enumerate() {
				if let Some(icon) = self
					.desktop_icons
					.iter_mut()
					.find(|ic| ic.label == *lbl)
				{
					icon.rect = *rect;
				} else if let Some(icon) = self.desktop_icons.get_mut(idx) {
					icon.rect = *rect;
				}
			}
		} else {
			self.apply_wallpaper_preset(WallpaperPreset::EditionDefault);
		}

		// Always clear desktop icon selection on restore.
		for icon in &mut self.desktop_icons {
			icon.selected = false;
		}
		self.hovered_desktop_icon = None;
		self.dragging_icon = None;

		// Reconstruct open windows in exact saved Z-order (bottom to top).
		let mut sorted_windows = snap.windows.clone();
		sorted_windows.sort_by_key(|w| w.order);
		let mut max_win_id = 0u32;
		for (idx, wrec) in sorted_windows.iter().enumerate() {
			let app = decode_wasm_app_kind(&wrec.class_name).unwrap_or(WasmAppKind::Explorer);
			let _ = self.open_app_window_internal(app, false);
			if let Some(win) = self.windows.last_mut() {
				win.id = wrec.hwnd;
				max_win_id = max_win_id.max(wrec.hwnd);
				win.title = wrec.title.clone();
				win.anim_from = None;
				if let Some(wext) = ext.as_ref().and_then(|e| {
					e.windows
						.iter()
						.find(|ew| ew.id == wrec.hwnd)
						.or_else(|| e.windows.get(idx))
				}) {
					win.bounds = wext.bounds;
					win.maximized = wext.maximized;
					win.minimized = wext.minimized;
					win.resizable = wext.resizable;
					if win.app == WasmAppKind::Notepad && !wext.notepad_lines.is_empty() {
						win.lines = wext.notepad_lines.clone();
					}
				} else {
					win.bounds = Rect::new(
						wrec.x as i32,
						wrec.y as i32,
						wrec.w as i32,
						wrec.h as i32,
					);
					win.maximized = false;
					win.minimized = false;
				}
				win.invalidate_frame_cache();
			}
		}

		self.next_win_id = snap.next_hwnd.max(max_win_id.saturating_add(1)).max(1);
		let desired_focus = ext.as_ref().and_then(|e| e.active_win_id);
		self.active_win_id = desired_focus.filter(|&fid| {
			self.windows
				.iter()
				.any(|w| w.id == fid && !w.minimized)
		});
		self.cached_desktop_rev = self.cached_desktop_rev.wrapping_add(1);
		self.dirty = true;
		Ok(())
	}
}

struct WasmDesktopExt {
	sub_edition: ClassicSubEdition,
	wallpaper_preset: WallpaperPreset,
	active_win_id: Option<u32>,
	clock_year: u32,
	clock_month: u32,
	clock_day: u32,
	clock_hour: u32,
	clock_minute: u32,
	desktop_icon_size: u8,
	desktop_sort_mode: u8,
	taskbar_locked: bool,
	icon_positions: Vec<(String, Rect)>,
	windows: Vec<WasmWindowExt>,
}

struct WasmWindowExt {
	id: u32,
	maximized: bool,
	minimized: bool,
	resizable: bool,
	bounds: Rect,
	notepad_lines: Vec<String>,
}

fn vbs2_wasm_slug_for_edition(edition: WindowsEdition) -> &'static str {
	match edition {
		WindowsEdition::Win31 => "win31",
		WindowsEdition::Win95 => "win95",
		WindowsEdition::Win98 => "win98",
		WindowsEdition::WinMe => "winme",
		WindowsEdition::WinNt4 => "winnt4",
		WindowsEdition::Win2000 => "win2k",
		WindowsEdition::WinXp => "winxp",
		WindowsEdition::WinVista => "winvista",
		WindowsEdition::Win7 => "win7",
		WindowsEdition::Win8 => "win8",
		WindowsEdition::Win81 => "win81",
		WindowsEdition::Win10 => "win10",
		WindowsEdition::Win11 => "win11",
	}
}

fn vbs2_wasm_edition_from_slug(slug: &str) -> Option<WindowsEdition> {
	match slug {
		"win31" => Some(WindowsEdition::Win31),
		"win95" => Some(WindowsEdition::Win95),
		"win98" => Some(WindowsEdition::Win98),
		"winme" => Some(WindowsEdition::WinMe),
		"winnt4" => Some(WindowsEdition::WinNt4),
		"win2k" => Some(WindowsEdition::Win2000),
		"winxp" => Some(WindowsEdition::WinXp),
		"winvista" => Some(WindowsEdition::WinVista),
		"win7" => Some(WindowsEdition::Win7),
		"win8" => Some(WindowsEdition::Win8),
		"win81" => Some(WindowsEdition::Win81),
		"win10" => Some(WindowsEdition::Win10),
		"win11" => Some(WindowsEdition::Win11),
		_ => None,
	}
}

fn vbs2_wasm_sub_edition_to_u8(sub: ClassicSubEdition) -> u8 {
	match sub {
		ClassicSubEdition::None => 0,
		ClassicSubEdition::Win101 => 1,
		ClassicSubEdition::Win203 => 2,
		ClassicSubEdition::Win30 => 3,
	}
}

fn vbs2_wasm_sub_edition_from_u8(v: u8) -> ClassicSubEdition {
	match v {
		1 => ClassicSubEdition::Win101,
		2 => ClassicSubEdition::Win203,
		3 => ClassicSubEdition::Win30,
		_ => ClassicSubEdition::None,
	}
}

fn vbs2_wasm_wallpaper_from_u8(v: u8) -> WallpaperPreset {
	match v {
		1 => WallpaperPreset::NoneSolid,
		2 => WallpaperPreset::Bliss,
		3 => WallpaperPreset::Win7,
		4 => WallpaperPreset::Win81,
		5 => WallpaperPreset::Win10,
		6 => WallpaperPreset::Win11,
		_ => WallpaperPreset::EditionDefault,
	}
}

fn vbs2_wasm_wallpaper_name(preset: WallpaperPreset) -> &'static str {
	match preset {
		WallpaperPreset::EditionDefault => "Default Windows",
		WallpaperPreset::NoneSolid => "(None)",
		WallpaperPreset::Bliss => "Bliss",
		WallpaperPreset::Win7 => "Windows 7",
		WallpaperPreset::Win81 => "Windows 8.1",
		WallpaperPreset::Win10 => "Windows 10",
		WallpaperPreset::Win11 => "Windows 11",
	}
}

fn encode_wasm_app_kind(app: WasmAppKind) -> String {
	match app {
		WasmAppKind::CmdPrompt => "CmdPrompt".to_string(),
		WasmAppKind::PowerShell => "PowerShell".to_string(),
		WasmAppKind::Explorer => "Explorer".to_string(),
		WasmAppKind::TaskManager => "TaskManager".to_string(),
		WasmAppKind::ControlPanel => "ControlPanel".to_string(),
		WasmAppKind::Notepad => "Notepad".to_string(),
		WasmAppKind::WordPad => "WordPad".to_string(),
		WasmAppKind::Calculator => "Calculator".to_string(),
		WasmAppKind::Paint => "Paint".to_string(),
		WasmAppKind::RegEdit => "RegEdit".to_string(),
		WasmAppKind::WinVer => "WinVer".to_string(),
		WasmAppKind::SystemInfo => "SystemInfo".to_string(),
		WasmAppKind::RunDialog => "RunDialog".to_string(),
		WasmAppKind::ProgramManager => "ProgramManager".to_string(),
		WasmAppKind::MsDosExecutive => "MsDosExecutive".to_string(),
		WasmAppKind::DisplayProperties => "DisplayProperties".to_string(),
		WasmAppKind::FolderOptions => "FolderOptions".to_string(),
		WasmAppKind::HelpAndSupport => "HelpAndSupport".to_string(),
		WasmAppKind::InternetExplorer => "InternetExplorer".to_string(),
		WasmAppKind::RecompApplet(kind) => format!("RecompApplet:{kind:?}"),
	}
}

fn decode_wasm_app_kind(token: &str) -> Option<WasmAppKind> {
	match token {
		"CmdPrompt" => Some(WasmAppKind::CmdPrompt),
		"PowerShell" => Some(WasmAppKind::PowerShell),
		"Explorer" => Some(WasmAppKind::Explorer),
		"TaskManager" => Some(WasmAppKind::TaskManager),
		"ControlPanel" => Some(WasmAppKind::ControlPanel),
		"Notepad" => Some(WasmAppKind::Notepad),
		"WordPad" => Some(WasmAppKind::WordPad),
		"Calculator" => Some(WasmAppKind::Calculator),
		"Paint" => Some(WasmAppKind::Paint),
		"RegEdit" => Some(WasmAppKind::RegEdit),
		"WinVer" => Some(WasmAppKind::WinVer),
		"SystemInfo" => Some(WasmAppKind::SystemInfo),
		"RunDialog" => Some(WasmAppKind::RunDialog),
		"ProgramManager" => Some(WasmAppKind::ProgramManager),
		"MsDosExecutive" => Some(WasmAppKind::MsDosExecutive),
		"DisplayProperties" => Some(WasmAppKind::DisplayProperties),
		"FolderOptions" => Some(WasmAppKind::FolderOptions),
		"HelpAndSupport" => Some(WasmAppKind::HelpAndSupport),
		"InternetExplorer" => Some(WasmAppKind::InternetExplorer),
		other => other.strip_prefix("RecompApplet:").and_then(|name| {
			let kind = match name {
				"Winmine" => RecompAppletKind::Winmine,
				"FreeCell" => RecompAppletKind::FreeCell,
				"Solitaire" => RecompAppletKind::Solitaire,
				"Spider" => RecompAppletKind::Spider,
				"Hearts" => RecompAppletKind::Hearts,
				"Charmap" => RecompAppletKind::Charmap,
				"SndVol32" => RecompAppletKind::SndVol32,
				"Osk" => RecompAppletKind::Osk,
				"MPlay32" => RecompAppletKind::MPlay32,
				_ => return None,
			};
			Some(WasmAppKind::RecompApplet(kind))
		}),
	}
}

fn parse_wasm_desktop_blob(data: &[u8]) -> Result<WasmDesktopExt, String> {
	let mut cur = 0usize;
	let take = |cur: &mut usize, n: usize| -> Result<&[u8], String> {
		let end = cur
			.checked_add(n)
			.ok_or_else(|| "VBS2 wasm desktop blob overflow".to_string())?;
		if end > data.len() {
			return Err("VBS2 wasm desktop blob truncated".to_string());
		}
		let slice = &data[*cur..end];
		*cur = end;
		Ok(slice)
	};
	let read_u8 = |cur: &mut usize| -> Result<u8, String> { Ok(take(cur, 1)?[0]) };
	let read_u16 = |cur: &mut usize| -> Result<u16, String> {
		let b = take(cur, 2)?;
		Ok(u16::from_le_bytes([b[0], b[1]]))
	};
	let read_u32 = |cur: &mut usize| -> Result<u32, String> {
		let b = take(cur, 4)?;
		Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
	};
	let read_i32 = |cur: &mut usize| -> Result<i32, String> {
		let b = take(cur, 4)?;
		Ok(i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
	};

	let magic = take(&mut cur, 4)?;
	if magic != b"NWW1" {
		return Err("VBS2 wasm desktop blob magic mismatch".to_string());
	}
	let version = read_u16(&mut cur)?;
	if version != 1 {
		return Err(format!("VBS2 wasm desktop blob unsupported version {version}"));
	}
	let sub_edition = vbs2_wasm_sub_edition_from_u8(read_u8(&mut cur)?);
	let wallpaper_preset = vbs2_wasm_wallpaper_from_u8(read_u8(&mut cur)?);
	let active_raw = read_u32(&mut cur)?;
	let active_win_id = if active_raw == 0 { None } else { Some(active_raw) };
	let clock_year = read_u32(&mut cur)?;
	let clock_month = read_u32(&mut cur)?;
	let clock_day = read_u32(&mut cur)?;
	let clock_hour = read_u32(&mut cur)?;
	let clock_minute = read_u32(&mut cur)?;
	let desktop_icon_size = read_u8(&mut cur)?;
	let desktop_sort_mode = read_u8(&mut cur)?;
	let taskbar_locked = read_u8(&mut cur)? != 0;

	let icon_count = read_u16(&mut cur)? as usize;
	let mut icon_positions = Vec::with_capacity(icon_count);
	for _ in 0..icon_count {
		let lbl_len = read_u16(&mut cur)? as usize;
		let lbl_raw = take(&mut cur, lbl_len)?;
		let label = std::str::from_utf8(lbl_raw)
			.map_err(|_| "VBS2 desktop icon label invalid UTF-8".to_string())?
			.to_string();
		let rx = read_i32(&mut cur)?;
		let ry = read_i32(&mut cur)?;
		let rw = read_i32(&mut cur)?;
		let rh = read_i32(&mut cur)?;
		icon_positions.push((label, Rect::new(rx, ry, rw, rh)));
	}

	let win_count = read_u16(&mut cur)? as usize;
	let mut windows = Vec::with_capacity(win_count);
	for _ in 0..win_count {
		let id = read_u32(&mut cur)?;
		let wflags = read_u8(&mut cur)?;
		let maximized = (wflags & 1) != 0;
		let minimized = (wflags & 2) != 0;
		let resizable = (wflags & 4) != 0;
		let bx = read_i32(&mut cur)?;
		let by = read_i32(&mut cur)?;
		let bw = read_i32(&mut cur)?;
		let bh = read_i32(&mut cur)?;
		let line_count = read_u16(&mut cur)? as usize;
		let mut notepad_lines = Vec::with_capacity(line_count);
		for _ in 0..line_count {
			let len = read_u16(&mut cur)? as usize;
			let raw = take(&mut cur, len)?;
			let s = std::str::from_utf8(raw)
				.map_err(|_| "VBS2 notepad line invalid UTF-8".to_string())?;
			notepad_lines.push(s.to_string());
		}
		windows.push(WasmWindowExt {
			id,
			maximized,
			minimized,
			resizable,
			bounds: Rect::new(bx, by, bw, bh),
			notepad_lines,
		});
	}

	Ok(WasmDesktopExt {
		sub_edition,
		wallpaper_preset,
		active_win_id,
		clock_year,
		clock_month,
		clock_day,
		clock_hour,
		clock_minute,
		desktop_icon_size,
		desktop_sort_mode,
		taskbar_locked,
		icon_positions,
		windows,
	})
}

fn draw_taskbar_bg(surf: &mut Surface, width: i32, tb_y: i32, tb_h: i32, edition: WindowsEdition) {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => {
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
		WindowsEdition::Win98 | WindowsEdition::Win2000 => {
			let face = Rgba8::new(0xC3, 0xC7, 0xCB, 0xFF);
			surf.fill_rect(Rect::new(0, tb_y, width, tb_h), face);
			surf.fill_rect(Rect::new(0, tb_y + 1, width, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		}
		WindowsEdition::Win95
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4 => {
			surf.fill_rect(Rect::new(0, tb_y, width, tb_h), Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF));
			surf.fill_rect(Rect::new(0, tb_y, width, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		}
		WindowsEdition::Win11 => {
			blend_fill_rect(surf, Rect::new(0, tb_y, width, tb_h), Rgba8::new(0xF3, 0xF4, 0xF6, 0xF0));
			surf.fill_rect(Rect::new(0, tb_y, width, 1), Rgba8::new(0xD8, 0xDC, 0xE2, 0xFF));
		}
		_ => {
			blend_fill_rect(surf, Rect::new(0, tb_y, width, tb_h), Rgba8::new(0x14, 0x18, 0x20, 0xF2));
			surf.fill_rect(Rect::new(0, tb_y, width, 1), Rgba8::new(0x2A, 0x34, 0x44, 0xFF));
		}
	}
}

fn with_argb32_surface(
	surf: &mut Surface,
	argb: &mut Vec<u32>,
	f: impl FnOnce(&mut [u32], i32, i32),
) {
	let w = surf.width as i32;
	let h = surf.height as i32;
	let count = (surf.width as usize) * (surf.height as usize);
	argb.clear();
	argb.reserve(count.saturating_sub(argb.capacity()));
	for px in surf.pixels.chunks_exact(4) {
		let val = ((px[3] as u32) << 24)
			| ((px[0] as u32) << 16)
			| ((px[1] as u32) << 8)
			| (px[2] as u32);
		argb.push(val);
	}
	f(argb, w, h);
	for (dst, &src) in surf.pixels.chunks_exact_mut(4).zip(argb.iter()) {
		dst[0] = ((src >> 16) & 0xFF) as u8;
		dst[1] = ((src >> 8) & 0xFF) as u8;
		dst[2] = (src & 0xFF) as u8;
		dst[3] = ((src >> 24) & 0xFF) as u8;
	}
}

fn draw_start_button(
	surf: &mut Surface,
	r: Rect,
	edition: WindowsEdition,
	open: bool,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => {
			let orb_id = if open { ICON_ID_START_ORB_PRESSED } else { ICON_ID_START_ORB_NORMAL };
			let orb_r = Rect::new(r.x, r.y - 7, 54, 54);
			if !try_blit_real_icon(surf, real_icons, orb_id, orb_r) {
				try_blit_real_icon(surf, real_icons, ICON_ID_START_ORB_NORMAL, orb_r);
			}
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
				start_menu_exact::vcenter_y(r.y, r.h, 12).max(r.y + 2),
				"start",
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			);
		}
		_ => {
			let face = if matches!(edition, WindowsEdition::Win98 | WindowsEdition::Win2000) {
				Rgba8::new(0xC3, 0xC7, 0xCB, 0xFF)
			} else {
				Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF)
			};
			draw_classic_bevel_rect(surf, r, face, open);
			let shift = if open { 1 } else { 0 };
			let flag_r = Rect::new(r.x + 3 + shift, start_menu_exact::vcenter_y(r.y, r.h, 16) + shift, 16, 16);
			if !try_blit_real_icon(surf, real_icons, ICON_ID_START_FLAG, flag_r) {
				draw_classic_windows_flag_16(surf, flag_r.x, flag_r.y);
			}
			draw_text_bold(
				surf,
				r.x + 21 + shift,
				start_menu_exact::vcenter_y(r.y, r.h, 11) + shift,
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
	surf.fill_rect(Rect::new(r.x, r.y, r.w, 1), tl_out);
	surf.fill_rect(Rect::new(r.x, r.y, 1, r.h), tl_out);
	surf.fill_rect(Rect::new(r.x, r.y + r.h - 1, r.w, 1), br_out);
	surf.fill_rect(Rect::new(r.x + r.w - 1, r.y, 1, r.h), br_out);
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
	surf.fill_rect(Rect::new(x + 1, y + 4, 2, 2), black);
	surf.fill_rect(Rect::new(x + 2, y + 7, 2, 2), black);
	surf.fill_rect(Rect::new(x + 1, y + 10, 2, 2), black);
	surf.fill_rect(Rect::new(x + 4, y + 2, 11, 12), black);
	surf.fill_rect(Rect::new(x + 5, y + 3, 4, 4), red);
	surf.fill_rect(Rect::new(x + 10, y + 4, 4, 4), green);
	surf.fill_rect(Rect::new(x + 5, y + 8, 4, 4), blue);
	surf.fill_rect(Rect::new(x + 10, y + 9, 4, 4), yellow);
}

fn pack_surface_u32(surf: &Surface) -> (u32, u32, Vec<u32>) {
	let mut out = Vec::with_capacity((surf.width * surf.height) as usize);
	for px in surf.pixels.chunks_exact(4) {
		out.push(u32::from_le_bytes([px[0], px[1], px[2], px[3]]));
	}
	(surf.width, surf.height, out)
}

fn blend_fill_rect(surf: &mut Surface, r: Rect, col: Rgba8) {
	if r.w <= 0 || r.h <= 0 || col.a == 0 {
		return;
	}
	let x0 = r.x.max(0);
	let y0 = r.y.max(0);
	let x1 = (r.x + r.w).min(surf.width as i32);
	let y1 = (r.y + r.h).min(surf.height as i32);
	for y in y0..y1 {
		for x in x0..x1 {
			surf.blend_pixel(x, y, col);
		}
	}
}

fn edition_has_no_menu_shadow(edition: WindowsEdition) -> bool {
	matches!(
		edition,
		WindowsEdition::Win31
			| WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
	)
}

fn menu_shadow_max_y(surf: &Surface, edition: WindowsEdition) -> i32 {
	let tb_h = taskbar_height_for(edition);
	if tb_h > 0 {
		(surf.height as i32 - tb_h).max(0)
	} else {
		surf.height as i32
	}
}

/// Flush, attached 4-layer soft alpha drop shadow hugging the right and bottom edges of a menu,
/// clamped strictly above `max_y` (taskbar top). Draws nothing on Classic (Win 3.1/95/98/ME/NT4).
fn draw_soft_menu_shadow(surf: &mut Surface, rect: Rect, is_classic: bool, max_y: i32) {
	if is_classic || rect.w <= 0 || rect.h <= 0 {
		return;
	}
	const ALPHAS: [u8; 4] = [0x24, 0x16, 0x0C, 0x05];
	let limit_y = max_y.min(surf.height as i32);
	let right = rect.x + rect.w;
	let bottom = rect.y + rect.h;
	for layer in 1..=4i32 {
		let col = Rgba8::new(0x00, 0x00, 0x00, ALPHAS[(layer - 1) as usize]);
		let ry0 = rect.y + layer;
		let ry1 = (bottom + layer - 1).min(limit_y);
		if ry1 > ry0 {
			blend_fill_rect(surf, Rect::new(right + layer - 1, ry0, 1, ry1 - ry0), col);
		}
		let by = bottom + layer - 1;
		if by >= 0 && by < limit_y && rect.w > 0 {
			blend_fill_rect(surf, Rect::new(rect.x + layer, by, rect.w, 1), col);
		}
	}
}

fn draw_aero_left_hover_pill(surf: &mut Surface, r: Rect) {
	if r.w <= 0 || r.h <= 0 {
		return;
	}
	let top = Rgba8::new(0xEB, 0xF5, 0xFF, 0xFF);
	let bot = Rgba8::new(0xCE, 0xE4, 0xFE, 0xFF);
	for dy in 0..r.h {
		let t = dy as f32 / (r.h - 1).max(1) as f32;
		surf.fill_rect(Rect::new(r.x, r.y + dy, r.w, 1), top.lerp(bot, t));
	}
	draw_rect_outline(surf, r, Rgba8::new(0x7D, 0xA2, 0xCE, 0xFF));
	if r.w > 2 && r.h > 2 {
		draw_rect_outline(
			surf,
			Rect::new(r.x + 1, r.y + 1, r.w - 2, r.h - 2),
			Rgba8::new(0xF4, 0xF9, 0xFF, 0xFF),
		);
	}
}

fn draw_aero_right_hover_pill(surf: &mut Surface, r: Rect) {
	if r.w <= 0 || r.h <= 0 {
		return;
	}
	for dy in 0..r.h {
		let t = dy as f32 / (r.h - 1).max(1) as f32;
		let a = (46.0 + (20.0 - 46.0) * t).round() as u8;
		blend_fill_rect(surf, Rect::new(r.x, r.y + dy, r.w, 1), Rgba8::new(0xFF, 0xFF, 0xFF, a));
	}
	let border = Rgba8::new(0xFF, 0xFF, 0xFF, 0x5C);
	blend_fill_rect(surf, Rect::new(r.x, r.y, r.w, 1), border);
	blend_fill_rect(surf, Rect::new(r.x, r.y + r.h - 1, r.w, 1), border);
	if r.h > 2 {
		blend_fill_rect(surf, Rect::new(r.x, r.y + 1, 1, r.h - 2), border);
		blend_fill_rect(surf, Rect::new(r.x + r.w - 1, r.y + 1, 1, r.h - 2), border);
	}
}

fn host_app_icon_id(host_id: &str) -> Option<u32> {
	match host_id.trim().to_ascii_lowercase().as_str() {
		"vscode" | "code" | "vs code" | "visual studio code" => Some(ICON_ID_VSCODE),
		"claude" | "claude-desktop" => Some(ICON_ID_CLAUDE),
		"cursor" => Some(ICON_ID_CURSOR),
		"opencode" | "opencode-desktop" => Some(ICON_ID_OPENCODE),
		"antigravity" => Some(ICON_ID_ANTIGRAVITY),
		"vesktop" | "discord" => Some(ICON_ID_VESKTOP),
		"prism-launcher" | "prism" | "prismlauncher" | "prism launcher" | "prism launcher (mc)" | "minecraft" => {
			Some(ICON_ID_PRISM_LAUNCHER)
		}
		"vapp-idafree" | "idafree" | "ida free" => Some(ICON_ID_IDAFREE),
		"vapp-notepadpp" | "notepadpp" | "notepad++" => Some(ICON_ID_NOTEPADPP),
		"vapp-dev-cpp" | "vapp-dev-cpp@win2k" | "devcpp" | "dev-cpp" | "dev-c++" | "devc++" | "dev c++" => Some(ICON_ID_DEVCPP),
		_ => None,
	}
}

fn search_entry_icon_id(entry: &SearchEntry) -> Option<u32> {
	match entry.target {
		SearchActionTarget::HostApp(hid) => host_app_icon_id(hid),
		_ => None,
	}
}

fn app_icon_id(app: WasmAppKind) -> u32 {
	match app {
		WasmAppKind::Explorer => ICON_ID_EXPLORER,
		WasmAppKind::CmdPrompt => ICON_ID_CMD,
		WasmAppKind::PowerShell => ICON_ID_POWERSHELL,
		WasmAppKind::Notepad | WasmAppKind::WordPad => ICON_ID_NOTEPAD,
		WasmAppKind::Calculator => ICON_ID_CALC,
		WasmAppKind::Paint => ICON_ID_MSPAINT,
		WasmAppKind::ControlPanel | WasmAppKind::DisplayProperties | WasmAppKind::FolderOptions => {
			ICON_ID_CONTROL_PANEL
		}
		WasmAppKind::TaskManager => ICON_ID_TASKMGR,
		WasmAppKind::RunDialog => ICON_ID_RUN,
		WasmAppKind::WinVer | WasmAppKind::HelpAndSupport => ICON_ID_HELP,
		WasmAppKind::InternetExplorer => ICON_ID_BROWSER,
		WasmAppKind::SystemInfo | WasmAppKind::RegEdit => ICON_ID_COMPUTER,
		WasmAppKind::MsDosExecutive | WasmAppKind::ProgramManager => ICON_ID_EXPLORER,
		WasmAppKind::RecompApplet(_) => ICON_ID_COMPUTER,
	}
}

#[allow(dead_code)]
fn explorer_entry_icon_id(name: &str, detail: &str, app: WasmAppKind) -> u32 {
	if let Some(id) = host_app_icon_id(detail).or_else(|| host_app_icon_id(name)) {
		return id;
	}
	let lower = name.to_ascii_lowercase();
	if app == WasmAppKind::ControlPanel {
		return ICON_ID_CONTROL_PANEL;
	}
	if lower.contains("vs code") || lower.contains("visual studio code") {
		return ICON_ID_VSCODE;
	} else if lower.contains("claude") {
		return ICON_ID_CLAUDE;
	} else if lower.contains("cursor") {
		return ICON_ID_CURSOR;
	} else if lower.contains("opencode") {
		return ICON_ID_OPENCODE;
	} else if lower.contains("antigravity") {
		return ICON_ID_ANTIGRAVITY;
	} else if lower.contains("vesktop") {
		return ICON_ID_VESKTOP;
	} else if lower.contains("prism") {
		return ICON_ID_PRISM_LAUNCHER;
	}
	if lower.contains("local disk") || lower.contains("(c:)") || detail.contains("Local Disk") {
		ICON_ID_HARD_DISK
	} else if lower.contains("cd") || lower.contains("dvd") {
		ICON_ID_CD_DRIVE
	} else if lower.contains("floppy") || lower.contains("(a:)") {
		ICON_ID_FLOPPY
	} else if lower.contains("control panel") {
		ICON_ID_CONTROL_PANEL
	} else if lower.contains("network") {
		ICON_ID_NETWORK
	} else if lower.contains("browser") || lower.contains("internet") || lower.contains("edge") {
		ICON_ID_BROWSER
	} else if lower.contains("search") {
		ICON_ID_SEARCH
	} else if lower.contains("favorite") {
		ICON_ID_FAVORITES
	} else if lower.contains("librar") || lower.contains("documents") || lower.contains("pictures") {
		ICON_ID_LIBRARIES
	} else if lower.contains("recycle") {
		ICON_ID_RECYCLE_BIN
	} else if lower.contains("computer") || lower.contains("this pc") {
		ICON_ID_COMPUTER
	} else if lower.contains("powershell") {
		ICON_ID_POWERSHELL
	} else if lower.contains("cmd") {
		ICON_ID_CMD
	} else if lower.contains("notepad") || lower.ends_with(".txt") || lower.ends_with(".ini") || lower.ends_with(".log") {
		ICON_ID_NOTEPAD
	} else if lower.contains("calc") {
		ICON_ID_CALC
	} else if lower.contains("paint") {
		ICON_ID_MSPAINT
	} else if lower.contains("taskmgr") {
		ICON_ID_TASKMGR
	} else {
		ICON_ID_FOLDER
	}
}

/// Premultiplied-alpha bilinear/box-area RGBA icon blit via `vibe_win::ported::tray_flyouts::icon_resample`.
fn blit_real_icon_rgba(
	surf: &mut Surface,
	src_w: u32,
	src_h: u32,
	src_rgba: &[u8],
	dst: Rect,
) {
	if src_w == 0 || src_h == 0 || dst.w <= 0 || dst.h <= 0 {
		return;
	}
	blit_rgba_bilinear_premul(
		&mut surf.pixels,
		surf.width,
		surf.height,
		dst.x,
		dst.y,
		dst.w as u32,
		dst.h as u32,
		src_rgba,
		src_w,
		src_h,
	);
}

fn try_blit_real_icon(
	surf: &mut Surface,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
	icon_id: u32,
	dst: Rect,
) -> bool {
	if let Some((w, h, rgba)) = real_icons.get(&icon_id) {
		blit_real_icon_rgba(surf, *w, *h, rgba, dst);
		true
	} else {
		false
	}
}

/// Crisp authentic Windows PowerShell blue `#012456` `>_` console icon (never reuses `cmd.png`).
fn draw_powershell_icon(surf: &mut Surface, dst: Rect) {
	if dst.w < 8 || dst.h < 8 {
		return;
	}
	let pad_x = (dst.w / 16).max(1);
	let pad_y = (dst.h / 10).max(1);
	let body = Rect::new(
		dst.x + pad_x,
		dst.y + pad_y,
		(dst.w - pad_x * 2).max(6),
		(dst.h - pad_y * 2).max(6),
	);
	let title_h = (body.h / 4).max(3);
	surf.fill_rect(body, Rgba8::new(0x01, 0x24, 0x56, 0xFF));
	surf.fill_rect(Rect::new(body.x, body.y, body.w, title_h), Rgba8::new(0x4C, 0x98, 0xE8, 0xFF));
	draw_rect_outline(surf, body, Rgba8::new(0xA4, 0xCC, 0xF6, 0xFF));

	let thick = (dst.w / 14).max(1);
	let gx = body.x + (body.w / 4).max(3);
	let gy = body.y + title_h + ((body.h - title_h) / 2);
	let arm = ((body.h - title_h) / 4).max(2);
	let white = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
	for step in 0..=arm {
		surf.fill_rect(Rect::new(gx + step, gy - arm + step, thick, thick), white);
		surf.fill_rect(Rect::new(gx + step, gy + arm - step, thick, thick), white);
	}
	let ux = gx + arm + thick + 2;
	let uw = (body.w / 4).max(3);
	surf.fill_rect(Rect::new(ux, gy + arm, uw, thick), Rgba8::new(0xA8, 0xDC, 0xFF, 0xFF));
}

fn try_blit_msstyles_part(
	surf: &mut Surface,
	parts: &HashMap<u32, (u32, u32, [u16; 4], Vec<u8>)>,
	part_id: u32,
	rect: Rect,
) -> bool {
	if rect.w <= 0 || rect.h <= 0 {
		return false;
	}
	let Some((w, h, margins, rgba)) = parts.get(&part_id) else {
		return false;
	};
	let sm = SizingMargins::new(
		margins[0] as u32,
		margins[1] as u32,
		margins[2] as u32,
		margins[3] as u32,
	);
	let Some(ns) = NineSliceBitmap::new(*w, *h, rgba, sm) else {
		return false;
	};
	draw_9slice_rgba32(
		&mut surf.pixels,
		surf.width as usize,
		surf.height as usize,
		ThemeRect::new(rect.x, rect.y, rect.w, rect.h),
		&ns,
	);
	true
}

fn try_blit_msstyles_part_with_fallback(
	surf: &mut Surface,
	parts: &HashMap<u32, (u32, u32, [u16; 4], Vec<u8>)>,
	preferred_id: u32,
	fallback_id: u32,
	rect: Rect,
) -> bool {
	if try_blit_msstyles_part(surf, parts, preferred_id, rect) {
		return true;
	}
	preferred_id != fallback_id && try_blit_msstyles_part(surf, parts, fallback_id, rect)
}

fn try_blit_app_icon(
	surf: &mut Surface,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
	app: WasmAppKind,
	dst: Rect,
) -> bool {
	if app == WasmAppKind::PowerShell {
		if try_blit_real_icon(surf, real_icons, ICON_ID_POWERSHELL, dst) {
			return true;
		}
		draw_powershell_icon(surf, dst);
		return true;
	}
	try_blit_real_icon(surf, real_icons, app_icon_id(app), dst)
}

fn shell_app_icon_to_wasm_app(icon: ShellAppIcon) -> Option<WasmAppKind> {
	match icon {
		ShellAppIcon::FileExplorer | ShellAppIcon::Photos => Some(WasmAppKind::Explorer),
		ShellAppIcon::CommandPrompt | ShellAppIcon::Terminal => Some(WasmAppKind::CmdPrompt),
		ShellAppIcon::PowerShell => Some(WasmAppKind::PowerShell),
		ShellAppIcon::Notepad | ShellAppIcon::Document => Some(WasmAppKind::Notepad),
		ShellAppIcon::Calculator => Some(WasmAppKind::Calculator),
		ShellAppIcon::Paint | ShellAppIcon::SnippingTool => Some(WasmAppKind::Paint),
		ShellAppIcon::TaskManager => Some(WasmAppKind::TaskManager),
		ShellAppIcon::Settings => Some(WasmAppKind::ControlPanel),
		ShellAppIcon::Edge => Some(WasmAppKind::InternetExplorer),
		_ => None,
	}
}

fn overlay_shell_app_real_icon(
	surf: &mut Surface,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
	icon: ShellAppIcon,
	app_id: &str,
	dst: Rect,
	clear_bg: Rgba8,
) {
	if let Some(hid) = host_app_icon_id(app_id) {
		if real_icons.contains_key(&hid) {
			surf.fill_rect(dst, clear_bg);
			let _ = try_blit_real_icon(surf, real_icons, hid, dst);
			return;
		}
	}
	if let Some(app) = shell_app_icon_to_wasm_app(icon) {
		let has_real = app == WasmAppKind::PowerShell || real_icons.contains_key(&app_icon_id(app));
		if has_real {
			surf.fill_rect(dst, clear_bg);
			let _ = try_blit_app_icon(surf, real_icons, app, dst);
		}
	}
}

fn draw_win10_taskbar_bg(surf: &mut Surface, width: i32, tb_y: i32, tb_h: i32) {
	for dy in 0..tb_h {
		let y = tb_y + dy;
		if dy == 0 {
			blend_fill_rect(surf, Rect::new(0, y, width, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0x1A));
		} else {
			let shade = if dy < tb_h / 2 { 0x10 } else { 0x18 };
			blend_fill_rect(surf, Rect::new(0, y, width, 1), Rgba8::new(shade, shade, shade, 0xE2));
		}
	}
}

fn draw_win10_start_button(surf: &mut Surface, r: Rect, open: bool, hovered: bool) {
	if open {
		blend_fill_rect(surf, r, Rgba8::new(0xFF, 0xFF, 0xFF, 0x26));
	} else if hovered {
		blend_fill_rect(surf, r, Rgba8::new(0xFF, 0xFF, 0xFF, 0x1A));
	}
	let fg = if hovered || open {
		Rgba8::new(0x42, 0x9C, 0xE3, 0xFF)
	} else {
		Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
	};
	let cx = r.x + r.w / 2;
	let cy = r.y + r.h / 2;
	for dx in -8..=7i32 {
		if dx == -1 {
			continue; // 1px vertical mullion
		}
		let t = (dx + 8) as f32 / 15.0;
		let half_h = (5.0 + 3.0 * t).round() as i32;
		for dy in -half_h..=half_h {
			if dy == 0 {
				continue; // 1px horizontal mullion
			}
			surf.set_pixel(cx + dx, cy + dy, fg);
		}
	}
}

fn draw_win10_search_box(
	surf: &mut Surface,
	r: Rect,
	hovered: bool,
	focused: bool,
	query: &str,
	caret_on: bool,
) {
	let bg = if focused || hovered {
		Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
	} else {
		Rgba8::new(0xF2, 0xF2, 0xF2, 0xFF)
	};
	surf.fill_rect(r, bg);
	if focused {
		draw_rect_outline(surf, r, Rgba8::new(0x00, 0x78, 0xD7, 0xFF));
		surf.fill_rect(Rect::new(r.x + 1, r.y + r.h - 2, (r.w - 2).max(1), 1), Rgba8::new(0x00, 0x78, 0xD7, 0xFF));
	} else {
		draw_rect_outline(surf, r, Rgba8::new(0xCC, 0xCC, 0xCC, 0xFF));
	}
	let mx = r.x + 16;
	let my = r.y + r.h / 2 - 1;
	let glass_col = if focused {
		Rgba8::new(0x00, 0x78, 0xD7, 0xFF)
	} else {
		Rgba8::new(0x28, 0x28, 0x28, 0xFF)
	};
	for dy in -5..=5i32 {
		for dx in -5..=5i32 {
			let d2 = dx * dx + dy * dy;
			if (16..=27).contains(&d2) {
				surf.set_pixel(mx + dx, my + dy, glass_col);
			}
		}
	}
	for step in 4..=8i32 {
		surf.set_pixel(mx - step, my + step, glass_col);
		surf.set_pixel(mx - step + 1, my + step, glass_col);
	}
	let text_x = r.x + 32;
	let text_y = r.y + ((r.h - 12) / 2).max(2);
	if query.is_empty() {
		let label = truncate_to_width("Type here to search", (r.w - 40).max(20));
		draw_text(
			surf,
			text_x,
			text_y,
			&label,
			Rgba8::new(0x44, 0x44, 0x44, 0xFF),
		);
		if focused && caret_on {
			surf.fill_rect(Rect::new(text_x, r.y + 7, 1, (r.h - 14).max(10)), Rgba8::new(0x11, 0x11, 0x11, 0xFF));
		}
	} else {
		let label = truncate_to_width(query, (r.w - 44).max(20));
		draw_text(
			surf,
			text_x,
			text_y,
			&label,
			Rgba8::new(0x11, 0x11, 0x11, 0xFF),
		);
		if focused && caret_on {
			let cx = (text_x + measure_text(&label) + 1).min(r.x + r.w - 6);
			surf.fill_rect(Rect::new(cx, r.y + 7, 1, (r.h - 14).max(10)), Rgba8::new(0x11, 0x11, 0x11, 0xFF));
		}
	}
}

fn draw_win10_task_view_button(surf: &mut Surface, r: Rect, hovered: bool) {
	if hovered {
		blend_fill_rect(surf, r, Rgba8::new(0xFF, 0xFF, 0xFF, 0x1A));
	}
	let fg = Rgba8::new(0xF4, 0xF4, 0xF4, 0xFF);
	let x0 = r.x + (r.w - 16) / 2;
	let y0 = r.y + (r.h - 12) / 2;
	draw_rect_outline(surf, Rect::new(x0, y0 + 2, 11, 8), fg);
	draw_rect_outline(surf, Rect::new(x0 + 5, y0, 11, 8), fg);
	surf.fill_rect(Rect::new(x0 + 2, y0 + 11, 12, 1), fg);
}

fn draw_win10_ethernet_icon(surf: &mut Surface, r: Rect, connected: bool, fg: Rgba8) {
	let x0 = r.x + (r.w - 14) / 2;
	let y0 = r.y + (r.h - 12) / 2;
	draw_rect_outline(surf, Rect::new(x0, y0, 10, 8), fg);
	surf.fill_rect(Rect::new(x0 + 4, y0 + 8, 2, 2), fg);
	surf.fill_rect(Rect::new(x0 + 2, y0 + 10, 6, 1), fg);
	surf.fill_rect(Rect::new(x0 + 11, y0 + 2, 3, 5), fg);
	surf.fill_rect(Rect::new(x0 + 12, y0 + 7, 1, 4), fg);
	if !connected {
		let red = Rgba8::new(0xE8, 0x38, 0x38, 0xFF);
		for i in 0..5 {
			surf.set_pixel(x0 + 9 + i, y0 + 7 + i, red);
			surf.set_pixel(x0 + 13 - i, y0 + 7 + i, red);
		}
	}
}

fn draw_win10_action_center_icon(surf: &mut Surface, r: Rect, fg: Rgba8) {
	let x0 = r.x + (r.w - 14) / 2;
	let y0 = r.y + (r.h - 12) / 2;
	draw_rect_outline(surf, Rect::new(x0, y0, 14, 10), fg);
	surf.fill_rect(Rect::new(x0 + 3, y0 + 3, 8, 1), fg);
	surf.fill_rect(Rect::new(x0 + 3, y0 + 6, 6, 1), fg);
	surf.set_pixel(x0 + 9, y0 + 10, fg);
	surf.set_pixel(x0 + 10, y0 + 11, fg);
	surf.set_pixel(x0 + 11, y0 + 10, fg);
}

fn window_menubar_height(app: WasmAppKind, edition: WindowsEdition) -> i32 {
	match app {
		WasmAppKind::TaskManager => {
			if edition == WindowsEdition::Win11 {
				0
			} else {
				22
			}
		}
		WasmAppKind::Notepad => 22,
		WasmAppKind::WordPad => {
			if wordpad_chrome_for(edition) == WordPadChromeMode::Ribbon {
				0
			} else {
				22
			}
		}
		WasmAppKind::RegEdit => 20,
		WasmAppKind::Calculator => {
			if calc_edition_for(edition).has_win32_menubar() {
				20
			} else {
				0
			}
		}
		WasmAppKind::Paint => 20,
		WasmAppKind::ControlPanel | WasmAppKind::Explorer => 0,
		WasmAppKind::ProgramManager => 20,
		_ => 0,
	}
}

fn window_menubar_headers(app: WasmAppKind, edition: WindowsEdition) -> Vec<(&'static str, i32, i32)> {
	match app {
		WasmAppKind::Notepad => vec![
			("File", 4, 34),
			("Edit", 38, 36),
			("Format", 74, 52),
			("View", 126, 40),
			("Help", 166, 38),
		],
		WasmAppKind::WordPad => {
			if wordpad_chrome_for(edition) == WordPadChromeMode::Ribbon {
				Vec::new()
			} else {
				vec![
					("File", 4, 34),
					("Edit", 38, 36),
					("View", 74, 38),
					("Insert", 112, 44),
					("Format", 156, 52),
					("Help", 208, 38),
				]
			}
		}
		WasmAppKind::ControlPanel | WasmAppKind::Explorer => Vec::new(),
		WasmAppKind::ProgramManager => vec![
			("File", 4, 34),
			("Options", 38, 56),
			("Window", 94, 54),
			("Help", 148, 38),
		],
		WasmAppKind::Calculator => vec![
			("Edit", 4, 36),
			("View", 40, 42),
			("Help", 82, 38),
		],
		WasmAppKind::Paint => vec![
			("File", 4, 34),
			("Edit", 38, 36),
			("Image", 74, 48),
			("Colors", 122, 52),
		],
		WasmAppKind::TaskManager => {
			if edition == WindowsEdition::Win11 {
				Vec::new()
			} else {
				vec![
					("File", 4, 38),
					("Options", 42, 56),
					("View", 98, 42),
					("Help", 140, 40),
				]
			}
		}
		WasmAppKind::RegEdit => vec![
			("File", 4, 36),
			("Edit", 40, 40),
			("View", 80, 42),
			("Favorites", 122, 66),
			("Help", 188, 40),
		],
		_ => Vec::new(),
	}
}

fn window_menubar_items(
	win: &NativeWasmWindow,
	menu_idx: usize,
	_edition: WindowsEdition,
) -> Vec<ContextMenuItem> {
	match win.app {
		WasmAppKind::Notepad | WasmAppKind::WordPad => match menu_idx {
			0 => vec![
				ContextMenuItem::item("&New\tCtrl+N", ContextAction::NotepadNew),
				ContextMenuItem::item("&Open...\tCtrl+O", ContextAction::NotepadOpen),
				ContextMenuItem::item("&Save\tCtrl+S", ContextAction::NotepadSave),
				ContextMenuItem::item("Save &As...", ContextAction::NotepadSaveAs),
				ContextMenuItem::item("E&xit", ContextAction::WindowClose).sep(),
			],
			1 => {
				let can_undo = !win.undo_stack.is_empty()
					|| (win.app == WasmAppKind::WordPad && !win.wordpad.undo_stack.is_empty());
				vec![
					ContextMenuItem::item("&Undo\tCtrl+Z", ContextAction::EditUndo).with_enabled(can_undo),
					ContextMenuItem::item("Cu&t\tCtrl+X", ContextAction::EditCut).sep(),
					ContextMenuItem::item("&Copy\tCtrl+C", ContextAction::EditCopy),
					ContextMenuItem::item("&Paste\tCtrl+V", ContextAction::EditPaste),
					ContextMenuItem::item("De&lete\tDel", ContextAction::EditDelete),
					ContextMenuItem::item("&Find...\tCtrl+F", ContextAction::NotepadFind).sep(),
					ContextMenuItem::item("&Replace...\tCtrl+H", ContextAction::NotepadReplace),
					ContextMenuItem::item("Select &All\tCtrl+A", ContextAction::EditSelectAll).sep(),
				]
			}
			2 => vec![
				ContextMenuItem::item("&Word Wrap", ContextAction::NotepadWordWrap)
					.with_checked(win.notepad_word_wrap),
				ContextMenuItem::item("&Font...", ContextAction::NotepadFont),
			],
			3 => vec![
				ContextMenuItem::item("&Status Bar", ContextAction::NotepadStatusBar)
					.with_checked(win.notepad_show_status_bar),
			],
			_ => vec![
				ContextMenuItem::item("View &Help", ContextAction::OpenHelpSupport),
				ContextMenuItem::item("&About Windows", ContextAction::NotepadAbout).sep(),
			],
		},
		WasmAppKind::ProgramManager => match menu_idx {
			0 => vec![
				ContextMenuItem::item("&Run...", ContextAction::StartRun),
				ContextMenuItem::item("E&xit Windows...", ContextAction::WindowClose).sep(),
			],
			1 => vec![
				ContextMenuItem::item("&Auto Arrange", ContextAction::NoOp),
				ContextMenuItem::item("&Minimize on Use", ContextAction::NoOp),
			],
			2 => vec![
				ContextMenuItem::item("&Cascade", ContextAction::TaskbarCascade),
				ContextMenuItem::item("&Tile", ContextAction::TaskbarTileHorizontal),
				ContextMenuItem::item("&Arrange Icons", ContextAction::DesktopRefresh),
			],
			_ => vec![
				ContextMenuItem::item("&Contents", ContextAction::OpenHelpSupport),
				ContextMenuItem::item("&About Program Manager...", ContextAction::NotepadAbout).sep(),
			],
		},
		WasmAppKind::Explorer | WasmAppKind::ControlPanel => match menu_idx {
			0 => vec![
				ContextMenuItem::item("&New Folder", ContextAction::ExplorerNewFolder),
				ContextMenuItem::item("&Close", ContextAction::WindowClose).sep(),
			],
			1 => vec![
				ContextMenuItem::item("Cu&t\tCtrl+X", ContextAction::ExplorerCut),
				ContextMenuItem::item("&Copy\tCtrl+C", ContextAction::ExplorerCopy),
				ContextMenuItem::item("&Paste\tCtrl+V", ContextAction::ExplorerPaste),
				ContextMenuItem::item("Select &All\tCtrl+A", ContextAction::EditSelectAll).sep(),
			],
			2 => vec![
				ContextMenuItem::item("&Refresh\tF5", ContextAction::ExplorerRefresh),
			],
			3 => vec![
				ContextMenuItem::item("Folder &Options...", ContextAction::ExplorerFolderOptions),
			],
			_ => vec![
				ContextMenuItem::item("&Help and Support", ContextAction::OpenHelpSupport),
				ContextMenuItem::item("&About Windows", ContextAction::NotepadAbout).sep(),
			],
		},
		WasmAppKind::Calculator => match menu_idx {
			0 => vec![
				ContextMenuItem::item("&Copy\tCtrl+C", ContextAction::NoOp),
				ContextMenuItem::item("&Paste\tCtrl+V", ContextAction::NoOp),
			],
			1 => {
				let sci = win.calc.scientific;
				vec![
					ContextMenuItem::item("&Standard", ContextAction::CalcStandard).with_radio(!sci),
					ContextMenuItem::item("&Scientific", ContextAction::CalcScientific).with_radio(sci),
				]
			}
			_ => vec![
				ContextMenuItem::item("&Help Topics", ContextAction::OpenHelpSupport),
				ContextMenuItem::item("&About Calculator", ContextAction::NotepadAbout).sep(),
			],
		},
		WasmAppKind::Paint => match menu_idx {
			0 => vec![
				ContextMenuItem::item("&New\tCtrl+N", ContextAction::PaintNew),
				ContextMenuItem::item("&Open...\tCtrl+O", ContextAction::PaintOpen),
				ContextMenuItem::item("Save &As...", ContextAction::PaintSaveAs),
				ContextMenuItem::item("E&xit", ContextAction::WindowClose).sep(),
			],
			1 => vec![
				ContextMenuItem::item("&Undo\tCtrl+Z", ContextAction::PaintUndo),
				ContextMenuItem::item("Clear &Selection", ContextAction::PaintClearSelection).sep(),
			],
			2 => vec![
				ContextMenuItem::item("Flip &Horizontal", ContextAction::PaintFlipH),
				ContextMenuItem::item("Flip &Vertical", ContextAction::PaintFlipV),
				ContextMenuItem::item("&Invert Colors", ContextAction::PaintInvert).sep(),
				ContextMenuItem::item("&Clear Image", ContextAction::PaintClear),
			],
			_ => vec![
				ContextMenuItem::item("Swap Fg/Bg Colors", ContextAction::PaintSwapColors),
				ContextMenuItem::item("Reset Palette", ContextAction::PaintResetPalette),
			],
		},
		WasmAppKind::TaskManager => match menu_idx {
			0 => vec![
				ContextMenuItem::item("&New Task (Run...)", ContextAction::TaskMgrNewTask),
				ContextMenuItem::item("E&xit Task Manager", ContextAction::WindowClose).sep(),
			],
			1 => vec![
				ContextMenuItem::item("&Always On Top", ContextAction::TaskMgrAlwaysOnTop).with_checked(true),
			],
			2 => vec![
				ContextMenuItem::item("&Refresh Now\tF5", ContextAction::TaskMgrRefresh),
			],
			_ => vec![
				ContextMenuItem::item("Task Manager &Help Topics", ContextAction::OpenHelpSupport),
				ContextMenuItem::item("&About Task Manager", ContextAction::NotepadAbout).sep(),
			],
		},
		WasmAppKind::RegEdit => match menu_idx {
			0 => vec![
				ContextMenuItem::item("E&xit", ContextAction::WindowClose),
			],
			1 => vec![
				ContextMenuItem::item("New &Key", ContextAction::RegNewKey),
				ContextMenuItem::item("New &String Value", ContextAction::RegNewStringValue),
				ContextMenuItem::item("New &DWORD Value", ContextAction::RegNewDwordValue),
				ContextMenuItem::item("&Modify...", ContextAction::RegModifyValue).sep(),
				ContextMenuItem::item("&Rename\tF2", ContextAction::RegRename),
				ContextMenuItem::item("&Delete\tDel", ContextAction::RegDelete),
				ContextMenuItem::item("&Find...\tCtrl+F", ContextAction::RegFind).sep(),
			],
			2 => vec![
				ContextMenuItem::item("&Refresh\tF5", ContextAction::NoOp),
			],
			3 => vec![
				ContextMenuItem::item("&Add to Favorites...", ContextAction::NoOp),
			],
			_ => vec![
				ContextMenuItem::item("&Help Topics", ContextAction::OpenHelpSupport),
				ContextMenuItem::item("&About Registry Editor", ContextAction::NotepadAbout).sep(),
			],
		},
		_ => Vec::new(),
	}
}

fn draw_window_menubar_headers(
	surf: &mut Surface,
	cr: Rect,
	app: WasmAppKind,
	edition: WindowsEdition,
	open_menu_idx: Option<usize>,
	pointer: (i32, i32),
) {
	let bar_h = window_menubar_height(app, edition);
	if bar_h <= 0 {
		return;
	}
	let headers = window_menubar_headers(app, edition);
	let (hi_bg, hi_border, hi_fg) = menubar_highlight_colors(edition);
	for (idx, (label, hx, hw)) in headers.iter().enumerate() {
		let hr = Rect::new(cr.x + *hx, cr.y + 1, *hw, bar_h - 2);
		let is_open = open_menu_idx == Some(idx);
		let is_hot = rect_contains(hr, pointer.0, pointer.1);
		if is_open || is_hot {
			surf.fill_rect(hr, hi_bg);
			if let Some(bcol) = hi_border {
				draw_rect_outline(surf, hr, bcol);
			}
		}
		let fg = if is_open || is_hot {
			hi_fg
		} else {
			Rgba8::new(0x18, 0x18, 0x18, 0xFF)
		};
		draw_text(surf, hr.x + 5, cr.y + ((bar_h - 11) / 2).max(3), label, fg);
	}
}

fn menubar_highlight_colors(edition: WindowsEdition) -> (Rgba8, Option<Rgba8>, Rgba8) {
	match edition {
		WindowsEdition::WinXp => (
			Rgba8::new(0x31, 0x6A, 0xC5, 0xFF),
			None,
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		),
		WindowsEdition::Win31
		| WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => (
			Rgba8::new(0x00, 0x00, 0x80, 0xFF),
			None,
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		),
		WindowsEdition::WinVista | WindowsEdition::Win7 => (
			Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF),
			Some(Rgba8::new(0x7D, 0xA2, 0xCE, 0xFF)),
			Rgba8::new(0x10, 0x18, 0x24, 0xFF),
		),
		_ => (
			Rgba8::new(0xE5, 0xF3, 0xFF, 0xFF),
			Some(Rgba8::new(0x99, 0xD1, 0xFF, 0xFF)),
			Rgba8::new(0x10, 0x18, 0x24, 0xFF),
		),
	}
}

fn parse_menu_label(raw: &str) -> (String, Option<usize>, Option<&str>) {
	let (main_part, accel) = match raw.split_once('\t') {
		Some((l, r)) => (l, Some(r)),
		None => (raw, None),
	};
	let mut clean = String::with_capacity(main_part.len());
	let mut mnemonic_byte_idx: Option<usize> = None;
	let mut chars = main_part.chars().peekable();
	while let Some(ch) = chars.next() {
		if ch == '&' {
			if chars.peek() == Some(&'&') {
				chars.next();
				clean.push('&');
			} else if let Some(next_ch) = chars.next() {
				if mnemonic_byte_idx.is_none() {
					mnemonic_byte_idx = Some(clean.len());
				}
				clean.push(next_ch);
			}
		} else {
			clean.push(ch);
		}
	}
	(clean, mnemonic_byte_idx, accel)
}

fn menu_mnemonic_char(raw: &str) -> Option<char> {
	let (clean, idx_opt, _) = parse_menu_label(raw);
	let idx = idx_opt?;
	clean[idx..].chars().next().map(|c| c.to_ascii_lowercase())
}

fn compute_menu_width(items: &[ContextMenuItem]) -> i32 {
	let mut max_w = 168i32;
	for item in items {
		let (clean, _, accel) = parse_menu_label(item.label);
		let label_w = measure_text(&clean);
		let accel_w = accel.map(|a| measure_text(a) + 20).unwrap_or(0);
		let arrow_w = if !item.submenu.is_empty() { 18 } else { 0 };
		let row_w = 24 + label_w + accel_w + arrow_w + 18;
		if row_w > max_w {
			max_w = row_w;
		}
	}
	max_w.min(320)
}

fn draw_menu_label_with_mnemonic(
	surf: &mut Surface,
	x: i32,
	y: i32,
	clean: &str,
	mnemonic_idx: Option<usize>,
	color: Rgba8,
) {
	draw_text(surf, x, y, clean, color);
	if let Some(idx) = mnemonic_idx {
		if idx < clean.len() {
			let prefix = &clean[..idx];
			let prefix_w = measure_text(prefix);
			if let Some(ch) = clean[idx..].chars().next() {
				let end = idx + ch.len_utf8();
				let ch_w = measure_text(&clean[idx..end]).max(5);
				surf.fill_rect(Rect::new(x + prefix_w, y + 11, ch_w, 1), color);
			}
		}
	}
}

fn draw_menu_checkmark(surf: &mut Surface, x: i32, y: i32, color: Rgba8) {
	let pts = [
		(0, 3), (1, 4), (2, 5), (3, 4), (4, 3), (5, 2), (6, 1),
		(0, 4), (1, 5), (2, 6), (3, 5), (4, 4), (5, 3), (6, 2),
	];
	for (dx, dy) in pts {
		surf.set_pixel(x + dx, y + dy, color);
	}
}

fn draw_menu_radio_bullet(surf: &mut Surface, x: i32, y: i32, color: Rgba8) {
	surf.fill_rect(Rect::new(x + 1, y + 1, 5, 5), color);
	surf.fill_rect(Rect::new(x + 2, y, 3, 7), color);
	surf.fill_rect(Rect::new(x, y + 2, 7, 3), color);
}

fn draw_menu_submenu_arrow(surf: &mut Surface, x: i32, y: i32, color: Rgba8) {
	for row in 0..7i32 {
		let half = 3 - (row - 3).abs();
		surf.fill_rect(Rect::new(x, y + row, half + 1, 1), color);
	}
}

fn draw_menu_panel(
	surf: &mut Surface,
	r: Rect,
	items: &[ContextMenuItem],
	edition: WindowsEdition,
	selected_item: Option<usize>,
	open_submenu: Option<usize>,
	pointer: (i32, i32),
	use_menubar_highlight: bool,
) {
	let is_classic = matches!(
		edition,
		WindowsEdition::Win31
			| WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	);
	let is_dark = !use_menubar_highlight
		&& matches!(edition, WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10);
	let (bg, border, fg, disabled_fg, sep_col) = if is_classic {
		(
			Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF),
			Rgba8::new(0x40, 0x40, 0x40, 0xFF),
			Rgba8::new(0x10, 0x10, 0x10, 0xFF),
			Rgba8::new(0x80, 0x80, 0x80, 0xFF),
			Rgba8::new(0x80, 0x80, 0x80, 0xFF),
		)
	} else if is_dark {
		(
			Rgba8::new(0x26, 0x2A, 0x32, 0xFA),
			Rgba8::new(0x52, 0x58, 0x64, 0xFF),
			Rgba8::new(0xF4, 0xF6, 0xFA, 0xFF),
			Rgba8::new(0x76, 0x7D, 0x8A, 0xFF),
			Rgba8::new(0x46, 0x4C, 0x58, 0xFF),
		)
	} else {
		(
			Rgba8::new(0xFC, 0xFC, 0xFC, 0xFF),
			Rgba8::new(0x9C, 0xA2, 0xAC, 0xFF),
			Rgba8::new(0x14, 0x18, 0x20, 0xFF),
			Rgba8::new(0x8C, 0x92, 0x9E, 0xFF),
			Rgba8::new(0xDC, 0xE0, 0xE6, 0xFF),
		)
	};
	let (hi_bg, hi_border, hi_fg) = if use_menubar_highlight {
		menubar_highlight_colors(edition)
	} else if is_classic {
		(Rgba8::new(0x0A, 0x24, 0x6A, 0xFF), None, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF))
	} else if is_dark {
		(Rgba8::new(0x00, 0x67, 0xC0, 0xFF), None, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF))
	} else {
		(Rgba8::new(0x31, 0x6A, 0xC5, 0xFF), None, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF))
	};

	draw_soft_menu_shadow(
		surf,
		r,
		edition_has_no_menu_shadow(edition),
		menu_shadow_max_y(surf, edition),
	);
	if is_classic {
		draw_classic_bevel_rect(surf, r, bg, false);
	} else {
		blend_fill_rect(surf, r, bg);
		draw_rect_outline(surf, r, border);
	}
	for (i, item) in items.iter().enumerate() {
		let iy = r.y + 4 + (i as i32) * ContextMenuState::ITEM_H;
		if item.separator_before && i > 0 {
			surf.fill_rect(Rect::new(r.x + 6, iy, r.w - 12, 1), sep_col);
			if is_classic {
				surf.fill_rect(Rect::new(r.x + 6, iy + 1, r.w - 12, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			}
		}
		let ir = Rect::new(r.x + 3, iy + 1, r.w - 6, ContextMenuState::ITEM_H - 2);
		let hovered = item.enabled
			&& (selected_item == Some(i)
				|| open_submenu == Some(i)
				|| rect_contains(ir, pointer.0, pointer.1));
		if hovered {
			surf.fill_rect(ir, hi_bg);
			if let Some(bcol) = hi_border {
				draw_rect_outline(surf, ir, bcol);
			}
		}
		let text_col = if !item.enabled {
			disabled_fg
		} else if hovered {
			hi_fg
		} else {
			fg
		};
		if item.checked {
			draw_menu_checkmark(surf, ir.x + 6, ir.y + 6, text_col);
		} else if item.radio {
			draw_menu_radio_bullet(surf, ir.x + 6, ir.y + 6, text_col);
		}
		let (clean, mnemonic_idx, accel) = parse_menu_label(item.label);
		if !item.enabled && is_classic {
			draw_menu_label_with_mnemonic(
				surf,
				ir.x + 21,
				ir.y + 5,
				&clean,
				mnemonic_idx,
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
			);
		}
		draw_menu_label_with_mnemonic(surf, ir.x + 20, ir.y + 4, &clean, mnemonic_idx, text_col);
		if let Some(shortcut) = accel {
			let sw = measure_text(shortcut);
			let sx = (ir.x + ir.w - 14 - sw).max(ir.x + 24);
			draw_text(surf, sx, ir.y + 4, shortcut, text_col);
		}
		if !item.submenu.is_empty() {
			draw_menu_submenu_arrow(surf, ir.x + ir.w - 11, ir.y + 6, text_col);
		}
	}
}

fn draw_menubar_dropdown(
	surf: &mut Surface,
	r: Rect,
	items: &[ContextMenuItem],
	edition: WindowsEdition,
	selected_item: Option<usize>,
	pointer: (i32, i32),
) {
	draw_menu_panel(surf, r, items, edition, selected_item, None, pointer, true);
}

/// Crisp 32x32 app icon for Classic/XP Alt+Tab switcher grid.
fn draw_app_icon_32(
	surf: &mut Surface,
	x: i32,
	y: i32,
	app: WasmAppKind,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	if try_blit_app_icon(surf, real_icons, app, Rect::new(x, y, 32, 32)) {
		return;
	}
	let mut tmp = Surface::new(16, 16, Rgba8::new(0, 0, 0, 0));
	draw_app_icon_16(&mut tmp, 0, 0, app, real_icons);
	for sy in 0..16i32 {
		for sx in 0..16i32 {
			let c = tmp.get_pixel(sx, sy);
			if c.a > 0 {
				surf.fill_rect(Rect::new(x + sx * 2, y + sy * 2, 2, 2), c);
			}
		}
	}
}

/// Crisp 16x16 app icon for window titlebars across all Windows editions.
fn draw_app_icon_16(
	surf: &mut Surface,
	x: i32,
	y: i32,
	app: WasmAppKind,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	if try_blit_app_icon(surf, real_icons, app, Rect::new(x, y, 16, 16)) {
		return;
	}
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
/// Tightly bounded to `DTT_GLOWSIZE = 12` (`text_w + 24px`) so it never washes out half the title bar.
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
	let cy = title_y as f32 + 5.5;
	let rx = (tw as f32 * 0.5) + DTT_GLOWSIZE as f32;
	let ry = DTT_GLOWSIZE as f32;
	let peak_alpha = if active { 0.76f32 } else { 0.44f32 };

	let min_x = (title_x - DTT_GLOWSIZE).max(clip.x);
	let max_x = (title_x + tw + DTT_GLOWSIZE - 1).min(clip.x + clip.w - 1);
	let x0 = ((cx - rx).floor() as i32).max(min_x);
	let x1 = ((cx + rx).ceil() as i32).min(max_x);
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
			let smooth_edge = (1.0 - d2).powf(1.5);
			let gauss = (-2.4 * d2).exp();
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

/// Crisp Ethernet monitor + cable plug icon vertically centered in the notification area.
/// Never draws Wi-Fi signal bars.
fn draw_tray_network_icon(surf: &mut Surface, r: Rect, connected: bool, fg: Rgba8) {
	let x0 = r.x + (r.w - 13) / 2;
	let y0 = r.y + (r.h - 11) / 2;
	let screen_col = if connected {
		Rgba8::new(0x30, 0x98, 0xE8, 0xFF)
	} else {
		Rgba8::new(0x60, 0x68, 0x74, 0xFF)
	};
	surf.fill_rect(Rect::new(x0, y0 + 2, 3, 5), fg);
	surf.fill_rect(Rect::new(x0 + 1, y0 + 7, 1, 3), fg);
	surf.fill_rect(Rect::new(x0 + 2, y0 + 9, 2, 1), fg);
	let mx = x0 + 4;
	draw_rect_outline(surf, Rect::new(mx, y0, 9, 7), fg);
	surf.fill_rect(Rect::new(mx + 1, y0 + 1, 7, 5), screen_col);
	surf.fill_rect(Rect::new(mx + 3, y0 + 7, 3, 2), fg);
	surf.fill_rect(Rect::new(mx + 1, y0 + 9, 7, 2), fg);
	if !connected {
		let red = Rgba8::new(0xE8, 0x24, 0x24, 0xFF);
		for i in 0..5 {
			surf.set_pixel(x0 + 8 + i, y0 + 6 + i, red);
			surf.set_pixel(x0 + 12 - i, y0 + 6 + i, red);
		}
	}
}

/// Crisp system tray speaker / volume icon (with wave arcs or red mute X).
fn draw_tray_volume_icon(surf: &mut Surface, r: Rect, muted: bool, level: u8, fg: Rgba8) {
	let x0 = r.x + (r.w - 12) / 2;
	let y0 = r.y + (r.h - 10) / 2;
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
		surf.set_pixel(x0 + 7, y0 + 3, fg);
		surf.set_pixel(x0 + 8, y0 + 4, fg);
		surf.set_pixel(x0 + 8, y0 + 5, fg);
		surf.set_pixel(x0 + 7, y0 + 6, fg);
		if level >= 45 {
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
	date_str: &str,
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
		let w = tray.well;
		let face = if matches!(edition, WindowsEdition::Win98 | WindowsEdition::Win2000) {
			Rgba8::new(0xC3, 0xC7, 0xCB, 0xFF)
		} else {
			Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF)
		};
		surf.fill_rect(w, face);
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
				blend_fill_rect(surf, rect, hover_bg);
			}
		}
	}

	if edition == WindowsEdition::Win10 {
		draw_tray_chevron_7x4(surf, tray.chevron, fg, None);
		draw_win10_ethernet_icon(surf, tray.network, wifi_connected, fg);
		draw_tray_volume_icon(surf, tray.volume, muted, volume_level, fg);

		let tw = measure_text(time_str);
		let tx = tray.clock.x + ((tray.clock.w - tw) / 2).max(2);
		draw_text(surf, tx, tray.clock.y + 7, time_str, fg);
		let dw = measure_text(date_str);
		let dx = tray.clock.x + ((tray.clock.w - dw) / 2).max(2);
		draw_text(surf, dx, tray.clock.y + 21, date_str, fg);

		if let Some(ac) = tray.action_center {
			if rect_contains(ac, pointer.0, pointer.1) {
				blend_fill_rect(surf, ac, hover_bg);
			}
			draw_win10_action_center_icon(surf, ac, fg);
		}
		if let Some(sd) = tray.show_desktop {
			surf.fill_rect(Rect::new(sd.x - 1, sd.y, 1, sd.h), Rgba8::new(0x40, 0x40, 0x40, 0xFF));
			if rect_contains(sd, pointer.0, pointer.1) {
				blend_fill_rect(surf, sd, hover_bg);
			}
		}
		return;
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
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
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

	draw_soft_menu_shadow(
		surf,
		fr,
		edition_has_no_menu_shadow(edition),
		menu_shadow_max_y(surf, edition),
	);
	if is_classic {
		draw_classic_bevel_rect(surf, fr, bg, false);
	} else {
		surf.fill_rect(fr, bg);
		draw_rect_outline(surf, fr, border);
	}

	match kind {
		TrayFlyout::Overflow => {
			let slots: [(u32, u8); 4] = [
				(ICON_ID_HARD_DISK, 0),
				(ICON_ID_NETWORK, 1),
				(ICON_ID_CONTROL_PANEL, 2),
				(ICON_ID_TASKMGR, 3),
			];
			for (i, (icon_id, fallback_kind)) in slots.iter().enumerate() {
				let col_i = (i % 2) as i32;
				let row_i = (i / 2) as i32;
				let cell = Rect::new(fr.x + 14 + col_i * 44, fr.y + 14 + row_i * 34, 34, 28);
				let icon_dst = Rect::new(cell.x + 9, cell.y + 6, 16, 16);
				if !try_blit_real_icon(surf, real_icons, *icon_id, icon_dst) {
					match fallback_kind {
						0 => {
							surf.fill_rect(Rect::new(icon_dst.x + 1, icon_dst.y + 4, 14, 9), Rgba8::new(0x78, 0x86, 0x98, 0xFF));
							draw_rect_outline(surf, Rect::new(icon_dst.x + 1, icon_dst.y + 4, 14, 9), fg);
							surf.fill_rect(Rect::new(icon_dst.x + 11, icon_dst.y + 9, 2, 2), Rgba8::new(0x30, 0xD0, 0x58, 0xFF));
						}
						1 => draw_tray_network_icon(surf, cell, wifi_connected, fg),
						2 => draw_tray_volume_icon(surf, cell, volume_muted, volume_level, fg),
						_ => {
							surf.fill_rect(Rect::new(icon_dst.x + 1, icon_dst.y + 2, 14, 12), Rgba8::new(0x0E, 0x24, 0x16, 0xFF));
							draw_line(surf, icon_dst.x + 2, icon_dst.y + 11, icon_dst.x + 6, icon_dst.y + 7, Rgba8::new(0x00, 0xE8, 0x48, 0xFF));
							draw_line(surf, icon_dst.x + 6, icon_dst.y + 7, icon_dst.x + 10, icon_dst.y + 9, Rgba8::new(0x00, 0xE8, 0x48, 0xFF));
							draw_line(surf, icon_dst.x + 10, icon_dst.y + 9, icon_dst.x + 13, icon_dst.y + 5, Rgba8::new(0x00, 0xE8, 0x48, 0xFF));
							draw_rect_outline(surf, Rect::new(icon_dst.x + 1, icon_dst.y + 2, 14, 12), muted_fg);
						}
					}
				}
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

			let track_x = fr.x + fr.w / 2 - 2;
			let track_y = fr.y + 36;
			surf.fill_rect(Rect::new(track_x, track_y, 4, 100), muted_fg);
			let fill_h = if volume_muted { 0 } else { volume_level.min(100) as i32 };
			if fill_h > 0 {
				surf.fill_rect(Rect::new(track_x, track_y + 100 - fill_h, 4, fill_h), accent);
			}
			let thumb_y = track_y + 100 - fill_h - 4;
			let thumb_r = Rect::new(track_x - 8, thumb_y, 20, 8);
			if is_classic {
				draw_classic_bevel_rect(surf, thumb_r, Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF), false);
			} else {
				surf.fill_rect(thumb_r, accent);
				draw_rect_outline(surf, thumb_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			}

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

fn draw_taskbar_app_glyph(
	surf: &mut Surface,
	r: Rect,
	app: WasmAppKind,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	let icon_sz = if r.w >= 40 && r.h >= 32 { 28 } else { 20 };
	let dst = Rect::new(
		r.x + (r.w - icon_sz) / 2,
		r.y + (r.h - icon_sz) / 2,
		icon_sz,
		icon_sz,
	);
	if try_blit_app_icon(surf, real_icons, app, dst) {
		return;
	}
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

fn draw_pinned_taskbar_icon(
	surf: &mut Surface,
	r: Rect,
	app: WasmAppKind,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	draw_taskbar_app_glyph(surf, r, app, real_icons);
}

#[allow(clippy::too_many_arguments)]
fn draw_start_menu(
	surf: &mut Surface,
	mr: Rect,
	ap_rect: Rect,
	edition: WindowsEdition,
	ed_name: &str,
	luna_engine: &LunaThemeEngine,
	all_programs: bool,
	selected_idx: Option<usize>,
	hover_left: Option<usize>,
	hover_right: Option<usize>,
	preview_icon: Option<u32>,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	let ap_label = if all_programs { "< Back" } else { "All Programs >" };
	let ap_sel_idx = if all_programs {
		StartCategory::ALL.len()
	} else {
		START_MENU_ITEMS.len()
	};
	draw_soft_menu_shadow(
		surf,
		mr,
		edition_has_no_menu_shadow(edition),
		menu_shadow_max_y(surf, edition),
	);

	if edition == WindowsEdition::WinXp {
		let sp = luna_engine.metrics().start_panel;
		let header_h = sp.header_height as i32;
		let footer_h = sp.footer_height as i32;
		let left_w = sp.left_col_width as i32;
		let body_y = mr.y + header_h;
		let body_h = (mr.h - header_h - footer_h).max(40);
		let footer_y = body_y + body_h;

		for dy in 0..header_h {
			let t = (dy as u32 * 256) / (header_h.max(2) as u32 - 1);
			let col = rgb_to_rgba8(sp.header_grad_top.lerp(sp.header_grad_bottom, t));
			surf.fill_rect(Rect::new(mr.x, mr.y + dy, mr.w, 1), col);
		}
		let av = (sp.avatar_size as i32 - 8).max(32);
		let av_rect = Rect::new(mr.x + 8, mr.y + (header_h - av) / 2, av, av);
		surf.fill_rect(av_rect, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		let av_inner = Rect::new(av_rect.x + 2, av_rect.y + 2, av - 4, av - 4);
		if !try_blit_real_icon(surf, real_icons, ICON_ID_USER_AVATAR, av_inner) {
			surf.fill_rect(av_inner, Rgba8::new(0x4C, 0x94, 0xE6, 0xFF));
			surf.fill_rect(
				Rect::new(av_rect.x + av / 2 - 6, av_rect.y + 8, 12, 12),
				Rgba8::new(0xF6, 0xE2, 0xC8, 0xFF),
			);
			surf.fill_rect(
				Rect::new(av_rect.x + 7, av_rect.y + 22, av - 14, av - 26),
				Rgba8::new(0x1C, 0x52, 0xA8, 0xFF),
			);
		}
		let ux = av_rect.x + av + 10;
		let uy = mr.y + (header_h - 12) / 2;
		draw_text(
			surf,
			ux + sp.header_text_shadow.offset_x.min(1),
			uy + sp.header_text_shadow.offset_y.min(1),
			DEFAULT_USER_NAME,
			rgb_to_rgba8(sp.header_text_shadow.color),
		);
		draw_text(surf, ux, uy, DEFAULT_USER_NAME, rgb_to_rgba8(sp.header_text_color));

		surf.fill_rect(Rect::new(mr.x, body_y, left_w, body_h), rgb_to_rgba8(sp.left_bg));
		let left_fg = rgb_to_rgba8(sp.left_text);
		if all_programs {
			for (i, cat) in StartCategory::ALL.iter().enumerate() {
				let iy = body_y + 6 + (i as i32) * 28;
				if iy + 20 >= ap_rect.y {
					break;
				}
				let is_sel = selected_idx == Some(i);
				if is_sel {
					surf.fill_rect(Rect::new(mr.x + 4, iy, left_w - 8, 24), Rgba8::new(0x31, 0x6A, 0xC5, 0xFF));
				}
				let fg = if is_sel { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) } else { left_fg };
				draw_text(surf, mr.x + 14, iy + 6, cat.label(), fg);
				start_menu_exact::render_marlett_arrow_0x34_rgba32(
					&mut surf.pixels,
					surf.width,
					surf.height,
					StartRect::new(mr.x + 4, iy, left_w - 8, 24),
					StartRgba::new(fg.r, fg.g, fg.b, fg.a),
				);
			}
		} else {
			for (i, (item, app)) in START_MENU_ITEMS.iter().enumerate() {
				let iy = body_y + 6 + (i as i32) * 28;
				if iy + 20 >= ap_rect.y {
					break;
				}
				let is_sel = selected_idx == Some(i);
				if is_sel {
					surf.fill_rect(Rect::new(mr.x + 4, iy, left_w - 8, 24), Rgba8::new(0x31, 0x6A, 0xC5, 0xFF));
				}
				let fg = if is_sel { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) } else { left_fg };
				let has_ic = try_blit_app_icon(surf, real_icons, *app, Rect::new(mr.x + 10, iy + 4, 16, 16));
				let tx = if has_ic { mr.x + 30 } else { mr.x + 14 };
				draw_text(surf, tx, iy + 6, start_menu_item_label(item, *app, edition), fg);
			}
		}
		surf.fill_rect(Rect::new(mr.x + 10, ap_rect.y - 2, left_w - 20, 1), Rgba8::new(0xD8, 0xDC, 0xE4, 0xFF));
		let ap_sel = selected_idx == Some(ap_sel_idx);
		if ap_sel {
			surf.fill_rect(ap_rect, Rgba8::new(0x31, 0x6A, 0xC5, 0xFF));
		}
		let ap_fg = if ap_sel { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) } else { left_fg };
		draw_text(surf, mr.x + 28, ap_rect.y + 5, ap_label, ap_fg);
		if !all_programs {
			let arrow_col = rgb_to_rgba8(sp.all_programs_arrow);
			for row in 0..7 {
				let half = if row <= 3 { row } else { 6 - row };
				surf.fill_rect(Rect::new(mr.x + 140, ap_rect.y + 7 + row, half + 2, 1), arrow_col);
			}
		}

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

		for dy in 0..footer_h {
			let t = (dy as u32 * 256) / (footer_h.max(2) as u32 - 1);
			let col = rgb_to_rgba8(sp.footer_grad_top.lerp(sp.footer_grad_bottom, t));
			surf.fill_rect(Rect::new(mr.x, footer_y + dy, mr.w, 1), col);
		}
		let footer_fg = rgb_to_rgba8(sp.footer_text);
		let fy = footer_y + (footer_h - 14) / 2;
		let logoff_x = mr.x + mr.w - 196;
		surf.fill_rect(Rect::new(logoff_x, fy, 14, 14), Rgba8::new(0xE8, 0xA8, 0x20, 0xFF));
		draw_rect_outline(surf, Rect::new(logoff_x, fy, 14, 14), Rgba8::new(0xFF, 0xFF, 0xFF, 0xD0));
		draw_text(surf, logoff_x + 18, fy + 1, "Log Off", footer_fg);
		let shut_x = mr.x + mr.w - 114;
		surf.fill_rect(Rect::new(shut_x, fy, 14, 14), Rgba8::new(0xD8, 0x3C, 0x24, 0xFF));
		draw_rect_outline(surf, Rect::new(shut_x, fy, 14, 14), Rgba8::new(0xFF, 0xFF, 0xFF, 0xD0));
		draw_text(surf, shut_x + 18, fy + 1, "Turn Off", footer_fg);

		draw_rect_outline(surf, mr, rgb_to_rgba8(sp.outer_frame_dark));
		draw_rect_outline(
			surf,
			Rect::new(mr.x + 1, mr.y + 1, (mr.w - 2).max(0), (mr.h - 2).max(0)),
			rgb_to_rgba8(sp.outer_frame_light),
		);
		return;
	}

	if matches!(edition, WindowsEdition::WinVista | WindowsEdition::Win7) {
		blend_fill_rect(surf, mr, Rgba8::new(0x1A, 0x36, 0x56, 0xEB));
		draw_rect_outline(surf, mr, Rgba8::new(0x88, 0xB8, 0xE4, 0xE0));
		let left_w = WIN7_START_LEFT_W;
		let left_pane = Rect::new(mr.x + 8, mr.y + 8, left_w, mr.h - 46);
		surf.fill_rect(left_pane, Rgba8::new(0xFC, 0xFC, 0xFC, 0xFF));
		draw_rect_outline(surf, left_pane, Rgba8::new(0xB8, 0xC8, 0xDC, 0xFF));
		let left_text_max_x = left_pane.x + left_pane.w - 6;

		if all_programs {
			draw_text_clipped(
				surf,
				mr.x + 16,
				mr.y + 14,
				left_text_max_x,
				"All Programs",
				Rgba8::new(0x14, 0x34, 0x62, 0xFF),
			);
			for (i, cat) in StartCategory::ALL.iter().enumerate() {
				let iy = mr.y + 36 + (i as i32) * 28;
				if iy + 24 >= ap_rect.y {
					break;
				}
				let is_sel = selected_idx == Some(i) || hover_left == Some(i);
				if is_sel {
					draw_aero_left_hover_pill(surf, Rect::new(mr.x + 11, iy, left_w - 6, 24));
				}
				draw_text_clipped(
					surf,
					mr.x + 18,
					iy + 6,
					left_text_max_x - 12,
					cat.label(),
					Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
				);
				start_menu_exact::render_marlett_arrow_0x34_rgba32(
					&mut surf.pixels,
					surf.width,
					surf.height,
					StartRect::new(mr.x + 11, iy, left_w - 6, 24),
					StartRgba::rgb(0x18, 0x1C, 0x24),
				);
			}
		} else {
			for (i, (item, app)) in START_MENU_ITEMS.iter().enumerate() {
				let iy = mr.y + WIN7_START_MFU_TOP_OFF + (i as i32) * WIN7_START_MFU_ROW_H;
				if iy + 32 >= ap_rect.y {
					break;
				}
				let is_sel = selected_idx == Some(i) || hover_left == Some(i);
				let pill_r = Rect::new(mr.x + 11, iy, left_w - 6, 34);
				if is_sel {
					draw_aero_left_hover_pill(surf, pill_r);
				}
				let ic_rect = Rect::new(mr.x + 15, iy + 1, 32, 32);
				if !try_blit_app_icon(surf, real_icons, *app, ic_rect) {
					draw_app_icon_16(surf, mr.x + 23, iy + 9, *app, real_icons);
				}
				draw_text_clipped(
					surf,
					mr.x + 53,
					iy + 11,
					left_text_max_x,
					start_menu_item_label(item, *app, edition),
					Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
				);
			}
		}
		surf.fill_rect(
			Rect::new(ap_rect.x + 6, ap_rect.y - 2, ap_rect.w - 12, 1),
			Rgba8::new(0xD4, 0xDC, 0xE6, 0xFF),
		);
		if selected_idx == Some(ap_sel_idx) || hover_left == Some(ap_sel_idx) {
			draw_aero_left_hover_pill(
				surf,
				Rect::new(ap_rect.x + 3, ap_rect.y, ap_rect.w - 6, ap_rect.h),
			);
		}
		draw_text_clipped(
			surf,
			ap_rect.x + 14,
			ap_rect.y + 6,
			left_text_max_x,
			ap_label,
			Rgba8::new(0x10, 0x28, 0x48, 0xFF),
		);

		let rx = mr.x + WIN7_START_RIGHT_X_OFF;
		let right_text_max_x = mr.x + mr.w - 6;
		let hovered_frame_icon = preview_icon
			.or_else(|| hover_right.and_then(|idx| WIN7_START_PLACES.get(idx).map(|(_, icon_id, _)| *icon_id)))
			.and_then(|id| {
				if real_icons.contains_key(&id) {
					Some(id)
				} else if id == ICON_ID_LIBRARIES && real_icons.contains_key(&ICON_ID_FOLDER) {
					Some(ICON_ID_FOLDER)
				} else {
					None
				}
			});
		let frame_icon_id = hovered_frame_icon.unwrap_or(ICON_ID_USER_AVATAR);
		if real_icons.contains_key(&frame_icon_id) || real_icons.contains_key(&ICON_ID_USER_AVATAR) {
			let av_r = Rect::new(rx + (WIN7_START_RIGHT_W - 54) / 2, (mr.y - 22).max(4), 54, 54);
			draw_soft_menu_shadow(surf, av_r, false, menu_shadow_max_y(surf, edition));
			blend_fill_rect(surf, av_r, Rgba8::new(0xE8, 0xF2, 0xFC, 0xE8));
			draw_rect_outline(surf, av_r, Rgba8::new(0x9C, 0xC4, 0xE8, 0xFF));
			draw_rect_outline(
				surf,
				Rect::new(av_r.x + 1, av_r.y + 1, av_r.w - 2, av_r.h - 2),
				Rgba8::new(0xFF, 0xFF, 0xFF, 0xD8),
			);
			let inner = Rect::new(av_r.x + 3, av_r.y + 3, 48, 48);
			if !try_blit_real_icon(surf, real_icons, frame_icon_id, inner) {
				try_blit_real_icon(surf, real_icons, ICON_ID_USER_AVATAR, inner);
			}
		}

		for (i, (label, _, _)) in WIN7_START_PLACES.iter().enumerate() {
			let py = mr.y + WIN7_START_RIGHT_TOP_OFF + (i as i32) * WIN7_START_RIGHT_ROW_H;
			if i == 4 || i == 7 {
				blend_fill_rect(
					surf,
					Rect::new(rx - 2, py - 2, WIN7_START_RIGHT_W - 6, 1),
					Rgba8::new(0xFF, 0xFF, 0xFF, 0x2E),
				);
			}
			if hover_right == Some(i) {
				draw_aero_right_hover_pill(surf, Rect::new(rx - 6, py, WIN7_START_RIGHT_W + 2, 28));
			}
			draw_text_clipped(
				surf,
				rx,
				py + 8,
				right_text_max_x,
				label,
				Rgba8::new(0xF0, 0xF6, 0xFF, 0xFF),
			);
		}

		surf.fill_rect(
			Rect::new(mr.x + 8, mr.y + mr.h - 30, left_w, 22),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		);
		draw_rect_outline(
			surf,
			Rect::new(mr.x + 8, mr.y + mr.h - 30, left_w, 22),
			Rgba8::new(0x78, 0x98, 0xB8, 0xFF),
		);
		draw_text_clipped(
			surf,
			mr.x + 14,
			mr.y + mr.h - 25,
			mr.x + 8 + left_w - 6,
			"Search programs and files",
			Rgba8::new(0x70, 0x78, 0x84, 0xFF),
		);
		let shut_r = Rect::new(rx, mr.y + mr.h - 30, 96, 22);
		surf.fill_rect(shut_r, Rgba8::new(0x36, 0x5E, 0x88, 0xFF));
		draw_rect_outline(surf, shut_r, Rgba8::new(0x90, 0xBC, 0xE8, 0xFF));
		draw_text(surf, shut_r.x + 16, shut_r.y + 5, "Shut down", Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		return;
	}

	let is_classic_start = matches!(
		edition,
		WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	);
	if is_classic_start {
		let menu_bg = Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF);
		let text_col = Rgba8::new(0x00, 0x00, 0x00, 0xFF);
		let sel_bg = Rgba8::new(0x0A, 0x24, 0x6A, 0xFF);
		let sel_fg = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
		draw_classic_bevel_rect(surf, mr, menu_bg, false);
		let classic_ed = match edition {
			WindowsEdition::Win95 => StartClassicEdition::Win95,
			WindowsEdition::Win98 => StartClassicEdition::Win98,
			WindowsEdition::WinMe => StartClassicEdition::WinMe,
			WindowsEdition::WinNt4 => StartClassicEdition::WinNt4,
			_ => StartClassicEdition::Win2000,
		};
		let banner_h = (mr.h - start_menu_exact::CLASSIC_BEVEL_WIDTH * 2).max(8) as u32;
		start_menu_exact::render_vertical_banner_rgba32(
			&mut surf.pixels,
			surf.width,
			surf.height,
			mr.x + start_menu_exact::CLASSIC_BEVEL_WIDTH,
			mr.y + start_menu_exact::CLASSIC_BEVEL_WIDTH,
			banner_h,
			classic_ed,
		);
		let content_x = mr.x + start_menu_exact::CLASSIC_BEVEL_WIDTH + start_menu_exact::SIDEBAR_WIDTH as i32 + 2;
		let content_w = (mr.w - (content_x - mr.x) - start_menu_exact::CLASSIC_BEVEL_WIDTH).max(40);
		if all_programs {
			for (i, cat) in StartCategory::ALL.iter().enumerate() {
				let iy = mr.y + 36 + (i as i32) * 28;
				let is_sel = selected_idx == Some(i);
				if is_sel {
					surf.fill_rect(Rect::new(content_x, iy, content_w, 24), sel_bg);
				}
				let fg = if is_sel { sel_fg } else { text_col };
				draw_text(surf, content_x + 8, iy + 7, cat.label(), fg);
				start_menu_exact::render_marlett_arrow_0x34_rgba32(
					&mut surf.pixels,
					surf.width,
					surf.height,
					StartRect::new(content_x, iy, content_w, 24),
					StartRgba::new(fg.r, fg.g, fg.b, fg.a),
				);
			}
		} else {
			for (i, (item, app)) in START_MENU_ITEMS.iter().enumerate() {
				let iy = mr.y + 36 + (i as i32) * 28;
				let is_sel = selected_idx == Some(i);
				if is_sel {
					surf.fill_rect(Rect::new(content_x, iy, content_w, 24), sel_bg);
				}
				let has_ic = try_blit_app_icon(surf, real_icons, *app, Rect::new(content_x + 4, iy + 4, 16, 16));
				let tx = if has_ic { content_x + 24 } else { content_x + 8 };
				draw_text(surf, tx, iy + 7, start_menu_item_label(item, *app, edition), if is_sel { sel_fg } else { text_col });
			}
		}
		surf.fill_rect(Rect::new(content_x + 2, ap_rect.y - 3, content_w - 4, 1), Rgba8::new(0x80, 0x80, 0x80, 0xFF));
		surf.fill_rect(Rect::new(content_x + 2, ap_rect.y - 2, content_w - 4, 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		let ap_sel = selected_idx == Some(ap_sel_idx);
		let classic_ap = Rect::new(content_x, ap_rect.y, content_w, ap_rect.h);
		if ap_sel {
			surf.fill_rect(classic_ap, sel_bg);
		}
		let ap_fg = if ap_sel { sel_fg } else { text_col };
		let classic_ap_label = if all_programs { "< Back" } else { "Programs" };
		draw_text(surf, content_x + 8, ap_rect.y + 6, classic_ap_label, ap_fg);
		if !all_programs {
			start_menu_exact::render_marlett_arrow_0x34_rgba32(
				&mut surf.pixels,
				surf.width,
				surf.height,
				StartRect::new(classic_ap.x, classic_ap.y, classic_ap.w, classic_ap.h),
				StartRgba::new(ap_fg.r, ap_fg.g, ap_fg.b, ap_fg.a),
			);
		}
		return;
	}

	let (menu_bg, header_bg, text_col, sel_bg, sel_fg) = match edition {
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => (
			Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF),
			Rgba8::new(0x0A, 0x24, 0x6A, 0xFF),
			Rgba8::new(0x10, 0x10, 0x10, 0xFF),
			Rgba8::new(0x0A, 0x24, 0x6A, 0xFF),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		),
		WindowsEdition::Win11 => (
			Rgba8::new(0xF6, 0xF7, 0xFA, 0xFA),
			Rgba8::new(0x00, 0x67, 0xC0, 0xFF),
			Rgba8::new(0x18, 0x1C, 0x24, 0xFF),
			Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF),
			Rgba8::new(0x10, 0x18, 0x24, 0xFF),
		),
		_ => (
			Rgba8::new(0x1E, 0x28, 0x3A, 0xF5),
			Rgba8::new(0x00, 0x5A, 0x9E, 0xFF),
			Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
			Rgba8::new(0x2E, 0x5A, 0x9E, 0xFF),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		),
	};
	surf.fill_rect(mr, menu_bg);
	surf.fill_rect(Rect::new(mr.x, mr.y, mr.w, 30), header_bg);
	let has_av = try_blit_real_icon(
		surf,
		real_icons,
		ICON_ID_USER_AVATAR,
		Rect::new(mr.x + 8, mr.y + 4, 22, 22),
	);
	let hdr_x = if has_av { mr.x + 36 } else { mr.x + 12 };
	draw_text(surf, hdr_x, mr.y + 9, ed_name, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
	if all_programs {
		for (i, cat) in StartCategory::ALL.iter().enumerate() {
			let iy = mr.y + 36 + (i as i32) * 28;
			let is_sel = selected_idx == Some(i);
			if is_sel {
				surf.fill_rect(Rect::new(mr.x + 4, iy, mr.w - 8, 24), sel_bg);
			}
			let fg = if is_sel { sel_fg } else { text_col };
			draw_text(surf, mr.x + 14, iy + 7, cat.label(), fg);
			start_menu_exact::render_marlett_arrow_0x34_rgba32(
				&mut surf.pixels,
				surf.width,
				surf.height,
				StartRect::new(mr.x + 4, iy, mr.w - 8, 24),
				StartRgba::new(fg.r, fg.g, fg.b, fg.a),
			);
		}
	} else {
		for (i, (item, app)) in START_MENU_ITEMS.iter().enumerate() {
			let iy = mr.y + 36 + (i as i32) * 28;
			let is_sel = selected_idx == Some(i);
			if is_sel {
				surf.fill_rect(Rect::new(mr.x + 4, iy, mr.w - 8, 24), sel_bg);
			}
			let has_ic = try_blit_app_icon(surf, real_icons, *app, Rect::new(mr.x + 10, iy + 4, 16, 16));
			let tx = if has_ic { mr.x + 30 } else { mr.x + 14 };
			draw_text(surf, tx, iy + 7, start_menu_item_label(item, *app, edition), if is_sel { sel_fg } else { text_col });
		}
	}
	let ap_sel = selected_idx == Some(ap_sel_idx);
	if ap_sel {
		surf.fill_rect(ap_rect, sel_bg);
	}
	draw_text(surf, ap_rect.x + 10, ap_rect.y + 6, ap_label, if ap_sel { sel_fg } else { text_col });
}

fn draw_start_submenu(
	surf: &mut Surface,
	r: Rect,
	edition: WindowsEdition,
	cat: StartCategory,
	selected_idx: usize,
	pointer: (i32, i32),
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
	let is_dark = matches!(edition, WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10);
	let (bg, border, fg, hi_bg, hi_fg) = if is_dark {
		(
			Rgba8::new(0x1E, 0x28, 0x3A, 0xFA),
			Rgba8::new(0x50, 0x6A, 0x8E, 0xFF),
			Rgba8::new(0xF2, 0xF6, 0xFF, 0xFF),
			Rgba8::new(0x00, 0x67, 0xC0, 0xFF),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		)
	} else {
		(
			Rgba8::new(0xF8, 0xF8, 0xF8, 0xFF),
			Rgba8::new(0x88, 0x90, 0x9C, 0xFF),
			Rgba8::new(0x14, 0x18, 0x20, 0xFF),
			Rgba8::new(0x31, 0x6A, 0xC5, 0xFF),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
		)
	};
	draw_soft_menu_shadow(
		surf,
		r,
		edition_has_no_menu_shadow(edition),
		menu_shadow_max_y(surf, edition),
	);
	blend_fill_rect(surf, r, bg);
	draw_rect_outline(surf, r, border);
	for (i, (label, app, host_id)) in cat.items().iter().enumerate() {
		let iy = r.y + 6 + (i as i32) * 24;
		let item_r = Rect::new(r.x + 3, iy, r.w - 6, 22);
		let hovered = rect_contains(item_r, pointer.0, pointer.1) || i == selected_idx;
		if hovered {
			surf.fill_rect(item_r, hi_bg);
		}
		let ic_dst = Rect::new(item_r.x + 4, item_r.y + 3, 16, 16);
		let drew_host = host_id
			.and_then(host_app_icon_id)
			.map(|id| try_blit_real_icon(surf, real_icons, id, ic_dst))
			.unwrap_or(false);
		if !drew_host {
			draw_app_icon_16(surf, item_r.x + 4, item_r.y + 3, *app, real_icons);
		}
		draw_text(surf, item_r.x + 24, item_r.y + 5, label, if hovered { hi_fg } else { fg });
	}
}

fn modern_icon_for_menu_label(label: &str) -> ModernMenuIcon {
	let lower = label.to_ascii_lowercase();
	if lower.contains("cut") {
		ModernMenuIcon::Cut
	} else if lower.contains("copy") {
		ModernMenuIcon::Copy
	} else if lower.contains("paste") {
		ModernMenuIcon::Paste
	} else if lower.contains("rename") {
		ModernMenuIcon::Rename
	} else if lower.contains("delete") {
		ModernMenuIcon::Delete
	} else if lower.contains("new folder") {
		ModernMenuIcon::NewFolder
	} else if lower.contains("refresh") {
		ModernMenuIcon::Refresh
	} else if lower.contains("personalize") {
		ModernMenuIcon::Personalize
	} else if lower.contains("display") {
		ModernMenuIcon::Display
	} else if lower.contains("properties") || lower.contains("settings") {
		ModernMenuIcon::Properties
	} else if lower.contains("sort") {
		ModernMenuIcon::Sort
	} else if lower.contains("view") {
		ModernMenuIcon::View
	} else if lower.contains("terminal") || lower.contains("command") {
		ModernMenuIcon::Terminal
	} else if lower.contains("open") {
		ModernMenuIcon::Open
	} else if lower.contains("edit") || lower.contains("modify") {
		ModernMenuIcon::Edit
	} else {
		ModernMenuIcon::None
	}
}

fn build_modern_context_menu(
	cm: &ContextMenuState,
	era: MenuEra,
	screen_w: i32,
	screen_h: i32,
	pointer: (i32, i32),
) -> ModernContextMenuState {
	let mut items = Vec::with_capacity(cm.items.len() + 4);
	for (idx, item) in cm.items.iter().enumerate() {
		if item.separator_before && !items.is_empty() {
			items.push(ModernMenuItem::separator());
		}
		let (clean, _, accel) = parse_menu_label(item.label);
		if !item.submenu.is_empty() {
			let mut children = Vec::with_capacity(item.submenu.len());
			for (c_idx, child) in item.submenu.iter().enumerate() {
				if child.separator_before && !children.is_empty() {
					children.push(ModernMenuItem::separator());
				}
				let (c_clean, _, c_accel) = parse_menu_label(child.label);
				let mut mi = ModernMenuItem::action(c_clean, 1000 + (idx as u32) * 32 + (c_idx as u32))
					.with_enabled(child.enabled)
					.with_checked(child.checked)
					.with_radio(child.radio);
				if let Some(sc) = c_accel {
					mi = mi.with_shortcut(sc);
				}
				children.push(mi);
			}
			let mut sub = ModernMenuItem::submenu(clean, children)
				.with_icon(modern_icon_for_menu_label(item.label))
				.with_enabled(item.enabled);
			if let Some(sc) = accel {
				sub = sub.with_shortcut(sc);
			}
			items.push(sub);
		} else {
			let mut mi = ModernMenuItem::action(clean, 100 + idx as u32)
				.with_icon(modern_icon_for_menu_label(item.label))
				.with_enabled(item.enabled)
				.with_checked(item.checked)
				.with_radio(item.radio);
			if let Some(sc) = accel {
				mi = mi.with_shortcut(sc);
			}
			items.push(mi);
		}
	}
	let mut model = ContextMenuModel::new(ContextTarget::Custom, items);
	if era.is_win11() {
		model = model.with_quick_actions(default_win11_quick_actions());
	}
	let mut state = ModernContextMenuState::new(era, model);
	state.open_at(cm.x, cm.y, screen_w, screen_h);
	let _ = state.on_mouse_move(pointer.0, pointer.1);
	state
}

fn draw_context_menu(
	surf: &mut Surface,
	cm: &ContextMenuState,
	edition: WindowsEdition,
	pointer: (i32, i32),
) {
	let usable_h = (surf.height as i32 - taskbar_height_for(edition)).max(1);
	if let Some(era) = modern_menu_era_for(edition) {
		let modern_cm = build_modern_context_menu(
			cm,
			era,
			surf.width as i32,
			usable_h,
			pointer,
		);
		modern_context_menu::render_context_menu_rgba32(
			&modern_cm,
			&mut surf.pixels,
			surf.width,
			surf.height,
		);
		if let Some(sub_idx) = cm.open_submenu {
			if let (Some(sub_r), Some(parent)) = (
				cm.submenu_rect(surf.width as i32, usable_h),
				cm.items.get(sub_idx),
			) {
				draw_menu_panel(
					surf,
					sub_r,
					&parent.submenu,
					edition,
					cm.sub_selected_item,
					None,
					pointer,
					false,
				);
			}
		}
		return;
	}
	draw_menu_panel(
		surf,
		cm.rect(),
		&cm.items,
		edition,
		cm.selected_item,
		cm.open_submenu,
		pointer,
		false,
	);
	if let Some(sub_idx) = cm.open_submenu {
		if let (Some(sub_r), Some(parent)) = (
			cm.submenu_rect(surf.width as i32, usable_h),
			cm.items.get(sub_idx),
		) {
			draw_menu_panel(
				surf,
				sub_r,
				&parent.submenu,
				edition,
				cm.sub_selected_item,
				None,
				pointer,
				false,
			);
		}
	}
}

/// Returns `(cell_w, cell_h, icon_px)` matching Windows `SPI_ICONHORIZONTALSPACING` /
/// `SPI_ICONVERTICALSPACING` metrics: `76x86` with `48x48` icons on Vista through Win 11,
/// and `75x75` with `32x32` icons on Classic and XP.
fn desktop_icon_grid_metrics(edition: WindowsEdition) -> (i32, i32, i32) {
	match edition {
		WindowsEdition::WinVista
		| WindowsEdition::Win7
		| WindowsEdition::Win8
		| WindowsEdition::Win81
		| WindowsEdition::Win10
		| WindowsEdition::Win11 => (76, 86, 48),
		_ => (75, 75, 32),
	}
}

/// Returns authentic taskbar pinned-icon slot pitch in pixels:
/// `44px` on Win 11 (40px button + 4px gap), `48px` on Win 8/8.1/10,
/// `56px` on Win 7/Vista Aero, and `24px` Quick Launch on XP/2000.
fn taskbar_pinned_pitch_px(edition: WindowsEdition) -> i32 {
	match edition {
		WindowsEdition::Win11 => 44,
		WindowsEdition::Win10 | WindowsEdition::Win8 | WindowsEdition::Win81 => 48,
		WindowsEdition::Win7 | WindowsEdition::WinVista => 56,
		WindowsEdition::Win98 | WindowsEdition::WinXp | WindowsEdition::Win2000 => 24,
		_ => 24,
	}
}

/// Fast in-place 2-pass separable box blur approximating a Gaussian backdrop blur
/// for Win 7 Aero glass (radius 4) and Win 10/11 Acrylic/Mica Start Menus (radius 6).
#[cfg(test)]
fn blur_rect_2pass(surf: &mut Surface, rect: Rect, radius: usize) {
	let mut scratch = Vec::new();
	blur_rect_2pass_with_scratch(surf, rect, radius, &mut scratch);
}

fn blur_rect_2pass_with_scratch(surf: &mut Surface, rect: Rect, radius: usize, scratch: &mut Vec<u8>) {
	if radius == 0 || rect.w <= 0 || rect.h <= 0 || surf.width == 0 || surf.height == 0 {
		return;
	}
	let x0 = rect.x.max(0) as usize;
	let y0 = rect.y.max(0) as usize;
	let x1 = (rect.x + rect.w).min(surf.width as i32).max(0) as usize;
	let y1 = (rect.y + rect.h).min(surf.height as i32).max(0) as usize;
	if x1 <= x0 || y1 <= y0 {
		return;
	}
	let rw = x1 - x0;
	let rh = y1 - y0;
	let stride = surf.width as usize;
	let r = radius as isize;
	let diam = (2 * radius + 1) as u32;
	let half = diam / 2;
	let needed = rw * rh * 4;
	scratch.resize(needed, 0);
	let temp = &mut scratch[..needed];

	for _pass in 0..2 {
		// Horizontal pass: surf -> temp
		for ly in 0..rh {
			let src_row = (y0 + ly) * stride + x0;
			let dst_row = ly * rw;
			let mut sr = 0u32;
			let mut sg = 0u32;
			let mut sb = 0u32;
			for k in -r..=r {
				let sx = k.clamp(0, rw as isize - 1) as usize;
				let o = (src_row + sx) * 4;
				sr += surf.pixels[o] as u32;
				sg += surf.pixels[o + 1] as u32;
				sb += surf.pixels[o + 2] as u32;
			}
			for lx in 0..rw {
				let doff = (dst_row + lx) * 4;
				temp[doff] = ((sr + half) / diam) as u8;
				temp[doff + 1] = ((sg + half) / diam) as u8;
				temp[doff + 2] = ((sb + half) / diam) as u8;
				temp[doff + 3] = 255;

				let rem_x = (lx as isize - r).clamp(0, rw as isize - 1) as usize;
				let add_x = (lx as isize + r + 1).clamp(0, rw as isize - 1) as usize;
				let ro = (src_row + rem_x) * 4;
				let ao = (src_row + add_x) * 4;
				sr = sr + surf.pixels[ao] as u32 - surf.pixels[ro] as u32;
				sg = sg + surf.pixels[ao + 1] as u32 - surf.pixels[ro + 1] as u32;
				sb = sb + surf.pixels[ao + 2] as u32 - surf.pixels[ro + 2] as u32;
			}
		}

		// Vertical pass: temp -> surf
		for lx in 0..rw {
			let mut sr = 0u32;
			let mut sg = 0u32;
			let mut sb = 0u32;
			for k in -r..=r {
				let sy = k.clamp(0, rh as isize - 1) as usize;
				let o = (sy * rw + lx) * 4;
				sr += temp[o] as u32;
				sg += temp[o + 1] as u32;
				sb += temp[o + 2] as u32;
			}
			for ly in 0..rh {
				let doff = ((y0 + ly) * stride + (x0 + lx)) * 4;
				surf.pixels[doff] = ((sr + half) / diam) as u8;
				surf.pixels[doff + 1] = ((sg + half) / diam) as u8;
				surf.pixels[doff + 2] = ((sb + half) / diam) as u8;

				let rem_y = (ly as isize - r).clamp(0, rh as isize - 1) as usize;
				let add_y = (ly as isize + r + 1).clamp(0, rh as isize - 1) as usize;
				let ro = (rem_y * rw + lx) * 4;
				let ao = (add_y * rw + lx) * 4;
				sr = sr + temp[ao] as u32 - temp[ro] as u32;
				sg = sg + temp[ao + 1] as u32 - temp[ro + 1] as u32;
				sb = sb + temp[ao + 2] as u32 - temp[ro + 2] as u32;
			}
		}
	}
}

fn desktop_icon_left_margin(edition: WindowsEdition) -> i32 {
	match edition {
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => 14,
		_ => 8,
	}
}

fn build_desktop_icons(
	edition: WindowsEdition,
	_sub: ClassicSubEdition,
	height: u32,
) -> Vec<DesktopIcon> {
	if matches!(edition, WindowsEdition::Win31) {
		return Vec::new();
	}
	let computer_label = match edition {
		WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11 => "This PC",
		WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 => "Computer",
		_ => "My Computer",
	};
	let mut defs: Vec<(&'static str, WasmAppKind, Option<&'static str>)> = vec![
		(computer_label, WasmAppKind::Explorer, None),
		("Command Prompt", WasmAppKind::CmdPrompt, None),
		("Notepad", WasmAppKind::Notepad, None),
		("Calculator", WasmAppKind::Calculator, None),
		("Paint", WasmAppKind::Paint, None),
		("Control Panel", WasmAppKind::ControlPanel, None),
		("Task Manager", WasmAppKind::TaskManager, None),
		("VS Code", WasmAppKind::Notepad, Some("vscode")),
		("Claude", WasmAppKind::Notepad, Some("claude")),
		("Cursor", WasmAppKind::Notepad, Some("cursor")),
		("OpenCode", WasmAppKind::CmdPrompt, Some("opencode")),
		("Antigravity", WasmAppKind::Notepad, Some("antigravity")),
		("Vesktop", WasmAppKind::Explorer, Some("vesktop")),
		("Prism Launcher", WasmAppKind::Explorer, Some("prism-launcher")),
		("IDA Free", WasmAppKind::SystemInfo, Some("vapp-idafree")),
		("Notepad++", WasmAppKind::Notepad, Some("vapp-notepadpp")),
		("Dev-C++", WasmAppKind::Notepad, Some("vapp-dev-cpp")),
	];
	if matches!(
		edition,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
	) {
		defs.retain(|(_, app, _)| *app != WasmAppKind::TaskManager);
	}
	if !matches!(
		edition,
		WindowsEdition::Win31
			| WindowsEdition::Win95
			| WindowsEdition::Win98
			| WindowsEdition::WinMe
			| WindowsEdition::WinNt4
			| WindowsEdition::Win2000
	) {
		defs.insert(2, ("PowerShell", WasmAppKind::PowerShell, None));
	}

	let (cell_w, cell_h, _) = desktop_icon_grid_metrics(edition);
	let left_margin = desktop_icon_left_margin(edition);
	let max_rows = ((height as i32 - taskbar_height_for(edition) - 16) / cell_h).max(1) as usize;
	defs.into_iter()
		.enumerate()
		.map(|(i, (label, app, host_app_id))| {
			let col = (i / max_rows) as i32;
			let row = (i % max_rows) as i32;
			DesktopIcon {
				label: label.to_string(),
				app,
				host_app_id,
				rect: Rect::new(left_margin + col * cell_w, 8 + row * cell_h, cell_w - 2, cell_h - 2),
				selected: false,
			}
		})
		.collect()
}

fn classic_desktop_tint(edition: WindowsEdition) -> Rgba8 {
	match edition {
		WindowsEdition::Win31 => Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF),
		WindowsEdition::Win98 | WindowsEdition::Win2000 => Rgba8::new(0x55, 0xAA, 0xAA, 0xFF),
		_ => Rgba8::new(0x00, 0x80, 0x80, 0xFF),
	}
}

fn wrap_icon_label(label: &str, max_w: i32) -> (String, Option<String>) {
	let trimmed = label.trim();
	if trimmed.is_empty() || max_w <= 0 || measure_text(trimmed) <= max_w {
		return (trimmed.to_string(), None);
	}
	let words: Vec<&str> = trimmed.split_whitespace().collect();
	if words.is_empty() {
		return (String::new(), None);
	}

	let mut line1 = String::new();
	let mut rest = String::new();

	if measure_text(words[0]) > max_w {
		let mut split_byte = 0usize;
		for (byte_idx, ch) in words[0].char_indices() {
			let next_end = byte_idx + ch.len_utf8();
			if measure_text(&words[0][..next_end]) <= max_w || split_byte == 0 {
				split_byte = next_end;
			} else {
				break;
			}
		}
		line1.push_str(&words[0][..split_byte]);
		let tail = &words[0][split_byte..];
		if !tail.is_empty() {
			rest.push_str(tail);
		}
		for w in &words[1..] {
			if !rest.is_empty() {
				rest.push(' ');
			}
			rest.push_str(w);
		}
	} else {
		let mut used = 0usize;
		for (i, w) in words.iter().enumerate() {
			let candidate = if line1.is_empty() {
				(*w).to_string()
			} else {
				format!("{} {}", line1, w)
			};
			if measure_text(&candidate) <= max_w {
				line1 = candidate;
				used = i + 1;
			} else {
				break;
			}
		}
		for w in &words[used..] {
			if !rest.is_empty() {
				rest.push(' ');
			}
			rest.push_str(w);
		}
	}

	if rest.is_empty() {
		return (line1, None);
	}
	if measure_text(&rest) <= max_w {
		return (line1, Some(rest));
	}
	let ell = "...";
	let ell_w = measure_text(ell);
	if max_w <= ell_w {
		return (line1, Some(truncate_to_width(&rest, max_w).to_string()));
	}
	let prefix = truncate_to_width(&rest, max_w - ell_w).trim_end();
	(line1, Some(format!("{}{}", prefix, ell)))
}

fn blend_rounded_rect(surf: &mut Surface, r: Rect, radius: i32, fill: Rgba8, border: Rgba8) {
	if r.w <= 0 || r.h <= 0 {
		return;
	}
	let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
	let x0 = r.x.max(0);
	let y0 = r.y.max(0);
	let x1 = (r.x + r.w).min(surf.width as i32);
	let y1 = (r.y + r.h).min(surf.height as i32);
	for py in y0..y1 {
		for px in x0..x1 {
			let lx = px - r.x;
			let ly = py - r.y;
			let dx = if lx < rad {
				rad - lx
			} else if lx >= r.w - rad {
				lx - (r.w - 1 - rad)
			} else {
				0
			};
			let dy = if ly < rad {
				rad - ly
			} else if ly >= r.h - rad {
				ly - (r.h - 1 - rad)
			} else {
				0
			};
			let d2 = dx * dx + dy * dy;
			if rad > 0 && d2 > rad * rad {
				continue;
			}
			let is_edge = lx == 0
				|| ly == 0
				|| lx == r.w - 1
				|| ly == r.h - 1
				|| (rad > 0 && d2 >= (rad - 1) * (rad - 1));
			surf.blend_pixel(px, py, if is_edge { border } else { fill });
		}
	}
}

fn draw_desktop_icon(
	surf: &mut Surface,
	icon: &DesktopIcon,
	hovered: bool,
	edition: WindowsEdition,
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
) {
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
		blend_fill_rect(surf, icon.rect, Rgba8::new(0x32, 0x7A, 0xD4, 0x70));
		draw_rect_outline(surf, icon.rect, Rgba8::new(0xA8, 0xD2, 0xFF, 0xD8));
	} else if hovered && !is_classic && edition != WindowsEdition::WinXp {
		match edition {
			WindowsEdition::WinVista | WindowsEdition::Win7 => {
				let r = icon.rect;
				let top = Rgba8::new(0xEB, 0xF5, 0xFF, 0x6C);
				let bot = Rgba8::new(0xCE, 0xE4, 0xFE, 0x78);
				for dy in 1..(r.h - 1).max(1) {
					let t = dy as f32 / (r.h.max(2) as f32 - 1.0);
					let col = top.lerp(bot, t);
					blend_fill_rect(surf, Rect::new(r.x + 1, r.y + dy, (r.w - 2).max(0), 1), col);
				}
				let border = Rgba8::new(0x7D, 0xA2, 0xCE, 0xD0);
				blend_fill_rect(surf, Rect::new(r.x + 1, r.y, (r.w - 2).max(0), 1), border);
				blend_fill_rect(surf, Rect::new(r.x + 1, r.y + r.h - 1, (r.w - 2).max(0), 1), border);
				blend_fill_rect(surf, Rect::new(r.x, r.y + 1, 1, (r.h - 2).max(0)), border);
				blend_fill_rect(surf, Rect::new(r.x + r.w - 1, r.y + 1, 1, (r.h - 2).max(0)), border);
			}
			WindowsEdition::Win11 => {
				blend_rounded_rect(
					surf,
					icon.rect,
					4,
					Rgba8::new(0xFF, 0xFF, 0xFF, 0x29),
					Rgba8::new(0xFF, 0xFF, 0xFF, 0x52),
				);
			}
			_ => {
				let r = icon.rect;
				blend_fill_rect(surf, Rect::new(r.x + 1, r.y + 1, (r.w - 2).max(0), (r.h - 2).max(0)), Rgba8::new(0xFF, 0xFF, 0xFF, 0x29));
				let border = Rgba8::new(0xFF, 0xFF, 0xFF, 0x59);
				blend_fill_rect(surf, Rect::new(r.x, r.y, r.w, 1), border);
				blend_fill_rect(surf, Rect::new(r.x, r.y + r.h - 1, r.w, 1), border);
				blend_fill_rect(surf, Rect::new(r.x, r.y + 1, 1, (r.h - 2).max(0)), border);
				blend_fill_rect(surf, Rect::new(r.x + r.w - 1, r.y + 1, 1, (r.h - 2).max(0)), border);
			}
		}
	}
	let (_, _, icon_px) = desktop_icon_grid_metrics(edition);
	let ix = icon.rect.x + (icon.rect.w - icon_px) / 2;
	let iy = icon.rect.y + if edition == WindowsEdition::Win2000 { 2 } else { 4 };
	let icon_dst = Rect::new(ix, iy, icon_px, icon_px);
	let primary_id = if let Some(hid) = icon.host_app_id.and_then(host_app_icon_id) {
		hid
	} else if icon.label == "This PC" || icon.label == "Computer" || icon.label == "My Computer" {
		ICON_ID_COMPUTER
	} else {
		app_icon_id(icon.app)
	};
	let drew_real = if icon.host_app_id.is_some() {
		try_blit_real_icon(surf, real_icons, primary_id, icon_dst)
	} else if icon.app == WasmAppKind::PowerShell {
		try_blit_app_icon(surf, real_icons, WasmAppKind::PowerShell, icon_dst)
	} else {
		try_blit_real_icon(surf, real_icons, primary_id, icon_dst)
			|| (primary_id != app_icon_id(icon.app)
				&& try_blit_app_icon(surf, real_icons, icon.app, icon_dst))
	};
	if !drew_real {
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
		let badge_h = (icon_px - 4).max(20);
		surf.fill_rect(Rect::new(ix, iy, icon_px, badge_h), badge_col);
		blend_fill_rect(
			surf,
			Rect::new(ix + 2, iy + 2, (icon_px - 4).max(8), 4),
			Rgba8::new(0xFF, 0xFF, 0xFF, 0x70),
		);
		draw_rect_outline(surf, Rect::new(ix, iy, icon_px, badge_h), Rgba8::new(0x10, 0x18, 0x24, 0xA0));
	}

	let wrap_w = if edition == WindowsEdition::Win2000 {
		icon.rect.w + 2
	} else {
		icon.rect.w - 4
	};
	let (line1, line2) = wrap_icon_label(&icon.label, wrap_w);
	let lines: [&str; 2] = [&line1, line2.as_deref().unwrap_or("")];
	let line_count = if line2.is_some() { 2 } else { 1 };
	let base_y = icon.rect.y + icon_px + 6;

	for (row_idx, text) in lines.iter().take(line_count).enumerate() {
		let lw = measure_text(text);
		let lx = icon.rect.x + ((icon.rect.w - lw) / 2).max(2);
		let ly = base_y + (row_idx as i32) * 13;
		if is_classic {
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
		} else if edition == WindowsEdition::Win11 {
			draw_text(surf, lx, ly + 1, text, Rgba8::new(0x00, 0x00, 0x00, 0x4C));
			draw_text(surf, lx, ly, text, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		} else {
			draw_text(surf, lx + 1, ly + 1, text, Rgba8::new(0x00, 0x00, 0x00, 0x5A));
			draw_text(surf, lx, ly, text, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		}
	}
}

fn wrap_console_line(line: &str, max_w: i32) -> Vec<String> {
	if line.is_empty() || measure_text_mono(line) <= max_w {
		return vec![line.to_string()];
	}
	let adv = mono_char_advance();
	let mut out = Vec::new();
	let mut cur = String::new();
	let mut w = 0i32;
	for ch in line.chars() {
		if !cur.is_empty() && w + adv > max_w {
			out.push(std::mem::take(&mut cur));
			w = 0;
		}
		cur.push(ch);
		w += adv;
	}
	if !cur.is_empty() || out.is_empty() {
		out.push(cur);
	}
	out
}

fn cmd_visual_lines(win: &NativeWasmWindow, cr: Rect) -> (Vec<String>, String, usize, usize, usize) {
	let line_h = 16;
	let max_w = (cr.w - 16).max(80);
	let visible_rows = ((cr.h - 14) / line_h).max(1) as usize;

	let mut visual_lines: Vec<String> = Vec::with_capacity(win.lines.len() + 2);
	for raw in &win.lines {
		for part in raw.split('\n') {
			visual_lines.extend(wrap_console_line(part, max_w));
		}
	}

	let prompt_prefix = if win.app == WasmAppKind::PowerShell {
		format!("PS {}> ", win.cmd_cwd)
	} else {
		format!("{}>", win.cmd_cwd)
	};
	let prompt_full = format!("{}{}", prompt_prefix, win.input_buf);
	let prompt_wrapped = wrap_console_line(&prompt_full, max_w);
	let prompt_start_idx = visual_lines.len();
	visual_lines.extend(prompt_wrapped);

	let total = visual_lines.len();
	let max_scroll = total.saturating_sub(visible_rows);
	let start_idx = if win.cmd_auto_scroll {
		max_scroll
	} else {
		win.cmd_scroll.min(max_scroll)
	};
	(visual_lines, prompt_prefix, prompt_start_idx, start_idx, visible_rows)
}

fn cmd_cell_at(win: &NativeWasmWindow, cr: Rect, px: i32, py: i32) -> (usize, usize) {
	let (visual_lines, _, _, start_idx, _) = cmd_visual_lines(win, cr);
	let line_h = 16;
	let adv = mono_char_advance().max(1);
	let row_off = ((py - (cr.y + 6)) / line_h).max(0) as usize;
	let abs_line = (start_idx + row_off).min(visual_lines.len().saturating_sub(1));
	let col = ((px - (cr.x + 8)) / adv).max(0) as usize;
	(abs_line, col)
}

fn cmd_selected_text(win: &NativeWasmWindow, cr: Rect) -> Option<String> {
	let (s, e) = win.cmd_sel?;
	if s == e {
		return None;
	}
	let ((r0, c0), (r1, c1)) = if s <= e { (s, e) } else { (e, s) };
	let (visual_lines, _, _, _, _) = cmd_visual_lines(win, cr);
	if visual_lines.is_empty() {
		return None;
	}
	let r0 = r0.min(visual_lines.len() - 1);
	let r1 = r1.min(visual_lines.len() - 1);
	let mut out = String::new();
	for r in r0..=r1 {
		if r > r0 {
			out.push('\n');
		}
		let chars: Vec<char> = visual_lines[r].chars().collect();
		if chars.is_empty() {
			continue;
		}
		let sc = if r == r0 { c0.min(chars.len()) } else { 0 };
		let ec = if r == r1 {
			(c1 + 1).min(chars.len())
		} else {
			chars.len()
		};
		if sc < ec {
			for ch in &chars[sc..ec] {
				out.push(*ch);
			}
		}
	}
	if out.is_empty() { None } else { Some(out) }
}

#[allow(clippy::too_many_arguments)]
/// Authentic Windows 3.1 window frame and titlebar:
/// 1px `#000000` outer border, 3px `#C0C0C0` sizing frame, 1px `#000000` inner border,
/// left 19x19 `[-]` system menu box, horizontally centered bold title on solid `#000080`
/// navy (active) or `#FFFFFF` white (inactive), and right 19x19 `▼` / `▲` buttons.
fn draw_win31_window_frame(
	surf: &mut Surface,
	bounds: Rect,
	title: &str,
	active: bool,
	maximized: bool,
	pressed_min: bool,
	pressed_max: bool,
) {
	if bounds.w < 24 || bounds.h < 24 {
		return;
	}
	let black = Rgba8::new(0x00, 0x00, 0x00, 0xFF);
	let silver = Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF);
	let white = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
	let dark_gray = Rgba8::new(0x80, 0x80, 0x80, 0xFF);
	let navy = Rgba8::new(0x00, 0x00, 0x80, 0xFF);

	let border = if maximized { 0 } else { 5 };
	if !maximized {
		// 1px #000000 outer border
		draw_rect_outline(surf, bounds, black);
		// 3px #C0C0C0 sizing frame
		let f1 = Rect::new(bounds.x + 1, bounds.y + 1, (bounds.w - 2).max(0), (bounds.h - 2).max(0));
		draw_rect_outline(surf, f1, silver);
		let f2 = Rect::new(bounds.x + 2, bounds.y + 2, (bounds.w - 4).max(0), (bounds.h - 4).max(0));
		draw_rect_outline(surf, f2, silver);
		let f3 = Rect::new(bounds.x + 3, bounds.y + 3, (bounds.w - 6).max(0), (bounds.h - 6).max(0));
		draw_rect_outline(surf, f3, silver);
		// 1px #000000 inner border
		let inner_b = Rect::new(bounds.x + 4, bounds.y + 4, (bounds.w - 8).max(0), (bounds.h - 8).max(0));
		draw_rect_outline(surf, inner_b, black);
		// Classic Win 3.1 sizing-frame corner ticks
		let tick = 22;
		if bounds.w > tick * 2 + 8 && bounds.h > tick * 2 + 8 {
			surf.fill_rect(Rect::new(bounds.x + tick, bounds.y + 1, 1, 3), black);
			surf.fill_rect(Rect::new(bounds.x + bounds.w - 1 - tick, bounds.y + 1, 1, 3), black);
			surf.fill_rect(Rect::new(bounds.x + tick, bounds.y + bounds.h - 4, 1, 3), black);
			surf.fill_rect(Rect::new(bounds.x + bounds.w - 1 - tick, bounds.y + bounds.h - 4, 1, 3), black);
			surf.fill_rect(Rect::new(bounds.x + 1, bounds.y + tick, 3, 1), black);
			surf.fill_rect(Rect::new(bounds.x + bounds.w - 4, bounds.y + tick, 3, 1), black);
			surf.fill_rect(Rect::new(bounds.x + 1, bounds.y + bounds.h - 1 - tick, 3, 1), black);
			surf.fill_rect(Rect::new(bounds.x + bounds.w - 4, bounds.y + bounds.h - 1 - tick, 3, 1), black);
		}
	}

	let cap_y = bounds.y + border;
	let cap_h = 19;
	let inner_x = bounds.x + border;
	let inner_w = (bounds.w - border * 2).max(0);

	// 1px black separator below titlebar
	surf.fill_rect(Rect::new(inner_x, cap_y + cap_h, inner_w, 1), black);

	// Left 19x19 [-] system menu box
	let sys_r = Rect::new(inner_x, cap_y, 19, cap_h);
	surf.fill_rect(sys_r, silver);
	surf.fill_rect(Rect::new(sys_r.x + sys_r.w, cap_y, 1, cap_h), black);
	// Classic horizontal spacebar glyph centered in sys_r
	let bar_r = Rect::new(sys_r.x + 3, sys_r.y + 8, 13, 3);
	surf.fill_rect(bar_r, white);
	draw_rect_outline(surf, bar_r, black);
	surf.fill_rect(Rect::new(bar_r.x + 1, bar_r.y + bar_r.h, bar_r.w, 1), dark_gray);
	surf.fill_rect(Rect::new(bar_r.x + bar_r.w, bar_r.y + 1, 1, bar_r.h), dark_gray);

	// Right 19x19 maximize (▲) and minimize (▼) buttons
	let max_r = Rect::new(inner_x + inner_w - 19, cap_y, 19, cap_h);
	let min_r = Rect::new(max_r.x - 20, cap_y, 19, cap_h);
	surf.fill_rect(Rect::new(min_r.x - 1, cap_y, 1, cap_h), black);
	surf.fill_rect(Rect::new(max_r.x - 1, cap_y, 1, cap_h), black);

	let draw_win31_btn = |s: &mut Surface, r: Rect, up_arrow: bool, pressed: bool| {
		s.fill_rect(r, silver);
		let tl = if pressed { dark_gray } else { white };
		let br = if pressed { white } else { dark_gray };
		s.fill_rect(Rect::new(r.x, r.y, r.w, 1), tl);
		s.fill_rect(Rect::new(r.x, r.y, 1, r.h), tl);
		s.fill_rect(Rect::new(r.x, r.y + r.h - 1, r.w, 1), br);
		s.fill_rect(Rect::new(r.x + r.w - 1, r.y, 1, r.h), br);
		let shift = if pressed { 1 } else { 0 };
		let cx = r.x + r.w / 2 + shift;
		let cy = r.y + r.h / 2 + shift;
		if up_arrow {
			for row in 0..4 {
				s.fill_rect(Rect::new(cx - row, cy - 2 + row, row * 2 + 1, 1), black);
			}
		} else {
			for row in 0..4 {
				let half = 3 - row;
				s.fill_rect(Rect::new(cx - half, cy - 1 + row, half * 2 + 1, 1), black);
			}
		}
	};
	draw_win31_btn(surf, min_r, false, pressed_min);
	draw_win31_btn(surf, max_r, true, pressed_max);

	// Titlebar center band
	let band_x = sys_r.x + sys_r.w + 1;
	let band_w = (min_r.x - 1 - band_x).max(0);
	let band_r = Rect::new(band_x, cap_y, band_w, cap_h);
	let bg = if active { navy } else { white };
	let fg = if active { white } else { black };
	surf.fill_rect(band_r, bg);
	if band_w > 8 {
		let shown = truncate_to_width(title, band_w - 8);
		let tw = measure_text(&shown);
		let tx = band_x + ((band_w - tw) / 2).max(4);
		let ty = cap_y + 4;
		draw_text_bold(surf, tx, ty, &shown, fg);
	}
}

fn draw_win31_group_icon_32(surf: &mut Surface, x: i32, y: i32) {
	let black = Rgba8::new(0x00, 0x00, 0x00, 0xFF);
	let white = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
	let navy = Rgba8::new(0x00, 0x00, 0x80, 0xFF);
	let gray = Rgba8::new(0x80, 0x80, 0x80, 0xFF);
	let box_r = Rect::new(x + 2, y + 3, 28, 25);
	surf.fill_rect(Rect::new(box_r.x + 2, box_r.y + 2, box_r.w, box_r.h), gray);
	surf.fill_rect(box_r, white);
	draw_rect_outline(surf, box_r, black);
	surf.fill_rect(Rect::new(box_r.x + 1, box_r.y + 1, box_r.w - 2, 5), navy);
	surf.fill_rect(Rect::new(box_r.x + 1, box_r.y + 6, box_r.w - 2, 1), black);
	// Six miniature program icons inside the group icon
	let colors = [
		Rgba8::new(0xCC, 0x33, 0x33, 0xFF),
		Rgba8::new(0x22, 0x88, 0x44, 0xFF),
		Rgba8::new(0x22, 0x55, 0xCC, 0xFF),
		Rgba8::new(0xCC, 0x88, 0x11, 0xFF),
		Rgba8::new(0x77, 0x33, 0xAA, 0xFF),
		Rgba8::new(0x00, 0x80, 0x80, 0xFF),
	];
	for (i, &col) in colors.iter().enumerate() {
		let col_i = (i % 3) as i32;
		let row_i = (i / 3) as i32;
		let px = box_r.x + 4 + col_i * 8;
		let py = box_r.y + 9 + row_i * 7;
		surf.fill_rect(Rect::new(px, py, 5, 5), col);
		draw_rect_outline(surf, Rect::new(px, py, 5, 5), black);
	}
}

fn render_window_client(
	surf: &mut Surface,
	cr: Rect,
	win: &mut NativeWasmWindow,
	edition: WindowsEdition,
	_luna_engine: &LunaThemeEngine,
	_luna_scheme: LunaColorScheme,
	_wallpaper_preset: WallpaperPreset,
	explorer_single_click: bool,
	caret_on: bool,
	_window_count: usize,
	_cpu_history: &[u8; 40],
	_mem_history: &[u8; 40],
	real_icons: &HashMap<u32, (u32, u32, Vec<u8>)>,
	open_menu_idx: Option<usize>,
	pointer: (i32, i32),
	scratch_rgba: &mut Vec<u8>,
) {
	// Keep the native port tick counter synchronized in lockstep on every rendered frame.
	win.native_port_ticks = win.native_port_ticks.wrapping_add(1);

	// Priority 1: when the host real x86 .exe (.vab) surface is live, blit it as the primary
	// renderer (scaling cleanly if dimensions differ) and record the rendered real-EXE frame.
	if win.exe_replacement_mode_primary && win.has_live_exe_surface() {
		blit_rgba32_scaled_rect(
			surf,
			cr,
			&win.exe_surface_rgba,
			win.exe_surface_w,
			win.exe_surface_h,
		);
		win.exe_frames_rendered = win.exe_frames_rendered.wrapping_add(1);
		return;
	}

	// Priority 2: for catalog-launched pure PE-recomp applications (Dev-C++, Notepad++, Audacity,
	// EventVwr, Services, DiskMgmt, etc.) render the live PE-reassembled RecompAppInstance
	// directly while waiting for the host .vab .exe surface.
	if win.pure_recomp_window && !matches!(win.app, WasmAppKind::SystemInfo | WasmAppKind::RecompApplet(_)) {
		if let Some(recomp) = win.recomp_app.as_ref() {
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let mut key = 0xcbf2_9ce4_8422_2325u64;
			key = fnv1a_mix_u64(key, edition as u64);
			key = fnv1a_mix_u64(key, 0xCA7A_1060);
			key = fnv1a_mix_u64(key, cw as u64);
			key = fnv1a_mix_u64(key, ch as u64);
			key = fnv1a_mix_u64(key, win.cached_frame_rev);
			let expected_len = (cw as usize) * (ch as usize) * 4;
			if win.cached_frame_key == key
				&& win.cached_frame_w == cw
				&& win.cached_frame_h == ch
				&& win.cached_frame_rgba.len() == expected_len
			{
				blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
			} else {
				win.cached_frame_rgba.resize(expected_len, 0);
				win.cached_frame_rgba.fill(0);
				recomp.borrow_mut().render_rgba32(&mut win.cached_frame_rgba, cw, ch);
				blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				win.cached_frame_key = key;
				win.cached_frame_w = cw;
				win.cached_frame_h = ch;
			}
			return;
		}
	}

	match win.app {
		WasmAppKind::CmdPrompt | WasmAppKind::PowerShell => {
			let bg = rgba_from_rgb24(win.cmd_bg);
			let fg = rgba_from_rgb24(win.cmd_fg);
			surf.fill_rect(cr, bg);

			let line_h = 16;
			let max_w = (cr.w - 16).max(80);
			let adv = mono_char_advance().max(1);
			let (visual_lines, prompt_prefix, prompt_start_idx, start_idx, visible_rows) =
				cmd_visual_lines(win, cr);
			let norm_sel = win.cmd_sel.and_then(|(s, e)| {
				if s == e {
					None
				} else if s <= e {
					Some((s, e))
				} else {
					Some((e, s))
				}
			});

			let mut ty = cr.y + 6;
			for (offset, text) in visual_lines.iter().skip(start_idx).take(visible_rows).enumerate() {
				let abs_idx = start_idx + offset;
				draw_text_mono(surf, cr.x + 8, ty, text, fg);
				if let Some(((r0, c0), (r1, c1))) = norm_sel {
					if abs_idx >= r0 && abs_idx <= r1 {
						let line_len = text.chars().count();
						let sc = if abs_idx == r0 { c0 } else { 0 };
						let ec = if abs_idx == r1 { c1 } else { line_len.saturating_sub(1).max(sc) };
						if ec >= sc {
							let sx = cr.x + 8 + (sc as i32) * adv;
							let sw = (((ec - sc + 1) as i32) * adv).min((cr.x + cr.w - 4 - sx).max(0));
							if sw > 0 {
								surf.fill_rect(
									Rect::new(sx, ty, sw, line_h),
									Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF),
								);
								let slice: String = text
									.chars()
									.skip(sc)
									.take(ec - sc + 1)
									.collect();
								draw_text_mono(surf, sx, ty, &slice, Rgba8::new(0x00, 0x00, 0x00, 0xFF));
							}
						}
					}
				}
				let cur = win.cmd_cursor.min(win.input_buf.len());
				let cols_per_row = (max_w / adv).max(1) as usize;
				let total_col = prompt_prefix.chars().count() + win.input_buf[..cur].chars().count();
				let caret_row = prompt_start_idx + (total_col / cols_per_row);
				let caret_col = total_col % cols_per_row;
				if caret_on && abs_idx == caret_row {
					let cx = cr.x + 8 + (caret_col as i32) * adv;
					surf.fill_rect(Rect::new(cx, ty + line_h - 3, adv, 3), fg);
				}
				ty += line_h;
			}
			let cmd_content_h = (visual_lines.len() as i32) * line_h + 12;
			let cmd_scroll_y = (start_idx as i32) * line_h;
			draw_exact_window_scrollbars(
				surf,
				edition,
				cr,
				cr.w,
				cmd_content_h,
				0,
				cmd_scroll_y,
				ScrollbarPolicy::AutoHide,
				ScrollbarPolicy::Never,
				pointer,
			);
		}
		WasmAppKind::WordPad => {
			surf.fill_rect(cr, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			if let Some(wp) = win.ported_wordpad.as_ref() {
				let layout = wp.compute_layout(cr.w, cr.h);
				if wp.chrome_mode == WordPadChromeMode::Ribbon {
					// Win 7-11 WordPad Ribbon: File / Home / View tabs + command strip
					let tab_bar_h = 24;
					let ribbon_h = layout.menu_or_ribbon.h.max(74);
					surf.fill_rect(
						Rect::new(cr.x, cr.y, cr.w, tab_bar_h),
						Rgba8::new(0xE8, 0xEE, 0xF6, 0xFF),
					);
					let mut tx = cr.x + 8;
					for tab_spec in wordpad_regedit::WORDPAD_RIBBON_TABS {
						let tw = 56;
						let tr = Rect::new(tx, cr.y + 2, tw, tab_bar_h - 2);
						let is_file = tab_spec.tab == wordpad_regedit::WordPadRibbonTab::File;
						let is_active = wp.active_ribbon_tab == tab_spec.tab;
						if is_file {
							surf.fill_rect(tr, Rgba8::new(0x19, 0x67, 0xB8, 0xFF));
							draw_text(surf, tr.x + 14, tr.y + 5, tab_spec.label, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
						} else if is_active {
							surf.fill_rect(tr, Rgba8::new(0xF5, 0xF8, 0xFC, 0xFF));
							draw_rect_outline(surf, tr, Rgba8::new(0xB8, 0xC6, 0xD8, 0xFF));
							draw_text(surf, tr.x + 10, tr.y + 5, tab_spec.label, Rgba8::new(0x14, 0x24, 0x3C, 0xFF));
						} else {
							draw_text(surf, tr.x + 10, tr.y + 5, tab_spec.label, Rgba8::new(0x28, 0x34, 0x48, 0xFF));
						}
						tx += tw + 4;
					}
					let strip_y = cr.y + tab_bar_h;
					let strip_h = (ribbon_h - tab_bar_h).max(46);
					surf.fill_rect(Rect::new(cr.x, strip_y, cr.w, strip_h), Rgba8::new(0xF5, 0xF8, 0xFC, 0xFF));
					surf.fill_rect(Rect::new(cr.x, strip_y + strip_h - 1, cr.w, 1), Rgba8::new(0xC4, 0xCE, 0xDC, 0xFF));
					let fmt = &wp.active_format;
					let align = wp.current_alignment();
					let bullet = wp.current_bulleted();
					draw_text(surf, cr.x + 10, strip_y + 4, &fmt.font_family, Rgba8::new(0x18, 0x24, 0x38, 0xFF));
					draw_text(surf, cr.x + 124, strip_y + 4, &format!("{}pt", fmt.font_pt), Rgba8::new(0x18, 0x24, 0x38, 0xFF));
					let rbtns: [(&str, i32, i32, bool); 9] = [
						("B", 8, 24, fmt.bold),
						("I", 36, 24, fmt.italic),
						("U", 64, 24, fmt.underline),
						("A-", 96, 26, false),
						("A+", 126, 26, false),
						("* ", 162, 32, bullet),
						("L", 204, 24, align == PortedParagraphAlignment::Left),
						("C", 232, 24, align == PortedParagraphAlignment::Center),
						("R", 260, 24, align == PortedParagraphAlignment::Right),
					];
					for (lbl, bx, bw, active_btn) in rbtns {
						let br = Rect::new(cr.x + bx, strip_y + 22, bw, 20);
						surf.fill_rect(
							br,
							if active_btn { Rgba8::new(0xC4, 0xDC, 0xF8, 0xFF) } else { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) },
						);
						draw_rect_outline(surf, br, Rgba8::new(0xA4, 0xB4, 0xC8, 0xFF));
						draw_text(surf, br.x + 6, br.y + 4, lbl, Rgba8::new(0x14, 0x20, 0x30, 0xFF));
					}
					draw_text(surf, cr.x + 300, strip_y + 26, "Font | Paragraph", Rgba8::new(0x5A, 0x68, 0x7C, 0xFF));
				} else {
					// Classic NT 5.1 WordPad: 6 menus + Standard Toolbar + Formatting Toolbar
					surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, 22), Rgba8::new(0xF0, 0xEE, 0xE6, 0xFF));
					surf.fill_rect(Rect::new(cr.x, cr.y + 21, cr.w, 1), Rgba8::new(0xCC, 0xD0, 0xD8, 0xFF));
					draw_window_menubar_headers(surf, cr, win.app, edition, open_menu_idx, pointer);
					if let Some(std_tb) = layout.standard_toolbar {
						let sr = Rect::new(cr.x + std_tb.x, cr.y + std_tb.y, std_tb.w, std_tb.h);
						surf.fill_rect(sr, Rgba8::new(0xEC, 0xEA, 0xE0, 0xFF));
						surf.fill_rect(Rect::new(sr.x, sr.y + sr.h - 1, sr.w, 1), Rgba8::new(0xC4, 0xC4, 0xBE, 0xFF));
						let mut bx = sr.x + 6;
						for btn in wordpad_regedit::STANDARD_TOOLBAR_BUTTONS {
							let bw = (measure_text(btn.label) + 10).max(28);
							if bx + bw > sr.x + sr.w - 4 {
								break;
							}
							let br = Rect::new(bx, sr.y + 3, bw, (sr.h - 6).max(16));
							surf.fill_rect(br, Rgba8::new(0xF8, 0xF8, 0xF4, 0xFF));
							draw_rect_outline(surf, br, Rgba8::new(0xB0, 0xB0, 0xA8, 0xFF));
							draw_text(surf, br.x + 5, br.y + 3, btn.label, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
							bx += bw + 3;
						}
					}
					if let Some(fmt_tb) = layout.format_toolbar {
						let fr = Rect::new(cr.x + fmt_tb.x, cr.y + fmt_tb.y, fmt_tb.w, fmt_tb.h);
						surf.fill_rect(fr, Rgba8::new(0xEC, 0xEA, 0xE0, 0xFF));
						surf.fill_rect(Rect::new(fr.x, fr.y + fr.h - 1, fr.w, 1), Rgba8::new(0xC4, 0xC4, 0xBE, 0xFF));
						let fmt = &wp.active_format;
						let align = wp.current_alignment();
						let bullet = wp.current_bulleted();
						let btns: [(&str, i32, i32, bool); 9] = [
							("B", 8, 24, fmt.bold),
							("I", 36, 24, fmt.italic),
							("U", 64, 24, fmt.underline),
							("A-", 96, 26, false),
							("A+", 126, 26, false),
							("* ", 162, 32, bullet),
							("L", 204, 24, align == PortedParagraphAlignment::Left),
							("C", 232, 24, align == PortedParagraphAlignment::Center),
							("R", 260, 24, align == PortedParagraphAlignment::Right),
						];
						for (lbl, bx, bw, active_btn) in btns {
							let br = Rect::new(fr.x + bx, fr.y + 3, bw, (fr.h - 6).max(16));
							surf.fill_rect(
								br,
								if active_btn { Rgba8::new(0xB8, 0xD4, 0xF4, 0xFF) } else { Rgba8::new(0xF8, 0xFA, 0xFC, 0xFF) },
							);
							draw_rect_outline(surf, br, Rgba8::new(0xA4, 0xB0, 0xC4, 0xFF));
							draw_text(surf, br.x + 6, br.y + 3, lbl, Rgba8::new(0x18, 0x20, 0x2C, 0xFF));
						}
						draw_text(
							surf,
							fr.x + 296,
							fr.y + 6,
							&format!("{} {}pt", fmt.font_family, fmt.font_pt),
							Rgba8::new(0x20, 0x28, 0x38, 0xFF),
						);
					}
				}

				// Inch Ruler (0..6 inches)
				if let Some(rr) = layout.ruler {
					let ruler_r = Rect::new(cr.x + rr.x, cr.y + rr.y, rr.w, rr.h);
					surf.fill_rect(ruler_r, Rgba8::new(0xE8, 0xE6, 0xDF, 0xFF));
					let track_w = (ruler_r.w - 24).clamp(120, 576);
					let track_r = Rect::new(ruler_r.x + 12, ruler_r.y + 4, track_w, (ruler_r.h - 8).max(12));
					surf.fill_rect(track_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
					draw_rect_outline(surf, track_r, Rgba8::new(0xA8, 0xA8, 0xA0, 0xFF));
					let ticks = wp.ruler.ticks();
					let total_ticks = (ticks.len().saturating_sub(1)).max(1) as i32;
					for (ti, tick) in ticks.iter().enumerate() {
						let tx = track_r.x + (ti as i32) * (track_r.w - 1) / total_ticks;
						match tick.kind {
							RulerTickKind::InchNumber(n) => {
								let s = format!("{}", n);
								draw_text(surf, tx - 2, track_r.y + 2, &s, Rgba8::new(0x28, 0x28, 0x28, 0xFF));
							}
							RulerTickKind::HalfInch => {
								surf.fill_rect(Rect::new(tx, track_r.y + 3, 1, 7), Rgba8::new(0x50, 0x50, 0x50, 0xFF));
							}
							RulerTickKind::QuarterInch => {
								surf.fill_rect(Rect::new(tx, track_r.y + 5, 1, 5), Rgba8::new(0x70, 0x70, 0x70, 0xFF));
							}
							RulerTickKind::EighthInch => {
								surf.fill_rect(Rect::new(tx, track_r.y + 7, 1, 3), Rgba8::new(0x90, 0x90, 0x90, 0xFF));
							}
						}
					}
					surf.fill_rect(Rect::new(ruler_r.x, ruler_r.y + ruler_r.h - 1, ruler_r.w, 1), Rgba8::new(0xC0, 0xC0, 0xB8, 0xFF));
				}

				// Rich Text Document Viewport
				let doc_r = Rect::new(
					cr.x + layout.editor.x,
					cr.y + layout.editor.y,
					layout.editor.w.max(40),
					layout.editor.h.max(32),
				);
				surf.fill_rect(doc_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
				let mut ty = doc_r.y + 8;
				for (pidx, para) in wp.paragraphs.iter().enumerate() {
					if ty + 16 > doc_r.y + doc_r.h {
						break;
					}
					let full_text = para.plain_text();
					let lw = measure_text(&full_text).min(doc_r.w - 24);
					let mut tx = doc_r.x + 12;
					if para.bulleted {
						surf.fill_rect(Rect::new(tx + 2, ty + 4, 4, 4), Rgba8::new(0x20, 0x20, 0x20, 0xFF));
						tx += 14;
					}
					if para.alignment == PortedParagraphAlignment::Center {
						tx = doc_r.x + ((doc_r.w - lw) / 2).max(12);
					} else if para.alignment == PortedParagraphAlignment::Right {
						tx = (doc_r.x + doc_r.w - lw - 14).max(doc_r.x + 12);
					}
					let mut rx_cur = tx;
					for run in &para.runs {
						let col = if win.select_all && !run.text.is_empty() {
							let rw = measure_text(&run.text);
							surf.fill_rect(Rect::new(rx_cur, ty, rw.max(4), 14), Rgba8::new(0x31, 0x6A, 0xC5, 0xFF));
							Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
						} else {
							Rgba8::new(
								((run.color >> 16) & 0xFF) as u8,
								((run.color >> 8) & 0xFF) as u8,
								(run.color & 0xFF) as u8,
								0xFF,
							)
						};
						if run.bold {
							draw_text_bold(surf, rx_cur, ty, &run.text, col);
						} else {
							draw_text(surf, rx_cur, ty, &run.text, col);
						}
						let rw = measure_text(&run.text);
						if run.underline && !run.text.is_empty() {
							surf.fill_rect(Rect::new(rx_cur, ty + 12, rw.max(4), 1), col);
						}
						rx_cur += rw;
					}
					if caret_on && pidx == win.cursor_row.min(wp.paragraphs.len().saturating_sub(1)) {
						let c = win.cursor_col.min(full_text.len());
						let cx = tx + measure_text(&full_text[..c]);
						surf.fill_rect(Rect::new(cx, ty, 1, 13), Rgba8::new(0x10, 0x10, 0x10, 0xFF));
					}
					let max_pt = para.runs.iter().map(|r| r.font_pt).max().unwrap_or(10);
					ty += if max_pt >= 16 { 20 } else { 16 };
				}

				if let Some(sb) = layout.status_bar {
					let sy = cr.y + sb.y;
					surf.fill_rect(Rect::new(cr.x, sy, cr.w, sb.h), Rgba8::new(0xF0, 0xF2, 0xF6, 0xFF));
					surf.fill_rect(Rect::new(cr.x, sy, cr.w, 1), Rgba8::new(0xCC, 0xD2, 0xDC, 0xFF));
					draw_text(surf, cr.x + 8, sy + 5, &wp.status_text, Rgba8::new(0x28, 0x28, 0x28, 0xFF));
				}
			}
		}
		WasmAppKind::Notepad => {
			let np_ed = notepad_edition_for(edition);
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let layout = compute_notepad_layout(np_ed, VariantRect::new(0, 0, cr.w.max(1), cr.h.max(1)), 1);
			let cur_row = win.cursor_row.min(win.lines.len().saturating_sub(1));
			let char_count: usize = win.lines.iter().map(|l| l.chars().count()).sum();
			let status_str = if win.notepad_show_status_bar {
				format_notepad_status_bar(
					np_ed,
					cur_row + 1,
					win.cursor_col + 1,
					char_count,
					100,
					"Windows (CRLF)",
					"UTF-8",
				)
			} else {
				String::new()
			};
			let needed = (cw as usize) * (ch as usize) * 4;
			scratch_rgba.resize(needed, 0);
			scratch_rgba.fill(0);
			render_notepad_variant_rgba32(&layout, &win.title, &status_str, scratch_rgba, cw, ch);
			blit_rgba32_rect(surf, cr, scratch_rgba, cw, ch);

			let extra_h = if !win.notepad_show_status_bar {
				layout.status_bar_rect.map(|r| r.h).unwrap_or(0)
			} else {
				0
			};
			let doc_vp = Rect::new(
				cr.x + layout.editor_rect.x,
				cr.y + layout.editor_rect.y,
				layout.editor_rect.w.max(1),
				(layout.editor_rect.h + extra_h).max(32),
			);
			if extra_h > 0 {
				surf.fill_rect(
					doc_vp,
					Rgba8::new(layout.editor_bg.r, layout.editor_bg.g, layout.editor_bg.b, 0xFF),
				);
			}
			let content_h = (win.lines.len() as i32) * 16 + 16;
			let content_w = win
				.lines
				.iter()
				.map(|l| measure_text_mono(l) + 24)
				.max()
				.unwrap_or(0);
			let sb_ed = to_scrollbar_edition(edition);
			let sb_thick = ScrollbarMetrics::for_edition(sb_ed).thickness;
			let sb_vis = compute_scrollbar_visibility(
				doc_vp.w,
				doc_vp.h,
				content_w,
				content_h,
				ScrollbarPolicy::AutoHide,
				ScrollbarPolicy::AutoHide,
				sb_thick,
			);
			let doc_w = sb_vis.effective_viewport_w.max(40);
			let doc_h = sb_vis.effective_viewport_h.max(32);

			let visible_lines = ((doc_h - 10) / 16).max(1) as usize;
			let scroll_top = if cur_row >= visible_lines {
				cur_row + 1 - visible_lines
			} else {
				0
			};

			let mut ty = doc_vp.y + 6;
			for (idx, line) in win.lines.iter().enumerate().skip(scroll_top).take(visible_lines) {
				let lw = measure_text_mono(line).min(doc_w - 24);
				let tx = doc_vp.x + 8;
				let text_col = if win.select_all && !line.is_empty() {
					surf.fill_rect(Rect::new(tx, ty, lw.max(4), 14), Rgba8::new(0x31, 0x6A, 0xC5, 0xFF));
					Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
				} else {
					Rgba8::new(layout.editor_fg.r, layout.editor_fg.g, layout.editor_fg.b, 0xFF)
				};
				if win.notepad_word_wrap {
					let wrapped = wrap_console_line(line, (doc_w - 18).max(40));
					for (wi, wline) in wrapped.iter().enumerate() {
						if ty + 14 > doc_vp.y + doc_vp.h {
							break;
						}
						draw_text_mono_clipped(surf, tx, ty, doc_vp.x + doc_w - 6, wline, text_col);
						if wi + 1 < wrapped.len() {
							ty += 16;
						}
					}
				} else {
					draw_text_mono_clipped(surf, tx, ty, doc_vp.x + doc_w - 6, line, text_col);
				}
				if caret_on && idx == cur_row {
					let c = win.cursor_col.min(line.len());
					let cx = tx + measure_text_mono(&line[..c]);
					surf.fill_rect(Rect::new(cx, ty, 1, 13), Rgba8::new(0x10, 0x10, 0x10, 0xFF));
				}
				ty += 16;
			}

			draw_exact_window_scrollbars(
				surf,
				edition,
				doc_vp,
				content_w,
				content_h,
				0,
				(scroll_top as i32) * 16,
				ScrollbarPolicy::AutoHide,
				ScrollbarPolicy::AutoHide,
				pointer,
			);
		}
		WasmAppKind::TaskManager => {
			if win.era_taskmgr.is_some() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 2);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_u64(key, win.selected_row as u64);
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else if let Some(tm) = win.era_taskmgr.as_ref() {
					let rgba = render_era_taskmgr_rgba32(tm, cw, ch);
					blit_rgba32_rect(surf, cr, &rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_rgba = rgba;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			}
		}
		WasmAppKind::ControlPanel => {
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let mut key = 0xcbf2_9ce4_8422_2325u64;
			key = fnv1a_mix_u64(key, edition as u64);
			key = fnv1a_mix_u64(key, 3);
			key = fnv1a_mix_u64(key, cw as u64);
			key = fnv1a_mix_u64(key, ch as u64);
			key = fnv1a_mix_u64(key, win.cached_frame_rev);
			let expected_len = (cw as usize) * (ch as usize) * 4;
			if win.cached_frame_key == key
				&& win.cached_frame_w == cw
				&& win.cached_frame_h == ch
				&& win.cached_frame_rgba.len() == expected_len
			{
				blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
			} else {
				let rgba = control_panel::render_control_panel_rgba32(&win.control_panel, cw, ch);
				blit_rgba32_rect(surf, cr, &rgba, cw, ch);
				win.cached_frame_key = key;
				win.cached_frame_rgba = rgba;
				win.cached_frame_w = cw;
				win.cached_frame_h = ch;
			}
		}
		WasmAppKind::Explorer => {
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let raw_hover_rel = if rect_contains(cr, pointer.0, pointer.1) {
				Some((pointer.0 - cr.x, pointer.1 - cr.y))
			} else {
				None
			};
			let over_breadcrumb_menu = win.explorer_nav.open_breadcrumb_dropdown.is_some()
				&& raw_hover_rel.map_or(false, |(rx, ry)| {
					win.explorer_hit_zones
						.breadcrumb_dropdown_rects
						.iter()
						.any(|(_, r)| rx >= r.x && ry >= r.y && rx < r.x + r.w && ry < r.y + r.h)
				});
			let hover_rel = if over_breadcrumb_menu { None } else { raw_hover_rel };
			let zones_ready = win.explorer_hit_zones_size == (cr.w, cr.h)
				&& !win.explorer_hit_zones.address_bar.is_empty();
			let hovered_zone_idx = if zones_ready {
				explorer_hovered_zone_idx(&win.explorer_hit_zones, hover_rel)
			} else {
				u32::MAX
			};
			let compute_exp_key = |win_ref: &NativeWasmWindow, hz: u32| -> u64 {
				let mut k = 0xcbf2_9ce4_8422_2325u64;
				k = fnv1a_mix_u64(k, edition as u64);
				k = fnv1a_mix_u64(k, 1);
				k = fnv1a_mix_bytes(k, win_ref.explorer_nav.current_path.as_bytes());
				k = fnv1a_mix_u64(k, cw as u64);
				k = fnv1a_mix_u64(k, ch as u64);
				k = fnv1a_mix_u64(k, win_ref.selected_row as u64);
				k = fnv1a_mix_u64(k, hz as u64);
				k = fnv1a_mix_u64(k, win_ref.explorer_nav.expanded_tree_nodes.len() as u64);
				k = fnv1a_mix_u64(
					k,
					(win_ref.explorer_nav.show_nav_pane as u64)
						| ((win_ref.explorer_nav.show_details_pane as u64) << 1)
						| ((win_ref.explorer_nav.show_preview_pane as u64) << 2)
						| (win_ref
							.explorer_nav
							.open_breadcrumb_dropdown
							.map(|i| (i as u64 + 1) << 4)
							.unwrap_or(0)),
				);
				k = fnv1a_mix_u64(k, win_ref.explorer_sort_col.as_index() as u64);
				k = fnv1a_mix_u64(k, win_ref.explorer_sort_asc as u64);
				k = fnv1a_mix_u64(k, win_ref.explorer_nav.back_stack.len() as u64);
				k = fnv1a_mix_u64(k, win_ref.explorer_nav.forward_stack.len() as u64);
				k = fnv1a_mix_u64(k, win_ref.explorer_extra_folders.len() as u64);
				for cw_col in win_ref.explorer_nav.col_widths {
					k = fnv1a_mix_u64(k, cw_col as u64);
				}
				k = fnv1a_mix_u64(k, real_icons.len() as u64);
				fnv1a_mix_u64(k, win_ref.cached_frame_rev)
			};
			let key = compute_exp_key(win, hovered_zone_idx);
			let expected_len = (cw as usize) * (ch as usize) * 4;
			if zones_ready
				&& win.cached_frame_key == key
				&& win.cached_frame_w == cw
				&& win.cached_frame_h == ch
				&& win.cached_frame_rgba.len() == expected_len
			{
				blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
			} else {
				let (rgba, zones) = render_explorer_for_window(win, edition, cw, ch, hover_rel, real_icons);
				win.explorer_hit_zones = zones;
				win.explorer_hit_zones_size = (cr.w, cr.h);
				let next_hz = explorer_hovered_zone_idx(&win.explorer_hit_zones, hover_rel);
				let final_key = compute_exp_key(win, next_hz);
				blit_rgba32_rect(surf, cr, &rgba, cw, ch);
				win.cached_frame_key = final_key;
				win.cached_frame_rgba = rgba;
				win.cached_frame_w = cw;
				win.cached_frame_h = ch;
			}
		}
		WasmAppKind::Calculator => {
			if win.calc.scientific {
				surf.fill_rect(cr, Rgba8::new(0xF0, 0xF2, 0xF6, 0xFF));
				surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, 20), Rgba8::new(0xF6, 0xF8, 0xFC, 0xFF));
				surf.fill_rect(Rect::new(cr.x, cr.y + 19, cr.w, 1), Rgba8::new(0xD4, 0xDA, 0xE4, 0xFF));
				draw_window_menubar_headers(surf, cr, win.app, edition, open_menu_idx, pointer);
				let disp = Rect::new(cr.x + 10, cr.y + 24, (cr.w - 20).max(60), 30);
				surf.fill_rect(disp, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
				draw_rect_outline(surf, disp, Rgba8::new(0xB4, 0xBE, 0xCC, 0xFF));
				if win.calc.memory.abs() > f64::EPSILON {
					draw_text(surf, disp.x + 6, disp.y + 9, "M", Rgba8::new(0x10, 0x48, 0x98, 0xFF));
				}
				let dw = measure_text(&win.calc.display);
				draw_text(
					surf,
					(disp.x + disp.w - dw - 10).max(disp.x + 18),
					disp.y + 9,
					&win.calc.display,
					Rgba8::new(0x10, 0x10, 0x10, 0xFF),
				);
				let rw = ((cr.w - 20) / 4).max(36);
				let rads = [CalcRadix::Hex, CalcRadix::Dec, CalcRadix::Oct, CalcRadix::Bin];
				for (i, rad) in rads.iter().enumerate() {
					let rx = cr.x + 10 + (i as i32) * rw;
					let rr = Rect::new(rx, cr.y + 58, rw - 4, 18);
					let sel = win.calc.radix == *rad;
					surf.fill_rect(
						rr,
						if sel {
							Rgba8::new(0xD0, 0xE4, 0xFA, 0xFF)
						} else {
							Rgba8::new(0xE8, 0xEC, 0xF2, 0xFF)
						},
					);
					draw_rect_outline(surf, rr, Rgba8::new(0xA4, 0xB0, 0xC4, 0xFF));
					let lbl = format!("{} {}", if sel { "(*)" } else { "( )" }, rad.label());
					draw_text(surf, rr.x + 6, rr.y + 3, &lbl, Rgba8::new(0x14, 0x14, 0x14, 0xFF));
				}
				let keys: [[&str; 8]; 5] = [
					["sin", "log", "A", "MC", "MR", "MS", "M+", "BS"],
					["cos", "ln", "B", "7", "8", "9", "/", "sqrt"],
					["tan", "x^y", "C", "4", "5", "6", "*", "%"],
					["n!", "+/-", "D", "1", "2", "3", "-", "1/x"],
					["CE", "E", "F", "Clr", "0", ".", "+", "="],
				];
				let grid_y = cr.y + 82;
				let btn_w = ((cr.w - 20) / 8).max(28);
				let btn_h = ((cr.h - 92) / 5).max(24);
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
						let lw = measure_text(label);
						draw_text(surf, bx + (btn_w - lw) / 2, by + btn_h / 2 - 6, label, fg);
					}
				}
			} else {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let calc_ed = calc_edition_for(edition);
				let layout = compute_calc_layout(calc_ed, VariantRect::new(0, 0, cw as i32, ch as i32));
				let history_text = if let Some(op) = win.calc.pending_op {
					format!("{} {}", win.calc.accumulator, op)
				} else {
					String::new()
				};
				let hovered_id = if rect_contains(cr, pointer.0, pointer.1) {
					layout
						.hit_test_chrome(pointer.0 - cr.x, pointer.1 - cr.y)
						.or_else(|| layout.hit_test(pointer.0 - cr.x, pointer.1 - cr.y).map(|b| b.id))
				} else {
					None
				};
				let memory_set = win.calc.memory.abs() > f64::EPSILON;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 4);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_bytes(key, win.calc.display.as_bytes());
				key = fnv1a_mix_bytes(key, history_text.as_bytes());
				key = fnv1a_mix_u64(key, win.calc.history_open as u64);
				key = fnv1a_mix_u64(key, win.calc.history.len() as u64);
				key = fnv1a_mix_u64(key, memory_set as u64);
				key = fnv1a_mix_u64(key, hovered_id.map(|id| id as u64 + 1).unwrap_or(0));
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else {
					win.cached_frame_rgba.resize(expected_len, 0);
					win.cached_frame_rgba.fill(0);
					render_calc_variant_with_history_rgba32(
						&layout,
						&win.calc.display,
						&history_text,
						win.calc.history_open,
						&win.calc.history,
						hovered_id,
						None,
						None,
						memory_set,
						&mut win.cached_frame_rgba,
						cw,
						ch,
					);
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			}
		}
		WasmAppKind::Paint => {
			let cw = cr.w.max(1) as u32;
			let ch = cr.h.max(1) as u32;
			let layout = compute_paint_layout(
				paint_edition_for(edition),
				VariantRect::new(0, 0, cr.w.max(1), cr.h.max(1)),
			);
			let (active_tool_id, fg_v, bg_v) = if let Some(p) = win.paint.as_ref() {
				(
					paint_tool_to_classic_id(p.tool),
					VariantRgba::new(p.fg_color.r, p.fg_color.g, p.fg_color.b, 0xFF),
					VariantRgba::new(p.bg_color.r, p.bg_color.g, p.bg_color.b, 0xFF),
				)
			} else {
				(
					CLASSIC_PAINT_TOOLS[6].0,
					VariantRgba::from_hex(0x000000),
					VariantRgba::from_hex(0xFFFFFF),
				)
			};
			let needed = (cw as usize) * (ch as usize) * 4;
			scratch_rgba.resize(needed, 0);
			scratch_rgba.fill(0);
			render_paint_variant_rgba32(&layout, active_tool_id, fg_v, bg_v, scratch_rgba, cw, ch);
			blit_rgba32_rect(surf, cr, scratch_rgba, cw, ch);

			if let Some(p) = win.paint.as_ref() {
				let doc_r = layout.canvas_viewport_rect.inset(10, 10);
				if !doc_r.is_empty() {
					let zoom = p.zoom.max(1);
					let max_w = doc_r.w.max(0) as u32;
					let max_h = doc_r.h.max(0) as u32;
					let draw_w = (p.canvas_w * zoom).min(max_w);
					let draw_h = (p.canvas_h * zoom).min(max_h);
					let dst_x0 = cr.x + doc_r.x;
					let dst_y0 = cr.y + doc_r.y;
					let surf_w = surf.width as i32;
					let surf_h = surf.height as i32;
					if zoom == 1 {
						let x_start = dst_x0.max(0);
						let x_end = (dst_x0 + draw_w as i32).min(surf_w);
						let y_start = dst_y0.max(0);
						let y_end = (dst_y0 + draw_h as i32).min(surf_h);
						if x_end > x_start && y_end > y_start {
							let src_x_off = (x_start - dst_x0) as usize;
							let copy_w = (x_end - x_start) as usize;
							for dy in y_start..y_end {
								let py = (dy - dst_y0) as usize;
								let src_row = py * p.canvas_w as usize + src_x_off;
								let dst_row = ((dy as usize) * (surf.width as usize) + (x_start as usize)) * 4;
								for i in 0..copy_w {
									let c = p.pixels[src_row + i];
									let o = dst_row + i * 4;
									surf.pixels[o] = c.r;
									surf.pixels[o + 1] = c.g;
									surf.pixels[o + 2] = c.b;
									surf.pixels[o + 3] = c.a;
								}
							}
						}
					} else {
						for sy in 0..draw_h {
							let py = (sy / zoom).min(p.canvas_h - 1);
							let row = (py * p.canvas_w) as usize;
							for sx in 0..draw_w {
								let px = (sx / zoom).min(p.canvas_w - 1);
								surf.set_pixel(dst_x0 + sx as i32, dst_y0 + sy as i32, p.pixels[row + px as usize]);
							}
						}
					}
					if let Some(sel_r) = p.selection {
						let z = zoom as i32;
						let sr = Rect::new(dst_x0 + sel_r.x * z, dst_y0 + sel_r.y * z, sel_r.w * z, sel_r.h * z);
						draw_rect_outline(surf, sr, Rgba8::new(0x00, 0x68, 0xD8, 0xFF));
					}
					if let Some((tx, ty)) = p.text_anchor {
						let z = zoom as i32;
						draw_text(surf, dst_x0 + tx * z, dst_y0 + ty * z, &p.text_buf, p.fg_color);
					}
				}
			}
		}
		WasmAppKind::RegEdit => {
			surf.fill_rect(cr, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			// Authentic NT 5.1 RegEdit: 5 menus (File, Edit, View, Favorites, Help), NO invented toolbar.
			let _ = REGEDIT_MENUBAR.len();
			if let Some(reg) = win.ported_regedit.as_ref() {
				let layout = reg.compute_layout(cr.w, cr.h);
				let mb_h = layout.menu_bar.h;
				surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, mb_h), Rgba8::new(0xF0, 0xEE, 0xE6, 0xFF));
				surf.fill_rect(Rect::new(cr.x, cr.y + mb_h - 1, cr.w, 1), Rgba8::new(0xC8, 0xCC, 0xD4, 0xFF));
				draw_window_menubar_headers(surf, cr, win.app, edition, open_menu_idx, pointer);

				let tree_r = Rect::new(
					cr.x + layout.tree_pane.x,
					cr.y + layout.tree_pane.y,
					layout.tree_pane.w.max(80),
					layout.tree_pane.h.max(40),
				);
				let split_r = Rect::new(
					cr.x + layout.splitter.x,
					cr.y + layout.splitter.y,
					layout.splitter.w.max(2),
					layout.splitter.h.max(40),
				);
				let list_r = Rect::new(
					cr.x + layout.list_pane.x,
					cr.y + layout.list_pane.y,
					layout.list_pane.w.max(120),
					layout.list_pane.h.max(40),
				);
				surf.fill_rect(split_r, Rgba8::new(0xD8, 0xDC, 0xE4, 0xFF));

				// Left SysTreeView32 pane
				let tree_rows = reg.visible_tree_rows();
				for (i, row) in tree_rows.iter().enumerate() {
					let ry = tree_r.y + 4 + (i as i32) * 18;
					if ry + 18 > tree_r.y + tree_r.h {
						break;
					}
					let indent = (row.depth as i32) * 14;
					let box_x = tree_r.x + 6 + indent;
					if row.has_children {
						let b = Rect::new(box_x, ry + 4, 9, 9);
						surf.fill_rect(b, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
						draw_rect_outline(surf, b, Rgba8::new(0x78, 0x78, 0x78, 0xFF));
						surf.fill_rect(Rect::new(b.x + 2, b.y + 4, 5, 1), Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						if !row.expanded {
							surf.fill_rect(Rect::new(b.x + 4, b.y + 2, 1, 5), Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						}
					}
					let lbl_x = box_x + 14;
					if row.selected {
						surf.fill_rect(
							Rect::new(lbl_x - 2, ry, (tree_r.x + tree_r.w - lbl_x - 2).max(20), 17),
							Rgba8::new(0x31, 0x6A, 0xC5, 0xFF),
						);
					}
					let lbl = truncate_to_width(&row.label, (tree_r.x + tree_r.w - lbl_x - 6).max(24));
					draw_text(
						surf,
						lbl_x,
						ry + 3,
						&lbl,
						if row.selected { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) } else { Rgba8::new(0x14, 0x14, 0x14, 0xFF) },
					);
				}

				// Right 3-column ListView (Name | Type | Data)
				let hdr_h = 20;
				surf.fill_rect(Rect::new(list_r.x, list_r.y, list_r.w, hdr_h), Rgba8::new(0xEC, 0xEA, 0xE2, 0xFF));
				surf.fill_rect(Rect::new(list_r.x, list_r.y + hdr_h - 1, list_r.w, 1), Rgba8::new(0xB8, 0xBC, 0xC4, 0xFF));
				let mut cx = list_r.x;
				let mut col_starts = [list_r.x; 3];
				let mut col_widths = [140i32, 100, (list_r.w - 240).max(80)];
				for (ci, (col_name, default_w)) in REGEDIT_LIST_COLUMNS.iter().enumerate() {
					let cw = if ci == 2 {
						(list_r.x + list_r.w - cx).max(60)
					} else {
						(*default_w).min((list_r.w / 3).max(70))
					};
					col_starts[ci] = cx;
					col_widths[ci] = cw;
					draw_text(surf, cx + 6, list_r.y + 4, col_name, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					if ci < 2 {
						surf.fill_rect(Rect::new(cx + cw - 1, list_r.y + 2, 1, hdr_h - 4), Rgba8::new(0xB0, 0xB4, 0xBC, 0xFF));
					}
					cx += cw;
				}

				let list_rows = reg.visible_list_rows();
				for (i, row) in list_rows.iter().enumerate() {
					let ry = list_r.y + hdr_h + 2 + (i as i32) * 18;
					if ry + 18 > list_r.y + list_r.h {
						break;
					}
					if row.selected {
						surf.fill_rect(
							Rect::new(list_r.x + 2, ry, (list_r.w - 4).max(20), 17),
							Rgba8::new(0x31, 0x6A, 0xC5, 0xFF),
						);
					}
					let fg = if row.selected { Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF) } else { Rgba8::new(0x14, 0x14, 0x14, 0xFF) };
					draw_text(surf, col_starts[0] + 6, ry + 3, &truncate_to_width(&row.name_col, col_widths[0] - 10), fg);
					draw_text(surf, col_starts[1] + 6, ry + 3, &truncate_to_width(&row.type_col, col_widths[1] - 10), fg);
					draw_text(surf, col_starts[2] + 6, ry + 3, &truncate_to_width(&row.data_col, col_widths[2] - 10), fg);
				}

				// Status Bar
				if let Some(sb) = layout.status_bar {
					let sy = cr.y + sb.y;
					surf.fill_rect(Rect::new(cr.x, sy, cr.w, sb.h), Rgba8::new(0xEC, 0xEA, 0xE2, 0xFF));
					surf.fill_rect(Rect::new(cr.x, sy, cr.w, 1), Rgba8::new(0xC0, 0xC4, 0xCC, 0xFF));
					draw_text(
						surf,
						cr.x + 8,
						sy + 5,
						&truncate_to_width(&reg.status_bar_text(), (cr.w - 16).max(40)),
						Rgba8::new(0x18, 0x20, 0x2C, 0xFF),
					);
				}

				// Modal Value Editor Overlay (EditString / EditDword / EditMultiString / EditBinary)
				if let Some(modal) = reg.active_modal.as_ref() {
					let mw = 340.min(cr.w - 24).max(220);
					let mh = 168.min(cr.h - 24).max(130);
					let mr = Rect::new(cr.x + (cr.w - mw) / 2, cr.y + (cr.h - mh) / 2, mw, mh);
					surf.fill_rect(mr, Rgba8::new(0xEC, 0xEA, 0xE2, 0xFF));
					draw_rect_outline(surf, mr, Rgba8::new(0x40, 0x48, 0x58, 0xFF));
					surf.fill_rect(Rect::new(mr.x + 1, mr.y + 1, mr.w - 2, 22), Rgba8::new(0x0A, 0x24, 0x6A, 0xFF));
					draw_text(surf, mr.x + 8, mr.y + 6, modal.dialog_title(), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
					let (vname, vtext, dword_base) = match modal {
						ValueEditorModal::EditString { value_name, text, .. } => (value_name.as_str(), text.as_str(), None),
						ValueEditorModal::EditDword { value_name, text, base, .. } => (value_name.as_str(), text.as_str(), Some(*base)),
						ValueEditorModal::EditMultiString { value_name, lines_text, .. } => (value_name.as_str(), lines_text.as_str(), None),
						ValueEditorModal::EditBinary { value_name, hex_text, .. } => (value_name.as_str(), hex_text.as_str(), None),
					};
					draw_text(surf, mr.x + 12, mr.y + 32, &format!("Value name: {}", vname), Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					draw_text(surf, mr.x + 12, mr.y + 52, "Value data:", Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					let edit_r = Rect::new(mr.x + 12, mr.y + 68, mr.w - 24, 22);
					surf.fill_rect(edit_r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
					draw_rect_outline(surf, edit_r, Rgba8::new(0x68, 0x80, 0xA0, 0xFF));
					draw_text(surf, edit_r.x + 6, edit_r.y + 5, &truncate_to_width(vtext, edit_r.w - 12), Rgba8::new(0x10, 0x10, 0x10, 0xFF));
					if let Some(base) = dword_base {
						let hex_lbl = if base == DwordBase::Hexadecimal { "(*) Hexadecimal" } else { "( ) Hexadecimal" };
						let dec_lbl = if base == DwordBase::Decimal { "(*) Decimal" } else { "( ) Decimal" };
						draw_text(surf, mr.x + 14, mr.y + 100, hex_lbl, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
						draw_text(surf, mr.x + 150, mr.y + 100, dec_lbl, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
					}
					let ok_r = Rect::new(mr.x + mr.w - 156, mr.y + mr.h - 30, 68, 22);
					let cancel_r = Rect::new(mr.x + mr.w - 80, mr.y + mr.h - 30, 68, 22);
					for (br, lbl) in [(ok_r, "OK"), (cancel_r, "Cancel")] {
						surf.fill_rect(br, Rgba8::new(0xE0, 0xE4, 0xEC, 0xFF));
						draw_rect_outline(surf, br, Rgba8::new(0x68, 0x80, 0xA0, 0xFF));
						let lw = measure_text(lbl);
						draw_text(surf, br.x + (br.w - lw) / 2, br.y + 5, lbl, Rgba8::new(0x10, 0x10, 0x10, 0xFF));
					}
				}
			}
		}
		WasmAppKind::DisplayProperties => {
			if win.display_props.is_some() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 5);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else if let Some(dp) = win.display_props.as_ref() {
					let rgba = display_personalization::render_display_personalization_rgba32(dp, cw, ch);
					blit_rgba32_rect(surf, cr, &rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_rgba = rgba;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			}
		}
		WasmAppKind::FolderOptions => {
			surf.fill_rect(cr, Rgba8::new(0xF0, 0xF2, 0xF6, 0xFF));
			draw_text(surf, cr.x + 16, cr.y + 16, "Folder Options - General", Rgba8::new(0x14, 0x24, 0x3C, 0xFF));
			draw_text(surf, cr.x + 16, cr.y + 42, "Click items as follows:", Rgba8::new(0x20, 0x24, 0x2C, 0xFF));
			let r0 = Rect::new(cr.x + 16, cr.y + 64, (cr.w - 32).max(120), 26);
			let r1 = Rect::new(cr.x + 16, cr.y + 96, (cr.w - 32).max(120), 26);
			for (r, selected, label) in [
				(r0, explorer_single_click, "Single-click to open an item (point to select)"),
				(r1, !explorer_single_click, "Double-click to open an item (single-click to select)"),
			] {
				surf.fill_rect(
					r,
					if selected {
						Rgba8::new(0xD8, 0xEA, 0xFC, 0xFF)
					} else {
						Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)
					},
				);
				draw_rect_outline(surf, r, Rgba8::new(0xA4, 0xB0, 0xC4, 0xFF));
				let text = format!("{} {}", if selected { "(*)" } else { "( )" }, label);
				draw_text(surf, r.x + 8, r.y + 7, &truncate_to_width(&text, r.w - 16), Rgba8::new(0x14, 0x18, 0x20, 0xFF));
			}
			let ok_r = Rect::new(cr.x + cr.w - 168, cr.y + cr.h - 34, 72, 24);
			let cancel_r = Rect::new(cr.x + cr.w - 86, cr.y + cr.h - 34, 72, 24);
			for (r, lbl) in [(ok_r, "OK"), (cancel_r, "Cancel")] {
				surf.fill_rect(r, Rgba8::new(0xE0, 0xE4, 0xEC, 0xFF));
				draw_rect_outline(surf, r, Rgba8::new(0x68, 0x80, 0xA0, 0xFF));
				let lw = measure_text(lbl);
				draw_text(surf, r.x + (r.w - lw) / 2, r.y + 6, lbl, Rgba8::new(0x10, 0x10, 0x10, 0xFF));
			}
		}
		WasmAppKind::HelpAndSupport => {
			if win.help_support.is_some() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 6);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else if let Some(hs) = win.help_support.as_ref() {
					let rgba = help_support::render_help_support_rgba32(hs, cw, ch);
					blit_rgba32_rect(surf, cr, &rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_rgba = rgba;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			}
		}
		WasmAppKind::InternetExplorer => {
			if win.browser.is_some() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 7);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else if let Some(session) = win.browser.as_ref() {
					let rgba = iexplore_edge::render_browser_rgba32(session, cw, ch);
					blit_rgba32_rect(surf, cr, &rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_rgba = rgba;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			}
		}
		WasmAppKind::WinVer => {
			if let Some(wv) = win.winver_dlg.as_ref() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let rgba = shell_dialogs::render_winver_dialog_rgba32(wv, cw, ch);
				blit_rgba32_rect(surf, cr, &rgba, cw, ch);
				// Composite uploaded real edition banner bitmap over the banner rect when supplied by the web shell.
				if let Some((bw, bh, _)) = real_icons.get(&ICON_ID_ABOUT_BANNER) {
					let layout = shell_dialogs::compute_winver_dialog_layout(cw, ch, wv);
					let br = layout.banner_rect;
					let h_clamped = (*bh as i32).min(br.h.max(1));
					let w_clamped = (*bw as i32).min(br.w.max(1));
					let bx = cr.x + br.x + ((br.w - w_clamped) / 2).max(0);
					let by = cr.y + br.y + ((br.h - h_clamped) / 2).max(0);
					try_blit_real_icon(
						surf,
						real_icons,
						ICON_ID_ABOUT_BANNER,
						Rect::new(bx, by, w_clamped, h_clamped),
					);
				}
			}
		}
		WasmAppKind::SystemInfo => {
			if let Some(recomp) = win.recomp_app.as_ref() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 0x5150_1A00);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else {
					win.cached_frame_rgba.resize(expected_len, 0);
					win.cached_frame_rgba.fill(0);
					recomp.borrow_mut().render_rgba32(&mut win.cached_frame_rgba, cw, ch);
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			}
		}
		WasmAppKind::RunDialog => {
			if let Some(rd) = win.run_dlg.as_ref() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let rgba = shell_dialogs::render_run_dialog_rgba32(rd, cw, ch);
				blit_rgba32_rect(surf, cr, &rgba, cw, ch);
			}
		}
		WasmAppKind::MsDosExecutive => {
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
		WasmAppKind::ProgramManager => {
			let white = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
			let black = Rgba8::new(0x00, 0x00, 0x00, 0xFF);
			let workspace_bg = white;
			let navy = Rgba8::new(0x00, 0x00, 0x80, 0xFF);

			// Top 20px Win 3.1 menubar: File  Options  Window  Help
			surf.fill_rect(Rect::new(cr.x, cr.y, cr.w, 20), white);
			surf.fill_rect(Rect::new(cr.x, cr.y + 19, cr.w, 1), black);
			draw_window_menubar_headers(surf, cr, win.app, edition, open_menu_idx, pointer);

			// MDI workspace background
			surf.fill_rect(Rect::new(cr.x, cr.y + 20, cr.w, (cr.h - 20).max(0)), workspace_bg);

			let active_group = win.progman_active_group % PROGMAN_GROUPS.len();
			let group = PROGMAN_GROUPS[active_group];

			// Open MDI child group window with authentic Win 3.1 chrome & white interior
			let mdi_r = Rect::new(
				cr.x + 12,
				cr.y + 28,
				(cr.w - 24).max(160),
				(cr.h - 28 - 66).max(120),
			);
			draw_win31_window_frame(surf, mdi_r, group.title, true, false, false, false);
			let inner = Rect::new(
				mdi_r.x + 5,
				mdi_r.y + 25,
				(mdi_r.w - 10).max(80),
				(mdi_r.h - 30).max(60),
			);
			surf.fill_rect(inner, white);

			// 76x64 icon grid inside active MDI group
			let cols = ((inner.w - 16) / 76).max(1) as usize;
			for (idx, item) in group.items.iter().enumerate() {
				let col = (idx % cols) as i32;
				let row = (idx / cols) as i32;
				let cell_x = inner.x + 8 + col * 76;
				let cell_y = inner.y + 8 + row * 64;
				if cell_y + 52 > inner.y + inner.h {
					break;
				}
				let ic_x = cell_x + (76 - 32) / 2;
				let ic_y = cell_y + 4;
				let ic_r = Rect::new(ic_x, ic_y, 32, 32);
				let ic_id = item
					.host_app_id
					.and_then(host_app_icon_id)
					.unwrap_or_else(|| app_icon_id(item.app));
				if !try_blit_real_icon(surf, real_icons, ic_id, ic_r) {
					let accent = match item.app {
						WasmAppKind::Explorer => Rgba8::new(0xE8, 0xB8, 0x38, 0xFF),
						WasmAppKind::CmdPrompt => Rgba8::new(0x18, 0x18, 0x18, 0xFF),
						WasmAppKind::ControlPanel | WasmAppKind::DisplayProperties => {
							Rgba8::new(0x28, 0x70, 0xC8, 0xFF)
						}
						WasmAppKind::Paint => Rgba8::new(0xD8, 0x48, 0x48, 0xFF),
						WasmAppKind::Calculator => Rgba8::new(0x38, 0x88, 0x58, 0xFF),
						_ => Rgba8::new(0x40, 0x64, 0xA8, 0xFF),
					};
					surf.fill_rect(ic_r, accent);
					draw_rect_outline(surf, ic_r, black);
					surf.fill_rect(Rect::new(ic_x + 4, ic_y + 4, 24, 6), white);
				}

				let selected = win.progman_selected_item == Some(idx);
				let label_fg = if selected { white } else { black };
				let (l1, l2) = wrap_icon_label(item.label, 72);
				for (li, line) in [Some(l1.as_str()), l2.as_deref()].into_iter().flatten().enumerate() {
					let tw = measure_text(line);
					let lx = cell_x + ((76 - tw) / 2).max(2);
					let ly = cell_y + 38 + (li as i32) * 12;
					if selected {
						surf.fill_rect(Rect::new(lx - 2, ly - 1, tw + 4, 12), navy);
					}
					draw_text(surf, lx, ly, line, label_fg);
				}
			}

			// Minimized group icons neatly arranged along the bottom of Program Manager
			let min_y = cr.y + (cr.h - 56).max(24);
			let mut slot = 0i32;
			for (g_idx, g) in PROGMAN_GROUPS.iter().enumerate() {
				if g_idx == active_group {
					continue;
				}
				let gx = cr.x + 16 + slot * 96;
				if gx + 76 > cr.x + cr.w {
					break;
				}
				draw_win31_group_icon_32(surf, gx + 24, min_y);
				let tw = measure_text(g.title);
				let lx = gx + ((80 - tw) / 2).max(2);
				draw_text(surf, lx, min_y + 36, g.title, black);
				slot += 1;
			}
		}
		WasmAppKind::RecompApplet(_) => {
			if let Some(recomp) = win.recomp_app.as_ref() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let mut key = 0xcbf2_9ce4_8422_2325u64;
				key = fnv1a_mix_u64(key, edition as u64);
				key = fnv1a_mix_u64(key, 0xA991_E700);
				key = fnv1a_mix_u64(key, cw as u64);
				key = fnv1a_mix_u64(key, ch as u64);
				key = fnv1a_mix_u64(key, win.cached_frame_rev);
				let expected_len = (cw as usize) * (ch as usize) * 4;
				if win.cached_frame_key == key
					&& win.cached_frame_w == cw
					&& win.cached_frame_h == ch
					&& win.cached_frame_rgba.len() == expected_len
				{
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
				} else {
					win.cached_frame_rgba.resize(expected_len, 0);
					win.cached_frame_rgba.fill(0);
					recomp.borrow_mut().render_rgba32(&mut win.cached_frame_rgba, cw, ch);
					blit_rgba32_rect(surf, cr, &win.cached_frame_rgba, cw, ch);
					win.cached_frame_key = key;
					win.cached_frame_w = cw;
					win.cached_frame_h = ch;
				}
			} else if let Some(applet) = win.recomp_applet.as_ref() {
				let cw = cr.w.max(1) as u32;
				let ch = cr.h.max(1) as u32;
				let rgba = applet.render_rgba32(cw, ch);
				blit_rgba32_rect(surf, cr, &rgba, cw, ch);
			}
		}
	}
}

#[allow(dead_code)]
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

const WIN11_TM_SYS_PROCS: [(&str, &str, u32, f32); 10] = [
	("System Idle Process", "0", 82, 0.1),
	("System", "4", 1, 0.3),
	("smss.exe", "248", 0, 1.1),
	("csrss.exe", "336", 0, 4.2),
	("wininit.exe", "384", 0, 4.5),
	("services.exe", "432", 0, 9.1),
	("lsass.exe", "448", 0, 11.3),
	("svchost.exe", "612", 2, 18.6),
	("dwm.exe", "824", 4, 42.3),
	("explorer.exe", "1024", 3, 64.5),
];

fn win11_tm_nav_w(cr: Rect, collapsed: bool) -> i32 {
	if cr.w >= 540 && !collapsed {
		176
	} else {
		48
	}
}

fn win11_tm_nav_rect(cr: Rect, nav_w: i32, idx: usize) -> Rect {
	if idx == 7 {
		Rect::new(cr.x + 6, cr.y + cr.h - 42, (nav_w - 12).max(28), 34)
	} else {
		Rect::new(cr.x + 6, cr.y + 42 + (idx as i32) * 36, (nav_w - 12).max(28), 34)
	}
}

fn win11_tm_cmd_rects(card: Rect, tab: TaskMgrTab) -> (Option<Rect>, Option<Rect>, Option<Rect>) {
	let by = card.y + 7;
	let bh = 28;
	let mut rx = card.x + card.w - 12;
	let min_x = card.x + 128;

	let mut eff_r = None;
	let mut end_r = None;
	if matches!(tab, TaskMgrTab::Processes | TaskMgrTab::Details) {
		let w_eff = 112;
		if rx - w_eff >= min_x {
			rx -= w_eff;
			eff_r = Some(Rect::new(rx, by, w_eff, bh));
			rx -= 6;
		}
		let w_end = 76;
		if rx - w_end >= min_x {
			rx -= w_end;
			end_r = Some(Rect::new(rx, by, w_end, bh));
			rx -= 6;
		}
	}
	let mut run_r = None;
	if tab != TaskMgrTab::Settings {
		let w_run = 110;
		if rx - w_run >= min_x {
			rx -= w_run;
			run_r = Some(Rect::new(rx, by, w_run, bh));
		}
	}
	(run_r, end_r, eff_r)
}

fn win11_tm_heatmap(level: u8) -> Rgba8 {
	match level {
		0 => Rgba8::new(0xFF, 0xF9, 0xE6, 0xFF),
		1 => Rgba8::new(0xFF, 0xF4, 0xCE, 0xFF),
		2 => Rgba8::new(0xFF, 0xE7, 0x93, 0xFF),
		_ => Rgba8::new(0xFF, 0xD2, 0x4C, 0xFF),
	}
}

fn draw_win11_tm_nav_icon(surf: &mut Surface, x: i32, y: i32, idx: usize, col: Rgba8) {
	match idx {
		0 => {
			draw_rect_outline(surf, Rect::new(x + 1, y + 1, 6, 6), col);
			draw_rect_outline(surf, Rect::new(x + 9, y + 1, 6, 6), col);
			draw_rect_outline(surf, Rect::new(x + 1, y + 9, 6, 6), col);
			draw_rect_outline(surf, Rect::new(x + 9, y + 9, 6, 6), col);
		}
		1 => {
			draw_rect_outline(surf, Rect::new(x + 1, y + 2, 14, 12), col);
			draw_line(surf, x + 2, y + 9, x + 5, y + 9, col);
			draw_line(surf, x + 5, y + 9, x + 7, y + 5, col);
			draw_line(surf, x + 7, y + 5, x + 10, y + 11, col);
			draw_line(surf, x + 10, y + 11, x + 13, y + 8, col);
		}
		2 => {
			draw_rect_outline(surf, Rect::new(x + 2, y + 2, 12, 12), col);
			draw_line(surf, x + 8, y + 4, x + 8, y + 8, col);
			draw_line(surf, x + 8, y + 8, x + 11, y + 10, col);
		}
		3 => {
			draw_rect_outline(surf, Rect::new(x + 1, y + 2, 14, 12), col);
			draw_line(surf, x + 8, y + 11, x + 11, y + 6, col);
		}
		4 => {
			draw_rect_outline(surf, Rect::new(x + 5, y + 1, 6, 6), col);
			draw_rect_outline(surf, Rect::new(x + 2, y + 9, 12, 6), col);
		}
		5 => {
			for row in 0..4 {
				surf.fill_rect(Rect::new(x + 2, y + 2 + row * 4, 2, 2), col);
				surf.fill_rect(Rect::new(x + 6, y + 2 + row * 4, 9, 1), col);
			}
		}
		6 => {
			draw_rect_outline(surf, Rect::new(x + 3, y + 3, 10, 10), col);
			surf.fill_rect(Rect::new(x + 6, y + 1, 4, 2), col);
			surf.fill_rect(Rect::new(x + 6, y + 13, 4, 2), col);
			surf.fill_rect(Rect::new(x + 1, y + 6, 2, 4), col);
			surf.fill_rect(Rect::new(x + 13, y + 6, 2, 4), col);
		}
		_ => {
			draw_rect_outline(surf, Rect::new(x + 2, y + 2, 12, 12), col);
			draw_rect_outline(surf, Rect::new(x + 6, y + 6, 4, 4), col);
		}
	}
}

fn draw_win11_tm_graph(
	surf: &mut Surface,
	rect: Rect,
	samples: &[u8],
	line_col: Rgba8,
	fill_col: Rgba8,
	grid_col: Rgba8,
) {
	if rect.w < 4 || rect.h < 4 {
		return;
	}
	surf.fill_rect(rect, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
	let v_steps = if rect.w >= 120 { 10 } else { 4 };
	let h_steps = if rect.h >= 80 { 5 } else { 2 };
	for i in 1..v_steps {
		let gx = rect.x + (rect.w * i) / v_steps;
		surf.fill_rect(Rect::new(gx, rect.y + 1, 1, rect.h - 2), grid_col);
	}
	for i in 1..h_steps {
		let gy = rect.y + (rect.h * i) / h_steps;
		surf.fill_rect(Rect::new(rect.x + 1, gy, rect.w - 2, 1), grid_col);
	}
	if samples.len() >= 2 {
		let n = samples.len();
		let inner_w = (rect.w - 2).max(1);
		let inner_h = (rect.h - 2).max(1);
		let bottom = rect.y + rect.h - 1;
		for px_off in 0..inner_w {
			let idx = (px_off as usize * (n - 1)) / (inner_w as usize).max(1);
			let v = samples[idx].min(100) as i32;
			let top_y = bottom - (v * inner_h) / 100;
			let fh = (bottom - top_y).max(0);
			if fh > 0 {
				surf.fill_rect(Rect::new(rect.x + 1 + px_off, top_y, 1, fh), fill_col);
			}
		}
		let mut prev_x = rect.x + 1;
		let mut prev_y = bottom - (samples[0].min(100) as i32 * inner_h) / 100;
		for (i, &v) in samples.iter().enumerate().skip(1) {
			let sx = rect.x + 1 + (i as i32 * inner_w) / ((n - 1) as i32);
			let sy = bottom - (v.min(100) as i32 * inner_h) / 100;
			draw_line(surf, prev_x, prev_y, sx, sy, line_col);
			if rect.w >= 100 && sy + 1 < bottom {
				draw_line(surf, prev_x, (prev_y + 1).min(bottom), sx, (sy + 1).min(bottom), line_col);
			}
			prev_x = sx;
			prev_y = sy;
		}
	}
	draw_rect_outline(surf, rect, line_col);
}

fn draw_win11_tm_simple_table(
	surf: &mut Surface,
	content: Rect,
	cols: &[(&str, i32); 4],
	rows: &[(&str, &str, &str, &str, u8)],
	selected: usize,
	pointer: (i32, i32),
	use_heatmap: bool,
) {
	let hdr_h = 28;
	let card_border = Rgba8::new(0xE5, 0xE5, 0xE5, 0xFF);
	let text_primary = Rgba8::new(0x1A, 0x1A, 0x1A, 0xFF);
	let text_secondary = Rgba8::new(0x60, 0x60, 0x60, 0xFF);
	let accent_blue = Rgba8::new(0x00, 0x67, 0xC0, 0xFF);
	let sel_bg = Rgba8::new(0xEB, 0xF3, 0xFC, 0xFF);
	let row_hover_bg = Rgba8::new(0xF4, 0xF4, 0xF4, 0xFF);
	let white = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);

	surf.fill_rect(Rect::new(content.x, content.y, content.w, hdr_h), Rgba8::new(0xF7, 0xF7, 0xF7, 0xFF));
	surf.fill_rect(Rect::new(content.x, content.y + hdr_h - 1, content.w, 1), card_border);
	let mut cx = content.x;
	let mut col_xs = [0i32; 4];
	for (i, (lbl, cw)) in cols.iter().enumerate() {
		col_xs[i] = cx;
		draw_text_clipped(surf, cx + 10, content.y + 8, (cx + *cw - 4).min(content.x + content.w - 4), lbl, text_secondary);
		cx += *cw;
	}
	let sel_clamped = selected.min(rows.len().saturating_sub(1));
	let mut ry = content.y + hdr_h + 1;
	for (idx, (c0, c1, c2, c3, heat_lvl)) in rows.iter().enumerate() {
		if ry + 26 > content.y + content.h {
			break;
		}
		let row_r = Rect::new(content.x, ry, content.w, 26);
		let is_sel = idx == sel_clamped;
		let hov = rect_contains(row_r, pointer.0, pointer.1);
		surf.fill_rect(row_r, if is_sel { sel_bg } else if hov { row_hover_bg } else { white });
		if is_sel {
			surf.fill_rect(Rect::new(content.x + 2, ry + 5, 3, 16), accent_blue);
		}
		if use_heatmap {
			let hc = win11_tm_heatmap(*heat_lvl);
			let w2 = cols[2].1.min((content.x + content.w - col_xs[2]).max(0));
			let w3 = cols[3].1.min((content.x + content.w - col_xs[3]).max(0));
			surf.fill_rect(Rect::new(col_xs[2], ry, w2, 25), hc);
			surf.fill_rect(Rect::new(col_xs[3], ry, w3, 25), hc);
		}
		let vals = [*c0, *c1, *c2, *c3];
		for (i, v) in vals.iter().enumerate() {
			let max_x = (col_xs[i] + cols[i].1 - 4).min(content.x + content.w - 4);
			draw_text_clipped(surf, col_xs[i] + 10, ry + 7, max_x, v, text_primary);
		}
		surf.fill_rect(Rect::new(content.x, ry + 25, content.w, 1), Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
		ry += 26;
	}
}

#[allow(dead_code)]
fn draw_win11_taskmgr_client(
	surf: &mut Surface,
	cr: Rect,
	win: &NativeWasmWindow,
	all_windows: &[NativeWasmWindow],
	cpu_history: &[u8; 40],
	mem_history: &[u8; 40],
	pointer: (i32, i32),
) {
	let mica_bg = Rgba8::new(0xF3, 0xF3, 0xF3, 0xFF);
	let card_bg = Rgba8::new(0xFA, 0xFA, 0xFA, 0xFF);
	let card_border = Rgba8::new(0xE5, 0xE5, 0xE5, 0xFF);
	let text_primary = Rgba8::new(0x1A, 0x1A, 0x1A, 0xFF);
	let text_secondary = Rgba8::new(0x60, 0x60, 0x60, 0xFF);
	let accent_blue = Rgba8::new(0x00, 0x67, 0xC0, 0xFF);
	let sel_bg = Rgba8::new(0xEB, 0xF3, 0xFC, 0xFF);
	let nav_active_bg = Rgba8::new(0xEA, 0xEA, 0xEA, 0xFF);
	let nav_hover_bg = Rgba8::new(0xE6, 0xE6, 0xE6, 0xFF);
	let row_hover_bg = Rgba8::new(0xF4, 0xF4, 0xF4, 0xFF);
	let white = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);

	// 1. Mica Light backdrop
	surf.fill_rect(cr, mica_bg);

	let nav_w = win11_tm_nav_w(cr, win.taskmgr_nav_collapsed);

	// 2. Top Search Strip (36px tall) + Hamburger button
	let ham_r = Rect::new(cr.x + 6, cr.y + 4, 36, 28);
	if rect_contains(ham_r, pointer.0, pointer.1) {
		blend_rounded_rect(surf, ham_r, 4, nav_hover_bg, nav_hover_bg);
	}
	for row in 0..3 {
		surf.fill_rect(Rect::new(ham_r.x + 11, ham_r.y + 9 + row * 4, 14, 1), text_primary);
	}

	let pill_w = (cr.w - 140).clamp(180, 380);
	let pill_x = (cr.x + (cr.w - pill_w) / 2).max(cr.x + 52);
	let pill_r = Rect::new(pill_x, cr.y + 5, pill_w, 26);
	blend_rounded_rect(surf, pill_r, 5, white, Rgba8::new(0xE0, 0xE0, 0xE0, 0xFF));
	surf.fill_rect(
		Rect::new(pill_r.x + 4, pill_r.y + pill_r.h - 1, (pill_r.w - 8).max(0), 1),
		Rgba8::new(0x8A, 0x8A, 0x8A, 0xFF),
	);
	let mx0 = pill_r.x + 10;
	let my0 = pill_r.y + 8;
	draw_rect_outline(surf, Rect::new(mx0, my0, 7, 7), text_secondary);
	draw_line(surf, mx0 + 6, my0 + 6, mx0 + 10, my0 + 10, text_secondary);
	draw_text_clipped(
		surf,
		pill_r.x + 26,
		pill_r.y + 7,
		pill_r.x + pill_r.w - 8,
		"Type a name, publisher, or PID to search",
		text_secondary,
	);

	// 3. Left NavigationView Rail
	let nav_items: [(&str, TaskMgrTab); 8] = [
		("Processes", TaskMgrTab::Processes),
		("Performance", TaskMgrTab::Performance),
		("App history", TaskMgrTab::AppHistory),
		("Startup apps", TaskMgrTab::StartupApps),
		("Users", TaskMgrTab::Users),
		("Details", TaskMgrTab::Details),
		("Services", TaskMgrTab::Services),
		("Settings", TaskMgrTab::Settings),
	];
	if cr.h > 330 {
		surf.fill_rect(Rect::new(cr.x + 12, cr.y + cr.h - 48, (nav_w - 24).max(12), 1), card_border);
	}
	let active_tab = if win.taskmgr_tab == TaskMgrTab::Applications {
		TaskMgrTab::Processes
	} else {
		win.taskmgr_tab
	};
	for (idx, (label, tab)) in nav_items.iter().enumerate() {
		let nr = win11_tm_nav_rect(cr, nav_w, idx);
		if idx < 7 && nr.y + nr.h > cr.y + cr.h - 50 {
			continue;
		}
		let active = active_tab == *tab;
		let hovered = rect_contains(nr, pointer.0, pointer.1);
		if active {
			blend_rounded_rect(surf, nr, 5, nav_active_bg, nav_active_bg);
			surf.fill_rect(Rect::new(nr.x + 1, nr.y + 9, 3, 16), accent_blue);
		} else if hovered {
			blend_rounded_rect(surf, nr, 5, nav_hover_bg, nav_hover_bg);
		}
		let icon_col = if active { accent_blue } else { text_primary };
		draw_win11_tm_nav_icon(surf, nr.x + 10, nr.y + 9, idx, icon_col);
		if nav_w >= 120 {
			if active {
				draw_text_bold(surf, nr.x + 34, nr.y + 11, label, text_primary);
			} else {
				draw_text_clipped(surf, nr.x + 34, nr.y + 11, nr.x + nr.w - 6, label, text_primary);
			}
		}
	}

	// 4. Main Content Card (#FAFAFA with 1px #E5E5E5 border)
	let card = Rect::new(cr.x + nav_w, cr.y + 36, (cr.w - nav_w).max(80), (cr.h - 36).max(80));
	surf.fill_rect(card, card_bg);
	surf.fill_rect(Rect::new(card.x + 6, card.y, (card.w - 6).max(0), 1), card_border);
	surf.fill_rect(Rect::new(card.x, card.y + 6, 1, (card.h - 6).max(0)), card_border);
	// Rounded top-left corner pixels
	for dy in 0..4 {
		for dx in 0..4 {
			if dx + dy < 3 {
				surf.set_pixel(card.x + dx, card.y + dy, mica_bg);
			} else if dx + dy == 3 {
				surf.set_pixel(card.x + dx, card.y + dy, card_border);
			}
		}
	}

	// 5. Page Header + Command Bar (42px tall)
	let page_title = nav_items
		.iter()
		.find(|(_, t)| *t == active_tab)
		.map(|(l, _)| *l)
		.unwrap_or("Processes");
	draw_text_bold(surf, card.x + 16, card.y + 14, page_title, text_primary);
	surf.fill_rect(Rect::new(card.x + 1, card.y + 42, (card.w - 2).max(0), 1), Rgba8::new(0xEA, 0xEA, 0xEA, 0xFF));

	let sel_key = if win.selected_row < 10 {
		WIN11_TM_SYS_PROCS[win.selected_row].0.to_ascii_lowercase()
	} else if let Some(w) = all_windows.get(win.selected_row - 10) {
		w.exe.to_ascii_lowercase()
	} else {
		String::new()
	};
	let sel_eff_on = !sel_key.is_empty() && win.taskmgr_efficiency.iter().any(|e| e == &sel_key);

	let (run_r, end_r, eff_r) = win11_tm_cmd_rects(card, active_tab);
	let draw_cmd_btn = |s: &mut Surface, r: Rect, label: &str, active_tint: bool| {
		let hov = rect_contains(r, pointer.0, pointer.1);
		let bg = if active_tint {
			sel_bg
		} else if hov {
			Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF)
		} else {
			white
		};
		let bdr = if active_tint {
			accent_blue
		} else {
			Rgba8::new(0xDC, 0xDC, 0xDC, 0xFF)
		};
		blend_rounded_rect(s, r, 4, bg, bdr);
		let lw = measure_text(label);
		draw_text_clipped(s, r.x + ((r.w - lw) / 2).max(4), r.y + 8, r.x + r.w - 4, label, text_primary);
	};
	if let Some(r) = run_r {
		draw_cmd_btn(surf, r, "+ Run new task", false);
	}
	if let Some(r) = end_r {
		draw_cmd_btn(surf, r, "End task", false);
	}
	if let Some(r) = eff_r {
		draw_cmd_btn(surf, r, "Efficiency mode", sel_eff_on);
	}

	let content = Rect::new(card.x + 1, card.y + 43, (card.w - 2).max(40), (card.h - 44).max(40));
	let cpu_cur = cpu_history[39];
	let mem_cur = mem_history[39];
	let disk_cur: u8 = 1;
	let net_cur: u8 = 0;

	match active_tab {
		TaskMgrTab::Processes => {
			let hdr_h = 38;
			surf.fill_rect(Rect::new(content.x, content.y, content.w, hdr_h), Rgba8::new(0xF7, 0xF7, 0xF7, 0xFF));
			surf.fill_rect(Rect::new(content.x, content.y + hdr_h - 1, content.w, 1), card_border);

			let status_w = if content.w < 400 { 58 } else { 76 };
			let cpu_w = 50;
			let mem_w = 60;
			let disk_w = 48;
			let net_w = 50;
			let name_w = (content.w - status_w - cpu_w - mem_w - disk_w - net_w).max(96);

			let x_name = content.x;
			let x_stat = x_name + name_w;
			let x_cpu = x_stat + status_w;
			let x_mem = x_cpu + cpu_w;
			let x_disk = x_mem + mem_w;
			let x_net = x_disk + disk_w;

			for sx in [x_stat, x_cpu, x_mem, x_disk, x_net] {
				if sx < content.x + content.w {
					surf.fill_rect(Rect::new(sx, content.y + 4, 1, hdr_h - 8), Rgba8::new(0xE8, 0xE8, 0xE8, 0xFF));
				}
			}
			draw_text_clipped(surf, x_name + 10, content.y + 13, x_stat - 4, "Name", text_secondary);
			draw_text_clipped(surf, x_stat + 6, content.y + 13, x_cpu - 4, "Status", text_secondary);

			let agg_cols = [
				(x_cpu, cpu_w, format!("{cpu_cur}%"), "CPU"),
				(x_mem, mem_w, format!("{mem_cur}%"), "Memory"),
				(x_disk, disk_w, format!("{disk_cur}%"), "Disk"),
				(x_net, net_w, format!("{net_cur}%"), "Network"),
			];
			for (cx, cw, pct_str, lbl) in agg_cols {
				if cx >= content.x + content.w {
					continue;
				}
				let max_x = (cx + cw - 4).min(content.x + content.w - 2);
				draw_text_bold(surf, cx + 6, content.y + 4, &pct_str, text_primary);
				draw_text_clipped(surf, cx + 6, content.y + 21, max_x, lbl, text_secondary);
			}

			let mut row_idx = 0usize;
			let draw_proc_row = |s: &mut Surface, name: &str, cpu_v: u32, mem_mb: f32, r_idx: usize| {
				let ry = content.y + hdr_h + 1 + (r_idx as i32) * 26;
				if ry + 26 > content.y + content.h {
					return;
				}
				let row_r = Rect::new(content.x, ry, content.w, 26);
				let sel = r_idx == win.selected_row;
				let hov = rect_contains(row_r, pointer.0, pointer.1);
				s.fill_rect(row_r, if sel { sel_bg } else if hov { row_hover_bg } else { white });

				let cpu_lvl = if cpu_v >= 20 { 3 } else if cpu_v >= 8 { 2 } else if cpu_v >= 2 { 1 } else { 0 };
				let mem_lvl = if mem_mb >= 50.0 { 3 } else if mem_mb >= 20.0 { 2 } else if mem_mb >= 8.0 { 1 } else { 0 };
				let disk_lvl = if name.eq_ignore_ascii_case("explorer.exe") { 1 } else { 0 };
				let net_lvl = 0u8;

				let cells = [
					(x_cpu, cpu_w, cpu_lvl, format!("{cpu_v}.0%")),
					(x_mem, mem_w, mem_lvl, format!("{mem_mb:.1} MB")),
					(x_disk, disk_w, disk_lvl, if disk_lvl > 0 { "0.2 MB/s".to_string() } else { "0.0 MB/s".to_string() }),
					(x_net, net_w, net_lvl, "0 Mbps".to_string()),
				];
				for (cx, cw, lvl, val) in cells {
					if cx >= content.x + content.w {
						continue;
					}
					let cell_w = (content.x + content.w - cx).min(cw);
					s.fill_rect(Rect::new(cx, ry, cell_w, 25), win11_tm_heatmap(lvl));
					draw_text_clipped(s, cx + 6, ry + 7, cx + cell_w - 4, &val, text_primary);
				}

				if sel {
					s.fill_rect(Rect::new(content.x + 2, ry + 5, 3, 16), accent_blue);
				}
				s.fill_rect(Rect::new(x_name + 10, ry + 7, 12, 12), Rgba8::new(0x00, 0x78, 0xD4, 0xFF));
				draw_text_clipped(s, x_name + 28, ry + 7, x_stat - 4, name, text_primary);

				if win.taskmgr_efficiency.iter().any(|e| e.eq_ignore_ascii_case(name)) && x_stat < content.x + content.w {
					draw_text_clipped(s, x_stat + 6, ry + 7, x_cpu - 4, "Efficiency", Rgba8::new(0x10, 0x7C, 0x10, 0xFF));
				}
				s.fill_rect(Rect::new(content.x, ry + 25, content.w, 1), Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
			};

			for (name, _pid, cpu_v, mem_mb) in WIN11_TM_SYS_PROCS {
				draw_proc_row(surf, name, cpu_v, mem_mb, row_idx);
				row_idx += 1;
			}
			for w in all_windows {
				draw_proc_row(surf, &w.exe, 1, 14.2, row_idx);
				row_idx += 1;
			}
		}
		TaskMgrTab::Performance => {
			let rail_w = 150.min((content.w / 3).max(110));
			surf.fill_rect(Rect::new(content.x + rail_w, content.y, 1, content.h), card_border);

			let disk_samples: [u8; 40] = [
				1, 1, 2, 1, 1, 3, 2, 1, 1, 1, 2, 4, 2, 1, 1, 1, 2, 1, 1, 1,
				2, 1, 1, 3, 2, 1, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 1, 2, 1,
			];
			let net_samples: [u8; 40] = [
				1, 2, 1, 1, 3, 2, 1, 1, 2, 1, 1, 2, 4, 2, 1, 1, 1, 2, 1, 1,
				1, 2, 1, 1, 2, 3, 1, 1, 1, 2, 1, 1, 1, 2, 1, 1, 2, 1, 1, 1,
			];
			let cards: [(&str, String, &[u8], Rgba8, Rgba8, Rgba8); 4] = [
				(
					"CPU",
					format!("{cpu_cur}% 3.42 GHz"),
					cpu_history,
					accent_blue,
					Rgba8::new(0xE6, 0xF2, 0xFA, 0xFF),
					Rgba8::new(0xD0, 0xE4, 0xF2, 0xFF),
				),
				(
					"Memory",
					format!("4.2/16 GB ({mem_cur}%)"),
					mem_history,
					Rgba8::new(0x8B, 0x12, 0xAE, 0xFF),
					Rgba8::new(0xF4, 0xE8, 0xF9, 0xFF),
					Rgba8::new(0xE4, 0xCC, 0xEC, 0xFF),
				),
				(
					"Disk 0 (C:)",
					format!("SSD {disk_cur}%"),
					&disk_samples,
					Rgba8::new(0x10, 0x7C, 0x10, 0xFF),
					Rgba8::new(0xE8, 0xF5, 0xE9, 0xFF),
					Rgba8::new(0xC8, 0xE6, 0xC9, 0xFF),
				),
				(
					"Ethernet",
					"S: 0 R: 16 Kbps".to_string(),
					&net_samples,
					Rgba8::new(0xA7, 0x4F, 0x01, 0xFF),
					Rgba8::new(0xFD, 0xF0, 0xE6, 0xFF),
					Rgba8::new(0xF0, 0xD8, 0xC2, 0xFF),
				),
			];

			let active_metric = win.taskmgr_perf_metric.min(3);
			for (mi, (title, sub, samples, line_c, fill_c, grid_c)) in cards.iter().enumerate() {
				let mr = Rect::new(content.x + 8, content.y + 10 + (mi as i32) * 62, rail_w - 14, 56);
				if mr.y + mr.h > content.y + content.h - 4 {
					break;
				}
				let is_sel = mi == active_metric;
				let hov = rect_contains(mr, pointer.0, pointer.1);
				if is_sel {
					blend_rounded_rect(surf, mr, 6, sel_bg, sel_bg);
					surf.fill_rect(Rect::new(mr.x + 1, mr.y + 14, 3, 28), accent_blue);
				} else if hov {
					blend_rounded_rect(surf, mr, 6, nav_hover_bg, nav_hover_bg);
				}
				let sp_r = Rect::new(mr.x + 8, mr.y + 10, 38, 36);
				draw_win11_tm_graph(surf, sp_r, samples, *line_c, *fill_c, *grid_c);
				draw_text_bold(surf, sp_r.x + sp_r.w + 6, mr.y + 11, title, text_primary);
				draw_text_clipped(surf, sp_r.x + sp_r.w + 6, mr.y + 29, mr.x + mr.w - 4, sub, text_secondary);
			}

			let dx = content.x + rail_w + 14;
			let dw = (content.x + content.w - dx - 14).max(100);
			let (m_title, _m_sub, m_samples, m_line, m_fill, m_grid) = &cards[active_metric];
			let hw_name = match active_metric {
				0 => "Intel(R) Core(TM) i7-13700K",
				1 => "16.0 GB DDR5",
				2 => "NVMe WDC PC SN810 512GB",
				_ => "Intel(R) Ethernet Connection",
			};
			draw_text_bold(surf, dx, content.y + 10, m_title, text_primary);
			let hw_w = measure_text(hw_name);
			draw_text_clipped(surf, (dx + dw - hw_w).max(dx + 96), content.y + 12, dx + dw, hw_name, text_secondary);
			draw_text_clipped(surf, dx, content.y + 30, dx + 120, "% Utilization", text_secondary);
			draw_text_clipped(surf, dx + dw - 34, content.y + 30, dx + dw, "100%", text_secondary);

			let graph_h = (content.h - 160).clamp(96, 200);
			let graph_r = Rect::new(dx, content.y + 46, dw, graph_h);
			draw_win11_tm_graph(surf, graph_r, m_samples, *m_line, *m_fill, *m_grid);
			draw_text_clipped(surf, dx, graph_r.y + graph_r.h + 4, dx + 96, "60 seconds", text_secondary);
			draw_text_clipped(surf, dx + dw - 14, graph_r.y + graph_r.h + 4, dx + dw, "0", text_secondary);

			let sy = graph_r.y + graph_r.h + 24;
			let proc_cnt = (10 + all_windows.len()).to_string();
			let cpu_s = format!("{cpu_cur}%");
			let stats: [(&str, &str); 6] = match active_metric {
				0 => [
					("Utilization", cpu_s.as_str()),
					("Speed", "3.42 GHz"),
					("Processes", proc_cnt.as_str()),
					("Threads", "184"),
					("Handles", "4,128"),
					("Cores", "8 / 16"),
				],
				1 => [
					("In use", "4.2 GB"),
					("Available", "11.8 GB"),
					("Committed", "5.1/18.4 GB"),
					("Cached", "3.8 GB"),
					("Speed", "4800 MT/s"),
					("Form factor", "DIMM"),
				],
				2 => [
					("Active time", "1%"),
					("Avg response", "0.4 ms"),
					("Read speed", "12.4 MB/s"),
					("Write speed", "3.1 MB/s"),
					("Capacity", "512 GB"),
					("Type", "SSD (NVMe)"),
				],
				_ => [
					("Send", "0 Kbps"),
					("Receive", "16 Kbps"),
					("Link speed", "1.0 Gbps"),
					("Connection", "Ethernet"),
					("IPv4", "10.0.2.15"),
					("Status", "Connected"),
				],
			};
			let col_w = (dw / 3).max(84);
			for (si, (k, v)) in stats.iter().enumerate() {
				let gx = dx + ((si % 3) as i32) * col_w;
				let gy = sy + ((si / 3) as i32) * 34;
				if gy + 28 > content.y + content.h {
					break;
				}
				draw_text_clipped(surf, gx, gy, gx + col_w - 6, k, text_secondary);
				draw_text_bold(surf, gx, gy + 14, v, text_primary);
			}
		}
		TaskMgrTab::AppHistory => {
			let cols: [(&str, i32); 4] = [
				("Name", (content.w - 250).max(110)),
				("CPU time", 84),
				("Network", 80),
				("Metered", 86),
			];
			let rows: [(&str, &str, &str, &str, u8); 6] = [
				("Microsoft Edge", "0:04:12", "48.2 MB", "0 MB", 2),
				("Windows Explorer", "0:01:45", "1.4 MB", "0 MB", 1),
				("Settings", "0:00:22", "0.8 MB", "0 MB", 0),
				("Microsoft Store", "0:00:18", "12.6 MB", "0 MB", 1),
				("Notepad", "0:00:09", "0 MB", "0 MB", 0),
				("Photos", "0:00:05", "0 MB", "0 MB", 0),
			];
			draw_win11_tm_simple_table(surf, content, &cols, &rows, win.selected_row, pointer, true);
		}
		TaskMgrTab::StartupApps => {
			let cols: [(&str, i32); 4] = [
				("Name", (content.w - 270).max(110)),
				("Publisher", 110),
				("Status", 74),
				("Impact", 86),
			];
			let rows: [(&str, &str, &str, &str, u8); 6] = [
				("Windows Security", "Microsoft Corp.", "Enabled", "Low", 0),
				("Microsoft Edge", "Microsoft Corp.", "Enabled", "High", 3),
				("OneDrive", "Microsoft Corp.", "Enabled", "Medium", 2),
				("Realtek HD Audio", "Realtek Semi.", "Enabled", "Low", 0),
				("Windows Terminal", "Microsoft Corp.", "Disabled", "None", 0),
				("Teams", "Microsoft Corp.", "Disabled", "None", 0),
			];
			draw_win11_tm_simple_table(surf, content, &cols, &rows, win.selected_row, pointer, false);
		}
		TaskMgrTab::Users => {
			let cols: [(&str, i32); 4] = [
				("User", (content.w - 240).max(110)),
				("Status", 76),
				("CPU", 72),
				("Memory", 92),
			];
			let cpu_s = format!("{cpu_cur}%");
			let mem_s = format!("{mem_cur}% (4.2 GB)");
			let rows: [(&str, &str, &str, &str, u8); 1] = [("User", "Active", cpu_s.as_str(), mem_s.as_str(), 1)];
			draw_win11_tm_simple_table(surf, content, &cols, &rows, 0, pointer, true);
		}
		TaskMgrTab::Details => {
			let hdr_h = 28;
			surf.fill_rect(Rect::new(content.x, content.y, content.w, hdr_h), Rgba8::new(0xF7, 0xF7, 0xF7, 0xFF));
			surf.fill_rect(Rect::new(content.x, content.y + hdr_h - 1, content.w, 1), card_border);
			let c0 = (content.w - 240).max(110);
			let c1 = 56;
			let c2 = 84;
			let xs = [content.x, content.x + c0, content.x + c0 + c1, content.x + c0 + c1 + c2];
			for (i, h) in ["Name", "PID", "Status", "Memory"].iter().enumerate() {
				draw_text_clipped(surf, xs[i] + 8, content.y + 8, content.x + content.w - 4, h, text_secondary);
			}
			let mut row_idx = 0usize;
			for (name, pid, _cpu_v, mem_mb) in WIN11_TM_SYS_PROCS {
				let ry = content.y + hdr_h + 1 + (row_idx as i32) * 26;
				if ry + 26 > content.y + content.h {
					break;
				}
				let row_r = Rect::new(content.x, ry, content.w, 26);
				let sel = row_idx == win.selected_row;
				let hov = rect_contains(row_r, pointer.0, pointer.1);
				surf.fill_rect(row_r, if sel { sel_bg } else if hov { row_hover_bg } else { white });
				if sel {
					surf.fill_rect(Rect::new(content.x + 2, ry + 5, 3, 16), accent_blue);
				}
				let mem_s = format!("{mem_mb:.1} MB");
				draw_text_clipped(surf, xs[0] + 10, ry + 7, xs[1] - 4, name, text_primary);
				draw_text_clipped(surf, xs[1] + 8, ry + 7, xs[2] - 4, pid, text_primary);
				draw_text_clipped(surf, xs[2] + 8, ry + 7, xs[3] - 4, "Running", text_primary);
				draw_text_clipped(surf, xs[3] + 8, ry + 7, content.x + content.w - 4, &mem_s, text_primary);
				surf.fill_rect(Rect::new(content.x, ry + 25, content.w, 1), Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
				row_idx += 1;
			}
			for w in all_windows {
				let ry = content.y + hdr_h + 1 + (row_idx as i32) * 26;
				if ry + 26 > content.y + content.h {
					break;
				}
				let row_r = Rect::new(content.x, ry, content.w, 26);
				let sel = row_idx == win.selected_row;
				let hov = rect_contains(row_r, pointer.0, pointer.1);
				surf.fill_rect(row_r, if sel { sel_bg } else if hov { row_hover_bg } else { white });
				if sel {
					surf.fill_rect(Rect::new(content.x + 2, ry + 5, 3, 16), accent_blue);
				}
				let pid = format!("{}", 1200 + w.id * 16);
				draw_text_clipped(surf, xs[0] + 10, ry + 7, xs[1] - 4, &w.exe, text_primary);
				draw_text_clipped(surf, xs[1] + 8, ry + 7, xs[2] - 4, &pid, text_primary);
				draw_text_clipped(surf, xs[2] + 8, ry + 7, xs[3] - 4, "Running", text_primary);
				draw_text_clipped(surf, xs[3] + 8, ry + 7, content.x + content.w - 4, "14.2 MB", text_primary);
				surf.fill_rect(Rect::new(content.x, ry + 25, content.w, 1), Rgba8::new(0xF0, 0xF0, 0xF0, 0xFF));
				row_idx += 1;
			}
		}
		TaskMgrTab::Services => {
			let cols: [(&str, i32); 4] = [
				("Name", 112),
				("PID", 52),
				("Description", (content.w - 240).max(110)),
				("Status", 76),
			];
			let rows: [(&str, &str, &str, &str, u8); 10] = [
				("AudioSrv", "1140", "Windows Audio", "Running", 0),
				("Dhcp", "924", "DHCP Client", "Running", 0),
				("Dnscache", "1012", "DNS Client", "Running", 0),
				("EventLog", "864", "Windows Event Log", "Running", 0),
				("LanmanWorkstation", "1248", "Workstation", "Running", 0),
				("RpcSs", "612", "Remote Procedure Call (RPC)", "Running", 0),
				("Spooler", "1580", "Print Spooler", "Running", 0),
				("Themes", "1184", "Themes", "Running", 0),
				("WinDefend", "1420", "Microsoft Defender Antivirus", "Running", 0),
				("wuauserv", "", "Windows Update", "Stopped", 0),
			];
			draw_win11_tm_simple_table(surf, content, &cols, &rows, win.selected_row, pointer, false);
		}
		TaskMgrTab::Settings | TaskMgrTab::Applications => {
			let cards_cfg = [
				("Default start page", "Choose which page opens on launch", "Processes"),
				("Real time update speed", "Adjust resource refresh cadence", "Normal"),
				("App theme", "Match Windows light or dark theme", "Use system setting"),
			];
			for (i, (title, desc, val)) in cards_cfg.iter().enumerate() {
				let mr = Rect::new(content.x + 16, content.y + 14 + (i as i32) * 66, (content.w - 32).max(120), 56);
				if mr.y + mr.h > content.y + content.h - 8 {
					break;
				}
				blend_rounded_rect(surf, mr, 6, white, card_border);
				draw_text_bold(surf, mr.x + 14, mr.y + 10, title, text_primary);
				draw_text_clipped(surf, mr.x + 14, mr.y + 30, mr.x + mr.w - 130, desc, text_secondary);
				let pill = Rect::new(mr.x + mr.w - 126, mr.y + 14, 114, 28);
				blend_rounded_rect(surf, pill, 4, mica_bg, Rgba8::new(0xD8, 0xD8, 0xD8, 0xFF));
				draw_text_clipped(surf, pill.x + 8, pill.y + 8, pill.x + pill.w - 6, val, text_primary);
			}
		}
	}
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
	if col.a < 0xFF {
		blend_fill_rect(surf, Rect::new(r.x, r.y, r.w, 1), col);
		blend_fill_rect(surf, Rect::new(r.x, r.y + r.h - 1, r.w, 1), col);
		blend_fill_rect(surf, Rect::new(r.x, r.y + 1, 1, (r.h - 2).max(0)), col);
		blend_fill_rect(surf, Rect::new(r.x + r.w - 1, r.y + 1, 1, (r.h - 2).max(0)), col);
	} else {
		surf.fill_rect(Rect::new(r.x, r.y, r.w, 1), col);
		surf.fill_rect(Rect::new(r.x, r.y + r.h - 1, r.w, 1), col);
		surf.fill_rect(Rect::new(r.x, r.y, 1, r.h), col);
		surf.fill_rect(Rect::new(r.x + r.w - 1, r.y, 1, r.h), col);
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

fn compute_tooltip_rect(sw: i32, sh: i32, anchor: Rect, text: &str) -> Rect {
	let pad_x = 6;
	let pad_y = 4;
	let tw = measure_text(text);
	let margin_x = if sw >= 16 { 4 } else { 0 };
	let margin_y = if sh >= 16 { 4 } else { 0 };
	let max_w = (sw - margin_x * 2).max(1);
	let max_h = (sh - margin_y * 2).max(1);
	let box_w = (tw + pad_x * 2).max(28).min(max_w);
	let box_h = (12 + pad_y * 2).min(max_h);
	let max_bx = (sw - box_w - margin_x).max(margin_x);
	let bx = (anchor.x + (anchor.w - box_w) / 2).clamp(margin_x, max_bx);
	let max_by = (sh - box_h - margin_y).max(margin_y);
	let above_y = anchor.y - box_h - 6;
	let by = if above_y >= margin_y && above_y + box_h <= sh - margin_y {
		above_y
	} else {
		(anchor.y + anchor.h + 6).clamp(margin_y, max_by)
	};
	Rect::new(bx, by, box_w, box_h)
}

fn draw_tooltip(surf: &mut Surface, anchor: Rect, text: &str, edition: WindowsEdition) {
	if text.is_empty() {
		return;
	}
	let pad_x = 6;
	let pad_y = 4;
	let r = compute_tooltip_rect(surf.width as i32, surf.height as i32, anchor, text);
	let shown = truncate_to_width(text, (r.w - pad_x * 2).max(0));

	match edition {
		WindowsEdition::WinVista | WindowsEdition::Win7 => {
			let top = Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF);
			let bot = Rgba8::new(0xE4, 0xE5, 0xF0, 0xFF);
			for row in 0..r.h {
				let t = row as f32 / (r.h - 1).max(1) as f32;
				surf.fill_rect(Rect::new(r.x, r.y + row, r.w, 1), top.lerp(bot, t));
			}
			draw_rect_outline(surf, r, Rgba8::new(0x76, 0x76, 0x76, 0xFF));
			draw_text(surf, r.x + pad_x, r.y + pad_y, &shown, Rgba8::new(0x4C, 0x4C, 0x4C, 0xFF));
		}
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			surf.fill_rect(r, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			draw_rect_outline(surf, r, Rgba8::new(0xCC, 0xCC, 0xCC, 0xFF));
			draw_text(surf, r.x + pad_x, r.y + pad_y, &shown, Rgba8::new(0x18, 0x18, 0x18, 0xFF));
		}
		WindowsEdition::Win11 => {
			let radii = SdfCornerRadii::uniform(4.0);
			let sdf_r = SdfRect::new(r.x, r.y, r.w, r.h);
			rounded_corners_sdf::fill_rounded_rect_sdf_rgba32(
				&mut surf.pixels,
				surf.width,
				surf.height,
				sdf_r,
				radii,
				SdfRgba::new(0xF9, 0xF9, 0xF9, 0xFF),
			);
			rounded_corners_sdf::stroke_rounded_rect_sdf_rgba32(
				&mut surf.pixels,
				surf.width,
				surf.height,
				sdf_r,
				radii,
				1.0,
				SdfRgba::new(0xCC, 0xCC, 0xCC, 0xFF),
			);
			draw_text(surf, r.x + pad_x, r.y + pad_y, &shown, Rgba8::new(0x1A, 0x1A, 0x1A, 0xFF));
		}
		_ => {
			surf.fill_rect(r, Rgba8::new(0xFF, 0xFF, 0xE1, 0xFF));
			draw_rect_outline(surf, r, Rgba8::new(0x00, 0x00, 0x00, 0xFF));
			draw_text(surf, r.x + pad_x, r.y + pad_y, &shown, Rgba8::new(0x00, 0x00, 0x00, 0xFF));
		}
	}
}

#[allow(dead_code)]
#[inline]
fn gamma_sharpen_alpha(cov: u8) -> u8 {
	// Return linear AA coverage directly so Canvas2D-antialiased glyphs stay natural and crisp.
	cov
}

fn select_ported_font_atlas(style: PortedTextStyle) -> Option<Rc<UploadedFontAtlas>> {
	if style.mono {
		return ACTIVE_MONO_FONT_ATLAS
			.with(|slot| slot.borrow().clone())
			.or_else(|| ACTIVE_FONT_ATLAS.with(|slot| slot.borrow().clone()));
	}
	if style.size_px >= 16.0 {
		if let Some(atlas) = ACTIVE_FONT_ATLAS_LARGE.with(|slot| slot.borrow().clone()) {
			return Some(atlas);
		}
	}
	if style.bold {
		if let Some(atlas) = ACTIVE_FONT_ATLAS_BOLD.with(|slot| slot.borrow().clone()) {
			return Some(atlas);
		}
	}
	if style.size_px <= 10.5 {
		if let Some(atlas) = ACTIVE_FONT_ATLAS_SMALL.with(|slot| slot.borrow().clone()) {
			return Some(atlas);
		}
	}
	ACTIVE_FONT_ATLAS.with(|slot| slot.borrow().clone())
}

fn ported_host_measure_text(text: &str, style: PortedTextStyle) -> i32 {
	if let Some(atlas) = select_ported_font_atlas(style) {
		let mut w = 0i32;
		for ch in text.chars() {
			let b = if ch.is_ascii() { ch as u8 } else { b'?' };
			w += atlas.advance_for(b);
		}
		return w;
	}
	ported_text_render::measure_text_fallback_px(text, style)
}

#[allow(clippy::too_many_arguments)]
fn ported_host_draw_text(
	buf: &mut [u8],
	stride_px: usize,
	mut x: i32,
	y: i32,
	text: &str,
	rgba: [u8; 4],
	style: PortedTextStyle,
	max_x: i32,
) {
	if text.is_empty() || stride_px == 0 || rgba[3] == 0 {
		return;
	}
	let height = (buf.len() / (stride_px * 4)) as i32;
	let width = stride_px as i32;
	let clip_right = max_x.min(width);
	if clip_right <= x || height <= 0 {
		return;
	}

	let Some(atlas) = select_ported_font_atlas(style) else {
		ported_text_render::draw_text_fallback_rgba32(buf, stride_px, x, y, text, rgba, style, max_x);
		return;
	};

	let cell_w = atlas.cell_w as usize;
	let cell_h = atlas.cell_h as usize;
	let atlas_w = atlas.atlas_w as usize;
	let nominal_h = (style.size_px.round() as i32).max(12);
	let y_off = y - ((cell_h as i32 - nominal_h) / 2);
	let mode = ported_text_render::current_font_smoothing_mode();

	for ch in text.chars() {
		let b = if ch.is_ascii() { ch as u8 } else { b'?' };
		let adv = atlas.advance_for(b);
		if x >= clip_right {
			break;
		}
		if b > FONT_ATLAS_FIRST_CHAR && (b - FONT_ATLAS_FIRST_CHAR) < FONT_ATLAS_CHAR_COUNT as u8 {
			let idx = (b - FONT_ATLAS_FIRST_CHAR) as usize;
			let src_x0 = idx * cell_w;
			for row in 0..cell_h {
				let dy = y_off + row as i32;
				if dy < 0 || dy >= height {
					continue;
				}
				let row_base = row * atlas_w + src_x0;
				for col in 0..cell_w {
					let dx = x + col as i32;
					if dx >= clip_right {
						break;
					}
					if dx < 0 {
						continue;
					}
					let cov_rgb = atlas.cov_rgb[row_base + col];
					if cov_rgb == [0, 0, 0] {
						continue;
					}
					let dst_idx = (dy as usize * stride_px + dx as usize) * 4;
					if dst_idx + 3 >= buf.len() {
						continue;
					}
					ported_text_render::blend_cleartype_rgb_pixel(
						&mut buf[dst_idx..dst_idx + 4],
						rgba,
						cov_rgb,
						mode,
					);
				}
			}
		}
		x += adv;
	}
}

fn measure_text(text: &str) -> i32 {
	ACTIVE_FONT_ATLAS.with(|slot| {
		if let Some(atlas) = slot.borrow().as_ref() {
			let mut w = 0i32;
			for b in text.bytes() {
				w += atlas.advance_for(b);
			}
			return w;
		}
		let mut w = 0i32;
		for b in text.bytes() {
			w += glyph_8x12(b).0 as i32;
		}
		w
	})
}

fn truncate_to_width(text: &str, max_w: i32) -> &str {
	ACTIVE_FONT_ATLAS.with(|slot| {
		let atlas_ref = slot.borrow();
		let mut w = 0i32;
		let mut end = 0usize;
		for (idx, ch) in text.char_indices() {
			let b = if ch.is_ascii() { ch as u8 } else { b'?' };
			let adv = if let Some(atlas) = atlas_ref.as_ref() {
				atlas.advance_for(b)
			} else {
				glyph_8x12(b).0 as i32
			};
			if w + adv > max_w {
				break;
			}
			end = idx + ch.len_utf8();
			w += adv;
		}
		&text[..end]
	})
}

fn atlas_y_offset(y: i32, cell_h: usize) -> i32 {
	if cell_h < 16 {
		y - ((cell_h as i32 - 12) / 2).max(0)
	} else if cell_h <= 20 {
		y - 2
	} else {
		y - ((cell_h as i32 - 16) / 2)
	}
}

fn draw_text_with_atlas_clipped(
	surf: &mut Surface,
	mut x: i32,
	y: i32,
	max_x: i32,
	text: &str,
	color: Rgba8,
	atlas: &UploadedFontAtlas,
) {
	let cell_w = atlas.cell_w as usize;
	let cell_h = atlas.cell_h as usize;
	let atlas_w = atlas.atlas_w as usize;
	let y_off = atlas_y_offset(y, cell_h);
	let mode = ported_text_render::current_font_smoothing_mode();
	let fg = [color.r, color.g, color.b, color.a];
	for b in text.bytes() {
		let adv = atlas.advance_for(b);
		if x >= max_x {
			break;
		}
		if b > FONT_ATLAS_FIRST_CHAR && (b - FONT_ATLAS_FIRST_CHAR) < FONT_ATLAS_CHAR_COUNT as u8 {
			let idx = (b - FONT_ATLAS_FIRST_CHAR) as usize;
			let src_x0 = idx * cell_w;
			for row in 0..cell_h {
				let dy = y_off + row as i32;
				if dy < 0 || dy >= surf.height as i32 {
					continue;
				}
				let row_base = row * atlas_w + src_x0;
				for col in 0..cell_w {
					let dx = x + col as i32;
					if dx >= max_x {
						break;
					}
					if dx < 0 || dx >= surf.width as i32 {
						continue;
					}
					let cov_rgb = atlas.cov_rgb[row_base + col];
					if cov_rgb == [0, 0, 0] {
						continue;
					}
					let dst_idx = (dy as usize * surf.width as usize + dx as usize) * 4;
					if dst_idx + 3 < surf.pixels.len() {
						ported_text_render::blend_cleartype_rgb_pixel(
							&mut surf.pixels[dst_idx..dst_idx + 4],
							fg,
							cov_rgb,
							mode,
						);
					}
				}
			}
		}
		x += adv;
	}
}

fn draw_text_clipped(surf: &mut Surface, mut x: i32, y: i32, max_x: i32, text: &str, color: Rgba8) {
	if max_x <= x {
		return;
	}
	let used_atlas = ACTIVE_FONT_ATLAS.with(|slot| {
		let atlas_ref = slot.borrow();
		let Some(atlas) = atlas_ref.as_ref() else {
			return false;
		};
		draw_text_with_atlas_clipped(surf, x, y, max_x, text, color, atlas);
		true
	});
	if used_atlas {
		return;
	}

	for b in text.bytes() {
		let (adv, rows) = glyph_8x12(b);
		if x >= max_x {
			break;
		}
		if b != b' ' {
			for (row, bits) in rows.iter().enumerate() {
				if *bits == 0 {
					continue;
				}
				for col in 0..8 {
					let dx = x + col;
					if dx >= max_x {
						break;
					}
					if (bits >> (7 - col)) & 1 != 0 {
						if color.a == 0xFF {
							surf.set_pixel(dx, y + row as i32, color);
						} else {
							surf.blend_pixel(dx, y + row as i32, color);
						}
					}
				}
			}
		}
		x += adv as i32;
	}
}

fn draw_text(surf: &mut Surface, x: i32, y: i32, text: &str, color: Rgba8) {
	let max_x = surf.width as i32;
	draw_text_clipped(surf, x, y, max_x, text, color);
}

fn draw_text_bold(surf: &mut Surface, x: i32, y: i32, text: &str, color: Rgba8) {
	let max_x = surf.width as i32;
	let used_bold = ACTIVE_FONT_ATLAS_BOLD.with(|slot| {
		let atlas_ref = slot.borrow();
		let Some(atlas) = atlas_ref.as_ref() else {
			return false;
		};
		draw_text_with_atlas_clipped(surf, x, y, max_x, text, color, atlas);
		true
	});
	if used_bold {
		return;
	}
	// Avoid double-smearing AA glyphs when only the regular TrueType atlas is loaded.
	if ACTIVE_FONT_ATLAS.with(|slot| slot.borrow().is_some()) {
		draw_text_clipped(surf, x, y, max_x, text, color);
		return;
	}
	// 8x12 bitmap fallback: 1px horizontal embolden.
	draw_text_clipped(surf, x, y, max_x, text, color);
	draw_text_clipped(surf, x + 1, y, max_x, text, color);
}

fn mono_char_advance() -> i32 {
	ACTIVE_MONO_FONT_ATLAS.with(|slot| {
		if let Some(atlas) = slot.borrow().as_ref() {
			atlas.advance_for(b'M')
		} else {
			8
		}
	})
}

fn measure_text_mono(text: &str) -> i32 {
	(text.len() as i32) * mono_char_advance()
}

fn draw_text_mono_clipped(surf: &mut Surface, mut x: i32, y: i32, max_x: i32, text: &str, color: Rgba8) {
	if max_x <= x {
		return;
	}
	let used_atlas = ACTIVE_MONO_FONT_ATLAS.with(|slot| {
		let atlas_ref = slot.borrow();
		let Some(atlas) = atlas_ref.as_ref() else {
			return false;
		};
		let cell_w = atlas.cell_w as usize;
		let cell_h = atlas.cell_h as usize;
		let atlas_w = atlas.atlas_w as usize;
		let adv = atlas.advance_for(b'M');
		let y_off = y - 2;
		let mode = ported_text_render::current_font_smoothing_mode();
		let fg = [color.r, color.g, color.b, color.a];
		for b in text.bytes() {
			if x >= max_x {
				break;
			}
			if b > FONT_ATLAS_FIRST_CHAR && (b - FONT_ATLAS_FIRST_CHAR) < FONT_ATLAS_CHAR_COUNT as u8 {
				let idx = (b - FONT_ATLAS_FIRST_CHAR) as usize;
				let src_x0 = idx * cell_w;
				for row in 0..cell_h {
					let dy = y_off + row as i32;
					if dy < 0 || dy >= surf.height as i32 {
						continue;
					}
					let row_base = row * atlas_w + src_x0;
					for col in 0..cell_w {
						let dx = x + col as i32;
						if dx >= max_x {
							break;
						}
						if dx < 0 || dx >= surf.width as i32 {
							continue;
						}
						let cov_rgb = atlas.cov_rgb[row_base + col];
						if cov_rgb == [0, 0, 0] {
							continue;
						}
						let dst_idx = (dy as usize * surf.width as usize + dx as usize) * 4;
						if dst_idx + 3 < surf.pixels.len() {
							ported_text_render::blend_cleartype_rgb_pixel(
								&mut surf.pixels[dst_idx..dst_idx + 4],
								fg,
								cov_rgb,
								mode,
							);
						}
					}
				}
			}
			x += adv;
		}
		true
	});
	if used_atlas {
		return;
	}

	for b in text.bytes() {
		let (_, rows) = glyph_8x12(b);
		if x >= max_x {
			break;
		}
		if b != b' ' {
			for (row, bits) in rows.iter().enumerate() {
				if *bits == 0 {
					continue;
				}
				for col in 0..8 {
					let dx = x + col;
					if dx >= max_x {
						break;
					}
					if (bits >> (7 - col)) & 1 != 0 {
						if color.a == 0xFF {
							surf.set_pixel(dx, y + row as i32, color);
						} else {
							surf.blend_pixel(dx, y + row as i32, color);
						}
					}
				}
			}
		}
		x += 8;
	}
}

fn draw_text_mono(surf: &mut Surface, x: i32, y: i32, text: &str, color: Rgba8) {
	let max_x = surf.width as i32;
	draw_text_mono_clipped(surf, x, y, max_x, text, color);
}

fn glyph_8x12(ch: u8) -> (u8, [u8; 12]) {
	match ch {
		b' ' => (4, [0; 12]),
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

/// Uploads decoded RGBA8 wallpaper pixels (`w * h * 4` bytes) from the browser so the desktop
/// renders the real Windows wallpaper with cover-fit scaling instead of a procedural gradient.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `w * h * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_wallpaper_rgba(
	h: *mut NativeWinWasm,
	ptr: *const u8,
	w: u32,
	h_px: u32,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || w == 0 || h_px == 0 {
		return -1;
	}
	let Some(byte_len) = (w as usize)
		.checked_mul(h_px as usize)
		.and_then(|px| px.checked_mul(4))
	else {
		return -1;
	};
	let slice = unsafe { std::slice::from_raw_parts(ptr, byte_len) };
	if host.set_wallpaper_rgba(w, h_px, slice.to_vec()) {
		0
	} else {
		-1
	}
}

/// Uploads decoded RGBA8 icon pixels (`w * h * 4` bytes) for a standard Windows icon ID
/// (0=computer, 1=recycle_bin, 2=cmd, 3=notepad, 4=explorer, 5=folder, 6=control_panel,
/// 7=network, 8=calc, 9=mspaint, 10=taskmgr, 11=browser, 12=run, 13=help, 14=search,
/// 15=favorites, 16=libraries, 17=hard_disk, 18=cd_drive, 19=floppy, 20=user_avatar).
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `w * h_px * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_icon_rgba(
	h: *mut NativeWinWasm,
	icon_id: u32,
	ptr: *const u8,
	w: u32,
	h_px: u32,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || w == 0 || h_px == 0 {
		return -1;
	}
	let Some(byte_len) = (w as usize)
		.checked_mul(h_px as usize)
		.and_then(|px| px.checked_mul(4))
	else {
		return -1;
	};
	let slice = unsafe { std::slice::from_raw_parts(ptr, byte_len) };
	if host.set_icon_rgba(icon_id, w, h_px, slice.to_vec()) {
		0
	} else {
		-1
	}
}

/// Uploads decoded RGBA8 `.msstyles` 9-slice bitmap pixels (`w * h_px * 4` bytes) with
/// `SIZINGMARGINS` `(ml, mr, mt, mb)` for a visual-style part ID.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `w * h_px * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_msstyles_part_rgba(
	h: *mut NativeWinWasm,
	part_id: u32,
	ptr: *const u8,
	w: u32,
	h_px: u32,
	ml: u16,
	mr: u16,
	mt: u16,
	mb: u16,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || w == 0 || h_px == 0 {
		return -1;
	}
	let Some(byte_len) = (w as usize)
		.checked_mul(h_px as usize)
		.and_then(|px| px.checked_mul(4))
	else {
		return -1;
	};
	let slice = unsafe { std::slice::from_raw_parts(ptr, byte_len) };
	if host.set_msstyles_part_rgba(part_id, w, h_px, [ml, mr, mt, mb], slice.to_vec()) {
		0
	} else {
		-1
	}
}

/// Uploads an anti-aliased RGBA8 ASCII 32..=126 font atlas (`atlas_w * atlas_h * 4` bytes,
/// 95 horizontal cells) plus exact per-glyph advance widths (`widths_ptr` points to 95 `u8` bytes).
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `atlas_w * atlas_h * 4`
/// readable bytes; `widths_ptr` must point to 95 readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_font_atlas_rgba(
	h: *mut NativeWinWasm,
	ptr: *const u8,
	atlas_w: u32,
	atlas_h: u32,
	widths_ptr: *const u8,
) -> i32 {
	unsafe { vibe_native_win_set_font_atlas_variant_rgba(h, 0, ptr, atlas_w, atlas_h, widths_ptr) }
}

/// Uploads a variant of the anti-aliased RGBA8 ASCII 32..=126 font atlas:
/// `0 = Regular`, `1 = Bold`, `2 = Small`, `3 = Large`.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `atlas_w * atlas_h * 4`
/// readable bytes; `widths_ptr` must point to 95 readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_font_atlas_variant_rgba(
	h: *mut NativeWinWasm,
	variant: u32,
	ptr: *const u8,
	atlas_w: u32,
	atlas_h: u32,
	widths_ptr: *const u8,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || widths_ptr.is_null() || atlas_w == 0 || atlas_h == 0 {
		return -1;
	}
	let Some(byte_len) = (atlas_w as usize)
		.checked_mul(atlas_h as usize)
		.and_then(|px| px.checked_mul(4))
	else {
		return -1;
	};
	let rgba = unsafe { std::slice::from_raw_parts(ptr, byte_len) };
	let widths_slice = unsafe { std::slice::from_raw_parts(widths_ptr, FONT_ATLAS_CHAR_COUNT) };
	let mut widths = [8u8; FONT_ATLAS_CHAR_COUNT];
	widths.copy_from_slice(widths_slice);
	if host.set_font_atlas_variant_rgba(variant, atlas_w, atlas_h, rgba, &widths) {
		0
	} else {
		-1
	}
}

/// Uploads a fixed-width monospace font atlas (`consola.ttf` / `lucon.ttf`, ASCII `32..=126`,
/// 95 horizontal cells of width `cell_w`) used by CMD, PowerShell, and Notepad.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `atlas_w * atlas_h * 4`
/// readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_mono_font_atlas_rgba(
	h: *mut NativeWinWasm,
	ptr: *const u8,
	atlas_w: u32,
	atlas_h: u32,
	cell_w: u32,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || atlas_w == 0 || atlas_h == 0 || cell_w == 0 {
		return -1;
	}
	let Some(byte_len) = (atlas_w as usize)
		.checked_mul(atlas_h as usize)
		.and_then(|px| px.checked_mul(4))
	else {
		return -1;
	};
	let rgba = unsafe { std::slice::from_raw_parts(ptr, byte_len) };
	if host.set_mono_font_atlas_rgba(atlas_w, atlas_h, rgba, cell_w) {
		0
	} else {
		-1
	}
}

/// Returns the active wallpaper preset ID:
/// 0=Default Windows, 1=(None), 2=Bliss, 3=Windows 7, 4=Windows 8.1, 5=Windows 10, 6=Windows 11.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_wallpaper_preset(h: *mut NativeWinWasm) -> u32 {
	unsafe { native_win(h) }
		.map(|host| host.wallpaper_preset.id())
		.unwrap_or(0)
}

/// Uploads decoded RGBA8 user avatar pixels (`w * h * 4` bytes) for Darcy Reed's Start Menu tile.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `w * h_px * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_avatar_rgba(
	h: *mut NativeWinWasm,
	ptr: *const u8,
	w: u32,
	h_px: u32,
) -> i32 {
	unsafe { vibe_native_win_set_icon_rgba(h, ICON_ID_USER_AVATAR, ptr, w, h_px) }
}

/// Returns a static cursor shape code for the current pointer hover region:
/// 0=arrow, 1=ibeam, 2=hand, 3=sizewe, 4=sizens, 5=sizenwse, 6=sizenesw, 7=wait.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
/// Sets the host wall-clock date and time for taskbar and calendar rendering.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_clock(
	h: *mut NativeWinWasm,
	year: u32,
	month: u32,
	day: u32,
	hour: u32,
	minute: u32,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	host.set_clock(year, month, day, hour, minute);
	0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_cursor_name(h: *mut NativeWinWasm) -> u32 {
	unsafe { native_win(h) }.map(|host| host.cursor_code()).unwrap_or(0)
}

/// Returns the byte length of the cursor shape name corresponding to `vibe_native_win_cursor_name`.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_cursor_name_len(h: *mut NativeWinWasm) -> u32 {
	let code = unsafe { native_win(h) }.map(|host| host.cursor_code()).unwrap_or(0);
	match code {
		0 | 1 => 5, // "arrow", "ibeam"
		2 | 7 => 4, // "hand", "wait"
		3 | 4 => 6, // "sizewe", "sizens"
		5 | 6 => 8, // "sizenwse", "sizenesw"
		_ => 5,
	}
}

/// Clears any uploaded custom wallpaper RGBA buffer and restores the edition default wallpaper.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_clear_wallpaper(h: *mut NativeWinWasm) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	host.clear_wallpaper();
	0
}

/// Returns the current system master volume level (`0..=100`).
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_volume(h: *mut NativeWinWasm) -> u32 {
	unsafe { native_win(h) }
		.map(|host| host.volume_level as u32)
		.unwrap_or(72)
}

/// Returns `1` if system audio is muted, `0` otherwise.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_muted(h: *mut NativeWinWasm) -> u32 {
	unsafe { native_win(h) }
		.map(|host| if host.volume_muted { 1 } else { 0 })
		.unwrap_or(0)
}

/// Delivers a vertical mouse wheel delta in notches (positive = scroll down, negative = scroll up).
/// Returns `1` if the desktop state changed and needs repainting, `0` otherwise.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_wheel(h: *mut NativeWinWasm, notches: i32) -> u32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return 0;
	};
	if host.handle_wheel(notches) { 1 } else { 0 }
}

/// Drains a pending host app launch ID (such as `"vscode"`, `"claude"`, `"cursor"`,
/// `"opencode"`, `"antigravity"`, `"vesktop"`, `"prism-launcher"`) into `out_ptr`
/// (up to `max_len` UTF-8 bytes) and returns the number of bytes written, or `0` if none.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `out_ptr` must be writable for `max_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_take_host_launch(
	h: *mut NativeWinWasm,
	out_ptr: *mut u8,
	max_len: u32,
) -> u32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return 0;
	};
	if out_ptr.is_null() || max_len == 0 {
		return 0;
	}
	let Some(app_id) = host.take_host_launch() else {
		return 0;
	};
	let bytes = app_id.as_bytes();
	let n = bytes.len().min(max_len as usize);
	unsafe {
		std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_ptr, n);
	}
	n as u32
}

/// Uploads a live RGBA8 client surface (`w * h_px * 4` bytes) from the host real x86 `.exe`
/// `.vab` co-executor for window `win_id`. Returns `0` on success or `-1` on invalid arguments.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `w * h_px * 4` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_set_exe_surface(
	h: *mut NativeWinWasm,
	win_id: u32,
	ptr: *const u8,
	w: u32,
	h_px: u32,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || w == 0 || h_px == 0 {
		return -1;
	}
	let Some(byte_len) = (w as usize)
		.checked_mul(h_px as usize)
		.and_then(|px| px.checked_mul(4))
	else {
		return -1;
	};
	let slice = unsafe { std::slice::from_raw_parts(ptr, byte_len) };
	if host.set_exe_surface(win_id, w, h_px, slice.to_vec()) {
		0
	} else {
		-1
	}
}

/// Clears any uploaded real `.exe` RGBA surface for `win_id` and falls back to lockstep rendering.
/// Returns `0` on success or `-1` if `win_id` is not found.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_clear_exe_surface(
	h: *mut NativeWinWasm,
	win_id: u32,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if host.clear_exe_surface(win_id) { 0 } else { -1 }
}

/// Drains pending real-EXE lockstep co-execution events as a UTF-8 JSON array into `out_ptr`
/// (up to `max_len` bytes) and returns the number of bytes written, or `0` if none.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `out_ptr` must be writable for `max_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_poll_exe_events(
	h: *mut NativeWinWasm,
	out_ptr: *mut u8,
	max_len: u32,
) -> u32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return 0;
	};
	if out_ptr.is_null() || max_len < 2 {
		return 0;
	}
	let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, max_len as usize) };
	host.poll_exe_events_into(out) as u32
}

/// Encodes the current desktop and open-window state as a raw VBS2 snapshot into an internal
/// buffer and returns its byte length (0 on error). Read the bytes with
/// `vibe_native_win_snapshot_ptr`.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_save_snapshot(h: *mut NativeWinWasm) -> u32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return 0;
	};
	match host.save_snapshot() {
		Ok(bytes) => {
			host.snapshot_buf = bytes;
			host.snapshot_buf.len() as u32
		}
		Err(_) => {
			host.snapshot_buf.clear();
			0
		}
	}
}

/// Returns a pointer to the most recent VBS2 snapshot produced by `vibe_native_win_save_snapshot`.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_snapshot_ptr(h: *mut NativeWinWasm) -> *const u8 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return std::ptr::null();
	};
	host.snapshot_buf.as_ptr()
}

/// Restores the desktop, wallpaper preset, edition, icon positions (selection cleared), and open
/// windows from a raw VBS2 snapshot buffer. Returns 0 on success, -1 on error.
///
/// # Safety
/// `h` must come from `vibe_native_win_create*`; `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vibe_native_win_restore_snapshot(
	h: *mut NativeWinWasm,
	ptr: *const u8,
	len: usize,
) -> i32 {
	let Some(host) = (unsafe { native_win(h) }) else {
		return -1;
	};
	if ptr.is_null() || len == 0 {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
	match host.restore_snapshot(bytes) {
		Ok(()) => 0,
		Err(_) => -1,
	}
}

fn control_panel_edition_for(edition: WindowsEdition) -> ControlPanelEdition {
	match edition {
		WindowsEdition::Win31 | WindowsEdition::Win95 => ControlPanelEdition::Win95,
		WindowsEdition::Win98 => ControlPanelEdition::Win98,
		WindowsEdition::WinMe => ControlPanelEdition::WinMe,
		WindowsEdition::WinNt4 => ControlPanelEdition::WinNt4,
		WindowsEdition::Win2000 => ControlPanelEdition::Win2000,
		WindowsEdition::WinXp => ControlPanelEdition::WinXp,
		WindowsEdition::WinVista | WindowsEdition::Win7 => ControlPanelEdition::Win7,
		WindowsEdition::Win8 | WindowsEdition::Win81 => ControlPanelEdition::Win81,
		WindowsEdition::Win10 => ControlPanelEdition::Win10,
		WindowsEdition::Win11 => ControlPanelEdition::Win11,
	}
}

fn browser_edition_for(edition: WindowsEdition) -> BrowserEdition {
	match edition {
		WindowsEdition::Win31 | WindowsEdition::Win95 => BrowserEdition::Win95,
		WindowsEdition::Win98 => BrowserEdition::Win98,
		WindowsEdition::WinMe => BrowserEdition::WinMe,
		WindowsEdition::WinNt4 | WindowsEdition::Win2000 => BrowserEdition::Win2000,
		WindowsEdition::WinXp => BrowserEdition::WinXp,
		WindowsEdition::WinVista | WindowsEdition::Win7 => BrowserEdition::Win7,
		WindowsEdition::Win8 | WindowsEdition::Win81 => BrowserEdition::Win81,
		WindowsEdition::Win10 => BrowserEdition::Win10,
		WindowsEdition::Win11 => BrowserEdition::Win11,
	}
}

fn help_edition_for(edition: WindowsEdition) -> HelpEdition {
	match edition {
		WindowsEdition::Win31 | WindowsEdition::Win95 => HelpEdition::Win95,
		WindowsEdition::Win98 => HelpEdition::Win98,
		WindowsEdition::WinMe => HelpEdition::WinMe,
		WindowsEdition::WinNt4 => HelpEdition::WinNt4,
		WindowsEdition::Win2000 => HelpEdition::Win2000,
		WindowsEdition::WinXp => HelpEdition::WinXp,
		WindowsEdition::WinVista | WindowsEdition::Win7 => HelpEdition::Win7,
		WindowsEdition::Win8 | WindowsEdition::Win81 => HelpEdition::Win81,
		WindowsEdition::Win10 => HelpEdition::Win10,
		WindowsEdition::Win11 => HelpEdition::Win11,
	}
}

fn display_edition_for(edition: WindowsEdition) -> DisplayEdition {
	match edition {
		WindowsEdition::Win31 | WindowsEdition::Win95 => DisplayEdition::Win95,
		WindowsEdition::Win98 => DisplayEdition::Win98,
		WindowsEdition::WinMe => DisplayEdition::WinMe,
		WindowsEdition::WinNt4 => DisplayEdition::WinNt4,
		WindowsEdition::Win2000 => DisplayEdition::Win2000,
		WindowsEdition::WinXp => DisplayEdition::WinXp,
		WindowsEdition::WinVista | WindowsEdition::Win7 => DisplayEdition::Win7,
		WindowsEdition::Win8 | WindowsEdition::Win81 => DisplayEdition::Win81,
		WindowsEdition::Win10 => DisplayEdition::Win10,
		WindowsEdition::Win11 => DisplayEdition::Win11,
	}
}

fn shell_dialog_edition_for(edition: WindowsEdition) -> ShellDialogEdition {
	match edition {
		WindowsEdition::Win31 | WindowsEdition::Win95 => ShellDialogEdition::Win95,
		WindowsEdition::Win98 => ShellDialogEdition::Win98,
		WindowsEdition::WinMe => ShellDialogEdition::WinMe,
		WindowsEdition::WinNt4 => ShellDialogEdition::WinNt4,
		WindowsEdition::Win2000 => ShellDialogEdition::Win2000,
		WindowsEdition::WinXp => ShellDialogEdition::WinXp,
		WindowsEdition::WinVista | WindowsEdition::Win7 => ShellDialogEdition::Win7,
		WindowsEdition::Win8 | WindowsEdition::Win81 => ShellDialogEdition::Win81,
		WindowsEdition::Win10 => ShellDialogEdition::Win10,
		WindowsEdition::Win11 => ShellDialogEdition::Win11,
	}
}

fn dialog_era_for(edition: WindowsEdition) -> DialogEra {
	shell_dialog_edition_for(edition).era()
}

fn wordpad_chrome_for(edition: WindowsEdition) -> WordPadChromeMode {
	match edition {
		WindowsEdition::Win7
		| WindowsEdition::Win8
		| WindowsEdition::Win81
		| WindowsEdition::Win10
		| WindowsEdition::Win11 => WordPadChromeMode::Ribbon,
		_ => WordPadChromeMode::ClassicMenuBar,
	}
}

fn modern_menu_era_for(edition: WindowsEdition) -> Option<MenuEra> {
	match edition {
		WindowsEdition::Win10 => Some(MenuEra::Win10Light),
		WindowsEdition::Win11 => Some(MenuEra::Win11Light),
		_ => None,
	}
}

fn calc_edition_for(edition: WindowsEdition) -> CalcEdition {
	match edition {
		WindowsEdition::Win31 => CalcEdition::Win31,
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => CalcEdition::Win9x2k,
		WindowsEdition::WinXp => CalcEdition::WinXpLuna,
		WindowsEdition::WinVista | WindowsEdition::Win7 => CalcEdition::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 => CalcEdition::Win81Metro,
		WindowsEdition::Win10 => CalcEdition::Win10Uwp,
		WindowsEdition::Win11 => CalcEdition::Win11Fluent,
	}
}

fn taskmgr_era_for(edition: WindowsEdition) -> TaskMgrEra {
	match edition {
		WindowsEdition::Win31 => TaskMgrEra::Win31,
		WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => TaskMgrEra::Win9xMe,
		WindowsEdition::WinNt4 | WindowsEdition::Win2000 => TaskMgrEra::WinNt4_2k,
		WindowsEdition::WinXp => TaskMgrEra::WinXpLuna,
		WindowsEdition::WinVista | WindowsEdition::Win7 => TaskMgrEra::WinVista7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => TaskMgrEra::Win81_10Fluent,
		WindowsEdition::Win11 => TaskMgrEra::Win11WinUi3,
	}
}

fn paint_edition_for(edition: WindowsEdition) -> PaintEdition {
	match edition {
		WindowsEdition::Win31 => PaintEdition::Win31,
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => PaintEdition::Win9x2k,
		WindowsEdition::WinXp => PaintEdition::WinXpLuna,
		WindowsEdition::WinVista | WindowsEdition::Win7 => PaintEdition::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 => PaintEdition::Win81Metro,
		WindowsEdition::Win10 => PaintEdition::Win10,
		WindowsEdition::Win11 => PaintEdition::Win11Fluent,
	}
}

fn notepad_edition_for(edition: WindowsEdition) -> NotepadEdition {
	match edition {
		WindowsEdition::Win31 => NotepadEdition::Win31,
		WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => NotepadEdition::Win9x2k,
		WindowsEdition::WinXp => NotepadEdition::WinXpLuna,
		WindowsEdition::WinVista | WindowsEdition::Win7 => NotepadEdition::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => NotepadEdition::Win10,
		WindowsEdition::Win11 => NotepadEdition::Win11Mica,
	}
}

fn start_menu_era_for(edition: WindowsEdition) -> StartMenuEra {
	match edition {
		WindowsEdition::Win31
		| WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => StartMenuEra::Win95_98_2k,
		WindowsEdition::WinXp => StartMenuEra::WinXpLuna,
		WindowsEdition::WinVista | WindowsEdition::Win7 => StartMenuEra::Win7Aero,
		WindowsEdition::Win8 | WindowsEdition::Win81 => StartMenuEra::Win81Metro,
		WindowsEdition::Win10 => StartMenuEra::Win10Fluent,
		WindowsEdition::Win11 => StartMenuEra::Win11Mica,
	}
}

fn paint_tool_to_classic_id(tool: PaintTool) -> u16 {
	PaintTool::ALL
		.iter()
		.position(|&t| t == tool)
		.and_then(|idx| CLASSIC_PAINT_TOOLS.get(idx).map(|&(id, _)| id))
		.unwrap_or(CLASSIC_PAINT_TOOLS[6].0)
}

fn classic_id_to_paint_tool(id: u16) -> Option<PaintTool> {
	CLASSIC_PAINT_TOOLS
		.iter()
		.position(|&(tid, _)| tid == id)
		.and_then(|idx| PaintTool::ALL.get(idx).copied())
}

fn window_corner_radii(edition: WindowsEdition, maximized: bool) -> SdfCornerRadii {
	if maximized {
		return SdfCornerRadii::ZERO;
	}
	match edition {
		WindowsEdition::Win11 => SdfCornerRadii::uniform(8.0),
		WindowsEdition::WinVista | WindowsEdition::Win7 => SdfCornerRadii::uniform(6.0),
		WindowsEdition::WinXp => SdfCornerRadii::top_only(6.0),
		_ => SdfCornerRadii::ZERO,
	}
}

fn window_sdf_border_color(edition: WindowsEdition, active: bool) -> Option<SdfRgba> {
	match edition {
		WindowsEdition::Win11 => Some(SdfRgba::new(0x00, 0x00, 0x00, if active { 0x30 } else { 0x1E })),
		WindowsEdition::WinVista | WindowsEdition::Win7 => {
			Some(SdfRgba::new(0x18, 0x2C, 0x44, if active { 0x84 } else { 0x54 }))
		}
		WindowsEdition::WinXp => Some(SdfRgba::new(0x00, 0x3C, 0xA8, if active { 0xA8 } else { 0x6C })),
		_ => None,
	}
}

struct SavedCornerPatches {
	radii: SdfCornerRadii,
	bounds: Rect,
	patches: Vec<(Rect, Vec<u8>)>,
}

fn save_window_corner_patches(surf: &Surface, bounds: Rect, radii: SdfCornerRadii) -> Option<SavedCornerPatches> {
	if radii.max_radius() <= 0.0 || bounds.w <= 0 || bounds.h <= 0 {
		return None;
	}
	let sw = surf.width as i32;
	let sh = surf.height as i32;
	let corner_specs = [
		(radii.tl, bounds.x, bounds.y),
		(radii.tr, bounds.x + bounds.w - (radii.tr.ceil() as i32 + 2), bounds.y),
		(radii.bl, bounds.x, bounds.y + bounds.h - (radii.bl.ceil() as i32 + 2)),
		(
			radii.br,
			bounds.x + bounds.w - (radii.br.ceil() as i32 + 2),
			bounds.y + bounds.h - (radii.br.ceil() as i32 + 2),
		),
	];
	let mut patches = Vec::with_capacity(4);
	for (r, rx, ry) in corner_specs {
		if r <= 0.0 {
			continue;
		}
		let dim = r.ceil() as i32 + 2;
		let x0 = rx.max(0);
		let y0 = ry.max(0);
		let x1 = (rx + dim).min(sw);
		let y1 = (ry + dim).min(sh);
		if x1 <= x0 || y1 <= y0 {
			continue;
		}
		let pr = Rect::new(x0, y0, x1 - x0, y1 - y0);
		let mut saved = vec![0u8; (pr.w * pr.h * 4) as usize];
		for py in 0..pr.h {
			let src_row = (((pr.y + py) as usize) * (surf.width as usize) + (pr.x as usize)) * 4;
			let dst_row = (py as usize) * (pr.w as usize) * 4;
			let row_bytes = (pr.w as usize) * 4;
			saved[dst_row..dst_row + row_bytes].copy_from_slice(&surf.pixels[src_row..src_row + row_bytes]);
		}
		patches.push((pr, saved));
	}
	Some(SavedCornerPatches { radii, bounds, patches })
}

fn apply_sdf_rounded_corners_and_border(
	surf: &mut Surface,
	saved: SavedCornerPatches,
	border_color: Option<SdfRgba>,
) {
	let sdf_rect = SdfRect::new(saved.bounds.x, saved.bounds.y, saved.bounds.w, saved.bounds.h);
	let radii = saved.radii.clamped_to(saved.bounds.w as f32, saved.bounds.h as f32);
	for (pr, bg_pixels) in saved.patches {
		for ly in 0..pr.h {
			let sy = pr.y + ly;
			for lx in 0..pr.w {
				let sx = pr.x + lx;
				let dist = rounded_corners_sdf::rounded_rect_sdf(
					sx as f32 + 0.5,
					sy as f32 + 0.5,
					sdf_rect,
					radii.tl,
					radii.tr,
					radii.br,
					radii.bl,
				);
				let cov = rounded_corners_sdf::sdf_coverage(dist);
				if cov >= 1.0 {
					continue;
				}
				let dst_idx = ((sy as usize) * (surf.width as usize) + (sx as usize)) * 4;
				let bg_idx = ((ly as usize) * (pr.w as usize) + (lx as usize)) * 4;
				if cov <= 0.0 {
					surf.pixels[dst_idx..dst_idx + 4].copy_from_slice(&bg_pixels[bg_idx..bg_idx + 4]);
				} else {
					let inv = 1.0 - cov;
					for c in 0..3 {
						let fg = surf.pixels[dst_idx + c] as f32;
						let bg = bg_pixels[bg_idx + c] as f32;
						surf.pixels[dst_idx + c] = (fg * cov + bg * inv + 0.5).clamp(0.0, 255.0) as u8;
					}
					surf.pixels[dst_idx + 3] = 255;
				}
			}
		}
	}
	if let Some(col) = border_color {
		rounded_corners_sdf::stroke_rounded_rect_sdf_rgba32(
			&mut surf.pixels,
			surf.width,
			surf.height,
			sdf_rect,
			radii,
			1.0,
			col,
		);
	}
}

fn composite_animated_start_surface(
	dst: &mut Surface,
	src: &Surface,
	y_off: i32,
	alpha: f32,
	scale: f32,
) {
	let a_scale = alpha.clamp(0.0, 1.0);
	if a_scale <= 0.001 {
		return;
	}
	let w = dst.width as i32;
	let h = dst.height as i32;
	let use_scale = (scale - 1.0).abs() >= 0.002 && scale > 0.1;
	let cx = w as f32 * 0.5;
	let cy = h as f32 * 0.5;
	let inv_scale = if use_scale { 1.0 / scale } else { 1.0 };

	for dy in 0..h {
		let sy = if use_scale {
			((dy as f32 - y_off as f32 - cy) * inv_scale + cy).round() as i32
		} else {
			dy - y_off
		};
		if sy < 0 || sy >= h {
			continue;
		}
		for dx in 0..w {
			let sx = if use_scale {
				((dx as f32 - cx) * inv_scale + cx).round() as i32
			} else {
				dx
			};
			if sx < 0 || sx >= w {
				continue;
			}
			let s_idx = ((sy as usize) * (src.width as usize) + (sx as usize)) * 4;
			let sa_raw = src.pixels[s_idx + 3];
			if sa_raw == 0 {
				continue;
			}
			let eff_a = ((sa_raw as f32 * a_scale + 0.5) as u32).min(255);
			if eff_a == 0 {
				continue;
			}
			let d_idx = ((dy as usize) * (dst.width as usize) + (dx as usize)) * 4;
			if eff_a == 255 {
				dst.pixels[d_idx] = src.pixels[s_idx];
				dst.pixels[d_idx + 1] = src.pixels[s_idx + 1];
				dst.pixels[d_idx + 2] = src.pixels[s_idx + 2];
				dst.pixels[d_idx + 3] = 255;
			} else {
				let inv = 255 - eff_a;
				dst.pixels[d_idx] =
					((src.pixels[s_idx] as u32 * eff_a + dst.pixels[d_idx] as u32 * inv + 127) / 255) as u8;
				dst.pixels[d_idx + 1] =
					((src.pixels[s_idx + 1] as u32 * eff_a + dst.pixels[d_idx + 1] as u32 * inv + 127) / 255) as u8;
				dst.pixels[d_idx + 2] =
					((src.pixels[s_idx + 2] as u32 * eff_a + dst.pixels[d_idx + 2] as u32 * inv + 127) / 255) as u8;
				dst.pixels[d_idx + 3] = 255;
			}
		}
	}
}

fn calc_cmd_for_control_id(id: u16) -> Option<&'static str> {
	match id {
		calc_variants::IDC_0 => Some("0"),
		calc_variants::IDC_1 => Some("1"),
		calc_variants::IDC_2 => Some("2"),
		calc_variants::IDC_3 => Some("3"),
		calc_variants::IDC_4 => Some("4"),
		calc_variants::IDC_5 => Some("5"),
		calc_variants::IDC_6 => Some("6"),
		calc_variants::IDC_7 => Some("7"),
		calc_variants::IDC_8 => Some("8"),
		calc_variants::IDC_9 => Some("9"),
		calc_variants::IDC_PNT => Some("."),
		calc_variants::IDC_SIGN => Some("+/-"),
		calc_variants::IDC_CLEAR => Some("C"),
		calc_variants::IDC_CENTR => Some("CE"),
		calc_variants::IDC_BACK => Some("BS"),
		calc_variants::IDC_DIV => Some("/"),
		calc_variants::IDC_MUL => Some("*"),
		calc_variants::IDC_ADD => Some("+"),
		calc_variants::IDC_SUB => Some("-"),
		calc_variants::IDC_EQU => Some("="),
		calc_variants::IDC_SQRT => Some("sqrt"),
		calc_variants::IDC_SQR => Some("x^2"),
		calc_variants::IDC_REC => Some("1/x"),
		calc_variants::IDC_PERCENT => Some("%"),
		calc_variants::IDC_MCLEAR => Some("MC"),
		calc_variants::IDC_RECALL => Some("MR"),
		calc_variants::IDC_STORE => Some("MS"),
		calc_variants::IDC_MPLUS => Some("M+"),
		calc_variants::IDC_MMINUS => Some("M-"),
		_ => None,
	}
}

fn cli_tools_edition_for(edition: WindowsEdition) -> CliToolsEdition {
	match edition {
		WindowsEdition::Win11 => CliToolsEdition::Win11,
		WindowsEdition::Win10 => CliToolsEdition::Win10,
		WindowsEdition::Win8 | WindowsEdition::Win81 => CliToolsEdition::Win81,
		WindowsEdition::Win7 => CliToolsEdition::Win7,
		WindowsEdition::WinVista => CliToolsEdition::Vista,
		WindowsEdition::WinXp => CliToolsEdition::WinXp,
		WindowsEdition::Win2000 => CliToolsEdition::Win2000,
		WindowsEdition::WinNt4 => CliToolsEdition::WinNt4,
		WindowsEdition::Win98 | WindowsEdition::WinMe => CliToolsEdition::Win98,
		WindowsEdition::Win95 => CliToolsEdition::Win95,
		WindowsEdition::Win31 => CliToolsEdition::Win31,
	}
}

fn rename_theme_era_for(edition: WindowsEdition) -> RenameThemeEra {
	match edition {
		WindowsEdition::Win31
		| WindowsEdition::Win95
		| WindowsEdition::Win98
		| WindowsEdition::WinMe
		| WindowsEdition::WinNt4
		| WindowsEdition::Win2000 => RenameThemeEra::Classic,
		WindowsEdition::WinXp => RenameThemeEra::Xp,
		WindowsEdition::WinVista | WindowsEdition::Win7 => RenameThemeEra::Vista7,
		WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
			RenameThemeEra::Win10
		}
		WindowsEdition::Win11 => RenameThemeEra::Win11,
	}
}

fn parse_bash_cli_script(rest: &str) -> &str {
	let trimmed = rest.trim();
	if trimmed.is_empty() {
		return "";
	}
	let body = if let Some(s) = trimmed.strip_prefix("-c") {
		if s.is_empty() || s.starts_with(char::is_whitespace) {
			s.trim()
		} else {
			trimmed
		}
	} else if let Some(s) = trimmed.strip_prefix("-lc") {
		if s.is_empty() || s.starts_with(char::is_whitespace) {
			s.trim()
		} else {
			trimmed
		}
	} else {
		trimmed
	};
	if body.len() >= 2
		&& ((body.starts_with('"') && body.ends_with('"'))
			|| (body.starts_with('\'') && body.ends_with('\'')))
	{
		&body[1..body.len() - 1]
	} else {
		body
	}
}

fn blit_rgba32_rect(surf: &mut Surface, dst: Rect, src: &[u8], src_w: u32, src_h: u32) {
	if dst.w <= 0 || dst.h <= 0 || src_w == 0 || src_h == 0 {
		return;
	}
	let copy_w = (dst.w as u32).min(src_w) as i32;
	let copy_h = (dst.h as u32).min(src_h) as i32;
	for dy in 0..copy_h {
		let py = dst.y + dy;
		if py < 0 || py >= surf.height as i32 {
			continue;
		}
		for dx in 0..copy_w {
			let px = dst.x + dx;
			if px < 0 || px >= surf.width as i32 {
				continue;
			}
			let sidx = ((dy as usize) * (src_w as usize) + (dx as usize)) * 4;
			if sidx + 3 >= src.len() {
				continue;
			}
			let a = src[sidx + 3];
			if a == 0 {
				continue;
			}
			let col = Rgba8::new(src[sidx], src[sidx + 1], src[sidx + 2], a);
			if a == 255 {
				surf.set_pixel(px, py, col);
			} else {
				surf.blend_pixel(px, py, col);
			}
		}
	}
}

fn blit_rgba32_scaled_rect(surf: &mut Surface, dst: Rect, src: &[u8], src_w: u32, src_h: u32) {
	if dst.w <= 0 || dst.h <= 0 || src_w == 0 || src_h == 0 {
		return;
	}
	if dst.w as u32 == src_w && dst.h as u32 == src_h {
		blit_rgba32_rect(surf, dst, src, src_w, src_h);
		return;
	}
	let dst_w = dst.w as u64;
	let dst_h = dst.h as u64;
	let sw = src_w as u64;
	let sh = src_h as u64;
	for dy in 0..dst.h {
		let py = dst.y + dy;
		if py < 0 || py >= surf.height as i32 {
			continue;
		}
		let sy = ((dy as u64 * sh) / dst_h).min(sh - 1) as usize;
		let row_off = sy * (src_w as usize);
		for dx in 0..dst.w {
			let px = dst.x + dx;
			if px < 0 || px >= surf.width as i32 {
				continue;
			}
			let sx = ((dx as u64 * sw) / dst_w).min(sw - 1) as usize;
			let sidx = (row_off + sx) * 4;
			if sidx + 3 >= src.len() {
				continue;
			}
			let a = src[sidx + 3];
			if a == 0 {
				continue;
			}
			let col = Rgba8::new(src[sidx], src[sidx + 1], src[sidx + 2], a);
			if a == 255 {
				surf.set_pixel(px, py, col);
			} else {
				surf.blend_pixel(px, py, col);
			}
		}
	}
}

fn argb_u32_to_rgba8(argb: u32) -> Rgba8 {
	Rgba8::new(
		((argb >> 16) & 0xFF) as u8,
		((argb >> 8) & 0xFF) as u8,
		(argb & 0xFF) as u8,
		((argb >> 24) & 0xFF) as u8,
	)
}

fn draw_inline_rename(surf: &mut Surface, editor: &InlineRenameEditor, era: RenameThemeEra) {
	for call in editor.emit_draw_calls(era) {
		match call {
			RenameDrawCall::FillRect { rect, color } => {
				surf.fill_rect(
					Rect::new(rect.x, rect.y, rect.width, rect.height),
					argb_u32_to_rgba8(color),
				);
			}
			RenameDrawCall::FillRoundedRect {
				rect,
				radius,
				color,
			} => {
				let c = argb_u32_to_rgba8(color);
				blend_rounded_rect(
					surf,
					Rect::new(rect.x, rect.y, rect.width, rect.height),
					radius,
					c,
					c,
				);
			}
			RenameDrawCall::StrokeRect {
				rect,
				color,
				thickness,
			} => {
				let c = argb_u32_to_rgba8(color);
				for t in 0..thickness.max(1) {
					draw_rect_outline(
						surf,
						Rect::new(
							rect.x + t,
							rect.y + t,
							(rect.width - t * 2).max(0),
							(rect.height - t * 2).max(0),
						),
						c,
					);
				}
			}
			RenameDrawCall::StrokeRoundedRect {
				rect,
				radius,
				color,
				..
			} => {
				blend_rounded_rect(
					surf,
					Rect::new(rect.x, rect.y, rect.width, rect.height),
					radius,
					Rgba8::new(0, 0, 0, 0),
					argb_u32_to_rgba8(color),
				);
			}
			RenameDrawCall::DrawLine {
				x1,
				y1,
				x2,
				y2,
				color,
				thickness,
			} => {
				let c = argb_u32_to_rgba8(color);
				let rx = x1.min(x2);
				let ry = y1.min(y2);
				let rw = (x2 - x1).abs().max(thickness.max(1));
				let rh = (y2 - y1).abs().max(thickness.max(1));
				surf.fill_rect(Rect::new(rx, ry, rw, rh), c);
			}
			RenameDrawCall::DrawText {
				rect,
				text,
				color,
				..
			} => {
				draw_text_clipped(
					surf,
					rect.x,
					rect.y + ((rect.height - 11).max(0) / 2),
					rect.right(),
					&text,
					argb_u32_to_rgba8(color),
				);
			}
			RenameDrawCall::BalloonTooltip {
				rect,
				message,
				bg_color,
				border_color,
				text_color,
				..
			} => {
				let r = Rect::new(rect.x, rect.y, rect.width, rect.height);
				surf.fill_rect(r, argb_u32_to_rgba8(bg_color));
				draw_rect_outline(surf, r, argb_u32_to_rgba8(border_color));
				let tc = argb_u32_to_rgba8(text_color);
				for (i, line) in message.lines().enumerate() {
					draw_text_clipped(surf, r.x + 6, r.y + 4 + (i as i32) * 14, r.right() - 4, line, tc);
				}
			}
		}
	}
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
			if ed == WindowsEdition::Win31 {
				assert!(!host.windows.is_empty());
			} else {
				assert!(host.windows.is_empty(), "{preset} should boot to a clean desktop");
			}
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
		let pane_px = host.framebuffer.get_pixel(m.client_rect.x + 2, m.client_rect.y + 96);
		assert!(
			pane_px.b > pane_px.r.saturating_add(40),
			"XP Explorer Common Tasks left pane should be blue, got {pane_px:?}"
		);

		// Click Start button to open 380px 2-column Luna Start Menu.
		assert!(host.handle_mouse(40, tb_y + 15, 1));
		assert!(host.start_open);
		host.render_internal();
		let mr = host.start_menu_rect(tb_y);
		assert_eq!(mr.w, 380);
		let left_px = host.framebuffer.get_pixel(mr.x + 6, mr.y + 70);
		let right_px = host.framebuffer.get_pixel(mr.x + 300, mr.y + 70);
		assert!(left_px.r > 240 && left_px.g > 240 && left_px.b > 240);
		assert!(right_px.b > right_px.r, "Luna right column should be light blue, got {right_px:?}");
	}

	#[test]
	fn win7_and_vista_udwm_exact_glass_caption_and_superbar() {
		for ed in [WindowsEdition::Win7, WindowsEdition::WinVista] {
			let mut host = NativeWinWasm::new(ed, 800, 600);
			host.launch_app(WasmAppKind::CmdPrompt);
			host.render_internal();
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
	fn classic_start_button_borders_and_75x75_icon_grid() {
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
		host.launch_app(WasmAppKind::CmdPrompt);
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
	fn win7_smooth_elliptical_title_glow_no_white_square() {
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
	fn tray_chevron_7x4_and_interactive_flyouts() {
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

			// Click Volume tray icon -> opens per-edition Volume Mixer flyout -> click Mute -> toggles muted.
			assert!(host.handle_mouse(tray.volume.x + 4, tray.volume.y + 4, 1));
			assert_eq!(host.active_flyout, TrayFlyout::Volume);
			assert!(host.handle_mouse(tray.volume.x + 4, tray.volume.y + 4, 0));
			host.render_internal();
			let vol_fr = host.tray_flyout_rect(tb_y, tb_h);
			let vol_layout = host
				.volume_flyout
				.compute_layout(vol_fr.w as u32, vol_fr.h as u32);
			let mute_r = vol_layout.master_mute;
			assert!(!host.volume_muted);
			assert!(host.handle_mouse(vol_fr.x + mute_r.x + mute_r.w / 2, vol_fr.y + mute_r.y + mute_r.h / 2, 1));
			assert!(host.volume_muted, "mute toggle failed on {ed:?}");
			assert!(host.handle_mouse(vol_fr.x + mute_r.x + mute_r.w / 2, vol_fr.y + mute_r.y + mute_r.h / 2, 0));

			// Click Network tray icon -> opens per-edition Network / Quick Settings flyout.
			assert!(host.handle_mouse(tray.network.x + 4, tray.network.y + 4, 1));
			assert_eq!(host.active_flyout, TrayFlyout::Network);
			assert!(host.handle_mouse(tray.network.x + 4, tray.network.y + 4, 0));
			host.render_internal();
			let net_fr = host.tray_flyout_rect(tb_y, tb_h);
			let net_layout = network::compute_network_flyout_layout(
				host.network_flyout.era,
				SdfRect::new(net_fr.x, net_fr.y, net_fr.w, net_fr.h),
				host.network_flyout.networks.len(),
			);
			if let Some(wifi_tile) = net_layout
				.tiles
				.iter()
				.find(|t| t.id == network::QuickToggleId::Wifi)
			{
				assert!(host.wifi_connected);
				let tx = wifi_tile.rect.x + wifi_tile.rect.w / 2;
				let ty = wifi_tile.rect.y + wifi_tile.rect.h / 2;
				assert!(host.handle_mouse(tx, ty, 1));
				assert!(!host.wifi_connected, "wifi tile toggle failed on {ed:?}");
				assert!(host.handle_mouse(tx, ty, 0));
			} else if let Some(net_row) = net_layout.network_rows.get(1) {
				let rx = net_row.rect.x + net_row.rect.w / 2;
				let ry = net_row.rect.y + net_row.rect.h / 2;
				assert!(host.handle_mouse(rx, ry, 1));
				assert_eq!(host.selected_network, 1, "network row selection failed on {ed:?}");
				assert!(host.handle_mouse(rx, ry, 0));
			}

			// Click Clock -> opens per-edition Calendar flyout -> Esc closes it.
			assert!(host.handle_mouse(tray.clock.x + 8, tray.clock.y + 6, 1));
			assert_eq!(host.active_flyout, TrayFlyout::Clock);
			host.render_internal();
			assert!(host.handle_key(0x01, true));
			assert_eq!(host.active_flyout, TrayFlyout::None);
		}
	}

	fn type_ascii(host: &mut NativeWinWasm, s: &str) {
		for ch in s.chars() {
			let (code, shift): (u32, bool) = match ch {
				'a' => (0x1E, false), 'b' => (0x30, false), 'c' => (0x2E, false),
				'd' => (0x20, false), 'e' => (0x12, false), 'f' => (0x21, false),
				'g' => (0x22, false), 'h' => (0x23, false), 'i' => (0x17, false),
				'j' => (0x24, false), 'k' => (0x25, false), 'l' => (0x26, false),
				'm' => (0x32, false), 'n' => (0x31, false), 'o' => (0x18, false),
				'p' => (0x19, false), 'q' => (0x10, false), 'r' => (0x13, false),
				's' => (0x1F, false), 't' => (0x14, false), 'u' => (0x16, false),
				'v' => (0x2F, false), 'w' => (0x11, false), 'x' => (0x2D, false),
				'y' => (0x15, false), 'z' => (0x2C, false),
				'0' => (0x0B, false), '1' => (0x02, false), '2' => (0x03, false),
				' ' => (0x39, false), '/' => (0x35, false), '.' => (0x34, false),
				_ => continue,
			};
			if shift {
				host.handle_key(0x2A, true);
			}
			host.handle_key(code, true);
			host.handle_key(code, false);
			if shift {
				host.handle_key(0x2A, false);
			}
		}
	}

	#[test]
	fn cmd_color_dir_scroll_start_and_taskkill() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 800, 600);
		host.launch_app(WasmAppKind::CmdPrompt);
		assert_eq!(host.windows[0].app, WasmAppKind::CmdPrompt);

		// COLOR 0a -> bright green on black.
		type_ascii(&mut host, "color 0a");
		host.handle_key(0x1C, true);
		assert_eq!(host.windows[0].cmd_bg, 0x000000);
		assert_eq!(host.windows[0].cmd_fg, 0x00FF00);

		// COLOR 00 -> rejected (identical bg/fg), colors unchanged.
		type_ascii(&mut host, "color 00");
		host.handle_key(0x1C, true);
		assert_eq!(host.windows[0].cmd_fg, 0x00FF00);

		// Bare COLOR resets to #C0C0C0 on #000000.
		type_ascii(&mut host, "color");
		host.handle_key(0x1C, true);
		assert_eq!(host.windows[0].cmd_bg, 0x000000);
		assert_eq!(host.windows[0].cmd_fg, 0xC0C0C0);

		// DIR multiple times -> many lines, auto-scrolls so bottom output and prompt remain visible.
		for _ in 0..3 {
			type_ascii(&mut host, "dir");
			host.handle_key(0x1C, true);
		}
		assert!(host.windows[0].lines.len() > 25);
		assert!(host.windows[0].cmd_auto_scroll);
		assert!(host.windows[0].lines.iter().any(|l| l.contains("Directory of C:\\Users\\Darcy Reed")));
		host.render_internal();

		// Up arrow recalls "dir", Left/Home/Delete edits cleanly, Ctrl+C cancels line.
		assert!(host.handle_key(0x48, true));
		assert_eq!(host.windows[0].input_buf, "dir");
		assert!(host.handle_key(0x47, true)); // Home
		assert_eq!(host.windows[0].cmd_cursor, 0);
		assert!(host.handle_key(0x53, true)); // Delete 'd'
		assert_eq!(host.windows[0].input_buf, "ir");
		host.handle_key(0x1D, true); // Ctrl down
		host.handle_key(0x2E, true); // Ctrl+C
		host.handle_key(0x1D, false);
		assert!(host.windows[0].input_buf.is_empty());
		assert!(host.windows[0].lines.last().map(|l| l.ends_with("^C")).unwrap_or(false));

		// START notepad spawns a real live Notepad window.
		type_ascii(&mut host, "start notepad");
		host.handle_key(0x1C, true);
		assert!(host.windows.iter().any(|w| w.app == WasmAppKind::Notepad));

		// Refocus CMD and TASKKILL /IM notepad.exe.
		host.active_win_id = Some(host.windows[0].id);
		type_ascii(&mut host, "taskkill /im notepad.exe");
		host.handle_key(0x1C, true);
		assert!(!host.windows.iter().any(|w| w.app == WasmAppKind::Notepad));
		assert!(host.windows[0].lines.iter().any(|l| l.contains("SUCCESS:")));
	}

	#[test]
	fn arrow_keys_shortcuts_and_explorer_double_click() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 960, 640);

		// Notepad arrow keys, Home/End, Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+Z.
		host.launch("notepad.exe");
		type_ascii(&mut host, "abc");
		host.handle_key(0x1C, true); // Enter
		type_ascii(&mut host, "def");
		host.handle_key(0x48, true); // Up -> line 0
		host.handle_key(0x47, true); // Home -> col 0
		type_ascii(&mut host, "x");
		let np = host.windows.iter().find(|w| w.app == WasmAppKind::Notepad).unwrap();
		assert_eq!(np.lines[0], "xabc");
		assert_eq!(np.lines[1], "def");

		// Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+Z.
		host.handle_key(0x1D, true);
		host.handle_key(0x1E, true); // Ctrl+A
		host.handle_key(0x2E, true); // Ctrl+C
		host.handle_key(0x2D, true); // Ctrl+X
		host.handle_key(0x2F, true); // Ctrl+V
		host.handle_key(0x1D, false);
		let np = host.windows.iter().find(|w| w.app == WasmAppKind::Notepad).unwrap();
		assert_eq!(np.lines[0], "xabc");
		assert_eq!(np.lines[1], "def");
		host.handle_key(0x1D, true);
		host.handle_key(0x2C, true); // Ctrl+Z undoes paste
		host.handle_key(0x1D, false);
		let np = host.windows.iter().find(|w| w.app == WasmAppKind::Notepad).unwrap();
		assert_eq!(np.lines, vec![String::new()]);

		// Explorer: single click ONLY selects; double-click opens; Backspace goes Up; Alt+Left goes Back.
		host.launch("explorer.exe");
		host.render_internal();
		let exp = host.windows.last().unwrap().clone();
		let m = host.window_chrome_metrics(exp.bounds, exp.maximized);
		let items = explorer_items_for_window(&exp, WindowsEdition::Win10);
		let c_idx = items
			.iter()
			.position(|it| it.name.eq_ignore_ascii_case("Local Disk (C:)"))
			.expect("Local Disk (C:) entry in This PC");
		let row0 = exp
			.explorer_hit_zones
			.item_rects
			.iter()
			.find(|&&(idx, _)| idx == c_idx)
			.expect("Local Disk (C:) hit rect")
			.1;
		let row0_x = m.client_rect.x + row0.x + 20;
		let row0_y = m.client_rect.y + row0.y + row0.h / 2;
		// First click -> selects row, MUST stay in Computer!
		host.handle_mouse(row0_x, row0_y, 1);
		host.handle_mouse(row0_x, row0_y, 0);
		assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::Computer);
		// Second click within 600ms -> double-click opens Local Disk (C:)!
		host.handle_mouse(row0_x, row0_y, 1);
		host.handle_mouse(row0_x, row0_y, 0);
		assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::DriveC);
		// Backspace goes Up to Computer.
		host.handle_key(0x0E, true);
		assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::Computer);
		// Alt+Left goes Back to DriveC.
		host.handle_key(0x38, true);
		host.handle_key(0x4B, true);
		host.handle_key(0x38, false);
		assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::DriveC);

		// Win+R opens Run dialog, typing "calc" + Enter spawns Calculator, Alt+F4 closes it.
		host.handle_key(0xE05B, true);
		host.handle_key(0x13, true);
		host.handle_key(0xE05B, false);
		assert_eq!(host.windows.last().unwrap().app, WasmAppKind::RunDialog);
		type_ascii(&mut host, "calc");
		host.handle_key(0x1C, true);
		assert_eq!(host.windows.last().unwrap().app, WasmAppKind::Calculator);
		host.handle_key(0x38, true);
		host.handle_key(0x3E, true); // Alt+F4
		host.handle_key(0x38, false);
		assert!(!host.windows.iter().any(|w| w.app == WasmAppKind::Calculator));
	}

	#[test]
	fn right_click_context_menus_everywhere() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);
		let tb_h = taskbar_height_for(WindowsEdition::Win7);
		let tb_y = 640 - tb_h;

		// Right-click empty Desktop -> context menu opens, Esc dismisses.
		host.handle_mouse(920, 40, 2);
		host.handle_mouse(920, 40, 0);
		assert!(host.context_menu.is_some());
		assert!(host.context_menu.as_ref().unwrap().items.iter().any(|i| i.label == "Personalize"));
		host.render_internal();
		host.handle_key(0x01, true);
		assert!(host.context_menu.is_none());

		// Right-click Explorer -> click "New Folder" adds a real folder.
		host.launch("explorer.exe");
		let exp = host.windows.last().unwrap().clone();
		let m = host.window_chrome_metrics(exp.bounds, exp.maximized);
		host.handle_mouse(m.client_rect.x + 120, m.client_rect.y + 80, 2);
		host.handle_mouse(m.client_rect.x + 120, m.client_rect.y + 80, 0);
		let cm = host.context_menu.clone().expect("explorer context menu");
		let nf_idx = cm.items.iter().position(|i| i.label == "New Folder").unwrap();
		let click_y = cm.y + 4 + (nf_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, click_y, 1);
		host.handle_mouse(cm.x + 20, click_y, 0);
		assert!(host.context_menu.is_none());
		assert_eq!(host.windows.last().unwrap().explorer_extra_folders.len(), 1);

		// Right-click Taskbar -> click "Task Manager" launches Task Manager.
		host.handle_mouse(500, tb_y + 12, 2);
		host.handle_mouse(500, tb_y + 12, 0);
		let cm = host.context_menu.clone().expect("taskbar context menu");
		let tm_idx = cm.items.iter().position(|i| i.label == "Task Manager").unwrap();
		let click_y = cm.y + 4 + (tm_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, click_y, 1);
		host.handle_mouse(cm.x + 20, click_y, 0);
		assert!(host.windows.iter().any(|w| w.app == WasmAppKind::TaskManager));
	}

	#[test]
	fn all_programs_categories_accessories_and_games_across_editions() {
		for ed in [
			WindowsEdition::Win98,
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
		] {
			let mut host = NativeWinWasm::new(ed, 960, 640);
			let tb_h = taskbar_height_for(ed);
			let tb_y = 640 - tb_h;

			// Open Start Menu via Win key, click All Programs, open Accessories -> Calculator.
			host.handle_key(0xE05B, true);
			host.handle_key(0xE05B, false);
			assert!(host.start_open);
			let mr = host.start_menu_rect(tb_y);
			let ap = host.start_all_programs_rect(mr);
			host.handle_mouse(ap.x + 20, ap.y + 10, 1);
			host.handle_mouse(ap.x + 20, ap.y + 10, 0);
			assert!(host.start_all_programs);

			// Click Accessories (index 0 in StartCategory::ALL).
			let body_top = if ed == WindowsEdition::WinXp {
				mr.y + host.luna_engine.metrics().start_panel.header_height as i32 + 6
			} else {
				mr.y + 36
			};
			host.handle_mouse(mr.x + 40, body_top + 10, 1);
			host.handle_mouse(mr.x + 40, body_top + 10, 0);
			assert_eq!(host.start_category, Some(StartCategory::Accessories));
			host.render_internal();

			// Click Calculator (index 0 in Accessories submenu).
			let sub_r = host.start_submenu_rect(tb_y, StartCategory::Accessories);
			host.handle_mouse(sub_r.x + 30, sub_r.y + 14, 1);
			host.handle_mouse(sub_r.x + 30, sub_r.y + 14, 0);
			assert!(host.windows.iter().any(|w| w.app == WasmAppKind::Calculator));

			// Open Start Menu -> All Programs -> System Tools -> Task Manager.
			host.handle_key(0xE05B, true);
			host.handle_key(0xE05B, false);
			host.handle_mouse(ap.x + 20, ap.y + 10, 1);
			host.handle_mouse(ap.x + 20, ap.y + 10, 0);
			host.handle_mouse(mr.x + 40, body_top + 28 + 10, 1);
			host.handle_mouse(mr.x + 40, body_top + 28 + 10, 0);
			assert_eq!(host.start_category, Some(StartCategory::SystemTools));
			let tools_r = host.start_submenu_rect(tb_y, StartCategory::SystemTools);
			host.handle_mouse(tools_r.x + 30, tools_r.y + 14, 1);
			host.handle_mouse(tools_r.x + 30, tools_r.y + 14, 0);
			assert!(host.windows.iter().any(|w| w.app == WasmAppKind::TaskManager));
			host.render_internal();
		}
	}

	#[test]
	fn user_identity_darcy_reed_and_win7_aero_fixes() {
		// 1. User identity across Win7 and WinXP.
		let mut win7 = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);
		win7.launch_app(WasmAppKind::CmdPrompt);
		assert_eq!(win7.windows[0].cmd_cwd, "C:\\Users\\Darcy Reed");
		type_ascii(&mut win7, "whoami");
		win7.handle_key(0x1C, true);
		assert!(win7.windows[0].lines.iter().any(|l| l.contains("darcy reed")));
		type_ascii(&mut win7, "set");
		win7.handle_key(0x1C, true);
		assert!(win7.windows[0].lines.iter().any(|l| l == "USERNAME=Darcy Reed"));
		assert!(win7.windows[0].lines.iter().any(|l| l == "USERPROFILE=C:\\Users\\Darcy Reed"));

		let mut winxp = NativeWinWasm::new(WindowsEdition::WinXp, 800, 600);
		winxp.launch_app(WasmAppKind::CmdPrompt);
		assert_eq!(winxp.windows[0].cmd_cwd, "C:\\Documents and Settings\\Darcy Reed");
		assert_eq!(ExplorerLoc::UsersDir.path_label(WindowsEdition::WinXp), "C:\\Documents and Settings");
		assert_eq!(ExplorerLoc::UsersDir.path_label(WindowsEdition::Win7), "C:\\Users");

		// 2. Win7 Start Orb real 54x54 bitmap overflows above the 40px taskbar (tb_y - 7).
		let tb_y = 640 - WIN7_TASKBAR_HEIGHT;
		let mut orb_rgba = vec![0u8; 54 * 54 * 4];
		for px in orb_rgba.chunks_exact_mut(4) {
			px.copy_from_slice(&[0x24, 0xA8, 0xE8, 0xFF]);
		}
		assert!(win7.set_icon_rgba(ICON_ID_START_ORB_NORMAL, 54, 54, orb_rgba));
		win7.render_internal();
		let bg_above = win7.wallpaper.get_pixel(27, tb_y - 3);
		let fb_above = win7.framebuffer.get_pixel(27, tb_y - 3);
		assert_ne!(fb_above, bg_above, "Start Orb should overflow cleanly above the 40px taskbar");
		assert!(win7.handle_mouse(27, tb_y - 3, 1));
		assert!(win7.start_open);
		win7.handle_mouse(27, tb_y - 3, 0);
		win7.close_start_menu();

		// 3. Win7 Explorer hides caption title/icon and extends Aero glass into top 32px nav bar.
		win7.launch("explorer.exe");
		win7.render_internal();
		let exp = win7.windows.last().unwrap().clone();
		let m = Win7FrameMetrics::compute(exp.bounds, exp.maximized);
		assert_eq!(exp.app, WasmAppKind::Explorer);
		let nav_px = win7.framebuffer.get_pixel(m.client_rect.x + 2, m.client_rect.y + 10);
		assert!(
			!(nav_px.r == 255 && nav_px.g == 255 && nav_px.b == 255),
			"Win7 Explorer top nav band should extend Aero glass, got {nav_px:?}"
		);

		// 4. Title glow DTT_GLOWSIZE=12 is tightly bounded to text_w + 24px.
		let mut surf = Surface::new(300, 40, Rgba8::new(0x10, 0x20, 0x30, 0xFF));
		let title = "Calc";
		let tw = measure_text(title);
		draw_win7_elliptical_title_glow(&mut surf, 40, 12, title, true, Rect::new(0, 0, 300, 40));
		assert_eq!(
			surf.get_pixel(40 + tw + DTT_GLOWSIZE + 2, 16),
			Rgba8::new(0x10, 0x20, 0x30, 0xFF),
			"Title glow must not bleed past text_w + 24px"
		);
	}

	#[test]
	fn calculator_scientific_radix_memory_and_ops() {
		let mut calc = CalcState::default();
		calc.scientific = true;
		calc.press('1');
		calc.press('2');
		calc.press_cmd("MS");
		calc.press_cmd("C");
		calc.press('8');
		calc.press_cmd("M+");
		calc.press_cmd("C");
		calc.press_cmd("MR");
		assert_eq!(calc.display, "20");
		calc.press_cmd("MC");
		assert_eq!(calc.memory, 0.0);

		calc.press_cmd("C");
		calc.press('2');
		calc.press('5');
		calc.press('5');
		calc.set_radix(CalcRadix::Hex);
		assert_eq!(calc.display, "FF");
		calc.set_radix(CalcRadix::Oct);
		assert_eq!(calc.display, "377");
		calc.set_radix(CalcRadix::Bin);
		assert_eq!(calc.display, "11111111");
		calc.set_radix(CalcRadix::Hex);
		calc.press_cmd("C");
		calc.press('A');
		calc.press('+');
		calc.press('F');
		calc.press('=');
		assert_eq!(calc.display, "19");

		calc.set_radix(CalcRadix::Dec);
		calc.press_cmd("C");
		calc.press('9');
		calc.press('0');
		calc.press_cmd("sin");
		assert_eq!(calc.display, "1");
		calc.press_cmd("C");
		calc.press('0');
		calc.press_cmd("cos");
		assert_eq!(calc.display, "1");
		calc.press_cmd("C");
		calc.press('1');
		calc.press('0');
		calc.press('0');
		calc.press_cmd("log");
		assert_eq!(calc.display, "2");
		calc.press_cmd("C");
		calc.press('2');
		calc.press_cmd("x^y");
		calc.press('1');
		calc.press('0');
		calc.press('=');
		assert_eq!(calc.display, "1024");
		calc.press_cmd("C");
		calc.press('5');
		calc.press_cmd("n!");
		assert_eq!(calc.display, "120");
		calc.press_cmd("C");
		calc.press('8');
		calc.press('1');
		calc.press_cmd("sqrt");
		assert_eq!(calc.display, "9");
		calc.press_cmd("C");
		calc.press('4');
		calc.press_cmd("1/x");
		assert_eq!(calc.display, "0.25");
	}

	#[test]
	fn paint_all_16_tools_undo_and_menus() {
		let mut p = PaintState::new(64, 64);
		assert_eq!(PaintTool::ALL.len(), 16);
		let red = Rgba8::new(0xFF, 0x00, 0x00, 0xFF);
		p.fg_color = red;

		p.tool = PaintTool::Pencil;
		p.begin_at(5, 5);
		p.move_at(10, 5);
		p.finish_at(10, 5);
		assert_eq!(p.get_px(7, 5), Some(red));
		assert!(p.undo());
		assert_eq!(p.get_px(7, 5), Some(Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)));

		p.tool = PaintTool::Fill;
		p.begin_at(2, 2);
		assert_eq!(p.get_px(30, 30), Some(red));
		p.fg_color = Rgba8::new(0x00, 0x00, 0x00, 0xFF);
		p.tool = PaintTool::PickColor;
		p.begin_at(30, 30);
		assert_eq!(p.fg_color, red);
		p.tool = PaintTool::Eraser;
		p.begin_at(30, 30);
		assert_eq!(p.get_px(30, 30), Some(p.bg_color));
		p.tool = PaintTool::Magnifier;
		p.begin_at(10, 10);
		assert_eq!(p.zoom, 2);

		p.clear_canvas();
		p.fg_color = red;
		for tool in [
			PaintTool::Line,
			PaintTool::Curve,
			PaintTool::Rectangle,
			PaintTool::Ellipse,
			PaintTool::RoundedRectangle,
		] {
			p.tool = tool;
			p.begin_at(8, 8);
			p.finish_at(40, 36);
		}
		p.tool = PaintTool::Select;
		p.begin_at(4, 4);
		p.finish_at(20, 20);
		assert!(p.selection.is_some());
		p.invert_colors();
		p.flip_horizontal();
		p.flip_vertical();
		assert!(p.undo());
	}

	#[test]
	fn wordpad_regedit_taskmgr_display_and_folder_options() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);

		// WordPad formatting toggles (Bold/Italic/Underline) + Ctrl+Z Undo.
		host.launch("wordpad.exe");
		type_ascii(&mut host, "Hello");
		host.handle_key(0x1D, true);
		host.handle_key(0x30, true); // Ctrl+B
		host.handle_key(0x17, true); // Ctrl+I
		host.handle_key(0x16, true); // Ctrl+U
		host.handle_key(0x1D, false);
		let wp_idx = host.windows.iter().position(|w| w.app == WasmAppKind::WordPad).unwrap();
		assert!(host.windows[wp_idx].wordpad.current.bold);
		assert!(host.windows[wp_idx].wordpad.current.italic);
		assert!(host.windows[wp_idx].wordpad.current.underline);
		host.handle_key(0x1D, true);
		host.handle_key(0x2C, true); // Ctrl+Z undoes underline
		host.handle_key(0x1D, false);
		assert!(!host.windows[wp_idx].wordpad.current.underline);

		// Regedit create key/value, modify, rename, find, delete.
		host.launch("regedit.exe");
		let reg_win = host.windows.iter_mut().find(|w| w.app == WasmAppKind::RegEdit).unwrap();
		let reg = reg_win.regedit.as_mut().unwrap();
		reg.create_new_key();
		assert!(reg.selected_key_path().ends_with("New Key #1"));
		reg.create_new_value(false);
		reg.begin_modify_value();
		reg.input_buf = "TestData".to_string();
		reg.commit_input();
		assert!(reg.values_for_selected().iter().any(|(n, _, d)| n == "New Value #1" && d == "TestData"));
		reg.begin_rename();
		reg.input_buf = "RenamedVal".to_string();
		reg.commit_input();
		assert!(reg.values_for_selected().iter().any(|(n, _, _)| n == "RenamedVal"));
		reg.begin_find();
		reg.input_buf = "TestData".to_string();
		reg.commit_input();
		assert!(reg.status_msg.contains("Found in"));
		reg.delete_selected();
		assert!(!reg.values_for_selected().iter().any(|(n, _, _)| n == "RenamedVal"));

		// Task Manager Switch To, End Task/Process, New Task.
		host.launch("notepad.exe");
		let np_id = host.windows.last().unwrap().id;
		host.launch("taskmgr.exe");
		let tm_id = host.windows.last().unwrap().id;
		{
			let np_pos = host.windows.iter().position(|w| w.id == np_id).unwrap();
			let tm = host.windows.iter_mut().find(|w| w.id == tm_id).unwrap();
			tm.taskmgr_tab = TaskMgrTab::Applications;
			tm.selected_row = np_pos;
		}
		host.taskmgr_switch_to_selected(tm_id);
		assert_eq!(host.active_win_id, Some(np_id));
		{
			let np_pos = host.windows.iter().position(|w| w.id == np_id).unwrap();
			let tm = host.windows.iter_mut().find(|w| w.id == tm_id).unwrap();
			tm.selected_row = np_pos;
		}
		host.taskmgr_end_selected(tm_id);
		assert!(!host.windows.iter().any(|w| w.id == np_id));

		// Display Properties changes live wallpaper; Folder Options toggles single-click (default false).
		assert!(!host.explorer_single_click);
		host.apply_wallpaper_preset(WallpaperPreset::NoneSolid);
		assert_eq!(host.wallpaper.get_pixel(10, 10), Rgba8::new(0x00, 0x00, 0x00, 0xFF));
		host.launch("folderoptions");
		let fo = host.windows.last().unwrap().clone();
		let fm = host.window_chrome_metrics(fo.bounds, fo.maximized);
		host.handle_mouse(fm.client_rect.x + 30, fm.client_rect.y + 74, 1);
		host.handle_mouse(fm.client_rect.x + 30, fm.client_rect.y + 74, 0);
		assert!(host.explorer_single_click);

		// Wallpaper RGBA upload + cursor code.
		let mut solid_green = vec![0u8; 4 * 4 * 4];
		for px in solid_green.chunks_exact_mut(4) {
			px.copy_from_slice(&[0x12, 0xA4, 0x34, 0xFF]);
		}
		assert!(host.set_wallpaper_rgba(4, 4, solid_green));
		assert_eq!(host.wallpaper.get_pixel(100, 100), Rgba8::new(0x12, 0xA4, 0x34, 0xFF));
		let _cursor = host.cursor_code();
	}

	#[test]
	fn real_icons_and_avatar_c_abi_box_downsample() {
		let mut host = NativeWinWasm::new(WindowsEdition::WinXp, 1024, 768);
		let ptr = &mut host as *mut NativeWinWasm;

		// Upload a 64x64 solid magenta sprite for ICON_ID_COMPUTER (0) and solid cyan for user avatar (20).
		let mut magenta = vec![0u8; 64 * 64 * 4];
		for px in magenta.chunks_exact_mut(4) {
			px.copy_from_slice(&[0xE0, 0x20, 0xC8, 0xFF]);
		}
		let mut cyan = vec![0u8; 64 * 64 * 4];
		for px in cyan.chunks_exact_mut(4) {
			px.copy_from_slice(&[0x18, 0xD8, 0xE8, 0xFF]);
		}
		unsafe {
			assert_eq!(vibe_native_win_set_icon_rgba(ptr, ICON_ID_COMPUTER, magenta.as_ptr(), 64, 64), 0);
			assert_eq!(vibe_native_win_set_avatar_rgba(ptr, cyan.as_ptr(), 64, 64), 0);
		}
		assert!(host.real_icons.contains_key(&ICON_ID_COMPUTER));
		assert!(host.real_icons.contains_key(&ICON_ID_USER_AVATAR));

		// Desktop boots cleanly without auto-opened windows; desktop icon 0 ("My Computer") is unobstructed.
		host.render_internal();

		// Desktop icon 0 ("My Computer") should sample our real magenta sprite, not fallback yellow.
		let ic0 = host.desktop_icons[0].rect;
		let ix = ic0.x + (ic0.w - 32) / 2 + 16;
		let iy = ic0.y + 4 + 16;
		assert_eq!(host.framebuffer.get_pixel(ix, iy), Rgba8::new(0xE0, 0x20, 0xC8, 0xFF));

		// Open XP Start Menu and verify Darcy Reed's avatar renders the real cyan sprite.
		host.start_open = true;
		host.render_internal();
		let tb_y = host.height as i32 - taskbar_height_for(WindowsEdition::WinXp);
		let mr = host.start_menu_rect(tb_y);
		let sp = host.luna_engine.metrics().start_panel;
		let av = (sp.avatar_size as i32 - 8).max(32);
		let av_cx = mr.x + 8 + av / 2;
		let av_cy = mr.y + (sp.header_height as i32) / 2;
		assert_eq!(host.framebuffer.get_pixel(av_cx, av_cy), Rgba8::new(0x18, 0xD8, 0xE8, 0xFF));
	}

	#[test]
	fn titlebar_double_click_maximize_150ms_anim_and_tear_off_drag() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		host.launch_app(WasmAppKind::CmdPrompt);
		let orig_bounds = host.windows[0].bounds;
		let tx = orig_bounds.x + 120;
		let ty = orig_bounds.y + 12;

		// First click on titlebar -> does not maximize.
		host.handle_mouse(tx, ty, 1);
		host.handle_mouse(tx, ty, 0);
		assert!(!host.windows[0].maximized);

		// Second click within 450ms and 6px -> maximizes with 150ms animation!
		host.tick(120.0);
		host.handle_mouse(tx + 2, ty + 1, 1);
		host.handle_mouse(tx + 2, ty + 1, 0);
		assert!(host.windows[0].maximized);
		assert!(host.windows[0].anim_from.is_some());

		// Mid-animation at 75ms: effective bounds are smoothly between orig_bounds and full work area.
		host.tick(75.0);
		let mid = host.effective_bounds(&host.windows[0]);
		assert!(mid.w > orig_bounds.w && mid.w < 1024);

		// Complete animation past 150ms -> reaches full work area.
		host.tick(90.0);
		assert!(host.windows[0].anim_from.is_none());
		let full = host.effective_bounds(&host.windows[0]);
		assert_eq!(full.x, 0);
		assert_eq!(full.y, 0);
		assert_eq!(full.w, 1024);

		// Tear-off drag on maximized titlebar: press at x=512, move >= 4px -> restores anchored under cursor!
		host.handle_mouse(512, 14, 1);
		assert!(host.windows[0].maximized);
		host.handle_mouse(520, 40, 1);
		assert!(!host.windows[0].maximized);
		assert_eq!(host.windows[0].bounds.w, orig_bounds.w);
		assert_eq!(host.windows[0].bounds.y, 40 - 14);
		assert!(host.dragging.is_some());
		host.handle_mouse(620, 90, 1);
		assert_eq!(host.windows[0].bounds.y, 90 - 14);
		host.handle_mouse(620, 90, 0);
		assert!(host.dragging.is_none());
	}

	#[test]
	fn menubar_hover_switch_tracking_and_keyboard_nav() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		host.launch("notepad.exe");
		let np = host.windows.last().unwrap().clone();
		let m = host.window_chrome_metrics(np.bounds, np.maximized);
		let cr = m.client_rect;

		// Click "File" header (rx ~ 14, ry ~ 10) -> opens menu 0.
		host.handle_mouse(cr.x + 14, cr.y + 10, 1);
		host.handle_mouse(cr.x + 14, cr.y + 10, 0);
		assert_eq!(host.open_menubar.map(|s| s.menu_idx), Some(0));

		// Hover over "Edit" header (rx ~ 50, ry ~ 10) WITHOUT clicking -> instantly switches to menu 1!
		host.handle_mouse(cr.x + 50, cr.y + 10, 0);
		assert_eq!(host.open_menubar.map(|s| s.menu_idx), Some(1));

		// Hover over "Format" header (rx ~ 90, ry ~ 10) -> instantly switches to menu 2!
		host.handle_mouse(cr.x + 90, cr.y + 10, 0);
		assert_eq!(host.open_menubar.map(|s| s.menu_idx), Some(2));

		// Right arrow switches to menu 3 ("View"), Left arrow back to menu 2 ("Format").
		assert!(host.handle_key(0x4D, true));
		assert_eq!(host.open_menubar.map(|s| s.menu_idx), Some(3));
		assert!(host.handle_key(0x4B, true));
		assert_eq!(host.open_menubar.map(|s| s.menu_idx), Some(2));

		// Down arrow moves item highlight, Escape closes menu.
		assert!(host.handle_key(0x50, true));
		assert_eq!(host.open_menubar.and_then(|s| s.selected_item), Some(1));
		assert!(host.handle_key(0x01, true));
		assert!(host.open_menubar.is_none());

		// Clicking an already-open header closes it.
		host.handle_mouse(cr.x + 14, cr.y + 10, 1);
		host.handle_mouse(cr.x + 14, cr.y + 10, 0);
		assert_eq!(host.open_menubar.map(|s| s.menu_idx), Some(0));
		host.handle_mouse(cr.x + 14, cr.y + 10, 1);
		host.handle_mouse(cr.x + 14, cr.y + 10, 0);
		assert!(host.open_menubar.is_none());
	}

	#[test]
	fn win10_taskbar_exact_layout_and_cursor_hit_testing() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		let tb_h = taskbar_height_for(WindowsEdition::Win10);
		assert_eq!(tb_h, 40);
		let tb_y = 768 - tb_h;
		let (start_r, search_r, tv_r, slots_x) = host.win10_taskbar_rects(tb_y, tb_h);
		assert_eq!(start_r, Rect::new(0, tb_y, 48, 40));
		assert_eq!(search_r, Rect::new(48, tb_y + 2, 240, 36));
		assert_eq!(tv_r, Rect::new(288, tb_y, 48, 40));
		assert_eq!(slots_x, 336);

		let tray = host.tray_metrics(tb_y, tb_h);
		assert_eq!(tray.show_desktop, Some(Rect::new(1019, tb_y, 5, 40)));
		assert_eq!(tray.action_center, Some(Rect::new(978, tb_y, 40, 40)));
		assert_eq!(tray.clock, Rect::new(910, tb_y, 68, 40));
		assert_eq!(tray.volume, Rect::new(886, tb_y, 24, 40));
		assert_eq!(tray.network, Rect::new(862, tb_y, 24, 40));
		assert_eq!(tray.chevron, Rect::new(838, tb_y, 24, 40));

		// Render and verify: slot 0 (pinned closed Explorer) has ZERO #76B9ED underline,
		// while slot 1 (running active CMD) has full 48px #76B9ED underline!
		host.launch_app(WasmAppKind::CmdPrompt);
		host.render_internal();
		let accent = Rgba8::new(0x76, 0xB9, 0xED, 0xFF);
		assert_ne!(host.framebuffer.get_pixel(slots_x + 24, tb_y + 39), accent);
		assert_eq!(host.framebuffer.get_pixel(slots_x + 48, tb_y + 39), accent);
		assert_eq!(host.framebuffer.get_pixel(slots_x + 95, tb_y + 39), accent);
		// 1px #404040 divider next to 5px Show Desktop strip.
		assert_eq!(host.framebuffer.get_pixel(1018, tb_y + 20), Rgba8::new(0x40, 0x40, 0x40, 0xFF));

		// Cursor hit-testing: Win10 search box -> ibeam (1), Start button -> arrow (0),
		// window caption Close button -> arrow (0),
		// window left edge -> sizewe (3), top edge -> sizens (4), NW corner -> sizenwse (5),
		// NE corner -> sizenesw (6), CMD client -> ibeam (1).
		host.handle_mouse(100, tb_y + 20, 0);
		assert_eq!(host.cursor_code(), 1);
		host.handle_mouse(20, tb_y + 20, 0);
		assert_eq!(host.cursor_code(), 0);
		let m = host.window_chrome_metrics(host.windows[0].bounds, false);
		host.handle_mouse(m.close_btn.x + m.close_btn.w / 2, m.close_btn.y + m.close_btn.h / 2, 0);
		assert_eq!(host.cursor_code(), 0);
		let b = host.windows[0].bounds;
		host.handle_mouse(b.x + 1, b.y + 1, 0);
		assert_eq!(host.cursor_code(), 5);
		host.handle_mouse(b.x + b.w - 2, b.y + 1, 0);
		assert_eq!(host.cursor_code(), 6);
		host.handle_mouse(b.x + 1, b.y + 80, 0);
		assert_eq!(host.cursor_code(), 3);
		host.handle_mouse(b.x + 80, b.y + 1, 0);
		assert_eq!(host.cursor_code(), 4);
		host.handle_mouse(b.x + 80, b.y + 80, 0);
		assert_eq!(host.cursor_code(), 1);

		// Notepad menu bar MUST return IDC_ARROW (0), while Notepad text body returns IDC_IBEAM (1);
		// any open menu bar dropdown, context menu, Start Menu, or Search Flyout returns IDC_ARROW (0).
		let np_id = host.launch_app(WasmAppKind::Notepad);
		let np = host.windows.iter().find(|w| w.id == np_id).unwrap().clone();
		let np_m = host.window_chrome_metrics(np.bounds, np.maximized);
		host.handle_mouse(np_m.client_rect.x + 16, np_m.client_rect.y + 10, 0);
		assert_eq!(host.cursor_code(), 0, "Notepad menu bar must use IDC_ARROW");
		host.handle_mouse(np_m.client_rect.x + 40, np_m.client_rect.y + 44, 0);
		assert_eq!(host.cursor_code(), 1, "Notepad text body must use IDC_IBEAM");
		host.open_menubar = Some(MenuBarOpenState { win_id: np_id, menu_idx: 0, selected_item: None });
		assert_eq!(host.cursor_code(), 0, "Open menu bar dropdown must force IDC_ARROW");
		host.open_menubar = None;
		host.start_open = true;
		assert_eq!(host.cursor_code(), 0, "Open Start Menu must force IDC_ARROW");
		host.start_open = false;
		host.search_open = true;
		assert_eq!(host.cursor_code(), 0, "Open Search Flyout must force IDC_ARROW");
		host.search_open = false;
	}

	#[test]
	fn real_wallpapers_only_and_no_fake_ida() {
		let labels: Vec<&str> = WallpaperPreset::ALL.iter().map(|p| p.label()).collect();
		assert_eq!(
			labels,
			vec![
				"Default Windows",
				"(None)",
				"Bliss",
				"Windows 7",
				"Windows 8.1",
				"Windows 10",
				"Windows 11",
			]
		);
		for forbidden in ["Bliss Meadow", "Midnight Slate", "Sunset Horizon"] {
			assert!(!labels.contains(&forbidden));
		}

		// Authentic solid desktop colors for (None): #008080 (Win98), #3A6EA5 (Win2000), #000000 (Win10).
		let mut w98 = NativeWinWasm::new(WindowsEdition::Win98, 640, 480);
		w98.apply_wallpaper_preset(WallpaperPreset::NoneSolid);
		assert_eq!(w98.wallpaper.get_pixel(20, 20), Rgba8::new(0x00, 0x80, 0x80, 0xFF));

		let mut w2k = NativeWinWasm::new(WindowsEdition::Win2000, 640, 480);
		w2k.apply_wallpaper_preset(WallpaperPreset::NoneSolid);
		assert_eq!(w2k.wallpaper.get_pixel(20, 20), Rgba8::new(0x3A, 0x6E, 0xA5, 0xFF));

		let mut w10 = NativeWinWasm::new(WindowsEdition::Win10, 640, 480);
		w10.apply_wallpaper_preset(WallpaperPreset::NoneSolid);
		assert_eq!(w10.wallpaper.get_pixel(20, 20), Rgba8::new(0x00, 0x00, 0x00, 0xFF));
		let w10_ptr = &mut w10 as *mut NativeWinWasm;
		assert_eq!(unsafe { vibe_native_win_wallpaper_preset(w10_ptr) }, WallpaperPreset::NoneSolid.id());

		// Start Menu categories include Development Tools, Electron Apps, Games, Internet, Multimedia.
		assert!(StartCategory::ALL.len() >= 7);
		for cat in StartCategory::ALL {
			assert!(!cat.items().is_empty());
			for (label, _, _) in cat.items() {
				assert!(!label.is_empty());
			}
		}
	}

	#[test]
	fn font_atlas_rgba_c_abi_and_aa_blending() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 640, 480);
		let ptr = &mut host as *mut NativeWinWasm;
		let cell_w = 16u32;
		let atlas_w = cell_w * FONT_ATLAS_CHAR_COUNT as u32;
		let atlas_h = 20u32;
		let mut rgba = vec![0u8; (atlas_w * atlas_h * 4) as usize];
		let mut widths = [8u8; FONT_ATLAS_CHAR_COUNT];
		// Paint glyph 'A' (index 65 - 32 = 33) with a 50% anti-aliased alpha coverage pixel at (col=2, row=5).
		let a_idx = (b'A' - FONT_ATLAS_FIRST_CHAR) as usize;
		widths[a_idx] = 9;
		let px_off = ((5 * atlas_w as usize) + (a_idx * cell_w as usize) + 2) * 4;
		rgba[px_off] = 255;
		rgba[px_off + 1] = 255;
		rgba[px_off + 2] = 255;
		rgba[px_off + 3] = 128;

		let rc = unsafe {
			vibe_native_win_set_font_atlas_rgba(ptr, rgba.as_ptr(), atlas_w, atlas_h, widths.as_ptr())
		};
		assert_eq!(rc, 0);
		assert!(host.font_atlas.is_some());

		// Verify draw_text_clipped blends gamma-sharpened AA pixel on a black surface when atlas is active.
		let mut surf = Surface::new(64, 32, Rgba8::new(0, 0, 0, 255));
		{
			let _guard = FontAtlasGuard::push(host.font_atlas.clone(), None);
			assert_eq!(measure_text("A"), 9);
			draw_text_clipped(&mut surf, 10, 10, 60, "A", Rgba8::new(255, 255, 255, 255));
		}
		// y_off = 10 - 2 = 8, row = 5 -> dy = 13, dx = 10 + 2 = 12.
		// DirectWrite ClearType gamma-1.8 contrast-enhanced blend for cov=128 on black -> ~188.
		let blended = surf.get_pixel(12, 13);
		assert!(blended.r > 120 && blended.r < 255, "expected ClearType AA pixel, got {:?}", blended);
	}

	#[test]
	fn tooltip_500ms_initial_delay() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		let tb_h = taskbar_height_for(WindowsEdition::Win7);
		let tb_y = 768 - tb_h;

		// Hover over Start orb at 0ms -> tooltip MUST NOT be visible!
		host.handle_mouse(24, tb_y + 16, 0);
		assert!(host.tooltip_hover_target.is_some());
		assert!(!host.is_tooltip_visible());
		host.render_internal();
		let frame_0ms = host.framebuffer.pixels.clone();

		// At 250ms and 649ms -> still NOT visible (TOOLTIP_INITIAL_DELAY_MS = 650.0).
		host.tick(250.0);
		assert!(!host.is_tooltip_visible());
		host.tick(399.0);
		assert!(!host.is_tooltip_visible());
		host.render_internal();
		assert_eq!(host.framebuffer.pixels, frame_0ms);

		// Crossing 650ms (TTDT_INITIAL) -> marks dirty and renders tooltip!
		let dirty = host.tick(2.0);
		assert!(dirty);
		assert!(host.is_tooltip_visible());
		host.render_internal();
		assert_ne!(host.framebuffer.pixels, frame_0ms);

		// Auto-dismiss after TOOLTIP_AUTOPOP_MS (5000ms).
		host.tick(5001.0);
		assert!(!host.is_tooltip_visible());

		// Moving pointer to empty desktop clears tooltip target immediately.
		host.handle_mouse(500, 100, 0);
		assert!(!host.is_tooltip_visible());
		assert!(host.tooltip_hover_target.is_none());
	}

	#[test]
	fn web_shell_real_bitmaps_hover_explorer_cpl_and_modern_start() {
		// 1. Real bitmaps: Start Flag (24), About Banner (25), and authentic PowerShell blue icon (not black cmd.png).
		let mut win98 = NativeWinWasm::new(WindowsEdition::Win98, 960, 640);
		let mut flag_rgba = vec![0u8; 16 * 16 * 4];
		for px in flag_rgba.chunks_exact_mut(4) {
			px.copy_from_slice(&[0xE0, 0x30, 0x20, 0xFF]);
		}
		assert!(win98.set_icon_rgba(ICON_ID_START_FLAG, 16, 16, flag_rgba));
		win98.render_internal();
		let tb_y98 = 640 - taskbar_height_for(WindowsEdition::Win98);
		let sr98 = win98.start_button_rect(tb_y98, taskbar_height_for(WindowsEdition::Win98));
		assert_eq!(
			win98.framebuffer.get_pixel(sr98.x + 10, sr98.y + 10),
			Rgba8::new(0xE0, 0x30, 0x20, 0xFF)
		);

		let mut win10 = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		let mut banner_rgba = vec![0u8; 200 * 64 * 4];
		for px in banner_rgba.chunks_exact_mut(4) {
			px.copy_from_slice(&[0x12, 0x78, 0xD4, 0xFF]);
		}
		assert!(win10.set_icon_rgba(ICON_ID_ABOUT_BANNER, 200, 64, banner_rgba));
		win10.launch("winver.exe");
		win10.render_internal();
		let wv = win10.windows.last().unwrap().clone();
		let wvm = win10.window_chrome_metrics(wv.bounds, wv.maximized);
		assert_eq!(
			win10.framebuffer.get_pixel(wvm.client_rect.x + wvm.client_rect.w / 2, wvm.client_rect.y + 20),
			Rgba8::new(0x12, 0x78, 0xD4, 0xFF)
		);

		// PowerShell icon uses #012456 blue, never black cmd.png even if ICON_ID_CMD is black.
		let mut black_cmd = vec![0u8; 32 * 32 * 4];
		for px in black_cmd.chunks_exact_mut(4) {
			px.copy_from_slice(&[0x00, 0x00, 0x00, 0xFF]);
		}
		assert!(win10.set_icon_rgba(ICON_ID_CMD, 32, 32, black_cmd));
		let mut ps_surf = Surface::new(32, 32, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		assert!(try_blit_app_icon(&mut ps_surf, &win10.real_icons, WasmAppKind::PowerShell, Rect::new(0, 0, 32, 32)));
		assert_eq!(ps_surf.get_pixel(4, 24), Rgba8::new(0x01, 0x24, 0x56, 0xFF));

		// 2. Desktop icon hover effects: Win7 / Win10 / Win11 show hover pill; Classic/XP do NOT.
		for (ed, expect_pill) in [
			(WindowsEdition::Win7, true),
			(WindowsEdition::Win10, true),
			(WindowsEdition::Win11, true),
			(WindowsEdition::Win98, false),
			(WindowsEdition::WinXp, false),
		] {
			let mut host = NativeWinWasm::new(ed, 1024, 768);
			host.handle_mouse(500, 500, 0);
			host.render_internal();
			let ic0 = host.desktop_icons[0].rect;
			let base_corner = host.framebuffer.get_pixel(ic0.x + 2, ic0.y + 2);
			host.handle_mouse(ic0.x + 12, ic0.y + 12, 0);
			assert_eq!(host.hovered_desktop_icon, Some(0));
			host.render_internal();
			let hover_corner = host.framebuffer.get_pixel(ic0.x + 2, ic0.y + 2);
			if expect_pill {
				assert_ne!(hover_corner, base_corner, "expected hover pill on {ed:?}");
			} else {
				assert_eq!(hover_corner, base_corner, "expected NO hover box on {ed:?}");
			}
		}

		// 3. Real File Explorer title + Navigation Pane sidebar + C:\ tree + .ini opens Notepad + Control Panel applets.
		let mut exp_host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		exp_host.launch("explorer.exe");
		exp_host.render_internal();
		assert_eq!(exp_host.windows.last().unwrap().title, "This PC");
		let exp = exp_host.windows.last().unwrap().clone();
		let em = exp_host.window_chrome_metrics(exp.bounds, exp.maximized);
		// Click "Local Disk (C:)" in the interactive Navigation Pane sidebar.
		let nav_c = exp
			.explorer_hit_zones
			.nav_node_paths
			.iter()
			.find(|(_, path, _)| path.eq_ignore_ascii_case("C:\\") || path.eq_ignore_ascii_case("Local Disk (C:)"))
			.expect("Local Disk (C:) nav rect")
			.2;
		let nav_c_x = em.client_rect.x + nav_c.x + nav_c.w / 2;
		let nav_c_y = em.client_rect.y + nav_c.y + nav_c.h / 2;
		exp_host.handle_mouse(nav_c_x, nav_c_y, 1);
		exp_host.handle_mouse(nav_c_x, nav_c_y, 0);
		assert_eq!(exp_host.windows.last().unwrap().explorer_loc, ExplorerLoc::DriveC);
		assert_eq!(exp_host.windows.last().unwrap().title, "Local Disk (C:)");

		// Navigate into C:\Windows and open win.ini -> Notepad with [fonts].
		let exp_pos = exp_host.windows.len() - 1;
		exp_host.set_explorer_loc(exp_pos, ExplorerLoc::WindowsDir, true);
		assert_eq!(exp_host.windows[exp_pos].title, "Windows");
		exp_host.windows[exp_pos].selected_row = 3; // win.ini
		let exp_id = exp_host.windows[exp_pos].id;
		exp_host.explorer_activate_selected(exp_id);
		assert_eq!(exp_host.windows.last().unwrap().app, WasmAppKind::Notepad);
		assert!(exp_host.windows.last().unwrap().lines.iter().any(|l| l == "[fonts]"));

		// Control Panel applets: Appearance -> DisplayProperties, System -> SystemInfo, Network -> NetworkStatus,
		// Hardware and Sound -> Volume flyout, Folder Options -> FolderOptions.
		exp_host.launch("control.exe");
		let cpl_id = exp_host.windows.last().unwrap().id;
		let cpl_pos = exp_host.windows.iter().position(|w| w.id == cpl_id).unwrap();
		exp_host.windows[cpl_pos].selected_row = 0; // System and Security
		exp_host.explorer_activate_selected(cpl_id);
		assert!(exp_host.windows.iter().any(|w| w.app == WasmAppKind::SystemInfo));

		let cpl_pos = exp_host.windows.iter().position(|w| w.id == cpl_id).unwrap();
		exp_host.windows[cpl_pos].selected_row = 3; // Appearance and Personalization
		exp_host.explorer_activate_selected(cpl_id);
		assert!(exp_host.windows.iter().any(|w| w.app == WasmAppKind::DisplayProperties));

		let cpl_pos = exp_host.windows.iter().position(|w| w.id == cpl_id).unwrap();
		exp_host.windows[cpl_pos].selected_row = 4; // Folder Options
		exp_host.explorer_activate_selected(cpl_id);
		assert!(exp_host.windows.iter().any(|w| w.app == WasmAppKind::FolderOptions));

		let cpl_pos = exp_host.windows.iter().position(|w| w.id == cpl_id).unwrap();
		exp_host.windows[cpl_pos].selected_row = 2; // Hardware and Sound -> Volume flyout
		exp_host.explorer_activate_selected(cpl_id);
		assert_eq!(exp_host.active_flyout, TrayFlyout::Volume);

		let cpl_pos = exp_host.windows.iter().position(|w| w.id == cpl_id).unwrap();
		exp_host.windows[cpl_pos].selected_row = 1; // Network and Internet -> NetworkStatus
		exp_host.explorer_activate_selected(cpl_id);
		assert_eq!(exp_host.windows[cpl_pos].explorer_loc, ExplorerLoc::NetworkStatus);

		// 4. Modern Start Menus & Win 11 Taskbar + live clock date.
		for ed in [WindowsEdition::Win81, WindowsEdition::Win10, WindowsEdition::Win11] {
			let mut host = NativeWinWasm::new(ed, 1024, 768);
			host.set_clock(2027, 3, 15, 14, 45);
			assert_eq!(host.current_date_string(), "3/15/2027");
			assert_eq!(host.current_time_string(), "2:45 PM");
			host.render_internal();
			let closed_fb = host.framebuffer.pixels.clone();
			host.handle_key(0xE05B, true);
			host.handle_key(0xE05B, false);
			assert!(host.start_open);
			host.render_internal();
			assert_ne!(host.framebuffer.pixels, closed_fb, "Start Menu should render visibly on {ed:?}");
		}
	}

	#[test]
	fn flush_shadows_win7_start_swap_and_mono_font() {
		// 1. Flush 4-layer soft menu drop shadow: hugs right & bottom with zero gap,
		// clamped above taskbar_y, and draws NO shadow on Classic (Win 3.1/95/98/ME/NT4).
		let mut surf = Surface::new(120, 100, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		let r = Rect::new(20, 20, 40, 60); // right=60, bottom=80
		draw_soft_menu_shadow(&mut surf, r, false, 81);
		// Layer 1 immediately flush at right edge (x=60, y=25) -> darker than white.
		let edge1 = surf.get_pixel(60, 25);
		let edge2 = surf.get_pixel(61, 25);
		let edge4 = surf.get_pixel(63, 25);
		assert!(edge1.r < edge2.r && edge2.r < edge4.r && edge4.r < 0xFF);
		// Bottom edge layer 1 (y=80 < max_y=81) drawn, layer 2 (y=81 >= max_y) clamped!
		assert!(surf.get_pixel(30, 80).r < 0xFF);
		assert_eq!(surf.get_pixel(30, 81), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		assert_eq!(surf.get_pixel(30, 30), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));

		let mut classic_surf = Surface::new(120, 100, Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		draw_soft_menu_shadow(&mut classic_surf, r, edition_has_no_menu_shadow(WindowsEdition::Win98), 81);
		assert_eq!(classic_surf.get_pixel(60, 25), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
		assert_eq!(classic_surf.get_pixel(30, 80), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));

		// 2. Win 7 Start Menu: 32x32 left icons, hover pills, dynamic 48x48 picture-frame swap,
		// and File Explorer titlebar icon + title text.
		let mut win7 = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		let avatar_rgba: Vec<u8> = [0x10, 0xD0, 0xE0, 0xFF].repeat(48 * 48);
		let comp_rgba: Vec<u8> = [0xE0, 0x60, 0x10, 0xFF].repeat(48 * 48);
		let explorer_rgba: Vec<u8> = [0x20, 0xB0, 0x40, 0xFF].repeat(32 * 32);
		assert!(win7.set_icon_rgba(ICON_ID_USER_AVATAR, 48, 48, avatar_rgba));
		assert!(win7.set_icon_rgba(ICON_ID_COMPUTER, 48, 48, comp_rgba));
		assert!(win7.set_icon_rgba(ICON_ID_EXPLORER, 32, 32, explorer_rgba));

		win7.handle_key(0xE05B, true);
		win7.handle_key(0xE05B, false);
		assert!(win7.start_open);
		let tb_y = 768 - WIN7_TASKBAR_HEIGHT;
		let mr = win7.start_menu_rect(tb_y);
		let rx = mr.x + WIN7_START_RIGHT_X_OFF;
		let av_cx = rx + WIN7_START_RIGHT_W / 2;
		let av_cy = (mr.y - 22).max(4) + 27;

		// Default picture frame shows Darcy Reed avatar (cyan), left MFU item 0 shows 32x32 Explorer icon (green).
		win7.render_internal();
		assert_eq!(win7.framebuffer.get_pixel(av_cx, av_cy), Rgba8::new(0x10, 0xD0, 0xE0, 0xFF));
		assert_eq!(
			win7.framebuffer.get_pixel(mr.x + 15 + 16, mr.y + WIN7_START_MFU_TOP_OFF + 1 + 16),
			Rgba8::new(0x20, 0xB0, 0x40, 0xFF)
		);

		// Hover left-pane item 1 -> sets start_hover_left and marks dirty.
		win7.dirty = false;
		win7.handle_mouse(mr.x + 80, mr.y + WIN7_START_MFU_TOP_OFF + WIN7_START_MFU_ROW_H + 16, 0);
		assert_eq!(win7.start_hover_left, Some(1));
		assert_eq!(win7.start_hover_right, None);
		assert!(win7.dirty);

		// Hover right-pane "Computer" (index 4) -> swaps top-right 48x48 frame to Computer icon (orange)!
		win7.dirty = false;
		win7.handle_mouse(rx + 20, mr.y + WIN7_START_RIGHT_TOP_OFF + 4 * WIN7_START_RIGHT_ROW_H + 10, 0);
		assert_eq!(win7.start_hover_right, Some(4));
		assert!(win7.dirty);
		win7.render_internal();
		assert_eq!(win7.framebuffer.get_pixel(av_cx, av_cy), Rgba8::new(0xE0, 0x60, 0x10, 0xFF));

		// Move pointer off right pane -> restores Darcy Reed avatar (cyan)!
		win7.handle_mouse(mr.x + mr.w + 40, mr.y + 40, 0);
		assert_eq!(win7.start_hover_right, None);
		win7.render_internal();
		assert_eq!(win7.framebuffer.get_pixel(av_cx, av_cy), Rgba8::new(0x10, 0xD0, 0xE0, 0xFF));
		win7.close_start_menu();

		// File Explorer on Win 7 renders its 16x16 titlebar icon cleanly.
		win7.launch("explorer.exe");
		win7.render_internal();
		let exp = win7.windows.last().unwrap().clone();
		let em = Win7FrameMetrics::compute(exp.bounds, exp.maximized);
		let cap_ic_px = win7.framebuffer.get_pixel(exp.bounds.x + 8 + 8, exp.bounds.y + (em.caption_height - 16) / 2 + 8);
		assert_eq!(cap_ic_px, Rgba8::new(0x20, 0xB0, 0x40, 0xFF));

		// 3. Monospace font atlas FFI + fixed 8px columnar advance.
		let cell_w = 16u32;
		let atlas_w = FONT_ATLAS_CHAR_COUNT as u32 * cell_w;
		let atlas_h = 20u32;
		let mut mono_rgba = vec![0u8; (atlas_w * atlas_h * 4) as usize];
		let idx_m = (b'M' - FONT_ATLAS_FIRST_CHAR) as usize;
		let px_off = ((5 * atlas_w as usize) + (idx_m * cell_w as usize) + 2) * 4;
		mono_rgba[px_off..px_off + 4].copy_from_slice(&[255, 255, 255, 200]);
		let rc = unsafe {
			vibe_native_win_set_mono_font_atlas_rgba(
				(&mut win7) as *mut NativeWinWasm,
				mono_rgba.as_ptr(),
				atlas_w,
				atlas_h,
				cell_w,
			)
		};
		assert_eq!(rc, 0);
		assert!(win7.mono_font_atlas.is_some());
		let mut msurf = Surface::new(64, 32, Rgba8::new(0, 0, 0, 255));
		{
			let _guard = FontAtlasGuard::push(None, win7.mono_font_atlas.clone());
			assert_eq!(measure_text_mono("iiii"), 32);
			assert_eq!(measure_text_mono("MMMM"), 32);
			draw_text_mono(&mut msurf, 10, 10, "M", Rgba8::new(255, 255, 255, 255));
		}
		assert!(msurf.get_pixel(12, 13).r >= 200);
	}

	#[test]
	fn powershell_icon_quickedit_help_taskmgr_menus_and_host_launch() {
		// 1. Official PowerShell icon (ICON_ID_POWERSHELL = 26) blits uploaded PNG RGBA.
		let mut win7 = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		let ps_rgba: Vec<u8> = [0x14, 0x58, 0xA8, 0xFF].repeat(32 * 32);
		assert!(win7.set_icon_rgba(ICON_ID_POWERSHELL, 32, 32, ps_rgba));
		let mut ps_surf = Surface::new(32, 32, Rgba8::new(0, 0, 0, 255));
		assert!(try_blit_app_icon(&mut ps_surf, &win7.real_icons, WasmAppKind::PowerShell, Rect::new(0, 0, 32, 32)));
		assert_eq!(ps_surf.get_pixel(16, 16), Rgba8::new(0x14, 0x58, 0xA8, 0xFF));

		// 3. Unboxed Win7 pinned taskbar icons: non-running pinned apps have grouped_count == 0.
		win7.launch_app(WasmAppKind::CmdPrompt);
		let entries = win7.win7_taskbar_entries();
		let exp_entry = entries.iter().find(|e| e.app == WasmAppKind::Explorer).unwrap();
		assert!(exp_entry.win_id.is_none());
		assert_eq!(exp_entry.grouped_count, 0);
		let cmd_entry = entries.iter().find(|e| e.app == WasmAppKind::CmdPrompt).unwrap();
		assert!(cmd_entry.win_id.is_some());
		assert_eq!(cmd_entry.grouped_count, 1);

		// 4. CMD QuickEdit mouse drag selection + Ctrl+C copy + right-click paste.
		let cmd_bounds = win7.effective_bounds(&win7.windows[0]);
		let cmd_cr = win7.window_chrome_metrics(cmd_bounds, false).client_rect;
		win7.handle_mouse(cmd_cr.x + 10, cmd_cr.y + 8, 1);
		win7.handle_mouse(cmd_cr.x + 82, cmd_cr.y + 8, 1);
		win7.handle_mouse(cmd_cr.x + 82, cmd_cr.y + 8, 0);
		assert!(win7.windows[0].cmd_sel.is_some());
		win7.handle_key(0x1D, true); // Ctrl down
		win7.handle_key(0x2E, true); // C down
		win7.handle_key(0x2E, false);
		win7.handle_key(0x1D, false);
		assert!(!win7.clipboard.is_empty());
		assert!(win7.windows[0].cmd_sel.is_none());
		// Right-click with no selection pastes clipboard into prompt.
		win7.handle_mouse(cmd_cr.x + 20, cmd_cr.y + 20, 2);
		win7.handle_mouse(cmd_cr.x + 20, cmd_cr.y + 20, 0);
		assert_eq!(win7.windows[0].input_buf, win7.clipboard);

		// 5 & 6. Win7 Start Menu right-pane contiguous hover + Help and Support opens HelpAndSupport.
		win7.handle_key(0xE05B, true);
		win7.handle_key(0xE05B, false);
		let tb_y = 768 - WIN7_TASKBAR_HEIGHT;
		let mr = win7.start_menu_rect(tb_y);
		let rx = mr.x + WIN7_START_RIGHT_X_OFF;
		// Hover Computer (row 4) even at row offset +30 (previously a 4px gap!).
		win7.handle_mouse(rx + 20, mr.y + WIN7_START_RIGHT_TOP_OFF + 4 * WIN7_START_RIGHT_ROW_H + 30, 0);
		assert_eq!(win7.start_hover_right, Some(4));
		assert_eq!(win7.win7_start_preview_icon, Some(ICON_ID_COMPUTER));
		// Hover Darcy Reed (row 0) reverts preview icon to None (avatar).
		win7.handle_mouse(rx + 20, mr.y + WIN7_START_RIGHT_TOP_OFF + 10, 0);
		assert_eq!(win7.win7_start_preview_icon, None);
		// Click Help and Support (row 7) -> opens HelpAndSupport, never WinVer!
		win7.handle_mouse(rx + 20, mr.y + WIN7_START_RIGHT_TOP_OFF + 7 * WIN7_START_RIGHT_ROW_H + 10, 1);
		win7.handle_mouse(rx + 20, mr.y + WIN7_START_RIGHT_TOP_OFF + 7 * WIN7_START_RIGHT_ROW_H + 10, 0);
		assert_eq!(win7.windows.last().unwrap().app, WasmAppKind::HelpAndSupport);
		win7.render_internal();

		// 7. Distinct Task Manager context menus.
		win7.launch("taskmgr.exe");
		let tm_bounds = win7.effective_bounds(win7.windows.last().unwrap());
		let tm_cr = win7.window_chrome_metrics(tm_bounds, false).client_rect;
		// Right-click a process row on Processes tab -> Process context menu.
		win7.handle_mouse(tm_cr.x + 40, tm_cr.y + 80, 2);
		win7.handle_mouse(tm_cr.x + 40, tm_cr.y + 80, 0);
		let proc_labels: Vec<&str> = win7.context_menu.as_ref().unwrap().items.iter().map(|i| i.label).collect();
		assert!(proc_labels.contains(&"End Process Tree"));
		assert!(proc_labels.contains(&"Set Priority"));
		// Right-click header / empty area -> View context menu.
		win7.handle_mouse(tm_cr.x + 40, tm_cr.y + 56, 2);
		win7.handle_mouse(tm_cr.x + 40, tm_cr.y + 56, 0);
		let view_labels: Vec<&str> = win7.context_menu.as_ref().unwrap().items.iter().map(|i| i.label).collect();
		assert!(view_labels.contains(&"Always On Top"));
		assert!(!view_labels.contains(&"End Process Tree"));

		// 8. Host launch bridge (Run/launch + C ABI vibe_native_win_take_host_launch).
		assert_eq!(win7.launch("code"), 0);
		let mut buf = [0u8; 64];
		let n = unsafe {
			vibe_native_win_take_host_launch((&mut win7) as *mut NativeWinWasm, buf.as_mut_ptr(), buf.len() as u32)
		};
		assert_eq!(std::str::from_utf8(&buf[..n as usize]).unwrap(), "vscode");
		// Drained on read.
		let n2 = unsafe {
			vibe_native_win_take_host_launch((&mut win7) as *mut NativeWinWasm, buf.as_mut_ptr(), buf.len() as u32)
		};
		assert_eq!(n2, 0);
	}

	#[test]
	fn win11_task_manager_fluent_layout_contrast_and_navigation() {
		use vibe_win::ported::taskmgr::editions::{EraButtonId, compute_era_taskmgr_layout};

		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 1280, 800);
		w11.launch("taskmgr.exe");
		let tm_id = w11.windows.last().unwrap().id;
		let tm_bounds = w11.effective_bounds(w11.windows.last().unwrap());
		let cr = w11.window_chrome_metrics(tm_bounds, false).client_rect;

		// No legacy File | Options | View | Help menubar on Win 11 Task Manager.
		assert_eq!(window_menubar_height(WasmAppKind::TaskManager, WindowsEdition::Win11), 0);
		assert!(window_menubar_headers(WasmAppKind::TaskManager, WindowsEdition::Win11).is_empty());

		w11.render_internal();

		// 1. Verify Mica Light left NavigationView backdrop (#F3F3F3) and #FFFFFF content card.
		let nav_px = w11.framebuffer.get_pixel(cr.x + 4, cr.y + 52);
		assert_eq!(nav_px, Rgba8::new(0xF3, 0xF3, 0xF3, 0xFF), "expected #F3F3F3 Mica backdrop");
		let layout = {
			let tm = w11.windows.iter().find(|w| w.id == tm_id).unwrap();
			compute_era_taskmgr_layout(tm.era_taskmgr.as_ref().unwrap(), cr.w, cr.h)
		};
		let nav_rail = layout.nav_rail_rect.expect("Win 11 nav rail");
		assert_eq!(nav_rail.w, 164);
		let card_px = w11.framebuffer.get_pixel(cr.x + layout.content_rect.x + 4, cr.y + layout.content_rect.y + 4);
		assert!(
			card_px.r >= 0xF0 && card_px.g >= 0xF0 && card_px.b >= 0xF0,
			"expected light content card surface, got {card_px:?}"
		);

		// 2. Verify dark readable text, #0067C0 Fluent accent pill, and yellow-amber heatmap cells.
		let mut dark_text_pixels = 0usize;
		let mut accent_blue_pixels = 0usize;
		let mut heatmap_pixels = 0usize;
		for py in cr.y..(cr.y + cr.h) {
			for px in cr.x..(cr.x + cr.w) {
				let c = w11.framebuffer.get_pixel(px, py);
				if c.r <= 0x24 && c.g <= 0x24 && c.b <= 0x24 {
					dark_text_pixels += 1;
				}
				if c == Rgba8::new(0x00, 0x67, 0xC0, 0xFF) {
					accent_blue_pixels += 1;
				}
				if c.r == 0xFF && c.g >= 0xC0 && c.b <= 0xD8 && c.r > c.b + 20 {
					heatmap_pixels += 1;
				}
			}
		}
		assert!(dark_text_pixels > 200, "expected crisp dark text on light Mica, got {dark_text_pixels}");
		assert!(accent_blue_pixels > 20, "expected #0067C0 Fluent accent pill, got {accent_blue_pixels}");
		assert!(heatmap_pixels > 200, "expected yellow-amber heat-map cells on Processes page, got {heatmap_pixels}");

		// 3. Click left NavigationView rail items to switch pages across all 7 Win 11 tabs.
		for tab_hit in &layout.tabs {
			let cx = cr.x + tab_hit.rect.x + tab_hit.rect.w / 2;
			let cy = cr.y + tab_hit.rect.y + tab_hit.rect.h / 2;
			w11.handle_mouse(cx, cy, 1);
			w11.handle_mouse(cx, cy, 0);
			let tm = w11.windows.iter().find(|w| w.id == tm_id).unwrap();
			assert_eq!(tm.era_taskmgr.as_ref().unwrap().active_tab, tab_hit.tab);
			w11.render_internal();
		}
		// Switch back to Processes tab (index 0).
		let proc_hit = layout.tabs[0];
		w11.handle_mouse(cr.x + proc_hit.rect.x + 10, cr.y + proc_hit.rect.y + 10, 1);
		w11.handle_mouse(cr.x + proc_hit.rect.x + 10, cr.y + proc_hit.rect.y + 10, 0);

		// 4. Verify Command Bar Efficiency mode toggle and "+ Run new task" opens RunDialog.
		let proc_layout = {
			let tm = w11.windows.iter().find(|w| w.id == tm_id).unwrap();
			compute_era_taskmgr_layout(tm.era_taskmgr.as_ref().unwrap(), cr.w, cr.h)
		};
		let eff_btn = proc_layout
			.buttons
			.iter()
			.find(|b| b.id == EraButtonId::EfficiencyMode)
			.expect("Efficiency mode button must be visible");
		w11.handle_mouse(cr.x + eff_btn.rect.x + eff_btn.rect.w / 2, cr.y + eff_btn.rect.y + eff_btn.rect.h / 2, 1);
		w11.handle_mouse(cr.x + eff_btn.rect.x + eff_btn.rect.w / 2, cr.y + eff_btn.rect.y + eff_btn.rect.h / 2, 0);
		assert!(!w11.windows.iter().find(|w| w.id == tm_id).unwrap().taskmgr_efficiency.is_empty());

		let run_btn = proc_layout
			.buttons
			.iter()
			.find(|b| b.id == EraButtonId::NewTask)
			.expect("Run new task button must be visible");
		w11.handle_mouse(cr.x + run_btn.rect.x + run_btn.rect.w / 2, cr.y + run_btn.rect.y + run_btn.rect.h / 2, 1);
		w11.handle_mouse(cr.x + run_btn.rect.x + run_btn.rect.w / 2, cr.y + run_btn.rect.y + run_btn.rect.h / 2, 0);
		assert!(w11.windows.iter().any(|w| w.app == WasmAppKind::RunDialog));
	}

	#[test]
	fn all_12_editions_boot_resize_and_resume_pixel_parity() {
		fn luma_stddev(pixels: &[u8]) -> f64 {
			let n = (pixels.len() / 4) as f64;
			if n == 0.0 {
				return 0.0;
			}
			let mut sum = 0.0f64;
			let mut sum_sq = 0.0f64;
			for px in pixels.chunks_exact(4) {
				let y = (0.2126 * px[0] as f64 + 0.7152 * px[1] as f64 + 0.0722 * px[2] as f64) / 255.0;
				sum += y;
				sum_sq += y * y;
			}
			let mean = sum / n;
			(sum_sq / n - mean * mean).max(0.0).sqrt()
		}

		fn region_non_black_ratio(surf: &Surface, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
			let mut total = 0usize;
			let mut non_black = 0usize;
			for y in y0..y1 {
				for x in x0..x1 {
					let c = surf.get_pixel(x as i32, y as i32);
					total += 1;
					if c.a == 0xFF && (c.r > 4 || c.g > 4 || c.b > 4) {
						non_black += 1;
					}
				}
			}
			if total == 0 {
				0.0
			} else {
				non_black as f64 / total as f64
			}
		}

		let editions: [(&str, WindowsEdition, ClassicSubEdition); 12] = [
			("win101", WindowsEdition::Win31, ClassicSubEdition::Win101),
			("win31", WindowsEdition::Win31, ClassicSubEdition::None),
			("win95", WindowsEdition::Win95, ClassicSubEdition::None),
			("win98", WindowsEdition::Win98, ClassicSubEdition::None),
			("winme", WindowsEdition::WinMe, ClassicSubEdition::None),
			("winnt4", WindowsEdition::WinNt4, ClassicSubEdition::None),
			("win2k", WindowsEdition::Win2000, ClassicSubEdition::None),
			("winxp", WindowsEdition::WinXp, ClassicSubEdition::None),
			("win7", WindowsEdition::Win7, ClassicSubEdition::None),
			("win81", WindowsEdition::Win81, ClassicSubEdition::None),
			("win10", WindowsEdition::Win10, ClassicSubEdition::None),
			("win11", WindowsEdition::Win11, ClassicSubEdition::None),
		];

		for (label, ed, sub) in editions {
			let mut host = NativeWinWasm::new_with_sub(ed, sub, 1024, 768);
			assert_eq!(host.width, 1024, "{label}: initial width");
			assert_eq!(host.height, 768, "{label}: initial height");
			assert_eq!(host.framebuffer.width, 1024, "{label}: framebuffer width");
			assert_eq!(host.framebuffer.height, 768, "{label}: framebuffer height");
			assert_eq!(host.framebuffer.pixels.len(), 1024 * 768 * 4, "{label}: framebuffer byte len");

			let boot_stddev = luma_stddev(&host.framebuffer.pixels);
			assert!(
				boot_stddev > 0.02,
				"{label}: boot frame appears blank/flat (luma stddev={boot_stddev:.4})"
			);

			// Every pixel must have opaque alpha and all four quadrants must be painted.
			if let Some((idx, px)) = host
				.framebuffer
				.pixels
				.chunks_exact(4)
				.enumerate()
				.find(|(_, px)| px[3] != 0xFF)
			{
				let x = idx % 1024;
				let y = idx / 1024;
				panic!("{label}: found non-opaque pixel at ({x},{y}) = {px:?}");
			}
			assert!(
				region_non_black_ratio(&host.framebuffer, 512, 384, 1024, 768) > 0.50,
				"{label}: bottom-right quadrant looks blank/clipped at 1024x768"
			);

			let tb_h = taskbar_height_for(ed);
			if tb_h > 0 {
				let tb_y0 = (768 - tb_h) as u32;
				let mut tb_diff = 0usize;
				for x in 0..1024u32 {
					if host.framebuffer.get_pixel(x as i32, (tb_y0 + tb_h as u32 / 2) as i32)
						!= host.wallpaper.get_pixel(x as i32, (tb_y0 + tb_h as u32 / 2) as i32)
					{
						tb_diff += 1;
					}
				}
				assert!(
					tb_diff > 512,
					"{label}: taskbar strip did not render distinctly over wallpaper (diff={tb_diff})"
				);
			} else {
				assert!(
					!host.windows.is_empty(),
					"{label}: expected initial classic shell window"
				);
			}

			let boot_pixels = host.framebuffer.pixels.clone();

			// Deterministic resume at 1024x768.
			host.render_internal();
			assert_eq!(
				host.framebuffer.pixels, boot_pixels,
				"{label}: render_internal() was not 100% deterministic on resume"
			);

			// Resize up to 1280x800 and verify full viewport redraw with zero top-left clipping.
			host.resize(1280, 800);
			host.render_internal();
			assert_eq!(host.width, 1280, "{label}: resized width");
			assert_eq!(host.height, 800, "{label}: resized height");
			assert_eq!(host.framebuffer.width, 1280, "{label}: resized fb width");
			assert_eq!(host.framebuffer.height, 800, "{label}: resized fb height");
			assert_eq!(host.framebuffer.pixels.len(), 1280 * 800 * 4, "{label}: resized fb bytes");
			let resized_stddev = luma_stddev(&host.framebuffer.pixels);
			assert!(
				resized_stddev > 0.02,
				"{label}: 1280x800 frame blank/flat (luma stddev={resized_stddev:.4})"
			);
			let right_strip = region_non_black_ratio(&host.framebuffer, 1024, 0, 1280, 800);
			let bottom_strip = region_non_black_ratio(&host.framebuffer, 0, 768, 1280, 800);
			assert!(
				right_strip > 0.50,
				"{label}: right expanded strip [1024..1280] clipped/blank (non_black={right_strip:.3})"
			);
			assert!(
				bottom_strip > 0.50,
				"{label}: bottom expanded strip [768..800] clipped/blank (non_black={bottom_strip:.3})"
			);
			if tb_h > 0 {
				let tb_mid_y = 800 - tb_h / 2;
				let mut right_tb_diff = 0usize;
				for x in 1024..1280i32 {
					if host.framebuffer.get_pixel(x, tb_mid_y) != host.wallpaper.get_pixel(x, tb_mid_y) {
						right_tb_diff += 1;
					}
				}
				assert!(
					right_tb_diff > 128,
					"{label}: taskbar did not extend across resized right strip (diff={right_tb_diff})"
				);
			}

			// Resize back to 1024x768 and verify exact 100% pixel identity with initial boot frame.
			host.resize(1024, 768);
			host.render_internal();
			assert_eq!(host.width, 1024, "{label}: restored width");
			assert_eq!(host.height, 768, "{label}: restored height");
			assert_eq!(
				host.framebuffer.pixels, boot_pixels,
				"{label}: resize 1024x768 -> 1280x800 -> 1024x768 diverged from initial boot pixels"
			);

			// Second resume render stays 100% pixel-identical.
			host.render_internal();
			assert_eq!(
				host.framebuffer.pixels, boot_pixels,
				"{label}: post-resize resume render diverged"
			);
		}
	}

	#[test]
	fn win10_and_win11_search_opens_real_search_flyout_never_run_dialog() {
		// Windows 10: clicking taskbar search_r opens SearchUI flyout, never RunDialog.
		let mut w10 = NativeWinWasm::new(WindowsEdition::Win10, 1280, 720);
		w10.render_internal();
		let tb_h = taskbar_height_for(WindowsEdition::Win10);
		let tb_y = w10.height as i32 - tb_h;
		let (_, search_r, _, _) = w10.win10_taskbar_rects(tb_y, tb_h);
		assert!(search_r.w > 0, "Win 10 taskbar must have a visible search box");

		let sx = search_r.x + search_r.w / 2;
		let sy = search_r.y + search_r.h / 2;
		w10.handle_mouse(sx, sy, 1);
		w10.handle_mouse(sx, sy, 0);
		assert!(w10.search_open, "Clicking Win 10 taskbar search_r must open search_open");
		assert!(!w10.start_open, "Opening Win 10 Search must keep start_open false");
		assert!(
			!w10.windows.iter().any(|w| w.app == WasmAppKind::RunDialog),
			"Win 10 Search must never open RunDialog"
		);

		// Typing "note" updates search_query and filters Best match to Notepad.
		for sc in [0x31u32, 0x18, 0x14, 0x12] {
			w10.handle_key(sc, true);
			w10.handle_key(sc, false);
		}
		assert_eq!(w10.search_query, "note");
		let matches = w10.search_matches();
		assert!(!matches.is_empty(), "Typing 'note' must produce matches");
		assert_eq!(matches[0].title, "Notepad", "Top match for 'note' must be Notepad");
		w10.render_internal();

		// Pressing Enter launches Notepad and closes search_open.
		w10.handle_key(0x1C, true);
		w10.handle_key(0x1C, false);
		assert!(!w10.search_open, "Pressing Enter in Search must close search_open");
		assert!(
			w10.windows.iter().any(|w| w.app == WasmAppKind::Notepad),
			"Pressing Enter on 'note' must launch Notepad"
		);
		assert!(
			!w10.windows.iter().any(|w| w.app == WasmAppKind::RunDialog),
			"Launching from Search must never create RunDialog"
		);

		// Re-open Search and verify Escape closes search_open cleanly.
		w10.handle_mouse(sx, sy, 1);
		w10.handle_mouse(sx, sy, 0);
		assert!(w10.search_open);
		w10.handle_key(0x01, true);
		w10.handle_key(0x01, false);
		assert!(!w10.search_open, "Pressing Escape must close search_open");

		// Windows 11: clicking centered taskbar Search pill opens SearchHost flyout, never RunDialog or Start.
		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 1280, 720);
		w11.render_internal();
		let (cfg, _) = w11.build_win11_taskbar_config();
		let layout = compute_win11_taskbar_layout(&cfg);
		let pill = layout.search_slot_rect;
		let px = pill.x + pill.w / 2;
		let py = pill.y + pill.h / 2;
		w11.handle_mouse(px, py, 1);
		w11.handle_mouse(px, py, 0);
		assert!(w11.search_open, "Clicking Win 11 Search pill must open search_open");
		assert!(!w11.start_open, "Clicking Win 11 Search pill must not open Start menu");
		assert!(
			!w11.windows.iter().any(|w| w.app == WasmAppKind::RunDialog),
			"Win 11 Search must never open RunDialog"
		);
		for sc in [0x31u32, 0x18, 0x14, 0x12] {
			w11.handle_key(sc, true);
			w11.handle_key(sc, false);
		}
		assert_eq!(w11.search_query, "note");
		w11.render_internal();
		w11.handle_key(0x01, true);
		w11.handle_key(0x01, false);
		assert!(!w11.search_open, "Escape must close Win 11 Search flyout");
	}

	#[test]
	fn cmd_dispatches_live_fastfetch_top_btop_and_bash() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let win_id = host.launch_app(WasmAppKind::CmdPrompt);
		let pos = host.windows.iter().position(|w| w.id == win_id).unwrap();

		host.execute_cmd_line(pos, WasmAppKind::CmdPrompt, "fastfetch".to_string());
		let pos = host.windows.iter().position(|w| w.id == win_id).unwrap();
		let output = host.windows[pos].lines.join("\n");
		assert!(
			output.contains("Windows 11") && output.contains("1024x768"),
			"fastfetch must output Windows edition and live display resolution, got:\n{output}"
		);

		host.windows[pos].lines.clear();
		host.execute_cmd_line(pos, WasmAppKind::CmdPrompt, "top -b -n 1".to_string());
		let pos = host.windows.iter().position(|w| w.id == win_id).unwrap();
		let top_out = host.windows[pos].lines.join("\n");
		assert!(
			top_out.contains("PID") && top_out.contains("cmd.exe"),
			"top must output process table including live cmd.exe, got:\n{top_out}"
		);

		host.windows[pos].lines.clear();
		host.execute_cmd_line(pos, WasmAppKind::CmdPrompt, "btop".to_string());
		let pos = host.windows.iter().position(|w| w.id == win_id).unwrap();
		let btop_out = host.windows[pos].lines.join("\n");
		assert!(
			btop_out.contains("CPU") && btop_out.contains("Mem"),
			"btop must output CPU and Memory dashboard, got:\n{btop_out}"
		);

		host.windows[pos].lines.clear();
		host.execute_cmd_line(pos, WasmAppKind::CmdPrompt, r#"bash -c "echo $((6*7))""#.to_string());
		let pos = host.windows.iter().position(|w| w.id == win_id).unwrap();
		assert!(
			host.windows[pos].lines.iter().any(|l| l.trim() == "42"),
			"bash -c arithmetic must output 42, got: {:?}",
			host.windows[pos].lines
		);
	}

	#[test]
	fn control_panel_renders_multi_column_grid_and_launches_cpl_applets() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win98, 1024, 768);
		let win_id = host.launch_app(WasmAppKind::ControlPanel);
		host.render_internal();
		let pos = host.windows.iter().position(|w| w.id == win_id).unwrap();
		let bounds = host.effective_bounds(&host.windows[pos]);
		let cr = host.window_chrome_metrics(bounds, false).client_rect;
		let vp = CpRect::new(0, 0, cr.w, cr.h);
		let layout = host.windows[pos].control_panel.layout(vp);
		match &layout.body {
			control_panel::ControlPanelBodyLayout::ClassicIcons { cells, .. } => {
				assert!(cells.len() >= 8, "Classic Control Panel must show multiple applets");
				let distinct_x: std::collections::HashSet<i32> =
					cells.iter().map(|c| c.cell_rect.x).collect();
				assert!(
					distinct_x.len() >= 3,
					"Classic Control Panel must render a multi-column grid, got {} columns",
					distinct_x.len()
				);
				let desk = cells
					.iter()
					.find(|c| c.cpl_file.eq_ignore_ascii_case("desk.cpl"))
					.expect("desk.cpl must be present in Win98 Control Panel");
				let cx = cr.x + desk.cell_rect.x + desk.cell_rect.w / 2;
				let cy = cr.y + desk.cell_rect.y + desk.cell_rect.h / 2;
				host.handle_mouse(cx, cy, 1);
				host.handle_mouse(cx, cy, 0);
				host.handle_mouse(cx, cy, 1);
				host.handle_mouse(cx, cy, 0);
				assert!(
					host.windows.iter().any(|w| w.app == WasmAppKind::DisplayProperties),
					"Double-clicking desk.cpl must launch DisplayProperties"
				);
			}
			other => panic!("Expected ClassicIcons layout for Win98, got {:?}", other),
		}
	}

	#[test]
	fn f2_inline_rename_updates_desktop_shortcut_and_escape_cancels() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		assert!(!host.desktop_icons.is_empty());
		let orig_label = host.desktop_icons[0].label.clone();

		// Select first desktop icon and press F2 (scancode 0x3C).
		host.desktop_icons[0].selected = true;
		assert!(host.handle_key(0x3C, true));
		host.handle_key(0x3C, false);
		assert!(host.rename_editor.is_active(), "F2 must activate inline rename editor");
		host.render_internal();

		// Type "MyBox" (replaces initial full selection) and press Enter (0x1C).
		// Scancodes: M=0x32 (Shift), y=0x15, B=0x30 (Shift), o=0x18, x=0x2D.
		host.handle_key(0x2A, true);
		host.handle_key(0x32, true);
		host.handle_key(0x32, false);
		host.handle_key(0x2A, false);
		host.handle_key(0x15, true);
		host.handle_key(0x15, false);
		host.handle_key(0x2A, true);
		host.handle_key(0x30, true);
		host.handle_key(0x30, false);
		host.handle_key(0x2A, false);
		host.handle_key(0x18, true);
		host.handle_key(0x18, false);
		host.handle_key(0x2D, true);
		host.handle_key(0x2D, false);
		host.handle_key(0x1C, true);
		host.handle_key(0x1C, false);

		assert!(!host.rename_editor.is_active(), "Enter must commit and close inline rename");
		assert_eq!(host.desktop_icons[0].label, "MyBox");
		assert_ne!(host.desktop_icons[0].label, orig_label);

		// Press F2 again, type 'z', then press Escape (0x01) -> label stays "MyBox".
		assert!(host.handle_key(0x3C, true));
		host.handle_key(0x3C, false);
		assert!(host.rename_editor.is_active());
		host.handle_key(0x2C, true);
		host.handle_key(0x2C, false);
		host.handle_key(0x01, true);
		host.handle_key(0x01, false);
		assert!(!host.rename_editor.is_active(), "Escape must cancel inline rename");
		assert_eq!(host.desktop_icons[0].label, "MyBox");
	}

	#[test]
	fn calculator_renders_distinct_edition_variants_and_handles_clicks() {
		let mut xp = NativeWinWasm::new(WindowsEdition::WinXp, 800, 600);
		let xp_id = xp.launch_app(WasmAppKind::Calculator);
		xp.render_internal();

		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 800, 600);
		let w11_id = w11.launch_app(WasmAppKind::Calculator);
		w11.render_internal();

		let xp_win = xp.windows.iter().find(|w| w.id == xp_id).unwrap();
		let w11_win = w11.windows.iter().find(|w| w.id == w11_id).unwrap();
		assert_ne!(xp_win.bounds.w, w11_win.bounds.w);

		// Click digit '7' on Win 11 Fluent Calculator via compute_calc_layout.
		let cr = w11.window_chrome_metrics(w11_win.bounds, false).client_rect;
		let layout = compute_calc_layout(
			CalcEdition::Win11Fluent,
			VariantRect::new(0, 0, cr.w, cr.h),
		);
		let btn7 = layout.button_by_id(calc_variants::IDC_7).expect("7 button");
		let cx = cr.x + btn7.rect.x + btn7.rect.w / 2;
		let cy = cr.y + btn7.rect.y + btn7.rect.h / 2;
		w11.handle_mouse(cx, cy, 1);
		w11.handle_mouse(cx, cy, 0);
		let w11_win = w11.windows.iter().find(|w| w.id == w11_id).unwrap();
		assert_eq!(w11_win.calc.display, "7");
	}

	#[test]
	fn classic_start_menu_renders_21px_vertical_banner_with_white_text() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win98, 800, 600);
		host.start_open = true;
		host.render_internal();
		let tb_h = taskbar_height_for(WindowsEdition::Win98);
		let mr = host.start_menu_rect(600 - tb_h);
		let bx0 = mr.x + start_menu_exact::CLASSIC_BEVEL_WIDTH;
		let by0 = mr.y + start_menu_exact::CLASSIC_BEVEL_WIDTH;
		let bh = (mr.h - start_menu_exact::CLASSIC_BEVEL_WIDTH * 2).max(8);
		let mut white_px = 0usize;
		for y in by0..(by0 + bh) {
			for x in bx0..(bx0 + start_menu_exact::SIDEBAR_WIDTH as i32) {
				let p = host.framebuffer.get_pixel(x, y);
				if p.r == 255 && p.g == 255 && p.b == 255 {
					white_px += 1;
				}
			}
		}
		assert!(
			white_px >= 60,
			"Classic Win98 21px Start banner must contain rotated white label text, got {white_px} white px"
		);
	}

	#[test]
	fn ported_apps_ie_help_display_dialogs_wordpad_regedit_and_modern_menus() {
		// 1. Internet Explorer (XP) and Microsoft Edge (Win11): launch, render, multi-tab, CTravelLog.
		let mut xp = NativeWinWasm::new(WindowsEdition::WinXp, 1024, 768);
		let ie_id = xp.launch_app(WasmAppKind::InternetExplorer);
		xp.render_internal();
		{
			let ie_win = xp.windows.iter_mut().find(|w| w.id == ie_id).unwrap();
			assert_eq!(ie_win.title, "Microsoft Internet Explorer");
			let br = ie_win.browser.as_mut().expect("ported IE session");
			br.navigate("https://example.com/one");
			br.navigate("https://example.com/two");
			assert!(br.go_back());
			assert_eq!(br.active_tab().url, "https://example.com/one");
			assert!(br.go_forward());
			assert_eq!(br.active_tab().url, "https://example.com/two");
		}
		xp.render_internal();

		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let edge_id = w11.launch_app(WasmAppKind::InternetExplorer);
		{
			let edge_win = w11.windows.iter_mut().find(|w| w.id == edge_id).unwrap();
			assert_eq!(edge_win.title, "Microsoft Edge");
			let br = edge_win.browser.as_mut().expect("ported Edge session");
			br.new_tab(Some("https://vibeos.dev/"));
			assert_eq!(br.tabs.len(), 2);
		}
		w11.render_internal();

		// 2. Help & Support via F1: opens HelpAndSupport backed by ported::help_support, never WinVer.
		assert!(xp.handle_key(0x3B, true));
		xp.handle_key(0x3B, false);
		let hs_win = xp.windows.last_mut().unwrap();
		assert_eq!(hs_win.app, WasmAppKind::HelpAndSupport);
		assert_ne!(hs_win.app, WasmAppKind::WinVer);
		{
			let hs = hs_win.help_support.as_mut().expect("ported HelpSupportState");
			assert_eq!(help_support::HELP_TOPICS.len(), 15);
			hs.set_search_query("keyboard");
			assert!(hs.run_search() >= 1);
		}
		xp.render_internal();

		// 3. Display Properties (XP 5-tab desk.cpl) & Personalization (Win 11).
		let dp_id = xp.launch_app(WasmAppKind::DisplayProperties);
		{
			let dp_win = xp.windows.iter_mut().find(|w| w.id == dp_id).unwrap();
			let dp = dp_win.display_props.as_mut().expect("ported DisplayPersonalizationState");
			assert!(dp.edition.is_classic_property_sheet());
			dp.set_tab(display_personalization::DisplayTab::Settings);
			assert_eq!(dp.active_tab, display_personalization::DisplayTab::Settings);
		}
		xp.render_internal();

		let p11_id = w11.launch_app(WasmAppKind::DisplayProperties);
		{
			let p11_win = w11.windows.iter().find(|w| w.id == p11_id).unwrap();
			let dp = p11_win.display_props.as_ref().expect("ported Win11 Personalization");
			assert!(dp.edition.is_fluent_settings());
		}
		w11.render_internal();

		// 4. Run Dialog (IDD_RUN with MRU) & About Windows (winver.exe with Darcy Reed & live RAM KB).
		let run_id = xp.launch_app(WasmAppKind::RunDialog);
		{
			let rwin = xp.windows.iter().find(|w| w.id == run_id).unwrap();
			let rd = rwin.run_dlg.as_ref().expect("ported RunDialogState");
			assert!(!rd.mru_list.is_empty());
		}
		xp.render_internal();

		let wv_id = xp.launch_app(WasmAppKind::WinVer);
		{
			let wv_win = xp.windows.iter().find(|w| w.id == wv_id).unwrap();
			let wv = wv_win.winver_dlg.as_ref().expect("ported WinverDialogState");
			assert_eq!(wv.registered_user, "Darcy Reed");
			assert!(wv.physical_memory_line().is_some());
		}
		xp.render_internal();

		// 5. WordPad (Classic MenuBar on XP vs Ribbon on Win 11) & RegEdit (5 menus, no toolbar, modal editor).
		let wp_xp_id = xp.launch_app(WasmAppKind::WordPad);
		{
			let wp_win = xp.windows.iter().find(|w| w.id == wp_xp_id).unwrap();
			let pwp = wp_win.ported_wordpad.as_ref().expect("ported WordPadState XP");
			assert_eq!(pwp.chrome_mode, WordPadChromeMode::ClassicMenuBar);
		}
		xp.render_internal();

		let wp_11_id = w11.launch_app(WasmAppKind::WordPad);
		{
			let wp_win = w11.windows.iter().find(|w| w.id == wp_11_id).unwrap();
			let pwp = wp_win.ported_wordpad.as_ref().expect("ported WordPadState Win11");
			assert_eq!(pwp.chrome_mode, WordPadChromeMode::Ribbon);
		}
		w11.render_internal();

		let reg_id = xp.launch_app(WasmAppKind::RegEdit);
		{
			let reg_win = xp.windows.iter_mut().find(|w| w.id == reg_id).unwrap();
			let preg = reg_win.ported_regedit.as_mut().expect("ported RegEditState");
			assert!(!wordpad_regedit::REGEDIT_HAS_TOOLBAR);
			assert_eq!(REGEDIT_MENUBAR.len(), 5);
			assert_eq!(REGEDIT_LIST_COLUMNS.len(), 3);
			assert!(preg.select_key("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"));
			assert!(preg.select_value("ProductName"));
			assert!(preg.open_value_editor(false));
			assert!(preg.active_modal.is_some());
		}
		xp.render_internal();

		// 6. Modern Context Menus on Win 10 Fluent and Win 11 Acrylic.
		let mut w10 = NativeWinWasm::new(WindowsEdition::Win10, 960, 640);
		w10.handle_mouse(900, 40, 2);
		w10.handle_mouse(900, 40, 0);
		assert!(w10.context_menu.is_some());
		w10.render_internal();

		w11.handle_mouse(960, 40, 2);
		w11.handle_mouse(960, 40, 0);
		assert!(w11.context_menu.is_some());
		let cm11 = w11.context_menu.as_ref().unwrap();
		let built11 = build_modern_context_menu(cm11, MenuEra::Win11Light, 1024, 768, (960, 40));
		assert_eq!(built11.visible_quick_actions().len(), 5);
		w11.render_internal();
	}

	#[test]
	fn linear_aa_text_bridge_sdf_corners_era_apps_and_popup_rects() {
		// 1. Linear AA gamma_sharpen_alpha and ported::text_render host bridge.
		assert_eq!(gamma_sharpen_alpha(0), 0);
		assert_eq!(gamma_sharpen_alpha(128), 128);
		assert_eq!(gamma_sharpen_alpha(200), 200);
		assert_eq!(gamma_sharpen_alpha(255), 255);
		assert!(!ported_text_render::has_host_text_renderer());
		{
			let mut host = NativeWinWasm::new(WindowsEdition::Win11, 800, 600);
			let cell_w = 10u32;
			let atlas_w = FONT_ATLAS_CHAR_COUNT as u32 * cell_w;
			let atlas_h = 16u32;
			let mut rgba = vec![0u8; (atlas_w * atlas_h * 4) as usize];
			let idx_a = (b'A' - FONT_ATLAS_FIRST_CHAR) as usize;
			let off = ((5 * atlas_w as usize) + (idx_a * cell_w as usize) + 3) * 4;
			rgba[off..off + 4].copy_from_slice(&[255, 255, 255, 160]);
			let widths = [8u8; FONT_ATLAS_CHAR_COUNT];
			assert!(host.set_font_atlas_rgba(atlas_w, atlas_h, &rgba, &widths));
			let _fg = FontAtlasGuard::push(host.font_atlas.clone(), None);
			let _tg = ported_text_render::install_host_text_renderer(
				ported_host_draw_text,
				ported_host_measure_text,
			);
			assert!(ported_text_render::has_host_text_renderer());
			assert_eq!(
				ported_text_render::measure_text_px("AA", PortedTextStyle::regular(11.0)),
				16
			);
			let mut buf = vec![0u8; 64 * 32 * 4];
			ported_text_render::draw_text_rgba32(
				&mut buf,
				64,
				10,
				10,
				"A",
				[255, 255, 255, 255],
				PortedTextStyle::regular(11.0),
				64,
			);
			// y_off = 10 - 2 = 8, row = 5 -> dy = 13, dx = 10 + 3 = 13.
			let p_idx = (13 * 64 + 13) * 4;
			assert_eq!(buf[p_idx + 3], 160);
		}
		assert!(!ported_text_render::has_host_text_renderer());

		// 2. SDF rounded window corners: Win 11 (8px), Win 7 (6px), Win XP (6px top only).
		assert_eq!(window_corner_radii(WindowsEdition::Win11, false), SdfCornerRadii::uniform(8.0));
		assert_eq!(window_corner_radii(WindowsEdition::Win7, false), SdfCornerRadii::uniform(6.0));
		assert_eq!(window_corner_radii(WindowsEdition::WinXp, false), SdfCornerRadii::top_only(6.0));
		assert_eq!(window_corner_radii(WindowsEdition::Win11, true), SdfCornerRadii::ZERO);

		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 800, 600);
		w11.launch_app(WasmAppKind::CmdPrompt);
		w11.apply_wallpaper_preset(WallpaperPreset::NoneSolid);
		w11.render_internal();
		let wb = w11.effective_bounds(&w11.windows[0]);
		// Top-left corner (wb.x, wb.y) is outside the 8px SDF corner arc and preserves wallpaper backdrop.
		assert_eq!(w11.framebuffer.get_pixel(wb.x, wb.y), w11.wallpaper.get_pixel(wb.x, wb.y));

		// 3. All 7 Task Manager eras launch, render, and respond to clicks/keys.
		for (ed, expected_era) in [
			(WindowsEdition::Win31, TaskMgrEra::Win31),
			(WindowsEdition::Win98, TaskMgrEra::Win9xMe),
			(WindowsEdition::WinNt4, TaskMgrEra::WinNt4_2k),
			(WindowsEdition::WinXp, TaskMgrEra::WinXpLuna),
			(WindowsEdition::Win7, TaskMgrEra::WinVista7Aero),
			(WindowsEdition::Win10, TaskMgrEra::Win81_10Fluent),
			(WindowsEdition::Win11, TaskMgrEra::Win11WinUi3),
		] {
			let mut h = NativeWinWasm::new(ed, 960, 640);
			let id = h.launch_app(WasmAppKind::TaskManager);
			let tm = h.windows.iter().find(|w| w.id == id).unwrap();
			assert_eq!(tm.era_taskmgr.as_ref().unwrap().era, expected_era);
			h.render_internal();
			// Arrow down navigates rows cleanly.
			assert!(h.handle_key(0x50, true));
			h.handle_key(0x50, false);
		}

		// 4. Per-era Paint and Notepad render across Win 3.1 through Win 11.
		for ed in [
			WindowsEdition::Win31,
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let mut h = NativeWinWasm::new(ed, 960, 640);
			h.launch_app(WasmAppKind::Paint);
			h.launch_app(WasmAppKind::Notepad);
			h.render_internal();
		}
		assert_eq!(
			format_notepad_status_bar(NotepadEdition::Win31, 1, 1, 0, 100, "Windows (CRLF)", "UTF-8"),
			""
		);
		assert!(
			format_notepad_status_bar(NotepadEdition::Win11Mica, 2, 5, 42, 100, "Windows (CRLF)", "UTF-8")
				.contains("42 characters")
		);

		// 5. Start Menu animation state advances in tick() and status_json includes popupRects.
		let mut w11_anim = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		w11_anim.build_status_json();
		let v0: serde_json::Value = serde_json::from_str(&w11_anim.status_json).unwrap();
		assert_eq!(v0["popupRects"].as_array().unwrap().len(), 0);

		w11_anim.set_start_open(true);
		assert!(w11_anim.start_anim.is_animating());
		w11_anim.tick(64.0);
		let mid = w11_anim.start_anim.current_frame();
		assert!(mid.visible && mid.alpha > 0.0 && mid.alpha < 1.0);
		w11_anim.render_internal();

		w11_anim.build_status_json();
		let v1: serde_json::Value = serde_json::from_str(&w11_anim.status_json).unwrap();
		let rects = v1["popupRects"].as_array().unwrap();
		assert_eq!(rects.len(), 1);
		assert!(rects[0]["width"].as_i64().unwrap() > 300);
		assert!(rects[0]["height"].as_i64().unwrap() > 300);

		w11_anim.tick(300.0);
		assert!(!w11_anim.start_anim.is_animating());
		assert_eq!(w11_anim.start_anim.current_frame().alpha, 1.0);

		// Context menu also appears in popupRects.
		w11_anim.close_start_menu();
		w11_anim.tick(300.0);
		w11_anim.handle_mouse(960, 40, 2);
		w11_anim.handle_mouse(960, 40, 0);
		w11_anim.build_status_json();
		let v2: serde_json::Value = serde_json::from_str(&w11_anim.status_json).unwrap();
		assert_eq!(v2["popupRects"].as_array().unwrap().len(), 1);
	}

	#[test]
	fn font_atlas_variants_icon_spacing_and_backdrop_blur() {
		// 1. Multi-variant font atlases via C ABI (0=Regular, 1=Bold, 2=Small, 3=Large).
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 800, 600);
		let ptr = &mut host as *mut NativeWinWasm;
		let a_idx = (b'A' - FONT_ATLAS_FIRST_CHAR) as usize;

		let make_atlas = |cell_w: u32, cell_h: u32, adv: u8, col_px: usize, row_px: usize, cov: u8| {
			let atlas_w = cell_w * FONT_ATLAS_CHAR_COUNT as u32;
			let mut rgba = vec![0u8; (atlas_w * cell_h * 4) as usize];
			let mut widths = [adv; FONT_ATLAS_CHAR_COUNT];
			widths[a_idx] = adv;
			let off = ((row_px * atlas_w as usize) + (a_idx * cell_w as usize) + col_px) * 4;
			rgba[off..off + 4].copy_from_slice(&[255, 255, 255, cov]);
			(atlas_w, cell_h, rgba, widths)
		};

		let (rw, rh, r_rgba, r_widths) = make_atlas(16, 20, 8, 13, 5, 180);
		let (bw, bh, b_rgba, b_widths) = make_atlas(16, 20, 9, 4, 5, 220);
		let (sw, sh, s_rgba, s_widths) = make_atlas(14, 14, 6, 12, 4, 150);
		let (lw, lh, l_rgba, l_widths) = make_atlas(24, 24, 15, 22, 8, 240);

		unsafe {
			assert_eq!(
				vibe_native_win_set_font_atlas_variant_rgba(ptr, 0, r_rgba.as_ptr(), rw, rh, r_widths.as_ptr()),
				0
			);
			assert_eq!(
				vibe_native_win_set_font_atlas_variant_rgba(ptr, 1, b_rgba.as_ptr(), bw, bh, b_widths.as_ptr()),
				0
			);
			assert_eq!(
				vibe_native_win_set_font_atlas_variant_rgba(ptr, 2, s_rgba.as_ptr(), sw, sh, s_widths.as_ptr()),
				0
			);
			assert_eq!(
				vibe_native_win_set_font_atlas_variant_rgba(ptr, 3, l_rgba.as_ptr(), lw, lh, l_widths.as_ptr()),
				0
			);
			assert_eq!(
				vibe_native_win_set_font_atlas_variant_rgba(ptr, 4, r_rgba.as_ptr(), rw, rh, r_widths.as_ptr()),
				-1
			);
		}
		assert!(host.font_atlas.is_some());
		assert!(host.font_atlas_bold.is_some());
		assert!(host.font_atlas_small.is_some());
		assert!(host.font_atlas_large.is_some());

		{
			let _fg = FontAtlasGuard::push_all(
				host.font_atlas.clone(),
				host.font_atlas_bold.clone(),
				host.font_atlas_small.clone(),
				host.font_atlas_large.clone(),
				None,
			);
			let _tg = ported_text_render::install_host_text_renderer(
				ported_host_draw_text,
				ported_host_measure_text,
			);

			// Verify draw_text_bold uses bold atlas in a single pass with NO x+1 double-smear.
			let mut bold_surf = Surface::new(64, 32, Rgba8::new(0, 0, 0, 255));
			draw_text_bold(&mut bold_surf, 10, 10, "A", Rgba8::new(255, 255, 255, 255));
			// Bold pixel at col=4, row=5 -> dx=14, dy=10-2+5=13; dx=15 must stay 0 (no smear).
			assert!(bold_surf.get_pixel(14, 13).r >= 220);
			assert_eq!(bold_surf.get_pixel(15, 13).r, 0);

			// Verify ported_host_measure_text routes Regular/Bold/Small/Large to the right atlas.
			assert_eq!(ported_text_render::measure_text_px("AA", PortedTextStyle::regular(12.0)), 16);
			assert_eq!(ported_text_render::measure_text_px("AA", PortedTextStyle::bold(12.0)), 18);
			assert_eq!(ported_text_render::measure_text_px("AA", PortedTextStyle::regular(10.0)), 12);
			assert_eq!(ported_text_render::measure_text_px("AA", PortedTextStyle::regular(18.0)), 30);

			// Verify draw_text_clipped renders unclipped pixels for cell_w = 14, 16, and 24.
			for (atlas_opt, col_px, row_px, expected_cov, cell_h) in [
				(&host.font_atlas_small, 12i32, 4i32, 150u8, 14usize),
				(&host.font_atlas, 13i32, 5i32, 180u8, 20usize),
				(&host.font_atlas_large, 22i32, 8i32, 240u8, 24usize),
			] {
				let mut s = Surface::new(64, 48, Rgba8::new(0, 0, 0, 255));
				draw_text_with_atlas_clipped(
					&mut s,
					10,
					12,
					60,
					"A",
					Rgba8::new(255, 255, 255, 255),
					atlas_opt.as_ref().unwrap(),
				);
				let dy = atlas_y_offset(12, cell_h) + row_px;
				assert!(s.get_pixel(10 + col_px, dy).r >= expected_cov);
			}
		}

		// 2. Authentic desktop & taskbar icon spacing (SPI_ICON*SPACING).
		for modern in [
			WindowsEdition::Win7,
			WindowsEdition::Win81,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let icons = build_desktop_icons(modern, ClassicSubEdition::None, 800);
			assert_eq!(icons[0].rect.x, 8);
			assert_eq!(icons[0].rect.y, 8);
			assert_eq!(icons[0].rect.w, 74);
			assert_eq!(icons[0].rect.h, 84);
			assert_eq!(icons[1].rect.y - icons[0].rect.y, 86);
		}
		for classic in [WindowsEdition::Win98, WindowsEdition::Win2000, WindowsEdition::WinXp] {
			let icons = build_desktop_icons(classic, ClassicSubEdition::None, 800);
			let expected_x = if classic == WindowsEdition::WinXp { 8 } else { 14 };
			assert_eq!(icons[0].rect.x, expected_x);
			assert_eq!(icons[0].rect.y, 8);
			assert_eq!(icons[0].rect.w, 73);
			assert_eq!(icons[0].rect.h, 73);
			assert_eq!(icons[1].rect.y - icons[0].rect.y, 75);
		}
		assert_eq!(taskbar_pinned_pitch_px(WindowsEdition::Win11), 44);
		assert_eq!(taskbar_pinned_pitch_px(WindowsEdition::Win10), 48);
		assert_eq!(taskbar_pinned_pitch_px(WindowsEdition::Win7), 56);
		assert_eq!(taskbar_pinned_pitch_px(WindowsEdition::WinXp), 24);
		assert_eq!(taskbar_pinned_pitch_px(WindowsEdition::Win2000), 24);

		// 3. Fast 2-pass backdrop blur (blur_rect_2pass) smooths inside rect and preserves outside.
		let mut surf = Surface::new(64, 64, Rgba8::new(0, 0, 0, 255));
		surf.fill_rect(Rect::new(32, 0, 32, 64), Rgba8::new(255, 255, 255, 255));
		blur_rect_2pass(&mut surf, Rect::new(16, 16, 32, 32), 4);
		// Edge at x=31 inside blurred rect should be smoothly blended (neither 0 nor 255).
		let mid = surf.get_pixel(31, 32);
		assert!(mid.r > 40 && mid.r < 220, "expected blurred edge pixel, got {mid:?}");
		// Pixels outside the blurred rect stay untouched.
		assert_eq!(surf.get_pixel(31, 4).r, 0);
		assert_eq!(surf.get_pixel(32, 4).r, 255);

		// Verify Win 7, Win 10, and Win 11 Start Menus render cleanly with backdrop blur.
		for ed in [WindowsEdition::Win7, WindowsEdition::Win10, WindowsEdition::Win11] {
			let mut h = NativeWinWasm::new(ed, 800, 600);
			h.set_start_open(true);
			h.tick(300.0);
			h.render_internal();
		}
	}

	#[test]
	fn win31_progman_mdi_groups_and_authentic_titlebar() {
		for sub in [ClassicSubEdition::None, ClassicSubEdition::Win30] {
			let mut host = NativeWinWasm::new_with_sub(WindowsEdition::Win31, sub, 800, 600);
			assert!(
				host.desktop_icons.is_empty(),
				"Win 3.1/3.0 must not scatter loose desktop_icons"
			);
			assert_eq!(host.windows.len(), 1);
			assert_eq!(host.windows[0].app, WasmAppKind::ProgramManager);
			assert_eq!(host.windows[0].progman_active_group, 0);

			let bounds = host.windows[0].bounds;
			assert_eq!(
				(bounds.x, bounds.y, bounds.w, bounds.h),
				(68, 48, 512, 336),
				"Win 3.1 Program Manager must open at PROGMAN.INI default (68, 48, 512, 336)"
			);
			let m = host.window_chrome_metrics(bounds, false);
			assert_eq!(m.close_btn, Rect::new(bounds.x + 5, bounds.y + 5, 19, 19));
			assert_eq!(m.max_btn, Rect::new(bounds.x + bounds.w - 5 - 19, bounds.y + 5, 19, 19));
			assert_eq!(m.min_btn, Rect::new(m.max_btn.x - 20, bounds.y + 5, 19, 19));

			// Authentic 1px black outer border + 3px #C0C0C0 sizing frame + solid #000080 navy active titlebar.
			assert_eq!(
				host.framebuffer.get_pixel(bounds.x, bounds.y),
				Rgba8::new(0x00, 0x00, 0x00, 0xFF)
			);
			assert_eq!(
				host.framebuffer.get_pixel(bounds.x + 2, bounds.y + 2),
				Rgba8::new(0xC0, 0xC0, 0xC0, 0xFF)
			);
			assert_eq!(
				host.framebuffer.get_pixel(bounds.x + 28, bounds.y + 7),
				Rgba8::new(0x00, 0x00, 0x80, 0xFF)
			);

			// Click 3rd minimized group icon ("StartUp", index 3) along the bottom of Program Manager.
			let cr = m.client_rect;
			let startup_x = cr.x + 16 + 2 * 96 + 24;
			let startup_y = cr.y + cr.h - 40;
			host.handle_mouse(startup_x, startup_y, 1);
			host.handle_mouse(startup_x, startup_y, 0);
			assert_eq!(host.windows[0].progman_active_group, 3);

			// Double-click "IDA Free" (4th item in StartUp, col=3, row=0) -> queues real host app.
			let inner_x = cr.x + 12 + 5;
			let inner_y = cr.y + 28 + 25;
			let ida_x = inner_x + 8 + 3 * 76 + 38;
			let ida_y = inner_y + 8 + 20;
			host.handle_mouse(ida_x, ida_y, 1);
			host.handle_mouse(ida_x, ida_y, 0);
			assert!(host.take_host_launch().is_none());
			host.handle_mouse(ida_x, ida_y, 1);
			host.handle_mouse(ida_x, ida_y, 0);
			assert_eq!(host.take_host_launch().as_deref(), Some("vapp-idafree"));
		}
	}

	#[test]
	fn six_era_file_explorer_renders_and_hit_tests() {
		assert_eq!(explorer_era_for(WindowsEdition::Win31), ExplorerEra::Win31FileManager);
		assert_eq!(explorer_era_for(WindowsEdition::Win95), ExplorerEra::Classic9x2k);
		assert_eq!(explorer_era_for(WindowsEdition::Win2000), ExplorerEra::Classic9x2k);
		assert_eq!(explorer_era_for(WindowsEdition::WinXp), ExplorerEra::WinXpLuna);
		assert_eq!(explorer_era_for(WindowsEdition::WinVista), ExplorerEra::Win7Aero);
		assert_eq!(explorer_era_for(WindowsEdition::Win7), ExplorerEra::Win7Aero);
		assert_eq!(explorer_era_for(WindowsEdition::Win81), ExplorerEra::Win81_10Ribbon);
		assert_eq!(explorer_era_for(WindowsEdition::Win10), ExplorerEra::Win81_10Ribbon);
		assert_eq!(explorer_era_for(WindowsEdition::Win11), ExplorerEra::Win11WinUi3);

		for ed in [
			WindowsEdition::Win31,
			WindowsEdition::Win98,
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let mut host = NativeWinWasm::new(ed, 900, 640);
			host.launch("explorer.exe");
			host.render_internal();
			let exp = host.windows.last().unwrap().clone();
			let m = host.window_chrome_metrics(exp.bounds, exp.maximized);
			assert!(!exp.explorer_hit_zones.address_bar.is_empty(), "{ed:?} address bar");
			assert!(!exp.explorer_hit_zones.item_rects.is_empty(), "{ed:?} item rects");
			assert!(!exp.explorer_hit_zones.nav_rects.is_empty(), "{ed:?} nav rects");

			// Double-click Local Disk (C:) -> navigates to DriveC.
			let items = explorer_items_for_window(&exp, ed);
			let c_idx = items
				.iter()
				.position(|it| it.name.eq_ignore_ascii_case("Local Disk (C:)"))
				.expect("Local Disk (C:) item");
			let r0 = exp
				.explorer_hit_zones
				.item_rects
				.iter()
				.find(|&&(idx, _)| idx == c_idx)
				.expect("Local Disk (C:) rect")
				.1;
			let ix = m.client_rect.x + r0.x + 20;
			let iy = m.client_rect.y + r0.y + r0.h / 2;
			host.handle_mouse(ix, iy, 1);
			host.handle_mouse(ix, iy, 0);
			host.handle_mouse(ix, iy, 1);
			host.handle_mouse(ix, iy, 0);
			assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::DriveC, "{ed:?}");

			// Click Back if present -> returns to Computer, then Forward -> returns to DriveC.
			if let Some(back_r) = host.windows.last().unwrap().explorer_hit_zones.back_btn {
				let bx = m.client_rect.x + back_r.x + back_r.w / 2;
				let by = m.client_rect.y + back_r.y + back_r.h / 2;
				host.handle_mouse(bx, by, 1);
				host.handle_mouse(bx, by, 0);
				assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::Computer, "{ed:?} back");
				if let Some(fwd_r) = host.windows.last().unwrap().explorer_hit_zones.forward_btn {
					let fx = m.client_rect.x + fwd_r.x + fwd_r.w / 2;
					let fy = m.client_rect.y + fwd_r.y + fwd_r.h / 2;
					host.handle_mouse(fx, fy, 1);
					host.handle_mouse(fx, fy, 0);
					assert_eq!(host.windows.last().unwrap().explorer_loc, ExplorerLoc::DriveC, "{ed:?} forward");
				}
			}
		}
	}

	#[test]
	fn dev_cpp_notepadpp_and_ida_free_queue_real_host_apps() {
		let dev_items = StartCategory::DevelopmentTools.items();
		for (name, expected_id) in [
			("IDA Free", "vapp-idafree"),
			("Notepad++", "vapp-notepadpp"),
			("Dev-C++", "vapp-dev-cpp"),
		] {
			let found = dev_items
				.iter()
				.find(|(lbl, _, _)| *lbl == name)
				.expect("item in DevelopmentTools");
			assert_eq!(found.2, Some(expected_id));

			let mut host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
			for w in &mut host.windows {
				w.minimized = true;
			}
			host.active_win_id = None;
			let win_count_before = host.windows.len();
			let icon = host
				.desktop_icons
				.iter()
				.find(|ic| ic.label == name)
				.cloned()
				.expect("desktop icon");
			assert_eq!(icon.host_app_id, Some(expected_id));
			let cx = icon.rect.x + icon.rect.w / 2;
			let cy = icon.rect.y + icon.rect.h / 2;
			host.handle_mouse(cx, cy, 1);
			host.handle_mouse(cx, cy, 0);
			host.handle_mouse(cx, cy, 1);
			host.handle_mouse(cx, cy, 0);
			assert_eq!(host.take_host_launch().as_deref(), Some(expected_id));
			assert_eq!(
				host.windows.len(),
				win_count_before,
				"launching {name} must queue host app, not open fake Notepad/SystemInfo"
			);
		}
	}

	#[test]
	fn start_menu_services_launches_services_msc_recomp() {
		let sys_items = StartCategory::SystemTools.items();
		let svc_idx = sys_items
			.iter()
			.position(|(lbl, _, cmd)| *lbl == "Services" && *cmd == Some("services.msc"))
			.expect("Services item in StartCategory::SystemTools");

		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		let tb_y = host.height as i32 - taskbar_height_for(host.edition);
		host.start_open = true;
		host.start_all_programs = true;
		host.start_category = Some(StartCategory::SystemTools);

		let sub_r = host.start_submenu_rect(tb_y, StartCategory::SystemTools);
		let click_x = sub_r.x + 30;
		let click_y = sub_r.y + 6 + (svc_idx as i32) * 24 + 10;
		host.handle_mouse(click_x, click_y, 1);
		host.handle_mouse(click_x, click_y, 0);

		let svc_win = host
			.windows
			.iter()
			.find(|w| w.exe.eq_ignore_ascii_case("services.msc"))
			.expect("clicking Services in System Tools should open services.msc");
		assert!(svc_win.pure_recomp_window);
		assert!(svc_win.recomp_app.is_some());
		assert!(
			host.search_catalog()
				.iter()
				.any(|e| e.title == "Services" && e.subtitle == "services.msc"),
			"Services must be present in Start search catalog"
		);
	}

	#[test]
	fn msstyles_9slice_c_abi_uploads_and_blits_taskbar_start_and_buttons() {
		let mut host = NativeWinWasm::new(WindowsEdition::WinXp, 800, 600);
		let ptr: *mut NativeWinWasm = &mut host;

		// Build a 16x16 9-slice bitmap: magenta corners, bright green center.
		let mut strip = vec![0u8; 16 * 16 * 4];
		for y in 0..16usize {
			for x in 0..16usize {
				let is_corner = (x < 4 || x >= 12) && (y < 4 || y >= 12);
				let col = if is_corner {
					[0xEE, 0x22, 0xCC, 0xFF]
				} else {
					[0x10, 0xD8, 0x44, 0xFF]
				};
				let off = (y * 16 + x) * 4;
				strip[off..off + 4].copy_from_slice(&col);
			}
		}

		// Invalid arguments must return -1.
		unsafe {
			assert_eq!(
				vibe_native_win_set_msstyles_part_rgba(
					std::ptr::null_mut(),
					MSSTYLES_PART_TASKBAR_BG,
					strip.as_ptr(),
					16,
					16,
					4,
					4,
					4,
					4,
				),
				-1
			);
			assert_eq!(
				vibe_native_win_set_msstyles_part_rgba(
					ptr,
					MSSTYLES_PART_TASKBAR_BG,
					strip.as_ptr(),
					16,
					16,
					10,
					10,
					4,
					4,
				),
				-1
			);
			assert_eq!(
				vibe_native_win_set_msstyles_part_rgba(
					ptr,
					MSSTYLES_PART_TASKBAR_BG,
					strip.as_ptr(),
					16,
					16,
					4,
					4,
					4,
					4,
				),
				0
			);
		}

		host.render_internal();
		let tb_h = taskbar_height_for(WindowsEdition::WinXp);
		let tb_y = 600 - tb_h;
		// Center of taskbar strip must reflect the uploaded 9-slice center color.
		assert_eq!(
			host.framebuffer.get_pixel(400, tb_y + tb_h / 2),
			Rgba8::new(0x10, 0xD8, 0x44, 0xFF)
		);

		// Upload a distinct cyan Start button 9-slice strip and verify it blits.
		let mut start_strip = vec![0u8; 12 * 12 * 4];
		for px in start_strip.chunks_exact_mut(4) {
			px.copy_from_slice(&[0x12, 0xCC, 0xEE, 0xFF]);
		}
		unsafe {
			assert_eq!(
				vibe_native_win_set_msstyles_part_rgba(
					ptr,
					MSSTYLES_PART_START_BUTTON_NORMAL,
					start_strip.as_ptr(),
					12,
					12,
					3,
					3,
					3,
					3,
				),
				0
			);
		}
		host.render_internal();
		let start_r = host.start_button_rect(tb_y, tb_h);
		assert_eq!(
			host.framebuffer.get_pixel(start_r.x + 2, start_r.y + 2),
			Rgba8::new(0x12, 0xCC, 0xEE, 0xFF)
		);
	}

	#[test]
	fn comdlg32_open_save_and_font_dialogs_for_notepad_wordpad_and_paint() {
		let mut host = NativeWinWasm::new(WindowsEdition::WinXp, 1024, 768);

		// 1. Notepad File -> Save As... opens NEWFILEOPENORD modal dialog, renders via render_rgba32,
		//    and saves a file on Enter.
		let np_id = host.launch_app(WasmAppKind::Notepad);
		if let Some(w) = host.windows.iter_mut().find(|w| w.id == np_id) {
			w.lines = vec!["hello comdlg32".to_string()];
		}
		host.execute_context_action(ContextAction::NotepadSaveAs, Some(np_id));
		assert!(host.active_file_dialog.is_some());
		let dlg_bounds = host.active_file_dialog.as_ref().unwrap().bounds;
		assert_eq!(
			host.active_file_dialog.as_ref().unwrap().dialog.tree.dialog_res_id,
			comdlg32_fs::NEWFILEOPENORD
		);
		host.render_internal();
		let cr = NativeWinWasm::modal_dialog_client_rect(dlg_bounds);
		// Verify dialog pixels rendered into the framebuffer client area.
		let mut non_zero = 0usize;
		for y in (cr.y..cr.y + cr.h).step_by(8) {
			for x in (cr.x..cr.x + cr.w).step_by(8) {
				let px = host.framebuffer.get_pixel(x, y);
				if px.a == 0xFF && (px.r != 0 || px.g != 0 || px.b != 0) {
					non_zero += 1;
				}
			}
		}
		assert!(non_zero > 50, "ExplorerFileDialog must render visible pixels");

		// Type "demo.txt" and press Enter to accept Save As.
		for sc in [0x20u32, 0x12, 0x32, 0x18, 0x34, 0x14, 0x2D, 0x14] {
			host.handle_key(sc, true);
			host.handle_key(sc, false);
		}
		host.handle_key(0x1C, true);
		host.handle_key(0x1C, false);
		assert!(host.active_file_dialog.is_none());
		let np_win = host.windows.iter().find(|w| w.id == np_id).unwrap();
		assert!(np_win.title.to_ascii_lowercase().contains("demo.txt"));
		assert!(host.virtual_files.contains_key("demo.txt"));

		// 2. Notepad File -> Open... opens modal dialog and Escape cancels cleanly.
		host.execute_context_action(ContextAction::NotepadOpen, Some(np_id));
		assert!(host.active_file_dialog.is_some());
		host.handle_key(0x01, true);
		host.handle_key(0x01, false);
		assert!(host.active_file_dialog.is_none());

		// 3. WordPad Format -> Font... opens ChooseFontDialog and Enter accepts.
		let wp_id = host.launch_app(WasmAppKind::WordPad);
		host.execute_context_action(ContextAction::NotepadFont, Some(wp_id));
		assert!(host.active_font_dialog.is_some());
		host.render_internal();
		host.handle_key(0x1C, true);
		host.handle_key(0x1C, false);
		assert!(host.active_font_dialog.is_none());

		// 4. Paint File -> Open... and File -> Save As... open modal ExplorerFileDialog.
		let paint_id = host.launch_app(WasmAppKind::Paint);
		host.execute_context_action(ContextAction::PaintOpen, Some(paint_id));
		assert!(host.active_file_dialog.is_some());
		host.handle_key(0x01, true);
		host.handle_key(0x01, false);
		host.execute_context_action(ContextAction::PaintSaveAs, Some(paint_id));
		assert!(host.active_file_dialog.is_some());
		host.handle_key(0x01, true);
		host.handle_key(0x01, false);
		assert!(host.active_file_dialog.is_none());
	}

	#[test]
	fn recomp_applets_launch_and_render_rgba32() {
		let mut host = NativeWinWasm::new(WindowsEdition::WinXp, 1024, 768);
		let commands = [
			("winmine.exe", "Minesweeper"),
			("freecell.exe", "FreeCell"),
			("sol.exe", "Solitaire"),
			("spider.exe", "Spider Solitaire"),
			("mshearts.exe", "The Microsoft Hearts Network"),
			("charmap.exe", "Character Map"),
			("sndvol32.exe", "Volume Control"),
			("osk.exe", "On-Screen Keyboard"),
			("mplay32.exe", "Media Player"),
		];
		for (cmd, expected_title) in commands {
			let pid = host.launch(cmd);
			assert!(pid >= 0, "launch({cmd}) must succeed");
			let win = host.windows.last().expect("applet window created");
			assert_eq!(win.title, expected_title);
			assert!(win.recomp_applet.is_some());
		}
		host.render_internal();
		assert!(host.frame_count > 1);
	}

	#[test]
	fn explorer_frame_cache_avoids_realloc_on_mousemove_and_sorts_columns() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		host.launch("explorer.exe");
		host.render_internal();

		let exp = host.windows.last().unwrap();
		let key_before = exp.cached_frame_key;
		let bounds = exp.bounds;
		let m = host.window_chrome_metrics(bounds, exp.maximized);
		let cr = m.client_rect;
		assert!(key_before != 0);
		assert!(!exp.cached_frame_rgba.is_empty());

		// Move pointer across blank area inside Explorer -> same discrete hovered_zone_idx -> zero realloc.
		host.handle_mouse(cr.x + cr.w / 2, cr.y + cr.h - 48, 0);
		host.dirty = true;
		host.render_internal();
		let key_after_first = host.windows.last().unwrap().cached_frame_key;
		let ptr_after_first = host.windows.last().unwrap().cached_frame_rgba.as_ptr();
		host.handle_mouse(cr.x + cr.w / 2 + 4, cr.y + cr.h - 46, 0);
		host.dirty = true;
		host.render_internal();
		let exp_after_move = host.windows.last().unwrap();
		assert_eq!(exp_after_move.cached_frame_key, key_after_first);
		assert_eq!(exp_after_move.cached_frame_rgba.as_ptr(), ptr_after_first);

		// Navigate to DriveC and click column headers to toggle sort column and direction.
		let pos = host.windows.len() - 1;
		host.set_explorer_loc(pos, ExplorerLoc::DriveC, true);
		host.render_internal();
		let col_rects = host.windows[pos].explorer_hit_zones.column_header_rects.clone();
		assert!(!col_rects.is_empty(), "Explorer must expose clickable column_header_rects");

		// Click Name column (col 0) -> flips sort_asc from true to false.
		let (col0, r0) = col_rects[0];
		assert_eq!(col0, 0);
		let cx = cr.x + r0.x + r0.w / 2;
		let cy = cr.y + r0.y + r0.h / 2;
		host.handle_mouse(cx, cy, 1);
		host.handle_mouse(cx, cy, 0);
		assert_eq!(host.windows[pos].explorer_sort_col, ExplorerSortColumn::Name);
		assert!(!host.windows[pos].explorer_sort_asc);

		// Click second column header -> switches sort_col and resets sort_asc to true.
		if let Some(&(col1, r1)) = col_rects.get(1) {
			let c1x = cr.x + r1.x + r1.w / 2;
			let c1y = cr.y + r1.y + r1.h / 2;
			host.handle_mouse(c1x, c1y, 1);
			host.handle_mouse(c1x, c1y, 0);
			assert_eq!(
				host.windows[pos].explorer_sort_col,
				ExplorerSortColumn::from_col_index(col1)
			);
			assert!(host.windows[pos].explorer_sort_asc);
		}
	}

	#[test]
	fn start_menu_profile_menu_opens_across_editions() {
		for ed in [
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let mut host = NativeWinWasm::new(ed, 1024, 768);
			let tb_h = taskbar_height_for(ed);
			let tb_y = 768 - tb_h;
			host.set_start_open(true);
			host.render_internal();
			assert!(!host.profile_menu.open);
			assert_eq!(host.profile_menu.user_name, "Darcy Reed");

			let anchor = host.start_profile_anchor_rect(tb_y, tb_h);
			let ax = anchor.x + anchor.w / 2;
			let ay = anchor.y + anchor.h / 2;
			host.handle_mouse(ax, ay, 1);
			host.handle_mouse(ax, ay, 0);
			assert!(host.profile_menu.open, "clicking Start avatar must open Profile Menu on {ed:?}");
			host.render_internal();

			// Esc closes Profile Menu first without crashing.
			host.handle_key(0x01, true);
			assert!(!host.profile_menu.open, "Esc must close Profile Menu on {ed:?}");
		}
	}

	#[test]
	fn context_menu_never_clips_offscreen_or_covers_taskbar() {
		for ed in [WindowsEdition::WinXp, WindowsEdition::Win7, WindowsEdition::Win10, WindowsEdition::Win11] {
			let mut host = NativeWinWasm::new(ed, 800, 600);
			let tb_h = taskbar_height_for(ed);
			let tb_y = 600 - tb_h;
			// Right-click at bottom-right corner on top of the taskbar.
			host.handle_mouse(795, 595, 2);
			host.handle_mouse(795, 595, 0);
			let cm = host.context_menu.as_ref().expect("context menu opened");
			let r = cm.rect();
			assert!(r.x >= 0 && r.x + r.w <= 800, "horizontal clamp failed on {ed:?}: {r:?}");
			assert!(r.y >= 0 && r.y + r.h <= tb_y, "context menu overlapped taskbar on {ed:?}: {r:?} vs tb_y={tb_y}");
		}
	}

	#[test]
	fn win10_and_win11_omit_task_manager_desktop_shortcut() {
		for ed in [WindowsEdition::Win81, WindowsEdition::Win10, WindowsEdition::Win11] {
			let icons = build_desktop_icons(ed, ClassicSubEdition::None, 800);
			assert!(
				icons.iter().all(|ic| ic.app != WasmAppKind::TaskManager && ic.label != "Task Manager"),
				"{ed:?} must not place a Task Manager shortcut on the desktop"
			);
		}
	}

	#[test]
	fn phase2a_clean_boot_recomp_apps_target_menus_explorer_and_desktop_cache() {
		// 1. Win 95..Win 11 boot to a clean desktop (no auto-opened CmdPrompt).
		for ed in [
			WindowsEdition::Win95,
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
			WindowsEdition::Win81,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let host = NativeWinWasm::new(ed, 800, 600);
			assert!(host.windows.is_empty(), "{ed:?} must boot to clean desktop");
			assert!(!host.cached_desktop_rgba.is_empty(), "{ed:?} desktop cache populated");
		}

		// 2. Desktop layer cache hits on mousemove with zero reallocation.
		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 800, 600);
		let cache_key = w11.cached_desktop_key;
		let cache_ptr = w11.cached_desktop_rgba.as_ptr();
		w11.handle_mouse(450, 320, 0);
		w11.dirty = true;
		w11.render_internal();
		assert_eq!(w11.cached_desktop_key, cache_key);
		assert_eq!(w11.cached_desktop_rgba.as_ptr(), cache_ptr);

		// 3. Target-aware context menu: right-clicking non-interactive Calculator client suppresses popup.
		let calc_id = w11.launch_app(WasmAppKind::Calculator);
		w11.render_internal();
		let calc_win = w11.windows.iter().find(|w| w.id == calc_id).unwrap();
		assert!(calc_win.recomp_app.is_some());
		let calc_cr = w11.window_chrome_metrics(calc_win.bounds, false).client_rect;
		w11.handle_mouse(calc_cr.x + 20, calc_cr.y + 20, 2);
		w11.handle_mouse(calc_cr.x + 20, calc_cr.y + 20, 0);
		assert!(w11.context_menu.is_none(), "non-interactive Calculator client must not spawn context menu");

		// 4. SystemInfo boots real RecompAppInstance (DxDiag) and renders visible pixels.
		let sys_id = w11.launch_app(WasmAppKind::SystemInfo);
		w11.render_internal();
		let sys_win = w11.windows.iter().find(|w| w.id == sys_id).unwrap();
		assert!(sys_win.recomp_app.is_some());
		assert!(!sys_win.cached_frame_rgba.is_empty());

		// 5. Explorer C:\Program Files lists real folders via ExplorerNavState.
		let exp_id = w11.launch_app(WasmAppKind::Explorer);
		let pos = w11.windows.iter().position(|w| w.id == exp_id).unwrap();
		w11.set_explorer_loc(pos, ExplorerLoc::ProgramFilesDir, true);
		let pf_items = explorer_items_for_window(&w11.windows[pos], WindowsEdition::Win11);
		assert!(pf_items.len() >= 3, "C:\\Program Files must list real folders");
		assert!(w11.windows[pos].explorer_nav.can_go_back());
		assert!(w11.windows[pos].explorer_nav.go_back());
		assert!(w11.windows[pos].explorer_nav.can_go_forward());

		// 6. Classic Win 95/98/2K desktop icons have 14px left margin.
		for ed in [WindowsEdition::Win95, WindowsEdition::Win98, WindowsEdition::Win2000] {
			let icons = build_desktop_icons(ed, ClassicSubEdition::None, 800);
			assert_eq!(icons[0].rect.x, 14, "{ed:?} left desktop icon margin should be 14px");
		}
	}

	#[test]
	fn desktop_icons_wrap_strictly_above_taskbar_and_reflow_preserves_state() {
		for ed in [WindowsEdition::WinXp, WindowsEdition::Win7, WindowsEdition::Win10, WindowsEdition::Win11] {
			let height = 360u32;
			let mut host = NativeWinWasm::new(ed, 800, height);
			let tb_h = taskbar_height_for(ed);
			let max_bottom = height as i32 - tb_h;
			assert!(!host.desktop_icons.is_empty());
			let mut cols = std::collections::HashSet::new();
			for ic in &host.desktop_icons {
				assert!(
					ic.rect.y + ic.rect.h <= max_bottom,
					"{ed:?} icon '{}' bottom {} exceeds taskbar top {}",
					ic.label,
					ic.rect.y + ic.rect.h,
					max_bottom
				);
				cols.insert(ic.rect.x);
			}
			assert!(cols.len() >= 2, "{ed:?} icons should wrap into multiple columns at height={height}");

			// Resize must reflow icons without losing custom labels or selection.
			host.desktop_icons[0].label = "Custom Box".to_string();
			host.desktop_icons[0].selected = true;
			host.resize(1024, 720);
			assert_eq!(host.desktop_icons[0].label, "Custom Box");
			assert!(host.desktop_icons[0].selected);
			for ic in &host.desktop_icons {
				assert!(ic.rect.y + ic.rect.h <= 720 - tb_h);
			}
		}

		// Greedy 2-line word wrap with ellipsis on line 2.
		let (l1, l2) = wrap_icon_label("Very Long Windows Desktop Shortcut Label Name", 70);
		assert!(!l1.is_empty());
		let l2_str = l2.expect("long label must wrap to 2 lines");
		assert!(l2_str.ends_with("..."), "overflowing line 2 must end with ellipsis, got {l2_str:?}");
		assert!(measure_text(&l1) <= 70);
		assert!(measure_text(&l2_str) <= 70);
	}

	#[test]
	fn opening_app_clears_desktop_icon_selection() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		assert!(!host.desktop_icons.is_empty());
		host.desktop_icons[0].selected = true;
		assert!(host.desktop_icons.iter().any(|ic| ic.selected));

		let _win_id = host.launch_app(WasmAppKind::Notepad);
		assert!(
			host.desktop_icons.iter().all(|ic| !ic.selected),
			"opening an app window must clear desktop icon selection"
		);
	}

	#[test]
	fn caption_close_fires_strictly_on_mouseup_inside_button() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let win_id = host.launch_app(WasmAppKind::Notepad);
		assert_eq!(host.windows.len(), 1);
		let bounds = host.effective_bounds(&host.windows[0]);
		let metrics = host.window_chrome_metrics(bounds, host.windows[0].maximized);
		let cx = metrics.close_btn.x + metrics.close_btn.w / 2;
		let cy = metrics.close_btn.y + metrics.close_btn.h / 2;

		// 1. Mousedown on Close X captures button but does NOT close the window.
		host.handle_mouse(cx, cy, 1);
		assert_eq!(host.windows.len(), 1, "mousedown on Close X must not close window");
		assert_eq!(host.captured_caption_btn, Some((win_id, CaptionBtnKind::Close)));

		// 2. Dragging off Close X before mouseup cancels the close.
		host.handle_mouse(cx - 120, cy + 60, 1);
		host.handle_mouse(cx - 120, cy + 60, 0);
		assert_eq!(host.windows.len(), 1, "mouseup outside Close X must keep window open");
		assert_eq!(host.captured_caption_btn, None);

		// 3. Mousedown on Close X followed by mouseup inside Close X closes the window.
		host.handle_mouse(cx, cy, 1);
		assert_eq!(host.windows.len(), 1);
		host.handle_mouse(cx, cy, 0);
		assert_eq!(host.windows.len(), 0, "mouseup inside Close X must close window");
	}

	#[test]
	fn calc_settings_sizes_and_c_abi_exports() {
		let mut w11 = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let cid11 = w11.launch_app(WasmAppKind::Calculator);
		let c11 = w11.windows.iter().find(|w| w.id == cid11).unwrap();
		assert_eq!((c11.bounds.w, c11.bounds.h), (320, 500));

		let sid11 = w11.launch_app(WasmAppKind::DisplayProperties);
		let s11 = w11.windows.iter().find(|w| w.id == sid11).unwrap();
		assert_eq!((s11.bounds.w, s11.bounds.h), (760, 520));

		let mut w7 = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		let cid7 = w7.launch_app(WasmAppKind::Calculator);
		let c7 = w7.windows.iter().find(|w| w.id == cid7).unwrap();
		assert_eq!((c7.bounds.w, c7.bounds.h), (260, 322));

		let ptr = (&mut w11) as *mut NativeWinWasm;
		unsafe {
			assert_eq!(vibe_native_win_volume(ptr), 72);
			assert_eq!(vibe_native_win_muted(ptr), 0);
			assert_eq!(vibe_native_win_clear_wallpaper(ptr), 0);
			assert!(vibe_native_win_cursor_name_len(ptr) >= 4);
			let _ = vibe_native_win_wheel(ptr, 1);
		}
	}

	#[test]
	fn wallpaper_fills_entire_framebuffer_height_across_resizes() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let mut wp = vec![0u8; 64 * 40 * 4];
		for chunk in wp.chunks_exact_mut(4) {
			chunk.copy_from_slice(&[0x24, 0x6C, 0xC8, 0xFF]);
		}
		assert!(host.set_wallpaper_rgba(64, 40, wp));
		for &(rw, rh) in &[(1024u32, 768u32), (1280, 720), (800, 900)] {
			host.resize(rw, rh);
			host.render_internal();
			assert_eq!(host.wallpaper.width, rw);
			assert_eq!(host.wallpaper.height, rh);
			assert_eq!(host.framebuffer.height, rh);
			let bottom_px = host.wallpaper.get_pixel((rw / 2) as i32, (rh - 1) as i32);
			assert_eq!(bottom_px, Rgba8::new(0x24, 0x6C, 0xC8, 0xFF));
		}
	}

	#[test]
	fn font_atlas_scrubs_neighbor_glyph_bleed_for_antigravity() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 640, 480);
		let cell_w = 16u32;
		let atlas_w = cell_w * FONT_ATLAS_CHAR_COUNT as u32;
		let atlas_h = 20u32;
		let mut rgba = vec![0u8; (atlas_w * atlas_h * 4) as usize];
		let mut widths = [7u8; FONT_ATLAS_CHAR_COUNT];
		let i_idx = (b'i' - FONT_ATLAS_FIRST_CHAR) as usize;
		widths[i_idx] = 3;
		// Real stem of 'i' at col=1, row=6.
		let stem_off = ((6 * atlas_w as usize) + (i_idx * cell_w as usize) + 1) * 4;
		rgba[stem_off..stem_off + 4].copy_from_slice(&[255, 255, 255, 255]);
		// Simulated negative-left-bearing bleed from 'j' into col=15 of cell 'i'.
		let bleed_off = ((14 * atlas_w as usize) + (i_idx * cell_w as usize) + 15) * 4;
		rgba[bleed_off..bleed_off + 4].copy_from_slice(&[255, 255, 255, 220]);

		assert!(host.set_font_atlas_rgba(atlas_w, atlas_h, &rgba, &widths));
		let mut surf = Surface::new(64, 32, Rgba8::new(0, 0, 0, 255));
		{
			let _g = FontAtlasGuard::push(host.font_atlas.clone(), None);
			draw_text_clipped(&mut surf, 10, 10, 60, "i", Rgba8::new(255, 255, 255, 255));
		}
		// Stem at dx=11, dy=10-2+6=14 must render; scrubbed bleed at dx=25, dy=22 must be 0.
		assert_eq!(surf.get_pixel(11, 14).r, 255);
		assert_eq!(surf.get_pixel(25, 22).r, 0);
	}

	#[test]
	fn dragging_desktop_icon_never_launches_it() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let win_count_before = host.windows.len();
		let icon_rect = host.desktop_icons[0].rect;
		let sx = icon_rect.x + icon_rect.w / 2;
		let sy = icon_rect.y + icon_rect.h / 2;

		// Drag 1: mousedown -> move 80px -> mouseup.
		host.handle_mouse(sx, sy, 1);
		host.handle_mouse(sx + 80, sy + 20, 1);
		host.handle_mouse(sx + 80, sy + 20, 0);
		assert_eq!(host.windows.len(), win_count_before);
		assert!(host.last_icon_click.is_none());

		// Immediate second click/drag on the moved icon within double-click window must NOT launch.
		let moved = host.desktop_icons[0].rect;
		let mx = moved.x + moved.w / 2;
		let my = moved.y + moved.h / 2;
		host.handle_mouse(mx, my, 1);
		host.handle_mouse(mx + 60, my, 1);
		host.handle_mouse(mx + 60, my, 0);
		assert_eq!(host.windows.len(), win_count_before);
		assert!(host.take_host_launch().is_none());
	}

	#[test]
	fn open_menu_overlay_suppresses_hover_underneath() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win10, 1024, 768);
		let exp_id = host.launch_app(WasmAppKind::Explorer);
		host.render_internal();
		let exp_win = host.windows.iter().find(|w| w.id == exp_id).unwrap();
		let bounds = host.effective_bounds(exp_win);
		let cr = host.window_chrome_metrics(bounds, exp_win.maximized).client_rect;
		let target_x = cr.x + 120;
		let target_y = cr.y + 120;

		// Open an Explorer menubar dropdown overlay and move pointer over the Explorer body.
		host.open_menubar = Some(MenuBarOpenState {
			win_id: exp_id,
			menu_idx: 0,
			selected_item: None,
		});
		host.handle_mouse(target_x, target_y, 0);
		assert!(host.has_active_overlay());
		assert_eq!(host.hovered_desktop_icon, None);
		host.render_internal();
	}

	#[test]
	fn task_manager_is_resizable_and_devcpp_launches() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win11, 1024, 768);
		let tm_id = host.launch_app(WasmAppKind::TaskManager);
		let tm_idx = host.windows.iter().position(|w| w.id == tm_id).unwrap();
		assert!(host.windows[tm_idx].resizable);
		let orig = host.windows[tm_idx].bounds;

		// Grab bottom-right resize corner and drag +80px, +50px.
		let edge_x = orig.x + orig.w - 2;
		let edge_y = orig.y + orig.h - 2;
		host.handle_mouse(edge_x, edge_y, 0);
		assert_eq!(host.cursor_code(), 5);
		host.handle_mouse(edge_x, edge_y, 1);
		assert!(host.resizing.is_some());
		host.handle_mouse(edge_x + 80, edge_y + 50, 1);
		host.handle_mouse(edge_x + 80, edge_y + 50, 0);
		assert!(host.resizing.is_none());
		let resized = host.windows.iter().find(|w| w.id == tm_id).unwrap().bounds;
		assert_eq!(resized.w, orig.w + 80);
		assert_eq!(resized.h, orig.h + 50);

		// Dev-C++ launch aliases open a real native RecompAppInstance window in-process.
		for cmd in ["devcpp", "dev-c++", "devc++", "dev c++", "vapp-dev-cpp@win2k"] {
			let pid = host.launch(cmd);
			assert!(pid > 0, "expected native Dev-C++ pid > 0 for {cmd}, got {pid}");
			assert!(
				host.windows.iter().any(|w| w.exe.eq_ignore_ascii_case("devcpp.exe") && w.recomp_app.is_some()),
				"expected native Dev-C++ window for {cmd}"
			);
		}
		host.launch_modern_shell_app_id("devcpp");
		assert_eq!(host.take_host_launch().as_deref(), Some("vapp-dev-cpp"));
	}

	#[test]
	fn real_exe_primary_default_and_open_coexec_event_for_every_app() {
		let mut host = NativeWinWasm::new(WindowsEdition::WinXp, 1024, 768);
		let apps = [
			WasmAppKind::Explorer,
			WasmAppKind::Notepad,
			WasmAppKind::Calculator,
			WasmAppKind::Paint,
			WasmAppKind::TaskManager,
			WasmAppKind::WordPad,
			WasmAppKind::RegEdit,
			WasmAppKind::CmdPrompt,
			WasmAppKind::PowerShell,
			WasmAppKind::ControlPanel,
			WasmAppKind::DisplayProperties,
			WasmAppKind::HelpAndSupport,
			WasmAppKind::InternetExplorer,
			WasmAppKind::SystemInfo,
			WasmAppKind::ProgramManager,
			WasmAppKind::RecompApplet(RecompAppletKind::Winmine),
		];
		for app in apps {
			let wid = host.launch_app(app);
			let win = host.windows.iter().find(|w| w.id == wid).unwrap();
			assert!(
				win.exe_replacement_mode_primary,
				"expected real_exe_primary default for {:?}",
				app
			);
			assert!(
				win.recomp_app.is_some(),
				"expected PE-recomp instance for {:?}",
				app
			);
			assert!(
				win.vab_bundle_id.is_some(),
				"expected vab_bundle_id for {:?}",
				app
			);
		}
		assert!(host.launch("devcpp") > 0);
		host.render_internal();

		let status_len = host.build_status_json();
		assert!(status_len > 0);
		let status: serde_json::Value = serde_json::from_str(&host.status_json).unwrap();
		let wins = status["windows"].as_array().unwrap();
		assert_eq!(wins.len(), apps.len() + 1);
		for w in wins {
			assert_eq!(w["exeReplacementMode"], "real_exe_primary");
			assert!(w["activeRenderer"].as_str().is_some());
			assert!(w["vabBundleId"].as_str().is_some());
			assert!(w["nativePortTicks"].as_u64().unwrap() >= 1);
			assert_eq!(w["exeFramesRendered"].as_u64().unwrap(), 0);
		}

		let events_json = host.poll_exe_events_json();
		let events: Vec<serde_json::Value> = serde_json::from_str(&events_json).unwrap();
		assert_eq!(events.len(), apps.len() + 1);
		for ev in &events {
			assert_eq!(ev["type"], "open");
			assert!(ev["winId"].as_u64().unwrap() >= 1);
			assert!(ev["exe"].as_str().is_some());
			assert!(ev["bundleId"].as_str().is_some());
			assert_eq!(ev["edition"], "Windows XP");
		}
		assert!(events.iter().any(|ev| ev["exe"] == "devcpp.exe"));
	}

	#[test]
	fn real_exe_vab_surface_upload_renders_exact_pixels_and_lockstep_ticks() {
		let host_ptr = vibe_native_win_create(6, 1024, 768);
		assert!(!host_ptr.is_null());
		let host = unsafe { &mut *host_ptr };

		let win_id = host.launch_app(WasmAppKind::Notepad);
		host.render_internal();
		host.build_status_json();
		let before: serde_json::Value = serde_json::from_str(&host.status_json).unwrap();
		let w_before = before["windows"]
			.as_array()
			.unwrap()
			.iter()
			.find(|w| w["id"].as_u64() == Some(win_id as u64))
			.unwrap();
		assert_eq!(w_before["exeReplacementMode"], "real_exe_primary");
		assert_eq!(w_before["activeRenderer"], "native_port_recomp_lockstep");
		assert_eq!(w_before["exeFramesRendered"], 0);
		let ticks_before = w_before["nativePortTicks"].as_u64().unwrap();
		assert!(ticks_before >= 1);

		let win = host.windows.iter().find(|w| w.id == win_id).unwrap();
		let bounds = host.effective_bounds(win);
		let cr = host.window_chrome_metrics(bounds, win.maximized).client_rect;
		let sw = cr.w.max(1) as u32;
		let sh = cr.h.max(1) as u32;
		let mut surface_rgba = vec![0u8; (sw as usize) * (sh as usize) * 4];
		for px in surface_rgba.chunks_exact_mut(4) {
			px[0] = 0x12;
			px[1] = 0xAB;
			px[2] = 0xCD;
			px[3] = 0xFF;
		}

		let rc = unsafe {
			vibe_native_win_set_exe_surface(host_ptr, win_id, surface_rgba.as_ptr(), sw, sh)
		};
		assert_eq!(rc, 0);

		host.render_internal();
		host.build_status_json();
		let after: serde_json::Value = serde_json::from_str(&host.status_json).unwrap();
		let w_after = after["windows"]
			.as_array()
			.unwrap()
			.iter()
			.find(|w| w["id"].as_u64() == Some(win_id as u64))
			.unwrap();
		assert_eq!(w_after["activeRenderer"], "real_exe_vab");
		assert_eq!(w_after["exeFramesRendered"], 1);
		assert!(w_after["nativePortTicks"].as_u64().unwrap() > ticks_before);

		// Verify exact real-EXE RGBA pixels landed inside the window client rect.
		let sample_x = (cr.x + cr.w / 2) as usize;
		let sample_y = (cr.y + cr.h / 2) as usize;
		let fb_idx = (sample_y * host.width as usize + sample_x) * 4;
		assert_eq!(
			&host.framebuffer.pixels[fb_idx..fb_idx + 4],
			&[0x12, 0xAB, 0xCD, 0xFF]
		);

		// Verify scaled surface upload (different dimensions) also renders exact color.
		let small_rgba = vec![0xEE, 0x55, 0x22, 0xFF, 0xEE, 0x55, 0x22, 0xFF, 0xEE, 0x55, 0x22, 0xFF, 0xEE, 0x55, 0x22, 0xFF];
		assert_eq!(
			unsafe { vibe_native_win_set_exe_surface(host_ptr, win_id, small_rgba.as_ptr(), 2, 2) },
			0
		);
		host.render_internal();
		assert_eq!(
			&host.framebuffer.pixels[fb_idx..fb_idx + 4],
			&[0xEE, 0x55, 0x22, 0xFF]
		);

		// Clear surface and verify clean fallback to lockstep native port + recomp.
		assert_eq!(unsafe { vibe_native_win_clear_exe_surface(host_ptr, win_id) }, 0);
		host.build_status_json();
		let cleared: serde_json::Value = serde_json::from_str(&host.status_json).unwrap();
		let w_cleared = cleared["windows"]
			.as_array()
			.unwrap()
			.iter()
			.find(|w| w["id"].as_u64() == Some(win_id as u64))
			.unwrap();
		assert_eq!(w_cleared["activeRenderer"], "native_port_recomp_lockstep");

		unsafe { vibe_native_win_destroy(host_ptr) };
	}

	#[test]
	fn real_exe_lockstep_pointer_key_resize_and_close_events() {
		let host_ptr = vibe_native_win_create(10, 1024, 768);
		assert!(!host_ptr.is_null());
		let host = unsafe { &mut *host_ptr };

		let np_id = host.launch_app(WasmAppKind::Notepad);
		let _ = host.poll_exe_events_json();

		let (cr, orig_bounds) = {
			let win = host.windows.iter().find(|w| w.id == np_id).unwrap();
			let bounds = host.effective_bounds(win);
			(host.window_chrome_metrics(bounds, win.maximized).client_rect, bounds)
		};

		// Pointer move, down, up inside client area.
		let cx = cr.x + 40;
		let cy = cr.y + 40;
		host.handle_mouse(cx, cy, 0);
		host.handle_mouse(cx, cy, 1);
		host.handle_mouse(cx, cy, 0);

		// Key press and release ('a', scancode 0x1E) updates native Notepad AND emits co-exec key events.
		host.handle_key(0x1E, true);
		host.handle_key(0x1E, false);
		let np_win = host.windows.iter().find(|w| w.id == np_id).unwrap();
		assert!(np_win.lines.iter().any(|l| l.contains('a')));

		// Resize drag on bottom-right corner.
		let edge_x = orig_bounds.x + orig_bounds.w - 2;
		let edge_y = orig_bounds.y + orig_bounds.h - 2;
		host.handle_mouse(edge_x, edge_y, 0);
		host.handle_mouse(edge_x, edge_y, 1);
		host.handle_mouse(edge_x + 40, edge_y + 30, 1);
		host.handle_mouse(edge_x + 40, edge_y + 30, 0);

		// Close via Alt+F4.
		host.handle_key(0x38, true);
		host.handle_key(0x3E, true);
		host.handle_key(0x3E, false);
		host.handle_key(0x38, false);
		assert!(host.windows.iter().all(|w| w.id != np_id));

		// Drain via C ABI vibe_native_win_poll_exe_events.
		let mut out = vec![0u8; 65536];
		let n = unsafe {
			vibe_native_win_poll_exe_events(host_ptr, out.as_mut_ptr(), out.len() as u32)
		} as usize;
		assert!(n > 2);
		let json_str = std::str::from_utf8(&out[..n]).unwrap();
		let events: Vec<serde_json::Value> = serde_json::from_str(json_str).unwrap();

		assert!(events.iter().any(|e| e["type"] == "pointer" && e["action"] == "move" && e["winId"] == np_id));
		assert!(events.iter().any(|e| e["type"] == "pointer" && e["action"] == "down" && e["winId"] == np_id));
		assert!(events.iter().any(|e| e["type"] == "pointer" && e["action"] == "up" && e["winId"] == np_id));
		assert!(events.iter().any(|e| e["type"] == "key" && e["pressed"] == true && e["char"] == "a" && e["winId"] == np_id));
		assert!(events.iter().any(|e| e["type"] == "key" && e["pressed"] == false && e["winId"] == np_id));
		assert!(events.iter().any(|e| e["type"] == "resize" && e["winId"] == np_id));
		assert!(events.iter().any(|e| e["type"] == "close" && e["winId"] == np_id && e["exe"] == "notepad.exe"));

		// Queue is now empty.
		assert_eq!(
			unsafe { vibe_native_win_poll_exe_events(host_ptr, out.as_mut_ptr(), out.len() as u32) },
			0
		);

		unsafe { vibe_native_win_destroy(host_ptr) };
	}

	#[test]
	fn system_menu_alt_space_titlebar_right_click_and_icon_click() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);
		let np_id = host.launch_app(WasmAppKind::Notepad);

		// 1. Alt+Space opens System Menu with accurate enabled states for normal resizable window.
		host.handle_key(0x38, true); // Alt down
		host.handle_key(0x39, true); // Space down
		host.handle_key(0x39, false);
		host.handle_key(0x38, false); // Alt up
		let cm = host.context_menu.clone().expect("Alt+Space opens System Menu");
		assert_eq!(cm.target_win_id, Some(np_id));
		assert_eq!(cm.items[0].label, "&Restore");
		assert!(!cm.items[0].enabled, "Restore must be disabled on normal window");
		assert!(cm.items[1].enabled, "Move must be enabled");
		assert!(cm.items[2].enabled, "Size must be enabled on resizable window");
		assert!(cm.items[3].enabled, "Minimize must be enabled");
		assert!(cm.items[4].enabled, "Maximize must be enabled");
		assert_eq!(cm.items[5].label, "&Close\tAlt+F4");
		assert!(cm.items[5].enabled);
		host.render_internal();

		// Execute Maximize via click on Ma&ximize (index 4).
		let max_y = cm.y + 4 + 4 * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, max_y, 1);
		host.handle_mouse(cm.x + 20, max_y, 0);
		assert!(host.windows.iter().find(|w| w.id == np_id).unwrap().maximized);

		// 2. Titlebar right-click on maximized window -> Restore enabled, Maximize & Size disabled.
		let max_bounds = host.effective_bounds(host.windows.iter().find(|w| w.id == np_id).unwrap());
		host.handle_mouse(max_bounds.x + 120, max_bounds.y + 10, 2);
		host.handle_mouse(max_bounds.x + 120, max_bounds.y + 10, 0);
		let cm = host.context_menu.clone().expect("titlebar right-click opens System Menu");
		assert!(cm.items[0].enabled, "Restore must be enabled when maximized");
		assert!(!cm.items[2].enabled, "Size must be disabled when maximized");
		assert!(!cm.items[4].enabled, "Maximize must be disabled when maximized");

		// Execute Restore via click on &Restore (index 0).
		let rest_y = cm.y + 4 + 10;
		host.handle_mouse(cm.x + 20, rest_y, 1);
		host.handle_mouse(cm.x + 20, rest_y, 0);
		assert!(!host.windows.iter().find(|w| w.id == np_id).unwrap().maximized);

		// 3. Titlebar icon left-click opens System Menu, then Minimize via mnemonic 'n'.
		let norm_bounds = host.effective_bounds(host.windows.iter().find(|w| w.id == np_id).unwrap());
		host.handle_mouse(norm_bounds.x + 10, norm_bounds.y + 10, 1);
		host.handle_mouse(norm_bounds.x + 10, norm_bounds.y + 10, 0);
		assert!(host.context_menu.is_some(), "titlebar icon click opens System Menu");
		host.handle_key(0x31, true); // 'n' mnemonic -> Mi&nimize
		host.handle_key(0x31, false);
		assert!(host.windows.iter().find(|w| w.id == np_id).unwrap().minimized);

		// Restore window, open System Menu via Alt+Space, close via 'c' mnemonic.
		host.windows.iter_mut().find(|w| w.id == np_id).unwrap().minimized = false;
		host.active_win_id = Some(np_id);
		host.handle_key(0x38, true);
		host.handle_key(0x39, true);
		host.handle_key(0x39, false);
		host.handle_key(0x38, false);
		host.handle_key(0x2E, true); // 'c' mnemonic -> &Close
		host.handle_key(0x2E, false);
		assert!(host.windows.is_empty(), "Close must close the active window");

		// 4. Alt+F4 with no active window opens Shut Down dialog, Esc dismisses it.
		host.handle_key(0x38, true);
		host.handle_key(0x3E, true);
		host.handle_key(0x3E, false);
		host.handle_key(0x38, false);
		assert!(host.shutdown_dialog_open, "Alt+F4 with no window opens Shut Down dialog");
		host.render_internal();
		host.handle_key(0x01, true); // Esc
		assert!(!host.shutdown_dialog_open);
	}

	#[test]
	fn taskbar_right_click_cascade_tile_minimize_all_and_lock_toggle() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);
		let tb_h = taskbar_height_for(WindowsEdition::Win7);
		let tb_y = 640 - tb_h;
		let w1 = host.launch_app(WasmAppKind::Notepad);
		let w2 = host.launch_app(WasmAppKind::Explorer);

		let open_tb_menu = |h: &mut NativeWinWasm| {
			h.handle_mouse(500, tb_y + 12, 2);
			h.handle_mouse(500, tb_y + 12, 0);
			h.context_menu.clone().expect("taskbar context menu")
		};

		// 1. Tile horizontally.
		let cm = open_tb_menu(&mut host);
		let th_idx = cm.items.iter().position(|i| i.action == ContextAction::TaskbarTileHorizontal).unwrap();
		let cy = cm.y + 4 + (th_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, cy, 1);
		host.handle_mouse(cm.x + 20, cy, 0);
		let b1 = host.windows.iter().find(|w| w.id == w1).unwrap().bounds;
		let b2 = host.windows.iter().find(|w| w.id == w2).unwrap().bounds;
		assert_eq!(b1.w, 960);
		assert_eq!(b2.w, 960);
		assert!(b2.y > b1.y, "horizontal tile stacks windows vertically");

		// 2. Tile vertically.
		let cm = open_tb_menu(&mut host);
		let tv_idx = cm.items.iter().position(|i| i.action == ContextAction::TaskbarTileVertical).unwrap();
		let cy = cm.y + 4 + (tv_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, cy, 1);
		host.handle_mouse(cm.x + 20, cy, 0);
		let b1 = host.windows.iter().find(|w| w.id == w1).unwrap().bounds;
		let b2 = host.windows.iter().find(|w| w.id == w2).unwrap().bounds;
		assert_eq!(b1.y, 0);
		assert_eq!(b2.y, 0);
		assert!(b2.x > b1.x, "vertical tile places windows side-by-side");

		// 3. Cascade.
		let cm = open_tb_menu(&mut host);
		let cas_idx = cm.items.iter().position(|i| i.action == ContextAction::TaskbarCascade).unwrap();
		let cy = cm.y + 4 + (cas_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, cy, 1);
		host.handle_mouse(cm.x + 20, cy, 0);
		let b1 = host.windows.iter().find(|w| w.id == w1).unwrap().bounds;
		let b2 = host.windows.iter().find(|w| w.id == w2).unwrap().bounds;
		assert!(b2.x > b1.x && b2.y > b1.y, "cascade offsets windows diagonally");

		// 4. Minimize all windows.
		let cm = open_tb_menu(&mut host);
		let ma_idx = cm.items.iter().position(|i| i.action == ContextAction::TaskbarMinimizeAll).unwrap();
		let cy = cm.y + 4 + (ma_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, cy, 1);
		host.handle_mouse(cm.x + 20, cy, 0);
		assert!(host.windows.iter().all(|w| w.minimized));
		assert!(host.active_win_id.is_none());

		// 5. Lock the taskbar toggle (starts checked=true, toggles to false).
		assert!(host.taskbar_locked);
		let cm = open_tb_menu(&mut host);
		let lock_idx = cm.items.iter().position(|i| i.action == ContextAction::TaskbarLockToggle).unwrap();
		assert!(cm.items[lock_idx].checked);
		let cy = cm.y + 4 + (lock_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(cm.x + 20, cy, 1);
		host.handle_mouse(cm.x + 20, cy, 0);
		assert!(!host.taskbar_locked);
		let cm2 = open_tb_menu(&mut host);
		assert!(!cm2.items[lock_idx].checked);

		// 6. System Tray right-click opens tray context menu and launches Volume Mixer flyout.
		let tray = host.tray_metrics(tb_y, tb_h);
		host.handle_mouse(tray.clock.x + 10, tray.clock.y + 10, 2);
		host.handle_mouse(tray.clock.x + 10, tray.clock.y + 10, 0);
		let tcm = host.context_menu.clone().expect("system tray context menu");
		let vol_idx = tcm.items.iter().position(|i| i.action == ContextAction::TrayVolumeMixer).unwrap();
		let cy = tcm.y + 4 + (vol_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(tcm.x + 20, cy, 1);
		host.handle_mouse(tcm.x + 20, cy, 0);
		assert_eq!(host.active_flyout, TrayFlyout::Volume);
	}

	#[test]
	fn start_button_desktop_submenus_explorer_and_notepad_context_menus() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);
		let tb_h = taskbar_height_for(WindowsEdition::Win7);
		let tb_y = 640 - tb_h;

		// 1. Start Button right-click -> click Run... launches RunDialog.
		let sr = host.start_button_rect(tb_y, tb_h);
		host.handle_mouse(sr.x + 12, sr.y + 12, 2);
		host.handle_mouse(sr.x + 12, sr.y + 12, 0);
		let scm = host.context_menu.clone().expect("Start button context menu");
		assert!(scm.items.iter().any(|i| i.action == ContextAction::StartOpen));
		assert!(scm.items.iter().any(|i| i.action == ContextAction::StartExplore));
		assert!(scm.items.iter().any(|i| i.action == ContextAction::StartShutDown));
		let run_idx = scm.items.iter().position(|i| i.action == ContextAction::StartRun).unwrap();
		let cy = scm.y + 4 + (run_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(scm.x + 20, cy, 1);
		host.handle_mouse(scm.x + 20, cy, 0);
		assert!(host.windows.iter().any(|w| w.app == WasmAppKind::RunDialog));

		// 2. Desktop right-click -> View / Sort by / New submenus work and render cleanly.
		let before_icons = host.desktop_icons.len();
		host.handle_mouse(920, 40, 2);
		host.handle_mouse(920, 40, 0);
		let dcm = host.context_menu.clone().expect("desktop context menu");
		assert!(!dcm.items[0].submenu.is_empty(), "View must have submenu");
		assert!(!dcm.items[1].submenu.is_empty(), "Sort by must have submenu");
		let new_idx = dcm.items.iter().position(|i| i.label == "New").unwrap();
		assert_eq!(dcm.items[new_idx].submenu.len(), 3);
		// Hover "New" to open submenu, then click "Text Document" (index 1).
		let new_y = dcm.y + 4 + (new_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(dcm.x + 20, new_y, 0);
		assert_eq!(host.context_menu.as_ref().unwrap().open_submenu, Some(new_idx));
		host.render_internal();
		let sub_r = host
			.context_menu
			.as_ref()
			.unwrap()
			.submenu_rect(960, 640 - tb_h)
			.expect("submenu rect");
		host.handle_mouse(sub_r.x + 20, sub_r.y + 4 + ContextMenuState::ITEM_H + 10, 1);
		host.handle_mouse(sub_r.x + 20, sub_r.y + 4 + ContextMenuState::ITEM_H + 10, 0);
		assert_eq!(host.desktop_icons.len(), before_icons + 1);

		// 3. Edit / Notepad right-click -> real enabled states and clipboard mutations.
		let np_id = host.launch_app(WasmAppKind::Notepad);
		host.handle_key(0x23, true); // 'h'
		host.handle_key(0x17, true); // 'i'
		let np_cr = {
			let w = host.windows.iter().find(|w| w.id == np_id).unwrap();
			host.window_chrome_metrics(w.bounds, w.maximized).client_rect
		};
		host.handle_mouse(np_cr.x + 40, np_cr.y + 60, 2);
		host.handle_mouse(np_cr.x + 40, np_cr.y + 60, 0);
		let ecm = host.context_menu.clone().expect("Notepad context menu");
		assert!(ecm.items[0].enabled, "Undo enabled after typing");
		assert!(ecm.items[2].enabled, "Copy enabled with text");
		assert!(!ecm.items[3].enabled, "Paste disabled when clipboard empty");
		// Click Copy (index 2).
		let copy_y = ecm.y + 4 + 2 * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(ecm.x + 20, copy_y, 1);
		host.handle_mouse(ecm.x + 20, copy_y, 0);
		assert_eq!(host.clipboard, "hi");
		// Re-open Notepad menu -> Paste is now enabled, click Paste (index 3).
		host.handle_mouse(np_cr.x + 40, np_cr.y + 60, 2);
		host.handle_mouse(np_cr.x + 40, np_cr.y + 60, 0);
		let ecm2 = host.context_menu.clone().unwrap();
		assert!(ecm2.items[3].enabled, "Paste enabled after Copy");
		let paste_y = ecm2.y + 4 + 3 * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(ecm2.x + 20, paste_y, 1);
		host.handle_mouse(ecm2.x + 20, paste_y, 0);
		assert_eq!(host.windows.iter().find(|w| w.id == np_id).unwrap().lines[0], "hihi");

		// 4. Explorer right-click -> Rename triggers inline rename editor.
		let exp_id = host.launch_app(WasmAppKind::Explorer);
		let exp_cr = {
			let w = host.windows.iter().find(|w| w.id == exp_id).unwrap();
			host.window_chrome_metrics(w.bounds, w.maximized).client_rect
		};
		host.handle_mouse(exp_cr.x + 120, exp_cr.y + 80, 2);
		host.handle_mouse(exp_cr.x + 120, exp_cr.y + 80, 0);
		let xcm = host.context_menu.clone().expect("Explorer context menu");
		let ren_idx = xcm.items.iter().position(|i| i.action == ContextAction::ExplorerRename).unwrap();
		let ren_y = xcm.y + 4 + (ren_idx as i32) * ContextMenuState::ITEM_H + 10;
		host.handle_mouse(xcm.x + 20, ren_y, 1);
		host.handle_mouse(xcm.x + 20, ren_y, 0);
		assert!(host.rename_editor.is_active(), "Explorer Rename triggers inline rename");
	}

	#[test]
	fn keyboard_accelerators_ctrl_edit_alt_tab_f10_and_win_key() {
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 960, 640);
		let np_id = host.launch_app(WasmAppKind::Notepad);

		// Type "ab" then Ctrl+A, Ctrl+C, Right, Ctrl+V -> "abab".
		host.handle_key(0x1E, true); // 'a'
		host.handle_key(0x30, true); // 'b'
		host.handle_key(0x1D, true); // Ctrl down
		host.handle_key(0x1E, true); // Ctrl+A
		assert!(host.windows.iter().find(|w| w.id == np_id).unwrap().select_all);
		host.handle_key(0x2E, true); // Ctrl+C
		assert_eq!(host.clipboard, "ab");
		host.handle_key(0x1D, false); // Ctrl up
		host.handle_key(0x4D, true); // Right arrow clears select_all
		host.handle_key(0x1D, true); // Ctrl down
		host.handle_key(0x2F, true); // Ctrl+V
		assert_eq!(host.windows.iter().find(|w| w.id == np_id).unwrap().lines[0], "abab");

		// Ctrl+S saves to virtual_files.
		host.handle_key(0x1F, true); // Ctrl+S
		assert!(!host.virtual_files.is_empty());

		// Ctrl+F opens Find dialog, Esc closes.
		host.handle_key(0x21, true); // Ctrl+F
		host.handle_key(0x1D, false);
		assert!(host.find_replace_dialog.as_ref().map(|d| !d.replace_mode).unwrap_or(false));
		host.render_internal();
		host.handle_key(0x01, true); // Esc
		assert!(host.find_replace_dialog.is_none());

		// Ctrl+H opens Replace dialog, Esc closes.
		host.handle_key(0x1D, true);
		host.handle_key(0x23, true); // Ctrl+H
		host.handle_key(0x1D, false);
		assert!(host.find_replace_dialog.as_ref().map(|d| d.replace_mode).unwrap_or(false));
		host.render_internal();
		host.handle_key(0x01, true);
		assert!(host.find_replace_dialog.is_none());

		// F10 toggles active window's menu bar.
		host.handle_key(0x44, true); // F10
		host.handle_key(0x44, false);
		assert_eq!(host.open_menubar.map(|m| m.win_id), Some(np_id));
		host.handle_key(0x44, true); // F10 again closes it
		host.handle_key(0x44, false);
		assert!(host.open_menubar.is_none());

		// Win key toggles Start Menu.
		assert!(!host.start_open);
		host.handle_key(0xE05B, true);
		host.handle_key(0xE05B, false);
		assert!(host.start_open);
		host.handle_key(0xE05B, true);
		host.handle_key(0xE05B, false);
		assert!(!host.start_open);

		// Alt+Tab switches focus between open windows and commits on Alt release.
		let calc_id = host.launch_app(WasmAppKind::Calculator);
		assert_eq!(host.active_win_id, Some(calc_id));
		host.handle_key(0x38, true); // Alt down
		host.handle_key(0x0F, true); // Tab down
		host.handle_key(0x0F, false);
		assert!(host.alt_tab_state.is_some(), "Alt+Tab opens switcher overlay");
		host.render_internal();
		host.handle_key(0x38, false); // Alt up commits focus
		assert!(host.alt_tab_state.is_none());
		assert_eq!(host.active_win_id, Some(np_id), "Alt+Tab switched focus back to Notepad");

		// Verify mnemonic + accelerator label parsing.
		let (clean, mn, accel) = parse_menu_label("Mi&nimize\tAlt+F9");
		assert_eq!(clean, "Minimize");
		assert_eq!(mn, Some(2));
		assert_eq!(accel, Some("Alt+F9"));
	}

	#[test]
	fn win98_and_win2k_desktop_color_taskbar_face_and_icon_grid_parity() {
		for ed in [WindowsEdition::Win98, WindowsEdition::Win2000] {
			let mut host = NativeWinWasm::new(ed, 640, 480);
			host.render_internal();

			// Default boot desktop background is #55AAAA (85, 170, 170).
			assert_eq!(
				host.framebuffer.get_pixel(600, 40),
				Rgba8::new(0x55, 0xAA, 0xAA, 0xFF),
				"{ed:?} default desktop background must be #55AAAA"
			);

			// 28px taskbar with #C3C7CB face and 1px white highlight at tb_y + 1.
			let tb_h = taskbar_height_for(ed);
			assert_eq!(tb_h, 28);
			let tb_y = 480 - tb_h;
			assert_eq!(host.framebuffer.get_pixel(320, tb_y), Rgba8::new(0xC3, 0xC7, 0xCB, 0xFF));
			assert_eq!(host.framebuffer.get_pixel(320, tb_y + 1), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF));
			assert_eq!(host.framebuffer.get_pixel(320, tb_y + 14), Rgba8::new(0xC3, 0xC7, 0xCB, 0xFF));

			// Quick Launch pitch is 24px and desktop icon grid uses 14px left margin with 75px rows.
			assert_eq!(taskbar_pinned_pitch_px(ed), 24);
			assert_eq!(desktop_icon_left_margin(ed), 14);
			assert!(host.desktop_icons.len() >= 2);
			assert_eq!(host.desktop_icons[0].rect.x, 14);
			assert_eq!(host.desktop_icons[1].rect.y - host.desktop_icons[0].rect.y, 75);
		}
		// Win2K wrap budget keeps "My Documents" single-line.
		let (l1, l2) = wrap_icon_label("My Documents", 76);
		assert_eq!(l1, "My Documents");
		assert!(l2.is_none());
	}

	#[test]
	fn tooltip_single_1px_border_click_hide_and_viewport_clamp() {
		// 1. Click immediately hides an active tooltip.
		let mut host = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		let tb_h = taskbar_height_for(WindowsEdition::Win7);
		let tb_y = 768 - tb_h;
		host.handle_mouse(24, tb_y + 16, 0);
		host.tick(f64::from(TOOLTIP_INITIAL_DELAY_MS) + 10.0);
		assert!(host.is_tooltip_visible());
		host.handle_mouse(24, tb_y + 16, 1);
		assert!(!host.is_tooltip_visible(), "clicking must immediately hide tooltip");

		// 2. Single 1px border verification across Classic, XP, Win7 Aero, Win10, Win11.
		let cases: &[(WindowsEdition, Rgba8, Rgba8, Rgba8)] = &[
			(WindowsEdition::Win95, Rgba8::new(0x00, 0x00, 0x00, 0xFF), Rgba8::new(0xFF, 0xFF, 0xE1, 0xFF), Rgba8::new(0xFF, 0xFF, 0xE1, 0xFF)),
			(WindowsEdition::WinXp, Rgba8::new(0x00, 0x00, 0x00, 0xFF), Rgba8::new(0xFF, 0xFF, 0xE1, 0xFF), Rgba8::new(0xFF, 0xFF, 0xE1, 0xFF)),
			(WindowsEdition::Win7, Rgba8::new(0x76, 0x76, 0x76, 0xFF), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF), Rgba8::new(0xE4, 0xE5, 0xF0, 0xFF)),
			(WindowsEdition::Win10, Rgba8::new(0xCC, 0xCC, 0xCC, 0xFF), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF), Rgba8::new(0xFF, 0xFF, 0xFF, 0xFF)),
			(WindowsEdition::Win11, Rgba8::new(0xCC, 0xCC, 0xCC, 0xFF), Rgba8::new(0xF9, 0xF9, 0xF9, 0xFF), Rgba8::new(0xF9, 0xF9, 0xF9, 0xFF)),
		];
		for &(ed, exp_border, exp_top_fill, exp_bot_fill) in cases {
			let bg = Rgba8::new(0x20, 0x60, 0xA0, 0xFF);
			let mut surf = Surface::new(260, 100, bg);
			let anchor = Rect::new(80, 60, 40, 24);
			let r = compute_tooltip_rect(260, 100, anchor, "Start");
			draw_tooltip(&mut surf, anchor, "Start", ed);

			let mid_x = r.x + r.w / 2;
			let mid_y = r.y + r.h / 2;
			assert_eq!(surf.get_pixel(mid_x, r.y - 1), bg, "{ed:?}: no outer border above top edge");
			assert_eq!(surf.get_pixel(mid_x, r.y), exp_border, "{ed:?}: top 1px border mismatch");
			let inner_top = surf.get_pixel(mid_x, r.y + 1);
			assert_ne!(inner_top, exp_border, "{ed:?}: must not have double top border");
			assert!(
				(inner_top.r as i32 - exp_top_fill.r as i32).abs() <= 4
					&& (inner_top.g as i32 - exp_top_fill.g as i32).abs() <= 4
					&& (inner_top.b as i32 - exp_top_fill.b as i32).abs() <= 4,
				"{ed:?}: inner top pixel {:?} should match fill {:?}",
				inner_top,
				exp_top_fill
			);

			assert_eq!(surf.get_pixel(mid_x, r.bottom()), bg, "{ed:?}: no outer border below bottom edge");
			assert_eq!(surf.get_pixel(mid_x, r.bottom() - 1), exp_border, "{ed:?}: bottom 1px border mismatch");
			let inner_bot = surf.get_pixel(mid_x, r.bottom() - 2);
			assert_ne!(inner_bot, exp_border, "{ed:?}: must not have double bottom border");
			assert!(
				(inner_bot.r as i32 - exp_bot_fill.r as i32).abs() <= 6
					&& (inner_bot.g as i32 - exp_bot_fill.g as i32).abs() <= 6
					&& (inner_bot.b as i32 - exp_bot_fill.b as i32).abs() <= 6,
				"{ed:?}: inner bottom pixel {:?} should match fill {:?}",
				inner_bot,
				exp_bot_fill
			);

			assert_eq!(surf.get_pixel(r.x - 1, mid_y), bg, "{ed:?}: no outer border left of left edge");
			assert_eq!(surf.get_pixel(r.x, mid_y), exp_border, "{ed:?}: left 1px border mismatch");
			assert_ne!(surf.get_pixel(r.x + 1, mid_y), exp_border, "{ed:?}: must not have double left border");

			assert_eq!(surf.get_pixel(r.right(), mid_y), bg, "{ed:?}: no outer border right of right edge");
			assert_eq!(surf.get_pixel(r.right() - 1, mid_y), exp_border, "{ed:?}: right 1px border mismatch");
			assert_ne!(surf.get_pixel(r.right() - 2, mid_y), exp_border, "{ed:?}: must not have double right border");
		}

		// 3. Strict viewport clamping on narrow viewports and bottom/right edges.
		let long_tip = "A very long tooltip label that exceeds narrow viewport bounds";
		for anchor in [
			Rect::new(150, 90, 20, 20),
			Rect::new(0, 0, 20, 20),
			Rect::new(140, 2, 20, 12),
			Rect::new(158, 98, 10, 10),
		] {
			let r = compute_tooltip_rect(160, 100, anchor, long_tip);
			assert!(r.x >= 0 && r.y >= 0, "tooltip must not clip top/left: {:?}", r);
			assert!(
				r.right() <= 160 && r.bottom() <= 100,
				"tooltip must clamp strictly inside 160x100 viewport: {:?}",
				r
			);
		}
	}

	#[test]
	fn alt_tab_switcher_renders_classic_xp_aero_and_fluent() {
		for ed in [
			WindowsEdition::Win95,
			WindowsEdition::WinXp,
			WindowsEdition::Win7,
			WindowsEdition::Win10,
			WindowsEdition::Win11,
		] {
			let mut host = NativeWinWasm::new(ed, 1024, 768);
			host.open_app_window(WasmAppKind::Notepad);
			host.open_app_window(WasmAppKind::Calculator);
			host.render_internal();
			let before = host.framebuffer.pixels.clone();

			host.handle_key(0x38, true); // Alt down
			host.handle_key(0x0F, true); // Tab down
			assert!(host.alt_tab_state.is_some(), "{ed:?}: Alt+Tab must open switcher");
			host.render_internal();
			assert_ne!(before, host.framebuffer.pixels, "{ed:?}: Alt+Tab overlay must render");

			// Verify Classic (#D4D0C8) and XP (#ECE9D8) dialog face + 2px selection border.
			if matches!(ed, WindowsEdition::Win95 | WindowsEdition::WinXp) {
				let exp_face = if ed == WindowsEdition::WinXp {
					Rgba8::new(0xEC, 0xE9, 0xD8, 0xFF)
				} else {
					Rgba8::new(0xD4, 0xD0, 0xC8, 0xFF)
				};
				let exp_sel = if ed == WindowsEdition::WinXp {
					Rgba8::new(0x31, 0x6A, 0xC5, 0xFF)
				} else {
					Rgba8::new(0x00, 0x00, 0x80, 0xFF)
				};
				let mut saw_face = 0usize;
				let mut saw_sel = 0usize;
				for y in 300..470 {
					for x in 380..644 {
						let p = host.framebuffer.get_pixel(x, y);
						if p == exp_face {
							saw_face += 1;
						}
						if p == exp_sel {
							saw_sel += 1;
						}
					}
				}
				assert!(saw_face > 500, "{ed:?}: expected dialog face {:?}, saw {saw_face}", exp_face);
				assert!(saw_sel > 100, "{ed:?}: expected 2px selection box {:?}, saw {saw_sel}", exp_sel);
			} else {
				// Win7 Aero / Win10-11 Fluent: verify centered preview cards overlay paints broadly.
				let mut changed = 0usize;
				for y in 310..460 {
					for x in 320..704 {
						let idx = (y as usize * 1024 + x as usize) * 4;
						if before[idx..idx + 4] != host.framebuffer.pixels[idx..idx + 4] {
							changed += 1;
						}
					}
				}
				assert!(changed > 5000, "{ed:?}: expected Aero/Fluent preview card overlay, changed={changed}");
			}

			host.handle_key(0x38, false); // Alt up dismisses switcher
			assert!(host.alt_tab_state.is_none());
		}
	}

	#[test]
	fn win10_and_win11_search_flyout_live_typing_ranking_selection_and_launch() {
		for ed in [WindowsEdition::Win10, WindowsEdition::Win11] {
			let mut host = NativeWinWasm::new(ed, 1280, 720);
			host.render_internal();
			let base_frame = host.framebuffer.pixels.clone();

			// 1. Open Search flyout via Win+S.
			host.handle_key(0x5B, true);
			host.handle_key(0x1F, true);
			host.handle_key(0x1F, false);
			host.handle_key(0x5B, false);
			assert!(host.search_open, "{ed:?}: Win+S must open Search flyout");
			assert!(!host.start_open, "{ed:?}: Win+S must keep Start menu closed");
			assert_eq!(host.search_selected_idx, 0);

			host.render_internal();
			let open_frame = host.framebuffer.pixels.clone();
			assert_ne!(base_frame, open_frame, "{ed:?}: opening Search flyout must change RGBA32 frame");

			// 2. Type "calcx", then Backspace to "calc", verifying live query and prefix ranking.
			for sc in [0x2Eu32, 0x1E, 0x26, 0x2E, 0x2D] {
				host.handle_key(sc, true);
				host.handle_key(sc, false);
			}
			assert_eq!(host.search_query, "calcx");
			host.handle_key(0x0E, true); // Backspace
			host.handle_key(0x0E, false);
			assert_eq!(host.search_query, "calc");
			let calc_matches = host.search_matches();
			assert!(!calc_matches.is_empty(), "{ed:?}: 'calc' must match Calculator");
			assert_eq!(calc_matches[0].title, "Calculator", "{ed:?}: prefix match Calculator must rank first");

			host.render_internal();
			let calc_frame = host.framebuffer.pixels.clone();
			assert_ne!(open_frame, calc_frame, "{ed:?}: typing 'calc' must visibly update RGBA32 frame");

			// 3. Press Enter to launch Calculator and close Search cleanly.
			host.handle_key(0x1C, true);
			host.handle_key(0x1C, false);
			assert!(!host.search_open, "{ed:?}: Enter must close Search flyout");
			assert!(host.search_query.is_empty(), "{ed:?}: closing Search must clear query");
			assert!(
				host.windows.iter().any(|w| w.app == WasmAppKind::Calculator),
				"{ed:?}: Enter on 'calc' must launch Calculator"
			);

			// 4. Open Search via taskbar click, type "note", verify prefix ahead of substring, Up/Down selection & click launch.
			if ed == WindowsEdition::Win10 {
				let tb_h = taskbar_height_for(ed);
				let tb_y = host.height as i32 - tb_h;
				let (_, search_r, _, _) = host.win10_taskbar_rects(tb_y, tb_h);
				let sx = search_r.x + search_r.w / 2;
				let sy = search_r.y + search_r.h / 2;
				host.handle_mouse(sx, sy, 1);
				host.handle_mouse(sx, sy, 0);
			} else {
				let (cfg, _) = host.build_win11_taskbar_config();
				let layout = compute_win11_taskbar_layout(&cfg);
				let pill = layout.search_slot_rect;
				let px = pill.x + pill.w / 2;
				let py = pill.y + pill.h / 2;
				host.handle_mouse(px, py, 1);
				host.handle_mouse(px, py, 0);
			}
			assert!(host.search_open, "{ed:?}: clicking taskbar search must open Search");

			for sc in [0x31u32, 0x18, 0x14, 0x12] {
				host.handle_key(sc, true);
				host.handle_key(sc, false);
			}
			assert_eq!(host.search_query, "note");
			let note_matches = host.search_matches();
			assert!(note_matches.len() >= 2, "{ed:?}: 'note' must produce multiple matches");
			assert_eq!(note_matches[0].title, "Notepad", "{ed:?}: prefix match Notepad must rank first");
			// Verify prefix match "Notepad" ranks ahead of substring match "vibeos-notes.txt".
			let notepad_pos = note_matches.iter().position(|e| e.title == "Notepad").unwrap();
			let substr_pos = note_matches.iter().position(|e| e.title == "vibeos-notes.txt").unwrap();
			assert!(notepad_pos < substr_pos, "{ed:?}: prefix match must rank ahead of substring match");
			assert_eq!(host.search_selected_idx, 0);

			host.render_internal();
			let sel0_frame = host.framebuffer.pixels.clone();

			// Down arrow moves selection from 0 to 1 and visibly diffs RGBA32 frame.
			host.handle_key(0x50, true);
			host.handle_key(0x50, false);
			assert_eq!(host.search_selected_idx, 1, "{ed:?}: Down arrow must advance selection to 1");
			host.render_internal();
			let sel1_frame = host.framebuffer.pixels.clone();
			assert_ne!(sel0_frame, sel1_frame, "{ed:?}: Down arrow selection must diff RGBA32 frame");

			// Up arrow returns selection to 0.
			host.handle_key(0x48, true);
			host.handle_key(0x48, false);
			assert_eq!(host.search_selected_idx, 0, "{ed:?}: Up arrow must return selection to 0");

			// Clicking a non-selected result row (index 1) launches that entry directly and closes Search.
			let layout = host.search_flyout_layout();
			assert!(layout.result_rows.len() >= 2);
			let (row_idx, row_rect) = layout.result_rows[1];
			assert_eq!(row_idx, 1);
			let rx = row_rect.x + row_rect.w / 2;
			let ry = row_rect.y + row_rect.h / 2;
			host.handle_mouse(rx, ry, 1);
			host.handle_mouse(rx, ry, 0);
			assert!(!host.search_open, "{ed:?}: clicking a result row must close Search flyout");

			// 5. Re-open via Win+S and verify Escape dismisses cleanly and diffs RGBA32 frame.
			host.handle_key(0x5B, true);
			host.handle_key(0x1F, true);
			host.handle_key(0x1F, false);
			host.handle_key(0x5B, false);
			assert!(host.search_open);
			host.render_internal();
			let before_esc = host.framebuffer.pixels.clone();
			host.handle_key(0x01, true);
			host.handle_key(0x01, false);
			assert!(!host.search_open, "{ed:?}: Escape must dismiss Search flyout");
			host.render_internal();
			assert_ne!(before_esc, host.framebuffer.pixels, "{ed:?}: Escape dismiss must change RGBA32 frame");
		}
	}

	#[test]
	fn vbs2_multi_app_snapshot_roundtrip_and_render_parity() {
		let mut src = NativeWinWasm::new(WindowsEdition::Win7, 1024, 768);
		src.set_clock(2026, 12, 15, 14, 35);
		src.apply_wallpaper_preset(WallpaperPreset::Bliss);

		let id_explorer = src.open_app_window(WasmAppKind::Explorer);
		let id_notepad = src.open_app_window(WasmAppKind::Notepad);
		let id_calc = src.open_app_window(WasmAppKind::Calculator);
		let id_paint = src.open_app_window(WasmAppKind::Paint);
		let id_taskmgr = src.open_app_window(WasmAppKind::TaskManager);

		// Customize window positions, sizes, maximized/minimized states, Notepad lines, and Z-order.
		if let Some(w) = src.windows.iter_mut().find(|w| w.id == id_explorer) {
			w.bounds = Rect::new(40, 30, 640, 420);
			w.maximized = true;
			w.anim_from = None;
		}
		if let Some(w) = src.windows.iter_mut().find(|w| w.id == id_notepad) {
			w.bounds = Rect::new(110, 80, 480, 320);
			w.lines = vec![
				"WASM VBS2 roundtrip line 1".to_string(),
				"Second line preserved".to_string(),
			];
			w.anim_from = None;
		}
		if let Some(w) = src.windows.iter_mut().find(|w| w.id == id_paint) {
			w.bounds = Rect::new(200, 120, 560, 400);
			w.minimized = true;
			w.anim_from = None;
		}
		if let Some(w) = src.windows.iter_mut().find(|w| w.id == id_taskmgr) {
			w.bounds = Rect::new(16, 20, 512, 440);
			w.anim_from = None;
		}
		if let Some(pos) = src.windows.iter().position(|w| w.id == id_calc) {
			let mut w = src.windows.remove(pos);
			w.bounds = Rect::new(620, 140, 260, 322);
			w.anim_from = None;
			src.windows.push(w);
		}
		src.active_win_id = Some(id_calc);

		// Move desktop icons to custom positions.
		assert!(src.desktop_icons.len() >= 2);
		let icon0_label = src.desktop_icons[0].label.clone();
		let icon1_label = src.desktop_icons[1].label.clone();
		src.desktop_icons[0].rect.x = 420;
		src.desktop_icons[0].rect.y = 180;
		src.desktop_icons[1].rect.x = 540;
		src.desktop_icons[1].rect.y = 260;

		// Render pre-save reference frame with unselected desktop icons.
		src.render_internal();
		let pre_frame = src.framebuffer.pixels.clone();

		// Select an icon before saving to verify restore clears selection.
		src.desktop_icons[0].selected = true;
		src.hovered_desktop_icon = Some(0);

		// Save via C ABI exports to test the full FFI path as well.
		let src_ptr: *mut NativeWinWasm = &mut src;
		let snap_len = unsafe { vibe_native_win_save_snapshot(src_ptr) } as usize;
		assert!(snap_len > 64);
		let snap_ptr = unsafe { vibe_native_win_snapshot_ptr(src_ptr) };
		let snap_bytes = unsafe { std::slice::from_raw_parts(snap_ptr, snap_len) }.to_vec();
		assert_eq!(&snap_bytes[0..4], b"VBS2");

		// Restore into a different-edition host (Win11) via C ABI.
		let mut dst = NativeWinWasm::new(WindowsEdition::Win11, 800, 600);
		let dst_ptr: *mut NativeWinWasm = &mut dst;
		let rc = unsafe { vibe_native_win_restore_snapshot(dst_ptr, snap_bytes.as_ptr(), snap_bytes.len()) };
		assert_eq!(rc, 0, "vibe_native_win_restore_snapshot must succeed");

		assert_eq!(dst.edition, WindowsEdition::Win7);
		assert_eq!((dst.width, dst.height), (1024, 768));
		assert_eq!(dst.wallpaper_preset, WallpaperPreset::Bliss);
		assert_eq!(dst.active_win_id, Some(id_calc));
		assert_eq!(
			(dst.clock_year, dst.clock_month, dst.clock_day, dst.clock_hour, dst.clock_minute),
			(2026, 12, 15, 14, 35)
		);

		// Verify exact window count, Z-order, bounds, states, and Notepad lines.
		let src_z: Vec<(u32, WasmAppKind)> = src.windows.iter().map(|w| (w.id, w.app)).collect();
		let dst_z: Vec<(u32, WasmAppKind)> = dst.windows.iter().map(|w| (w.id, w.app)).collect();
		assert_eq!(dst_z, src_z, "Window Z-order and IDs must match after restore");

		let dst_exp = dst.windows.iter().find(|w| w.id == id_explorer).unwrap();
		assert!(dst_exp.maximized, "Maximized state must survive restore");
		assert_eq!(dst_exp.bounds, Rect::new(40, 30, 640, 420));

		let dst_np = dst.windows.iter().find(|w| w.id == id_notepad).unwrap();
		assert_eq!(dst_np.bounds, Rect::new(110, 80, 480, 320));
		assert_eq!(
			dst_np.lines,
			vec![
				"WASM VBS2 roundtrip line 1".to_string(),
				"Second line preserved".to_string(),
			]
		);

		let dst_paint = dst.windows.iter().find(|w| w.id == id_paint).unwrap();
		assert!(dst_paint.minimized, "Minimized state must survive restore");

		// Verify custom desktop icon positions survived and selection was cleared.
		let d_ic0 = dst.desktop_icons.iter().find(|i| i.label == icon0_label).unwrap();
		let d_ic1 = dst.desktop_icons.iter().find(|i| i.label == icon1_label).unwrap();
		assert_eq!((d_ic0.rect.x, d_ic0.rect.y), (420, 180));
		assert_eq!((d_ic1.rect.x, d_ic1.rect.y), (540, 260));
		assert!(
			dst.desktop_icons.iter().all(|i| !i.selected),
			"Desktop icon selection must be cleared on restore"
		);
		assert_eq!(dst.hovered_desktop_icon, None);

		// Render post-restore frame and verify exact pixel-for-pixel framebuffer parity.
		dst.render_internal();
		assert_eq!(
			pre_frame, dst.framebuffer.pixels,
			"Restored WASM framebuffer must match pre-save frame pixel-for-pixel"
		);

		// Verify corrupted VBS2 payload fails CRC-32 validation cleanly.
		let mut corrupted = snap_bytes;
		let last = corrupted.len() - 1;
		corrupted[last] ^= 0xFF;
		assert!(dst.restore_snapshot(&corrupted).is_err());
	}

	#[test]
	fn win10_and_win11_task_view_and_virtual_desktops() {
		for (preset, ed) in [("win10", WindowsEdition::Win10), ("win11", WindowsEdition::Win11)] {
			let mut host = NativeWinWasm::new(ed, 1024, 768);
			host.launch_app(WasmAppKind::Notepad);
			let id_notepad = host.windows.last().unwrap().id;
			host.launch_app(WasmAppKind::Calculator);
			let id_calc = host.windows.last().unwrap().id;
			assert_eq!(host.active_win_id, Some(id_calc));

			host.render_internal();
			let base_frame = host.framebuffer.pixels.clone();

			// 1. Press Win+Tab to open Task View (closing Start/Search/tray flyouts) and diff RGBA32 frame.
			host.set_start_open(true);
			assert!(host.start_open);
			host.handle_key(0x5B, true);
			host.handle_key(0x0F, true);
			host.handle_key(0x0F, false);
			host.handle_key(0x5B, false);
			assert!(host.task_view_open, "{preset}: Win+Tab must open Task View");
			assert!(!host.start_open, "{preset}: Task View must close Start menu");
			assert!(!host.search_open, "{preset}: Task View must close Search flyout");

			host.render_internal();
			let tv_open_frame = host.framebuffer.pixels.clone();
			assert_ne!(base_frame, tv_open_frame, "{preset}: opening Task View must diff RGBA32 frame");

			// 2. Press Win+Tab again to toggle Task View closed, then re-open via Win+Tab.
			host.handle_key(0x5B, true);
			host.handle_key(0x0F, true);
			host.handle_key(0x0F, false);
			host.handle_key(0x5B, false);
			assert!(!host.task_view_open, "{preset}: second Win+Tab must close Task View");
			assert!(!host.start_open, "{preset}: closing Task View via Win+Tab must not leave Start open");

			host.handle_key(0x5B, true);
			host.handle_key(0x0F, true);
			host.handle_key(0x0F, false);
			host.handle_key(0x5B, false);
			assert!(host.task_view_open, "{preset}: Win+Tab must re-open Task View");

			// 3. Click "+ New desktop" to create Desktop 2 and switch to it.
			let (_, _, win_cards1, desk_cards1, new_desk_r) = host.task_view_layout();
			assert_eq!(win_cards1.len(), 2, "{preset}: Desktop 1 must show 2 window cards");
			assert_eq!(desk_cards1.len(), 1, "{preset}: initially 1 virtual desktop");
			let ndx = new_desk_r.x + new_desk_r.w / 2;
			let ndy = new_desk_r.y + new_desk_r.h / 2;
			host.handle_mouse(ndx, ndy, 1);
			host.handle_mouse(ndx, ndy, 0);
			assert_eq!(host.virtual_desktops.len(), 2, "{preset}: + New desktop must create Desktop 2");
			assert_eq!(host.virtual_desktops[1], "Desktop 2");
			assert_eq!(host.active_desktop, 1, "{preset}: + New desktop must switch to Desktop 2");
			assert!(host.task_view_open, "{preset}: Task View remains open after creating Desktop 2");

			host.render_internal();
			let desk2_frame = host.framebuffer.pixels.clone();
			assert_ne!(tv_open_frame, desk2_frame, "{preset}: switching to Desktop 2 must diff RGBA32 frame");

			// 4. Click Desktop 1 card to switch back to Desktop 1.
			let (_, _, win_cards2, desk_cards2, _) = host.task_view_layout();
			assert_eq!(win_cards2.len(), 0, "{preset}: Desktop 2 must have 0 window cards");
			assert_eq!(desk_cards2.len(), 2, "{preset}: strip must show 2 desktop cards");
			let d1_r = desk_cards2[0].1;
			host.handle_mouse(d1_r.x + d1_r.w / 2, d1_r.y + d1_r.h / 2, 1);
			host.handle_mouse(d1_r.x + d1_r.w / 2, d1_r.y + d1_r.h / 2, 0);
			assert_eq!(host.active_desktop, 0, "{preset}: clicking Desktop 1 card must switch to Desktop 1");

			// 5. Click Notepad window card to focus Notepad and close Task View.
			let (_, _, win_cards3, _, _) = host.task_view_layout();
			let (_, np_card_r, _) = win_cards3
				.iter()
				.copied()
				.find(|(wid, _, _)| *wid == id_notepad)
				.expect("Notepad card must be present on Desktop 1");
			host.handle_mouse(np_card_r.x + np_card_r.w / 2, np_card_r.y + np_card_r.h / 2, 1);
			host.handle_mouse(np_card_r.x + np_card_r.w / 2, np_card_r.y + np_card_r.h / 2, 0);
			assert!(!host.task_view_open, "{preset}: clicking a window card must close Task View");
			assert_eq!(host.active_win_id, Some(id_notepad), "{preset}: clicking Notepad card must focus Notepad");

			host.render_internal();
			let focused_frame = host.framebuffer.pixels.clone();
			assert_ne!(tv_open_frame, focused_frame, "{preset}: focusing window and dismissing Task View must diff RGBA32 frame");

			// 6. Re-open Task View and verify Escape dismisses cleanly and diffs RGBA32 frame.
			host.handle_key(0x5B, true);
			host.handle_key(0x0F, true);
			host.handle_key(0x0F, false);
			host.handle_key(0x5B, false);
			assert!(host.task_view_open);
			host.render_internal();
			let before_esc = host.framebuffer.pixels.clone();
			host.handle_key(0x01, true);
			host.handle_key(0x01, false);
			assert!(!host.task_view_open, "{preset}: Escape must close Task View");
			host.render_internal();
			let after_esc = host.framebuffer.pixels.clone();
			assert_ne!(before_esc, after_esc, "{preset}: Escape dismiss must diff RGBA32 frame");
		}
	}
}
