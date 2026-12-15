#![forbid(unsafe_code)]

//! Windows 8.1 Window Chrome and Full-Screen Metro Start Screen.
//!
//! Implements the distinct visual and interactive design of Windows 8.1 (`aero.msstyles`
//! flat Metro desktop chrome and `twinui.dll` full-screen Start Screen):
//!
//! 1. **Windows 8.1 Window Chrome** (`render_win81_window_frame_rgba32`,
//!    `win81_caption_button_rects`, `win81_title_metrics`, `win81_hit_test_frame`):
//!    - 8px flat colored side and bottom borders (`border = 8`, `caption_h = 30`),
//!      crisp 1px darker outer border (`#4A7FA8` active, `#BCBCBC` inactive),
//!      sharp 90-degree corners (zero corner rounding).
//!    - Active titlebar/border fill `#74B0D8` (classic Windows 8.1 sky-blue default)
//!      or `#5B9BD5`; inactive fill `#EBEBEB` with `#666666` title text.
//!    - Horizontally centered window title between the 16x16 top-left icon and the
//!      97px top-right caption buttons.
//!    - Authentic Windows 8.1 caption buttons anchored flush at `y = win_y + 1`,
//!      height `20px`:
//!      - Close (`X`): `45x20`, always brick-red `#C75050` on active windows
//!        (`#E04343` hover, `#993D3D` pressed; muted `#BCBCBC` on inactive,
//!        turning `#E04343` on hover) with crisp white `X`.
//!      - Maximize (`[]`): `26x20` (`#3665B3` hover with white glyph, `#244A8A` press).
//!      - Minimize (`_`): `26x20` (`#3665B3` hover with white glyph, `#244A8A` press).
//!
//! 2. **Windows 8.1 Full-Screen Metro Start Screen** (`Win81StartScreen`,
//!    `render_win81_start_screen_rgba32`):
//!    - Covers the entire `(screen_w, screen_h)` desktop including over the taskbar.
//!    - Deep Windows 8.1 indigo (`#180052`) or teal (`#004B50`) background with
//!      subtle diagonal Metro geometric accent ribbons.
//!    - Top-left (`x = 56, y = 34`): large light `"Start"` title (`#FFFFFF`).
//!    - Top-right: `"Darcy Reed"` user name, square `36x36` avatar slot,
//!      `32x32` Power button, and `32x32` Search button.
//!    - Metro Live Tiles grid (0px corner radius, `8px` spacing, crisp `2px` white
//!      hover/focus border) with all 12 authentic desktop/inbox tiles including
//!      wide `248x120` `Desktop` wallpaper preview tile.
//!    - Bottom-left (`x = 56, y = screen_h - 48`): circular All Apps toggle button
//!      switching between `StartTiles` and alphabetical `AllApps` grid.
//!    - Full `hit_test(x, y) -> Win81StartHit`.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::ported::text_render::{
    draw_text_rgba32, measure_text_px as host_measure_text_px, TextStyle,
};

// ============================================================================
// Exact Windows 8.1 Metrics & Color Constants (0xAARRGGBB)
// ============================================================================

/// Side and bottom flat colored window border thickness in pixels.
pub const WIN81_BORDER_WIDTH: i32 = 8;
/// Top window caption bar height in pixels.
pub const WIN81_CAPTION_HEIGHT: i32 = 30;
/// Top offset of caption buttons from the window top edge (`y = win_y + 1`).
pub const WIN81_CAPTION_BTN_Y_OFFSET: i32 = 1;
/// Height of Windows 8.1 caption buttons in pixels.
pub const WIN81_CAPTION_BTN_HEIGHT: i32 = 20;
/// Width of the Windows 8.1 Minimize caption button in pixels.
pub const WIN81_MIN_BTN_WIDTH: i32 = 26;
/// Width of the Windows 8.1 Maximize/Restore caption button in pixels.
pub const WIN81_MAX_BTN_WIDTH: i32 = 26;
/// Width of the Windows 8.1 Close caption button in pixels.
pub const WIN81_CLOSE_BTN_WIDTH: i32 = 45;
/// Combined width of all three caption buttons (`26 + 26 + 45 = 97`).
pub const WIN81_CAPTION_BUTTONS_TOTAL_WIDTH: i32 =
    WIN81_MIN_BTN_WIDTH + WIN81_MAX_BTN_WIDTH + WIN81_CLOSE_BTN_WIDTH;
/// Window top-left icon size in pixels.
pub const WIN81_WINDOW_ICON_SIZE: i32 = 16;

/// Classic Windows 8.1 default active sky-blue titlebar and border fill.
pub const WIN81_ACTIVE_SKY_BLUE: u32 = 0xFF74_B0D8;
/// Alternate Windows 8.1 steel-blue active titlebar and border fill.
pub const WIN81_ACTIVE_STEEL_BLUE: u32 = 0xFF5B_9BD5;
/// Crisp 1px outer border color for active Windows 8.1 windows.
pub const WIN81_ACTIVE_OUTER_BORDER: u32 = 0xFF4A_7FA8;
/// Inactive Windows 8.1 titlebar and border fill.
pub const WIN81_INACTIVE_BG: u32 = 0xFFEB_EBEB;
/// Crisp 1px outer border color for inactive Windows 8.1 windows.
pub const WIN81_INACTIVE_OUTER_BORDER: u32 = 0xFFBC_BCBC;
/// Active title text on light sky-blue caption bar.
pub const WIN81_ACTIVE_TITLE_TEXT: u32 = 0xFF00_0000;
/// Inactive title text color.
pub const WIN81_INACTIVE_TITLE_TEXT: u32 = 0xFF66_6666;

/// Close button (`45x20`) normal brick-red fill on active windows.
pub const WIN81_CLOSE_ACTIVE_BG: u32 = 0xFFC7_5050;
/// Close button hover fill (active and inactive windows).
pub const WIN81_CLOSE_HOVER_BG: u32 = 0xFFE0_4343;
/// Close button pressed fill.
pub const WIN81_CLOSE_PRESSED_BG: u32 = 0xFF99_3D3D;
/// Close button normal muted-gray fill on inactive windows.
pub const WIN81_CLOSE_INACTIVE_BG: u32 = 0xFFBC_BCBC;

/// Minimize and Maximize button hover fill.
pub const WIN81_MINMAX_HOVER_BG: u32 = 0xFF36_65B3;
/// Minimize and Maximize button pressed fill.
pub const WIN81_MINMAX_PRESSED_BG: u32 = 0xFF24_4A8A;

/// Deep Windows 8.1 Metro Start Screen indigo background.
pub const WIN81_START_BG_INDIGO: u32 = 0xFF18_0052;
/// Deep Windows 8.1 Metro Start Screen teal background.
pub const WIN81_START_BG_TEAL: u32 = 0xFF00_4B50;

/// Metro tile medium dimension (`120x120`).
pub const WIN81_TILE_MEDIUM_SIZE: i32 = 120;
/// Metro tile wide width (`248x120`, equal to `2 * 120 + 8`).
pub const WIN81_TILE_WIDE_WIDTH: i32 = 248;
/// Spacing between adjacent Metro tiles (`8px`).
pub const WIN81_TILE_GAP: i32 = 8;

/// Start screen header left margin (`x = 56`).
pub const WIN81_START_MARGIN_X: i32 = 56;
/// Start screen `"Start"` title top y (`y = 34`).
pub const WIN81_START_TITLE_Y: i32 = 34;
/// Start screen top-right avatar square size (`36x36`).
pub const WIN81_START_AVATAR_SIZE: i32 = 36;
/// Start screen top-right Power and Search button size (`32x32`).
pub const WIN81_START_ACTION_BTN_SIZE: i32 = 32;
/// Start screen bottom-left circular All Apps toggle diameter (`32x32`).
pub const WIN81_ALL_APPS_BTN_SIZE: i32 = 32;
/// Start screen bottom-left circular All Apps toggle bottom offset (`screen_h - 48`).
pub const WIN81_ALL_APPS_BTN_BOTTOM_OFFSET: i32 = 48;

// ============================================================================
// Core Geometry & State Types
// ============================================================================

/// Integer screen-space rectangle in pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Win81Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Win81Rect {
    /// Creates a new rectangle.
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    /// Exclusive right edge (`x + w`).
    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    /// Exclusive bottom edge (`y + h`).
    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    /// Returns `true` if the rectangle has zero or negative area.
    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    /// Returns `true` if `(px, py)` lies inside `[x, x + w) x [y, y + h)`.
    pub const fn contains(self, px: i32, py: i32) -> bool {
        !self.is_empty() && px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    /// Returns `true` if two rectangles overlap with positive area.
    pub const fn intersects(self, other: Self) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// Interactive state of a Windows 8.1 caption button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Win81CaptionButtonState {
    #[default]
    Normal,
    Hovered,
    Pressed,
    Disabled,
}

/// Hit-test region for a Windows 8.1 window frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win81CaptionHit {
    None,
    SystemMenuIcon,
    TitleBar,
    Minimize,
    Maximize,
    Close,
    Border,
    Client,
}

/// Computed layout metrics for the horizontally centered Windows 8.1 titlebar text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win81TitleMetrics {
    /// 16x16 top-left window icon rectangle.
    pub icon_rect: Win81Rect,
    /// Available horizontal band between icon and caption buttons.
    pub band_rect: Win81Rect,
    /// Centered X origin for drawing the title string (clamped to `band_rect.x`).
    pub title_x: i32,
    /// Vertically centered Y origin for drawing the title string.
    pub title_y: i32,
    /// Measured title width in pixels before clipping.
    pub text_width: i32,
}

/// Parameters for rendering a Windows 8.1 desktop window frame into an ARGB32 framebuffer.
#[derive(Debug, Clone, Copy)]
pub struct Win81WindowFrameParams<'a> {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub title: &'a str,
    pub active: bool,
    pub maximized: bool,
    /// Active titlebar and 8px border fill color (defaults to `WIN81_ACTIVE_SKY_BLUE`).
    pub accent_color: u32,
    /// Active 1px outer border color (defaults to `WIN81_ACTIVE_OUTER_BORDER`).
    pub active_outer_border: u32,
    pub min_state: Win81CaptionButtonState,
    pub max_state: Win81CaptionButtonState,
    pub close_state: Win81CaptionButtonState,
    /// Optional 16x16 ARGB32 (`0xAARRGGBB`) icon buffer (256 pixels).
    pub icon_rgba: Option<&'a [u32]>,
}

