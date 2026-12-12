//! NT System Service Dispatch Table (`KiSystemService` / `SSDT` and Win32k Shadow `SSDT`).
//!
//! 100% `#![no_std]` + `alloc` implementation of multi-era Windows NT syscall
//! number tables (Windows 2000 SP4 through Windows 11 22H2) and the system
//! service dispatcher with user-mode pointer probing, latency histograms, and
//! bounded call auditing.

#[cfg(test)]
extern crate alloc;

pub mod dispatch;
pub mod numbers;

// NTSTATUS codes used by KiSystemService and user-mode pointer probes.
pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_DATATYPE_MISALIGNMENT: u32 = 0x8000_0002;
pub const STATUS_NOT_IMPLEMENTED: u32 = 0xC000_0002;
pub const STATUS_ACCESS_VIOLATION: u32 = 0xC000_0005;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_INVALID_SYSTEM_SERVICE: u32 = 0xC000_001C;

pub use dispatch::{
	DEFAULT_AUDIT_CAPACITY, LATENCY_BUCKET_BOUNDS_NS, LATENCY_BUCKET_COUNT, LatencyHistogram,
	MAX_SYSCALL_ARGS, PreviousMode, SsdtTable, SyscallAuditEntry, SyscallFrame, SyscallResult,
	SyscallStats, probe_for_read, probe_for_read_mode, probe_for_write, probe_for_write_checked,
	probe_for_write_mode,
};
pub use numbers::{
	NtOsBuild, NtSyscall, SHADOW_SSDT_BASE, SSDT_INDEX_MASK, SSDT_TABLE_MASK, SSDT_TABLE_SHIFT,
	USER_MODE_LIMIT_X64, USER_MODE_LIMIT_X86, is_shadow_service, number_for_syscall,
	service_table_index, syscall_from_number,
};

#[cfg(test)]
mod tests {
	use alloc::collections::BTreeSet;

	use super::*;

	#[test]
	fn syscall_enum_has_at_least_52_entries_with_valid_metadata() {
		assert_eq!(NtSyscall::ALL.len(), 52);
		let mut seen_names = BTreeSet::new();
		for &sc in NtSyscall::ALL {
			let name = sc.name();
			assert!(name.starts_with("Nt"), "unexpected syscall name: {}", name);
			assert!(seen_names.insert(name), "duplicate syscall name: {}", name);
			assert!(sc.arg_count() <= 11, "unexpected arg_count for {}", name);
		}
		assert_eq!(NtSyscall::NtYieldExecution.arg_count(), 0);
		assert_eq!(NtSyscall::NtClose.arg_count(), 1);
		assert_eq!(NtSyscall::NtReadFile.arg_count(), 9);
		assert_eq!(NtSyscall::NtCreateFile.arg_count(), 11);
		assert_eq!(NtSyscall::NtCreateThreadEx.arg_count(), 11);
		assert_eq!(NtSyscall::NtAlpcConnectPort.arg_count(), 11);
	}

	#[test]
	fn bidirectional_lookup_is_bijective_across_all_builds() {
		for &build in NtOsBuild::ALL {
			let mut seen_numbers = BTreeSet::new();
			let mut mapped_count = 0usize;

			for &sc in NtSyscall::ALL {
				if let Some(num) = number_for_syscall(build, sc) {
					assert!(
						num < SHADOW_SSDT_BASE,
						"primary syscall {:?} on {:?} has shadow-range number {:#x}",
						sc,
						build,
						num
					);
					assert!(
						seen_numbers.insert(num),
						"duplicate syscall number {:#x} on {:?}",
						num,
						build
					);
					assert_eq!(
						syscall_from_number(build, num),
						Some(sc),
						"reverse lookup mismatch for {:?} ({:#x}) on {:?}",
						sc,
						num,
						build
					);
					mapped_count += 1;
				}
			}

			// Verify reverse lookup never returns a syscall that does not round-trip.
			for num in 0..0x0300u32 {
				if let Some(sc) = syscall_from_number(build, num) {
					assert_eq!(number_for_syscall(build, sc), Some(num));
				}
			}

			match build {
				NtOsBuild::Win2kSp4 => assert_eq!(mapped_count, 44),
				NtOsBuild::WinXpSp3 => assert_eq!(mapped_count, 45),
				NtOsBuild::Win7Sp1X86
				| NtOsBuild::Win7Sp1X64
				| NtOsBuild::Win10_22H2X64
				| NtOsBuild::Win11_22H2X64 => assert_eq!(mapped_count, 52),
			}
		}
	}

