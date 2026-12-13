//! Kernel Shim Engine (`ntos/kse`) and Driver Verifier (`ntos/vf`).
//!
//! - `KseEngine`: registers driver/module shims with GUID and case-insensitive
//!   name matching, optional version bounds, and import hook resolution.
//! - `DriverVerifier`: tracks pool allocations (leaks, double-frees, tag
//!   mismatches), enforces IRQL rules (`PASSIVE_LEVEL`, `APC_LEVEL`,
//!   `DISPATCH_LEVEL`), and verifies IRP lifecycle completion.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

use crate::nt::status::{STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_OBJECT_NAME_COLLISION};

/// Standard NT IRQL levels.
pub const PASSIVE_LEVEL: u8 = 0;
pub const APC_LEVEL: u8 = 1;
pub const DISPATCH_LEVEL: u8 = 2;
pub const DIRQL_BASE: u8 = 3;
pub const HIGH_LEVEL: u8 = 15;

// ---------------------------------------------------------------------------
// Kernel Shim Engine (ntos/kse)
// ---------------------------------------------------------------------------

/// A single import hook provided by a kernel shim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KseShimHook {
	pub import_module: String,
	pub import_name: String,
	pub hook_address: u64,
}

/// Registered kernel shim targeting a driver or module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KseShim {
	pub guid: [u8; 16],
	pub name: String,
	pub target_driver: String,
	pub min_version: Option<u64>,
	pub max_version: Option<u64>,
	pub hooks: Vec<KseShimHook>,
	pub enabled: bool,
}

impl KseShim {
	pub fn matches_driver(&self, driver_name: &str, version: u64) -> bool {
		if !self.enabled {
			return false;
		}
		if !self.target_driver.eq_ignore_ascii_case(driver_name) {
			return false;
		}
		if let Some(min_v) = self.min_version {
			if version < min_v {
				return false;
			}
		}
		if let Some(max_v) = self.max_version {
			if version > max_v {
				return false;
			}
		}
		true
	}
}

/// Kernel Shim Engine managing registered shims and resolving import hooks.
#[derive(Debug, Default)]
pub struct KseEngine {
	shims: Vec<KseShim>,
}

impl KseEngine {
	pub fn new() -> Self {
		Self { shims: Vec::new() }
	}

	/// Registers a new kernel shim. Rejects duplicate GUIDs or empty names.
	pub fn register_shim(&mut self, shim: KseShim) -> Result<(), u32> {
		if shim.name.is_empty() || shim.target_driver.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if self.shims.iter().any(|s| s.guid == shim.guid) {
			return Err(STATUS_OBJECT_NAME_COLLISION);
		}
		self.shims.push(shim);
		Ok(())
	}

	/// Unregisters a shim by GUID.
	pub fn unregister_shim(&mut self, guid: &[u8; 16]) -> Result<(), u32> {
		let before = self.shims.len();
		self.shims.retain(|s| &s.guid != guid);
		if self.shims.len() == before {
			return Err(STATUS_NOT_FOUND);
		}
		Ok(())
	}

	/// Enables or disables a shim by GUID.
	pub fn set_shim_enabled(&mut self, guid: &[u8; 16], enabled: bool) -> Result<(), u32> {
		let shim = self
			.shims
			.iter_mut()
			.find(|s| &s.guid == guid)
			.ok_or(STATUS_NOT_FOUND)?;
		shim.enabled = enabled;
		Ok(())
	}

	pub fn find_by_guid(&self, guid: &[u8; 16]) -> Option<&KseShim> {
		self.shims.iter().find(|s| &s.guid == guid)
	}

	pub fn find_by_name(&self, name: &str) -> Option<&KseShim> {
		self.shims
			.iter()
			.find(|s| s.name.eq_ignore_ascii_case(name))
	}

	/// Returns all enabled shims matching `(driver_name, version)`.
	pub fn match_driver(&self, driver_name: &str, version: u64) -> Vec<&KseShim> {
		self.shims
			.iter()
			.filter(|s| s.matches_driver(driver_name, version))
			.collect()
	}

