//! Direct kernel-RAM mouse cursor synchronization for Windows guests in vibeDOS.
//!
//! Detects the guest kernel's authoritative cursor position in physical RAM (`USER.EXE ptCursor`
//! on Win16/Win9x, `csrss SERVERINFO ptCursor` on NT 3.1, `winsrv`/`win32k gptCursorAsync` on
//! NT 3.51, NT 4.0, 2000 and XP, and the SandboXP direct-RAM buffer), pre-offsets it one pixel
//! short of the host target and emits a single-count relative nudge so the guest's own move
//! handler lands on the exact pixel, redraws the cursor, fires `WM_MOUSEMOVE` and runs hover
//! tracking with zero corner-homing and zero acceleration drift.
//!
//! Pure zero-dependency Rust port of `src/dos/guestMouseSync.ts`.

#[cfg(not(target_arch = "wasm32"))]
use std::time::Instant;

/// Physical RAM offset of the SandboXP ASCII coordinate buffer (`"XxY\0..."`).
pub const SANDBOXP_MOUSE_OFFSET: usize = 0x0232_0008;
/// Length in bytes of the SandboXP ASCII coordinate buffer.
pub const SANDBOXP_MOUSE_BUFFER_SIZE: usize = 9;

// Known physical addresses from stock vibeDOS snapshots for O(1) instant detection
// before falling back to a full RAM signature scan (e.g. after cold boots or relocation).
const KNOWN_WIN16_USER_OFFSETS: &[usize] = &[
	0x0002_6995, // Windows 1.01
	0x0002_cb8d, // Windows 2.03
	0x0003_403d, // Windows 3.0 (real mode USER.EXE ptCursor, snapshot 944x532)
	0x0003_437d, // Windows 3.0 (real mode USER.EXE ptCursor)
	0x0004_5737, // Windows 3.1
	0x0042_6736, // Windows 98 SE (win98se-mister snapshot 2027-01-01)
	0x004a_e596, // Windows 98 SE (snapshot 2026-12-31)
	0x0044_f596, // Windows 98 SE (legacy)
	0x0108_a0d4, // Windows 95 (live snapshot 2027-01-01)
	0x011d_00d4, // Windows 95 (snapshot 2026-12-31)
	0x011d_40d4, // Windows 95
	0x011d_90d4, // Windows 95 (regenerated snapshot)
	0x01e2_e596, // Windows ME (solid teal snapshot 2027-01-02)
	0x01e1_a596, // Windows ME
];

const KNOWN_WINNT31_GPSI_OFFSETS: &[usize] = &[
	0x016d_6a20, // Windows NT 3.1 (csrss SERVERINFO ptCursor)
];

const KNOWN_WINNT4_USER_OFFSETS: &[usize] = &[
	0x0193_b660, // Windows NT 4.0 (win32k gptCursorAsync, VA 0xa0125660)
	0x02a6_42f0, // Windows NT 3.51 (winsrv gptCursorAsync in csrss)
];

const KNOWN_WINNT_WIN32K_OFFSETS: &[usize] = &[
	0x038c_d9e8, // Windows 2000 (win2k.vds.br h=7d3b0d0c289a, VA 0xa01839e8)
	0x039c_39e8, // Windows 2000 (legacy)
];

const KNOWN_WINXP_WIN32K_OFFSETS: &[usize] = &[
	0x02f1_3a38, // Windows XP SP3 (snapshot 2026-12-31)
	0x041d_3a38, // Windows XP SP3 (snapshot regenerated 2026-12-12)
	0x0383_ca38, // Windows XP SP3 (snapshot regenerated 2026-12-11)
	0x0387_ba38, // Windows XP SP3 (gptCursorAsync)
];

const KNOWN_WINXP_BALLISTICS_OFFSETS: &[usize] = &[
	0x02e6_fba8, // Windows XP SP3 (snapshot 2026-12-31)
	0x02f0_6ba8, // Windows XP SP3 (snapshot 2026-12-31)
	0x02f4_9ba8, // Windows XP SP3 (snapshot 2026-12-31)
	0x0416_fba8, // Windows XP SP3 (snapshot regenerated 2026-12-12)
	0x0417_aba8,
	0x0428_9ba8,
];

// 10-byte constant header immediately preceding USER.EXE ptCursor across Win 1.01..Win ME.
const WIN16_USER_PREFIX: [u8; 10] = [0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];

// 8-byte bitmask table at +24 bytes from win32k!gptCursorAsync in Win2K/NT win32k.sys.
const WIN32K_BITMASK_LO: i32 = 0xe0c0_8000_u32 as i32; // 00 80 c0 e0
const WIN32K_BITMASK_HI: i32 = 0xfefc_f8f0_u32 as i32; // f0 f8 fc fe

// Dwords in front of gptCursorAsync that NT 3.51 (winsrv.dll) and NT 4.0 (win32k.sys) share:
// (offset, value). Some are user settings (500 is the double click time), so detection
// accepts one mismatch.
const WINNT4_USER_SIGNATURE: &[(isize, i32)] = &[
	(-44, 0x52),
	(-40, 1000),
	(-36, 1000),
	(-32, 500),
	(-12, 2),
	(-8, 300_000),
];
const WINNT4_USER_MIN_HITS: usize = 5;

// NT 3.1 keeps ptCursor inside SERVERINFO right after aiSysMet[] and argbSystem[21]:
// SM_CXSCREEN/SM_CYSCREEN sit 260 bytes in front of it.
const WINNT31_SYSMET_OFFSET: usize = 260;
const WINNT31_COLORS_OFFSET: usize = 84;

// Guests above this size are scanned only when the host actually needs kernel sync (apply()),
// never from passive status polling, so a USB-tablet Windows 10 never pays for a 1.5 GiB scan.
const LARGE_RAM_BYTES: usize = 512 * 1024 * 1024;

const DEFAULT_SCAN_INTERVAL_MS: u64 = 500;
const MAX_SCAN_INTERVAL_MS: u64 = 4_000;
const MAX_SCAN_INTERVAL_LARGE_MS: u64 = 16_000;
const LARGE_SCAN_ATTEMPTS: u32 = 3;

// Windows XP win32k pointer ballistics block: gMouseSpeed, gMouseThresh1, gMouseThresh2,
// gMouseSensitivityFactor, gMouseSensitivity (default 1, 6, 10, 256, 10). With gMouseSpeed 1
// ("Enhance pointer precision") a 1-count packet moves the cursor 0 or 1 pixels depending on a
// hidden remainder, so the single-pixel nudge cannot land exactly.
const XP_BALLISTICS_WORDS: usize = 5;

// A nudge the guest has not applied yet within this wall time is treated as lost and resent.
const NUDGE_IN_FLIGHT_MS: u64 = 250;

/// Detected guest OS kernel cursor structure layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GuestKernelMouseKind {
	SandboXp,
	Win16User,
	WinNt31Gpsi,
	WinNt4User,
	WinNtWin32k,
	WinXpWin32k,
}

/// Physical address and screen dimensions of a detected guest kernel cursor structure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GuestKernelMouseTarget {
	pub kind: GuestKernelMouseKind,
	pub addr: usize,
	pub screen_width: u32,
	pub screen_height: u32,
}

/// Result returned by [`GuestKernelMouseSync::apply`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyncAction {
	/// Guest cursor coordinates were written directly to RAM. Emit a relative nudge `(dx, dy)`
	/// (screen coordinates: +dx right, +dy down) so the guest redraws the cursor and fires
	/// `WM_MOUSEMOVE` at the exact target pixel. When `dx == 0 && dy == 0`, no motion packet
	/// is needed (for example, a nudge is already in flight or the pointer did not move).
	SyncedWithNudge { dx: i32, dy: i32 },
	/// No supported guest kernel cursor structure is present (e.g. DOS or Linux).
	/// Caller should fall back to standard mouse routing.
	Fallback,
}

