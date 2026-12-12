//! Storage boot driver stack: `partmgr.sys`, `volmgr.sys`, `mountmgr.sys`, and `fltmgr.sys`.
//!
//! Provides instant partition-to-volume-to-DOS-drive mapping (`\Device\Harddisk0\Partition1`
//! -> `\Device\HarddiskVolume1` -> `\\?\Volume{guid}\` -> `C:`), `IOCTL_MOUNTMGR_QUERY_POINTS`,
//! DOS/NT path resolution, and altitude-sorted Filesystem Filter Manager (`FltMgr`) callbacks.

use std::collections::BTreeMap;

use super::{Irp, NtStatus};

/// MountMgr IOCTL codes (`mountmgr.h`).
pub const IOCTL_MOUNTMGR_CREATE_POINT: u32 = 0x006D_C000;
pub const IOCTL_MOUNTMGR_DELETE_POINTS: u32 = 0x006D_C004;
pub const IOCTL_MOUNTMGR_QUERY_POINTS: u32 = 0x006D_0008;
pub const IOCTL_MOUNTMGR_QUERY_DOS_VOLUME_PATH: u32 = 0x006D_0030;
pub const IOCTL_MOUNTMGR_QUERY_DOS_VOLUME_PATHS: u32 = 0x006D_0034;

/// Partition table format (`partmgr.sys`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PartitionStyle {
    Mbr,
    Gpt,
    Raw,
}

/// Partition descriptor owned by `partmgr.sys`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartitionInfo {
    pub disk_number: u32,
    pub partition_number: u32,
    pub style: PartitionStyle,
    pub partition_type: u8,
    pub starting_offset: u64,
    pub partition_length: u64,
    pub bootable: bool,
    pub device_path: String,
}

/// Physical or virtual disk tracked by `partmgr.sys`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskInfo {
    pub disk_number: u32,
    pub sector_size: u32,
    pub total_bytes: u64,
    pub style: PartitionStyle,
    pub signature: u32,
    pub partitions: Vec<PartitionInfo>,
}

/// Logical volume managed by `volmgr.sys`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeInfo {
    pub volume_number: u32,
    pub device_name: String,
    pub volume_guid: String,
    pub dos_drive: Option<char>,
    pub filesystem: String,
    pub label: String,
    pub disk_number: u32,
    pub partition_number: u32,
    pub size_bytes: u64,
}

/// Mount point entry returned by `IOCTL_MOUNTMGR_QUERY_POINTS`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MountPoint {
    pub symbolic_link_name: String,
    pub unique_id: Vec<u8>,
    pub device_name: String,
}

/// `partmgr.sys`: tracks disks and exposes `\Device\HarddiskN\PartitionM`.
#[derive(Debug, Clone, Default)]
pub struct PartMgr {
    disks: BTreeMap<u32, DiskInfo>,
}

impl PartMgr {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_disk(&mut self, disk: DiskInfo) {
        self.disks.insert(disk.disk_number, disk);
    }

    pub fn add_partition(
        &mut self,
        disk_number: u32,
        partition_number: u32,
        partition_type: u8,
        starting_offset: u64,
        partition_length: u64,
        bootable: bool,
    ) -> Option<PartitionInfo> {
        let disk = self.disks.get_mut(&disk_number)?;
        let info = PartitionInfo {
            disk_number,
            partition_number,
            style: disk.style,
            partition_type,
            starting_offset,
            partition_length,
            bootable,
            device_path: format!(r"\Device\Harddisk{}\Partition{}", disk_number, partition_number),
        };
        disk.partitions.push(info.clone());
        Some(info)
    }

    pub fn get_disk(&self, disk_number: u32) -> Option<&DiskInfo> {
        self.disks.get(&disk_number)
    }

    pub fn find_partition_by_path(&self, path: &str) -> Option<&PartitionInfo> {
        self.disks
            .values()
            .flat_map(|d| d.partitions.iter())
            .find(|p| p.device_path.eq_ignore_ascii_case(path))
    }
}

