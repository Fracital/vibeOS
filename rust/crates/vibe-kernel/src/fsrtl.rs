//! NT File System Runtime Library (`FsRtl*`) top-level re-export and tests.
//!
//! Provides `fsrtl_is_name_in_expression`, `FileLock` (`check_lock_for_read_access` /
//! `check_lock_for_write_access`), `LargeMcb`, `fsrtl_dissect_name`, and
//! `NotifyList` (`fsrtl_notify_full_change_directory` / `fsrtl_notify_full_report_change`).

pub use crate::nt::io_cc::fsrtl::*;

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::STATUS_SUCCESS;

	#[test]
	fn dissect_name_handles_leading_slash_nested_and_single_component() {
		assert_eq!(
			fsrtl_dissect_name("\\Windows\\System32\\ntdll.dll"),
			("Windows", "System32\\ntdll.dll")
		);
		assert_eq!(fsrtl_dissect_name("System32\\ntdll.dll"), ("System32", "ntdll.dll"));
		assert_eq!(fsrtl_dissect_name("ntdll.dll"), ("ntdll.dll", ""));
		assert_eq!(fsrtl_dissect_name("\\"), ("", ""));
		assert_eq!(fsrtl_dissect_name(""), ("", ""));
	}

	#[test]
	fn notify_full_change_directory_tree_filter_buffering_and_overflow() {
		let mut notify = NotifyList::new();

		// Watch 1: direct children of \Users\vida (watch_tree = false)
		let (w1, imm1) = notify.fsrtl_notify_full_change_directory(
			100,
			"\\Users\\vida",
			false,
			FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE,
			1024,
			true,
		);
		assert!(imm1.is_none());

		// Watch 2: recursive watch of \Users (watch_tree = true), tiny buffer for overflow test
		let (w2, imm2) = notify.fsrtl_notify_full_change_directory(
			200,
			"\\Users",
			true,
			FILE_NOTIFY_CHANGE_FILE_NAME,
			40,
			true,
		);
		assert!(imm2.is_none());

		// Nested file creation under \Users\vida\sub\a.txt:
		// Watch 1 ignores it (watch_tree = false); Watch 2 fires immediately.
		let c1 = notify.fsrtl_notify_full_report_change(
			"\\USERS\\VIDA\\sub\\a.txt",
			FILE_NOTIFY_CHANGE_FILE_NAME,
			FILE_ACTION_ADDED,
		);
		assert_eq!(c1.len(), 1);
		assert_eq!(c1[0].watch_id, w2);
		assert_eq!(c1[0].status, STATUS_SUCCESS);
		assert_eq!(c1[0].entries[0].file_name, "VIDA\\sub\\a.txt");

		// Direct child file under \Users\vida\doc.txt fires Watch 1 and buffers on unarmed Watch 2.
		let c2 = notify.fsrtl_notify_full_report_change(
			"\\Users\\vida\\doc.txt",
			FILE_NOTIFY_CHANGE_FILE_NAME,
			FILE_ACTION_ADDED,
		);
		assert_eq!(c2.len(), 1);
		assert_eq!(c2[0].watch_id, w1);
		assert_eq!(c2[0].entries[0].file_name, "doc.txt");

		// Encode FILE_NOTIFY_INFORMATION and check 4-byte aligned binary layout.
		let encoded = encode_file_notify_information(&c2[0].entries);
		assert_eq!(u32::from_le_bytes(encoded[0..4].try_into().unwrap()), 0);
		assert_eq!(
			u32::from_le_bytes(encoded[4..8].try_into().unwrap()),
			FILE_ACTION_ADDED
		);
		assert_eq!(
			u32::from_le_bytes(encoded[8..12].try_into().unwrap()),
			("doc.txt".len() * 2) as u32
		);
		assert_eq!(encoded.len() % 4, 0);

		// Overflow Watch 2's 40-byte buffer while unarmed, then re-arm -> STATUS_NOTIFY_ENUM_DIR.
		notify.fsrtl_notify_full_report_change(
			"\\Users\\vida\\another_long_filename.txt",
			FILE_NOTIFY_CHANGE_FILE_NAME,
			FILE_ACTION_MODIFIED,
		);
		let (_, drained) = notify.fsrtl_notify_full_change_directory(
			200,
			"\\Users",
			true,
			FILE_NOTIFY_CHANGE_FILE_NAME,
			40,
			true,
		);
		let drained = drained.expect("overflow should return immediately");
		assert_eq!(drained.status, STATUS_NOTIFY_ENUM_DIR);

		// Cleanup removes watch cleanly.
		notify.fsrtl_notify_cleanup(100);
		notify.fsrtl_notify_cleanup(200);
		assert_eq!(notify.active_watch_count(), 0);
	}
}
