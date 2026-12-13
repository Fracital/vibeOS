//! NT10 Memory Manager NVS/VAD/MDL, Executive Locks, Server Silos, and Win11 24H2 KUSER_SHARED_DATA
//! (LiberNT `ntos/mm`, `ntos/ex`, `ntos/ps`).
//!
//! Provides:
//! - `VadTree`: sorted B-Tree Virtual Address Descriptor manager (`reserve`, `commit`, `free`, `protect`, `query`).
//! - `Mdl`: Memory Descriptor List (`io_allocate_mdl`, `mm_probe_and_lock_pages`,
//!   `mm_map_locked_pages_specify_cache`, `mm_unlock_pages`).
//! - `ExPushLock`: shared/exclusive atomic push lock.
//! - `ExRundownRef`: atomic rundown protection (`acquire`, `release`, `wait_for_rundown_protection_release`).
//! - `ServerSilo` + `nt_create_user_process`: NT10 silo-scoped process creation.
//! - `KuserSharedData`: Windows 11 24H2 (build 26100) shared kernel/user page layout.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;
use core::sync::atomic::{AtomicUsize, Ordering};

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_ACCESS_VIOLATION, STATUS_CONFLICTING_ADDRESSES,
	STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY, STATUS_NOT_FOUND,
};

pub const PAGE_SIZE: u64 = 4096;
pub const ALLOC_GRANULARITY: u64 = 65536;

/// Virtual memory page protection constants.
pub const PAGE_NOACCESS: u32 = 0x01;
pub const PAGE_READONLY: u32 = 0x02;
pub const PAGE_READWRITE: u32 = 0x04;
pub const PAGE_WRITECOPY: u32 = 0x08;
pub const PAGE_EXECUTE: u32 = 0x10;
pub const PAGE_EXECUTE_READ: u32 = 0x20;
pub const PAGE_EXECUTE_READWRITE: u32 = 0x40;
pub const PAGE_GUARD: u32 = 0x100;

/// Memory state constants for `MemoryBasicInformation`.
pub const MEM_COMMIT: u32 = 0x1000;
pub const MEM_RESERVE: u32 = 0x2000;
pub const MEM_FREE: u32 = 0x10000;

fn align_down(v: u64, align: u64) -> u64 {
	v & !(align - 1)
}

fn align_up(v: u64, align: u64) -> u64 {
	(v.saturating_add(align - 1)) & !(align - 1)
}

// ---------------------------------------------------------------------------
// VadTree (ntos/mm NVS)
// ---------------------------------------------------------------------------

/// Commitment state of a VAD range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadState {
	Reserved,
	Committed,
}

/// Single node inside `VadTree`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VadNode {
	pub start: u64,
	pub size: u64,
	pub allocation_base: u64,
	pub allocation_protect: u32,
	pub state: VadState,
	pub protection: u32,
}

impl VadNode {
	pub fn end(&self) -> u64 {
		self.start.saturating_add(self.size)
	}
}

/// Result of `VadTree::query`, matching `MEMORY_BASIC_INFORMATION`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MemoryBasicInformation {
	pub base_address: u64,
	pub allocation_base: u64,
	pub allocation_protect: u32,
	pub region_size: u64,
	pub state: u32,
	pub protect: u32,
}

/// Balanced/sorted Virtual Address Descriptor tree (`BTreeMap` keyed by region start VA).
#[derive(Debug, Clone)]
pub struct VadTree {
	min_va: u64,
	max_va: u64,
	nodes: BTreeMap<u64, VadNode>,
}

impl Default for VadTree {
	fn default() -> Self {
		Self::new(0x0001_0000, 0x0000_7FFE_FFFF_0000)
	}
}

impl VadTree {
	pub fn new(min_va: u64, max_va: u64) -> Self {
		Self {
			min_va: align_up(min_va, ALLOC_GRANULARITY),
			max_va: align_down(max_va, PAGE_SIZE),
			nodes: BTreeMap::new(),
		}
	}

	pub fn len(&self) -> usize {
		self.nodes.len()
	}

	pub fn is_empty(&self) -> bool {
		self.nodes.is_empty()
	}

	fn overlaps(&self, start: u64, end: u64) -> bool {
		if let Some((_, prev)) = self.nodes.range(..=start).next_back() {
			if prev.end() > start {
				return true;
			}
		}
		if let Some((&next_start, _)) = self.nodes.range(start..).next() {
			if next_start < end {
				return true;
			}
		}
		false
	}

	fn find_free_gap(&self, size: u64) -> Option<u64> {
		let mut cursor = self.min_va;
		for node in self.nodes.values() {
			if cursor.saturating_add(size) <= node.start {
				return Some(cursor);
			}
			cursor = align_up(node.end().max(cursor), ALLOC_GRANULARITY);
		}
		if cursor.saturating_add(size) <= self.max_va {
			Some(cursor)
		} else {
			None
		}
	}

