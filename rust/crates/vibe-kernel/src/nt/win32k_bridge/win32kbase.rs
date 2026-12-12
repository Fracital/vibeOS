//! `win32kbase.sys` Kernel Graphics and Input Core (`#![no_std]` + `alloc`).
//!
//! Implements:
//! - `GdiHandleTable`: 29-bit/24-bit-compatible GDI handle encoding
//!   `[unique:8 | type:5 | index:16]`, O(1) intrusive free-list allocation and
//!   reclamation, per-process handle quotas, and strict ownership validation.
//! - `PdevDisplay`: active display mode, multi-monitor layout, DPI state, and
//!   coalescing dirty-region accumulator.
//! - `GlobalInputState`: `gpsi` global metrics, `gptCursorAsync` zero-latency
//!   absolute cursor tracking, `grcCursorClip` confinement, and raw keyboard /
//!   mouse input state.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec::Vec;

use super::Win32kError;

// ---------------------------------------------------------------------------
// Basic 2D geometry primitives shared across win32kbase and win32kfull
// ---------------------------------------------------------------------------

/// 2D signed screen coordinate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
	pub x: i32,
	pub y: i32,
}

impl Point {
	pub const fn new(x: i32, y: i32) -> Self {
		Self { x, y }
	}
}

/// 2D unsigned dimension.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Size {
	pub width: u32,
	pub height: u32,
}

impl Size {
	pub const fn new(width: u32, height: u32) -> Self {
		Self { width, height }
	}
}

/// Half-open 2D rectangle `[left, right) x [top, bottom)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
	pub left: i32,
	pub top: i32,
	pub right: i32,
	pub bottom: i32,
}

impl Rect {
	pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
		Self {
			left,
			top,
			right,
			bottom,
		}
	}

	pub const fn from_xywh(x: i32, y: i32, width: i32, height: i32) -> Self {
		Self {
			left: x,
			top: y,
			right: x.saturating_add(width),
			bottom: y.saturating_add(height),
		}
	}

	pub const fn width(self) -> i32 {
		if self.right > self.left {
			self.right - self.left
		} else {
			0
		}
	}

	pub const fn height(self) -> i32 {
		if self.bottom > self.top {
			self.bottom - self.top
		} else {
			0
		}
	}

	pub const fn is_empty(self) -> bool {
		self.right <= self.left || self.bottom <= self.top
	}

	pub const fn contains_point(self, pt: Point) -> bool {
		!self.is_empty()
			&& pt.x >= self.left
			&& pt.x < self.right
			&& pt.y >= self.top
			&& pt.y < self.bottom
	}

	pub const fn intersect(self, other: Self) -> Option<Self> {
		let left = if self.left > other.left {
			self.left
		} else {
			other.left
		};
		let top = if self.top > other.top {
			self.top
		} else {
			other.top
		};
		let right = if self.right < other.right {
			self.right
		} else {
			other.right
		};
		let bottom = if self.bottom < other.bottom {
			self.bottom
		} else {
			other.bottom
		};
		let r = Self {
			left,
			top,
			right,
			bottom,
		};
		if r.is_empty() { None } else { Some(r) }
	}

	pub const fn union(self, other: Self) -> Self {
		if self.is_empty() {
			return other;
		}
		if other.is_empty() {
			return self;
		}
		Self {
			left: if self.left < other.left {
				self.left
			} else {
				other.left
			},
			top: if self.top < other.top {
				self.top
			} else {
				other.top
			},
			right: if self.right > other.right {
				self.right
			} else {
				other.right
			},
			bottom: if self.bottom > other.bottom {
				self.bottom
			} else {
				other.bottom
			},
		}
	}

	pub const fn intersects_or_touches(self, other: Self) -> bool {
		!self.is_empty()
			&& !other.is_empty()
			&& self.left <= other.right
			&& other.left <= self.right
			&& self.top <= other.bottom
			&& other.top <= self.bottom
	}

	/// Clamps a point into the inclusive interior `[left, right - 1] x [top, bottom - 1]`.
	pub const fn clamp_point(self, pt: Point) -> Point {
		if self.is_empty() {
			return pt;
		}
		let max_x = self.right - 1;
		let max_y = self.bottom - 1;
		let x = if pt.x < self.left {
			self.left
		} else if pt.x > max_x {
			max_x
		} else {
			pt.x
		};
		let y = if pt.y < self.top {
			self.top
		} else if pt.y > max_y {
			max_y
		} else {
			pt.y
		};
		Point { x, y }
	}
}

