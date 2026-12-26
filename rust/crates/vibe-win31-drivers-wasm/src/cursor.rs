//! Windows 3.1 `DRIVERS/DISPLAY/4PLANE/CURSOR.INC` and `DRIVERS/MOUSE` cursor
//! decoder, hotspot clip rect, and guest cursor suppression flag.

pub const CUR_WIDTH: usize = 32;
pub const CUR_HEIGHT: usize = 32;
pub const CUR_PLANE_BYTES: usize = (CUR_WIDTH / 8) * CUR_HEIGHT; // 128
pub const CUR_MASK_BYTES: usize = CUR_PLANE_BYTES * 2; // 256 (AND + XOR)
pub const CUR_RGBA_BYTES: usize = CUR_WIDTH * CUR_HEIGHT * 4; // 4096

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClipRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// Decode a Win3.1 32x32 1bpp monochrome cursor (128-byte AND mask followed by
/// 128-byte XOR mask, MSB first) into 32x32 RGBA pixels.
///
/// Mask rules from Win3.1 DISPLAY.DRV:
/// - AND=0, XOR=0 -> black opaque (0, 0, 0, 255)
/// - AND=0, XOR=1 -> white opaque (255, 255, 255, 255)
/// - AND=1, XOR=0 -> transparent (0, 0, 0, 0)
/// - AND=1, XOR=1 -> inverted marker (255, 255, 255, 128)
pub fn decode_cursor_1bpp_to_rgba(and_xor: &[u8], out_rgba: &mut [u8]) -> bool {
    if and_xor.len() < CUR_MASK_BYTES || out_rgba.len() < CUR_RGBA_BYTES {
        return false;
    }
    let and_plane = &and_xor[..CUR_PLANE_BYTES];
    let xor_plane = &and_xor[CUR_PLANE_BYTES..CUR_MASK_BYTES];

    for row in 0..CUR_HEIGHT {
        let row_off = row * (CUR_WIDTH / 8);
        for col_byte in 0..(CUR_WIDTH / 8) {
            let ab = and_plane[row_off + col_byte];
            let xb = xor_plane[row_off + col_byte];
            for bit in 0..8 {
                let mask = 0x80u8 >> bit;
                let a = (ab & mask) != 0;
                let x = (xb & mask) != 0;
                let px = col_byte * 8 + bit;
                let di = (row * CUR_WIDTH + px) * 4;
                let rgba = match (a, x) {
                    (false, false) => [0, 0, 0, 255],
                    (false, true) => [255, 255, 255, 255],
                    (true, false) => [0, 0, 0, 0],
                    (true, true) => [255, 255, 255, 128],
                };
                out_rgba[di..di + 4].copy_from_slice(&rgba);
            }
        }
    }
    true
}

/// Compute the clipped screen rectangle for a 32x32 cursor centered at `(cx, cy)`
/// with hotspot `(hot_x, hot_y)` inside a screen of `(screen_w, screen_h)`.
pub fn cursor_clip_rect(
    cx: i32,
    cy: i32,
    hot_x: i32,
    hot_y: i32,
    screen_w: i32,
    screen_h: i32,
) -> ClipRect {
    if screen_w <= 0 || screen_h <= 0 {
        return ClipRect {
            x: 0,
            y: 0,
            w: 0,
            h: 0,
        };
    }
    let hx = hot_x.clamp(0, (CUR_WIDTH - 1) as i32);
    let hy = hot_y.clamp(0, (CUR_HEIGHT - 1) as i32);
    let left = (cx - hx).max(0);
    let top = (cy - hy).max(0);
    let right = (cx - hx + CUR_WIDTH as i32).min(screen_w);
    let bottom = (cy - hy + CUR_HEIGHT as i32).min(screen_h);
    ClipRect {
        x: left,
        y: top,
        w: (right - left).max(0),
        h: (bottom - top).max(0),
    }
}

/// Tracks whether the host DOM cursor suppresses the guest Win3.1 cursor.
#[derive(Clone, Copy, Debug)]
pub struct CursorSuppressionState {
    pub host_dom_active: bool,
    pub guest_visible: bool,
}

impl CursorSuppressionState {
    pub const fn new() -> Self {
        Self {
            host_dom_active: false,
            guest_visible: true,
        }
    }

    pub fn set_host_dom_active(&mut self, active: bool) {
        self.host_dom_active = active;
    }

    pub fn set_guest_visible(&mut self, visible: bool) {
        self.guest_visible = visible;
    }

    /// True only when the guest wants a cursor AND the host DOM cursor is not active.
    pub fn should_draw_guest(&self) -> bool {
        self.guest_visible && !self.host_dom_active
    }
}
