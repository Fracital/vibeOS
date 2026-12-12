//! NT I/O Manager: Layered Device Stack, IRP dispatch, completion unwinding, and cancellation.
//!
//! Models `IoCreateDriver`, `IoCreateDevice`, `IoAttachDeviceToDeviceStack`, `IoDetachDevice`,
//! `IoAllocateIrp`, `IoCallDriver`, `IoSetCompletionRoutine`, `IoCompleteRequest`,
//! `IoMarkIrpPending`, and `IoCancelIrp` in `#![no_std]` + `alloc`.

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::rc::Rc;
use alloc::string::String;
use alloc::vec::Vec;
use core::cell::RefCell;

use super::super::status::{
	STATUS_CANCELLED, STATUS_INVALID_PARAMETER, STATUS_NO_SUCH_DEVICE, STATUS_PENDING,
	STATUS_SUCCESS,
};

/// Returned by a completion routine to halt completion unwinding and retain ownership of the IRP.
pub const STATUS_MORE_PROCESSING_REQUIRED: u32 = 0xc000_0016;
/// Returned by a completion routine to let `io_complete_request` continue unwinding.
pub const STATUS_CONTINUE_COMPLETION: u32 = STATUS_SUCCESS;
/// Returned when a driver has no dispatch routine for the requested major function.
pub const STATUS_INVALID_DEVICE_REQUEST: u32 = 0xc000_0010;

/// Device uses buffered I/O (`Irp::system_buffer`).
pub const DO_BUFFERED_IO: u32 = 0x0000_0004;
/// Device uses direct I/O (`Irp::mdl_address`).
pub const DO_DIRECT_IO: u32 = 0x0000_0010;
/// Device is still initializing.
pub const DO_DEVICE_INITIALIZING: u32 = 0x0000_0080;

/// Stack location control flag: `io_mark_irp_pending` was called at this stack level.
pub const SL_PENDING_RETURNED: u8 = 0x01;
/// Invoke completion routine if the IRP was cancelled.
pub const SL_INVOKE_ON_CANCEL: u8 = 0x20;
/// Invoke completion routine if `io_status.status` is a success/info status.
pub const SL_INVOKE_ON_SUCCESS: u8 = 0x40;
/// Invoke completion routine if `io_status.status` is an error/warning status.
pub const SL_INVOKE_ON_ERROR: u8 = 0x80;

pub const FILE_DEVICE_DISK: u32 = 0x0000_0007;
pub const FILE_DEVICE_DISK_FILE_SYSTEM: u32 = 0x0000_0008;
pub const FILE_DEVICE_UNKNOWN: u32 = 0x0000_0022;

pub type DriverId = u64;
pub type DeviceId = u64;
pub type FileObjectId = u64;
pub type IrpId = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum IrpMajorFunction {
	Create,
	Read,
	Write,
	DeviceControl,
	Close,
	Cleanup,
	FlushBuffers,
	LockControl,
	Pnp,
	Power,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct IoStatusBlock {
	pub status: u32,
	pub information: usize,
}

/// Memory Descriptor List used for `DO_DIRECT_IO` transfers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mdl {
	pub virtual_address: u64,
	pub byte_offset: u32,
	pub byte_count: usize,
	pub pages: Vec<u64>,
	pub mapped_buffer: Vec<u8>,
	pub locked: bool,
}

impl Mdl {
	pub fn new(virtual_address: u64, data: Vec<u8>) -> Self {
		let byte_count = data.len();
		let byte_offset = (virtual_address & 0xfff) as u32;
		let page_count = if byte_count == 0 {
			0
		} else {
			((byte_offset as usize + byte_count) + 0xfff) / 0x1000
		};
		let base_page = virtual_address & !0xfff;
		let mut pages = Vec::with_capacity(page_count);
		for i in 0..page_count {
			pages.push(base_page.wrapping_add((i as u64) * 0x1000));
		}
		Self {
			virtual_address,
			byte_offset,
			byte_count,
			pages,
			mapped_buffer: data,
			locked: true,
		}
	}

