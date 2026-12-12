//! Kernel PnP Resource Arbiter (`PnpArbiter`) and `KeBugCheckEx` engine.
//!
//! Provides:
//! - `PnpArbiter`: non-overlapping interval arbitration for `Irq`, `IoPort`,
//!   `MemoryMmio`, and `DmaChannel` hardware resources, with conflict queries,
//!   shared-resource support, aligned allocation, owner release, and atomic rebalancing.
//! - `BugCheckEngine`: bugcheck callback and reason-callback registration plus
//!   `ke_bug_check_ex` generating a structured `BugCheckRecord`.

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// Hardware resource classes arbitrated by the NT PnP Manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ResourceType {
	Irq,
	IoPort,
	MemoryMmio,
	DmaChannel,
}

/// Half-open hardware resource interval `[start, start + length)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResourceRange {
	pub resource_type: ResourceType,
	pub start: u64,
	pub length: u64,
}

impl ResourceRange {
	pub const fn new(resource_type: ResourceType, start: u64, length: u64) -> Self {
		Self {
			resource_type,
			start,
			length,
		}
	}

	/// Exclusive end address, returning `None` on `u64` overflow.
	pub const fn end(&self) -> Option<u64> {
		self.start.checked_add(self.length)
	}

	/// Returns `true` if two ranges of the same `ResourceType` intersect.
	pub fn overlaps(&self, other: &Self) -> bool {
		if self.resource_type != other.resource_type || self.length == 0 || other.length == 0 {
			return false;
		}
		let (Some(a_end), Some(b_end)) = (self.end(), other.end()) else {
			return false;
		};
		self.start < b_end && other.start < a_end
	}
}

/// An active resource assignment owned by a device node or driver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResourceAllocation {
	pub owner: String,
	pub range: ResourceRange,
	pub shared: bool,
}

/// Describes a conflict between a requested range and an existing allocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArbiterConflict {
	pub requested: ResourceRange,
	pub existing_owner: String,
	pub existing_range: ResourceRange,
}

/// Errors returned by `PnpArbiter`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArbiterError {
	ZeroLength,
	AddressOverflow,
	InvalidAlignment,
	Conflict(Vec<ArbiterConflict>),
	NoSpaceAvailable,
}

/// Non-overlapping interval arbiter for PnP hardware resources.
#[derive(Debug, Clone, Default)]
pub struct PnpArbiter {
	allocations: BTreeMap<ResourceType, Vec<ResourceAllocation>>,
}

impl PnpArbiter {
	pub fn new() -> Self {
		Self {
			allocations: BTreeMap::new(),
		}
	}

	fn validate_range(range: ResourceRange) -> Result<u64, ArbiterError> {
		if range.length == 0 {
			return Err(ArbiterError::ZeroLength);
		}
		range.end().ok_or(ArbiterError::AddressOverflow)
	}

	/// Queries all existing allocations that conflict with `range`.
	/// Two overlapping ranges do not conflict when both are marked `shared`.
	/// If `ignore_owner` is `Some(name)`, allocations belonging to `name` are ignored
	/// (used during atomic rebalancing).
	pub fn query_conflicts(
		&self,
		range: ResourceRange,
		shared: bool,
		ignore_owner: Option<&str>,
	) -> Vec<ArbiterConflict> {
		let Some(list) = self.allocations.get(&range.resource_type) else {
			return Vec::new();
		};
		let mut conflicts = Vec::new();
		for alloc in list {
			if ignore_owner == Some(alloc.owner.as_str()) {
				continue;
			}
			if range.overlaps(&alloc.range) && !(shared && alloc.shared) {
				conflicts.push(ArbiterConflict {
					requested: range,
					existing_owner: alloc.owner.clone(),
					existing_range: alloc.range,
				});
			}
		}
		conflicts
	}

	/// Allocates `range` for `owner`, rejecting any conflicting overlap.
	pub fn allocate_range(
		&mut self,
		owner: &str,
		range: ResourceRange,
		shared: bool,
	) -> Result<ResourceAllocation, ArbiterError> {
		Self::validate_range(range)?;
		let conflicts = self.query_conflicts(range, shared, None);
		if !conflicts.is_empty() {
			return Err(ArbiterError::Conflict(conflicts));
		}
		let alloc = ResourceAllocation {
			owner: owner.to_string(),
			range,
			shared,
		};
		let list = self.allocations.entry(range.resource_type).or_default();
		list.push(alloc.clone());
		list.sort_by_key(|a| (a.range.start, a.range.length));
		Ok(alloc)
	}

