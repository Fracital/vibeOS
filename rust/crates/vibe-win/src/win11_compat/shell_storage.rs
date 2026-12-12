//! Windows 11 Shell, Property System, and Storage compatibility APIs.
//!
//! Implements zero-dependency Rust equivalents of:
//! - `shcore.dll`: Process DPI awareness (`PROCESS_PER_MONITOR_DPI_AWARE_V2`),
//!   `GetDpiForMonitor`, `GetScaleFactorForMonitor`, and `SHCreateMemStream` (`IStream`).
//! - `propsys.dll`: `PropertyKey` (`FMTID` + `PID`), `PropVariant`, `PropertyStore`,
//!   and canonical property name mapping (`System.ItemNameDisplay`, `System.Size`,
//!   `System.DateModified`, `System.AppUserModel.ID`).
//! - `windows.storage.dll`: `KnownFolders` and virtual `StorageFolder`/`StorageFile` query API.

use std::collections::BTreeMap;
use std::fmt;

// Common HRESULT status codes.
pub const S_OK: i32 = 0;
pub const S_FALSE: i32 = 1;
pub const E_NOTIMPL: i32 = 0x8000_4001u32 as i32;
pub const E_NOINTERFACE: i32 = 0x8000_4002u32 as i32;
pub const E_FAIL: i32 = 0x8000_4005u32 as i32;
pub const E_ACCESSDENIED: i32 = 0x8007_0005u32 as i32;
pub const E_OUTOFMEMORY: i32 = 0x8007_000Eu32 as i32;
pub const E_INVALIDARG: i32 = 0x8007_0057u32 as i32;
pub const STG_E_INVALIDFUNCTION: i32 = 0x8003_0001u32 as i32;
pub const STG_E_ACCESSDENIED: i32 = 0x8003_0005u32 as i32;
pub const TYPE_E_ELEMENTNOTFOUND: i32 = 0x8002_802Bu32 as i32;
pub const HRESULT_ERROR_FILE_NOT_FOUND: i32 = 0x8007_0002u32 as i32;

/// Windows 128-bit GUID (`Data1`, `Data2`, `Data3`, `Data4`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const ZERO: Self = Self {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };

    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    /// Encode in standard Windows little-endian mixed binary layout (16 bytes).
    pub fn to_bytes(&self) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[0..4].copy_from_slice(&self.data1.to_le_bytes());
        out[4..6].copy_from_slice(&self.data2.to_le_bytes());
        out[6..8].copy_from_slice(&self.data3.to_le_bytes());
        out[8..16].copy_from_slice(&self.data4);
        out
    }

    /// Decode from standard Windows 16-byte GUID layout.
    pub fn from_bytes(bytes: &[u8; 16]) -> Self {
        Self {
            data1: u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
            data2: u16::from_le_bytes([bytes[4], bytes[5]]),
            data3: u16::from_le_bytes([bytes[6], bytes[7]]),
            data4: [
                bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
                bytes[15],
            ],
        }
    }

    /// Parse a GUID string with or without surrounding braces.
    pub fn parse(s: &str) -> Option<Self> {
        let trimmed = s.trim();
        let inner = trimmed
            .strip_prefix('{')
            .and_then(|v| v.strip_suffix('}'))
            .unwrap_or(trimmed);
        let parts: Vec<&str> = inner.split('-').collect();
        if parts.len() != 5 {
            return None;
        }
        if parts[0].len() != 8
            || parts[1].len() != 4
            || parts[2].len() != 4
            || parts[3].len() != 4
            || parts[4].len() != 12
        {
            return None;
        }
        let data1 = u32::from_str_radix(parts[0], 16).ok()?;
        let data2 = u16::from_str_radix(parts[1], 16).ok()?;
        let data3 = u16::from_str_radix(parts[2], 16).ok()?;
        let d4_hi = u16::from_str_radix(parts[3], 16).ok()?;
        let d4_lo = u64::from_str_radix(parts[4], 16).ok()?;
        let mut data4 = [0u8; 8];
        data4[0] = (d4_hi >> 8) as u8;
        data4[1] = (d4_hi & 0xFF) as u8;
        for i in 0..6 {
            data4[2 + i] = ((d4_lo >> ((5 - i) * 8)) & 0xFF) as u8;
        }
        Some(Self {
            data1,
            data2,
            data3,
            data4,
        })
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{{{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
            self.data1,
            self.data2,
            self.data3,
            self.data4[0],
            self.data4[1],
            self.data4[2],
            self.data4[3],
            self.data4[4],
            self.data4[5],
            self.data4[6],
            self.data4[7],
        )
    }
}

// ============================================================================
// shcore.dll: DPI awareness and SHCreateMemStream (IStream)
// ============================================================================

/// Win10/11 `DPI_AWARENESS_CONTEXT` pseudo-handle values.
pub const DPI_AWARENESS_CONTEXT_UNAWARE: isize = -1;
pub const DPI_AWARENESS_CONTEXT_SYSTEM_AWARE: isize = -2;
pub const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE: isize = -3;
pub const PROCESS_PER_MONITOR_DPI_AWARE_V2: isize = -4;
pub const DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED: isize = -5;

/// `PROCESS_DPI_AWARENESS` values from `shellscalingapi.h`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ProcessDpiAwareness {
    ProcessDpiUnaware = 0,
    ProcessSystemDpiAware = 1,
    ProcessPerMonitorDpiAware = 2,
}

/// `MONITOR_DPI_TYPE` values from `shellscalingapi.h`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum MonitorDpiType {
    EffectiveDpi = 0,
    AngularDpi = 1,
    RawDpi = 2,
}

/// `DEVICE_SCALE_FACTOR` values from `shtypes.h`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DeviceScaleFactor {
    Scale100Percent = 100,
    Scale120Percent = 120,
    Scale125Percent = 125,
    Scale140Percent = 140,
    Scale150Percent = 150,
    Scale160Percent = 160,
    Scale175Percent = 175,
    Scale180Percent = 180,
    Scale200Percent = 200,
    Scale225Percent = 225,
    Scale250Percent = 250,
    Scale300Percent = 300,
    Scale350Percent = 350,
    Scale400Percent = 400,
    Scale450Percent = 450,
    Scale500Percent = 500,
}

