//! Attribute certificate table (Authenticode). Its directory entry holds a file offset,
//! not an RVA, and the table is never mapped by the loader.

use super::{PeImage, DIR_SECURITY};
use crate::read::{slice, u16_at, u32_at};

pub const WIN_CERT_TYPE_X509: u16 = 0x0001;
pub const WIN_CERT_TYPE_PKCS_SIGNED_DATA: u16 = 0x0002;

/// DER encoding of OID 1.2.840.113549.1.7.2 (PKCS #7 signedData).
const SIGNED_DATA_OID: [u8; 11] = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Certificate {
	pub offset: u32,
	pub length: u32,
	pub revision: u16,
	pub cert_type: u16,
	/// The payload is a DER SEQUENCE carrying the signedData OID.
	pub pkcs7_signed_data: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Security {
	pub offset: u32,
	pub size: u32,
	/// The directory runs past the end of the file.
	pub truncated: bool,
	pub certificates: Vec<Certificate>,
}

impl Security {
	pub fn is_authenticode_signed(&self) -> bool {
		self.certificates.iter().any(|c| c.cert_type == WIN_CERT_TYPE_PKCS_SIGNED_DATA && c.pkcs7_signed_data)
	}
}

pub fn parse_security(img: &PeImage<'_>) -> Option<Security> {
	let dir = img.directory(DIR_SECURITY)?;
	let start = dir.virtual_address as u64;
	let end = start + dir.size as u64;
	let mut s = Security { offset: dir.virtual_address, size: dir.size, truncated: end > img.data.len() as u64, certificates: Vec::new() };
	let end = end.min(img.data.len() as u64);
	let mut p = start;
	while p + 8 <= end && s.certificates.len() < 64 {
		let o = p as usize;
		let (Some(length), Some(revision), Some(cert_type)) = (u32_at(img.data, o), u16_at(img.data, o + 4), u16_at(img.data, o + 6)) else { break };
		if length < 8 {
			break;
		}
		let body_len = (length as u64 - 8).min(end.saturating_sub(p + 8)) as usize;
		let body = slice(img.data, o + 8, body_len).unwrap_or(&[]);
		let head = &body[..body.len().min(64)];
		let pkcs7 = body.first() == Some(&0x30) && head.windows(SIGNED_DATA_OID.len()).any(|w| w == SIGNED_DATA_OID);
		s.certificates.push(Certificate { offset: p as u32, length, revision, cert_type, pkcs7_signed_data: pkcs7 });
		// entries are 8-byte aligned
		p += (length as u64 + 7) & !7;
	}
	Some(s)
}
