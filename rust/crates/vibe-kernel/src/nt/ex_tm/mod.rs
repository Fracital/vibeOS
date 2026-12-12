//! NT Executive Core (`Ex*`) and Kernel Transaction Manager (`Tm*` / KTM).
//!
//! All subsystems are `#![no_std]` + `alloc` clean with zero external dependencies.

pub mod ex_sync;
pub mod ktm;

// Self-contained NTSTATUS constants matching Windows `ntstatus.h` and `crate::nt::status`.
pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_UNSUCCESSFUL: u32 = 0xC000_0001;
pub const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_ACCESS_DENIED: u32 = 0xC000_0022;
pub const STATUS_OBJECT_NAME_INVALID: u32 = 0xC000_0033;
pub const STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xC000_0034;
pub const STATUS_INSUFFICIENT_RESOURCES: u32 = 0xC000_009A;
pub const STATUS_CANNOT_DELETE: u32 = 0xC000_0121;

// KTM NTSTATUS constants (FACILITY_TRANSACTION = 0x0019).
pub const STATUS_TRANSACTION_ABORTED: u32 = 0xC019_0001;
pub const STATUS_TRANSACTION_NOT_ACTIVE: u32 = 0xC019_0003;
pub const STATUS_TRANSACTION_ALREADY_COMMITTED: u32 = 0xC019_0005;
pub const STATUS_TRANSACTION_ALREADY_ABORTED: u32 = 0xC019_0006;
pub const STATUS_TRANSACTION_REQUEST_NOT_VALID: u32 = 0xC019_0007;