impl<'a> Win81WindowFrameParams<'a> {
    /// Creates default Windows 8.1 window frame parameters using the classic sky-blue theme.
    pub const fn new(x: i32, y: i32, w: i32, h: i32, title: &'a str, active: bool) -> Self {
        Self {
            x,
            y,
            w,
            h,
            title,
            active,
            maximized: false,
            accent_color: WIN81_ACTIVE_SKY_BLUE,
            active_outer_border: WIN81_ACTIVE_OUTER_BORDER,
            min_state: Win81CaptionButtonState::Normal,
            max_state: Win81CaptionButtonState::Normal,
            close_state: Win81CaptionButtonState::Normal,
            icon_rgba: None,
        }
    }
}

// ============================================================================
// Part 1: Windows 8.1 Window Chrome Geometry, Hit-Testing & Renderer
// ============================================================================

/// Returns the exact Windows 8.1 caption button rectangles `(min_rect, max_rect, close_rect)`.
///
/// All three buttons are anchored flush at `y = win_y + 1` with height `20px` and
/// aligned to the inner edge of the right 8px border:
/// - Minimize: `26x20`
/// - Maximize/Restore: `26x20`
/// - Close: `45x20`
pub const fn win81_caption_button_rects(
    win_x: i32,
    win_y: i32,
    win_w: i32,
) -> (Win81Rect, Win81Rect, Win81Rect) {
    let btn_y = win_y + WIN81_CAPTION_BTN_Y_OFFSET;
    let close_x = win_x + win_w - WIN81_BORDER_WIDTH - WIN81_CLOSE_BTN_WIDTH;
    let max_x = close_x - WIN81_MAX_BTN_WIDTH;
    let min_x = max_x - WIN81_MIN_BTN_WIDTH;

    let min_rect = Win81Rect::new(min_x, btn_y, WIN81_MIN_BTN_WIDTH, WIN81_CAPTION_BTN_HEIGHT);
    let max_rect = Win81Rect::new(max_x, btn_y, WIN81_MAX_BTN_WIDTH, WIN81_CAPTION_BTN_HEIGHT);
    let close_rect = Win81Rect::new(
        close_x,
        btn_y,
        WIN81_CLOSE_BTN_WIDTH,
        WIN81_CAPTION_BTN_HEIGHT,
    );
    (min_rect, max_rect, close_rect)
}

/// Returns the inner client area rectangle inside the Windows 8.1 8px borders and 30px caption.
pub const fn win81_client_rect(win_x: i32, win_y: i32, win_w: i32, win_h: i32) -> Win81Rect {
    let cw = win_w - WIN81_BORDER_WIDTH * 2;
    let ch = win_h - WIN81_CAPTION_HEIGHT - WIN81_BORDER_WIDTH;
    Win81Rect::new(
        win_x + WIN81_BORDER_WIDTH,
        win_y + WIN81_CAPTION_HEIGHT,
        if cw > 0 { cw } else { 0 },
        if ch > 0 { ch } else { 0 },
    )
}

/// Computes the horizontally centered Windows 8.1 title metrics between the 16x16
/// top-left icon and the 97px top-right caption buttons.
pub fn win81_title_metrics(win_x: i32, win_y: i32, win_w: i32, title: &str) -> Win81TitleMetrics {
    let icon_rect = Win81Rect::new(
        win_x + WIN81_BORDER_WIDTH,
        win_y + (WIN81_CAPTION_HEIGHT - WIN81_WINDOW_ICON_SIZE) / 2,
        WIN81_WINDOW_ICON_SIZE,
        WIN81_WINDOW_ICON_SIZE,
    );
    let (min_rect, _, _) = win81_caption_button_rects(win_x, win_y, win_w);

    let band_left = icon_rect.right() + 6;
    let band_right = min_rect.x - 6;
    let band_w = (band_right - band_left).max(0);
    let band_rect = Win81Rect::new(band_left, win_y + 1, band_w, WIN81_CAPTION_HEIGHT - 2);

    let text_width = host_measure_text_px(title, WIN81_TITLE_TEXT_STYLE);
    let centered_offset = ((band_w - text_width).max(0)) / 2;
    let title_x = band_left + centered_offset;
    let title_y = win_y + (WIN81_CAPTION_HEIGHT - WIN81_TITLE_TEXT_STYLE.size_px as i32) / 2;

    Win81TitleMetrics {
        icon_rect,
        band_rect,
        title_x,
        title_y,
        text_width,
    }
}

/// Hit-tests a screen point `(px, py)` against a Windows 8.1 window frame.
pub const fn win81_hit_test_frame(
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
    px: i32,
    py: i32,
) -> Win81CaptionHit {
    let outer = Win81Rect::new(win_x, win_y, win_w, win_h);
    if !outer.contains(px, py) {
        return Win81CaptionHit::None;
    }

    let (min_rect, max_rect, close_rect) = win81_caption_button_rects(win_x, win_y, win_w);
    if close_rect.contains(px, py) {
        return Win81CaptionHit::Close;
    }
    if max_rect.contains(px, py) {
        return Win81CaptionHit::Maximize;
    }
    if min_rect.contains(px, py) {
        return Win81CaptionHit::Minimize;
    }

    let icon_rect = Win81Rect::new(
        win_x + WIN81_BORDER_WIDTH,
        win_y + (WIN81_CAPTION_HEIGHT - WIN81_WINDOW_ICON_SIZE) / 2,
        WIN81_WINDOW_ICON_SIZE,
        WIN81_WINDOW_ICON_SIZE,
    );
    if icon_rect.contains(px, py) {
        return Win81CaptionHit::SystemMenuIcon;
    }

    let client = win81_client_rect(win_x, win_y, win_w, win_h);
    if client.contains(px, py) {
        return Win81CaptionHit::Client;
    }

    let caption = Win81Rect::new(
        win_x + WIN81_BORDER_WIDTH,
        win_y + 1,
        win_w - WIN81_BORDER_WIDTH * 2,
        WIN81_CAPTION_HEIGHT - 1,
    );
    if caption.contains(px, py) {
        return Win81CaptionHit::TitleBar;
    }

    Win81CaptionHit::Border
}

/// Renders an authentic 1:1 Windows 8.1 window frame into an ARGB32 (`0xAARRGGBB`) framebuffer.
///
/// The client area inside `(x + 8, y + 30, w - 16, h - 38)` is preserved untouched so the
/// caller can render or composite client content before or after the frame.
pub fn render_win81_window_frame_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    params: &Win81WindowFrameParams<'_>,
) {
    if params.w <= 0 || params.h <= 0 || fb_w == 0 || fb_h == 0 {
        return;
    }

    let x = params.x;
    let y = params.y;
    let w = params.w;
    let h = params.h;

    let frame_fill = if params.active {
        params.accent_color
    } else {
        WIN81_INACTIVE_BG
    };
    let outer_border = if params.active {
        params.active_outer_border
    } else {
        WIN81_INACTIVE_OUTER_BORDER
    };

    // 1. Flat 30px top caption bar and 8px left/right/bottom borders (sharp 90-degree corners).
    let caption_h = WIN81_CAPTION_HEIGHT.min(h);
    fill_rect(fb, fb_w, fb_h, x, y, w, caption_h, frame_fill);

    let side_h = (h - caption_h).max(0);
    let left_w = WIN81_BORDER_WIDTH.min(w);
    fill_rect(fb, fb_w, fb_h, x, y + caption_h, left_w, side_h, frame_fill);

    let right_x = (x + w - WIN81_BORDER_WIDTH).max(x + left_w);
    let right_w = (x + w - right_x).max(0);
    fill_rect(
        fb,
        fb_w,
        fb_h,
        right_x,
        y + caption_h,
        right_w,
        side_h,
        frame_fill,
    );

    let bottom_y = (y + h - WIN81_BORDER_WIDTH).max(y + caption_h);
    let bottom_h = (y + h - bottom_y).max(0);
    fill_rect(fb, fb_w, fb_h, x, bottom_y, w, bottom_h, frame_fill);

    // 2. Crisp 1px darker outer border with sharp 90-degree corners (zero rounding).
    stroke_rect_1px(fb, fb_w, fb_h, x, y, w, h, outer_border);

    // 3. Subtle 1px inner border framing the client rectangle.
    let client = win81_client_rect(x, y, w, h);
    if !client.is_empty() {
        let inner_border = if params.active {
            darken_color(frame_fill, 24)
        } else {
            0xFFD0_D0D0
        };
        stroke_rect_1px(
            fb,
            fb_w,
            fb_h,
            client.x - 1,
            client.y - 1,
            client.w + 2,
            client.h + 2,
            inner_border,
        );
    }

    // 4. Top-left 16x16 window icon (only drawn when caller provides icon_rgba;
    // when None, leave the slot as clean titlebar background so the host WM can
    // composite the real app icon without a placeholder icon poking out behind it).
    let title_metrics = win81_title_metrics(x, y, w, params.title);
    if let Some(icon) = params.icon_rgba {
        if icon.len() >= (WIN81_WINDOW_ICON_SIZE * WIN81_WINDOW_ICON_SIZE) as usize {
            blit_argb32(
                fb,
                fb_w,
                fb_h,
                icon,
                WIN81_WINDOW_ICON_SIZE,
                WIN81_WINDOW_ICON_SIZE,
                title_metrics.icon_rect.x,
                title_metrics.icon_rect.y,
            );
        }
    }

    // 5. Horizontally centered window title text clipped to the band between icon and buttons.
    let title_color = if params.active {
        if is_dark_color(frame_fill) {
            0xFFFF_FFFF
        } else {
            WIN81_ACTIVE_TITLE_TEXT
        }
    } else {
        WIN81_INACTIVE_TITLE_TEXT
    };
    if !title_metrics.band_rect.is_empty() {
        draw_text_argb32_clipped(
            fb,
            fb_w,
            fb_h,
            title_metrics.title_x,
            title_metrics.title_y,
            params.title,
            title_color,
            WIN81_TITLE_TEXT_STYLE,
            title_metrics.band_rect,
        );
    }

    // 6. Exact Windows 8.1 caption buttons: Minimize (26x20), Maximize (26x20), Close (45x20).
    let (min_rect, max_rect, close_rect) = win81_caption_button_rects(x, y, w);
    let base_glyph_color = if params.active {
        if is_dark_color(frame_fill) {
            0xFFFF_FFFF
        } else {
            0xFF00_0000
        }
    } else {
        WIN81_INACTIVE_TITLE_TEXT
    };

    render_win81_minmax_button(
        fb,
        fb_w,
        fb_h,
        min_rect,
        params.min_state,
        base_glyph_color,
        false,
        false,
    );
    render_win81_minmax_button(
        fb,
        fb_w,
        fb_h,
        max_rect,
        params.max_state,
        base_glyph_color,
        true,
        params.maximized,
    );
    render_win81_close_button(fb, fb_w, fb_h, close_rect, params.active, params.close_state);
}