	/// Finds and allocates the lowest non-overlapping aligned interval of `length`
	/// within `[min_addr, max_addr]` (inclusive of `max_addr` as the maximum end).
	pub fn allocate_aligned(
		&mut self,
		owner: &str,
		resource_type: ResourceType,
		min_addr: u64,
		max_addr: u64,
		length: u64,
		alignment: u64,
	) -> Result<ResourceAllocation, ArbiterError> {
		if length == 0 {
			return Err(ArbiterError::ZeroLength);
		}
		if alignment == 0 {
			return Err(ArbiterError::InvalidAlignment);
		}
		let align_up = |addr: u64| -> Option<u64> {
			let rem = addr % alignment;
			if rem == 0 {
				Some(addr)
			} else {
				addr.checked_add(alignment - rem)
			}
		};

		let mut candidate = align_up(min_addr).ok_or(ArbiterError::AddressOverflow)?;
		let existing = self.allocations.get(&resource_type);

		loop {
			let cand_end = candidate
				.checked_add(length)
				.ok_or(ArbiterError::NoSpaceAvailable)?;
			if cand_end > max_addr {
				return Err(ArbiterError::NoSpaceAvailable);
			}
			let probe = ResourceRange::new(resource_type, candidate, length);
			let mut blocker_end: Option<u64> = None;
			if let Some(list) = existing {
				for alloc in list {
					if probe.overlaps(&alloc.range) {
						if let Some(end) = alloc.range.end() {
							blocker_end = Some(blocker_end.map_or(end, |cur| cur.max(end)));
						}
					}
				}
			}
			match blocker_end {
				None => return self.allocate_range(owner, probe, false),
				Some(next_min) => {
					candidate = align_up(next_min).ok_or(ArbiterError::NoSpaceAvailable)?;
				}
			}
		}
	}

	/// Releases all resource allocations owned by `owner`. Returns the number released.
	pub fn release_owner(&mut self, owner: &str) -> usize {
		let mut released = 0usize;
		for list in self.allocations.values_mut() {
			let before = list.len();
			list.retain(|a| a.owner != owner);
			released += before - list.len();
		}
		released
	}

	/// Atomically replaces all allocations owned by `owner` with `new_ranges`.
	/// If any range is invalid or conflicts with another owner (or another range
	/// in `new_ranges`), the arbiter state is left unchanged.
	pub fn rebalance_owner(
		&mut self,
		owner: &str,
		new_ranges: &[(ResourceRange, bool)],
	) -> Result<Vec<ResourceAllocation>, ArbiterError> {
		// Validate all ranges and check conflicts against other owners.
		for &(range, shared) in new_ranges {
			Self::validate_range(range)?;
			let conflicts = self.query_conflicts(range, shared, Some(owner));
			if !conflicts.is_empty() {
				return Err(ArbiterError::Conflict(conflicts));
			}
		}
		// Check internal self-conflicts among the requested new_ranges.
		for i in 0..new_ranges.len() {
			let (r1, s1) = new_ranges[i];
			for &(r2, s2) in &new_ranges[i + 1..] {
				if r1.overlaps(&r2) && !(s1 && s2) {
					return Err(ArbiterError::Conflict(alloc::vec![ArbiterConflict {
						requested: r2,
						existing_owner: owner.to_string(),
						existing_range: r1,
					}]));
				}
			}
		}

		// Commit atomically: drop old allocations and insert new ones.
		self.release_owner(owner);
		let mut out = Vec::with_capacity(new_ranges.len());
		for &(range, shared) in new_ranges {
			let alloc = ResourceAllocation {
				owner: owner.to_string(),
				range,
				shared,
			};
			let list = self.allocations.entry(range.resource_type).or_default();
			list.push(alloc.clone());
			list.sort_by_key(|a| (a.range.start, a.range.length));
			out.push(alloc);
		}
		Ok(out)
	}

	/// Lists all allocations currently held by `owner`.
	pub fn owner_allocations(&self, owner: &str) -> Vec<ResourceAllocation> {
		let mut out = Vec::new();
		for list in self.allocations.values() {
			for alloc in list {
				if alloc.owner == owner {
					out.push(alloc.clone());
				}
			}
		}
		out
	}