	#[test]
	fn era_specific_syscalls_and_known_numbers() {
		// NtCreateProcessEx was introduced in Windows XP.
		assert_eq!(number_for_syscall(NtOsBuild::Win2kSp4, NtSyscall::NtCreateProcessEx), None);
		assert_eq!(number_for_syscall(NtOsBuild::WinXpSp3, NtSyscall::NtCreateProcessEx), Some(0x0030));

		// ALPC, KTM transactions, and NtCreateThreadEx were introduced in Vista (present in Win7+).
		for &sc in &[
			NtSyscall::NtCreateThreadEx,
			NtSyscall::NtAlpcCreatePort,
			NtSyscall::NtAlpcConnectPort,
			NtSyscall::NtAlpcSendWaitReceivePort,
			NtSyscall::NtCreateTransaction,
			NtSyscall::NtCommitTransaction,
			NtSyscall::NtRollbackTransaction,
		] {
			assert_eq!(number_for_syscall(NtOsBuild::Win2kSp4, sc), None);
			assert_eq!(number_for_syscall(NtOsBuild::WinXpSp3, sc), None);
			assert!(number_for_syscall(NtOsBuild::Win7Sp1X86, sc).is_some());
			assert!(number_for_syscall(NtOsBuild::Win7Sp1X64, sc).is_some());
			assert!(number_for_syscall(NtOsBuild::Win10_22H2X64, sc).is_some());
			assert!(number_for_syscall(NtOsBuild::Win11_22H2X64, sc).is_some());
		}

		// Spot-check well-known NtClose numbers across all 6 builds.
		assert_eq!(number_for_syscall(NtOsBuild::Win2kSp4, NtSyscall::NtClose), Some(0x0018));
		assert_eq!(number_for_syscall(NtOsBuild::WinXpSp3, NtSyscall::NtClose), Some(0x0019));
		assert_eq!(number_for_syscall(NtOsBuild::Win7Sp1X86, NtSyscall::NtClose), Some(0x0032));
		assert_eq!(number_for_syscall(NtOsBuild::Win7Sp1X64, NtSyscall::NtClose), Some(0x000C));
		assert_eq!(number_for_syscall(NtOsBuild::Win10_22H2X64, NtSyscall::NtClose), Some(0x000F));
		assert_eq!(number_for_syscall(NtOsBuild::Win11_22H2X64, NtSyscall::NtClose), Some(0x000F));

		// Shadow-range numbers never resolve in the primary syscall table.
		assert_eq!(syscall_from_number(NtOsBuild::Win10_22H2X64, 0x1000), None);
		assert_eq!(syscall_from_number(NtOsBuild::Win11_22H2X64, 0x100F), None);
	}

	#[test]
	fn build_architecture_and_shadow_helpers() {
		assert!(!NtOsBuild::Win2kSp4.is_64bit());
		assert!(!NtOsBuild::WinXpSp3.is_64bit());
		assert!(!NtOsBuild::Win7Sp1X86.is_64bit());
		assert!(NtOsBuild::Win7Sp1X64.is_64bit());
		assert!(NtOsBuild::Win10_22H2X64.is_64bit());
		assert!(NtOsBuild::Win11_22H2X64.is_64bit());

		assert_eq!(NtOsBuild::WinXpSp3.user_mode_limit(), USER_MODE_LIMIT_X86);
		assert_eq!(NtOsBuild::Win10_22H2X64.user_mode_limit(), USER_MODE_LIMIT_X64);
		assert_eq!(NtOsBuild::Win11_22H2X64.name(), "Windows 11 22H2 (x64)");

		assert!(!is_shadow_service(0x000F));
		assert!(is_shadow_service(0x1000));
		assert!(is_shadow_service(0x1FFF));
		assert!(!is_shadow_service(0x2000));
		assert!(!is_shadow_service(0x5000));
		assert_eq!(service_table_index(0x1234), 0x0234);
	}

