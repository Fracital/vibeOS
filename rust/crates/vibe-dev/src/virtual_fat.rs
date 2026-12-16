//! Runtime Virtual FAT12/FAT16 Disk Synthesizer.
//!
//! Builds a valid MBR + BPB/VBR + dual FAT tables + root directory + nested subdirectories
//! + data clusters directly in memory from loose files or a host directory, avoiding static
//! multi-megabyte `.img` blobs that are mostly zero padding.

use std::collections::BTreeMap;
use std::path::Path;

const SECTOR_SIZE: usize = 512;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VirtualFatType {
	Auto,
	Fat12,
	Fat16,
}

#[derive(Clone, Debug)]
pub struct VirtualFatFile {
	/// Relative path inside the FAT volume, e.g. `"README.TXT"` or `"GAMES/DOOM.TXT"`.
	pub path: String,
	/// Raw file content.
	pub data: Vec<u8>,
	/// DOS file attributes (default `0x20` Archive).
	pub attributes: u8,
}

impl VirtualFatFile {
	pub fn new(path: impl Into<String>, data: impl Into<Vec<u8>>) -> Self {
		Self {
			path: path.into(),
			data: data.into(),
			attributes: 0x20,
		}
	}
}

#[derive(Clone, Copy, Debug)]
pub struct VirtualFatTimestamp {
	pub year: u16,
	pub month: u8,
	pub day: u8,
	pub hour: u8,
	pub minute: u8,
	pub second: u8,
}

impl Default for VirtualFatTimestamp {
	fn default() -> Self {
		Self {
			year: 2026,
			month: 12,
			day: 16,
			hour: 12,
			minute: 0,
			second: 0,
		}
	}
}

#[derive(Clone, Debug)]
pub struct VirtualFatOptions {
	pub mbr: bool,
	pub fat_type: VirtualFatType,
	pub total_sectors: Option<u32>,
	pub partition_start_lba: Option<u32>,
	pub sectors_per_cluster: Option<u8>,
	pub sectors_per_track: u16,
	pub heads: u16,
	pub root_entries: Option<u16>,
	pub oem_name: String,
	pub volume_label: String,
	pub volume_serial: u32,
	pub drive_number: u8,
	pub timestamp: VirtualFatTimestamp,
}

impl Default for VirtualFatOptions {
	fn default() -> Self {
		Self {
			mbr: true,
			fat_type: VirtualFatType::Auto,
			total_sectors: None,
			partition_start_lba: None,
			sectors_per_cluster: None,
			sectors_per_track: 63,
			heads: 16,
			root_entries: None,
			oem_name: "VIBEOS  ".to_string(),
			volume_label: "VIBEOS_DISK".to_string(),
			volume_serial: 0x5649_4245,
			drive_number: 0x80,
			timestamp: VirtualFatTimestamp::default(),
		}
	}
}

struct DirNode {
	short_name: [u8; 11],
	files: Vec<([u8; 11], Vec<u8>, u8)>,
	subdirs: BTreeMap<String, DirNode>,
	start_cluster: u16,
}

impl DirNode {
	fn new(name: &str) -> Self {
		Self {
			short_name: encode_short_name(name),
			files: Vec::new(),
			subdirs: BTreeMap::new(),
			start_cluster: 0,
		}
	}

	fn estimate_clusters(&self, bytes_per_cluster: usize, is_root: bool) -> usize {
		let mut clusters = 0usize;
		if !is_root {
			let entry_count = 2 + self.files.len() + self.subdirs.len();
			clusters += ((entry_count * 32).div_ceil(bytes_per_cluster)).max(1);
		}
		for (_, data, _) in &self.files {
			if !data.is_empty() {
				clusters += data.len().div_ceil(bytes_per_cluster);
			}
		}
		for sub in self.subdirs.values() {
			clusters += sub.estimate_clusters(bytes_per_cluster, false);
		}
		clusters
	}
}

fn encode_ascii_padded<const N: usize>(s: &str) -> [u8; N] {
	let mut out = [b' '; N];
	for (i, b) in s.bytes().take(N).enumerate() {
		out[i] = if (0x20..=0x7E).contains(&b) { b } else { b'_' };
	}
	out
}

fn is_valid_short_byte(b: u8) -> bool {
	b.is_ascii_uppercase()
		|| b.is_ascii_digit()
		|| matches!(b, b'_' | b'-' | b'$' | b'~' | b'!' | b'#' | b'%' | b'&' | b'(' | b')' | b'@' | b'^')
}