	/// Reserves a virtual address range (at `hint` if provided, otherwise first 64 KiB aligned gap).
	pub fn reserve(&mut self, hint: Option<u64>, size: u64, protection: u32) -> Result<u64, u32> {
		if size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let aligned_size = align_up(size, PAGE_SIZE);
		let start = match hint {
			Some(addr) if addr != 0 => {
				let s = align_down(addr, ALLOC_GRANULARITY);
				let end = s.checked_add(aligned_size).ok_or(STATUS_INVALID_PARAMETER)?;
				if s < self.min_va || end > self.max_va {
					return Err(STATUS_INVALID_PARAMETER);
				}
				if self.overlaps(s, end) {
					return Err(STATUS_CONFLICTING_ADDRESSES);
				}
				s
			}
			_ => self.find_free_gap(aligned_size).ok_or(STATUS_NO_MEMORY)?,
		};

		self.nodes.insert(
			start,
			VadNode {
				start,
				size: aligned_size,
				allocation_base: start,
				allocation_protect: protection,
				state: VadState::Reserved,
				protection,
			},
		);
		Ok(start)
	}

	/// Commits `[base, base + size)`, splitting an enclosing `Reserved` VAD if needed, or
	/// allocating a fresh committed region if `base` is `None`.
	pub fn commit(&mut self, base: Option<u64>, size: u64, protection: u32) -> Result<u64, u32> {
		if size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let aligned_size = align_up(size, PAGE_SIZE);
		let target_start = match base {
			None | Some(0) => {
				let s = self.reserve(None, aligned_size, protection)?;
				if let Some(n) = self.nodes.get_mut(&s) {
					n.state = VadState::Committed;
				}
				return Ok(s);
			}
			Some(addr) => align_down(addr, PAGE_SIZE),
		};
		let target_end = target_start
			.checked_add(aligned_size)
			.ok_or(STATUS_INVALID_PARAMETER)?;

		// Find enclosing node.
		let Some((&node_key, &node)) = self.nodes.range(..=target_start).next_back() else {
			return Err(STATUS_NOT_FOUND);
		};
		if target_end > node.end() {
			return Err(STATUS_CONFLICTING_ADDRESSES);
		}

		self.nodes.remove(&node_key);
		if target_start > node.start {
			self.nodes.insert(
				node.start,
				VadNode {
					start: node.start,
					size: target_start - node.start,
					..node
				},
			);
		}
		self.nodes.insert(
			target_start,
			VadNode {
				start: target_start,
				size: aligned_size,
				allocation_base: node.allocation_base,
				allocation_protect: node.allocation_protect,
				state: VadState::Committed,
				protection,
			},
		);
		if target_end < node.end() {
			self.nodes.insert(
				target_end,
				VadNode {
					start: target_end,
					size: node.end() - target_end,
					..node
				},
			);
		}
		Ok(target_start)
	}

	/// Changes protection on `[base, base + size)`, returning the previous protection.
	pub fn protect(&mut self, base: u64, size: u64, new_protection: u32) -> Result<u32, u32> {
		if size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let target_start = align_down(base, PAGE_SIZE);
		let aligned_size = align_up(size, PAGE_SIZE);
		let target_end = target_start
			.checked_add(aligned_size)
			.ok_or(STATUS_INVALID_PARAMETER)?;

		let Some((&node_key, &node)) = self.nodes.range(..=target_start).next_back() else {
			return Err(STATUS_NOT_FOUND);
		};
		if target_end > node.end() || node.state != VadState::Committed {
			return Err(STATUS_ACCESS_VIOLATION);
		}

		let old_protect = node.protection;
		self.nodes.remove(&node_key);
		if target_start > node.start {
			self.nodes.insert(
				node.start,
				VadNode {
					start: node.start,
					size: target_start - node.start,
					..node
				},
			);
		}
		self.nodes.insert(
			target_start,
			VadNode {
				start: target_start,
				size: aligned_size,
				protection: new_protection,
				..node
			},
		);
		if target_end < node.end() {
			self.nodes.insert(
				target_end,
				VadNode {
					start: target_end,
					size: node.end() - target_end,
					..node
				},
			);
		}
		Ok(old_protect)
	}