// ---------------------------------------------------------------------------
// GdiHandleTable: [unique:8 | type:5 | index:16] with O(1) free-list
// ---------------------------------------------------------------------------

/// Bit layout constants for `GdiHandle`: `[unique:8 | type:5 | index:16]`.
pub const GDI_INDEX_MASK: u32 = 0x0000_FFFF;
pub const GDI_TYPE_SHIFT: u32 = 16;
pub const GDI_TYPE_MASK: u32 = 0x1F;
pub const GDI_UNIQUE_SHIFT: u32 = 21;
pub const GDI_UNIQUE_MASK: u32 = 0xFF;
/// Flag bit marking a shared stock GDI object (immutable, process-independent).
pub const GDI_STOCK_BIT: u32 = 1 << 29;

/// Default maximum GDI handles per process (matches Windows `GDIProcessHandleQuota`).
pub const DEFAULT_GDI_PROCESS_QUOTA: u32 = 10_000;
/// Maximum table slots addressable by the 16-bit index field.
pub const MAX_GDI_TABLE_ENTRIES: usize = 65_536;

/// 5-bit GDI kernel object type tag (values `1..=31`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum GdiObjType {
	Dc = 1,
	Region = 4,
	Bitmap = 5,
	Palette = 8,
	Font = 10,
	Brush = 16,
	MetaDc = 17,
	Pen = 18,
	ExtPen = 19,
	EnhMetaFile = 20,
	ColorSpace = 21,
	Surface = 22,
}

impl GdiObjType {
	pub const fn from_raw(raw: u8) -> Option<Self> {
		match raw {
			1 => Some(Self::Dc),
			4 => Some(Self::Region),
			5 => Some(Self::Bitmap),
			8 => Some(Self::Palette),
			10 => Some(Self::Font),
			16 => Some(Self::Brush),
			17 => Some(Self::MetaDc),
			18 => Some(Self::Pen),
			19 => Some(Self::ExtPen),
			20 => Some(Self::EnhMetaFile),
			21 => Some(Self::ColorSpace),
			22 => Some(Self::Surface),
			_ => None,
		}
	}
}

/// Encoded GDI kernel handle: `[stock:1 | unique:8 | type:5 | index:16]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct GdiHandle(pub u32);

impl GdiHandle {
	pub const NULL: Self = Self(0);

	pub const fn encode(index: u16, obj_type: GdiObjType, unique: u8, stock: bool) -> Self {
		let mut bits = (index as u32)
			| (((obj_type as u32) & GDI_TYPE_MASK) << GDI_TYPE_SHIFT)
			| (((unique as u32) & GDI_UNIQUE_MASK) << GDI_UNIQUE_SHIFT);
		if stock {
			bits |= GDI_STOCK_BIT;
		}
		Self(bits)
	}

	pub const fn is_null(self) -> bool {
		self.0 == 0
	}

	pub const fn index(self) -> u16 {
		(self.0 & GDI_INDEX_MASK) as u16
	}

	pub const fn obj_type_raw(self) -> u8 {
		((self.0 >> GDI_TYPE_SHIFT) & GDI_TYPE_MASK) as u8
	}

	pub const fn obj_type(self) -> Option<GdiObjType> {
		GdiObjType::from_raw(self.obj_type_raw())
	}

	pub const fn unique(self) -> u8 {
		((self.0 >> GDI_UNIQUE_SHIFT) & GDI_UNIQUE_MASK) as u8
	}

	pub const fn is_stock(self) -> bool {
		(self.0 & GDI_STOCK_BIT) != 0
	}
}

/// Typed payload stored for a live GDI kernel object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GdiObjectPayload {
	Dc {
		hwnd: u32,
		clip_rect: Option<Rect>,
		selected_bitmap: GdiHandle,
		selected_brush: GdiHandle,
		selected_pen: GdiHandle,
		selected_font: GdiHandle,
	},
	Bitmap {
		width: u32,
		height: u32,
		bpp: u16,
		pitch: u32,
	},
	Brush {
		color_rgb: u32,
	},
	Pen {
		width: u32,
		color_rgb: u32,
		style: u32,
	},
	Font {
		height: i32,
		weight: u32,
	},
	Region {
		bounds: Rect,
	},
	Palette {
		entries: u16,
	},
	Surface {
		width: u32,
		height: u32,
		gpu_va: u64,
	},
	Generic(u64),
}