#[allow(clippy::too_many_arguments)]
fn render_win81_minmax_button(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: Win81Rect,
    state: Win81CaptionButtonState,
    normal_glyph: u32,
    is_maximize: bool,
    maximized: bool,
) {
    let (bg_opt, glyph_color) = match state {
        Win81CaptionButtonState::Normal => (None, normal_glyph),
        Win81CaptionButtonState::Hovered => (Some(WIN81_MINMAX_HOVER_BG), 0xFFFF_FFFF),
        Win81CaptionButtonState::Pressed => (Some(WIN81_MINMAX_PRESSED_BG), 0xFFFF_FFFF),
        Win81CaptionButtonState::Disabled => (None, 0xFF88_8888),
    };

    if let Some(bg) = bg_opt {
        fill_rect(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, bg);
    }

    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;

    if !is_maximize {
        // Minimize glyph: crisp 8x2 horizontal bar near lower middle.
        fill_rect(fb, fb_w, fb_h, cx - 4, cy + 2, 8, 2, glyph_color);
    } else if !maximized {
        // Maximize glyph: crisp 9x8 window outline with 2px top bar.
        let gx = cx - 4;
        let gy = cy - 4;
        fill_rect(fb, fb_w, fb_h, gx, gy, 9, 2, glyph_color);
        fill_rect(fb, fb_w, fb_h, gx, gy + 7, 9, 1, glyph_color);
        fill_rect(fb, fb_w, fb_h, gx, gy, 1, 8, glyph_color);
        fill_rect(fb, fb_w, fb_h, gx + 8, gy, 1, 8, glyph_color);
    } else {
        // Restore glyph: overlapping back and front mini-windows.
        let bx = cx - 2;
        let by = cy - 4;
        fill_rect(fb, fb_w, fb_h, bx, by, 7, 2, glyph_color);
        fill_rect(fb, fb_w, fb_h, bx + 6, by, 1, 6, glyph_color);
        fill_rect(fb, fb_w, fb_h, bx + 4, by + 5, 3, 1, glyph_color);

        let fx = cx - 4;
        let fy = cy - 2;
        fill_rect(fb, fb_w, fb_h, fx, fy, 7, 2, glyph_color);
        fill_rect(fb, fb_w, fb_h, fx, fy + 5, 7, 1, glyph_color);
        fill_rect(fb, fb_w, fb_h, fx, fy, 1, 6, glyph_color);
        fill_rect(fb, fb_w, fb_h, fx + 6, fy, 1, 6, glyph_color);
    }
}

fn render_win81_close_button(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: Win81Rect,
    active: bool,
    state: Win81CaptionButtonState,
) {
    // Authentic Windows 8.1 Close button: ALWAYS brick-red #C75050 on active windows,
    // muted gray #BCBCBC on inactive windows, turning #E04343 on hover and #993D3D on press.
    let bg = match state {
        Win81CaptionButtonState::Hovered => WIN81_CLOSE_HOVER_BG,
        Win81CaptionButtonState::Pressed => WIN81_CLOSE_PRESSED_BG,
        Win81CaptionButtonState::Disabled => WIN81_CLOSE_INACTIVE_BG,
        Win81CaptionButtonState::Normal => {
            if active {
                WIN81_CLOSE_ACTIVE_BG
            } else {
                WIN81_CLOSE_INACTIVE_BG
            }
        }
    };
    fill_rect(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, bg);

    // Crisp white 8x8 'X' glyph (2px diagonal strokes) centered in the 45x20 button.
    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;
    let x0 = cx - 4;
    let y0 = cy - 4;
    for i in 0..8 {
        put_pixel(fb, fb_w, fb_h, x0 + i, y0 + i, 0xFFFF_FFFF);
        put_pixel(fb, fb_w, fb_h, x0 + i + 1, y0 + i, 0xFFFF_FFFF);
        put_pixel(fb, fb_w, fb_h, x0 + 7 - i, y0 + i, 0xFFFF_FFFF);
        put_pixel(fb, fb_w, fb_h, x0 + 8 - i, y0 + i, 0xFFFF_FFFF);
    }
}

// ============================================================================
// Part 2: Windows 8.1 Full-Screen Metro Start Screen
// ============================================================================

/// Authentic Windows 8.1 Start Screen color theme presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Win81StartTheme {
    /// Deep Windows 8.1 indigo (`#180052`) with violet-indigo Metro ribbons.
    #[default]
    Indigo,
    /// Deep Windows 8.1 teal (`#004B50`) with cyan-teal Metro ribbons.
    Teal,
}

impl Win81StartTheme {
    /// Primary Start Screen background fill color.
    pub const fn background_color(self) -> u32 {
        match self {
            Self::Indigo => WIN81_START_BG_INDIGO,
            Self::Teal => WIN81_START_BG_TEAL,
        }
    }

    /// Subtle geometric ribbon accent color.
    pub const fn ribbon_color(self) -> u32 {
        match self {
            Self::Indigo => 0xFF23_066B,
            Self::Teal => 0xFF06_5D63,
        }
    }

    /// Secondary lighter ribbon highlight color.
    pub const fn ribbon_highlight(self) -> u32 {
        match self {
            Self::Indigo => 0xFF2D_0D80,
            Self::Teal => 0xFF0B_6E75,
        }
    }
}

/// Active view of the Windows 8.1 Start Screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Win81StartViewMode {
    /// Pinned Metro Live Tiles grid (default).
    #[default]
    StartTiles,
    /// Alphabetical All Apps list toggled by the bottom-left circular arrow button.
    AllApps,
}

/// Metro Live Tile size classes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win81TileSize {
    /// Medium square tile (`120x120`).
    Medium,
    /// Wide rectangular tile (`248x120`).
    Wide,
}

impl Win81TileSize {
    /// Pixel width of the tile.
    pub const fn width(self) -> i32 {
        match self {
            Self::Medium => WIN81_TILE_MEDIUM_SIZE,
            Self::Wide => WIN81_TILE_WIDE_WIDTH,
        }
    }

    /// Pixel height of the tile (`120px`).
    pub const fn height(self) -> i32 {
        WIN81_TILE_MEDIUM_SIZE
    }

    /// Width in 120px grid column units (`1` for Medium, `2` for Wide).
    pub const fn col_span(self) -> i32 {
        match self {
            Self::Medium => 1,
            Self::Wide => 2,
        }
    }
}

/// Built-in Metro tile icon artwork identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win81TileGlyph {
    DesktopWallpaper,
    InternetExplorer,
    FileExplorer,
    CommandPrompt,
    Notepad,
    Calculator,
    Paint,
    TaskManager,
    ControlPanel,
    PowerShell,
    WordPad,
    PcSettings,
}

/// A pinned Metro Live Tile on the Windows 8.1 Start Screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81MetroTile {
    pub app_id: String,
    pub label: String,
    pub size: Win81TileSize,
    pub color: u32,
    pub glyph: Win81TileGlyph,
    /// Grid group index (0 = primary left group, 1 = second group to the right).
    pub group: u8,
    /// Column within the group (in medium 120px units, 0..4).
    pub col: i32,
    /// Row within the group (0..3).
    pub row: i32,
}

/// Result of hit-testing a point `(x, y)` on the full-screen Windows 8.1 Start Screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Win81StartHit {
    /// A pinned app tile or All Apps entry (carries its `app_id`).
    Tile(String),
    /// The wide `Desktop` live tile (returns to desktop).
    DesktopTile,
    /// Bottom-left circular `↓`/`↑` All Apps toggle button.
    AllAppsToggle,
    /// Top-right `32x32` Power button.
    PowerButton,
    /// Top-right `32x32` Search button.
    SearchButton,
    /// Empty Start Screen background.
    Background,
}

/// Computed screen-space rectangle of a tile or All Apps entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81LaidOutTile {
    pub app_id: String,
    pub label: String,
    pub color: u32,
    pub glyph: Win81TileGlyph,
    pub is_desktop: bool,
    pub rect: Win81Rect,
}

/// Complete state and layout controller for the full-screen Windows 8.1 Metro Start Screen.
#[derive(Debug, Clone)]
pub struct Win81StartScreen {
    pub screen_w: i32,
    pub screen_h: i32,
    pub theme: Win81StartTheme,
    pub user_name: String,
    pub view_mode: Win81StartViewMode,
    pub tiles: Vec<Win81MetroTile>,
    pub hovered_hit: Win81StartHit,
    pub focused_app_id: Option<String>,
}

impl Win81StartScreen {
    /// Creates a new full-screen Windows 8.1 Start Screen with the authentic 12 Metro tiles
    /// and `"Darcy Reed"` user profile header.
    pub fn new(screen_w: i32, screen_h: i32) -> Self {
        Self {
            screen_w: screen_w.max(320),
            screen_h: screen_h.max(240),
            theme: Win81StartTheme::Indigo,
            user_name: String::from("Darcy Reed"),
            view_mode: Win81StartViewMode::StartTiles,
            tiles: default_win81_tiles(),
            hovered_hit: Win81StartHit::Background,
            focused_app_id: None,
        }
    }

    /// Updates the full-screen Start Screen dimensions when the desktop resizes.
    pub fn resize(&mut self, screen_w: i32, screen_h: i32) {
        self.screen_w = screen_w.max(320);
        self.screen_h = screen_h.max(240);
    }

    /// Toggles between `StartTiles` and alphabetical `AllApps` views.
    pub fn toggle_all_apps(&mut self) {
        self.view_mode = match self.view_mode {
            Win81StartViewMode::StartTiles => Win81StartViewMode::AllApps,
            Win81StartViewMode::AllApps => Win81StartViewMode::StartTiles,
        };
    }

    /// Top-right `32x32` Search button rectangle.
    pub const fn search_button_rect(&self) -> Win81Rect {
        let x = self.screen_w - WIN81_START_MARGIN_X - WIN81_START_ACTION_BTN_SIZE;
        Win81Rect::new(
            x,
            WIN81_START_TITLE_Y + 4,
            WIN81_START_ACTION_BTN_SIZE,
            WIN81_START_ACTION_BTN_SIZE,
        )
    }

