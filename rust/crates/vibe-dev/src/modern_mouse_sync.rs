//! Modern Windows (7, 8.1, 10, 11) 1:1 absolute pointer sync and fallback.
//!
//! Coordinates three layers for modern Windows guests:
//! 1. VirtualBox VMMDev absolute pointer when Guest Additions are active.
//! 2. QEMU-compatible USB HID absolute tablet (`usb_tablet.rs`, 0..32767) when UHCI is running
//!    and `hidusb.sys` + `mouhid.sys` have configured the tablet.
//! 3. Direct `win32k.sys` / `win32kbase.sys` `gptCursorAsync` RAM sync fallback when neither
//!    VMMDev nor the USB tablet is active yet (during boot/resume before USB polling starts, or
//!    while a hot-reconnect is enumerating), pre-offsetting `gptCursorAsync` by 1 pixel and
//!    returning a 1-count nudge so `win32k` lands on the exact pixel and fires `WM_MOUSEMOVE`.

use crate::device::{DevCtx, IrqSink, PhysMem};
use crate::mouse::{scale_to_vmmdev_coord, vmmdev_mouse_active};
use crate::usb_tablet::{UsbTablet, scale_to_tablet_coord};
use crate::vbox_vmmdev::VBoxVmmDev;

/// Window (in bytes) searched on either side of `gpcurPhysCurrent`/`gpcurLogCurrent` for `gptCursorAsync`.
const POS_WINDOW_BYTES: isize = 0x800;

/// Minimum interval between USB tablet hot-reconnect attempts (nanoseconds, 2 seconds).
const RECONNECT_COOLDOWN_NS: u64 = 2_000_000_000;

/// Maximum automatic USB tablet hot-reconnect attempts before stopping.
const MAX_RECONNECT_ATTEMPTS: u32 = 3;

/// Window during which an unconsumed direct-RAM nudge suppresses duplicate nudges (250 ms).
const NUDGE_IN_FLIGHT_NS: u64 = 250_000_000;

/// Modern Windows edition layout for `win32k` / `win32kbase` cursor globals.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModernWindowsEdition {
	WinXp64,
	WinVista,
	Win7,
	Win81,
	Win10,
	Win11,
	Unknown,
}

/// Known `gpcurPhysCurrent`/`gpcurLogCurrent` pair and `gptCursorAsync` offset hints from stock snapshots.
#[derive(Clone, Copy, Debug)]
struct KnownModernHint {
	edition: ModernWindowsEdition,
	pair_pa: usize,
	ptr_bytes: usize,
	/// Byte offset from `pair_pa` to `gptCursorAsync` (`POINT { x: i32, y: i32 }`).
	pos_offset: isize,
	/// Optional byte offset from `pair_pa` to `rcCursorClip` (`RECT { 0, 0, w, h }`).
	clip_offset: Option<isize>,
}

const KNOWN_MODERN_SYNC_HINTS: &[KnownModernHint] = &[
	// Windows XP x64 (NT 5.2, win32k.sys): gpcur pair at 0x3A2F5E60, gptCursorAsync at +0x28, rcCursorClip at +0x70.
	KnownModernHint {
		edition: ModernWindowsEdition::WinXp64,
		pair_pa: 0x3A2F_5E60,
		ptr_bytes: 8,
		pos_offset: 0x28,
		clip_offset: Some(0x70),
	},
	// TinyVista x86 (win32k.sys, NT 6.0, clean): gpcur pair at 0x0E8D1D80, gptCursorAsync at +0x18, rcCursorClip at +0x40.
	KnownModernHint {
		edition: ModernWindowsEdition::WinVista,
		pair_pa: 0x0E8D_1D80,
		ptr_bytes: 4,
		pos_offset: 0x18,
		clip_offset: Some(0x40),
	},
	// TinyVista x86 (win32k.sys, NT 6.0, legacy): gpcur pair at 0x0EA44D80, gptCursorAsync at +0x18, rcCursorClip at +0x40.
	KnownModernHint {
		edition: ModernWindowsEdition::WinVista,
		pair_pa: 0x0EA4_4D80,
		ptr_bytes: 4,
		pos_offset: 0x18,
		clip_offset: Some(0x40),
	},
	// Tiny 7 x86 (win32k.sys, live): gpcur pair at 0x1E1F46C0, gptCursorAsync at +0x18, rcCursorClip at +0x50.
	KnownModernHint {
		edition: ModernWindowsEdition::Win7,
		pair_pa: 0x1E1F_46C0,
		ptr_bytes: 4,
		pos_offset: 0x18,
		clip_offset: Some(0x50),
	},
	// Tiny 7 x86 (win32k.sys, legacy): gpcur pair at 0x1EDD86C0, gptCursorAsync at +0x18, rcCursorClip at +0x50.
	KnownModernHint {
		edition: ModernWindowsEdition::Win7,
		pair_pa: 0x1EDD_86C0,
		ptr_bytes: 4,
		pos_offset: 0x18,
		clip_offset: Some(0x50),
	},
	// Tiny 10 x86 (win32kbase.sys): gpcur pair at 0x01D9647C, gptCursorAsync at +0x20.
	KnownModernHint {
		edition: ModernWindowsEdition::Win10,
		pair_pa: 0x01D9_647C,
		ptr_bytes: 4,
		pos_offset: 0x20,
		clip_offset: None,
	},
	// Tiny 8.1 x64 (resnapped, win32k.sys): gpcur pair at 0x5D1CE978, gptCursorAsync at +0x408.
	KnownModernHint {
		edition: ModernWindowsEdition::Win81,
		pair_pa: 0x5D1C_E978,
		ptr_bytes: 8,
		pos_offset: 0x408,
		clip_offset: None,
	},
	// Tiny 8.1 x64 (legacy, win32k.sys): gpcur pair at 0x03E76978, gptCursorAsync at +0x408.
	KnownModernHint {
		edition: ModernWindowsEdition::Win81,
		pair_pa: 0x03E7_6978,
		ptr_bytes: 8,
		pos_offset: 0x408,
		clip_offset: None,
	},
	// Tiny 11 x64 (resnapped, win32kbase.sys): gpcur pair at 0x0D09FE40.
	KnownModernHint {
		edition: ModernWindowsEdition::Win11,
		pair_pa: 0x0D09_FE40,
		ptr_bytes: 8,
		pos_offset: 0x20,
		clip_offset: None,
	},
	// Tiny 11 x64 (legacy, win32kbase.sys): gpcur pair at 0x0199DE40.
	KnownModernHint {
		edition: ModernWindowsEdition::Win11,
		pair_pa: 0x0199_DE40,
		ptr_bytes: 8,
		pos_offset: 0x20,
		clip_offset: None,
	},
];