	/// Releases all VAD nodes belonging to `allocation_base` (if `size == 0`) or trims `[base, base + size)`.
	pub fn free(&mut self, base: u64, size: u64) -> Result<(), u32> {
		let target_start = align_down(base, PAGE_SIZE);
		if size == 0 {
			let keys: Vec<u64> = self
				.nodes
				.iter()
				.filter(|(_, n)| n.allocation_base == target_start)
				.map(|(&k, _)| k)
				.collect();
			if keys.is_empty() {
				return Err(STATUS_NOT_FOUND);
			}
			for k in keys {
				self.nodes.remove(&k);
			}
			return Ok(());
		}

		let aligned_size = align_up(size, PAGE_SIZE);
		let target_end = target_start
			.checked_add(aligned_size)
			.ok_or(STATUS_INVALID_PARAMETER)?;

		let Some((&node_key, &node)) = self.nodes.range(..=target_start).next_back() else {
			return Err(STATUS_NOT_FOUND);
		};
		if target_end > node.end() {
			return Err(STATUS_INVALID_PARAMETER);
		}

		self.nodes.remove(&node_key);
		if target_start > node.start {
			self.nodes.insert(
				node.start,
				VadNode {
					start: node.start,
					size: target_start - node.start,
					..node
				},
			);
		}
		if target_end < node.end() {
			self.nodes.insert(
				target_end,
				VadNode {
					start: target_end,
					size: node.end() - target_end,
					..node
				},
			);
		}
		Ok(())
	}

	/// Queries virtual memory metadata at `address` (`NtQueryVirtualMemory` BasicInformation).
	pub fn query(&self, address: u64) -> MemoryBasicInformation {
		let page = align_down(address, PAGE_SIZE);
		if let Some((_, node)) = self.nodes.range(..=page).next_back() {
			if page < node.end() {
				return MemoryBasicInformation {
					base_address: node.start,
					allocation_base: node.allocation_base,
					allocation_protect: node.allocation_protect,
					region_size: node.size,
					state: match node.state {
						VadState::Reserved => MEM_RESERVE,
						VadState::Committed => MEM_COMMIT,
					},
					protect: if node.state == VadState::Committed {
						node.protection
					} else {
						0
					},
				};
			}
		}

		let next_start = self
			.nodes
			.range(page..)
			.next()
			.map(|(&s, _)| s)
			.unwrap_or(self.max_va);
		MemoryBasicInformation {
			base_address: page,
			allocation_base: 0,
			allocation_protect: 0,
			region_size: next_start.saturating_sub(page),
			state: MEM_FREE,
			protect: PAGE_NOACCESS,
		}
	}
}

// ---------------------------------------------------------------------------
// MDL (ntos/mm + ntos/io)
// ---------------------------------------------------------------------------

pub const MDL_MAPPED_TO_SYSTEM_VA: u16 = 0x0001;
pub const MDL_PAGES_LOCKED: u16 = 0x0002;
pub const MDL_SOURCE_IS_NONPAGED_POOL: u16 = 0x0004;
pub const MDL_ALLOCATED_FIXED_SIZE: u16 = 0x0008;

/// Cache attribute for `mm_map_locked_pages_specify_cache`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryCachingType {
	MmNonCached,
	MmCached,
	MmWriteCombined,
}

/// Memory Descriptor List (`MDL`) describing physical pages backing a virtual buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mdl {
	pub start_va: u64,
	pub byte_offset: u32,
	pub byte_count: u32,
	pub flags: u16,
	pub pfn_array: Vec<u64>,
	pub mapped_system_va: Option<u64>,
	pub cache_type: Option<MemoryCachingType>,
	pub lock_count: u32,
}

impl Mdl {
	pub fn page_count(&self) -> usize {
		if self.byte_count == 0 {
			return 0;
		}
		let total = (self.byte_offset as u64) + (self.byte_count as u64);
		total.div_ceil(PAGE_SIZE) as usize
	}
}

/// `IoAllocateMdl`: allocates an MDL describing `[va, va + length)`.
pub fn io_allocate_mdl(va: u64, length: u32) -> Result<Mdl, u32> {
	if length == 0 {
		return Err(STATUS_INVALID_PARAMETER);
	}
	let start_va = align_down(va, PAGE_SIZE);
	let byte_offset = (va - start_va) as u32;
	Ok(Mdl {
		start_va,
		byte_offset,
		byte_count: length,
		flags: MDL_ALLOCATED_FIXED_SIZE,
		pfn_array: Vec::new(),
		mapped_system_va: None,
		cache_type: None,
		lock_count: 0,
	})
}

