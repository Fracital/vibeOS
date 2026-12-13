#![forbid(unsafe_code)]

//! Wave 248: 1:1 NT 5.1 and Windows 7/10/11 System Tray (`Shell_NotifyIconW`),
//! Volume Mixer (`sndvol32` / `SndVolSSO.dll`), Network Flyout (`pnidui.dll`),
//! Clock/Calendar Popup, and Action Center / Quick Settings.
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `shell/explorer/traynot.cpp` (`CTrayNotify`, `NIM_*`, `NIF_*`, `NIS_*`,
//!   balloon queue, `MIN_INFO_TIME`, `_GetBalloonWaitInterval`, `_InfoTipMouseClick`,
//!   `MIN_DEMOTED_ITEMS_THRESHOLD`, chevron auto-hide)
//! - `public/sdk/inc/shellapi.h` (`NOTIFYICONDATAW`, `NIM_*`, `NIF_*`, `NIS_*`,
//!   `NIIF_*`, `NIN_*`, `NOTIFYICON_VERSION`)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// Windows taskbar and notification area visual/behavioral era.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayEra {
    /// Windows 98 / 2000 / XP Classic taskbar.
    Classic,
    /// Windows XP Luna / Royale (`traynot.cpp` auto-hide `<` chevron, `sndvol32.exe`).
    XpLuna,
    /// Windows 7 Aero Glass (`^` overflow drawer, `SndVolSSO.dll` glass slider + Mixer, analog clock).
    Win7Aero,
    /// Windows 10 Fluent (`^` overflow drawer, horizontal volume + device selector, Action Center).
    Win10Fluent,
    /// Windows 11 Mica (`^` overflow drawer, unified Quick Settings + notification center).
    Win11Mica,
}

/// Exact Win32 `shellapi.h` and `traynot.cpp` constants for `Shell_NotifyIconW`.
pub mod shell_notify_const {
    pub const WM_USER: u32 = 0x0400;

    // Mouse messages delivered to tray icon callback windows.
    pub const WM_CONTEXTMENU: u32 = 0x007B;
    pub const WM_MOUSEMOVE: u32 = 0x0200;
    pub const WM_LBUTTONDOWN: u32 = 0x0201;
    pub const WM_LBUTTONUP: u32 = 0x0202;
    pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
    pub const WM_RBUTTONDOWN: u32 = 0x0204;
    pub const WM_RBUTTONUP: u32 = 0x0205;

    // Shell_NotifyIconW dwMessage values (shellapi.h lines 633-638).
    pub const NIM_ADD: u32 = 0x0000_0000;
    pub const NIM_MODIFY: u32 = 0x0000_0001;
    pub const NIM_DELETE: u32 = 0x0000_0002;
    pub const NIM_SETFOCUS: u32 = 0x0000_0003;
    pub const NIM_SETVERSION: u32 = 0x0000_0004;

    // Notify icon behavior versions (shellapi.h line 639 + Vista/7+ v4).
    pub const NOTIFYICON_VERSION_LEGACY: u32 = 0;
    pub const NOTIFYICON_VERSION: u32 = 3;
    pub const NOTIFYICON_VERSION_4: u32 = 4;

    // NOTIFYICONDATAW uFlags bits (shellapi.h lines 642-650 + Vista+ flags).
    pub const NIF_MESSAGE: u32 = 0x0000_0001;
    pub const NIF_ICON: u32 = 0x0000_0002;
    pub const NIF_TIP: u32 = 0x0000_0004;
    pub const NIF_STATE: u32 = 0x0000_0008;
    pub const NIF_INFO: u32 = 0x0000_0010;
    pub const NIF_GUID: u32 = 0x0000_0020;
    pub const NIF_REALTIME: u32 = 0x0000_0040;
    pub const NIF_SHOWTIP: u32 = 0x0000_0080;

    // NOTIFYICONDATAW dwState / dwStateMask bits (shellapi.h lines 654-655, traynot.cpp line 809).
    pub const NIS_HIDDEN: u32 = 0x0000_0001;
    pub const NIS_SHAREDICON: u32 = 0x0000_0002;
    pub const NIS_VALIDMASK: u32 = NIS_HIDDEN | NIS_SHAREDICON;

    // Balloon notification icon flags (shellapi.h lines 660-668).
    pub const NIIF_NONE: u32 = 0x0000_0000;
    pub const NIIF_INFO: u32 = 0x0000_0001;
    pub const NIIF_WARNING: u32 = 0x0000_0002;
    pub const NIIF_ERROR: u32 = 0x0000_0003;
    pub const NIIF_USER: u32 = 0x0000_0004;
    pub const NIIF_ICON_MASK: u32 = 0x0000_000F;
    pub const NIIF_NOSOUND: u32 = 0x0000_0010;
    pub const NIIF_LARGE_ICON: u32 = 0x0000_0020;
    pub const NIIF_RESPECT_QUIET_TIME: u32 = 0x0000_0080;

    // Notify icon notification codes (shellapi.h lines 620-629 + Vista+ v4).
    pub const NIN_SELECT: u32 = WM_USER;
    pub const NINF_KEY: u32 = 0x0001;
    pub const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;
    pub const NIN_BALLOONSHOW: u32 = WM_USER + 2;
    pub const NIN_BALLOONHIDE: u32 = WM_USER + 3;
    pub const NIN_BALLOONTIMEOUT: u32 = WM_USER + 4;
    pub const NIN_BALLOONUSERCLICK: u32 = WM_USER + 5;
    pub const NIN_POPUPOPEN: u32 = WM_USER + 6;
    pub const NIN_POPUPCLOSE: u32 = WM_USER + 7;

    // Balloon timeout clamping (10s to 30s per Windows shell contract; traynot.cpp MIN_INFO_TIME = 10000).
    pub const MIN_BALLOON_TIMEOUT_MS: u32 = 10_000;
    pub const MAX_BALLOON_TIMEOUT_MS: u32 = 30_000;

    // Inter-balloon wait intervals (traynot.cpp lines 49-51, 773-790).
    pub const BALLOON_INTERVAL_MAX_MS: u32 = 10_000;
    pub const BALLOON_INTERVAL_MEDIUM_MS: u32 = 3_000;
    pub const BALLOON_INTERVAL_MIN_MS: u32 = 1_000;

    // Minimum demoted icons before showing XP auto-hide chevron (traynot.cpp line 45).
    pub const MIN_DEMOTED_ITEMS_THRESHOLD: usize = 2;

    // Field length limits from NOTIFYICONDATAW (shellapi.h lines 574-586).
    pub const MAX_TIP_LEN_V1: usize = 64;
    pub const MAX_TIP_LEN_V2: usize = 128;
    pub const MAX_INFO_LEN: usize = 256;
    pub const MAX_INFO_TITLE_LEN: usize = 64;
}

use shell_notify_const::*;

fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

// ============================================================================
// 1. System Tray Notification Area (Shell_NotifyIconW / CTrayNotify)
// ============================================================================

/// Managed representation of Win32 `NOTIFYICONDATAW` (`shellapi.h` lines 566-592).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyIconDataW {
    pub hwnd: u64,
    pub uid: u32,
    pub flags: u32,
    pub callback_message: u32,
    pub hicon: u64,
    pub tip: String,
    pub state: u32,
    pub state_mask: u32,
    pub info: String,
    pub timeout_or_version: u32,
    pub info_title: String,
    pub info_flags: u32,
    pub guid_item: [u8; 16],
}

impl NotifyIconDataW {
    pub fn new(hwnd: u64, uid: u32) -> Self {
        Self {
            hwnd,
            uid,
            flags: 0,
            callback_message: 0,
            hicon: 0,
            tip: String::new(),
            state: 0,
            state_mask: 0,
            info: String::new(),
            timeout_or_version: 0,
            info_title: String::new(),
            info_flags: NIIF_NONE,
            guid_item: [0u8; 16],
        }
    }
}

/// Shell notification protocol version configured via `NIM_SETVERSION`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotifyIconVersion {
    /// Pre-Shell 5.0 legacy behavior (Win95/NT4).
    Legacy = 0,
    /// Windows 2000 / XP (`NOTIFYICON_VERSION = 3`).
    Version3Xp = 3,
    /// Windows Vista / 7 / 10 / 11 (`NOTIFYICON_VERSION_4 = 4`).
    Version4Vista = 4,
}

/// Balloon icon type decoded from `dwInfoFlags & NIIF_ICON_MASK`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BalloonIcon {
    None,
    Info,
    Warning,
    Error,
    User,
}

impl BalloonIcon {
    pub fn from_info_flags(flags: u32) -> Self {
        match flags & NIIF_ICON_MASK {
            NIIF_INFO => Self::Info,
            NIIF_WARNING => Self::Warning,
            NIIF_ERROR => Self::Error,
            NIIF_USER => Self::User,
            _ => Self::None,
        }
    }
}

/// Queued or active balloon notification (`TNINFOITEM` in `traynot.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BalloonNotification {
    pub hwnd: u64,
    pub uid: u32,
    pub title: String,
    pub text: String,
    pub icon: BalloonIcon,
    pub no_sound: bool,
    pub timeout_ms: u32,
    pub elapsed_ms: u32,
}

/// Callback message emitted by `CTrayNotify::_SendNotify` to the icon's owning `hWnd`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayCallbackEvent {
    pub target_hwnd: u64,
    pub message: u32,
    pub wparam: u64,
    pub lparam: u64,
}

/// Overflow chevron presentation style by Windows era.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayChevronStyle {
    /// No chevron (Windows 98 / 2000 Classic).
    None,
    /// Windows XP inline auto-hide chevron (`<` collapsed, `>` expanded).
    AutoHideSlideLeft,
    /// Windows 7 / 10 / 11 popup overflow drawer (`^`).
    OverflowDrawerUp,
}

/// Per-icon visibility preference (matches XP "Customize Notifications" and Win7+ overflow).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayIconVisibility {
    AlwaysShow,
    HideWhenInactive,
    AlwaysHide,
}

/// Single icon registered in `TrayNotificationArea` (`CTrayItem` in `traynot.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayIconEntry {
    pub hwnd: u64,
    pub uid: u32,
    pub callback_message: u32,
    pub hicon: u64,
    pub tip: String,
    pub state: u32,
    pub version: NotifyIconVersion,
    pub guid_item: [u8; 16],
    pub visibility: TrayIconVisibility,
    pub demoted: bool,
    pub shared_icon_source: bool,
}

impl TrayIconEntry {
    pub fn is_hidden(&self) -> bool {
        (self.state & NIS_HIDDEN) != 0
    }

    pub fn is_shared_icon(&self) -> bool {
        (self.state & NIS_SHAREDICON) != 0
    }
}