	/// Resolves a shim hook address for `(driver_name, version, import_module, import_name)`.
	pub fn resolve_hook(
		&self,
		driver_name: &str,
		version: u64,
		import_module: &str,
		import_name: &str,
	) -> Option<u64> {
		for shim in self.match_driver(driver_name, version) {
			for hook in &shim.hooks {
				if hook.import_module.eq_ignore_ascii_case(import_module)
					&& hook.import_name.eq_ignore_ascii_case(import_name)
				{
					return Some(hook.hook_address);
				}
			}
		}
		None
	}

	/// Resolves all matching import hooks for a loading driver image.
	pub fn apply_shims_to_module(
		&self,
		driver_name: &str,
		version: u64,
		imports: &[(&str, &str)],
	) -> Vec<(String, String, u64)> {
		let mut resolved = Vec::new();
		for &(module, symbol) in imports {
			if let Some(addr) = self.resolve_hook(driver_name, version, module, symbol) {
				resolved.push((String::from(module), String::from(symbol), addr));
			}
		}
		resolved
	}
}

// ---------------------------------------------------------------------------
// Driver Verifier (ntos/vf)
// ---------------------------------------------------------------------------

/// Classification of a Driver Verifier rule violation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VfViolationKind {
	PoolLeak,
	DoubleFree,
	InvalidFree,
	PoolTagMismatch,
	IrqlNotLessOrEqual,
	IrqlTooHighForPagedPool,
	IrqlInvalidTransition,
	IrpDoubleComplete,
	IrpUnknownComplete,
	IrpCompletedAtInvalidIrql,
	IrpLeaked,
}

/// Recorded Driver Verifier violation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfViolation {
	pub kind: VfViolationKind,
	pub driver_name: String,
	pub address: u64,
	pub expected_irql: Option<u8>,
	pub actual_irql: u8,
	pub detail: String,
}

#[derive(Debug, Clone)]
struct PoolAllocationRecord {
	driver_name: String,
	tag: u32,
	size: usize,
	paged: bool,
	freed: bool,
}

#[derive(Debug, Clone)]
struct IrpTrackRecord {
	driver_name: String,
	major_function: u8,
	completed: bool,
	completion_status: Option<u32>,
}

/// Driver Verifier tracking pool allocations, IRQL levels, and IRP completions.
#[derive(Debug)]
pub struct DriverVerifier {
	current_irql: u8,
	next_pool_addr: u64,
	allocations: BTreeMap<u64, PoolAllocationRecord>,
	irps: BTreeMap<u64, IrpTrackRecord>,
	violations: Vec<VfViolation>,
}

impl Default for DriverVerifier {
	fn default() -> Self {
		Self::new()
	}
}

impl DriverVerifier {
	pub fn new() -> Self {
		Self {
			current_irql: PASSIVE_LEVEL,
			next_pool_addr: 0xFFFF_F800_1000_0000,
			allocations: BTreeMap::new(),
			irps: BTreeMap::new(),
			violations: Vec::new(),
		}
	}

	pub fn current_irql(&self) -> u8 {
		self.current_irql
	}

	pub fn violations(&self) -> &[VfViolation] {
		&self.violations
	}

	/// Raises IRQL, rejecting attempts to lower via `raise_irql`.
	pub fn raise_irql(&mut self, new_irql: u8) -> Result<u8, VfViolation> {
		if new_irql < self.current_irql || new_irql > HIGH_LEVEL {
			let v = VfViolation {
				kind: VfViolationKind::IrqlInvalidTransition,
				driver_name: String::from("ntoskrnl"),
				address: 0,
				expected_irql: Some(self.current_irql),
				actual_irql: new_irql,
				detail: String::from("KeRaiseIrql called with lower or out-of-range IRQL"),
			};
			self.violations.push(v.clone());
			return Err(v);
		}
		let prev = self.current_irql;
		self.current_irql = new_irql;
		Ok(prev)
	}

	/// Lowers IRQL back to a previous level, rejecting attempts to raise via `lower_irql`.
	pub fn lower_irql(&mut self, old_irql: u8) -> Result<(), VfViolation> {
		if old_irql > self.current_irql {
			let v = VfViolation {
				kind: VfViolationKind::IrqlInvalidTransition,
				driver_name: String::from("ntoskrnl"),
				address: 0,
				expected_irql: Some(self.current_irql),
				actual_irql: old_irql,
				detail: String::from("KeLowerIrql called with higher IRQL"),
			};
			self.violations.push(v.clone());
			return Err(v);
		}
		self.current_irql = old_irql;
		Ok(())
	}

