#![forbid(unsafe_code)]
//! VirtIO Memory Balloon device (PCI 0x1AF4:0x1002) and automatic transparent
//! zero-page / sparse chunk reclamation engine.
//!
//! Two complementary mechanisms reclaim host RAM for all guest OSes:
//! 1. Standard VirtIO Memory Balloon (`VirtioBalloonDevice`): exposes PCI vendor
//!    0x1AF4, device 0x1002 (subsystem 5), config space (`num_pages`, `actual`,
//!    `free_page_hint_cmd_id`, `poison_val`), and 4 virtqueues (`inflateq`,
//!    `deflateq`, `statsq`, `free_page_vq`). Guests with a VirtIO balloon driver
//!    surrender 4 KiB page frames (PFNs) on host pressure and report guest memory
//!    statistics so the host can back off when guest free memory gets tight.
//! 2. Automatic Transparent Zero-Page / Sparse Chunk Reclaimer (`BalloonController`):
//!    works for every Windows edition (95/98/ME/NT4/2000/XP/7/10/11) even without
//!    a guest balloon driver. Scans lazily allocated 4 MiB chunks with fast
//!    64-bit word-wise OR checks and immediately drops chunks that are all zero or
//!    whose 4 KiB pages are all marked inflated in the balloon bitset.

use std::collections::HashMap;

/// VirtIO PCI vendor ID (Red Hat / Qumranet).
pub const VIRTIO_PCI_VENDOR_ID: u16 = 0x1AF4;
/// Transitional/legacy VirtIO Memory Balloon PCI device ID.
pub const VIRTIO_PCI_DEVICE_ID_BALLOON: u16 = 0x1002;
/// Modern VirtIO 1.0+ Memory Balloon PCI device ID (0x1040 + 5).
pub const VIRTIO_PCI_DEVICE_ID_BALLOON_MODERN: u16 = 0x1045;
/// VirtIO subsystem device ID for Memory Balloon (device type 5).
pub const VIRTIO_SUBSYSTEM_ID_BALLOON: u16 = 0x0005;

/// Default BAR0 I/O port base for VirtIO Balloon.
pub const DEFAULT_IO_BASE: u16 = 0xC400;
/// BAR0 I/O region size in bytes (common VirtIO header + balloon config).
pub const IO_SIZE: u16 = 64;
/// Default PCI interrupt line for VirtIO Balloon.
pub const DEFAULT_IRQ: u8 = 11;

/// Balloon page granularity mandated by the VirtIO spec (always 4 KiB).
pub const BALLOON_PAGE_SIZE: usize = 4096;
/// Bit shift for 4 KiB balloon pages (`1 << 12 == 4096`).
pub const BALLOON_PAGE_SHIFT: u32 = 12;
/// Default sparse RAM chunk size (4 MiB = 1024 x 4 KiB pages), matching `ram::RAM_CHUNK_SIZE`.
pub const DEFAULT_CHUNK_SIZE: usize = 4 * 1024 * 1024;

// VirtIO Memory Balloon feature bits (VirtIO spec section 5.5.3).
/// Host must be told before pages from the balloon are used.
pub const VIRTIO_BALLOON_F_MUST_TELL_HOST: u32 = 1 << 0;
/// A virtqueue for reporting guest memory statistics is present.
pub const VIRTIO_BALLOON_F_STATS_VQ: u32 = 1 << 1;
/// Deflate balloon on guest out-of-memory condition.
pub const VIRTIO_BALLOON_F_DEFLATE_ON_OOM: u32 = 1 << 2;
/// Guest can report free pages via `free_page_vq`.
pub const VIRTIO_BALLOON_F_FREE_PAGE_HINT: u32 = 1 << 3;
/// Guest fills pages with `poison_val` before inflating / after deflating.
pub const VIRTIO_BALLOON_F_PAGE_POISON: u32 = 1 << 4;

/// Default host-offered feature set.
pub const DEFAULT_HOST_FEATURES: u32 = VIRTIO_BALLOON_F_MUST_TELL_HOST
	| VIRTIO_BALLOON_F_STATS_VQ
	| VIRTIO_BALLOON_F_DEFLATE_ON_OOM
	| VIRTIO_BALLOON_F_FREE_PAGE_HINT
	| VIRTIO_BALLOON_F_PAGE_POISON;

// Virtqueue indices (VirtIO spec section 5.5.2).
pub const VIRTIO_BALLOON_VQ_INFLATE: u16 = 0;
pub const VIRTIO_BALLOON_VQ_DEFLATE: u16 = 1;
pub const VIRTIO_BALLOON_VQ_STATS: u16 = 2;
pub const VIRTIO_BALLOON_VQ_FREE_PAGE: u16 = 3;
pub const VIRTIO_BALLOON_NUM_QUEUES: usize = 4;

/// Default number of descriptors per split virtqueue.
pub const DEFAULT_QUEUE_SIZE: u16 = 128;

// Legacy VirtIO PCI BAR0 I/O register offsets.
pub const VIRTIO_PCI_HOST_FEATURES: u16 = 0x00;
pub const VIRTIO_PCI_GUEST_FEATURES: u16 = 0x04;
pub const VIRTIO_PCI_QUEUE_PFN: u16 = 0x08;
pub const VIRTIO_PCI_QUEUE_NUM: u16 = 0x0C;
pub const VIRTIO_PCI_QUEUE_SEL: u16 = 0x0E;
pub const VIRTIO_PCI_QUEUE_NOTIFY: u16 = 0x10;
pub const VIRTIO_PCI_STATUS: u16 = 0x12;
pub const VIRTIO_PCI_ISR: u16 = 0x13;
pub const VIRTIO_PCI_CONFIG_BASE: u16 = 0x14;

// VirtIO device status bits.
pub const VIRTIO_STATUS_ACKNOWLEDGE: u8 = 1 << 0;
pub const VIRTIO_STATUS_DRIVER: u8 = 1 << 1;
pub const VIRTIO_STATUS_DRIVER_OK: u8 = 1 << 2;
pub const VIRTIO_STATUS_FEATURES_OK: u8 = 1 << 3;
pub const VIRTIO_STATUS_DEVICE_NEEDS_RESET: u8 = 1 << 6;
pub const VIRTIO_STATUS_FAILED: u8 = 1 << 7;

// VirtIO PCI ISR status bits.
pub const VIRTIO_PCI_ISR_QUEUE: u8 = 1 << 0;
pub const VIRTIO_PCI_ISR_CONFIG: u8 = 1 << 1;

// Split virtqueue descriptor flags.
pub const VRING_DESC_F_NEXT: u16 = 1 << 0;
pub const VRING_DESC_F_WRITE: u16 = 1 << 1;

// Free-page hinting command IDs (VirtIO spec section 5.5.6.3).
pub const VIRTIO_BALLOON_CMD_ID_STOP: u32 = 0;
pub const VIRTIO_BALLOON_CMD_ID_DONE: u32 = 1;
pub const VIRTIO_BALLOON_CMD_ID_MIN_ACTIVE: u32 = 0x8000_0000;

// Memory statistics tags (VirtIO spec section 5.5.6.3).
pub const VIRTIO_BALLOON_S_SWAP_IN: u16 = 0;
pub const VIRTIO_BALLOON_S_SWAP_OUT: u16 = 1;
pub const VIRTIO_BALLOON_S_MAJFLT: u16 = 2;
pub const VIRTIO_BALLOON_S_MINFLT: u16 = 3;
pub const VIRTIO_BALLOON_S_MEMFREE: u16 = 4;
pub const VIRTIO_BALLOON_S_MEMTOT: u16 = 5;
pub const VIRTIO_BALLOON_S_AVAIL: u16 = 6;
pub const VIRTIO_BALLOON_S_CACHES: u16 = 7;
pub const VIRTIO_BALLOON_S_HTLB_PGALLOC: u16 = 8;
pub const VIRTIO_BALLOON_S_HTLB_PGFAIL: u16 = 9;

/// Size in bytes of one packed VirtIO balloon stat record (`u16` tag + `u64` val).
pub const VIRTIO_BALLOON_STAT_BYTES: usize = 10;

