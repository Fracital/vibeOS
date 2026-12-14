#![forbid(unsafe_code)]

//! Wave 335: StartAllBack `Windows 7.msstyles` / `Plain8.msstyles` / `Windows 7.orb` /
//! `e1evenorb-pr.png` / `Ribbon` SVG draw-call specs and parity unit tests.
//!
//! Every constant in this module is measured directly from the unpacked StartAllBack
//! PE resources and extracted sprites recorded in:
//! `tooling/golden-draws/startallback-msstyles-metrics.json`.

extern crate alloc;

use alloc::vec::Vec;

// ============================================================================
// Measured Archive & Binary Ground Truth
// ============================================================================

pub const WIN7_MSSTYLES_SHA256: &str =
    "272d62fa07772fe8c72766a64c923d54f6d92260bbe9a654997d7ef9e21c7b25";
pub const WIN7_MSSTYLES_BYTES: u32 = 394_752;
pub const WIN7_MSSTYLES_PNG_COUNT: usize = 125;
pub const WIN7_MSSTYLES_BMP_COUNT: usize = 4;
pub const WIN7_MSSTYLES_ICON_COUNT: usize = 15;
pub const WIN7_MSSTYLES_VARIANT_PROPS: usize = 780;
pub const WIN7_MSSTYLES_CLASS_COUNT: usize = 27;

pub const PLAIN8_MSSTYLES_SHA256: &str =
    "43c7016d950248f52f9512c9e7393c38d61a3ba2235e5fb6deed83564d8e9442";
pub const PLAIN8_MSSTYLES_BYTES: u32 = 120_832;
pub const PLAIN8_MSSTYLES_PNG_COUNT: usize = 161;
pub const PLAIN8_MSSTYLES_BMP_COUNT: usize = 0;
pub const PLAIN8_MSSTYLES_ICON_COUNT: usize = 0;
pub const PLAIN8_MSSTYLES_VARIANT_PROPS: usize = 1_076;
pub const PLAIN8_MSSTYLES_CLASS_COUNT: usize = 23;

pub const WIN7_ORB_SHA256: &str =
    "e5b74e9e7bd6758a0154b11462ae3328edd143190865198104d8bd53b9af7275";
pub const WIN7_ORB_BYTES: u32 = 302_080;
pub const WIN7_ORB_BMP_COUNT: usize = 4;

pub const E1EVEN_ORB_SHA256: &str =
    "6e451fe2d887698c4290b830aec1a4a196de22eb3bcf6734b567521bf2d6edf2";
pub const E1EVEN_ORB_BYTES: u32 = 171_231;

pub const RIBBON_LIGHT_SVG_COUNT: usize = 22;
pub const RIBBON_DARK_SVG_COUNT: usize = 20;

