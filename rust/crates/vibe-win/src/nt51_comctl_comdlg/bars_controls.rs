//! NT 5.1 `comctl32` bar and common controls:
//! `ToolBarControl` (`toolbar.cpp`), `ReBarControl` (`rebar.cpp`),
//! `StatusBarControl` (`status.c`), `ProgressBarControl` (`progress.c`),
//! `TrackBarControl` (`trackbar.c`), `HeaderControl` (`header.c`),
//! and `TabControl` (`tab.c`).
//!
//! Compatible with `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use super::{Point, Rect};

pub const WM_USER: u32 = 0x0400;

// ============================================================================
// ToolBarControl (toolbar.cpp / commctrl.h)
// ============================================================================

pub const TB_ENABLEBUTTON: u32 = WM_USER + 1;
pub const TB_CHECKBUTTON: u32 = WM_USER + 2;
pub const TB_PRESSBUTTON: u32 = WM_USER + 3;
pub const TB_HIDEBUTTON: u32 = WM_USER + 4;
pub const TB_ISBUTTONENABLED: u32 = WM_USER + 9;
pub const TB_ISBUTTONCHECKED: u32 = WM_USER + 10;
pub const TB_ISBUTTONPRESSED: u32 = WM_USER + 11;
pub const TB_ISBUTTONHIDDEN: u32 = WM_USER + 12;
pub const TB_SETSTATE: u32 = WM_USER + 17;
pub const TB_GETSTATE: u32 = WM_USER + 18;
pub const TB_ADDBUTTONSA: u32 = WM_USER + 20;
pub const TB_DELETEBUTTON: u32 = WM_USER + 22;
pub const TB_BUTTONCOUNT: u32 = WM_USER + 24;
pub const TB_ADDBUTTONSW: u32 = WM_USER + 68;
pub const TB_ADDBUTTONS: u32 = TB_ADDBUTTONSW;

pub const TBSTATE_CHECKED: u8 = 0x01;
pub const TBSTATE_PRESSED: u8 = 0x02;
pub const TBSTATE_ENABLED: u8 = 0x04;
pub const TBSTATE_HIDDEN: u8 = 0x08;
pub const TBSTATE_INDETERMINATE: u8 = 0x10;
pub const TBSTATE_WRAP: u8 = 0x20;
pub const TBSTATE_ELLIPSES: u8 = 0x40;
pub const TBSTATE_MARKED: u8 = 0x80;

pub const BTNS_BUTTON: u8 = 0x00;
pub const BTNS_SEP: u8 = 0x01;
pub const BTNS_CHECK: u8 = 0x02;
pub const BTNS_GROUP: u8 = 0x04;
pub const BTNS_CHECKGROUP: u8 = BTNS_GROUP | BTNS_CHECK;
pub const BTNS_DROPDOWN: u8 = 0x08;
pub const BTNS_AUTOSIZE: u8 = 0x10;

pub const TBSTYLE_TOOLTIPS: u32 = 0x0100;
pub const TBSTYLE_WRAPABLE: u32 = 0x0200;
pub const TBSTYLE_FLAT: u32 = 0x0800;
pub const TBSTYLE_LIST: u32 = 0x1000;
pub const TBSTYLE_TRANSPARENT: u32 = 0x8000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TbButton {
    pub bitmap: i32,
    pub command_id: i32,
    pub state: u8,
    pub style: u8,
    pub text: String,
    pub lparam: isize,
    pub custom_width: Option<i32>,
}

impl TbButton {
    pub fn button(command_id: i32, bitmap: i32, text: impl Into<String>) -> Self {
        Self {
            bitmap,
            command_id,
            state: TBSTATE_ENABLED,
            style: BTNS_BUTTON,
            text: text.into(),
            lparam: 0,
            custom_width: None,
        }
    }

    pub fn separator(width: i32) -> Self {
        Self {
            bitmap: width,
            command_id: 0,
            state: 0,
            style: BTNS_SEP,
            text: String::new(),
            lparam: 0,
            custom_width: Some(width.max(4)),
        }
    }
}

/// NT 5.1 ToolBar control (`ToolbarWindow32`).
#[derive(Debug, Clone)]
pub struct ToolBarControl {
    pub style: u32,
    pub button_width: i32,
    pub button_height: i32,
    pub separator_width: i32,
    buttons: Vec<TbButton>,
}

