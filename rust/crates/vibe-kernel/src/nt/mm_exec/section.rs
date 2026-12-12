//! NT Section Objects (`SectionManager`, `SectionObject`, `SectionFlags`).
//!
//! Implements pagefile-backed, file-backed, and PE image-backed sections along
//! with shared and copy-on-write cross-process view mapping (`NtCreateSection`,
//! `NtMapViewOfSection`, `NtUnmapViewOfSection`, `NtExtendSection`).

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

use super::pfn::{CowResult, PfnDatabase, PfnState};
use super::vad::{VadTree, VadType};
use super::{
	ALLOCATION_GRANULARITY, MmError, PAGE_EXECUTE_WRITECOPY, PAGE_SIZE, PAGE_WRITECOPY, align_down,
	align_up, is_valid_protect,
};

/// Section allocation attribute flags (`SEC_*`).
pub const SEC_FILE: u32 = 0x0080_0000;
pub const SEC_IMAGE: u32 = 0x0100_0000;
pub const SEC_RESERVE: u32 = 0x0400_0000;
pub const SEC_COMMIT: u32 = 0x0800_0000;
pub const SEC_NOCACHE: u32 = 0x1000_0000;

/// Bitmask wrapper for NT section allocation attributes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SectionFlags(pub u32);

impl SectionFlags {
	pub const COMMIT: Self = Self(SEC_COMMIT);
	pub const RESERVE: Self = Self(SEC_RESERVE);
	pub const IMAGE: Self = Self(SEC_IMAGE);
	pub const NOCACHE: Self = Self(SEC_NOCACHE);
	pub const FILE: Self = Self(SEC_FILE);

	pub const fn contains(self, flag: u32) -> bool {
		(self.0 & flag) != 0
	}

	pub const fn is_valid(self) -> bool {
		let allowed = SEC_FILE | SEC_IMAGE | SEC_RESERVE | SEC_COMMIT | SEC_NOCACHE;
		if (self.0 & !allowed) != 0 {
			return false;
		}
		let has_commit = (self.0 & SEC_COMMIT) != 0;
		let has_reserve = (self.0 & SEC_RESERVE) != 0;
		let has_image = (self.0 & SEC_IMAGE) != 0;
		// SEC_COMMIT and SEC_RESERVE are mutually exclusive.
		if has_commit && has_reserve {
			return false;
		}
		has_commit || has_reserve || has_image
	}
}

/// Backing store type for an NT section object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SectionBacking {
	/// Anonymous section backed by the system paging file.
	Pagefile,
	/// Data section backed by a file object handle/ID.
	File { file_id: u64, file_size: u64 },
	/// Executable PE image section backed by an image file.
	PeImage {
		image_base: u64,
		size_of_image: u64,
		entry_point_rva: u32,
	},
}

/// Sharing semantics when mapping a view of a section into a process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewShareMode {
	/// Writes modify the shared backing frames visible to all other shared views.
	Shared,
	/// Writes trigger copy-on-write privatization for the faulting process.
	CopyOnWrite,
}

/// A single mapped view of a section inside one process's address space.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MappedView {
	pub pid: u32,
	pub section_id: u64,
	pub base_address: u64,
	pub section_offset: u64,
	pub view_size: u64,
	pub protect: u32,
	pub share_mode: ViewShareMode,
	/// Maps view-relative page index (`0..view_pages`) to its physical PFN.
	pub page_pfns: BTreeMap<u64, u64>,
}

/// An NT Section Object (prototype PTEs and backing metadata).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectionObject {
	pub id: u64,
	pub name: Option<String>,
	pub max_size: u64,
	pub page_protection: u32,
	pub flags: SectionFlags,
	pub backing: SectionBacking,
	/// Prototype page table: maps section page index to backing PFN.
	pub shared_pages: BTreeMap<u64, u64>,
	pub active_views: usize,
}

/// Manages NT Section Objects and their mapped views across processes.
#[derive(Debug, Default)]
pub struct SectionManager {
	sections: BTreeMap<u64, SectionObject>,
	views: Vec<MappedView>,
	next_section_id: u64,
}

impl SectionManager {
	/// Creates an empty section manager.
	pub fn new() -> Self {
		Self {
			sections: BTreeMap::new(),
			views: Vec::new(),
			next_section_id: 1,
		}
	}