/// `MmProbeAndLockPages`: resolves virtual pages to PFNs via `translate` and pins them.
pub fn mm_probe_and_lock_pages<F>(mdl: &mut Mdl, translate: F) -> Result<(), u32>
where
	F: Fn(u64) -> Option<u64>,
{
	if (mdl.flags & MDL_PAGES_LOCKED) != 0 {
		return Err(STATUS_INVALID_PARAMETER);
	}
	let count = mdl.page_count();
	let mut pfns = Vec::with_capacity(count);
	for i in 0..count {
		let page_va = mdl.start_va + (i as u64) * PAGE_SIZE;
		let pfn = translate(page_va).ok_or(STATUS_ACCESS_VIOLATION)?;
		pfns.push(pfn);
	}
	mdl.pfn_array = pfns;
	mdl.flags |= MDL_PAGES_LOCKED;
	mdl.lock_count += 1;
	Ok(())
}

/// `MmMapLockedPagesSpecifyCache`: maps locked MDL pages into system VA space.
pub fn mm_map_locked_pages_specify_cache(
	mdl: &mut Mdl,
	cache_type: MemoryCachingType,
	system_va_base: u64,
) -> Result<u64, u32> {
	if (mdl.flags & MDL_PAGES_LOCKED) == 0 {
		return Err(STATUS_INVALID_PARAMETER);
	}
	let mapped = align_down(system_va_base, PAGE_SIZE) + (mdl.byte_offset as u64);
	mdl.mapped_system_va = Some(mapped);
	mdl.cache_type = Some(cache_type);
	mdl.flags |= MDL_MAPPED_TO_SYSTEM_VA;
	Ok(mapped)
}

/// `MmUnlockPages`: unmaps any system VA mapping and releases locked pages.
pub fn mm_unlock_pages(mdl: &mut Mdl) -> Result<(), u32> {
	if (mdl.flags & MDL_PAGES_LOCKED) == 0 {
		return Err(STATUS_INVALID_PARAMETER);
	}
	mdl.mapped_system_va = None;
	mdl.cache_type = None;
	mdl.pfn_array.clear();
	mdl.flags &= !(MDL_PAGES_LOCKED | MDL_MAPPED_TO_SYSTEM_VA);
	mdl.lock_count = mdl.lock_count.saturating_sub(1);
	Ok(())
}

// ---------------------------------------------------------------------------
// ExPushLock & ExRundownRef (ntos/ex)
// ---------------------------------------------------------------------------

const PUSH_LOCK_LOCK_BIT: usize = 0x1;
const PUSH_LOCK_SHARE_SHIFT: usize = 4;
const PUSH_LOCK_SHARE_INC: usize = 1 << PUSH_LOCK_SHARE_SHIFT;

/// Executive Push Lock (`EX_PUSH_LOCK`) supporting shared and exclusive ownership.
#[derive(Debug, Default)]
pub struct ExPushLock {
	value: AtomicUsize,
}

impl ExPushLock {
	pub const fn new() -> Self {
		Self {
			value: AtomicUsize::new(0),
		}
	}

	/// Attempts to acquire the push lock exclusively.
	pub fn try_acquire_exclusive(&self) -> bool {
		self.value
			.compare_exchange(0, PUSH_LOCK_LOCK_BIT, Ordering::Acquire, Ordering::Relaxed)
			.is_ok()
	}

