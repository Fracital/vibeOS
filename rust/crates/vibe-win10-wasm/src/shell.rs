//! Windows 10 (build 14354) modern shell geometry, Aero Snap zones,
//! AppX/UWP AUMID validation, Package Family Name hashing, and app classification.

use crate::dwm::scale_px;
use crate::kernel::rtl_hash_ci;

// Aero Snap zone constants
pub const SNAP_LEFT: u32 = 1;
pub const SNAP_RIGHT: u32 = 2;
pub const SNAP_TOP_LEFT: u32 = 3;
pub const SNAP_TOP_RIGHT: u32 = 4;
pub const SNAP_BOTTOM_LEFT: u32 = 5;
pub const SNAP_BOTTOM_RIGHT: u32 = 6;
pub const SNAP_MAXIMIZE: u32 = 7;

// Shell app categories
pub const APP_CAT_UNKNOWN: u32 = 0;
pub const APP_CAT_SHELL: u32 = 1;
pub const APP_CAT_BROWSER: u32 = 2;
pub const APP_CAT_UWP_HOST: u32 = 3;
pub const APP_CAT_SYSTEM_UI: u32 = 4;
pub const APP_CAT_CONSOLE: u32 = 5;

#[inline]
pub const fn taskbar_height(dpi: u32) -> i32 {
    scale_px(40, dpi)
}

#[derive(Copy, Clone)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// Compute Aero Snap window rectangle inside the work area above the taskbar.
pub const fn snap_rect(zone: u32, screen_w: i32, screen_h: i32, dpi: u32) -> Rect {
    let tb = taskbar_height(dpi);
    let work_h = if screen_h > tb { screen_h - tb } else { screen_h };
    let half_w = screen_w / 2;
    let half_h = work_h / 2;
    match zone {
        SNAP_LEFT => Rect { x: 0, y: 0, w: half_w, h: work_h },
        SNAP_RIGHT => Rect { x: half_w, y: 0, w: screen_w - half_w, h: work_h },
        SNAP_TOP_LEFT => Rect { x: 0, y: 0, w: half_w, h: half_h },
        SNAP_TOP_RIGHT => Rect { x: half_w, y: 0, w: screen_w - half_w, h: half_h },
        SNAP_BOTTOM_LEFT => Rect { x: 0, y: half_h, w: half_w, h: work_h - half_h },
        SNAP_BOTTOM_RIGHT => Rect { x: half_w, y: half_h, w: screen_w - half_w, h: work_h - half_h },
        SNAP_MAXIMIZE => Rect { x: 0, y: 0, w: screen_w, h: work_h },
        _ => Rect { x: 0, y: 0, w: 0, h: 0 },
    }
}

/// Validate a Windows 10 AppUserModelID (`<PackageFamilyName>!<AppId>`).
/// Requires a single `!`, non-empty segments, and valid identifier characters.
pub fn validate_aumid(bytes: &[u8]) -> bool {
    if bytes.len() < 3 || bytes.len() > 256 {
        return false;
    }
    let mut bang_pos: Option<usize> = None;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'!' {
            if bang_pos.is_some() {
                return false;
            }
            bang_pos = Some(i);
            continue;
        }
        let ok = b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-';
        if !ok {
            return false;
        }
    }
    match bang_pos {
        Some(p) => p > 0 && p + 1 < bytes.len(),
        None => false,
    }
}

/// Case-insensitive FNV-1a hash of the Package Family Name prefix (before `!`).
pub fn pfn_hash(bytes: &[u8]) -> u32 {
    let end = bytes.iter().position(|&b| b == b'!').unwrap_or(bytes.len());
    rtl_hash_ci(&bytes[..end])
}

#[inline]
fn eq_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        let ca = if a[i].is_ascii_uppercase() { a[i] + 32 } else { a[i] };
        let cb = if b[i].is_ascii_uppercase() { b[i] + 32 } else { b[i] };
        if ca != cb {
            return false;
        }
    }
    true
}

/// Classify a Windows 10 executable basename (case-insensitive).
pub fn classify_app(name: &[u8]) -> u32 {
    if eq_ci(name, b"explorer.exe")
        || eq_ci(name, b"shellexperiencehost.exe")
        || eq_ci(name, b"startmenuexperiencehost.exe")
        || eq_ci(name, b"searchui.exe")
    {
        APP_CAT_SHELL
    } else if eq_ci(name, b"msedge.exe")
        || eq_ci(name, b"microsoftedge.exe")
        || eq_ci(name, b"iexplore.exe")
    {
        APP_CAT_BROWSER
    } else if eq_ci(name, b"applicationframehost.exe")
        || eq_ci(name, b"wwahost.exe")
        || eq_ci(name, b"runtimebroker.exe")
    {
        APP_CAT_UWP_HOST
    } else if eq_ci(name, b"systemsettings.exe")
        || eq_ci(name, b"taskmgr.exe")
        || eq_ci(name, b"dwm.exe")
        || eq_ci(name, b"lockapp.exe")
    {
        APP_CAT_SYSTEM_UI
    } else if eq_ci(name, b"cmd.exe")
        || eq_ci(name, b"powershell.exe")
        || eq_ci(name, b"conhost.exe")
    {
        APP_CAT_CONSOLE
    } else {
        APP_CAT_UNKNOWN
    }
}