impl DeviceScaleFactor {
    /// Map an effective DPI (96 = 100%) to the closest standard Windows scale factor.
    pub fn from_dpi(dpi: u32) -> Self {
        let pct = (dpi.saturating_mul(100) + 48) / 96;
        const ALL: &[DeviceScaleFactor] = &[
            DeviceScaleFactor::Scale100Percent,
            DeviceScaleFactor::Scale120Percent,
            DeviceScaleFactor::Scale125Percent,
            DeviceScaleFactor::Scale140Percent,
            DeviceScaleFactor::Scale150Percent,
            DeviceScaleFactor::Scale160Percent,
            DeviceScaleFactor::Scale175Percent,
            DeviceScaleFactor::Scale180Percent,
            DeviceScaleFactor::Scale200Percent,
            DeviceScaleFactor::Scale225Percent,
            DeviceScaleFactor::Scale250Percent,
            DeviceScaleFactor::Scale300Percent,
            DeviceScaleFactor::Scale350Percent,
            DeviceScaleFactor::Scale400Percent,
            DeviceScaleFactor::Scale450Percent,
            DeviceScaleFactor::Scale500Percent,
        ];
        let mut best = DeviceScaleFactor::Scale100Percent;
        let mut best_diff = u32::MAX;
        for &candidate in ALL {
            let diff = (candidate as u32).abs_diff(pct);
            if diff < best_diff {
                best_diff = diff;
                best = candidate;
            }
        }
        best
    }
}

/// Per-monitor DPI and scale configuration tracked by `Shcore`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MonitorDpiInfo {
    pub hmonitor: u64,
    pub effective_dpi_x: u32,
    pub effective_dpi_y: u32,
    pub angular_dpi_x: u32,
    pub angular_dpi_y: u32,
    pub raw_dpi_x: u32,
    pub raw_dpi_y: u32,
    pub scale_factor: DeviceScaleFactor,
}

impl MonitorDpiInfo {
    pub fn new(hmonitor: u64, effective_dpi: u32) -> Self {
        Self {
            hmonitor,
            effective_dpi_x: effective_dpi,
            effective_dpi_y: effective_dpi,
            angular_dpi_x: effective_dpi,
            angular_dpi_y: effective_dpi,
            raw_dpi_x: effective_dpi,
            raw_dpi_y: effective_dpi,
            scale_factor: DeviceScaleFactor::from_dpi(effective_dpi),
        }
    }
}

/// COM `STREAM_SEEK` origin constants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum StreamSeek {
    Set = 0,
    Cur = 1,
    End = 2,
}

/// COM `STATSTG` metadata returned by `IStream::stat`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatStg {
    pub name: Option<String>,
    pub stg_type: u32,
    pub cb_size: u64,
    pub mtime: u64,
    pub ctime: u64,
    pub atime: u64,
    pub grf_mode: u32,
    pub clsid: Guid,
}

/// `STGTY_STREAM` constant for `StatStg::stg_type`.
pub const STGTY_STREAM: u32 = 2;
/// `STGM_READWRITE` default access mode for memory streams.
pub const STGM_READWRITE: u32 = 0x0000_0002;

/// COM `IStream` interface implemented by `SHCreateMemStream`.
pub trait IStream {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, i32>;
    fn write(&mut self, buf: &[u8]) -> Result<usize, i32>;
    fn seek(&mut self, offset: i64, origin: StreamSeek) -> Result<u64, i32>;
    fn set_size(&mut self, new_size: u64) -> Result<(), i32>;
    fn stat(&self) -> Result<StatStg, i32>;
}

/// In-memory COM stream created by `Shcore::sh_create_mem_stream`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemStream {
    data: Vec<u8>,
    pos: usize,
    name: Option<String>,
}

impl MemStream {
    pub fn new(initial: Option<&[u8]>) -> Self {
        Self {
            data: initial.map(|s| s.to_vec()).unwrap_or_default(),
            pos: 0,
            name: None,
        }
    }

    pub fn with_name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn as_slice(&self) -> &[u8] {
        &self.data
    }

    pub fn position(&self) -> u64 {
        self.pos as u64
    }

    pub fn len(&self) -> usize {
        self.data.len()
    }

    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }

    /// Copy up to `cb` bytes from `self` into `dst`, returning `(bytes_read, bytes_written)`.
    pub fn copy_to(&mut self, dst: &mut dyn IStream, cb: u64) -> Result<(u64, u64), i32> {
        let mut remaining = cb;
        let mut total_read = 0u64;
        let mut total_written = 0u64;
        let mut chunk = [0u8; 4096];
        while remaining > 0 {
            let want = (remaining as usize).min(chunk.len());
            let n = self.read(&mut chunk[..want])?;
            if n == 0 {
                break;
            }
            total_read += n as u64;
            let w = dst.write(&chunk[..n])?;
            total_written += w as u64;
            remaining -= n as u64;
        }
        Ok((total_read, total_written))
    }
}

impl IStream for MemStream {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, i32> {
        if self.pos >= self.data.len() || buf.is_empty() {
            return Ok(0);
        }
        let avail = self.data.len() - self.pos;
        let n = avail.min(buf.len());
        buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }

    fn write(&mut self, buf: &[u8]) -> Result<usize, i32> {
        if buf.is_empty() {
            return Ok(0);
        }
        let end = self.pos.checked_add(buf.len()).ok_or(E_OUTOFMEMORY)?;
        if end > self.data.len() {
            self.data.resize(end, 0);
        }
        self.data[self.pos..end].copy_from_slice(buf);
        self.pos = end;
        Ok(buf.len())
    }