impl ToolBarControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            button_width: 24,
            button_height: 22,
            separator_width: 8,
            buttons: Vec::new(),
        }
    }

    /// `TB_ADDBUTTONS`
    pub fn add_buttons(&mut self, buttons: &[TbButton]) -> bool {
        self.buttons.extend(buttons.iter().cloned());
        true
    }

    /// `TB_DELETEBUTTON`
    pub fn delete_button(&mut self, index: usize) -> bool {
        if index >= self.buttons.len() {
            return false;
        }
        self.buttons.remove(index);
        true
    }

    /// `TB_BUTTONCOUNT`
    pub fn button_count(&self) -> usize {
        self.buttons.len()
    }

    pub fn buttons(&self) -> &[TbButton] {
        &self.buttons
    }

    fn find_by_command(&self, command_id: i32) -> Option<usize> {
        self.buttons
            .iter()
            .position(|b| (b.style & BTNS_SEP) == 0 && b.command_id == command_id)
    }

    /// `TB_ENABLEBUTTON`
    pub fn enable_button(&mut self, command_id: i32, enable: bool) -> bool {
        let Some(idx) = self.find_by_command(command_id) else {
            return false;
        };
        if enable {
            self.buttons[idx].state |= TBSTATE_ENABLED;
        } else {
            self.buttons[idx].state &= !TBSTATE_ENABLED;
        }
        true
    }

    /// `TB_CHECKBUTTON` (enforces mutual exclusion within contiguous `BTNS_CHECKGROUP` runs).
    pub fn check_button(&mut self, command_id: i32, check: bool) -> bool {
        let Some(idx) = self.find_by_command(command_id) else {
            return false;
        };
        let is_group = (self.buttons[idx].style & BTNS_CHECKGROUP) == BTNS_CHECKGROUP;
        if check && is_group {
            // Clear checked state in contiguous BTNS_GROUP siblings before and after idx.
            let mut i = idx;
            while i > 0 {
                i -= 1;
                if (self.buttons[i].style & BTNS_GROUP) != 0 {
                    self.buttons[i].state &= !TBSTATE_CHECKED;
                } else {
                    break;
                }
            }
            let mut j = idx + 1;
            while j < self.buttons.len() {
                if (self.buttons[j].style & BTNS_GROUP) != 0 {
                    self.buttons[j].state &= !TBSTATE_CHECKED;
                    j += 1;
                } else {
                    break;
                }
            }
        }
        if check {
            self.buttons[idx].state |= TBSTATE_CHECKED;
        } else {
            self.buttons[idx].state &= !TBSTATE_CHECKED;
        }
        true
    }

    /// `TB_PRESSBUTTON`
    pub fn press_button(&mut self, command_id: i32, press: bool) -> bool {
        let Some(idx) = self.find_by_command(command_id) else {
            return false;
        };
        if press {
            self.buttons[idx].state |= TBSTATE_PRESSED;
        } else {
            self.buttons[idx].state &= !TBSTATE_PRESSED;
        }
        true
    }

    /// `TB_HIDEBUTTON`
    pub fn hide_button(&mut self, command_id: i32, hide: bool) -> bool {
        let Some(idx) = self.find_by_command(command_id) else {
            return false;
        };
        if hide {
            self.buttons[idx].state |= TBSTATE_HIDDEN;
        } else {
            self.buttons[idx].state &= !TBSTATE_HIDDEN;
        }
        true
    }

    pub fn get_state(&self, command_id: i32) -> Option<u8> {
        self.find_by_command(command_id)
            .map(|i| self.buttons[i].state)
    }

    pub fn is_button_enabled(&self, command_id: i32) -> bool {
        self.get_state(command_id)
            .map(|s| (s & TBSTATE_ENABLED) != 0)
            .unwrap_or(false)
    }

    pub fn is_button_checked(&self, command_id: i32) -> bool {
        self.get_state(command_id)
            .map(|s| (s & TBSTATE_CHECKED) != 0)
            .unwrap_or(false)
    }

    /// Computes rects for all visible buttons in toolbar client coordinates.
    pub fn button_rects(&self) -> Vec<(usize, Rect)> {
        let mut out = Vec::new();
        let mut x = 0i32;
        let mut y = 0i32;
        for (i, b) in self.buttons.iter().enumerate() {
            if (b.state & TBSTATE_HIDDEN) != 0 {
                continue;
            }
            let w = if (b.style & BTNS_SEP) != 0 {
                b.custom_width.unwrap_or(self.separator_width)
            } else if let Some(cw) = b.custom_width {
                cw
            } else if (b.style & BTNS_AUTOSIZE) != 0 && !b.text.is_empty() {
                self.button_width + (b.text.len() as i32) * 7 + 8
            } else {
                self.button_width + if (b.style & BTNS_DROPDOWN) != 0 { 12 } else { 0 }
            };
            out.push((i, Rect::new(x, y, x + w, y + self.button_height)));
            if (b.state & TBSTATE_WRAP) != 0 {
                x = 0;
                y += self.button_height;
            } else {
                x += w;
            }
        }
        out
    }

    pub fn hit_test(&self, pt: Point) -> Option<i32> {
        for (idx, rc) in self.button_rects() {
            if rc.contains_point(pt) {
                let b = &self.buttons[idx];
                if (b.style & BTNS_SEP) == 0 {
                    return Some(b.command_id);
                }
            }
        }
        None
    }
}

// ============================================================================
// ReBarControl (rebar.cpp / commctrl.h)
// ============================================================================

pub const RB_INSERTBANDA: u32 = WM_USER + 1;
pub const RB_DELETEBAND: u32 = WM_USER + 2;
pub const RB_INSERTBANDW: u32 = WM_USER + 10;
pub const RB_INSERTBAND: u32 = RB_INSERTBANDW;
pub const RB_GETBANDCOUNT: u32 = WM_USER + 12;
pub const RB_GETROWCOUNT: u32 = WM_USER + 13;
pub const RB_GETBARHEIGHT: u32 = WM_USER + 27;
pub const RB_PUSHCHEVRON: u32 = WM_USER + 43;

pub const RBS_TOOLTIPS: u32 = 0x0100;
pub const RBS_VARHEIGHT: u32 = 0x0200;
pub const RBS_BANDBORDERS: u32 = 0x0400;
pub const RBS_FIXEDORDER: u32 = 0x0800;
pub const RBS_AUTOSIZE: u32 = 0x2000;
pub const RBS_VERTICALGRIPPER: u32 = 0x4000;
pub const RBS_DBLCLKTOGGLE: u32 = 0x8000;

pub const RBBS_BREAK: u32 = 0x0001;
pub const RBBS_FIXEDSIZE: u32 = 0x0002;
pub const RBBS_CHILDEDGE: u32 = 0x0004;
pub const RBBS_HIDDEN: u32 = 0x0008;
pub const RBBS_GRIPPERALWAYS: u32 = 0x0080;
pub const RBBS_NOGRIPPER: u32 = 0x0100;
pub const RBBS_USECHEVRON: u32 = 0x0200;
pub const RBBS_HIDETITLE: u32 = 0x0400;

pub const RBHT_NOWHERE: u32 = 0x0001;
pub const RBHT_CAPTION: u32 = 0x0002;
pub const RBHT_CLIENT: u32 = 0x0003;
pub const RBHT_GRABBER: u32 = 0x0004;
pub const RBHT_CHEVRON: u32 = 0x0008;

pub const REBAR_GRIPPER_WIDTH: i32 = 9;
pub const REBAR_CHEVRON_WIDTH: i32 = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReBarBand {
    pub style: u32,
    pub text: String,
    pub id: u32,
    pub child_id: u32,
    pub min_width: i32,
    pub min_height: i32,
    pub width: i32,
    pub ideal_size: i32,
    pub lparam: isize,
}