/// Metadata for a live entry in `GdiHandleTable`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GdiEntry {
	pub handle: GdiHandle,
	pub obj_type: GdiObjType,
	pub owner_pid: u32,
	pub stock: bool,
	pub ref_count: u32,
	pub payload: GdiObjectPayload,
}

#[derive(Debug, Clone)]
enum TableSlot {
	Vacant {
		unique: u8,
		next_free: Option<u16>,
	},
	Occupied {
		unique: u8,
		entry: GdiEntry,
	},
}

/// Kernel GDI handle table (`win32kbase!gpGdiSharedMemory` / handle manager).
///
/// Provides O(1) allocation and reclamation via an intrusive free-list,
/// generation-checked handle lookup, per-process quota enforcement, and
/// ownership checks.
#[derive(Debug)]
pub struct GdiHandleTable {
	slots: Vec<TableSlot>,
	free_head: Option<u16>,
	max_entries: usize,
	per_process_quota: u32,
	process_counts: BTreeMap<u32, u32>,
	active_count: usize,
}

impl GdiHandleTable {
	pub fn new() -> Self {
		Self::with_limits(MAX_GDI_TABLE_ENTRIES, DEFAULT_GDI_PROCESS_QUOTA)
	}

	pub fn with_limits(max_entries: usize, per_process_quota: u32) -> Self {
		let clamped = max_entries.clamp(1, MAX_GDI_TABLE_ENTRIES);
		Self {
			slots: Vec::new(),
			free_head: None,
			max_entries: clamped,
			per_process_quota,
			process_counts: BTreeMap::new(),
			active_count: 0,
		}
	}

	pub const fn active_count(&self) -> usize {
		self.active_count
	}

	pub const fn per_process_quota(&self) -> u32 {
		self.per_process_quota
	}

	pub fn process_handle_count(&self, pid: u32) -> u32 {
		self.process_counts.get(&pid).copied().unwrap_or(0)
	}

	/// Allocates a process-owned GDI object handle in O(1) time.
	pub fn alloc_handle(
		&mut self,
		owner_pid: u32,
		obj_type: GdiObjType,
		payload: GdiObjectPayload,
	) -> Result<GdiHandle, Win32kError> {
		if owner_pid != 0 {
			let count = self.process_handle_count(owner_pid);
			if count >= self.per_process_quota {
				return Err(Win32kError::QuotaExceeded);
			}
		}
		let handle = self.alloc_slot(owner_pid, obj_type, false, payload)?;
		if owner_pid != 0 {
			*self.process_counts.entry(owner_pid).or_insert(0) += 1;
		}
		Ok(handle)
	}

	/// Allocates a shared stock GDI object (owner PID 0, readable by all processes,
	/// cannot be freed by user processes).
	pub fn alloc_stock_handle(
		&mut self,
		obj_type: GdiObjType,
		payload: GdiObjectPayload,
	) -> Result<GdiHandle, Win32kError> {
		self.alloc_slot(0, obj_type, true, payload)
	}

	fn alloc_slot(
		&mut self,
		owner_pid: u32,
		obj_type: GdiObjType,
		stock: bool,
		payload: GdiObjectPayload,
	) -> Result<GdiHandle, Win32kError> {
		if let Some(idx) = self.free_head {
			let slot_idx = idx as usize;
			let (unique, next_free) = match self.slots.get(slot_idx) {
				Some(TableSlot::Vacant { unique, next_free }) => (*unique, *next_free),
				_ => return Err(Win32kError::InvalidState),
			};
			self.free_head = next_free;
			let handle = GdiHandle::encode(idx, obj_type, unique, stock);
			let entry = GdiEntry {
				handle,
				obj_type,
				owner_pid,
				stock,
				ref_count: 1,
				payload,
			};
			self.slots[slot_idx] = TableSlot::Occupied { unique, entry };
			self.active_count += 1;
			return Ok(handle);
		}

		if self.slots.len() >= self.max_entries {
			return Err(Win32kError::TableFull);
		}
		let idx = self.slots.len() as u16;
		let unique = 1u8;
		let handle = GdiHandle::encode(idx, obj_type, unique, stock);
		let entry = GdiEntry {
			handle,
			obj_type,
			owner_pid,
			stock,
			ref_count: 1,
			payload,
		};
		self.slots.push(TableSlot::Occupied { unique, entry });
		self.active_count += 1;
		Ok(handle)
	}