	/// Verifies that the current IRQL is `<= max_irql`.
	pub fn verify_irql_max(
		&mut self,
		driver_name: &str,
		max_irql: u8,
		operation: &str,
	) -> Result<(), VfViolation> {
		if self.current_irql > max_irql {
			let v = VfViolation {
				kind: VfViolationKind::IrqlNotLessOrEqual,
				driver_name: String::from(driver_name),
				address: 0,
				expected_irql: Some(max_irql),
				actual_irql: self.current_irql,
				detail: String::from(operation),
			};
			self.violations.push(v.clone());
			return Err(v);
		}
		Ok(())
	}

	/// Verifies IRQL and records a tracked pool allocation.
	///
	/// Paged pool requires `IRQL <= APC_LEVEL`; non-paged pool requires `IRQL <= DISPATCH_LEVEL`.
	pub fn vf_allocate_pool(
		&mut self,
		driver_name: &str,
		tag: u32,
		size: usize,
		paged: bool,
	) -> Result<u64, VfViolation> {
		let max_irql = if paged { APC_LEVEL } else { DISPATCH_LEVEL };
		if self.current_irql > max_irql {
			let v = VfViolation {
				kind: if paged {
					VfViolationKind::IrqlTooHighForPagedPool
				} else {
					VfViolationKind::IrqlNotLessOrEqual
				},
				driver_name: String::from(driver_name),
				address: 0,
				expected_irql: Some(max_irql),
				actual_irql: self.current_irql,
				detail: String::from(if paged {
					"PagedPool allocation above APC_LEVEL"
				} else {
					"NonPagedPool allocation above DISPATCH_LEVEL"
				}),
			};
			self.violations.push(v.clone());
			return Err(v);
		}

		let addr = self.next_pool_addr;
		let stride = ((size.max(16) + 15) & !15) as u64;
		self.next_pool_addr += stride;
		self.allocations.insert(
			addr,
			PoolAllocationRecord {
				driver_name: String::from(driver_name),
				tag,
				size,
				paged,
				freed: false,
			},
		);
		Ok(addr)
	}

	/// Verifies a pool free, catching invalid addresses, double-frees, tag mismatches,
	/// and freeing paged pool above `APC_LEVEL`.
	pub fn vf_free_pool(
		&mut self,
		driver_name: &str,
		address: u64,
		expected_tag: Option<u32>,
	) -> Result<(), VfViolation> {
		let Some(rec) = self.allocations.get_mut(&address) else {
			let v = VfViolation {
				kind: VfViolationKind::InvalidFree,
				driver_name: String::from(driver_name),
				address,
				expected_irql: None,
				actual_irql: self.current_irql,
				detail: String::from("ExFreePool called on unknown address"),
			};
			self.violations.push(v.clone());
			return Err(v);
		};

		if rec.freed {
			let v = VfViolation {
				kind: VfViolationKind::DoubleFree,
				driver_name: String::from(driver_name),
				address,
				expected_irql: None,
				actual_irql: self.current_irql,
				detail: String::from("ExFreePool called on already-freed block"),
			};
			self.violations.push(v.clone());
			return Err(v);
		}

		let max_irql = if rec.paged { APC_LEVEL } else { DISPATCH_LEVEL };
		if self.current_irql > max_irql {
			let v = VfViolation {
				kind: if rec.paged {
					VfViolationKind::IrqlTooHighForPagedPool
				} else {
					VfViolationKind::IrqlNotLessOrEqual
				},
				driver_name: String::from(driver_name),
				address,
				expected_irql: Some(max_irql),
				actual_irql: self.current_irql,
				detail: String::from("ExFreePool called above permitted IRQL"),
			};
			self.violations.push(v.clone());
			return Err(v);
		}

		if let Some(tag) = expected_tag {
			if rec.tag != tag {
				let v = VfViolation {
					kind: VfViolationKind::PoolTagMismatch,
					driver_name: String::from(driver_name),
					address,
					expected_irql: None,
					actual_irql: self.current_irql,
					detail: String::from("ExFreePoolWithTag tag mismatch"),
				};
				self.violations.push(v.clone());
				return Err(v);
			}
		}

		rec.freed = true;
		Ok(())
	}

