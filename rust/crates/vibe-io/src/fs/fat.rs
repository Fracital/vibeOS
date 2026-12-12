//! FAT12 / FAT16 / FAT32 read-write filesystem with VFAT Long File Name (LFN) support.
//!
//! Operates over any [`FatStorage`] backend (`Vec<u8>`, `&mut [u8]`, or reader/writer closures).
//! Supports BPB parsing, FAT table cluster chain traversal and allocation, 8.3 and UTF-16LE VFAT
//! LFN directory entries, path lookup, file read/write/create/delete, mkdir, rmdir, and rename.

use crate::fs::{DirEntry, FileKind, Filesystem, FsError, FsResult, Metadata, S_IFDIR, S_IFREG};

const ATTR_READ_ONLY: u8 = 0x01;
const ATTR_HIDDEN: u8 = 0x02;
const ATTR_SYSTEM: u8 = 0x04;
const ATTR_VOLUME_ID: u8 = 0x08;
const ATTR_DIRECTORY: u8 = 0x10;
const ATTR_ARCHIVE: u8 = 0x20;
const ATTR_LFN: u8 = 0x0F;

const DIR_ENTRY_SIZE: usize = 32;

/// Byte-level random-access storage for a FAT volume image.
pub trait FatStorage {
    fn len(&self) -> usize;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
    fn read_at(&self, offset: usize, buf: &mut [u8]) -> FsResult<()>;
    fn write_at(&mut self, offset: usize, data: &[u8]) -> FsResult<()>;
}

impl FatStorage for Vec<u8> {
    fn len(&self) -> usize {
        self.len()
    }
    fn read_at(&self, offset: usize, buf: &mut [u8]) -> FsResult<()> {
        let end = offset
            .checked_add(buf.len())
            .ok_or_else(|| FsError::Io("fat read overflow".into()))?;
        if end > self.len() {
            return Err(FsError::Io("fat read past end of image".into()));
        }
        buf.copy_from_slice(&self[offset..end]);
        Ok(())
    }
    fn write_at(&mut self, offset: usize, data: &[u8]) -> FsResult<()> {
        let end = offset
            .checked_add(data.len())
            .ok_or_else(|| FsError::Io("fat write overflow".into()))?;
        if end > self.len() {
            return Err(FsError::Io("fat write past end of image".into()));
        }
        self[offset..end].copy_from_slice(data);
        Ok(())
    }
}

impl FatStorage for &mut [u8] {
    fn len(&self) -> usize {
        <[u8]>::len(self)
    }
    fn read_at(&self, offset: usize, buf: &mut [u8]) -> FsResult<()> {
        let end = offset
            .checked_add(buf.len())
            .ok_or_else(|| FsError::Io("fat read overflow".into()))?;
        if end > self.len() {
            return Err(FsError::Io("fat read past end of slice".into()));
        }
        buf.copy_from_slice(&self[offset..end]);
        Ok(())
    }
    fn write_at(&mut self, offset: usize, data: &[u8]) -> FsResult<()> {
        let end = offset
            .checked_add(data.len())
            .ok_or_else(|| FsError::Io("fat write overflow".into()))?;
        if end > self.len() {
            return Err(FsError::Io("fat write past end of slice".into()));
        }
        self[offset..end].copy_from_slice(data);
        Ok(())
    }
}

/// Closure-backed [`FatStorage`] adapter.
pub struct ClosureStorage<R, W> {
    len: usize,
    read_fn: R,
    write_fn: W,
}

impl<R, W> ClosureStorage<R, W>
where
    R: Fn(usize, &mut [u8]) -> FsResult<()>,
    W: FnMut(usize, &[u8]) -> FsResult<()>,
{
    pub fn new(len: usize, read_fn: R, write_fn: W) -> Self {
        Self {
            len,
            read_fn,
            write_fn,
        }
    }
}

impl<R, W> FatStorage for ClosureStorage<R, W>
where
    R: Fn(usize, &mut [u8]) -> FsResult<()>,
    W: FnMut(usize, &[u8]) -> FsResult<()>,
{
    fn len(&self) -> usize {
        self.len
    }
    fn read_at(&self, offset: usize, buf: &mut [u8]) -> FsResult<()> {
        (self.read_fn)(offset, buf)
    }
    fn write_at(&mut self, offset: usize, data: &[u8]) -> FsResult<()> {
        (self.write_fn)(offset, data)
    }
}

/// FAT filesystem variant determined by data cluster count per Microsoft FAT specification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FatType {
    Fat12,
    Fat16,
    Fat32,
}

/// Parsed BIOS Parameter Block (BPB) of a FAT volume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FatBpb {
    pub fat_type: FatType,
    pub bytes_per_sector: u32,
    pub sectors_per_cluster: u32,
    pub cluster_bytes: usize,
    pub reserved_sectors: u32,
    pub num_fats: u32,
    pub root_entry_count: u32,
    pub total_sectors: u32,
    pub fat_size_sectors: u32,
    pub root_dir_sectors: u32,
    pub first_data_sector: u32,
    pub data_clusters: u32,
    pub root_cluster: u32,
    pub volume_label: String,
}

impl FatBpb {
    /// Parses a 512-byte FAT boot sector.
    pub fn parse(boot: &[u8]) -> FsResult<Self> {
        if boot.len() < 512 {
            return Err(FsError::InvalidFormat("FAT boot sector shorter than 512 bytes".into()));
        }
        let bytes_per_sector = read_u16(boot, 11) as u32;
        let sectors_per_cluster = boot[13] as u32;
        if bytes_per_sector < 512 || !bytes_per_sector.is_power_of_two() || bytes_per_sector > 4096 {
            return Err(FsError::InvalidFormat(format!(
                "invalid bytes_per_sector: {}",
                bytes_per_sector
            )));
        }
        if sectors_per_cluster == 0 || !sectors_per_cluster.is_power_of_two() {
            return Err(FsError::InvalidFormat(format!(
                "invalid sectors_per_cluster: {}",
                sectors_per_cluster
            )));
        }
        let reserved_sectors = read_u16(boot, 14) as u32;
        let num_fats = boot[16] as u32;
        if reserved_sectors == 0 || num_fats == 0 {
            return Err(FsError::InvalidFormat("FAT reserved_sectors or num_fats is zero".into()));
        }
        let root_entry_count = read_u16(boot, 17) as u32;
        let total_sectors_16 = read_u16(boot, 19) as u32;
        let fat_size_16 = read_u16(boot, 22) as u32;
        let total_sectors_32 = read_u32(boot, 32);
        let fat_size_32 = read_u32(boot, 36);

        let total_sectors = if total_sectors_16 != 0 {
            total_sectors_16
        } else {
            total_sectors_32
        };
        let fat_size_sectors = if fat_size_16 != 0 {
            fat_size_16
        } else {
            fat_size_32
        };
        if total_sectors == 0 || fat_size_sectors == 0 {
            return Err(FsError::InvalidFormat("FAT total_sectors or fat_size is zero".into()));
        }

        let root_dir_sectors =
            (root_entry_count * 32 + bytes_per_sector - 1) / bytes_per_sector;
        let first_data_sector = reserved_sectors + num_fats * fat_size_sectors + root_dir_sectors;
        if first_data_sector >= total_sectors {
            return Err(FsError::InvalidFormat("FAT first_data_sector past end of volume".into()));
        }
        let data_sectors = total_sectors - first_data_sector;
        let data_clusters = data_sectors / sectors_per_cluster;

        let fat_type = if data_clusters < 4085 {
            FatType::Fat12
        } else if data_clusters < 65525 {
            FatType::Fat16
        } else {
            FatType::Fat32
        };

        let root_cluster = if fat_type == FatType::Fat32 {
            read_u32(boot, 44)
        } else {
            0
        };

        let label_off = if fat_type == FatType::Fat32 { 71 } else { 43 };
        let volume_label = String::from_utf8_lossy(&boot[label_off..label_off + 11])
            .trim_end()
            .to_string();

        Ok(Self {
            fat_type,
            bytes_per_sector,
            sectors_per_cluster,
            cluster_bytes: (bytes_per_sector * sectors_per_cluster) as usize,
            reserved_sectors,
            num_fats,
            root_entry_count,
            total_sectors,
            fat_size_sectors,
            root_dir_sectors,
            first_data_sector,
            data_clusters,
            root_cluster,
            volume_label,
        })
    }