/// Relative offsets from `gpcurPhysCurrent`/`gpcurLogCurrent` to `gptCursorAsync` observed across Win7..Win11.
const KNOWN_POS_OFFSETS_32: &[isize] = &[0x18, 0x20];
const KNOWN_POS_OFFSETS_64: &[isize] = &[0x408, 0x20, 0x28, 0x30];

/// Located `win32k` / `win32kbase` cursor position target in guest physical RAM.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModernMouseTarget {
	pub edition: ModernWindowsEdition,
	pub pair_pa: usize,
	pub pos_pa: usize,
	pub ptr_bytes: usize,
	pub screen_w: u32,
	pub screen_h: u32,
}

/// Outcome of [`ModernMouseSync::sync_move`] or [`ModernMouseSync::apply_direct_ram`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModernSyncAction {
	/// Delivered absolute coordinates through VBoxVmmDev (0..=65535).
	VmmDevAbsolute { x: u16, y: u16 },
	/// Delivered absolute coordinates through the USB HID tablet (0..=32767).
	UsbTabletAbsolute { x: i32, y: i32 },
	/// Wrote pre-offset coordinates into `gptCursorAsync` in RAM. Caller should emit a single
	/// relative nudge `(dx, dy)` (screen coords: +dx right, +dy down) via PS/2 so `win32k`
	/// redraws the cursor and dispatches `WM_MOUSEMOVE` at the exact target pixel.
	DirectRamWithNudge { dx: i32, dy: i32 },
	/// No active modern transport or located `gptCursorAsync` target; fall back to standard routing.
	Fallback,
}

#[inline]
fn read_u32<M: super::CursorMem + ?Sized>(ram: &M, off: usize) -> Option<u32> {
	let end = off.checked_add(4)?;
	if end > ram.byte_len() {
		return None;
	}
	let mut b = [0u8; 4];
	ram.read_bytes(off, &mut b).then(|| u32::from_le_bytes(b))
}

#[inline]
fn read_i32<M: super::CursorMem + ?Sized>(ram: &M, off: usize) -> Option<i32> {
	read_u32(ram, off).map(|v| v as i32)
}

#[inline]
fn write_i32<M: super::CursorMem + ?Sized>(ram: &mut M, off: usize, val: i32) {
	let _ = ram.write_bytes(off, &val.to_le_bytes());
}

/// Returns true when the two adjacent pointers at `pair_pa` look like kernel `gpcurPhysCurrent`
/// and `gpcurLogCurrent` (either both matching valid kernel pointers, or phys == 0 and log valid
/// right after cursor suppression cleared `gpcurPhysCurrent`).
fn valid_gpcur_pair<M: super::CursorMem + ?Sized>(ram: &M, pair_pa: usize, ptr_bytes: usize) -> bool {
	if ptr_bytes == 8 {
		let (Some(p_lo), Some(p_hi), Some(l_lo), Some(l_hi)) = (
			read_u32(ram, pair_pa),
			read_u32(ram, pair_pa + 4),
			read_u32(ram, pair_pa + 8),
			read_u32(ram, pair_pa + 12),
		) else {
			return false;
		};
		let log_kernel = l_hi >= 0xFFFF_8000
			&& (l_lo & 7) == 0
			&& (l_hi < 0xFFFF_FFFF || l_lo < 0xFFFF_F000);
		let phys_matches = (p_lo == l_lo && p_hi == l_hi) || (p_lo == 0 && p_hi == 0);
		log_kernel && phys_matches
	} else {
		let (Some(p), Some(l)) = (read_u32(ram, pair_pa), read_u32(ram, pair_pa + 4)) else {
			return false;
		};
		let log_kernel = l >= 0x8000_0000 && l < 0xFFFF_F000;
		let phys_matches = p == l || p == 0;
		log_kernel && phys_matches
	}
}

