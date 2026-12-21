//! Freestanding Rust port of Windows XP On-Screen Keyboard (`osk.exe`)
//! (`WINDOWS/system32/osk.exe`, 215,552 bytes, PE32 i386,
//! SHA-256 `de35aafaeec9a73fa2f2921073439809ef2b06281d2d637284aef5ae7dbe421b`).
//!
//! Derived from `osk.exe` `.text` strings (`0x1001360..0x10018dc`):
//! - Modifier latch/lock bitmask (`SHIFT`, `CTRL`, `ALT`, `LWIN`, `RWIN`, `CAPSLOCK`, `NUMLOCK`)
//! - Exact SendKeys token emitter (`{RIGHT}`, `{LEFT}`, `{UP}`, `{DOWN}`, `{HOME}`, `{END}`,
//!   `{PGUP}`, `{PGDN}`, `{INSERT}`, `{DEL}`, `{BS}`, `{TAB}`, `{enter}`, `{caplock}`, `{NUMLOCK}`)
//! - Effective uppercase resolution (`CapsLock XOR Shift`)
//! - Accessibility dwell-click hover timer state machine
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const OSK_VERSION: u32 = 1;

// Modifier bit flags.
pub const MOD_SHIFT: u32 = 1 << 0;
pub const MOD_CTRL: u32 = 1 << 1;
pub const MOD_ALT: u32 = 1 << 2;
pub const MOD_WIN: u32 = 1 << 3;
pub const MOD_CAPSLOCK: u32 = 1 << 4;
pub const MOD_NUMLOCK: u32 = 1 << 5;

// Win32 virtual key codes for special keys.
pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_CAPITAL: u32 = 0x14;
pub const VK_PRIOR: u32 = 0x21; // Page Up
pub const VK_NEXT: u32 = 0x22; // Page Down
pub const VK_END: u32 = 0x23;
pub const VK_HOME: u32 = 0x24;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_INSERT: u32 = 0x2D;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_NUMLOCK: u32 = 0x90;

pub struct OskState {
    pub latched: u32,
    pub locked: u32,
    pub dwell_threshold_ms: u32,
    pub dwell_key: u32,
    pub dwell_elapsed_ms: u32,
}

impl OskState {
    pub const fn new() -> Self {
        Self {
            latched: 0,
            locked: 0,
            dwell_threshold_ms: 1000,
            dwell_key: 0,
            dwell_elapsed_ms: 0,
        }
    }

    pub fn reset(&mut self) {
        self.latched = 0;
        self.locked = 0;
        self.dwell_key = 0;
        self.dwell_elapsed_ms = 0;
    }

    #[inline]
    pub fn effective_mods(&self) -> u32 {
        self.latched | self.locked
    }

    /// Toggles a momentary modifier (`SHIFT`/`CTRL`/`ALT`/`WIN`) or lock (`CAPSLOCK`/`NUMLOCK`).
    pub fn toggle_mod(&mut self, flag: u32) {
        if flag == MOD_CAPSLOCK || flag == MOD_NUMLOCK {
            self.locked ^= flag;
        } else {
            self.latched ^= flag;
        }
    }

    /// Returns whether ASCII letters should be emitted uppercase (`CapsLock XOR Shift`).
    #[inline]
    pub fn is_uppercase_active(&self) -> bool {
        let m = self.effective_mods();
        let shift = (m & MOD_SHIFT) != 0;
        let caps = (m & MOD_CAPSLOCK) != 0;
        shift ^ caps
    }

    /// Consumes momentary latched modifiers after a normal key press.
    pub fn consume_latched(&mut self) {
        self.latched = 0;
    }