impl ReBarBand {
    pub fn new(id: u32, text: impl Into<String>, width: i32, min_height: i32) -> Self {
        Self {
            style: RBBS_GRIPPERALWAYS | RBBS_USECHEVRON,
            text: text.into(),
            id,
            child_id: 0,
            min_width: 40,
            min_height: min_height.max(16),
            width: width.max(40),
            ideal_size: width.max(40),
            lparam: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReBarBandLayout {
    pub band_index: usize,
    pub row: usize,
    pub rect: Rect,
    pub gripper_rect: Option<Rect>,
    pub caption_rect: Rect,
    pub child_rect: Rect,
    pub chevron_rect: Option<Rect>,
    pub chevron_visible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReBarHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub band: Option<usize>,
}

/// NT 5.1 ReBar control (`ReBarWindow32`) with grippers and chevrons.
#[derive(Debug, Clone)]
pub struct ReBarControl {
    pub style: u32,
    bands: Vec<ReBarBand>,
    chevron_pushed_band: Option<usize>,
}

impl ReBarControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            bands: Vec::new(),
            chevron_pushed_band: None,
        }
    }

    /// `RB_INSERTBAND`
    pub fn insert_band(&mut self, index: Option<usize>, band: ReBarBand) -> usize {
        let idx = index.map(|i| i.min(self.bands.len())).unwrap_or(self.bands.len());
        self.bands.insert(idx, band);
        idx
    }

    /// `RB_DELETEBAND`
    pub fn delete_band(&mut self, index: usize) -> bool {
        if index >= self.bands.len() {
            return false;
        }
        self.bands.remove(index);
        if self.chevron_pushed_band == Some(index) {
            self.chevron_pushed_band = None;
        }
        true
    }

    pub fn band_count(&self) -> usize {
        self.bands.len()
    }

    pub fn bands(&self) -> &[ReBarBand] {
        &self.bands
    }

    pub fn push_chevron(&mut self, band_index: usize) -> bool {
        if band_index < self.bands.len() {
            self.chevron_pushed_band = Some(band_index);
            true
        } else {
            false
        }
    }

    pub fn chevron_pushed_band(&self) -> Option<usize> {
        self.chevron_pushed_band
    }

    /// Computes multi-row ReBar band layout including grippers and overflow chevrons.
    pub fn layout(&self, bar_width: i32) -> Vec<ReBarBandLayout> {
        let mut layouts = Vec::new();
        let visible_indices: Vec<usize> = self
            .bands
            .iter()
            .enumerate()
            .filter_map(|(i, b)| if (b.style & RBBS_HIDDEN) == 0 { Some(i) } else { None })
            .collect();
        let multiple_bands = visible_indices.len() > 1;

        // Group bands into rows based on RBBS_BREAK and overflow.
        let mut rows: Vec<Vec<usize>> = Vec::new();
        let mut cur_row: Vec<usize> = Vec::new();
        let mut cur_x = 0i32;

        for &idx in &visible_indices {
            let b = &self.bands[idx];
            let force_break = (b.style & RBBS_BREAK) != 0 && !cur_row.is_empty();
            let overflow = !cur_row.is_empty() && (cur_x + b.min_width > bar_width);
            if force_break || overflow {
                rows.push(cur_row);
                cur_row = Vec::new();
                cur_x = 0;
            }
            cur_row.push(idx);
            cur_x += b.width.max(b.min_width);
        }
        if !cur_row.is_empty() {
            rows.push(cur_row);
        }

        let mut y = 0i32;
        for (row_idx, row_bands) in rows.iter().enumerate() {
            let row_h = row_bands
                .iter()
                .map(|&i| self.bands[i].min_height)
                .max()
                .unwrap_or(24);
            let mut x = 0i32;
            let count = row_bands.len();
            for (pos, &band_idx) in row_bands.iter().enumerate() {
                let b = &self.bands[band_idx];
                let remaining = (bar_width - x).max(b.min_width);
                let band_w = if pos + 1 == count {
                    remaining
                } else {
                    b.width.max(b.min_width).min(remaining)
                };
                let rect = Rect::new(x, y, x + band_w, y + row_h);

                let has_gripper = (b.style & RBBS_NOGRIPPER) == 0
                    && ((b.style & RBBS_GRIPPERALWAYS) != 0
                        || (multiple_bands && (b.style & RBBS_FIXEDSIZE) == 0));
                let mut cx = x;
                let gripper_rect = if has_gripper {
                    let gr = Rect::new(cx, y + 2, cx + REBAR_GRIPPER_WIDTH, y + row_h - 2);
                    cx += REBAR_GRIPPER_WIDTH;
                    Some(gr)
                } else {
                    None
                };

                let title_w = if (b.style & RBBS_HIDETITLE) != 0 || b.text.is_empty() {
                    0
                } else {
                    (b.text.len() as i32) * 7 + 8
                };
                let caption_rect = Rect::new(cx, y, (cx + title_w).min(rect.right), y + row_h);
                cx = caption_rect.right;

                let avail_child_w = (rect.right - cx).max(0);
                let chevron_visible =
                    (b.style & RBBS_USECHEVRON) != 0 && avail_child_w < b.ideal_size;
                let (child_right, chevron_rect) = if chevron_visible && rect.right - cx >= REBAR_CHEVRON_WIDTH {
                    let cr = Rect::new(rect.right - REBAR_CHEVRON_WIDTH, y, rect.right, y + row_h);
                    (cr.left, Some(cr))
                } else {
                    (rect.right, None)
                };
                let child_rect = Rect::new(cx, y, child_right.max(cx), y + row_h);

                layouts.push(ReBarBandLayout {
                    band_index: band_idx,
                    row: row_idx,
                    rect,
                    gripper_rect,
                    caption_rect,
                    child_rect,
                    chevron_rect,
                    chevron_visible,
                });
                x += band_w;
            }
            y += row_h + if (self.style & RBS_BANDBORDERS) != 0 { 2 } else { 0 };
        }
        layouts
    }

    pub fn row_count(&self, bar_width: i32) -> usize {
        self.layout(bar_width)
            .iter()
            .map(|l| l.row + 1)
            .max()
            .unwrap_or(0)
    }

    pub fn bar_height(&self, bar_width: i32) -> i32 {
        self.layout(bar_width)
            .iter()
            .map(|l| l.rect.bottom)
            .max()
            .unwrap_or(0)
    }