	/// Looks up a section object by ID.
	pub fn get_section(&self, section_id: u64) -> Option<&SectionObject> {
		self.sections.get(&section_id)
	}

	/// Returns all mapped views belonging to `pid`.
	pub fn views_for_process(&self, pid: u32) -> Vec<&MappedView> {
		self.views.iter().filter(|v| v.pid == pid).collect()
	}

	/// Implements `NtCreateSection`.
	///
	/// Supports pagefile-backed, file-backed, and PE image-backed sections.
	/// When `SEC_COMMIT` is set, backing pages are allocated immediately from
	/// `pfn_db` (rolling back cleanly on out-of-memory).
	pub fn nt_create_section(
		&mut self,
		name: Option<String>,
		max_size: u64,
		page_protection: u32,
		allocation_attributes: u32,
		backing: SectionBacking,
		pfn_db: &mut PfnDatabase,
	) -> Result<u64, MmError> {
		let flags = SectionFlags(allocation_attributes);
		if !flags.is_valid() || !is_valid_protect(page_protection) {
			return Err(MmError::InvalidParameter);
		}

		let effective_size = match &backing {
			SectionBacking::PeImage { size_of_image, .. } => {
				if !flags.contains(SEC_IMAGE) {
					return Err(MmError::InvalidParameter);
				}
				if max_size == 0 { *size_of_image } else { max_size }
			}
			SectionBacking::File { file_size, .. } => {
				if max_size == 0 { *file_size } else { max_size }
			}
			SectionBacking::Pagefile => {
				if flags.contains(SEC_IMAGE) {
					return Err(MmError::InvalidParameter);
				}
				max_size
			}
		};

		if effective_size == 0 {
			return Err(MmError::InvalidParameter);
		}
		let aligned_size = align_up(effective_size, PAGE_SIZE).ok_or(MmError::SectionTooBig)?;
		let page_count = aligned_size / PAGE_SIZE;

		let id = self.next_section_id;
		self.next_section_id = self.next_section_id.saturating_add(1);

		let mut shared_pages = BTreeMap::new();
		if flags.contains(SEC_COMMIT) {
			let mut allocated: Vec<u64> = Vec::new();
			for page_idx in 0..page_count {
				match pfn_db.allocate_zeroed_page() {
					Ok(pfn) => {
						if let Some(entry) = pfn_db.entry_mut(pfn) {
							entry.section_id = Some(id);
							entry.section_page_index = page_idx;
						}
						allocated.push(pfn);
						shared_pages.insert(page_idx, pfn);
					}
					Err(e) => {
						for pfn in allocated {
							let _ = pfn_db.release_share(pfn);
						}
						return Err(e);
					}
				}
			}
		}

		let section = SectionObject {
			id,
			name,
			max_size: aligned_size,
			page_protection,
			flags,
			backing,
			shared_pages,
			active_views: 0,
		};
		self.sections.insert(id, section);
		Ok(id)
	}