    /// Top-right `32x32` Power button rectangle.
    pub const fn power_button_rect(&self) -> Win81Rect {
        let search = self.search_button_rect();
        Win81Rect::new(
            search.x - 12 - WIN81_START_ACTION_BTN_SIZE,
            WIN81_START_TITLE_Y + 4,
            WIN81_START_ACTION_BTN_SIZE,
            WIN81_START_ACTION_BTN_SIZE,
        )
    }

    /// Top-right `36x36` square user avatar slot rectangle.
    pub const fn avatar_rect(&self) -> Win81Rect {
        let power = self.power_button_rect();
        Win81Rect::new(
            power.x - 20 - WIN81_START_AVATAR_SIZE,
            WIN81_START_TITLE_Y + 2,
            WIN81_START_AVATAR_SIZE,
            WIN81_START_AVATAR_SIZE,
        )
    }

    /// Bottom-left circular `32x32` All Apps toggle button anchored at `(56, screen_h - 48)`.
    pub const fn all_apps_button_rect(&self) -> Win81Rect {
        Win81Rect::new(
            WIN81_START_MARGIN_X,
            self.screen_h - WIN81_ALL_APPS_BTN_BOTTOM_OFFSET,
            WIN81_ALL_APPS_BTN_SIZE,
            WIN81_ALL_APPS_BTN_SIZE,
        )
    }

    /// Computes exact screen-space rectangles for all Metro tiles in `StartTiles` view.
    pub fn layout_start_tiles(&self) -> Vec<Win81LaidOutTile> {
        let origin_x = WIN81_START_MARGIN_X;
        let origin_y = 112;
        let step = WIN81_TILE_MEDIUM_SIZE + WIN81_TILE_GAP; // 128px per grid unit
        let group0_w = 4 * WIN81_TILE_MEDIUM_SIZE + 3 * WIN81_TILE_GAP; // 504px
        let group_gap = 48;
        let can_place_group1_right =
            origin_x + group0_w + group_gap + WIN81_TILE_MEDIUM_SIZE <= self.screen_w - 24;

        let mut out = Vec::with_capacity(self.tiles.len());
        for tile in &self.tiles {
            let (gx, gy) = if tile.group == 0 {
                (origin_x + tile.col * step, origin_y + tile.row * step)
            } else if can_place_group1_right {
                (
                    origin_x + group0_w + group_gap + tile.col * step,
                    origin_y + tile.row * step,
                )
            } else {
                // Narrow viewport fallback: place group 1 below group 0.
                (origin_x + tile.col * step, origin_y + (3 + tile.row) * step)
            };

            out.push(Win81LaidOutTile {
                app_id: tile.app_id.clone(),
                label: tile.label.clone(),
                color: tile.color,
                glyph: tile.glyph,
                is_desktop: tile.app_id == "desktop",
                rect: Win81Rect::new(gx, gy, tile.size.width(), tile.size.height()),
            });
        }
        out
    }

    /// Computes exact screen-space rectangles for the alphabetical `AllApps` grid.
    pub fn layout_all_apps(&self) -> Vec<Win81LaidOutTile> {
        let mut sorted: Vec<&Win81MetroTile> = self.tiles.iter().collect();
        sorted.sort_by(|a, b| {
            a.label
                .to_ascii_lowercase()
                .cmp(&b.label.to_ascii_lowercase())
        });

        let origin_x = WIN81_START_MARGIN_X;
        let origin_y = 116;
        let item_w = 224;
        let item_h = 44;
        let row_gap = 8;
        let col_gap = 28;
        let max_bottom = (self.screen_h - WIN81_ALL_APPS_BTN_BOTTOM_OFFSET - 16).max(origin_y + item_h);
        let rows_per_col = ((max_bottom - origin_y) / (item_h + row_gap)).max(1);

        let mut out = Vec::with_capacity(sorted.len());
        for (idx, tile) in sorted.into_iter().enumerate() {
            let idx_i32 = idx as i32;
            let col = idx_i32 / rows_per_col;
            let row = idx_i32 % rows_per_col;
            let rx = origin_x + col * (item_w + col_gap);
            let ry = origin_y + row * (item_h + row_gap);
            out.push(Win81LaidOutTile {
                app_id: tile.app_id.clone(),
                label: tile.label.clone(),
                color: tile.color,
                glyph: tile.glyph,
                is_desktop: tile.app_id == "desktop",
                rect: Win81Rect::new(rx, ry, item_w, item_h),
            });
        }
        out
    }

    /// Hit-tests `(x, y)` against the full-screen Start Screen.
    pub fn hit_test(&self, x: i32, y: i32) -> Win81StartHit {
        if self.all_apps_button_rect().contains(x, y) {
            return Win81StartHit::AllAppsToggle;
        }
        if self.power_button_rect().contains(x, y) {
            return Win81StartHit::PowerButton;
        }
        if self.search_button_rect().contains(x, y) {
            return Win81StartHit::SearchButton;
        }

        let items = match self.view_mode {
            Win81StartViewMode::StartTiles => self.layout_start_tiles(),
            Win81StartViewMode::AllApps => self.layout_all_apps(),
        };
        for item in items {
            if item.rect.contains(x, y) {
                return if item.is_desktop {
                    Win81StartHit::DesktopTile
                } else {
                    Win81StartHit::Tile(item.app_id)
                };
            }
        }

        Win81StartHit::Background
    }

    /// Updates hover state for cursor movement at `(x, y)` and returns the hit target.
    pub fn set_hovered(&mut self, x: i32, y: i32) -> Win81StartHit {
        let hit = self.hit_test(x, y);
        self.hovered_hit = hit.clone();
        hit
    }

    /// Handles a left click at `(x, y)`, toggling `AllApps` when `AllAppsToggle` is clicked,
    /// and returns the hit target so the shell can launch apps or return to desktop.
    pub fn handle_click(&mut self, x: i32, y: i32) -> Win81StartHit {
        let hit = self.hit_test(x, y);
        if hit == Win81StartHit::AllAppsToggle {
            self.toggle_all_apps();
        }
        self.hovered_hit = hit.clone();
        hit
    }
}

/// Returns the authentic 12-tile Windows 8.1 Metro Start Screen layout.
pub fn default_win81_tiles() -> Vec<Win81MetroTile> {
    vec![
        Win81MetroTile {
            app_id: "desktop".to_string(),
            label: "Desktop".to_string(),
            size: Win81TileSize::Wide,
            color: 0xFF1D_6F9A,
            glyph: Win81TileGlyph::DesktopWallpaper,
            group: 0,
            col: 0,
            row: 0,
        },
        Win81MetroTile {
            app_id: "iexplore".to_string(),
            label: "Internet Explorer".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF00_78D7,
            glyph: Win81TileGlyph::InternetExplorer,
            group: 0,
            col: 2,
            row: 0,
        },
        Win81MetroTile {
            app_id: "explorer".to_string(),
            label: "File Explorer".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFFD2_4726,
            glyph: Win81TileGlyph::FileExplorer,
            group: 0,
            col: 3,
            row: 0,
        },
        Win81MetroTile {
            app_id: "cmd".to_string(),
            label: "Command Prompt".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF1D_1D1D,
            glyph: Win81TileGlyph::CommandPrompt,
            group: 0,
            col: 0,
            row: 1,
        },
        Win81MetroTile {
            app_id: "notepad".to_string(),
            label: "Notepad".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF00_ABA9,
            glyph: Win81TileGlyph::Notepad,
            group: 0,
            col: 1,
            row: 1,
        },
        Win81MetroTile {
            app_id: "calc".to_string(),
            label: "Calculator".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF26_72EC,
            glyph: Win81TileGlyph::Calculator,
            group: 0,
            col: 2,
            row: 1,
        },
        Win81MetroTile {
            app_id: "mspaint".to_string(),
            label: "Paint".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF8C_0095,
            glyph: Win81TileGlyph::Paint,
            group: 0,
            col: 3,
            row: 1,
        },
        Win81MetroTile {
            app_id: "taskmgr".to_string(),
            label: "Task Manager".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF00_8299,
            glyph: Win81TileGlyph::TaskManager,
            group: 0,
            col: 0,
            row: 2,
        },
        Win81MetroTile {
            app_id: "control".to_string(),
            label: "Control Panel".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF2E_8DEF,
            glyph: Win81TileGlyph::ControlPanel,
            group: 0,
            col: 1,
            row: 2,
        },
        Win81MetroTile {
            app_id: "powershell".to_string(),
            label: "PowerShell".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF01_2456,
            glyph: Win81TileGlyph::PowerShell,
            group: 0,
            col: 2,
            row: 2,
        },
        Win81MetroTile {
            app_id: "wordpad".to_string(),
            label: "WordPad".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF00_8A00,
            glyph: Win81TileGlyph::WordPad,
            group: 0,
            col: 3,
            row: 2,
        },
        Win81MetroTile {
            app_id: "pcsettings".to_string(),
            label: "PC Settings".to_string(),
            size: Win81TileSize::Medium,
            color: 0xFF51_33AB,
            glyph: Win81TileGlyph::PcSettings,
            group: 1,
            col: 0,
            row: 0,
        },
    ]
}