	/// Looks up a GDI object, verifying generation, type tag, and caller ownership.
	///
	/// Kernel caller (`caller_pid == 0`) or stock objects bypass process ownership.
	pub fn get(&self, handle: GdiHandle, caller_pid: u32) -> Result<&GdiEntry, Win32kError> {
		let entry = self.validate_entry(handle)?;
		if !entry.stock && caller_pid != 0 && entry.owner_pid != caller_pid {
			return Err(Win32kError::AccessDenied);
		}
		Ok(entry)
	}

	/// Mutable lookup with generation, type tag, and ownership checks.
	/// Stock objects cannot be mutated by non-kernel callers.
	pub fn get_mut(
		&mut self,
		handle: GdiHandle,
		caller_pid: u32,
	) -> Result<&mut GdiEntry, Win32kError> {
		let idx = handle.index() as usize;
		let Some(TableSlot::Occupied { unique, entry }) = self.slots.get_mut(idx) else {
			return Err(Win32kError::InvalidHandle);
		};
		if *unique != handle.unique() || Some(entry.obj_type) != handle.obj_type() {
			return Err(Win32kError::InvalidHandle);
		}
		if handle.is_stock() != entry.stock {
			return Err(Win32kError::InvalidHandle);
		}
		if caller_pid != 0 && (entry.stock || entry.owner_pid != caller_pid) {
			return Err(Win32kError::AccessDenied);
		}
		Ok(entry)
	}

	/// Frees a GDI handle in O(1) time, advancing its reuse counter and pushing
	/// the slot onto the intrusive free-list.
	pub fn free_handle(&mut self, handle: GdiHandle, caller_pid: u32) -> Result<(), Win32kError> {
		let idx = handle.index();
		let slot_idx = idx as usize;
		let (cur_unique, owner_pid) = match self.slots.get(slot_idx) {
			Some(TableSlot::Occupied { unique, entry }) => {
				if *unique != handle.unique()
					|| Some(entry.obj_type) != handle.obj_type()
					|| handle.is_stock() != entry.stock
				{
					return Err(Win32kError::InvalidHandle);
				}
				if entry.stock && caller_pid != 0 {
					return Err(Win32kError::AccessDenied);
				}
				if !entry.stock && caller_pid != 0 && entry.owner_pid != caller_pid {
					return Err(Win32kError::AccessDenied);
				}
				(*unique, entry.owner_pid)
			}
			_ => return Err(Win32kError::InvalidHandle),
		};

		let next_unique = next_unique_counter(cur_unique);
		self.slots[slot_idx] = TableSlot::Vacant {
			unique: next_unique,
			next_free: self.free_head,
		};
		self.free_head = Some(idx);
		self.active_count = self.active_count.saturating_sub(1);

		if owner_pid != 0 {
			if let Some(count) = self.process_counts.get_mut(&owner_pid) {
				*count = count.saturating_sub(1);
				if *count == 0 {
					self.process_counts.remove(&owner_pid);
				}
			}
		}
		Ok(())
	}

	/// Reclaims all non-stock handles owned by `pid` on process termination.
	pub fn cleanup_process(&mut self, pid: u32) -> u32 {
		if pid == 0 {
			return 0;
		}
		let mut freed = 0u32;
		for idx in 0..self.slots.len() {
			let should_free = matches!(
				self.slots[idx],
				TableSlot::Occupied { ref entry, .. } if !entry.stock && entry.owner_pid == pid
			);
			if should_free {
				let cur_unique = match self.slots[idx] {
					TableSlot::Occupied { unique, .. } => unique,
					_ => 1,
				};
				self.slots[idx] = TableSlot::Vacant {
					unique: next_unique_counter(cur_unique),
					next_free: self.free_head,
				};
				self.free_head = Some(idx as u16);
				self.active_count = self.active_count.saturating_sub(1);
				freed += 1;
			}
		}
		self.process_counts.remove(&pid);
		freed
	}

	fn validate_entry(&self, handle: GdiHandle) -> Result<&GdiEntry, Win32kError> {
		if handle.is_null() {
			return Err(Win32kError::InvalidHandle);
		}
		let idx = handle.index() as usize;
		let Some(TableSlot::Occupied { unique, entry }) = self.slots.get(idx) else {
			return Err(Win32kError::InvalidHandle);
		};
		if *unique != handle.unique()
			|| Some(entry.obj_type) != handle.obj_type()
			|| handle.is_stock() != entry.stock
		{
			return Err(Win32kError::InvalidHandle);
		}
		Ok(entry)
	}
}

impl Default for GdiHandleTable {
	fn default() -> Self {
		Self::new()
	}
}

