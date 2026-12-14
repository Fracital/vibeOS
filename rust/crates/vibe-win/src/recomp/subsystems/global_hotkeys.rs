#![forbid(unsafe_code)]

//! Per-edition global Windows keyboard shortcut resolution.
//!
//! Maps Win32 virtual-key codes and modifier states to shell-level global
//! hotkey actions while enforcing exact historical availability across
//! Windows 3.1 through Windows 11.

use std::fmt;

/// Sequential edition IDs matching `recomp::era_from_edition_id`.
pub const EDITION_ID_WIN31: u32 = 0;
pub const EDITION_ID_WIN95: u32 = 1;
pub const EDITION_ID_WIN98: u32 = 2;
pub const EDITION_ID_WINME: u32 = 3;
pub const EDITION_ID_WINNT4: u32 = 4;
pub const EDITION_ID_WIN2000: u32 = 5;
pub const EDITION_ID_WINXP: u32 = 6;
pub const EDITION_ID_WINVISTA: u32 = 7;
pub const EDITION_ID_WIN7: u32 = 8;
pub const EDITION_ID_WIN81: u32 = 9;
pub const EDITION_ID_WIN10: u32 = 10;
pub const EDITION_ID_WIN11: u32 = 11;

/// Hex version edition IDs matching `recomp::runtime_guard`.
pub const EDITION_HEX_WIN31: u32 = 0x0310;
pub const EDITION_HEX_WIN95: u32 = 0x0400;
pub const EDITION_HEX_WINNT4: u32 = 0x0404;
pub const EDITION_HEX_WIN98: u32 = 0x0410;
pub const EDITION_HEX_WINME: u32 = 0x0490;
pub const EDITION_HEX_WIN2000: u32 = 0x0500;
pub const EDITION_HEX_WINXP: u32 = 0x0501;
pub const EDITION_HEX_WINVISTA: u32 = 0x0600;
pub const EDITION_HEX_WIN7: u32 = 0x0601;
pub const EDITION_HEX_WIN8: u32 = 0x0602;
pub const EDITION_HEX_WIN81: u32 = 0x0603;
pub const EDITION_HEX_WIN10: u32 = 0x0a00;
pub const EDITION_HEX_WIN11: u32 = 0x0b00;

/// Win32 `RegisterHotKey` modifier bit flags.
pub const MOD_ALT: u32 = 0x0001;
pub const MOD_CONTROL: u32 = 0x0002;
pub const MOD_SHIFT: u32 = 0x0004;
pub const MOD_WIN: u32 = 0x0008;

/// Win32 Virtual-Key codes used by global shell shortcuts.
pub const VK_TAB: u16 = 0x09;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_SNAPSHOT: u16 = 0x2C;
pub const VK_KEY_D: u16 = 0x44;
pub const VK_KEY_E: u16 = 0x45;
pub const VK_KEY_F: u16 = 0x46;
pub const VK_KEY_I: u16 = 0x49;
pub const VK_KEY_L: u16 = 0x4C;
pub const VK_KEY_Q: u16 = 0x51;
pub const VK_KEY_R: u16 = 0x52;
pub const VK_KEY_S: u16 = 0x53;
pub const VK_KEY_X: u16 = 0x58;
pub const VK_LWIN: u16 = 0x5B;
pub const VK_RWIN: u16 = 0x5C;
pub const VK_F1: u16 = 0x70;
pub const VK_F4: u16 = 0x73;

