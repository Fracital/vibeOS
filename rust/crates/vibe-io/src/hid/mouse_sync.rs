//! Coordinate normalization, guest kernel-RAM mouse synchronization, and modern Windows
//! (7/8.1/10/11) `win32k` cursor table scanner and reversible bitmap blanking/restore engine.
//!
//! Combines `src/dos/mouseSync.ts`, `src/dos/guestMouseSync.ts`, and `src/dos/guestCursorModern.ts`.

use std::collections::{BTreeMap, BTreeSet};

// ============================================================================
// Part 1: Coordinate Normalization & Host Virtual Cursor (mouseSync.ts)
// ============================================================================

/// Maximum per-packet delta in counts/mickeys that stays strictly below Windows ballistic
/// acceleration and Enhance Pointer Precision thresholds (1 count = 1 guest pixel).
pub const MAX_UNACCEL_MOUSE_STEP: i32 = 2;

/// Fast safe 8-bit signed step for corner-homing to (0, 0) where the screen edge clamps overshoot.
pub const HOMING_FAST_STEP: i32 = 32;

/// Windows Control Panel pointer speed slider (1..20) sensitivity factors (10 = 1.0x linear).
pub const WINDOWS_POINTER_SPEED_FACTORS: [f64; 20] = [
    0.03125, // 1
    0.0625,  // 2
    0.125,   // 3
    0.25,    // 4
    0.375,   // 5
    0.5,     // 6
    0.625,   // 7
    0.75,    // 8
    0.875,   // 9
    1.0,     // 10 (default)
    1.25,    // 11
    1.5,     // 12
    1.75,    // 13
    2.0,     // 14
    2.25,    // 15
    2.5,     // 16
    2.75,    // 17
    3.0,     // 18
    3.25,    // 19
    3.5,     // 20
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DisplayRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PaintedVideoRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CanvasObjectFit {
    Contain,
    Fill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MappedGuestCoords {
    pub x: i32,
    pub y: i32,
    pub inside: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MouseDeltaStep {
    pub dx: i32,
    pub dy: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PointerAccelerationSettings {
    pub pointer_speed: u8,
    pub enhance_pointer_precision: bool,
    pub mouse_speed: u8,
    pub threshold1: u32,
    pub threshold2: u32,
}

impl Default for PointerAccelerationSettings {
    fn default() -> Self {
        Self {
            pointer_speed: 10,
            enhance_pointer_precision: false,
            mouse_speed: 1,
            threshold1: 6,
            threshold2: 10,
        }
    }
}

pub fn get_pointer_speed_multiplier(pointer_speed: u8) -> f64 {
    let clamped = if pointer_speed == 0 {
        10
    } else {
        pointer_speed.clamp(1, 20)
    };
    WINDOWS_POINTER_SPEED_FACTORS[(clamped - 1) as usize]
}

/// Apply Windows-style pointer speed and optional Enhance Pointer Precision ballistic acceleration.
pub fn apply_pointer_acceleration(
    dx: f64,
    dy: f64,
    settings: PointerAccelerationSettings,
    dt_ms: Option<f64>,
) -> (f64, f64) {
    if dx == 0.0 && dy == 0.0 {
        return (0.0, 0.0);
    }
    let base_scale = get_pointer_speed_multiplier(settings.pointer_speed);
    let mut accel = 1.0;
    if settings.enhance_pointer_precision && settings.mouse_speed > 0 {
        let raw_mag = dx.hypot(dy);
        let mag = match dt_ms {
            Some(dt) if dt > 0.0 => raw_mag * (8.0 / dt.clamp(6.0, 32.0)),
            _ => raw_mag,
        };
        let t1 = (settings.threshold1.max(4)) as f64;
        let t2 = (settings.threshold2.max(settings.threshold1.max(4) + 4)) as f64;
        if mag < t1 {
            accel = 0.9 + 0.1 * (mag / t1);
        } else if settings.mouse_speed >= 2 && mag >= t2 {
            let extra = ((mag - t2) / (t2 * 2.0).max(12.0)).min(1.0);
            accel = 1.25 + 0.4 * extra;
        } else {
            let t = ((mag - t1) / (t2 - t1).max(1.0)).min(1.0);
            accel = 1.0 + 0.25 * t;
        }
    }
    let gain = base_scale * accel;
    (dx * gain, dy * gain)
}

/// Compute the painted video sub-rect inside a canvas bounding box (handling letterbox/pillarbox).
pub fn compute_painted_video_rect(
    rect: DisplayRect,
    native_width: u32,
    native_height: u32,
    object_fit: CanvasObjectFit,
) -> PaintedVideoRect {
    let rw = rect.width.max(0.0);
    let rh = rect.height.max(0.0);
    if object_fit == CanvasObjectFit::Fill
        || rw <= 0.0
        || rh <= 0.0
        || native_width == 0
        || native_height == 0
    {
        return PaintedVideoRect {
            left: rect.left,
            top: rect.top,
            width: rw,
            height: rh,
        };
    }

    let src_aspect = native_width as f64 / native_height as f64;
    let dst_aspect = rw / rh;
    let mut width = rw;
    let mut height = rh;
    let mut left = rect.left;
    let mut top = rect.top;

    if dst_aspect > src_aspect {
        width = rh * src_aspect;
        left = rect.left + (rw - width) / 2.0;
    } else if dst_aspect < src_aspect {
        height = rw / src_aspect;
        top = rect.top + (rh - height) / 2.0;
    }

    PaintedVideoRect {
        left,
        top,
        width,
        height,
    }
}

/// Map host pointer coordinates against the painted video sub-rect into exact guest pixel coordinates.
pub fn map_client_to_guest_coords(
    client_x: f64,
    client_y: f64,
    rect: DisplayRect,
    native_width: u32,
    native_height: u32,
    object_fit: CanvasObjectFit,
) -> MappedGuestCoords {
    let w = native_width.max(1);
    let h = native_height.max(1);
    let painted = compute_painted_video_rect(rect, w, h, object_fit);
    if painted.width <= 0.0 || painted.height <= 0.0 {
        return MappedGuestCoords {
            x: 0,
            y: 0,
            inside: false,
        };
    }

    let raw_x = (client_x - painted.left) / painted.width;
    let raw_y = (client_y - painted.top) / painted.height;
    let inside = (0.0..=1.0).contains(&raw_x) && (0.0..=1.0).contains(&raw_y);

    let nx = raw_x.clamp(0.0, 1.0);
    let ny = raw_y.clamp(0.0, 1.0);
    let x = ((nx * w as f64).floor() as i32).clamp(0, w as i32 - 1);
    let y = ((ny * h as f64).floor() as i32).clamp(0, h as i32 - 1);
    MappedGuestCoords { x, y, inside }
}

/// Preserves fractional sub-pixel remainders across scaled pointer deltas.
#[derive(Debug, Clone, Default)]
pub struct SubpixelDeltaAccumulator {
    pub rem_x: f64,
    pub rem_y: f64,
}

impl SubpixelDeltaAccumulator {
    pub fn add(&mut self, dx: f64, dy: f64) -> MouseDeltaStep {
        self.rem_x += dx;
        self.rem_y += dy;
        let ix = self.rem_x.trunc() as i32;
        let iy = self.rem_y.trunc() as i32;
        self.rem_x -= ix as f64;
        self.rem_y -= iy as f64;
        MouseDeltaStep { dx: ix, dy: iy }
    }

    pub fn reset(&mut self) {
        self.rem_x = 0.0;
        self.rem_y = 0.0;
    }
}

/// Split an arbitrary integer delta into sequential micro-steps bounded to `[-max_step, +max_step]`.
pub fn split_mouse_delta(dx: i32, dy: i32, max_step: i32) -> Vec<MouseDeltaStep> {
    let limit = max_step.max(1);
    let mut rem_x = dx;
    let mut rem_y = dy;
    let mut steps = Vec::new();
    while rem_x != 0 || rem_y != 0 {
        let sx = rem_x.clamp(-limit, limit);
        let sy = rem_y.clamp(-limit, limit);
        steps.push(MouseDeltaStep { dx: sx, dy: sy });
        rem_x -= sx;
        rem_y -= sy;
    }
    steps
}

/// Build a corner-homing delta sequence that pins a relative guest cursor to (0, 0) and walks to `(target_x, target_y)`.
pub fn build_corner_homing_steps(
    target_x: f64,
    target_y: f64,
    screen_width: u32,
    screen_height: u32,
    max_unaccel_step: i32,
    homing_fast_step: i32,
) -> (Vec<MouseDeltaStep>, Vec<MouseDeltaStep>) {
    let w = screen_width.max(1) as i32;
    let h = screen_height.max(1) as i32;
    let tx = (target_x.round() as i32).clamp(0, w - 1);
    let ty = (target_y.round() as i32).clamp(0, h - 1);
    let home = split_mouse_delta(-(w + 32), -(h + 32), homing_fast_step);
    let target = split_mouse_delta(tx, ty, max_unaccel_step);
    (home, target)
}

/// Host-side virtual cursor controller used during Pointer Lock in desktop mode.
#[derive(Debug, Clone)]
pub struct HostVirtualCursor {
    x: f64,
    y: f64,
    width: u32,
    height: u32,
    settings: PointerAccelerationSettings,
    last_timestamp_ms: Option<f64>,
}

impl HostVirtualCursor {
    pub fn new(width: u32, height: u32, settings: PointerAccelerationSettings) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        Self {
            x: (w / 2) as f64,
            y: (h / 2) as f64,
            width: w,
            height: h,
            settings,
            last_timestamp_ms: None,
        }
    }

    pub fn set_bounds(&mut self, width: u32, height: u32) {
        self.width = width.max(1);
        self.height = height.max(1);
        self.x = self.x.clamp(0.0, (self.width - 1) as f64);
        self.y = self.y.clamp(0.0, (self.height - 1) as f64);
    }

    pub fn set_settings(&mut self, settings: PointerAccelerationSettings) {
        self.settings = PointerAccelerationSettings {
            pointer_speed: settings.pointer_speed.clamp(1, 20),
            enhance_pointer_precision: settings.enhance_pointer_precision,
            mouse_speed: settings.mouse_speed.min(2),
            threshold1: settings.threshold1.max(1),
            threshold2: settings.threshold2.max(2),
        };
    }

    pub fn settings(&self) -> PointerAccelerationSettings {
        self.settings
    }

    pub fn set_position(&mut self, x: f64, y: f64) {
        self.x = x.clamp(0.0, (self.width - 1) as f64);
        self.y = y.clamp(0.0, (self.height - 1) as f64);
        self.last_timestamp_ms = None;
    }

    pub fn position(&self) -> (i32, i32) {
        (
            (self.x.round() as i32).clamp(0, self.width as i32 - 1),
            (self.y.round() as i32).clamp(0, self.height as i32 - 1),
        )
    }

    pub fn apply_delta(
        &mut self,
        raw_dx: f64,
        raw_dy: f64,
        timestamp_ms: Option<f64>,
    ) -> (i32, i32, i32, i32) {
        let mut dt_ms = None;
        if let Some(ts) = timestamp_ms {
            if ts.is_finite() {
                if let Some(prev) = self.last_timestamp_ms {
                    if ts > prev {
                        dt_ms = Some(ts - prev);
                    }
                }
                self.last_timestamp_ms = Some(ts);
            }
        }
        let prev_x = self.x.round() as i32;
        let prev_y = self.y.round() as i32;
        let (sdx, sdy) = apply_pointer_acceleration(raw_dx, raw_dy, self.settings, dt_ms);
        self.x = (self.x + sdx).clamp(0.0, (self.width - 1) as f64);
        self.y = (self.y + sdy).clamp(0.0, (self.height - 1) as f64);
        let (nx, ny) = self.position();
        (nx, ny, nx - prev_x, ny - prev_y)
    }

    pub fn map_to_display_coords(
        &self,
        rect: DisplayRect,
        object_fit: CanvasObjectFit,
    ) -> (f64, f64) {
        let painted = compute_painted_video_rect(rect, self.width, self.height, object_fit);
        let nx = if self.width > 1 {
            self.x / (self.width - 1) as f64
        } else {
            0.0
        };
        let ny = if self.height > 1 {
            self.y / (self.height - 1) as f64
        } else {
            0.0
        };
        (
            painted.left + nx * painted.width,
            painted.top + ny * painted.height,
        )
    }
}

// ============================================================================
// Part 2: Guest Kernel-RAM Mouse Synchronization (guestMouseSync.ts)
// ============================================================================

pub const SANDBOXP_MOUSE_OFFSET: usize = 0x0232_0008;
pub const SANDBOXP_MOUSE_BUFFER_SIZE: usize = 9;

const KNOWN_WIN16_USER_OFFSETS: [usize; 9] = [
    0x0002_6995, // Windows 1.01
    0x0002_cb8d, // Windows 2.03
    0x0003_403d, // Windows 3.0 (real mode USER.EXE ptCursor, snapshot 944x532)
    0x0003_437d, // Windows 3.0
    0x0004_5737, // Windows 3.1
    0x0044_f596, // Windows 98 SE
    0x011d_40d4, // Windows 95
    0x011d_90d4, // Windows 95 (regenerated snapshot)
    0x01e1_a596, // Windows ME
];

const KNOWN_WINNT31_GPSI_OFFSETS: [usize; 1] = [0x016d_6a20];
const KNOWN_WINNT4_USER_OFFSETS: [usize; 2] = [0x0193_b660, 0x02a6_42f0];
const KNOWN_WINNT_WIN32K_OFFSETS: [usize; 1] = [0x039c_39e8];
const KNOWN_WINXP_WIN32K_OFFSETS: [usize; 2] = [0x0387_ba38, 0x0383_ca38];

const WIN16_USER_PREFIX: [u8; 10] = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const WIN32K_BITMASK_LO: i32 = 0xe0c0_8000u32 as i32;
const WIN32K_BITMASK_HI: i32 = 0xfefc_f8f0u32 as i32;

const WINNT4_USER_SIGNATURE: [(isize, i32); 6] = [
    (-44, 0x52),
    (-40, 1000),
    (-36, 1000),
    (-32, 500),
    (-12, 2),
    (-8, 300_000),
];
const WINNT4_USER_MIN_HITS: usize = 5;
const WINNT31_SYSMET_OFFSET: isize = -260;
const WINNT31_COLORS_OFFSET: isize = -84;

const LARGE_RAM_BYTES: usize = 512 * 1024 * 1024;
const DEFAULT_SCAN_INTERVAL_MS: f64 = 500.0;
const MAX_SCAN_INTERVAL_MS: f64 = 4000.0;
const MAX_SCAN_INTERVAL_LARGE_MS: f64 = 16000.0;
const LARGE_SCAN_ATTEMPTS: u32 = 3;
const NUDGE_IN_FLIGHT_MS: f64 = 250.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuestKernelMouseKind {
    SandboXp,
    Win16User,
    WinNt31Gpsi,
    WinNt4User,
    WinNtWin32k,
    WinXpWin32k,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GuestKernelMouseTarget {
    pub kind: GuestKernelMouseKind,
    pub addr: usize,
    pub screen_width: i32,
    pub screen_height: i32,
}

/// Host machine interface for [`GuestKernelMouseSync::apply`].
pub trait GuestMouseMachine {
    fn ram_mut(&mut self) -> &mut [u8];
    fn screen_size(&self) -> (u32, u32);
    fn move_mouse_delta(&mut self, dx: i32, dy: i32, buttons: u8);
    fn wake_cpu(&mut self);
    fn vmmouse_is_absolute_active(&self) -> bool {
        false
    }
    fn vmmouse_push_relative(&mut self, _dx: i32, _dy: i32, _buttons: u8) {}
}

#[inline]
fn read_i16_le(ram: &[u8], off: usize) -> i16 {
    i16::from_le_bytes([ram[off], ram[off + 1]])
}

#[inline]
fn write_i16_le(ram: &mut [u8], off: usize, val: i16) {
    ram[off..off + 2].copy_from_slice(&val.to_le_bytes());
}

#[inline]
fn read_i32_le(ram: &[u8], off: usize) -> i32 {
    i32::from_le_bytes([ram[off], ram[off + 1], ram[off + 2], ram[off + 3]])
}

#[inline]
fn write_i32_le(ram: &mut [u8], off: usize, val: i32) {
    ram[off..off + 4].copy_from_slice(&val.to_le_bytes());
}

#[inline]
fn read_u32_le(ram: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([ram[off], ram[off + 1], ram[off + 2], ram[off + 3]])
}

#[inline]
fn write_u32_le(ram: &mut [u8], off: usize, val: u32) {
    ram[off..off + 4].copy_from_slice(&val.to_le_bytes());
}

pub fn has_sandboxp_mouse_buffer(ram: &[u8], offset: usize) -> bool {
    if ram.len() < offset.saturating_add(SANDBOXP_MOUSE_BUFFER_SIZE) {
        return false;
    }
    let mut i = 0usize;
    let mut x_digits = 0usize;
    while i < SANDBOXP_MOUSE_BUFFER_SIZE && ram[offset + i].is_ascii_digit() {
        x_digits += 1;
        i += 1;
    }
    if !(1..=4).contains(&x_digits) || i >= SANDBOXP_MOUSE_BUFFER_SIZE {
        return false;
    }
    if ram[offset + i] != b'x' {
        return false;
    }
    i += 1;
    let mut y_digits = 0usize;
    while i < SANDBOXP_MOUSE_BUFFER_SIZE && ram[offset + i].is_ascii_digit() {
        y_digits += 1;
        i += 1;
    }
    if !(1..=4).contains(&y_digits) {
        return false;
    }
    while i < SANDBOXP_MOUSE_BUFFER_SIZE {
        if ram[offset + i] != 0 {
            return false;
        }
        i += 1;
    }
    true
}

pub fn write_sandboxp_mouse_coords(ram: &mut [u8], gx: i32, gy: i32) -> bool {
    if ram.len() < SANDBOXP_MOUSE_OFFSET + SANDBOXP_MOUSE_BUFFER_SIZE {
        return false;
    }
    let x = gx.clamp(0, 9999);
    let y = gy.clamp(0, 9999);
    let s = format!("{x}x{y}");
    let bytes = s.as_bytes();
    for i in 0..SANDBOXP_MOUSE_BUFFER_SIZE {
        ram[SANDBOXP_MOUSE_OFFSET + i] = bytes.get(i).copied().unwrap_or(0) & 0x7F;
    }
    true
}

pub fn read_sandboxp_mouse_coords(ram: &[u8], offset: usize) -> Option<(i32, i32)> {
    if !has_sandboxp_mouse_buffer(ram, offset) {
        return None;
    }
    let slice = &ram[offset..offset + SANDBOXP_MOUSE_BUFFER_SIZE];
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let s = std::str::from_utf8(&slice[..end]).ok()?;
    let (xs, ys) = s.split_once('x')?;
    Some((xs.parse().ok()?, ys.parse().ok()?))
}

fn matches_win16_user_prefix(ram: &[u8], addr: usize) -> bool {
    if addr < 10 || addr.saturating_add(16) > ram.len() {
        return false;
    }
    ram[addr - 10..addr] == WIN16_USER_PREFIX
}

fn validate_win16_user_at(
    ram: &[u8],
    addr: usize,
    w: i32,
    h: i32,
    strict_clip: bool,
    slack: i32,
) -> bool {
    if !matches_win16_user_prefix(ram, addr) {
        return false;
    }
    let x = read_i16_le(ram, addr) as i32;
    let y = read_i16_le(ram, addr + 2) as i32;
    let px = read_i16_le(ram, addr + 4) as i32;
    let py = read_i16_le(ram, addr + 6) as i32;
    if x < -slack || x > w + slack || y < -slack || y > h + slack {
        return false;
    }
    if px < 0 || px > w || py < 0 || py > h {
        return false;
    }
    let clip_l = read_i16_le(ram, addr + 8) as i32;
    let clip_t = read_i16_le(ram, addr + 10) as i32;
    let clip_r = read_i16_le(ram, addr + 12) as i32;
    let clip_b = read_i16_le(ram, addr + 14) as i32;
    if strict_clip {
        clip_l == 0 && clip_t == 0 && clip_r == w && clip_b == h
    } else {
        clip_l >= 0 && clip_t >= 0 && clip_r <= w && clip_b <= h && clip_r > clip_l && clip_b > clip_t
    }
}

fn validate_winnt_win32k_at(ram: &[u8], addr: usize, w: i32, h: i32, slack: i32) -> bool {
    if addr < 16 || (addr & 3) != 0 || addr.saturating_add(32) > ram.len() {
        return false;
    }
    if read_i32_le(ram, addr + 24) != WIN32K_BITMASK_LO
        || read_i32_le(ram, addr + 28) != WIN32K_BITMASK_HI
    {
        return false;
    }
    if read_i32_le(ram, addr - 16) != w || read_i32_le(ram, addr - 12) != h {
        return false;
    }
    if read_i32_le(ram, addr - 8) != 0 || read_i32_le(ram, addr - 4) != 0 {
        return false;
    }
    let x = read_i32_le(ram, addr);
    let y = read_i32_le(ram, addr + 4);
    x >= -slack && x <= w + slack && y >= -slack && y <= h + slack
}

fn validate_winxp_win32k_at(ram: &[u8], addr: usize, w: i32, h: i32, slack: i32) -> bool {
    if addr < 16 || (addr & 3) != 0 || addr.saturating_add(56) > ram.len() {
        return false;
    }
    if read_i32_le(ram, addr + 48) != w || read_i32_le(ram, addr + 52) != h {
        return false;
    }
    if read_i32_le(ram, addr + 40) != 0 || read_i32_le(ram, addr + 44) != 0 {
        return false;
    }
    let x = read_i32_le(ram, addr);
    let y = read_i32_le(ram, addr + 4);
    if x < -slack || x >= w + slack || y < -slack || y >= h + slack {
        return false;
    }
    if read_i32_le(ram, addr + 8) == 0 {
        return false;
    }
    for off in [-16isize, -12, -8, -4] {
        if read_i32_le(ram, (addr as isize + off) as usize) != 0 {
            return false;
        }
    }
    read_i32_le(ram, addr + 32) == 0 && read_i32_le(ram, addr + 36) == 0
}

fn validate_winnt4_user_at(ram: &[u8], addr: usize, w: i32, h: i32, slack: i32) -> bool {
    if addr < 64 || (addr & 3) != 0 || addr.saturating_add(12) > ram.len() {
        return false;
    }
    let mut hits = 0usize;
    for &(off, value) in &WINNT4_USER_SIGNATURE {
        if read_i32_le(ram, (addr as isize + off) as usize) == value {
            hits += 1;
        }
    }
    if hits < WINNT4_USER_MIN_HITS || read_i32_le(ram, addr + 8) != 0 {
        return false;
    }
    let x = read_i32_le(ram, addr);
    let y = read_i32_le(ram, addr + 4);
    x >= -slack && x < w + slack && y >= -slack && y < h + slack
}

fn validate_winnt31_gpsi_at(ram: &[u8], addr: usize, w: i32, h: i32, slack: i32) -> bool {
    if addr < (-WINNT31_SYSMET_OFFSET) as usize || (addr & 3) != 0 || addr + 8 > ram.len() {
        return false;
    }
    let sys = (addr as isize + WINNT31_SYSMET_OFFSET) as usize;
    if read_i32_le(ram, sys) != w || read_i32_le(ram, sys + 4) != h {
        return false;
    }
    let cxv = read_i32_le(ram, sys + 8);
    let cyh = read_i32_le(ram, sys + 12);
    if !(4..=64).contains(&cxv) || !(4..=64).contains(&cyh) {
        return false;
    }
    if read_i32_le(ram, sys + 19 * 4) != 1 {
        return false;
    }
    let buttons = read_i32_le(ram, sys + 43 * 4);
    if !(1..=3).contains(&buttons) {
        return false;
    }
    let mut bright = 0usize;
    let mut off = WINNT31_COLORS_OFFSET;
    while off < 0 {
        let p = (addr as isize + off) as usize;
        if ram[p + 3] != 0 {
            return false;
        }
        if read_i32_le(ram, p) > 0xFFFF {
            bright += 1;
        }
        off += 4;
    }
    if bright < 6 {
        return false;
    }
    let x = read_i32_le(ram, addr);
    let y = read_i32_le(ram, addr + 4);
    x >= -slack && x < w + slack && y >= -slack && y < h + slack
}

fn validate_nt_family_at(
    ram: &[u8],
    kind: GuestKernelMouseKind,
    addr: usize,
    w: i32,
    h: i32,
    slack: i32,
) -> bool {
    match kind {
        GuestKernelMouseKind::WinNt31Gpsi => validate_winnt31_gpsi_at(ram, addr, w, h, slack),
        GuestKernelMouseKind::WinNt4User => validate_winnt4_user_at(ram, addr, w, h, slack),
        GuestKernelMouseKind::WinNtWin32k => validate_winnt_win32k_at(ram, addr, w, h, slack),
        GuestKernelMouseKind::WinXpWin32k => validate_winxp_win32k_at(ram, addr, w, h, slack),
        _ => false,
    }
}

fn scan_win16_user(ram: &[u8], w: i32, h: i32) -> Option<usize> {
    if ram.len() < 26 {
        return None;
    }
    let w_lo = (w & 0xFF) as u8;
    let w_hi = ((w >> 8) & 0xFF) as u8;
    let h_lo = (h & 0xFF) as u8;
    let h_hi = ((h >> 8) & 0xFF) as u8;
    let end = (ram.len() - 4).min(64 * 1024 * 1024);
    for clip_r in 22..=end {
        if ram[clip_r] == w_lo
            && ram[clip_r + 1] == w_hi
            && ram[clip_r + 2] == h_lo
            && ram[clip_r + 3] == h_hi
            && ram[clip_r - 4..clip_r] == [0, 0, 0, 0]
        {
            let addr = clip_r - 12;
            if validate_win16_user_at(ram, addr, w, h, true, 0) {
                return Some(addr);
            }
        }
    }
    None
}

fn scan_nt_family(ram: &[u8], w: i32, h: i32) -> Option<(GuestKernelMouseKind, usize)> {
    if ram.len() < 512 {
        return None;
    }
    let words = ram.len() / 4;
    if words <= 96 {
        return None;
    }
    let limit = words - 16;
    for idx in 80..limit {
        let v = read_i32_le(ram, idx * 4);
        if v == WIN32K_BITMASK_LO {
            if read_i32_le(ram, (idx + 1) * 4) == WIN32K_BITMASK_HI {
                let addr = (idx - 6) * 4;
                if validate_winnt_win32k_at(ram, addr, w, h, 0) {
                    return Some((GuestKernelMouseKind::WinNtWin32k, addr));
                }
            }
        } else if v == 300_000 {
            let addr = (idx + 2) * 4;
            if validate_winnt4_user_at(ram, addr, w, h, 0) {
                return Some((GuestKernelMouseKind::WinNt4User, addr));
            }
        } else if v == 1000 {
            if read_i32_le(ram, (idx + 1) * 4) == 1000 {
                let addr = (idx + 10) * 4;
                if validate_winnt4_user_at(ram, addr, w, h, 0) {
                    return Some((GuestKernelMouseKind::WinNt4User, addr));
                }
            }
        } else if v == w && read_i32_le(ram, (idx + 1) * 4) == h {
            let xp_addr = (idx - 12) * 4;
            if read_i32_le(ram, (idx - 1) * 4) == 0
                && read_i32_le(ram, (idx - 2) * 4) == 0
                && validate_winxp_win32k_at(ram, xp_addr, w, h, 0)
            {
                return Some((GuestKernelMouseKind::WinXpWin32k, xp_addr));
            }
            let nt31_addr = (idx * 4) + (-WINNT31_SYSMET_OFFSET) as usize;
            if validate_winnt31_gpsi_at(ram, nt31_addr, w, h, 0) {
                return Some((GuestKernelMouseKind::WinNt31Gpsi, nt31_addr));
            }
        }
    }
    None
}

pub fn detect_guest_kernel_mouse(
    ram: &[u8],
    screen_width: u32,
    screen_height: u32,
    allow_large_scan: bool,
) -> Option<GuestKernelMouseTarget> {
    let w = screen_width as i32;
    let h = screen_height as i32;

    if has_sandboxp_mouse_buffer(ram, SANDBOXP_MOUSE_OFFSET) {
        return Some(GuestKernelMouseTarget {
            kind: GuestKernelMouseKind::SandboXp,
            addr: SANDBOXP_MOUSE_OFFSET,
            screen_width: w,
            screen_height: h,
        });
    }
    if !(160..=4096).contains(&w) || !(100..=4096).contains(&h) {
        return None;
    }

    let make = |kind, addr| GuestKernelMouseTarget {
        kind,
        addr,
        screen_width: w,
        screen_height: h,
    };

    for &off in &KNOWN_WIN16_USER_OFFSETS {
        if validate_win16_user_at(ram, off, w, h, true, 0) {
            return Some(make(GuestKernelMouseKind::Win16User, off));
        }
    }
    let known_nt: [(GuestKernelMouseKind, &[usize]); 4] = [
        (GuestKernelMouseKind::WinNt31Gpsi, &KNOWN_WINNT31_GPSI_OFFSETS),
        (GuestKernelMouseKind::WinNt4User, &KNOWN_WINNT4_USER_OFFSETS),
        (GuestKernelMouseKind::WinNtWin32k, &KNOWN_WINNT_WIN32K_OFFSETS),
        (GuestKernelMouseKind::WinXpWin32k, &KNOWN_WINXP_WIN32K_OFFSETS),
    ];
    for (kind, offsets) in known_nt {
        for &off in offsets {
            if validate_nt_family_at(ram, kind, off, w, h, 0) {
                return Some(make(kind, off));
            }
        }
    }

    if ram.len() > LARGE_RAM_BYTES && !allow_large_scan {
        return None;
    }
    if let Some(addr) = scan_win16_user(ram, w, h) {
        return Some(make(GuestKernelMouseKind::Win16User, addr));
    }
    scan_nt_family(ram, w, h).map(|(kind, addr)| make(kind, addr))
}

/// win32k `CalculateMouseSensitivity`: slider position 1..20 to an 8.8 fixed-point gain.
pub fn xp_mouse_sensitivity_factor(sensitivity: i32) -> i32 {
    if sensitivity <= 2 {
        (sensitivity * 256) / 32
    } else if sensitivity <= 10 {
        ((sensitivity - 2) * 256) / 8
    } else {
        ((sensitivity - 6) * 256) / 4
    }
}

pub fn is_xp_ballistics_block(ram: &[u8], off: usize) -> bool {
    if (off & 3) != 0 || off.saturating_add(20) > ram.len() {
        return false;
    }
    let speed = read_i32_le(ram, off);
    let t1 = read_i32_le(ram, off + 4);
    let t2 = read_i32_le(ram, off + 8);
    let factor = read_i32_le(ram, off + 12);
    let sens = read_i32_le(ram, off + 16);
    if !(0..=2).contains(&speed) {
        return false;
    }
    if !(2..=20).contains(&t1) || t2 <= t1 || t2 > 40 {
        return false;
    }
    if !(3..=20).contains(&sens) || factor != xp_mouse_sensitivity_factor(sens) {
        return false;
    }
    speed != 0 || (factor == 256 && sens == 10)
}

pub fn find_xp_ballistics_blocks(ram: &[u8]) -> Vec<usize> {
    let mut out = Vec::new();
    let words = ram.len() / 4;
    if words < 5 {
        return out;
    }
    for idx in 3..words - 1 {
        let factor = read_i32_le(ram, idx * 4);
        if !(32..=896).contains(&factor) || (factor & 7) != 0 {
            continue;
        }
        let sens = read_i32_le(ram, (idx + 1) * 4);
        if !(3..=20).contains(&sens) || factor != xp_mouse_sensitivity_factor(sens) {
            continue;
        }
        let off = (idx - 3) * 4;
        if is_xp_ballistics_block(ram, off) {
            out.push(off);
            if out.len() >= 8 {
                break;
            }
        }
    }
    out
}

/// Turn XP pointer acceleration into a 1:1 count-to-pixel mapping in RAM only.
pub fn linearize_xp_ballistics(ram: &mut [u8], blocks: &[usize]) -> bool {
    let mut ok = !blocks.is_empty();
    for &off in blocks {
        if !is_xp_ballistics_block(ram, off) {
            ok = false;
            continue;
        }
        write_i32_le(ram, off, 0);
        write_i32_le(ram, off + 12, 256);
        write_i32_le(ram, off + 16, 10);
    }
    ok
}

/// Stateful guest kernel-RAM cursor synchronizer (Win16, Win9x, NT 3.1/3.51/4.0, 2K, XP, SandboXP).
#[derive(Debug, Clone)]
pub struct GuestKernelMouseSync {
    target: Option<GuestKernelMouseTarget>,
    last_scan_ms: f64,
    last_scan_width: i32,
    last_scan_height: i32,
    failed_scans: u32,
    last_x: Option<i32>,
    last_y: Option<i32>,
    last_buttons: u8,
    pending_nudge_x: i32,
    pending_nudge_ms: f64,
    pending_pre_x: i32,
    pending_pre_y: i32,
    xp_ballistics: Option<Vec<usize>>,
    xp_linear: bool,
    host_dom_cursor_active: bool,
    scan_interval_ms: f64,
}

impl Default for GuestKernelMouseSync {
    fn default() -> Self {
        Self::new(DEFAULT_SCAN_INTERVAL_MS, true)
    }
}

impl GuestKernelMouseSync {
    pub fn new(scan_interval_ms: f64, host_dom_cursor_active: bool) -> Self {
        Self {
            target: None,
            last_scan_ms: f64::NEG_INFINITY,
            last_scan_width: 0,
            last_scan_height: 0,
            failed_scans: 0,
            last_x: None,
            last_y: None,
            last_buttons: 0,
            pending_nudge_x: 0,
            pending_nudge_ms: f64::NEG_INFINITY,
            pending_pre_x: 0,
            pending_pre_y: 0,
            xp_ballistics: None,
            xp_linear: false,
            host_dom_cursor_active,
            scan_interval_ms: scan_interval_ms.max(0.0),
        }
    }

    pub fn set_host_dom_cursor_active(&mut self, active: bool) {
        self.host_dom_cursor_active = active;
    }

    pub fn is_host_dom_cursor_active(&self) -> bool {
        self.host_dom_cursor_active
    }

    pub fn sync_buttons(&mut self, buttons: u8) {
        self.last_buttons = buttons & 0x07;
    }

    pub fn reset(&mut self) {
        self.target = None;
        self.last_scan_ms = f64::NEG_INFINITY;
        self.last_scan_width = 0;
        self.last_scan_height = 0;
        self.failed_scans = 0;
        self.last_x = None;
        self.last_y = None;
        self.last_buttons = 0;
        self.pending_nudge_x = 0;
        self.pending_nudge_ms = f64::NEG_INFINITY;
        self.pending_pre_x = 0;
        self.pending_pre_y = 0;
        self.xp_ballistics = None;
        self.xp_linear = false;
    }

    pub fn target(&self) -> Option<GuestKernelMouseTarget> {
        self.target
    }

    pub fn is_active(&self) -> bool {
        self.target.is_some()
    }

    pub fn is_xp_ballistics_linear(&self) -> bool {
        self.xp_linear
    }

    fn validate_target(ram: &[u8], target: GuestKernelMouseTarget, w: i32, h: i32) -> bool {
        match target.kind {
            GuestKernelMouseKind::SandboXp => has_sandboxp_mouse_buffer(ram, target.addr),
            GuestKernelMouseKind::Win16User => {
                validate_win16_user_at(ram, target.addr, w, h, false, 1)
            }
            kind => validate_nt_family_at(ram, kind, target.addr, w, h, 1),
        }
    }

    pub fn detect(
        &mut self,
        ram: &[u8],
        screen_width: u32,
        screen_height: u32,
        now_ms: f64,
        force_scan: bool,
        allow_large_scan: bool,
    ) -> Option<GuestKernelMouseTarget> {
        let w = screen_width as i32;
        let h = screen_height as i32;

        if let Some(mut t) = self.target {
            if Self::validate_target(ram, t, w, h) {
                t.screen_width = w;
                t.screen_height = h;
                self.target = Some(t);
                return self.target;
            }
            self.target = None;
            self.pending_nudge_x = 0;
            self.pending_nudge_ms = f64::NEG_INFINITY;
            self.xp_ballistics = None;
            self.xp_linear = false;
        }

        if has_sandboxp_mouse_buffer(ram, SANDBOXP_MOUSE_OFFSET) {
            self.target = Some(GuestKernelMouseTarget {
                kind: GuestKernelMouseKind::SandboXp,
                addr: SANDBOXP_MOUSE_OFFSET,
                screen_width: w,
                screen_height: h,
            });
            return self.target;
        }

        let large = ram.len() > LARGE_RAM_BYTES;
        let size_changed = w != self.last_scan_width || h != self.last_scan_height;
        let cap = if large {
            MAX_SCAN_INTERVAL_LARGE_MS
        } else {
            MAX_SCAN_INTERVAL_MS
        };
        let mult = (1u32 << self.failed_scans.min(8)) as f64;
        let interval = (self.scan_interval_ms * mult).min(cap);
        if !force_scan && !size_changed && (now_ms - self.last_scan_ms) < interval {
            return None;
        }
        if large && !force_scan && !size_changed && self.failed_scans >= LARGE_SCAN_ATTEMPTS {
            return None;
        }
        if large && !allow_large_scan && !force_scan {
            self.target = detect_guest_kernel_mouse(ram, screen_width, screen_height, false);
            return self.target;
        }

        self.last_scan_ms = now_ms;
        self.last_scan_width = w;
        self.last_scan_height = h;
        self.target = detect_guest_kernel_mouse(ram, screen_width, screen_height, true);
        self.failed_scans = if self.target.is_some() {
            0
        } else {
            self.failed_scans.saturating_add(1)
        };
        self.target
    }

    pub fn read_cursor(&self, ram: &[u8]) -> Option<(i32, i32)> {
        let t = self.target?;
        match t.kind {
            GuestKernelMouseKind::SandboXp => read_sandboxp_mouse_coords(ram, t.addr),
            GuestKernelMouseKind::Win16User => {
                if t.addr + 4 > ram.len() {
                    return None;
                }
                Some((
                    read_i16_le(ram, t.addr) as i32,
                    read_i16_le(ram, t.addr + 2) as i32,
                ))
            }
            _ => {
                if t.addr + 8 > ram.len() {
                    return None;
                }
                Some((read_i32_le(ram, t.addr), read_i32_le(ram, t.addr + 4)))
            }
        }
    }

    fn write_kernel_xy(ram: &mut [u8], target: GuestKernelMouseTarget, x: i32, y: i32) {
        match target.kind {
            GuestKernelMouseKind::SandboXp => {}
            GuestKernelMouseKind::Win16User => {
                write_i16_le(ram, target.addr, x as i16);
                write_i16_le(ram, target.addr + 2, y as i16);
            }
            _ => {
                write_i32_le(ram, target.addr, x);
                write_i32_le(ram, target.addr + 4, y);
            }
        }
    }

    fn ensure_xp_linear(&mut self, ram: &mut [u8]) -> bool {
        if self.xp_ballistics.is_none() {
            self.xp_ballistics = Some(find_xp_ballistics_blocks(ram));
        }
        let blocks = self.xp_ballistics.as_ref().unwrap().clone();
        let mut linear = !blocks.is_empty();
        for &off in &blocks {
            if read_i32_le(ram, off) != 0 || read_i32_le(ram, off + 12) != 256 {
                linear = false;
                break;
            }
        }
        if !linear && !blocks.is_empty() {
            linear = linearize_xp_ballistics(ram, &blocks);
        }
        self.xp_linear = linear;
        linear
    }

    fn send_nudge<M: GuestMouseMachine>(machine: &mut M, dx: i32, buttons: u8) {
        if machine.vmmouse_is_absolute_active() {
            machine.vmmouse_push_relative(dx, 0, buttons);
            machine.wake_cpu();
        } else {
            machine.move_mouse_delta(dx, 0, buttons);
        }
    }

    pub fn apply<M: GuestMouseMachine>(
        &mut self,
        machine: &mut M,
        x: f64,
        y: f64,
        buttons: u8,
        now_ms: f64,
    ) -> bool {
        let (sw, sh) = machine.screen_size();
        let w = sw.max(1);
        let h = sh.max(1);

        let target = {
            let ram = machine.ram_mut();
            self.detect(ram, w, h, now_ms, false, true)
        };
        let Some(target) = target else {
            return false;
        };

        let tx = (x.round() as i32).clamp(0, w as i32 - 1);
        let ty = (y.round() as i32).clamp(0, h as i32 - 1);
        let mask = buttons & 0x07;

        if target.kind == GuestKernelMouseKind::SandboXp {
            write_sandboxp_mouse_coords(machine.ram_mut(), tx, ty);
            if mask != self.last_buttons {
                machine.move_mouse_delta(0, 0, mask);
                self.last_buttons = mask;
            }
            self.last_x = Some(tx);
            self.last_y = Some(ty);
            return true;
        }

        let xp_exact_write = target.kind == GuestKernelMouseKind::WinXpWin32k
            && !self.ensure_xp_linear(machine.ram_mut());

        let moved = self.last_x != Some(tx) || self.last_y != Some(ty);
        let btn_changed = mask != self.last_buttons;
        if !moved && !btn_changed {
            return true;
        }

        let cur = self.read_cursor(machine.ram_mut());
        let in_flight = self.pending_nudge_x != 0
            && !xp_exact_write
            && cur == Some((self.pending_pre_x, self.pending_pre_y))
            && (now_ms - self.pending_nudge_ms) < NUDGE_IN_FLIGHT_MS;

        if !moved && btn_changed {
            if in_flight {
                Self::send_nudge(machine, 0, mask);
                self.last_buttons = mask;
                return true;
            }
            Self::write_kernel_xy(machine.ram_mut(), target, tx, ty);
            Self::send_nudge(machine, 0, mask);
            self.last_buttons = mask;
            self.pending_nudge_x = 0;
            self.pending_nudge_ms = f64::NEG_INFINITY;
            return true;
        }

        let nudge_x = if in_flight {
            self.pending_nudge_x
        } else if tx > 0 {
            1
        } else {
            -1
        };
        let pre_x = if xp_exact_write { tx } else { tx - nudge_x };

        Self::write_kernel_xy(machine.ram_mut(), target, pre_x, ty);
        self.pending_pre_x = pre_x;
        self.pending_pre_y = ty;

        if in_flight {
            if btn_changed {
                Self::send_nudge(machine, 0, mask);
            }
            machine.wake_cpu();
        } else {
            self.pending_nudge_x = nudge_x;
            self.pending_nudge_ms = now_ms;
            Self::send_nudge(machine, nudge_x, mask);
        }

        self.last_x = Some(tx);
        self.last_y = Some(ty);
        self.last_buttons = mask;
        true
    }
}

// ============================================================================
// Part 3: Modern Windows 7/8.1/10/11 win32k Cursor Scanner & Blanking Engine
// (guestCursorModern.ts)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModernCursorEra {
    Win7,
    Win81,
    Win10,
    Win11,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModernCursorShape {
    pub resource_id: u32,
    pub name: Option<&'static str>,
    pub hidden: bool,
    pub animated: bool,
}

/// Map a Windows `OCR_` system cursor resource ID to its asset name.
pub fn modern_ocr_name(id: u32) -> Option<&'static str> {
    match id {
        32512 => Some("arrow"),
        32513 => Some("ibeam"),
        32514 => Some("wait"),
        32515 => Some("cross"),
        32516 => Some("uparrow"),
        32631 => Some("nwpen"),
        32640 => Some("size"),
        32641 => Some("icon"),
        32642 => Some("sizenwse"),
        32643 => Some("sizenesw"),
        32644 => Some("sizewe"),
        32645 => Some("sizens"),
        32646 => Some("sizeall"),
        32648 => Some("no"),
        32649 => Some("hand"),
        32650 => Some("appstarting"),
        32651 => Some("help"),
        32663 => Some("autorun"),
        32671 => Some("pin"),
        32672 => Some("person"),
        _ => None,
    }
}

/// Infer the modern Windows cursor era from a disk image or extent catalog URL.
pub fn modern_cursor_set_from_disk_url(url: &str) -> Option<ModernCursorEra> {
    let u = url.to_ascii_lowercase();
    if u.contains("win81") || u.contains("tiny81") {
        return Some(ModernCursorEra::Win81);
    }
    if u.contains("win11") || u.contains("tiny11") {
        return Some(ModernCursorEra::Win11);
    }
    if u.contains("tiny10") {
        return Some(ModernCursorEra::Win10);
    }
    if let Some(pos) = u.find("win10") {
        let after = u.as_bytes().get(pos + 5).copied();
        if !after.map(|b| b.is_ascii_digit()).unwrap_or(false) {
            return Some(ModernCursorEra::Win10);
        }
    }
    if u.contains("win7") || u.contains("tiny7") {
        return Some(ModernCursorEra::Win7);
    }
    None
}

const OCR_FIRST: u32 = 32512;
const OCR_LAST: u32 = 32672;
const RT_CURSOR: u32 = 1;
const CURSORF_ACON: u32 = 0x8;
const SLICE_BYTES: usize = 64 * 1024 * 1024;
const MAX_CANDIDATES: usize = 32;
const POS_WINDOW: usize = 0x800;
const POOL_TAG_GHAB: u32 = 0x6261_6847; // 'Ghab'
const POOL_TAG_USCU: u32 = 0x7563_7355; // 'Uscu'
const GDI_TYPE_BITMAP: u32 = 5;
const MAX_ACON_FRAMES: u32 = 128;
const UNCONFIRMED_LIMIT: u32 = 200;

const KNOWN_PAIR_ADDRESSES: [usize; 4] = [
    0x1edd_86c0, // Tiny 7
    0x01d9_647c, // Tiny 10
    0x0199_de40, // Tiny 11
    0x03e7_6978, // Tiny 8.1
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PagingMode {
    Legacy32,
    Pae32,
    X64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageRoot {
    pub mode: PagingMode,
    pub root_pa: usize,
    /// PAE PD covers one 1 GiB quadrant (`va_lo >> 30`); `None` for Legacy32 and X64.
    pub quad: Option<u32>,
}

#[inline]
fn is_bitmap_handle(h: u32) -> bool {
    h != 0 && ((h >> 16) & 0x7F) == GDI_TYPE_BITMAP
}

fn find_parent_64(
    ram: &[u8],
    num_pages: usize,
    entry_idx: usize,
    child_pages: &[usize],
    is_leaf: bool,
) -> Vec<usize> {
    let mut out = Vec::new();
    let byte_off = entry_idx * 8;
    for p in 0..num_pages {
        let base = (p << 12) + byte_off;
        let lo = read_u32_le(ram, base);
        let hi = read_u32_le(ram, base + 4);
        if (lo & 1) == 0 {
            continue;
        }
        if !is_leaf && (lo & 0x80) != 0 {
            continue;
        }
        if (hi & 0x000F_FFFF) != 0 {
            continue;
        }
        let target = (lo & !0xFFF) as usize;
        if child_pages.contains(&target) {
            out.push(p << 12);
        }
    }
    out
}

fn find_parent_32(
    ram: &[u8],
    num_pages: usize,
    entry_idx: usize,
    child_pages: &[usize],
    is_leaf: bool,
) -> Vec<usize> {
    let mut out = Vec::new();
    let byte_off = entry_idx * 4;
    for p in 0..num_pages {
        let base = (p << 12) + byte_off;
        let lo = read_u32_le(ram, base);
        if (lo & 1) == 0 {
            continue;
        }
        if !is_leaf && (lo & 0x80) != 0 {
            continue;
        }
        let target = (lo & !0xFFF) as usize;
        if child_pages.contains(&target) {
            out.push(p << 12);
        }
    }
    out
}

/// Upward page-table walk from one known `(VA, PA)` pair in session space.
/// Supports 32-bit PAE, 32-bit non-PAE, and x64 4-level paging without needing CR3.
pub fn find_session_page_root(
    ram: &[u8],
    is64: bool,
    va_lo: u32,
    va_hi: u32,
    pa: usize,
) -> Option<PageRoot> {
    let num_pages = ram.len() >> 12;
    if num_pages == 0 || pa >= ram.len() {
        return None;
    }
    let target_page = pa & !0xFFF;

    if !is64 {
        let pts_pae = find_parent_64(
            ram,
            num_pages,
            ((va_lo >> 12) & 0x1FF) as usize,
            &[target_page],
            true,
        );
        if !pts_pae.is_empty() {
            let pds_pae = find_parent_64(
                ram,
                num_pages,
                ((va_lo >> 21) & 0x1FF) as usize,
                &pts_pae,
                false,
            );
            if let Some(&root_pa) = pds_pae.first() {
                return Some(PageRoot {
                    mode: PagingMode::Pae32,
                    root_pa,
                    quad: Some(va_lo >> 30),
                });
            }
        }

        let pts_32 = find_parent_32(
            ram,
            num_pages,
            ((va_lo >> 12) & 0x3FF) as usize,
            &[target_page],
            true,
        );
        if !pts_32.is_empty() {
            let pds_32 = find_parent_32(
                ram,
                num_pages,
                ((va_lo >> 22) & 0x3FF) as usize,
                &pts_32,
                false,
            );
            if let Some(&root_pa) = pds_32.first() {
                return Some(PageRoot {
                    mode: PagingMode::Legacy32,
                    root_pa,
                    quad: None,
                });
            }
        }
        return None;
    }

    let pts = find_parent_64(
        ram,
        num_pages,
        ((va_lo >> 12) & 0x1FF) as usize,
        &[target_page],
        true,
    );
    if pts.is_empty() {
        return None;
    }
    let pds = find_parent_64(
        ram,
        num_pages,
        ((va_lo >> 21) & 0x1FF) as usize,
        &pts,
        false,
    );
    if pds.is_empty() {
        return None;
    }
    let pdpt_idx = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
    let pdpts = find_parent_64(ram, num_pages, pdpt_idx, &pds, false);
    if pdpts.is_empty() {
        return None;
    }
    let pml4_idx = ((va_hi >> 7) & 0x1FF) as usize;
    let pml4s = find_parent_64(ram, num_pages, pml4_idx, &pdpts, false);
    pml4s.first().map(|&root_pa| PageRoot {
        mode: PagingMode::X64,
        root_pa,
        quad: None,
    })
}

/// Translate a session virtual address through a discovered [`PageRoot`].
pub fn translate_session_va(
    ram: &[u8],
    root: PageRoot,
    va_lo: u32,
    va_hi: u32,
) -> Option<usize> {
    match root.mode {
        PagingMode::Legacy32 => {
            let pde_off = root.root_pa + (((va_lo >> 22) & 0x3FF) as usize) * 4;
            if pde_off + 4 > ram.len() {
                return None;
            }
            let pde = read_u32_le(ram, pde_off);
            if (pde & 1) == 0 {
                return None;
            }
            if (pde & 0x80) != 0 {
                let pa = ((pde & !0x3F_FFFF) as usize) + ((va_lo & 0x3F_FFFF) as usize);
                return (pa < ram.len()).then_some(pa);
            }
            let pte_off = ((pde & !0xFFF) as usize) + (((va_lo >> 12) & 0x3FF) as usize) * 4;
            if pte_off + 4 > ram.len() {
                return None;
            }
            let pte = read_u32_le(ram, pte_off);
            if (pte & 1) == 0 {
                return None;
            }
            let pa = ((pte & !0xFFF) as usize) + ((va_lo & 0xFFF) as usize);
            (pa < ram.len()).then_some(pa)
        }
        PagingMode::Pae32 => {
            if root.quad != Some(va_lo >> 30) {
                return None;
            }
            let e2 = root.root_pa + (((va_lo >> 21) & 0x1FF) as usize) * 8;
            if e2 + 8 > ram.len() {
                return None;
            }
            let pde_lo = read_u32_le(ram, e2);
            let pde_hi = read_u32_le(ram, e2 + 4);
            if (pde_lo & 1) == 0 || (pde_hi & 0x000F_FFFF) != 0 {
                return None;
            }
            if (pde_lo & 0x80) != 0 {
                let pa = ((pde_lo & !0x1F_FFFF) as usize) + ((va_lo & 0x1F_FFFF) as usize);
                return (pa < ram.len()).then_some(pa);
            }
            let e1 = ((pde_lo & !0xFFF) as usize) + (((va_lo >> 12) & 0x1FF) as usize) * 8;
            if e1 + 8 > ram.len() {
                return None;
            }
            let pte_lo = read_u32_le(ram, e1);
            let pte_hi = read_u32_le(ram, e1 + 4);
            if (pte_lo & 1) == 0 || (pte_hi & 0x000F_FFFF) != 0 {
                return None;
            }
            let pa = ((pte_lo & !0xFFF) as usize) + ((va_lo & 0xFFF) as usize);
            (pa < ram.len()).then_some(pa)
        }
        PagingMode::X64 => {
            let e4 = root.root_pa + (((va_hi >> 7) & 0x1FF) as usize) * 8;
            if e4 + 8 > ram.len() {
                return None;
            }
            let l4_lo = read_u32_le(ram, e4);
            if (l4_lo & 1) == 0 || (read_u32_le(ram, e4 + 4) & 0x000F_FFFF) != 0 {
                return None;
            }
            let pdpt_idx = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
            let e3 = ((l4_lo & !0xFFF) as usize) + pdpt_idx * 8;
            if e3 + 8 > ram.len() {
                return None;
            }
            let l3_lo = read_u32_le(ram, e3);
            if (l3_lo & 1) == 0 || (read_u32_le(ram, e3 + 4) & 0x000F_FFFF) != 0 {
                return None;
            }
            let e2 = ((l3_lo & !0xFFF) as usize) + (((va_lo >> 21) & 0x1FF) as usize) * 8;
            if e2 + 8 > ram.len() {
                return None;
            }
            let l2_lo = read_u32_le(ram, e2);
            if (l2_lo & 1) == 0 || (read_u32_le(ram, e2 + 4) & 0x000F_FFFF) != 0 {
                return None;
            }
            if (l2_lo & 0x80) != 0 {
                let pa = ((l2_lo & !0x1F_FFFF) as usize) + ((va_lo & 0x1F_FFFF) as usize);
                return (pa < ram.len()).then_some(pa);
            }
            let e1 = ((l2_lo & !0xFFF) as usize) + (((va_lo >> 12) & 0x1FF) as usize) * 8;
            if e1 + 8 > ram.len() {
                return None;
            }
            let l1_lo = read_u32_le(ram, e1);
            if (l1_lo & 1) == 0 || (read_u32_le(ram, e1 + 4) & 0x000F_FFFF) != 0 {
                return None;
            }
            let pa = ((l1_lo & !0xFFF) as usize) + ((va_lo & 0xFFF) as usize);
            (pa < ram.len()).then_some(pa)
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct CursorObject {
    id: u32,
    acon: bool,
}

#[derive(Debug, Clone, Copy)]
struct CursorRecord {
    pa: usize,
    va_lo: u32,
    va_hi: u32,
    id: u32,
    win7: bool,
    acon: bool,
    hbm_mask: u32,
    hbm_color: u32,
    hbm_alpha: u32,
    hbm_user_alpha: u32,
    cpcur: u32,
    aspcur_lo: u32,
    aspcur_hi: u32,
}

#[derive(Debug, Clone)]
struct BlankedChunk {
    pa: usize,
    original: Vec<u8>,
    fill_byte: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LocatePhase {
    Idle,
    Objects,
    Pairs,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SuppressPhase {
    Idle,
    Scan,
    Blanked,
    Restored,
    Failed,
}

/// Modern Windows 7/8.1/10/11 `win32k` cursor table scanner and reversible bitmap blanking engine.
#[derive(Debug, Clone)]
pub struct ModernGuestCursorState {
    phase: LocatePhase,
    scan_at: usize,
    ptr_size: usize, // 4 or 8
    by_va: BTreeMap<u32, Option<CursorObject>>,
    va_high: u32,
    candidates: Vec<usize>,
    pair_pa: Option<usize>,
    failures: u32,
    attempts: u32,
    unconfirmed: u32,

    // Cursor suppression state
    host_dom_cursor_active: bool,
    cursor_records: Vec<CursorRecord>,
    suppress_phase: SuppressPhase,
    page_root: Option<PageRoot>,
    mask_handles: BTreeSet<u32>,
    color_handles: BTreeSet<u32>,
    blanked_handles: BTreeSet<u32>,
    surf_scan_at: usize,
    blanked_chunks: Vec<BlankedChunk>,
}

impl Default for ModernGuestCursorState {
    fn default() -> Self {
        Self::new()
    }
}

impl ModernGuestCursorState {
    pub fn new() -> Self {
        Self {
            phase: LocatePhase::Idle,
            scan_at: 0,
            ptr_size: 4,
            by_va: BTreeMap::new(),
            va_high: 0,
            candidates: Vec::new(),
            pair_pa: None,
            failures: 0,
            attempts: 0,
            unconfirmed: 0,
            host_dom_cursor_active: true,
            cursor_records: Vec::new(),
            suppress_phase: SuppressPhase::Idle,
            page_root: None,
            mask_handles: BTreeSet::new(),
            color_handles: BTreeSet::new(),
            blanked_handles: BTreeSet::new(),
            surf_scan_at: 0,
            blanked_chunks: Vec::new(),
        }
    }

    pub fn set_host_dom_cursor_active(&mut self, active: bool) {
        self.host_dom_cursor_active = active;
    }

    pub fn is_suppressed(&self) -> bool {
        self.suppress_phase == SuppressPhase::Blanked
    }

    pub fn blanked_chunk_count(&self) -> usize {
        self.blanked_chunks.len()
    }

    pub fn is_located(&self) -> bool {
        self.pair_pa.is_some()
    }

    pub fn pair_address(&self) -> Option<usize> {
        self.pair_pa
    }

    pub fn page_root(&self) -> Option<PageRoot> {
        self.page_root
    }

    fn reset_suppression(&mut self) {
        self.suppress_phase = SuppressPhase::Idle;
        self.page_root = None;
        self.mask_handles.clear();
        self.color_handles.clear();
        self.blanked_handles.clear();
        self.surf_scan_at = 0;
        self.blanked_chunks.clear();
    }

    pub fn reset(&mut self) {
        self.unconfirmed = 0;
        self.phase = LocatePhase::Idle;
        self.scan_at = 0;
        self.ptr_size = 4;
        self.by_va.clear();
        self.va_high = 0;
        self.candidates.clear();
        self.pair_pa = None;
        self.failures = 0;
        self.attempts = 0;
        self.cursor_records.clear();
        self.reset_suppression();
    }

    fn add_object(&mut self, va: u32, id: u32, acon: bool) {
        match self.by_va.get(&va) {
            None => {
                self.by_va.insert(va, Some(CursorObject { id, acon }));
            }
            Some(Some(prev)) if prev.id != id => {
                self.by_va.insert(va, None);
            }
            _ => {}
        }
    }

    fn scan_objects(&mut self, ram: &[u8], from: usize, to: usize) {
        let total_words = ram.len() / 4;
        if total_words <= 20 {
            return;
        }
        let safe_end = to.min(total_words - 20);
        let word = |idx: usize| read_u32_le(ram, idx * 4);

        for i in from.max(16)..safe_end {
            let v = word(i);
            if !(OCR_FIRST..=OCR_LAST).contains(&v) {
                continue;
            }
            let n1 = word(i + 1);
            let n2 = word(i + 2);
            let pa = i * 4;

            // x86: atomModName | rt << 16 right after strName.Buffer
            if (n1 >> 16) == RT_CURSOR && (n1 & 0xFFFF) >= 0xC000 {
                let self_ptr = word(i - 2);
                if self_ptr >= 0x8000_0000 && (self_ptr & 0xFFF) as usize == ((pa - 0x20) & 0xFFF) {
                    let acon = (word(i + 3) & CURSORF_ACON) != 0;
                    self.add_object(self_ptr, v, acon);
                    self.cursor_records.push(CursorRecord {
                        pa: pa - 0x20,
                        va_lo: self_ptr,
                        va_hi: 0,
                        id: v,
                        win7: false,
                        acon,
                        hbm_mask: if acon { 0 } else { word(i + 5) },
                        hbm_color: if acon { 0 } else { word(i + 6) },
                        hbm_alpha: if acon { 0 } else { word(i + 7) },
                        hbm_user_alpha: if acon { 0 } else { word(i + 12) },
                        cpcur: if acon { word(i + 4) } else { 0 },
                        aspcur_lo: if acon { word(i + 6) } else { 0 },
                        aspcur_hi: 0,
                    });
                } else if word(i - 7) == POOL_TAG_USCU {
                    let acon = (word(i + 2) & CURSORF_ACON) != 0;
                    self.cursor_records.push(CursorRecord {
                        pa: pa - 0x18,
                        va_lo: 0,
                        va_hi: 0,
                        id: v,
                        win7: true,
                        acon,
                        hbm_mask: if acon { 0 } else { word(i + 4) },
                        hbm_color: if acon { 0 } else { word(i + 5) },
                        hbm_alpha: if acon { 0 } else { word(i + 6) },
                        hbm_user_alpha: if acon { 0 } else { word(i + 11) },
                        cpcur: if acon { word(i + 3) } else { 0 },
                        aspcur_lo: if acon { word(i + 5) } else { 0 },
                        aspcur_hi: 0,
                    });
                }
                continue;
            }

            // x64: 8-byte Buffer, then atom | rt << 16; self pointer 0x10 before Buffer
            if n1 == 0 && (n2 >> 16) == RT_CURSOR && (n2 & 0xFFFF) >= 0xC000 {
                let lo = word(i - 4);
                let hi = word(i - 3);
                if hi >= 0xFFFF_8000 && (lo & 0xFFF) as usize == ((pa - 0x40) & 0xFFF) {
                    self.ptr_size = 8;
                    self.va_high = hi;
                    let acon = (word(i + 4) & CURSORF_ACON) != 0;
                    self.add_object(lo, v, acon);
                    self.cursor_records.push(CursorRecord {
                        pa: pa - 0x40,
                        va_lo: lo,
                        va_hi: hi,
                        id: v,
                        win7: false,
                        acon,
                        hbm_mask: if acon { 0 } else { word(i + 6) },
                        hbm_color: if acon { 0 } else { word(i + 8) },
                        hbm_alpha: if acon { 0 } else { word(i + 10) },
                        hbm_user_alpha: if acon { 0 } else { word(i + 16) },
                        cpcur: if acon { word(i + 6) } else { 0 },
                        aspcur_lo: if acon { word(i + 8) } else { 0 },
                        aspcur_hi: if acon { word(i + 9) } else { 0 },
                    });
                }
            }
        }

        // Win7 x86 gasyscur table: { DWORD id (low word), PCURSOR }
        let gasyscur_end = to.min(total_words.saturating_sub(3));
        for i in from..gasyscur_end {
            if (word(i) & 0xFFFF) != OCR_FIRST
                || word(i + 1) < 0x8000_0000
                || (word(i + 2) & 0xFFFF) != OCR_FIRST + 1
            {
                continue;
            }
            let mut k = i;
            while k < i + 64 && k + 1 < total_words {
                let id = word(k) & 0xFFFF;
                let ptr = word(k + 1);
                if !(OCR_FIRST..=OCR_LAST).contains(&id) || ptr < 0x8000_0000 {
                    break;
                }
                self.by_va.entry(ptr).or_insert(Some(CursorObject {
                    id,
                    acon: id == 32514 || id == 32650,
                }));
                k += 2;
            }
        }
    }

    fn system_at(&self, ram: &[u8], idx: usize) -> Option<CursorObject> {
        if self.ptr_size == 8 && read_u32_le(ram, (idx + 1) * 4) != self.va_high {
            return None;
        }
        self.by_va.get(&read_u32_le(ram, idx * 4)).copied().flatten()
    }

    fn is_pair_at(&self, ram: &[u8], idx: usize) -> bool {
        let step = self.ptr_size >> 2;
        if (idx + step * 2) * 4 > ram.len() {
            return false;
        }
        if self.system_at(ram, idx).is_none() {
            return false;
        }
        let lo_match = read_u32_le(ram, idx * 4) == read_u32_le(ram, (idx + step) * 4);
        if !lo_match {
            return false;
        }
        self.ptr_size == 4
            || read_u32_le(ram, (idx + 1) * 4) == read_u32_le(ram, (idx + step + 1) * 4)
    }

    fn scan_pairs(&mut self, ram: &[u8], from: usize, to: usize) {
        let step = self.ptr_size >> 2;
        let mut i = from - (from % step);
        while i < to && self.candidates.len() < MAX_CANDIDATES {
            if self.is_pair_at(ram, i) {
                let is_ghab = i >= 4
                    && (1..=4).any(|k| read_u32_le(ram, (i - k) * 4) == POOL_TAG_GHAB);
                if !is_ghab {
                    self.candidates.push(i * 4);
                }
            }
            i += step;
        }
    }

    fn confirm_by_position(&self, ram: &[u8], x: u32, y: u32) -> Option<usize> {
        let total_words = ram.len() / 4;
        let win = (POS_WINDOW >> 2) as isize;
        for &pa in &self.candidates {
            let base = (pa >> 2) as isize;
            for k in -win..win {
                let j = base + k;
                if j < 0 || (j as usize) + 1 >= total_words {
                    continue;
                }
                let ju = j as usize;
                if read_u32_le(ram, ju * 4) == x && read_u32_le(ram, (ju + 1) * 4) == y {
                    return Some(pa);
                }
            }
        }
        None
    }

    fn locate(&mut self, ram: &[u8], pos: Option<(u32, u32)>) -> bool {
        if self.phase == LocatePhase::Ready {
            return true;
        }
        if self.phase == LocatePhase::Failed {
            return false;
        }
        let total_words = ram.len() / 4;
        if total_words <= 8 {
            return false;
        }
        let words = total_words - 8;
        let slice = SLICE_BYTES >> 2;

        if self.phase == LocatePhase::Idle {
            self.phase = LocatePhase::Objects;
            self.scan_at = 0;
        }
        if self.phase == LocatePhase::Objects {
            let to = words.min(self.scan_at + slice);
            self.scan_objects(ram, self.scan_at, to);
            self.scan_at = to;
            if to < words {
                return false;
            }
            if self.by_va.is_empty() {
                self.phase = LocatePhase::Failed;
                return false;
            }
            for &pa in &KNOWN_PAIR_ADDRESSES {
                if pa + 16 <= ram.len() && self.is_pair_at(ram, pa >> 2) {
                    self.candidates.push(pa);
                }
            }
            self.phase = LocatePhase::Pairs;
            self.scan_at = 0;
            if !self.candidates.is_empty() {
                if let Some((x, y)) = pos {
                    if let Some(confirmed) = self.confirm_by_position(ram, x, y) {
                        self.pair_pa = Some(confirmed);
                        self.phase = LocatePhase::Ready;
                        return true;
                    }
                }
            }
            return false;
        }
        if self.phase == LocatePhase::Pairs {
            let to = words.min(self.scan_at + slice);
            self.scan_pairs(ram, self.scan_at, to);
            self.scan_at = to;
            if to < words {
                return false;
            }
            let mut dedup = Vec::new();
            for &c in &self.candidates {
                if !dedup.contains(&c) {
                    dedup.push(c);
                }
            }
            self.candidates = dedup;
            if self.candidates.is_empty() {
                self.attempts += 1;
                self.phase = if self.attempts > 8 {
                    LocatePhase::Failed
                } else {
                    LocatePhase::Pairs
                };
                self.scan_at = 0;
                return false;
            }
            let confirmed = pos.and_then(|(x, y)| self.confirm_by_position(ram, x, y));
            if confirmed.is_none() && self.candidates.len() > 1 {
                self.unconfirmed += 1;
                if self.unconfirmed < UNCONFIRMED_LIMIT {
                    return false;
                }
            }
            self.pair_pa = Some(confirmed.unwrap_or(self.candidates[0]));
            self.phase = LocatePhase::Ready;
            return true;
        }
        false
    }

    fn clear_phys_current(&self, ram: &mut [u8]) {
        if let Some(pa) = self.pair_pa {
            if pa + self.ptr_size <= ram.len() {
                write_u32_le(ram, pa, 0);
                if self.ptr_size == 8 {
                    write_u32_le(ram, pa + 4, 0);
                }
            }
        }
    }

    fn collect_handles_from_frame(&mut self, ram: &[u8], frame_pa: usize, win7: bool) {
        let base = frame_pa >> 2;
        let total_words = ram.len() / 4;
        if base + 22 >= total_words {
            return;
        }
        let word = |idx: usize| read_u32_le(ram, idx * 4);
        if self.ptr_size == 8 {
            if is_bitmap_handle(word(base + 22)) {
                self.mask_handles.insert(word(base + 22));
            }
            if is_bitmap_handle(word(base + 24)) {
                self.color_handles.insert(word(base + 24));
            }
            if is_bitmap_handle(word(base + 26)) {
                self.color_handles.insert(word(base + 26));
            }
            if base + 32 < total_words && is_bitmap_handle(word(base + 32)) {
                self.color_handles.insert(word(base + 32));
            }
        } else if win7 {
            if is_bitmap_handle(word(base + 10)) {
                self.mask_handles.insert(word(base + 10));
            }
            if is_bitmap_handle(word(base + 11)) {
                self.color_handles.insert(word(base + 11));
            }
            if is_bitmap_handle(word(base + 12)) {
                self.color_handles.insert(word(base + 12));
            }
            if is_bitmap_handle(word(base + 17)) {
                self.color_handles.insert(word(base + 17));
            }
        } else {
            if is_bitmap_handle(word(base + 13)) {
                self.mask_handles.insert(word(base + 13));
            }
            if is_bitmap_handle(word(base + 14)) {
                self.color_handles.insert(word(base + 14));
            }
            if is_bitmap_handle(word(base + 15)) {
                self.color_handles.insert(word(base + 15));
            }
            if base + 20 < total_words && is_bitmap_handle(word(base + 20)) {
                self.color_handles.insert(word(base + 20));
            }
        }
    }

    fn init_suppression(&mut self, ram: &[u8], log_lo: u32, log_hi: u32) {
        let is64 = self.ptr_size == 8;
        let mut anchor: Option<(u32, u32, usize)> = None;

        for rec in &self.cursor_records {
            if rec.va_lo != 0 {
                if rec.va_lo == log_lo && (!is64 || rec.va_hi == log_hi) {
                    anchor = Some((rec.va_lo, rec.va_hi, rec.pa));
                    break;
                }
            } else if log_lo >= 0x8000_0000 && (rec.pa & 0xFFF) == (log_lo & 0xFFF) as usize {
                if let Some(Some(obj)) = self.by_va.get(&log_lo) {
                    if obj.id == rec.id {
                        anchor = Some((log_lo, 0, rec.pa));
                        break;
                    }
                }
            }
        }
        if anchor.is_none() {
            for rec in &self.cursor_records {
                if rec.va_lo != 0 {
                    anchor = Some((rec.va_lo, rec.va_hi, rec.pa));
                    break;
                }
            }
        }
        if anchor.is_none() && !is64 {
            for (&va, obj_opt) in &self.by_va {
                let Some(obj) = obj_opt else { continue };
                if let Some(rec) = self
                    .cursor_records
                    .iter()
                    .find(|r| r.win7 && r.id == obj.id && (r.pa & 0xFFF) == (va & 0xFFF) as usize)
                {
                    anchor = Some((va, 0, rec.pa));
                    break;
                }
            }
        }

        let Some((anchor_va_lo, anchor_va_hi, anchor_pa)) = anchor else {
            self.suppress_phase = SuppressPhase::Failed;
            return;
        };
        let Some(root) = find_session_page_root(ram, is64, anchor_va_lo, anchor_va_hi, anchor_pa)
        else {
            self.suppress_phase = SuppressPhase::Failed;
            return;
        };
        self.page_root = Some(root);

        let records = self.cursor_records.clone();
        for rec in records {
            if !rec.acon {
                if is_bitmap_handle(rec.hbm_mask) {
                    self.mask_handles.insert(rec.hbm_mask);
                }
                if is_bitmap_handle(rec.hbm_color) {
                    self.color_handles.insert(rec.hbm_color);
                }
                if is_bitmap_handle(rec.hbm_alpha) {
                    self.color_handles.insert(rec.hbm_alpha);
                }
                if is_bitmap_handle(rec.hbm_user_alpha) {
                    self.color_handles.insert(rec.hbm_user_alpha);
                }
            } else if rec.cpcur > 0 && rec.cpcur <= MAX_ACON_FRAMES && rec.aspcur_lo != 0 {
                let step_bytes = if is64 { 8u32 } else { 4u32 };
                for f in 0..rec.cpcur {
                    let off = f.wrapping_mul(step_bytes);
                    let (ptr_va_lo, carry) = rec.aspcur_lo.overflowing_add(off);
                    let ptr_va_hi = rec.aspcur_hi.wrapping_add(u32::from(carry));
                    let Some(ptr_pa) = translate_session_va(ram, root, ptr_va_lo, ptr_va_hi) else {
                        continue;
                    };
                    if ptr_pa + step_bytes as usize > ram.len() {
                        continue;
                    }
                    let f_lo = read_u32_le(ram, ptr_pa);
                    let f_hi = if is64 { read_u32_le(ram, ptr_pa + 4) } else { 0 };
                    if f_lo == 0 && f_hi == 0 {
                        continue;
                    }
                    if let Some(frame_pa) = translate_session_va(ram, root, f_lo, f_hi) {
                        self.collect_handles_from_frame(ram, frame_pa, rec.win7);
                    }
                }
            }
        }

        if self.mask_handles.is_empty() && self.color_handles.is_empty() {
            self.suppress_phase = SuppressPhase::Failed;
            return;
        }
        self.surf_scan_at = 0;
        self.suppress_phase = SuppressPhase::Scan;
    }

    fn scan_surfaces_slice(&mut self, ram: &mut [u8]) {
        let Some(root) = self.page_root else {
            self.suppress_phase = SuppressPhase::Failed;
            return;
        };
        let is64 = self.ptr_size == 8;
        let h2_off = if is64 { 8 } else { 5 };
        let sizl_off = if is64 { 14 } else { 8 };
        let total_words = ram.len() / 4;
        if total_words <= 32 {
            self.suppress_phase = SuppressPhase::Failed;
            return;
        }
        let words = total_words - 32;
        let to = words.min(self.surf_scan_at + (SLICE_BYTES >> 2));

        for i in self.surf_scan_at..to {
            let h = read_u32_le(ram, i * 4);
            let is_mask = self.mask_handles.contains(&h);
            let is_color = !is_mask && self.color_handles.contains(&h);
            if (!is_mask && !is_color) || self.blanked_handles.contains(&h) {
                continue;
            }
            if read_u32_le(ram, (i + h2_off) * 4) != h {
                continue;
            }
            let cx = read_u32_le(ram, (i + sizl_off) * 4);
            let cy = read_u32_le(ram, (i + sizl_off + 1) * 4);
            let cj = read_u32_le(ram, (i + sizl_off + 2) * 4);
            if !(8..=256).contains(&cx) || !(8..=512).contains(&cy) || !(32..=262_144).contains(&cj)
            {
                continue;
            }
            let pv_lo = if is64 {
                read_u32_le(ram, (i + sizl_off + 4) * 4)
            } else {
                read_u32_le(ram, (i + sizl_off + 3) * 4)
            };
            let pv_hi = if is64 {
                read_u32_le(ram, (i + sizl_off + 5) * 4)
            } else {
                0
            };
            let double_height_mask = is_mask && cy == cx * 2;
            let half = cj >> 1;
            let mut wrote_any = false;
            let mut off = 0u32;
            while off < cj {
                let (va_lo, carry) = pv_lo.overflowing_add(off);
                let va_hi = pv_hi.wrapping_add(u32::from(carry));
                let pa_opt = translate_session_va(ram, root, va_lo, va_hi);
                let page_rem = 0x1000 - (va_lo & 0xFFF);
                let mut chunk = (cj - off).min(page_rem);
                if double_height_mask && off < half && off + chunk > half {
                    chunk = half - off;
                }
                if let Some(pa) = pa_opt {
                    let c_len = chunk as usize;
                    if pa + c_len <= ram.len() {
                        let fill_byte = if is_mask {
                            if !double_height_mask || off < half {
                                0xFF
                            } else {
                                0x00
                            }
                        } else {
                            0x00
                        };
                        let original = ram[pa..pa + c_len].to_vec();
                        ram[pa..pa + c_len].fill(fill_byte);
                        self.blanked_chunks.push(BlankedChunk {
                            pa,
                            original,
                            fill_byte,
                        });
                        wrote_any = true;
                    }
                }
                off += chunk;
            }
            if wrote_any {
                self.blanked_handles.insert(h);
            }
        }

        self.surf_scan_at = to;
        if to >= words {
            if !self.blanked_chunks.is_empty() {
                self.clear_phys_current(ram);
                self.suppress_phase = SuppressPhase::Blanked;
            } else {
                self.suppress_phase = SuppressPhase::Failed;
            }
        }
    }

    fn update_suppression(&mut self, ram: &mut [u8], log_lo: u32, log_hi: u32) {
        if self.host_dom_cursor_active {
            if self.suppress_phase == SuppressPhase::Idle {
                self.init_suppression(ram, log_lo, log_hi);
            }
            if self.suppress_phase == SuppressPhase::Scan {
                self.scan_surfaces_slice(ram);
            } else if self.suppress_phase == SuppressPhase::Restored {
                for c in &self.blanked_chunks {
                    if c.pa + c.original.len() <= ram.len() {
                        ram[c.pa..c.pa + c.original.len()].fill(c.fill_byte);
                    }
                }
                self.clear_phys_current(ram);
                self.suppress_phase = SuppressPhase::Blanked;
            }
        } else if self.suppress_phase == SuppressPhase::Blanked
            || (self.suppress_phase == SuppressPhase::Scan && !self.blanked_chunks.is_empty())
        {
            for c in &self.blanked_chunks {
                if c.pa + c.original.len() <= ram.len() {
                    ram[c.pa..c.pa + c.original.len()].copy_from_slice(&c.original);
                }
            }
            self.clear_phys_current(ram);
            self.suppress_phase = SuppressPhase::Restored;
        }
    }

    /// Advance scanning/suppression and read the active modern Windows cursor shape.
    pub fn read(&mut self, ram: &mut [u8], pos: Option<(u32, u32)>) -> Option<ModernCursorShape> {
        if !self.locate(ram, pos) {
            return None;
        }
        let pair_pa = self.pair_pa?;
        let log_off = pair_pa + self.ptr_size;
        if log_off + self.ptr_size > ram.len() {
            return None;
        }
        let lo = read_u32_le(ram, log_off);
        let hi = if self.ptr_size == 8 {
            read_u32_le(ram, log_off + 4)
        } else {
            0
        };
        if lo == 0 && hi == 0 {
            self.failures = 0;
            self.update_suppression(ram, 0, 0);
            return Some(ModernCursorShape {
                resource_id: 0,
                name: None,
                hidden: true,
                animated: false,
            });
        }
        let kernel = if self.ptr_size == 8 {
            hi >= 0xFFFF_8000
        } else {
            lo >= 0x8000_0000
        };
        if !kernel {
            self.failures += 1;
            if self.failures > 4 {
                let keep_objects = !self.by_va.is_empty();
                self.pair_pa = None;
                self.candidates.clear();
                self.phase = if keep_objects {
                    LocatePhase::Pairs
                } else {
                    LocatePhase::Idle
                };
                self.scan_at = 0;
                self.failures = 0;
                self.reset_suppression();
            }
            return None;
        }
        self.failures = 0;
        self.update_suppression(ram, lo, hi);
        let obj = if self.ptr_size == 8 && hi != self.va_high {
            None
        } else {
            self.by_va.get(&lo).copied().flatten()
        };
        match obj {
            None => Some(ModernCursorShape {
                resource_id: 0,
                name: None,
                hidden: false,
                animated: false,
            }),
            Some(o) => Some(ModernCursorShape {
                resource_id: o.id,
                name: modern_ocr_name(o.id),
                hidden: false,
                animated: o.acon,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coord_mapping_subpixel_and_homing() {
        let rect = DisplayRect {
            left: 0.0,
            top: 0.0,
            width: 1000.0,
            height: 600.0,
        };
        // 4:3 content in 1000x600 is pillarboxed to 800x600 at left=100
        let painted = compute_painted_video_rect(rect, 800, 600, CanvasObjectFit::Contain);
        assert!((painted.left - 100.0).abs() < 1e-6);
        assert!((painted.width - 800.0).abs() < 1e-6);

        let mapped = map_client_to_guest_coords(500.0, 300.0, rect, 800, 600, CanvasObjectFit::Contain);
        assert!(mapped.inside);
        assert_eq!((mapped.x, mapped.y), (400, 300));

        let mut acc = SubpixelDeltaAccumulator::default();
        assert_eq!(acc.add(0.6, 0.4), MouseDeltaStep { dx: 0, dy: 0 });
        assert_eq!(acc.add(0.6, 0.7), MouseDeltaStep { dx: 1, dy: 1 });

        let (home, target) = build_corner_homing_steps(10.0, 6.0, 640, 480, 2, 32);
        assert!(!home.is_empty());
        let sum_x: i32 = target.iter().map(|s| s.dx).sum();
        let sum_y: i32 = target.iter().map(|s| s.dy).sum();
        assert_eq!((sum_x, sum_y), (10, 6));
    }

    #[test]
    fn xp_ballistics_and_win16_kernel_sync() {
        let mut ram = vec![0u8; 64 * 1024];
        // Place Win16 USER.EXE ptCursor at 0x1000
        let addr = 0x1000usize;
        ram[addr - 10..addr].copy_from_slice(&WIN16_USER_PREFIX);
        write_i16_le(&mut ram, addr, 100);
        write_i16_le(&mut ram, addr + 2, 120);
        write_i16_le(&mut ram, addr + 4, 100);
        write_i16_le(&mut ram, addr + 6, 120);
        write_i16_le(&mut ram, addr + 8, 0);
        write_i16_le(&mut ram, addr + 10, 0);
        write_i16_le(&mut ram, addr + 12, 640);
        write_i16_le(&mut ram, addr + 14, 480);

        let target = detect_guest_kernel_mouse(&ram, 640, 480, true).unwrap();
        assert_eq!(target.kind, GuestKernelMouseKind::Win16User);
        assert_eq!(target.addr, addr);

        // XP ballistics block linearization
        let b_off = 0x2000usize;
        write_i32_le(&mut ram, b_off, 1); // speed
        write_i32_le(&mut ram, b_off + 4, 6); // t1
        write_i32_le(&mut ram, b_off + 8, 10); // t2
        write_i32_le(&mut ram, b_off + 12, 256); // factor (1.0x)
        write_i32_le(&mut ram, b_off + 16, 10); // sensitivity
        let blocks = find_xp_ballistics_blocks(&ram);
        assert_eq!(blocks, vec![b_off]);
        assert!(linearize_xp_ballistics(&mut ram, &blocks));
        assert_eq!(read_i32_le(&ram, b_off), 0);
    }

    #[test]
    fn upward_page_root_discovery_32_pae_and_x64() {
        // 1) Legacy 32-bit paging
        let mut ram = vec![0u8; 16 * 4096];
        let pd_pa = 0x1000usize;
        let pt_pa = 0x2000usize;
        let data_pa = 0x3000usize;
        let va: u32 = 0x9040_5123;
        let pde_idx = ((va >> 22) & 0x3FF) as usize;
        let pte_idx = ((va >> 12) & 0x3FF) as usize;
        write_u32_le(&mut ram, pd_pa + pde_idx * 4, (pt_pa as u32) | 1);
        write_u32_le(&mut ram, pt_pa + pte_idx * 4, (data_pa as u32) | 1);
        let root = find_session_page_root(&ram, false, va, 0, data_pa + 0x123).unwrap();
        assert_eq!(root.mode, PagingMode::Legacy32);
        assert_eq!(root.root_pa, pd_pa);
        assert_eq!(translate_session_va(&ram, root, va, 0), Some(data_pa + 0x123));

        // 2) 32-bit PAE paging
        let mut ram_pae = vec![0u8; 16 * 4096];
        let pae_pd = 0x4000usize;
        let pae_pt = 0x5000usize;
        let pae_data = 0x6000usize;
        let pae_va: u32 = 0x9220_3456;
        write_u32_le(
            &mut ram_pae,
            pae_pd + (((pae_va >> 21) & 0x1FF) as usize) * 8,
            (pae_pt as u32) | 1,
        );
        write_u32_le(
            &mut ram_pae,
            pae_pt + (((pae_va >> 12) & 0x1FF) as usize) * 8,
            (pae_data as u32) | 1,
        );
        let root_pae =
            find_session_page_root(&ram_pae, false, pae_va, 0, pae_data + 0x456).unwrap();
        assert_eq!(root_pae.mode, PagingMode::Pae32);
        assert_eq!(root_pae.root_pa, pae_pd);
        assert_eq!(
            translate_session_va(&ram_pae, root_pae, pae_va, 0),
            Some(pae_data + 0x456)
        );

        // 3) x64 4-level paging
        let mut ram64 = vec![0u8; 16 * 4096];
        let pml4 = 0x1000usize;
        let pdpt = 0x2000usize;
        let pd = 0x3000usize;
        let pt = 0x4000usize;
        let target = 0x5000usize;
        let va_hi: u32 = 0xFFFF_F900;
        let va_lo: u32 = 0xC020_1789;
        let l4_i = ((va_hi >> 7) & 0x1FF) as usize;
        let l3_i = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
        let l2_i = ((va_lo >> 21) & 0x1FF) as usize;
        let l1_i = ((va_lo >> 12) & 0x1FF) as usize;
        write_u32_le(&mut ram64, pml4 + l4_i * 8, (pdpt as u32) | 1);
        write_u32_le(&mut ram64, pdpt + l3_i * 8, (pd as u32) | 1);
        write_u32_le(&mut ram64, pd + l2_i * 8, (pt as u32) | 1);
        write_u32_le(&mut ram64, pt + l1_i * 8, (target as u32) | 1);
        let root64 =
            find_session_page_root(&ram64, true, va_lo, va_hi, target + 0x789).unwrap();
        assert_eq!(root64.mode, PagingMode::X64);
        assert_eq!(root64.root_pa, pml4);
        assert_eq!(
            translate_session_va(&ram64, root64, va_lo, va_hi),
            Some(target + 0x789)
        );
    }

    #[test]
    fn modern_cursor_scanner_acon_and_reversible_blanking() {
        // Synthetic x86 Win10-style RAM with PAE paging, one static arrow cursor, one ACON wait
        // cursor with 1 frame, gpcur pair, and a double-height mask SURFACE bitmap.
        let mut ram = vec![0u8; 32 * 4096];
        let pd_pa = 0x1000usize;
        let pt_pa = 0x2000usize;
        let cur_page_pa = 0x3000usize;
        let bmp_page_pa = 0x4000usize;
        let acon_arr_pa = 0x5000usize;
        let acon_frame_pa = 0x6000usize;

        let cur_va: u32 = 0x9000_3100;
        let bmp_va: u32 = 0x9000_4000;
        let acon_arr_va: u32 = 0x9000_5000;
        let acon_frame_va: u32 = 0x9000_6100;

        // Wire PAE page table for all 4 virtual pages (same PDE index 0x80)
        write_u32_le(
            &mut ram,
            pd_pa + (((cur_va >> 21) & 0x1FF) as usize) * 8,
            (pt_pa as u32) | 1,
        );
        for (va, pa) in [
            (cur_va, cur_page_pa),
            (bmp_va, bmp_page_pa),
            (acon_arr_va, acon_arr_pa),
            (acon_frame_va, acon_frame_pa),
        ] {
            write_u32_le(
                &mut ram,
                pt_pa + (((va >> 12) & 0x1FF) as usize) * 8,
                (pa as u32) | 1,
            );
        }

        // Static arrow CURSOR at cur_page_pa + 0x100 (strName.Buffer at +0x20)
        let arrow_pa = cur_page_pa + 0x100;
        let str_off = arrow_pa + 0x20;
        let mask_handle: u32 = (GDI_TYPE_BITMAP << 16) | 0x0042;
        write_u32_le(&mut ram, str_off - 8, cur_va); // self pointer
        write_u32_le(&mut ram, str_off, 32512); // OCR_NORMAL (arrow)
        write_u32_le(&mut ram, str_off + 4, (RT_CURSOR << 16) | 0xC010);
        write_u32_le(&mut ram, str_off + 12, 0); // flags (not ACON)
        write_u32_le(&mut ram, str_off + 20, mask_handle); // hbmMask

        // ACON wait CURSOR at cur_page_pa + 0x300
        let acon_pa = cur_page_pa + 0x300;
        let acon_va: u32 = 0x9000_3300;
        let acon_str = acon_pa + 0x20;
        write_u32_le(&mut ram, acon_str - 8, acon_va);
        write_u32_le(&mut ram, acon_str, 32514); // OCR_WAIT
        write_u32_le(&mut ram, acon_str + 4, (RT_CURSOR << 16) | 0xC010);
        write_u32_le(&mut ram, acon_str + 12, CURSORF_ACON);
        write_u32_le(&mut ram, acon_str + 16, 1); // cpcur = 1
        write_u32_le(&mut ram, acon_str + 24, acon_arr_va); // aspcur
        write_u32_le(&mut ram, acon_arr_pa, acon_frame_va);
        let acon_color_handle: u32 = (GDI_TYPE_BITMAP << 16) | 0x0043;
        write_u32_le(&mut ram, acon_frame_pa + 0x100 + 14 * 4, acon_color_handle);

        // SURFACE for mask_handle at 0x7000 (32x64 double-height mask, cj=256 bytes)
        let surf_pa = 0x7000usize;
        write_u32_le(&mut ram, surf_pa, mask_handle);
        write_u32_le(&mut ram, surf_pa + 5 * 4, mask_handle);
        write_u32_le(&mut ram, surf_pa + 8 * 4, 32); // cx
        write_u32_le(&mut ram, surf_pa + 9 * 4, 64); // cy = 2 * cx
        write_u32_le(&mut ram, surf_pa + 10 * 4, 256); // cj
        write_u32_le(&mut ram, surf_pa + 11 * 4, bmp_va); // pvBits

        // Fill original bitmap pixels with 0x55
        ram[bmp_page_pa..bmp_page_pa + 256].fill(0x55);

        // gpcurPhysCurrent / gpcurLogCurrent pair at 0x8000, with position (200, 150) at 0x8018
        let pair_pa = 0x8000usize;
        write_u32_le(&mut ram, pair_pa, cur_va);
        write_u32_le(&mut ram, pair_pa + 4, cur_va);
        write_u32_le(&mut ram, pair_pa + 0x18, 200);
        write_u32_le(&mut ram, pair_pa + 0x1C, 150);

        let mut state = ModernGuestCursorState::new();
        // First call scans objects, second scans pairs & blanks surfaces
        assert!(state.read(&mut ram, Some((200, 150))).is_none());
        let shape = state.read(&mut ram, Some((200, 150))).unwrap();
        assert_eq!(shape.resource_id, 32512);
        assert_eq!(shape.name, Some("arrow"));
        assert!(!shape.hidden);
        assert!(state.is_suppressed());
        assert_eq!(state.pair_address(), Some(pair_pa));
        // Top half of double-height mask blanked to 0xFF, bottom half to 0x00
        assert!(ram[bmp_page_pa..bmp_page_pa + 128].iter().all(|&b| b == 0xFF));
        assert!(ram[bmp_page_pa + 128..bmp_page_pa + 256].iter().all(|&b| b == 0x00));
        // gpcurPhysCurrent was cleared to force GDI re-upload
        assert_eq!(read_u32_le(&ram, pair_pa), 0);

        // Switch host DOM cursor off -> restores original bitmap bytes
        state.set_host_dom_cursor_active(false);
        let _ = state.read(&mut ram, Some((200, 150)));
        assert!(!state.is_suppressed());
        assert!(ram[bmp_page_pa..bmp_page_pa + 256].iter().all(|&b| b == 0x55));

        assert_eq!(
            modern_cursor_set_from_disk_url("https://example/win10.vext.br"),
            Some(ModernCursorEra::Win10)
        );
        assert_eq!(
            modern_cursor_set_from_disk_url("tiny11-x64.img"),
            Some(ModernCursorEra::Win11)
        );
    }
}
