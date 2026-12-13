//! NT Cache Manager (`Cc*`): 256 KiB Virtual Address Control Blocks (VACBs),
//! SharedCacheMap, buffered copy I/O, pinned metadata views, LRU eviction, and lazy writer.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use super::super::status::{
	STATUS_INSUFFICIENT_RESOURCES, STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER,
	STATUS_NOT_FOUND, STATUS_SUCCESS,
};

/// NT Cache Manager VACB view size: 256 KiB.
pub const VACB_MAPPING_GRANULARITY: usize = 256 * 1024;
pub const VACB_MAPPING_GRANULARITY_U64: u64 = VACB_MAPPING_GRANULARITY as u64;

/// Backing storage interface invoked by the Cache Manager on cache misses, flushes,
/// dirty VACB evictions, and lazy-writer ticks.
pub trait CacheBackingStore {
	fn read_at(&mut self, file_id: u64, offset: u64, buf: &mut [u8]) -> Result<usize, u32>;
	fn write_at(&mut self, file_id: u64, offset: u64, data: &[u8]) -> Result<usize, u32>;
	fn file_size(&self, file_id: u64) -> u64;
}

/// Simple RAM-backed `CacheBackingStore` for virtual disks and tests.
#[derive(Debug, Default)]
pub struct MemoryBackingStore {
	files: BTreeMap<u64, Vec<u8>>,
	pub read_ops: u64,
	pub write_ops: u64,
}

impl MemoryBackingStore {
	pub fn new() -> Self {
		Self::default()
	}

	pub fn insert_file(&mut self, file_id: u64, data: Vec<u8>) {
		self.files.insert(file_id, data);
	}

	pub fn file_bytes(&self, file_id: u64) -> Option<&[u8]> {
		self.files.get(&file_id).map(|v| v.as_slice())
	}
}

impl CacheBackingStore for MemoryBackingStore {
	fn read_at(&mut self, file_id: u64, offset: u64, buf: &mut [u8]) -> Result<usize, u32> {
		self.read_ops += 1;
		let Some(data) = self.files.get(&file_id) else {
			return Ok(0);
		};
		let start = offset as usize;
		if start >= data.len() {
			return Ok(0);
		}
		let avail = (data.len() - start).min(buf.len());
		buf[..avail].copy_from_slice(&data[start..start + avail]);
		Ok(avail)
	}

	fn write_at(&mut self, file_id: u64, offset: u64, data: &[u8]) -> Result<usize, u32> {
		self.write_ops += 1;
		let entry = self.files.entry(file_id).or_default();
		let start = offset as usize;
		let end = start.saturating_add(data.len());
		if entry.len() < end {
			entry.resize(end, 0);
		}
		entry[start..end].copy_from_slice(data);
		Ok(data.len())
	}

	fn file_size(&self, file_id: u64) -> u64 {
		self.files.get(&file_id).map(|v| v.len() as u64).unwrap_or(0)
	}
}

/// A 256 KiB Virtual Address Control Block caching one aligned view of a file.
#[derive(Debug, Clone)]
pub struct Vacb {
	pub vacb_id: u64,
	pub file_id: u64,
	pub view_index: u64,
	pub base_offset: u64,
	pub data: Vec<u8>,
	pub valid_length: usize,
	pub pin_count: u32,
	pub dirty: bool,
	pub dirty_start: usize,
	pub dirty_end: usize,
	pub last_access_tick: u64,
}

impl Vacb {
	fn new(vacb_id: u64, file_id: u64, view_index: u64, tick: u64) -> Self {
		Self {
			vacb_id,
			file_id,
			view_index,
			base_offset: view_index * VACB_MAPPING_GRANULARITY_U64,
			data: vec![0u8; VACB_MAPPING_GRANULARITY],
			valid_length: 0,
			pin_count: 0,
			dirty: false,
			dirty_start: VACB_MAPPING_GRANULARITY,
			dirty_end: 0,
			last_access_tick: tick,
		}
	}