const fn next_unique_counter(current: u8) -> u8 {
	let next = current.wrapping_add(1);
	if next == 0 { 1 } else { next }
}

// ---------------------------------------------------------------------------
// PdevDisplay: Active mode, monitors, DPI, and dirty-region accumulator
// ---------------------------------------------------------------------------

/// Maximum distinct dirty rectangles retained before coalescing into their union.
pub const MAX_DIRTY_RECTS: usize = 16;

/// Display timing and pixel format mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DisplayMode {
	pub width: u32,
	pub height: u32,
	pub bpp: u16,
	pub refresh_hz: u32,
}

impl DisplayMode {
	pub const fn new(width: u32, height: u32, bpp: u16, refresh_hz: u32) -> Self {
		Self {
			width,
			height,
			bpp,
			refresh_hz,
		}
	}

	pub const fn is_valid(self) -> bool {
		self.width > 0
			&& self.height > 0
			&& (self.bpp == 16 || self.bpp == 24 || self.bpp == 32)
			&& self.refresh_hz > 0
	}

	pub const fn pitch_bytes(self) -> u32 {
		self.width.saturating_mul((self.bpp as u32) / 8)
	}
}

/// Physical or virtual monitor descriptor attached to a `PdevDisplay`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorInfo {
	pub id: u32,
	pub rect: Rect,
	pub work_area: Rect,
	pub dpi_x: u32,
	pub dpi_y: u32,
	pub is_primary: bool,
}

/// Coalescing dirty-region accumulator for compositor / scanout updates.
#[derive(Debug, Clone, Default)]
pub struct DirtyRegion {
	rects: Vec<Rect>,
	generation: u64,
}

impl DirtyRegion {
	pub fn new() -> Self {
		Self {
			rects: Vec::new(),
			generation: 0,
		}
	}

	pub fn is_dirty(&self) -> bool {
		!self.rects.is_empty()
	}

	pub const fn generation(&self) -> u64 {
		self.generation
	}

	pub fn rects(&self) -> &[Rect] {
		&self.rects
	}

	pub fn bounding_rect(&self) -> Option<Rect> {
		let mut iter = self.rects.iter().copied();
		let first = iter.next()?;
		Some(iter.fold(first, |acc, r| acc.union(r)))
	}

	/// Adds a dirty rectangle clipped to `bounds`, coalescing overlapping or
	/// touching rectangles and collapsing to a single union if the list exceeds
	/// `MAX_DIRTY_RECTS`.
	pub fn add_rect(&mut self, rect: Rect, bounds: Rect) {
		let Some(mut clipped) = rect.intersect(bounds) else {
			return;
		};
		self.generation = self.generation.wrapping_add(1);

		// Merge any existing rects that overlap or touch the incoming rect.
		let mut i = 0;
		while i < self.rects.len() {
			if self.rects[i].intersects_or_touches(clipped) {
				clipped = clipped.union(self.rects[i]);
				self.rects.swap_remove(i);
			} else {
				i += 1;
			}
		}
		self.rects.push(clipped);

		if self.rects.len() > MAX_DIRTY_RECTS {
			if let Some(all) = self.bounding_rect() {
				self.rects.clear();
				self.rects.push(all);
			}
		}
	}

	pub fn take_rects(&mut self) -> Vec<Rect> {
		core::mem::take(&mut self.rects)
	}

	pub fn clear(&mut self) {
		self.rects.clear();
	}
}

/// Physical Device (`PDEV`) display state managed by `win32kbase.sys`.
#[derive(Debug, Clone)]
pub struct PdevDisplay {
	mode: DisplayMode,
	monitors: Vec<MonitorInfo>,
	dpi_x: u32,
	dpi_y: u32,
	dirty: DirtyRegion,
}

impl PdevDisplay {
	/// Creates a `PdevDisplay` with a single primary monitor at the given mode and 96 DPI.
	pub fn new(mode: DisplayMode) -> Result<Self, Win32kError> {
		if !mode.is_valid() {
			return Err(Win32kError::InvalidParameter);
		}
		let rect = Rect::from_xywh(0, 0, mode.width as i32, mode.height as i32);
		let primary = MonitorInfo {
			id: 1,
			rect,
			work_area: rect,
			dpi_x: 96,
			dpi_y: 96,
			is_primary: true,
		};
		Ok(Self {
			mode,
			monitors: alloc::vec![primary],
			dpi_x: 96,
			dpi_y: 96,
			dirty: DirtyRegion::new(),
		})
	}