/// Encodes a filename or directory component into an 11-byte FAT 8.3 short name.
pub fn encode_short_name(component: &str) -> [u8; 11] {
	let trimmed = component.trim();
	let (raw_base, raw_ext) = match trimmed.rfind('.') {
		Some(dot) if dot > 0 => (&trimmed[..dot], &trimmed[dot + 1..]),
		_ => (trimmed, ""),
	};
	let mut base: Vec<u8> = raw_base
		.bytes()
		.map(|b| b.to_ascii_uppercase())
		.filter(|&b| is_valid_short_byte(b))
		.take(8)
		.collect();
	if base.is_empty() {
		base.extend_from_slice(b"FILE");
	}
	let ext: Vec<u8> = raw_ext
		.bytes()
		.map(|b| b.to_ascii_uppercase())
		.filter(|&b| is_valid_short_byte(b))
		.take(3)
		.collect();
	let mut out = [b' '; 11];
	for (i, &b) in base.iter().enumerate() {
		out[i] = b;
	}
	for (i, &b) in ext.iter().enumerate() {
		out[8 + i] = b;
	}
	out
}

fn encode_dos_time_date(ts: VirtualFatTimestamp) -> (u16, u16) {
	let year = ts.year.clamp(1980, 2107);
	let month = ts.month.clamp(1, 12) as u16;
	let day = ts.day.clamp(1, 31) as u16;
	let hour = ts.hour.min(23) as u16;
	let minute = ts.minute.min(59) as u16;
	let second = ts.second.min(59) as u16;
	let dos_time = (hour << 11) | (minute << 5) | (second >> 1);
	let dos_date = ((year - 1980) << 9) | (month << 5) | day;
	(dos_time, dos_date)
}

fn lba_to_chs(lba: u32, heads: u32, spt: u32) -> [u8; 3] {
	let max_cyl = 1023u32;
	let raw_cyl = lba / (heads * spt);
	if raw_cyl > max_cyl {
		return [
			(heads - 1) as u8,
			((spt & 0x3F) | ((max_cyl >> 2) & 0xC0)) as u8,
			(max_cyl & 0xFF) as u8,
		];
	}
	let rem = lba % (heads * spt);
	let head = rem / spt;
	let sec = (rem % spt) + 1;
	[
		(head & 0xFF) as u8,
		((sec & 0x3F) | ((raw_cyl >> 2) & 0xC0)) as u8,
		(raw_cyl & 0xFF) as u8,
	]
}

fn build_tree(files: &[VirtualFatFile]) -> DirNode {
	let mut root = DirNode::new("ROOT");
	for f in files {
		let norm = f.path.replace('\\', "/");
		let parts: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
		if parts.is_empty() {
			continue;
		}
		let mut cur = &mut root;
		for &dir_seg in &parts[..parts.len() - 1] {
			let key = dir_seg.to_ascii_uppercase();
			cur = cur.subdirs.entry(key).or_insert_with(|| DirNode::new(dir_seg));
		}
		let fname = parts[parts.len() - 1];
		cur.files.push((encode_short_name(fname), f.data.clone(), f.attributes));
	}
	root
}

