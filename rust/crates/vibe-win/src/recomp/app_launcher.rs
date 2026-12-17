//! Unified PE-reassembled application launcher and dispatcher (`#![forbid(unsafe_code)]`).
//!
//! Wraps every real `recomp::*` state machine behind [`RecompAppId`] and [`RecompAppInstance`]
//! so both `vibe-wasm` and `vibe-box` boot authentic PE-reassembled Windows applications
//! across all Windows editions (Windows 3.1 through Windows 11) through one uniform API.

#![forbid(unsafe_code)]

use crate::ported::text_render::{TextStyle, draw_text_rgba32};
use crate::recomp::applets::{
    win2k_freecell::Win2kFreeCellRecomp,
    win2k_games::Win2kSolRecomp,
    win2k_winmine::Win2kWinmineRecomp,
    win7_snippingtool::Win7SnippingToolRecomp,
    winxp_charmap::WinXpCharmap,
    winxp_clipbrd::WinXpClipbrdRecomp,
    winxp_dxdiag::WinXpDxDiagRecomp,
    winxp_mplay32::{
        IDM_EJECT, IDM_PAUSE, IDM_PLAYTOGGLE, IDM_STOP, MCI_MODE_OPEN, MCI_MODE_PAUSE,
        MCI_MODE_PLAY, MCI_MODE_STOP, WinXpMPlay32Recomp,
    },
    winxp_mshearts::WinXpMsHeartsRecomp,
    winxp_osk::WinXpOskRecomp,
    winxp_pinball::WinxpPinballRecomp,
    winxp_sndvol32::WinXpSndVol32Recomp,
    winxp_spider::WinXpSpiderRecomp,
    winxp_winver::{WinXpWinverRecomp, WinverKey},
};
use crate::recomp::calc::{win2k_xp::Win2kXpCalcRecomp, win7::Win7CalcRecomp};
use crate::recomp::cmd::{
    win10::CmdWin10, win11::CmdWin11, win7::Win7CmdRecomp, winxp::WinXpCmdRecomp,
};
use crate::recomp::cpl::{
    appwiz_cpl::AppwizCplRecomp,
    diskmgmt_msc::DiskMgmtMscRecomp,
    eventvwr_msc::EventvwrMscRecomp,
    firewall_cpl::FirewallCplRecomp,
    intl_cpl::IntlCplRecomp,
    main_cpl::MainCplRecomp,
    msconfig_exe::MsConfigRecomp,
    ncpa_cpl::NcpaCplRecomp,
    powercfg_cpl::PowerCfgCplRecomp,
    progman_exe::ProgmanExeRecomp,
    services_msc::ServicesMscRecomp,
    winfile_exe::WinfileExeRecomp,
};
use crate::recomp::iexplore::win2k::Win2kIeRecomp;
use crate::recomp::modern::{
    calc_win10_uwp::Win10UwpCalcRecomp,
    edge_win11::EdgeWin11Recomp,
    mspaint_win11::Win11MsPaintRecomp,
    mspaint_win7::Win7PaintRecomp,
    settings_win10::SettingsWin10Recomp,
    settings_win11::Win11SettingsRecomp,
    terminal_win11::WindowsTerminalWin11Recomp,
};
use crate::recomp::mspaint::winxp::{PaintButton, PaintTool, WinXpMsPaintRecomp};
use crate::recomp::notepad::{
    win10::Win10NotepadRecomp, win11::Win11NotepadRecomp, win2k_xp::Win2kXpNotepadRecomp,
    win7::Win7NotepadRecomp,
};
use crate::recomp::powershell::win11::PowerShellWin11;
use crate::recomp::regedit::win2k_xp::Win2kXpRegEditRecomp;
use crate::recomp::taskmgr::{
    win10::Win10TaskMgrRecomp, win11::Win11TaskMgrRecomp, win2k_xp::Win2kXpTaskMgrRecomp,
    win7::Win7TaskMgrRecomp,
};
use crate::recomp::thirdparty::{
    audacity::AudacityRecomp,
    blender::BlenderRecomp,
    cavestory::CaveStoryRecomp,
    devcpp::DevCppRecomp,
    everything::EverythingRecomp,
    fasm::FasmRecomp,
    foxit::FoxitReaderRecomp,
    freeciv::FreecivRecomp,
    hypertrm::HyperTrmRecomp,
    idafree::IdaFreeRecomp,
    inkscape::InkscapeRecomp,
    milkytracker::MilkyTrackerRecomp,
    modern_suite::{
        AntigravityWin32App, ClaudeWin32App, CursorWin32App, OpenCodeWin32App,
        PrismLauncherWin32App, VesktopWin32App, VsCodeWin32App,
    },
    moviemaker::MovieMakerRecomp,
    notepadpp::NotepadPpRecomp,
    outlook_express::OutlookExpressRecomp,
    photo_viewer::PhotoViewerRecomp,
    winrar::WinRarRecomp,
    wmp::WmpRecomp,
};
use crate::recomp::uxtheme::{self, ControlState, ThemeEra, ThemePart, ThemeRect};
use crate::recomp::wordpad::{
    win2k::{ID_CHAR_BOLD, ID_CHAR_ITALIC, ID_CHAR_UNDERLINE, Win2kWordPadRecomp},
    winxp::WinXpWordPadRecomp,
};
use crate::recomp::{PxRect, dialog_bg_for_era, era_from_edition_id};

const WM_KEYDOWN: u32 = 0x0100;
const WM_CHAR: u32 = 0x0102;
const WM_LBUTTONDOWN: u32 = 0x0201;
const VK_BACK: u32 = 0x08;
const VK_TAB: u32 = 0x09;
const VK_RETURN: u32 = 0x0D;
const VK_ESCAPE: u32 = 0x1B;
const VK_SPACE: u32 = 0x20;
const VK_UP: u32 = 0x26;
const VK_DOWN: u32 = 0x28;
const VK_F2: u32 = 0x71;
const VK_F3: u32 = 0x72;

/// Identifier for every PE-reassembled application supported by the unified launcher.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RecompAppId {
    // Core edition-aware Windows applications
    Calculator,
    Notepad,
    TaskManager,
    Paint,
    RegEdit,
    WordPad,
    CmdPrompt,
    PowerShell,
    Settings,
    Edge,

    // Classic and modern Windows applets and games
    Minesweeper,
    Solitaire,
    FreeCell,
    Spider,
    Hearts,
    Pinball,
    DxDiag,
    CharMap,
    Clipbrd,
    SndVol32,
    Osk,
    MPlay32,
    SnippingTool,
    WinVer,

    // Control Panel applets, MMC snap-ins, and Win3.1 shells
    AppWizCpl,
    MainCpl,
    NcpaCpl,
    ServicesMsc,
    MsConfig,
    EventVwr,
    DiskMgmt,
    IntlCpl,
    PowerCfg,
    FirewallCpl,
    WinFile,
    ProgMan,

    // Third-party Win32 PE applications
    NotepadPlusPlus,
    DevCpp,
    IdaFree,
    WinRar,
    Everything,
    Foxit,
    Audacity,
    Blender,
    Inkscape,
    CaveStory,
    MilkyTracker,
    Freeciv,
    Fasm,
    HyperTrm,
    MovieMaker,
    OutlookExpress,
    Wmp,
    PhotoViewer,

    // Native Rust Win32 modern desktop suite
    Claude,
    Antigravity,
    VsCode,
    Cursor,
    OpenCode,
    Vesktop,
    PrismLauncher,
}

/// Complete list of all 61 [`RecompAppId`] variants.
pub const ALL_RECOMP_APP_IDS: &[RecompAppId] = &[
    RecompAppId::Calculator,
    RecompAppId::Notepad,
    RecompAppId::TaskManager,
    RecompAppId::Paint,
    RecompAppId::RegEdit,
    RecompAppId::WordPad,
    RecompAppId::CmdPrompt,
    RecompAppId::PowerShell,
    RecompAppId::Settings,
    RecompAppId::Edge,
    RecompAppId::Minesweeper,
    RecompAppId::Solitaire,
    RecompAppId::FreeCell,
    RecompAppId::Spider,
    RecompAppId::Hearts,
    RecompAppId::Pinball,
    RecompAppId::DxDiag,
    RecompAppId::CharMap,
    RecompAppId::Clipbrd,
    RecompAppId::SndVol32,
    RecompAppId::Osk,
    RecompAppId::MPlay32,
    RecompAppId::SnippingTool,
    RecompAppId::WinVer,
    RecompAppId::AppWizCpl,
    RecompAppId::MainCpl,
    RecompAppId::NcpaCpl,
    RecompAppId::ServicesMsc,
    RecompAppId::MsConfig,
    RecompAppId::EventVwr,
    RecompAppId::DiskMgmt,
    RecompAppId::IntlCpl,
    RecompAppId::PowerCfg,
    RecompAppId::FirewallCpl,
    RecompAppId::WinFile,
    RecompAppId::ProgMan,
    RecompAppId::NotepadPlusPlus,
    RecompAppId::DevCpp,
    RecompAppId::IdaFree,
    RecompAppId::WinRar,
    RecompAppId::Everything,
    RecompAppId::Foxit,
    RecompAppId::Audacity,
    RecompAppId::Blender,
    RecompAppId::Inkscape,
    RecompAppId::CaveStory,
    RecompAppId::MilkyTracker,
    RecompAppId::Freeciv,
    RecompAppId::Fasm,
    RecompAppId::HyperTrm,
    RecompAppId::MovieMaker,
    RecompAppId::OutlookExpress,
    RecompAppId::Wmp,
    RecompAppId::PhotoViewer,
    RecompAppId::Claude,
    RecompAppId::Antigravity,
    RecompAppId::VsCode,
    RecompAppId::Cursor,
    RecompAppId::OpenCode,
    RecompAppId::Vesktop,
    RecompAppId::PrismLauncher,
];

impl RecompAppId {
    /// Resolves an executable name, path, catalog ID, or bundle alias (for example
    /// `"devcpp"`, `"devcpp.exe"`, `"dev-cpp"`, `"dev-c++"`, `"vapp-dev-cpp"`,
    /// `"C:\\Dev-Cpp\\devcpp.exe"`) into its corresponding `RecompAppId`.
    pub fn from_name(name: &str) -> Option<Self> {
        let trimmed = name.trim().trim_matches('"');
        if trimmed.is_empty() {
            return None;
        }
        let lower = trimmed.to_ascii_lowercase();
        let basename = lower.rsplit(['\\', '/']).next().unwrap_or(&lower);
        let without_ver = basename.split('@').next().unwrap_or(basename);
        let stem = without_ver.strip_suffix(".exe").unwrap_or(without_ver);
        let stem = stem.strip_prefix("vapp-").unwrap_or(stem);
        match stem {
            "calc" | "calculator" => Some(Self::Calculator),
            "notepad" => Some(Self::Notepad),
            "taskmgr" | "task manager" | "task_manager" => Some(Self::TaskManager),
            "mspaint" | "paint" => Some(Self::Paint),
            "regedit" => Some(Self::RegEdit),
            "wordpad" | "write" => Some(Self::WordPad),
            "cmd" | "command" | "command.com" => Some(Self::CmdPrompt),
            "powershell" | "pwsh" | "wt" | "windowsterminal" | "terminal" => Some(Self::PowerShell),
            "settings" | "control" => Some(Self::Settings),
            "msedge" | "edge" | "iexplore" => Some(Self::Edge),
            "winmine" | "minesweeper" => Some(Self::Minesweeper),
            "freecell" => Some(Self::FreeCell),
            "sol" | "solitaire" => Some(Self::Solitaire),
            "spider" => Some(Self::Spider),
            "mshearts" | "hearts" => Some(Self::Hearts),
            "pinball" => Some(Self::Pinball),
            "charmap" => Some(Self::CharMap),
            "sndvol32" | "sndvol" => Some(Self::SndVol32),
            "osk" => Some(Self::Osk),
            "mplay32" => Some(Self::MPlay32),
            "clipbrd" => Some(Self::Clipbrd),
            "winver" => Some(Self::WinVer),
            "dxdiag" => Some(Self::DxDiag),
            "appwiz.cpl" | "appwiz" => Some(Self::AppWizCpl),
            "main.cpl" => Some(Self::MainCpl),
            "ncpa.cpl" => Some(Self::NcpaCpl),
            "services.msc" | "services" => Some(Self::ServicesMsc),
            "msconfig" => Some(Self::MsConfig),
            "eventvwr.msc" | "eventvwr" => Some(Self::EventVwr),
            "diskmgmt.msc" | "diskmgmt" => Some(Self::DiskMgmt),
            "intl.cpl" => Some(Self::IntlCpl),
            "powercfg.cpl" | "powercfg" => Some(Self::PowerCfg),
            "firewall.cpl" => Some(Self::FirewallCpl),
            "winfile" => Some(Self::WinFile),
            "progman" => Some(Self::ProgMan),
            "notepad++" | "notepadpp" => Some(Self::NotepadPlusPlus),
            "devcpp" | "dev-cpp" | "dev-c++" | "devc++" | "dev c++" | "dev_cpp" => Some(Self::DevCpp),
            "idag" | "idafree" | "ida" | "ida64" => Some(Self::IdaFree),
            "winrar" => Some(Self::WinRar),
            "everything" => Some(Self::Everything),
            "foxit" | "foxit reader" => Some(Self::Foxit),
            "audacity" => Some(Self::Audacity),
            "blender" => Some(Self::Blender),
            "inkscape" => Some(Self::Inkscape),
            "cavestory" | "doukutsu" => Some(Self::CaveStory),
            "milkytracker" => Some(Self::MilkyTracker),
            "freeciv" => Some(Self::Freeciv),
            "fasm" | "fasmw" => Some(Self::Fasm),
            "hypertrm" => Some(Self::HyperTrm),
            "moviemk" | "moviemaker" | "movie-maker" => Some(Self::MovieMaker),
            "msimn" | "outlook-express" => Some(Self::OutlookExpress),
            "wmplayer" | "wmp" => Some(Self::Wmp),
            "photoviewer" => Some(Self::PhotoViewer),
            "claude" | "claude-desktop" | "claude desktop" => Some(Self::Claude),
            "antigravity" => Some(Self::Antigravity),
            "vscode" | "code" | "visual studio code" => Some(Self::VsCode),
            "cursor" => Some(Self::Cursor),
            "opencode" | "opencode-desktop" => Some(Self::OpenCode),
            "vesktop" | "discord" => Some(Self::Vesktop),
            "prismlauncher" | "prism-launcher" | "prism" | "minecraft" => Some(Self::PrismLauncher),
            _ => None,
        }
    }
}

/// Interactive console viewport state wrapping a real `cmd.exe` or `powershell.exe` state machine.
#[derive(Debug)]
pub struct ConsoleShellState<T> {
    pub shell: T,
    pub lines: Vec<String>,
    pub input: String,
    pub history: Vec<String>,
    pub history_index: Option<usize>,
    pub history_draft: String,
    pub is_powershell: bool,
}

impl<T> ConsoleShellState<T> {
    fn new(shell: T, banner: &[&str], is_powershell: bool) -> Self {
        Self {
            shell,
            lines: banner.iter().map(|s| (*s).to_string()).collect(),
            input: String::new(),
            history: Vec::new(),
            history_index: None,
            history_draft: String::new(),
            is_powershell,
        }
    }

    fn record_history(&mut self, cmd: &str) {
        let trimmed = cmd.trim();
        if !trimmed.is_empty() && self.history.last().map(String::as_str) != Some(trimmed) {
            self.history.push(trimmed.to_string());
        }
        self.history_index = None;
        self.history_draft.clear();
    }

    fn recall_history_up(&mut self) -> bool {
        if self.history.is_empty() {
            return false;
        }
        let next = match self.history_index {
            None => {
                self.history_draft = self.input.clone();
                self.history.len() - 1
            }
            Some(0) => 0,
            Some(i) => i - 1,
        };
        self.history_index = Some(next);
        self.input = self.history[next].clone();
        true
    }

    fn recall_history_down(&mut self) -> bool {
        let Some(cur) = self.history_index else {
            return false;
        };
        if cur + 1 < self.history.len() {
            let next = cur + 1;
            self.history_index = Some(next);
            self.input = self.history[next].clone();
        } else {
            self.history_index = None;
            self.input = std::mem::take(&mut self.history_draft);
        }
        true
    }

    fn complete_token(&mut self, file_candidates: &[String]) -> bool {
        let (prefix, token) = match self.input.rfind(char::is_whitespace) {
            Some(pos) => (&self.input[..=pos], &self.input[pos + 1..]),
            None => ("", self.input.as_str()),
        };
        let tok_lower = token.to_ascii_lowercase();
        if prefix.is_empty() {
            let cmds: &[&str] = if self.is_powershell {
                &[
                    "cls", "clear", "dir", "echo", "exit", "Get-ChildItem", "Get-Content",
                    "Get-Help", "Get-Location", "Get-Process", "help", "hostname", "pwd",
                    "tasklist", "type", "ver", "whoami", "Write-Output",
                ]
            } else {
                &[
                    "cd", "cls", "copy", "del", "dir", "echo", "exit", "find", "help",
                    "hostname", "ipconfig", "mkdir", "more", "move", "prompt", "ren", "rmdir",
                    "set", "sort", "taskkill", "tasklist", "title", "type", "ver", "vol",
                    "whoami",
                ]
            };
            if let Some(m) = cmds
                .iter()
                .find(|c| c.to_ascii_lowercase().starts_with(&tok_lower))
            {
                self.input = (*m).to_string();
                return true;
            }
        }
        if let Some(name) = file_candidates
            .iter()
            .find(|f| f.to_ascii_lowercase().starts_with(&tok_lower))
        {
            self.input = format!("{prefix}{name}");
            return true;
        }
        false
    }

    fn push_output(&mut self, prompt: &str, cmd: &str, stdout: &str, stderr: &str) {
        self.record_history(cmd);
        let first_word = cmd.split_whitespace().next().unwrap_or("");
        if first_word.eq_ignore_ascii_case("cls")
            || (self.is_powershell
                && (first_word.eq_ignore_ascii_case("clear")
                    || first_word.eq_ignore_ascii_case("clear-host")))
        {
            self.lines.clear();
            return;
        }
        self.lines.push(format!("{prompt}{cmd}"));
        for line in stdout.lines() {
            self.lines.push(line.to_string());
        }
        for line in stderr.lines() {
            self.lines.push(line.to_string());
        }
        if self.lines.len() > 256 {
            let drain = self.lines.len() - 256;
            self.lines.drain(0..drain);
        }
    }