    /// Byte offset of the start of FAT copy `fat_index`.
    pub fn fat_offset(&self, fat_index: u32) -> usize {
        ((self.reserved_sectors + fat_index * self.fat_size_sectors) * self.bytes_per_sector) as usize
    }

    /// Byte offset of the fixed root directory (FAT12/FAT16).
    pub fn root_dir_offset(&self) -> usize {
        ((self.reserved_sectors + self.num_fats * self.fat_size_sectors) * self.bytes_per_sector)
            as usize
    }

    /// Byte length of the fixed root directory (FAT12/FAT16).
    pub fn root_dir_bytes(&self) -> usize {
        (self.root_dir_sectors * self.bytes_per_sector) as usize
    }

    /// Byte offset of data cluster `cluster` (clusters start at 2).
    pub fn cluster_offset(&self, cluster: u32) -> usize {
        let sector = self.first_data_sector + (cluster - 2) * self.sectors_per_cluster;
        (sector as usize) * (self.bytes_per_sector as usize)
    }

    fn eoc_min(&self) -> u32 {
        match self.fat_type {
            FatType::Fat12 => 0x0FF8,
            FatType::Fat16 => 0xFFF8,
            FatType::Fat32 => 0x0FFF_FFF8,
        }
    }

    fn eoc_value(&self) -> u32 {
        match self.fat_type {
            FatType::Fat12 => 0x0FFF,
            FatType::Fat16 => 0xFFFF,
            FatType::Fat32 => 0x0FFF_FFFF,
        }
    }

    fn bad_cluster(&self) -> u32 {
        match self.fat_type {
            FatType::Fat12 => 0x0FF7,
            FatType::Fat16 => 0xFFF7,
            FatType::Fat32 => 0x0FFF_FFF7,
        }
    }
}

/// Directory location: either the fixed FAT12/16 root region or a cluster chain.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DirLoc {
    FixedRoot,
    Cluster(u32),
}

/// Parsed directory record with its slot coordinates on disk.
#[derive(Debug, Clone)]
struct FatRecord {
    name: String,
    short_name: [u8; 11],
    attr: u8,
    first_cluster: u32,
    size: u32,
    crt_date: u16,
    crt_time: u16,
    wrt_date: u16,
    wrt_time: u16,
    /// First entry index (inclusive) in the directory stream (including LFN entries).
    first_slot: usize,
    /// 8.3 entry index in the directory stream.
    short_slot: usize,
}

impl FatRecord {
    fn is_dir(&self) -> bool {
        (self.attr & ATTR_DIRECTORY) != 0
    }

    fn to_metadata(&self) -> Metadata {
        let mtime_ms = dos_datetime_to_ms(self.wrt_date, self.wrt_time);
        let ctime_ms = dos_datetime_to_ms(self.crt_date, self.crt_time);
        let is_dir = self.is_dir();
        let readonly = (self.attr & ATTR_READ_ONLY) != 0;
        let perms = if is_dir {
            if readonly { 0o555 } else { 0o755 }
        } else if readonly {
            0o444
        } else {
            0o644
        };
        Metadata {
            kind: if is_dir {
                FileKind::Directory
            } else {
                FileKind::File
            },
            size: if is_dir { 0 } else { self.size as u64 },
            mode: (if is_dir { S_IFDIR } else { S_IFREG }) | perms,
            uid: 0,
            gid: 0,
            nlink: if is_dir { 2 } else { 1 },
            ino: self.first_cluster as u64,
            atime_ms: mtime_ms,
            mtime_ms,
            ctime_ms,
            readonly,
            hidden: (self.attr & ATTR_HIDDEN) != 0,
            system: (self.attr & ATTR_SYSTEM) != 0,
            archive: (self.attr & ATTR_ARCHIVE) != 0,
        }
    }
}

/// Read-write FAT12 / FAT16 / FAT32 filesystem.
pub struct FatFs<S: FatStorage = Vec<u8>> {
    storage: S,
    bpb: FatBpb,
}

impl<S: FatStorage> FatFs<S> {
    /// Opens an existing FAT volume from `storage`.
    pub fn open(storage: S) -> FsResult<Self> {
        let mut boot = [0u8; 512];
        storage.read_at(0, &mut boot)?;
        let bpb = FatBpb::parse(&boot)?;
        Ok(Self { storage, bpb })
    }

    /// Returns the parsed BPB metadata.
    pub fn bpb(&self) -> &FatBpb {
        &self.bpb
    }

    /// Consumes the filesystem and returns the underlying storage.
    pub fn into_inner(self) -> S {
        self.storage
    }

    /// Borrows the underlying storage.
    pub fn storage(&self) -> &S {
        &self.storage
    }

    fn root_loc(&self) -> DirLoc {
        if self.bpb.fat_type == FatType::Fat32 {
            DirLoc::Cluster(self.bpb.root_cluster)
        } else {
            DirLoc::FixedRoot
        }
    }

