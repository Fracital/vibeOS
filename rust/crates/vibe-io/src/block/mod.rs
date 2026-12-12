//! Block and disk image I/O subsystem.
//!
//! Provides the [`BlockDevice`] trait, an in-memory raw image device
//! ([`MemoryBlockDevice`]), a 4 KiB sparse copy-on-write overlay
//! ([`CowOverlayDevice`]), and specialized disk format modules:
//! - [`vmdk`]: VMware sparse VMDK (`KDMV`) reader with COW grain writes.
//! - [`extent`]: Sparse sorted extent-backed block device and VEXT map codec.
//! - [`partition`]: MBR/EBR, GPT, ISO-9660/El Torito, and boot-disk probing.

pub mod extent;
pub mod partition;
pub mod vmdk;

use std::collections::BTreeMap;
use std::fmt;

/// Standard 512-byte sector size.
pub const DEFAULT_SECTOR_SIZE: usize = 512;

/// Page size (4 KiB) used by [`CowOverlayDevice`].
pub const COW_PAGE_SIZE: usize = 4096;

/// Error type returned by block device operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IoError {
    /// Requested byte range exceeds device capacity or overflows `u64`.
    OutOfBounds {
        offset: u64,
        len: usize,
        capacity: u64,
    },
    /// Offset or buffer length does not match required sector alignment.
    Unaligned {
        offset: u64,
        len: usize,
        alignment: usize,
    },
    /// Write attempted on a read-only block device.
    ReadOnly,
    /// Malformed or corrupt disk image, header, or metadata structure.
    InvalidFormat(String),
    /// Valid disk format feature that is not supported by this implementation.
    Unsupported(String),
    /// Backing storage for a requested extent or pack is not loaded.
    BackingUnavailable { backing_id: u32, offset: u64 },
    /// General I/O failure.
    Io(String),
}

impl fmt::Display for IoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            IoError::OutOfBounds {
                offset,
                len,
                capacity,
            } => write!(
                f,
                "block I/O out of bounds: offset={offset}, len={len}, capacity={capacity}"
            ),
            IoError::Unaligned {
                offset,
                len,
                alignment,
            } => write!(
                f,
                "unaligned block I/O: offset={offset}, len={len}, alignment={alignment}"
            ),
            IoError::ReadOnly => write!(f, "block device is read-only"),
            IoError::InvalidFormat(msg) => write!(f, "invalid format: {msg}"),
            IoError::Unsupported(msg) => write!(f, "unsupported: {msg}"),
            IoError::BackingUnavailable { backing_id, offset } => write!(
                f,
                "extent backing {backing_id} unavailable at offset {offset}"
            ),
            IoError::Io(msg) => write!(f, "I/O error: {msg}"),
        }
    }
}

impl std::error::Error for IoError {}

/// Convenience result alias for block device operations.
pub type IoResult<T> = Result<T, IoError>;

/// Byte-addressable and sector-addressable block storage abstraction.
pub trait BlockDevice {
    /// Logical sector size in bytes (typically 512 or 2048).
    fn sector_size(&self) -> usize;

    /// Total capacity of the device in bytes.
    fn byte_len(&self) -> u64;

    /// Reads `buf.len()` bytes starting at byte `offset`.
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> IoResult<()>;

    /// Writes `buf.len()` bytes starting at byte `offset`.
    fn write_at(&mut self, offset: u64, buf: &[u8]) -> IoResult<()>;

    /// Flushes any buffered writes to the underlying storage.
    fn flush(&mut self) -> IoResult<()> {
        Ok(())
    }

    /// Returns `true` if writes to this device are rejected.
    fn is_read_only(&self) -> bool {
        false
    }

    /// Total number of complete logical sectors on this device.
    fn sector_count(&self) -> u64 {
        let ss = self.sector_size() as u64;
        if ss == 0 {
            0
        } else {
            self.byte_len() / ss
        }
    }