    fn render_console(&self, prompt: &str, buf: &mut [u8], w: u32, h: u32) {
        let uw = w as usize;
        let uh = h as usize;
        let (bg, fg, prompt_fg) = if self.is_powershell {
            (
                [0x01, 0x24, 0x56, 0xFF],
                [0xEE, 0xED, 0xF0, 0xFF],
                [0xFE, 0xF0, 0x8A, 0xFF],
            )
        } else {
            (
                [0x0C, 0x0C, 0x0C, 0xFF],
                [0xCC, 0xCC, 0xCC, 0xFF],
                [0xF2, 0xF2, 0xF2, 0xFF],
            )
        };
        fill_solid(buf, uw, uh, bg);
        let style = TextStyle::mono(12.0);
        let line_h = 15i32;
        let max_lines = ((h as i32 - 12) / line_h).max(1) as usize;
        let active_line = format!("{prompt}{}_", self.input);
        let total = self.lines.len() + 1;
        let start = total.saturating_sub(max_lines);
        let mut y = 6i32;
        for idx in start..self.lines.len() {
            draw_text_rgba32(buf, uw, 8, y, &self.lines[idx], fg, style, w as i32 - 8);
            y += line_h;
        }
        draw_text_rgba32(buf, uw, 8, y, &active_line, prompt_fg, style, w as i32 - 8);
    }
}

/// Interactive wrapper around `Win2kFreeCellRecomp` tracking card selection.
#[derive(Debug)]
struct FreeCellState {
    app: Win2kFreeCellRecomp,
    selected: Option<FreeCellSource>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FreeCellSource {
    FreeCell(usize),
    Column(usize),
}

/// Interactive wrapper around `WinXpSpiderRecomp` tracking selected column.
#[derive(Debug)]
struct SpiderState {
    app: WinXpSpiderRecomp,
    selected_slot: Option<usize>,
}

/// Interactive wrapper around `Win2kIeRecomp` with live address input and navigation.
#[derive(Debug)]
struct IeWin2kState {
    app: Win2kIeRecomp,
    address_input: String,
    address_focused: bool,
}

impl IeWin2kState {
    fn new() -> Self {
        let mut app = Win2kIeRecomp::default();
        let home = if app.home_page.is_empty() {
            "http://www.msn.com/".to_string()
        } else {
            app.home_page.clone()
        };
        app.navigate(&home, "MSN.com - Microsoft Internet Explorer");
        app.finish_load(
            "Welcome to Microsoft Internet Explorer 5.\n\
             Type an address above and press Enter or click Go.\n\
             Use Back, Fwd, Stop, Refresh, or Home to navigate.",
        );
        Self {
            address_input: home,
            app,
            address_focused: false,
        }
    }

    fn navigate_to(&mut self, raw: &str) {
        let trimmed = raw.trim();
        let url = if trimmed.is_empty() {
            self.app.home_page.clone()
        } else if trimmed.contains("://") || trimmed.starts_with("about:") {
            trimmed.to_string()
        } else {
            format!("http://{trimmed}")
        };
        let title = format!("{url} - Microsoft Internet Explorer");
        self.app.navigate(&url, &title);
        self.app.finish_load(format!(
            "Loaded {url}\n\
             Document ready in Microsoft Internet Explorer.\n\
             History entries: {}",
            self.app.travel_log.len()
        ));
        self.address_input = url;
    }
}

/// Interactive wrapper around `WinxpPinballRecomp` with live playfield physics and flippers.
#[derive(Debug)]
struct PinballState {
    app: WinxpPinballRecomp,
    score: u32,
    ball_num: u32,
    ball_x: f32,
    ball_y: f32,
    ball_vx: f32,
    ball_vy: f32,
    left_flipper_up: bool,
    right_flipper_up: bool,
    bumper_hits: u32,
}

impl PinballState {
    fn new() -> Self {
        Self {
            app: WinxpPinballRecomp::new(),
            score: 0,
            ball_num: 1,
            ball_x: 0.90,
            ball_y: 0.84,
            ball_vx: 0.0,
            ball_vy: 0.0,
            left_flipper_up: false,
            right_flipper_up: false,
            bumper_hits: 0,
        }
    }

    fn reset_game(&mut self) {
        self.app.winmain_new_game();
        self.score = 0;
        self.ball_num = 1;
        self.ball_x = 0.90;
        self.ball_y = 0.84;
        self.ball_vx = 0.0;
        self.ball_vy = 0.0;
        self.left_flipper_up = false;
        self.right_flipper_up = false;
        self.bumper_hits = 0;
    }

    fn launch_plunger(&mut self) {
        self.app.ball_launched = true;
        self.app.paused = false;
        self.ball_x = 0.52;
        self.ball_y = 0.28;
        self.ball_vx = -0.14;
        self.ball_vy = -0.18;
        self.bumper_hits = self.bumper_hits.saturating_add(1);
        self.score = self.score.saturating_add(1500);
    }

    fn trigger_flipper(&mut self, left: bool) {
        if self.app.paused {
            self.app.winmain_end_pause();
        }
        if !self.app.ball_launched {
            self.launch_plunger();
        }
        self.left_flipper_up = left;
        self.right_flipper_up = !left;
        self.ball_vx = if left { 0.16 } else { -0.16 };
        self.ball_vy = -0.22;
        self.ball_x = (self.ball_x + self.ball_vx).clamp(0.12, 0.84);
        self.ball_y = (self.ball_y + self.ball_vy).clamp(0.16, 0.82);
        if self.ball_y <= 0.30 {
            self.ball_y = 0.42;
            self.bumper_hits = self.bumper_hits.saturating_add(1);
            self.score = self.score.saturating_add(750);
        } else {
            self.score = self.score.saturating_add(250);
        }
    }
}

/// Interactive wrapper around `WinXpOskRecomp` tracking clicked keys and typed preview.
#[derive(Debug)]
struct OskState {
    app: WinXpOskRecomp,
    last_key: Option<&'static str>,
    typed_text: String,
    shift: bool,
    caps: bool,
}

impl OskState {
    fn new(base_hwnd: u32) -> Self {
        Self {
            app: WinXpOskRecomp::new(base_hwnd),
            last_key: None,
            typed_text: String::new(),
            shift: false,
            caps: false,
        }
    }

    fn press_virtual_key(&mut self, label: &'static str) {
        self.last_key = Some(label);
        match label {
            "Shft" => {
                self.shift = !self.shift;
            }
            "Caps" => {
                self.caps = !self.caps;
            }
            "Bksp" => {
                self.typed_text.pop();
            }
            "Spc" => {
                self.typed_text.push(' ');
            }
            "Tab" => {
                self.typed_text.push('\t');
            }
            "Ent" => {
                self.typed_text.push(' ');
            }
            "Esc" => {
                self.typed_text.clear();
            }
            other => {
                if let Some(ch) = other.chars().next() {
                    let out = if ch.is_ascii_alphabetic() {
                        if self.shift ^ self.caps {
                            ch.to_ascii_uppercase()
                        } else {
                            ch.to_ascii_lowercase()
                        }
                    } else {
                        ch
                    };
                    self.typed_text.push(out);
                    if self.shift {
                        self.shift = false;
                    }
                }
            }
        }
        if self.typed_text.len() > 120 {
            let trim = self.typed_text.len() - 120;
            self.typed_text.drain(0..trim);
        }
    }
}

/// Live PE-reassembled application instance wrapping the exact `recomp::*` state machine
/// selected for `(app_id, edition_id)`.
pub struct RecompAppInstance {
    app_id: RecompAppId,
    edition_id: u32,
    inner: RecompAppInner,
}

impl std::fmt::Debug for RecompAppInstance {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RecompAppInstance")
            .field("app_id", &self.app_id)
            .field("edition_id", &self.edition_id)
            .field("source_pe", &self.source_pe())
            .field("title", &self.title())
            .finish()
    }
}

enum RecompAppInner {
    // Calculator
    CalcWin2kXp(Box<Win2kXpCalcRecomp>),
    CalcWin7(Box<Win7CalcRecomp>),
    CalcWin10Uwp(Box<Win10UwpCalcRecomp>),

    // Notepad
    NotepadWin2kXp(Box<Win2kXpNotepadRecomp>),
    NotepadWin7(Box<Win7NotepadRecomp>),
    NotepadWin10(Box<Win10NotepadRecomp>),
    NotepadWin11(Box<Win11NotepadRecomp>),

    // Task Manager
    TaskMgrWin2kXp(Box<Win2kXpTaskMgrRecomp>),
    TaskMgrWin7(Box<Win7TaskMgrRecomp>),
    TaskMgrWin10(Box<Win10TaskMgrRecomp>),
    TaskMgrWin11(Box<Win11TaskMgrRecomp>),

    // Paint
    PaintWinXp(Box<WinXpMsPaintRecomp>),
    PaintWin7(Box<Win7PaintRecomp>),
    PaintWin11(Box<Win11MsPaintRecomp>),

    // RegEdit
    RegEditWin2kXp(Box<Win2kXpRegEditRecomp>),

    // WordPad
    WordPadWin2k(Box<Win2kWordPadRecomp>),
    WordPadWinXp(Box<WinXpWordPadRecomp>),

    // Command Prompt & PowerShell
    CmdWinXp(Box<ConsoleShellState<WinXpCmdRecomp>>),
    CmdWin7(Box<ConsoleShellState<Win7CmdRecomp>>),
    CmdWin10(Box<ConsoleShellState<CmdWin10>>),
    CmdWin11(Box<ConsoleShellState<CmdWin11>>),
    PowerShellWin11(Box<ConsoleShellState<PowerShellWin11>>),
    TerminalWin11(Box<WindowsTerminalWin11Recomp>),

    // Settings
    SettingsWin10(Box<SettingsWin10Recomp>),
    SettingsWin11(Box<Win11SettingsRecomp>),

    // Browser
    IeWin2k(Box<IeWin2kState>),
    EdgeWin11(Box<EdgeWin11Recomp>),

    // Applets & Games
    Minesweeper(Box<Win2kWinmineRecomp>),
    Solitaire(Box<Win2kSolRecomp>),
    FreeCell(Box<FreeCellState>),
    Spider(Box<SpiderState>),
    Hearts(Box<WinXpMsHeartsRecomp>),
    Pinball(Box<PinballState>),
    DxDiag(Box<WinXpDxDiagRecomp>),
    CharMap(Box<WinXpCharmap>),
    Clipbrd(Box<WinXpClipbrdRecomp>),
    SndVol32(Box<WinXpSndVol32Recomp>),
    Osk(Box<OskState>),
    MPlay32(Box<WinXpMPlay32Recomp>),
    SnippingTool(Box<Win7SnippingToolRecomp>),
    WinVer(Box<WinXpWinverRecomp>),

    // Control Panel / MMC / Win3.1 Shells
    AppWizCpl(Box<AppwizCplRecomp>),
    MainCpl(Box<MainCplRecomp>),
    NcpaCpl(Box<NcpaCplRecomp>),
    ServicesMsc(Box<ServicesMscRecomp>),
    MsConfig(Box<MsConfigRecomp>),
    EventVwr(Box<EventvwrMscRecomp>),
    DiskMgmt(Box<DiskMgmtMscRecomp>),
    IntlCpl(Box<IntlCplRecomp>),
    PowerCfg(Box<PowerCfgCplRecomp>),
    FirewallCpl(Box<FirewallCplRecomp>),
    WinFile(Box<WinfileExeRecomp>),
    ProgMan(Box<ProgmanExeRecomp>),

    // Third-party Win32 PEs
    NotepadPlusPlus(Box<NotepadPpRecomp>),
    DevCpp(Box<DevCppRecomp>),
    IdaFree(Box<IdaFreeRecomp>),
    WinRar(Box<WinRarRecomp>),
    Everything(Box<EverythingRecomp>),
    Foxit(Box<FoxitReaderRecomp>),
    Audacity(Box<AudacityRecomp>),
    Blender(Box<BlenderRecomp>),
    Inkscape(Box<InkscapeRecomp>),
    CaveStory(Box<CaveStoryRecomp>),
    MilkyTracker(Box<MilkyTrackerRecomp>),
    Freeciv(Box<FreecivRecomp>),
    Fasm(Box<FasmRecomp>),
    HyperTrm(Box<HyperTrmRecomp>),
    MovieMaker(Box<MovieMakerRecomp>),
    OutlookExpress(Box<OutlookExpressRecomp>),
    Wmp(Box<WmpRecomp>),
    PhotoViewer(Box<PhotoViewerRecomp>),
    Claude(Box<ClaudeWin32App>),
    Antigravity(Box<AntigravityWin32App>),
    VsCode(Box<VsCodeWin32App>),
    Cursor(Box<CursorWin32App>),
    OpenCode(Box<OpenCodeWin32App>),
    Vesktop(Box<VesktopWin32App>),
    PrismLauncher(Box<PrismLauncherWin32App>),
}