/// Renders the entire full-screen Windows 8.1 Metro Start Screen into an ARGB32 (`0xAARRGGBB`)
/// framebuffer, covering `(0, 0, fb_w, fb_h)` including over the taskbar.
pub fn render_win81_start_screen_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    screen: &Win81StartScreen,
) {
    if fb_w == 0 || fb_h == 0 {
        return;
    }

    let w = fb_w as i32;
    let h = fb_h as i32;

    // 1. Deep Win 8.1 indigo/teal background + subtle diagonal Metro geometric accent ribbons.
    let bg = screen.theme.background_color();
    let ribbon = screen.theme.ribbon_color();
    let ribbon_hi = screen.theme.ribbon_highlight();
    fill_rect(fb, fb_w, fb_h, 0, 0, w, h, bg);
    draw_metro_diagonal_ribbons(fb, fb_w, fb_h, ribbon, ribbon_hi);

    // 2. Top-left large light "Start" (or "Apps") title at (56, 34).
    let header_title = match screen.view_mode {
        Win81StartViewMode::StartTiles => "Start",
        Win81StartViewMode::AllApps => "Apps",
    };
    draw_text_argb32(
        fb,
        fb_w,
        fb_h,
        WIN81_START_MARGIN_X,
        WIN81_START_TITLE_Y,
        header_title,
        0xFFFF_FFFF,
        TextStyle::regular(36.0),
        w,
    );

    // 3. Top-right user name ("Darcy Reed"), 36x36 square avatar, 32x32 Power, 32x32 Search.
    let avatar_rect = screen.avatar_rect();
    let power_rect = screen.power_button_rect();
    let search_rect = screen.search_button_rect();

    let name_style = TextStyle::regular(14.0);
    let name_w = host_measure_text_px(&screen.user_name, name_style);
    let name_x = avatar_rect.x - 12 - name_w;
    let name_y = avatar_rect.y + (avatar_rect.h - name_style.size_px as i32) / 2;
    draw_text_argb32(
        fb,
        fb_w,
        fb_h,
        name_x,
        name_y,
        &screen.user_name,
        0xFFFF_FFFF,
        name_style,
        avatar_rect.x - 8,
    );

    draw_win81_avatar_slot(fb, fb_w, fb_h, avatar_rect);
    draw_win81_power_button(
        fb,
        fb_w,
        fb_h,
        power_rect,
        screen.hovered_hit == Win81StartHit::PowerButton,
        bg,
    );
    draw_win81_search_button(
        fb,
        fb_w,
        fb_h,
        search_rect,
        screen.hovered_hit == Win81StartHit::SearchButton,
    );

    // 4. Metro Live Tiles grid OR alphabetical All Apps view.
    match screen.view_mode {
        Win81StartViewMode::StartTiles => {
            for tile in screen.layout_start_tiles() {
                let hovered = match &screen.hovered_hit {
                    Win81StartHit::DesktopTile => tile.is_desktop,
                    Win81StartHit::Tile(id) => !tile.is_desktop && *id == tile.app_id,
                    _ => false,
                };
                let focused = screen
                    .focused_app_id
                    .as_deref()
                    .is_some_and(|id| id == tile.app_id);
                render_metro_tile(fb, fb_w, fb_h, &tile, hovered || focused);
            }
        }
        Win81StartViewMode::AllApps => {
            for item in screen.layout_all_apps() {
                let hovered = match &screen.hovered_hit {
                    Win81StartHit::DesktopTile => item.is_desktop,
                    Win81StartHit::Tile(id) => !item.is_desktop && *id == item.app_id,
                    _ => false,
                };
                let focused = screen
                    .focused_app_id
                    .as_deref()
                    .is_some_and(|id| id == item.app_id);
                render_all_apps_item(fb, fb_w, fb_h, &item, hovered || focused);
            }
        }
    }

    // 5. Bottom-left circular All Apps toggle button at (56, screen_h - 48).
    draw_all_apps_toggle_button(
        fb,
        fb_w,
        fb_h,
        screen.all_apps_button_rect(),
        screen.view_mode == Win81StartViewMode::AllApps,
        screen.hovered_hit == Win81StartHit::AllAppsToggle,
    );
}

fn draw_metro_diagonal_ribbons(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    ribbon_color: u32,
    ribbon_hi: u32,
) {
    let w = fb_w as i32;
    let h = fb_h as i32;
    // Authentic subtle diagonal geometric bands across the upper-right and lower-right.
    for y in 0..h {
        for x in 0..w {
            let diag = x - y;
            let band1 = diag >= (w / 3) && diag < (w / 3 + 96);
            let band2 = diag >= (w / 3 + 128) && diag < (w / 3 + 168);
            let band3 = (x + y) >= (w + h / 3) && (x + y) < (w + h / 3 + 84);
            if band2 {
                put_pixel(fb, fb_w, fb_h, x, y, ribbon_hi);
            } else if band1 || band3 {
                put_pixel(fb, fb_w, fb_h, x, y, ribbon_color);
            }
        }
    }
}

fn render_metro_tile(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    tile: &Win81LaidOutTile,
    highlighted: bool,
) {
    let r = tile.rect;
    // Flat 0px corner radius tile fill.
    fill_rect(fb, fb_w, fb_h, r.x, r.y, r.w, r.h, tile.color);

    if tile.is_desktop {
        // Wide Desktop tile shows miniature Windows 8.1 wallpaper + bottom taskbar preview.
        draw_desktop_tile_preview(fb, fb_w, fb_h, r);
    } else {
        draw_tile_glyph(fb, fb_w, fb_h, r, tile.glyph);
    }

    // Bottom-left white tile label clipped cleanly inside the tile.
    // On the Desktop tile, lift the label above the bottom mini-taskbar so it never
    // overlaps the Start flag or taskbar icon squares.
    let (label_y, label_clip) = if tile.is_desktop {
        (
            r.y + r.h - 28,
            Win81Rect::new(r.x + 8, r.y + r.h - 30, r.w - 16, 18),
        )
    } else {
        (
            r.y + r.h - 20,
            Win81Rect::new(r.x + 8, r.y + r.h - 24, r.w - 16, 20),
        )
    };
    draw_text_argb32_clipped(
        fb,
        fb_w,
        fb_h,
        r.x + 10,
        label_y,
        &tile.label,
        0xFFFF_FFFF,
        TextStyle::regular(12.0),
        label_clip,
    );

    // Crisp 2px white focus/hover border.
    if highlighted {
        stroke_rect_1px(fb, fb_w, fb_h, r.x, r.y, r.w, r.h, 0xFFFF_FFFF);
        stroke_rect_1px(
            fb,
            fb_w,
            fb_h,
            r.x + 1,
            r.y + 1,
            r.w - 2,
            r.h - 2,
            0xFFFF_FFFF,
        );
    }
}

fn render_all_apps_item(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    item: &Win81LaidOutTile,
    highlighted: bool,
) {
    let r = item.rect;
    if highlighted {
        fill_rect(fb, fb_w, fb_h, r.x, r.y, r.w, r.h, 0xFF36_207A);
        stroke_rect_1px(fb, fb_w, fb_h, r.x, r.y, r.w, r.h, 0xFFFF_FFFF);
    }

    // 32x32 flat colored Metro app tile badge on the left.
    let badge = Win81Rect::new(r.x + 6, r.y + 6, 32, 32);
    fill_rect(
        fb,
        fb_w,
        fb_h,
        badge.x,
        badge.y,
        badge.w,
        badge.h,
        item.color,
    );
    draw_mini_glyph_dot(fb, fb_w, fb_h, badge, item.glyph);

    let app_style = TextStyle::regular(13.0);
    let text_clip = Win81Rect::new(badge.right() + 10, r.y + 4, r.w - 52, r.h - 8);
    draw_text_argb32_clipped(
        fb,
        fb_w,
        fb_h,
        badge.right() + 10,
        r.y + (r.h - app_style.size_px as i32) / 2,
        &item.label,
        0xFFFF_FFFF,
        app_style,
        text_clip,
    );
}

fn draw_desktop_tile_preview(fb: &mut [u32], fb_w: u32, fb_h: u32, r: Win81Rect) {
    // Classic Windows 8.1 bright cyan/blue wallpaper gradient + stylized geometric blooms.
    let bar_h = 10;
    let wall_h = (r.h - bar_h).max(0);
    for dy in 0..wall_h {
        let t = if wall_h > 1 {
            (dy * 255) / (wall_h - 1)
        } else {
            0
        };
        let red = 18 + (t * 28) / 255;
        let green = 110 + (t * 58) / 255;
        let blue = 176 + (t * 42) / 255;
        let col = 0xFF00_0000 | ((red as u32) << 16) | ((green as u32) << 8) | (blue as u32);
        fill_rect(fb, fb_w, fb_h, r.x, r.y + dy, r.w, 1, col);
    }
    // Stylized Win 8.1 wallpaper diagonal rays.
    for dy in 10..wall_h.saturating_sub(14) {
        let rx = r.x + r.w / 2 + (dy - 40);
        fill_rect(fb, fb_w, fb_h, rx, r.y + dy, 32, 1, 0xFF4C_B8E8);
        fill_rect(fb, fb_w, fb_h, rx + 38, r.y + dy, 14, 1, 0xFF8C_D9F8);
    }
    // Subtle dark gradient scrim directly above the mini-taskbar so the lifted white
    // "Desktop" label stays crisp over the bright wallpaper without touching the taskbar.
    let scrim_h = 26.min(wall_h);
    let scrim_y0 = r.y + wall_h - scrim_h;
    let x0 = r.x.max(0);
    let x1 = (r.x + r.w).min(fb_w as i32);
    if scrim_h > 0 && x0 < x1 {
        let stride = fb_w as usize;
        for dy in 0..scrim_h {
            let py = scrim_y0 + dy;
            if py < 0 || py >= fb_h as i32 {
                continue;
            }
            let alpha = ((dy + 1) * 145) / scrim_h;
            let inv = 255 - alpha;
            let row_start = (py as usize) * stride;
            for px in x0..x1 {
                let idx = row_start + (px as usize);
                if idx < fb.len() {
                    let dst = fb[idx];
                    let dr = ((dst >> 16) & 0xFF) as i32;
                    let dg = ((dst >> 8) & 0xFF) as i32;
                    let db = (dst & 0xFF) as i32;
                    let nr = ((dr * inv + 8 * alpha) / 255) as u32;
                    let ng = ((dg * inv + 24 * alpha) / 255) as u32;
                    let nb = ((db * inv + 38 * alpha) / 255) as u32;
                    fb[idx] = 0xFF00_0000 | (nr << 16) | (ng << 8) | nb;
                }
            }
        }
    }
    // Miniature Windows 8.1 translucent-blue desktop taskbar cleanly along the very bottom.
    fill_rect(fb, fb_w, fb_h, r.x, r.y + wall_h, r.w, bar_h, 0xFF10_3F5C);
    fill_rect(fb, fb_w, fb_h, r.x, r.y + wall_h, r.w, 1, 0xFF28_6488);
    // Tiny Start flag and taskbar icon squares centered vertically in the bottom bar.
    fill_rect(fb, fb_w, fb_h, r.x + 6, r.y + wall_h + 3, 5, 5, 0xFFFF_FFFF);
    fill_rect(fb, fb_w, fb_h, r.x + 16, r.y + wall_h + 3, 5, 5, 0xFF42_A5F5);
    fill_rect(fb, fb_w, fb_h, r.x + 25, r.y + wall_h + 3, 5, 5, 0xFFFF_CA28);
}