    /// Reads one or more whole sectors starting at logical block address `lba`.
    fn read_sectors(&mut self, lba: u64, buf: &mut [u8]) -> IoResult<()> {
        let ss = self.sector_size();
        if ss == 0 || !buf.len().is_multiple_of(ss) {
            return Err(IoError::Unaligned {
                offset: lba.saturating_mul(ss as u64),
                len: buf.len(),
                alignment: ss,
            });
        }
        let offset = lba
            .checked_mul(ss as u64)
            .ok_or_else(|| IoError::OutOfBounds {
                offset: u64::MAX,
                len: buf.len(),
                capacity: self.byte_len(),
            })?;
        self.read_at(offset, buf)
    }

    /// Writes one or more whole sectors starting at logical block address `lba`.
    fn write_sectors(&mut self, lba: u64, buf: &[u8]) -> IoResult<()> {
        if self.is_read_only() {
            return Err(IoError::ReadOnly);
        }
        let ss = self.sector_size();
        if ss == 0 || !buf.len().is_multiple_of(ss) {
            return Err(IoError::Unaligned {
                offset: lba.saturating_mul(ss as u64),
                len: buf.len(),
                alignment: ss,
            });
        }
        let offset = lba
            .checked_mul(ss as u64)
            .ok_or_else(|| IoError::OutOfBounds {
                offset: u64::MAX,
                len: buf.len(),
                capacity: self.byte_len(),
            })?;
        self.write_at(offset, buf)
    }
}

/// Validates that `[offset, offset + len)` fits within `capacity`.
pub(crate) fn check_bounds(offset: u64, len: usize, capacity: u64) -> IoResult<()> {
    let end = offset
        .checked_add(len as u64)
        .ok_or(IoError::OutOfBounds {
            offset,
            len,
            capacity,
        })?;
    if end > capacity {
        return Err(IoError::OutOfBounds {
            offset,
            len,
            capacity,
        });
    }
    Ok(())
}

/// In-memory raw byte image implementing [`BlockDevice`].
#[derive(Debug, Clone)]
pub struct MemoryBlockDevice {
    data: Vec<u8>,
    sector_size: usize,
    read_only: bool,
}

impl MemoryBlockDevice {
    /// Wraps an existing byte vector with the given sector size.
    pub fn new(data: Vec<u8>, sector_size: usize) -> Self {
        Self {
            data,
            sector_size: if sector_size == 0 {
                DEFAULT_SECTOR_SIZE
            } else {
                sector_size
            },
            read_only: false,
        }
    }

    /// Creates a zero-initialized in-memory block device of `byte_len` bytes.
    pub fn zeroed(byte_len: usize, sector_size: usize) -> Self {
        Self::new(vec![0u8; byte_len], sector_size)
    }

    /// Sets read-only mode using builder style.
    pub fn with_read_only(mut self, read_only: bool) -> Self {
        self.read_only = read_only;
        self
    }

    /// Toggles read-only mode.
    pub fn set_read_only(&mut self, read_only: bool) {
        self.read_only = read_only;
    }

    /// Returns a shared view of the backing bytes.
    pub fn as_slice(&self) -> &[u8] {
        &self.data
    }

    /// Returns a mutable view of the backing bytes.
    pub fn as_mut_slice(&mut self) -> &mut [u8] {
        &mut self.data
    }

    /// Consumes the device and returns the underlying byte vector.
    pub fn into_inner(self) -> Vec<u8> {
        self.data
    }
}

impl BlockDevice for MemoryBlockDevice {
    fn sector_size(&self) -> usize {
        self.sector_size
    }

    fn byte_len(&self) -> u64 {
        self.data.len() as u64
    }

    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> IoResult<()> {
        check_bounds(offset, buf.len(), self.byte_len())?;
        if buf.is_empty() {
            return Ok(());
        }
        let start = offset as usize;
        buf.copy_from_slice(&self.data[start..start + buf.len()]);
        Ok(())
    }

    fn write_at(&mut self, offset: u64, buf: &[u8]) -> IoResult<()> {
        if self.read_only {
            return Err(IoError::ReadOnly);
        }
        check_bounds(offset, buf.len(), self.byte_len())?;
        if buf.is_empty() {
            return Ok(());
        }
        let start = offset as usize;
        self.data[start..start + buf.len()].copy_from_slice(buf);
        Ok(())
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }
}

