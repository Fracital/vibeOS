#![forbid(unsafe_code)]

//! Emulation-measured Windows desktop ground-truth parity oracle.
//!
//! Encodes exact pixel and shell metrics measured from real Windows editions
//! (Windows 3.1 through Windows 11 at 96 DPI) and rejects any 1px metric drift,
//! invented idle taskbar icon background boxes, taskbar pin drift, or
//! disallowed desktop shortcuts.

use std::fmt;

/// Supported Windows desktop editions covered by the emulation parity oracle.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Every supported Windows edition in chronological release order.
    pub const ALL: [WindowsEdition; 11] = [
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Human-readable edition label used in diagnostics.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// Returns the ground-truth desktop oracle entry for this edition.
    pub const fn oracle(self) -> &'static EmuDesktopOracle {
        oracle_for_edition(self)
    }
}

impl fmt::Display for WindowsEdition {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.display_name())
    }
}

/// Real-emulation-measured Windows desktop ground-truth metrics at 96 DPI.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct EmuDesktopOracle {
    pub edition: WindowsEdition,
    pub taskbar_height_px: i32,
    pub titlebar_height_px: i32,
    pub desktop_icon_size_px: i32,
    pub desktop_icon_cell_w: i32,
    pub desktop_icon_cell_h: i32,
    pub start_centered: bool,
    pub idle_taskbar_icon_has_bg_box: bool,
    pub window_corner_radius_px: u8,
    pub canonical_taskbar_pins: &'static [&'static str],
    pub disallowed_desktop_shortcuts: &'static [&'static str],
}

/// Observed metrics reported by a native or recompiled desktop shell for verification.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ObservedDesktopMetrics {
    pub edition: WindowsEdition,
    pub taskbar_height_px: i32,
    pub titlebar_height_px: i32,
    pub desktop_icon_size_px: i32,
    pub desktop_icon_cell_w: i32,
    pub desktop_icon_cell_h: i32,
    pub start_centered: bool,
    pub idle_taskbar_icon_has_bg_box: bool,
    pub window_corner_radius_px: u8,
    pub taskbar_pins: Vec<String>,
    pub desktop_shortcuts: Vec<String>,
}

impl ObservedDesktopMetrics {
    /// Builds an observed metrics record that matches the given oracle exactly.
    pub fn from_oracle(oracle: &EmuDesktopOracle) -> Self {
        Self {
            edition: oracle.edition,
            taskbar_height_px: oracle.taskbar_height_px,
            titlebar_height_px: oracle.titlebar_height_px,
            desktop_icon_size_px: oracle.desktop_icon_size_px,
            desktop_icon_cell_w: oracle.desktop_icon_cell_w,
            desktop_icon_cell_h: oracle.desktop_icon_cell_h,
            start_centered: oracle.start_centered,
            idle_taskbar_icon_has_bg_box: oracle.idle_taskbar_icon_has_bg_box,
            window_corner_radius_px: oracle.window_corner_radius_px,
            taskbar_pins: oracle
                .canonical_taskbar_pins
                .iter()
                .map(|pin| (*pin).to_string())
                .collect(),
            desktop_shortcuts: Vec::new(),
        }
    }
}

pub const ORACLE_WIN31: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win31,
    taskbar_height_px: 0,
    titlebar_height_px: 20,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Recycle Bin",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WIN95: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win95,
    taskbar_height_px: 28,
    titlebar_height_px: 18,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WIN98: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win98,
    taskbar_height_px: 28,
    titlebar_height_px: 18,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[
        "Internet Explorer",
        "Outlook Express",
        "Show Desktop",
        "View Channels",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WINME: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::WinMe,
    taskbar_height_px: 28,
    titlebar_height_px: 18,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[
        "Show Desktop",
        "Internet Explorer",
        "Windows Media Player",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WINNT4: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::WinNt4,
    taskbar_height_px: 28,
    titlebar_height_px: 18,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WIN2000: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win2000,
    taskbar_height_px: 28,
    titlebar_height_px: 18,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[
        "Show Desktop",
        "Internet Explorer",
        "Outlook Express",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WINXP: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::WinXp,
    taskbar_height_px: 30,
    titlebar_height_px: 30,
    desktop_icon_size_px: 32,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 75,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 6,
    canonical_taskbar_pins: &[
        "Internet Explorer",
        "Show Desktop",
        "Windows Media Player",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Microsoft Edge",
        "Microsoft Store",
    ],
};

pub const ORACLE_WIN7: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win7,
    taskbar_height_px: 40,
    titlebar_height_px: 29,
    desktop_icon_size_px: 48,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 100,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 6,
    canonical_taskbar_pins: &[
        "Internet Explorer",
        "Windows Explorer",
        "Windows Media Player",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "Network Neighborhood",
        "Microsoft Edge",
    ],
};

pub const ORACLE_WIN81: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win81,
    taskbar_height_px: 40,
    titlebar_height_px: 29,
    desktop_icon_size_px: 48,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 100,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[
        "Internet Explorer",
        "File Explorer",
        "Windows Store",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Command Prompt",
        "Registry Editor",
        "My Computer",
        "Network Neighborhood",
    ],
};