    /// Reads a FAT table entry for `cluster` from FAT 0.
    pub fn read_fat_entry(&self, cluster: u32) -> FsResult<u32> {
        let fat0 = self.bpb.fat_offset(0);
        match self.bpb.fat_type {
            FatType::Fat12 => {
                let byte_off = fat0 + (cluster as usize * 3) / 2;
                let mut pair = [0u8; 2];
                self.storage.read_at(byte_off, &mut pair)?;
                let raw = u16::from_le_bytes(pair) as u32;
                if cluster & 1 == 1 {
                    Ok(raw >> 4)
                } else {
                    Ok(raw & 0x0FFF)
                }
            }
            FatType::Fat16 => {
                let byte_off = fat0 + (cluster as usize) * 2;
                let mut pair = [0u8; 2];
                self.storage.read_at(byte_off, &mut pair)?;
                Ok(u16::from_le_bytes(pair) as u32)
            }
            FatType::Fat32 => {
                let byte_off = fat0 + (cluster as usize) * 4;
                let mut quad = [0u8; 4];
                self.storage.read_at(byte_off, &mut quad)?;
                Ok(u32::from_le_bytes(quad) & 0x0FFF_FFFF)
            }
        }
    }

    /// Writes a FAT table entry for `cluster` to every FAT copy.
    pub fn write_fat_entry(&mut self, cluster: u32, value: u32) -> FsResult<()> {
        for fat_idx in 0..self.bpb.num_fats {
            let fat_base = self.bpb.fat_offset(fat_idx);
            match self.bpb.fat_type {
                FatType::Fat12 => {
                    let byte_off = fat_base + (cluster as usize * 3) / 2;
                    let mut pair = [0u8; 2];
                    self.storage.read_at(byte_off, &mut pair)?;
                    let cur = u16::from_le_bytes(pair);
                    let next = if cluster & 1 == 1 {
                        (cur & 0x000F) | (((value & 0x0FFF) as u16) << 4)
                    } else {
                        (cur & 0xF000) | ((value & 0x0FFF) as u16)
                    };
                    self.storage.write_at(byte_off, &next.to_le_bytes())?;
                }
                FatType::Fat16 => {
                    let byte_off = fat_base + (cluster as usize) * 2;
                    let val = (value & 0xFFFF) as u16;
                    self.storage.write_at(byte_off, &val.to_le_bytes())?;
                }
                FatType::Fat32 => {
                    let byte_off = fat_base + (cluster as usize) * 4;
                    let mut quad = [0u8; 4];
                    self.storage.read_at(byte_off, &mut quad)?;
                    let high = u32::from_le_bytes(quad) & 0xF000_0000;
                    let val = high | (value & 0x0FFF_FFFF);
                    self.storage.write_at(byte_off, &val.to_le_bytes())?;
                }
            }
        }
        Ok(())
    }

    /// Returns the ordered list of clusters starting at `start_cluster`.
    pub fn cluster_chain(&self, start_cluster: u32) -> FsResult<Vec<u32>> {
        if start_cluster < 2 {
            return Ok(Vec::new());
        }
        let max_cluster = self.bpb.data_clusters + 2;
        let mut chain = Vec::new();
        let mut cur = start_cluster;
        let limit = self.bpb.data_clusters as usize + 1;
        while cur >= 2 && cur < max_cluster {
            if chain.len() >= limit {
                return Err(FsError::InvalidFormat("FAT cluster chain cycle detected".into()));
            }
            chain.push(cur);
            let next = self.read_fat_entry(cur)?;
            if next >= self.bpb.eoc_min() || next == 0 || next == self.bpb.bad_cluster() {
                break;
            }
            cur = next;
        }
        Ok(chain)
    }

    fn alloc_cluster(&mut self) -> FsResult<u32> {
        let max_cluster = self.bpb.data_clusters + 2;
        for c in 2..max_cluster {
            if self.read_fat_entry(c)? == 0 {
                let eoc = self.bpb.eoc_value();
                self.write_fat_entry(c, eoc)?;
                let zeros = vec![0u8; self.bpb.cluster_bytes];
                self.storage.write_at(self.bpb.cluster_offset(c), &zeros)?;
                return Ok(c);
            }
        }
        Err(FsError::NoSpace)
    }

    fn free_chain(&mut self, start_cluster: u32) -> FsResult<()> {
        if start_cluster < 2 {
            return Ok(());
        }
        let chain = self.cluster_chain(start_cluster)?;
        for c in chain {
            self.write_fat_entry(c, 0)?;
        }
        Ok(())
    }

    fn read_dir_bytes(&self, loc: DirLoc) -> FsResult<Vec<u8>> {
        match loc {
            DirLoc::FixedRoot => {
                let mut buf = vec![0u8; self.bpb.root_dir_bytes()];
                self.storage.read_at(self.bpb.root_dir_offset(), &mut buf)?;
                Ok(buf)
            }
            DirLoc::Cluster(start) => {
                let chain = self.cluster_chain(start)?;
                let mut buf = vec![0u8; chain.len() * self.bpb.cluster_bytes];
                for (i, &c) in chain.iter().enumerate() {
                    let off = i * self.bpb.cluster_bytes;
                    self.storage
                        .read_at(self.bpb.cluster_offset(c), &mut buf[off..off + self.bpb.cluster_bytes])?;
                }
                Ok(buf)
            }
        }
    }

    fn write_dir_slot(&mut self, loc: DirLoc, slot: usize, entry: &[u8; DIR_ENTRY_SIZE]) -> FsResult<()> {
        let byte_pos = slot * DIR_ENTRY_SIZE;
        match loc {
            DirLoc::FixedRoot => {
                if byte_pos + DIR_ENTRY_SIZE > self.bpb.root_dir_bytes() {
                    return Err(FsError::NoSpace);
                }
                self.storage
                    .write_at(self.bpb.root_dir_offset() + byte_pos, entry)
            }
            DirLoc::Cluster(start) => {
                let chain = self.cluster_chain(start)?;
                let cluster_idx = byte_pos / self.bpb.cluster_bytes;
                let in_cluster = byte_pos % self.bpb.cluster_bytes;
                if cluster_idx >= chain.len() {
                    return Err(FsError::NoSpace);
                }
                let off = self.bpb.cluster_offset(chain[cluster_idx]) + in_cluster;
                self.storage.write_at(off, entry)
            }
        }
    }