/// Complete `Shell_NotifyIconW` / `CTrayNotify` notification area state machine.
#[derive(Debug, Clone)]
pub struct TrayNotificationArea {
    era: TrayEra,
    icons: Vec<TrayIconEntry>,
    active_balloon: Option<BalloonNotification>,
    balloon_queue: Vec<BalloonNotification>,
    balloon_wait_ms: u32,
    pending_callbacks: Vec<TrayCallbackEvent>,
    overflow_open: bool,
    auto_hide_inactive: bool,
    focused_icon: Option<(u64, u32)>,
    chevron_focused: bool,
    clock_focused: bool,
}

impl TrayNotificationArea {
    pub fn new(era: TrayEra) -> Self {
        Self {
            era,
            icons: Vec::new(),
            active_balloon: None,
            balloon_queue: Vec::new(),
            balloon_wait_ms: 0,
            pending_callbacks: Vec::new(),
            overflow_open: false,
            auto_hide_inactive: !matches!(era, TrayEra::Classic),
            focused_icon: None,
            chevron_focused: false,
            clock_focused: false,
        }
    }

    pub fn era(&self) -> TrayEra {
        self.era
    }

    pub fn icons(&self) -> &[TrayIconEntry] {
        &self.icons
    }

    pub fn active_balloon(&self) -> Option<&BalloonNotification> {
        self.active_balloon.as_ref()
    }

    pub fn queued_balloon_count(&self) -> usize {
        self.balloon_queue.len()
    }

    pub fn is_overflow_open(&self) -> bool {
        self.overflow_open
    }

    pub fn focused_icon(&self) -> Option<(u64, u32)> {
        self.focused_icon
    }

    pub fn is_chevron_focused(&self) -> bool {
        self.chevron_focused
    }

    pub fn is_clock_focused(&self) -> bool {
        self.clock_focused
    }

    pub fn set_auto_hide_inactive(&mut self, enabled: bool) {
        self.auto_hide_inactive = enabled;
        if !enabled {
            self.overflow_open = false;
        }
    }

    pub fn chevron_style(&self) -> TrayChevronStyle {
        match self.era {
            TrayEra::Classic => TrayChevronStyle::None,
            TrayEra::XpLuna => TrayChevronStyle::AutoHideSlideLeft,
            TrayEra::Win7Aero | TrayEra::Win10Fluent | TrayEra::Win11Mica => {
                TrayChevronStyle::OverflowDrawerUp
            }
        }
    }

    /// Returns whether the overflow/auto-hide chevron should be rendered.
    pub fn has_chevron(&self) -> bool {
        if !self.auto_hide_inactive {
            return false;
        }
        let demoted = self.demoted_count();
        match self.chevron_style() {
            TrayChevronStyle::None => false,
            TrayChevronStyle::AutoHideSlideLeft => demoted >= MIN_DEMOTED_ITEMS_THRESHOLD,
            TrayChevronStyle::OverflowDrawerUp => demoted >= 1,
        }
    }