/// `volmgr.sys`: maps partitions to `\Device\HarddiskVolumeK` and volume GUIDs.
#[derive(Debug, Clone, Default)]
pub struct VolMgr {
    volumes: BTreeMap<String, VolumeInfo>,
    next_volume_number: u32,
}

impl VolMgr {
    pub fn new() -> Self {
        Self {
            volumes: BTreeMap::new(),
            next_volume_number: 1,
        }
    }

    pub fn create_volume_for_partition(
        &mut self,
        part: &PartitionInfo,
        filesystem: impl Into<String>,
        label: impl Into<String>,
        dos_drive: Option<char>,
    ) -> VolumeInfo {
        let num = self.next_volume_number;
        self.next_volume_number = self.next_volume_number.saturating_add(1);
        let device_name = format!(r"\Device\HarddiskVolume{}", num);
        let volume_guid = format!(
            r"\\?\Volume{{{:08x}-0000-0000-0000-{:04x}{:08x}}}\",
            num, part.disk_number, part.partition_number
        );
        let info = VolumeInfo {
            volume_number: num,
            device_name: device_name.clone(),
            volume_guid,
            dos_drive: dos_drive.map(|c| c.to_ascii_uppercase()),
            filesystem: filesystem.into(),
            label: label.into(),
            disk_number: part.disk_number,
            partition_number: part.partition_number,
            size_bytes: part.partition_length,
        };
        self.volumes.insert(device_name, info.clone());
        info
    }

    pub fn register_volume(&mut self, vol: VolumeInfo) {
        if vol.volume_number >= self.next_volume_number {
            self.next_volume_number = vol.volume_number.saturating_add(1);
        }
        self.volumes.insert(vol.device_name.clone(), vol);
    }

    pub fn get_volume(&self, device_name: &str) -> Option<&VolumeInfo> {
        self.volumes
            .values()
            .find(|v| v.device_name.eq_ignore_ascii_case(device_name))
    }

    pub fn volumes(&self) -> impl Iterator<Item = &VolumeInfo> {
        self.volumes.values()
    }
}

/// `mountmgr.sys`: maintains volume GUID and DOS drive letter symbolic links.
#[derive(Debug, Clone, Default)]
pub struct MountMgr {
    points: Vec<MountPoint>,
    drive_map: BTreeMap<char, String>,
    guid_map: BTreeMap<String, String>,
}

impl MountMgr {
    pub fn new() -> Self {
        Self::default()
    }

    /// Instantly mounts a volume, registering its GUID symlink and optional DOS drive letter.
    pub fn mount_volume(&mut self, vol: &VolumeInfo) -> NtStatus {
        let unique_id = format!(
            "VIBEOS:D{}:P{}:V{}",
            vol.disk_number, vol.partition_number, vol.volume_number
        )
        .into_bytes();

        let guid_trimmed = vol.volume_guid.trim_end_matches('\\').to_string();
        self.guid_map
            .insert(guid_trimmed.to_ascii_lowercase(), vol.device_name.clone());
        self.points.push(MountPoint {
            symbolic_link_name: vol.volume_guid.clone(),
            unique_id: unique_id.clone(),
            device_name: vol.device_name.clone(),
        });

        if let Some(letter) = vol.dos_drive {
            let _ = self.assign_drive_letter(&vol.device_name, letter, unique_id);
        }
        NtStatus::STATUS_SUCCESS
    }

