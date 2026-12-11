//! Export directory: functions by ordinal, the name table, and forwarders.

use super::imports::read_name;
use super::{PeImage, DIR_EXPORT};

const MAX_FUNCTIONS: u32 = 65536;
/// Total bytes of export names and forwarder strings read; a corrupt table can point
/// every slot at one long string.
const MAX_TOTAL_NAME_BYTES: usize = 64 << 20;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExportFunction {
	/// Biased ordinal (Base + index).
	pub ordinal: u32,
	/// Function RVA, or the RVA of the forwarder string.
	pub rva: u32,
	/// "DLL.Name" or "DLL.#123" when the RVA points inside the export directory.
	pub forwarder: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExportName {
	pub name: String,
	/// Index into the export address table (unbiased).
	pub index: u16,
	/// Biased ordinal (Base + index).
	pub ordinal: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exports {
	pub characteristics: u32,
	pub time_date_stamp: u32,
	pub major_version: u16,
	pub minor_version: u16,
	pub name_rva: u32,
	pub dll_name: String,
	pub ordinal_base: u32,
	pub number_of_functions: u32,
	pub number_of_names: u32,
	pub address_of_functions: u32,
	pub address_of_names: u32,
	pub address_of_name_ordinals: u32,
	/// Non-zero EAT slots in ordinal order.
	pub functions: Vec<ExportFunction>,
	/// Name table in file order (normally sorted, which GetProcAddress relies on).
	pub names: Vec<ExportName>,
}

impl Exports {
	pub fn by_ordinal(&self, ordinal: u32) -> Option<&ExportFunction> {
		self.functions.iter().find(|f| f.ordinal == ordinal)
	}
	pub fn by_name(&self, name: &str) -> Option<&ExportFunction> {
		let n = self.names.iter().find(|n| n.name == name)?;
		self.by_ordinal(n.ordinal)
	}
}

pub fn parse_exports(img: &PeImage<'_>) -> Option<Exports> {
	let dir = *img.data_directories.get(DIR_EXPORT)?;
	if dir.virtual_address == 0 {
		return None;
	}
	let mut h = [0u8; 40];
	if !img.read_into(dir.virtual_address, &mut h) {
		return None;
	}
	let d = |o: usize| u32::from_le_bytes([h[o], h[o + 1], h[o + 2], h[o + 3]]);
	let w = |o: usize| u16::from_le_bytes([h[o], h[o + 1]]);
	let mut e = Exports {
		characteristics: d(0),
		time_date_stamp: d(4),
		major_version: w(8),
		minor_version: w(10),
		name_rva: d(12),
		dll_name: String::new(),
		ordinal_base: d(16),
		number_of_functions: d(20),
		number_of_names: d(24),
		address_of_functions: d(28),
		address_of_names: d(32),
		address_of_name_ordinals: d(36),
		functions: Vec::new(),
		names: Vec::new(),
	};
	if e.name_rva != 0 {
		e.dll_name = read_name(img, e.name_rva).unwrap_or_default();
	}
	let mut name_budget = MAX_TOTAL_NAME_BYTES;
	let dir_start = dir.virtual_address as u64;
	let dir_end = dir_start + dir.size as u64;
	if e.address_of_functions != 0 {
		for i in 0..e.number_of_functions.min(MAX_FUNCTIONS) {
			let Some(at) = e.address_of_functions.checked_add(i * 4) else { break };
			let Some(rva) = img.read_u32(at) else { break };
			if rva == 0 {
				continue;
			}
			let forwarder = if (rva as u64) >= dir_start && (rva as u64) < dir_end {
				if name_budget == 0 {
					break;
				}
				let f = read_name(img, rva).unwrap_or_default();
				name_budget = name_budget.saturating_sub(f.len().max(1));
				Some(f)
			} else {
				None
			};
			e.functions.push(ExportFunction { ordinal: e.ordinal_base.wrapping_add(i), rva, forwarder });
		}
	}
	if e.address_of_names != 0 && e.address_of_name_ordinals != 0 {
		for i in 0..e.number_of_names.min(MAX_FUNCTIONS) {
			let (Some(na), Some(oa)) = (e.address_of_names.checked_add(i * 4), e.address_of_name_ordinals.checked_add(i * 2)) else { break };
			let (Some(name_rva), Some(index)) = (img.read_u32(na), img.read_u16(oa)) else { break };
			if name_rva == 0 {
				continue;
			}
			if name_budget == 0 {
				break;
			}
			let name = read_name(img, name_rva).unwrap_or_default();
			name_budget = name_budget.saturating_sub(name.len().max(1));
			e.names.push(ExportName { name, index, ordinal: e.ordinal_base.wrapping_add(index as u32) });
		}
	}
	Some(e)
}