	fn mark_dirty(&mut self, start: usize, end: usize) {
		let clamped_end = end.min(VACB_MAPPING_GRANULARITY);
		let clamped_start = start.min(clamped_end);
		if clamped_start == clamped_end {
			return;
		}
		self.dirty = true;
		if clamped_start < self.dirty_start {
			self.dirty_start = clamped_start;
		}
		if clamped_end > self.dirty_end {
			self.dirty_end = clamped_end;
		}
		if clamped_end > self.valid_length {
			self.valid_length = clamped_end;
		}
	}

	fn clear_dirty(&mut self) {
		self.dirty = false;
		self.dirty_start = VACB_MAPPING_GRANULARITY;
		self.dirty_end = 0;
	}
}

/// Per-file cache metadata shared across all open handles to the same stream.
#[derive(Debug, Clone)]
pub struct SharedCacheMap {
	pub file_id: u64,
	pub file_size: u64,
	pub valid_data_length: u64,
	pub allocation_size: u64,
	pub open_count: u32,
	pub vacb_indices: BTreeMap<u64, u64>,
}

/// Buffer Control Block handle returned by `cc_pin_data`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BcbHandle {
	pub vacb_id: u64,
	pub file_id: u64,
	pub offset_in_vacb: usize,
	pub length: usize,
}

/// Summary returned by `lazy_writer_tick`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LazyWriterReport {
	pub vacbs_flushed: usize,
	pub bytes_flushed: usize,
}

pub struct CacheManager {
	max_vacbs: usize,
	tick: u64,
	next_vacb_id: u64,
	shared_maps: BTreeMap<u64, SharedCacheMap>,
	vacbs: BTreeMap<u64, Vacb>,
	pub cache_hits: u64,
	pub cache_misses: u64,
	pub evictions: u64,
	pub lazy_flushes: u64,
}

impl CacheManager {
	pub fn new(max_vacbs: usize) -> Self {
		Self {
			max_vacbs: max_vacbs.max(1),
			tick: 0,
			next_vacb_id: 1,
			shared_maps: BTreeMap::new(),
			vacbs: BTreeMap::new(),
			cache_hits: 0,
			cache_misses: 0,
			evictions: 0,
			lazy_flushes: 0,
		}
	}

	pub fn active_vacb_count(&self) -> usize {
		self.vacbs.len()
	}

	pub fn shared_cache_map(&self, file_id: u64) -> Option<&SharedCacheMap> {
		self.shared_maps.get(&file_id)
	}

	pub fn vacb(&self, vacb_id: u64) -> Option<&Vacb> {
		self.vacbs.get(&vacb_id)
	}

	fn next_tick(&mut self) -> u64 {
		self.tick += 1;
		self.tick
	}

	/// Initializes or increments the reference count on a file's `SharedCacheMap`.
	pub fn cc_initialize_cache_map(
		&mut self,
		file_id: u64,
		file_size: u64,
		allocation_size: u64,
	) -> Result<(), u32> {
		if let Some(map) = self.shared_maps.get_mut(&file_id) {
			map.open_count += 1;
			if file_size > map.file_size {
				map.file_size = file_size;
			}
			if allocation_size > map.allocation_size {
				map.allocation_size = allocation_size;
			}
			return Ok(());
		}
		self.shared_maps.insert(
			file_id,
			SharedCacheMap {
				file_id,
				file_size,
				valid_data_length: file_size,
				allocation_size: allocation_size.max(file_size),
				open_count: 1,
				vacb_indices: BTreeMap::new(),
			},
		);
		Ok(())
	}