	/// Checks for leaked pool allocations owned by `driver_name` (or all drivers if `None`).
	pub fn vf_check_leaks(&mut self, driver_name: Option<&str>) -> Vec<VfViolation> {
		let mut leaks = Vec::new();
		for (&addr, rec) in &self.allocations {
			if rec.freed {
				continue;
			}
			if let Some(filter) = driver_name {
				if !rec.driver_name.eq_ignore_ascii_case(filter) {
					continue;
				}
			}
			let v = VfViolation {
				kind: VfViolationKind::PoolLeak,
				driver_name: rec.driver_name.clone(),
				address: addr,
				expected_irql: None,
				actual_irql: self.current_irql,
				detail: alloc::format!("Leaked {} bytes (tag 0x{:08X})", rec.size, rec.tag),
			};
			self.violations.push(v.clone());
			leaks.push(v);
		}
		leaks
	}

	/// Begins tracking an IRP dispatched to `driver_name`.
	pub fn vf_track_irp(&mut self, irp_id: u64, driver_name: &str, major_function: u8) {
		self.irps.insert(
			irp_id,
			IrpTrackRecord {
				driver_name: String::from(driver_name),
				major_function,
				completed: false,
				completion_status: None,
			},
		);
	}

	/// Verifies `IoCompleteRequest`: catches unknown IRPs, double completions,
	/// and completions above `DISPATCH_LEVEL`.
	pub fn vf_complete_irp(&mut self, irp_id: u64, status: u32) -> Result<(), VfViolation> {
		let Some(irp) = self.irps.get_mut(&irp_id) else {
			let v = VfViolation {
				kind: VfViolationKind::IrpUnknownComplete,
				driver_name: String::from("unknown"),
				address: irp_id,
				expected_irql: Some(DISPATCH_LEVEL),
				actual_irql: self.current_irql,
				detail: String::from("IoCompleteRequest called on untracked IRP"),
			};
			self.violations.push(v.clone());
			return Err(v);
		};

		if self.current_irql > DISPATCH_LEVEL {
			let v = VfViolation {
				kind: VfViolationKind::IrpCompletedAtInvalidIrql,
				driver_name: irp.driver_name.clone(),
				address: irp_id,
				expected_irql: Some(DISPATCH_LEVEL),
				actual_irql: self.current_irql,
				detail: String::from("IoCompleteRequest called above DISPATCH_LEVEL"),
			};
			self.violations.push(v.clone());
			return Err(v);
		}

		if irp.completed {
			let v = VfViolation {
				kind: VfViolationKind::IrpDoubleComplete,
				driver_name: irp.driver_name.clone(),
				address: irp_id,
				expected_irql: None,
				actual_irql: self.current_irql,
				detail: alloc::format!(
					"IRP 0x{:X} (MJ 0x{:02X}) completed more than once",
					irp_id,
					irp.major_function
				),
			};
			self.violations.push(v.clone());
			return Err(v);
		}

		irp.completed = true;
		irp.completion_status = Some(status);
		Ok(())
	}

