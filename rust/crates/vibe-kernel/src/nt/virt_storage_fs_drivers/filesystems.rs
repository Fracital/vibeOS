//! Filesystem Drivers (4 `#![no_std]` NT `.sys` drivers):
//! - `exfat.sys` (`ExFatDriver`)
//! - `refs.sys` (`ReFsDriver`)
//! - `udfs.sys` (`UdfsDriver`)
//! - `cdfs.sys` (`CdfsDriver`)

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::status::{
	STATUS_DATA_ERROR, STATUS_DISK_FULL, STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND,
	STATUS_OBJECT_NAME_COLLISION, STATUS_SUCCESS,
};

// ============================================================================
// 14. exfat.sys (exFAT Filesystem Driver)
// ============================================================================

pub const EXFAT_OEM_NAME: &[u8; 8] = b"EXFAT   ";
pub const EXFAT_ENTRY_ALLOC_BITMAP: u8 = 0x81;
pub const EXFAT_ENTRY_UPCASE_TABLE: u8 = 0x82;
pub const EXFAT_ENTRY_FILE: u8 = 0x85;
pub const EXFAT_ENTRY_STREAM_EXT: u8 = 0xC0;
pub const EXFAT_ENTRY_FILE_NAME: u8 = 0xC1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExFatVbr {
	pub fat_offset: u32,
	pub fat_length: u32,
	pub cluster_heap_offset: u32,
	pub cluster_count: u32,
	pub root_dir_cluster: u32,
	pub bytes_per_sector_shift: u8,
	pub sectors_per_cluster_shift: u8,
}