/// Snapshot entry representing one dirty 4 KiB page in a [`CowOverlayDevice`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CowPageSnapshot {
    /// 4 KiB page index (`byte_offset / COW_PAGE_SIZE`).
    pub page_index: u64,
    /// Full 4096-byte contents of the dirty page.
    pub data: Vec<u8>,
}

/// 4 KiB sparse page copy-on-write overlay wrapping any [`BlockDevice`].
///
/// Clean page spans pass directly through to the base device without extra
/// copies or allocations. Writes allocate 4 KiB pages on demand and track them
/// in a sorted map for deterministic snapshot export and import.
#[derive(Debug)]
pub struct CowOverlayDevice<B: BlockDevice> {
    base: B,
    dirty_pages: BTreeMap<u64, Vec<u8>>,
    read_only: bool,
}

impl<B: BlockDevice> CowOverlayDevice<B> {
    /// Creates a writable COW overlay on top of `base`.
    pub fn new(base: B) -> Self {
        Self {
            base,
            dirty_pages: BTreeMap::new(),
            read_only: false,
        }
    }

    /// Configures read-only mode on the overlay itself.
    pub fn with_read_only(mut self, read_only: bool) -> Self {
        self.read_only = read_only;
        self
    }

    /// Returns a reference to the underlying base device.
    pub fn inner(&self) -> &B {
        &self.base
    }

    /// Returns a mutable reference to the underlying base device.
    pub fn inner_mut(&mut self) -> &mut B {
        &mut self.base
    }

    /// Consumes the overlay and returns the underlying base device.
    pub fn into_inner(self) -> B {
        self.base
    }

    /// Returns the number of 4 KiB pages currently modified in the overlay.
    pub fn dirty_page_count(&self) -> usize {
        self.dirty_pages.len()
    }

    /// Returns all dirty page indices in ascending order.
    pub fn dirty_page_indices(&self) -> Vec<u64> {
        self.dirty_pages.keys().copied().collect()
    }

    /// Returns `true` if `page_index` has been written in the overlay.
    pub fn is_page_dirty(&self, page_index: u64) -> bool {
        self.dirty_pages.contains_key(&page_index)
    }

    /// Exports all dirty 4 KiB pages in ascending page-index order.
    pub fn export_dirty_pages(&self) -> Vec<CowPageSnapshot> {
        self.dirty_pages
            .iter()
            .map(|(&page_index, data)| CowPageSnapshot {
                page_index,
                data: data.clone(),
            })
            .collect()
    }

    /// Replaces the overlay's dirty pages with the provided snapshot entries.
    pub fn import_dirty_pages(&mut self, pages: &[CowPageSnapshot]) -> IoResult<()> {
        let total_pages = self.base.byte_len().div_ceil(COW_PAGE_SIZE as u64);
        let mut imported = BTreeMap::new();
        for entry in pages {
            if entry.data.len() != COW_PAGE_SIZE {
                return Err(IoError::InvalidFormat(format!(
                    "COW page {} has length {}, expected {}",
                    entry.page_index,
                    entry.data.len(),
                    COW_PAGE_SIZE
                )));
            }
            if entry.page_index >= total_pages {
                return Err(IoError::OutOfBounds {
                    offset: entry.page_index.saturating_mul(COW_PAGE_SIZE as u64),
                    len: COW_PAGE_SIZE,
                    capacity: self.base.byte_len(),
                });
            }
            imported.insert(entry.page_index, entry.data.clone());
        }
        self.dirty_pages = imported;
        Ok(())
    }

    /// Discards all dirty pages in the overlay.
    pub fn clear_dirty_pages(&mut self) {
        self.dirty_pages.clear();
    }

    /// Writes all dirty pages back into the base device and clears the overlay.
    pub fn commit_to_base(&mut self) -> IoResult<()> {
        if self.base.is_read_only() {
            return Err(IoError::ReadOnly);
        }
        let capacity = self.base.byte_len();
        for (&page_index, data) in &self.dirty_pages {
            let page_offset = page_index * COW_PAGE_SIZE as u64;
            if page_offset >= capacity {
                continue;
            }
            let valid_len = ((capacity - page_offset) as usize).min(COW_PAGE_SIZE);
            self.base.write_at(page_offset, &data[..valid_len])?;
        }
        self.base.flush()?;
        self.dirty_pages.clear();
        Ok(())
    }
}