    fn parse_dir_records(&self, loc: DirLoc) -> FsResult<Vec<FatRecord>> {
        let data = self.read_dir_bytes(loc)?;
        let total_slots = data.len() / DIR_ENTRY_SIZE;
        let mut records = Vec::new();
        let mut lfn_parts: Vec<(u8, u8, Vec<u16>)> = Vec::new();
        let mut lfn_start: Option<usize> = None;

        for slot in 0..total_slots {
            let entry = &data[slot * DIR_ENTRY_SIZE..(slot + 1) * DIR_ENTRY_SIZE];
            let first = entry[0];
            if first == 0x00 {
                break;
            }
            if first == 0xE5 {
                lfn_parts.clear();
                lfn_start = None;
                continue;
            }
            let attr = entry[11];
            if attr == ATTR_LFN {
                if lfn_start.is_none() {
                    lfn_start = Some(slot);
                }
                let seq = entry[0] & 0x1F;
                let checksum = entry[13];
                let mut chars = Vec::with_capacity(13);
                for &off in &[1usize, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30] {
                    chars.push(read_u16(entry, off));
                }
                lfn_parts.push((seq, checksum, chars));
                continue;
            }
            if (attr & ATTR_VOLUME_ID) != 0 {
                lfn_parts.clear();
                lfn_start = None;
                continue;
            }

            let mut short_name = [0u8; 11];
            short_name.copy_from_slice(&entry[0..11]);
            let expected_sum = lfn_checksum(&short_name);

            let mut resolved_name: Option<String> = None;
            let mut first_slot = slot;
            if !lfn_parts.is_empty() && lfn_parts.iter().all(|(_, sum, _)| *sum == expected_sum) {
                lfn_parts.sort_by_key(|(seq, _, _)| *seq);
                let mut utf16 = Vec::new();
                'outer: for (_, _, chars) in &lfn_parts {
                    for &ch in chars {
                        if ch == 0x0000 || ch == 0xFFFF {
                            break 'outer;
                        }
                        utf16.push(ch);
                    }
                }
                if !utf16.is_empty() {
                    resolved_name = Some(String::from_utf16_lossy(&utf16));
                    if let Some(s) = lfn_start {
                        first_slot = s;
                    }
                }
            }
            lfn_parts.clear();
            lfn_start = None;

            let name = resolved_name.unwrap_or_else(|| decode_short_name(&short_name, entry[12]));
            let hi = if self.bpb.fat_type == FatType::Fat32 {
                read_u16(entry, 20) as u32
            } else {
                0
            };
            let lo = read_u16(entry, 26) as u32;
            let first_cluster = (hi << 16) | lo;
            let size = read_u32(entry, 28);
            let crt_time = read_u16(entry, 14);
            let crt_date = read_u16(entry, 16);
            let wrt_time = read_u16(entry, 22);
            let wrt_date = read_u16(entry, 24);

            records.push(FatRecord {
                name,
                short_name,
                attr,
                first_cluster,
                size,
                crt_date,
                crt_time,
                wrt_date,
                wrt_time,
                first_slot,
                short_slot: slot,
            });
        }
        Ok(records)
    }

    fn find_in_dir(&self, loc: DirLoc, name: &str) -> FsResult<Option<FatRecord>> {
        let want = name.to_ascii_lowercase();
        for rec in self.parse_dir_records(loc)? {
            if rec.name.to_ascii_lowercase() == want {
                return Ok(Some(rec));
            }
        }
        Ok(None)
    }

    fn resolve_dir(&self, parts: &[&str]) -> FsResult<DirLoc> {
        let mut cur = self.root_loc();
        for part in parts {
            let rec = self
                .find_in_dir(cur, part)?
                .ok_or_else(|| FsError::NotFound((*part).to_string()))?;
            if !rec.is_dir() {
                return Err(FsError::NotDirectory((*part).to_string()));
            }
            cur = if rec.first_cluster == 0 {
                self.root_loc()
            } else {
                DirLoc::Cluster(rec.first_cluster)
            };
        }
        Ok(cur)
    }

    fn split_parent<'a>(&self, path: &'a str) -> FsResult<(DirLoc, &'a str)> {
        let parts = split_fat_path(path);
        if parts.is_empty() {
            return Err(FsError::InvalidPath(path.to_string()));
        }
        let name = parts[parts.len() - 1];
        let parent = self.resolve_dir(&parts[..parts.len() - 1])?;
        Ok((parent, name))
    }

    fn find_free_slots(&mut self, loc: DirLoc, needed: usize) -> FsResult<usize> {
        let data = self.read_dir_bytes(loc)?;
        let total_slots = data.len() / DIR_ENTRY_SIZE;
        let mut run_start = 0usize;
        let mut run_len = 0usize;
        for slot in 0..total_slots {
            let first = data[slot * DIR_ENTRY_SIZE];
            if first == 0x00 || first == 0xE5 {
                if run_len == 0 {
                    run_start = slot;
                }
                run_len += 1;
                if run_len >= needed {
                    return Ok(run_start);
                }
            } else {
                run_len = 0;
            }
        }
        // Extend directory cluster chain if not fixed root
        match loc {
            DirLoc::FixedRoot => Err(FsError::NoSpace),
            DirLoc::Cluster(start) => {
                let chain = self.cluster_chain(start)?;
                let last = *chain.last().ok_or(FsError::NoSpace)?;
                let new_cluster = self.alloc_cluster()?;
                self.write_fat_entry(last, new_cluster)?;
                let slots_per_cluster = self.bpb.cluster_bytes / DIR_ENTRY_SIZE;
                if run_len + slots_per_cluster >= needed {
                    Ok(if run_len > 0 { run_start } else { total_slots })
                } else {
                    self.find_free_slots(loc, needed)
                }
            }
        }
    }

    fn insert_entry(
        &mut self,
        dir: DirLoc,
        name: &str,
        attr: u8,
        first_cluster: u32,
        size: u32,
    ) -> FsResult<()> {
        let existing_shorts: Vec<[u8; 11]> = self
            .parse_dir_records(dir)?
            .into_iter()
            .map(|r| r.short_name)
            .collect();
        let (short_name, needs_lfn, nt_res) = make_short_name(name, &existing_shorts);
        let lfn_entries = if needs_lfn {
            build_lfn_entries(name, &short_name)
        } else {
            Vec::new()
        };
        let total_needed = lfn_entries.len() + 1;
        let start_slot = self.find_free_slots(dir, total_needed)?;

        for (i, lfn) in lfn_entries.iter().enumerate() {
            self.write_dir_slot(dir, start_slot + i, lfn)?;
        }

        let mut short_entry = [0u8; DIR_ENTRY_SIZE];
        short_entry[0..11].copy_from_slice(&short_name);
        short_entry[11] = attr;
        short_entry[12] = nt_res;
        // Default valid DOS date: 2026-01-01 ((2026-1980)<<9 | 1<<5 | 1)
        let default_date: u16 = ((2026 - 1980) << 9) | (1 << 5) | 1;
        write_u16(&mut short_entry, 16, default_date);
        write_u16(&mut short_entry, 18, default_date);
        write_u16(&mut short_entry, 24, default_date);
        if self.bpb.fat_type == FatType::Fat32 {
            write_u16(&mut short_entry, 20, ((first_cluster >> 16) & 0xFFFF) as u16);
        }
        write_u16(&mut short_entry, 26, (first_cluster & 0xFFFF) as u16);
        write_u32(&mut short_entry, 28, size);

        self.write_dir_slot(dir, start_slot + lfn_entries.len(), &short_entry)?;
        Ok(())
    }

    fn mark_record_deleted(&mut self, dir: DirLoc, rec: &FatRecord) -> FsResult<()> {
        let data = self.read_dir_bytes(dir)?;
        for slot in rec.first_slot..=rec.short_slot {
            let mut entry = [0u8; DIR_ENTRY_SIZE];
            entry.copy_from_slice(&data[slot * DIR_ENTRY_SIZE..(slot + 1) * DIR_ENTRY_SIZE]);
            entry[0] = 0xE5;
            self.write_dir_slot(dir, slot, &entry)?;
        }
        Ok(())
    }

    fn write_data_to_clusters(&mut self, data: &[u8]) -> FsResult<u32> {
        if data.is_empty() {
            return Ok(0);
        }
        let cluster_bytes = self.bpb.cluster_bytes;
        let needed = (data.len() + cluster_bytes - 1) / cluster_bytes;
        let mut clusters = Vec::with_capacity(needed);
        for _ in 0..needed {
            match self.alloc_cluster() {
                Ok(c) => clusters.push(c),
                Err(e) => {
                    for prev in clusters {
                        let _ = self.write_fat_entry(prev, 0);
                    }
                    return Err(e);
                }
            }
        }
        for i in 0..clusters.len() {
            let next = if i + 1 < clusters.len() {
                clusters[i + 1]
            } else {
                self.bpb.eoc_value()
            };
            self.write_fat_entry(clusters[i], next)?;
            let start = i * cluster_bytes;
            let end = (start + cluster_bytes).min(data.len());
            self.storage
                .write_at(self.bpb.cluster_offset(clusters[i]), &data[start..end])?;
        }
        Ok(clusters[0])
    }
}