// ============================================================================
// Core Geometry & Draw-Call Primitives (core + alloc only)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(&self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(&self) -> i32 {
        self.y + self.h
    }

    pub const fn area(&self) -> i64 {
        (self.w as i64) * (self.h as i64)
    }

    pub const fn contains_rect(&self, inner: Rect) -> bool {
        inner.x >= self.x
            && inner.y >= self.y
            && inner.right() <= self.right()
            && inner.bottom() <= self.bottom()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Margins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl Margins {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            left,
            right,
            top,
            bottom,
        }
    }

    pub const fn inset(&self, r: Rect) -> Rect {
        Rect {
            x: r.x + self.left,
            y: r.y + self.top,
            w: r.w - self.left - self.right,
            h: r.h - self.top - self.bottom,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartOrbState {
    Normal = 0,
    Hover = 1,
    Pressed = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskBandButtonState {
    Normal = 0,
    Hover = 1,
    Pressed = 2,
    ActiveNormal = 3,
    ActiveHover = 4,
    ActivePressed = 5,
    Flash = 6,
    FlashHover = 7,
    PinnedNormal = 8,
    PinnedHover = 9,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskBandGroupKind {
    Single,
    GroupLeft,
    GroupCenter,
    GroupRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeKind {
    Windows7Aero,
    Plain8Light,
    Plain8Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpriteStripSpec {
    pub resource_id: u16,
    pub sheet_w: i32,
    pub sheet_h: i32,
    pub image_count: u8,
    pub sizing_margins: Margins,
    pub content_margins: Margins,
}

impl SpriteStripSpec {
    pub const fn frame_width(&self) -> i32 {
        self.sheet_w
    }

    pub const fn frame_height(&self) -> i32 {
        if self.image_count == 0 {
            self.sheet_h
        } else {
            self.sheet_h / (self.image_count as i32)
        }
    }

    pub const fn frame_src_rect(&self, state_index: u8) -> Option<Rect> {
        if self.image_count == 0 || state_index >= self.image_count {
            return None;
        }
        let fh = self.frame_height();
        Some(Rect::new(0, (state_index as i32) * fh, self.sheet_w, fh))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NineSlicePatch {
    pub src: Rect,
    pub dst: Rect,
}

/// Decomposes a source frame and destination rect into up to 9 non-empty
/// UxTheme 9-slice patches (corners unscaled, edges stretched in 1 axis, center stretched in 2).
pub fn build_nine_slice_patches(
    src: Rect,
    dst: Rect,
    margins: Margins,
) -> Vec<NineSlicePatch> {
    let ml = margins.left.max(0).min(src.w).min(dst.w);
    let mr = margins.right.max(0).min(src.w - ml).min(dst.w - ml);
    let mt = margins.top.max(0).min(src.h).min(dst.h);
    let mb = margins.bottom.max(0).min(src.h - mt).min(dst.h - mt);

    let sx = [src.x, src.x + ml, src.x + src.w - mr, src.x + src.w];
    let sy = [src.y, src.y + mt, src.y + src.h - mb, src.y + src.h];
    let dx = [dst.x, dst.x + ml, dst.x + dst.w - mr, dst.x + dst.w];
    let dy = [dst.y, dst.y + mt, dst.y + dst.h - mb, dst.y + dst.h];

    let mut out = Vec::with_capacity(9);
    for row in 0..3 {
        let sh = sy[row + 1] - sy[row];
        let dh = dy[row + 1] - dy[row];
        if sh <= 0 || dh <= 0 {
            continue;
        }
        for col in 0..3 {
            let sw = sx[col + 1] - sx[col];
            let dw = dx[col + 1] - dx[col];
            if sw <= 0 || dw <= 0 {
                continue;
            }
            out.push(NineSlicePatch {
                src: Rect::new(sx[col], sy[row], sw, sh),
                dst: Rect::new(dx[col], dy[row], dw, dh),
            });
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartAllBackDrawCall {
    BlitSprite {
        tag: &'static str,
        resource_id: u16,
        src: Rect,
        dst: Rect,
    },
    NineSliceSprite {
        tag: &'static str,
        resource_id: u16,
        src: Rect,
        dst: Rect,
        margins: Margins,
    },
    FillColor {
        tag: &'static str,
        dst: Rect,
        color: Rgba,
    },
    GlowOverlay {
        tag: &'static str,
        dst: Rect,
        color: Rgba,
        intensity_percent: u8,
    },
    TextLabel {
        tag: &'static str,
        dst: Rect,
        color: Rgba,
    },
}

// ============================================================================
// Measured Start Orb Specs (Windows 7.orb + e1evenorb-pr.png)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartOrbDpiSpec {
    pub resource_id: u16,
    pub target_dpi: u16,
    pub sheet_w: i32,
    pub sheet_h: i32,
    pub frame_w: i32,
    pub frame_h: i32,
    pub bpp: u8,
    pub normal_bbox: Rect,
    pub hover_bbox: Rect,
    pub pressed_bbox: Rect,
    pub center_normal: Rgba,
    pub center_hover: Rgba,
    pub center_pressed: Rgba,
}

impl StartOrbDpiSpec {
    pub const fn frame_rect(&self, state: StartOrbState) -> Rect {
        Rect::new(0, (state as i32) * self.frame_h, self.frame_w, self.frame_h)
    }

    pub const fn strip_state_count(&self) -> i32 {
        self.sheet_h / self.frame_h
    }
}

/// Exact 4-DPI Windows 7 Start Orb vertical strips from `Orbs/Windows 7.orb`.
pub const WIN7_ORB_DPI_SPECS: [StartOrbDpiSpec; 4] = [
    StartOrbDpiSpec {
        resource_id: 6805,
        target_dpi: 96,
        sheet_w: 54,
        sheet_h: 162,
        frame_w: 54,
        frame_h: 54,
        bpp: 32,
        normal_bbox: Rect::new(7, 7, 40, 40),
        hover_bbox: Rect::new(0, 0, 54, 54),
        pressed_bbox: Rect::new(0, 0, 54, 54),
        center_normal: Rgba::new(21, 98, 134, 255),
        center_hover: Rgba::new(44, 171, 164, 255),
        center_pressed: Rgba::new(47, 175, 178, 255),
    },
    StartOrbDpiSpec {
        resource_id: 6806,
        target_dpi: 120,
        sheet_w: 66,
        sheet_h: 198,
        frame_w: 66,
        frame_h: 66,
        bpp: 32,
        normal_bbox: Rect::new(11, 11, 44, 44),
        hover_bbox: Rect::new(0, 1, 65, 64),
        pressed_bbox: Rect::new(0, 1, 65, 64),
        center_normal: Rgba::new(20, 93, 128, 255),
        center_hover: Rgba::new(145, 154, 98, 255),
        center_pressed: Rgba::new(111, 148, 115, 255),
    },
    StartOrbDpiSpec {
        resource_id: 6807,
        target_dpi: 144,
        sheet_w: 81,
        sheet_h: 243,
        frame_w: 81,
        frame_h: 81,
        bpp: 32,
        normal_bbox: Rect::new(14, 15, 52, 52),
        hover_bbox: Rect::new(1, 2, 77, 75),
        pressed_bbox: Rect::new(2, 2, 76, 75),
        center_normal: Rgba::new(10, 88, 130, 255),
        center_hover: Rgba::new(184, 209, 168, 255),
        center_pressed: Rgba::new(133, 190, 174, 255),
    },
    StartOrbDpiSpec {
        resource_id: 6808,
        target_dpi: 192,
        sheet_w: 106,
        sheet_h: 318,
        frame_w: 106,
        frame_h: 106,
        bpp: 32,
        normal_bbox: Rect::new(20, 21, 66, 66),
        hover_bbox: Rect::new(3, 5, 98, 96),
        pressed_bbox: Rect::new(3, 5, 98, 96),
        center_normal: Rgba::new(5, 87, 134, 255),
        center_hover: Rgba::new(92, 183, 160, 255),
        center_pressed: Rgba::new(50, 162, 179, 255),
    },
];

/// Exact 4x high-DPI Start Orb PNG strip from `Orbs/e1evenorb-pr.png` (216x648, 3 frames of 216x216).
pub const E1EVEN_ORB_SPEC: StartOrbDpiSpec = StartOrbDpiSpec {
    resource_id: 0,
    target_dpi: 384,
    sheet_w: 216,
    sheet_h: 648,
    frame_w: 216,
    frame_h: 216,
    bpp: 32,
    normal_bbox: Rect::new(34, 34, 149, 149),
    hover_bbox: Rect::new(3, 2, 210, 212),
    pressed_bbox: Rect::new(4, 2, 209, 212),
    center_normal: Rgba::new(0, 89, 128, 255),
    center_hover: Rgba::new(40, 127, 125, 255),
    center_pressed: Rgba::new(23, 119, 132, 255),
};

/// Selects the matching `Windows 7.orb` DPI bitmap resource using UxTheme `TMT_MINDPI` thresholds.
pub const fn select_win7_orb_for_dpi(dpi: u16) -> &'static StartOrbDpiSpec {
    if dpi >= 192 {
        &WIN7_ORB_DPI_SPECS[3]
    } else if dpi >= 144 {
        &WIN7_ORB_DPI_SPECS[2]
    } else if dpi >= 120 {
        &WIN7_ORB_DPI_SPECS[1]
    } else {
        &WIN7_ORB_DPI_SPECS[0]
    }
}

/// Emits the draw call for a Start Orb centered vertically on a taskbar of height `taskbar_h`.
pub fn emit_start_orb_draw_call(
    dpi: u16,
    state: StartOrbState,
    taskbar_y: i32,
    taskbar_h: i32,
) -> StartAllBackDrawCall {
    let spec = select_win7_orb_for_dpi(dpi);
    let src = spec.frame_rect(state);
    // Win 7 Start Orb overflows slightly above/below the 40px taskbar when 54px tall (centered).
    let dst_y = taskbar_y + (taskbar_h - spec.frame_h) / 2;
    StartAllBackDrawCall::BlitSprite {
        tag: "StartOrb",
        resource_id: spec.resource_id,
        src,
        dst: Rect::new(0, dst_y, spec.frame_w, spec.frame_h),
    }
}

// ============================================================================
// Measured Windows 7.msstyles Start Menu, SearchBox & User Picture Specs
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuGeometrySpec {
    pub frame_w: i32,
    pub frame_h: i32,
    pub user_pane_w: i32,
    pub user_pane_h: i32,
    pub user_pane_bottom_h: i32,
    pub prog_list_w: i32,
    pub prog_list_h: i32,
    pub more_programs_w: i32,
    pub more_programs_h: i32,
    pub search_pane_w: i32,
    pub search_pane_h: i32,
    pub places_list_w: i32,
    pub places_list_h: i32,
    pub places_list_bottom_h: i32,
    pub jump_list_w: i32,
    pub jump_list_h: i32,
    pub logoff_pane_w: i32,
    pub logoff_pane_h: i32,
    pub nsc_host_w: i32,
    pub nsc_host_h: i32,
}

/// Exact `TMT_DEFAULTPANESIZE` measurements from `Windows 7.msstyles`.
pub const WIN7_START_MENU_GEOM: StartMenuGeometrySpec = StartMenuGeometrySpec {
    frame_w: 406,
    frame_h: 440,
    user_pane_w: 145,
    user_pane_h: 75,
    user_pane_bottom_h: 44,
    prog_list_w: 261,
    prog_list_h: 383,
    more_programs_w: 261,
    more_programs_h: 30,
    search_pane_w: 261,
    search_pane_h: 54,
    places_list_w: 150,
    places_list_h: 332,
    places_list_bottom_h: 363,
    jump_list_w: 230,
    jump_list_h: 332,
    logoff_pane_w: 150,
    logoff_pane_h: 54,
    nsc_host_w: 411,
    nsc_host_h: 383,
};

/// Exact `TMT_DEFAULTPANESIZE` measurements from `Plain8.msstyles` (flat Win 8.1 Start Menu).
pub const PLAIN8_START_MENU_GEOM: StartMenuGeometrySpec = StartMenuGeometrySpec {
    frame_w: 470,
    frame_h: 440,
    user_pane_w: 145,
    user_pane_h: 75,
    user_pane_bottom_h: 44,
    prog_list_w: 311,
    prog_list_h: 383,
    more_programs_w: 311,
    more_programs_h: 30,
    search_pane_w: 311,
    search_pane_h: 54,
    places_list_w: 195,
    places_list_h: 332,
    places_list_bottom_h: 363,
    jump_list_w: 270,
    jump_list_h: 332,
    logoff_pane_w: 195,
    logoff_pane_h: 54,
    nsc_host_w: 500,
    nsc_host_h: 383,
};

// Windows 7.msstyles StartPanelPriv sprites
pub const WIN7_MORE_PROGRAMS_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 508,
    sheet_w: 12,
    sheet_h: 31,
    image_count: 1,
    sizing_margins: Margins::new(9, 2, 30, 0),
    content_margins: Margins::new(11, 4, 3, 4),
};

pub const WIN7_PROG_LIST_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 516,
    sheet_w: 20,
    sheet_h: 342,
    image_count: 1,
    sizing_margins: Margins::new(12, 6, 11, 0),
    content_margins: Margins::new(9, 2, 11, 0),
};

pub const WIN7_PLACES_LIST_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 519,
    sheet_w: 9,
    sheet_h: 373,
    image_count: 1,
    sizing_margins: Margins::new(0, 8, 8, 0),
    content_margins: Margins::new(5, 4, 0, 0),
};

pub const WIN7_LOGOFF_PANE_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 524,
    sheet_w: 3,
    sheet_h: 54,
    image_count: 1,
    sizing_margins: Margins::new(0, 2, 0, 2),
    content_margins: Margins::new(5, 2, 11, 19),
};

pub const WIN7_LOGOFF_BUTTONS_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 526,
    sheet_w: 5,
    sheet_h: 115,
    image_count: 5,
    sizing_margins: Margins::new(2, 2, 11, 6),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const WIN7_OPEN_BOX_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 527,
    sheet_w: 44,
    sheet_h: 54,
    image_count: 1,
    sizing_margins: Margins::new(24, 19, 23, 29),
    content_margins: Margins::new(20, 17, 11, 19),
};

pub const WIN7_SHUTDOWN_SPLIT_LEFT_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 541,
    sheet_w: 6,
    sheet_h: 296,
    image_count: 4,
    sizing_margins: Margins::new(3, 2, 3, 3),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const WIN7_SHUTDOWN_SPLIT_RIGHT_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 543,
    sheet_w: 4,
    sheet_h: 296,
    image_count: 4,
    sizing_margins: Margins::new(1, 2, 2, 2),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const WIN7_SHUTDOWN_MENU_BTN_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 550,
    sheet_w: 24,
    sheet_h: 72,
    image_count: 3,
    sizing_margins: Margins::new(4, 3, 4, 4),
    content_margins: Margins::new(8, 8, 2, 3),
};

// Windows 7.msstyles SearchBox class (class #26)
pub const WIN7_SEARCHBOX_BORDER_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 624,
    sheet_w: 9,
    sheet_h: 92,
    image_count: 4,
    sizing_margins: Margins::new(3, 5, 5, 5),
    content_margins: Margins::new(2, 2, 1, 1),
};

pub const WIN7_SEARCHBOX_GLYPH_DPI_STRIPS: [(u16, i32, i32, u8); 4] = [
    (625, 18, 54, 3),  // 96 DPI: 18x18 per state
    (626, 22, 66, 3),  // 120 DPI: 22x22 per state
    (627, 27, 81, 3),  // 144 DPI: 27x27 per state
    (628, 36, 108, 3), // 192 DPI: 36x36 per state
];

pub const WIN7_SEARCHBOX_CLEAR_DPI_ICONS: [(u16, i32, i32); 4] = [
    (629, 16, 16),
    (630, 22, 22),
    (631, 27, 27),
    (632, 32, 32),
];

/// Exact 4 RT_BITMAP user picture frames embedded in `Windows 7.msstyles` (32bpp).
pub const WIN7_USER_FRAME_BITMAPS: [(u16, i32, i32, u8); 4] = [
    (7013, 64, 64, 32),
    (7014, 80, 80, 32),
    (7015, 96, 96, 32),
    (7016, 128, 128, 32),
];

// Plain8.msstyles flat Win 8.1 sprites (Light + Dark)
pub const PLAIN8_MORE_PROGRAMS_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 508,
    sheet_w: 12,
    sheet_h: 1,
    image_count: 1,
    sizing_margins: Margins::new(9, 2, 0, 0),
    content_margins: Margins::new(11, 4, 3, 4),
};

pub const PLAIN8_PROG_LIST_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 520,
    sheet_w: 20,
    sheet_h: 10,
    image_count: 1,
    sizing_margins: Margins::new(9, 2, 9, 0),
    content_margins: Margins::new(9, 2, 11, 0),
};

