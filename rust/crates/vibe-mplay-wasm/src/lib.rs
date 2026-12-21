//! Freestanding Rust port of Windows XP `mplay32.exe`
//! (`WINDOWS/system32/mplay32.exe`, 123,392 bytes, PE32 i386,
//! SHA-256 `c229b5af9f5bb641654dc0ebe6bbd0a66f215fd97ae50ae0a748cb5a2cf2e040`).
//!
//! Covers core transport, timeline, and formatting logic referenced in `mplay32.exe`:
//! - Transport state machine (`STOPPED`, `PLAYING`, `PAUSED`) with selection clamping
//!   (`SetSelection` at `0x1001590`), auto-repeat, and auto-rewind
//! - Trackbar mapping (`msctls_trackbar32` / `MPlayerTrackMap` at `0x100188c..0x10018ac`)
//! - Time, millisecond, frame, and TMSF formatters (`HH:MM:SS`, `MM:SS.mmm`, `TT:MM:SS:FF`)
//! - Title formatter (`%s - %s` with `(Untitled)` fallback, `0x1001990..0x10019b0`)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const MPLAY_VERSION: u32 = 1;

pub const STATE_STOPPED: u32 = 0;
pub const STATE_PLAYING: u32 = 1;
pub const STATE_PAUSED: u32 = 2;

pub struct Transport {
    pub state: u32,
    pub duration_ms: u32,
    pub position_ms: u32,
    pub sel_start_ms: u32,
    pub sel_end_ms: u32,
    pub repeat: bool,
    pub auto_rewind: bool,
}

impl Transport {
    pub const fn new() -> Self {
        Self {
            state: STATE_STOPPED,
            duration_ms: 0,
            position_ms: 0,
            sel_start_ms: 0,
            sel_end_ms: 0,
            repeat: false,
            auto_rewind: true,
        }
    }

    pub fn load(&mut self, duration_ms: u32) {
        self.state = STATE_STOPPED;
        self.duration_ms = duration_ms;
        self.position_ms = 0;
        self.sel_start_ms = 0;
        self.sel_end_ms = duration_ms;
    }

    pub fn set_selection(&mut self, start_ms: u32, end_ms: u32) {
        let s = start_ms.min(self.duration_ms);
        let e = end_ms.min(self.duration_ms).max(s);
        self.sel_start_ms = s;
        self.sel_end_ms = e;
    }

    pub fn play(&mut self) {
        if self.duration_ms == 0 {
            return;
        }
        if self.position_ms >= self.effective_end() || self.position_ms < self.sel_start_ms {
            self.position_ms = self.sel_start_ms;
        }
        self.state = STATE_PLAYING;
    }

    pub fn pause(&mut self) {
        if self.state == STATE_PLAYING {
            self.state = STATE_PAUSED;
        } else if self.state == STATE_PAUSED {
            self.state = STATE_PLAYING;
        }
    }

    pub fn stop(&mut self) {
        self.state = STATE_STOPPED;
        if self.auto_rewind {
            self.position_ms = self.sel_start_ms;
        }
    }

    pub fn seek(&mut self, pos_ms: u32) {
        self.position_ms = pos_ms.min(self.duration_ms);
    }

    #[inline]
    fn effective_end(&self) -> u32 {
        if self.sel_end_ms > self.sel_start_ms {
            self.sel_end_ms
        } else {
            self.duration_ms
        }
    }

    /// Advances playback by `dt_ms`. Returns current state.
    pub fn tick(&mut self, dt_ms: u32) -> u32 {
        if self.state != STATE_PLAYING || self.duration_ms == 0 {
            return self.state;
        }
        let end = self.effective_end();
        let next = self.position_ms.saturating_add(dt_ms);
        if next >= end {
            if self.repeat {
                let span = end.saturating_sub(self.sel_start_ms);
                self.position_ms = if span > 0 {
                    self.sel_start_ms + ((next - self.sel_start_ms) % span)
                } else {
                    self.sel_start_ms
                };
            } else {
                self.position_ms = if self.auto_rewind { self.sel_start_ms } else { end };
                self.state = STATE_STOPPED;
            }
        } else {
            self.position_ms = next;
        }
        self.state
    }
}

#[inline]
pub fn pos_to_tick(pos_ms: u32, duration_ms: u32, max_ticks: u32) -> u32 {
    if duration_ms == 0 || max_ticks == 0 {
        return 0;
    }
    let p = pos_ms.min(duration_ms) as u64;
    ((p * (max_ticks as u64)) / (duration_ms as u64)) as u32
}

#[inline]
pub fn tick_to_pos(tick: u32, duration_ms: u32, max_ticks: u32) -> u32 {
    if max_ticks == 0 {
        return 0;
    }
    let t = tick.min(max_ticks) as u64;
    ((t * (duration_ms as u64)) / (max_ticks as u64)) as u32
}

