//! `mscoree.dll` .NET CLR Hosting shim (`CLRCreateInstance`, `CorBindToRuntimeEx`,
//! AppDomain manager, GAC strong-name assembly lookup) and ECMA-335 CLI header /
//! metadata parser (`IMAGE_COR20_HEADER`, `BSJB` metadata root, stream directory
//! headers `#~`, `#Strings`, `#Blob`, `#GUID`, `#US`).
//!
//! Zero external dependencies, safe on `x86_64` and `wasm32-unknown-unknown`.

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// COM GUIDs, HRESULTs, and Errors
// ============================================================================

/// Standard 128-bit COM GUID.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    pub fn from_le_bytes(bytes: &[u8; 16]) -> Self {
        let data1 = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let data2 = u16::from_le_bytes([bytes[4], bytes[5]]);
        let data3 = u16::from_le_bytes([bytes[6], bytes[7]]);
        let mut data4 = [0u8; 8];
        data4.copy_from_slice(&bytes[8..16]);
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    pub fn to_le_bytes(&self) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[0..4].copy_from_slice(&self.data1.to_le_bytes());
        out[4..6].copy_from_slice(&self.data2.to_le_bytes());
        out[6..8].copy_from_slice(&self.data3.to_le_bytes());
        out[8..16].copy_from_slice(&self.data4);
        out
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

/// `CLSID_CLRMetaHost`: `{9280188D-0E8E-4867-B30C-7FA83884E8DE}`
pub const CLSID_CLR_META_HOST: Guid = Guid::new(
    0x9280_188D,
    0x0E8E,
    0x4867,
    [0xB3, 0x0C, 0x7F, 0xA8, 0x38, 0x84, 0xE8, 0xDE],
);

/// `IID_ICLRMetaHost`: `{D332DB9E-B9B3-4125-8207-A14884F53216}`
pub const IID_ICLR_META_HOST: Guid = Guid::new(
    0xD332_DB9E,
    0xB9B3,
    0x4125,
    [0x82, 0x07, 0xA1, 0x48, 0x84, 0xF5, 0x32, 0x16],
);

/// `CLSID_CLRRuntimeHost`: `{90F1A06E-7712-4762-86B5-7A5EBA6BDB02}`
pub const CLSID_CLR_RUNTIME_HOST: Guid = Guid::new(
    0x90F1_A06E,
    0x7712,
    0x4762,
    [0x86, 0xB5, 0x7A, 0x5E, 0xBA, 0x6B, 0xDB, 0x02],
);

/// `IID_ICLRRuntimeHost`: `{90F1A06C-7712-4762-86B5-7A5EBA6BDB02}`
pub const IID_ICLR_RUNTIME_HOST: Guid = Guid::new(
    0x90F1_A06C,
    0x7712,
    0x4762,
    [0x86, 0xB5, 0x7A, 0x5E, 0xBA, 0x6B, 0xDB, 0x02],
);

/// `CLSID_CorRuntimeHost`: `{CB2F6723-AB3A-11D2-9C40-00C04FA30A3E}`
pub const CLSID_COR_RUNTIME_HOST: Guid = Guid::new(
    0xCB2F_6723,
    0xAB3A,
    0x11D2,
    [0x9C, 0x40, 0x00, 0xC0, 0x4F, 0xA3, 0x0A, 0x3E],
);

/// `IID_ICorRuntimeHost`: `{CB2F6722-AB3A-11D2-9C40-00C04FA30A3E}`
pub const IID_ICOR_RUNTIME_HOST: Guid = Guid::new(
    0xCB2F_6722,
    0xAB3A,
    0x11D2,
    [0x9C, 0x40, 0x00, 0xC0, 0x4F, 0xA3, 0x0A, 0x3E],
);

/// `IID_ICLRRuntimeInfo`: `{BD39D1D2-BA2F-486A-89B0-B4B0CB466891}`
pub const IID_ICLR_RUNTIME_INFO: Guid = Guid::new(
    0xBD39_D1D2,
    0xBA2F,
    0x486A,
    [0x89, 0xB0, 0xB4, 0xB0, 0xCB, 0x46, 0x68, 0x91],
);

pub const S_OK: u32 = 0x0000_0000;
pub const E_NOINTERFACE: u32 = 0x8000_4002;
pub const CLASS_E_CLASSNOTAVAILABLE: u32 = 0x8004_0111;
pub const CLR_E_SHIM_RUNTIMELOAD: u32 = 0x8013_1700;
pub const COR_E_FILENOTFOUND: u32 = 0x8007_0002;

/// Error returned by `ClrHost` (`mscoree.dll`) operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClrError {
    ClassNotAvailable(Guid),
    NoInterface(Guid),
    RuntimeNotFound(String),
    InvalidBuildFlavor(String),
    AppDomainError(String),
    AssemblyNameParseError(String),
    AssemblyNotFound(String),
}

impl ClrError {
    pub fn hresult(&self) -> u32 {
        match self {
            ClrError::ClassNotAvailable(_) => CLASS_E_CLASSNOTAVAILABLE,
            ClrError::NoInterface(_) => E_NOINTERFACE,
            ClrError::RuntimeNotFound(_) | ClrError::InvalidBuildFlavor(_) => {
                CLR_E_SHIM_RUNTIMELOAD
            }
            ClrError::AssemblyNotFound(_) => COR_E_FILENOTFOUND,
            ClrError::AppDomainError(_) | ClrError::AssemblyNameParseError(_) => 0x8007_0057,
        }
    }
}

impl fmt::Display for ClrError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ClrError::ClassNotAvailable(g) => write!(f, "COM class not available: {g}"),
            ClrError::NoInterface(g) => write!(f, "COM interface not supported: {g}"),
            ClrError::RuntimeNotFound(v) => write!(f, "CLR runtime not found: {v}"),
            ClrError::InvalidBuildFlavor(s) => write!(f, "invalid CLR build flavor: {s}"),
            ClrError::AppDomainError(m) => write!(f, "AppDomain error: {m}"),
            ClrError::AssemblyNameParseError(m) => write!(f, "invalid AssemblyName: {m}"),
            ClrError::AssemblyNotFound(m) => write!(f, "assembly not found in GAC: {m}"),
        }
    }
}

impl std::error::Error for ClrError {}

// ============================================================================
// Strong-Name AssemblyName Parser and GAC Lookup
// ============================================================================

/// Parsed .NET assembly strong name (e.g.
/// `System.Core, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssemblyName {
    pub name: String,
    pub version: Option<(u16, u16, u16, u16)>,
    pub culture: String,
    pub public_key_token: Option<[u8; 8]>,
    pub processor_architecture: Option<String>,
}