// Default host memory pressure thresholds.
pub const DEFAULT_SOFT_LIMIT_WASM: u64 = 192 * 1024 * 1024;
pub const DEFAULT_HARD_LIMIT_WASM: u64 = 384 * 1024 * 1024;
pub const DEFAULT_SOFT_LIMIT_NATIVE: u64 = 1024 * 1024 * 1024;
pub const DEFAULT_HARD_LIMIT_NATIVE: u64 = 2048 * 1024 * 1024;
pub const DEFAULT_MIN_GUEST_HEADROOM: u64 = 64 * 1024 * 1024;
pub const DEFAULT_MAX_BALLOON_PCT: u8 = 75;

/// Standard VirtIO Memory Balloon device configuration space (16 bytes at BAR0+0x14).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VirtioBalloonConfig {
	/// Target number of 4 KiB pages the host wants in the balloon.
	pub num_pages: u32,
	/// Actual number of 4 KiB pages currently held in the balloon.
	pub actual: u32,
	/// Command ID for free page hinting (`STOP`, `DONE`, or active >= 0x8000_0000).
	pub free_page_hint_cmd_id: u32,
	/// Page poison byte/word value when `VIRTIO_BALLOON_F_PAGE_POISON` is negotiated.
	pub poison_val: u32,
}

impl VirtioBalloonConfig {
	/// Serializes the 16-byte device-specific config space in little-endian order.
	pub fn to_bytes(&self) -> [u8; 16] {
		let mut out = [0u8; 16];
		out[0..4].copy_from_slice(&self.num_pages.to_le_bytes());
		out[4..8].copy_from_slice(&self.actual.to_le_bytes());
		out[8..12].copy_from_slice(&self.free_page_hint_cmd_id.to_le_bytes());
		out[12..16].copy_from_slice(&self.poison_val.to_le_bytes());
		out
	}

	/// Reads a 1, 2, or 4-byte little-endian value from config space offset `off`.
	pub fn read(&self, off: u16, size: u8) -> u32 {
		let raw = self.to_bytes();
		let start = off as usize;
		let count = (size as usize).clamp(1, 4);
		let mut val = 0u32;
		for i in 0..count {
			if start + i < raw.len() {
				val |= (raw[start + i] as u32) << (i * 8);
			}
		}
		val
	}

	/// Writes guest-writable fields (`actual`, `poison_val`) at config offset `off`.
	/// `num_pages` and `free_page_hint_cmd_id` are host-controlled and read-only to the guest.
	pub fn write_guest(&mut self, off: u16, size: u8, val: u32) {
		let mut raw = self.to_bytes();
		let start = off as usize;
		let count = (size as usize).clamp(1, 4);
		for i in 0..count {
			let idx = start + i;
			let guest_writable = (4..8).contains(&idx) || (12..16).contains(&idx);
			if guest_writable {
				raw[idx] = (val >> (i * 8)) as u8;
			}
		}
		self.actual = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
		self.poison_val = u32::from_le_bytes([raw[12], raw[13], raw[14], raw[15]]);
	}
}

/// One memory statistic entry from `statsq` (10 bytes packed on the wire).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VirtioBalloonStat {
	pub tag: u16,
	pub val: u64,
}

impl VirtioBalloonStat {
	pub fn new(tag: u16, val: u64) -> Self {
		Self { tag, val }
	}

	/// Decodes one 10-byte little-endian stat entry.
	pub fn from_le_bytes(bytes: &[u8]) -> Option<Self> {
		if bytes.len() < VIRTIO_BALLOON_STAT_BYTES {
			return None;
		}
		let tag = u16::from_le_bytes([bytes[0], bytes[1]]);
		let val = u64::from_le_bytes([
			bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9],
		]);
		Some(Self { tag, val })
	}

	/// Encodes this stat entry into the 10-byte little-endian VirtIO wire layout.
	pub fn to_le_bytes(&self) -> [u8; VIRTIO_BALLOON_STAT_BYTES] {
		let mut out = [0u8; VIRTIO_BALLOON_STAT_BYTES];
		out[0..2].copy_from_slice(&self.tag.to_le_bytes());
		out[2..10].copy_from_slice(&self.val.to_le_bytes());
		out
	}
}

/// Parses a contiguous `statsq` descriptor buffer into `VirtioBalloonStat` entries.
pub fn parse_stats_buffer(bytes: &[u8]) -> Vec<VirtioBalloonStat> {
	let mut out = Vec::with_capacity(bytes.len() / VIRTIO_BALLOON_STAT_BYTES);
	for chunk in bytes.chunks_exact(VIRTIO_BALLOON_STAT_BYTES) {
		if let Some(stat) = VirtioBalloonStat::from_le_bytes(chunk) {
			out.push(stat);
		}
	}
	out
}

/// Aggregated guest memory statistics reported via `statsq`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VirtioBalloonStats {
	pub swap_in: Option<u64>,
	pub swap_out: Option<u64>,
	pub majflt: Option<u64>,
	pub minflt: Option<u64>,
	pub memfree: Option<u64>,
	pub memtot: Option<u64>,
	pub avail: Option<u64>,
	pub caches: Option<u64>,
	pub htlb_pgalloc: Option<u64>,
	pub htlb_pgfail: Option<u64>,
	pub updates: u64,
}

impl VirtioBalloonStats {
	/// Applies a single `VirtioBalloonStat` record. Returns `true` if the tag is recognized.
	pub fn apply(&mut self, stat: VirtioBalloonStat) -> bool {
		match stat.tag {
			VIRTIO_BALLOON_S_SWAP_IN => self.swap_in = Some(stat.val),
			VIRTIO_BALLOON_S_SWAP_OUT => self.swap_out = Some(stat.val),
			VIRTIO_BALLOON_S_MAJFLT => self.majflt = Some(stat.val),
			VIRTIO_BALLOON_S_MINFLT => self.minflt = Some(stat.val),
			VIRTIO_BALLOON_S_MEMFREE => self.memfree = Some(stat.val),
			VIRTIO_BALLOON_S_MEMTOT => self.memtot = Some(stat.val),
			VIRTIO_BALLOON_S_AVAIL => self.avail = Some(stat.val),
			VIRTIO_BALLOON_S_CACHES => self.caches = Some(stat.val),
			VIRTIO_BALLOON_S_HTLB_PGALLOC => self.htlb_pgalloc = Some(stat.val),
			VIRTIO_BALLOON_S_HTLB_PGFAIL => self.htlb_pgfail = Some(stat.val),
			_ => return false,
		}
		true
	}

	/// Parses and applies all stat records from a raw `statsq` buffer.
	pub fn apply_buffer(&mut self, bytes: &[u8]) -> usize {
		let mut applied = 0usize;
		for stat in parse_stats_buffer(bytes) {
			if self.apply(stat) {
				applied += 1;
			}
		}
		if applied > 0 {
			self.updates = self.updates.saturating_add(1);
		}
		applied
	}

	/// Best estimate of guest available RAM in bytes (`AVAIL` preferred over `MEMFREE`).
	pub fn estimated_available_bytes(&self) -> Option<u64> {
		self.avail.or(self.memfree)
	}
}

/// Compact bitset tracking which 4 KiB guest PFNs are currently inflated in the balloon.
///
/// Uses 1 bit per 4 KiB page (128 KiB per 4 GiB of guest RAM) and grows lazily
/// only up to the highest inflated PFN.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InflatedPfnSet {
	words: Vec<u64>,
	count: u32,
}

impl InflatedPfnSet {
	pub fn new() -> Self {
		Self::default()
	}

	/// Marks `pfn` as inflated. Returns `true` if it was not previously set.
	#[inline]
	pub fn insert(&mut self, pfn: u32) -> bool {
		let word_idx = (pfn >> 6) as usize;
		let bit = 1u64 << (pfn & 63);
		if word_idx >= self.words.len() {
			self.words.resize(word_idx + 1, 0);
		}
		let prev = self.words[word_idx];
		if prev & bit != 0 {
			return false;
		}
		self.words[word_idx] = prev | bit;
		self.count = self.count.saturating_add(1);
		true
	}

	/// Clears `pfn` from the inflated set. Returns `true` if it was previously set.
	#[inline]
	pub fn remove(&mut self, pfn: u32) -> bool {
		let word_idx = (pfn >> 6) as usize;
		if word_idx >= self.words.len() {
			return false;
		}
		let bit = 1u64 << (pfn & 63);
		let prev = self.words[word_idx];
		if prev & bit == 0 {
			return false;
		}
		self.words[word_idx] = prev & !bit;
		self.count = self.count.saturating_sub(1);
		true
	}