impl<S: FatStorage> Filesystem for FatFs<S> {
    fn stat(&self, path: &str) -> FsResult<Metadata> {
        let parts = split_fat_path(path);
        if parts.is_empty() {
            return Ok(Metadata::directory());
        }
        let parent = self.resolve_dir(&parts[..parts.len() - 1])?;
        let name = parts[parts.len() - 1];
        let rec = self
            .find_in_dir(parent, name)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        Ok(rec.to_metadata())
    }

    fn readdir(&self, path: &str) -> FsResult<Vec<DirEntry>> {
        let parts = split_fat_path(path);
        let dir = self.resolve_dir(&parts)?;
        let mut out = Vec::new();
        for rec in self.parse_dir_records(dir)? {
            if rec.name == "." || rec.name == ".." {
                continue;
            }
            let is_dir = rec.is_dir();
            out.push(DirEntry {
                name: rec.name,
                kind: if is_dir {
                    FileKind::Directory
                } else {
                    FileKind::File
                },
                size: if is_dir { 0 } else { rec.size as u64 },
                ino: rec.first_cluster as u64,
            });
        }
        Ok(out)
    }

    fn read_file(&self, path: &str) -> FsResult<Vec<u8>> {
        let (parent, name) = self.split_parent(path)?;
        let rec = self
            .find_in_dir(parent, name)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        if rec.is_dir() {
            return Err(FsError::IsDirectory(path.to_string()));
        }
        let size = rec.size as usize;
        if size == 0 || rec.first_cluster < 2 {
            return Ok(Vec::new());
        }
        let chain = self.cluster_chain(rec.first_cluster)?;
        let mut out = Vec::with_capacity(size);
        let mut remaining = size;
        let mut buf = vec![0u8; self.bpb.cluster_bytes];
        for c in chain {
            if remaining == 0 {
                break;
            }
            self.storage.read_at(self.bpb.cluster_offset(c), &mut buf)?;
            let take = remaining.min(self.bpb.cluster_bytes);
            out.extend_from_slice(&buf[..take]);
            remaining -= take;
        }
        Ok(out)
    }

    fn write_file(&mut self, path: &str, data: &[u8]) -> FsResult<()> {
        let (parent, name) = self.split_parent(path)?;
        if let Some(existing) = self.find_in_dir(parent, name)? {
            if existing.is_dir() {
                return Err(FsError::IsDirectory(path.to_string()));
            }
            self.free_chain(existing.first_cluster)?;
            let new_cluster = self.write_data_to_clusters(data)?;
            let dir_bytes = self.read_dir_bytes(parent)?;
            let mut entry = [0u8; DIR_ENTRY_SIZE];
            let off = existing.short_slot * DIR_ENTRY_SIZE;
            entry.copy_from_slice(&dir_bytes[off..off + DIR_ENTRY_SIZE]);
            if self.bpb.fat_type == FatType::Fat32 {
                write_u16(&mut entry, 20, ((new_cluster >> 16) & 0xFFFF) as u16);
            }
            write_u16(&mut entry, 26, (new_cluster & 0xFFFF) as u16);
            write_u32(&mut entry, 28, data.len() as u32);
            self.write_dir_slot(parent, existing.short_slot, &entry)?;
            Ok(())
        } else {
            let new_cluster = self.write_data_to_clusters(data)?;
            self.insert_entry(parent, name, ATTR_ARCHIVE, new_cluster, data.len() as u32)
        }
    }

    fn mkdir(&mut self, path: &str) -> FsResult<()> {
        let (parent, name) = self.split_parent(path)?;
        if self.find_in_dir(parent, name)?.is_some() {
            return Err(FsError::AlreadyExists(path.to_string()));
        }
        let dir_cluster = self.alloc_cluster()?;
        let parent_cluster = match parent {
            DirLoc::FixedRoot => 0,
            DirLoc::Cluster(c) => {
                if self.bpb.fat_type == FatType::Fat32 && c == self.bpb.root_cluster {
                    0
                } else {
                    c
                }
            }
        };

        // Write "." and ".." entries
        let mut dot = [0u8; DIR_ENTRY_SIZE];
        dot[0..11].copy_from_slice(b".          ");
        dot[11] = ATTR_DIRECTORY;
        if self.bpb.fat_type == FatType::Fat32 {
            write_u16(&mut dot, 20, ((dir_cluster >> 16) & 0xFFFF) as u16);
        }
        write_u16(&mut dot, 26, (dir_cluster & 0xFFFF) as u16);

        let mut dotdot = [0u8; DIR_ENTRY_SIZE];
        dotdot[0..11].copy_from_slice(b"..         ");
        dotdot[11] = ATTR_DIRECTORY;
        if self.bpb.fat_type == FatType::Fat32 {
            write_u16(&mut dotdot, 20, ((parent_cluster >> 16) & 0xFFFF) as u16);
        }
        write_u16(&mut dotdot, 26, (parent_cluster & 0xFFFF) as u16);

        let base = self.bpb.cluster_offset(dir_cluster);
        self.storage.write_at(base, &dot)?;
        self.storage.write_at(base + DIR_ENTRY_SIZE, &dotdot)?;

        self.insert_entry(parent, name, ATTR_DIRECTORY, dir_cluster, 0)
    }