    fn seek(&mut self, offset: i64, origin: StreamSeek) -> Result<u64, i32> {
        let base: i128 = match origin {
            StreamSeek::Set => 0,
            StreamSeek::Cur => self.pos as i128,
            StreamSeek::End => self.data.len() as i128,
        };
        let target = base + offset as i128;
        if target < 0 || target > usize::MAX as i128 {
            return Err(STG_E_INVALIDFUNCTION);
        }
        self.pos = target as usize;
        Ok(self.pos as u64)
    }

    fn set_size(&mut self, new_size: u64) -> Result<(), i32> {
        let sz = usize::try_from(new_size).map_err(|_| E_OUTOFMEMORY)?;
        self.data.resize(sz, 0);
        Ok(())
    }

    fn stat(&self) -> Result<StatStg, i32> {
        Ok(StatStg {
            name: self.name.clone(),
            stg_type: STGTY_STREAM,
            cb_size: self.data.len() as u64,
            mtime: 0,
            ctime: 0,
            atime: 0,
            grf_mode: STGM_READWRITE,
            clsid: Guid::ZERO,
        })
    }
}

/// `shcore.dll` runtime state (process DPI awareness + monitor DPI table + stream factory).
#[derive(Clone, Debug)]
pub struct Shcore {
    awareness: ProcessDpiAwareness,
    awareness_context: isize,
    awareness_locked: bool,
    monitors: BTreeMap<u64, MonitorDpiInfo>,
}

impl Default for Shcore {
    fn default() -> Self {
        Self::new()
    }
}

impl Shcore {
    pub const PRIMARY_MONITOR: u64 = 0x0001_0001;

    pub fn new() -> Self {
        let mut monitors = BTreeMap::new();
        monitors.insert(
            Self::PRIMARY_MONITOR,
            MonitorDpiInfo::new(Self::PRIMARY_MONITOR, 96),
        );
        Self {
            awareness: ProcessDpiAwareness::ProcessDpiUnaware,
            awareness_context: DPI_AWARENESS_CONTEXT_UNAWARE,
            awareness_locked: false,
            monitors,
        }
    }

    /// Register or update a monitor's DPI info.
    pub fn set_monitor_info(&mut self, info: MonitorDpiInfo) {
        self.monitors.insert(info.hmonitor, info);
    }

    /// `SetProcessDpiAwareness` (fails with `E_ACCESSDENIED` once already set, matching Win32).
    pub fn set_process_dpi_awareness(&mut self, value: ProcessDpiAwareness) -> Result<(), i32> {
        if self.awareness_locked {
            return Err(E_ACCESSDENIED);
        }
        self.awareness = value;
        self.awareness_context = match value {
            ProcessDpiAwareness::ProcessDpiUnaware => DPI_AWARENESS_CONTEXT_UNAWARE,
            ProcessDpiAwareness::ProcessSystemDpiAware => DPI_AWARENESS_CONTEXT_SYSTEM_AWARE,
            ProcessDpiAwareness::ProcessPerMonitorDpiAware => {
                DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE
            }
        };
        self.awareness_locked = true;
        Ok(())
    }

    /// Set a Win10/11 `DPI_AWARENESS_CONTEXT` such as `PROCESS_PER_MONITOR_DPI_AWARE_V2`.
    pub fn set_process_dpi_awareness_context(&mut self, ctx: isize) -> Result<(), i32> {
        if self.awareness_locked {
            return Err(E_ACCESSDENIED);
        }
        let awareness = match ctx {
            DPI_AWARENESS_CONTEXT_UNAWARE | DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED => {
                ProcessDpiAwareness::ProcessDpiUnaware
            }
            DPI_AWARENESS_CONTEXT_SYSTEM_AWARE => ProcessDpiAwareness::ProcessSystemDpiAware,
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE | PROCESS_PER_MONITOR_DPI_AWARE_V2 => {
                ProcessDpiAwareness::ProcessPerMonitorDpiAware
            }
            _ => return Err(E_INVALIDARG),
        };
        self.awareness = awareness;
        self.awareness_context = ctx;
        self.awareness_locked = true;
        Ok(())
    }

    /// `GetProcessDpiAwareness`.
    pub fn get_process_dpi_awareness(&self) -> ProcessDpiAwareness {
        self.awareness
    }

    /// Return the active `DPI_AWARENESS_CONTEXT`.
    pub fn get_process_dpi_awareness_context(&self) -> isize {
        self.awareness_context
    }

    /// `GetDpiForMonitor`.
    pub fn get_dpi_for_monitor(
        &self,
        hmonitor: u64,
        dpi_type: MonitorDpiType,
    ) -> Result<(u32, u32), i32> {
        let mon = self.monitors.get(&hmonitor).ok_or(E_INVALIDARG)?;
        if self.awareness == ProcessDpiAwareness::ProcessDpiUnaware {
            return Ok((96, 96));
        }
        let pair = match dpi_type {
            MonitorDpiType::EffectiveDpi => (mon.effective_dpi_x, mon.effective_dpi_y),
            MonitorDpiType::AngularDpi => (mon.angular_dpi_x, mon.angular_dpi_y),
            MonitorDpiType::RawDpi => (mon.raw_dpi_x, mon.raw_dpi_y),
        };
        Ok(pair)
    }

    /// `GetScaleFactorForMonitor`.
    pub fn get_scale_factor_for_monitor(&self, hmonitor: u64) -> Result<DeviceScaleFactor, i32> {
        let mon = self.monitors.get(&hmonitor).ok_or(E_INVALIDARG)?;
        Ok(mon.scale_factor)
    }

    /// `SHCreateMemStream`.
    pub fn sh_create_mem_stream(&self, init: Option<&[u8]>) -> MemStream {
        MemStream::new(init)
    }
}

// ============================================================================
// propsys.dll: PropertyKey, PropVariant, PropertyStore, canonical name map
// ============================================================================

/// Windows `PROPERTYKEY` (`FMTID` + `PID`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PropertyKey {
    pub fmtid: Guid,
    pub pid: u32,
}