	/// Returns `true` if `pfn` is currently marked inflated.
	#[inline]
	pub fn contains(&self, pfn: u32) -> bool {
		let word_idx = (pfn >> 6) as usize;
		if word_idx >= self.words.len() {
			return false;
		}
		(self.words[word_idx] & (1u64 << (pfn & 63))) != 0
	}

	/// Number of 4 KiB pages currently marked inflated.
	#[inline]
	pub fn count(&self) -> u32 {
		self.count
	}

	/// Clears all inflated PFN bits and releases bitset storage.
	pub fn clear(&mut self) {
		self.words.clear();
		self.count = 0;
	}

	/// Returns `true` if every 4 KiB page in `[start_pfn .. start_pfn + page_count)`
	/// is currently marked inflated. Uses 64-bit word checks for aligned full-chunk scans.
	pub fn is_range_fully_inflated(&self, start_pfn: u32, page_count: u32) -> bool {
		if page_count == 0 {
			return false;
		}
		let Some(end_pfn) = start_pfn.checked_add(page_count) else {
			return false;
		};
		let last_word = ((end_pfn - 1) >> 6) as usize;
		if last_word >= self.words.len() {
			return false;
		}

		// Fast path: 64-page aligned range (e.g. a 4 MiB chunk = 1024 pages = 16 u64 words).
		if (start_pfn & 63) == 0 && (page_count & 63) == 0 {
			let first_word = (start_pfn >> 6) as usize;
			let word_count = (page_count >> 6) as usize;
			return self.words[first_word..first_word + word_count]
				.iter()
				.all(|&w| w == u64::MAX);
		}

		let mut pfn = start_pfn;
		while pfn < end_pfn {
			let word_idx = (pfn >> 6) as usize;
			let bit_off = pfn & 63;
			let remaining = end_pfn - pfn;
			let take = (64 - bit_off).min(remaining);
			let mask = if take == 64 {
				u64::MAX
			} else {
				((1u64 << take) - 1) << bit_off
			};
			if (self.words[word_idx] & mask) != mask {
				return false;
			}
			pfn += take;
		}
		true
	}

	/// Removes up to `max_pages` inflated PFNs (highest first) for host-side OOM relief
	/// and returns the list of deflated PFNs.
	pub fn drain_up_to(&mut self, max_pages: u32) -> Vec<u32> {
		let mut out = Vec::new();
		if max_pages == 0 || self.count == 0 {
			return out;
		}
		for word_idx in (0..self.words.len()).rev() {
			let mut w = self.words[word_idx];
			while w != 0 && (out.len() as u32) < max_pages {
				let bit = 63 - w.leading_zeros();
				w &= !(1u64 << bit);
				self.count = self.count.saturating_sub(1);
				out.push(((word_idx as u32) << 6) | bit);
			}
			self.words[word_idx] = w;
			if (out.len() as u32) >= max_pages {
				break;
			}
		}
		out
	}
}

/// Per-virtqueue split-vring state (legacy VirtIO PCI layout).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VirtQueueState {
	pub size: u16,
	pub pfn: u32,
	pub last_avail_idx: u16,
	pub used_idx: u16,
}

impl VirtQueueState {
	pub fn new(size: u16) -> Self {
		Self {
			size,
			pfn: 0,
			last_avail_idx: 0,
			used_idx: 0,
		}
	}

	#[inline]
	pub fn is_ready(&self) -> bool {
		self.pfn != 0 && self.size > 0
	}

	/// Base physical address of the descriptor table (legacy vring: `pfn << 12`).
	#[inline]
	pub fn desc_addr(&self) -> u64 {
		(self.pfn as u64) << BALLOON_PAGE_SHIFT
	}

	/// Base physical address of the available ring (immediately after `size * 16` descriptors).
	#[inline]
	pub fn avail_addr(&self) -> u64 {
		self.desc_addr() + (self.size as u64) * 16
	}

	/// Base physical address of the used ring (aligned up to 4096 bytes after avail ring).
	#[inline]
	pub fn used_addr(&self) -> u64 {
		let avail_end = self.avail_addr() + 6 + (self.size as u64) * 2;
		(avail_end + 4095) & !4095
	}

	pub fn reset(&mut self) {
		self.pfn = 0;
		self.last_avail_idx = 0;
		self.used_idx = 0;
	}
}

/// Guest physical memory backend trait for clean integration with `Ram` / `ChunkedRam`
/// in `vibe-dev/src/machine.rs`.
pub trait BalloonMemoryBackend {
	/// Total configured guest physical RAM in bytes.
	fn total_guest_bytes(&self) -> u64;

	/// Host RAM currently committed for guest memory (flat + allocated sparse chunks).
	fn host_allocated_bytes(&self) -> u64;

	/// Reads bytes from guest physical address `pa` into `out`.
	fn read_guest_phys(&self, pa: u64, out: &mut [u8]) -> bool;

	/// Writes `data` to guest physical address `pa`.
	fn write_guest_phys(&mut self, pa: u64, data: &[u8]) -> bool;

	/// Zeroes one 4 KiB guest physical page at `pa` (called when inflating a PFN).
	/// Default implementation writes 4096 zero bytes through `write_guest_phys`.
	fn zero_guest_page(&mut self, pa: u64) -> bool {
		let zeros = [0u8; BALLOON_PAGE_SIZE];
		self.write_guest_phys(pa, &zeros)
	}

	/// Runs a sparse chunk reclamation pass using `controller` and returns stats.
	fn reclaim_chunks(&mut self, _controller: &mut BalloonController) -> ReclaimStats {
		ReclaimStats::default()
	}
}

/// VirtIO Memory Balloon PCI device (`0x1AF4:0x1002`, subsystem `0x0005`).
#[derive(Clone, Debug)]
pub struct VirtioBalloonDevice {
	pub io_base: u16,
	pub irq: u8,
	pub host_features: u32,
	pub guest_features: u32,
	pub status: u8,
	pub isr: u8,
	pub queue_sel: u16,
	pub queues: [VirtQueueState; VIRTIO_BALLOON_NUM_QUEUES],
	pub config: VirtioBalloonConfig,
	pub stats: VirtioBalloonStats,
	pub inflated: InflatedPfnSet,
	pub free_page_hints_received: u64,
	pub total_inflated_pages: u64,
	pub total_deflated_pages: u64,
	pub oom_deflate_events: u64,
}

impl Default for VirtioBalloonDevice {
	fn default() -> Self {
		Self::new(DEFAULT_IO_BASE, DEFAULT_IRQ)
	}
}

impl VirtioBalloonDevice {
	pub fn new(io_base: u16, irq: u8) -> Self {
		Self {
			io_base,
			irq,
			host_features: DEFAULT_HOST_FEATURES,
			guest_features: 0,
			status: 0,
			isr: 0,
			queue_sel: 0,
			queues: [
				VirtQueueState::new(DEFAULT_QUEUE_SIZE),
				VirtQueueState::new(DEFAULT_QUEUE_SIZE),
				VirtQueueState::new(DEFAULT_QUEUE_SIZE),
				VirtQueueState::new(DEFAULT_QUEUE_SIZE),
			],
			config: VirtioBalloonConfig::default(),
			stats: VirtioBalloonStats::default(),
			inflated: InflatedPfnSet::new(),
			free_page_hints_received: 0,
			total_inflated_pages: 0,
			total_deflated_pages: 0,
			oom_deflate_events: 0,
		}
	}

	/// Builds a standard 256-byte PCI configuration space header for `0x1AF4:0x1002`.
	pub fn pci_config_space(&self) -> [u8; 256] {
		let mut cfg = [0u8; 256];
		// Vendor ID 0x1AF4, Device ID 0x1002 (transitional VirtIO Memory Balloon).
		cfg[0x00..0x02].copy_from_slice(&VIRTIO_PCI_VENDOR_ID.to_le_bytes());
		cfg[0x02..0x04].copy_from_slice(&VIRTIO_PCI_DEVICE_ID_BALLOON.to_le_bytes());
		// Command: I/O Space + Bus Master enabled.
		cfg[0x04..0x06].copy_from_slice(&0x0005u16.to_le_bytes());
		// Revision 0, Class 0x00FF (Unclassified / VirtIO transitional), Header type 0.
		cfg[0x08] = 0x00;
		cfg[0x09] = 0x00;
		cfg[0x0A] = 0xFF;
		cfg[0x0B] = 0x00;
		// BAR0: I/O port space (bit 0 = 1).
		let bar0 = ((self.io_base as u32) & !0x3) | 1;
		cfg[0x10..0x14].copy_from_slice(&bar0.to_le_bytes());
		// Subsystem Vendor ID 0x1AF4, Subsystem Device ID 0x0005 (Balloon).
		cfg[0x2C..0x2E].copy_from_slice(&VIRTIO_PCI_VENDOR_ID.to_le_bytes());
		cfg[0x2E..0x30].copy_from_slice(&VIRTIO_SUBSYSTEM_ID_BALLOON.to_le_bytes());
		// Interrupt line and INTA# pin.
		cfg[0x3C] = self.irq;
		cfg[0x3D] = 1;
		cfg
	}

