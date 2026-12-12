//! Physical Page Frame Number (PFN) Database and Working Set Manager.
//!
//! Manages physical memory frames across NT page lists (`Zeroed`, `Free`,
//! `Standby`, `Modified`, `Active`, `Transition`, `Bad`) with O(1) intrusive
//! list allocation and reclamation, reference and share count tracking,
//! copy-on-write fault resolution, and per-process working set trimming.

use alloc::vec::Vec;

use super::MmError;

/// Lifecycle state of a physical page frame in the NT PFN database.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PfnState {
	/// Zero-filled frame ready for immediate O(1) allocation.
	Zeroed,
	/// Unused frame containing stale data; requires zeroing before user exposure.
	Free,
	/// Clean cached frame no longer mapped in any working set; reclaimable in FIFO order.
	Standby,
	/// Dirty unmapped frame awaiting write-back before moving to `Standby`.
	Modified,
	/// Actively mapped in at least one process working set or kernel mapping.
	Active,
	/// Frame in transition (I/O in progress or pending soft fault).
	Transition,
	/// Defective hardware frame excluded from allocation.
	Bad,
}

/// Metadata for one 4 KiB physical page frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PfnEntry {
	pub pfn: u64,
	pub state: PfnState,
	/// Active reference count (mapped shares plus temporary I/O or MDL locks).
	pub ref_count: u32,
	/// Number of valid page table entries currently referencing this frame.
	pub share_count: u32,
	/// Owning process ID for private frames, or `None` for shared/system frames.
	pub owner_pid: Option<u32>,
	/// Virtual address associated with this frame (for private or prototype mappings).
	pub va: u64,
	/// Backing section ID if this frame belongs to a section object.
	pub section_id: Option<u64>,
	/// Page index inside the backing section.
	pub section_page_index: u64,
	/// True when writes must trigger copy-on-write privatization.
	pub copy_on_write: bool,
	/// True when the frame has been dirtied since last flush.
	pub modified: bool,
	/// True when the frame is pinned (e.g. locked by an MDL or nonpaged kernel use).
	pub pinned: bool,
	prev: Option<usize>,
	next: Option<usize>,
}

impl PfnEntry {
	fn new_zeroed(pfn: usize) -> Self {
		Self {
			pfn: pfn as u64,
			state: PfnState::Zeroed,
			ref_count: 0,
			share_count: 0,
			owner_pid: None,
			va: 0,
			section_id: None,
			section_page_index: 0,
			copy_on_write: false,
			modified: false,
			pinned: false,
			prev: None,
			next: None,
		}
	}
}

/// Intrusive doubly-linked list head/tail over `PfnDatabase::entries`.
#[derive(Debug, Clone, Copy, Default)]
struct PfnList {
	head: Option<usize>,
	tail: Option<usize>,
	len: usize,
}

/// Result of resolving a copy-on-write fault.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CowResult {
	/// Original shared or COW frame.
	pub old_pfn: u64,
	/// Frame now mapped for the faulting process (equal to `old_pfn` on unshared fast path).
	pub new_pfn: u64,
	/// True when a new frame was allocated and page contents must be copied from `old_pfn`.
	pub copied: bool,
}

/// Snapshot of physical page counts by state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PfnStats {
	pub total: usize,
	pub zeroed: usize,
	pub free: usize,
	pub standby: usize,
	pub modified: usize,
	pub active: usize,
	pub transition: usize,
	pub bad: usize,
}

/// Physical Page Frame Number database with O(1) list operations.
#[derive(Debug, Clone)]
pub struct PfnDatabase {
	entries: Vec<PfnEntry>,
	zeroed: PfnList,
	free: PfnList,
	standby: PfnList,
	modified: PfnList,
	active_count: usize,
	transition_count: usize,
	bad_count: usize,
}

impl PfnDatabase {
	/// Creates a PFN database managing `total_pages` physical frames, all initially `Zeroed`.
	pub fn new(total_pages: usize) -> Self {
		let mut db = Self {
			entries: Vec::with_capacity(total_pages),
			zeroed: PfnList::default(),
			free: PfnList::default(),
			standby: PfnList::default(),
			modified: PfnList::default(),
			active_count: 0,
			transition_count: 0,
			bad_count: 0,
		};
		for i in 0..total_pages {
			db.entries.push(PfnEntry::new_zeroed(i));
		}
		for i in 0..total_pages {
			db.push_back_list(PfnState::Zeroed, i);
		}
		db
	}

