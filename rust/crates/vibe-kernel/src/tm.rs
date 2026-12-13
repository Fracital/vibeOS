//! Kernel Transaction Manager (LiberNT `ntos/tm`).
//!
//! Implements KTM objects (`TransactionManager`, `ResourceManager`,
//! `Transaction`, `Enlistment`) and two-phase commit (`Prepare` -> `Commit`
//! or `Rollback`) notification delivery.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_UNSUCCESSFUL,
};

/// KTM-specific NTSTATUS codes.
pub const STATUS_TRANSACTION_ALREADY_COMMITTED: u32 = 0xC019_0002;
pub const STATUS_TRANSACTION_ALREADY_ABORTED: u32 = 0xC019_0003;
pub const STATUS_TRANSACTION_INVALID_STATUS: u32 = 0xC019_0005;
pub const STATUS_TRANSACTION_NOT_ACTIVE: u32 = 0xC019_0004;

/// Notification mask bits for `nt_create_enlistment`.
pub const TRANSACTION_NOTIFY_PREPREPARE: u32 = 0x0000_0001;
pub const TRANSACTION_NOTIFY_PREPARE: u32 = 0x0000_0002;
pub const TRANSACTION_NOTIFY_COMMIT: u32 = 0x0000_0004;
pub const TRANSACTION_NOTIFY_ROLLBACK: u32 = 0x0000_0008;
pub const TRANSACTION_NOTIFY_MASK_ALL: u32 = TRANSACTION_NOTIFY_PREPREPARE
	| TRANSACTION_NOTIFY_PREPARE
	| TRANSACTION_NOTIFY_COMMIT
	| TRANSACTION_NOTIFY_ROLLBACK;

/// Lifecycle state of a KTM transaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransactionState {
	Active,
	Prepared,
	Committed,
	RolledBack,
}

/// Lifecycle state of a resource manager enlistment in a transaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnlistmentState {
	Active,
	PrepareRequested,
	Prepared,
	Committed,
	RolledBack,
	ReadOnly,
}

/// Two-phase commit notification types delivered to resource managers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmNotificationKind {
	PrePrepare,
	Prepare,
	Commit,
	Rollback,
}

/// Notification queued on a resource manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TmNotification {
	pub transaction_handle: u64,
	pub enlistment_handle: u64,
	pub resource_manager_handle: u64,
	pub kind: TmNotificationKind,
	pub enlistment_key: u64,
}

/// Kernel Transaction Manager (`KTM`) object.
#[derive(Debug, Clone)]
pub struct TransactionManagerObject {
	pub handle: u64,
	pub log_file_name: Option<String>,
	pub flags: u32,
	pub resource_managers: Vec<u64>,
	pub transactions: Vec<u64>,
}

/// Kernel Resource Manager (`KRESOURCEMANAGER`) object.
#[derive(Debug, Clone)]
pub struct ResourceManagerObject {
	pub handle: u64,
	pub tm_handle: u64,
	pub rm_guid: [u8; 16],
	pub description: String,
	pub flags: u32,
	pub notifications: VecDeque<TmNotification>,
}

/// Kernel Transaction (`KTRANSACTION`) object.
#[derive(Debug, Clone)]
pub struct TransactionObject {
	pub handle: u64,
	pub tm_handle: u64,
	pub uow_guid: [u8; 16],
	pub timeout_ms: Option<u64>,
	pub description: String,
	pub state: TransactionState,
	pub enlistments: Vec<u64>,
}

/// Kernel Enlistment (`KENLISTMENT`) object binding an RM to a Transaction.
#[derive(Debug, Clone)]
pub struct EnlistmentObject {
	pub handle: u64,
	pub rm_handle: u64,
	pub tx_handle: u64,
	pub notification_mask: u32,
	pub enlistment_key: u64,
	pub state: EnlistmentState,
}

/// Top-level KTM manager owning all transaction managers, resource managers,
/// transactions, and enlistments.
#[derive(Debug, Default)]
pub struct KtmManager {
	next_handle: u64,
	tms: BTreeMap<u64, TransactionManagerObject>,
	rms: BTreeMap<u64, ResourceManagerObject>,
	txs: BTreeMap<u64, TransactionObject>,
	enlistments: BTreeMap<u64, EnlistmentObject>,
}

