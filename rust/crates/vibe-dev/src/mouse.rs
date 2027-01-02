//! Unified Rust Mouse & Cursor Suppression Engine for vibe-dev.
//!
//! Responsibilities:
//! 1. Single-transport mouse routing with strict priority:
//!    Win32kHle > VBoxVmmDev > VmMouse > UsbTablet > Ps2Aux > SerialMouse > InPortMouse > Int33.
//!    Never double-injects relative + absolute events simultaneously.
//!    Converts absolute host coordinates to crisp relative deltas with a subpixel accumulator
//!    for relative-only guests (Windows 1.0/2.0 COM1 Serial Mouse, InPort, PS/2, DOS).
//! 2. Hardware SVGA cursor suppression while the host DOM cursor is active.
//! 3. Native Rust guest software cursor suppression:
//!    - Modern Windows (Win7/8.1/10/11): win32k CURSOR + ACON SURFACE bitmap blanking and
//!      reversible restore (matching src/dos/guestCursorModern.ts).
//!    - Legacy NT (Win2k/XP/NT4): reversible input-queue iCursorLevel hiding and restore.

use std::collections::{HashMap, HashSet};

use crate::bios::Bios;
use crate::device::{DevCtx, IrqSink, PhysMem};
use crate::guest_windows::{self, Root};
use crate::memory::Chipset;
use crate::ram::Ram;
use crate::serial_mouse::{InPortMouse, MAX_UNACCEL_MOUSE_STEP, SerialMouse, SubpixelDelta};
use crate::svga::{HwCursor, Svga};
use crate::usb_tablet::UsbTablet;
use crate::vbox_vmmdev::{EVENT_MOUSE_POSITION_CHANGED, VBoxVmmDev};
use crate::win32k_hle::Win32kHle;
use vibe_io::hid::VmMouse;

#[path = "modern_mouse_sync.rs"]
pub mod modern_mouse_sync;

/// Active pointer transport chosen by the unified router.
#[repr(u32)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MouseTransport {
	#[default]
	None = 0,
	Win32kHle = 1,
	VBoxVmmDev = 2,
	VmMouse = 3,
	UsbTablet = 4,
	Ps2Aux = 5,
	SerialMouse = 6,
	InPortMouse = 7,
	Int33 = 8,
}

impl MouseTransport {
	pub fn is_absolute(self) -> bool {
		matches!(self, MouseTransport::Win32kHle | MouseTransport::VBoxVmmDev | MouseTransport::VmMouse | MouseTransport::UsbTablet)
	}
}

/// Scales a guest pixel coordinate in `[0, screen)` to VirtualBox VMMDev 0..=65535 range.
pub fn scale_to_vmmdev_coord(coord: f64, screen: u32) -> u16 {
	if screen <= 1 {
		return 0;
	}
	let span = (screen - 1) as f64;
	let clamped = coord.round().clamp(0.0, span);
	((clamped * 65535.0) / span).round().clamp(0.0, 65535.0) as u16
}

/// Returns true when VBoxVmmDev has guest absolute mouse integration enabled.
pub fn vmmdev_mouse_active(vmm_dev: &VBoxVmmDev) -> bool {
	(vmm_dev.mouse_features & 1) != 0 || (vmm_dev.guest_filter_mask & EVENT_MOUSE_POSITION_CHANGED) != 0
}

/// Mutable view of all mouse-capable hardware devices owned by `Machine`.
pub struct MouseTargets<'a> {
	pub ram: &'a mut [u8],
	pub irq: &'a mut IrqSink,
	pub now_ns: u64,
	pub chip: &'a mut Chipset,
	pub svga: &'a mut Svga,
	pub serial_mouse: &'a mut SerialMouse,
	pub inport_mouse: &'a mut InPortMouse,
	pub usb_tablet: &'a mut UsbTablet,
	pub vmm_dev: &'a mut VBoxVmmDev,
	pub bios: &'a mut Bios,
	pub win32k: &'a mut Win32kHle,
	pub screen_w: u32,
	pub screen_h: u32,
}

const VMMOUSE_UNPOLLED_FALLBACK_THRESHOLD: u32 = 16;

/// Single-device mouse router with subpixel relative delta conversion.
#[derive(Clone, Debug)]
pub struct MouseRouter {
	pub host_dom_cursor_active: bool,
	pub vmmouse_absolute: bool,
	vmmouse_last_queue_len: usize,
	vmmouse_unpolled_events: u32,
	vmmouse_stalled: bool,
	last_x: Option<f64>,
	last_y: Option<f64>,
	last_screen_w: u32,
	last_screen_h: u32,
	last_buttons: u8,
	subpixel: SubpixelDelta,
	active_transport: MouseTransport,
	/// True for Windows CE guests: bypasses 2px ballistic-avoidance splitting and clamps PS/2
	/// deltas (including homing) strictly to `[-127, 127]` so CE's PS/2 driver never overflows
	/// or gets flooded by dozens of micro-packets per sweep.
	wince_mode: bool,
}

impl Default for MouseRouter {
	fn default() -> Self {
		Self {
			host_dom_cursor_active: true,
			vmmouse_absolute: false,
			vmmouse_last_queue_len: 0,
			vmmouse_unpolled_events: 0,
			vmmouse_stalled: false,
			last_x: None,
			last_y: None,
			last_screen_w: 0,
			last_screen_h: 0,
			last_buttons: 0,
			subpixel: SubpixelDelta::default(),
			active_transport: MouseTransport::None,
			wince_mode: false,
		}
	}
}

impl MouseRouter {
	pub fn reset(&mut self) {
		self.vmmouse_last_queue_len = 0;
		self.vmmouse_unpolled_events = 0;
		self.vmmouse_stalled = false;
		self.last_x = None;
		self.last_y = None;
		self.last_screen_w = 0;
		self.last_screen_h = 0;
		self.last_buttons = 0;
		self.subpixel.reset();
		self.active_transport = MouseTransport::None;
	}

	fn observe_vmmouse_poll(&mut self, vmmouse: Option<&VmMouse>) {
		let Some(vm) = vmmouse else {
			return;
		};
		let qlen = vm.queue_len();
		if !vm.is_absolute_active() {
			self.vmmouse_last_queue_len = qlen;
			self.vmmouse_unpolled_events = 0;
			self.vmmouse_stalled = false;
			return;
		}
		if qlen < self.vmmouse_last_queue_len || (qlen == 0 && self.vmmouse_last_queue_len > 0) {
			self.vmmouse_unpolled_events = 0;
			self.vmmouse_stalled = false;
		}
		self.vmmouse_last_queue_len = qlen;
	}

	fn record_vmmouse_push(&mut self, qlen_before: usize, qlen_after: usize) {
		if qlen_before > 0 && qlen_before >= self.vmmouse_last_queue_len {
			self.vmmouse_unpolled_events = self.vmmouse_unpolled_events.saturating_add(1);
			if self.vmmouse_unpolled_events >= VMMOUSE_UNPOLLED_FALLBACK_THRESHOLD {
				self.vmmouse_stalled = true;
			}
		}
		self.vmmouse_last_queue_len = qlen_after;
	}

	pub fn active_transport(&self) -> MouseTransport {
		self.active_transport
	}

	/// Enables or disables Windows CE PS/2 handling (1-packet `[-127, 127]` deltas without
	/// 2px micro-packet splitting, and `[-127, 127]` clamped homing steps).
	pub fn set_wince_mode(&mut self, enabled: bool) {
		self.wince_mode = enabled;
	}

	pub fn wince_mode(&self) -> bool {
		self.wince_mode
	}

	/// Returns true when `wince_mode` is enabled or when the chipset matches Windows CE's
	/// unique PIC vector bases (`0x40`/`0x48`), preventing stale host era flags from routing
	/// CE 7/2013 guests to `UsbTablet` or disabling 2x-accel compensation.
	#[inline]
	fn is_wince_chip(&self, chip: &Chipset) -> bool {
		self.wince_mode || (chip.pic[0].vector_base == 0x40 && chip.pic[1].vector_base == 0x48)
	}

	pub fn last_pos(&self) -> Option<(u32, u32)> {
		match (self.last_x, self.last_y) {
			(Some(x), Some(y)) => Some((x.max(0.0).round() as u32, y.max(0.0).round() as u32)),
			_ => None,
		}
	}

	/// Updates the tracked guest pointer position (used when kernel-RAM sync writes coordinates
	/// directly and sends a 1-count PS/2 nudge, so `last_pos()` stays aligned with the host cursor).
	pub fn set_last_pos(&mut self, x: f64, y: f64) {
		self.last_x = Some(x.max(0.0));
		self.last_y = Some(y.max(0.0));
	}

	/// Encodes a PS/2 relative delta `(dx, dy)` (PS/2 Y-up) for Windows CE's `kbdmouse.dll`,
	/// which applies exact 2x acceleration to any axis with `|d| >= 7` (`MouseThreshold1 = 6`).
	/// Uses minimal packets (never overshooting the target pixel):
	/// - `|r| >= 14`: sends `(r / 2).clamp(-127, 127)` (CE doubles it to `2 * s` exact pixels).
	/// - `7 <= |r| <= 13`: sends `6 * sign` (CE moves 6 px at 1x, leaving `|r| <= 7`).
	/// - `|r| <= 6`: sends `r` (CE moves `r` px at 1x).
	/// Only the final packet carries the new button state.
	fn wince_axis_step(rem: i32) -> (i32, i32) {
		let abs = rem.abs();
		let step = if abs == 0 {
			0
		} else if abs <= 6 {
			rem
		} else if abs <= 13 {
			6 * rem.signum()
		} else {
			(rem / 2).clamp(-127, 127)
		};
		let moved = if step.abs() >= 7 { step * 2 } else { step };
		(step, moved)
	}

	fn push_ps2_wince_exact(chip: &mut Chipset, dx: i32, dy: i32, buttons: u8, prev_buttons: u8) {
		let mut rx = dx;
		let mut ry = dy;
		if rx == 0 && ry == 0 {
			chip.push_mouse(0, 0, buttons);
			return;
		}
		while rx != 0 || ry != 0 {
			let (sx, mx) = Self::wince_axis_step(rx);
			let (sy, my) = Self::wince_axis_step(ry);
			rx -= mx;
			ry -= my;
			let b = if rx == 0 && ry == 0 { buttons } else { prev_buttons };
			chip.push_mouse(sx, sy, b);
		}
	}

	fn push_ps2_delta(&self, chip: &mut Chipset, dx: i32, dy: i32, buttons: u8, prev_buttons: u8) {
		if self.is_wince_chip(chip) {
			Self::push_ps2_wince_exact(chip, dx, dy, buttons, prev_buttons);
		} else {
			Self::push_ps2_unaccel(chip, dx, dy, buttons, prev_buttons);
		}
	}

	fn push_ps2_home(&self, chip: &mut Chipset, w: u32, h: u32, buttons: u8) {
		let hx = -(w as i32 + 32);
		let hy = h as i32 + 32;
		if self.is_wince_chip(chip) {
			Self::push_ps2_wince_exact(chip, hx, hy, buttons, buttons);
		} else {
			Self::push_ps2_unaccel(chip, hx, hy, buttons, buttons);
		}
	}

	/// Splits a PS/2 relative delta `(dx, dy)` (PS/2 Y-up sign) into sequential PS/2 packets:
	/// - Small deltas (up to `MAX_UNACCEL_MOUSE_STEP * MAX_PS2_UNACCEL_PACKETS`, 24 px) use
	///   `MAX_UNACCEL_MOUSE_STEP` (2 px) micro-packets so Windows 9x/NT/2k/XP never applies
	///   ballistic pointer acceleration.
	/// - Large jumps split into `(-127..=127)` signed 8-bit delta packets so they respect the
	///   PS/2 8042 aux queue and guest driver ring-buffer capacity instead of evicting packets.
	fn push_ps2_unaccel(chip: &mut Chipset, dx: i32, dy: i32, buttons: u8, prev_buttons: u8) {
		const MAX_PS2_PACKET_STEP: i32 = 127;
		let limit = MAX_PS2_PACKET_STEP;
		let mut rx = dx;
		let mut ry = dy;
		if rx == 0 && ry == 0 {
			chip.push_mouse(0, 0, buttons);
			return;
		}
		while rx != 0 || ry != 0 {
			let sx = rx.clamp(-limit, limit);
			let sy = ry.clamp(-limit, limit);
			rx -= sx;
			ry -= sy;
			let b = if rx == 0 && ry == 0 { buttons } else { prev_buttons };
			chip.push_mouse(sx, sy, b);
		}
	}

	/// Selects the single highest-priority active mouse transport.
	pub fn select_transport(&self, chip: &Chipset, serial_mouse: &SerialMouse, inport_mouse: &InPortMouse, usb_tablet: &UsbTablet, vmm_dev: &VBoxVmmDev, win32k: &Win32kHle) -> MouseTransport {
		self.select_transport_with_vmmouse(chip, serial_mouse, inport_mouse, usb_tablet, vmm_dev, win32k, None)
	}

	/// Selects the single highest-priority active mouse transport, checking `vmmouse` when supplied.
	pub fn select_transport_with_vmmouse(
		&self,
		chip: &Chipset,
		serial_mouse: &SerialMouse,
		inport_mouse: &InPortMouse,
		usb_tablet: &UsbTablet,
		vmm_dev: &VBoxVmmDev,
		win32k: &Win32kHle,
		vmmouse: Option<&VmMouse>,
	) -> MouseTransport {
		if win32k.enabled && win32k.is_input_trapped() && chip.aux_reporting() {
			return MouseTransport::Win32kHle;
		}
		if vmmdev_mouse_active(vmm_dev) {
			return MouseTransport::VBoxVmmDev;
		}
		let vmmouse_active = vmmouse
			.map(|vm| vm.is_absolute_active() && !self.vmmouse_stalled)
			.unwrap_or(self.vmmouse_absolute && !self.vmmouse_stalled);
		if vmmouse_active {
			return MouseTransport::VmMouse;
		}
		// WinCE USB HID mouse drivers interpret the 0..32767 tablet coordinates as signed relative
		// deltas, pinning the cursor to the bottom-right corner. Prefer PS/2 AUX when active.
		if usb_tablet.is_active() && !(self.is_wince_chip(chip) && chip.aux_reporting()) {
			return MouseTransport::UsbTablet;
		}
		if chip.aux_reporting() {
			return MouseTransport::Ps2Aux;
		}
		if serial_mouse.is_listening() {
			return MouseTransport::SerialMouse;
		}
		if inport_mouse.is_listening() {
			return MouseTransport::InPortMouse;
		}
		MouseTransport::Int33
	}

	fn sync_bios_mouse(bios: &mut Bios, x: f64, y: f64, screen_w: u32, screen_h: u32, buttons: u8) {
		bios.update_mouse_state(x, y, screen_w, screen_h, buttons);
	}

	fn dispatch_relative_from_abs<F>(&mut self, tx: f64, ty: f64, btn: u8, mut emit: F)
	where
		F: FnMut(bool, f64, f64, u8, u8),
	{
		if let (Some(lx), Some(ly)) = (self.last_x, self.last_y) {
			let (ix, iy) = self.subpixel.add(tx - lx, ty - ly);
			if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
				emit(false, ix, iy, btn, self.last_buttons);
			}
			return;
		}
		// Home into top-left corner and move to (tx, ty) before asserting a new button
		// so a first-call click-without-hover lands at (tx, ty).
		emit(true, 0.0, 0.0, self.last_buttons, self.last_buttons);
		let (ix, iy) = self.subpixel.add(tx, ty);
		if ix != 0.0 || iy != 0.0 {
			emit(false, ix, iy, self.last_buttons, self.last_buttons);
		}
		if btn != self.last_buttons {
			emit(false, 0.0, 0.0, btn, self.last_buttons);
		}
	}

	/// Routes an absolute host pointer position `(x, y)` in guest pixels to the single winning transport.
	pub fn move_abs(&mut self, t: &mut MouseTargets<'_>, x: f64, y: f64, buttons: u8) -> MouseTransport {
		self.move_abs_with_vmmouse(t, None, x, y, buttons)
	}

	/// Routes an absolute host pointer position `(x, y)` in guest pixels, including `VmMouse` when present.
	pub fn move_abs_with_vmmouse(&mut self, t: &mut MouseTargets<'_>, vmmouse: Option<&mut VmMouse>, x: f64, y: f64, buttons: u8) -> MouseTransport {
		let w = t.screen_w.max(1);
		let h = t.screen_h.max(1);
		let tx = x.clamp(0.0, (w - 1) as f64);
		let ty = y.clamp(0.0, (h - 1) as f64);
		let btn = buttons & 7;

		self.observe_vmmouse_poll(vmmouse.as_deref());
		let mut transport = self.select_transport_with_vmmouse(t.chip, t.serial_mouse, t.inport_mouse, t.usb_tablet, t.vmm_dev, t.win32k, vmmouse.as_deref());
		if transport != self.active_transport || (self.last_screen_w != 0 && (self.last_screen_w != w || self.last_screen_h != h)) {
			self.subpixel.reset();
			if self.last_screen_w != 0 && (self.last_screen_w != w || self.last_screen_h != h) {
				// Re-home relative transports when the guest switches display resolution.
				self.last_x = None;
				self.last_y = None;
			}
			self.active_transport = transport;
		}
		self.last_screen_w = w;
		self.last_screen_h = h;

		match transport {
			MouseTransport::Win32kHle => {
				t.win32k.push_mouse(tx.round() as i32, ty.round() as i32, btn, 0, w, h);
				if t.chip.kbd_queue_len().1 == 0 {
					t.chip.push_mouse(0, 0, 0);
				}
			}
			MouseTransport::VBoxVmmDev => {
				let vx = scale_to_vmmdev_coord(tx, w);
				let vy = scale_to_vmmdev_coord(ty, h);
				t.vmm_dev.set_mouse_position(t.irq, vx, vy);
				// VBoxVmmDev reports absolute coordinates; button edges go as zero-delta PS/2 packets.
				if btn != self.last_buttons && t.chip.aux_reporting() {
					t.chip.push_mouse(0, 0, btn);
				}
			}
			MouseTransport::VmMouse => {
				if let Some(vm) = vmmouse {
					let qlen_before = vm.queue_len();
					if vm.set_absolute_position(tx, ty, w, h, btn, 0) && t.chip.aux_reporting() {
						self.record_vmmouse_push(qlen_before, vm.queue_len());
						if self.vmmouse_stalled {
							// Guest never polled 0x5658/0x5659: fall back to relative PS/2 packets
							// instead of locking the guest into zero-delta doorbells.
							let (dx, dy) = match (self.last_x, self.last_y) {
								(Some(lx), Some(ly)) => (tx - lx, ty - ly),
								_ => {
									self.push_ps2_home(t.chip, w, h, 0);
									(tx, ty)
								}
							};
							let (ix, iy) = self.subpixel.add(dx, dy);
							if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
								self.push_ps2_delta(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
							}
							transport = MouseTransport::Ps2Aux;
							self.active_transport = MouseTransport::Ps2Aux;
						} else {
							t.chip.push_mouse(0, 0, btn);
						}
					}
				} else if t.chip.aux_reporting() {
					let (dx, dy) = match (self.last_x, self.last_y) {
						(Some(lx), Some(ly)) => (tx - lx, ty - ly),
						_ => {
							self.push_ps2_home(t.chip, w, h, 0);
							(tx, ty)
						}
					};
					let (ix, iy) = self.subpixel.add(dx, dy);
					if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
						self.push_ps2_delta(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
					}
				}
			}
			MouseTransport::UsbTablet => {
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				t.usb_tablet.set_absolute_position(&mut ctx, tx, ty, w as f64, h as f64, btn, 0.0);
			}
			MouseTransport::Ps2Aux => {
				// Ensure IRQ12 is unmasked in i8042 command byte before pushing packets;
				// snapshots such as winxp-x64 can have aux_reporting=true with commandByte=0x45.
				if (t.chip.kbd_command & 2) == 0 {
					t.chip.set_aux_state(true, true, Some(true));
				}
				let wince = self.is_wince_chip(t.chip);
				self.dispatch_relative_from_abs(tx, ty, btn, |is_home, ix, iy, b, prev| {
					if is_home {
						if wince {
							Self::push_ps2_wince_exact(t.chip, -(w as i32 + 32), h as i32 + 32, b, b);
						} else {
							t.chip.push_mouse(-(w as i32 + 32), h as i32 + 32, b);
						}
					} else if wince {
						Self::push_ps2_wince_exact(t.chip, ix as i32, -(iy as i32), b, prev);
					} else {
						Self::push_ps2_unaccel(t.chip, ix as i32, -(iy as i32), b, prev);
					}
				});
			}
			MouseTransport::SerialMouse => {
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				self.dispatch_relative_from_abs(tx, ty, btn, |is_home, ix, iy, b, _| {
					if is_home {
						t.serial_mouse.reset_fraction();
						t.serial_mouse.on_pointer_move(&mut ctx, -(w as f64 + 32.0), -(h as f64 + 32.0), b, 127.0);
					} else {
						let step = if ix.abs().max(iy.abs()) > 24.0 { 127.0 } else { MAX_UNACCEL_MOUSE_STEP as f64 };
						t.serial_mouse.on_pointer_move(&mut ctx, ix, iy, b, step);
					}
				});
			}
			MouseTransport::InPortMouse => {
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				self.dispatch_relative_from_abs(tx, ty, btn, |is_home, ix, iy, b, _| {
					if is_home {
						t.inport_mouse.reset_fraction();
						t.inport_mouse.on_homing_move(&mut ctx, -(w as f64 + 32.0), -(h as f64 + 32.0), b);
					} else {
						t.inport_mouse.on_pointer_move(&mut ctx, ix, iy, b);
					}
				});
			}
			MouseTransport::Int33 | MouseTransport::None => {
				if t.chip.aux_enabled() {
					// Snapshots such as winxp-x64 have no active absolute transport and can have
					// PS/2 aux enabled with reporting still off. Enable reporting and IRQ12 so
					// relative packets synthesized from (tx, ty) are delivered instead of dropped.
					if !t.chip.aux_reporting() || (t.chip.kbd_command & 2) == 0 {
						t.chip.set_aux_state(true, true, Some(true));
					}
					let wince = self.is_wince_chip(t.chip);
					self.dispatch_relative_from_abs(tx, ty, btn, |is_home, ix, iy, b, prev| {
						if is_home {
							if wince {
								Self::push_ps2_wince_exact(t.chip, -(w as i32 + 32), h as i32 + 32, b, b);
							} else {
								t.chip.push_mouse(-(w as i32 + 32), h as i32 + 32, b);
							}
						} else if wince {
							Self::push_ps2_wince_exact(t.chip, ix as i32, -(iy as i32), b, prev);
						} else {
							Self::push_ps2_unaccel(t.chip, ix as i32, -(iy as i32), b, prev);
						}
					});
					transport = MouseTransport::Ps2Aux;
					self.active_transport = MouseTransport::Ps2Aux;
				} else {
					Self::sync_bios_mouse(t.bios, tx, ty, w, h, btn);
				}
			}
		}

		self.last_x = Some(tx);
		self.last_y = Some(ty);
		self.last_buttons = btn;
		transport
	}

	/// Routes relative mouse motion `(dx, dy)` (right/down positive) to the single winning transport.
	pub fn move_rel(&mut self, t: &mut MouseTargets<'_>, dx: f64, dy: f64, buttons: u8) -> MouseTransport {
		self.move_rel_with_vmmouse(t, None, dx, dy, buttons)
	}

	/// Routes relative mouse motion `(dx, dy)` (right/down positive), including `VmMouse` when present.
	pub fn move_rel_with_vmmouse(&mut self, t: &mut MouseTargets<'_>, vmmouse: Option<&mut VmMouse>, dx: f64, dy: f64, buttons: u8) -> MouseTransport {
		let w = t.screen_w.max(1);
		let h = t.screen_h.max(1);
		let btn = buttons & 7;
		self.observe_vmmouse_poll(vmmouse.as_deref());
		let mut transport = self.select_transport_with_vmmouse(t.chip, t.serial_mouse, t.inport_mouse, t.usb_tablet, t.vmm_dev, t.win32k, vmmouse.as_deref());
		if transport != self.active_transport || (self.last_screen_w != 0 && (self.last_screen_w != w || self.last_screen_h != h)) {
			self.subpixel.reset();
			if self.last_screen_w != 0 && (self.last_screen_w != w || self.last_screen_h != h) {
				// Re-home relative transports when the guest switches display resolution.
				self.last_x = None;
				self.last_y = None;
			}
			self.active_transport = transport;
		}
		self.last_screen_w = w;
		self.last_screen_h = h;

		// Do not synthesize a screen-center coordinate when no absolute position has been
		// established yet (or right after a resolution change reset last_x/last_y to None).
		let next_pos = match (self.last_x, self.last_y) {
			(Some(lx), Some(ly)) => Some(((lx + dx).clamp(0.0, (w - 1) as f64), (ly + dy).clamp(0.0, (h - 1) as f64))),
			_ => None,
		};
		let mut update_buttons = true;

		match transport {
			MouseTransport::Win32kHle => {
				if let Some((nx, ny)) = next_pos {
					t.win32k.push_mouse(nx.round() as i32, ny.round() as i32, btn, 0, w, h);
					if t.chip.kbd_queue_len().1 == 0 {
						t.chip.push_mouse(0, 0, 0);
					}
				} else {
					update_buttons = false;
				}
			}
			MouseTransport::VBoxVmmDev => {
				if let Some((nx, ny)) = next_pos {
					let vx = scale_to_vmmdev_coord(nx, w);
					let vy = scale_to_vmmdev_coord(ny, h);
					t.vmm_dev.set_mouse_position(t.irq, vx, vy);
					if btn != self.last_buttons && t.chip.aux_reporting() {
						t.chip.push_mouse(0, 0, btn);
					}
				} else if btn != self.last_buttons && t.chip.aux_reporting() {
					t.chip.push_mouse(0, 0, btn);
				} else if btn != self.last_buttons {
					update_buttons = false;
				}
			}
			MouseTransport::VmMouse => {
				if let Some(vm) = vmmouse {
					let qlen_before = vm.queue_len();
					let pushed = if dx == 0.0 && dy == 0.0 {
						btn != self.last_buttons && vm.push_relative_packet(0, 0, btn, 0)
					} else if let Some((nx, ny)) = next_pos {
						vm.set_absolute_position(nx, ny, w, h, btn, 0)
					} else {
						let (ix, iy) = self.subpixel.add(dx, dy);
						(ix != 0.0 || iy != 0.0 || btn != self.last_buttons)
							&& vm.push_relative_packet(ix as i32, iy as i32, btn, 0)
					};
					if pushed && t.chip.aux_reporting() {
						self.record_vmmouse_push(qlen_before, vm.queue_len());
						if self.vmmouse_stalled {
							let (ix, iy) = self.subpixel.add(dx, dy);
							if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
								self.push_ps2_delta(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
							}
							transport = MouseTransport::Ps2Aux;
							self.active_transport = MouseTransport::Ps2Aux;
						} else {
							t.chip.push_mouse(0, 0, btn);
						}
					}
				} else if t.chip.aux_reporting() {
					let (ix, iy) = self.subpixel.add(dx, dy);
					if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
						self.push_ps2_delta(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
					}
				}
			}
			MouseTransport::UsbTablet => {
				if let Some((nx, ny)) = next_pos {
					let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
					t.usb_tablet.set_absolute_position(&mut ctx, nx, ny, w as f64, h as f64, btn, 0.0);
				} else {
					update_buttons = false;
				}
			}
			MouseTransport::Ps2Aux => {
				if (t.chip.kbd_command & 2) == 0 {
					t.chip.set_aux_state(true, true, Some(true));
				}
				let (ix, iy) = self.subpixel.add(dx, dy);
				if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
					self.push_ps2_delta(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
				}
			}
			MouseTransport::SerialMouse => {
				let (ix, iy) = self.subpixel.add(dx, dy);
				if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
					let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
					t.serial_mouse.on_pointer_move(&mut ctx, ix, iy, btn, MAX_UNACCEL_MOUSE_STEP as f64);
				}
			}
			MouseTransport::InPortMouse => {
				let (ix, iy) = self.subpixel.add(dx, dy);
				if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
					let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
					t.inport_mouse.on_pointer_move(&mut ctx, ix, iy, btn);
				}
			}
			MouseTransport::Int33 | MouseTransport::None => {
				if t.chip.aux_enabled() {
					if !t.chip.aux_reporting() || (t.chip.kbd_command & 2) == 0 {
						t.chip.set_aux_state(true, true, Some(true));
					}
					let (ix, iy) = self.subpixel.add(dx, dy);
					if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
						self.push_ps2_delta(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
					}
					transport = MouseTransport::Ps2Aux;
					self.active_transport = MouseTransport::Ps2Aux;
				} else if let Some((nx, ny)) = next_pos {
					Self::sync_bios_mouse(t.bios, nx, ny, w, h, btn);
				} else {
					update_buttons = false;
				}
			}
		}

		if let Some((nx, ny)) = next_pos {
			self.last_x = Some(nx);
			self.last_y = Some(ny);
		}
		if update_buttons {
			self.last_buttons = btn;
		}
		transport
	}

	/// Sends a button state update without movement.
	pub fn set_buttons(&mut self, t: &mut MouseTargets<'_>, buttons: u8) -> MouseTransport {
		self.move_rel(t, 0.0, 0.0, buttons)
	}

	/// Sends a button state update without movement, including `VmMouse` when present.
	pub fn set_buttons_with_vmmouse(&mut self, t: &mut MouseTargets<'_>, vmmouse: Option<&mut VmMouse>, buttons: u8) -> MouseTransport {
		self.move_rel_with_vmmouse(t, vmmouse, 0.0, 0.0, buttons)
	}

	/// Routes mouse wheel notches (positive down toward user) to the single winning transport.
	pub fn wheel(&mut self, t: &mut MouseTargets<'_>, notches: i32) -> bool {
		self.wheel_with_vmmouse(t, None, notches)
	}

	/// Routes mouse wheel notches (positive down toward user), including `VmMouse` when present.
	pub fn wheel_with_vmmouse(&mut self, t: &mut MouseTargets<'_>, vmmouse: Option<&mut VmMouse>, notches: i32) -> bool {
		let n = notches.clamp(-127, 127);
		if n == 0 {
			return false;
		}
		let w = t.screen_w.max(1);
		let h = t.screen_h.max(1);
		let transport = self.select_transport_with_vmmouse(t.chip, t.serial_mouse, t.inport_mouse, t.usb_tablet, t.vmm_dev, t.win32k, vmmouse.as_deref());
		self.active_transport = transport;
		match transport {
			MouseTransport::Win32kHle => {
				let x = self.last_x.unwrap_or((w / 2) as f64).round() as i32;
				let y = self.last_y.unwrap_or((h / 2) as f64).round() as i32;
				t.win32k.push_mouse(x, y, self.last_buttons, -n * 120, w, h);
				if t.chip.kbd_queue_len().1 == 0 {
					t.chip.push_mouse(0, 0, self.last_buttons);
				}
				true
			}
			MouseTransport::VmMouse => {
				if let Some(vm) = vmmouse {
					if vm.push_relative_packet(0, 0, self.last_buttons, n) {
						if t.chip.aux_reporting() {
							t.chip.push_mouse(0, 0, self.last_buttons);
						}
						return true;
					}
				}
				if t.chip.aux_reporting() && t.chip.push_mouse_wheel(n, self.last_buttons) {
					true
				} else if t.usb_tablet.is_active() {
					let x = self.last_x.unwrap_or((w / 2) as f64);
					let y = self.last_y.unwrap_or((h / 2) as f64);
					let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
					t.usb_tablet.set_absolute_position(&mut ctx, x, y, w as f64, h as f64, self.last_buttons, -n as f64);
					true
				} else {
					false
				}
			}
			MouseTransport::UsbTablet => {
				let x = self.last_x.unwrap_or((w / 2) as f64);
				let y = self.last_y.unwrap_or((h / 2) as f64);
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				t.usb_tablet.set_absolute_position(&mut ctx, x, y, w as f64, h as f64, self.last_buttons, -n as f64);
				true
			}
			MouseTransport::Ps2Aux => {
				if t.chip.push_mouse_wheel(n, self.last_buttons) {
					true
				} else if t.usb_tablet.is_active() {
					let x = self.last_x.unwrap_or((w / 2) as f64);
					let y = self.last_y.unwrap_or((h / 2) as f64);
					let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
					t.usb_tablet.set_absolute_position(&mut ctx, x, y, w as f64, h as f64, self.last_buttons, -n as f64);
					true
				} else if t.win32k.enabled && t.win32k.is_input_trapped() && t.chip.aux_reporting() {
					let x = self.last_x.unwrap_or((w / 2) as f64).round() as i32;
					let y = self.last_y.unwrap_or((h / 2) as f64).round() as i32;
					t.win32k.push_mouse(x, y, self.last_buttons, -n * 120, w, h);
					true
				} else {
					false
				}
			}
			_ => {
				// VBoxVmmDev has no native wheel field: prefer PS/2 IntelliMouse when negotiated,
				// then USB HID tablet or Win32k HRT so wheel events never drop silently.
				if t.chip.aux_reporting() && t.chip.push_mouse_wheel(n, self.last_buttons) {
					true
				} else if t.usb_tablet.is_active() {
					let x = self.last_x.unwrap_or((w / 2) as f64);
					let y = self.last_y.unwrap_or((h / 2) as f64);
					let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
					t.usb_tablet.set_absolute_position(&mut ctx, x, y, w as f64, h as f64, self.last_buttons, -n as f64);
					true
				} else if t.win32k.enabled && t.win32k.is_input_trapped() && t.chip.aux_reporting() {
					let x = self.last_x.unwrap_or((w / 2) as f64).round() as i32;
					let y = self.last_y.unwrap_or((h / 2) as f64).round() as i32;
					t.win32k.push_mouse(x, y, self.last_buttons, -n * 120, w, h);
					true
				} else {
					false
				}
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Modern Windows (Win7 / 8.1 / 10 / 11) Cursor Blanking & Restore
// Native Rust port of src/dos/guestCursorModern.ts
// ---------------------------------------------------------------------------

const OCR_FIRST: u32 = 32512;
const OCR_LAST: u32 = 32672;
const RT_CURSOR: u32 = 1;
const CURSORF_ACON: u32 = 0x8;
#[cfg(target_arch = "wasm32")]
const SLICE_WORDS: usize = (4 * 1024 * 1024) >> 2;
#[cfg(not(target_arch = "wasm32"))]
const SLICE_WORDS: usize = (32 * 1024 * 1024) >> 2;
// Allow skipping all-zero 4 KiB pages without exhausting the per-tick non-zero work budget.
const SLICE_MAX_SPAN_WORDS: usize = SLICE_WORDS * 16;
const MAX_CANDIDATES: usize = 32;
const POS_WINDOW_WORDS: isize = 0x800 >> 2;
const POOL_TAG_GHAB: u32 = 0x6261_6847;
const POOL_TAG_USCU: u32 = 0x7563_7355;
const GDI_TYPE_BITMAP: u32 = 5;
const MAX_ACON_FRAMES: u32 = 128;
const UNCONFIRMED_LIMIT: u32 = 8;

fn advance_slice_end<M: CursorMem + ?Sized>(ram: &M, start: usize, end_limit: usize) -> usize {
	let span_cap = end_limit.min(start.saturating_add(SLICE_MAX_SPAN_WORDS));
	let mut i = start;
	let mut nonzero = 0usize;
	while i < span_cap && nonzero < SLICE_WORDS {
		let byte_off = i * 4;
		if (byte_off & 0xFFF) == 0 {
			let cur_page = byte_off >> 12;
			let next_page = ram.next_candidate_page(cur_page);
			if next_page > cur_page {
				i = (next_page << 10).min(span_cap);
				continue;
			}
		}
		let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(span_cap);
		let aligned = (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.byte_len();
		let is_zero = if aligned {
			ram.page_ro(byte_off).is_none_or(is_all_zero)
		} else {
			false
		};
		if !is_zero {
			nonzero += page_end - i;
		}
		i = page_end;
	}
	i.min(end_limit)
}

const KNOWN_PAIR_ADDRESSES: &[usize] = &[
	0x0E8D_1D80, // TinyVista (clean)
	0x0EA4_4D80, // TinyVista (legacy)
	0x1E1F_46C0, // Tiny 7 (live)
	0x1EDD_86C0, // Tiny 7 (legacy)
	0x01D9_647C, // Tiny 10
	0x0D09_FE40, // Tiny 11 (resnapped)
	0x0199_DE40, // Tiny 11 (legacy)
	0x5D1C_E978, // Tiny 8.1 (resnapped)
	0x03E7_6978, // Tiny 8.1 (legacy)
];

/// Maps Windows OCR_ system cursor resource id to the cursor set filename stem.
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModernCursorShape {
	pub resource_id: u32,
	pub name: Option<&'static str>,
	pub hidden: bool,
	pub animated: bool,
}

#[derive(Clone, Copy, Debug)]
struct CursorObject {
	id: u32,
	acon: bool,
}

/// Decoded live guest cursor bitmap in straight-alpha RGBA for host overlay rendering.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuestCursorBitmap {
	pub width: u32,
	pub height: u32,
	pub hot_x: i32,
	pub hot_y: i32,
	pub rgba: Vec<u8>,
	pub seq: u64,
}

#[derive(Clone, Debug)]
struct SavedSurfaceBitmap {
	width: u32,
	height: u32,
	ldelta: i32,
	bytes: Vec<u8>,
	is_mono_mask: bool,
}

/// Returns true when straight-alpha RGBA cursor pixels contain both visible and transparent
/// pixels and are not mostly opaque black (which indicates a broken/unmasked black-box bitmap).
pub fn is_valid_cursor_rgba(rgba: &[u8]) -> bool {
	let pixels = rgba.chunks_exact(4);
	let total = pixels.len();
	if total == 0 {
		return false;
	}
	let mut visible = 0usize;
	let mut transparent = 0usize;
	let mut opaque_black = 0usize;
	for p in pixels {
		let (r, g, b, a) = (p[0], p[1], p[2], p[3]);
		if a == 0 {
			transparent += 1;
		} else {
			visible += 1;
			if r < 16 && g < 16 && b < 16 && a > 200 {
				opaque_black += 1;
			}
		}
	}
	if visible == 0 || transparent == 0 {
		return false;
	}
	if opaque_black.saturating_mul(4) >= total.saturating_mul(3) {
		return false;
	}
	true
}

/// Decodes a 1bpp double-height AND/XOR monochrome cursor bitmap into straight RGBA.
/// Inverted XOR pixels (and=1, xor=1, such as I-beam) render opaque black with a crisp
/// 4-neighbor opaque white outline on transparent pixels so they stay visible on any background.
fn decode_mono_and_xor_cursor(
	width: u32,
	height: u32,
	ldelta: i32,
	bytes: &[u8],
	hot_x: i32,
	hot_y: i32,
) -> Option<(u32, u32, i32, i32, Vec<u8>)> {
	if width == 0 || width > 256 || height < 2 || (height & 1) != 0 || height > 512 {
		return None;
	}
	let h = height / 2;
	let stride = ldelta.unsigned_abs() as usize;
	let min_stride = (width as usize).div_ceil(8);
	if stride < min_stride {
		return None;
	}
	let needed = stride.checked_mul(height as usize)?;
	if bytes.len() < needed {
		return None;
	}
	let w = width as usize;
	let hh = h as usize;
	let mut rgba = vec![0u8; w * hh * 4];
	let mut invert_mask = vec![false; w * hh];
	for y in 0..hh {
		let and_row = &bytes[y * stride..(y + 1) * stride];
		let xor_row = &bytes[(hh + y) * stride..(hh + y + 1) * stride];
		for x in 0..w {
			let bit = 0x80u8 >> (x & 7);
			let bi = x >> 3;
			let and_bit = (and_row[bi] & bit) != 0;
			let xor_bit = (xor_row[bi] & bit) != 0;
			let idx = y * w + x;
			let pi = idx * 4;
			match (and_bit, xor_bit) {
				(false, false) => {
					rgba[pi] = 0;
					rgba[pi + 1] = 0;
					rgba[pi + 2] = 0;
					rgba[pi + 3] = 255;
				}
				(false, true) => {
					rgba[pi] = 255;
					rgba[pi + 1] = 255;
					rgba[pi + 2] = 255;
					rgba[pi + 3] = 255;
				}
				(true, false) => {
					// Transparent
				}
				(true, true) => {
					rgba[pi] = 0;
					rgba[pi + 1] = 0;
					rgba[pi + 2] = 0;
					rgba[pi + 3] = 255;
					invert_mask[idx] = true;
				}
			}
		}
	}
	// Add a crisp white outline around inverted (XOR) pixels where neighboring pixels are transparent.
	if invert_mask.iter().any(|&v| v) {
		for y in 0..hh {
			for x in 0..w {
				let idx = y * w + x;
				if rgba[idx * 4 + 3] != 0 {
					continue;
				}
				let mut near_inv = false;
				for (dx, dy) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
					let nx = x as isize + dx;
					let ny = y as isize + dy;
					if nx >= 0 && ny >= 0 && (nx as usize) < w && (ny as usize) < hh {
						if invert_mask[ny as usize * w + nx as usize] {
							near_inv = true;
							break;
						}
					}
				}
				if near_inv {
					let pi = idx * 4;
					rgba[pi] = 255;
					rgba[pi + 1] = 255;
					rgba[pi + 2] = 255;
					rgba[pi + 3] = 255;
				}
			}
		}
	}
	if !is_valid_cursor_rgba(&rgba) {
		return None;
	}
	let hx = hot_x.clamp(0, width.saturating_sub(1) as i32);
	let hy = hot_y.clamp(0, h.saturating_sub(1) as i32);
	Some((width, h, hx, hy, rgba))
}

#[inline]
fn mono_mask_bit(mask: &SavedSurfaceBitmap, x: usize, y: usize) -> bool {
	let stride = mask.ldelta.unsigned_abs() as usize;
	let row_off = y.saturating_mul(stride);
	let bi = row_off.saturating_add(x >> 3);
	if bi >= mask.bytes.len() {
		return true;
	}
	(mask.bytes[bi] & (0x80u8 >> (x & 7))) != 0
}

fn decode_color_cursor(
	color: &SavedSurfaceBitmap,
	mask: Option<&SavedSurfaceBitmap>,
	hot_x: i32,
	hot_y: i32,
) -> Option<(u32, u32, i32, i32, Vec<u8>)> {
	let width = color.width;
	let height = color.height;
	if width == 0 || width > 256 || height == 0 || height > 256 {
		return None;
	}
	let stride = color.ldelta.unsigned_abs() as usize;
	let needed = stride.checked_mul(height as usize)?;
	if color.bytes.len() < needed {
		return None;
	}
	let w = width as usize;
	let h = height as usize;
	let bpp_bytes = stride / w;
	let mut rgba = vec![0u8; w * h * 4];
	let use_mask = mask.filter(|m| m.height >= height && m.width >= width);

	if bpp_bytes >= 4 {
		let mut has_alpha = false;
		for y in 0..h {
			let row = &color.bytes[y * stride..(y + 1) * stride];
			for x in 0..w {
				if row[x * 4 + 3] != 0 {
					has_alpha = true;
					break;
				}
			}
			if has_alpha {
				break;
			}
		}
		if !has_alpha && use_mask.is_none() {
			return None;
		}
		for y in 0..h {
			let row = &color.bytes[y * stride..(y + 1) * stride];
			for x in 0..w {
				let b = row[x * 4];
				let g = row[x * 4 + 1];
				let r = row[x * 4 + 2];
				let a = if has_alpha {
					row[x * 4 + 3]
				} else if let Some(m) = use_mask {
					if mono_mask_bit(m, x, y) { 0 } else { 255 }
				} else {
					return None;
				};
				let pi = (y * w + x) * 4;
				rgba[pi] = r;
				rgba[pi + 1] = g;
				rgba[pi + 2] = b;
				rgba[pi + 3] = a;
			}
		}
	} else if bpp_bytes == 3 {
		for y in 0..h {
			let row = &color.bytes[y * stride..(y + 1) * stride];
			for x in 0..w {
				let a = use_mask.map_or(255, |m| if mono_mask_bit(m, x, y) { 0 } else { 255 });
				let pi = (y * w + x) * 4;
				rgba[pi] = row[x * 3 + 2];
				rgba[pi + 1] = row[x * 3 + 1];
				rgba[pi + 2] = row[x * 3];
				rgba[pi + 3] = a;
			}
		}
	} else if bpp_bytes == 2 {
		for y in 0..h {
			let row = &color.bytes[y * stride..(y + 1) * stride];
			for x in 0..w {
				let v = u16::from_le_bytes([row[x * 2], row[x * 2 + 1]]);
				let r = (((v >> 10) & 0x1F) as u32 * 255 / 31) as u8;
				let g = (((v >> 5) & 0x1F) as u32 * 255 / 31) as u8;
				let b = ((v & 0x1F) as u32 * 255 / 31) as u8;
				let a = use_mask.map_or(255, |m| if mono_mask_bit(m, x, y) { 0 } else { 255 });
				let pi = (y * w + x) * 4;
				rgba[pi] = r;
				rgba[pi + 1] = g;
				rgba[pi + 2] = b;
				rgba[pi + 3] = a;
			}
		}
	} else if stride >= w {
		// 8bpp indexed grayscale fallback
		for y in 0..h {
			let row = &color.bytes[y * stride..(y + 1) * stride];
			for x in 0..w {
				let lum = row[x];
				let a = use_mask.map_or(255, |m| if mono_mask_bit(m, x, y) { 0 } else { 255 });
				let pi = (y * w + x) * 4;
				rgba[pi] = lum;
				rgba[pi + 1] = lum;
				rgba[pi + 2] = lum;
				rgba[pi + 3] = a;
			}
		}
	} else if stride >= w.div_ceil(2) {
		// 4bpp VGA-16 palette
		const VGA16: [[u8; 3]; 16] = [
			[0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
			[0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
			[128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
			[0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
		];
		for y in 0..h {
			let row = &color.bytes[y * stride..(y + 1) * stride];
			for x in 0..w {
				let byte = row[x >> 1];
				let idx = if (x & 1) == 0 { (byte >> 4) & 0x0F } else { byte & 0x0F } as usize;
				let rgb = VGA16[idx];
				let a = use_mask.map_or(255, |m| if mono_mask_bit(m, x, y) { 0 } else { 255 });
				let pi = (y * w + x) * 4;
				rgba[pi] = rgb[0];
				rgba[pi + 1] = rgb[1];
				rgba[pi + 2] = rgb[2];
				rgba[pi + 3] = a;
			}
		}
	} else {
		return None;
	}

	if !is_valid_cursor_rgba(&rgba) {
		return None;
	}
	let hx = hot_x.clamp(0, width.saturating_sub(1) as i32);
	let hy = hot_y.clamp(0, height.saturating_sub(1) as i32);
	Some((width, height, hx, hy, rgba))
}

fn decode_cursor_bitmap_set(
	mask: Option<&SavedSurfaceBitmap>,
	color: Option<&SavedSurfaceBitmap>,
	alpha: Option<&SavedSurfaceBitmap>,
	user_alpha: Option<&SavedSurfaceBitmap>,
	hot_x: i32,
	hot_y: i32,
) -> Option<(u32, u32, i32, i32, Vec<u8>)> {
	if let Some(ua) = user_alpha {
		if let Some(img) = decode_color_cursor(ua, None, hot_x, hot_y) {
			return Some(img);
		}
	}
	if let Some(al) = alpha {
		if let Some(img) = decode_color_cursor(al, None, hot_x, hot_y) {
			return Some(img);
		}
	}
	if let Some(col) = color {
		if let Some(img) = decode_color_cursor(col, mask, hot_x, hot_y) {
			return Some(img);
		}
	}
	if let Some(m) = mask {
		if m.is_mono_mask || (m.height >= 16 && (m.height & 1) == 0) {
			return decode_mono_and_xor_cursor(m.width, m.height, m.ldelta, &m.bytes, hot_x, hot_y);
		}
	}
	None
}

#[derive(Clone, Copy, Debug)]
struct CursorRecord {
	pa: usize,
	va_lo: u32,
	va_hi: u32,
	id: u32,
	win7: bool,
	winxp_x64: bool,
	acon: bool,
	hbm_mask: u32,
	hbm_color: u32,
	hbm_alpha: u32,
	hbm_user_alpha: u32,
	cpcur: u32,
	aspcur_lo: u32,
	aspcur_hi: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PageMode {
	P32,
	Pae,
	X64,
}

#[derive(Clone, Copy, Debug)]
struct PageRoot {
	mode: PageMode,
	root_pa: usize,
	quad: u32,
}

#[derive(Clone, Debug)]
struct BlankedChunk {
	pa: usize,
	original: Vec<u8>,
	fill_byte: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ScanPhase {
	Idle,
	Objects,
	Pairs,
	Ready,
	Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SuppressPhase {
	Idle,
	Scan,
	Blanked,
	Restored,
	Failed,
}

#[inline]
fn is_bitmap_handle(h: u32) -> bool {
	h != 0 && ((h >> 16) & 0x7F) == GDI_TYPE_BITMAP
}

#[inline]
fn r32_ram(ram: &[u8], word_idx: usize) -> u32 {
	let off = word_idx * 4;
	if off + 4 > ram.len() {
		return 0;
	}
	u32::from_le_bytes([ram[off], ram[off + 1], ram[off + 2], ram[off + 3]])
}

#[inline]
fn w32_ram(ram: &mut [u8], word_idx: usize, val: u32) {
	let off = word_idx * 4;
	if off + 4 <= ram.len() {
		ram[off..off + 4].copy_from_slice(&val.to_le_bytes());
	}
}

#[inline]
fn is_all_zero(bytes: &[u8]) -> bool {
	let chunks = bytes.chunks_exact(8);
	let rem = chunks.remainder();
	for c in chunks {
		if u64::from_ne_bytes(c.try_into().unwrap()) != 0 {
			return false;
		}
	}
	rem.iter().all(|&b| b == 0)
}

/// Minimal guest physical memory accessor allowing `ModernCursorSuppressor` to scan, walk
/// PAE/x64 page tables, and blank/restore cursor bitmaps across both flat `[u8]` buffers and
/// sparse `ChunkedRam` (`PA >= 128 MiB` on `wasm32`).
pub trait CursorMem {
	/// Addressable low-RAM length in bytes (below the 0xE000_0000 PCI hole).
	fn byte_len(&self) -> usize;
	/// Returns a 4 KiB read-only page slice starting at 4 KiB-aligned `page_pa`, or `None` if
	/// out of range or backed by an unallocated all-zero sparse chunk.
	fn page_ro(&self, page_pa: usize) -> Option<&[u8]>;
	/// Returns the next page index `>= start_page` that may contain non-zero bytes, skipping
	/// unallocated 4 MiB sparse chunks in O(1).
	fn next_candidate_page(&self, start_page: usize) -> usize {
		start_page
	}
	/// Reads a little-endian u32 at 4-byte word index `word_idx` (0 if out of range).
	fn r32(&self, word_idx: usize) -> u32;
	/// Writes a little-endian u32 at 4-byte word index `word_idx` (no-op if out of range).
	fn w32(&mut self, word_idx: usize, val: u32);
	/// Copies `out.len()` bytes starting at `pa` into `out`; false if out of range.
	fn read_bytes(&self, pa: usize, out: &mut [u8]) -> bool;
	/// Writes `data` starting at `pa`; false if out of range or chunk allocation fails.
	fn write_bytes(&mut self, pa: usize, data: &[u8]) -> bool;
	/// Fills `len` bytes starting at `pa` with `fill` without allocating sparse chunks for zeros.
	fn fill_bytes(&mut self, pa: usize, len: usize, fill: u8) -> bool;
}

impl CursorMem for [u8] {
	#[inline]
	fn byte_len(&self) -> usize {
		self.len()
	}
	#[inline]
	fn page_ro(&self, page_pa: usize) -> Option<&[u8]> {
		if (page_pa & 0xFFF) != 0 {
			return None;
		}
		self.get(page_pa..page_pa.checked_add(4096)?)
	}
	#[inline]
	fn r32(&self, word_idx: usize) -> u32 {
		r32_ram(self, word_idx)
	}
	#[inline]
	fn w32(&mut self, word_idx: usize, val: u32) {
		w32_ram(self, word_idx, val);
	}
	#[inline]
	fn read_bytes(&self, pa: usize, out: &mut [u8]) -> bool {
		let Some(end) = pa.checked_add(out.len()) else {
			return false;
		};
		if end > self.len() {
			return false;
		}
		out.copy_from_slice(&self[pa..end]);
		true
	}
	#[inline]
	fn write_bytes(&mut self, pa: usize, data: &[u8]) -> bool {
		let Some(end) = pa.checked_add(data.len()) else {
			return false;
		};
		if end > self.len() {
			return false;
		}
		self[pa..end].copy_from_slice(data);
		true
	}
	#[inline]
	fn fill_bytes(&mut self, pa: usize, len: usize, fill: u8) -> bool {
		let Some(end) = pa.checked_add(len) else {
			return false;
		};
		if end > self.len() {
			return false;
		}
		self[pa..end].fill(fill);
		true
	}
}

impl CursorMem for Ram {
	#[inline]
	fn byte_len(&self) -> usize {
		self.low_ram_end().min(usize::MAX as u64) as usize
	}
	#[inline]
	fn page_ro(&self, page_pa: usize) -> Option<&[u8]> {
		if (page_pa & 0xFFF) != 0 {
			return None;
		}
		let ptr = self.page_ptr_ro(page_pa as u64)?;
		// SAFETY: `page_ptr_ro` returns a valid pointer to 4096 contiguous bytes owned by `self`
		// (either in flat RAM or an allocated `ChunkedRam` block) for the lifetime of `&self`.
		Some(unsafe { std::slice::from_raw_parts(ptr, 4096) })
	}
	#[inline]
	fn next_candidate_page(&self, start_page: usize) -> usize {
		self.next_nonzero_page(start_page)
	}
	#[inline]
	fn r32(&self, word_idx: usize) -> u32 {
		let Some(off) = word_idx.checked_mul(4) else {
			return 0;
		};
		if off.checked_add(4).is_some_and(|e| e <= self.len()) {
			return r32_ram(self, word_idx);
		}
		let mut b = [0u8; 4];
		if self.read_phys(off as u64, &mut b) {
			u32::from_le_bytes(b)
		} else {
			0
		}
	}
	#[inline]
	fn w32(&mut self, word_idx: usize, val: u32) {
		let Some(off) = word_idx.checked_mul(4) else {
			return;
		};
		if off.checked_add(4).is_some_and(|e| e <= self.len()) {
			w32_ram(self, word_idx, val);
			return;
		}
		let _ = self.write_phys(off as u64, &val.to_le_bytes());
	}
	#[inline]
	fn read_bytes(&self, pa: usize, out: &mut [u8]) -> bool {
		self.read_phys(pa as u64, out)
	}
	#[inline]
	fn write_bytes(&mut self, pa: usize, data: &[u8]) -> bool {
		self.write_phys(pa as u64, data)
	}
	fn fill_bytes(&mut self, pa: usize, len: usize, fill: u8) -> bool {
		if len == 0 {
			return true;
		}
		if !self.contains_range(pa as u64, len) {
			return false;
		}
		let flat_end = self.len();
		let end = pa + len;
		if end <= flat_end {
			self[pa..end].fill(fill);
			return true;
		}
		let mut pos = pa;
		let mut rem = len;
		if pos < flat_end {
			let take = flat_end - pos;
			self[pos..flat_end].fill(fill);
			pos += take;
			rem -= take;
		}
		while rem > 0 {
			let page_off = pos & 0xFFF;
			let take = (0x1000 - page_off).min(rem);
			let page_pa = (pos & !0xFFF) as u64;
			match self.page_ptr_mut(page_pa, fill != 0) {
				Some(ptr) => unsafe {
					std::slice::from_raw_parts_mut(ptr.add(page_off), take).fill(fill);
				},
				None => {
					if fill != 0 {
						return false;
					}
				}
			}
			pos += take;
			rem -= take;
		}
		true
	}
}

fn find_parent_64<M: CursorMem + ?Sized>(ram: &M, num_pages: usize, entry_idx: usize, child_pages: &[usize], is_leaf: bool) -> Vec<usize> {
	let mut out = Vec::new();
	let word_off = entry_idx * 2;
	let child_set: HashSet<usize> = child_pages.iter().copied().collect();
	let mut p = 0usize;
	while p < num_pages {
		let next_p = ram.next_candidate_page(p);
		if next_p > p {
			p = next_p;
			continue;
		}
		if ram.page_ro(p << 12).is_none_or(is_all_zero) {
			p += 1;
			continue;
		}
		let idx = (p << 10) + word_off;
		let lo = ram.r32(idx);
		let hi = ram.r32(idx + 1);
		if (lo & 1) != 0 && (is_leaf || (lo & 0x80) == 0) && (hi & 0x000F_FFFF) == 0 && child_set.contains(&((lo & !0xFFF) as usize)) {
			out.push(p << 12);
		}
		p += 1;
	}
	out
}

fn find_parent_32<M: CursorMem + ?Sized>(ram: &M, num_pages: usize, entry_idx: usize, child_pages: &[usize], is_leaf: bool) -> Vec<usize> {
	let mut out = Vec::new();
	let child_set: HashSet<usize> = child_pages.iter().copied().collect();
	let mut p = 0usize;
	while p < num_pages {
		let next_p = ram.next_candidate_page(p);
		if next_p > p {
			p = next_p;
			continue;
		}
		if ram.page_ro(p << 12).is_none_or(is_all_zero) {
			p += 1;
			continue;
		}
		let lo = ram.r32((p << 10) + entry_idx);
		if (lo & 1) != 0 && (is_leaf || (lo & 0x80) == 0) && child_set.contains(&((lo & !0xFFF) as usize)) {
			out.push(p << 12);
		}
		p += 1;
	}
	out
}

fn find_session_page_roots<M: CursorMem + ?Sized>(ram: &M, is64: bool, va_lo: u32, va_hi: u32, pa: usize) -> Vec<PageRoot> {
	let mut roots = Vec::new();
	let num_pages = ram.byte_len() >> 12;
	if num_pages == 0 || pa >= ram.byte_len() {
		return roots;
	}
	let target_page = pa & !0xFFF;
	if !is64 {
		let pts_pae = find_parent_64(ram, num_pages, ((va_lo >> 12) & 0x1FF) as usize, &[target_page], true);
		if !pts_pae.is_empty() {
			let pds_pae = find_parent_64(ram, num_pages, ((va_lo >> 21) & 0x1FF) as usize, &pts_pae, false);
			for root_pa in pds_pae {
				roots.push(PageRoot { mode: PageMode::Pae, root_pa, quad: va_lo >> 30 });
			}
		}
		let pts32 = find_parent_32(ram, num_pages, ((va_lo >> 12) & 0x3FF) as usize, &[target_page], true);
		if !pts32.is_empty() {
			let pds32 = find_parent_32(ram, num_pages, ((va_lo >> 22) & 0x3FF) as usize, &pts32, false);
			for root_pa in pds32 {
				roots.push(PageRoot { mode: PageMode::P32, root_pa, quad: 0 });
			}
		}
		return roots;
	}

	let pts = find_parent_64(ram, num_pages, ((va_lo >> 12) & 0x1FF) as usize, &[target_page], true);
	let pds = if !pts.is_empty() {
		find_parent_64(ram, num_pages, ((va_lo >> 21) & 0x1FF) as usize, &pts, false)
	} else {
		// Fallback for 2 MiB large-page kernel/session mappings (PS bit 0x80 set in PDE).
		let large_target = pa & !0x1F_FFFF;
		let pd_idx = ((va_lo >> 21) & 0x1FF) as usize;
		let word_off = pd_idx * 2;
		let mut found = Vec::new();
		let mut p = 0usize;
		while p < num_pages {
			let next_p = ram.next_candidate_page(p);
			if next_p > p {
				p = next_p;
				continue;
			}
			if ram.page_ro(p << 12).is_none_or(is_all_zero) {
				p += 1;
				continue;
			}
			let idx = (p << 10) + word_off;
			let lo = ram.r32(idx);
			let hi = ram.r32(idx + 1);
			if (lo & 0x81) == 0x81 && (hi & 0x000F_FFFF) == 0 && ((lo & !0x1F_FFFF) as usize) == large_target {
				found.push(p << 12);
			}
			p += 1;
		}
		found
	};
	if pds.is_empty() {
		return roots;
	}
	let pdpt_idx = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
	let pdpts = find_parent_64(ram, num_pages, pdpt_idx, &pds, false);
	if pdpts.is_empty() {
		return roots;
	}
	let pml4s = find_parent_64(ram, num_pages, ((va_hi >> 7) & 0x1FF) as usize, &pdpts, false);
	for root_pa in pml4s {
		roots.push(PageRoot { mode: PageMode::X64, root_pa, quad: 0 });
	}
	roots
}

/// Checks whether an inline `BMOBJ`/`SURFACE` at `bmobj_pa` belongs to the session page root `root`.
/// On NT 6.x / XP x64 win32k, cursor `SURFACE` headers and their pixel buffers share a single
/// paged-pool allocation (`pvBits = bmobj_va + sizeof(SURFACE)`, e.g. `0xA0` on Vista/Win7 x86).
/// Returns `Some(true)` when `pvBits - delta` translates back to `bmobj_pa`, `Some(false)` when
/// an inline surface maps elsewhere (foreign session or stale PD), and `None` for non-inline
/// bitmaps (page-aligned `delta == 0` or `delta > 0x300`).
#[inline]
fn surface_inline_self_ok<M: CursorMem + ?Sized>(
	ram: &M,
	root: PageRoot,
	bmobj_pa: usize,
	pv_lo: u32,
	pv_hi: u32,
) -> Option<bool> {
	let delta = pv_lo.wrapping_sub(bmobj_pa as u32) & 0xFFF;
	if !(1..=0x300).contains(&delta) {
		return None;
	}
	let (self_lo, borrow) = pv_lo.overflowing_sub(delta);
	let self_hi = pv_hi.wrapping_sub(borrow as u32);
	Some(translate_session_va(ram, root, self_lo, self_hi) == Some(bmobj_pa))
}

fn all_surface_chunks_mapped<M: CursorMem + ?Sized>(
	ram: &M,
	root: PageRoot,
	pv_lo: u32,
	pv_hi: u32,
	cj: u32,
) -> bool {
	let mut off = 0u32;
	while off < cj {
		let (va_lo, carry) = pv_lo.overflowing_add(off);
		let va_hi = pv_hi.wrapping_add(carry as u32);
		let page_rem = 0x1000 - (va_lo & 0xFFF);
		let chunk = (cj - off).min(page_rem);
		let Some(pa) = translate_session_va(ram, root, va_lo, va_hi) else {
			return false;
		};
		if !pa.checked_add(chunk as usize).is_some_and(|e| e <= ram.byte_len()) {
			return false;
		}
		off += chunk;
	}
	true
}

fn read_surface_pv_bits<M: CursorMem + ?Sized>(
	ram: &M,
	i: usize,
	is64: bool,
	cy: u32,
	cj: u32,
) -> (u32, u32) {
	let sizl_off = if is64 { 14 } else { 8 };
	let mut pv_lo = if is64 { ram.r32(i + sizl_off + 4) } else { ram.r32(i + sizl_off + 3) };
	let mut pv_hi = if is64 { ram.r32(i + sizl_off + 5) } else { 0 };
	if pv_lo == 0 && pv_hi == 0 {
		let ldelta = if is64 { ram.r32(i + sizl_off + 8) as i32 } else { ram.r32(i + sizl_off + 5) as i32 };
		if ldelta > 0 && (ldelta as u32).saturating_mul(cy) == cj {
			pv_lo = if is64 { ram.r32(i + sizl_off + 6) } else { ram.r32(i + sizl_off + 4) };
			pv_hi = if is64 { ram.r32(i + sizl_off + 7) } else { 0 };
		}
	}
	(pv_lo, pv_hi)
}

fn translate_session_va<M: CursorMem + ?Sized>(ram: &M, root: PageRoot, va_lo: u32, va_hi: u32) -> Option<usize> {
	let words = ram.byte_len() >> 2;
	match root.mode {
		PageMode::P32 => {
			let pde_idx = (root.root_pa >> 2) + ((va_lo >> 22) & 0x3FF) as usize;
			if pde_idx >= words {
				return None;
			}
			let pde = ram.r32(pde_idx);
			if (pde & 1) == 0 {
				return None;
			}
			if (pde & 0x80) != 0 {
				let pa = ((pde & !0x3F_FFFF) + (va_lo & 0x3F_FFFF)) as usize;
				return (pa < ram.byte_len()).then_some(pa);
			}
			let pte_idx = ((pde & !0xFFF) as usize >> 2) + ((va_lo >> 12) & 0x3FF) as usize;
			if pte_idx >= words {
				return None;
			}
			let pte = ram.r32(pte_idx);
			if (pte & 1) == 0 {
				return None;
			}
			let pa = ((pte & !0xFFF) + (va_lo & 0xFFF)) as usize;
			(pa < ram.byte_len()).then_some(pa)
		}
		PageMode::Pae => {
			if (va_lo >> 30) != root.quad {
				return None;
			}
			let e2 = (root.root_pa >> 2) + (((va_lo >> 21) & 0x1FF) as usize) * 2;
			if e2 + 1 >= words {
				return None;
			}
			let pde_lo = ram.r32(e2);
			let pde_hi = ram.r32(e2 + 1);
			if (pde_lo & 1) == 0 || (pde_hi & 0x000F_FFFF) != 0 {
				return None;
			}
			if (pde_lo & 0x80) != 0 {
				let pa = ((pde_lo & !0x1F_FFFF) + (va_lo & 0x1F_FFFF)) as usize;
				return (pa < ram.byte_len()).then_some(pa);
			}
			let e1 = ((pde_lo & !0xFFF) as usize >> 2) + (((va_lo >> 12) & 0x1FF) as usize) * 2;
			if e1 + 1 >= words {
				return None;
			}
			let pte_lo = ram.r32(e1);
			let pte_hi = ram.r32(e1 + 1);
			if (pte_lo & 1) == 0 || (pte_hi & 0x000F_FFFF) != 0 {
				return None;
			}
			let pa = ((pte_lo & !0xFFF) + (va_lo & 0xFFF)) as usize;
			(pa < ram.byte_len()).then_some(pa)
		}
		PageMode::X64 => {
			let e4 = (root.root_pa >> 2) + (((va_hi >> 7) & 0x1FF) as usize) * 2;
			if e4 + 1 >= words || (ram.r32(e4) & 1) == 0 || (ram.r32(e4 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pdpt_idx = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
			let e3 = ((ram.r32(e4) & !0xFFF) as usize >> 2) + pdpt_idx * 2;
			if e3 + 1 >= words || (ram.r32(e3) & 1) == 0 || (ram.r32(e3 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pdpte_lo = ram.r32(e3);
			if (pdpte_lo & 0x80) != 0 {
				// 1 GiB huge page.
				let pa = ((pdpte_lo & !0x3FFF_FFFF) + (va_lo & 0x3FFF_FFFF)) as usize;
				return (pa < ram.byte_len()).then_some(pa);
			}
			let e2 = ((pdpte_lo & !0xFFF) as usize >> 2) + (((va_lo >> 21) & 0x1FF) as usize) * 2;
			if e2 + 1 >= words || (ram.r32(e2) & 1) == 0 || (ram.r32(e2 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pde_lo = ram.r32(e2);
			if (pde_lo & 0x80) != 0 {
				let pa = ((pde_lo & !0x1F_FFFF) + (va_lo & 0x1F_FFFF)) as usize;
				return (pa < ram.byte_len()).then_some(pa);
			}
			let e1 = ((pde_lo & !0xFFF) as usize >> 2) + (((va_lo >> 12) & 0x1FF) as usize) * 2;
			if e1 + 1 >= words || (ram.r32(e1) & 1) == 0 || (ram.r32(e1 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pa = ((ram.r32(e1) & !0xFFF) + (va_lo & 0xFFF)) as usize;
			(pa < ram.byte_len()).then_some(pa)
		}
	}
}

/// Native Rust modern Windows (7/8.1/10/11) cursor reader and reversible bitmap blanker.
pub struct ModernCursorSuppressor {
	phase: ScanPhase,
	scan_at: usize,
	ptr_bytes: usize,
	by_va: HashMap<u64, Option<CursorObject>>,
	candidates: Vec<usize>,
	pair_pa: Option<usize>,
	failures: u32,
	attempts: u32,
	unconfirmed: u32,
	last_confirm_pos: Option<(u32, u32)>,
	cursor_records: Vec<CursorRecord>,
	suppress_phase: SuppressPhase,
	page_root: Option<PageRoot>,
	mask_handles: HashSet<u32>,
	mono_mask_handles: HashSet<u32>,
	color_handles: HashSet<u32>,
	blanked_handles: HashSet<u32>,
	surface_pas: HashMap<u32, usize>,
	/// Handles absent after a full surface scan, preventing repeated full-RAM rescans per poll.
	failed_handles: HashSet<u32>,
	blanked_chunk_pas: HashSet<usize>,
	surf_scan_at: usize,
	blanked_chunks: Vec<BlankedChunk>,
	suppress_retries: u32,
	/// Poll ticks remaining before `SuppressPhase::Failed` retries `Idle`.
	suppress_retry_cooldown: u32,
	win7_layout: bool,
	winxp_x64_layout: bool,
	saved_surfaces: HashMap<u32, SavedSurfaceBitmap>,
	handle_hotspots: HashMap<u32, (i32, i32)>,
	active_handles: Option<(u32, u32, u32, u32)>,
	decoded_active: Option<(u32, u32, i32, i32, Vec<u8>)>,
}

impl Default for ModernCursorSuppressor {
	fn default() -> Self {
		Self {
			phase: ScanPhase::Idle,
			scan_at: 0,
			ptr_bytes: 4,
			by_va: HashMap::new(),
			candidates: Vec::new(),
			pair_pa: None,
			failures: 0,
			attempts: 0,
			unconfirmed: 0,
			last_confirm_pos: None,
			cursor_records: Vec::new(),
			suppress_phase: SuppressPhase::Idle,
			page_root: None,
			mask_handles: HashSet::new(),
			mono_mask_handles: HashSet::new(),
			color_handles: HashSet::new(),
			blanked_handles: HashSet::new(),
			surface_pas: HashMap::new(),
			failed_handles: HashSet::new(),
			blanked_chunk_pas: HashSet::new(),
			surf_scan_at: 0,
			blanked_chunks: Vec::new(),
			suppress_retries: 0,
			suppress_retry_cooldown: 0,
			win7_layout: false,
			winxp_x64_layout: false,
			saved_surfaces: HashMap::new(),
			handle_hotspots: HashMap::new(),
			active_handles: None,
			decoded_active: None,
		}
	}
}

impl ModernCursorSuppressor {
	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_located(&self) -> bool {
		self.pair_pa.is_some()
	}

	pub fn pair_pa(&self) -> Option<usize> {
		self.pair_pa
	}

	pub fn ptr_bytes(&self) -> usize {
		self.ptr_bytes
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppress_phase == SuppressPhase::Blanked
	}

	pub fn blanked_chunk_count(&self) -> usize {
		self.blanked_chunks.len()
	}

	pub fn active_cursor_image(&self) -> Option<(u32, u32, i32, i32, &[u8])> {
		self.decoded_active
			.as_ref()
			.map(|(w, h, hx, hy, rgba)| (*w, *h, *hx, *hy, rgba.as_slice()))
	}

	fn reset_suppression(&mut self) {
		self.suppress_phase = SuppressPhase::Idle;
		self.page_root = None;
		self.mask_handles.clear();
		self.mono_mask_handles.clear();
		self.color_handles.clear();
		self.blanked_handles.clear();
		self.surface_pas.clear();
		self.blanked_chunk_pas.clear();
		self.surf_scan_at = 0;
		self.blanked_chunks.clear();
		self.suppress_retries = 0;
		self.win7_layout = false;
		self.winxp_x64_layout = false;
		self.saved_surfaces.clear();
		self.handle_hotspots.clear();
		self.active_handles = None;
		self.decoded_active = None;
	}

	fn refresh_decoded_active(&mut self) {
		let Some((hmask, hcol, halpha, huser)) = self.active_handles else {
			return;
		};
		let mask = if hmask != 0 { self.saved_surfaces.get(&hmask) } else { None };
		let color = if hcol != 0 { self.saved_surfaces.get(&hcol) } else { None };
		let alpha = if halpha != 0 { self.saved_surfaces.get(&halpha) } else { None };
		let user_alpha = if huser != 0 { self.saved_surfaces.get(&huser) } else { None };
		if mask.is_none() && color.is_none() && alpha.is_none() && user_alpha.is_none() {
			return;
		}
		let (hx, hy) = [huser, halpha, hcol, hmask]
			.into_iter()
			.find_map(|h| if h != 0 { self.handle_hotspots.get(&h).copied() } else { None })
			.unwrap_or((0, 0));
		if let Some(decoded) = decode_cursor_bitmap_set(mask, color, alpha, user_alpha, hx, hy) {
			self.decoded_active = Some(decoded);
		}
	}

	fn add_object(&mut self, va_lo: u32, va_hi: u32, id: u32, acon: bool) {
		let key = ((va_hi as u64) << 32) | (va_lo as u64);
		match self.by_va.get(&key).copied() {
			None => {
				self.by_va.insert(key, Some(CursorObject { id, acon }));
			}
			Some(Some(prev)) if prev.id != id => {
				self.by_va.insert(key, None);
			}
			_ => {}
		}
	}

	fn scan_objects<M: CursorMem + ?Sized>(&mut self, ram: &M, from: usize, to: usize) {
		let words = ram.byte_len() >> 2;
		if words < 24 {
			return;
		}
		let safe_end = to.min(words - 20);
		let mut i = from.max(16);
		while i < safe_end {
			let byte_off = i * 4;
			if (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.byte_len() {
				let cur_page = byte_off >> 12;
				let next_page = ram.next_candidate_page(cur_page);
				if next_page > cur_page {
					i = (next_page << 10).min(safe_end);
					continue;
				}
				if ram.page_ro(byte_off).is_none_or(is_all_zero) {
					i += 1024;
					continue;
				}
			}
			let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(safe_end);
			while i < page_end {
				let v = ram.r32(i);
				if !(OCR_FIRST..=OCR_LAST).contains(&v) {
					i += 1;
					continue;
				}
				let n1 = ram.r32(i + 1);
				let n2 = ram.r32(i + 2);
				let pa = i * 4;
				if (n1 >> 16) == RT_CURSOR && (n1 & 0xFFFF) >= 0xC000 {
					let self_ptr = ram.r32(i - 2);
					if self_ptr >= 0x8000_0000 && (self_ptr as usize & 0xFFF) == (pa.wrapping_sub(0x20) & 0xFFF) {
						let acon = (ram.r32(i + 3) & CURSORF_ACON) != 0;
						self.add_object(self_ptr, 0, v, acon);
						self.cursor_records.push(CursorRecord {
							pa: pa - 0x20,
							va_lo: self_ptr,
							va_hi: 0,
							id: v,
							win7: false,
							winxp_x64: false,
							acon,
							hbm_mask: if acon { 0 } else { ram.r32(i + 5) },
							hbm_color: if acon { 0 } else { ram.r32(i + 6) },
							hbm_alpha: if acon { 0 } else { ram.r32(i + 7) },
							hbm_user_alpha: if acon { 0 } else { ram.r32(i + 12) },
							cpcur: if acon { ram.r32(i + 4) } else { 0 },
							aspcur_lo: if acon { ram.r32(i + 6) } else { 0 },
							aspcur_hi: 0,
						});
					} else if ram.r32(i - 7) == POOL_TAG_USCU {
						let acon = (ram.r32(i + 2) & CURSORF_ACON) != 0;
						self.cursor_records.push(CursorRecord {
							pa: pa - 0x18,
							va_lo: 0,
							va_hi: 0,
							id: v,
							win7: true,
							winxp_x64: false,
							acon,
							hbm_mask: if acon { 0 } else { ram.r32(i + 4) },
							hbm_color: if acon { 0 } else { ram.r32(i + 5) },
							hbm_alpha: if acon { 0 } else { ram.r32(i + 6) },
							hbm_user_alpha: if acon { 0 } else { ram.r32(i + 11) },
							cpcur: if acon { ram.r32(i + 3) } else { 0 },
							aspcur_lo: if acon { ram.r32(i + 5) } else { 0 },
							aspcur_hi: 0,
						});
					}
					i += 1;
					continue;
				}
				if n1 == 0 && (n2 >> 16) == RT_CURSOR && (n2 & 0xFFFF) >= 0xC000 {
					let lo = ram.r32(i - 4);
					let hi = ram.r32(i - 3);
					if hi >= 0xFFFF_8000 && (lo as usize & 0xFFF) == (pa.wrapping_sub(0x40) & 0xFFF) {
						self.ptr_bytes = 8;
						let acon = (ram.r32(i + 4) & CURSORF_ACON) != 0;
						self.add_object(lo, hi, v, acon);
						self.cursor_records.push(CursorRecord {
							pa: pa - 0x40,
							va_lo: lo,
							va_hi: hi,
							id: v,
							win7: false,
							winxp_x64: false,
							acon,
							hbm_mask: if acon { 0 } else { ram.r32(i + 6) },
							hbm_color: if acon { 0 } else { ram.r32(i + 8) },
							hbm_alpha: if acon { 0 } else { ram.r32(i + 10) },
							hbm_user_alpha: if acon { 0 } else { ram.r32(i + 16) },
							cpcur: if acon { ram.r32(i + 6) } else { 0 },
							aspcur_lo: if acon { ram.r32(i + 8) } else { 0 },
							aspcur_hi: if acon { ram.r32(i + 9) } else { 0 },
						});
					} else if i >= 15 && ram.r32(i - 15) == POOL_TAG_USCU {
						// NT 5.2 x64 (Windows XP x64 / Server 2003 x64): no pSelf pointer;
						// POOL_TAG_USCU sits at i - 15 (pa - 0x3C) and HEAD.h at i - 12 (pa - 0x30).
						self.ptr_bytes = 8;
						self.winxp_x64_layout = true;
						let acon = (ram.r32(i + 4) & CURSORF_ACON) != 0;
						self.cursor_records.push(CursorRecord {
							pa: pa - 0x30,
							va_lo: 0,
							va_hi: 0,
							id: v,
							win7: false,
							winxp_x64: true,
							acon,
							hbm_mask: if acon { 0 } else { ram.r32(i + 6) },
							hbm_color: if acon { 0 } else { ram.r32(i + 8) },
							hbm_alpha: if acon { 0 } else { ram.r32(i + 10) },
							hbm_user_alpha: 0,
							cpcur: if acon { ram.r32(i + 6) } else { 0 },
							aspcur_lo: if acon { ram.r32(i + 8) } else { 0 },
							aspcur_hi: if acon { ram.r32(i + 9) } else { 0 },
						});
					}
				}
				i += 1;
			}
		}
		// Windows 7 x86 gasyscur table: { DWORD id (low word), PCURSOR }
		// and NT 5.2 x64 (XP x64) gasyscur table: { DWORD id (low word), DWORD pad, QWORD pcur }.
		let g_end = to.min(words.saturating_sub(8));
		let mut i = from;
		while i < g_end {
			let byte_off = i * 4;
			if (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.byte_len() {
				let cur_page = byte_off >> 12;
				let next_page = ram.next_candidate_page(cur_page);
				if next_page > cur_page {
					i = (next_page << 10).min(g_end);
					continue;
				}
				if ram.page_ro(byte_off).is_none_or(is_all_zero) {
					i += 1024;
					continue;
				}
			}
			let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(g_end);
			while i < page_end {
				if (ram.r32(i) & 0xFFFF) != OCR_FIRST {
					i += 1;
					continue;
				}
				// 64-bit gasyscur (NT 5.2 x64 / winxp-x64): 16 bytes per entry.
				if ram.r32(i + 1) == 0
					&& ram.r32(i + 3) >= 0xFFFF_8000
					&& (ram.r32(i + 4) & 0xFFFF) == OCR_FIRST + 1
					&& ram.r32(i + 5) == 0
					&& ram.r32(i + 7) == ram.r32(i + 3)
				{
					self.ptr_bytes = 8;
					let gasyscur_hi = ram.r32(i + 3);
					let mut k = i;
					while k < i + 128 && k + 3 < words {
						let id = ram.r32(k) & 0xFFFF;
						let pad = ram.r32(k + 1);
						let lo = ram.r32(k + 2);
						let hi = ram.r32(k + 3);
						if !(OCR_FIRST..=OCR_LAST).contains(&id) || pad != 0 || hi != gasyscur_hi {
							break;
						}
						self.by_va.entry(((hi as u64) << 32) | (lo as u64)).or_insert(Some(CursorObject { id, acon: id == 32514 || id == 32650 }));
						k += 4;
					}
					i += 1;
					continue;
				}
				// 32-bit gasyscur (Win7 x86): 8 bytes per entry.
				if ram.r32(i + 1) >= 0x8000_0000 && (ram.r32(i + 2) & 0xFFFF) == OCR_FIRST + 1 {
					let mut k = i;
					while k < i + 64 && k + 1 < words {
						let id = ram.r32(k) & 0xFFFF;
						let ptr = ram.r32(k + 1);
						if !(OCR_FIRST..=OCR_LAST).contains(&id) || ptr < 0x8000_0000 {
							break;
						}
						self.by_va.entry(ptr as u64).or_insert(Some(CursorObject { id, acon: id == 32514 || id == 32650 }));
						k += 2;
					}
				}
				i += 1;
			}
		}
	}

	fn system_at<M: CursorMem + ?Sized>(&self, ram: &M, idx: usize) -> Option<CursorObject> {
		let lo = ram.r32(idx);
		let hi = if self.ptr_bytes == 8 { ram.r32(idx + 1) } else { 0 };
		self.by_va.get(&(((hi as u64) << 32) | (lo as u64))).copied().flatten()
	}

	fn is_pair_at<M: CursorMem + ?Sized>(&self, ram: &M, idx: usize) -> bool {
		let step = self.ptr_bytes >> 2;
		if idx.saturating_add(step * 2) > (ram.byte_len() >> 2) {
			return false;
		}
		if self.system_at(ram, idx).is_none() {
			return false;
		}
		ram.r32(idx) == ram.r32(idx + step) && (self.ptr_bytes == 4 || ram.r32(idx + 1) == ram.r32(idx + step + 1))
	}

	fn scan_pairs<M: CursorMem + ?Sized>(&mut self, ram: &M, from: usize, to: usize) {
		let step = self.ptr_bytes >> 2;
		let end = to.min((ram.byte_len() >> 2).saturating_sub(step * 2));
		let mut i = from - (from % step);
		while i < end && self.candidates.len() < MAX_CANDIDATES {
			let byte_off = i * 4;
			// Skip aligned 4 KiB all-zero pages in one pass instead of hashing every slot.
			if (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.byte_len() {
				let cur_page = byte_off >> 12;
				let next_page = ram.next_candidate_page(cur_page);
				if next_page > cur_page {
					i = (next_page << 10).min(end);
					continue;
				}
				if ram.page_ro(byte_off).is_none_or(is_all_zero) {
					i += 1024;
					continue;
				}
			}
			let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(end);
			while i < page_end && self.candidates.len() < MAX_CANDIDATES {
				if self.is_pair_at(ram, i) {
					let is_ghab = i >= 4 && (1..=4).any(|k| ram.r32(i - k) == POOL_TAG_GHAB);
					if !is_ghab {
						self.candidates.push(i * 4);
					}
				}
				i += step;
			}
		}
	}

	fn confirm_by_position<M: CursorMem + ?Sized>(&self, ram: &M, x: u32, y: u32) -> Option<usize> {
		let words = ram.byte_len() >> 2;
		for &pa in &self.candidates {
			let base = (pa >> 2) as isize;
			for k in -POS_WINDOW_WORDS..POS_WINDOW_WORDS {
				let j = base + k;
				if j < 0 || (j as usize) + 1 >= words {
					continue;
				}
				let ju = j as usize;
				if ram.r32(ju) == x && ram.r32(ju + 1) == y {
					return Some(pa);
				}
			}
		}
		None
	}

	fn locate<M: CursorMem + ?Sized>(&mut self, ram: &M, pos: Option<(u32, u32)>) -> bool {
		if self.phase == ScanPhase::Ready {
			return true;
		}
		if self.phase == ScanPhase::Failed {
			if pos.is_some() && pos != self.last_confirm_pos && self.attempts < 16 {
				self.last_confirm_pos = pos;
				self.attempts += 1;
				self.phase = ScanPhase::Idle;
				self.scan_at = 0;
				self.candidates.clear();
				self.unconfirmed = 0;
			} else {
				return false;
			}
		}
		let words = (ram.byte_len() >> 2).saturating_sub(8);
		if words == 0 {
			return false;
		}
		if self.phase == ScanPhase::Idle {
			self.phase = ScanPhase::Objects;
			self.scan_at = 0;
		}
		if self.phase == ScanPhase::Objects {
			let to = advance_slice_end(ram, self.scan_at, words);
			self.scan_objects(ram, self.scan_at, to);
			self.scan_at = to;
			if to < words {
				return false;
			}
			if self.by_va.is_empty() {
				self.last_confirm_pos = pos;
				self.phase = ScanPhase::Failed;
				return false;
			}
			for &pa in KNOWN_PAIR_ADDRESSES {
				if pa + 16 <= ram.byte_len() && self.is_pair_at(ram, pa >> 2) {
					self.candidates.push(pa);
				}
			}
			self.phase = ScanPhase::Pairs;
			self.scan_at = 0;
			if let Some((px, py)) = pos {
				if let Some(hit) = self.confirm_by_position(ram, px, py) {
					self.pair_pa = Some(hit);
					self.phase = ScanPhase::Ready;
					self.last_confirm_pos = pos;
					return true;
				}
			}
			return false;
		}
		if self.phase == ScanPhase::Pairs {
			let to = advance_slice_end(ram, self.scan_at, words);
			if to > self.scan_at {
				self.scan_pairs(ram, self.scan_at, to);
				self.scan_at = to;
			}
			if to < words {
				return false;
			}
			let mut seen = HashSet::new();
			self.candidates.retain(|&pa| seen.insert(pa));
			if self.candidates.is_empty() {
				self.attempts += 1;
				self.phase = if self.attempts > 8 { ScanPhase::Failed } else { ScanPhase::Pairs };
				self.scan_at = 0;
				return false;
			}
			if let Some((px, py)) = pos {
				if let Some(hit) = self.confirm_by_position(ram, px, py) {
					self.pair_pa = Some(hit);
					self.phase = ScanPhase::Ready;
					self.last_confirm_pos = pos;
					return true;
				}
			}
			// Never lock onto candidates[0] without a matching pointer position.
			// Track distinct cursor moves so stale candidate lists eventually rescan RAM.
			if pos != self.last_confirm_pos {
				self.last_confirm_pos = pos;
				if pos.is_some() {
					self.unconfirmed += 1;
					if self.unconfirmed >= UNCONFIRMED_LIMIT {
						self.candidates.clear();
						self.scan_at = 0;
						self.unconfirmed = 0;
						self.attempts += 1;
						if self.attempts > 8 {
							self.phase = ScanPhase::Failed;
						}
					}
				}
			}
			return false;
		}
		false
	}

	fn clear_phys_current<M: CursorMem + ?Sized>(&self, ram: &mut M) {
		let Some(pair_pa) = self.pair_pa else {
			return;
		};
		let at = pair_pa >> 2;
		ram.w32(at, 0);
		if self.ptr_bytes == 8 {
			ram.w32(at + 1, 0);
		}
	}

	fn register_static_handles(&mut self, hbm_mask: u32, hbm_color: u32, hbm_alpha: u32, hbm_user_alpha: u32, out: &mut Vec<u32>) {
		let has_color = is_bitmap_handle(hbm_color) || is_bitmap_handle(hbm_alpha) || is_bitmap_handle(hbm_user_alpha);
		if is_bitmap_handle(hbm_mask) {
			self.mask_handles.insert(hbm_mask);
			if !has_color {
				self.mono_mask_handles.insert(hbm_mask);
			}
			out.push(hbm_mask);
		}
		for h in [hbm_color, hbm_alpha, hbm_user_alpha] {
			if is_bitmap_handle(h) {
				self.color_handles.insert(h);
				out.push(h);
			}
		}
	}

	fn collect_handles_from_frame<M: CursorMem + ?Sized>(&mut self, ram: &M, frame_pa: usize, win7: bool, out: &mut Vec<u32>) {
		let base = frame_pa >> 2;
		let words = ram.byte_len() >> 2;
		if base + 22 >= words {
			return;
		}
		if self.ptr_bytes == 8 {
			if self.winxp_x64_layout {
				let mask = ram.r32(base + 18);
				let color = ram.r32(base + 20);
				let alpha = ram.r32(base + 22);
				self.register_static_handles(mask, color, alpha, 0, out);
			} else {
				let mask = ram.r32(base + 22);
				let color = ram.r32(base + 24);
				let alpha = ram.r32(base + 26);
				let user_alpha = if base + 32 < words { ram.r32(base + 32) } else { 0 };
				self.register_static_handles(mask, color, alpha, user_alpha, out);
			}
		} else if win7 {
			let mask = ram.r32(base + 10);
			let color = ram.r32(base + 11);
			let alpha = ram.r32(base + 12);
			let user_alpha = ram.r32(base + 17);
			self.register_static_handles(mask, color, alpha, user_alpha, out);
		} else {
			let mask = ram.r32(base + 13);
			let color = ram.r32(base + 14);
			let alpha = ram.r32(base + 15);
			let user_alpha = if base + 20 < words { ram.r32(base + 20) } else { 0 };
			self.register_static_handles(mask, color, alpha, user_alpha, out);
		}
	}

	fn collect_acon_handles<M: CursorMem + ?Sized>(&mut self, ram: &M, root: PageRoot, win7: bool, cpcur: u32, aspcur_lo: u32, aspcur_hi: u32, out: &mut Vec<u32>) {
		if cpcur == 0 || cpcur > MAX_ACON_FRAMES || aspcur_lo == 0 {
			return;
		}
		let is64 = self.ptr_bytes == 8;
		let step_bytes = if is64 { 8u32 } else { 4u32 };
		for f in 0..cpcur {
			let off = f.wrapping_mul(step_bytes);
			let (ptr_va_lo, carry) = aspcur_lo.overflowing_add(off);
			let ptr_va_hi = aspcur_hi.wrapping_add(carry as u32);
			let Some(ptr_pa) = translate_session_va(ram, root, ptr_va_lo, ptr_va_hi) else {
				continue;
			};
			if ptr_pa + step_bytes as usize > ram.byte_len() {
				continue;
			}
			let f_lo = ram.r32(ptr_pa >> 2);
			let f_hi = if is64 { ram.r32((ptr_pa >> 2) + 1) } else { 0 };
			if f_lo == 0 && f_hi == 0 {
				continue;
			}
			if let Some(frame_pa) = translate_session_va(ram, root, f_lo, f_hi) {
				self.collect_handles_from_frame(ram, frame_pa, win7, out);
			}
		}
	}

	/// Inspects the active logical CURSOR at `(log_lo, log_hi)` via `page_root`, registering any
	/// newly seen system/custom/DPI-scaled bitmap handles and returning those not yet blanked.
	fn inspect_active_cursor<M: CursorMem + ?Sized>(&mut self, ram: &M, log_lo: u32, log_hi: u32) -> Vec<u32> {
		let mut collected = Vec::new();
		if log_lo == 0 && log_hi == 0 {
			return collected;
		}
		let Some(root) = self.page_root else {
			return collected;
		};
		let Some(cur_pa) = translate_session_va(ram, root, log_lo, log_hi) else {
			return collected;
		};
		if (cur_pa & 3) != 0 || (cur_pa & 0xFFF) > 0xF70 || cur_pa + 0x90 > ram.byte_len() {
			return collected;
		}
		let base = cur_pa >> 2;
		if self.ptr_bytes == 8 {
			if ram.r32(base + 12) == log_lo && ram.r32(base + 13) == log_hi {
				let str_lo = ram.r32(base + 16);
				let str_hi = ram.r32(base + 17);
				let rt_word = ram.r32(base + 18);
				let acon = (ram.r32(base + 20) & CURSORF_ACON) != 0;
				if str_hi == 0 && (OCR_FIRST..=OCR_LAST).contains(&str_lo) && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
					self.add_object(log_lo, log_hi, str_lo, acon);
				}
				if !acon {
					let hmask = ram.r32(base + 22);
					let hcol = ram.r32(base + 24);
					let halpha = ram.r32(base + 26);
					let huser = ram.r32(base + 32);
					self.active_handles = Some((hmask, hcol, halpha, huser));
					self.register_static_handles(hmask, hcol, halpha, huser, &mut collected);
				} else {
					self.active_handles = None;
					self.collect_acon_handles(ram, root, false, ram.r32(base + 22), ram.r32(base + 24), ram.r32(base + 25), &mut collected);
				}
			} else if self.winxp_x64_layout || (base >= 3 && ram.r32(base - 3) == POOL_TAG_USCU) {
				// NT 5.2 x64 (XP x64 / Server 2003 x64): strName.Buffer at base + 12 (+0x30),
				// rt_word at base + 14 (+0x38), flags at base + 16 (+0x40), hbmMask at base + 18 (+0x48).
				let str_lo = ram.r32(base + 12);
				let str_hi = ram.r32(base + 13);
				let rt_word = ram.r32(base + 14);
				if str_hi == 0 && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
					let acon = (ram.r32(base + 16) & CURSORF_ACON) != 0;
					if (OCR_FIRST..=OCR_LAST).contains(&str_lo) {
						self.add_object(log_lo, log_hi, str_lo, acon);
					}
					if !acon {
						let hmask = ram.r32(base + 18);
						let hcol = ram.r32(base + 20);
						let halpha = ram.r32(base + 22);
						self.active_handles = Some((hmask, hcol, halpha, 0));
						self.register_static_handles(hmask, hcol, halpha, 0, &mut collected);
					} else {
						self.active_handles = None;
						self.collect_acon_handles(ram, root, false, ram.r32(base + 18), ram.r32(base + 20), ram.r32(base + 21), &mut collected);
					}
				}
			}
		} else if ram.r32(base + 6) == log_lo {
			// Win8 / 8.1 / 10 / 11 x86 CURSOR object: self-pointer at +0x18 (base + 6).
			let str_buf = ram.r32(base + 8);
			let rt_word = ram.r32(base + 9);
			let acon = (ram.r32(base + 11) & CURSORF_ACON) != 0;
			if (OCR_FIRST..=OCR_LAST).contains(&str_buf) && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
				self.add_object(log_lo, 0, str_buf, acon);
			}
			if !acon {
				let hmask = ram.r32(base + 13);
				let hcol = ram.r32(base + 14);
				let halpha = ram.r32(base + 15);
				let huser = ram.r32(base + 20);
				self.active_handles = Some((hmask, hcol, halpha, huser));
				self.register_static_handles(hmask, hcol, halpha, huser, &mut collected);
			} else {
				self.active_handles = None;
				self.collect_acon_handles(ram, root, false, ram.r32(base + 12), ram.r32(base + 14), 0, &mut collected);
			}
		} else if self.win7_layout || (base >= 1 && ram.r32(base - 1) == POOL_TAG_USCU) || ((ram.r32(base + 7) >> 16) == RT_CURSOR && (ram.r32(base + 7) & 0xFFFF) >= 0xC000) {
			// Win7 x86 CURSOR object: strName.Buffer at +0x18 (base + 6).
			let str_buf = ram.r32(base + 6);
			let rt_word = ram.r32(base + 7);
			let acon = (ram.r32(base + 8) & CURSORF_ACON) != 0;
			if (OCR_FIRST..=OCR_LAST).contains(&str_buf) && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
				self.add_object(log_lo, 0, str_buf, acon);
			}
			if !acon {
				let hmask = ram.r32(base + 10);
				let hcol = ram.r32(base + 11);
				let halpha = ram.r32(base + 12);
				let huser = ram.r32(base + 17);
				self.active_handles = Some((hmask, hcol, halpha, huser));
				self.register_static_handles(hmask, hcol, halpha, huser, &mut collected);
			} else {
				self.active_handles = None;
				self.collect_acon_handles(ram, root, true, ram.r32(base + 9), ram.r32(base + 11), 0, &mut collected);
			}
		}
		collected.retain(|h| !self.blanked_handles.contains(h));
		collected
	}

	fn is_valid_cursor_at<M: CursorMem + ?Sized>(&self, ram: &M, root: PageRoot, log_lo: u32, log_hi: u32) -> bool {
		if log_lo == 0 && log_hi == 0 {
			return false;
		}
		let Some(cur_pa) = translate_session_va(ram, root, log_lo, log_hi) else {
			return false;
		};
		if (cur_pa & 3) != 0 || (cur_pa & 0xFFF) > 0xF70 || cur_pa + 0x90 > ram.byte_len() {
			return false;
		}
		let base = cur_pa >> 2;
		if self.ptr_bytes == 8 {
			if ram.r32(base + 12) == log_lo && ram.r32(base + 13) == log_hi {
				return true;
			}
			if self.winxp_x64_layout || (base >= 3 && ram.r32(base - 3) == POOL_TAG_USCU) {
				let str_hi = ram.r32(base + 13);
				let rt_word = ram.r32(base + 14);
				return str_hi == 0 && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000;
			}
			return false;
		}
		if ram.r32(base + 6) == log_lo {
			return true;
		}
		let rt_word = ram.r32(base + 7);
		(self.win7_layout || (base >= 1 && ram.r32(base - 1) == POOL_TAG_USCU))
			&& (rt_word >> 16) == RT_CURSOR
			&& (rt_word & 0xFFFF) >= 0xC000
	}

	fn collect_bmobj_probes<M: CursorMem + ?Sized>(
		&self,
		ram: &M,
		handles: &HashSet<u32>,
		max_probes: usize,
	) -> Vec<(usize, u32, u32, u32)> {
		let mut probes = Vec::new();
		if handles.is_empty() || max_probes == 0 {
			return probes;
		}
		let is64 = self.ptr_bytes == 8;
		let h2_off = if is64 { 8 } else { 5 };
		let sizl_off = if is64 { 14 } else { 8 };
		let words = (ram.byte_len() >> 2).saturating_sub(32);
		let mut i = 0usize;
		while i < words && probes.len() < max_probes {
			let byte_off = i * 4;
			if (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.byte_len() {
				let cur_page = byte_off >> 12;
				let next_page = ram.next_candidate_page(cur_page);
				if next_page > cur_page {
					i = (next_page << 10).min(words);
					continue;
				}
				if ram.page_ro(byte_off).is_none_or(is_all_zero) {
					i += 1024;
					continue;
				}
			}
			let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(words);
			while i < page_end && probes.len() < max_probes {
				let h = ram.r32(i);
				if h != 0 && ((h >> 16) & 0x7F) == GDI_TYPE_BITMAP && handles.contains(&h) && ram.r32(i + h2_off) == h {
					let cx = ram.r32(i + sizl_off);
					let cy = ram.r32(i + sizl_off + 1);
					let cj = ram.r32(i + sizl_off + 2);
					if (8..=256).contains(&cx) && (8..=512).contains(&cy) && (32..=262_144).contains(&cj) {
						let (pv_lo, pv_hi) = read_surface_pv_bits(ram, i, is64, cy, cj);
						if pv_lo != 0 || pv_hi != 0 {
							probes.push((i * 4, pv_lo, pv_hi, cj));
						}
					}
				}
				i += 1;
			}
		}
		probes
	}

	fn select_best_page_root<M: CursorMem + ?Sized>(
		&self,
		ram: &M,
		candidates: &[PageRoot],
		log_lo: u32,
		log_hi: u32,
		probe_handles: &HashSet<u32>,
	) -> Option<PageRoot> {
		if candidates.is_empty() {
			return None;
		}
		// Only scan RAM for BMOBJ probes when we need to disambiguate multiple candidates.
		if candidates.len() == 1 {
			return Some(candidates[0]);
		}
		let probes = self.collect_bmobj_probes(ram, probe_handles, 64);
		let mut best: Option<((bool, usize, usize, usize), PageRoot)> = None;
		let mut saw_inline_probe = false;
		for &cand in candidates {
			let cur_ok = self.is_valid_cursor_at(ram, cand, log_lo, log_hi);
			let mut inline_all_ok = 0usize;
			let mut inline_self_ok = 0usize;
			let mut non_inline_all_ok = 0usize;
			for &(bpa, pv_lo, pv_hi, cj) in &probes {
				match surface_inline_self_ok(ram, cand, bpa, pv_lo, pv_hi) {
					Some(true) => {
						saw_inline_probe = true;
						inline_self_ok += 1;
						if all_surface_chunks_mapped(ram, cand, pv_lo, pv_hi, cj) {
							inline_all_ok += 1;
						}
					}
					Some(false) => {
						saw_inline_probe = true;
					}
					None => {
						if all_surface_chunks_mapped(ram, cand, pv_lo, pv_hi, cj) {
							non_inline_all_ok += 1;
						}
					}
				}
			}
			let score = (cur_ok, inline_all_ok, inline_self_ok, non_inline_all_ok);
			if best.is_none_or(|(bscore, _)| score > bscore) {
				best = Some((score, cand));
			}
		}
		let ((cur_ok, inline_all_ok, inline_self_ok, non_inline_all_ok), chosen) = best?;
		// Refuse to blank surfaces under a PD that fails validation against every discovered inline BMOBJ.
		if saw_inline_probe && inline_self_ok == 0 && non_inline_all_ok == 0 && !cur_ok {
			return None;
		}
		if saw_inline_probe && inline_all_ok == 0 && inline_self_ok == 0 && non_inline_all_ok == 0 {
			return None;
		}
		Some(chosen)
	}

	fn init_suppression<M: CursorMem + ?Sized>(&mut self, ram: &M, log_lo: u32, log_hi: u32) {
		let is64 = self.ptr_bytes == 8;
		self.win7_layout = self.cursor_records.iter().any(|r| r.win7);
		self.winxp_x64_layout = self.cursor_records.iter().any(|r| r.winxp_x64);
		let mut anchors: Vec<(u32, u32, usize)> = Vec::new();
		for rec in &self.cursor_records {
			if rec.va_lo != 0 {
				if rec.va_lo == log_lo && (!is64 || rec.va_hi == log_hi) {
					anchors.push((rec.va_lo, rec.va_hi, rec.pa));
				}
			} else if (log_lo >= 0x8000_0000 || (is64 && log_hi >= 0xFFFF_8000)) && (rec.pa & 0xFFF) == (log_lo as usize & 0xFFF) {
				if let Some(Some(obj)) = self.by_va.get(&((((if is64 { log_hi } else { 0 }) as u64) << 32) | (log_lo as u64))) {
					if obj.id == rec.id {
						anchors.push((log_lo, if is64 { log_hi } else { 0 }, rec.pa));
					}
				}
			}
		}
		if anchors.is_empty() {
			for rec in &self.cursor_records {
				if rec.va_lo != 0 {
					anchors.push((rec.va_lo, rec.va_hi, rec.pa));
					break;
				}
			}
		}
		if anchors.is_empty() {
			for (&va, obj_opt) in &self.by_va {
				let Some(obj) = obj_opt else { continue };
				let va_lo = va as u32;
				let va_hi = if is64 { (va >> 32) as u32 } else { 0 };
				if let Some(m) = self.cursor_records.iter().find(|r| {
					r.va_lo == 0
						&& (r.win7 || self.winxp_x64_layout)
						&& r.id == obj.id
						&& (r.pa & 0xFFF) == (va_lo as usize & 0xFFF)
				}) {
					anchors.push((va_lo, va_hi, m.pa));
					break;
				}
			}
		}
		if anchors.is_empty() {
			self.suppress_phase = SuppressPhase::Failed;
			return;
		}
		let mut seen_roots: HashSet<(u8, usize, u32)> = HashSet::new();
		let mut candidates: Vec<PageRoot> = Vec::new();
		for (ava_lo, ava_hi, apa) in anchors {
			for root in find_session_page_roots(ram, is64, ava_lo, ava_hi, apa) {
				let key = (
					match root.mode {
						PageMode::P32 => 0,
						PageMode::Pae => 1,
						PageMode::X64 => 2,
					},
					root.root_pa,
					root.quad,
				);
				if seen_roots.insert(key) {
					candidates.push(root);
				}
			}
		}
		let mut probe_handles = HashSet::new();
		for rec in &self.cursor_records {
			if !rec.acon {
				for h in [rec.hbm_mask, rec.hbm_color, rec.hbm_alpha, rec.hbm_user_alpha] {
					if is_bitmap_handle(h) {
						probe_handles.insert(h);
					}
				}
			}
		}
		let Some(root) = self.select_best_page_root(ram, &candidates, log_lo, log_hi, &probe_handles) else {
			self.suppress_phase = SuppressPhase::Failed;
			return;
		};
		self.page_root = Some(root);

		let records = self.cursor_records.clone();
		let mut dummy = Vec::new();
		for rec in &records {
			if !rec.acon {
				self.register_static_handles(rec.hbm_mask, rec.hbm_color, rec.hbm_alpha, rec.hbm_user_alpha, &mut dummy);
			} else {
				self.collect_acon_handles(ram, root, rec.win7, rec.cpcur, rec.aspcur_lo, rec.aspcur_hi, &mut dummy);
			}
		}
		let _ = self.inspect_active_cursor(ram, log_lo, log_hi);

		if self.mask_handles.is_empty() && self.color_handles.is_empty() {
			self.suppress_phase = SuppressPhase::Failed;
			return;
		}
		self.surf_scan_at = 0;
		self.suppress_phase = SuppressPhase::Scan;
	}

	fn try_blank_surface_at<M: CursorMem + ?Sized>(&mut self, ram: &mut M, root: PageRoot, i: usize) -> bool {
		let words = (ram.byte_len() >> 2).saturating_sub(32);
		if i >= words {
			return false;
		}
		let h = ram.r32(i);
		if h == 0 || ((h >> 16) & 0x7f) != GDI_TYPE_BITMAP {
			return false;
		}
		let is_mask = self.mask_handles.contains(&h);
		let is_color = !is_mask && self.color_handles.contains(&h);
		if !is_mask && !is_color {
			return false;
		}
		let is64 = self.ptr_bytes == 8;
		let h2_off = if is64 { 8 } else { 5 };
		let sizl_off = if is64 { 14 } else { 8 };
		if ram.r32(i + h2_off) != h {
			return false;
		}
		let cx = ram.r32(i + sizl_off);
		let cy = ram.r32(i + sizl_off + 1);
		let cj = ram.r32(i + sizl_off + 2);
		if !(8..=256).contains(&cx) || !(8..=512).contains(&cy) || !(32..=262_144).contains(&cj) {
			return false;
		}
		let (pv_lo, pv_hi) = read_surface_pv_bits(ram, i, is64, cy, cj);
		if pv_lo == 0 && pv_hi == 0 {
			return false;
		}
		let bmobj_pa = i * 4;
		// Reject inline BMOBJs belonging to a different Windows session (whose pvBits VA
		// under `root` points into unrelated live win32k paged pool instead of `bmobj_pa`).
		if surface_inline_self_ok(ram, root, bmobj_pa, pv_lo, pv_hi) == Some(false) {
			return false;
		}
		let is_mono_mask = is_mask && self.mono_mask_handles.contains(&h);
		let double_height_mask = is_mask && (is_mono_mask || cy == cx * 2) && cy >= 16 && (cy & 1) == 0;
		let half = cj >> 1;
		let ldelta = if is64 {
			ram.r32(i + sizl_off + 8) as i32
		} else {
			ram.r32(i + sizl_off + 5) as i32
		};
		// Part A: atomically translate and validate ALL 0..cj chunks before writing a single byte.
		let mut plan: Vec<(usize, usize, u8)> = Vec::new();
		let mut off = 0u32;
		while off < cj {
			let (va_lo, carry) = pv_lo.overflowing_add(off);
			let va_hi = pv_hi.wrapping_add(carry as u32);
			let page_rem = 0x1000 - (va_lo & 0xFFF);
			let mut chunk = (cj - off).min(page_rem);
			if double_height_mask && off < half && off + chunk > half {
				chunk = half - off;
			}
			let Some(pa) = translate_session_va(ram, root, va_lo, va_hi) else {
				return false;
			};
			let clen = chunk as usize;
			if !pa.checked_add(clen).is_some_and(|e| e <= ram.byte_len()) {
				return false;
			}
			let fill_byte = if is_mask {
				if !double_height_mask || off < half { 0xFF } else { 0x00 }
			} else {
				0x00
			};
			plan.push((pa, clen, fill_byte));
			off += chunk;
		}
		self.surface_pas.insert(h, bmobj_pa);
		if self.blanked_handles.contains(&h) {
			return false;
		}
		let save_full = !self.saved_surfaces.contains_key(&h) && cj <= 262_144;
		let mut saved_bytes = if save_full { Vec::with_capacity(cj as usize) } else { Vec::new() };
		let mut originals: Vec<Vec<u8>> = Vec::with_capacity(plan.len());
		for &(pa, clen, _) in &plan {
			let mut orig = vec![0u8; clen];
			if !ram.read_bytes(pa, &mut orig) {
				return false;
			}
			if save_full {
				saved_bytes.extend_from_slice(&orig);
			}
			originals.push(orig);
		}
		let mut wrote_any = false;
		for (&(pa, clen, fill_byte), original) in plan.iter().zip(originals.into_iter()) {
			if self.blanked_chunk_pas.contains(&pa) {
				continue;
			}
			if ram.fill_bytes(pa, clen, fill_byte) {
				self.blanked_chunks.push(BlankedChunk { pa, original, fill_byte });
				self.blanked_chunk_pas.insert(pa);
				wrote_any = true;
			}
		}
		if save_full && saved_bytes.len() == cj as usize {
			let eff_delta = if ldelta != 0 {
				ldelta
			} else {
				(cj / cy.max(1)) as i32
			};
			self.saved_surfaces.insert(
				h,
				SavedSurfaceBitmap {
					width: cx,
					height: cy,
					ldelta: eff_delta,
					bytes: saved_bytes,
					is_mono_mask,
				},
			);
		}
		if wrote_any || !self.blanked_chunks.is_empty() {
			self.blanked_handles.insert(h);
		}
		wrote_any
	}

	fn blank_cached_unblanked_surfaces<M: CursorMem + ?Sized>(&mut self, ram: &mut M) -> bool {
		let Some(root) = self.page_root else {
			return false;
		};
		if self.surface_pas.is_empty()
			|| self.surface_pas.keys().all(|h| self.blanked_handles.contains(h))
		{
			return false;
		}
		let pending: Vec<usize> = self
			.surface_pas
			.iter()
			.filter(|(h, _)| !self.blanked_handles.contains(h))
			.map(|(_, &pa)| pa)
			.collect();
		let mut wrote_any = false;
		for pa in pending {
			if self.try_blank_surface_at(ram, root, pa >> 2) {
				wrote_any = true;
			}
		}
		wrote_any
	}

	fn scan_surfaces_slice<M: CursorMem + ?Sized>(&mut self, ram: &mut M) {
		let Some(root) = self.page_root else {
			self.suppress_phase = SuppressPhase::Failed;
			return;
		};
		let words = (ram.byte_len() >> 2).saturating_sub(32);
		let to = advance_slice_end(ram, self.surf_scan_at, words);
		let mut wrote_in_slice = false;
		let mut i = self.surf_scan_at;
		while i < to {
			let byte_off = i * 4;
			if (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.byte_len() {
				let cur_page = byte_off >> 12;
				let next_page = ram.next_candidate_page(cur_page);
				if next_page > cur_page {
					i = (next_page << 10).min(to);
					continue;
				}
				if ram.page_ro(byte_off).is_none_or(is_all_zero) {
					i += 1024;
					continue;
				}
			}
			let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(to);
			while i < page_end {
				if self.try_blank_surface_at(ram, root, i) {
					wrote_in_slice = true;
				}
				i += 1;
			}
		}
		if wrote_in_slice {
			self.clear_phys_current(ram);
			self.refresh_decoded_active();
		}
		self.surf_scan_at = to;
		if to >= words {
			if !self.blanked_chunks.is_empty() {
				self.clear_phys_current(ram);
				self.refresh_decoded_active();
				self.suppress_phase = SuppressPhase::Blanked;
			} else {
				self.suppress_phase = SuppressPhase::Failed;
			}
		}
	}

	/// Applies or restores modern Windows cursor blanking based on `host_dom_cursor_active`.
	pub fn update_suppression_mem<M: CursorMem + ?Sized>(&mut self, ram: &mut M, log_lo: u32, log_hi: u32, host_dom_cursor_active: bool) {
		if host_dom_cursor_active {
			if self.suppress_phase == SuppressPhase::Failed && self.suppress_retries < 8 && (log_lo != 0 || log_hi != 0) {
				if self.suppress_retry_cooldown > 0 {
					self.suppress_retry_cooldown -= 1;
					return;
				}
				self.suppress_retries += 1;
				self.suppress_retry_cooldown = 120;
				self.suppress_phase = SuppressPhase::Idle;
			}
			if self.suppress_phase == SuppressPhase::Idle {
				self.init_suppression(ram, log_lo, log_hi);
			}
			if self.suppress_phase == SuppressPhase::Restored {
				for c in &self.blanked_chunks {
					let _ = ram.fill_bytes(c.pa, c.original.len(), c.fill_byte);
				}
				self.clear_phys_current(ram);
				self.suppress_phase = SuppressPhase::Blanked;
			}
			if self.suppress_phase == SuppressPhase::Blanked {
				let active_unblanked = self.inspect_active_cursor(ram, log_lo, log_hi);
				if self.blank_cached_unblanked_surfaces(ram) {
					self.clear_phys_current(ram);
				}
				self.refresh_decoded_active();
				let need_rescan = active_unblanked.iter().any(|h| {
					!self.blanked_handles.contains(h)
						&& !self.surface_pas.contains_key(h)
						&& !self.failed_handles.contains(h)
				});
				if need_rescan {
					self.surf_scan_at = 0;
					self.suppress_phase = SuppressPhase::Scan;
				}
			}
			if self.suppress_phase == SuppressPhase::Scan {
				let active_unblanked = self.inspect_active_cursor(ram, log_lo, log_hi);
				// Run at most ONE bounded slice per poll tick so update_suppression never stalls
				// the UI/worker thread with an unbounded synchronous full-RAM scan.
				self.scan_surfaces_slice(ram);
				if self.suppress_phase != SuppressPhase::Scan {
					for h in &active_unblanked {
						if !self.blanked_handles.contains(h) && !self.surface_pas.contains_key(h) {
							self.failed_handles.insert(*h);
						}
					}
					self.refresh_decoded_active();
				} else if !active_unblanked.is_empty()
					&& active_unblanked.iter().all(|h| self.blanked_handles.contains(h))
				{
					self.clear_phys_current(ram);
					self.refresh_decoded_active();
					self.suppress_phase = SuppressPhase::Blanked;
				}
			}
		} else if self.suppress_phase == SuppressPhase::Blanked || (self.suppress_phase == SuppressPhase::Scan && !self.blanked_chunks.is_empty()) {
			for c in &self.blanked_chunks {
				let _ = ram.write_bytes(c.pa, &c.original);
			}
			self.clear_phys_current(ram);
			self.suppress_phase = SuppressPhase::Restored;
		}
	}

	/// Applies or restores modern Windows cursor blanking on a flat byte slice.
	pub fn update_suppression(&mut self, ram: &mut [u8], log_lo: u32, log_hi: u32, host_dom_cursor_active: bool) {
		self.update_suppression_mem(ram, log_lo, log_hi, host_dom_cursor_active);
	}

	/// Syncs suppression using the current logical cursor pointer stored at `pair_pa`.
	pub fn sync_suppression(&mut self, ram: &mut [u8], host_dom_cursor_active: bool) {
		self.sync_suppression_mem(ram, host_dom_cursor_active);
	}

	/// Syncs suppression using the current logical cursor pointer stored at `pair_pa` across `CursorMem`.
	pub fn sync_suppression_mem<M: CursorMem + ?Sized>(&mut self, ram: &mut M, host_dom_cursor_active: bool) {
		let Some(pair_pa) = self.pair_pa else {
			return;
		};
		let at = (pair_pa >> 2) + (self.ptr_bytes >> 2);
		let lo = ram.r32(at);
		let hi = if self.ptr_bytes == 8 { ram.r32(at + 1) } else { 0 };
		self.update_suppression_mem(ram, lo, hi, host_dom_cursor_active);
	}

	/// Advances discovery/suppression and reads the active modern Windows cursor shape.
	pub fn read(&mut self, ram: &mut [u8], pos: Option<(u32, u32)>, host_dom_cursor_active: bool) -> Option<ModernCursorShape> {
		self.read_mem(ram, pos, host_dom_cursor_active)
	}

	/// Advances discovery/suppression and reads the active modern Windows cursor shape across `CursorMem`.
	pub fn read_mem<M: CursorMem + ?Sized>(&mut self, ram: &mut M, pos: Option<(u32, u32)>, host_dom_cursor_active: bool) -> Option<ModernCursorShape> {
		if !self.locate(ram, pos) {
			return None;
		}
		let pair_pa = self.pair_pa?;
		let at = (pair_pa >> 2) + (self.ptr_bytes >> 2);
		let lo = ram.r32(at);
		let hi = if self.ptr_bytes == 8 { ram.r32(at + 1) } else { 0 };
		if lo == 0 && hi == 0 {
			self.failures = 0;
			self.update_suppression_mem(ram, 0, 0, host_dom_cursor_active);
			return Some(ModernCursorShape { resource_id: 0, name: None, hidden: true, animated: false });
		}
		let kernel = if self.ptr_bytes == 8 { hi >= 0xFFFF_8000 } else { lo >= 0x8000_0000 };
		if !kernel {
			self.failures += 1;
			if self.failures > 4 {
				let keep_objects = !self.by_va.is_empty();
				self.pair_pa = None;
				self.candidates.clear();
				self.phase = if keep_objects { ScanPhase::Pairs } else { ScanPhase::Idle };
				self.scan_at = 0;
				self.failures = 0;
				// Preserve already-blanked surfaces across transient pair re-location so
				// intermittent mode/cursor transitions never re-expose the guest cursor.
				if !(self.suppress_phase == SuppressPhase::Blanked && !self.blanked_chunks.is_empty()) {
					self.reset_suppression();
				}
			}
			return None;
		}
		self.failures = 0;
		self.update_suppression_mem(ram, lo, hi, host_dom_cursor_active);
		let obj = self.by_va.get(&((((if self.ptr_bytes == 8 { hi } else { 0 }) as u64) << 32) | (lo as u64))).copied().flatten();
		match obj {
			Some(o) => Some(ModernCursorShape { resource_id: o.id, name: modern_ocr_name(o.id), hidden: false, animated: o.acon }),
			None => Some(ModernCursorShape { resource_id: OCR_FIRST, name: Some("arrow"), hidden: false, animated: false }),
		}
	}

	/// Synchronously completes cursor discovery and surface blanking in a single call
	/// (used on snapshot restore at tick 0 so the guest never draws a stale or duplicate pointer
	/// before suppression activates).
	pub fn suppress_immediately(
		&mut self,
		ram: &mut [u8],
		pos: Option<(u32, u32)>,
		host_dom_cursor_active: bool,
	) -> Option<ModernCursorShape> {
		self.suppress_immediately_mem(ram, pos, host_dom_cursor_active)
	}

	/// Synchronously completes cursor discovery and surface blanking across `CursorMem` (including
	/// `ChunkedRam` pages at `PA >= 128 MiB` on `wasm32`).
	pub fn suppress_immediately_mem<M: CursorMem + ?Sized>(
		&mut self,
		ram: &mut M,
		pos: Option<(u32, u32)>,
		host_dom_cursor_active: bool,
	) -> Option<ModernCursorShape> {
		let words = (ram.byte_len() >> 2).saturating_sub(8);
		let pass_slices = (ram.byte_len() / (SLICE_WORDS * 4)) + 2;
		let max_locate_slices = (pass_slices * 2 + 8).max(32);
		let start_attempts = self.attempts;
		let start_unconfirmed = self.unconfirmed;
		for _ in 0..max_locate_slices {
			if self.locate(ram, pos) || self.phase == ScanPhase::Failed {
				break;
			}
			// Allow at most 1 full-RAM pair scan pass per suppress_immediately call.
			if self.attempts > start_attempts {
				break;
			}
			// Do not spin or guess candidates[0] when waiting for a real pointer move.
			if self.phase == ScanPhase::Pairs && (self.scan_at >= words || self.unconfirmed > start_unconfirmed) {
				break;
			}
		}
		if self.phase != ScanPhase::Ready {
			return None;
		}
		let shape = self.read_mem(ram, pos, host_dom_cursor_active);
		if host_dom_cursor_active {
			for _ in 0..pass_slices.max(16) {
				if self.suppress_phase != SuppressPhase::Scan {
					break;
				}
				self.scan_surfaces_slice(ram);
			}
		}
		shape
	}
}

// ---------------------------------------------------------------------------
// Legacy Windows (NT 4.0 / Win2k / Win2k-SMP / WinXP) Cursor Bitmap Blanking
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
struct NtLogicalLayout {
	cur_name: usize,
	cur_rt: usize,
	cur_mask: usize,
	cur_color: usize,
	q_spcur: usize,
}

const NT4_LOGICAL_LAYOUT: NtLogicalLayout = NtLogicalLayout {
	cur_name: 0x24,
	cur_rt: 0x2A,
	cur_mask: 0x3C,
	cur_color: 0x40,
	q_spcur: 0xDC,
};

const WIN2K_LOGICAL_LAYOUT: NtLogicalLayout = NtLogicalLayout {
	cur_name: 0x18,
	cur_rt: 0x1E,
	cur_mask: 0x28,
	cur_color: 0x2C,
	q_spcur: 0xD4,
};

#[derive(Clone, Copy, Debug)]
struct NtGuestBitmap {
	cx: u32,
	scan0: u32,
	delta: i32,
	height: u32,
}

#[derive(Clone, Debug)]
struct NtBlankedBitmap {
	bm: NtGuestBitmap,
	original: Vec<u8>,
}

/// Native Rust cursor bitmap blanker for NT 4.0, Windows 2000 (UP & SMP), and Windows XP.
///
/// Locates win32k's `gasyscur` table directly in physical RAM, resolves a session page root
/// (even when the CPU is halted in `ntoskrnl` idle loop), locates the GDI handle table, and
/// blanks every system cursor's (and active custom cursor's) `hbmMask` / `hbmColor` bitmaps
/// in guest RAM so GDI paints zero cursor pixels into the framebuffer.
#[derive(Default)]
pub struct NtLogicalCursorSuppressor {
	layout: Option<NtLogicalLayout>,
	page_root: Option<PageRoot>,
	gasyscur_pa: Option<usize>,
	table_count: usize,
	log_pa: Option<usize>,
	log_searched: bool,
	log_failed_scans: u32,
	gdi_table_pa: Option<usize>,
	gdi_table_va: Option<u32>,
	gdi_table_pages: HashMap<usize, usize>,
	gdi_searched: bool,
	blanked: HashMap<u32, (u32, u32, Vec<NtBlankedBitmap>)>,
	decoded_cursors: HashMap<u32, (u32, u32, i32, i32, Vec<u8>)>,
	active_log_va: Option<u32>,
	suppressed: bool,
	failed_scans: u32,
	retry_cooldown: u32,
}

impl NtLogicalCursorSuppressor {
	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed && !self.blanked.is_empty()
	}

	pub fn blanked_count(&self) -> usize {
		self.blanked.len()
	}

	pub fn active_cursor_shape(&self, ram: &[u8]) -> Option<ModernCursorShape> {
		let (root, layout) = (self.page_root?, self.layout?);
		let va = self.active_log_va?;
		let id = Self::cursor_id(ram, root, layout, va)?;
		if id == 0 {
			return Some(ModernCursorShape {
				resource_id: OCR_FIRST,
				name: Some("arrow"),
				hidden: false,
				animated: false,
			});
		}
		let name = modern_ocr_name(id)?;
		Some(ModernCursorShape {
			resource_id: id,
			name: Some(name),
			hidden: false,
			animated: id == 32514 || id == 32650,
		})
	}

	pub fn active_cursor_image(&self) -> Option<(u32, u32, i32, i32, &[u8])> {
		if let Some(va) = self.active_log_va {
			if let Some((w, h, hx, hy, rgba)) = self.decoded_cursors.get(&va) {
				return Some((*w, *h, *hx, *hy, rgba.as_slice()));
			}
		}
		self.decoded_cursors
			.values()
			.next()
			.map(|(w, h, hx, hy, rgba)| (*w, *h, *hx, *hy, rgba.as_slice()))
	}

	fn r32_va(ram: &[u8], root: PageRoot, va: u32) -> Option<u32> {
		let p = translate_session_va(ram, root, va, 0)?;
		if (p & 0xFFF) <= 0xFFC && p + 4 <= ram.len() {
			return Some(u32::from_le_bytes(ram[p..p + 4].try_into().unwrap()));
		}
		let mut b = [0u8; 4];
		for k in 0..4 {
			let pk = translate_session_va(ram, root, va.wrapping_add(k as u32), 0)?;
			if pk >= ram.len() {
				return None;
			}
			b[k] = ram[pk];
		}
		Some(u32::from_le_bytes(b))
	}

	fn cursor_id(ram: &[u8], root: PageRoot, layout: NtLogicalLayout, va: u32) -> Option<u32> {
		if va < 0x8000_0000 {
			return None;
		}
		let p = translate_session_va(ram, root, va, 0)?;
		if (p & 0xFFF) > 0xFC0 || p + 0x44 > ram.len() {
			return None;
		}
		let rt = u16::from_le_bytes([ram[p + layout.cur_rt], ram[p + layout.cur_rt + 1]]);
		if rt != RT_CURSOR as u16 {
			return None;
		}
		// Reject Vista/Win7 CURSOR structs so NtLogicalCursorSuppressor never hijacks
		// tinyvista/tiny7 from ModernCursorSuppressor. On real Win7/Vista x86 snapshots,
		// hbmAlpha at +0x30 is often 0, while the pool tag at p - 4 is POOL_TAG_USCU
		// (Win2k/WinXP do not place POOL_TAG_USCU at p - 4).
		if layout.cur_color == 0x2C {
			if p >= 4 && u32::from_le_bytes(ram[p - 4..p].try_into().unwrap()) == POOL_TAG_USCU {
				return None;
			}
		}
		let name = u32::from_le_bytes(ram[p + layout.cur_name..p + layout.cur_name + 4].try_into().unwrap());
		Some(if name < 0x10000 { name } else { 0 })
	}

	fn verify_root_for_table(
		ram: &[u8],
		root: PageRoot,
		table_pa: usize,
	) -> Option<(NtLogicalLayout, usize)> {
		for layout in [WIN2K_LOGICAL_LAYOUT, NT4_LOGICAL_LAYOUT] {
			let mut count = 0usize;
			for n in 0..32usize {
				let off = table_pa + n * 8;
				if off + 8 > ram.len() {
					break;
				}
				let id = u32::from_le_bytes(ram[off..off + 4].try_into().unwrap()) & 0xFFFF;
				let cur = u32::from_le_bytes(ram[off + 4..off + 8].try_into().unwrap());
				if n < 5 && id != (OCR_FIRST + n as u32) {
					count = 0;
					break;
				}
				if Self::cursor_id(ram, root, layout, cur) != Some(id) {
					break;
				}
				count += 1;
			}
			if count >= 5 {
				return Some((layout, count));
			}
		}
		None
	}

	fn find_page_root_for_table(
		ram: &[u8],
		table_pa: usize,
		hint_root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<(PageRoot, NtLogicalLayout, usize)> {
		if table_pa.checked_add(8).map_or(true, |end| end > ram.len()) {
			return None;
		}
		let mut candidates = Vec::new();
		if let Some(r) = hint_root {
			match r.paging {
				crate::guest_windows::Paging::Pae(pdpt_pa) => {
					let cur0 = u32::from_le_bytes(ram[table_pa + 4..table_pa + 8].try_into().unwrap());
					let quad = (cur0 >> 30) & 3;
					let pdpt = (pdpt_pa & !0x1F) + (quad as usize) * 8;
					if pdpt + 8 <= ram.len() {
						let lo = u32::from_le_bytes(ram[pdpt..pdpt + 4].try_into().unwrap());
						if (lo & 1) != 0 {
							candidates.push(PageRoot { mode: PageMode::Pae, root_pa: (lo & !0xFFF) as usize, quad });
						}
					}
				}
				crate::guest_windows::Paging::X86(pd_pa) => {
					candidates.push(PageRoot { mode: PageMode::P32, root_pa: pd_pa & !0xFFF, quad: 0 });
				}
				crate::guest_windows::Paging::Flat => {}
			}
		}
		if cpu_cr3 != 0 {
			if cpu_pae {
				let cur0 = u32::from_le_bytes(ram[table_pa + 4..table_pa + 8].try_into().unwrap());
				let quad = (cur0 >> 30) & 3;
				let pdpt = (cpu_cr3 & !0x1F) as usize + (quad as usize) * 8;
				if pdpt + 8 <= ram.len() {
					let lo = u32::from_le_bytes(ram[pdpt..pdpt + 4].try_into().unwrap());
					if (lo & 1) != 0 {
						candidates.push(PageRoot { mode: PageMode::Pae, root_pa: (lo & !0xFFF) as usize, quad });
					}
				}
			} else {
				candidates.push(PageRoot { mode: PageMode::P32, root_pa: (cpu_cr3 & !0xFFF) as usize, quad: 0 });
			}
		}
		for cand in candidates {
			if let Some((layout, count)) = Self::verify_root_for_table(ram, cand, table_pa) {
				return Some((cand, layout, count));
			}
		}
		// Fallback: scan 4 KiB pages for a 32-bit PD (or PAE PD) mapping gasyscur[0].pcur to a CURSOR.
		let cur0 = u32::from_le_bytes(ram[table_pa + 4..table_pa + 8].try_into().unwrap());
		let num_pages = ram.len() >> 12;
		let pde_word_32 = ((cur0 >> 22) & 0x3FF) as usize;
		let pde_word_pae = (((cur0 >> 21) & 0x1FF) as usize) * 2;
		let quad = (cur0 >> 30) & 3;
		for p in 0..num_pages {
			let pd_pa = p << 12;
			if !cpu_pae {
				let pde = r32_ram(ram, (pd_pa >> 2) + pde_word_32);
				if (pde & 1) != 0 {
					let cand = PageRoot { mode: PageMode::P32, root_pa: pd_pa, quad: 0 };
					if let Some((layout, count)) = Self::verify_root_for_table(ram, cand, table_pa) {
						return Some((cand, layout, count));
					}
				}
			} else {
				let lo = r32_ram(ram, (pd_pa >> 2) + pde_word_pae);
				let hi = r32_ram(ram, (pd_pa >> 2) + pde_word_pae + 1);
				if (lo & 1) != 0 && (hi & 0x000F_FFFF) == 0 {
					let cand = PageRoot { mode: PageMode::Pae, root_pa: pd_pa, quad };
					if let Some((layout, count)) = Self::verify_root_for_table(ram, cand, table_pa) {
						return Some((cand, layout, count));
					}
				}
			}
		}
		None
	}

	fn locate(&mut self, ram: &[u8], hint_root: Option<&Root>, cpu_cr3: u32, cpu_pae: bool) -> bool {
		if self.gasyscur_pa.is_some() && self.page_root.is_some() && self.layout.is_some() {
			return true;
		}
		let words = ram.len() >> 2;
		if words < 16 {
			return false;
		}
		// Scan physical RAM for win32k's gasyscur table: { u16 id, u16 _, u32 pcur } with ids 32512..32516.
		let end = words.saturating_sub(12);
		let mut i = 0usize;
		while i < end {
			let byte_off = i * 4;
			if (byte_off & 0xFFF) == 0 && byte_off + 4096 <= ram.len() && is_all_zero(&ram[byte_off..byte_off + 4096]) {
				i += 1024;
				continue;
			}
			let page_end = (((byte_off & !0xFFF) + 4096) >> 2).min(end);
			while i < page_end {
				if (r32_ram(ram, i) & 0xFFFF) != OCR_FIRST {
					i += 1;
					continue;
				}
				let p0 = r32_ram(ram, i + 1);
				if p0 < 0x8000_0000 {
					i += 1;
					continue;
				}
				if (r32_ram(ram, i + 2) & 0xFFFF) != OCR_FIRST + 1 || r32_ram(ram, i + 3) < 0x8000_0000 {
					i += 1;
					continue;
				}
				if (r32_ram(ram, i + 4) & 0xFFFF) != OCR_FIRST + 2 || r32_ram(ram, i + 5) < 0x8000_0000 {
					i += 1;
					continue;
				}
				if (r32_ram(ram, i + 6) & 0xFFFF) != OCR_FIRST + 3 || r32_ram(ram, i + 7) < 0x8000_0000 {
					i += 1;
					continue;
				}
				let table_pa = i * 4;
				if let Some((page_root, layout, count)) = Self::find_page_root_for_table(ram, table_pa, hint_root, cpu_cr3, cpu_pae) {
					self.gasyscur_pa = Some(table_pa);
					self.page_root = Some(page_root);
					self.layout = Some(layout);
					self.table_count = count;
					self.failed_scans = 0;
					self.retry_cooldown = 0;
					self.locate_log_pair(ram);
					return true;
				}
				i += 1;
			}
		}
		self.failed_scans += 1;
		false
	}

	fn locate_log_pair(&mut self, ram: &[u8]) {
		if self.log_pa.is_some() || self.log_searched {
			return;
		}
		let (Some(table_pa), Some(root), Some(layout)) = (self.gasyscur_pa, self.page_root, self.layout) else {
			return;
		};
		let max_log_scans = if ram.len() >= 1024 * 1024 * 1024 { 1 } else { 6 };
		let table_end = table_pa + self.table_count * 8;
		let start = table_pa.saturating_sub(0x1000) & !3;
		let end = (table_end + 0x1000).min(ram.len().saturating_sub(8));
		// Pass 1: exact match where gpcurLogCurrent == gpcurPhysCurrent (both pointing to a valid CURSOR).
		let mut pa = start;
		while pa < end {
			if pa + 4 > table_pa && pa < table_end {
				pa += 4;
				continue;
			}
			let log = u32::from_le_bytes(ram[pa..pa + 4].try_into().unwrap());
			let phys = u32::from_le_bytes(ram[pa + 4..pa + 8].try_into().unwrap());
			if log >= 0x8000_0000 && phys == log && Self::cursor_id(ram, root, layout, log).is_some() {
				self.log_pa = Some(pa);
				return;
			}
			pa += 4;
		}
		// Pass 2: Win2k 32bpp/shadow or ACON where gpcurLogCurrent and gpcurPhysCurrent both point to
		// valid CURSOR objects (or one is valid and the other is NULL), preferring Win2k's +132 hint
		// (gpcurPhysCurrent at +0x84, gpcurLogCurrent at +0x88; +0x80 is gidCursorTimer).
		if layout.cur_mask == WIN2K_LOGICAL_LAYOUT.cur_mask {
			let hint_pa = table_pa + 132;
			if hint_pa + 8 <= ram.len() {
				let log = u32::from_le_bytes(ram[hint_pa..hint_pa + 4].try_into().unwrap());
				let phys = u32::from_le_bytes(ram[hint_pa + 4..hint_pa + 8].try_into().unwrap());
				let log_ok = log == 0 || Self::cursor_id(ram, root, layout, log).is_some();
				let phys_ok = phys == 0 || Self::cursor_id(ram, root, layout, phys).is_some();
				if (log != 0 || phys != 0) && log_ok && phys_ok {
					self.log_pa = Some(hint_pa);
					return;
				}
			}
		}
		let mut pa = start;
		while pa < end {
			if pa + 4 > table_pa && pa < table_end {
				pa += 4;
				continue;
			}
			let log = u32::from_le_bytes(ram[pa..pa + 4].try_into().unwrap());
			let phys = u32::from_le_bytes(ram[pa + 4..pa + 8].try_into().unwrap());
			if log >= 0x8000_0000
				&& phys >= 0x8000_0000
				&& Self::cursor_id(ram, root, layout, log).is_some()
				&& Self::cursor_id(ram, root, layout, phys).is_some()
			{
				self.log_pa = Some(pa);
				return;
			}
			pa += 4;
		}
		// Pass 3: Windows XP SP3 places gpcurLogCurrent/gpcurPhysCurrent in win32k .bss
		// next to gptCursorAsync (e.g. PA 0x02f1_3a20 = gasyscur - 0x36230, outside +/- 0x1000).
		// Scan physical RAM for an adjacent identical pair matching any gasyscur cursor VA.
		let mut sys_vas: HashSet<u32> = HashSet::with_capacity(self.table_count);
		for i in 0..self.table_count {
			let off = table_pa + i * 8 + 4;
			if off + 4 <= ram.len() {
				let va = u32::from_le_bytes(ram[off..off + 4].try_into().unwrap());
				if va >= 0x8000_0000 {
					sys_vas.insert(va);
				}
			}
		}
		if !sys_vas.is_empty() && ram.len() >= 8 {
			let words = (ram.len() - 4) >> 2;
			for w in 0..words {
				let v = r32_ram(ram, w);
				if v >= 0x8000_0000 && r32_ram(ram, w + 1) == v && sys_vas.contains(&v) {
					self.log_pa = Some(w << 2);
					return;
				}
			}
		}
		self.log_failed_scans += 1;
		if self.log_failed_scans >= max_log_scans {
			self.log_searched = true;
		}
	}

	fn find_gdi_table_va(
		ram: &[u8],
		root: PageRoot,
		pages: &HashMap<usize, usize>,
	) -> Option<u32> {
		let (&sample_pg, &sample_pa) = pages.iter().next()?;
		let target_pfn = (sample_pa >> 12) as u32;
		let words = ram.len() >> 2;
		let matches_all = |base_va: u32| -> bool {
			pages.iter().all(|(&pg, &pa)| {
				let va = base_va.wrapping_add((pg as u32).wrapping_mul(0x1000));
				translate_session_va(ram, root, va, 0) == Some(pa)
			})
		};
		// Scan win32k / session space first (skipping 0x8000_0000..0x9FFF_FFFF KSEG0 direct map).
		match root.mode {
			PageMode::P32 => {
				for pde_i in 0x280u32..0x3F0u32 {
					let pde_idx = (root.root_pa >> 2) + pde_i as usize;
					if pde_idx >= words {
						break;
					}
					let pde = r32_ram(ram, pde_idx);
					if (pde & 1) == 0 || (pde & 0x80) != 0 {
						continue;
					}
					let pt_base = ((pde & !0xFFF) as usize) >> 2;
					if pt_base + 1024 > words {
						continue;
					}
					for pte_i in 0..1024u32 {
						let pte = r32_ram(ram, pt_base + pte_i as usize);
						if (pte & 1) != 0 && (pte >> 12) == target_pfn {
							let page_va = (pde_i << 22) | (pte_i << 12);
							let base_va = page_va.wrapping_sub((sample_pg as u32).wrapping_mul(0x1000));
							if base_va >= 0xA000_0000 && matches_all(base_va) {
								return Some(base_va);
							}
						}
					}
				}
			}
			PageMode::Pae => {
				let quad_base = root.quad << 30;
				if quad_base >= 0x8000_0000 {
					for pde_i in 0u32..512u32 {
						let va_hi_part = quad_base | (pde_i << 21);
						if !(0xA000_0000..0xFC00_0000).contains(&va_hi_part) {
							continue;
						}
						let e2 = (root.root_pa >> 2) + (pde_i as usize) * 2;
						if e2 + 1 >= words {
							break;
						}
						let pde_lo = r32_ram(ram, e2);
						let pde_hi = r32_ram(ram, e2 + 1);
						if (pde_lo & 1) == 0 || (pde_hi & 0x000F_FFFF) != 0 || (pde_lo & 0x80) != 0 {
							continue;
						}
						let pt_base = ((pde_lo & !0xFFF) as usize) >> 2;
						if pt_base + 1024 > words {
							continue;
						}
						for pte_i in 0..512u32 {
							let pte_lo = r32_ram(ram, pt_base + (pte_i as usize) * 2);
							let pte_hi = r32_ram(ram, pt_base + (pte_i as usize) * 2 + 1);
							if (pte_lo & 1) != 0 && (pte_hi & 0x000F_FFFF) == 0 && (pte_lo >> 12) == target_pfn {
								let page_va = va_hi_part | (pte_i << 12);
								let base_va = page_va.wrapping_sub((sample_pg as u32).wrapping_mul(0x1000));
								if base_va >= 0xA000_0000 && matches_all(base_va) {
									return Some(base_va);
								}
							}
						}
					}
				}
			}
			PageMode::X64 => {}
		}
		None
	}

	fn find_gdi_table(
		ram: &[u8],
		root: PageRoot,
		handles: &[u32],
	) -> (Option<usize>, Option<u32>, HashMap<usize, usize>) {
		let words = ram.len() >> 2;
		if words < 16 || handles.is_empty() {
			return (None, None, HashMap::new());
		}
		let mut want: HashMap<u32, Vec<usize>> = HashMap::new();
		for &h in handles {
			let idx = (h & 0xFFFF) as usize;
			let key = ((h >> 16) & 0xFFFF) | (5 << 16);
			let list = want.entry(key).or_default();
			if !list.contains(&idx) {
				list.push(idx);
			}
		}
		let mut votes: HashMap<usize, u32> = HashMap::new();
		let mut verified_pages: HashMap<usize, HashMap<usize, u32>> = HashMap::new();
		for k in 2..words {
			let w = r32_ram(ram, k) & 0x00FF_FFFF;
			if ((w >> 16) & 0xFF) != 5 {
				continue;
			}
			let Some(indices) = want.get(&w) else {
				continue;
			};
			// pobj at k - 2 must be a kernel pointer (>= 0x80000000)
			let surf = r32_ram(ram, k - 2);
			if surf < 0x8000_0000 {
				continue;
			}
			let entry_pa = (k - 2) << 2;
			let entry_obj = Self::r32_va(ram, root, surf);
			for &idx in indices {
				let handle = ((w & 0xFFFF) << 16) | (idx as u32);
				if (entry_pa & 0xFFF) == ((idx & 0xFF) * 16) && entry_obj == Some(handle) {
					let pg = idx >> 8;
					let page_pa = entry_pa & !0xFFF;
					*verified_pages.entry(pg).or_default().entry(page_pa).or_insert(0) += 1;
				}
				if let Some(base) = entry_pa.checked_sub(idx * 16) {
					*votes.entry(base).or_insert(0) += 1;
				}
			}
		}
		let mut pages = HashMap::new();
		for (pg, candidates) in verified_pages {
			if let Some((&page_pa, _)) = candidates.iter().max_by_key(|&(_, n)| n) {
				pages.insert(pg, page_pa);
			}
		}
		let base_pa = votes
			.into_iter()
			.filter(|&(_, n)| n >= 2)
			.max_by_key(|&(_, n)| n)
			.map(|(base, _)| base);
		let table_va = Self::find_gdi_table_va(ram, root, &pages);
		(base_pa, table_va, pages)
	}

	fn gdi_entry_pa(
		ram: &[u8],
		root: PageRoot,
		gdi_table_pa: Option<usize>,
		gdi_table_va: Option<u32>,
		gdi_table_pages: &HashMap<usize, usize>,
		handle: u32,
	) -> Option<usize> {
		let idx = (handle & 0xFFFF) as usize;
		if let Some(table_va) = gdi_table_va {
			if let Some(ent) = translate_session_va(ram, root, table_va.wrapping_add((idx as u32) * 16), 0) {
				if ent + 16 <= ram.len() {
					return Some(ent);
				}
			}
		}
		if let Some(&page_pa) = gdi_table_pages.get(&(idx >> 8)) {
			let ent = page_pa + (idx & 0xFF) * 16;
			if ent + 16 <= ram.len() {
				return Some(ent);
			}
		}
		let ent = gdi_table_pa? + idx * 16;
		(ent + 16 <= ram.len()).then_some(ent)
	}

	fn bitmap_of(
		ram: &[u8],
		root: PageRoot,
		gdi_table_pa: Option<usize>,
		gdi_table_va: Option<u32>,
		gdi_table_pages: &HashMap<usize, usize>,
		handle: u32,
	) -> Option<NtGuestBitmap> {
		let ent = Self::gdi_entry_pa(ram, root, gdi_table_pa, gdi_table_va, gdi_table_pages, handle)?;
		let entry_type = u32::from_le_bytes(ram[ent + 8..ent + 12].try_into().unwrap()) & 0x00FF_FFFF;
		if entry_type != (((handle >> 16) & 0xFFFF) | (5 << 16)) {
			return None;
		}
		let surf = u32::from_le_bytes(ram[ent..ent + 4].try_into().unwrap());
		if surf < 0x8000_0000 || Self::r32_va(ram, root, surf) != Some(handle) {
			return None;
		}
		// Bound cursor bitmap dimensions so forged/corrupt SURFOBJ lDelta or cjBits cannot OOM.
		const MAX_NT_BITMAP_DELTA: u32 = 4096;
		const MAX_NT_BITMAP_BYTES: u32 = 512 * 1024;
		// SURFOBJ: sizlBitmap {cx, cy}, cjBits, pvBits, pvScan0, lDelta
		let mut o = 0x10u32;
		while o < 0x60 {
			let cx = Self::r32_va(ram, root, surf.wrapping_add(o))?;
			let cy = Self::r32_va(ram, root, surf.wrapping_add(o + 4))?;
			let cj = Self::r32_va(ram, root, surf.wrapping_add(o + 8))?;
			let delta = Self::r32_va(ram, root, surf.wrapping_add(o + 20))? as i32;
			if (8..=256).contains(&cx) && (8..=512).contains(&cy) && delta != 0 {
				let abs_d = delta.unsigned_abs();
				if abs_d >= cx / 8
					&& abs_d <= MAX_NT_BITMAP_DELTA
					&& cj > 0
					&& cj <= MAX_NT_BITMAP_BYTES
					&& abs_d.checked_mul(cy) == Some(cj)
				{
					let scan0 = Self::r32_va(ram, root, surf.wrapping_add(o + 16))?;
					if scan0 >= 0x8000_0000 {
						return Some(NtGuestBitmap { cx, scan0, delta, height: cy });
					}
				}
			}
			o += 4;
		}
		None
	}

	fn bitmap_pas(ram: &[u8], root: PageRoot, bm: NtGuestBitmap) -> Option<Vec<usize>> {
		const MAX_NT_BITMAP_DELTA: u32 = 4096;
		const MAX_NT_BITMAP_BYTES: u32 = 512 * 1024;
		let width_u32 = bm.delta.unsigned_abs();
		let height_u32 = bm.height;
		if width_u32 == 0 || height_u32 == 0 || width_u32 > MAX_NT_BITMAP_DELTA || height_u32 > 512 {
			return None;
		}
		let total_u32 = width_u32.checked_mul(height_u32)?;
		if total_u32 > MAX_NT_BITMAP_BYTES {
			return None;
		}
		let total = usize::try_from(total_u32).ok()?;
		if total > ram.len() {
			return None;
		}
		let width = width_u32 as usize;
		let height = height_u32 as usize;
		let mut pas = Vec::with_capacity(total);
		for y in 0..height {
			let row_va = bm.scan0.wrapping_add((y as i32).wrapping_mul(bm.delta) as u32);
			let mut x = 0usize;
			while x < width {
				let va = row_va.wrapping_add(x as u32);
				let page_off = (va & 0xFFF) as usize;
				let chunk_len = (width - x).min(0x1000 - page_off);
				let p = translate_session_va(ram, root, va, 0)?;
				if p.checked_add(chunk_len).is_none_or(|end| end > ram.len()) {
					return None;
				}
				pas.extend(p..p + chunk_len);
				x += chunk_len;
			}
		}
		Some(pas)
	}

	fn fill_bitmap(ram: &mut [u8], root: PageRoot, bm: NtGuestBitmap, split_row: usize, a: u8, b: u8) -> Option<NtBlankedBitmap> {
		let pas = Self::bitmap_pas(ram, root, bm)?;
		let width = bm.delta.unsigned_abs() as usize;
		let mut original = Vec::with_capacity(pas.len());
		for (i, &p) in pas.iter().enumerate() {
			original.push(ram[p]);
			ram[p] = if (i / width) < split_row { a } else { b };
		}
		Some(NtBlankedBitmap { bm, original })
	}

	fn restore(&mut self, ram: &mut [u8], hint_root: Option<&Root>) -> usize {
		let Some(root) = self.page_root else {
			self.blanked.clear();
			self.suppressed = false;
			return 0;
		};
		let mut restored = 0;
		for (_, (_, _, saved)) in self.blanked.drain() {
			for s in saved {
				if let Some(pas) = Self::bitmap_pas(ram, root, s.bm) {
					if pas.len() == s.original.len() {
						for (p, &orig) in pas.into_iter().zip(s.original.iter()) {
							ram[p] = orig;
						}
						restored += 1;
					}
				}
			}
		}
		if restored > 0 {
			self.force_reshape(ram, hint_root);
		}
		self.suppressed = false;
		restored
	}

	fn force_reshape(&self, ram: &mut [u8], hint_root: Option<&Root>) {
		if let Some(log_pa) = self.log_pa {
			if log_pa + 8 <= ram.len() {
				ram[log_pa..log_pa + 8].fill(0);
			}
		}
		// Also clear gpqCursor->spcurCurrent (both via desktop queue enumeration and near
		// gasyscur) so win32k's next WM_SETCURSOR unconditionally calls zzzUpdateCursorImage
		// and hands GDI the blanked bitmap.
		let (Some(table_pa), Some(root), Some(layout)) = (self.gasyscur_pa, self.page_root, self.layout) else {
			return;
		};
		let clear_q_spcur = |ram: &mut [u8], gpq: u32| {
			if let Some(q_pa) = translate_session_va(ram, root, gpq.wrapping_add(layout.q_spcur as u32), 0) {
				if (q_pa & 0xFFF) <= 0xFFC && q_pa + 4 <= ram.len() {
					let spcur = u32::from_le_bytes(ram[q_pa..q_pa + 4].try_into().unwrap());
					if Self::cursor_id(ram, root, layout, spcur).is_some_and(|id| id > 0) {
						ram[q_pa..q_pa + 4].fill(0);
					}
				}
			}
		};
		if let Some(gw_root) = hint_root {
			if let Some(queues) = guest_windows::find_queue_vas(ram, gw_root) {
				for pq in queues {
					clear_q_spcur(ram, pq);
				}
			}
		}
		let start = table_pa.saturating_sub(0x2000) & !3;
		let end = (table_pa + 0x2000).min(ram.len().saturating_sub(4));
		let mut pa = start;
		while pa < end {
			let gpq = u32::from_le_bytes(ram[pa..pa + 4].try_into().unwrap());
			if (0xE000_0000..0xF800_0000).contains(&gpq) {
				clear_q_spcur(ram, gpq);
			}
			pa += 4;
		}
	}

	/// Synchronizes NT4 / Win2k / Win2k-SMP / WinXP cursor bitmap blanking with `host_dom_cursor_active`.
	pub fn sync(
		&mut self,
		ram: &mut [u8],
		hint_root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
		host_dom_cursor_active: bool,
	) -> usize {
		if !host_dom_cursor_active {
			return self.restore(ram, hint_root);
		}
		let large_ram = ram.len() >= 1024 * 1024 * 1024;
		let max_failed_scans = if large_ram { 1 } else { 6 };
		let base_retry = if large_ram { 600 } else { 120 };
		if self.failed_scans >= max_failed_scans {
			if self.retry_cooldown > 0 {
				self.retry_cooldown -= 1;
				return 0;
			}
			let shift = (self.failed_scans - max_failed_scans).min(4);
			self.retry_cooldown = (base_retry << shift).min(if large_ram { 2400 } else { 1920 });
		}
		if !self.locate(ram, hint_root, cpu_cr3, cpu_pae) {
			return 0;
		}
		self.locate_log_pair(ram);
		let (Some(table_pa), Some(root), Some(layout)) = (self.gasyscur_pa, self.page_root, self.layout) else {
			return 0;
		};

		let mut pending: Vec<(u32, u32, u32, u32)> = Vec::new();
		let mut seen = HashSet::new();
		let mut enqueue = |cur_va: u32| {
			if cur_va < 0x8000_0000 || !seen.insert(cur_va) {
				return;
			}
			if Self::cursor_id(ram, root, layout, cur_va).is_none() {
				return;
			}
			let Some(p) = translate_session_va(ram, root, cur_va, 0) else {
				return;
			};
			if (p & 0xFFF) > 0xFC0 || p + 0x44 > ram.len() {
				return;
			}
			let flags = u32::from_le_bytes(ram[p + 0x20..p + 0x24].try_into().unwrap());
			if layout.cur_mask == WIN2K_LOGICAL_LAYOUT.cur_mask && (flags & 0x08) != 0 {
				// Win2k CURSORF_ACON stores cpcur at +0x24 and aspcur[] at +0x2C (not hbmMask/hbmColor).
				return;
			}
			let mask = u32::from_le_bytes(ram[p + layout.cur_mask..p + layout.cur_mask + 4].try_into().unwrap());
			if mask == 0 {
				return;
			}
			let color = u32::from_le_bytes(ram[p + layout.cur_color..p + layout.cur_color + 4].try_into().unwrap());
			// Win2k SP4 tagCURSOR stores cached shadow/alpha bitmap hbmAlpha at +0x30 (sub_A003CD3D).
			// If non-zero on >8bpp, win32k passes hbmAlpha with SPS_ALPHA (0x10) and ignores hbmMask/hbmColor.
			let alpha = if layout.cur_mask == WIN2K_LOGICAL_LAYOUT.cur_mask {
				let h = u32::from_le_bytes(ram[p + 0x30..p + 0x34].try_into().unwrap());
				if ((h >> 16) & 0x7F) == 5 { h } else { 0 }
			} else {
				0
			};
			if self.blanked.get(&cur_va).is_some_and(|&(m, a, _)| m == mask && (alpha == 0 || a == alpha)) {
				return;
			}
			pending.push((cur_va, mask, color, alpha));
		};
		let collect_acon_frames = |cur_va: u32, out: &mut Vec<u32>| {
			if layout.cur_mask != WIN2K_LOGICAL_LAYOUT.cur_mask || cur_va < 0x8000_0000 {
				return;
			}
			let Some(p) = translate_session_va(ram, root, cur_va, 0) else { return; };
			if (p & 0xFFF) > 0xFC0 || p + 0x44 > ram.len() { return; }
			let flags = u32::from_le_bytes(ram[p + 0x20..p + 0x24].try_into().unwrap());
			if (flags & 0x08) == 0 { return; }
			let cpcur = u32::from_le_bytes(ram[p + 0x24..p + 0x28].try_into().unwrap()).min(64);
			let aspcur = u32::from_le_bytes(ram[p + 0x2C..p + 0x30].try_into().unwrap());
			if aspcur < 0x8000_0000 { return; }
			for idx in 0..cpcur {
				if let Some(frame_va) = Self::r32_va(ram, root, aspcur.wrapping_add(idx * 4)) {
					out.push(frame_va);
				}
			}
		};

		let is_win2k_pair = layout.cur_mask == WIN2K_LOGICAL_LAYOUT.cur_mask
			&& self.log_pa == Some(table_pa + 132);
		let mut to_enqueue: Vec<u32> = Vec::new();
		for i in 0..self.table_count {
			let off = table_pa + i * 8 + 4;
			if off + 4 <= ram.len() {
				let cur_va = u32::from_le_bytes(ram[off..off + 4].try_into().unwrap());
				collect_acon_frames(cur_va, &mut to_enqueue);
				to_enqueue.push(cur_va);
			}
		}
		if let Some(log_pa) = self.log_pa {
			if log_pa + 8 <= ram.len() {
				let slot0 = u32::from_le_bytes(ram[log_pa..log_pa + 4].try_into().unwrap());
				let slot1 = u32::from_le_bytes(ram[log_pa + 4..log_pa + 8].try_into().unwrap());
				// Win2k SP4 places (gpcurPhysCurrent, gpcurLogCurrent) at (+132, +136), reversed from NT4/XP.
				let (active_log, active_phys) = if is_win2k_pair { (slot1, slot0) } else { (slot0, slot1) };
				if active_log >= 0x8000_0000 {
					self.active_log_va = Some(active_log);
				}
				collect_acon_frames(active_log, &mut to_enqueue);
				collect_acon_frames(active_phys, &mut to_enqueue);
				to_enqueue.push(active_log);
				to_enqueue.push(active_phys);
			}
		}
		for cur_va in to_enqueue {
			enqueue(cur_va);
		}

		if pending.is_empty() {
			return self.blanked.len();
		}

		if self.gdi_table_pa.is_none() && self.gdi_table_va.is_none() && self.gdi_table_pages.is_empty() && !self.gdi_searched {
			let handles: Vec<u32> = pending.iter().map(|&(_, m, _, _)| m).collect();
			let (base_pa, table_va, pages) = Self::find_gdi_table(ram, root, &handles);
			self.gdi_table_pa = base_pa;
			self.gdi_table_va = table_va;
			self.gdi_table_pages = pages;
			if self.gdi_table_pa.is_some() || self.gdi_table_va.is_some() || !self.gdi_table_pages.is_empty() {
				self.gdi_searched = true;
			}
		}
		if self.gdi_table_pa.is_none() && self.gdi_table_va.is_none() && self.gdi_table_pages.is_empty() {
			return 0;
		}
		let gdi_table_pa = self.gdi_table_pa;
		let gdi_table_va = self.gdi_table_va;
		let gdi_table_pages = &self.gdi_table_pages;

		let mut changed = false;
		for (cur_va, mask_h, color_h, alpha_h) in pending {
			// If mask/color were already blanked before Win2k lazily attached hbmAlpha,
			// blank only the new hbmAlpha so saved mask/color originals stay intact.
			if alpha_h != 0 && self.blanked.get(&cur_va).is_some_and(|&(m, a, _)| m == mask_h && a == 0) {
				if let Some(alpha_bm) = Self::bitmap_of(ram, root, gdi_table_pa, gdi_table_va, gdi_table_pages, alpha_h) {
					if let Some(sa) = Self::fill_bitmap(ram, root, alpha_bm, alpha_bm.height as usize, 0x00, 0x00) {
						if let Some(entry) = self.blanked.get_mut(&cur_va) {
							entry.1 = alpha_h;
							entry.2.push(sa);
						}
						changed = true;
					}
				}
				continue;
			}
			let Some(mask_bm) = Self::bitmap_of(ram, root, gdi_table_pa, gdi_table_va, gdi_table_pages, mask_h) else {
				continue;
			};
			let mut saved = Vec::new();
			let mut complete = if color_h == 0 {
				if let Some(s) = Self::fill_bitmap(ram, root, mask_bm, (mask_bm.height >> 1) as usize, 0xFF, 0x00) {
					saved.push(s);
					true
				} else {
					false
				}
			} else {
				let color_bm = Self::bitmap_of(ram, root, gdi_table_pa, gdi_table_va, gdi_table_pages, color_h);
				let s1 = Self::fill_bitmap(ram, root, mask_bm, mask_bm.height as usize, 0xFF, 0xFF);
				let s2 = color_bm.and_then(|cb| Self::fill_bitmap(ram, root, cb, cb.height as usize, 0x00, 0x00));
				let ok = s1.is_some() && s2.is_some();
				if let Some(s) = s1 {
					saved.push(s);
				}
				if let Some(s) = s2 {
					saved.push(s);
				}
				ok
			};
			if alpha_h != 0 {
				let sa = Self::bitmap_of(ram, root, gdi_table_pa, gdi_table_va, gdi_table_pages, alpha_h)
					.and_then(|alpha_bm| Self::fill_bitmap(ram, root, alpha_bm, alpha_bm.height as usize, 0x00, 0x00));
				if let Some(s) = sa {
					saved.push(s);
				} else {
					complete = false;
				}
			}
			if !saved.is_empty() {
				let (hot_x, hot_y) = translate_session_va(ram, root, cur_va, 0)
					.and_then(|p| {
						if layout.cur_mask == WIN2K_LOGICAL_LAYOUT.cur_mask {
							// Win2k SP4 stores i16 xHotspot/yHotspot at +0x24/+0x26 (+0x3C/+0x40 are rcBounds.right/bottom);
							// XP stores u32 at +0x3C/+0x40.
							if is_win2k_pair && p + 0x28 <= ram.len() {
								let hx = i16::from_le_bytes([ram[p + 0x24], ram[p + 0x25]]) as i32;
								let hy = i16::from_le_bytes([ram[p + 0x26], ram[p + 0x27]]) as i32;
								if (0..64).contains(&hx) && (0..64).contains(&hy) {
									return Some((hx, hy));
								}
							} else if p + 0x44 <= ram.len() {
								let hx = u32::from_le_bytes(ram[p + 0x3C..p + 0x40].try_into().unwrap()) as i32;
								let hy = u32::from_le_bytes(ram[p + 0x40..p + 0x44].try_into().unwrap()) as i32;
								if (0..64).contains(&hx) && (0..64).contains(&hy) {
									return Some((hx, hy));
								}
							}
						} else {
							let h_off = layout.cur_mask.saturating_sub(4);
							if p + h_off + 4 <= ram.len() {
								let hx = u16::from_le_bytes([ram[p + h_off], ram[p + h_off + 1]]) as i32;
								let hy = u16::from_le_bytes([ram[p + h_off + 2], ram[p + h_off + 3]]) as i32;
								if hx < 64 && hy < 64 {
									return Some((hx, hy));
								}
							}
						}
						None
					})
					.unwrap_or((0, 0));
				let mask_data = SavedSurfaceBitmap {
					width: saved[0].bm.cx,
					height: saved[0].bm.height,
					ldelta: saved[0].bm.delta,
					bytes: saved[0].original.clone(),
					is_mono_mask: color_h == 0,
				};
				let color_data = (color_h != 0).then(|| saved.get(1)).flatten().map(|c| SavedSurfaceBitmap {
					width: c.bm.cx,
					height: c.bm.height,
					ldelta: c.bm.delta,
					bytes: c.original.clone(),
					is_mono_mask: false,
				});
				if let Some(decoded) = decode_cursor_bitmap_set(Some(&mask_data), color_data.as_ref(), None, None, hot_x, hot_y) {
					self.decoded_cursors.insert(cur_va, decoded);
				}
				if complete {
					self.blanked.insert(cur_va, (mask_h, alpha_h, saved));
				}
				changed = true;
			}
		}
		if changed {
			self.suppressed = true;
			self.force_reshape(ram, hint_root);
		}
		self.blanked.len()
	}
}

// ---------------------------------------------------------------------------
// Legacy Windows (Win2k / XP / NT4) Reversible Queue Cursor Suppression
// ---------------------------------------------------------------------------

/// Reversible input-queue `iCursorLevel` suppressor for NT-family guests (Win2k/XP).
#[derive(Default)]
pub struct LegacyCursorSuppressor {
	saved_levels: HashMap<usize, i32>,
	suppressed: bool,
}

impl LegacyCursorSuppressor {
	pub fn reset(&mut self) {
		self.saved_levels.clear();
		self.suppressed = false;
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed
	}

	/// Suppresses or restores guest queue `iCursorLevel` according to `host_dom_cursor_active`.
	pub fn sync(&mut self, ram: &mut [u8], root: Option<&Root>, host_dom_cursor_active: bool) -> usize {
		if !host_dom_cursor_active {
			let mut restored = 0;
			for (phys, orig) in self.saved_levels.drain() {
				if phys + 4 <= ram.len() {
					let cur = i32::from_le_bytes(ram[phys..phys + 4].try_into().unwrap());
					if cur == -1 {
						ram[phys..phys + 4].copy_from_slice(&orig.to_le_bytes());
						restored += 1;
					}
				}
			}
			self.suppressed = false;
			return restored;
		}

		let Some(root) = root else {
			return 0;
		};
		// Vista/Win7+ cursor suppression is owned by ModernCursorSuppressor; overwriting
		// iCursorLevel to -1 on Nt61 clears gpcurLogCurrent and breaks modern cursor tracking.
		if matches!(root.era, crate::guest_windows::Era::Nt61) {
			return 0;
		}
		// Discover queue iCursorLevel physical addresses and record prior levels so
		// Pointer Lock cleanly restores them.
		let Some(addrs) = guest_windows::find_cursor_level_addrs(ram, root) else {
			return 0;
		};
		let mut written = 0;
		for phys in addrs {
			if self.suppress_level_at(ram, phys) {
				written += 1;
			}
		}
		written
	}

	/// Directly suppresses one queue `iCursorLevel` at physical address `phys`, saving its original value.
	pub fn suppress_level_at(&mut self, ram: &mut [u8], phys: usize) -> bool {
		if phys + 4 > ram.len() {
			return false;
		}
		let cur = i32::from_le_bytes(ram[phys..phys + 4].try_into().unwrap());
		if cur >= 0 {
			self.saved_levels.entry(phys).or_insert(cur);
			ram[phys..phys + 4].copy_from_slice(&(-1i32).to_le_bytes());
			self.suppressed = true;
			return true;
		}
		false
	}
}

// ---------------------------------------------------------------------------
// Windows NT 3.51 (csrss.exe winsrv.dll + gdisrv) Cursor Bitmap Blanking
// ---------------------------------------------------------------------------

/// Reversible `csrss.exe` (`winsrv.dll` + `gdisrv`) cursor bitmap suppressor for Windows NT 3.51.
///
/// NT 3.51 runs USER and GDI in user-mode `csrss.exe` rather than kernel `win32k.sys`.
/// System monochrome `CURSOR` objects (`rt == 3`, `cx == 32`, `cy == 64`, `hbmColor == 0`)
/// reference 32x64 1bpp `BMOBJ` surfaces (128B AND mask + 128B XOR mask), and `gdisrv`'s
/// active `SimPointer` holds a 32x32 1bpp `psoMask` (`hdev == 0`) paired with a 32x32
/// `psoColor` surface at handle index `mask_idx - 1`. Blanking those bitmaps (AND -> 0xFF,
/// XOR/color -> 0x00) drops NT 3.51 cursor drawing to 0px while preserving `psoSave` so the
/// old snapshot cursor erases cleanly on the first move, and storing original bytes makes
/// Pointer Lock restoration reversible.
#[derive(Default)]
pub struct WinNt35CursorSuppressor {
	saved_bitmaps: HashMap<usize, Vec<u8>>,
	sim_mask_chunks: Vec<(usize, usize)>,
	sim_color_chunks: Vec<(usize, usize)>,
	mono_mask_chunks: Vec<(usize, usize, usize)>,
	csrss_cr3: u32,
	gpcur_pair_pa: Option<usize>,
	cursor_images: HashMap<u32, (u32, u32, i32, i32, Vec<u8>)>,
	active_cursor_va: u32,
	fallback_cursor_va: u32,
	suppressed: bool,
	located: bool,
	failed_scans: u32,
	retry_cooldown: u32,
}

impl WinNt35CursorSuppressor {
	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed && !self.saved_bitmaps.is_empty()
	}

	pub fn blanked_count(&self) -> usize {
		self.saved_bitmaps.len()
	}

	pub fn active_cursor_image(&self) -> Option<(u32, u32, i32, i32, &[u8])> {
		let va = if self.active_cursor_va != 0 {
			self.active_cursor_va
		} else {
			self.fallback_cursor_va
		};
		self.cursor_images
			.get(&va)
			.map(|(w, h, hx, hy, rgba)| (*w, *h, *hx, *hy, rgba.as_slice()))
	}

	pub fn restore(&mut self, ram: &mut [u8]) -> usize {
		let mut restored = 0;
		for (pa, orig) in self.saved_bitmaps.drain() {
			if pa + orig.len() <= ram.len() {
				ram[pa..pa + orig.len()].copy_from_slice(&orig);
				restored += 1;
			}
		}
		self.sim_mask_chunks.clear();
		self.sim_color_chunks.clear();
		self.mono_mask_chunks.clear();
		self.csrss_cr3 = 0;
		self.gpcur_pair_pa = None;
		self.cursor_images.clear();
		self.active_cursor_va = 0;
		self.fallback_cursor_va = 0;
		self.suppressed = false;
		self.located = false;
		restored
	}

	/// Walks `cpu_cr3` (32-bit non-PAE paging, used by Windows NT 3.51) to find the 4 KiB
	/// page-table page that maps virtual address `va` to physical address `pa`.
	fn find_pt_for_va_pa(ram: &[u8], cpu_cr3: u32, va: u32, pa: usize) -> Option<usize> {
		if cpu_cr3 == 0 {
			return None;
		}
		let pd_pa = (cpu_cr3 & !0xFFF) as usize;
		let pde_idx = (va >> 22) as usize;
		let pde_off = pd_pa.checked_add(pde_idx * 4)?;
		if pde_off.checked_add(4)? > ram.len() {
			return None;
		}
		let pde = u32::from_le_bytes(ram[pde_off..pde_off + 4].try_into().unwrap());
		// Require a present 4 KiB page table (reject 4 MiB PSE pages).
		if (pde & 1) == 0 || (pde & 0x80) != 0 {
			return None;
		}
		let pt_pa = (pde & !0xFFF) as usize;
		if pt_pa.checked_add(0x1000)? > ram.len() {
			return None;
		}
		let pte_idx = ((va >> 12) & 0x3FF) as usize;
		let pte_off = pt_pa + pte_idx * 4;
		let pte = u32::from_le_bytes(ram[pte_off..pte_off + 4].try_into().unwrap());
		let want_frame = (pa & !0xFFF) as u32;
		if (pte & 1) != 0 && (pte & !0xFFF) == want_frame {
			return Some(pt_pa);
		}
		None
	}

	/// Resolves the 4 KiB page-table page mapping `(va -> pa)` using `self.csrss_cr3`, `cpu_cr3`,
	/// or any self-mapped 32-bit non-PAE NT Page Directory (`pde[0x300] & !0xFFF == pd_pa`).
	/// NT 3.51 snapshots restore with BSP in the Idle process (`CR3 = 0x30000`), while
	/// `winsrv.dll` / `gdisrv` surfaces live in `csrss.exe`'s user-mode address space.
	fn find_pt_for_va_pa_any_nt_cr3(&mut self, ram: &[u8], cpu_cr3: u32, va: u32, pa: usize) -> Option<usize> {
		if self.csrss_cr3 != 0 {
			if let Some(pt) = Self::find_pt_for_va_pa(ram, self.csrss_cr3, va, pa) {
				return Some(pt);
			}
		}
		if cpu_cr3 != 0 {
			if let Some(pt) = Self::find_pt_for_va_pa(ram, cpu_cr3, va, pa) {
				self.csrss_cr3 = cpu_cr3 & !0xFFF;
				return Some(pt);
			}
		}
		let mut pd_pa = 0usize;
		while pd_pa + 0x1000 <= ram.len() {
			let pde768 = u32::from_le_bytes(ram[pd_pa + 0xC00..pd_pa + 0xC04].try_into().unwrap());
			if (pde768 & 1) != 0 && (pde768 & !0xFFF) == (pd_pa as u32) {
				if let Some(pt) = Self::find_pt_for_va_pa(ram, pd_pa as u32, va, pa) {
					self.csrss_cr3 = pd_pa as u32;
					return Some(pt);
				}
			}
			pd_pa += 0x1000;
		}
		None
	}

	/// Translates `va` through a 32-bit non-PAE NT Page Directory (`cr3`).
	fn translate_va_with_cr3(ram: &[u8], cr3: u32, va: u32) -> Option<usize> {
		if cr3 == 0 {
			return None;
		}
		let pd_pa = (cr3 & !0xFFF) as usize;
		let pde_idx = (va >> 22) as usize;
		let pde_off = pd_pa.checked_add(pde_idx * 4)?;
		if pde_off.checked_add(4)? > ram.len() {
			return None;
		}
		let pde = u32::from_le_bytes(ram[pde_off..pde_off + 4].try_into().unwrap());
		if (pde & 1) == 0 {
			return None;
		}
		if (pde & 0x80) != 0 {
			let pa = ((pde & !0x3F_FFFF) as usize).checked_add((va & 0x3F_FFFF) as usize)?;
			return (pa.checked_add(4)? <= ram.len()).then_some(pa);
		}
		let pt_pa = (pde & !0xFFF) as usize;
		if pt_pa.checked_add(0x1000)? > ram.len() {
			return None;
		}
		let pte_idx = ((va >> 12) & 0x3FF) as usize;
		let pte_off = pt_pa + pte_idx * 4;
		let pte = u32::from_le_bytes(ram[pte_off..pte_off + 4].try_into().unwrap());
		if (pte & 1) == 0 {
			return None;
		}
		let pa = ((pte & !0xFFF) as usize).checked_add((va & 0xFFF) as usize)?;
		(pa.checked_add(4)? <= ram.len()).then_some(pa)
	}

	/// Reads a `BMOBJ` header dword located `back` bytes before `field_pa` (virtual `self_va`).
	/// Fast-paths intra-page reads; when `field_pa - back` crosses backwards across a 4 KiB page
	/// boundary (e.g. NT 3.51 `OCR_APPSTARTING` `BMOBJ` at VA `0x00258008` whose `hsurf` sits at
	/// VA `0x00257fec` on a non-contiguous physical page), translates `self_va - back` via
	/// `csrss.exe`'s page tables.
	fn read_bmobj_header_back(
		&mut self,
		ram: &[u8],
		cpu_cr3: u32,
		self_va: u32,
		field_pa: usize,
		back: usize,
	) -> Option<u32> {
		if (field_pa & 0xFFF) >= back && field_pa >= back {
			let p = field_pa - back;
			return Some(u32::from_le_bytes(ram[p..p + 4].try_into().unwrap()));
		}
		let back_u32 = back as u32;
		if self_va < back_u32 {
			return None;
		}
		self.find_pt_for_va_pa_any_nt_cr3(ram, cpu_cr3, self_va, field_pa)?;
		let target_va = self_va.wrapping_sub(back_u32);
		let target_pa = Self::translate_va_with_cr3(ram, self.csrss_cr3, target_va)?;
		if (target_pa & 3) != 0 || target_pa.checked_add(4)? > ram.len() {
			return None;
		}
		Some(u32::from_le_bytes(ram[target_pa..target_pa + 4].try_into().unwrap()))
	}

	/// Reads `len` virtually-contiguous bytes starting at `(va, pa)` across 4 KiB page boundaries.
	fn read_surface_va(&mut self, ram: &[u8], cpu_cr3: u32, va: u32, pa: usize, len: usize) -> Option<Vec<u8>> {
		if pa >= ram.len() || len == 0 {
			return None;
		}
		let page_off = pa & 0xFFF;
		if page_off + len <= 0x1000 && pa + len <= ram.len() {
			return Some(ram[pa..pa + len].to_vec());
		}
		let pt_pa = self.find_pt_for_va_pa_any_nt_cr3(ram, cpu_cr3, va, pa)?;
		let start_pte = ((va >> 12) & 0x3FF) as usize;
		let mut out = Vec::with_capacity(len);
		let mut rem = len;
		let mut cur_off = page_off;
		let mut step = 0usize;
		while rem > 0 {
			let idx = start_pte + step;
			if idx >= 1024 {
				return None;
			}
			let pte = u32::from_le_bytes(ram[pt_pa + idx * 4..pt_pa + idx * 4 + 4].try_into().unwrap());
			if (pte & 1) == 0 {
				return None;
			}
			let frame = (pte & !0xFFF) as usize;
			let chunk_len = rem.min(0x1000 - cur_off);
			let chunk_pa = frame + cur_off;
			if chunk_pa + chunk_len > ram.len() {
				return None;
			}
			out.extend_from_slice(&ram[chunk_pa..chunk_pa + chunk_len]);
			rem -= chunk_len;
			cur_off = 0;
			step += 1;
		}
		Some(out)
	}

	/// Reverse-maps physical page frames of `CURSOR` structs to their user-mode VAs in `cr3`.
	fn reverse_map_user_frames(ram: &[u8], cr3: u32, target_frames: &HashSet<usize>) -> HashMap<usize, u32> {
		let mut out = HashMap::new();
		if cr3 == 0 || target_frames.is_empty() {
			return out;
		}
		let pd_pa = (cr3 & !0xFFF) as usize;
		if pd_pa + 0x1000 > ram.len() {
			return out;
		}
		for pde_idx in 0..512usize {
			let pde = u32::from_le_bytes(ram[pd_pa + pde_idx * 4..pd_pa + pde_idx * 4 + 4].try_into().unwrap());
			if (pde & 1) == 0 || (pde & 0x80) != 0 {
				continue;
			}
			let pt_pa = (pde & !0xFFF) as usize;
			if pt_pa + 0x1000 > ram.len() {
				continue;
			}
			for pte_idx in 0..1024usize {
				let pte = u32::from_le_bytes(ram[pt_pa + pte_idx * 4..pt_pa + pte_idx * 4 + 4].try_into().unwrap());
				if (pte & 1) == 0 {
					continue;
				}
				let frame = (pte & !0xFFF) as usize;
				if target_frames.contains(&frame) {
					let va = ((pde_idx as u32) << 22) | ((pte_idx as u32) << 12);
					out.entry(frame).or_insert(va);
				}
			}
		}
		out
	}

	fn refresh_active_cursor(&mut self, ram: &[u8]) {
		let Some(pair_pa) = self.gpcur_pair_pa else {
			return;
		};
		if pair_pa + 8 > ram.len() {
			return;
		}
		let log_va = u32::from_le_bytes(ram[pair_pa..pair_pa + 4].try_into().unwrap());
		let phys_va = u32::from_le_bytes(ram[pair_pa + 4..pair_pa + 8].try_into().unwrap());
		if phys_va != 0 && self.cursor_images.contains_key(&phys_va) {
			self.active_cursor_va = phys_va;
		} else if log_va != 0 && self.cursor_images.contains_key(&log_va) {
			self.active_cursor_va = log_va;
		} else if self.active_cursor_va == 0 {
			self.active_cursor_va = self.fallback_cursor_va;
		}
	}

	/// Blanks a virtually-contiguous surface starting at `(va, pa)` across any 4 KiB page
	/// boundaries, saving each physical chunk's original bytes for reversible restore.
	/// Returns the list of `(chunk_pa, chunk_len)` slices modified, or `None` on failure.
	#[allow(clippy::too_many_arguments)]
	fn blank_surface_va(
		&mut self,
		ram: &mut [u8],
		cpu_cr3: u32,
		va: u32,
		pa: usize,
		len: usize,
		split: usize,
		fill_a: u8,
		fill_b: u8,
	) -> Option<Vec<(usize, usize)>> {
		if pa >= ram.len() || len == 0 {
			return None;
		}
		let page_off = pa & 0xFFF;
		if page_off + len <= 0x1000 && pa + len <= ram.len() {
			self.saved_bitmaps
				.entry(pa)
				.or_insert_with(|| ram[pa..pa + len].to_vec());
			let a_len = split.min(len);
			if a_len > 0 {
				ram[pa..pa + a_len].fill(fill_a);
			}
			if a_len < len {
				ram[pa + a_len..pa + len].fill(fill_b);
			}
			return Some(vec![(pa, len)]);
		}
		// Crosses a 4 KiB page boundary: translate subsequent virtual pages via csrss.exe's PT.
		let pt_pa = self.find_pt_for_va_pa_any_nt_cr3(ram, cpu_cr3, va, pa)?;
		let start_pte = ((va >> 12) & 0x3FF) as usize;
		let mut chunks: Vec<(usize, usize, usize)> = Vec::new();
		let mut rem = len;
		let mut off_in_buf = 0usize;
		let mut cur_off_in_page = page_off;
		let mut pte_step = 0usize;
		while rem > 0 {
			let idx = start_pte + pte_step;
			if idx >= 1024 {
				return None;
			}
			let pte = u32::from_le_bytes(ram[pt_pa + idx * 4..pt_pa + idx * 4 + 4].try_into().unwrap());
			if (pte & 1) == 0 {
				return None;
			}
			let frame = (pte & !0xFFF) as usize;
			let chunk_len = rem.min(0x1000 - cur_off_in_page);
			let chunk_pa = frame + cur_off_in_page;
			if chunk_pa + chunk_len > ram.len() {
				return None;
			}
			chunks.push((chunk_pa, off_in_buf, chunk_len));
			rem -= chunk_len;
			off_in_buf += chunk_len;
			cur_off_in_page = 0;
			pte_step += 1;
		}
		let mut out_chunks = Vec::with_capacity(chunks.len());
		for (chunk_pa, buf_off, chunk_len) in chunks {
			self.saved_bitmaps
				.entry(chunk_pa)
				.or_insert_with(|| ram[chunk_pa..chunk_pa + chunk_len].to_vec());
			for k in 0..chunk_len {
				ram[chunk_pa + k] = if buf_off + k < split { fill_a } else { fill_b };
			}
			out_chunks.push((chunk_pa, chunk_len));
		}
		Some(out_chunks)
	}

	/// Synchronizes NT 3.51 `csrss.exe` cursor bitmap blanking with `host_dom_cursor_active`.
	pub fn sync(&mut self, ram: &mut [u8], cpu_cr3: u32, host_dom_cursor_active: bool) -> usize {
		if !host_dom_cursor_active {
			return self.restore(ram);
		}
		if cpu_cr3 == 0 || ram.len() > 512 * 1024 * 1024 || ram.len() < 4096 {
			return 0;
		}
		if self.suppressed && !self.saved_bitmaps.is_empty() {
			for &(chunk_pa, chunk_len) in &self.sim_mask_chunks {
				if chunk_pa + chunk_len <= ram.len()
					&& ram[chunk_pa..chunk_pa + chunk_len].iter().any(|&b| b != 0xFF)
				{
					ram[chunk_pa..chunk_pa + chunk_len].fill(0xFF);
				}
			}
			for &(chunk_pa, chunk_len) in &self.sim_color_chunks {
				if chunk_pa + chunk_len <= ram.len()
					&& ram[chunk_pa..chunk_pa + chunk_len].iter().any(|&b| b != 0x00)
				{
					ram[chunk_pa..chunk_pa + chunk_len].fill(0x00);
				}
			}
			for &(chunk_pa, chunk_len, and_len) in &self.mono_mask_chunks {
				if chunk_pa + chunk_len <= ram.len() {
					let a_end = and_len.min(chunk_len);
					if ram[chunk_pa..chunk_pa + a_end].iter().any(|&b| b != 0xFF) {
						ram[chunk_pa..chunk_pa + a_end].fill(0xFF);
					}
					if a_end < chunk_len && ram[chunk_pa + a_end..chunk_pa + chunk_len].iter().any(|&b| b != 0x00) {
						ram[chunk_pa + a_end..chunk_pa + chunk_len].fill(0x00);
					}
				}
			}
			self.refresh_active_cursor(ram);
			return self.saved_bitmaps.len();
		}
		if self.failed_scans >= 4 {
			return 0;
		}
		if self.retry_cooldown > 0 {
			self.retry_cooldown -= 1;
			return 0;
		}

		let mut bm64_by_handle: HashMap<u32, Vec<(u32, usize)>> = HashMap::new();
		let mut cursor_mask_handles: HashSet<u32> = HashSet::new();
		let mut cursor_objs: Vec<(usize, u32, u32, i32, i32)> = Vec::new();
		let mut sim_masks: Vec<(u32, u32, usize)> = Vec::new();
		let mut sim_colors: Vec<(u32, u32, usize, usize)> = Vec::new();

		let limit = ram.len().saturating_sub(0x54 + 128);
		let mut i = 0x28usize;
		while i <= limit {
			if (i & 0xFFF) == 0 && i + 4096 <= ram.len() && is_all_zero(&ram[i..i + 4096]) {
				i += 4096;
				continue;
			}
			let w = u32::from_le_bytes(ram[i..i + 4].try_into().unwrap());
			if w != 32 {
				i += 4;
				continue;
			}
			let h = u32::from_le_bytes(ram[i + 4..i + 8].try_into().unwrap());
			if h == 64 {
				// Candidate 1: 32x64 1bpp BMOBJ header at i (-0x1c = hsurf, +0x54 = bits)
				let cj = u32::from_le_bytes(ram[i + 8..i + 12].try_into().unwrap());
				if cj == 256 && i + 0x54 < ram.len() {
					let pv_bits = u32::from_le_bytes(ram[i + 12..i + 16].try_into().unwrap());
					let pv_scan0 = u32::from_le_bytes(ram[i + 16..i + 20].try_into().unwrap());
					let l_delta = u32::from_le_bytes(ram[i + 20..i + 24].try_into().unwrap());
					let i_fmt = u32::from_le_bytes(ram[i + 28..i + 32].try_into().unwrap());
					if l_delta == 4 && i_fmt == 1 && pv_bits != 0 && pv_bits == pv_scan0 {
						let self_va = pv_bits.checked_sub(0x54).unwrap_or(0);
						if let Some(hsurf) = self.read_bmobj_header_back(ram, cpu_cr3, self_va, i, 0x1c) {
							if hsurf != 0 {
								bm64_by_handle.entry(hsurf).or_default().push((pv_bits, i + 0x54));
							}
						}
					}
				}
				// Candidate 2: NT 3.51 monochrome CURSOR object (+0x18 = rt(3), +0x28 = cx(32), +0x2c = cy(64),
				// +0x34 = hbmMask, +0x38 = hbmColor(0)).
				if i + 0x14 <= ram.len() {
					let rt = u32::from_le_bytes(ram[i - 0x10..i - 0x0c].try_into().unwrap());
					let flags = u32::from_le_bytes(ram[i - 0x0c..i - 0x08].try_into().unwrap());
					let hbm_mask = u32::from_le_bytes(ram[i + 0x0c..i + 0x10].try_into().unwrap());
					let hbm_color = u32::from_le_bytes(ram[i + 0x10..i + 0x14].try_into().unwrap());
					if rt == 3 && (flags & !0xFF) == 0 && hbm_mask != 0 && hbm_color == 0 {
						cursor_mask_handles.insert(hbm_mask);
						let ocr_id = u32::from_le_bytes(ram[i - 0x08..i - 0x04].try_into().unwrap());
						let hot_x = i16::from_le_bytes(ram[i + 0x08..i + 0x0a].try_into().unwrap()) as i32;
						let hot_y = i16::from_le_bytes(ram[i + 0x0a..i + 0x0c].try_into().unwrap()) as i32;
						cursor_objs.push((i - 0x28, ocr_id, hbm_mask, hot_x, hot_y));
					}
				}
			} else if h == 32 {
				// Candidate 3: gdisrv SimPointer active 32x32 BMOBJ (hdev == 0)
				let cj = u32::from_le_bytes(ram[i + 8..i + 12].try_into().unwrap()) as usize;
				if matches!(cj, 128 | 512 | 1024 | 2048 | 3072 | 4096) && i + 0x54 < ram.len() {
					let pv_bits = u32::from_le_bytes(ram[i + 12..i + 16].try_into().unwrap());
					let pv_scan0 = u32::from_le_bytes(ram[i + 16..i + 20].try_into().unwrap());
					let l_delta = u32::from_le_bytes(ram[i + 20..i + 24].try_into().unwrap()) as usize;
					let i_fmt = u32::from_le_bytes(ram[i + 28..i + 32].try_into().unwrap());
					if pv_bits != 0 && pv_bits == pv_scan0 && l_delta > 0 && l_delta * 32 == cj {
						let self_va = pv_bits.checked_sub(0x54).unwrap_or(0);
						if self.read_bmobj_header_back(ram, cpu_cr3, self_va, i, 0x08) == Some(0) {
							if let Some(hsurf) = self.read_bmobj_header_back(ram, cpu_cr3, self_va, i, 0x1c) {
								if hsurf != 0 {
									if cj == 128 && l_delta == 4 && i_fmt == 1 {
										sim_masks.push((hsurf, pv_bits, i + 0x54));
									} else if (1..=6).contains(&i_fmt) {
										sim_colors.push((hsurf, pv_bits, i + 0x54, cj));
									}
								}
							}
						}
					}
				}
			}
			i += 4;
		}

		let mut matched_bits: Vec<(u32, usize)> = Vec::new();
		for hbm in &cursor_mask_handles {
			if let Some(pas) = bm64_by_handle.get(hbm) {
				matched_bits.extend_from_slice(pas);
			}
		}
		if matched_bits.len() < 3 {
			self.failed_scans = self.failed_scans.saturating_add(1);
			self.retry_cooldown = 120u32.saturating_mul(1u32 << self.failed_scans.min(3));
			return 0;
		}

		// Resolve csrss.exe CR3 and decode authentic unblanked cursor bitmaps before blanking RAM.
		if let Some(&(va, pa)) = matched_bits.first() {
			let _ = self.find_pt_for_va_pa_any_nt_cr3(ram, cpu_cr3, va, pa);
		}
		if self.csrss_cr3 != 0 {
			let target_frames: HashSet<usize> = cursor_objs.iter().map(|&(pa, ..)| pa & !0xFFF).collect();
			let frame_to_va = Self::reverse_map_user_frames(ram, self.csrss_cr3, &target_frames);
			self.cursor_images.clear();
			self.fallback_cursor_va = 0;
			for &(cur_pa, ocr_id, hbm_mask, hot_x, hot_y) in &cursor_objs {
				let Some(&page_va) = frame_to_va.get(&(cur_pa & !0xFFF)) else {
					continue;
				};
				let cur_va = page_va | ((cur_pa & 0xFFF) as u32);
				if let Some(pas) = bm64_by_handle.get(&hbm_mask) {
					if let Some(&(pv_bits, bits_pa)) = pas.first() {
						if let Some(raw) = self.read_surface_va(ram, cpu_cr3, pv_bits, bits_pa, 256) {
							if let Some(decoded) = decode_mono_and_xor_cursor(32, 64, 4, &raw, hot_x, hot_y) {
								self.cursor_images.insert(cur_va, decoded);
								if ocr_id == 32512 || self.fallback_cursor_va == 0 {
									self.fallback_cursor_va = cur_va;
								}
							}
						}
					}
				}
			}
			self.gpcur_pair_pa = None;
			if !self.cursor_images.is_empty() {
				let scan_end = ram.len().saturating_sub(8);
				let mut best: Option<(usize, u8)> = None;
				let mut p = 0usize;
				while p <= scan_end {
					let a = u32::from_le_bytes(ram[p..p + 4].try_into().unwrap());
					if a != 0 && self.cursor_images.contains_key(&a) {
						let b = u32::from_le_bytes(ram[p + 4..p + 8].try_into().unwrap());
						if a == b {
							let is_cur = |off: usize| -> bool {
								off + 4 <= ram.len()
									&& self
										.cursor_images
										.contains_key(&u32::from_le_bytes(ram[off..off + 4].try_into().unwrap()))
							};
							let prev_cur = p >= 4 && is_cur(p - 4);
							let next_cur = is_cur(p + 8);
							let next2_cur = is_cur(p + 12);
							// Skip cursor lookup tables such as winsrv's 8-entry hit-test border
							// table (rgcurBorder at 0x2a643b4), which begins with two SIZEWE entries.
							if !prev_cur && !next_cur && !next2_cur {
								let score = if a == self.fallback_cursor_va { 2u8 } else { 1u8 };
								if best.is_none_or(|(_, s)| score > s) {
									best = Some((p, score));
									if score == 2 {
										break;
									}
								}
							}
						}
					}
					p += 4;
				}
				self.gpcur_pair_pa = best.map(|(pa, _)| pa);
				self.refresh_active_cursor(ram);
			}
		}

		let mut count = 0usize;
		self.mono_mask_chunks.clear();
		for (pv_bits, bits_pa) in matched_bits {
			if let Some(chunks) = self.blank_surface_va(ram, cpu_cr3, pv_bits, bits_pa, 256, 128, 0xFF, 0x00) {
				let mut off = 0usize;
				for (chunk_pa, chunk_len) in chunks {
					let and_len = 128usize.saturating_sub(off).min(chunk_len);
					self.mono_mask_chunks.push((chunk_pa, chunk_len, and_len));
					off += chunk_len;
				}
				count += 1;
			}
		}
		self.sim_mask_chunks.clear();
		self.sim_color_chunks.clear();
		for (mask_hsurf, mask_va, mask_pa) in sim_masks {
			if let Some(chunks) = self.blank_surface_va(ram, cpu_cr3, mask_va, mask_pa, 128, 128, 0xFF, 0xFF) {
				self.sim_mask_chunks.extend(chunks);
				count += 1;
			}
			let mask_idx = mask_hsurf >> 16;
			let mask_lo = mask_hsurf & 0xFFFF;
			if mask_idx > 0 {
				let want_color_hsurf = ((mask_idx - 1) << 16) | mask_lo;
				for &(color_hsurf, color_va, color_pa, cj) in &sim_colors {
					if color_hsurf == want_color_hsurf {
						if let Some(chunks) = self.blank_surface_va(ram, cpu_cr3, color_va, color_pa, cj, 0, 0x00, 0x00) {
							self.sim_color_chunks.extend(chunks);
							count += 1;
						}
					}
				}
			}
		}
		self.located = true;
		self.suppressed = count > 0;
		count
	}
}

/// Protected-mode Win16 `hCursor` offsets relative to `ptCursor` (Win 3.1, Win 95, Win 98 SE, Win ME).
pub const WIN16_CURSOR_OFFSETS: &[isize] = &[63069, 3685, 3912, 12104];

/// Physical RAM read abstraction so Win16/Win9x page-table and LDT walks work on `wasm32`
/// where `Ram` keeps `0..128 MiB` flat and `128..256 MiB` (including Win98's page tables at
/// `0x0c67_6000` and LDT at `0x0d03_6000`) in chunked high storage.
pub trait Win16PhysRam {
	fn total_phys_len(&self) -> usize;
	fn read_phys_bytes(&self, pa: usize, out: &mut [u8]) -> bool;
	#[inline]
	fn read_phys_u32(&self, pa: usize) -> Option<u32> {
		let mut buf = [0u8; 4];
		self.read_phys_bytes(pa, &mut buf).then(|| u32::from_le_bytes(buf))
	}
}

impl Win16PhysRam for [u8] {
	#[inline]
	fn total_phys_len(&self) -> usize {
		self.len()
	}
	#[inline]
	fn read_phys_bytes(&self, pa: usize, out: &mut [u8]) -> bool {
		pa.checked_add(out.len()).is_some_and(|e| e <= self.len()).then(|| {
			out.copy_from_slice(&self[pa..pa + out.len()]);
		}).is_some()
	}
}

impl Win16PhysRam for crate::ram::Ram {
	#[inline]
	fn total_phys_len(&self) -> usize {
		self.low_ram_end().min(usize::MAX as u64) as usize
	}
	#[inline]
	fn read_phys_bytes(&self, pa: usize, out: &mut [u8]) -> bool {
		self.read_phys(pa as u64, out)
	}
}

struct SplitWin16Ram<'a> {
	flat: &'a [u8],
	high: Option<crate::ram::HighRamView>,
}

impl Win16PhysRam for SplitWin16Ram<'_> {
	#[inline]
	fn total_phys_len(&self) -> usize {
		self.high.map_or(self.flat.len(), |h| h.low_ram_end().min(usize::MAX as u64) as usize)
	}
	#[inline]
	fn read_phys_bytes(&self, pa: usize, out: &mut [u8]) -> bool {
		let flat_end = self.flat.len();
		let Some(end) = pa.checked_add(out.len()) else {
			return false;
		};
		if end <= flat_end {
			out.copy_from_slice(&self.flat[pa..end]);
			return true;
		}
		let Some(high) = self.high else {
			return false;
		};
		if pa >= flat_end {
			return unsafe { high.read(pa as u64, out) };
		}
		let first = flat_end - pa;
		out[..first].copy_from_slice(&self.flat[pa..flat_end]);
		unsafe { high.read(flat_end as u64, &mut out[first..]) }
	}
}

fn walk_guest_page_tables_32<R: Win16PhysRam + ?Sized>(ram: &R, cr3: u32, cr4: u32, va: u32) -> Option<usize> {
	let limit = ram.total_phys_len().checked_sub(8)?;
	if (cr4 & 0x20) != 0 {
		let pdpt_at = (cr3 & !0x1F) as usize;
		let pdpte = pdpt_at + (((va >> 30) & 3) as usize) * 8;
		let mut buf = [0u8; 8];
		if pdpte > limit || !ram.read_phys_bytes(pdpte, &mut buf) {
			return None;
		}
		let e1 = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
		if (e1 & 1) == 0 || buf[4] != 0 {
			return None;
		}
		let pde = ((e1 & !0xFFF) as usize) + (((va >> 21) & 511) as usize) * 8;
		if pde > limit || !ram.read_phys_bytes(pde, &mut buf) {
			return None;
		}
		let e2 = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
		if (e2 & 1) == 0 || buf[4] != 0 {
			return None;
		}
		if (e2 & 0x80) != 0 {
			let pa = ((e2 & !0x1F_FFFF) as usize) + ((va & 0x1F_FFFF) as usize);
			return (pa <= limit).then_some(pa);
		}
		let pte = ((e2 & !0xFFF) as usize) + (((va >> 12) & 511) as usize) * 8;
		if pte > limit || !ram.read_phys_bytes(pte, &mut buf) {
			return None;
		}
		let e3 = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
		if (e3 & 1) == 0 || buf[4] != 0 {
			return None;
		}
		let pa = ((e3 & !0xFFF) as usize) + ((va & 0xFFF) as usize);
		return (pa <= limit).then_some(pa);
	}
	let pde = ((cr3 & !0xFFF) as usize) + ((va >> 22) as usize) * 4;
	let e2 = ram.read_phys_u32(pde)?;
	if (e2 & 1) == 0 {
		return None;
	}
	if (e2 & 0x80) != 0 && (cr4 & 0x10) != 0 {
		let pa = ((e2 & !0x3F_FFFF) as usize) + ((va & 0x3F_FFFF) as usize);
		return (pa <= limit).then_some(pa);
	}
	let pte = ((e2 & !0xFFF) as usize) + (((va >> 12) & 1023) as usize) * 4;
	let e3 = ram.read_phys_u32(pte)?;
	if (e3 & 1) == 0 {
		return None;
	}
	let pa = ((e3 & !0xFFF) as usize) + ((va & 0xFFF) as usize);
	(pa <= limit).then_some(pa)
}

fn win16_lin_to_pa<R: Win16PhysRam + ?Sized>(ram: &R, cr0: u32, cr3: u32, cr4: u32, lin: u32) -> Option<usize> {
	if (cr0 & 0x8000_0000) == 0 {
		let p = lin as usize;
		(p < ram.total_phys_len()).then_some(p)
	} else {
		walk_guest_page_tables_32(ram, cr3, cr4, lin)
	}
}

/// Reverse-maps a physical `ptCursor` address (e.g. Win98 `0x004a_e596`) to its paged linear
/// address (`0x8035_7596`) so `WIN16_CURSOR_OFFSETS` (+3912 -> `0x8035_84de` -> pa `0x0043_94de`)
/// cross non-contiguous 4 KiB pages accurately. Prioritizes Win9x's shared arena `0x8000_0000..0xC000_0000`
/// before VMM's contiguous physical alias (`>= 0xC000_0000`).
fn find_win16_pt_cursor_lin<R: Win16PhysRam + ?Sized>(
	ram: &R,
	cr0: u32,
	cr3: u32,
	cr4: u32,
	pt_cursor_pa: usize,
) -> Option<u32> {
	if (cr0 & 0x8000_0000) == 0 {
		return u32::try_from(pt_cursor_pa).ok();
	}
	if (cr4 & 0x20) != 0 {
		return None;
	}
	let target_page = (pt_cursor_pa & !0xFFF) as u32;
	let page_off = (pt_cursor_pa & 0xFFF) as u32;
	let pd_base = (cr3 & !0xFFF) as usize;
	let mut pte_page = [0u8; 4096];
	for range in [512..768usize, 0..512usize, 768..1024usize] {
		for pdi in range {
			let Some(pde) = ram.read_phys_u32(pd_base + pdi * 4) else { continue };
			if (pde & 1) == 0 {
				continue;
			}
			if (pde & 0x80) != 0 && (cr4 & 0x10) != 0 {
				let base = pde & !0x3F_FFFF;
				if target_page >= base && target_page < base.wrapping_add(0x40_0000) {
					return Some(((pdi as u32) << 22) | (target_page - base) | page_off);
				}
				continue;
			}
			let pt_base = (pde & !0xFFF) as usize;
			if !ram.read_phys_bytes(pt_base, &mut pte_page) {
				continue;
			}
			for pti in 0..1024usize {
				let pte = u32::from_le_bytes(pte_page[pti * 4..pti * 4 + 4].try_into().unwrap());
				if (pte & 1) != 0 && (pte & !0xFFF) == target_page {
					return Some(((pdi as u32) << 22) | ((pti as u32) << 12) | page_off);
				}
			}
		}
	}
	None
}

/// Resolves a protected-mode Win16/Win9x `hCursor` LDT selector to its `CURSORSHAPE` physical address.
pub fn win16_protected_shape_at(
	ram: &[u8],
	ldtr_base: u32,
	cr0: u32,
	cr3: u32,
	cr4: u32,
	handle: u16,
) -> Option<usize> {
	win16_protected_shape_at_phys(ram, ram, ldtr_base, cr0, cr3, cr4, handle)
}

fn win16_protected_shape_at_phys<R: Win16PhysRam + ?Sized>(
	low_ram: &[u8],
	phys_ram: &R,
	ldtr_base: u32,
	cr0: u32,
	cr3: u32,
	cr4: u32,
	handle: u16,
) -> Option<usize> {
	if (cr0 & 1) == 0 || (handle & 4) == 0 || handle == 0xFFFF {
		return None;
	}
	let desc_lin = ldtr_base.wrapping_add(((handle | 1) & !7) as u32);
	let desc = win16_lin_to_pa(phys_ram, cr0, cr3, cr4, desc_lin)?;
	let mut d = [0u8; 8];
	if !phys_ram.read_phys_bytes(desc, &mut d) || (d[5] & 0x80) == 0 {
		return None;
	}
	let base = (u16::from_le_bytes([d[2], d[3]]) as u32) | ((d[4] as u32) << 16) | ((d[7] as u32) << 24);
	let p = win16_lin_to_pa(phys_ram, cr0, cr3, cr4, base)?;
	if p + 12 > low_ram.len() {
		return None;
	}
	let hx = win16_rd16(low_ram, p);
	let hy = win16_rd16(low_ram, p + 2);
	let cx = win16_rd16(low_ram, p + 4);
	let cy = win16_rd16(low_ram, p + 6);
	let wb = win16_rd16(low_ram, p + 8);
	if cx < 8 || cx > 64 || cy < 8 || cy > 64 || hx >= cx || hy >= cy {
		return None;
	}
	if wb < cx / 8 || wb > cx / 8 + 2 || low_ram[p + 10] != 1 || low_ram[p + 11] != 1 {
		return None;
	}
	let total_len = 12 + (wb as usize) * (cy as usize) * 2;
	if p + total_len > low_ram.len() {
		return None;
	}
	let mut limit = (u16::from_le_bytes([d[0], d[1]]) as usize) | (((d[6] & 0x0F) as usize) << 16);
	if (d[6] & 0x80) != 0 {
		limit = limit * 4096 + 0xFFF;
	}
	if (d[5] & 0x10) == 0 || limit + 1 < total_len {
		return None;
	}
	if (cr0 & 0x8000_0000) != 0 && ((base as usize & 0xFFF) + total_len) > 0x1000 {
		let next_lin = (base & !0xFFF).wrapping_add(0x1000);
		let next_p = win16_lin_to_pa(phys_ram, cr0, cr3, cr4, next_lin)?;
		if next_p != ((p & !0xFFF) + 0x1000) {
			return None;
		}
	}
	Some(p)
}

/// Real-mode Win16 `hCursor` offsets relative to `ptCursor` (Win 3.0, Win 1.01, Win 2.03).
pub const WIN16_REAL_MODE_CURSOR_OFFSETS: &[isize] = &[13687, 49611, 36945];

/// Decoded Win16 monochrome `CURSORSHAPE` bitmap for host cursor rendering.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win16CursorImage {
	pub handle: u16,
	pub width: u16,
	pub height: u16,
	pub hot_x: u16,
	pub hot_y: u16,
	/// Straight RGBA, alpha 0 where transparent; inverted pixels are black.
	pub rgba: Vec<u8>,
	/// 1 where the cursor inverts the screen.
	pub inverts: Vec<u8>,
}

/// Result of reading the active Win16 `CURSORSHAPE` from guest RAM.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win16CursorReadResult {
	pub handle: u16,
	pub shape_pa: usize,
	pub image: Win16CursorImage,
}

#[derive(Clone, Debug)]
struct SavedWin16Shape {
	header: [u8; 12],
	original: Vec<u8>,
	image: Win16CursorImage,
}

#[derive(Clone, Debug)]
struct RealModeDisplayCursor {
	pa: usize,
	mask_len: usize,
	original: Vec<u8>,
}

#[inline]
fn win16_rd16(ram: &[u8], pa: usize) -> u16 {
	u16::from_le_bytes([ram[pa], ram[pa + 1]])
}

/// Validates a Win16 `CURSORSHAPE` header and mask bounds at physical address `p`.
pub fn win16_valid_shape_at(ram: &[u8], p: usize) -> bool {
	if p + 12 > ram.len() {
		return false;
	}
	let hx = win16_rd16(ram, p);
	let hy = win16_rd16(ram, p + 2);
	let cx = win16_rd16(ram, p + 4);
	let cy = win16_rd16(ram, p + 6);
	let wb = win16_rd16(ram, p + 8);
	if cx < 8 || cx > 64 || cy < 8 || cy > 64 || hx >= cx || hy >= cy {
		return false;
	}
	// Windows 3.0+ stores Planes=1, BitsPixel=1 at +10..+11; Windows 1.x/2.x stores csColor=0x0000.
	let planes_ok = (ram[p + 10] == 1 && ram[p + 11] == 1) || (ram[p + 10] == 0 && ram[p + 11] == 0);
	let min_wb = cx / 8;
	if wb < min_wb || wb > min_wb + 2 || !planes_ok {
		return false;
	}
	p + 12 + (wb as usize) * (cy as usize) * 2 <= ram.len()
}

/// Decodes a Win16 monochrome `CURSORSHAPE` at physical address `p` into straight RGBA + invert mask.
pub fn decode_win16_cursor_shape(ram: &[u8], p: usize, handle: u16) -> Win16CursorImage {
	let hot_x = win16_rd16(ram, p);
	let hot_y = win16_rd16(ram, p + 2);
	let width = win16_rd16(ram, p + 4);
	let height = win16_rd16(ram, p + 6);
	let wb = win16_rd16(ram, p + 8) as usize;
	let and_at = p + 12;
	let xor_at = and_at + wb * (height as usize);
	let w = width as usize;
	let h = height as usize;
	let mut rgba = vec![0u8; w * h * 4];
	let mut inverts = vec![0u8; w * h];
	for y in 0..h {
		for x in 0..w {
			let bit = 7 - (x & 7);
			let and = (ram[and_at + y * wb + (x >> 3)] >> bit) & 1;
			let xor = (ram[xor_at + y * wb + (x >> 3)] >> bit) & 1;
			if and != 0 && xor == 0 {
				continue;
			}
			if and != 0 && xor != 0 {
				inverts[y * w + x] = 1;
			}
			let d = (y * w + x) * 4;
			let c = if and == 0 && xor != 0 { 255u8 } else { 0u8 };
			rgba[d] = c;
			rgba[d + 1] = c;
			rgba[d + 2] = c;
			rgba[d + 3] = 255;
		}
	}
	Win16CursorImage {
		handle,
		width,
		height,
		hot_x,
		hot_y,
		rgba,
		inverts,
	}
}

/// Returns true when the Win16 `CURSORSHAPE` at `shape_pa` has all-0xFF AND mask and all-0x00 XOR mask.
pub fn is_win16_cursor_shape_blanked(ram: &[u8], shape_pa: usize) -> bool {
	if !win16_valid_shape_at(ram, shape_pa) {
		return false;
	}
	let cy = win16_rd16(ram, shape_pa + 6) as usize;
	let wb = win16_rd16(ram, shape_pa + 8) as usize;
	let mask_len = wb * cy;
	let and_at = shape_pa + 12;
	let xor_at = and_at + mask_len;
	ram[and_at..xor_at].iter().all(|&b| b == 0xFF) && ram[xor_at..xor_at + mask_len].iter().all(|&b| b == 0x00)
}

/// Blanks a Win16 `CURSORSHAPE` in guest RAM (AND=0xFF, XOR=0x00) and returns the original AND+XOR bytes.
pub fn blank_win16_cursor_shape(ram: &mut [u8], shape_pa: usize) -> Option<Vec<u8>> {
	if !win16_valid_shape_at(ram, shape_pa) {
		return None;
	}
	let cy = win16_rd16(ram, shape_pa + 6) as usize;
	let wb = win16_rd16(ram, shape_pa + 8) as usize;
	let mask_len = wb * cy;
	let and_at = shape_pa + 12;
	let xor_at = and_at + mask_len;
	let original = ram[and_at..xor_at + mask_len].to_vec();
	ram[and_at..xor_at].fill(0xFF);
	ram[xor_at..xor_at + mask_len].fill(0x00);
	Some(original)
}

fn win16_header_matches(ram: &[u8], shape_pa: usize, header: &[u8; 12]) -> bool {
	shape_pa + 12 <= ram.len() && &ram[shape_pa..shape_pa + 12] == header
}

/// Builds DISPLAY.DRV's `(wb + 1)`-byte/row shifted AND+XOR mask for a real-mode Win 1.x/2.x cursor.
pub fn build_display_drv_shifted_mask(original: &[u8], cy: usize, wb: usize, shift: usize) -> Vec<u8> {
	let stride = wb + 1;
	let mask_len = cy * stride;
	let mut out = vec![0u8; mask_len * 2];
	let src_mask_len = cy * wb;
	let s = shift & 7;
	let inv_s = 8 - s;
	let lead_and = if s == 0 { 0u8 } else { ((0xFFu16 << inv_s) & 0xFF) as u8 };
	let tail_and = if s == 0 { 0xFFu8 } else { ((1u16 << inv_s) - 1) as u8 };
	for y in 0..cy {
		let src_and = y * wb;
		let dst_and = y * stride;
		let src_xor = src_mask_len + src_and;
		let dst_xor = mask_len + dst_and;
		let mut prev_and = 0xFFu8;
		let mut prev_xor = 0x00u8;
		for i in 0..wb {
			let a = original[src_and + i];
			let x = original[src_xor + i];
			if s == 0 {
				out[dst_and + i] = a;
				out[dst_xor + i] = x;
			} else {
				let hi_a = if i == 0 { lead_and } else { prev_and.wrapping_shl(inv_s as u32) };
				let hi_x = if i == 0 { 0 } else { prev_xor.wrapping_shl(inv_s as u32) };
				out[dst_and + i] = hi_a | (a >> s);
				out[dst_xor + i] = hi_x | (x >> s);
			}
			prev_and = a;
			prev_xor = x;
		}
		out[dst_and + wb] = if s == 0 { 0xFF } else { prev_and.wrapping_shl(inv_s as u32) | tail_and };
		out[dst_xor + wb] = if s == 0 { 0x00 } else { prev_xor.wrapping_shl(inv_s as u32) };
	}
	out
}

fn find_real_mode_display_cursor(ram: &[u8], original: &[u8], cy: usize, wb: usize, shifts: &[usize]) -> Option<usize> {
	let stride = wb + 1;
	let total_len = cy * stride * 2;
	let max_end = ram.len().min(0xA0000);
	if max_end < total_len || max_end - total_len <= 0x500 {
		return None;
	}
	let end = max_end - total_len;
	for &shift in shifts {
		let expected = build_display_drv_shifted_mask(original, cy, wb, shift);
		let b0 = expected[0];
		let b1 = expected[1];
		let b_stride = expected[stride];
		let b_xor0 = expected[cy * stride];
		for p in 0x500..=end {
			if ram[p] != b0 || ram[p + 1] != b1 || ram[p + stride] != b_stride || ram[p + cy * stride] != b_xor0 {
				continue;
			}
			if ram[p..p + total_len] == expected[..] {
				return Some(p);
			}
		}
	}
	None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DisplayEntryAddr {
	seg: u16,
	off: u16,
	pa: usize,
	seg_base: u32,
	seg_limit: u32,
	ne_seg_len: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DisplayPatchStage {
	/// Original DISPLAY.DRV bytes active (Pointer Lock / guest-owned cursor).
	Restored,
	/// CheckCursor is RETF and MoveCursor tail-jumps to SetCursor(NULL) so the first mouse move
	/// cleanly erases any pre-existing cursor from VRAM and clears DISPLAY.DRV's enabled flag.
	ArmedHide,
	/// CheckCursor is RETF, MoveCursor tail-jumps to SetCursor(NULL), and SetCursor jumps to a
	/// CS-slack trampoline that forces lpCursorShape = NULL before executing the displaced prologue.
	Locked,
}

#[derive(Clone, Debug)]
struct Win16DisplayCursorPatch {
	set_cursor: DisplayEntryAddr,
	move_cursor: DisplayEntryAddr,
	check_cursor: DisplayEntryAddr,
	set_orig: Vec<u8>,
	set_jmp: Vec<u8>,
	trampoline_pa: usize,
	trampoline_bytes: Vec<u8>,
	/// Optional 1-byte inline JZ->JMP patch inside SetCursor (`lds si,[bp+6]; mov ax,ds; or ax,si; jz`)
	/// when DISPLAY.DRV's CS has zero trailing slack (e.g. real-mode Windows 2.03 VGA.DRV).
	set_jz_pa: Option<usize>,
	move_orig: Vec<u8>,
	move_stub: Vec<u8>,
	move_prebaked: bool,
	check_orig: u8,
	check_prebaked: bool,
	arm_pt: (u16, u16),
	stage: DisplayPatchStage,
}

impl Win16DisplayCursorPatch {
	fn is_patch_intact(&self, ram: &[u8]) -> bool {
		if self.check_cursor.pa >= ram.len() || ram[self.check_cursor.pa] != 0xCB {
			return false;
		}
		if self.move_cursor.pa + self.move_stub.len() > ram.len()
			|| &ram[self.move_cursor.pa..self.move_cursor.pa + self.move_stub.len()] != self.move_stub.as_slice()
		{
			return false;
		}
		if !self.set_jmp.is_empty() {
			if self.set_cursor.pa + self.set_jmp.len() > ram.len()
				|| &ram[self.set_cursor.pa..self.set_cursor.pa + self.set_jmp.len()] != self.set_jmp.as_slice()
			{
				return false;
			}
			if self.trampoline_pa == 0
				|| self.trampoline_pa + self.trampoline_bytes.len() > ram.len()
				|| &ram[self.trampoline_pa..self.trampoline_pa + self.trampoline_bytes.len()] != self.trampoline_bytes.as_slice()
			{
				return false;
			}
		} else if let Some(jz_pa) = self.set_jz_pa {
			// Detect drift if SetCursor's inline JZ->JMP suppression byte is reverted on 0-slack drivers (e.g. win101).
			if jz_pa >= ram.len() || ram[jz_pa] != 0xEB {
				return false;
			}
		}
		true
	}
}

fn win16_sel_desc<R: Win16PhysRam + ?Sized>(ram: &R, ldtr_base: u32, cr0: u32, cr3: u32, cr4: u32, sel: u16) -> Option<(u32, u32)> {
	if (cr0 & 1) == 0 {
		return Some(((sel as u32) * 16, 0xFFFF));
	}
	if (sel & 4) == 0 || sel == 0 || sel == 0xFFFF {
		return None;
	}
	let desc_lin = ldtr_base.wrapping_add(((sel | 1) & !7) as u32);
	let desc = win16_lin_to_pa(ram, cr0, cr3, cr4, desc_lin)?;
	let mut d = [0u8; 8];
	if !ram.read_phys_bytes(desc, &mut d) || (d[5] & 0x80) == 0 {
		return None;
	}
	let base = (u16::from_le_bytes([d[2], d[3]]) as u32)
		| ((d[4] as u32) << 16)
		| ((d[7] as u32) << 24);
	let lim_lo = u16::from_le_bytes([d[0], d[1]]) as u32;
	let lim_hi = (d[6] & 0x0F) as u32;
	let raw_lim = lim_lo | (lim_hi << 16);
	let limit = if (d[6] & 0x80) != 0 {
		(raw_lim << 12) | 0xFFF
	} else {
		raw_lim
	};
	Some((base, limit))
}

/// Computes the byte length of one 16-bit ModRM operand (excluding opcode and immediates).
fn win16_modrm_len(bytes: &[u8], off: usize) -> Option<usize> {
	let modrm = *bytes.get(off)?;
	let m = modrm >> 6;
	let rm = modrm & 7;
	let len = match m {
		0 if rm == 6 => 3,
		0 | 3 => 1,
		1 => 2,
		2 => 3,
		_ => return None,
	};
	(off + len <= bytes.len()).then_some(len)
}

/// Decodes complete, position-independent 16-bit prologue instructions starting at `bytes[0]`
/// until at least 3 bytes are covered (enough for `JMP rel16`). Returns `None` on any relative
/// branch, IP-relative instruction, prefix, or unrecognized opcode so we never split an
/// instruction or relocate a relative offset.
fn decode_win16_prologue_len(bytes: &[u8]) -> Option<usize> {
	const MIN_LEN: usize = 3;
	const MAX_LEN: usize = 8;
	let mut pos = 0usize;
	while pos < MIN_LEN {
		let op = *bytes.get(pos)?;
		let step = match op {
			// mov reg16, imm16 (e.g. Win16/9x `mov ax, ds_sel`)
			0xB8..=0xBF => 3,
			// mov reg8, imm8
			0xB0..=0xB7 => 2,
			// inc/dec/push/pop reg16, push es/cs/ss/ds, nop, pushf, cli, sti, cld
			0x40..=0x5F | 0x06 | 0x0E | 0x16 | 0x1E | 0x90 | 0x9C | 0xFA | 0xFB | 0xFC => 1,
			// mov r/m16, r16 | mov r16, r/m16 | mov sreg, r/m16 | mov r/m16, sreg | xor r/m16, r16 | xor r16, r/m16
			0x89 | 0x8B | 0x8E | 0x8C | 0x31 | 0x33 => 1 + win16_modrm_len(bytes, pos + 1)?,
			// grp1 r/m16, imm8 (e.g. `sub sp, 2`)
			0x83 => 2 + win16_modrm_len(bytes, pos + 1)?,
			// Reject all relative jumps/calls, prefixes, 0F escapes, and unrecognized opcodes.
			_ => return None,
		};
		pos = pos.checked_add(step)?;
		if pos > bytes.len() || pos > MAX_LEN {
			return None;
		}
	}
	Some(pos)
}

/// Checks that `[lin_start, lin_start + len)` translates to contiguous physical RAM bytes.
fn win16_lin_range_contig_pa<R: Win16PhysRam + ?Sized>(
	low_ram_len: usize,
	phys_ram: &R,
	cr0: u32,
	cr3: u32,
	cr4: u32,
	lin_start: u32,
	len: usize,
) -> Option<usize> {
	if len == 0 {
		return None;
	}
	let pa0 = win16_lin_to_pa(phys_ram, cr0, cr3, cr4, lin_start)?;
	if pa0.checked_add(len)? > low_ram_len {
		return None;
	}
	for i in 1..len {
		let pa = win16_lin_to_pa(phys_ram, cr0, cr3, cr4, lin_start.wrapping_add(i as u32))?;
		if pa != pa0 + i {
			return None;
		}
	}
	Some(pa0)
}

struct SetCursorTrampolinePlan {
	set_orig: Vec<u8>,
	set_jmp: Vec<u8>,
	trampoline_pa: usize,
	trampoline_bytes: Vec<u8>,
}

/// Builds a `JMP rel16` (`0xE9`) patch at `SetCursor` targeting a trampoline placed strictly
/// in `DISPLAY.DRV`'s own CS trailing slack (`ne_seg_len..=seg_limit`).
///
/// The trampoline rewrites the caller's far `lpCursorShape` argument (`[bp+6]:[bp+8]`) to
/// `0000:0000` (NULL), runs the exact displaced prologue instructions, and jumps back to
/// `SetCursor + displaced_len`. That prevents direct `SetCursor` calls during app launches from
/// drawing a phantom cursor while preserving `DISPLAY.DRV`'s lock flags and teardown path.
fn plan_win16_set_cursor_trampoline<R: Win16PhysRam + ?Sized>(
	ram: &[u8],
	phys_ram: &R,
	cr0: u32,
	cr3: u32,
	cr4: u32,
	set_cursor: DisplayEntryAddr,
	move_cursor: DisplayEntryAddr,
	check_cursor: DisplayEntryAddr,
) -> Option<SetCursorTrampolinePlan> {
	// push bp; mov bp, sp; push ax; xor ax, ax; mov [bp+6], ax; mov [bp+8], ax; pop ax; pop bp
	// Keep push ax / pop ax inside the bp frame so [bp+6] and [bp+8] still point to lpCursorShape.
	const TRAMP_NULL_ARGS: [u8; 14] = [
		0x55,
		0x89, 0xE5,
		0x50,
		0x31, 0xC0,
		0x89, 0x46, 0x06,
		0x89, 0x46, 0x08,
		0x58,
		0x5D,
	];

	// Must have a bounded 16-bit CS with trailing slack strictly past the NE segment body.
	if set_cursor.ne_seg_len == 0 || set_cursor.ne_seg_len >= 0x10000 || set_cursor.seg_limit >= 0x10000 {
		return None;
	}
	let seg_end = (set_cursor.seg_limit as usize) + 1;
	let tramp_off = set_cursor.ne_seg_len as usize;
	if tramp_off >= seg_end {
		return None;
	}

	let slack_len = seg_end - tramp_off;
	let tramp_lin = set_cursor.seg_base.wrapping_add(tramp_off as u32);
	let trampoline_pa = win16_lin_range_contig_pa(ram.len(), phys_ram, cr0, cr3, cr4, tramp_lin, slack_len)?;

	// Adopt an already-installed TRAMP_NULL_ARGS trampoline baked into a snapshot (e.g. win98.vds.br:
	// SetCursor 031F:0076 -> E9 CD 0F -> 031F:1046 [TRAMP_NULL_ARGS + B8 2F 03 + E9 1F F0]).
	if slack_len >= TRAMP_NULL_ARGS.len() + 6
		&& ram[trampoline_pa..trampoline_pa + TRAMP_NULL_ARGS.len()] == TRAMP_NULL_ARGS
	{
		let set_lin = set_cursor.seg_base.wrapping_add(set_cursor.off as u32);
		if let Some(probe_pa) = win16_lin_range_contig_pa(ram.len(), phys_ram, cr0, cr3, cr4, set_lin, 6) {
			let prefix_len = if ram[probe_pa] == 0xB8 && ram[probe_pa + 3] == 0xE9 { 3usize } else { 0usize };
			let rel_fwd_want = (tramp_off as i32) - (set_cursor.off as i32 + prefix_len as i32 + 3);
			if ram[probe_pa + prefix_len] == 0xE9
				&& i16::from_le_bytes([ram[probe_pa + prefix_len + 1], ram[probe_pa + prefix_len + 2]]) as i32 == rel_fwd_want
			{
				for disp_len in 3..=11usize {
					let tlen = TRAMP_NULL_ARGS.len() + disp_len + 3;
					if tlen > slack_len { break; }
					let jmp_at = trampoline_pa + TRAMP_NULL_ARGS.len() + disp_len;
					let want_back = (set_cursor.off as i32 + prefix_len as i32 + disp_len as i32) - (tramp_off as i32 + tlen as i32);
					if ram[jmp_at] == 0xE9
						&& i16::from_le_bytes([ram[jmp_at + 1], ram[jmp_at + 2]]) as i32 == want_back
						&& ram[trampoline_pa + tlen..trampoline_pa + slack_len].iter().all(|&b| b == 0x00 || b == 0x90)
					{
						let mut set_orig = Vec::with_capacity(prefix_len + disp_len);
						set_orig.extend_from_slice(&ram[probe_pa..probe_pa + prefix_len]);
						set_orig.extend_from_slice(&ram[trampoline_pa + TRAMP_NULL_ARGS.len()..jmp_at]);
						let set_jmp = ram[probe_pa..probe_pa + prefix_len + disp_len].to_vec();
						let trampoline_bytes = ram[trampoline_pa..trampoline_pa + tlen].to_vec();
						return Some(SetCursorTrampolinePlan { set_orig, set_jmp, trampoline_pa, trampoline_bytes });
					}
				}
			}
		}
	}

	// Decode complete displaced prologue instructions at SetCursor.
	// Win 3.1 SVGA256.DRV reads the DGROUP selector immediate straight out of SetCursor's
	// leading `mov ax, 0x0497` (`0457:2CDD: mov ds, cs:[0x1989]`), so preserve a leading
	// `B8 <imm16>` instruction intact and patch the JMP immediately after it.
	let probe_len = 11usize.min(seg_end.saturating_sub(set_cursor.off as usize));
	let set_lin = set_cursor.seg_base.wrapping_add(set_cursor.off as u32);
	let probe_pa = win16_lin_range_contig_pa(ram.len(), phys_ram, cr0, cr3, cr4, set_lin, probe_len)?;
	let (prefix_len, displaced_len) = if probe_len >= 6 && ram[probe_pa] == 0xB8 {
		if let Some(tail_len) = decode_win16_prologue_len(&ram[probe_pa + 3..probe_pa + probe_len]) {
			(3usize, tail_len)
		} else {
			(0usize, decode_win16_prologue_len(&ram[probe_pa..probe_pa + probe_len])?)
		}
	} else {
		(0usize, decode_win16_prologue_len(&ram[probe_pa..probe_pa + probe_len])?)
	};
	let total_len = prefix_len + displaced_len;
	let set_orig = ram[probe_pa..probe_pa + total_len].to_vec();
	let displaced = &set_orig[prefix_len..];

	let tramp_len = TRAMP_NULL_ARGS.len() + displaced.len() + 3;
	let tramp_end = tramp_off.checked_add(tramp_len)?;
	if tramp_end > seg_end {
		return None;
	}

	// Refuse if any known export in the same CS overlaps the slack slot.
	for entry in [set_cursor, move_cursor, check_cursor] {
		if entry.seg == set_cursor.seg {
			let eo = entry.off as usize;
			if eo >= tramp_off && eo < tramp_end {
				return None;
			}
		}
	}

	// Verify both rel16 displacements fit in signed 16-bit range.
	let rel_fwd = (tramp_off as i32) - (set_cursor.off as i32 + prefix_len as i32 + 3);
	let resume_off = set_cursor.off as i32 + total_len as i32;
	let rel_back = resume_off - (tramp_end as i32);
	let rel_fwd_i16 = i16::try_from(rel_fwd).ok()?;
	let rel_back_i16 = i16::try_from(rel_back).ok()?;

	// Verify the entire trailing slack region is contiguous and strictly 0x00 or 0x90.
	if !ram[trampoline_pa..trampoline_pa + slack_len]
		.iter()
		.all(|&b| b == 0x00 || b == 0x90)
	{
		return None;
	}

	let mut trampoline_bytes = Vec::with_capacity(tramp_len);
	trampoline_bytes.extend_from_slice(&TRAMP_NULL_ARGS);
	trampoline_bytes.extend_from_slice(displaced);
	trampoline_bytes.push(0xE9);
	trampoline_bytes.extend_from_slice(&rel_back_i16.to_le_bytes());

	let mut set_jmp = vec![0x90u8; total_len];
	set_jmp[..prefix_len].copy_from_slice(&set_orig[..prefix_len]);
	set_jmp[prefix_len] = 0xE9;
	set_jmp[prefix_len + 1..prefix_len + 3].copy_from_slice(&rel_fwd_i16.to_le_bytes());

	Some(SetCursorTrampolinePlan {
		set_orig,
		set_jmp,
		trampoline_pa,
		trampoline_bytes,
	})
}

/// Scans inside `SetCursor` (first 96 bytes) for the canonical Win16 real-mode NULL-pointer check:
/// `C5 76 06 8C D8 0B C6 74 <rel8>` (`lds si, [bp+6]; mov ax, ds; or ax, si; jz skip_load`).
/// Patching the single `0x74` (`JZ`) byte to `0xEB` (`JMP SHORT`) forces `SetCursor` to erase
/// any on-screen cursor and keep `CURSOR_ENABLED = 0x80` without needing CS trailing slack.
fn find_win16_set_cursor_null_jz<R: Win16PhysRam + ?Sized>(
	ram: &[u8],
	phys_ram: &R,
	cr0: u32,
	cr3: u32,
	cr4: u32,
	set_cursor: DisplayEntryAddr,
) -> Option<usize> {
	const PAT: [u8; 8] = [0xC5, 0x76, 0x06, 0x8C, 0xD8, 0x0B, 0xC6, 0x74];
	let max_scan = 96usize.min((set_cursor.seg_limit as usize + 1).saturating_sub(set_cursor.off as usize));
	if max_scan < PAT.len() + 1 {
		return None;
	}
	let set_lin = set_cursor.seg_base.wrapping_add(set_cursor.off as u32);
	let base_pa = win16_lin_range_contig_pa(ram.len(), phys_ram, cr0, cr3, cr4, set_lin, max_scan)?;
	let body = &ram[base_pa..base_pa + max_scan];
	for i in 0..=(max_scan - PAT.len() - 1) {
		if body[i..i + PAT.len()] == PAT && body[i + PAT.len()] > 0 && body[i + PAT.len()] < 0x60 {
			return Some(base_pa + i + PAT.len() - 1);
		}
	}
	None
}

fn build_win16_move_stub(set_cursor: DisplayEntryAddr, move_cursor: DisplayEntryAddr) -> Vec<u8> {
	let mut stub = [0u8; 17];
	// PUSH BP; MOV BP, SP; XOR AX, AX; MOV [BP+6], AX; MOV [BP+8], AX; POP BP
	stub[0] = 0x55;
	stub[1] = 0x89;
	stub[2] = 0xE5;
	stub[3] = 0x31;
	stub[4] = 0xC0;
	stub[5] = 0x89;
	stub[6] = 0x46;
	stub[7] = 0x06;
	stub[8] = 0x89;
	stub[9] = 0x46;
	stub[10] = 0x08;
	stub[11] = 0x5D;
	let len = if set_cursor.seg == move_cursor.seg {
		let rel = set_cursor.off.wrapping_sub(move_cursor.off.wrapping_add(15));
		stub[12] = 0xE9;
		stub[13..15].copy_from_slice(&rel.to_le_bytes());
		15
	} else {
		stub[12] = 0xEA;
		stub[13..15].copy_from_slice(&set_cursor.off.to_le_bytes());
		stub[15..17].copy_from_slice(&set_cursor.seg.to_le_bytes());
		17
	};
	stub[..len].to_vec()
}

/// Locates the live in-memory `DISPLAY.DRV` NE module's exported cursor DDI entry points:
/// ordinal 102 (`SetCursor`), ordinal 103 (`MoveCursor`), and ordinal 104 (`CheckCursor`).
/// Works across real-mode Win 1.01/2.03/3.0 and protected-mode Win 3.1/95/98/ME.
fn find_win16_display_cursor_entries<R: Win16PhysRam + ?Sized>(
	ram: &[u8],
	phys_ram: &R,
	ldtr_base: u32,
	cr0: u32,
	cr3: u32,
	cr4: u32,
) -> Option<(DisplayEntryAddr, DisplayEntryAddr, DisplayEntryAddr)> {
	const PAT: &[u8; 8] = b"\x07DISPLAY";
	let prot = (cr0 & 1) != 0;
	// System NE modules for Win16/Win9x always reside in the lower 64 MiB of guest RAM.
	let scan_end = ram.len().min(0x0400_0000).saturating_sub(PAT.len() + 64);
	if scan_end <= 0x1000 {
		return None;
	}

	let mut p = 0x1000usize;
	while p < scan_end {
		if (p & 0xFFF) == 0 && p + 4096 <= ram.len() && is_all_zero(&ram[p..p + 4096]) {
			p += 4096;
			continue;
		}
		let page_end = ((p & !0xFFF) + 4096).min(scan_end);
		while p < page_end {
			if ram[p] != 0x07 || ram[p + 1] != b'D' || &ram[p..p + PAT.len()] != PAT {
				p += 1;
				continue;
			}
		let max_back = p.min(0x2000);
		for back in 0x40..=max_back {
			let ne = p - back;
			if ram[ne] != b'N' || ram[ne + 1] != b'E' || win16_rd16(ram, ne + 0x26) as usize != back {
				continue;
			}
			let ent_off = win16_rd16(ram, ne + 0x04) as usize;
			let seg_cnt = win16_rd16(ram, ne + 0x1C) as usize;
			let seg_off = win16_rd16(ram, ne + 0x22) as usize;
			if seg_cnt == 0 || seg_cnt > 64 || ne + ent_off + 6 > ram.len() || ne + seg_off + seg_cnt * 10 > ram.len() {
				continue;
			}

			let mut ord102 = None;
			let mut ord103 = None;
			let mut ord104 = None;

			if prot && win16_rd16(ram, ne + ent_off) == 0 {
				// Win 3.1 / 95 / 98 / ME live KERNEL ETBUNDLE linked list.
				let mut b_off = ent_off;
				let mut hops = 0usize;
				while b_off != 0 && ne + b_off + 6 <= ram.len() && hops < 64 {
					let first = win16_rd16(ram, ne + b_off) as usize;
					let last = win16_rd16(ram, ne + b_off + 2) as usize;
					let next = win16_rd16(ram, ne + b_off + 4) as usize;
					if last > first && last <= 512 {
						for ord in (first + 1)..=last {
							let e = ne + b_off + 6 + (ord - first - 1) * 5;
							if e + 5 > ram.len() {
								break;
							}
							if matches!(ord, 102 | 103 | 104) {
								let seg_no = ram[e + 2] as usize;
								let off = win16_rd16(ram, e + 3);
								if seg_no >= 1 && seg_no <= seg_cnt {
									let seg_ent = ne + seg_off + (seg_no - 1) * 10;
									let raw_len = win16_rd16(ram, seg_ent + 2) as u32;
									let ne_seg_len = if raw_len == 0 { 0x10000 } else { raw_len };
									let sel = win16_rd16(ram, seg_ent + 8);
									if let Some((base, limit)) = win16_sel_desc(phys_ram, ldtr_base, cr0, cr3, cr4, sel) {
										if (off as u32) <= limit {
											if let Some(cpa) = win16_lin_to_pa(phys_ram, cr0, cr3, cr4, base.wrapping_add(off as u32)) {
												if cpa + 17 <= ram.len() {
													let ea = DisplayEntryAddr {
														seg: sel,
														off,
														pa: cpa,
														seg_base: base,
														seg_limit: limit,
														ne_seg_len,
													};
													match ord {
														102 => ord102 = Some(ea),
														103 => ord103 = Some(ea),
														104 => ord104 = Some(ea),
														_ => {}
													}
												}
											}
										}
									}
								}
							}
						}
					}
					b_off = next;
					hops += 1;
				}
			} else if !prot {
				// Real-mode Win 1.01 / 2.03 / 3.0 in-memory NE entry table.
				let mut cur = ne + ent_off;
				let mut ord = 1usize;
				while cur + 2 <= ram.len() && ord <= 120 {
					let count = ram[cur] as usize;
					let seg_ind = ram[cur + 1];
					cur += 2;
					if count == 0 {
						break;
					}
					if seg_ind == 0 {
						ord += count;
						continue;
					}
					for _ in 0..count {
						let ea_opt = if seg_ind == 0xFF {
							if cur + 6 > ram.len() {
								break;
							}
							if cur + 11 <= ram.len() && ram[cur + 1] == 0x2E && ram[cur + 2] == 0xD0 {
								// Win 2.03 / 3.0 11-byte moveable thunk (flags + SAR CS:[lru],1 + JMP FAR/INT 3F).
								let res = if ram[cur + 6] == 0xEA {
									let off = win16_rd16(ram, cur + 7);
									let seg = win16_rd16(ram, cur + 9);
									let base = (seg as u32) * 16;
									Some(DisplayEntryAddr {
										seg,
										off,
										pa: base as usize + (off as usize),
										seg_base: base,
										seg_limit: 0xFFFF,
										ne_seg_len: 0x10000,
									})
								} else {
									None
								};
								cur += 11;
								res
							} else {
								let seg_no = ram[cur + 3] as usize;
								let off = win16_rd16(ram, cur + 4);
								cur += 6;
								if seg_no >= 1 && seg_no <= seg_cnt {
									let seg_ent = ne + seg_off + (seg_no - 1) * 10;
									let raw_len = win16_rd16(ram, seg_ent + 2) as u32;
									let ne_seg_len = if raw_len == 0 { 0x10000 } else { raw_len };
									let seg = win16_rd16(ram, seg_ent + 8);
									let base = (seg as u32) * 16;
									Some(DisplayEntryAddr {
										seg,
										off,
										pa: base as usize + (off as usize),
										seg_base: base,
										seg_limit: ne_seg_len.saturating_sub(1),
										ne_seg_len,
									})
								} else {
									None
								}
							}
						} else if seg_ind == 0xFE {
							cur += 3;
							None
						} else {
							if cur + 3 > ram.len() {
								break;
							}
							let off = win16_rd16(ram, cur + 1);
							cur += 3;
							let seg_no = seg_ind as usize;
							if seg_no >= 1 && seg_no <= seg_cnt {
								let seg_ent = ne + seg_off + (seg_no - 1) * 10;
								let raw_len = win16_rd16(ram, seg_ent + 2) as u32;
								let ne_seg_len = if raw_len == 0 { 0x10000 } else { raw_len };
								let seg = win16_rd16(ram, seg_ent + 8);
								let base = (seg as u32) * 16;
								let arena_bytes = if base >= 16 && (base as usize) <= ram.len() {
									let ah = base as usize - 16;
									if matches!(ram[ah], b'M' | b'Z') {
										let sz = (win16_rd16(ram, ah + 3) as u32) * 16;
										if sz > ne_seg_len && sz <= 0x10000 { sz } else { ne_seg_len }
									} else {
										ne_seg_len
									}
								} else {
									ne_seg_len
								};
								Some(DisplayEntryAddr {
									seg,
									off,
									pa: base as usize + (off as usize),
									seg_base: base,
									seg_limit: arena_bytes.saturating_sub(1),
									ne_seg_len,
								})
							} else {
								None
							}
						};
						if let Some(ea) = ea_opt {
							if ea.pa + 17 <= ram.len() {
								match ord {
									102 => ord102 = Some(ea),
									103 => ord103 = Some(ea),
									104 => ord104 = Some(ea),
									_ => {}
								}
							}
						}
						ord += 1;
					}
				}
			}

			if let (Some(a), Some(b), Some(c)) = (ord102, ord103, ord104) {
				return Some((a, b, c));
			}
		}
		p += 1;
	}
	}
	None
}

/// Win16/Win9x (Windows 1.01 / 2.03 / 3.0 / 3.1 / 95 / 98 / ME) guest cursor suppression engine,
/// matching `Win16GuestCursorState` in `src/dos/guestCursorState.ts`.
///
/// Neutralizes `DISPLAY.DRV` cursor drawing (`SetCursor`/`MoveCursor`/`CheckCursor`) cleanly:
/// `CheckCursor` becomes `RETF`, `MoveCursor` tail-jumps to `SetCursor(NULL)` to erase any
/// snapshot-baked cursor on move #1, and when `DISPLAY.DRV`'s CS segment has trailing slack
/// `SetCursor` jumps to a trampoline that forces `lpCursorShape = NULL` before executing the
/// displaced prologue so direct `SetCursor` calls during app launches cannot draw a phantom cursor.
#[inline]
fn win16_ranges_overlap(a_start: usize, a_len: usize, b_start: usize, b_len: usize) -> bool {
	let Some(a_end) = a_start.checked_add(a_len) else {
		return true;
	};
	let Some(b_end) = b_start.checked_add(b_len) else {
		return true;
	};
	a_start < b_end && b_start < a_end
}

const MAX_WIN16_DISPLAY_SCAN_FAILURES: u8 = 8;

#[derive(Default)]
pub struct Win16GuestCursorState {
	offset: Option<isize>,
	handle_table: Option<usize>,
	cursor_block_handle: Option<u16>,
	in_block_offset: Option<usize>,
	saved_shapes: HashMap<usize, SavedWin16Shape>,
	cached_images: HashMap<(u16, usize), Win16CursorImage>,
	real_mode_display_cursor: Option<RealModeDisplayCursor>,
	display_patch: Option<Win16DisplayCursorPatch>,
	display_scan_failures: u8,
	display_scan_ctx: Option<(u32, u32)>,
	dirty_code_writes: Vec<(u64, usize)>,
	last_image: Option<Win16CursorImage>,
	pt_cursor_lin: Option<(u32, usize, u32)>,
}

impl Win16GuestCursorState {
	pub fn reset(&mut self) {
		self.offset = None;
		self.handle_table = None;
		self.cursor_block_handle = None;
		self.in_block_offset = None;
		self.saved_shapes.clear();
		self.cached_images.clear();
		self.real_mode_display_cursor = None;
		self.display_patch = None;
		self.display_scan_failures = 0;
		self.display_scan_ctx = None;
		self.dirty_code_writes.clear();
		self.last_image = None;
		self.pt_cursor_lin = None;
	}

	pub fn active_image(&self) -> Option<&Win16CursorImage> {
		self.last_image.as_ref()
	}

	/// Drains guest physical ranges `(pa, len)` modified by live `DISPLAY.DRV` patches,
	/// trampolines, restores, and zeroing so cached JIT blocks are invalidated.
	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		std::mem::take(&mut self.dirty_code_writes)
	}

	pub fn is_blanked(&self) -> bool {
		self.display_patch.as_ref().is_some_and(|p| p.stage != DisplayPatchStage::Restored)
			|| !self.saved_shapes.is_empty()
			|| self.real_mode_display_cursor.is_some()
	}

	fn restore_display_drv(&mut self, ram: &mut [u8]) -> bool {
		let Some(mut patch) = self.display_patch.take() else {
			return false;
		};
		self.display_scan_failures = 0;
		self.display_scan_ctx = None;
		if patch.stage == DisplayPatchStage::Restored {
			return false;
		}
		// Restore SetCursor entry before zeroing the trampoline so no caller can jump into zeros.
		if !patch.set_jmp.is_empty()
			&& patch.set_cursor.pa.checked_add(patch.set_orig.len()).is_some_and(|e| e <= ram.len())
			&& patch.set_cursor.pa.checked_add(patch.set_jmp.len()).is_some_and(|e| e <= ram.len())
			&& &ram[patch.set_cursor.pa..patch.set_cursor.pa + patch.set_jmp.len()] == patch.set_jmp.as_slice()
		{
			ram[patch.set_cursor.pa..patch.set_cursor.pa + patch.set_orig.len()]
				.copy_from_slice(&patch.set_orig);
			self.dirty_code_writes.push((patch.set_cursor.pa as u64, patch.set_orig.len()));
		}
		if let Some(jz_pa) = patch.set_jz_pa {
			if jz_pa < ram.len() && ram[jz_pa] == 0xEB {
				ram[jz_pa] = 0x74;
				self.dirty_code_writes.push((jz_pa as u64, 1));
			}
		}
		if patch.trampoline_pa != 0
			&& !patch.trampoline_bytes.is_empty()
			&& patch.trampoline_pa.checked_add(patch.trampoline_bytes.len()).is_some_and(|e| e <= ram.len())
			&& &ram[patch.trampoline_pa..patch.trampoline_pa + patch.trampoline_bytes.len()]
				== patch.trampoline_bytes.as_slice()
		{
			ram[patch.trampoline_pa..patch.trampoline_pa + patch.trampoline_bytes.len()].fill(0x00);
			self.dirty_code_writes.push((patch.trampoline_pa as u64, patch.trampoline_bytes.len()));
		}
		let mut restored_any = !patch.move_prebaked && !patch.check_prebaked;
		if !patch.move_prebaked
			&& patch.move_cursor.pa.checked_add(patch.move_orig.len()).is_some_and(|e| e <= ram.len())
			&& patch.move_cursor.pa.checked_add(patch.move_stub.len()).is_some_and(|e| e <= ram.len())
			&& &ram[patch.move_cursor.pa..patch.move_cursor.pa + patch.move_stub.len()]
				== patch.move_stub.as_slice()
		{
			ram[patch.move_cursor.pa..patch.move_cursor.pa + patch.move_orig.len()]
				.copy_from_slice(&patch.move_orig);
			self.dirty_code_writes.push((patch.move_cursor.pa as u64, patch.move_orig.len()));
			restored_any = true;
		}
		if !patch.check_prebaked && patch.check_cursor.pa < ram.len() && ram[patch.check_cursor.pa] == 0xCB {
			ram[patch.check_cursor.pa] = patch.check_orig;
			self.dirty_code_writes.push((patch.check_cursor.pa as u64, 1));
			restored_any = true;
		}
		patch.stage = DisplayPatchStage::Restored;
		restored_any
	}

	/// Synchronizes `DISPLAY.DRV` cursor DDI neutralization with `active` (`host_dom_cursor_active`).
	/// Returns `true` when `DISPLAY.DRV` is neutralized and `CURSORSHAPE` RAM blanking is unnecessary.
	fn sync_display_drv(
		&mut self,
		ram: &mut [u8],
		high: Option<crate::ram::HighRamView>,
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
		active: bool,
	) -> bool {
		if !active {
			self.restore_display_drv(ram);
			return false;
		}

		let scan_ctx = (ldtr_base, cr0);
		if self.display_scan_ctx != Some(scan_ctx) {
			self.display_scan_ctx = Some(scan_ctx);
			self.display_scan_failures = 0;
		}

		// Detect drift if DISPLAY.DRV was reloaded, discarded, or relocated while patched.
		// Retain the prior patch record briefly so a partial drift (for example only SetCursor
		// overwritten) preserves the true original bytes of any entry that still holds our stub.
		let prev_patch = match &self.display_patch {
			Some(patch) if patch.stage != DisplayPatchStage::Restored && !patch.is_patch_intact(ram) => {
				self.display_scan_failures = 0;
				self.display_patch.take()
			}
			_ => None,
		};

		if self.display_patch.is_none() && self.display_scan_failures < MAX_WIN16_DISPLAY_SCAN_FAILURES {
			let found_entries = {
				let phys = SplitWin16Ram { flat: ram, high };
				find_win16_display_cursor_entries(ram, &phys, ldtr_base, cr0, cr3, cr4)
			};
			if let Some((set_cursor, move_cursor, check_cursor)) = found_entries {
				let move_stub = build_win16_move_stub(set_cursor, move_cursor);
				let move_len = move_stub.len();
				let move_end_off = (move_cursor.off as u64).checked_add(move_len as u64);
				let move_seg_ok = move_end_off.is_some_and(|e| {
					e <= (move_cursor.seg_limit as u64).saturating_add(1)
						&& (move_cursor.ne_seg_len == 0
							|| move_cursor.ne_seg_len >= 0x10000
							|| e <= move_cursor.ne_seg_len as u64)
				});
				let check_seg_ok = (check_cursor.off as u64) <= (check_cursor.seg_limit as u64);
				let move_lin = move_cursor.seg_base.wrapping_add(move_cursor.off as u32);
				let check_lin = check_cursor.seg_base.wrapping_add(check_cursor.off as u32);
				let (move_contig_ok, check_contig_ok) = {
					let phys = SplitWin16Ram { flat: ram, high };
					(
						win16_lin_range_contig_pa(ram.len(), &phys, cr0, cr3, cr4, move_lin, move_len) == Some(move_cursor.pa),
						win16_lin_to_pa(&phys, cr0, cr3, cr4, check_lin) == Some(check_cursor.pa),
					)
				};
				let bounds_ok = set_cursor.pa.checked_add(3).is_some_and(|e| e <= ram.len())
					&& move_cursor.pa.checked_add(move_len).is_some_and(|e| e <= ram.len())
					&& check_cursor.pa < ram.len();

				if !bounds_ok || !move_seg_ok || !check_seg_ok || !move_contig_ok || !check_contig_ok {
					self.display_scan_failures = self.display_scan_failures.saturating_add(1);
					return false;
				}

				let (move_orig, move_prebaked) = match &prev_patch {
					Some(prev)
						if prev.move_cursor.pa == move_cursor.pa
							&& prev.move_stub.len() == move_len
							&& &ram[move_cursor.pa..move_cursor.pa + move_len] == prev.move_stub.as_slice() =>
					{
						(prev.move_orig.clone(), prev.move_prebaked)
					}
					_ => {
						let raw = ram[move_cursor.pa..move_cursor.pa + move_len].to_vec();
						let prebaked = raw.as_slice() == move_stub.as_slice();
						(raw, prebaked)
					}
				};
				let (check_orig, check_prebaked) = match &prev_patch {
					Some(prev) if prev.check_cursor.pa == check_cursor.pa && ram[check_cursor.pa] == 0xCB => {
						(prev.check_orig, prev.check_prebaked)
					}
					_ => {
						let raw = ram[check_cursor.pa];
						(raw, raw == 0xCB)
					}
				};
				let set_still_ours = prev_patch.as_ref().is_some_and(|prev| {
					prev.set_cursor.pa == set_cursor.pa
						&& !prev.set_jmp.is_empty()
						&& set_cursor.pa.checked_add(prev.set_jmp.len()).is_some_and(|e| e <= ram.len())
						&& &ram[set_cursor.pa..set_cursor.pa + prev.set_jmp.len()] == prev.set_jmp.as_slice()
				});
				let (set_orig, set_jmp, trampoline_pa, trampoline_bytes) = if set_still_ours {
					let prev = prev_patch.as_ref().unwrap();
					(
						prev.set_orig.clone(),
						prev.set_jmp.clone(),
						prev.trampoline_pa,
						prev.trampoline_bytes.clone(),
					)
				} else {
					let phys = SplitWin16Ram { flat: ram, high };
					match plan_win16_set_cursor_trampoline(
						ram,
						&phys,
						cr0,
						cr3,
						cr4,
						set_cursor,
						move_cursor,
						check_cursor,
					) {
						Some(plan) => (
							plan.set_orig,
							plan.set_jmp,
							plan.trampoline_pa,
							plan.trampoline_bytes,
						),
						None => (Vec::new(), Vec::new(), 0, Vec::new()),
					}
				};
				let set_jz_pa = if set_jmp.is_empty() {
					match &prev_patch {
						Some(prev)
							if prev.set_cursor.pa == set_cursor.pa
								&& prev.set_jz_pa.is_some_and(|p| p < ram.len() && ram[p] == 0xEB) =>
						{
							prev.set_jz_pa
						}
						_ => {
							let phys = SplitWin16Ram { flat: ram, high };
							find_win16_set_cursor_null_jz(ram, &phys, cr0, cr3, cr4, set_cursor)
						}
					}
				} else {
					None
				};

				let set_check_len = set_jmp.len().max(3);
				let phys_overlap = win16_ranges_overlap(move_cursor.pa, move_len, check_cursor.pa, 1)
					|| win16_ranges_overlap(move_cursor.pa, move_len, set_cursor.pa, set_check_len)
					|| win16_ranges_overlap(set_cursor.pa, set_check_len, check_cursor.pa, 1)
					|| (trampoline_pa != 0
						&& !trampoline_bytes.is_empty()
						&& (win16_ranges_overlap(move_cursor.pa, move_len, trampoline_pa, trampoline_bytes.len())
							|| win16_ranges_overlap(check_cursor.pa, 1, trampoline_pa, trampoline_bytes.len())
							|| win16_ranges_overlap(set_cursor.pa, set_check_len, trampoline_pa, trampoline_bytes.len())));
				let seg_overlap = (move_cursor.seg == check_cursor.seg
					&& win16_ranges_overlap(move_cursor.off as usize, move_len, check_cursor.off as usize, 1))
					|| (move_cursor.seg == set_cursor.seg
						&& win16_ranges_overlap(move_cursor.off as usize, move_len, set_cursor.off as usize, set_check_len))
					|| (set_cursor.seg == check_cursor.seg
						&& win16_ranges_overlap(set_cursor.off as usize, set_check_len, check_cursor.off as usize, 1));
				if phys_overlap || seg_overlap {
					self.display_scan_failures = self.display_scan_failures.saturating_add(1);
					return false;
				}

				// Zero an abandoned trampoline only if it still matches our prior bytes.
				if let Some(prev) = &prev_patch {
					if prev.trampoline_pa != 0
						&& prev.trampoline_pa != trampoline_pa
						&& !prev.trampoline_bytes.is_empty()
						&& prev.trampoline_pa.checked_add(prev.trampoline_bytes.len()).is_some_and(|e| e <= ram.len())
						&& &ram[prev.trampoline_pa..prev.trampoline_pa + prev.trampoline_bytes.len()]
							== prev.trampoline_bytes.as_slice()
					{
						ram[prev.trampoline_pa..prev.trampoline_pa + prev.trampoline_bytes.len()].fill(0x00);
						self.dirty_code_writes.push((prev.trampoline_pa as u64, prev.trampoline_bytes.len()));
					}
				}
				self.display_patch = Some(Win16DisplayCursorPatch {
					set_cursor,
					move_cursor,
					check_cursor,
					set_orig,
					set_jmp,
					trampoline_pa,
					trampoline_bytes,
					set_jz_pa,
					move_orig,
					move_stub,
					move_prebaked,
					check_orig,
					check_prebaked,
					arm_pt: (0, 0),
					stage: DisplayPatchStage::Restored,
				});
			} else {
				self.display_scan_failures = self.display_scan_failures.saturating_add(1);
			}
		}

		let Some(patch) = &mut self.display_patch else {
			return false;
		};
		let cur_pt = if pt_cursor_pa + 4 <= ram.len() {
			(win16_rd16(ram, pt_cursor_pa), win16_rd16(ram, pt_cursor_pa + 2))
		} else {
			(0, 0)
		};

		if patch.stage == DisplayPatchStage::Restored {
			// CheckCursor -> RETF, MoveCursor -> SetCursor(NULL) tail-jump stub.
			ram[patch.check_cursor.pa] = 0xCB;
			self.dirty_code_writes.push((patch.check_cursor.pa as u64, 1));
			ram[patch.move_cursor.pa..patch.move_cursor.pa + patch.move_stub.len()]
				.copy_from_slice(&patch.move_stub);
			self.dirty_code_writes.push((patch.move_cursor.pa as u64, patch.move_stub.len()));
			// Write trampoline body before installing the SetCursor JMP rel16.
			if patch.trampoline_pa != 0 && !patch.set_jmp.is_empty() {
				ram[patch.trampoline_pa..patch.trampoline_pa + patch.trampoline_bytes.len()]
					.copy_from_slice(&patch.trampoline_bytes);
				self.dirty_code_writes.push((patch.trampoline_pa as u64, patch.trampoline_bytes.len()));
				ram[patch.set_cursor.pa..patch.set_cursor.pa + patch.set_jmp.len()]
					.copy_from_slice(&patch.set_jmp);
				self.dirty_code_writes.push((patch.set_cursor.pa as u64, patch.set_jmp.len()));
				patch.stage = DisplayPatchStage::Locked;
			} else if let Some(jz_pa) = patch.set_jz_pa {
				if jz_pa < ram.len() && ram[jz_pa] != 0xEB {
					ram[jz_pa] = 0xEB;
					self.dirty_code_writes.push((jz_pa as u64, 1));
				}
				patch.stage = DisplayPatchStage::Locked;
			} else {
				patch.stage = DisplayPatchStage::ArmedHide;
			}
			patch.arm_pt = cur_pt;
		}
		true
	}

	/// Restores `DISPLAY.DRV` cursor entry points and any fallback-blanked Win16 `CURSORSHAPE`
	/// AND/XOR masks in guest RAM (used when Pointer Lock disables the host DOM cursor).
	pub fn restore_win16_cursors(&mut self, ram: &mut [u8]) -> usize {
		let mut restored = usize::from(self.restore_display_drv(ram));
		for (shape_pa, saved) in self.saved_shapes.drain() {
			let end = shape_pa + 12 + saved.original.len();
			if end <= ram.len() && win16_header_matches(ram, shape_pa, &saved.header) {
				ram[shape_pa + 12..end].copy_from_slice(&saved.original);
				restored += 1;
			}
		}
		if let Some(disp) = self.real_mode_display_cursor.take() {
			let end = disp.pa + disp.original.len();
			if end <= ram.len() {
				ram[disp.pa..end].copy_from_slice(&disp.original);
			}
		}
		restored
	}

	fn blank_real_mode_display_buffer(&mut self, ram: &mut [u8], pt_cursor_pa: usize, shape_pa: usize, original: &[u8]) {
		let cy = win16_rd16(ram, shape_pa + 6) as usize;
		let wb = win16_rd16(ram, shape_pa + 8) as usize;
		let stride = wb + 1;
		let mask_len = cy * stride;
		if let Some(disp) = &self.real_mode_display_cursor {
			let end = disp.pa + disp.mask_len * 2;
			if end <= ram.len() {
				ram[disp.pa..disp.pa + disp.mask_len].fill(0xFF);
				ram[disp.pa + disp.mask_len..end].fill(0x00);
			}
			return;
		}
		let hot_x = win16_rd16(ram, shape_pa) as usize;
		let cur_x = if pt_cursor_pa + 2 <= ram.len() { win16_rd16(ram, pt_cursor_pa) as usize } else { 0 };
		let shift = cur_x.wrapping_sub(hot_x) & 7;
		let mut shifts = [0usize; 8];
		shifts[0] = shift;
		let mut idx = 1;
		for s in 0..8 {
			if s != shift {
				shifts[idx] = s;
				idx += 1;
			}
		}
		if let Some(pa) = find_real_mode_display_cursor(ram, original, cy, wb, &shifts) {
			let total_len = mask_len * 2;
			self.real_mode_display_cursor = Some(RealModeDisplayCursor {
				pa,
				mask_len,
				original: ram[pa..pa + total_len].to_vec(),
			});
			ram[pa..pa + mask_len].fill(0xFF);
			ram[pa + mask_len..pa + total_len].fill(0x00);
		}
	}

	fn find_real_mode_arena_block(ram: &[u8], handle: u16) -> Option<usize> {
		if handle == 0 || handle == 0xFFFF {
			return None;
		}
		let limit = ram.len().min(0x110000);
		let mut arena_pa = 0x04000usize;
		while arena_pa + 32 <= limit {
			if (ram[arena_pa] == b'M' || ram[arena_pa] == b'Z') && win16_rd16(ram, arena_pa + 10) == handle {
				return Some(arena_pa + 16);
			}
			arena_pa += 16;
		}
		None
	}

	fn real_mode_relocated_pa(&mut self, ram: &[u8]) -> Option<usize> {
		let handle = self.cursor_block_handle?;
		let in_block = self.in_block_offset?;
		let limit = ram.len().min(0x110000).checked_sub(2)?;
		if let Some(ht) = self.handle_table {
			if ht + (handle as usize) <= limit {
				let seg = win16_rd16(ram, ht + (handle as usize)) as usize;
				if seg >= 2 && seg * 16 <= limit && win16_rd16(ram, (seg - 1) * 16 + 10) == handle {
					let pa = seg * 16 + in_block;
					if pa + 2 <= ram.len() {
						return Some(pa);
					}
				}
			}
			// Handle table block itself may have moved during real-mode memory compaction.
			self.handle_table = None;
		}
		let blk_pa = Self::find_real_mode_arena_block(ram, handle)?;
		let pa = blk_pa + in_block;
		(pa + 2 <= ram.len()).then_some(pa)
	}

	fn cache_real_mode_cursor_block(&mut self, ram: &[u8], pa: usize) {
		let Some(ht) = self.handle_table else {
			return;
		};
		if pa < 16 {
			return;
		}
		let Some(limit) = ram.len().min(0x110000).checked_sub(2) else {
			return;
		};
		let start_arena = (pa & !15) - 16;
		let min_arena = pa.saturating_sub(0x10000);
		let mut arena_pa = start_arena;
		loop {
			let h = win16_rd16(ram, arena_pa + 10);
			if h != 0 && h != 0xFFFF && ht + (h as usize) <= limit {
				let block_seg = (arena_pa >> 4) + 1;
				if win16_rd16(ram, ht + (h as usize)) as usize == block_seg {
					let size_para = win16_rd16(ram, arena_pa + 3) as usize;
					let next_seg = win16_rd16(ram, arena_pa + 8) as usize;
					if size_para > 0 && next_seg > 0 && (arena_pa >> 4) + 1 + size_para == next_seg && pa >= next_seg * 16 {
						break;
					}
					self.cursor_block_handle = Some(h);
					self.in_block_offset = Some(pa - block_seg * 16);
					return;
				}
			}
			if arena_pa < min_arena + 16 {
				break;
			}
			arena_pa -= 16;
		}
	}

	fn real_mode_shape_lookup(&mut self, ram: &[u8], value: u16) -> Option<usize> {
		if value == 0 || value == 0xFFFF {
			return None;
		}
		let direct = (value as usize) * 16;
		if win16_valid_shape_at(ram, direct) {
			return Some(direct);
		}
		let limit = ram.len().min(0x110000).checked_sub(2)?;
		let val = value as usize;
		let seg_for = |base: usize| -> Option<usize> {
			if base + val > limit {
				return None;
			}
			let seg = win16_rd16(ram, base + val) as usize;
			if seg < 2 || seg * 16 > limit || win16_rd16(ram, (seg - 1) * 16 + 10) as usize != val {
				return None;
			}
			win16_valid_shape_at(ram, seg * 16).then_some(seg)
		};
		if let Some(ht) = self.handle_table {
			if let Some(seg) = seg_for(ht) {
				return Some(seg * 16);
			}
		}
		let mut base = 0usize;
		while base + val <= limit {
			if let Some(seg) = seg_for(base) {
				self.handle_table = Some(base);
				return Some(seg * 16);
			}
			base += 16;
		}
		if let Some(blk_pa) = Self::find_real_mode_arena_block(ram, value) {
			if win16_valid_shape_at(ram, blk_pa) {
				return Some(blk_pa);
			}
		}
		None
	}

	fn real_mode_shape(&mut self, ram: &[u8], value: u16) -> Option<usize> {
		if let Some(shape_pa) = self.real_mode_shape_lookup(ram, value) {
			return Some(shape_pa);
		}
		let reloc_pa = self.real_mode_relocated_pa(ram)?;
		let reloc_val = win16_rd16(ram, reloc_pa);
		self.real_mode_shape_lookup(ram, reloc_val)
	}

	fn try_real_mode_at(&mut self, ram: &[u8], pt_cursor_pa: usize, off: isize) -> Option<(u16, usize)> {
		if let Some(reloc_pa) = self.real_mode_relocated_pa(ram) {
			let handle = win16_rd16(ram, reloc_pa);
			if let Some(shape_pa) = self.real_mode_shape_lookup(ram, handle) {
				return Some((handle, shape_pa));
			}
		}
		let pa = pt_cursor_pa.checked_add_signed(off)?;
		if pa + 2 > ram.len() {
			return None;
		}
		let handle = win16_rd16(ram, pa);
		let shape_pa = self.real_mode_shape(ram, handle)?;
		if self.cursor_block_handle.is_none() {
			self.cache_real_mode_cursor_block(ram, pa);
		}
		Some((handle, shape_pa))
	}

	/// Neutralizes `DISPLAY.DRV` cursor drawing without touching `USER.EXE` `CURSORSHAPE` RAM.
	pub fn sync_display_drv_only(
		&mut self,
		ram: &mut [u8],
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
		active: bool,
	) -> bool {
		self.sync_display_drv(ram, None, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, active)
	}

	pub(crate) fn sync_display_drv_only_split(
		&mut self,
		ram: &mut [u8],
		high: Option<crate::ram::HighRamView>,
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
		active: bool,
	) -> bool {
		self.sync_display_drv(ram, high, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, active)
	}

	/// Reads the active real-mode Win16 `CURSORSHAPE`, decodes and caches its real AND/XOR image,
	/// and when `blank_in_ram` is true neutralizes `DISPLAY.DRV` cursor drawing (falling back to
	/// `CURSORSHAPE` RAM blanking only if no `DISPLAY` NE module is present).
	pub fn read_real_mode(&mut self, ram: &mut [u8], pt_cursor_pa: usize, blank_in_ram: bool) -> Option<Win16CursorReadResult> {
		let display_neutralized = self.sync_display_drv(ram, None, pt_cursor_pa, 0, 0, 0, 0, blank_in_ram);
		let mut found = None;
		if let Some(off) = self.offset {
			found = self.try_real_mode_at(ram, pt_cursor_pa, off);
		}
		if found.is_none() {
			for &off in WIN16_REAL_MODE_CURSOR_OFFSETS {
				if let Some(hit) = self.try_real_mode_at(ram, pt_cursor_pa, off) {
					self.offset = Some(off);
					found = Some(hit);
					break;
				}
			}
		}
		let (handle, shape_pa) = found?;
		let cache_key = (handle, shape_pa);
		if let Some(saved) = self.saved_shapes.get(&shape_pa) {
			if win16_header_matches(ram, shape_pa, &saved.header) && is_win16_cursor_shape_blanked(ram, shape_pa) {
				let image = self.cached_images.entry(cache_key).or_insert_with(|| {
					let mut img = saved.image.clone();
					img.handle = handle;
					img
				});
				return Some(Win16CursorReadResult {
					handle,
					shape_pa,
					image: image.clone(),
				});
			}
		}

		let image = decode_win16_cursor_shape(ram, shape_pa, handle);
		self.cached_images.insert(cache_key, image.clone());
		if blank_in_ram && !display_neutralized {
			if let Some(original) = blank_win16_cursor_shape(ram, shape_pa) {
				let mut header = [0u8; 12];
				header.copy_from_slice(&ram[shape_pa..shape_pa + 12]);
				self.saved_shapes.insert(
					shape_pa,
					SavedWin16Shape {
						header,
						original: original.clone(),
						image: image.clone(),
					},
				);
				self.blank_real_mode_display_buffer(ram, pt_cursor_pa, shape_pa, &original);
			}
		}
		Some(Win16CursorReadResult { handle, shape_pa, image })
	}

	/// Reads the active protected-mode Win16/Win9x `CURSORSHAPE` (Windows 3.1, 95, 98, ME)
	/// and when `blank_in_ram` is true neutralizes `DISPLAY.DRV` cursor drawing cleanly with
	/// zero `USER.EXE` `hCursor` mutation and zero full-RAM scanning.
	pub fn read_protected_mode(
		&mut self,
		ram: &mut [u8],
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
		blank_in_ram: bool,
	) -> Option<Win16CursorReadResult> {
		self.read_protected_mode_split(ram, None, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, blank_in_ram)
	}

	pub(crate) fn read_protected_mode_split(
		&mut self,
		ram: &mut [u8],
		high: Option<crate::ram::HighRamView>,
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
		blank_in_ram: bool,
	) -> Option<Win16CursorReadResult> {
		let display_neutralized = self.sync_display_drv(ram, high, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, blank_in_ram);
		let pt_lin = if (cr0 & 0x8000_0000) != 0 {
			let phys = SplitWin16Ram { flat: ram, high };
			let cached = self.pt_cursor_lin.and_then(|(c3, pa, lin)| {
				(c3 == cr3 && pa == pt_cursor_pa && win16_lin_to_pa(&phys, cr0, cr3, cr4, lin) == Some(pt_cursor_pa))
					.then_some(lin)
			});
			cached.or_else(|| {
				let lin = find_win16_pt_cursor_lin(&phys, cr0, cr3, cr4, pt_cursor_pa)?;
				self.pt_cursor_lin = Some((cr3, pt_cursor_pa, lin));
				Some(lin)
			})
		} else {
			None
		};
		let try_at = |ram: &[u8], off: isize| -> Option<(u16, usize)> {
			let phys = SplitWin16Ram { flat: ram, high };
			let pa = if let Some(lin) = pt_lin {
				win16_lin_to_pa(&phys, cr0, cr3, cr4, lin.wrapping_add_signed(off as i32))
					.or_else(|| pt_cursor_pa.checked_add_signed(off))?
			} else {
				pt_cursor_pa.checked_add_signed(off)?
			};
			if pa + 2 > ram.len() {
				return None;
			}
			let handle = win16_rd16(ram, pa);
			let shape_pa = win16_protected_shape_at_phys(ram, &phys, ldtr_base, cr0, cr3, cr4, handle)?;
			Some((handle, shape_pa))
		};

		let mut found = None;
		if let Some(off) = self.offset {
			found = try_at(ram, off);
		}
		if found.is_none() {
			for &off in WIN16_CURSOR_OFFSETS {
				if let Some(hit) = try_at(ram, off) {
					self.offset = Some(off);
					found = Some(hit);
					break;
				}
			}
		}
		// Fallback for builds whose USER.EXE hCursor offset is not in the table (e.g. Windows 95):
		// scan a bounded window around ptCursor in USER's data segment for a valid CURSORSHAPE selector.
		if found.is_none() {
			let phys = SplitWin16Ram { flat: ram, high };
			let start = pt_cursor_pa.saturating_sub(0x4000) & !1;
			let end = (pt_cursor_pa + 0x10000).min(ram.len().saturating_sub(2));
			let mut pa = start;
			while pa < end {
				let handle = win16_rd16(ram, pa);
				if (handle & 4) != 0 && handle != 0xFFFF {
					if let Some(shape_pa) = win16_protected_shape_at_phys(ram, &phys, ldtr_base, cr0, cr3, cr4, handle) {
						let cx = win16_rd16(ram, shape_pa + 4);
						let cy = win16_rd16(ram, shape_pa + 6);
						if cx == 32 && cy == 32 {
							self.offset = Some(pa as isize - pt_cursor_pa as isize);
							found = Some((handle, shape_pa));
							break;
						}
					}
				}
				pa += 2;
			}
		}
		let (handle, shape_pa) = found?;
		let cache_key = (handle, shape_pa);
		if let Some(saved) = self.saved_shapes.get(&shape_pa) {
			if win16_header_matches(ram, shape_pa, &saved.header) && is_win16_cursor_shape_blanked(ram, shape_pa) {
				let image = self.cached_images.entry(cache_key).or_insert_with(|| {
					let mut img = saved.image.clone();
					img.handle = handle;
					img
				});
				return Some(Win16CursorReadResult {
					handle,
					shape_pa,
					image: image.clone(),
				});
			}
		}
		let image = decode_win16_cursor_shape(ram, shape_pa, handle);
		self.cached_images.insert(cache_key, image.clone());
		if blank_in_ram && !display_neutralized {
			if let Some(original) = blank_win16_cursor_shape(ram, shape_pa) {
				let mut header = [0u8; 12];
				header.copy_from_slice(&ram[shape_pa..shape_pa + 12]);
				self.saved_shapes.insert(
					shape_pa,
					SavedWin16Shape {
						header,
						original,
						image: image.clone(),
					},
				);
			}
		}
		Some(Win16CursorReadResult { handle, shape_pa, image })
	}
}

/// IDA-verified WinCE 3.0-7.0 GPE software cursor suppressor.
/// Sets only `m_CursorDisabled = 1` (`addr - 4`) inside the unique 10-dword GPE cursor struct and
/// leaves `m_CursorVisible` (`addr - 8`) untouched so `GPE::CursorOff()` cleanly erases any baked
/// cursor on the first move / nudge before refusing to redraw it.
#[derive(Default)]
pub struct WinCeGpeCursorSuppressor {
	addr: Option<usize>,
	cursor_on_patch_pa: Option<usize>,
	cursor_on_orig: u8,
	saved_dis: u32,
	saved_forced_off: u32,
	saved_cx: i32,
	saved_cy: i32,
	suppressed: bool,
	failed: bool,
	dirty_code_writes: Vec<(u64, usize)>,
	ddi211: WinCe211DdiCursorSuppressor,
}

impl WinCeGpeCursorSuppressor {
	const KNOWN_GPE_OFFSETS: &[usize] = &[
		0x01f4_6480, // WinCE 3.0
		0x03ea_1994, // WinCE 4.20
		0x03e4_aa14, // WinCE 5.00
	];
	const WINCE3_GPE_OFF: usize = 0x01f4_6480;
	// WinCE 3.0 ddi_flat.dll CursorOn (VA 0x016c1558, __thiscall, 0 stack args, tail leave; ret).
	const WINCE3_CURSOR_ON_PA: usize = 0x0085_6558;
	const WINCE3_CURSOR_ON_PROLOGUE: [u8; 16] = [
		0x55, 0x8b, 0xec, 0x83, 0xec, 0x18, 0x8b, 0x41,
		0x04, 0x8b, 0x40, 0x04, 0x89, 0x45, 0xe8, 0x33,
	];
	const WINCE420_CURSOR_ON_PA: usize = 0x009d_4f2f;
	const WINCE420_CURSOR_ON_PROLOGUE: [u8; 6] = [0x55, 0x8b, 0xec, 0x83, 0xec, 0x10];
	// WinCE 5.00 ddi_flat.dll CursorOn (VA 0x031a1dbf, __thiscall, 0 stack args, tail leave; ret).
	const WINCE500_CURSOR_ON_PA: usize = 0x00de_3dbf;
	const WINCE500_CURSOR_ON_PROLOGUE: [u8; 16] = [
		0x55, 0x8b, 0xec, 0x83, 0xec, 0x10, 0x8b, 0x41,
		0x04, 0x8b, 0x40, 0x04, 0x89, 0x45, 0xf0, 0x33,
	];
	const WINCE6_CURSOR_ON_PA: usize = 0x0070_cead;
	const WINCE7_CURSOR_ON_PA: usize = 0x0098_a524;
	const WINCE8_CURSOR_ON_PA: usize = 0x00dd_4862;
	const CURSOR_ON_PROLOGUE: [u8; 16] = [
		0x55, 0x8b, 0xec, 0x83, 0xec, 0x24, 0x53, 0x8b,
		0xd9, 0x8b, 0x43, 0x04, 0x8b, 0x40, 0x04, 0x89,
	];
	// WEC 2013 ddi_flat.dll vtable[+0x0c] CursorOn (VA 0xef82a862, 0 stack args):
	// cmp [0xef8305ec],0; jz +0xe; cmp [0xef8305f0],0; jz +0x5; mov eax,[ecx]; jmp [eax+0x30]; ret
	const WINCE8_CURSOR_ON_SIG: [u8; 24] = [
		0x83, 0x3d, 0xec, 0x05, 0x83, 0xef, 0x00, 0x74,
		0x0e, 0x83, 0x3d, 0xf0, 0x05, 0x83, 0xef, 0x00,
		0x74, 0x05, 0x8b, 0x01, 0xff, 0x60, 0x30, 0xc3,
	];

	fn read_i32(ram: &[u8], off: usize) -> Option<i32> {
		let b = ram.get(off..off.checked_add(4)?)?;
		Some(i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
	}

	fn read_u32(ram: &[u8], off: usize) -> Option<u32> {
		let b = ram.get(off..off.checked_add(4)?)?;
		Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
	}

	fn validate_at(ram: &[u8], off: usize, allow_zero_size: bool) -> bool {
		if off < 12 || off + 32 > ram.len() {
			return false;
		}
		let Some(vis) = Self::read_u32(ram, off - 8) else { return false };
		let Some(dis) = Self::read_u32(ram, off - 4) else { return false };
		if vis > 1 || dis > 1 {
			return false;
		}
		let (Some(left), Some(top), Some(right), Some(bottom)) = (
			Self::read_i32(ram, off),
			Self::read_i32(ram, off + 4),
			Self::read_i32(ram, off + 8),
			Self::read_i32(ram, off + 12),
		) else { return false };
		let (Some(cx), Some(cy)) = (Self::read_i32(ram, off + 16), Self::read_i32(ram, off + 20)) else { return false };
		let (Some(hx), Some(hy)) = (Self::read_i32(ram, off + 24), Self::read_i32(ram, off + 28)) else { return false };
		let active_32x32 = (cx == 32 && cy == 32 || (off == Self::WINCE3_GPE_OFF && cx == 0 && cy == 0))
			&& right.wrapping_sub(left) == 32
			&& bottom.wrapping_sub(top) == 32
			&& (0..32).contains(&hx)
			&& (0..32).contains(&hy);
		// Accept already-zeroed WinCE 3.0 cursor size only after suppression has been armed.
		let zero_size = allow_zero_size
			&& cx == 0
			&& cy == 0
			&& right == left
			&& bottom == top
			&& (0..32).contains(&hx)
			&& (0..32).contains(&hy);
		(active_32x32 || zero_size)
			&& left > -64
			&& top > -64
			&& left < 4096
			&& top < 4096
	}

	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed || self.ddi211.is_suppressed()
	}

	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		let mut out = std::mem::take(&mut self.dirty_code_writes);
		out.extend(self.ddi211.take_dirty_code_writes());
		out
	}

	pub fn sync(&mut self, ram: &mut [u8], active: bool) -> bool {
		if !active {
			if self.suppressed {
				if let Some(pa) = self.cursor_on_patch_pa {
					if pa < ram.len() && ram[pa] != self.cursor_on_orig {
						ram[pa] = self.cursor_on_orig;
						self.dirty_code_writes.push((pa as u64, 1));
					}
				} else if let Some(off) = self.addr {
					if off == Self::WINCE3_GPE_OFF && off + 24 <= ram.len() {
						ram[off + 16..off + 20].copy_from_slice(&self.saved_cx.to_le_bytes());
						ram[off + 20..off + 24].copy_from_slice(&self.saved_cy.to_le_bytes());
					} else if off >= 12 && off <= ram.len() {
						ram[off - 12..off - 8].copy_from_slice(&self.saved_forced_off.to_le_bytes());
						ram[off - 4..off].copy_from_slice(&self.saved_dis.to_le_bytes());
					}
				}
				self.suppressed = false;
			}
			self.ddi211.sync(ram, false);
			return false;
		}
		if self.failed {
			return self.ddi211.sync(ram, true);
		}
		if self.cursor_on_patch_pa.is_none() && self.addr.is_none() {
			if Self::WINCE3_CURSOR_ON_PA + Self::WINCE3_CURSOR_ON_PROLOGUE.len() <= ram.len()
				&& ram[Self::WINCE3_CURSOR_ON_PA..Self::WINCE3_CURSOR_ON_PA + Self::WINCE3_CURSOR_ON_PROLOGUE.len()]
					== Self::WINCE3_CURSOR_ON_PROLOGUE
			{
				self.cursor_on_patch_pa = Some(Self::WINCE3_CURSOR_ON_PA);
				self.cursor_on_orig = ram[Self::WINCE3_CURSOR_ON_PA];
			} else if Self::WINCE420_CURSOR_ON_PA + Self::WINCE420_CURSOR_ON_PROLOGUE.len() <= ram.len()
				&& ram[Self::WINCE420_CURSOR_ON_PA..Self::WINCE420_CURSOR_ON_PA + Self::WINCE420_CURSOR_ON_PROLOGUE.len()]
					== Self::WINCE420_CURSOR_ON_PROLOGUE
			{
				self.cursor_on_patch_pa = Some(Self::WINCE420_CURSOR_ON_PA);
				self.cursor_on_orig = ram[Self::WINCE420_CURSOR_ON_PA];
			} else if Self::WINCE500_CURSOR_ON_PA + Self::WINCE500_CURSOR_ON_PROLOGUE.len() <= ram.len()
				&& ram[Self::WINCE500_CURSOR_ON_PA..Self::WINCE500_CURSOR_ON_PA + Self::WINCE500_CURSOR_ON_PROLOGUE.len()]
					== Self::WINCE500_CURSOR_ON_PROLOGUE
			{
				self.cursor_on_patch_pa = Some(Self::WINCE500_CURSOR_ON_PA);
				self.cursor_on_orig = ram[Self::WINCE500_CURSOR_ON_PA];
			} else {
				for &pa in &[Self::WINCE6_CURSOR_ON_PA, Self::WINCE7_CURSOR_ON_PA] {
					if pa + Self::CURSOR_ON_PROLOGUE.len() <= ram.len()
						&& ram[pa..pa + Self::CURSOR_ON_PROLOGUE.len()] == Self::CURSOR_ON_PROLOGUE
					{
						self.cursor_on_patch_pa = Some(pa);
						self.cursor_on_orig = ram[pa];
						break;
					}
				}
				if self.cursor_on_patch_pa.is_none() {
					let pa = Self::WINCE8_CURSOR_ON_PA;
					if pa + Self::WINCE8_CURSOR_ON_SIG.len() <= ram.len()
						&& ram[pa..pa + Self::WINCE8_CURSOR_ON_SIG.len()] == Self::WINCE8_CURSOR_ON_SIG
					{
						self.cursor_on_patch_pa = Some(pa);
						self.cursor_on_orig = ram[pa];
					}
				}
			}
		}
		if let Some(pa) = self.cursor_on_patch_pa {
			if pa < ram.len() && ram[pa] != 0xc3 {
				ram[pa] = 0xc3;
				self.dirty_code_writes.push((pa as u64, 1));
			}
			self.suppressed = true;
			return true;
		}
		if self.addr.is_none() {
			for &off in Self::KNOWN_GPE_OFFSETS {
				if Self::validate_at(ram, off, false) {
					self.addr = Some(off);
					break;
				}
			}
			if self.addr.is_none() {
				self.failed = true;
				return self.ddi211.sync(ram, true);
			}
		}
		let off = self.addr.unwrap();
		if !Self::validate_at(ram, off, self.suppressed && off == Self::WINCE3_GPE_OFF) {
			self.addr = None;
			self.suppressed = false;
			return false;
		}
		if off == Self::WINCE3_GPE_OFF {
			if !self.suppressed {
				let cx = Self::read_i32(ram, off + 16).unwrap_or(32);
				let cy = Self::read_i32(ram, off + 20).unwrap_or(32);
				self.saved_cx = if cx > 0 { cx } else { 32 };
				self.saved_cy = if cy > 0 { cy } else { 32 };
			}
			// Zero m_CursorSize while leaving m_CursorDisabled=0 so CursorOff erases any baked arrow.
			ram[off + 16..off + 20].copy_from_slice(&0i32.to_le_bytes());
			ram[off + 20..off + 24].copy_from_slice(&0i32.to_le_bytes());
		} else {
			if !self.suppressed {
				self.saved_forced_off = Self::read_u32(ram, off - 12).unwrap_or(0);
				self.saved_dis = Self::read_u32(ram, off - 4).unwrap_or(0);
			}
			// Re-latch m_CursorForcedOff (off - 12) on every poll; large Blts can clear it.
			ram[off - 12..off - 8].copy_from_slice(&1u32.to_le_bytes());
		}
		self.suppressed = true;
		true
	}
}

#[derive(Default)]
pub struct WinCe211DdiCursorSuppressor {
	orig_xor: Vec<u8>,
	orig_and: Vec<u8>,
	located: bool,
	suppressed: bool,
	failed: bool,
	code_patched: bool,
	dirty_code_writes: Vec<(u64, usize)>,
}

impl WinCe211DdiCursorSuppressor {
	const BASE: usize = 0x01f7_8000;
	const CX_SCREEN_PA: usize = Self::BASE + 0x007c;
	const CY_SCREEN_PA: usize = Self::BASE + 0x0080;
	const SIZE64_PA: usize = Self::BASE + 0x0084;
	const SIZE60_PA: usize = Self::BASE + 0x0088;
	const PITCH_PA: usize = Self::BASE + 0x0094;
	const RC_CURSOR_PA: usize = Self::BASE + 0x2970;
	const VIS_PA: usize = Self::BASE + 0x2980;
	const XOR_PA: usize = Self::BASE + 0x29a0;
	const AND_PA: usize = Self::BASE + 0x39a0;
	const HOT_PA: usize = Self::BASE + 0x49b4;
	const MASK_LEN: usize = 0x1000;
	// DDI.DLL sub_10F1A93: cmp ds:10F9980h, ebx; jz loc_10F1CA8 (PA 0x0077_8ba6).
	// Patching jz -> jmp prevents SetPointerShape from resurrecting the cursor between polls.
	const DRAW_SIG_PA: usize = 0x0077_8ba0;
	const DRAW_PATCH_PA: usize = 0x0077_8ba6;
	const DRAW_CMP_SIG: [u8; 6] = [0x39, 0x1d, 0x80, 0x99, 0x0f, 0x01];
	const DRAW_JZ_BYTES: [u8; 6] = [0x0f, 0x84, 0xfc, 0x00, 0x00, 0x00];
	const DRAW_JMP_BYTES: [u8; 6] = [0xe9, 0xfd, 0x00, 0x00, 0x00, 0x90];

	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		std::mem::take(&mut self.dirty_code_writes)
	}

	fn read_i32(ram: &[u8], off: usize) -> Option<i32> {
		let b = ram.get(off..off.checked_add(4)?)?;
		Some(i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
	}

	fn read_u32(ram: &[u8], off: usize) -> Option<u32> {
		let b = ram.get(off..off.checked_add(4)?)?;
		Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
	}

	fn validate(ram: &[u8]) -> bool {
		if Self::HOT_PA + 8 > ram.len() {
			return false;
		}
		let (Some(cx), Some(cy), Some(s64), Some(s60), Some(pitch)) = (
			Self::read_i32(ram, Self::CX_SCREEN_PA),
			Self::read_i32(ram, Self::CY_SCREEN_PA),
			Self::read_u32(ram, Self::SIZE64_PA),
			Self::read_u32(ram, Self::SIZE60_PA),
			Self::read_u32(ram, Self::PITCH_PA),
		) else { return false };
		let (Some(l), Some(t), Some(r), Some(b), Some(vis), Some(hx), Some(hy)) = (
			Self::read_i32(ram, Self::RC_CURSOR_PA),
			Self::read_i32(ram, Self::RC_CURSOR_PA + 4),
			Self::read_i32(ram, Self::RC_CURSOR_PA + 8),
			Self::read_i32(ram, Self::RC_CURSOR_PA + 12),
			Self::read_u32(ram, Self::VIS_PA),
			Self::read_i32(ram, Self::HOT_PA),
			Self::read_i32(ram, Self::HOT_PA + 4),
		) else { return false };
		(240..=1024).contains(&cx)
			&& (200..=768).contains(&cy)
			&& s64 == 64
			&& s60 == 60
			&& (pitch == 80 || pitch == 256)
			&& r.wrapping_sub(l) == 64
			&& b.wrapping_sub(t) == 64
			&& (-64..4096).contains(&l)
			&& (-64..4096).contains(&t)
			&& vis <= 1
			&& (0..64).contains(&hx)
			&& (0..64).contains(&hy)
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed
	}

	pub fn sync(&mut self, ram: &mut [u8], active: bool) -> bool {
		if !active {
			if self.suppressed && self.located && Self::AND_PA + Self::MASK_LEN <= ram.len() {
				if self.code_patched && Self::DRAW_PATCH_PA + 6 <= ram.len() {
					ram[Self::DRAW_PATCH_PA..Self::DRAW_PATCH_PA + 6].copy_from_slice(&Self::DRAW_JZ_BYTES);
					self.dirty_code_writes.push((Self::DRAW_PATCH_PA as u64, 6));
					self.code_patched = false;
				}
				ram[Self::XOR_PA..Self::XOR_PA + Self::MASK_LEN].copy_from_slice(&self.orig_xor);
				ram[Self::AND_PA..Self::AND_PA + Self::MASK_LEN].copy_from_slice(&self.orig_and);
				self.suppressed = false;
			}
			return false;
		}
		if self.failed {
			return false;
		}
		if !self.located {
			if !Self::validate(ram) {
				self.failed = true;
				return false;
			}
			self.orig_xor = ram[Self::XOR_PA..Self::XOR_PA + Self::MASK_LEN].to_vec();
			self.orig_and = ram[Self::AND_PA..Self::AND_PA + Self::MASK_LEN].to_vec();
			self.located = true;
		}
		if Self::DRAW_PATCH_PA + 6 <= ram.len()
			&& ram[Self::DRAW_SIG_PA..Self::DRAW_SIG_PA + 6] == Self::DRAW_CMP_SIG
			&& ram[Self::DRAW_PATCH_PA..Self::DRAW_PATCH_PA + 6] == Self::DRAW_JZ_BYTES
		{
			ram[Self::DRAW_PATCH_PA..Self::DRAW_PATCH_PA + 6].copy_from_slice(&Self::DRAW_JMP_BYTES);
			self.dirty_code_writes.push((Self::DRAW_PATCH_PA as u64, 6));
			self.code_patched = true;
		}
		if ram[Self::XOR_PA..Self::XOR_PA + Self::MASK_LEN].iter().any(|&b| b != 0)
			|| ram[Self::AND_PA..Self::AND_PA + Self::MASK_LEN].iter().any(|&b| b != 0xFF)
		{
			ram[Self::XOR_PA..Self::XOR_PA + Self::MASK_LEN].fill(0x00);
			ram[Self::AND_PA..Self::AND_PA + Self::MASK_LEN].fill(0xFF);
		}
		self.suppressed = true;
		true
	}
}

/// IDA Pro 9.4 Hex-Rays verified ReactOS `win32k.sys` software cursor suppressor.
/// Patches only `sub_254A9` (cursor draw routine, PA `0x0163_c4a9`, stdcall 2 args) entry prologue
/// to `ret 8` (`c2 08 00`), leaving `fShown` intact so the first move runs `sub_25334` to erase
/// any baked cursor via `psurfSave` and then never redraws.
#[derive(Default)]
pub struct ReactOsCursorSuppressor {
	patch_pa: Option<usize>,
	orig_bytes: [u8; 3],
	suppressed: bool,
	failed: bool,
	dirty_code_writes: Vec<(u64, usize)>,
}

impl ReactOsCursorSuppressor {
	const KNOWN_DRAW_PA: usize = 0x0163_c4a9;
	const DRAW_PROLOGUE: [u8; 16] = [
		0x55, 0x89, 0xe5, 0x57, 0x56, 0x53, 0x81, 0xec,
		0xbc, 0x00, 0x00, 0x00, 0x8b, 0x5d, 0x08, 0x8b,
	];
	const RET8: [u8; 3] = [0xc2, 0x08, 0x00];

	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed
	}

	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		std::mem::take(&mut self.dirty_code_writes)
	}

	pub fn sync(&mut self, ram: &mut [u8], active: bool) -> bool {
		if !active {
			if self.suppressed {
				if let Some(pa) = self.patch_pa {
					if pa + 3 <= ram.len() && ram[pa..pa + 3] == Self::RET8 {
						ram[pa..pa + 3].copy_from_slice(&self.orig_bytes);
						self.dirty_code_writes.push((pa as u64, 3));
					}
				}
				self.suppressed = false;
			}
			return false;
		}
		if self.failed {
			return false;
		}
		if self.patch_pa.is_none() {
			let pa = Self::KNOWN_DRAW_PA;
			if pa + Self::DRAW_PROLOGUE.len() <= ram.len()
				&& ram[pa..pa + Self::DRAW_PROLOGUE.len()] == Self::DRAW_PROLOGUE
			{
				self.patch_pa = Some(pa);
				self.orig_bytes.copy_from_slice(&ram[pa..pa + 3]);
			} else {
				self.failed = true;
				return false;
			}
		}
		let pa = self.patch_pa.unwrap();
		if pa + 3 <= ram.len() && ram[pa..pa + 3] != Self::RET8 {
			ram[pa..pa + 3].copy_from_slice(&Self::RET8);
			self.dirty_code_writes.push((pa as u64, 3));
		}
		self.suppressed = true;
		true
	}
}

/// IDA Pro 9.4 Hex-Rays verified Windows NT 3.1 `vga.dll` software cursor suppressor.
/// Patches `vga.dll` `sub_7692DAEA` (`PA 0x01b3_fb21`, entry + `0x37`, VA `0x7692_db21`)
/// from `mov eax, [ebp+arg_4]` (`8b 45 0c`) to `jmp short loc_7692DB9A; nop` (`eb 77 90`).
/// On the first move/nudge, `loc_7692DB9A` sees `[esi+0Eh] & 8 != 0` (baked snapshot cursor
/// visible), sets `word_7693A9B4 = 0x0080` and `byte_7693A9B6 = 0` so `vga.dll` erases the
/// baked cursor using its own off-screen VGA save buffer without drawing a new one, then swaps
/// `off_76938B64`/`off_76938B68`. Every subsequent `DrvMovePointer` / `DrvSetPointerShape`
/// sees `[esi+0Eh] & 8 == 0` and jumps straight to `loc_7692DC89` (0 pixels drawn).
#[derive(Default)]
pub struct WinNt31VgaCursorSuppressor {
	patch_pa: Option<usize>,
	suppressed: bool,
	failed: bool,
	dirty_code_writes: Vec<(u64, usize)>,
}

impl WinNt31VgaCursorSuppressor {
	pub const KNOWN_ENTRY_PA: usize = 0x01b3_faea;
	pub const PATCH_REL: usize = 0x37;
	pub const HIDE_TARGET_REL: usize = 0xb0;
	pub const ENTRY_PROLOGUE: [u8; 16] = [
		0xc8, 0x58, 0x00, 0x00, 0x56, 0x57, 0x53, 0xfc,
		0x8b, 0x4d, 0x08, 0x8b, 0x41, 0x1c, 0x89, 0x45,
	];
	pub const ORIG_PATCH_BYTES: [u8; 3] = [0x8b, 0x45, 0x0c];
	pub const POST_PATCH_SIG: [u8; 5] = [0x8b, 0xd8, 0x83, 0xe3, 0x07];
	pub const HIDE_TARGET_SIG: [u8; 4] = [0xf6, 0x46, 0x0e, 0x08];
	pub const JMP_HIDE: [u8; 3] = [0xeb, 0x77, 0x90];

	fn matches_at(ram: &[u8], entry_pa: usize) -> bool {
		let Some(end) = entry_pa.checked_add(Self::HIDE_TARGET_REL + Self::HIDE_TARGET_SIG.len()) else {
			return false;
		};
		if end > ram.len() {
			return false;
		}
		let patch_pa = entry_pa + Self::PATCH_REL;
		let target_pa = entry_pa + Self::HIDE_TARGET_REL;
		let cur = &ram[patch_pa..patch_pa + 3];
		ram[entry_pa..entry_pa + Self::ENTRY_PROLOGUE.len()] == Self::ENTRY_PROLOGUE
			&& (cur == Self::ORIG_PATCH_BYTES || cur == Self::JMP_HIDE)
			&& ram[patch_pa + 3..patch_pa + 3 + Self::POST_PATCH_SIG.len()] == Self::POST_PATCH_SIG
			&& ram[target_pa..target_pa + Self::HIDE_TARGET_SIG.len()] == Self::HIDE_TARGET_SIG
	}

	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed
	}

	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		std::mem::take(&mut self.dirty_code_writes)
	}

	pub fn sync(&mut self, ram: &mut [u8], active: bool) -> bool {
		if !active {
			if self.suppressed {
				if let Some(pa) = self.patch_pa {
					if pa + 3 <= ram.len() && ram[pa..pa + 3] == Self::JMP_HIDE {
						ram[pa..pa + 3].copy_from_slice(&Self::ORIG_PATCH_BYTES);
						self.dirty_code_writes.push((pa as u64, 3));
					}
				}
				self.suppressed = false;
			}
			return false;
		}
		if self.failed {
			return false;
		}
		if self.patch_pa.is_none() {
			if Self::matches_at(ram, Self::KNOWN_ENTRY_PA) {
				self.patch_pa = Some(Self::KNOWN_ENTRY_PA + Self::PATCH_REL);
			} else if ram.len() <= 512 * 1024 * 1024 {
				let page_off = Self::KNOWN_ENTRY_PA & 0xfff;
				let mut page = 0usize;
				while page + page_off + Self::HIDE_TARGET_REL + Self::HIDE_TARGET_SIG.len() <= ram.len() {
					if Self::matches_at(ram, page + page_off) {
						self.patch_pa = Some(page + page_off + Self::PATCH_REL);
						break;
					}
					page += 4096;
				}
			}
			if self.patch_pa.is_none() {
				self.failed = true;
				return false;
			}
		}
		let pa = self.patch_pa.unwrap();
		if pa + 3 <= ram.len() && ram[pa..pa + 3] != Self::JMP_HIDE {
			ram[pa..pa + 3].copy_from_slice(&Self::JMP_HIDE);
			self.dirty_code_writes.push((pa as u64, 3));
		}
		self.suppressed = true;
		true
	}
}

/// O(1) cursor suppressor for KolibriOS 0.7.7.0+ (`kolibri.vds.br`).
///
/// Suppresses the guest software cursor via its kernel display cursor vtable at
/// `0x800413B0` (`move_cursor`, PA `0x413B0`) and `0x800413B4` (`hide_cursor`,
/// PA `0x413B4`), pointing them at existing kernel `ret 0x0C` (`0x8002F618`) and
/// `ret 0x08` (`0x8002F3C7`) instructions. Also disables quadratic PS/2 pointer
/// acceleration (`mouse_delay` at PA `0x3DC9E` = 0, `mouse_speed` at PA `0x3DC9C` = 1)
/// so relative deltas land 1:1 with error (0, 0).
#[derive(Default)]
pub struct KolibriCursorSuppressor {
	orig_move_fn: u32,
	orig_hide_fn: u32,
	orig_delay: u8,
	orig_speed: u16,
	located: bool,
	suppressed: bool,
	failed: bool,
}

impl KolibriCursorSuppressor {
	const MOVE_FN_PA: usize = 0x0004_13b0;
	const HIDE_FN_PA: usize = 0x0004_13b4;
	const REDRAW_FLAG_PA: usize = 0x0004_6340;
	const SPEED_PA: usize = 0x0003_dc9c;
	const DELAY_PA: usize = 0x0003_dc9e;
	const SIG_PA: usize = 0x0001_0003;
	const SIG_BYTES: &[u8; 10] = b"Kolibri OS";
	const RET_0C_VA: u32 = 0x8002_f618;
	const RET_0C_PA: usize = 0x0002_f618;
	const RET_08_VA: u32 = 0x8002_f3c7;
	const RET_08_PA: usize = 0x0002_f3c7;
	const RET_0C_OP: [u8; 3] = [0xc2, 0x0c, 0x00];
	const RET_08_OP: [u8; 3] = [0xc2, 0x08, 0x00];

	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed
	}

	pub fn sync(&mut self, ram: &mut [u8], active: bool) -> bool {
		if !active {
			if self.suppressed && self.located && Self::HIDE_FN_PA + 4 <= ram.len() {
				ram[Self::MOVE_FN_PA..Self::MOVE_FN_PA + 4].copy_from_slice(&self.orig_move_fn.to_le_bytes());
				ram[Self::HIDE_FN_PA..Self::HIDE_FN_PA + 4].copy_from_slice(&self.orig_hide_fn.to_le_bytes());
				ram[Self::DELAY_PA] = self.orig_delay;
				ram[Self::SPEED_PA..Self::SPEED_PA + 2].copy_from_slice(&self.orig_speed.to_le_bytes());
				ram[Self::REDRAW_FLAG_PA..Self::REDRAW_FLAG_PA + 4].copy_from_slice(&1u32.to_le_bytes());
				self.suppressed = false;
			}
			return false;
		}
		if self.failed {
			return false;
		}
		if !self.located {
			if Self::REDRAW_FLAG_PA + 4 > ram.len()
				|| &ram[Self::SIG_PA..Self::SIG_PA + Self::SIG_BYTES.len()] != Self::SIG_BYTES
				|| ram[Self::RET_0C_PA..Self::RET_0C_PA + 3] != Self::RET_0C_OP
				|| ram[Self::RET_08_PA..Self::RET_08_PA + 3] != Self::RET_08_OP
			{
				self.failed = true;
				return false;
			}
			let move_fn = u32::from_le_bytes(ram[Self::MOVE_FN_PA..Self::MOVE_FN_PA + 4].try_into().unwrap());
			let hide_fn = u32::from_le_bytes(ram[Self::HIDE_FN_PA..Self::HIDE_FN_PA + 4].try_into().unwrap());
			if move_fn < 0x8000_0000 || hide_fn < 0x8000_0000 {
				self.failed = true;
				return false;
			}
			self.orig_move_fn = move_fn;
			self.orig_hide_fn = hide_fn;
			self.orig_delay = ram[Self::DELAY_PA];
			self.orig_speed = u16::from_le_bytes(ram[Self::SPEED_PA..Self::SPEED_PA + 2].try_into().unwrap());
			self.located = true;
		}
		ram[Self::MOVE_FN_PA..Self::MOVE_FN_PA + 4].copy_from_slice(&Self::RET_0C_VA.to_le_bytes());
		ram[Self::HIDE_FN_PA..Self::HIDE_FN_PA + 4].copy_from_slice(&Self::RET_08_VA.to_le_bytes());
		ram[Self::DELAY_PA] = 0;
		ram[Self::SPEED_PA..Self::SPEED_PA + 2].copy_from_slice(&1u16.to_le_bytes());
		self.suppressed = true;
		true
	}
}

/// Suppresses FreeGEM's SDVESA 800x600x256 software cursor (`CS=20BC`, `DS=29B2`) with 3-byte
/// reversible patches: RET at `draw_cur` (`20BC:5331`) and `undraw_cur` (`20BC:5455`), and NOP
/// over the premature `STI` (`20BC:44CA`) inside the INT 15h C2h PS/2 callback so back-to-back
/// packets are not dropped while the busy flag (`29B2:04D9`) is set.
#[derive(Default)]
pub struct FreeGemCursorSuppressor {
	orig_draw: u8,
	orig_undraw: u8,
	orig_sti: u8,
	located: bool,
	suppressed: bool,
	failed: bool,
	dirty_code_writes: Vec<(u64, usize)>,
}

impl FreeGemCursorSuppressor {
	const ZYXG_SIG_PA: usize = 0x20CAA;
	const ZYXG_SIG: &[u8; 4] = b"zyxg";
	const DRAW_CUR_PA: usize = 0x25EF1;
	const DRAW_PROLOGUE: [u8; 16] = [
		0xc7, 0x06, 0x3b, 0x06, 0x10, 0x00, 0xc7, 0x06,
		0x43, 0x06, 0x10, 0x00, 0xc7, 0x06, 0x49, 0x06,
	];
	const UNDRAW_CUR_PA: usize = 0x26015;
	const UNDRAW_PROLOGUE: [u8; 16] = [
		0x2e, 0xff, 0x36, 0x46, 0x7e, 0xa1, 0x41, 0x06,
		0x2e, 0xa3, 0x46, 0x7e, 0xe8, 0x75, 0xe7, 0x8b,
	];
	const PS2_STI_SIG_PA: usize = 0x2507E;
	const PS2_STI_SIG: [u8; 13] = [
		0xf6, 0x06, 0xd9, 0x04, 0x01, 0x75, 0x39, 0xc6,
		0x06, 0xd9, 0x04, 0x01, 0xfb,
	];
	const PS2_STI_PA: usize = 0x2508A;

	pub fn reset(&mut self) {
		*self = Self::default();
	}

	pub fn is_suppressed(&self) -> bool {
		self.suppressed
	}

	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		std::mem::take(&mut self.dirty_code_writes)
	}

	pub fn sync(&mut self, ram: &mut [u8], active: bool) -> bool {
		if !active {
			if self.suppressed && self.located && Self::UNDRAW_CUR_PA + 16 <= ram.len() {
				if ram[Self::DRAW_CUR_PA] == 0xC3 {
					ram[Self::DRAW_CUR_PA] = self.orig_draw;
					self.dirty_code_writes.push((Self::DRAW_CUR_PA as u64, 1));
				}
				if ram[Self::UNDRAW_CUR_PA] == 0xC3 {
					ram[Self::UNDRAW_CUR_PA] = self.orig_undraw;
					self.dirty_code_writes.push((Self::UNDRAW_CUR_PA as u64, 1));
				}
				if ram[Self::PS2_STI_PA] == 0x90 {
					ram[Self::PS2_STI_PA] = self.orig_sti;
					self.dirty_code_writes.push((Self::PS2_STI_PA as u64, 1));
				}
				self.suppressed = false;
			}
			return false;
		}
		if self.failed {
			return false;
		}
		if !self.located {
			if Self::UNDRAW_CUR_PA + 16 > ram.len()
				|| &ram[Self::ZYXG_SIG_PA..Self::ZYXG_SIG_PA + 4] != Self::ZYXG_SIG
				|| ram[Self::DRAW_CUR_PA + 1..Self::DRAW_CUR_PA + 16] != Self::DRAW_PROLOGUE[1..]
				|| (ram[Self::DRAW_CUR_PA] != Self::DRAW_PROLOGUE[0] && ram[Self::DRAW_CUR_PA] != 0xC3)
				|| ram[Self::UNDRAW_CUR_PA + 1..Self::UNDRAW_CUR_PA + 16] != Self::UNDRAW_PROLOGUE[1..]
				|| (ram[Self::UNDRAW_CUR_PA] != Self::UNDRAW_PROLOGUE[0] && ram[Self::UNDRAW_CUR_PA] != 0xC3)
				|| ram[Self::PS2_STI_SIG_PA..Self::PS2_STI_SIG_PA + 12] != Self::PS2_STI_SIG[..12]
				|| (ram[Self::PS2_STI_PA] != Self::PS2_STI_SIG[12] && ram[Self::PS2_STI_PA] != 0x90)
			{
				self.failed = true;
				return false;
			}
			self.orig_draw = Self::DRAW_PROLOGUE[0];
			self.orig_undraw = Self::UNDRAW_PROLOGUE[0];
			self.orig_sti = Self::PS2_STI_SIG[12];
			self.located = true;
		}
		if ram[Self::DRAW_CUR_PA] != 0xC3 {
			ram[Self::DRAW_CUR_PA] = 0xC3;
			self.dirty_code_writes.push((Self::DRAW_CUR_PA as u64, 1));
		}
		if ram[Self::UNDRAW_CUR_PA] != 0xC3 {
			ram[Self::UNDRAW_CUR_PA] = 0xC3;
			self.dirty_code_writes.push((Self::UNDRAW_CUR_PA as u64, 1));
		}
		if ram[Self::PS2_STI_PA] != 0x90 {
			ram[Self::PS2_STI_PA] = 0x90;
			self.dirty_code_writes.push((Self::PS2_STI_PA as u64, 1));
		}
		self.suppressed = true;
		true
	}
}

/// Unified Rust Mouse & Cursor Suppression Engine owned by `Machine`.
#[derive(Default)]
pub struct MouseEngine {
	pub router: MouseRouter,
	pub modern_cursor: ModernCursorSuppressor,
	pub nt_logical_cursor: NtLogicalCursorSuppressor,
	pub winnt35_cursor: WinNt35CursorSuppressor,
	pub wince_gpe_cursor: WinCeGpeCursorSuppressor,
	pub reactos_cursor: ReactOsCursorSuppressor,
	pub kolibri_cursor: KolibriCursorSuppressor,
	pub freegem_cursor: FreeGemCursorSuppressor,
	pub winnt31_cursor: WinNt31VgaCursorSuppressor,
	pub legacy_cursor: LegacyCursorSuppressor,
	pub win16_cursor: Win16GuestCursorState,
	pub skip_nt_cursor_scan: bool,
	last_modern_shape: Option<ModernCursorShape>,
	cursor_bitmap_seq: u64,
	last_cursor_bitmap: Option<(u32, u32, i32, i32, Vec<u8>)>,
}

impl MouseEngine {
	pub fn set_skip_nt_cursor_scan(&mut self, skip: bool) {
		self.skip_nt_cursor_scan = skip;
	}

	pub fn reset(&mut self) {
		self.router.reset();
		self.modern_cursor.reset();
		self.nt_logical_cursor.reset();
		self.winnt35_cursor.reset();
		self.wince_gpe_cursor.reset();
		self.reactos_cursor.reset();
		self.kolibri_cursor.reset();
		self.freegem_cursor.reset();
		self.winnt31_cursor.reset();
		self.legacy_cursor.reset();
		self.win16_cursor.reset();
		self.last_modern_shape = None;
		self.cursor_bitmap_seq = 0;
		self.last_cursor_bitmap = None;
	}

	fn current_cursor_bitmap_raw<'a>(&'a self, hw_cursor: Option<&'a HwCursor>) -> Option<(u32, u32, i32, i32, &'a [u8])> {
		// 1. Hardware SVGA cursor when visible with non-empty RGBA.
		if let Some(hc) = hw_cursor {
			if hc.visible && hc.width > 0 && hc.height > 0 {
				if let Some(rgba) = hc.rgba.as_deref() {
					let needed = (hc.width as usize).saturating_mul(hc.height as usize).saturating_mul(4);
					if !rgba.is_empty() && rgba.len() >= needed {
						return Some((hc.width, hc.height, hc.hot_x, hc.hot_y, &rgba[..needed]));
					}
				}
			}
		}
		// 2. Win16 decoded CURSORSHAPE.
		if let Some(img) = self.win16_cursor.active_image() {
			if img.width > 0 && img.height > 0 && !img.rgba.is_empty() {
				return Some((img.width as u32, img.height as u32, img.hot_x as i32, img.hot_y as i32, img.rgba.as_slice()));
			}
		}
		// 3. NT4 / Win2k / WinXP 32-bit decoded cursor bitmap.
		if let Some(img) = self.nt_logical_cursor.active_cursor_image() {
			if img.0 > 0 && img.1 > 0 && !img.4.is_empty() {
				return Some(img);
			}
		}
		// 3b. NT 3.51 csrss.exe winsrv.dll decoded cursor bitmap.
		if let Some(img) = self.winnt35_cursor.active_cursor_image() {
			if img.0 > 0 && img.1 > 0 && !img.4.is_empty() {
				return Some(img);
			}
		}
		// 4. XP x64 / Vista / Win7 / 8.1 / 10 / 11 decoded cursor bitmap.
		if let Some(img) = self.modern_cursor.active_cursor_image() {
			if img.0 > 0 && img.1 > 0 && !img.4.is_empty() {
				return Some(img);
			}
		}
		None
	}

	/// Updates the monotonic `cursor_bitmap_seq` only when the decoded bitmap actually changes.
	pub fn sync_cursor_bitmap_seq(&mut self, hw_cursor: Option<&HwCursor>) {
		let next = self
			.current_cursor_bitmap_raw(hw_cursor)
			.map(|(w, h, hx, hy, rgba)| {
				let changed = match self.last_cursor_bitmap.as_ref() {
					Some((pw, ph, phx, phy, prgba)) => {
						*pw != w || *ph != h || *phx != hx || *phy != hy || prgba.as_slice() != rgba
					}
					None => true,
				};
				changed.then(|| (w, h, hx, hy, rgba.to_vec()))
			})
			.flatten();
		if let Some(new_bm) = next {
			self.cursor_bitmap_seq = self.cursor_bitmap_seq.wrapping_add(1);
			self.last_cursor_bitmap = Some(new_bm);
		}
	}

	/// Returns the active live guest cursor bitmap in straight-alpha RGBA with hotspot and monotonic `seq`.
	pub fn active_cursor_bitmap(&self, hw_cursor: Option<&HwCursor>) -> Option<GuestCursorBitmap> {
		let (w, h, hx, hy, rgba) = self.current_cursor_bitmap_raw(hw_cursor)?;
		let changed = match self.last_cursor_bitmap.as_ref() {
			Some((pw, ph, phx, phy, prgba)) => {
				*pw != w || *ph != h || *phx != hx || *phy != hy || prgba.as_slice() != rgba
			}
			None => true,
		};
		let seq = if changed {
			self.cursor_bitmap_seq.wrapping_add(1)
		} else {
			self.cursor_bitmap_seq
		};
		Some(GuestCursorBitmap {
			width: w,
			height: h,
			hot_x: hx,
			hot_y: hy,
			rgba: rgba.to_vec(),
			seq,
		})
	}

	pub fn host_dom_cursor_active(&self) -> bool {
		self.router.host_dom_cursor_active
	}

	/// Returns true when any guest cursor suppressor (Win16/9x, NT4/2k/XP, NT 3.51,
	/// modern Vista+/XP-x64, or legacy queue level) has actively blanked or hidden
	/// the guest software cursor.
	pub fn is_guest_cursor_suppressed(&self) -> bool {
		self.win16_cursor.is_blanked()
			|| self.nt_logical_cursor.is_suppressed()
			|| self.winnt35_cursor.is_suppressed()
			|| self.wince_gpe_cursor.is_suppressed()
			|| self.reactos_cursor.is_suppressed()
			|| self.kolibri_cursor.is_suppressed()
			|| self.freegem_cursor.is_suppressed()
			|| self.winnt31_cursor.is_suppressed()
			|| self.modern_cursor.is_suppressed()
			|| self.legacy_cursor.is_suppressed()
	}

	/// Drains guest physical code ranges `(pa, len)` modified by live `DISPLAY.DRV` patches,
	/// trampolines, restores, and zeroing so callers can forward them to `Hw::note_code_write`.
	pub fn take_dirty_code_writes(&mut self) -> Vec<(u64, usize)> {
		let mut out = self.win16_cursor.take_dirty_code_writes();
		out.extend(self.wince_gpe_cursor.take_dirty_code_writes());
		out.extend(self.reactos_cursor.take_dirty_code_writes());
		out.extend(self.freegem_cursor.take_dirty_code_writes());
		out.extend(self.winnt31_cursor.take_dirty_code_writes());
		out
	}

	/// Toggles host DOM cursor ownership and immediately propagates suppression/restore to SVGA
	/// and any already-blanked modern/legacy/Win16 guest cursor state across full `Ram`
	/// (including `ChunkedRam` pages at `PA >= 128 MiB` on `wasm32`).
	pub fn set_host_dom_cursor_active_ram(&mut self, active: bool, svga: &mut Svga, ram: &mut Ram, root: Option<&Root>) {
		self.router.host_dom_cursor_active = active;
		svga.set_host_dom_cursor_active(active);
		if self.modern_cursor.is_located() {
			self.modern_cursor.sync_suppression_mem(ram, active);
		}
		let is_modern_nt61 = root.is_some_and(|r| matches!(r.era, crate::guest_windows::Era::Nt61));
		// Use full low_ram_end() rather than flat slice len so >= 1024 MiB NT 6.x / XP x64 guests skip legacy scans.
		let skip_legacy_nt_scan = is_modern_nt61 || ram.byte_len() >= 1024 * 1024 * 1024;
		let flat: &mut [u8] = &mut *ram;
		if !active {
			self.nt_logical_cursor.sync(flat, root, 0, false, false);
			self.winnt35_cursor.sync(flat, 0, false);
			self.wince_gpe_cursor.sync(flat, false);
			self.reactos_cursor.sync(flat, false);
			self.kolibri_cursor.sync(flat, false);
			self.freegem_cursor.sync(flat, false);
			self.winnt31_cursor.sync(flat, false);
		} else if self.router.wince_mode() {
			self.wince_gpe_cursor.sync(flat, true);
		} else {
			self.reactos_cursor.sync(flat, true);
			self.kolibri_cursor.sync(flat, true);
			self.freegem_cursor.sync(flat, true);
			self.winnt31_cursor.sync(flat, true);
		}
		self.legacy_cursor.sync(flat, root, active && !skip_legacy_nt_scan);
		if !active {
			self.win16_cursor.restore_win16_cursors(flat);
		}
	}

	/// Toggles host DOM cursor ownership and immediately propagates suppression/restore to SVGA
	/// and any already-blanked modern/legacy/Win16 guest cursor state.
	pub fn set_host_dom_cursor_active(&mut self, active: bool, svga: &mut Svga, ram: &mut [u8], root: Option<&Root>) {
		self.router.host_dom_cursor_active = active;
		svga.set_host_dom_cursor_active(active);
		if self.modern_cursor.is_located() {
			self.modern_cursor.sync_suppression(ram, active);
		}
		let is_modern_nt61 = root.is_some_and(|r| matches!(r.era, crate::guest_windows::Era::Nt61));
		let skip_legacy_nt_scan = is_modern_nt61 || ram.len() >= 1024 * 1024 * 1024;
		if !active {
			self.nt_logical_cursor.sync(ram, root, 0, false, false);
			self.winnt35_cursor.sync(ram, 0, false);
			self.wince_gpe_cursor.sync(ram, false);
			self.reactos_cursor.sync(ram, false);
			self.kolibri_cursor.sync(ram, false);
			self.freegem_cursor.sync(ram, false);
			self.winnt31_cursor.sync(ram, false);
		} else if self.router.wince_mode() {
			self.wince_gpe_cursor.sync(ram, true);
		} else {
			self.reactos_cursor.sync(ram, true);
			self.kolibri_cursor.sync(ram, true);
			self.freegem_cursor.sync(ram, true);
			self.winnt31_cursor.sync(ram, true);
		}
		self.legacy_cursor.sync(ram, root, active && !skip_legacy_nt_scan);
		if !active {
			self.win16_cursor.restore_win16_cursors(ram);
		}
	}

	/// Neutralizes `DISPLAY.DRV` cursor drawing for Win16/Win9x without modifying `USER.EXE` RAM.
	pub fn sync_win16_display_cursor(
		&mut self,
		ram: &mut [u8],
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
	) -> bool {
		let active = self.router.host_dom_cursor_active;
		self.win16_cursor.sync_display_drv_only(ram, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, active)
	}

	/// Same as `sync_win16_display_cursor`, reading page tables and LDT above the flat `wasm32` slice.
	pub fn sync_win16_display_cursor_ram(
		&mut self,
		ram: &mut crate::ram::Ram,
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
	) -> bool {
		let active = self.router.host_dom_cursor_active;
		let (flat, high) = ram.split_flat_and_high_mut();
		self.win16_cursor.sync_display_drv_only_split(flat, high, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, active)
	}

	/// Polls real-mode Win16 cursor blanking/restoration (Windows 1.01 / 2.03 / 3.0) according to
	/// `host_dom_cursor_active`.
	pub fn poll_win16_real_mode_cursor(&mut self, ram: &mut [u8], pt_cursor_pa: usize) -> Option<Win16CursorReadResult> {
		let active = self.router.host_dom_cursor_active;
		if !active {
			self.win16_cursor.restore_win16_cursors(ram);
		}
		let res = self.win16_cursor.read_real_mode(ram, pt_cursor_pa, active);
		if let Some(ref r) = res {
			self.win16_cursor.last_image = Some(r.image.clone());
			self.sync_cursor_bitmap_seq(None);
		}
		res
	}

	/// Polls protected-mode Win16/Win9x cursor blanking/restoration (Windows 3.1 / 95 / 98 / ME)
	/// according to `host_dom_cursor_active`.
	pub fn poll_win16_protected_cursor(
		&mut self,
		ram: &mut [u8],
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
	) -> Option<Win16CursorReadResult> {
		let active = self.router.host_dom_cursor_active;
		if !active {
			self.win16_cursor.restore_win16_cursors(ram);
		}
		let res = self.win16_cursor.read_protected_mode(ram, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, active);
		if let Some(ref r) = res {
			self.win16_cursor.last_image = Some(r.image.clone());
			self.sync_cursor_bitmap_seq(None);
		}
		res
	}

	/// Same as `poll_win16_protected_cursor`, reading page tables and LDT above the flat `wasm32` slice.
	pub fn poll_win16_protected_cursor_ram(
		&mut self,
		ram: &mut crate::ram::Ram,
		pt_cursor_pa: usize,
		ldtr_base: u32,
		cr0: u32,
		cr3: u32,
		cr4: u32,
	) -> Option<Win16CursorReadResult> {
		let active = self.router.host_dom_cursor_active;
		let (flat, high) = ram.split_flat_and_high_mut();
		if !active {
			self.win16_cursor.restore_win16_cursors(flat);
		}
		let res = self.win16_cursor.read_protected_mode_split(flat, high, pt_cursor_pa, ldtr_base, cr0, cr3, cr4, active);
		if let Some(ref r) = res {
			self.win16_cursor.last_image = Some(r.image.clone());
			self.sync_cursor_bitmap_seq(None);
		}
		res
	}

	/// Polls guest cursor suppression (modern CURSOR+ACON blanking, NT4/2k/XP bitmap blanking, and legacy queue hiding).
	pub fn poll_cursor_suppression(&mut self, ram: &mut [u8], root: Option<&Root>) -> Option<ModernCursorShape> {
		self.poll_cursor_suppression_with_cpu(ram, root, 0, false)
	}

	/// Polls guest cursor suppression across full `Ram` (including `ChunkedRam` pages at `PA >= 128 MiB` on `wasm32`).
	pub fn poll_cursor_suppression_ram(
		&mut self,
		ram: &mut Ram,
		root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<ModernCursorShape> {
		let active = self.router.host_dom_cursor_active;
		// Signature-guarded O(1) suppressors run before skip_nt_cursor_scan so NT 3.1
		// vga.dll suppression stays active when full NT4/2k/XP/modern RAM scans are disabled.
		if self.router.wince_mode() {
			self.wince_gpe_cursor.sync(&mut *ram, active);
			return None;
		}
		if self.winnt31_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.kolibri_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.freegem_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.skip_nt_cursor_scan {
			return None;
		}
		let pos = self.router.last_pos();
		let is_legacy_era = root.is_some_and(|r| {
			matches!(
				r.era,
				crate::guest_windows::Era::Win16 | crate::guest_windows::Era::Win9x
			)
		}) || self.win16_cursor.is_blanked();
		let is_modern_nt61 = root.is_some_and(|r| matches!(r.era, crate::guest_windows::Era::Nt61));
		// Use full low_ram_end() rather than flat slice len so >= 1024 MiB NT 6.x / XP x64 guests skip legacy scans.
		let skip_legacy_nt_scan = is_modern_nt61 || ram.byte_len() >= 1024 * 1024 * 1024;
		if !is_legacy_era && !skip_legacy_nt_scan && !self.winnt35_cursor.is_suppressed() {
			self.nt_logical_cursor.sync(&mut *ram, root, cpu_cr3, cpu_pae, active);
		}
		if root.is_none()
			&& !is_legacy_era
			&& !skip_legacy_nt_scan
			&& !self.nt_logical_cursor.is_suppressed()
			&& !self.modern_cursor.is_located()
		{
			self.winnt35_cursor.sync(&mut *ram, cpu_cr3, active);
		}
		let shape = if is_legacy_era || self.winnt35_cursor.is_suppressed() {
			None
		} else if self.nt_logical_cursor.is_suppressed() {
			self.nt_logical_cursor.active_cursor_shape(&*ram)
		} else {
			self.modern_cursor.read_mem(ram, pos, active)
		};
		if shape.is_some() {
			self.last_modern_shape = shape;
		}
		self.legacy_cursor.sync(
			&mut *ram,
			root,
			active && !skip_legacy_nt_scan && !self.nt_logical_cursor.is_suppressed() && !self.winnt35_cursor.is_suppressed(),
		);
		self.sync_cursor_bitmap_seq(None);
		shape
	}

	/// Polls guest cursor suppression with CPU paging context (`cr3`, `pae`) for NT4/2k/XP bitmap blanking.
	pub fn poll_cursor_suppression_with_cpu(
		&mut self,
		ram: &mut [u8],
		root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<ModernCursorShape> {
		let active = self.router.host_dom_cursor_active;
		// Signature-guarded O(1) suppressors run before skip_nt_cursor_scan so NT 3.1
		// vga.dll suppression stays active when full NT4/2k/XP/modern RAM scans are disabled.
		if self.router.wince_mode() {
			self.wince_gpe_cursor.sync(ram, active);
			return None;
		}
		if self.winnt31_cursor.sync(ram, active) {
			return None;
		}
		if self.kolibri_cursor.sync(ram, active) {
			return None;
		}
		if self.freegem_cursor.sync(ram, active) {
			return None;
		}
		if self.skip_nt_cursor_scan {
			return None;
		}
		let pos = self.router.last_pos();
		let is_legacy_era = root.is_some_and(|r| {
			matches!(
				r.era,
				crate::guest_windows::Era::Win16 | crate::guest_windows::Era::Win9x
			)
		}) || self.win16_cursor.is_blanked();
		let is_modern_nt61 = root.is_some_and(|r| matches!(r.era, crate::guest_windows::Era::Nt61));
		// NT 6.x and XP x64 presets run >= 1024 MiB RAM (legacy NT 3.5/4.0/2k/XP run <= 512 MiB);
		// skip full-RAM legacy gasyscur/NT3.5 scans on >= 1024 MiB snapshots so Vista/Win7/8.1/10/11
		// go straight to ModernCursorSuppressor on tick 0.
		let skip_legacy_nt_scan = is_modern_nt61 || ram.len() >= 1024 * 1024 * 1024;
		if !is_legacy_era && !skip_legacy_nt_scan && !self.winnt35_cursor.is_suppressed() {
			self.nt_logical_cursor.sync(ram, root, cpu_cr3, cpu_pae, active);
		}
		if root.is_none()
			&& !is_legacy_era
			&& !skip_legacy_nt_scan
			&& !self.nt_logical_cursor.is_suppressed()
			&& !self.modern_cursor.is_located()
		{
			self.winnt35_cursor.sync(ram, cpu_cr3, active);
		}
		let shape = if is_legacy_era || self.winnt35_cursor.is_suppressed() {
			None
		} else if self.nt_logical_cursor.is_suppressed() {
			self.nt_logical_cursor.active_cursor_shape(ram)
		} else {
			self.modern_cursor.read(ram, pos, active)
		};
		if shape.is_some() {
			self.last_modern_shape = shape;
		}
		// When NtLogicalCursorSuppressor has blanked gasyscur and cleared gpcurPhysCurrent = 0,
		// keep iCursorLevel >= 0 so win32k's zzzUpdateCursorImage sees pcurNew != 0 and calls
		// GreSetPointer to flush any cached vga.dll / framebuf.dll pointer shape.
		self.legacy_cursor.sync(
			ram,
			root,
			active && !skip_legacy_nt_scan && !self.nt_logical_cursor.is_suppressed() && !self.winnt35_cursor.is_suppressed(),
		);
		self.sync_cursor_bitmap_seq(None);
		shape
	}

	/// Synchronously activates guest cursor suppression on snapshot restore (tick 0) so the
	/// guest never paints a software pointer or I-beam into the framebuffer.
	pub fn suppress_cursors_immediately(&mut self, ram: &mut [u8], root: Option<&Root>) -> Option<ModernCursorShape> {
		self.suppress_cursors_immediately_with_cpu(ram, root, 0, false)
	}

	/// Synchronously activates guest cursor suppression across full `Ram` (including `ChunkedRam`
	/// pages at `PA >= 128 MiB` on `wasm32`) on snapshot restore (tick 0).
	pub fn suppress_cursors_immediately_ram(
		&mut self,
		ram: &mut Ram,
		root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<ModernCursorShape> {
		let active = self.router.host_dom_cursor_active;
		// Signature-guarded O(1) suppressors run before skip_nt_cursor_scan so KVM/headless
		// restores with legacy_root_scan_enabled=false still patch NT 3.1 vga.dll.
		if self.router.wince_mode() {
			self.wince_gpe_cursor.sync(&mut *ram, active);
			return None;
		}
		if self.reactos_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.winnt31_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.kolibri_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.freegem_cursor.sync(&mut *ram, active) {
			return None;
		}
		if self.skip_nt_cursor_scan {
			return None;
		}
		let pos = self.router.last_pos();
		let is_legacy_era = root.is_some_and(|r| {
			matches!(
				r.era,
				crate::guest_windows::Era::Win16 | crate::guest_windows::Era::Win9x
			)
		}) || self.win16_cursor.is_blanked();
		let is_modern_nt61 = root.is_some_and(|r| matches!(r.era, crate::guest_windows::Era::Nt61));
		// Use full low_ram_end() rather than flat slice len so >= 1024 MiB NT 6.x / XP x64 guests skip legacy scans.
		let skip_legacy_nt_scan = is_modern_nt61 || ram.byte_len() >= 1024 * 1024 * 1024;
		if !is_legacy_era && !skip_legacy_nt_scan && !self.winnt35_cursor.is_suppressed() {
			self.nt_logical_cursor.sync(&mut *ram, root, cpu_cr3, cpu_pae, active);
		}
		if root.is_none()
			&& !is_legacy_era
			&& !skip_legacy_nt_scan
			&& !self.nt_logical_cursor.is_suppressed()
			&& !self.modern_cursor.is_located()
		{
			self.winnt35_cursor.sync(&mut *ram, cpu_cr3, active);
		}
		let shape = if is_legacy_era || self.winnt35_cursor.is_suppressed() {
			None
		} else if self.nt_logical_cursor.is_suppressed() {
			self.nt_logical_cursor.active_cursor_shape(&*ram)
		} else {
			self.modern_cursor.suppress_immediately_mem(ram, pos, active)
		};
		if shape.is_some() {
			self.last_modern_shape = shape;
		}
		self.legacy_cursor.sync(
			&mut *ram,
			root,
			active && !skip_legacy_nt_scan && !self.nt_logical_cursor.is_suppressed() && !self.winnt35_cursor.is_suppressed(),
		);
		self.sync_cursor_bitmap_seq(None);
		shape
	}

	/// Synchronously activates guest cursor suppression on snapshot restore (tick 0) with CPU paging context.
	pub fn suppress_cursors_immediately_with_cpu(
		&mut self,
		ram: &mut [u8],
		root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<ModernCursorShape> {
		let active = self.router.host_dom_cursor_active;
		// Signature-guarded O(1) suppressors run before skip_nt_cursor_scan so KVM/headless
		// restores with legacy_root_scan_enabled=false still patch NT 3.1 vga.dll.
		if self.router.wince_mode() {
			self.wince_gpe_cursor.sync(ram, active);
			return None;
		}
		if self.reactos_cursor.sync(ram, active) {
			return None;
		}
		if self.winnt31_cursor.sync(ram, active) {
			return None;
		}
		if self.kolibri_cursor.sync(ram, active) {
			return None;
		}
		if self.freegem_cursor.sync(ram, active) {
			return None;
		}
		if self.skip_nt_cursor_scan {
			return None;
		}
		let pos = self.router.last_pos();
		let is_legacy_era = root.is_some_and(|r| {
			matches!(
				r.era,
				crate::guest_windows::Era::Win16 | crate::guest_windows::Era::Win9x
			)
		}) || self.win16_cursor.is_blanked();
		let is_modern_nt61 = root.is_some_and(|r| matches!(r.era, crate::guest_windows::Era::Nt61));
		// NT 6.x and XP x64 presets run >= 1024 MiB RAM (legacy NT 3.5/4.0/2k/XP run <= 512 MiB);
		// skip full-RAM legacy gasyscur/NT3.5 scans on >= 1024 MiB snapshots so Vista/tiny7
		// go straight to ModernCursorSuppressor on tick 0.
		let skip_legacy_nt_scan = is_modern_nt61 || ram.len() >= 1024 * 1024 * 1024;
		// Always try NtLogicalCursorSuppressor before ModernCursorSuppressor when root is not
		// Nt61 so <= 512 MiB XP/NT4 restores with root=None still blank gasyscur bitmaps.
		if !is_legacy_era && !skip_legacy_nt_scan && !self.winnt35_cursor.is_suppressed() {
			self.nt_logical_cursor.sync(ram, root, cpu_cr3, cpu_pae, active);
		}
		if root.is_none()
			&& !is_legacy_era
			&& !skip_legacy_nt_scan
			&& !self.nt_logical_cursor.is_suppressed()
			&& !self.modern_cursor.is_located()
		{
			self.winnt35_cursor.sync(ram, cpu_cr3, active);
		}
		let shape = if is_legacy_era || self.winnt35_cursor.is_suppressed() {
			None
		} else if self.nt_logical_cursor.is_suppressed() {
			self.nt_logical_cursor.active_cursor_shape(ram)
		} else {
			self.modern_cursor.suppress_immediately(ram, pos, active)
		};
		if shape.is_some() {
			self.last_modern_shape = shape;
		}
		self.legacy_cursor.sync(
			ram,
			root,
			active && !skip_legacy_nt_scan && !self.nt_logical_cursor.is_suppressed() && !self.winnt35_cursor.is_suppressed(),
		);
		self.sync_cursor_bitmap_seq(None);
		shape
	}

	pub fn last_modern_shape(&self) -> Option<ModernCursorShape> {
		self.last_modern_shape
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::svga::DISPI_ENABLED;

	fn make_test_hw() -> (Vec<u8>, IrqSink, Chipset, Svga, SerialMouse, InPortMouse, UsbTablet, VBoxVmmDev, Bios, Win32kHle) {
		let ram = vec![0u8; 2 * 1024 * 1024];
		let irq = IrqSink::default();
		let chip = Chipset::new(ram.len());
		let mut svga = Svga::new(4 * 1024 * 1024);
		svga.xres = 800;
		svga.yres = 600;
		svga.virt_width = 800;
		svga.bpp = 32;
		svga.enable = DISPI_ENABLED | 0x40;
		let serial_mouse = SerialMouse::default();
		let inport_mouse = InPortMouse::default();
		let usb_tablet = UsbTablet::default();
		let vmm_dev = VBoxVmmDev::default();
		let bios = Bios::default();
		let win32k = Win32kHle::default();
		(ram, irq, chip, svga, serial_mouse, inport_mouse, usb_tablet, vmm_dev, bios, win32k)
	}

	fn enable_serial_mouse(serial: &mut SerialMouse, ram: &mut [u8], irq: &mut IrqSink) {
		let mut ctx = DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns: 0 };
		serial.out8(&mut ctx, 0x3F8 + 4, 0x0B); // DTR + RTS + OUT2
		serial.out8(&mut ctx, 0x3F8 + 1, 0x01); // IER RDA enable
		// Drain the 'M' identification byte
		let id = serial.in8(&mut ctx, 0x3F8);
		assert_eq!(id, 0x4D);
	}

	#[test]
	fn windows_1_0_serial_mouse_receives_relative_deltas_from_abs_moves() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		enable_serial_mouse(&mut serial, &mut ram, &mut irq);
		irq.events.clear();

		let mut engine = MouseEngine::default();
		// First move homes to top-left and moves to (100, 50)
		let tr1 = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, 100.0, 50.0, 0)
		};
		assert_eq!(tr1, MouseTransport::SerialMouse);
		assert!(serial.has_pending_packet(), "COM1 SerialMouse should queue packets for Win 1.0");
		assert_eq!(chip.kbd_queue_len().1, 0, "PS/2 AUX must NOT receive packets when SerialMouse owns input");

		// Drain homing + first move packets, then verify fractional subpixel motion accumulates
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			while serial.has_pending_packet() {
				serial.in8(&mut ctx, 0x3F8);
			}
		}

		// Two 0.6 px moves should accumulate into a 1 px delta without losing motion
		for x in [100.6, 101.2] {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, x, 50.0, 1);
		}
		assert!(serial.has_pending_packet());
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		let b0 = serial.in8(&mut ctx, 0x3F8);
		let b1 = serial.in8(&mut ctx, 0x3F8);
		let b2 = serial.in8(&mut ctx, 0x3F8);
		assert_eq!(b0 & 0x60, 0x60, "sync bit + left button pressed");
		assert_eq!(b1, 0);
		assert_eq!(b2, 0);
	}

	#[test]
	fn single_device_routing_never_double_injects() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		// Enable BOTH SerialMouse AND PS/2 AUX, plus VBoxVmmDev!
		enable_serial_mouse(&mut serial, &mut ram, &mut irq);
		// Enable PS/2 aux reporting via 8042 command 0xA8 (enable aux) + 0xD4 + 0xF4
		chip.out8(0x64, 0xA8);
		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xF4);
		// Drain ACK byte from 8042
		let _ = chip.in8(0x60);
		assert!(chip.aux_reporting());

		// Activate VBoxVmmDev absolute mouse
		vmm.mouse_features = 1;
		vmm.guest_filter_mask = EVENT_MOUSE_POSITION_CHANGED;

		let mut engine = MouseEngine::default();
		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, 400.0, 300.0, 0)
		};
		// VBoxVmmDev wins over PS/2 and SerialMouse
		assert_eq!(tr, MouseTransport::VBoxVmmDev);
		assert!(vmm.mouse_x > 32000 && vmm.mouse_x < 33500);
		assert!(vmm.mouse_y > 32000 && vmm.mouse_y < 33500);
		assert_eq!(chip.kbd_queue_len().1, 0, "PS/2 must NOT receive movement when VBoxVmmDev is active");
		assert!(!serial.has_pending_packet(), "SerialMouse must NOT receive movement when VBoxVmmDev is active");

		// Disable VBoxVmmDev -> PS/2 AUX wins over SerialMouse
		vmm.mouse_features = 0;
		vmm.guest_filter_mask = 0;
		let tr2 = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, 410.0, 305.0, 0)
		};
		assert_eq!(tr2, MouseTransport::Ps2Aux);
		assert!(chip.kbd_queue_len().1 > 0, "PS/2 AUX should receive packet");
		assert!(!serial.has_pending_packet(), "SerialMouse must NOT receive packet when PS/2 AUX is active");
	}

	#[test]
	fn usb_tablet_absolute_delivery_beats_ps2_and_serial() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		enable_serial_mouse(&mut serial, &mut ram, &mut irq);
		chip.set_aux_state(true, true, Some(true));
		// Mark USB tablet active via snapshot import (running + port1 enabled + configured)
		usb.import(&serde_json::json!({
			"usbCmd": 1,
			"usbSts": 0,
			"portSc1": 0x0085,
			"configuration": 1,
			"devAddress": 1,
		}));
		assert!(usb.is_active());

		let mut engine = MouseEngine::default();
		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, 600.0, 450.0, 1)
		};
		assert_eq!(tr, MouseTransport::UsbTablet);
		let report = usb.report_bytes();
		assert_eq!(report[0], 1, "left button bit set in HID tablet report");
		let rx = u16::from_le_bytes([report[1], report[2]]) as i32;
		let ry = u16::from_le_bytes([report[3], report[4]]) as i32;
		assert_eq!(rx, crate::usb_tablet::scale_to_tablet_coord(600.0, 800.0));
		assert_eq!(ry, crate::usb_tablet::scale_to_tablet_coord(450.0, 600.0));
		assert_eq!(chip.kbd_queue_len().1, 0, "PS/2 must NOT receive movement when USB tablet is active");
		assert!(!serial.has_pending_packet(), "SerialMouse must NOT receive movement when USB tablet is active");
	}

	#[test]
	fn svga_hw_cursor_suppressed_when_host_dom_cursor_active() {
		let mut svga = Svga::new(4 * 1024 * 1024);
		svga.xres = 64;
		svga.yres = 64;
		svga.virt_width = 64;
		svga.bpp = 32;
		svga.enable = DISPI_ENABLED | 0x40;
		// Solid red 4x4 hardware cursor at (10, 10)
		let mut rgba = vec![0u8; 4 * 4 * 4];
		for px in rgba.chunks_exact_mut(4) {
			px.copy_from_slice(&[0xFF, 0x00, 0x00, 0xFF]);
		}
		svga.set_hw_cursor(true, 4, 4, 0, 0, Some(rgba));
		svga.move_hw_cursor(10, 10);

		// Default: host_dom_cursor_active == true -> hw cursor must NOT be drawn into framebuffer
		assert!(svga.is_host_dom_cursor_active());
		let mut out = Vec::new();
		svga.render(&mut out);
		assert_eq!(out[10 * 64 + 10], 0xFF00_0000, "hw cursor must be suppressed while host DOM cursor is active");
		assert!(svga.hw_cursor.visible, "hw_cursor metadata stays visible for host DOM cursor");

		// Switch to raw capture (host_dom_cursor_active == false) -> hw cursor renders into framebuffer
		svga.set_host_dom_cursor_active(false);
		svga.render(&mut out);
		assert_eq!(out[10 * 64 + 10], 0xFF00_00FF, "hw cursor must render in raw capture mode");

		// Switch back to host DOM cursor -> hw cursor disappears cleanly with no artifact
		svga.set_host_dom_cursor_active(true);
		svga.render(&mut out);
		assert_eq!(out[10 * 64 + 10], 0xFF00_0000, "hw cursor must disappear cleanly when host DOM cursor resumes");
	}

	#[test]
	fn modern_cursor_blanking_and_reversible_restore() {
		// Build a minimal 32-bit paged RAM image with:
		// - Page 1 (0x1000): Page Directory (P32)
		// - Page 2 (0x2000): Page Table mapping VA 0xA000_3000 -> PA 0x3000 (CURSOR),
		//                    VA 0xA000_4000 -> PA 0x4000 (mask bits), VA 0xA000_5000 -> PA 0x5000 (color bits)
		// - Page 3 (0x3000): Win10 x86 CURSOR object for OCR_NORMAL (32512)
		// - Page 4 (0x4000): mask bitmap pixels (64 bytes)
		// - Page 5 (0x5000): color bitmap pixels (64 bytes)
		// - Page 6 (0x6000): two SURFACE headers for hbmMask & hbmColor
		// - Page 7 (0x7000): gpcurPhysCurrent + gpcurLogCurrent pair + nearby (x, y) position
		let mut ram = vec![0u8; 16 * 4096];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let cur_pa = 0x3000usize;
		let cur_va = 0xA000_3000u32;
		let mask_pa = 0x4000usize;
		let mask_va = 0xA000_4000u32;
		let color_pa = 0x5000usize;
		let color_va = 0xA000_5000u32;
		let surf_pa = 0x6000usize;
		let pair_pa = 0x7000usize;

		// PDE for VA 0xA000_0000 (index 0x280) -> pt_pa | Present
		w32_ram(&mut ram, (pd_pa >> 2) + ((cur_va >> 22) & 0x3FF) as usize, (pt_pa as u32) | 1);
		// PTEs for pages 3, 4, 5
		w32_ram(&mut ram, (pt_pa >> 2) + ((cur_va >> 12) & 0x3FF) as usize, (cur_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((mask_va >> 12) & 0x3FF) as usize, (mask_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((color_va >> 12) & 0x3FF) as usize, (color_pa as u32) | 1);

		// CURSOR object at cur_pa (strName.Buffer at +0x20 => word index cur_pa/4 + 8)
		let hbm_mask = (GDI_TYPE_BITMAP << 16) | 0x0001;
		let hbm_color = (GDI_TYPE_BITMAP << 16) | 0x0002;
		let wi = (cur_pa + 0x20) >> 2;
		w32_ram(&mut ram, wi - 2, cur_va); // self pointer
		w32_ram(&mut ram, wi, OCR_FIRST); // 32512 (arrow)
		w32_ram(&mut ram, wi + 1, (RT_CURSOR << 16) | 0xC001); // atomModName | RT_CURSOR << 16
		w32_ram(&mut ram, wi + 3, 0); // flags (not ACON)
		w32_ram(&mut ram, wi + 5, hbm_mask);
		w32_ram(&mut ram, wi + 6, hbm_color);

		// Fill mask and color bitmaps with recognizable non-blank patterns
		ram[mask_pa..mask_pa + 64].fill(0x55);
		ram[color_pa..color_pa + 64].fill(0xAA);

		// SURFACE header for hbm_mask at surf_pa (x86: h at +0, h2 at +5 dwords, cx/cy/cj/pvBits at +8/+9/+10/+11)
		let s1 = surf_pa >> 2;
		w32_ram(&mut ram, s1, hbm_mask);
		w32_ram(&mut ram, s1 + 5, hbm_mask);
		w32_ram(&mut ram, s1 + 8, 16); // cx
		w32_ram(&mut ram, s1 + 9, 32); // cy = 2*cx (double-height AND+XOR mask)
		w32_ram(&mut ram, s1 + 10, 64); // cj
		w32_ram(&mut ram, s1 + 11, mask_va);

		// SURFACE header for hbm_color at surf_pa + 0x100
		let s2 = (surf_pa + 0x100) >> 2;
		w32_ram(&mut ram, s2, hbm_color);
		w32_ram(&mut ram, s2 + 5, hbm_color);
		w32_ram(&mut ram, s2 + 8, 16);
		w32_ram(&mut ram, s2 + 9, 16);
		w32_ram(&mut ram, s2 + 10, 64);
		w32_ram(&mut ram, s2 + 11, color_va);

		// gpcurPhysCurrent + gpcurLogCurrent pair at pair_pa, plus cursor pos (123, 456) nearby
		let pi = pair_pa >> 2;
		w32_ram(&mut ram, pi, cur_va);
		w32_ram(&mut ram, pi + 1, cur_va);
		w32_ram(&mut ram, pi + 6, 123);
		w32_ram(&mut ram, pi + 7, 456);

		let mut sup = ModernCursorSuppressor::default();
		// Step through object scan -> pair confirmation -> surface blanking
		let mut shape = None;
		for _ in 0..6 {
			shape = sup.read(&mut ram, Some((123, 456)), true);
		}
		assert_eq!(shape, Some(ModernCursorShape { resource_id: OCR_FIRST, name: Some("arrow"), hidden: false, animated: false }));
		assert!(sup.is_suppressed());
		assert!(sup.blanked_chunk_count() >= 3);
		// Double-height mask: upper half 0xFF (transparent AND), lower half 0x00 (zero XOR)
		assert!(ram[mask_pa..mask_pa + 32].iter().all(|&b| b == 0xFF));
		assert!(ram[mask_pa + 32..mask_pa + 64].iter().all(|&b| b == 0x00));
		// Color bitmap: all 0x00
		assert!(ram[color_pa..color_pa + 64].iter().all(|&b| b == 0x00));
		// gpcurPhysCurrent cleared to force re-upload, gpcurLogCurrent preserved
		assert_eq!(r32_ram(&ram, pi), 0);
		assert_eq!(r32_ram(&ram, pi + 1), cur_va);

		// Enter raw capture (host_dom_cursor_active = false) -> original bytes restored!
		sup.read(&mut ram, Some((123, 456)), false);
		assert!(!sup.is_suppressed());
		assert!(ram[mask_pa..mask_pa + 64].iter().all(|&b| b == 0x55));
		assert!(ram[color_pa..color_pa + 64].iter().all(|&b| b == 0xAA));

		// Exit raw capture (host_dom_cursor_active = true) -> blanked again!
		sup.read(&mut ram, Some((123, 456)), true);
		assert!(sup.is_suppressed());
		assert!(ram[mask_pa..mask_pa + 32].iter().all(|&b| b == 0xFF));
		assert!(ram[mask_pa + 32..mask_pa + 64].iter().all(|&b| b == 0x00));
		assert!(ram[color_pa..color_pa + 64].iter().all(|&b| b == 0x00));
	}

	#[test]
	fn modern_cursor_arrow_to_ibeam_and_custom_monochrome_and_xor_blanking() {
		let mut ram = vec![0u8; 24 * 4096];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let arrow_pa = 0x3000usize;
		let arrow_va = 0xA000_3000u32;
		let arrow_mask_pa = 0x4000usize;
		let arrow_mask_va = 0xA000_4000u32;
		let ibeam_pa = 0x5000usize;
		let ibeam_va = 0xA000_5000u32;
		let ibeam_mask_pa = 0x6000usize;
		let ibeam_mask_va = 0xA000_6000u32;
		let custom_pa = 0x8000usize;
		let custom_va = 0xA000_8000u32;
		let custom_mask_pa = 0x9000usize;
		let custom_mask_va = 0xA000_9000u32;
		let surf_pa = 0xA000usize;
		let pair_pa = 0xB000usize;

		// Map arrow, ibeam CURSORs + arrow mask; leave ibeam_mask_va initially UNMAPPED (demand-paged)!
		w32_ram(&mut ram, (pd_pa >> 2) + ((arrow_va >> 22) & 0x3FF) as usize, (pt_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((arrow_va >> 12) & 0x3FF) as usize, (arrow_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((arrow_mask_va >> 12) & 0x3FF) as usize, (arrow_mask_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((ibeam_va >> 12) & 0x3FF) as usize, (ibeam_pa as u32) | 1);

		let h_arrow_mask = (GDI_TYPE_BITMAP << 16) | 0x0001;
		let h_ibeam_mask = (GDI_TYPE_BITMAP << 16) | 0x0002;
		let h_custom_mask = (GDI_TYPE_BITMAP << 16) | 0x0003;

		// Arrow CURSOR (32512)
		let aw = (arrow_pa + 0x20) >> 2;
		w32_ram(&mut ram, aw - 2, arrow_va);
		w32_ram(&mut ram, aw, OCR_FIRST);
		w32_ram(&mut ram, aw + 1, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, aw + 5, h_arrow_mask);

		// IDC_IBEAM CURSOR (32513): monochrome (hbm_color == 0) with non-square 16x64 mask (AND + XOR halves)
		let iw = (ibeam_pa + 0x20) >> 2;
		w32_ram(&mut ram, iw - 2, ibeam_va);
		w32_ram(&mut ram, iw, 32513);
		w32_ram(&mut ram, iw + 1, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, iw + 5, h_ibeam_mask);

		ram[arrow_mask_pa..arrow_mask_pa + 64].fill(0x33);
		// Classic monochrome XOR-inverting I-beam: AND = 0xFF (transparent bg), XOR = 0x18 (inverted stem)
		ram[ibeam_mask_pa..ibeam_mask_pa + 64].fill(0xFF);
		ram[ibeam_mask_pa + 64..ibeam_mask_pa + 128].fill(0x18);

		// SURFACE for arrow_mask (16x32, cj=64)
		let s1 = surf_pa >> 2;
		w32_ram(&mut ram, s1, h_arrow_mask);
		w32_ram(&mut ram, s1 + 5, h_arrow_mask);
		w32_ram(&mut ram, s1 + 8, 16);
		w32_ram(&mut ram, s1 + 9, 32);
		w32_ram(&mut ram, s1 + 10, 64);
		w32_ram(&mut ram, s1 + 11, arrow_mask_va);

		// SURFACE for ibeam_mask (16x64 non-square double-height mono mask, cj=128)
		let s2 = (surf_pa + 0x100) >> 2;
		w32_ram(&mut ram, s2, h_ibeam_mask);
		w32_ram(&mut ram, s2 + 5, h_ibeam_mask);
		w32_ram(&mut ram, s2 + 8, 16);
		w32_ram(&mut ram, s2 + 9, 64);
		w32_ram(&mut ram, s2 + 10, 128);
		w32_ram(&mut ram, s2 + 11, ibeam_mask_va);

		// gpcur pair initially on Arrow
		let pi = pair_pa >> 2;
		w32_ram(&mut ram, pi, arrow_va);
		w32_ram(&mut ram, pi + 1, arrow_va);
		w32_ram(&mut ram, pi + 6, 200);
		w32_ram(&mut ram, pi + 7, 150);

		let mut sup = ModernCursorSuppressor::default();
		for _ in 0..6 {
			sup.read(&mut ram, Some((200, 150)), true);
		}
		assert!(sup.is_suppressed());
		// Arrow is blanked, but ibeam_mask_va was NOT mapped yet so ibeam XOR mask is still 0x18!
		assert!(ram[ibeam_mask_pa + 64..ibeam_mask_pa + 128].iter().all(|&b| b == 0x18));

		// User hovers over a text box: Windows faults in ibeam_mask_va and switches gpcurLogCurrent -> ibeam_va!
		w32_ram(&mut ram, (pt_pa >> 2) + ((ibeam_mask_va >> 12) & 0x3FF) as usize, (ibeam_mask_pa as u32) | 1);
		w32_ram(&mut ram, pi, ibeam_va);
		w32_ram(&mut ram, pi + 1, ibeam_va);

		let shape = sup.read(&mut ram, Some((200, 150)), true);
		assert_eq!(shape, Some(ModernCursorShape { resource_id: 32513, name: Some("ibeam"), hidden: false, animated: false }));
		// Monochrome non-square IDC_IBEAM AND half = 0xFF, XOR half = 0x00, gpcurPhysCurrent cleared!
		assert!(ram[ibeam_mask_pa..ibeam_mask_pa + 64].iter().all(|&b| b == 0xFF));
		assert!(ram[ibeam_mask_pa + 64..ibeam_mask_pa + 128].iter().all(|&b| b == 0x00));
		assert_eq!(r32_ram(&ram, pi), 0);

		// Now an app creates a custom monochrome I-beam CURSOR + SURFACE dynamically (not in boot scan!)
		w32_ram(&mut ram, (pt_pa >> 2) + ((custom_va >> 12) & 0x3FF) as usize, (custom_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((custom_mask_va >> 12) & 0x3FF) as usize, (custom_mask_pa as u32) | 1);
		let cw = (custom_pa + 0x20) >> 2;
		w32_ram(&mut ram, cw - 2, custom_va); // self pointer, no OCR_ id
		w32_ram(&mut ram, cw + 5, h_custom_mask);
		ram[custom_mask_pa..custom_mask_pa + 32].fill(0xFF);
		ram[custom_mask_pa + 32..custom_mask_pa + 64].fill(0x24);
		let s3 = (surf_pa + 0x200) >> 2;
		w32_ram(&mut ram, s3, h_custom_mask);
		w32_ram(&mut ram, s3 + 5, h_custom_mask);
		w32_ram(&mut ram, s3 + 8, 16);
		w32_ram(&mut ram, s3 + 9, 32);
		w32_ram(&mut ram, s3 + 10, 64);
		w32_ram(&mut ram, s3 + 11, custom_mask_va);

		w32_ram(&mut ram, pi, custom_va);
		w32_ram(&mut ram, pi + 1, custom_va);
		for _ in 0..3 {
			sup.read(&mut ram, Some((200, 150)), true);
		}
		assert!(ram[custom_mask_pa..custom_mask_pa + 32].iter().all(|&b| b == 0xFF));
		assert!(ram[custom_mask_pa + 32..custom_mask_pa + 64].iter().all(|&b| b == 0x00));
		assert_eq!(r32_ram(&ram, pi), 0);

		// Pointer Lock restore brings back exact original AND+XOR bytes for all three cursors!
		sup.read(&mut ram, Some((200, 150)), false);
		assert!(ram[arrow_mask_pa..arrow_mask_pa + 64].iter().all(|&b| b == 0x33));
		assert!(ram[ibeam_mask_pa..ibeam_mask_pa + 64].iter().all(|&b| b == 0xFF));
		assert!(ram[ibeam_mask_pa + 64..ibeam_mask_pa + 128].iter().all(|&b| b == 0x18));
		assert!(ram[custom_mask_pa..custom_mask_pa + 32].iter().all(|&b| b == 0xFF));
		assert!(ram[custom_mask_pa + 32..custom_mask_pa + 64].iter().all(|&b| b == 0x24));
	}

	#[test]
	fn legacy_cursor_suppressor_hides_and_restores_queue_level() {
		let mut ram = vec![0u8; 4096];
		let phys = 0x100usize;
		ram[phys..phys + 4].copy_from_slice(&0i32.to_le_bytes());
		let mut legacy = LegacyCursorSuppressor::default();
		assert!(legacy.suppress_level_at(&mut ram, phys));
		assert!(legacy.is_suppressed());
		assert_eq!(i32::from_le_bytes(ram[phys..phys + 4].try_into().unwrap()), -1);

		// Restore on raw capture
		let restored = legacy.sync(&mut ram, None, false);
		assert_eq!(restored, 1);
		assert!(!legacy.is_suppressed());
		assert_eq!(i32::from_le_bytes(ram[phys..phys + 4].try_into().unwrap()), 0);
	}

	#[test]
	fn ps2_move_abs_splits_deltas_into_unaccelerated_steps() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		let mut engine = MouseEngine::default();
		engine.router.set_last_pos(100.0, 100.0);

		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, 111.0, 93.0, 1)
		};
		assert_eq!(tr, MouseTransport::Ps2Aux);

		// Drain 3-byte PS/2 packets and verify every step is within MAX_UNACCEL_MOUSE_STEP and sums to (+11, +7 Y-up).
		let mut sum_x = 0i32;
		let mut sum_y = 0i32;
		let mut packets = 0usize;
		let mut last_btn = 0u8;
		while chip.kbd_queue_len().1 >= 3 {
			let b0 = chip.in8(0x60);
			let b1 = chip.in8(0x60);
			let b2 = chip.in8(0x60);
			let dx = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
			let dy = if (b0 & 0x20) != 0 { (b2 as i32) - 256 } else { b2 as i32 };
			assert!(dx.abs() <= 127, "dx {dx} exceeds signed 8-bit PS/2 limit");
			assert!(dy.abs() <= 127, "dy {dy} exceeds signed 8-bit PS/2 limit");
			sum_x += dx;
			sum_y += dy;
			last_btn = b0 & 7;
			packets += 1;
		}
		assert_eq!(packets, 1, "expected single signed 8-bit PS/2 packet, got {packets}");
		assert_eq!((sum_x, sum_y), (11, 7));
		assert_eq!(last_btn, 1, "button state must land on the final packet");
	}

	#[test]
	fn svga_hw_cursor_shape_change_invalidates_tile_hash_only_when_host_cursor_inactive() {
		let mut svga = Svga::new(4 * 1024 * 1024);
		svga.xres = 64;
		svga.yres = 64;
		svga.virt_width = 64;
		svga.bpp = 32;
		svga.enable = DISPI_ENABLED | 0x40;

		let red = vec![0xFF, 0x00, 0x00, 0xFF].repeat(16);
		let blue = vec![0x00, 0x00, 0xFF, 0xFF].repeat(16);
		svga.set_hw_cursor(true, 4, 4, 0, 0, Some(red));
		svga.move_hw_cursor(10, 10);

		// While host DOM cursor is active, tile hash must not include hw_cursor at all (single-cursor guarantee).
		assert!(svga.is_host_dom_cursor_active());
		let h_suppressed_1 = svga.rect_hash(0, 0, 64, 64);
		svga.set_hw_cursor(true, 4, 4, 0, 0, Some(blue.clone()));
		let h_suppressed_2 = svga.rect_hash(0, 0, 64, 64);
		assert_eq!(h_suppressed_1, h_suppressed_2);

		// When host DOM cursor is inactive (raw capture), changing shape at same position must change tile hash.
		svga.set_host_dom_cursor_active(false);
		let h_raw_1 = svga.rect_hash(0, 0, 64, 64);
		svga.set_hw_cursor(true, 4, 4, 0, 0, Some(blue));
		let h_raw_2 = svga.rect_hash(0, 0, 64, 64);
		assert_ne!(h_raw_1, h_raw_2);
	}

	#[test]
	fn ps2_move_abs_rehomes_on_resolution_change_and_keeps_full_vga_height() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.out8(0x64, 0xA8);
		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xF4);
		let _ = chip.in8(0x60);

		let mut engine = MouseEngine::default();
		// Initial move in 640x480 VGA graphics mode near the bottom (y=470, > 400).
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 640,
				screen_h: 480,
			};
			engine.router.move_abs(&mut targets, 300.0, 470.0, 0);
		}
		assert_eq!(engine.router.last_pos(), Some((300, 470)), "VGA 640x480 must not clamp Y to 400");
		while chip.kbd_queue_len().1 > 0 {
			let _ = chip.in8(0x60);
		}

		// Resolution switches to 1024x768 -> move_abs must re-home to (0, 0) then walk to (10, 12).
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 1024,
				screen_h: 768,
			};
			engine.router.move_abs(&mut targets, 10.0, 12.0, 0);
		}
		assert_eq!(engine.router.last_pos(), Some((10, 12)));
		let mut min_dx = 0i32;
		while chip.kbd_queue_len().1 >= 3 {
			let b0 = chip.in8(0x60);
			let b1 = chip.in8(0x60);
			let _b2 = chip.in8(0x60);
			let dx = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
			min_dx = min_dx.min(dx);
		}
		assert_eq!(min_dx, -127, "resolution change must emit clamped signed 8-bit corner-homing step, saw min_dx={min_dx}");
	}

	#[test]
	fn vmmdev_and_usb_tablet_coords_lock_1_to_1_across_all_windows_resolutions() {
		let resolutions = [(640u32, 350u32), (640, 480), (800, 600), (1024, 768), (1280, 720), (1920, 1080)];
		for (w, h) in resolutions {
			for &(x, y) in &[(0u32, 0u32), (w / 2, h / 2), (w - 1, h - 1)] {
				let vx = scale_to_vmmdev_coord(x as f64, w);
				let vy = scale_to_vmmdev_coord(y as f64, h);
				let back_x = ((vx as f64 * (w - 1) as f64) / 65535.0).round() as u32;
				let back_y = ((vy as f64 * (h - 1) as f64) / 65535.0).round() as u32;
				assert_eq!((back_x, back_y), (x, y), "VBoxVmmDev round-trip mismatch at {w}x{h} ({x},{y})");

				let tx = crate::usb_tablet::scale_to_tablet_coord(x as f64, w as f64);
				let ty = crate::usb_tablet::scale_to_tablet_coord(y as f64, h as f64);
				// Windows HID normalization: raw * 65535 / 32767 -> floor(norm * size / 65536)
				let norm_x = ((tx as u64 * 65535) / 32767) as u32;
				let norm_y = ((ty as u64 * 65535) / 32767) as u32;
				let win_x = ((norm_x as u64 * w as u64) / 65536) as u32;
				let win_y = ((norm_y as u64 * h as u64) / 65536) as u32;
				assert_eq!((win_x, win_y), (x, y), "USB Tablet round-trip mismatch at {w}x{h} ({x},{y})");
			}
		}
	}

	#[test]
	fn scrollbar_drag_preserves_held_button_and_wheel_delivers_signed_z_deltas() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		// Enable PS/2 AUX with IntelliMouse 4-byte wheel protocol (device_id = 3).
		chip.set_aux_state(true, true, Some(true));
		chip.set_aux_device_id(3);

		let mut engine = MouseEngine::default();
		engine.router.set_last_pos(790.0, 120.0);

		// Press left button on a scrollbar thumb at (790, 120) and drag down to (790, 160).
		for y in [120.0, 135.0, 160.0] {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			engine.router.move_abs(&mut targets, 790.0, y, 1);
		}
		let mut drag_packets = 0usize;
		while chip.kbd_queue_len().1 >= 4 {
			let b0 = chip.in8(0x60);
			let _b1 = chip.in8(0x60);
			let _b2 = chip.in8(0x60);
			let _b3 = chip.in8(0x60);
			assert_eq!(b0 & 1, 1, "left button must remain held throughout scrollbar drag");
			drag_packets += 1;
		}
		assert!(drag_packets >= 2, "expected drag micro-packets, got {drag_packets}");

		// Scroll down 2 notches, then up 1 notch, and verify signed Z bytes in 4-byte IntelliMouse packets.
		for notch in [2, -1] {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			assert!(engine.router.wheel(&mut targets, notch));
		}
		let mut z_vals = Vec::new();
		while chip.kbd_queue_len().1 >= 4 {
			let b0 = chip.in8(0x60);
			let _b1 = chip.in8(0x60);
			let _b2 = chip.in8(0x60);
			let b3 = chip.in8(0x60) as i8;
			assert_eq!(b0 & 1, 1, "wheel packet must preserve held button mask");
			z_vals.push(b3);
		}
		assert_eq!(z_vals, vec![2, -1], "PS/2 IntelliMouse wheel Z bytes must match signed notches");
	}

	#[test]
	fn ps2_move_abs_large_jump_splits_into_signed_8bit_packets_summing_exact() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		// Enable PS/2 AUX reporting without unmasked IRQ 12 (worst-case 48-byte aux buffer cap)
		// to verify large jumps never evict packets out of the 8042 queue.
		chip.set_aux_state(true, true, Some(true));
		let mut engine = MouseEngine::default();
		engine.router.set_last_pos(0.0, 0.0);

		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 1024,
				screen_h: 768,
			};
			engine.router.move_abs(&mut targets, 512.0, 384.0, 0)
		};
		assert_eq!(tr, MouseTransport::Ps2Aux);
		assert_eq!(engine.router.last_pos(), Some((512, 384)));

		// Drain 3-byte PS/2 packets: every packet must fit signed 8-bit (-127..=127)
		// and their screen-space sum (dx, -dy) must equal (512, 384) exactly.
		let mut sum_x = 0i32;
		let mut sum_y_screen = 0i32;
		let mut packets = 0usize;
		while chip.kbd_queue_len().1 >= 3 {
			let b0 = chip.in8(0x60);
			let b1 = chip.in8(0x60);
			let b2 = chip.in8(0x60);
			let dx = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
			let dy = if (b0 & 0x20) != 0 { (b2 as i32) - 256 } else { b2 as i32 };
			assert!((-127..=127).contains(&dx), "PS/2 packet dx={dx} outside -127..=127");
			assert!((-127..=127).contains(&dy), "PS/2 packet dy={dy} outside -127..=127");
			sum_x += dx;
			sum_y_screen += -dy;
			packets += 1;
		}
		assert_eq!(chip.kbd_queue_len().1, 0, "no trailing partial PS/2 packet bytes");
		assert!(packets > 1, "expected multi-packet PS/2 split, got {packets}");
		assert_eq!((sum_x, sum_y_screen), (512, 384));
	}

	#[test]
	fn move_abs_falls_back_to_ps2_when_aux_enabled_but_reporting_off_and_abs_inactive() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		// Matches winxp-x64 snapshot state: no win32k/vmmdev/vmmouse/usb_tablet, aux enabled
		// with reporting still false and IRQ12 unasserted in the 8042 command byte.
		win32k.enabled = false;
		chip.set_aux_state(true, false, Some(false));
		assert!(chip.aux_enabled());
		assert!(!chip.aux_reporting());
		assert!(!win32k.enabled);
		assert!(!vmmdev_mouse_active(&vmm));
		assert!(!usb.is_active());

		let mut engine = MouseEngine::default();
		engine.router.set_last_pos(320.0, 240.0);

		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 1280,
				screen_h: 720,
			};
			engine.router.move_abs_with_vmmouse(&mut targets, None, 20.0, 700.0, 1)
		};
		assert_eq!(tr, MouseTransport::Ps2Aux);
		assert!(chip.aux_reporting(), "PS/2 aux reporting must be enabled on fallback");
		assert_eq!(engine.router.active_transport(), MouseTransport::Ps2Aux);
		assert_eq!(engine.router.last_pos(), Some((20, 700)));

		let mut sum_x = 0i32;
		let mut sum_y_screen = 0i32;
		let mut last_btn = 0u8;
		while chip.kbd_queue_len().1 >= 3 {
			let b0 = chip.in8(0x60);
			let b1 = chip.in8(0x60);
			let b2 = chip.in8(0x60);
			let dx = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
			let dy = if (b0 & 0x20) != 0 { (b2 as i32) - 256 } else { b2 as i32 };
			assert!((-127..=127).contains(&dx), "PS/2 packet dx={dx} outside -127..=127");
			assert!((-127..=127).contains(&dy), "PS/2 packet dy={dy} outside -127..=127");
			sum_x += dx;
			sum_y_screen += -dy;
			last_btn = b0 & 7;
		}
		assert_eq!((sum_x, sum_y_screen), (-300, 460));
		assert_eq!(last_btn, 1);
	}

	#[test]
	fn first_call_click_without_hover_homes_and_moves_before_clicking() {
		// 1. Ps2Aux: first call with btn=1 must corner-home with btn=0, move to (150, 90) with btn=0, then click.
		{
			let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
			chip.set_aux_state(true, true, Some(true));
			let mut engine = MouseEngine::default();
			let tr = {
				let mut targets = MouseTargets {
					ram: &mut ram,
					irq: &mut irq,
					now_ns: 0,
					chip: &mut chip,
					svga: &mut svga,
					serial_mouse: &mut serial,
					inport_mouse: &mut inport,
					usb_tablet: &mut usb,
					vmm_dev: &mut vmm,
					bios: &mut bios,
					win32k: &mut win32k,
					screen_w: 800,
					screen_h: 600,
				};
				engine.router.move_abs(&mut targets, 150.0, 90.0, 1)
			};
			assert_eq!(tr, MouseTransport::Ps2Aux);
			assert_eq!(engine.router.last_pos(), Some((150, 90)));

			let mut pkts = Vec::new();
			while chip.kbd_queue_len().1 >= 3 {
				let b0 = chip.in8(0x60);
				let b1 = chip.in8(0x60);
				let b2 = chip.in8(0x60);
				let dx = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
				let dy = if (b0 & 0x20) != 0 { (b2 as i32) - 256 } else { b2 as i32 };
				pkts.push((dx, dy, b0 & 7));
			}
			assert!(pkts.len() >= 3, "expected homing, move, and click packets, got {}", pkts.len());
			// All packets before the final click packet must keep buttons == 0.
			for p in &pkts[..pkts.len() - 1] {
				assert_eq!(p.2, 0, "button must stay 0 while homing/moving to target");
			}
			// Positive-motion packets (after homing) must sum to (+150, -90 PS/2 Y-up).
			let move_sum = pkts
				.iter()
				.filter(|p| p.0 > 0 || p.1 < 0)
				.fold((0i32, 0i32), |acc, p| (acc.0 + p.0, acc.1 + p.1));
			assert_eq!(move_sum, (150, -90));
			assert_eq!(*pkts.last().unwrap(), (0, 0, 1));
		}

		// 2. SerialMouse: first call with btn=1 must corner-home with btn=0, move to (100, 50) with btn=0, then click.
		{
			let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
			enable_serial_mouse(&mut serial, &mut ram, &mut irq);
			let mut engine = MouseEngine::default();
			let tr = {
				let mut targets = MouseTargets {
					ram: &mut ram,
					irq: &mut irq,
					now_ns: 0,
					chip: &mut chip,
					svga: &mut svga,
					serial_mouse: &mut serial,
					inport_mouse: &mut inport,
					usb_tablet: &mut usb,
					vmm_dev: &mut vmm,
					bios: &mut bios,
					win32k: &mut win32k,
					screen_w: 800,
					screen_h: 600,
				};
				engine.router.move_abs(&mut targets, 100.0, 50.0, 1)
			};
			assert_eq!(tr, MouseTransport::SerialMouse);
			assert_eq!(engine.router.last_pos(), Some((100, 50)));

			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			let mut pkts = Vec::new();
			while serial.has_pending_packet() {
				let b0 = serial.in8(&mut ctx, 0x3F8);
				let b1 = serial.in8(&mut ctx, 0x3F8);
				let b2 = serial.in8(&mut ctx, 0x3F8);
				let dx = ((((b0 & 0x03) << 6) | (b1 & 0x3F)) as i8) as i32;
				let dy = ((((b0 & 0x0C) << 4) | (b2 & 0x3F)) as i8) as i32;
				let btn = ((b0 >> 5) & 1) | (((b0 >> 4) & 1) << 1);
				pkts.push((dx, dy, btn));
			}
			assert!(pkts.len() >= 3);
			for p in &pkts[..pkts.len() - 1] {
				assert_eq!(p.2, 0, "serial button must stay 0 while homing/moving");
			}
			let move_sum = pkts
				.iter()
				.filter(|p| p.0 > 0 || p.1 > 0)
				.fold((0i32, 0i32), |acc, p| (acc.0 + p.0, acc.1 + p.1));
			assert_eq!(move_sum, (100, 50));
			assert_eq!(*pkts.last().unwrap(), (0, 0, 1));
		}

		// 3. InPortMouse: first call with btn=1 must home, move to (100, 50), and assert btn=1.
		{
			let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
			{
				let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
				inport.out8(&mut ctx, 0x23C, 7);
				inport.out8(&mut ctx, 0x23D, 0x09); // mode: quad/data interrupt enable
			}
			let mut engine = MouseEngine::default();
			let tr = {
				let mut targets = MouseTargets {
					ram: &mut ram,
					irq: &mut irq,
					now_ns: 0,
					chip: &mut chip,
					svga: &mut svga,
					serial_mouse: &mut serial,
					inport_mouse: &mut inport,
					usb_tablet: &mut usb,
					vmm_dev: &mut vmm,
					bios: &mut bios,
					win32k: &mut win32k,
					screen_w: 800,
					screen_h: 600,
				};
				engine.router.move_abs(&mut targets, 100.0, 50.0, 1)
			};
			assert_eq!(tr, MouseTransport::InPortMouse);
			assert_eq!(engine.router.last_pos(), Some((100, 50)));
			let snap = inport.export();
			assert_eq!(snap["buttons"].as_u64(), Some(0), "homing sweep must not press button 1 early");
			assert_eq!(snap["homingActive"].as_bool(), Some(true));
			assert_eq!(snap["accumDx"].as_f64(), Some(-832.0));
			assert_eq!(snap["accumDy"].as_f64(), Some(-632.0));
			assert_eq!(snap["afterHome"], serde_json::json!([100.0, 50.0, 1]));
		}
	}

	#[test]
	fn vmmouse_routes_abs_coords_buttons_wheel_and_irq12_doorbell() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));

		let mut vmmouse = VmMouse::new();
		let mut regs = vibe_io::hid::VmportRegs {
			eax: vibe_io::hid::vmmouse::VMMOUSE_MAGIC,
			ebx: vibe_io::hid::vmmouse::VMMOUSE_SUBCMD_REQUEST_ABSOLUTE,
			ecx: vibe_io::hid::vmmouse::VMMOUSE_CMD_ABSPOINTER_COMMAND as u32,
			..Default::default()
		};
		assert!(vmmouse.handle_port_io(vibe_io::hid::vmmouse::VMPORT_PORT, &mut regs));
		assert!(vmmouse.is_absolute_active());

		let mut engine = MouseEngine::default();
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			let tr = engine.router.move_abs_with_vmmouse(&mut targets, Some(&mut vmmouse), 400.0, 300.0, 1);
			assert_eq!(tr, MouseTransport::VmMouse);
			assert!(engine.router.wheel_with_vmmouse(&mut targets, Some(&mut vmmouse), -2));
			let tr2 = engine.router.set_buttons_with_vmmouse(&mut targets, Some(&mut vmmouse), 0);
			assert_eq!(tr2, MouseTransport::VmMouse);
		}

		// 3 events * 4 words = 12 words in VMMouse queue.
		assert_eq!(vmmouse.queue_len(), 12);
		// Read first absolute packet: left button + scaled (400/799, 300/599).
		let mut data = vibe_io::hid::VmportRegs {
			eax: vibe_io::hid::vmmouse::VMMOUSE_MAGIC,
			ebx: 4,
			ecx: vibe_io::hid::vmmouse::VMMOUSE_CMD_ABSPOINTER_DATA as u32,
			..Default::default()
		};
		assert!(vmmouse.handle_backdoor(&mut data));
		assert_eq!(data.eax, vibe_io::hid::vmmouse::VMMOUSE_LEFT_BUTTON);
		assert_eq!(data.ebx, vibe_io::hid::scale_to_vmmouse_coord(400.0, 800) as u32);
		assert_eq!(data.ecx, vibe_io::hid::scale_to_vmmouse_coord(300.0, 600) as u32);
		assert_eq!(data.edx, 0);

		// Read wheel packet (relative packet with z = -2).
		data.eax = vibe_io::hid::vmmouse::VMMOUSE_MAGIC;
		data.ebx = 4;
		data.ecx = vibe_io::hid::vmmouse::VMMOUSE_CMD_ABSPOINTER_DATA as u32;
		assert!(vmmouse.handle_backdoor(&mut data));
		assert_eq!(data.eax, vibe_io::hid::vmmouse::VMMOUSE_RELATIVE_PACKET | vibe_io::hid::vmmouse::VMMOUSE_LEFT_BUTTON);
		assert_eq!(data.edx as i32, -2);

		// Read button release packet.
		data.eax = vibe_io::hid::vmmouse::VMMOUSE_MAGIC;
		data.ebx = 4;
		data.ecx = vibe_io::hid::vmmouse::VMMOUSE_CMD_ABSPOINTER_DATA as u32;
		assert!(vmmouse.handle_backdoor(&mut data));
		assert_eq!(data.eax, vibe_io::hid::vmmouse::VMMOUSE_RELATIVE_PACKET);

		// PS/2 AUX doorbell packets were queued for IRQ12 (3 packets * 3 bytes = 9 bytes).
		assert_eq!(chip.kbd_queue_len().1, 9);
		assert_ne!(chip.pic[1].irr & 0x10, 0, "IRQ12 must be raised for VMMouse doorbell");
	}

	#[test]
	fn vmmdev_wheel_falls_back_to_usb_tablet_when_ps2_wheel_unavailable() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		chip.set_aux_device_id(0);
		vmm.mouse_features = 1;
		// Enable USB HID tablet as active secondary wheel receiver.
		usb.import(&serde_json::json!({
			"usbCmd": 1,
			"usbSts": 0,
			"portSc1": 0x0080 | 0x0002 | 0x0004,
			"devAddress": 1,
			"configuration": 1,
		}));

		let mut engine = MouseEngine::default();
		engine.router.set_last_pos(320.0, 240.0);
		let mut targets = MouseTargets {
			ram: &mut ram,
			irq: &mut irq,
			now_ns: 0,
			chip: &mut chip,
			svga: &mut svga,
			serial_mouse: &mut serial,
			inport_mouse: &mut inport,
			usb_tablet: &mut usb,
			vmm_dev: &mut vmm,
			bios: &mut bios,
			win32k: &mut win32k,
			screen_w: 800,
			screen_h: 600,
		};
		assert!(engine.router.wheel_with_vmmouse(&mut targets, None, 2));
		// Must not corrupt 3-byte PS/2 stream when aux_device_id == 0, and must queue USB HID wheel (-2 up-axis).
		assert_eq!(chip.kbd_queue_len().1, 0);
		assert_eq!(usb.report_bytes()[5] as i8, -2);
	}

	fn write_win16_shape(ram: &mut [u8], pa: usize, hot_x: u16, hot_y: u16, cx: u16, cy: u16, wb: u16, planes: u8, bpp: u8, and_bytes: &[u8], xor_bytes: &[u8]) {
		ram[pa..pa + 2].copy_from_slice(&hot_x.to_le_bytes());
		ram[pa + 2..pa + 4].copy_from_slice(&hot_y.to_le_bytes());
		ram[pa + 4..pa + 6].copy_from_slice(&cx.to_le_bytes());
		ram[pa + 6..pa + 8].copy_from_slice(&cy.to_le_bytes());
		ram[pa + 8..pa + 10].copy_from_slice(&wb.to_le_bytes());
		ram[pa + 10] = planes;
		ram[pa + 11] = bpp;
		let mask_len = (wb as usize) * (cy as usize);
		ram[pa + 12..pa + 12 + mask_len].copy_from_slice(and_bytes);
		ram[pa + 12 + mask_len..pa + 12 + mask_len * 2].copy_from_slice(xor_bytes);
	}

	#[test]
	fn win16_real_mode_direct_segment_blank_and_restore() {
		let mut ram = vec![0u8; 0x100000];
		let pt_cursor_pa: usize = 0x12000;
		// Place cursor X = 19, Y = 40 at ptCursor
		ram[pt_cursor_pa..pt_cursor_pa + 2].copy_from_slice(&19u16.to_le_bytes());
		ram[pt_cursor_pa + 2..pt_cursor_pa + 4].copy_from_slice(&40u16.to_le_bytes());

		// Windows 1.01 offset 49611 holds segment 0x3000 -> PA 0x30000
		let h_cursor_pa = pt_cursor_pa + 49611;
		let shape_seg: u16 = 0x3000;
		let shape_pa = (shape_seg as usize) * 16;
		ram[h_cursor_pa..h_cursor_pa + 2].copy_from_slice(&shape_seg.to_le_bytes());

		// 16x16 Win1.01 cursor (planes=0, bpp=0, wb=2) with a visible arrow pixel at (0,0)
		let mut and_mask = vec![0xFFu8; 32];
		let mut xor_mask = vec![0x00u8; 32];
		and_mask[0] = 0x7F; // pixel (0,0) opaque black
		and_mask[2] = 0x3F;
		xor_mask[2] = 0x40; // pixel (1,1) opaque white
		write_win16_shape(&mut ram, shape_pa, 1, 0, 16, 16, 2, 0, 0, &and_mask, &xor_mask);

		let mut orig = Vec::with_capacity(64);
		orig.extend_from_slice(&and_mask);
		orig.extend_from_slice(&xor_mask);

		// Place DISPLAY.DRV live shifted cursor copy at 0x08000 with shift = (19 - 1) & 7 = 2
		let disp_pa = 0x08000usize;
		let shifted = build_display_drv_shifted_mask(&orig, 16, 2, 2);
		ram[disp_pa..disp_pa + shifted.len()].copy_from_slice(&shifted);

		let mut engine = MouseEngine::default();
		let mut svga = Svga::new(4 * 1024 * 1024);

		// First poll decodes real image and blanks both CURSORSHAPE and DISPLAY.DRV buffer.
		let res1 = engine.poll_win16_real_mode_cursor(&mut ram, pt_cursor_pa).expect("should find Win16 cursor");
		assert_eq!(res1.handle, shape_seg);
		assert_eq!(res1.shape_pa, shape_pa);
		assert_eq!(res1.image.width, 16);
		assert_eq!(res1.image.height, 16);
		assert_eq!(res1.image.rgba[3], 255, "pixel (0,0) should be opaque");
		assert!(is_win16_cursor_shape_blanked(&ram, shape_pa));
		assert!(engine.win16_cursor.is_blanked());
		// DISPLAY.DRV buffer must also be blanked (AND=0xFF, XOR=0x00)
		let disp_mask_len = 16 * 3;
		assert!(ram[disp_pa..disp_pa + disp_mask_len].iter().all(|&b| b == 0xFF));
		assert!(ram[disp_pa + disp_mask_len..disp_pa + disp_mask_len * 2].iter().all(|&b| b == 0x00));

		// Second poll returns the cached real image without re-decoding the blanked mask.
		let res2 = engine.poll_win16_real_mode_cursor(&mut ram, pt_cursor_pa).expect("cached Win16 cursor");
		assert_eq!(res2.image, res1.image);

		// Entering Pointer Lock (host_dom_cursor_active = false) restores both CURSORSHAPE and DISPLAY.DRV.
		engine.set_host_dom_cursor_active(false, &mut svga, &mut ram, None);
		assert!(!engine.win16_cursor.is_blanked());
		assert_eq!(&ram[shape_pa + 12..shape_pa + 12 + 32], &and_mask[..]);
		assert_eq!(&ram[shape_pa + 12 + 32..shape_pa + 12 + 64], &xor_mask[..]);
		assert_eq!(&ram[disp_pa..disp_pa + shifted.len()], &shifted[..]);
	}

	#[test]
	fn win95_protected_cursor_uses_user_data_offset_not_code_byte_pair() {
		assert_eq!(WIN16_CURSOR_OFFSETS[1], 3685);
		assert!(!WIN16_CURSOR_OFFSETS.contains(&-10526));

		let mut ram = vec![0u8; 0x20_0000];
		let ldtr_base: u32 = 0x10_0000;
		let pt_cursor_pa: usize = 0x2_0000;

		// Bogus handle 0x14e6 (IDC_UPARROW) at the old -10526 offset (which was E6 14 code in win95.vds.br)
		let bad_handle: u16 = 0x14E6;
		let bad_shape_pa: usize = 0x4_0000;
		let bad_desc = ldtr_base as usize + ((bad_handle | 1) & !7) as usize;
		ram[bad_desc..bad_desc + 2].copy_from_slice(&0x01FFu16.to_le_bytes());
		ram[bad_desc + 2] = (bad_shape_pa & 0xFF) as u8;
		ram[bad_desc + 3] = ((bad_shape_pa >> 8) & 0xFF) as u8;
		ram[bad_desc + 4] = ((bad_shape_pa >> 16) & 0xFF) as u8;
		ram[bad_desc + 5] = 0xF3;
		ram[bad_desc + 7] = ((bad_shape_pa >> 24) & 0xFF) as u8;
		ram[bad_shape_pa..bad_shape_pa + 2].copy_from_slice(&15u16.to_le_bytes());
		ram[bad_shape_pa + 2..bad_shape_pa + 4].copy_from_slice(&6u16.to_le_bytes());
		ram[bad_shape_pa + 4..bad_shape_pa + 6].copy_from_slice(&32u16.to_le_bytes());
		ram[bad_shape_pa + 6..bad_shape_pa + 8].copy_from_slice(&32u16.to_le_bytes());
		ram[bad_shape_pa + 8..bad_shape_pa + 10].copy_from_slice(&4u16.to_le_bytes());
		ram[bad_shape_pa + 10] = 1;
		ram[bad_shape_pa + 11] = 1;
		ram[pt_cursor_pa - 10526..pt_cursor_pa - 10526 + 2].copy_from_slice(&bad_handle.to_le_bytes());

		// Real Win95 arrow handle 0x1506 at odd offset +3685 in USER.EXE data segment
		let arrow_handle: u16 = 0x1506;
		let arrow_shape_pa: usize = 0x5_0000;
		let arrow_desc = ldtr_base as usize + ((arrow_handle | 1) & !7) as usize;
		ram[arrow_desc..arrow_desc + 2].copy_from_slice(&0x01FFu16.to_le_bytes());
		ram[arrow_desc + 2] = (arrow_shape_pa & 0xFF) as u8;
		ram[arrow_desc + 3] = ((arrow_shape_pa >> 8) & 0xFF) as u8;
		ram[arrow_desc + 4] = ((arrow_shape_pa >> 16) & 0xFF) as u8;
		ram[arrow_desc + 5] = 0xF3;
		ram[arrow_desc + 7] = ((arrow_shape_pa >> 24) & 0xFF) as u8;
		ram[arrow_shape_pa..arrow_shape_pa + 2].copy_from_slice(&0u16.to_le_bytes());
		ram[arrow_shape_pa + 2..arrow_shape_pa + 4].copy_from_slice(&0u16.to_le_bytes());
		ram[arrow_shape_pa + 4..arrow_shape_pa + 6].copy_from_slice(&32u16.to_le_bytes());
		ram[arrow_shape_pa + 6..arrow_shape_pa + 8].copy_from_slice(&32u16.to_le_bytes());
		ram[arrow_shape_pa + 8..arrow_shape_pa + 10].copy_from_slice(&4u16.to_le_bytes());
		ram[arrow_shape_pa + 10] = 1;
		ram[arrow_shape_pa + 11] = 1;
		ram[pt_cursor_pa + 3685..pt_cursor_pa + 3685 + 2].copy_from_slice(&arrow_handle.to_le_bytes());

		let mut state = Win16GuestCursorState::default();
		let res = state
			.read_protected_mode(&mut ram, pt_cursor_pa, ldtr_base, 0x1, 0, 0, false)
			.expect("should resolve Win95 arrow cursor at +3685");
		assert_eq!(res.handle, arrow_handle);
		assert_eq!(res.shape_pa, arrow_shape_pa);
		assert_eq!(res.image.hot_x, 0);
		assert_eq!(res.image.hot_y, 0);
	}

	#[test]
	fn win16_real_mode_kernel_handle_table_lookup() {
		let mut ram = vec![0u8; 0x100000];
		let pt_cursor_pa: usize = 0x10000;
		// Windows 3.0 offset 13687 holds a moveable KERNEL handle 0x0024
		let handle: u16 = 0x0024;
		ram[pt_cursor_pa + 13687..pt_cursor_pa + 13687 + 2].copy_from_slice(&handle.to_le_bytes());

		// KERNEL handle table at paragraph 0x04000: word at 0x04000 + 0x24 = segment 0x2500
		let ht_pa: usize = 0x04000;
		let block_seg: u16 = 0x2500;
		ram[ht_pa + (handle as usize)..ht_pa + (handle as usize) + 2].copy_from_slice(&block_seg.to_le_bytes());
		// Arena header at (block_seg - 1) * 16 has back-pointer to handle at +10
		let arena_pa = ((block_seg as usize) - 1) * 16;
		ram[arena_pa + 10..arena_pa + 12].copy_from_slice(&handle.to_le_bytes());

		// CURSORSHAPE at block_seg * 16 (Win 3.0 Planes=1, BitsPixel=1)
		let shape_pa = (block_seg as usize) * 16;
		let mut and_mask = vec![0xFFu8; 64];
		let xor_mask = vec![0x00u8; 64];
		and_mask[0] = 0x00;
		write_win16_shape(&mut ram, shape_pa, 0, 0, 16, 32, 2, 1, 1, &and_mask, &xor_mask);

		let mut state = Win16GuestCursorState::default();
		let res = state.read_real_mode(&mut ram, pt_cursor_pa, true).expect("should resolve handle table");
		assert_eq!(res.handle, handle);
		assert_eq!(res.shape_pa, shape_pa);
		assert!(is_win16_cursor_shape_blanked(&ram, shape_pa));

		let restored = state.restore_win16_cursors(&mut ram);
		assert_eq!(restored, 1);
		assert_eq!(&ram[shape_pa + 12..shape_pa + 12 + 64], &and_mask[..]);
	}

	#[test]
	fn modern_cursor_suppress_immediately_and_single_read_custom_ibeam() {
		let mut ram = vec![0u8; 24 * 4096];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let arrow_pa = 0x3000usize;
		let arrow_va = 0xA000_3000u32;
		let arrow_mask_pa = 0x4000usize;
		let arrow_mask_va = 0xA000_4000u32;
		let custom_pa = 0x8000usize;
		let custom_va = 0xA000_8000u32;
		let custom_mask_pa = 0x9000usize;
		let custom_mask_va = 0xA000_9000u32;
		let surf_pa = 0xA000usize;
		let pair_pa = 0xB000usize;

		w32_ram(&mut ram, (pd_pa >> 2) + ((arrow_va >> 22) & 0x3FF) as usize, (pt_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((arrow_va >> 12) & 0x3FF) as usize, (arrow_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((arrow_mask_va >> 12) & 0x3FF) as usize, (arrow_mask_pa as u32) | 1);

		let h_arrow_mask = (GDI_TYPE_BITMAP << 16) | 0x0001;
		let h_custom_mask = (GDI_TYPE_BITMAP << 16) | 0x0003;

		w32_ram(&mut ram, (arrow_pa + 0x18) >> 2, arrow_va);
		w32_ram(&mut ram, (arrow_pa + 0x20) >> 2, 32512);
		w32_ram(&mut ram, (arrow_pa + 0x24) >> 2, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, (arrow_pa + 0x34) >> 2, h_arrow_mask);
		ram[arrow_mask_pa..arrow_mask_pa + 64].fill(0x33);

		w32_ram(&mut ram, surf_pa >> 2, h_arrow_mask);
		w32_ram(&mut ram, (surf_pa + 20) >> 2, h_arrow_mask);
		w32_ram(&mut ram, (surf_pa + 32) >> 2, 16);
		w32_ram(&mut ram, (surf_pa + 36) >> 2, 32);
		w32_ram(&mut ram, (surf_pa + 40) >> 2, 64);
		w32_ram(&mut ram, (surf_pa + 44) >> 2, arrow_mask_va);

		w32_ram(&mut ram, pair_pa >> 2, arrow_va);
		w32_ram(&mut ram, (pair_pa + 4) >> 2, arrow_va);
		w32_ram(&mut ram, (pair_pa + 24) >> 2, 200);
		w32_ram(&mut ram, (pair_pa + 28) >> 2, 150);

		let mut sup = ModernCursorSuppressor::default();
		let shape = sup.suppress_immediately(&mut ram, Some((200, 150)), true);
		assert_eq!(shape.and_then(|s| s.name), Some("arrow"));
		assert!(sup.is_suppressed());
		assert!(ram[arrow_mask_pa..arrow_mask_pa + 32].iter().all(|&b| b == 0xFF));
		assert!(ram[arrow_mask_pa + 32..arrow_mask_pa + 64].iter().all(|&b| b == 0x00));

		// Transition to a newly created custom I-beam: blanked in a single read() call.
		w32_ram(&mut ram, (pt_pa >> 2) + ((custom_va >> 12) & 0x3FF) as usize, (custom_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((custom_mask_va >> 12) & 0x3FF) as usize, (custom_mask_pa as u32) | 1);
		w32_ram(&mut ram, (custom_pa + 0x18) >> 2, custom_va);
		w32_ram(&mut ram, (custom_pa + 0x34) >> 2, h_custom_mask);
		ram[custom_mask_pa..custom_mask_pa + 32].fill(0xFF);
		ram[custom_mask_pa + 32..custom_mask_pa + 64].fill(0x24);
		w32_ram(&mut ram, (surf_pa + 0x200) >> 2, h_custom_mask);
		w32_ram(&mut ram, (surf_pa + 0x200 + 20) >> 2, h_custom_mask);
		w32_ram(&mut ram, (surf_pa + 0x200 + 32) >> 2, 16);
		w32_ram(&mut ram, (surf_pa + 0x200 + 36) >> 2, 32);
		w32_ram(&mut ram, (surf_pa + 0x200 + 40) >> 2, 64);
		w32_ram(&mut ram, (surf_pa + 0x200 + 44) >> 2, custom_mask_va);

		w32_ram(&mut ram, pair_pa >> 2, custom_va);
		w32_ram(&mut ram, (pair_pa + 4) >> 2, custom_va);
		let _ = sup.read(&mut ram, Some((200, 150)), true);
		assert!(ram[custom_mask_pa..custom_mask_pa + 32].iter().all(|&b| b == 0xFF));
		assert!(ram[custom_mask_pa + 32..custom_mask_pa + 64].iter().all(|&b| b == 0x00));
	}

	#[test]
	fn winnt35_cursor_suppressor_blanks_and_restores_without_touching_icons_or_save() {
		let mut ram = vec![0u8; 128 * 1024];
		let write_u32 = |ram: &mut [u8], pa: usize, val: u32| {
			ram[pa..pa + 4].copy_from_slice(&val.to_le_bytes());
		};
		let write_bm64 = |ram: &mut [u8], base: usize, hsurf: u32, hdev: u32, and_fill: u8, xor_fill: u8| {
			// base is the location of cx=32, cy=64, cjBits=256; hsurf is at -0x1c, hdev at -0x08, bits at +0x54.
			write_u32(ram, base - 0x1c, hsurf);
			write_u32(ram, base - 0x08, hdev);
			write_u32(ram, base, 32);
			write_u32(ram, base + 4, 64);
			write_u32(ram, base + 8, 256);
			write_u32(ram, base + 12, 0x0025_0000 + base as u32 + 0x54);
			write_u32(ram, base + 16, 0x0025_0000 + base as u32 + 0x54);
			write_u32(ram, base + 20, 4);
			write_u32(ram, base + 24, 2);
			write_u32(ram, base + 28, 1);
			ram[base + 0x54..base + 0x54 + 128].fill(and_fill);
			ram[base + 0x54 + 128..base + 0x54 + 256].fill(xor_fill);
		};
		let write_cursor_obj = |ram: &mut [u8], base: usize, lpname: u32, hbm_mask: u32, hbm_color: u32| {
			// base is +0x28 of CURSOR struct (where cx=32, cy=64 live).
			write_u32(ram, base - 0x10, 3); // rt = RT_CURSOR
			write_u32(ram, base - 0x0c, 1); // flags
			write_u32(ram, base - 0x08, lpname);
			write_u32(ram, base, 32);
			write_u32(ram, base + 4, 64);
			write_u32(ram, base + 0x0c, hbm_mask);
			write_u32(ram, base + 0x10, hbm_color);
		};

		// 3 system monochrome cursors
		let cur_bases = [0x1040usize, 0x1400, 0x1800];
		let handles = [0x00bc_0414u32, 0x0068_0494, 0x0063_0494];
		for (idx, (&bm_base, &h)) in cur_bases.iter().zip(handles.iter()).enumerate() {
			write_bm64(&mut ram, bm_base, h, 0x0025_4f28, 0x3F, 0x40);
			write_cursor_obj(&mut ram, 0x3000 + idx * 0x80, 0x7F00 + idx as u32, h, 0);
		}
		// 1 color icon (hbmColor != 0): MUST NOT be blanked
		let icon_bm_base = 0x1c00usize;
		write_bm64(&mut ram, icon_bm_base, 0x0075_0394, 0x0025_4f28, 0xAA, 0x55);
		write_cursor_obj(&mut ram, 0x3300, 0x7F01, 0x0075_0394, 0x0076_0394);

		// SimPointer active surfaces: psoColor (0x00880094, crossing a 4 KiB page boundary into
		// non-contiguous physical page 0x0A000 via page table at 0x09000), psoMask (0x00890094),
		// and psoSave (0x008a0094).
		let pd_pa = 0x1_0000usize;
		let pt_pa = 0x9000usize;
		let sim_color_base = 0x4A50usize; // bits start at 0x4AA4 -> 0x55C bytes in page 0x4000, 0xAA4 bytes in page 0xA000
		let sim_color_va = 0x0026_7AA4u32;
		let sim_color_page1 = 0xA000usize;
		write_u32(&mut ram, pd_pa + ((sim_color_va >> 22) as usize) * 4, (pt_pa as u32) | 0x67);
		let pte_idx = ((sim_color_va >> 12) & 0x3FF) as usize;
		write_u32(&mut ram, pt_pa + pte_idx * 4, 0x4000 | 0x67);
		write_u32(&mut ram, pt_pa + (pte_idx + 1) * 4, (sim_color_page1 as u32) | 0x67);

		write_u32(&mut ram, sim_color_base - 0x1c, 0x0088_0094);
		write_u32(&mut ram, sim_color_base - 0x08, 0); // hdev == 0
		write_u32(&mut ram, sim_color_base, 32);
		write_u32(&mut ram, sim_color_base + 4, 32);
		write_u32(&mut ram, sim_color_base + 8, 4096);
		write_u32(&mut ram, sim_color_base + 12, sim_color_va);
		write_u32(&mut ram, sim_color_base + 16, sim_color_va);
		write_u32(&mut ram, sim_color_base + 20, 128);
		write_u32(&mut ram, sim_color_base + 28, 6);
		ram[sim_color_base + 0x54..0x5000].fill(0xCC);
		ram[sim_color_page1..sim_color_page1 + 0xAA4].fill(0xDD);
		// Unrelated adjacent physical page 0x5000 must NOT be touched!
		ram[0x5000..0x5100].fill(0xEE);

		let sim_mask_base = 0x6040usize;
		write_u32(&mut ram, sim_mask_base - 0x1c, 0x0089_0094);
		write_u32(&mut ram, sim_mask_base - 0x08, 0); // hdev == 0
		write_u32(&mut ram, sim_mask_base, 32);
		write_u32(&mut ram, sim_mask_base + 4, 32);
		write_u32(&mut ram, sim_mask_base + 8, 128);
		write_u32(&mut ram, sim_mask_base + 12, 0x0026_8b24);
		write_u32(&mut ram, sim_mask_base + 16, 0x0026_8b24);
		write_u32(&mut ram, sim_mask_base + 20, 4);
		write_u32(&mut ram, sim_mask_base + 28, 1);
		ram[sim_mask_base + 0x54..sim_mask_base + 0x54 + 128].fill(0x1F);

		let sim_save_base = 0x7000usize;
		write_u32(&mut ram, sim_save_base - 0x1c, 0x008a_0094);
		write_u32(&mut ram, sim_save_base - 0x08, 0);
		write_u32(&mut ram, sim_save_base, 32);
		write_u32(&mut ram, sim_save_base + 4, 32);
		write_u32(&mut ram, sim_save_base + 8, 4096);
		write_u32(&mut ram, sim_save_base + 12, 0x0026_8c24);
		write_u32(&mut ram, sim_save_base + 16, 0x0026_8c24);
		write_u32(&mut ram, sim_save_base + 20, 128);
		write_u32(&mut ram, sim_save_base + 28, 6);
		ram[sim_save_base + 0x54..sim_save_base + 0x54 + 4096].fill(0x80);

		let mut sup = WinNt35CursorSuppressor::default();
		// Real-mode (cr3 == 0) must skip immediately
		assert_eq!(sup.sync(&mut ram, 0, true), 0);
		assert!(!sup.is_suppressed());

		// Paged mode blanks 3 system cursors + psoMask + psoColor = 5 surfaces
		let count = sup.sync(&mut ram, pd_pa as u32, true);
		assert_eq!(count, 5);
		assert!(sup.is_suppressed());
		for &b in &cur_bases {
			assert!(ram[b + 0x54..b + 0x54 + 128].iter().all(|&x| x == 0xFF));
			assert!(ram[b + 0x54 + 128..b + 0x54 + 256].iter().all(|&x| x == 0x00));
		}
		assert!(ram[sim_mask_base + 0x54..sim_mask_base + 0x54 + 128].iter().all(|&x| x == 0xFF));
		assert!(ram[sim_color_base + 0x54..0x5000].iter().all(|&x| x == 0x00));
		assert!(ram[sim_color_page1..sim_color_page1 + 0xAA4].iter().all(|&x| x == 0x00));
		// Unrelated adjacent physical page, icon, and psoSave must be completely untouched
		assert!(ram[0x5000..0x5100].iter().all(|&x| x == 0xEE));
		assert!(ram[icon_bm_base + 0x54..icon_bm_base + 0x54 + 128].iter().all(|&x| x == 0xAA));
		assert!(ram[sim_save_base + 0x54..sim_save_base + 0x54 + 4096].iter().all(|&x| x == 0x80));

		// Reversible restore for Pointer Lock (6 saved chunks: 3 cursors + psoMask + 2 psoColor pages)
		let restored = sup.sync(&mut ram, pd_pa as u32, false);
		assert_eq!(restored, 6);
		assert!(!sup.is_suppressed());
		for &b in &cur_bases {
			assert!(ram[b + 0x54..b + 0x54 + 128].iter().all(|&x| x == 0x3F));
			assert!(ram[b + 0x54 + 128..b + 0x54 + 256].iter().all(|&x| x == 0x40));
		}
		assert!(ram[sim_mask_base + 0x54..sim_mask_base + 0x54 + 128].iter().all(|&x| x == 0x1F));
		assert!(ram[sim_color_base + 0x54..0x5000].iter().all(|&x| x == 0xCC));
		assert!(ram[sim_color_page1..sim_color_page1 + 0xAA4].iter().all(|&x| x == 0xDD));
	}

	#[test]
	fn winnt35_cursor_suppressor_page_crossed_bmobj_and_reblank() {
		let mut ram = vec![0u8; 128 * 1024];
		let write_u32 = |ram: &mut [u8], pa: usize, val: u32| {
			ram[pa..pa + 4].copy_from_slice(&val.to_le_bytes());
		};
		let pd_pa = 0x1_0000usize;
		let pt_pa = 0x09000usize;
		let prev_surf_page_pa = 0x05000usize; // VA 0x0025_7000 -> real hsurf at +0xFEC
		let palette_page_pa = 0x0D000usize; // physically precedes 0x0E000, holds VGA palette
		let app_bm_page_pa = 0x0E000usize; // VA 0x0025_8000 -> BMOBJ cx/cy at +0x008
		let app_bm_va = 0x0025_8008u32;
		let app_bits_va = app_bm_va + 0x54;
		let app_handle = 0x0067_0494u32;

		// Self-mapped NT 3.51 page directory.
		write_u32(&mut ram, pd_pa + 0xC00, (pd_pa as u32) | 0x63);
		write_u32(&mut ram, pd_pa + ((0x0025_7000u32 >> 22) as usize) * 4, (pt_pa as u32) | 0x67);
		write_u32(&mut ram, pt_pa + (((0x0025_7000u32 >> 12) & 0x3FF) as usize) * 4, (prev_surf_page_pa as u32) | 0x67);
		write_u32(&mut ram, pt_pa + (((0x0025_8000u32 >> 12) & 0x3FF) as usize) * 4, (app_bm_page_pa as u32) | 0x67);

		let write_intra = |ram: &mut [u8], base: usize, hsurf: u32, and_fill: u8, xor_fill: u8| {
			write_u32(ram, base - 0x1c, hsurf);
			write_u32(ram, base - 0x08, 0x0025_4f08);
			write_u32(ram, base, 32);
			write_u32(ram, base + 4, 64);
			write_u32(ram, base + 8, 256);
			write_u32(ram, base + 12, 0x0025_0000 + base as u32 + 0x54);
			write_u32(ram, base + 16, 0x0025_0000 + base as u32 + 0x54);
			write_u32(ram, base + 20, 4);
			write_u32(ram, base + 28, 1);
			ram[base + 0x54..base + 0x54 + 128].fill(and_fill);
			ram[base + 0x54 + 128..base + 0x54 + 256].fill(xor_fill);
		};
		let write_cur = |ram: &mut [u8], base: usize, lpname: u32, hbm: u32| {
			write_u32(ram, base - 0x10, 3);
			write_u32(ram, base - 0x0c, 1);
			write_u32(ram, base - 0x08, lpname);
			write_u32(ram, base, 32);
			write_u32(ram, base + 4, 64);
			write_u32(ram, base + 0x0c, hbm);
			write_u32(ram, base + 0x10, 0);
		};

		write_intra(&mut ram, 0x1200, 0x00b3_0b94, 0x3F, 0x40);
		write_cur(&mut ram, 0x3128, 32512, 0x00b3_0b94);
		write_intra(&mut ram, 0x1600, 0x0062_0494, 0x1F, 0x60);
		write_cur(&mut ram, 0x3228, 32514, 0x0062_0494);

		// VGA palette tail at end of physically-preceding page 0x0D000.
		write_u32(&mut ram, palette_page_pa + 0xFEC, 0x0000_0080);
		write_u32(&mut ram, palette_page_pa + 0xFF8, 0x0080_8080);
		write_u32(&mut ram, palette_page_pa + 0xFFC, 0x00C0_C0C0);
		let orig_pal = ram[palette_page_pa + 0xFE8..palette_page_pa + 0x1000].to_vec();

		// Real hsurf at VA 0x0025_7FEC -> PA 0x05FEC.
		write_u32(&mut ram, prev_surf_page_pa + 0xFEC, app_handle);
		write_u32(&mut ram, prev_surf_page_pa + 0xFFC, app_handle);
		let app_base = app_bm_page_pa + 0x08;
		write_u32(&mut ram, app_bm_page_pa, 0x0025_4f08);
		write_u32(&mut ram, app_base, 32);
		write_u32(&mut ram, app_base + 4, 64);
		write_u32(&mut ram, app_base + 8, 256);
		write_u32(&mut ram, app_base + 12, app_bits_va);
		write_u32(&mut ram, app_base + 16, app_bits_va);
		write_u32(&mut ram, app_base + 20, 4);
		write_u32(&mut ram, app_base + 24, 2);
		write_u32(&mut ram, app_base + 28, 1);
		ram[app_base + 0x54..app_base + 0x54 + 128].fill(0x3F);
		ram[app_base + 0x54 + 128..app_base + 0x54 + 256].fill(0x40);
		let orig_app = ram[app_base + 0x54..app_base + 0x54 + 256].to_vec();
		write_cur(&mut ram, 0x3328, 32650, app_handle);

		let mut sup = WinNt35CursorSuppressor::default();
		// Even with an Idle CR3 (0x12000), self-mapped PD discovery resolves csrss.exe.
		assert_eq!(sup.sync(&mut ram, 0x12000, true), 3);
		assert!(ram[app_base + 0x54..app_base + 0x54 + 128].iter().all(|&b| b == 0xFF));
		assert!(ram[app_base + 0x54 + 128..app_base + 0x54 + 256].iter().all(|&b| b == 0x00));
		assert_eq!(&ram[palette_page_pa + 0xFE8..palette_page_pa + 0x1000], &orig_pal[..]);

		// Overwrite gets re-blanked on next sync().
		ram[app_base + 0x54 + 4] = 0x1F;
		ram[app_base + 0x54 + 128 + 4] = 0x70;
		assert_eq!(sup.sync(&mut ram, 0x12000, true), 3);
		assert_eq!(ram[app_base + 0x54 + 4], 0xFF);
		assert_eq!(ram[app_base + 0x54 + 128 + 4], 0x00);

		// Restore returns exact original bytes.
		assert_eq!(sup.sync(&mut ram, 0x12000, false), 3);
		assert_eq!(&ram[app_base + 0x54..app_base + 0x54 + 256], &orig_app[..]);
		assert_eq!(&ram[palette_page_pa + 0xFE8..palette_page_pa + 0x1000], &orig_pal[..]);
	}

	#[test]
	fn win16_prologue_decoder_handles_standard_and_rejects_relative() {
		assert_eq!(decode_win16_prologue_len(&[0xB8, 0x97, 0x04, 0x45, 0x55, 0x8B, 0xEC]), Some(3));
		assert_eq!(decode_win16_prologue_len(&[0x45, 0x55, 0x8B, 0xEC, 0x1E]), Some(4));
		assert_eq!(decode_win16_prologue_len(&[0x55, 0x8B, 0xEC, 0x1E]), Some(3));
		assert_eq!(decode_win16_prologue_len(&[0x1E, 0xB8, 0x34, 0x12]), Some(4));
		assert_eq!(decode_win16_prologue_len(&[0x83, 0xEC, 0x02, 0x56]), Some(3));
		assert_eq!(decode_win16_prologue_len(&[0x55, 0x89, 0xE5, 0x56]), Some(3));
		// Reject relative branches/calls, escapes, and prefixes.
		assert_eq!(decode_win16_prologue_len(&[0xE9, 0x10, 0x00, 0x90]), None);
		assert_eq!(decode_win16_prologue_len(&[0xE8, 0x10, 0x00, 0x90]), None);
		assert_eq!(decode_win16_prologue_len(&[0xEB, 0x04, 0x90, 0x90]), None);
		assert_eq!(decode_win16_prologue_len(&[0x74, 0x04, 0x90, 0x90]), None);
		assert_eq!(decode_win16_prologue_len(&[0x0F, 0xB6, 0xC0, 0x90]), None);
		assert_eq!(decode_win16_prologue_len(&[0x66, 0x55, 0x89, 0xE5]), None);
		assert_eq!(decode_win16_prologue_len(&[0x26, 0xA1, 0x00, 0x00]), None);
		assert_eq!(decode_win16_prologue_len(&[0x55, 0xE9, 0x01, 0x00]), None);
	}

	#[test]
	fn win16_set_cursor_trampoline_plan_and_guards() {
		let mut ram = vec![0u8; 0x10000];
		let seg_base = 0x2000u32;
		let seg_limit = 0x2DBFu32;
		let ne_seg_len = 0x2DA2u32;
		let set_off = 0x1988u16;
		let move_off = 0x1A62u16;
		let check_off = 0x1A0Fu16;
		let set_pa = seg_base as usize + set_off as usize;

		// Win 3.1 SVGA256.DRV prologue + trailing `retf 6` ending at 0x2DA0.
		ram[set_pa..set_pa + 7].copy_from_slice(&[0xB8, 0x97, 0x04, 0x45, 0x55, 0x8B, 0xEC]);
		let end_instr_pa = seg_base as usize + 0x2D9E;
		ram[end_instr_pa..end_instr_pa + 3].copy_from_slice(&[0xCA, 0x06, 0x00]);

		let make_ea = |off: u16| DisplayEntryAddr {
			seg: 0x0457,
			off,
			pa: seg_base as usize + off as usize,
			seg_base,
			seg_limit,
			ne_seg_len,
		};
		let set_ea = make_ea(set_off);
		let move_ea = make_ea(move_off);
		let check_ea = make_ea(check_off);

		let plan = plan_win16_set_cursor_trampoline(&ram, &ram[..], 0x11, 0, 0, set_ea, move_ea, check_ea)
			.expect("should build trampoline in 30-byte slack");
		assert_eq!(plan.set_orig, vec![0xB8, 0x97, 0x04, 0x45, 0x55, 0x8B, 0xEC]);
		assert_eq!(plan.trampoline_pa, seg_base as usize + ne_seg_len as usize);
		assert_eq!(plan.trampoline_bytes.len(), 21);
		assert_eq!(&plan.set_jmp[0..3], &[0xB8, 0x97, 0x04]);
		assert_eq!(plan.set_jmp[3], 0xE9);
		assert_eq!(plan.set_jmp[6], 0x90);
		let rel_fwd = i16::from_le_bytes([plan.set_jmp[4], plan.set_jmp[5]]) as i32;
		assert_eq!(set_off as i32 + 6 + rel_fwd, ne_seg_len as i32);
		assert_eq!(&plan.trampoline_bytes[0..4], &[0x55, 0x89, 0xE5, 0x50]);
		assert_eq!(&plan.trampoline_bytes[12..14], &[0x58, 0x5D]);
		assert_eq!(&plan.trampoline_bytes[14..18], &[0x45, 0x55, 0x8B, 0xEC]);
		assert_eq!(plan.trampoline_bytes[18], 0xE9);
		let rel_back = i16::from_le_bytes([plan.trampoline_bytes[19], plan.trampoline_bytes[20]]) as i32;
		assert_eq!(ne_seg_len as i32 + 21 + rel_back, set_off as i32 + 7);
		// Operand byte of `retf 6` at 0x2DA0 must lie strictly before trampoline_pa.
		assert!(end_instr_pa + 3 < plan.trampoline_pa);

		// Reject insufficient slack (real-mode Win 1.01/2.03/3.0 layout).
		let mut tight_set = set_ea;
		tight_set.seg_limit = ne_seg_len - 1;
		assert!(plan_win16_set_cursor_trampoline(&ram, &ram[..], 0x11, 0, 0, tight_set, move_ea, check_ea).is_none());

		// Reject dirty slack containing non-zero/non-NOP bytes.
		ram[seg_base as usize + ne_seg_len as usize + 5] = 0xCC;
		assert!(plan_win16_set_cursor_trampoline(&ram, &ram[..], 0x11, 0, 0, set_ea, move_ea, check_ea).is_none());
		ram[seg_base as usize + ne_seg_len as usize + 5] = 0x00;

		// Reject relative jump at SetCursor entry.
		ram[set_pa..set_pa + 3].copy_from_slice(&[0xE9, 0x20, 0x00]);
		assert!(plan_win16_set_cursor_trampoline(&ram, &ram[..], 0x11, 0, 0, set_ea, move_ea, check_ea).is_none());
		ram[set_pa..set_pa + 3].copy_from_slice(&[0xB8, 0x97, 0x04]);

		// Reject export overlapping slack.
		let overlap_move = make_ea(ne_seg_len as u16 + 4);
		assert!(plan_win16_set_cursor_trampoline(&ram, &ram[..], 0x11, 0, 0, set_ea, overlap_move, check_ea).is_none());
	}

	#[test]
	fn win16_display_drv_trampoline_apply_drift_and_restore() {
		let mut ram = vec![0u8; 0x20000];
		let ldtr_base = 0x8000u32;
		let cs_sel = 0x000Du16; // LDT slot 1 (index 1 * 8 = 8)
		let cs_base = 0x10000u32;
		let ne_seg_len = 0x200u16;
		let seg_limit = 0x21Fu16; // 32 bytes trailing zero slack: 0x200..0x220

		// Write LDT code descriptor at ldtr_base + 8.
		let desc = ldtr_base as usize + ((cs_sel | 1) & !7) as usize;
		ram[desc..desc + 2].copy_from_slice(&seg_limit.to_le_bytes());
		ram[desc + 2..desc + 4].copy_from_slice(&(cs_base as u16).to_le_bytes());
		ram[desc + 4] = ((cs_base >> 16) & 0xFF) as u8;
		ram[desc + 5] = 0xFB; // present, code, DPL3
		ram[desc + 6] = 0x00; // byte granularity, 16-bit
		ram[desc + 7] = ((cs_base >> 24) & 0xFF) as u8;

		// Build minimal protected-mode NE header for "DISPLAY" at 0x2000.
		let ne = 0x2000usize;
		let ent_off = 0x40usize;
		let seg_off = 0x60usize;
		let res_name_off = 0x80usize;
		ram[ne] = b'N';
		ram[ne + 1] = b'E';
		ram[ne + 0x04..ne + 0x06].copy_from_slice(&(ent_off as u16).to_le_bytes());
		ram[ne + 0x1C..ne + 0x1E].copy_from_slice(&1u16.to_le_bytes());
		ram[ne + 0x22..ne + 0x24].copy_from_slice(&(seg_off as u16).to_le_bytes());
		ram[ne + 0x26..ne + 0x28].copy_from_slice(&(res_name_off as u16).to_le_bytes());
		ram[ne + res_name_off..ne + res_name_off + 8].copy_from_slice(b"\x07DISPLAY");

		// Segment 1 table entry (10 bytes).
		let seg_ent = ne + seg_off;
		ram[seg_ent + 2..seg_ent + 4].copy_from_slice(&ne_seg_len.to_le_bytes());
		ram[seg_ent + 6..seg_ent + 8].copy_from_slice(&ne_seg_len.to_le_bytes());
		ram[seg_ent + 8..seg_ent + 10].copy_from_slice(&cs_sel.to_le_bytes());

		// ETBUNDLE head at ent_off (first=0, last=0, next=ent_off+6), followed by ordinals 102..=104.
		let set_off = 0x20u16;
		let move_off = 0x60u16;
		let check_off = 0x90u16;
		let head = ne + ent_off;
		ram[head + 4..head + 6].copy_from_slice(&((ent_off + 6) as u16).to_le_bytes());
		let b = head + 6;
		ram[b..b + 2].copy_from_slice(&101u16.to_le_bytes());
		ram[b + 2..b + 4].copy_from_slice(&104u16.to_le_bytes());
		ram[b + 4..b + 6].copy_from_slice(&0u16.to_le_bytes());
		for (i, off) in [set_off, move_off, check_off].iter().enumerate() {
			let e = b + 6 + i * 5;
			ram[e + 2] = 1; // seg_no = 1
			ram[e + 3..e + 5].copy_from_slice(&off.to_le_bytes());
		}

		// Populate original code at SetCursor, MoveCursor, CheckCursor.
		let set_pa = cs_base as usize + set_off as usize;
		let move_pa = cs_base as usize + move_off as usize;
		let check_pa = cs_base as usize + check_off as usize;
		let tramp_pa = cs_base as usize + ne_seg_len as usize;
		let set_orig = [0xB8u8, 0x97, 0x04, 0x45, 0x55, 0x8B, 0xEC];
		let move_orig = [0x11u8; 15];
		let check_orig = 0x55u8;
		ram[set_pa..set_pa + set_orig.len()].copy_from_slice(&set_orig);
		ram[move_pa..move_pa + move_orig.len()].copy_from_slice(&move_orig);
		ram[check_pa] = check_orig;

		let mut state = Win16GuestCursorState::default();
		assert!(state.sync_display_drv_only(&mut ram, 0, ldtr_base, 0x11, 0, 0, true));
		assert_eq!(state.display_patch.as_ref().unwrap().stage, DisplayPatchStage::Locked);
		assert_eq!(ram[check_pa], 0xCB);
		assert_eq!(&ram[set_pa..set_pa + 3], &[0xB8, 0x97, 0x04]);
		assert_eq!(ram[set_pa + 3], 0xE9);
		assert_eq!(ram[set_pa + 6], 0x90);
		assert_eq!(&ram[tramp_pa + 14..tramp_pa + 18], &set_orig[3..7]);

		// Simulate driver drift: restore SetCursor entry externally and verify next sync re-patches.
		ram[set_pa..set_pa + set_orig.len()].copy_from_slice(&set_orig);
		ram[tramp_pa..tramp_pa + 21].fill(0x00);
		assert!(state.sync_display_drv_only(&mut ram, 0, ldtr_base, 0x11, 0, 0, true));
		assert_eq!(state.display_patch.as_ref().unwrap().stage, DisplayPatchStage::Locked);
		assert_eq!(&ram[set_pa..set_pa + 3], &[0xB8, 0x97, 0x04]);
		assert_eq!(ram[set_pa + 3], 0xE9);
		assert_eq!(&ram[tramp_pa + 14..tramp_pa + 18], &set_orig[3..7]);

		// Pointer Lock restore puts back original bytes and zeros the trampoline.
		assert!(!state.sync_display_drv_only(&mut ram, 0, ldtr_base, 0x11, 0, 0, false));
		assert!(state.display_patch.is_none());
		assert_eq!(&ram[set_pa..set_pa + set_orig.len()], &set_orig);
		assert_eq!(&ram[move_pa..move_pa + move_orig.len()], &move_orig);
		assert_eq!(ram[check_pa], check_orig);
		assert!(ram[tramp_pa..tramp_pa + 21].iter().all(|&x| x == 0x00));
		let dirty = state.take_dirty_code_writes();
		assert!(!dirty.is_empty());
	}

	#[test]
	fn modern_cursor_suppress_immediately_waits_for_real_position_match() {
		let mut ram = vec![0u8; 24 * 4096];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let arrow_pa = 0x3000usize;
		let arrow_va = 0xA000_3000u32;
		let arrow_mask_pa = 0x4000usize;
		let arrow_mask_va = 0xA000_4000u32;
		let surf_pa = 0xA000usize;
		let bogus_pair_pa = 0xB000usize;
		let real_pair_pa = 0xC000usize;

		w32_ram(&mut ram, (pd_pa >> 2) + ((arrow_va >> 22) & 0x3FF) as usize, (pt_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((arrow_va >> 12) & 0x3FF) as usize, (arrow_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((arrow_mask_va >> 12) & 0x3FF) as usize, (arrow_mask_pa as u32) | 1);

		let h_mask = (GDI_TYPE_BITMAP << 16) | 0x0010;
		let aw = (arrow_pa + 0x20) >> 2;
		w32_ram(&mut ram, aw - 2, arrow_va);
		w32_ram(&mut ram, aw, OCR_FIRST);
		w32_ram(&mut ram, aw + 1, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, aw + 5, h_mask);
		ram[arrow_mask_pa..arrow_mask_pa + 64].fill(0x55);
		w32_ram(&mut ram, surf_pa >> 2, h_mask);
		w32_ram(&mut ram, (surf_pa + 20) >> 2, h_mask);
		w32_ram(&mut ram, (surf_pa + 32) >> 2, 16);
		w32_ram(&mut ram, (surf_pa + 36) >> 2, 32);
		w32_ram(&mut ram, (surf_pa + 40) >> 2, 64);
		w32_ram(&mut ram, (surf_pa + 44) >> 2, arrow_mask_va);

		// Two candidate pairs: bogus at lower PA with no matching position, real at higher PA.
		w32_ram(&mut ram, bogus_pair_pa >> 2, arrow_va);
		w32_ram(&mut ram, (bogus_pair_pa + 4) >> 2, arrow_va);
		w32_ram(&mut ram, real_pair_pa >> 2, arrow_va);
		w32_ram(&mut ram, (real_pair_pa + 4) >> 2, arrow_va);
		w32_ram(&mut ram, (real_pair_pa + 24) >> 2, 312);
		w32_ram(&mut ram, (real_pair_pa + 28) >> 2, 188);

		let mut sup = ModernCursorSuppressor::default();
		// Synthetic boot position (400, 300) does not match either pair: must not lock onto bogus candidate.
		assert!(sup.suppress_immediately(&mut ram, Some((400, 300)), true).is_none());
		assert!(!sup.is_located());
		assert_eq!(r32_ram(&ram, bogus_pair_pa >> 2), arrow_va);

		// Real pointer move matches the second candidate immediately.
		let shape = sup.read(&mut ram, Some((312, 188)), true);
		assert_eq!(shape.and_then(|s| s.name), Some("arrow"));
		assert!(sup.is_located());
		assert_eq!(sup.pair_pa, Some(real_pair_pa));
	}

	#[test]
	fn cursor_mem_modern_cursor_reads_and_blanks_sparse_chunk_above_128mib() {
		let flat_cap: usize = 128 * 1024 * 1024;
		let total: u64 = 136 * 1024 * 1024;
		let mut ram = Ram::try_zeroed_with_flat_cap(total, flat_cap).expect("sparse ram");
		assert_eq!(ram.len(), flat_cap);
		assert_eq!(ram.byte_len(), total as usize);

		// Unallocated chunk zero-fill must not allocate a 4 MiB sparse chunk.
		assert!(ram.fill_bytes(0x0800_0000, 64, 0x00));
		assert_eq!(ram.allocated_chunk_count(), 0);

		// Place PAE PD, PT, tagCURSOR, bitmap, SURFACE, and pair all above 128 MiB (in ChunkedRam).
		let base = 0x0800_0000usize; // 128 MiB (chunk 32)
		let pd_pa = base + 0x1000;
		let pt_pa = base + 0x2000;
		let arrow_pa = base + 0x3000;
		let arrow_va = 0xA000_3000u32;
		let arrow_mask_pa = base + 0x4000;
		let arrow_mask_va = 0xA000_4000u32;
		let surf_pa = base + 0xA000;
		let pair_pa = base + 0xC000;

		// 32-bit PAE PDE/PTE (8-byte entries).
		let pd_idx = ((arrow_va >> 21) & 0x1FF) as usize;
		let pt_idx_cur = ((arrow_va >> 12) & 0x1FF) as usize;
		let pt_idx_mask = ((arrow_mask_va >> 12) & 0x1FF) as usize;
		ram.w32((pd_pa >> 2) + pd_idx * 2, (pt_pa as u32) | 1);
		ram.w32((pt_pa >> 2) + pt_idx_cur * 2, (arrow_pa as u32) | 1);
		ram.w32((pt_pa >> 2) + pt_idx_mask * 2, (arrow_mask_pa as u32) | 1);

		let h_mask = (GDI_TYPE_BITMAP << 16) | 0x0010;
		let aw = (arrow_pa + 0x20) >> 2;
		ram.w32(aw - 2, arrow_va);
		ram.w32(aw, OCR_FIRST);
		ram.w32(aw + 1, (RT_CURSOR << 16) | 0xC001);
		ram.w32(aw + 5, h_mask);
		assert!(ram.fill_bytes(arrow_mask_pa, 64, 0x55));
		ram.w32(surf_pa >> 2, h_mask);
		ram.w32((surf_pa + 20) >> 2, h_mask);
		ram.w32((surf_pa + 32) >> 2, 16);
		ram.w32((surf_pa + 36) >> 2, 32);
		ram.w32((surf_pa + 40) >> 2, 64);
		ram.w32((surf_pa + 44) >> 2, arrow_mask_va);

		ram.w32(pair_pa >> 2, arrow_va);
		ram.w32((pair_pa + 4) >> 2, arrow_va);
		ram.w32((pair_pa + 24) >> 2, 312);
		ram.w32((pair_pa + 28) >> 2, 188);

		assert!(ram.allocated_chunk_count() >= 1);
		assert_eq!(ram.next_candidate_page(base >> 12), base >> 12);

		let mut sup = ModernCursorSuppressor::default();
		let shape = sup.suppress_immediately_mem(&mut ram, Some((312, 188)), true);
		assert_eq!(shape.and_then(|s| s.name), Some("arrow"));
		assert!(sup.is_located());
		assert_eq!(sup.pair_pa, Some(pair_pa));
		assert!(sup.is_suppressed());

		let mut blanked = [0u8; 64];
		assert!(ram.read_bytes(arrow_mask_pa, &mut blanked));
		assert!(blanked[..32].iter().all(|&b| b == 0xFF));
		assert!(blanked[32..].iter().all(|&b| b == 0x00));

		sup.update_suppression_mem(&mut ram, 0, 0, false);
		let mut restored = [0u8; 64];
		assert!(ram.read_bytes(arrow_mask_pa, &mut restored));
		assert!(restored.iter().all(|&b| b == 0x55));
	}

	#[test]
	fn decode_mono_and_xor_arrow_and_ibeam_with_outline() {
		// 8x16 double-height mask -> 8x8 cursor.
		// Arrow: row 0 pixel 0 black (and=0, xor=0), pixel 1 white (and=0, xor=1), rest transparent (and=1, xor=0).
		let mut arrow_bytes = vec![0xFFu8; 8]; // AND mask: all transparent
		arrow_bytes.extend_from_slice(&[0x00u8; 8]); // XOR mask: all 0
		arrow_bytes[0] = 0x3F; // pixels 0,1 opaque (and=0)
		arrow_bytes[8] = 0x40; // pixel 1 white (xor=1)
		let (w, h, hx, hy, rgba) = decode_mono_and_xor_cursor(8, 16, 1, &arrow_bytes, 1, 2).unwrap();
		assert_eq!((w, h, hx, hy), (8, 8, 1, 2));
		assert_eq!(&rgba[0..4], &[0, 0, 0, 255], "and=0,xor=0 is opaque black");
		assert_eq!(&rgba[4..8], &[255, 255, 255, 255], "and=0,xor=1 is opaque white");
		assert_eq!(&rgba[8..12], &[0, 0, 0, 0], "and=1,xor=0 is transparent");

		// I-beam: inverted pixel at (4, 4) (and=1, xor=1) must render opaque black with white 4-neighbor outline.
		let mut ibeam_bytes = vec![0xFFu8; 8];
		ibeam_bytes.extend_from_slice(&[0x00u8; 8]);
		ibeam_bytes[8 + 4] = 0x08; // bit 4 set in XOR mask (MSB=bit 0 -> 0x80 >> 4 = 0x08)
		let (w, h, hx, hy, rgba) = decode_mono_and_xor_cursor(8, 16, 1, &ibeam_bytes, 20, 20).unwrap();
		assert_eq!((w, h, hx, hy), (8, 8, 7, 7), "hotspot clamped to cursor bounds");
		assert_eq!(&rgba[(4 * 8 + 4) * 4..(4 * 8 + 5) * 4], &[0, 0, 0, 255], "inverted center is black");
		assert_eq!(&rgba[(4 * 8 + 3) * 4..(4 * 8 + 4) * 4], &[255, 255, 255, 255], "left neighbor gets white outline");
		assert_eq!(&rgba[(3 * 8 + 4) * 4..(3 * 8 + 5) * 4], &[255, 255, 255, 255], "top neighbor gets white outline");
	}

	#[test]
	fn decode_32bpp_bgra_alpha_cursor_and_seq_monotonicity() {
		let mut bgra = vec![0u8; 4 * 4 * 4];
		// Pixel (1, 2): B=10, G=20, R=30, A=200
		let idx = (2 * 4 + 1) * 4;
		bgra[idx] = 10;
		bgra[idx + 1] = 20;
		bgra[idx + 2] = 30;
		bgra[idx + 3] = 200;
		let col = SavedSurfaceBitmap {
			width: 4,
			height: 4,
			ldelta: 16,
			bytes: bgra,
			is_mono_mask: false,
		};
		let (w, h, hx, hy, rgba) = decode_color_cursor(&col, None, 1, 2).unwrap();
		assert_eq!((w, h, hx, hy), (4, 4, 1, 2));
		assert_eq!(&rgba[idx..idx + 4], &[30, 20, 10, 200], "BGRA converted to straight RGBA");

		// Verify MouseEngine::active_cursor_bitmap seq increments only when bitmap changes.
		let mut engine = MouseEngine::default();
		let mut hc = HwCursor::default();
		hc.visible = true;
		hc.width = 4;
		hc.height = 4;
		hc.hot_x = 1;
		hc.hot_y = 2;
		hc.rgba = Some(rgba.clone());

		engine.sync_cursor_bitmap_seq(Some(&hc));
		let b1 = engine.active_cursor_bitmap(Some(&hc)).unwrap();
		assert_eq!(b1.seq, 1);
		engine.sync_cursor_bitmap_seq(Some(&hc));
		let b2 = engine.active_cursor_bitmap(Some(&hc)).unwrap();
		assert_eq!(b2.seq, 1, "unchanged bitmap must not bump seq");

		hc.hot_x = 2;
		engine.sync_cursor_bitmap_seq(Some(&hc));
		let b3 = engine.active_cursor_bitmap(Some(&hc)).unwrap();
		assert_eq!(b3.seq, 2, "hotspot change must bump seq");
	}

	#[test]
	fn modern_cursor_winxp_x64_gasyscur_and_uscu_suppression_and_bitmap() {
		let mut ram = vec![0u8; 32 * 4096];
		let pml4_pa = 0x1000usize;
		let pdpt_pa = 0x2000usize;
		let pd_pa = 0x3000usize;
		let pt_pa = 0x4000usize;
		let cur_pa = 0x5000usize;
		let mask_pa = 0x6000usize;
		let surf_pa = 0x7000usize;
		let gasyscur_pa = 0x8000usize;
		let pair_pa = 0x9000usize;

		let va_hi = 0xFFFF_FA80u32;
		let cur_va_lo = 0x0060_5000u32;
		let mask_va_lo = 0x0060_6000u32;

		// Build 64-bit PML4 -> PDPT -> PD -> PT mapping for 0xFFFFFA80_00605000 and 0xFFFFFA80_00606000.
		let pml4_idx = ((va_hi >> 7) & 0x1FF) as usize;
		let pdpt_idx = ((((cur_va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
		let pd_idx = ((cur_va_lo >> 21) & 0x1FF) as usize;
		w32_ram(&mut ram, (pml4_pa >> 2) + pml4_idx * 2, (pdpt_pa as u32) | 1);
		w32_ram(&mut ram, (pdpt_pa >> 2) + pdpt_idx * 2, (pd_pa as u32) | 1);
		w32_ram(&mut ram, (pd_pa >> 2) + pd_idx * 2, (pt_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + (((cur_va_lo >> 12) & 0x1FF) as usize) * 2, (cur_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + (((mask_va_lo >> 12) & 0x1FF) as usize) * 2, (mask_pa as u32) | 1);

		// Populate 64-bit gasyscur: { u32 id, u32 0, u64 pcur }
		w32_ram(&mut ram, gasyscur_pa >> 2, OCR_FIRST);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 2, cur_va_lo);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 3, va_hi);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 4, OCR_FIRST + 1);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 6, cur_va_lo + 0x100);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 7, va_hi);

		// Populate NT 5.2 x64 CURSOR at cur_pa + 0x10 (POOL_TAG_USCU at +0x04 = i-15, HEAD.h at +0x10 = i-12, strName at +0x40 = i).
		let h_mask = (GDI_TYPE_BITMAP << 16) | 0x0323;
		let obj_pa = cur_pa + 0x10;
		let i_word = (obj_pa + 0x30) >> 2;
		w32_ram(&mut ram, i_word - 15, POOL_TAG_USCU);
		w32_ram(&mut ram, i_word - 12, 0x0001_0003); // HEAD.h
		w32_ram(&mut ram, i_word, OCR_FIRST); // strName.Buffer lo
		w32_ram(&mut ram, i_word + 1, 0); // strName.Buffer hi
		w32_ram(&mut ram, i_word + 2, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, i_word + 4, 0x0000_0307); // flags
		w32_ram(&mut ram, i_word + 6, h_mask); // hbmMask

		// 32x64 mono mask (256 bytes): top half all 0xFF except pixel (0,0) black; bottom half 0x00.
		ram[mask_pa..mask_pa + 128].fill(0xFF);
		ram[mask_pa] = 0x7F; // pixel (0,0) and=0, xor=0 -> black
		ram[mask_pa + 128..mask_pa + 256].fill(0x00);

		// 64-bit SURFACE at surf_pa.
		w32_ram(&mut ram, surf_pa >> 2, h_mask);
		w32_ram(&mut ram, (surf_pa >> 2) + 8, h_mask); // hsurf
		w32_ram(&mut ram, (surf_pa >> 2) + 14, 32); // cx
		w32_ram(&mut ram, (surf_pa >> 2) + 15, 64); // cy
		w32_ram(&mut ram, (surf_pa >> 2) + 16, 256); // cjBits
		w32_ram(&mut ram, (surf_pa >> 2) + 18, mask_va_lo);
		w32_ram(&mut ram, (surf_pa >> 2) + 19, va_hi);
		w32_ram(&mut ram, (surf_pa >> 2) + 20, mask_va_lo);
		w32_ram(&mut ram, (surf_pa >> 2) + 21, va_hi);
		w32_ram(&mut ram, (surf_pa >> 2) + 22, 4); // lDelta

		// gpcurPhysCurrent == gpcurLogCurrent pair + matching position nearby.
		let pair_va = cur_va_lo + 0x10;
		w32_ram(&mut ram, gasyscur_pa >> 2, OCR_FIRST);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 2, pair_va);
		w32_ram(&mut ram, pair_pa >> 2, pair_va);
		w32_ram(&mut ram, (pair_pa >> 2) + 1, va_hi);
		w32_ram(&mut ram, (pair_pa >> 2) + 2, pair_va);
		w32_ram(&mut ram, (pair_pa >> 2) + 3, va_hi);
		w32_ram(&mut ram, (pair_pa >> 2) + 8, 250);
		w32_ram(&mut ram, (pair_pa >> 2) + 9, 180);

		let mut sup = ModernCursorSuppressor::default();
		let shape = sup.suppress_immediately(&mut ram, Some((250, 180)), true);
		assert_eq!(shape.and_then(|s| s.name), Some("arrow"));
		assert_eq!(sup.ptr_bytes(), 8);
		assert!(sup.is_suppressed(), "winxp-x64 arrow surface must be blanked");
		assert_eq!(ram[mask_pa], 0xFF, "AND mask top half blanked to transparent");
		let img = sup.active_cursor_image().expect("decoded winxp-x64 cursor bitmap");
		assert_eq!((img.0, img.1), (32, 32));
		assert_eq!(&img.4[0..4], &[0, 0, 0, 255], "saved original pixel (0,0) decoded as opaque black");
		assert_eq!(&img.4[4..8], &[0, 0, 0, 0], "pixel (1,0) decoded as transparent");
	}

	#[test]
	fn modern_cursor_win11_x64_mixed_va_high_preserves_arrow() {
		let mut ram = vec![0u8; 32 * 4096];
		let pml4_pa = 0x1000usize;
		let pdpt_pa = 0x2000usize;
		let pd_pa = 0x3000usize;
		let pt_pa = 0x4000usize;
		let cur_pa = 0x5000usize;
		let mask_pa = 0x6000usize;
		let surf_pa = 0x7000usize;
		let pair_pa = 0x9000usize;
		let later_gasyscur_pa = 0xA000usize;

		let arrow_va_hi = 0xFFFF_FA80u32;
		let other_va_hi = 0xFFFF_F960u32;
		let cur_va_lo = 0x0060_5000u32;
		let mask_va_lo = 0x0060_6000u32;

		// 64-bit PML4 -> PDPT -> PD -> PT for Win11 session pool cursor and bitmap pages.
		let pml4_idx = ((arrow_va_hi >> 7) & 0x1FF) as usize;
		let pdpt_idx = ((((cur_va_lo >> 30) & 3) | ((arrow_va_hi & 0x7F) << 2)) & 0x1FF) as usize;
		let pd_idx = ((cur_va_lo >> 21) & 0x1FF) as usize;
		w32_ram(&mut ram, (pml4_pa >> 2) + pml4_idx * 2, (pdpt_pa as u32) | 1);
		w32_ram(&mut ram, (pdpt_pa >> 2) + pdpt_idx * 2, (pd_pa as u32) | 1);
		w32_ram(&mut ram, (pd_pa >> 2) + pd_idx * 2, (pt_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + (((cur_va_lo >> 12) & 0x1FF) as usize) * 2, (cur_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + (((mask_va_lo >> 12) & 0x1FF) as usize) * 2, (mask_pa as u32) | 1);

		// Win11 x64 CURSOR object with pSelf at +0x30 (base + 12) and strName.Buffer at +0x40 (i_word).
		let h_mask = (GDI_TYPE_BITMAP << 16) | 0x0325;
		let i_word = (cur_pa + 0x40) >> 2;
		w32_ram(&mut ram, i_word - 4, cur_va_lo); // pSelf lo
		w32_ram(&mut ram, i_word - 3, arrow_va_hi); // pSelf hi
		w32_ram(&mut ram, i_word, OCR_FIRST); // strName.Buffer lo
		w32_ram(&mut ram, i_word + 1, 0); // strName.Buffer hi
		w32_ram(&mut ram, i_word + 2, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, i_word + 4, 0x0000_0307); // non-ACON flags
		w32_ram(&mut ram, i_word + 6, h_mask); // hbmMask

		// Later 64-bit gasyscur-shaped table using a different canonical high half.
		// Before Round 1 fix.patch this overwrote self.va_high and hid the valid arrow cursor.
		w32_ram(&mut ram, later_gasyscur_pa >> 2, OCR_FIRST);
		w32_ram(&mut ram, (later_gasyscur_pa >> 2) + 2, 0x0070_0000);
		w32_ram(&mut ram, (later_gasyscur_pa >> 2) + 3, other_va_hi);
		w32_ram(&mut ram, (later_gasyscur_pa >> 2) + 4, OCR_FIRST + 1);
		w32_ram(&mut ram, (later_gasyscur_pa >> 2) + 6, 0x0070_0100);
		w32_ram(&mut ram, (later_gasyscur_pa >> 2) + 7, other_va_hi);

		// 32x64 mono mask (256 bytes): top half 0xFF except pixel (0,0) black; bottom half 0x00.
		ram[mask_pa..mask_pa + 128].fill(0xFF);
		ram[mask_pa] = 0x7F;
		ram[mask_pa + 128..mask_pa + 256].fill(0x00);

		// 64-bit SURFACE at surf_pa.
		w32_ram(&mut ram, surf_pa >> 2, h_mask);
		w32_ram(&mut ram, (surf_pa >> 2) + 8, h_mask);
		w32_ram(&mut ram, (surf_pa >> 2) + 14, 32);
		w32_ram(&mut ram, (surf_pa >> 2) + 15, 64);
		w32_ram(&mut ram, (surf_pa >> 2) + 16, 256);
		w32_ram(&mut ram, (surf_pa >> 2) + 18, mask_va_lo);
		w32_ram(&mut ram, (surf_pa >> 2) + 19, arrow_va_hi);
		w32_ram(&mut ram, (surf_pa >> 2) + 20, mask_va_lo);
		w32_ram(&mut ram, (surf_pa >> 2) + 21, arrow_va_hi);
		w32_ram(&mut ram, (surf_pa >> 2) + 22, 4);

		// gpcurPhysCurrent == gpcurLogCurrent pair + gptCursorAsync at +0x20.
		w32_ram(&mut ram, pair_pa >> 2, cur_va_lo);
		w32_ram(&mut ram, (pair_pa >> 2) + 1, arrow_va_hi);
		w32_ram(&mut ram, (pair_pa >> 2) + 2, cur_va_lo);
		w32_ram(&mut ram, (pair_pa >> 2) + 3, arrow_va_hi);
		w32_ram(&mut ram, (pair_pa >> 2) + 8, 250);
		w32_ram(&mut ram, (pair_pa >> 2) + 9, 180);

		let mut sup = ModernCursorSuppressor::default();
		let shape = sup.suppress_immediately(&mut ram, Some((250, 180)), true);
		assert_eq!(shape.and_then(|s| s.name), Some("arrow"));
		assert_eq!(sup.ptr_bytes(), 8);
		assert!(sup.is_suppressed(), "Win11 x64 arrow surface must stay blanked despite mixed va_high");
		assert_eq!(ram[mask_pa], 0xFF, "AND mask top half blanked to transparent");
	}

	#[test]
	fn decode_color_cursor_rejects_all_transparent_32bpp_bitmap() {
		let blank = SavedSurfaceBitmap {
			width: 4,
			height: 4,
			ldelta: 16,
			bytes: vec![0u8; 4 * 16],
			is_mono_mask: false,
		};
		assert!(
			decode_color_cursor(&blank, None, 0, 0).is_none(),
			"all-transparent 32bpp bitmap must not be emitted as an invisible host cursor"
		);
	}

	#[test]
	fn is_valid_cursor_rgba_rejects_black_box_and_fully_opaque() {
		let all_transparent = vec![0u8; 4 * 4 * 4];
		assert!(!is_valid_cursor_rgba(&all_transparent));

		let mut solid_black = vec![0u8; 4 * 4 * 4];
		for p in solid_black.chunks_exact_mut(4) {
			p[3] = 255;
		}
		assert!(!is_valid_cursor_rgba(&solid_black));

		let mut solid_white = vec![255u8; 4 * 4 * 4];
		assert!(!is_valid_cursor_rgba(&solid_white));
		solid_white[3] = 0;
		assert!(is_valid_cursor_rgba(&solid_white));

		let mut mostly_black = vec![0u8; 2 * 2 * 4];
		for (i, p) in mostly_black.chunks_exact_mut(4).enumerate() {
			if i < 3 {
				p[3] = 255; // 3/4 opaque black
			}
		}
		assert!(!is_valid_cursor_rgba(&mostly_black));

		let mut arrow_like = vec![0u8; 2 * 2 * 4];
		arrow_like[3] = 255; // (0,0) opaque black
		arrow_like[4..8].copy_from_slice(&[255, 255, 255, 255]); // (1,0) opaque white
		assert!(is_valid_cursor_rgba(&arrow_like));
	}

	#[test]
	fn decode_color_cursor_rejects_maskless_zero_alpha_rgb_bitmap() {
		let mut bytes = vec![0u8; 4 * 16];
		for p in bytes.chunks_exact_mut(4) {
			p[0] = 0x20;
			p[1] = 0x40;
			p[2] = 0x80;
			p[3] = 0; // zero alpha across whole bitmap
		}
		let bmp = SavedSurfaceBitmap {
			width: 4,
			height: 4,
			ldelta: 16,
			bytes,
			is_mono_mask: false,
		};
		assert!(
			decode_color_cursor(&bmp, None, 0, 0).is_none(),
			"maskless zero-alpha color bitmap must return None instead of forcing alpha=255"
		);
	}

	#[test]
	fn nt_logical_custom_cursor_falls_back_to_arrow_shape() {
		let mut ram = vec![0u8; 0x10000];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let cur_pa = 0x3000usize;
		let cur_va = 0x8000_0000u32;

		let pde_idx = (cur_va >> 22) as usize;
		let pte_idx = ((cur_va >> 12) & 0x3FF) as usize;
		w32_ram(&mut ram, (pd_pa >> 2) + pde_idx, (pt_pa as u32) | 0x3);
		w32_ram(&mut ram, (pt_pa >> 2) + pte_idx, (cur_pa as u32) | 0x3);

		// Populate Win2k CURSOR struct with RT_CURSOR and a custom (non-OCR) name pointer (> 0xFFFF)
		// so cursor_id() returns Some(0).
		let rt = RT_CURSOR as u16;
		ram[cur_pa + WIN2K_LOGICAL_LAYOUT.cur_rt..cur_pa + WIN2K_LOGICAL_LAYOUT.cur_rt + 2]
			.copy_from_slice(&rt.to_le_bytes());
		ram[cur_pa + WIN2K_LOGICAL_LAYOUT.cur_name..cur_pa + WIN2K_LOGICAL_LAYOUT.cur_name + 4]
			.copy_from_slice(&0xE123_4000u32.to_le_bytes());

		let mut sup = NtLogicalCursorSuppressor::default();
		sup.layout = Some(WIN2K_LOGICAL_LAYOUT);
		sup.page_root = Some(PageRoot { mode: PageMode::P32, root_pa: pd_pa, quad: 0 });
		sup.active_log_va = Some(cur_va);

		let shape = sup.active_cursor_shape(&ram).expect("custom cursor must fall back to arrow");
		assert_eq!(shape.resource_id, OCR_FIRST);
		assert_eq!(shape.name, Some("arrow"));
		assert!(!shape.hidden);
		assert!(!shape.animated);
	}

	#[test]
	fn nt_logical_cursor_suppressor_recovers_after_failed_scans() {
		let mut ram = vec![0u8; 0x10000];
		let mut sup = NtLogicalCursorSuppressor::default();
		// Burn past the initial 6 failed scans before gasyscur exists; the 7th miss triggers
		// cooldown (120 calls).
		for _ in 0..7 {
			assert_eq!(sup.sync(&mut ram, None, 0x1000, false, true), 0);
		}
		assert_eq!(sup.failed_scans, 7);
		assert_eq!(sup.retry_cooldown, 120);

		// Place a valid Win2k gasyscur table + page tables in RAM so retry recovers.
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let table_pa = 0x3000usize;
		let cur_base_pa = 0x4000usize;
		let cur_va_base = 0x8000_0000u32;
		w32_ram(&mut ram, (pd_pa >> 2) + (cur_va_base >> 22) as usize, (pt_pa as u32) | 0x3);
		for n in 0..5usize {
			let cur_pa = cur_base_pa + n * 0x1000;
			let cur_va = cur_va_base + (n as u32) * 0x1000;
			let pte_idx = ((cur_va >> 12) & 0x3FF) as usize;
			w32_ram(&mut ram, (pt_pa >> 2) + pte_idx, (cur_pa as u32) | 0x3);
			let rt = RT_CURSOR as u16;
			ram[cur_pa + WIN2K_LOGICAL_LAYOUT.cur_rt..cur_pa + WIN2K_LOGICAL_LAYOUT.cur_rt + 2]
				.copy_from_slice(&rt.to_le_bytes());
			let id = OCR_FIRST + n as u32;
			ram[cur_pa + WIN2K_LOGICAL_LAYOUT.cur_name..cur_pa + WIN2K_LOGICAL_LAYOUT.cur_name + 4]
				.copy_from_slice(&id.to_le_bytes());
			w32_ram(&mut ram, (table_pa >> 2) + n * 2, id);
			w32_ram(&mut ram, (table_pa >> 2) + n * 2 + 1, cur_va);
		}

		// Within the first cooldown window (<= 121 calls), NtLogicalCursorSuppressor must re-scan and locate gasyscur.
		let mut located = false;
		for _ in 0..121 {
			let _ = sup.sync(&mut ram, None, pd_pa as u32, false, true);
			if sup.gasyscur_pa.is_some() {
				located = true;
				break;
			}
		}
		assert!(located, "NtLogicalCursorSuppressor must retry and locate gasyscur after cooldown");
		assert_eq!(sup.failed_scans, 0);
	}

	#[test]
	fn nt_logical_cursor_suppressor_rejects_win7_uscu_with_zero_alpha() {
		let mut ram = vec![0u8; 0x8000];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let cur_pa = 0x3040usize;
		let cur_va = 0x8000_0040u32;
		w32_ram(&mut ram, (pd_pa >> 2) + (cur_va >> 22) as usize, (pt_pa as u32) | 0x3);
		w32_ram(&mut ram, (pt_pa >> 2) + (((cur_va >> 12) & 0x3FF) as usize), (cur_pa & !0xFFF) as u32 | 0x3);
		let root = PageRoot { mode: PageMode::P32, root_pa: pd_pa, quad: 0 };

		// Real Win7/Vista x86 CURSOR: POOL_TAG_USCU at p - 4, hbmAlpha at +0x30 is 0,
		// hbmUserAlpha at +0x44 is a GDI bitmap handle.
		w32_ram(&mut ram, (cur_pa - 4) >> 2, POOL_TAG_USCU);
		let rt = RT_CURSOR as u16;
		ram[cur_pa + WIN2K_LOGICAL_LAYOUT.cur_rt..cur_pa + WIN2K_LOGICAL_LAYOUT.cur_rt + 2]
			.copy_from_slice(&rt.to_le_bytes());
		w32_ram(&mut ram, (cur_pa + WIN2K_LOGICAL_LAYOUT.cur_name) >> 2, OCR_FIRST);
		w32_ram(&mut ram, (cur_pa + 0x30) >> 2, 0);
		w32_ram(&mut ram, (cur_pa + 0x44) >> 2, 0x0305_0098);
		assert_eq!(NtLogicalCursorSuppressor::cursor_id(&ram, root, WIN2K_LOGICAL_LAYOUT, cur_va), None);

		// Without POOL_TAG_USCU (Win2k/WinXP layout), cursor_id still accepts the cursor.
		w32_ram(&mut ram, (cur_pa - 4) >> 2, 0);
		assert_eq!(
			NtLogicalCursorSuppressor::cursor_id(&ram, root, WIN2K_LOGICAL_LAYOUT, cur_va),
			Some(OCR_FIRST)
		);
	}

	#[test]
	fn nt_logical_cursor_suppressor_resolves_split_gdi_table_pages() {
		// Reproduces Windows 2000 win2k.vds where gpentHmgr (VA 0xa01b0000) spans non-contiguous
		// physical pages: page 0 (indices 0x000..0x0FF) at 0x5000 and page 1 (0x100..0x1FF,
		// holding OCR_NORMAL arrow handle 0x0a050113) at 0x7000.
		let mut ram = vec![0u8; 0x10000];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let page0_pa = 0x5000usize;
		let page1_pa = 0x7000usize;
		let surf0_pa = 0x8000usize;
		let surf1_pa = 0x9000usize;
		let table_va = 0xA01B_0000u32;
		let surf0_va = 0xE190_0000u32;
		let surf1_va = 0xE190_1000u32;
		let pt_surf_pa = 0x3000usize;

		// Map VA 0xa01b0000 -> PA 0x5000 and VA 0xa01b1000 -> PA 0x7000.
		w32_ram(&mut ram, (pd_pa >> 2) + (table_va >> 22) as usize, (pt_pa as u32) | 0x3);
		w32_ram(&mut ram, (pt_pa >> 2) + (((table_va >> 12) & 0x3FF) as usize), (page0_pa as u32) | 0x3);
		w32_ram(&mut ram, (pt_pa >> 2) + ((((table_va + 0x1000) >> 12) & 0x3FF) as usize), (page1_pa as u32) | 0x3);
		// Map SURFOBJ pages.
		w32_ram(&mut ram, (pd_pa >> 2) + (surf0_va >> 22) as usize, (pt_surf_pa as u32) | 0x3);
		w32_ram(&mut ram, (pt_surf_pa >> 2) + (((surf0_va >> 12) & 0x3FF) as usize), (surf0_pa as u32) | 0x3);
		w32_ram(&mut ram, (pt_surf_pa >> 2) + (((surf1_va >> 12) & 0x3FF) as usize), (surf1_pa as u32) | 0x3);

		// Two page-0 handles (0x4d0500d8, 0x090500e6) and one page-1 arrow handle (0x0a050113).
		let h_p0a = 0x4D05_00D8u32;
		let h_p0b = 0x0905_00E6u32;
		let h_p1 = 0x0A05_0113u32;

		w32_ram(&mut ram, (page0_pa + 0xD8 * 16) >> 2, surf0_va);
		w32_ram(&mut ram, (page0_pa + 0xD8 * 16 + 8) >> 2, 0x0005_4D05);
		w32_ram(&mut ram, (surf0_pa) >> 2, h_p0a);

		w32_ram(&mut ram, (page0_pa + 0xE6 * 16) >> 2, surf0_va + 0x100);
		w32_ram(&mut ram, (page0_pa + 0xE6 * 16 + 8) >> 2, 0x0005_0905);
		w32_ram(&mut ram, (surf0_pa + 0x100) >> 2, h_p0b);

		w32_ram(&mut ram, (page1_pa + 0x13 * 16) >> 2, surf1_va);
		w32_ram(&mut ram, (page1_pa + 0x13 * 16 + 8) >> 2, 0x0005_0A05);
		w32_ram(&mut ram, (surf1_pa) >> 2, h_p1);

		let root = PageRoot { mode: PageMode::P32, root_pa: pd_pa, quad: 0 };
		let (base_pa, found_va, pages) =
			NtLogicalCursorSuppressor::find_gdi_table(&ram, root, &[h_p1, h_p0a, h_p0b]);
		assert_eq!(base_pa, Some(page0_pa));
		assert_eq!(found_va, Some(table_va));
		assert_eq!(pages.get(&0), Some(&page0_pa));
		assert_eq!(pages.get(&1), Some(&page1_pa));
		assert_eq!(
			NtLogicalCursorSuppressor::gdi_entry_pa(&ram, root, base_pa, found_va, &pages, h_p1),
			Some(page1_pa + 0x13 * 16)
		);
		assert_eq!(
			NtLogicalCursorSuppressor::gdi_entry_pa(&ram, root, base_pa, found_va, &pages, h_p0a),
			Some(page0_pa + 0xD8 * 16)
		);
	}

	#[test]
	fn mouse_engine_reports_guest_cursor_suppressed_transitions() {
		let mut me = MouseEngine::default();
		assert!(!me.is_guest_cursor_suppressed());
		me.legacy_cursor.suppressed = true;
		assert!(me.is_guest_cursor_suppressed());
		me.legacy_cursor.suppressed = false;
		assert!(!me.is_guest_cursor_suppressed());
	}

	#[test]
	fn legacy_cursor_sync_skipped_on_1024mib_nt_ram_even_without_nt61_era() {
		use crate::guest_windows::{Era, Paging, Root};

		// Minimal 1024 MiB RAM buffer with a synthetic NT 5.1 desktop window + input queue
		// whose iCursorLevel is 0. Without !skip_legacy_nt_scan on legacy_cursor.sync,
		// set_host_dom_cursor_active, poll_cursor_suppression_with_cpu, and
		// suppress_cursors_immediately_with_cpu would overwrite iCursorLevel to -1.
		let mut ram = vec![0u8; 1024 * 1024 * 1024];
		let pd_pa = 0x0010_0000usize;
		let pt_pa = 0x0010_1000usize;
		let desk_va = 0x8020_0000u32;
		let desk_pa = 0x0020_0000usize;
		let win_va = 0x8020_0400u32;
		let win_pa = 0x0020_0400usize;
		let ti_va = 0x8020_1000u32;
		let ti_pa = 0x0020_1000usize;
		let pq_va = 0x8020_2000u32;
		let pq_pa = 0x0020_2000usize;
		let rpdesk_va = 0x8020_3000u32;
		let level_pa = pq_pa + 0xe8;

		// Map 0x8020_0000..0x8020_3000 -> 0x0020_0000..0x0020_3000.
		let pde_idx = (desk_va >> 22) as usize;
		let pte_base = ((desk_va >> 12) & 0x3ff) as usize;
		ram[pd_pa + pde_idx * 4..pd_pa + pde_idx * 4 + 4].copy_from_slice(&((pt_pa as u32) | 0x3).to_le_bytes());
		for k in 0..3usize {
			let pa = (desk_pa + k * 0x1000) as u32;
			ram[pt_pa + (pte_base + k) * 4..pt_pa + (pte_base + k) * 4 + 4].copy_from_slice(&(pa | 0x3).to_le_bytes());
		}

		// Nt51 layout: pti +0x08, rpdesk +0x0c, self +0x10, fnid +0x2a, next +0x2c, child +0x38, rcWindow +0x40.
		ram[desk_pa + 0x0c..desk_pa + 0x10].copy_from_slice(&rpdesk_va.to_le_bytes());
		ram[desk_pa + 0x10..desk_pa + 0x14].copy_from_slice(&desk_va.to_le_bytes());
		ram[desk_pa + 0x2a..desk_pa + 0x2c].copy_from_slice(&0x029du16.to_le_bytes()); // FNID_DESKTOP
		ram[desk_pa + 0x38..desk_pa + 0x3c].copy_from_slice(&win_va.to_le_bytes());
		ram[desk_pa + 0x40 + 8..desk_pa + 0x40 + 12].copy_from_slice(&800i32.to_le_bytes());
		ram[desk_pa + 0x40 + 12..desk_pa + 0x40 + 16].copy_from_slice(&600i32.to_le_bytes());
		// Top-level child window pointing to ti_va and rpdesk_va.
		ram[win_pa + 0x08..win_pa + 0x0c].copy_from_slice(&ti_va.to_le_bytes());
		ram[win_pa + 0x0c..win_pa + 0x10].copy_from_slice(&rpdesk_va.to_le_bytes());
		ram[win_pa + 0x10..win_pa + 0x14].copy_from_slice(&win_va.to_le_bytes());
		// Verify find_queue_vas layout: ti->rpdesk matches win->rpdesk at offset +0x30 (ti_pq_before_rpdesk = 12).
		let rpdesk_off = 0x30usize;
		ram[ti_pa + rpdesk_off..ti_pa + rpdesk_off + 4].copy_from_slice(&rpdesk_va.to_le_bytes());
		ram[ti_pa + rpdesk_off - 12..ti_pa + rpdesk_off - 8].copy_from_slice(&pq_va.to_le_bytes());
		// Queue iCursorLevel = 0.
		ram[level_pa..level_pa + 4].copy_from_slice(&0i32.to_le_bytes());

		let root = Root {
			era: Era::Nt51,
			desktop_phys: desk_pa,
			desktop_va: desk_va,
			paging: Paging::X86(pd_pa),
			heap_base: 0,
			text_base: None,
			atom_base: None,
			width: 800,
			height: 600,
		};

		// Sanity check that LegacyCursorSuppressor alone WOULD find and clobber this queue level.
		let found = guest_windows::find_cursor_level_addrs(&ram, &root);
		assert_eq!(found, Some(vec![level_pa]));

		let mut engine = MouseEngine::default();
		let mut svga = Svga::new(4 * 1024 * 1024);
		engine.router.host_dom_cursor_active = true;

		engine.set_host_dom_cursor_active(true, &mut svga, &mut ram, Some(&root));
		assert_eq!(i32::from_le_bytes(ram[level_pa..level_pa + 4].try_into().unwrap()), 0);
		assert!(!engine.legacy_cursor.is_suppressed());

		let _ = engine.poll_cursor_suppression_with_cpu(&mut ram, Some(&root), pd_pa as u32, false);
		assert_eq!(i32::from_le_bytes(ram[level_pa..level_pa + 4].try_into().unwrap()), 0);
		assert!(!engine.legacy_cursor.is_suppressed());

		let _ = engine.suppress_cursors_immediately_with_cpu(&mut ram, Some(&root), pd_pa as u32, false);
		assert_eq!(i32::from_le_bytes(ram[level_pa..level_pa + 4].try_into().unwrap()), 0);
		assert!(!engine.legacy_cursor.is_suppressed());

		// Also verify the direct LegacyCursorSuppressor path still suppresses when called directly.
		assert_eq!(engine.legacy_cursor.sync(&mut ram, Some(&root), true), 1);
		assert_eq!(i32::from_le_bytes(ram[level_pa..level_pa + 4].try_into().unwrap()), -1);
		assert!(engine.legacy_cursor.is_suppressed());
	}

	#[test]
	fn move_rel_and_set_buttons_do_not_warp_to_center_without_pos() {
		use vibe_io::hid::VmportRegs;

		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));

		// Activate VmMouse absolute mode via VMware backdoor command.
		let mut vmmouse = VmMouse::new();
		let mut regs = VmportRegs {
			eax: 0x564D_5868, // VMMOUSE_MAGIC
			ebx: 0x5342_4152, // VMMOUSE_SUBCMD_REQUEST_ABSOLUTE
			ecx: 41,          // VMMOUSE_CMD_ABSPOINTER_COMMAND
			edx: 0x5658,
			esi: 0,
			edi: 0,
			ebp: 0,
		};
		assert!(vmmouse.handle_backdoor(&mut regs));
		assert!(vmmouse.is_absolute_active());

		let mut router = MouseRouter::default();
		assert_eq!(router.last_pos(), None);

		// Pure button click before any move_abs must not warp or lock last_pos to screen center.
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			let tr = router.set_buttons_with_vmmouse(&mut targets, Some(&mut vmmouse), 1);
			assert_eq!(tr, MouseTransport::VmMouse);
		}
		assert_eq!(router.last_pos(), None);
		assert_eq!((vmmouse.last_x(), vmmouse.last_y()), (0, 0), "no center warp on initial click");

		// Relative move before any move_abs must use a relative packet, not warp to (400+10, 300+5).
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			let tr = router.move_rel_with_vmmouse(&mut targets, Some(&mut vmmouse), 10.0, 5.0, 0);
			assert_eq!(tr, MouseTransport::VmMouse);
		}
		assert_eq!(router.last_pos(), None);
		assert_eq!((vmmouse.last_x(), vmmouse.last_y()), (0, 0), "no center warp on relative move without pos");

		// Establish an absolute coordinate, then verify move_rel tracks relative to it.
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			router.move_abs_with_vmmouse(&mut targets, Some(&mut vmmouse), 120.0, 80.0, 0);
			router.move_rel_with_vmmouse(&mut targets, Some(&mut vmmouse), 15.0, 20.0, 0);
		}
		assert_eq!(router.last_pos(), Some((135, 100)));

		// Resolution change resets last_x/last_y; subsequent move_rel must not warp to new center (512, 384).
		let before_x = vmmouse.last_x();
		let before_y = vmmouse.last_y();
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 1024,
				screen_h: 768,
			};
			router.move_rel_with_vmmouse(&mut targets, Some(&mut vmmouse), 4.0, 4.0, 0);
		}
		assert_eq!(router.last_pos(), None);
		assert_eq!((vmmouse.last_x(), vmmouse.last_y()), (before_x, before_y), "no center warp after resolution change");

		// VBoxVmmDev: set_buttons without established pos must not warp to center.
		vmm.mouse_features = 1;
		let mut vmm_router = MouseRouter::default();
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 1024,
				screen_h: 768,
			};
			let tr = vmm_router.set_buttons(&mut targets, 1);
			assert_eq!(tr, MouseTransport::VBoxVmmDev);
		}
		assert_eq!(vmm_router.last_pos(), None);
	}

	fn drain_ps2_3byte_packets(chip: &mut Chipset) -> Vec<(i32, i32, u8)> {
		let mut out = Vec::new();
		while chip.kbd_queue_len().1 >= 3 {
			let b0 = chip.in8(0x60);
			let b1 = chip.in8(0x60);
			let b2 = chip.in8(0x60);
			assert_eq!(b0 & 0x08, 0x08);
			let dx = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
			let dy = if (b0 & 0x20) != 0 { (b2 as i32) - 256 } else { b2 as i32 };
			out.push((dx, dy, b0 & 7));
		}
		assert_eq!(chip.kbd_queue_len().1, 0);
		out
	}

	fn sim_wince_displacement(pkts: &[(i32, i32, u8)]) -> (i32, i32) {
		let mut x = 0i32;
		let mut y = 0i32;
		for &(dx, dy, _) in pkts {
			x += if dx.abs() >= 7 { dx * 2 } else { dx };
			y += if dy.abs() >= 7 { dy * 2 } else { dy };
		}
		(x, y)
	}

	#[test]
	fn wince_mode_compensates_2x_accel_for_exact_pixel_move() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		let mut router = MouseRouter::default();
		router.set_wince_mode(true);
		router.set_last_pos(100.0, 100.0);

		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			router.move_abs(&mut targets, 120.0, 110.0, 0)
		};
		assert_eq!(tr, MouseTransport::Ps2Aux);
		let pkts = drain_ps2_3byte_packets(&mut chip);
		// dx=+20 -> 1 packet of +10 (CE 2x => +20); dy=-10 -> -6, -4 (CE 1x => -10).
		assert_eq!(pkts, vec![(10, -6, 0), (0, -4, 0)]);
		assert_eq!(sim_wince_displacement(&pkts), (20, -10));
	}

	#[test]
	fn wince_mode_splits_large_deltas_without_overshoot_and_preserves_button_edges() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		let mut router = MouseRouter::default();
		router.set_wince_mode(true);
		router.set_last_pos(100.0, 100.0);

		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			router.move_abs(&mut targets, 580.0, 110.0, 1);
		}
		let pkts = drain_ps2_3byte_packets(&mut chip);
		for (dx, dy, _) in &pkts {
			assert!((-127..=127).contains(dx));
			assert!((-127..=127).contains(dy));
		}
		assert_eq!(sim_wince_displacement(&pkts), (480, -10));
		assert_eq!(pkts.last().map(|p| p.2), Some(1));
		for &(_, _, btn) in &pkts[..pkts.len() - 1] {
			assert_eq!(btn, 0);
		}
		// Exhaustive single-axis exactness and zero overshoot check for -832..=832.
		for target in -832..=832 {
			let mut rem = target;
			let mut moved_total = 0;
			let mut packets = 0;
			while rem != 0 {
				let (step, moved) = MouseRouter::wince_axis_step(rem);
				assert!((-127..=127).contains(&step));
				assert_ne!(step, 0);
				assert_eq!(moved, if step.abs() >= 7 { step * 2 } else { step });
				assert!(moved.abs() <= rem.abs(), "overshoot for target={target} rem={rem} moved={moved}");
				assert_eq!(moved.signum(), rem.signum());
				rem -= moved;
				moved_total += moved;
				packets += 1;
				assert!(packets <= 16, "too many packets for target={target}");
			}
			assert_eq!(moved_total, target);
		}
	}

	#[test]
	fn wince_mode_homing_stays_within_127_range() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		let mut router = MouseRouter::default();
		router.set_wince_mode(true);
		{
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 640,
				screen_h: 480,
			};
			router.move_abs(&mut targets, 40.0, 460.0, 1);
		}
		let pkts = drain_ps2_3byte_packets(&mut chip);
		assert!(!pkts.is_empty());
		for (dx, dy, _) in &pkts {
			assert!((-127..=127).contains(dx), "homing dx={dx} out of range");
			assert!((-127..=127).contains(dy), "homing dy={dy} out of range");
		}
		// Final packet carries the button press after homing and positioning complete.
		assert_eq!(pkts.last().copied(), Some((0, 0, 1)));
		for &(_, _, btn) in &pkts[..pkts.len() - 1] {
			assert_eq!(btn, 0);
		}
		// Net displacement = homing (-672, +512) + target (+40, -460) = (-632, +52).
		assert_eq!(sim_wince_displacement(&pkts), (-632, 52));
	}

	#[test]
	fn wince_mode_prefers_ps2_over_usb_tablet() {
		let (_ram, _irq, mut chip, _svga, serial, inport, mut usb, vmm, _bios, win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		usb.import(&serde_json::json!({
			"usbCmd": 1,
			"portSc1": 0x05,
			"configuration": 1,
			"frBaseAdd": 0x1000
		}));
		assert!(usb.is_active());

		let mut router = MouseRouter::default();
		assert_eq!(
			router.select_transport(&chip, &serial, &inport, &usb, &vmm, &win32k),
			MouseTransport::UsbTablet
		);
		router.set_wince_mode(true);
		assert_eq!(
			router.select_transport(&chip, &serial, &inport, &usb, &vmm, &win32k),
			MouseTransport::Ps2Aux
		);
	}

	#[test]
	fn wince_pic_vector_base_prefers_ps2_over_usb_tablet_even_without_flag() {
		let (mut ram, mut irq, mut chip, mut svga, mut serial, mut inport, mut usb, mut vmm, mut bios, mut win32k) = make_test_hw();
		chip.set_aux_state(true, true, Some(true));
		chip.pic[0].vector_base = 0x40;
		chip.pic[1].vector_base = 0x48;
		usb.import(&serde_json::json!({
			"usbCmd": 1,
			"portSc1": 0x05,
			"configuration": 1,
			"frBaseAdd": 0x1000
		}));
		assert!(usb.is_active());

		let mut router = MouseRouter::default();
		assert!(!router.wince_mode());
		assert_eq!(
			router.select_transport(&chip, &serial, &inport, &usb, &vmm, &win32k),
			MouseTransport::Ps2Aux
		);
		router.set_last_pos(100.0, 100.0);
		let tr = {
			let mut targets = MouseTargets {
				ram: &mut ram,
				irq: &mut irq,
				now_ns: 0,
				chip: &mut chip,
				svga: &mut svga,
				serial_mouse: &mut serial,
				inport_mouse: &mut inport,
				usb_tablet: &mut usb,
				vmm_dev: &mut vmm,
				bios: &mut bios,
				win32k: &mut win32k,
				screen_w: 800,
				screen_h: 600,
			};
			router.move_abs(&mut targets, 120.0, 110.0, 1)
		};
		assert_eq!(tr, MouseTransport::Ps2Aux);
		let pkts = drain_ps2_3byte_packets(&mut chip);
		assert_eq!(sim_wince_displacement(&pkts), (20, -10));
		assert_eq!(pkts.last().map(|p| p.2), Some(1));
	}

	#[test]
	fn wince_gpe_cursor_suppressor_sets_only_disabled_flag_and_restores() {
		let off = WinCeGpeCursorSuppressor::KNOWN_GPE_OFFSETS[0]; // WinCE 3.0
		let mut ram = vec![0u8; off + 32];
		// m_CursorVisible = 1, m_CursorDisabled = 0
		ram[off - 8..off - 4].copy_from_slice(&1u32.to_le_bytes());
		ram[off - 4..off].copy_from_slice(&0u32.to_le_bytes());
		// 32x32 rect at (100, 120) with hotspot (0, 0)
		ram[off..off + 4].copy_from_slice(&100i32.to_le_bytes());
		ram[off + 4..off + 8].copy_from_slice(&120i32.to_le_bytes());
		ram[off + 8..off + 12].copy_from_slice(&132i32.to_le_bytes());
		ram[off + 12..off + 16].copy_from_slice(&152i32.to_le_bytes());
		ram[off + 16..off + 20].copy_from_slice(&32i32.to_le_bytes());
		ram[off + 20..off + 24].copy_from_slice(&32i32.to_le_bytes());
		ram[off + 24..off + 28].copy_from_slice(&0i32.to_le_bytes());
		ram[off + 28..off + 32].copy_from_slice(&0i32.to_le_bytes());

		let mut sup = WinCeGpeCursorSuppressor::default();
		assert!(sup.sync(&mut ram, true));
		assert!(sup.is_suppressed());
		assert_eq!(u32::from_le_bytes(ram[off - 8..off - 4].try_into().unwrap()), 1, "m_CursorVisible must stay 1 for CursorOff");
		assert_eq!(u32::from_le_bytes(ram[off - 4..off].try_into().unwrap()), 0, "m_CursorDisabled must stay 0 for CursorOff");
		assert_eq!(i32::from_le_bytes(ram[off + 16..off + 20].try_into().unwrap()), 0, "m_CursorSize.cx must be zeroed");
		assert_eq!(i32::from_le_bytes(ram[off + 20..off + 24].try_into().unwrap()), 0, "m_CursorSize.cy must be zeroed");

		assert!(!sup.sync(&mut ram, false));
		assert!(!sup.is_suppressed());
		assert_eq!(u32::from_le_bytes(ram[off - 8..off - 4].try_into().unwrap()), 1);
		assert_eq!(i32::from_le_bytes(ram[off + 16..off + 20].try_into().unwrap()), 32, "m_CursorSize.cx must restore to 32");
		assert_eq!(i32::from_le_bytes(ram[off + 20..off + 24].try_into().unwrap()), 32, "m_CursorSize.cy must restore to 32");
	}

	#[test]
	fn reactos_cursor_suppressor_patches_only_draw_routine_and_restores() {
		let pa = ReactOsCursorSuppressor::KNOWN_DRAW_PA;
		let mut ram = vec![0u8; pa + 32];
		ram[pa..pa + ReactOsCursorSuppressor::DRAW_PROLOGUE.len()]
			.copy_from_slice(&ReactOsCursorSuppressor::DRAW_PROLOGUE);

		let mut sup = ReactOsCursorSuppressor::default();
		assert!(sup.sync(&mut ram, true));
		assert!(sup.is_suppressed());
		assert_eq!(&ram[pa..pa + 3], &[0xc2, 0x08, 0x00]);
		assert_eq!(sup.take_dirty_code_writes(), vec![(pa as u64, 3)]);

		// Re-syncing while already suppressed does not emit duplicate dirty writes.
		assert!(sup.sync(&mut ram, true));
		assert!(sup.take_dirty_code_writes().is_empty());

		assert!(!sup.sync(&mut ram, false));
		assert!(!sup.is_suppressed());
		assert_eq!(&ram[pa..pa + 3], &ReactOsCursorSuppressor::DRAW_PROLOGUE[..3]);
		assert_eq!(sup.take_dirty_code_writes(), vec![(pa as u64, 3)]);
	}

	#[test]
	fn winnt31_vga_cursor_suppressor_patches_and_restores() {
		let entry = WinNt31VgaCursorSuppressor::KNOWN_ENTRY_PA;
		let patch = entry + WinNt31VgaCursorSuppressor::PATCH_REL;
		let target = entry + WinNt31VgaCursorSuppressor::HIDE_TARGET_REL;
		let mut ram = vec![0u8; target + 16];
		ram[entry..entry + 16].copy_from_slice(&WinNt31VgaCursorSuppressor::ENTRY_PROLOGUE);
		ram[patch..patch + 3].copy_from_slice(&WinNt31VgaCursorSuppressor::ORIG_PATCH_BYTES);
		ram[patch + 3..patch + 8].copy_from_slice(&WinNt31VgaCursorSuppressor::POST_PATCH_SIG);
		ram[target..target + 4].copy_from_slice(&WinNt31VgaCursorSuppressor::HIDE_TARGET_SIG);

		let mut sup = WinNt31VgaCursorSuppressor::default();
		assert!(sup.sync(&mut ram, true));
		assert!(sup.is_suppressed());
		assert_eq!(&ram[patch..patch + 3], &WinNt31VgaCursorSuppressor::JMP_HIDE);
		assert_eq!(sup.take_dirty_code_writes(), vec![(patch as u64, 3)]);

		assert!(sup.sync(&mut ram, true));
		assert!(sup.take_dirty_code_writes().is_empty());

		assert!(!sup.sync(&mut ram, false));
		assert!(!sup.is_suppressed());
		assert_eq!(&ram[patch..patch + 3], &WinNt31VgaCursorSuppressor::ORIG_PATCH_BYTES);
		assert_eq!(sup.take_dirty_code_writes(), vec![(patch as u64, 3)]);
	}

	#[test]
	fn freegem_cursor_suppressor_patches_and_restores() {
		let mut ram = vec![0u8; FreeGemCursorSuppressor::UNDRAW_CUR_PA + 32];
		ram[FreeGemCursorSuppressor::ZYXG_SIG_PA..FreeGemCursorSuppressor::ZYXG_SIG_PA + 4]
			.copy_from_slice(FreeGemCursorSuppressor::ZYXG_SIG);
		ram[FreeGemCursorSuppressor::DRAW_CUR_PA..FreeGemCursorSuppressor::DRAW_CUR_PA + 16]
			.copy_from_slice(&FreeGemCursorSuppressor::DRAW_PROLOGUE);
		ram[FreeGemCursorSuppressor::UNDRAW_CUR_PA..FreeGemCursorSuppressor::UNDRAW_CUR_PA + 16]
			.copy_from_slice(&FreeGemCursorSuppressor::UNDRAW_PROLOGUE);
		ram[FreeGemCursorSuppressor::PS2_STI_SIG_PA..FreeGemCursorSuppressor::PS2_STI_SIG_PA + 13]
			.copy_from_slice(&FreeGemCursorSuppressor::PS2_STI_SIG);

		let mut sup = FreeGemCursorSuppressor::default();
		assert!(sup.sync(&mut ram, true));
		assert!(sup.is_suppressed());
		assert_eq!(ram[FreeGemCursorSuppressor::DRAW_CUR_PA], 0xC3);
		assert_eq!(ram[FreeGemCursorSuppressor::UNDRAW_CUR_PA], 0xC3);
		assert_eq!(ram[FreeGemCursorSuppressor::PS2_STI_PA], 0x90);
		assert_eq!(
			sup.take_dirty_code_writes(),
			vec![
				(FreeGemCursorSuppressor::DRAW_CUR_PA as u64, 1),
				(FreeGemCursorSuppressor::UNDRAW_CUR_PA as u64, 1),
				(FreeGemCursorSuppressor::PS2_STI_PA as u64, 1),
			]
		);

		assert!(sup.sync(&mut ram, true));
		assert!(sup.take_dirty_code_writes().is_empty());

		assert!(!sup.sync(&mut ram, false));
		assert!(!sup.is_suppressed());
		assert_eq!(ram[FreeGemCursorSuppressor::DRAW_CUR_PA], 0xC7);
		assert_eq!(ram[FreeGemCursorSuppressor::UNDRAW_CUR_PA], 0x2E);
		assert_eq!(ram[FreeGemCursorSuppressor::PS2_STI_PA], 0xFB);
		assert_eq!(
			sup.take_dirty_code_writes(),
			vec![
				(FreeGemCursorSuppressor::DRAW_CUR_PA as u64, 1),
				(FreeGemCursorSuppressor::UNDRAW_CUR_PA as u64, 1),
				(FreeGemCursorSuppressor::PS2_STI_PA as u64, 1),
			]
		);
	}

	#[test]
	fn modern_cursor_try_blank_surface_atomic_plan_writes_zero_bytes_on_partial_map() {
		let mut ram = vec![0u8; 16 * 4096];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let bmobj_pa = 0x3000usize;
		let live_pool_pa = 0x4000usize;
		let pv_va = 0xFF92_30A0u32; // spans into 0xFF92_4000 (unmapped second page)

		// Map only the first page (0xFF92_3000 -> live_pool_pa) and leave 0xFF92_4000 unmapped.
		w32_ram(&mut ram, (pd_pa >> 2) + ((pv_va >> 22) & 0x3FF) as usize, (pt_pa as u32) | 1);
		w32_ram(&mut ram, (pt_pa >> 2) + ((pv_va >> 12) & 0x3FF) as usize, (live_pool_pa as u32) | 1);

		// Non-inline sentinel pattern (delta = 0 after shifting bmobj_pa to 0x30A0) so we specifically
		// exercise Part A's atomic chunk-plan check without being short-circuited by the inline check.
		let bmobj_non_inline = bmobj_pa + 0xA0;
		let h = (GDI_TYPE_BITMAP << 16) | 0x017A;
		let sw = bmobj_non_inline >> 2;
		w32_ram(&mut ram, sw, h);
		w32_ram(&mut ram, sw + 5, h);
		w32_ram(&mut ram, sw + 8, 32);
		w32_ram(&mut ram, sw + 9, 32);
		w32_ram(&mut ram, sw + 10, 4096);
		w32_ram(&mut ram, sw + 11, pv_va);

		ram[live_pool_pa + 0xA0..live_pool_pa + 0x1000].fill(0x5A);

		let mut sup = ModernCursorSuppressor::default();
		sup.color_handles.insert(h);
		let root = PageRoot { mode: PageMode::P32, root_pa: pd_pa, quad: 0 };
		assert!(!sup.try_blank_surface_at(&mut ram[..], root, sw));
		assert_eq!(sup.blanked_chunk_count(), 0);
		assert!(!sup.blanked_handles.contains(&h));
		assert!(ram[live_pool_pa + 0xA0..live_pool_pa + 0x1000].iter().all(|&b| b == 0x5A));
	}

	#[test]
	fn modern_cursor_selects_session_pd_matching_inline_bmobj_over_stale_pd() {
		let mut ram = vec![0u8; 24 * 4096];
		let stale_pd_pa = 0x1000usize; // lower PA (would have won .first())
		let stale_pt_pa = 0x2000usize;
		let good_pd_pa = 0x3000usize;
		let good_pt_pa = 0x4000usize;
		let cur_pa = 0x5000usize;
		let bmobj_pa = 0x6000usize;
		let decoy_pool_pa = 0x7000usize;
		let pair_pa = 0x8000usize;
		let gasyscur_pa = 0x9000usize;

		let cur_va = 0xFF83_3878u32;
		let pv_va = 0xFF92_30A0u32;
		let bmobj_va = 0xFF92_3000u32;
		let cur_pa_obj = cur_pa + 0x878;

		// Both PDs map the anchor cursor page to cur_pa, but stale_pd maps bmobj_va to decoy_pool_pa
		// while good_pd maps bmobj_va directly to bmobj_pa (matching inline pvBits!).
		for (pd, pt, mapped_bm) in [
			(stale_pd_pa, stale_pt_pa, decoy_pool_pa),
			(good_pd_pa, good_pt_pa, bmobj_pa),
		] {
			w32_ram(&mut ram, (pd >> 2) + ((cur_va >> 22) & 0x3FF) as usize, (pt as u32) | 1);
			w32_ram(&mut ram, (pt >> 2) + ((cur_va >> 12) & 0x3FF) as usize, (cur_pa as u32) | 1);
			w32_ram(&mut ram, (pt >> 2) + ((bmobj_va >> 12) & 0x3FF) as usize, (mapped_bm as u32) | 1);
		}
		// Only good_pd maps the second page of the 4096-byte bitmap at pv_va + 0xF60.
		let bmobj_page2_pa = 0xA000usize;
		w32_ram(&mut ram, (good_pt_pa >> 2) + (((bmobj_va + 0x1000) >> 12) & 0x3FF) as usize, (bmobj_page2_pa as u32) | 1);

		let h_color = (GDI_TYPE_BITMAP << 16) | 0x0728;
		// Win7/Vista-layout USCU cursor (no pSelf, POOL_TAG_USCU at base - 4).
		let cw = cur_pa_obj >> 2;
		w32_ram(&mut ram, cw - 1, POOL_TAG_USCU);
		w32_ram(&mut ram, cw + 6, OCR_FIRST);
		w32_ram(&mut ram, cw + 7, (RT_CURSOR << 16) | 0xC001);
		w32_ram(&mut ram, cw + 11, h_color);

		// gasyscur entry so win7 cursor VA registers in by_va.
		w32_ram(&mut ram, gasyscur_pa >> 2, OCR_FIRST);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 1, cur_va);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 2, OCR_FIRST + 1);
		w32_ram(&mut ram, (gasyscur_pa >> 2) + 3, 0xFF83_4000);

		// Inline BMOBJ at bmobj_pa with pvBits at +0xA0 (cj = 4096).
		let bw = bmobj_pa >> 2;
		w32_ram(&mut ram, bw, h_color);
		w32_ram(&mut ram, bw + 5, h_color);
		w32_ram(&mut ram, bw + 8, 32);
		w32_ram(&mut ram, bw + 9, 32);
		w32_ram(&mut ram, bw + 10, 4096);
		w32_ram(&mut ram, bw + 11, pv_va);
		ram[bmobj_pa + 0xA0..bmobj_pa + 0x1000].fill(0x77);
		ram[bmobj_page2_pa..bmobj_page2_pa + 0xA0].fill(0x77);
		ram[decoy_pool_pa + 0xA0..decoy_pool_pa + 0x1000].fill(0xCC);

		w32_ram(&mut ram, pair_pa >> 2, cur_va);
		w32_ram(&mut ram, (pair_pa >> 2) + 1, cur_va);
		w32_ram(&mut ram, (pair_pa >> 2) + 6, 400);
		w32_ram(&mut ram, (pair_pa >> 2) + 7, 300);

		let mut sup = ModernCursorSuppressor::default();
		let shape = sup.suppress_immediately(&mut ram, Some((400, 300)), true);
		assert_eq!(shape.and_then(|s| s.name), Some("arrow"));
		assert_eq!(sup.page_root.map(|r| r.root_pa), Some(good_pd_pa));
		assert!(sup.is_suppressed());
		assert!(ram[bmobj_pa + 0xA0..bmobj_pa + 0x1000].iter().all(|&b| b == 0x00));
		assert!(ram[bmobj_page2_pa..bmobj_page2_pa + 0xA0].iter().all(|&b| b == 0x00));
		assert!(ram[decoy_pool_pa + 0xA0..decoy_pool_pa + 0x1000].iter().all(|&b| b == 0xCC));
	}

	#[test]
	fn modern_cursor_skips_foreign_session_inline_bmobj_collision() {
		let mut ram = vec![0u8; 16 * 4096];
		let s1_pd_pa = 0x1000usize;
		let s1_pt_pa = 0x2000usize;
		let foreign_bmobj_pa = 0x3000usize;
		let s1_live_pool_pa = 0x4000usize;
		let s1_live_pool_pa2 = 0x5000usize;
		let pv_va = 0xFF92_30A0u32;

		// Even when ALL chunks of foreign pvBits happen to be mapped in Session 1's PD,
		// they map to s1_live_pool_pa (NOT foreign_bmobj_pa), so try_blank_surface_at must reject it.
		w32_ram(&mut ram, (s1_pd_pa >> 2) + ((pv_va >> 22) & 0x3FF) as usize, (s1_pt_pa as u32) | 1);
		w32_ram(&mut ram, (s1_pt_pa >> 2) + ((pv_va >> 12) & 0x3FF) as usize, (s1_live_pool_pa as u32) | 1);
		w32_ram(&mut ram, (s1_pt_pa >> 2) + (((pv_va + 0x1000) >> 12) & 0x3FF) as usize, (s1_live_pool_pa2 as u32) | 1);

		let h = (GDI_TYPE_BITMAP << 16) | 0x0098;
		let bw = foreign_bmobj_pa >> 2;
		w32_ram(&mut ram, bw, h);
		w32_ram(&mut ram, bw + 5, h);
		w32_ram(&mut ram, bw + 8, 32);
		w32_ram(&mut ram, bw + 9, 32);
		w32_ram(&mut ram, bw + 10, 4096);
		w32_ram(&mut ram, bw + 11, pv_va);
		ram[s1_live_pool_pa..s1_live_pool_pa + 4096].fill(0x47);
		ram[s1_live_pool_pa2..s1_live_pool_pa2 + 4096].fill(0x47);

		let mut sup = ModernCursorSuppressor::default();
		sup.color_handles.insert(h);
		let root = PageRoot { mode: PageMode::P32, root_pa: s1_pd_pa, quad: 0 };
		assert!(!sup.try_blank_surface_at(&mut ram[..], root, bw));
		assert!(!sup.surface_pas.contains_key(&h));
		assert_eq!(sup.blanked_chunk_count(), 0);
		assert!(ram[s1_live_pool_pa..s1_live_pool_pa + 4096].iter().all(|&b| b == 0x47));
		assert!(ram[s1_live_pool_pa2..s1_live_pool_pa2 + 4096].iter().all(|&b| b == 0x47));
	}
}
