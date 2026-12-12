//! NT Kernel Volume Shadow Copy Driver (`volsnap.sys`) and Common Log File System
//! (`clfs.sys`).
//!
//! Implements:
//! - `VolSnapDriver`: block-level copy-on-write (COW) shadow copy snapshots with chained
//!   diff areas (`create_shadow_copy`, `read_snapshot_sector`, `write_live_sector`,
//!   `delete_shadow_copy`, `revert_to_shadow_copy`).
//! - `ClfsLog`: append-only transactional log streams with monotonic `ClfsLsn`
//!   (container, block, record), per-sector CRC32 checksums, `append_record`,
//!   `read_record`, `set_base_lsn`, and crash-recovery replay iterator.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use super::storport_disk::crc32_ieee;
use super::StorageUsbError;

// ============================================================================
// volsnap.sys: Volume Shadow Copy Service (VSS) Copy-On-Write Snapshots
// ============================================================================

/// Unique identifier for a `volsnap.sys` shadow copy snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ShadowCopyId(pub u64);

/// Metadata summary for an active shadow copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShadowCopyInfo {
	pub id: ShadowCopyId,
	pub guid: [u8; 16],
	pub created_at_tick: u64,
	pub preserved_sectors: usize,
}

struct ShadowCopy {
	id: ShadowCopyId,
	guid: [u8; 16],
	created_at_tick: u64,
	/// Diff area storing pre-write sector images preserved when the live volume was modified
	/// after this snapshot was taken (and before any newer snapshot).
	diff_area: BTreeMap<u64, Vec<u8>>,
}

/// `volsnap.sys` volume filter driver implementing chained copy-on-write snapshots.
pub struct VolSnapDriver {
	sector_size: usize,
	total_sectors: u64,
	live_data: Vec<u8>,
	/// Active shadow copies ordered chronologically from oldest (index 0) to newest (last).
	snapshots: Vec<ShadowCopy>,
	next_id: u64,
}

impl VolSnapDriver {
	/// Creates a zero-initialized volume of `total_sectors * sector_size` bytes.
	pub fn new(sector_size: usize, total_sectors: u64) -> Result<Self, StorageUsbError> {
		if sector_size < 512 || !sector_size.is_power_of_two() || total_sectors == 0 {
			return Err(StorageUsbError::InvalidParameter);
		}
		let total_bytes = (sector_size as u64)
			.checked_mul(total_sectors)
			.and_then(|v| usize::try_from(v).ok())
			.ok_or(StorageUsbError::InvalidParameter)?;
		Self::from_live_data(sector_size, vec![0u8; total_bytes])
	}

	/// Creates a `VolSnapDriver` over an existing live volume image.
	pub fn from_live_data(sector_size: usize, live_data: Vec<u8>) -> Result<Self, StorageUsbError> {
		if sector_size < 512
			|| !sector_size.is_power_of_two()
			|| live_data.is_empty()
			|| (live_data.len() % sector_size) != 0
		{
			return Err(StorageUsbError::InvalidParameter);
		}
		let total_sectors = (live_data.len() / sector_size) as u64;
		Ok(Self {
			sector_size,
			total_sectors,
			live_data,
			snapshots: Vec::new(),
			next_id: 1,
		})
	}

	pub fn sector_size(&self) -> usize {
		self.sector_size
	}

	pub fn total_sectors(&self) -> u64 {
		self.total_sectors
	}

	/// Captures a point-in-time shadow copy of the live volume.
	pub fn create_shadow_copy(&mut self, guid: [u8; 16], created_at_tick: u64) -> ShadowCopyId {
		let id = ShadowCopyId(self.next_id);
		self.next_id += 1;
		self.snapshots.push(ShadowCopy {
			id,
			guid,
			created_at_tick,
			diff_area: BTreeMap::new(),
		});
		id
	}

	/// Reads one sector from the live volume.
	pub fn read_live_sector(&self, lba: u64, out: &mut [u8]) -> Result<(), StorageUsbError> {
		let (start, end) = self.sector_range(lba)?;
		if out.len() < self.sector_size {
			return Err(StorageUsbError::BufferTooSmall);
		}
		out[..self.sector_size].copy_from_slice(&self.live_data[start..end]);
		Ok(())
	}

