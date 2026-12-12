//! NT I/O Manager (`Io*`), Cache Manager (`Cc*`), and Filesystem Runtime Library (`FsRtl*`).
//!
//! All subsystems are `#![no_std]` + `alloc` clean.

pub mod cache;
pub mod fsrtl;
pub mod irp;

pub use cache::{
	BcbHandle, CacheBackingStore, CacheManager, LazyWriterReport, MemoryBackingStore,
	SharedCacheMap, Vacb, VACB_MAPPING_GRANULARITY, VACB_MAPPING_GRANULARITY_U64,
};
pub use fsrtl::{
	fsrtl_initialize_large_mcb, fsrtl_is_name_in_expression, ByteRangeLock, FileLock,
	FileLockRequest, FileLockResult, LargeMcb, McbEntry, McbLookupResult, WaitingFileLock,
	DOS_DOT, DOS_QM, DOS_STAR, STATUS_FILE_LOCK_CONFLICT, STATUS_LOCK_NOT_GRANTED,
	STATUS_RANGE_NOT_LOCKED,
};
pub use irp::{
	DeviceId, DeviceObject, DriverDispatchFn, DriverId, DriverObject, FileObject, FileObjectId,
	IoCancelRoutine, IoCompletionRoutine, IoManager, IoStackLocation, IoStackParameters,
	IoStatusBlock, Irp, IrpId, IrpMajorFunction, Mdl, DO_BUFFERED_IO, DO_DEVICE_INITIALIZING,
	DO_DIRECT_IO, FILE_DEVICE_DISK, FILE_DEVICE_DISK_FILE_SYSTEM, FILE_DEVICE_UNKNOWN,
	SL_INVOKE_ON_CANCEL, SL_INVOKE_ON_ERROR, SL_INVOKE_ON_SUCCESS, SL_PENDING_RETURNED,
	STATUS_CONTINUE_COMPLETION, STATUS_INVALID_DEVICE_REQUEST, STATUS_MORE_PROCESSING_REQUIRED,
};

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::{STATUS_ACCESS_DENIED, STATUS_SUCCESS};
	use alloc::vec;
	use alloc::vec::Vec;
	use core::cell::RefCell;
	use alloc::rc::Rc;

	/// End-to-end integration test:
	/// Layered driver stack (Filter -> Filesystem -> Block Disk) with:
	/// - FsRtl wildcard filtering in the filter driver (`fsrtl_is_name_in_expression`)
	/// - FsRtl byte-range lock enforcement (`FileLock`)
	/// - Cache Manager buffered read/write + lazy writer (`CacheManager`)
	/// - FsRtl `LargeMcb` VBN -> LBN mapping to backing disk sectors
	#[test]
	fn end_to_end_driver_stack_cache_manager_and_fsrtl() {
		const SECTOR_SIZE: u64 = 512;
		const FILE_ID: u64 = 42;

		struct FsState {
			cache: CacheManager,
			backing: MemoryBackingStore,
			file_lock: FileLock,
			mcb: LargeMcb,
			next_free_lbn: u64,
			filter_completions: usize,
		}

		let state = Rc::new(RefCell::new(FsState {
			cache: CacheManager::new(4),
			backing: MemoryBackingStore::new(),
			file_lock: FileLock::new(),
			mcb: fsrtl_initialize_large_mcb(),
			next_free_lbn: 1000,
			filter_completions: 0,
		}));

		let mut io = IoManager::new();
		let drv_disk = io.io_create_driver("\\Driver\\Disk");
		let drv_fs = io.io_create_driver("\\Driver\\VibeFs");
		let drv_flt = io.io_create_driver("\\Driver\\AuditFilter");

		let dev_disk = io
			.io_create_device(drv_disk, "\\Device\\Harddisk0", FILE_DEVICE_DISK, DO_DIRECT_IO)
			.unwrap();
		let dev_fs = io
			.io_create_device(
				drv_fs,
				"\\Device\\VibeFs0",
				FILE_DEVICE_DISK_FILE_SYSTEM,
				DO_BUFFERED_IO,
			)
			.unwrap();
		let dev_flt = io
			.io_create_device(
				drv_flt,
				"\\Device\\AuditFilter0",
				FILE_DEVICE_DISK_FILE_SYSTEM,
				DO_BUFFERED_IO,
			)
			.unwrap();

		io.io_attach_device_to_device_stack(dev_fs, dev_disk).unwrap();
		io.io_attach_device_to_device_stack(dev_flt, dev_disk).unwrap();

		// Filter driver: blocks CREATE matching "*.SECRET", passes everything else down with a completion routine.
		let st_flt = state.clone();
		io.io_register_dispatch(drv_flt, IrpMajorFunction::Create, move |mgr, dev, irp| {
			let file_id = irp.current_stack_location().and_then(|s| s.file_object);
			if let Some(fo_id) = file_id {
				if let Some(fo) = mgr.file_object(fo_id) {
					if fsrtl_is_name_in_expression("<.SECRET", &fo.file_name, true) {
						irp.io_status.status = STATUS_ACCESS_DENIED;
						mgr.io_complete_request(irp, 0);
						return STATUS_ACCESS_DENIED;
					}
				}
			}
			let lower = mgr.device(dev).unwrap().lower_device.unwrap();
			mgr.io_copy_current_irp_stack_location_to_next(irp).unwrap();
			let st_c = st_flt.clone();
			mgr.io_set_completion_routine(
				irp,
				move |_mgr, _dev, _irp, _ctx| {
					st_c.borrow_mut().filter_completions += 1;
					STATUS_CONTINUE_COMPLETION
				},
				0,
				true,
				false,
				false,
			)
			.unwrap();
			mgr.io_call_driver(lower, irp)
		})
		.unwrap();

		for major in [
			IrpMajorFunction::LockControl,
			IrpMajorFunction::Write,
			IrpMajorFunction::Read,
			IrpMajorFunction::FlushBuffers,
		] {
			io.io_register_dispatch(drv_flt, major, move |mgr, dev, irp| {
				let lower = mgr.device(dev).unwrap().lower_device.unwrap();
				mgr.io_skip_current_irp_stack_location(irp);
				mgr.io_call_driver(lower, irp)
			})
			.unwrap();
		}

		// Filesystem CREATE: initializes SharedCacheMap.
		let st = state.clone();
		io.io_register_dispatch(drv_fs, IrpMajorFunction::Create, move |mgr, _dev, irp| {
			st.borrow_mut().cache.cc_initialize_cache_map(FILE_ID, 0, 0).unwrap();
			irp.io_status.status = STATUS_SUCCESS;
			mgr.io_complete_request(irp, 0);
			STATUS_SUCCESS
		})
		.unwrap();

		// Filesystem LOCK_CONTROL: delegates to FsRtl FileLock.
		let st = state.clone();
		io.io_register_dispatch(drv_fs, IrpMajorFunction::LockControl, move |mgr, _dev, irp| {
			let (fo_id, params) = {
				let loc = irp.current_stack_location().unwrap();
				(loc.file_object.unwrap_or(0), loc.parameters.clone())
			};
			let status = if let IoStackParameters::LockControl {
				byte_offset,
				length,
				key,
				exclusive,
				fail_immediately,
				unlock,
			} = params
			{
				let req = if unlock {
					FileLockRequest::UnlockSingle {
						byte_offset,
						length,
						key,
						file_object: fo_id,
						process_id: irp.requestor_pid,
					}
				} else {
					FileLockRequest::Lock {
						byte_offset,
						length,
						key,
						file_object: fo_id,
						process_id: irp.requestor_pid,
						exclusive,
						fail_immediately,
						waiter_id: irp.id,
					}
				};
				st.borrow_mut().file_lock.fsrtl_process_file_lock(req).status
			} else {
				STATUS_INVALID_DEVICE_REQUEST
			};
			irp.io_status.status = status;
			mgr.io_complete_request(irp, 0);
			status
		})
		.unwrap();

		// Filesystem WRITE: checks byte-range lock, allocates MCB extents, writes through CacheManager.
		let st = state.clone();
		io.io_register_dispatch(drv_fs, IrpMajorFunction::Write, move |mgr, _dev, irp| {
			let (fo_id, offset, length, key) = {
				let loc = irp.current_stack_location().unwrap();
				match loc.parameters {
					IoStackParameters::Write {
						length,
						byte_offset,
						key,
					} => (loc.file_object.unwrap_or(0), byte_offset, length, key),
					_ => return STATUS_INVALID_DEVICE_REQUEST,
				}
			};
			let result = {
				let mut fs = st.borrow_mut();
				if !fs.file_lock.check_lock_for_write_access(
					offset,
					length as u64,
					key,
					fo_id,
					irp.requestor_pid,
				) {
					Err(STATUS_FILE_LOCK_CONFLICT)
				} else {
					// Allocate disk sectors in LargeMcb if not mapped yet.
					let start_vbn = offset / SECTOR_SIZE;
					let end_vbn = (offset + length as u64 + SECTOR_SIZE - 1) / SECTOR_SIZE;
					for vbn in start_vbn..end_vbn {
						let mapped = fs
							.mcb
							.lookup_mcb_entry(vbn)
							.and_then(|r| r.lbn)
							.is_some();
						if !mapped {
							let lbn = fs.next_free_lbn;
							fs.next_free_lbn += 1;
							fs.mcb.add_mcb_entry(vbn, lbn, 1);
						}
					}
					let data = irp.system_buffer.as_deref().unwrap_or(&[]);
					let FsState {
						ref mut cache,
						ref mut backing,
						..
					} = *fs;
					Ok(cache
						.cc_copy_write(FILE_ID, offset, &data[..length], true, backing)
						.unwrap())
				}
			};
			match result {
				Ok(written) => {
					irp.io_status.status = STATUS_SUCCESS;
					irp.io_status.information = written;
					mgr.io_complete_request(irp, 0);
					STATUS_SUCCESS
				}
				Err(status) => {
					irp.io_status.status = status;
					irp.io_status.information = 0;
					mgr.io_complete_request(irp, 0);
					status
				}
			}
		})
		.unwrap();

		// Filesystem READ: checks byte-range lock, reads from CacheManager.
		let st = state.clone();
		io.io_register_dispatch(drv_fs, IrpMajorFunction::Read, move |mgr, _dev, irp| {
			let (fo_id, offset, length, key) = {
				let loc = irp.current_stack_location().unwrap();
				match loc.parameters {
					IoStackParameters::Read {
						length,
						byte_offset,
						key,
					} => (loc.file_object.unwrap_or(0), byte_offset, length, key),
					_ => return STATUS_INVALID_DEVICE_REQUEST,
				}
			};
			let result = {
				let mut fs = st.borrow_mut();
				if !fs.file_lock.check_lock_for_read_access(
					offset,
					length as u64,
					key,
					fo_id,
					irp.requestor_pid,
				) {
					Err(STATUS_FILE_LOCK_CONFLICT)
				} else {
					let mut out = vec![0u8; length];
					let FsState {
						ref mut cache,
						ref mut backing,
						..
					} = *fs;
					let read = cache
						.cc_copy_read(FILE_ID, offset, &mut out, true, backing)
						.unwrap();
					Ok((out, read))
				}
			};
			match result {
				Ok((out, read)) => {
					irp.system_buffer = Some(out);
					irp.io_status.status = STATUS_SUCCESS;
					irp.io_status.information = read;
					mgr.io_complete_request(irp, 0);
					STATUS_SUCCESS
				}
				Err(status) => {
					irp.io_status.status = status;
					irp.io_status.information = 0;
					mgr.io_complete_request(irp, 0);
					status
				}
			}
		})
		.unwrap();

		// 1. Filter blocks opening a ".secret" file via FsRtl wildcard match.
		let fo_secret = io
			.io_create_file_object(dev_fs, "keys.secret", true, false)
			.unwrap();
		let (top, mut irp_secret) = io
			.build_irp_for_device(
				dev_disk,
				IrpMajorFunction::Create,
				IoStackParameters::Create {
					desired_access: 1,
					share_access: 3,
					create_disposition: 1,
					file_attributes: 0,
				},
				Some(fo_secret),
			)
			.unwrap();
		assert_eq!(io.io_call_driver(top, &mut irp_secret), STATUS_ACCESS_DENIED);

		// 2. Open normal file "report.dat" (pid 100) and a second handle (pid 200).
		let fo1 = io
			.io_create_file_object(dev_fs, "report.dat", true, true)
			.unwrap();
		let fo2 = io
			.io_create_file_object(dev_fs, "report.dat", true, true)
			.unwrap();
		let (top, mut irp_open) = io
			.build_irp_for_device(
				dev_disk,
				IrpMajorFunction::Create,
				IoStackParameters::Create {
					desired_access: 3,
					share_access: 3,
					create_disposition: 1,
					file_attributes: 0,
				},
				Some(fo1),
			)
			.unwrap();
		assert_eq!(io.io_call_driver(top, &mut irp_open), STATUS_SUCCESS);
		assert_eq!(state.borrow().filter_completions, 1);

		// 3. Process 100 acquires an exclusive byte-range lock on [0, 1024).
		let (top, mut irp_lock) = io
			.build_irp_for_device(
				dev_disk,
				IrpMajorFunction::LockControl,
				IoStackParameters::LockControl {
					byte_offset: 0,
					length: 1024,
					key: 7,
					exclusive: true,
					fail_immediately: true,
					unlock: false,
				},
				Some(fo1),
			)
			.unwrap();
		irp_lock.requestor_pid = 100;
		assert_eq!(io.io_call_driver(top, &mut irp_lock), STATUS_SUCCESS);

		// 4. Process 200 tries to write [0, 16) -> blocked by FileLock conflict!
		let (top, mut irp_w_blocked) = io
			.build_irp_for_device(
				dev_disk,
				IrpMajorFunction::Write,
				IoStackParameters::Write {
					length: 16,
					byte_offset: 0,
					key: 0,
				},
				Some(fo2),
			)
			.unwrap();
		irp_w_blocked.requestor_pid = 200;
		io.io_prepare_irp_buffers(top, &mut irp_w_blocked, 0, vec![0xee; 16])
			.unwrap();
		assert_eq!(
			io.io_call_driver(top, &mut irp_w_blocked),
			STATUS_FILE_LOCK_CONFLICT
		);

		// 5. Process 100 writes 1024 bytes (2 contiguous sectors) through the cache.
		let payload: Vec<u8> = (0..1024).map(|i| (i & 0xff) as u8).collect();
		let (top, mut irp_w) = io
			.build_irp_for_device(
				dev_disk,
				IrpMajorFunction::Write,
				IoStackParameters::Write {
					length: payload.len(),
					byte_offset: 0,
					key: 7,
				},
				Some(fo1),
			)
			.unwrap();
		irp_w.requestor_pid = 100;
		io.io_prepare_irp_buffers(top, &mut irp_w, 0, payload.clone())
			.unwrap();
		assert_eq!(io.io_call_driver(top, &mut irp_w), STATUS_SUCCESS);
		assert_eq!(irp_w.io_status.information, 1024);

		// Verify MCB coalesced the 2 sectors into 1 contiguous run (VBN 0..2 -> LBN 1000..1002).
		{
			let fs = state.borrow();
			assert_eq!(fs.mcb.number_of_runs(), 1);
			assert_eq!(
				fs.mcb.get_next_mcb_entry(0),
				Some(McbEntry {
					vbn: 0,
					lbn: Some(1000),
					sector_count: 2,
				})
			);
		}

		// 6. Process 100 reads back from cache (buffered I/O copies system_buffer -> user_buffer).
		let (top, mut irp_r) = io
			.build_irp_for_device(
				dev_disk,
				IrpMajorFunction::Read,
				IoStackParameters::Read {
					length: 1024,
					byte_offset: 0,
					key: 7,
				},
				Some(fo1),
			)
			.unwrap();
		irp_r.requestor_pid = 100;
		io.io_prepare_irp_buffers(top, &mut irp_r, 0, vec![0; 1024])
			.unwrap();
		assert_eq!(io.io_call_driver(top, &mut irp_r), STATUS_SUCCESS);
		assert_eq!(irp_r.user_buffer, payload);

		// 7. Lazy writer flushes dirty cached bytes to the backing store.
		{
			let mut fs = state.borrow_mut();
			let FsState {
				ref mut cache,
				ref mut backing,
				..
			} = *fs;
			let rep = cache.lazy_writer_tick(4, backing).unwrap();
			assert_eq!(rep.vacbs_flushed, 1);
			assert_eq!(rep.bytes_flushed, 1024);
			assert_eq!(backing.file_bytes(FILE_ID).unwrap(), payload.as_slice());
		}
	}
}
