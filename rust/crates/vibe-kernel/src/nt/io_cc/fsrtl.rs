//! NT Filesystem Runtime Library (`FsRtl*`):
//! - `FileLock` (`fsrtl_process_file_lock`, read/write conflict checks, queued waiters)
//! - `LargeMcb` (`fsrtl_initialize_large_mcb`, VBN -> LBN extent coalescing & hole tracking)
//! - `fsrtl_is_name_in_expression` (NT DOS/Win32 wildcard matching)

use alloc::collections::VecDeque;
use alloc::vec;
use alloc::vec::Vec;

use super::super::status::{STATUS_PENDING, STATUS_SUCCESS};
use super::irp::FileObjectId;

/// Byte-range lock could not be granted immediately due to a conflicting lock.
pub const STATUS_LOCK_NOT_GRANTED: u32 = 0xc000_0055;
/// Read or write conflicts with an active byte-range lock.
pub const STATUS_FILE_LOCK_CONFLICT: u32 = 0xc000_0054;
/// Unlock requested for a byte range that is not currently locked by the caller.
pub const STATUS_RANGE_NOT_LOCKED: u32 = 0xc000_007e;

/// NT DOS wildcard characters.
pub const DOS_STAR: char = '<';
pub const DOS_QM: char = '>';
pub const DOS_DOT: char = '"';