    /// Era-exact glyph shown on the chevron button.
    pub fn chevron_glyph(&self) -> &'static str {
        if !self.has_chevron() {
            return "";
        }
        match self.chevron_style() {
            TrayChevronStyle::None => "",
            TrayChevronStyle::AutoHideSlideLeft => {
                if self.overflow_open {
                    ">"
                } else {
                    "<"
                }
            }
            TrayChevronStyle::OverflowDrawerUp => "^",
        }
    }

    pub fn toggle_chevron(&mut self) -> bool {
        if !self.has_chevron() {
            self.overflow_open = false;
            return false;
        }
        self.overflow_open = !self.overflow_open;
        self.overflow_open
    }

    pub fn close_overflow(&mut self) {
        self.overflow_open = false;
    }

    fn find_icon_index(&self, hwnd: u64, uid: u32) -> Option<usize> {
        self.icons
            .iter()
            .position(|item| item.hwnd == hwnd && item.uid == uid)
    }

    fn demoted_count(&self) -> usize {
        self.icons
            .iter()
            .filter(|i| !i.is_hidden() && i.demoted)
            .count()
    }

    /// Icons currently displayed directly on the taskbar notification strip.
    pub fn visible_tray_icons(&self) -> Vec<&TrayIconEntry> {
        let chevron_active = self.has_chevron();
        let xp_expanded =
            self.chevron_style() == TrayChevronStyle::AutoHideSlideLeft && self.overflow_open;

        self.icons
            .iter()
            .filter(|item| {
                if item.is_hidden() {
                    return false;
                }
                if !chevron_active || xp_expanded {
                    return true;
                }
                !item.demoted
            })
            .collect()
    }

    /// Icons residing inside the overflow drawer (Win 7/10/11 `^`) or hidden behind XP `<`.
    pub fn overflow_icons(&self) -> Vec<&TrayIconEntry> {
        if !self.has_chevron() {
            return Vec::new();
        }
        self.icons
            .iter()
            .filter(|item| !item.is_hidden() && item.demoted)
            .collect()
    }

    /// Sets an icon's promotion/overflow preference (`INotificationCB::SetPreference`).
    pub fn set_icon_visibility(
        &mut self,
        hwnd: u64,
        uid: u32,
        visibility: TrayIconVisibility,
    ) -> bool {
        let Some(idx) = self.find_icon_index(hwnd, uid) else {
            return false;
        };
        self.icons[idx].visibility = visibility;
        self.icons[idx].demoted = match visibility {
            TrayIconVisibility::AlwaysShow => false,
            TrayIconVisibility::HideWhenInactive | TrayIconVisibility::AlwaysHide => true,
        };
        if !self.has_chevron() {
            self.overflow_open = false;
        }
        true
    }

    /// Implements Win32 `Shell_NotifyIconW(dwMessage, lpData)`.
    pub fn shell_notify_icon_w(&mut self, message: u32, data: &NotifyIconDataW) -> bool {
        if data.hwnd == 0 {
            return false;
        }
        match message {
            NIM_ADD => self.handle_add(data),
            NIM_MODIFY => self.handle_modify(data),
            NIM_DELETE => self.handle_delete(data.hwnd, data.uid),
            NIM_SETFOCUS => self.handle_set_focus(data.hwnd, data.uid),
            NIM_SETVERSION => self.handle_set_version(data),
            _ => false,
        }
    }

    fn handle_add(&mut self, data: &NotifyIconDataW) -> bool {
        if self.find_icon_index(data.hwnd, data.uid).is_some() {
            return false;
        }
        // Validate state mask upfront (traynot.cpp line 813).
        if (data.flags & NIF_STATE) != 0 && (data.state_mask & !NIS_VALIDMASK) != 0 {
            return false;
        }

        let entry = TrayIconEntry {
            hwnd: data.hwnd,
            uid: data.uid,
            callback_message: 0,
            hicon: 0,
            tip: String::new(),
            state: 0,
            version: NotifyIconVersion::Legacy,
            guid_item: [0u8; 16],
            visibility: TrayIconVisibility::AlwaysShow,
            demoted: false,
            shared_icon_source: false,
        };
        self.icons.push(entry);
        let idx = self.icons.len() - 1;
        if !self.apply_modify_fields(idx, data, true) {
            self.icons.remove(idx);
            return false;
        }
        true
    }

    fn handle_modify(&mut self, data: &NotifyIconDataW) -> bool {
        let Some(idx) = self.find_icon_index(data.hwnd, data.uid) else {
            return false;
        };
        self.apply_modify_fields(idx, data, false)
    }

    fn apply_modify_fields(&mut self, idx: usize, data: &NotifyIconDataW, first_time: bool) -> bool {
        if (data.flags & NIF_STATE) != 0 {
            if (data.state_mask & !NIS_VALIDMASK) != 0 {
                return false;
            }
            let old_state = self.icons[idx].state;
            let new_state = (data.state & data.state_mask) | (old_state & !data.state_mask);
            self.icons[idx].state = new_state;

            // Transitioning from shared icon to unshared clears hIcon (traynot.cpp lines 841-850).
            if ((new_state ^ old_state) & NIS_SHAREDICON) != 0 && (old_state & NIS_SHAREDICON) != 0 {
                self.icons[idx].hicon = 0;
            }
        }

        if (data.flags & NIF_GUID) != 0 {
            self.icons[idx].guid_item = data.guid_item;
        }

        if (data.flags & NIF_ICON) != 0 {
            let old_hicon = self.icons[idx].hicon;
            if self.icons[idx].is_shared_icon() {
                // Must reference an existing non-shared icon with the same hicon (traynot.cpp line 892).
                let source_idx = self.icons.iter().enumerate().find_map(|(i, item)| {
                    if i != idx && !item.is_shared_icon() && item.hicon == data.hicon && data.hicon != 0
                    {
                        Some(i)
                    } else {
                        None
                    }
                });
                let Some(src) = source_idx else {
                    return false;
                };
                self.icons[src].shared_icon_source = true;
                self.icons[idx].hicon = data.hicon;
            } else {
                self.icons[idx].hicon = data.hicon;
                // Propagate icon updates to all shared consumers (traynot.cpp lines 917-931).
                if !first_time && self.icons[idx].shared_icon_source && old_hicon != 0 {
                    for i in 0..self.icons.len() {
                        if i != idx && self.icons[i].is_shared_icon() && self.icons[i].hicon == old_hicon
                        {
                            self.icons[i].hicon = data.hicon;
                        }
                    }
                }
            }
        }

        if (data.flags & NIF_MESSAGE) != 0 {
            self.icons[idx].callback_message = data.callback_message;
        }

        if (data.flags & NIF_TIP) != 0 {
            let max_len = if self.icons[idx].version == NotifyIconVersion::Legacy {
                MAX_TIP_LEN_V1
            } else {
                MAX_TIP_LEN_V2
            };
            self.icons[idx].tip = truncate_chars(&data.tip, max_len);
        }

        if (data.flags & NIF_INFO) != 0 && !self.icons[idx].is_hidden() {
            let hwnd = self.icons[idx].hwnd;
            let uid = self.icons[idx].uid;
            self.set_info_tip(
                hwnd,
                uid,
                &data.info,
                &data.info_title,
                data.info_flags,
                data.timeout_or_version,
            );
        }

        true
    }

    fn handle_delete(&mut self, hwnd: u64, uid: u32) -> bool {
        let Some(idx) = self.find_icon_index(hwnd, uid) else {
            return false;
        };
        self.icons.remove(idx);

        // Remove any queued balloons owned by this icon.
        self.balloon_queue
            .retain(|b| !(b.hwnd == hwnd && b.uid == uid));

        // Hide active balloon if it belongs to the deleted icon.
        if let Some(ref active) = self.active_balloon {
            if active.hwnd == hwnd && active.uid == uid {
                self.active_balloon = None;
                self.balloon_wait_ms = BALLOON_INTERVAL_MEDIUM_MS;
            }
        }

        if self.focused_icon == Some((hwnd, uid)) {
            self.focused_icon = None;
        }
        if !self.has_chevron() {
            self.overflow_open = false;
        }
        true
    }

    /// Exact `NIM_SETFOCUS` behavior from `traynot.cpp` lines 3630-3679.
    fn handle_set_focus(&mut self, hwnd: u64, uid: u32) -> bool {
        self.focused_icon = None;
        self.chevron_focused = false;
        self.clock_focused = false;

        if let Some(idx) = self.find_icon_index(hwnd, uid) {
            let icon = &self.icons[idx];
            let visible_on_strip = !icon.is_hidden()
                && (!icon.demoted
                    || !self.has_chevron()
                    || (self.chevron_style() == TrayChevronStyle::AutoHideSlideLeft
                        && self.overflow_open));
            if visible_on_strip {
                self.focused_icon = Some((hwnd, uid));
            } else if self.has_chevron() {
                self.chevron_focused = true;
            } else if let Some(first_vis) = self.icons.iter().find(|i| !i.is_hidden()) {
                self.focused_icon = Some((first_vis.hwnd, first_vis.uid));
            } else {
                self.clock_focused = true;
            }
        } else {
            self.clock_focused = true;
        }
        true
    }

    /// Exact `NIM_SETVERSION` behavior (`traynot.cpp` lines 979-1001 + Vista/7+ v4).
    fn handle_set_version(&mut self, data: &NotifyIconDataW) -> bool {
        let Some(idx) = self.find_icon_index(data.hwnd, data.uid) else {
            return false;
        };
        match data.timeout_or_version {
            0..=2 => {
                self.icons[idx].version = NotifyIconVersion::Legacy;
                true
            }
            NOTIFYICON_VERSION => {
                self.icons[idx].version = NotifyIconVersion::Version3Xp;
                true
            }
            NOTIFYICON_VERSION_4 => {
                self.icons[idx].version = NotifyIconVersion::Version4Vista;
                true
            }
            _ => false,
        }
    }

    /// Implements `CTrayNotify::_SetInfoTip` (`traynot.cpp` lines 713-771).
    fn set_info_tip(
        &mut self,
        hwnd: u64,
        uid: u32,
        info: &str,
        title: &str,
        info_flags: u32,
        timeout_ms: u32,
    ) {
        if info.is_empty() {
            // Empty szInfo hides the currently active balloon for this icon.
            if let Some(ref active) = self.active_balloon {
                if active.hwnd == hwnd && active.uid == uid {
                    self.active_balloon = None;
                    self.balloon_wait_ms = BALLOON_INTERVAL_MEDIUM_MS;
                    self.emit_notify(hwnd, uid, NIN_BALLOONHIDE, 0, 0);
                }
            }
            return;
        }

        let clamped_timeout = timeout_ms.clamp(MIN_BALLOON_TIMEOUT_MS, MAX_BALLOON_TIMEOUT_MS);
        let item = BalloonNotification {
            hwnd,
            uid,
            title: truncate_chars(title, MAX_INFO_TITLE_LEN),
            text: truncate_chars(info, MAX_INFO_LEN),
            icon: BalloonIcon::from_info_flags(info_flags),
            no_sound: (info_flags & NIIF_NOSOUND) != 0,
            timeout_ms: clamped_timeout,
            elapsed_ms: 0,
        };

        if let Some(ref active) = self.active_balloon {
            if active.hwnd != hwnd || active.uid != uid {
                // Different icon: append to FIFO balloon queue (traynot.cpp lines 740-749).
                self.balloon_queue.push(item);
                return;
            }
            // Same icon replaces its own active balloon and sends NIN_BALLOONTIMEOUT.
            let old_hwnd = active.hwnd;
            let old_uid = active.uid;
            self.active_balloon = None;
            self.emit_notify(old_hwnd, old_uid, NIN_BALLOONTIMEOUT, 0, 0);
        } else if !self.balloon_queue.is_empty() || self.balloon_wait_ms > 0 {
            self.balloon_queue.push(item);
            return;
        }

        self.show_balloon(item);
    }

    fn show_balloon(&mut self, item: BalloonNotification) {
        let hwnd = item.hwnd;
        let uid = item.uid;
        self.active_balloon = Some(item);
        self.balloon_wait_ms = 0;
        self.emit_notify(hwnd, uid, NIN_BALLOONSHOW, 0, 0);
    }

    /// Advances active balloon timeout and inter-balloon wait timers.
    pub fn tick_ms(&mut self, delta_ms: u32) {
        if let Some(ref mut active) = self.active_balloon {
            active.elapsed_ms = active.elapsed_ms.saturating_add(delta_ms);
            if active.elapsed_ms >= active.timeout_ms {
                let hwnd = active.hwnd;
                let uid = active.uid;
                self.active_balloon = None;
                self.balloon_wait_ms = BALLOON_INTERVAL_MEDIUM_MS;
                self.emit_notify(hwnd, uid, NIN_BALLOONTIMEOUT, 0, 0);
            }
            return;
        }

        if self.balloon_wait_ms > 0 {
            self.balloon_wait_ms = self.balloon_wait_ms.saturating_sub(delta_ms);
        }

        if self.balloon_wait_ms == 0 && !self.balloon_queue.is_empty() {
            let next = self.balloon_queue.remove(0);
            self.show_balloon(next);
        }
    }

    /// User clicked the active balloon (`traynot.cpp` `_InfoTipMouseClick` lines 413-431).
    pub fn click_balloon(&mut self, right_button: bool) -> bool {
        let Some(active) = self.active_balloon.take() else {
            return false;
        };
        let (reason, wait_ms) = if right_button {
            (NIN_BALLOONTIMEOUT, BALLOON_INTERVAL_MIN_MS)
        } else {
            (NIN_BALLOONUSERCLICK, BALLOON_INTERVAL_MAX_MS)
        };
        self.balloon_wait_ms = wait_ms;
        self.emit_notify(active.hwnd, active.uid, reason, 0, 0);
        true
    }

    /// User clicked the close (`X`) button on the active balloon (`BALLOONEVENT_USERXCLICK`).
    pub fn dismiss_balloon(&mut self) -> bool {
        let Some(active) = self.active_balloon.take() else {
            return false;
        };
        self.balloon_wait_ms = BALLOON_INTERVAL_MIN_MS;
        self.emit_notify(active.hwnd, active.uid, NIN_BALLOONTIMEOUT, 0, 0);
        true
    }

    /// Dispatches a mouse click on a tray icon according to its `NotifyIconVersion`.
    pub fn click_icon(
        &mut self,
        hwnd: u64,
        uid: u32,
        anchor_x: u16,
        anchor_y: u16,
        right_button: bool,
        double_click: bool,
    ) -> bool {
        let Some(idx) = self.find_icon_index(hwnd, uid) else {
            return false;
        };
        if self.icons[idx].is_hidden() {
            return false;
        }
        let version = self.icons[idx].version;

        if right_button {
            self.emit_notify(hwnd, uid, WM_RBUTTONUP, anchor_x, anchor_y);
            if version != NotifyIconVersion::Legacy {
                self.emit_notify(hwnd, uid, WM_CONTEXTMENU, anchor_x, anchor_y);
            }
        } else if double_click {
            self.emit_notify(hwnd, uid, WM_LBUTTONDBLCLK, anchor_x, anchor_y);
        } else {
            self.emit_notify(hwnd, uid, WM_LBUTTONUP, anchor_x, anchor_y);
            if version != NotifyIconVersion::Legacy {
                self.emit_notify(hwnd, uid, NIN_SELECT, anchor_x, anchor_y);
            }
        }
        true
    }

    fn emit_notify(&mut self, hwnd: u64, uid: u32, code: u32, x: u16, y: u16) {
        let Some(idx) = self.find_icon_index(hwnd, uid) else {
            return;
        };
        let entry = &self.icons[idx];
        if entry.callback_message == 0 {
            return;
        }
        let (wparam, lparam) = match entry.version {
            NotifyIconVersion::Legacy | NotifyIconVersion::Version3Xp => {
                (u64::from(uid), u64::from(code))
            }
            NotifyIconVersion::Version4Vista => {
                let wp = (u64::from(y) << 16) | u64::from(x);
                let lp = (u64::from(uid & 0xFFFF) << 16) | u64::from(code & 0xFFFF);
                (wp, lp)
            }
        };
        self.pending_callbacks.push(TrayCallbackEvent {
            target_hwnd: hwnd,
            message: entry.callback_message,
            wparam,
            lparam,
        });
    }

    pub fn drain_callbacks(&mut self) -> Vec<TrayCallbackEvent> {
        core::mem::take(&mut self.pending_callbacks)
    }
}

// ============================================================================
// 2. Volume Flyout & Per-App Audio Mixer (sndvol32.exe / SndVolSSO.dll)
// ============================================================================

/// Orientation of the master volume slider in the taskbar flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeSliderOrientation {
    Vertical,
    Horizontal,
}

/// Era-exact layout metrics for the taskbar volume popup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VolumeFlyoutMetrics {
    pub width_px: u32,
    pub height_px: u32,
    pub orientation: VolumeSliderOrientation,
    pub slider_track_px: u32,
    pub has_mute_checkbox: bool,
    pub has_mixer_link: bool,
    pub has_device_selector: bool,
    pub has_glass_chrome: bool,
    pub header_label: &'static str,
}

/// Output endpoint shown in the Win 10/11 audio device selector.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioOutputDevice {
    pub id: u32,
    pub name: String,
    pub is_default: bool,
}

/// Per-application audio session slider in Volume Mixer (`SndVol.exe`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioSession {
    pub id: u32,
    pub app_name: String,
    pub volume: u8,
    pub muted: bool,
    pub peak_level: u8,
}

/// Complete Volume Flyout and Mixer engine (`sndvol32` / `SndVolSSO.dll`).
#[derive(Debug, Clone)]
pub struct VolumeFlyoutEngine {
    era: TrayEra,
    open: bool,
    mixer_open: bool,
    master_volume: u8,
    master_muted: bool,
    master_peak_level: u8,
    sessions: Vec<AudioSession>,
    devices: Vec<AudioOutputDevice>,
    active_device_id: u32,
}

