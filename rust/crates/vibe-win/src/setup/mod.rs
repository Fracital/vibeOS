//! SetupAPI (`.INF`), Win9x `CREG` registry, UWP/Appx manifests, and Windows prefix/package manager.
//!
//! Zero-dependency Rust implementation compiling cleanly for both native targets and
//! `wasm32-unknown-unknown`.

use std::fmt;

pub mod appx;
pub mod creg;
pub mod inf;

pub use appx::{
    AppPackageManager, AppxApplication, AppxCapability, AppxDependency, AppxIdentity, AppxManifest,
    AppxProperties, AppxVisualElements, CapabilityKind, InstalledPackage, LaunchEntryPoint,
    PackageVersion, PrefixManager, PrefixOsFamily, XmlNode, parse_xml,
};
pub use creg::{
    CREG_NONE, CREG_SIGNATURE, CregBuilder, CregHive, CregKeyRef, CregMountRole, CregValueEntry,
    RGDB_HEADER_SIZE, RGDB_SIGNATURE, RGKN_ENTRY_SIZE, RGKN_SIGNATURE, is_creg_hive,
    resolve_creg_mount_role,
};
pub use inf::{
    AddRegOp, CopyFileOp, DIGCF_ALLCLASSES, DIGCF_DEFAULT, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT,
    DIGCF_PROFILE, DelRegOp, DeviceInfoData, DeviceInfoSet, DeviceRegistry, FLG_ADDREG_APPEND,
    FLG_ADDREG_BINVALUETYPE, FLG_ADDREG_DELVAL, FLG_ADDREG_KEYONLY, FLG_ADDREG_NOCLOBBER,
    FLG_ADDREG_TYPE_BINARY, FLG_ADDREG_TYPE_DWORD, FLG_ADDREG_TYPE_EXPAND_SZ,
    FLG_ADDREG_TYPE_MULTI_SZ, FLG_ADDREG_TYPE_NONE, FLG_ADDREG_TYPE_SZ, INF_STYLE_NONE,
    INF_STYLE_OLDNT, INF_STYLE_WIN4, InfContext, InfFile, InfHandle, InfLine, InfSection,
    InstallSectionPlan, decode_inf,
};

/// Result alias for setup subsystem operations.
pub type SetupResult<T> = Result<T, SetupError>;

/// Errors returned by SetupAPI, CREG, Appx, and Prefix operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SetupError {
    InvalidParameter(String),
    InvalidHandle,
    SectionNotFound(String),
    LineNotFound(String),
    WrongInfStyle,
    ClassMismatch { expected: String, actual: String },
    NoMoreItems,
    InvalidFormat(String),
    PackageNotFound(String),
    PackageAlreadyInstalled(String),
}

impl fmt::Display for SetupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidParameter(msg) => write!(f, "invalid parameter: {msg}"),
            Self::InvalidHandle => write!(f, "invalid handle"),
            Self::SectionNotFound(name) => write!(f, "INF section not found: {name}"),
            Self::LineNotFound(msg) => write!(f, "INF line not found: {msg}"),
            Self::WrongInfStyle => write!(f, "wrong INF style"),
            Self::ClassMismatch { expected, actual } => {
                write!(f, "INF class mismatch: expected {expected}, got {actual}")
            }
            Self::NoMoreItems => write!(f, "no more items"),
            Self::InvalidFormat(msg) => write!(f, "invalid format: {msg}"),
            Self::PackageNotFound(name) => write!(f, "package not found: {name}"),
            Self::PackageAlreadyInstalled(name) => write!(f, "package already installed: {name}"),
        }
    }
}

impl std::error::Error for SetupError {}

/// Standard Windows registry root keys used by INF directives and CREG mounts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WinRegRoot {
    Hkcr,
    Hkcu,
    Hklm,
    Hku,
    Hkr,
}

impl WinRegRoot {
    /// Parse a Windows registry root abbreviation or full name (case-insensitive).
    pub fn parse(input: &str) -> Option<Self> {
        match input.trim().to_ascii_uppercase().as_str() {
            "HKCR" | "HKEY_CLASSES_ROOT" => Some(Self::Hkcr),
            "HKCU" | "HKEY_CURRENT_USER" => Some(Self::Hkcu),
            "HKLM" | "HKEY_LOCAL_MACHINE" => Some(Self::Hklm),
            "HKU" | "HKEY_USERS" => Some(Self::Hku),
            "HKR" => Some(Self::Hkr),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hkcr => "HKCR",
            Self::Hkcu => "HKCU",
            Self::Hklm => "HKLM",
            Self::Hku => "HKU",
            Self::Hkr => "HKR",
        }
    }
}