impl AssemblyName {
    /// Parse a .NET display / strong name string.
    pub fn parse(input: &str) -> Result<Self, ClrError> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err(ClrError::AssemblyNameParseError(
                "empty assembly name".to_string(),
            ));
        }

        let mut parts = trimmed.split(',');
        let simple_name = parts
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ClrError::AssemblyNameParseError("missing simple name".to_string()))?
            .to_string();

        let mut version = None;
        let mut culture = "neutral".to_string();
        let mut public_key_token = None;
        let mut processor_architecture = None;

        for part in parts {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            let (k, v) = p.split_once('=').ok_or_else(|| {
                ClrError::AssemblyNameParseError(format!("expected key=value pair: {p}"))
            })?;
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("Version") {
                version = Some(parse_four_part_version(val)?);
            } else if key.eq_ignore_ascii_case("Culture") {
                culture = if val.is_empty() {
                    "neutral".to_string()
                } else {
                    val.to_string()
                };
            } else if key.eq_ignore_ascii_case("PublicKeyToken") {
                if val.eq_ignore_ascii_case("null") {
                    public_key_token = None;
                } else {
                    public_key_token = Some(parse_public_key_token(val)?);
                }
            } else if key.eq_ignore_ascii_case("ProcessorArchitecture") {
                processor_architecture = Some(val.to_string());
            }
        }

        Ok(Self {
            name: simple_name,
            version,
            culture,
            public_key_token,
            processor_architecture,
        })
    }

    pub fn public_key_token_hex(&self) -> String {
        match self.public_key_token {
            Some(tok) => {
                let mut s = String::with_capacity(16);
                for b in tok {
                    s.push_str(&format!("{b:02x}"));
                }
                s
            }
            None => "null".to_string(),
        }
    }

    pub fn full_name(&self) -> String {
        let mut out = self.name.clone();
        if let Some((a, b, c, d)) = self.version {
            out.push_str(&format!(", Version={a}.{b}.{c}.{d}"));
        }
        out.push_str(&format!(", Culture={}", self.culture));
        out.push_str(&format!(", PublicKeyToken={}", self.public_key_token_hex()));
        if let Some(ref arch) = self.processor_architecture {
            out.push_str(&format!(", ProcessorArchitecture={arch}"));
        }
        out
    }

    /// Return true if `self` (as a query) matches `candidate`.
    pub fn matches(&self, candidate: &AssemblyName) -> bool {
        if !self.name.eq_ignore_ascii_case(&candidate.name) {
            return false;
        }
        if let Some(v) = self.version {
            if candidate.version != Some(v) {
                return false;
            }
        }
        if !self.culture.eq_ignore_ascii_case(&candidate.culture) {
            return false;
        }
        if let Some(pkt) = self.public_key_token {
            if candidate.public_key_token != Some(pkt) {
                return false;
            }
        }
        true
    }
}

fn parse_four_part_version(s: &str) -> Result<(u16, u16, u16, u16), ClrError> {
    let nums: Vec<&str> = s.split('.').collect();
    if nums.len() != 4 {
        return Err(ClrError::AssemblyNameParseError(format!(
            "version must have 4 numeric components: {s}"
        )));
    }
    let parse_u16 = |part: &str| -> Result<u16, ClrError> {
        part.parse::<u16>().map_err(|_| {
            ClrError::AssemblyNameParseError(format!("invalid version component '{part}' in {s}"))
        })
    };
    Ok((
        parse_u16(nums[0])?,
        parse_u16(nums[1])?,
        parse_u16(nums[2])?,
        parse_u16(nums[3])?,
    ))
}

fn parse_public_key_token(hex: &str) -> Result<[u8; 8], ClrError> {
    if hex.len() != 16 {
        return Err(ClrError::AssemblyNameParseError(format!(
            "PublicKeyToken must be 16 hex chars, got '{}'",
            hex
        )));
    }
    let mut out = [0u8; 8];
    for (i, slot) in out.iter_mut().enumerate() {
        let byte_str = &hex[i * 2..i * 2 + 2];
        *slot = u8::from_str_radix(byte_str, 16).map_err(|_| {
            ClrError::AssemblyNameParseError(format!("invalid hex in PublicKeyToken: {hex}"))
        })?;
    }
    Ok(out)
}

/// An entry in the Global Assembly Cache (GAC).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GacEntry {
    pub assembly_name: AssemblyName,
    pub path: String,
    pub clr_version: String,
}

/// Global Assembly Cache catalog for strong-named assemblies.
#[derive(Debug, Clone)]
pub struct GacCache {
    entries: Vec<GacEntry>,
}

impl Default for GacCache {
    fn default() -> Self {
        Self::new()
    }
}

impl GacCache {
    pub fn new() -> Self {
        let mut gac = Self {
            entries: Vec::new(),
        };
        let defaults = [
            (
                "mscorlib, Version=2.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089, ProcessorArchitecture=Amd64",
                "C:\\Windows\\assembly\\GAC_64\\mscorlib\\2.0.0.0__b77a5c561934e089\\mscorlib.dll",
                "v2.0.50727",
            ),
            (
                "mscorlib, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089, ProcessorArchitecture=Amd64",
                "C:\\Windows\\Microsoft.NET\\assembly\\GAC_64\\mscorlib\\v4.0_4.0.0.0__b77a5c561934e089\\mscorlib.dll",
                "v4.0.30319",
            ),
            (
                "System, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089, ProcessorArchitecture=MSIL",
                "C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL\\System\\v4.0_4.0.0.0__b77a5c561934e089\\System.dll",
                "v4.0.30319",
            ),
            (
                "System.Core, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089, ProcessorArchitecture=MSIL",
                "C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL\\System.Core\\v4.0_4.0.0.0__b77a5c561934e089\\System.Core.dll",
                "v4.0.30319",
            ),
            (
                "System.Xml, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089, ProcessorArchitecture=MSIL",
                "C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL\\System.Xml\\v4.0_4.0.0.0__b77a5c561934e089\\System.Xml.dll",
                "v4.0.30319",
            ),
            (
                "System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089, ProcessorArchitecture=MSIL",
                "C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL\\System.Windows.Forms\\v4.0_4.0.0.0__b77a5c561934e089\\System.Windows.Forms.dll",
                "v4.0.30319",
            ),
            (
                "System.Runtime, Version=8.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a, ProcessorArchitecture=MSIL",
                "C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App\\8.0.11\\System.Runtime.dll",
                ".NET 8.0",
            ),
        ];
        for (name, path, clr) in defaults {
            if let Ok(parsed) = AssemblyName::parse(name) {
                gac.register(parsed, path, clr);
            }
        }
        gac
    }

    pub fn register(
        &mut self,
        assembly_name: AssemblyName,
        path: impl Into<String>,
        clr_version: impl Into<String>,
    ) {
        self.entries.push(GacEntry {
            assembly_name,
            path: path.into(),
            clr_version: clr_version.into(),
        });
    }

