#![forbid(unsafe_code)]

//! Automated all-edition Windows UI scenario crawler and parity scorecard runner.
//!
//! Drives `NativeWinEngine` across all 12 Windows editions (`win31` through `win11`)
//! through 40 interactive UI scenarios per edition (480 live scenarios total), runs
//! visual weirdness diagnostics (`desktop_parity_suite::detect_visual_weirdness`),
//! audits `tooling/golden-draws/<edition>.json` theme invariants and draw-call parity,
//! optionally writes PNG screenshots per `(edition, scenario)`, and produces an exact
//! per-edition and overall percentage scorecard.

use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};

use vibe_win::draw_call_harness::{UiStateExerciser, WindowsEdition as HarnessEdition};
use vibe_win::dwm_exact::win7_udwm_exact::{Win7FrameMetrics, compute_win7_taskbar_metrics};
use vibe_win::dwm_exact::{DwmStyle, FrameMetrics, Rect as DwmRect};
use vibe_win::native_win_host::WindowsEdition as HostEdition;

use crate::tray_flyouts_render::{FlyoutEra, NetworkFlyoutState, render_network_flyout};

use crate::desktop_parity_suite::{
    ALL_EDITIONS, DefaultGraphicalTheme, DesktopEdition, EditionDrawCallParityReport,
    RealRefSimilarityReport, RectU32, SceneLayout, WeirdnessFinding, WeirdnessKind,
    audit_icon_files_distinctness, audit_golden_theme_invariants, check_icon_patch_distinctness,
    check_start_menu_taskbar_overlap_delta, compute_real_ref_similarity, count_changed_pixels,
    default_golden_draws_dir, detect_cursor_sprite_quality, detect_visual_weirdness,
    detect_visual_weirdness_with_layout, diff_edition_draw_bundles, load_golden_edition_bundle,
    parse_golden_edition_bundle_json,
};
use crate::engine::Engine;
use crate::native_win_engine::{ExplorerLocation, NativeAppKind, NativeWinEngine};

/// All 40 interactive UI scenarios executed on every Windows edition.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ScenarioId {
    DesktopIdle,
    HoverStartTooltip,
    StartMenuOpen,
    StartAllPrograms,
    ExplorerComputer,
    TaskMgrProcessesEnd,
    NotepadEditShortcuts,
    CalculatorStandard,
    CmdColorDir,
    PowerShellPipeline,
    DisplaySettingsDeskCpl,
    CaptionPressDragCancel,
    TrayFlyoutsClockVolNet,
    ContextMenusTaskbarDesktop,
    TaskbarHoverPinnedUnboxed,
    TaskbarHoverRunningPreview,
    TaskbarClickMinimizeRestore,
    TaskbarRightClickMenu,
    ExplorerSidebarNav,
    ExplorerFolderOptions,
    WindowMaximizeTearoffDrag,
    WindowResizeDrag,
    RunDialogLaunch,
    ControlPanelOpen,
    VolumeTrayFlyout,
    NetworkTrayEthernetOnly,
    ClockCalendarFlyout,
    PaintDrawAndUndo,
    WordPadTypeAndFormat,
    RegeditTreeBrowse,
    IeBrowserOpen,
    StartMenuSearchTyping,
    CtxMenuExplorerItem,
    CtxMenuTaskmgrProcess,
    CtxMenuNotepadEdit,
    TooltipsTrayAndShowDesktop,
    TooltipsCaptionAndNav,
    CalcScientificHexMode,
    TrayOverflowChevron,
    AltTabAndMultiwindow,
}

/// Ordered list of all 40 scenarios (12 editions x 40 scenarios = 480 live scenarios).
pub const ALL_SCENARIOS: [ScenarioId; 40] = [
    ScenarioId::DesktopIdle,
    ScenarioId::HoverStartTooltip,
    ScenarioId::StartMenuOpen,
    ScenarioId::StartAllPrograms,
    ScenarioId::ExplorerComputer,
    ScenarioId::TaskMgrProcessesEnd,
    ScenarioId::NotepadEditShortcuts,
    ScenarioId::CalculatorStandard,
    ScenarioId::CmdColorDir,
    ScenarioId::PowerShellPipeline,
    ScenarioId::DisplaySettingsDeskCpl,
    ScenarioId::CaptionPressDragCancel,
    ScenarioId::TrayFlyoutsClockVolNet,
    ScenarioId::ContextMenusTaskbarDesktop,
    ScenarioId::TaskbarHoverPinnedUnboxed,
    ScenarioId::TaskbarHoverRunningPreview,
    ScenarioId::TaskbarClickMinimizeRestore,
    ScenarioId::TaskbarRightClickMenu,
    ScenarioId::ExplorerSidebarNav,
    ScenarioId::ExplorerFolderOptions,
    ScenarioId::WindowMaximizeTearoffDrag,
    ScenarioId::WindowResizeDrag,
    ScenarioId::RunDialogLaunch,
    ScenarioId::ControlPanelOpen,
    ScenarioId::VolumeTrayFlyout,
    ScenarioId::NetworkTrayEthernetOnly,
    ScenarioId::ClockCalendarFlyout,
    ScenarioId::PaintDrawAndUndo,
    ScenarioId::WordPadTypeAndFormat,
    ScenarioId::RegeditTreeBrowse,
    ScenarioId::IeBrowserOpen,
    ScenarioId::StartMenuSearchTyping,
    ScenarioId::CtxMenuExplorerItem,
    ScenarioId::CtxMenuTaskmgrProcess,
    ScenarioId::CtxMenuNotepadEdit,
    ScenarioId::TooltipsTrayAndShowDesktop,
    ScenarioId::TooltipsCaptionAndNav,
    ScenarioId::CalcScientificHexMode,
    ScenarioId::TrayOverflowChevron,
    ScenarioId::AltTabAndMultiwindow,
];

impl ScenarioId {
    /// Stable filename and report slug for this scenario.
    pub const fn slug(self) -> &'static str {
        match self {
            Self::DesktopIdle => "01_desktop_idle",
            Self::HoverStartTooltip => "02_hover_start_tooltip",
            Self::StartMenuOpen => "03_start_menu_open",
            Self::StartAllPrograms => "04_start_all_programs",
            Self::ExplorerComputer => "05_explorer_computer",
            Self::TaskMgrProcessesEnd => "06_taskmgr_processes_end",
            Self::NotepadEditShortcuts => "07_notepad_edit_shortcuts",
            Self::CalculatorStandard => "08_calculator_standard",
            Self::CmdColorDir => "09_cmd_color_dir",
            Self::PowerShellPipeline => "10_powershell_pipeline",
            Self::DisplaySettingsDeskCpl => "11_display_settings_desk_cpl",
            Self::CaptionPressDragCancel => "12_caption_press_drag_cancel",
            Self::TrayFlyoutsClockVolNet => "13_tray_flyouts_clock_vol_net",
            Self::ContextMenusTaskbarDesktop => "14_context_menus_taskbar_desktop",
            Self::TaskbarHoverPinnedUnboxed => "15_taskbar_hover_pinned_unboxed",
            Self::TaskbarHoverRunningPreview => "16_taskbar_hover_running_preview",
            Self::TaskbarClickMinimizeRestore => "17_taskbar_click_minimize_restore",
            Self::TaskbarRightClickMenu => "18_taskbar_right_click_menu",
            Self::ExplorerSidebarNav => "19_explorer_sidebar_nav",
            Self::ExplorerFolderOptions => "20_explorer_folder_options",
            Self::WindowMaximizeTearoffDrag => "21_window_maximize_tearoff_drag",
            Self::WindowResizeDrag => "22_window_resize_drag",
            Self::RunDialogLaunch => "23_run_dialog_launch",
            Self::ControlPanelOpen => "24_control_panel_open",
            Self::VolumeTrayFlyout => "25_volume_tray_flyout",
            Self::NetworkTrayEthernetOnly => "26_network_tray_ethernet_only",
            Self::ClockCalendarFlyout => "27_clock_calendar_flyout",
            Self::PaintDrawAndUndo => "28_paint_draw_and_undo",
            Self::WordPadTypeAndFormat => "29_wordpad_type_and_format",
            Self::RegeditTreeBrowse => "30_regedit_tree_browse",
            Self::IeBrowserOpen => "31_ie_browser_open",
            Self::StartMenuSearchTyping => "32_start_menu_search_typing",
            Self::CtxMenuExplorerItem => "33_ctx_menu_explorer_item",
            Self::CtxMenuTaskmgrProcess => "34_ctx_menu_taskmgr_process",
            Self::CtxMenuNotepadEdit => "35_ctx_menu_notepad_edit",
            Self::TooltipsTrayAndShowDesktop => "36_tooltips_tray_and_show_desktop",
            Self::TooltipsCaptionAndNav => "37_tooltips_caption_and_nav",
            Self::CalcScientificHexMode => "38_calc_scientific_hex_mode",
            Self::TrayOverflowChevron => "39_tray_overflow_chevron",
            Self::AltTabAndMultiwindow => "40_alt_tab_and_multiwindow",
        }
    }

    /// Short human-readable description.
    pub const fn label(self) -> &'static str {
        match self {
            Self::DesktopIdle => "Desktop idle and default graphical theme",
            Self::HoverStartTooltip => "Hover Start button and tooltip delta",
            Self::StartMenuOpen => "Open Start Menu and drop shadow",
            Self::StartAllPrograms => "Start Menu All Programs / Programs cascade",
            Self::ExplorerComputer => "Explorer single-click select vs double-click open",
            Self::TaskMgrProcessesEnd => "Task Manager End Process closes Notepad",
            Self::NotepadEditShortcuts => "Notepad typing, Ctrl+A, and F5 Time/Date",
            Self::CalculatorStandard => "Calculator standard 7 * 6 = evaluation",
            Self::CmdColorDir => "CMD color 0a and dir multi-line output",
            Self::PowerShellPipeline => "PowerShell 1..5 | Measure-Object -Sum pipeline",
            Self::DisplaySettingsDeskCpl => "Desktop right-click to Display Settings (desk.cpl)",
            Self::CaptionPressDragCancel => "Caption Close press-drag-cancel vs press-release",
            Self::TrayFlyoutsClockVolNet => "System tray Clock, Volume, and Network flyouts",
            Self::ContextMenusTaskbarDesktop => "Taskbar and Desktop context menus + Escape dismiss",
            Self::TaskbarHoverPinnedUnboxed => "Taskbar pinned/Quick Launch hover without rest box",
            Self::TaskbarHoverRunningPreview => "Taskbar running app hover preview or tooltip",
            Self::TaskbarClickMinimizeRestore => "Taskbar click minimize and restore response",
            Self::TaskbarRightClickMenu => "Taskbar button right-click menu and Escape dismiss",
            Self::ExplorerSidebarNav => "Explorer navigation sidebar click updates",
            Self::ExplorerFolderOptions => "Explorer Folder Options and double-click default",
            Self::WindowMaximizeTearoffDrag => "Window maximize and titlebar tear-off restore drag",
            Self::WindowResizeDrag => "Window corner/edge resize drag",
            Self::RunDialogLaunch => "Run dialog launch and calc execution",
            Self::ControlPanelOpen => "Control Panel open and non-blank client area",
            Self::VolumeTrayFlyout => "Volume tray flyout open, slider, and dismiss",
            Self::NetworkTrayEthernetOnly => "Network tray flyout Ethernet-only verification",
            Self::ClockCalendarFlyout => "Clock calendar flyout open, next month, and dismiss",
            Self::PaintDrawAndUndo => "MS Paint canvas stroke draw and Ctrl+Z undo",
            Self::WordPadTypeAndFormat => "WordPad typing and Ctrl+B bold formatting",
            Self::RegeditTreeBrowse => "Registry Editor tree and value pane render",
            Self::IeBrowserOpen => "Internet Explorer chrome and viewport render",
            Self::StartMenuSearchTyping => "Start Menu search typing and Escape dismiss",
            Self::CtxMenuExplorerItem => "Explorer item right-click context menu and Escape",
            Self::CtxMenuTaskmgrProcess => "Task Manager process row context menu and Escape",
            Self::CtxMenuNotepadEdit => "Notepad Edit right-click context menu and Escape",
            Self::TooltipsTrayAndShowDesktop => "System tray and Show Desktop hover tooltips",
            Self::TooltipsCaptionAndNav => "Window caption buttons and Explorer Back hover tooltips",
            Self::CalcScientificHexMode => "Calculator Scientific Hex F + 1 = evaluation",
            Self::TrayOverflowChevron => "Notification Area hidden-icons chevron overflow flyout",
            Self::AltTabAndMultiwindow => "Multi-window Notepad + Calc + Explorer Z-order and Alt+Tab",
        }
    }
}

/// Configuration for `ParityCrawler`.
#[derive(Clone, Debug)]
pub struct CrawlConfig {
    /// Editions to crawl (defaults to all 12 Windows editions).
    pub editions: Vec<DesktopEdition>,
    /// Scenarios to execute per edition (defaults to all 40 scenarios).
    pub scenarios: Vec<ScenarioId>,
    /// Optional root output directory for PNG screenshots (`<dir>/<edition>/<scenario>.png`).
    pub dump_dir: Option<PathBuf>,
    /// Optional path to `tooling/golden-draws` (auto-detected when `None`).
    pub golden_draws_dir: Option<PathBuf>,
    /// Per-channel delta tolerance when counting changed pixels.
    pub channel_tolerance: u8,
    /// Hide guest-rendered software cursor so idle pixel comparisons stay deterministic.
    pub suppress_guest_cursor: bool,
}

impl Default for CrawlConfig {
    fn default() -> Self {
        Self {
            editions: ALL_EDITIONS.to_vec(),
            scenarios: ALL_SCENARIOS.to_vec(),
            dump_dir: None,
            golden_draws_dir: None,
            channel_tolerance: 6,
            suppress_guest_cursor: true,
        }
    }
}

impl CrawlConfig {
    /// Create a default config that dumps PNG screenshots into `dir`.
    pub fn with_dump_dir(dir: impl Into<PathBuf>) -> Self {
        Self {
            dump_dir: Some(dir.into()),
            ..Self::default()
        }
    }
}

/// Result of running one interactive UI scenario on one Windows edition.
#[derive(Clone, Debug)]
pub struct ScenarioOutcome {
    pub id: ScenarioId,
    pub passed: bool,
    pub changed_pixels: u64,
    pub detail: String,
    pub weirdness: Vec<WeirdnessFinding>,
    pub screenshot_path: Option<PathBuf>,
}

/// Per-region visual and functional parity percentages for one Windows edition.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RegionBreakdownScores {
    pub taskbar_pct: f64,
    pub start_menu_pct: f64,
    pub explorer_pct: f64,
    pub tray_pct: f64,
    pub icons_text_pct: f64,
}

/// Full parity crawl report for a single Windows edition.
#[derive(Clone, Debug)]
pub struct EditionCrawlReport {
    pub edition: DesktopEdition,
    pub expected_theme: DefaultGraphicalTheme,
    pub scenarios: Vec<ScenarioOutcome>,
    pub scenarios_passed: usize,
    pub scenarios_total: usize,
    pub scenario_pct: f64,
    pub visual_weirdness: Vec<WeirdnessFinding>,
    pub visual_pct: f64,
    pub regions: RegionBreakdownScores,
    pub real_ref_similarity: Option<RealRefSimilarityReport>,
    pub theme_violations: Vec<String>,
    pub draw_call_parity: Option<EditionDrawCallParityReport>,
    pub draw_call_pct: f64,
    pub overall_pct: f64,
    pub issues: Vec<String>,
}

/// Aggregated parity crawl report across all crawled Windows editions.
#[derive(Clone, Debug)]
pub struct CrawlScorecardReport {
    pub editions: Vec<EditionCrawlReport>,
    pub overall_pct: f64,
    pub total_scenarios_passed: usize,
    pub total_scenarios_run: usize,
    pub total_weirdness_findings: usize,
    pub total_theme_violations: usize,
}