impl<B: BlockDevice> BlockDevice for CowOverlayDevice<B> {
    fn sector_size(&self) -> usize {
        self.base.sector_size()
    }

    fn byte_len(&self) -> u64 {
        self.base.byte_len()
    }

    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> IoResult<()> {
        check_bounds(offset, buf.len(), self.byte_len())?;
        if buf.is_empty() {
            return Ok(());
        }

        // Fast path: zero-copy pass-through when no dirty pages exist.
        if self.dirty_pages.is_empty() {
            return self.base.read_at(offset, buf);
        }

        let page_size = COW_PAGE_SIZE as u64;
        let mut cur_offset = offset;
        let mut buf_pos = 0usize;

        while buf_pos < buf.len() {
            let page_idx = cur_offset / page_size;
            let page_off = (cur_offset % page_size) as usize;

            if let Some(page) = self.dirty_pages.get(&page_idx) {
                let take = (buf.len() - buf_pos).min(COW_PAGE_SIZE - page_off);
                buf[buf_pos..buf_pos + take].copy_from_slice(&page[page_off..page_off + take]);
                cur_offset += take as u64;
                buf_pos += take;
            } else {
                // Coalesce contiguous clean pages into a single direct base read.
                let span_start_offset = cur_offset;
                let span_start_buf = buf_pos;
                let end_offset = offset + buf.len() as u64;
                let next_dirty_offset = self
                    .dirty_pages
                    .range((page_idx + 1)..)
                    .next()
                    .map(|(&idx, _)| idx.saturating_mul(page_size))
                    .unwrap_or(end_offset);
                let span_end_offset = end_offset.min(next_dirty_offset);
                let span_len = (span_end_offset - span_start_offset) as usize;

                self.base.read_at(
                    span_start_offset,
                    &mut buf[span_start_buf..span_start_buf + span_len],
                )?;
                cur_offset = span_end_offset;
                buf_pos += span_len;
            }
        }

        Ok(())
    }

    fn write_at(&mut self, offset: u64, buf: &[u8]) -> IoResult<()> {
        if self.read_only {
            return Err(IoError::ReadOnly);
        }
        let capacity = self.byte_len();
        check_bounds(offset, buf.len(), capacity)?;
        if buf.is_empty() {
            return Ok(());
        }

        let page_size = COW_PAGE_SIZE as u64;
        let mut cur_offset = offset;
        let mut buf_pos = 0usize;

        while buf_pos < buf.len() {
            let page_idx = cur_offset / page_size;
            let page_start = page_idx * page_size;
            let page_off = (cur_offset - page_start) as usize;
            let take = (buf.len() - buf_pos).min(COW_PAGE_SIZE - page_off);

            if !self.dirty_pages.contains_key(&page_idx) {
                let mut page = vec![0u8; COW_PAGE_SIZE];
                let valid_len = ((capacity - page_start) as usize).min(COW_PAGE_SIZE);
                // Only read from base when this write does not overwrite the entire valid page.
                if page_off > 0 || take < valid_len {
                    self.base.read_at(page_start, &mut page[..valid_len])?;
                }
                self.dirty_pages.insert(page_idx, page);
            }

            let page = self
                .dirty_pages
                .get_mut(&page_idx)
                .expect("page just inserted");
            page[page_off..page_off + take].copy_from_slice(&buf[buf_pos..buf_pos + take]);

            cur_offset += take as u64;
            buf_pos += take;
        }

        Ok(())
    }