/// Supported Windows desktop editions for global shortcut availability checks.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// All supported Windows editions in canonical ID order.
    pub const ALL: [WindowsEdition; 12] = [
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Parses either a sequential `recomp` edition ID, shorthand decimal alias,
    /// or hex version code into a [`WindowsEdition`].
    pub const fn from_edition_id(edition_id: u32) -> Option<Self> {
        match edition_id {
            EDITION_ID_WIN31 | 31 | EDITION_HEX_WIN31 => Some(Self::Win31),
            EDITION_ID_WIN95 | 95 | EDITION_HEX_WIN95 => Some(Self::Win95),
            EDITION_ID_WIN98 | 98 | EDITION_HEX_WIN98 => Some(Self::Win98),
            EDITION_ID_WINME | EDITION_HEX_WINME => Some(Self::WinMe),
            EDITION_ID_WINNT4 | 40 | EDITION_HEX_WINNT4 => Some(Self::WinNt4),
            EDITION_ID_WIN2000 | 2000 | EDITION_HEX_WIN2000 => Some(Self::Win2000),
            EDITION_ID_WINXP | EDITION_HEX_WINXP => Some(Self::WinXp),
            EDITION_ID_WINVISTA | EDITION_HEX_WINVISTA => Some(Self::WinVista),
            EDITION_ID_WIN7 | EDITION_HEX_WIN7 => Some(Self::Win7),
            EDITION_ID_WIN81 | 81 | EDITION_HEX_WIN8 | EDITION_HEX_WIN81 => Some(Self::Win81),
            EDITION_ID_WIN10 | EDITION_HEX_WIN10 => Some(Self::Win10),
            EDITION_ID_WIN11 | EDITION_HEX_WIN11 => Some(Self::Win11),
            _ => None,
        }
    }

    /// Returns the canonical sequential edition ID (`0..=11`).
    pub const fn canonical_id(self) -> u32 {
        match self {
            Self::Win31 => EDITION_ID_WIN31,
            Self::Win95 => EDITION_ID_WIN95,
            Self::Win98 => EDITION_ID_WIN98,
            Self::WinMe => EDITION_ID_WINME,
            Self::WinNt4 => EDITION_ID_WINNT4,
            Self::Win2000 => EDITION_ID_WIN2000,
            Self::WinXp => EDITION_ID_WINXP,
            Self::WinVista => EDITION_ID_WINVISTA,
            Self::Win7 => EDITION_ID_WIN7,
            Self::Win81 => EDITION_ID_WIN81,
            Self::Win10 => EDITION_ID_WIN10,
            Self::Win11 => EDITION_ID_WIN11,
        }
    }

    /// Human-readable edition label.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// Start menu and Windows-key shell shortcuts (Win+R, Win+E, Win+F1, Win, Ctrl+Esc).
    pub const fn has_win95_shell_hotkeys(self) -> bool {
        !matches!(self, Self::Win31)
    }

    /// Toggle Show Desktop (`Win+D`), introduced in Windows 98 / IE4 Desktop Update.
    pub const fn has_show_desktop_win_d(self) -> bool {
        !matches!(self, Self::Win31 | Self::Win95 | Self::WinNt4)
    }

    /// Direct Task Manager shortcut (`Ctrl+Shift+Esc`), introduced in Windows NT 4.0.
    pub const fn has_nt_task_manager_hotkey(self) -> bool {
        matches!(
            self,
            Self::WinNt4
                | Self::Win2000
                | Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win81
                | Self::Win10
                | Self::Win11
        )
    }

    /// Lock Workstation (`Win+L`), introduced in Windows XP.
    pub const fn has_win_l_lock(self) -> bool {
        matches!(
            self,
            Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win81
                | Self::Win10
                | Self::Win11
        )
    }

    /// Flip 3D / App Switcher / Task View (`Win+Tab`), introduced in Windows Vista.
    pub const fn has_win_tab_task_view(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Aero Snap (`Win+Left/Right/Up/Down`), introduced in Windows 7.
    pub const fn has_aero_snap(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    /// Modern Windows 8.1+ shell shortcuts (`Win+X`, `Win+I`, `Win+S`, `Win+Q`, `Win+PrtSc`).
    pub const fn has_win81_modern_hotkeys(self) -> bool {
        matches!(self, Self::Win81 | Self::Win10 | Self::Win11)
    }

    /// Classic Find/Search shortcut (`Win+F`), used from Windows 95 through Windows 8.1.
    /// Windows 10 and 11 reassigned `Win+F` to Feedback Hub and use `Win+S` / `Win+Q` for Search.
    pub const fn has_classic_win_f_search(self) -> bool {
        matches!(
            self,
            Self::Win95
                | Self::Win98
                | Self::WinMe
                | Self::WinNt4
                | Self::Win2000
                | Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win81
        )
    }

    /// Screen snipping overlay (`Win+Shift+S`), introduced in Windows 10.
    pub const fn has_win10_snip_hotkey(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }
}

impl fmt::Display for WindowsEdition {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.display_name())
    }
}

/// Active keyboard modifier state at the moment a key-down event is evaluated.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct ModifierState {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
}

impl ModifierState {
    pub const NONE: Self = Self::new(false, false, false, false);
    pub const CTRL: Self = Self::new(true, false, false, false);
    pub const ALT: Self = Self::new(false, true, false, false);
    pub const SHIFT: Self = Self::new(false, false, true, false);
    pub const WIN: Self = Self::new(false, false, false, true);
    pub const CTRL_SHIFT: Self = Self::new(true, false, true, false);
    pub const ALT_SHIFT: Self = Self::new(false, true, true, false);
    pub const WIN_SHIFT: Self = Self::new(false, false, true, true);