    /// Assigns a DOS drive letter (`C`, `D`, ...) to an NT volume device name.
    pub fn assign_drive_letter(
        &mut self,
        device_name: &str,
        letter: char,
        unique_id: Vec<u8>,
    ) -> NtStatus {
        let upper = letter.to_ascii_uppercase();
        if !upper.is_ascii_alphabetic() {
            return NtStatus::STATUS_INVALID_PARAMETER;
        }
        self.drive_map.insert(upper, device_name.to_string());
        let symlink = format!(r"\DosDevices\{}:", upper);
        self.points
            .retain(|p| !p.symbolic_link_name.eq_ignore_ascii_case(&symlink));
        self.points.push(MountPoint {
            symbolic_link_name: symlink,
            unique_id,
            device_name: device_name.to_string(),
        });
        NtStatus::STATUS_SUCCESS
    }

    /// Queries mount points matching optional device name or symbolic link filters.
    pub fn query_points(
        &self,
        device_filter: Option<&str>,
        symlink_filter: Option<&str>,
    ) -> Vec<MountPoint> {
        self.points
            .iter()
            .filter(|p| {
                let dev_ok = device_filter
                    .map(|f| p.device_name.eq_ignore_ascii_case(f))
                    .unwrap_or(true);
                let sym_ok = symlink_filter
                    .map(|f| p.symbolic_link_name.eq_ignore_ascii_case(f))
                    .unwrap_or(true);
                dev_ok && sym_ok
            })
            .cloned()
            .collect()
    }