/// Returns true when `(x, y)` lies inside the display bounds `[0, w) x [0, h)`.
#[inline]
fn point_in_screen(x: i32, y: i32, screen_w: u32, screen_h: u32) -> bool {
	x >= 0 && y >= 0 && (x as u32) < screen_w && (y as u32) < screen_h
}

/// Validates a `RECT { 0, 0, screen_w, screen_h }` at `clip_pa`.
fn valid_cursor_clip<M: super::CursorMem + ?Sized>(ram: &M, clip_pa: usize, screen_w: u32, screen_h: u32) -> bool {
	let (Some(l), Some(t), Some(r), Some(b)) = (
		read_i32(ram, clip_pa),
		read_i32(ram, clip_pa + 4),
		read_i32(ram, clip_pa + 8),
		read_i32(ram, clip_pa + 12),
	) else {
		return false;
	};
	l == 0 && t == 0 && r == screen_w as i32 && b == screen_h as i32
}

/// Modern Windows cursor synchronization controller.
#[derive(Clone, Debug, Default)]
pub struct ModernMouseSync {
	target: Option<ModernMouseTarget>,
	last_pos: Option<(i32, i32)>,
	edition_hint: Option<ModernWindowsEdition>,
	pending_pre_x: i32,
	pending_pre_y: i32,
	pending_dx: i32,
	pending_dy: i32,
	pending_nudge_at_ns: Option<u64>,
	reconnect_attempts: u32,
	last_reconnect_ns: u64,
}

impl ModernMouseSync {
	pub fn new() -> Self {
		Self::default()
	}

	pub fn reset(&mut self) {
		self.target = None;
		self.last_pos = None;
		self.edition_hint = None;
		self.pending_pre_x = 0;
		self.pending_pre_y = 0;
		self.pending_dx = 0;
		self.pending_dy = 0;
		self.pending_nudge_at_ns = None;
		self.reconnect_attempts = 0;
		self.last_reconnect_ns = 0;
	}

	pub fn target(&self) -> Option<ModernMouseTarget> {
		self.target
	}

	/// Sets the guest OS edition hint so 64-bit fallback scans outside known offsets keep the right label.
	pub fn set_edition_hint(&mut self, edition: ModernWindowsEdition) {
		self.edition_hint = Some(edition);
	}

	pub fn last_pos(&self) -> Option<(i32, i32)> {
		self.last_pos
	}

	pub fn reconnect_attempts(&self) -> u32 {
		self.reconnect_attempts
	}

	/// Reads the guest's current `gptCursorAsync` `(x, y)` if a target is located and valid.
	pub fn read_cursor_pos(&self, ram: &[u8]) -> Option<(i32, i32)> {
		let t = self.target?;
		let x = read_i32(ram, t.pos_pa)?;
		let y = read_i32(ram, t.pos_pa + 4)?;
		if point_in_screen(x, y, t.screen_w, t.screen_h) { Some((x, y)) } else { None }
	}

	/// O(1) probe of known `gpcurPhysCurrent`/`gpcurLogCurrent` + `gptCursorAsync` addresses.
	pub fn detect_known_target(&mut self, ram: &[u8], screen_w: u32, screen_h: u32) -> Option<ModernMouseTarget> {
		self.detect_known_target_mem(ram, screen_w, screen_h)
	}

	pub fn detect_known_target_mem<M: super::CursorMem + ?Sized>(&mut self, ram: &M, screen_w: u32, screen_h: u32) -> Option<ModernMouseTarget> {
		if screen_w < 64 || screen_h < 64 {
			return None;
		}
		for hint in KNOWN_MODERN_SYNC_HINTS {
			if !valid_gpcur_pair(ram, hint.pair_pa, hint.ptr_bytes) {
				continue;
			}
			let Some(pos_pa) = hint.pair_pa.checked_add_signed(hint.pos_offset) else {
				continue;
			};
			let (Some(x), Some(y)) = (read_i32(ram, pos_pa), read_i32(ram, pos_pa + 4)) else {
				continue;
			};
			if !point_in_screen(x, y, screen_w, screen_h) {
				continue;
			}
			if let Some(clip_off) = hint.clip_offset {
				let Some(clip_pa) = hint.pair_pa.checked_add_signed(clip_off) else {
					continue;
				};
				if !valid_cursor_clip(ram, clip_pa, screen_w, screen_h) {
					continue;
				}
			}
			let target = ModernMouseTarget {
				edition: hint.edition,
				pair_pa: hint.pair_pa,
				pos_pa,
				ptr_bytes: hint.ptr_bytes,
				screen_w,
				screen_h,
			};
			self.target = Some(target);
			return Some(target);
		}
		None
	}