    pub fn lookup(&self, query: &AssemblyName) -> Option<&GacEntry> {
        // Prefer highest version when query omits a version.
        self.entries
            .iter()
            .filter(|e| query.matches(&e.assembly_name))
            .max_by_key(|e| e.assembly_name.version.unwrap_or((0, 0, 0, 0)))
    }

    pub fn lookup_str(&self, strong_name: &str) -> Result<&GacEntry, ClrError> {
        let query = AssemblyName::parse(strong_name)?;
        self.lookup(&query)
            .ok_or_else(|| ClrError::AssemblyNotFound(strong_name.to_string()))
    }

    pub fn entries(&self) -> &[GacEntry] {
        &self.entries
    }
}

// ============================================================================
// CLR Host (mscoree.dll) and AppDomain Manager
// ============================================================================

/// Runtime family in the installed CLR catalog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClrFlavor {
    NetFramework2,
    NetFramework4,
    DotNetCore,
}

/// Metadata for an installed .NET runtime (`ICLRRuntimeInfo`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClrRuntimeInfo {
    pub version: String,
    pub flavor: ClrFlavor,
    pub install_directory: String,
    pub clr_dll: String,
    pub is_loadable: bool,
    pub is_loaded: bool,
    pub is_started: bool,
    pub build_flavor: String,
    pub startup_flags: u32,
}

/// COM object returned by `CLRCreateInstance`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClrInstanceKind {
    MetaHost,
    RuntimeHost,
    CorRuntimeHost,
}

/// Result of `CorBindToRuntimeEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClrRuntimeBinding {
    pub version: String,
    pub build_flavor: String,
    pub startup_flags: u32,
    pub clr_dll_path: String,
    pub default_domain_id: u32,
}

/// Managed `AppDomain` instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppDomain {
    pub id: u32,
    pub friendly_name: String,
    pub base_directory: String,
    pub is_default: bool,
    pub unloaded: bool,
    pub loaded_assemblies: Vec<AssemblyName>,
}

/// AppDomain lifecycle manager hosted by `ClrHost`.
#[derive(Debug, Clone)]
pub struct AppDomainManager {
    domains: BTreeMap<u32, AppDomain>,
    next_id: u32,
}

impl Default for AppDomainManager {
    fn default() -> Self {
        Self::new()
    }
}

impl AppDomainManager {
    pub fn new() -> Self {
        let mut domains = BTreeMap::new();
        domains.insert(
            1,
            AppDomain {
                id: 1,
                friendly_name: "DefaultDomain".to_string(),
                base_directory: "C:\\Users\\vida\\".to_string(),
                is_default: true,
                unloaded: false,
                loaded_assemblies: Vec::new(),
            },
        );
        Self {
            domains,
            next_id: 2,
        }
    }

    pub fn default_domain(&self) -> &AppDomain {
        self.domains.get(&1).expect("default AppDomain always exists")
    }

    pub fn create_domain(
        &mut self,
        friendly_name: impl Into<String>,
        base_directory: impl Into<String>,
    ) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        self.domains.insert(
            id,
            AppDomain {
                id,
                friendly_name: friendly_name.into(),
                base_directory: base_directory.into(),
                is_default: false,
                unloaded: false,
                loaded_assemblies: Vec::new(),
            },
        );
        id
    }

    pub fn get_domain(&self, id: u32) -> Option<&AppDomain> {
        self.domains.get(&id).filter(|d| !d.unloaded)
    }

    pub fn unload_domain(&mut self, id: u32) -> Result<(), ClrError> {
        let dom = self
            .domains
            .get_mut(&id)
            .ok_or_else(|| ClrError::AppDomainError(format!("AppDomain {id} not found")))?;
        if dom.is_default {
            return Err(ClrError::AppDomainError(
                "cannot unload the default AppDomain".to_string(),
            ));
        }
        if dom.unloaded {
            return Err(ClrError::AppDomainError(format!(
                "AppDomain {id} is already unloaded"
            )));
        }
        dom.unloaded = true;
        dom.loaded_assemblies.clear();
        Ok(())
    }

    pub fn load_assembly(&mut self, domain_id: u32, assembly: AssemblyName) -> Result<(), ClrError> {
        let dom = self
            .domains
            .get_mut(&domain_id)
            .filter(|d| !d.unloaded)
            .ok_or_else(|| ClrError::AppDomainError(format!("AppDomain {domain_id} not active")))?;
        if !dom
            .loaded_assemblies
            .iter()
            .any(|a| a.full_name().eq_ignore_ascii_case(&assembly.full_name()))
        {
            dom.loaded_assemblies.push(assembly);
        }
        Ok(())
    }

    pub fn active_domains(&self) -> Vec<&AppDomain> {
        self.domains.values().filter(|d| !d.unloaded).collect()
    }
}

/// `mscoree.dll` CLR Host implementation.
#[derive(Debug, Clone)]
pub struct ClrHost {
    runtimes: Vec<ClrRuntimeInfo>,
    pub app_domains: AppDomainManager,
    pub gac: GacCache,
    pub active_runtime: Option<String>,
}

impl Default for ClrHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ClrHost {
    pub fn new() -> Self {
        Self {
            runtimes: vec![
                ClrRuntimeInfo {
                    version: "v2.0.50727".to_string(),
                    flavor: ClrFlavor::NetFramework2,
                    install_directory: "C:\\Windows\\Microsoft.NET\\Framework64\\v2.0.50727\\"
                        .to_string(),
                    clr_dll: "mscorwks.dll".to_string(),
                    is_loadable: true,
                    is_loaded: false,
                    is_started: false,
                    build_flavor: "wks".to_string(),
                    startup_flags: 0,
                },
                ClrRuntimeInfo {
                    version: "v4.0.30319".to_string(),
                    flavor: ClrFlavor::NetFramework4,
                    install_directory: "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\"
                        .to_string(),
                    clr_dll: "clr.dll".to_string(),
                    is_loadable: true,
                    is_loaded: false,
                    is_started: false,
                    build_flavor: "wks".to_string(),
                    startup_flags: 0,
                },
                ClrRuntimeInfo {
                    version: ".NET 8.0".to_string(),
                    flavor: ClrFlavor::DotNetCore,
                    install_directory:
                        "C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App\\8.0.11\\"
                            .to_string(),
                    clr_dll: "coreclr.dll".to_string(),
                    is_loadable: true,
                    is_loaded: false,
                    is_started: false,
                    build_flavor: "wks".to_string(),
                    startup_flags: 0,
                },
            ],
            app_domains: AppDomainManager::new(),
            gac: GacCache::new(),
            active_runtime: None,
        }
    }

