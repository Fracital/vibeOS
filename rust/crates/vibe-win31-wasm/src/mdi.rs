//! Windows 3.1 MDI layout engine, non-client hit testing, and exact VGA system metrics.
//! Grounded in `CORE/USER/MDIWIN.C`, `CORE/USER/MDIWIN.H`, `CORE/USER/WMNCHIT.C`, and `CORE/INC/WINDOWS.H`.

pub const MAX_MDI: usize = 32;

// MDITILE_* flags (CORE/INC/WINDOWS.H)
pub const MDITILE_VERTICAL: u32 = 0x0000;
pub const MDITILE_HORIZONTAL: u32 = 0x0001;
pub const MDITILE_SKIPDISABLED: u32 = 0x0002;

// MdiWin / window style flags
pub const WF_VISIBLE: u32 = 0x0001;
pub const WF_MINIMIZED: u32 = 0x0002;
pub const WF_MAXIMIZED: u32 = 0x0004;
pub const WF_DISABLED: u32 = 0x0008;
pub const WF_SIZEBOX: u32 = 0x0010;
pub const WF_CAPTION: u32 = 0x0020;
pub const WF_SYSMENU: u32 = 0x0040;
pub const WF_MINBOX: u32 = 0x0080;
pub const WF_MAXBOX: u32 = 0x0100;
pub const WF_MENU: u32 = 0x0200;
pub const WF_HSCROLL: u32 = 0x0400;
pub const WF_VSCROLL: u32 = 0x0800;
pub const WF_DLGFRAME: u32 = 0x1000;

pub const WF_DEFAULT_MDI: u32 =
    WF_VISIBLE | WF_SIZEBOX | WF_CAPTION | WF_SYSMENU | WF_MINBOX | WF_MAXBOX;

// Hit test codes (CORE/INC/WINDOWS.H)
pub const HTNOWHERE: i32 = 0;
pub const HTCLIENT: i32 = 1;
pub const HTCAPTION: i32 = 2;
pub const HTSYSMENU: i32 = 3;
pub const HTSIZE: i32 = 4;
pub const HTGROWBOX: i32 = HTSIZE;
pub const HTMENU: i32 = 5;
pub const HTHSCROLL: i32 = 6;
pub const HTVSCROLL: i32 = 7;
pub const HTMINBUTTON: i32 = 8;
pub const HTREDUCE: i32 = HTMINBUTTON;
pub const HTMAXBUTTON: i32 = 9;
pub const HTZOOM: i32 = HTMAXBUTTON;
pub const HTLEFT: i32 = 10;
pub const HTRIGHT: i32 = 11;
pub const HTTOP: i32 = 12;
pub const HTTOPLEFT: i32 = 13;
pub const HTTOPRIGHT: i32 = 14;
pub const HTBOTTOM: i32 = 15;
pub const HTBOTTOMLEFT: i32 = 16;
pub const HTBOTTOMRIGHT: i32 = 17;
pub const HTBORDER: i32 = 18;

// Windows 3.1 VGA standard system metrics (SM_*)
pub const SM_CXBORDER: i32 = 1;
pub const SM_CYBORDER: i32 = 1;
pub const SM_CXFRAME: i32 = 4;
pub const SM_CYFRAME: i32 = 4;
pub const SM_CXDLGFRAME: i32 = 4; // CLDLGFRAME = 4 in USER.H
pub const SM_CYDLGFRAME: i32 = 4;
pub const SM_CYCAPTION: i32 = 19;
pub const SM_CXSIZE: i32 = 18;
pub const SM_CYSIZE: i32 = 18;
pub const SM_CYMENU: i32 = 18;
pub const SM_CXVSCROLL: i32 = 16;
pub const SM_CYVSCROLL: i32 = 16;
pub const SM_CXHSCROLL: i32 = 16;
pub const SM_CYHSCROLL: i32 = 16;
pub const SM_CXICON: i32 = 32;
pub const SM_CYICON: i32 = 32;
pub const SM_CXICONSPACING: i32 = 75;
pub const SM_CYICONSPACING: i32 = 75;