    pub fn hit_test(&self, bar_width: i32, pt: Point) -> ReBarHitTestInfo {
        for l in self.layout(bar_width) {
            if !l.rect.contains_point(pt) {
                continue;
            }
            if let Some(gr) = l.gripper_rect {
                if gr.contains_point(pt) {
                    return ReBarHitTestInfo {
                        pt,
                        flags: RBHT_GRABBER,
                        band: Some(l.band_index),
                    };
                }
            }
            if let Some(cr) = l.chevron_rect {
                if cr.contains_point(pt) {
                    return ReBarHitTestInfo {
                        pt,
                        flags: RBHT_CHEVRON,
                        band: Some(l.band_index),
                    };
                }
            }
            if l.caption_rect.contains_point(pt) {
                return ReBarHitTestInfo {
                    pt,
                    flags: RBHT_CAPTION,
                    band: Some(l.band_index),
                };
            }
            return ReBarHitTestInfo {
                pt,
                flags: RBHT_CLIENT,
                band: Some(l.band_index),
            };
        }
        ReBarHitTestInfo {
            pt,
            flags: RBHT_NOWHERE,
            band: None,
        }
    }
}

// ============================================================================
// StatusBarControl (status.c / commctrl.h)
// ============================================================================

pub const SB_SETTEXTA: u32 = WM_USER + 1;
pub const SB_GETTEXTA: u32 = WM_USER + 2;
pub const SB_SETPARTS: u32 = WM_USER + 4;
pub const SB_GETPARTS: u32 = WM_USER + 6;
pub const SB_SIMPLE: u32 = WM_USER + 9;
pub const SB_SETTEXTW: u32 = WM_USER + 11;
pub const SB_SETTEXT: u32 = SB_SETTEXTW;
pub const SB_SIMPLEID: u8 = 0xFF;

pub const SBT_NOBORDERS: u32 = 0x0100;
pub const SBT_POPOUT: u32 = 0x0200;
pub const SBT_RTLREADING: u32 = 0x0400;
pub const SBT_NOTABPARSING: u32 = 0x0800;
pub const SBT_OWNERDRAW: u32 = 0x1000;
pub const SBARS_SIZEGRIP: u32 = 0x0100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusPart {
    pub right_edge: i32,
    pub text: String,
    pub draw_flags: u32,
}

/// NT 5.1 StatusBar control (`msctls_statusbar32`).
#[derive(Debug, Clone)]
pub struct StatusBarControl {
    pub style: u32,
    pub simple_mode: bool,
    pub simple_text: String,
    parts: Vec<StatusPart>,
}

impl StatusBarControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            simple_mode: false,
            simple_text: String::new(),
            parts: vec![StatusPart {
                right_edge: -1,
                text: String::new(),
                draw_flags: 0,
            }],
        }
    }

    /// `SB_SETPARTS` (max 256 parts; `-1` stretches the part to the right edge of the bar).
    pub fn set_parts(&mut self, right_edges: &[i32]) -> bool {
        if right_edges.is_empty() || right_edges.len() > 256 {
            return false;
        }
        let mut next = Vec::with_capacity(right_edges.len());
        for (i, &edge) in right_edges.iter().enumerate() {
            let (text, flags) = self
                .parts
                .get(i)
                .map(|p| (p.text.clone(), p.draw_flags))
                .unwrap_or_else(|| (String::new(), 0));
            next.push(StatusPart {
                right_edge: edge,
                text,
                draw_flags: flags,
            });
        }
        self.parts = next;
        true
    }

    pub fn part_count(&self) -> usize {
        self.parts.len()
    }

    /// `SB_SETTEXT` (low byte is part index or `SB_SIMPLEID`, high flags are `SBT_*`).
    pub fn set_text(&mut self, part_and_flags: u32, text: impl Into<String>) -> bool {
        let part_id = (part_and_flags & 0xFF) as u8;
        let flags = part_and_flags & !0xFF;
        if part_id == SB_SIMPLEID {
            self.simple_text = text.into();
            return true;
        }
        if let Some(part) = self.parts.get_mut(part_id as usize) {
            part.text = text.into();
            part.draw_flags = flags;
            true
        } else {
            false
        }
    }

    pub fn get_text(&self, part_index: usize) -> Option<&str> {
        self.parts.get(part_index).map(|p| p.text.as_str())
    }

    pub fn set_simple(&mut self, simple: bool) {
        self.simple_mode = simple;
    }

    pub fn part_rects(&self, client_width: i32, client_height: i32) -> Vec<Rect> {
        if self.simple_mode {
            return vec![Rect::new(0, 0, client_width, client_height)];
        }
        let mut rects = Vec::with_capacity(self.parts.len());
        let mut left = 0i32;
        for part in &self.parts {
            let right = if part.right_edge == -1 {
                client_width
            } else {
                part.right_edge.clamp(left, client_width)
            };
            rects.push(Rect::new(left, 2, right, client_height));
            left = (right + 2).min(client_width);
        }
        rects
    }
}

// ============================================================================
// ProgressBarControl (progress.c / commctrl.h)
// ============================================================================

pub const PBM_SETRANGE: u32 = WM_USER + 1;
pub const PBM_SETPOS: u32 = WM_USER + 2;
pub const PBM_DELTAPOS: u32 = WM_USER + 3;
pub const PBM_SETSTEP: u32 = WM_USER + 4;
pub const PBM_STEPIT: u32 = WM_USER + 5;
pub const PBM_SETRANGE32: u32 = WM_USER + 6;
pub const PBM_GETRANGE: u32 = WM_USER + 7;
pub const PBM_GETPOS: u32 = WM_USER + 8;
pub const PBM_SETMARQUEE: u32 = WM_USER + 10;

pub const PBS_SMOOTH: u32 = 0x01;
pub const PBS_VERTICAL: u32 = 0x04;
pub const PBS_MARQUEE: u32 = 0x08;
pub const BLOCKS_IN_MARQUEE: usize = 5;

/// NT 5.1 ProgressBar control (`msctls_progress32`).
#[derive(Debug, Clone)]
pub struct ProgressBarControl {
    pub style: u32,
    low: i32,
    high: i32,
    pos: i32,
    step: i32,
    marquee_active: bool,
    marquee_interval_ms: u32,
    marquee_block: usize,
}