	/// Total number of managed physical frames.
	pub fn total_pages(&self) -> usize {
		self.entries.len()
	}

	/// Returns an immutable reference to a PFN entry.
	pub fn entry(&self, pfn: u64) -> Option<&PfnEntry> {
		let idx = usize::try_from(pfn).ok()?;
		self.entries.get(idx)
	}

	/// Returns a mutable reference to a PFN entry for metadata updates (such as owner/VA).
	pub fn entry_mut(&mut self, pfn: u64) -> Option<&mut PfnEntry> {
		let idx = usize::try_from(pfn).ok()?;
		self.entries.get_mut(idx)
	}

	/// Returns current frame counts across all PFN states.
	pub fn stats(&self) -> PfnStats {
		PfnStats {
			total: self.entries.len(),
			zeroed: self.zeroed.len,
			free: self.free.len,
			standby: self.standby.len,
			modified: self.modified.len,
			active: self.active_count,
			transition: self.transition_count,
			bad: self.bad_count,
		}
	}

	/// Allocates one active zeroed physical frame in O(1) time.
	///
	/// Checks `Zeroed` first, then `Free` (zeroed on demand), then reclaims the
	/// oldest `Standby` frame in FIFO order.
	pub fn allocate_zeroed_page(&mut self) -> Result<u64, MmError> {
		let idx = self
			.pop_front_list(PfnState::Zeroed)
			.or_else(|| self.pop_front_list(PfnState::Free))
			.or_else(|| self.pop_front_list(PfnState::Standby))
			.ok_or(MmError::NoMemory)?;
		self.activate_fresh(idx);
		Ok(idx as u64)
	}

	/// Allocates one active physical frame in O(1) time, preferring `Free` over `Zeroed`.
	pub fn allocate_free_page(&mut self) -> Result<u64, MmError> {
		let idx = self
			.pop_front_list(PfnState::Free)
			.or_else(|| self.pop_front_list(PfnState::Zeroed))
			.or_else(|| self.pop_front_list(PfnState::Standby))
			.ok_or(MmError::NoMemory)?;
		self.activate_fresh(idx);
		Ok(idx as u64)
	}

	/// Reclaims the oldest frame from the `Standby` list in O(1) time and marks it `Active`.
	pub fn reclaim_standby_page(&mut self) -> Result<u64, MmError> {
		let idx = self
			.pop_front_list(PfnState::Standby)
			.ok_or(MmError::NoMemory)?;
		self.activate_fresh(idx);
		Ok(idx as u64)
	}

	/// Re-activates a `Standby` or `Transition` frame back into `Active` (soft page fault).
	pub fn soft_fault_page(&mut self, pfn: u64) -> Result<(), MmError> {
		let idx = self.check_idx(pfn)?;
		let state = self.entries[idx].state;
		match state {
			PfnState::Standby => {
				self.unlink_from_list(PfnState::Standby, idx);
			}
			PfnState::Transition => {
				self.transition_count = self.transition_count.saturating_sub(1);
			}
			_ => return Err(MmError::InvalidParameter),
		}
		let entry = &mut self.entries[idx];
		entry.state = PfnState::Active;
		entry.share_count = 1;
		entry.ref_count = entry.ref_count.saturating_add(1);
		self.active_count += 1;
		Ok(())
	}

	/// Increments the share and reference counts on an `Active` frame.
	pub fn add_share(&mut self, pfn: u64) -> Result<u32, MmError> {
		let idx = self.check_idx(pfn)?;
		let entry = &mut self.entries[idx];
		if entry.state != PfnState::Active {
			return Err(MmError::InvalidParameter);
		}
		entry.share_count = entry.share_count.checked_add(1).ok_or(MmError::InsufficientResources)?;
		entry.ref_count = entry.ref_count.checked_add(1).ok_or(MmError::InsufficientResources)?;
		Ok(entry.share_count)
	}

	/// Decrements share and reference counts on an `Active` frame.
	///
	/// When `share_count` reaches zero:
	/// - If `ref_count > 0` (pinned/I/O locked), the frame moves to `Transition`.
	/// - Otherwise it moves to `Modified` (if dirty), `Standby` (if section-backed),
	///   or `Free` (if private anonymous).
	pub fn release_share(&mut self, pfn: u64) -> Result<PfnState, MmError> {
		let idx = self.check_idx(pfn)?;
		let entry = &mut self.entries[idx];
		if entry.state != PfnState::Active || entry.share_count == 0 || entry.ref_count == 0 {
			return Err(MmError::InvalidParameter);
		}
		entry.share_count -= 1;
		entry.ref_count -= 1;
		if entry.share_count > 0 {
			return Ok(PfnState::Active);
		}

		self.active_count = self.active_count.saturating_sub(1);
		if entry.ref_count > 0 {
			entry.state = PfnState::Transition;
			self.transition_count += 1;
			return Ok(PfnState::Transition);
		}

		self.retire_unreferenced(idx)
	}