    /// `mscoree!CLRCreateInstance(rclsid, riid, ppInterface)`.
    pub fn clr_create_instance(
        &self,
        clsid: &Guid,
        iid: &Guid,
    ) -> Result<ClrInstanceKind, ClrError> {
        if *clsid == CLSID_CLR_META_HOST {
            if *iid == IID_ICLR_META_HOST {
                return Ok(ClrInstanceKind::MetaHost);
            }
            return Err(ClrError::NoInterface(*iid));
        }
        if *clsid == CLSID_CLR_RUNTIME_HOST {
            if *iid == IID_ICLR_RUNTIME_HOST {
                return Ok(ClrInstanceKind::RuntimeHost);
            }
            return Err(ClrError::NoInterface(*iid));
        }
        if *clsid == CLSID_COR_RUNTIME_HOST {
            if *iid == IID_ICOR_RUNTIME_HOST {
                return Ok(ClrInstanceKind::CorRuntimeHost);
            }
            return Err(ClrError::NoInterface(*iid));
        }
        Err(ClrError::ClassNotAvailable(*clsid))
    }

    /// `ICLRMetaHost::EnumerateInstalledRuntimes`.
    pub fn enumerate_installed_runtimes(&self) -> &[ClrRuntimeInfo] {
        &self.runtimes
    }

    /// `ICLRMetaHost::GetRuntime`.
    pub fn get_runtime(&self, version: &str) -> Result<&ClrRuntimeInfo, ClrError> {
        self.runtimes
            .iter()
            .find(|r| r.version.eq_ignore_ascii_case(version))
            .ok_or_else(|| ClrError::RuntimeNotFound(version.to_string()))
    }

    /// `mscoree!CorBindToRuntimeEx(pwszVersion, pwszBuildFlavor, startupFlags, ...)`.
    /// When `version` is `None`, binds `v4.0.30319` (latest installed .NET Framework CLR).
    pub fn cor_bind_to_runtime_ex(
        &mut self,
        version: Option<&str>,
        build_flavor: Option<&str>,
        startup_flags: u32,
    ) -> Result<ClrRuntimeBinding, ClrError> {
        let target_ver = version.unwrap_or("v4.0.30319");
        let flavor = build_flavor.unwrap_or("wks");
        if !flavor.eq_ignore_ascii_case("wks") && !flavor.eq_ignore_ascii_case("svr") {
            return Err(ClrError::InvalidBuildFlavor(flavor.to_string()));
        }

        let rt = self
            .runtimes
            .iter_mut()
            .find(|r| r.version.eq_ignore_ascii_case(target_ver))
            .ok_or_else(|| ClrError::RuntimeNotFound(target_ver.to_string()))?;

        rt.is_loaded = true;
        rt.is_started = true;
        rt.build_flavor = flavor.to_ascii_lowercase();
        rt.startup_flags = startup_flags;

        let bound_version = rt.version.clone();
        let clr_dll_path = format!("{}{}", rt.install_directory, rt.clr_dll);
        self.active_runtime = Some(bound_version.clone());

        Ok(ClrRuntimeBinding {
            version: bound_version,
            build_flavor: flavor.to_ascii_lowercase(),
            startup_flags,
            clr_dll_path,
            default_domain_id: self.app_domains.default_domain().id,
        })
    }

    /// Look up an assembly in the GAC by strong name and load it into `domain_id`.
    pub fn load_gac_assembly_into_domain(
        &mut self,
        domain_id: u32,
        strong_name: &str,
    ) -> Result<GacEntry, ClrError> {
        let entry = self.gac.lookup_str(strong_name)?.clone();
        self.app_domains
            .load_assembly(domain_id, entry.assembly_name.clone())?;
        Ok(entry)
    }
}

// ============================================================================
// ECMA-335 CLI Header and Metadata Parser
// ============================================================================

/// `IMAGE_COR20_HEADER::Flags` constants (ECMA-335 II.25.3.3.1).
pub const COMIMAGE_FLAGS_ILONLY: u32 = 0x0000_0001;
pub const COMIMAGE_FLAGS_32BITREQUIRED: u32 = 0x0000_0002;
pub const COMIMAGE_FLAGS_IL_LIBRARY: u32 = 0x0000_0004;
pub const COMIMAGE_FLAGS_STRONGNAMESIGNED: u32 = 0x0000_0008;
pub const COMIMAGE_FLAGS_NATIVE_ENTRYPOINT: u32 = 0x0000_0010;
pub const COMIMAGE_FLAGS_TRACKDEBUGDATA: u32 = 0x0001_0000;
pub const COMIMAGE_FLAGS_32BITPREFERRED: u32 = 0x0002_0000;

/// Little-endian signature `"BSJB"` (`0x424A5342`) starting an ECMA-335 metadata root.
pub const METADATA_ROOT_SIGNATURE: u32 = 0x424A_5342;

/// Fixed byte size of `IMAGE_COR20_HEADER`.
pub const IMAGE_COR20_HEADER_SIZE: usize = 72;

/// Error returned by `CliMetadataParser`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliParseError {
    Truncated { expected: usize, actual: usize },
    InvalidHeaderSize(u32),
    InvalidSignature { expected: u32, actual: u32 },
    InvalidUtf8,
    InvalidOffset(String),
    InvalidPe(String),
}

impl fmt::Display for CliParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CliParseError::Truncated { expected, actual } => {
                write!(f, "truncated CLI data: expected at least {expected} bytes, got {actual}")
            }
            CliParseError::InvalidHeaderSize(sz) => {
                write!(f, "invalid IMAGE_COR20_HEADER cb: {sz} (expected >= 72)")
            }
            CliParseError::InvalidSignature { expected, actual } => {
                write!(
                    f,
                    "invalid CLI signature: expected 0x{expected:08X}, got 0x{actual:08X}"
                )
            }
            CliParseError::InvalidUtf8 => write!(f, "invalid UTF-8 in CLI metadata"),
            CliParseError::InvalidOffset(m) => write!(f, "invalid CLI offset: {m}"),
            CliParseError::InvalidPe(m) => write!(f, "invalid PE CLI image: {m}"),
        }
    }
}

impl std::error::Error for CliParseError {}

/// PE `IMAGE_DATA_DIRECTORY` (8 bytes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImageDataDirectory {
    pub virtual_address: u32,
    pub size: u32,
}

/// ECMA-335 `IMAGE_COR20_HEADER` (72 bytes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageCor20Header {
    pub cb: u32,
    pub major_runtime_version: u16,
    pub minor_runtime_version: u16,
    pub meta_data: ImageDataDirectory,
    pub flags: u32,
    pub entry_point_token_or_rva: u32,
    pub resources: ImageDataDirectory,
    pub strong_name_signature: ImageDataDirectory,
    pub code_manager_table: ImageDataDirectory,
    pub vtable_fixups: ImageDataDirectory,
    pub export_address_table_jumps: ImageDataDirectory,
    pub managed_native_header: ImageDataDirectory,
}

impl ImageCor20Header {
    pub fn is_il_only(&self) -> bool {
        (self.flags & COMIMAGE_FLAGS_ILONLY) != 0
    }