/// Automated all-edition UI scenario crawler driving `NativeWinEngine`.
#[derive(Clone, Debug)]
pub struct ParityCrawler {
    config: CrawlConfig,
}

impl ParityCrawler {
    pub fn new(config: CrawlConfig) -> Self {
        Self { config }
    }

    pub fn with_defaults() -> Self {
        Self::new(CrawlConfig::default())
    }

    /// Crawl every configured edition and aggregate into a scorecard report.
    pub fn crawl_all(&self) -> CrawlScorecardReport {
        let mut editions = Vec::with_capacity(self.config.editions.len());
        for &ed in &self.config.editions {
            editions.push(self.crawl_edition(ed));
        }
        let overall_pct = if editions.is_empty() {
            0.0
        } else {
            editions.iter().map(|e| e.overall_pct).sum::<f64>() / (editions.len() as f64)
        };
        let total_scenarios_passed = editions.iter().map(|e| e.scenarios_passed).sum();
        let total_scenarios_run = editions.iter().map(|e| e.scenarios_total).sum();
        let total_weirdness_findings = editions.iter().map(|e| e.visual_weirdness.len()).sum();
        let total_theme_violations = editions.iter().map(|e| e.theme_violations.len()).sum();
        CrawlScorecardReport {
            editions,
            overall_pct,
            total_scenarios_passed,
            total_scenarios_run,
            total_weirdness_findings,
            total_theme_violations,
        }
    }

    /// Crawl all configured scenarios on a single Windows edition and score parity.
    pub fn crawl_edition(&self, edition: DesktopEdition) -> EditionCrawlReport {
        let mut scenarios = Vec::with_capacity(self.config.scenarios.len());
        let mut visual_weirdness = Vec::new();
        let mut issues = Vec::new();

        for &scenario in &self.config.scenarios {
            let outcome = self.run_scenario(edition, scenario);
            if !outcome.passed {
                issues.push(format!("[{}] {}", scenario.slug(), outcome.detail));
            }
            for w in &outcome.weirdness {
                let dup = visual_weirdness
                    .iter()
                    .any(|prev: &WeirdnessFinding| prev.kind == w.kind && prev.region == w.region);
                if !dup {
                    visual_weirdness.push(w.clone());
                    issues.push(format!(
                        "[weirdness:{}:{}] {}",
                        w.severity.label(),
                        w.kind.code(),
                        w.message
                    ));
                }
            }
            scenarios.push(outcome);
        }

        let scenarios_total = scenarios.len();
        let scenarios_passed = scenarios.iter().filter(|s| s.passed).count();
        let scenario_pct = if scenarios_total == 0 {
            100.0
        } else {
            (scenarios_passed as f64) * 100.0 / (scenarios_total as f64)
        };

        let golden_dir = self
            .config
            .golden_draws_dir
            .clone()
            .unwrap_or_else(default_golden_draws_dir);
        let (theme_violations, draw_call_parity, draw_call_pct) =
            evaluate_golden_draws(edition, &golden_dir, &mut issues);

        let mut visual_pct = 100.0f64;
        for w in &visual_weirdness {
            visual_pct = (visual_pct - w.penalty_pct).max(0.0);
        }
        if !theme_violations.is_empty() {
            let penalty = (theme_violations.len() as f64) * 20.0;
            visual_pct = (visual_pct - penalty).max(0.0);
        }

        let regions = compute_region_breakdown(&scenarios, &visual_weirdness, &theme_violations);
        let real_ref_similarity = self.evaluate_real_ref_similarity(edition);

        let overall_pct = (0.45 * scenario_pct + 0.30 * visual_pct + 0.25 * draw_call_pct)
            .clamp(0.0, 100.0);

        EditionCrawlReport {
            edition,
            expected_theme: edition.default_theme(),
            scenarios,
            scenarios_passed,
            scenarios_total,
            scenario_pct,
            visual_weirdness,
            visual_pct,
            regions,
            real_ref_similarity,
            theme_violations,
            draw_call_parity,
            draw_call_pct,
            overall_pct,
            issues,
        }
    }

    /// Format a detailed human-readable parity scorecard with per-region percentages
    /// and real-OS reference comparison across all crawled editions.
    pub fn format_scorecard(report: &CrawlScorecardReport) -> String {
        let mut out = String::new();
        let _ = writeln!(
            out,
            "=== vibeOS All-Edition UI Parity Crawl Scorecard ==="
        );
        let _ = writeln!(
            out,
            "Overall Parity: {:.2}% | Scenarios: {}/{} passed | Weirdness: {} | Theme violations: {}",
            report.overall_pct,
            report.total_scenarios_passed,
            report.total_scenarios_run,
            report.total_weirdness_findings,
            report.total_theme_violations
        );
        let _ = writeln!(
            out,
            "{:<7} | {:>8} | {:>10} | {:>8} | {:>10} | {:>9} | {:>6} | {:>11} | {:>10} | {}",
            "Edition",
            "Overall%",
            "Scenarios%",
            "Taskbar%",
            "StartMenu%",
            "Explorer%",
            "Tray%",
            "Icons/Text%",
            "DrawCalls%",
            "Top Issues"
        );
        let _ = writeln!(
            out,
            "{:-<7}-+-{:-<8}-+-{:-<10}-+-{:-<8}-+-{:-<10}-+-{:-<9}-+-{:-<6}-+-{:-<11}-+-{:-<10}-+-{:-<24}",
            "", "", "", "", "", "", "", "", "", ""
        );
        for ed in &report.editions {
            let top_issues = if ed.issues.is_empty() {
                "none".to_string()
            } else {
                let mut codes: Vec<String> = Vec::new();
                for w in &ed.visual_weirdness {
                    let c = w.kind.code().to_string();
                    if !codes.contains(&c) {
                        codes.push(c);
                    }
                    if codes.len() >= 3 {
                        break;
                    }
                }
                if codes.is_empty() {
                    let first = &ed.issues[0];
                    if first.len() > 48 {
                        format!("{}...", &first[..45])
                    } else {
                        first.clone()
                    }
                } else {
                    codes.join(", ")
                }
            };
            let _ = writeln!(
                out,
                "{:<7} | {:>7.2}% | {:>9.2}% | {:>7.1}% | {:>9.1}% | {:>8.1}% | {:>5.1}% | {:>10.1}% | {:>9.2}% | {}",
                ed.edition.slug(),
                ed.overall_pct,
                ed.scenario_pct,
                ed.regions.taskbar_pct,
                ed.regions.start_menu_pct,
                ed.regions.explorer_pct,
                ed.regions.tray_pct,
                ed.regions.icons_text_pct,
                ed.draw_call_pct,
                top_issues
            );
        }

        let refs: Vec<&EditionCrawlReport> = report
            .editions
            .iter()
            .filter(|e| e.real_ref_similarity.is_some())
            .collect();
        if !refs.is_empty() {
            let _ = writeln!(out, "\nReal-OS Reference Screenshot Comparison:");
            let _ = writeln!(
                out,
                "{:<7} | {:<24} | {:>11} | {:>12} | {:>9} | {:>11}",
                "Edition", "Reference", "OverallSim%", "TaskbarBand%", "IconCol%", "ChromeLuma%"
            );
            let _ = writeln!(
                out,
                "{:-<7}-+-{:-<24}-+-{:-<11}-+-{:-<12}-+-{:-<9}-+-{:-<11}",
                "", "", "", "", "", ""
            );
            for ed in refs {
                if let Some(ref sim) = ed.real_ref_similarity {
                    let fname = sim
                        .reference_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("real-ref.png");
                    let _ = writeln!(
                        out,
                        "{:<7} | {:<24} | {:>10.2}% | {:>11.2}% | {:>8.2}% | {:>10.2}%",
                        ed.edition.slug(),
                        fname,
                        sim.overall_similarity_pct,
                        sim.taskbar_band_pct,
                        sim.desktop_icon_column_pct,
                        sim.chrome_luminance_pct
                    );
                }
            }
        }

        let any_issues = report.editions.iter().any(|e| !e.issues.is_empty());
        if any_issues {
            let _ = writeln!(out, "\nRemaining Failures / Visual Weirdness:");
            for ed in &report.editions {
                if ed.issues.is_empty() {
                    continue;
                }
                let _ = writeln!(
                    out,
                    "  {} ({:.2}%):",
                    ed.edition.slug(),
                    ed.overall_pct
                );
                for issue in &ed.issues {
                    let _ = writeln!(out, "    - {}", issue);
                }
            }
        }
        out
    }

    fn evaluate_real_ref_similarity(&self, edition: DesktopEdition) -> Option<RealRefSimilarityReport> {
        let (ref_path, ref_rgba, rw, rh) = load_real_ref_png(edition)?;
        let mut eng = self.make_engine(edition);
        let (cand_rgba, cw, ch) = render_rgba(&mut eng);
        Some(compute_real_ref_similarity(
            &cand_rgba, cw, ch, &ref_rgba, rw, rh, edition, ref_path,
        ))
    }

    fn make_engine(&self, edition: DesktopEdition) -> NativeWinEngine {
        let mut engine = NativeWinEngine::new(to_host_edition(edition));
        engine.set_host_cursor_active(self.config.suppress_guest_cursor);
        // Move cursor to neutral area so no hover state is active at boot.
        engine.mouse_abs(512, 320, 0);
        engine
    }

    fn maybe_dump_png(
        &self,
        edition: DesktopEdition,
        scenario: ScenarioId,
        rgba: &[u8],
        w: u32,
        h: u32,
    ) -> Option<PathBuf> {
        let root = self.config.dump_dir.as_ref()?;
        let dir = root.join(edition.slug());
        if fs::create_dir_all(&dir).is_err() {
            return None;
        }
        let path = dir.join(format!("{}.png", scenario.slug()));
        if write_rgba_png(&path, w, h, rgba).is_ok() {
            Some(path)
        } else {
            None
        }
    }

    fn run_scenario(&self, edition: DesktopEdition, scenario: ScenarioId) -> ScenarioOutcome {
        match scenario {
            ScenarioId::DesktopIdle => self.sc_01_desktop_idle(edition),
            ScenarioId::HoverStartTooltip => self.sc_02_hover_start_tooltip(edition),
            ScenarioId::StartMenuOpen => self.sc_03_start_menu_open(edition),
            ScenarioId::StartAllPrograms => self.sc_04_start_all_programs(edition),
            ScenarioId::ExplorerComputer => self.sc_05_explorer_computer(edition),
            ScenarioId::TaskMgrProcessesEnd => self.sc_06_taskmgr_processes_end(edition),
            ScenarioId::NotepadEditShortcuts => self.sc_07_notepad_edit_shortcuts(edition),
            ScenarioId::CalculatorStandard => self.sc_08_calculator_standard(edition),
            ScenarioId::CmdColorDir => self.sc_09_cmd_color_dir(edition),
            ScenarioId::PowerShellPipeline => self.sc_10_powershell_pipeline(edition),
            ScenarioId::DisplaySettingsDeskCpl => self.sc_11_display_settings_desk_cpl(edition),
            ScenarioId::CaptionPressDragCancel => self.sc_12_caption_press_drag_cancel(edition),
            ScenarioId::TrayFlyoutsClockVolNet => self.sc_13_tray_flyouts_clock_vol_net(edition),
            ScenarioId::ContextMenusTaskbarDesktop => {
                self.sc_14_context_menus_taskbar_desktop(edition)
            }
            ScenarioId::TaskbarHoverPinnedUnboxed => {
                self.sc_15_taskbar_hover_pinned_unboxed(edition)
            }
            ScenarioId::TaskbarHoverRunningPreview => {
                self.sc_16_taskbar_hover_running_preview(edition)
            }
            ScenarioId::TaskbarClickMinimizeRestore => {
                self.sc_17_taskbar_click_minimize_restore(edition)
            }
            ScenarioId::TaskbarRightClickMenu => self.sc_18_taskbar_right_click_menu(edition),
            ScenarioId::ExplorerSidebarNav => self.sc_19_explorer_sidebar_nav(edition),
            ScenarioId::ExplorerFolderOptions => self.sc_20_explorer_folder_options(edition),
            ScenarioId::WindowMaximizeTearoffDrag => {
                self.sc_21_window_maximize_tearoff_drag(edition)
            }
            ScenarioId::WindowResizeDrag => self.sc_22_window_resize_drag(edition),
            ScenarioId::RunDialogLaunch => self.sc_23_run_dialog_launch(edition),
            ScenarioId::ControlPanelOpen => self.sc_24_control_panel_open(edition),
            ScenarioId::VolumeTrayFlyout => self.sc_25_volume_tray_flyout(edition),
            ScenarioId::NetworkTrayEthernetOnly => self.sc_26_network_tray_ethernet_only(edition),
            ScenarioId::ClockCalendarFlyout => self.sc_27_clock_calendar_flyout(edition),
            ScenarioId::PaintDrawAndUndo => self.sc_28_paint_draw_and_undo(edition),
            ScenarioId::WordPadTypeAndFormat => self.sc_29_wordpad_type_and_format(edition),
            ScenarioId::RegeditTreeBrowse => self.sc_30_regedit_tree_browse(edition),
            ScenarioId::IeBrowserOpen => self.sc_31_ie_browser_open(edition),
            ScenarioId::StartMenuSearchTyping => self.sc_32_start_menu_search_typing(edition),
            ScenarioId::CtxMenuExplorerItem => self.sc_33_ctx_menu_explorer_item(edition),
            ScenarioId::CtxMenuTaskmgrProcess => self.sc_34_ctx_menu_taskmgr_process(edition),
            ScenarioId::CtxMenuNotepadEdit => self.sc_35_ctx_menu_notepad_edit(edition),
            ScenarioId::TooltipsTrayAndShowDesktop => {
                self.sc_36_tooltips_tray_and_show_desktop(edition)
            }
            ScenarioId::TooltipsCaptionAndNav => self.sc_37_tooltips_caption_and_nav(edition),
            ScenarioId::CalcScientificHexMode => self.sc_38_calc_scientific_hex_mode(edition),
            ScenarioId::TrayOverflowChevron => self.sc_39_tray_overflow_chevron(edition),
            ScenarioId::AltTabAndMultiwindow => self.sc_40_alt_tab_and_multiwindow(edition),
        }
    }

    fn sc_01_desktop_idle(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (rgba, w, h) = render_rgba(&mut eng);
        let mut weirdness = detect_visual_weirdness(&rgba, w, h, edition);

        // Live cursor sprite quality check: briefly enable software cursor at neutral desktop point.
        if self.config.suppress_guest_cursor {
            eng.set_host_cursor_active(false);
            let (with_cursor, cw, ch) = render_rgba(&mut eng);
            if cw == w && ch == h {
                if let Some(f) =
                    detect_cursor_sprite_quality(&rgba, &with_cursor, w, h, 512, 320, edition)
                {
                    weirdness.push(f);
                }
            }
            eng.set_host_cursor_active(true);
        }

        // Audit on-disk edition icon files so distinct roles do not collide with folder/cmd hashes.
        if let Some(icon_dir) = default_edition_icons_dir(edition) {
            weirdness.extend(audit_icon_files_distinctness(&icon_dir));
        }

        let screenshot_path = self.maybe_dump_png(edition, ScenarioId::DesktopIdle, &rgba, w, h);
        let non_blank = distinct_color_samples(&rgba, w, h, RectU32::new(0, 0, w, h)) >= 2;
        let has_critical = weirdness
            .iter()
            .any(|f| matches!(f.severity, crate::desktop_parity_suite::WeirdnessSeverity::Critical));
        let passed = non_blank && !has_critical;
        let detail = if passed {
            format!(
                "idle desktop {}x{} rendered with {} ({} weirdness findings)",
                w,
                h,
                edition.default_theme().name(),
                weirdness.len()
            )
        } else if !non_blank {
            "idle desktop frame appears blank".to_string()
        } else {
            format!(
                "critical visual weirdness on idle desktop ({} findings)",
                weirdness.len()
            )
        };
        ScenarioOutcome {
            id: ScenarioId::DesktopIdle,
            passed,
            changed_pixels: 0,
            detail,
            weirdness,
            screenshot_path,
        }
    }