pub const PLAIN8_PLACES_LIST_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 523,
    sheet_w: 2,
    sheet_h: 2,
    image_count: 1,
    sizing_margins: Margins::new(0, 1, 1, 0),
    content_margins: Margins::new(5, 4, 0, 0),
};

pub const PLAIN8_LOGOFF_BUTTONS_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 530,
    sheet_w: 7,
    sheet_h: 35,
    image_count: 5,
    sizing_margins: Margins::new(1, 1, 1, 1),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const PLAIN8_OPEN_BOX_SPRITE: SpriteStripSpec = SpriteStripSpec {
    resource_id: 531,
    sheet_w: 12,
    sheet_h: 11,
    image_count: 1,
    sizing_margins: Margins::new(9, 2, 1, 9),
    content_margins: Margins::new(20, 17, 11, 19),
};

pub const PLAIN8_DARK_LOGOFF_BUTTONS_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 645,
    sheet_w: 3,
    sheet_h: 15,
    image_count: 5,
    sizing_margins: Margins::new(1, 1, 1, 1),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const PLAIN8_DARK_SPLIT_BTN_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 664,
    sheet_w: 3,
    sheet_h: 12,
    image_count: 4,
    sizing_margins: Margins::new(1, 1, 1, 1),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const PLAIN8_DARK_FILL_COLOR: Rgba = Rgba::rgb(0x20, 0x20, 0x20);
