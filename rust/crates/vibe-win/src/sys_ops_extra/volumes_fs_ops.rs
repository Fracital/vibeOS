use std::collections::{BTreeMap, BTreeSet};

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_PATH_NOT_FOUND: u32 = 3;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_NO_MORE_FILES: u32 = 18;
pub const ERROR_NOT_SUPPORTED: u32 = 50;
pub const ERROR_FILE_EXISTS: u32 = 80;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_NOT_A_REPARSE_POINT: u32 = 4390;

pub const DRIVE_UNKNOWN: u32 = 0;
pub const DRIVE_NO_ROOT_DIR: u32 = 1;
pub const DRIVE_REMOVABLE: u32 = 2;
pub const DRIVE_FIXED: u32 = 3;
pub const DRIVE_REMOTE: u32 = 4;
pub const DRIVE_CDROM: u32 = 5;
pub const DRIVE_RAMDISK: u32 = 6;

pub const DDD_RAW_TARGET_PATH: u32 = 0x0000_0001;
pub const DDD_REMOVE_DEFINITION: u32 = 0x0000_0002;
pub const DDD_EXACT_MATCH_ON_REMOVE: u32 = 0x0000_0004;

pub const SYMBOLIC_LINK_FLAG_DIRECTORY: u32 = 0x0000_0001;
pub const SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE: u32 = 0x0000_0002;

pub const IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: u32 = 0x0007_00A0;
pub const FSCTL_GET_REPARSE_POINT: u32 = 0x0009_00A8;
pub const FSCTL_SET_SPARSE: u32 = 0x0009_00C4;
pub const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;

pub const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;
pub const FILE_SUPPORTS_SPARSE_FILES: u32 = 0x0000_0040;
pub const FILE_SUPPORTS_REPARSE_POINTS: u32 = 0x0000_0080;
pub const FILE_UNICODE_ON_DISK: u32 = 0x0000_0004;
pub const FILE_CASE_PRESERVED_NAMES: u32 = 0x0000_0002;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinFsError {
    pub code: u32,
    pub message: String,
}