	/// Lists all allocations for a specific `ResourceType`.
	pub fn allocations_for_type(&self, resource_type: ResourceType) -> &[ResourceAllocation] {
		self.allocations
			.get(&resource_type)
			.map(Vec::as_slice)
			.unwrap_or(&[])
	}
}

// Well-known Windows NT BugCheck stop codes (bugcodes.h).
pub const IRQL_NOT_LESS_OR_EQUAL: u32 = 0x0000_000A;
pub const BAD_POOL_HEADER: u32 = 0x0000_0019;
pub const MEMORY_MANAGEMENT: u32 = 0x0000_001A;
pub const KMODE_EXCEPTION_NOT_HANDLED: u32 = 0x0000_001E;
pub const SYSTEM_SERVICE_EXCEPTION: u32 = 0x0000_003B;
pub const PAGE_FAULT_IN_NONPAGED_AREA: u32 = 0x0000_0050;
pub const KERNEL_DATA_INPAGE_ERROR: u32 = 0x0000_007A;
pub const SYSTEM_THREAD_EXCEPTION_NOT_HANDLED: u32 = 0x0000_007E;
pub const BAD_POOL_CALLER: u32 = 0x0000_00C2;
pub const DRIVER_VERIFIER_DETECTED_VIOLATION: u32 = 0x0000_00C4;
pub const DRIVER_VERIFIER_IOMANAGER_VIOLATION: u32 = 0x0000_00C9;
pub const DRIVER_IRQL_NOT_LESS_OR_EQUAL: u32 = 0x0000_00D1;
pub const MANUALLY_INITIATED_CRASH: u32 = 0x0000_00E2;
pub const CRITICAL_PROCESS_DIED: u32 = 0x0000_00EF;

/// Resolves a BugCheck stop code to its canonical symbolic name.
pub const fn bugcheck_code_name(code: u32) -> &'static str {
	match code {
		IRQL_NOT_LESS_OR_EQUAL => "IRQL_NOT_LESS_OR_EQUAL",
		BAD_POOL_HEADER => "BAD_POOL_HEADER",
		MEMORY_MANAGEMENT => "MEMORY_MANAGEMENT",
		KMODE_EXCEPTION_NOT_HANDLED => "KMODE_EXCEPTION_NOT_HANDLED",
		SYSTEM_SERVICE_EXCEPTION => "SYSTEM_SERVICE_EXCEPTION",
		PAGE_FAULT_IN_NONPAGED_AREA => "PAGE_FAULT_IN_NONPAGED_AREA",
		KERNEL_DATA_INPAGE_ERROR => "KERNEL_DATA_INPAGE_ERROR",
		SYSTEM_THREAD_EXCEPTION_NOT_HANDLED => "SYSTEM_THREAD_EXCEPTION_NOT_HANDLED",
		BAD_POOL_CALLER => "BAD_POOL_CALLER",
		DRIVER_VERIFIER_DETECTED_VIOLATION => "DRIVER_VERIFIER_DETECTED_VIOLATION",
		DRIVER_VERIFIER_IOMANAGER_VIOLATION => "DRIVER_VERIFIER_IOMANAGER_VIOLATION",
		DRIVER_IRQL_NOT_LESS_OR_EQUAL => "DRIVER_IRQL_NOT_LESS_OR_EQUAL",
		MANUALLY_INITIATED_CRASH => "MANUALLY_INITIATED_CRASH",
		CRITICAL_PROCESS_DIED => "CRITICAL_PROCESS_DIED",
		_ => "UNKNOWN_BUGCHECK_CODE",
	}
}

/// NT `KBUGCHECK_CALLBACK_REASON` values for reason callbacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BugCheckCallbackReason {
	KbCallbackInvalid,
	KbCallbackReserved1,
	KbCallbackSecondaryDumpData,
	KbCallbackDumpIo,
	KbCallbackAddPages,
	KbCallbackTriageDumpData,
}

/// Dump payload emitted by a bugcheck callback or reason callback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BugCheckCallbackPayload {
	pub id: u32,
	pub component: String,
	pub reason: Option<BugCheckCallbackReason>,
	pub data: Vec<u8>,
}

/// Structured crash record produced by `BugCheckEngine::ke_bug_check_ex`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BugCheckRecord {
	pub code: u32,
	pub code_name: &'static str,
	pub parameters: [u64; 4],
	pub callback_payloads: Vec<BugCheckCallbackPayload>,
	pub reason_payloads: Vec<BugCheckCallbackPayload>,
}