    pub fn is_32bit_required(&self) -> bool {
        (self.flags & COMIMAGE_FLAGS_32BITREQUIRED) != 0
    }

    pub fn is_strong_name_signed(&self) -> bool {
        (self.flags & COMIMAGE_FLAGS_STRONGNAMESIGNED) != 0
    }

    pub fn has_native_entry_point(&self) -> bool {
        (self.flags & COMIMAGE_FLAGS_NATIVE_ENTRYPOINT) != 0
    }

    pub fn is_32bit_preferred(&self) -> bool {
        (self.flags & COMIMAGE_FLAGS_32BITPREFERRED) != 0
    }

    /// Serialize this header to its 72-byte little-endian binary layout.
    pub fn to_bytes(&self) -> [u8; IMAGE_COR20_HEADER_SIZE] {
        let mut buf = [0u8; IMAGE_COR20_HEADER_SIZE];
        let write_u32 = |b: &mut [u8], off: usize, v: u32| {
            b[off..off + 4].copy_from_slice(&v.to_le_bytes());
        };
        let write_u16 = |b: &mut [u8], off: usize, v: u16| {
            b[off..off + 2].copy_from_slice(&v.to_le_bytes());
        };
        let write_dir = |b: &mut [u8], off: usize, d: ImageDataDirectory| {
            write_u32(b, off, d.virtual_address);
            write_u32(b, off + 4, d.size);
        };

        write_u32(&mut buf, 0, self.cb);
        write_u16(&mut buf, 4, self.major_runtime_version);
        write_u16(&mut buf, 6, self.minor_runtime_version);
        write_dir(&mut buf, 8, self.meta_data);
        write_u32(&mut buf, 16, self.flags);
        write_u32(&mut buf, 20, self.entry_point_token_or_rva);
        write_dir(&mut buf, 24, self.resources);
        write_dir(&mut buf, 32, self.strong_name_signature);
        write_dir(&mut buf, 40, self.code_manager_table);
        write_dir(&mut buf, 48, self.vtable_fixups);
        write_dir(&mut buf, 56, self.export_address_table_jumps);
        write_dir(&mut buf, 64, self.managed_native_header);
        buf
    }
}

/// ECMA-335 metadata stream directory entry (II.24.2.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliStreamHeader {
    pub offset: u32,
    pub size: u32,
    pub name: String,
}

/// ECMA-335 `BSJB` metadata root header (II.24.2.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliMetadataRoot {
    pub signature: u32,
    pub major_version: u16,
    pub minor_version: u16,
    pub reserved: u32,
    pub version_string: String,
    pub flags: u16,
    pub streams: Vec<CliStreamHeader>,
}

impl CliMetadataRoot {
    pub fn find_stream(&self, name: &str) -> Option<&CliStreamHeader> {
        self.streams.iter().find(|s| s.name == name)
    }

    /// Return the byte slice inside `metadata_bytes` for the named stream (e.g. `#Strings`).
    pub fn stream_slice<'a>(&self, metadata_bytes: &'a [u8], name: &str) -> Option<&'a [u8]> {
        let hdr = self.find_stream(name)?;
        let start = hdr.offset as usize;
        let end = start.checked_add(hdr.size as usize)?;
        metadata_bytes.get(start..end)
    }
}

/// Parsed `#~` / `#-` metadata tables stream header (ECMA-335 II.24.2.6).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliTablesHeader {
    pub reserved: u32,
    pub major_version: u8,
    pub minor_version: u8,
    pub heap_sizes: u8,
    pub reserved2: u8,
    pub valid_tables_mask: u64,
    pub sorted_tables_mask: u64,
    /// `(table_id, row_count)` for every set bit in `valid_tables_mask`.
    pub row_counts: Vec<(u8, u32)>,
}

impl CliTablesHeader {
    pub fn row_count(&self, table_id: u8) -> u32 {
        self.row_counts
            .iter()
            .find(|(id, _)| *id == table_id)
            .map(|(_, c)| *c)
            .unwrap_or(0)
    }

    pub fn string_index_is_wide(&self) -> bool {
        (self.heap_sizes & 0x01) != 0
    }

    pub fn guid_index_is_wide(&self) -> bool {
        (self.heap_sizes & 0x02) != 0
    }

    pub fn blob_index_is_wide(&self) -> bool {
        (self.heap_sizes & 0x04) != 0
    }
}

/// Combined result of parsing a PE image's CLR header and `BSJB` metadata root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCliImage {
    pub cor20: ImageCor20Header,
    pub metadata_root: CliMetadataRoot,
    pub metadata_file_offset: usize,
}

/// Stateless ECMA-335 CLI header, `BSJB` metadata root, and heap parser.
pub struct CliMetadataParser;

impl CliMetadataParser {
    /// Parse a 72-byte `IMAGE_COR20_HEADER`.
    pub fn parse_cor20_header(bytes: &[u8]) -> Result<ImageCor20Header, CliParseError> {
        if bytes.len() < IMAGE_COR20_HEADER_SIZE {
            return Err(CliParseError::Truncated {
                expected: IMAGE_COR20_HEADER_SIZE,
                actual: bytes.len(),
            });
        }
        let cb = read_u32(bytes, 0)?;
        if cb < IMAGE_COR20_HEADER_SIZE as u32 {
            return Err(CliParseError::InvalidHeaderSize(cb));
        }

        let read_dir = |off: usize| -> Result<ImageDataDirectory, CliParseError> {
            Ok(ImageDataDirectory {
                virtual_address: read_u32(bytes, off)?,
                size: read_u32(bytes, off + 4)?,
            })
        };

        Ok(ImageCor20Header {
            cb,
            major_runtime_version: read_u16(bytes, 4)?,
            minor_runtime_version: read_u16(bytes, 6)?,
            meta_data: read_dir(8)?,
            flags: read_u32(bytes, 16)?,
            entry_point_token_or_rva: read_u32(bytes, 20)?,
            resources: read_dir(24)?,
            strong_name_signature: read_dir(32)?,
            code_manager_table: read_dir(40)?,
            vtable_fixups: read_dir(48)?,
            export_address_table_jumps: read_dir(56)?,
            managed_native_header: read_dir(64)?,
        })
    }

