//! Windows Driver Verifier (`Vf*`) subsystem.
//!
//! Provides:
//! - `DriverVerifier`: tracks verified drivers and active `VfFlags`.
//! - Special Pool guard-page allocator (`vf_alloc_special_pool` / `vf_free_special_pool`)
//!   that detects buffer underruns, buffer overruns, double frees, and use-after-free
//!   corruption via guard and poison byte patterns.
//! - IRP and IRQL verifier (`vf_check_irql`, `vf_track_irp_alloc`, `vf_track_irp_complete`)
//!   that catches paged-pool access at `DISPATCH_LEVEL` or higher, double IRP completion,
//!   and leaked IRPs or pool allocations on driver unload.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::ops::{BitAnd, BitOr, BitOrAssign};

// NT IRQL levels.
pub const PASSIVE_LEVEL: u8 = 0;
pub const APC_LEVEL: u8 = 1;
pub const DISPATCH_LEVEL: u8 = 2;
pub const DIRQL_BASE: u8 = 3;
pub const HIGH_LEVEL: u8 = 15;

// Special Pool guard and poison byte patterns.
pub const VF_GUARD_PATTERN: u8 = 0xAB;
pub const VF_ALLOC_FILL: u8 = 0xCD;
pub const VF_FREE_POISON: u8 = 0xFE;
pub const VF_DEFAULT_GUARD_BYTES: usize = 16;

/// Driver Verifier verification option flags (`VfFlags`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VfFlags(pub u32);

impl VfFlags {
	pub const NONE: Self = Self(0);
	pub const SPECIAL_POOL: Self = Self(0x0000_0001);
	pub const FORCE_IRQL_CHECKING: Self = Self(0x0000_0002);
	pub const IO_VERIFICATION: Self = Self(0x0000_0004);
	pub const POOL_TRACKING: Self = Self(0x0000_0008);
	pub const DEADLOCK_DETECTION: Self = Self(0x0000_0010);
	pub const ALL: Self = Self(0x0000_001F);

	pub const fn contains(self, other: Self) -> bool {
		(self.0 & other.0) == other.0
	}

	pub const fn bits(self) -> u32 {
		self.0
	}
}

impl BitOr for VfFlags {
	type Output = Self;
	fn bitor(self, rhs: Self) -> Self::Output {
		Self(self.0 | rhs.0)
	}
}

impl BitOrAssign for VfFlags {
	fn bitor_assign(&mut self, rhs: Self) {
		self.0 |= rhs.0;
	}
}

impl BitAnd for VfFlags {
	type Output = Self;
	fn bitand(self, rhs: Self) -> Self::Output {
		Self(self.0 & rhs.0)
	}
}

/// Kernel pool type for Special Pool allocations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PoolType {
	NonPagedPool,
	PagedPool,
	NonPagedPoolNx,
}

/// Driver Verifier violation diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VfViolation {
	BufferUnderrun {
		alloc_id: u64,
		driver: String,
		offset: usize,
	},
	BufferOverrun {
		alloc_id: u64,
		driver: String,
		offset: usize,
	},
	UseAfterFree {
		alloc_id: u64,
		driver: String,
		offset: usize,
	},
	DoubleFree {
		alloc_id: u64,
		driver: String,
	},
	InvalidFree {
		alloc_id: u64,
	},
	PagedPoolAtElevatedIrql {
		driver: String,
		irql: u8,
	},
	IrqlTooHigh {
		driver: String,
		current_irql: u8,
		max_allowed: u8,
		operation: String,
	},
	DuplicateIrpAllocation {
		irp_id: u64,
		driver: String,
	},
	DoubleIrpCompletion {
		irp_id: u64,
		driver: String,
	},
	UnknownIrpCompletion {
		irp_id: u64,
		driver: String,
	},
	LeakedIrps {
		driver: String,
		irp_ids: Vec<u64>,
	},
	LeakedPoolAllocations {
		driver: String,
		alloc_ids: Vec<u64>,
		leaked_bytes: usize,
	},
}

