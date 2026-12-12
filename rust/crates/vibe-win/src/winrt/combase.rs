//! `combase.dll` WinRT and COM+ Runtime.
//!
//! Implements immutable UTF-16LE `HString` manipulation, apartment
//! initialization (`RO_INIT_SINGLETHREADED` / `RO_INIT_MULTITHREADED`),
//! activation factory registration and lookup (`RoGetActivationFactory`,
//! `RoActivateInstance`), classic COM+ `CoCreateInstanceEx`, and the agile
//! reference table (`RoGetAgileReference`).

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fmt;

use super::{
    CO_E_NOTINITIALIZED, CO_S_NOTALLINTERFACES, E_INVALIDARG, E_NOINTERFACE, Guid, HResult,
    IID_IACTIVATION_FACTORY, IID_IAGILE_OBJECT, IID_IINSPECTABLE, IID_IUNKNOWN,
    REGDB_E_CLASSNOTREG, RPC_E_CHANGED_MODE, S_FALSE, S_OK,
};

/// Single-threaded apartment initialization flag (`RO_INIT_SINGLETHREADED`).
pub const RO_INIT_SINGLETHREADED: u32 = 0;
/// Multithreaded apartment initialization flag (`RO_INIT_MULTITHREADED`).
pub const RO_INIT_MULTITHREADED: u32 = 1;

/// `CLSCTX_INPROC_SERVER`
pub const CLSCTX_INPROC_SERVER: u32 = 0x1;
/// `CLSCTX_INPROC_HANDLER`
pub const CLSCTX_INPROC_HANDLER: u32 = 0x2;
/// `CLSCTX_LOCAL_SERVER`
pub const CLSCTX_LOCAL_SERVER: u32 = 0x4;
/// `CLSCTX_REMOTE_SERVER`
pub const CLSCTX_REMOTE_SERVER: u32 = 0x10;
/// `CLSCTX_ALL`
pub const CLSCTX_ALL: u32 =
    CLSCTX_INPROC_SERVER | CLSCTX_INPROC_HANDLER | CLSCTX_LOCAL_SERVER | CLSCTX_REMOTE_SERVER;

/// WinRT apartment initialization mode (`RO_INIT_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum RoInitType {
    SingleThreaded = RO_INIT_SINGLETHREADED,
    MultiThreaded = RO_INIT_MULTITHREADED,
}

impl RoInitType {
    pub const fn from_raw(value: u32) -> Option<Self> {
        match value {
            RO_INIT_SINGLETHREADED => Some(Self::SingleThreaded),
            RO_INIT_MULTITHREADED => Some(Self::MultiThreaded),
            _ => None,
        }
    }
}

/// WinRT `TrustLevel` enumeration for activatable classes and instances.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum TrustLevel {
    BaseTrust = 0,
    PartialTrust = 1,
    FullTrust = 2,
}

/// Immutable WinRT `HSTRING` backed by a NUL-terminated UTF-16LE buffer.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HString {
    /// UTF-16 code units with a guaranteed trailing `0u16` NUL terminator.
    buf: Vec<u16>,
}

impl Default for HString {
    fn default() -> Self {
        Self::empty()
    }
}

impl HString {
    /// Creates an empty `HString` (length 0, NUL-terminated).
    pub fn empty() -> Self {
        Self { buf: vec![0] }
    }

    /// Creates an `HString` from a slice of UTF-16 code units.
    pub fn from_utf16(units: &[u16]) -> Self {
        let mut buf = Vec::with_capacity(units.len() + 1);
        buf.extend_from_slice(units);
        buf.push(0);
        Self { buf }
    }

    /// Creates an `HString` from a Rust UTF-8 string slice.
    pub fn from_utf8(s: &str) -> Self {
        let mut buf: Vec<u16> = s.encode_utf16().collect();
        buf.push(0);
        Self { buf }
    }