impl ProgressBarControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            low: 0,
            high: 100,
            pos: 0,
            step: 10,
            marquee_active: false,
            marquee_interval_ms: 30,
            marquee_block: 0,
        }
    }

    /// `PBM_SETRANGE` / `PBM_SETRANGE32`
    pub fn set_range(&mut self, low: i32, high: i32) -> (i32, i32) {
        let prev = (self.low, self.high);
        self.low = low;
        self.high = high.max(low);
        self.pos = self.pos.clamp(self.low, self.high);
        prev
    }

    pub fn range(&self) -> (i32, i32) {
        (self.low, self.high)
    }

    /// `PBM_SETPOS` (clamps to `[low, high]` and returns previous position).
    pub fn set_pos(&mut self, new_pos: i32) -> i32 {
        let prev = self.pos;
        if (self.style & PBS_MARQUEE) == 0 {
            self.pos = new_pos.clamp(self.low, self.high);
        }
        prev
    }

    pub fn pos(&self) -> i32 {
        self.pos
    }

    /// `PBM_DELTAPOS`
    pub fn delta_pos(&mut self, delta: i32) -> i32 {
        self.set_pos(self.pos.saturating_add(delta))
    }

    /// `PBM_SETSTEP`
    pub fn set_step(&mut self, step: i32) -> i32 {
        let prev = self.step;
        self.step = step;
        prev
    }

    /// `PBM_STEPIT` (wraps around `[low, high]` as in NT 5.1 `progress.c`).
    pub fn step_it(&mut self) -> i32 {
        let prev = self.pos;
        if self.low == self.high {
            self.pos = self.low;
            return prev;
        }
        let span = self.high - self.low;
        let next = self.pos.saturating_add(self.step);
        self.pos = if next > self.high {
            self.low + ((next - self.high) % span)
        } else if next < self.low {
            self.high - ((self.low - next) % span)
        } else {
            next
        };
        prev
    }

    /// `PBM_SETMARQUEE` (default interval is 30 ms when `interval_ms == 0`).
    pub fn set_marquee(&mut self, enable: bool, interval_ms: u32) -> bool {
        if (self.style & PBS_MARQUEE) == 0 {
            return false;
        }
        self.marquee_active = enable;
        self.marquee_interval_ms = if interval_ms == 0 { 30 } else { interval_ms };
        true
    }

    pub fn is_marquee_active(&self) -> bool {
        self.marquee_active
    }

    pub fn marquee_interval_ms(&self) -> u32 {
        self.marquee_interval_ms
    }

    pub fn tick_marquee(&mut self, total_blocks: usize) {
        if self.marquee_active && total_blocks > 0 {
            self.marquee_block = (self.marquee_block + 1) % total_blocks;
        }
    }

    /// Returns the active marquee block indices for a bar subdivided into `total_blocks`.
    pub fn marquee_blocks(&self, total_blocks: usize) -> Vec<usize> {
        if !self.marquee_active || total_blocks == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(BLOCKS_IN_MARQUEE);
        let half = BLOCKS_IN_MARQUEE / 2;
        for i in 0..BLOCKS_IN_MARQUEE {
            let idx = (self.marquee_block + total_blocks + i - half) % total_blocks;
            if !out.contains(&idx) {
                out.push(idx);
            }
        }
        out
    }

    /// Returns fill ratio in permille (`0..=1000`) without floating point.
    pub fn fill_permille(&self) -> u32 {
        if self.high <= self.low {
            return 0;
        }
        let span = (self.high - self.low) as u64;
        let filled = (self.pos - self.low).max(0) as u64;
        ((filled * 1000) / span) as u32
    }
}

// ============================================================================
// TrackBarControl (trackbar.c / commctrl.h)
// ============================================================================

pub const TBM_GETPOS: u32 = WM_USER + 0;
pub const TBM_GETRANGEMIN: u32 = WM_USER + 1;
pub const TBM_GETRANGEMAX: u32 = WM_USER + 2;
pub const TBM_SETPOS: u32 = WM_USER + 5;
pub const TBM_SETRANGE: u32 = WM_USER + 6;
pub const TBM_SETRANGEMIN: u32 = WM_USER + 7;
pub const TBM_SETRANGEMAX: u32 = WM_USER + 8;
pub const TBM_CLEARTICS: u32 = WM_USER + 9;
pub const TBM_SETSEL: u32 = WM_USER + 10;
pub const TBM_SETTICFREQ: u32 = WM_USER + 20;

pub const TBS_AUTOTICKS: u32 = 0x0001;
pub const TBS_VERT: u32 = 0x0002;
pub const TBS_HORZ: u32 = 0x0000;
pub const TBS_TOP: u32 = 0x0004;
pub const TBS_BOTH: u32 = 0x0008;
pub const TBS_NOTICKS: u32 = 0x0010;
pub const TBS_ENABLESELRANGE: u32 = 0x0020;
pub const TBS_NOTHUMB: u32 = 0x0080;

/// NT 5.1 TrackBar control (`msctls_trackbar32`).
#[derive(Debug, Clone)]
pub struct TrackBarControl {
    pub style: u32,
    min: i32,
    max: i32,
    pos: i32,
    sel_start: i32,
    sel_end: i32,
    tic_freq: i32,
    pub line_size: i32,
    pub page_size: i32,
}