	/// Implements `NtMapViewOfSection`.
	///
	/// Maps `[section_offset, section_offset + view_size)` into `vad` for `pid`.
	/// `section_offset` must be 64 KiB aligned. `view_size == 0` maps through the
	/// end of the section. Returns `(mapped_base, mapped_size)`.
	#[allow(clippy::too_many_arguments)]
	pub fn nt_map_view_of_section(
		&mut self,
		section_id: u64,
		pid: u32,
		vad: &mut VadTree,
		pfn_db: &mut PfnDatabase,
		desired_base: u64,
		section_offset: u64,
		view_size: u64,
		protect: u32,
		share_mode: ViewShareMode,
	) -> Result<(u64, u64), MmError> {
		if !is_valid_protect(protect) || (section_offset & (ALLOCATION_GRANULARITY - 1)) != 0 {
			return Err(MmError::InvalidParameter);
		}
		let section = self.sections.get(&section_id).ok_or(MmError::InvalidHandle)?;
		if section_offset >= section.max_size {
			return Err(MmError::InvalidParameter);
		}
		let raw_size = if view_size == 0 {
			section.max_size - section_offset
		} else {
			view_size
		};
		let aligned_view_size = align_up(raw_size, PAGE_SIZE).ok_or(MmError::SectionTooBig)?;
		if section_offset
			.checked_add(aligned_view_size)
			.is_none_or(|end| end > section.max_size)
		{
			return Err(MmError::SectionTooBig);
		}

		let is_image = section.flags.contains(SEC_IMAGE);
		let vad_type = if is_image {
			VadType::ImageMap
		} else {
			VadType::MappedSection
		};
		let effective_desired = if desired_base == 0 {
			match section.backing {
				SectionBacking::PeImage { image_base, .. } => image_base,
				_ => 0,
			}
		} else {
			desired_base
		};

		// If the preferred PE image base collides, fall back to dynamic relocation (base 0).
		let (mapped_base, mapped_size) = match vad.reserve_section_view(
			effective_desired,
			aligned_view_size,
			false,
			protect,
			vad_type,
			section_id,
			section_offset,
		) {
			Ok(pair) => pair,
			Err(MmError::ConflictingAddresses) if desired_base == 0 && is_image => vad
				.reserve_section_view(
					0,
					aligned_view_size,
					false,
					protect,
					vad_type,
					section_id,
					section_offset,
				)?,
			Err(e) => return Err(e),
		};

		let start_page = section_offset / PAGE_SIZE;
		let page_count = mapped_size / PAGE_SIZE;
		let is_cow = share_mode == ViewShareMode::CopyOnWrite
			|| protect == PAGE_WRITECOPY
			|| protect == PAGE_EXECUTE_WRITECOPY;

		let mut view_pfns = BTreeMap::new();
		let mut newly_shared: Vec<u64> = Vec::new();

		let section_mut = self.sections.get_mut(&section_id).ok_or(MmError::InvalidHandle)?;
		for rel in 0..page_count {
			let sec_page = start_page + rel;
			let pfn = if let Some(&existing_pfn) = section_mut.shared_pages.get(&sec_page) {
				let state = pfn_db
					.entry(existing_pfn)
					.map(|e| e.state)
					.ok_or(MmError::NoMemory)?;
				match state {
					PfnState::Active => {
						pfn_db.add_share(existing_pfn)?;
					}
					PfnState::Standby | PfnState::Transition => {
						pfn_db.soft_fault_page(existing_pfn)?;
					}
					_ => {
						// Re-allocate if reclaimed from standby.
						let fresh = pfn_db.allocate_zeroed_page()?;
						if let Some(e) = pfn_db.entry_mut(fresh) {
							e.section_id = Some(section_id);
							e.section_page_index = sec_page;
						}
						section_mut.shared_pages.insert(sec_page, fresh);
						newly_shared.push(fresh);
						if is_cow {
							if let Some(e) = pfn_db.entry_mut(fresh) {
								e.copy_on_write = true;
							}
						}
						view_pfns.insert(rel, fresh);
						continue;
					}
				}
				newly_shared.push(existing_pfn);
				existing_pfn
			} else {
				match pfn_db.allocate_zeroed_page() {
					Ok(fresh) => {
						if let Some(e) = pfn_db.entry_mut(fresh) {
							e.section_id = Some(section_id);
							e.section_page_index = sec_page;
						}
						section_mut.shared_pages.insert(sec_page, fresh);
						newly_shared.push(fresh);
						fresh
					}
					Err(e) => {
						for p in newly_shared {
							let _ = pfn_db.release_share(p);
						}
						let _ = vad.unmap_section_view(mapped_base);
						return Err(e);
					}
				}
			};

			if is_cow {
				if let Some(e) = pfn_db.entry_mut(pfn) {
					e.copy_on_write = true;
				}
			}
			view_pfns.insert(rel, pfn);
		}

		section_mut.active_views += 1;
		self.views.push(MappedView {
			pid,
			section_id,
			base_address: mapped_base,
			section_offset,
			view_size: mapped_size,
			protect,
			share_mode,
			page_pfns: view_pfns,
		});

		Ok((mapped_base, mapped_size))
	}