    /// Resolves a DOS path (`C:\Windows\System32`, `\\?\C:\foo`, or `\\?\Volume{...}\bar`)
    /// into its canonical NT device path (`\Device\HarddiskVolume1\...`).
    pub fn resolve_dos_path(&self, dos_path: &str) -> Option<String> {
        let normalized = dos_path.replace('/', "\\");
        let stripped = normalized
            .strip_prefix(r"\\?\")
            .or_else(|| normalized.strip_prefix(r"\??\"))
            .unwrap_or(&normalized);

        // Volume GUID path: `Volume{...}\rest`
        if stripped.len() >= 7 && stripped[..7].eq_ignore_ascii_case("Volume{") {
            let end_brace = stripped.find('}')?;
            let guid_prefix = format!(r"\\?\{}", &stripped[..=end_brace]).to_ascii_lowercase();
            let device = self.guid_map.get(&guid_prefix)?;
            let rest = &stripped[end_brace + 1..];
            return Some(if rest.is_empty() || rest == "\\" {
                format!(r"{}\", device)
            } else if rest.starts_with('\\') {
                format!("{}{}", device, rest)
            } else {
                format!(r"{}\{}", device, rest)
            });
        }

        // Drive-letter path: `C:\...` or `C:`
        let bytes = stripped.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            let drive = (bytes[0] as char).to_ascii_uppercase();
            let device = self.drive_map.get(&drive)?;
            let rest = &stripped[2..];
            return Some(if rest.is_empty() || rest == "\\" {
                format!(r"{}\", device)
            } else if rest.starts_with('\\') {
                format!("{}{}", device, rest)
            } else {
                format!(r"{}\{}", device, rest)
            });
        }

        None
    }

    /// Reverse-maps an NT volume path (`\Device\HarddiskVolume1\Windows`) to `C:\Windows`.
    pub fn resolve_nt_path_to_dos(&self, nt_path: &str) -> Option<String> {
        let upper_input = nt_path.to_ascii_uppercase();
        for (drive, device) in &self.drive_map {
            let upper_dev = device.to_ascii_uppercase();
            if upper_input == upper_dev {
                return Some(format!(r"{}:\", drive));
            }
            if upper_input.starts_with(&upper_dev) {
                let rest = &nt_path[device.len()..];
                if rest.starts_with('\\') {
                    return Some(format!("{}:{}", drive, rest));
                }
            }
        }
        None
    }

    /// Dispatches MountMgr IOCTLs (`IOCTL_MOUNTMGR_QUERY_POINTS`, etc.).
    pub fn dispatch_ioctl(&mut self, irp: &mut Irp) -> NtStatus {
        match irp.ioctl_code {
            IOCTL_MOUNTMGR_QUERY_POINTS => {
                let filter_str = String::from_utf8_lossy(&irp.input_buffer).trim().to_string();
                let filter = if filter_str.is_empty() {
                    None
                } else {
                    Some(filter_str.as_str())
                };
                let matches = self.query_points(filter, None);
                let mut out = String::new();
                for mp in &matches {
                    out.push_str(&mp.symbolic_link_name);
                    out.push('=');
                    out.push_str(&mp.device_name);
                    out.push('\n');
                }
                let bytes = out.into_bytes();
                let len = bytes.len();
                irp.output_buffer = bytes;
                irp.complete(NtStatus::STATUS_SUCCESS, len)
            }
            IOCTL_MOUNTMGR_QUERY_DOS_VOLUME_PATH | IOCTL_MOUNTMGR_QUERY_DOS_VOLUME_PATHS => {
                let nt_dev = String::from_utf8_lossy(&irp.input_buffer).trim().to_string();
                if let Some(dos) = self.resolve_nt_path_to_dos(&nt_dev) {
                    let bytes = dos.into_bytes();
                    let len = bytes.len();
                    irp.output_buffer = bytes;
                    irp.complete(NtStatus::STATUS_SUCCESS, len)
                } else {
                    irp.complete(NtStatus::STATUS_OBJECT_NAME_NOT_FOUND, 0)
                }
            }
            IOCTL_MOUNTMGR_CREATE_POINT => {
                // Input format: "<letter>:<device_name>", e.g. "E:\Device\HarddiskVolume3".
                let spec = String::from_utf8_lossy(&irp.input_buffer).trim().to_string();
                if let Some((lhs, rhs)) = spec.split_once(':') {
                    if let Some(letter) = lhs.chars().next() {
                        let st = self.assign_drive_letter(rhs, letter, spec.as_bytes().to_vec());
                        return irp.complete(st, 0);
                    }
                }
                irp.complete(NtStatus::STATUS_INVALID_PARAMETER, 0)
            }
            _ => irp.complete(NtStatus::STATUS_INVALID_DEVICE_REQUEST, 0),
        }
    }
}

/// Callback return status for `fltmgr.sys` minifilters (`FLT_PREOP_CALLBACK_STATUS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltCallbackStatus {
    SuccessWithCallback,
    SuccessNoCallback,
    Complete(NtStatus),
    DisallowFastIo,
}

/// Filesystem operation passed to `FltMgr` callbacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltOperation {
    Create,
    Read,
    Write,
    SetInformation,
    Cleanup,
    Close,
}

/// Callback data passed down the `fltmgr.sys` minifilter chain (`FLT_CALLBACK_DATA`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FltCallbackData {
    pub operation: FltOperation,
    pub file_path: String,
    pub volume: String,
    pub status: NtStatus,
    pub blocked: bool,
    pub audit_trail: Vec<String>,
}

impl FltCallbackData {
    pub fn new_create(volume: impl Into<String>, file_path: impl Into<String>) -> Self {
        Self {
            operation: FltOperation::Create,
            file_path: file_path.into(),
            volume: volume.into(),
            status: NtStatus::STATUS_SUCCESS,
            blocked: false,
            audit_trail: Vec::new(),
        }
    }
}

/// Function pointer signature for PreCreate and PostCreate minifilter callbacks.
pub type FltCallbackFn = fn(&mut FltCallbackData) -> FltCallbackStatus;

/// Registered minifilter entry in `fltmgr.sys`.
#[derive(Clone)]
pub struct FltFilterRecord {
    pub id: u32,
    pub name: String,
    /// Scaled altitude (`major * 1000 + minor`) for exact deterministic sorting.
    pub altitude_key: u64,
    pub altitude_str: String,
    pub active: bool,
    pub pre_create: Option<FltCallbackFn>,
    pub post_create: Option<FltCallbackFn>,
    pub pre_create_hits: u64,
    pub post_create_hits: u64,
}

impl std::fmt::Debug for FltFilterRecord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FltFilterRecord")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("altitude_str", &self.altitude_str)
            .field("active", &self.active)
            .field("pre_create_hits", &self.pre_create_hits)
            .field("post_create_hits", &self.post_create_hits)
            .finish()
    }
}

/// Parses a Windows minifilter altitude string (for example `"328010"` or `"328010.5"`).
pub fn parse_altitude(altitude: &str) -> Result<u64, NtStatus> {
    let trimmed = altitude.trim();
    if trimmed.is_empty() {
        return Err(NtStatus::STATUS_INVALID_PARAMETER);
    }
    let (major_str, minor_str) = match trimmed.split_once('.') {
        Some((a, b)) => (a, b),
        None => (trimmed, "0"),
    };
    let major: u64 = major_str
        .parse()
        .map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
    let minor: u64 = minor_str
        .parse()
        .map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
    if minor >= 1000 {
        return Err(NtStatus::STATUS_INVALID_PARAMETER);
    }
    major
        .checked_mul(1000)
        .and_then(|v| v.checked_add(minor))
        .ok_or(NtStatus::STATUS_INVALID_PARAMETER)
}

/// `fltmgr.sys`: altitude-sorted filesystem minifilter manager.
#[derive(Debug, Clone, Default)]
pub struct FltMgr {
    filters: Vec<FltFilterRecord>,
    next_id: u32,
}

impl FltMgr {
    pub fn new() -> Self {
        Self {
            filters: Vec::new(),
            next_id: 1,
        }
    }