	pub fn unlock(&mut self) {
		self.locked = false;
	}
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum IoStackParameters {
	#[default]
	None,
	Create {
		desired_access: u32,
		share_access: u32,
		create_disposition: u32,
		file_attributes: u32,
	},
	Read {
		length: usize,
		byte_offset: u64,
		key: u32,
	},
	Write {
		length: usize,
		byte_offset: u64,
		key: u32,
	},
	DeviceControl {
		io_control_code: u32,
		input_buffer_length: usize,
		output_buffer_length: usize,
	},
	LockControl {
		byte_offset: u64,
		length: u64,
		key: u32,
		exclusive: bool,
		fail_immediately: bool,
		unlock: bool,
	},
	Pnp {
		minor_function: u8,
	},
	Power {
		minor_function: u8,
		power_state: u32,
	},
}

pub type DriverDispatchFn = dyn FnMut(&mut IoManager, DeviceId, &mut Irp) -> u32;
pub type IoCompletionRoutine = Box<dyn FnMut(&mut IoManager, DeviceId, &mut Irp, u64) -> u32>;
pub type IoCancelRoutine = Box<dyn FnMut(&mut IoManager, DeviceId, &mut Irp)>;

pub struct IoStackLocation {
	pub major_function: IrpMajorFunction,
	pub minor_function: u8,
	pub flags: u8,
	pub control: u8,
	pub parameters: IoStackParameters,
	pub device_object: Option<DeviceId>,
	pub file_object: Option<FileObjectId>,
	pub completion_routine: Option<IoCompletionRoutine>,
	pub context: u64,
}

impl Default for IoStackLocation {
	fn default() -> Self {
		Self {
			major_function: IrpMajorFunction::Create,
			minor_function: 0,
			flags: 0,
			control: 0,
			parameters: IoStackParameters::None,
			device_object: None,
			file_object: None,
			completion_routine: None,
			context: 0,
		}
	}
}

pub struct Irp {
	pub id: IrpId,
	pub stack_count: u8,
	/// 1-based stack location index, matching NT semantics:
	/// freshly allocated IRP has `current_location == stack_count + 1`.
	/// `io_call_driver` decrements `current_location`; `io_complete_request` increments it.
	pub current_location: u8,
	pub io_status: IoStatusBlock,
	pub pending_returned: bool,
	pub cancel: bool,
	pub completed: bool,
	pub priority_boost: i8,
	pub flags: u32,
	pub system_buffer: Option<Vec<u8>>,
	pub mdl_address: Option<Mdl>,
	pub user_buffer: Vec<u8>,
	pub cancel_routine: Option<IoCancelRoutine>,
	pub cancel_device_id: Option<DeviceId>,
	pub requestor_pid: u32,
	pub stack_locations: Vec<IoStackLocation>,
}

impl Irp {
	pub fn new(id: IrpId, stack_size: u8) -> Self {
		let count = stack_size.max(1);
		let mut stack_locations = Vec::with_capacity(count as usize);
		for _ in 0..count {
			stack_locations.push(IoStackLocation::default());
		}
		Self {
			id,
			stack_count: count,
			current_location: count + 1,
			io_status: IoStatusBlock::default(),
			pending_returned: false,
			cancel: false,
			completed: false,
			priority_boost: 0,
			flags: 0,
			system_buffer: None,
			mdl_address: None,
			user_buffer: Vec::new(),
			cancel_routine: None,
			cancel_device_id: None,
			requestor_pid: 0,
			stack_locations,
		}
	}

	/// Current stack location (`current_location` in `1..=stack_count`).
	pub fn current_stack_location(&self) -> Option<&IoStackLocation> {
		if self.current_location == 0 || self.current_location > self.stack_count {
			return None;
		}
		self.stack_locations.get((self.current_location - 1) as usize)
	}

	/// Mutable current stack location.
	pub fn current_stack_location_mut(&mut self) -> Option<&mut IoStackLocation> {
		if self.current_location == 0 || self.current_location > self.stack_count {
			return None;
		}
		self.stack_locations.get_mut((self.current_location - 1) as usize)
	}

	/// Next lower stack location (`current_location - 1` in `1..=stack_count`).
	pub fn next_stack_location(&self) -> Option<&IoStackLocation> {
		if self.current_location < 2 || self.current_location > self.stack_count + 1 {
			return None;
		}
		self.stack_locations.get((self.current_location - 2) as usize)
	}