type BugCheckCallbackFn = Box<dyn Fn(u32, [u64; 4]) -> Vec<u8>>;
type BugCheckReasonCallbackFn = Box<dyn Fn(BugCheckCallbackReason, u32, [u64; 4]) -> Vec<u8>>;

struct RegisteredCallback {
	id: u32,
	component: String,
	func: BugCheckCallbackFn,
}

struct RegisteredReasonCallback {
	id: u32,
	component: String,
	reason: BugCheckCallbackReason,
	func: BugCheckReasonCallbackFn,
}

/// Kernel BugCheck engine (`KeRegisterBugCheckCallback`,
/// `KeRegisterBugCheckReasonCallback`, `KeBugCheckEx`).
pub struct BugCheckEngine {
	next_id: u32,
	callbacks: Vec<RegisteredCallback>,
	reason_callbacks: Vec<RegisteredReasonCallback>,
	halted: bool,
	last_record: Option<BugCheckRecord>,
}

impl BugCheckEngine {
	pub fn new() -> Self {
		Self {
			next_id: 1,
			callbacks: Vec::new(),
			reason_callbacks: Vec::new(),
			halted: false,
			last_record: None,
		}
	}

	/// Registers a standard bugcheck callback (`KeRegisterBugCheckCallback`).
	pub fn ke_register_bugcheck_callback<F>(&mut self, component: &str, callback: F) -> u32
	where
		F: Fn(u32, [u64; 4]) -> Vec<u8> + 'static,
	{
		let id = self.next_id;
		self.next_id += 1;
		self.callbacks.push(RegisteredCallback {
			id,
			component: component.to_string(),
			func: Box::new(callback),
		});
		id
	}

	/// Deregisters a standard bugcheck callback by ID.
	pub fn ke_deregister_bugcheck_callback(&mut self, id: u32) -> bool {
		let before = self.callbacks.len();
		self.callbacks.retain(|c| c.id != id);
		self.callbacks.len() < before
	}

	/// Registers a reason-qualified bugcheck callback (`KeRegisterBugCheckReasonCallback`).
	pub fn ke_register_bugcheck_reason_callback<F>(
		&mut self,
		component: &str,
		reason: BugCheckCallbackReason,
		callback: F,
	) -> u32
	where
		F: Fn(BugCheckCallbackReason, u32, [u64; 4]) -> Vec<u8> + 'static,
	{
		let id = self.next_id;
		self.next_id += 1;
		self.reason_callbacks.push(RegisteredReasonCallback {
			id,
			component: component.to_string(),
			reason,
			func: Box::new(callback),
		});
		id
	}

	/// Deregisters a reason-qualified bugcheck callback by ID.
	pub fn ke_deregister_bugcheck_reason_callback(&mut self, id: u32) -> bool {
		let before = self.reason_callbacks.len();
		self.reason_callbacks.retain(|c| c.id != id);
		self.reason_callbacks.len() < before
	}

	/// Triggers `KeBugCheckEx(code, p1, p2, p3, p4)`, invoking all registered
	/// callbacks and reason callbacks and returning the structured `BugCheckRecord`.
	pub fn ke_bug_check_ex(
		&mut self,
		code: u32,
		p1: u64,
		p2: u64,
		p3: u64,
		p4: u64,
	) -> BugCheckRecord {
		let params = [p1, p2, p3, p4];
		let mut callback_payloads = Vec::with_capacity(self.callbacks.len());
		for cb in &self.callbacks {
			callback_payloads.push(BugCheckCallbackPayload {
				id: cb.id,
				component: cb.component.clone(),
				reason: None,
				data: (cb.func)(code, params),
			});
		}

		let mut reason_payloads = Vec::with_capacity(self.reason_callbacks.len());
		for rcb in &self.reason_callbacks {
			reason_payloads.push(BugCheckCallbackPayload {
				id: rcb.id,
				component: rcb.component.clone(),
				reason: Some(rcb.reason),
				data: (rcb.func)(rcb.reason, code, params),
			});
		}

		let record = BugCheckRecord {
			code,
			code_name: bugcheck_code_name(code),
			parameters: params,
			callback_payloads,
			reason_payloads,
		};
		self.halted = true;
		self.last_record = Some(record.clone());
		record
	}

	pub fn is_halted(&self) -> bool {
		self.halted
	}

	pub fn last_record(&self) -> Option<&BugCheckRecord> {
		self.last_record.as_ref()
	}
}