	/// Writes one sector to the live volume, triggering copy-on-write preservation into
	/// the newest active shadow copy's diff area if that sector has not yet been preserved.
	pub fn write_live_sector(&mut self, lba: u64, data: &[u8]) -> Result<(), StorageUsbError> {
		let (start, end) = self.sector_range(lba)?;
		if data.len() < self.sector_size {
			return Err(StorageUsbError::BufferTooSmall);
		}
		if let Some(newest) = self.snapshots.last_mut() {
			newest
				.diff_area
				.entry(lba)
				.or_insert_with(|| self.live_data[start..end].to_vec());
		}
		self.live_data[start..end].copy_from_slice(&data[..self.sector_size]);
		Ok(())
	}

	/// Reads a sector as it existed at the moment `id` was created.
	///
	/// Walks the diff-area chain from `id` forward through newer snapshots; the first
	/// preserved copy is the exact pre-modification state for `id`. If no snapshot preserved
	/// `lba`, the live volume still holds the original sector contents.
	pub fn read_snapshot_sector(
		&self,
		id: ShadowCopyId,
		lba: u64,
		out: &mut [u8],
	) -> Result<(), StorageUsbError> {
		let (start, end) = self.sector_range(lba)?;
		if out.len() < self.sector_size {
			return Err(StorageUsbError::BufferTooSmall);
		}
		let pos = self
			.snapshots
			.iter()
			.position(|s| s.id == id)
			.ok_or(StorageUsbError::NotFound)?;
		for snap in &self.snapshots[pos..] {
			if let Some(saved) = snap.diff_area.get(&lba) {
				out[..self.sector_size].copy_from_slice(saved);
				return Ok(());
			}
		}
		out[..self.sector_size].copy_from_slice(&self.live_data[start..end]);
		Ok(())
	}

	/// Deletes a shadow copy. Any preserved sectors needed by the immediately older snapshot
	/// are migrated down into its diff area so older snapshots remain intact.
	pub fn delete_shadow_copy(&mut self, id: ShadowCopyId) -> Result<(), StorageUsbError> {
		let pos = self
			.snapshots
			.iter()
			.position(|s| s.id == id)
			.ok_or(StorageUsbError::NotFound)?;
		let removed = self.snapshots.remove(pos);
		if pos > 0 {
			let older = &mut self.snapshots[pos - 1];
			for (lba, sector_bytes) in removed.diff_area {
				older.diff_area.entry(lba).or_insert(sector_bytes);
			}
		}
		Ok(())
	}

	/// Reverts the live volume to the state of snapshot `id` and drops all snapshots
	/// strictly newer than `id` (plus `id`'s own diff area, which now matches live).
	pub fn revert_to_shadow_copy(&mut self, id: ShadowCopyId) -> Result<(), StorageUsbError> {
		let pos = self
			.snapshots
			.iter()
			.position(|s| s.id == id)
			.ok_or(StorageUsbError::NotFound)?;

		// Collect the earliest preserved copy for every modified LBA from `pos` onward.
		let mut restore_map: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
		for snap in &self.snapshots[pos..] {
			for (&lba, bytes) in &snap.diff_area {
				restore_map.entry(lba).or_insert_with(|| bytes.clone());
			}
		}
		for (lba, bytes) in restore_map {
			let (start, end) = self.sector_range(lba)?;
			self.live_data[start..end].copy_from_slice(&bytes);
		}
		self.snapshots.truncate(pos + 1);
		self.snapshots[pos].diff_area.clear();
		Ok(())
	}

	/// Lists metadata for all active shadow copies in chronological order.
	pub fn list_shadow_copies(&self) -> Vec<ShadowCopyInfo> {
		self.snapshots
			.iter()
			.map(|s| ShadowCopyInfo {
				id: s.id,
				guid: s.guid,
				created_at_tick: s.created_at_tick,
				preserved_sectors: s.diff_area.len(),
			})
			.collect()
	}

	/// Returns the number of COW-preserved sectors currently held in `id`'s diff area.
	pub fn cow_preserved_sectors(&self, id: ShadowCopyId) -> Result<usize, StorageUsbError> {
		let snap = self
			.snapshots
			.iter()
			.find(|s| s.id == id)
			.ok_or(StorageUsbError::NotFound)?;
		Ok(snap.diff_area.len())
	}