	/// Resets the VirtIO device state (triggered when guest writes 0 to `VIRTIO_PCI_STATUS`).
	pub fn reset(&mut self) {
		self.guest_features = 0;
		self.status = 0;
		self.isr = 0;
		self.queue_sel = 0;
		for q in &mut self.queues {
			q.reset();
		}
		self.config.actual = 0;
		self.config.free_page_hint_cmd_id = VIRTIO_BALLOON_CMD_ID_STOP;
		self.inflated.clear();
	}

	/// Returns `true` if the guest negotiated the given feature bit.
	#[inline]
	pub fn has_feature(&self, feature_bit: u32) -> bool {
		(self.guest_features & feature_bit) != 0
	}

	/// Returns `true` if a PCI interrupt is currently pending.
	#[inline]
	pub fn irq_pending(&self) -> bool {
		self.isr != 0
	}

	/// Updates the target balloon size (`num_pages`). Sets `VIRTIO_PCI_ISR_CONFIG` and
	/// returns `true` if the target changed so the caller can assert the PCI IRQ.
	pub fn set_target_pages(&mut self, num_pages: u32) -> bool {
		if self.config.num_pages == num_pages {
			return false;
		}
		self.config.num_pages = num_pages;
		self.isr |= VIRTIO_PCI_ISR_CONFIG;
		true
	}

	/// Surrenders a slice of 4 KiB guest PFNs to the host balloon, invoking `zero_page_fn(pa)`
	/// for each newly inflated page and updating `config.actual`.
	///
	/// Returns the number of newly inflated pages.
	pub fn inflate_pfns<F>(&mut self, pfns: &[u32], mut zero_page_fn: F) -> usize
	where
		F: FnMut(u64),
	{
		let mut newly_inflated = 0usize;
		for &pfn in pfns {
			if self.inflated.insert(pfn) {
				let pa = (pfn as u64) << BALLOON_PAGE_SHIFT;
				zero_page_fn(pa);
				newly_inflated += 1;
			}
		}
		self.config.actual = self.inflated.count();
		self.total_inflated_pages = self.total_inflated_pages.saturating_add(newly_inflated as u64);
		newly_inflated
	}

	/// Reclaims a slice of 4 KiB guest PFNs from the host balloon and updates `config.actual`.
	///
	/// Returns the number of pages that were previously inflated and are now released.
	pub fn deflate_pfns(&mut self, pfns: &[u32]) -> usize {
		let mut newly_deflated = 0usize;
		for &pfn in pfns {
			if self.inflated.remove(pfn) {
				newly_deflated += 1;
			}
		}
		self.config.actual = self.inflated.count();
		self.total_deflated_pages = self.total_deflated_pages.saturating_add(newly_deflated as u64);
		newly_deflated
	}

	/// Handles a guest OOM deflate request when `VIRTIO_BALLOON_F_DEFLATE_ON_OOM` is negotiated.
	///
	/// Reduces `config.num_pages` by up to `requested_pages`, releases up to that many
	/// tracked inflated PFNs if `immediate_release` is true, and raises a config-change
	/// interrupt so the guest driver immediately reclaims memory.
	///
	/// Returns the number of pages by which the target was lowered (0 if feature not negotiated).
	pub fn handle_oom_deflate(&mut self, requested_pages: u32, immediate_release: bool) -> u32 {
		if !self.has_feature(VIRTIO_BALLOON_F_DEFLATE_ON_OOM) || requested_pages == 0 {
			return 0;
		}
		let current_target = self.config.num_pages;
		let delta = current_target.min(requested_pages);
		if delta > 0 {
			self.config.num_pages = current_target - delta;
			self.isr |= VIRTIO_PCI_ISR_CONFIG;
		}
		if immediate_release {
			let drained = self.inflated.drain_up_to(requested_pages);
			if !drained.is_empty() {
				self.config.actual = self.inflated.count();
				self.total_deflated_pages = self
					.total_deflated_pages
					.saturating_add(drained.len() as u64);
			}
		}
		if delta > 0 || immediate_release {
			self.oom_deflate_events = self.oom_deflate_events.saturating_add(1);
		}
		delta
	}

	/// Reads a legacy VirtIO PCI BAR0 I/O register at `offset` (relative to `io_base`).
	pub fn io_read(&mut self, offset: u16, size: u8) -> u32 {
		match offset {
			VIRTIO_PCI_HOST_FEATURES => self.host_features,
			VIRTIO_PCI_GUEST_FEATURES => self.guest_features,
			VIRTIO_PCI_QUEUE_PFN => self
				.queues
				.get(self.queue_sel as usize)
				.map(|q| q.pfn)
				.unwrap_or(0),
			VIRTIO_PCI_QUEUE_NUM => self
				.queues
				.get(self.queue_sel as usize)
				.map(|q| q.size as u32)
				.unwrap_or(0),
			VIRTIO_PCI_QUEUE_SEL => self.queue_sel as u32,
			VIRTIO_PCI_QUEUE_NOTIFY => 0,
			VIRTIO_PCI_STATUS => self.status as u32,
			VIRTIO_PCI_ISR => {
				// Reading ISR clears pending interrupt bits per VirtIO PCI spec.
				let prev = self.isr as u32;
				self.isr = 0;
				prev
			}
			off if off >= VIRTIO_PCI_CONFIG_BASE => {
				self.config.read(off - VIRTIO_PCI_CONFIG_BASE, size)
			}
			_ => 0,
		}
	}

	/// Writes a legacy VirtIO PCI BAR0 I/O register at `offset`.
	/// Returns `Some(queue_idx)` when the guest kicks `VIRTIO_PCI_QUEUE_NOTIFY`.
	pub fn io_write(&mut self, offset: u16, size: u8, val: u32) -> Option<u16> {
		match offset {
			VIRTIO_PCI_GUEST_FEATURES => {
				self.guest_features = val & self.host_features;
			}
			VIRTIO_PCI_QUEUE_PFN => {
				if let Some(q) = self.queues.get_mut(self.queue_sel as usize) {
					q.pfn = val;
					if val == 0 {
						q.reset();
					}
				}
			}
			VIRTIO_PCI_QUEUE_SEL => {
				self.queue_sel = val as u16;
			}
			VIRTIO_PCI_QUEUE_NOTIFY => {
				return Some(val as u16);
			}
			VIRTIO_PCI_STATUS => {
				let s = val as u8;
				if s == 0 {
					self.reset();
				} else {
					self.status = s;
				}
			}
			off if off >= VIRTIO_PCI_CONFIG_BASE => {
				self.config.write_guest(off - VIRTIO_PCI_CONFIG_BASE, size, val);
			}
			_ => {}
		}
		None
	}

