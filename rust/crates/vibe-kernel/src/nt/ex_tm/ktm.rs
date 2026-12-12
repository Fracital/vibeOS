//! NT Kernel Transaction Manager (`Tm*` / KTM) for TxF and TxR.
//!
//! Implements Transaction Managers, Resource Managers, Transactions, Enlistments,
//! Resource Manager notification queues, and the full 2-Phase Commit (2PC) protocol
//! with automatic veto rollback on any enlistment failure.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::ex_sync::{Uuid, UuidGenerator};
use super::{
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_SUCCESS, STATUS_TRANSACTION_ABORTED,
	STATUS_TRANSACTION_ALREADY_ABORTED, STATUS_TRANSACTION_ALREADY_COMMITTED,
	STATUS_TRANSACTION_NOT_ACTIVE, STATUS_TRANSACTION_REQUEST_NOT_VALID,
};

// ======================================================================================
// KTM notification mask flags (matching Windows TRANSACTION_NOTIFY_*)
// ======================================================================================

pub const TRANSACTION_NOTIFY_PREPREPARE: u32 = 0x0000_0001;
pub const TRANSACTION_NOTIFY_PREPARE: u32 = 0x0000_0002;
pub const TRANSACTION_NOTIFY_COMMIT: u32 = 0x0000_0004;
pub const TRANSACTION_NOTIFY_ROLLBACK: u32 = 0x0000_0008;
pub const TRANSACTION_NOTIFY_PREPREPARE_COMPLETE: u32 = 0x0000_0010;
pub const TRANSACTION_NOTIFY_PREPARE_COMPLETE: u32 = 0x0000_0020;
pub const TRANSACTION_NOTIFY_COMMIT_COMPLETE: u32 = 0x0000_0040;
pub const TRANSACTION_NOTIFY_ROLLBACK_COMPLETE: u32 = 0x0000_0080;
pub const TRANSACTION_NOTIFY_RECOVER: u32 = 0x0000_0100;
pub const TRANSACTION_NOTIFY_SINGLE_PHASE_COMMIT: u32 = 0x0000_0200;
pub const TRANSACTION_NOTIFY_INDOUBT: u32 = 0x0000_4000;

/// Default notification mask for a durable 2PC Resource Manager (TxF / TxR).
pub const TRANSACTION_NOTIFY_MASK_2PC: u32 = TRANSACTION_NOTIFY_PREPARE
	| TRANSACTION_NOTIFY_COMMIT
	| TRANSACTION_NOTIFY_ROLLBACK
	| TRANSACTION_NOTIFY_INDOUBT;

/// Transaction Manager creation option: volatile TM with no backing log file.
pub const TRANSACTION_MANAGER_VOLATILE: u32 = 0x0000_0001;

// ======================================================================================
// Typed handles and state enums
// ======================================================================================

/// Handle to a KTM `TransactionManager`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TmHandle(pub u64);

/// Handle to a KTM `ResourceManager`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RmHandle(pub u64);

/// Handle to a KTM `Transaction`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TxHandle(pub u64);

/// Handle to a KTM `Enlistment`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct EnlistmentHandle(pub u64);

/// Lifecycle state of a KTM `Transaction`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TxState {
	Active,
	Preparing,
	Prepared,
	Committed,
	RolledBack,
	Indoubt,
}

/// Lifecycle state of an individual `Enlistment` participating in 2PC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnlistmentState {
	Active,
	Preparing,
	Prepared,
	Committing,
	Committed,
	RollingBack,
	RolledBack,
	ReadOnly,
	Indoubt,
}

/// Notification delivered to a Resource Manager's queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RmNotification {
	pub enlistment_handle: EnlistmentHandle,
	pub transaction_handle: TxHandle,
	pub enlistment_key: usize,
	pub notification: u32,
	pub virtual_clock: u64,
}

// ======================================================================================
// Core KTM objects
// ======================================================================================

/// KTM Transaction Manager (`KTM` / `Tm*`) owning Resource Managers and Transactions.
#[derive(Debug, Clone)]
pub struct TransactionManager {
	pub handle: TmHandle,
	pub identity: Uuid,
	pub log_file_name: Option<String>,
	pub create_options: u32,
	pub virtual_clock: u64,
	pub online: bool,
	pub resource_managers: Vec<RmHandle>,
	pub transactions: Vec<TxHandle>,
}

/// KTM Resource Manager (for example, TxF filesystem RM or TxR registry RM).
#[derive(Debug, Clone)]
pub struct ResourceManager {
	pub handle: RmHandle,
	pub tm_handle: TmHandle,
	pub guid: Uuid,
	pub description: String,
	pub volatile: bool,
	pub enlistments: Vec<EnlistmentHandle>,
	pub notification_queue: VecDeque<RmNotification>,
}