	pub const fn active_mode(&self) -> DisplayMode {
		self.mode
	}

	pub fn set_mode(&mut self, mode: DisplayMode) -> Result<(), Win32kError> {
		if !mode.is_valid() {
			return Err(Win32kError::InvalidParameter);
		}
		self.mode = mode;
		let primary_rect = Rect::from_xywh(0, 0, mode.width as i32, mode.height as i32);
		if let Some(m) = self.monitors.iter_mut().find(|m| m.is_primary) {
			m.rect = primary_rect;
			m.work_area = primary_rect;
		}
		self.invalidate_all();
		Ok(())
	}

	pub fn monitors(&self) -> &[MonitorInfo] {
		&self.monitors
	}

	pub fn add_monitor(&mut self, monitor: MonitorInfo) -> Result<(), Win32kError> {
		if monitor.rect.is_empty() || monitor.dpi_x == 0 || monitor.dpi_y == 0 {
			return Err(Win32kError::InvalidParameter);
		}
		if self.monitors.iter().any(|m| m.id == monitor.id) {
			return Err(Win32kError::AlreadyExists);
		}
		if monitor.is_primary {
			for m in &mut self.monitors {
				m.is_primary = false;
			}
		}
		self.monitors.push(monitor);
		self.invalidate_rect(monitor.rect);
		Ok(())
	}

	pub fn virtual_rect(&self) -> Rect {
		let mut iter = self.monitors.iter().map(|m| m.rect);
		let Some(first) = iter.next() else {
			return Rect::from_xywh(0, 0, self.mode.width as i32, self.mode.height as i32);
		};
		iter.fold(first, |acc, r| acc.union(r))
	}

	pub fn monitor_from_point(&self, pt: Point) -> Option<&MonitorInfo> {
		self.monitors
			.iter()
			.find(|m| m.rect.contains_point(pt))
			.or_else(|| self.monitors.iter().find(|m| m.is_primary))
	}

	pub const fn dpi(&self) -> (u32, u32) {
		(self.dpi_x, self.dpi_y)
	}

	pub const fn scale_percent(&self) -> u32 {
		(self.dpi_x * 100) / 96
	}

	pub fn set_dpi(&mut self, dpi_x: u32, dpi_y: u32) -> Result<(), Win32kError> {
		if dpi_x < 48 || dpi_y < 48 || dpi_x > 960 || dpi_y > 960 {
			return Err(Win32kError::InvalidParameter);
		}
		self.dpi_x = dpi_x;
		self.dpi_y = dpi_y;
		if let Some(m) = self.monitors.iter_mut().find(|m| m.is_primary) {
			m.dpi_x = dpi_x;
			m.dpi_y = dpi_y;
		}
		self.invalidate_all();
		Ok(())
	}

	pub fn invalidate_rect(&mut self, rect: Rect) {
		let bounds = self.virtual_rect();
		self.dirty.add_rect(rect, bounds);
	}

	pub fn invalidate_all(&mut self) {
		let bounds = self.virtual_rect();
		self.dirty.add_rect(bounds, bounds);
	}

	pub fn dirty_region(&self) -> &DirtyRegion {
		&self.dirty
	}

	pub fn take_dirty_rects(&mut self) -> Vec<Rect> {
		self.dirty.take_rects()
	}
}

// ---------------------------------------------------------------------------
// GlobalInputState: gpsi, gptCursorAsync, grcCursorClip, raw HID state
// ---------------------------------------------------------------------------

pub const MOUSE_BTN_LEFT: u8 = 0x01;
pub const MOUSE_BTN_RIGHT: u8 = 0x02;
pub const MOUSE_BTN_MIDDLE: u8 = 0x04;
pub const MOUSE_BTN_X1: u8 = 0x08;
pub const MOUSE_BTN_X2: u8 = 0x10;

pub const KEY_STATE_DOWN: u8 = 0x80;
pub const KEY_STATE_PRESSED_SINCE_QUERY: u8 = 0x01;

pub const MAX_RAW_INPUT_QUEUE: usize = 512;

/// `gpsi` (`tagSERVERINFO`) global desktop and input metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GpsiMetrics {
	pub primary_width: u32,
	pub primary_height: u32,
	pub cursor_width: u32,
	pub cursor_height: u32,
	pub double_click_ms: u32,
	pub double_click_cx: u32,
	pub double_click_cy: u32,
	pub key_repeat_delay_ms: u32,
	pub key_repeat_rate_hz: u32,
	pub last_input_tick_ms: u64,
}