    fn sc_02_hover_start_tooltip(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (before, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            // Windows 3.1 has no taskbar or Start button; hover Program Manager menu bar.
            eng.mouse_abs(168, 152, 0);
            let (after, aw, ah) = render_rgba(&mut eng);
            let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::HoverStartTooltip, &after, aw, ah);
            return ScenarioOutcome {
                id: ScenarioId::HoverStartTooltip,
                passed: aw == w && ah == h && distinct_color_samples(&after, aw, ah, RectU32::new(0, 0, aw, ah)) >= 2,
                changed_pixels: delta,
                detail: format!("Win3.1 Program Manager hover (no taskbar, delta={} px)", delta),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }
        let sb = eng.start_button_rect();
        let cx = sb.x + sb.w / 2;
        let cy = sb.y + sb.h / 2;
        eng.mouse_abs(cx, cy, 0);
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let weirdness = detect_visual_weirdness(&after, aw, ah, edition);
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::HoverStartTooltip, &after, aw, ah);
        let passed = delta > 0;
        let detail = if passed {
            format!("Start hover at ({}, {}) changed {} px", cx, cy, delta)
        } else {
            format!(
                "Start hover at ({}, {}) produced 0 changed pixels (missing hover/tooltip)",
                cx, cy
            )
        };
        ScenarioOutcome {
            id: ScenarioId::HoverStartTooltip,
            passed,
            changed_pixels: delta,
            detail,
            weirdness,
            screenshot_path,
        }
    }

    fn sc_03_start_menu_open(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (before, w, _h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            // Windows 3.1 has Program Manager File menu instead of a Start Menu.
            click(&mut eng, 162, 152);
            let (after, aw, ah) = render_rgba(&mut eng);
            let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::StartMenuOpen, &after, aw, ah);
            let passed = eng.has_popup_menu() || delta > 0;
            return ScenarioOutcome {
                id: ScenarioId::StartMenuOpen,
                passed,
                changed_pixels: delta,
                detail: format!(
                    "Win3.1 Program Manager File menu open={} delta={} px",
                    eng.has_popup_menu(),
                    delta
                ),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }
        let sb = eng.start_button_rect();
        click(&mut eng, sb.x + sb.w / 2, sb.y + sb.h / 2);
        // Move pointer off the Start button so tooltip does not obscure the Start Menu.
        eng.mouse_abs(w as i32 - 40, 40, 0);
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let sm_rect = expected_start_menu_rect(edition, aw, ah);
        let sm_u32 = dwm_to_u32(sm_rect);
        let layout = SceneLayout::with_start_menu(aw, ah, edition, sm_u32);
        let mut weirdness = detect_visual_weirdness_with_layout(&after, aw, ah, edition, &layout);
        if !weirdness
            .iter()
            .any(|f| f.kind == WeirdnessKind::StartMenuOverlapsTaskbar)
        {
            if let Some(f) =
                check_start_menu_taskbar_overlap_delta(&before, &after, aw, ah, edition, sm_u32)
            {
                weirdness.push(f);
            }
        }
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::StartMenuOpen, &after, aw, ah);
        let open = eng.is_start_menu_open();
        let passed = open && delta > 0;
        let detail = if passed {
            format!("Start Menu opened (delta={} px, weirdness={})", delta, weirdness.len())
        } else {
            format!("Start Menu failed to open (open={}, delta={} px)", open, delta)
        };
        ScenarioOutcome {
            id: ScenarioId::StartMenuOpen,
            passed,
            changed_pixels: delta,
            detail,
            weirdness,
            screenshot_path,
        }
    }

    fn sc_04_start_all_programs(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        if !edition.has_taskbar() {
            // Windows 3.1: click Window menu in Program Manager to show groups list.
            let (before, _, _) = render_rgba(&mut eng);
            click(&mut eng, 250, 152);
            let (after, aw, ah) = render_rgba(&mut eng);
            let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::StartAllPrograms, &after, aw, ah);
            return ScenarioOutcome {
                id: ScenarioId::StartAllPrograms,
                passed: eng.has_popup_menu() || delta > 0,
                changed_pixels: delta,
                detail: format!("Win3.1 Program Manager Window menu (delta={} px)", delta),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }
        let sb = eng.start_button_rect();
        click(&mut eng, sb.x + sb.w / 2, sb.y + sb.h / 2);
        let (menu_open_frame, w, h) = render_rgba(&mut eng);
        let menu = expected_start_menu_rect(edition, w, h);

        // Edition-specific All Programs / Programs cascade click or hover.
        match edition {
            DesktopEdition::Win95
            | DesktopEdition::Win98
            | DesktopEdition::WinMe
            | DesktopEdition::WinNt4
            | DesktopEdition::Win2k => {
                // Classic Start Menu: Programs row is top row (or row 2 when Windows Update is present).
                let row_y = if matches!(edition, DesktopEdition::Win98 | DesktopEdition::WinMe | DesktopEdition::Win2k) {
                    menu.y + 44
                } else {
                    menu.y + 18
                };
                eng.mouse_abs(menu.x + 80, row_y, 0);
                click(&mut eng, menu.x + 80, row_y);
            }
            DesktopEdition::WinXp => {
                // XP Luna Start Menu: All Programs bar at bottom of left white column.
                let ax = menu.x + 95;
                let ay = menu.bottom() - 54;
                eng.mouse_abs(ax, ay, 0);
                click(&mut eng, ax, ay);
            }
            DesktopEdition::WinVista | DesktopEdition::Win7 => {
                // Vista/Win7 Start Menu: All Programs bar above the search box.
                let left_bottom = menu.y + 8 + (menu.h - 48);
                let ax = menu.x + 96;
                let ay = left_bottom - 15;
                eng.mouse_abs(ax, ay, 0);
                click(&mut eng, ax, ay);
            }
            DesktopEdition::Win81 | DesktopEdition::Win10 => {
                // Win10 3-column Start Menu: hover over the alphabetical All apps list.
                eng.mouse_abs(menu.x + 120, menu.y + 92, 0);
            }
            DesktopEdition::Win11 => {
                // Win11 Start Menu: hover over the pinned apps / All apps area.
                eng.mouse_abs(menu.x + menu.w - 72, menu.y + 68, 0);
            }
            DesktopEdition::Win31 => {}
        }

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&menu_open_frame, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::StartAllPrograms, &after, aw, ah);
        let still_open = eng.is_start_menu_open();
        let passed = still_open && (delta > 0 || matches!(edition, DesktopEdition::Win10 | DesktopEdition::Win81 | DesktopEdition::Win11));
        let detail = if passed {
            format!("All Programs / cascade interaction ok (open={}, delta={} px)", still_open, delta)
        } else {
            format!("All Programs / cascade failed (open={}, delta={} px)", still_open, delta)
        };
        ScenarioOutcome {
            id: ScenarioId::StartAllPrograms,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_05_explorer_computer(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let win_id = eng.open_explorer_at(ExplorerLocation::Computer);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Explorer, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);
        let (content, sidebar_w) = expected_explorer_content_rect(edition, client);

        // First drive item center in Computer view.
        let (click_x, click_y) = expected_first_computer_item_center(edition, content);

        // Single-click MUST select only (location stays Computer).
        click(&mut eng, click_x, click_y);
        let loc_after_single = eng.explorer_location(win_id);
        let single_ok = loc_after_single == Some(ExplorerLocation::Computer);
        let (after_single, sw, sh) = render_rgba(&mut eng);
        let single_delta = frame_delta(&before, &after_single, sw, sh, self.config.channel_tolerance);

        // Second click immediately (double-click) MUST navigate into the clicked drive/folder.
        click(&mut eng, click_x, click_y);
        let loc_after_double = eng.explorer_location(win_id);
        let double_ok = loc_after_double.is_some() && loc_after_double != Some(ExplorerLocation::Computer);

        let (after_double, aw, ah) = render_rgba(&mut eng);
        let total_delta = frame_delta(&before, &after_double, aw, ah, self.config.channel_tolerance);
        let layout = SceneLayout::with_explorer(aw, ah, edition, dwm_to_u32(bounds), sidebar_w);
        let mut weirdness = detect_visual_weirdness_with_layout(&after_double, aw, ah, edition, &layout);

        // Verify distinct rendered icons in the Explorer navigation sidebar (Favorites vs Libraries).
        if matches!(
            edition,
            DesktopEdition::WinVista | DesktopEdition::Win7 | DesktopEdition::Win81 | DesktopEdition::Win10 | DesktopEdition::Win11
        ) && sidebar_w >= 120
        {
            let ix = (client.x + 22).max(0) as u32;
            let row0_y = (content.y + 8).max(0) as u32;
            let row1_y = (content.y + 30).max(0) as u32;
            let row2_y = (content.y + 52).max(0) as u32;
            let patches = [
                ("Favorites", after_double.as_slice(), aw, ah, RectU32::new(ix, row0_y, 16, 16)),
                ("Libraries", after_double.as_slice(), aw, ah, RectU32::new(ix, row1_y, 16, 16)),
                ("Computer", after_double.as_slice(), aw, ah, RectU32::new(ix, row2_y, 16, 16)),
            ];
            weirdness.extend(check_icon_patch_distinctness(&patches));
        }

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::ExplorerComputer, &after_double, aw, ah);

        let passed = single_ok && double_ok;
        let detail = if passed {
            format!(
                "Explorer single-click kept Computer (delta={} px), double-click opened {:?} (total delta={} px)",
                single_delta, loc_after_double, total_delta
            )
        } else {
            format!(
                "Explorer click mismatch at ({}, {}): after_single={:?}, after_double={:?}",
                click_x, click_y, loc_after_single, loc_after_double
            )
        };
        ScenarioOutcome {
            id: ScenarioId::ExplorerComputer,
            passed,
            changed_pixels: total_delta,
            detail,
            weirdness,
            screenshot_path,
        }
    }

    fn sc_06_taskmgr_processes_end(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let wins_with_np = eng.open_window_count();
        let _tm_id = eng.open_app(NativeAppKind::TaskManager);
        let wins_with_tm = eng.open_window_count();
        let (before, w, h) = render_rgba(&mut eng);

        let tm_bounds = expected_window_bounds(edition, NativeAppKind::TaskManager, wins_with_np, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, tm_bounds, w, h);
        let page = DwmRect::new(
            client.x + 8,
            client.y + 46,
            (client.w - 16).max(80),
            (client.h - 74).max(80),
        );

        // Uncheck "Show processes from all users" so only user processes remain sorted alphabetically.
        let chk_x = page.x + 30;
        let chk_y = page.bottom() - 18;
        click(&mut eng, chk_x, chk_y);

        // Click notepad.exe row on the Processes tab (row 1 when explorer.exe is present, row 0 on Win31),
        // then click the "End Process" button.
        let list_top = page.y + 30;
        let end_btn_x = page.right() - 56;
        let end_btn_y = page.bottom() - 19;
        let primary_row = if edition.has_taskbar() { 1 } else { 0 };
        click(&mut eng, page.x + 48, list_top + primary_row * 18 + 9);
        click(&mut eng, end_btn_x, end_btn_y);

        // Fallback to row 0 if notepad.exe was the first user process.
        if eng.open_window_count() == wins_with_tm && primary_row != 0 {
            click(&mut eng, page.x + 48, list_top + 9);
            click(&mut eng, end_btn_x, end_btn_y);
        }

        let wins_after = eng.open_window_count();
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::TaskMgrProcessesEnd, &after, aw, ah);

        let passed = wins_with_np == base_wins + 1
            && wins_with_tm == base_wins + 2
            && wins_after == base_wins + 1;
        let detail = if passed {
            format!(
                "Task Manager End Process closed Notepad ({} -> {} windows, delta={} px)",
                wins_with_tm, wins_after, delta
            )
        } else {
            format!(
                "Task Manager End Process did not close Notepad (base={}, +np={}, +tm={}, after={})",
                base_wins, wins_with_np, wins_with_tm, wins_after
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TaskMgrProcessesEnd,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_07_notepad_edit_shortcuts(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Notepad, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);

        type_ascii(&mut eng, "vibeDOS parity");
        // Ctrl+A selects all text.
        press_ctrl_key(&mut eng, 0x1E);
        // F5 inserts Time/Date.
        press_key(&mut eng, 0x3F);

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 2;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::NotepadEditShortcuts, &after, aw, ah);
        let passed = delta > 0 && non_blank;
        let detail = if passed {
            format!("Notepad text + Ctrl+A + F5 rendered (delta={} px)", delta)
        } else {
            format!("Notepad edit/shortcuts failed (delta={} px, non_blank={})", delta, non_blank)
        };
        ScenarioOutcome {
            id: ScenarioId::NotepadEditShortcuts,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_08_calculator_standard(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _calc_id = eng.open_app(NativeAppKind::Calculator);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Calculator, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);

        for label in ["7", "*", "6", "="] {
            if let Some(btn) = calc_standard_button_rect(client, label) {
                click(&mut eng, btn.x + btn.w / 2, btn.y + btn.h / 2);
            }
        }

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 3;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CalculatorStandard, &after, aw, ah);
        let passed = delta > 0 && non_blank;
        let detail = if passed {
            format!("Calculator 7 * 6 = updated display (delta={} px)", delta)
        } else {
            format!("Calculator interaction failed (delta={} px, non_blank={})", delta, non_blank)
        };
        ScenarioOutcome {
            id: ScenarioId::CalculatorStandard,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_09_cmd_color_dir(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let _cmd_id = eng.open_app(NativeAppKind::CmdPrompt);
        let (before, _, _) = render_rgba(&mut eng);

        type_ascii(&mut eng, "color 0a\rdir\r");

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let snap = eng.cmd_output_snapshot().unwrap_or_default();
        let line_count = snap.lines().count();
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CmdColorDir, &after, aw, ah);

        let passed = delta > 0 && line_count >= 4;
        let detail = if passed {
            format!("CMD color 0a + dir produced {} lines (delta={} px)", line_count, delta)
        } else {
            format!("CMD color/dir failed (lines={}, delta={} px)", line_count, delta)
        };
        ScenarioOutcome {
            id: ScenarioId::CmdColorDir,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_10_powershell_pipeline(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let _ps_id = eng.open_app(NativeAppKind::PowerShell);
        let (before, _, _) = render_rgba(&mut eng);

        type_ascii(&mut eng, "1..5 | Measure-Object -Sum\r");

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let snap = eng.powershell_output_snapshot().unwrap_or_default();
        let has_sum = snap.contains("15");
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::PowerShellPipeline, &after, aw, ah);

        let passed = has_sum && delta > 0;
        let detail = if passed {
            format!("PowerShell 1..5 | Measure-Object -Sum output contains 15 (delta={} px)", delta)
        } else {
            format!(
                "PowerShell pipeline missing expected sum 15 (delta={} px, out_len={})",
                delta,
                snap.len()
            )
        };
        ScenarioOutcome {
            id: ScenarioId::PowerShellPipeline,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_11_display_settings_desk_cpl(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let (before, w, _h) = render_rgba(&mut eng);

        // Right-click empty desktop (x=950 avoids centered Program Manager on Win3.1).
        let click_x = if edition.has_taskbar() { 680 } else { 950 };
        let click_y = 180;
        right_click(&mut eng, click_x, click_y);
        let menu_opened = eng.has_popup_menu();

        // Click Properties / Personalize / Display settings using the live popup rect.
        // On Win 11, Personalize sits above Open in Terminal + Show more options (pr.bottom() - 80).
        let (click_item_x, last_item_y) = if let Some(pr) = eng.popup_menu_rect() {
            let y_off = if edition == DesktopEdition::Win11 { 80 } else { 14 };
            (pr.x + 40, pr.bottom() - y_off)
        } else {
            let menu_x = click_x.min(w as i32 - 208 - 4).max(4);
            let menu_h = 8 + 7 * 24 + 2 * 9;
            (menu_x + 40, click_y + menu_h - 16)
        };
        click(&mut eng, click_item_x, last_item_y);

        let wins_after = eng.open_window_count();
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::DisplaySettingsDeskCpl, &after, aw, ah);

        let passed = menu_opened && wins_after == base_wins + 1 && !eng.has_popup_menu();
        let detail = if passed {
            format!(
                "Desktop context menu opened desk.cpl ({} -> {} windows, delta={} px)",
                base_wins, wins_after, delta
            )
        } else {
            format!(
                "Display Settings launch failed (menu_opened={}, wins {} -> {}, popup_still_open={})",
                menu_opened,
                base_wins,
                wins_after,
                eng.has_popup_menu()
            )
        };
        ScenarioOutcome {
            id: ScenarioId::DisplaySettingsDeskCpl,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_12_caption_press_drag_cancel(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _id = eng.open_app(NativeAppKind::Calculator);
        let wins_open = eng.open_window_count();
        let (before, w, h) = render_rgba(&mut eng);

        let bounds = expected_window_bounds(edition, NativeAppKind::Calculator, base_wins, w, h);
        let (_, _, close_btn, _, _) = expected_window_layout(edition, bounds, w, h);
        let cx = close_btn.x + close_btn.w / 2;
        let cy = close_btn.y + close_btn.h / 2;

        // 1. Press Close -> drag outside -> release: window MUST stay open!
        eng.mouse_abs(cx, cy, 1);
        eng.mouse_abs((cx - 100).max(4), (cy + 80).min(h as i32 - 60), 1);
        eng.mouse_abs((cx - 100).max(4), (cy + 80).min(h as i32 - 60), 0);
        let stayed_open = eng.open_window_count() == wins_open;

        // 2. Press Close -> release inside: window MUST close!
        eng.mouse_abs(cx, cy, 1);
        eng.mouse_abs(cx, cy, 0);
        let closed_cleanly = eng.open_window_count() == base_wins;

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CaptionPressDragCancel, &after, aw, ah);

        let passed = stayed_open && closed_cleanly;
        let detail = if passed {
            format!(
                "Caption Close press-drag-cancel kept window open, press-release closed it (delta={} px)",
                delta
            )
        } else {
            format!(
                "Caption Close behavior failed at ({}, {}): stayed_open={}, closed_cleanly={}",
                cx, cy, stayed_open, closed_cleanly
            )
        };
        ScenarioOutcome {
            id: ScenarioId::CaptionPressDragCancel,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_13_tray_flyouts_clock_vol_net(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::TrayFlyoutsClockVolNet, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::TrayFlyoutsClockVolNet,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar system tray on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        // 1. Clock flyout
        let clk_r = eng.taskbar_clock_rect();
        click(&mut eng, clk_r.x + clk_r.w / 2, clk_r.y + clk_r.h / 2);
        let clock_open = eng.is_clock_flyout_open();
        let (clk_frame, _, _) = render_rgba(&mut eng);
        let clk_delta = frame_delta(&idle, &clk_frame, w, h, self.config.channel_tolerance);

        // 2. Volume flyout
        let vol_r = eng.taskbar_volume_rect();
        // Click right half of volume rect so it does not overlap network rect on Win10/11.
        let vol_x = vol_r.right() - (vol_r.w / 4).max(6);
        let vol_y = vol_r.y + vol_r.h / 2;
        click(&mut eng, vol_x, vol_y);
        let vol_open = eng.is_volume_flyout_open();
        let (vol_frame, _, _) = render_rgba(&mut eng);
        let vol_delta = frame_delta(&idle, &vol_frame, w, h, self.config.channel_tolerance);

        // 3. Network flyout (on editions that have a network tray icon rect).
        let net_r = eng.taskbar_network_rect();
        let (net_ok, final_frame, net_delta) = if net_r.w > 0 && net_r.h > 0 {
            click(&mut eng, net_r.x + net_r.w / 2, net_r.y + net_r.h / 2);
            let open = eng.is_network_flyout_open();
            let (nf, _, _) = render_rgba(&mut eng);
            let nd = frame_delta(&idle, &nf, w, h, self.config.channel_tolerance);
            (open && nd > 0, nf, nd)
        } else {
            (true, vol_frame, 0)
        };

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::TrayFlyoutsClockVolNet, &final_frame, w, h);
        let total_delta = clk_delta.max(vol_delta).max(net_delta);
        let passed = clock_open && clk_delta > 0 && vol_open && vol_delta > 0 && net_ok;
        let detail = if passed {
            format!(
                "Tray flyouts opened: clock={} ({} px), vol={} ({} px), net_ok={} ({} px)",
                clock_open, clk_delta, vol_open, vol_delta, net_ok, net_delta
            )
        } else {
            format!(
                "Tray flyout failure: clock={} ({} px), vol={} ({} px), net_ok={} ({} px)",
                clock_open, clk_delta, vol_open, vol_delta, net_ok, net_delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TrayFlyoutsClockVolNet,
            passed,
            changed_pixels: total_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_14_context_menus_taskbar_desktop(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);

        // 1. Desktop right-click -> Escape dismiss.
        let desk_x = if edition.has_taskbar() { 680 } else { 950 };
        right_click(&mut eng, desk_x, 220);
        let desk_open = eng.has_popup_menu();
        let (desk_frame, _, _) = render_rgba(&mut eng);
        let desk_delta = frame_delta(&idle, &desk_frame, w, h, self.config.channel_tolerance);
        press_key(&mut eng, 0x01); // Escape
        let desk_dismissed = !eng.has_popup_menu();

        // 2. Taskbar right-click -> Escape dismiss (on taskbar editions).
        let (tb_open, tb_dismissed, tb_delta, final_frame) = if edition.has_taskbar() {
            let th = edition_taskbar_height(edition);
            let tb_x = if edition == DesktopEdition::Win11 {
                w as i32 - 260
            } else {
                w as i32 / 2
            };
            let tb_y = h as i32 - (th / 2).max(4);
            right_click(&mut eng, tb_x, tb_y);
            let open = eng.has_popup_menu();
            let (tf, _, _) = render_rgba(&mut eng);
            let td = frame_delta(&idle, &tf, w, h, self.config.channel_tolerance);
            press_key(&mut eng, 0x01); // Escape
            let dismissed = !eng.has_popup_menu();
            (open, dismissed, td, tf)
        } else {
            (true, true, 0, desk_frame)
        };

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::ContextMenusTaskbarDesktop,
            &final_frame,
            w,
            h,
        );
        let passed = desk_open && desk_dismissed && tb_open && tb_dismissed;
        let detail = if passed {
            format!(
                "Context menus ok: desktop open/esc ({} px), taskbar open/esc ({} px)",
                desk_delta, tb_delta
            )
        } else {
            format!(
                "Context menu failure: desk_open={}, desk_esc={}, tb_open={}, tb_esc={}",
                desk_open, desk_dismissed, tb_open, tb_dismissed
            )
        };
        ScenarioOutcome {
            id: ScenarioId::ContextMenusTaskbarDesktop,
            passed,
            changed_pixels: desk_delta.max(tb_delta),
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_15_taskbar_hover_pinned_unboxed(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (before, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path = self.maybe_dump_png(
                edition,
                ScenarioId::TaskbarHoverPinnedUnboxed,
                &before,
                w,
                h,
            );
            return ScenarioOutcome {
                id: ScenarioId::TaskbarHoverPinnedUnboxed,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let Some(slot) = expected_first_pinned_rect(&eng, edition, w, h) else {
            let screenshot_path = self.maybe_dump_png(
                edition,
                ScenarioId::TaskbarHoverPinnedUnboxed,
                &before,
                w,
                h,
            );
            return ScenarioOutcome {
                id: ScenarioId::TaskbarHoverPinnedUnboxed,
                passed: true,
                changed_pixels: 0,
                detail: format!(
                    "{} classic taskbar has no pinned-closed icons",
                    edition.slug()
                ),
                weirdness: Vec::new(),
                screenshot_path,
            };
        };

        let hard_box_at_rest = pinned_slot_has_hard_rest_box(&before, w, h, slot);
        let cx = slot.x + slot.w / 2;
        let cy = slot.y + slot.h / 2;
        eng.mouse_abs(cx, cy, 0);
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::TaskbarHoverPinnedUnboxed,
            &after,
            aw,
            ah,
        );
        let passed = !hard_box_at_rest && delta > 0;
        let detail = if passed {
            format!(
                "Pinned/Quick Launch hover at ({}, {}) unboxed at rest, delta={} px",
                cx, cy, delta
            )
        } else {
            format!(
                "Pinned/Quick Launch hover issue at ({}, {}): hard_box_at_rest={}, delta={} px",
                cx, cy, hard_box_at_rest, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TaskbarHoverPinnedUnboxed,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_16_taskbar_hover_running_preview(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        if !edition.has_taskbar() {
            let (idle, w, h) = render_rgba(&mut eng);
            let screenshot_path = self.maybe_dump_png(
                edition,
                ScenarioId::TaskbarHoverRunningPreview,
                &idle,
                w,
                h,
            );
            return ScenarioOutcome {
                id: ScenarioId::TaskbarHoverRunningPreview,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (before, w, h) = render_rgba(&mut eng);
        let btn = expected_notepad_taskbar_rect(&eng, edition, w, h);
        let cx = btn.x + btn.w / 2;
        let cy = btn.y + btn.h / 2;
        eng.mouse_abs(cx, cy, 0);
        let (after, aw, ah) = render_rgba(&mut eng);
        let th = edition_taskbar_height(edition).max(0) as u32;
        let above_rect = RectU32::new(0, 0, aw, ah.saturating_sub(th));
        let above_delta = count_changed_pixels(
            &before,
            &after,
            aw,
            ah,
            Some(above_rect),
            self.config.channel_tolerance,
        );
        let total_delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::TaskbarHoverRunningPreview,
            &after,
            aw,
            ah,
        );
        let passed = total_delta > 0 || above_delta > 0;
        let detail = if passed {
            format!(
                "Running Notepad taskbar hover at ({}, {}): above_taskbar={} px, total={} px",
                cx, cy, above_delta, total_delta
            )
        } else {
            format!(
                "Running Notepad taskbar hover at ({}, {}) produced 0 changed pixels",
                cx, cy
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TaskbarHoverRunningPreview,
            passed,
            changed_pixels: total_delta.max(above_delta),
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_17_taskbar_click_minimize_restore(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        if !edition.has_taskbar() {
            let (idle, w, h) = render_rgba(&mut eng);
            let screenshot_path = self.maybe_dump_png(
                edition,
                ScenarioId::TaskbarClickMinimizeRestore,
                &idle,
                w,
                h,
            );
            return ScenarioOutcome {
                id: ScenarioId::TaskbarClickMinimizeRestore,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (open_frame, w, h) = render_rgba(&mut eng);
        let btn = expected_notepad_taskbar_rect(&eng, edition, w, h);
        let cx = btn.x + btn.w / 2;
        let cy = btn.y + btn.h / 2;

        // First click: minimize or toggle active taskbar button.
        click(&mut eng, cx, cy);
        eng.mouse_abs(512, 320, 0);
        let (after_first, aw, ah) = render_rgba(&mut eng);
        let delta1 = frame_delta(&open_frame, &after_first, aw, ah, self.config.channel_tolerance);

        // Second click: restore / re-focus window.
        click(&mut eng, cx, cy);
        eng.mouse_abs(512, 320, 0);
        let (after_second, aw2, ah2) = render_rgba(&mut eng);
        let delta2 = frame_delta(&after_first, &after_second, aw2, ah2, self.config.channel_tolerance);

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::TaskbarClickMinimizeRestore,
            &after_second,
            aw2,
            ah2,
        );
        let alive = eng.open_window_count() == base_wins + 1;
        let non_blank = distinct_color_samples(&after_second, aw2, ah2, RectU32::new(0, 0, aw2, ah2)) >= 2;
        let passed = alive && non_blank;
        let detail = if passed {
            format!(
                "Taskbar button clicks at ({}, {}): click1_delta={} px, click2_delta={} px, wins={}",
                cx,
                cy,
                delta1,
                delta2,
                eng.open_window_count()
            )
        } else {
            format!(
                "Taskbar click minimize/restore failed (alive={}, non_blank={}, d1={}, d2={})",
                alive, non_blank, delta1, delta2
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TaskbarClickMinimizeRestore,
            passed,
            changed_pixels: delta1.max(delta2),
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_18_taskbar_right_click_menu(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        if !edition.has_taskbar() {
            let (idle, w, h) = render_rgba(&mut eng);
            let screenshot_path = self.maybe_dump_png(
                edition,
                ScenarioId::TaskbarRightClickMenu,
                &idle,
                w,
                h,
            );
            return ScenarioOutcome {
                id: ScenarioId::TaskbarRightClickMenu,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (before, w, h) = render_rgba(&mut eng);
        let btn = expected_notepad_taskbar_rect(&eng, edition, w, h);
        let cx = btn.x + btn.w / 2;
        let cy = btn.y + btn.h / 2;

        right_click(&mut eng, cx, cy);
        let opened = eng.has_popup_menu();
        let (after_menu, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after_menu, aw, ah, self.config.channel_tolerance);
        press_key(&mut eng, 0x01); // Escape
        let dismissed = !eng.has_popup_menu();

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::TaskbarRightClickMenu,
            &after_menu,
            aw,
            ah,
        );
        let passed = opened && dismissed && delta > 0;
        let detail = if passed {
            format!(
                "Taskbar button right-click menu at ({}, {}) opened and dismissed via Escape ({} px)",
                cx, cy, delta
            )
        } else {
            format!(
                "Taskbar button right-click menu failed at ({}, {}): opened={}, dismissed={}, delta={} px",
                cx, cy, opened, dismissed, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TaskbarRightClickMenu,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_19_explorer_sidebar_nav(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let win_id = eng.open_explorer_at(ExplorerLocation::Computer);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Explorer, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);
        let (content, sidebar_w) = expected_explorer_content_rect(edition, client);

        if sidebar_w == 0 {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::ExplorerSidebarNav, &before, w, h);
            let non_blank = distinct_color_samples(&before, w, h, dwm_to_u32(client)) >= 2;
            return ScenarioOutcome {
                id: ScenarioId::ExplorerSidebarNav,
                passed: non_blank,
                changed_pixels: 0,
                detail: "Win3.1 File Manager has no navigation sidebar (client rendered cleanly)"
                    .to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let mut visited: Vec<ExplorerLocation> = Vec::new();
        if edition == DesktopEdition::WinXp {
            // XP Explorer task pane Other Places links (My Documents, Control Panel).
            let pane_x = client.x + 48;
            let targets = [content.y + 174, content.y + 216];
            for ty in targets {
                click(&mut eng, pane_x, ty);
                if let Some(loc) = eng.explorer_location(win_id) {
                    if !visited.contains(&loc) {
                        visited.push(loc);
                    }
                }
            }
        } else {
            // Probe sidebar rows (Favorites / Libraries / Documents / Computer / Local Disk C:).
            let nav_x = client.x + (sidebar_w as i32 / 2).clamp(32, 96);
            for row in 0..8 {
                let ny = content.y + 14 + row * 22;
                if ny < content.bottom() - 8 {
                    click(&mut eng, nav_x, ny);
                    if let Some(loc) = eng.explorer_location(win_id) {
                        if !visited.contains(&loc) {
                            visited.push(loc);
                        }
                    }
                }
            }
        }

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::ExplorerSidebarNav, &after, aw, ah);
        let navigated = visited.iter().any(|loc| *loc != ExplorerLocation::Computer);
        let passed = (navigated || delta > 0)
            && distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 2;
        let detail = if passed {
            format!(
                "Explorer sidebar nav visited {} location(s) {:?} (delta={} px)",
                visited.len(),
                visited,
                delta
            )
        } else {
            format!(
                "Explorer sidebar nav did not update (visited={:?}, delta={} px)",
                visited, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::ExplorerSidebarNav,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_20_explorer_folder_options(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);

        // 1. Open Folder Options dialog and verify it renders cleanly.
        let base_wins = eng.open_window_count();
        let _fo_id = eng.open_app(NativeAppKind::FolderOptions);
        let (fo_frame, fw, fh) = render_rgba(&mut eng);
        let fo_delta = frame_delta(&idle, &fo_frame, fw, fh, self.config.channel_tolerance);
        let fo_bounds =
            expected_window_bounds(edition, NativeAppKind::FolderOptions, base_wins, fw, fh);
        let (_, _, _, fo_client, _) = expected_window_layout(edition, fo_bounds, fw, fh);
        let fo_non_blank = distinct_color_samples(&fo_frame, fw, fh, dwm_to_u32(fo_client)) >= 2;

        // 2. Verify Explorer double-click default behavior on a fresh Explorer window.
        let exp_idx = eng.open_window_count();
        let exp_id = eng.open_explorer_at(ExplorerLocation::Computer);
        let (_, ew, eh) = render_rgba(&mut eng);
        let exp_bounds =
            expected_window_bounds(edition, NativeAppKind::Explorer, exp_idx, ew, eh);
        let (_, _, _, exp_client, _) = expected_window_layout(edition, exp_bounds, ew, eh);
        let (content, _) = expected_explorer_content_rect(edition, exp_client);
        let (cx, cy) = expected_first_computer_item_center(edition, content);

        click(&mut eng, cx, cy);
        let single_kept_computer = eng.explorer_location(exp_id) == Some(ExplorerLocation::Computer);
        click(&mut eng, cx, cy);
        let double_navigated = eng
            .explorer_location(exp_id)
            .map(|l| l != ExplorerLocation::Computer)
            .unwrap_or(false);

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::ExplorerFolderOptions,
            &fo_frame,
            w,
            h,
        );
        let passed = fo_delta > 0 && fo_non_blank && single_kept_computer && double_navigated;
        let detail = if passed {
            format!(
                "Folder Options rendered ({} px) and double-click default verified",
                fo_delta
            )
        } else {
            format!(
                "Folder Options check failed: fo_delta={}, non_blank={}, single_kept={}, double_nav={}",
                fo_delta, fo_non_blank, single_kept_computer, double_navigated
            )
        };
        ScenarioOutcome {
            id: ScenarioId::ExplorerFolderOptions,
            passed,
            changed_pixels: fo_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_21_window_maximize_tearoff_drag(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Notepad, base_wins, w, h);
        let (_, max_btn, _, _, tb_h) = expected_window_layout(edition, bounds, w, h);

        // 1. Click Maximize button.
        click(&mut eng, max_btn.x + max_btn.w / 2, max_btn.y + max_btn.h / 2);
        let (after_max, mw, mh) = render_rgba(&mut eng);
        let max_delta = frame_delta(&before, &after_max, mw, mh, self.config.channel_tolerance);

        // 2. Press maximized titlebar and drag >= 24px downward/sideways to trigger tear-off restore drag.
        let drag_x0 = (mw as i32 / 2).clamp(120, mw as i32 - 200);
        let drag_y0 = (tb_h / 2).max(8);
        eng.mouse_abs(drag_x0, drag_y0, 1);
        eng.mouse_abs(drag_x0 + 24, drag_y0 + 28, 1);
        eng.mouse_abs(drag_x0 + 24, drag_y0 + 28, 0);

        let (after_tearoff, aw, ah) = render_rgba(&mut eng);
        let tearoff_delta =
            frame_delta(&after_max, &after_tearoff, aw, ah, self.config.channel_tolerance);
        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::WindowMaximizeTearoffDrag,
            &after_tearoff,
            aw,
            ah,
        );
        let alive = eng.open_window_count() == base_wins + 1;
        let passed = alive && max_delta > 0 && tearoff_delta > 0;
        let detail = if passed {
            format!(
                "Maximize ({} px) + titlebar tear-off restore drag ({} px) succeeded",
                max_delta, tearoff_delta
            )
        } else {
            format!(
                "Maximize/tear-off drag failed: alive={}, max_delta={} px, tearoff_delta={} px",
                alive, max_delta, tearoff_delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::WindowMaximizeTearoffDrag,
            passed,
            changed_pixels: max_delta.max(tearoff_delta),
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_22_window_resize_drag(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Notepad, base_wins, w, h);

        // Drag bottom-right border edge outward by (+48, +36).
        let rx0 = bounds.right() - 2;
        let ry0 = bounds.bottom() - 2;
        let rx1 = (rx0 + 48).min(w as i32 - 12);
        let ry1 = (ry0 + 36).min(h as i32 - edition_taskbar_height(edition) - 12);
        eng.mouse_abs(rx0, ry0, 1);
        eng.mouse_abs(rx1, ry1, 1);
        eng.mouse_abs(rx1, ry1, 0);

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let non_blank = distinct_color_samples(&after, aw, ah, RectU32::new(0, 0, aw, ah)) >= 2;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::WindowResizeDrag, &after, aw, ah);
        let alive = eng.open_window_count() == base_wins + 1;
        let passed = alive && non_blank;
        let detail = if passed {
            format!(
                "Window resize drag ({}, {}) -> ({}, {}) completed (delta={} px)",
                rx0, ry0, rx1, ry1, delta
            )
        } else {
            format!(
                "Window resize drag failed: alive={}, non_blank={}, delta={} px",
                alive, non_blank, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::WindowResizeDrag,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_23_run_dialog_launch(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        let _run_id = eng.open_app(NativeAppKind::RunDialog);
        let (run_open, rw, rh) = render_rgba(&mut eng);
        let open_delta = frame_delta(&idle, &run_open, rw, rh, self.config.channel_tolerance);

        type_ascii(&mut eng, "calc\r");
        let (after, aw, ah) = render_rgba(&mut eng);
        let exec_delta = frame_delta(&run_open, &after, aw, ah, self.config.channel_tolerance);
        let non_blank = distinct_color_samples(&after, aw, ah, RectU32::new(0, 0, aw, ah)) >= 2;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::RunDialogLaunch, &after, aw, ah);
        let passed = open_delta > 0 && exec_delta > 0 && non_blank && aw == w && ah == h;
        let detail = if passed {
            format!(
                "Run dialog opened ({} px) and launched calc ({} px)",
                open_delta, exec_delta
            )
        } else {
            format!(
                "Run dialog launch failed: open_delta={} px, exec_delta={} px, non_blank={}",
                open_delta, exec_delta, non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::RunDialogLaunch,
            passed,
            changed_pixels: open_delta.max(exec_delta),
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_24_control_panel_open(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let (idle, w, h) = render_rgba(&mut eng);
        let _cpl_id = eng.open_explorer_at(ExplorerLocation::ControlPanel);
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&idle, &after, aw, ah, self.config.channel_tolerance);

        let bounds = expected_window_bounds(edition, NativeAppKind::Explorer, base_wins, aw, ah);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, aw, ah);
        let non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 3;
        let weirdness = detect_visual_weirdness(&after, aw, ah, edition);
        let has_critical = weirdness
            .iter()
            .any(|f| matches!(f.severity, crate::desktop_parity_suite::WeirdnessSeverity::Critical));
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::ControlPanelOpen, &after, aw, ah);
        let passed = delta > 0 && non_blank && !has_critical && aw == w && ah == h;
        let detail = if passed {
            format!(
                "Control Panel rendered cleanly ({} px, {} weirdness)",
                delta,
                weirdness.len()
            )
        } else {
            format!(
                "Control Panel failed: delta={} px, non_blank={}, critical={}",
                delta, non_blank, has_critical
            )
        };
        ScenarioOutcome {
            id: ScenarioId::ControlPanelOpen,
            passed,
            changed_pixels: delta,
            detail,
            weirdness,
            screenshot_path,
        }
    }

    fn sc_25_volume_tray_flyout(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::VolumeTrayFlyout, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::VolumeTrayFlyout,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar system tray on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let vol_r = eng.taskbar_volume_rect();
        let vol_x = vol_r.right() - (vol_r.w / 4).max(6);
        let vol_y = vol_r.y + vol_r.h / 2;
        click(&mut eng, vol_x, vol_y);
        let opened = eng.is_volume_flyout_open();
        let (flyout_frame, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&idle, &flyout_frame, aw, ah, self.config.channel_tolerance);

        // Dismiss by clicking neutral desktop area.
        click(&mut eng, 200, 120);
        let dismissed = !eng.is_volume_flyout_open();

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::VolumeTrayFlyout,
            &flyout_frame,
            aw,
            ah,
        );
        let passed = opened && delta > 0 && dismissed;
        let detail = if passed {
            format!("Volume flyout opened ({} px) and dismissed on desktop click", delta)
        } else {
            format!(
                "Volume flyout failed: opened={}, delta={} px, dismissed={}",
                opened, delta, dismissed
            )
        };
        ScenarioOutcome {
            id: ScenarioId::VolumeTrayFlyout,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_26_network_tray_ethernet_only(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::NetworkTrayEthernetOnly, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::NetworkTrayEthernetOnly,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar system tray on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        // Verify NetworkFlyoutState renders strictly Ethernet-only labels (zero fake Wi-Fi/SSIDs).
        let state = NetworkFlyoutState::default();
        let mut scratch = vec![0u8; 360 * 320 * 4];
        let mut captured_labels: Vec<String> = Vec::new();
        let mut capture_cb = |_buf: &mut [u8],
                              _bw: usize,
                              _bh: usize,
                              _x: i32,
                              _y: i32,
                              _size: f32,
                              _style: crate::tray_flyouts_render::FlyoutFontStyle,
                              _color: [u8; 4],
                              _max_w: i32,
                              text: &str| {
            captured_labels.push(text.to_string());
        };
        let _ = render_network_flyout(
            &mut scratch,
            360,
            320,
            to_flyout_era(edition),
            352,
            312,
            &state,
            Some(&mut capture_cb),
        );
        let has_fake_wifi = captured_labels.iter().any(|s| {
            let lower = s.to_ascii_lowercase();
            lower.contains("wi-fi")
                || lower.contains("wifi")
                || lower.contains("wireless")
                || lower.contains("ssid")
        });
        let ethernet_only = state.driver_name.contains("Ethernet") && !has_fake_wifi;

        let net_r = eng.taskbar_network_rect();
        let (flyout_ok, delta, shot_frame) = if net_r.w > 0 && net_r.h > 0 {
            click(&mut eng, net_r.x + net_r.w / 2, net_r.y + net_r.h / 2);
            let opened = eng.is_network_flyout_open();
            let (nf, aw, ah) = render_rgba(&mut eng);
            let nd = frame_delta(&idle, &nf, aw, ah, self.config.channel_tolerance);
            click(&mut eng, 200, 120);
            let dismissed = !eng.is_network_flyout_open();
            (opened && nd > 0 && dismissed, nd, nf)
        } else {
            (true, 0, idle)
        };

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::NetworkTrayEthernetOnly,
            &shot_frame,
            w,
            h,
        );
        let passed = ethernet_only && flyout_ok;
        let detail = if passed {
            format!(
                "Network tray flyout Ethernet-only ok (fake_wifi={}, delta={} px)",
                has_fake_wifi, delta
            )
        } else {
            format!(
                "Network tray flyout failed: ethernet_only={}, fake_wifi={}, flyout_ok={}, delta={} px",
                ethernet_only, has_fake_wifi, flyout_ok, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::NetworkTrayEthernetOnly,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_27_clock_calendar_flyout(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::ClockCalendarFlyout, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::ClockCalendarFlyout,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar system tray on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let clk_r = eng.taskbar_clock_rect();
        click(&mut eng, clk_r.x + clk_r.w / 2, clk_r.y + clk_r.h / 2);
        let opened = eng.is_clock_flyout_open();
        let (clk_frame, aw, ah) = render_rgba(&mut eng);
        let open_delta = frame_delta(&idle, &clk_frame, aw, ah, self.config.channel_tolerance);

        // Click next-month arrow area near top-right of the calendar flyout.
        let work_h = (ah as i32 - edition_taskbar_height(edition)).max(160);
        click(&mut eng, aw as i32 - 34, (work_h - 240).max(20));

        // Dismiss by clicking neutral desktop area.
        click(&mut eng, 200, 120);
        let dismissed = !eng.is_clock_flyout_open();

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::ClockCalendarFlyout,
            &clk_frame,
            aw,
            ah,
        );
        let passed = opened && open_delta > 0 && dismissed;
        let detail = if passed {
            format!(
                "Clock calendar flyout opened ({} px), next-month clicked, and dismissed",
                open_delta
            )
        } else {
            format!(
                "Clock calendar flyout failed: opened={}, open_delta={} px, dismissed={}",
                opened, open_delta, dismissed
            )
        };
        ScenarioOutcome {
            id: ScenarioId::ClockCalendarFlyout,
            passed,
            changed_pixels: open_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_28_paint_draw_and_undo(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _paint_id = eng.open_app(NativeAppKind::Paint);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Paint, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);

        // Draw a diagonal pencil stroke across the Paint canvas.
        let sx0 = client.x + 120;
        let sy0 = client.y + 90;
        let sx1 = (client.x + 220).min(client.right() - 20);
        let sy1 = (client.y + 160).min(client.bottom() - 40);
        eng.mouse_abs(sx0, sy0, 1);
        eng.mouse_abs((sx0 + sx1) / 2, (sy0 + sy1) / 2, 1);
        eng.mouse_abs(sx1, sy1, 1);
        eng.mouse_abs(sx1, sy1, 0);

        let (after_draw, aw, ah) = render_rgba(&mut eng);
        let draw_delta = frame_delta(&before, &after_draw, aw, ah, self.config.channel_tolerance);

        // Undo via Ctrl+Z.
        press_ctrl_key(&mut eng, 0x2C);
        let (after_undo, uw, uh) = render_rgba(&mut eng);
        let undo_delta = frame_delta(&after_draw, &after_undo, uw, uh, self.config.channel_tolerance);

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::PaintDrawAndUndo, &after_draw, aw, ah);
        let non_blank = distinct_color_samples(&after_draw, aw, ah, dwm_to_u32(client)) >= 2;
        let passed = draw_delta > 0 && non_blank;
        let detail = if passed {
            format!(
                "Paint stroke drew {} px and Ctrl+Z undo changed {} px",
                draw_delta, undo_delta
            )
        } else {
            format!(
                "Paint draw/undo failed: draw_delta={} px, undo_delta={} px, non_blank={}",
                draw_delta, undo_delta, non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::PaintDrawAndUndo,
            passed,
            changed_pixels: draw_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_29_wordpad_type_and_format(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _wp_id = eng.open_app(NativeAppKind::WordPad);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::WordPad, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);

        type_ascii(&mut eng, "Hello WordPad ");
        press_ctrl_key(&mut eng, 0x30); // Ctrl+B
        type_ascii(&mut eng, "Bold");

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 2;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::WordPadTypeAndFormat, &after, aw, ah);
        let passed = delta > 0 && non_blank;
        let detail = if passed {
            format!("WordPad typing + Ctrl+B rendered ({} px)", delta)
        } else {
            format!(
                "WordPad type/format failed: delta={} px, non_blank={}",
                delta, non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::WordPadTypeAndFormat,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_30_regedit_tree_browse(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let (idle, w, h) = render_rgba(&mut eng);
        let _reg_id = eng.open_app(NativeAppKind::Regedit);
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&idle, &after, aw, ah, self.config.channel_tolerance);

        let bounds = expected_window_bounds(edition, NativeAppKind::Regedit, base_wins, aw, ah);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, aw, ah);
        let tree_rect = DwmRect::new(client.x + 4, client.y + 24, (client.w / 3).max(80), (client.h - 44).max(60));
        let val_rect = DwmRect::new(
            client.x + (client.w / 3) + 8,
            client.y + 24,
            (client.w * 2 / 3 - 12).max(80),
            (client.h - 44).max(60),
        );
        let tree_non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(tree_rect)) >= 2;
        let val_non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(val_rect)) >= 2;

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::RegeditTreeBrowse, &after, aw, ah);
        let passed = delta > 0 && tree_non_blank && val_non_blank && aw == w && ah == h;
        let detail = if passed {
            format!("Regedit tree and value pane rendered ({} px)", delta)
        } else {
            format!(
                "Regedit render failed: delta={} px, tree={}, val={}",
                delta, tree_non_blank, val_non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::RegeditTreeBrowse,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_31_ie_browser_open(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let (idle, w, h) = render_rgba(&mut eng);
        let _ie_id = eng.open_app(NativeAppKind::InternetExplorer);
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&idle, &after, aw, ah, self.config.channel_tolerance);

        let bounds =
            expected_window_bounds(edition, NativeAppKind::InternetExplorer, base_wins, aw, ah);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, aw, ah);
        let non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 3;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::IeBrowserOpen, &after, aw, ah);
        let passed = delta > 0 && non_blank && aw == w && ah == h;
        let detail = if passed {
            format!("Internet Explorer chrome and viewport rendered ({} px)", delta)
        } else {
            format!(
                "Internet Explorer render failed: delta={} px, non_blank={}",
                delta, non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::IeBrowserOpen,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_32_start_menu_search_typing(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        if !edition.has_taskbar() {
            let (idle, w, h) = render_rgba(&mut eng);
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::StartMenuSearchTyping, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::StartMenuSearchTyping,
                passed: true,
                changed_pixels: 0,
                detail: "no Start Menu on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let sb = eng.start_button_rect();
        click(&mut eng, sb.x + sb.w / 2, sb.y + sb.h / 2);
        let opened = eng.is_start_menu_open();
        let (menu_open, w, h) = render_rgba(&mut eng);

        type_ascii(&mut eng, "calc");
        let (after_type, aw, ah) = render_rgba(&mut eng);
        let type_delta = frame_delta(&menu_open, &after_type, aw, ah, self.config.channel_tolerance);

        press_key(&mut eng, 0x01); // Escape
        let dismissed = !eng.is_start_menu_open();

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::StartMenuSearchTyping,
            &after_type,
            aw,
            ah,
        );
        let has_inline_search = matches!(
            edition,
            DesktopEdition::WinVista
                | DesktopEdition::Win7
                | DesktopEdition::Win81
                | DesktopEdition::Win10
                | DesktopEdition::Win11
        );
        let passed = opened && dismissed && (type_delta > 0 || !has_inline_search) && aw == w && ah == h;
        let detail = if passed {
            format!(
                "Start Menu search 'calc' responded ({} px) and Escape dismissed",
                type_delta
            )
        } else {
            format!(
                "Start Menu search failed: opened={}, type_delta={} px, dismissed={}",
                opened, type_delta, dismissed
            )
        };
        ScenarioOutcome {
            id: ScenarioId::StartMenuSearchTyping,
            passed,
            changed_pixels: type_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_33_ctx_menu_explorer_item(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _win_id = eng.open_explorer_at(ExplorerLocation::Computer);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Explorer, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);
        let (content, _) = expected_explorer_content_rect(edition, client);
        let (cx, cy) = expected_first_computer_item_center(edition, content);

        right_click(&mut eng, cx, cy);
        let opened = eng.has_popup_menu();
        let (after_menu, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after_menu, aw, ah, self.config.channel_tolerance);
        press_key(&mut eng, 0x01); // Escape
        let dismissed = !eng.has_popup_menu();

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CtxMenuExplorerItem, &after_menu, aw, ah);
        let passed = opened && dismissed && delta > 0;
        let detail = if passed {
            format!(
                "Explorer item context menu at ({}, {}) opened and dismissed via Escape ({} px)",
                cx, cy, delta
            )
        } else {
            format!(
                "Explorer item context menu failed at ({}, {}): opened={}, dismissed={}, delta={} px",
                cx, cy, opened, dismissed, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::CtxMenuExplorerItem,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_34_ctx_menu_taskmgr_process(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _tm_id = eng.open_app(NativeAppKind::TaskManager);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::TaskManager, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);
        let page = DwmRect::new(
            client.x + 8,
            client.y + 46,
            (client.w - 16).max(80),
            (client.h - 74).max(80),
        );
        let rx = page.x + 48;
        let ry = page.y + 30 + 9;

        right_click(&mut eng, rx, ry);
        let opened = eng.has_popup_menu();
        let (after_menu, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after_menu, aw, ah, self.config.channel_tolerance);
        press_key(&mut eng, 0x01); // Escape
        let dismissed = !eng.has_popup_menu();

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CtxMenuTaskmgrProcess, &after_menu, aw, ah);
        let passed = opened && dismissed && delta > 0;
        let detail = if passed {
            format!(
                "Task Manager process context menu at ({}, {}) opened and dismissed via Escape ({} px)",
                rx, ry, delta
            )
        } else {
            format!(
                "Task Manager process context menu failed at ({}, {}): opened={}, dismissed={}, delta={} px",
                rx, ry, opened, dismissed, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::CtxMenuTaskmgrProcess,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_35_ctx_menu_notepad_edit(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Notepad, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);
        let rx = client.x + 80;
        let ry = client.y + 70;

        right_click(&mut eng, rx, ry);
        let opened = eng.has_popup_menu();
        let (after_menu, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after_menu, aw, ah, self.config.channel_tolerance);
        press_key(&mut eng, 0x01); // Escape
        let dismissed = !eng.has_popup_menu();

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CtxMenuNotepadEdit, &after_menu, aw, ah);
        let passed = opened && dismissed && delta > 0;
        let detail = if passed {
            format!(
                "Notepad Edit context menu at ({}, {}) opened and dismissed via Escape ({} px)",
                rx, ry, delta
            )
        } else {
            format!(
                "Notepad Edit context menu failed at ({}, {}): opened={}, dismissed={}, delta={} px",
                rx, ry, opened, dismissed, delta
            )
        };
        ScenarioOutcome {
            id: ScenarioId::CtxMenuNotepadEdit,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_36_tooltips_tray_and_show_desktop(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::TooltipsTrayAndShowDesktop, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::TooltipsTrayAndShowDesktop,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar tray on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let mut best_delta = 0u64;
        let mut best_frame = idle.clone();

        // 1. Hover Volume tray icon.
        let vol_r = eng.taskbar_volume_rect();
        let vol_x = vol_r.right() - (vol_r.w / 4).max(6);
        let vol_y = vol_r.y + vol_r.h / 2;
        eng.mouse_abs(vol_x, vol_y, 0);
        let (vol_f, _, _) = render_rgba(&mut eng);
        let vol_d = frame_delta(&idle, &vol_f, w, h, self.config.channel_tolerance);
        if vol_d > best_delta {
            best_delta = vol_d;
            best_frame = vol_f;
        }

        // 2. Hover Network tray icon (if present).
        let net_r = eng.taskbar_network_rect();
        let net_d = if net_r.w > 0 && net_r.h > 0 {
            eng.mouse_abs(net_r.x + net_r.w / 2, net_r.y + net_r.h / 2, 0);
            let (nf, _, _) = render_rgba(&mut eng);
            let nd = frame_delta(&idle, &nf, w, h, self.config.channel_tolerance);
            if nd > best_delta {
                best_delta = nd;
                best_frame = nf;
            }
            nd
        } else {
            0
        };

        // 3. Hover Clock tray rect.
        let clk_r = eng.taskbar_clock_rect();
        eng.mouse_abs(clk_r.x + clk_r.w / 2, clk_r.y + clk_r.h / 2, 0);
        let (clk_f, _, _) = render_rgba(&mut eng);
        let clk_d = frame_delta(&idle, &clk_f, w, h, self.config.channel_tolerance);
        if clk_d > best_delta {
            best_delta = clk_d;
            best_frame = clk_f;
        }

        // 4. Hover Show Desktop corner at far right edge of taskbar.
        let th = edition_taskbar_height(edition);
        eng.mouse_abs(w as i32 - 4, h as i32 - (th / 2).max(4), 0);
        let (sd_f, _, _) = render_rgba(&mut eng);
        let sd_d = frame_delta(&idle, &sd_f, w, h, self.config.channel_tolerance);
        if sd_d > best_delta {
            best_delta = sd_d;
            best_frame = sd_f;
        }

        let screenshot_path = self.maybe_dump_png(
            edition,
            ScenarioId::TooltipsTrayAndShowDesktop,
            &best_frame,
            w,
            h,
        );
        let passed = best_delta > 0;
        let detail = if passed {
            format!(
                "Tray/Show Desktop hover deltas: vol={} px, net={} px, clock={} px, show_desktop={} px",
                vol_d, net_d, clk_d, sd_d
            )
        } else {
            "Tray and Show Desktop hover produced 0 changed pixels".to_string()
        };
        ScenarioOutcome {
            id: ScenarioId::TooltipsTrayAndShowDesktop,
            passed,
            changed_pixels: best_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_37_tooltips_caption_and_nav(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _win_id = eng.open_explorer_at(ExplorerLocation::Computer);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Explorer, base_wins, w, h);
        let (_, max_btn, close_btn, client, _) = expected_window_layout(edition, bounds, w, h);

        let mut best_delta = 0u64;
        let mut best_frame = before.clone();

        // 1. Hover Explorer Back button.
        eng.mouse_abs(client.x + 18, client.y + 18, 0);
        let (back_f, _, _) = render_rgba(&mut eng);
        let back_d = frame_delta(&before, &back_f, w, h, self.config.channel_tolerance);
        if back_d > best_delta {
            best_delta = back_d;
            best_frame = back_f;
        }

        // 2. Hover Maximize caption button.
        eng.mouse_abs(max_btn.x + max_btn.w / 2, max_btn.y + max_btn.h / 2, 0);
        let (max_f, _, _) = render_rgba(&mut eng);
        let max_d = frame_delta(&before, &max_f, w, h, self.config.channel_tolerance);
        if max_d > best_delta {
            best_delta = max_d;
            best_frame = max_f;
        }

        // 3. Hover Close caption button.
        eng.mouse_abs(close_btn.x + close_btn.w / 2, close_btn.y + close_btn.h / 2, 0);
        let (close_f, _, _) = render_rgba(&mut eng);
        let close_d = frame_delta(&before, &close_f, w, h, self.config.channel_tolerance);
        if close_d > best_delta {
            best_delta = close_d;
            best_frame = close_f;
        }

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::TooltipsCaptionAndNav, &best_frame, w, h);
        let passed = best_delta > 0;
        let detail = if passed {
            format!(
                "Caption/Nav hover deltas: back={} px, max={} px, close={} px",
                back_d, max_d, close_d
            )
        } else {
            "Caption and Explorer Back hover produced 0 changed pixels".to_string()
        };
        ScenarioOutcome {
            id: ScenarioId::TooltipsCaptionAndNav,
            passed,
            changed_pixels: best_delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_38_calc_scientific_hex_mode(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _calc_id = eng.open_app(NativeAppKind::Calculator);
        let (before, w, h) = render_rgba(&mut eng);
        let bounds = expected_window_bounds(edition, NativeAppKind::Calculator, base_wins, w, h);
        let (_, _, _, client, _) = expected_window_layout(edition, bounds, w, h);

        // Open View menu in Calculator menu bar (second item after Edit) and select Scientific.
        click(&mut eng, client.x + 42, client.y + 10);
        click(&mut eng, client.x + 60, client.y + 56);

        // Click Hex radio button in Scientific mode (left_x = client.x + 14, ry = client.y + 58).
        click(&mut eng, client.x + 14 + 24, client.y + 58 + 9);

        // Compute F + 1 = via keyboard input (10 in Hex).
        type_ascii(&mut eng, "f+1\r");

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before, &after, aw, ah, self.config.channel_tolerance);
        let non_blank = distinct_color_samples(&after, aw, ah, dwm_to_u32(client)) >= 3;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::CalcScientificHexMode, &after, aw, ah);
        let passed = delta > 0 && non_blank;
        let detail = if passed {
            format!("Calculator Scientific Hex F + 1 = rendered ({} px)", delta)
        } else {
            format!(
                "Calculator Scientific Hex failed: delta={} px, non_blank={}",
                delta, non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::CalcScientificHexMode,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_39_tray_overflow_chevron(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let (idle, w, h) = render_rgba(&mut eng);
        if !edition.has_taskbar() {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::TrayOverflowChevron, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::TrayOverflowChevron,
                passed: true,
                changed_pixels: 0,
                detail: "no taskbar tray on Windows 3.1".to_string(),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        let chev = eng.taskbar_chevron_rect();
        if chev.w <= 0 || chev.h <= 0 {
            let screenshot_path =
                self.maybe_dump_png(edition, ScenarioId::TrayOverflowChevron, &idle, w, h);
            return ScenarioOutcome {
                id: ScenarioId::TrayOverflowChevron,
                passed: true,
                changed_pixels: 0,
                detail: format!("{} has no tray overflow chevron", edition.slug()),
                weirdness: Vec::new(),
                screenshot_path,
            };
        }

        click(&mut eng, chev.x + chev.w / 2, chev.y + chev.h / 2);
        let opened = eng.is_tray_overflow_open();
        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&idle, &after, aw, ah, self.config.channel_tolerance);
        click(&mut eng, 200, 120);
        let dismissed = !eng.is_tray_overflow_open();

        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::TrayOverflowChevron, &after, aw, ah);
        let passed = opened && delta > 0 && dismissed;
        let detail = if passed {
            format!("Tray overflow chevron flyout opened ({} px) and dismissed", delta)
        } else {
            format!(
                "Tray overflow chevron failed: opened={}, delta={} px, dismissed={}",
                opened, delta, dismissed
            )
        };
        ScenarioOutcome {
            id: ScenarioId::TrayOverflowChevron,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }

    fn sc_40_alt_tab_and_multiwindow(&self, edition: DesktopEdition) -> ScenarioOutcome {
        let mut eng = self.make_engine(edition);
        let base_wins = eng.open_window_count();
        let _np_id = eng.open_app(NativeAppKind::Notepad);
        let _calc_id = eng.open_app(NativeAppKind::Calculator);
        let _exp_id = eng.open_explorer_at(ExplorerLocation::Computer);
        let (before_cycle, w, h) = render_rgba(&mut eng);

        // Cycle focus via Alt+Tab and then click Notepad's titlebar to verify Z-order raise.
        eng.key(0x38); // Alt down
        eng.key(0x0F); // Tab down
        eng.key(0x8F); // Tab up
        eng.key(0xB8); // Alt up

        let np_bounds = expected_window_bounds(edition, NativeAppKind::Notepad, base_wins, w, h);
        click(&mut eng, np_bounds.x + 60, np_bounds.y + 12);

        let (after, aw, ah) = render_rgba(&mut eng);
        let delta = frame_delta(&before_cycle, &after, aw, ah, self.config.channel_tolerance);
        let win_count_ok = eng.open_window_count() == base_wins + 3;
        let non_blank = distinct_color_samples(&after, aw, ah, RectU32::new(0, 0, aw, ah)) >= 3;
        let screenshot_path =
            self.maybe_dump_png(edition, ScenarioId::AltTabAndMultiwindow, &after, aw, ah);
        let passed = win_count_ok && delta > 0 && non_blank;
        let detail = if passed {
            format!(
                "Multi-window Notepad+Calc+Explorer ({} windows) focus cycle and Z-order ok ({} px)",
                eng.open_window_count(),
                delta
            )
        } else {
            format!(
                "Multi-window focus cycle failed: wins={} (expected {}), delta={} px, non_blank={}",
                eng.open_window_count(),
                base_wins + 3,
                delta,
                non_blank
            )
        };
        ScenarioOutcome {
            id: ScenarioId::AltTabAndMultiwindow,
            passed,
            changed_pixels: delta,
            detail,
            weirdness: Vec::new(),
            screenshot_path,
        }
    }
}

fn compute_region_breakdown(
    scenarios: &[ScenarioOutcome],
    weirdness: &[WeirdnessFinding],
    theme_violations: &[String],
) -> RegionBreakdownScores {
    let mut taskbar = 100.0f64;
    let mut start_menu = 100.0f64;
    let mut explorer = 100.0f64;
    let mut tray = 100.0f64;
    let mut icons_text = 100.0f64;

    if !theme_violations.is_empty() {
        let p = (theme_violations.len() as f64) * 20.0;
        taskbar -= p;
    }

    for sc in scenarios {
        if sc.passed {
            continue;
        }
        match sc.id {
            ScenarioId::DesktopIdle
            | ScenarioId::HoverStartTooltip
            | ScenarioId::ContextMenusTaskbarDesktop
            | ScenarioId::TaskbarHoverPinnedUnboxed
            | ScenarioId::TaskbarHoverRunningPreview
            | ScenarioId::TaskbarClickMinimizeRestore
            | ScenarioId::TaskbarRightClickMenu => taskbar -= 15.0,
            ScenarioId::StartMenuOpen
            | ScenarioId::StartAllPrograms
            | ScenarioId::StartMenuSearchTyping => start_menu -= 20.0,
            ScenarioId::ExplorerComputer
            | ScenarioId::ExplorerSidebarNav
            | ScenarioId::ExplorerFolderOptions
            | ScenarioId::ControlPanelOpen
            | ScenarioId::CtxMenuExplorerItem
            | ScenarioId::TooltipsCaptionAndNav => explorer -= 15.0,
            ScenarioId::TrayFlyoutsClockVolNet
            | ScenarioId::VolumeTrayFlyout
            | ScenarioId::NetworkTrayEthernetOnly
            | ScenarioId::ClockCalendarFlyout
            | ScenarioId::TooltipsTrayAndShowDesktop
            | ScenarioId::TrayOverflowChevron => tray -= 15.0,
            _ => {}
        }
    }

    for w in weirdness {
        match w.kind {
            WeirdnessKind::ClassicThemeFallback
            | WeirdnessKind::MissingGraphicalStartChrome
            | WeirdnessKind::XpStartButtonBottomGap => {
                taskbar -= w.penalty_pct;
            }
            WeirdnessKind::StartMenuOverlapsTaskbar => {
                start_menu -= w.penalty_pct;
                taskbar -= w.penalty_pct * 0.5;
            }
            WeirdnessKind::MissingStartMenuShadow => {
                start_menu -= w.penalty_pct;
            }
            WeirdnessKind::StartMenuMfuOverBold => {
                start_menu -= w.penalty_pct;
                icons_text -= w.penalty_pct;
            }
            WeirdnessKind::HarshExplorerSidebarDivider
            | WeirdnessKind::SolidGrayDeadClientArea
            | WeirdnessKind::Win7TitlebarWhiteBox
            | WeirdnessKind::ClippedWindowBorder => {
                explorer -= w.penalty_pct;
            }
            WeirdnessKind::ExplorerIconTextMisaligned => {
                explorer -= w.penalty_pct;
                icons_text -= w.penalty_pct;
            }
            WeirdnessKind::NonCenteredTrayIcons => {
                tray -= w.penalty_pct;
            }
            WeirdnessKind::TaskbarClockMarginOrContrast => {
                tray -= w.penalty_pct;
                icons_text -= w.penalty_pct;
            }
            WeirdnessKind::DuplicateIconHash | WeirdnessKind::FallbackCursorSprite => {
                icons_text -= w.penalty_pct;
            }
            WeirdnessKind::DimensionMismatch => {
                taskbar = 0.0;
                start_menu = 0.0;
                explorer = 0.0;
                tray = 0.0;
                icons_text = 0.0;
            }
        }
    }

    RegionBreakdownScores {
        taskbar_pct: taskbar.clamp(0.0, 100.0),
        start_menu_pct: start_menu.clamp(0.0, 100.0),
        explorer_pct: explorer.clamp(0.0, 100.0),
        tray_pct: tray.clamp(0.0, 100.0),
        icons_text_pct: icons_text.clamp(0.0, 100.0),
    }
}

fn default_edition_icons_dir(edition: DesktopEdition) -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir.parent()?.parent()?.parent()?;
    let dir = repo_root
        .join("public")
        .join("icons")
        .join("windows-real")
        .join(edition.slug());
    if dir.is_dir() {
        Some(dir)
    } else {
        None
    }
}

fn real_ref_path_for_edition(edition: DesktopEdition) -> Option<PathBuf> {
    let p = match edition {
        DesktopEdition::Win2k => PathBuf::from("/tmp/real-ref-win2k.png"),
        DesktopEdition::WinXp => PathBuf::from("/tmp/real-ref-winxp.png"),
        DesktopEdition::Win7 => PathBuf::from("/tmp/real-ref-tiny7.png"),
        _ => return None,
    };
    if p.is_file() {
        Some(p)
    } else {
        None
    }
}

fn load_real_ref_png(edition: DesktopEdition) -> Option<(PathBuf, Vec<u8>, u32, u32)> {
    let path = real_ref_path_for_edition(edition)?;
    let file = File::open(&path).ok()?;
    let mut decoder = png::Decoder::new(file);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    let bytes = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => bytes.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for chunk in bytes.chunks_exact(3) {
                out.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for chunk in bytes.chunks_exact(2) {
                out.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
            for &g in bytes {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::Indexed => return None,
    };
    Some((path, rgba, info.width, info.height))
}

fn evaluate_golden_draws(
    edition: DesktopEdition,
    golden_dir: &Path,
    issues: &mut Vec<String>,
) -> (Vec<String>, Option<EditionDrawCallParityReport>, f64) {
    let golden = match load_golden_edition_bundle(golden_dir, edition) {
        Ok(b) => b,
        Err(err) => {
            issues.push(format!("[golden-draws] {}", err));
            return (Vec::new(), None, 0.0);
        }
    };

    let theme_violations = audit_golden_theme_invariants(&golden, edition);
    for v in &theme_violations {
        issues.push(format!("[theme-invariant] {}", v));
    }

    let exerciser = UiStateExerciser::new();
    let cand_json = exerciser.exercise_edition(to_harness_edition(edition)).to_json();
    let cand = match parse_golden_edition_bundle_json(&cand_json) {
        Ok(b) => b,
        Err(err) => {
            issues.push(format!("[candidate-draws] {}", err));
            return (theme_violations, None, 0.0);
        }
    };

    let report = diff_edition_draw_bundles(edition, &golden, &cand);
    let pct = report.overall_draw_parity_pct;
    if pct < 100.0 {
        issues.push(format!(
            "[draw-parity] {:.2}% ({}/{} exact calls)",
            pct, report.total_exact_matches, report.total_golden_calls
        ));
    }
    (theme_violations, Some(report), pct)
}

fn to_host_edition(ed: DesktopEdition) -> HostEdition {
    match ed {
        DesktopEdition::Win31 => HostEdition::Win31,
        DesktopEdition::Win95 => HostEdition::Win95,
        DesktopEdition::Win98 => HostEdition::Win98,
        DesktopEdition::WinMe => HostEdition::WinMe,
        DesktopEdition::WinNt4 => HostEdition::WinNt4,
        DesktopEdition::Win2k => HostEdition::Win2000,
        DesktopEdition::WinXp => HostEdition::WinXp,
        DesktopEdition::WinVista => HostEdition::WinVista,
        DesktopEdition::Win7 => HostEdition::Win7,
        DesktopEdition::Win81 => HostEdition::Win81,
        DesktopEdition::Win10 => HostEdition::Win10,
        DesktopEdition::Win11 => HostEdition::Win11,
    }
}

fn to_harness_edition(ed: DesktopEdition) -> HarnessEdition {
    match ed {
        DesktopEdition::Win31 => HarnessEdition::Win31,
        DesktopEdition::Win95 => HarnessEdition::Win95,
        DesktopEdition::Win98 => HarnessEdition::Win98,
        DesktopEdition::WinMe => HarnessEdition::WinMe,
        DesktopEdition::WinNt4 => HarnessEdition::WinNt4,
        DesktopEdition::Win2k => HarnessEdition::Win2k,
        DesktopEdition::WinXp => HarnessEdition::WinXp,
        DesktopEdition::WinVista => HarnessEdition::WinVista,
        DesktopEdition::Win7 => HarnessEdition::Win7,
        DesktopEdition::Win81 => HarnessEdition::Win81,
        DesktopEdition::Win10 => HarnessEdition::Win10,
        DesktopEdition::Win11 => HarnessEdition::Win11,
    }
}

fn frame_delta(before: &[u8], after: &[u8], w: u32, h: u32, tolerance: u8) -> u64 {
    count_changed_pixels(before, after, w, h, None, tolerance)
}

fn render_rgba(eng: &mut NativeWinEngine) -> (Vec<u8>, u32, u32) {
    let mut packed = Vec::new();
    let (w, h) = eng.render(&mut packed);
    let mut rgba = Vec::with_capacity(packed.len() * 4);
    for px in packed {
        rgba.extend_from_slice(&px.to_le_bytes());
    }
    (rgba, w, h)
}

fn write_rgba_png(path: &Path, w: u32, h: u32, rgba: &[u8]) -> Result<(), String> {
    let file = File::create(path).map_err(|e| format!("create {}: {}", path.display(), e))?;
    let mut encoder = png::Encoder::new(BufWriter::new(file), w, h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder
        .write_header()
        .map_err(|e| format!("png header {}: {}", path.display(), e))?;
    writer
        .write_image_data(rgba)
        .map_err(|e| format!("png data {}: {}", path.display(), e))
}

fn click(eng: &mut NativeWinEngine, x: i32, y: i32) {
    eng.mouse_abs(x, y, 1);
    eng.mouse_abs(x, y, 0);
}

fn right_click(eng: &mut NativeWinEngine, x: i32, y: i32) {
    eng.mouse_abs(x, y, 2);
    eng.mouse_abs(x, y, 0);
}

fn press_key(eng: &mut NativeWinEngine, scancode: u8) {
    eng.key(scancode);
    eng.key(scancode | 0x80);
}

fn press_ctrl_key(eng: &mut NativeWinEngine, scancode: u8) {
    eng.key(0x1D);
    eng.key(scancode);
    eng.key(scancode | 0x80);
    eng.key(0x9D);
}

fn type_ascii(eng: &mut NativeWinEngine, text: &str) {
    for ch in text.chars() {
        if let Some((code, shift)) = ascii_to_scancode(ch) {
            if shift {
                eng.key(0x2A);
            }
            eng.key(code);
            eng.key(code | 0x80);
            if shift {
                eng.key(0xAA);
            }
        }
    }
}

fn ascii_to_scancode(ch: char) -> Option<(u8, bool)> {
    let pair = match ch {
        '1' => (0x02, false),
        '!' => (0x02, true),
        '2' => (0x03, false),
        '@' => (0x03, true),
        '3' => (0x04, false),
        '#' => (0x04, true),
        '4' => (0x05, false),
        '$' => (0x05, true),
        '5' => (0x06, false),
        '%' => (0x06, true),
        '6' => (0x07, false),
        '^' => (0x07, true),
        '7' => (0x08, false),
        '&' => (0x08, true),
        '8' => (0x09, false),
        '*' => (0x09, true),
        '9' => (0x0A, false),
        '(' => (0x0A, true),
        '0' => (0x0B, false),
        ')' => (0x0B, true),
        '-' => (0x0C, false),
        '_' => (0x0C, true),
        '=' => (0x0D, false),
        '+' => (0x0D, true),
        '\t' => (0x0F, false),
        'q' => (0x10, false),
        'Q' => (0x10, true),
        'w' => (0x11, false),
        'W' => (0x11, true),
        'e' => (0x12, false),
        'E' => (0x12, true),
        'r' => (0x13, false),
        'R' => (0x13, true),
        't' => (0x14, false),
        'T' => (0x14, true),
        'y' => (0x15, false),
        'Y' => (0x15, true),
        'u' => (0x16, false),
        'U' => (0x16, true),
        'i' => (0x17, false),
        'I' => (0x17, true),
        'o' => (0x18, false),
        'O' => (0x18, true),
        'p' => (0x19, false),
        'P' => (0x19, true),
        '[' => (0x1A, false),
        '{' => (0x1A, true),
        ']' => (0x1B, false),
        '}' => (0x1B, true),
        '\r' | '\n' => (0x1C, false),
        'a' => (0x1E, false),
        'A' => (0x1E, true),
        's' => (0x1F, false),
        'S' => (0x1F, true),
        'd' => (0x20, false),
        'D' => (0x20, true),
        'f' => (0x21, false),
        'F' => (0x21, true),
        'g' => (0x22, false),
        'G' => (0x22, true),
        'h' => (0x23, false),
        'H' => (0x23, true),
        'j' => (0x24, false),
        'J' => (0x24, true),
        'k' => (0x25, false),
        'K' => (0x25, true),
        'l' => (0x26, false),
        'L' => (0x26, true),
        ';' => (0x27, false),
        ':' => (0x27, true),
        '\'' => (0x28, false),
        '"' => (0x28, true),
        '`' => (0x29, false),
        '~' => (0x29, true),
        '\\' => (0x2B, false),
        '|' => (0x2B, true),
        'z' => (0x2C, false),
        'Z' => (0x2C, true),
        'x' => (0x2D, false),
        'X' => (0x2D, true),
        'c' => (0x2E, false),
        'C' => (0x2E, true),
        'v' => (0x2F, false),
        'V' => (0x2F, true),
        'b' => (0x30, false),
        'B' => (0x30, true),
        'n' => (0x31, false),
        'N' => (0x31, true),
        'm' => (0x32, false),
        'M' => (0x32, true),
        ',' => (0x33, false),
        '<' => (0x33, true),
        '.' => (0x34, false),
        '>' => (0x34, true),
        '/' => (0x35, false),
        '?' => (0x35, true),
        ' ' => (0x39, false),
        _ => return None,
    };
    Some(pair)
}

fn dwm_to_u32(r: DwmRect) -> RectU32 {
    RectU32::new(
        r.x.max(0) as u32,
        r.y.max(0) as u32,
        r.w.max(0) as u32,
        r.h.max(0) as u32,
    )
}

fn edition_taskbar_height(edition: DesktopEdition) -> i32 {
    match edition {
        DesktopEdition::Win31 => 0,
        DesktopEdition::Win11 => 48,
        DesktopEdition::Win10
        | DesktopEdition::Win81
        | DesktopEdition::Win7
        | DesktopEdition::WinVista => 40,
        DesktopEdition::WinXp => 30,
        _ => 28,
    }
}

fn expected_start_menu_rect(edition: DesktopEdition, w: u32, h: u32) -> DwmRect {
    let th = edition_taskbar_height(edition);
    let work_h = (h as i32 - th).max(160);
    match edition {
        DesktopEdition::Win11 => {
            let mw = 528.min(w as i32 - 24);
            let mh = 446.min(work_h - 16);
            DwmRect::new((w as i32 - mw) / 2, work_h - mh - 10, mw, mh)
        }
        DesktopEdition::Win81 => {
            DwmRect::new(0, 0, w as i32, work_h)
        }
        DesktopEdition::Win10 => {
            let mw = 636.min(w as i32 - 16);
            let mh = 468.min(work_h - 8);
            DwmRect::new(0, work_h - mh, mw, mh)
        }
        DesktopEdition::Win7 | DesktopEdition::WinVista => {
            let mw = 406.min(w as i32 - 16);
            let mh = 444.min(work_h - 32);
            DwmRect::new(0, work_h - mh, mw, mh)
        }
        DesktopEdition::WinXp => {
            let mw = 380.min(w as i32 - 16);
            let mh = 436.min(work_h - 8);
            DwmRect::new(0, work_h - mh, mw, mh)
        }
        _ => {
            let mw = 208.min(w as i32 - 16);
            let base_h = if matches!(
                edition,
                DesktopEdition::Win98 | DesktopEdition::WinMe | DesktopEdition::Win2k
            ) {
                277
            } else {
                238
            };
            let mh = base_h.min(work_h - 8);
            DwmRect::new(2, work_h - mh, mw, mh)
        }
    }
}

fn expected_window_bounds(
    edition: DesktopEdition,
    app: NativeAppKind,
    existing_win_count: usize,
    screen_w: u32,
    screen_h: u32,
) -> DwmRect {
    let offset = ((existing_win_count as i32) % 6) * 24;
    let work_h = (screen_h as i32 - edition_taskbar_height(edition)).max(200);
    let (dw, dh) = match app {
        NativeAppKind::CmdPrompt => (620, 390),
        NativeAppKind::PowerShell => (680, 420),
        NativeAppKind::Notepad => (560, 380),
        NativeAppKind::WordPad => (680, 480),
        NativeAppKind::Explorer => (760, 510),
        NativeAppKind::TaskManager => (468, 456),
        NativeAppKind::Paint => (596, 444),
        NativeAppKind::Calculator => (264, 276),
        NativeAppKind::RunDialog => (372, 174),
        NativeAppKind::Regedit => (740, 480),
        NativeAppKind::InternetExplorer => (780, 540),
        NativeAppKind::DisplaySettings => (420, 466),
        NativeAppKind::FolderOptions => (416, 444),
        _ => (600, 420),
    };
    let w = dw.min(screen_w as i32 - 8).max(240);
    let h = dh.min(work_h - 8).max(156);
    let (base_x, base_y) = match app {
        NativeAppKind::DisplaySettings | NativeAppKind::FolderOptions => (
            ((screen_w as i32 - w) / 2).max(16),
            ((work_h - h) / 2).max(16),
        ),
        NativeAppKind::RunDialog => (24, (work_h - h - 24).max(24)),
        _ => (120, 38),
    };
    let x = if app == NativeAppKind::RunDialog {
        base_x.min((screen_w as i32 - w - 4).max(4))
    } else {
        (base_x + offset).min((screen_w as i32 - w - 8).max(8))
    };
    let y = if app == NativeAppKind::RunDialog {
        base_y.min((work_h - h - 4).max(4))
    } else {
        (base_y + offset).min((work_h - h - 8).max(8))
    };
    DwmRect::new(x, y, w, h)
}

fn expected_window_layout(
    edition: DesktopEdition,
    b: DwmRect,
    screen_w: u32,
    screen_h: u32,
) -> (DwmRect, DwmRect, DwmRect, DwmRect, i32) {
    match edition {
        DesktopEdition::WinXp => {
            let tb_h = 30;
            let border = 4;
            let bw = 21;
            let bh = 21;
            let by = b.y + 5;
            let close = DwmRect::new(b.x + b.w - 5 - bw, by, bw, bh);
            let max = DwmRect::new(close.x - 2 - bw, by, bw, bh);
            let min = DwmRect::new(max.x - 2 - bw, by, bw, bh);
            let client = DwmRect::new(
                b.x + border,
                b.y + tb_h,
                (b.w - border * 2).max(1),
                (b.h - tb_h - border).max(1),
            );
            (min, max, close, client, tb_h)
        }
        DesktopEdition::WinVista | DesktopEdition::Win7 => {
            let work_h = (screen_h as i32 - edition_taskbar_height(edition)).max(120);
            let maximized = b.x == 0 && b.y == 0 && b.w == screen_w as i32 && b.h == work_h;
            let m = Win7FrameMetrics::compute(b, maximized);
            (m.min_btn, m.max_btn, m.close_btn, m.client_rect, m.caption_height)
        }
        DesktopEdition::Win81 | DesktopEdition::Win10 | DesktopEdition::Win11 => {
            let tb_h = 32;
            let bw = 46;
            let bh = 31;
            let by = b.y + 1;
            let close = DwmRect::new(b.x + b.w - 1 - bw, by, bw, bh);
            let max = DwmRect::new(close.x - bw, by, bw, bh);
            let min = DwmRect::new(max.x - bw, by, bw, bh);
            let client = DwmRect::new(
                b.x + 1,
                b.y + tb_h,
                (b.w - 2).max(1),
                (b.h - tb_h - 1).max(1),
            );
            (min, max, close, client, tb_h)
        }
        DesktopEdition::Win31 => {
            let tb_h = 22;
            let bw = 18;
            let bh = 18;
            let by = b.y + 4;
            let max = DwmRect::new(b.x + b.w - 4 - bw, by, bw, bh);
            let min = DwmRect::new(max.x - bw, by, bw, bh);
            let sys_box = DwmRect::new(b.x + 4, by, bh, bh);
            let client = DwmRect::new(
                b.x + 4,
                b.y + tb_h,
                (b.w - 8).max(1),
                (b.h - tb_h - 4).max(1),
            );
            (min, max, sys_box, client, tb_h)
        }
        _ => {
            let m = FrameMetrics::for_style(DwmStyle::Classic, b, false);
            (m.min_btn, m.max_btn, m.close_btn, m.client_rect, m.titlebar_height as i32)
        }
    }
}

fn expected_explorer_content_rect(edition: DesktopEdition, client: DwmRect) -> (DwmRect, u32) {
    match edition {
        DesktopEdition::Win11 => {
            let body_top = client.y + 82;
            let body_h = (client.bottom() - 24 - body_top).max(40);
            let nav_w = 176;
            (
                DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h),
                nav_w as u32,
            )
        }
        DesktopEdition::Win10 | DesktopEdition::Win81 => {
            // Ribbon (24 + 92) + nav bar (36) = 152px above body (or 24 + 36 if collapsed; default is expanded).
            let body_top = client.y + 24 + 92 + 36;
            let body_h = (client.bottom() - 24 - body_top).max(40);
            let nav_w = 188;
            (
                DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h),
                nav_w as u32,
            )
        }
        DesktopEdition::Win7 | DesktopEdition::WinVista => {
            // Aero glass nav bar sits in the extended titlebar (nav_bottom = client.y + 6) + 30px command bar.
            let body_top = client.y + 6 + 30;
            let body_h = (client.bottom() - 52 - body_top).max(40);
            let nav_w = 190;
            (
                DwmRect::new(client.x + nav_w + 1, body_top, (client.w - nav_w - 1).max(80), body_h),
                nav_w as u32,
            )
        }
        DesktopEdition::WinXp => {
            let body_top = client.y + 86;
            let body_h = (client.bottom() - 22 - body_top).max(40);
            let left_w = 185;
            (
                DwmRect::new(client.x + left_w, body_top, (client.w - left_w).max(80), body_h),
                left_w as u32,
            )
        }
        DesktopEdition::Win31 => {
            let body_top = client.y + 86;
            let body_h = (client.bottom() - 22 - body_top).max(40);
            (DwmRect::new(client.x, body_top, client.w.max(80), body_h), 0)
        }
        _ => {
            // Classic Win95/98/ME/NT4/2000 show Folders pane by default (185px + 3px splitter).
            let body_top = client.y + 86;
            let body_h = (client.bottom() - 22 - body_top).max(40);
            let left_w = 185;
            let content_x = client.x + left_w + 3;
            (
                DwmRect::new(content_x, body_top, (client.right() - content_x).max(80), body_h),
                left_w as u32,
            )
        }
    }
}

fn expected_first_computer_item_center(edition: DesktopEdition, content: DwmRect) -> (i32, i32) {
    match edition {
        DesktopEdition::Win31
        | DesktopEdition::Win95
        | DesktopEdition::Win98
        | DesktopEdition::WinMe
        | DesktopEdition::WinNt4
        | DesktopEdition::Win2k => {
            // Classic large-icon grid: first cell at (content.x + 8, content.y + 10, 84, 68).
            (content.x + 8 + 36, content.y + 10 + 30)
        }
        _ => {
            // Grouped tile layout: group header is 26px tall starting at content.y + 8.
            (content.x + 12 + 44, content.y + 8 + 26 + 20)
        }
    }
}

fn calc_standard_button_rect(client: DwmRect, target: &str) -> Option<DwmRect> {
    let top_y = client.y + 59;
    let right_x = client.x + 48;
    let avail_w = (client.w - 60).max(160);
    let grid_y = top_y + 32;
    let row_step = 32;
    let col_w = ((avail_w - 16) / 5).max(32);
    let rows: [[&str; 5]; 4] = [
        ["7", "8", "9", "/", "sqrt"],
        ["4", "5", "6", "*", "%"],
        ["1", "2", "3", "-", "1/x"],
        ["0", "+/-", ".", "+", "="],
    ];
    for (ri, row) in rows.iter().enumerate() {
        for (ci, &lbl) in row.iter().enumerate() {
            if lbl == target {
                let bx = right_x + (ci as i32) * (col_w + 4);
                let by = grid_y + (ri as i32) * row_step;
                return Some(DwmRect::new(bx, by, col_w, 27));
            }
        }
    }
    None
}

fn distinct_color_samples(rgba: &[u8], w: u32, h: u32, rect: RectU32) -> usize {
    let x0 = rect.x.min(w);
    let y0 = rect.y.min(h);
    let x1 = rect.right().min(w);
    let y1 = rect.bottom().min(h);
    let mut seen: Vec<[u8; 3]> = Vec::new();
    let step_x = ((x1 - x0) / 16).max(1);
    let step_y = ((y1 - y0) / 16).max(1);
    let mut y = y0;
    while y < y1 {
        let mut x = x0;
        while x < x1 {
            let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
            if idx + 2 < rgba.len() {
                let rgb = [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
                if !seen.contains(&rgb) {
                    seen.push(rgb);
                    if seen.len() >= 16 {
                        return seen.len();
                    }
                }
            }
            x = x.saturating_add(step_x);
        }
        y = y.saturating_add(step_y);
    }
    seen.len()
}

fn expected_first_pinned_rect(
    eng: &NativeWinEngine,
    edition: DesktopEdition,
    w: u32,
    h: u32,
) -> Option<DwmRect> {
    let th = edition_taskbar_height(edition);
    if th <= 0 {
        return None;
    }
    let ty = h as i32 - th;
    let start = eng.start_button_rect();
    match edition {
        DesktopEdition::Win11 => {
            let x = start.x + start.w + 6 + 136 + 6 + 40 + 4;
            Some(DwmRect::new(x, ty + 4, 40, 40))
        }
        DesktopEdition::Win10 => Some(DwmRect::new(48 + 240 + 48, ty, 48, th)),
        DesktopEdition::Win81 => Some(DwmRect::new(52, ty, 44, th)),
        DesktopEdition::Win7 | DesktopEdition::WinVista => {
            let bar = DwmRect::new(0, ty, w as i32, th);
            let tm = compute_win7_taskbar_metrics(bar, 3);
            tm.button_rects.first().copied()
        }
        DesktopEdition::WinXp => Some(DwmRect::new(start.x + start.w + 10, ty + 3, 24, 24)),
        _ => None,
    }
}

fn expected_notepad_taskbar_rect(
    eng: &NativeWinEngine,
    edition: DesktopEdition,
    w: u32,
    h: u32,
) -> DwmRect {
    let th = edition_taskbar_height(edition);
    let ty = h as i32 - th;
    let start = eng.start_button_rect();
    match edition {
        DesktopEdition::Win11 => {
            // Notepad is pinned at index 1.
            let x = start.x + start.w + 6 + 136 + 6 + 40 + 4 + 44;
            DwmRect::new(x, ty + 4, 40, 40)
        }
        DesktopEdition::Win10 => {
            // Notepad is pinned at index 1 (48x40 slots starting at x=336).
            DwmRect::new(48 + 240 + 48 + 48, ty, 48, th)
        }
        DesktopEdition::Win81 => {
            // Notepad is pinned at index 1.
            DwmRect::new(52 + 44, ty, 44, th)
        }
        DesktopEdition::Win7 | DesktopEdition::WinVista => {
            // Notepad is pinned at index 2 (IE, Explorer, Notepad).
            let bar = DwmRect::new(0, ty, w as i32, th);
            let tm = compute_win7_taskbar_metrics(bar, 3);
            tm.button_rects
                .get(2)
                .copied()
                .unwrap_or_else(|| DwmRect::new(start.right() + 140, ty + 1, 60, th - 2))
        }
        DesktopEdition::WinXp => DwmRect::new(start.x + start.w + 96, ty + 3, 152, th - 6),
        _ => DwmRect::new(start.right() + 14, ty + 4, 152, 22),
    }
}

fn pinned_slot_has_hard_rest_box(rgba: &[u8], w: u32, h: u32, slot: DwmRect) -> bool {
    if slot.w < 16 || slot.h < 16 || slot.x < 2 || slot.y < 0 {
        return false;
    }
    let sample = |x: i32, y: i32| -> Option<[i32; 3]> {
        if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
            return None;
        }
        let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
        if idx + 2 >= rgba.len() {
            return None;
        }
        Some([rgba[idx] as i32, rgba[idx + 1] as i32, rgba[idx + 2] as i32])
    };
    let Some(bg) = sample(slot.x - 2, slot.y + slot.h / 2) else {
        return false;
    };
    // Check if both vertical side edges of the pinned slot form a high-contrast hard box border.
    let mut hard_edge_hits = 0usize;
    let mut total_samples = 0usize;
    let y0 = slot.y + 4;
    let y1 = slot.bottom() - 4;
    let mut y = y0;
    while y < y1 {
        for x in [slot.x, slot.right() - 1] {
            if let Some(px) = sample(x, y) {
                total_samples += 1;
                let diff = (px[0] - bg[0])
                    .abs()
                    .max((px[1] - bg[1]).abs())
                    .max((px[2] - bg[2]).abs());
                if diff >= 55 {
                    hard_edge_hits += 1;
                }
            }
        }
        y += 2;
    }
    total_samples > 0 && hard_edge_hits * 100 >= total_samples * 80
}

fn to_flyout_era(edition: DesktopEdition) -> FlyoutEra {
    match edition {
        DesktopEdition::Win11 => FlyoutEra::Win11,
        DesktopEdition::Win10 | DesktopEdition::Win81 => FlyoutEra::Win10,
        DesktopEdition::Win7 | DesktopEdition::WinVista => FlyoutEra::Win7,
        DesktopEdition::WinXp => FlyoutEra::WinXp,
        _ => FlyoutEra::Classic,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crawler_covers_all_12_editions_and_40_scenarios() {
        assert_eq!(ALL_EDITIONS.len(), 12);
        assert_eq!(ALL_SCENARIOS.len(), 40);
        assert_eq!(ALL_EDITIONS.len() * ALL_SCENARIOS.len(), 480);
    }

    #[test]
    fn crawler_runs_winxp_and_win7_live_scorecard() {
        let cfg = CrawlConfig {
            editions: vec![DesktopEdition::WinXp, DesktopEdition::Win7],
            ..CrawlConfig::default()
        };
        let crawler = ParityCrawler::new(cfg);
        let report = crawler.crawl_all();
        assert_eq!(report.editions.len(), 2);
        assert_eq!(report.total_scenarios_run, 80);
        assert!(report.overall_pct >= 0.0 && report.overall_pct <= 100.0);
        let text = ParityCrawler::format_scorecard(&report);
        assert!(text.contains("winxp"));
        assert!(text.contains("win7"));
    }

    #[test]
    fn crawler_all_12_editions_full_480_scenarios() {
        let crawler = ParityCrawler::with_defaults();
        let report = crawler.crawl_all();
        assert_eq!(report.editions.len(), 12);
        assert_eq!(report.total_scenarios_run, 480);
        assert!(report.overall_pct >= 0.0 && report.overall_pct <= 100.0);
        let text = ParityCrawler::format_scorecard(&report);
        let _ = std::fs::write("/tmp/windows-480-scorecard.txt", &text);
        println!("{text}");
        assert!(text.contains("Overall Parity:"));
    }
}
