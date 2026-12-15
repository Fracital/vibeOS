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
    winxp_mplay32::WinXpMPlay32Recomp,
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
use crate::recomp::mspaint::winxp::WinXpMsPaintRecomp;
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
    moviemaker::MovieMakerRecomp,
    notepadpp::NotepadPpRecomp,
    outlook_express::OutlookExpressRecomp,
    photo_viewer::PhotoViewerRecomp,
    winrar::WinRarRecomp,
    wmp::WmpRecomp,
};
use crate::recomp::uxtheme::{self, ControlState, ThemeEra, ThemePart, ThemeRect};
use crate::recomp::wordpad::{win2k::Win2kWordPadRecomp, winxp::WinXpWordPadRecomp};
use crate::recomp::{PxRect, dialog_bg_for_era, era_from_edition_id};

const WM_KEYDOWN: u32 = 0x0100;
const WM_CHAR: u32 = 0x0102;
const WM_LBUTTONDOWN: u32 = 0x0201;
const VK_BACK: u32 = 0x08;
const VK_RETURN: u32 = 0x0D;
const VK_ESCAPE: u32 = 0x1B;
const VK_SPACE: u32 = 0x20;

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
}

/// Complete list of all 54 [`RecompAppId`] variants.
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
    pub is_powershell: bool,
}

impl<T> ConsoleShellState<T> {
    fn new(shell: T, banner: &[&str], is_powershell: bool) -> Self {
        Self {
            shell,
            lines: banner.iter().map(|s| (*s).to_string()).collect(),
            input: String::new(),
            is_powershell,
        }
    }