impl WinFsError {
    pub fn new(code: u32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveType {
    Unknown,
    NoRootDir,
    Removable,
    Fixed,
    Remote,
    CdRom,
    RamDisk,
}

impl DriveType {
    pub fn as_win32(self) -> u32 {
        match self {
            Self::Unknown => DRIVE_UNKNOWN,
            Self::NoRootDir => DRIVE_NO_ROOT_DIR,
            Self::Removable => DRIVE_REMOVABLE,
            Self::Fixed => DRIVE_FIXED,
            Self::Remote => DRIVE_REMOTE,
            Self::CdRom => DRIVE_CDROM,
            Self::RamDisk => DRIVE_RAMDISK,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeInformation {
    pub volume_name: String,
    pub volume_serial_number: u32,
    pub maximum_component_length: u32,
    pub file_system_flags: u32,
    pub file_system_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiskFreeSpaceEx {
    pub free_bytes_available_to_caller: u64,
    pub total_number_of_bytes: u64,
    pub total_number_of_free_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeRecord {
    pub volume_guid_path: String,
    pub drive_letter: Option<char>,
    pub mount_points: Vec<String>,
    pub drive_type: DriveType,
    pub label: String,
    pub serial_number: u32,
    pub file_system: String,
    pub fs_flags: u32,
    pub max_component_len: u32,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub bytes_per_sector: u32,
    pub sectors_per_track: u32,
    pub tracks_per_cylinder: u32,
    pub vendor_id: String,
    pub product_id: String,
    pub product_revision: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FsNodeMeta {
    pub inode: u64,
    pub is_dir: bool,
    pub is_sparse: bool,
    pub symlink_target: Option<String>,
    pub symlink_is_dir: bool,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct VolumeSearchState {
    volumes: Vec<String>,
    index: usize,
}

#[derive(Debug, Clone)]
pub struct VolumeFsManager {
    volumes: BTreeMap<String, VolumeRecord>,
    dos_devices: BTreeMap<String, Vec<String>>,
    path_to_inode: BTreeMap<String, u64>,
    inodes: BTreeMap<u64, FsNodeMeta>,
    inode_links: BTreeMap<u64, BTreeSet<String>>,
    next_inode: u64,
    next_search_handle: u64,
    volume_searches: BTreeMap<u64, VolumeSearchState>,
    default_drive: char,
}

impl Default for VolumeFsManager {
    fn default() -> Self {
        Self::new()
    }
}

impl VolumeFsManager {
    pub fn new() -> Self {
        let mut mgr = Self {
            volumes: BTreeMap::new(),
            dos_devices: BTreeMap::new(),
            path_to_inode: BTreeMap::new(),
            inodes: BTreeMap::new(),
            inode_links: BTreeMap::new(),
            next_inode: 1,
            next_search_handle: 1,
            volume_searches: BTreeMap::new(),
            default_drive: 'C',
        };

        let c_guid = "\\\\?\\Volume{00000000-0000-0000-0000-000000000001}\\".to_string();
        mgr.register_volume(VolumeRecord {
            volume_guid_path: c_guid,
            drive_letter: Some('C'),
            mount_points: vec!["C:\\".to_string()],
            drive_type: DriveType::Fixed,
            label: "Windows".to_string(),
            serial_number: 0x9A42_18F1,
            file_system: "NTFS".to_string(),
            fs_flags: FILE_CASE_PRESERVED_NAMES
                | FILE_UNICODE_ON_DISK
                | FILE_SUPPORTS_SPARSE_FILES
                | FILE_SUPPORTS_REPARSE_POINTS,
            max_component_len: 255,
            total_bytes: 64 * 1024 * 1024 * 1024,
            free_bytes: 42 * 1024 * 1024 * 1024,
            bytes_per_sector: 512,
            sectors_per_track: 63,
            tracks_per_cylinder: 255,
            vendor_id: "vibeOS".to_string(),
            product_id: "Virtual NVMe".to_string(),
            product_revision: "1.0".to_string(),
        });
        mgr.dos_devices.insert(
            "C:".to_string(),
            vec!["\\Device\\HarddiskVolume1".to_string()],
        );
        mgr.dos_devices
            .insert("CON".to_string(), vec!["\\Device\\ConDrv".to_string()]);
        mgr.dos_devices
            .insert("NUL".to_string(), vec!["\\Device\\Null".to_string()]);
        mgr
    }

    pub fn register_volume(&mut self, record: VolumeRecord) {
        if let Some(letter) = record.drive_letter {
            let dev = format!("{}:", letter.to_ascii_uppercase());
            self.dos_devices
                .entry(dev)
                .or_insert_with(|| vec![format!("\\Device\\Volume{}", letter.to_ascii_uppercase())]);
        }
        self.volumes.insert(record.volume_guid_path.clone(), record);
    }

    pub fn create_regular_file(&mut self, path: &str, data: Vec<u8>) -> u64 {
        let norm = normalize_win_path(path);
        let inode = self.next_inode;
        self.next_inode += 1;
        self.inodes.insert(
            inode,
            FsNodeMeta {
                inode,
                is_dir: false,
                is_sparse: false,
                symlink_target: None,
                symlink_is_dir: false,
                data,
            },
        );
        self.path_to_inode.insert(norm.clone(), inode);
        self.inode_links.entry(inode).or_default().insert(norm);
        inode
    }

    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, WinFsError> {
        let resolved = self.resolve_path(path, 16)?;
        let inode = self
            .path_to_inode
            .get(&resolved)
            .copied()
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "File not found"))?;
        let node = self
            .inodes
            .get(&inode)
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Inode not found"))?;
        Ok(node.data.clone())
    }

    pub fn write_file(&mut self, path: &str, data: Vec<u8>) -> Result<(), WinFsError> {
        let resolved = self.resolve_path(path, 16)?;
        let inode = self
            .path_to_inode
            .get(&resolved)
            .copied()
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "File not found"))?;
        let node = self
            .inodes
            .get_mut(&inode)
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Inode not found"))?;
        node.data = data;
        Ok(())
    }

    pub fn link_count(&self, path: &str) -> Option<usize> {
        let norm = normalize_win_path(path);
        let inode = self.path_to_inode.get(&norm)?;
        self.inode_links.get(inode).map(BTreeSet::len)
    }

    pub fn is_sparse(&self, path: &str) -> Option<bool> {
        let norm = normalize_win_path(path);
        let inode = self.path_to_inode.get(&norm)?;
        self.inodes.get(inode).map(|n| n.is_sparse)
    }

    fn resolve_path(&self, path: &str, max_hops: usize) -> Result<String, WinFsError> {
        let mut current = normalize_win_path(path);
        for _ in 0..max_hops {
            let Some(&inode) = self.path_to_inode.get(&current) else {
                return Ok(current);
            };
            let Some(node) = self.inodes.get(&inode) else {
                return Ok(current);
            };
            if let Some(target) = &node.symlink_target {
                current = normalize_win_path(target);
            } else {
                return Ok(current);
            }
        }
        Err(WinFsError::new(
            ERROR_PATH_NOT_FOUND,
            "Symbolic link recursion limit exceeded",
        ))
    }

    fn find_volume_for_root(&self, root_path: Option<&str>) -> Option<&VolumeRecord> {
        let letter = match root_path {
            None | Some("") => self.default_drive,
            Some(p) => {
                let trimmed = p.trim();
                if trimmed.starts_with("\\\\?\\Volume{") {
                    return self.volumes.get(trimmed);
                }
                trimmed.chars().next()?.to_ascii_uppercase()
            }
        };
        self.volumes.values().find(|v| {
            v.drive_letter
                .map(|c| c.to_ascii_uppercase() == letter)
                .unwrap_or(false)
        })
    }

    /// Win32 `GetLogicalDrives`: bitmask of mounted drive letters (bit 0 = A, bit 2 = C, ...).
    pub fn get_logical_drives(&self) -> u32 {
        let mut mask = 0u32;
        for vol in self.volumes.values() {
            if let Some(ch) = vol.drive_letter {
                let up = ch.to_ascii_uppercase();
                if up.is_ascii_uppercase() {
                    let bit = (up as u8) - b'A';
                    mask |= 1u32 << bit;
                }
            }
        }
        for key in self.dos_devices.keys() {
            let bytes = key.as_bytes();
            if bytes.len() == 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
                let bit = bytes[0].to_ascii_uppercase() - b'A';
                mask |= 1u32 << bit;
            }
        }
        mask
    }

    /// Win32 `GetDriveTypeW`.
    pub fn get_drive_type_w(&self, root_path: Option<&str>) -> DriveType {
        if let Some(vol) = self.find_volume_for_root(root_path) {
            return vol.drive_type;
        }
        if let Some(p) = root_path {
            let trimmed = p.trim();
            if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
                let dev = format!("{}:", trimmed.as_bytes()[0].to_ascii_uppercase() as char);
                if self.dos_devices.contains_key(&dev) {
                    return DriveType::Fixed;
                }
            }
        }
        DriveType::NoRootDir
    }

    /// Win32 `GetVolumeInformationW`.
    pub fn get_volume_information_w(
        &self,
        root_path: Option<&str>,
    ) -> Result<VolumeInformation, WinFsError> {
        let vol = self
            .find_volume_for_root(root_path)
            .ok_or_else(|| WinFsError::new(ERROR_PATH_NOT_FOUND, "Volume not found"))?;
        Ok(VolumeInformation {
            volume_name: vol.label.clone(),
            volume_serial_number: vol.serial_number,
            maximum_component_length: vol.max_component_len,
            file_system_flags: vol.fs_flags,
            file_system_name: vol.file_system.clone(),
        })
    }

    /// Win32 `GetDiskFreeSpaceExW`.
    pub fn get_disk_free_space_ex_w(
        &self,
        directory_name: Option<&str>,
    ) -> Result<DiskFreeSpaceEx, WinFsError> {
        let vol = self
            .find_volume_for_root(directory_name)
            .ok_or_else(|| WinFsError::new(ERROR_PATH_NOT_FOUND, "Volume not found"))?;
        Ok(DiskFreeSpaceEx {
            free_bytes_available_to_caller: vol.free_bytes,
            total_number_of_bytes: vol.total_bytes,
            total_number_of_free_bytes: vol.free_bytes,
        })
    }

    /// Win32 `DefineDosDeviceW`.
    pub fn define_dos_device_w(
        &mut self,
        flags: u32,
        device_name: &str,
        target_path: Option<&str>,
    ) -> Result<(), WinFsError> {
        let key = device_name.trim().to_ascii_uppercase();
        if key.is_empty() {
            return Err(WinFsError::new(
                ERROR_INVALID_PARAMETER,
                "Device name cannot be empty",
            ));
        }

        let remove = (flags & DDD_REMOVE_DEFINITION) != 0;
        let exact = (flags & DDD_EXACT_MATCH_ON_REMOVE) != 0;
        let raw = (flags & DDD_RAW_TARGET_PATH) != 0;

        if remove {
            let entry = self
                .dos_devices
                .get_mut(&key)
                .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "DOS device not found"))?;
            if let Some(target) = target_path {
                let normalized = if raw {
                    target.to_string()
                } else {
                    format!("\\??\\{}", normalize_win_path(target))
                };
                if exact {
                    if let Some(pos) = entry.iter().position(|t| t.eq_ignore_ascii_case(&normalized))
                    {
                        entry.remove(pos);
                    } else {
                        return Err(WinFsError::new(
                            ERROR_FILE_NOT_FOUND,
                            "Target mapping not found",
                        ));
                    }
                } else if !entry.is_empty() {
                    entry.remove(0);
                }
            } else if !entry.is_empty() {
                entry.remove(0);
            }
            if entry.is_empty() {
                self.dos_devices.remove(&key);
            }
            return Ok(());
        }

        let target = target_path.ok_or_else(|| {
            WinFsError::new(
                ERROR_INVALID_PARAMETER,
                "Target path required when defining DOS device",
            )
        })?;
        let stored = if raw {
            target.to_string()
        } else {
            format!("\\??\\{}", normalize_win_path(target))
        };
        let list = self.dos_devices.entry(key).or_default();
        list.insert(0, stored);
        Ok(())
    }

    /// Win32 `QueryDosDeviceW`.
    pub fn query_dos_device_w(&self, device_name: Option<&str>) -> Result<Vec<String>, WinFsError> {
        match device_name {
            None => Ok(self.dos_devices.keys().cloned().collect()),
            Some(name) => {
                let key = name.trim().to_ascii_uppercase();
                self.dos_devices
                    .get(&key)
                    .cloned()
                    .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "DOS device not found"))
            }
        }
    }

    /// Win32 `CreateSymbolicLinkW`.
    pub fn create_symbolic_link_w(
        &mut self,
        symlink_file_name: &str,
        target_file_name: &str,
        flags: u32,
    ) -> Result<(), WinFsError> {
        let norm_link = normalize_win_path(symlink_file_name);
        if norm_link.is_empty() || target_file_name.trim().is_empty() {
            return Err(WinFsError::new(
                ERROR_INVALID_PARAMETER,
                "Symlink and target paths must be non-empty",
            ));
        }
        if self.path_to_inode.contains_key(&norm_link) {
            return Err(WinFsError::new(
                ERROR_ALREADY_EXISTS,
                "Symbolic link path already exists",
            ));
        }
        let is_dir = (flags & SYMBOLIC_LINK_FLAG_DIRECTORY) != 0;
        let inode = self.next_inode;
        self.next_inode += 1;
        self.inodes.insert(
            inode,
            FsNodeMeta {
                inode,
                is_dir,
                is_sparse: false,
                symlink_target: Some(normalize_win_path(target_file_name)),
                symlink_is_dir: is_dir,
                data: Vec::new(),
            },
        );
        self.path_to_inode.insert(norm_link.clone(), inode);
        self.inode_links.entry(inode).or_default().insert(norm_link);
        Ok(())
    }

    /// Win32 `CreateHardLinkW`.
    pub fn create_hard_link_w(
        &mut self,
        new_file_name: &str,
        existing_file_name: &str,
    ) -> Result<(), WinFsError> {
        let norm_new = normalize_win_path(new_file_name);
        let norm_existing = normalize_win_path(existing_file_name);
        if self.path_to_inode.contains_key(&norm_new) {
            return Err(WinFsError::new(
                ERROR_ALREADY_EXISTS,
                "Destination path already exists",
            ));
        }
        let &inode = self
            .path_to_inode
            .get(&norm_existing)
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Existing file not found"))?;
        let meta = self
            .inodes
            .get(&inode)
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Existing inode missing"))?;
        if meta.is_dir {
            return Err(WinFsError::new(
                ERROR_ACCESS_DENIED,
                "Hard links to directories are not allowed",
            ));
        }
        self.path_to_inode.insert(norm_new.clone(), inode);
        self.inode_links.entry(inode).or_default().insert(norm_new);
        Ok(())
    }

    /// Win32 `DeviceIoControl` supporting disk geometry, reparse points, sparse files, and storage query.
    pub fn device_io_control(
        &mut self,
        target_path: &str,
        ioctl_code: u32,
        in_buf: &[u8],
    ) -> Result<Vec<u8>, WinFsError> {
        match ioctl_code {
            IOCTL_DISK_GET_DRIVE_GEOMETRY_EX => {
                let vol = self
                    .find_volume_for_root(Some(target_path))
                    .or_else(|| self.find_volume_for_root(None))
                    .ok_or_else(|| WinFsError::new(ERROR_PATH_NOT_FOUND, "Volume not found"))?;
                let bytes_per_cyl = (vol.bytes_per_sector as u64)
                    * (vol.sectors_per_track as u64)
                    * (vol.tracks_per_cylinder as u64);
                let cylinders = if bytes_per_cyl > 0 {
                    vol.total_bytes / bytes_per_cyl
                } else {
                    0
                };
                // Layout: DISK_GEOMETRY (24 bytes) + DiskSize (i64, 8 bytes) = 32 bytes
                let mut out = Vec::with_capacity(32);
                out.extend_from_slice(&cylinders.to_le_bytes());
                let media_type: u32 = match vol.drive_type {
                    DriveType::Fixed => 12, // FixedMedia
                    DriveType::Removable => 11,
                    _ => 0,
                };
                out.extend_from_slice(&media_type.to_le_bytes());
                out.extend_from_slice(&vol.tracks_per_cylinder.to_le_bytes());
                out.extend_from_slice(&vol.sectors_per_track.to_le_bytes());
                out.extend_from_slice(&vol.bytes_per_sector.to_le_bytes());
                out.extend_from_slice(&vol.total_bytes.to_le_bytes());
                Ok(out)
            }
            FSCTL_GET_REPARSE_POINT => {
                let norm = normalize_win_path(target_path);
                let &inode = self
                    .path_to_inode
                    .get(&norm)
                    .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Path not found"))?;
                let node = self
                    .inodes
                    .get(&inode)
                    .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Inode not found"))?;
                let target = node.symlink_target.as_ref().ok_or_else(|| {
                    WinFsError::new(ERROR_NOT_A_REPARSE_POINT, "File is not a reparse point")
                })?;
                let target_utf16: Vec<u16> = target.encode_utf16().collect();
                let target_bytes_len = (target_utf16.len() * 2) as u16;
                let data_len = 12u16 + target_bytes_len;
                let mut out = Vec::with_capacity(8 + data_len as usize);
                out.extend_from_slice(&IO_REPARSE_TAG_SYMLINK.to_le_bytes());
                out.extend_from_slice(&data_len.to_le_bytes());
                out.extend_from_slice(&0u16.to_le_bytes()); // Reserved
                out.extend_from_slice(&0u16.to_le_bytes()); // SubstituteNameOffset
                out.extend_from_slice(&target_bytes_len.to_le_bytes()); // SubstituteNameLength
                out.extend_from_slice(&0u16.to_le_bytes()); // PrintNameOffset
                out.extend_from_slice(&target_bytes_len.to_le_bytes()); // PrintNameLength
                out.extend_from_slice(&0u32.to_le_bytes()); // Flags
                for unit in target_utf16 {
                    out.extend_from_slice(&unit.to_le_bytes());
                }
                Ok(out)
            }
            FSCTL_SET_SPARSE => {
                let norm = normalize_win_path(target_path);
                let &inode = self
                    .path_to_inode
                    .get(&norm)
                    .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "File not found"))?;
                let node = self
                    .inodes
                    .get_mut(&inode)
                    .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Inode not found"))?;
                let enable = if in_buf.is_empty() {
                    true
                } else {
                    in_buf[0] != 0
                };
                node.is_sparse = enable;
                Ok(Vec::new())
            }
            IOCTL_STORAGE_QUERY_PROPERTY => {
                let vol = self
                    .find_volume_for_root(Some(target_path))
                    .or_else(|| self.find_volume_for_root(None))
                    .ok_or_else(|| WinFsError::new(ERROR_PATH_NOT_FOUND, "Volume not found"))?;
                // STORAGE_DEVICE_DESCRIPTOR header (40 bytes) + NUL-terminated ASCII strings
                let mut strings = Vec::new();
                let vendor_off = 40u32;
                strings.extend_from_slice(vol.vendor_id.as_bytes());
                strings.push(0);
                let product_off = 40u32 + strings.len() as u32;
                strings.extend_from_slice(vol.product_id.as_bytes());
                strings.push(0);
                let rev_off = 40u32 + strings.len() as u32;
                strings.extend_from_slice(vol.product_revision.as_bytes());
                strings.push(0);

                let total_size = 40u32 + strings.len() as u32;
                let mut out = Vec::with_capacity(total_size as usize);
                out.extend_from_slice(&40u32.to_le_bytes()); // Version
                out.extend_from_slice(&total_size.to_le_bytes()); // Size
                out.push(0); // DeviceType (direct access)
                out.push(0); // DeviceTypeModifier
                out.push(u8::from(vol.drive_type == DriveType::Removable)); // RemovableMedia
                out.push(1); // CommandQueueing
                out.extend_from_slice(&vendor_off.to_le_bytes());
                out.extend_from_slice(&product_off.to_le_bytes());
                out.extend_from_slice(&rev_off.to_le_bytes());
                out.extend_from_slice(&0u32.to_le_bytes()); // SerialNumberOffset
                out.extend_from_slice(&17u32.to_le_bytes()); // BusTypeNvme = 17
                out.extend_from_slice(&0u32.to_le_bytes()); // RawPropertiesLength
                out.extend_from_slice(&[0u8; 4]); // RawDeviceProperties padding to 40 bytes
                out.extend_from_slice(&strings);
                Ok(out)
            }
            _ => Err(WinFsError::new(
                ERROR_NOT_SUPPORTED,
                format!("Unsupported IOCTL code 0x{:08X}", ioctl_code),
            )),
        }
    }

    /// Win32 `FindFirstVolumeW`: returns `(search_handle, first_volume_guid_path)`.
    pub fn find_first_volume_w(&mut self) -> Result<(u64, String), WinFsError> {
        let volumes: Vec<String> = self.volumes.keys().cloned().collect();
        if volumes.is_empty() {
            return Err(WinFsError::new(
                ERROR_NO_MORE_FILES,
                "No volumes available",
            ));
        }
        let first = volumes[0].clone();
        let handle = self.next_search_handle;
        self.next_search_handle += 1;
        self.volume_searches
            .insert(handle, VolumeSearchState { volumes, index: 1 });
        Ok((handle, first))
    }

    /// Win32 `FindNextVolumeW`.
    pub fn find_next_volume_w(&mut self, handle: u64) -> Result<String, WinFsError> {
        let state = self
            .volume_searches
            .get_mut(&handle)
            .ok_or_else(|| WinFsError::new(ERROR_INVALID_HANDLE, "Invalid volume search handle"))?;
        if state.index >= state.volumes.len() {
            return Err(WinFsError::new(ERROR_NO_MORE_FILES, "No more volumes"));
        }
        let next = state.volumes[state.index].clone();
        state.index += 1;
        Ok(next)
    }

    /// Win32 `FindVolumeClose`.
    pub fn find_volume_close(&mut self, handle: u64) -> Result<(), WinFsError> {
        self.volume_searches
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| WinFsError::new(ERROR_INVALID_HANDLE, "Invalid volume search handle"))
    }

    /// Win32 `GetVolumePathNamesForVolumeNameW`.
    pub fn get_volume_path_names_for_volume_name_w(
        &self,
        volume_name: &str,
    ) -> Result<Vec<String>, WinFsError> {
        let vol = self
            .volumes
            .get(volume_name)
            .ok_or_else(|| WinFsError::new(ERROR_FILE_NOT_FOUND, "Volume name not found"))?;
        Ok(vol.mount_points.clone())
    }
}

pub fn normalize_win_path(path: &str) -> String {
    let replaced = path.trim().replace('/', "\\");
    let mut out = String::with_capacity(replaced.len());
    let mut prev_slash = false;
    for (idx, ch) in replaced.chars().enumerate() {
        if ch == '\\' {
            if idx < 2 || !prev_slash {
                out.push('\\');
            }
            prev_slash = true;
        } else {
            prev_slash = false;
            out.push(ch);
        }
    }
    if out.len() >= 2 && out.as_bytes()[1] == b':' {
        let mut chars = out.chars();
        if let Some(first) = chars.next() {
            return format!("{}{}", first.to_ascii_uppercase(), chars.as_str());
        }
    }
    out
}