	fn sector_range(&self, lba: u64) -> Result<(usize, usize), StorageUsbError> {
		if lba >= self.total_sectors {
			return Err(StorageUsbError::InvalidLba);
		}
		let start = usize::try_from(lba)
			.ok()
			.and_then(|s| s.checked_mul(self.sector_size))
			.ok_or(StorageUsbError::InvalidLba)?;
		let end = start
			.checked_add(self.sector_size)
			.ok_or(StorageUsbError::InvalidLba)?;
		Ok((start, end))
	}
}

// ============================================================================
// clfs.sys: Common Log File System (CLFS)
// ============================================================================

/// Default CLFS sector size (512 bytes).
pub const CLFS_SECTOR_SIZE: usize = 512;
/// Default CLFS log block size (4096 bytes = 8 sectors).
pub const CLFS_DEFAULT_BLOCK_SIZE: usize = 4096;
/// On-disk CLFS log block magic.
pub const CLFS_BLOCK_MAGIC: [u8; 4] = *b"CLFB";

const CLFS_BLOCK_HEADER_FIXED_SIZE: usize = 24;
const CLFS_RECORD_HEADER_SIZE: usize = 24;

/// Monotonic Common Log File System Log Sequence Number (`CLFS_LSN`).
///
/// Ordered lexicographically by `(container, block, record)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct ClfsLsn {
	pub container: u32,
	pub block: u32,
	pub record: u16,
}

impl ClfsLsn {
	pub const NULL: Self = Self { container: 0, block: 0, record: 0 };
	pub const INVALID: Self = Self {
		container: 0x00FF_FFFF,
		block: 0x00FF_FFFF,
		record: u16::MAX,
	};

	pub const fn new(container: u32, block: u32, record: u16) -> Self {
		Self { container, block, record }
	}

	/// Packs `(container[23:0], block[23:0], record[15:0])` into a monotonic `u64`.
	pub const fn to_u64(self) -> u64 {
		(((self.container as u64) & 0x00FF_FFFF) << 40)
			| (((self.block as u64) & 0x00FF_FFFF) << 16)
			| (self.record as u64)
	}

	/// Unpacks a `u64` produced by `to_u64`.
	pub const fn from_u64(raw: u64) -> Self {
		Self {
			container: ((raw >> 40) & 0x00FF_FFFF) as u32,
			block: ((raw >> 16) & 0x00FF_FFFF) as u32,
			record: (raw & 0xFFFF) as u16,
		}
	}
}

/// CLFS record classification (`CLS_RECORD_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ClfsRecordType {
	Data = 0x01,
	Restart = 0x02,
	ClientUndo = 0x03,
	Checkpoint = 0x04,
}

impl ClfsRecordType {
	fn from_u8(v: u8) -> Result<Self, StorageUsbError> {
		match v {
			0x01 => Ok(Self::Data),
			0x02 => Ok(Self::Restart),
			0x03 => Ok(Self::ClientUndo),
			0x04 => Ok(Self::Checkpoint),
			_ => Err(StorageUsbError::CorruptLog),
		}
	}
}

/// A deserialized CLFS log record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClfsRecord {
	pub lsn: ClfsLsn,
	pub prev_lsn: ClfsLsn,
	pub undo_next_lsn: ClfsLsn,
	pub record_type: ClfsRecordType,
	pub payload: Vec<u8>,
}

/// `clfs.sys` append-only transactional log stream backed by fixed-size containers,
/// blocks, and CRC32-protected sectors.
pub struct ClfsLog {
	sector_size: usize,
	block_size: usize,
	sectors_per_block: usize,
	blocks_per_container: u32,
	max_containers: u32,
	/// Raw container storage indexed by container id.
	containers: BTreeMap<u32, Vec<u8>>,
	/// Active tail (base) LSN. Records strictly below `base_lsn` are truncated/archived.
	base_lsn: ClfsLsn,
	/// Last written LSN (or `ClfsLsn::NULL` if empty).
	last_lsn: ClfsLsn,
	/// Current write cursor `(container, block, next_record_seq, byte_offset_in_block)`.
	cur_container: u32,
	cur_block: u32,
	cur_record_seq: u16,
	cur_block_offset: usize,
	has_records: bool,
}