impl Default for BugCheckEngine {
	fn default() -> Self {
		Self::new()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn pnp_arbiter_allocate_conflict_shared_and_rebalance() {
		let mut arb = PnpArbiter::new();

		// Exclusive MMIO range for GPU.
		let gpu_mmio = ResourceRange::new(ResourceType::MemoryMmio, 0xE000_0000, 0x100_0000);
		arb.allocate_range("pci_gpu", gpu_mmio, false).unwrap();

		// Overlapping MMIO for NIC must conflict.
		let bad_mmio = ResourceRange::new(ResourceType::MemoryMmio, 0xE080_0000, 0x10000);
		let conflicts = arb.query_conflicts(bad_mmio, false, None);
		assert_eq!(conflicts.len(), 1);
		assert_eq!(conflicts[0].existing_owner, "pci_gpu");
		assert!(matches!(
			arb.allocate_range("pci_nic", bad_mmio, false),
			Err(ArbiterError::Conflict(_))
		));

		// Shared IRQ line succeeds for two PCI devices.
		let irq11 = ResourceRange::new(ResourceType::Irq, 11, 1);
		arb.allocate_range("pci_gpu", irq11, true).unwrap();
		arb.allocate_range("pci_nic", irq11, true).unwrap();

		// Exclusive request on shared IRQ fails.
		assert!(matches!(
			arb.allocate_range("isa_legacy", irq11, false),
			Err(ArbiterError::Conflict(_))
		));

		// Aligned allocation finds space immediately after GPU MMIO.
		let nic_mmio = arb
			.allocate_aligned(
				"pci_nic",
				ResourceType::MemoryMmio,
				0xE000_0000,
				0xE200_0000,
				0x20000,
				0x10000,
			)
			.unwrap();
		assert_eq!(nic_mmio.range.start, 0xE100_0000);

		// Rebalance GPU to a new MMIO window + DMA channel atomically.
		let new_gpu_mmio = ResourceRange::new(ResourceType::MemoryMmio, 0xF000_0000, 0x100_0000);
		let gpu_dma = ResourceRange::new(ResourceType::DmaChannel, 3, 1);
		let rebalanced = arb
			.rebalance_owner("pci_gpu", &[(new_gpu_mmio, false), (gpu_dma, false)])
			.unwrap();
		assert_eq!(rebalanced.len(), 2);
		// Old GPU MMIO window is now free.
		assert!(arb.query_conflicts(gpu_mmio, false, None).is_empty());

		// Release NIC and verify count.
		assert_eq!(arb.release_owner("pci_nic"), 2);
	}

	#[test]
	fn bugcheck_engine_collects_callbacks_and_stop_code_name() {
		let mut bc = BugCheckEngine::new();
		let id1 = bc.ke_register_bugcheck_callback("ntfs.sys", |code, params| {
			let mut out = code.to_le_bytes().to_vec();
			out.extend_from_slice(&params[0].to_le_bytes());
			out
		});
		let id2 = bc.ke_register_bugcheck_reason_callback(
			"storport.sys",
			BugCheckCallbackReason::KbCallbackSecondaryDumpData,
			|_reason, _code, _params| vec![0xDE, 0xAD, 0xBE, 0xEF],
		);
		let temp_id = bc.ke_register_bugcheck_callback("removed.sys", |_, _| vec![1]);
		assert!(bc.ke_deregister_bugcheck_callback(temp_id));

		let rec = bc.ke_bug_check_ex(DRIVER_IRQL_NOT_LESS_OR_EQUAL, 0x1000, 2, 1, 0xFFFF_F800_1234);
		assert!(bc.is_halted());
		assert_eq!(rec.code, DRIVER_IRQL_NOT_LESS_OR_EQUAL);
		assert_eq!(rec.code_name, "DRIVER_IRQL_NOT_LESS_OR_EQUAL");
		assert_eq!(rec.callback_payloads.len(), 1);
		assert_eq!(rec.callback_payloads[0].id, id1);
		assert_eq!(rec.callback_payloads[0].component, "ntfs.sys");
		assert_eq!(rec.reason_payloads.len(), 1);
		assert_eq!(rec.reason_payloads[0].id, id2);
		assert_eq!(
			rec.reason_payloads[0].reason,
			Some(BugCheckCallbackReason::KbCallbackSecondaryDumpData)
		);
		assert_eq!(rec.reason_payloads[0].data, vec![0xDE, 0xAD, 0xBE, 0xEF]);
	}
}