impl KtmManager {
	pub fn new() -> Self {
		Self {
			next_handle: 0x2000,
			tms: BTreeMap::new(),
			rms: BTreeMap::new(),
			txs: BTreeMap::new(),
			enlistments: BTreeMap::new(),
		}
	}

	fn alloc_handle(&mut self) -> u64 {
		let h = self.next_handle;
		self.next_handle += 4;
		h
	}

	/// `NtCreateTransactionManager`: creates a KTM transaction manager object.
	pub fn nt_create_transaction_manager(
		&mut self,
		log_file_name: Option<&str>,
		flags: u32,
	) -> Result<u64, u32> {
		let handle = self.alloc_handle();
		self.tms.insert(
			handle,
			TransactionManagerObject {
				handle,
				log_file_name: log_file_name.map(String::from),
				flags,
				resource_managers: Vec::new(),
				transactions: Vec::new(),
			},
		);
		Ok(handle)
	}

	/// `NtCreateResourceManager`: registers a resource manager with a transaction manager.
	pub fn nt_create_resource_manager(
		&mut self,
		tm_handle: u64,
		rm_guid: [u8; 16],
		description: &str,
		flags: u32,
	) -> Result<u64, u32> {
		if !self.tms.contains_key(&tm_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let handle = self.alloc_handle();
		self.rms.insert(
			handle,
			ResourceManagerObject {
				handle,
				tm_handle,
				rm_guid,
				description: String::from(description),
				flags,
				notifications: VecDeque::new(),
			},
		);
		if let Some(tm) = self.tms.get_mut(&tm_handle) {
			tm.resource_managers.push(handle);
		}
		Ok(handle)
	}

	/// `NtCreateTransaction`: creates a new `Active` transaction under a transaction manager.
	pub fn nt_create_transaction(
		&mut self,
		tm_handle: u64,
		uow_guid: Option<[u8; 16]>,
		timeout_ms: Option<u64>,
		description: &str,
	) -> Result<u64, u32> {
		if !self.tms.contains_key(&tm_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let handle = self.alloc_handle();
		let guid = uow_guid.unwrap_or_else(|| {
			let mut g = [0u8; 16];
			g[..8].copy_from_slice(&handle.to_le_bytes());
			g[8..].copy_from_slice(&tm_handle.to_le_bytes());
			g
		});
		self.txs.insert(
			handle,
			TransactionObject {
				handle,
				tm_handle,
				uow_guid: guid,
				timeout_ms,
				description: String::from(description),
				state: TransactionState::Active,
				enlistments: Vec::new(),
			},
		);
		if let Some(tm) = self.tms.get_mut(&tm_handle) {
			tm.transactions.push(handle);
		}
		Ok(handle)
	}

	/// `NtCreateEnlistment`: enlists a resource manager in an `Active` transaction.
	pub fn nt_create_enlistment(
		&mut self,
		rm_handle: u64,
		tx_handle: u64,
		notification_mask: u32,
		enlistment_key: u64,
	) -> Result<u64, u32> {
		if notification_mask == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let rm_tm = self
			.rms
			.get(&rm_handle)
			.ok_or(STATUS_INVALID_HANDLE)?
			.tm_handle;
		let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if tx.tm_handle != rm_tm {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if tx.state != TransactionState::Active {
			return Err(STATUS_TRANSACTION_NOT_ACTIVE);
		}

		let handle = self.alloc_handle();
		self.enlistments.insert(
			handle,
			EnlistmentObject {
				handle,
				rm_handle,
				tx_handle,
				notification_mask,
				enlistment_key,
				state: EnlistmentState::Active,
			},
		);
		if let Some(tx_mut) = self.txs.get_mut(&tx_handle) {
			tx_mut.enlistments.push(handle);
		}
		Ok(handle)
	}

	/// `NtPrepareEnlistment`: drives Phase 1 prepare on an enlistment, delivering
	/// `Prepare` (and `PrePrepare` if subscribed) and transitioning it to `Prepared`.
	/// When all enlistments on the transaction are prepared (or read-only), the
	/// transaction advances to `TransactionState::Prepared`.
	pub fn nt_prepare_enlistment(&mut self, enlistment_handle: u64) -> Result<(), u32> {
		let (rm_handle, tx_handle, mask, key, state) = {
			let en = self
				.enlistments
				.get(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			(
				en.rm_handle,
				en.tx_handle,
				en.notification_mask,
				en.enlistment_key,
				en.state,
			)
		};

		let tx_state = self
			.txs
			.get(&tx_handle)
			.ok_or(STATUS_INVALID_HANDLE)?
			.state;
		match tx_state {
			TransactionState::Committed => return Err(STATUS_TRANSACTION_ALREADY_COMMITTED),
			TransactionState::RolledBack => return Err(STATUS_TRANSACTION_ALREADY_ABORTED),
			TransactionState::Active | TransactionState::Prepared => {}
		}

		if matches!(state, EnlistmentState::Committed | EnlistmentState::RolledBack) {
			return Err(STATUS_TRANSACTION_INVALID_STATUS);
		}

		if state == EnlistmentState::Active {
			if (mask & TRANSACTION_NOTIFY_PREPREPARE) != 0 {
				self.push_notification(
					rm_handle,
					tx_handle,
					enlistment_handle,
					TmNotificationKind::PrePrepare,
					key,
				);
			}
			if (mask & TRANSACTION_NOTIFY_PREPARE) != 0 {
				self.push_notification(
					rm_handle,
					tx_handle,
					enlistment_handle,
					TmNotificationKind::Prepare,
					key,
				);
			}
		}

		if let Some(en) = self.enlistments.get_mut(&enlistment_handle) {
			en.state = EnlistmentState::Prepared;
		}

		self.maybe_mark_transaction_prepared(tx_handle);
		Ok(())
	}

	/// Marks an enlistment read-only so it opts out of Phase 2 commit notifications.
	pub fn nt_read_only_enlistment(&mut self, enlistment_handle: u64) -> Result<(), u32> {
		let tx_handle = {
			let en = self
				.enlistments
				.get_mut(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			if matches!(en.state, EnlistmentState::Committed | EnlistmentState::RolledBack) {
				return Err(STATUS_TRANSACTION_INVALID_STATUS);
			}
			en.state = EnlistmentState::ReadOnly;
			en.tx_handle
		};
		self.maybe_mark_transaction_prepared(tx_handle);
		Ok(())
	}

	/// `NtCommitTransaction`: executes two-phase commit on a transaction.
	///
	/// Phase 1: sends `PrePrepare` and `Prepare` notifications to any enlistment not yet
	/// `Prepared` or `ReadOnly`, advancing the transaction through `Prepared`.
	/// Phase 2: sends `Commit` notifications to all non-read-only enlistments and
	/// transitions the transaction to `TransactionState::Committed`.
	pub fn nt_commit_transaction(
		&mut self,
		tx_handle: u64,
		_wait: bool,
	) -> Result<TransactionState, u32> {
		let (state, enlistments) = {
			let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			(tx.state, tx.enlistments.clone())
		};

		match state {
			TransactionState::Committed => return Err(STATUS_TRANSACTION_ALREADY_COMMITTED),
			TransactionState::RolledBack => return Err(STATUS_TRANSACTION_ALREADY_ABORTED),
			TransactionState::Active | TransactionState::Prepared => {}
		}

		// Phase 1: prepare any active enlistments.
		for &en_h in &enlistments {
			let en_state = self
				.enlistments
				.get(&en_h)
				.ok_or(STATUS_UNSUCCESSFUL)?
				.state;
			if en_state == EnlistmentState::Active || en_state == EnlistmentState::PrepareRequested {
				self.nt_prepare_enlistment(en_h)?;
			}
		}

		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TransactionState::Prepared;
		}

		// Phase 2: deliver Commit notifications and finalize.
		for &en_h in &enlistments {
			let (rm_h, mask, key, en_state) = {
				let en = self
					.enlistments
					.get(&en_h)
					.ok_or(STATUS_UNSUCCESSFUL)?;
				(en.rm_handle, en.notification_mask, en.enlistment_key, en.state)
			};
			if en_state == EnlistmentState::ReadOnly {
				continue;
			}
			if (mask & TRANSACTION_NOTIFY_COMMIT) != 0 {
				self.push_notification(rm_h, tx_handle, en_h, TmNotificationKind::Commit, key);
			}
			if let Some(en) = self.enlistments.get_mut(&en_h) {
				en.state = EnlistmentState::Committed;
			}
		}

		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TransactionState::Committed;
		}
		Ok(TransactionState::Committed)
	}

	/// `NtRollbackTransaction`: aborts an `Active` or `Prepared` transaction, delivering
	/// `Rollback` notifications to all non-read-only enlistments.
	pub fn nt_rollback_transaction(
		&mut self,
		tx_handle: u64,
		_wait: bool,
	) -> Result<TransactionState, u32> {
		let (state, enlistments) = {
			let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			(tx.state, tx.enlistments.clone())
		};

		match state {
			TransactionState::Committed => return Err(STATUS_TRANSACTION_ALREADY_COMMITTED),
			TransactionState::RolledBack => return Err(STATUS_TRANSACTION_ALREADY_ABORTED),
			TransactionState::Active | TransactionState::Prepared => {}
		}

		for &en_h in &enlistments {
			let (rm_h, mask, key, en_state) = {
				let en = self
					.enlistments
					.get(&en_h)
					.ok_or(STATUS_UNSUCCESSFUL)?;
				(en.rm_handle, en.notification_mask, en.enlistment_key, en.state)
			};
			if en_state == EnlistmentState::ReadOnly {
				continue;
			}
			if (mask & TRANSACTION_NOTIFY_ROLLBACK) != 0 {
				self.push_notification(rm_h, tx_handle, en_h, TmNotificationKind::Rollback, key);
			}
			if let Some(en) = self.enlistments.get_mut(&en_h) {
				en.state = EnlistmentState::RolledBack;
			}
		}

		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TransactionState::RolledBack;
		}
		Ok(TransactionState::RolledBack)
	}

	/// `NtGetNotificationResourceManager`: pops the next notification queued for a resource manager.
	pub fn nt_get_notification_resource_manager(
		&mut self,
		rm_handle: u64,
	) -> Result<Option<TmNotification>, u32> {
		let rm = self.rms.get_mut(&rm_handle).ok_or(STATUS_INVALID_HANDLE)?;
		Ok(rm.notifications.pop_front())
	}

	pub fn transaction_state(&self, tx_handle: u64) -> Result<TransactionState, u32> {
		self.txs
			.get(&tx_handle)
			.map(|tx| tx.state)
			.ok_or(STATUS_INVALID_HANDLE)
	}

	pub fn enlistment_state(&self, enlistment_handle: u64) -> Result<EnlistmentState, u32> {
		self.enlistments
			.get(&enlistment_handle)
			.map(|e| e.state)
			.ok_or(STATUS_INVALID_HANDLE)
	}

	fn push_notification(
		&mut self,
		rm_handle: u64,
		tx_handle: u64,
		enlistment_handle: u64,
		kind: TmNotificationKind,
		enlistment_key: u64,
	) {
		if let Some(rm) = self.rms.get_mut(&rm_handle) {
			rm.notifications.push_back(TmNotification {
				transaction_handle: tx_handle,
				enlistment_handle,
				resource_manager_handle: rm_handle,
				kind,
				enlistment_key,
			});
		}
	}

	fn maybe_mark_transaction_prepared(&mut self, tx_handle: u64) {
		let all_prepared = self.txs.get(&tx_handle).is_some_and(|tx| {
			!tx.enlistments.is_empty()
				&& tx.enlistments.iter().all(|h| {
					self.enlistments.get(h).is_some_and(|e| {
						matches!(e.state, EnlistmentState::Prepared | EnlistmentState::ReadOnly)
					})
				})
		});
		if all_prepared {
			if let Some(tx) = self.txs.get_mut(&tx_handle) {
				if tx.state == TransactionState::Active {
					tx.state = TransactionState::Prepared;
				}
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn ktm_two_phase_commit_delivers_prepare_and_commit_notifications() {
		let mut ktm = KtmManager::new();
		let tm = ktm
			.nt_create_transaction_manager(Some("\\SystemRoot\\System32\\config\\TxR\\tm.blf"), 0)
			.unwrap();
		let rm1 = ktm
			.nt_create_resource_manager(tm, [1u8; 16], "NTFS-TxF", 0)
			.unwrap();
		let rm2 = ktm
			.nt_create_resource_manager(tm, [2u8; 16], "RegTxR", 0)
			.unwrap();
		let tx = ktm
			.nt_create_transaction(tm, None, Some(30_000), "registry+fs update")
			.unwrap();
		assert_eq!(ktm.transaction_state(tx).unwrap(), TransactionState::Active);

		let en1 = ktm
			.nt_create_enlistment(rm1, tx, TRANSACTION_NOTIFY_MASK_ALL, 0xA1)
			.unwrap();
		let en2 = ktm
			.nt_create_enlistment(rm2, tx, TRANSACTION_NOTIFY_PREPARE | TRANSACTION_NOTIFY_COMMIT, 0xB2)
			.unwrap();

		// Explicitly prepare enlistment 1; transaction remains Active until en2 also prepares.
		ktm.nt_prepare_enlistment(en1).unwrap();
		assert_eq!(ktm.enlistment_state(en1).unwrap(), EnlistmentState::Prepared);
		assert_eq!(ktm.transaction_state(tx).unwrap(), TransactionState::Active);

		// Commit drives Phase 1 on en2, then Phase 2 Commit on both.
		let final_state = ktm.nt_commit_transaction(tx, true).unwrap();
		assert_eq!(final_state, TransactionState::Committed);
		assert_eq!(ktm.enlistment_state(en1).unwrap(), EnlistmentState::Committed);
		assert_eq!(ktm.enlistment_state(en2).unwrap(), EnlistmentState::Committed);

		// Verify RM1 saw PrePrepare -> Prepare -> Commit.
		let n1 = ktm.nt_get_notification_resource_manager(rm1).unwrap().unwrap();
		let n2 = ktm.nt_get_notification_resource_manager(rm1).unwrap().unwrap();
		let n3 = ktm.nt_get_notification_resource_manager(rm1).unwrap().unwrap();
		assert_eq!(n1.kind, TmNotificationKind::PrePrepare);
		assert_eq!(n2.kind, TmNotificationKind::Prepare);
		assert_eq!(n3.kind, TmNotificationKind::Commit);
		assert_eq!(n3.enlistment_key, 0xA1);
		assert!(ktm.nt_get_notification_resource_manager(rm1).unwrap().is_none());

		// Verify RM2 saw Prepare -> Commit.
		assert_eq!(
			ktm.nt_get_notification_resource_manager(rm2).unwrap().unwrap().kind,
			TmNotificationKind::Prepare
		);
		assert_eq!(
			ktm.nt_get_notification_resource_manager(rm2).unwrap().unwrap().kind,
			TmNotificationKind::Commit
		);

		// Subsequent commit or rollback on committed tx fails.
		assert_eq!(
			ktm.nt_commit_transaction(tx, true),
			Err(STATUS_TRANSACTION_ALREADY_COMMITTED)
		);
		assert_eq!(
			ktm.nt_rollback_transaction(tx, true),
			Err(STATUS_TRANSACTION_ALREADY_COMMITTED)
		);
	}

	#[test]
	fn ktm_rollback_and_read_only_enlistment() {
		let mut ktm = KtmManager::new();
		let tm = ktm.nt_create_transaction_manager(None, 0).unwrap();
		let rm = ktm
			.nt_create_resource_manager(tm, [9u8; 16], "TestRM", 0)
			.unwrap();
		let tx = ktm
			.nt_create_transaction(tm, None, None, "rollback test")
			.unwrap();

		let en_rw = ktm
			.nt_create_enlistment(rm, tx, TRANSACTION_NOTIFY_MASK_ALL, 1)
			.unwrap();
		let en_ro = ktm
			.nt_create_enlistment(rm, tx, TRANSACTION_NOTIFY_MASK_ALL, 2)
			.unwrap();

		ktm.nt_read_only_enlistment(en_ro).unwrap();
		ktm.nt_prepare_enlistment(en_rw).unwrap();
		assert_eq!(ktm.transaction_state(tx).unwrap(), TransactionState::Prepared);

		// Rollback from Prepared notifies only en_rw, skipping en_ro.
		assert_eq!(
			ktm.nt_rollback_transaction(tx, true).unwrap(),
			TransactionState::RolledBack
		);
		assert_eq!(ktm.enlistment_state(en_rw).unwrap(), EnlistmentState::RolledBack);
		assert_eq!(ktm.enlistment_state(en_ro).unwrap(), EnlistmentState::ReadOnly);

		let mut kinds = Vec::new();
		while let Some(n) = ktm.nt_get_notification_resource_manager(rm).unwrap() {
			kinds.push((n.enlistment_key, n.kind));
		}
		assert_eq!(
			kinds,
			alloc::vec![
				(1, TmNotificationKind::PrePrepare),
				(1, TmNotificationKind::Prepare),
				(1, TmNotificationKind::Rollback),
			]
		);

		assert_eq!(
			ktm.nt_rollback_transaction(tx, true),
			Err(STATUS_TRANSACTION_ALREADY_ABORTED)
		);
	}
}