fn draw_tile_glyph(fb: &mut [u32], fb_w: u32, fb_h: u32, r: Win81Rect, glyph: Win81TileGlyph) {
    let cx = r.x + r.w / 2;
    let cy = r.y + (r.h - 20) / 2;
    let white = 0xFFFF_FFFF;

    match glyph {
        Win81TileGlyph::DesktopWallpaper => {}
        Win81TileGlyph::InternetExplorer => {
            // Bold 'e' with orbital ring.
            draw_circle_outline(fb, fb_w, fb_h, cx, cy, 18, 3, white);
            fill_rect(fb, fb_w, fb_h, cx - 14, cy - 1, 28, 3, white);
            fill_rect(fb, fb_w, fb_h, cx + 10, cy + 3, 10, 6, 0xFF00_78D7);
        }
        Win81TileGlyph::FileExplorer => {
            // Classic Metro folder silhouette.
            fill_rect(fb, fb_w, fb_h, cx - 20, cy - 14, 16, 5, white);
            fill_rect(fb, fb_w, fb_h, cx - 20, cy - 9, 40, 24, white);
            fill_rect(fb, fb_w, fb_h, cx - 17, cy - 5, 34, 16, 0xFFD2_4726);
        }
        Win81TileGlyph::CommandPrompt => {
            let style = TextStyle::mono(20.0);
            let tw = host_measure_text_px("C:\\_", style);
            draw_text_argb32(
                fb,
                fb_w,
                fb_h,
                cx - tw / 2,
                cy - 10,
                "C:\\_",
                white,
                style,
                r.right(),
            );
        }
        Win81TileGlyph::Notepad => {
            // Lined notebook sheet.
            fill_rect(fb, fb_w, fb_h, cx - 14, cy - 17, 28, 34, white);
            for row in 0..4 {
                fill_rect(fb, fb_w, fb_h, cx - 9, cy - 9 + row * 6, 18, 2, 0xFF00_ABA9);
            }
        }
        Win81TileGlyph::Calculator => {
            // Calculator screen + 3x3 key grid.
            stroke_rect_1px(fb, fb_w, fb_h, cx - 14, cy - 18, 28, 36, white);
            fill_rect(fb, fb_w, fb_h, cx - 10, cy - 14, 20, 7, white);
            for gy in 0..3 {
                for gx in 0..3 {
                    fill_rect(
                        fb,
                        fb_w,
                        fb_h,
                        cx - 10 + gx * 8,
                        cy - 3 + gy * 7,
                        5,
                        4,
                        white,
                    );
                }
            }
        }
        Win81TileGlyph::Paint => {
            // Artist palette outline with color dots.
            draw_circle_outline(fb, fb_w, fb_h, cx, cy, 17, 2, white);
            fill_rect(fb, fb_w, fb_h, cx - 9, cy - 7, 5, 5, 0xFFFF_EB3B);
            fill_rect(fb, fb_w, fb_h, cx + 3, cy - 8, 5, 5, 0xFF4F_C3F7);
            fill_rect(fb, fb_w, fb_h, cx - 7, cy + 4, 5, 5, 0xFF81_C784);
        }
        Win81TileGlyph::TaskManager => {
            // CPU performance graph frame + zigzag trace.
            stroke_rect_1px(fb, fb_w, fb_h, cx - 18, cy - 14, 36, 28, white);
            for i in 0..8 {
                put_pixel(fb, fb_w, fb_h, cx - 14 + i, cy + 4 - i / 2, white);
                put_pixel(fb, fb_w, fb_h, cx - 6 + i, cy - i, white);
                put_pixel(fb, fb_w, fb_h, cx + 2 + i, cy - 8 + i * 2, white);
                put_pixel(fb, fb_w, fb_h, cx + 10 + i / 2, cy + 8 - i, white);
            }
        }
        Win81TileGlyph::ControlPanel => {
            // Three horizontal Metro control sliders.
            for (i, knob) in [(-8, -8), (0, 6), (8, -2)].iter().enumerate() {
                let sy = cy - 10 + (i as i32) * 10;
                fill_rect(fb, fb_w, fb_h, cx - 16, sy, 32, 2, white);
                fill_rect(fb, fb_w, fb_h, cx + knob.1 - 3, sy - 3, 6, 8, white);
            }
        }
        Win81TileGlyph::PowerShell => {
            let style = TextStyle::mono(20.0);
            let tw = host_measure_text_px("PS>", style);
            draw_text_argb32(
                fb,
                fb_w,
                fb_h,
                cx - tw / 2,
                cy - 10,
                "PS>",
                white,
                style,
                r.right(),
            );
        }
        Win81TileGlyph::WordPad => {
            // Document with bold 'A'.
            stroke_rect_1px(fb, fb_w, fb_h, cx - 14, cy - 17, 28, 34, white);
            let style = TextStyle::bold(20.0);
            let tw = host_measure_text_px("A", style);
            draw_text_argb32(
                fb,
                fb_w,
                fb_h,
                cx - tw / 2,
                cy - 10,
                "A",
                white,
                style,
                r.right(),
            );
        }
        Win81TileGlyph::PcSettings => {
            // Metro gear wheel.
            draw_circle_outline(fb, fb_w, fb_h, cx, cy, 13, 3, white);
            fill_rect(fb, fb_w, fb_h, cx - 3, cy - 19, 6, 6, white);
            fill_rect(fb, fb_w, fb_h, cx - 3, cy + 13, 6, 6, white);
            fill_rect(fb, fb_w, fb_h, cx - 19, cy - 3, 6, 6, white);
            fill_rect(fb, fb_w, fb_h, cx + 13, cy - 3, 6, 6, white);
        }
    }
}

fn draw_mini_glyph_dot(fb: &mut [u32], fb_w: u32, fb_h: u32, badge: Win81Rect, glyph: Win81TileGlyph) {
    let ch = match glyph {
        Win81TileGlyph::DesktopWallpaper => "D",
        Win81TileGlyph::InternetExplorer => "e",
        Win81TileGlyph::FileExplorer => "F",
        Win81TileGlyph::CommandPrompt => ">",
        Win81TileGlyph::Notepad => "N",
        Win81TileGlyph::Calculator => "=",
        Win81TileGlyph::Paint => "P",
        Win81TileGlyph::TaskManager => "T",
        Win81TileGlyph::ControlPanel => "C",
        Win81TileGlyph::PowerShell => "$",
        Win81TileGlyph::WordPad => "W",
        Win81TileGlyph::PcSettings => "*",
    };
    let style = TextStyle::bold(14.0);
    let tw = host_measure_text_px(ch, style);
    draw_text_argb32_clipped(
        fb,
        fb_w,
        fb_h,
        badge.x + (badge.w - tw) / 2,
        badge.y + (badge.h - style.size_px as i32) / 2,
        ch,
        0xFFFF_FFFF,
        style,
        badge,
    );
}

fn draw_win81_avatar_slot(fb: &mut [u32], fb_w: u32, fb_h: u32, rect: Win81Rect) {
    fill_rect(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, 0xFF3E_6594);
    stroke_rect_1px(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, 0xFF7B_A0C8);
    // Clean user silhouette inside the 36x36 avatar square.
    let cx = rect.x + rect.w / 2;
    fill_circle(fb, fb_w, fb_h, cx, rect.y + 13, 6, 0xFFE6_F0FA);
    fill_rect(fb, fb_w, fb_h, cx - 10, rect.y + 22, 20, 11, 0xFFE6_F0FA);
}

fn draw_win81_power_button(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: Win81Rect,
    hovered: bool,
    bg_color: u32,
) {
    if hovered {
        fill_rect(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, 0xFF36_207A);
        stroke_rect_1px(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, 0xFFFF_FFFF);
    }
    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;
    draw_circle_outline(fb, fb_w, fb_h, cx, cy + 1, 7, 2, 0xFFFF_FFFF);
    // Gap at top of ring + vertical power stem.
    fill_rect(
        fb,
        fb_w,
        fb_h,
        cx - 2,
        cy - 8,
        5,
        4,
        if hovered { 0xFF36_207A } else { bg_color },
    );
    fill_rect(fb, fb_w, fb_h, cx - 1, cy - 9, 2, 8, 0xFFFF_FFFF);
}

fn draw_win81_search_button(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: Win81Rect,
    hovered: bool,
) {
    if hovered {
        fill_rect(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, 0xFF36_207A);
        stroke_rect_1px(fb, fb_w, fb_h, rect.x, rect.y, rect.w, rect.h, 0xFFFF_FFFF);
    }
    let cx = rect.x + rect.w / 2 - 2;
    let cy = rect.y + rect.h / 2 - 2;
    draw_circle_outline(fb, fb_w, fb_h, cx, cy, 6, 2, 0xFFFF_FFFF);
    for i in 0..6 {
        put_pixel(fb, fb_w, fb_h, cx + 4 + i, cy + 4 + i, 0xFFFF_FFFF);
        put_pixel(fb, fb_w, fb_h, cx + 5 + i, cy + 4 + i, 0xFFFF_FFFF);
    }
}

fn draw_all_apps_toggle_button(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    rect: Win81Rect,
    is_all_apps: bool,
    hovered: bool,
) {
    let cx = rect.x + rect.w / 2;
    let cy = rect.y + rect.h / 2;
    let radius = rect.w / 2 - 1;
    if hovered {
        fill_circle(fb, fb_w, fb_h, cx, cy, radius, 0xFF45_2C99);
    }
    draw_circle_outline(fb, fb_w, fb_h, cx, cy, radius, 2, 0xFFFF_FFFF);

    // Crisp vertical arrow stem + chevron (`↓` in StartTiles, `↑` in AllApps).
    fill_rect(fb, fb_w, fb_h, cx - 1, cy - 6, 2, 12, 0xFFFF_FFFF);
    if !is_all_apps {
        // Down arrow head.
        for i in 0..5 {
            put_pixel(fb, fb_w, fb_h, cx - i, cy + 5 - i, 0xFFFF_FFFF);
            put_pixel(fb, fb_w, fb_h, cx + i, cy + 5 - i, 0xFFFF_FFFF);
        }
    } else {
        // Up arrow head.
        for i in 0..5 {
            put_pixel(fb, fb_w, fb_h, cx - i, cy - 5 + i, 0xFFFF_FFFF);
            put_pixel(fb, fb_w, fb_h, cx + i, cy - 5 + i, 0xFFFF_FFFF);
        }
    }
}

// ============================================================================
// Self-Contained ARGB32 Rasterizer & Host TrueType Text Bridge
// ============================================================================

const WIN81_TITLE_TEXT_STYLE: TextStyle = TextStyle::regular(12.0);

#[inline]
const fn style_for_scale(scale: i32) -> TextStyle {
    if scale <= 1 {
        TextStyle::regular(12.0)
    } else if scale == 2 {
        TextStyle::regular(20.0)
    } else {
        TextStyle::regular(36.0)
    }
}

