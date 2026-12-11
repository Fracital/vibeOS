//! TLS directory (IMAGE_TLS_DIRECTORY32/64) and its callback array.

use super::{PeImage, DIR_TLS};

const MAX_CALLBACKS: usize = 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Tls {
	/// VAs as stored (relative to the preferred image base).
	pub start_address_of_raw_data: u64,
	pub end_address_of_raw_data: u64,
	pub address_of_index: u64,
	pub address_of_callbacks: u64,
	pub size_of_zero_fill: u32,
	pub characteristics: u32,
	/// Callback VAs up to the terminating zero.
	pub callbacks: Vec<u64>,
	/// The callback array ran into unmapped memory before its terminator.
	pub callbacks_truncated: bool,
}

impl Tls {
	/// Alignment encoded in bits 20-23 of Characteristics (IMAGE_SCN_ALIGN_*), in bytes.
	pub fn alignment(&self) -> u32 {
		let a = (self.characteristics >> 20) & 0xf;
		if a == 0 { 0 } else { 1 << (a - 1) }
	}
}

pub fn parse_tls(img: &PeImage<'_>) -> Option<Tls> {
	let dir = img.directory(DIR_TLS)?;
	let plus = img.is_pe32_plus();
	let min = if plus { 40 } else { 24 };
	if (dir.size as usize) < min {
		return None;
	}
	let a = dir.virtual_address;
	let p = img.pointer_size() as u32;
	let mut t = Tls {
		start_address_of_raw_data: img.read_ptr(a)?,
		end_address_of_raw_data: img.read_ptr(a + p)?,
		address_of_index: img.read_ptr(a + 2 * p)?,
		address_of_callbacks: img.read_ptr(a + 3 * p)?,
		size_of_zero_fill: img.read_u32(a + 4 * p)?,
		characteristics: img.read_u32(a + 4 * p + 4)?,
		callbacks: Vec::new(),
		callbacks_truncated: false,
	};
	if t.address_of_callbacks != 0 {
		match img.va_to_rva(t.address_of_callbacks) {
			Some(rva) => {
				let mut terminated = false;
				for i in 0..MAX_CALLBACKS as u32 {
					let Some(v) = rva.checked_add(i * p).and_then(|r| img.read_ptr(r)) else { break };
					if v == 0 {
						terminated = true;
						break;
					}
					t.callbacks.push(v);
				}
				t.callbacks_truncated = !terminated;
			}
			None => t.callbacks_truncated = true,
		}
	}
	Some(t)
}