impl ClfsLog {
	/// Creates a new CLFS log with `blocks_per_container` blocks per container and up to
	/// `max_containers` active containers.
	pub fn new(
		block_size: usize,
		blocks_per_container: u32,
		max_containers: u32,
	) -> Result<Self, StorageUsbError> {
		let sector_size = CLFS_SECTOR_SIZE;
		if block_size < sector_size * 2
			|| (block_size % sector_size) != 0
			|| blocks_per_container == 0
			|| max_containers == 0
		{
			return Err(StorageUsbError::InvalidParameter);
		}
		let sectors_per_block = block_size / sector_size;
		let header_len = Self::block_header_len(sectors_per_block);
		if header_len + CLFS_RECORD_HEADER_SIZE >= block_size {
			return Err(StorageUsbError::InvalidParameter);
		}

		let mut containers = BTreeMap::new();
		containers.insert(0, vec![0u8; block_size * (blocks_per_container as usize)]);

		Ok(Self {
			sector_size,
			block_size,
			sectors_per_block,
			blocks_per_container,
			max_containers,
			containers,
			base_lsn: ClfsLsn::new(0, 0, 1),
			last_lsn: ClfsLsn::NULL,
			cur_container: 0,
			cur_block: 0,
			cur_record_seq: 1,
			cur_block_offset: header_len,
			has_records: false,
		})
	}

	const fn block_header_len(sectors_per_block: usize) -> usize {
		// Fixed header (24 bytes) + 4 bytes CRC32 per sector.
		CLFS_BLOCK_HEADER_FIXED_SIZE + sectors_per_block * 4
	}

	pub fn base_lsn(&self) -> ClfsLsn {
		self.base_lsn
	}

	pub fn last_lsn(&self) -> ClfsLsn {
		self.last_lsn
	}

	pub fn active_container_count(&self) -> usize {
		self.containers.len()
	}

	/// Exposes raw container bytes mutably for fault-injection and torn-write testing.
	pub fn container_bytes_mut(&mut self, container: u32) -> Option<&mut [u8]> {
		self.containers.get_mut(&container).map(|v| v.as_mut_slice())
	}

	/// Appends a transactional record to the log stream, flushing sector checksums into the
	/// backing container block and returning the assigned monotonic `ClfsLsn`.
	pub fn append_record(
		&mut self,
		record_type: ClfsRecordType,
		prev_lsn: ClfsLsn,
		undo_next_lsn: ClfsLsn,
		payload: &[u8],
	) -> Result<ClfsLsn, StorageUsbError> {
		let header_len = Self::block_header_len(self.sectors_per_block);
		let rec_total = CLFS_RECORD_HEADER_SIZE
			.checked_add(payload.len())
			.ok_or(StorageUsbError::InvalidParameter)?;
		if header_len + rec_total > self.block_size {
			return Err(StorageUsbError::InvalidParameter);
		}

		// Advance to the next block/container if this record does not fit in the current block.
		if self.cur_block_offset + rec_total > self.block_size {
			self.advance_block()?;
		}

		let container = self.cur_container;
		let block_idx = self.cur_block;
		let record_seq = self.cur_record_seq;
		let off = self.cur_block_offset;
		let sector_size = self.sector_size;
		let sectors_per_block = self.sectors_per_block;
		let lsn = ClfsLsn::new(container, block_idx, record_seq);
		let new_valid_bytes = (off + rec_total) as u32;
		let new_record_count = record_seq as u32;

		{
			let block_slice = self.block_bytes_mut(container, block_idx)?;
			// Write record header (24 bytes):
			// [0..2] record_seq, [2] record_type, [3] reserved, [4..8] payload_len,
			// [8..16] prev_lsn, [16..24] undo_next_lsn.
			block_slice[off..off + 2].copy_from_slice(&lsn.record.to_le_bytes());
			block_slice[off + 2] = record_type as u8;
			block_slice[off + 3] = 0;
			block_slice[off + 4..off + 8].copy_from_slice(&(payload.len() as u32).to_le_bytes());
			block_slice[off + 8..off + 16].copy_from_slice(&prev_lsn.to_u64().to_le_bytes());
			block_slice[off + 16..off + 24]
				.copy_from_slice(&undo_next_lsn.to_u64().to_le_bytes());
			block_slice[off + CLFS_RECORD_HEADER_SIZE..off + rec_total].copy_from_slice(payload);

			// Update block header and recompute per-sector CRC32 checksums.
			Self::stamp_block_header(
				block_slice,
				sector_size,
				sectors_per_block,
				container,
				block_idx,
				new_valid_bytes,
				new_record_count,
			);
		}

		self.cur_block_offset = off + rec_total;
		self.cur_record_seq = record_seq.saturating_add(1);
		self.last_lsn = lsn;
		self.has_records = true;

		Ok(lsn)
	}