impl VolumeFlyoutEngine {
    pub fn new(era: TrayEra) -> Self {
        let sessions = vec![
            AudioSession {
                id: 1,
                app_name: "System Sounds".to_string(),
                volume: 100,
                muted: false,
                peak_level: 0,
            },
            AudioSession {
                id: 2,
                app_name: "Internet Explorer".to_string(),
                volume: 100,
                muted: false,
                peak_level: 0,
            },
            AudioSession {
                id: 3,
                app_name: "Windows Media Player".to_string(),
                volume: 85,
                muted: false,
                peak_level: 0,
            },
            AudioSession {
                id: 4,
                app_name: "Command Prompt".to_string(),
                volume: 100,
                muted: false,
                peak_level: 0,
            },
        ];

        let devices = vec![
            AudioOutputDevice {
                id: 1,
                name: "Speakers (High Definition Audio Device)".to_string(),
                is_default: true,
            },
            AudioOutputDevice {
                id: 2,
                name: "Headphones (High Definition Audio Device)".to_string(),
                is_default: false,
            },
            AudioOutputDevice {
                id: 3,
                name: "Digital Audio (HDMI)".to_string(),
                is_default: false,
            },
        ];

        Self {
            era,
            open: false,
            mixer_open: false,
            master_volume: 75,
            master_muted: false,
            master_peak_level: 0,
            sessions,
            devices,
            active_device_id: 1,
        }
    }

    pub fn era(&self) -> TrayEra {
        self.era
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    pub fn set_open(&mut self, open: bool) {
        self.open = open;
    }

    pub fn is_mixer_open(&self) -> bool {
        self.mixer_open
    }

    pub fn open_mixer(&mut self) {
        self.mixer_open = true;
    }

    pub fn close_mixer(&mut self) {
        self.mixer_open = false;
    }

    pub fn master_volume(&self) -> u8 {
        self.master_volume
    }

    pub fn is_master_muted(&self) -> bool {
        self.master_muted
    }

    pub fn master_peak_level(&self) -> u8 {
        if self.master_muted {
            0
        } else {
            self.master_peak_level
        }
    }

    pub fn sessions(&self) -> &[AudioSession] {
        &self.sessions
    }

    pub fn devices(&self) -> &[AudioOutputDevice] {
        &self.devices
    }

    pub fn active_device(&self) -> Option<&AudioOutputDevice> {
        self.devices.iter().find(|d| d.id == self.active_device_id)
    }

    /// Era-exact geometry and controls for the taskbar volume flyout.
    pub fn layout_metrics(&self) -> VolumeFlyoutMetrics {
        match self.era {
            TrayEra::Classic | TrayEra::XpLuna => VolumeFlyoutMetrics {
                width_px: 82,
                height_px: 156,
                orientation: VolumeSliderOrientation::Vertical,
                slider_track_px: 88,
                has_mute_checkbox: true,
                has_mixer_link: false,
                has_device_selector: false,
                has_glass_chrome: false,
                header_label: "Volume",
            },
            TrayEra::Win7Aero => VolumeFlyoutMetrics {
                width_px: 94,
                height_px: 284,
                orientation: VolumeSliderOrientation::Vertical,
                slider_track_px: 164,
                has_mute_checkbox: false,
                has_mixer_link: true,
                has_device_selector: false,
                has_glass_chrome: true,
                header_label: "Speakers",
            },
            TrayEra::Win10Fluent => VolumeFlyoutMetrics {
                width_px: 360,
                height_px: 100,
                orientation: VolumeSliderOrientation::Horizontal,
                slider_track_px: 244,
                has_mute_checkbox: false,
                has_mixer_link: false,
                has_device_selector: true,
                has_glass_chrome: false,
                header_label: "Speakers (High Definition Audio Device)",
            },
            TrayEra::Win11Mica => VolumeFlyoutMetrics {
                width_px: 360,
                height_px: 112,
                orientation: VolumeSliderOrientation::Horizontal,
                slider_track_px: 248,
                has_mute_checkbox: false,
                has_mixer_link: false,
                has_device_selector: true,
                has_glass_chrome: false,
                header_label: "Select a sound output",
            },
        }
    }

    /// Sets master volume (`0..=100`). Moving slider above 0 unmutes master per Windows behavior.
    pub fn set_master_volume(&mut self, volume: u8) {
        self.master_volume = volume.min(100);
        if self.master_volume > 0 && self.master_muted {
            self.master_muted = false;
        }
        self.recompute_master_peak();
    }

    pub fn adjust_master_volume(&mut self, delta: i16) {
        let next = (i16::from(self.master_volume) + delta).clamp(0, 100) as u8;
        self.set_master_volume(next);
    }

    pub fn set_master_mute(&mut self, muted: bool) {
        self.master_muted = muted;
        self.recompute_master_peak();
    }

    pub fn toggle_master_mute(&mut self) -> bool {
        self.master_muted = !self.master_muted;
        self.recompute_master_peak();
        self.master_muted
    }

    pub fn set_session_volume(&mut self, session_id: u32, volume: u8) -> bool {
        let Some(sess) = self.sessions.iter_mut().find(|s| s.id == session_id) else {
            return false;
        };
        sess.volume = volume.min(100);
        if sess.volume > 0 && sess.muted {
            sess.muted = false;
        }
        self.recompute_master_peak();
        true
    }

    pub fn toggle_session_mute(&mut self, session_id: u32) -> Option<bool> {
        let sess = self.sessions.iter_mut().find(|s| s.id == session_id)?;
        sess.muted = !sess.muted;
        let muted = sess.muted;
        self.recompute_master_peak();
        Some(muted)
    }

    /// Returns effective output gain (`0..=100`) of a session after applying master gain and mutes.
    pub fn effective_session_volume(&self, session_id: u32) -> Option<u8> {
        let sess = self.sessions.iter().find(|s| s.id == session_id)?;
        if self.master_muted || sess.muted {
            return Some(0);
        }
        let scaled = (u16::from(self.master_volume) * u16::from(sess.volume) + 50) / 100;
        Some(scaled.min(100) as u8)
    }

    /// Updates a session's instantaneous audio peak meter (`0..=100`) and updates the master meter.
    pub fn set_session_peak(&mut self, session_id: u32, peak: u8) -> bool {
        let Some(sess) = self.sessions.iter_mut().find(|s| s.id == session_id) else {
            return false;
        };
        sess.peak_level = peak.min(100);
        self.recompute_master_peak();
        true
    }

    pub fn decay_peaks(&mut self, step: u8) {
        for sess in &mut self.sessions {
            sess.peak_level = sess.peak_level.saturating_sub(step);
        }
        self.recompute_master_peak();
    }

    fn recompute_master_peak(&mut self) {
        if self.master_muted || self.master_volume == 0 {
            self.master_peak_level = 0;
            return;
        }
        let mut max_peak: u8 = 0;
        for sess in &self.sessions {
            if sess.muted || sess.volume == 0 {
                continue;
            }
            let effective_vol = (u32::from(self.master_volume) * u32::from(sess.volume)) / 100;
            let scaled_peak = ((u32::from(sess.peak_level) * effective_vol) + 50) / 100;
            max_peak = max_peak.max(scaled_peak.min(100) as u8);
        }
        self.master_peak_level = max_peak;
    }

    pub fn select_output_device(&mut self, device_id: u32) -> bool {
        if !self.devices.iter().any(|d| d.id == device_id) {
            return false;
        }
        self.active_device_id = device_id;
        for dev in &mut self.devices {
            dev.is_default = dev.id == device_id;
        }
        true
    }

    /// Speaker tray icon wave level: 0 = muted, 1 = low (1..=33), 2 = mid (34..=66), 3 = high (67..=100).
    pub fn tray_icon_wave_level(&self) -> u8 {
        if self.master_muted || self.master_volume == 0 {
            0
        } else if self.master_volume <= 33 {
            1
        } else if self.master_volume <= 66 {
            2
        } else {
            3
        }
    }
}

// ============================================================================
// 3. Network Flyout (pnidui.dll)
// ============================================================================

/// Wi-Fi association and DHCP state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WifiConnectionState {
    Disconnected,
    Authenticating,
    ObtainingIp,
    Connected,
    Failed,
}

/// Wireless security mode shown with lock icon in `pnidui.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WifiSecurity {
    Open,
    Wep,
    Wpa2Personal,
    Wpa3Personal,
}

impl WifiSecurity {
    pub fn is_secured(self) -> bool {
        !matches!(self, Self::Open)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::Wep => "WEP",
            Self::Wpa2Personal => "WPA2-Personal",
            Self::Wpa3Personal => "WPA3-Personal",
        }
    }
}

/// Wired Ethernet adapter state shown at the top of the Network flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EthernetAdapter {
    pub interface_name: String,
    pub network_name: String,
    pub connected: bool,
    pub internet_access: bool,
    pub link_speed_mbps: u32,
}

/// Available wireless SSID entry in the Network flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal_bars: u8,
    pub security: WifiSecurity,
    pub connect_automatically: bool,
    pub state: WifiConnectionState,
}

/// Action launched by the bottom settings link in the Network flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkSettingsAction {
    OpenNetworkAndSharingCenter,
    OpenNetworkAndInternetSettings,
}

/// Complete Network Flyout engine (`pnidui.dll`).
#[derive(Debug, Clone)]
pub struct NetworkFlyoutEngine {
    era: TrayEra,
    open: bool,
    ethernet: EthernetAdapter,
    wifi_enabled: bool,
    airplane_mode: bool,
    wifi_before_airplane: bool,
    wifi_networks: Vec<WifiNetwork>,
    last_settings_action: Option<NetworkSettingsAction>,
}

impl NetworkFlyoutEngine {
    pub fn new(era: TrayEra) -> Self {
        let interface_name = match era {
            TrayEra::Classic | TrayEra::XpLuna | TrayEra::Win7Aero => "Local Area Connection",
            TrayEra::Win10Fluent | TrayEra::Win11Mica => "Ethernet",
        };

        let ethernet = EthernetAdapter {
            interface_name: interface_name.to_string(),
            network_name: "Network".to_string(),
            connected: true,
            internet_access: true,
            link_speed_mbps: 1000,
        };

        let wifi_networks = vec![
            WifiNetwork {
                ssid: "HomeWiFi-5G".to_string(),
                signal_bars: 4,
                security: WifiSecurity::Wpa2Personal,
                connect_automatically: true,
                state: WifiConnectionState::Disconnected,
            },
            WifiNetwork {
                ssid: "Office-Guest".to_string(),
                signal_bars: 3,
                security: WifiSecurity::Open,
                connect_automatically: false,
                state: WifiConnectionState::Disconnected,
            },
            WifiNetwork {
                ssid: "NeighborNet".to_string(),
                signal_bars: 2,
                security: WifiSecurity::Wpa2Personal,
                connect_automatically: false,
                state: WifiConnectionState::Disconnected,
            },
            WifiNetwork {
                ssid: "FarBeacon".to_string(),
                signal_bars: 1,
                security: WifiSecurity::Wpa2Personal,
                connect_automatically: false,
                state: WifiConnectionState::Disconnected,
            },
        ];

        Self {
            era,
            open: false,
            ethernet,
            wifi_enabled: true,
            airplane_mode: false,
            wifi_before_airplane: true,
            wifi_networks,
            last_settings_action: None,
        }
    }