impl Default for GpsiMetrics {
	fn default() -> Self {
		Self {
			primary_width: 1024,
			primary_height: 768,
			cursor_width: 32,
			cursor_height: 32,
			double_click_ms: 500,
			double_click_cx: 4,
			double_click_cy: 4,
			key_repeat_delay_ms: 500,
			key_repeat_rate_hz: 30,
			last_input_tick_ms: 0,
		}
	}
}

/// Raw hardware input event queued in `GlobalInputState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawInputEvent {
	Keyboard {
		vk: u8,
		scancode: u16,
		pressed: bool,
		timestamp_ms: u64,
	},
	MouseMove {
		x: i32,
		y: i32,
		dx: i32,
		dy: i32,
		absolute: bool,
		timestamp_ms: u64,
	},
	MouseButton {
		button_mask: u8,
		pressed: bool,
		x: i32,
		y: i32,
		timestamp_ms: u64,
	},
	MouseWheel {
		delta: i32,
		horizontal: bool,
		x: i32,
		y: i32,
		timestamp_ms: u64,
	},
}

/// Kernel global input state (`win32kbase!gpsi`, `gptCursorAsync`, `grcCursorClip`).
#[derive(Debug, Clone)]
pub struct GlobalInputState {
	pub gpsi: GpsiMetrics,
	pub gpt_cursor_async: Point,
	pub grc_cursor_clip: Option<Rect>,
	virtual_bounds: Rect,
	cursor_seq: u64,
	async_key_state: [u8; 256],
	key_toggle_state: [bool; 256],
	mouse_buttons: u8,
	raw_queue: VecDeque<RawInputEvent>,
}

impl GlobalInputState {
	pub fn new(virtual_bounds: Rect) -> Self {
		let mut gpsi = GpsiMetrics::default();
		gpsi.primary_width = virtual_bounds.width().max(0) as u32;
		gpsi.primary_height = virtual_bounds.height().max(0) as u32;
		let center = Point::new(
			virtual_bounds.left + virtual_bounds.width() / 2,
			virtual_bounds.top + virtual_bounds.height() / 2,
		);
		Self {
			gpsi,
			gpt_cursor_async: center,
			grc_cursor_clip: None,
			virtual_bounds,
			cursor_seq: 0,
			async_key_state: [0; 256],
			key_toggle_state: [false; 256],
			mouse_buttons: 0,
			raw_queue: VecDeque::new(),
		}
	}

	pub const fn cursor_seq(&self) -> u64 {
		self.cursor_seq
	}

	pub const fn mouse_buttons(&self) -> u8 {
		self.mouse_buttons
	}

	pub fn set_virtual_bounds(&mut self, bounds: Rect) {
		self.virtual_bounds = bounds;
		self.gpsi.primary_width = bounds.width().max(0) as u32;
		self.gpsi.primary_height = bounds.height().max(0) as u32;
		self.gpt_cursor_async = self.clamp_cursor(self.gpt_cursor_async);
	}

	/// Sets or clears `grcCursorClip` (`ClipCursor`), immediately clamping
	/// `gptCursorAsync` into the new clip rectangle.
	pub fn set_cursor_clip(&mut self, clip: Option<Rect>) -> Result<(), Win32kError> {
		if let Some(rc) = clip {
			if rc.is_empty() {
				return Err(Win32kError::InvalidParameter);
			}
			self.grc_cursor_clip = rc.intersect(self.virtual_bounds).or(Some(rc));
		} else {
			self.grc_cursor_clip = None;
		}
		self.gpt_cursor_async = self.clamp_cursor(self.gpt_cursor_async);
		self.cursor_seq = self.cursor_seq.wrapping_add(1);
		Ok(())
	}

	/// Zero-latency absolute cursor update (updates `gptCursorAsync` directly
	/// without waiting for any message queue round-trip).
	pub fn set_cursor_pos_absolute(&mut self, x: i32, y: i32, timestamp_ms: u64) -> Point {
		let prev = self.gpt_cursor_async;
		let next = self.clamp_cursor(Point::new(x, y));
		self.gpt_cursor_async = next;
		self.cursor_seq = self.cursor_seq.wrapping_add(1);
		self.gpsi.last_input_tick_ms = timestamp_ms;
		self.push_raw_event(RawInputEvent::MouseMove {
			x: next.x,
			y: next.y,
			dx: next.x.saturating_sub(prev.x),
			dy: next.y.saturating_sub(prev.y),
			absolute: true,
			timestamp_ms,
		});
		next
	}