    fn unlink(&mut self, path: &str) -> FsResult<()> {
        let (parent, name) = self.split_parent(path)?;
        let rec = self
            .find_in_dir(parent, name)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        if rec.is_dir() {
            return Err(FsError::IsDirectory(path.to_string()));
        }
        self.free_chain(rec.first_cluster)?;
        self.mark_record_deleted(parent, &rec)
    }

    fn rmdir(&mut self, path: &str) -> FsResult<()> {
        let (parent, name) = self.split_parent(path)?;
        let rec = self
            .find_in_dir(parent, name)?
            .ok_or_else(|| FsError::NotFound(path.to_string()))?;
        if !rec.is_dir() {
            return Err(FsError::NotDirectory(path.to_string()));
        }
        let child_records = self.parse_dir_records(DirLoc::Cluster(rec.first_cluster))?;
        let non_dot = child_records
            .iter()
            .any(|r| r.name != "." && r.name != "..");
        if non_dot {
            return Err(FsError::DirectoryNotEmpty(path.to_string()));
        }
        self.free_chain(rec.first_cluster)?;
        self.mark_record_deleted(parent, &rec)
    }

    fn rename(&mut self, from: &str, to: &str) -> FsResult<()> {
        let (src_parent, src_name) = self.split_parent(from)?;
        let (dst_parent, dst_name) = self.split_parent(to)?;
        let rec = self
            .find_in_dir(src_parent, src_name)?
            .ok_or_else(|| FsError::NotFound(from.to_string()))?;
        if let Some(existing) = self.find_in_dir(dst_parent, dst_name)? {
            if existing.is_dir() != rec.is_dir() {
                return Err(if existing.is_dir() {
                    FsError::IsDirectory(to.to_string())
                } else {
                    FsError::NotDirectory(to.to_string())
                });
            }
            if existing.is_dir() {
                self.rmdir(to)?;
            } else {
                self.unlink(to)?;
            }
        }
        self.insert_entry(dst_parent, dst_name, rec.attr, rec.first_cluster, rec.size)?;
        self.mark_record_deleted(src_parent, &rec)?;
        // Update ".." if moving a directory to a different parent
        if rec.is_dir() && src_parent != dst_parent && rec.first_cluster >= 2 {
            let new_parent_cluster = match dst_parent {
                DirLoc::FixedRoot => 0,
                DirLoc::Cluster(c) => {
                    if self.bpb.fat_type == FatType::Fat32 && c == self.bpb.root_cluster {
                        0
                    } else {
                        c
                    }
                }
            };
            let mut dotdot = [0u8; DIR_ENTRY_SIZE];
            let off = self.bpb.cluster_offset(rec.first_cluster) + DIR_ENTRY_SIZE;
            self.storage.read_at(off, &mut dotdot)?;
            if &dotdot[0..2] == b".." {
                if self.bpb.fat_type == FatType::Fat32 {
                    write_u16(&mut dotdot, 20, ((new_parent_cluster >> 16) & 0xFFFF) as u16);
                }
                write_u16(&mut dotdot, 26, (new_parent_cluster & 0xFFFF) as u16);
                self.storage.write_at(off, &dotdot)?;
            }
        }
        Ok(())
    }
}

/// Formats an in-memory FAT12 image with the given total sector count (512 bytes/sector).
pub fn format_fat12(total_sectors: u32, label: &str) -> FatFs<Vec<u8>> {
    let bps = 512usize;
    let spc = 1u32;
    let reserved = 1u32;
    let num_fats = 2u32;
    let root_entries = 224u32;
    let root_sectors = (root_entries * 32 + 511) / 512;
    let approx_clusters = total_sectors.saturating_sub(reserved + root_sectors);
    let fat_sectors = ((approx_clusters * 3 / 2 + 511) / 512).max(1);

    let mut img = vec![0u8; total_sectors as usize * bps];
    img[0] = 0xEB;
    img[1] = 0x3C;
    img[2] = 0x90;
    img[3..11].copy_from_slice(b"VIBEOS  ");
    write_u16(&mut img, 11, bps as u16);
    img[13] = spc as u8;
    write_u16(&mut img, 14, reserved as u16);
    img[16] = num_fats as u8;
    write_u16(&mut img, 17, root_entries as u16);
    write_u16(&mut img, 19, total_sectors as u16);
    img[21] = 0xF0;
    write_u16(&mut img, 22, fat_sectors as u16);
    img[38] = 0x29;
    write_label(&mut img, 43, label);
    img[54..62].copy_from_slice(b"FAT12   ");
    img[510] = 0x55;
    img[511] = 0xAA;

    for f in 0..num_fats {
        let off = ((reserved + f * fat_sectors) as usize) * bps;
        img[off] = 0xF0;
        img[off + 1] = 0xFF;
        img[off + 2] = 0xFF;
    }

    FatFs::open(img).expect("formatted FAT12 image must parse")
}

/// Formats an in-memory FAT16 image with the given total sector count (minimum ~4200 sectors).
pub fn format_fat16(total_sectors: u32, label: &str) -> FatFs<Vec<u8>> {
    let bps = 512usize;
    let spc = 1u32;
    let reserved = 1u32;
    let num_fats = 2u32;
    let root_entries = 512u32;
    let root_sectors = (root_entries * 32 + 511) / 512;
    let approx_clusters = total_sectors.saturating_sub(reserved + root_sectors);
    let fat_sectors = ((approx_clusters * 2 + 511) / 512).max(1);

    let mut img = vec![0u8; total_sectors as usize * bps];
    img[0] = 0xEB;
    img[1] = 0x3C;
    img[2] = 0x90;
    img[3..11].copy_from_slice(b"VIBEOS  ");
    write_u16(&mut img, 11, bps as u16);
    img[13] = spc as u8;
    write_u16(&mut img, 14, reserved as u16);
    img[16] = num_fats as u8;
    write_u16(&mut img, 17, root_entries as u16);
    if total_sectors < 65536 {
        write_u16(&mut img, 19, total_sectors as u16);
    } else {
        write_u32(&mut img, 32, total_sectors);
    }
    img[21] = 0xF8;
    write_u16(&mut img, 22, fat_sectors as u16);
    img[38] = 0x29;
    write_label(&mut img, 43, label);
    img[54..62].copy_from_slice(b"FAT16   ");
    img[510] = 0x55;
    img[511] = 0xAA;

    for f in 0..num_fats {
        let off = ((reserved + f * fat_sectors) as usize) * bps;
        img[off] = 0xF8;
        img[off + 1] = 0xFF;
        img[off + 2] = 0xFF;
        img[off + 3] = 0xFF;
    }

    FatFs::open(img).expect("formatted FAT16 image must parse")
}