	/// Anchors `gptCursorAsync` near a `gpcurPhysCurrent`/`gpcurLogCurrent` pair address
	/// discovered by `ModernCursorSuppressor`.
	pub fn locate_from_pair(
		&mut self,
		ram: &[u8],
		pair_pa: usize,
		ptr_bytes: usize,
		screen_w: u32,
		screen_h: u32,
		expected_pos: Option<(i32, i32)>,
	) -> Option<ModernMouseTarget> {
		self.locate_from_pair_mem(ram, pair_pa, ptr_bytes, screen_w, screen_h, expected_pos)
	}

	pub fn locate_from_pair_mem<M: super::CursorMem + ?Sized>(
		&mut self,
		ram: &M,
		pair_pa: usize,
		ptr_bytes: usize,
		screen_w: u32,
		screen_h: u32,
		expected_pos: Option<(i32, i32)>,
	) -> Option<ModernMouseTarget> {
		if screen_w < 64 || screen_h < 64 || !valid_gpcur_pair(ram, pair_pa, ptr_bytes) {
			return None;
		}
		let offsets = if ptr_bytes == 8 { KNOWN_POS_OFFSETS_64 } else { KNOWN_POS_OFFSETS_32 };
		// 1. Check known relative offsets first; if expected_pos is known, prefer an exact match.
		if let Some((ex, ey)) = expected_pos {
			for &off in offsets {
				if let Some(pos_pa) = pair_pa.checked_add_signed(off)
					&& read_i32(ram, pos_pa) == Some(ex)
					&& read_i32(ram, pos_pa + 4) == Some(ey)
				{
					let target = ModernMouseTarget {
						edition: self.infer_edition_with_hint(ptr_bytes, off),
						pair_pa,
						pos_pa,
						ptr_bytes,
						screen_w,
						screen_h,
					};
					self.target = Some(target);
					return Some(target);
				}
			}
			// 2. Scan +-POS_WINDOW_BYTES around pair_pa for an exact (ex, ey) match.
			let mut rel = -POS_WINDOW_BYTES;
			while rel < POS_WINDOW_BYTES {
				if let Some(pos_pa) = pair_pa.checked_add_signed(rel)
					&& read_i32(ram, pos_pa) == Some(ex)
					&& read_i32(ram, pos_pa + 4) == Some(ey)
				{
					let target = ModernMouseTarget {
						edition: self.infer_edition_with_hint(ptr_bytes, rel),
						pair_pa,
						pos_pa,
						ptr_bytes,
						screen_w,
						screen_h,
					};
					self.target = Some(target);
					return Some(target);
				}
				rel += 4;
			}
		}
		// 3. Fall back to known offsets with in-screen coordinates when expected_pos is absent
		//    or has not yet matched (for example, right after snapshot restore).
		for &off in offsets {
			if let Some(pos_pa) = pair_pa.checked_add_signed(off)
				&& let (Some(x), Some(y)) = (read_i32(ram, pos_pa), read_i32(ram, pos_pa + 4))
				&& point_in_screen(x, y, screen_w, screen_h)
			{
				let target = ModernMouseTarget {
					edition: self.infer_edition_with_hint(ptr_bytes, off),
					pair_pa,
					pos_pa,
					ptr_bytes,
					screen_w,
					screen_h,
				};
				self.target = Some(target);
				return Some(target);
			}
		}
		None
	}

	fn infer_edition_with_hint(&self, ptr_bytes: usize, pos_offset: isize) -> ModernWindowsEdition {
		match (ptr_bytes, pos_offset) {
			(4, 0x18) => ModernWindowsEdition::Win7,
			(4, 0x20) => ModernWindowsEdition::Win10,
			(8, 0x408) => ModernWindowsEdition::Win81,
			(8, _) => match self.edition_hint {
				Some(ModernWindowsEdition::Win81 | ModernWindowsEdition::Win11) => {
					self.edition_hint.unwrap()
				}
				_ => ModernWindowsEdition::Win11,
			},
			_ => ModernWindowsEdition::Unknown,
		}
	}

	/// Triggers a rate-limited USB port connect-status-change on port 1 when UHCI is running
	/// but the guest has not yet configured the HID absolute tablet.
	pub fn maybe_reconnect_usb_tablet(&mut self, usb_tablet: &mut UsbTablet, now_ns: u64) -> bool {
		if !usb_tablet.is_running() || usb_tablet.is_configured() {
			return false;
		}
		if self.reconnect_attempts >= MAX_RECONNECT_ATTEMPTS {
			return false;
		}
		if self.reconnect_attempts > 0 && now_ns.saturating_sub(self.last_reconnect_ns) < RECONNECT_COOLDOWN_NS {
			return false;
		}
		usb_tablet.reconnect_tablet();
		self.reconnect_attempts += 1;
		self.last_reconnect_ns = now_ns;
		true
	}

	/// Direct `gptCursorAsync` RAM sync fallback for modern Windows when neither VMMDev nor USB
	/// tablet is active yet. Writes `(target - nudge)` to `gptCursorAsync` and returns a 1-pixel
	/// nudge so `win32k` redraws the cursor and fires `WM_MOUSEMOVE` at the exact target pixel.
	pub fn apply_direct_ram(
		&mut self,
		ram: &mut [u8],
		x: f64,
		y: f64,
		screen_w: u32,
		screen_h: u32,
		pair_hint: Option<(usize, usize)>,
	) -> ModernSyncAction {
		self.apply_direct_ram_at(ram, x, y, screen_w, screen_h, pair_hint, None)
	}

