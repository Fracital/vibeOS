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
use crate::serial_mouse::{InPortMouse, MAX_UNACCEL_MOUSE_STEP, SerialMouse, SubpixelDelta};
use crate::svga::Svga;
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

/// Single-device mouse router with subpixel relative delta conversion.
#[derive(Clone, Debug)]
pub struct MouseRouter {
	pub host_dom_cursor_active: bool,
	pub vmmouse_absolute: bool,
	last_x: Option<f64>,
	last_y: Option<f64>,
	last_screen_w: u32,
	last_screen_h: u32,
	last_buttons: u8,
	subpixel: SubpixelDelta,
	active_transport: MouseTransport,
}

impl Default for MouseRouter {
	fn default() -> Self {
		Self {
			host_dom_cursor_active: true,
			vmmouse_absolute: false,
			last_x: None,
			last_y: None,
			last_screen_w: 0,
			last_screen_h: 0,
			last_buttons: 0,
			subpixel: SubpixelDelta::default(),
			active_transport: MouseTransport::None,
		}
	}
}

impl MouseRouter {
	pub fn reset(&mut self) {
		self.last_x = None;
		self.last_y = None;
		self.last_screen_w = 0;
		self.last_screen_h = 0;
		self.last_buttons = 0;
		self.subpixel.reset();
		self.active_transport = MouseTransport::None;
	}