	/// Decrements open count and, when it reaches zero, flushes dirty data and releases VACBs.
	pub fn cc_uninitialize_cache_map<S: CacheBackingStore>(
		&mut self,
		file_id: u64,
		truncate_size: Option<u64>,
		store: &mut S,
	) -> Result<(), u32> {
		let should_teardown = {
			let map = self.shared_maps.get_mut(&file_id).ok_or(STATUS_NOT_FOUND)?;
			if let Some(new_size) = truncate_size {
				map.file_size = map.file_size.min(new_size);
				map.valid_data_length = map.valid_data_length.min(new_size);
			}
			if map.open_count > 1 {
				map.open_count -= 1;
				false
			} else {
				map.open_count = 0;
				true
			}
		};

		if !should_teardown {
			return Ok(());
		}

		// Ensure no VACB for this file is still pinned before tearing down.
		if let Some(map) = self.shared_maps.get(&file_id) {
			for &vacb_id in map.vacb_indices.values() {
				if let Some(v) = self.vacbs.get(&vacb_id) {
					if v.pin_count > 0 {
						return Err(STATUS_INVALID_HANDLE);
					}
				}
			}
		}

		self.cc_flush_cache(file_id, None, store)?;

		if let Some(map) = self.shared_maps.remove(&file_id) {
			for vacb_id in map.vacb_indices.into_values() {
				self.vacbs.remove(&vacb_id);
			}
		}
		Ok(())
	}

	/// Evicts the least-recently-used unpinned VACB, flushing it first if dirty.
	fn evict_one_lru<S: CacheBackingStore>(&mut self, store: &mut S) -> Result<(), u32> {
		let victim_id = self
			.vacbs
			.values()
			.filter(|v| v.pin_count == 0)
			.min_by_key(|v| v.last_access_tick)
			.map(|v| v.vacb_id)
			.ok_or(STATUS_INSUFFICIENT_RESOURCES)?;

		self.flush_vacb_by_id(victim_id, store)?;

		if let Some(victim) = self.vacbs.remove(&victim_id) {
			if let Some(map) = self.shared_maps.get_mut(&victim.file_id) {
				map.vacb_indices.remove(&victim.view_index);
			}
			self.evictions += 1;
		}
		Ok(())
	}

	/// Returns the `vacb_id` for `(file_id, view_index)`, populating it from `store` on miss.
	fn ensure_vacb<S: CacheBackingStore>(
		&mut self,
		file_id: u64,
		view_index: u64,
		store: &mut S,
	) -> Result<u64, u32> {
		if !self.shared_maps.contains_key(&file_id) {
			return Err(STATUS_NOT_FOUND);
		}
		if let Some(&existing_id) = self.shared_maps[&file_id].vacb_indices.get(&view_index) {
			let tick = self.next_tick();
			if let Some(v) = self.vacbs.get_mut(&existing_id) {
				v.last_access_tick = tick;
			}
			self.cache_hits += 1;
			return Ok(existing_id);
		}

		if self.vacbs.len() >= self.max_vacbs {
			self.evict_one_lru(store)?;
		}

		let vacb_id = self.next_vacb_id;
		self.next_vacb_id += 1;
		let tick = self.next_tick();
		let mut vacb = Vacb::new(vacb_id, file_id, view_index, tick);

		let bytes_read = store.read_at(file_id, vacb.base_offset, &mut vacb.data)?;
		vacb.valid_length = bytes_read;

		self.vacbs.insert(vacb_id, vacb);
		if let Some(map) = self.shared_maps.get_mut(&file_id) {
			map.vacb_indices.insert(view_index, vacb_id);
		}
		self.cache_misses += 1;
		Ok(vacb_id)
	}

	fn flush_vacb_by_id<S: CacheBackingStore>(
		&mut self,
		vacb_id: u64,
		store: &mut S,
	) -> Result<usize, u32> {
		let (file_id, offset, slice_start, slice_end) = {
			let Some(vacb) = self.vacbs.get(&vacb_id) else {
				return Ok(0);
			};
			if !vacb.dirty || vacb.dirty_start >= vacb.dirty_end {
				return Ok(0);
			}
			(
				vacb.file_id,
				vacb.base_offset + vacb.dirty_start as u64,
				vacb.dirty_start,
				vacb.dirty_end,
			)
		};

		let written = {
			let vacb = &self.vacbs[&vacb_id];
			store.write_at(file_id, offset, &vacb.data[slice_start..slice_end])?
		};

		if let Some(vacb) = self.vacbs.get_mut(&vacb_id) {
			vacb.clear_dirty();
		}
		Ok(written)
	}