    pub fn era(&self) -> TrayEra {
        self.era
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    pub fn set_open(&mut self, open: bool) {
        self.open = open;
    }

    pub fn ethernet(&self) -> &EthernetAdapter {
        &self.ethernet
    }

    pub fn set_ethernet_connected(&mut self, connected: bool, internet_access: bool) {
        self.ethernet.connected = connected;
        self.ethernet.internet_access = connected && internet_access;
    }

    pub fn is_wifi_enabled(&self) -> bool {
        self.wifi_enabled && !self.airplane_mode
    }

    pub fn is_airplane_mode(&self) -> bool {
        self.airplane_mode
    }

    pub fn supports_airplane_mode(&self) -> bool {
        matches!(self.era, TrayEra::Win10Fluent | TrayEra::Win11Mica)
    }

    pub fn wifi_networks(&self) -> &[WifiNetwork] {
        &self.wifi_networks
    }

    pub fn connected_wifi(&self) -> Option<&WifiNetwork> {
        self.wifi_networks
            .iter()
            .find(|n| n.state == WifiConnectionState::Connected)
    }

    pub fn last_settings_action(&self) -> Option<NetworkSettingsAction> {
        self.last_settings_action
    }

    /// Human-readable connectivity summary matching `pnidui.dll` tray tooltip.
    pub fn status_summary(&self) -> &'static str {
        if self.airplane_mode && !self.ethernet.connected {
            return "Airplane mode";
        }
        if (self.ethernet.connected && self.ethernet.internet_access)
            || self.connected_wifi().is_some()
        {
            return "Internet access";
        }
        if self.ethernet.connected {
            return "No Internet access";
        }
        if self.is_wifi_enabled() && !self.wifi_networks.is_empty() {
            return "Not connected - Connections are available";
        }
        "Not connected - No connections are available"
    }

    /// Starts connecting to a Wi-Fi SSID (validates WPA2 passphrase length >= 8).
    pub fn begin_wifi_connect(&mut self, ssid: &str, passphrase: Option<&str>) -> bool {
        if !self.is_wifi_enabled() {
            return false;
        }
        let Some(target_idx) = self.wifi_networks.iter().position(|n| n.ssid == ssid) else {
            return false;
        };

        let security = self.wifi_networks[target_idx].security;
        if security.is_secured() {
            let valid = match passphrase {
                Some(pw) => pw.len() >= 8,
                None => false,
            };
            if !valid {
                self.wifi_networks[target_idx].state = WifiConnectionState::Failed;
                return false;
            }
        }

        // Disconnect any currently connected or connecting Wi-Fi network.
        for (i, net) in self.wifi_networks.iter_mut().enumerate() {
            if i != target_idx {
                net.state = WifiConnectionState::Disconnected;
            }
        }

        self.wifi_networks[target_idx].state = if security.is_secured() {
            WifiConnectionState::Authenticating
        } else {
            WifiConnectionState::ObtainingIp
        };
        true
    }

    /// Advances an in-progress Wi-Fi connection one step (`Authenticating -> ObtainingIp -> Connected`).
    pub fn advance_wifi_handshake(&mut self, ssid: &str) -> Option<WifiConnectionState> {
        let net = self.wifi_networks.iter_mut().find(|n| n.ssid == ssid)?;
        net.state = match net.state {
            WifiConnectionState::Authenticating => WifiConnectionState::ObtainingIp,
            WifiConnectionState::ObtainingIp => WifiConnectionState::Connected,
            other => other,
        };
        Some(net.state)
    }

    /// Convenience helper that starts and completes a Wi-Fi connection immediately.
    pub fn connect_wifi(&mut self, ssid: &str, passphrase: Option<&str>) -> bool {
        if !self.begin_wifi_connect(ssid, passphrase) {
            return false;
        }
        for _ in 0..2 {
            if self.advance_wifi_handshake(ssid) == Some(WifiConnectionState::Connected) {
                return true;
            }
        }
        false
    }

    pub fn disconnect_wifi(&mut self, ssid: &str) -> bool {
        let Some(net) = self.wifi_networks.iter_mut().find(|n| n.ssid == ssid) else {
            return false;
        };
        if net.state == WifiConnectionState::Disconnected {
            return false;
        }
        net.state = WifiConnectionState::Disconnected;
        true
    }

    pub fn set_wifi_enabled(&mut self, enabled: bool) -> bool {
        if self.airplane_mode && enabled {
            return false;
        }
        self.wifi_enabled = enabled;
        if !enabled {
            for net in &mut self.wifi_networks {
                net.state = WifiConnectionState::Disconnected;
            }
        }
        true
    }

    pub fn set_airplane_mode(&mut self, enabled: bool) -> bool {
        if !self.supports_airplane_mode() {
            return false;
        }
        if enabled == self.airplane_mode {
            return true;
        }
        self.airplane_mode = enabled;
        if enabled {
            self.wifi_before_airplane = self.wifi_enabled;
            self.wifi_enabled = false;
            for net in &mut self.wifi_networks {
                net.state = WifiConnectionState::Disconnected;
            }
        } else {
            self.wifi_enabled = self.wifi_before_airplane;
        }
        true
    }

    pub fn settings_link_label(&self) -> &'static str {
        match self.era {
            TrayEra::Classic | TrayEra::XpLuna | TrayEra::Win7Aero => {
                "Open Network and Sharing Center"
            }
            TrayEra::Win10Fluent | TrayEra::Win11Mica => "Network & Internet settings",
        }
    }

    pub fn trigger_network_settings(&mut self) -> NetworkSettingsAction {
        let action = match self.era {
            TrayEra::Classic | TrayEra::XpLuna | TrayEra::Win7Aero => {
                NetworkSettingsAction::OpenNetworkAndSharingCenter
            }
            TrayEra::Win10Fluent | TrayEra::Win11Mica => {
                NetworkSettingsAction::OpenNetworkAndInternetSettings
            }
        };
        self.last_settings_action = Some(action);
        action
    }
}

// ============================================================================
// 4. Clock & Calendar Flyout
// ============================================================================

/// Gregorian calendar date (`year`, `month: 1..=12`, `day: 1..=31`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
}

impl CalendarDate {
    pub fn new(year: i32, month: u8, day: u8) -> Option<Self> {
        if !(1..=12).contains(&month) {
            return None;
        }
        let max_day = days_in_month(year, month);
        if day < 1 || day > max_day {
            return None;
        }
        Some(Self { year, month, day })
    }

    pub fn next_day(self) -> Self {
        let max_day = days_in_month(self.year, self.month);
        if self.day < max_day {
            Self {
                year: self.year,
                month: self.month,
                day: self.day + 1,
            }
        } else if self.month < 12 {
            Self {
                year: self.year,
                month: self.month + 1,
                day: 1,
            }
        } else {
            Self {
                year: self.year + 1,
                month: 1,
                day: 1,
            }
        }
    }
}

/// Wall-clock time (`hour: 0..=23`, `minute: 0..=59`, `second: 0..=59`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockTime {
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl ClockTime {
    pub fn new(hour: u8, minute: u8, second: u8) -> Self {
        Self {
            hour: hour % 24,
            minute: minute % 60,
            second: second % 60,
        }
    }
}

/// Clockwise angles in degrees from 12 o'clock (`0.0..360.0`) for Win 7 analog clock hands.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AnalogClockAngles {
    pub hour_deg: f32,
    pub minute_deg: f32,
    pub second_deg: f32,
}

/// Single cell in the 6x7 (42-day) monthly calendar grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarCell {
    pub date: CalendarDate,
    pub in_displayed_month: bool,
    pub is_today: bool,
    pub is_selected: bool,
}

pub fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

pub fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Tomohiko Sakamoto's weekday algorithm: `0 = Sunday .. 6 = Saturday`.
pub fn day_of_week(year: i32, month: u8, day: u8) -> u8 {
    const OFFSETS: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let y = if month < 3 { year - 1 } else { year };
    let idx = (month.saturating_sub(1) as usize).min(11);
    let dow = (y + y / 4 - y / 100 + y / 400 + OFFSETS[idx] + i32::from(day)).rem_euclid(7);
    dow as u8
}

pub fn month_name(month: u8) -> &'static str {
    match month {
        1 => "January",
        2 => "February",
        3 => "March",
        4 => "April",
        5 => "May",
        6 => "June",
        7 => "July",
        8 => "August",
        9 => "September",
        10 => "October",
        11 => "November",
        12 => "December",
        _ => "Unknown",
    }
}

/// Interactive taskbar Clock and Calendar popup engine.
#[derive(Debug, Clone)]
pub struct ClockCalendarFlyout {
    era: TrayEra,
    open: bool,
    today: CalendarDate,
    selected_date: CalendarDate,
    view_year: i32,
    view_month: u8,
    time: ClockTime,
    use_24h: bool,
    settings_opened_count: u32,
}

impl ClockCalendarFlyout {
    pub fn new(era: TrayEra, today: CalendarDate, time: ClockTime) -> Self {
        Self {
            era,
            open: false,
            today,
            selected_date: today,
            view_year: today.year,
            view_month: today.month,
            time,
            use_24h: false,
            settings_opened_count: 0,
        }
    }