    /// Registers a minifilter (`FltRegisterFilter`) and keeps the stack sorted by
    /// descending altitude (highest altitude executes first on PreCreate).
    pub fn flt_register_filter(
        &mut self,
        name: impl Into<String>,
        altitude: &str,
        pre_create: Option<FltCallbackFn>,
        post_create: Option<FltCallbackFn>,
    ) -> Result<u32, NtStatus> {
        let altitude_key = parse_altitude(altitude)?;
        let name_str = name.into();
        if self
            .filters
            .iter()
            .any(|f| f.name.eq_ignore_ascii_case(&name_str))
        {
            return Err(NtStatus::STATUS_OBJECT_NAME_COLLISION);
        }
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        self.filters.push(FltFilterRecord {
            id,
            name: name_str,
            altitude_key,
            altitude_str: altitude.trim().to_string(),
            active: true,
            pre_create,
            post_create,
            pre_create_hits: 0,
            post_create_hits: 0,
        });
        // Highest altitude first for PreCreate; tie-break by registration id.
        self.filters
            .sort_by(|a, b| b.altitude_key.cmp(&a.altitude_key).then(a.id.cmp(&b.id)));
        Ok(id)
    }

    /// Unregisters a minifilter by ID (`FltUnregisterFilter`).
    pub fn flt_unregister_filter(&mut self, id: u32) -> NtStatus {
        let before = self.filters.len();
        self.filters.retain(|f| f.id != id);
        if self.filters.len() < before {
            NtStatus::STATUS_SUCCESS
        } else {
            NtStatus::STATUS_OBJECT_NAME_NOT_FOUND
        }
    }

    /// Returns registered minifilters in PreCreate order (highest altitude first).
    pub fn filters(&self) -> &[FltFilterRecord] {
        &self.filters
    }