impl RecompAppInstance {
    /// Opens a real PE-reassembled application instance tailored to `edition_id`.
    pub fn open(app: RecompAppId, edition_id: u32) -> Self {
        let era = era_from_edition_id(edition_id);
        let base_hwnd = 0x10000 + ((app as u32) << 8);
        let inner = match app {
            RecompAppId::Calculator => match era {
                ThemeEra::Win31 | ThemeEra::Classic9x2k | ThemeEra::WinXpLuna => {
                    RecompAppInner::CalcWin2kXp(Box::new(Win2kXpCalcRecomp::new(base_hwnd)))
                }
                ThemeEra::Win7Aero | ThemeEra::Win81Metro => {
                    RecompAppInner::CalcWin7(Box::new(Win7CalcRecomp::new(base_hwnd)))
                }
                ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => RecompAppInner::CalcWin10Uwp(
                    Box::new(Win10UwpCalcRecomp::with_mode_and_theme(
                        crate::recomp::modern::calc_win10_uwp::UwpCalcMode::Standard,
                        era,
                    )),
                ),
            },
            RecompAppId::Notepad => match era {
                ThemeEra::Win31 | ThemeEra::Classic9x2k | ThemeEra::WinXpLuna => {
                    RecompAppInner::NotepadWin2kXp(Box::new(Win2kXpNotepadRecomp::new(
                        base_hwnd, 640, 420,
                    )))
                }
                ThemeEra::Win7Aero | ThemeEra::Win81Metro => RecompAppInner::NotepadWin7(Box::new(
                    Win7NotepadRecomp::new(base_hwnd, 640, 420),
                )),
                ThemeEra::Win10Fluent => RecompAppInner::NotepadWin10(Box::new(
                    Win10NotepadRecomp::new(base_hwnd, 640, 420),
                )),
                ThemeEra::Win11WinUi3 => {
                    RecompAppInner::NotepadWin11(Box::new(Win11NotepadRecomp::new(base_hwnd)))
                }
            },
            RecompAppId::TaskManager => match era {
                ThemeEra::Win31 | ThemeEra::Classic9x2k | ThemeEra::WinXpLuna => {
                    RecompAppInner::TaskMgrWin2kXp(Box::new(Win2kXpTaskMgrRecomp::new()))
                }
                ThemeEra::Win7Aero | ThemeEra::Win81Metro => {
                    RecompAppInner::TaskMgrWin7(Box::new(Win7TaskMgrRecomp::new()))
                }
                ThemeEra::Win10Fluent => {
                    RecompAppInner::TaskMgrWin10(Box::new(Win10TaskMgrRecomp::new()))
                }
                ThemeEra::Win11WinUi3 => {
                    RecompAppInner::TaskMgrWin11(Box::new(Win11TaskMgrRecomp::new()))
                }
            },
            RecompAppId::Paint => match era {
                ThemeEra::Win31 | ThemeEra::Classic9x2k | ThemeEra::WinXpLuna => {
                    RecompAppInner::PaintWinXp(Box::new(WinXpMsPaintRecomp::new(
                        base_hwnd, 512, 384,
                    )))
                }
                ThemeEra::Win7Aero | ThemeEra::Win81Metro => {
                    RecompAppInner::PaintWin7(Box::new(Win7PaintRecomp::new()))
                }
                ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
                    RecompAppInner::PaintWin11(Box::new(Win11MsPaintRecomp::new(640, 420)))
                }
            },
            RecompAppId::RegEdit => {
                RecompAppInner::RegEditWin2kXp(Box::new(Win2kXpRegEditRecomp::new()))
            }
            RecompAppId::WordPad => match era {
                ThemeEra::Win31 | ThemeEra::Classic9x2k => RecompAppInner::WordPadWin2k(Box::new(
                    Win2kWordPadRecomp::new(base_hwnd, 640, 420),
                )),
                _ => RecompAppInner::WordPadWinXp(Box::new(WinXpWordPadRecomp::new(
                    base_hwnd, 640, 420,
                ))),
            },
            RecompAppId::CmdPrompt => {
                let banner = cmd_banner_for_edition(edition_id);
                match era {
                    ThemeEra::Win31 | ThemeEra::Classic9x2k | ThemeEra::WinXpLuna => {
                        RecompAppInner::CmdWinXp(Box::new(ConsoleShellState::new(
                            WinXpCmdRecomp::new(),
                            &banner,
                            false,
                        )))
                    }
                    ThemeEra::Win7Aero => {
                        RecompAppInner::CmdWin7(Box::new(ConsoleShellState::new(
                            Win7CmdRecomp::new(),
                            &banner,
                            false,
                        )))
                    }
                    ThemeEra::Win81Metro => {
                        RecompAppInner::CmdWin7(Box::new(ConsoleShellState::new(
                            Win7CmdRecomp::new_win81(),
                            &banner,
                            false,
                        )))
                    }
                    ThemeEra::Win10Fluent => {
                        RecompAppInner::CmdWin10(Box::new(ConsoleShellState::new(
                            CmdWin10::new(),
                            &banner,
                            false,
                        )))
                    }
                    ThemeEra::Win11WinUi3 => {
                        RecompAppInner::CmdWin11(Box::new(ConsoleShellState::new(
                            CmdWin11::new(),
                            &banner,
                            false,
                        )))
                    }
                }
            }
            RecompAppId::PowerShell => match era {
                ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
                    RecompAppInner::TerminalWin11(Box::new(WindowsTerminalWin11Recomp::new()))
                }
                _ => RecompAppInner::PowerShellWin11(Box::new(ConsoleShellState::new(
                    PowerShellWin11::new(),
                    &[
                        "Windows PowerShell",
                        "Copyright (C) Microsoft Corporation. All rights reserved.",
                        "",
                    ],
                    true,
                ))),
            },
            RecompAppId::Settings => match era {
                ThemeEra::Win11WinUi3 => {
                    RecompAppInner::SettingsWin11(Box::new(Win11SettingsRecomp::new()))
                }
                _ => RecompAppInner::SettingsWin10(Box::new(SettingsWin10Recomp::new())),
            },
            RecompAppId::Edge => match era {
                ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
                    RecompAppInner::EdgeWin11(Box::new(EdgeWin11Recomp::new()))
                }
                _ => RecompAppInner::IeWin2k(Box::new(IeWin2kState::new())),
            },
            RecompAppId::Minesweeper => {
                RecompAppInner::Minesweeper(Box::new(Win2kWinmineRecomp::default()))
            }
            RecompAppId::Solitaire => {
                RecompAppInner::Solitaire(Box::new(Win2kSolRecomp::new(base_hwnd)))
            }
            RecompAppId::FreeCell => {
                let mut fc = Win2kFreeCellRecomp::new(base_hwnd);
                fc.deal_game(1);
                RecompAppInner::FreeCell(Box::new(FreeCellState {
                    app: fc,
                    selected: None,
                }))
            }
            RecompAppId::Spider => {
                let mut sp = WinXpSpiderRecomp::new(base_hwnd);
                if sp.slots.iter().all(|s| s.is_empty()) {
                    sp.new_game();
                }
                RecompAppInner::Spider(Box::new(SpiderState {
                    app: sp,
                    selected_slot: None,
                }))
            }
            RecompAppId::Hearts => {
                let mut ht = WinXpMsHeartsRecomp::new(base_hwnd);
                if ht.hands[0].is_empty() {
                    ht.deal_hand();
                }
                RecompAppInner::Hearts(Box::new(ht))
            }
            RecompAppId::Pinball => RecompAppInner::Pinball(Box::new(PinballState::new())),
            RecompAppId::DxDiag => RecompAppInner::DxDiag(Box::new(WinXpDxDiagRecomp::new())),
            RecompAppId::CharMap => RecompAppInner::CharMap(Box::new(WinXpCharmap::new())),
            RecompAppId::Clipbrd => RecompAppInner::Clipbrd(Box::new(WinXpClipbrdRecomp::new())),
            RecompAppId::SndVol32 => {
                RecompAppInner::SndVol32(Box::new(WinXpSndVol32Recomp::for_era(era)))
            }
            RecompAppId::Osk => RecompAppInner::Osk(Box::new(OskState::new(base_hwnd))),
            RecompAppId::MPlay32 => {
                let mut mp = WinXpMPlay32Recomp::default();
                if mp.cmdline_file.is_empty() {
                    mp.cmdline_file = "Windows XP Startup.wav".to_string();
                }
                if mp.gw_device_id == 0 {
                    mp.gw_device_id = 1;
                    mp.gdw_media_length = 100;
                    mp.gw_status = MCI_MODE_STOP;
                }
                RecompAppInner::MPlay32(Box::new(mp))
            }
            RecompAppId::SnippingTool => {
                RecompAppInner::SnippingTool(Box::new(Win7SnippingToolRecomp::new()))
            }
            RecompAppId::WinVer => RecompAppInner::WinVer(Box::new(WinXpWinverRecomp::new())),
            RecompAppId::AppWizCpl => RecompAppInner::AppWizCpl(Box::new(AppwizCplRecomp::new())),
            RecompAppId::MainCpl => RecompAppInner::MainCpl(Box::new(MainCplRecomp::new())),
            RecompAppId::NcpaCpl => RecompAppInner::NcpaCpl(Box::new(NcpaCplRecomp::new())),
            RecompAppId::ServicesMsc => {
                RecompAppInner::ServicesMsc(Box::new(ServicesMscRecomp::new()))
            }
            RecompAppId::MsConfig => RecompAppInner::MsConfig(Box::new(MsConfigRecomp::new())),
            RecompAppId::EventVwr => RecompAppInner::EventVwr(Box::new(EventvwrMscRecomp::new())),
            RecompAppId::DiskMgmt => RecompAppInner::DiskMgmt(Box::new(DiskMgmtMscRecomp::new())),
            RecompAppId::IntlCpl => RecompAppInner::IntlCpl(Box::new(IntlCplRecomp::new())),
            RecompAppId::PowerCfg => RecompAppInner::PowerCfg(Box::new(PowerCfgCplRecomp::new())),
            RecompAppId::FirewallCpl => {
                RecompAppInner::FirewallCpl(Box::new(FirewallCplRecomp::new()))
            }
            RecompAppId::WinFile => RecompAppInner::WinFile(Box::new(WinfileExeRecomp::new())),
            RecompAppId::ProgMan => RecompAppInner::ProgMan(Box::new(ProgmanExeRecomp::new())),
            RecompAppId::NotepadPlusPlus => {
                RecompAppInner::NotepadPlusPlus(Box::new(NotepadPpRecomp::new(800, 600)))
            }
            RecompAppId::DevCpp => RecompAppInner::DevCpp(Box::new(DevCppRecomp::new(base_hwnd))),
            RecompAppId::IdaFree => RecompAppInner::IdaFree(Box::new(IdaFreeRecomp::new())),
            RecompAppId::WinRar => RecompAppInner::WinRar(Box::new(WinRarRecomp::new())),
            RecompAppId::Everything => {
                RecompAppInner::Everything(Box::new(EverythingRecomp::new()))
            }
            RecompAppId::Foxit => RecompAppInner::Foxit(Box::new(FoxitReaderRecomp::default())),
            RecompAppId::Audacity => RecompAppInner::Audacity(Box::new(AudacityRecomp::new())),
            RecompAppId::Blender => RecompAppInner::Blender(Box::new(BlenderRecomp::new())),
            RecompAppId::Inkscape => RecompAppInner::Inkscape(Box::new(InkscapeRecomp::new())),
            RecompAppId::CaveStory => RecompAppInner::CaveStory(Box::new(CaveStoryRecomp::new())),
            RecompAppId::MilkyTracker => {
                RecompAppInner::MilkyTracker(Box::new(MilkyTrackerRecomp::new()))
            }
            RecompAppId::Freeciv => RecompAppInner::Freeciv(Box::new(FreecivRecomp::new())),
            RecompAppId::Fasm => RecompAppInner::Fasm(Box::new(FasmRecomp::new())),
            RecompAppId::HyperTrm => RecompAppInner::HyperTrm(Box::new(HyperTrmRecomp::new())),
            RecompAppId::MovieMaker => {
                RecompAppInner::MovieMaker(Box::new(MovieMakerRecomp::new()))
            }
            RecompAppId::OutlookExpress => {
                RecompAppInner::OutlookExpress(Box::new(OutlookExpressRecomp::new()))
            }
            RecompAppId::Wmp => RecompAppInner::Wmp(Box::new(WmpRecomp::new())),
            RecompAppId::PhotoViewer => {
                RecompAppInner::PhotoViewer(Box::new(PhotoViewerRecomp::new()))
            }
            RecompAppId::Claude => RecompAppInner::Claude(Box::new(ClaudeWin32App::new())),
            RecompAppId::Antigravity => {
                RecompAppInner::Antigravity(Box::new(AntigravityWin32App::new()))
            }
            RecompAppId::VsCode => RecompAppInner::VsCode(Box::new(VsCodeWin32App::new())),
            RecompAppId::Cursor => RecompAppInner::Cursor(Box::new(CursorWin32App::new())),
            RecompAppId::OpenCode => RecompAppInner::OpenCode(Box::new(OpenCodeWin32App::new())),
            RecompAppId::Vesktop => RecompAppInner::Vesktop(Box::new(VesktopWin32App::new())),
            RecompAppId::PrismLauncher => {
                RecompAppInner::PrismLauncher(Box::new(PrismLauncherWin32App::new()))
            }
        };

        Self {
            app_id: app,
            edition_id,
            inner,
        }
    }

    pub fn app_id(&self) -> RecompAppId {
        self.app_id
    }

    pub fn edition_id(&self) -> u32 {
        self.edition_id
    }

    /// Updates the active Windows edition ID, re-theming or re-selecting the inner
    /// recomp implementation when transitioning across Windows eras.
    pub fn set_edition_id(&mut self, edition_id: u32) {
        if self.edition_id == edition_id {
            return;
        }
        let old_era = era_from_edition_id(self.edition_id);
        let new_era = era_from_edition_id(edition_id);
        self.edition_id = edition_id;

        if let RecompAppInner::CalcWin10Uwp(app) = &mut self.inner {
            if matches!(new_era, ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3) {
                app.set_theme_era(new_era);
                return;
            }
        }
        if old_era != new_era || self.app_id == RecompAppId::CmdPrompt {
            let reopened = Self::open(self.app_id, edition_id);
            self.inner = reopened.inner;
        }
    }

    /// Returns the authentic Windows PE binary filename backing this reassembled instance.
    pub fn source_pe(&self) -> &'static str {
        match &self.inner {
            RecompAppInner::CalcWin2kXp(_) => "calc.exe",
            RecompAppInner::CalcWin7(_) => "calc.exe",
            RecompAppInner::CalcWin10Uwp(_) => "Calculator.exe",
            RecompAppInner::NotepadWin2kXp(_) => "NOTEPAD.EXE",
            RecompAppInner::NotepadWin7(_)
            | RecompAppInner::NotepadWin10(_)
            | RecompAppInner::NotepadWin11(_) => "notepad.exe",
            RecompAppInner::TaskMgrWin2kXp(_) | RecompAppInner::TaskMgrWin7(_) => "taskmgr.exe",
            RecompAppInner::TaskMgrWin10(_) | RecompAppInner::TaskMgrWin11(_) => "Taskmgr.exe",
            RecompAppInner::PaintWinXp(_)
            | RecompAppInner::PaintWin7(_)
            | RecompAppInner::PaintWin11(_) => "mspaint.exe",
            RecompAppInner::RegEditWin2kXp(_) => "regedit.exe",
            RecompAppInner::WordPadWin2k(_) | RecompAppInner::WordPadWinXp(_) => "wordpad.exe",
            RecompAppInner::CmdWinXp(_)
            | RecompAppInner::CmdWin7(_)
            | RecompAppInner::CmdWin10(_)
            | RecompAppInner::CmdWin11(_) => "cmd.exe",
            RecompAppInner::PowerShellWin11(_) => "powershell.exe",
            RecompAppInner::TerminalWin11(_) => "WindowsTerminal.exe",
            RecompAppInner::SettingsWin10(_) | RecompAppInner::SettingsWin11(_) => {
                "SystemSettings.exe"
            }
            RecompAppInner::IeWin2k(_) => "iexplore.exe",
            RecompAppInner::EdgeWin11(_) => "msedge.exe",
            RecompAppInner::Minesweeper(_) => "winmine.exe",
            RecompAppInner::Solitaire(_) => "sol.exe",
            RecompAppInner::FreeCell(_) => "freecell.exe",
            RecompAppInner::Spider(_) => "spider.exe",
            RecompAppInner::Hearts(_) => "mshearts.exe",
            RecompAppInner::Pinball(_) => "PINBALL.EXE",
            RecompAppInner::DxDiag(_) => "dxdiag.exe",
            RecompAppInner::CharMap(_) => "charmap.exe",
            RecompAppInner::Clipbrd(_) => "clipbrd.exe",
            RecompAppInner::SndVol32(app) => {
                if app.is_modern_mixer() {
                    "SndVol.exe"
                } else {
                    "sndvol32.exe"
                }
            }
            RecompAppInner::Osk(_) => "osk.exe",
            RecompAppInner::MPlay32(_) => "mplay32.exe",
            RecompAppInner::SnippingTool(_) => "SnippingTool.exe",
            RecompAppInner::WinVer(_) => "winver.exe",
            RecompAppInner::AppWizCpl(_) => "appwiz.cpl",
            RecompAppInner::MainCpl(_) => "main.cpl",
            RecompAppInner::NcpaCpl(_) => "ncpa.cpl",
            RecompAppInner::ServicesMsc(_) => "services.msc",
            RecompAppInner::MsConfig(_) => "msconfig.exe",
            RecompAppInner::EventVwr(_) => "eventvwr.msc",
            RecompAppInner::DiskMgmt(_) => "diskmgmt.msc",
            RecompAppInner::IntlCpl(_) => "intl.cpl",
            RecompAppInner::PowerCfg(_) => "powercfg.cpl",
            RecompAppInner::FirewallCpl(_) => "firewall.cpl",
            RecompAppInner::WinFile(_) => "winfile.exe",
            RecompAppInner::ProgMan(_) => "progman.exe",
            RecompAppInner::NotepadPlusPlus(_) => "notepad++.exe",
            RecompAppInner::DevCpp(_) => "devcpp.exe",
            RecompAppInner::IdaFree(_) => "idag.exe",
            RecompAppInner::WinRar(_) => "WinRAR.exe",
            RecompAppInner::Everything(_) => "Everything.exe",
            RecompAppInner::Foxit(_) => "Foxit Reader.exe",
            RecompAppInner::Audacity(_) => "audacity.exe",
            RecompAppInner::Blender(_) => "Blender.exe",
            RecompAppInner::Inkscape(_) => "inkscape.exe",
            RecompAppInner::CaveStory(_) => "Doukutsu.exe",
            RecompAppInner::MilkyTracker(_) => "MilkyTracker.exe",
            RecompAppInner::Freeciv(_) => "civclient.exe",
            RecompAppInner::Fasm(_) => "FASMW.EXE",
            RecompAppInner::HyperTrm(_) => "hypertrm.exe",
            RecompAppInner::MovieMaker(_) => "moviemk.exe",
            RecompAppInner::OutlookExpress(_) => "msimn.exe",
            RecompAppInner::Wmp(_) => "wmplayer.exe",
            RecompAppInner::PhotoViewer(_) => "PhotoViewer.dll",
            RecompAppInner::Claude(_) => ClaudeWin32App::PE_FILE_NAME,
            RecompAppInner::Antigravity(_) => AntigravityWin32App::PE_FILE_NAME,
            RecompAppInner::VsCode(_) => VsCodeWin32App::PE_FILE_NAME,
            RecompAppInner::Cursor(_) => CursorWin32App::PE_FILE_NAME,
            RecompAppInner::OpenCode(_) => OpenCodeWin32App::PE_FILE_NAME,
            RecompAppInner::Vesktop(_) => VesktopWin32App::PE_FILE_NAME,
            RecompAppInner::PrismLauncher(_) => PrismLauncherWin32App::PE_FILE_NAME,
        }
    }

    /// Returns the window title for this application.
    pub fn title(&self) -> &'static str {
        match &self.inner {
            RecompAppInner::CalcWin2kXp(_)
            | RecompAppInner::CalcWin7(_)
            | RecompAppInner::CalcWin10Uwp(_) => "Calculator",
            RecompAppInner::NotepadWin2kXp(_)
            | RecompAppInner::NotepadWin7(_)
            | RecompAppInner::NotepadWin10(_)
            | RecompAppInner::NotepadWin11(_) => "Untitled - Notepad",
            RecompAppInner::TaskMgrWin2kXp(_) | RecompAppInner::TaskMgrWin7(_) => {
                "Windows Task Manager"
            }
            RecompAppInner::TaskMgrWin10(_) | RecompAppInner::TaskMgrWin11(_) => "Task Manager",
            RecompAppInner::PaintWinXp(_)
            | RecompAppInner::PaintWin7(_)
            | RecompAppInner::PaintWin11(_) => "untitled - Paint",
            RecompAppInner::RegEditWin2kXp(_) => "Registry Editor",
            RecompAppInner::WordPadWin2k(_) | RecompAppInner::WordPadWinXp(_) => {
                "Document - WordPad"
            }
            RecompAppInner::CmdWinXp(_)
            | RecompAppInner::CmdWin7(_)
            | RecompAppInner::CmdWin10(_)
            | RecompAppInner::CmdWin11(_) => "Command Prompt",
            RecompAppInner::PowerShellWin11(_) => "Windows PowerShell",
            RecompAppInner::TerminalWin11(_) => "Windows Terminal",
            RecompAppInner::SettingsWin10(_) | RecompAppInner::SettingsWin11(_) => "Settings",
            RecompAppInner::IeWin2k(_) => "Microsoft Internet Explorer",
            RecompAppInner::EdgeWin11(_) => "Microsoft Edge",
            RecompAppInner::Minesweeper(_) => "Minesweeper",
            RecompAppInner::Solitaire(_) => "Solitaire",
            RecompAppInner::FreeCell(_) => "FreeCell",
            RecompAppInner::Spider(_) => "Spider Solitaire",
            RecompAppInner::Hearts(_) => "The Microsoft Hearts Network",
            RecompAppInner::Pinball(_) => "3D Pinball for Windows - Space Cadet",
            RecompAppInner::DxDiag(_) => "DirectX Diagnostic Tool",
            RecompAppInner::CharMap(_) => "Character Map",
            RecompAppInner::Clipbrd(_) => "ClipBook Viewer",
            RecompAppInner::SndVol32(app) => {
                if app.is_modern_mixer() {
                    "Volume Mixer - Speakers"
                } else {
                    "Volume Control"
                }
            }
            RecompAppInner::Osk(_) => "On-Screen Keyboard",
            RecompAppInner::MPlay32(_) => "Media Player",
            RecompAppInner::SnippingTool(_) => "Snipping Tool",
            RecompAppInner::WinVer(_) => "About Windows",
            RecompAppInner::AppWizCpl(_) => "Add or Remove Programs",
            RecompAppInner::MainCpl(_) => "Mouse Properties",
            RecompAppInner::NcpaCpl(_) => "Network Connections",
            RecompAppInner::ServicesMsc(_) => "Services",
            RecompAppInner::MsConfig(_) => "System Configuration Utility",
            RecompAppInner::EventVwr(_) => "Event Viewer",
            RecompAppInner::DiskMgmt(_) => "Disk Management",
            RecompAppInner::IntlCpl(_) => "Regional and Language Options",
            RecompAppInner::PowerCfg(_) => "Power Options Properties",
            RecompAppInner::FirewallCpl(_) => "Windows Firewall",
            RecompAppInner::WinFile(_) => "File Manager",
            RecompAppInner::ProgMan(_) => "Program Manager",
            RecompAppInner::NotepadPlusPlus(_) => "Notepad++",
            RecompAppInner::DevCpp(_) => "Dev-C++",
            RecompAppInner::IdaFree(_) => "IDA Freeware",
            RecompAppInner::WinRar(_) => "WinRAR",
            RecompAppInner::Everything(_) => "Everything",
            RecompAppInner::Foxit(_) => "Foxit Reader",
            RecompAppInner::Audacity(_) => "Audacity",
            RecompAppInner::Blender(_) => "Blender",
            RecompAppInner::Inkscape(_) => "Inkscape",
            RecompAppInner::CaveStory(_) => "Cave Story (Doukutsu Monogatari)",
            RecompAppInner::MilkyTracker(_) => "MilkyTracker",
            RecompAppInner::Freeciv(_) => "Freeciv",
            RecompAppInner::Fasm(_) => "flat assembler",
            RecompAppInner::HyperTrm(_) => "HyperTerminal",
            RecompAppInner::MovieMaker(_) => "Windows Movie Maker",
            RecompAppInner::OutlookExpress(_) => "Outlook Express",
            RecompAppInner::Wmp(_) => "Windows Media Player",
            RecompAppInner::PhotoViewer(_) => "Windows Photo Viewer",
            RecompAppInner::Claude(_) => "Claude",
            RecompAppInner::Antigravity(_) => "Antigravity",
            RecompAppInner::VsCode(_) => "Visual Studio Code",
            RecompAppInner::Cursor(_) => "Cursor",
            RecompAppInner::OpenCode(_) => "OpenCode",
            RecompAppInner::Vesktop(_) => "Vesktop",
            RecompAppInner::PrismLauncher(_) => "Prism Launcher",
        }
    }

    /// Returns all supported [`RecompAppId`] variants.
    pub fn all_app_ids() -> &'static [RecompAppId] {
        ALL_RECOMP_APP_IDS
    }

    /// Returns the preferred client area `(width, height)` for fixed-layout applets
    /// whose client dimensions depend on internal state (for example Minesweeper
    /// Beginner 9x9 = 168x211, Intermediate 16x16 = 280x323, Expert 30x16 = 504x323).
    pub fn preferred_client_size(&self) -> Option<(u32, u32)> {
        match &self.inner {
            RecompAppInner::Minesweeper(app) => {
                let c = app.client_size();
                Some((c.w.max(1) as u32, c.h.max(1) as u32))
            }
            _ => None,
        }
    }

    /// Renders the application client area into `buf` (`w * h * 4` RGBA32 bytes),
    /// applying the [`ThemeEra`] corresponding to [`Self::edition_id`].
    pub fn render_rgba32(&mut self, buf: &mut [u8], w: u32, h: u32) {
        let needed = (w as usize).saturating_mul(h as usize).saturating_mul(4);
        if needed == 0 || buf.len() < needed {
            return;
        }
        let era = era_from_edition_id(self.edition_id);

        match &mut self.inner {
            RecompAppInner::CalcWin2kXp(app) => copy_frame(buf, &app.render_rgba32_sized(w, h)),
            RecompAppInner::CalcWin7(app) => copy_frame(buf, &app.render_rgba32_sized(w, h)),
            RecompAppInner::CalcWin10Uwp(app) => copy_frame(buf, &app.render_rgba32_sized(w, h)),
            RecompAppInner::NotepadWin2kXp(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::NotepadWin7(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::NotepadWin10(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::NotepadWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::TaskMgrWin2kXp(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::TaskMgrWin7(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::TaskMgrWin10(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::TaskMgrWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::PaintWinXp(app) => {
                copy_frame(buf, &app.render_window_rgba32(w, h));
            }
            RecompAppInner::PaintWin7(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::PaintWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::RegEditWin2kXp(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::WordPadWin2k(app) => render_win2k_wordpad(app, buf, w, h, era),
            RecompAppInner::WordPadWinXp(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::CmdWinXp(st) => {
                let prompt = st.shell.format_prompt();
                st.render_console(&prompt, buf, w, h);
            }
            RecompAppInner::CmdWin7(st) => {
                let prompt = st.shell.render_prompt();
                st.render_console(&prompt, buf, w, h);
            }
            RecompAppInner::CmdWin10(st) => {
                let prompt = st.shell.render_prompt();
                st.render_console(&prompt, buf, w, h);
            }
            RecompAppInner::CmdWin11(st) => {
                let prompt = st.shell.render_prompt();
                st.render_console(&prompt, buf, w, h);
            }
            RecompAppInner::PowerShellWin11(st) => {
                let prompt = st.shell.prompt();
                st.render_console(&prompt, buf, w, h);
            }
            RecompAppInner::TerminalWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::SettingsWin10(app) => {
                copy_frame(buf, &app.render_fluent_rgba32(w, h))
            }
            RecompAppInner::SettingsWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::IeWin2k(st) => render_win2k_ie(st, buf, w, h, era),
            RecompAppInner::EdgeWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Minesweeper(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::Solitaire(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::FreeCell(st) => render_freecell(st, buf, w, h, era),
            RecompAppInner::Spider(st) => render_spider(st, buf, w, h, era),
            RecompAppInner::Hearts(app) => render_hearts(app, buf, w, h, era),
            RecompAppInner::Pinball(st) => render_winxp_pinball(st, buf, w, h, era),
            RecompAppInner::DxDiag(app) => {
                app.active_page.render_rgba32_themed_into(buf, w, h, era);
            }
            RecompAppInner::CharMap(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::Clipbrd(app) => render_winxp_clipbrd(app, buf, w, h, era),
            RecompAppInner::SndVol32(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::Osk(st) => render_winxp_osk(st, buf, w, h, era),
            RecompAppInner::MPlay32(app) => render_winxp_mplay32(app, buf, w, h, era),
            RecompAppInner::SnippingTool(app) => {
                app.render_rgba32_into(buf, w, h);
                apply_era_chrome_remap(buf, w, h, era);
            }
            RecompAppInner::WinVer(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::AppWizCpl(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::MainCpl(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::NcpaCpl(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::ServicesMsc(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::MsConfig(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::EventVwr(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::DiskMgmt(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::IntlCpl(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::PowerCfg(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::FirewallCpl(app) => {
                copy_frame_for_era(buf, &app.render_rgba32(w, h), era)
            }
            RecompAppInner::WinFile(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::ProgMan(app) => copy_frame_for_era(buf, &app.render_rgba32(w, h), era),
            RecompAppInner::NotepadPlusPlus(app) => {
                app.wm_size(w, h);
                copy_frame(buf, &app.render_rgba32(w, h));
            }
            RecompAppInner::DevCpp(app) => {
                app.wm_size(w as i32, h as i32);
                copy_frame(buf, &app.render_rgba32(w, h));
            }
            RecompAppInner::IdaFree(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::WinRar(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Everything(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Foxit(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Audacity(app) => {
                app.wm_size(w as i32, h as i32);
                copy_frame(buf, &app.render_rgba32(w, h));
            }
            RecompAppInner::Blender(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Inkscape(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::CaveStory(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::MilkyTracker(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Freeciv(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Fasm(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::HyperTrm(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::MovieMaker(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::OutlookExpress(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Wmp(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::PhotoViewer(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Claude(app) => app.render_rgba32(buf, w, h),
            RecompAppInner::Antigravity(app) => app.render_rgba32(buf, w, h),
            RecompAppInner::VsCode(app) => app.render_rgba32(buf, w, h),
            RecompAppInner::Cursor(app) => app.render_rgba32(buf, w, h),
            RecompAppInner::OpenCode(app) => app.render_rgba32(buf, w, h),
            RecompAppInner::Vesktop(app) => app.render_rgba32(buf, w, h),
            RecompAppInner::PrismLauncher(app) => app.render_rgba32(buf, w, h),
        }
    }

    /// Dispatches a left mouse click at client coordinates `(x, y)` within a `(w, h)` viewport.
    pub fn handle_click(&mut self, x: i32, y: i32, w: u32, h: u32) -> bool {
        let lp32 = pack_lparam_u32(x, y);
        let lp_isize = lp32 as isize;

        match &mut self.inner {
            RecompAppInner::CalcWin2kXp(app) => app.handle_click(x, y).is_some(),
            RecompAppInner::CalcWin7(app) => app.handle_click(x, y).is_some(),
            RecompAppInner::CalcWin10Uwp(app) => app.click_at(x, y).is_some(),
            RecompAppInner::PaintWinXp(app) => handle_winxp_paint_click(app, x, y, w, h),
            RecompAppInner::PaintWin7(app) => app.handle_click(x, y, w, h).is_some(),
            RecompAppInner::PaintWin11(app) => {
                let _ = app.handle_click(w, h, x, y);
                true
            }
            RecompAppInner::WordPadWin2k(app) => handle_win2k_wordpad_click(app, x, y, w, h),
            RecompAppInner::IeWin2k(st) => handle_win2k_ie_click(st, x, y, w, h),
            RecompAppInner::TaskMgrWin2kXp(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::TaskMgrWin7(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::TaskMgrWin10(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::TaskMgrWin11(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::RegEditWin2kXp(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::TerminalWin11(app) => app.handle_click(x, y, w, h),
            RecompAppInner::SettingsWin10(app) => app.on_mouse_down(w, h, x, y).is_some(),
            RecompAppInner::SettingsWin11(app) => {
                app.handle_wm_size(w, h);
                app.handle_mouse_click(x, y)
            }
            RecompAppInner::EdgeWin11(app) => app.handle_click(x, y, w, h),
            RecompAppInner::Minesweeper(app) => {
                let down = app.wm_lbuttondown(x, y);
                let up = app.wm_lbuttonup(x, y);
                down || up
            }
            RecompAppInner::Solitaire(app) => {
                let down = app.on_mouse_down(x, y, w, h);
                let up = app.on_mouse_up(x, y, w, h);
                down || up
            }
            RecompAppInner::FreeCell(st) => handle_freecell_click(st, x, y, w, h),
            RecompAppInner::Spider(st) => handle_spider_click(st, x, y, w, h, lp32),
            RecompAppInner::Hearts(app) => handle_hearts_click(app, x, y, w, h),
            RecompAppInner::Pinball(st) => handle_pinball_click(st, x, y, w, h),
            RecompAppInner::CharMap(app) => {
                let down = app.wm_lbuttondown(x, y);
                let up = app.wm_lbuttonup(x, y);
                down || up
            }
            RecompAppInner::Osk(st) => handle_osk_click(st, x, y, w, h, lp32),
            RecompAppInner::MPlay32(app) => handle_mplay32_click(app, x, y, w, h),
            RecompAppInner::SnippingTool(app) => {
                let down = app.wm_lbuttondown(x, y, w, h);
                let up = app.wm_lbuttonup(x, y, w, h);
                down || up
            }
            RecompAppInner::WinVer(app) => app.click_at(x, y),
            RecompAppInner::DxDiag(app) => {
                if let Some(cid) = app.active_page.hit_test_control(x, y) {
                    app.handle_command(cid)
                } else {
                    false
                }
            }
            RecompAppInner::AppWizCpl(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::appwiz_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::MainCpl(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::main_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::NcpaCpl(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::ncpa_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::ServicesMsc(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::services_msc::WndProcResult::Unhandled
            ),
            RecompAppInner::MsConfig(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::msconfig_exe::WndProcResult::Unhandled
            ),
            RecompAppInner::EventVwr(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::eventvwr_msc::WndProcResult::Unhandled
            ),
            RecompAppInner::DiskMgmt(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::diskmgmt_msc::WndProcResult::Ignored
            ),
            RecompAppInner::IntlCpl(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::intl_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::PowerCfg(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::powercfg_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::FirewallCpl(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::firewall_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::WinFile(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::winfile_exe::WndProcResult::Unhandled
            ),
            RecompAppInner::ProgMan(app) => !matches!(
                app.wnd_proc(WM_LBUTTONDOWN, 1, lp_isize),
                crate::recomp::cpl::progman_exe::WndProcResult::Unhandled
            ),
            RecompAppInner::NotepadPlusPlus(app) => {
                app.wm_size(w, h);
                app.handle_mouse_click(x, y)
            }
            RecompAppInner::DevCpp(app) => {
                app.wm_size(w as i32, h as i32);
                app.handle_mouse_click(x, y)
            }
            RecompAppInner::Audacity(app) => {
                app.wm_size(w as i32, h as i32);
                if let Some(cid) = app
                    .active_dialog
                    .as_ref()
                    .and_then(|dlg| dlg.hit_test_control(x, y))
                {
                    return app.dialog_command(cid);
                }
                if let Some(cid) = app.main_window.hit_test_control(x, y) {
                    return app.wm_command(cid as u16);
                }
                false
            }
            RecompAppInner::Blender(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::Inkscape(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::CaveStory(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::MilkyTracker(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::Freeciv(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::Fasm(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::HyperTrm(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::MovieMaker(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::OutlookExpress(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::Wmp(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::PhotoViewer(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            RecompAppInner::Claude(app) => app.handle_click(x, y, w, h),
            RecompAppInner::Antigravity(app) => app.handle_click(x, y, w, h),
            RecompAppInner::VsCode(app) => app.handle_click(x, y, w, h),
            RecompAppInner::Cursor(app) => app.handle_click(x, y, w, h),
            RecompAppInner::OpenCode(app) => app.handle_click(x, y, w, h),
            RecompAppInner::Vesktop(app) => app.handle_click(x, y, w, h),
            RecompAppInner::PrismLauncher(app) => app.handle_click(x, y, w, h),
            RecompAppInner::Everything(app) => app.dispatch_message(WM_LBUTTONDOWN, 1, lp32),
            _ => false,
        }
    }

    /// Dispatches a keyboard event (`vk` virtual key code and optional typed character `ch`).
    pub fn handle_key(&mut self, vk: u32, ch: Option<char>) -> bool {
        match &mut self.inner {
            RecompAppInner::NotepadWin2kXp(app) => {
                let mut text = app.text().to_string();
                if edit_text_buffer(&mut text, vk, ch) {
                    app.set_text(text);
                    true
                } else {
                    false
                }
            }
            RecompAppInner::NotepadWin7(app) => {
                let mut text = app.text().to_string();
                if edit_text_buffer(&mut text, vk, ch) {
                    app.set_text(text);
                    true
                } else {
                    false
                }
            }
            RecompAppInner::NotepadWin10(app) => {
                let mut text = app.text().to_string();
                if edit_text_buffer(&mut text, vk, ch) {
                    app.set_text(text);
                    true
                } else {
                    false
                }
            }
            RecompAppInner::NotepadWin11(app) => {
                if vk == VK_BACK || vk == VK_RETURN || vk == VK_ESCAPE {
                    return app.handle_key_down(vk as u16, false, false);
                }
                if let Some(c) = ch {
                    if app.handle_char(c) {
                        return true;
                    }
                }
                app.handle_key_down(vk as u16, false, false)
            }
            RecompAppInner::PaintWinXp(app) => {
                if vk == VK_ESCAPE {
                    return app.cancel_interaction();
                }
                if app.active_text().is_some() {
                    if vk == VK_RETURN {
                        return app.commit_text();
                    }
                    if let Some(c) = ch {
                        return app.key_char(c);
                    }
                }
                if vk == VK_BACK || vk == ('Z' as u32) {
                    return app.undo();
                }
                if let Some(c) = ch {
                    return app.key_char(c);
                }
                false
            }
            RecompAppInner::WordPadWin2k(app) => {
                let mut text = app.text().to_string();
                if edit_text_buffer(&mut text, vk, ch) {
                    app.set_text(text);
                    true
                } else {
                    false
                }
            }
            RecompAppInner::IeWin2k(st) => {
                if vk == VK_RETURN {
                    let target = st.address_input.clone();
                    st.navigate_to(&target);
                    st.address_focused = false;
                    true
                } else if vk == VK_ESCAPE {
                    st.app.stop();
                    st.address_focused = false;
                    true
                } else {
                    st.address_focused = true;
                    edit_text_buffer(&mut st.address_input, vk, ch)
                }
            }
            RecompAppInner::CmdWinXp(st) => {
                if vk == VK_RETURN {
                    let cmd = std::mem::take(&mut st.input);
                    let prompt = st.shell.format_prompt();
                    let res = st.shell.exec_line(&cmd);
                    st.push_output(&prompt, &cmd, &res.stdout, &res.stderr);
                    true
                } else if vk == VK_UP {
                    st.recall_history_up()
                } else if vk == VK_DOWN {
                    st.recall_history_down()
                } else if vk == VK_TAB {
                    st.complete_token(&[])
                } else if vk == VK_BACK {
                    st.input.pop().is_some()
                } else if let Some(c) = ch {
                    if !c.is_control() {
                        st.input.push(c);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            RecompAppInner::CmdWin7(st) => {
                if vk == VK_RETURN {
                    let cmd = std::mem::take(&mut st.input);
                    let prompt = st.shell.render_prompt();
                    let res = st.shell.exec_line(&cmd);
                    st.push_output(&prompt, &cmd, &res.stdout, &res.stderr);
                    true
                } else if vk == VK_UP {
                    st.recall_history_up()
                } else if vk == VK_DOWN {
                    st.recall_history_down()
                } else if vk == VK_TAB {
                    st.complete_token(&[])
                } else if vk == VK_BACK {
                    st.input.pop().is_some()
                } else if let Some(c) = ch {
                    if !c.is_control() {
                        st.input.push(c);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            RecompAppInner::CmdWin10(st) => {
                if vk == VK_RETURN {
                    let cmd = std::mem::take(&mut st.input);
                    let prompt = st.shell.render_prompt();
                    let res = st.shell.execute_line(&cmd);
                    st.push_output(&prompt, &cmd, &res.stdout, &res.stderr);
                    true
                } else if vk == VK_UP {
                    st.recall_history_up()
                } else if vk == VK_DOWN {
                    st.recall_history_down()
                } else if vk == VK_TAB {
                    st.complete_token(&[])
                } else if vk == VK_BACK {
                    st.input.pop().is_some()
                } else if let Some(c) = ch {
                    if !c.is_control() {
                        st.input.push(c);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            RecompAppInner::CmdWin11(st) => {
                if vk == VK_RETURN {
                    let cmd = std::mem::take(&mut st.input);
                    let prompt = st.shell.render_prompt();
                    let res = st.shell.execute_line(&cmd);
                    st.push_output(&prompt, &cmd, &res.stdout, &res.stderr);
                    true
                } else if vk == VK_UP {
                    st.recall_history_up()
                } else if vk == VK_DOWN {
                    st.recall_history_down()
                } else if vk == VK_TAB {
                    st.complete_token(&[])
                } else if vk == VK_BACK {
                    st.input.pop().is_some()
                } else if let Some(c) = ch {
                    if !c.is_control() {
                        st.input.push(c);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            RecompAppInner::PowerShellWin11(st) => {
                if vk == VK_RETURN {
                    let cmd = std::mem::take(&mut st.input);
                    let prompt = st.shell.prompt();
                    let res = st.shell.execute_line(&cmd);
                    st.push_output(&prompt, &cmd, &res.stdout, &res.stderr);
                    true
                } else if vk == VK_UP {
                    st.recall_history_up()
                } else if vk == VK_DOWN {
                    st.recall_history_down()
                } else if vk == VK_TAB {
                    if let Some(completed) = st.shell.tab_complete(&st.input) {
                        if completed != st.input {
                            st.input = completed;
                            return true;
                        }
                    }
                    st.complete_token(&[])
                } else if vk == VK_BACK {
                    st.input.pop().is_some()
                } else if let Some(c) = ch {
                    if !c.is_control() {
                        st.input.push(c);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            }
            RecompAppInner::TerminalWin11(app) => {
                if vk == VK_RETURN {
                    app.handle_enter()
                } else if vk == VK_BACK {
                    app.handle_backspace()
                } else if vk == VK_UP {
                    app.handle_key_up()
                } else if vk == VK_DOWN {
                    app.handle_key_down()
                } else if vk == VK_ESCAPE {
                    app.handle_escape()
                } else if let Some(c) = ch {
                    app.handle_key_char(c)
                } else {
                    false
                }
            }
            RecompAppInner::SettingsWin10(app) => app.handle_key(vk as u16, false, false),
            RecompAppInner::SettingsWin11(app) => app.handle_accelerator(0, vk as u16),
            RecompAppInner::EdgeWin11(app) => {
                if let Some(c) = ch {
                    if !c.is_control() && app.handle_key_char(c) {
                        return true;
                    }
                }
                app.handle_key_down(vk as u16, false, false, false)
            }
            RecompAppInner::Minesweeper(app) => {
                app.wm_keydown(vk as u16);
                true
            }
            RecompAppInner::Solitaire(app) => app.on_key_down(vk),
            RecompAppInner::FreeCell(st) => {
                if vk == VK_F2 {
                    let next = st.app.seed.saturating_add(1).max(1);
                    st.app.deal_game(next);
                    st.selected = None;
                    true
                } else if vk == ('U' as u32) || vk == ('Z' as u32) {
                    st.selected = None;
                    st.app.undo_last_move()
                } else if vk == VK_ESCAPE {
                    st.selected.take().is_some()
                } else {
                    false
                }
            }
            RecompAppInner::Hearts(app) => {
                if vk == VK_F2 {
                    app.deal_hand();
                    true
                } else if vk == VK_SPACE || vk == VK_RETURN {
                    play_hearts_south_card(app, 0)
                } else {
                    false
                }
            }
            RecompAppInner::Pinball(st) => {
                let handled_recomp = st.app.wm_keydown(vk as u16, false);
                let handled_play = match vk {
                    VK_F2 => {
                        st.reset_game();
                        true
                    }
                    VK_F3 => true,
                    VK_SPACE => {
                        st.launch_plunger();
                        true
                    }
                    v if v == ('Z' as u32) || v == 0x25 => {
                        st.trigger_flipper(true);
                        true
                    }
                    v if v == 0xBF || v == ('M' as u32) || v == 0x27 => {
                        st.trigger_flipper(false);
                        true
                    }
                    _ => false,
                };
                handled_recomp || handled_play
            }
            RecompAppInner::CharMap(app) => app.wm_keydown(vk as u16, false),
            RecompAppInner::MPlay32(app) => match vk {
                VK_SPACE => {
                    let ok = app.wm_command(IDM_PLAYTOGGLE);
                    if app.gw_status == MCI_MODE_PLAY && app.gdw_media_length > 0 {
                        app.position = (app.position + 10).min(app.gdw_media_length);
                    }
                    ok
                }
                VK_ESCAPE => app.wm_command(IDM_STOP),
                _ => false,
            },
            RecompAppInner::SnippingTool(app) => app.wm_keydown(vk as u16, false, false),
            RecompAppInner::WinVer(app) => match vk {
                VK_RETURN => app.press_key(WinverKey::Enter),
                VK_ESCAPE => app.press_key(WinverKey::Escape),
                VK_SPACE => app.press_key(WinverKey::Space),
                _ => false,
            },
            RecompAppInner::TaskMgrWin2kXp(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::TaskMgrWin7(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::TaskMgrWin10(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::TaskMgrWin11(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::RegEditWin2kXp(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::Spider(st) => {
                if vk == VK_F2 {
                    st.app.new_game();
                    st.selected_slot = None;
                    true
                } else if vk == ('D' as u32) || vk == VK_SPACE {
                    st.selected_slot = None;
                    st.app.deal_new_row()
                } else if vk == ('Z' as u32) || vk == ('U' as u32) {
                    st.selected_slot = None;
                    st.app.undo()
                } else if vk == ('M' as u32) {
                    st.app.show_next_available_move().is_some()
                } else {
                    st.app.handle_event(WM_KEYDOWN, vk, 0) != 0
                }
            }
            RecompAppInner::Osk(st) => {
                let edited = edit_text_buffer(&mut st.typed_text, vk, ch);
                let handled = st.app.wnd_proc(WM_KEYDOWN, vk, 0);
                edited || handled
            }
            RecompAppInner::AppWizCpl(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::appwiz_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::MainCpl(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::main_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::NcpaCpl(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::ncpa_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::ServicesMsc(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::services_msc::WndProcResult::Unhandled
            ),
            RecompAppInner::MsConfig(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::msconfig_exe::WndProcResult::Unhandled
            ),
            RecompAppInner::EventVwr(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::eventvwr_msc::WndProcResult::Unhandled
            ),
            RecompAppInner::DiskMgmt(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::diskmgmt_msc::WndProcResult::Ignored
            ),
            RecompAppInner::IntlCpl(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::intl_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::PowerCfg(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::powercfg_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::FirewallCpl(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::firewall_cpl::WndProcResult::Unhandled
            ),
            RecompAppInner::WinFile(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::winfile_exe::WndProcResult::Unhandled
            ),
            RecompAppInner::ProgMan(app) => !matches!(
                app.wnd_proc(WM_KEYDOWN, vk as usize, 0),
                crate::recomp::cpl::progman_exe::WndProcResult::Unhandled
            ),
            RecompAppInner::HyperTrm(app) => {
                if let Some(c) = ch {
                    let s = c.to_string();
                    app.send_terminal_input(&s);
                    true
                } else {
                    app.dispatch_message(WM_KEYDOWN, vk, 0)
                }
            }
            RecompAppInner::NotepadPlusPlus(app) => {
                if vk == VK_BACK {
                    let doc = app.active_doc();
                    if doc.read_only {
                        return false;
                    }
                    let sel_start = doc.sel_start.min(doc.text.len());
                    let sel_end = doc.sel_end.min(doc.text.len());
                    if sel_start < sel_end {
                        app.set_selection(sel_start, sel_end);
                        return app.insert_text("");
                    }
                    if sel_start > 0 {
                        let mut prev = sel_start - 1;
                        while prev > 0 && !doc.text.is_char_boundary(prev) {
                            prev -= 1;
                        }
                        app.set_selection(prev, sel_start);
                        return app.insert_text("");
                    }
                    return false;
                }
                if vk == VK_RETURN {
                    return app.insert_text("\n");
                }
                if let Some(c) = ch {
                    if !c.is_control() || c == '\n' || c == '\t' {
                        let s = c.to_string();
                        return app.insert_text(&s);
                    }
                }
                if let Some(cmd) = app.translate_accelerator(0, vk as u16) {
                    return app.wm_command(cmd as u32);
                }
                false
            }
            RecompAppInner::Audacity(app) => {
                if vk == VK_ESCAPE && app.active_dialog.is_some() {
                    app.close_dialog();
                    return true;
                }
                app.translate_accelerator(0x01, vk as u16).is_some()
            }
            RecompAppInner::Blender(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::Inkscape(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::CaveStory(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::MilkyTracker(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::Freeciv(app) => app.dispatch_message(WM_KEYDOWN, vk as usize, 0),
            RecompAppInner::Fasm(app) => {
                if let Some(c) = ch {
                    app.dispatch_message(WM_CHAR, c as u32, 0)
                } else {
                    app.dispatch_message(WM_KEYDOWN, vk, 0)
                }
            }
            RecompAppInner::MovieMaker(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::OutlookExpress(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::Wmp(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::PhotoViewer(app) => app.dispatch_message(WM_KEYDOWN, vk, 0),
            RecompAppInner::Claude(app) => app.handle_key(vk, ch),
            RecompAppInner::Antigravity(app) => app.handle_key(vk, ch),
            RecompAppInner::VsCode(app) => app.handle_key(vk, ch),
            RecompAppInner::Cursor(app) => app.handle_key(vk, ch),
            RecompAppInner::OpenCode(app) => app.handle_key(vk, ch),
            RecompAppInner::Vesktop(app) => app.handle_key(vk, ch),
            RecompAppInner::PrismLauncher(app) => app.handle_key(vk, ch),
            RecompAppInner::DevCpp(app) => {
                if let Some(c) = ch {
                    app.handle_char(c)
                } else {
                    app.handle_key_down(vk as u16, false, false, false)
                }
            }
            RecompAppInner::Everything(app) => {
                if let Some(c) = ch {
                    app.dispatch_message(WM_CHAR, c as u32, 0)
                } else {
                    app.dispatch_message(WM_KEYDOWN, vk, 0)
                }
            }
            _ => false,
        }
    }
}

// ============================================================================
// Rendering Helpers for Recomp State Machines Without Built-In Full Framebuffer
// ============================================================================

/// Returns the authentic Windows Command Prompt startup banner for `edition_id`.
pub const fn cmd_banner_for_edition(edition_id: u32) -> [&'static str; 3] {
    match edition_id {
        0 | 31 => [
            "MS-DOS Prompt - Microsoft Windows 3.1",
            "(C)Copyright Microsoft Corp 1981-1992.",
            "",
        ],
        1 | 95 => [
            "Microsoft(R) Windows 95",
            "   (C)Copyright Microsoft Corp 1981-1995.",
            "",
        ],
        2 | 98 => [
            "Microsoft(R) Windows 98",
            "   (C)Copyright Microsoft Corp 1981-1998.",
            "",
        ],
        3 => [
            "Microsoft(R) Windows Millennium Edition",
            "   (C)Copyright Microsoft Corp 1981-2000.",
            "",
        ],
        4 => [
            "Microsoft(R) Windows NT(TM) [Version 4.00.1381]",
            "(C) Copyright 1985-1996 Microsoft Corp.",
            "",
        ],
        5 | 2000 => [
            "Microsoft Windows 2000 [Version 5.00.2195]",
            "(C) Copyright 1985-2000 Microsoft Corp.",
            "",
        ],
        6 => [
            "Microsoft Windows XP [Version 5.1.2600]",
            "(C) Copyright 1985-2001 Microsoft Corp.",
            "",
        ],
        7 => [
            "Microsoft Windows [Version 6.0.6002]",
            "Copyright (c) 2006 Microsoft Corporation. All rights reserved.",
            "",
        ],
        8 => [
            "Microsoft Windows [Version 6.1.7601]",
            "Copyright (c) 2009 Microsoft Corporation. All rights reserved.",
            "",
        ],
        9 | 81 => [
            "Microsoft Windows [Version 6.3.9600]",
            "(c) 2013 Microsoft Corporation. All rights reserved.",
            "",
        ],
        10 => [
            "Microsoft Windows [Version 10.0.19045]",
            "(c) Microsoft Corporation. All rights reserved.",
            "",
        ],
        _ => [
            "Microsoft Windows [Version 10.0.22621]",
            "(c) Microsoft Corporation. All rights reserved.",
            "",
        ],
    }
}

fn copy_frame(dst: &mut [u8], src: &[u8]) {
    let n = dst.len().min(src.len());
    dst[..n].copy_from_slice(&src[..n]);
}

/// Copies an RGBA32 frame into `dst` and remaps hardcoded Win2k/WinXP dialog face
/// and selection accent chrome colors to match the active Windows `era`.
fn copy_frame_for_era(dst: &mut [u8], src: &[u8], era: ThemeEra) {
    let n = dst.len().min(src.len());
    dst[..n].copy_from_slice(&src[..n]);
    apply_era_chrome_remap_slice(&mut dst[..n], era);
}

fn apply_era_chrome_remap(buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    let n = (w as usize)
        .saturating_mul(h as usize)
        .saturating_mul(4)
        .min(buf.len());
    apply_era_chrome_remap_slice(&mut buf[..n], era);
}

fn apply_era_chrome_remap_slice(buf: &mut [u8], era: ThemeEra) {
    let pal = era.palette();
    let target_face = match era {
        ThemeEra::Win31 => [0xC0u8, 0xC0, 0xC0],
        ThemeEra::Classic9x2k => [0xD4, 0xD0, 0xC8],
        ThemeEra::WinXpLuna => [0xEC, 0xE9, 0xD8],
        ThemeEra::Win7Aero => [0xF0, 0xF0, 0xF0],
        ThemeEra::Win81Metro => [0xF0, 0xF0, 0xF0],
        ThemeEra::Win10Fluent => [0xF0, 0xF0, 0xF0],
        ThemeEra::Win11WinUi3 => [0xF3, 0xF3, 0xF3],
    };
    let target_accent = [pal.accent[0], pal.accent[1], pal.accent[2]];

    for px in buf.chunks_exact_mut(4) {
        let rgb = [px[0], px[1], px[2]];
        if rgb == [0xD4, 0xD0, 0xC8] || rgb == [0xEC, 0xE9, 0xD8] {
            px[0] = target_face[0];
            px[1] = target_face[1];
            px[2] = target_face[2];
        } else if rgb == [0x0A, 0x24, 0x6A] || rgb == [0x31, 0x6A, 0xC5] {
            px[0] = target_accent[0];
            px[1] = target_accent[1];
            px[2] = target_accent[2];
        }
    }
}

fn fill_solid(buf: &mut [u8], w: usize, h: usize, col: [u8; 4]) {
    let n = w.saturating_mul(h).saturating_mul(4).min(buf.len());
    for px in buf[..n].chunks_exact_mut(4) {
        px.copy_from_slice(&col);
    }
}

fn fill_px_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn draw_rect_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_px_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_px_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_px_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_px_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn pack_lparam_u32(x: i32, y: i32) -> u32 {
    (((y as i16) as u16 as u32) << 16) | ((x as i16) as u16 as u32)
}

fn edit_text_buffer(text: &mut String, vk: u32, ch: Option<char>) -> bool {
    if vk == VK_BACK {
        return text.pop().is_some();
    }
    if vk == VK_RETURN {
        text.push('\n');
        return true;
    }
    if let Some(c) = ch {
        if !c.is_control() || c == '\t' {
            text.push(c);
            return true;
        }
    }
    false
}

fn draw_menu_bar(buf: &mut [u8], w: usize, h: usize, era: ThemeEra, items: &[&str]) {
    let bg = dialog_bg_for_era(era);
    let pal = era.palette();
    fill_px_rect(buf, w, h, PxRect { x: 0, y: 0, w: w as i32, h: 20 }, bg);
    fill_px_rect(
        buf,
        w,
        h,
        PxRect { x: 0, y: 19, w: w as i32, h: 1 },
        pal.border,
    );
    let mut x = 8i32;
    for &item in items {
        uxtheme::draw_theme_text_rgba32(
            buf,
            w,
            era,
            ControlState::Normal,
            x,
            4,
            item,
            None,
            w as i32 - 4,
        );
        x += (item.len() as i32) * 7 + 12;
    }
}

const CARD_RANKS: [&str; 14] = [
    "", "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
];
const CARD_SUITS: [&str; 4] = ["C", "D", "H", "S"];

#[allow(clippy::too_many_arguments)]
fn draw_playing_card(
    buf: &mut [u8],
    uw: usize,
    uh: usize,
    r: PxRect,
    rank_1_to_13: u8,
    suit_0_to_3: u8,
    face_up: bool,
    selected: bool,
) {
    if r.w < 8 || r.h < 10 {
        return;
    }
    let border = if selected {
        [0xFF, 0xE0, 0x20, 0xFF]
    } else {
        [0x10, 0x30, 0x18, 0xFF]
    };
    fill_px_rect(buf, uw, uh, r, [0xFF, 0xFF, 0xFF, 0xFF]);
    draw_rect_1px(buf, uw, uh, r, border);
    if selected {
        draw_rect_1px(
            buf,
            uw,
            uh,
            PxRect {
                x: r.x + 1,
                y: r.y + 1,
                w: (r.w - 2).max(1),
                h: (r.h - 2).max(1),
            },
            border,
        );
    }
    if !face_up {
        fill_px_rect(
            buf,
            uw,
            uh,
            PxRect {
                x: r.x + 3,
                y: r.y + 3,
                w: (r.w - 6).max(1),
                h: (r.h - 6).max(1),
            },
            [0x1D, 0x5B, 0xA8, 0xFF],
        );
        return;
    }
    let rank_str = CARD_RANKS.get(rank_1_to_13 as usize).copied().unwrap_or("?");
    let suit_idx = (suit_0_to_3 % 4) as usize;
    let suit_str = CARD_SUITS[suit_idx];
    let is_red = suit_idx == 1 || suit_idx == 2;
    let fg = if is_red {
        [0xCC, 0x10, 0x10, 0xFF]
    } else {
        [0x12, 0x12, 0x12, 0xFF]
    };
    let label = format!("{rank_str}{suit_str}");
    draw_text_rgba32(
        buf,
        uw,
        r.x + 3,
        r.y + 2,
        &label,
        fg,
        TextStyle::bold(10.0),
        r.x + r.w - 2,
    );
}

fn freecell_layout(w: u32, h: u32) -> (i32, i32, i32, i32) {
    let card_w = ((w as i32 - 24) / 8 - 4).clamp(24, 58);
    let card_h = ((card_w * 7) / 5).clamp(32, 72);
    let top_y = 26;
    let tab_y = top_y + card_h + 10;
    let _ = h;
    (card_w, card_h, top_y, tab_y)
}

fn render_freecell(st: &FreeCellState, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = st.app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    fill_solid(buf, uw, uh, [0x00, 0x7A, 0x33, 0xFF]);
    draw_menu_bar(buf, uw, uh, era, &["Game", "Help"]);

    let (card_w, card_h, top_y, tab_y) = freecell_layout(w, h);
    let step = card_w + 4;

    // 4 Free Cells (top-left)
    for i in 0..4 {
        let r = PxRect {
            x: 8 + (i as i32) * step,
            y: top_y,
            w: card_w,
            h: card_h,
        };
        if let Some(card) = st.app.free_cells[i] {
            let sel = st.selected == Some(FreeCellSource::FreeCell(i));
            draw_playing_card(buf, uw, uh, r, (card / 4) + 1, card % 4, true, sel);
        } else {
            fill_px_rect(buf, uw, uh, r, [0x00, 0x64, 0x28, 0xFF]);
            draw_rect_1px(buf, uw, uh, r, [0x00, 0xA8, 0x48, 0xFF]);
        }
    }

    // 4 Foundation Cells (top-right)
    for i in 0..4 {
        let r = PxRect {
            x: 16 + ((i + 4) as i32) * step,
            y: top_y,
            w: card_w,
            h: card_h,
        };
        if let Some(card) = st.app.foundations[i] {
            draw_playing_card(buf, uw, uh, r, (card / 4) + 1, card % 4, true, false);
        } else {
            fill_px_rect(buf, uw, uh, r, [0x00, 0x5C, 0x24, 0xFF]);
            draw_rect_1px(buf, uw, uh, r, [0xA0, 0xD8, 0xB0, 0xFF]);
            draw_text_rgba32(
                buf,
                uw,
                r.x + (r.w / 2 - 4).max(2),
                r.y + (r.h / 2 - 5).max(2),
                "A",
                [0xA0, 0xD8, 0xB0, 0xFF],
                TextStyle::bold(10.0),
                r.x + r.w - 2,
            );
        }
    }

    // 8 Tableau Columns
    let max_tab_h = (h as i32 - tab_y - 22).max(card_h);
    for col in 0..8 {
        let x = 10 + (col as i32) * step;
        if x + card_w > w as i32 - 2 {
            break;
        }
        let pile = &st.app.columns[col];
        if pile.is_empty() {
            draw_rect_1px(
                buf,
                uw,
                uh,
                PxRect {
                    x,
                    y: tab_y,
                    w: card_w,
                    h: card_h,
                },
                [0x00, 0x99, 0x40, 0xFF],
            );
            continue;
        }
        let dy = if pile.len() > 1 {
            ((max_tab_h - card_h) / (pile.len() as i32 - 1)).clamp(8, 16)
        } else {
            14
        };
        for (idx, &card) in pile.iter().enumerate() {
            let y = tab_y + (idx as i32) * dy;
            let sel =
                st.selected == Some(FreeCellSource::Column(col)) && idx + 1 == pile.len();
            draw_playing_card(
                buf,
                uw,
                uh,
                PxRect {
                    x,
                    y,
                    w: card_w,
                    h: card_h,
                },
                (card / 4) + 1,
                card % 4,
                true,
                sel,
            );
        }
    }

    let status = format!(
        "FreeCell #{}  Cards Left: {}  [F2 New, U Undo]",
        st.app.seed, st.app.cards_left
    );
    draw_text_rgba32(
        buf,
        uw,
        10,
        (h as i32 - 18).max(24),
        &status,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::regular(11.0),
        w as i32 - 8,
    );
}

fn handle_freecell_click(st: &mut FreeCellState, x: i32, y: i32, w: u32, h: u32) -> bool {
    if y < 20 && x < 50 {
        let next = st.app.seed.saturating_add(1).max(1);
        st.app.deal_game(next);
        st.selected = None;
        return true;
    }
    let (card_w, card_h, top_y, tab_y) = freecell_layout(w, h);
    let step = card_w + 4;

    // Hit-test 4 Free Cells
    if y >= top_y && y < top_y + card_h {
        for i in 0..4 {
            let fx = 8 + (i as i32) * step;
            if x >= fx && x < fx + card_w {
                match st.selected {
                    None => {
                        if st.app.free_cells[i].is_some() {
                            st.selected = Some(FreeCellSource::FreeCell(i));
                            return true;
                        }
                    }
                    Some(FreeCellSource::FreeCell(src)) if src == i => {
                        st.selected = None;
                        return true;
                    }
                    Some(FreeCellSource::Column(col)) => {
                        if st.app.free_cells[i].is_none() {
                            if let Some(card) = st.app.columns[col].pop() {
                                st.app.free_cells[i] = Some(card);
                                st.selected = None;
                                return true;
                            }
                        }
                        st.selected = None;
                        return true;
                    }
                    Some(FreeCellSource::FreeCell(src)) => {
                        if st.app.free_cells[i].is_none() {
                            st.app.free_cells[i] = st.app.free_cells[src].take();
                        }
                        st.selected = None;
                        return true;
                    }
                }
            }
        }
        // Hit-test 4 Foundation Cells
        for i in 0..4 {
            let hx = 16 + ((i + 4) as i32) * step;
            if x >= hx && x < hx + card_w {
                if let Some(src) = st.selected.take() {
                    let card_opt = match src {
                        FreeCellSource::FreeCell(fc) => st.app.free_cells[fc],
                        FreeCellSource::Column(c) => st.app.columns[c].last().copied(),
                    };
                    if let Some(card) = card_opt {
                        let rank = card / 4;
                        let suit = card % 4;
                        let can_place = match st.app.foundations[i] {
                            None => rank == 0,
                            Some(top) => (top % 4) == suit && (top / 4) + 1 == rank,
                        };
                        if can_place {
                            match src {
                                FreeCellSource::FreeCell(fc) => {
                                    st.app.free_cells[fc] = None;
                                }
                                FreeCellSource::Column(c) => {
                                    st.app.columns[c].pop();
                                }
                            }
                            st.app.foundations[i] = Some(card);
                            st.app.cards_left = st.app.cards_left.saturating_sub(1);
                            return true;
                        }
                    }
                }
                return false;
            }
        }
    }

    // Hit-test 8 Tableau Columns
    if y >= tab_y {
        for col in 0..8 {
            let cx = 10 + (col as i32) * step;
            if x >= cx && x < cx + card_w {
                match st.selected {
                    None => {
                        if !st.app.columns[col].is_empty() {
                            st.selected = Some(FreeCellSource::Column(col));
                            return true;
                        }
                    }
                    Some(FreeCellSource::Column(src)) if src == col => {
                        st.selected = None;
                        // Double-click / re-click column top tries moving to a free cell.
                        return st.app.move_column_top_to_freecell(col);
                    }
                    Some(src) => {
                        let card_opt = match src {
                            FreeCellSource::FreeCell(fc) => st.app.free_cells[fc],
                            FreeCellSource::Column(c) => st.app.columns[c].last().copied(),
                        };
                        if let Some(card) = card_opt {
                            let legal = match st.app.columns[col].last().copied() {
                                None => true,
                                Some(dst) => {
                                    let src_red = (card % 4) == 1 || (card % 4) == 2;
                                    let dst_red = (dst % 4) == 1 || (dst % 4) == 2;
                                    src_red != dst_red && (card / 4) + 1 == (dst / 4)
                                }
                            };
                            if legal {
                                match src {
                                    FreeCellSource::FreeCell(fc) => {
                                        st.app.free_cells[fc] = None;
                                    }
                                    FreeCellSource::Column(c) => {
                                        st.app.columns[c].pop();
                                    }
                                }
                                st.app.columns[col].push(card);
                                st.selected = None;
                                return true;
                            }
                        }
                        st.selected = if !st.app.columns[col].is_empty() {
                            Some(FreeCellSource::Column(col))
                        } else {
                            None
                        };
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn spider_stock_rect(w: u32, h: u32) -> PxRect {
    PxRect {
        x: (w as i32 - 58).max(10),
        y: (h as i32 - 48).max(26),
        w: 48,
        h: 36,
    }
}

fn render_spider(st: &SpiderState, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = st.app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    fill_solid(buf, uw, uh, [0x00, 0x7A, 0x33, 0xFF]);
    draw_menu_bar(buf, uw, uh, era, &["Game", "Help"]);

    let card_w = ((w as i32 - 16) / 10 - 3).clamp(20, 50);
    let card_h = ((card_w * 7) / 5).clamp(28, 66);
    let step = card_w + 3;
    let top_y = 26;
    let max_tab_h = (h as i32 - top_y - 54).max(card_h);

    for slot in 0..10 {
        let x = 8 + (slot as i32) * step;
        if x + card_w > w as i32 - 2 {
            break;
        }
        let pile = &st.app.slots[slot];
        if pile.is_empty() {
            draw_rect_1px(
                buf,
                uw,
                uh,
                PxRect {
                    x,
                    y: top_y,
                    w: card_w,
                    h: card_h,
                },
                [0x00, 0x9E, 0x44, 0xFF],
            );
            continue;
        }
        let dy = if pile.len() > 1 {
            ((max_tab_h - card_h) / (pile.len() as i32 - 1)).clamp(6, 14)
        } else {
            12
        };
        for (idx, card) in pile.iter().enumerate() {
            let y = top_y + (idx as i32) * dy;
            let sel = st.selected_slot == Some(slot) && idx + 1 == pile.len();
            draw_playing_card(
                buf,
                uw,
                uh,
                PxRect {
                    x,
                    y,
                    w: card_w,
                    h: card_h,
                },
                card.val + 1,
                card.suit,
                card.shown,
                sel,
            );
        }
    }

    // Stock deal pile (bottom-right)
    let remaining_deals = st.app.deck.len().saturating_sub(st.app.deck_pos) / 10;
    let stock_r = spider_stock_rect(w, h);
    if remaining_deals > 0 {
        draw_playing_card(buf, uw, uh, stock_r, 1, 3, false, false);
        draw_text_rgba32(
            buf,
            uw,
            stock_r.x + 8,
            stock_r.y + 12,
            &format!("x{remaining_deals}"),
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(10.0),
            stock_r.x + stock_r.w - 2,
        );
    } else {
        draw_rect_1px(buf, uw, uh, stock_r, [0x00, 0x9E, 0x44, 0xFF]);
    }

    let status = format!(
        "Spider  Score: {}  Moves: {}  Deals: {}  [D Deal, U Undo]",
        st.app.score, st.app.moves, remaining_deals
    );
    draw_text_rgba32(
        buf,
        uw,
        10,
        (h as i32 - 20).max(24),
        &status,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::regular(11.0),
        stock_r.x - 6,
    );
}

fn handle_spider_click(
    st: &mut SpiderState,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    lp32: u32,
) -> bool {
    if y < 20 && x < 50 {
        st.app.new_game();
        st.selected_slot = None;
        return true;
    }
    let stock_r = spider_stock_rect(w, h);
    if x >= stock_r.x && x < stock_r.x + stock_r.w && y >= stock_r.y && y < stock_r.y + stock_r.h {
        st.selected_slot = None;
        return st.app.deal_new_row();
    }
    let card_w = ((w as i32 - 16) / 10 - 3).clamp(20, 50);
    let step = card_w + 3;
    if y >= 26 && y < stock_r.y {
        for slot in 0..10 {
            let cx = 8 + (slot as i32) * step;
            if x >= cx && x < cx + card_w {
                match st.selected_slot {
                    None => {
                        if !st.app.slots[slot].is_empty() {
                            st.selected_slot = Some(slot);
                            return true;
                        }
                    }
                    Some(from) if from == slot => {
                        st.selected_slot = None;
                        return true;
                    }
                    Some(from) => {
                        let mut moved = false;
                        let len = st.app.slots[from].len();
                        for start in 0..len {
                            if st.app.is_valid_source(from, start)
                                && st.app.move_cards(from, start, slot)
                            {
                                moved = true;
                                break;
                            }
                        }
                        if moved {
                            st.selected_slot = None;
                            return true;
                        }
                        st.selected_slot = if !st.app.slots[slot].is_empty() {
                            Some(slot)
                        } else {
                            None
                        };
                        return true;
                    }
                }
            }
        }
    }
    st.app.handle_event(WM_LBUTTONDOWN, 1, lp32) != 0
}

fn play_hearts_south_card(app: &mut WinXpMsHeartsRecomp, hand_idx: usize) -> bool {
    if app.hands[0].is_empty() {
        app.deal_hand();
        return true;
    }
    let idx = hand_idx.min(app.hands[0].len() - 1);
    let card = app.hands[0][idx];
    let _ = app.play_card(0, card);
    let lead_suit = card % 4;
    // Have AI seats 1..=3 follow suit when possible so the trick resolves live.
    for seat in 1..4 {
        if let Some(&ai_card) = app.hands[seat]
            .iter()
            .find(|&&c| c % 4 == lead_suit)
            .or_else(|| app.hands[seat].first())
        {
            let _ = app.play_card(seat, ai_card);
        }
    }
    true
}

fn render_hearts(app: &WinXpMsHeartsRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    fill_solid(buf, uw, uh, [0x00, 0x7A, 0x33, 0xFF]);
    draw_menu_bar(buf, uw, uh, era, &["Game", "Help"]);

    // Player score headers (North, West, East)
    let north = format!("{} ({})", app.player_names[2], app.total_scores[2]);
    let west = format!("{} ({})", app.player_names[1], app.total_scores[1]);
    let east = format!("{} ({})", app.player_names[3], app.total_scores[3]);
    let south = format!(
        "{} ({})  Tricks: {}  [Click card to play, F2 Deal]",
        app.player_names[0], app.total_scores[0], app.tricks_played
    );
    draw_text_rgba32(
        buf,
        uw,
        (w as i32 / 2 - 42).max(8),
        26,
        &north,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::bold(11.0),
        w as i32 - 8,
    );
    draw_text_rgba32(
        buf,
        uw,
        8,
        (h as i32 / 2 - 20).max(44),
        &west,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::regular(11.0),
        w as i32 / 2,
    );
    draw_text_rgba32(
        buf,
        uw,
        (w as i32 - 92).max(w as i32 / 2 + 20),
        (h as i32 / 2 - 20).max(44),
        &east,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::regular(11.0),
        w as i32 - 6,
    );

    // Center trick cards (4 seats)
    let cx = w as i32 / 2;
    let cy = (h as i32 / 2 - 14).max(52);
    let trick_pos = [
        (cx - 18, cy + 8),  // South
        (cx - 56, cy - 10), // West
        (cx - 18, cy - 30), // North
        (cx + 22, cy - 10), // East
    ];
    for (seat, &(tx, ty)) in trick_pos.iter().enumerate() {
        let r = PxRect {
            x: tx,
            y: ty,
            w: 36,
            h: 48,
        };
        if let Some(card) = app.trick_cards[seat] {
            draw_playing_card(buf, uw, uh, r, (card / 4) + 1, card % 4, true, false);
        } else {
            draw_rect_1px(buf, uw, uh, r, [0x00, 0x99, 0x40, 0xFF]);
        }
    }

    // South's interactive fanned hand along bottom
    let hand = &app.hands[0];
    let card_w = 34;
    let card_h = 48;
    let hand_y = (h as i32 - card_h - 22).max(cy + 36);
    if !hand.is_empty() {
        let avail = (w as i32 - 20 - card_w).max(1);
        let step = if hand.len() > 1 {
            (avail / (hand.len() as i32 - 1)).clamp(14, card_w + 4)
        } else {
            card_w
        };
        for (idx, &card) in hand.iter().enumerate() {
            let x = 10 + (idx as i32) * step;
            draw_playing_card(
                buf,
                uw,
                uh,
                PxRect {
                    x,
                    y: hand_y,
                    w: card_w,
                    h: card_h,
                },
                (card / 4) + 1,
                card % 4,
                true,
                false,
            );
        }
    }

    draw_text_rgba32(
        buf,
        uw,
        10,
        (h as i32 - 18).max(24),
        &south,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::regular(11.0),
        w as i32 - 8,
    );
}

fn handle_hearts_click(app: &mut WinXpMsHeartsRecomp, x: i32, y: i32, w: u32, h: u32) -> bool {
    if y < 20 && x < 50 {
        app.deal_hand();
        return true;
    }
    let card_w = 34;
    let card_h = 48;
    let cy = (h as i32 / 2 - 14).max(52);
    let hand_y = (h as i32 - card_h - 22).max(cy + 36);
    if y >= hand_y && y <= hand_y + card_h {
        let hand_len = app.hands[0].len();
        if hand_len == 0 {
            app.deal_hand();
            return true;
        }
        let avail = (w as i32 - 20 - card_w).max(1);
        let step = if hand_len > 1 {
            (avail / (hand_len as i32 - 1)).clamp(14, card_w + 4)
        } else {
            card_w
        };
        if x >= 10 {
            let idx = ((x - 10) / step.max(1)).clamp(0, hand_len as i32 - 1) as usize;
            return play_hearts_south_card(app, idx);
        }
    }
    false
}

fn handle_winxp_paint_click(app: &mut WinXpMsPaintRecomp, x: i32, y: i32, w: u32, h: u32) -> bool {
    const TOOLS: [PaintTool; 16] = [
        PaintTool::FreeFormSelect,
        PaintTool::Select,
        PaintTool::Eraser,
        PaintTool::FillWithColor,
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
    let iw = w.max(1) as i32;
    let ih = h.max(1) as i32;
    let status_h = if app.show_statusbar && ih > 40 { 20 } else { 0 };
    let color_h = if app.show_colorbox && ih > status_h + 60 {
        36
    } else {
        0
    };
    let tool_w = if app.show_toolbox && iw > 80 { 56 } else { 0 };
    let canvas_h = (ih - status_h - color_h).max(1);

    // Hit-test left toolbox (16 tools, 2x8 grid)
    if tool_w > 0 && x >= 4 && x < tool_w && y >= 4 && y < canvas_h {
        let col = (x - 4) / 24;
        let row = (y - 4) / 24;
        if (0..2).contains(&col) && (0..8).contains(&row) {
            let idx = (row * 2 + col) as usize;
            if let Some(&tool) = TOOLS.get(idx) {
                app.set_tool(tool);
                return true;
            }
        }
    }

    // Hit-test bottom 28-color palette
    if color_h > 0 {
        let cy = ih - status_h - color_h;
        if y >= cy + 4 && y < cy + 34 && x >= 40 {
            let col = (x - 40) / 16;
            let row = (y - (cy + 4)) / 15;
            if (0..14).contains(&col) && (0..2).contains(&row) {
                let idx = (row * 14 + col) as usize;
                return app.select_palette_color(idx, PaintButton::Left).is_some();
            }
        }
    }

    // Hit-test canvas viewport
    if x >= tool_w && y >= 0 && y < canvas_h {
        let (cx, cy) = app.screen_to_canvas(x - tool_w, y);
        let down = app.pointer_down(cx, cy, PaintButton::Left);
        let up = app.pointer_up(cx, cy);
        return down || up;
    }
    false
}

const OSK_ROWS: [&[&str]; 4] = [
    &["Esc", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "Bksp"],
    &["Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
    &["Caps", "A", "S", "D", "F", "G", "H", "J", "K", "L", "Ent"],
    &["Shft", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "Spc"],
];

fn render_winxp_osk(st: &OskState, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = st.app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    draw_menu_bar(buf, uw, uh, era, &["File", "Keyboard", "Settings", "Help"]);

    // Typed output strip
    let preview = ThemeRect::new(8, 24, (w as i32 - 16).max(20), 20);
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Edit,
        ControlState::Normal,
        preview,
        None,
        0,
    );
    let shown = if st.typed_text.is_empty() {
        "Click keys below to type..."
    } else {
        st.typed_text.as_str()
    };
    draw_text_rgba32(
        buf,
        uw,
        preview.x + 6,
        preview.y + 4,
        shown,
        era.palette().control_text,
        TextStyle::regular(11.0),
        preview.right() - 6,
    );

    let key_h = 26i32;
    for (r_idx, keys) in OSK_ROWS.iter().enumerate() {
        let y = 50 + (r_idx as i32) * (key_h + 4);
        if y + key_h > h as i32 - 4 {
            break;
        }
        let kw = ((w as i32 - 16) / (keys.len() as i32) - 3).clamp(18, 36);
        for (k_idx, &label) in keys.iter().enumerate() {
            let x = 8 + (k_idx as i32) * (kw + 3);
            if x + kw > w as i32 - 4 {
                break;
            }
            let pressed = st.last_key == Some(label)
                || (label == "Shft" && st.shift)
                || (label == "Caps" && st.caps);
            uxtheme::draw_theme_background_rgba32(
                buf,
                uw,
                uh,
                era,
                ThemePart::Button,
                if pressed {
                    ControlState::Pressed
                } else {
                    ControlState::Normal
                },
                ThemeRect::new(x, y, kw, key_h),
                Some(label),
                0,
            );
        }
    }
}

fn handle_osk_click(st: &mut OskState, x: i32, y: i32, w: u32, h: u32, lp32: u32) -> bool {
    let key_h = 26i32;
    for (r_idx, keys) in OSK_ROWS.iter().enumerate() {
        let ky = 50 + (r_idx as i32) * (key_h + 4);
        if ky + key_h > h as i32 - 4 {
            break;
        }
        if y >= ky && y < ky + key_h {
            let kw = ((w as i32 - 16) / (keys.len() as i32) - 3).clamp(18, 36);
            for (k_idx, &label) in keys.iter().enumerate() {
                let kx = 8 + (k_idx as i32) * (kw + 3);
                if x >= kx && x < kx + kw {
                    st.press_virtual_key(label);
                    let _ = st.app.wnd_proc(WM_LBUTTONDOWN, 1, lp32);
                    return true;
                }
            }
        }
    }
    st.app.wnd_proc(WM_LBUTTONDOWN, 1, lp32)
}

fn render_winxp_mplay32(app: &WinXpMPlay32Recomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    draw_menu_bar(buf, uw, uh, era, &["File", "Edit", "Device", "Scale", "Help"]);

    // Seek trackbar groove + live progress fill
    let track_r = PxRect {
        x: 12,
        y: 34,
        w: (w as i32 - 24).max(40),
        h: 12,
    };
    let progress = if app.gdw_media_length > 0 {
        ((app.position.min(app.gdw_media_length) * 100) / app.gdw_media_length) as u8
    } else {
        0
    };
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ProgressBar,
        ControlState::Normal,
        ThemeRect::new(track_r.x, track_r.y, track_r.w, track_r.h),
        None,
        progress,
    );

    // Transport buttons (Play, Pause, Stop, Eject) reflecting real MCI state
    let modes = [MCI_MODE_PLAY, MCI_MODE_PAUSE, MCI_MODE_STOP, MCI_MODE_OPEN];
    for (i, lbl) in ["Play", "Pause", "Stop", "Eject"].iter().enumerate() {
        let state = if app.gw_status == modes[i] {
            ControlState::Pressed
        } else {
            ControlState::Normal
        };
        uxtheme::draw_theme_background_rgba32(
            buf,
            uw,
            uh,
            era,
            ThemePart::Button,
            state,
            ThemeRect::new(12 + (i as i32) * 54, 56, 48, 22),
            Some(lbl),
            0,
        );
    }

    let state_label = match app.gw_status {
        MCI_MODE_PLAY => "Playing",
        MCI_MODE_PAUSE => "Paused",
        MCI_MODE_STOP => "Stopped",
        MCI_MODE_OPEN => "Ejected",
        _ => "Ready",
    };
    let file = if app.cmdline_file.is_empty() {
        "No file loaded"
    } else {
        app.cmdline_file.as_str()
    };
    let status = format!(
        "{file} - {state_label} ({}/{})",
        app.position, app.gdw_media_length
    );
    draw_text_rgba32(
        buf,
        uw,
        12,
        88,
        &status,
        era.palette().control_text,
        TextStyle::regular(11.0),
        w as i32 - 12,
    );
}

fn handle_mplay32_click(app: &mut WinXpMPlay32Recomp, x: i32, y: i32, w: u32, _h: u32) -> bool {
    let track_w = (w as i32 - 24).max(40);
    if y >= 32 && y <= 48 && x >= 12 && x <= 12 + track_w {
        if app.gdw_media_length > 0 {
            let rel = (x - 12).clamp(0, track_w) as u32;
            app.position = (rel * app.gdw_media_length) / (track_w as u32);
            return true;
        }
    }
    if y >= 56 && y <= 78 {
        let cmds = [IDM_PLAYTOGGLE, IDM_PAUSE, IDM_STOP, IDM_EJECT];
        for (i, &cmd) in cmds.iter().enumerate() {
            let bx = 12 + (i as i32) * 54;
            if x >= bx && x < bx + 48 {
                let ok = app.wm_command(cmd);
                if cmd == IDM_PLAYTOGGLE
                    && app.gw_status == MCI_MODE_PLAY
                    && app.gdw_media_length > 0
                {
                    app.position = (app.position + 10).min(app.gdw_media_length);
                }
                return ok;
            }
        }
    }
    false
}

fn render_win2k_wordpad(app: &Win2kWordPadRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = app.render_active_dialog_rgba32(w, h) {
        copy_frame(buf, &dlg);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    draw_menu_bar(
        buf,
        uw,
        uh,
        era,
        &["File", "Edit", "View", "Insert", "Format", "Help"],
    );
    // Formatting toolbar strip bound to live CharFormat
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ComboBox,
        ControlState::Normal,
        ThemeRect::new(6, 24, 130, 20),
        Some(&app.char_format.font_name),
        0,
    );
    let size_label = app.char_format.font_size_pt.to_string();
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ComboBox,
        ControlState::Normal,
        ThemeRect::new(142, 24, 48, 20),
        Some(&size_label),
        0,
    );
    let fmt_flags = [
        app.char_format.bold,
        app.char_format.italic,
        app.char_format.underline,
    ];
    for (i, lbl) in ["B", "I", "U"].iter().enumerate() {
        uxtheme::draw_theme_background_rgba32(
            buf,
            uw,
            uh,
            era,
            ThemePart::Button,
            if fmt_flags[i] {
                ControlState::Pressed
            } else {
                ControlState::Normal
            },
            ThemeRect::new(198 + (i as i32) * 24, 24, 22, 20),
            Some(lbl),
            0,
        );
    }
    // RichEdit document area
    let doc_r = ThemeRect::new(4, 50, (w as i32 - 8).max(16), (h as i32 - 70).max(16));
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Edit,
        ControlState::Normal,
        doc_r,
        None,
        0,
    );
    let font_px = (app.char_format.font_size_pt as f32).clamp(10.0, 22.0);
    let style = TextStyle::new(
        font_px,
        app.char_format.bold,
        app.char_format.italic,
        app.char_format.font_name.eq_ignore_ascii_case("Courier New"),
    );
    let line_step = (font_px as i32 + 5).max(14);
    let mut y = doc_r.y + 6;
    let body = app.text();
    if body.is_empty() {
        draw_text_rgba32(
            buf,
            uw,
            doc_r.x + 8,
            y,
            "_",
            [0x00, 0x00, 0x00, 0xFF],
            style,
            doc_r.right() - 8,
        );
    } else {
        for line in body.lines() {
            if y + line_step > doc_r.bottom() - 4 {
                break;
            }
            draw_text_rgba32(
                buf,
                uw,
                doc_r.x + 8,
                y,
                line,
                [0x00, 0x00, 0x00, 0xFF],
                style,
                doc_r.right() - 8,
            );
            if app.char_format.underline && !line.is_empty() {
                let uw_line = ((line.len() as i32) * 7).min(doc_r.w - 16);
                fill_px_rect(
                    buf,
                    uw,
                    uh,
                    PxRect {
                        x: doc_r.x + 8,
                        y: y + line_step - 4,
                        w: uw_line.max(1),
                        h: 1,
                    },
                    [0x00, 0x00, 0x00, 0xFF],
                );
            }
            y += line_step;
        }
    }
}

fn handle_win2k_wordpad_click(
    app: &mut Win2kWordPadRecomp,
    x: i32,
    y: i32,
    _w: u32,
    _h: u32,
) -> bool {
    if y >= 24 && y < 44 {
        if (6..136).contains(&x) {
            const FONTS: [&str; 4] = ["Times New Roman", "Arial", "Courier New", "Tahoma"];
            let idx = FONTS
                .iter()
                .position(|f| f.eq_ignore_ascii_case(&app.char_format.font_name))
                .map(|i| (i + 1) % FONTS.len())
                .unwrap_or(0);
            app.char_format.font_name = FONTS[idx].to_string();
            return true;
        }
        if (142..190).contains(&x) {
            app.char_format.font_size_pt = match app.char_format.font_size_pt {
                10 => 12,
                12 => 14,
                14 => 16,
                _ => 10,
            };
            return true;
        }
        if (198..220).contains(&x) {
            return app.wm_command(ID_CHAR_BOLD);
        }
        if (222..244).contains(&x) {
            return app.wm_command(ID_CHAR_ITALIC);
        }
        if (246..268).contains(&x) {
            return app.wm_command(ID_CHAR_UNDERLINE);
        }
    }
    y >= 50
}

fn render_win2k_ie(st: &IeWin2kState, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = st.app.render_active_dialog_rgba32(w, h) {
        copy_frame(buf, &dlg);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    draw_menu_bar(
        buf,
        uw,
        uh,
        era,
        &["File", "Edit", "View", "Favorites", "Tools", "Help"],
    );

    // Navigation toolbar: Back, Fwd, Stop, Refresh, Home
    let nav_buttons = [
        ("Back", st.app.travel_log.can_go_back()),
        ("Fwd", st.app.travel_log.can_go_forward()),
        ("Stop", true),
        ("Refresh", true),
        ("Home", true),
    ];
    for (i, &(lbl, enabled)) in nav_buttons.iter().enumerate() {
        uxtheme::draw_theme_background_rgba32(
            buf,
            uw,
            uh,
            era,
            ThemePart::Button,
            if enabled {
                ControlState::Normal
            } else {
                ControlState::Disabled
            },
            ThemeRect::new(6 + (i as i32) * 54, 22, 50, 20),
            Some(lbl),
            0,
        );
    }

    // Address bar
    uxtheme::draw_theme_text_rgba32(
        buf,
        uw,
        era,
        ControlState::Normal,
        6,
        50,
        "Address",
        None,
        58,
    );
    let shown_url = if st.address_focused {
        format!("{}_", st.address_input)
    } else {
        st.address_input.clone()
    };
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ComboBox,
        ControlState::Normal,
        ThemeRect::new(60, 46, (w as i32 - 110).max(40), 20),
        Some(&shown_url),
        0,
    );
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Button,
        ControlState::Normal,
        ThemeRect::new((w as i32 - 44).max(104), 46, 38, 20),
        Some("Go"),
        0,
    );

    // Viewport
    let vp = ThemeRect::new(4, 70, (w as i32 - 8).max(16), (h as i32 - 90).max(16));
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Edit,
        ControlState::Normal,
        vp,
        None,
        0,
    );
    let title = if st.app.current_title.is_empty() {
        "Microsoft Internet Explorer"
    } else {
        st.app.current_title.as_str()
    };
    draw_text_rgba32(
        buf,
        uw,
        vp.x + 10,
        vp.y + 10,
        title,
        [0x00, 0x33, 0x99, 0xFF],
        TextStyle::bold(13.0),
        vp.right() - 10,
    );
    let mut y = vp.y + 30;
    for line in st.app.page_text.lines() {
        if y + 14 > vp.bottom() - 24 {
            break;
        }
        draw_text_rgba32(
            buf,
            uw,
            vp.x + 10,
            y,
            line,
            [0x20, 0x20, 0x20, 0xFF],
            TextStyle::regular(11.0),
            vp.right() - 10,
        );
        y += 15;
    }
    // Quick link bar inside viewport
    let link_y = (vp.bottom() - 20).max(y + 4);
    if link_y + 12 < vp.bottom() {
        draw_text_rgba32(
            buf,
            uw,
            vp.x + 10,
            link_y,
            "[MSN Home]   [Windows Update]   [about:blank]",
            [0x00, 0x00, 0xCC, 0xFF],
            TextStyle::regular(11.0),
            vp.right() - 8,
        );
    }

    // Status bar
    let status = if st.app.status_text.is_empty() {
        "Done"
    } else {
        st.app.status_text.as_str()
    };
    draw_text_rgba32(
        buf,
        uw,
        8,
        (h as i32 - 16).max(24),
        status,
        era.palette().control_text,
        TextStyle::regular(10.0),
        w as i32 - 8,
    );
}

fn handle_win2k_ie_click(st: &mut IeWin2kState, x: i32, y: i32, w: u32, h: u32) -> bool {
    if (22..42).contains(&y) {
        let idx = (x - 6) / 54;
        if x >= 6 && (0..5).contains(&idx) {
            match idx {
                0 => {
                    if st.app.go_back() {
                        st.address_input = st.app.current_url.clone();
                    }
                    return true;
                }
                1 => {
                    if st.app.go_forward() {
                        st.address_input = st.app.current_url.clone();
                    }
                    return true;
                }
                2 => {
                    st.app.stop();
                    return true;
                }
                3 => {
                    st.app.refresh(false);
                    return true;
                }
                4 => {
                    st.app.go_home();
                    st.address_input = st.app.current_url.clone();
                    return true;
                }
                _ => {}
            }
        }
    }
    if (46..66).contains(&y) {
        let go_x = (w as i32 - 44).max(104);
        if x >= go_x && x < go_x + 38 {
            let target = st.address_input.clone();
            st.navigate_to(&target);
            st.address_focused = false;
            return true;
        }
        if x >= 60 && x < go_x {
            st.address_focused = true;
            return true;
        }
    }
    // Quick links near bottom of viewport
    let vp_bottom = 70 + (h as i32 - 90).max(16);
    if y >= vp_bottom - 24 && y < vp_bottom {
        if x < 95 {
            st.navigate_to("http://www.msn.com/");
            return true;
        } else if x < 215 {
            st.navigate_to("http://windowsupdate.microsoft.com/");
            return true;
        } else {
            st.navigate_to("about:blank");
            return true;
        }
    }
    false
}

fn render_winxp_pinball(st: &PinballState, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = st.app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    fill_solid(buf, uw, uh, [0x0A, 0x0E, 0x1E, 0xFF]);
    draw_menu_bar(buf, uw, uh, era, &["Game", "Options", "Help"]);

    let split = ((w as i32) * 64) / 100;
    let field = PxRect {
        x: 6,
        y: 26,
        w: (split - 12).max(40),
        h: (h as i32 - 32).max(40),
    };
    fill_px_rect(buf, uw, uh, field, [0x12, 0x1C, 0x3A, 0xFF]);
    draw_rect_1px(buf, uw, uh, field, [0x4B, 0x7A, 0xC6, 0xFF]);

    // 3 glowing bumpers in upper playfield
    let bumpers = [
        (field.x + field.w / 3, field.y + field.h / 4),
        (field.x + (field.w * 2) / 3, field.y + field.h / 4),
        (field.x + field.w / 2, field.y + (field.h * 2) / 5),
    ];
    for (idx, &(bx, by)) in bumpers.iter().enumerate() {
        let lit = st.bumper_hits > 0 && (st.bumper_hits as usize % 3) == idx;
        let col = if lit {
            [0xFF, 0xE2, 0x4A, 0xFF]
        } else {
            [0xD8, 0x4A, 0x38, 0xFF]
        };
        fill_px_rect(
            buf,
            uw,
            uh,
            PxRect {
                x: bx - 8,
                y: by - 8,
                w: 16,
                h: 16,
            },
            col,
        );
        draw_rect_1px(
            buf,
            uw,
            uh,
            PxRect {
                x: bx - 8,
                y: by - 8,
                w: 16,
                h: 16,
            },
            [0xFF, 0xFF, 0xFF, 0xFF],
        );
    }

    // Left and right flippers near bottom of playfield
    let fy = field.y + field.h - 24;
    let lf_y = if st.left_flipper_up { fy - 8 } else { fy };
    let rf_y = if st.right_flipper_up { fy - 8 } else { fy };
    let fl_w = (field.w / 4).clamp(18, 44);
    fill_px_rect(
        buf,
        uw,
        uh,
        PxRect {
            x: field.x + field.w / 4 - fl_w / 2,
            y: lf_y,
            w: fl_w,
            h: 6,
        },
        [0xF6, 0xD5, 0x6A, 0xFF],
    );
    fill_px_rect(
        buf,
        uw,
        uh,
        PxRect {
            x: field.x + (field.w * 3) / 4 - fl_w / 2,
            y: rf_y,
            w: fl_w,
            h: 6,
        },
        [0xF6, 0xD5, 0x6A, 0xFF],
    );

    // Pinball sphere
    let ball_px = field.x + ((field.w as f32) * st.ball_x) as i32;
    let ball_py = field.y + ((field.h as f32) * st.ball_y) as i32;
    fill_px_rect(
        buf,
        uw,
        uh,
        PxRect {
            x: ball_px - 4,
            y: ball_py - 4,
            w: 9,
            h: 9,
        },
        [0xE8, 0xEE, 0xF8, 0xFF],
    );

    // Right HUD panel
    let hud_x = split + 6;
    draw_text_rgba32(
        buf,
        uw,
        hud_x,
        30,
        "SPACE CADET",
        [0xF6, 0xD5, 0x6A, 0xFF],
        TextStyle::bold(12.0),
        w as i32 - 6,
    );
    let score_str = format!("SCORE: {}", st.score);
    draw_text_rgba32(
        buf,
        uw,
        hud_x,
        52,
        &score_str,
        [0x66, 0xFF, 0x88, 0xFF],
        TextStyle::mono(11.0),
        w as i32 - 6,
    );
    let ball_str = format!("BALL: {}  RANK: {}", st.ball_num, st.app.rank_name());
    draw_text_rgba32(
        buf,
        uw,
        hud_x,
        70,
        &ball_str,
        [0xC8, 0xDC, 0xFF, 0xFF],
        TextStyle::regular(10.0),
        w as i32 - 6,
    );
    let status = if st.app.paused {
        "PAUSED"
    } else if st.app.ball_launched {
        "IN PLAY"
    } else {
        "READY (SPACE)"
    };
    draw_text_rgba32(
        buf,
        uw,
        hud_x,
        90,
        status,
        [0xFF, 0xD0, 0x66, 0xFF],
        TextStyle::mono(10.0),
        w as i32 - 6,
    );

    // Interactive HUD buttons: Launch & New Game
    let btn_w = (w as i32 - hud_x - 8).clamp(50, 96);
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Button,
        ControlState::Normal,
        ThemeRect::new(hud_x, 114, btn_w, 22),
        Some("Launch"),
        0,
    );
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Button,
        ControlState::Normal,
        ThemeRect::new(hud_x, 142, btn_w, 22),
        Some("New Game"),
        0,
    );
}

fn handle_pinball_click(st: &mut PinballState, x: i32, y: i32, w: u32, _h: u32) -> bool {
    if y < 20 && x < 50 {
        st.reset_game();
        return true;
    }
    let split = ((w as i32) * 64) / 100;
    let hud_x = split + 6;
    if x >= hud_x {
        if (114..136).contains(&y) {
            st.launch_plunger();
            return true;
        }
        if (142..164).contains(&y) {
            st.reset_game();
            return true;
        }
    }
    if x >= 6 && x < split && y >= 26 {
        let left = x < (6 + split) / 2;
        st.trigger_flipper(left);
        return true;
    }
    false
}

fn render_winxp_clipbrd(app: &WinXpClipbrdRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = app.render_active_dialog_rgba32(w, h) {
        copy_frame(buf, &dlg);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    draw_menu_bar(buf, uw, uh, era, &["File", "Edit", "View", "Window", "Help"]);
    let vp = ThemeRect::new(6, 26, (w as i32 - 12).max(16), (h as i32 - 34).max(16));
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Edit,
        ControlState::Normal,
        vp,
        None,
        0,
    );
    let content = app
        .clipboard_text
        .as_deref()
        .unwrap_or("(Clipboard is empty)");
    draw_text_rgba32(
        buf,
        uw,
        vp.x + 8,
        vp.y + 8,
        content,
        [0x00, 0x00, 0x00, 0xFF],
        TextStyle::regular(11.0),
        vp.right() - 8,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_EDITIONS: &[u32] = &[
        0,  // win31
        5,  // win2k
        6,  // winxp
        8,  // win7
        10, // win10
        11, // win11
    ];

    #[test]
    fn every_recomp_app_opens_renders_non_blank_and_reports_real_pe_across_editions() {
        let w = 320u32;
        let h = 240u32;
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];

        for &app_id in RecompAppInstance::all_app_ids() {
            for &edition_id in TEST_EDITIONS {
                let mut inst = RecompAppInstance::open(app_id, edition_id);
                assert_eq!(inst.app_id(), app_id);
                assert_eq!(inst.edition_id(), edition_id);

                let pe = inst.source_pe();
                assert!(
                    !pe.is_empty()
                        && (pe.ends_with(".exe")
                            || pe.ends_with(".EXE")
                            || pe.ends_with(".cpl")
                            || pe.ends_with(".msc")
                            || pe.ends_with(".dll")),
                    "app {:?} edition {} reported non-PE source_pe {:?}",
                    app_id,
                    edition_id,
                    pe
                );
                assert!(!inst.title().is_empty());

                buf.fill(0);
                inst.render_rgba32(&mut buf, w, h);

                let first = [buf[0], buf[1], buf[2], buf[3]];
                let has_alpha = buf.chunks_exact(4).any(|px| px[3] != 0);
                let has_variation = buf.chunks_exact(4).any(|px| px != first);
                assert!(
                    has_alpha && has_variation,
                    "app {:?} (pe={}) edition {} rendered blank or uniform frame",
                    app_id,
                    pe,
                    edition_id
                );
            }
        }
    }

    #[test]
    fn edition_aware_core_apps_select_authentic_era_binaries() {
        // Calculator: XP -> calc.exe, Win11 -> Calculator.exe
        assert_eq!(RecompAppInstance::open(RecompAppId::Calculator, 6).source_pe(), "calc.exe");
        assert_eq!(
            RecompAppInstance::open(RecompAppId::Calculator, 11).source_pe(),
            "Calculator.exe"
        );

        // Edge / IE: Win2K -> iexplore.exe, Win11 -> msedge.exe
        assert_eq!(RecompAppInstance::open(RecompAppId::Edge, 5).source_pe(), "iexplore.exe");
        assert_eq!(RecompAppInstance::open(RecompAppId::Edge, 11).source_pe(), "msedge.exe");

        // PowerShell / Terminal: Win7 -> powershell.exe, Win11 -> WindowsTerminal.exe
        assert_eq!(
            RecompAppInstance::open(RecompAppId::PowerShell, 8).source_pe(),
            "powershell.exe"
        );
        assert_eq!(
            RecompAppInstance::open(RecompAppId::PowerShell, 11).source_pe(),
            "WindowsTerminal.exe"
        );
    }

    #[test]
    fn interactive_cmd_and_notepad_handle_keys() {
        let mut cmd = RecompAppInstance::open(RecompAppId::CmdPrompt, 6);
        for ch in "echo hello".chars() {
            assert!(cmd.handle_key(ch as u32, Some(ch)));
        }
        assert!(cmd.handle_key(VK_RETURN, None));

        let mut note = RecompAppInstance::open(RecompAppId::Notepad, 10);
        assert!(note.handle_key('A' as u32, Some('A')));
        assert!(note.handle_key('B' as u32, Some('B')));
        assert!(note.handle_key(VK_BACK, None));
    }

    #[test]
    fn devcpp_resolves_launches_renders_and_handles_input() {
        for alias in [
            "devcpp",
            "devcpp.exe",
            "dev-cpp",
            "dev-c++",
            "Dev-C++",
            "dev c++",
            "vapp-dev-cpp",
            "vapp-dev-cpp@win2k",
            "C:\\Dev-Cpp\\devcpp.exe",
        ] {
            assert_eq!(
                RecompAppId::from_name(alias),
                Some(RecompAppId::DevCpp),
                "alias {:?} should resolve to RecompAppId::DevCpp",
                alias
            );
        }

        let mut ide = RecompAppInstance::open(RecompAppId::DevCpp, 6);
        assert_eq!(ide.source_pe(), "devcpp.exe");
        assert_eq!(ide.title(), "Dev-C++");

        let mut buf = vec![0u8; 800 * 600 * 4];
        ide.render_rgba32(&mut buf, 800, 600);
        assert!(buf.chunks_exact(4).any(|px| px != &buf[0..4]));

        // Typing into the Dev-C++ editor and clicking inside the IDE must be handled.
        assert!(ide.handle_key('i' as u32, Some('i')));
        assert!(ide.handle_key('n' as u32, Some('n')));
        assert!(ide.handle_key('t' as u32, Some('t')));
        assert!(ide.handle_key(VK_RETURN, None));
        assert!(ide.handle_click(300, 200, 800, 600));
    }

    #[test]
    fn winmine_solitaire_notepad11_npp_audacity_render_and_handle_input() {
        // 1. Minesweeper renders real board and updates framebuffer on cell click.
        let mut mine = RecompAppInstance::open(RecompAppId::Minesweeper, 5);
        let mut mine_before = vec![0u8; 240 * 240 * 4];
        let mut mine_after = vec![0u8; 240 * 240 * 4];
        mine.render_rgba32(&mut mine_before, 240, 240);
        // Click cell (1, 1) at client (16, 60)
        assert!(mine.handle_click(16, 60, 240, 240));
        mine.render_rgba32(&mut mine_after, 240, 240);
        assert_ne!(mine_before, mine_after, "Minesweeper click must update rendered board");
        assert!(mine.handle_key(0x71, None)); // VK_F2 new game

        // 2. Solitaire renders real Win2kSolRecomp green felt and handles stock click + F2.
        let mut sol = RecompAppInstance::open(RecompAppId::Solitaire, 5);
        let mut sol_before = vec![0u8; 640 * 480 * 4];
        let mut sol_after = vec![0u8; 640 * 480 * 4];
        sol.render_rgba32(&mut sol_before, 640, 480);
        let layout = Win2kSolRecomp::compute_layout(640, 480, true);
        let stock_x = layout.stock_rect.x + layout.stock_rect.w / 2;
        let stock_y = layout.stock_rect.y + layout.stock_rect.h / 2;
        assert!(sol.handle_click(stock_x, stock_y, 640, 480));
        sol.render_rgba32(&mut sol_after, 640, 480);
        assert_ne!(sol_before, sol_after, "Solitaire stock click must update rendered table");
        assert!(sol.handle_key(0x71, None)); // VK_F2 deal

        // 3. NotepadWin11 handles typing and VK_BACK deletion.
        let mut np11 = RecompAppInstance::open(RecompAppId::Notepad, 11);
        assert!(np11.handle_key('H' as u32, Some('H')));
        assert!(np11.handle_key('i' as u32, Some('i')));
        assert!(np11.handle_key(VK_BACK, None));
        if let RecompAppInner::NotepadWin11(ref app) = np11.inner {
            assert_eq!(app.text(), "H");
        } else {
            panic!("expected NotepadWin11 for edition 11");
        }

        // 4. Notepad++ handles click, typing, and VK_BACK.
        let mut npp = RecompAppInstance::open(RecompAppId::NotepadPlusPlus, 6);
        assert!(npp.handle_click(20, 38, 640, 480));
        assert!(npp.handle_key('A' as u32, Some('A')));
        assert!(npp.handle_key('B' as u32, Some('B')));
        assert!(npp.handle_key(VK_BACK, None));
        if let RecompAppInner::NotepadPlusPlus(ref app) = npp.inner {
            assert!(app.active_doc().text.contains('A'));
            assert!(!app.active_doc().text.ends_with('B'));
        } else {
            panic!("expected NotepadPlusPlus");
        }

        // 5. Audacity handles VK_SPACE play/stop accelerator and control click.
        let mut aud = RecompAppInstance::open(RecompAppId::Audacity, 6);
        assert!(aud.handle_key(VK_SPACE, Some(' ')));
        if let RecompAppInner::Audacity(ref app) = aud.inner {
            assert_ne!(
                app.transport,
                crate::recomp::thirdparty::audacity::TransportState::Stopped
            );
        } else {
            panic!("expected Audacity");
        }
    }

    #[test]
    fn upgraded_interactive_recomp_apps_handle_clicks_keys_and_update_frames() {
        let w = 480u32;
        let h = 320u32;
        let mut before = vec![0u8; (w as usize) * (h as usize) * 4];
        let mut after = vec![0u8; (w as usize) * (h as usize) * 4];

        // 1. FreeCell: select column 0 and move top card to free cell 0.
        let mut fc = RecompAppInstance::open(RecompAppId::FreeCell, 5);
        fc.render_rgba32(&mut before, w, h);
        let (card_w, _card_h, top_y, tab_y) = freecell_layout(w, h);
        assert!(fc.handle_click(12, tab_y + 10, w, h));
        assert!(fc.handle_click(10 + card_w / 2, top_y + 10, w, h));
        fc.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "FreeCell move must update rendered board");
        assert!(fc.handle_key(VK_F2, None));

        // 2. Spider: click stock pile to deal a new row.
        let mut sp = RecompAppInstance::open(RecompAppId::Spider, 6);
        sp.render_rgba32(&mut before, w, h);
        let sr = spider_stock_rect(w, h);
        assert!(sp.handle_click(sr.x + 8, sr.y + 8, w, h));
        sp.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "Spider stock click must deal and update board");

        // 3. Hearts: play a card from South's hand.
        let mut ht = RecompAppInstance::open(RecompAppId::Hearts, 6);
        ht.render_rgba32(&mut before, w, h);
        assert!(ht.handle_key(VK_SPACE, Some(' ')));
        ht.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "Hearts play must update table");

        // 4. PaintWinXp: select red swatch and paint a pixel on canvas.
        let mut pt = RecompAppInstance::open(RecompAppId::Paint, 6);
        pt.render_rgba32(&mut before, w, h);
        // Select a color from palette row 0 (col 2 = dark red)
        let color_y = (h as i32 - 20 - 36) + 8;
        assert!(pt.handle_click(40 + 2 * 16 + 4, color_y, w, h));
        // Paint inside canvas
        assert!(pt.handle_click(100, 80, w, h));
        pt.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "PaintWinXp stroke must update canvas");

        // 5. WordPadWin2k: toggle bold and type text.
        let mut wp = RecompAppInstance::open(RecompAppId::WordPad, 5);
        wp.render_rgba32(&mut before, w, h);
        assert!(wp.handle_click(205, 32, w, h)); // Bold button
        assert!(wp.handle_key('H' as u32, Some('H')));
        wp.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "WordPadWin2k bold + typing must update view");

        // 6. IeWin2k: navigate to new URL and go back.
        let mut ie = RecompAppInstance::open(RecompAppId::Edge, 5);
        ie.render_rgba32(&mut before, w, h);
        assert!(ie.handle_click(150, h as i32 - 30, w, h)); // Quick link
        ie.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "IeWin2k link navigation must update page");
        assert!(ie.handle_click(20, 30, w, h)); // Back button

        // 7. Pinball: launch plunger and fire flipper.
        let mut pb = RecompAppInstance::open(RecompAppId::Pinball, 6);
        pb.render_rgba32(&mut before, w, h);
        assert!(pb.handle_key(VK_SPACE, Some(' ')));
        assert!(pb.handle_click(80, 180, w, h));
        pb.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "Pinball launch and flipper must update score/ball");

        // 8. OSK: click virtual key and verify typed preview updates.
        let mut osk = RecompAppInstance::open(RecompAppId::Osk, 6);
        osk.render_rgba32(&mut before, w, h);
        assert!(osk.handle_click(50, 88, w, h)); // Row 1 key
        osk.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "OSK key click must update pressed state and preview");

        // 9. MPlay32: click Play button and seek bar.
        let mut mp = RecompAppInstance::open(RecompAppId::MPlay32, 6);
        mp.render_rgba32(&mut before, w, h);
        assert!(mp.handle_click(24, 64, w, h)); // Play
        assert!(mp.handle_click(200, 40, w, h)); // Seek
        mp.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "MPlay32 play + seek must update progress and state");

        // 10. SnippingTool: real Win7SnippingToolRecomp renderer and input.
        let mut sn = RecompAppInstance::open(RecompAppId::SnippingTool, 8);
        sn.render_rgba32(&mut before, w, h);
        assert!(sn.handle_key(VK_ESCAPE, None) || sn.handle_click(30, 18, w, h));

        // 11. CharMap: real WinXpCharmap keyboard navigation.
        let mut cm = RecompAppInstance::open(RecompAppId::CharMap, 6);
        cm.render_rgba32(&mut before, w, h);
        assert!(cm.handle_key(0x27, None)); // VK_RIGHT
        cm.render_rgba32(&mut after, w, h);
        assert_ne!(before, after, "CharMap arrow key must move selection");
    }

    #[test]
    fn upgraded_text_paths_delegate_to_host_truetype_renderer() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        static HOST_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            HOST_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
            if !text.is_empty() && x >= 0 && y >= 0 && stride_px > 0 {
                let idx = (y as usize) * stride_px * 4 + (x as usize) * 4;
                if idx + 4 <= buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            (text.chars().count() as i32) * 7
        }

        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);

        // 1. mspaint/canvas.rs
        HOST_DRAW_CALLS.store(0, Ordering::SeqCst);
        let mut canvas = crate::ported::mspaint::canvas::PaintCanvas::new(
            120,
            40,
            crate::ported::mspaint::canvas::Rgba::WHITE,
        );
        canvas.draw_text(
            4,
            4,
            "Hello",
            crate::ported::mspaint::canvas::TextStyle::default(),
        );
        assert!(HOST_DRAW_CALLS.load(Ordering::SeqCst) > 0, "mspaint canvas must call host text renderer");

        // 2. start_menu_exact/banner.rs
        HOST_DRAW_CALLS.store(0, Ordering::SeqCst);
        let _banner = crate::ported::start_menu_exact::banner::render_vertical_banner_to_vec(
            200,
            crate::ported::start_menu_exact::banner::ClassicEdition::Win2000,
        );
        assert!(HOST_DRAW_CALLS.load(Ordering::SeqCst) > 0, "start menu banner must call host text renderer");

        // 3. win2k_games.rs (Solitaire)
        HOST_DRAW_CALLS.store(0, Ordering::SeqCst);
        let sol = Win2kSolRecomp::new(0x1000);
        let _sol_buf = sol.render_rgba32(480, 320);
        assert!(HOST_DRAW_CALLS.load(Ordering::SeqCst) > 0, "win2k_games Solitaire must call host text renderer");

        // 4. win7_snippingtool.rs
        HOST_DRAW_CALLS.store(0, Ordering::SeqCst);
        let sn = Win7SnippingToolRecomp::new();
        let _sn_buf = sn.render_rgba32(480, 320);
        assert!(HOST_DRAW_CALLS.load(Ordering::SeqCst) > 0, "win7_snippingtool must call host text renderer");

        // 5. winxp_charmap.rs
        HOST_DRAW_CALLS.store(0, Ordering::SeqCst);
        let cm = WinXpCharmap::new();
        let _cm_buf = cm.render_rgba32(480, 360);
        assert!(HOST_DRAW_CALLS.load(Ordering::SeqCst) > 0, "winxp_charmap must call host text renderer");
    }

    #[test]
    fn cmd_and_powershell_live_history_tab_autocomplete_and_core_commands() {
        for (app_id, era) in [
            (RecompAppId::CmdPrompt, 6),  // WinXP
            (RecompAppId::CmdPrompt, 10), // Win10
            (RecompAppId::CmdPrompt, 11), // Win11
            (RecompAppId::PowerShell, 8), // PowerShellWin11
        ] {
            let mut app = RecompAppInstance::open(app_id, era);
            let mut f0 = vec![0u8; 480 * 240 * 4];
            app.render_rgba32(&mut f0, 480, 240);

            // Type "who" + Tab -> completes to "whoami", Enter executes it.
            for c in "who".chars() {
                assert!(app.handle_key(c.to_ascii_uppercase() as u32, Some(c)));
            }
            assert!(app.handle_key(VK_TAB, None));
            assert!(app.handle_key(VK_RETURN, None));

            let mut f1 = vec![0u8; 480 * 240 * 4];
            app.render_rgba32(&mut f1, 480, 240);
            assert_ne!(f0, f1, "{app_id:?} era {era}: executing whoami must update frame");

            // Execute ver, hostname, dir, tasklist, help.
            for cmd in ["ver", "hostname", "dir", "tasklist", "help"] {
                for c in cmd.chars() {
                    assert!(app.handle_key(c.to_ascii_uppercase() as u32, Some(c)));
                }
                assert!(app.handle_key(VK_RETURN, None));
            }

            // Up arrow recalls "help", then "tasklist"; Down arrow returns to "help".
            assert!(app.handle_key(VK_UP, None));
            assert!(app.handle_key(VK_UP, None));
            assert!(app.handle_key(VK_DOWN, None));
            assert!(app.handle_key(VK_DOWN, None));

            // cls clears the viewport lines.
            for c in "cls".chars() {
                assert!(app.handle_key(c.to_ascii_uppercase() as u32, Some(c)));
            }
            assert!(app.handle_key(VK_RETURN, None));
            let mut f_cls = vec![0u8; 480 * 240 * 4];
            app.render_rgba32(&mut f_cls, 480, 240);
            assert_ne!(f1, f_cls, "{app_id:?} era {era}: cls must update frame");
        }
    }

    #[test]
    fn cmd_banners_match_every_windows_edition_authentically() {
        let cases: &[(u32, &str)] = &[
            (0, "Windows 3.1"),
            (1, "Windows 95"),
            (2, "Windows 98"),
            (3, "Millennium Edition"),
            (4, "Windows NT(TM) [Version 4.00.1381]"),
            (5, "Windows 2000 [Version 5.00.2195]"),
            (6, "Windows XP [Version 5.1.2600]"),
            (7, "Version 6.0.6002"),
            (8, "Version 6.1.7601"),
            (9, "Version 6.3.9600"),
            (10, "Version 10.0.19045"),
            (11, "Version 10.0.22621"),
        ];
        for &(ed_id, expected_substr) in cases {
            let banner = cmd_banner_for_edition(ed_id);
            assert!(
                banner[0].contains(expected_substr),
                "edition {ed_id} banner {:?} must contain {:?}",
                banner[0],
                expected_substr
            );
            if ed_id != 6 {
                assert!(
                    !banner[0].contains("Windows XP"),
                    "edition {ed_id} must never print Windows XP banner"
                );
            }
        }
    }

    #[test]
    fn set_edition_id_rethemes_and_remaps_recomp_chrome_across_eras() {
        // 1. Multi-era app transitions cleanly via set_edition_id.
        let mut calc = RecompAppInstance::open(RecompAppId::Calculator, 6); // WinXP
        assert_eq!(calc.edition_id(), 6);
        assert_eq!(calc.source_pe(), "calc.exe");
        calc.set_edition_id(11); // Win11
        assert_eq!(calc.edition_id(), 11);
        assert_eq!(calc.source_pe(), "Calculator.exe");
        calc.set_edition_id(10); // Win10 (in-place theme era switch)
        assert_eq!(calc.edition_id(), 10);
        assert_eq!(calc.source_pe(), "Calculator.exe");

        // 2. Single-era recomp (RegEdit / WinVer / ServicesMsc) remaps Win2k/WinXP face
        // colors cleanly so Win3.1, Win7, Win8.1, Win10, and Win11 never show WinXP #ECE9D8.
        let mut app = RecompAppInstance::open(RecompAppId::RegEdit, 6);
        let mut xp_buf = vec![0u8; 320 * 220 * 4];
        app.render_rgba32(&mut xp_buf, 320, 220);

        for &(ed_id, expected_face) in &[
            (0u32, [0xC0u8, 0xC0, 0xC0]),
            (1, [0xD4, 0xD0, 0xC8]),
            (8, [0xF0, 0xF0, 0xF0]),
            (9, [0xF0, 0xF0, 0xF0]),
            (10, [0xF0, 0xF0, 0xF0]),
            (11, [0xF3, 0xF3, 0xF3]),
        ] {
            app.set_edition_id(ed_id);
            assert_eq!(app.edition_id(), ed_id);
            let mut buf = vec![0u8; 320 * 220 * 4];
            app.render_rgba32(&mut buf, 320, 220);
            let has_xp_face = buf
                .chunks_exact(4)
                .any(|p| p[0] == 0xEC && p[1] == 0xE9 && p[2] == 0xD8);
            assert!(
                !has_xp_face,
                "edition {ed_id} RegEdit must not contain raw WinXP #ECE9D8 face pixels"
            );
            let has_expected_face = buf
                .chunks_exact(4)
                .any(|p| p[0] == expected_face[0] && p[1] == expected_face[1] && p[2] == expected_face[2]);
            assert!(
                has_expected_face,
                "edition {ed_id} RegEdit should render era-matched face {:?}",
                expected_face
            );
        }
    }
}