/// KTM Transaction representing an atomic Unit of Work (UOW).
#[derive(Debug, Clone)]
pub struct Transaction {
	pub handle: TxHandle,
	pub tm_handle: TmHandle,
	pub uow: Uuid,
	pub description: String,
	pub state: TxState,
	pub timeout_ms: Option<u64>,
	pub isolation_level: u32,
	pub enlistments: Vec<EnlistmentHandle>,
	pub outcome_status: u32,
}

/// Association between a `ResourceManager` and a `Transaction`.
#[derive(Debug, Clone)]
pub struct Enlistment {
	pub handle: EnlistmentHandle,
	pub rm_handle: RmHandle,
	pub tx_handle: TxHandle,
	pub notification_mask: u32,
	pub enlistment_key: usize,
	pub state: EnlistmentState,
	pub veto_reason: Option<u32>,
}

// ======================================================================================
// KtmManager: full 2-Phase Commit engine
// ======================================================================================

/// Kernel Transaction Manager coordinator.
pub struct KtmManager {
	next_id: u64,
	uuid_gen: UuidGenerator,
	tms: BTreeMap<TmHandle, TransactionManager>,
	rms: BTreeMap<RmHandle, ResourceManager>,
	txs: BTreeMap<TxHandle, Transaction>,
	enlistments: BTreeMap<EnlistmentHandle, Enlistment>,
}

impl Default for KtmManager {
	fn default() -> Self {
		Self::new()
	}
}

impl KtmManager {
	/// Creates a new `KtmManager`.
	pub fn new() -> Self {
		Self {
			next_id: 1,
			uuid_gen: UuidGenerator::with_seed(0x4B54_4D5F_3250_4321),
			tms: BTreeMap::new(),
			rms: BTreeMap::new(),
			txs: BTreeMap::new(),
			enlistments: BTreeMap::new(),
		}
	}

	fn alloc_id(&mut self) -> u64 {
		let id = self.next_id;
		self.next_id += 1;
		id
	}

	/// Creates a Transaction Manager (`NtCreateTransactionManager`).
	pub fn nt_create_transaction_manager(
		&mut self,
		log_file_name: Option<&str>,
		create_options: u32,
	) -> Result<TmHandle, u32> {
		let handle = TmHandle(self.alloc_id());
		let identity = self.uuid_gen.ex_uuid_create();
		self.tms.insert(
			handle,
			TransactionManager {
				handle,
				identity,
				log_file_name: log_file_name.map(|s| s.to_string()),
				create_options,
				virtual_clock: 1,
				online: true,
				resource_managers: Vec::new(),
				transactions: Vec::new(),
			},
		);
		Ok(handle)
	}