impl PropertyKey {
    pub const fn new(fmtid: Guid, pid: u32) -> Self {
        Self { fmtid, pid }
    }
}

impl fmt::Display for PropertyKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.fmtid, self.pid)
    }
}

/// Canonical `FMTID` for core shell storage properties (`PSGUID_STORAGE`).
pub const FMTID_STORAGE: Guid = Guid::new(
    0xB725_F130,
    0x47EF,
    0x101A,
    [0xA5, 0xF1, 0x02, 0x60, 0x8C, 0x9E, 0xEB, 0xAC],
);

/// Canonical `FMTID` for `System.AppUserModel.*`.
pub const FMTID_APP_USER_MODEL: Guid = Guid::new(
    0x9F4C_2855,
    0x9F79,
    0x4B39,
    [0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3],
);

/// Canonical `FMTID` for `System.ItemPathDisplay` and shell item metadata.
pub const FMTID_SHELL_ITEM: Guid = Guid::new(
    0xE3E0_584C,
    0xB788,
    0x4A5A,
    [0xBB, 0x20, 0x7F, 0x5A, 0x44, 0xC9, 0xAC, 0xDD],
);

/// Canonical `FMTID` for `System.Title` (`FMTID_SummaryInformation`).
pub const FMTID_SUMMARY_INFO: Guid = Guid::new(
    0xF29F_85E0,
    0x4FF9,
    0x1068,
    [0xAB, 0x91, 0x08, 0x00, 0x2B, 0x27, 0xB3, 0xD9],
);

pub const PKEY_ITEM_NAME_DISPLAY: PropertyKey = PropertyKey::new(FMTID_STORAGE, 10);
pub const PKEY_SIZE: PropertyKey = PropertyKey::new(FMTID_STORAGE, 12);
pub const PKEY_DATE_MODIFIED: PropertyKey = PropertyKey::new(FMTID_STORAGE, 14);
pub const PKEY_DATE_CREATED: PropertyKey = PropertyKey::new(FMTID_STORAGE, 15);
pub const PKEY_ITEM_TYPE: PropertyKey = PropertyKey::new(FMTID_STORAGE, 4);
pub const PKEY_APP_USER_MODEL_ID: PropertyKey = PropertyKey::new(FMTID_APP_USER_MODEL, 5);
pub const PKEY_ITEM_PATH_DISPLAY: PropertyKey = PropertyKey::new(FMTID_SHELL_ITEM, 7);
pub const PKEY_TITLE: PropertyKey = PropertyKey::new(FMTID_SUMMARY_INFO, 2);

// VARTYPE constants for PropVariant.
pub const PV_VT_EMPTY: u16 = 0;
pub const PV_VT_I4: u16 = 3;
pub const PV_VT_BOOL: u16 = 11;
pub const PV_VT_UI4: u16 = 19;
pub const PV_VT_I8: u16 = 20;
pub const PV_VT_UI8: u16 = 21;
pub const PV_VT_LPWSTR: u16 = 31;
pub const PV_VT_FILETIME: u16 = 64;
pub const PV_VT_VECTOR: u16 = 0x1000;

/// Windows `PROPVARIANT` subset used by `propsys.dll`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PropVariant {
    Empty,
    Bool(bool),
    I4(i32),
    U4(u32),
    I8(i64),
    U8(u64),
    LpWstr(String),
    FileTime(u64),
    Vector(Vec<PropVariant>),
}