    /// Runs the full `PreCreate` (highest-to-lowest altitude) and `PostCreate`
    /// (lowest-to-highest altitude) callback chain for a create operation.
    pub fn run_create_chain(&mut self, data: &mut FltCallbackData) -> NtStatus {
        let mut post_stack: Vec<usize> = Vec::new();
        let mut short_circuited = false;

        for idx in 0..self.filters.len() {
            if !self.filters[idx].active {
                continue;
            }
            if let Some(pre_fn) = self.filters[idx].pre_create {
                self.filters[idx].pre_create_hits =
                    self.filters[idx].pre_create_hits.saturating_add(1);
                match pre_fn(data) {
                    FltCallbackStatus::SuccessWithCallback => {
                        post_stack.push(idx);
                    }
                    FltCallbackStatus::SuccessNoCallback | FltCallbackStatus::DisallowFastIo => {}
                    FltCallbackStatus::Complete(st) => {
                        data.status = st;
                        if st.is_error() {
                            data.blocked = true;
                        }
                        short_circuited = true;
                        break;
                    }
                }
            } else if self.filters[idx].post_create.is_some() {
                post_stack.push(idx);
            }
        }

        if !short_circuited && data.status == NtStatus::STATUS_SUCCESS {
            data.status = NtStatus::STATUS_SUCCESS;
        }

        // PostCreate unwinds in reverse order (lowest altitude back up to highest).
        for idx in post_stack.into_iter().rev() {
            if let Some(post_fn) = self.filters[idx].post_create {
                self.filters[idx].post_create_hits =
                    self.filters[idx].post_create_hits.saturating_add(1);
                let _ = post_fn(data);
            }
        }

        data.status
    }
}

/// Combined storage boot stack (`partmgr` + `volmgr` + `mountmgr` + `fltmgr`).
#[derive(Debug, Clone)]
pub struct StorageStack {
    pub partmgr: PartMgr,
    pub volmgr: VolMgr,
    pub mountmgr: MountMgr,
    pub fltmgr: FltMgr,
}

impl StorageStack {
    /// Creates the default vibeOS storage stack with Disk 0 Partition 1 mounted as `C:`
    /// (`\Device\HarddiskVolume1`, NTFS) and a built-in `FileInfo` minifilter at altitude `45000`.
    pub fn new_vibeos_default() -> Self {
        let mut partmgr = PartMgr::new();
        let mut volmgr = VolMgr::new();
        let mut mountmgr = MountMgr::new();
        let mut fltmgr = FltMgr::new();

        // Disk 0: 32 GiB virtual system disk with MBR Partition 1 (NTFS, bootable).
        partmgr.register_disk(DiskInfo {
            disk_number: 0,
            sector_size: 512,
            total_bytes: 32u64 * 1024 * 1024 * 1024,
            style: PartitionStyle::Mbr,
            signature: 0x5649_4245,
            partitions: Vec::new(),
        });
        if let Some(part1) = partmgr.add_partition(
            0,
            1,
            0x07, // IFS / NTFS
            1024 * 1024,
            32u64 * 1024 * 1024 * 1024 - 1024 * 1024,
            true,
        ) {
            let vol1 = volmgr.create_volume_for_partition(&part1, "NTFS", "vibeOS", Some('C'));
            mountmgr.mount_volume(&vol1);
        }

        // Virtual optical drive D: (`\Device\CdRom0`).
        let cdrom = VolumeInfo {
            volume_number: 2,
            device_name: String::from(r"\Device\CdRom0"),
            volume_guid: String::from(r"\\?\Volume{00000002-0000-0000-0000-000000000000}\"),
            dos_drive: Some('D'),
            filesystem: String::from("CDFS"),
            label: String::from("VIBEOS_CD"),
            disk_number: 1,
            partition_number: 0,
            size_bytes: 700 * 1024 * 1024,
        };
        volmgr.register_volume(cdrom.clone());
        mountmgr.mount_volume(&cdrom);

        // Built-in Windows FileInfo minifilter (altitude 45000).
        let _ = fltmgr.flt_register_filter("FileInfo", "45000", None, None);

        Self {
            partmgr,
            volmgr,
            mountmgr,
            fltmgr,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pre_high(data: &mut FltCallbackData) -> FltCallbackStatus {
        data.audit_trail.push(String::from("pre:high"));
        FltCallbackStatus::SuccessWithCallback
    }

    fn post_high(data: &mut FltCallbackData) -> FltCallbackStatus {
        data.audit_trail.push(String::from("post:high"));
        FltCallbackStatus::SuccessNoCallback
    }

    fn pre_low(data: &mut FltCallbackData) -> FltCallbackStatus {
        data.audit_trail.push(String::from("pre:low"));
        FltCallbackStatus::SuccessWithCallback
    }

    fn post_low(data: &mut FltCallbackData) -> FltCallbackStatus {
        data.audit_trail.push(String::from("post:low"));
        FltCallbackStatus::SuccessNoCallback
    }

    fn pre_blocker(data: &mut FltCallbackData) -> FltCallbackStatus {
        data.audit_trail.push(String::from("pre:block"));
        FltCallbackStatus::Complete(NtStatus::STATUS_ACCESS_DENIED)
    }

    #[test]
    fn storage_mountmgr_resolution_and_ioctl() {
        let mut stack = StorageStack::new_vibeos_default();

        // Partition -> Volume -> DOS drive C:
        assert!(
            stack
                .partmgr
                .find_partition_by_path(r"\Device\Harddisk0\Partition1")
                .is_some()
        );
        assert_eq!(
            stack
                .mountmgr
                .resolve_dos_path(r"c:\Windows\System32\ntoskrnl.exe")
                .as_deref(),
            Some(r"\Device\HarddiskVolume1\Windows\System32\ntoskrnl.exe")
        );
        assert_eq!(
            stack
                .mountmgr
                .resolve_dos_path(r"\\?\Volume{00000001-0000-0000-0000-000000000001}\boot.ini")
                .as_deref(),
            Some(r"\Device\HarddiskVolume1\boot.ini")
        );
        assert_eq!(
            stack
                .mountmgr
                .resolve_nt_path_to_dos(r"\Device\HarddiskVolume1\Users")
                .as_deref(),
            Some(r"C:\Users")
        );

        // IOCTL_MOUNTMGR_QUERY_POINTS returns mounted points.
        let mut irp = Irp::ioctl(
            r"\Device\MountPointManager",
            IOCTL_MOUNTMGR_QUERY_POINTS,
            Vec::new(),
            4096,
        );
        assert!(stack.mountmgr.dispatch_ioctl(&mut irp).is_success());
        let listing = String::from_utf8(irp.output_buffer).unwrap();
        assert!(listing.contains(r"\DosDevices\C:=\Device\HarddiskVolume1"));
        assert!(listing.contains(r"\DosDevices\D:=\Device\CdRom0"));
    }

    #[test]
    fn fltmgr_altitude_order_and_short_circuit() {
        let mut flt = FltMgr::new();
        flt.flt_register_filter("LowFilter", "140000", Some(pre_low), Some(post_low))
            .unwrap();
        flt.flt_register_filter("HighFilter", "328010", Some(pre_high), Some(post_high))
            .unwrap();

        let mut data = FltCallbackData::new_create(r"\Device\HarddiskVolume1", r"\test.txt");
        let status = flt.run_create_chain(&mut data);
        assert!(status.is_success());
        assert_eq!(
            data.audit_trail,
            vec!["pre:high", "pre:low", "post:low", "post:high"]
        );

        // Add a middle-altitude blocker; HighFilter's PostCreate still unwinds, LowFilter is skipped.
        flt.flt_register_filter("MidBlocker", "260000", Some(pre_blocker), None)
            .unwrap();
        let mut blocked = FltCallbackData::new_create(r"\Device\HarddiskVolume1", r"\secret.bin");
        let st = flt.run_create_chain(&mut blocked);
        assert_eq!(st, NtStatus::STATUS_ACCESS_DENIED);
        assert!(blocked.blocked);
        assert_eq!(blocked.audit_trail, vec!["pre:high", "pre:block", "post:high"]);
    }
}