/// A Special Pool allocation surrounded by front and rear guard zones.
///
/// Layout inside `storage`:
/// `[0..guard_size]` front guard (`VF_GUARD_PATTERN`)
/// `[guard_size..guard_size + requested_size]` caller payload
/// `[guard_size + requested_size..]` rear guard (`VF_GUARD_PATTERN`)
#[derive(Debug, Clone)]
pub struct SpecialPoolBlock {
	pub alloc_id: u64,
	pub driver: String,
	pub tag: [u8; 4],
	pub pool_type: PoolType,
	pub requested_size: usize,
	pub guard_size: usize,
	pub freed: bool,
	storage: Vec<u8>,
}

impl SpecialPoolBlock {
	fn new(
		alloc_id: u64,
		driver: String,
		tag: [u8; 4],
		pool_type: PoolType,
		requested_size: usize,
		guard_size: usize,
	) -> Self {
		let total = guard_size + requested_size + guard_size;
		let mut storage = vec![VF_GUARD_PATTERN; total];
		for b in &mut storage[guard_size..guard_size + requested_size] {
			*b = VF_ALLOC_FILL;
		}
		Self {
			alloc_id,
			driver,
			tag,
			pool_type,
			requested_size,
			guard_size,
			freed: false,
			storage,
		}
	}

	/// Read-only view of the caller payload.
	pub fn payload(&self) -> &[u8] {
		&self.storage[self.guard_size..self.guard_size + self.requested_size]
	}

	/// Mutable view of the caller payload.
	pub fn payload_mut(&mut self) -> &mut [u8] {
		let start = self.guard_size;
		let end = start + self.requested_size;
		&mut self.storage[start..end]
	}

	/// Raw backing slice including front and rear guard bytes.
	/// Useful for kernel diagnostics and fault-injection tests.
	pub fn raw_storage_mut(&mut self) -> &mut [u8] {
		&mut self.storage
	}

	fn check_guards(&self) -> Result<(), VfViolation> {
		for (i, &b) in self.storage[..self.guard_size].iter().enumerate() {
			if b != VF_GUARD_PATTERN {
				return Err(VfViolation::BufferUnderrun {
					alloc_id: self.alloc_id,
					driver: self.driver.clone(),
					offset: i,
				});
			}
		}
		let rear_start = self.guard_size + self.requested_size;
		for (i, &b) in self.storage[rear_start..].iter().enumerate() {
			if b != VF_GUARD_PATTERN {
				return Err(VfViolation::BufferOverrun {
					alloc_id: self.alloc_id,
					driver: self.driver.clone(),
					offset: i,
				});
			}
		}
		Ok(())
	}

	fn check_free_poison(&self) -> Result<(), VfViolation> {
		let start = self.guard_size;
		let end = start + self.requested_size;
		for (i, &b) in self.storage[start..end].iter().enumerate() {
			if b != VF_FREE_POISON {
				return Err(VfViolation::UseAfterFree {
					alloc_id: self.alloc_id,
					driver: self.driver.clone(),
					offset: i,
				});
			}
		}
		Ok(())
	}
}

/// Lifecycle state of a tracked I/O Request Packet (IRP).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IrpTrackState {
	Allocated,
	Completed,
}

/// Record of an IRP tracked by `DriverVerifier`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackedIrp {
	pub irp_id: u64,
	pub driver: String,
	pub major_function: u8,
	pub state: IrpTrackState,
	pub completion_count: u32,
}

/// Kernel Driver Verifier engine (`Vf*`).
#[derive(Debug, Clone)]
pub struct DriverVerifier {
	verified_drivers: BTreeMap<String, VfFlags>,
	next_alloc_id: u64,
	guard_size: usize,
	special_pool: BTreeMap<u64, SpecialPoolBlock>,
	irps: BTreeMap<u64, TrackedIrp>,
	violations: Vec<VfViolation>,
}

impl DriverVerifier {
	pub fn new() -> Self {
		Self {
			verified_drivers: BTreeMap::new(),
			next_alloc_id: 1,
			guard_size: VF_DEFAULT_GUARD_BYTES,
			special_pool: BTreeMap::new(),
			irps: BTreeMap::new(),
			violations: Vec::new(),
		}
	}

	/// Enables Driver Verifier for `driver` with the given `flags`.
	pub fn enable_driver(&mut self, driver: &str, flags: VfFlags) {
		self.verified_drivers.insert(driver.to_string(), flags);
	}

	/// Removes `driver` from the verified driver table.
	pub fn disable_driver(&mut self, driver: &str) {
		self.verified_drivers.remove(driver);
	}