impl PropVariant {
    pub fn vt_code(&self) -> u16 {
        match self {
            PropVariant::Empty => PV_VT_EMPTY,
            PropVariant::Bool(_) => PV_VT_BOOL,
            PropVariant::I4(_) => PV_VT_I4,
            PropVariant::U4(_) => PV_VT_UI4,
            PropVariant::I8(_) => PV_VT_I8,
            PropVariant::U8(_) => PV_VT_UI8,
            PropVariant::LpWstr(_) => PV_VT_LPWSTR,
            PropVariant::FileTime(_) => PV_VT_FILETIME,
            PropVariant::Vector(items) => {
                let elem_vt = items.first().map(|v| v.vt_code()).unwrap_or(PV_VT_EMPTY);
                PV_VT_VECTOR | elem_vt
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        matches!(self, PropVariant::Empty)
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            PropVariant::LpWstr(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_u64(&self) -> Option<u64> {
        match self {
            PropVariant::U8(v) => Some(*v),
            PropVariant::U4(v) => Some(*v as u64),
            PropVariant::I4(v) if *v >= 0 => Some(*v as u64),
            PropVariant::I8(v) if *v >= 0 => Some(*v as u64),
            PropVariant::FileTime(v) => Some(*v),
            _ => None,
        }
    }

    pub fn to_display_string(&self) -> String {
        match self {
            PropVariant::Empty => String::new(),
            PropVariant::Bool(b) => if *b { "true" } else { "false" }.to_string(),
            PropVariant::I4(v) => v.to_string(),
            PropVariant::U4(v) => v.to_string(),
            PropVariant::I8(v) => v.to_string(),
            PropVariant::U8(v) => v.to_string(),
            PropVariant::LpWstr(s) => s.clone(),
            PropVariant::FileTime(ft) => format!("FILETIME({})", ft),
            PropVariant::Vector(items) => {
                let parts: Vec<String> = items.iter().map(|v| v.to_display_string()).collect();
                parts.join("; ")
            }
        }
    }
}

/// COM `IPropertyStore` with staged writes and explicit `commit`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PropertyStore {
    committed: BTreeMap<PropertyKey, PropVariant>,
    pending: BTreeMap<PropertyKey, PropVariant>,
}

impl PropertyStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// `IPropertyStore::GetCount` over the effective (committed + pending) view.
    pub fn get_count(&self) -> usize {
        self.effective_keys().len()
    }

    /// `IPropertyStore::GetAt`.
    pub fn get_at(&self, index: usize) -> Option<PropertyKey> {
        self.effective_keys().into_iter().nth(index)
    }

    /// `IPropertyStore::GetValue`. Missing keys return `PropVariant::Empty` (Win32 behavior).
    pub fn get_value(&self, key: &PropertyKey) -> PropVariant {
        if let Some(v) = self.pending.get(key) {
            return v.clone();
        }
        self.committed
            .get(key)
            .cloned()
            .unwrap_or(PropVariant::Empty)
    }

    /// `IPropertyStore::SetValue` (stages change until `commit()`).
    pub fn set_value(&mut self, key: PropertyKey, value: PropVariant) -> Result<(), i32> {
        self.pending.insert(key, value);
        Ok(())
    }

    /// `IPropertyStore::Commit` (applies staged writes into committed state).
    pub fn commit(&mut self) -> Result<(), i32> {
        let pending = std::mem::take(&mut self.pending);
        for (k, v) in pending {
            if v.is_empty() {
                self.committed.remove(&k);
            } else {
                self.committed.insert(k, v);
            }
        }
        Ok(())
    }

    /// Discard uncommitted staged writes.
    pub fn revert(&mut self) {
        self.pending.clear();
    }

    pub fn is_dirty(&self) -> bool {
        !self.pending.is_empty()
    }

    /// Read committed state directly (ignoring uncommitted staged writes).
    pub fn get_committed_value(&self, key: &PropertyKey) -> PropVariant {
        self.committed
            .get(key)
            .cloned()
            .unwrap_or(PropVariant::Empty)
    }

    fn effective_keys(&self) -> Vec<PropertyKey> {
        let mut merged = self.committed.clone();
        for (k, v) in &self.pending {
            if v.is_empty() {
                merged.remove(k);
            } else {
                merged.insert(*k, v.clone());
            }
        }
        merged.into_keys().collect()
    }
}

/// `propsys.dll` canonical property schema registry.
#[derive(Clone, Debug)]
pub struct PropSys {
    name_to_key: BTreeMap<String, PropertyKey>,
    key_to_name: BTreeMap<PropertyKey, String>,
}

impl Default for PropSys {
    fn default() -> Self {
        Self::new()
    }
}

impl PropSys {
    pub fn new() -> Self {
        let mut ps = Self {
            name_to_key: BTreeMap::new(),
            key_to_name: BTreeMap::new(),
        };
        ps.register_property("System.ItemNameDisplay", PKEY_ITEM_NAME_DISPLAY);
        ps.register_property("System.Size", PKEY_SIZE);
        ps.register_property("System.DateModified", PKEY_DATE_MODIFIED);
        ps.register_property("System.DateCreated", PKEY_DATE_CREATED);
        ps.register_property("System.ItemType", PKEY_ITEM_TYPE);
        ps.register_property("System.AppUserModel.ID", PKEY_APP_USER_MODEL_ID);
        ps.register_property("System.ItemPathDisplay", PKEY_ITEM_PATH_DISPLAY);
        ps.register_property("System.Title", PKEY_TITLE);
        ps
    }

    pub fn register_property(&mut self, canonical_name: &str, key: PropertyKey) {
        let lower = canonical_name.to_ascii_lowercase();
        self.name_to_key.insert(lower, key);
        self.key_to_name.insert(key, canonical_name.to_string());
    }

    /// `PSGetPropertyKeyFromName` (case-insensitive canonical name lookup).
    pub fn ps_get_property_key_from_name(&self, name: &str) -> Result<PropertyKey, i32> {
        self.name_to_key
            .get(&name.to_ascii_lowercase())
            .copied()
            .ok_or(TYPE_E_ELEMENTNOTFOUND)
    }

    /// `PSGetNameFromPropertyKey`.
    pub fn ps_get_name_from_property_key(&self, key: &PropertyKey) -> Result<&str, i32> {
        self.key_to_name
            .get(key)
            .map(String::as_str)
            .ok_or(TYPE_E_ELEMENTNOTFOUND)
    }

    /// `PSCreateMemoryPropertyStore`.
    pub fn ps_create_memory_property_store(&self) -> PropertyStore {
        PropertyStore::new()
    }

    /// Convenience helper: set a property in a store by canonical name.
    pub fn set_by_name(
        &self,
        store: &mut PropertyStore,
        name: &str,
        value: PropVariant,
    ) -> Result<(), i32> {
        let key = self.ps_get_property_key_from_name(name)?;
        store.set_value(key, value)
    }

    /// Convenience helper: read a property from a store by canonical name.
    pub fn get_by_name(&self, store: &PropertyStore, name: &str) -> Result<PropVariant, i32> {
        let key = self.ps_get_property_key_from_name(name)?;
        Ok(store.get_value(&key))
    }
}

// ============================================================================
// windows.storage.dll: KnownFolders and StorageFolder/StorageFile query API
// ============================================================================

pub const FILE_ATTRIBUTE_READONLY: u32 = 0x0000_0001;
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x0000_0004;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
pub const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x0000_0020;
pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;

/// Standard Windows `KnownFolders` identifiers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum KnownFolder {
    Desktop,
    Documents,
    Downloads,
    Pictures,
    Music,
    Videos,
    LocalAppData,
    RoamingAppData,
    System,
    ProgramFiles,
}

impl KnownFolder {
    /// Return the official Windows `KNOWNFOLDERID` GUID.
    pub const fn folder_id(&self) -> Guid {
        match self {
            KnownFolder::Desktop => Guid::new(
                0xB4BF_CC3A,
                0xDB2C,
                0x424C,
                [0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41],
            ),
            KnownFolder::Documents => Guid::new(
                0xFDD3_9AD0,
                0x238F,
                0x46AF,
                [0xAD, 0xB4, 0x6C, 0x85, 0x48, 0x03, 0x69, 0xC7],
            ),
            KnownFolder::Downloads => Guid::new(
                0x374D_E290,
                0x123F,
                0x4565,
                [0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B],
            ),
            KnownFolder::Pictures => Guid::new(
                0x33E2_8130,
                0x4E1E,
                0x4676,
                [0x83, 0x5A, 0x98, 0x39, 0x5C, 0x3B, 0xC3, 0xBB],
            ),
            KnownFolder::Music => Guid::new(
                0x4BD8_D571,
                0x6D19,
                0x48D3,
                [0xBE, 0x97, 0x42, 0x22, 0x20, 0x08, 0x0E, 0x43],
            ),
            KnownFolder::Videos => Guid::new(
                0x1898_9B1D,
                0x99B5,
                0x455B,
                [0x84, 0x1C, 0xAB, 0x7C, 0x74, 0xE4, 0xDD, 0xFC],
            ),
            KnownFolder::LocalAppData => Guid::new(
                0xF1B3_2785,
                0x6FBA,
                0x4FCF,
                [0x9D, 0x55, 0x7B, 0x8E, 0x7F, 0x15, 0x70, 0x91],
            ),
            KnownFolder::RoamingAppData => Guid::new(
                0x3EB6_85DB,
                0x65F9,
                0x4CF6,
                [0xA0, 0x3A, 0xE3, 0xEF, 0x65, 0x72, 0x9F, 0x3D],
            ),
            KnownFolder::System => Guid::new(
                0x1AC1_4E77,
                0x02E7,
                0x4E5D,
                [0xB7, 0x44, 0x2E, 0xB1, 0xAE, 0x51, 0x98, 0xB7],
            ),
            KnownFolder::ProgramFiles => Guid::new(
                0x905E_63B6,
                0xC1BF,
                0x494E,
                [0xB2, 0x9C, 0x65, 0xB7, 0x32, 0xD3, 0xD2, 0x1A],
            ),
        }
    }