pub use ex_sync::{
	ex_acquire_rundown_protection, ex_acquire_rundown_protection_ex, ex_initialize_push_lock,
	ex_initialize_rundown_protection, ex_reinitialize_rundown_protection,
	ex_release_rundown_protection, ex_release_rundown_protection_ex,
	ex_wait_for_rundown_protection_release, rtl_create_atom_table, AtomInfo, AtomTable,
	CallbackObjectHandle, CallbackRegistrationHandle, ExCallback, ExCallbackFn, ExPushLock,
	ExRundownRef, Luid, LuidAllocator, PushLockReleaseAction, RtlAtom, RundownWaitStatus, Uuid,
	UuidGenerator, CALLBACK_POWER_STATE, CALLBACK_PROCESSOR_ADD, CALLBACK_SET_SYSTEM_TIME,
	EX_PUSH_LOCK_LOCK, EX_PUSH_LOCK_MULTIPLE_SHARED, EX_PUSH_LOCK_SHARE_INC,
	EX_PUSH_LOCK_SHARE_SHIFT, EX_PUSH_LOCK_WAITING, EX_PUSH_LOCK_WAKING, EX_RUNDOWN_ACTIVE,
	EX_RUNDOWN_COUNT_INC, EX_RUNDOWN_COUNT_SHIFT, NT_DYNAMIC_LUID_START, RTL_ATOM_MAX_INTEGER,
	RTL_ATOM_MAX_NAME_LEN, RTL_ATOM_MAX_STRING, RTL_ATOM_MAX_STRING_COUNT, RTL_ATOM_MIN_INTEGER,
	RTL_ATOM_MIN_STRING,
};
pub use ktm::{
	Enlistment, EnlistmentHandle, EnlistmentState, KtmManager, ResourceManager, RmHandle,
	RmNotification, TmHandle, Transaction, TransactionManager, TxHandle, TxState,
	TRANSACTION_MANAGER_VOLATILE, TRANSACTION_NOTIFY_COMMIT, TRANSACTION_NOTIFY_COMMIT_COMPLETE,
	TRANSACTION_NOTIFY_INDOUBT, TRANSACTION_NOTIFY_MASK_2PC, TRANSACTION_NOTIFY_PREPARE,
	TRANSACTION_NOTIFY_PREPARE_COMPLETE, TRANSACTION_NOTIFY_PREPREPARE,
	TRANSACTION_NOTIFY_PREPREPARE_COMPLETE, TRANSACTION_NOTIFY_RECOVER,
	TRANSACTION_NOTIFY_ROLLBACK, TRANSACTION_NOTIFY_ROLLBACK_COMPLETE,
	TRANSACTION_NOTIFY_SINGLE_PHASE_COMMIT,
};

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::boxed::Box;
	use alloc::rc::Rc;
	use alloc::vec;
	use alloc::vec::Vec;
	use core::cell::RefCell;

	/// End-to-end integration test combining all Wave 24 primitives:
	/// - `ExPushLock` protecting shared atom table metadata with upgrade to exclusive write
	/// - `ExRundownRef` guarding an active KTM Resource Manager against premature teardown
	/// - `ExCallback` dispatching `\Callback\SetSystemTime` and `\Callback\PowerState`
	/// - `AtomTable` interning transaction tags alongside integer atoms
	/// - `LuidAllocator` and `UuidGenerator` issuing unique audit LUIDs and RM GUIDs
	/// - `KtmManager` coordinating TxF + TxR 2-Phase Commit and veto rollback
	#[test]
	fn end_to_end_ex_sync_and_ktm_integration() {
		let lock = ExPushLock::new();
		let mut rm_rundown = ExRundownRef::new();
		ex_initialize_rundown_protection(&mut rm_rundown);

		let mut callbacks = ExCallback::new();
		let luids = LuidAllocator::new();
		let uuids = UuidGenerator::with_seed(0xCAFE_BABE_1234_5678);
		let mut atoms = rtl_create_atom_table(37);
		let mut ktm = KtmManager::new();

		// Subscribe to \Callback\SetSystemTime to record virtual clock sync events.
		let time_events: Rc<RefCell<Vec<(usize, usize)>>> = Rc::new(RefCell::new(Vec::new()));
		let time_events_cb = time_events.clone();
		let time_cb_obj = callbacks
			.ex_create_callback(CALLBACK_SET_SYSTEM_TIME, false, true)
			.unwrap();
		let time_reg = callbacks
			.ex_register_callback(
				time_cb_obj,
				Box::new(move |_ctx, a1, a2| time_events_cb.borrow_mut().push((a1, a2))),
				0,
			)
			.unwrap();

		// Acquire shared push lock to check atom table, then upgrade to exclusive to intern a tag.
		assert!(lock.try_acquire_shared());
		assert_eq!(
			atoms.rtl_lookup_atom_in_atom_table("TxF.PackageInstall"),
			Err(STATUS_OBJECT_NAME_NOT_FOUND)
		);
		assert!(lock.try_upgrade_shared_to_exclusive());
		let tag_atom = atoms
			.rtl_add_atom_to_atom_table("TxF.PackageInstall")
			.unwrap();
		let int_atom = atoms.rtl_add_atom_to_atom_table("#1024").unwrap();
		assert_eq!(int_atom, 1024);
		assert_eq!(lock.release_exclusive(), Ok(PushLockReleaseAction::None));

		// Create KTM Transaction Manager and two RMs (TxF + TxR) with generated UUIDs.
		let tm = ktm
			.nt_create_transaction_manager(Some("\\??\\C:\\SystemVolumeInfo\\ktm.log"), 0)
			.unwrap();
		let txf_guid = uuids.ex_uuid_create();
		let txr_guid = uuids.ex_uuid_create();
		assert_ne!(txf_guid, txr_guid);

		let rm_txf = ktm
			.nt_create_resource_manager(tm, Some(txf_guid), "TxF", false)
			.unwrap();
		let rm_txr = ktm
			.nt_create_resource_manager(tm, Some(txr_guid), "TxR", false)
			.unwrap();

		// Acquire rundown protection while TxF RM is actively processing a transaction.
		assert!(ex_acquire_rundown_protection(&rm_rundown));
		let audit_luid = luids.ex_allocate_locally_unique_id();
		let tx = ktm
			.nt_create_transaction(tm, "Wave24AtomicUpdate", Some(10_000), 0)
			.unwrap();
		let en_txf = ktm
			.nt_create_enlistment(rm_txf, tx, TRANSACTION_NOTIFY_MASK_2PC, tag_atom as usize)
			.unwrap();
		let en_txr = ktm
			.nt_create_enlistment(rm_txr, tx, TRANSACTION_NOTIFY_MASK_2PC, audit_luid.low_part as usize)
			.unwrap();

		// Run full 2PC commit.
		assert_eq!(ktm.nt_commit_transaction(tx), Ok(TxState::Preparing));
		let p_txf = ktm.nt_get_notification_resource_manager(rm_txf).unwrap().unwrap();
		let p_txr = ktm.nt_get_notification_resource_manager(rm_txr).unwrap().unwrap();
		assert_eq!(p_txf.notification, TRANSACTION_NOTIFY_PREPARE);
		assert_eq!(p_txr.notification, TRANSACTION_NOTIFY_PREPARE);

		assert_eq!(ktm.tm_prepare_complete(en_txf, 100), Ok(TxState::Preparing));
		assert_eq!(ktm.tm_prepare_complete(en_txr, 101), Ok(TxState::Prepared));

		let c_txf = ktm.nt_get_notification_resource_manager(rm_txf).unwrap().unwrap();
		let c_txr = ktm.nt_get_notification_resource_manager(rm_txr).unwrap().unwrap();
		assert_eq!(c_txf.notification, TRANSACTION_NOTIFY_COMMIT);
		assert_eq!(c_txr.notification, TRANSACTION_NOTIFY_COMMIT);

		assert_eq!(ktm.tm_commit_complete(en_txf, 102), Ok(TxState::Prepared));
		assert_eq!(ktm.tm_commit_complete(en_txr, 103), Ok(TxState::Committed));
		assert!(ktm.all_enlistments_settled(tx));

		// Notify \Callback\SetSystemTime with the committed virtual clock.
		let final_clock = ktm.transaction_manager(tm).unwrap().virtual_clock as usize;
		assert_eq!(
			callbacks.ex_notify_callback(time_cb_obj, final_clock, audit_luid.as_u64() as usize),
			Ok(1)
		);
		assert_eq!(
			*time_events.borrow(),
			vec![(final_clock, audit_luid.as_u64() as usize)]
		);

		// Initiate RM teardown via rundown protection: pending until TxF releases its ref.
		assert_eq!(
			ex_wait_for_rundown_protection_release(&rm_rundown),
			RundownWaitStatus::Pending { remaining: 1 }
		);
		assert!(!ex_acquire_rundown_protection(&rm_rundown));
		assert!(ex_release_rundown_protection(&rm_rundown));
		assert!(rm_rundown.is_completed());

		callbacks.ex_unregister_callback(time_reg).unwrap();
		atoms.rtl_delete_atom_from_atom_table(tag_atom).unwrap();
		assert_eq!(atoms.string_atom_count(), 0);
	}

	#[test]
	fn end_to_end_power_callback_triggers_transaction_veto_rollback() {
		let mut callbacks = ExCallback::new();
		let mut ktm = KtmManager::new();

		let tm = ktm
			.nt_create_transaction_manager(None, TRANSACTION_MANAGER_VOLATILE)
			.unwrap();
		let rm_txf = ktm.nt_create_resource_manager(tm, None, "TxF", true).unwrap();
		let rm_txr = ktm.nt_create_resource_manager(tm, None, "TxR", true).unwrap();
		let tx = ktm
			.nt_create_transaction(tm, "SuspendSensitiveWrite", None, 0)
			.unwrap();
		let en_txf = ktm
			.nt_create_enlistment(rm_txf, tx, TRANSACTION_NOTIFY_MASK_2PC, 1)
			.unwrap();
		let en_txr = ktm
			.nt_create_enlistment(rm_txr, tx, TRANSACTION_NOTIFY_MASK_2PC, 2)
			.unwrap();

		// \Callback\PowerState sets a flag when system enters S3 sleep.
		let suspending = Rc::new(RefCell::new(false));
		let suspending_cb = suspending.clone();
		let power_obj = callbacks
			.ex_create_callback(CALLBACK_POWER_STATE, false, true)
			.unwrap();
		let power_reg = callbacks
			.ex_register_callback(
				power_obj,
				Box::new(move |_ctx, state, _entering| {
					if state == 3 {
						*suspending_cb.borrow_mut() = true;
					}
				}),
				0,
			)
			.unwrap();

		assert_eq!(ktm.nt_commit_transaction(tx), Ok(TxState::Preparing));
		let _ = ktm.nt_get_notification_resource_manager(rm_txf).unwrap();
		let _ = ktm.nt_get_notification_resource_manager(rm_txr).unwrap();

		// TxF prepares, then power transition fires before TxR can prepare.
		assert_eq!(ktm.tm_prepare_complete(en_txf, 50), Ok(TxState::Preparing));
		assert_eq!(callbacks.ex_notify_callback(power_obj, 3, 1), Ok(1));
		assert!(*suspending.borrow());

		// TxR vetoes prepare because the system is suspending.
		assert_eq!(
			ktm.tm_prepare_veto(en_txr, STATUS_TRANSACTION_ABORTED),
			Ok(TxState::RolledBack)
		);
		let rb = ktm
			.nt_get_notification_resource_manager(rm_txf)
			.unwrap()
			.unwrap();
		assert_eq!(rb.notification, TRANSACTION_NOTIFY_ROLLBACK);
		assert_eq!(ktm.tm_rollback_complete(en_txf, 51), Ok(TxState::RolledBack));
		assert!(ktm.all_enlistments_settled(tx));

		callbacks.ex_unregister_callback(power_reg).unwrap();
	}
}