/// Returns classic Windows 3.1 standard VGA system metric values (`GetSystemMetrics`).
pub fn get_system_metric(index: u32) -> i32 {
    match index {
        0 => 640,  // SM_CXSCREEN
        1 => 480,  // SM_CYSCREEN
        2 => SM_CXVSCROLL,
        3 => SM_CYHSCROLL,
        4 => SM_CYCAPTION,
        5 => SM_CXBORDER,
        6 => SM_CYBORDER,
        7 => SM_CXDLGFRAME,
        8 => SM_CYDLGFRAME,
        9 => 16,   // SM_CYVTHUMB
        10 => 16,  // SM_CXHTHUMB
        11 => SM_CXICON,
        12 => SM_CYICON,
        13 => 32,  // SM_CXCURSOR
        14 => 32,  // SM_CYCURSOR
        15 => SM_CYMENU,
        16 => 640, // SM_CXFULLSCREEN
        17 => 480 - SM_CYCAPTION, // SM_CYFULLSCREEN
        19 => 1,   // SM_MOUSEPRESENT
        20 => SM_CYVSCROLL,
        21 => SM_CXHSCROLL,
        28 => 112, // SM_CXMIN
        29 => 27,  // SM_CYMIN
        30 => SM_CXSIZE,
        31 => SM_CYSIZE,
        32 => SM_CXFRAME,
        33 => SM_CYFRAME,
        34 => 112, // SM_CXMINTRACK
        35 => 27,  // SM_CYMINTRACK
        36 => 4,   // SM_CXDOUBLECLK
        37 => 4,   // SM_CYDOUBLECLK
        38 => SM_CXICONSPACING,
        39 => SM_CYICONSPACING,
        _ => 0,
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct MdiWin {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub active: u32,
}

pub struct MdiManager {
    pub wins: [MdiWin; MAX_MDI],
    pub flags: [u32; MAX_MDI],
    pub count: usize,
}

impl MdiManager {
    pub const fn new() -> Self {
        Self {
            wins: [MdiWin {
                id: 0,
                x: 0,
                y: 0,
                w: 0,
                h: 0,
                active: 0,
            }; MAX_MDI],
            flags: [0; MAX_MDI],
            count: 0,
        }
    }

    pub fn add(&mut self, id: u32, x: i32, y: i32, w: i32, h: i32) -> bool {
        if self.count >= MAX_MDI {
            return false;
        }
        for i in 0..self.count {
            self.wins[i].active = 0;
        }
        self.wins[self.count] = MdiWin {
            id,
            x,
            y,
            w,
            h,
            active: 1,
        };
        self.flags[self.count] = WF_DEFAULT_MDI;
        self.count += 1;
        true
    }

    pub fn set_flags(&mut self, id: u32, flags: u32) -> bool {
        for i in 0..self.count {
            if self.wins[i].id == id {
                self.flags[i] = flags;
                return true;
            }
        }
        false
    }

    pub fn focus(&mut self, id: u32) -> bool {
        let mut found = false;
        for i in 0..self.count {
            if self.wins[i].id == id {
                self.wins[i].active = 1;
                found = true;
            } else {
                self.wins[i].active = 0;
            }
        }
        found
    }

    pub fn close(&mut self, id: u32) -> bool {
        let mut idx = None;
        for i in 0..self.count {
            if self.wins[i].id == id {
                idx = Some(i);
                break;
            }
        }
        let Some(pos) = idx else {
            return false;
        };
        let was_active = self.wins[pos].active != 0;
        for i in pos..self.count - 1 {
            self.wins[i] = self.wins[i + 1];
            self.flags[i] = self.flags[i + 1];
        }
        self.count -= 1;
        self.wins[self.count] = MdiWin::default();
        self.flags[self.count] = 0;
        if was_active && self.count > 0 {
            self.wins[self.count - 1].active = 1;
        }
        true
    }

    /// Fixed-step cascade (preserves exact legacy `win31_mdi_cascade` API).
    pub fn cascade(&mut self, start_x: i32, start_y: i32, step: i32, w: i32, h: i32) {
        for i in 0..self.count {
            self.wins[i].x = start_x + (i as i32) * step;
            self.wins[i].y = start_y + (i as i32) * step;
            self.wins[i].w = w;
            self.wins[i].h = h;
        }
    }

    /// Real Win3.1 `GetCascadeWindowPos` + `CascadeChildWindows` algorithm (`CORE/USER/MDIWIN.C`).
    pub fn cascade_win31(&mut self, client_w: i32, client_h: i32, dy_icons: i32) -> u32 {
        let dy_client = (client_h - dy_icons).max(0);
        let x_step = SM_CXFRAME + SM_CXSIZE;
        let y_step = SM_CYFRAME + SM_CYSIZE;
        let mut c_stack = if y_step > 0 { dy_client / (3 * y_step) } else { 0 };
        let w = (client_w - c_stack * x_step).max(SM_CXSIZE * 4);
        let h = (dy_client - c_stack * y_step).max(SM_CYSIZE * 3);
        c_stack += 1;

        let mut pos_idx = 0i32;
        for i in 0..self.count {
            let f = self.flags[i];
            if (f & WF_VISIBLE) == 0 || (f & WF_MINIMIZED) != 0 {
                continue;
            }
            self.wins[i].x = (pos_idx % c_stack) * x_step;
            self.wins[i].y = (pos_idx % c_stack) * y_step;
            if (f & WF_SIZEBOX) != 0 {
                self.wins[i].w = w;
                self.wins[i].h = h;
            }
            self.flags[i] &= !WF_MAXIMIZED;
            pos_idx += 1;
        }
        pos_idx as u32
    }

    /// Real Win3.1 `TileChildWindows` algorithm (`CORE/USER/MDIWIN.C`).
    /// `flags`: `MDITILE_VERTICAL` (0), `MDITILE_HORIZONTAL` (1), `MDITILE_SKIPDISABLED` (2).
    pub fn tile(&mut self, client_w: i32, client_h: i32, tile_flags: u32, dy_icons: i32) -> u32 {
        let is_positionable = |f: u32| -> bool {
            if (f & WF_VISIBLE) == 0 || (f & WF_MINIMIZED) != 0 {
                return false;
            }
            if (tile_flags & MDITILE_SKIPDISABLED) != 0 && (f & WF_DISABLED) != 0 {
                return false;
            }
            true
        };

        let mut c_windows = 0i32;
        for i in 0..self.count {
            if is_positionable(self.flags[i]) {
                c_windows += 1;
            }
        }
        if c_windows == 0 {
            return 0;
        }

        let x_res = client_w;
        let y_res = client_h - dy_icons;
        if x_res <= 0 || y_res <= 0 {
            return 0;
        }

        // Smallest nearest square: for (i = 2; i * i <= cWindows; i++);
        let mut sq = 2i32;
        while sq * sq <= c_windows {
            sq += 1;
        }
        let (c_cols, mut c_rows, mut c_extra) = if (tile_flags & MDITILE_HORIZONTAL) != 0 {
            let cols = sq - 1;
            (cols, c_windows / cols, c_windows % cols)
        } else {
            let rows = sq - 1;
            (c_windows / rows, rows, c_windows % rows)
        };

        let mut cur = 0usize;
        for i_col in 0..c_cols {
            let extra_here = (c_cols - i_col) <= c_extra;
            if extra_here {
                c_rows += 1;
            }
            let dx = x_res / c_cols;
            let dy = y_res / c_rows;
            for i_row in 0..c_rows {
                while cur < self.count && !is_positionable(self.flags[cur]) {
                    cur += 1;
                }
                if cur >= self.count {
                    break;
                }
                self.wins[cur].x = dx * i_col;
                self.wins[cur].y = dy * i_row;
                if (self.flags[cur] & WF_SIZEBOX) != 0 {
                    self.wins[cur].w = dx;
                    self.wins[cur].h = dy;
                }
                self.flags[cur] &= !WF_MAXIMIZED;
                cur += 1;
            }
            if extra_here {
                c_rows -= 1;
                c_extra -= 1;
            }
        }
        c_windows as u32
    }

    /// Arranges minimized MDI child windows along the bottom edge, left-to-right, bottom-to-top.
    pub fn arrange_icons(&mut self, client_w: i32, client_h: i32, spacing_x: i32, spacing_y: i32) -> u32 {
        let sx = if spacing_x > 0 { spacing_x } else { SM_CXICONSPACING };
        let sy = if spacing_y > 0 { spacing_y } else { SM_CYICONSPACING };
        let mut x = 0i32;
        let mut y = (client_h - sy).max(0);
        let mut arranged = 0u32;
        for i in 0..self.count {
            if (self.flags[i] & WF_MINIMIZED) == 0 {
                continue;
            }
            if x > 0 && x + sx > client_w {
                x = 0;
                y = (y - sy).max(0);
            }
            self.wins[i].x = x;
            self.wins[i].y = y;
            self.wins[i].w = SM_CXICON;
            self.wins[i].h = SM_CYICON;
            x += sx;
            arranged += 1;
        }
        arranged
    }
}

/// Real Win3.1 `FindNCHit` (`CORE/USER/WMNCHIT.C`) non-client hit-testing.
pub fn find_nc_hit(
    style: u32,
    wx: i32,
    wy: i32,
    ww: i32,
    wh: i32,
    px: i32,
    py: i32,
) -> i32 {
    if px < wx || py < wy || px >= wx + ww || py >= wy + wh {
        return HTNOWHERE;
    }
    if (style & WF_MINIMIZED) != 0 {
        return HTCAPTION;
    }

    let left = wx;
    let top = wy;
    let right = wx + ww;
    let bottom = wy + wh;

    let bw = if (style & WF_SIZEBOX) != 0 {
        SM_CXFRAME
    } else if (style & WF_DLGFRAME) != 0 {
        SM_CXDLGFRAME
    } else {
        SM_CXBORDER
    };

    // Thick sizing border check
    if (style & WF_SIZEBOX) != 0 {
        let il = left + bw;
        let it = top + bw;
        let ir = right - bw;
        let ib = bottom - bw;
        if px < il || py < it || px >= ir || py >= ib {
            if py >= ib {
                if px <= il + SM_CXSIZE {
                    return HTBOTTOMLEFT;
                }
                if px >= ir - SM_CXSIZE {
                    return HTBOTTOMRIGHT;
                }
                return HTBOTTOM;
            }
            if py < it {
                if px <= il + SM_CXSIZE {
                    return HTTOPLEFT;
                }
                if px >= ir - SM_CXSIZE {
                    return HTTOPRIGHT;
                }
                return HTTOP;
            }
            if px < il {
                if py <= it + SM_CYSIZE {
                    return HTTOPLEFT;
                }
                if py >= ib - SM_CYSIZE {
                    return HTBOTTOMLEFT;
                }
                return HTLEFT;
            }
            if py <= it + SM_CYSIZE {
                return HTTOPRIGHT;
            }
            if py >= ib - SM_CYSIZE {
                return HTBOTTOMRIGHT;
            }
            return HTRIGHT;
        }
    } else if (style & WF_DLGFRAME) != 0 {
        let il = left + bw;
        let it = top + bw;
        let ir = right - bw;
        let ib = bottom - bw;
        if px < il || py < it || px >= ir || py >= ib {
            return HTBORDER;
        }
    }

    let mut client_top = top + bw;
    let client_left = left + bw;
    let mut client_right = right - bw;
    let mut client_bottom = bottom - bw;

    if (style & WF_CAPTION) != 0 {
        let cap_bottom = client_top + SM_CYCAPTION;
        if py < cap_bottom {
            if (style & WF_SYSMENU) != 0 && px < client_left + SM_CXSIZE {
                return HTSYSMENU;
            }
            let has_max = (style & WF_MAXBOX) != 0;
            let has_min = (style & WF_MINBOX) != 0;
            if has_min || has_max {
                if px >= client_right - SM_CXSIZE {
                    return if has_max { HTZOOM } else { HTREDUCE };
                }
                if has_min && has_max && px >= client_right - SM_CXSIZE * 2 {
                    return HTREDUCE;
                }
            }
            return HTCAPTION;
        }
        client_top = cap_bottom;
    }

    if (style & WF_MENU) != 0 {
        let menu_bottom = client_top + SM_CYMENU;
        if py < menu_bottom {
            return HTMENU;
        }
        client_top = menu_bottom;
    }

    if (style & WF_VSCROLL) != 0 {
        client_right -= SM_CXVSCROLL;
    }
    if (style & WF_HSCROLL) != 0 {
        client_bottom -= SM_CYHSCROLL;
    }

    if px >= client_left && py >= client_top && px < client_right && py < client_bottom {
        return HTCLIENT;
    }
    if py >= client_bottom && (style & WF_HSCROLL) != 0 {
        if px < client_right {
            return HTHSCROLL;
        }
        return HTGROWBOX;
    }
    if px >= client_right && (style & WF_VSCROLL) != 0 {
        return HTVSCROLL;
    }
    HTNOWHERE
}