/// Formats an in-memory FAT32 image with the given total sector count (minimum ~66600 sectors).
pub fn format_fat32(total_sectors: u32, label: &str) -> FatFs<Vec<u8>> {
    let bps = 512usize;
    let spc = 1u32;
    let reserved = 32u32;
    let num_fats = 2u32;
    let approx_clusters = total_sectors.saturating_sub(reserved);
    let fat_sectors = ((approx_clusters * 4 + 511) / 512).max(1);

    let mut img = vec![0u8; total_sectors as usize * bps];
    img[0] = 0xEB;
    img[1] = 0x58;
    img[2] = 0x90;
    img[3..11].copy_from_slice(b"VIBEOS  ");
    write_u16(&mut img, 11, bps as u16);
    img[13] = spc as u8;
    write_u16(&mut img, 14, reserved as u16);
    img[16] = num_fats as u8;
    write_u16(&mut img, 17, 0);
    write_u16(&mut img, 19, 0);
    img[21] = 0xF8;
    write_u16(&mut img, 22, 0);
    write_u32(&mut img, 32, total_sectors);
    write_u32(&mut img, 36, fat_sectors);
    write_u32(&mut img, 44, 2); // root cluster = 2
    write_u16(&mut img, 48, 1); // FSInfo sector
    write_u16(&mut img, 50, 6); // Backup boot sector
    img[66] = 0x29;
    write_label(&mut img, 71, label);
    img[82..90].copy_from_slice(b"FAT32   ");
    img[510] = 0x55;
    img[511] = 0xAA;

    for f in 0..num_fats {
        let off = ((reserved + f * fat_sectors) as usize) * bps;
        write_u32(&mut img, off, 0x0FFF_FFF8);
        write_u32(&mut img, off + 4, 0x0FFF_FFFF);
        write_u32(&mut img, off + 8, 0x0FFF_FFFF); // cluster 2 = root dir EOC
    }

    FatFs::open(img).expect("formatted FAT32 image must parse")
}

fn write_label(buf: &mut [u8], off: usize, label: &str) {
    let bytes = label.as_bytes();
    for i in 0..11 {
        buf[off + i] = if i < bytes.len() {
            bytes[i].to_ascii_uppercase()
        } else {
            b' '
        };
    }
}

fn split_fat_path(path: &str) -> Vec<&str> {
    path.split(|c| c == '/' || c == '\\')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect()
}

/// Computes the VFAT LFN checksum of an 11-byte 8.3 short name.
pub fn lfn_checksum(short_name: &[u8; 11]) -> u8 {
    let mut sum: u8 = 0;
    for &b in short_name {
        sum = sum.rotate_right(1).wrapping_add(b);
    }
    sum
}

fn decode_short_name(raw: &[u8; 11], nt_res: u8) -> String {
    let mut base_bytes = [0u8; 8];
    base_bytes.copy_from_slice(&raw[0..8]);
    if base_bytes[0] == 0x05 {
        base_bytes[0] = 0xE5;
    }
    let mut base = String::from_utf8_lossy(&base_bytes).trim_end().to_string();
    let mut ext = String::from_utf8_lossy(&raw[8..11]).trim_end().to_string();
    if (nt_res & 0x08) != 0 {
        base = base.to_ascii_lowercase();
    }
    if (nt_res & 0x10) != 0 {
        ext = ext.to_ascii_lowercase();
    }
    if ext.is_empty() {
        base
    } else {
        format!("{}.{}", base, ext)
    }
}

fn is_valid_83_char(c: char) -> bool {
    c.is_ascii_alphanumeric()
        || matches!(
            c,
            '!' | '#' | '$' | '%' | '&' | '\'' | '(' | ')' | '-' | '@' | '^' | '_' | '`' | '{' | '}' | '~'
        )
}

fn make_short_name(name: &str, existing: &[[u8; 11]]) -> ([u8; 11], bool, u8) {
    // Check if name fits cleanly in 8.3 without LFN
    let dot_count = name.chars().filter(|&c| c == '.').count();
    if dot_count <= 1 && !name.starts_with('.') && !name.ends_with('.') && name.is_ascii() {
        let (base, ext) = match name.split_once('.') {
            Some((b, e)) => (b, e),
            None => (name, ""),
        };
        if !base.is_empty()
            && base.len() <= 8
            && ext.len() <= 3
            && base.chars().all(is_valid_83_char)
            && ext.chars().all(is_valid_83_char)
        {
            let base_all_upper = base.chars().all(|c| !c.is_ascii_lowercase());
            let base_all_lower = base.chars().all(|c| !c.is_ascii_uppercase());
            let ext_all_upper = ext.chars().all(|c| !c.is_ascii_lowercase());
            let ext_all_lower = ext.chars().all(|c| !c.is_ascii_uppercase());
            if (base_all_upper || base_all_lower) && (ext_all_upper || ext_all_lower) {
                let mut raw = [b' '; 11];
                for (i, b) in base.bytes().enumerate() {
                    raw[i] = b.to_ascii_uppercase();
                }
                for (i, b) in ext.bytes().enumerate() {
                    raw[8 + i] = b.to_ascii_uppercase();
                }
                let mut nt_res = 0u8;
                if base_all_lower && base.chars().any(|c| c.is_ascii_alphabetic()) {
                    nt_res |= 0x08;
                }
                if ext_all_lower && ext.chars().any(|c| c.is_ascii_alphabetic()) {
                    nt_res |= 0x10;
                }
                return (raw, false, nt_res);
            }
        }
    }

    // Generate unique ~N basis short name for VFAT LFN
    let (raw_base, raw_ext) = match name.rsplit_once('.') {
        Some((b, e)) if !b.is_empty() => (b, e),
        _ => (name, ""),
    };
    let clean_base: Vec<u8> = raw_base
        .chars()
        .filter(|c| is_valid_83_char(*c))
        .map(|c| (c as u8).to_ascii_uppercase())
        .collect();
    let clean_ext: Vec<u8> = raw_ext
        .chars()
        .filter(|c| is_valid_83_char(*c))
        .take(3)
        .map(|c| (c as u8).to_ascii_uppercase())
        .collect();

    for n in 1u32..999_999 {
        let suffix = format!("~{}", n);
        let prefix_len = 8usize.saturating_sub(suffix.len()).min(clean_base.len());
        let mut raw = [b' '; 11];
        for i in 0..prefix_len {
            raw[i] = clean_base[i];
        }
        for (i, b) in suffix.bytes().enumerate() {
            raw[prefix_len + i] = b;
        }
        for (i, &b) in clean_ext.iter().enumerate() {
            raw[8 + i] = b;
        }
        if !existing.contains(&raw) {
            return (raw, true, 0);
        }
    }
    ([b'F', b'I', b'L', b'E', b'~', b'1', b' ', b' ', b' ', b' ', b' '], true, 0)
}