	/// Reports any tracked IRPs that were never completed (for example at driver unload).
	pub fn vf_check_pending_irps(&mut self, driver_name: Option<&str>) -> Vec<VfViolation> {
		let mut pending = Vec::new();
		for (&irp_id, irp) in &self.irps {
			if irp.completed {
				continue;
			}
			if let Some(filter) = driver_name {
				if !irp.driver_name.eq_ignore_ascii_case(filter) {
					continue;
				}
			}
			let v = VfViolation {
				kind: VfViolationKind::IrpLeaked,
				driver_name: irp.driver_name.clone(),
				address: irp_id,
				expected_irql: None,
				actual_irql: self.current_irql,
				detail: alloc::format!("IRP 0x{:X} still pending at unload", irp_id),
			};
			self.violations.push(v.clone());
			pending.push(v);
		}
		pending
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn kse_shim_registration_matching_and_hook_resolution() {
		let mut kse = KseEngine::new();
		let guid = [0x42u8; 16];
		kse.register_shim(KseShim {
			guid,
			name: String::from("LegacyAudioShim"),
			target_driver: String::from("hdaudbus.sys"),
			min_version: Some(0x0006_0001),
			max_version: Some(0x000A_0000),
			hooks: vec![KseShimHook {
				import_module: String::from("ntoskrnl.exe"),
				import_name: String::from("ExAllocatePoolWithTag"),
				hook_address: 0xFFFF_F800_DEAD_BEEF,
			}],
			enabled: true,
		})
		.unwrap();

		assert!(kse.find_by_guid(&guid).is_some());
		assert!(kse.find_by_name("legacyaudioshim").is_some());

		// Matching version resolves hook; out-of-range version does not.
		let hooks = kse.apply_shims_to_module(
			"HDAUDBUS.SYS",
			0x000A_0000,
			&[
				("ntoskrnl.exe", "ExAllocatePoolWithTag"),
				("ntoskrnl.exe", "KeBugCheckEx"),
			],
		);
		assert_eq!(hooks.len(), 1);
		assert_eq!(hooks[0].2, 0xFFFF_F800_DEAD_BEEF);

		assert!(kse
			.resolve_hook("hdaudbus.sys", 0x000B_0000, "ntoskrnl.exe", "ExAllocatePoolWithTag")
			.is_none());

		// Disabling shim suppresses hook resolution.
		kse.set_shim_enabled(&guid, false).unwrap();
		assert!(kse
			.resolve_hook("hdaudbus.sys", 0x000A_0000, "ntoskrnl.exe", "ExAllocatePoolWithTag")
			.is_none());
	}

	#[test]
	fn driver_verifier_detects_pool_leaks_double_free_irql_and_irp_bugs() {
		let mut vf = DriverVerifier::new();

		// Allocate paged pool at PASSIVE_LEVEL, then free twice -> DoubleFree.
		let p1 = vf.vf_allocate_pool("buggy.sys", 0x4755_4244, 256, true).unwrap();
		let p2 = vf.vf_allocate_pool("buggy.sys", 0x4755_4244, 64, false).unwrap();
		vf.vf_free_pool("buggy.sys", p1, Some(0x4755_4244)).unwrap();
		assert_eq!(
			vf.vf_free_pool("buggy.sys", p1, Some(0x4755_4244)).unwrap_err().kind,
			VfViolationKind::DoubleFree
		);

		// Raise to DISPATCH_LEVEL -> paged pool alloc fails with IrqlTooHighForPagedPool.
		let old = vf.raise_irql(DISPATCH_LEVEL).unwrap();
		assert_eq!(old, PASSIVE_LEVEL);
		assert_eq!(
			vf.vf_allocate_pool("buggy.sys", 0x1111, 32, true).unwrap_err().kind,
			VfViolationKind::IrqlTooHighForPagedPool
		);
		// Non-paged pool still succeeds at DISPATCH_LEVEL.
		let p3 = vf.vf_allocate_pool("buggy.sys", 0x2222, 32, false).unwrap();
		vf.vf_free_pool("buggy.sys", p3, Some(0x2222)).unwrap();

		// IRP completion verification.
		vf.vf_track_irp(0x9001, "buggy.sys", 0x03);
		vf.vf_track_irp(0x9002, "buggy.sys", 0x04);
		vf.vf_complete_irp(0x9001, 0).unwrap();
		assert_eq!(
			vf.vf_complete_irp(0x9001, 0).unwrap_err().kind,
			VfViolationKind::IrpDoubleComplete
		);

		// Raise above DISPATCH_LEVEL -> IRP completion rejected.
		let prev_disp = vf.raise_irql(DIRQL_BASE).unwrap();
		assert_eq!(
			vf.vf_complete_irp(0x9002, 0).unwrap_err().kind,
			VfViolationKind::IrpCompletedAtInvalidIrql
		);
		vf.lower_irql(prev_disp).unwrap();
		vf.lower_irql(old).unwrap();

		// Leak checks catch unfreed p2 and uncompleted IRP 0x9002.
		let leaks = vf.vf_check_leaks(Some("buggy.sys"));
		assert_eq!(leaks.len(), 1);
		assert_eq!(leaks[0].address, p2);

		let pending_irps = vf.vf_check_pending_irps(Some("buggy.sys"));
		assert_eq!(pending_irps.len(), 1);
		assert_eq!(pending_irps[0].address, 0x9002);
	}
}