impl TrackBarControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            min: 0,
            max: 100,
            pos: 0,
            sel_start: 0,
            sel_end: 0,
            tic_freq: 1,
            line_size: 1,
            page_size: 20,
        }
    }

    /// `TBM_SETRANGE`
    pub fn set_range(&mut self, min: i32, max: i32) {
        self.min = min;
        self.max = max.max(min);
        self.pos = self.pos.clamp(self.min, self.max);
        self.sel_start = self.sel_start.clamp(self.min, self.max);
        self.sel_end = self.sel_end.clamp(self.min, self.max);
    }

    pub fn range(&self) -> (i32, i32) {
        (self.min, self.max)
    }

    /// `TBM_SETPOS`
    pub fn set_pos(&mut self, new_pos: i32) {
        self.pos = new_pos.clamp(self.min, self.max);
    }

    /// `TBM_GETPOS`
    pub fn pos(&self) -> i32 {
        self.pos
    }

    /// `TBM_SETSEL`
    pub fn set_sel(&mut self, start: i32, end: i32) {
        self.sel_start = start.clamp(self.min, self.max);
        self.sel_end = end.clamp(self.sel_start, self.max);
    }

    pub fn sel_range(&self) -> (i32, i32) {
        (self.sel_start, self.sel_end)
    }

    /// `TBM_SETTICFREQ`
    pub fn set_tic_freq(&mut self, freq: i32) {
        self.tic_freq = freq.max(1);
    }

    pub fn ticks(&self) -> Vec<i32> {
        if (self.style & TBS_NOTICKS) != 0 {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut v = self.min;
        while v <= self.max {
            out.push(v);
            v = v.saturating_add(self.tic_freq);
            if v == i32::MAX {
                break;
            }
        }
        if out.last().copied() != Some(self.max) {
            out.push(self.max);
        }
        out
    }

    pub fn thumb_rect(&self, channel: Rect) -> Rect {
        let span = (self.max - self.min).max(1) as i64;
        let offset = (self.pos - self.min) as i64;
        if (self.style & TBS_VERT) != 0 {
            let cy = channel.top + ((channel.height() as i64 * offset) / span) as i32;
            Rect::new(channel.left - 4, cy - 5, channel.right + 4, cy + 6)
        } else {
            let cx = channel.left + ((channel.width() as i64 * offset) / span) as i32;
            Rect::new(cx - 5, channel.top - 4, cx + 6, channel.bottom + 4)
        }
    }

    pub fn pos_from_point(&self, pt: Point, channel: Rect) -> i32 {
        let span = (self.max - self.min) as i64;
        if span <= 0 {
            return self.min;
        }
        let (coord, start, len) = if (self.style & TBS_VERT) != 0 {
            (pt.y, channel.top, channel.height().max(1))
        } else {
            (pt.x, channel.left, channel.width().max(1))
        };
        let clamped = (coord - start).clamp(0, len) as i64;
        self.min + ((clamped * span + (len as i64 / 2)) / len as i64) as i32
    }
}

// ============================================================================
// HeaderControl (header.c / commctrl.h)
// ============================================================================

pub const HDM_FIRST: u32 = 0x1200;
pub const HDM_GETITEMCOUNT: u32 = HDM_FIRST + 0;
pub const HDM_INSERTITEMA: u32 = HDM_FIRST + 1;
pub const HDM_DELETEITEM: u32 = HDM_FIRST + 2;
pub const HDM_GETITEMA: u32 = HDM_FIRST + 3;
pub const HDM_SETITEMA: u32 = HDM_FIRST + 4;
pub const HDM_LAYOUT: u32 = HDM_FIRST + 5;
pub const HDM_HITTEST: u32 = HDM_FIRST + 6;
pub const HDM_GETITEMRECT: u32 = HDM_FIRST + 7;
pub const HDM_INSERTITEMW: u32 = HDM_FIRST + 10;
pub const HDM_GETITEMW: u32 = HDM_FIRST + 11;
pub const HDM_SETITEMW: u32 = HDM_FIRST + 12;
pub const HDM_INSERTITEM: u32 = HDM_INSERTITEMW;

pub const HDS_HORZ: u32 = 0x0000;
pub const HDS_BUTTONS: u32 = 0x0002;
pub const HDS_HOTTRACK: u32 = 0x0004;
pub const HDS_HIDDEN: u32 = 0x0008;
pub const HDS_DRAGDROP: u32 = 0x0040;
pub const HDS_FULLDRAG: u32 = 0x0080;

pub const HDF_LEFT: u32 = 0x0000;
pub const HDF_RIGHT: u32 = 0x0001;
pub const HDF_CENTER: u32 = 0x0002;
pub const HDF_STRING: u32 = 0x4000;
pub const HDF_SORTDOWN: u32 = 0x0200;
pub const HDF_SORTUP: u32 = 0x0400;

pub const HHT_NOWHERE: u32 = 0x0001;
pub const HHT_ONHEADER: u32 = 0x0002;
pub const HHT_ONDIVIDER: u32 = 0x0004;
pub const HHT_ONDIVOPEN: u32 = 0x0008;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderItem {
    pub width: i32,
    pub text: String,
    pub fmt: u32,
    pub lparam: isize,
}

impl HeaderItem {
    pub fn new(text: impl Into<String>, width: i32) -> Self {
        Self {
            width: width.max(0),
            text: text.into(),
            fmt: HDF_LEFT | HDF_STRING,
            lparam: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeaderWindowPos {
    pub x: i32,
    pub y: i32,
    pub cx: i32,
    pub cy: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeaderHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub item: Option<usize>,
}

/// NT 5.1 Header control (`SysHeader32`).
#[derive(Debug, Clone)]
pub struct HeaderControl {
    pub style: u32,
    pub height: i32,
    items: Vec<HeaderItem>,
}

impl HeaderControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            height: 20,
            items: Vec::new(),
        }
    }

    /// `HDM_INSERTITEM`
    pub fn insert_item(&mut self, index: usize, item: HeaderItem) -> usize {
        let idx = index.min(self.items.len());
        self.items.insert(idx, item);
        idx
    }