    pub const ALL: &'static [KnownFolder] = &[
        KnownFolder::Desktop,
        KnownFolder::Documents,
        KnownFolder::Downloads,
        KnownFolder::Pictures,
        KnownFolder::Music,
        KnownFolder::Videos,
        KnownFolder::LocalAppData,
        KnownFolder::RoamingAppData,
        KnownFolder::System,
        KnownFolder::ProgramFiles,
    ];

    pub fn from_folder_id(id: Guid) -> Option<Self> {
        Self::ALL.iter().copied().find(|kf| kf.folder_id() == id)
    }
}

/// Virtual `Windows.Storage.StorageFile`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StorageFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub date_modified: u64,
    pub attributes: u32,
    pub content: Vec<u8>,
    pub properties: PropertyStore,
}

impl StorageFile {
    pub fn new(path: impl Into<String>, content: Vec<u8>, date_modified: u64) -> Self {
        let path = normalize_win_path(&path.into());
        let name = path
            .rsplit('\\')
            .next()
            .unwrap_or(&path)
            .to_string();
        let size = content.len() as u64;
        let mut props = PropertyStore::new();
        let _ = props.set_value(PKEY_ITEM_NAME_DISPLAY, PropVariant::LpWstr(name.clone()));
        let _ = props.set_value(PKEY_ITEM_PATH_DISPLAY, PropVariant::LpWstr(path.clone()));
        let _ = props.set_value(PKEY_SIZE, PropVariant::U8(size));
        let _ = props.set_value(PKEY_DATE_MODIFIED, PropVariant::FileTime(date_modified));
        if let Some(ext) = file_extension(&name) {
            let _ = props.set_value(PKEY_ITEM_TYPE, PropVariant::LpWstr(ext));
        }
        let _ = props.commit();
        Self {
            name,
            path,
            size,
            date_modified,
            attributes: FILE_ATTRIBUTE_ARCHIVE,
            content,
            properties: props,
        }
    }

    /// Return the file extension including the leading dot (e.g. `".txt"`), or empty string.
    pub fn file_type(&self) -> String {
        file_extension(&self.name).unwrap_or_default()
    }
}

/// Result item returned by `StorageFolder::get_item` / `try_get_item`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StorageItem<'a> {
    File(&'a StorageFile),
    Folder(&'a StorageFolder),
}

/// Virtual `Windows.Storage.StorageFolder`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StorageFolder {
    pub name: String,
    pub path: String,
    pub date_modified: u64,
    pub attributes: u32,
    subfolders: BTreeMap<String, StorageFolder>,
    files: BTreeMap<String, StorageFile>,
}

impl StorageFolder {
    pub fn new(path: impl Into<String>, date_modified: u64) -> Self {
        let path = normalize_win_path(&path.into());
        let name = path
            .rsplit('\\')
            .next()
            .unwrap_or(&path)
            .to_string();
        Self {
            name,
            path,
            date_modified,
            attributes: FILE_ATTRIBUTE_DIRECTORY,
            subfolders: BTreeMap::new(),
            files: BTreeMap::new(),
        }
    }

    /// `StorageFolder.CreateFileAsync` (in-memory virtual creation).
    pub fn create_file(
        &mut self,
        name: &str,
        content: Vec<u8>,
        date_modified: u64,
    ) -> &mut StorageFile {
        let key = name.to_ascii_lowercase();
        let full_path = join_win_path(&self.path, name);
        let file = StorageFile::new(full_path, content, date_modified);
        self.files.insert(key.clone(), file);
        self.files.get_mut(&key).expect("just inserted")
    }

    /// `StorageFolder.CreateFolderAsync` (in-memory virtual creation).
    pub fn create_folder(&mut self, name: &str, date_modified: u64) -> &mut StorageFolder {
        let key = name.to_ascii_lowercase();
        let full_path = join_win_path(&self.path, name);
        self.subfolders
            .entry(key.clone())
            .or_insert_with(|| StorageFolder::new(full_path, date_modified));
        self.subfolders.get_mut(&key).expect("just inserted")
    }

    /// `StorageFolder.GetFilesAsync`.
    pub fn get_files(&self) -> Vec<&StorageFile> {
        self.files.values().collect()
    }