	/// Implements `NtUnmapViewOfSection`.
	pub fn nt_unmap_view_of_section(
		&mut self,
		pid: u32,
		base_address: u64,
		vad: &mut VadTree,
		pfn_db: &mut PfnDatabase,
	) -> Result<(), MmError> {
		let pos = self
			.views
			.iter()
			.position(|v| {
				v.pid == pid
					&& base_address >= v.base_address
					&& base_address < v.base_address + v.view_size
			})
			.ok_or(MmError::NotMappedView)?;

		let view = self.views.swap_remove(pos);
		vad.unmap_section_view(view.base_address)?;
		for &pfn in view.page_pfns.values() {
			let _ = pfn_db.release_share(pfn);
		}
		if let Some(sec) = self.sections.get_mut(&view.section_id) {
			sec.active_views = sec.active_views.saturating_sub(1);
		}
		Ok(())
	}

	/// Implements `NtExtendSection`.
	///
	/// Grows a pagefile-backed or file-backed section to at least `new_size`
	/// (rounded up to `PAGE_SIZE`). Shrinking or extending `SEC_IMAGE` fails.
	pub fn nt_extend_section(&mut self, section_id: u64, new_size: u64) -> Result<u64, MmError> {
		let section = self
			.sections
			.get_mut(&section_id)
			.ok_or(MmError::InvalidHandle)?;
		if section.flags.contains(SEC_IMAGE) {
			return Err(MmError::InvalidParameter);
		}
		let aligned = align_up(new_size, PAGE_SIZE).ok_or(MmError::SectionTooBig)?;
		if aligned < section.max_size {
			return Err(MmError::InvalidParameter);
		}
		section.max_size = aligned;
		if let SectionBacking::File { file_size, .. } = &mut section.backing {
			if aligned > *file_size {
				*file_size = aligned;
			}
		}
		Ok(section.max_size)
	}

	/// Resolves a copy-on-write fault inside a process's mapped view, replacing
	/// that process's PFN entry with a private physical page while leaving other
	/// processes mapped to the original shared frame.
	pub fn handle_view_cow_fault(
		&mut self,
		pid: u32,
		fault_va: u64,
		pfn_db: &mut PfnDatabase,
	) -> Result<CowResult, MmError> {
		let page_va = align_down(fault_va, PAGE_SIZE);
		let view = self
			.views
			.iter_mut()
			.find(|v| {
				v.pid == pid && page_va >= v.base_address && page_va < v.base_address + v.view_size
			})
			.ok_or(MmError::NotMappedView)?;

		if view.share_mode != ViewShareMode::CopyOnWrite
			&& view.protect != PAGE_WRITECOPY
			&& view.protect != PAGE_EXECUTE_WRITECOPY
		{
			return Err(MmError::CowNotAllowed);
		}

		let rel_page = (page_va - view.base_address) / PAGE_SIZE;
		let old_pfn = *view.page_pfns.get(&rel_page).ok_or(MmError::NotCommitted)?;
		let result = pfn_db.resolve_cow_fault(old_pfn, pid, page_va)?;
		view.page_pfns.insert(rel_page, result.new_pfn);
		Ok(result)
	}