/// Synthesizes a complete FAT12 or FAT16 disk image (with optional MBR) in memory.
pub fn synthesize_fat_disk(files: &[VirtualFatFile], opts: &VirtualFatOptions) -> Result<Vec<u8>, String> {
	let spt = opts.sectors_per_track.max(1) as u32;
	let heads = opts.heads.max(1) as u32;
	let part_start = if opts.mbr {
		opts.partition_start_lba.unwrap_or(spt)
	} else {
		0
	};
	let mut root = build_tree(files);

	let spc = opts
		.sectors_per_cluster
		.unwrap_or(if opts.fat_type == VirtualFatType::Fat16 { 1 } else { 4 });
	if spc == 0 || spc > 64 || !spc.is_power_of_two() {
		return Err(format!("invalid sectors_per_cluster: {spc}"));
	}
	let bytes_per_cluster = (spc as usize) * SECTOR_SIZE;
	let needed_clusters = root.estimate_clusters(bytes_per_cluster, true);

	let is_fat16 = match opts.fat_type {
		VirtualFatType::Fat16 => true,
		VirtualFatType::Fat12 => false,
		VirtualFatType::Auto => {
			if let Some(tot) = opts.total_sectors {
				let approx = tot.saturating_sub(part_start + 40);
				(approx / spc as u32) >= 4085
			} else {
				needed_clusters >= 4000
			}
		}
	};

	let root_entries = opts.root_entries.unwrap_or(if is_fat16 { 512 } else { 128 });
	let root_sectors = ((root_entries as u32) * 32).div_ceil(SECTOR_SIZE as u32);
	let reserved_sectors = 1u32;
	let num_fats = 2u32;

	let total_sectors = match opts.total_sectors {
		Some(t) => t,
		None => {
			let min_clusters = if is_fat16 {
				(needed_clusters + 64).max(4096) as u32
			} else {
				(needed_clusters + 32).max(256) as u32
			};
			let est_fat_bytes = if is_fat16 {
				(min_clusters + 2) * 2
			} else {
				((min_clusters + 2) * 3).div_ceil(2)
			};
			let est_fat_secs = est_fat_bytes.div_ceil(SECTOR_SIZE as u32);
			let raw_total =
				part_start + reserved_sectors + num_fats * est_fat_secs + root_sectors + min_clusters * (spc as u32);
			let cyl_secs = heads * spt;
			raw_total.div_ceil(cyl_secs) * cyl_secs
		}
	};

	if total_sectors <= part_start + reserved_sectors + root_sectors + 4 {
		return Err(format!("disk too small: total_sectors={total_sectors}, part_start={part_start}"));
	}
	let part_sectors = total_sectors - part_start;

	let mut fat_sectors = 1u32;
	let mut data_clusters = 0u32;
	for _ in 0..8 {
		let data_start_rel = reserved_sectors + num_fats * fat_sectors + root_sectors;
		if part_sectors <= data_start_rel {
			return Err(format!("partition too small for FAT metadata ({part_sectors} sectors)"));
		}
		let data_sectors = part_sectors - data_start_rel;
		data_clusters = data_sectors / (spc as u32);
		let req_fat_bytes = if is_fat16 {
			(data_clusters + 2) * 2
		} else {
			((data_clusters + 2) * 3).div_ceil(2)
		};
		let next_fat_secs = req_fat_bytes.div_ceil(SECTOR_SIZE as u32).max(1);
		if next_fat_secs == fat_sectors {
			break;
		}
		fat_sectors = next_fat_secs;
	}

	if !is_fat16 && data_clusters >= 4085 {
		return Err(format!("FAT12 cannot address {data_clusters} clusters (max 4084)"));
	}
	if is_fat16 && data_clusters < 4085 {
		return Err(format!("FAT16 requires at least 4085 clusters (got {data_clusters})"));
	}
	if needed_clusters > data_clusters as usize {
		return Err(format!(
			"files require {needed_clusters} clusters but volume only has {data_clusters}"
		));
	}

	let mut img = vec![0u8; (total_sectors as usize) * SECTOR_SIZE];

	// 1. MBR
	if opts.mbr {
		let part_off = 0x1BE;
		let start_chs = lba_to_chs(part_start, heads, spt);
		let end_chs = lba_to_chs(total_sectors - 1, heads, spt);
		let part_type = if !is_fat16 {
			0x01
		} else if part_sectors < 65536 {
			0x04
		} else {
			0x06
		};
		img[part_off] = 0x00;
		img[part_off + 1..part_off + 4].copy_from_slice(&start_chs);
		img[part_off + 4] = part_type;
		img[part_off + 5..part_off + 8].copy_from_slice(&end_chs);
		img[part_off + 8..part_off + 12].copy_from_slice(&part_start.to_le_bytes());
		img[part_off + 12..part_off + 16].copy_from_slice(&part_sectors.to_le_bytes());
		img[0x1FE] = 0x55;
		img[0x1FF] = 0xAA;
	}

	// 2. VBR / BPB
	let vbr_off = (part_start as usize) * SECTOR_SIZE;
	let oem = encode_ascii_padded::<8>(&opts.oem_name);
	let vol_label = encode_ascii_padded::<11>(&opts.volume_label);
	let fs_label = encode_ascii_padded::<8>(if is_fat16 { "FAT16   " } else { "FAT12   " });
	let media_desc = if opts.mbr { 0xF8u8 } else { 0xF0u8 };

	img[vbr_off] = 0xEB;
	img[vbr_off + 1] = 0x3C;
	img[vbr_off + 2] = 0x90;
	img[vbr_off + 3..vbr_off + 11].copy_from_slice(&oem);
	img[vbr_off + 11..vbr_off + 13].copy_from_slice(&(SECTOR_SIZE as u16).to_le_bytes());
	img[vbr_off + 13] = spc;
	img[vbr_off + 14..vbr_off + 16].copy_from_slice(&(reserved_sectors as u16).to_le_bytes());
	img[vbr_off + 16] = num_fats as u8;
	img[vbr_off + 17..vbr_off + 19].copy_from_slice(&root_entries.to_le_bytes());
	let tot16 = if part_sectors < 65536 { part_sectors as u16 } else { 0 };
	img[vbr_off + 19..vbr_off + 21].copy_from_slice(&tot16.to_le_bytes());
	img[vbr_off + 21] = media_desc;
	img[vbr_off + 22..vbr_off + 24].copy_from_slice(&(fat_sectors as u16).to_le_bytes());
	img[vbr_off + 24..vbr_off + 26].copy_from_slice(&(spt as u16).to_le_bytes());
	img[vbr_off + 26..vbr_off + 28].copy_from_slice(&(heads as u16).to_le_bytes());
	img[vbr_off + 28..vbr_off + 32].copy_from_slice(&part_start.to_le_bytes());
	let tot32 = if part_sectors >= 65536 { part_sectors } else { 0 };
	img[vbr_off + 32..vbr_off + 36].copy_from_slice(&tot32.to_le_bytes());
	img[vbr_off + 36] = opts.drive_number;
	img[vbr_off + 38] = 0x29;
	img[vbr_off + 39..vbr_off + 43].copy_from_slice(&opts.volume_serial.to_le_bytes());
	img[vbr_off + 43..vbr_off + 54].copy_from_slice(&vol_label);
	img[vbr_off + 54..vbr_off + 62].copy_from_slice(&fs_label);
	img[vbr_off + 0x1FE] = 0x55;
	img[vbr_off + 0x1FF] = 0xAA;

	let fat1_off = ((part_start + reserved_sectors) as usize) * SECTOR_SIZE;
	let fat2_off = ((part_start + reserved_sectors + fat_sectors) as usize) * SECTOR_SIZE;
	let root_off = ((part_start + reserved_sectors + num_fats * fat_sectors) as usize) * SECTOR_SIZE;
	let data_off = root_off + (root_sectors as usize) * SECTOR_SIZE;
	let eoc: u16 = if is_fat16 { 0xFFFF } else { 0x0FFF };
	let (dos_time, dos_date) = encode_dos_time_date(opts.timestamp);

	let mut state = FatWriter {
		img: &mut img,
		is_fat16,
		fat1_off,
		fat2_off,
		root_off,
		data_off,
		root_entries: root_entries as usize,
		bytes_per_cluster,
		data_clusters: data_clusters as usize,
		next_cluster: 2,
		eoc,
		dos_time,
		dos_date,
		vol_label,
	};

	state.set_fat(0, (if is_fat16 { 0xFF00 } else { 0x0F00 }) | (media_desc as u16));
	state.set_fat(1, eoc);
	state.populate_dir(&mut root, true, 0)?;

	Ok(img)
}