pub const ORACLE_WIN10: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win10,
    taskbar_height_px: 40,
    titlebar_height_px: 32,
    desktop_icon_size_px: 48,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 100,
    start_centered: false,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 0,
    canonical_taskbar_pins: &[
        "Microsoft Edge",
        "File Explorer",
        "Microsoft Store",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Control Panel",
        "Command Prompt",
        "Registry Editor",
        "My Computer",
        "Network Neighborhood",
        "Internet Explorer",
    ],
};

pub const ORACLE_WIN11: EmuDesktopOracle = EmuDesktopOracle {
    edition: WindowsEdition::Win11,
    taskbar_height_px: 48,
    titlebar_height_px: 32,
    desktop_icon_size_px: 48,
    desktop_icon_cell_w: 75,
    desktop_icon_cell_h: 100,
    start_centered: true,
    idle_taskbar_icon_has_bg_box: false,
    window_corner_radius_px: 8,
    canonical_taskbar_pins: &[
        "Search",
        "Task View",
        "Widgets",
        "Microsoft Edge",
        "File Explorer",
        "Microsoft Store",
    ],
    disallowed_desktop_shortcuts: &[
        "Task Manager",
        "Control Panel",
        "Command Prompt",
        "Registry Editor",
        "My Computer",
        "Network Neighborhood",
        "Internet Explorer",
    ],
};

/// All 11 desktop oracle entries in chronological order.
pub const ALL_ORACLES: [EmuDesktopOracle; 11] = [
    ORACLE_WIN31,
    ORACLE_WIN95,
    ORACLE_WIN98,
    ORACLE_WINME,
    ORACLE_WINNT4,
    ORACLE_WIN2000,
    ORACLE_WINXP,
    ORACLE_WIN7,
    ORACLE_WIN81,
    ORACLE_WIN10,
    ORACLE_WIN11,
];

/// Returns the ground-truth desktop oracle for the given Windows edition.
pub const fn oracle_for_edition(edition: WindowsEdition) -> &'static EmuDesktopOracle {
    match edition {
        WindowsEdition::Win31 => &ORACLE_WIN31,
        WindowsEdition::Win95 => &ORACLE_WIN95,
        WindowsEdition::Win98 => &ORACLE_WIN98,
        WindowsEdition::WinMe => &ORACLE_WINME,
        WindowsEdition::WinNt4 => &ORACLE_WINNT4,
        WindowsEdition::Win2000 => &ORACLE_WIN2000,
        WindowsEdition::WinXp => &ORACLE_WINXP,
        WindowsEdition::Win7 => &ORACLE_WIN7,
        WindowsEdition::Win81 => &ORACLE_WIN81,
        WindowsEdition::Win10 => &ORACLE_WIN10,
        WindowsEdition::Win11 => &ORACLE_WIN11,
    }
}

/// Returns a slice of all 11 ground-truth desktop oracles.
pub const fn all_oracles() -> &'static [EmuDesktopOracle] {
    &ALL_ORACLES
}

fn check_i32_metric(
    errors: &mut Vec<String>,
    edition: WindowsEdition,
    field: &str,
    expected: i32,
    observed: i32,
) {
    if observed != expected {
        let delta = observed - expected;
        errors.push(format!(
            "{}: {} drift: expected {}px, observed {}px (delta {:+}px)",
            edition, field, expected, observed, delta
        ));
    }
}