	/// Timestamped variant of [`Self::apply_direct_ram`] that deduplicates in-flight nudges
	/// until the guest consumes the previous nudge or `NUDGE_IN_FLIGHT_NS` elapses.
	#[allow(clippy::too_many_arguments)]
	pub fn apply_direct_ram_at(
		&mut self,
		ram: &mut [u8],
		x: f64,
		y: f64,
		screen_w: u32,
		screen_h: u32,
		pair_hint: Option<(usize, usize)>,
		now_ns: Option<u64>,
	) -> ModernSyncAction {
		self.apply_direct_ram_at_mem(ram, x, y, screen_w, screen_h, pair_hint, now_ns)
	}

	#[allow(clippy::too_many_arguments)]
	pub fn apply_direct_ram_at_mem<M: super::CursorMem + ?Sized>(
		&mut self,
		ram: &mut M,
		x: f64,
		y: f64,
		screen_w: u32,
		screen_h: u32,
		pair_hint: Option<(usize, usize)>,
		now_ns: Option<u64>,
	) -> ModernSyncAction {
		if screen_w < 64 || screen_h < 64 {
			return ModernSyncAction::Fallback;
		}
		// Refresh target if display dimensions changed or previous pair moved.
		if let Some(t) = self.target {
			if t.screen_w != screen_w || t.screen_h != screen_h || !valid_gpcur_pair(ram, t.pair_pa, t.ptr_bytes) {
				self.target = None;
				self.pending_nudge_at_ns = None;
			}
		}
		if self.target.is_none() {
			// Check exact edition hints first so Win10 (+0x20) never mislocks onto a plausible Win7 (+0x18) pair.
			self.detect_known_target_mem(ram, screen_w, screen_h);
			if self.target.is_none() {
				if let Some((pair_pa, ptr_bytes)) = pair_hint {
					self.locate_from_pair_mem(ram, pair_pa, ptr_bytes, screen_w, screen_h, self.last_pos);
				}
			}
		}
		let Some(t) = self.target else {
			return ModernSyncAction::Fallback;
		};
		let (Some(cur_x), Some(cur_y)) = (read_i32(ram, t.pos_pa), read_i32(ram, t.pos_pa + 4)) else {
			self.target = None;
			self.pending_nudge_at_ns = None;
			return ModernSyncAction::Fallback;
		};
		if !point_in_screen(cur_x, cur_y, screen_w, screen_h) {
			self.target = None;
			self.pending_nudge_at_ns = None;
			return ModernSyncAction::Fallback;
		}

		let max_x = (screen_w - 1) as i32;
		let max_y = (screen_h - 1) as i32;
		let tx = (x.round() as i32).clamp(0, max_x);
		let ty = (y.round() as i32).clamp(0, max_y);
		self.last_pos = Some((tx, ty));

		if cur_x == tx && cur_y == ty {
			self.pending_nudge_at_ns = None;
			self.pending_dx = 0;
			self.pending_dy = 0;
			return ModernSyncAction::DirectRamWithNudge { dx: 0, dy: 0 };
		}

		// Pre-offset by 1 pixel so a single-count PS/2 nudge lands on (tx, ty) without acceleration.
		let (pre_x, dx) = if tx > 0 { (tx - 1, 1) } else { (1.min(max_x), -1) };
		let (pre_y, dy) = if ty > 0 { (ty - 1, 1) } else { (1.min(max_y), -1) };

		let adj_x = tx - self.pending_dx;
		let adj_y = ty - self.pending_dy;
		let adj_in_bounds = (0..=max_x).contains(&adj_x) && (0..=max_y).contains(&adj_y);
		let in_flight = match (now_ns, self.pending_nudge_at_ns) {
			(Some(now), Some(sent)) => {
				adj_in_bounds
					&& cur_x == self.pending_pre_x
					&& cur_y == self.pending_pre_y
					&& now.saturating_sub(sent) < NUDGE_IN_FLIGHT_NS
			}
			_ => false,
		};
		if in_flight {
			// Reuse the in-flight nudge's actual delta only when the pre-offset stays inside [0, max].
			write_i32(ram, t.pos_pa, adj_x);
			write_i32(ram, t.pos_pa + 4, adj_y);
			self.pending_pre_x = adj_x;
			self.pending_pre_y = adj_y;
			return ModernSyncAction::DirectRamWithNudge { dx: 0, dy: 0 };
		}
		write_i32(ram, t.pos_pa, pre_x);
		write_i32(ram, t.pos_pa + 4, pre_y);
		self.pending_pre_x = pre_x;
		self.pending_pre_y = pre_y;
		self.pending_dx = dx;
		self.pending_dy = dy;
		self.pending_nudge_at_ns = now_ns;
		ModernSyncAction::DirectRamWithNudge { dx, dy }
	}

