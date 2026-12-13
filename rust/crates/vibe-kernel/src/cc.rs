//! NT Cache Manager (`Cc*`) top-level re-export and tests.
//!
//! Provides 256 KiB Virtual Address Control Blocks (`Vacb`), `SharedCacheMap`,
//! `cc_initialize_cache_map`, `cc_copy_read`, `cc_copy_write`, `cc_pin_data`,
//! `cc_unpin_data`, `cc_flush_cache`, `cc_purge_cache_section`, and dirty-page
//! lazy writer tracking.

pub use crate::nt::io_cc::cache::*;

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn purge_cache_section_respects_pins_and_discards_unpinned_views() {
		let mut store = MemoryBackingStore::new();
		store.insert_file(7, vec![0x11; VACB_MAPPING_GRANULARITY + 128]);

		let mut cc = CacheManager::new(8);
		cc.cc_initialize_cache_map(7, (VACB_MAPPING_GRANULARITY + 128) as u64, (VACB_MAPPING_GRANULARITY + 128) as u64)
			.unwrap();

		// Dirty view 0 and view 1 without flushing.
		cc.cc_copy_write(7, 0, &[0xAA; 8192], true, &mut store).unwrap();
		cc.cc_copy_write(7, VACB_MAPPING_GRANULARITY_U64, &[0xBB; 64], true, &mut store)
			.unwrap();
		assert_eq!(cc.dirty_vacb_count(), 2);
		assert_eq!(cc.dirty_page_count(), 3); // 2 pages in view 0 + 1 page in view 1

		// Pin view 0; purge covering view 0 must return Ok(false) and keep both views intact.
		let bcb = cc.cc_pin_data(7, 0, 64, true, &mut store).unwrap();
		assert!(!cc.cc_purge_cache_section(7, None, 0, false).unwrap());
		assert_eq!(cc.active_vacb_count(), 2);

		// Partial purge of view 1 only succeeds because view 1 is not pinned.
		assert!(cc
			.cc_purge_cache_section(7, Some(VACB_MAPPING_GRANULARITY_U64), 64, false)
			.unwrap());
		assert_eq!(cc.active_vacb_count(), 1);
		assert_eq!(cc.dirty_vacb_count(), 1);

		// Reading view 1 reloads original backing bytes (0x11) since purge discarded dirty data.
		let mut buf = [0u8; 4];
		cc.cc_copy_read(7, VACB_MAPPING_GRANULARITY_U64, &mut buf, true, &mut store)
			.unwrap();
		assert_eq!(buf, [0x11; 4]);

		// Unpin view 0 and purge everything with uninitialize_cache_maps = true.
		cc.cc_unpin_data(bcb).unwrap();
		assert!(cc.cc_purge_cache_section(7, None, 0, true).unwrap());
		assert_eq!(cc.active_vacb_count(), 0);
		assert!(cc.shared_cache_map(7).is_none());
	}
}