#[inline]
fn put_pixel(fb: &mut [u32], fb_w: u32, fb_h: u32, x: i32, y: i32, color: u32) {
    if x < 0 || y < 0 || x >= fb_w as i32 || y >= fb_h as i32 {
        return;
    }
    let idx = (y as usize) * (fb_w as usize) + (x as usize);
    if idx < fb.len() {
        fb[idx] = color;
    }
}

fn fill_rect(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: u32,
) {
    if w <= 0 || h <= 0 || fb_w == 0 || fb_h == 0 {
        return;
    }
    let x0 = x.max(0);
    let y0 = y.max(0);
    let x1 = (x + w).min(fb_w as i32);
    let y1 = (y + h).min(fb_h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let stride = fb_w as usize;
    for py in y0..y1 {
        let row_start = (py as usize) * stride;
        let start = row_start + (x0 as usize);
        let end = row_start + (x1 as usize);
        if end <= fb.len() {
            fb[start..end].fill(color);
        }
    }
}

fn stroke_rect_1px(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: u32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    fill_rect(fb, fb_w, fb_h, x, y, w, 1, color);
    fill_rect(fb, fb_w, fb_h, x, y + h - 1, w, 1, color);
    fill_rect(fb, fb_w, fb_h, x, y, 1, h, color);
    fill_rect(fb, fb_w, fb_h, x + w - 1, y, 1, h, color);
}

fn fill_circle(fb: &mut [u32], fb_w: u32, fb_h: u32, cx: i32, cy: i32, r: i32, color: u32) {
    let r2 = r * r;
    for dy in -r..=r {
        for dx in -r..=r {
            if dx * dx + dy * dy <= r2 {
                put_pixel(fb, fb_w, fb_h, cx + dx, cy + dy, color);
            }
        }
    }
}

fn draw_circle_outline(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    cx: i32,
    cy: i32,
    r: i32,
    thickness: i32,
    color: u32,
) {
    let outer2 = r * r;
    let inner = (r - thickness).max(0);
    let inner2 = inner * inner;
    for dy in -r..=r {
        for dx in -r..=r {
            let d2 = dx * dx + dy * dy;
            if d2 <= outer2 && d2 >= inner2 {
                put_pixel(fb, fb_w, fb_h, cx + dx, cy + dy, color);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn blit_argb32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    src: &[u32],
    src_w: i32,
    src_h: i32,
    dst_x: i32,
    dst_y: i32,
) {
    for sy in 0..src_h {
        for sx in 0..src_w {
            let px = src[(sy * src_w + sx) as usize];
            let alpha = (px >> 24) & 0xFF;
            if alpha >= 128 {
                put_pixel(fb, fb_w, fb_h, dst_x + sx, dst_y + sy, px | 0xFF00_0000);
            }
        }
    }
}

const fn is_dark_color(argb: u32) -> bool {
    let r = (argb >> 16) & 0xFF;
    let g = (argb >> 8) & 0xFF;
    let b = argb & 0xFF;
    // Perceived luminance threshold (~128).
    (r * 299 + g * 587 + b * 114) < 128_000
}

const fn darken_color(argb: u32, delta: u32) -> u32 {
    let a = argb & 0xFF00_0000;
    let r = ((argb >> 16) & 0xFF).saturating_sub(delta);
    let g = ((argb >> 8) & 0xFF).saturating_sub(delta);
    let b = (argb & 0xFF).saturating_sub(delta);
    a | (r << 16) | (g << 8) | b
}

/// Measures text width in logical pixels via the active host TrueType text renderer.
pub fn measure_text_px(text: &str, scale: i32) -> i32 {
    host_measure_text_px(text, style_for_scale(scale))
}

#[allow(clippy::too_many_arguments)]
fn draw_text_argb32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    text: &str,
    argb: u32,
    style: TextStyle,
    max_x: i32,
) {
    let clip = Win81Rect::new(0, 0, max_x.min(fb_w as i32), fb_h as i32);
    draw_text_argb32_clipped(fb, fb_w, fb_h, x, y, text, argb, style, clip);
}

#[allow(clippy::too_many_arguments)]
fn draw_text_argb32_clipped(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    text: &str,
    argb: u32,
    style: TextStyle,
    clip: Win81Rect,
) {
    if text.is_empty() || fb_w == 0 || fb_h == 0 || clip.is_empty() || (argb >> 24) == 0 {
        return;
    }

    let measured_w = host_measure_text_px(text, style).max(0);
    let line_h = ((style.size_px * 1.5).ceil() as i32).max(12) + 4;

    let sx0 = (x - 2).max(clip.x).max(0);
    let sy0 = (y - 2).max(clip.y).max(0);
    let sx1 = (x + measured_w + 16).min(clip.right()).min(fb_w as i32);
    let sy1 = (y + line_h).min(clip.bottom()).min(fb_h as i32);
    if sx0 >= sx1 || sy0 >= sy1 {
        return;
    }

    let strip_w = (sx1 - sx0) as usize;
    let strip_h = (sy1 - sy0) as usize;
    let mut strip = vec![0u8; strip_w * strip_h * 4];
    let stride = fb_w as usize;

    for row in 0..strip_h {
        let fb_row = (sy0 as usize + row) * stride + sx0 as usize;
        let dst_row = row * strip_w * 4;
        for col in 0..strip_w {
            let fb_idx = fb_row + col;
            if fb_idx < fb.len() {
                let px = fb[fb_idx];
                let o = dst_row + col * 4;
                strip[o] = ((px >> 16) & 0xFF) as u8;
                strip[o + 1] = ((px >> 8) & 0xFF) as u8;
                strip[o + 2] = (px & 0xFF) as u8;
                strip[o + 3] = ((px >> 24) & 0xFF) as u8;
            }
        }
    }

    let rgba = [
        ((argb >> 16) & 0xFF) as u8,
        ((argb >> 8) & 0xFF) as u8,
        (argb & 0xFF) as u8,
        ((argb >> 24) & 0xFF) as u8,
    ];
    draw_text_rgba32(
        &mut strip,
        strip_w,
        x - sx0,
        y - sy0,
        text,
        rgba,
        style,
        strip_w as i32,
    );

    for row in 0..strip_h {
        let fb_row = (sy0 as usize + row) * stride + sx0 as usize;
        let src_row = row * strip_w * 4;
        for col in 0..strip_w {
            let fb_idx = fb_row + col;
            if fb_idx < fb.len() {
                let o = src_row + col * 4;
                fb[fb_idx] = ((strip[o + 3] as u32) << 24)
                    | ((strip[o] as u32) << 16)
                    | ((strip[o + 1] as u32) << 8)
                    | (strip[o + 2] as u32);
            }
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel_at(fb: &[u32], fb_w: u32, x: i32, y: i32) -> u32 {
        fb[(y as usize) * (fb_w as usize) + (x as usize)]
    }

    #[test]
    fn test_win81_caption_button_rects_exact_metrics() {
        let (min_r, max_r, close_r) = win81_caption_button_rects(100, 40, 640);

        // Anchored flush at y = win_y + 1, height 20px.
        assert_eq!(min_r.y, 41);
        assert_eq!(max_r.y, 41);
        assert_eq!(close_r.y, 41);
        assert_eq!(min_r.h, 20);
        assert_eq!(max_r.h, 20);
        assert_eq!(close_r.h, 20);

        // Exact Win 8.1 widths: 26, 26, 45 (total 97px).
        assert_eq!(min_r.w, 26);
        assert_eq!(max_r.w, 26);
        assert_eq!(close_r.w, 45);
        assert_eq!(min_r.w + max_r.w + close_r.w, 97);

        // Flush with right inner 8px border and zero gaps between buttons.
        assert_eq!(close_r.right(), 100 + 640 - 8);
        assert_eq!(max_r.right(), close_r.x);
        assert_eq!(min_r.right(), max_r.x);

        // Hit-test verification.
        assert_eq!(
            win81_hit_test_frame(100, 40, 640, 480, close_r.x + 10, close_r.y + 10),
            Win81CaptionHit::Close
        );
        assert_eq!(
            win81_hit_test_frame(100, 40, 640, 480, max_r.x + 10, max_r.y + 10),
            Win81CaptionHit::Maximize
        );
        assert_eq!(
            win81_hit_test_frame(100, 40, 640, 480, min_r.x + 10, min_r.y + 10),
            Win81CaptionHit::Minimize
        );
    }

    #[test]
    fn test_win81_centered_title_metrics() {
        let metrics = win81_title_metrics(100, 40, 640, "Notepad");

        // Icon is 16x16 at left 8px border.
        assert_eq!(metrics.icon_rect, Win81Rect::new(108, 47, 16, 16));

        // Band sits strictly between icon and 97px caption buttons.
        let (min_r, _, _) = win81_caption_button_rects(100, 40, 640);
        assert!(metrics.band_rect.x > metrics.icon_rect.right());
        assert!(metrics.band_rect.right() < min_r.x);

        // Title is horizontally centered inside the band (not left-aligned like Win 10).
        let left_margin = metrics.title_x - metrics.band_rect.x;
        let right_margin = metrics.band_rect.right() - (metrics.title_x + metrics.text_width);
        assert!((left_margin - right_margin).abs() <= 1);
        assert!(left_margin > 100);
    }

    #[test]
    fn test_win81_active_window_always_red_close_and_sharp_corners() {
        let fb_w = 500u32;
        let fb_h = 300u32;
        let mut fb = vec![0xFF00_0000u32; (fb_w * fb_h) as usize];

        let mut params = Win81WindowFrameParams::new(20, 20, 420, 240, "File Explorer", true);
        params.min_state = Win81CaptionButtonState::Hovered;
        params.max_state = Win81CaptionButtonState::Pressed;
        params.close_state = Win81CaptionButtonState::Normal;

        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);

        // Sharp 90-degree corners: 1px outer border #4A7FA8 at all four corners.
        assert_eq!(pixel_at(&fb, fb_w, 20, 20), WIN81_ACTIVE_OUTER_BORDER);
        assert_eq!(pixel_at(&fb, fb_w, 439, 20), WIN81_ACTIVE_OUTER_BORDER);
        assert_eq!(pixel_at(&fb, fb_w, 20, 259), WIN81_ACTIVE_OUTER_BORDER);
        assert_eq!(pixel_at(&fb, fb_w, 439, 259), WIN81_ACTIVE_OUTER_BORDER);

        // Flat 8px colored left, right, and bottom borders (#74B0D8).
        assert_eq!(pixel_at(&fb, fb_w, 24, 120), WIN81_ACTIVE_SKY_BLUE);
        assert_eq!(pixel_at(&fb, fb_w, 435, 120), WIN81_ACTIVE_SKY_BLUE);
        assert_eq!(pixel_at(&fb, fb_w, 200, 255), WIN81_ACTIVE_SKY_BLUE);

        // Close button (45x20) is ALWAYS brick-red #C75050 on active windows (unlike Win 10!).
        let (min_r, max_r, close_r) = win81_caption_button_rects(20, 20, 420);
        assert_eq!(
            pixel_at(&fb, fb_w, close_r.x + 2, close_r.y + 2),
            WIN81_CLOSE_ACTIVE_BG
        );
        // Crisp white 'X' glyph inside Close button center.
        assert_eq!(
            pixel_at(&fb, fb_w, close_r.x + close_r.w / 2, close_r.y + close_r.h / 2),
            0xFFFF_FFFF
        );

        // Min hovered = #3665B3, Max pressed = #244A8A.
        assert_eq!(
            pixel_at(&fb, fb_w, min_r.x + 2, min_r.y + 2),
            WIN81_MINMAX_HOVER_BG
        );
        assert_eq!(
            pixel_at(&fb, fb_w, max_r.x + 2, max_r.y + 2),
            WIN81_MINMAX_PRESSED_BG
        );

        // Close button hover (#E04343) and press (#993D3D).
        params.close_state = Win81CaptionButtonState::Hovered;
        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);
        assert_eq!(
            pixel_at(&fb, fb_w, close_r.x + 2, close_r.y + 2),
            WIN81_CLOSE_HOVER_BG
        );

        params.close_state = Win81CaptionButtonState::Pressed;
        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);
        assert_eq!(
            pixel_at(&fb, fb_w, close_r.x + 2, close_r.y + 2),
            WIN81_CLOSE_PRESSED_BG
        );
    }

    #[test]
    fn test_win81_inactive_window_chrome_and_close_hover() {
        let fb_w = 480u32;
        let fb_h = 260u32;
        let mut fb = vec![0xFF00_0000u32; (fb_w * fb_h) as usize];

        let mut params = Win81WindowFrameParams::new(10, 10, 400, 200, "Inactive", false);
        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);

        let (_, _, close_r) = win81_caption_button_rects(10, 10, 400);
        assert_eq!(pixel_at(&fb, fb_w, 10, 10), WIN81_INACTIVE_OUTER_BORDER);
        assert_eq!(pixel_at(&fb, fb_w, 14, 100), WIN81_INACTIVE_BG);
        assert_eq!(
            pixel_at(&fb, fb_w, close_r.x + 2, close_r.y + 2),
            WIN81_CLOSE_INACTIVE_BG
        );

        // Inactive Close button turns #E04343 on hover.
        params.close_state = Win81CaptionButtonState::Hovered;
        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);
        assert_eq!(
            pixel_at(&fb, fb_w, close_r.x + 2, close_r.y + 2),
            WIN81_CLOSE_HOVER_BG
        );
    }

    #[test]
    fn test_win81_no_duplicate_placeholder_icon_when_icon_rgba_none() {
        let fb_w = 480u32;
        let fb_h = 260u32;
        let mut fb = vec![0xFF00_0000u32; (fb_w * fb_h) as usize];

        let mut params = Win81WindowFrameParams::new(20, 20, 420, 240, "Calculator", true);
        let metrics = win81_title_metrics(20, 20, 420, "Calculator");
        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);

        // With icon_rgba = None, the 16x16 icon slot stays clean titlebar background so the
        // host window manager can draw the real app icon without a second icon behind it.
        for dy in 0..metrics.icon_rect.h {
            for dx in 0..metrics.icon_rect.w {
                assert_eq!(
                    pixel_at(
                        &fb,
                        fb_w,
                        metrics.icon_rect.x + dx,
                        metrics.icon_rect.y + dy
                    ),
                    WIN81_ACTIVE_SKY_BLUE,
                    "expected clean titlebar background at ({}, {})",
                    dx,
                    dy
                );
            }
        }

        // With icon_rgba = Some(&icon), the provided 16x16 icon is blitted into icon_rect.
        let custom_icon = vec![0xFF12_3456u32; 16 * 16];
        params.icon_rgba = Some(&custom_icon);
        render_win81_window_frame_rgba32(&mut fb, fb_w, fb_h, &params);
        assert_eq!(
            pixel_at(&fb, fb_w, metrics.icon_rect.x + 4, metrics.icon_rect.y + 4),
            0xFF12_3456u32
        );
    }

    #[test]
    fn test_win81_start_screen_full_screen_tile_layout_and_render() {
        let screen_w = 1024;
        let screen_h = 768;
        let screen = Win81StartScreen::new(screen_w, screen_h);
        let tiles = screen.layout_start_tiles();

        assert_eq!(tiles.len(), 12);

        // Verify Desktop wide tile (248x120) and exact 8px spacing.
        let desktop = tiles.iter().find(|t| t.app_id == "desktop").unwrap();
        let ie = tiles.iter().find(|t| t.app_id == "iexplore").unwrap();
        let explorer = tiles.iter().find(|t| t.app_id == "explorer").unwrap();
        let cmd = tiles.iter().find(|t| t.app_id == "cmd").unwrap();
        let pc_settings = tiles.iter().find(|t| t.app_id == "pcsettings").unwrap();

        assert_eq!(desktop.rect.w, 248);
        assert_eq!(desktop.rect.h, 120);
        assert_eq!(ie.rect.w, 120);
        assert_eq!(ie.rect.h, 120);
        assert_eq!(ie.rect.x - desktop.rect.right(), 8);
        assert_eq!(explorer.rect.x - ie.rect.right(), 8);
        assert_eq!(cmd.rect.y - desktop.rect.bottom(), 8);
        assert_eq!(pc_settings.color, 0xFF51_33AB);

        // Zero overlapping tiles.
        for i in 0..tiles.len() {
            for j in (i + 1)..tiles.len() {
                assert!(
                    !tiles[i].rect.intersects(tiles[j].rect),
                    "tiles {} and {} overlap",
                    tiles[i].app_id,
                    tiles[j].app_id
                );
            }
        }

        // Render full screen including bottom taskbar region (y = screen_h - 4).
        let mut fb = vec![0xFF12_3456u32; (screen_w * screen_h) as usize];
        render_win81_start_screen_rgba32(&mut fb, screen_w as u32, screen_h as u32, &screen);

        // Covers the entire screen including over the taskbar area.
        assert_eq!(pixel_at(&fb, screen_w as u32, 4, 4), WIN81_START_BG_INDIGO);
        assert_eq!(
            pixel_at(&fb, screen_w as u32, 4, screen_h - 4),
            WIN81_START_BG_INDIGO
        );
        // IE tile pixel color verified.
        assert_eq!(
            pixel_at(&fb, screen_w as u32, ie.rect.x + 2, ie.rect.y + 2),
            0xFF00_78D7
        );
    }

    #[test]
    fn test_win81_start_screen_hit_testing_and_all_apps_toggle() {
        let mut screen = Win81StartScreen::new(1024, 768);
        let tiles = screen.layout_start_tiles();
        let desktop = tiles.iter().find(|t| t.app_id == "desktop").unwrap();
        let ps = tiles.iter().find(|t| t.app_id == "powershell").unwrap();
        let power = screen.power_button_rect();
        let search = screen.search_button_rect();
        let toggle = screen.all_apps_button_rect();

        assert_eq!(toggle.x, 56);
        assert_eq!(toggle.y, 768 - 48);

        assert_eq!(
            screen.hit_test(desktop.rect.x + 10, desktop.rect.y + 10),
            Win81StartHit::DesktopTile
        );
        assert_eq!(
            screen.hit_test(ps.rect.x + 10, ps.rect.y + 10),
            Win81StartHit::Tile("powershell".to_string())
        );
        assert_eq!(
            screen.hit_test(power.x + 10, power.y + 10),
            Win81StartHit::PowerButton
        );
        assert_eq!(
            screen.hit_test(search.x + 10, search.y + 10),
            Win81StartHit::SearchButton
        );
        assert_eq!(
            screen.hit_test(toggle.x + 10, toggle.y + 10),
            Win81StartHit::AllAppsToggle
        );
        assert_eq!(screen.hit_test(4, 4), Win81StartHit::Background);

        // Clicking AllAppsToggle switches to alphabetical AllApps view.
        assert_eq!(screen.view_mode, Win81StartViewMode::StartTiles);
        let click_hit = screen.handle_click(toggle.x + 10, toggle.y + 10);
        assert_eq!(click_hit, Win81StartHit::AllAppsToggle);
        assert_eq!(screen.view_mode, Win81StartViewMode::AllApps);

        let all_apps = screen.layout_all_apps();
        assert_eq!(all_apps.len(), 12);
        assert_eq!(all_apps[0].label, "Calculator");
        assert_eq!(all_apps[11].label, "WordPad");
        assert_eq!(
            screen.hit_test(all_apps[0].rect.x + 10, all_apps[0].rect.y + 10),
            Win81StartHit::Tile("calc".to_string())
        );

        // Clicking AllAppsToggle again returns to StartTiles.
        screen.handle_click(toggle.x + 10, toggle.y + 10);
        assert_eq!(screen.view_mode, Win81StartViewMode::StartTiles);
    }

    #[test]
    fn test_win81_start_screen_hover_white_border_and_teal_theme() {
        let mut screen = Win81StartScreen::new(1024, 768);
        screen.theme = Win81StartTheme::Teal;

        let tiles = screen.layout_start_tiles();
        let calc = tiles.iter().find(|t| t.app_id == "calc").unwrap();
        let hit = screen.set_hovered(calc.rect.x + 20, calc.rect.y + 20);
        assert_eq!(hit, Win81StartHit::Tile("calc".to_string()));

        let mut fb = vec![0u32; 1024 * 768];
        render_win81_start_screen_rgba32(&mut fb, 1024, 768, &screen);

        // Teal theme background verified.
        assert_eq!(pixel_at(&fb, 1024, 4, 4), WIN81_START_BG_TEAL);
        // Crisp 2px white hover border around Calculator tile.
        assert_eq!(pixel_at(&fb, 1024, calc.rect.x, calc.rect.y), 0xFFFF_FFFF);
        assert_eq!(
            pixel_at(&fb, 1024, calc.rect.x + 1, calc.rect.y + 1),
            0xFFFF_FFFF
        );
        // Interior pixel remains Calculator blue #2672EC.
        assert_eq!(
            pixel_at(&fb, 1024, calc.rect.x + 3, calc.rect.y + 3),
            0xFF26_72EC
        );
    }
}