	#[test]
	fn probe_for_read_and_write_enforce_alignment_and_user_bounds() {
		let x86 = NtOsBuild::WinXpSp3;
		let x64 = NtOsBuild::Win10_22H2X64;

		// Valid user-mode buffers succeed.
		assert_eq!(probe_for_read(x86, 0x0010_0000, 4096, 4), Ok(()));
		assert_eq!(probe_for_write(x64, 0x0000_0001_4000_0000, 64, 8), Ok(()));

		// Zero-length probe succeeds even on null or kernel address (matches NT semantics).
		assert_eq!(probe_for_read(x86, 0, 0, 4), Ok(()));
		assert_eq!(probe_for_write(x64, 0xFFFF_F800_0000_0000, 0, 8), Ok(()));

		// Null pointer fails with STATUS_ACCESS_VIOLATION.
		assert_eq!(probe_for_read(x86, 0, 16, 1), Err(STATUS_ACCESS_VIOLATION));
		assert_eq!(probe_for_write(x64, 0, 16, 8), Err(STATUS_ACCESS_VIOLATION));

		// Misaligned pointer fails with STATUS_DATATYPE_MISALIGNMENT.
		assert_eq!(probe_for_read(x86, 0x0010_0002, 8, 4), Err(STATUS_DATATYPE_MISALIGNMENT));
		assert_eq!(probe_for_write(x64, 0x0010_0004, 8, 8), Err(STATUS_DATATYPE_MISALIGNMENT));

		// Kernel-space pointers and boundary-straddling buffers fail with STATUS_ACCESS_VIOLATION.
		assert_eq!(probe_for_read(x86, 0x8000_0000, 4, 4), Err(STATUS_ACCESS_VIOLATION));
		assert_eq!(
			probe_for_write(x86, USER_MODE_LIMIT_X86 - 8, 16, 4),
			Err(STATUS_ACCESS_VIOLATION)
		);
		assert_eq!(
			probe_for_read(x64, 0xFFFF_F800_0000_0000, 64, 8),
			Err(STATUS_ACCESS_VIOLATION)
		);
		assert_eq!(
			probe_for_write(x64, u64::MAX - 8, 16, 1),
			Err(STATUS_ACCESS_VIOLATION)
		);

		// Non-power-of-two alignment returns STATUS_INVALID_PARAMETER.
		assert_eq!(probe_for_read(x64, 0x1000, 16, 0), Err(STATUS_INVALID_PARAMETER));
		assert_eq!(probe_for_write(x64, 0x1000, 16, 3), Err(STATUS_INVALID_PARAMETER));

		// KernelMode callers bypass user-range probing.
		assert_eq!(
			probe_for_read_mode(x64, PreviousMode::KernelMode, 0xFFFF_F800_0000_0000, 64, 8),
			Ok(())
		);
		assert_eq!(
			probe_for_write_mode(x86, PreviousMode::KernelMode, 0x8040_0000, 32, 4),
			Ok(())
		);

		// Page-permission checked write probe rejects read-only ranges.
		assert_eq!(
			probe_for_write_checked(x64, 0x0010_0000, 64, 8, |_, _| false),
			Err(STATUS_ACCESS_VIOLATION)
		);
		assert_eq!(
			probe_for_write_checked(x64, 0x0010_0000, 64, 8, |_, _| true),
			Ok(())
		);
	}

	#[test]
	fn dispatch_routes_same_syscall_across_different_os_builds() {
		let mut ssdt = SsdtTable::new();
		ssdt.register_handler(NtSyscall::NtClose, |frame| {
			let handle = frame.arg(0).unwrap_or(0);
			if handle == 0 {
				SyscallResult::status(STATUS_INVALID_PARAMETER)
			} else {
				SyscallResult::ok(handle)
			}
		});
		assert_eq!(ssdt.registered_nt_count(), 1);

		// Dispatch NtClose using each build's distinct syscall number.
		for &build in NtOsBuild::ALL {
			let num = number_for_syscall(build, NtSyscall::NtClose).unwrap();
			let res = ssdt.dispatch(build, num, &[0x40]);
			assert!(res.is_success());
			assert_eq!(res.status, STATUS_SUCCESS);
			assert_eq!(res.return_value, 0x40);
		}

		// Trigger one error call to verify error counter.
		let err = ssdt.dispatch(NtOsBuild::Win10_22H2X64, 0x000F, &[0]);
		assert!(!err.is_success());
		assert_eq!(err.status, STATUS_INVALID_PARAMETER);

		let stats = ssdt.nt_stats(NtSyscall::NtClose).unwrap();
		assert_eq!(stats.call_count, 7);
		assert_eq!(stats.error_count, 1);

		assert!(ssdt.unregister_handler(NtSyscall::NtClose));
		assert_eq!(ssdt.registered_nt_count(), 0);
	}