fn build_lfn_entries(name: &str, short_name: &[u8; 11]) -> Vec<[u8; DIR_ENTRY_SIZE]> {
    let utf16: Vec<u16> = name.encode_utf16().collect();
    let checksum = lfn_checksum(short_name);
    let num_entries = (utf16.len() + 12) / 13;
    let mut entries = Vec::with_capacity(num_entries);
    let offsets = [1usize, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];

    for seq in (1..=num_entries).rev() {
        let mut e = [0u8; DIR_ENTRY_SIZE];
        e[0] = (seq as u8) | if seq == num_entries { 0x40 } else { 0 };
        e[11] = ATTR_LFN;
        e[12] = 0;
        e[13] = checksum;
        e[26] = 0;
        e[27] = 0;

        let base = (seq - 1) * 13;
        for (j, &off) in offsets.iter().enumerate() {
            let idx = base + j;
            let code = if idx < utf16.len() {
                utf16[idx]
            } else if idx == utf16.len() {
                0x0000
            } else {
                0xFFFF
            };
            write_u16(&mut e, off, code);
        }
        entries.push(e);
    }
    entries
}

fn dos_datetime_to_ms(date: u16, time: u16) -> u64 {
    if date == 0 {
        return 0;
    }
    let year = ((date >> 9) & 0x7F) as u64 + 1980;
    let month = ((date >> 5) & 0x0F).clamp(1, 12) as u64;
    let day = (date & 0x1F).clamp(1, 31) as u64;
    let hour = ((time >> 11) & 0x1F) as u64;
    let min = ((time >> 5) & 0x3F) as u64;
    let sec = ((time & 0x1F) * 2) as u64;
    // Approximate days since 1970-01-01
    let days = (year - 1970) * 365 + (year - 1969) / 4 + (month - 1) * 30 + (day - 1);
    ((days * 86400) + hour * 3600 + min * 60 + sec) * 1000
}

fn read_u16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn read_u32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn write_u16(b: &mut [u8], o: usize, v: u16) {
    let bytes = v.to_le_bytes();
    b[o] = bytes[0];
    b[o + 1] = bytes[1];
}

fn write_u32(b: &mut [u8], o: usize, v: u32) {
    let bytes = v.to_le_bytes();
    b[o..o + 4].copy_from_slice(&bytes);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn fat12_read_write_lfn_mkdir_delete() {
        let mut fs = format_fat12(2880, "FLOPPY");
        assert_eq!(fs.bpb().fat_type, FatType::Fat12);
        assert_eq!(fs.bpb().volume_label, "FLOPPY");

        // 8.3 file
        fs.write_file("/AUTOEXEC.BAT", b"@echo off\r\n").unwrap();
        assert_eq!(fs.read_file("/autoexec.bat").unwrap(), b"@echo off\r\n");

        // Long filename (VFAT LFN) + multi-cluster payload
        let big: Vec<u8> = (0..4096).map(|i| (i & 0xFF) as u8).collect();
        fs.write_file("/My Very Long Document Name (2026).txt", &big)
            .unwrap();
        assert_eq!(
            fs.read_file("/my very long document name (2026).txt")
                .unwrap(),
            big
        );

        // Nested directory + file + rename + rmdir
        fs.mkdir("/System").unwrap();
        fs.mkdir("/System/Drivers").unwrap();
        fs.write_file("/System/Drivers/vibe.sys", b"DRVDATA").unwrap();
        assert_eq!(fs.read_file("\\System\\Drivers\\vibe.sys").unwrap(), b"DRVDATA");

        fs.rename("/System/Drivers/vibe.sys", "/System/vibe2.sys")
            .unwrap();
        assert!(fs.read_file("/System/Drivers/vibe.sys").is_err());
        assert_eq!(fs.read_file("/System/vibe2.sys").unwrap(), b"DRVDATA");

        fs.rmdir("/System/Drivers").unwrap();
        assert!(fs.stat("/System/Drivers").is_err());

        // Overwrite existing file with smaller data
        fs.write_file("/My Very Long Document Name (2026).txt", b"short")
            .unwrap();
        assert_eq!(
            fs.read_file("/My Very Long Document Name (2026).txt")
                .unwrap(),
            b"short"
        );

        fs.unlink("/AUTOEXEC.BAT").unwrap();
        let root_names: Vec<String> = fs
            .readdir("/")
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert!(root_names.contains(&"System".to_string()));
        assert!(root_names.contains(&"My Very Long Document Name (2026).txt".to_string()));
        assert!(!root_names.contains(&"AUTOEXEC.BAT".to_string()));
    }

    #[test]
    fn fat16_multi_cluster_and_unicode_lfn() {
        let mut fs = format_fat16(5000, "DOS16");
        assert_eq!(fs.bpb().fat_type, FatType::Fat16);

        let payload = vec![0xA5u8; 3000];
        fs.write_file("/café_notes.md", &payload).unwrap();
        assert_eq!(fs.read_file("/café_notes.md").unwrap(), payload);

        let meta = fs.stat("/café_notes.md").unwrap();
        assert!(meta.is_file());
        assert_eq!(meta.size, 3000);
    }

    #[test]
    fn fat32_root_cluster_and_subdirs() {
        let mut fs = format_fat32(68000, "WIN32VOL");
        assert_eq!(fs.bpb().fat_type, FatType::Fat32);
        assert_eq!(fs.bpb().root_cluster, 2);

        fs.mkdir("/Windows").unwrap();
        fs.mkdir("/Windows/System32").unwrap();
        fs.write_file("/Windows/System32/ntoskrnl.exe", b"MZ\x90\x00KERNEL")
            .unwrap();
        assert_eq!(
            fs.read_file("/WINDOWS/SYSTEM32/NTOSKRNL.EXE").unwrap(),
            b"MZ\x90\x00KERNEL"
        );

        let entries = fs.readdir("/Windows/System32").unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "ntoskrnl.exe");
    }

    #[test]
    fn fat_closure_storage_roundtrip() {
        let raw = format_fat12(2880, "CLOS").into_inner();
        let shared = Rc::new(RefCell::new(raw));
        let r_ref = shared.clone();
        let w_ref = shared.clone();
        let len = shared.borrow().len();

        let storage = ClosureStorage::new(
            len,
            move |off, buf| {
                buf.copy_from_slice(&r_ref.borrow()[off..off + buf.len()]);
                Ok(())
            },
            move |off, data| {
                w_ref.borrow_mut()[off..off + data.len()].copy_from_slice(data);
                Ok(())
            },
        );
        let mut fs = FatFs::open(storage).unwrap();
        fs.write_file("/hello.txt", b"world").unwrap();
        assert_eq!(fs.read_file("/HELLO.TXT").unwrap(), b"world");
    }
}