	/// Looks up the physical PFN mapped at `va` for `pid` across its section views.
	pub fn translate_view_va(&self, pid: u32, va: u64) -> Option<u64> {
		let page_va = align_down(va, PAGE_SIZE);
		let view = self
			.views
			.iter()
			.find(|v| v.pid == pid && page_va >= v.base_address && page_va < v.base_address + v.view_size)?;
		let rel_page = (page_va - view.base_address) / PAGE_SIZE;
		view.page_pfns.get(&rel_page).copied()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::mm_exec::{MEM_IMAGE, MEM_MAPPED, PAGE_EXECUTE_READ, PAGE_READWRITE};

	#[test]
	fn shared_and_cow_views_across_two_processes() {
		let mut pfn_db = PfnDatabase::new(32);
		let mut mgr = SectionManager::new();
		let mut vad_a = VadTree::new();
		let mut vad_b = VadTree::new();

		let sec_id = mgr
			.nt_create_section(
				Some(String::from("\\BaseNamedObjects\\SharedBuf")),
				2 * PAGE_SIZE,
				PAGE_READWRITE,
				SEC_COMMIT,
				SectionBacking::Pagefile,
				&mut pfn_db,
			)
			.unwrap();

		let (base_a, size_a) = mgr
			.nt_map_view_of_section(
				sec_id,
				10,
				&mut vad_a,
				&mut pfn_db,
				0,
				0,
				0,
				PAGE_READWRITE,
				ViewShareMode::Shared,
			)
			.unwrap();
		assert_eq!(size_a, 2 * PAGE_SIZE);

		let (base_b, _) = mgr
			.nt_map_view_of_section(
				sec_id,
				20,
				&mut vad_b,
				&mut pfn_db,
				0,
				0,
				0,
				PAGE_WRITECOPY,
				ViewShareMode::CopyOnWrite,
			)
			.unwrap();

		// Both processes initially point to the same physical PFN for page 0.
		let pfn_a0 = mgr.translate_view_va(10, base_a).unwrap();
		let pfn_b0 = mgr.translate_view_va(20, base_b).unwrap();
		assert_eq!(pfn_a0, pfn_b0);
		assert_eq!(vad_a.nt_query_virtual_memory(base_a).unwrap().mem_type, MEM_MAPPED);

		// Process B writes to page 0 -> COW splits into a private PFN for B.
		let cow = mgr.handle_view_cow_fault(20, base_b + 128, &mut pfn_db).unwrap();
		assert!(cow.copied);
		assert_eq!(mgr.translate_view_va(10, base_a).unwrap(), pfn_a0);
		assert_eq!(mgr.translate_view_va(20, base_b).unwrap(), cow.new_pfn);
		assert_ne!(pfn_a0, cow.new_pfn);

		// Unmap both views.
		mgr.nt_unmap_view_of_section(10, base_a, &mut vad_a, &mut pfn_db)
			.unwrap();
		mgr.nt_unmap_view_of_section(20, base_b, &mut vad_b, &mut pfn_db)
			.unwrap();
		assert_eq!(mgr.get_section(sec_id).unwrap().active_views, 0);
	}

	#[test]
	fn pe_image_section_relocates_on_collision_and_file_section_extends() {
		let mut pfn_db = PfnDatabase::new(32);
		let mut mgr = SectionManager::new();
		let mut vad = VadTree::new();

		let img_id = mgr
			.nt_create_section(
				Some(String::from("\\SystemRoot\\System32\\ntdll.dll")),
				0,
				PAGE_EXECUTE_READ,
				SEC_IMAGE,
				SectionBacking::PeImage {
					image_base: 0x0040_0000,
					size_of_image: 3 * PAGE_SIZE,
					entry_point_rva: 0x1000,
				},
				&mut pfn_db,
			)
			.unwrap();

		let (b1, _) = mgr
			.nt_map_view_of_section(
				img_id,
				1,
				&mut vad,
				&mut pfn_db,
				0,
				0,
				0,
				PAGE_EXECUTE_READ,
				ViewShareMode::CopyOnWrite,
			)
			.unwrap();
		assert_eq!(b1, 0x0040_0000);
		assert_eq!(vad.nt_query_virtual_memory(b1).unwrap().mem_type, MEM_IMAGE);

		// Second mapping into same process collides at 0x400000 and relocates dynamically.
		let (b2, _) = mgr
			.nt_map_view_of_section(
				img_id,
				1,
				&mut vad,
				&mut pfn_db,
				0,
				0,
				0,
				PAGE_EXECUTE_READ,
				ViewShareMode::CopyOnWrite,
			)
			.unwrap();
		assert_ne!(b2, b1);

		// Extending SEC_IMAGE is rejected.
		assert_eq!(mgr.nt_extend_section(img_id, 8 * PAGE_SIZE), Err(MmError::InvalidParameter));

		// File-backed SEC_RESERVE section can be extended.
		let file_sec = mgr
			.nt_create_section(
				None,
				PAGE_SIZE,
				PAGE_READWRITE,
				SEC_RESERVE | SEC_FILE,
				SectionBacking::File {
					file_id: 77,
					file_size: PAGE_SIZE,
				},
				&mut pfn_db,
			)
			.unwrap();
		let new_sz = mgr.nt_extend_section(file_sec, 4 * PAGE_SIZE).unwrap();
		assert_eq!(new_sz, 4 * PAGE_SIZE);
		assert_eq!(mgr.nt_extend_section(file_sec, PAGE_SIZE), Err(MmError::InvalidParameter));
	}
}