    /// Constructs a [`ModifierState`] from explicit boolean flags.
    pub const fn new(ctrl: bool, alt: bool, shift: bool, win: bool) -> Self {
        Self {
            ctrl,
            alt,
            shift,
            win,
        }
    }

    /// Converts Win32 `RegisterHotKey` modifier bit flags (`MOD_*`) into a [`ModifierState`].
    pub const fn from_win32_mod_bits(bits: u32) -> Self {
        Self {
            ctrl: (bits & MOD_CONTROL) != 0,
            alt: (bits & MOD_ALT) != 0,
            shift: (bits & MOD_SHIFT) != 0,
            win: (bits & MOD_WIN) != 0,
        }
    }

    /// Converts this [`ModifierState`] back into Win32 `MOD_*` bit flags.
    pub const fn to_win32_mod_bits(self) -> u32 {
        let mut bits = 0u32;
        if self.alt {
            bits |= MOD_ALT;
        }
        if self.ctrl {
            bits |= MOD_CONTROL;
        }
        if self.shift {
            bits |= MOD_SHIFT;
        }
        if self.win {
            bits |= MOD_WIN;
        }
        bits
    }

    /// Returns true when no modifier keys are held.
    pub const fn is_empty(self) -> bool {
        !self.ctrl && !self.alt && !self.shift && !self.win
    }
}

/// Shell-level global Windows keyboard shortcut actions.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum GlobalHotkeyAction {
    OpenStart,
    AltTabNext,
    AltTabPrev,
    WinTabTaskView,
    OpenRunDialog,
    OpenExplorer,
    ToggleShowDesktop,
    LockWorkstation,
    OpenSettings,
    OpenSearch,
    OpenQuickLinkMenuWinX,
    OpenTaskManager,
    AeroSnapLeft,
    AeroSnapRight,
    AeroSnapUp,
    AeroSnapDown,
    CloseActiveWindow,
    CaptureScreenshot,
    OpenHelpF1,
}

impl GlobalHotkeyAction {
    /// All 19 global hotkey actions.
    pub const ALL: [GlobalHotkeyAction; 19] = [
        Self::OpenStart,
        Self::AltTabNext,
        Self::AltTabPrev,
        Self::WinTabTaskView,
        Self::OpenRunDialog,
        Self::OpenExplorer,
        Self::ToggleShowDesktop,
        Self::LockWorkstation,
        Self::OpenSettings,
        Self::OpenSearch,
        Self::OpenQuickLinkMenuWinX,
        Self::OpenTaskManager,
        Self::AeroSnapLeft,
        Self::AeroSnapRight,
        Self::AeroSnapUp,
        Self::AeroSnapDown,
        Self::CloseActiveWindow,
        Self::CaptureScreenshot,
        Self::OpenHelpF1,
    ];

    /// Human-readable description of the action.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::OpenStart => "Open Start Menu",
            Self::AltTabNext => "Switch Window (Next)",
            Self::AltTabPrev => "Switch Window (Previous)",
            Self::WinTabTaskView => "Open Task View / Flip 3D",
            Self::OpenRunDialog => "Open Run Dialog",
            Self::OpenExplorer => "Open File Explorer",
            Self::ToggleShowDesktop => "Toggle Show Desktop",
            Self::LockWorkstation => "Lock Workstation",
            Self::OpenSettings => "Open Settings",
            Self::OpenSearch => "Open Search",
            Self::OpenQuickLinkMenuWinX => "Open Quick Link Menu (Win+X)",
            Self::OpenTaskManager => "Open Task Manager",
            Self::AeroSnapLeft => "Aero Snap Left",
            Self::AeroSnapRight => "Aero Snap Right",
            Self::AeroSnapUp => "Aero Snap Maximize",
            Self::AeroSnapDown => "Aero Snap Restore / Minimize",
            Self::CloseActiveWindow => "Close Active Window",
            Self::CaptureScreenshot => "Capture Screenshot",
            Self::OpenHelpF1 => "Open Help",
        }
    }
}

impl fmt::Display for GlobalHotkeyAction {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.display_name())
    }
}