    pub fn era(&self) -> TrayEra {
        self.era
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    pub fn set_open(&mut self, open: bool) {
        self.open = open;
    }

    pub fn today(&self) -> CalendarDate {
        self.today
    }

    pub fn selected_date(&self) -> CalendarDate {
        self.selected_date
    }

    pub fn view_year(&self) -> i32 {
        self.view_year
    }

    pub fn view_month(&self) -> u8 {
        self.view_month
    }

    pub fn time(&self) -> ClockTime {
        self.time
    }

    pub fn set_use_24h(&mut self, use_24h: bool) {
        self.use_24h = use_24h;
    }

    pub fn settings_opened_count(&self) -> u32 {
        self.settings_opened_count
    }

    pub fn has_analog_clock(&self) -> bool {
        matches!(self.era, TrayEra::Win7Aero)
    }

    pub fn month_header_label(&self) -> String {
        format!("{} {}", month_name(self.view_month), self.view_year)
    }

    /// Navigates to the previous month (`<` button).
    pub fn prev_month(&mut self) {
        if self.view_month == 1 {
            self.view_month = 12;
            self.view_year -= 1;
        } else {
            self.view_month -= 1;
        }
    }

    /// Navigates to the next month (`>` button).
    pub fn next_month(&mut self) {
        if self.view_month == 12 {
            self.view_month = 1;
            self.view_year += 1;
        } else {
            self.view_month += 1;
        }
    }

    pub fn jump_to_today(&mut self) {
        self.view_year = self.today.year;
        self.view_month = self.today.month;
        self.selected_date = self.today;
    }

    pub fn select_date(&mut self, date: CalendarDate) -> bool {
        if CalendarDate::new(date.year, date.month, date.day).is_none() {
            return false;
        }
        self.selected_date = date;
        self.view_year = date.year;
        self.view_month = date.month;
        true
    }

    /// Generates the exact 6-row x 7-column (42-cell) calendar grid starting on Sunday.
    pub fn calendar_grid(&self) -> Vec<CalendarCell> {
        let first_dow = day_of_week(self.view_year, self.view_month, 1) as usize;
        let current_days = days_in_month(self.view_year, self.view_month);

        let (prev_year, prev_month) = if self.view_month == 1 {
            (self.view_year - 1, 12)
        } else {
            (self.view_year, self.view_month - 1)
        };
        let prev_days = days_in_month(prev_year, prev_month);

        let (next_year, next_month) = if self.view_month == 12 {
            (self.view_year + 1, 1)
        } else {
            (self.view_year, self.view_month + 1)
        };

        let mut cells = Vec::with_capacity(42);

        // Leading days from previous month.
        for i in 0..first_dow {
            let day = prev_days - (first_dow - 1 - i) as u8;
            let date = CalendarDate {
                year: prev_year,
                month: prev_month,
                day,
            };
            cells.push(CalendarCell {
                date,
                in_displayed_month: false,
                is_today: date == self.today,
                is_selected: date == self.selected_date,
            });
        }

        // Days in the displayed month.
        for day in 1..=current_days {
            let date = CalendarDate {
                year: self.view_year,
                month: self.view_month,
                day,
            };
            cells.push(CalendarCell {
                date,
                in_displayed_month: true,
                is_today: date == self.today,
                is_selected: date == self.selected_date,
            });
        }

        // Trailing days from next month to fill 42 cells.
        let mut next_day: u8 = 1;
        while cells.len() < 42 {
            let date = CalendarDate {
                year: next_year,
                month: next_month,
                day: next_day,
            };
            cells.push(CalendarCell {
                date,
                in_displayed_month: false,
                is_today: date == self.today,
                is_selected: date == self.selected_date,
            });
            next_day += 1;
        }

        cells
    }

    /// Computes exact analog clock hand angles in degrees clockwise from 12:00.
    pub fn analog_clock_angles(&self) -> AnalogClockAngles {
        let sec = f32::from(self.time.second);
        let min = f32::from(self.time.minute);
        let hr12 = f32::from(self.time.hour % 12);

        let second_deg = sec * 6.0;
        let minute_deg = min * 6.0 + sec * 0.1;
        let hour_deg = hr12 * 30.0 + min * 0.5 + sec * (0.5 / 60.0);

        AnalogClockAngles {
            hour_deg,
            minute_deg,
            second_deg,
        }
    }

    /// Live `HH:MM:SS AM/PM` (or 24-hour `HH:MM:SS`) readout.
    pub fn formatted_time(&self) -> String {
        if self.use_24h {
            format!(
                "{:02}:{:02}:{:02}",
                self.time.hour, self.time.minute, self.time.second
            )
        } else {
            let suffix = if self.time.hour < 12 { "AM" } else { "PM" };
            let hour12 = match self.time.hour % 12 {
                0 => 12,
                h => h,
            };
            format!(
                "{:02}:{:02}:{:02} {}",
                hour12, self.time.minute, self.time.second, suffix
            )
        }
    }

    /// Advances the live clock by `delta_seconds`, rolling over midnight into `today`.
    pub fn tick_seconds(&mut self, delta_seconds: u32) {
        let total = u32::from(self.time.hour) * 3600
            + u32::from(self.time.minute) * 60
            + u32::from(self.time.second)
            + delta_seconds;
        let days_passed = total / 86_400;
        let rem = total % 86_400;

        self.time = ClockTime {
            hour: (rem / 3600) as u8,
            minute: ((rem % 3600) / 60) as u8,
            second: (rem % 60) as u8,
        };

        for _ in 0..days_passed {
            self.today = self.today.next_day();
        }
    }

    pub fn settings_link_label(&self) -> &'static str {
        match self.era {
            TrayEra::Classic | TrayEra::XpLuna | TrayEra::Win7Aero => {
                "Change date and time settings..."
            }
            TrayEra::Win10Fluent | TrayEra::Win11Mica => "Date and time settings",
        }
    }

    pub fn open_date_time_settings(&mut self) {
        self.settings_opened_count = self.settings_opened_count.saturating_add(1);
    }
}

// ============================================================================
// 5. Action Center / Quick Settings Flyout (Windows 10 / 11)
// ============================================================================

/// Focus Assist mode cycled by the Focus Assist Quick Action tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FocusAssistMode {
    Off,
    PriorityOnly,
    AlarmsOnly,
}

impl FocusAssistMode {
    pub fn next(self) -> Self {
        match self {
            Self::Off => Self::PriorityOnly,
            Self::PriorityOnly => Self::AlarmsOnly,
            Self::AlarmsOnly => Self::Off,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::PriorityOnly => "Priority only",
            Self::AlarmsOnly => "Alarms only",
        }
    }
}

/// Standard Quick Action tile identifiers in Windows 10/11 Action Center.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickActionId {
    WiFi,
    Bluetooth,
    AirplaneMode,
    BatterySaver,
    NightLight,
    FocusAssist,
    Accessibility,
    Project,
}

/// State of a single Quick Action toggle tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickActionTile {
    pub id: QuickActionId,
    pub label: &'static str,
    pub active: bool,
    pub subtitle: String,
}

/// Toast / notification card displayed inside Action Center.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionCenterNotification {
    pub id: u64,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp_label: String,
}

/// Complete Windows 10/11 Action Center & Quick Settings engine.
#[derive(Debug, Clone)]
pub struct ActionCenterFlyout {
    era: TrayEra,
    open: bool,
    notifications: Vec<ActionCenterNotification>,
    next_notification_id: u64,
    quick_actions: Vec<QuickActionTile>,
    focus_assist_mode: FocusAssistMode,
    brightness: u8,
    volume: u8,
    volume_muted: bool,
}

impl ActionCenterFlyout {
    pub fn new(era: TrayEra) -> Self {
        let quick_actions = vec![
            QuickActionTile {
                id: QuickActionId::WiFi,
                label: "Wi-Fi",
                active: true,
                subtitle: "Available".to_string(),
            },
            QuickActionTile {
                id: QuickActionId::Bluetooth,
                label: "Bluetooth",
                active: true,
                subtitle: "Not connected".to_string(),
            },
            QuickActionTile {
                id: QuickActionId::AirplaneMode,
                label: "Airplane mode",
                active: false,
                subtitle: String::new(),
            },
            QuickActionTile {
                id: QuickActionId::BatterySaver,
                label: "Battery saver",
                active: false,
                subtitle: String::new(),
            },
            QuickActionTile {
                id: QuickActionId::NightLight,
                label: "Night light",
                active: false,
                subtitle: "Off".to_string(),
            },
            QuickActionTile {
                id: QuickActionId::FocusAssist,
                label: "Focus assist",
                active: false,
                subtitle: "Off".to_string(),
            },
            QuickActionTile {
                id: QuickActionId::Accessibility,
                label: "Accessibility",
                active: false,
                subtitle: String::new(),
            },
            QuickActionTile {
                id: QuickActionId::Project,
                label: "Project",
                active: false,
                subtitle: "PC screen only".to_string(),
            },
        ];

        Self {
            era,
            open: false,
            notifications: Vec::new(),
            next_notification_id: 1,
            quick_actions,
            focus_assist_mode: FocusAssistMode::Off,
            brightness: 80,
            volume: 75,
            volume_muted: false,
        }
    }

    pub fn era(&self) -> TrayEra {
        self.era
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    pub fn set_open(&mut self, open: bool) {
        self.open = open;
    }

    pub fn notifications(&self) -> &[ActionCenterNotification] {
        &self.notifications
    }

    pub fn unread_count(&self) -> usize {
        self.notifications.len()
    }

    pub fn quick_actions(&self) -> &[QuickActionTile] {
        &self.quick_actions
    }

    pub fn quick_action(&self, id: QuickActionId) -> Option<&QuickActionTile> {
        self.quick_actions.iter().find(|t| t.id == id)
    }

    pub fn focus_assist_mode(&self) -> FocusAssistMode {
        self.focus_assist_mode
    }

    pub fn brightness(&self) -> u8 {
        self.brightness
    }

    pub fn volume(&self) -> u8 {
        self.volume
    }

    pub fn is_volume_muted(&self) -> bool {
        self.volume_muted
    }

    pub fn set_brightness(&mut self, level: u8) {
        self.brightness = level.min(100);
    }

    pub fn set_volume(&mut self, level: u8) {
        self.volume = level.min(100);
        if self.volume > 0 && self.volume_muted {
            self.volume_muted = false;
        }
    }

    pub fn toggle_volume_mute(&mut self) -> bool {
        self.volume_muted = !self.volume_muted;
        self.volume_muted
    }

    /// Pushes a notification card. Returns `None` if suppressed by `FocusAssistMode::AlarmsOnly`.
    pub fn push_notification(
        &mut self,
        app_name: &str,
        title: &str,
        body: &str,
        timestamp_label: &str,
    ) -> Option<u64> {
        if self.focus_assist_mode == FocusAssistMode::AlarmsOnly {
            return None;
        }
        let id = self.next_notification_id;
        self.next_notification_id += 1;
        self.notifications.push(ActionCenterNotification {
            id,
            app_name: app_name.to_string(),
            title: title.to_string(),
            body: body.to_string(),
            timestamp_label: timestamp_label.to_string(),
        });
        Some(id)
    }

    pub fn dismiss_notification(&mut self, id: u64) -> bool {
        let Some(pos) = self.notifications.iter().position(|n| n.id == id) else {
            return false;
        };
        self.notifications.remove(pos);
        true
    }

    pub fn clear_all_notifications(&mut self) -> usize {
        let count = self.notifications.len();
        self.notifications.clear();
        count
    }

    /// Toggles a Quick Action tile and applies cross-tile rules (Airplane mode, Focus assist).
    pub fn toggle_quick_action(&mut self, id: QuickActionId) -> bool {
        match id {
            QuickActionId::FocusAssist => {
                self.focus_assist_mode = self.focus_assist_mode.next();
                let active = self.focus_assist_mode != FocusAssistMode::Off;
                let sub = self.focus_assist_mode.label().to_string();
                if let Some(tile) = self.quick_actions.iter_mut().find(|t| t.id == id) {
                    tile.active = active;
                    tile.subtitle = sub;
                }
                active
            }
            QuickActionId::AirplaneMode => {
                let new_active = {
                    let Some(tile) = self.quick_actions.iter_mut().find(|t| t.id == id) else {
                        return false;
                    };
                    tile.active = !tile.active;
                    tile.active
                };
                if new_active {
                    for radio in [QuickActionId::WiFi, QuickActionId::Bluetooth] {
                        if let Some(t) = self.quick_actions.iter_mut().find(|t| t.id == radio) {
                            t.active = false;
                            t.subtitle = "Off".to_string();
                        }
                    }
                }
                new_active
            }
            QuickActionId::NightLight => {
                let Some(tile) = self.quick_actions.iter_mut().find(|t| t.id == id) else {
                    return false;
                };
                tile.active = !tile.active;
                tile.subtitle = if tile.active { "On" } else { "Off" }.to_string();
                tile.active
            }
            other => {
                let Some(tile) = self.quick_actions.iter_mut().find(|t| t.id == other) else {
                    return false;
                };
                tile.active = !tile.active;
                tile.active
            }
        }
    }
}

// ============================================================================
// 6. Unified Taskbar System Tray & Flyout Coordinator
// ============================================================================

/// Mutually exclusive taskbar flyout currently open on the desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveTrayFlyout {
    OverflowDrawer,
    Volume,
    Network,
    ClockCalendar,
    ActionCenter,
}

