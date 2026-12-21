//! Standalone zero-import `no_std` Rust/WASM Windows Media Player core
//! (`public/vibedos-wasm/vibe-wmplayer.wasm`).
//! Includes playlist queue, repeat/shuffle transport, 10-band EQ presets, and
//! 32bpp RGBA spectrum-bar visualizer renderer.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WMPLAYER_VERSION: u32 = 1;
pub const MAX_TRACKS: usize = 64;
pub const EQ_BANDS: usize = 10;
const VIS_MAX_W: usize = 320;
const VIS_MAX_H: usize = 160;

pub const STATE_STOPPED: u32 = 0;
pub const STATE_PLAYING: u32 = 1;
pub const STATE_PAUSED: u32 = 2;

pub struct WmPlayer {
    pub state: u32,
    pub track_count: usize,
    pub track_idx: usize,
    pub repeat: bool,
    pub eq_db: [i8; EQ_BANDS],
    pub bars: [u8; 16],
}

impl WmPlayer {
    pub const fn new() -> Self {
        Self {
            state: STATE_STOPPED,
            track_count: 0,
            track_idx: 0,
            repeat: false,
            eq_db: [0; EQ_BANDS],
            bars: [0; 16],
        }
    }

    pub fn next(&mut self) -> u32 {
        if self.track_count == 0 { return 0; }
        if self.track_idx + 1 < self.track_count {
            self.track_idx += 1;
        } else if self.repeat {
            self.track_idx = 0;
        } else {
            self.state = STATE_STOPPED;
        }
        self.track_idx as u32
    }

    pub fn prev(&mut self) -> u32 {
        if self.track_count == 0 { return 0; }
        if self.track_idx > 0 {
            self.track_idx -= 1;
        } else if self.repeat {
            self.track_idx = self.track_count - 1;
        }
        self.track_idx as u32
    }

    pub fn apply_eq_preset(&mut self, preset: u32) {
        self.eq_db = match preset {
            1 => [5, 4, 2, 0, -1, -1, 1, 3, 4, 5],   // Rock
            2 => [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],     // Bass Boost
            3 => [0, 0, 0, 2, 4, 4, 2, 0, 0, 0],     // Vocal
            4 => [3, 2, 1, 2, -1, -1, 1, 2, 3, 4],   // Jazz
            _ => [0; EQ_BANDS],                      // Flat
        };
    }
}

/// Renders WMP classic dark green/lime spectrum bars into a 32bpp RGBA buffer.
pub fn render_spectrum_rgba(buf: &mut [u32], w: usize, h: usize, bars: &[u8; 16]) {
    let cw = w.min(VIS_MAX_W);
    let ch = h.min(VIS_MAX_H);
    let bg = 0xFF0A_120Au32;
    let bar_w = (cw / 16).max(2);
    for y in 0..ch {
        let row = y * cw;
        if row >= buf.len() { break; }
        for x in 0..cw {
            let b_idx = (x / bar_w).min(15);
            let local_x = x % bar_w;
            let bar_h = ((bars[b_idx] as usize) * ch) / 100;
            let from_bottom = ch - 1 - y;
            let mut px = bg;
            if local_x + 2 < bar_w && from_bottom < bar_h && (from_bottom & 3) != 3 {
                px = if from_bottom * 4 > ch * 3 {
                    0xFF20_20FFu32 // peak red
                } else if from_bottom * 2 > ch {
                    0xFF20_E0FFu32 // mid yellow
                } else {
                    0xFF20_E020u32 // base green
                };
            }
            if row + x < buf.len() { buf[row + x] = px; }
        }
    }
}

static mut PLAYER: WmPlayer = WmPlayer::new();
static mut VIS_BUF: [u32; VIS_MAX_W * VIS_MAX_H] = [0; VIS_MAX_W * VIS_MAX_H];

#[unsafe(no_mangle)] pub extern "C" fn wmplayer_version() -> u32 { WMPLAYER_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_vis_ptr() -> *mut u32 { core::ptr::addr_of_mut!(VIS_BUF) as *mut u32 }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_bars_ptr() -> *mut u8 { unsafe { core::ptr::addr_of_mut!(PLAYER.bars) as *mut u8 } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_eq_ptr() -> *const i8 { unsafe { core::ptr::addr_of!(PLAYER.eq_db) as *const i8 } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_reset() { unsafe { *core::ptr::addr_of_mut!(PLAYER) = WmPlayer::new(); } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_set_playlist(count: u32, repeat: u32) {
    unsafe {
        let p = &mut *core::ptr::addr_of_mut!(PLAYER);
        p.track_count = (count as usize).min(MAX_TRACKS);
        p.track_idx = 0;
        p.repeat = repeat != 0;
    }
}
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_play() { unsafe { (*core::ptr::addr_of_mut!(PLAYER)).state = STATE_PLAYING; } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_pause() { unsafe { (*core::ptr::addr_of_mut!(PLAYER)).state = STATE_PAUSED; } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_stop() { unsafe { (*core::ptr::addr_of_mut!(PLAYER)).state = STATE_STOPPED; } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_state() -> u32 { unsafe { (*core::ptr::addr_of!(PLAYER)).state } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_next() -> u32 { unsafe { (*core::ptr::addr_of_mut!(PLAYER)).next() } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_prev() -> u32 { unsafe { (*core::ptr::addr_of_mut!(PLAYER)).prev() } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_apply_eq_preset(preset: u32) { unsafe { (*core::ptr::addr_of_mut!(PLAYER)).apply_eq_preset(preset); } }
#[unsafe(no_mangle)] pub extern "C" fn wmplayer_render_spectrum(w: u32, h: u32) -> u32 {
    unsafe {
        let bars = (*core::ptr::addr_of!(PLAYER)).bars;
        render_spectrum_rgba(&mut *core::ptr::addr_of_mut!(VIS_BUF), w as usize, h as usize, &bars);
    }
    w.min(VIS_MAX_W as u32) * h.min(VIS_MAX_H as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_eq_and_vis() {
        let mut p = WmPlayer::new();
        p.track_count = 3;
        p.repeat = true;
        assert_eq!(p.next(), 1);
        assert_eq!(p.next(), 2);
        assert_eq!(p.next(), 0);
        assert_eq!(p.prev(), 2);
        p.apply_eq_preset(1);
        assert_eq!(p.eq_db[0], 5);
        let mut vis = [0u32; 160 * 64];
        p.bars[0] = 80;
        render_spectrum_rgba(&mut vis, 160, 64, &p.bars);
        assert_ne!(vis[63 * 160 + 2], 0xFF0A_120A);
    }
}