	/// Returns the active `VfFlags` for `driver` (`VfFlags::NONE` if unverified).
	pub fn driver_flags(&self, driver: &str) -> VfFlags {
		self.verified_drivers
			.get(driver)
			.copied()
			.unwrap_or(VfFlags::NONE)
	}

	pub fn is_verified(&self, driver: &str) -> bool {
		self.verified_drivers.contains_key(driver)
	}

	fn record_violation(&mut self, v: VfViolation) -> VfViolation {
		self.violations.push(v.clone());
		v
	}

	/// Checks whether `current_irql <= max_allowed`. Records `IrqlTooHigh` on failure.
	pub fn vf_check_irql(
		&mut self,
		driver: &str,
		current_irql: u8,
		max_allowed: u8,
		operation: &str,
	) -> Result<(), VfViolation> {
		if current_irql > max_allowed {
			let v = self.record_violation(VfViolation::IrqlTooHigh {
				driver: driver.to_string(),
				current_irql,
				max_allowed,
				operation: operation.to_string(),
			});
			return Err(v);
		}
		Ok(())
	}

	/// Verifies that paged pool is not touched at `DISPATCH_LEVEL` or above.
	pub fn vf_check_paged_pool_access(
		&mut self,
		driver: &str,
		current_irql: u8,
	) -> Result<(), VfViolation> {
		if current_irql >= DISPATCH_LEVEL {
			let v = self.record_violation(VfViolation::PagedPoolAtElevatedIrql {
				driver: driver.to_string(),
				irql: current_irql,
			});
			return Err(v);
		}
		Ok(())
	}

	/// Allocates a guarded Special Pool block for `driver`.
	/// Rejects `PoolType::PagedPool` allocations at `DISPATCH_LEVEL` or higher when
	/// `VfFlags::FORCE_IRQL_CHECKING` is active (or always for paged pool safety).
	pub fn vf_alloc_special_pool(
		&mut self,
		driver: &str,
		size: usize,
		tag: [u8; 4],
		pool_type: PoolType,
		current_irql: u8,
	) -> Result<u64, VfViolation> {
		if pool_type == PoolType::PagedPool && current_irql >= DISPATCH_LEVEL {
			let v = self.record_violation(VfViolation::PagedPoolAtElevatedIrql {
				driver: driver.to_string(),
				irql: current_irql,
			});
			return Err(v);
		}
		let id = self.next_alloc_id;
		self.next_alloc_id += 1;
		let block = SpecialPoolBlock::new(
			id,
			driver.to_string(),
			tag,
			pool_type,
			size,
			self.guard_size,
		);
		self.special_pool.insert(id, block);
		Ok(id)
	}

	pub fn vf_get_special_pool(&self, alloc_id: u64) -> Option<&SpecialPoolBlock> {
		self.special_pool.get(&alloc_id)
	}

	pub fn vf_get_special_pool_mut(&mut self, alloc_id: u64) -> Option<&mut SpecialPoolBlock> {
		self.special_pool.get_mut(&alloc_id)
	}

	/// Checks a live block for underrun/overrun, or a freed block for use-after-free.
	pub fn vf_verify_special_pool_block(&mut self, alloc_id: u64) -> Result<(), VfViolation> {
		let result = match self.special_pool.get(&alloc_id) {
			None => Err(VfViolation::InvalidFree { alloc_id }),
			Some(block) if block.freed => block.check_free_poison(),
			Some(block) => block.check_guards(),
		};
		if let Err(v) = result {
			return Err(self.record_violation(v));
		}
		Ok(())
	}

	/// Frees a Special Pool block after verifying IRQL and guard integrity, then
	/// poisons the payload with `VF_FREE_POISON` (`0xFE`) and quarantines it to catch
	/// subsequent use-after-free writes.
	pub fn vf_free_special_pool(
		&mut self,
		alloc_id: u64,
		current_irql: u8,
	) -> Result<(), VfViolation> {
		let check = match self.special_pool.get(&alloc_id) {
			None => Err(VfViolation::InvalidFree { alloc_id }),
			Some(block) if block.freed => Err(VfViolation::DoubleFree {
				alloc_id,
				driver: block.driver.clone(),
			}),
			Some(block)
				if block.pool_type == PoolType::PagedPool && current_irql >= DISPATCH_LEVEL =>
			{
				Err(VfViolation::PagedPoolAtElevatedIrql {
					driver: block.driver.clone(),
					irql: current_irql,
				})
			}
			Some(block) => block.check_guards(),
		};
		if let Err(v) = check {
			return Err(self.record_violation(v));
		}

		if let Some(block) = self.special_pool.get_mut(&alloc_id) {
			for b in block.payload_mut() {
				*b = VF_FREE_POISON;
			}
			block.freed = true;
		}
		Ok(())
	}