    /// Parse an ECMA-335 `BSJB` metadata root and its stream directory headers
    /// (`#~`, `#Strings`, `#Blob`, `#GUID`, `#US`, etc.).
    pub fn parse_metadata_root(bytes: &[u8]) -> Result<CliMetadataRoot, CliParseError> {
        if bytes.len() < 16 {
            return Err(CliParseError::Truncated {
                expected: 16,
                actual: bytes.len(),
            });
        }

        let signature = read_u32(bytes, 0)?;
        if signature != METADATA_ROOT_SIGNATURE {
            return Err(CliParseError::InvalidSignature {
                expected: METADATA_ROOT_SIGNATURE,
                actual: signature,
            });
        }

        let major_version = read_u16(bytes, 4)?;
        let minor_version = read_u16(bytes, 6)?;
        let reserved = read_u32(bytes, 8)?;
        let version_len = read_u32(bytes, 12)? as usize;

        let version_end = 16usize
            .checked_add(version_len)
            .ok_or_else(|| CliParseError::InvalidOffset("version length overflow".to_string()))?;
        if version_end + 4 > bytes.len() {
            return Err(CliParseError::Truncated {
                expected: version_end + 4,
                actual: bytes.len(),
            });
        }

        let raw_ver = &bytes[16..version_end];
        let trimmed_ver = match raw_ver.iter().position(|&b| b == 0) {
            Some(nul) => &raw_ver[..nul],
            None => raw_ver,
        };
        let version_string =
            std::str::from_utf8(trimmed_ver).map_err(|_| CliParseError::InvalidUtf8)?.to_string();

        // Version string field is already padded to a 4-byte boundary in ECMA-335,
        // but round up defensively if a producer wrote an unpadded length.
        let mut cursor = align4(version_end);
        let flags = read_u16(bytes, cursor)?;
        cursor += 2;
        let stream_count = read_u16(bytes, cursor)? as usize;
        cursor += 2;

        let mut streams = Vec::with_capacity(stream_count);
        for _ in 0..stream_count {
            if cursor + 8 > bytes.len() {
                return Err(CliParseError::Truncated {
                    expected: cursor + 8,
                    actual: bytes.len(),
                });
            }
            let offset = read_u32(bytes, cursor)?;
            let size = read_u32(bytes, cursor + 4)?;
            cursor += 8;

            // Stream name is NUL-terminated ASCII (max 32 chars) padded to 4-byte boundary.
            let name_start = cursor;
            let mut nul_pos = None;
            while cursor < bytes.len() && cursor - name_start < 32 {
                if bytes[cursor] == 0 {
                    nul_pos = Some(cursor);
                    cursor += 1;
                    break;
                }
                cursor += 1;
            }
            let name_end = nul_pos.ok_or_else(|| {
                CliParseError::InvalidOffset("unterminated CLI stream name".to_string())
            })?;
            let name = std::str::from_utf8(&bytes[name_start..name_end])
                .map_err(|_| CliParseError::InvalidUtf8)?
                .to_string();

            // Pad to next 4-byte boundary relative to the stream name start.
            let name_field_len = align4(cursor - name_start);
            cursor = name_start + name_field_len;

            streams.push(CliStreamHeader { offset, size, name });
        }

        Ok(CliMetadataRoot {
            signature,
            major_version,
            minor_version,
            reserved,
            version_string,
            flags,
            streams,
        })
    }

    /// Parse the `#~` (compressed tables) stream header.
    pub fn parse_tables_stream_header(stream: &[u8]) -> Result<CliTablesHeader, CliParseError> {
        if stream.len() < 24 {
            return Err(CliParseError::Truncated {
                expected: 24,
                actual: stream.len(),
            });
        }
        let reserved = read_u32(stream, 0)?;
        let major_version = stream[4];
        let minor_version = stream[5];
        let heap_sizes = stream[6];
        let reserved2 = stream[7];
        let valid_tables_mask = read_u64(stream, 8)?;
        let sorted_tables_mask = read_u64(stream, 16)?;

        let mut cursor = 24usize;
        let mut row_counts = Vec::new();
        for table_id in 0u8..64u8 {
            if ((valid_tables_mask >> table_id) & 1) != 0 {
                let rows = read_u32(stream, cursor)?;
                cursor += 4;
                row_counts.push((table_id, rows));
            }
        }

        Ok(CliTablesHeader {
            reserved,
            major_version,
            minor_version,
            heap_sizes,
            reserved2,
            valid_tables_mask,
            sorted_tables_mask,
            row_counts,
        })
    }