pub const PLAIN8_DARK_TEXT_COLOR: Rgba = Rgba::rgb(0xFF, 0xFF, 0xFF);
pub const PLAIN8_DARK_INFOBK_COLOR: Rgba = Rgba::rgb(0xBC, 0x67, 0x22);

// ============================================================================
// Measured TaskBar, TaskBand2, Glow, Stack, Clock & ShowDesktop Specs
// ============================================================================

/// `Taskband2Composited::TaskBand2` `TMT_HIGHLIGHT` (#FF7E00 orange flash) &
/// `TMT_HOTTRACKING` (#33C2FF Aero cyan hover glow).
pub const TASKBAND_FLASH_HIGHLIGHT_COLOR: Rgba = Rgba::rgb(0xFF, 0x7E, 0x00);
pub const TASKBAND_HOVER_GLOW_COLOR: Rgba = Rgba::rgb(0x33, 0xC2, 0xFF);

pub const WIN7_TASKBAND_ITEM_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 574,
    sheet_w: 60,
    sheet_h: 400,
    image_count: 10,
    sizing_margins: Margins::new(3, 3, 3, 3),
    content_margins: Margins::new(10, 10, 4, 4),
};

pub const WIN7_TASKBAND_GROUP_LEFT_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 575,
    sheet_w: 60,
    sheet_h: 280,
    image_count: 7,
    sizing_margins: Margins::new(3, 3, 3, 3),
    content_margins: Margins::new(10, 0, 4, 4),
};

pub const WIN7_TASKBAND_GROUP_CENTER_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 576,
    sheet_w: 60,
    sheet_h: 280,
    image_count: 7,
    sizing_margins: Margins::new(3, 3, 3, 3),
    content_margins: Margins::new(10, 0, 4, 4),
};

pub const WIN7_TASKBAND_GROUP_RIGHT_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 577,
    sheet_w: 60,
    sheet_h: 280,
    image_count: 7,
    sizing_margins: Margins::new(3, 3, 3, 3),
    content_margins: Margins::new(10, 2, 4, 4),
};

pub const WIN7_TASKBAND_PROGRESS_BAR: SpriteStripSpec = SpriteStripSpec {
    resource_id: 578,
    sheet_w: 42,
    sheet_h: 5,
    image_count: 1,
    sizing_margins: Margins::new(2, 3, 2, 2),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const WIN7_TASKBAND_STACK_INDICATOR_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 582,
    sheet_w: 8,
    sheet_h: 120,
    image_count: 3,
    sizing_margins: Margins::new(7, 0, 4, 35),
    content_margins: Margins::new(0, 0, 0, 0),
};
pub const TASKBAND_STACK_INDICATOR_WIDTH: i32 = 9;

pub const PLAIN8_TASKBAND_ITEM_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 581,
    sheet_w: 60,
    sheet_h: 400,
    image_count: 10,
    sizing_margins: Margins::new(3, 3, 3, 3),
    content_margins: Margins::new(10, 10, 4, 4),
};

pub const PLAIN8_TASKBAND_GROUP_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 582,
    sheet_w: 60,
    sheet_h: 280,
    image_count: 7,
    sizing_margins: Margins::new(3, 3, 3, 3),
    content_margins: Margins::new(10, 0, 4, 4),
};

pub const PLAIN8_TASKBAND_STACK_INDICATOR_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 587,
    sheet_w: 8,
    sheet_h: 120,
    image_count: 3,
    sizing_margins: Margins::new(7, 0, 4, 35),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const WIN7_SHOW_DESKTOP_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 598,
    sheet_w: 17,
    sheet_h: 120,
    image_count: 3,
    sizing_margins: Margins::new(2, 2, 15, 2),
    content_margins: Margins::new(0, 0, 0, 0),
};
pub const WIN7_SHOW_DESKTOP_WIDTH: i32 = 14;

pub const PLAIN8_SHOW_DESKTOP_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 611,
    sheet_w: 17,
    sheet_h: 120,
    image_count: 3,
    sizing_margins: Margins::new(2, 2, 15, 2),
    content_margins: Margins::new(0, 0, 0, 0),
};
pub const PLAIN8_SHOW_DESKTOP_WIDTH: i32 = 10;

pub const WIN7_TRAY_CLOCK_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 596,
    sheet_w: 55,
    sheet_h: 87,
    image_count: 3,
    sizing_margins: Margins::new(2, 2, 14, 14),
    content_margins: Margins::new(5, 4, 0, 0),
};

pub const PLAIN8_TRAY_CLOCK_STRIP: SpriteStripSpec = SpriteStripSpec {
    resource_id: 609,
    sheet_w: 55,
    sheet_h: 87,
    image_count: 3,
    sizing_margins: Margins::new(2, 2, 14, 14),
    content_margins: Margins::new(5, 4, 0, 0),
};

pub const WIN7_TASKBAR_BG_BOTTOM: SpriteStripSpec = SpriteStripSpec {
    resource_id: 565,
    sheet_w: 1,
    sheet_h: 3,
    image_count: 1,
    sizing_margins: Margins::new(0, 0, 2, 0),
    content_margins: Margins::new(0, 0, 0, 0),
};

pub const PLAIN8_TASKBAR_BG_BOTTOM: SpriteStripSpec = SpriteStripSpec {
    resource_id: 576,
    sheet_w: 1,
    sheet_h: 40,
    image_count: 1,
    sizing_margins: Margins::new(0, 0, 2, 0),
    content_margins: Margins::new(0, 0, 0, 0),
};

// ============================================================================
// Measured Draw-Call Emitters (Start Menu + TaskBand2)
// ============================================================================