struct FatWriter<'a> {
	img: &'a mut [u8],
	is_fat16: bool,
	fat1_off: usize,
	fat2_off: usize,
	root_off: usize,
	data_off: usize,
	root_entries: usize,
	bytes_per_cluster: usize,
	data_clusters: usize,
	next_cluster: usize,
	eoc: u16,
	dos_time: u16,
	dos_date: u16,
	vol_label: [u8; 11],
}

impl<'a> FatWriter<'a> {
	fn set_fat(&mut self, cluster: usize, value: u16) {
		if self.is_fat16 {
			let bytes = value.to_le_bytes();
			self.img[self.fat1_off + cluster * 2..self.fat1_off + cluster * 2 + 2].copy_from_slice(&bytes);
			self.img[self.fat2_off + cluster * 2..self.fat2_off + cluster * 2 + 2].copy_from_slice(&bytes);
		} else {
			let v = value & 0x0FFF;
			let off = (cluster * 3) / 2;
			for base in [self.fat1_off, self.fat2_off] {
				if (cluster & 1) == 0 {
					self.img[base + off] = (v & 0xFF) as u8;
					self.img[base + off + 1] = (self.img[base + off + 1] & 0xF0) | ((v >> 8) as u8 & 0x0F);
				} else {
					self.img[base + off] = (self.img[base + off] & 0x0F) | (((v << 4) & 0xF0) as u8);
					self.img[base + off + 1] = (v >> 4) as u8;
				}
			}
		}
	}