	#[test]
	fn unknown_indices_return_status_invalid_system_service() {
		let mut ssdt = SsdtTable::new();

		// Unmapped primary SSDT index.
		let r1 = ssdt.dispatch(NtOsBuild::Win10_22H2X64, 0x0FFF, &[]);
		assert_eq!(r1.status, STATUS_INVALID_SYSTEM_SERVICE);
		assert_eq!(r1.status, 0xC000_001C);

		// Syscall that did not exist on Win2k SP4 (NtCreateThreadEx number from Win7 x86).
		let r2 = ssdt.dispatch(NtOsBuild::Win2kSp4, 0x0058, &[]);
		assert_eq!(r2.status, STATUS_INVALID_SYSTEM_SERVICE);

		// Unregistered Shadow SSDT index.
		let r3 = ssdt.dispatch(NtOsBuild::Win11_22H2X64, 0x1042, &[]);
		assert_eq!(r3.status, STATUS_INVALID_SYSTEM_SERVICE);

		// Invalid service table selector (table 2 = 0x2000).
		let r4 = ssdt.dispatch(NtOsBuild::Win11_22H2X64, 0x2001, &[]);
		assert_eq!(r4.status, STATUS_INVALID_SYSTEM_SERVICE);

		assert_eq!(ssdt.invalid_service_count(), 4);

		// Known syscall without a registered handler returns STATUS_NOT_IMPLEMENTED.
		let r5 = ssdt.dispatch(NtOsBuild::Win10_22H2X64, 0x000F, &[0x10]);
		assert_eq!(r5.status, STATUS_NOT_IMPLEMENTED);
		assert_eq!(ssdt.invalid_service_count(), 4);
	}

	#[test]
	fn shadow_ssdt_registration_and_dispatch() {
		let mut ssdt = SsdtTable::new();

		// Register by full 0x1000-based number and by local offset.
		let n1 = ssdt
			.register_shadow_handler(0x1001, "NtUserGetDC", 1, |frame| {
				SyscallResult::ok(frame.arg(0).unwrap_or(0) + 0x100)
			})
			.unwrap();
		assert_eq!(n1, 0x1001);

		let n2 = ssdt
			.register_shadow_handler(0x0005, "NtGdiBitBlt", 11, |_frame| {
				SyscallResult::ok(1).with_elapsed(2_500)
			})
			.unwrap();
		assert_eq!(n2, 0x1005);

		// Invalid table selector is rejected.
		assert_eq!(
			ssdt.register_shadow_handler(0x2000, "BadService", 0, |_| SyscallResult::ok(0)),
			Err(STATUS_INVALID_PARAMETER)
		);

		assert_eq!(ssdt.registered_shadow_count(), 2);
		assert_eq!(ssdt.shadow_info(0x1001), Some(("NtUserGetDC", 1)));
		assert_eq!(ssdt.shadow_info(0x1005), Some(("NtGdiBitBlt", 11)));

		let r1 = ssdt.dispatch(NtOsBuild::Win10_22H2X64, 0x1001, &[0x20]);
		assert_eq!(r1.status, STATUS_SUCCESS);
		assert_eq!(r1.return_value, 0x120);

		let r2 = ssdt.dispatch(NtOsBuild::Win10_22H2X64, 0x1005, &[]);
		assert_eq!(r2.status, STATUS_SUCCESS);
		assert_eq!(r2.elapsed_ns, 2_500);

		let shadow_stats = ssdt.shadow_stats(0x1005).unwrap();
		assert_eq!(shadow_stats.call_count, 1);
		assert_eq!(shadow_stats.latency.buckets[2], 1); // 1_000..10_000 ns bucket

		assert!(ssdt.unregister_shadow_handler(0x1001));
		assert_eq!(ssdt.registered_shadow_count(), 1);
		let r3 = ssdt.dispatch(NtOsBuild::Win10_22H2X64, 0x1001, &[0x20]);
		assert_eq!(r3.status, STATUS_INVALID_SYSTEM_SERVICE);
	}

