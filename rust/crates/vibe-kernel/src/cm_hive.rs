//! Binary Windows Registry Hive (`regf` / `hbin` / `nk` / `vk` / `lf`/`lh`/`li`/`ri` / `db`)
//! top-level re-export and tests.

pub use crate::nt::se_ps_po::regf::*;

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec::Vec;

	#[test]
	fn regf_big_data_db_cell_roundtrip_over_16kib() {
		let mut hive = CmHive::new("CMI-CreateHive");
		hive.file_name = alloc::string::String::from("SYSTEM");

		// 40,000-byte binary blob spans 3 `db` segments (16344 + 16344 + 7312).
		let big_blob: Vec<u8> = (0..40_000usize).map(|i| ((i * 31 + 7) & 0xFF) as u8).collect();
		hive.set_value(
			"ControlSet001\\Control\\Session Manager",
			"LargeFirmwareTable",
			CmValue::Binary(big_blob.clone()),
		);
		hive.set_value(
			"ControlSet001\\Control\\Session Manager",
			"BootExecute",
			CmValue::MultiSz(alloc::vec![alloc::string::String::from("autocheck autochk *")]),
		);

		let serialized = hive.serialize();
		assert_eq!(&serialized[0..4], b"regf");
		assert_eq!(
			regf_checksum(&serialized[..512]),
			u32::from_le_bytes(serialized[0x1FC..0x200].try_into().unwrap())
		);
		assert!((serialized.len() - REGF_HEADER_SIZE) % HBIN_ALIGN == 0);

		let parsed = CmHive::parse(&serialized).expect("valid big-data hive");
		assert_eq!(parsed.file_name, "SYSTEM");
		assert_eq!(
			parsed.get_value("ControlSet001\\Control\\Session Manager", "LargeFirmwareTable"),
			Some(&CmValue::Binary(big_blob))
		);
		assert_eq!(
			parsed.get_value("ControlSet001\\Control\\Session Manager", "BootExecute"),
			Some(&CmValue::MultiSz(alloc::vec![alloc::string::String::from(
				"autocheck autochk *"
			)]))
		);
	}
}