	/// Mutable next lower stack location.
	pub fn next_stack_location_mut(&mut self) -> Option<&mut IoStackLocation> {
		if self.current_location < 2 || self.current_location > self.stack_count + 1 {
			return None;
		}
		self.stack_locations.get_mut((self.current_location - 2) as usize)
	}
}

pub struct DriverObject {
	pub id: DriverId,
	pub name: String,
	pub devices: Vec<DeviceId>,
	pub major_functions: BTreeMap<IrpMajorFunction, Rc<RefCell<DriverDispatchFn>>>,
}

#[derive(Debug, Clone)]
pub struct DeviceObject {
	pub id: DeviceId,
	pub driver_id: DriverId,
	pub name: String,
	pub device_type: u32,
	pub flags: u32,
	pub stack_size: u8,
	pub attached_device: Option<DeviceId>,
	pub lower_device: Option<DeviceId>,
	pub device_extension: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct FileObject {
	pub id: FileObjectId,
	pub device_id: DeviceId,
	pub file_name: String,
	pub current_byte_offset: u64,
	pub flags: u32,
	pub read_access: bool,
	pub write_access: bool,
	pub delete_access: bool,
	pub shared_read: bool,
	pub shared_write: bool,
	pub fs_context: u64,
	pub fs_context2: u64,
	pub cache_file_id: Option<u64>,
}

pub struct IoManager {
	next_driver_id: DriverId,
	next_device_id: DeviceId,
	next_file_id: FileObjectId,
	next_irp_id: IrpId,
	drivers: BTreeMap<DriverId, DriverObject>,
	devices: BTreeMap<DeviceId, DeviceObject>,
	files: BTreeMap<FileObjectId, FileObject>,
}

impl Default for IoManager {
	fn default() -> Self {
		Self::new()
	}
}

impl IoManager {
	pub fn new() -> Self {
		Self {
			next_driver_id: 1,
			next_device_id: 1,
			next_file_id: 1,
			next_irp_id: 1,
			drivers: BTreeMap::new(),
			devices: BTreeMap::new(),
			files: BTreeMap::new(),
		}
	}

	pub fn io_create_driver(&mut self, name: &str) -> DriverId {
		let id = self.next_driver_id;
		self.next_driver_id += 1;
		self.drivers.insert(
			id,
			DriverObject {
				id,
				name: String::from(name),
				devices: Vec::new(),
				major_functions: BTreeMap::new(),
			},
		);
		id
	}

	pub fn io_register_dispatch<F>(
		&mut self,
		driver_id: DriverId,
		major: IrpMajorFunction,
		handler: F,
	) -> Result<(), u32>
	where
		F: FnMut(&mut IoManager, DeviceId, &mut Irp) -> u32 + 'static,
	{
		let driver = self.drivers.get_mut(&driver_id).ok_or(STATUS_INVALID_PARAMETER)?;
		driver.major_functions.insert(major, Rc::new(RefCell::new(handler)));
		Ok(())
	}