	/// Reads and checksum-verifies the record at `lsn`.
	pub fn read_record(&self, lsn: ClfsLsn) -> Result<ClfsRecord, StorageUsbError> {
		if !self.has_records || lsn < self.base_lsn || lsn > self.last_lsn || lsn.record == 0 {
			return Err(StorageUsbError::InvalidLsn);
		}
		let block = self.block_bytes(lsn.container, lsn.block)?;
		let records = self.parse_and_verify_block(lsn.container, lsn.block, block)?;
		records
			.into_iter()
			.find(|r| r.lsn == lsn)
			.ok_or(StorageUsbError::InvalidLsn)
	}

	/// Advances the log's base LSN (log tail), reclaiming containers strictly older than
	/// `new_base.container`.
	pub fn set_base_lsn(&mut self, new_base: ClfsLsn) -> Result<(), StorageUsbError> {
		if new_base < self.base_lsn {
			return Err(StorageUsbError::InvalidLsn);
		}
		if self.has_records && new_base > self.last_lsn {
			return Err(StorageUsbError::InvalidLsn);
		}
		self.base_lsn = new_base;
		let min_container = new_base.container;
		self.containers.retain(|&cid, _| cid >= min_container);
		Ok(())
	}

	/// Returns a crash-recovery replay iterator that scans raw container blocks from
	/// `max(start_lsn, base_lsn)` forward, validating every sector checksum on the fly.
	pub fn replay_from(&self, start_lsn: ClfsLsn) -> ClfsReplayIter<'_> {
		let effective_start = if start_lsn < self.base_lsn {
			self.base_lsn
		} else {
			start_lsn
		};
		let container_ids: Vec<u32> = self
			.containers
			.keys()
			.copied()
			.filter(|&cid| cid >= effective_start.container)
			.collect();
		ClfsReplayIter {
			log: self,
			start_lsn: effective_start,
			container_ids,
			container_idx: 0,
			block_idx: effective_start.block,
			pending_records: Vec::new(),
			pending_pos: 0,
			finished: !self.has_records,
		}
	}

	fn advance_block(&mut self) -> Result<(), StorageUsbError> {
		let header_len = Self::block_header_len(self.sectors_per_block);
		if self.cur_block + 1 < self.blocks_per_container {
			self.cur_block += 1;
			self.cur_record_seq = 1;
			self.cur_block_offset = header_len;
			return Ok(());
		}
		let next_container = self
			.cur_container
			.checked_add(1)
			.ok_or(StorageUsbError::LogFull)?;
		if self.containers.len() >= self.max_containers as usize {
			return Err(StorageUsbError::LogFull);
		}
		self.containers.insert(
			next_container,
			vec![0u8; self.block_size * (self.blocks_per_container as usize)],
		);
		self.cur_container = next_container;
		self.cur_block = 0;
		self.cur_record_seq = 1;
		self.cur_block_offset = header_len;
		Ok(())
	}

	fn block_bytes(&self, container: u32, block: u32) -> Result<&[u8], StorageUsbError> {
		if block >= self.blocks_per_container {
			return Err(StorageUsbError::InvalidLsn);
		}
		let c = self
			.containers
			.get(&container)
			.ok_or(StorageUsbError::InvalidLsn)?;
		let start = (block as usize) * self.block_size;
		let end = start + self.block_size;
		Ok(&c[start..end])
	}

	fn block_bytes_mut(&mut self, container: u32, block: u32) -> Result<&mut [u8], StorageUsbError> {
		if block >= self.blocks_per_container {
			return Err(StorageUsbError::InvalidLsn);
		}
		let c = self
			.containers
			.get_mut(&container)
			.ok_or(StorageUsbError::InvalidLsn)?;
		let start = (block as usize) * self.block_size;
		let end = start + self.block_size;
		Ok(&mut c[start..end])
	}

	fn stamp_block_header(
		block: &mut [u8],
		sector_size: usize,
		sectors_per_block: usize,
		container: u32,
		block_idx: u32,
		valid_bytes: u32,
		record_count: u32,
	) {
		block[0..4].copy_from_slice(&CLFS_BLOCK_MAGIC);
		block[4..8].copy_from_slice(&container.to_le_bytes());
		block[8..12].copy_from_slice(&block_idx.to_le_bytes());
		block[12..16].copy_from_slice(&valid_bytes.to_le_bytes());
		block[16..20].copy_from_slice(&record_count.to_le_bytes());
		block[20..24].fill(0); // Header CRC placeholder.

		let crc_table_end = CLFS_BLOCK_HEADER_FIXED_SIZE + sectors_per_block * 4;
		// Zero sector CRC table before computing sector 0's CRC so sector 0 covers header + data.
		block[CLFS_BLOCK_HEADER_FIXED_SIZE..crc_table_end].fill(0);

		let mut sector_crcs = Vec::with_capacity(sectors_per_block);
		for s in 0..sectors_per_block {
			let s_start = s * sector_size;
			let s_end = s_start + sector_size;
			sector_crcs.push(crc32_ieee(&block[s_start..s_end]));
		}
		for (s, crc) in sector_crcs.iter().enumerate() {
			let pos = CLFS_BLOCK_HEADER_FIXED_SIZE + s * 4;
			block[pos..pos + 4].copy_from_slice(&crc.to_le_bytes());
		}
		let hdr_crc = crc32_ieee(&block[0..crc_table_end]);
		block[20..24].copy_from_slice(&hdr_crc.to_le_bytes());
	}

	fn parse_and_verify_block(
		&self,
		expected_container: u32,
		expected_block: u32,
		block: &[u8],
	) -> Result<Vec<ClfsRecord>, StorageUsbError> {
		let crc_table_end = Self::block_header_len(self.sectors_per_block);
		if block.len() != self.block_size || block[0..4] != CLFS_BLOCK_MAGIC {
			return Err(StorageUsbError::CorruptLog);
		}
		let container = u32::from_le_bytes(block[4..8].try_into().unwrap());
		let block_idx = u32::from_le_bytes(block[8..12].try_into().unwrap());
		let valid_bytes = u32::from_le_bytes(block[12..16].try_into().unwrap()) as usize;
		let record_count = u32::from_le_bytes(block[16..20].try_into().unwrap());
		let stored_hdr_crc = u32::from_le_bytes(block[20..24].try_into().unwrap());

		if container != expected_container
			|| block_idx != expected_block
			|| valid_bytes < crc_table_end
			|| valid_bytes > self.block_size
		{
			return Err(StorageUsbError::CorruptLog);
		}

		// Verify header CRC (with bytes 20..24 zeroed).
		let mut hdr_copy = block[0..crc_table_end].to_vec();
		hdr_copy[20..24].fill(0);
		if crc32_ieee(&hdr_copy) != stored_hdr_crc {
			return Err(StorageUsbError::CorruptLog);
		}

		// Verify every per-sector CRC32.
		for s in 0..self.sectors_per_block {
			let crc_pos = CLFS_BLOCK_HEADER_FIXED_SIZE + s * 4;
			let expected_crc = u32::from_le_bytes(block[crc_pos..crc_pos + 4].try_into().unwrap());
			let s_start = s * self.sector_size;
			let s_end = s_start + self.sector_size;
			let actual_crc = if s == 0 {
				let mut s0 = block[s_start..s_end].to_vec();
				s0[20..crc_table_end].fill(0);
				crc32_ieee(&s0)
			} else {
				crc32_ieee(&block[s_start..s_end])
			};
			if actual_crc != expected_crc {
				return Err(StorageUsbError::CorruptLog);
			}
		}

		// Parse records inside `[crc_table_end..valid_bytes]`.
		let mut records = Vec::with_capacity(record_count as usize);
		let mut off = crc_table_end;
		while off < valid_bytes {
			if off + CLFS_RECORD_HEADER_SIZE > valid_bytes {
				return Err(StorageUsbError::CorruptLog);
			}
			let rec_seq = u16::from_le_bytes([block[off], block[off + 1]]);
			let rec_type = ClfsRecordType::from_u8(block[off + 2])?;
			let payload_len =
				u32::from_le_bytes(block[off + 4..off + 8].try_into().unwrap()) as usize;
			let prev_lsn =
				ClfsLsn::from_u64(u64::from_le_bytes(block[off + 8..off + 16].try_into().unwrap()));
			let undo_next_lsn = ClfsLsn::from_u64(u64::from_le_bytes(
				block[off + 16..off + 24].try_into().unwrap(),
			));
			let payload_start = off + CLFS_RECORD_HEADER_SIZE;
			let payload_end = payload_start
				.checked_add(payload_len)
				.ok_or(StorageUsbError::CorruptLog)?;
			if payload_end > valid_bytes {
				return Err(StorageUsbError::CorruptLog);
			}
			records.push(ClfsRecord {
				lsn: ClfsLsn::new(container, block_idx, rec_seq),
				prev_lsn,
				undo_next_lsn,
				record_type: rec_type,
				payload: block[payload_start..payload_end].to_vec(),
			});
			off = payload_end;
		}
		if records.len() as u32 != record_count {
			return Err(StorageUsbError::CorruptLog);
		}
		Ok(records)
	}
}