	/// Unified modern Windows absolute mouse sync:
	/// `VBoxVmmDev > UsbTablet > DirectRamWithNudge (+ rate-limited USB reconnect) > Fallback`.
	#[allow(clippy::too_many_arguments)]
	pub fn sync_move(
		&mut self,
		ram: &mut [u8],
		irq: &mut IrqSink,
		now_ns: u64,
		usb_tablet: &mut UsbTablet,
		vmm_dev: &mut VBoxVmmDev,
		x: f64,
		y: f64,
		screen_w: u32,
		screen_h: u32,
		buttons: u8,
		wheel: f64,
		pair_hint: Option<(usize, usize)>,
	) -> ModernSyncAction {
		let w = screen_w.max(1);
		let h = screen_h.max(1);
		let tx = x.clamp(0.0, (w - 1) as f64);
		let ty = y.clamp(0.0, (h - 1) as f64);

		if vmmdev_mouse_active(vmm_dev) {
			self.last_pos = Some((tx.round() as i32, ty.round() as i32));
			let vx = scale_to_vmmdev_coord(tx, w);
			let vy = scale_to_vmmdev_coord(ty, h);
			vmm_dev.set_mouse_position(irq, vx, vy);
			return ModernSyncAction::VmmDevAbsolute { x: vx, y: vy };
		}

		if usb_tablet.is_active() {
			self.last_pos = Some((tx.round() as i32, ty.round() as i32));
			let mut ctx = DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns };
			usb_tablet.set_absolute_position(&mut ctx, tx, ty, w as f64, h as f64, buttons, wheel);
			let hx = scale_to_tablet_coord(tx, w as f64);
			let hy = scale_to_tablet_coord(ty, h as f64);
			return ModernSyncAction::UsbTabletAbsolute { x: hx, y: hy };
		}