	/// Pins a frame for I/O or MDL access by incrementing `ref_count`.
	pub fn lock_page(&mut self, pfn: u64) -> Result<u32, MmError> {
		let idx = self.check_idx(pfn)?;
		let entry = &mut self.entries[idx];
		if entry.state != PfnState::Active && entry.state != PfnState::Transition {
			return Err(MmError::InvalidParameter);
		}
		entry.ref_count = entry.ref_count.checked_add(1).ok_or(MmError::InsufficientResources)?;
		entry.pinned = true;
		Ok(entry.ref_count)
	}

	/// Releases an I/O or MDL pin on a frame by decrementing `ref_count`.
	pub fn unlock_page(&mut self, pfn: u64) -> Result<u32, MmError> {
		let idx = self.check_idx(pfn)?;
		let entry = &mut self.entries[idx];
		if entry.ref_count == 0 {
			return Err(MmError::InvalidParameter);
		}
		entry.ref_count -= 1;
		let remaining = entry.ref_count;
		if remaining <= entry.share_count {
			entry.pinned = false;
		}
		if remaining == 0 && entry.share_count == 0 {
			if entry.state == PfnState::Transition {
				self.transition_count = self.transition_count.saturating_sub(1);
			} else if entry.state == PfnState::Active {
				self.active_count = self.active_count.saturating_sub(1);
			}
			self.retire_unreferenced(idx)?;
		}
		Ok(remaining)
	}

	/// Marks an `Active` frame as dirty (`modified = true`).
	pub fn mark_modified(&mut self, pfn: u64) -> Result<(), MmError> {
		let idx = self.check_idx(pfn)?;
		if self.entries[idx].state != PfnState::Active {
			return Err(MmError::InvalidParameter);
		}
		self.entries[idx].modified = true;
		Ok(())
	}

	/// Marks a frame as `Bad`, removing it from any free/standby/modified list.
	pub fn mark_bad(&mut self, pfn: u64) -> Result<(), MmError> {
		let idx = self.check_idx(pfn)?;
		let state = self.entries[idx].state;
		match state {
			PfnState::Zeroed | PfnState::Free | PfnState::Standby | PfnState::Modified => {
				self.unlink_from_list(state, idx);
			}
			PfnState::Active => {
				if self.entries[idx].ref_count > 0 {
					return Err(MmError::InvalidParameter);
				}
				self.active_count = self.active_count.saturating_sub(1);
			}
			PfnState::Transition => {
				if self.entries[idx].ref_count > 0 {
					return Err(MmError::InvalidParameter);
				}
				self.transition_count = self.transition_count.saturating_sub(1);
			}
			PfnState::Bad => return Ok(()),
		}
		let entry = &mut self.entries[idx];
		entry.state = PfnState::Bad;
		entry.owner_pid = None;
		entry.section_id = None;
		self.bad_count += 1;
		Ok(())
	}

	/// Flushes up to `max_pages` from the `Modified` list to the `Standby` list,
	/// clearing their dirty bits (simulating the NT Modified Page Writer).
	pub fn flush_modified_to_standby(&mut self, max_pages: usize) -> usize {
		let mut flushed = 0;
		while flushed < max_pages {
			let Some(idx) = self.pop_front_list(PfnState::Modified) else {
				break;
			};
			self.entries[idx].modified = false;
			self.push_back_list(PfnState::Standby, idx);
			flushed += 1;
		}
		flushed
	}

	/// Zeroes up to `max_pages` from the `Free` list and moves them to `Zeroed`
	/// (simulating the NT Zero Page Thread).
	pub fn zero_free_pages(&mut self, max_pages: usize) -> usize {
		let mut zeroed = 0;
		while zeroed < max_pages {
			let Some(idx) = self.pop_front_list(PfnState::Free) else {
				break;
			};
			self.push_back_list(PfnState::Zeroed, idx);
			zeroed += 1;
		}
		zeroed
	}