    fn flush(&mut self) -> IoResult<()> {
        Ok(())
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_block_device_read_write_and_bounds() {
        let mut dev = MemoryBlockDevice::zeroed(2048, 512);
        assert_eq!(dev.sector_size(), 512);
        assert_eq!(dev.byte_len(), 2048);
        assert_eq!(dev.sector_count(), 4);
        assert!(!dev.is_read_only());

        let sector = [0xABu8; 512];
        dev.write_sectors(2, &sector).unwrap();

        let mut out = [0u8; 512];
        dev.read_sectors(2, &mut out).unwrap();
        assert_eq!(out, sector);

        // Unaligned sector read fails.
        let mut bad = [0u8; 100];
        assert!(matches!(
            dev.read_sectors(0, &mut bad),
            Err(IoError::Unaligned { .. })
        ));

        // Out-of-bounds read fails.
        let mut oob = [0u8; 512];
        assert!(matches!(
            dev.read_sectors(4, &mut oob),
            Err(IoError::OutOfBounds { .. })
        ));

        // Read-only enforcement.
        dev.set_read_only(true);
        assert!(matches!(dev.write_sectors(0, &sector), Err(IoError::ReadOnly)));
    }

    #[test]
    fn cow_overlay_passthrough_dirty_tracking_and_snapshots() {
        let mut initial = vec![0u8; 16 * 1024];
        for (i, b) in initial.iter_mut().enumerate() {
            *b = (i % 251) as u8;
        }
        let base = MemoryBlockDevice::new(initial.clone(), 512).with_read_only(true);
        let mut cow = CowOverlayDevice::new(base);

        // Clean read matches base.
        let mut buf = vec![0u8; 10000];
        cow.read_at(1000, &mut buf).unwrap();
        assert_eq!(&buf[..], &initial[1000..11000]);
        assert_eq!(cow.dirty_page_count(), 0);

        // Partial write crossing page 1 and page 2 boundary (4096..8192 and 8192..12288).
        let patch = vec![0x5Au8; 600];
        cow.write_at(8000, &patch).unwrap();
        assert_eq!(cow.dirty_page_count(), 2);
        assert_eq!(cow.dirty_page_indices(), vec![1, 2]);
        assert!(cow.is_page_dirty(1));
        assert!(cow.is_page_dirty(2));
        assert!(!cow.is_page_dirty(0));
        assert!(!cow.is_page_dirty(3));

        // Base remains untouched.
        assert_eq!(cow.inner().as_slice(), initial.as_slice());

        // Read spanning clean page 0, dirty pages 1-2, and clean page 3.
        let mut full = vec![0u8; 16 * 1024];
        cow.read_at(0, &mut full).unwrap();
        let mut expected = initial.clone();
        expected[8000..8600].copy_from_slice(&patch);
        assert_eq!(full, expected);

        // Export and import dirty pages onto a fresh overlay.
        let snap = cow.export_dirty_pages();
        assert_eq!(snap.len(), 2);
        assert_eq!(snap[0].page_index, 1);
        assert_eq!(snap[1].page_index, 2);

        let mut cow2 = CowOverlayDevice::new(MemoryBlockDevice::new(initial.clone(), 512));
        cow2.import_dirty_pages(&snap).unwrap();
        let mut full2 = vec![0u8; 16 * 1024];
        cow2.read_at(0, &mut full2).unwrap();
        assert_eq!(full2, expected);

        // Commit to writable base.
        cow2.commit_to_base().unwrap();
        assert_eq!(cow2.dirty_page_count(), 0);
        assert_eq!(cow2.inner().as_slice(), expected.as_slice());
    }

    #[test]
    fn cow_overlay_handles_unaligned_tail_page() {
        // Device whose length is not a multiple of 4096 (5000 bytes).
        let base = MemoryBlockDevice::new(vec![0x11u8; 5000], 512);
        let mut cow = CowOverlayDevice::new(base);
        cow.write_at(4500, &[0x99u8; 200]).unwrap();
        assert_eq!(cow.dirty_page_count(), 1);

        let mut out = vec![0u8; 5000];
        cow.read_at(0, &mut out).unwrap();
        assert!(out[..4500].iter().all(|&b| b == 0x11));
        assert!(out[4500..4700].iter().all(|&b| b == 0x99));
        assert!(out[4700..5000].iter().all(|&b| b == 0x11));

        cow.commit_to_base().unwrap();
        assert_eq!(cow.inner().as_slice(), out.as_slice());
    }
}