/// Coordinates the System Tray notification area and all taskbar flyouts with
/// mutual-exclusion open/close semantics and cross-flyout state sync.
#[derive(Debug, Clone)]
pub struct TaskbarSystemTrayController {
    pub tray: TrayNotificationArea,
    pub volume: VolumeFlyoutEngine,
    pub network: NetworkFlyoutEngine,
    pub clock: ClockCalendarFlyout,
    pub action_center: ActionCenterFlyout,
    active_flyout: Option<ActiveTrayFlyout>,
}

impl TaskbarSystemTrayController {
    pub fn new(era: TrayEra, today: CalendarDate, time: ClockTime) -> Self {
        Self {
            tray: TrayNotificationArea::new(era),
            volume: VolumeFlyoutEngine::new(era),
            network: NetworkFlyoutEngine::new(era),
            clock: ClockCalendarFlyout::new(era, today, time),
            action_center: ActionCenterFlyout::new(era),
            active_flyout: None,
        }
    }

    pub fn active_flyout(&self) -> Option<ActiveTrayFlyout> {
        self.active_flyout
    }

    pub fn close_all_flyouts(&mut self) {
        self.tray.close_overflow();
        self.volume.set_open(false);
        self.network.set_open(false);
        self.clock.set_open(false);
        self.action_center.set_open(false);
        self.active_flyout = None;
    }

    /// Toggles the requested flyout and automatically closes any other open flyout.
    pub fn toggle_flyout(&mut self, flyout: ActiveTrayFlyout) -> Option<ActiveTrayFlyout> {
        if self.active_flyout == Some(flyout) {
            self.close_all_flyouts();
            return None;
        }
        self.close_all_flyouts();
        match flyout {
            ActiveTrayFlyout::OverflowDrawer => {
                if self.tray.toggle_chevron() {
                    self.active_flyout = Some(flyout);
                }
            }
            ActiveTrayFlyout::Volume => {
                self.volume.set_open(true);
                self.active_flyout = Some(flyout);
            }
            ActiveTrayFlyout::Network => {
                self.network.set_open(true);
                self.active_flyout = Some(flyout);
            }
            ActiveTrayFlyout::ClockCalendar => {
                self.clock.set_open(true);
                self.active_flyout = Some(flyout);
            }
            ActiveTrayFlyout::ActionCenter => {
                self.action_center.set_open(true);
                self.active_flyout = Some(flyout);
            }
        }
        self.active_flyout
    }

    /// Syncs master volume changes between `VolumeFlyoutEngine` and `ActionCenterFlyout`.
    pub fn set_synced_volume(&mut self, level: u8) {
        self.volume.set_master_volume(level);
        self.action_center.set_volume(level);
    }