/// Crash-recovery replay iterator over a `ClfsLog`.
pub struct ClfsReplayIter<'a> {
	log: &'a ClfsLog,
	start_lsn: ClfsLsn,
	container_ids: Vec<u32>,
	container_idx: usize,
	block_idx: u32,
	pending_records: Vec<ClfsRecord>,
	pending_pos: usize,
	finished: bool,
}

impl<'a> Iterator for ClfsReplayIter<'a> {
	type Item = Result<ClfsRecord, StorageUsbError>;

	fn next(&mut self) -> Option<Self::Item> {
		loop {
			if self.finished {
				return None;
			}
			if self.pending_pos < self.pending_records.len() {
				let rec = self.pending_records[self.pending_pos].clone();
				self.pending_pos += 1;
				if rec.lsn >= self.start_lsn {
					return Some(Ok(rec));
				}
				continue;
			}
			self.pending_records.clear();
			self.pending_pos = 0;

			if self.container_idx >= self.container_ids.len() {
				self.finished = true;
				return None;
			}
			let cid = self.container_ids[self.container_idx];
			if self.block_idx >= self.log.blocks_per_container {
				self.container_idx += 1;
				self.block_idx = 0;
				continue;
			}

			let bidx = self.block_idx;
			self.block_idx += 1;

			let block = match self.log.block_bytes(cid, bidx) {
				Ok(b) => b,
				Err(e) => {
					self.finished = true;
					return Some(Err(e));
				}
			};
			// Unwritten zeroed block signals clean end of log stream.
			if block[0..4] == [0u8; 4] && block.iter().all(|&b| b == 0) {
				self.finished = true;
				return None;
			}
			match self.log.parse_and_verify_block(cid, bidx, block) {
				Ok(recs) => {
					self.pending_records = recs;
					self.pending_pos = 0;
				}
				Err(e) => {
					self.finished = true;
					return Some(Err(e));
				}
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn volsnap_chained_cow_and_delete_migration() {
		let mut vol = VolSnapDriver::new(512, 16).unwrap();
		let s_a = [0x11u8; 512];
		let s_b = [0x22u8; 512];
		let s_c = [0x33u8; 512];
		let s_d = [0x44u8; 512];

		// Initial live state: LBA 0 = A, LBA 1 = B.
		vol.write_live_sector(0, &s_a).unwrap();
		vol.write_live_sector(1, &s_b).unwrap();

		// Snapshot 1 captures (0=A, 1=B).
		let snap1 = vol.create_shadow_copy([1u8; 16], 100);
		vol.write_live_sector(0, &s_c).unwrap(); // COW preserves 0=A in snap1.

		// Snapshot 2 captures (0=C, 1=B).
		let snap2 = vol.create_shadow_copy([2u8; 16], 200);
		vol.write_live_sector(1, &s_d).unwrap(); // COW preserves 1=B in snap2.
		vol.write_live_sector(0, &s_d).unwrap(); // COW preserves 0=C in snap2.

		let mut buf = [0u8; 512];
		vol.read_snapshot_sector(snap1, 0, &mut buf).unwrap();
		assert_eq!(buf, s_a);
		vol.read_snapshot_sector(snap1, 1, &mut buf).unwrap();
		assert_eq!(buf, s_b);
		vol.read_snapshot_sector(snap2, 0, &mut buf).unwrap();
		assert_eq!(buf, s_c);
		vol.read_snapshot_sector(snap2, 1, &mut buf).unwrap();
		assert_eq!(buf, s_b);
		vol.read_live_sector(0, &mut buf).unwrap();
		assert_eq!(buf, s_d);

		// Delete snap2: snap2's preserved LBA 1 (=B) must migrate into snap1, while snap1's LBA 0 (=A) stays A.
		vol.delete_shadow_copy(snap2).unwrap();
		vol.read_snapshot_sector(snap1, 0, &mut buf).unwrap();
		assert_eq!(buf, s_a);
		vol.read_snapshot_sector(snap1, 1, &mut buf).unwrap();
		assert_eq!(buf, s_b);
		assert_eq!(vol.cow_preserved_sectors(snap1).unwrap(), 2);

		// Revert live volume to snap1.
		vol.revert_to_shadow_copy(snap1).unwrap();
		vol.read_live_sector(0, &mut buf).unwrap();
		assert_eq!(buf, s_a);
		vol.read_live_sector(1, &mut buf).unwrap();
		assert_eq!(buf, s_b);
	}

	#[test]
	fn clfs_append_read_base_lsn_replay_and_corruption_detection() {
		let mut log = ClfsLog::new(2048, 2, 4).unwrap();
		let mut lsns = Vec::new();
		let mut prev = ClfsLsn::NULL;
		for i in 0..12u32 {
			let payload = vec![(i as u8) + 1; 400];
			let lsn = log
				.append_record(ClfsRecordType::Data, prev, prev, &payload)
				.unwrap();
			if let Some(&last) = lsns.last() {
				assert!(lsn > last);
			}
			lsns.push(lsn);
			prev = lsn;
		}
		// Should have spanned into container 1+.
		assert!(log.active_container_count() >= 2);

		// Verify direct random reads.
		for (i, &lsn) in lsns.iter().enumerate() {
			let rec = log.read_record(lsn).unwrap();
			assert_eq!(rec.lsn, lsn);
			assert_eq!(rec.payload.len(), 400);
			assert!(rec.payload.iter().all(|&b| b == (i as u8) + 1));
		}

		// Advance base LSN to the first record in container 1 and ensure container 0 is reclaimed.
		let first_c1 = lsns.iter().copied().find(|l| l.container >= 1).unwrap();
		log.set_base_lsn(first_c1).unwrap();
		assert_eq!(log.read_record(lsns[0]), Err(StorageUsbError::InvalidLsn));

		// Replay from base LSN yields exact remaining records.
		let replayed: Vec<ClfsRecord> = log
			.replay_from(ClfsLsn::NULL)
			.collect::<Result<Vec<_>, _>>()
			.unwrap();
		let expected_count = lsns.iter().filter(|&&l| l >= first_c1).count();
		assert_eq!(replayed.len(), expected_count);
		assert_eq!(replayed[0].lsn, first_c1);

		// Inject a 1-bit corruption into a payload sector of container 1 and verify detection.
		let bytes = log.container_bytes_mut(first_c1.container).unwrap();
		bytes[600] ^= 0x01;
		assert_eq!(log.read_record(first_c1), Err(StorageUsbError::CorruptLog));
		let replay_res: Result<Vec<_>, _> = log.replay_from(first_c1).collect();
		assert_eq!(replay_res, Err(StorageUsbError::CorruptLog));
	}
}