	fn alloc_chain(&mut self, count: usize) -> Result<u16, String> {
		if count == 0 {
			return Ok(0);
		}
		if self.next_cluster + count > self.data_clusters + 2 {
			return Err(format!(
				"FAT volume out of clusters (needed {count} at cluster {})",
				self.next_cluster
			));
		}
		let start = self.next_cluster;
		for i in 0..count {
			let c = start + i;
			let val = if i + 1 == count { self.eoc } else { (c + 1) as u16 };
			self.set_fat(c, val);
		}
		self.next_cluster += count;
		Ok(start as u16)
	}

	fn write_dir_entry(&mut self, ent_off: usize, short_name: &[u8; 11], attr: u8, start_cluster: u16, size: u32) {
		self.img[ent_off..ent_off + 11].copy_from_slice(short_name);
		self.img[ent_off + 11] = attr;
		if (attr & 0x08) == 0 {
			self.img[ent_off + 14..ent_off + 16].copy_from_slice(&self.dos_time.to_le_bytes());
			self.img[ent_off + 16..ent_off + 18].copy_from_slice(&self.dos_date.to_le_bytes());
			self.img[ent_off + 18..ent_off + 20].copy_from_slice(&self.dos_date.to_le_bytes());
		}
		self.img[ent_off + 22..ent_off + 24].copy_from_slice(&self.dos_time.to_le_bytes());
		self.img[ent_off + 24..ent_off + 26].copy_from_slice(&self.dos_date.to_le_bytes());
		self.img[ent_off + 26..ent_off + 28].copy_from_slice(&start_cluster.to_le_bytes());
		self.img[ent_off + 28..ent_off + 32].copy_from_slice(&size.to_le_bytes());
	}

	fn populate_dir(&mut self, node: &mut DirNode, is_root: bool, parent_cluster: u16) -> Result<(), String> {
		let mut entries: Vec<([u8; 11], u8, u16, u32)> = Vec::new();
		if is_root {
			entries.push((self.vol_label, 0x08, 0, 0));
		} else {
			entries.push((encode_ascii_padded::<11>("."), 0x10, node.start_cluster, 0));
			entries.push((encode_ascii_padded::<11>(".."), 0x10, parent_cluster, 0));
		}

		for (short_name, data, attr) in &node.files {
			let start_cluster = if data.is_empty() {
				0
			} else {
				let count = data.len().div_ceil(self.bytes_per_cluster);
				let start = self.alloc_chain(count)?;
				let off = self.data_off + ((start as usize) - 2) * self.bytes_per_cluster;
				self.img[off..off + data.len()].copy_from_slice(data);
				start
			};
			entries.push((*short_name, *attr, start_cluster, data.len() as u32));
		}

		for sub in node.subdirs.values_mut() {
			let sub_entries = 2 + sub.files.len() + sub.subdirs.len();
			let sub_clusters = (sub_entries * 32).div_ceil(self.bytes_per_cluster).max(1);
			sub.start_cluster = self.alloc_chain(sub_clusters)?;
			entries.push((sub.short_name, 0x10, sub.start_cluster, 0));
		}

		if is_root {
			if entries.len() > self.root_entries {
				return Err(format!(
					"root directory overflow: {} entries > max {}",
					entries.len(),
					self.root_entries
				));
			}
			for (i, (name, attr, clus, size)) in entries.iter().enumerate() {
				self.write_dir_entry(self.root_off + i * 32, name, *attr, *clus, *size);
			}
		} else {
			let base = self.data_off + ((node.start_cluster as usize) - 2) * self.bytes_per_cluster;
			for (i, (name, attr, clus, size)) in entries.iter().enumerate() {
				self.write_dir_entry(base + i * 32, name, *attr, *clus, *size);
			}
		}

		let next_parent = if is_root { 0 } else { node.start_cluster };
		for sub in node.subdirs.values_mut() {
			self.populate_dir(sub, false, next_parent)?;
		}
		Ok(())
	}
}