fn push_u8(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

fn push_bytes(out: &mut [u8], pos: &mut usize, s: &[u8]) {
    for &b in s {
        push_u8(out, pos, b);
    }
}

fn push_2d(out: &mut [u8], pos: &mut usize, v: u32) {
    push_u8(out, pos, b'0' + ((v / 10) % 10) as u8);
    push_u8(out, pos, b'0' + (v % 10) as u8);
}

fn push_3d(out: &mut [u8], pos: &mut usize, v: u32) {
    push_u8(out, pos, b'0' + ((v / 100) % 10) as u8);
    push_u8(out, pos, b'0' + ((v / 10) % 10) as u8);
    push_u8(out, pos, b'0' + (v % 10) as u8);
}

/// Formats milliseconds as `HH:MM:SS` (or `HH:MM:SS.mmm` if `with_ms` is true).
pub fn format_time_ms(ms: u32, with_ms: bool, out: &mut [u8]) -> usize {
    let total_secs = ms / 1000;
    let rem_ms = ms % 1000;
    let hrs = total_secs / 3600;
    let mins = (total_secs % 3600) / 60;
    let secs = total_secs % 60;
    let mut pos = 0usize;
    push_2d(out, &mut pos, hrs);
    push_u8(out, &mut pos, b':');
    push_2d(out, &mut pos, mins);
    push_u8(out, &mut pos, b':');
    push_2d(out, &mut pos, secs);
    if with_ms {
        push_u8(out, &mut pos, b'.');
        push_3d(out, &mut pos, rem_ms);
    }
    pos
}

/// Formats a packed CD-Audio TMSF value (`TT:MM:SS:FF`) into `out`.
pub fn format_tmsf(track: u32, min: u32, sec: u32, frame: u32, out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    push_2d(out, &mut pos, track);
    push_u8(out, &mut pos, b':');
    push_2d(out, &mut pos, min);
    push_u8(out, &mut pos, b':');
    push_2d(out, &mut pos, sec);
    push_u8(out, &mut pos, b':');
    push_2d(out, &mut pos, frame);
    pos
}

/// Formats window title `"<file> - Media Player"`, falling back to `"(Untitled)"`.
pub fn format_title(filename: &[u8], app_name: &[u8], out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    if filename.is_empty() {
        push_bytes(out, &mut pos, b"(Untitled)");
    } else {
        push_bytes(out, &mut pos, filename);
    }
    push_bytes(out, &mut pos, b" - ");
    push_bytes(out, &mut pos, app_name);
    pos
}

// ============================================================================
// Linear-memory C ABI exports
// ============================================================================

static mut TRANSPORT: Transport = Transport::new();
static mut NAME_BUF: [u8; 256] = [0; 256];
static mut OUT_BUF: [u8; 256] = [0; 256];

#[unsafe(no_mangle)]
pub extern "C" fn mplay_version() -> u32 {
    MPLAY_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_name_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(NAME_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_load(duration_ms: u32) {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).load(duration_ms); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_set_selection(start_ms: u32, end_ms: u32) {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).set_selection(start_ms, end_ms); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_set_options(repeat: u32, auto_rewind: u32) {
    unsafe {
        let t = &mut *core::ptr::addr_of_mut!(TRANSPORT);
        t.repeat = repeat != 0;
        t.auto_rewind = auto_rewind != 0;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_play() {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).play(); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_pause() {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).pause(); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_stop() {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).stop(); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_seek(pos_ms: u32) {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).seek(pos_ms); }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_tick(dt_ms: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(TRANSPORT)).tick(dt_ms) }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_state() -> u32 {
    unsafe { (*core::ptr::addr_of!(TRANSPORT)).state }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_position_ms() -> u32 {
    unsafe { (*core::ptr::addr_of!(TRANSPORT)).position_ms }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_pos_to_tick(pos_ms: u32, duration_ms: u32, max_ticks: u32) -> u32 {
    pos_to_tick(pos_ms, duration_ms, max_ticks)
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_tick_to_pos(tick: u32, duration_ms: u32, max_ticks: u32) -> u32 {
    tick_to_pos(tick, duration_ms, max_ticks)
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_format_time_ms(ms: u32, with_ms: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_time_ms(ms, with_ms != 0, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_format_tmsf(track: u32, min: u32, sec: u32, frame: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_tmsf(track, min, sec, frame, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn mplay_format_title(file_len: u32, app_len: u32) -> u32 {
    let fl = (file_len as usize).min(256);
    let al = (app_len as usize).min(256 - fl);
    unsafe {
        let buf = &*core::ptr::addr_of!(NAME_BUF);
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_title(&buf[..fl], &buf[fl..fl + al], out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_and_formatters() {
        let mut t = Transport::new();
        t.load(10_000);
        t.set_selection(2_000, 6_000);
        t.repeat = true;
        t.play();
        assert_eq!(t.position_ms, 2_000);
        t.tick(5_000);
        assert_eq!(t.position_ms, 3_000);
        t.repeat = false;
        t.tick(4_000);
        assert_eq!(t.state, STATE_STOPPED);
        assert_eq!(t.position_ms, 2_000);

        let mut out = [0u8; 64];
        let n = format_time_ms(3_661_234, true, &mut out);
        assert_eq!(&out[..n], b"01:01:01.234");
        let n2 = format_tmsf(2, 3, 4, 55, &mut out);
        assert_eq!(&out[..n2], b"02:03:04:55");
    }
}