    /// Advances accessibility dwell timer for `hover_vk`. Returns the triggered `vk` or `0`.
    pub fn dwell_tick(&mut self, hover_vk: u32, dt_ms: u32) -> u32 {
        if hover_vk == 0 {
            self.dwell_key = 0;
            self.dwell_elapsed_ms = 0;
            return 0;
        }
        if hover_vk != self.dwell_key {
            self.dwell_key = hover_vk;
            self.dwell_elapsed_ms = 0;
            return 0;
        }
        self.dwell_elapsed_ms = self.dwell_elapsed_ms.saturating_add(dt_ms);
        if self.dwell_elapsed_ms >= self.dwell_threshold_ms && self.dwell_threshold_ms > 0 {
            self.dwell_elapsed_ms = 0;
            return hover_vk;
        }
        0
    }
}

/// Returns the exact SendKeys token string from `osk.exe` `.text` (`0x1001360..0x10018dc`).
pub fn vk_to_sendkeys(vk: u32) -> &'static [u8] {
    match vk {
        VK_BACK => b"{BS}",
        VK_TAB => b"{TAB}",
        VK_RETURN => b"{enter}",
        VK_CAPITAL => b"{caplock}",
        VK_PRIOR => b"{PGUP}",
        VK_NEXT => b"{PGDN}",
        VK_END => b"{END}",
        VK_HOME => b"{HOME}",
        VK_LEFT => b"{LEFT}",
        VK_UP => b"{UP}",
        VK_RIGHT => b"{RIGHT}",
        VK_DOWN => b"{DOWN}",
        VK_INSERT => b"{INSERT}",
        VK_DELETE => b"{DEL}",
        VK_NUMLOCK => b"{NUMLOCK}",
        _ => b"",
    }
}

static mut STATE: OskState = OskState::new();
static mut OUT_BUF: [u8; 64] = [0; 64];

#[unsafe(no_mangle)] pub extern "C" fn osk_version() -> u32 { OSK_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn osk_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn osk_reset() { unsafe { (*core::ptr::addr_of_mut!(STATE)).reset(); } }
#[unsafe(no_mangle)] pub extern "C" fn osk_toggle_mod(flag: u32) -> u32 {
    unsafe {
        let s = &mut *core::ptr::addr_of_mut!(STATE);
        s.toggle_mod(flag);
        s.effective_mods()
    }
}
#[unsafe(no_mangle)] pub extern "C" fn osk_effective_mods() -> u32 {
    unsafe { (*core::ptr::addr_of!(STATE)).effective_mods() }
}
#[unsafe(no_mangle)] pub extern "C" fn osk_is_uppercase() -> u32 {
    unsafe { if (*core::ptr::addr_of!(STATE)).is_uppercase_active() { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn osk_consume_latched() {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).consume_latched(); }
}
#[unsafe(no_mangle)] pub extern "C" fn osk_set_dwell_ms(ms: u32) {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).dwell_threshold_ms = ms; }
}
#[unsafe(no_mangle)] pub extern "C" fn osk_dwell_tick(hover_vk: u32, dt_ms: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(STATE)).dwell_tick(hover_vk, dt_ms) }
}
#[unsafe(no_mangle)] pub extern "C" fn osk_vk_to_sendkeys(vk: u32) -> u32 {
    let tok = vk_to_sendkeys(vk);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = tok.len().min(out.len());
        for i in 0..n { out[i] = tok[i]; }
        n as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modifiers_sendkeys_and_dwell() {
        let mut s = OskState::new();
        assert!(!s.is_uppercase_active());
        s.toggle_mod(MOD_SHIFT);
        assert!(s.is_uppercase_active());
        s.toggle_mod(MOD_CAPSLOCK);
        assert!(!s.is_uppercase_active());
        s.consume_latched();
        assert!(s.is_uppercase_active());
        assert_eq!(vk_to_sendkeys(VK_RETURN), b"{enter}");
        assert_eq!(vk_to_sendkeys(VK_DELETE), b"{DEL}");
        s.dwell_threshold_ms = 500;
        assert_eq!(s.dwell_tick(0x41, 300), 0);
        assert_eq!(s.dwell_tick(0x41, 300), 0);
        assert_eq!(s.dwell_tick(0x41, 250), 0x41);
    }
}