    /// `HDM_DELETEITEM`
    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        true
    }

    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    pub fn get_item(&self, index: usize) -> Option<&HeaderItem> {
        self.items.get(index)
    }

    pub fn set_item_width(&mut self, index: usize, width: i32) -> bool {
        if let Some(it) = self.items.get_mut(index) {
            it.width = width.max(0);
            true
        } else {
            false
        }
    }

    pub fn get_item_rect(&self, index: usize) -> Option<Rect> {
        if index >= self.items.len() {
            return None;
        }
        let mut x = 0i32;
        for (i, item) in self.items.iter().enumerate() {
            let next_x = x + item.width;
            if i == index {
                return Some(Rect::new(x, 0, next_x, self.height));
            }
            x = next_x;
        }
        None
    }

    /// `HDM_LAYOUT`: computes the header `HeaderWindowPos` and shrinks `parent_rect.top`
    /// down by the header height (matching `Header_OnLayout` in `header.c`).
    pub fn layout(&self, parent_rect: &mut Rect) -> HeaderWindowPos {
        let cy = if (self.style & HDS_HIDDEN) != 0 {
            0
        } else {
            self.height
        };
        let wpos = HeaderWindowPos {
            x: parent_rect.left,
            y: parent_rect.top,
            cx: parent_rect.width(),
            cy,
        };
        parent_rect.top += cy;
        wpos
    }

    /// `HDM_HITTEST`
    pub fn hit_test(&self, pt: Point) -> HeaderHitTestInfo {
        if pt.y < 0 || pt.y >= self.height {
            return HeaderHitTestInfo {
                pt,
                flags: HHT_NOWHERE,
                item: None,
            };
        }
        let mut x = 0i32;
        for (i, item) in self.items.iter().enumerate() {
            let next_x = x + item.width;
            // 3px divider hit tolerance on right edge of each column.
            if (pt.x - next_x).abs() <= 3 {
                let flags = if item.width == 0 {
                    HHT_ONDIVOPEN
                } else {
                    HHT_ONDIVIDER
                };
                return HeaderHitTestInfo {
                    pt,
                    flags,
                    item: Some(i),
                };
            }
            if pt.x >= x && pt.x < next_x {
                return HeaderHitTestInfo {
                    pt,
                    flags: HHT_ONHEADER,
                    item: Some(i),
                };
            }
            x = next_x;
        }
        HeaderHitTestInfo {
            pt,
            flags: HHT_NOWHERE,
            item: None,
        }
    }
}

// ============================================================================
// TabControl (tab.c / commctrl.h)
// ============================================================================

pub const TCM_FIRST: u32 = 0x1300;
pub const TCM_GETITEMCOUNT: u32 = TCM_FIRST + 4;
pub const TCM_INSERTITEMA: u32 = TCM_FIRST + 7;
pub const TCM_DELETEITEM: u32 = TCM_FIRST + 8;
pub const TCM_GETITEMRECT: u32 = TCM_FIRST + 10;
pub const TCM_GETCURSEL: u32 = TCM_FIRST + 11;
pub const TCM_SETCURSEL: u32 = TCM_FIRST + 12;
pub const TCM_HITTEST: u32 = TCM_FIRST + 13;
pub const TCM_ADJUSTRECT: u32 = TCM_FIRST + 40;
pub const TCM_INSERTITEMW: u32 = TCM_FIRST + 62;
pub const TCM_INSERTITEM: u32 = TCM_INSERTITEMW;

pub const TCHT_NOWHERE: u32 = 0x0001;
pub const TCHT_ONITEMICON: u32 = 0x0002;
pub const TCHT_ONITEMLABEL: u32 = 0x0004;
pub const TCHT_ONITEM: u32 = TCHT_ONITEMICON | TCHT_ONITEMLABEL;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabItem {
    pub text: String,
    pub image: i32,
    pub lparam: isize,
}

impl TabItem {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            image: -1,
            lparam: 0,
        }
    }
}

/// NT 5.1 Tab control (`SysTabControl32`).
#[derive(Debug, Clone)]
pub struct TabControl {
    pub style: u32,
    pub tab_height: i32,
    items: Vec<TabItem>,
    cur_sel: Option<usize>,
}