    /// Decodes an `HString` from raw UTF-16LE bytes.
    /// Returns `Err(E_INVALIDARG)` if the byte slice has an odd length.
    pub fn from_utf16le_bytes(bytes: &[u8]) -> Result<Self, HResult> {
        if !bytes.len().is_multiple_of(2) {
            return Err(E_INVALIDARG);
        }
        let mut buf = Vec::with_capacity(bytes.len() / 2 + 1);
        for chunk in bytes.chunks_exact(2) {
            buf.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        buf.push(0);
        Ok(Self { buf })
    }

    /// Returns the number of UTF-16 code units (excluding the trailing NUL).
    #[inline]
    pub fn len(&self) -> usize {
        self.buf.len().saturating_sub(1)
    }

    /// Returns `true` if the string contains zero UTF-16 code units.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns the UTF-16 code units without the trailing NUL terminator.
    #[inline]
    pub fn as_utf16(&self) -> &[u16] {
        &self.buf[..self.len()]
    }

    /// Returns the NUL-terminated UTF-16 code unit buffer.
    #[inline]
    pub fn as_utf16_nul(&self) -> &[u16] {
        &self.buf
    }

    /// Encodes the string contents (excluding trailing NUL) as UTF-16LE bytes.
    pub fn to_utf16le_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.len() * 2);
        for &unit in self.as_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        out
    }

    /// Returns `true` if the string contains an embedded NUL code unit before
    /// the terminating NUL (`WindowsStringHasEmbeddedNull`).
    pub fn has_embedded_null(&self) -> bool {
        self.as_utf16().contains(&0)
    }

    /// Converts the UTF-16 contents to a Rust `String`, replacing invalid
    /// surrogate pairs with U+FFFD.
    pub fn to_string_lossy(&self) -> String {
        String::from_utf16_lossy(self.as_utf16())
    }
}

impl fmt::Display for HString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_string_lossy())
    }
}

/// `WindowsCreateString`: creates a new `HString` from UTF-16 code units.
pub fn windows_create_string(source: &[u16]) -> Result<HString, HResult> {
    if source.len() > u32::MAX as usize {
        return Err(E_INVALIDARG);
    }
    Ok(HString::from_utf16(source))
}

/// Convenience helper equivalent to `WindowsCreateString` from a UTF-8 `&str`.
pub fn windows_create_string_from_str(source: &str) -> Result<HString, HResult> {
    let units: Vec<u16> = source.encode_utf16().collect();
    windows_create_string(&units)
}

/// `WindowsDeleteString`: releases an `HString` handle (passing `None` or an
/// empty string is a valid no-op returning `S_OK`).
pub fn windows_delete_string(string: Option<HString>) -> HResult {
    drop(string);
    S_OK
}

/// `WindowsDuplicateString`: duplicates an existing `HString`.
pub fn windows_duplicate_string(string: &HString) -> Result<HString, HResult> {
    Ok(string.clone())
}

/// `WindowsGetStringRawBuffer`: returns the UTF-16 code units slice and its
/// length in UTF-16 code units (excluding the trailing NUL).
pub fn windows_get_string_raw_buffer(string: &HString) -> (&[u16], u32) {
    (string.as_utf16(), string.len() as u32)
}

/// Returns the NUL-terminated UTF-16 buffer along with the logical string length
/// (excluding the trailing NUL), matching the C raw pointer layout of
/// `WindowsGetStringRawBuffer`.
pub fn windows_get_string_raw_buffer_nul(string: &HString) -> (&[u16], u32) {
    (string.as_utf16_nul(), string.len() as u32)
}

/// `WindowsConcatString`: concatenates two `HString` values into a new `HString`.
pub fn windows_concat_string(s1: &HString, s2: &HString) -> Result<HString, HResult> {
    let total = s1
        .len()
        .checked_add(s2.len())
        .ok_or(E_INVALIDARG)?;
    if total > u32::MAX as usize {
        return Err(E_INVALIDARG);
    }
    let mut buf = Vec::with_capacity(total + 1);
    buf.extend_from_slice(s1.as_utf16());
    buf.extend_from_slice(s2.as_utf16());
    buf.push(0);
    Ok(HString { buf })
}

/// `WindowsCompareStringOrdinal`: compares two `HString` values by UTF-16 code
/// unit ordinal order, returning `-1`, `0`, or `1`.
pub fn windows_compare_string_ordinal(s1: &HString, s2: &HString) -> Result<i32, HResult> {
    let ord = match s1.as_utf16().cmp(s2.as_utf16()) {
        Ordering::Less => -1,
        Ordering::Equal => 0,
        Ordering::Greater => 1,
    };
    Ok(ord)
}

/// Cookie returned by `RoRegisterActivationFactories`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RoRegistrationCookie(pub u64);

/// Handle returned by `RoGetAgileReference`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AgileReferenceHandle(pub u64);