		// USB tablet is not configured yet: poke UHCI port 1 if needed and fall back to direct RAM sync.
		self.maybe_reconnect_usb_tablet(usb_tablet, now_ns);
		self.apply_direct_ram_at(ram, tx, ty, w, h, pair_hint, Some(now_ns))
	}

	/// Full-`Ram` variant of [`Self::sync_move`] so `gptCursorAsync` pairs at `PA >= 128 MiB`
	/// (`ChunkedRam` on `wasm32`) remain reachable after `ModernCursorSuppressor` discovers them.
	#[allow(clippy::too_many_arguments)]
	pub fn sync_move_ram(
		&mut self,
		ram: &mut crate::ram::Ram,
		irq: &mut IrqSink,
		now_ns: u64,
		usb_tablet: &mut UsbTablet,
		vmm_dev: &mut VBoxVmmDev,
		x: f64,
		y: f64,
		screen_w: u32,
		screen_h: u32,
		buttons: u8,
		wheel: f64,
		pair_hint: Option<(usize, usize)>,
	) -> ModernSyncAction {
		let w = screen_w.max(1);
		let h = screen_h.max(1);
		let tx = x.clamp(0.0, (w - 1) as f64);
		let ty = y.clamp(0.0, (h - 1) as f64);

		if vmmdev_mouse_active(vmm_dev) {
			self.last_pos = Some((tx.round() as i32, ty.round() as i32));
			let vx = scale_to_vmmdev_coord(tx, w);
			let vy = scale_to_vmmdev_coord(ty, h);
			vmm_dev.set_mouse_position(irq, vx, vy);
			return ModernSyncAction::VmmDevAbsolute { x: vx, y: vy };
		}

		if usb_tablet.is_active() {
			self.last_pos = Some((tx.round() as i32, ty.round() as i32));
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut *ram }, irq, dma: None, now_ns };
			usb_tablet.set_absolute_position(&mut ctx, tx, ty, w as f64, h as f64, buttons, wheel);
			let hx = scale_to_tablet_coord(tx, w as f64);
			let hy = scale_to_tablet_coord(ty, h as f64);
			return ModernSyncAction::UsbTabletAbsolute { x: hx, y: hy };
		}

		self.maybe_reconnect_usb_tablet(usb_tablet, now_ns);
		self.apply_direct_ram_at_mem(ram, tx, ty, w, h, pair_hint, Some(now_ns))
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::usb_tablet::IO_BASE;

	fn write_u32(ram: &mut [u8], off: usize, v: u32) {
		ram[off..off + 4].copy_from_slice(&v.to_le_bytes());
	}

	fn read_i32_at(ram: &[u8], off: usize) -> i32 {
		i32::from_le_bytes(ram[off..off + 4].try_into().unwrap())
	}

	#[test]
	fn detects_and_syncs_win7_layout_via_pair_hint() {
		let mut ram = vec![0u8; 0x10000];
		let pair_pa = 0x4000usize;
		// gpcurPhysCurrent == gpcurLogCurrent (x86 kernel VA)
		write_u32(&mut ram, pair_pa, 0xFFBA_4578);
		write_u32(&mut ram, pair_pa + 4, 0xFFBA_4578);
		// gptCursorAsync at +0x18 = (400, 300)
		write_u32(&mut ram, pair_pa + 0x18, 400);
		write_u32(&mut ram, pair_pa + 0x1C, 300);

		let mut sync = ModernMouseSync::new();
		let action = sync.apply_direct_ram(&mut ram, 512.0, 384.0, 800, 600, Some((pair_pa, 4)));
		assert_eq!(action, ModernSyncAction::DirectRamWithNudge { dx: 1, dy: 1 });
		assert_eq!(read_i32_at(&ram, pair_pa + 0x18), 511);
		assert_eq!(read_i32_at(&ram, pair_pa + 0x1C), 383);
		assert_eq!(sync.target().unwrap().edition, ModernWindowsEdition::Win7);

		// Simulate guest applying the (+1, +1) nudge -> lands on exact (512, 384).
		write_u32(&mut ram, pair_pa + 0x18, 512);
		write_u32(&mut ram, pair_pa + 0x1C, 384);
		assert_eq!(sync.read_cursor_pos(&ram), Some((512, 384)));

		// Moving to the same pixel is a zero-nudge no-op.
		let noop = sync.apply_direct_ram(&mut ram, 512.0, 384.0, 800, 600, Some((pair_pa, 4)));
		assert_eq!(noop, ModernSyncAction::DirectRamWithNudge { dx: 0, dy: 0 });
	}

	#[test]
	fn handles_origin_and_bottom_right_edge_pixels_exact() {
		let mut ram = vec![0u8; 0x10000];
		let pair_pa = 0x5000usize;
		// x64 gpcurPhysCurrent == gpcurLogCurrent (Win8.1 layout, gptCursorAsync at +0x408)
		write_u32(&mut ram, pair_pa, 0x0001_2000);
		write_u32(&mut ram, pair_pa + 4, 0xFFFF_F900);
		write_u32(&mut ram, pair_pa + 8, 0x0001_2000);
		write_u32(&mut ram, pair_pa + 12, 0xFFFF_F900);
		write_u32(&mut ram, pair_pa + 0x408, 500);
		write_u32(&mut ram, pair_pa + 0x40C, 300);

		let mut sync = ModernMouseSync::new();
		// Move to (0, 0): must pre-offset to (1, 1) and nudge (-1, -1).
		let a0 = sync.apply_direct_ram(&mut ram, 0.0, 0.0, 1024, 768, Some((pair_pa, 8)));
		assert_eq!(a0, ModernSyncAction::DirectRamWithNudge { dx: -1, dy: -1 });
		assert_eq!(read_i32_at(&ram, pair_pa + 0x408), 1);
		assert_eq!(read_i32_at(&ram, pair_pa + 0x40C), 1);
		assert_eq!(sync.target().unwrap().edition, ModernWindowsEdition::Win81);

		// Move to (1023, 767): must pre-offset to (1022, 766) and nudge (+1, +1).
		let a1 = sync.apply_direct_ram(&mut ram, 1023.0, 767.0, 1024, 768, Some((pair_pa, 8)));
		assert_eq!(a1, ModernSyncAction::DirectRamWithNudge { dx: 1, dy: 1 });
		assert_eq!(read_i32_at(&ram, pair_pa + 0x408), 1022);
		assert_eq!(read_i32_at(&ram, pair_pa + 0x40C), 766);
	}

	#[test]
	fn locates_relocated_win11_x64_position_by_expected_coords() {
		let mut ram = vec![0u8; 0x10000];
		let pair_pa = 0x6000usize;
		// phys cleared to 0 (cursor suppressed), log valid x64 kernel VA
		write_u32(&mut ram, pair_pa, 0);
		write_u32(&mut ram, pair_pa + 4, 0);
		write_u32(&mut ram, pair_pa + 8, 0x1234_5600);
		write_u32(&mut ram, pair_pa + 12, 0xFFFF_F880);
		// Put gptCursorAsync at an arbitrary offset +0x140 within +-0x800
		write_u32(&mut ram, pair_pa + 0x140, 200);
		write_u32(&mut ram, pair_pa + 0x144, 150);

		let mut sync = ModernMouseSync::new();
		let t = sync.locate_from_pair(&ram, pair_pa, 8, 1024, 768, Some((200, 150))).unwrap();
		assert_eq!(t.pos_pa, pair_pa + 0x140);
		assert_eq!(t.edition, ModernWindowsEdition::Win11);
	}

	#[test]
	fn sync_move_prioritizes_vmmdev_then_usb_tablet_then_direct_ram_and_reconnects() {
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		let mut tab = UsbTablet::default();
		let mut vmm = VBoxVmmDev::default();
		let mut sync = ModernMouseSync::new();

		// 1. Neither VMMDev nor USB tablet active, UHCI running -> triggers rate-limited reconnect + DirectRam.
		let pair_pa = 0x4000usize;
		write_u32(&mut ram, pair_pa, 0x8EC4_0000);
		write_u32(&mut ram, pair_pa + 4, 0x8EC4_0000);
		write_u32(&mut ram, pair_pa + 0x20, 264);
		write_u32(&mut ram, pair_pa + 0x24, 131);
		tab.out16(&mut irq, IO_BASE, 0x0001); // CMD_RS = 1, configuration = 0
		let a1 = sync.sync_move(&mut ram, &mut irq, 1_000_000_000, &mut tab, &mut vmm, 200.0, 150.0, 1024, 768, 0, 0.0, Some((pair_pa, 4)));
		assert_eq!(a1, ModernSyncAction::DirectRamWithNudge { dx: 1, dy: 1 });
		assert_eq!(sync.reconnect_attempts(), 1);
		// Second call within cooldown does not re-trigger reconnect.
		let _ = sync.sync_move(&mut ram, &mut irq, 1_500_000_000, &mut tab, &mut vmm, 210.0, 160.0, 1024, 768, 0, 0.0, Some((pair_pa, 4)));
		assert_eq!(sync.reconnect_attempts(), 1);

		// 2. Once USB tablet is configured & port enabled, UsbTablet wins.
		tab.out16(&mut irq, IO_BASE + 0x10, 0x0006); // PORT_PE | PORT_CSC
		// Configure via import-less public path: emulate SET_CONFIGURATION(1) via import JSON.
		let mut st = tab.export();
		st["configuration"] = serde_json::json!(1);
		tab.import(&st);
		assert!(tab.is_active());
		let a2 = sync.sync_move(&mut ram, &mut irq, 2_000_000_000, &mut tab, &mut vmm, 512.0, 384.0, 1024, 768, 1, 0.0, Some((pair_pa, 4)));
		assert_eq!(
			a2,
			ModernSyncAction::UsbTabletAbsolute {
				x: scale_to_tablet_coord(512.0, 1024.0),
				y: scale_to_tablet_coord(384.0, 768.0),
			}
		);

		// 3. Once VBoxVmmDev absolute mouse is enabled, VmmDev wins over USB tablet.
		vmm.mouse_features = 1;
		let a3 = sync.sync_move(&mut ram, &mut irq, 3_000_000_000, &mut tab, &mut vmm, 200.0, 150.0, 1024, 768, 0, 0.0, Some((pair_pa, 4)));
		assert_eq!(
			a3,
			ModernSyncAction::VmmDevAbsolute {
				x: scale_to_vmmdev_coord(200.0, 1024),
				y: scale_to_vmmdev_coord(150.0, 768),
			}
		);
	}

	#[test]
	fn dedups_in_flight_nudge_until_consumed_or_timeout() {
		let mut ram = vec![0u8; 0x10000];
		let pair_pa = 0x4000usize;
		write_u32(&mut ram, pair_pa, 0x8EC4_0000);
		write_u32(&mut ram, pair_pa + 4, 0x8EC4_0000);
		// Keep +0x18 out of screen bounds so locate_from_pair picks +0x20 (Win10 layout).
		write_u32(&mut ram, pair_pa + 0x18, u32::MAX);
		write_u32(&mut ram, pair_pa + 0x1C, u32::MAX);
		write_u32(&mut ram, pair_pa + 0x20, 100);
		write_u32(&mut ram, pair_pa + 0x24, 100);

		let mut sync = ModernMouseSync::new();
		let a1 = sync.apply_direct_ram_at(&mut ram, 200.0, 150.0, 1024, 768, Some((pair_pa, 4)), Some(1_000_000_000));
		assert_eq!(a1, ModernSyncAction::DirectRamWithNudge { dx: 1, dy: 1 });
		assert_eq!(read_i32_at(&ram, pair_pa + 0x20), 199);
		assert_eq!(read_i32_at(&ram, pair_pa + 0x24), 149);

		// Before guest consumes (199, 149) and within 250 ms, rapid sweep updates target without stacking nudges.
		let a2 = sync.apply_direct_ram_at(&mut ram, 240.0, 180.0, 1024, 768, Some((pair_pa, 4)), Some(1_050_000_000));
		assert_eq!(a2, ModernSyncAction::DirectRamWithNudge { dx: 0, dy: 0 });
		assert_eq!(read_i32_at(&ram, pair_pa + 0x20), 239);
		assert_eq!(read_i32_at(&ram, pair_pa + 0x24), 179);

		// After 250 ms timeout without consumption, nudge is resent.
		let a3 = sync.apply_direct_ram_at(&mut ram, 260.0, 190.0, 1024, 768, Some((pair_pa, 4)), Some(1_300_000_000));
		assert_eq!(a3, ModernSyncAction::DirectRamWithNudge { dx: 1, dy: 1 });

		// Once guest consumes the nudge, next move emits a fresh nudge immediately.
		write_u32(&mut ram, pair_pa + 0x20, 260);
		write_u32(&mut ram, pair_pa + 0x24, 190);
		let a4 = sync.apply_direct_ram_at(&mut ram, 300.0, 210.0, 1024, 768, Some((pair_pa, 4)), Some(1_310_000_000));
		assert_eq!(a4, ModernSyncAction::DirectRamWithNudge { dx: 1, dy: 1 });
	}

	#[test]
	fn detects_tinyvista_known_hint_layout() {
		let pair_pa = 0x0E8D_1D80usize;
		let hint = KNOWN_MODERN_SYNC_HINTS
			.iter()
			.find(|h| h.edition == ModernWindowsEdition::WinVista && h.pair_pa == pair_pa)
			.expect("missing TinyVista 0x0E8D1D80 hint");
		assert_eq!(hint.ptr_bytes, 4);
		assert_eq!(hint.pos_offset, 0x18);
		assert_eq!(hint.clip_offset, Some(0x40));
	}
}