    /// Read a NUL-terminated UTF-8 string from the `#Strings` heap at byte `index`.
    pub fn read_strings_heap_entry<'a>(
        strings_stream: &'a [u8],
        index: u32,
    ) -> Result<&'a str, CliParseError> {
        let start = index as usize;
        if start >= strings_stream.len() {
            return Err(CliParseError::InvalidOffset(format!(
                "#Strings index {index} out of range ({})",
                strings_stream.len()
            )));
        }
        let rest = &strings_stream[start..];
        let end = rest
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| CliParseError::InvalidOffset("unterminated #Strings entry".into()))?;
        std::str::from_utf8(&rest[..end]).map_err(|_| CliParseError::InvalidUtf8)
    }

    /// Read a 1-based 16-byte GUID from the `#GUID` heap.
    pub fn read_guid_heap_entry(guid_stream: &[u8], one_based_index: u32) -> Result<Guid, CliParseError> {
        if one_based_index == 0 {
            return Err(CliParseError::InvalidOffset(
                "#GUID index is 1-based; 0 is null".to_string(),
            ));
        }
        let start = (one_based_index as usize - 1) * 16;
        if start + 16 > guid_stream.len() {
            return Err(CliParseError::Truncated {
                expected: start + 16,
                actual: guid_stream.len(),
            });
        }
        let mut raw = [0u8; 16];
        raw.copy_from_slice(&guid_stream[start..start + 16]);
        Ok(Guid::from_le_bytes(&raw))
    }

    /// Read a length-prefixed entry from the `#Blob` heap at byte `index`.
    pub fn read_blob_heap_entry<'a>(
        blob_stream: &'a [u8],
        index: u32,
    ) -> Result<&'a [u8], CliParseError> {
        let start = index as usize;
        let (len, consumed) = decode_compressed_uint(blob_stream, start)?;
        let data_start = start + consumed;
        let data_end = data_start
            .checked_add(len as usize)
            .ok_or_else(|| CliParseError::InvalidOffset("blob length overflow".into()))?;
        if data_end > blob_stream.len() {
            return Err(CliParseError::Truncated {
                expected: data_end,
                actual: blob_stream.len(),
            });
        }
        Ok(&blob_stream[data_start..data_end])
    }

    /// Read a UTF-16LE user string from the `#US` heap at byte `index`.
    pub fn read_us_heap_entry(us_stream: &[u8], index: u32) -> Result<String, CliParseError> {
        let raw = Self::read_blob_heap_entry(us_stream, index)?;
        // ECMA-335 #US entries end with a 1-byte terminal flag after the UTF-16LE code units.
        let utf16_bytes = if raw.len() % 2 == 1 {
            &raw[..raw.len() - 1]
        } else {
            raw
        };
        let mut units = Vec::with_capacity(utf16_bytes.len() / 2);
        for chunk in utf16_bytes.chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        Ok(String::from_utf16_lossy(&units))
    }

    /// Parse a PE32 or PE32+ image's `IMAGE_DIRECTORY_ENTRY_COM_DESCRIPTOR` (index 14),
    /// resolving RVAs through the PE section table to return both `ImageCor20Header`
    /// and `CliMetadataRoot`.
    pub fn parse_pe_cli_metadata(pe: &[u8]) -> Result<ParsedCliImage, CliParseError> {
        if pe.len() < 0x40 || &pe[0..2] != b"MZ" {
            return Err(CliParseError::InvalidPe("missing MZ DOS header".to_string()));
        }
        let pe_off = read_u32(pe, 0x3C)? as usize;
        if pe_off + 24 > pe.len() || &pe[pe_off..pe_off + 4] != b"PE\0\0" {
            return Err(CliParseError::InvalidPe("missing PE\\0\\0 signature".to_string()));
        }
        let num_sections = read_u16(pe, pe_off + 6)? as usize;
        let opt_size = read_u16(pe, pe_off + 20)? as usize;
        let opt_off = pe_off + 24;
        if opt_off + opt_size > pe.len() {
            return Err(CliParseError::InvalidPe("optional header exceeds file".to_string()));
        }

        let magic = read_u16(pe, opt_off)?;
        let data_dir_off = match magic {
            0x010B => opt_off + 96,  // PE32
            0x020B => opt_off + 112, // PE32+
            other => {
                return Err(CliParseError::InvalidPe(format!(
                    "unknown PE optional header magic 0x{other:04X}"
                )));
            }
        };
        // DataDirectory[14] is COM / CLR Runtime Header.
        let clr_dir_off = data_dir_off + 14 * 8;
        if clr_dir_off + 8 > opt_off + opt_size {
            return Err(CliParseError::InvalidPe(
                "PE optional header has no CLR DataDirectory[14]".to_string(),
            ));
        }
        let cor20_rva = read_u32(pe, clr_dir_off)?;
        let cor20_size = read_u32(pe, clr_dir_off + 4)?;
        if cor20_rva == 0 || cor20_size < IMAGE_COR20_HEADER_SIZE as u32 {
            return Err(CliParseError::InvalidPe(
                "PE image is not a managed .NET assembly".to_string(),
            ));
        }

        let sections_off = opt_off + opt_size;
        let rva_to_off = |rva: u32| -> Option<usize> {
            for s in 0..num_sections {
                let sh = sections_off + s * 40;
                if sh + 40 > pe.len() {
                    break;
                }
                let v_size = read_u32(pe, sh + 8).ok()?;
                let v_addr = read_u32(pe, sh + 12).ok()?;
                let raw_size = read_u32(pe, sh + 16).ok()?;
                let raw_ptr = read_u32(pe, sh + 20).ok()?;
                let span = v_size.max(raw_size);
                if rva >= v_addr && rva < v_addr.saturating_add(span) {
                    return Some((raw_ptr + (rva - v_addr)) as usize);
                }
            }
            None
        };

        let cor20_off = rva_to_off(cor20_rva).ok_or_else(|| {
            CliParseError::InvalidOffset(format!("cannot map COR20 RVA 0x{cor20_rva:08X}"))
        })?;
        let cor20 = Self::parse_cor20_header(&pe[cor20_off..])?;

        let md_off = rva_to_off(cor20.meta_data.virtual_address).ok_or_else(|| {
            CliParseError::InvalidOffset(format!(
                "cannot map metadata RVA 0x{:08X}",
                cor20.meta_data.virtual_address
            ))
        })?;
        let md_end = md_off
            .checked_add(cor20.meta_data.size as usize)
            .ok_or_else(|| CliParseError::InvalidOffset("metadata size overflow".to_string()))?;
        if md_end > pe.len() {
            return Err(CliParseError::Truncated {
                expected: md_end,
                actual: pe.len(),
            });
        }
        let metadata_root = Self::parse_metadata_root(&pe[md_off..md_end])?;

        Ok(ParsedCliImage {
            cor20,
            metadata_root,
            metadata_file_offset: md_off,
        })
    }

    /// Build a valid `BSJB` metadata root buffer containing the supplied `(name, data)` streams.
    pub fn build_metadata_root(version_string: &str, streams: &[(&str, &[u8])]) -> Vec<u8> {
        let mut ver_bytes = version_string.as_bytes().to_vec();
        ver_bytes.push(0);
        while ver_bytes.len() % 4 != 0 {
            ver_bytes.push(0);
        }

        // Compute header size so we know stream offsets upfront.
        let mut header_size = 16 + ver_bytes.len() + 4;
        for (name, _) in streams {
            let name_len = align4(name.len() + 1);
            header_size += 8 + name_len;
        }

        let mut out = Vec::new();
        out.extend_from_slice(&METADATA_ROOT_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes()); // major
        out.extend_from_slice(&1u16.to_le_bytes()); // minor
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved
        out.extend_from_slice(&(ver_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&ver_bytes);
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&(streams.len() as u16).to_le_bytes());

        let mut data_offset = header_size as u32;
        for (name, data) in streams {
            out.extend_from_slice(&data_offset.to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.push(0);
            while out.len() % 4 != 0 {
                out.push(0);
            }
            data_offset += align4(data.len()) as u32;
        }

        for (_, data) in streams {
            out.extend_from_slice(data);
            while out.len() % 4 != 0 {
                out.push(0);
            }
        }
        out
    }
}

fn align4(n: usize) -> usize {
    (n + 3) & !3
}

fn read_u16(bytes: &[u8], off: usize) -> Result<u16, CliParseError> {
    if off + 2 > bytes.len() {
        return Err(CliParseError::Truncated {
            expected: off + 2,
            actual: bytes.len(),
        });
    }
    Ok(u16::from_le_bytes([bytes[off], bytes[off + 1]]))
}

fn read_u32(bytes: &[u8], off: usize) -> Result<u32, CliParseError> {
    if off + 4 > bytes.len() {
        return Err(CliParseError::Truncated {
            expected: off + 4,
            actual: bytes.len(),
        });
    }
    Ok(u32::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
    ]))
}

fn read_u64(bytes: &[u8], off: usize) -> Result<u64, CliParseError> {
    if off + 8 > bytes.len() {
        return Err(CliParseError::Truncated {
            expected: off + 8,
            actual: bytes.len(),
        });
    }
    Ok(u64::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
        bytes[off + 4],
        bytes[off + 5],
        bytes[off + 6],
        bytes[off + 7],
    ]))
}