#[inline]
fn read_i16(ram: &[u8], off: usize) -> i32 {
	i16::from_le_bytes([ram[off], ram[off + 1]]) as i32
}

#[inline]
fn write_i16(ram: &mut [u8], off: usize, val: i32) {
	ram[off..off + 2].copy_from_slice(&(val as i16).to_le_bytes());
}

#[inline]
fn read_i32(ram: &[u8], off: usize) -> i32 {
	i32::from_le_bytes([ram[off], ram[off + 1], ram[off + 2], ram[off + 3]])
}

#[inline]
fn write_i32(ram: &mut [u8], off: usize, val: i32) {
	ram[off..off + 4].copy_from_slice(&val.to_le_bytes());
}

/// Returns true if `ram` contains a valid SandboXP `"XxY\0..."` mouse coordinate buffer at `offset`.
pub fn has_sandboxp_mouse_buffer(ram: &[u8], offset: usize) -> bool {
	let Some(end) = offset.checked_add(SANDBOXP_MOUSE_BUFFER_SIZE) else {
		return false;
	};
	if ram.len() < end {
		return false;
	}
	let mut i = 0;
	let mut x_digits = 0;
	while i < SANDBOXP_MOUSE_BUFFER_SIZE {
		let c = ram[offset + i];
		if c.is_ascii_digit() {
			x_digits += 1;
			i += 1;
		} else {
			break;
		}
	}
	if !(1..=4).contains(&x_digits) || i >= SANDBOXP_MOUSE_BUFFER_SIZE {
		return false;
	}
	if ram[offset + i] != b'x' {
		return false;
	}
	i += 1;
	let mut y_digits = 0;
	while i < SANDBOXP_MOUSE_BUFFER_SIZE {
		let c = ram[offset + i];
		if c.is_ascii_digit() {
			y_digits += 1;
			i += 1;
		} else {
			break;
		}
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

/// Writes clamped `(gx, gy)` into the SandboXP direct-RAM buffer at `SANDBOXP_MOUSE_OFFSET`.
pub fn write_sandboxp_mouse_coords(ram: &mut [u8], gx: i32, gy: i32) -> bool {
	if ram.len() < SANDBOXP_MOUSE_OFFSET + SANDBOXP_MOUSE_BUFFER_SIZE {
		return false;
	}
	let x = gx.clamp(0, 9999);
	let y = gy.clamp(0, 9999);
	let s = format!("{x}x{y}");
	let bytes = s.as_bytes();
	for i in 0..SANDBOXP_MOUSE_BUFFER_SIZE {
		ram[SANDBOXP_MOUSE_OFFSET + i] = if i < bytes.len() { bytes[i] & 0x7f } else { 0 };
	}
	true
}

/// Reads `(x, y)` from the SandboXP direct-RAM buffer at `offset`, if valid.
pub fn read_sandboxp_mouse_coords(ram: &[u8], offset: usize) -> Option<(i32, i32)> {
	if !has_sandboxp_mouse_buffer(ram, offset) {
		return None;
	}
	let slice = &ram[offset..offset + SANDBOXP_MOUSE_BUFFER_SIZE];
	let len = slice.iter().position(|&b| b == 0).unwrap_or(SANDBOXP_MOUSE_BUFFER_SIZE);
	let s = std::str::from_utf8(&slice[..len]).ok()?;
	let (xs, ys) = s.split_once('x')?;
	let x = xs.parse::<i32>().ok()?;
	let y = ys.parse::<i32>().ok()?;
	Some((x, y))
}

fn matches_win16_user_prefix(ram: &[u8], addr: usize) -> bool {
	if addr < WIN16_USER_PREFIX.len() {
		return false;
	}
	let Some(end) = addr.checked_add(16) else {
		return false;
	};
	if end > ram.len() {
		return false;
	}
	ram[addr - WIN16_USER_PREFIX.len()..addr] == WIN16_USER_PREFIX
}

// Strict check requires full-screen rcCursorClip = (0, 0, w, h) for initial detection;
// relaxed check permits an active ClipCursor() sub-rect during ongoing validation.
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
	let x = read_i16(ram, addr);
	let y = read_i16(ram, addr + 2);
	let px = read_i16(ram, addr + 4);
	let py = read_i16(ram, addr + 6);
	if x < -slack || x > w + slack || y < -slack || y > h + slack {
		return false;
	}
	if px < 0 || px > w || py < 0 || py > h {
		return false;
	}
	let clip_l = read_i16(ram, addr + 8);
	let clip_t = read_i16(ram, addr + 10);
	let clip_r = read_i16(ram, addr + 12);
	let clip_b = read_i16(ram, addr + 14);
	if strict_clip {
		clip_l == 0 && clip_t == 0 && clip_r == w && clip_b == h
	} else {
		clip_l >= 0
			&& clip_t >= 0
			&& clip_r <= w
			&& clip_b <= h
			&& clip_r > clip_l
			&& clip_b > clip_t
	}
}

fn validate_winnt_win32k_at(
	ram: &[u8],
	addr: usize,
	w: i32,
	h: i32,
	slack: i32,
	strict_clip: bool,
) -> bool {
	if addr < 16 || (addr & 3) != 0 {
		return false;
	}
	let Some(end) = addr.checked_add(32) else {
		return false;
	};
	if end > ram.len() {
		return false;
	}
	if read_i32(ram, addr + 24) != WIN32K_BITMASK_LO {
		return false;
	}
	if read_i32(ram, addr + 28) != WIN32K_BITMASK_HI {
		return false;
	}
	let clip_r = read_i32(ram, addr - 16);
	let clip_b = read_i32(ram, addr - 12);
	let clip_l = read_i32(ram, addr - 8);
	let clip_t = read_i32(ram, addr - 4);
	if strict_clip {
		if clip_r != w || clip_b != h || clip_l != 0 || clip_t != 0 {
			return false;
		}
	} else if clip_l < 0
		|| clip_t < 0
		|| clip_r > w
		|| clip_b > h
		|| clip_r <= clip_l
		|| clip_b <= clip_t
	{
		return false;
	}
	let x = read_i32(ram, addr);
	let y = read_i32(ram, addr + 4);
	x >= -slack && x <= w + slack && y >= -slack && y <= h + slack
}

fn validate_winxp_win32k_at(
	ram: &[u8],
	addr: usize,
	w: i32,
	h: i32,
	slack: i32,
	strict_clip: bool,
) -> bool {
	if addr < 16 || (addr & 3) != 0 {
		return false;
	}
	let Some(end) = addr.checked_add(56) else {
		return false;
	};
	if end > ram.len() {
		return false;
	}
	// Windows XP win32k!gptCursorAsync layout:
	// -16..-4: four zero dwords
	// +0: x (0 <= x < w), +4: y (0 <= y < h), +8: gtimeCursorAsync (> 0)
	// +12..+28: live flag, queue pointer, and a time stamp and point win32k writes while it
	// processes a move (seen as +20/+24 = 440, 372 and +28 = a time stamp), so not checked
	// +32..+36: two zero dwords
	// +40..+52: grcCursorClip (left, top, right, bottom); full screen (0, 0, w, h) on initial
	// detection, or any valid sub-rect during ongoing validation so ClipCursor() does not drop sync.
	let clip_l = read_i32(ram, addr + 40);
	let clip_t = read_i32(ram, addr + 44);
	let clip_r = read_i32(ram, addr + 48);
	let clip_b = read_i32(ram, addr + 52);
	if strict_clip {
		if clip_l != 0 || clip_t != 0 || clip_r != w || clip_b != h {
			return false;
		}
	} else if clip_l < 0
		|| clip_t < 0
		|| clip_r > w
		|| clip_b > h
		|| clip_r <= clip_l
		|| clip_b <= clip_t
	{
		return false;
	}
	let x = read_i32(ram, addr);
	let y = read_i32(ram, addr + 4);
	if x < -slack || x >= w + slack || y < -slack || y >= h + slack {
		return false;
	}
	if read_i32(ram, addr + 8) == 0 {
		return false;
	}
	for off in [16usize, 12, 8, 4] {
		if read_i32(ram, addr - off) != 0 {
			return false;
		}
	}
	if read_i32(ram, addr + 32) != 0 || read_i32(ram, addr + 36) != 0 {
		return false;
	}
	true
}

fn validate_winnt4_user_at(ram: &[u8], addr: usize, w: i32, h: i32, slack: i32) -> bool {
	if addr < 64 || (addr & 3) != 0 {
		return false;
	}
	let Some(end) = addr.checked_add(12) else {
		return false;
	};
	if end > ram.len() {
		return false;
	}
	let mut hits = 0usize;
	for &(off, value) in WINNT4_USER_SIGNATURE {
		let pos = (addr as isize + off) as usize;
		if read_i32(ram, pos) == value {
			hits += 1;
		}
	}
	if hits < WINNT4_USER_MIN_HITS {
		return false;
	}
	if read_i32(ram, addr + 8) != 0 {
		return false;
	}
	let x = read_i32(ram, addr);
	let y = read_i32(ram, addr + 4);
	x >= -slack && x < w + slack && y >= -slack && y < h + slack
}

fn validate_winnt31_gpsi_at(ram: &[u8], addr: usize, w: i32, h: i32, slack: i32) -> bool {
	if addr < WINNT31_SYSMET_OFFSET || (addr & 3) != 0 {
		return false;
	}
	let Some(end) = addr.checked_add(8) else {
		return false;
	};
	if end > ram.len() {
		return false;
	}
	let sysmet = addr - WINNT31_SYSMET_OFFSET;
	if read_i32(ram, sysmet) != w || read_i32(ram, sysmet + 4) != h {
		return false;
	}
	// SM_CXVSCROLL and SM_CYHSCROLL follow the screen size in aiSysMet.
	let cxv = read_i32(ram, sysmet + 8);
	let cyh = read_i32(ram, sysmet + 12);
	if !(4..=64).contains(&cxv) || !(4..=64).contains(&cyh) {
		return false;
	}
	// aiSysMet[SM_MOUSEPRESENT (19)] is 1 and aiSysMet[SM_CMOUSEBUTTONS (43)], the last of
	// NT 3.1's 44 metrics, is 1..=3. XP's SERVERINFO has the same screen-size and color shape
	// but 90-odd metrics, so these two words keep it from matching.
	if read_i32(ram, sysmet + 19 * 4) != 1 {
		return false;
	}
	let buttons = read_i32(ram, sysmet + 43 * 4);
	if !(1..=3).contains(&buttons) {
		return false;
	}
	// argbSystem[21] COLORREFs fill the 84 bytes in front of ptCursor; a COLORREF has a zero
	// top byte, and real colors mostly exceed 0xffff (NT 3.1 defaults have 12 such entries).
	let mut bright = 0usize;
	let mut pos = addr - WINNT31_COLORS_OFFSET;
	while pos < addr {
		if ram[pos + 3] != 0 {
			return false;
		}
		if read_i32(ram, pos) > 0xffff {
			bright += 1;
		}
		pos += 4;
	}
	if bright < 6 {
		return false;
	}
	let x = read_i32(ram, addr);
	let y = read_i32(ram, addr + 4);
	x >= -slack && x < w + slack && y >= -slack && y < h + slack
}

fn validate_nt_family_at(
	ram: &[u8],
	kind: GuestKernelMouseKind,
	addr: usize,
	w: i32,
	h: i32,
	slack: i32,
	strict_clip: bool,
) -> bool {
	match kind {
		GuestKernelMouseKind::WinNt31Gpsi => validate_winnt31_gpsi_at(ram, addr, w, h, slack),
		GuestKernelMouseKind::WinNt4User => validate_winnt4_user_at(ram, addr, w, h, slack),
		GuestKernelMouseKind::WinNtWin32k => {
			validate_winnt_win32k_at(ram, addr, w, h, slack, strict_clip)
		}
		GuestKernelMouseKind::WinXpWin32k => {
			validate_winxp_win32k_at(ram, addr, w, h, slack, strict_clip)
		}
		GuestKernelMouseKind::SandboXp | GuestKernelMouseKind::Win16User => false,
	}
}

fn scan_win16_user(ram: &[u8], w: i32, h: i32) -> Option<usize> {
	if ram.len() < 26 {
		return None;
	}
	let w_lo = (w & 0xff) as u8;
	let w_hi = ((w >> 8) & 0xff) as u8;
	let h_lo = (h & 0xff) as u8;
	let h_hi = ((h >> 8) & 0xff) as u8;
	let end = (ram.len() - 4).min(64 * 1024 * 1024);
	// Match the (0, 0, w, h) rcCursorClip at addr + 8..+15 first since w_lo/w_hi is selective.
	for clip_r in 22..=end {
		if ram[clip_r] == w_lo
			&& ram[clip_r + 1] == w_hi
			&& ram[clip_r + 2] == h_lo
			&& ram[clip_r + 3] == h_hi
			&& ram[clip_r - 4] == 0
			&& ram[clip_r - 3] == 0
			&& ram[clip_r - 2] == 0
			&& ram[clip_r - 1] == 0
		{
			let addr = clip_r - 12;
			if validate_win16_user_at(ram, addr, w, h, true, 0) {
				return Some(addr);
			}
		}
	}
	None
}

// One pass over RAM as 32-bit words for every NT-family layout. Each layout has a rare trigger
// word (the bitmask table, 300000 or 1000,1000, the w,h pair) checked before the full validator.
fn scan_nt_family(ram: &[u8], w: i32, h: i32) -> Option<(GuestKernelMouseKind, usize)> {
	if ram.len() < 512 {
		return None;
	}
	let num_words = ram.len() >> 2;
	if num_words <= 96 {
		return None;
	}
	let limit = num_words - 16;
	for idx in 80..limit {
		let v = read_i32(ram, idx << 2);
		if v == WIN32K_BITMASK_LO {
			if read_i32(ram, (idx + 1) << 2) == WIN32K_BITMASK_HI {
				let addr = (idx - 6) << 2;
				if validate_winnt_win32k_at(ram, addr, w, h, 0, true) {
					return Some((GuestKernelMouseKind::WinNtWin32k, addr));
				}
			}
		} else if v == 300_000 {
			let addr = (idx + 2) << 2;
			if validate_winnt4_user_at(ram, addr, w, h, 0) {
				return Some((GuestKernelMouseKind::WinNt4User, addr));
			}
		} else if v == 1000 {
			if read_i32(ram, (idx + 1) << 2) == 1000 {
				let addr = (idx + 10) << 2;
				if validate_winnt4_user_at(ram, addr, w, h, 0) {
					return Some((GuestKernelMouseKind::WinNt4User, addr));
				}
			}
		} else if v == w && read_i32(ram, (idx + 1) << 2) == h {
			let xp_addr = (idx - 12) << 2;
			if read_i32(ram, (idx - 1) << 2) == 0
				&& read_i32(ram, (idx - 2) << 2) == 0
				&& validate_winxp_win32k_at(ram, xp_addr, w, h, 0, true)
			{
				return Some((GuestKernelMouseKind::WinXpWin32k, xp_addr));
			}
			let nt31_addr = (idx << 2) + WINNT31_SYSMET_OFFSET;
			if validate_winnt31_gpsi_at(ram, nt31_addr, w, h, 0) {
				return Some((GuestKernelMouseKind::WinNt31Gpsi, nt31_addr));
			}
		}
	}
	None
}

/// Scans guest physical RAM for a known Windows kernel cursor structure.
///
/// Checks O(1) known snapshot offsets first (including Win16/9x, NT 3.1/3.51/4.0, Win2K, and
/// XP SP3 `0x041d3a38`), then falls back to a full RAM scan unless `ram.len() > 512 MiB` and
/// `allow_large_scan` is false.
pub fn detect_guest_kernel_mouse(
	ram: &[u8],
	screen_w: u32,
	screen_h: u32,
	allow_large_scan: bool,
) -> Option<GuestKernelMouseTarget> {
	if has_sandboxp_mouse_buffer(ram, SANDBOXP_MOUSE_OFFSET) {
		return Some(GuestKernelMouseTarget {
			kind: GuestKernelMouseKind::SandboXp,
			addr: SANDBOXP_MOUSE_OFFSET,
			screen_width: screen_w,
			screen_height: screen_h,
		});
	}

	if !(160..=4096).contains(&screen_w) || !(100..=4096).contains(&screen_h) {
		return None;
	}
	let w = screen_w as i32;
	let h = screen_h as i32;

	let found = |kind: GuestKernelMouseKind, addr: usize| GuestKernelMouseTarget {
		kind,
		addr,
		screen_width: screen_w,
		screen_height: screen_h,
	};

	// Fast O(1) check against known snapshot offsets before scanning full RAM.
	for &off in KNOWN_WIN16_USER_OFFSETS {
		if validate_win16_user_at(ram, off, w, h, true, 0) {
			return Some(found(GuestKernelMouseKind::Win16User, off));
		}
	}
	const KNOWN_NT: &[(GuestKernelMouseKind, &[usize])] = &[
		(GuestKernelMouseKind::WinNt31Gpsi, KNOWN_WINNT31_GPSI_OFFSETS),
		(GuestKernelMouseKind::WinNt4User, KNOWN_WINNT4_USER_OFFSETS),
		(GuestKernelMouseKind::WinNtWin32k, KNOWN_WINNT_WIN32K_OFFSETS),
		(GuestKernelMouseKind::WinXpWin32k, KNOWN_WINXP_WIN32K_OFFSETS),
	];
	for &(kind, offsets) in KNOWN_NT {
		for &off in offsets {
			if validate_nt_family_at(ram, kind, off, w, h, 0, true) {
				return Some(found(kind, off));
			}
		}
	}

	#[cfg(target_arch = "wasm32")]
	if !allow_large_scan {
		return None;
	}
	if ram.len() > LARGE_RAM_BYTES && !allow_large_scan {
		return None;
	}

	if ram.len() <= 256 * 1024 * 1024
		&& let Some(addr) = scan_win16_user(ram, w, h)
	{
		return Some(found(GuestKernelMouseKind::Win16User, addr));
	}

	scan_nt_family(ram, w, h).map(|(kind, addr)| found(kind, addr))
}

/// `win32k!CalculateMouseSensitivity`: converts XP slider position `1..=20` to an 8.8 fixed-point gain.
pub fn xp_mouse_sensitivity_factor(sensitivity: i32) -> i32 {
	if sensitivity <= 2 {
		(sensitivity * 256) / 32
	} else if sensitivity <= 10 {
		((sensitivity - 2) * 256) / 8
	} else {
		((sensitivity - 6) * 256) / 4
	}
}

/// Returns true if `ram[off..off + 20]` matches a Windows XP win32k pointer ballistics block.
pub fn is_xp_ballistics_block(ram: &[u8], off: usize) -> bool {
	if (off & 3) != 0 {
		return false;
	}
	let Some(end) = off.checked_add(XP_BALLISTICS_WORDS * 4) else {
		return false;
	};
	if end > ram.len() {
		return false;
	}
	let speed = read_i32(ram, off);
	let t1 = read_i32(ram, off + 4);
	let t2 = read_i32(ram, off + 8);
	let factor = read_i32(ram, off + 12);
	let sens = read_i32(ram, off + 16);
	if !(0..=2).contains(&speed) {
		return false;
	}
	if !(2..=20).contains(&t1) || t2 <= t1 || t2 > 40 {
		return false;
	}
	// Slider positions 1 and 2 are left out: (0|2, 3, 8, 16, 2) shaped words are common in XP RAM.
	if !(3..=20).contains(&sens) {
		return false;
	}
	if factor != xp_mouse_sensitivity_factor(sens) {
		return false;
	}
	// speed 0 is only accepted in the shape linearize_xp_ballistics_blocks leaves behind (restored snapshot).
	speed != 0 || (factor == 256 && sens == 10)
}

/// Finds up to 8 copies of the XP pointer ballistics block in RAM (win32k keeps both the
/// pristine image page and the live session page).
pub fn find_xp_ballistics_blocks(ram: &[u8]) -> Vec<usize> {
	let mut out = Vec::new();
	for &off in KNOWN_WINXP_BALLISTICS_OFFSETS {
		if is_xp_ballistics_block(ram, off) {
			out.push(off);
		}
	}
	if !out.is_empty() {
		return out;
	}
	// Avoid stalling the first pointer event on wasm32 with a synchronous full-RAM scan (>200 ms on winxp).
	#[cfg(target_arch = "wasm32")]
	{
		return out;
	}
	#[cfg(not(target_arch = "wasm32"))]
	{
	let num_words = ram.len() >> 2;
	if num_words < 5 {
		return out;
	}
	for idx in 3..num_words - 1 {
		let factor = read_i32(ram, idx << 2);
		if !(32..=896).contains(&factor) || (factor & 7) != 0 {
			continue;
		}
		let sens = read_i32(ram, (idx + 1) << 2);
		if !(3..=20).contains(&sens) || factor != xp_mouse_sensitivity_factor(sens) {
			continue;
		}
		let off = (idx - 3) << 2;
		if is_xp_ballistics_block(ram, off) {
			out.push(off);
			if out.len() >= 8 {
				break;
			}
		}
	}
	out
	}
}

/// Flattens Windows XP pointer acceleration blocks in RAM to a 1:1 count-to-pixel mapping
/// (`gMouseSpeed = 0`, `gMouseSensitivityFactor = 256`, `gMouseSensitivity = 10`).
/// Returns true when `blocks` is non-empty and every block is valid and linearized.
pub fn linearize_xp_ballistics_blocks(ram: &mut [u8], blocks: &[usize]) -> bool {
	let mut ok = !blocks.is_empty();
	for &off in blocks {
		if !is_xp_ballistics_block(ram, off) {
			ok = false;
			continue;
		}
		write_i32(ram, off, 0);
		write_i32(ram, off + 12, 256);
		write_i32(ram, off + 16, 10);
	}
	ok
}

/// Returns true if a guest title, snapshot name, or extension tag identifies Windows CE.
pub fn is_wince_guest_label(label: &str) -> bool {
	let lower = label.to_ascii_lowercase();
	lower.contains("wince") || lower.contains("windows ce") || lower.contains("embedded compact")
}

/// Stateful direct-RAM mouse synchronizer for Windows 1.0 through Windows XP.
#[derive(Clone, Debug)]
pub struct GuestKernelMouseSync {
	target: Option<GuestKernelMouseTarget>,
	last_scan_ms: Option<u64>,
	last_scan_width: u32,
	last_scan_height: u32,
	failed_scans: u32,
	last_x: Option<i32>,
	last_y: Option<i32>,
	pending_nudge_x: i32,
	pending_nudge_ms: Option<u64>,
	pending_pre_x: i32,
	pending_pre_y: i32,
	xp_ballistics: Option<Vec<usize>>,
	xp_linear: bool,
	scan_interval_ms: u64,
	skip_full_scan: bool,
	disabled: bool,
	#[cfg(not(target_arch = "wasm32"))]
	clock_epoch: Option<Instant>,
	#[cfg(target_arch = "wasm32")]
	wasm_clock_ms: u64,
}

impl Default for GuestKernelMouseSync {
	fn default() -> Self {
		Self::new()
	}
}

impl GuestKernelMouseSync {
	/// Creates a new synchronizer with the default 500 ms scan backoff base interval.
	pub fn new() -> Self {
		Self::with_scan_interval_ms(DEFAULT_SCAN_INTERVAL_MS)
	}

	/// Creates a new synchronizer with a custom base scan interval in milliseconds.
	pub fn with_scan_interval_ms(scan_interval_ms: u64) -> Self {
		Self {
			target: None,
			last_scan_ms: None,
			last_scan_width: 0,
			last_scan_height: 0,
			failed_scans: 0,
			last_x: None,
			last_y: None,
			pending_nudge_x: 0,
			pending_nudge_ms: None,
			pending_pre_x: 0,
			pending_pre_y: 0,
			xp_ballistics: None,
			xp_linear: false,
			scan_interval_ms,
			skip_full_scan: false,
			disabled: false,
			#[cfg(not(target_arch = "wasm32"))]
			clock_epoch: None,
			#[cfg(target_arch = "wasm32")]
			wasm_clock_ms: 0,
		}
	}

	/// Resets all cached detection, in-flight nudge, and XP ballistics state.
	/// Call on VM reset, display mode change, or snapshot restore.
	pub fn reset(&mut self) {
		self.target = None;
		self.last_scan_ms = None;
		self.last_scan_width = 0;
		self.last_scan_height = 0;
		self.failed_scans = 0;
		self.last_x = None;
		self.last_y = None;
		self.pending_nudge_x = 0;
		self.pending_nudge_ms = None;
		self.pending_pre_x = 0;
		self.pending_pre_y = 0;
		self.xp_ballistics = None;
		self.xp_linear = false;
	}

	/// Configures whether full RAM signature scans are skipped (O(1) known-offset checks still run).
	pub fn set_skip_full_scan(&mut self, skip: bool) {
		self.skip_full_scan = skip;
	}

	/// Disables detection completely for unsupported guests such as Windows CE.
	pub fn set_disabled(&mut self, disabled: bool) {
		self.disabled = disabled;
		if disabled {
			self.target = None;
		}
	}

	/// Configures WinCE skipping from a guest title, snapshot path, or extension label.
	pub fn set_guest_label(&mut self, label: &str) {
		if is_wince_guest_label(label) {
			self.set_disabled(true);
		}
	}

	/// Returns the currently tracked guest kernel mouse target, if any.
	pub fn target(&self) -> Option<GuestKernelMouseTarget> {
		self.target
	}

	/// Returns true when a guest kernel cursor structure is currently tracked.
	pub fn is_active(&self) -> bool {
		self.target.is_some()
	}

	/// Returns true once Windows XP pointer acceleration has been linearized in guest RAM.
	pub fn is_xp_ballistics_linear(&self) -> bool {
		self.xp_linear
	}

	fn now_ms(&mut self) -> u64 {
		#[cfg(not(target_arch = "wasm32"))]
		{
			let epoch = *self.clock_epoch.get_or_insert_with(Instant::now);
			epoch.elapsed().as_millis() as u64
		}
		#[cfg(target_arch = "wasm32")]
		{
			self.wasm_clock_ms
		}
	}

	/// Advances the fallback clock used on `wasm32` when callers use `detect`/`apply` instead of
	/// `detect_at`/`apply_at`.
	#[cfg(target_arch = "wasm32")]
	pub fn set_clock_ms(&mut self, now_ms: u64) {
		self.wasm_clock_ms = now_ms;
	}

	fn validate_target(ram: &[u8], target: GuestKernelMouseTarget, w: i32, h: i32) -> bool {
		match target.kind {
			GuestKernelMouseKind::SandboXp => has_sandboxp_mouse_buffer(ram, target.addr),
			// slack 1: a nudge in flight toward x = 0 or x = w - 1 leaves the pre-offset one
			// pixel outside the screen until the guest applies it and clips.
			GuestKernelMouseKind::Win16User => {
				validate_win16_user_at(ram, target.addr, w, h, false, 1)
			}
			_ => validate_nt_family_at(ram, target.kind, target.addr, w, h, 1, false),
		}
	}

	/// Scans guest RAM for a Win16 `USER.EXE ptCursor` or WinNT `win32k.sys gptCursorAsync`
	/// structure using the internal monotonic clock, with exponential backoff and > 512 MiB
	/// large-RAM protection (known offsets only on > 512 MiB; `apply()` enables full large scan).
	pub fn detect(&mut self, ram: &[u8], screen_w: u32, screen_h: u32) -> bool {
		if self.disabled {
			return false;
		}
		let now_ms = self.now_ms();
		let prev_scan_ms = self.last_scan_ms;
		let found = self.detect_at(ram, screen_w, screen_h, now_ms, false, false);
		if self.last_scan_ms != prev_scan_ms {
			// Stamp completion time so a slow full-RAM scan never immediately re-triggers next frame.
			self.last_scan_ms = Some(self.now_ms());
		}
		found
	}

	/// Deterministic-clock variant of [`Self::detect`] with explicit `force_scan` and
	/// `allow_large_scan` controls (usable on both native and `wasm32` targets).
	pub fn detect_at(
		&mut self,
		ram: &[u8],
		screen_w: u32,
		screen_h: u32,
		now_ms: u64,
		force_scan: bool,
		allow_large_scan: bool,
	) -> bool {
		if self.disabled {
			return false;
		}
		let w = screen_w as i32;
		let h = screen_h as i32;

		if let Some(mut target) = self.target {
			if Self::validate_target(ram, target, w, h) {
				target.screen_width = screen_w;
				target.screen_height = screen_h;
				self.target = Some(target);
				return true;
			}
			// Cached location no longer matches (reboot, mode change, or relocation).
			self.target = None;
			self.pending_nudge_x = 0;
			self.pending_nudge_ms = None;
			self.xp_ballistics = None;
			self.xp_linear = false;
		}

		// SandboXP check is O(1) so always run it immediately even between full scans.
		if has_sandboxp_mouse_buffer(ram, SANDBOXP_MOUSE_OFFSET) {
			self.target = Some(GuestKernelMouseTarget {
				kind: GuestKernelMouseKind::SandboXp,
				addr: SANDBOXP_MOUSE_OFFSET,
				screen_width: screen_w,
				screen_height: screen_h,
			});
			return true;
		}

		let large = ram.len() > LARGE_RAM_BYTES;
		let size_changed = screen_w != self.last_scan_width || screen_h != self.last_scan_height;

		// Each failed full scan doubles the wait (500 ms up to 4 s, 16 s above 512 MiB) so a
		// guest without a known cursor layout does not stall; a screen size change rescans at once.
		let cap = if large { MAX_SCAN_INTERVAL_LARGE_MS } else { MAX_SCAN_INTERVAL_MS };
		let shift = self.failed_scans.min(8);
		let interval = self.scan_interval_ms.saturating_mul(1u64 << shift).min(cap);
		if !force_scan
			&& !size_changed
			&& let Some(last) = self.last_scan_ms
			&& now_ms.saturating_sub(last) < interval
		{
			return false;
		}

		// After LARGE_SCAN_ATTEMPTS misses on a > 512 MiB guest, only a screen size change
		// (or force_scan) triggers another full scan.
		if large && !force_scan && !size_changed && self.failed_scans >= LARGE_SCAN_ATTEMPTS {
			return false;
		}

		#[cfg(target_arch = "wasm32")]
		let skip_full = !allow_large_scan && !force_scan;
		#[cfg(not(target_arch = "wasm32"))]
		let skip_full = false;
		if skip_full || (large && !allow_large_scan && !force_scan) || (self.skip_full_scan && !force_scan) {
			// Known offsets only; avoid full RAM scans when disabled or on > 512 MiB passive polls.
			self.target = detect_guest_kernel_mouse(ram, screen_w, screen_h, false);
			return self.target.is_some();
		}

		self.target = detect_guest_kernel_mouse(ram, screen_w, screen_h, true);
		self.last_scan_ms = Some(now_ms);
		self.last_scan_width = screen_w;
		self.last_scan_height = screen_h;
		if self.target.is_some() {
			self.failed_scans = 0;
			true
		} else {
			self.failed_scans = self.failed_scans.saturating_add(1);
			false
		}
	}

	/// Reads the current cursor position `(x, y)` from the detected guest kernel struct.
	pub fn read_cursor(&self, ram: &[u8]) -> Option<(i32, i32)> {
		let target = self.target?;
		match target.kind {
			GuestKernelMouseKind::SandboXp => read_sandboxp_mouse_coords(ram, target.addr),
			GuestKernelMouseKind::Win16User => {
				if target.addr + 4 > ram.len() {
					return None;
				}
				Some((read_i16(ram, target.addr), read_i16(ram, target.addr + 2)))
			}
			_ => {
				if target.addr + 8 > ram.len() {
					return None;
				}
				Some((read_i32(ram, target.addr), read_i32(ram, target.addr + 4)))
			}
		}
	}

	fn write_kernel_xy(ram: &mut [u8], target: GuestKernelMouseTarget, x: i32, y: i32) {
		match target.kind {
			GuestKernelMouseKind::SandboXp => {}
			GuestKernelMouseKind::Win16User => {
				if target.addr + 8 <= ram.len() {
					write_i16(ram, target.addr, x);
					write_i16(ram, target.addr + 2, y);
					let px = x.clamp(0, target.screen_width as i32);
					let py = y.clamp(0, target.screen_height as i32);
					write_i16(ram, target.addr + 4, px);
					write_i16(ram, target.addr + 6, py);
				}
			}
			_ => {
				if target.addr + 8 <= ram.len() {
					write_i32(ram, target.addr, x);
					write_i32(ram, target.addr + 4, y);
				}
			}
		}
	}

	/// Locates the Windows XP win32k pointer ballistics block(s) in RAM (once per target) and
	/// flattens them to 1:1 linear motion (`gMouseSpeed = 0`, `gMouseSensitivityFactor = 256`,
	/// `gMouseSensitivity = 10`) so 1-count PS/2 nudges move exactly 1 pixel.
	pub fn linearize_xp_ballistics(&mut self, ram: &mut [u8]) -> bool {
		let blocks = self.xp_ballistics.get_or_insert_with(|| find_xp_ballistics_blocks(ram));
		let mut linear = !blocks.is_empty();
		for &off in blocks.iter() {
			if off + 16 > ram.len() || read_i32(ram, off) != 0 || read_i32(ram, off + 12) != 256 {
				linear = false;
				break;
			}
		}
		if !linear && !blocks.is_empty() {
			linear = linearize_xp_ballistics_blocks(ram, blocks);
		}
		self.xp_linear = linear;
		linear
	}

	/// Synchronizes the guest kernel cursor to `(target_x, target_y)` in guest pixels.
	///
	/// Writes `target - nudge` directly to guest RAM and returns
	/// `SyncAction::SyncedWithNudge { dx, dy }` so the caller can emit a single 1-count PS/2
	/// (or VMMouse relative) nudge without double-nudge overshoot. Returns `SyncAction::Fallback`
	/// when no supported Windows cursor struct is detected.
	pub fn apply(
		&mut self,
		ram: &mut [u8],
		target_x: i32,
		target_y: i32,
		screen_w: u32,
		screen_h: u32,
	) -> SyncAction {
		let now_ms = self.now_ms();
		self.apply_at(ram, target_x, target_y, screen_w, screen_h, now_ms)
	}

	/// Deterministic-clock variant of [`Self::apply`] (usable on both native and `wasm32` targets).
	pub fn apply_at(
		&mut self,
		ram: &mut [u8],
		target_x: i32,
		target_y: i32,
		screen_w: u32,
		screen_h: u32,
		now_ms: u64,
	) -> SyncAction {
		let w = screen_w.max(1);
		let h = screen_h.max(1);

		#[cfg(target_arch = "wasm32")]
		let allow_full = false;
		#[cfg(not(target_arch = "wasm32"))]
		let allow_full = true;
		if !self.detect_at(ram, w, h, now_ms, false, allow_full) {
			return SyncAction::Fallback;
		}
		let Some(target) = self.target else {
			return SyncAction::Fallback;
		};

		let tx = target_x.clamp(0, (w - 1) as i32);
		let ty = target_y.clamp(0, (h - 1) as i32);

		if target.kind == GuestKernelMouseKind::SandboXp {
			write_sandboxp_mouse_coords(ram, tx, ty);
			self.last_x = Some(tx);
			self.last_y = Some(ty);
			return SyncAction::SyncedWithNudge { dx: 0, dy: 0 };
		}

		// With XP acceleration still nonlinear a 1-count nudge moves 0 or 1 pixels, so exact-write
		// stays as the fallback until ballistics are linearized.
		let xp_exact_write = target.kind == GuestKernelMouseKind::WinXpWin32k
			&& !self.linearize_xp_ballistics(ram);

		let cur = self.read_cursor(ram);
		// A nudge is in flight from the moment it is queued until the guest's move handler has
		// added it to the pre-offset position. The 8042 queue empties when the ISR reads the
		// packet, well before the raw input thread applies it, so the RAM position is the only
		// reliable signal; sending a second nudge in that window overshoots by one pixel.
		let in_flight = self.pending_nudge_x != 0
			&& !xp_exact_write
			&& cur == Some((self.pending_pre_x, self.pending_pre_y))
			&& self
				.pending_nudge_ms
				.is_some_and(|t| now_ms.saturating_sub(t) < NUDGE_IN_FLIGHT_MS);

		let moved = self.last_x != Some(tx) || self.last_y != Some(ty);
		if !moved {
			if !in_flight && cur != Some((tx, ty)) {
				Self::write_kernel_xy(ram, target, tx, ty);
				self.pending_nudge_x = 0;
				self.pending_nudge_ms = None;
			}
			return SyncAction::SyncedWithNudge { dx: 0, dy: 0 };
		}

		// Pre-offset the kernel cursor by -nudge_x and emit a single-count nudge_x packet: the
		// guest's own move handler lands on (tx, ty), redraws the cursor and fires WM_MOUSEMOVE.
		// A nudge already in flight keeps its direction so it still lands on the new target.
		let nudge_x = if in_flight {
			self.pending_nudge_x
		} else if tx > 0 {
			1
		} else {
			-1
		};
		let pre_x = if xp_exact_write { tx } else { tx - nudge_x };

		Self::write_kernel_xy(ram, target, pre_x, ty);
		self.pending_pre_x = pre_x;
		self.pending_pre_y = ty;
		self.last_x = Some(tx);
		self.last_y = Some(ty);

		if in_flight {
			SyncAction::SyncedWithNudge { dx: 0, dy: 0 }
		} else {
			self.pending_nudge_x = nudge_x;
			self.pending_nudge_ms = Some(now_ms);
			SyncAction::SyncedWithNudge { dx: nudge_x, dy: 0 }
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn write_win16_user_fixture(ram: &mut [u8], addr: usize, x: i32, y: i32, w: i32, h: i32) {
		ram[addr - WIN16_USER_PREFIX.len()..addr].copy_from_slice(&WIN16_USER_PREFIX);
		write_i16(ram, addr, x);
		write_i16(ram, addr + 2, y);
		write_i16(ram, addr + 4, x);
		write_i16(ram, addr + 6, y);
		write_i16(ram, addr + 8, 0);
		write_i16(ram, addr + 10, 0);
		write_i16(ram, addr + 12, w);
		write_i16(ram, addr + 14, h);
	}

	fn write_winnt4_user_fixture(ram: &mut [u8], addr: usize, x: i32, y: i32) {
		for &(off, val) in WINNT4_USER_SIGNATURE {
			write_i32(ram, (addr as isize + off) as usize, val);
		}
		write_i32(ram, addr, x);
		write_i32(ram, addr + 4, y);
		write_i32(ram, addr + 8, 0);
	}

	fn write_win2k_win32k_fixture(ram: &mut [u8], addr: usize, x: i32, y: i32, w: i32, h: i32) {
		write_i32(ram, addr - 16, w);
		write_i32(ram, addr - 12, h);
		write_i32(ram, addr - 8, 0);
		write_i32(ram, addr - 4, 0);
		write_i32(ram, addr, x);
		write_i32(ram, addr + 4, y);
		write_i32(ram, addr + 24, WIN32K_BITMASK_LO);
		write_i32(ram, addr + 28, WIN32K_BITMASK_HI);
	}

	fn write_winxp_win32k_fixture(ram: &mut [u8], addr: usize, x: i32, y: i32, w: i32, h: i32) {
		for off in [16usize, 12, 8, 4] {
			write_i32(ram, addr - off, 0);
		}
		write_i32(ram, addr, x);
		write_i32(ram, addr + 4, y);
		write_i32(ram, addr + 8, 123_456); // gtimeCursorAsync > 0
		write_i32(ram, addr + 32, 0);
		write_i32(ram, addr + 36, 0);
		write_i32(ram, addr + 40, 0);
		write_i32(ram, addr + 44, 0);
		write_i32(ram, addr + 48, w);
		write_i32(ram, addr + 52, h);
	}

	fn write_xp_ballistics_fixture(ram: &mut [u8], off: usize, speed: i32, t1: i32, t2: i32, sens: i32) {
		write_i32(ram, off, speed);
		write_i32(ram, off + 4, t1);
		write_i32(ram, off + 8, t2);
		write_i32(ram, off + 12, xp_mouse_sensitivity_factor(sens));
		write_i32(ram, off + 16, sens);
	}

	fn write_winnt31_gpsi_fixture(ram: &mut [u8], addr: usize, x: i32, y: i32, w: i32, h: i32) {
		let sysmet = addr - WINNT31_SYSMET_OFFSET;
		write_i32(ram, sysmet, w);
		write_i32(ram, sysmet + 4, h);
		write_i32(ram, sysmet + 8, 16);
		write_i32(ram, sysmet + 12, 16);
		write_i32(ram, sysmet + 19 * 4, 1);
		write_i32(ram, sysmet + 43 * 4, 2);
		for i in 0..21 {
			let color = if i < 12 { 0x00c0_c0c0 } else { 0x0000_0000 };
			write_i32(ram, addr - WINNT31_COLORS_OFFSET + i * 4, color);
		}
		write_i32(ram, addr, x);
		write_i32(ram, addr + 4, y);
	}

	#[test]
	fn win16_user_detect_sync_clipcursor_and_inflight_no_overshoot() {
		let mut ram = vec![0u8; 512 * 1024];
		let addr = 0x0004_5737; // Windows 3.1 known offset
		write_win16_user_fixture(&mut ram, addr, 100, 100, 640, 480);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 640, 480));
		assert_eq!(sync.target().map(|t| (t.kind, t.addr)), Some((GuestKernelMouseKind::Win16User, addr)));

		// First move writes pre-offset (299, 200) and returns +1 nudge so guest lands on (300, 200).
		assert_eq!(
			sync.apply_at(&mut ram, 300, 200, 640, 480, 1000),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert_eq!(sync.read_cursor(&ram), Some((299, 200)));

		// While the nudge is still in flight (guest has not added +1 yet), another host move
		// updates pre-offset to (349, 210) and suppresses a second nudge to avoid +2 overshoot.
		assert_eq!(
			sync.apply_at(&mut ram, 350, 210, 640, 480, 1020),
			SyncAction::SyncedWithNudge { dx: 0, dy: 0 }
		);
		assert_eq!(sync.read_cursor(&ram), Some((349, 210)));

		// Simulate guest applying the +1 nudge: cursor lands on exact target (350, 210).
		write_i16(&mut ram, addr, 350);

		// Simulate ClipCursor() restricting rcCursorClip to a sub-rect (50, 50, 500, 400).
		write_i16(&mut ram, addr + 8, 50);
		write_i16(&mut ram, addr + 10, 50);
		write_i16(&mut ram, addr + 12, 500);
		write_i16(&mut ram, addr + 14, 400);

		// Ongoing validation must tolerate the ClipCursor() sub-rect and keep syncing.
		assert_eq!(
			sync.apply_at(&mut ram, 0, 120, 640, 480, 1040),
			SyncAction::SyncedWithNudge { dx: -1, dy: 0 }
		);
		// At x == 0, nudge is -1 and pre_x is +1 (so 1 + (-1) == 0).
		assert_eq!(sync.read_cursor(&ram), Some((1, 120)));
	}

	#[test]
	fn win16_user_full_scan_relocated() {
		let mut ram = vec![0u8; 256 * 1024];
		let addr = 0x0001_2345; // Not in KNOWN_WIN16_USER_OFFSETS
		write_win16_user_fixture(&mut ram, addr, 320, 240, 800, 600);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 800, 600));
		assert_eq!(sync.target().map(|t| (t.kind, t.addr)), Some((GuestKernelMouseKind::Win16User, addr)));
	}

	#[test]
	fn winnt31_gpsi_detect_and_sync() {
		let mut ram = vec![0u8; 64 * 1024];
		let addr = 0x0000_4000;
		write_winnt31_gpsi_fixture(&mut ram, addr, 200, 150, 640, 480);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 640, 480));
		assert_eq!(sync.target().map(|t| (t.kind, t.addr)), Some((GuestKernelMouseKind::WinNt31Gpsi, addr)));
		assert_eq!(
			sync.apply_at(&mut ram, 400, 300, 640, 480, 100),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert_eq!(sync.read_cursor(&ram), Some((399, 300)));
	}

	#[test]
	fn winnt4_user_detect_with_single_mismatch_and_sync() {
		let mut ram = vec![0u8; 64 * 1024];
		let addr = 0x0000_2400;
		write_winnt4_user_fixture(&mut ram, addr, 120, 90);
		// Change double-click time (-32) from 500 to 650: 5 of 6 words still match.
		write_i32(&mut ram, addr - 32, 650);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 800, 600));
		assert_eq!(sync.target().map(|t| (t.kind, t.addr)), Some((GuestKernelMouseKind::WinNt4User, addr)));
		assert_eq!(
			sync.apply_at(&mut ram, 512, 384, 800, 600, 200),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert_eq!(sync.read_cursor(&ram), Some((511, 384)));
	}

	#[test]
	fn win2k_win32k_detect_and_clipcursor_subrect_tolerance() {
		let mut ram = vec![0u8; 64 * 1024];
		let addr = 0x0000_3000;
		write_win2k_win32k_fixture(&mut ram, addr, 100, 200, 1024, 768);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 1024, 768));
		assert_eq!(
			sync.target().map(|t| (t.kind, t.addr)),
			Some((GuestKernelMouseKind::WinNtWin32k, addr))
		);

		// Narrow grcCursorClip to a sub-rect via ClipCursor().
		write_i32(&mut ram, addr - 16, 600); // clip_r
		write_i32(&mut ram, addr - 12, 500); // clip_b
		write_i32(&mut ram, addr - 8, 100);  // clip_l
		write_i32(&mut ram, addr - 4, 80);   // clip_t

		// Must stay locked and sync cleanly without dropping to Fallback.
		assert_eq!(
			sync.apply_at(&mut ram, 450, 320, 1024, 768, 300),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert_eq!(sync.read_cursor(&ram), Some((449, 320)));
	}

	#[test]
	fn winxp_win32k_detect_ballistics_linearization_and_clipcursor() {
		let mut ram = vec![0u8; 64 * 1024];
		let cursor_addr = 0x0000_3a38;
		let ballistics_addr = 0x0000_5000;
		write_winxp_win32k_fixture(&mut ram, cursor_addr, 320, 240, 1024, 768);
		// Default XP SP3 ballistics: speed=1 ("Enhance pointer precision"), t1=6, t2=10, sens=10 (factor=256).
		write_xp_ballistics_fixture(&mut ram, ballistics_addr, 1, 6, 10, 10);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 1024, 768));
		assert_eq!(
			sync.target().map(|t| (t.kind, t.addr)),
			Some((GuestKernelMouseKind::WinXpWin32k, cursor_addr))
		);
		assert!(!sync.is_xp_ballistics_linear());

		// apply() automatically linearizes XP ballistics in RAM and uses exact pre-offset + 1-count nudge.
		assert_eq!(
			sync.apply_at(&mut ram, 600, 400, 1024, 768, 500),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert!(sync.is_xp_ballistics_linear());
		assert_eq!(read_i32(&ram, ballistics_addr), 0); // gMouseSpeed = 0
		assert_eq!(read_i32(&ram, ballistics_addr + 12), 256); // gMouseSensitivityFactor = 256
		assert_eq!(read_i32(&ram, ballistics_addr + 16), 10); // gMouseSensitivity = 10
		assert_eq!(sync.read_cursor(&ram), Some((599, 400)));

		// Simulate guest applying the nudge, then ClipCursor() restricting grcCursorClip.
		write_i32(&mut ram, cursor_addr, 600);
		write_i32(&mut ram, cursor_addr + 40, 10);
		write_i32(&mut ram, cursor_addr + 44, 20);
		write_i32(&mut ram, cursor_addr + 48, 800);
		write_i32(&mut ram, cursor_addr + 52, 600);

		assert_eq!(
			sync.apply_at(&mut ram, 700, 500, 1024, 768, 550),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert_eq!(sync.read_cursor(&ram), Some((699, 500)));
	}

	#[test]
	fn winxp_without_ballistics_block_falls_back_to_exact_write() {
		let mut ram = vec![0u8; 64 * 1024];
		let cursor_addr = 0x0000_3a38;
		write_winxp_win32k_fixture(&mut ram, cursor_addr, 100, 100, 800, 600);

		let mut sync = GuestKernelMouseSync::new();
		assert!(sync.detect(&ram, 800, 600));
		assert_eq!(
			sync.apply_at(&mut ram, 420, 310, 800, 600, 100),
			SyncAction::SyncedWithNudge { dx: 1, dy: 0 }
		);
		assert!(!sync.is_xp_ballistics_linear());
		// Without linearized ballistics, exact-write writes target directly instead of target - 1.
		assert_eq!(sync.read_cursor(&ram), Some((420, 310)));
	}

	#[test]
	fn winxp_known_ballistics_offsets_fast_path_and_linearize() {
		let mut ram = vec![0u8; 0x0429_0000];
		for &off in KNOWN_WINXP_BALLISTICS_OFFSETS {
			write_xp_ballistics_fixture(&mut ram, off, 1, 6, 10, 10);
		}
		// Unlisted block must not be scanned when the known offsets already match.
		let extra_addr = 0x0000_5000;
		write_xp_ballistics_fixture(&mut ram, extra_addr, 1, 6, 10, 10);

		let found = find_xp_ballistics_blocks(&ram);
		assert_eq!(found, KNOWN_WINXP_BALLISTICS_OFFSETS);
		assert!(linearize_xp_ballistics_blocks(&mut ram, &found));
		for &off in KNOWN_WINXP_BALLISTICS_OFFSETS {
			assert_eq!(read_i32(&ram, off), 0);
			assert_eq!(read_i32(&ram, off + 12), 256);
			assert_eq!(read_i32(&ram, off + 16), 10);
		}
		assert_eq!(read_i32(&ram, extra_addr), 1);
	}

	#[test]
	fn dos_and_noise_ram_rejected_as_fallback() {
		// 1. Zeroed DOS conventional memory (640 KiB)
		let mut dos_ram = vec![0u8; 640 * 1024];
		// Put plausible BIOS/DOS values and screen dimensions in RAM without full kernel signatures.
		write_i16(&mut dos_ram, 0x400, 640);
		write_i16(&mut dos_ram, 0x402, 480);
		write_i32(&mut dos_ram, 0x1000, 640);
		write_i32(&mut dos_ram, 0x1004, 480);

		let mut sync = GuestKernelMouseSync::new();
		assert!(!sync.detect(&dos_ram, 640, 480));
		assert_eq!(sync.apply_at(&mut dos_ram, 320, 240, 640, 480, 100), SyncAction::Fallback);

		// 2. Pseudo-random noise RAM must not false-positive
		let mut noise_ram = vec![0u8; 256 * 1024];
		let mut state: u32 = 0x1234_5678;
		for b in &mut noise_ram {
			state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
			*b = (state >> 24) as u8;
		}
		sync.reset();
		assert!(!sync.detect(&noise_ram, 800, 600));
		assert_eq!(sync.apply_at(&mut noise_ram, 400, 300, 800, 600, 200), SyncAction::Fallback);
	}

	#[test]
	fn backoff_and_reset_behavior() {
		let mut ram = vec![0u8; 64 * 1024];
		let mut sync = GuestKernelMouseSync::new();

		// First failed scan at t = 0 sets last_scan_ms = 0, failed_scans = 1 (next interval = 1000 ms).
		assert!(!sync.detect_at(&ram, 800, 600, 0, false, true));
		// Place a valid Win2K struct into RAM, but probe within the 1000 ms backoff window -> skipped.
		write_win2k_win32k_fixture(&mut ram, 0x2000, 100, 100, 800, 600);
		assert!(!sync.detect_at(&ram, 800, 600, 500, false, true));

		// Past the backoff window (t = 1000) -> rescans and finds it.
		assert!(sync.detect_at(&ram, 800, 600, 1000, false, true));
		assert!(sync.is_active());

		// Reset clears cached target and backoff state.
		sync.reset();
		assert!(!sync.is_active());
		assert!(sync.target().is_none());
	}
}
