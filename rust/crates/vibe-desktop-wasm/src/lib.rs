//! Standalone zero-import `no_std` Rust/WASM window-manager & desktop core
//! for `src/nt/x86hle/kernelDesktop.ts`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const DESKTOP_VERSION: u32 = 1;
pub const MAX_WINS: usize = 64;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct WinRect {
    pub hwnd: u32,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub visible: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[inline]
pub fn rect_union(a: Rect, b: Rect) -> Rect {
    if a.right <= a.left || a.bottom <= a.top { return b; }
    if b.right <= b.left || b.bottom <= b.top { return a; }
    Rect {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    }
}

#[inline]
pub fn rect_intersect(a: Rect, b: Rect) -> Rect {
    let left = a.left.max(b.left);
    let top = a.top.max(b.top);
    let right = a.right.min(b.right);
    let bottom = a.bottom.min(b.bottom);
    if right <= left || bottom <= top {
        Rect::default()
    } else {
        Rect { left, top, right, bottom }
    }
}

static mut WINS: [WinRect; MAX_WINS] = [WinRect { hwnd: 0, x: 0, y: 0, w: 0, h: 0, visible: 0 }; MAX_WINS];
static mut WIN_COUNT: usize = 0;
static mut OUT_RECT: Rect = Rect { left: 0, top: 0, right: 0, bottom: 0 };

#[unsafe(no_mangle)] pub extern "C" fn desktop_version() -> u32 { DESKTOP_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn desktop_wins_ptr() -> *mut WinRect { core::ptr::addr_of_mut!(WINS) as *mut WinRect }
#[unsafe(no_mangle)] pub extern "C" fn desktop_out_rect_ptr() -> *const Rect { core::ptr::addr_of!(OUT_RECT) }
#[unsafe(no_mangle)] pub extern "C" fn desktop_set_win_count(n: u32) { unsafe { WIN_COUNT = (n as usize).min(MAX_WINS); } }

/// Returns HWND of the topmost visible window containing `(px, py)` (array ordered back-to-front).
#[unsafe(no_mangle)]
pub extern "C" fn desktop_hit_test(px: i32, py: i32) -> u32 {
    unsafe {
        let count = WIN_COUNT;
        let wins = &*core::ptr::addr_of!(WINS);
        for i in (0..count).rev() {
            let w = wins[i];
            if w.visible != 0 && px >= w.x && py >= w.y && px < w.x + w.w && py < w.y + w.h {
                return w.hwnd;
            }
        }
        0
    }
}

/// Raises window `hwnd` to the top (end) of the Z-order array.
#[unsafe(no_mangle)]
pub extern "C" fn desktop_raise_window(hwnd: u32) -> u32 {
    unsafe {
        let count = WIN_COUNT;
        let wins = &mut *core::ptr::addr_of_mut!(WINS);
        if let Some(pos) = (0..count).find(|&i| wins[i].hwnd == hwnd) {
            let item = wins[pos];
            for i in (pos + 1)..count { wins[i - 1] = wins[i]; }
            wins[count - 1] = item;
            return 1;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn desktop_rect_union(
    al: i32, at: i32, ar: i32, ab: i32,
    bl: i32, bt: i32, br: i32, bb: i32,
) -> u32 {
    let u = rect_union(Rect { left: al, top: at, right: ar, bottom: ab }, Rect { left: bl, top: bt, right: br, bottom: bb });
    unsafe { OUT_RECT = u; }
    if u.right > u.left && u.bottom > u.top { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn desktop_rect_intersect(
    al: i32, at: i32, ar: i32, ab: i32,
    bl: i32, bt: i32, br: i32, bb: i32,
) -> u32 {
    let r = rect_intersect(Rect { left: al, top: at, right: ar, bottom: ab }, Rect { left: bl, top: bt, right: br, bottom: bb });
    unsafe { OUT_RECT = r; }
    if r.right > r.left && r.bottom > r.top { 1 } else { 0 }
}

/// Returns packed `(row << 16) | col` for icon `index` on a top-to-bottom column grid.
#[unsafe(no_mangle)]
pub extern "C" fn desktop_icon_grid_pos(index: u32, work_h: u32, cell_h: u32) -> u32 {
    let rows = (work_h / cell_h.max(1)).max(1);
    let col = index / rows;
    let row = index % rows;
    (row << 16) | (col & 0xFFFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_test_and_rects() {
        let u = rect_union(Rect { left: 10, top: 20, right: 50, bottom: 60 }, Rect { left: 30, top: 10, right: 80, bottom: 40 });
        assert_eq!((u.left, u.top, u.right, u.bottom), (10, 10, 80, 60));
        let i = rect_intersect(Rect { left: 10, top: 20, right: 50, bottom: 60 }, Rect { left: 30, top: 10, right: 80, bottom: 40 });
        assert_eq!((i.left, i.top, i.right, i.bottom), (30, 20, 50, 40));
    }
}
