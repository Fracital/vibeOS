//! VirtualBox VMMDev PCI device (0x80EE:0xCAFE): BAR0 I/O 32 bytes at 0xC300,
//! BAR1 MMIO 4 KiB at 0xFEBE0000, IRQ 9. Port of src/dos/vboxVmmDev.ts: guest display
//! resize, host time, mouse status/position, event filter mask, and guest additions info.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, IrqSource};
use crate::snapshot::num;

pub const VENDOR_ID: u16 = 0x80EE;
pub const DEVICE_ID: u16 = 0xCAFE;
pub const DEFAULT_IO_BASE: u16 = 0xC300;
pub const IO_SIZE: u16 = 32;
pub const DEFAULT_MMIO_BASE: u32 = 0xFEBE_0000;
pub const MMIO_SIZE: u32 = 0x1000;
pub const DEFAULT_IRQ: u8 = 9;

pub const VMMDEV_MEMORY_VERSION: u32 = 0x0001_0003;
pub const VMMDEV_REQUEST_HEADER_VERSION: u32 = 0x0001_0001;

pub const REQ_GET_MOUSE_STATUS: u32 = 1;
pub const REQ_SET_MOUSE_STATUS: u32 = 2;
pub const REQ_SET_POINTER_SHAPE: u32 = 3;
pub const REQ_GET_HOST_TIME: u32 = 10;
pub const REQ_ACKNOWLEDGE_EVENTS: u32 = 41;
pub const REQ_CTL_GUEST_FILTER_MASK: u32 = 42;
pub const REQ_REPORT_GUEST_INFO: u32 = 50;
pub const REQ_GET_DISPLAY_CHANGE_REQUEST: u32 = 51;
pub const REQ_VIDEO_MODE_SUPPORTED: u32 = 52;
pub const REQ_GET_DISPLAY_CHANGE_REQUEST2: u32 = 54;
pub const REQ_REPORT_GUEST_INFO2: u32 = 58;

const MAX_POINTER_SHAPE_BYTES: usize = 64 * 1024;

pub const EVENT_MOUSE_CAPABILITIES_CHANGED: u32 = 1 << 0;
pub const EVENT_HGCM: u32 = 1 << 1;
pub const EVENT_DISPLAY_CHANGE_REQUEST: u32 = 1 << 2;
pub const EVENT_SEAMLESS_MODE_CHANGE_REQUEST: u32 = 1 << 3;
pub const EVENT_BALLOON_CHANGE_REQUEST: u32 = 1 << 4;
pub const EVENT_MOUSE_POSITION_CHANGED: u32 = 1 << 5;
pub const EVENT_STATISTICS_INTERVAL_CHANGE_REQUEST: u32 = 1 << 6;
pub const EVENT_VRDP: u32 = 1 << 7;
pub const EVENT_DISPLAY_CHANGE_REQUEST2: u32 = 1 << 8;

pub const VINF_SUCCESS: i32 = 0;
pub const VERR_INVALID_PARAMETER: i32 = -2;
pub const VERR_NOT_SUPPORTED: i32 = -12;

pub struct VBoxVmmDev {
	pub io_base: u16,
	pub mmio_base: u32,
	pub irq: u8,
	irq_asserted: bool,
	remapped: bool,

	pub host_events: u32,
	pub guest_filter_mask: u32,

	pub display_width: u32,
	pub display_height: u32,
	pub display_bpp: u32,
	pub display_index: u32,

	pub mouse_features: u32,
	pub mouse_x: u16,
	pub mouse_y: u16,
	pub pointer_flags: u32,
	pub pointer_hot_x: u32,
	pub pointer_hot_y: u32,
	pub pointer_width: u32,
	pub pointer_height: u32,
	pub pointer_shape: Vec<u8>,

	pub guest_interface_version: u32,
	pub guest_os_type: u32,
	pub additions_major: u16,
	pub additions_minor: u16,
	pub additions_build: u32,
	pub additions_revision: u32,
	pub additions_features: u32,
}

impl Default for VBoxVmmDev {
	fn default() -> Self {
		Self::new(DEFAULT_IO_BASE, DEFAULT_MMIO_BASE, DEFAULT_IRQ)
	}
}