	/// Processes all pending available descriptors on `queue_idx` using `mem`.
	///
	/// Walks the split virtqueue available ring, handles `inflateq` (0), `deflateq` (1),
	/// `statsq` (2), or `free_page_vq` (3), writes used-ring completions, and raises
	/// `VIRTIO_PCI_ISR_QUEUE` if any descriptor chain was consumed.
	///
	/// Returns the number of descriptor chains processed.
	pub fn process_queue<M: BalloonMemoryBackend>(&mut self, queue_idx: u16, mem: &mut M) -> usize {
		let qi = queue_idx as usize;
		if qi >= self.queues.len() || !self.queues[qi].is_ready() {
			return 0;
		}
		let q_size = self.queues[qi].size;
		let desc_base = self.queues[qi].desc_addr();
		let avail_base = self.queues[qi].avail_addr();
		let used_base = self.queues[qi].used_addr();

		let mut hdr = [0u8; 4];
		if !mem.read_guest_phys(avail_base, &mut hdr) {
			return 0;
		}
		let avail_idx = u16::from_le_bytes([hdr[2], hdr[3]]);

		let mut processed = 0usize;
		while self.queues[qi].last_avail_idx != avail_idx && processed < q_size as usize {
			let ring_slot = (self.queues[qi].last_avail_idx % q_size) as u64;
			let mut head_bytes = [0u8; 2];
			if !mem.read_guest_phys(avail_base + 4 + ring_slot * 2, &mut head_bytes) {
				break;
			}
			let head = u16::from_le_bytes(head_bytes);
			self.queues[qi].last_avail_idx = self.queues[qi].last_avail_idx.wrapping_add(1);

			let mut cur = head;
			let mut chain_steps = 0u16;
			let mut pfns_buf: Vec<u32> = Vec::new();
			let mut raw_buf: Vec<u8> = Vec::new();

			while cur < q_size && chain_steps < q_size {
				let mut desc = [0u8; 16];
				if !mem.read_guest_phys(desc_base + (cur as u64) * 16, &mut desc) {
					break;
				}
				let addr = u64::from_le_bytes([
					desc[0], desc[1], desc[2], desc[3], desc[4], desc[5], desc[6], desc[7],
				]);
				let len = u32::from_le_bytes([desc[8], desc[9], desc[10], desc[11]]) as usize;
				let flags = u16::from_le_bytes([desc[12], desc[13]]);
				let next = u16::from_le_bytes([desc[14], desc[15]]);

				// Cap single descriptor read to 1 MiB to guard against malformed rings.
				let capped_len = len.min(1024 * 1024);
				match queue_idx {
					VIRTIO_BALLOON_VQ_INFLATE | VIRTIO_BALLOON_VQ_DEFLATE => {
						if (flags & VRING_DESC_F_WRITE) == 0 && capped_len >= 4 {
							raw_buf.resize(capped_len, 0);
							if mem.read_guest_phys(addr, &mut raw_buf) {
								for chunk in raw_buf.chunks_exact(4) {
									pfns_buf.push(u32::from_le_bytes([
										chunk[0], chunk[1], chunk[2], chunk[3],
									]));
								}
							}
						}
					}
					VIRTIO_BALLOON_VQ_STATS => {
						if (flags & VRING_DESC_F_WRITE) == 0
							&& capped_len >= VIRTIO_BALLOON_STAT_BYTES
						{
							raw_buf.resize(capped_len, 0);
							if mem.read_guest_phys(addr, &mut raw_buf) {
								self.stats.apply_buffer(&raw_buf);
							}
						}
					}
					VIRTIO_BALLOON_VQ_FREE_PAGE => {
						// Each free_page_vq descriptor describes a contiguous free guest range
						// (or a 4-byte command ID header when len == 4).
						if len >= BALLOON_PAGE_SIZE {
							let page_count = (len / BALLOON_PAGE_SIZE) as u64;
							self.free_page_hints_received =
								self.free_page_hints_received.saturating_add(page_count);
							let mut pa = addr & !(BALLOON_PAGE_SIZE as u64 - 1);
							for _ in 0..page_count.min(4096) {
								mem.zero_guest_page(pa);
								pa = pa.saturating_add(BALLOON_PAGE_SIZE as u64);
							}
						}
					}
					_ => {}
				}

				chain_steps += 1;
				if (flags & VRING_DESC_F_NEXT) != 0 {
					cur = next;
				} else {
					break;
				}
			}

			match queue_idx {
				VIRTIO_BALLOON_VQ_INFLATE => {
					if !pfns_buf.is_empty() {
						self.inflate_pfns(&pfns_buf, |pa| {
							mem.zero_guest_page(pa);
						});
					}
				}
				VIRTIO_BALLOON_VQ_DEFLATE => {
					if !pfns_buf.is_empty() {
						self.deflate_pfns(&pfns_buf);
					}
				}
				_ => {}
			}

			// Push completion into the used ring.
			let used_slot = (self.queues[qi].used_idx % q_size) as u64;
			let mut used_elem = [0u8; 8];
			used_elem[0..4].copy_from_slice(&(head as u32).to_le_bytes());
			used_elem[4..8].copy_from_slice(&0u32.to_le_bytes());
			let _ = mem.write_guest_phys(used_base + 4 + used_slot * 8, &used_elem);
			self.queues[qi].used_idx = self.queues[qi].used_idx.wrapping_add(1);
			let _ = mem.write_guest_phys(used_base + 2, &self.queues[qi].used_idx.to_le_bytes());

			processed += 1;
		}

		if processed > 0 {
			self.isr |= VIRTIO_PCI_ISR_QUEUE;
		}
		processed
	}
}

/// Host memory pressure limits for `BalloonController`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BalloonLimits {
	/// Host usage above this threshold triggers automatic balloon inflation.
	pub soft_limit_bytes: u64,
	/// Host usage at or above this threshold triggers aggressive inflation up to the cap.
	pub hard_limit_bytes: u64,
	/// Minimum guest memory headroom to preserve (never balloon the guest below this).
	pub min_guest_headroom_bytes: u64,
	/// Maximum percentage of guest RAM that may be ballooned (1..=95).
	pub max_balloon_fraction_pct: u8,
}

impl BalloonLimits {
	/// Platform-tuned defaults: 192 MiB soft / 384 MiB hard on `wasm32`,
	/// 1024 MiB soft / 2048 MiB hard on native targets.
	pub fn platform_default() -> Self {
		#[cfg(target_arch = "wasm32")]
		{
			Self::wasm_default()
		}
		#[cfg(not(target_arch = "wasm32"))]
		{
			Self::native_default()
		}
	}

	pub const fn wasm_default() -> Self {
		Self {
			soft_limit_bytes: DEFAULT_SOFT_LIMIT_WASM,
			hard_limit_bytes: DEFAULT_HARD_LIMIT_WASM,
			min_guest_headroom_bytes: DEFAULT_MIN_GUEST_HEADROOM,
			max_balloon_fraction_pct: DEFAULT_MAX_BALLOON_PCT,
		}
	}

	pub const fn native_default() -> Self {
		Self {
			soft_limit_bytes: DEFAULT_SOFT_LIMIT_NATIVE,
			hard_limit_bytes: DEFAULT_HARD_LIMIT_NATIVE,
			min_guest_headroom_bytes: DEFAULT_MIN_GUEST_HEADROOM,
			max_balloon_fraction_pct: DEFAULT_MAX_BALLOON_PCT,
		}
	}
}

impl Default for BalloonLimits {
	fn default() -> Self {
		Self::platform_default()
	}
}

/// Statistics returned by a sparse chunk reclamation pass.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ReclaimStats {
	/// Total chunks dropped in this pass (`zero_chunks_freed + balloon_chunks_freed`).
	pub chunks_freed: usize,
	/// Total host bytes freed in this pass.
	pub bytes_freed: u64,
	/// Allocated chunks remaining after this pass.
	pub active_chunks: usize,
	/// Active host bytes remaining after this pass.
	pub active_bytes: u64,
	/// Chunks freed because every byte in the chunk was 0.
	pub zero_chunks_freed: usize,
	/// Chunks freed because every 4 KiB page in the chunk was inflated in the balloon bitset.
	pub balloon_chunks_freed: usize,
}

/// Fast, `#![forbid(unsafe_code)]` check for whether a byte slice is completely zero.
///
/// Processes 32 bytes (four `u64` words) per iteration with bitwise OR so LLVM emits
/// vectorized loads and exits immediately on the first non-zero 32-byte block.
#[inline]
pub fn is_all_zero(buf: &[u8]) -> bool {
	let mut blocks = buf.chunks_exact(32);
	for block in &mut blocks {
		let w0 = u64::from_ne_bytes([
			block[0], block[1], block[2], block[3], block[4], block[5], block[6], block[7],
		]);
		let w1 = u64::from_ne_bytes([
			block[8], block[9], block[10], block[11], block[12], block[13], block[14], block[15],
		]);
		let w2 = u64::from_ne_bytes([
			block[16], block[17], block[18], block[19], block[20], block[21], block[22], block[23],
		]);
		let w3 = u64::from_ne_bytes([
			block[24], block[25], block[26], block[27], block[28], block[29], block[30], block[31],
		]);
		if (w0 | w1 | w2 | w3) != 0 {
			return false;
		}
	}

	let mut tail_words = blocks.remainder().chunks_exact(8);
	for word in &mut tail_words {
		let w = u64::from_ne_bytes([
			word[0], word[1], word[2], word[3], word[4], word[5], word[6], word[7],
		]);
		if w != 0 {
			return false;
		}
	}

	tail_words.remainder().iter().all(|&b| b == 0)
}