/// Emits the complete measured Start Menu draw-call list for either Windows 7 Aero
/// or Plain8 (Light/Dark), anchored above the taskbar at `(0, taskbar_y - frame_h)`.
pub fn emit_start_menu_draw_calls(
    theme: ThemeKind,
    taskbar_y: i32,
    search_state: u8,
    shutdown_state: u8,
) -> Vec<StartAllBackDrawCall> {
    let geom = match theme {
        ThemeKind::Windows7Aero => WIN7_START_MENU_GEOM,
        ThemeKind::Plain8Light | ThemeKind::Plain8Dark => PLAIN8_START_MENU_GEOM,
    };
    let origin_y = taskbar_y - geom.frame_h;
    let prog_rect = Rect::new(0, origin_y, geom.prog_list_w, geom.prog_list_h - geom.more_programs_h);
    let more_rect = Rect::new(0, prog_rect.bottom(), geom.more_programs_w, geom.more_programs_h);
    let search_rect = Rect::new(0, more_rect.bottom(), geom.search_pane_w, geom.search_pane_h);
    let places_x = geom.prog_list_w;
    let places_rect = Rect::new(places_x, origin_y, geom.places_list_w, geom.places_list_h);
    let logoff_rect = Rect::new(places_x, places_rect.bottom(), geom.logoff_pane_w, geom.logoff_pane_h);

    let mut calls = Vec::new();

    match theme {
        ThemeKind::Windows7Aero => {
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "StartPanelPriv.ProgList",
                resource_id: WIN7_PROG_LIST_SPRITE.resource_id,
                src: WIN7_PROG_LIST_SPRITE.frame_src_rect(0).unwrap(),
                dst: prog_rect,
                margins: WIN7_PROG_LIST_SPRITE.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "StartPanelPriv.MorePrograms",
                resource_id: WIN7_MORE_PROGRAMS_SPRITE.resource_id,
                src: WIN7_MORE_PROGRAMS_SPRITE.frame_src_rect(0).unwrap(),
                dst: more_rect,
                margins: WIN7_MORE_PROGRAMS_SPRITE.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "StartPanelPriv.OpenBox",
                resource_id: WIN7_OPEN_BOX_SPRITE.resource_id,
                src: WIN7_OPEN_BOX_SPRITE.frame_src_rect(0).unwrap(),
                dst: search_rect,
                margins: WIN7_OPEN_BOX_SPRITE.sizing_margins,
            });
            let search_inner = WIN7_OPEN_BOX_SPRITE.content_margins.inset(search_rect);
            let sb_state = search_state.min(WIN7_SEARCHBOX_BORDER_STRIP.image_count - 1);
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "SearchBox.Border",
                resource_id: WIN7_SEARCHBOX_BORDER_STRIP.resource_id,
                src: WIN7_SEARCHBOX_BORDER_STRIP.frame_src_rect(sb_state).unwrap(),
                dst: search_inner,
                margins: WIN7_SEARCHBOX_BORDER_STRIP.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "StartPanelPriv.PlacesList",
                resource_id: WIN7_PLACES_LIST_SPRITE.resource_id,
                src: WIN7_PLACES_LIST_SPRITE.frame_src_rect(0).unwrap(),
                dst: places_rect,
                margins: WIN7_PLACES_LIST_SPRITE.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "StartPanelPriv.Logoff",
                resource_id: WIN7_LOGOFF_PANE_SPRITE.resource_id,
                src: WIN7_LOGOFF_PANE_SPRITE.frame_src_rect(0).unwrap(),
                dst: logoff_rect,
                margins: WIN7_LOGOFF_PANE_SPRITE.sizing_margins,
            });
            let sd_state = shutdown_state.min(WIN7_SHUTDOWN_MENU_BTN_STRIP.image_count - 1);
            let sd_rect = Rect::new(
                logoff_rect.x + 12,
                logoff_rect.y + 15,
                104,
                WIN7_SHUTDOWN_MENU_BTN_STRIP.frame_height(),
            );
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "StartPanelPriv.ShutdownButton",
                resource_id: WIN7_SHUTDOWN_MENU_BTN_STRIP.resource_id,
                src: WIN7_SHUTDOWN_MENU_BTN_STRIP.frame_src_rect(sd_state).unwrap(),
                dst: sd_rect,
                margins: WIN7_SHUTDOWN_MENU_BTN_STRIP.sizing_margins,
            });
        }
        ThemeKind::Plain8Light | ThemeKind::Plain8Dark => {
            if theme == ThemeKind::Plain8Dark {
                calls.push(StartAllBackDrawCall::FillColor {
                    tag: "StartPanelDark.Backdrop",
                    dst: Rect::new(0, origin_y, geom.frame_w, geom.frame_h),
                    color: PLAIN8_DARK_FILL_COLOR,
                });
            }
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "Plain8.ProgList",
                resource_id: PLAIN8_PROG_LIST_SPRITE.resource_id,
                src: PLAIN8_PROG_LIST_SPRITE.frame_src_rect(0).unwrap(),
                dst: prog_rect,
                margins: PLAIN8_PROG_LIST_SPRITE.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "Plain8.MorePrograms",
                resource_id: PLAIN8_MORE_PROGRAMS_SPRITE.resource_id,
                src: PLAIN8_MORE_PROGRAMS_SPRITE.frame_src_rect(0).unwrap(),
                dst: more_rect,
                margins: PLAIN8_MORE_PROGRAMS_SPRITE.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "Plain8.OpenBox",
                resource_id: PLAIN8_OPEN_BOX_SPRITE.resource_id,
                src: PLAIN8_OPEN_BOX_SPRITE.frame_src_rect(0).unwrap(),
                dst: search_rect,
                margins: PLAIN8_OPEN_BOX_SPRITE.sizing_margins,
            });
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "Plain8.PlacesList",
                resource_id: PLAIN8_PLACES_LIST_SPRITE.resource_id,
                src: PLAIN8_PLACES_LIST_SPRITE.frame_src_rect(0).unwrap(),
                dst: places_rect,
                margins: PLAIN8_PLACES_LIST_SPRITE.sizing_margins,
            });
            let logoff_strip = if theme == ThemeKind::Plain8Dark {
                PLAIN8_DARK_LOGOFF_BUTTONS_STRIP
            } else {
                PLAIN8_LOGOFF_BUTTONS_STRIP
            };
            let st = shutdown_state.min(logoff_strip.image_count - 1);
            let btn_rect = Rect::new(logoff_rect.x + 12, logoff_rect.y + 15, 104, 24);
            calls.push(StartAllBackDrawCall::NineSliceSprite {
                tag: "Plain8.ShutdownButton",
                resource_id: logoff_strip.resource_id,
                src: logoff_strip.frame_src_rect(st).unwrap(),
                dst: btn_rect,
                margins: logoff_strip.sizing_margins,
            });
        }
    }

    calls
}