/// Verifies observed native desktop metrics against the exact emulation oracle.
///
/// Rejects any 1px metric drift, Start alignment mismatch, invented idle
/// taskbar icon background box, taskbar pin drift, or disallowed desktop
/// shortcut.
pub fn verify_native_metrics_against_oracle(
    observed: &ObservedDesktopMetrics,
) -> Result<(), Vec<String>> {
    let oracle = oracle_for_edition(observed.edition);
    let mut errors = Vec::new();

    check_i32_metric(
        &mut errors,
        observed.edition,
        "taskbar_height_px",
        oracle.taskbar_height_px,
        observed.taskbar_height_px,
    );
    check_i32_metric(
        &mut errors,
        observed.edition,
        "titlebar_height_px",
        oracle.titlebar_height_px,
        observed.titlebar_height_px,
    );
    check_i32_metric(
        &mut errors,
        observed.edition,
        "desktop_icon_size_px",
        oracle.desktop_icon_size_px,
        observed.desktop_icon_size_px,
    );
    check_i32_metric(
        &mut errors,
        observed.edition,
        "desktop_icon_cell_w",
        oracle.desktop_icon_cell_w,
        observed.desktop_icon_cell_w,
    );
    check_i32_metric(
        &mut errors,
        observed.edition,
        "desktop_icon_cell_h",
        oracle.desktop_icon_cell_h,
        observed.desktop_icon_cell_h,
    );

    if observed.start_centered != oracle.start_centered {
        errors.push(format!(
            "{}: start_centered mismatch: expected {}, observed {}",
            observed.edition, oracle.start_centered, observed.start_centered
        ));
    }

    if observed.idle_taskbar_icon_has_bg_box != oracle.idle_taskbar_icon_has_bg_box {
        if observed.idle_taskbar_icon_has_bg_box && !oracle.idle_taskbar_icon_has_bg_box {
            errors.push(format!(
                "{}: invented idle taskbar icon background box detected (idle_taskbar_icon_has_bg_box must be false)",
                observed.edition
            ));
        } else {
            errors.push(format!(
                "{}: idle_taskbar_icon_has_bg_box mismatch: expected {}, observed {}",
                observed.edition,
                oracle.idle_taskbar_icon_has_bg_box,
                observed.idle_taskbar_icon_has_bg_box
            ));
        }
    }

    if observed.window_corner_radius_px != oracle.window_corner_radius_px {
        let delta = i32::from(observed.window_corner_radius_px)
            - i32::from(oracle.window_corner_radius_px);
        errors.push(format!(
            "{}: window_corner_radius_px drift: expected {}px, observed {}px (delta {:+}px)",
            observed.edition,
            oracle.window_corner_radius_px,
            observed.window_corner_radius_px,
            delta
        ));
    }

    // Check canonical taskbar pins: missing, unexpected, or reordered pins all fail.
    let mut missing_pins = Vec::new();
    for &expected_pin in oracle.canonical_taskbar_pins {
        if !observed
            .taskbar_pins
            .iter()
            .any(|pin| pin.trim() == expected_pin)
        {
            missing_pins.push(expected_pin);
        }
    }
    for pin in &missing_pins {
        errors.push(format!(
            "{}: missing canonical taskbar pin '{}'",
            observed.edition, pin
        ));
    }

    let mut unexpected_pins = Vec::new();
    for observed_pin in &observed.taskbar_pins {
        let trimmed = observed_pin.trim();
        if !oracle
            .canonical_taskbar_pins
            .iter()
            .any(|&expected| expected == trimmed)
        {
            unexpected_pins.push(trimmed.to_string());
        }
    }
    for pin in &unexpected_pins {
        errors.push(format!(
            "{}: unexpected taskbar pin '{}' (not in canonical pins)",
            observed.edition, pin
        ));
    }

    if missing_pins.is_empty() && unexpected_pins.is_empty() {
        let exact_order = observed.taskbar_pins.len() == oracle.canonical_taskbar_pins.len()
            && observed
                .taskbar_pins
                .iter()
                .zip(oracle.canonical_taskbar_pins.iter())
                .all(|(obs, &exp)| obs.trim() == exp);
        if !exact_order {
            errors.push(format!(
                "{}: canonical taskbar pin order/count mismatch: expected {:?}, observed {:?}",
                observed.edition, oracle.canonical_taskbar_pins, observed.taskbar_pins
            ));
        }
    }

    // Check disallowed desktop shortcuts case-insensitively so casing changes cannot slip past.
    for shortcut in &observed.desktop_shortcuts {
        let trimmed = shortcut.trim();
        if let Some(&disallowed) = oracle
            .disallowed_desktop_shortcuts
            .iter()
            .find(|&&banned| banned.eq_ignore_ascii_case(trimmed))
        {
            errors.push(format!(
                "{}: disallowed desktop shortcut '{}' present (matches banned '{}')",
                observed.edition, trimmed, disallowed
            ));
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_eleven_editions_are_present_and_self_consistent() {
        assert_eq!(WindowsEdition::ALL.len(), 11);
        assert_eq!(all_oracles().len(), 11);

        for (idx, &edition) in WindowsEdition::ALL.iter().enumerate() {
            let oracle = oracle_for_edition(edition);
            assert_eq!(oracle.edition, edition);
            assert_eq!(edition.oracle(), oracle);
            assert_eq!(all_oracles()[idx], *oracle);

            let observed = ObservedDesktopMetrics::from_oracle(oracle);
            assert_eq!(
                verify_native_metrics_against_oracle(&observed),
                Ok(()),
                "baseline oracle must pass for {}",
                edition
            );
        }
    }

    #[test]
    fn exact_taskbar_and_titlebar_heights_for_all_editions() {
        let expected_heights = [
            (WindowsEdition::Win31, 0, 20),
            (WindowsEdition::Win95, 28, 18),
            (WindowsEdition::Win98, 28, 18),
            (WindowsEdition::WinMe, 28, 18),
            (WindowsEdition::WinNt4, 28, 18),
            (WindowsEdition::Win2000, 28, 18),
            (WindowsEdition::WinXp, 30, 30),
            (WindowsEdition::Win7, 40, 29),
            (WindowsEdition::Win81, 40, 29),
            (WindowsEdition::Win10, 40, 32),
            (WindowsEdition::Win11, 48, 32),
        ];

        for (edition, taskbar_h, titlebar_h) in expected_heights {
            let oracle = oracle_for_edition(edition);
            assert_eq!(
                oracle.taskbar_height_px, taskbar_h,
                "taskbar height mismatch for {}",
                edition
            );
            assert_eq!(
                oracle.titlebar_height_px, titlebar_h,
                "titlebar height mismatch for {}",
                edition
            );
        }
    }

    #[test]
    fn exact_icon_sizes_corner_radii_and_start_alignment() {
        for &edition in &WindowsEdition::ALL {
            let oracle = oracle_for_edition(edition);

            let expected_icon_px = match edition {
                WindowsEdition::Win31
                | WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp => 32,
                WindowsEdition::Win7
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11 => 48,
            };
            assert_eq!(oracle.desktop_icon_size_px, expected_icon_px);

            let expected_radius = match edition {
                WindowsEdition::Win11 => 8,
                WindowsEdition::Win7 | WindowsEdition::WinXp => 6,
                _ => 0,
            };
            assert_eq!(oracle.window_corner_radius_px, expected_radius);

            assert_eq!(oracle.start_centered, edition == WindowsEdition::Win11);
            assert!(!oracle.idle_taskbar_icon_has_bg_box);
        }
    }

    #[test]
    fn rejects_single_pixel_drift_on_every_numeric_metric() {
        for &edition in &WindowsEdition::ALL {
            let base = ObservedDesktopMetrics::from_oracle(oracle_for_edition(edition));

            // +1px taskbar drift
            let mut m = base.clone();
            m.taskbar_height_px += 1;
            let errs = verify_native_metrics_against_oracle(&m).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("taskbar_height_px"));
            assert!(errs[0].contains("+1px"));

            // -1px titlebar drift
            let mut m = base.clone();
            m.titlebar_height_px -= 1;
            let errs = verify_native_metrics_against_oracle(&m).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("titlebar_height_px"));
            assert!(errs[0].contains("-1px"));

            // +1px desktop icon size drift
            let mut m = base.clone();
            m.desktop_icon_size_px += 1;
            let errs = verify_native_metrics_against_oracle(&m).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("desktop_icon_size_px"));

            // +1px icon cell width drift
            let mut m = base.clone();
            m.desktop_icon_cell_w += 1;
            let errs = verify_native_metrics_against_oracle(&m).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("desktop_icon_cell_w"));

            // -1px icon cell height drift
            let mut m = base.clone();
            m.desktop_icon_cell_h -= 1;
            let errs = verify_native_metrics_against_oracle(&m).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("desktop_icon_cell_h"));

            // +1px window corner radius drift
            let mut m = base.clone();
            m.window_corner_radius_px = m.window_corner_radius_px.saturating_add(1);
            let errs = verify_native_metrics_against_oracle(&m).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("window_corner_radius_px"));
        }
    }

    #[test]
    fn rejects_invented_idle_taskbar_icon_bg_box_on_modern_editions() {
        for edition in [
            WindowsEdition::Win7,
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            let mut observed = ObservedDesktopMetrics::from_oracle(oracle_for_edition(edition));
            observed.idle_taskbar_icon_has_bg_box = true;

            let errs = verify_native_metrics_against_oracle(&observed).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(
                errs[0].contains("invented idle taskbar icon background box"),
                "unexpected error text for {}: {}",
                edition,
                errs[0]
            );
        }
    }

    #[test]
    fn rejects_start_alignment_mismatch() {
        let mut win10 = ObservedDesktopMetrics::from_oracle(&ORACLE_WIN10);
        win10.start_centered = true;
        let errs = verify_native_metrics_against_oracle(&win10).unwrap_err();
        assert_eq!(errs.len(), 1);
        assert!(errs[0].contains("start_centered"));

        let mut win11 = ObservedDesktopMetrics::from_oracle(&ORACLE_WIN11);
        win11.start_centered = false;
        let errs = verify_native_metrics_against_oracle(&win11).unwrap_err();
        assert_eq!(errs.len(), 1);
        assert!(errs[0].contains("start_centered"));
    }

    #[test]
    fn rejects_disallowed_desktop_shortcuts_including_task_manager_on_win10_and_win11() {
        for edition in [WindowsEdition::Win10, WindowsEdition::Win11] {
            let mut observed = ObservedDesktopMetrics::from_oracle(oracle_for_edition(edition));
            observed.desktop_shortcuts = vec![
                "Recycle Bin".to_string(),
                "Task Manager".to_string(),
            ];

            let errs = verify_native_metrics_against_oracle(&observed).unwrap_err();
            assert_eq!(errs.len(), 1);
            assert!(errs[0].contains("disallowed desktop shortcut"));
            assert!(errs[0].contains("Task Manager"));

            // Case-insensitive match must also fail loudly.
            observed.desktop_shortcuts = vec!["task manager".to_string()];
            let errs_ci = verify_native_metrics_against_oracle(&observed).unwrap_err();
            assert_eq!(errs_ci.len(), 1);
            assert!(errs_ci[0].contains("disallowed desktop shortcut"));
        }

        // Allowed shortcut (Recycle Bin) passes on Win 10 and Win 11.
        for edition in [WindowsEdition::Win10, WindowsEdition::Win11] {
            let mut observed = ObservedDesktopMetrics::from_oracle(oracle_for_edition(edition));
            observed.desktop_shortcuts = vec!["Recycle Bin".to_string()];
            assert_eq!(verify_native_metrics_against_oracle(&observed), Ok(()));
        }
    }

    #[test]
    fn rejects_taskbar_pin_missing_unexpected_or_reordered() {
        // Missing pin
        let mut win10 = ObservedDesktopMetrics::from_oracle(&ORACLE_WIN10);
        win10.taskbar_pins.pop();
        let errs = verify_native_metrics_against_oracle(&win10).unwrap_err();
        assert_eq!(errs.len(), 1);
        assert!(errs[0].contains("missing canonical taskbar pin"));

        // Unexpected extra pin
        let mut win7 = ObservedDesktopMetrics::from_oracle(&ORACLE_WIN7);
        win7.taskbar_pins.push("Task Manager".to_string());
        let errs = verify_native_metrics_against_oracle(&win7).unwrap_err();
        assert_eq!(errs.len(), 1);
        assert!(errs[0].contains("unexpected taskbar pin"));

        // Reordered pins
        let mut win11 = ObservedDesktopMetrics::from_oracle(&ORACLE_WIN11);
        win11.taskbar_pins.swap(0, 1);
        let errs = verify_native_metrics_against_oracle(&win11).unwrap_err();
        assert_eq!(errs.len(), 1);
        assert!(errs[0].contains("order/count mismatch"));
    }

    #[test]
    fn aggregates_multiple_violations_in_one_call() {
        let mut observed = ObservedDesktopMetrics::from_oracle(&ORACLE_WIN11);
        observed.taskbar_height_px = 47;
        observed.window_corner_radius_px = 0;
        observed.start_centered = false;
        observed.idle_taskbar_icon_has_bg_box = true;
        observed.desktop_shortcuts = vec!["Task Manager".to_string()];

        let errs = verify_native_metrics_against_oracle(&observed).unwrap_err();
        assert_eq!(errs.len(), 5);
    }
}