	#[test]
	fn latency_histogram_and_audit_ring_buffer() {
		let mut ssdt = SsdtTable::new();
		ssdt.set_audit_capacity(3);
		ssdt.register_handler(NtSyscall::NtQueryPerformanceCounter, |_frame| {
			SyscallResult::ok(1)
		});

		let samples = [50u64, 500, 5_000, 50_000, 500_000, 5_000_000, 50_000_000, 250_000_000];
		for (i, &lat) in samples.iter().enumerate() {
			let frame = SyscallFrame::new(NtOsBuild::Win11_22H2X64, 0x0031, &[0x1000, 0x2000])
				.with_caller(400, 404 + i as u32)
				.with_timestamp(10_000 + i as u64);
			let res = ssdt.dispatch_frame_timed(&frame, lat);
			assert_eq!(res.status, STATUS_SUCCESS);
			assert_eq!(res.elapsed_ns, lat);
		}

		let stats = ssdt.nt_stats(NtSyscall::NtQueryPerformanceCounter).unwrap();
		assert_eq!(stats.call_count, 8);
		assert_eq!(stats.error_count, 0);
		assert_eq!(stats.latency.buckets, [1, 1, 1, 1, 1, 1, 1, 1]);
		assert_eq!(stats.latency.min_ns, 50);
		assert_eq!(stats.latency.max_ns, 250_000_000);
		assert_eq!(stats.latency.mean_ns(), samples.iter().sum::<u64>() / 8);

		// Audit ring buffer kept only the newest 3 entries.
		assert_eq!(ssdt.audit_log().len(), 3);
		assert_eq!(ssdt.audit_log()[0].thread_id, 404 + 5);
		assert_eq!(ssdt.audit_log()[2].thread_id, 404 + 7);
		assert_eq!(ssdt.audit_log()[2].name, "NtQueryPerformanceCounter");
		assert_eq!(ssdt.audit_log()[2].syscall, Some(NtSyscall::NtQueryPerformanceCounter));

		ssdt.clear_audit_log();
		assert!(ssdt.audit_log().is_empty());

		// Setting capacity to 0 disables audit recording.
		ssdt.set_audit_capacity(0);
		let _ = ssdt.dispatch(NtOsBuild::Win11_22H2X64, 0x0031, &[]);
		assert!(ssdt.audit_log().is_empty());
	}

	#[test]
	fn handler_integration_with_frame_pointer_probing() {
		let mut ssdt = SsdtTable::new();
		ssdt.register_handler(NtSyscall::NtReadFile, |frame| {
			let buf_ptr = frame.arg(5).unwrap_or(0);
			let buf_len = frame.arg(6).unwrap_or(0) as usize;
			if let Err(status) = frame.probe_write(buf_ptr, buf_len, 1) {
				return SyscallResult::status(status);
			}
			SyscallResult::ok(buf_len as u64)
		});

		let read_num = number_for_syscall(NtOsBuild::Win7Sp1X64, NtSyscall::NtReadFile).unwrap();

		// User-mode call attempting to read into kernel space is rejected.
		let bad_frame = SyscallFrame::new(
			NtOsBuild::Win7Sp1X64,
			read_num,
			&[0x10, 0, 0, 0, 0x2000, 0xFFFF_F800_0000_1000, 512, 0, 0],
		)
		.with_mode(PreviousMode::UserMode);
		let bad_res = ssdt.dispatch_frame(&bad_frame);
		assert_eq!(bad_res.status, STATUS_ACCESS_VIOLATION);

		// Valid user-mode buffer succeeds.
		let good_frame = SyscallFrame::new(
			NtOsBuild::Win7Sp1X64,
			read_num,
			&[0x10, 0, 0, 0, 0x2000, 0x0000_0000_0040_0000, 512, 0, 0],
		)
		.with_mode(PreviousMode::UserMode);
		let good_res = ssdt.dispatch_frame(&good_frame);
		assert_eq!(good_res.status, STATUS_SUCCESS);
		assert_eq!(good_res.return_value, 512);
	}
}