	/// Copies data from the cache into `buf`, spanning multiple 256 KiB VACBs if needed.
	pub fn cc_copy_read<S: CacheBackingStore>(
		&mut self,
		file_id: u64,
		file_offset: u64,
		buf: &mut [u8],
		_wait: bool,
		store: &mut S,
	) -> Result<usize, u32> {
		let file_size = self
			.shared_maps
			.get(&file_id)
			.ok_or(STATUS_NOT_FOUND)?
			.file_size;
		if file_offset >= file_size || buf.is_empty() {
			return Ok(0);
		}

		let to_read = ((file_size - file_offset) as usize).min(buf.len());
		let mut copied = 0usize;
		while copied < to_read {
			let cur_offset = file_offset + copied as u64;
			let view_index = cur_offset / VACB_MAPPING_GRANULARITY_U64;
			let in_view = (cur_offset % VACB_MAPPING_GRANULARITY_U64) as usize;
			let chunk = (VACB_MAPPING_GRANULARITY - in_view).min(to_read - copied);

			let vacb_id = self.ensure_vacb(file_id, view_index, store)?;
			let vacb = &self.vacbs[&vacb_id];
			buf[copied..copied + chunk].copy_from_slice(&vacb.data[in_view..in_view + chunk]);
			copied += chunk;
		}
		Ok(copied)
	}

	/// Copies data from `data` into the cache, marking touched VACBs dirty and extending EOF.
	pub fn cc_copy_write<S: CacheBackingStore>(
		&mut self,
		file_id: u64,
		file_offset: u64,
		data: &[u8],
		_wait: bool,
		store: &mut S,
	) -> Result<usize, u32> {
		if !self.shared_maps.contains_key(&file_id) {
			return Err(STATUS_NOT_FOUND);
		}
		if data.is_empty() {
			return Ok(0);
		}

		let mut written = 0usize;
		while written < data.len() {
			let cur_offset = file_offset + written as u64;
			let view_index = cur_offset / VACB_MAPPING_GRANULARITY_U64;
			let in_view = (cur_offset % VACB_MAPPING_GRANULARITY_U64) as usize;
			let chunk = (VACB_MAPPING_GRANULARITY - in_view).min(data.len() - written);

			let vacb_id = self.ensure_vacb(file_id, view_index, store)?;
			let tick = self.next_tick();
			if let Some(vacb) = self.vacbs.get_mut(&vacb_id) {
				vacb.data[in_view..in_view + chunk]
					.copy_from_slice(&data[written..written + chunk]);
				vacb.mark_dirty(in_view, in_view + chunk);
				vacb.last_access_tick = tick;
			}
			written += chunk;
		}

		let new_end = file_offset.saturating_add(written as u64);
		if let Some(map) = self.shared_maps.get_mut(&file_id) {
			if new_end > map.file_size {
				map.file_size = new_end;
			}
			if new_end > map.valid_data_length {
				map.valid_data_length = new_end;
			}
			if new_end > map.allocation_size {
				map.allocation_size = new_end;
			}
		}
		Ok(written)
	}