    /// Syncs Airplane mode between `ActionCenterFlyout` and `NetworkFlyoutEngine`.
    pub fn toggle_synced_airplane_mode(&mut self) -> bool {
        let active = self
            .action_center
            .toggle_quick_action(QuickActionId::AirplaneMode);
        let _ = self.network.set_airplane_mode(active);
        active
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_shell_notify_icon_lifecycle_and_versions() {
        let mut tray = TrayNotificationArea::new(TrayEra::XpLuna);

        // NIM_ADD registers icon.
        let mut nid = NotifyIconDataW::new(0x1001, 1);
        nid.flags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.callback_message = WM_USER + 100;
        nid.hicon = 0xCAFE;
        nid.tip = "Network Status".to_string();
        assert!(tray.shell_notify_icon_w(NIM_ADD, &nid));
        // Duplicate NIM_ADD must fail (traynot.cpp line 3683).
        assert!(!tray.shell_notify_icon_w(NIM_ADD, &nid));
        assert_eq!(tray.icons().len(), 1);
        assert_eq!(tray.icons()[0].version, NotifyIconVersion::Legacy);

        // NIM_SETVERSION to XP v3 and Vista/7+ v4.
        let mut ver = NotifyIconDataW::new(0x1001, 1);
        ver.timeout_or_version = NOTIFYICON_VERSION;
        assert!(tray.shell_notify_icon_w(NIM_SETVERSION, &ver));
        assert_eq!(tray.icons()[0].version, NotifyIconVersion::Version3Xp);

        ver.timeout_or_version = NOTIFYICON_VERSION_4;
        assert!(tray.shell_notify_icon_w(NIM_SETVERSION, &ver));
        assert_eq!(tray.icons()[0].version, NotifyIconVersion::Version4Vista);

        // Invalid version rejected.
        ver.timeout_or_version = 99;
        assert!(!tray.shell_notify_icon_w(NIM_SETVERSION, &ver));

        // v4 click packs anchor (x,y) into wParam and (uID, event) into lParam.
        assert!(tray.click_icon(0x1001, 1, 1200, 740, false, false));
        let cbs = tray.drain_callbacks();
        assert_eq!(cbs.len(), 2);
        assert_eq!(cbs[0].wparam, (740u64 << 16) | 1200u64);
        assert_eq!(cbs[0].lparam, (1u64 << 16) | u64::from(WM_LBUTTONUP));
        assert_eq!(cbs[1].lparam, (1u64 << 16) | u64::from(NIN_SELECT));

        // Invalid dwStateMask rejected (NIS_VALIDMASK).
        let mut bad_state = NotifyIconDataW::new(0x1001, 1);
        bad_state.flags = NIF_STATE;
        bad_state.state = 0x80;
        bad_state.state_mask = 0x80;
        assert!(!tray.shell_notify_icon_w(NIM_MODIFY, &bad_state));

        // NIS_HIDDEN hides icon from visible list.
        let mut hide = NotifyIconDataW::new(0x1001, 1);
        hide.flags = NIF_STATE;
        hide.state = NIS_HIDDEN;
        hide.state_mask = NIS_HIDDEN;
        assert!(tray.shell_notify_icon_w(NIM_MODIFY, &hide));
        assert!(tray.visible_tray_icons().is_empty());

        // NIM_SETFOCUS falls back to clock when no visible icons remain.
        let focus = NotifyIconDataW::new(0x1001, 1);
        assert!(tray.shell_notify_icon_w(NIM_SETFOCUS, &focus));
        assert!(tray.is_clock_focused());

        // NIM_DELETE removes icon.
        assert!(tray.shell_notify_icon_w(NIM_DELETE, &focus));
        assert!(tray.icons().is_empty());
        assert!(!tray.shell_notify_icon_w(NIM_DELETE, &focus));
    }

    #[test]
    fn tray_balloon_queue_timeout_clamping_and_click_events() {
        let mut tray = TrayNotificationArea::new(TrayEra::XpLuna);

        for (hwnd, uid) in [(0x2001, 1), (0x2002, 2)] {
            let mut add = NotifyIconDataW::new(hwnd, uid);
            add.flags = NIF_MESSAGE | NIF_ICON;
            add.callback_message = WM_USER + 50;
            add.hicon = hwnd;
            assert!(tray.shell_notify_icon_w(NIM_ADD, &add));
        }

        // Balloon 1 requests 2s timeout -> clamped to 10s minimum.
        let mut b1 = NotifyIconDataW::new(0x2001, 1);
        b1.flags = NIF_INFO;
        b1.info_title = "Updates Ready".to_string();
        b1.info = "Click here to install updates.".to_string();
        b1.info_flags = NIIF_INFO;
        b1.timeout_or_version = 2_000;
        assert!(tray.shell_notify_icon_w(NIM_MODIFY, &b1));
        assert_eq!(tray.active_balloon().unwrap().timeout_ms, 10_000);
        assert_eq!(tray.active_balloon().unwrap().icon, BalloonIcon::Info);

        let cbs = tray.drain_callbacks();
        assert_eq!(cbs.len(), 1);
        assert_eq!(cbs[0].lparam, u64::from(NIN_BALLOONSHOW));

        // Balloon 2 from another icon queues up, timeout 60s clamped to 30s.
        let mut b2 = NotifyIconDataW::new(0x2002, 2);
        b2.flags = NIF_INFO;
        b2.info_title = "Low Disk Space".to_string();
        b2.info = "Drive C: is almost full.".to_string();
        b2.info_flags = NIIF_WARNING | NIIF_NOSOUND;
        b2.timeout_or_version = 60_000;
        assert!(tray.shell_notify_icon_w(NIM_MODIFY, &b2));
        assert_eq!(tray.queued_balloon_count(), 1);

        // Left-clicking active balloon fires NIN_BALLOONUSERCLICK and starts 10s wait.
        assert!(tray.click_balloon(false));
        assert!(tray.active_balloon().is_none());
        let cbs = tray.drain_callbacks();
        assert_eq!(cbs[0].lparam, u64::from(NIN_BALLOONUSERCLICK));

        // After 5s wait, queued balloon still waiting; after another 5s, it appears.
        tray.tick_ms(5_000);
        assert!(tray.active_balloon().is_none());
        tray.tick_ms(5_000);
        let active2 = tray.active_balloon().unwrap();
        assert_eq!(active2.hwnd, 0x2002);
        assert_eq!(active2.timeout_ms, 30_000);
        assert_eq!(active2.icon, BalloonIcon::Warning);
        assert!(active2.no_sound);

        // Empty NIF_INFO hides active balloon with NIN_BALLOONHIDE.
        let mut hide_b2 = NotifyIconDataW::new(0x2002, 2);
        hide_b2.flags = NIF_INFO;
        hide_b2.info = String::new();
        assert!(tray.shell_notify_icon_w(NIM_MODIFY, &hide_b2));
        assert!(tray.active_balloon().is_none());
        let cbs = tray.drain_callbacks();
        assert_eq!(cbs.last().unwrap().lparam, u64::from(NIN_BALLOONHIDE));
    }

    #[test]
    fn tray_chevron_xp_and_win7_overflow_behavior() {
        // XP requires >= 2 demoted icons for `<` chevron (traynot.cpp MIN_DEMOTED_ITEMS_THRESHOLD).
        let mut xp = TrayNotificationArea::new(TrayEra::XpLuna);
        for uid in 1..=3 {
            let mut nid = NotifyIconDataW::new(0x3000, uid);
            nid.flags = NIF_ICON;
            nid.hicon = u64::from(uid);
            assert!(xp.shell_notify_icon_w(NIM_ADD, &nid));
        }
        xp.set_icon_visibility(0x3000, 1, TrayIconVisibility::HideWhenInactive);
        assert!(!xp.has_chevron());
        xp.set_icon_visibility(0x3000, 2, TrayIconVisibility::HideWhenInactive);
        assert!(xp.has_chevron());
        assert_eq!(xp.chevron_glyph(), "<");
        assert_eq!(xp.visible_tray_icons().len(), 1);
        assert_eq!(xp.overflow_icons().len(), 2);

        // Expanding XP chevron slides demoted icons inline and flips glyph to `>`.
        assert!(xp.toggle_chevron());
        assert_eq!(xp.chevron_glyph(), ">");
        assert_eq!(xp.visible_tray_icons().len(), 3);

        // Win 7/10/11 shows `^` drawer with >= 1 demoted icon.
        let mut win7 = TrayNotificationArea::new(TrayEra::Win7Aero);
        let mut nid = NotifyIconDataW::new(0x4000, 1);
        nid.flags = NIF_ICON;
        nid.hicon = 1;
        assert!(win7.shell_notify_icon_w(NIM_ADD, &nid));
        win7.set_icon_visibility(0x4000, 1, TrayIconVisibility::AlwaysHide);
        assert!(win7.has_chevron());
        assert_eq!(win7.chevron_glyph(), "^");
        assert!(win7.visible_tray_icons().is_empty());
        assert_eq!(win7.overflow_icons().len(), 1);
    }

    #[test]
    fn volume_flyout_era_metrics_mixer_and_peaks() {
        let xp_vol = VolumeFlyoutEngine::new(TrayEra::XpLuna);
        let xp_m = xp_vol.layout_metrics();
        assert_eq!(xp_m.orientation, VolumeSliderOrientation::Vertical);
        assert!(xp_m.has_mute_checkbox);
        assert!(!xp_m.has_mixer_link);

        let mut w7_vol = VolumeFlyoutEngine::new(TrayEra::Win7Aero);
        let w7_m = w7_vol.layout_metrics();
        assert_eq!(w7_m.orientation, VolumeSliderOrientation::Vertical);
        assert!(w7_m.has_mixer_link);
        assert!(w7_m.has_glass_chrome);

        let mut w10_vol = VolumeFlyoutEngine::new(TrayEra::Win10Fluent);
        let w10_m = w10_vol.layout_metrics();
        assert_eq!(w10_m.orientation, VolumeSliderOrientation::Horizontal);
        assert!(w10_m.has_device_selector);
        assert!(w10_vol.select_output_device(2));
        assert!(w10_vol.active_device().unwrap().name.contains("Headphones"));

        // Per-app sessions & peak meter scaling.
        assert_eq!(w7_vol.sessions().len(), 4);
        w7_vol.set_master_volume(50);
        assert!(w7_vol.set_session_volume(3, 80)); // Windows Media Player
        assert_eq!(w7_vol.effective_session_volume(3), Some(40));
        assert!(w7_vol.set_session_peak(3, 100));
        assert_eq!(w7_vol.master_peak_level(), 40);

        // Mute silences effective volume and peak meter.
        assert!(w7_vol.toggle_master_mute());
        assert_eq!(w7_vol.effective_session_volume(3), Some(0));
        assert_eq!(w7_vol.master_peak_level(), 0);
        assert_eq!(w7_vol.tray_icon_wave_level(), 0);
    }

    #[test]
    fn network_flyout_ethernet_wifi_and_airplane_mode() {
        let mut net = NetworkFlyoutEngine::new(TrayEra::Win10Fluent);
        assert!(net.ethernet().connected);
        assert_eq!(net.status_summary(), "Internet access");
        assert_eq!(net.settings_link_label(), "Network & Internet settings");
        assert_eq!(
            net.trigger_network_settings(),
            NetworkSettingsAction::OpenNetworkAndInternetSettings
        );

        // WPA2 rejects short passphrase, accepts >= 8 chars and steps handshake.
        assert!(!net.begin_wifi_connect("HomeWiFi-5G", Some("short")));
        assert!(net.begin_wifi_connect("HomeWiFi-5G", Some("correcthorse")));
        assert_eq!(
            net.advance_wifi_handshake("HomeWiFi-5G"),
            Some(WifiConnectionState::ObtainingIp)
        );
        assert_eq!(
            net.advance_wifi_handshake("HomeWiFi-5G"),
            Some(WifiConnectionState::Connected)
        );
        assert_eq!(net.connected_wifi().unwrap().ssid, "HomeWiFi-5G");

        // Airplane mode disconnects Wi-Fi and disables radio.
        assert!(net.set_airplane_mode(true));
        assert!(!net.is_wifi_enabled());
        assert!(net.connected_wifi().is_none());
        net.set_ethernet_connected(false, false);
        assert_eq!(net.status_summary(), "Airplane mode");

        // Turning Airplane mode off restores Wi-Fi enabled state.
        assert!(net.set_airplane_mode(false));
        assert!(net.is_wifi_enabled());

        // Win 7 opens Network and Sharing Center and has no Airplane mode.
        let mut w7_net = NetworkFlyoutEngine::new(TrayEra::Win7Aero);
        assert_eq!(w7_net.ethernet().interface_name, "Local Area Connection");
        assert!(!w7_net.set_airplane_mode(true));
        assert_eq!(
            w7_net.trigger_network_settings(),
            NetworkSettingsAction::OpenNetworkAndSharingCenter
        );
    }

    #[test]
    fn clock_calendar_grid_navigation_analog_angles_and_rollover() {
        let today = CalendarDate::new(2026, 12, 13).unwrap();
        let time = ClockTime::new(15, 30, 0); // 03:30:00 PM
        let mut clock = ClockCalendarFlyout::new(TrayEra::Win7Aero, today, time);

        assert!(clock.has_analog_clock());
        assert_eq!(clock.month_header_label(), "December 2026");
        assert_eq!(clock.formatted_time(), "03:30:00 PM");
        assert_eq!(
            clock.settings_link_label(),
            "Change date and time settings..."
        );

        // Analog clock angles at 03:30:00: hour = 105 deg, minute = 180 deg, second = 0 deg.
        let angles = clock.analog_clock_angles();
        assert!((angles.hour_deg - 105.0).abs() < 0.01);
        assert!((angles.minute_deg - 180.0).abs() < 0.01);
        assert!((angles.second_deg - 0.0).abs() < 0.01);

        // Calendar grid is always 42 cells with today & selected highlighted.
        let grid = clock.calendar_grid();
        assert_eq!(grid.len(), 42);
        let today_cells: Vec<_> = grid.iter().filter(|c| c.is_today).collect();
        assert_eq!(today_cells.len(), 1);
        assert_eq!(today_cells[0].date, today);
        assert!(today_cells[0].is_selected);

        // Month navigation crosses year boundary cleanly.
        clock.next_month();
        assert_eq!(clock.month_header_label(), "January 2027");
        clock.prev_month();
        assert_eq!(clock.month_header_label(), "December 2026");

        // Tick across midnight rolls date to 2026-12-14.
        clock.tick_seconds(9 * 3600); // 15:30 + 9h = 00:30 next day
        assert_eq!(clock.today(), CalendarDate::new(2026, 12, 14).unwrap());
        assert_eq!(clock.formatted_time(), "12:30:00 AM");
    }

    #[test]
    fn action_center_notifications_quick_actions_and_coordinator() {
        let mut ac = ActionCenterFlyout::new(TrayEra::Win10Fluent);
        assert_eq!(ac.quick_actions().len(), 8);

        let id1 = ac
            .push_notification("Mail", "New Message", "Hello from Windows 10", "10:15 AM")
            .unwrap();
        let _id2 = ac
            .push_notification("Security", "Scan complete", "No threats found", "10:20 AM")
            .unwrap();
        assert_eq!(ac.unread_count(), 2);
        assert!(ac.dismiss_notification(id1));
        assert_eq!(ac.unread_count(), 1);

        // Cycling Focus Assist to AlarmsOnly suppresses new notifications.
        ac.toggle_quick_action(QuickActionId::FocusAssist); // PriorityOnly
        assert_eq!(ac.focus_assist_mode(), FocusAssistMode::PriorityOnly);
        ac.toggle_quick_action(QuickActionId::FocusAssist); // AlarmsOnly
        assert_eq!(ac.focus_assist_mode(), FocusAssistMode::AlarmsOnly);
        assert!(ac
            .push_notification("Mail", "Suppressed", "Quiet hours", "10:25 AM")
            .is_none());

        assert_eq!(ac.clear_all_notifications(), 1);
        assert_eq!(ac.unread_count(), 0);

        // Brightness & volume sliders clamp to 0..=100.
        ac.set_brightness(150);
        assert_eq!(ac.brightness(), 100);

        // Coordinator enforces mutual exclusion across flyouts and syncs Airplane mode.
        let mut ctrl = TaskbarSystemTrayController::new(
            TrayEra::Win11Mica,
            CalendarDate::new(2026, 12, 13).unwrap(),
            ClockTime::new(12, 0, 0),
        );
        assert_eq!(
            ctrl.toggle_flyout(ActiveTrayFlyout::Volume),
            Some(ActiveTrayFlyout::Volume)
        );
        assert!(ctrl.volume.is_open());

        assert_eq!(
            ctrl.toggle_flyout(ActiveTrayFlyout::ClockCalendar),
            Some(ActiveTrayFlyout::ClockCalendar)
        );
        assert!(!ctrl.volume.is_open());
        assert!(ctrl.clock.is_open());

        ctrl.set_synced_volume(42);
        assert_eq!(ctrl.volume.master_volume(), 42);
        assert_eq!(ctrl.action_center.volume(), 42);

        assert!(ctrl.toggle_synced_airplane_mode());
        assert!(ctrl.network.is_airplane_mode());
        assert!(!ctrl.action_center.quick_action(QuickActionId::WiFi).unwrap().active);
    }
}