fn decode_compressed_uint(bytes: &[u8], off: usize) -> Result<(u32, usize), CliParseError> {
    if off >= bytes.len() {
        return Err(CliParseError::Truncated {
            expected: off + 1,
            actual: bytes.len(),
        });
    }
    let b0 = bytes[off];
    if (b0 & 0x80) == 0 {
        Ok((b0 as u32, 1))
    } else if (b0 & 0xC0) == 0x80 {
        if off + 2 > bytes.len() {
            return Err(CliParseError::Truncated {
                expected: off + 2,
                actual: bytes.len(),
            });
        }
        let val = (((b0 & 0x3F) as u32) << 8) | (bytes[off + 1] as u32);
        Ok((val, 2))
    } else if (b0 & 0xE0) == 0xC0 {
        if off + 4 > bytes.len() {
            return Err(CliParseError::Truncated {
                expected: off + 4,
                actual: bytes.len(),
            });
        }
        let val = (((b0 & 0x1F) as u32) << 24)
            | ((bytes[off + 1] as u32) << 16)
            | ((bytes[off + 2] as u32) << 8)
            | (bytes[off + 3] as u32);
        Ok((val, 4))
    } else {
        Err(CliParseError::InvalidOffset(
            "invalid ECMA-335 compressed uint prefix".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clr_host_meta_host_bind_appdomains_and_gac() {
        let mut host = ClrHost::new();

        let inst = host
            .clr_create_instance(&CLSID_CLR_META_HOST, &IID_ICLR_META_HOST)
            .unwrap();
        assert_eq!(inst, ClrInstanceKind::MetaHost);
        assert_eq!(
            host.clr_create_instance(&CLSID_CLR_META_HOST, &IID_ICLR_RUNTIME_HOST)
                .unwrap_err()
                .hresult(),
            E_NOINTERFACE
        );

        let versions: Vec<&str> = host
            .enumerate_installed_runtimes()
            .iter()
            .map(|r| r.version.as_str())
            .collect();
        assert_eq!(versions, vec!["v2.0.50727", "v4.0.30319", ".NET 8.0"]);

        let binding = host
            .cor_bind_to_runtime_ex(Some("v4.0.30319"), Some("wks"), 0x1)
            .unwrap();
        assert_eq!(binding.version, "v4.0.30319");
        assert!(binding.clr_dll_path.ends_with("clr.dll"));
        assert!(host.get_runtime("v4.0.30319").unwrap().is_started);

        let dom2 = host
            .app_domains
            .create_domain("PluginDomain", "C:\\Plugins\\");
        let gac_entry = host
            .load_gac_assembly_into_domain(
                dom2,
                "System.Core, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089",
            )
            .unwrap();
        assert!(gac_entry.path.contains("System.Core.dll"));
        assert_eq!(
            host.app_domains.get_domain(dom2).unwrap().loaded_assemblies.len(),
            1
        );

        assert!(host.app_domains.unload_domain(1).is_err());
        host.app_domains.unload_domain(dom2).unwrap();
        assert!(host.app_domains.get_domain(dom2).is_none());
    }

    #[test]
    fn cor20_header_and_bsjb_metadata_streams_roundtrip() {
        let hdr = ImageCor20Header {
            cb: 72,
            major_runtime_version: 2,
            minor_runtime_version: 5,
            meta_data: ImageDataDirectory {
                virtual_address: 0x2080,
                size: 0x400,
            },
            flags: COMIMAGE_FLAGS_ILONLY | COMIMAGE_FLAGS_32BITREQUIRED | COMIMAGE_FLAGS_STRONGNAMESIGNED,
            entry_point_token_or_rva: 0x0600_0001,
            resources: ImageDataDirectory::default(),
            strong_name_signature: ImageDataDirectory {
                virtual_address: 0x2500,
                size: 128,
            },
            code_manager_table: ImageDataDirectory::default(),
            vtable_fixups: ImageDataDirectory::default(),
            export_address_table_jumps: ImageDataDirectory::default(),
            managed_native_header: ImageDataDirectory::default(),
        };

        let raw = hdr.to_bytes();
        let parsed = CliMetadataParser::parse_cor20_header(&raw).unwrap();
        assert_eq!(parsed, hdr);
        assert!(parsed.is_il_only());
        assert!(parsed.is_32bit_required());
        assert!(parsed.is_strong_name_signed());
        assert!(!parsed.has_native_entry_point());

        // Construct #~, #Strings, #Blob, #GUID, #US streams.
        let mut tables = vec![0u8; 24];
        tables[4] = 2; // major
        tables[5] = 0; // minor
        tables[6] = 0; // heap sizes
        // Valid mask: bit 0 (Module) and bit 2 (TypeDef).
        tables[8..16].copy_from_slice(&((1u64 << 0) | (1u64 << 2)).to_le_bytes());
        tables.extend_from_slice(&1u32.to_le_bytes()); // Module: 1 row
        tables.extend_from_slice(&3u32.to_le_bytes()); // TypeDef: 3 rows

        let strings = b"\0Program\0Main\0";
        let blob = [0x00u8, 0x03, 0xAA, 0xBB, 0xCC];
        let sample_guid = Guid::new(
            0x1122_3344,
            0x5566,
            0x7788,
            [0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x00],
        );
        let guid_heap = sample_guid.to_le_bytes();
        // #US entry at offset 1: length 5 ("Hi" in UTF-16LE + 0x00 terminal byte).
        let us_heap = [0x00u8, 0x05, b'H', 0, b'i', 0, 0x00];

        let md_bytes = CliMetadataParser::build_metadata_root(
            "v4.0.30319",
            &[
                ("#~", &tables),
                ("#Strings", strings),
                ("#Blob", &blob),
                ("#GUID", &guid_heap),
                ("#US", &us_heap),
            ],
        );

        let root = CliMetadataParser::parse_metadata_root(&md_bytes).unwrap();
        assert_eq!(root.signature, METADATA_ROOT_SIGNATURE);
        assert_eq!(root.version_string, "v4.0.30319");
        assert_eq!(root.streams.len(), 5);

        let t_slice = root.stream_slice(&md_bytes, "#~").unwrap();
        let t_hdr = CliMetadataParser::parse_tables_stream_header(t_slice).unwrap();
        assert_eq!(t_hdr.row_count(0), 1);
        assert_eq!(t_hdr.row_count(2), 3);

        let s_slice = root.stream_slice(&md_bytes, "#Strings").unwrap();
        assert_eq!(CliMetadataParser::read_strings_heap_entry(s_slice, 1).unwrap(), "Program");
        assert_eq!(CliMetadataParser::read_strings_heap_entry(s_slice, 9).unwrap(), "Main");

        let b_slice = root.stream_slice(&md_bytes, "#Blob").unwrap();
        assert_eq!(CliMetadataParser::read_blob_heap_entry(b_slice, 1).unwrap(), &[0xAA, 0xBB, 0xCC]);

        let g_slice = root.stream_slice(&md_bytes, "#GUID").unwrap();
        assert_eq!(CliMetadataParser::read_guid_heap_entry(g_slice, 1).unwrap(), sample_guid);

        let u_slice = root.stream_slice(&md_bytes, "#US").unwrap();
        assert_eq!(CliMetadataParser::read_us_heap_entry(u_slice, 1).unwrap(), "Hi");
    }
}