	/// Pins a range inside a single 256 KiB VACB so it cannot be evicted while in use.
	pub fn cc_pin_data<S: CacheBackingStore>(
		&mut self,
		file_id: u64,
		file_offset: u64,
		length: usize,
		_wait: bool,
		store: &mut S,
	) -> Result<BcbHandle, u32> {
		if length == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let view_index = file_offset / VACB_MAPPING_GRANULARITY_U64;
		let offset_in_vacb = (file_offset % VACB_MAPPING_GRANULARITY_U64) as usize;
		if offset_in_vacb.saturating_add(length) > VACB_MAPPING_GRANULARITY {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let vacb_id = self.ensure_vacb(file_id, view_index, store)?;
		if let Some(vacb) = self.vacbs.get_mut(&vacb_id) {
			vacb.pin_count += 1;
		}
		Ok(BcbHandle {
			vacb_id,
			file_id,
			offset_in_vacb,
			length,
		})
	}

	/// Returns an immutable slice into the pinned VACB range.
	pub fn pinned_data(&self, bcb: &BcbHandle) -> Option<&[u8]> {
		let vacb = self.vacbs.get(&bcb.vacb_id)?;
		if vacb.pin_count == 0 || vacb.file_id != bcb.file_id {
			return None;
		}
		vacb.data.get(bcb.offset_in_vacb..bcb.offset_in_vacb + bcb.length)
	}

	/// Returns a mutable slice into the pinned VACB range.
	pub fn pinned_data_mut(&mut self, bcb: &BcbHandle) -> Option<&mut [u8]> {
		let vacb = self.vacbs.get_mut(&bcb.vacb_id)?;
		if vacb.pin_count == 0 || vacb.file_id != bcb.file_id {
			return None;
		}
		vacb.data.get_mut(bcb.offset_in_vacb..bcb.offset_in_vacb + bcb.length)
	}

	/// Marks the range referenced by a pinned `BcbHandle` as dirty.
	pub fn cc_set_dirty_pinned_data(&mut self, bcb: &BcbHandle) -> Result<(), u32> {
		let vacb = self.vacbs.get_mut(&bcb.vacb_id).ok_or(STATUS_INVALID_HANDLE)?;
		if vacb.pin_count == 0 || vacb.file_id != bcb.file_id {
			return Err(STATUS_INVALID_HANDLE);
		}
		vacb.mark_dirty(bcb.offset_in_vacb, bcb.offset_in_vacb + bcb.length);
		let new_end = vacb.base_offset + (bcb.offset_in_vacb + bcb.length) as u64;
		if let Some(map) = self.shared_maps.get_mut(&bcb.file_id) {
			if new_end > map.file_size {
				map.file_size = new_end;
			}
			if new_end > map.valid_data_length {
				map.valid_data_length = new_end;
			}
		}
		Ok(())
	}

	/// Unpins a previously pinned `BcbHandle`.
	pub fn cc_unpin_data(&mut self, bcb: BcbHandle) -> Result<(), u32> {
		let vacb = self.vacbs.get_mut(&bcb.vacb_id).ok_or(STATUS_INVALID_HANDLE)?;
		if vacb.pin_count == 0 || vacb.file_id != bcb.file_id {
			return Err(STATUS_INVALID_HANDLE);
		}
		vacb.pin_count -= 1;
		Ok(())
	}

	/// Flushes dirty VACBs for `file_id` (all views, or views overlapping `range`).
	/// Returns total bytes written to `store`.
	pub fn cc_flush_cache<S: CacheBackingStore>(
		&mut self,
		file_id: u64,
		range: Option<(u64, usize)>,
		store: &mut S,
	) -> Result<usize, u32> {
		let map = self.shared_maps.get(&file_id).ok_or(STATUS_NOT_FOUND)?;
		let vacb_ids: Vec<u64> = match range {
			None => map.vacb_indices.values().copied().collect(),
			Some((offset, len)) => {
				if len == 0 {
					return Ok(0);
				}
				let start_view = offset / VACB_MAPPING_GRANULARITY_U64;
				let end_view = offset
					.saturating_add(len as u64 - 1)
					/ VACB_MAPPING_GRANULARITY_U64;
				map.vacb_indices
					.range(start_view..=end_view)
					.map(|(_, &id)| id)
					.collect()
			}
		};

		let mut total = 0usize;
		for vacb_id in vacb_ids {
			total += self.flush_vacb_by_id(vacb_id, store)?;
		}
		Ok(total)
	}

	/// Background lazy writer pass: flushes up to `max_vacbs_to_flush` unpinned dirty VACBs
	/// in oldest-access order.
	pub fn lazy_writer_tick<S: CacheBackingStore>(
		&mut self,
		max_vacbs_to_flush: usize,
		store: &mut S,
	) -> Result<LazyWriterReport, u32> {
		let mut dirty_candidates: Vec<(u64, u64)> = self
			.vacbs
			.values()
			.filter(|v| v.dirty && v.pin_count == 0)
			.map(|v| (v.last_access_tick, v.vacb_id))
			.collect();
		dirty_candidates.sort_unstable_by_key(|&(tick, _)| tick);

		let limit = if max_vacbs_to_flush == 0 {
			dirty_candidates.len()
		} else {
			max_vacbs_to_flush.min(dirty_candidates.len())
		};

		let mut report = LazyWriterReport::default();
		for &(_, vacb_id) in dirty_candidates.iter().take(limit) {
			let bytes = self.flush_vacb_by_id(vacb_id, store)?;
			if bytes > 0 {
				report.vacbs_flushed += 1;
				report.bytes_flushed += bytes;
				self.lazy_flushes += 1;
			}
		}
		Ok(report)
	}

	/// Purges cached VACBs for `file_id` (`CcPurgeCacheSection`).
	///
	/// If `file_offset` is `None`, all cached views for `file_id` are targeted.
	/// If `file_offset` is `Some(offset)` and `length == 0`, views from `offset` to EOF are
	/// targeted. Otherwise views overlapping `[offset, offset + length)` are targeted.
	///
	/// Returns `Ok(false)` without removing any view if any targeted VACB is currently pinned.
	/// Returns `Ok(true)` if no cache map exists or all targeted VACBs were purged.
	pub fn cc_purge_cache_section(
		&mut self,
		file_id: u64,
		file_offset: Option<u64>,
		length: usize,
		uninitialize_cache_maps: bool,
	) -> Result<bool, u32> {
		let Some(map) = self.shared_maps.get(&file_id) else {
			return Ok(true);
		};

		let target_views: Vec<(u64, u64)> = match file_offset {
			None => map.vacb_indices.iter().map(|(&v, &id)| (v, id)).collect(),
			Some(offset) => {
				let start_view = offset / VACB_MAPPING_GRANULARITY_U64;
				if length == 0 {
					map.vacb_indices
						.range(start_view..)
						.map(|(&v, &id)| (v, id))
						.collect()
				} else {
					let end_view = offset
						.saturating_add(length as u64 - 1)
						/ VACB_MAPPING_GRANULARITY_U64;
					map.vacb_indices
						.range(start_view..=end_view)
						.map(|(&v, &id)| (v, id))
						.collect()
				}
			}
		};

		// NT refuses to purge if any targeted view is pinned.
		for &(_, vacb_id) in &target_views {
			if self.vacbs.get(&vacb_id).is_some_and(|v| v.pin_count > 0) {
				return Ok(false);
			}
		}

		if let Some(map) = self.shared_maps.get_mut(&file_id) {
			for &(view_index, vacb_id) in &target_views {
				map.vacb_indices.remove(&view_index);
				self.vacbs.remove(&vacb_id);
			}
			let empty = map.vacb_indices.is_empty();
			if uninitialize_cache_maps && empty {
				self.shared_maps.remove(&file_id);
			}
		}

		Ok(true)
	}

	/// Number of VACBs currently marked dirty and awaiting flush or lazy-writer writeback.
	pub fn dirty_vacb_count(&self) -> usize {
		self.vacbs.values().filter(|v| v.dirty).count()
	}

	/// Number of dirty 4 KiB pages across all cached VACBs for lazy-writer throttling.
	pub fn dirty_page_count(&self) -> usize {
		const PAGE_SIZE: usize = 4096;
		self.vacbs
			.values()
			.filter(|v| v.dirty && v.dirty_start < v.dirty_end)
			.map(|v| {
				let first_page = v.dirty_start / PAGE_SIZE;
				let last_page = (v.dirty_end - 1) / PAGE_SIZE;
				(last_page - first_page) + 1
			})
			.sum()
	}
}

pub fn cc_status_ok() -> u32 {
	STATUS_SUCCESS
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn copy_write_and_read_across_vacb_boundary() {
		let mut store = MemoryBackingStore::new();
		let mut cc = CacheManager::new(4);
		cc.cc_initialize_cache_map(1, 0, 0).unwrap();

		// Write 32 bytes straddling the 256 KiB VACB boundary.
		let boundary_offset = VACB_MAPPING_GRANULARITY_U64 - 16;
		let payload: Vec<u8> = (0u8..32).collect();
		let written = cc.cc_copy_write(1, boundary_offset, &payload, true, &mut store).unwrap();
		assert_eq!(written, 32);
		assert_eq!(cc.active_vacb_count(), 2);
		// Backing store has not been written yet (write-back cache).
		assert_eq!(store.write_ops, 0);

		let mut readback = vec![0u8; 32];
		let read = cc.cc_copy_read(1, boundary_offset, &mut readback, true, &mut store).unwrap();
		assert_eq!(read, 32);
		assert_eq!(readback, payload);
		assert_eq!(cc.cache_hits, 2);

		let flushed = cc.cc_flush_cache(1, None, &mut store).unwrap();
		assert_eq!(flushed, 32);
		assert_eq!(store.write_ops, 2);
		assert_eq!(
			&store.file_bytes(1).unwrap()[boundary_offset as usize..boundary_offset as usize + 32],
			payload.as_slice()
		);
	}

	#[test]
	fn pin_modify_dirty_and_lazy_writer_skips_pinned() {
		let mut store = MemoryBackingStore::new();
		store.insert_file(7, vec![0x11; 4096]);
		let mut cc = CacheManager::new(2);
		cc.cc_initialize_cache_map(7, 4096, 4096).unwrap();

		let bcb = cc.cc_pin_data(7, 512, 16, true, &mut store).unwrap();
		assert_eq!(cc.pinned_data(&bcb).unwrap(), &[0x11; 16]);
		cc.pinned_data_mut(&bcb).unwrap().copy_from_slice(b"NTFS_MFT_RECORD!");
		cc.cc_set_dirty_pinned_data(&bcb).unwrap();

		// Lazy writer must not flush a currently pinned VACB.
		let rep1 = cc.lazy_writer_tick(4, &mut store).unwrap();
		assert_eq!(rep1.vacbs_flushed, 0);
		assert_eq!(store.write_ops, 0);

		// Unpin, then lazy writer flushes the dirty slice.
		cc.cc_unpin_data(bcb).unwrap();
		let rep2 = cc.lazy_writer_tick(4, &mut store).unwrap();
		assert_eq!(rep2.vacbs_flushed, 1);
		assert_eq!(rep2.bytes_flushed, 16);
		assert_eq!(&store.file_bytes(7).unwrap()[512..528], b"NTFS_MFT_RECORD!");
	}

	#[test]
	fn lru_eviction_flushes_dirty_victim_and_respects_pins() {
		let mut store = MemoryBackingStore::new();
		let mut cc = CacheManager::new(2);
		cc.cc_initialize_cache_map(10, 0, 0).unwrap();

		// Populate view 0 and view 1 (fills 2-VACB cache).
		cc.cc_copy_write(10, 0, b"VIEW0", true, &mut store).unwrap();
		cc.cc_copy_write(10, VACB_MAPPING_GRANULARITY_U64, b"VIEW1", true, &mut store).unwrap();
		assert_eq!(cc.active_vacb_count(), 2);

		// Pin view 0 so view 1 becomes the only evictable victim even though view 0 is older.
		let pin0 = cc.cc_pin_data(10, 0, 5, true, &mut store).unwrap();
		cc.cc_copy_write(10, 2 * VACB_MAPPING_GRANULARITY_U64, b"VIEW2", true, &mut store).unwrap();
		assert_eq!(cc.evictions, 1);
		// View 1 was dirty when evicted, so it must have been flushed to backing store.
		assert_eq!(
			&store.file_bytes(10).unwrap()[VACB_MAPPING_GRANULARITY..VACB_MAPPING_GRANULARITY + 5],
			b"VIEW1"
		);

		// Pin view 2 as well; now all VACBs are pinned and mapping view 3 must fail.
		let pin2 = cc.cc_pin_data(10, 2 * VACB_MAPPING_GRANULARITY_U64, 5, true, &mut store).unwrap();
		let err = cc.cc_copy_write(10, 3 * VACB_MAPPING_GRANULARITY_U64, b"VIEW3", true, &mut store);
		assert_eq!(err, Err(STATUS_INSUFFICIENT_RESOURCES));

		cc.cc_unpin_data(pin0).unwrap();
		cc.cc_unpin_data(pin2).unwrap();
		cc.cc_uninitialize_cache_map(10, None, &mut store).unwrap();
		assert_eq!(cc.active_vacb_count(), 0);
		assert_eq!(&store.file_bytes(10).unwrap()[0..5], b"VIEW0");
	}
}