// ============================================================================
// FsRtl Byte-Range File Locks
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ByteRangeLock {
	pub starting_byte: u64,
	pub length: u64,
	pub key: u32,
	pub file_object: FileObjectId,
	pub process_id: u32,
	pub exclusive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitingFileLock {
	pub waiter_id: u64,
	pub lock: ByteRangeLock,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileLockRequest {
	Lock {
		byte_offset: u64,
		length: u64,
		key: u32,
		file_object: FileObjectId,
		process_id: u32,
		exclusive: bool,
		fail_immediately: bool,
		waiter_id: u64,
	},
	UnlockSingle {
		byte_offset: u64,
		length: u64,
		key: u32,
		file_object: FileObjectId,
		process_id: u32,
	},
	UnlockAll {
		file_object: FileObjectId,
		process_id: u32,
	},
	UnlockAllByKey {
		file_object: FileObjectId,
		process_id: u32,
		key: u32,
	},
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileLockResult {
	pub status: u32,
	/// Waiter IDs that were unblocked and granted as a result of an unlock operation.
	pub granted_waiters: Vec<u64>,
}

#[derive(Debug, Default)]
pub struct FileLock {
	locks: Vec<ByteRangeLock>,
	waiters: VecDeque<WaitingFileLock>,
}

fn ranges_overlap(a_start: u64, a_len: u64, b_start: u64, b_len: u64) -> bool {
	if a_len == 0 || b_len == 0 {
		return false;
	}
	let a_s = a_start as u128;
	let a_e = a_s + (a_len as u128);
	let b_s = b_start as u128;
	let b_e = b_s + (b_len as u128);
	a_s < b_e && b_s < a_e
}

impl FileLock {
	pub fn new() -> Self {
		Self::default()
	}

	pub fn active_locks(&self) -> &[ByteRangeLock] {
		&self.locks
	}

	pub fn waiting_count(&self) -> usize {
		self.waiters.len()
	}

	fn has_lock_conflict(&self, candidate: &ByteRangeLock) -> bool {
		if candidate.length == 0 {
			return false;
		}
		for existing in &self.locks {
			if !ranges_overlap(
				candidate.starting_byte,
				candidate.length,
				existing.starting_byte,
				existing.length,
			) {
				continue;
			}
			// Exclusive conflicts with everything; shared conflicts with exclusive.
			if candidate.exclusive || existing.exclusive {
				return true;
			}
		}
		false
	}

	/// Processes a lock or unlock request, matching `FsRtlProcessFileLock`.
	pub fn fsrtl_process_file_lock(&mut self, req: FileLockRequest) -> FileLockResult {
		match req {
			FileLockRequest::Lock {
				byte_offset,
				length,
				key,
				file_object,
				process_id,
				exclusive,
				fail_immediately,
				waiter_id,
			} => {
				let candidate = ByteRangeLock {
					starting_byte: byte_offset,
					length,
					key,
					file_object,
					process_id,
					exclusive,
				};
				if !self.has_lock_conflict(&candidate) {
					self.locks.push(candidate);
					FileLockResult {
						status: STATUS_SUCCESS,
						granted_waiters: Vec::new(),
					}
				} else if fail_immediately {
					FileLockResult {
						status: STATUS_LOCK_NOT_GRANTED,
						granted_waiters: Vec::new(),
					}
				} else {
					self.waiters.push_back(WaitingFileLock {
						waiter_id,
						lock: candidate,
					});
					FileLockResult {
						status: STATUS_PENDING,
						granted_waiters: Vec::new(),
					}
				}
			}
			FileLockRequest::UnlockSingle {
				byte_offset,
				length,
				key,
				file_object,
				process_id,
			} => {
				let pos = self.locks.iter().position(|l| {
					l.starting_byte == byte_offset
						&& l.length == length
						&& l.key == key
						&& l.file_object == file_object
						&& l.process_id == process_id
				});
				let Some(idx) = pos else {
					return FileLockResult {
						status: STATUS_RANGE_NOT_LOCKED,
						granted_waiters: Vec::new(),
					};
				};
				self.locks.remove(idx);
				let granted = self.grant_eligible_waiters();
				FileLockResult {
					status: STATUS_SUCCESS,
					granted_waiters: granted,
				}
			}
			FileLockRequest::UnlockAll {
				file_object,
				process_id,
			} => {
				let granted = self.unlock_all(file_object, process_id);
				FileLockResult {
					status: STATUS_SUCCESS,
					granted_waiters: granted,
				}
			}
			FileLockRequest::UnlockAllByKey {
				file_object,
				process_id,
				key,
			} => {
				self.locks.retain(|l| {
					!(l.file_object == file_object && l.process_id == process_id && l.key == key)
				});
				let granted = self.grant_eligible_waiters();
				FileLockResult {
					status: STATUS_SUCCESS,
					granted_waiters: granted,
				}
			}
		}
	}

	/// Releases every lock owned by `(file_object, process_id)` and grants newly unblocked waiters.
	pub fn unlock_all(&mut self, file_object: FileObjectId, process_id: u32) -> Vec<u64> {
		self.locks
			.retain(|l| !(l.file_object == file_object && l.process_id == process_id));
		self.grant_eligible_waiters()
	}

	/// Removes a queued waiter (for example when its IRP is cancelled).
	pub fn cancel_waiter(&mut self, waiter_id: u64) -> bool {
		if let Some(idx) = self.waiters.iter().position(|w| w.waiter_id == waiter_id) {
			self.waiters.remove(idx);
			true
		} else {
			false
		}
	}

	fn grant_eligible_waiters(&mut self) -> Vec<u64> {
		let mut granted = Vec::new();
		let mut remaining = VecDeque::with_capacity(self.waiters.len());
		while let Some(waiter) = self.waiters.pop_front() {
			if !self.has_lock_conflict(&waiter.lock) {
				granted.push(waiter.waiter_id);
				self.locks.push(waiter.lock);
			} else {
				remaining.push_back(waiter);
			}
		}
		self.waiters = remaining;
		granted
	}

	/// Checks whether a read of `[offset, offset + length)` is permitted.
	/// Blocked only by an overlapping exclusive lock owned by a different `(file_object, process_id, key)`.
	pub fn check_lock_for_read_access(
		&self,
		offset: u64,
		length: u64,
		key: u32,
		file_object: FileObjectId,
		process_id: u32,
	) -> bool {
		if length == 0 {
			return true;
		}
		for lock in &self.locks {
			if !lock.exclusive {
				continue;
			}
			if !ranges_overlap(offset, length, lock.starting_byte, lock.length) {
				continue;
			}
			let same_owner = lock.file_object == file_object
				&& lock.process_id == process_id
				&& lock.key == key;
			if !same_owner {
				return false;
			}
		}
		true
	}

	/// Checks whether a write of `[offset, offset + length)` is permitted.
	/// Blocked by any overlapping shared lock, or any overlapping exclusive lock owned by a different
	/// `(file_object, process_id, key)`.
	pub fn check_lock_for_write_access(
		&self,
		offset: u64,
		length: u64,
		key: u32,
		file_object: FileObjectId,
		process_id: u32,
	) -> bool {
		if length == 0 {
			return true;
		}
		for lock in &self.locks {
			if !ranges_overlap(offset, length, lock.starting_byte, lock.length) {
				continue;
			}
			if !lock.exclusive {
				return false;
			}
			let same_owner = lock.file_object == file_object
				&& lock.process_id == process_id
				&& lock.key == key;
			if !same_owner {
				return false;
			}
		}
		true
	}
}

// ============================================================================
// FsRtl Large Map Control Block (LargeMcb)
// ============================================================================

/// A single VBN -> LBN mapping run (`lbn == None` denotes a sparse hole).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McbEntry {
	pub vbn: u64,
	pub lbn: Option<u64>,
	pub sector_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McbLookupResult {
	pub lbn: Option<u64>,
	pub sector_count_from_lbn: u64,
	pub starting_lbn: Option<u64>,
	pub sector_count_from_starting_lbn: u64,
	pub index: usize,
}

/// Maps Virtual Block Numbers (VBN) to Logical Block Numbers (LBN) with automatic
/// contiguous extent coalescing and sparse hole tracking.
#[derive(Debug, Clone, Default)]
pub struct LargeMcb {
	runs: Vec<McbEntry>,
}

pub fn fsrtl_initialize_large_mcb() -> LargeMcb {
	LargeMcb::new()
}

impl LargeMcb {
	pub fn new() -> Self {
		Self::default()
	}

	pub fn number_of_runs(&self) -> usize {
		self.runs.len()
	}

	fn total_vbn(&self) -> u64 {
		self.runs
			.last()
			.map(|r| r.vbn.saturating_add(r.sector_count))
			.unwrap_or(0)
	}

	/// Adds or overwrites the mapping `[vbn, vbn + sector_count) -> [lbn, lbn + sector_count)`.
	pub fn add_mcb_entry(&mut self, vbn: u64, lbn: u64, sector_count: u64) -> bool {
		if sector_count == 0 {
			return false;
		}
		if vbn.checked_add(sector_count).is_none() || lbn.checked_add(sector_count).is_none() {
			return false;
		}
		self.replace_range(vbn, sector_count, Some(lbn));
		true
	}

	/// Replaces `[vbn, vbn + sector_count)` with a hole, trimming trailing holes.
	pub fn remove_mcb_entry(&mut self, vbn: u64, sector_count: u64) {
		if sector_count == 0 || self.runs.is_empty() {
			return;
		}
		if vbn >= self.total_vbn() {
			return;
		}
		let clamped_count = sector_count.min(self.total_vbn() - vbn);
		self.replace_range(vbn, clamped_count, None);
	}

	/// Truncates the MCB so no entries exist at or beyond `vbn`.
	pub fn truncate_mcb(&mut self, vbn: u64) {
		let total = self.total_vbn();
		if vbn < total {
			self.remove_mcb_entry(vbn, total - vbn);
		}
	}

	fn replace_range(&mut self, req_start: u64, req_count: u64, new_lbn: Option<u64>) {
		let req_end = req_start + req_count;
		let current_end = self.total_vbn();
		let mut out: Vec<McbEntry> = Vec::with_capacity(self.runs.len() + 3);
		let mut inserted = false;

		for run in &self.runs {
			let run_start = run.vbn;
			let run_end = run.vbn + run.sector_count;

			if run_end <= req_start {
				out.push(*run);
				continue;
			}
			if run_start >= req_end {
				if !inserted {
					out.push(McbEntry {
						vbn: req_start,
						lbn: new_lbn,
						sector_count: req_count,
					});
					inserted = true;
				}
				out.push(*run);
				continue;
			}

			// Left prefix before req_start.
			if run_start < req_start {
				out.push(McbEntry {
					vbn: run_start,
					lbn: run.lbn,
					sector_count: req_start - run_start,
				});
			}

			if !inserted {
				out.push(McbEntry {
					vbn: req_start,
					lbn: new_lbn,
					sector_count: req_count,
				});
				inserted = true;
			}

			// Right suffix after req_end.
			if run_end > req_end {
				let offset = req_end - run_start;
				out.push(McbEntry {
					vbn: req_end,
					lbn: run.lbn.map(|l| l + offset),
					sector_count: run_end - req_end,
				});
			}
		}

		if !inserted {
			if req_start > current_end && new_lbn.is_some() {
				out.push(McbEntry {
					vbn: current_end,
					lbn: None,
					sector_count: req_start - current_end,
				});
			}
			if new_lbn.is_some() {
				out.push(McbEntry {
					vbn: req_start,
					lbn: new_lbn,
					sector_count: req_count,
				});
			}
		}

		// Coalesce adjacent contiguous extents and adjacent holes.
		let mut merged: Vec<McbEntry> = Vec::with_capacity(out.len());
		for entry in out {
			if entry.sector_count == 0 {
				continue;
			}
			if let Some(prev) = merged.last_mut() {
				let contiguous = match (prev.lbn, entry.lbn) {
					(None, None) => true,
					(Some(pl), Some(el)) => pl.checked_add(prev.sector_count) == Some(el),
					_ => false,
				};
				if contiguous && prev.vbn + prev.sector_count == entry.vbn {
					prev.sector_count += entry.sector_count;
					continue;
				}
			}
			merged.push(entry);
		}

		// Trim trailing holes.
		while matches!(merged.last(), Some(e) if e.lbn.is_none()) {
			merged.pop();
		}

		self.runs = merged;
	}

	/// Looks up the LBN mapping for `vbn` using binary search.
	pub fn lookup_mcb_entry(&self, vbn: u64) -> Option<McbLookupResult> {
		if self.runs.is_empty() {
			return None;
		}
		let idx = match self.runs.binary_search_by(|r| {
			if vbn < r.vbn {
				core::cmp::Ordering::Greater
			} else if vbn >= r.vbn + r.sector_count {
				core::cmp::Ordering::Less
			} else {
				core::cmp::Ordering::Equal
			}
		}) {
			Ok(i) => i,
			Err(_) => return None,
		};

		let run = self.runs[idx];
		let delta = vbn - run.vbn;
		let lbn = run.lbn.map(|base| base + delta);
		Some(McbLookupResult {
			lbn,
			sector_count_from_lbn: run.sector_count - delta,
			starting_lbn: run.lbn,
			sector_count_from_starting_lbn: run.sector_count,
			index: idx,
		})
	}

	/// Returns the run at `run_index` for enumeration (`FsRtlGetNextLargeMcbEntry`).
	pub fn get_next_mcb_entry(&self, run_index: usize) -> Option<McbEntry> {
		self.runs.get(run_index).copied()
	}
}

// ============================================================================
// FsRtl Wildcard Name Matching
// ============================================================================

fn chars_match(a: char, b: char, ignore_case: bool) -> bool {
	if a == b {
		return true;
	}
	if !ignore_case {
		return false;
	}
	if a.is_ascii() && b.is_ascii() {
		return a.to_ascii_uppercase() == b.to_ascii_uppercase();
	}
	a.to_uppercase().eq(b.to_uppercase())
}

/// Exact NT DOS/Win32 wildcard matching (`FsRtlIsNameInExpression`).
///
/// Supported wildcards:
/// - `*`: matches zero or more of any character.
/// - `?`: matches any single character.
/// - `<` (`DOS_STAR`): matches zero or more characters up to (not including) the last `.` in `name`.
/// - `>` (`DOS_QM`): matches any single non-`.` character, or zero characters before `.` or end-of-name.
/// - `"` (`DOS_DOT`): matches a literal `.` or zero characters at end-of-name.
pub fn fsrtl_is_name_in_expression(expression: &str, name: &str, ignore_case: bool) -> bool {
	let expr: Vec<char> = expression.chars().collect();
	let name_chars: Vec<char> = name.chars().collect();
	let m = expr.len();
	let n = name_chars.len();

	let last_dot = name_chars.iter().rposition(|&c| c == '.');

	let mut next_row = vec![false; n + 1];
	next_row[n] = true;
	let mut cur_row = vec![false; n + 1];

	for ei in (0..m).rev() {
		let ec = expr[ei];
		cur_row.fill(false);

		for ni in (0..=n).rev() {
			let matched = match ec {
				'*' => next_row[ni] || (ni < n && cur_row[ni + 1]),
				'?' => ni < n && next_row[ni + 1],
				DOS_STAR => {
					let skip = next_row[ni];
					let consume = if ni < n {
						let can_take = name_chars[ni] != '.'
							|| last_dot.is_some_and(|ld| ni < ld);
						can_take && cur_row[ni + 1]
					} else {
						false
					};
					skip || consume
				}
				DOS_QM => {
					if ni == n || name_chars[ni] == '.' {
						next_row[ni]
					} else {
						next_row[ni + 1]
					}
				}
				DOS_DOT => {
					if ni == n {
						next_row[ni]
					} else if name_chars[ni] == '.' {
						next_row[ni + 1]
					} else {
						false
					}
				}
				lit => ni < n && chars_match(lit, name_chars[ni], ignore_case) && next_row[ni + 1],
			};
			cur_row[ni] = matched;
		}

		core::mem::swap(&mut next_row, &mut cur_row);
	}

	next_row[0]
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn file_lock_shared_exclusive_conflicts_and_waiter_wakeup() {
		let mut fl = FileLock::new();

		// Process 1 takes a shared lock on [0, 100).
		let r1 = fl.fsrtl_process_file_lock(FileLockRequest::Lock {
			byte_offset: 0,
			length: 100,
			key: 1,
			file_object: 10,
			process_id: 1,
			exclusive: false,
			fail_immediately: true,
			waiter_id: 0,
		});
		assert_eq!(r1.status, STATUS_SUCCESS);

		// Process 2 can also take an overlapping shared lock on [50, 150).
		let r2 = fl.fsrtl_process_file_lock(FileLockRequest::Lock {
			byte_offset: 50,
			length: 100,
			key: 2,
			file_object: 20,
			process_id: 2,
			exclusive: false,
			fail_immediately: true,
			waiter_id: 0,
		});
		assert_eq!(r2.status, STATUS_SUCCESS);

		// Shared locks allow reads by anyone, but block writes by everyone.
		assert!(fl.check_lock_for_read_access(0, 100, 99, 30, 3));
		assert!(!fl.check_lock_for_write_access(60, 10, 1, 10, 1));

		// Process 3 fails immediately on an exclusive lock overlapping [80, 120).
		let r3 = fl.fsrtl_process_file_lock(FileLockRequest::Lock {
			byte_offset: 80,
			length: 40,
			key: 3,
			file_object: 30,
			process_id: 3,
			exclusive: true,
			fail_immediately: true,
			waiter_id: 0,
		});
		assert_eq!(r3.status, STATUS_LOCK_NOT_GRANTED);

		// Process 3 queues a blocking exclusive lock (waiter_id = 77).
		let r4 = fl.fsrtl_process_file_lock(FileLockRequest::Lock {
			byte_offset: 80,
			length: 40,
			key: 3,
			file_object: 30,
			process_id: 3,
			exclusive: true,
			fail_immediately: false,
			waiter_id: 77,
		});
		assert_eq!(r4.status, STATUS_PENDING);
		assert_eq!(fl.waiting_count(), 1);

		// Unlock process 1: process 2 still overlaps [80, 120), so waiter 77 stays queued.
		let u1 = fl.fsrtl_process_file_lock(FileLockRequest::UnlockAll {
			file_object: 10,
			process_id: 1,
		});
		assert_eq!(u1.status, STATUS_SUCCESS);
		assert!(u1.granted_waiters.is_empty());

		// Unlock process 2: waiter 77 is now granted!
		let u2 = fl.fsrtl_process_file_lock(FileLockRequest::UnlockSingle {
			byte_offset: 50,
			length: 100,
			key: 2,
			file_object: 20,
			process_id: 2,
		});
		assert_eq!(u2.status, STATUS_SUCCESS);
		assert_eq!(u2.granted_waiters, vec![77]);
		assert_eq!(fl.waiting_count(), 0);

		// Owner (pid 3, fo 30, key 3) can read/write its exclusive range; others cannot.
		assert!(fl.check_lock_for_read_access(80, 40, 3, 30, 3));
		assert!(fl.check_lock_for_write_access(80, 40, 3, 30, 3));
		assert!(!fl.check_lock_for_read_access(80, 40, 1, 10, 1));
		assert!(!fl.check_lock_for_write_access(80, 40, 1, 10, 1));
	}

	#[test]
	fn large_mcb_coalescing_holes_and_removal() {
		let mut mcb = fsrtl_initialize_large_mcb();
		assert!(mcb.add_mcb_entry(0, 100, 4));
		assert!(mcb.add_mcb_entry(4, 104, 6));
		// Contiguous VBN and LBN extents must coalesce into one run.
		assert_eq!(mcb.number_of_runs(), 1);
		assert_eq!(
			mcb.get_next_mcb_entry(0),
			Some(McbEntry {
				vbn: 0,
				lbn: Some(100),
				sector_count: 10,
			})
		);

		// Add a run after a sparse gap [10, 15).
		assert!(mcb.add_mcb_entry(15, 500, 5));
		assert_eq!(mcb.number_of_runs(), 3);
		let hole = mcb.lookup_mcb_entry(12).unwrap();
		assert_eq!(hole.lbn, None);
		assert_eq!(hole.sector_count_from_lbn, 3);

		let mapped = mcb.lookup_mcb_entry(17).unwrap();
		assert_eq!(mapped.lbn, Some(502));
		assert_eq!(mapped.sector_count_from_lbn, 3);

		// Punch a hole in the middle of the first run [3, 7).
		mcb.remove_mcb_entry(3, 4);
		assert_eq!(mcb.lookup_mcb_entry(2).unwrap().lbn, Some(102));
		assert_eq!(mcb.lookup_mcb_entry(3).unwrap().lbn, None);
		assert_eq!(mcb.lookup_mcb_entry(7).unwrap().lbn, Some(107));

		// Remove trailing run [15, 20): trailing holes [10, 15) must also trim away.
		mcb.remove_mcb_entry(15, 5);
		assert_eq!(mcb.lookup_mcb_entry(10), None);
		assert_eq!(mcb.number_of_runs(), 3); // [0..3), hole [3..7), [7..10)
	}

	#[test]
	fn wildcard_name_in_expression_dos_semantics() {
		// Standard * and ? with case insensitivity.
		assert!(fsrtl_is_name_in_expression("*.TXT", "readme.txt", true));
		assert!(!fsrtl_is_name_in_expression("*.TXT", "readme.txt", false));
		assert!(fsrtl_is_name_in_expression("a?c", "aBc", true));
		assert!(!fsrtl_is_name_in_expression("a?c", "ac", true));

		// DOS_STAR ('<'): matches up to last dot.
		assert!(fsrtl_is_name_in_expression("<.txt", "foo.bar.txt", true));
		assert!(fsrtl_is_name_in_expression("<.<", "foo.bar.txt", true));
		assert!(fsrtl_is_name_in_expression("<", "nodot", true));
		assert!(!fsrtl_is_name_in_expression("<", "has.dot", true));

		// DOS_QM ('>'): matches 1 non-dot char, or collapses before '.' or end.
		assert!(fsrtl_is_name_in_expression("a>>.txt", "a.txt", true));
		assert!(fsrtl_is_name_in_expression("a>>.txt", "ab.txt", true));
		assert!(fsrtl_is_name_in_expression("a>>.txt", "abc.txt", true));
		assert!(!fsrtl_is_name_in_expression("a>>.txt", "abcd.txt", true));
		assert!(fsrtl_is_name_in_expression("a>>", "a", true));
		assert!(fsrtl_is_name_in_expression("a>b", "axb", true));
		assert!(!fsrtl_is_name_in_expression("a>b", "a.b", true));

		// DOS_DOT ('"'): matches '.' or end of string (Win32 "*." -> "<\"").
		assert!(fsrtl_is_name_in_expression("<\"", "README", true));
		assert!(fsrtl_is_name_in_expression("<\"", "README.", true));
		assert!(!fsrtl_is_name_in_expression("<\"", "README.TXT", true));
	}
}