	/// Attempts to acquire the push lock in shared mode.
	pub fn try_acquire_shared(&self) -> bool {
		let mut cur = self.value.load(Ordering::Relaxed);
		loop {
			// Exclusive lock held when LOCK_BIT is set and share count is 0.
			let share_count = cur >> PUSH_LOCK_SHARE_SHIFT;
			if (cur & PUSH_LOCK_LOCK_BIT) != 0 && share_count == 0 {
				return false;
			}
			let next = (cur + PUSH_LOCK_SHARE_INC) | PUSH_LOCK_LOCK_BIT;
			match self
				.value
				.compare_exchange_weak(cur, next, Ordering::Acquire, Ordering::Relaxed)
			{
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// Releases an exclusive acquisition.
	pub fn release_exclusive(&self) {
		self.value.store(0, Ordering::Release);
	}

	/// Releases a shared acquisition.
	pub fn release_shared(&self) {
		let mut cur = self.value.load(Ordering::Relaxed);
		loop {
			let share_count = cur >> PUSH_LOCK_SHARE_SHIFT;
			if share_count == 0 {
				return;
			}
			let next = if share_count == 1 {
				0
			} else {
				cur - PUSH_LOCK_SHARE_INC
			};
			match self
				.value
				.compare_exchange_weak(cur, next, Ordering::Release, Ordering::Relaxed)
			{
				Ok(_) => return,
				Err(observed) => cur = observed,
			}
		}
	}

	pub fn is_locked(&self) -> bool {
		(self.value.load(Ordering::Relaxed) & PUSH_LOCK_LOCK_BIT) != 0
	}

	pub fn shared_count(&self) -> usize {
		self.value.load(Ordering::Relaxed) >> PUSH_LOCK_SHARE_SHIFT
	}
}

const RUNDOWN_ACTIVE: usize = 0x1;
const RUNDOWN_COUNT_INC: usize = 0x2;

/// Executive Rundown Protection (`EX_RUNDOWN_REF`).
#[derive(Debug, Default)]
pub struct ExRundownRef {
	count: AtomicUsize,
}

impl ExRundownRef {
	pub const fn new() -> Self {
		Self {
			count: AtomicUsize::new(0),
		}
	}

	/// `ExAcquireRundownProtection`: acquires a reference if rundown has not started.
	pub fn acquire(&self) -> bool {
		let mut cur = self.count.load(Ordering::Relaxed);
		loop {
			if (cur & RUNDOWN_ACTIVE) != 0 {
				return false;
			}
			match self.count.compare_exchange_weak(
				cur,
				cur + RUNDOWN_COUNT_INC,
				Ordering::Acquire,
				Ordering::Relaxed,
			) {
				Ok(_) => return true,
				Err(observed) => cur = observed,
			}
		}
	}

	/// `ExReleaseRundownProtection`: releases a previously acquired reference.
	pub fn release(&self) {
		let mut cur = self.count.load(Ordering::Relaxed);
		loop {
			if cur < RUNDOWN_COUNT_INC {
				return;
			}
			match self.count.compare_exchange_weak(
				cur,
				cur - RUNDOWN_COUNT_INC,
				Ordering::Release,
				Ordering::Relaxed,
			) {
				Ok(_) => return,
				Err(observed) => cur = observed,
			}
		}
	}

	/// `ExWaitForRundownProtectionRelease`: marks rundown active so new `acquire` calls fail.
	/// Returns `true` if all active references have already drained (`active_count == 0`).
	pub fn wait_for_rundown_protection_release(&self) -> bool {
		let prev = self.count.fetch_or(RUNDOWN_ACTIVE, Ordering::AcqRel);
		(prev >> 1) == 0
	}

	/// `ExReInitializeRundownProtection`: resets rundown state for object reuse.
	pub fn reinitialize(&self) {
		self.count.store(0, Ordering::Release);
	}

	pub fn active_count(&self) -> usize {
		self.count.load(Ordering::Relaxed) >> 1
	}

	pub fn is_rundown_active(&self) -> bool {
		(self.count.load(Ordering::Relaxed) & RUNDOWN_ACTIVE) != 0
	}
}

// ---------------------------------------------------------------------------
// ServerSilo + NtCreateUserProcess (ntos/ps)
// ---------------------------------------------------------------------------

/// NT10 Server Silo (`ESILO` / `PS_SILO_CONTEXT`) isolating processes and namespaces.
#[derive(Debug, Clone)]
pub struct ServerSilo {
	pub silo_id: u32,
	pub name: String,
	pub root_directory: String,
	pub system_root: String,
	pub active_processes: Vec<u32>,
	pub terminated: bool,
}

/// Parameters for `nt_create_user_process`.
#[derive(Debug, Clone)]
pub struct UserProcessCreateParams {
	pub image_path: String,
	pub command_line: String,
	pub parent_pid: u32,
	pub silo_id: Option<u32>,
	pub creation_flags: u32,
	pub initial_stack_size: u64,
}

/// Created user process descriptor returned by `nt_create_user_process`.
#[derive(Debug, Clone)]
pub struct UserProcessInfo {
	pub pid: u32,
	pub main_tid: u32,
	pub parent_pid: u32,
	pub silo_id: Option<u32>,
	pub image_path: String,
	pub command_line: String,
	pub peb_address: u64,
	pub teb_address: u64,
	pub stack_base: u64,
	pub vad: VadTree,
}

/// Process and Server Silo manager supporting `nt_create_user_process`.
#[derive(Debug, Default)]
pub struct SiloProcessManager {
	next_silo_id: u32,
	next_pid: u32,
	next_tid: u32,
	silos: BTreeMap<u32, ServerSilo>,
	processes: BTreeMap<u32, UserProcessInfo>,
}

impl SiloProcessManager {
	pub fn new() -> Self {
		Self {
			next_silo_id: 1,
			next_pid: 100,
			next_tid: 104,
			silos: BTreeMap::new(),
			processes: BTreeMap::new(),
		}
	}

	pub fn create_server_silo(
		&mut self,
		name: &str,
		root_directory: &str,
		system_root: &str,
	) -> Result<u32, u32> {
		if name.is_empty() || root_directory.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let silo_id = self.next_silo_id;
		self.next_silo_id += 1;
		self.silos.insert(
			silo_id,
			ServerSilo {
				silo_id,
				name: String::from(name),
				root_directory: String::from(root_directory),
				system_root: String::from(system_root),
				active_processes: Vec::new(),
				terminated: false,
			},
		);
		Ok(silo_id)
	}

	pub fn terminate_server_silo(&mut self, silo_id: u32) -> Result<Vec<u32>, u32> {
		let silo = self.silos.get_mut(&silo_id).ok_or(STATUS_NOT_FOUND)?;
		silo.terminated = true;
		let pids = core::mem::take(&mut silo.active_processes);
		for &pid in &pids {
			self.processes.remove(&pid);
		}
		Ok(pids)
	}

	/// `NtCreateUserProcess`: creates a user process with initialized VAD (PEB, TEB, initial stack)
	/// and optionally attaches it to a `ServerSilo`.
	pub fn nt_create_user_process(
		&mut self,
		params: UserProcessCreateParams,
	) -> Result<(u32, u32), u32> {
		if params.image_path.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if let Some(sid) = params.silo_id {
			let silo = self.silos.get(&sid).ok_or(STATUS_NOT_FOUND)?;
			if silo.terminated {
				return Err(STATUS_ACCESS_DENIED);
			}
		}

		let pid = self.next_pid;
		self.next_pid += 4;
		let tid = self.next_tid;
		self.next_tid += 4;

		let mut vad = VadTree::default();
		let peb_address = vad.commit(None, PAGE_SIZE, PAGE_READWRITE)?;
		let teb_address = vad.commit(None, PAGE_SIZE * 2, PAGE_READWRITE)?;
		let stack_size = params.initial_stack_size.max(ALLOC_GRANULARITY);
		let stack_base = vad.commit(None, stack_size, PAGE_READWRITE)?;

		if let Some(sid) = params.silo_id {
			if let Some(silo) = self.silos.get_mut(&sid) {
				silo.active_processes.push(pid);
			}
		}

		self.processes.insert(
			pid,
			UserProcessInfo {
				pid,
				main_tid: tid,
				parent_pid: params.parent_pid,
				silo_id: params.silo_id,
				image_path: params.image_path,
				command_line: params.command_line,
				peb_address,
				teb_address,
				stack_base,
				vad,
			},
		);

		Ok((pid, tid))
	}

	pub fn silo(&self, silo_id: u32) -> Option<&ServerSilo> {
		self.silos.get(&silo_id)
	}

	pub fn process(&self, pid: u32) -> Option<&UserProcessInfo> {
		self.processes.get(&pid)
	}
}

// ---------------------------------------------------------------------------
// KUSER_SHARED_DATA (Win11 24H2 build 26100 layout)
// ---------------------------------------------------------------------------

/// Fixed user-mode address of `KUSER_SHARED_DATA` on x86 and x64 Windows.
pub const KUSER_SHARED_DATA_VA: u64 = 0x7FFE_0000;
pub const WIN11_24H2_MAJOR: u32 = 10;
pub const WIN11_24H2_MINOR: u32 = 0;
pub const WIN11_24H2_BUILD: u32 = 26100;
pub const NT_PRODUCT_WIN_NT: u32 = 1;

/// `KSYSTEM_TIME` triple used for lock-free user-mode time reads.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[repr(C)]
pub struct KSystemTime {
	pub low_part: u32,
	pub high1_time: i32,
	pub high2_time: i32,
}

impl KSystemTime {
	pub fn from_u64(val: u64) -> Self {
		let hi = (val >> 32) as i32;
		Self {
			low_part: val as u32,
			high1_time: hi,
			high2_time: hi,
		}
	}

	pub fn to_u64(self) -> u64 {
		((self.high1_time as u32 as u64) << 32) | (self.low_part as u64)
	}
}

/// Windows 11 24H2 (build 26100) `KUSER_SHARED_DATA` layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(C)]
pub struct KuserSharedData {
	pub tick_count_low_deprecated: u32,
	pub tick_count_multiplier: u32,
	pub interrupt_time: KSystemTime,
	pub system_time: KSystemTime,
	pub time_zone_bias: KSystemTime,
	pub image_number_low: u16,
	pub image_number_high: u16,
	pub nt_system_root: [u16; 260],
	pub max_stack_trace_depth: u32,
	pub crypto_exponent: u32,
	pub time_zone_id: u32,
	pub large_page_minimum: u32,
	pub ait_sampling_value: u32,
	pub app_compat_flag: u32,
	pub rng_seed_version: u64,
	pub global_validation_runlevel: u32,
	pub time_zone_bias_stamp: i32,
	pub nt_build_number: u32,
	pub nt_product_type: u32,
	pub product_type_is_valid: u8,
	pub reserved0: u8,
	pub native_processor_architecture: u16,
	pub nt_major_version: u32,
	pub nt_minor_version: u32,
	pub processor_features: [u8; 64],
	pub tick_count_quad: u64,
	pub active_processor_count: u32,
	pub unparked_processor_count: u32,
	pub qpc_frequency: i64,
	pub qpc_bypass_enabled: u8,
	pub mitigation_policies: u8,
	pub reserved1: [u8; 6],
	pub shared_data_flags: u32,
	pub suite_mask: u32,
}

impl KuserSharedData {
	/// Constructs a `KuserSharedData` initialized for Windows 11 24H2 (10.0.26100, x64).
	pub fn new_win11_24h2(cpu_count: u32, qpc_frequency: i64) -> Self {
		let mut root = [0u16; 260];
		for (i, ch) in "C:\\Windows".encode_utf16().enumerate() {
			root[i] = ch;
		}
		let mut features = [0u8; 64];
		features[6] = 1; // PF_XMMI_INSTRUCTIONS_AVAILABLE (SSE)
		features[10] = 1; // PF_XMMI64_INSTRUCTIONS_AVAILABLE (SSE2)
		features[12] = 1; // PF_NX_ENABLED
		features[17] = 1; // PF_XSAVE_ENABLED
		features[23] = 1; // PF_FASTFAIL_AVAILABLE
		features[39] = 1; // PF_AVX2_INSTRUCTIONS_AVAILABLE

		Self {
			tick_count_low_deprecated: 0,
			tick_count_multiplier: 0x0FA0_0000, // 15.625 ms in 24-bit fixed point
			interrupt_time: KSystemTime::default(),
			system_time: KSystemTime::default(),
			time_zone_bias: KSystemTime::default(),
			image_number_low: 0x8664,  // IMAGE_FILE_MACHINE_AMD64
			image_number_high: 0x8664, // IMAGE_FILE_MACHINE_AMD64
			nt_system_root: root,
			max_stack_trace_depth: 0,
			crypto_exponent: 0,
			time_zone_id: 0,
			large_page_minimum: 2 * 1024 * 1024,
			ait_sampling_value: 0,
			app_compat_flag: 0,
			rng_seed_version: 1,
			global_validation_runlevel: 0,
			time_zone_bias_stamp: 0,
			nt_build_number: WIN11_24H2_BUILD,
			nt_product_type: NT_PRODUCT_WIN_NT,
			product_type_is_valid: 1,
			reserved0: 0,
			native_processor_architecture: 9, // PROCESSOR_ARCHITECTURE_AMD64
			nt_major_version: WIN11_24H2_MAJOR,
			nt_minor_version: WIN11_24H2_MINOR,
			processor_features: features,
			tick_count_quad: 0,
			active_processor_count: cpu_count.max(1),
			unparked_processor_count: cpu_count.max(1),
			qpc_frequency,
			qpc_bypass_enabled: 0x01,
			mitigation_policies: 0x03, // NX + DEP/CFG
			reserved1: [0u8; 6],
			shared_data_flags: 0x0000_0001, // DbgErrorPortPresent
			suite_mask: 0x0000_0110,        // SingleUserTS
		}
	}

	/// Updates interrupt time, system time, and 64-bit tick count atomically in order.
	pub fn update_time(&mut self, interrupt_time_100ns: u64, system_time_100ns: u64, tick_count: u64) {
		self.interrupt_time = KSystemTime::from_u64(interrupt_time_100ns);
		self.system_time = KSystemTime::from_u64(system_time_100ns);
		self.tick_count_quad = tick_count;
		self.tick_count_low_deprecated = tick_count as u32;
	}

	pub fn system_root_string(&self) -> String {
		let len = self
			.nt_system_root
			.iter()
			.position(|&c| c == 0)
			.unwrap_or(self.nt_system_root.len());
		String::from_utf16_lossy(&self.nt_system_root[..len])
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn vad_tree_reserve_commit_protect_query_and_free() {
		let mut vad = VadTree::default();
		let base = vad.reserve(Some(0x1000_0000), 0x4000, PAGE_READWRITE).unwrap();
		assert_eq!(base, 0x1000_0000);

		let q_res = vad.query(base);
		assert_eq!(q_res.state, MEM_RESERVE);
		assert_eq!(q_res.region_size, 0x4000);

		// Commit middle 2 pages (splits into 3 nodes).
		vad.commit(Some(base + 0x1000), 0x2000, PAGE_READWRITE)
			.unwrap();
		assert_eq!(vad.len(), 3);
		assert_eq!(vad.query(base + 0x1000).state, MEM_COMMIT);
		assert_eq!(vad.query(base + 0x1000).protect, PAGE_READWRITE);

		// Change protection of 1 committed page to PAGE_EXECUTE_READ.
		let old = vad
			.protect(base + 0x1000, 0x1000, PAGE_EXECUTE_READ)
			.unwrap();
		assert_eq!(old, PAGE_READWRITE);
		assert_eq!(vad.query(base + 0x1000).protect, PAGE_EXECUTE_READ);
		assert_eq!(vad.query(base + 0x2000).protect, PAGE_READWRITE);

		// Release whole allocation by allocation_base with size = 0.
		vad.free(base, 0).unwrap();
		assert!(vad.is_empty());
		assert_eq!(vad.query(base).state, MEM_FREE);
	}

	#[test]
	fn mdl_allocate_probe_lock_map_and_unlock() {
		let mut mdl = io_allocate_mdl(0x0040_0123, 5000).unwrap();
		assert_eq!(mdl.start_va, 0x0040_0000);
		assert_eq!(mdl.byte_offset, 0x123);
		assert_eq!(mdl.page_count(), 2);

		mm_probe_and_lock_pages(&mut mdl, |va| Some(0x100 + (va >> 12))).unwrap();
		assert_eq!(mdl.pfn_array.len(), 2);
		assert_ne!(mdl.flags & MDL_PAGES_LOCKED, 0);

		let sys_va = mm_map_locked_pages_specify_cache(
			&mut mdl,
			MemoryCachingType::MmCached,
			0xFFFF_F900_0000_0000,
		)
		.unwrap();
		assert_eq!(sys_va, 0xFFFF_F900_0000_0123);
		assert_ne!(mdl.flags & MDL_MAPPED_TO_SYSTEM_VA, 0);

		mm_unlock_pages(&mut mdl).unwrap();
		assert_eq!(mdl.flags & (MDL_PAGES_LOCKED | MDL_MAPPED_TO_SYSTEM_VA), 0);
		assert!(mdl.pfn_array.is_empty());
	}

	#[test]
	fn ex_push_lock_and_rundown_ref_semantics() {
		let lock = ExPushLock::new();
		assert!(lock.try_acquire_shared());
		assert!(lock.try_acquire_shared());
		assert_eq!(lock.shared_count(), 2);
		assert!(!lock.try_acquire_exclusive());
		lock.release_shared();
		lock.release_shared();
		assert!(!lock.is_locked());

		assert!(lock.try_acquire_exclusive());
		assert!(!lock.try_acquire_shared());
		lock.release_exclusive();
		assert!(!lock.is_locked());

		let rundown = ExRundownRef::new();
		assert!(rundown.acquire());
		assert!(rundown.acquire());
		assert_eq!(rundown.active_count(), 2);
		// Starting rundown blocks new acquires while 2 refs remain active.
		assert!(!rundown.wait_for_rundown_protection_release());
		assert!(!rundown.acquire());
		rundown.release();
		rundown.release();
		assert_eq!(rundown.active_count(), 0);
		assert!(rundown.wait_for_rundown_protection_release());
	}

	#[test]
	fn server_silo_nt_create_user_process_and_kuser_shared_data_26100() {
		let mut mgr = SiloProcessManager::new();
		let silo = mgr
			.create_server_silo("Container-1", "\\Silos\\1", "C:\\Windows")
			.unwrap();
		let (pid, tid) = mgr
			.nt_create_user_process(UserProcessCreateParams {
				image_path: String::from("\\Device\\HarddiskVolume1\\Windows\\System32\\cmd.exe"),
				command_line: String::from("cmd.exe /c echo hi"),
				parent_pid: 4,
				silo_id: Some(silo),
				creation_flags: 0,
				initial_stack_size: 0x20000,
			})
			.unwrap();

		let proc = mgr.process(pid).unwrap();
		assert_eq!(proc.main_tid, tid);
		assert_eq!(proc.silo_id, Some(silo));
		assert_eq!(proc.vad.query(proc.peb_address).state, MEM_COMMIT);
		assert_eq!(proc.vad.query(proc.teb_address).state, MEM_COMMIT);

		let killed = mgr.terminate_server_silo(silo).unwrap();
		assert_eq!(killed, alloc::vec![pid]);
		assert!(mgr.process(pid).is_none());

		let mut kusd = KuserSharedData::new_win11_24h2(8, 10_000_000);
		assert_eq!(kusd.nt_major_version, 10);
		assert_eq!(kusd.nt_minor_version, 0);
		assert_eq!(kusd.nt_build_number, 26100);
		assert_eq!(kusd.active_processor_count, 8);
		assert_eq!(kusd.system_root_string(), "C:\\Windows");
		kusd.update_time(123_456_789, 133_800_000_000_000_000, 42);
		assert_eq!(kusd.interrupt_time.to_u64(), 123_456_789);
		assert_eq!(kusd.tick_count_quad, 42);
	}
}