impl VBoxVmmDev {
	pub fn new(io_base: u16, mmio_base: u32, irq: u8) -> VBoxVmmDev {
		VBoxVmmDev {
			io_base: io_base & 0xFFE0,
			mmio_base,
			irq: irq & 0x0F,
			irq_asserted: false,
			remapped: false,
			host_events: 0,
			guest_filter_mask: 0,
			display_width: 1280,
			display_height: 720,
			display_bpp: 32,
			display_index: 0,
			mouse_features: 0,
			mouse_x: 0,
			mouse_y: 0,
			pointer_flags: 0,
			pointer_hot_x: 0,
			pointer_hot_y: 0,
			pointer_width: 0,
			pointer_height: 0,
			pointer_shape: Vec::new(),
			guest_interface_version: 0,
			guest_os_type: 0,
			additions_major: 0,
			additions_minor: 0,
			additions_build: 0,
			additions_revision: 0,
			additions_features: 0,
		}
	}

	pub fn relocate_io_base(&mut self, new_base: u16) {
		let aligned = new_base & 0xFFE0;
		if aligned < 0x100 || aligned == self.io_base {
			return;
		}
		self.io_base = aligned;
		self.remapped = true;
	}

	pub fn relocate_mmio_base(&mut self, new_base: u32) {
		let aligned = new_base & !0xFFF;
		if aligned < 0x10_0000 || aligned == self.mmio_base {
			return;
		}
		self.mmio_base = aligned;
		self.remapped = true;
	}

	pub fn reset(&mut self) {
		self.host_events = 0;
		self.guest_filter_mask = 0;
		self.irq_asserted = false;
		self.mouse_features = 0;
		self.pointer_flags = 0;
		self.pointer_hot_x = 0;
		self.pointer_hot_y = 0;
		self.pointer_width = 0;
		self.pointer_height = 0;
		self.pointer_shape.clear();
		self.guest_interface_version = 0;
		self.guest_os_type = 0;
		self.additions_major = 0;
		self.additions_minor = 0;
		self.additions_build = 0;
		self.additions_revision = 0;
		self.additions_features = 0;
	}

	fn has_filtered_events(&self) -> bool {
		(self.host_events & self.guest_filter_mask) != 0
	}

	fn raise_irq_if_pending(&mut self, irq: &mut IrqSink) {
		let want = self.has_filtered_events();
		if want && !self.irq_asserted {
			self.irq_asserted = true;
			irq.raise_from(IrqSource::VmmDev, self.irq);
		} else if !want && self.irq_asserted {
			self.irq_asserted = false;
			irq.lower_from(IrqSource::VmmDev, self.irq);
		}
	}

	pub fn set_guest_filter_mask(&mut self, irq: &mut IrqSink, mask: u32) {
		self.guest_filter_mask = mask;
		self.raise_irq_if_pending(irq);
	}

	pub fn set_mouse_position(&mut self, irq: &mut IrqSink, x: u16, y: u16) {
		self.mouse_x = x;
		self.mouse_y = y;
		if self.guest_filter_mask & EVENT_MOUSE_POSITION_CHANGED != 0 {
			self.host_events |= EVENT_MOUSE_POSITION_CHANGED;
			self.raise_irq_if_pending(irq);
		}
	}

	pub fn set_display_change_request(&mut self, irq: &mut IrqSink, width: u32, height: u32, bpp: u32, display: u32) {
		self.display_width = width.max(1);
		self.display_height = height.max(1);
		self.display_bpp = bpp.max(8);
		self.display_index = display;
		self.host_events |= EVENT_DISPLAY_CHANGE_REQUEST | EVENT_DISPLAY_CHANGE_REQUEST2;
		self.raise_irq_if_pending(irq);
	}

	pub fn read_mmio32(&self, offset: u32) -> u32 {
		match offset & 0xFFC {
			0x00 => MMIO_SIZE,
			0x04 => VMMDEV_MEMORY_VERSION,
			0x08 => if self.has_filtered_events() { 1 } else { 0 },
			0x0C => self.host_events,
			0x10 => self.guest_filter_mask,
			_ => 0,
		}
	}

