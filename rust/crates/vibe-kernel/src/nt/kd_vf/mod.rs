//! NT Kernel Debugger (`Kd*`), `DbgPrintEx`, Driver Verifier (`Vf*`),
//! Kernel PnP Resource Arbiter (`PnpArbiter`), and `KeBugCheckEx`.

pub mod arbiter;
pub mod kd;
pub mod verifier;

pub use arbiter::{
	ArbiterConflict, ArbiterError, BugCheckCallbackPayload, BugCheckCallbackReason,
	BugCheckEngine, BugCheckRecord, PnpArbiter, ResourceAllocation, ResourceRange, ResourceType,
	BAD_POOL_CALLER, BAD_POOL_HEADER, CRITICAL_PROCESS_DIED, DRIVER_IRQL_NOT_LESS_OR_EQUAL,
	DRIVER_VERIFIER_DETECTED_VIOLATION, DRIVER_VERIFIER_IOMANAGER_VIOLATION,
	IRQL_NOT_LESS_OR_EQUAL, KERNEL_DATA_INPAGE_ERROR, KMODE_EXCEPTION_NOT_HANDLED,
	MANUALLY_INITIATED_CRASH, MEMORY_MANAGEMENT, PAGE_FAULT_IN_NONPAGED_AREA,
	SYSTEM_SERVICE_EXCEPTION, SYSTEM_THREAD_EXCEPTION_NOT_HANDLED, bugcheck_code_name,
};
pub use kd::{
	DbgPrintBuffer, DbgPrintEntry, KdBreakpoint, KdError, KdPacket, KdPacketHeader, KdStub,
	CONTROL_PACKET_LEADER, DPFLTR_CDAUDIO_ID, DPFLTR_CDROM_ID, DPFLTR_CLASSPNP_ID,
	DPFLTR_CRASHDUMP_ID, DPFLTR_DEFAULT_ID, DPFLTR_DISK_ID, DPFLTR_ERROR_LEVEL, DPFLTR_FSTUB_ID,
	DPFLTR_IHVAUDIO_ID, DPFLTR_IHVDRIVER_ID, DPFLTR_IHVNETWORK_ID, DPFLTR_IHVVIDEO_ID,
	DPFLTR_INFO_LEVEL, DPFLTR_MASK, DPFLTR_NTFS_ID, DPFLTR_NTOS_ID, DPFLTR_SETUP_ID,
	DPFLTR_SMSS_ID, DPFLTR_SYSTEM_ID, DPFLTR_TRACE_LEVEL, DPFLTR_WARNING_LEVEL, INITIAL_PACKET_ID,
	KD_BREAKPOINT_OPCODE, KD_MAX_PAYLOAD_SIZE, KD_PACKET_HEADER_SIZE, PACKET_LEADER,
	PACKET_TRAILING_BYTE, PACKET_TYPE_KD_ACKNOWLEDGE, PACKET_TYPE_KD_DEBUG_IO,
	PACKET_TYPE_KD_RESEND, PACKET_TYPE_KD_RESET, PACKET_TYPE_KD_STATE_CHANGE32,
	PACKET_TYPE_KD_STATE_CHANGE64, PACKET_TYPE_KD_STATE_MANIPULATE, PACKET_TYPE_UNUSED,
	SYNC_PACKET_ID, kd_compute_checksum,
};
pub use verifier::{
	DriverVerifier, IrpTrackState, PoolType, SpecialPoolBlock, TrackedIrp, VfFlags, VfViolation,
	APC_LEVEL, DIRQL_BASE, DISPATCH_LEVEL, HIGH_LEVEL, PASSIVE_LEVEL, VF_ALLOC_FILL,
	VF_DEFAULT_GUARD_BYTES, VF_FREE_POISON, VF_GUARD_PATTERN,
};

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn end_to_end_pnp_kd_verifier_and_bugcheck_integration() {
		// 1. PnP Arbiter assigns I/O port, IRQ, and MMIO resources to a driver.
		let mut arbiter = PnpArbiter::new();
		arbiter
			.allocate_range(
				"vibe_nic.sys",
				ResourceRange::new(ResourceType::IoPort, 0xC000, 0x100),
				false,
			)
			.unwrap();
		arbiter
			.allocate_range(
				"vibe_nic.sys",
				ResourceRange::new(ResourceType::Irq, 10, 1),
				true,
			)
			.unwrap();
		arbiter
			.allocate_range(
				"vibe_nic.sys",
				ResourceRange::new(ResourceType::MemoryMmio, 0xFEBC_0000, 0x20000),
				false,
			)
			.unwrap();
		assert_eq!(arbiter.owner_allocations("vibe_nic.sys").len(), 3);

		// 2. DbgPrintEx logs driver startup and KdStub frames a DEBUG_IO packet.
		let mut dbg_buf = DbgPrintBuffer::new(16);
		dbg_buf.kd_set_component_filter(
			DPFLTR_IHVDRIVER_ID,
			(1 << DPFLTR_ERROR_LEVEL) | (1 << DPFLTR_INFO_LEVEL),
		);
		assert!(dbg_buf.dbg_print_ex(
			DPFLTR_IHVDRIVER_ID,
			DPFLTR_INFO_LEVEL,
			"vibe_nic.sys: started on IO 0xC000 IRQ 10"
		));

		let mut kd = KdStub::new();
		let bp_handle = kd.kd_add_breakpoint(0xFFFF_F801_2000_0400, 0x48).unwrap();
		let hit = kd.kd_hit_breakpoint(0xFFFF_F801_2000_0400).unwrap();
		assert_eq!(hit.handle, bp_handle);
		let dbg_pkt = kd
			.kd_send_debug_io(
				0x0000_3230,
				dbg_buf.entries().back().unwrap().message.as_bytes(),
			)
			.unwrap();
		assert_eq!(
			KdPacket::decode(&dbg_pkt.encode()).unwrap().header.packet_type,
			PACKET_TYPE_KD_DEBUG_IO
		);

		// 3. Driver Verifier catches a special-pool buffer overrun and escalates to KeBugCheckEx.
		let mut vf = DriverVerifier::new();
		vf.enable_driver("vibe_nic.sys", VfFlags::ALL);
		let alloc_id = vf
			.vf_alloc_special_pool(
				"vibe_nic.sys",
				32,
				*b"VNIC",
				PoolType::NonPagedPoolNx,
				DISPATCH_LEVEL,
			)
			.unwrap();
		{
			let blk = vf.vf_get_special_pool_mut(alloc_id).unwrap();
			let overrun_idx = blk.guard_size + blk.requested_size + 1;
			blk.raw_storage_mut()[overrun_idx] = 0x77;
		}
		let violation = vf.vf_free_special_pool(alloc_id, DISPATCH_LEVEL).unwrap_err();
		assert!(matches!(
			violation,
			VfViolation::BufferOverrun { alloc_id: id, offset: 1, .. } if id == alloc_id
		));

		let mut bugcheck = BugCheckEngine::new();
		bugcheck.ke_register_bugcheck_callback("kd_vf", |code, params| {
			let mut payload = code.to_le_bytes().to_vec();
			payload.extend_from_slice(&params[0].to_le_bytes());
			payload
		});
		bugcheck.ke_register_bugcheck_reason_callback(
			"vibe_nic.sys",
			BugCheckCallbackReason::KbCallbackTriageDumpData,
			|_reason, _code, _params| vec![0x56, 0x4E, 0x49, 0x43],
		);

		let record = bugcheck.ke_bug_check_ex(
			DRIVER_VERIFIER_DETECTED_VIOLATION,
			0x0000_00C4,
			alloc_id,
			1,
			0,
		);
		assert!(bugcheck.is_halted());
		assert_eq!(record.code_name, "DRIVER_VERIFIER_DETECTED_VIOLATION");
		assert_eq!(record.callback_payloads.len(), 1);
		assert_eq!(record.reason_payloads.len(), 1);
		assert_eq!(record.reason_payloads[0].data, b"VNIC");
	}

	#[test]
	fn rebalance_rollback_preserves_existing_allocations() {
		let mut arbiter = PnpArbiter::new();
		let r1 = ResourceRange::new(ResourceType::IoPort, 0x3F8, 8);
		let r2 = ResourceRange::new(ResourceType::IoPort, 0x2F8, 8);
		arbiter.allocate_range("serial0", r1, false).unwrap();
		arbiter.allocate_range("serial1", r2, false).unwrap();

		// Attempting to rebalance serial0 onto serial1's port must fail atomically.
		let res = arbiter.rebalance_owner(
			"serial0",
			&[
				(ResourceRange::new(ResourceType::IoPort, 0x3E8, 8), false),
				(r2, false),
			],
		);
		assert!(matches!(res, Err(ArbiterError::Conflict(_))));
		// serial0 still owns 0x3F8 exclusively.
		let owned = arbiter.owner_allocations("serial0");
		assert_eq!(owned.len(), 1);
		assert_eq!(owned[0].range, r1);
	}
}