	/// Resolves a copy-on-write fault on `old_pfn` for `(faulting_pid, va)`.
	///
	/// If the frame is exclusively owned (`share_count == 1`, `ref_count == 1`,
	/// and not section-backed), converts it in place without copying. Otherwise
	/// allocates a fresh physical frame, transfers ownership, and decrements the
	/// share count on `old_pfn`.
	pub fn resolve_cow_fault(
		&mut self,
		old_pfn: u64,
		faulting_pid: u32,
		va: u64,
	) -> Result<CowResult, MmError> {
		let idx = self.check_idx(old_pfn)?;
		let entry = &self.entries[idx];
		if entry.state != PfnState::Active {
			return Err(MmError::CowNotAllowed);
		}
		if !entry.copy_on_write && entry.share_count <= 1 {
			return Err(MmError::CowNotAllowed);
		}

		// Exclusive private frame fast path: no copy needed.
		if entry.share_count == 1 && entry.ref_count == 1 && entry.section_id.is_none() {
			let e = &mut self.entries[idx];
			e.copy_on_write = false;
			e.modified = true;
			e.owner_pid = Some(faulting_pid);
			e.va = va;
			return Ok(CowResult {
				old_pfn,
				new_pfn: old_pfn,
				copied: false,
			});
		}

		// Shared or section-backed path: allocate a private copy.
		let new_pfn = self.allocate_zeroed_page()?;
		let new_idx = new_pfn as usize;
		let new_entry = &mut self.entries[new_idx];
		new_entry.owner_pid = Some(faulting_pid);
		new_entry.va = va;
		new_entry.section_id = None;
		new_entry.section_page_index = 0;
		new_entry.copy_on_write = false;
		new_entry.modified = true;

		let _ = self.release_share(old_pfn)?;
		Ok(CowResult {
			old_pfn,
			new_pfn,
			copied: true,
		})
	}

	fn check_idx(&self, pfn: u64) -> Result<usize, MmError> {
		let idx = usize::try_from(pfn).map_err(|_| MmError::InvalidParameter)?;
		if idx < self.entries.len() {
			Ok(idx)
		} else {
			Err(MmError::InvalidParameter)
		}
	}

	fn activate_fresh(&mut self, idx: usize) {
		let entry = &mut self.entries[idx];
		entry.state = PfnState::Active;
		entry.ref_count = 1;
		entry.share_count = 1;
		entry.owner_pid = None;
		entry.va = 0;
		entry.section_id = None;
		entry.section_page_index = 0;
		entry.copy_on_write = false;
		entry.modified = false;
		entry.pinned = false;
		self.active_count += 1;
	}

	fn retire_unreferenced(&mut self, idx: usize) -> Result<PfnState, MmError> {
		let entry = &mut self.entries[idx];
		let target = if entry.modified {
			PfnState::Modified
		} else if entry.section_id.is_some() {
			PfnState::Standby
		} else {
			entry.owner_pid = None;
			entry.va = 0;
			entry.copy_on_write = false;
			PfnState::Free
		};
		self.push_back_list(target, idx);
		Ok(target)
	}

	fn list_mut(&mut self, state: PfnState) -> &mut PfnList {
		match state {
			PfnState::Zeroed => &mut self.zeroed,
			PfnState::Free => &mut self.free,
			PfnState::Standby => &mut self.standby,
			PfnState::Modified => &mut self.modified,
			_ => unreachable!("non-list PfnState"),
		}
	}

	fn push_back_list(&mut self, state: PfnState, idx: usize) {
		let old_tail = self.list_mut(state).tail;
		self.entries[idx].state = state;
		self.entries[idx].prev = old_tail;
		self.entries[idx].next = None;

		if let Some(t) = old_tail {
			self.entries[t].next = Some(idx);
		} else {
			self.list_mut(state).head = Some(idx);
		}
		let list = self.list_mut(state);
		list.tail = Some(idx);
		list.len += 1;
	}

	fn pop_front_list(&mut self, state: PfnState) -> Option<usize> {
		let head = self.list_mut(state).head?;
		let next = self.entries[head].next;
		if let Some(n) = next {
			self.entries[n].prev = None;
		} else {
			self.list_mut(state).tail = None;
		}
		let list = self.list_mut(state);
		list.head = next;
		list.len = list.len.saturating_sub(1);

		self.entries[head].prev = None;
		self.entries[head].next = None;
		Some(head)
	}