	/// Scans all quarantined (freed) Special Pool blocks for use-after-free writes.
	pub fn vf_scan_quarantine(&mut self) -> Vec<VfViolation> {
		let mut found = Vec::new();
		for block in self.special_pool.values() {
			if block.freed {
				if let Err(v) = block.check_free_poison() {
					found.push(v);
				}
			}
		}
		self.violations.extend(found.iter().cloned());
		found
	}

	/// Tracks allocation of an IRP by `driver`.
	pub fn vf_track_irp_alloc(
		&mut self,
		driver: &str,
		irp_id: u64,
		major_function: u8,
	) -> Result<(), VfViolation> {
		if let Some(existing) = self.irps.get(&irp_id) {
			if existing.state == IrpTrackState::Allocated {
				let v = self.record_violation(VfViolation::DuplicateIrpAllocation {
					irp_id,
					driver: driver.to_string(),
				});
				return Err(v);
			}
		}
		self.irps.insert(
			irp_id,
			TrackedIrp {
				irp_id,
				driver: driver.to_string(),
				major_function,
				state: IrpTrackState::Allocated,
				completion_count: 0,
			},
		);
		Ok(())
	}

	/// Tracks completion of an IRP. Catches unknown IRP completion and double completion.
	pub fn vf_track_irp_complete(
		&mut self,
		driver: &str,
		irp_id: u64,
	) -> Result<(), VfViolation> {
		let outcome = match self.irps.get_mut(&irp_id) {
			None => Err(VfViolation::UnknownIrpCompletion {
				irp_id,
				driver: driver.to_string(),
			}),
			Some(irp) if irp.state == IrpTrackState::Completed => {
				irp.completion_count += 1;
				Err(VfViolation::DoubleIrpCompletion {
					irp_id,
					driver: driver.to_string(),
				})
			}
			Some(irp) => {
				irp.state = IrpTrackState::Completed;
				irp.completion_count += 1;
				Ok(())
			}
		};
		if let Err(v) = outcome {
			return Err(self.record_violation(v));
		}
		Ok(())
	}

	/// Audits a driver at unload time for leaked IRPs and leaked live pool allocations.
	pub fn vf_check_driver_unload(&mut self, driver: &str) -> Vec<VfViolation> {
		let mut found = Vec::new();
		let flags = self.driver_flags(driver);

		let leaked_irps: Vec<u64> = self
			.irps
			.values()
			.filter(|irp| irp.driver == driver && irp.state == IrpTrackState::Allocated)
			.map(|irp| irp.irp_id)
			.collect();
		if !leaked_irps.is_empty() && (flags.contains(VfFlags::IO_VERIFICATION) || flags == VfFlags::NONE) {
			found.push(VfViolation::LeakedIrps {
				driver: driver.to_string(),
				irp_ids: leaked_irps,
			});
		}

		let mut leaked_allocs = Vec::new();
		let mut leaked_bytes = 0usize;
		for block in self.special_pool.values() {
			if block.driver == driver && !block.freed {
				leaked_allocs.push(block.alloc_id);
				leaked_bytes += block.requested_size;
			}
		}
		if !leaked_allocs.is_empty()
			&& (flags.contains(VfFlags::POOL_TRACKING)
				|| flags.contains(VfFlags::SPECIAL_POOL)
				|| flags == VfFlags::NONE)
		{
			found.push(VfViolation::LeakedPoolAllocations {
				driver: driver.to_string(),
				alloc_ids: leaked_allocs,
				leaked_bytes,
			});
		}

		self.violations.extend(found.iter().cloned());
		found
	}

	pub fn violations(&self) -> &[VfViolation] {
		&self.violations
	}
}