	pub fn write_mmio32(&mut self, irq: &mut IrqSink, offset: u32, value: u32) {
		if (offset & 0xFFC) == 0x10 {
			self.guest_filter_mask = value;
			self.raise_irq_if_pending(irq);
		}
	}

	pub fn handle_request(&mut self, ctx: &mut DevCtx, req_phys: u32) {
		let size = ctx.mem.r32(req_phys);
		let version = ctx.mem.r32(req_phys.wrapping_add(4));
		let req_type = ctx.mem.r32(req_phys.wrapping_add(8));

		if size < 24 || version != VMMDEV_REQUEST_HEADER_VERSION {
			ctx.mem.w32(req_phys.wrapping_add(12), VERR_INVALID_PARAMETER as u32);
			return;
		}

		let mut rc = VINF_SUCCESS;
		match req_type {
			REQ_GET_MOUSE_STATUS => {
				if size < 36 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					ctx.mem.w32(req_phys.wrapping_add(24), self.mouse_features);
					ctx.mem.w32(req_phys.wrapping_add(28), self.mouse_x as u32);
					ctx.mem.w32(req_phys.wrapping_add(32), self.mouse_y as u32);
				}
			}
			REQ_SET_MOUSE_STATUS => {
				if size < 28 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					self.mouse_features = ctx.mem.r32(req_phys.wrapping_add(24));
				}
			}
			REQ_SET_POINTER_SHAPE => {
				if size < 44 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					let flags = ctx.mem.r32(req_phys.wrapping_add(24));
					let hot_x = ctx.mem.r32(req_phys.wrapping_add(28));
					let hot_y = ctx.mem.r32(req_phys.wrapping_add(32));
					let width = ctx.mem.r32(req_phys.wrapping_add(36));
					let height = ctx.mem.r32(req_phys.wrapping_add(40));
					let payload_len = (size as usize).saturating_sub(44).min(MAX_POINTER_SHAPE_BYTES);
					self.pointer_flags = flags;
					self.pointer_hot_x = hot_x;
					self.pointer_hot_y = hot_y;
					self.pointer_width = width;
					self.pointer_height = height;
					self.pointer_shape.resize(payload_len, 0);
					let data_phys = req_phys.wrapping_add(44);
					for (i, b) in self.pointer_shape.iter_mut().enumerate() {
						*b = ctx.mem.r8(data_phys.wrapping_add(i as u32));
					}
				}
			}
			REQ_GET_HOST_TIME => {
				if size < 32 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					let now_ms = crate::clock::unix_millis();
					ctx.mem.w32(req_phys.wrapping_add(24), now_ms as u32);
					ctx.mem.w32(req_phys.wrapping_add(28), (now_ms >> 32) as u32);
				}
			}
			REQ_ACKNOWLEDGE_EVENTS => {
				if size < 28 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					ctx.mem.w32(req_phys.wrapping_add(24), self.host_events);
					self.host_events = 0;
					self.raise_irq_if_pending(ctx.irq);
				}
			}
			REQ_CTL_GUEST_FILTER_MASK => {
				if size < 32 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					let or_mask = ctx.mem.r32(req_phys.wrapping_add(24));
					let not_mask = ctx.mem.r32(req_phys.wrapping_add(28));
					self.guest_filter_mask = (self.guest_filter_mask | or_mask) & !not_mask;
					self.raise_irq_if_pending(ctx.irq);
				}
			}
			REQ_REPORT_GUEST_INFO => {
				if size < 32 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					self.guest_interface_version = ctx.mem.r32(req_phys.wrapping_add(24));
					self.guest_os_type = ctx.mem.r32(req_phys.wrapping_add(28));
				}
			}
			REQ_REPORT_GUEST_INFO2 => {
				if size < 40 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					self.additions_major = ctx.mem.r16(req_phys.wrapping_add(24));
					self.additions_minor = ctx.mem.r16(req_phys.wrapping_add(26));
					self.additions_build = ctx.mem.r32(req_phys.wrapping_add(28));
					self.additions_revision = ctx.mem.r32(req_phys.wrapping_add(32));
					self.additions_features = ctx.mem.r32(req_phys.wrapping_add(36));
				}
			}
			REQ_GET_DISPLAY_CHANGE_REQUEST => {
				if size < 40 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					let ack = ctx.mem.r32(req_phys.wrapping_add(36));
					ctx.mem.w32(req_phys.wrapping_add(24), self.display_width);
					ctx.mem.w32(req_phys.wrapping_add(28), self.display_height);
					ctx.mem.w32(req_phys.wrapping_add(32), self.display_bpp);
					if ack != 0 {
						self.host_events &= !(EVENT_DISPLAY_CHANGE_REQUEST | EVENT_DISPLAY_CHANGE_REQUEST2);
						self.raise_irq_if_pending(ctx.irq);
					}
				}
			}
			REQ_VIDEO_MODE_SUPPORTED => {
				if size < 40 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					let width = ctx.mem.r32(req_phys.wrapping_add(24));
					let height = ctx.mem.r32(req_phys.wrapping_add(28));
					let bpp = ctx.mem.r32(req_phys.wrapping_add(32));
					let supported = width >= 1
						&& width <= crate::svga::DISPI_MAX_XRES
						&& height >= 1
						&& height <= crate::svga::DISPI_MAX_YRES
						&& matches!(bpp, 0 | 8 | 15 | 16 | 24 | 32);
					ctx.mem.w32(req_phys.wrapping_add(36), u32::from(supported));
				}
			}
			REQ_GET_DISPLAY_CHANGE_REQUEST2 => {
				if size < 44 {
					rc = VERR_INVALID_PARAMETER;
				} else {
					let ack = ctx.mem.r32(req_phys.wrapping_add(36));
					ctx.mem.w32(req_phys.wrapping_add(24), self.display_width);
					ctx.mem.w32(req_phys.wrapping_add(28), self.display_height);
					ctx.mem.w32(req_phys.wrapping_add(32), self.display_bpp);
					ctx.mem.w32(req_phys.wrapping_add(40), self.display_index);
					if ack != 0 {
						self.host_events &= !(EVENT_DISPLAY_CHANGE_REQUEST | EVENT_DISPLAY_CHANGE_REQUEST2);
						self.raise_irq_if_pending(ctx.irq);
					}
				}
			}
			_ => rc = VERR_NOT_SUPPORTED,
		}
		ctx.mem.w32(req_phys.wrapping_add(12), rc as u32);
	}

	pub fn export(&self) -> Value {
		json!({
			"hostEvents": self.host_events,
			"guestFilterMask": self.guest_filter_mask,
			"displayWidth": self.display_width,
			"displayHeight": self.display_height,
			"displayBpp": self.display_bpp,
			"displayIndex": self.display_index,
			"mouseFeatures": self.mouse_features,
			"mouseX": self.mouse_x,
			"mouseY": self.mouse_y,
			"pointerFlags": self.pointer_flags,
			"pointerHotX": self.pointer_hot_x,
			"pointerHotY": self.pointer_hot_y,
			"pointerWidth": self.pointer_width,
			"pointerHeight": self.pointer_height,
			"guestInterfaceVersion": self.guest_interface_version,
			"guestOsType": self.guest_os_type,
			"additionsMajor": self.additions_major,
			"additionsMinor": self.additions_minor,
			"additionsBuild": self.additions_build,
			"additionsRevision": self.additions_revision,
			"additionsFeatures": self.additions_features,
		})
	}

	pub fn import(&mut self, v: &Value) {
		if !v.is_object() {
			self.reset();
			return;
		}
		self.host_events = num(v, "hostEvents") as u32;
		self.guest_filter_mask = num(v, "guestFilterMask") as u32;
		self.display_width = if v["displayWidth"].is_number() { num(v, "displayWidth") as u32 } else { 1280 };
		self.display_height = if v["displayHeight"].is_number() { num(v, "displayHeight") as u32 } else { 720 };
		self.display_bpp = if v["displayBpp"].is_number() { num(v, "displayBpp") as u32 } else { 32 };
		self.display_index = num(v, "displayIndex") as u32;
		self.mouse_features = num(v, "mouseFeatures") as u32;
		self.mouse_x = num(v, "mouseX") as u16;
		self.mouse_y = num(v, "mouseY") as u16;
		self.pointer_flags = num(v, "pointerFlags") as u32;
		self.pointer_hot_x = num(v, "pointerHotX") as u32;
		self.pointer_hot_y = num(v, "pointerHotY") as u32;
		self.pointer_width = num(v, "pointerWidth") as u32;
		self.pointer_height = num(v, "pointerHeight") as u32;
		self.pointer_shape.clear();
		self.guest_interface_version = num(v, "guestInterfaceVersion") as u32;
		self.guest_os_type = num(v, "guestOsType") as u32;
		self.additions_major = num(v, "additionsMajor") as u16;
		self.additions_minor = num(v, "additionsMinor") as u16;
		self.additions_build = num(v, "additionsBuild") as u32;
		self.additions_revision = num(v, "additionsRevision") as u32;
		self.additions_features = num(v, "additionsFeatures") as u32;
		self.irq_asserted = self.has_filtered_events();
	}
}