/// Descriptive record of a concrete key combination bound to a [`GlobalHotkeyAction`].
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct HotkeyBinding {
    pub action: GlobalHotkeyAction,
    pub mods: ModifierState,
    pub vk: u16,
    pub label: &'static str,
}

/// Resolves a global Windows keyboard shortcut for the given edition, modifier
/// state, and Win32 virtual-key code (`vk`).
///
/// Returns `None` when the key combination is not a global shell shortcut,
/// when the `edition_id` is unrecognized, or when the shortcut did not exist
/// in that Windows era.
pub const fn resolve_global_hotkey(
    edition_id: u32,
    mods: ModifierState,
    vk: u16,
) -> Option<GlobalHotkeyAction> {
    let edition = match WindowsEdition::from_edition_id(edition_id) {
        Some(ed) => ed,
        None => return None,
    };

    // Standalone Windows key (accepts mods.win either false or true so callers
    // that update modifier state before resolving still trigger OpenStart).
    if !mods.ctrl && !mods.alt && !mods.shift && (vk == VK_LWIN || vk == VK_RWIN) {
        if edition.has_win95_shell_hotkeys() {
            return Some(GlobalHotkeyAction::OpenStart);
        }
        return None;
    }

    match (mods.ctrl, mods.alt, mods.shift, mods.win, vk) {
        // Universal shortcuts (Windows 3.1 through Windows 11).
        (false, true, false, false, VK_TAB) => Some(GlobalHotkeyAction::AltTabNext),
        (false, true, true, false, VK_TAB) => Some(GlobalHotkeyAction::AltTabPrev),
        (false, true, false, false, VK_F4) => Some(GlobalHotkeyAction::CloseActiveWindow),
        (false, false, false, false, VK_SNAPSHOT) => Some(GlobalHotkeyAction::CaptureScreenshot),
        (false, true, false, false, VK_SNAPSHOT) => Some(GlobalHotkeyAction::CaptureScreenshot),
        (false, false, false, false, VK_F1) => Some(GlobalHotkeyAction::OpenHelpF1),

        // Windows 95+ Start and Win-key shell shortcuts.
        (true, false, false, false, VK_ESCAPE) if edition.has_win95_shell_hotkeys() => {
            Some(GlobalHotkeyAction::OpenStart)
        }
        (false, false, false, true, VK_KEY_R) if edition.has_win95_shell_hotkeys() => {
            Some(GlobalHotkeyAction::OpenRunDialog)
        }
        (false, false, false, true, VK_KEY_E) if edition.has_win95_shell_hotkeys() => {
            Some(GlobalHotkeyAction::OpenExplorer)
        }
        (false, false, false, true, VK_F1) if edition.has_win95_shell_hotkeys() => {
            Some(GlobalHotkeyAction::OpenHelpF1)
        }
        (false, false, false, true, VK_KEY_F) if edition.has_classic_win_f_search() => {
            Some(GlobalHotkeyAction::OpenSearch)
        }

        // Windows 98 / Me / 2000+ Toggle Show Desktop.
        (false, false, false, true, VK_KEY_D) if edition.has_show_desktop_win_d() => {
            Some(GlobalHotkeyAction::ToggleShowDesktop)
        }

        // Windows NT 4.0+ Task Manager shortcut.
        (true, false, true, false, VK_ESCAPE) if edition.has_nt_task_manager_hotkey() => {
            Some(GlobalHotkeyAction::OpenTaskManager)
        }

        // Windows XP+ Lock Workstation.
        (false, false, false, true, VK_KEY_L) if edition.has_win_l_lock() => {
            Some(GlobalHotkeyAction::LockWorkstation)
        }

        // Windows Vista+ Flip 3D / App Switcher / Task View.
        (false, false, false, true, VK_TAB) if edition.has_win_tab_task_view() => {
            Some(GlobalHotkeyAction::WinTabTaskView)
        }

        // Windows 7+ Aero Snap.
        (false, false, false, true, VK_LEFT) if edition.has_aero_snap() => {
            Some(GlobalHotkeyAction::AeroSnapLeft)
        }
        (false, false, false, true, VK_RIGHT) if edition.has_aero_snap() => {
            Some(GlobalHotkeyAction::AeroSnapRight)
        }
        (false, false, false, true, VK_UP) if edition.has_aero_snap() => {
            Some(GlobalHotkeyAction::AeroSnapUp)
        }
        (false, false, false, true, VK_DOWN) if edition.has_aero_snap() => {
            Some(GlobalHotkeyAction::AeroSnapDown)
        }

        // Windows 8.1+ modern shell shortcuts.
        (false, false, false, true, VK_KEY_I) if edition.has_win81_modern_hotkeys() => {
            Some(GlobalHotkeyAction::OpenSettings)
        }
        (false, false, false, true, VK_KEY_X) if edition.has_win81_modern_hotkeys() => {
            Some(GlobalHotkeyAction::OpenQuickLinkMenuWinX)
        }
        (false, false, false, true, VK_KEY_S) if edition.has_win81_modern_hotkeys() => {
            Some(GlobalHotkeyAction::OpenSearch)
        }
        (false, false, false, true, VK_KEY_Q) if edition.has_win81_modern_hotkeys() => {
            Some(GlobalHotkeyAction::OpenSearch)
        }
        (false, false, false, true, VK_SNAPSHOT) if edition.has_win81_modern_hotkeys() => {
            Some(GlobalHotkeyAction::CaptureScreenshot)
        }

        // Windows 10+ Snipping overlay.
        (false, false, true, true, VK_KEY_S) if edition.has_win10_snip_hotkey() => {
            Some(GlobalHotkeyAction::CaptureScreenshot)
        }

        _ => None,
    }
}