impl Default for DriverVerifier {
	fn default() -> Self {
		Self::new()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn special_pool_detects_overrun_underrun_and_uaf() {
		let mut vf = DriverVerifier::new();
		vf.enable_driver("buggy.sys", VfFlags::SPECIAL_POOL | VfFlags::POOL_TRACKING);

		// 1. Overrun detection.
		let id1 = vf
			.vf_alloc_special_pool("buggy.sys", 8, *b"BUG1", PoolType::NonPagedPool, PASSIVE_LEVEL)
			.unwrap();
		{
			let blk = vf.vf_get_special_pool_mut(id1).unwrap();
			let rear_idx = blk.guard_size + blk.requested_size;
			blk.raw_storage_mut()[rear_idx] = 0x42;
		}
		assert!(matches!(
			vf.vf_free_special_pool(id1, PASSIVE_LEVEL),
			Err(VfViolation::BufferOverrun { alloc_id, offset: 0, .. }) if alloc_id == id1
		));

		// 2. Underrun detection.
		let id2 = vf
			.vf_alloc_special_pool("buggy.sys", 8, *b"BUG2", PoolType::NonPagedPool, PASSIVE_LEVEL)
			.unwrap();
		{
			let blk = vf.vf_get_special_pool_mut(id2).unwrap();
			let front_last = blk.guard_size - 1;
			blk.raw_storage_mut()[front_last] = 0x99;
		}
		assert!(matches!(
			vf.vf_verify_special_pool_block(id2),
			Err(VfViolation::BufferUnderrun { alloc_id, .. }) if alloc_id == id2
		));

		// 3. Clean free followed by use-after-free poison check.
		let id3 = vf
			.vf_alloc_special_pool("buggy.sys", 16, *b"BUG3", PoolType::NonPagedPool, PASSIVE_LEVEL)
			.unwrap();
		vf.vf_free_special_pool(id3, PASSIVE_LEVEL).unwrap();
		assert!(matches!(
			vf.vf_free_special_pool(id3, PASSIVE_LEVEL),
			Err(VfViolation::DoubleFree { alloc_id, .. }) if alloc_id == id3
		));
		// Mutate poisoned freed payload.
		vf.vf_get_special_pool_mut(id3).unwrap().payload_mut()[4] = 0x11;
		let uaf = vf.vf_scan_quarantine();
		assert_eq!(uaf.len(), 1);
		assert!(matches!(
			uaf[0],
			VfViolation::UseAfterFree { alloc_id, offset: 4, .. } if alloc_id == id3
		));
	}

	#[test]
	fn irql_and_irp_verifier_catches_violations() {
		let mut vf = DriverVerifier::new();
		vf.enable_driver(
			"netdrv.sys",
			VfFlags::FORCE_IRQL_CHECKING | VfFlags::IO_VERIFICATION | VfFlags::POOL_TRACKING,
		);

		// Paged pool at DISPATCH_LEVEL must fail.
		assert!(matches!(
			vf.vf_alloc_special_pool(
				"netdrv.sys",
				64,
				*b"NETP",
				PoolType::PagedPool,
				DISPATCH_LEVEL
			),
			Err(VfViolation::PagedPoolAtElevatedIrql { irql: DISPATCH_LEVEL, .. })
		));

		// IRQL ceiling check.
		assert!(vf
			.vf_check_irql("netdrv.sys", APC_LEVEL, APC_LEVEL, "ZwCreateFile")
			.is_ok());
		assert!(matches!(
			vf.vf_check_irql("netdrv.sys", DISPATCH_LEVEL, PASSIVE_LEVEL, "ZwCreateFile"),
			Err(VfViolation::IrqlTooHigh { current_irql: DISPATCH_LEVEL, max_allowed: PASSIVE_LEVEL, .. })
		));

		// IRP double completion and leaked IRP detection.
		vf.vf_track_irp_alloc("netdrv.sys", 1001, 0x0E).unwrap();
		vf.vf_track_irp_alloc("netdrv.sys", 1002, 0x03).unwrap();
		vf.vf_track_irp_complete("netdrv.sys", 1001).unwrap();
		assert!(matches!(
			vf.vf_track_irp_complete("netdrv.sys", 1001),
			Err(VfViolation::DoubleIrpCompletion { irp_id: 1001, .. })
		));

		let leaks = vf.vf_check_driver_unload("netdrv.sys");
		assert_eq!(leaks.len(), 1);
		assert!(matches!(
			&leaks[0],
			VfViolation::LeakedIrps { irp_ids, .. } if irp_ids == &[1002]
		));
	}
}
