//! Standalone zero-import `no_std` Rust/WASM Windows Movie Maker timeline engine
//! (`public/vibedos-wasm/vibe-moviemk.wasm`).
//! Zero audio-hardware error dialogs: always reports software audio mixer ready.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const MOVIEMK_VERSION: u32 = 1;
pub const MAX_CLIPS: usize = 64;

pub const TRANS_NONE: u32 = 0;
pub const TRANS_FADE: u32 = 1;
pub const TRANS_CROSS_DISSOLVE: u32 = 2;
pub const TRANS_WIPE_LEFT: u32 = 3;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Clip {
    pub id: u32,
    pub duration_ms: u32,
    pub trim_in_ms: u32,
    pub trim_out_ms: u32,
    pub transition: u32,
    pub trans_ms: u32,
}

impl Clip {
    #[inline]
    pub fn effective_ms(&self) -> u32 {
        let base = self.duration_ms.saturating_sub(self.trim_in_ms).saturating_sub(self.trim_out_ms);
        base.saturating_sub(self.trans_ms.min(base))
    }
}

pub struct Timeline {
    pub clips: [Clip; MAX_CLIPS],
    pub count: usize,
    pub playhead_ms: u32,
    pub playing: bool,
    pub audio_ready: bool,
}

impl Timeline {
    pub const fn new() -> Self {
        Self {
            clips: [Clip { id: 0, duration_ms: 0, trim_in_ms: 0, trim_out_ms: 0, transition: 0, trans_ms: 0 }; MAX_CLIPS],
            count: 0,
            playhead_ms: 0,
            playing: false,
            audio_ready: true, // software audio mixer always available
        }
    }

    pub fn add_clip(&mut self, id: u32, duration_ms: u32) -> bool {
        if self.count >= MAX_CLIPS { return false; }
        self.clips[self.count] = Clip { id, duration_ms, trim_in_ms: 0, trim_out_ms: 0, transition: TRANS_NONE, trans_ms: 0 };
        self.count += 1;
        true
    }

    pub fn total_duration_ms(&self) -> u32 {
        let mut total = 0u32;
        for i in 0..self.count {
            total = total.saturating_add(self.clips[i].effective_ms());
        }
        total
    }

    pub fn split_at_playhead(&mut self) -> bool {
        if self.count >= MAX_CLIPS { return false; }
        let mut acc = 0u32;
        for i in 0..self.count {
            let d = self.clips[i].effective_ms();
            if self.playhead_ms > acc && self.playhead_ms < acc + d {
                let left = self.playhead_ms - acc;
                let right = d - left;
                for j in (i + 1..self.count).rev() {
                    self.clips[j + 1] = self.clips[j];
                }
                let next_id = self.clips[i].id + 1000;
                self.clips[i].duration_ms = left;
                self.clips[i].trim_in_ms = 0;
                self.clips[i].trim_out_ms = 0;
                self.clips[i + 1] = Clip { id: next_id, duration_ms: right, trim_in_ms: 0, trim_out_ms: 0, transition: TRANS_NONE, trans_ms: 0 };
                self.count += 1;
                return true;
            }
            acc = acc.saturating_add(d);
        }
        false
    }

    pub fn clip_index_at(&self, ms: u32) -> i32 {
        let mut acc = 0u32;
        for i in 0..self.count {
            let d = self.clips[i].effective_ms();
            if ms >= acc && ms < acc + d {
                return i as i32;
            }
            acc = acc.saturating_add(d);
        }
        -1
    }
}

static mut TL: Timeline = Timeline::new();

#[unsafe(no_mangle)] pub extern "C" fn moviemk_version() -> u32 { MOVIEMK_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn moviemk_audio_ready() -> u32 { unsafe { if (*core::ptr::addr_of!(TL)).audio_ready { 1 } else { 0 } } }
#[unsafe(no_mangle)] pub extern "C" fn moviemk_reset() { unsafe { *core::ptr::addr_of_mut!(TL) = Timeline::new(); } }
#[unsafe(no_mangle)] pub extern "C" fn moviemk_clip_count() -> u32 { unsafe { (*core::ptr::addr_of!(TL)).count as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn moviemk_total_duration_ms() -> u32 { unsafe { (*core::ptr::addr_of!(TL)).total_duration_ms() } }
#[unsafe(no_mangle)] pub extern "C" fn moviemk_add_clip(id: u32, duration_ms: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(TL)).add_clip(id, duration_ms) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn moviemk_set_transition(idx: u32, trans: u32, trans_ms: u32) -> u32 {
    unsafe {
        let t = &mut *core::ptr::addr_of_mut!(TL);
        if (idx as usize) >= t.count { return 0; }
        t.clips[idx as usize].transition = trans;
        t.clips[idx as usize].trans_ms = trans_ms;
        1
    }
}
#[unsafe(no_mangle)] pub extern "C" fn moviemk_seek(ms: u32) {
    unsafe {
        let t = &mut *core::ptr::addr_of_mut!(TL);
        let max = t.total_duration_ms();
        t.playhead_ms = ms.min(max);
    }
}
#[unsafe(no_mangle)] pub extern "C" fn moviemk_playhead_ms() -> u32 { unsafe { (*core::ptr::addr_of!(TL)).playhead_ms } }
#[unsafe(no_mangle)] pub extern "C" fn moviemk_split_at_playhead() -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(TL)).split_at_playhead() { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn moviemk_clip_index_at(ms: u32) -> i32 {
    unsafe { (*core::ptr::addr_of!(TL)).clip_index_at(ms) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeline_split_and_audio_ready() {
        let mut tl = Timeline::new();
        assert!(tl.audio_ready);
        assert!(tl.add_clip(1, 10_000));
        assert!(tl.add_clip(2, 5_000));
        assert_eq!(tl.total_duration_ms(), 15_000);
        tl.playhead_ms = 4_000;
        assert!(tl.split_at_playhead());
        assert_eq!(tl.count, 3);
        assert_eq!(tl.total_duration_ms(), 15_000);
        assert_eq!(tl.clip_index_at(12_000), 2);
    }
}