	fn unlink_from_list(&mut self, state: PfnState, idx: usize) {
		let prev = self.entries[idx].prev;
		let next = self.entries[idx].next;
		if let Some(p) = prev {
			self.entries[p].next = next;
		} else {
			self.list_mut(state).head = next;
		}
		if let Some(n) = next {
			self.entries[n].prev = prev;
		} else {
			self.list_mut(state).tail = prev;
		}
		self.list_mut(state).len = self.list_mut(state).len.saturating_sub(1);
		self.entries[idx].prev = None;
		self.entries[idx].next = None;
	}
}

/// One resident mapping entry tracked by a process's working set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkingSetEntry {
	pub va: u64,
	pub pfn: u64,
	pub accessed: bool,
	pub locked: bool,
}

/// Per-process Working Set List with clock-hand (second-chance) trim policy.
#[derive(Debug, Clone)]
pub struct WorkingSetList {
	pub pid: u32,
	pub min_pages: usize,
	pub max_pages: usize,
	entries: Vec<WorkingSetEntry>,
	clock_hand: usize,
}

impl WorkingSetList {
	/// Creates a working set list with `[min_pages, max_pages]` bounds.
	pub fn new(pid: u32, min_pages: usize, max_pages: usize) -> Result<Self, MmError> {
		if max_pages == 0 || min_pages > max_pages {
			return Err(MmError::InvalidParameter);
		}
		Ok(Self {
			pid,
			min_pages,
			max_pages,
			entries: Vec::new(),
			clock_hand: 0,
		})
	}

	/// Current number of resident pages in the working set.
	pub fn len(&self) -> usize {
		self.entries.len()
	}

	/// Returns true when the working set has no resident pages.
	pub fn is_empty(&self) -> bool {
		self.entries.is_empty()
	}

	/// Inserts or updates a resident `(va, pfn)` mapping in the working set.
	pub fn insert(&mut self, va: u64, pfn: u64, locked: bool) {
		if let Some(existing) = self.entries.iter_mut().find(|e| e.va == va) {
			existing.pfn = pfn;
			existing.accessed = true;
			existing.locked = locked;
			return;
		}
		self.entries.push(WorkingSetEntry {
			va,
			pfn,
			accessed: true,
			locked,
		});
	}

	/// Marks `va` as recently accessed (sets the hardware A-bit equivalent).
	pub fn touch(&mut self, va: u64) -> bool {
		if let Some(e) = self.entries.iter_mut().find(|e| e.va == va) {
			e.accessed = true;
			true
		} else {
			false
		}
	}

	/// Removes `va` from the working set and returns its PFN if present.
	pub fn remove(&mut self, va: u64) -> Option<u64> {
		let pos = self.entries.iter().position(|e| e.va == va)?;
		let removed = self.entries.swap_remove(pos);
		if self.clock_hand >= self.entries.len() && !self.entries.is_empty() {
			self.clock_hand = 0;
		}
		Some(removed.pfn)
	}

	/// Trims the working set down toward `target_pages`, respecting `min_pages`
	/// and skipping locked entries. Returns evicted `(va, pfn)` pairs.
	pub fn trim(&mut self, target_pages: usize, pfn_db: &mut PfnDatabase) -> Vec<(u64, u64)> {
		let floor = target_pages.max(self.min_pages);
		let mut evicted = Vec::new();
		if self.entries.len() <= floor {
			return evicted;
		}

		// Two full clock sweeps suffice to clear accessed bits and evict cold unlocked pages.
		let max_steps = self.entries.len().saturating_mul(3).max(1);
		let mut steps = 0;
		while self.entries.len() > floor && steps < max_steps {
			steps += 1;
			if self.clock_hand >= self.entries.len() {
				self.clock_hand = 0;
			}
			let entry = self.entries[self.clock_hand];
			if entry.locked {
				self.clock_hand += 1;
				continue;
			}
			if entry.accessed {
				self.entries[self.clock_hand].accessed = false;
				self.clock_hand += 1;
				continue;
			}
			let victim = self.entries.swap_remove(self.clock_hand);
			let _ = pfn_db.release_share(victim.pfn);
			evicted.push((victim.va, victim.pfn));
		}
		evicted
	}