impl ExFatVbr {
	pub fn parse(vbr: &[u8]) -> Result<Self, u32> {
		if vbr.len() < 512 || &vbr[3..11] != EXFAT_OEM_NAME {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if vbr[510] != 0x55 || vbr[511] != 0xAA {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let fat_offset = u32::from_le_bytes([vbr[80], vbr[81], vbr[82], vbr[83]]);
		let fat_length = u32::from_le_bytes([vbr[84], vbr[85], vbr[86], vbr[87]]);
		let cluster_heap_offset = u32::from_le_bytes([vbr[88], vbr[89], vbr[90], vbr[91]]);
		let cluster_count = u32::from_le_bytes([vbr[92], vbr[93], vbr[94], vbr[95]]);
		let root_dir_cluster = u32::from_le_bytes([vbr[96], vbr[97], vbr[98], vbr[99]]);
		let bytes_per_sector_shift = vbr[108];
		let sectors_per_cluster_shift = vbr[109];
		if !(9..=12).contains(&bytes_per_sector_shift)
			|| bytes_per_sector_shift + sectors_per_cluster_shift > 25
		{
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok(Self {
			fat_offset,
			fat_length,
			cluster_heap_offset,
			cluster_count,
			root_dir_cluster,
			bytes_per_sector_shift,
			sectors_per_cluster_shift,
		})
	}

	pub fn cluster_size(&self) -> usize {
		1usize << (self.bytes_per_sector_shift as usize + self.sectors_per_cluster_shift as usize)
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExFatDirEntry {
	pub name: String,
	pub upcase_name: String,
	pub attributes: u16,
	pub first_cluster: u32,
	pub data_length: u64,
}

#[derive(Debug, Clone)]
pub struct ExFatDriver {
	pub vbr: Option<ExFatVbr>,
	/// Allocation bitmap (bit index 0 corresponds to cluster 2).
	pub allocation_bitmap: Vec<u8>,
	/// Up-case folding table for BMP characters 0..256 (ASCII + Latin-1 fast path).
	pub upcase_table: [u16; 256],
	pub directory_entries: Vec<ExFatDirEntry>,
	pub clusters: BTreeMap<u32, Vec<u8>>,
}

impl Default for ExFatDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl ExFatDriver {
	pub const DRIVER_PATH: &'static str = "\\FileSystem\\exfat";
	pub const DEVICE_PATH: &'static str = "\\Device\\ExFat";

	pub fn new() -> Self {
		let mut upcase_table = [0u16; 256];
		for (i, slot) in upcase_table.iter_mut().enumerate() {
			let ch = i as u8;
			*slot = if ch.is_ascii_lowercase() {
				(ch - b'a' + b'A') as u16
			} else {
				ch as u16
			};
		}
		Self {
			vbr: None,
			allocation_bitmap: Vec::new(),
			upcase_table,
			directory_entries: Vec::new(),
			clusters: BTreeMap::new(),
		}
	}

	pub fn mount_vbr(&mut self, vbr_bytes: &[u8]) -> Result<ExFatVbr, u32> {
		let vbr = ExFatVbr::parse(vbr_bytes)?;
		let bitmap_bytes = (vbr.cluster_count as usize).div_ceil(8);
		self.allocation_bitmap = vec![0u8; bitmap_bytes];
		self.vbr = Some(vbr);
		// Reserve root directory cluster if within range
		if vbr.root_dir_cluster >= 2 {
			let _ = self.mark_cluster(vbr.root_dir_cluster, true);
		}
		Ok(vbr)
	}

	pub fn upcase_fold(&self, name: &str) -> String {
		let mut out = String::with_capacity(name.len());
		for ch in name.chars() {
			let code = ch as u32;
			if code < 256 {
				let mapped = self.upcase_table[code as usize];
				if let Some(c) = char::from_u32(mapped as u32) {
					out.push(c);
				}
			} else {
				for up in ch.to_uppercase() {
					out.push(up);
				}
			}
		}
		out
	}

	pub fn mark_cluster(&mut self, cluster: u32, allocated: bool) -> u32 {
		let Some(vbr) = self.vbr else {
			return STATUS_INVALID_PARAMETER;
		};
		if cluster < 2 || cluster - 2 >= vbr.cluster_count {
			return STATUS_INVALID_PARAMETER;
		}
		let bit = (cluster - 2) as usize;
		let byte = bit / 8;
		let mask = 1u8 << (bit % 8);
		if allocated {
			self.allocation_bitmap[byte] |= mask;
		} else {
			self.allocation_bitmap[byte] &= !mask;
		}
		STATUS_SUCCESS
	}

	pub fn is_cluster_allocated(&self, cluster: u32) -> bool {
		let Some(vbr) = self.vbr else {
			return false;
		};
		if cluster < 2 || cluster - 2 >= vbr.cluster_count {
			return false;
		}
		let bit = (cluster - 2) as usize;
		(self.allocation_bitmap[bit / 8] & (1u8 << (bit % 8))) != 0
	}

	pub fn allocate_cluster(&mut self) -> Result<u32, u32> {
		let vbr = self.vbr.ok_or(STATUS_INVALID_PARAMETER)?;
		for idx in 0..vbr.cluster_count {
			let cluster = idx + 2;
			if !self.is_cluster_allocated(cluster) {
				let _ = self.mark_cluster(cluster, true);
				return Ok(cluster);
			}
		}
		Err(STATUS_DISK_FULL)
	}

	/// Parses an exFAT 32-byte directory entry stream (`0x85` File, `0xC0` Stream Extension,
	/// `0xC1` File Name) and populates `self.directory_entries`.
	pub fn parse_directory_stream(&mut self, stream: &[u8]) -> Result<usize, u32> {
		if stream.len() % 32 != 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut parsed = 0usize;
		let mut i = 0usize;
		while i < stream.len() {
			let rec = &stream[i..i + 32];
			let entry_type = rec[0];
			if entry_type == 0x00 {
				break;
			}
			if entry_type == EXFAT_ENTRY_FILE {
				let secondary_count = rec[1] as usize;
				let attributes = u16::from_le_bytes([rec[4], rec[5]]);
				if secondary_count >= 2 && i + (1 + secondary_count) * 32 <= stream.len() {
					let ext = &stream[i + 32..i + 64];
					if ext[0] == EXFAT_ENTRY_STREAM_EXT {
						let name_len = ext[3] as usize;
						let first_cluster =
							u32::from_le_bytes([ext[20], ext[21], ext[22], ext[23]]);
						let data_length = u64::from_le_bytes([
							ext[24], ext[25], ext[26], ext[27], ext[28], ext[29], ext[30], ext[31],
						]);
						let mut utf16 = Vec::with_capacity(name_len);
						for s in 1..secondary_count {
							let fn_rec = &stream[i + (1 + s) * 32..i + (2 + s) * 32];
							if fn_rec[0] != EXFAT_ENTRY_FILE_NAME {
								continue;
							}
							for chunk in fn_rec[2..32].chunks_exact(2) {
								if utf16.len() >= name_len {
									break;
								}
								utf16.push(u16::from_le_bytes([chunk[0], chunk[1]]));
							}
						}
						let name = String::from_utf16_lossy(&utf16);
						let upcase_name = self.upcase_fold(&name);
						self.directory_entries.push(ExFatDirEntry {
							name,
							upcase_name,
							attributes,
							first_cluster,
							data_length,
						});
						parsed += 1;
					}
					i += (1 + secondary_count) * 32;
					continue;
				}
			}
			i += 32;
		}
		Ok(parsed)
	}

	pub fn lookup_file(&self, name: &str) -> Option<&ExFatDirEntry> {
		let target = self.upcase_fold(name);
		self.directory_entries.iter().find(|e| e.upcase_name == target)
	}
}

// ============================================================================
// 15. refs.sys (Resilient File System: B+ Tree Metadata, Integrity, Cloning)
// ============================================================================

/// Castagnoli CRC32C checksum for ReFS metadata & data integrity streams.
pub fn refs_crc32c(data: &[u8]) -> u32 {
	let mut crc = 0xFFFF_FFFFu32;
	for &b in data {
		crc ^= b as u32;
		for _ in 0..8 {
			if (crc & 1) != 0 {
				crc = (crc >> 1) ^ 0x82F6_3B78;
			} else {
				crc >>= 1;
			}
		}
	}
	!crc
}

#[derive(Debug, Clone)]
pub struct ReFsPhysicalCluster {
	pub lcn: u64,
	pub refcount: u32,
	pub checksum: u32,
	pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct ReFsFileRecord {
	pub object_id: u64,
	pub path: String,
	pub integrity_enabled: bool,
	/// Logical cluster index -> physical LCN
	pub extents: BTreeMap<u64, u64>,
	pub metadata_checksum: u32,
}

#[derive(Debug, Clone)]
pub struct ReFsDriver {
	/// B+ tree ordered metadata table keyed by object_id
	pub object_table: BTreeMap<u64, ReFsFileRecord>,
	/// Path index into object_table
	pub path_index: BTreeMap<String, u64>,
	/// Copy-on-write refcounted physical cluster pool
	pub clusters: BTreeMap<u64, ReFsPhysicalCluster>,
	next_object_id: u64,
	next_lcn: u64,
}

impl Default for ReFsDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl ReFsDriver {
	pub const DRIVER_PATH: &'static str = "\\FileSystem\\ReFS";
	pub const DEVICE_PATH: &'static str = "\\Device\\ReFS";

	pub fn new() -> Self {
		Self {
			object_table: BTreeMap::new(),
			path_index: BTreeMap::new(),
			clusters: BTreeMap::new(),
			next_object_id: 0x100,
			next_lcn: 1,
		}
	}

	fn compute_record_checksum(object_id: u64, path: &str, extents: &BTreeMap<u64, u64>) -> u32 {
		let mut buf = Vec::new();
		buf.extend_from_slice(&object_id.to_le_bytes());
		buf.extend_from_slice(path.as_bytes());
		for (&vcn, &lcn) in extents {
			buf.extend_from_slice(&vcn.to_le_bytes());
			buf.extend_from_slice(&lcn.to_le_bytes());
		}
		refs_crc32c(&buf)
	}

	pub fn create_file(&mut self, path: &str, integrity_enabled: bool) -> Result<u64, u32> {
		if path.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if self.path_index.contains_key(path) {
			return Err(STATUS_OBJECT_NAME_COLLISION);
		}
		let id = self.next_object_id;
		self.next_object_id += 1;
		let extents = BTreeMap::new();
		let checksum = Self::compute_record_checksum(id, path, &extents);
		self.object_table.insert(
			id,
			ReFsFileRecord {
				object_id: id,
				path: path.to_string(),
				integrity_enabled,
				extents,
				metadata_checksum: checksum,
			},
		);
		self.path_index.insert(path.to_string(), id);
		Ok(id)
	}

	/// Copy-on-write cluster write: always allocates a fresh LCN and decrements the old LCN refcount.
	pub fn write_cluster(&mut self, object_id: u64, vcn: u64, data: Vec<u8>) -> Result<u64, u32> {
		let rec = self.object_table.get_mut(&object_id).ok_or(STATUS_NOT_FOUND)?;
		if let Some(old_lcn) = rec.extents.get(&vcn).copied() {
			if let Some(old_cluster) = self.clusters.get_mut(&old_lcn) {
				old_cluster.refcount = old_cluster.refcount.saturating_sub(1);
				if old_cluster.refcount == 0 {
					self.clusters.remove(&old_lcn);
				}
			}
		}
		let lcn = self.next_lcn;
		self.next_lcn += 1;
		let checksum = refs_crc32c(&data);
		self.clusters.insert(
			lcn,
			ReFsPhysicalCluster {
				lcn,
				refcount: 1,
				checksum,
				data,
			},
		);
		rec.extents.insert(vcn, lcn);
		rec.metadata_checksum =
			Self::compute_record_checksum(rec.object_id, &rec.path, &rec.extents);
		Ok(lcn)
	}

	/// Reads a cluster and verifies its CRC32C integrity checksum if integrity streams are enabled.
	pub fn read_cluster(&self, object_id: u64, vcn: u64) -> Result<&[u8], u32> {
		let rec = self.object_table.get(&object_id).ok_or(STATUS_NOT_FOUND)?;
		let lcn = rec.extents.get(&vcn).copied().ok_or(STATUS_NOT_FOUND)?;
		let cluster = self.clusters.get(&lcn).ok_or(STATUS_DATA_ERROR)?;
		if rec.integrity_enabled && refs_crc32c(&cluster.data) != cluster.checksum {
			return Err(STATUS_DATA_ERROR);
		}
		Ok(cluster.data.as_slice())
	}

	/// Implements ReFS block cloning (`FSCTL_DUPLICATE_EXTENTS_TO_FILE`):
	/// shares the physical LCN without copying data bytes and increments its refcount.
	pub fn clone_cluster(
		&mut self,
		src_object_id: u64,
		src_vcn: u64,
		dst_object_id: u64,
		dst_vcn: u64,
	) -> u32 {
		let Some(src_lcn) = self
			.object_table
			.get(&src_object_id)
			.and_then(|r| r.extents.get(&src_vcn).copied())
		else {
			return STATUS_NOT_FOUND;
		};
		if !self.object_table.contains_key(&dst_object_id) {
			return STATUS_NOT_FOUND;
		}
		if let Some(old_dst_lcn) = self.object_table[&dst_object_id].extents.get(&dst_vcn).copied()
		{
			if let Some(old_cluster) = self.clusters.get_mut(&old_dst_lcn) {
				old_cluster.refcount = old_cluster.refcount.saturating_sub(1);
				if old_cluster.refcount == 0 {
					self.clusters.remove(&old_dst_lcn);
				}
			}
		}
		if let Some(shared) = self.clusters.get_mut(&src_lcn) {
			shared.refcount += 1;
		} else {
			return STATUS_DATA_ERROR;
		}
		if let Some(dst) = self.object_table.get_mut(&dst_object_id) {
			dst.extents.insert(dst_vcn, src_lcn);
			dst.metadata_checksum =
				Self::compute_record_checksum(dst.object_id, &dst.path, &dst.extents);
		}
		STATUS_SUCCESS
	}
}

// ============================================================================
// 16. udfs.sys (UDF Optical Filesystem Driver)
// ============================================================================

pub const UDF_TAG_PVD: u16 = 1;
pub const UDF_TAG_AVDP: u16 = 2;
pub const UDF_TAG_PARTITION: u16 = 5;
pub const UDF_TAG_FSD: u16 = 256;
pub const UDF_TAG_FID: u16 = 257;
pub const UDF_TAG_FE: u16 = 261;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UdfExtentAd {
	pub length: u32,
	pub location: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UdfAnchorVolumeDescriptor {
	pub main_vds: UdfExtentAd,
	pub reserve_vds: UdfExtentAd,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UdfFileEntry {
	pub icb_lba: u32,
	pub name: String,
	pub is_directory: bool,
	pub info_length: u64,
	pub data_extent: UdfExtentAd,
}

#[derive(Debug, Clone)]
pub struct UdfsDriver {
	pub avdp: Option<UdfAnchorVolumeDescriptor>,
	pub partition_start_lba: u32,
	pub file_entries: BTreeMap<String, UdfFileEntry>,
	pub sectors: BTreeMap<u32, Vec<u8>>,
}

impl Default for UdfsDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl UdfsDriver {
	pub const DRIVER_PATH: &'static str = "\\FileSystem\\Udfs";
	pub const DEVICE_PATH: &'static str = "\\Device\\UdfsCdRom";

	pub fn new() -> Self {
		Self {
			avdp: None,
			partition_start_lba: 0,
			file_entries: BTreeMap::new(),
			sectors: BTreeMap::new(),
		}
	}

	/// Parses a 512+ byte Anchor Volume Descriptor Pointer (ECMA-167 tag ID = 2).
	pub fn parse_avdp(&mut self, sector256: &[u8]) -> Result<UdfAnchorVolumeDescriptor, u32> {
		if sector256.len() < 32 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let tag_id = u16::from_le_bytes([sector256[0], sector256[1]]);
		if tag_id != UDF_TAG_AVDP {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let main_len = u32::from_le_bytes([sector256[16], sector256[17], sector256[18], sector256[19]]);
		let main_loc = u32::from_le_bytes([sector256[20], sector256[21], sector256[22], sector256[23]]);
		let res_len = u32::from_le_bytes([sector256[24], sector256[25], sector256[26], sector256[27]]);
		let res_loc = u32::from_le_bytes([sector256[28], sector256[29], sector256[30], sector256[31]]);
		let avdp = UdfAnchorVolumeDescriptor {
			main_vds: UdfExtentAd {
				length: main_len,
				location: main_loc,
			},
			reserve_vds: UdfExtentAd {
				length: res_len,
				location: res_loc,
			},
		};
		self.avdp = Some(avdp);
		Ok(avdp)
	}

	pub fn register_file_entry(&mut self, entry: UdfFileEntry, content: Vec<u8>) {
		let abs_lba = self.partition_start_lba + entry.data_extent.location;
		self.sectors.insert(abs_lba, content);
		self.file_entries.insert(entry.name.to_ascii_uppercase(), entry);
	}

	pub fn lookup_file_entry(&self, name: &str) -> Option<&UdfFileEntry> {
		self.file_entries.get(&name.to_ascii_uppercase())
	}

	pub fn read_file(&self, name: &str) -> Result<&[u8], u32> {
		let fe = self.lookup_file_entry(name).ok_or(STATUS_NOT_FOUND)?;
		let abs_lba = self.partition_start_lba + fe.data_extent.location;
		let raw = self.sectors.get(&abs_lba).ok_or(STATUS_NOT_FOUND)?;
		let take = (fe.info_length as usize).min(raw.len());
		Ok(&raw[..take])
	}
}

// ============================================================================
// 17. cdfs.sys (ISO-9660 / Joliet CD-ROM Filesystem Driver)
// ============================================================================

pub const ISO9660_IDENT: &[u8; 5] = b"CD001";
pub const ISO_VD_PRIMARY: u8 = 1;
pub const ISO_VD_SUPPLEMENTARY: u8 = 2;
pub const ISO_VD_TERMINATOR: u8 = 255;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsoVolumeDescriptor {
	pub vd_type: u8,
	pub volume_id: String,
	pub volume_space_size: u32,
	pub logical_block_size: u16,
	pub path_table_size: u32,
	pub path_table_lba: u32,
	pub root_extent_lba: u32,
	pub root_data_length: u32,
	pub is_joliet: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsoPathTableEntry {
	pub name: String,
	pub extent_lba: u32,
	pub parent_dir_index: u16,
}

#[derive(Debug, Clone)]
pub struct CdfsDriver {
	pub pvd: Option<IsoVolumeDescriptor>,
	pub svd_joliet: Option<IsoVolumeDescriptor>,
	pub path_table: Vec<IsoPathTableEntry>,
	pub blocks: BTreeMap<u32, Vec<u8>>,
}

impl Default for CdfsDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl CdfsDriver {
	pub const DRIVER_PATH: &'static str = "\\FileSystem\\Cdfs";
	pub const DEVICE_PATH: &'static str = "\\Device\\Cdfs";

	pub fn new() -> Self {
		Self {
			pvd: None,
			svd_joliet: None,
			path_table: Vec::new(),
			blocks: BTreeMap::new(),
		}
	}

	fn parse_descriptor(sector: &[u8]) -> Result<IsoVolumeDescriptor, u32> {
		if sector.len() < 2048 || &sector[1..6] != ISO9660_IDENT {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let vd_type = sector[0];
		if vd_type != ISO_VD_PRIMARY && vd_type != ISO_VD_SUPPLEMENTARY {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let esc = &sector[88..91];
		let is_joliet = vd_type == ISO_VD_SUPPLEMENTARY
			&& (esc == b"%/@" || esc == b"%/C" || esc == b"%/E");
		let volume_id = if is_joliet {
			let mut units = Vec::new();
			for chunk in sector[40..72].chunks_exact(2) {
				let u = u16::from_be_bytes([chunk[0], chunk[1]]);
				if u != 0 {
					units.push(u);
				}
			}
			String::from_utf16_lossy(&units).trim().to_string()
		} else {
			String::from_utf8_lossy(&sector[40..72])
				.trim_end_matches(|c| c == '\0' || c == ' ')
				.to_string()
		};
		let volume_space_size =
			u32::from_le_bytes([sector[80], sector[81], sector[82], sector[83]]);
		let logical_block_size = u16::from_le_bytes([sector[128], sector[129]]);
		let path_table_size =
			u32::from_le_bytes([sector[132], sector[133], sector[134], sector[135]]);
		let path_table_lba =
			u32::from_le_bytes([sector[140], sector[141], sector[142], sector[143]]);
		// Root directory record starts at offset 156
		let root_extent_lba =
			u32::from_le_bytes([sector[158], sector[159], sector[160], sector[161]]);
		let root_data_length =
			u32::from_le_bytes([sector[166], sector[167], sector[168], sector[169]]);
		Ok(IsoVolumeDescriptor {
			vd_type,
			volume_id,
			volume_space_size,
			logical_block_size,
			path_table_size,
			path_table_lba,
			root_extent_lba,
			root_data_length,
			is_joliet,
		})
	}

	pub fn mount_volume_descriptor(&mut self, sector: &[u8]) -> Result<IsoVolumeDescriptor, u32> {
		let vd = Self::parse_descriptor(sector)?;
		if vd.vd_type == ISO_VD_PRIMARY {
			self.pvd = Some(vd.clone());
		} else if vd.is_joliet {
			self.svd_joliet = Some(vd.clone());
		}
		Ok(vd)
	}

	/// Parses an ISO-9660 little-endian (L-type) path table.
	pub fn parse_l_path_table(&mut self, table_bytes: &[u8], joliet: bool) -> usize {
		self.path_table.clear();
		let mut off = 0usize;
		while off + 8 <= table_bytes.len() {
			let name_len = table_bytes[off] as usize;
			if name_len == 0 || off + 8 + name_len > table_bytes.len() {
				break;
			}
			let extent_lba = u32::from_le_bytes([
				table_bytes[off + 2],
				table_bytes[off + 3],
				table_bytes[off + 4],
				table_bytes[off + 5],
			]);
			let parent_dir_index =
				u16::from_le_bytes([table_bytes[off + 6], table_bytes[off + 7]]);
			let raw_name = &table_bytes[off + 8..off + 8 + name_len];
			let name = if raw_name == [0] {
				"/".to_string()
			} else if joliet {
				let mut units = Vec::new();
				for ch in raw_name.chunks_exact(2) {
					units.push(u16::from_be_bytes([ch[0], ch[1]]));
				}
				String::from_utf16_lossy(&units)
			} else {
				String::from_utf8_lossy(raw_name).to_string()
			};
			self.path_table.push(IsoPathTableEntry {
				name,
				extent_lba,
				parent_dir_index,
			});
			off += 8 + name_len + (name_len & 1);
		}
		self.path_table.len()
	}

	pub fn store_block(&mut self, lba: u32, data: Vec<u8>) {
		self.blocks.insert(lba, data);
	}

	pub fn read_extent(&self, start_lba: u32, length: usize) -> Result<Vec<u8>, u32> {
		let block_size = self
			.pvd
			.as_ref()
			.map(|v| v.logical_block_size as usize)
			.unwrap_or(2048)
			.max(1);
		let blocks_needed = length.div_ceil(block_size);
		let mut out = Vec::with_capacity(length);
		for i in 0..blocks_needed {
			let lba = start_lba + (i as u32);
			let blk = self.blocks.get(&lba).ok_or(STATUS_NOT_FOUND)?;
			let remaining = length - out.len();
			let take = remaining.min(blk.len());
			out.extend_from_slice(&blk[..take]);
		}
		Ok(out)
	}
}

// ============================================================================
// Bundle of all 4 Filesystem Drivers
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct FilesystemDrivers {
	pub exfat: ExFatDriver,
	pub refs: ReFsDriver,
	pub udfs: UdfsDriver,
	pub cdfs: CdfsDriver,
}

impl FilesystemDrivers {
	pub fn new() -> Self {
		Self::default()
	}
}