/// Automatic Transparent Zero-Page / Sparse Chunk Reclaimer + VirtIO Balloon orchestrator.
#[derive(Clone, Debug)]
pub struct BalloonController {
	pub device: VirtioBalloonDevice,
	pub limits: BalloonLimits,
	pub total_reclaimed_chunks: u64,
	pub total_reclaimed_bytes: u64,
	pub reclaim_passes: u64,
}

impl Default for BalloonController {
	fn default() -> Self {
		Self::new(VirtioBalloonDevice::default(), BalloonLimits::platform_default())
	}
}

impl BalloonController {
	pub fn new(device: VirtioBalloonDevice, limits: BalloonLimits) -> Self {
		Self {
			device,
			limits,
			total_reclaimed_chunks: 0,
			total_reclaimed_bytes: 0,
			reclaim_passes: 0,
		}
	}

	/// Decides whether an allocated chunk at `chunk_pa` with contents `buf` can be dropped.
	/// Returns `Some(true)` if reclaimed via balloon bitset, `Some(false)` if reclaimed via
	/// zero-page scan, or `None` if the chunk is still live.
	#[inline]
	fn classify_reclaimable_chunk(&self, chunk_pa: u64, buf: &[u8]) -> Option<bool> {
		let pages_in_chunk = (buf.len() / BALLOON_PAGE_SIZE) as u32;
		if pages_in_chunk > 0 && (chunk_pa & (BALLOON_PAGE_SIZE as u64 - 1)) == 0 {
			let start_pfn_u64 = chunk_pa >> BALLOON_PAGE_SHIFT;
			if let Ok(start_pfn) = u32::try_from(start_pfn_u64) {
				if self
					.device
					.inflated
					.is_range_fully_inflated(start_pfn, pages_in_chunk)
				{
					return Some(true);
				}
			}
		}
		if is_all_zero(buf) {
			return Some(false);
		}
		None
	}

	/// Scans a slice of `Option<Vec<u8>>` sparse chunks (starting at physical address `base_pa`,
	/// each covering `chunk_size` bytes), immediately drops (`None`) any chunk that is all-zero
	/// or fully inflated in the balloon bitset, and returns `ReclaimStats`.
	pub fn reclaim_sparse_chunks(
		&mut self,
		chunks: &mut [Option<Vec<u8>>],
		base_pa: u64,
		chunk_size: usize,
	) -> ReclaimStats {
		let mut stats = ReclaimStats::default();
		for (idx, slot) in chunks.iter_mut().enumerate() {
			let Some(buf) = slot.as_ref() else {
				continue;
			};
			let len = buf.len() as u64;
			let chunk_pa = base_pa.saturating_add((idx as u64).saturating_mul(chunk_size as u64));
			match self.classify_reclaimable_chunk(chunk_pa, buf) {
				Some(via_balloon) => {
					*slot = None;
					stats.chunks_freed += 1;
					stats.bytes_freed = stats.bytes_freed.saturating_add(len);
					if via_balloon {
						stats.balloon_chunks_freed += 1;
					} else {
						stats.zero_chunks_freed += 1;
					}
				}
				None => {
					stats.active_chunks += 1;
					stats.active_bytes = stats.active_bytes.saturating_add(len);
				}
			}
		}
		self.record_pass(stats);
		stats
	}

	/// Scans a slice of `Option<Box<[u8]>>` sparse chunks (starting at `base_pa`, each covering
	/// `chunk_size` bytes), dropping all-zero or fully balloon-inflated chunks.
	pub fn reclaim_boxed_chunks(
		&mut self,
		chunks: &mut [Option<Box<[u8]>>],
		base_pa: u64,
		chunk_size: usize,
	) -> ReclaimStats {
		let mut stats = ReclaimStats::default();
		for (idx, slot) in chunks.iter_mut().enumerate() {
			let Some(buf) = slot.as_ref() else {
				continue;
			};
			let len = buf.len() as u64;
			let chunk_pa = base_pa.saturating_add((idx as u64).saturating_mul(chunk_size as u64));
			match self.classify_reclaimable_chunk(chunk_pa, buf) {
				Some(via_balloon) => {
					*slot = None;
					stats.chunks_freed += 1;
					stats.bytes_freed = stats.bytes_freed.saturating_add(len);
					if via_balloon {
						stats.balloon_chunks_freed += 1;
					} else {
						stats.zero_chunks_freed += 1;
					}
				}
				None => {
					stats.active_chunks += 1;
					stats.active_bytes = stats.active_bytes.saturating_add(len);
				}
			}
		}
		self.record_pass(stats);
		stats
	}

	/// Scans a `HashMap<u64, Box<[u8]>>` matching `vibe-dev/src/ram.rs`'s `ChunkedRam::chunks`
	/// (where each key `chunk_idx` maps to physical address `chunk_idx * chunk_size`),
	/// removing any chunk that is all-zero or fully inflated in the balloon bitset.
	pub fn reclaim_chunk_map(
		&mut self,
		chunks: &mut HashMap<u64, Box<[u8]>>,
		chunk_size: usize,
	) -> ReclaimStats {
		let mut stats = ReclaimStats::default();
		let mut to_remove: Vec<(u64, u64, bool)> = Vec::new();

		for (&chunk_idx, buf) in chunks.iter() {
			let len = buf.len() as u64;
			let chunk_pa = chunk_idx.saturating_mul(chunk_size as u64);
			match self.classify_reclaimable_chunk(chunk_pa, buf) {
				Some(via_balloon) => {
					to_remove.push((chunk_idx, len, via_balloon));
				}
				None => {
					stats.active_chunks += 1;
					stats.active_bytes = stats.active_bytes.saturating_add(len);
				}
			}
		}

		for (chunk_idx, len, via_balloon) in to_remove {
			chunks.remove(&chunk_idx);
			stats.chunks_freed += 1;
			stats.bytes_freed = stats.bytes_freed.saturating_add(len);
			if via_balloon {
				stats.balloon_chunks_freed += 1;
			} else {
				stats.zero_chunks_freed += 1;
			}
		}

		self.record_pass(stats);
		stats
	}

	fn record_pass(&mut self, stats: ReclaimStats) {
		self.reclaim_passes = self.reclaim_passes.saturating_add(1);
		self.total_reclaimed_chunks = self
			.total_reclaimed_chunks
			.saturating_add(stats.chunks_freed as u64);
		self.total_reclaimed_bytes = self
			.total_reclaimed_bytes
			.saturating_add(stats.bytes_freed);
	}

	/// Computes the desired `num_pages` (in 4 KiB pages) for dynamic host pressure relief.
	///
	/// Behavior:
	/// - If host usage is at or below `soft_limit_bytes`, returns 0 (auto-deflate).
	/// - Between `soft_limit_bytes` and `hard_limit_bytes`, smoothly ramps the balloon target
	///   proportionally to relieve the excess over `soft_limit_bytes`.
	/// - At or above `hard_limit_bytes`, aggressively targets `host_used_bytes - soft_limit_bytes`
	///   up to the guest safety cap (`max_balloon_fraction_pct` and `min_guest_headroom_bytes`).
	/// - If the guest has reported `AVAIL` or `MEMFREE` via `statsq` below
	///   `min_guest_headroom_bytes`, scales back the target by the guest's free-memory deficit
	///   so the guest does not thrash or OOM.
	pub fn compute_target_balloon_pages(
		&self,
		host_used_bytes: u64,
		guest_total_bytes: u64,
	) -> u32 {
		if guest_total_bytes <= self.limits.min_guest_headroom_bytes {
			return 0;
		}
		if host_used_bytes <= self.limits.soft_limit_bytes {
			return 0;
		}

		let pct = (self.limits.max_balloon_fraction_pct as u64).clamp(1, 95);
		let max_by_fraction = guest_total_bytes.saturating_mul(pct) / 100;
		let max_by_headroom = guest_total_bytes.saturating_sub(self.limits.min_guest_headroom_bytes);
		let max_balloon_bytes = max_by_fraction.min(max_by_headroom);

		let soft = self.limits.soft_limit_bytes;
		let hard = self.limits.hard_limit_bytes.max(soft.saturating_add(1));
		let excess = host_used_bytes.saturating_sub(soft);

		let mut target_bytes = if host_used_bytes >= hard {
			// Hard pressure: reclaim full excess over soft limit, up to max_balloon_bytes.
			excess.min(max_balloon_bytes)
		} else {
			// Soft-to-hard ramp: scale smoothly from 0% at soft limit to 100% of hard-soft
			// excess at hard limit, using u128 to avoid overflow.
			let span = (hard - soft) as u128;
			let num = (excess as u128).saturating_mul(excess as u128);
			// Ensure non-zero progress whenever excess >= 4 KiB.
			let ramped = (num / span) as u64;
			ramped.max(excess / 4).min(max_balloon_bytes)
		};

		// Back off when guest stats report low free/available memory.
		if let Some(guest_avail) = self.device.stats.estimated_available_bytes() {
			if guest_avail < self.limits.min_guest_headroom_bytes {
				let deficit = self.limits.min_guest_headroom_bytes - guest_avail;
				if self.device.has_feature(VIRTIO_BALLOON_F_DEFLATE_ON_OOM) {
					// With DEFLATE_ON_OOM negotiated, shed at least 2x the deficit immediately.
					target_bytes = target_bytes.saturating_sub(deficit.saturating_mul(2));
				} else {
					target_bytes = target_bytes.saturating_sub(deficit);
				}
			}
		}

		let pages = target_bytes >> BALLOON_PAGE_SHIFT;
		pages.min(u32::MAX as u64) as u32
	}