impl Device for VBoxVmmDev {
	fn name(&self) -> &'static str {
		"vbox_vmmdev"
	}

	fn mmio(&self) -> Vec<(u64, u64)> {
		vec![(self.mmio_base as u64, MMIO_SIZE as u64)]
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(self.io_base, self.io_base + IO_SIZE - 1)]
	}

	fn read(&mut self, _ctx: &mut DevCtx, _region: usize, offset: u64, size: u8) -> Option<u32> {
		let off = offset as u32;
		let v = self.read_mmio32(off & 0xFFC);
		Some(match size {
			1 => (v >> ((off & 3) * 8)) & 0xFF,
			2 => (v >> ((off & 2) * 8)) & 0xFFFF,
			_ => v,
		})
	}

	fn write(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8, value: u32) -> bool {
		let off = offset as u32;
		if (off & 0xFFC) == 0x10 {
			match size {
				1 => {
					let sh = (off & 3) * 8;
					let next = (self.guest_filter_mask & !(0xFF << sh)) | ((value & 0xFF) << sh);
					self.write_mmio32(ctx.irq, 0x10, next);
				}
				2 => {
					let sh = (off & 2) * 8;
					let next = (self.guest_filter_mask & !(0xFFFF << sh)) | ((value & 0xFFFF) << sh);
					self.write_mmio32(ctx.irq, 0x10, next);
				}
				_ => self.write_mmio32(ctx.irq, 0x10, value),
			}
		}
		true
	}

	fn port_in(&mut self, _ctx: &mut DevCtx, _port: u16, _size: u8) -> Option<u32> {
		Some(0)
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		if size == 4 && port == self.io_base {
			self.handle_request(ctx, value);
		}
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}

	fn take_remap(&mut self) -> bool {
		std::mem::take(&mut self.remapped)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::device::PhysMem;

	#[test]
	fn mmio_layout_and_requests_work() {
		let mut dev = VBoxVmmDev::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();

		assert_eq!(dev.read_mmio32(0x00), MMIO_SIZE);
		assert_eq!(dev.read_mmio32(0x04), VMMDEV_MEMORY_VERSION);
		assert_eq!(dev.read_mmio32(0x08), 0);

		// Enable display + mouse position events via filter mask
		dev.set_guest_filter_mask(&mut irq, EVENT_DISPLAY_CHANGE_REQUEST | EVENT_MOUSE_POSITION_CHANGED);
		dev.set_display_change_request(&mut irq, 1920, 1080, 32, 0);
		dev.set_mouse_position(&mut irq, 12345, 54321);
		assert_eq!(dev.read_mmio32(0x08), 1);

		// Build GetDisplayChangeRequest2 at 0x1000 with ack = 1
		let req = 0x1000u32;
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ctx.mem.w32(req, 44);
			ctx.mem.w32(req + 4, VMMDEV_REQUEST_HEADER_VERSION);
			ctx.mem.w32(req + 8, REQ_GET_DISPLAY_CHANGE_REQUEST2);
			ctx.mem.w32(req + 36, 1);
			dev.port_out(&mut ctx, DEFAULT_IO_BASE, 4, req);
			assert_eq!(ctx.mem.r32(req + 12) as i32, VINF_SUCCESS);
			assert_eq!(ctx.mem.r32(req + 24), 1920);
			assert_eq!(ctx.mem.r32(req + 28), 1080);
			assert_eq!(ctx.mem.r32(req + 32), 32);
			assert_eq!(ctx.mem.r32(req + 40), 0);
		}
		assert_eq!(dev.host_events & EVENT_DISPLAY_CHANGE_REQUEST, 0);

		// GetMouseStatus at 0x2000
		let mreq = 0x2000u32;
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ctx.mem.w32(mreq, 36);
			ctx.mem.w32(mreq + 4, VMMDEV_REQUEST_HEADER_VERSION);
			ctx.mem.w32(mreq + 8, REQ_GET_MOUSE_STATUS);
			dev.port_out(&mut ctx, DEFAULT_IO_BASE, 4, mreq);
			assert_eq!(ctx.mem.r32(mreq + 12) as i32, VINF_SUCCESS);
			assert_eq!(ctx.mem.r32(mreq + 28), 12345);
			assert_eq!(ctx.mem.r32(mreq + 32), 54321);
		}

		// Snapshot roundtrip
		let s = dev.export();
		let mut dev2 = VBoxVmmDev::default();
		dev2.import(&s);
		assert_eq!(dev2.display_width, 1920);
		assert_eq!(dev2.display_height, 1080);
		assert_eq!(dev2.mouse_x, 12345);
		assert_eq!(dev2.mouse_y, 54321);
	}

	#[test]
	fn video_mode_supported_and_set_pointer_shape_work() {
		let mut dev = VBoxVmmDev::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();

		// Valid video mode: 1280x720x32 -> supported = 1
		let vreq = 0x3000u32;
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ctx.mem.w32(vreq, 40);
			ctx.mem.w32(vreq + 4, VMMDEV_REQUEST_HEADER_VERSION);
			ctx.mem.w32(vreq + 8, REQ_VIDEO_MODE_SUPPORTED);
			ctx.mem.w32(vreq + 24, 1280);
			ctx.mem.w32(vreq + 28, 720);
			ctx.mem.w32(vreq + 32, 32);
			ctx.mem.w32(vreq + 36, 0xFFFF);
			dev.port_out(&mut ctx, DEFAULT_IO_BASE, 4, vreq);
			assert_eq!(ctx.mem.r32(vreq + 12) as i32, VINF_SUCCESS);
			assert_eq!(ctx.mem.r32(vreq + 36), 1);

			// Unsupported video mode: 9999x720x32 -> supported = 0
			ctx.mem.w32(vreq + 24, 9999);
			dev.port_out(&mut ctx, DEFAULT_IO_BASE, 4, vreq);
			assert_eq!(ctx.mem.r32(vreq + 12) as i32, VINF_SUCCESS);
			assert_eq!(ctx.mem.r32(vreq + 36), 0);
		}

		// SetPointerShape with 4 bytes of shape data
		let preq = 0x4000u32;
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			ctx.mem.w32(preq, 48);
			ctx.mem.w32(preq + 4, VMMDEV_REQUEST_HEADER_VERSION);
			ctx.mem.w32(preq + 8, REQ_SET_POINTER_SHAPE);
			ctx.mem.w32(preq + 24, 0x05); // flags
			ctx.mem.w32(preq + 28, 2); // hot_x
			ctx.mem.w32(preq + 32, 3); // hot_y
			ctx.mem.w32(preq + 36, 16); // width
			ctx.mem.w32(preq + 40, 16); // height
			ctx.mem.w32(preq + 44, 0xDDCC_BBAA);
			dev.port_out(&mut ctx, DEFAULT_IO_BASE, 4, preq);
			assert_eq!(ctx.mem.r32(preq + 12) as i32, VINF_SUCCESS);
		}
		assert_eq!(dev.pointer_flags, 0x05);
		assert_eq!(dev.pointer_hot_x, 2);
		assert_eq!(dev.pointer_hot_y, 3);
		assert_eq!(dev.pointer_width, 16);
		assert_eq!(dev.pointer_height, 16);
		assert_eq!(dev.pointer_shape, vec![0xAA, 0xBB, 0xCC, 0xDD]);
	}
}