	/// Creates a Resource Manager bound to a Transaction Manager (`NtCreateResourceManager`).
	pub fn nt_create_resource_manager(
		&mut self,
		tm_handle: TmHandle,
		rm_guid: Option<Uuid>,
		description: &str,
		volatile: bool,
	) -> Result<RmHandle, u32> {
		if !self.tms.contains_key(&tm_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let handle = RmHandle(self.alloc_id());
		let guid = rm_guid.unwrap_or_else(|| self.uuid_gen.ex_uuid_create());
		self.rms.insert(
			handle,
			ResourceManager {
				handle,
				tm_handle,
				guid,
				description: description.to_string(),
				volatile,
				enlistments: Vec::new(),
				notification_queue: VecDeque::new(),
			},
		);
		if let Some(tm) = self.tms.get_mut(&tm_handle) {
			tm.resource_managers.push(handle);
		}
		Ok(handle)
	}

	/// Creates an active Transaction (`NtCreateTransaction`).
	pub fn nt_create_transaction(
		&mut self,
		tm_handle: TmHandle,
		description: &str,
		timeout_ms: Option<u64>,
		isolation_level: u32,
	) -> Result<TxHandle, u32> {
		if !self.tms.contains_key(&tm_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let handle = TxHandle(self.alloc_id());
		let uow = self.uuid_gen.ex_uuid_create();
		self.txs.insert(
			handle,
			Transaction {
				handle,
				tm_handle,
				uow,
				description: description.to_string(),
				state: TxState::Active,
				timeout_ms,
				isolation_level,
				enlistments: Vec::new(),
				outcome_status: STATUS_SUCCESS,
			},
		);
		if let Some(tm) = self.tms.get_mut(&tm_handle) {
			tm.transactions.push(handle);
		}
		Ok(handle)
	}

	/// Enlists a Resource Manager in an active Transaction (`NtCreateEnlistment`).
	pub fn nt_create_enlistment(
		&mut self,
		rm_handle: RmHandle,
		tx_handle: TxHandle,
		notification_mask: u32,
		enlistment_key: usize,
	) -> Result<EnlistmentHandle, u32> {
		let rm_tm = self
			.rms
			.get(&rm_handle)
			.ok_or(STATUS_INVALID_HANDLE)?
			.tm_handle;
		let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if tx.tm_handle != rm_tm {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if tx.state != TxState::Active {
			return Err(STATUS_TRANSACTION_NOT_ACTIVE);
		}

		let handle = EnlistmentHandle(self.alloc_id());
		self.enlistments.insert(
			handle,
			Enlistment {
				handle,
				rm_handle,
				tx_handle,
				notification_mask,
				enlistment_key,
				state: EnlistmentState::Active,
				veto_reason: None,
			},
		);
		if let Some(rm) = self.rms.get_mut(&rm_handle) {
			rm.enlistments.push(handle);
		}
		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.enlistments.push(handle);
		}
		Ok(handle)
	}

	/// Dequeues the next pending notification for a Resource Manager
	/// (`NtGetNotificationResourceManager`).
	pub fn nt_get_notification_resource_manager(
		&mut self,
		rm_handle: RmHandle,
	) -> Result<Option<RmNotification>, u32> {
		let rm = self.rms.get_mut(&rm_handle).ok_or(STATUS_INVALID_HANDLE)?;
		Ok(rm.notification_queue.pop_front())
	}

	/// Initiates 2-Phase Commit for `tx_handle` (`NtCommitTransaction`).
	///
	/// - If no enlistments are attached, transitions immediately to `TxState::Committed`.
	/// - Otherwise transitions to `TxState::Preparing` and sends `TRANSACTION_NOTIFY_PREPARE`
	///   to all enlisted Resource Managers subscribed to prepare notifications.
	pub fn nt_commit_transaction(&mut self, tx_handle: TxHandle) -> Result<TxState, u32> {
		let (tm_handle, state, enlistment_ids) = {
			let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			(tx.tm_handle, tx.state, tx.enlistments.clone())
		};
		match state {
			TxState::Active => {}
			TxState::Committed => return Err(STATUS_TRANSACTION_ALREADY_COMMITTED),
			TxState::RolledBack => return Err(STATUS_TRANSACTION_ALREADY_ABORTED),
			TxState::Preparing | TxState::Prepared | TxState::Indoubt => {
				return Err(STATUS_TRANSACTION_NOT_ACTIVE);
			}
		}

		let vclock = self.bump_tm_clock(tm_handle);

		if enlistment_ids.is_empty() {
			if let Some(tx) = self.txs.get_mut(&tx_handle) {
				tx.state = TxState::Committed;
				tx.outcome_status = STATUS_SUCCESS;
			}
			return Ok(TxState::Committed);
		}

		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TxState::Preparing;
		}

		let mut awaiting_prepare = 0usize;
		for eh in &enlistment_ids {
			let Some(en) = self.enlistments.get_mut(eh) else {
				continue;
			};
			if (en.notification_mask & TRANSACTION_NOTIFY_PREPARE) != 0 {
				en.state = EnlistmentState::Preparing;
				let rm_handle = en.rm_handle;
				let key = en.enlistment_key;
				awaiting_prepare += 1;
				self.push_notification(
					rm_handle,
					RmNotification {
						enlistment_handle: *eh,
						transaction_handle: tx_handle,
						enlistment_key: key,
						notification: TRANSACTION_NOTIFY_PREPARE,
						virtual_clock: vclock,
					},
				);
			} else {
				en.state = EnlistmentState::Prepared;
			}
		}

		if awaiting_prepare == 0 {
			return self.advance_to_phase2_commit(tx_handle);
		}

		Ok(TxState::Preparing)
	}

	/// Records Phase 1 Prepare success for an enlistment (`TmPrepareComplete`).
	///
	/// Once all enlistments are `Prepared` (or `ReadOnly`), transitions the transaction
	/// to `TxState::Prepared` and begins Phase 2 Commit notifications.
	pub fn tm_prepare_complete(
		&mut self,
		enlistment_handle: EnlistmentHandle,
		virtual_clock: u64,
	) -> Result<TxState, u32> {
		let (tx_handle, tm_handle) = {
			let en = self
				.enlistments
				.get(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			let tx = self.txs.get(&en.tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			if tx.state != TxState::Preparing || en.state != EnlistmentState::Preparing {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
			(en.tx_handle, tx.tm_handle)
		};

		self.sync_tm_clock(tm_handle, virtual_clock);

		if let Some(en) = self.enlistments.get_mut(&enlistment_handle) {
			en.state = EnlistmentState::Prepared;
		}

		if self.all_enlistments_prepared(tx_handle) {
			return self.advance_to_phase2_commit(tx_handle);
		}

		Ok(TxState::Preparing)
	}

	/// Marks an enlistment as read-only (`TmReadOnlyEnlistment`), opting it out of Phase 2.
	pub fn tm_read_only_enlistment(
		&mut self,
		enlistment_handle: EnlistmentHandle,
		virtual_clock: u64,
	) -> Result<TxState, u32> {
		let (tx_handle, tm_handle, tx_state) = {
			let en = self
				.enlistments
				.get(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			let tx = self.txs.get(&en.tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			if en.state != EnlistmentState::Active && en.state != EnlistmentState::Preparing {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
			(en.tx_handle, tx.tm_handle, tx.state)
		};

		self.sync_tm_clock(tm_handle, virtual_clock);

		if let Some(en) = self.enlistments.get_mut(&enlistment_handle) {
			en.state = EnlistmentState::ReadOnly;
		}

		if tx_state == TxState::Preparing && self.all_enlistments_prepared(tx_handle) {
			return self.advance_to_phase2_commit(tx_handle);
		}

		Ok(tx_state)
	}

	/// Vetoes a transaction from an enlistment during `Active` or `Preparing`, triggering
	/// immediate transaction-wide rollback across all other enlistments
	/// (`TmRollbackEnlistment`).
	pub fn tm_prepare_veto(
		&mut self,
		enlistment_handle: EnlistmentHandle,
		reason_status: u32,
	) -> Result<TxState, u32> {
		let (tx_handle, tx_state) = {
			let en = self
				.enlistments
				.get(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			let tx = self.txs.get(&en.tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			(en.tx_handle, tx.state)
		};

		match tx_state {
			TxState::Active | TxState::Preparing => {}
			TxState::Committed => return Err(STATUS_TRANSACTION_ALREADY_COMMITTED),
			TxState::RolledBack => return Err(STATUS_TRANSACTION_ALREADY_ABORTED),
			TxState::Prepared | TxState::Indoubt => {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
		}

		let effective_reason = if reason_status == STATUS_SUCCESS {
			STATUS_TRANSACTION_ABORTED
		} else {
			reason_status
		};

		if let Some(en) = self.enlistments.get_mut(&enlistment_handle) {
			en.veto_reason = Some(effective_reason);
			en.state = EnlistmentState::RolledBack;
		}

		self.execute_rollback(tx_handle, effective_reason, Some(enlistment_handle))
	}

	/// Records Phase 2 Commit completion for an enlistment (`TmCommitComplete`).
	///
	/// Once all non-read-only enlistments have completed commit, transitions the
	/// transaction to `TxState::Committed`.
	pub fn tm_commit_complete(
		&mut self,
		enlistment_handle: EnlistmentHandle,
		virtual_clock: u64,
	) -> Result<TxState, u32> {
		let (tx_handle, tm_handle) = {
			let en = self
				.enlistments
				.get(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			let tx = self.txs.get(&en.tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			if tx.state != TxState::Prepared || en.state != EnlistmentState::Committing {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
			(en.tx_handle, tx.tm_handle)
		};

		self.sync_tm_clock(tm_handle, virtual_clock);

		if let Some(en) = self.enlistments.get_mut(&enlistment_handle) {
			en.state = EnlistmentState::Committed;
		}

		let all_committed = self
			.txs
			.get(&tx_handle)
			.map(|tx| {
				tx.enlistments.iter().all(|eh| {
					matches!(
						self.enlistments.get(eh).map(|e| e.state),
						Some(EnlistmentState::Committed | EnlistmentState::ReadOnly)
					)
				})
			})
			.unwrap_or(false);

		if all_committed {
			if let Some(tx) = self.txs.get_mut(&tx_handle) {
				tx.state = TxState::Committed;
				tx.outcome_status = STATUS_SUCCESS;
			}
			return Ok(TxState::Committed);
		}

		Ok(TxState::Prepared)
	}

	/// Explicitly rolls back a transaction (`NtRollbackTransaction`).
	pub fn nt_rollback_transaction(&mut self, tx_handle: TxHandle) -> Result<TxState, u32> {
		let state = self
			.txs
			.get(&tx_handle)
			.ok_or(STATUS_INVALID_HANDLE)?
			.state;
		match state {
			TxState::Active | TxState::Preparing => {}
			TxState::Committed => return Err(STATUS_TRANSACTION_ALREADY_COMMITTED),
			TxState::RolledBack => return Err(STATUS_TRANSACTION_ALREADY_ABORTED),
			TxState::Prepared | TxState::Indoubt => {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
		}

		self.execute_rollback(tx_handle, STATUS_TRANSACTION_ABORTED, None)
	}

	/// Records rollback completion for an enlistment (`TmRollbackComplete`).
	pub fn tm_rollback_complete(
		&mut self,
		enlistment_handle: EnlistmentHandle,
		virtual_clock: u64,
	) -> Result<TxState, u32> {
		let tm_handle = {
			let en = self
				.enlistments
				.get(&enlistment_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			let tx = self.txs.get(&en.tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			if tx.state != TxState::RolledBack || en.state != EnlistmentState::RollingBack {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
			tx.tm_handle
		};

		self.sync_tm_clock(tm_handle, virtual_clock);

		if let Some(en) = self.enlistments.get_mut(&enlistment_handle) {
			en.state = EnlistmentState::RolledBack;
		}

		Ok(TxState::RolledBack)
	}

	/// Transitions a `Prepared` transaction to `TxState::Indoubt` when coordinator state
	/// is lost during Phase 2, notifying RMs that subscribed to `TRANSACTION_NOTIFY_INDOUBT`.
	pub fn tm_mark_indoubt(&mut self, tx_handle: TxHandle) -> Result<TxState, u32> {
		let (tm_handle, enlistment_ids) = {
			let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			if tx.state != TxState::Prepared {
				return Err(STATUS_TRANSACTION_REQUEST_NOT_VALID);
			}
			(tx.tm_handle, tx.enlistments.clone())
		};
		let vclock = self.bump_tm_clock(tm_handle);
		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TxState::Indoubt;
		}
		for eh in &enlistment_ids {
			let Some(en) = self.enlistments.get_mut(eh) else {
				continue;
			};
			if matches!(
				en.state,
				EnlistmentState::Prepared | EnlistmentState::Committing
			) {
				en.state = EnlistmentState::Indoubt;
				if (en.notification_mask & TRANSACTION_NOTIFY_INDOUBT) != 0 {
					let rm_handle = en.rm_handle;
					let key = en.enlistment_key;
					self.push_notification(
						rm_handle,
						RmNotification {
							enlistment_handle: *eh,
							transaction_handle: tx_handle,
							enlistment_key: key,
							notification: TRANSACTION_NOTIFY_INDOUBT,
							virtual_clock: vclock,
						},
					);
				}
			}
		}
		Ok(TxState::Indoubt)
	}

	/// Returns a reference to a `TransactionManager`.
	pub fn transaction_manager(&self, handle: TmHandle) -> Option<&TransactionManager> {
		self.tms.get(&handle)
	}

	/// Returns a reference to a `ResourceManager`.
	pub fn resource_manager(&self, handle: RmHandle) -> Option<&ResourceManager> {
		self.rms.get(&handle)
	}

	/// Returns a reference to a `Transaction`.
	pub fn transaction(&self, handle: TxHandle) -> Option<&Transaction> {
		self.txs.get(&handle)
	}

	/// Returns a reference to an `Enlistment`.
	pub fn enlistment(&self, handle: EnlistmentHandle) -> Option<&Enlistment> {
		self.enlistments.get(&handle)
	}

	/// Returns `true` when every enlistment on `tx_handle` has reached a terminal state
	/// (`Committed`, `RolledBack`, or `ReadOnly`).
	pub fn all_enlistments_settled(&self, tx_handle: TxHandle) -> bool {
		let Some(tx) = self.txs.get(&tx_handle) else {
			return false;
		};
		tx.enlistments.iter().all(|eh| {
			matches!(
				self.enlistments.get(eh).map(|e| e.state),
				Some(
					EnlistmentState::Committed
						| EnlistmentState::RolledBack
						| EnlistmentState::ReadOnly
				)
			)
		})
	}

	fn all_enlistments_prepared(&self, tx_handle: TxHandle) -> bool {
		let Some(tx) = self.txs.get(&tx_handle) else {
			return false;
		};
		tx.enlistments.iter().all(|eh| {
			matches!(
				self.enlistments.get(eh).map(|e| e.state),
				Some(EnlistmentState::Prepared | EnlistmentState::ReadOnly)
			)
		})
	}

	fn advance_to_phase2_commit(&mut self, tx_handle: TxHandle) -> Result<TxState, u32> {
		let (tm_handle, enlistment_ids) = {
			let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			(tx.tm_handle, tx.enlistments.clone())
		};
		let vclock = self.bump_tm_clock(tm_handle);
		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TxState::Prepared;
		}

		let mut awaiting_commit = 0usize;
		for eh in &enlistment_ids {
			let Some(en) = self.enlistments.get_mut(eh) else {
				continue;
			};
			if en.state == EnlistmentState::ReadOnly {
				continue;
			}
			if (en.notification_mask & TRANSACTION_NOTIFY_COMMIT) != 0 {
				en.state = EnlistmentState::Committing;
				let rm_handle = en.rm_handle;
				let key = en.enlistment_key;
				awaiting_commit += 1;
				self.push_notification(
					rm_handle,
					RmNotification {
						enlistment_handle: *eh,
						transaction_handle: tx_handle,
						enlistment_key: key,
						notification: TRANSACTION_NOTIFY_COMMIT,
						virtual_clock: vclock,
					},
				);
			} else {
				en.state = EnlistmentState::Committed;
			}
		}

		if awaiting_commit == 0 {
			if let Some(tx) = self.txs.get_mut(&tx_handle) {
				tx.state = TxState::Committed;
				tx.outcome_status = STATUS_SUCCESS;
			}
			return Ok(TxState::Committed);
		}

		Ok(TxState::Prepared)
	}

	fn execute_rollback(
		&mut self,
		tx_handle: TxHandle,
		outcome_status: u32,
		skip_enlistment: Option<EnlistmentHandle>,
	) -> Result<TxState, u32> {
		let (tm_handle, enlistment_ids) = {
			let tx = self.txs.get(&tx_handle).ok_or(STATUS_INVALID_HANDLE)?;
			(tx.tm_handle, tx.enlistments.clone())
		};
		let vclock = self.bump_tm_clock(tm_handle);

		if let Some(tx) = self.txs.get_mut(&tx_handle) {
			tx.state = TxState::RolledBack;
			tx.outcome_status = outcome_status;
		}

		for eh in &enlistment_ids {
			if Some(*eh) == skip_enlistment {
				continue;
			}
			let Some(en) = self.enlistments.get_mut(eh) else {
				continue;
			};
			if matches!(
				en.state,
				EnlistmentState::ReadOnly | EnlistmentState::RolledBack
			) {
				continue;
			}
			if (en.notification_mask & TRANSACTION_NOTIFY_ROLLBACK) != 0 {
				en.state = EnlistmentState::RollingBack;
				let rm_handle = en.rm_handle;
				let key = en.enlistment_key;
				self.push_notification(
					rm_handle,
					RmNotification {
						enlistment_handle: *eh,
						transaction_handle: tx_handle,
						enlistment_key: key,
						notification: TRANSACTION_NOTIFY_ROLLBACK,
						virtual_clock: vclock,
					},
				);
			} else {
				en.state = EnlistmentState::RolledBack;
			}
		}

		Ok(TxState::RolledBack)
	}

	fn bump_tm_clock(&mut self, tm_handle: TmHandle) -> u64 {
		if let Some(tm) = self.tms.get_mut(&tm_handle) {
			tm.virtual_clock += 1;
			tm.virtual_clock
		} else {
			0
		}
	}

	fn sync_tm_clock(&mut self, tm_handle: TmHandle, remote_clock: u64) {
		if let Some(tm) = self.tms.get_mut(&tm_handle) {
			if remote_clock > tm.virtual_clock {
				tm.virtual_clock = remote_clock;
			}
		}
	}

	fn push_notification(&mut self, rm_handle: RmHandle, note: RmNotification) {
		if let Some(rm) = self.rms.get_mut(&rm_handle) {
			rm.notification_queue.push_back(note);
		}
	}
}

// ======================================================================================
// Unit tests
// ======================================================================================

#[cfg(test)]
mod tests {
	use super::*;
	use super::super::STATUS_INSUFFICIENT_RESOURCES;

	#[test]
	fn two_phase_commit_happy_path_txf_and_txr() {
		let mut ktm = KtmManager::new();
		let tm = ktm
			.nt_create_transaction_manager(Some("\\??\\C:\\SystemVolumeInfo\\ktm.blf"), 0)
			.unwrap();
		let rm_txf = ktm
			.nt_create_resource_manager(tm, None, "NTFS-TxF", false)
			.unwrap();
		let rm_txr = ktm
			.nt_create_resource_manager(tm, None, "Registry-TxR", false)
			.unwrap();

		let tx = ktm
			.nt_create_transaction(tm, "InstallDriverPackage", Some(30_000), 0)
			.unwrap();
		assert_eq!(ktm.transaction(tx).unwrap().state, TxState::Active);

		let en_txf = ktm
			.nt_create_enlistment(rm_txf, tx, TRANSACTION_NOTIFY_MASK_2PC, 101)
			.unwrap();
		let en_txr = ktm
			.nt_create_enlistment(rm_txr, tx, TRANSACTION_NOTIFY_MASK_2PC, 202)
			.unwrap();

		// Phase 1: Initiate commit -> both RMs receive PREPARE.
		assert_eq!(ktm.nt_commit_transaction(tx), Ok(TxState::Preparing));
		let n1 = ktm
			.nt_get_notification_resource_manager(rm_txf)
			.unwrap()
			.unwrap();
		assert_eq!(n1.notification, TRANSACTION_NOTIFY_PREPARE);
		assert_eq!(n1.enlistment_key, 101);
		let n2 = ktm
			.nt_get_notification_resource_manager(rm_txr)
			.unwrap()
			.unwrap();
		assert_eq!(n2.notification, TRANSACTION_NOTIFY_PREPARE);
		assert_eq!(n2.enlistment_key, 202);

		// First RM prepares: still Preparing.
		assert_eq!(
			ktm.tm_prepare_complete(en_txf, 10),
			Ok(TxState::Preparing)
		);
		// Second RM prepares: all prepared -> advances to Prepared and queues COMMIT.
		assert_eq!(
			ktm.tm_prepare_complete(en_txr, 12),
			Ok(TxState::Prepared)
		);
		assert_eq!(ktm.transaction_manager(tm).unwrap().virtual_clock, 13);

		// Phase 2: Both RMs receive COMMIT.
		let c1 = ktm
			.nt_get_notification_resource_manager(rm_txf)
			.unwrap()
			.unwrap();
		assert_eq!(c1.notification, TRANSACTION_NOTIFY_COMMIT);
		let c2 = ktm
			.nt_get_notification_resource_manager(rm_txr)
			.unwrap()
			.unwrap();
		assert_eq!(c2.notification, TRANSACTION_NOTIFY_COMMIT);

		// First RM commits: still Prepared until all commit.
		assert_eq!(ktm.tm_commit_complete(en_txf, 20), Ok(TxState::Prepared));
		assert!(!ktm.all_enlistments_settled(tx));

		// Second RM commits: transaction is now Committed.
		assert_eq!(ktm.tm_commit_complete(en_txr, 21), Ok(TxState::Committed));
		assert!(ktm.all_enlistments_settled(tx));
		assert_eq!(ktm.transaction(tx).unwrap().outcome_status, STATUS_SUCCESS);

		// Re-committing or rolling back a committed tx returns error.
		assert_eq!(
			ktm.nt_commit_transaction(tx),
			Err(STATUS_TRANSACTION_ALREADY_COMMITTED)
		);
		assert_eq!(
			ktm.nt_rollback_transaction(tx),
			Err(STATUS_TRANSACTION_ALREADY_COMMITTED)
		);
	}

	#[test]
	fn veto_rollback_aborts_prepared_peer_enlistment() {
		let mut ktm = KtmManager::new();
		let tm = ktm
			.nt_create_transaction_manager(None, TRANSACTION_MANAGER_VOLATILE)
			.unwrap();
		let rm_txf = ktm
			.nt_create_resource_manager(tm, None, "TxF", true)
			.unwrap();
		let rm_txr = ktm
			.nt_create_resource_manager(tm, None, "TxR", true)
			.unwrap();
		let tx = ktm.nt_create_transaction(tm, "AtomicRename", None, 0).unwrap();

		let en_txf = ktm
			.nt_create_enlistment(rm_txf, tx, TRANSACTION_NOTIFY_MASK_2PC, 1)
			.unwrap();
		let en_txr = ktm
			.nt_create_enlistment(rm_txr, tx, TRANSACTION_NOTIFY_MASK_2PC, 2)
			.unwrap();

		assert_eq!(ktm.nt_commit_transaction(tx), Ok(TxState::Preparing));
		let _ = ktm.nt_get_notification_resource_manager(rm_txf).unwrap();
		let _ = ktm.nt_get_notification_resource_manager(rm_txr).unwrap();

		// TxF prepares cleanly.
		assert_eq!(ktm.tm_prepare_complete(en_txf, 5), Ok(TxState::Preparing));

		// TxR vetoes prepare due to insufficient resources!
		assert_eq!(
			ktm.tm_prepare_veto(en_txr, STATUS_INSUFFICIENT_RESOURCES),
			Ok(TxState::RolledBack)
		);
		assert_eq!(
			ktm.transaction(tx).unwrap().outcome_status,
			STATUS_INSUFFICIENT_RESOURCES
		);
		assert_eq!(
			ktm.enlistment(en_txr).unwrap().veto_reason,
			Some(STATUS_INSUFFICIENT_RESOURCES)
		);
		assert_eq!(
			ktm.enlistment(en_txr).unwrap().state,
			EnlistmentState::RolledBack
		);

		// TxF must receive a ROLLBACK notification and complete rollback.
		let rb = ktm
			.nt_get_notification_resource_manager(rm_txf)
			.unwrap()
			.unwrap();
		assert_eq!(rb.notification, TRANSACTION_NOTIFY_ROLLBACK);
		assert_eq!(
			ktm.enlistment(en_txf).unwrap().state,
			EnlistmentState::RollingBack
		);
		assert!(!ktm.all_enlistments_settled(tx));

		assert_eq!(ktm.tm_rollback_complete(en_txf, 6), Ok(TxState::RolledBack));
		assert!(ktm.all_enlistments_settled(tx));
		assert_eq!(
			ktm.nt_commit_transaction(tx),
			Err(STATUS_TRANSACTION_ALREADY_ABORTED)
		);
	}

	#[test]
	fn explicit_rollback_readonly_and_indoubt_states() {
		let mut ktm = KtmManager::new();
		let tm = ktm
			.nt_create_transaction_manager(None, TRANSACTION_MANAGER_VOLATILE)
			.unwrap();
		let rm1 = ktm.nt_create_resource_manager(tm, None, "RM1", true).unwrap();
		let rm2 = ktm.nt_create_resource_manager(tm, None, "RM2", true).unwrap();

		// Explicit client rollback on active transaction.
		let tx_abort = ktm.nt_create_transaction(tm, "AbortMe", None, 0).unwrap();
		let e_abort = ktm
			.nt_create_enlistment(rm1, tx_abort, TRANSACTION_NOTIFY_MASK_2PC, 10)
			.unwrap();
		assert_eq!(ktm.nt_rollback_transaction(tx_abort), Ok(TxState::RolledBack));
		let n = ktm.nt_get_notification_resource_manager(rm1).unwrap().unwrap();
		assert_eq!(n.notification, TRANSACTION_NOTIFY_ROLLBACK);
		assert_eq!(ktm.tm_rollback_complete(e_abort, 3), Ok(TxState::RolledBack));
		assert!(ktm.all_enlistments_settled(tx_abort));

		// Read-only opt-out + indoubt transition during Phase 2.
		let tx_indoubt = ktm.nt_create_transaction(tm, "IndoubtTx", None, 0).unwrap();
		let e1 = ktm
			.nt_create_enlistment(rm1, tx_indoubt, TRANSACTION_NOTIFY_MASK_2PC, 11)
			.unwrap();
		let e2 = ktm
			.nt_create_enlistment(rm2, tx_indoubt, TRANSACTION_NOTIFY_MASK_2PC, 12)
			.unwrap();
		assert_eq!(ktm.nt_commit_transaction(tx_indoubt), Ok(TxState::Preparing));
		let _ = ktm.nt_get_notification_resource_manager(rm1).unwrap();
		let _ = ktm.nt_get_notification_resource_manager(rm2).unwrap();

		// RM1 opts out as read-only; RM2 prepares -> enters Prepared.
		assert_eq!(ktm.tm_read_only_enlistment(e1, 4), Ok(TxState::Preparing));
		assert_eq!(ktm.tm_prepare_complete(e2, 5), Ok(TxState::Prepared));
		let _ = ktm.nt_get_notification_resource_manager(rm2).unwrap();

		// Coordinator marks transaction Indoubt; RM2 receives INDOUBT notification.
		assert_eq!(ktm.tm_mark_indoubt(tx_indoubt), Ok(TxState::Indoubt));
		let indoubt_note = ktm
			.nt_get_notification_resource_manager(rm2)
			.unwrap()
			.unwrap();
		assert_eq!(indoubt_note.notification, TRANSACTION_NOTIFY_INDOUBT);
		assert_eq!(ktm.enlistment(e2).unwrap().state, EnlistmentState::Indoubt);
		assert_eq!(ktm.enlistment(e1).unwrap().state, EnlistmentState::ReadOnly);
	}

	#[test]
	fn empty_transaction_commits_immediately_and_blocks_late_enlistment() {
		let mut ktm = KtmManager::new();
		let tm = ktm
			.nt_create_transaction_manager(None, TRANSACTION_MANAGER_VOLATILE)
			.unwrap();
		let rm = ktm.nt_create_resource_manager(tm, None, "RM", true).unwrap();
		let tx = ktm.nt_create_transaction(tm, "EmptyTx", None, 0).unwrap();

		assert_eq!(ktm.nt_commit_transaction(tx), Ok(TxState::Committed));
		assert_eq!(
			ktm.nt_create_enlistment(rm, tx, TRANSACTION_NOTIFY_MASK_2PC, 0),
			Err(STATUS_TRANSACTION_NOT_ACTIVE)
		);
	}
}