	/// Trims the working set if it currently exceeds `max_pages`.
	pub fn trim_if_over_max(&mut self, pfn_db: &mut PfnDatabase) -> Vec<(u64, u64)> {
		if self.entries.len() > self.max_pages {
			self.trim(self.max_pages, pfn_db)
		} else {
			Vec::new()
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn pfn_o1_alloc_standby_reclaim_modified_flush_and_zero_thread() {
		let mut db = PfnDatabase::new(4);
		assert_eq!(db.stats().zeroed, 4);

		let p0 = db.allocate_zeroed_page().unwrap();
		let p1 = db.allocate_zeroed_page().unwrap();
		let p2 = db.allocate_zeroed_page().unwrap();
		let p3 = db.allocate_zeroed_page().unwrap();
		assert_eq!(db.stats().active, 4);
		assert_eq!(db.allocate_zeroed_page(), Err(MmError::NoMemory));

		// Make p0 section-backed clean -> Standby on release.
		db.entry_mut(p0).unwrap().section_id = Some(1);
		assert_eq!(db.release_share(p0).unwrap(), PfnState::Standby);

		// Make p1 dirty -> Modified on release.
		db.mark_modified(p1).unwrap();
		assert_eq!(db.release_share(p1).unwrap(), PfnState::Modified);

		// p2 is private clean -> Free on release.
		assert_eq!(db.release_share(p2).unwrap(), PfnState::Free);
		assert_eq!(db.zero_free_pages(1), 1);
		assert_eq!(db.stats().zeroed, 1);

		// Reclaim Standby directly in O(1).
		let reclaimed = db.reclaim_standby_page().unwrap();
		assert_eq!(reclaimed, p0);
		assert_eq!(db.stats().standby, 0);

		// Flush Modified -> Standby, then soft-fault it back to Active.
		assert_eq!(db.flush_modified_to_standby(4), 1);
		assert_eq!(db.stats().modified, 0);
		assert_eq!(db.stats().standby, 1);
		db.soft_fault_page(p1).unwrap();
		assert_eq!(db.entry(p1).unwrap().state, PfnState::Active);

		// Release p3, mark bad.
		assert_eq!(db.release_share(p3).unwrap(), PfnState::Free);
		db.mark_bad(p3).unwrap();
		assert_eq!(db.entry(p3).unwrap().state, PfnState::Bad);
		assert_eq!(db.stats().bad, 1);
	}

	#[test]
	fn cow_fault_splits_shared_page_and_fast_paths_exclusive_page() {
		let mut db = PfnDatabase::new(8);
		let shared = db.allocate_zeroed_page().unwrap();
		db.entry_mut(shared).unwrap().copy_on_write = true;
		db.add_share(shared).unwrap();
		assert_eq!(db.entry(shared).unwrap().share_count, 2);

		// First writer gets a fresh copy; old page drops to share_count 1.
		let res1 = db.resolve_cow_fault(shared, 100, 0x10000).unwrap();
		assert!(res1.copied);
		assert_ne!(res1.new_pfn, shared);
		assert_eq!(db.entry(shared).unwrap().share_count, 1);
		assert_eq!(db.entry(res1.new_pfn).unwrap().owner_pid, Some(100));

		// Second writer on the now-exclusive private frame takes the in-place fast path.
		let res2 = db.resolve_cow_fault(shared, 200, 0x10000).unwrap();
		assert!(!res2.copied);
		assert_eq!(res2.new_pfn, shared);
		assert!(!db.entry(shared).unwrap().copy_on_write);
		assert!(db.entry(shared).unwrap().modified);
	}

	#[test]
	fn working_set_trims_to_max_and_respects_min_and_locks() {
		let mut db = PfnDatabase::new(16);
		let mut ws = WorkingSetList::new(42, 2, 4).unwrap();

		for i in 0..6u64 {
			let pfn = db.allocate_zeroed_page().unwrap();
			db.entry_mut(pfn).unwrap().section_id = Some(9);
			ws.insert(0x10000 + i * 0x1000, pfn, i == 0);
		}
		assert_eq!(ws.len(), 6);

		// Over max (4): trims 2 pages down to 4.
		let evicted = ws.trim_if_over_max(&mut db);
		assert_eq!(evicted.len(), 2);
		assert_eq!(ws.len(), 4);
		assert_eq!(db.stats().standby, 2);

		// Attempt to trim below min_pages (2): stops at 2, never evicts locked page 0.
		let evicted2 = ws.trim(0, &mut db);
		assert_eq!(evicted2.len(), 2);
		assert_eq!(ws.len(), 2);
		assert!(evicted.iter().chain(evicted2.iter()).all(|&(va, _)| va != 0x10000));
	}
}