impl TabControl {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            tab_height: 22,
            items: Vec::new(),
            cur_sel: None,
        }
    }

    pub fn insert_item(&mut self, index: usize, item: TabItem) -> usize {
        let idx = index.min(self.items.len());
        self.items.insert(idx, item);
        if self.cur_sel.is_none() {
            self.cur_sel = Some(0);
        } else if let Some(sel) = self.cur_sel {
            if idx <= sel {
                self.cur_sel = Some(sel + 1);
            }
        }
        idx
    }

    pub fn delete_item(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        self.items.remove(index);
        if self.items.is_empty() {
            self.cur_sel = None;
        } else if let Some(sel) = self.cur_sel {
            if sel >= self.items.len() {
                self.cur_sel = Some(self.items.len() - 1);
            }
        }
        true
    }

    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    pub fn cur_sel(&self) -> Option<usize> {
        self.cur_sel
    }

    pub fn set_cur_sel(&mut self, index: usize) -> Option<usize> {
        let prev = self.cur_sel;
        if index < self.items.len() {
            self.cur_sel = Some(index);
        }
        prev
    }

    pub fn item_rect(&self, index: usize) -> Option<Rect> {
        if index >= self.items.len() {
            return None;
        }
        let mut x = 2i32;
        for (i, item) in self.items.iter().enumerate() {
            let w = ((item.text.len() as i32) * 7 + 16).max(40);
            if i == index {
                return Some(Rect::new(x, 2, x + w, 2 + self.tab_height));
            }
            x += w;
        }
        None
    }

    /// `TCM_ADJUSTRECT`: converts between window rect and display area rect.
    pub fn adjust_rect(&self, to_window_rect: bool, rc: Rect) -> Rect {
        let top_pad = self.tab_height + 4;
        if to_window_rect {
            Rect::new(rc.left - 4, rc.top - top_pad, rc.right + 4, rc.bottom + 4)
        } else {
            Rect::new(rc.left + 4, rc.top + top_pad, rc.right - 4, rc.bottom - 4)
        }
    }

    pub fn hit_test(&self, pt: Point) -> (Option<usize>, u32) {
        for i in 0..self.items.len() {
            if let Some(rc) = self.item_rect(i) {
                if rc.contains_point(pt) {
                    return (Some(i), TCHT_ONITEMLABEL);
                }
            }
        }
        (None, TCHT_NOWHERE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toolbar_buttons_enable_checkgroup_and_hittest() {
        let mut tb = ToolBarControl::new(TBSTYLE_FLAT);
        let mut b_left = TbButton::button(101, 0, "Left");
        b_left.style = BTNS_CHECKGROUP;
        let mut b_center = TbButton::button(102, 1, "Center");
        b_center.style = BTNS_CHECKGROUP;
        let b_sep = TbButton::separator(8);
        let b_bold = TbButton::button(103, 2, "Bold");

        assert!(tb.add_buttons(&[b_left, b_center, b_sep, b_bold]));
        assert_eq!(tb.button_count(), 4);

        assert!(tb.check_button(101, true));
        assert!(tb.is_button_checked(101));
        assert!(tb.check_button(102, true));
        assert!(!tb.is_button_checked(101));
        assert!(tb.is_button_checked(102));

        assert!(tb.enable_button(103, false));
        assert!(!tb.is_button_enabled(103));
        assert_eq!(tb.hit_test(Point::new(10, 10)), Some(101));
        assert_eq!(tb.hit_test(Point::new(30, 10)), Some(102));
        // Separator gap at x = 48..56
        assert_eq!(tb.hit_test(Point::new(50, 10)), None);
        assert_eq!(tb.hit_test(Point::new(60, 10)), Some(103));
    }

    #[test]
    fn rebar_grippers_chevrons_and_row_breaks() {
        let mut rb = ReBarControl::new(RBS_VARHEIGHT | RBS_BANDBORDERS);
        let mut b0 = ReBarBand::new(1, "Address", 150, 24);
        b0.ideal_size = 300; // wider than allocated -> triggers chevron
        let mut b1 = ReBarBand::new(2, "Links", 120, 24);
        b1.style = RBBS_BREAK | RBBS_GRIPPERALWAYS | RBBS_USECHEVRON;
        b1.ideal_size = 80;

        rb.insert_band(None, b0);
        rb.insert_band(None, b1);

        let layout = rb.layout(220);
        assert_eq!(layout.len(), 2);
        assert_eq!(rb.row_count(220), 2);
        assert!(layout[0].gripper_rect.is_some());
        assert!(layout[0].chevron_visible);
        let chev = layout[0].chevron_rect.unwrap();
        let hit_chev = rb.hit_test(220, Point::new(chev.left + 4, chev.top + 4));
        assert_eq!(hit_chev.flags, RBHT_CHEVRON);
        assert_eq!(hit_chev.band, Some(0));

        let grip = layout[0].gripper_rect.unwrap();
        let hit_grip = rb.hit_test(220, Point::new(grip.left + 2, grip.top + 4));
        assert_eq!(hit_grip.flags, RBHT_GRABBER);
        assert!(rb.push_chevron(0));
        assert_eq!(rb.chevron_pushed_band(), Some(0));
    }

    #[test]
    fn statusbar_parts_and_simple_mode() {
        let mut sb = StatusBarControl::new(SBARS_SIZEGRIP);
        assert!(sb.set_parts(&[100, 220, -1]));
        assert_eq!(sb.part_count(), 3);
        assert!(sb.set_text(0, "Ready"));
        assert!(sb.set_text(1 | SBT_POPOUT, "Ln 12, Col 4"));
        assert!(sb.set_text(2, "INS"));
        assert_eq!(sb.get_text(0), Some("Ready"));
        assert_eq!(sb.get_text(2), Some("INS"));

        let rects = sb.part_rects(400, 22);
        assert_eq!(rects.len(), 3);
        assert_eq!(rects[0].right, 100);
        assert_eq!(rects[2].right, 400);

        sb.set_simple(true);
        assert!(sb.set_text(SB_SIMPLEID as u32, "Menu help"));
        assert_eq!(sb.part_rects(400, 22).len(), 1);
    }

    #[test]
    fn progressbar_range_step_and_marquee() {
        let mut pb = ProgressBarControl::new(PBS_SMOOTH);
        assert_eq!(pb.range(), (0, 100));
        pb.set_range(0, 200);
        assert_eq!(pb.set_pos(50), 0);
        assert_eq!(pb.fill_permille(), 250);
        pb.set_step(180);
        pb.step_it();
        assert_eq!(pb.pos(), 30); // wrapped past 200 -> 0 + (230 - 200)

        let mut mq = ProgressBarControl::new(PBS_MARQUEE);
        assert!(mq.set_marquee(true, 0));
        assert_eq!(mq.marquee_interval_ms(), 30);
        assert_eq!(mq.marquee_blocks(20).len(), BLOCKS_IN_MARQUEE);
        let b0 = mq.marquee_blocks(20);
        mq.tick_marquee(20);
        assert_ne!(b0, mq.marquee_blocks(20));
    }

    #[test]
    fn trackbar_range_pos_ticks_and_thumb() {
        let mut tb = TrackBarControl::new(TBS_HORZ | TBS_AUTOTICKS | TBS_ENABLESELRANGE);
        tb.set_range(10, 50);
        tb.set_tic_freq(10);
        assert_eq!(tb.ticks(), vec![10, 20, 30, 40, 50]);
        tb.set_pos(30);
        assert_eq!(tb.pos(), 30);
        tb.set_sel(20, 40);
        assert_eq!(tb.sel_range(), (20, 40));

        let channel = Rect::new(20, 10, 220, 14);
        let thumb = tb.thumb_rect(channel);
        assert_eq!(thumb.left + 5, 120); // midpoint of 20..220
        assert_eq!(tb.pos_from_point(Point::new(120, 12), channel), 30);
    }

    #[test]
    fn header_and_tab_controls() {
        let mut hdr = HeaderControl::new(HDS_BUTTONS);
        hdr.insert_item(0, HeaderItem::new("Name", 150));
        hdr.insert_item(1, HeaderItem::new("Type", 100));
        assert_eq!(hdr.item_count(), 2);

        let mut client = Rect::new(0, 0, 400, 300);
        let wpos = hdr.layout(&mut client);
        assert_eq!(wpos.cy, 20);
        assert_eq!(client.top, 20);

        let hit_div = hdr.hit_test(Point::new(150, 10));
        assert_eq!(hit_div.flags, HHT_ONDIVIDER);
        assert_eq!(hit_div.item, Some(0));

        let mut tabs = TabControl::new(0);
        tabs.insert_item(0, TabItem::new("General"));
        tabs.insert_item(1, TabItem::new("Details"));
        assert_eq!(tabs.cur_sel(), Some(0));
        tabs.set_cur_sel(1);
        assert_eq!(tabs.cur_sel(), Some(1));
        let disp = tabs.adjust_rect(false, Rect::new(0, 0, 300, 200));
        assert_eq!(disp.top, 26);
    }
}