	pub fn active_transport(&self) -> MouseTransport {
		self.active_transport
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

	/// Splits a PS/2 relative delta `(dx, dy)` (PS/2 Y-up sign) into sequential PS/2 packets:
	/// - Small deltas (up to `MAX_UNACCEL_MOUSE_STEP * MAX_PS2_UNACCEL_PACKETS`, 24 px) use
	///   `MAX_UNACCEL_MOUSE_STEP` (2 px) micro-packets so Windows 9x/NT/2k/XP never applies
	///   ballistic pointer acceleration.
	/// - Large jumps split into `(-127..=127)` signed 8-bit delta packets so they respect the
	///   PS/2 8042 aux queue and guest driver ring-buffer capacity instead of evicting packets.
	fn push_ps2_unaccel(chip: &mut Chipset, dx: i32, dy: i32, buttons: u8, prev_buttons: u8) {
		const MAX_PS2_PACKET_STEP: i32 = 127;
		const MAX_PS2_UNACCEL_PACKETS: i32 = 12;
		let unaccel = MAX_UNACCEL_MOUSE_STEP.max(1);
		let max_delta = dx.abs().max(dy.abs());
		let limit = if max_delta <= unaccel * MAX_PS2_UNACCEL_PACKETS {
			unaccel
		} else {
			MAX_PS2_PACKET_STEP
		};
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
		if vmmouse.map(|vm| vm.is_absolute_active()).unwrap_or(self.vmmouse_absolute) {
			return MouseTransport::VmMouse;
		}
		if usb_tablet.is_active() {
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

	fn sync_bios_mouse(bios: &mut Bios, x: f64, y: f64, buttons: u8) {
		let m = &mut bios.mouse;
		m.x = (x.round() as i32).clamp(m.min_x, m.max_x.max(m.min_x));
		m.y = (y.round() as i32).clamp(m.min_y, m.max_y.max(m.min_y));
		m.buttons = buttons & 7;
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

		let transport = self.select_transport_with_vmmouse(t.chip, t.serial_mouse, t.inport_mouse, t.usb_tablet, t.vmm_dev, t.win32k, vmmouse.as_deref());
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
					if vm.set_absolute_position(tx, ty, w, h, btn, 0) && t.chip.aux_reporting() {
						t.chip.push_mouse(0, 0, btn);
					}
				} else if t.chip.aux_reporting() {
					let (dx, dy) = match (self.last_x, self.last_y) {
						(Some(lx), Some(ly)) => (tx - lx, ty - ly),
						_ => {
							t.chip.push_mouse(-(w as i32 + 32), h as i32 + 32, 0);
							(tx, ty)
						}
					};
					let (ix, iy) = self.subpixel.add(dx, dy);
					if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
						Self::push_ps2_unaccel(t.chip, ix as i32, -(iy as i32), btn, self.last_buttons);
					}
				}
			}
			MouseTransport::UsbTablet => {
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				t.usb_tablet.set_absolute_position(&mut ctx, tx, ty, w as f64, h as f64, btn, 0.0);
			}
			MouseTransport::Ps2Aux => {
				self.dispatch_relative_from_abs(tx, ty, btn, |is_home, ix, iy, b, prev| {
					if is_home {
						t.chip.push_mouse(-(w as i32 + 32), h as i32 + 32, b);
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
						t.serial_mouse.on_pointer_move(&mut ctx, ix, iy, b, MAX_UNACCEL_MOUSE_STEP as f64);
					}
				});
			}
			MouseTransport::InPortMouse => {
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				self.dispatch_relative_from_abs(tx, ty, btn, |is_home, ix, iy, b, _| {
					if is_home {
						t.inport_mouse.reset_fraction();
						t.inport_mouse.on_pointer_move(&mut ctx, -(w as f64 + 32.0), -(h as f64 + 32.0), b);
					} else {
						t.inport_mouse.on_pointer_move(&mut ctx, ix, iy, b);
					}
				});
			}
			MouseTransport::Int33 | MouseTransport::None => {
				Self::sync_bios_mouse(t.bios, tx, ty, btn);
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
		let transport = self.select_transport_with_vmmouse(t.chip, t.serial_mouse, t.inport_mouse, t.usb_tablet, t.vmm_dev, t.win32k, vmmouse.as_deref());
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

		let cur_x = self.last_x.unwrap_or((w / 2) as f64);
		let cur_y = self.last_y.unwrap_or((h / 2) as f64);
		let nx = (cur_x + dx).clamp(0.0, (w - 1) as f64);
		let ny = (cur_y + dy).clamp(0.0, (h - 1) as f64);

		match transport {
			MouseTransport::Win32kHle => {
				t.win32k.push_mouse(nx.round() as i32, ny.round() as i32, btn, 0, w, h);
				if t.chip.kbd_queue_len().1 == 0 {
					t.chip.push_mouse(0, 0, 0);
				}
			}
			MouseTransport::VBoxVmmDev => {
				let vx = scale_to_vmmdev_coord(nx, w);
				let vy = scale_to_vmmdev_coord(ny, h);
				t.vmm_dev.set_mouse_position(t.irq, vx, vy);
				if btn != self.last_buttons && t.chip.aux_reporting() {
					t.chip.push_mouse(0, 0, btn);
				}
			}
			MouseTransport::VmMouse => {
				if let Some(vm) = vmmouse {
					if dx == 0.0 && dy == 0.0 {
						if btn != self.last_buttons && vm.push_relative_packet(0, 0, btn, 0) && t.chip.aux_reporting() {
							t.chip.push_mouse(0, 0, btn);
						}
					} else if vm.set_absolute_position(nx, ny, w, h, btn, 0) && t.chip.aux_reporting() {
						t.chip.push_mouse(0, 0, btn);
					}
				} else if t.chip.aux_reporting() {
					let (ix, iy) = self.subpixel.add(dx, dy);
					if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
						t.chip.push_mouse(ix as i32, -(iy as i32), btn);
					}
				}
			}
			MouseTransport::UsbTablet => {
				let mut ctx = DevCtx { mem: PhysMem { ram: t.ram }, irq: t.irq, dma: None, now_ns: t.now_ns };
				t.usb_tablet.set_absolute_position(&mut ctx, nx, ny, w as f64, h as f64, btn, 0.0);
			}
			MouseTransport::Ps2Aux => {
				let (ix, iy) = self.subpixel.add(dx, dy);
				if ix != 0.0 || iy != 0.0 || btn != self.last_buttons {
					t.chip.push_mouse(ix as i32, -(iy as i32), btn);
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
				Self::sync_bios_mouse(t.bios, nx, ny, btn);
			}
		}

		self.last_x = Some(nx);
		self.last_y = Some(ny);
		self.last_buttons = btn;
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
					if vm.push_relative_packet(0, 0, self.last_buttons, n) && t.chip.aux_reporting() {
						t.chip.push_mouse(0, 0, self.last_buttons);
					}
					true
				} else if t.chip.aux_reporting() {
					t.chip.push_mouse_wheel(n, self.last_buttons)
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
			MouseTransport::Ps2Aux => t.chip.push_mouse_wheel(n, self.last_buttons),
			_ => {
				// If a VBoxVmmDev guest also enabled IntelliMouse PS/2 wheel, allow wheel via PS/2.
				if t.chip.aux_reporting() {
					t.chip.push_mouse_wheel(n, self.last_buttons)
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
const SLICE_WORDS: usize = (32 * 1024 * 1024) >> 2;
const MAX_CANDIDATES: usize = 32;
const POS_WINDOW_WORDS: isize = 0x800 >> 2;
const POOL_TAG_GHAB: u32 = 0x6261_6847;
const POOL_TAG_USCU: u32 = 0x7563_7355;
const GDI_TYPE_BITMAP: u32 = 5;
const MAX_ACON_FRAMES: u32 = 128;
const UNCONFIRMED_LIMIT: u32 = 200;

const KNOWN_PAIR_ADDRESSES: &[usize] = &[
	0x1EDD_86C0, // Tiny 7
	0x01D9_647C, // Tiny 10
	0x0199_DE40, // Tiny 11
	0x03E7_6978, // Tiny 8.1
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

#[derive(Clone, Copy, Debug)]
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

fn find_parent_64(ram: &[u8], num_pages: usize, entry_idx: usize, child_pages: &[usize], is_leaf: bool) -> Vec<usize> {
	let mut out = Vec::new();
	let word_off = entry_idx * 2;
	let child_set: HashSet<usize> = child_pages.iter().copied().collect();
	for p in 0..num_pages {
		let idx = (p << 10) + word_off;
		let lo = r32_ram(ram, idx);
		let hi = r32_ram(ram, idx + 1);
		if (lo & 1) == 0 {
			continue;
		}
		if !is_leaf && (lo & 0x80) != 0 {
			continue;
		}
		if (hi & 0x000F_FFFF) != 0 {
			continue;
		}
		if child_set.contains(&((lo & !0xFFF) as usize)) {
			out.push(p << 12);
		}
	}
	out
}

fn find_parent_32(ram: &[u8], num_pages: usize, entry_idx: usize, child_pages: &[usize], is_leaf: bool) -> Vec<usize> {
	let mut out = Vec::new();
	let child_set: HashSet<usize> = child_pages.iter().copied().collect();
	for p in 0..num_pages {
		let lo = r32_ram(ram, (p << 10) + entry_idx);
		if (lo & 1) == 0 {
			continue;
		}
		if !is_leaf && (lo & 0x80) != 0 {
			continue;
		}
		if child_set.contains(&((lo & !0xFFF) as usize)) {
			out.push(p << 12);
		}
	}
	out
}

fn find_session_page_root(ram: &[u8], is64: bool, va_lo: u32, va_hi: u32, pa: usize) -> Option<PageRoot> {
	let num_pages = ram.len() >> 12;
	if num_pages == 0 || pa >= ram.len() {
		return None;
	}
	let target_page = pa & !0xFFF;
	if !is64 {
		let pts_pae = find_parent_64(ram, num_pages, ((va_lo >> 12) & 0x1FF) as usize, &[target_page], true);
		if !pts_pae.is_empty() {
			let pds_pae = find_parent_64(ram, num_pages, ((va_lo >> 21) & 0x1FF) as usize, &pts_pae, false);
			if let Some(&root_pa) = pds_pae.first() {
				return Some(PageRoot { mode: PageMode::Pae, root_pa, quad: va_lo >> 30 });
			}
		}
		let pts32 = find_parent_32(ram, num_pages, ((va_lo >> 12) & 0x3FF) as usize, &[target_page], true);
		if !pts32.is_empty() {
			let pds32 = find_parent_32(ram, num_pages, ((va_lo >> 22) & 0x3FF) as usize, &pts32, false);
			if let Some(&root_pa) = pds32.first() {
				return Some(PageRoot { mode: PageMode::P32, root_pa, quad: 0 });
			}
		}
		return None;
	}

	let pts = find_parent_64(ram, num_pages, ((va_lo >> 12) & 0x1FF) as usize, &[target_page], true);
	if pts.is_empty() {
		return None;
	}
	let pds = find_parent_64(ram, num_pages, ((va_lo >> 21) & 0x1FF) as usize, &pts, false);
	if pds.is_empty() {
		return None;
	}
	let pdpt_idx = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
	let pdpts = find_parent_64(ram, num_pages, pdpt_idx, &pds, false);
	if pdpts.is_empty() {
		return None;
	}
	let pml4s = find_parent_64(ram, num_pages, ((va_hi >> 7) & 0x1FF) as usize, &pdpts, false);
	pml4s.first().map(|&root_pa| PageRoot { mode: PageMode::X64, root_pa, quad: 0 })
}

fn translate_session_va(ram: &[u8], root: PageRoot, va_lo: u32, va_hi: u32) -> Option<usize> {
	let words = ram.len() >> 2;
	match root.mode {
		PageMode::P32 => {
			let pde_idx = (root.root_pa >> 2) + ((va_lo >> 22) & 0x3FF) as usize;
			if pde_idx >= words {
				return None;
			}
			let pde = r32_ram(ram, pde_idx);
			if (pde & 1) == 0 {
				return None;
			}
			if (pde & 0x80) != 0 {
				let pa = ((pde & !0x3F_FFFF) + (va_lo & 0x3F_FFFF)) as usize;
				return (pa < ram.len()).then_some(pa);
			}
			let pte_idx = ((pde & !0xFFF) as usize >> 2) + ((va_lo >> 12) & 0x3FF) as usize;
			if pte_idx >= words {
				return None;
			}
			let pte = r32_ram(ram, pte_idx);
			if (pte & 1) == 0 {
				return None;
			}
			let pa = ((pte & !0xFFF) + (va_lo & 0xFFF)) as usize;
			(pa < ram.len()).then_some(pa)
		}
		PageMode::Pae => {
			if (va_lo >> 30) != root.quad {
				return None;
			}
			let e2 = (root.root_pa >> 2) + (((va_lo >> 21) & 0x1FF) as usize) * 2;
			if e2 + 1 >= words {
				return None;
			}
			let pde_lo = r32_ram(ram, e2);
			let pde_hi = r32_ram(ram, e2 + 1);
			if (pde_lo & 1) == 0 || (pde_hi & 0x000F_FFFF) != 0 {
				return None;
			}
			if (pde_lo & 0x80) != 0 {
				let pa = ((pde_lo & !0x1F_FFFF) + (va_lo & 0x1F_FFFF)) as usize;
				return (pa < ram.len()).then_some(pa);
			}
			let e1 = ((pde_lo & !0xFFF) as usize >> 2) + (((va_lo >> 12) & 0x1FF) as usize) * 2;
			if e1 + 1 >= words {
				return None;
			}
			let pte_lo = r32_ram(ram, e1);
			let pte_hi = r32_ram(ram, e1 + 1);
			if (pte_lo & 1) == 0 || (pte_hi & 0x000F_FFFF) != 0 {
				return None;
			}
			let pa = ((pte_lo & !0xFFF) + (va_lo & 0xFFF)) as usize;
			(pa < ram.len()).then_some(pa)
		}
		PageMode::X64 => {
			let e4 = (root.root_pa >> 2) + (((va_hi >> 7) & 0x1FF) as usize) * 2;
			if e4 + 1 >= words || (r32_ram(ram, e4) & 1) == 0 || (r32_ram(ram, e4 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pdpt_idx = ((((va_lo >> 30) & 3) | ((va_hi & 0x7F) << 2)) & 0x1FF) as usize;
			let e3 = ((r32_ram(ram, e4) & !0xFFF) as usize >> 2) + pdpt_idx * 2;
			if e3 + 1 >= words || (r32_ram(ram, e3) & 1) == 0 || (r32_ram(ram, e3 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let e2 = ((r32_ram(ram, e3) & !0xFFF) as usize >> 2) + (((va_lo >> 21) & 0x1FF) as usize) * 2;
			if e2 + 1 >= words || (r32_ram(ram, e2) & 1) == 0 || (r32_ram(ram, e2 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pde_lo = r32_ram(ram, e2);
			if (pde_lo & 0x80) != 0 {
				let pa = ((pde_lo & !0x1F_FFFF) + (va_lo & 0x1F_FFFF)) as usize;
				return (pa < ram.len()).then_some(pa);
			}
			let e1 = ((pde_lo & !0xFFF) as usize >> 2) + (((va_lo >> 12) & 0x1FF) as usize) * 2;
			if e1 + 1 >= words || (r32_ram(ram, e1) & 1) == 0 || (r32_ram(ram, e1 + 1) & 0x000F_FFFF) != 0 {
				return None;
			}
			let pa = ((r32_ram(ram, e1) & !0xFFF) + (va_lo & 0xFFF)) as usize;
			(pa < ram.len()).then_some(pa)
		}
	}
}

/// Native Rust modern Windows (7/8.1/10/11) cursor reader and reversible bitmap blanker.
pub struct ModernCursorSuppressor {
	phase: ScanPhase,
	scan_at: usize,
	ptr_bytes: usize,
	by_va: HashMap<u32, Option<CursorObject>>,
	va_high: u32,
	candidates: Vec<usize>,
	pair_pa: Option<usize>,
	failures: u32,
	attempts: u32,
	unconfirmed: u32,
	cursor_records: Vec<CursorRecord>,
	suppress_phase: SuppressPhase,
	page_root: Option<PageRoot>,
	mask_handles: HashSet<u32>,
	mono_mask_handles: HashSet<u32>,
	color_handles: HashSet<u32>,
	blanked_handles: HashSet<u32>,
	surface_pas: HashMap<u32, usize>,
	blanked_chunk_pas: HashSet<usize>,
	surf_scan_at: usize,
	blanked_chunks: Vec<BlankedChunk>,
	suppress_retries: u32,
	win7_layout: bool,
}

impl Default for ModernCursorSuppressor {
	fn default() -> Self {
		Self {
			phase: ScanPhase::Idle,
			scan_at: 0,
			ptr_bytes: 4,
			by_va: HashMap::new(),
			va_high: 0,
			candidates: Vec::new(),
			pair_pa: None,
			failures: 0,
			attempts: 0,
			unconfirmed: 0,
			cursor_records: Vec::new(),
			suppress_phase: SuppressPhase::Idle,
			page_root: None,
			mask_handles: HashSet::new(),
			mono_mask_handles: HashSet::new(),
			color_handles: HashSet::new(),
			blanked_handles: HashSet::new(),
			surface_pas: HashMap::new(),
			blanked_chunk_pas: HashSet::new(),
			surf_scan_at: 0,
			blanked_chunks: Vec::new(),
			suppress_retries: 0,
			win7_layout: false,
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
	}

	fn add_object(&mut self, va: u32, id: u32, acon: bool) {
		match self.by_va.get(&va).copied() {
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
		let words = ram.len() >> 2;
		if words < 24 {
			return;
		}
		let safe_end = to.min(words - 20);
		for i in from.max(16)..safe_end {
			let v = r32_ram(ram, i);
			if !(OCR_FIRST..=OCR_LAST).contains(&v) {
				continue;
			}
			let n1 = r32_ram(ram, i + 1);
			let n2 = r32_ram(ram, i + 2);
			let pa = i * 4;
			if (n1 >> 16) == RT_CURSOR && (n1 & 0xFFFF) >= 0xC000 {
				let self_ptr = r32_ram(ram, i - 2);
				if self_ptr >= 0x8000_0000 && (self_ptr as usize & 0xFFF) == (pa.wrapping_sub(0x20) & 0xFFF) {
					let acon = (r32_ram(ram, i + 3) & CURSORF_ACON) != 0;
					self.add_object(self_ptr, v, acon);
					self.cursor_records.push(CursorRecord {
						pa: pa - 0x20,
						va_lo: self_ptr,
						va_hi: 0,
						id: v,
						win7: false,
						acon,
						hbm_mask: if acon { 0 } else { r32_ram(ram, i + 5) },
						hbm_color: if acon { 0 } else { r32_ram(ram, i + 6) },
						hbm_alpha: if acon { 0 } else { r32_ram(ram, i + 7) },
						hbm_user_alpha: if acon { 0 } else { r32_ram(ram, i + 12) },
						cpcur: if acon { r32_ram(ram, i + 4) } else { 0 },
						aspcur_lo: if acon { r32_ram(ram, i + 6) } else { 0 },
						aspcur_hi: 0,
					});
				} else if r32_ram(ram, i - 7) == POOL_TAG_USCU {
					let acon = (r32_ram(ram, i + 2) & CURSORF_ACON) != 0;
					self.cursor_records.push(CursorRecord {
						pa: pa - 0x18,
						va_lo: 0,
						va_hi: 0,
						id: v,
						win7: true,
						acon,
						hbm_mask: if acon { 0 } else { r32_ram(ram, i + 4) },
						hbm_color: if acon { 0 } else { r32_ram(ram, i + 5) },
						hbm_alpha: if acon { 0 } else { r32_ram(ram, i + 6) },
						hbm_user_alpha: if acon { 0 } else { r32_ram(ram, i + 11) },
						cpcur: if acon { r32_ram(ram, i + 3) } else { 0 },
						aspcur_lo: if acon { r32_ram(ram, i + 5) } else { 0 },
						aspcur_hi: 0,
					});
				}
				continue;
			}
			if n1 == 0 && (n2 >> 16) == RT_CURSOR && (n2 & 0xFFFF) >= 0xC000 {
				let lo = r32_ram(ram, i - 4);
				let hi = r32_ram(ram, i - 3);
				if hi >= 0xFFFF_8000 && (lo as usize & 0xFFF) == (pa.wrapping_sub(0x40) & 0xFFF) {
					self.ptr_bytes = 8;
					self.va_high = hi;
					let acon = (r32_ram(ram, i + 4) & CURSORF_ACON) != 0;
					self.add_object(lo, v, acon);
					self.cursor_records.push(CursorRecord {
						pa: pa - 0x40,
						va_lo: lo,
						va_hi: hi,
						id: v,
						win7: false,
						acon,
						hbm_mask: if acon { 0 } else { r32_ram(ram, i + 6) },
						hbm_color: if acon { 0 } else { r32_ram(ram, i + 8) },
						hbm_alpha: if acon { 0 } else { r32_ram(ram, i + 10) },
						hbm_user_alpha: if acon { 0 } else { r32_ram(ram, i + 16) },
						cpcur: if acon { r32_ram(ram, i + 6) } else { 0 },
						aspcur_lo: if acon { r32_ram(ram, i + 8) } else { 0 },
						aspcur_hi: if acon { r32_ram(ram, i + 9) } else { 0 },
					});
				}
			}
		}
		// Windows 7 x86 gasyscur table: { DWORD id (low word), PCURSOR }
		let g_end = to.min(words.saturating_sub(3));
		for i in from..g_end {
			if (r32_ram(ram, i) & 0xFFFF) != OCR_FIRST || r32_ram(ram, i + 1) < 0x8000_0000 || (r32_ram(ram, i + 2) & 0xFFFF) != OCR_FIRST + 1 {
				continue;
			}
			let mut k = i;
			while k < i + 64 && k + 1 < words {
				let id = r32_ram(ram, k) & 0xFFFF;
				let ptr = r32_ram(ram, k + 1);
				if !(OCR_FIRST..=OCR_LAST).contains(&id) || ptr < 0x8000_0000 {
					break;
				}
				self.by_va.entry(ptr).or_insert(Some(CursorObject { id, acon: id == 32514 || id == 32650 }));
				k += 2;
			}
		}
	}

	fn system_at(&self, ram: &[u8], idx: usize) -> Option<CursorObject> {
		if self.ptr_bytes == 8 && r32_ram(ram, idx + 1) != self.va_high {
			return None;
		}
		self.by_va.get(&r32_ram(ram, idx)).copied().flatten()
	}

	fn is_pair_at(&self, ram: &[u8], idx: usize) -> bool {
		let step = self.ptr_bytes >> 2;
		if self.system_at(ram, idx).is_none() {
			return false;
		}
		r32_ram(ram, idx) == r32_ram(ram, idx + step) && (self.ptr_bytes == 4 || r32_ram(ram, idx + 1) == r32_ram(ram, idx + step + 1))
	}

	fn scan_pairs(&mut self, ram: &[u8], from: usize, to: usize) {
		let step = self.ptr_bytes >> 2;
		let mut i = from - (from % step);
		while i < to && self.candidates.len() < MAX_CANDIDATES {
			if self.is_pair_at(ram, i) {
				let is_ghab = i >= 4 && (1..=4).any(|k| r32_ram(ram, i - k) == POOL_TAG_GHAB);
				if !is_ghab {
					self.candidates.push(i * 4);
				}
			}
			i += step;
		}
	}

	fn confirm_by_position(&self, ram: &[u8], x: u32, y: u32) -> Option<usize> {
		let words = ram.len() >> 2;
		for &pa in &self.candidates {
			let base = (pa >> 2) as isize;
			for k in -POS_WINDOW_WORDS..POS_WINDOW_WORDS {
				let j = base + k;
				if j < 0 || (j as usize) + 1 >= words {
					continue;
				}
				let ju = j as usize;
				if r32_ram(ram, ju) == x && r32_ram(ram, ju + 1) == y {
					return Some(pa);
				}
			}
		}
		None
	}

	fn locate(&mut self, ram: &[u8], pos: Option<(u32, u32)>) -> bool {
		if self.phase == ScanPhase::Ready {
			return true;
		}
		if self.phase == ScanPhase::Failed {
			return false;
		}
		let words = (ram.len() >> 2).saturating_sub(8);
		if words == 0 {
			return false;
		}
		if self.phase == ScanPhase::Idle {
			self.phase = ScanPhase::Objects;
			self.scan_at = 0;
		}
		if self.phase == ScanPhase::Objects {
			let to = words.min(self.scan_at + SLICE_WORDS);
			self.scan_objects(ram, self.scan_at, to);
			self.scan_at = to;
			if to < words {
				return false;
			}
			if self.by_va.is_empty() {
				self.phase = ScanPhase::Failed;
				return false;
			}
			for &pa in KNOWN_PAIR_ADDRESSES {
				if pa + 16 <= ram.len() && self.is_pair_at(ram, pa >> 2) {
					self.candidates.push(pa);
				}
			}
			self.phase = ScanPhase::Pairs;
			self.scan_at = 0;
			if let Some((px, py)) = pos {
				if let Some(hit) = self.confirm_by_position(ram, px, py) {
					self.pair_pa = Some(hit);
					self.phase = ScanPhase::Ready;
					return true;
				}
			} else if self.candidates.len() == 1 {
				self.pair_pa = Some(self.candidates[0]);
				self.phase = ScanPhase::Ready;
				return true;
			}
			return false;
		}
		if self.phase == ScanPhase::Pairs {
			let to = words.min(self.scan_at + SLICE_WORDS);
			self.scan_pairs(ram, self.scan_at, to);
			self.scan_at = to;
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
			let confirmed = pos.and_then(|(px, py)| self.confirm_by_position(ram, px, py));
			if confirmed.is_none() && self.candidates.len() > 1 {
				self.unconfirmed += 1;
				if self.unconfirmed < UNCONFIRMED_LIMIT {
					return false;
				}
			}
			self.pair_pa = Some(confirmed.unwrap_or(self.candidates[0]));
			self.phase = ScanPhase::Ready;
			return true;
		}
		false
	}

	fn clear_phys_current(&self, ram: &mut [u8]) {
		let Some(pair_pa) = self.pair_pa else {
			return;
		};
		let at = pair_pa >> 2;
		w32_ram(ram, at, 0);
		if self.ptr_bytes == 8 {
			w32_ram(ram, at + 1, 0);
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

	fn collect_handles_from_frame(&mut self, ram: &[u8], frame_pa: usize, win7: bool, out: &mut Vec<u32>) {
		let base = frame_pa >> 2;
		let words = ram.len() >> 2;
		if base + 22 >= words {
			return;
		}
		if self.ptr_bytes == 8 {
			let mask = r32_ram(ram, base + 22);
			let color = r32_ram(ram, base + 24);
			let alpha = r32_ram(ram, base + 26);
			let user_alpha = if base + 32 < words { r32_ram(ram, base + 32) } else { 0 };
			self.register_static_handles(mask, color, alpha, user_alpha, out);
		} else if win7 {
			let mask = r32_ram(ram, base + 10);
			let color = r32_ram(ram, base + 11);
			let alpha = r32_ram(ram, base + 12);
			let user_alpha = r32_ram(ram, base + 17);
			self.register_static_handles(mask, color, alpha, user_alpha, out);
		} else {
			let mask = r32_ram(ram, base + 13);
			let color = r32_ram(ram, base + 14);
			let alpha = r32_ram(ram, base + 15);
			let user_alpha = if base + 20 < words { r32_ram(ram, base + 20) } else { 0 };
			self.register_static_handles(mask, color, alpha, user_alpha, out);
		}
	}

	fn collect_acon_handles(&mut self, ram: &[u8], root: PageRoot, win7: bool, cpcur: u32, aspcur_lo: u32, aspcur_hi: u32, out: &mut Vec<u32>) {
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
			if ptr_pa + step_bytes as usize > ram.len() {
				continue;
			}
			let f_lo = r32_ram(ram, ptr_pa >> 2);
			let f_hi = if is64 { r32_ram(ram, (ptr_pa >> 2) + 1) } else { 0 };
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
	fn inspect_active_cursor(&mut self, ram: &[u8], log_lo: u32, log_hi: u32) -> Vec<u32> {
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
		if (cur_pa & 3) != 0 || (cur_pa & 0xFFF) > 0xF70 || cur_pa + 0x90 > ram.len() {
			return collected;
		}
		let base = cur_pa >> 2;
		if self.ptr_bytes == 8 {
			if r32_ram(ram, base + 12) == log_lo && r32_ram(ram, base + 13) == log_hi {
				let str_lo = r32_ram(ram, base + 16);
				let str_hi = r32_ram(ram, base + 17);
				let rt_word = r32_ram(ram, base + 18);
				let acon = (r32_ram(ram, base + 20) & CURSORF_ACON) != 0;
				if str_hi == 0 && (OCR_FIRST..=OCR_LAST).contains(&str_lo) && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
					self.add_object(log_lo, str_lo, acon);
				}
				if !acon {
					self.register_static_handles(
						r32_ram(ram, base + 22),
						r32_ram(ram, base + 24),
						r32_ram(ram, base + 26),
						r32_ram(ram, base + 32),
						&mut collected,
					);
				} else {
					self.collect_acon_handles(ram, root, false, r32_ram(ram, base + 22), r32_ram(ram, base + 24), r32_ram(ram, base + 25), &mut collected);
				}
			}
		} else if r32_ram(ram, base + 6) == log_lo {
			// Win8 / 8.1 / 10 / 11 x86 CURSOR object: self-pointer at +0x18 (base + 6).
			let str_buf = r32_ram(ram, base + 8);
			let rt_word = r32_ram(ram, base + 9);
			let acon = (r32_ram(ram, base + 11) & CURSORF_ACON) != 0;
			if (OCR_FIRST..=OCR_LAST).contains(&str_buf) && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
				self.add_object(log_lo, str_buf, acon);
			}
			if !acon {
				self.register_static_handles(
					r32_ram(ram, base + 13),
					r32_ram(ram, base + 14),
					r32_ram(ram, base + 15),
					r32_ram(ram, base + 20),
					&mut collected,
				);
			} else {
				self.collect_acon_handles(ram, root, false, r32_ram(ram, base + 12), r32_ram(ram, base + 14), 0, &mut collected);
			}
		} else if self.win7_layout || (base >= 1 && r32_ram(ram, base - 1) == POOL_TAG_USCU) || ((r32_ram(ram, base + 7) >> 16) == RT_CURSOR && (r32_ram(ram, base + 7) & 0xFFFF) >= 0xC000) {
			// Win7 x86 CURSOR object: strName.Buffer at +0x18 (base + 6).
			let str_buf = r32_ram(ram, base + 6);
			let rt_word = r32_ram(ram, base + 7);
			let acon = (r32_ram(ram, base + 8) & CURSORF_ACON) != 0;
			if (OCR_FIRST..=OCR_LAST).contains(&str_buf) && (rt_word >> 16) == RT_CURSOR && (rt_word & 0xFFFF) >= 0xC000 {
				self.add_object(log_lo, str_buf, acon);
			}
			if !acon {
				self.register_static_handles(
					r32_ram(ram, base + 10),
					r32_ram(ram, base + 11),
					r32_ram(ram, base + 12),
					r32_ram(ram, base + 17),
					&mut collected,
				);
			} else {
				self.collect_acon_handles(ram, root, true, r32_ram(ram, base + 9), r32_ram(ram, base + 11), 0, &mut collected);
			}
		}
		collected.retain(|h| !self.blanked_handles.contains(h));
		collected
	}

	fn init_suppression(&mut self, ram: &[u8], log_lo: u32, log_hi: u32) {
		let is64 = self.ptr_bytes == 8;
		self.win7_layout = self.cursor_records.iter().any(|r| r.win7);
		let mut anchor: Option<(u32, u32, usize)> = None;
		for rec in &self.cursor_records {
			if rec.va_lo != 0 {
				if rec.va_lo == log_lo && (!is64 || rec.va_hi == log_hi) {
					anchor = Some((rec.va_lo, rec.va_hi, rec.pa));
					break;
				}
			} else if log_lo >= 0x8000_0000 && (rec.pa & 0xFFF) == (log_lo as usize & 0xFFF) {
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
				if let Some(m) = self.cursor_records.iter().find(|r| r.win7 && r.id == obj.id && (r.pa & 0xFFF) == (va as usize & 0xFFF)) {
					anchor = Some((va, 0, m.pa));
					break;
				}
			}
		}
		let Some((ava_lo, ava_hi, apa)) = anchor else {
			self.suppress_phase = SuppressPhase::Failed;
			return;
		};
		let Some(root) = find_session_page_root(ram, is64, ava_lo, ava_hi, apa) else {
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

	fn try_blank_surface_at(&mut self, ram: &mut [u8], root: PageRoot, i: usize) -> bool {
		let words = (ram.len() >> 2).saturating_sub(32);
		if i >= words {
			return false;
		}
		let h = r32_ram(ram, i);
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
		if r32_ram(ram, i + h2_off) != h {
			return false;
		}
		let cx = r32_ram(ram, i + sizl_off);
		let cy = r32_ram(ram, i + sizl_off + 1);
		let cj = r32_ram(ram, i + sizl_off + 2);
		if !(8..=256).contains(&cx) || !(8..=512).contains(&cy) || !(32..=262_144).contains(&cj) {
			return false;
		}
		self.surface_pas.insert(h, i * 4);
		if self.blanked_handles.contains(&h) {
			return false;
		}
		let mut pv_lo = if is64 { r32_ram(ram, i + sizl_off + 4) } else { r32_ram(ram, i + sizl_off + 3) };
		let mut pv_hi = if is64 { r32_ram(ram, i + sizl_off + 5) } else { 0 };
		if pv_lo == 0 && pv_hi == 0 {
			let ldelta = if is64 { r32_ram(ram, i + sizl_off + 8) as i32 } else { r32_ram(ram, i + sizl_off + 5) as i32 };
			if ldelta > 0 && (ldelta as u32).saturating_mul(cy) == cj {
				pv_lo = if is64 { r32_ram(ram, i + sizl_off + 6) } else { r32_ram(ram, i + sizl_off + 4) };
				pv_hi = if is64 { r32_ram(ram, i + sizl_off + 7) } else { 0 };
			}
		}
		if pv_lo == 0 && pv_hi == 0 {
			return false;
		}
		let is_mono_mask = is_mask && self.mono_mask_handles.contains(&h);
		let double_height_mask = is_mask && (is_mono_mask || cy == cx * 2) && cy >= 16 && (cy & 1) == 0;
		let half = cj >> 1;
		let mut wrote_any = false;
		let mut all_mapped = true;
		let mut off = 0u32;
		while off < cj {
			let (va_lo, carry) = pv_lo.overflowing_add(off);
			let va_hi = pv_hi.wrapping_add(carry as u32);
			let page_rem = 0x1000 - (va_lo & 0xFFF);
			let mut chunk = (cj - off).min(page_rem);
			if double_height_mask && off < half && off + chunk > half {
				chunk = half - off;
			}
			if let Some(pa) = translate_session_va(ram, root, va_lo, va_hi) {
				let clen = chunk as usize;
				if pa + clen <= ram.len() {
					if !self.blanked_chunk_pas.contains(&pa) {
						let fill_byte = if is_mask {
							if !double_height_mask || off < half { 0xFF } else { 0x00 }
						} else {
							0x00
						};
						let original = ram[pa..pa + clen].to_vec();
						ram[pa..pa + clen].fill(fill_byte);
						self.blanked_chunks.push(BlankedChunk { pa, original, fill_byte });
						self.blanked_chunk_pas.insert(pa);
						wrote_any = true;
					}
				} else {
					all_mapped = false;
				}
			} else {
				all_mapped = false;
			}
			off += chunk;
		}
		if all_mapped && (wrote_any || !self.blanked_chunks.is_empty()) {
			self.blanked_handles.insert(h);
		}
		wrote_any
	}

	fn blank_cached_unblanked_surfaces(&mut self, ram: &mut [u8]) -> bool {
		let Some(root) = self.page_root else {
			return false;
		};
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

	fn scan_surfaces_slice(&mut self, ram: &mut [u8]) {
		let Some(root) = self.page_root else {
			self.suppress_phase = SuppressPhase::Failed;
			return;
		};
		let words = (ram.len() >> 2).saturating_sub(32);
		let to = words.min(self.surf_scan_at + SLICE_WORDS);
		let mut wrote_in_slice = false;
		for i in self.surf_scan_at..to {
			if self.try_blank_surface_at(ram, root, i) {
				wrote_in_slice = true;
			}
		}
		if wrote_in_slice {
			self.clear_phys_current(ram);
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

	/// Applies or restores modern Windows cursor blanking based on `host_dom_cursor_active`.
	pub fn update_suppression(&mut self, ram: &mut [u8], log_lo: u32, log_hi: u32, host_dom_cursor_active: bool) {
		if host_dom_cursor_active {
			if self.suppress_phase == SuppressPhase::Failed && self.suppress_retries < 8 && (log_lo != 0 || log_hi != 0) {
				self.suppress_retries += 1;
				self.suppress_phase = SuppressPhase::Idle;
			}
			if self.suppress_phase == SuppressPhase::Idle {
				self.init_suppression(ram, log_lo, log_hi);
			}
			if self.suppress_phase == SuppressPhase::Restored {
				for c in &self.blanked_chunks {
					if c.pa + c.original.len() <= ram.len() {
						ram[c.pa..c.pa + c.original.len()].fill(c.fill_byte);
					}
				}
				self.clear_phys_current(ram);
				self.suppress_phase = SuppressPhase::Blanked;
			}
			if self.suppress_phase == SuppressPhase::Blanked {
				let active_unblanked = self.inspect_active_cursor(ram, log_lo, log_hi);
				if self.blank_cached_unblanked_surfaces(ram) {
					self.clear_phys_current(ram);
				}
				let need_rescan = active_unblanked
					.iter()
					.any(|h| !self.blanked_handles.contains(h) && !self.surface_pas.contains_key(h));
				if need_rescan {
					self.surf_scan_at = 0;
					self.suppress_phase = SuppressPhase::Scan;
				}
			}
			if self.suppress_phase == SuppressPhase::Scan {
				let _ = self.inspect_active_cursor(ram, log_lo, log_hi);
				self.scan_surfaces_slice(ram);
			}
		} else if self.suppress_phase == SuppressPhase::Blanked || (self.suppress_phase == SuppressPhase::Scan && !self.blanked_chunks.is_empty()) {
			for c in &self.blanked_chunks {
				if c.pa + c.original.len() <= ram.len() {
					ram[c.pa..c.pa + c.original.len()].copy_from_slice(&c.original);
				}
			}
			self.clear_phys_current(ram);
			self.suppress_phase = SuppressPhase::Restored;
		}
	}

	/// Syncs suppression using the current logical cursor pointer stored at `pair_pa`.
	pub fn sync_suppression(&mut self, ram: &mut [u8], host_dom_cursor_active: bool) {
		let Some(pair_pa) = self.pair_pa else {
			return;
		};
		let at = (pair_pa >> 2) + (self.ptr_bytes >> 2);
		let lo = r32_ram(ram, at);
		let hi = if self.ptr_bytes == 8 { r32_ram(ram, at + 1) } else { 0 };
		self.update_suppression(ram, lo, hi, host_dom_cursor_active);
	}

	/// Advances discovery/suppression and reads the active modern Windows cursor shape.
	pub fn read(&mut self, ram: &mut [u8], pos: Option<(u32, u32)>, host_dom_cursor_active: bool) -> Option<ModernCursorShape> {
		if !self.locate(ram, pos) {
			return None;
		}
		let pair_pa = self.pair_pa?;
		let at = (pair_pa >> 2) + (self.ptr_bytes >> 2);
		let lo = r32_ram(ram, at);
		let hi = if self.ptr_bytes == 8 { r32_ram(ram, at + 1) } else { 0 };
		if lo == 0 && hi == 0 {
			self.failures = 0;
			self.update_suppression(ram, 0, 0, host_dom_cursor_active);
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
				self.reset_suppression();
			}
			return None;
		}
		self.failures = 0;
		self.update_suppression(ram, lo, hi, host_dom_cursor_active);
		let obj = if self.ptr_bytes == 8 && hi != self.va_high { None } else { self.by_va.get(&lo).copied().flatten() };
		match obj {
			Some(o) => Some(ModernCursorShape { resource_id: o.id, name: modern_ocr_name(o.id), hidden: false, animated: o.acon }),
			None => Some(ModernCursorShape { resource_id: 0, name: None, hidden: false, animated: false }),
		}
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
		// Delegate to guest_windows::hide_cursor for queue discovery, and record prior levels
		// when possible so Pointer Lock can cleanly restore them.
		let written = guest_windows::hide_cursor(ram, root).unwrap_or(0);
		if written > 0 {
			self.suppressed = true;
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

/// Unified Rust Mouse & Cursor Suppression Engine owned by `Machine`.
#[derive(Default)]
pub struct MouseEngine {
	pub router: MouseRouter,
	pub modern_cursor: ModernCursorSuppressor,
	pub legacy_cursor: LegacyCursorSuppressor,
	last_modern_shape: Option<ModernCursorShape>,
}

impl MouseEngine {
	pub fn reset(&mut self) {
		self.router.reset();
		self.modern_cursor.reset();
		self.legacy_cursor.reset();
		self.last_modern_shape = None;
	}

	pub fn host_dom_cursor_active(&self) -> bool {
		self.router.host_dom_cursor_active
	}

	/// Toggles host DOM cursor ownership and immediately propagates suppression/restore to SVGA
	/// and any already-blanked modern/legacy guest cursor state.
	pub fn set_host_dom_cursor_active(&mut self, active: bool, svga: &mut Svga, ram: &mut [u8], root: Option<&Root>) {
		self.router.host_dom_cursor_active = active;
		svga.set_host_dom_cursor_active(active);
		if self.modern_cursor.is_located() {
			self.modern_cursor.sync_suppression(ram, active);
		}
		self.legacy_cursor.sync(ram, root, active);
	}

	/// Polls guest cursor suppression (modern CURSOR+ACON blanking and legacy queue hiding).
	pub fn poll_cursor_suppression(&mut self, ram: &mut [u8], root: Option<&Root>) -> Option<ModernCursorShape> {
		let active = self.router.host_dom_cursor_active;
		let pos = self.router.last_pos();
		let is_legacy_era = root.is_some_and(|r| {
			matches!(
				r.era,
				crate::guest_windows::Era::Win16
					| crate::guest_windows::Era::Win9x
					| crate::guest_windows::Era::Nt4
					| crate::guest_windows::Era::Nt50
					| crate::guest_windows::Era::Nt51
			)
		});
		let shape = if is_legacy_era {
			None
		} else {
			self.modern_cursor.read(ram, pos, active)
		};
		if shape.is_some() {
			self.last_modern_shape = shape;
		}
		self.legacy_cursor.sync(ram, root, active);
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
			assert!(dx.abs() <= MAX_UNACCEL_MOUSE_STEP, "dx {dx} exceeds MAX_UNACCEL_MOUSE_STEP");
			assert!(dy.abs() <= MAX_UNACCEL_MOUSE_STEP, "dy {dy} exceeds MAX_UNACCEL_MOUSE_STEP");
			sum_x += dx;
			sum_y += dy;
			last_btn = b0 & 7;
			packets += 1;
		}
		assert!(packets >= 6, "expected multiple micro-packets, got {packets}");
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
		assert!(min_dx <= -200, "resolution change must emit fast corner-homing step, saw min_dx={min_dx}");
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
			assert_eq!(snap["buttons"].as_u64(), Some(1));
			assert_ne!(snap["accumDx"].as_f64().unwrap_or(0.0), 0.0);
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
}