    /// `StorageFolder.GetFoldersAsync`.
    pub fn get_folders(&self) -> Vec<&StorageFolder> {
        self.subfolders.values().collect()
    }

    /// `StorageFolder.TryGetItemAsync`.
    pub fn try_get_item(&self, name: &str) -> Option<StorageItem<'_>> {
        let key = name.to_ascii_lowercase();
        if let Some(f) = self.files.get(&key) {
            return Some(StorageItem::File(f));
        }
        if let Some(d) = self.subfolders.get(&key) {
            return Some(StorageItem::Folder(d));
        }
        None
    }

    /// `StorageFolder.GetItemAsync`.
    pub fn get_item(&self, name: &str) -> Result<StorageItem<'_>, i32> {
        self.try_get_item(name).ok_or(HRESULT_ERROR_FILE_NOT_FOUND)
    }

    /// `StorageFolder.GetFileAsync`.
    pub fn get_file(&self, name: &str) -> Result<&StorageFile, i32> {
        self.files
            .get(&name.to_ascii_lowercase())
            .ok_or(HRESULT_ERROR_FILE_NOT_FOUND)
    }

    /// `StorageFolder.GetFolderAsync`.
    pub fn get_folder(&self, name: &str) -> Result<&StorageFolder, i32> {
        self.subfolders
            .get(&name.to_ascii_lowercase())
            .ok_or(HRESULT_ERROR_FILE_NOT_FOUND)
    }

    /// Query files matching a simple case-insensitive wildcard (e.g. `"*.txt"`, `"report*"`, `"*"`).
    pub fn query_files(&self, pattern: &str, recursive: bool) -> Vec<&StorageFile> {
        let mut out = Vec::new();
        self.collect_matching_files(&pattern.to_ascii_lowercase(), recursive, &mut out);
        out
    }

    fn collect_matching_files<'a>(
        &'a self,
        pattern_lower: &str,
        recursive: bool,
        out: &mut Vec<&'a StorageFile>,
    ) {
        for f in self.files.values() {
            if wildcard_match(pattern_lower, &f.name.to_ascii_lowercase()) {
                out.push(f);
            }
        }
        if recursive {
            for sub in self.subfolders.values() {
                sub.collect_matching_files(pattern_lower, true, out);
            }
        }
    }
}

/// `windows.storage.dll` virtual KnownFolders and path query provider.
#[derive(Clone, Debug)]
pub struct WindowsStorage {
    user_name: String,
    known_paths: BTreeMap<KnownFolder, String>,
    folders: BTreeMap<KnownFolder, StorageFolder>,
}

impl Default for WindowsStorage {
    fn default() -> Self {
        Self::new("vida")
    }
}

impl WindowsStorage {
    pub fn new(user_name: &str) -> Self {
        let user_root = format!("C:\\Users\\{}", user_name);
        let mut known_paths = BTreeMap::new();
        known_paths.insert(KnownFolder::Desktop, format!("{}\\Desktop", user_root));
        known_paths.insert(KnownFolder::Documents, format!("{}\\Documents", user_root));
        known_paths.insert(KnownFolder::Downloads, format!("{}\\Downloads", user_root));
        known_paths.insert(KnownFolder::Pictures, format!("{}\\Pictures", user_root));
        known_paths.insert(KnownFolder::Music, format!("{}\\Music", user_root));
        known_paths.insert(KnownFolder::Videos, format!("{}\\Videos", user_root));
        known_paths.insert(
            KnownFolder::LocalAppData,
            format!("{}\\AppData\\Local", user_root),
        );
        known_paths.insert(
            KnownFolder::RoamingAppData,
            format!("{}\\AppData\\Roaming", user_root),
        );
        known_paths.insert(KnownFolder::System, "C:\\Windows\\System32".to_string());
        known_paths.insert(KnownFolder::ProgramFiles, "C:\\Program Files".to_string());

        let mut folders = BTreeMap::new();
        for (&kf, path) in &known_paths {
            folders.insert(kf, StorageFolder::new(path.clone(), 133_800_000_000_000_000));
        }

        Self {
            user_name: user_name.to_string(),
            known_paths,
            folders,
        }
    }

    pub fn user_name(&self) -> &str {
        &self.user_name
    }

    /// `SHGetKnownFolderPath` equivalent.
    pub fn get_known_folder_path(&self, folder: KnownFolder) -> &str {
        self.known_paths
            .get(&folder)
            .map(String::as_str)
            .unwrap_or("")
    }

    /// `SHGetKnownFolderPath` by GUID.
    pub fn get_known_folder_path_by_id(&self, id: Guid) -> Result<&str, i32> {
        let kf = KnownFolder::from_folder_id(id).ok_or(HRESULT_ERROR_FILE_NOT_FOUND)?;
        Ok(self.get_known_folder_path(kf))
    }

    /// `Windows.Storage.KnownFolders` folder accessor.
    pub fn get_known_folder(&self, folder: KnownFolder) -> &StorageFolder {
        self.folders.get(&folder).expect("known folder initialized")
    }

    /// Mutable accessor for populating virtual KnownFolder contents.
    pub fn get_known_folder_mut(&mut self, folder: KnownFolder) -> &mut StorageFolder {
        self.folders
            .get_mut(&folder)
            .expect("known folder initialized")
    }

    /// `StorageFolder.GetFolderFromPathAsync`.
    pub fn get_folder_from_path(&self, path: &str) -> Result<&StorageFolder, i32> {
        let norm = normalize_win_path(path);
        let norm_lower = norm.to_ascii_lowercase();
        for (kf, root_path) in &self.known_paths {
            let root_lower = root_path.to_ascii_lowercase();
            if norm_lower == root_lower {
                return Ok(self.get_known_folder(*kf));
            }
            let prefix = format!("{}\\", root_lower);
            if let Some(rel) = norm_lower.strip_prefix(&prefix) {
                let mut cur = self.get_known_folder(*kf);
                for seg in rel.split('\\').filter(|s| !s.is_empty()) {
                    cur = cur.get_folder(seg)?;
                }
                return Ok(cur);
            }
        }
        Err(HRESULT_ERROR_FILE_NOT_FOUND)
    }