/// Emits TaskBand2 button + optional hover/flash glow + optional multi-window stack edge indicator.
pub fn emit_taskband_button_draw_calls(
    theme: ThemeKind,
    group_kind: TaskBandGroupKind,
    state: TaskBandButtonState,
    dst: Rect,
    window_stack_count: u8,
) -> Vec<StartAllBackDrawCall> {
    let mut calls = Vec::new();
    let strip = match (theme, group_kind) {
        (ThemeKind::Windows7Aero, TaskBandGroupKind::Single) => WIN7_TASKBAND_ITEM_STRIP,
        (ThemeKind::Windows7Aero, TaskBandGroupKind::GroupLeft) => WIN7_TASKBAND_GROUP_LEFT_STRIP,
        (ThemeKind::Windows7Aero, TaskBandGroupKind::GroupCenter) => {
            WIN7_TASKBAND_GROUP_CENTER_STRIP
        }
        (ThemeKind::Windows7Aero, TaskBandGroupKind::GroupRight) => WIN7_TASKBAND_GROUP_RIGHT_STRIP,
        (ThemeKind::Plain8Light | ThemeKind::Plain8Dark, TaskBandGroupKind::Single) => {
            PLAIN8_TASKBAND_ITEM_STRIP
        }
        (ThemeKind::Plain8Light | ThemeKind::Plain8Dark, _) => PLAIN8_TASKBAND_GROUP_STRIP,
    };

    let state_idx = (state as u8).min(strip.image_count - 1);
    calls.push(StartAllBackDrawCall::NineSliceSprite {
        tag: "TaskBand2.TaskItemButton",
        resource_id: strip.resource_id,
        src: strip.frame_src_rect(state_idx).unwrap(),
        dst,
        margins: strip.sizing_margins,
    });

    // Hover or flash glow overlay using measured TMT_HOTTRACKING / TMT_HIGHLIGHT colors.
    match state {
        TaskBandButtonState::Hover
        | TaskBandButtonState::ActiveHover
        | TaskBandButtonState::PinnedHover => {
            calls.push(StartAllBackDrawCall::GlowOverlay {
                tag: "TaskBand2.HoverGlow",
                dst,
                color: TASKBAND_HOVER_GLOW_COLOR,
                intensity_percent: 65,
            });
        }
        TaskBandButtonState::Flash | TaskBandButtonState::FlashHover => {
            calls.push(StartAllBackDrawCall::GlowOverlay {
                tag: "TaskBand2.FlashHighlight",
                dst,
                color: TASKBAND_FLASH_HIGHLIGHT_COLOR,
                intensity_percent: 100,
            });
        }
        _ => {}
    }

    // Multi-window stack edge indicator (`TaskBand2 p=13`, 8x120 3-state strip, TMT_WIDTH = 9).
    if window_stack_count > 1 {
        let stack_strip = match theme {
            ThemeKind::Windows7Aero => WIN7_TASKBAND_STACK_INDICATOR_STRIP,
            ThemeKind::Plain8Light | ThemeKind::Plain8Dark => PLAIN8_TASKBAND_STACK_INDICATOR_STRIP,
        };
        let stack_state = if matches!(
            state,
            TaskBandButtonState::Hover
                | TaskBandButtonState::ActiveHover
                | TaskBandButtonState::PinnedHover
        ) {
            1
        } else if matches!(
            state,
            TaskBandButtonState::Pressed | TaskBandButtonState::ActivePressed
        ) {
            2
        } else {
            0
        };
        let stack_dst = Rect::new(
            dst.right() - TASKBAND_STACK_INDICATOR_WIDTH,
            dst.y,
            TASKBAND_STACK_INDICATOR_WIDTH,
            dst.h,
        );
        calls.push(StartAllBackDrawCall::NineSliceSprite {
            tag: "TaskBand2.StackEdge",
            resource_id: stack_strip.resource_id,
            src: stack_strip.frame_src_rect(stack_state).unwrap(),
            dst: stack_dst,
            margins: stack_strip.sizing_margins,
        });
    }

    calls
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_archive_inventory_ground_truth() {
        assert_eq!(WIN7_MSSTYLES_PNG_COUNT, 125);
        assert_eq!(WIN7_MSSTYLES_BMP_COUNT, 4);
        assert_eq!(WIN7_MSSTYLES_ICON_COUNT, 15);
        assert_eq!(WIN7_MSSTYLES_VARIANT_PROPS, 780);
        assert_eq!(WIN7_MSSTYLES_CLASS_COUNT, 27);

        assert_eq!(PLAIN8_MSSTYLES_PNG_COUNT, 161);
        assert_eq!(PLAIN8_MSSTYLES_BMP_COUNT, 0);
        assert_eq!(PLAIN8_MSSTYLES_ICON_COUNT, 0);
        assert_eq!(PLAIN8_MSSTYLES_VARIANT_PROPS, 1_076);
        assert_eq!(PLAIN8_MSSTYLES_CLASS_COUNT, 23);

        assert_eq!(WIN7_ORB_BMP_COUNT, 4);
        assert_eq!(RIBBON_LIGHT_SVG_COUNT, 22);
        assert_eq!(RIBBON_DARK_SVG_COUNT, 20);
        // Light theme has 2 extra SVGs: windows.edit.svg and windows.email.svg.
        assert_eq!(RIBBON_LIGHT_SVG_COUNT - RIBBON_DARK_SVG_COUNT, 2);
    }

    #[test]
    fn test_win7_orb_all_four_dpi_strips_and_3_state_math() {
        let expected = [
            (6805u16, 96u16, 54, 162, 54),
            (6806u16, 120u16, 66, 198, 66),
            (6807u16, 144u16, 81, 243, 81),
            (6808u16, 192u16, 106, 318, 106),
        ];

        for (spec, &(res_id, dpi, w, h, fh)) in WIN7_ORB_DPI_SPECS.iter().zip(expected.iter()) {
            assert_eq!(spec.resource_id, res_id);
            assert_eq!(spec.target_dpi, dpi);
            assert_eq!(spec.sheet_w, w);
            assert_eq!(spec.sheet_h, h);
            assert_eq!(spec.frame_w, w);
            assert_eq!(spec.frame_h, fh);
            assert_eq!(spec.bpp, 32);
            assert_eq!(spec.strip_state_count(), 3);
            assert_eq!(spec.sheet_h, spec.frame_h * 3);

            // Exact 3-state vertical strip math: y = state * frame_h.
            assert_eq!(spec.frame_rect(StartOrbState::Normal), Rect::new(0, 0, w, fh));
            assert_eq!(spec.frame_rect(StartOrbState::Hover), Rect::new(0, fh, w, fh));
            assert_eq!(
                spec.frame_rect(StartOrbState::Pressed),
                Rect::new(0, fh * 2, w, fh)
            );

            // Hover & pressed glow must strictly expand beyond the normal orb bbox.
            assert!(spec.hover_bbox.area() > spec.normal_bbox.area());
            assert!(spec.pressed_bbox.area() > spec.normal_bbox.area());
            // Center pixel must be fully opaque and brighten on hover.
            assert_eq!(spec.center_normal.a, 255);
            assert_eq!(spec.center_hover.a, 255);
            assert!(spec.center_hover.g > spec.center_normal.g);
        }
    }

    #[test]
    fn test_e1evenorb_png_4x_scale_parity() {
        assert_eq!(E1EVEN_ORB_SPEC.sheet_w, 216);
        assert_eq!(E1EVEN_ORB_SPEC.sheet_h, 648);
        assert_eq!(E1EVEN_ORB_SPEC.frame_w, 216);
        assert_eq!(E1EVEN_ORB_SPEC.frame_h, 216);
        assert_eq!(E1EVEN_ORB_SPEC.strip_state_count(), 3);

        // Exact 4x scale of the 96-DPI Windows 7 Start Orb (54x162 -> 216x648).
        let orb96 = &WIN7_ORB_DPI_SPECS[0];
        assert_eq!(E1EVEN_ORB_SPEC.sheet_w, orb96.sheet_w * 4);
        assert_eq!(E1EVEN_ORB_SPEC.sheet_h, orb96.sheet_h * 4);
        assert_eq!(
            E1EVEN_ORB_SPEC.frame_rect(StartOrbState::Normal),
            Rect::new(0, 0, 216, 216)
        );
        assert_eq!(
            E1EVEN_ORB_SPEC.frame_rect(StartOrbState::Hover),
            Rect::new(0, 216, 216, 216)
        );
        assert_eq!(
            E1EVEN_ORB_SPEC.frame_rect(StartOrbState::Pressed),
            Rect::new(0, 432, 216, 216)
        );
        assert!(E1EVEN_ORB_SPEC.hover_bbox.area() > E1EVEN_ORB_SPEC.normal_bbox.area());
    }

    #[test]
    fn test_start_orb_dpi_selection_and_taskbar_overflow_placement() {
        assert_eq!(select_win7_orb_for_dpi(96).resource_id, 6805);
        assert_eq!(select_win7_orb_for_dpi(119).resource_id, 6805);
        assert_eq!(select_win7_orb_for_dpi(120).resource_id, 6806);
        assert_eq!(select_win7_orb_for_dpi(144).resource_id, 6807);
        assert_eq!(select_win7_orb_for_dpi(192).resource_id, 6808);

        // On a 1080p screen with a 40px taskbar (y = 1040), the 54px orb centers at y = 1033 (-7px overflow).
        let call = emit_start_orb_draw_call(96, StartOrbState::Hover, 1040, 40);
        assert_eq!(
            call,
            StartAllBackDrawCall::BlitSprite {
                tag: "StartOrb",
                resource_id: 6805,
                src: Rect::new(0, 54, 54, 54),
                dst: Rect::new(0, 1033, 54, 54),
            }
        );
    }

    #[test]
    fn test_win7_start_menu_pane_search_shutdown_geometry() {
        let g = WIN7_START_MENU_GEOM;
        assert_eq!((g.frame_w, g.frame_h), (406, 440));
        assert_eq!((g.prog_list_w, g.prog_list_h), (261, 383));
        assert_eq!((g.more_programs_w, g.more_programs_h), (261, 30));
        assert_eq!((g.search_pane_w, g.search_pane_h), (261, 54));
        assert_eq!((g.places_list_w, g.places_list_h), (150, 332));
        assert_eq!((g.logoff_pane_w, g.logoff_pane_h), (150, 54));
        assert_eq!((g.user_pane_w, g.user_pane_h), (145, 75));
        assert_eq!(g.user_pane_bottom_h, 44);
        assert_eq!(g.places_list_bottom_h, 363);

        // Verify left-column + right-column vertical sums against msstyles panes:
        // PlacesList (332) + UserPane (75) == 407; PlacesListBottom (363) + UserPaneBottom (44) == 407.
        assert_eq!(g.places_list_h + g.user_pane_h, g.places_list_bottom_h + g.user_pane_bottom_h);

        // Verify SearchBox 4-state border strip (9x92 -> 9x23 per state) and 4-DPI glyphs.
        assert_eq!(WIN7_SEARCHBOX_BORDER_STRIP.frame_height(), 23);
        assert_eq!(
            WIN7_SEARCHBOX_BORDER_STRIP.frame_src_rect(3),
            Some(Rect::new(0, 69, 9, 23))
        );
        for &(id, w, h, count) in &WIN7_SEARCHBOX_GLYPH_DPI_STRIPS {
            assert!(id >= 625 && id <= 628);
            assert_eq!(count, 3);
            assert_eq!(h, w * 3);
        }
        assert_eq!(WIN7_SEARCHBOX_CLEAR_DPI_ICONS[0], (629, 16, 16));
        assert_eq!(WIN7_SEARCHBOX_CLEAR_DPI_ICONS[3], (632, 32, 32));

        // Verify Shutdown/Logoff strips: 5-state (5x115 -> 23px), 4-state split (296 -> 74px), 3-state menu (24x72 -> 24px).
        assert_eq!(WIN7_LOGOFF_BUTTONS_STRIP.frame_height(), 23);
        assert_eq!(WIN7_SHUTDOWN_SPLIT_LEFT_STRIP.frame_height(), 74);
        assert_eq!(WIN7_SHUTDOWN_SPLIT_RIGHT_STRIP.frame_height(), 74);
        assert_eq!(WIN7_SHUTDOWN_MENU_BTN_STRIP.frame_height(), 24);

        // Verify 4 embedded 32bpp user frame bitmaps (64, 80, 96, 128).
        assert_eq!(WIN7_USER_FRAME_BITMAPS[0], (7013, 64, 64, 32));
        assert_eq!(WIN7_USER_FRAME_BITMAPS[3], (7016, 128, 128, 32));
    }

    #[test]
    fn test_plain8_flat_win81_metrics_vs_win7() {
        let p8 = PLAIN8_START_MENU_GEOM;
        let w7 = WIN7_START_MENU_GEOM;

        // Plain8 Start Menu is 64px wider (470 vs 406) with the same 440px height.
        assert_eq!(p8.frame_w - w7.frame_w, 64);
        assert_eq!(p8.frame_h, w7.frame_h);
        assert_eq!(p8.prog_list_w - w7.prog_list_w, 50);
        assert_eq!(p8.places_list_w - w7.places_list_w, 45);
        assert_eq!(p8.nsc_host_w, 500);

        // Plain8 replaces glossy Win 7 sprites with ultra-compact flat sprites.
        assert_eq!(PLAIN8_MORE_PROGRAMS_SPRITE.sheet_h, 1);
        assert!(PLAIN8_PROG_LIST_SPRITE.sheet_h < WIN7_PROG_LIST_SPRITE.sheet_h);
        assert_eq!(
            (PLAIN8_PLACES_LIST_SPRITE.sheet_w, PLAIN8_PLACES_LIST_SPRITE.sheet_h),
            (2, 2)
        );
        assert_eq!(PLAIN8_LOGOFF_BUTTONS_STRIP.frame_height(), 7);
        assert_eq!(PLAIN8_DARK_LOGOFF_BUTTONS_STRIP.frame_height(), 3);
        assert_eq!(PLAIN8_DARK_SPLIT_BTN_STRIP.frame_height(), 3);

        // Plain8 ShowDesktop button is 10px wide vs Win 7's 14px.
        assert_eq!(WIN7_SHOW_DESKTOP_WIDTH, 14);
        assert_eq!(PLAIN8_SHOW_DESKTOP_WIDTH, 10);

        // Plain8 Dark palette tokens from StartPanelDark::StartPanelPriv.
        assert_eq!(PLAIN8_DARK_FILL_COLOR, Rgba::rgb(0x20, 0x20, 0x20));
        assert_eq!(PLAIN8_DARK_TEXT_COLOR, Rgba::rgb(0xFF, 0xFF, 0xFF));
        assert_eq!(PLAIN8_DARK_INFOBK_COLOR, Rgba::rgb(0xBC, 0x67, 0x22));
    }

    #[test]
    fn test_taskband_button_glow_stack_draw_calls() {
        // Both themes share exact 60x40 per-state TaskItemButton (10-state 60x400) and
        // 60x40 per-state Group buttons (7-state 60x280) and 8x40 stack indicator (3-state 8x120).
        assert_eq!(WIN7_TASKBAND_ITEM_STRIP.frame_height(), 40);
        assert_eq!(PLAIN8_TASKBAND_ITEM_STRIP.frame_height(), 40);
        assert_eq!(WIN7_TASKBAND_GROUP_LEFT_STRIP.frame_height(), 40);
        assert_eq!(WIN7_TASKBAND_GROUP_CENTER_STRIP.frame_height(), 40);
        assert_eq!(WIN7_TASKBAND_GROUP_RIGHT_STRIP.frame_height(), 40);
        assert_eq!(PLAIN8_TASKBAND_GROUP_STRIP.frame_height(), 40);
        assert_eq!(WIN7_TASKBAND_STACK_INDICATOR_STRIP.frame_height(), 40);
        assert_eq!(PLAIN8_TASKBAND_STACK_INDICATOR_STRIP.frame_height(), 40);
        assert_eq!(WIN7_TASKBAND_PROGRESS_BAR.sheet_w, 42);
        assert_eq!(WIN7_TASKBAND_PROGRESS_BAR.sheet_h, 5);
        assert_eq!(WIN7_TRAY_CLOCK_STRIP.frame_height(), 29);
        assert_eq!(PLAIN8_TRAY_CLOCK_STRIP.frame_height(), 29);
        assert_eq!(WIN7_SHOW_DESKTOP_STRIP.frame_height(), 40);
        assert_eq!(PLAIN8_SHOW_DESKTOP_STRIP.frame_height(), 40);
        assert_eq!(WIN7_TASKBAR_BG_BOTTOM.sheet_h, 3);
        assert_eq!(PLAIN8_TASKBAR_BG_BOTTOM.sheet_h, 40);

        let btn_dst = Rect::new(60, 1040, 160, 40);

        // Single hovered button with 3 stacked windows -> button + cyan glow + stack edge.
        let hover_stack = emit_taskband_button_draw_calls(
            ThemeKind::Windows7Aero,
            TaskBandGroupKind::Single,
            TaskBandButtonState::Hover,
            btn_dst,
            3,
        );
        assert_eq!(hover_stack.len(), 3);
        assert_eq!(
            hover_stack[0],
            StartAllBackDrawCall::NineSliceSprite {
                tag: "TaskBand2.TaskItemButton",
                resource_id: 574,
                src: Rect::new(0, 40, 60, 40),
                dst: btn_dst,
                margins: Margins::new(3, 3, 3, 3),
            }
        );
        assert_eq!(
            hover_stack[1],
            StartAllBackDrawCall::GlowOverlay {
                tag: "TaskBand2.HoverGlow",
                dst: btn_dst,
                color: TASKBAND_HOVER_GLOW_COLOR,
                intensity_percent: 65,
            }
        );
        assert_eq!(
            hover_stack[2],
            StartAllBackDrawCall::NineSliceSprite {
                tag: "TaskBand2.StackEdge",
                resource_id: 582,
                src: Rect::new(0, 40, 8, 40),
                dst: Rect::new(211, 1040, 9, 40),
                margins: Margins::new(7, 0, 4, 35),
            }
        );

        // Flashing unstacked button -> button (state 6 -> y=240) + orange #FF7E00 highlight, no stack edge.
        let flash = emit_taskband_button_draw_calls(
            ThemeKind::Plain8Light,
            TaskBandGroupKind::Single,
            TaskBandButtonState::Flash,
            btn_dst,
            1,
        );
        assert_eq!(flash.len(), 2);
        assert_eq!(
            flash[0],
            StartAllBackDrawCall::NineSliceSprite {
                tag: "TaskBand2.TaskItemButton",
                resource_id: 581,
                src: Rect::new(0, 240, 60, 40),
                dst: btn_dst,
                margins: Margins::new(3, 3, 3, 3),
            }
        );
        assert_eq!(
            flash[1],
            StartAllBackDrawCall::GlowOverlay {
                tag: "TaskBand2.FlashHighlight",
                dst: btn_dst,
                color: TASKBAND_FLASH_HIGHLIGHT_COLOR,
                intensity_percent: 100,
            }
        );
    }

    #[test]
    fn test_nine_slice_decomposition_exact_area_and_bounds() {
        let specs_and_dsts = [
            (WIN7_TASKBAND_ITEM_STRIP, 0u8, Rect::new(60, 1040, 160, 40)),
            (WIN7_SEARCHBOX_BORDER_STRIP, 1u8, Rect::new(20, 997, 224, 24)),
            (WIN7_SHUTDOWN_MENU_BTN_STRIP, 0u8, Rect::new(273, 1001, 104, 24)),
            (WIN7_OPEN_BOX_SPRITE, 0u8, Rect::new(0, 986, 261, 54)),
            (PLAIN8_PROG_LIST_SPRITE, 0u8, Rect::new(0, 600, 311, 353)),
        ];

        for (strip, state, dst) in specs_and_dsts {
            let src = strip.frame_src_rect(state).unwrap();
            let patches = build_nine_slice_patches(src, dst, strip.sizing_margins);
            assert!(!patches.is_empty());

            let total_area: i64 = patches.iter().map(|p| p.dst.area()).sum();
            assert_eq!(
                total_area,
                dst.area(),
                "9-slice patches for resource {} must tile dst area exactly",
                strip.resource_id
            );

            for patch in &patches {
                assert!(src.contains_rect(patch.src));
                assert!(dst.contains_rect(patch.dst));
                assert!(patch.src.w > 0 && patch.src.h > 0);
                assert!(patch.dst.w > 0 && patch.dst.h > 0);
            }
        }
    }

    #[test]
    fn test_start_menu_draw_streams_for_all_three_themes() {
        let w7_calls = emit_start_menu_draw_calls(ThemeKind::Windows7Aero, 1040, 1, 0);
        assert_eq!(w7_calls.len(), 7);

        let p8_light_calls = emit_start_menu_draw_calls(ThemeKind::Plain8Light, 1040, 0, 1);
        assert_eq!(p8_light_calls.len(), 5);

        let p8_dark_calls = emit_start_menu_draw_calls(ThemeKind::Plain8Dark, 1040, 0, 2);
        assert_eq!(p8_dark_calls.len(), 6);
        assert_eq!(
            p8_dark_calls[0],
            StartAllBackDrawCall::FillColor {
                tag: "StartPanelDark.Backdrop",
                dst: Rect::new(0, 600, 470, 440),
                color: PLAIN8_DARK_FILL_COLOR,
            }
        );
    }
}