	/// Computes and applies the new target `num_pages` to the VirtIO device.
	/// Returns `(target_pages, irq_needed)`.
	pub fn update_pressure(&mut self, host_used_bytes: u64, guest_total_bytes: u64) -> (u32, bool) {
		let target = self.compute_target_balloon_pages(host_used_bytes, guest_total_bytes);
		let changed = self.device.set_target_pages(target);
		(target, changed)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	/// Minimal in-memory `BalloonMemoryBackend` for standalone unit tests.
	struct MockGuestRam {
		mem: Vec<u8>,
		zeroed_pages: Vec<u64>,
	}

	impl MockGuestRam {
		fn new(size: usize) -> Self {
			Self {
				mem: vec![0u8; size],
				zeroed_pages: Vec::new(),
			}
		}
	}

	impl BalloonMemoryBackend for MockGuestRam {
		fn total_guest_bytes(&self) -> u64 {
			self.mem.len() as u64
		}

		fn host_allocated_bytes(&self) -> u64 {
			self.mem.len() as u64
		}

		fn read_guest_phys(&self, pa: u64, out: &mut [u8]) -> bool {
			let start = pa as usize;
			let end = match start.checked_add(out.len()) {
				Some(e) if e <= self.mem.len() => e,
				_ => return false,
			};
			out.copy_from_slice(&self.mem[start..end]);
			true
		}

		fn write_guest_phys(&mut self, pa: u64, data: &[u8]) -> bool {
			let start = pa as usize;
			let end = match start.checked_add(data.len()) {
				Some(e) if e <= self.mem.len() => e,
				_ => return false,
			};
			self.mem[start..end].copy_from_slice(data);
			true
		}

		fn zero_guest_page(&mut self, pa: u64) -> bool {
			self.zeroed_pages.push(pa);
			let start = pa as usize;
			let end = match start.checked_add(BALLOON_PAGE_SIZE) {
				Some(e) if e <= self.mem.len() => e,
				_ => return false,
			};
			self.mem[start..end].fill(0);
			true
		}
	}

	#[test]
	fn pci_header_and_config_space_io() {
		let mut dev = VirtioBalloonDevice::default();
		let pci = dev.pci_config_space();
		assert_eq!(u16::from_le_bytes([pci[0], pci[1]]), VIRTIO_PCI_VENDOR_ID);
		assert_eq!(u16::from_le_bytes([pci[2], pci[3]]), VIRTIO_PCI_DEVICE_ID_BALLOON);
		assert_eq!(u16::from_le_bytes([pci[0x2C], pci[0x2D]]), VIRTIO_PCI_VENDOR_ID);
		assert_eq!(u16::from_le_bytes([pci[0x2E], pci[0x2F]]), VIRTIO_SUBSYSTEM_ID_BALLOON);

		// Feature negotiation masks against host_features.
		assert_eq!(dev.io_read(VIRTIO_PCI_HOST_FEATURES, 4), DEFAULT_HOST_FEATURES);
		dev.io_write(VIRTIO_PCI_GUEST_FEATURES, 4, 0xFFFF_FFFF);
		assert_eq!(dev.io_read(VIRTIO_PCI_GUEST_FEATURES, 4), DEFAULT_HOST_FEATURES);

		// Host sets target num_pages -> raises config IRQ; guest cannot overwrite num_pages.
		assert!(dev.set_target_pages(512));
		assert!(dev.irq_pending());
		assert_eq!(dev.io_read(VIRTIO_PCI_CONFIG_BASE, 4), 512);
		dev.io_write(VIRTIO_PCI_CONFIG_BASE, 4, 999);
		assert_eq!(dev.config.num_pages, 512);

		// Guest can write `actual` (+4) and `poison_val` (+12).
		dev.io_write(VIRTIO_PCI_CONFIG_BASE + 4, 4, 256);
		dev.io_write(VIRTIO_PCI_CONFIG_BASE + 12, 4, 0xAA55_AA55);
		assert_eq!(dev.config.actual, 256);
		assert_eq!(dev.config.poison_val, 0xAA55_AA55);

		// Reading ISR clears pending bits.
		assert_eq!(dev.io_read(VIRTIO_PCI_ISR, 1), VIRTIO_PCI_ISR_CONFIG as u32);
		assert!(!dev.irq_pending());
	}

	#[test]
	fn inflate_deflate_pfn_bitset_and_idempotency() {
		let mut dev = VirtioBalloonDevice::default();
		let mut zeroed = Vec::new();

		let added = dev.inflate_pfns(&[10, 11, 64, 65, 11], |pa| zeroed.push(pa));
		assert_eq!(added, 4);
		assert_eq!(dev.config.actual, 4);
		assert_eq!(dev.inflated.count(), 4);
		assert_eq!(zeroed, vec![10 << 12, 11 << 12, 64 << 12, 65 << 12]);
		assert!(dev.inflated.contains(10));
		assert!(dev.inflated.contains(65));
		assert!(!dev.inflated.contains(12));

		let removed = dev.deflate_pfns(&[11, 65, 999]);
		assert_eq!(removed, 2);
		assert_eq!(dev.config.actual, 2);
		assert!(!dev.inflated.contains(11));
		assert!(!dev.inflated.contains(65));
		assert!(dev.inflated.contains(10));
		assert!(dev.inflated.contains(64));
	}

	#[test]
	fn reclaim_full_4mib_chunks_when_inflated_or_zeroed() {
		let mut ctrl = BalloonController::default();

		// 3 chunks of 4 MiB each starting at 0x0100_0000 (16 MiB):
		// - chunk 0 (PFNs 4096..5120): non-zero bytes, all 1024 pages marked inflated -> freed via balloon!
		// - chunk 1 (PFNs 5120..6144): all zero bytes, NOT in balloon bitset -> freed via zero scan!
		// - chunk 2 (PFNs 6144..7168): one non-zero byte at the end, NOT inflated -> kept active!
		let base_pa = 16 * 1024 * 1024u64;
		let start_pfn_0 = (base_pa >> BALLOON_PAGE_SHIFT) as u32;
		let pfns_chunk_0: Vec<u32> = (start_pfn_0..start_pfn_0 + 1024).collect();
		ctrl.device.inflate_pfns(&pfns_chunk_0, |_| {});
		assert!(ctrl.device.inflated.is_range_fully_inflated(start_pfn_0, 1024));

		let chunk0 = vec![0x5Au8; DEFAULT_CHUNK_SIZE];
		let chunk1 = vec![0u8; DEFAULT_CHUNK_SIZE];
		let mut chunk2 = vec![0u8; DEFAULT_CHUNK_SIZE];
		chunk2[DEFAULT_CHUNK_SIZE - 1] = 1;

		let mut sparse = vec![Some(chunk0), Some(chunk1), Some(chunk2), None];
		let stats = ctrl.reclaim_sparse_chunks(&mut sparse, base_pa, DEFAULT_CHUNK_SIZE);

		assert_eq!(stats.chunks_freed, 2);
		assert_eq!(stats.balloon_chunks_freed, 1);
		assert_eq!(stats.zero_chunks_freed, 1);
		assert_eq!(stats.bytes_freed, (2 * DEFAULT_CHUNK_SIZE) as u64);
		assert_eq!(stats.active_chunks, 1);
		assert_eq!(stats.active_bytes, DEFAULT_CHUNK_SIZE as u64);
		assert!(sparse[0].is_none());
		assert!(sparse[1].is_none());
		assert!(sparse[2].is_some());

		// Also verify `reclaim_chunk_map` (matching `ChunkedRam::chunks` in ram.rs).
		let mut map: HashMap<u64, Box<[u8]>> = HashMap::new();
		// chunk_idx = 4 -> PA = 16 MiB (fully inflated in balloon bitset)
		map.insert(4, vec![0xFFu8; DEFAULT_CHUNK_SIZE].into_boxed_slice());
		// chunk_idx = 5 -> PA = 20 MiB (all zero)
		map.insert(5, vec![0u8; DEFAULT_CHUNK_SIZE].into_boxed_slice());
		// chunk_idx = 6 -> PA = 24 MiB (live non-zero)
		let mut live = vec![0u8; DEFAULT_CHUNK_SIZE];
		live[12345] = 0x42;
		map.insert(6, live.into_boxed_slice());

		let map_stats = ctrl.reclaim_chunk_map(&mut map, DEFAULT_CHUNK_SIZE);
		assert_eq!(map_stats.chunks_freed, 2);
		assert_eq!(map_stats.balloon_chunks_freed, 1);
		assert_eq!(map_stats.zero_chunks_freed, 1);
		assert_eq!(map_stats.active_chunks, 1);
		assert!(!map.contains_key(&4));
		assert!(!map.contains_key(&5));
		assert!(map.contains_key(&6));
	}

	#[test]
	fn statsq_parsing_and_all_tags() {
		let records = [
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_SWAP_IN, 100),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_SWAP_OUT, 200),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_MAJFLT, 12),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_MINFLT, 3456),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_MEMFREE, 128 << 20),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_MEMTOT, 1024 << 20),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_AVAIL, 256 << 20),
			VirtioBalloonStat::new(VIRTIO_BALLOON_S_CACHES, 96 << 20),
		];
		let mut wire = Vec::new();
		for r in &records {
			wire.extend_from_slice(&r.to_le_bytes());
		}

		let mut stats = VirtioBalloonStats::default();
		assert_eq!(stats.apply_buffer(&wire), 8);
		assert_eq!(stats.swap_in, Some(100));
		assert_eq!(stats.swap_out, Some(200));
		assert_eq!(stats.majflt, Some(12));
		assert_eq!(stats.minflt, Some(3456));
		assert_eq!(stats.memfree, Some(128 << 20));
		assert_eq!(stats.memtot, Some(1024 << 20));
		assert_eq!(stats.avail, Some(256 << 20));
		assert_eq!(stats.caches, Some(96 << 20));
		assert_eq!(stats.estimated_available_bytes(), Some(256 << 20));
		assert_eq!(stats.updates, 1);
	}

	#[test]
	fn dynamic_pressure_curve_and_deflate_on_oom() {
		let limits = BalloonLimits::wasm_default(); // 192 MiB soft, 384 MiB hard, 64 MiB headroom
		let mut dev = VirtioBalloonDevice::default();
		dev.io_write(
			VIRTIO_PCI_GUEST_FEATURES,
			4,
			VIRTIO_BALLOON_F_STATS_VQ | VIRTIO_BALLOON_F_DEFLATE_ON_OOM,
		);
		let mut ctrl = BalloonController::new(dev, limits);
		let guest_ram = 512 * 1024 * 1024u64;

		// Below soft limit: target is 0 (auto-deflate).
		assert_eq!(ctrl.compute_target_balloon_pages(150 << 20, guest_ram), 0);
		assert_eq!(ctrl.compute_target_balloon_pages(192 << 20, guest_ram), 0);

		// Midpoint between soft (192 MiB) and hard (384 MiB): smooth positive target.
		let mid_pages = ctrl.compute_target_balloon_pages(288 << 20, guest_ram);
		assert!(mid_pages > 0);

		// At hard limit (384 MiB): stronger relief than midpoint, capped at 75% of 512 MiB (384 MiB).
		let hard_pages = ctrl.compute_target_balloon_pages(384 << 20, guest_ram);
		assert!(hard_pages > mid_pages);
		assert_eq!(hard_pages, (192u32 << 20) >> BALLOON_PAGE_SHIFT);

		// Apply pressure and simulate guest inflating 1000 pages.
		let (target, irq) = ctrl.update_pressure(384 << 20, guest_ram);
		assert_eq!(target, hard_pages);
		assert!(irq);
		let pfns: Vec<u32> = (100..1100).collect();
		ctrl.device.inflate_pfns(&pfns, |_| {});
		assert_eq!(ctrl.device.config.actual, 1000);

		// Guest reports critically low AVAIL (16 MiB < 64 MiB headroom) -> target drops sharply.
		ctrl.device.stats.apply(VirtioBalloonStat::new(
			VIRTIO_BALLOON_S_AVAIL,
			16 * 1024 * 1024,
		));
		let low_avail_pages = ctrl.compute_target_balloon_pages(384 << 20, guest_ram);
		assert!(low_avail_pages < hard_pages);

		// Guest triggers DEFLATE_ON_OOM for 400 pages -> target drops and pages release.
		let before_target = ctrl.device.config.num_pages;
		let lowered = ctrl.device.handle_oom_deflate(400, true);
		assert_eq!(lowered, 400);
		assert_eq!(ctrl.device.config.num_pages, before_target - 400);
		assert_eq!(ctrl.device.config.actual, 600);
		assert_eq!(ctrl.device.oom_deflate_events, 1);
	}

	#[test]
	fn split_virtqueue_inflate_and_stats_roundtrip() {
		// 256 KiB mock guest RAM:
		// - vring 0 (inflateq) at PFN 4 (PA 0x4000)
		// - PFN list buffer at PA 0x8000 containing PFNs [16, 17]
		// - target pages at PA 0x10000 and 0x11000 filled with 0xCC
		let mut ram = MockGuestRam::new(256 * 1024);
		ram.mem[0x10000..0x11000].fill(0xCC);
		ram.mem[0x11000..0x12000].fill(0xCC);

		let pfn_buf_pa = 0x8000u64;
		ram.write_guest_phys(pfn_buf_pa, &16u32.to_le_bytes());
		ram.write_guest_phys(pfn_buf_pa + 4, &17u32.to_le_bytes());

		let mut dev = VirtioBalloonDevice::default();
		dev.io_write(VIRTIO_PCI_QUEUE_SEL, 2, VIRTIO_BALLOON_VQ_INFLATE as u32);
		dev.io_write(VIRTIO_PCI_QUEUE_PFN, 4, 4); // desc at 0x4000

		let desc_addr = dev.queues[0].desc_addr();
		let avail_addr = dev.queues[0].avail_addr();
		let used_addr = dev.queues[0].used_addr();

		// Descriptor 0: addr = 0x8000, len = 8, flags = 0 (device-readable), next = 0.
		let mut desc0 = [0u8; 16];
		desc0[0..8].copy_from_slice(&pfn_buf_pa.to_le_bytes());
		desc0[8..12].copy_from_slice(&8u32.to_le_bytes());
		ram.write_guest_phys(desc_addr, &desc0);

		// Avail ring: flags=0, idx=1, ring[0]=0.
		ram.write_guest_phys(avail_addr, &[0, 0, 1, 0, 0, 0]);

		let kicked = dev.io_write(VIRTIO_PCI_QUEUE_NOTIFY, 2, VIRTIO_BALLOON_VQ_INFLATE as u32);
		assert_eq!(kicked, Some(VIRTIO_BALLOON_VQ_INFLATE));
		assert_eq!(dev.process_queue(VIRTIO_BALLOON_VQ_INFLATE, &mut ram), 1);

		assert_eq!(dev.config.actual, 2);
		assert!(dev.inflated.contains(16));
		assert!(dev.inflated.contains(17));
		assert!(is_all_zero(&ram.mem[0x10000..0x12000]));
		assert_eq!(ram.zeroed_pages, vec![0x10000, 0x11000]);
		assert!(dev.irq_pending());

		// Used ring idx advanced to 1.
		let mut used_idx = [0u8; 2];
		ram.read_guest_phys(used_addr + 2, &mut used_idx);
		assert_eq!(u16::from_le_bytes(used_idx), 1);
	}
}