impl fmt::Display for WinRegRoot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Windows registry value type tags (`REG_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum RegValueType {
    None = 0,
    Sz = 1,
    ExpandSz = 2,
    Binary = 3,
    Dword = 4,
    MultiSz = 7,
    Qword = 11,
}

impl RegValueType {
    pub const fn from_u32(raw: u32) -> Self {
        match raw {
            0 => Self::None,
            1 => Self::Sz,
            2 => Self::ExpandSz,
            3 => Self::Binary,
            4 => Self::Dword,
            7 => Self::MultiSz,
            11 => Self::Qword,
            _ => Self::Binary,
        }
    }
}

/// Decoded Windows registry value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    None(Vec<u8>),
    Sz(String),
    ExpandSz(String),
    Binary(Vec<u8>),
    Dword(u32),
    MultiSz(Vec<String>),
    Qword(u64),
}

impl RegValue {
    pub const fn value_type(&self) -> RegValueType {
        match self {
            Self::None(_) => RegValueType::None,
            Self::Sz(_) => RegValueType::Sz,
            Self::ExpandSz(_) => RegValueType::ExpandSz,
            Self::Binary(_) => RegValueType::Binary,
            Self::Dword(_) => RegValueType::Dword,
            Self::MultiSz(_) => RegValueType::MultiSz,
            Self::Qword(_) => RegValueType::Qword,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Sz(s) | Self::ExpandSz(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_u32(&self) -> Option<u32> {
        match self {
            Self::Dword(v) => Some(*v),
            _ => None,
        }
    }

    pub fn as_bytes(&self) -> Option<&[u8]> {
        match self {
            Self::Binary(b) | Self::None(b) => Some(b.as_slice()),
            _ => None,
        }
    }

    pub fn as_multi_sz(&self) -> Option<&[String]> {
        match self {
            Self::MultiSz(v) => Some(v.as_slice()),
            _ => None,
        }
    }
}

/// 128-bit Windows GUID used for device setup classes and interfaces.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const NULL: Self = Self {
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

    pub const fn is_null(&self) -> bool {
        self.data1 == 0
            && self.data2 == 0
            && self.data3 == 0
            && self.data4[0] == 0
            && self.data4[1] == 0
            && self.data4[2] == 0
            && self.data4[3] == 0
            && self.data4[4] == 0
            && self.data4[5] == 0
            && self.data4[6] == 0
            && self.data4[7] == 0
    }

    /// Parse `{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}` or unbraced form.
    pub fn parse(input: &str) -> Option<Self> {
        let s = input.trim();
        let s = s.strip_prefix('{').unwrap_or(s);
        let s = s.strip_suffix('}').unwrap_or(s);
        let mut parts = s.split('-');
        let p1 = parts.next()?;
        let p2 = parts.next()?;
        let p3 = parts.next()?;
        let p4 = parts.next()?;
        let p5 = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        if p1.len() != 8 || p2.len() != 4 || p3.len() != 4 || p4.len() != 4 || p5.len() != 12 {
            return None;
        }
        let data1 = u32::from_str_radix(p1, 16).ok()?;
        let data2 = u16::from_str_radix(p2, 16).ok()?;
        let data3 = u16::from_str_radix(p3, 16).ok()?;
        let mut data4 = [0u8; 8];
        for i in 0..2 {
            data4[i] = u8::from_str_radix(&p4[i * 2..i * 2 + 2], 16).ok()?;
        }
        for i in 0..6 {
            data4[2 + i] = u8::from_str_radix(&p5[i * 2..i * 2 + 2], 16).ok()?;
        }
        Some(Self {
            data1,
            data2,
            data3,
            data4,
        })
    }

    /// Format as uppercase braced GUID string `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`.
    pub fn format_braced(&self) -> String {
        format!(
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
            self.data4[7]
        )
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format_braced())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guid_parse_and_format_roundtrip() {
        let g = Guid::parse("{4d36e968-e325-11ce-bfc1-08002be10318}").unwrap();
        assert_eq!(g.format_braced(), "{4D36E968-E325-11CE-BFC1-08002BE10318}");
        assert!(!g.is_null());
        assert!(Guid::NULL.is_null());
        assert!(Guid::parse("not-a-guid").is_none());
    }

    #[test]
    fn win_reg_root_parse_variants() {
        assert_eq!(WinRegRoot::parse("hklm"), Some(WinRegRoot::Hklm));
        assert_eq!(WinRegRoot::parse("HKEY_CURRENT_USER"), Some(WinRegRoot::Hkcu));
        assert_eq!(WinRegRoot::parse("HKCR"), Some(WinRegRoot::Hkcr));
        assert_eq!(WinRegRoot::parse("HKU"), Some(WinRegRoot::Hku));
        assert_eq!(WinRegRoot::parse("HKR"), Some(WinRegRoot::Hkr));
        assert_eq!(WinRegRoot::parse("UNKNOWN"), None);
    }
}