	pub fn io_create_device(
		&mut self,
		driver_id: DriverId,
		name: &str,
		device_type: u32,
		flags: u32,
	) -> Result<DeviceId, u32> {
		if !self.drivers.contains_key(&driver_id) {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let id = self.next_device_id;
		self.next_device_id += 1;
		self.devices.insert(
			id,
			DeviceObject {
				id,
				driver_id,
				name: String::from(name),
				device_type,
				flags,
				stack_size: 1,
				attached_device: None,
				lower_device: None,
				device_extension: Vec::new(),
			},
		);
		if let Some(driver) = self.drivers.get_mut(&driver_id) {
			driver.devices.push(id);
		}
		Ok(id)
	}

	pub fn device(&self, device_id: DeviceId) -> Option<&DeviceObject> {
		self.devices.get(&device_id)
	}

	pub fn device_mut(&mut self, device_id: DeviceId) -> Option<&mut DeviceObject> {
		self.devices.get_mut(&device_id)
	}

	pub fn driver(&self, driver_id: DriverId) -> Option<&DriverObject> {
		self.drivers.get(&driver_id)
	}

	pub fn io_create_file_object(
		&mut self,
		device_id: DeviceId,
		file_name: &str,
		read_access: bool,
		write_access: bool,
	) -> Result<FileObjectId, u32> {
		if !self.devices.contains_key(&device_id) {
			return Err(STATUS_NO_SUCH_DEVICE);
		}
		let id = self.next_file_id;
		self.next_file_id += 1;
		self.files.insert(
			id,
			FileObject {
				id,
				device_id,
				file_name: String::from(file_name),
				current_byte_offset: 0,
				flags: 0,
				read_access,
				write_access,
				delete_access: false,
				shared_read: true,
				shared_write: true,
				fs_context: 0,
				fs_context2: 0,
				cache_file_id: None,
			},
		);
		Ok(id)
	}

	pub fn file_object(&self, file_id: FileObjectId) -> Option<&FileObject> {
		self.files.get(&file_id)
	}

	pub fn file_object_mut(&mut self, file_id: FileObjectId) -> Option<&mut FileObject> {
		self.files.get_mut(&file_id)
	}

	/// Walks to the topmost device attached above `device_id`.
	pub fn io_get_attached_device_reference(&self, device_id: DeviceId) -> Option<DeviceId> {
		let mut current = device_id;
		if !self.devices.contains_key(&current) {
			return None;
		}
		while let Some(next) = self.devices.get(&current).and_then(|d| d.attached_device) {
			current = next;
		}
		Some(current)
	}

	/// Attaches `source_device` to the top of the device stack containing `target_device`.
	/// Propagates `stack_size` upward through `source_device` and any devices attached above it.
	/// Returns the device `source_device` was directly attached to.
	pub fn io_attach_device_to_device_stack(
		&mut self,
		source_device: DeviceId,
		target_device: DeviceId,
	) -> Result<DeviceId, u32> {
		if source_device == target_device {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if !self.devices.contains_key(&source_device) || !self.devices.contains_key(&target_device) {
			return Err(STATUS_NO_SUCH_DEVICE);
		}
		if self.devices[&source_device].lower_device.is_some() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let top_device = self
			.io_get_attached_device_reference(target_device)
			.ok_or(STATUS_NO_SUCH_DEVICE)?;
		if top_device == source_device {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let top_stack_size = self.devices[&top_device].stack_size;
		if let Some(top) = self.devices.get_mut(&top_device) {
			top.attached_device = Some(source_device);
		}
		if let Some(src) = self.devices.get_mut(&source_device) {
			src.lower_device = Some(top_device);
		}
		self.propagate_stack_size(source_device, top_stack_size.saturating_add(1));
		Ok(top_device)
	}

	/// Detaches the device attached directly above `target_device` and recomputes `stack_size`.
	/// Returns the detached upper device ID.
	pub fn io_detach_device(&mut self, target_device: DeviceId) -> Result<DeviceId, u32> {
		let attached = self
			.devices
			.get(&target_device)
			.ok_or(STATUS_NO_SUCH_DEVICE)?
			.attached_device
			.ok_or(STATUS_INVALID_PARAMETER)?;
		if let Some(target) = self.devices.get_mut(&target_device) {
			target.attached_device = None;
		}
		if let Some(upper) = self.devices.get_mut(&attached) {
			upper.lower_device = None;
		}
		self.propagate_stack_size(attached, 1);
		Ok(attached)
	}

	fn propagate_stack_size(&mut self, start_device: DeviceId, start_size: u8) {
		let mut current = Some(start_device);
		let mut size = start_size;
		while let Some(dev_id) = current {
			if let Some(dev) = self.devices.get_mut(&dev_id) {
				dev.stack_size = size;
				current = dev.attached_device;
				size = size.saturating_add(1);
			} else {
				break;
			}
		}
	}

	/// Allocates a new IRP with `stack_size` I/O stack locations.
	pub fn io_allocate_irp(&mut self, stack_size: u8) -> Irp {
		let id = self.next_irp_id;
		self.next_irp_id += 1;
		Irp::new(id, stack_size)
	}

	/// Prepares IRP buffers according to the target device's `DO_BUFFERED_IO` or `DO_DIRECT_IO` flags.
	pub fn io_prepare_irp_buffers(
		&self,
		device_id: DeviceId,
		irp: &mut Irp,
		user_va: u64,
		user_data: Vec<u8>,
	) -> Result<(), u32> {
		let flags = self.devices.get(&device_id).ok_or(STATUS_NO_SUCH_DEVICE)?.flags;
		if (flags & DO_BUFFERED_IO) != 0 {
			irp.system_buffer = Some(user_data.clone());
			irp.user_buffer = user_data;
			irp.mdl_address = None;
		} else if (flags & DO_DIRECT_IO) != 0 {
			irp.mdl_address = Some(Mdl::new(user_va, user_data));
			irp.system_buffer = None;
			irp.user_buffer.clear();
		} else {
			irp.user_buffer = user_data;
			irp.system_buffer = None;
			irp.mdl_address = None;
		}
		Ok(())
	}

	/// Copies the current stack location's parameters to the next lower stack location.
	pub fn io_copy_current_irp_stack_location_to_next(&self, irp: &mut Irp) -> Result<(), u32> {
		if irp.current_location < 2 || irp.current_location > irp.stack_count {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let cur_idx = (irp.current_location - 1) as usize;
		let next_idx = (irp.current_location - 2) as usize;
		let major = irp.stack_locations[cur_idx].major_function;
		let minor = irp.stack_locations[cur_idx].minor_function;
		let flags = irp.stack_locations[cur_idx].flags;
		let params = irp.stack_locations[cur_idx].parameters.clone();
		let file_obj = irp.stack_locations[cur_idx].file_object;
		let next = &mut irp.stack_locations[next_idx];
		next.major_function = major;
		next.minor_function = minor;
		next.flags = flags;
		next.control = 0;
		next.parameters = params;
		next.file_object = file_obj;
		next.completion_routine = None;
		next.context = 0;
		Ok(())
	}

	/// Skips the current stack location so the next `io_call_driver` reuses it directly.
	pub fn io_skip_current_irp_stack_location(&self, irp: &mut Irp) {
		irp.current_location = irp.current_location.saturating_add(1);
	}

	/// Installs a completion routine on the next lower stack location.
	pub fn io_set_completion_routine<F>(
		&self,
		irp: &mut Irp,
		routine: F,
		context: u64,
		invoke_on_success: bool,
		invoke_on_error: bool,
		invoke_on_cancel: bool,
	) -> Result<(), u32>
	where
		F: FnMut(&mut IoManager, DeviceId, &mut Irp, u64) -> u32 + 'static,
	{
		let next = irp.next_stack_location_mut().ok_or(STATUS_INVALID_PARAMETER)?;
		let mut control = 0u8;
		if invoke_on_success {
			control |= SL_INVOKE_ON_SUCCESS;
		}
		if invoke_on_error {
			control |= SL_INVOKE_ON_ERROR;
		}
		if invoke_on_cancel {
			control |= SL_INVOKE_ON_CANCEL;
		}
		next.control = control;
		next.completion_routine = Some(Box::new(routine));
		next.context = context;
		Ok(())
	}

	/// Marks the current stack location as pending (`SL_PENDING_RETURNED`).
	pub fn io_mark_irp_pending(&self, irp: &mut Irp) {
		if let Some(cur) = irp.current_stack_location_mut() {
			cur.control |= SL_PENDING_RETURNED;
		}
	}

	/// Installs or clears a cancel routine on `irp`.
	pub fn io_set_cancel_routine<F>(
		&self,
		irp: &mut Irp,
		device_id: DeviceId,
		routine: Option<F>,
	) where
		F: FnMut(&mut IoManager, DeviceId, &mut Irp) + 'static,
	{
		irp.cancel_device_id = if routine.is_some() { Some(device_id) } else { None };
		irp.cancel_routine = routine.map(|r| Box::new(r) as IoCancelRoutine);
	}

	/// Dispatches `irp` to `device_id`'s driver for the major function in the next stack location.
	pub fn io_call_driver(&mut self, device_id: DeviceId, irp: &mut Irp) -> u32 {
		if irp.current_location < 2 {
			irp.io_status.status = STATUS_INVALID_PARAMETER;
			return STATUS_INVALID_PARAMETER;
		}
		let driver_id = match self.devices.get(&device_id) {
			Some(dev) => dev.driver_id,
			None => {
				irp.io_status.status = STATUS_NO_SUCH_DEVICE;
				return STATUS_NO_SUCH_DEVICE;
			}
		};

		irp.current_location -= 1;
		let major = {
			let cur = match irp.current_stack_location_mut() {
				Some(loc) => loc,
				None => {
					irp.io_status.status = STATUS_INVALID_PARAMETER;
					return STATUS_INVALID_PARAMETER;
				}
			};
			cur.device_object = Some(device_id);
			cur.major_function
		};

		let dispatch = self
			.drivers
			.get(&driver_id)
			.and_then(|drv| drv.major_functions.get(&major))
			.cloned();

		match dispatch {
			Some(handler) => (handler.borrow_mut())(self, device_id, irp),
			None => {
				irp.io_status.status = STATUS_INVALID_DEVICE_REQUEST;
				irp.io_status.information = 0;
				self.io_complete_request(irp, 0);
				STATUS_INVALID_DEVICE_REQUEST
			}
		}
	}

	/// Unwinds the IRP stack upward, invoking eligible completion routines.
	/// Halts immediately if a completion routine returns `STATUS_MORE_PROCESSING_REQUIRED`.
	pub fn io_complete_request(&mut self, irp: &mut Irp, priority_boost: i8) -> u32 {
		irp.priority_boost = priority_boost;
		// Clear any lingering cancel routine once completion begins.
		irp.cancel_routine = None;
		irp.cancel_device_id = None;

		while irp.current_location <= irp.stack_count {
			let idx = (irp.current_location - 1) as usize;
			let (control, completion_routine, context) = {
				let loc = &mut irp.stack_locations[idx];
				(loc.control, loc.completion_routine.take(), loc.context)
			};

			if (control & SL_PENDING_RETURNED) != 0 {
				irp.pending_returned = true;
			}

			// Advance to the caller's stack location before invoking its completion routine.
			irp.current_location += 1;

			if let Some(mut routine) = completion_routine {
				let is_success = (irp.io_status.status & 0x8000_0000) == 0;
				let should_invoke = (is_success && (control & SL_INVOKE_ON_SUCCESS) != 0)
					|| (!is_success && (control & SL_INVOKE_ON_ERROR) != 0)
					|| (irp.cancel && (control & SL_INVOKE_ON_CANCEL) != 0);

				if should_invoke {
					let owner_device = irp
						.current_stack_location()
						.and_then(|loc| loc.device_object)
						.unwrap_or(0);
					let status = routine(self, owner_device, irp, context);
					if status == STATUS_MORE_PROCESSING_REQUIRED {
						return STATUS_MORE_PROCESSING_REQUIRED;
					}
				}
			}
		}

		// Finalize buffered/direct I/O buffers when completion reaches the top.
		if let Some(ref sys_buf) = irp.system_buffer {
			let copy_len = irp.io_status.information.min(sys_buf.len());
			if copy_len > 0 {
				if irp.user_buffer.len() < copy_len {
					irp.user_buffer.resize(copy_len, 0);
				}
				irp.user_buffer[..copy_len].copy_from_slice(&sys_buf[..copy_len]);
			}
		}
		if let Some(ref mut mdl) = irp.mdl_address {
			mdl.unlock();
		}

		irp.completed = true;
		irp.io_status.status
	}

	/// Attempts to cancel `irp`. Sets `irp.cancel = true` and invokes any installed cancel routine.
	/// Returns `true` if a cancel routine was present and invoked.
	pub fn io_cancel_irp(&mut self, irp: &mut Irp) -> bool {
		irp.cancel = true;
		let cancel_routine = irp.cancel_routine.take();
		let dev_id = irp.cancel_device_id.take().unwrap_or(0);
		if let Some(mut routine) = cancel_routine {
			routine(self, dev_id, irp);
			true
		} else {
			false
		}
	}

	/// Convenience helper to mark an IRP cancelled with `STATUS_CANCELLED` and complete it.
	pub fn io_complete_cancelled(&mut self, irp: &mut Irp) -> u32 {
		irp.io_status.status = STATUS_CANCELLED;
		irp.io_status.information = 0;
		self.io_complete_request(irp, 0)
	}

	/// Helper for building and dispatching a synchronous single-buffer request to the top of a device stack.
	pub fn build_irp_for_device(
		&mut self,
		device_id: DeviceId,
		major: IrpMajorFunction,
		parameters: IoStackParameters,
		file_object: Option<FileObjectId>,
	) -> Result<(DeviceId, Irp), u32> {
		let top_device = self
			.io_get_attached_device_reference(device_id)
			.ok_or(STATUS_NO_SUCH_DEVICE)?;
		let stack_size = self.devices[&top_device].stack_size;
		let mut irp = self.io_allocate_irp(stack_size);
		if let Some(next) = irp.next_stack_location_mut() {
			next.major_function = major;
			next.parameters = parameters;
			next.file_object = file_object;
		}
		Ok((top_device, irp))
	}
}

/// Checks whether an NTSTATUS represents a pending operation.
pub fn is_pending(status: u32) -> bool {
	status == STATUS_PENDING
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;
	use std::rc::Rc;
	use std::cell::RefCell;

	#[test]
	fn layered_device_stack_attach_detach_propagates_stack_size() {
		let mut io = IoManager::new();
		let d1 = io.io_create_driver("\\Driver\\Disk");
		let d2 = io.io_create_driver("\\Driver\\Fs");
		let d3 = io.io_create_driver("\\Driver\\Filter");

		let dev_disk = io.io_create_device(d1, "\\Device\\Harddisk0", FILE_DEVICE_DISK, DO_DIRECT_IO).unwrap();
		let dev_fs = io.io_create_device(d2, "\\Device\\Ntfs0", FILE_DEVICE_DISK_FILE_SYSTEM, DO_BUFFERED_IO).unwrap();
		let dev_flt = io.io_create_device(d3, "\\Device\\AvFilter", FILE_DEVICE_DISK_FILE_SYSTEM, DO_BUFFERED_IO).unwrap();

		assert_eq!(io.device(dev_disk).unwrap().stack_size, 1);

		let attached_to = io.io_attach_device_to_device_stack(dev_fs, dev_disk).unwrap();
		assert_eq!(attached_to, dev_disk);
		assert_eq!(io.device(dev_fs).unwrap().stack_size, 2);

		let attached_to2 = io.io_attach_device_to_device_stack(dev_flt, dev_disk).unwrap();
		assert_eq!(attached_to2, dev_fs);
		assert_eq!(io.device(dev_flt).unwrap().stack_size, 3);
		assert_eq!(io.io_get_attached_device_reference(dev_disk), Some(dev_flt));

		// Detach top filter from dev_fs.
		let detached = io.io_detach_device(dev_fs).unwrap();
		assert_eq!(detached, dev_flt);
		assert_eq!(io.device(dev_flt).unwrap().stack_size, 1);
		assert_eq!(io.device(dev_fs).unwrap().attached_device, None);
		assert_eq!(io.io_get_attached_device_reference(dev_disk), Some(dev_fs));
	}

	#[test]
	fn descending_dispatch_and_ascending_completion_with_more_processing_required() {
		let mut io = IoManager::new();
		let trace: Rc<RefCell<Vec<&'static str>>> = Rc::new(RefCell::new(Vec::new()));

		let drv_low = io.io_create_driver("\\Driver\\Low");
		let drv_mid = io.io_create_driver("\\Driver\\Mid");
		let drv_top = io.io_create_driver("\\Driver\\Top");

		let dev_low = io.io_create_device(drv_low, "\\Device\\Low", FILE_DEVICE_UNKNOWN, DO_BUFFERED_IO).unwrap();
		let dev_mid = io.io_create_device(drv_mid, "\\Device\\Mid", FILE_DEVICE_UNKNOWN, DO_BUFFERED_IO).unwrap();
		let dev_top = io.io_create_device(drv_top, "\\Device\\Top", FILE_DEVICE_UNKNOWN, DO_BUFFERED_IO).unwrap();

		io.io_attach_device_to_device_stack(dev_mid, dev_low).unwrap();
		io.io_attach_device_to_device_stack(dev_top, dev_low).unwrap();

		let t = trace.clone();
		io.io_register_dispatch(drv_top, IrpMajorFunction::Read, move |mgr, dev, irp| {
			t.borrow_mut().push("top_dispatch");
			let lower = mgr.device(dev).unwrap().lower_device.unwrap();
			mgr.io_copy_current_irp_stack_location_to_next(irp).unwrap();
			let tc = t.clone();
			mgr.io_set_completion_routine(
				irp,
				move |_mgr, _dev, _irp, _ctx| {
					tc.borrow_mut().push("top_complete");
					STATUS_CONTINUE_COMPLETION
				},
				1,
				true,
				true,
				true,
			)
			.unwrap();
			mgr.io_call_driver(lower, irp)
		})
		.unwrap();

		let t = trace.clone();
		io.io_register_dispatch(drv_mid, IrpMajorFunction::Read, move |mgr, dev, irp| {
			t.borrow_mut().push("mid_dispatch");
			let lower = mgr.device(dev).unwrap().lower_device.unwrap();
			mgr.io_copy_current_irp_stack_location_to_next(irp).unwrap();
			let tc = t.clone();
			mgr.io_set_completion_routine(
				irp,
				move |_mgr, _dev, _irp, _ctx| {
					tc.borrow_mut().push("mid_complete_pause");
					STATUS_MORE_PROCESSING_REQUIRED
				},
				2,
				true,
				true,
				true,
			)
			.unwrap();
			mgr.io_call_driver(lower, irp)
		})
		.unwrap();

		let t = trace.clone();
		io.io_register_dispatch(drv_low, IrpMajorFunction::Read, move |mgr, _dev, irp| {
			t.borrow_mut().push("low_dispatch");
			if let Some(ref mut buf) = irp.system_buffer {
				buf[0..4].copy_from_slice(b"VIBE");
			}
			irp.io_status.status = STATUS_SUCCESS;
			irp.io_status.information = 4;
			mgr.io_complete_request(irp, 1);
			STATUS_SUCCESS
		})
		.unwrap();

		let (top, mut irp) = io
			.build_irp_for_device(
				dev_low,
				IrpMajorFunction::Read,
				IoStackParameters::Read {
					length: 4,
					byte_offset: 0,
					key: 0,
				},
				None,
			)
			.unwrap();
		io.io_prepare_irp_buffers(top, &mut irp, 0x1000, vec![0; 4]).unwrap();

		let status = io.io_call_driver(top, &mut irp);
		assert_eq!(status, STATUS_SUCCESS);
		// Mid paused completion with STATUS_MORE_PROCESSING_REQUIRED, so top_complete has not run yet.
		assert!(!irp.completed);
		assert_eq!(
			*trace.borrow(),
			vec!["top_dispatch", "mid_dispatch", "low_dispatch", "mid_complete_pause"]
		);

		// Resume completion from mid.
		let final_status = io.io_complete_request(&mut irp, 0);
		assert_eq!(final_status, STATUS_SUCCESS);
		assert!(irp.completed);
		assert_eq!(&irp.user_buffer[..4], b"VIBE");
		assert_eq!(
			*trace.borrow(),
			vec![
				"top_dispatch",
				"mid_dispatch",
				"low_dispatch",
				"mid_complete_pause",
				"top_complete"
			]
		);
	}

	#[test]
	fn pending_irp_and_async_cancellation() {
		let mut io = IoManager::new();
		let drv = io.io_create_driver("\\Driver\\Async");
		let dev = io.io_create_device(drv, "\\Device\\Async0", FILE_DEVICE_UNKNOWN, DO_DIRECT_IO).unwrap();

		io.io_register_dispatch(drv, IrpMajorFunction::DeviceControl, |mgr, dev_id, irp| {
			mgr.io_mark_irp_pending(irp);
			mgr.io_set_cancel_routine(
				irp,
				dev_id,
				Some(|mgr: &mut IoManager, _dev: DeviceId, irp: &mut Irp| {
					mgr.io_complete_cancelled(irp);
				}),
			);
			STATUS_PENDING
		})
		.unwrap();

		let (top, mut irp) = io
			.build_irp_for_device(
				dev,
				IrpMajorFunction::DeviceControl,
				IoStackParameters::DeviceControl {
					io_control_code: 0x220004,
					input_buffer_length: 8,
					output_buffer_length: 8,
				},
				None,
			)
			.unwrap();
		io.io_prepare_irp_buffers(top, &mut irp, 0x2000, vec![0xaa; 8]).unwrap();
		assert!(irp.mdl_address.as_ref().unwrap().locked);

		let st = io.io_call_driver(top, &mut irp);
		assert!(is_pending(st));
		assert!(!irp.completed);

		assert!(io.io_cancel_irp(&mut irp));
		assert!(irp.cancel);
		assert!(irp.completed);
		assert!(irp.pending_returned);
		assert_eq!(irp.io_status.status, STATUS_CANCELLED);
		assert!(!irp.mdl_address.as_ref().unwrap().locked);

		// Cancelling again does not re-invoke the cleared cancel routine.
		assert!(!io.io_cancel_irp(&mut irp));
	}

	#[test]
	fn pnp_power_cleanup_close_flush_dispatch() {
		let mut io = IoManager::new();
		let seen: Rc<RefCell<Vec<IrpMajorFunction>>> = Rc::new(RefCell::new(Vec::new()));
		let drv = io.io_create_driver("\\Driver\\AllMajors");
		let dev = io.io_create_device(drv, "\\Device\\All", FILE_DEVICE_DISK, DO_BUFFERED_IO).unwrap();

		for major in [
			IrpMajorFunction::Create,
			IrpMajorFunction::FlushBuffers,
			IrpMajorFunction::Cleanup,
			IrpMajorFunction::Close,
			IrpMajorFunction::Pnp,
			IrpMajorFunction::Power,
		] {
			let s = seen.clone();
			io.io_register_dispatch(drv, major, move |mgr, _dev, irp| {
				s.borrow_mut().push(major);
				irp.io_status.status = STATUS_SUCCESS;
				mgr.io_complete_request(irp, 0);
				STATUS_SUCCESS
			})
			.unwrap();
		}

		for (major, params) in [
			(IrpMajorFunction::Create, IoStackParameters::Create { desired_access: 0x120089, share_access: 3, create_disposition: 1, file_attributes: 0x80 }),
			(IrpMajorFunction::FlushBuffers, IoStackParameters::None),
			(IrpMajorFunction::Cleanup, IoStackParameters::None),
			(IrpMajorFunction::Close, IoStackParameters::None),
			(IrpMajorFunction::Pnp, IoStackParameters::Pnp { minor_function: 0 }),
			(IrpMajorFunction::Power, IoStackParameters::Power { minor_function: 2, power_state: 1 }),
		] {
			let (top, mut irp) = io.build_irp_for_device(dev, major, params, None).unwrap();
			assert_eq!(io.io_call_driver(top, &mut irp), STATUS_SUCCESS);
			assert!(irp.completed);
		}
		assert_eq!(seen.borrow().len(), 6);
	}
}