/// Recursively reads all loose files under `dir` and synthesizes a FAT12/FAT16 disk image in memory.
pub fn synthesize_from_dir(dir: &Path, opts: &VirtualFatOptions) -> Result<Vec<u8>, String> {
	let mut files = Vec::new();
	collect_dir_files(dir, dir, &mut files)?;
	files.sort_by(|a, b| a.path.cmp(&b.path));
	synthesize_fat_disk(&files, opts)
}

fn collect_dir_files(base: &Path, cur: &Path, out: &mut Vec<VirtualFatFile>) -> Result<(), String> {
	let rd = std::fs::read_dir(cur).map_err(|e| format!("{}: {e}", cur.display()))?;
	let mut entries: Vec<_> = rd.collect::<Result<Vec<_>, _>>().map_err(|e| format!("{}: {e}", cur.display()))?;
	entries.sort_by_key(|e| e.file_name());
	for ent in entries {
		let path = ent.path();
		let meta = ent.metadata().map_err(|e| format!("{}: {e}", path.display()))?;
		if meta.is_dir() {
			collect_dir_files(base, &path, out)?;
		} else if meta.is_file() {
			let rel = path
				.strip_prefix(base)
				.map_err(|e| format!("{}: {e}", path.display()))?
				.to_string_lossy()
				.replace('\\', "/");
			let data = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
			out.push(VirtualFatFile::new(rel, data));
		}
	}
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn r16(b: &[u8], o: usize) -> u16 {
		u16::from_le_bytes([b[o], b[o + 1]])
	}
	fn r32(b: &[u8], o: usize) -> u32 {
		u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
	}

	#[test]
	fn synthesize_fat12_with_nested_subdirs_and_multicluster_file() {
		let payload: Vec<u8> = (0..5000).map(|i| ((i * 29 + 7) & 0xFF) as u8).collect();
		let files = vec![
			VirtualFatFile::new("README.TXT", b"hello vibeos\r\n".to_vec()),
			VirtualFatFile::new("GAMES/DOOM.TXT", b"rip and tear\r\n".to_vec()),
			VirtualFatFile::new("GAMES/SUB/BIG.BIN", payload.clone()),
		];
		let opts = VirtualFatOptions {
			fat_type: VirtualFatType::Fat12,
			total_sectors: Some(4032),
			partition_start_lba: Some(63),
			sectors_per_cluster: Some(4),
			sectors_per_track: 63,
			heads: 16,
			root_entries: Some(128),
			volume_label: "WIN101EXTRA".to_string(),
			..Default::default()
		};
		let img = synthesize_fat_disk(&files, &opts).expect("synthesize FAT12");
		assert_eq!(img.len(), 4032 * 512);
		assert_eq!(img[0x1FE], 0x55);
		assert_eq!(img[0x1FF], 0xAA);
		assert_eq!(img[0x1BE + 4], 0x01); // FAT12 partition type
		assert_eq!(r32(&img, 0x1BE + 8), 63);
		assert_eq!(r32(&img, 0x1BE + 12), 3969);

		let vbr = 63 * 512;
		assert_eq!(&img[vbr + 54..vbr + 62], b"FAT12   ");
		let spf = r16(&img, vbr + 22) as usize;
		let fat1 = (63 + 1) * 512;
		let fat2 = (63 + 1 + spf) * 512;
		assert_eq!(&img[fat1..fat1 + spf * 512], &img[fat2..fat2 + spf * 512]);
	}

	#[test]
	fn synthesize_fat16_auto_and_dir_walk() {
		let files = vec![
			VirtualFatFile::new("AUTORUN.INF", b"[autorun]\r\n".to_vec()),
			VirtualFatFile::new("NET/MTCP.CFG", b"PACKETINT 0x60\r\n".to_vec()),
		];
		let opts = VirtualFatOptions {
			fat_type: VirtualFatType::Fat16,
			total_sectors: Some(5120),
			partition_start_lba: Some(32),
			sectors_per_cluster: Some(1),
			sectors_per_track: 32,
			heads: 8,
			root_entries: Some(512),
			volume_label: "VIBEBOX_ADD".to_string(),
			drive_number: 0x81,
			..Default::default()
		};
		let img = synthesize_fat_disk(&files, &opts).expect("synthesize FAT16");
		assert_eq!(img.len(), 5120 * 512);
		assert_eq!(img[0x1BE + 4], 0x04); // FAT16 < 32 MiB
		let vbr = 32 * 512;
		assert_eq!(&img[vbr + 54..vbr + 62], b"FAT16   ");
	}
}