/// `AgileReferenceOptions` enum for `RoGetAgileReference`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum AgileReferenceOptions {
    Default = 0,
    DelayedMarshal = 1,
}

/// WinRT Activation Factory descriptor (`IActivationFactory`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivationFactory {
    pub class_id: String,
    pub default_iid: Guid,
    pub supported_iids: Vec<Guid>,
    pub trust_level: TrustLevel,
    pub is_agile: bool,
    pub cookie: u64,
}

impl ActivationFactory {
    pub fn new(class_id: impl Into<String>, default_iid: Guid, trust_level: TrustLevel) -> Self {
        Self {
            class_id: class_id.into(),
            default_iid,
            supported_iids: vec![IID_IUNKNOWN, IID_IINSPECTABLE, IID_IACTIVATION_FACTORY, default_iid],
            trust_level,
            is_agile: true,
            cookie: 0,
        }
    }

    pub fn supports_iid(&self, iid: Guid) -> bool {
        if iid == IID_IUNKNOWN || iid == IID_IINSPECTABLE || iid == IID_IACTIVATION_FACTORY {
            return true;
        }
        if self.is_agile && iid == IID_IAGILE_OBJECT {
            return true;
        }
        self.supported_iids.contains(&iid)
    }
}

/// Activated WinRT or COM object instance tracked by `CombaseRuntime`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivatedInstance {
    pub instance_id: u64,
    pub class_id: String,
    pub clsid: Option<Guid>,
    pub supported_iids: Vec<Guid>,
    pub trust_level: TrustLevel,
    pub is_agile: bool,
    pub ref_count: u32,
    pub properties: BTreeMap<String, String>,
}

impl ActivatedInstance {
    /// Checks whether the instance implements the requested COM / WinRT IID.
    pub fn query_interface(&self, iid: Guid) -> Result<u64, HResult> {
        if iid == IID_IUNKNOWN || iid == IID_IINSPECTABLE {
            return Ok(self.instance_id);
        }
        if self.is_agile && iid == IID_IAGILE_OBJECT {
            return Ok(self.instance_id);
        }
        if self.supported_iids.contains(&iid) {
            return Ok(self.instance_id);
        }
        Err(E_NOINTERFACE)
    }
}

/// Classic COM+ class registration entry for `CoCreateInstanceEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComClassEntry {
    pub clsid: Guid,
    pub class_name: String,
    pub supported_iids: Vec<Guid>,
    pub clsctx_mask: u32,
    pub is_agile: bool,
}

/// `MULTI_QI` element used by `CoCreateInstanceEx`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MultiQi {
    pub iid: Guid,
    pub instance_id: Option<u64>,
    pub hr: HResult,
}