/// Complete catalog of candidate global hotkey bindings evaluated against an edition.
const ALL_CANDIDATE_BINDINGS: &[HotkeyBinding] = &[
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenStart,
        mods: ModifierState::NONE,
        vk: VK_LWIN,
        label: "Win",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenStart,
        mods: ModifierState::CTRL,
        vk: VK_ESCAPE,
        label: "Ctrl+Esc",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::AltTabNext,
        mods: ModifierState::ALT,
        vk: VK_TAB,
        label: "Alt+Tab",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::AltTabPrev,
        mods: ModifierState::ALT_SHIFT,
        vk: VK_TAB,
        label: "Alt+Shift+Tab",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::WinTabTaskView,
        mods: ModifierState::WIN,
        vk: VK_TAB,
        label: "Win+Tab",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenRunDialog,
        mods: ModifierState::WIN,
        vk: VK_KEY_R,
        label: "Win+R",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenExplorer,
        mods: ModifierState::WIN,
        vk: VK_KEY_E,
        label: "Win+E",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::ToggleShowDesktop,
        mods: ModifierState::WIN,
        vk: VK_KEY_D,
        label: "Win+D",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::LockWorkstation,
        mods: ModifierState::WIN,
        vk: VK_KEY_L,
        label: "Win+L",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenSettings,
        mods: ModifierState::WIN,
        vk: VK_KEY_I,
        label: "Win+I",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenSearch,
        mods: ModifierState::WIN,
        vk: VK_KEY_F,
        label: "Win+F",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenSearch,
        mods: ModifierState::WIN,
        vk: VK_KEY_S,
        label: "Win+S",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenSearch,
        mods: ModifierState::WIN,
        vk: VK_KEY_Q,
        label: "Win+Q",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenQuickLinkMenuWinX,
        mods: ModifierState::WIN,
        vk: VK_KEY_X,
        label: "Win+X",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenTaskManager,
        mods: ModifierState::CTRL_SHIFT,
        vk: VK_ESCAPE,
        label: "Ctrl+Shift+Esc",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::AeroSnapLeft,
        mods: ModifierState::WIN,
        vk: VK_LEFT,
        label: "Win+Left",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::AeroSnapRight,
        mods: ModifierState::WIN,
        vk: VK_RIGHT,
        label: "Win+Right",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::AeroSnapUp,
        mods: ModifierState::WIN,
        vk: VK_UP,
        label: "Win+Up",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::AeroSnapDown,
        mods: ModifierState::WIN,
        vk: VK_DOWN,
        label: "Win+Down",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::CloseActiveWindow,
        mods: ModifierState::ALT,
        vk: VK_F4,
        label: "Alt+F4",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::CaptureScreenshot,
        mods: ModifierState::NONE,
        vk: VK_SNAPSHOT,
        label: "PrintScreen",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::CaptureScreenshot,
        mods: ModifierState::ALT,
        vk: VK_SNAPSHOT,
        label: "Alt+PrintScreen",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::CaptureScreenshot,
        mods: ModifierState::WIN,
        vk: VK_SNAPSHOT,
        label: "Win+PrintScreen",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::CaptureScreenshot,
        mods: ModifierState::WIN_SHIFT,
        vk: VK_KEY_S,
        label: "Win+Shift+S",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenHelpF1,
        mods: ModifierState::NONE,
        vk: VK_F1,
        label: "F1",
    },
    HotkeyBinding {
        action: GlobalHotkeyAction::OpenHelpF1,
        mods: ModifierState::WIN,
        vk: VK_F1,
        label: "Win+F1",
    },
];