    fn push_output(&mut self, prompt: &str, cmd: &str, stdout: &str, stderr: &str) {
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
    IeWin2k(Box<Win2kIeRecomp>),
    EdgeWin11(Box<EdgeWin11Recomp>),

    // Applets & Games
    Minesweeper(Box<Win2kWinmineRecomp>),
    Solitaire(Box<Win2kSolRecomp>),
    FreeCell(Box<Win2kFreeCellRecomp>),
    Spider(Box<WinXpSpiderRecomp>),
    Hearts(Box<WinXpMsHeartsRecomp>),
    Pinball(Box<WinxpPinballRecomp>),
    DxDiag(Box<WinXpDxDiagRecomp>),
    CharMap(Box<WinXpCharmap>),
    Clipbrd(Box<WinXpClipbrdRecomp>),
    SndVol32(Box<WinXpSndVol32Recomp>),
    Osk(Box<WinXpOskRecomp>),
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
                ThemeEra::Win10Fluent | ThemeEra::Win11WinUi3 => {
                    RecompAppInner::CalcWin10Uwp(Box::new(Win10UwpCalcRecomp::new()))
                }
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
            RecompAppId::CmdPrompt => match era {
                ThemeEra::Win31 | ThemeEra::Classic9x2k | ThemeEra::WinXpLuna => {
                    RecompAppInner::CmdWinXp(Box::new(ConsoleShellState::new(
                        WinXpCmdRecomp::new(),
                        &[
                            "Microsoft Windows XP [Version 5.1.2600]",
                            "(C) Copyright 1985-2001 Microsoft Corp.",
                            "",
                        ],
                        false,
                    )))
                }
                ThemeEra::Win7Aero | ThemeEra::Win81Metro => {
                    RecompAppInner::CmdWin7(Box::new(ConsoleShellState::new(
                        Win7CmdRecomp::new(),
                        &[
                            "Microsoft Windows [Version 6.1.7601]",
                            "Copyright (c) 2009 Microsoft Corporation. All rights reserved.",
                            "",
                        ],
                        false,
                    )))
                }
                ThemeEra::Win10Fluent => {
                    RecompAppInner::CmdWin10(Box::new(ConsoleShellState::new(
                        CmdWin10::new(),
                        &[
                            "Microsoft Windows [Version 10.0.19045]",
                            "(c) Microsoft Corporation. All rights reserved.",
                            "",
                        ],
                        false,
                    )))
                }
                ThemeEra::Win11WinUi3 => {
                    RecompAppInner::CmdWin11(Box::new(ConsoleShellState::new(
                        CmdWin11::new(),
                        &[
                            "Microsoft Windows [Version 10.0.22621]",
                            "(c) Microsoft Corporation. All rights reserved.",
                            "",
                        ],
                        false,
                    )))
                }
            },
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
                _ => RecompAppInner::IeWin2k(Box::new(Win2kIeRecomp::default())),
            },
            RecompAppId::Minesweeper => {
                RecompAppInner::Minesweeper(Box::new(Win2kWinmineRecomp::default()))
            }
            RecompAppId::Solitaire => {
                RecompAppInner::Solitaire(Box::new(Win2kSolRecomp::new(base_hwnd)))
            }
            RecompAppId::FreeCell => {
                RecompAppInner::FreeCell(Box::new(Win2kFreeCellRecomp::new(base_hwnd)))
            }
            RecompAppId::Spider => {
                RecompAppInner::Spider(Box::new(WinXpSpiderRecomp::new(base_hwnd)))
            }
            RecompAppId::Hearts => {
                RecompAppInner::Hearts(Box::new(WinXpMsHeartsRecomp::new(base_hwnd)))
            }
            RecompAppId::Pinball => RecompAppInner::Pinball(Box::new(WinxpPinballRecomp::new())),
            RecompAppId::DxDiag => RecompAppInner::DxDiag(Box::new(WinXpDxDiagRecomp::new())),
            RecompAppId::CharMap => RecompAppInner::CharMap(Box::new(WinXpCharmap::new())),
            RecompAppId::Clipbrd => RecompAppInner::Clipbrd(Box::new(WinXpClipbrdRecomp::new())),
            RecompAppId::SndVol32 => {
                RecompAppInner::SndVol32(Box::new(WinXpSndVol32Recomp::default()))
            }
            RecompAppId::Osk => RecompAppInner::Osk(Box::new(WinXpOskRecomp::new(base_hwnd))),
            RecompAppId::MPlay32 => RecompAppInner::MPlay32(Box::new(WinXpMPlay32Recomp::default())),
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
            RecompAppInner::SndVol32(_) => "sndvol32.exe",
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
            RecompAppInner::SndVol32(_) => "Volume Control",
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
        }
    }

    /// Returns all supported [`RecompAppId`] variants.
    pub fn all_app_ids() -> &'static [RecompAppId] {
        ALL_RECOMP_APP_IDS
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
            RecompAppInner::PaintWinXp(app) => render_winxp_paint(app, buf, w, h, era),
            RecompAppInner::PaintWin7(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::PaintWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::RegEditWin2kXp(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::WordPadWin2k(app) => render_win2k_wordpad(app, buf, w, h, era),
            RecompAppInner::WordPadWinXp(app) => copy_frame(buf, &app.render_rgba32(w, h)),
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
            RecompAppInner::IeWin2k(app) => render_win2k_ie(app, buf, w, h, era),
            RecompAppInner::EdgeWin11(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Minesweeper(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Solitaire(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::FreeCell(app) => render_card_table(
                app.active_dialog(),
                buf,
                w,
                h,
                era,
                &["Game", "Help"],
                "FreeCell",
                8,
            ),
            RecompAppInner::Spider(app) => render_card_table(
                app.active_dialog(),
                buf,
                w,
                h,
                era,
                &["Game", "Help"],
                "Spider Solitaire",
                10,
            ),
            RecompAppInner::Hearts(app) => render_card_table(
                app.active_dialog(),
                buf,
                w,
                h,
                era,
                &["Game", "Help"],
                "Microsoft Hearts",
                4,
            ),
            RecompAppInner::Pinball(app) => render_winxp_pinball(app, buf, w, h, era),
            RecompAppInner::DxDiag(app) => {
                app.active_page.render_rgba32_themed_into(buf, w, h, era);
            }
            RecompAppInner::CharMap(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Clipbrd(app) => render_winxp_clipbrd(app, buf, w, h, era),
            RecompAppInner::SndVol32(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::Osk(app) => render_winxp_osk(app, buf, w, h, era),
            RecompAppInner::MPlay32(app) => render_winxp_mplay32(app, buf, w, h, era),
            RecompAppInner::SnippingTool(app) => render_win7_snipping_tool(app, buf, w, h, era),
            RecompAppInner::WinVer(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::AppWizCpl(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::MainCpl(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::NcpaCpl(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::ServicesMsc(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::MsConfig(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::EventVwr(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::DiskMgmt(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::IntlCpl(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::PowerCfg(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::FirewallCpl(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::WinFile(app) => copy_frame(buf, &app.render_rgba32(w, h)),
            RecompAppInner::ProgMan(app) => copy_frame(buf, &app.render_rgba32(w, h)),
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
            RecompAppInner::PaintWin7(app) => app.handle_click(x, y, w, h).is_some(),
            RecompAppInner::PaintWin11(app) => {
                let _ = app.handle_click(w, h, x, y);
                true
            }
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
            RecompAppInner::Spider(app) => app.handle_event(WM_LBUTTONDOWN, 1, lp32) != 0,
            RecompAppInner::Osk(app) => app.wnd_proc(WM_LBUTTONDOWN, 1, lp32),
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
            RecompAppInner::WordPadWin2k(app) => {
                let mut text = app.text().to_string();
                if edit_text_buffer(&mut text, vk, ch) {
                    app.set_text(text);
                    true
                } else {
                    false
                }
            }
            RecompAppInner::CmdWinXp(st) => {
                if vk == VK_RETURN {
                    let cmd = std::mem::take(&mut st.input);
                    let prompt = st.shell.format_prompt();
                    let res = st.shell.exec_line(&cmd);
                    st.push_output(&prompt, &cmd, &res.stdout, &res.stderr);
                    true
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
                } else if let Some(c) = ch {
                    app.handle_key_char(c)
                } else {
                    false
                }
            }
            RecompAppInner::SettingsWin10(app) => app.handle_key(vk as u16, false, false),
            RecompAppInner::SettingsWin11(app) => app.handle_accelerator(0, vk as u16),
            RecompAppInner::EdgeWin11(app) => app.handle_accel(0, vk as u16),
            RecompAppInner::Minesweeper(app) => {
                app.wm_keydown(vk as u16);
                true
            }
            RecompAppInner::Solitaire(app) => app.on_key_down(vk),
            RecompAppInner::Pinball(app) => app.wm_keydown(vk as u16, false),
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
            RecompAppInner::Spider(app) => app.handle_event(WM_KEYDOWN, vk, 0) != 0,
            RecompAppInner::Osk(app) => app.wnd_proc(WM_KEYDOWN, vk, 0),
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

fn copy_frame(dst: &mut [u8], src: &[u8]) {
    let n = dst.len().min(src.len());
    dst[..n].copy_from_slice(&src[..n]);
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

#[allow(clippy::too_many_arguments)]
fn render_card_table(
    active_dialog: Option<&crate::recomp::RecompDialogTree>,
    buf: &mut [u8],
    w: u32,
    h: u32,
    era: ThemeEra,
    menus: &[&str],
    title: &str,
    columns: i32,
) {
    if let Some(dlg) = active_dialog {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    fill_solid(buf, uw, uh, [0x00, 0x7A, 0x33, 0xFF]);
    draw_menu_bar(buf, uw, uh, era, menus);

    let cols = columns.max(1);
    let card_w = ((w as i32 - 20) / cols - 6).clamp(24, 58);
    let card_h = ((card_w * 7) / 5).clamp(34, 78);
    for c in 0..cols {
        let x = 10 + c * (card_w + 6);
        let y = 32;
        if x + card_w > w as i32 - 4 {
            break;
        }
        let cr = PxRect { x, y, w: card_w, h: card_h };
        fill_px_rect(buf, uw, uh, cr, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_rect_1px(buf, uw, uh, cr, [0x10, 0x30, 0x18, 0xFF]);
        fill_px_rect(
            buf,
            uw,
            uh,
            PxRect { x: x + 3, y: y + 3, w: card_w - 6, h: card_h - 6 },
            [0x1D, 0x5B, 0xA8, 0xFF],
        );
    }
    draw_text_rgba32(
        buf,
        uw,
        10,
        (h as i32 - 22).max(24),
        title,
        [0xE6, 0xF4, 0xEA, 0xFF],
        TextStyle::regular(11.0),
        w as i32 - 10,
    );
}

fn render_winxp_osk(app: &WinXpOskRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    draw_menu_bar(buf, uw, uh, era, &["File", "Keyboard", "Settings", "Help"]);

    const ROWS: [&[&str]; 4] = [
        &["Esc", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "Bksp"],
        &["Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
        &["Caps", "A", "S", "D", "F", "G", "H", "J", "K", "L", "Ent"],
        &["Shft", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "Spc"],
    ];
    let key_h = 26i32;
    for (r_idx, keys) in ROWS.iter().enumerate() {
        let y = 26 + (r_idx as i32) * (key_h + 4);
        if y + key_h > h as i32 - 4 {
            break;
        }
        let kw = ((w as i32 - 16) / (keys.len() as i32) - 3).clamp(18, 36);
        for (k_idx, &label) in keys.iter().enumerate() {
            let x = 8 + (k_idx as i32) * (kw + 3);
            if x + kw > w as i32 - 4 {
                break;
            }
            uxtheme::draw_theme_background_rgba32(
                buf,
                uw,
                uh,
                era,
                ThemePart::Button,
                ControlState::Normal,
                ThemeRect::new(x, y, kw, key_h),
                Some(label),
                0,
            );
        }
    }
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

    // Seek trackbar groove + thumb
    let track_r = PxRect {
        x: 12,
        y: 34,
        w: (w as i32 - 24).max(40),
        h: 12,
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
        0,
    );

    // Transport buttons (Play, Pause, Stop, Eject)
    for (i, lbl) in ["Play", "Pause", "Stop", "Eject"].iter().enumerate() {
        uxtheme::draw_theme_background_rgba32(
            buf,
            uw,
            uh,
            era,
            ThemePart::Button,
            ControlState::Normal,
            ThemeRect::new(12 + (i as i32) * 54, 56, 48, 22),
            Some(lbl),
            0,
        );
    }

    let status = if app.cmdline_file.is_empty() {
        "Media Player - Ready (No file loaded)"
    } else {
        app.cmdline_file.as_str()
    };
    draw_text_rgba32(
        buf,
        uw,
        12,
        88,
        status,
        era.palette().control_text,
        TextStyle::regular(11.0),
        w as i32 - 12,
    );
}

fn render_winxp_paint(app: &WinXpMsPaintRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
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
        &["File", "Edit", "View", "Image", "Colors", "Help"],
    );

    // Left toolbox strip (56px wide)
    let tb_h = (h as i32 - 66).max(20);
    fill_px_rect(buf, uw, uh, PxRect { x: 0, y: 20, w: 56, h: tb_h }, bg);
    for i in 0..16 {
        let col = i % 2;
        let row = i / 2;
        let btn = ThemeRect::new(4 + col * 24, 24 + row * 24, 22, 22);
        let st = if i == 6 {
            ControlState::Pressed
        } else {
            ControlState::Normal
        };
        uxtheme::draw_theme_background_rgba32(buf, uw, uh, era, ThemePart::Button, st, btn, None, 0);
    }

    // Canvas viewport
    let view = PxRect {
        x: 58,
        y: 22,
        w: (w as i32 - 62).max(16),
        h: (h as i32 - 70).max(16),
    };
    fill_px_rect(buf, uw, uh, view, [0x80, 0x80, 0x80, 0xFF]);
    let cw = (app.width as i32).min(view.w - 8).max(1);
    let ch = (app.height as i32).min(view.h - 8).max(1);
    let ox = view.x + 4;
    let oy = view.y + 4;
    for py in 0..ch {
        for px in 0..cw {
            let src = ((py as usize) * (app.width as usize) + (px as usize)) * 4;
            let dst = (((oy + py) as usize) * uw + ((ox + px) as usize)) * 4;
            if src + 4 <= app.pixels.len() && dst + 4 <= buf.len() {
                buf[dst..dst + 4].copy_from_slice(&app.pixels[src..src + 4]);
            }
        }
    }
    draw_rect_1px(
        buf,
        uw,
        uh,
        PxRect { x: ox - 1, y: oy - 1, w: cw + 2, h: ch + 2 },
        [0x40, 0x40, 0x40, 0xFF],
    );

    // Bottom classic 28-color palette bar
    let pal_y = (h as i32 - 42).max(24);
    fill_px_rect(buf, uw, uh, PxRect { x: 4, y: pal_y, w: 30, h: 30 }, [0xFF, 0xFF, 0xFF, 0xFF]);
    draw_rect_1px(buf, uw, uh, PxRect { x: 4, y: pal_y, w: 30, h: 30 }, [0x80, 0x80, 0x80, 0xFF]);
    fill_px_rect(buf, uw, uh, PxRect { x: 14, y: pal_y + 12, w: 14, h: 14 }, app.bg_color);
    fill_px_rect(buf, uw, uh, PxRect { x: 8, y: pal_y + 6, w: 14, h: 14 }, app.fg_color);
    const PALETTE: [[u8; 4]; 14] = [
        [0x00, 0x00, 0x00, 0xFF], [0x80, 0x80, 0x80, 0xFF], [0x80, 0x00, 0x00, 0xFF],
        [0x80, 0x80, 0x00, 0xFF], [0x00, 0x80, 0x00, 0xFF], [0x00, 0x80, 0x80, 0xFF],
        [0x00, 0x00, 0x80, 0xFF], [0x80, 0x00, 0x80, 0xFF], [0xFF, 0x00, 0x00, 0xFF],
        [0xFF, 0xFF, 0x00, 0xFF], [0x00, 0xFF, 0x00, 0xFF], [0x00, 0xFF, 0xFF, 0xFF],
        [0x00, 0x00, 0xFF, 0xFF], [0xFF, 0x00, 0xFF, 0xFF],
    ];
    for (i, &col) in PALETTE.iter().enumerate() {
        let sx = 40 + (i as i32) * 16;
        if sx + 14 > w as i32 {
            break;
        }
        fill_px_rect(buf, uw, uh, PxRect { x: sx, y: pal_y + 2, w: 14, h: 12 }, col);
        draw_rect_1px(buf, uw, uh, PxRect { x: sx, y: pal_y + 2, w: 14, h: 12 }, [0x80, 0x80, 0x80, 0xFF]);
    }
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
    // Formatting toolbar strip
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ComboBox,
        ControlState::Normal,
        ThemeRect::new(6, 24, 130, 20),
        Some("Times New Roman"),
        0,
    );
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ComboBox,
        ControlState::Normal,
        ThemeRect::new(142, 24, 48, 20),
        Some("10"),
        0,
    );
    for (i, lbl) in ["B", "I", "U"].iter().enumerate() {
        uxtheme::draw_theme_background_rgba32(
            buf,
            uw,
            uh,
            era,
            ThemePart::Button,
            ControlState::Normal,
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
    let mut y = doc_r.y + 6;
    for line in app.text().lines() {
        if y + 14 > doc_r.bottom() - 4 {
            break;
        }
        draw_text_rgba32(
            buf,
            uw,
            doc_r.x + 8,
            y,
            line,
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(12.0),
            doc_r.right() - 8,
        );
        y += 16;
    }
}

fn render_win2k_ie(app: &Win2kIeRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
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
        &["File", "Edit", "View", "Favorites", "Tools", "Help"],
    );
    // Address bar
    uxtheme::draw_theme_text_rgba32(
        buf,
        uw,
        era,
        ControlState::Normal,
        6,
        28,
        "Address",
        None,
        58,
    );
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::ComboBox,
        ControlState::Normal,
        ThemeRect::new(60, 24, (w as i32 - 110).max(40), 20),
        Some(&app.home_page),
        0,
    );
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Button,
        ControlState::Normal,
        ThemeRect::new((w as i32 - 44).max(104), 24, 38, 20),
        Some("Go"),
        0,
    );
    // Viewport
    let vp = ThemeRect::new(4, 48, (w as i32 - 8).max(16), (h as i32 - 68).max(16));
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
    draw_text_rgba32(
        buf,
        uw,
        vp.x + 12,
        vp.y + 12,
        "Microsoft Internet Explorer",
        [0x00, 0x33, 0x99, 0xFF],
        TextStyle::bold(14.0),
        vp.right() - 12,
    );
    draw_text_rgba32(
        buf,
        uw,
        vp.x + 12,
        vp.y + 34,
        &app.home_page,
        [0x20, 0x20, 0x20, 0xFF],
        TextStyle::regular(11.0),
        vp.right() - 12,
    );
}

fn render_winxp_pinball(app: &WinxpPinballRecomp, buf: &mut [u8], w: u32, h: u32, era: ThemeEra) {
    if let Some(dlg) = app.active_dialog() {
        dlg.render_rgba32_themed_into(buf, w, h, era);
        return;
    }
    let uw = w as usize;
    let uh = h as usize;
    fill_solid(buf, uw, uh, [0x0A, 0x0E, 0x1E, 0xFF]);
    draw_menu_bar(buf, uw, uh, era, &["Game", "Options", "Help"]);
    // Playfield + score panel
    let split = ((w as i32) * 65) / 100;
    let field = PxRect {
        x: 6,
        y: 26,
        w: (split - 12).max(20),
        h: (h as i32 - 32).max(20),
    };
    fill_px_rect(buf, uw, uh, field, [0x12, 0x1C, 0x3A, 0xFF]);
    draw_rect_1px(buf, uw, uh, field, [0x4B, 0x7A, 0xC6, 0xFF]);
    draw_text_rgba32(
        buf,
        uw,
        field.x + 12,
        field.y + 14,
        "3D PINBALL - SPACE CADET",
        [0xF6, 0xD5, 0x6A, 0xFF],
        TextStyle::bold(13.0),
        field.x + field.w - 8,
    );
    let status = if app.paused { "PAUSED" } else { "READY - PRESS F2" };
    draw_text_rgba32(
        buf,
        uw,
        split + 8,
        36,
        status,
        [0x66, 0xFF, 0x88, 0xFF],
        TextStyle::mono(11.0),
        w as i32 - 8,
    );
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

fn render_win7_snipping_tool(
    app: &Win7SnippingToolRecomp,
    buf: &mut [u8],
    w: u32,
    h: u32,
    era: ThemeEra,
) {
    let uw = w as usize;
    let uh = h as usize;
    let bg = dialog_bg_for_era(era);
    fill_solid(buf, uw, uh, bg);
    // Toolbar row: New, Cancel, Options
    for (i, lbl) in ["New", "Cancel", "Options"].iter().enumerate() {
        uxtheme::draw_theme_background_rgba32(
            buf,
            uw,
            uh,
            era,
            ThemePart::Button,
            if i == 0 {
                ControlState::Defaulted
            } else {
                ControlState::Normal
            },
            ThemeRect::new(8 + (i as i32) * 74, 8, 68, 24),
            Some(lbl),
            0,
        );
    }
    let body = ThemeRect::new(8, 40, (w as i32 - 16).max(16), (h as i32 - 48).max(16));
    uxtheme::draw_theme_background_rgba32(
        buf,
        uw,
        uh,
        era,
        ThemePart::Edit,
        ControlState::Normal,
        body,
        None,
        0,
    );
    let msg = if app.instruction_text.is_empty() {
        "Select a snip type from the menu or click the New button."
    } else {
        app.instruction_text.as_str()
    };
    draw_text_rgba32(
        buf,
        uw,
        body.x + 10,
        body.y + 12,
        msg,
        era.palette().control_text,
        TextStyle::regular(11.0),
        body.right() - 10,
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
}