impl MultiQi {
    pub const fn new(iid: Guid) -> Self {
        Self {
            iid,
            instance_id: None,
            hr: E_NOINTERFACE,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AgileReferenceEntry {
    instance_id: u64,
    iid: Guid,
    options: AgileReferenceOptions,
}

/// `combase.dll` WinRT and COM+ runtime state.
#[derive(Debug, Default)]
pub struct CombaseRuntime {
    apartment: Option<RoInitType>,
    init_count: u32,
    next_cookie: u64,
    next_instance_id: u64,
    next_agile_handle: u64,
    factories: BTreeMap<String, ActivationFactory>,
    com_classes: BTreeMap<Guid, ComClassEntry>,
    instances: BTreeMap<u64, ActivatedInstance>,
    agile_refs: BTreeMap<u64, AgileReferenceEntry>,
}

impl CombaseRuntime {
    /// Creates a new `CombaseRuntime` pre-seeded with core Windows 11 WinRT
    /// activation factories and COM classes.
    pub fn new() -> Self {
        let mut rt = Self {
            apartment: None,
            init_count: 0,
            next_cookie: 1,
            next_instance_id: 1,
            next_agile_handle: 1,
            factories: BTreeMap::new(),
            com_classes: BTreeMap::new(),
            instances: BTreeMap::new(),
            agile_refs: BTreeMap::new(),
        };
        rt.seed_builtin_classes();
        rt
    }

    fn seed_builtin_classes(&mut self) {
        let builtin_winrt: &[(&str, Guid, TrustLevel)] = &[
            // Windows.UI.Xaml.*
            (
                "Windows.UI.Xaml.Application",
                Guid::new(0x74B8_61A1, 0x7487, 0x46A9, [0x9A, 0x6E, 0xC7, 0x8B, 0x51, 0x27, 0x26, 0xC5]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Xaml.Window",
                Guid::new(0x3276_167D, 0xC9F6, 0x462D, [0x9D, 0xE2, 0xAE, 0x4C, 0x1F, 0xD8, 0xC2, 0xE5]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Xaml.Controls.Button",
                Guid::new(0x235A_1C31, 0x9C3D, 0x4A2B, [0x8B, 0x1E, 0x5F, 0x41, 0x79, 0x0A, 0x22, 0x11]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Xaml.Controls.TextBlock",
                Guid::new(0xAE2D_9271, 0x3B4A, 0x45FC, [0x84, 0x68, 0xF7, 0x94, 0x95, 0x48, 0xF4, 0xD5]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Xaml.Controls.Grid",
                Guid::new(0x95D5_3F40, 0x87B2, 0x4D7A, [0xB1, 0x89, 0x3B, 0x64, 0x6F, 0xA2, 0x77, 0x14]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Xaml.Controls.StackPanel",
                Guid::new(0xB4A9_73C6, 0x12A5, 0x4B88, [0x98, 0x3F, 0x91, 0xC2, 0x10, 0xD4, 0xE8, 0x01]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Xaml.Controls.Frame",
                Guid::new(0x7A09_89E2, 0x3890, 0x49AF, [0xA4, 0x48, 0x6D, 0x78, 0x19, 0x8B, 0xF1, 0x02]),
                TrustLevel::BaseTrust,
            ),
            // Windows.UI.Composition.*
            (
                "Windows.UI.Composition.Compositor",
                Guid::new(0xB403_CA50, 0x7F9C, 0x44F3, [0x95, 0xFA, 0x2B, 0x13, 0x31, 0x9F, 0x5C, 0x06]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Composition.ContainerVisual",
                Guid::new(0x02F6_BC74, 0xED22, 0x47AA, [0xA3, 0xAD, 0x29, 0xEA, 0x03, 0xE2, 0x3B, 0x9C]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Composition.SpriteVisual",
                Guid::new(0x08E0_5581, 0x1AD1, 0x4F97, [0x97, 0x57, 0x40, 0x2D, 0x76, 0xE4, 0x23, 0x3B]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Composition.CompositionColorBrush",
                Guid::new(0x2B26_4C5E, 0x2152, 0x485F, [0x98, 0x7E, 0x33, 0x6A, 0xE1, 0xB8, 0x4D, 0x83]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.UI.Composition.Desktop.DesktopWindowTarget",
                Guid::new(0x6329_D6CA, 0x3366, 0x490E, [0x9D, 0xB3, 0x25, 0x31, 0x29, 0x29, 0xAC, 0x51]),
                TrustLevel::BaseTrust,
            ),
            // Windows.Storage.*
            (
                "Windows.Storage.StorageFile",
                Guid::new(0xFA3F_6186, 0x4214, 0x428C, [0xA6, 0x4C, 0x14, 0xC9, 0xAC, 0x73, 0x15, 0xEA]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.Storage.StorageFolder",
                Guid::new(0x72D1_CB78, 0xB3EF, 0x4F75, [0xA8, 0x0B, 0x6F, 0xD9, 0xDA, 0xE2, 0x94, 0x4B]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.Storage.ApplicationData",
                Guid::new(0xC3DA_6FB7, 0xB744, 0x4B45, [0xB0, 0xB8, 0x22, 0x3A, 0x09, 0x38, 0xD0, 0xDC]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.Storage.Streams.DataWriter",
                Guid::new(0x64B8_9265, 0xD341, 0x4922, [0xB3, 0x8A, 0xDD, 0x4A, 0xF8, 0x80, 0x8C, 0x4E]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.Storage.Streams.DataReader",
                Guid::new(0xE2B5_0029, 0xB4C1, 0x4314, [0xA4, 0xB8, 0xFB, 0x81, 0x3A, 0x2F, 0x27, 0x5E]),
                TrustLevel::BaseTrust,
            ),
            // Windows.System.DispatcherQueue (+ Controller)
            (
                "Windows.System.DispatcherQueue",
                Guid::new(0x603E_88E4, 0xA338, 0x4FFE, [0xA4, 0x57, 0xA5, 0xCF, 0xB9, 0xCE, 0xB8, 0x99]),
                TrustLevel::BaseTrust,
            ),
            (
                "Windows.System.DispatcherQueueController",
                Guid::new(0x22F3_4E66, 0x50DB, 0x4E36, [0xA9, 0x8D, 0x61, 0xC0, 0x1B, 0x38, 0x4D, 0x20]),
                TrustLevel::BaseTrust,
            ),
            // Windows.Data.Xml.Dom.XmlDocument
            (
                "Windows.Data.Xml.Dom.XmlDocument",
                Guid::new(0xF7F3_A506, 0x1E87, 0x42D6, [0xBC, 0xFB, 0xB8, 0xC8, 0x09, 0xFA, 0x54, 0x94]),
                TrustLevel::BaseTrust,
            ),
        ];

        for &(class_id, default_iid, trust) in builtin_winrt {
            let factory = ActivationFactory::new(class_id, default_iid, trust);
            self.factories.insert(class_id.to_string(), factory);
        }

        // Pre-seed a few core classic COM classes for CoCreateInstanceEx.
        let xml_clsid = Guid::new(
            0xF6D9_0F11,
            0x9C73,
            0x11D3,
            [0xB3, 0x2E, 0x00, 0xC0, 0x4F, 0x99, 0x0B, 0xB4],
        );
        self.register_com_class(
            xml_clsid,
            "MSXML2.DOMDocument",
            vec![
                IID_IUNKNOWN,
                IID_IINSPECTABLE,
                Guid::new(
                    0xF7F3_A506,
                    0x1E87,
                    0x42D6,
                    [0xBC, 0xFB, 0xB8, 0xC8, 0x09, 0xFA, 0x54, 0x94],
                ),
            ],
            CLSCTX_INPROC_SERVER,
        );
    }

    /// `RoInitialize`: initializes the Windows Runtime on the current thread
    /// with the specified concurrency model.
    pub fn ro_initialize(&mut self, init_type: RoInitType) -> HResult {
        match self.apartment {
            None => {
                self.apartment = Some(init_type);
                self.init_count = 1;
                S_OK
            }
            Some(current) if current == init_type => {
                self.init_count = self.init_count.saturating_add(1);
                S_FALSE
            }
            Some(_) => RPC_E_CHANGED_MODE,
        }
    }

    /// `RoUninitialize`: balances a prior `RoInitialize` call.
    pub fn ro_uninitialize(&mut self) -> HResult {
        if self.init_count == 0 {
            return CO_E_NOTINITIALIZED;
        }
        self.init_count -= 1;
        if self.init_count == 0 {
            self.apartment = None;
        }
        S_OK
    }

    /// Returns the active apartment model, if initialized.
    pub const fn apartment_type(&self) -> Option<RoInitType> {
        self.apartment
    }

    /// Returns the active initialization reference count.
    pub const fn init_count(&self) -> u32 {
        self.init_count
    }

    /// Registers a classic COM class for `CoCreateInstanceEx`.
    pub fn register_com_class(
        &mut self,
        clsid: Guid,
        class_name: &str,
        supported_iids: Vec<Guid>,
        clsctx_mask: u32,
    ) {
        self.com_classes.insert(
            clsid,
            ComClassEntry {
                clsid,
                class_name: class_name.to_string(),
                supported_iids,
                clsctx_mask,
                is_agile: true,
            },
        );
    }

    /// `RoRegisterActivationFactories`: registers one or more out-of-process
    /// or in-process WinRT activation factories.
    pub fn ro_register_activation_factories(
        &mut self,
        class_ids: &[&str],
        factories: Vec<ActivationFactory>,
    ) -> Result<RoRegistrationCookie, HResult> {
        if self.apartment.is_none() {
            return Err(CO_E_NOTINITIALIZED);
        }
        if class_ids.is_empty() || class_ids.len() != factories.len() {
            return Err(E_INVALIDARG);
        }
        let cookie_val = self.next_cookie;
        self.next_cookie += 1;

        for (&class_id, mut factory) in class_ids.iter().zip(factories.into_iter()) {
            if class_id.is_empty() {
                return Err(E_INVALIDARG);
            }
            factory.class_id = class_id.to_string();
            factory.cookie = cookie_val;
            self.factories.insert(class_id.to_string(), factory);
        }
        Ok(RoRegistrationCookie(cookie_val))
    }

    /// `RoRevokeActivationFactories`: removes factories registered under `cookie`.
    pub fn ro_revoke_activation_factories(&mut self, cookie: RoRegistrationCookie) -> HResult {
        if self.apartment.is_none() {
            return CO_E_NOTINITIALIZED;
        }
        if cookie.0 == 0 {
            return E_INVALIDARG;
        }
        self.factories.retain(|_, f| f.cookie != cookie.0);
        S_OK
    }

    /// `RoGetActivationFactory`: retrieves the activation factory for the given
    /// activatable class ID and verifies it supports `iid`.
    pub fn ro_get_activation_factory(
        &self,
        activatable_class_id: &HString,
        iid: Guid,
    ) -> Result<ActivationFactory, HResult> {
        if self.apartment.is_none() {
            return Err(CO_E_NOTINITIALIZED);
        }
        if activatable_class_id.is_empty() {
            return Err(E_INVALIDARG);
        }
        let key = activatable_class_id.to_string_lossy();
        let factory = self.factories.get(&key).ok_or(REGDB_E_CLASSNOTREG)?;
        if !factory.supports_iid(iid) {
            return Err(E_NOINTERFACE);
        }
        Ok(factory.clone())
    }

    /// `RoActivateInstance`: activates a new instance of the specified WinRT
    /// class ID and registers it in the runtime's instance table.
    pub fn ro_activate_instance(
        &mut self,
        activatable_class_id: &HString,
    ) -> Result<ActivatedInstance, HResult> {
        if self.apartment.is_none() {
            return Err(CO_E_NOTINITIALIZED);
        }
        if activatable_class_id.is_empty() {
            return Err(E_INVALIDARG);
        }
        let key = activatable_class_id.to_string_lossy();
        let factory = self.factories.get(&key).ok_or(REGDB_E_CLASSNOTREG)?.clone();

        let id = self.next_instance_id;
        self.next_instance_id += 1;

        let instance = ActivatedInstance {
            instance_id: id,
            class_id: factory.class_id,
            clsid: None,
            supported_iids: factory.supported_iids,
            trust_level: factory.trust_level,
            is_agile: factory.is_agile,
            ref_count: 1,
            properties: BTreeMap::new(),
        };
        self.instances.insert(id, instance.clone());
        Ok(instance)
    }

    /// `CoCreateInstanceEx`: instantiates a COM+ object by `clsid` and
    /// populates each `MultiQi` entry with the resolved interface handle or
    /// `E_NOINTERFACE`.
    pub fn co_create_instance_ex(
        &mut self,
        clsid: Guid,
        clsctx: u32,
        results: &mut [MultiQi],
    ) -> HResult {
        if self.apartment.is_none() {
            return CO_E_NOTINITIALIZED;
        }
        if results.is_empty() || clsctx == 0 {
            return E_INVALIDARG;
        }
        let entry = match self.com_classes.get(&clsid) {
            Some(e) if (e.clsctx_mask & clsctx) != 0 => e.clone(),
            _ => return REGDB_E_CLASSNOTREG,
        };

        let id = self.next_instance_id;
        self.next_instance_id += 1;

        let instance = ActivatedInstance {
            instance_id: id,
            class_id: entry.class_name,
            clsid: Some(clsid),
            supported_iids: entry.supported_iids,
            trust_level: TrustLevel::FullTrust,
            is_agile: entry.is_agile,
            ref_count: 1,
            properties: BTreeMap::new(),
        };

        let mut matched = 0usize;
        for qi in results.iter_mut() {
            match instance.query_interface(qi.iid) {
                Ok(inst_id) => {
                    qi.instance_id = Some(inst_id);
                    qi.hr = S_OK;
                    matched += 1;
                }
                Err(hr) => {
                    qi.instance_id = None;
                    qi.hr = hr;
                }
            }
        }

        if matched == 0 {
            return E_NOINTERFACE;
        }

        let mut stored = instance;
        stored.ref_count = matched as u32;
        self.instances.insert(id, stored);

        if matched == results.len() {
            S_OK
        } else {
            CO_S_NOTALLINTERFACES
        }
    }

    /// `RoGetAgileReference`: creates a thread-agile reference to an existing
    /// activated instance for cross-apartment marshaling.
    pub fn ro_get_agile_reference(
        &mut self,
        options: AgileReferenceOptions,
        iid: Guid,
        instance_id: u64,
    ) -> Result<AgileReferenceHandle, HResult> {
        if self.apartment.is_none() {
            return Err(CO_E_NOTINITIALIZED);
        }
        let inst = self.instances.get(&instance_id).ok_or(E_INVALIDARG)?;
        inst.query_interface(iid)?;

        let handle = self.next_agile_handle;
        self.next_agile_handle += 1;
        self.agile_refs.insert(
            handle,
            AgileReferenceEntry {
                instance_id,
                iid,
                options,
            },
        );
        Ok(AgileReferenceHandle(handle))
    }

    /// `IAgileReference::Resolve`: resolves an agile reference handle back to
    /// the target instance and checks that `iid` is supported.
    pub fn resolve_agile_reference(
        &self,
        handle: AgileReferenceHandle,
        iid: Guid,
    ) -> Result<&ActivatedInstance, HResult> {
        if self.apartment.is_none() {
            return Err(CO_E_NOTINITIALIZED);
        }
        let entry = self.agile_refs.get(&handle.0).ok_or(E_INVALIDARG)?;
        let inst = self
            .instances
            .get(&entry.instance_id)
            .ok_or(E_INVALIDARG)?;
        // Verify both the originally captured IID and the requested resolution IID.
        inst.query_interface(entry.iid)?;
        inst.query_interface(iid)?;
        let _ = entry.options;
        Ok(inst)
    }

    /// Releases an agile reference handle from the agile reference table.
    pub fn release_agile_reference(&mut self, handle: AgileReferenceHandle) -> HResult {
        if self.agile_refs.remove(&handle.0).is_some() {
            S_OK
        } else {
            E_INVALIDARG
        }
    }

    /// Looks up a live activated instance by ID.
    pub fn get_instance(&self, instance_id: u64) -> Option<&ActivatedInstance> {
        self.instances.get(&instance_id)
    }

    /// Returns the number of registered WinRT activation factories.
    pub fn registered_factory_count(&self) -> usize {
        self.factories.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hstring_create_duplicate_concat_compare_utf16le() {
        let s1 = windows_create_string_from_str("Windows.UI.").unwrap();
        let s2 = windows_create_string_from_str("Xaml").unwrap();
        let dup = windows_duplicate_string(&s1).unwrap();
        assert_eq!(windows_compare_string_ordinal(&s1, &dup).unwrap(), 0);

        let full = windows_concat_string(&s1, &s2).unwrap();
        assert_eq!(full.to_string_lossy(), "Windows.UI.Xaml");

        let (raw, len) = windows_get_string_raw_buffer(&full);
        assert_eq!(len as usize, raw.len());
        assert_eq!(len, 15);
        let (raw_nul, len_nul) = windows_get_string_raw_buffer_nul(&full);
        assert_eq!(len_nul, 15);
        assert_eq!(raw_nul.last(), Some(&0u16));

        let le_bytes = full.to_utf16le_bytes();
        let roundtrip = HString::from_utf16le_bytes(&le_bytes).unwrap();
        assert_eq!(windows_compare_string_ordinal(&full, &roundtrip).unwrap(), 0);
        assert_eq!(HString::from_utf16le_bytes(&[0x41]), Err(E_INVALIDARG));

        let a = windows_create_string_from_str("Alpha").unwrap();
        let b = windows_create_string_from_str("Beta").unwrap();
        assert_eq!(windows_compare_string_ordinal(&a, &b).unwrap(), -1);
        assert_eq!(windows_compare_string_ordinal(&b, &a).unwrap(), 1);
        assert_eq!(windows_delete_string(Some(full)), S_OK);
        assert_eq!(windows_delete_string(None), S_OK);
    }

    #[test]
    fn apartment_lifecycle_and_mode_conflict() {
        let mut rt = CombaseRuntime::new();
        assert_eq!(rt.apartment_type(), None);
        assert_eq!(rt.ro_uninitialize(), CO_E_NOTINITIALIZED);

        assert_eq!(rt.ro_initialize(RoInitType::SingleThreaded), S_OK);
        assert_eq!(rt.apartment_type(), Some(RoInitType::SingleThreaded));
        assert_eq!(rt.ro_initialize(RoInitType::SingleThreaded), S_FALSE);
        assert_eq!(rt.init_count(), 2);
        assert_eq!(
            rt.ro_initialize(RoInitType::MultiThreaded),
            RPC_E_CHANGED_MODE
        );

        assert_eq!(rt.ro_uninitialize(), S_OK);
        assert_eq!(rt.init_count(), 1);
        assert_eq!(rt.ro_uninitialize(), S_OK);
        assert_eq!(rt.apartment_type(), None);
    }

    #[test]
    fn preseeded_win11_factories_and_custom_registration() {
        let mut rt = CombaseRuntime::new();
        let xaml_btn = windows_create_string_from_str("Windows.UI.Xaml.Controls.Button").unwrap();
        assert_eq!(
            rt.ro_get_activation_factory(&xaml_btn, IID_IACTIVATION_FACTORY),
            Err(CO_E_NOTINITIALIZED)
        );

        assert_eq!(rt.ro_initialize(RoInitType::MultiThreaded), S_OK);

        for name in [
            "Windows.UI.Xaml.Application",
            "Windows.UI.Composition.Compositor",
            "Windows.Storage.StorageFile",
            "Windows.System.DispatcherQueue",
            "Windows.Data.Xml.Dom.XmlDocument",
        ] {
            let hs = windows_create_string_from_str(name).unwrap();
            let f = rt
                .ro_get_activation_factory(&hs, IID_IACTIVATION_FACTORY)
                .expect("built-in class should be registered");
            assert_eq!(f.class_id, name);
        }

        let custom_iid = Guid::new(0x1111_2222, 0x3333, 0x4444, [5, 6, 7, 8, 9, 10, 11, 12]);
        let cookie = rt
            .ro_register_activation_factories(
                &["VibeOS.Test.Widget"],
                vec![ActivationFactory::new(
                    "VibeOS.Test.Widget",
                    custom_iid,
                    TrustLevel::PartialTrust,
                )],
            )
            .unwrap();
        let custom_hs = windows_create_string_from_str("VibeOS.Test.Widget").unwrap();
        let inst = rt.ro_activate_instance(&custom_hs).unwrap();
        assert_eq!(inst.query_interface(custom_iid), Ok(inst.instance_id));

        assert_eq!(rt.ro_revoke_activation_factories(cookie), S_OK);
        assert_eq!(
            rt.ro_get_activation_factory(&custom_hs, IID_IACTIVATION_FACTORY),
            Err(REGDB_E_CLASSNOTREG)
        );
    }

    #[test]
    fn co_create_instance_ex_and_agile_reference() {
        let mut rt = CombaseRuntime::new();
        assert_eq!(rt.ro_initialize(RoInitType::MultiThreaded), S_OK);

        let clsid = Guid::new(0xAAAA_BBBB, 0xCCCC, 0xDDDD, [1, 2, 3, 4, 5, 6, 7, 8]);
        let custom_iid = Guid::new(0x1234_5678, 0x9ABC, 0xDEF0, [1, 2, 3, 4, 5, 6, 7, 8]);
        let bogus_iid = Guid::new(0xFFFF_FFFF, 0xFFFF, 0xFFFF, [0; 8]);
        rt.register_com_class(
            clsid,
            "VibeOS.ComSample",
            vec![IID_IUNKNOWN, custom_iid],
            CLSCTX_INPROC_SERVER,
        );

        let mut qis = [MultiQi::new(custom_iid), MultiQi::new(bogus_iid)];
        let hr = rt.co_create_instance_ex(clsid, CLSCTX_INPROC_SERVER, &mut qis);
        assert_eq!(hr, CO_S_NOTALLINTERFACES);
        assert_eq!(qis[0].hr, S_OK);
        assert!(qis[0].instance_id.is_some());
        assert_eq!(qis[1].hr, E_NOINTERFACE);
        assert!(qis[1].instance_id.is_none());

        let inst_id = qis[0].instance_id.unwrap();
        let agile = rt
            .ro_get_agile_reference(AgileReferenceOptions::DelayedMarshal, custom_iid, inst_id)
            .unwrap();
        let resolved = rt.resolve_agile_reference(agile, custom_iid).unwrap();
        assert_eq!(resolved.class_id, "VibeOS.ComSample");
        assert_eq!(
            rt.resolve_agile_reference(agile, bogus_iid),
            Err(E_NOINTERFACE)
        );
        assert_eq!(rt.release_agile_reference(agile), S_OK);
        assert_eq!(rt.release_agile_reference(agile), E_INVALIDARG);
    }
}