    /// `StorageFile.GetFileFromPathAsync`.
    pub fn get_file_from_path(&self, path: &str) -> Result<&StorageFile, i32> {
        let norm = normalize_win_path(path);
        let (parent, name) = norm
            .rsplit_once('\\')
            .ok_or(HRESULT_ERROR_FILE_NOT_FOUND)?;
        let folder = self.get_folder_from_path(parent)?;
        folder.get_file(name)
    }
}

fn normalize_win_path(path: &str) -> String {
    let replaced = path.replace('/', "\\");
    replaced.trim_end_matches('\\').to_string()
}

fn join_win_path(base: &str, child: &str) -> String {
    if base.is_empty() {
        child.to_string()
    } else {
        format!("{}\\{}", base.trim_end_matches('\\'), child)
    }
}

fn file_extension(name: &str) -> Option<String> {
    let idx = name.rfind('.')?;
    if idx == 0 {
        return None;
    }
    Some(name[idx..].to_string())
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_idx, mut match_idx) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shcore_dpi_and_mem_stream() {
        let mut shcore = Shcore::new();
        shcore.set_monitor_info(MonitorDpiInfo::new(Shcore::PRIMARY_MONITOR, 144));
        // Unaware process sees 96 DPI even on a 144 DPI monitor.
        assert_eq!(
            shcore
                .get_dpi_for_monitor(Shcore::PRIMARY_MONITOR, MonitorDpiType::EffectiveDpi)
                .unwrap(),
            (96, 96)
        );

        shcore
            .set_process_dpi_awareness_context(PROCESS_PER_MONITOR_DPI_AWARE_V2)
            .unwrap();
        assert_eq!(
            shcore.get_process_dpi_awareness(),
            ProcessDpiAwareness::ProcessPerMonitorDpiAware
        );
        assert_eq!(
            shcore.get_process_dpi_awareness_context(),
            PROCESS_PER_MONITOR_DPI_AWARE_V2
        );
        // Second call must fail with E_ACCESSDENIED.
        assert_eq!(
            shcore.set_process_dpi_awareness(ProcessDpiAwareness::ProcessSystemDpiAware),
            Err(E_ACCESSDENIED)
        );
        assert_eq!(
            shcore
                .get_dpi_for_monitor(Shcore::PRIMARY_MONITOR, MonitorDpiType::EffectiveDpi)
                .unwrap(),
            (144, 144)
        );
        assert_eq!(
            shcore
                .get_scale_factor_for_monitor(Shcore::PRIMARY_MONITOR)
                .unwrap(),
            DeviceScaleFactor::Scale150Percent
        );

        let mut stream = shcore.sh_create_mem_stream(Some(b"hello")).with_name("test");
        assert_eq!(stream.seek(0, StreamSeek::End).unwrap(), 5);
        assert_eq!(stream.write(b" win11").unwrap(), 6);
        assert_eq!(stream.stat().unwrap().cb_size, 11);
        assert_eq!(stream.seek(0, StreamSeek::Set).unwrap(), 0);
        let mut buf = [0u8; 11];
        assert_eq!(stream.read(&mut buf).unwrap(), 11);
        assert_eq!(&buf, b"hello win11");
    }

    #[test]
    fn propsys_canonical_names_and_commit() {
        let ps = PropSys::new();
        let k_name = ps
            .ps_get_property_key_from_name("System.ItemNameDisplay")
            .unwrap();
        assert_eq!(k_name, PKEY_ITEM_NAME_DISPLAY);
        assert_eq!(
            ps.ps_get_name_from_property_key(&PKEY_APP_USER_MODEL_ID)
                .unwrap(),
            "System.AppUserModel.ID"
        );

        let mut store = ps.ps_create_memory_property_store();
        ps.set_by_name(
            &mut store,
            "System.ItemNameDisplay",
            PropVariant::LpWstr("notes.txt".into()),
        )
        .unwrap();
        ps.set_by_name(&mut store, "System.Size", PropVariant::U8(4096))
            .unwrap();
        ps.set_by_name(
            &mut store,
            "System.DateModified",
            PropVariant::FileTime(133_800_000_000_000_000),
        )
        .unwrap();
        assert!(store.is_dirty());
        assert_eq!(store.get_committed_value(&PKEY_SIZE), PropVariant::Empty);
        assert_eq!(store.get_value(&PKEY_SIZE), PropVariant::U8(4096));

        store.commit().unwrap();
        assert!(!store.is_dirty());
        assert_eq!(store.get_committed_value(&PKEY_SIZE), PropVariant::U8(4096));
        assert_eq!(store.get_count(), 3);
    }

    #[test]
    fn windows_storage_known_folders_and_queries() {
        let mut storage = WindowsStorage::new("vida");
        assert_eq!(
            storage.get_known_folder_path(KnownFolder::Documents),
            "C:\\Users\\vida\\Documents"
        );
        assert_eq!(
            storage
                .get_known_folder_path_by_id(KnownFolder::System.folder_id())
                .unwrap(),
            "C:\\Windows\\System32"
        );

        let docs = storage.get_known_folder_mut(KnownFolder::Documents);
        docs.create_file("readme.txt", b"hello".to_vec(), 100);
        let sub = docs.create_folder("Work", 101);
        sub.create_file("report.txt", b"q4".to_vec(), 102);
        sub.create_file("data.bin", vec![1, 2, 3], 103);

        let txt_files = storage
            .get_known_folder(KnownFolder::Documents)
            .query_files("*.txt", true);
        assert_eq!(txt_files.len(), 2);

        let found = storage
            .get_file_from_path("C:\\Users\\vida\\Documents\\Work\\report.txt")
            .unwrap();
        assert_eq!(found.content, b"q4");
        assert_eq!(found.file_type(), ".txt");
    }
}