	/// Relative cursor delta update, clamped to `grcCursorClip` or virtual bounds.
	pub fn move_cursor_relative(&mut self, dx: i32, dy: i32, timestamp_ms: u64) -> Point {
		let target = Point::new(
			self.gpt_cursor_async.x.saturating_add(dx),
			self.gpt_cursor_async.y.saturating_add(dy),
		);
		let next = self.clamp_cursor(target);
		self.gpt_cursor_async = next;
		self.cursor_seq = self.cursor_seq.wrapping_add(1);
		self.gpsi.last_input_tick_ms = timestamp_ms;
		self.push_raw_event(RawInputEvent::MouseMove {
			x: next.x,
			y: next.y,
			dx,
			dy,
			absolute: false,
			timestamp_ms,
		});
		next
	}

	/// Injects a raw keyboard make/break event into the global async key table.
	pub fn inject_key_event(&mut self, vk: u8, scancode: u16, pressed: bool, timestamp_ms: u64) {
		let idx = vk as usize;
		if pressed {
			let was_down = (self.async_key_state[idx] & KEY_STATE_DOWN) != 0;
			self.async_key_state[idx] |= KEY_STATE_DOWN | KEY_STATE_PRESSED_SINCE_QUERY;
			if !was_down {
				self.key_toggle_state[idx] = !self.key_toggle_state[idx];
			}
		} else {
			self.async_key_state[idx] &= !KEY_STATE_DOWN;
		}
		self.gpsi.last_input_tick_ms = timestamp_ms;
		self.push_raw_event(RawInputEvent::Keyboard {
			vk,
			scancode,
			pressed,
			timestamp_ms,
		});
	}

	/// Injects a raw mouse button transition at the current `gptCursorAsync` position.
	pub fn inject_mouse_button(&mut self, button_mask: u8, pressed: bool, timestamp_ms: u64) {
		if pressed {
			self.mouse_buttons |= button_mask;
		} else {
			self.mouse_buttons &= !button_mask;
		}
		self.gpsi.last_input_tick_ms = timestamp_ms;
		self.push_raw_event(RawInputEvent::MouseButton {
			button_mask,
			pressed,
			x: self.gpt_cursor_async.x,
			y: self.gpt_cursor_async.y,
			timestamp_ms,
		});
	}

	/// Injects a vertical or horizontal mouse wheel event.
	pub fn inject_mouse_wheel(&mut self, delta: i32, horizontal: bool, timestamp_ms: u64) {
		self.gpsi.last_input_tick_ms = timestamp_ms;
		self.push_raw_event(RawInputEvent::MouseWheel {
			delta,
			horizontal,
			x: self.gpt_cursor_async.x,
			y: self.gpt_cursor_async.y,
			timestamp_ms,
		});
	}

	/// Matches `NtUserGetAsyncKeyState`: bit 15 (`0x8000`) is set if currently down,
	/// bit 0 (`0x0001`) is set if pressed since the previous query (and cleared on read).
	pub fn get_async_key_state(&mut self, vk: u8) -> u16 {
		let idx = vk as usize;
		let raw = self.async_key_state[idx];
		self.async_key_state[idx] &= !KEY_STATE_PRESSED_SINCE_QUERY;
		let mut result = 0u16;
		if (raw & KEY_STATE_DOWN) != 0 {
			result |= 0x8000;
		}
		if (raw & KEY_STATE_PRESSED_SINCE_QUERY) != 0 {
			result |= 0x0001;
		}
		result
	}

	pub const fn is_key_down(&self, vk: u8) -> bool {
		(self.async_key_state[vk as usize] & KEY_STATE_DOWN) != 0
	}

	pub const fn is_key_toggled(&self, vk: u8) -> bool {
		self.key_toggle_state[vk as usize]
	}

	pub fn drain_raw_input(&mut self) -> Vec<RawInputEvent> {
		self.raw_queue.drain(..).collect()
	}

	pub fn pending_raw_input_count(&self) -> usize {
		self.raw_queue.len()
	}

	fn clamp_cursor(&self, pt: Point) -> Point {
		if let Some(clip) = self.grc_cursor_clip {
			clip.clamp_point(pt)
		} else {
			self.virtual_bounds.clamp_point(pt)
		}
	}

	fn push_raw_event(&mut self, ev: RawInputEvent) {
		if self.raw_queue.len() >= MAX_RAW_INPUT_QUEUE {
			self.raw_queue.pop_front();
		}
		self.raw_queue.push_back(ev);
	}
}