/// Returns all global hotkey bindings active on the given Windows edition.
pub fn list_bindings_for_edition(edition_id: u32) -> Vec<HotkeyBinding> {
    ALL_CANDIDATE_BINDINGS
        .iter()
        .copied()
        .filter(|b| resolve_global_hotkey(edition_id, b.mods, b.vk) == Some(b.action))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn universal_shortcuts_work_on_every_edition() {
        for edition in WindowsEdition::ALL {
            let id = edition.canonical_id();
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::ALT, VK_TAB),
                Some(GlobalHotkeyAction::AltTabNext),
                "{edition} must support Alt+Tab"
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::ALT_SHIFT, VK_TAB),
                Some(GlobalHotkeyAction::AltTabPrev),
                "{edition} must support Alt+Shift+Tab"
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::ALT, VK_F4),
                Some(GlobalHotkeyAction::CloseActiveWindow),
                "{edition} must support Alt+F4"
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::NONE, VK_SNAPSHOT),
                Some(GlobalHotkeyAction::CaptureScreenshot),
                "{edition} must support PrintScreen"
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::ALT, VK_SNAPSHOT),
                Some(GlobalHotkeyAction::CaptureScreenshot),
                "{edition} must support Alt+PrintScreen"
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::NONE, VK_F1),
                Some(GlobalHotkeyAction::OpenHelpF1),
                "{edition} must support F1"
            );
        }
    }

    #[test]
    fn win31_rejects_win95_and_later_hotkeys() {
        let id = EDITION_ID_WIN31;
        assert_eq!(resolve_global_hotkey(id, ModifierState::NONE, VK_LWIN), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_RWIN), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::CTRL, VK_ESCAPE), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_R), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_E), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_D), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_L), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_F1), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::CTRL_SHIFT, VK_ESCAPE), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_LEFT), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_X), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_I), None);
    }

    #[test]
    fn win95_start_and_explorer_shortcuts_work_and_later_ones_are_gated() {
        let id = EDITION_ID_WIN95;
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::NONE, VK_LWIN),
            Some(GlobalHotkeyAction::OpenStart)
        );
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::WIN, VK_RWIN),
            Some(GlobalHotkeyAction::OpenStart)
        );
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::CTRL, VK_ESCAPE),
            Some(GlobalHotkeyAction::OpenStart)
        );
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_R),
            Some(GlobalHotkeyAction::OpenRunDialog)
        );
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_E),
            Some(GlobalHotkeyAction::OpenExplorer)
        );
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_F),
            Some(GlobalHotkeyAction::OpenSearch)
        );
        assert_eq!(
            resolve_global_hotkey(id, ModifierState::WIN, VK_F1),
            Some(GlobalHotkeyAction::OpenHelpF1)
        );

        // Not present in stock Windows 95.
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_D), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::CTRL_SHIFT, VK_ESCAPE), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_L), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_TAB), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_LEFT), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_X), None);
        assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_I), None);
    }

    #[test]
    fn ctrl_shift_esc_task_manager_is_nt4_and_later_only() {
        let non_nt = [
            EDITION_ID_WIN31,
            EDITION_ID_WIN95,
            EDITION_ID_WIN98,
            EDITION_ID_WINME,
        ];
        for id in non_nt {
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::CTRL_SHIFT, VK_ESCAPE),
                None,
                "edition {id} must not expose NT Ctrl+Shift+Esc"
            );
        }

        let nt_and_later = [
            EDITION_ID_WINNT4,
            EDITION_ID_WIN2000,
            EDITION_ID_WINXP,
            EDITION_ID_WINVISTA,
            EDITION_ID_WIN7,
            EDITION_ID_WIN81,
            EDITION_ID_WIN10,
            EDITION_ID_WIN11,
        ];
        for id in nt_and_later {
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::CTRL_SHIFT, VK_ESCAPE),
                Some(GlobalHotkeyAction::OpenTaskManager),
                "edition {id} must support Ctrl+Shift+Esc"
            );
        }
    }

    #[test]
    fn win_d_show_desktop_and_win_l_lock_respect_era() {
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN98, ModifierState::WIN, VK_KEY_D),
            Some(GlobalHotkeyAction::ToggleShowDesktop)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WINNT4, ModifierState::WIN, VK_KEY_D),
            None
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN2000, ModifierState::WIN, VK_KEY_D),
            Some(GlobalHotkeyAction::ToggleShowDesktop)
        );

        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN2000, ModifierState::WIN, VK_KEY_L),
            None
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WINXP, ModifierState::WIN, VK_KEY_L),
            Some(GlobalHotkeyAction::LockWorkstation)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN11, ModifierState::WIN, VK_KEY_L),
            Some(GlobalHotkeyAction::LockWorkstation)
        );
    }

    #[test]
    fn win_tab_task_view_is_vista_and_later() {
        for id in [
            EDITION_ID_WIN31,
            EDITION_ID_WIN95,
            EDITION_ID_WIN98,
            EDITION_ID_WINME,
            EDITION_ID_WINNT4,
            EDITION_ID_WIN2000,
            EDITION_ID_WINXP,
        ] {
            assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_TAB), None);
        }

        for id in [
            EDITION_ID_WINVISTA,
            EDITION_ID_WIN7,
            EDITION_ID_WIN81,
            EDITION_ID_WIN10,
            EDITION_ID_WIN11,
        ] {
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::WIN, VK_TAB),
                Some(GlobalHotkeyAction::WinTabTaskView)
            );
        }
    }

    #[test]
    fn aero_snap_win_arrows_are_win7_and_later() {
        let snap_keys = [
            (VK_LEFT, GlobalHotkeyAction::AeroSnapLeft),
            (VK_RIGHT, GlobalHotkeyAction::AeroSnapRight),
            (VK_UP, GlobalHotkeyAction::AeroSnapUp),
            (VK_DOWN, GlobalHotkeyAction::AeroSnapDown),
        ];

        for id in [
            EDITION_ID_WIN31,
            EDITION_ID_WIN95,
            EDITION_ID_WIN98,
            EDITION_ID_WINME,
            EDITION_ID_WINNT4,
            EDITION_ID_WIN2000,
            EDITION_ID_WINXP,
            EDITION_ID_WINVISTA,
        ] {
            for (vk, _) in snap_keys {
                assert_eq!(
                    resolve_global_hotkey(id, ModifierState::WIN, vk),
                    None,
                    "edition {id} must not support Aero Snap for vk=0x{vk:02X}"
                );
            }
        }

        for id in [
            EDITION_ID_WIN7,
            EDITION_ID_WIN81,
            EDITION_ID_WIN10,
            EDITION_ID_WIN11,
        ] {
            for (vk, expected) in snap_keys {
                assert_eq!(
                    resolve_global_hotkey(id, ModifierState::WIN, vk),
                    Some(expected),
                    "edition {id} must support Aero Snap {expected}"
                );
            }
        }
    }

    #[test]
    fn win81_modern_hotkeys_and_win10_snip_respect_era() {
        // Win 7 rejects Win+X, Win+I, Win+S, Win+Q, Win+PrtSc, Win+Shift+S.
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN7, ModifierState::WIN, VK_KEY_X), None);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN7, ModifierState::WIN, VK_KEY_I), None);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN7, ModifierState::WIN, VK_KEY_S), None);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN7, ModifierState::WIN, VK_KEY_Q), None);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN7, ModifierState::WIN, VK_SNAPSHOT), None);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN7, ModifierState::WIN_SHIFT, VK_KEY_S), None);

        // Win 8.1 enables Win+X, Win+I, Win+S, Win+Q, Win+PrtSc, keeps Win+F search, rejects Win+Shift+S.
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN, VK_KEY_X),
            Some(GlobalHotkeyAction::OpenQuickLinkMenuWinX)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN, VK_KEY_I),
            Some(GlobalHotkeyAction::OpenSettings)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN, VK_KEY_S),
            Some(GlobalHotkeyAction::OpenSearch)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN, VK_KEY_Q),
            Some(GlobalHotkeyAction::OpenSearch)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN, VK_KEY_F),
            Some(GlobalHotkeyAction::OpenSearch)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN, VK_SNAPSHOT),
            Some(GlobalHotkeyAction::CaptureScreenshot)
        );
        assert_eq!(
            resolve_global_hotkey(EDITION_ID_WIN81, ModifierState::WIN_SHIFT, VK_KEY_S),
            None
        );

        // Win 10 and Win 11 enable Win+Shift+S snip and drop classic Win+F search.
        for id in [EDITION_ID_WIN10, EDITION_ID_WIN11] {
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_X),
                Some(GlobalHotkeyAction::OpenQuickLinkMenuWinX)
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_I),
                Some(GlobalHotkeyAction::OpenSettings)
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_S),
                Some(GlobalHotkeyAction::OpenSearch)
            );
            assert_eq!(
                resolve_global_hotkey(id, ModifierState::WIN_SHIFT, VK_KEY_S),
                Some(GlobalHotkeyAction::CaptureScreenshot)
            );
            assert_eq!(resolve_global_hotkey(id, ModifierState::WIN, VK_KEY_F), None);
        }
    }

    #[test]
    fn hex_and_alias_edition_ids_match_canonical_ids() {
        let pairs = [
            (EDITION_ID_WIN31, EDITION_HEX_WIN31),
            (EDITION_ID_WIN31, 31),
            (EDITION_ID_WIN95, EDITION_HEX_WIN95),
            (EDITION_ID_WIN95, 95),
            (EDITION_ID_WIN98, EDITION_HEX_WIN98),
            (EDITION_ID_WIN98, 98),
            (EDITION_ID_WINME, EDITION_HEX_WINME),
            (EDITION_ID_WINNT4, EDITION_HEX_WINNT4),
            (EDITION_ID_WINNT4, 40),
            (EDITION_ID_WIN2000, EDITION_HEX_WIN2000),
            (EDITION_ID_WIN2000, 2000),
            (EDITION_ID_WINXP, EDITION_HEX_WINXP),
            (EDITION_ID_WINVISTA, EDITION_HEX_WINVISTA),
            (EDITION_ID_WIN7, EDITION_HEX_WIN7),
            (EDITION_ID_WIN81, EDITION_HEX_WIN8),
            (EDITION_ID_WIN81, EDITION_HEX_WIN81),
            (EDITION_ID_WIN81, 81),
            (EDITION_ID_WIN10, EDITION_HEX_WIN10),
            (EDITION_ID_WIN11, EDITION_HEX_WIN11),
        ];

        for (canonical, alias) in pairs {
            assert_eq!(
                WindowsEdition::from_edition_id(canonical),
                WindowsEdition::from_edition_id(alias),
                "alias 0x{alias:04x} must match canonical {canonical}"
            );
            assert_eq!(
                list_bindings_for_edition(canonical),
                list_bindings_for_edition(alias),
                "bindings must match between canonical {canonical} and alias 0x{alias:04x}"
            );
        }

        assert_eq!(WindowsEdition::from_edition_id(0xFFFF), None);
        assert_eq!(resolve_global_hotkey(0xFFFF, ModifierState::ALT, VK_TAB), None);
    }

    #[test]
    fn modifier_state_bitflags_round_trip() {
        assert!(ModifierState::NONE.is_empty());
        assert!(!ModifierState::WIN.is_empty());

        for bits in 0..=0x0Fu32 {
            let state = ModifierState::from_win32_mod_bits(bits);
            assert_eq!(state.to_win32_mod_bits(), bits);
        }
    }

    #[test]
    fn extra_modifiers_do_not_accidentally_match() {
        // Ctrl+Alt+Tab should not match plain Alt+Tab.
        let ctrl_alt = ModifierState::new(true, true, false, false);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN11, ctrl_alt, VK_TAB), None);

        // Ctrl+Win+R should not match Win+R.
        let ctrl_win = ModifierState::new(true, false, false, true);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN11, ctrl_win, VK_KEY_R), None);

        // Alt+Win+Left should not match Aero Snap Left.
        let alt_win = ModifierState::new(false, true, false, true);
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN11, alt_win, VK_LEFT), None);

        // Ctrl+Win+LWIN should not trigger OpenStart.
        assert_eq!(resolve_global_hotkey(EDITION_ID_WIN11, ctrl_win, VK_LWIN), None);
    }

    #[test]
    fn win11_covers_every_global_hotkey_action_variant() {
        let bindings = list_bindings_for_edition(EDITION_ID_WIN11);
        assert!(!bindings.is_empty());

        for action in GlobalHotkeyAction::ALL {
            assert!(
                bindings.iter().any(|b| b.action == action),
                "Windows 11 bindings must cover {action} ({action:?})"
            );
            assert!(!action.display_name().is_empty());
        }
    }
}
