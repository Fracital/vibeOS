//! `ole32.dll` (COM/OLE UI, Clipboard, Drag-and-Drop) and `shlwapi.dll`
//! (Shell Light-Weight Utility API: Paths, URLs, Strings, Registry) for vibeOS.
//!
//! Zero external crate dependencies; compiles cleanly for `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::BTreeMap;
use std::fmt;

/// Window handle type matching Win32 `HWND`.
pub type Hwnd = u64;

// Standard COM/OLE HRESULT values.
pub const S_OK: i32 = 0;
pub const S_FALSE: i32 = 1;
pub const DRAGDROP_S_DROP: i32 = 0x0004_0100;
pub const DRAGDROP_S_CANCEL: i32 = 0x0004_0101;
pub const E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const E_NOINTERFACE: i32 = -2147467262; // 0x80004002
pub const E_FAIL: i32 = -2147467259; // 0x80004005
pub const CO_E_NOTINITIALIZED: i32 = -2147221008; // 0x800401F0
pub const REGDB_E_CLASSNOTREG: i32 = -2147221164; // 0x80040154
pub const DRAGDROP_E_NOTREGISTERED: i32 = -2147221248; // 0x80040100
pub const DRAGDROP_E_ALREADYREGISTERED: i32 = -2147221247; // 0x80040101
pub const DV_E_FORMATETC: i32 = -2147221404; // 0x80040064

// Standard clipboard format IDs (CF_*).
pub const CF_TEXT: u32 = 1;
pub const CF_BITMAP: u32 = 2;
pub const CF_DIB: u32 = 8;
pub const CF_UNICODETEXT: u32 = 13;
pub const CF_HDROP: u32 = 15;
pub const CF_DIBV5: u32 = 17;

// OLE drag-and-drop effect flags (DROPEFFECT_*).
pub const DROPEFFECT_NONE: u32 = 0x0000_0000;
pub const DROPEFFECT_COPY: u32 = 0x0000_0001;
pub const DROPEFFECT_MOVE: u32 = 0x0000_0002;
pub const DROPEFFECT_LINK: u32 = 0x0000_0004;
pub const DROPEFFECT_SCROLL: u32 = 0x8000_0000;

// Key state bitflags passed to IDropTarget methods.
pub const MK_LBUTTON: u32 = 0x0001;
pub const MK_RBUTTON: u32 = 0x0002;
pub const MK_SHIFT: u32 = 0x0004;
pub const MK_CONTROL: u32 = 0x0008;
pub const MK_ALT: u32 = 0x0020;

// COM CLSCTX / REGCLS constants.
pub const CLSCTX_INPROC_SERVER: u32 = 0x0001;
pub const CLSCTX_LOCAL_SERVER: u32 = 0x0004;
pub const CLSCTX_ALL: u32 = 0x0017;
pub const REGCLS_SINGLEUSE: u32 = 0;
pub const REGCLS_MULTIPLEUSE: u32 = 1;

// Shlwapi URL canonicalization flags.
pub const URL_UNESCAPE: u32 = 0x1000_0000;
pub const URL_ESCAPE_UNSAFE: u32 = 0x2000_0000;
pub const URL_DONT_SIMPLIFY: u32 = 0x0800_0000;
pub const URL_ESCAPE_SPACES_ONLY: u32 = 0x0400_0000;

// Shlwapi SHRegGetValue RRF_* restriction flags.
pub const RRF_RT_REG_NONE: u32 = 0x0000_0001;
pub const RRF_RT_REG_SZ: u32 = 0x0000_0002;
pub const RRF_RT_REG_EXPAND_SZ: u32 = 0x0000_0004;
pub const RRF_RT_REG_BINARY: u32 = 0x0000_0008;
pub const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
pub const RRF_RT_REG_MULTI_SZ: u32 = 0x0000_0020;
pub const RRF_RT_REG_QWORD: u32 = 0x0000_0040;
pub const RRF_RT_ANY: u32 = 0x0000_FFFF;
pub const RRF_NOEXPAND: u32 = 0x1000_0000;

// Win32 registry error codes returned by SHRegGetValue.
pub const ERROR_SUCCESS: i32 = 0;
pub const ERROR_FILE_NOT_FOUND: i32 = 2;
pub const ERROR_UNSUPPORTED_TYPE: i32 = 1630;

// ============================================================================
// ole32.dll
// ============================================================================

/// 128-bit COM `GUID` / `CLSID` / `IID`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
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

    /// Parse `{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}` or bare hyphenated form.
    pub fn parse(input: &str) -> Option<Self> {
        let s = input.trim().trim_start_matches('{').trim_end_matches('}');
        let parts: Vec<&str> = s.split('-').collect();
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
        let d1 = u32::from_str_radix(parts[0], 16).ok()?;
        let d2 = u16::from_str_radix(parts[1], 16).ok()?;
        let d3 = u16::from_str_radix(parts[2], 16).ok()?;
        let d4_hi = u16::from_str_radix(parts[3], 16).ok()?;
        let d4_lo = u64::from_str_radix(parts[4], 16).ok()?;
        let mut d4 = [0u8; 8];
        d4[0] = (d4_hi >> 8) as u8;
        d4[1] = (d4_hi & 0xFF) as u8;
        for i in 0..6 {
            d4[2 + i] = ((d4_lo >> ((5 - i) * 8)) & 0xFF) as u8;
        }
        Some(Self::new(d1, d2, d3, d4))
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

/// Typed payload stored inside an [`OleDataObject`] (`IDataObject`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DataPayload {
    /// `CF_TEXT` (ANSI / ASCII text).
    AnsiText(String),
    /// `CF_UNICODETEXT` (UTF-16 / Unicode text).
    UnicodeText(String),
    /// `CF_HDROP` (list of file paths).
    FileDrop(Vec<String>),
    /// `CF_DIB` (device-independent bitmap pixels).
    Dib {
        width: u32,
        height: u32,
        bpp: u16,
        pixels: Vec<u8>,
    },
    /// Custom or registered clipboard format payload.
    Raw(Vec<u8>),
}

/// Rust representation of COM `IDataObject` supporting multiple clipboard formats.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OleDataObject {
    formats: BTreeMap<u32, DataPayload>,
}

impl OleDataObject {
    pub fn new() -> Self {
        Self {
            formats: BTreeMap::new(),
        }
    }

    /// Create a data object carrying both `CF_UNICODETEXT` and `CF_TEXT`.
    pub fn from_text(text: impl Into<String>) -> Self {
        let s = text.into();
        let mut obj = Self::new();
        obj.set_data(CF_UNICODETEXT, DataPayload::UnicodeText(s.clone()));
        obj.set_data(CF_TEXT, DataPayload::AnsiText(s));
        obj
    }

    /// Create a data object carrying `CF_HDROP` file paths.
    pub fn from_files(paths: Vec<String>) -> Self {
        let mut obj = Self::new();
        obj.set_data(CF_HDROP, DataPayload::FileDrop(paths));
        obj
    }

    /// Create a data object carrying a `CF_DIB` image.
    pub fn from_dib(width: u32, height: u32, bpp: u16, pixels: Vec<u8>) -> Self {
        let mut obj = Self::new();
        obj.set_data(
            CF_DIB,
            DataPayload::Dib {
                width,
                height,
                bpp,
                pixels,
            },
        );
        obj
    }

    /// `IDataObject::SetData`.
    pub fn set_data(&mut self, format: u32, payload: DataPayload) {
        self.formats.insert(format, payload);
    }

    /// `IDataObject::QueryGetData`, honoring automatic `CF_TEXT` <-> `CF_UNICODETEXT` synthesis.
    pub fn query_get_data(&self, format: u32) -> bool {
        if self.formats.contains_key(&format) {
            return true;
        }
        match format {
            CF_TEXT => self.formats.contains_key(&CF_UNICODETEXT),
            CF_UNICODETEXT => self.formats.contains_key(&CF_TEXT),
            _ => false,
        }
    }

    /// `IDataObject::GetData`, synthesizing between `CF_TEXT` and `CF_UNICODETEXT` if needed.
    pub fn get_data(&self, format: u32) -> Result<DataPayload, i32> {
        if let Some(p) = self.formats.get(&format) {
            return Ok(p.clone());
        }
        match format {
            CF_TEXT => {
                if let Some(DataPayload::UnicodeText(s)) = self.formats.get(&CF_UNICODETEXT) {
                    return Ok(DataPayload::AnsiText(s.clone()));
                }
            }
            CF_UNICODETEXT => {
                if let Some(DataPayload::AnsiText(s)) = self.formats.get(&CF_TEXT) {
                    return Ok(DataPayload::UnicodeText(s.clone()));
                }
            }
            _ => {}
        }
        Err(DV_E_FORMATETC)
    }

    /// `IDataObject::EnumFormatEtc`: list all stored clipboard format IDs.
    pub fn enum_formats(&self) -> Vec<u32> {
        self.formats.keys().copied().collect()
    }
}

/// Instantiated COM object returned by `CoCreateInstance`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComInstance {
    pub clsid: Guid,
    pub iid: Guid,
    pub interface_name: String,
    pub properties: BTreeMap<String, String>,
}

/// Factory closure registered via `CoRegisterClassObject`.
pub type ClassFactoryFn = Box<dyn Fn(Guid) -> Result<ComInstance, i32> + Send + Sync>;

struct RegisteredClass {
    cookie: u32,
    clsid: Guid,
    clsctx: u32,
    flags: u32,
    factory: ClassFactoryFn,
}

/// Rust trait for COM `IDropTarget` registered on an `HWND`.
pub trait DropTarget: Send {
    fn drag_enter(
        &mut self,
        data: &OleDataObject,
        key_state: u32,
        pt: (i32, i32),
        allowed_effects: u32,
    ) -> u32;

    fn drag_over(&mut self, key_state: u32, pt: (i32, i32), allowed_effects: u32) -> u32;

    fn drag_leave(&mut self);

    fn drop_data(
        &mut self,
        data: &OleDataObject,
        key_state: u32,
        pt: (i32, i32),
        allowed_effects: u32,
    ) -> u32;
}

/// Pointer step fed to [`Ole32Runtime::do_drag_drop`] to drive a drag-and-drop session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DragDropStep {
    Move {
        hwnd: Hwnd,
        pt: (i32, i32),
        key_state: u32,
    },
    Drop {
        hwnd: Hwnd,
        pt: (i32, i32),
        key_state: u32,
    },
    Cancel,
}

/// Outcome of `DoDragDrop`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DragDropOutcome {
    pub hresult: i32,
    pub effect: u32,
    pub target_hwnd: Option<Hwnd>,
}

/// `ole32.dll` runtime owning COM initialization, class table, OLE clipboard,
/// and drag-and-drop target registry.
pub struct Ole32Runtime {
    init_count: u32,
    next_cookie: u32,
    classes: Vec<RegisteredClass>,
    clipboard: Option<OleDataObject>,
    clipboard_flushed: bool,
    drop_targets: BTreeMap<Hwnd, Box<dyn DropTarget>>,
}

impl Default for Ole32Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl Ole32Runtime {
    pub fn new() -> Self {
        Self {
            init_count: 0,
            next_cookie: 1,
            classes: Vec::new(),
            clipboard: None,
            clipboard_flushed: false,
            drop_targets: BTreeMap::new(),
        }
    }

    /// `OleInitialize`: initialize OLE/COM apartment.
    ///
    /// Returns `S_OK` on the first call and `S_FALSE` on nested calls.
    pub fn ole_initialize(&mut self) -> i32 {
        let first = self.init_count == 0;
        self.init_count = self.init_count.saturating_add(1);
        if first { S_OK } else { S_FALSE }
    }

    /// `OleUninitialize`: decrement apartment initialization depth.
    pub fn ole_uninitialize(&mut self) {
        if self.init_count > 0 {
            self.init_count -= 1;
        }
    }

    /// Whether OLE is currently initialized on this runtime.
    pub fn is_initialized(&self) -> bool {
        self.init_count > 0
    }

    /// `CoRegisterClassObject`: register a class factory for `clsid`.
    pub fn co_register_class_object(
        &mut self,
        clsid: Guid,
        clsctx: u32,
        flags: u32,
        factory: ClassFactoryFn,
    ) -> Result<u32, i32> {
        if !self.is_initialized() {
            return Err(CO_E_NOTINITIALIZED);
        }
        let cookie = self.next_cookie;
        self.next_cookie = self.next_cookie.wrapping_add(1).max(1);
        self.classes.push(RegisteredClass {
            cookie,
            clsid,
            clsctx,
            flags,
            factory,
        });
        Ok(cookie)
    }

    /// `CoRevokeClassObject`: unregister a previously registered class factory.
    pub fn co_revoke_class_object(&mut self, cookie: u32) -> i32 {
        let before = self.classes.len();
        self.classes.retain(|c| c.cookie != cookie);
        if self.classes.len() < before {
            S_OK
        } else {
            E_INVALIDARG
        }
    }

    /// `CoCreateInstance`: instantiate an object by `clsid` and requested `iid`.
    pub fn co_create_instance(&self, clsid: Guid, iid: Guid) -> Result<ComInstance, i32> {
        if !self.is_initialized() {
            return Err(CO_E_NOTINITIALIZED);
        }
        let reg = self
            .classes
            .iter()
            .rev()
            .find(|c| c.clsid == clsid && c.clsctx != 0)
            .ok_or(REGDB_E_CLASSNOTREG)?;
        let _ = reg.flags;
        (reg.factory)(iid)
    }

    /// `OleSetClipboard`: place an `IDataObject` on the clipboard (or clear it with `None`).
    pub fn ole_set_clipboard(&mut self, data: Option<OleDataObject>) -> i32 {
        if !self.is_initialized() {
            return CO_E_NOTINITIALIZED;
        }
        self.clipboard = data;
        self.clipboard_flushed = false;
        S_OK
    }

    /// `OleGetClipboard`: retrieve the current clipboard `IDataObject`.
    pub fn ole_get_clipboard(&self) -> Result<Option<&OleDataObject>, i32> {
        if !self.is_initialized() {
            return Err(CO_E_NOTINITIALIZED);
        }
        Ok(self.clipboard.as_ref())
    }

    /// `OleFlushClipboard`: materialize clipboard data so it outlives the source app.
    pub fn ole_flush_clipboard(&mut self) -> i32 {
        if !self.is_initialized() {
            return CO_E_NOTINITIALIZED;
        }
        self.clipboard_flushed = true;
        S_OK
    }

    /// `RegisterDragDrop`: bind an `IDropTarget` to `hwnd`.
    pub fn register_drag_drop(&mut self, hwnd: Hwnd, target: Box<dyn DropTarget>) -> i32 {
        if !self.is_initialized() {
            return CO_E_NOTINITIALIZED;
        }
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        if self.drop_targets.contains_key(&hwnd) {
            return DRAGDROP_E_ALREADYREGISTERED;
        }
        self.drop_targets.insert(hwnd, target);
        S_OK
    }

    /// `RevokeDragDrop`: remove the `IDropTarget` bound to `hwnd`.
    pub fn revoke_drag_drop(&mut self, hwnd: Hwnd) -> i32 {
        if !self.is_initialized() {
            return CO_E_NOTINITIALIZED;
        }
        if self.drop_targets.remove(&hwnd).is_some() {
            S_OK
        } else {
            DRAGDROP_E_NOTREGISTERED
        }
    }

    /// `DoDragDrop`: run drag-and-drop negotiation across `steps`.
    ///
    /// Dispatches `DragEnter` when entering a registered window, `DragOver` while moving
    /// inside it, `DragLeave` when exiting or cancelling, and `Drop` when released on a
    /// target whose negotiated drop effect is non-zero.
    pub fn do_drag_drop(
        &mut self,
        data: &OleDataObject,
        allowed_effects: u32,
        steps: &[DragDropStep],
    ) -> Result<DragDropOutcome, i32> {
        if !self.is_initialized() {
            return Err(CO_E_NOTINITIALIZED);
        }

        let mut active_hwnd: Option<Hwnd> = None;
        let mut last_effect = DROPEFFECT_NONE;

        for &step in steps {
            match step {
                DragDropStep::Move {
                    hwnd,
                    pt,
                    key_state,
                } => {
                    if active_hwnd != Some(hwnd) {
                        if let Some(prev) = active_hwnd.take() {
                            if let Some(target) = self.drop_targets.get_mut(&prev) {
                                target.drag_leave();
                            }
                        }
                        if let Some(target) = self.drop_targets.get_mut(&hwnd) {
                            last_effect = target.drag_enter(data, key_state, pt, allowed_effects)
                                & allowed_effects;
                            active_hwnd = Some(hwnd);
                        } else {
                            last_effect = DROPEFFECT_NONE;
                        }
                    } else if let Some(target) = self.drop_targets.get_mut(&hwnd) {
                        last_effect =
                            target.drag_over(key_state, pt, allowed_effects) & allowed_effects;
                    }
                }
                DragDropStep::Drop {
                    hwnd,
                    pt,
                    key_state,
                } => {
                    if active_hwnd != Some(hwnd) {
                        if let Some(prev) = active_hwnd.take() {
                            if let Some(target) = self.drop_targets.get_mut(&prev) {
                                target.drag_leave();
                            }
                        }
                        if let Some(target) = self.drop_targets.get_mut(&hwnd) {
                            last_effect = target.drag_enter(data, key_state, pt, allowed_effects)
                                & allowed_effects;
                            active_hwnd = Some(hwnd);
                        } else {
                            return Ok(DragDropOutcome {
                                hresult: DRAGDROP_S_CANCEL,
                                effect: DROPEFFECT_NONE,
                                target_hwnd: None,
                            });
                        }
                    }

                    if let Some(target) = self.drop_targets.get_mut(&hwnd) {
                        if last_effect == DROPEFFECT_NONE {
                            target.drag_leave();
                            return Ok(DragDropOutcome {
                                hresult: DRAGDROP_S_CANCEL,
                                effect: DROPEFFECT_NONE,
                                target_hwnd: None,
                            });
                        }
                        let final_effect =
                            target.drop_data(data, key_state, pt, allowed_effects)
                                & allowed_effects;
                        return Ok(DragDropOutcome {
                            hresult: DRAGDROP_S_DROP,
                            effect: final_effect,
                            target_hwnd: Some(hwnd),
                        });
                    }
                }
                DragDropStep::Cancel => {
                    if let Some(prev) = active_hwnd.take() {
                        if let Some(target) = self.drop_targets.get_mut(&prev) {
                            target.drag_leave();
                        }
                    }
                    return Ok(DragDropOutcome {
                        hresult: DRAGDROP_S_CANCEL,
                        effect: DROPEFFECT_NONE,
                        target_hwnd: None,
                    });
                }
            }
        }

        if let Some(prev) = active_hwnd.take() {
            if let Some(target) = self.drop_targets.get_mut(&prev) {
                target.drag_leave();
            }
        }
        Ok(DragDropOutcome {
            hresult: DRAGDROP_S_CANCEL,
            effect: DROPEFFECT_NONE,
            target_hwnd: None,
        })
    }
}

// ============================================================================
// shlwapi.dll
// ============================================================================

/// Registry value stored in [`Shlwapi`] for `SHRegGetValue`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    None,
    Sz(String),
    ExpandSz(String),
    Binary(Vec<u8>),
    Dword(u32),
    MultiSz(Vec<String>),
    Qword(u64),
}

impl RegValue {
    fn type_flag(&self) -> u32 {
        match self {
            Self::None => RRF_RT_REG_NONE,
            Self::Sz(_) => RRF_RT_REG_SZ,
            Self::ExpandSz(_) => RRF_RT_REG_EXPAND_SZ,
            Self::Binary(_) => RRF_RT_REG_BINARY,
            Self::Dword(_) => RRF_RT_REG_DWORD,
            Self::MultiSz(_) => RRF_RT_REG_MULTI_SZ,
            Self::Qword(_) => RRF_RT_REG_QWORD,
        }
    }
}

/// `shlwapi.dll` utility engine (paths, URLs, string search, byte formatting, registry helper).
#[derive(Debug, Default)]
pub struct Shlwapi {
    /// Case-folded `(root, subkey, value_name)` -> `RegValue`.
    registry: BTreeMap<(String, String, String), RegValue>,
    /// Case-folded environment variable name -> value for `REG_EXPAND_SZ`.
    env_vars: BTreeMap<String, String>,
}

impl Shlwapi {
    pub fn new() -> Self {
        let mut s = Self::default();
        s.set_env("SystemRoot", r"C:\Windows");
        s.set_env("WINDIR", r"C:\Windows");
        s.set_env("USERPROFILE", r"C:\Users\Administrator");
        s
    }

    /// Set an environment variable used when expanding `REG_EXPAND_SZ` values.
    pub fn set_env(&mut self, name: &str, value: &str) {
        self.env_vars
            .insert(name.to_ascii_uppercase(), value.to_string());
    }

    /// Insert a registry value for `sh_reg_get_value` lookups.
    pub fn set_reg_value(&mut self, root: &str, subkey: &str, value_name: &str, value: RegValue) {
        let key = (
            root.trim().to_ascii_uppercase(),
            subkey.trim_matches('\\').to_ascii_uppercase(),
            value_name.to_ascii_uppercase(),
        );
        self.registry.insert(key, value);
    }

    /// `SHRegGetValue`: read a registry value with type restriction flags (`RRF_*`) and
    /// automatic `%VAR%` expansion for `REG_EXPAND_SZ` unless `RRF_NOEXPAND` is set.
    pub fn sh_reg_get_value(
        &self,
        root: &str,
        subkey: &str,
        value_name: &str,
        flags: u32,
    ) -> Result<RegValue, i32> {
        let key = (
            root.trim().to_ascii_uppercase(),
            subkey.trim_matches('\\').to_ascii_uppercase(),
            value_name.to_ascii_uppercase(),
        );
        let raw = self.registry.get(&key).ok_or(ERROR_FILE_NOT_FOUND)?;
        let allowed = if (flags & RRF_RT_ANY) == 0 {
            RRF_RT_ANY
        } else {
            flags & RRF_RT_ANY
        };

        // Expanding REG_EXPAND_SZ satisfies RRF_RT_REG_SZ when RRF_NOEXPAND is not set.
        if let RegValue::ExpandSz(template) = raw {
            if (flags & RRF_NOEXPAND) == 0 {
                if (allowed & (RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ)) == 0 {
                    return Err(ERROR_UNSUPPORTED_TYPE);
                }
                return Ok(RegValue::Sz(self.expand_env(template)));
            }
        }

        if (allowed & raw.type_flag()) == 0 {
            return Err(ERROR_UNSUPPORTED_TYPE);
        }
        Ok(raw.clone())
    }

    fn expand_env(&self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let end = i + 1 + rel_end;
                    let var_name = &input[i + 1..end];
                    if !var_name.is_empty() {
                        if let Some(val) = self.env_vars.get(&var_name.to_ascii_uppercase()) {
                            out.push_str(val);
                            i = end + 1;
                            continue;
                        }
                    }
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    /// `PathIsRelative`: returns `true` when `path` is not rooted (`C:\...`, `\...`, `\\server\...`).
    pub fn path_is_relative(path: &str) -> bool {
        let b = path.as_bytes();
        if b.is_empty() {
            return true;
        }
        if b[0] == b'\\' || b[0] == b'/' {
            return false;
        }
        if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
        {
            return false;
        }
        true
    }

    /// `PathCanonicalize`: resolve `.` and `..` segments and normalize separators to `\`.
    pub fn path_canonicalize(path: &str) -> String {
        if path.is_empty() {
            return String::new();
        }
        let norm = path.replace('/', "\\");
        let (prefix, rest, rooted) = split_path_prefix(&norm);
        let mut stack: Vec<&str> = Vec::new();
        for part in rest.split('\\') {
            if part.is_empty() || part == "." {
                continue;
            }
            if part == ".." {
                if let Some(&top) = stack.last() {
                    if top != ".." {
                        stack.pop();
                        continue;
                    }
                }
                if !rooted {
                    stack.push("..");
                }
            } else {
                stack.push(part);
            }
        }

        let mut out = String::from(prefix);
        if rooted && !out.ends_with('\\') {
            out.push('\\');
        }
        for (idx, seg) in stack.iter().enumerate() {
            if idx > 0 {
                out.push('\\');
            }
            out.push_str(seg);
        }
        if out.is_empty() {
            if rooted {
                "\\".to_string()
            } else {
                ".".to_string()
            }
        } else {
            out
        }
    }

    /// `PathCombine`: combine directory `dir` and path `file`, then canonicalize.
    pub fn path_combine(dir: &str, file: &str) -> String {
        if file.is_empty() {
            return Self::path_canonicalize(dir);
        }
        if dir.is_empty() || !Self::path_is_relative(file) {
            return Self::path_canonicalize(file);
        }
        let mut joined = String::with_capacity(dir.len() + file.len() + 1);
        joined.push_str(dir);
        if !dir.ends_with('\\') && !dir.ends_with('/') {
            joined.push('\\');
        }
        joined.push_str(file);
        Self::path_canonicalize(&joined)
    }

    /// `PathFindFileName`: return the filename portion of `path`.
    pub fn path_find_file_name(path: &str) -> &str {
        if path.is_empty() {
            return "";
        }
        let trimmed = path.trim_end_matches(['\\', '/']);
        if trimmed.is_empty() {
            return path;
        }
        match trimmed.rfind(['\\', '/']) {
            Some(pos) => &trimmed[pos + 1..],
            None => trimmed,
        }
    }

    /// `PathFindExtension`: return the extension including the leading `.` (or `""`).
    pub fn path_find_extension(path: &str) -> &str {
        let fname = Self::path_find_file_name(path);
        match fname.rfind('.') {
            Some(pos) => &fname[pos..],
            None => "",
        }
    }

    /// `PathRemoveFileSpec`: remove the trailing file name and backslash from `path`.
    pub fn path_remove_file_spec(path: &str) -> String {
        if path.is_empty() {
            return String::new();
        }
        let trimmed = path.trim_end_matches(['\\', '/']);
        if trimmed.len() == 2
            && trimmed.as_bytes()[0].is_ascii_alphabetic()
            && trimmed.as_bytes()[1] == b':'
        {
            return format!("{trimmed}\\");
        }
        match trimmed.rfind(['\\', '/']) {
            Some(0) => "\\".to_string(),
            Some(pos) => {
                let parent = &trimmed[..pos];
                if parent.len() == 2
                    && parent.as_bytes()[0].is_ascii_alphabetic()
                    && parent.as_bytes()[1] == b':'
                {
                    format!("{parent}\\")
                } else {
                    parent.to_string()
                }
            }
            None => String::new(),
        }
    }

    /// `PathMatchSpec`: case-insensitive wildcard match supporting `;`-separated specs, `*`, and `?`.
    pub fn path_match_spec(file: &str, spec: &str) -> bool {
        let file_lower = file.to_ascii_lowercase();
        let file_bytes = file_lower.as_bytes();
        for raw_pat in spec.split(';') {
            let pat = raw_pat.trim().to_ascii_lowercase();
            if pat.is_empty() {
                continue;
            }
            if wildcard_match(file_bytes, pat.as_bytes()) {
                return true;
            }
        }
        false
    }

    /// `UrlCanonicalize`: normalize scheme, slashes, dot segments, and optional escaping.
    pub fn url_canonicalize(url: &str, flags: u32) -> Result<String, i32> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err(E_INVALIDARG);
        }
        let working = if (flags & URL_UNESCAPE) != 0 {
            percent_decode(trimmed)
        } else {
            trimmed.to_string()
        };

        let (scheme, after_scheme) = match working.find(':') {
            Some(idx) if is_valid_scheme(&working[..idx]) => {
                (working[..idx].to_ascii_lowercase(), &working[idx + 1..])
            }
            _ => return Err(E_INVALIDARG),
        };

        let is_hierarchical = matches!(scheme.as_str(), "http" | "https" | "ftp" | "file" | "ws" | "wss");
        let (path_and_auth, suffix) = split_query_fragment(after_scheme);
        let replaced = if is_hierarchical {
            path_and_auth.replace('\\', "/")
        } else {
            path_and_auth.to_string()
        };

        let mut result = String::with_capacity(working.len() + 8);
        result.push_str(&scheme);
        result.push(':');

        if let Some(rest) = replaced.strip_prefix("//") {
            result.push_str("//");
            let (authority, raw_path) = match rest.find('/') {
                Some(idx) => (&rest[..idx], &rest[idx..]),
                None => (rest, ""),
            };
            result.push_str(authority);
            let norm_path = if raw_path.is_empty() {
                if matches!(scheme.as_str(), "http" | "https" | "ftp") {
                    "/".to_string()
                } else {
                    String::new()
                }
            } else if (flags & URL_DONT_SIMPLIFY) != 0 {
                raw_path.to_string()
            } else {
                normalize_url_path(raw_path)
            };
            result.push_str(&norm_path);
        } else if (flags & URL_DONT_SIMPLIFY) != 0 {
            result.push_str(&replaced);
        } else {
            result.push_str(&normalize_url_path(&replaced));
        }

        result.push_str(suffix);

        if (flags & URL_ESCAPE_UNSAFE) != 0 {
            Ok(percent_encode_unsafe(&result))
        } else if (flags & URL_ESCAPE_SPACES_ONLY) != 0 {
            Ok(result.replace(' ', "%20"))
        } else {
            Ok(result)
        }
    }

    /// `UrlCombine`: resolve `relative` against `base` and canonicalize the result.
    pub fn url_combine(base: &str, relative: &str, flags: u32) -> Result<String, i32> {
        let rel = relative.trim();
        if rel.is_empty() {
            return Self::url_canonicalize(base, flags);
        }
        // Absolute relative URL overrides base.
        if let Some(colon) = rel.find(':') {
            if is_valid_scheme(&rel[..colon]) {
                return Self::url_canonicalize(rel, flags);
            }
        }

        let canon_base = Self::url_canonicalize(base, 0)?;
        let scheme_end = canon_base.find(':').ok_or(E_INVALIDARG)?;
        let scheme = &canon_base[..scheme_end];
        let after_scheme = &canon_base[scheme_end + 1..];

        if rel.starts_with("//") {
            return Self::url_canonicalize(&format!("{scheme}:{rel}"), flags);
        }

        let (base_no_qf, _qf) = split_query_fragment(after_scheme);
        if rel.starts_with('#') {
            let (base_no_frag, _) = match canon_base.find('#') {
                Some(i) => (&canon_base[..i], &canon_base[i..]),
                None => (canon_base.as_str(), ""),
            };
            return Self::url_canonicalize(&format!("{base_no_frag}{rel}"), flags);
        }
        if rel.starts_with('?') {
            return Self::url_canonicalize(&format!("{scheme}:{base_no_qf}{rel}"), flags);
        }

        let combined = if let Some(rest) = base_no_qf.strip_prefix("//") {
            let (authority, base_path) = match rest.find('/') {
                Some(idx) => (&rest[..idx], &rest[idx..]),
                None => (rest, "/"),
            };
            if rel.starts_with('/') {
                format!("{scheme}://{authority}{rel}")
            } else {
                let dir = match base_path.rfind('/') {
                    Some(pos) => &base_path[..=pos],
                    None => "/",
                };
                format!("{scheme}://{authority}{dir}{rel}")
            }
        } else if rel.starts_with('/') {
            format!("{scheme}:{rel}")
        } else {
            let dir = match base_no_qf.rfind('/') {
                Some(pos) => &base_no_qf[..=pos],
                None => "",
            };
            format!("{scheme}:{dir}{rel}")
        };

        Self::url_canonicalize(&combined, flags)
    }

    /// `StrStrI`: ASCII case-insensitive substring search returning the matching tail slice.
    pub fn str_str_i<'a>(haystack: &'a str, needle: &str) -> Option<&'a str> {
        if needle.is_empty() {
            return Some(haystack);
        }
        let h_bytes = haystack.as_bytes();
        let n_bytes = needle.as_bytes();
        if n_bytes.len() > h_bytes.len() {
            return None;
        }
        for start in 0..=(h_bytes.len() - n_bytes.len()) {
            if !haystack.is_char_boundary(start) {
                continue;
            }
            let slice = &h_bytes[start..start + n_bytes.len()];
            if slice.eq_ignore_ascii_case(n_bytes) {
                return Some(&haystack[start..]);
            }
        }
        None
    }

    /// `StrFormatByteSize64`: format a byte count in Windows Explorer style
    /// (e.g. `"512 bytes"`, `"1.50 KB"`, `"12.3 MB"`, `"128 GB"`).
    pub fn str_format_byte_size(bytes: u64) -> String {
        if bytes < 1024 {
            return format!("{bytes} bytes");
        }
        const UNITS: &[&str] = &["KB", "MB", "GB", "TB", "PB", "EB"];
        let mut value = bytes as f64 / 1024.0;
        let mut unit_idx = 0usize;
        while value >= 1024.0 && unit_idx + 1 < UNITS.len() {
            value /= 1024.0;
            unit_idx += 1;
        }
        if value < 10.0 {
            format!("{value:.2} {}", UNITS[unit_idx])
        } else if value < 100.0 {
            format!("{value:.1} {}", UNITS[unit_idx])
        } else {
            format!("{:.0} {}", value, UNITS[unit_idx])
        }
    }
}

fn split_path_prefix(norm: &str) -> (&str, &str, bool) {
    let b = norm.as_bytes();
    if let Some(after_unc) = norm.strip_prefix("\\\\") {
        // UNC root: \\server\share
        let mut splits = after_unc.splitn(3, '\\');
        let server = splits.next().unwrap_or("");
        let share = splits.next().unwrap_or("");
        if !server.is_empty() && !share.is_empty() {
            let prefix_len = 2 + server.len() + 1 + share.len();
            let rest = norm.get(prefix_len..).unwrap_or("");
            return (&norm[..prefix_len], rest.trim_start_matches('\\'), true);
        }
        return ("\\\\", after_unc, true);
    }
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        let rest = &norm[2..];
        let rooted = rest.starts_with('\\');
        return (&norm[..2], rest.trim_start_matches('\\'), rooted);
    }
    if let Some(rest) = norm.strip_prefix('\\') {
        return ("\\", rest, true);
    }
    ("", norm, false)
}

fn wildcard_match(text: &[u8], pat: &[u8]) -> bool {
    let (mut ti, mut pi) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < text.len() {
        if pi < pat.len() && (pat[pi] == b'?' || pat[pi] == text[ti]) {
            ti += 1;
            pi += 1;
        } else if pi < pat.len() && pat[pi] == b'*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < pat.len() && pat[pi] == b'*' {
        pi += 1;
    }
    pi == pat.len()
}

fn is_valid_scheme(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    // Single-letter Windows drive prefix like "C:\foo" is not a URL scheme.
    if s.len() == 1 {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

fn split_query_fragment(input: &str) -> (&str, &str) {
    let q = input.find('?');
    let f = input.find('#');
    let split_at = match (q, f) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    match split_at {
        Some(idx) => (&input[..idx], &input[idx..]),
        None => (input, ""),
    }
}

fn normalize_url_path(path: &str) -> String {
    let leading_slash = path.starts_with('/');
    let trailing_slash = path.ends_with('/') && path.len() > 1;
    let mut stack: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop();
        } else {
            stack.push(seg);
        }
    }
    let mut out = String::new();
    if leading_slash {
        out.push('/');
    }
    out.push_str(&stack.join("/"));
    if trailing_slash && !out.ends_with('/') {
        out.push('/');
    }
    if out.is_empty() && leading_slash {
        "/".to_string()
    } else {
        out
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode_unsafe(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        let unsafe_char = b <= 0x20
            || b >= 0x7F
            || matches!(b, b'<' | b'>' | b'"' | b'{' | b'}' | b'|' | b'\\' | b'^' | b'`');
        if unsafe_char {
            out.push_str(&format!("%{b:02X}"));
        } else {
            out.push(b as char);
        }
    }
    out
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    struct RecordingDropTarget {
        log: Arc<Mutex<Vec<String>>>,
        dropped_files: Arc<Mutex<Vec<String>>>,
    }

    impl DropTarget for RecordingDropTarget {
        fn drag_enter(
            &mut self,
            data: &OleDataObject,
            key_state: u32,
            _pt: (i32, i32),
            allowed_effects: u32,
        ) -> u32 {
            self.log.lock().unwrap().push("enter".into());
            if !data.query_get_data(CF_HDROP) {
                return DROPEFFECT_NONE;
            }
            if (key_state & MK_CONTROL) != 0 && (allowed_effects & DROPEFFECT_COPY) != 0 {
                DROPEFFECT_COPY
            } else if (allowed_effects & DROPEFFECT_MOVE) != 0 {
                DROPEFFECT_MOVE
            } else {
                DROPEFFECT_COPY & allowed_effects
            }
        }

        fn drag_over(&mut self, key_state: u32, _pt: (i32, i32), allowed_effects: u32) -> u32 {
            self.log.lock().unwrap().push("over".into());
            if (key_state & MK_CONTROL) != 0 && (allowed_effects & DROPEFFECT_COPY) != 0 {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_MOVE & allowed_effects
            }
        }

        fn drag_leave(&mut self) {
            self.log.lock().unwrap().push("leave".into());
        }

        fn drop_data(
            &mut self,
            data: &OleDataObject,
            key_state: u32,
            _pt: (i32, i32),
            allowed_effects: u32,
        ) -> u32 {
            self.log.lock().unwrap().push("drop".into());
            if let Ok(DataPayload::FileDrop(files)) = data.get_data(CF_HDROP) {
                *self.dropped_files.lock().unwrap() = files;
            }
            if (key_state & MK_CONTROL) != 0 {
                DROPEFFECT_COPY & allowed_effects
            } else {
                DROPEFFECT_MOVE & allowed_effects
            }
        }
    }

    #[test]
    fn ole32_com_clipboard_and_drag_drop() {
        let mut ole = Ole32Runtime::new();
        assert_eq!(ole.ole_initialize(), S_OK);
        assert_eq!(ole.ole_initialize(), S_FALSE);

        let clsid = Guid::parse("{00021401-0000-0000-C000-000000000046}").unwrap();
        let iid = Guid::parse("{000214F9-0000-0000-C000-000000000046}").unwrap();
        let cookie = ole
            .co_register_class_object(
                clsid,
                CLSCTX_INPROC_SERVER,
                REGCLS_MULTIPLEUSE,
                Box::new(move |req_iid| {
                    if req_iid == iid {
                        Ok(ComInstance {
                            clsid,
                            iid: req_iid,
                            interface_name: "IShellLinkW".into(),
                            properties: BTreeMap::new(),
                        })
                    } else {
                        Err(E_NOINTERFACE)
                    }
                }),
            )
            .unwrap();
        let inst = ole.co_create_instance(clsid, iid).unwrap();
        assert_eq!(inst.interface_name, "IShellLinkW");
        assert_eq!(ole.co_revoke_class_object(cookie), S_OK);

        // Multi-format clipboard test (Unicode text + ANSI synthesis + DIB + HDROP).
        let mut clip = OleDataObject::from_text("hello vibeOS");
        clip.set_data(
            CF_DIB,
            DataPayload::Dib {
                width: 2,
                height: 2,
                bpp: 32,
                pixels: vec![255; 16],
            },
        );
        assert_eq!(ole.ole_set_clipboard(Some(clip)), S_OK);
        let got = ole.ole_get_clipboard().unwrap().unwrap();
        assert_eq!(
            got.get_data(CF_TEXT).unwrap(),
            DataPayload::AnsiText("hello vibeOS".into())
        );
        assert!(got.query_get_data(CF_DIB));

        // Drag-and-drop negotiation test.
        let log = Arc::new(Mutex::new(Vec::new()));
        let dropped = Arc::new(Mutex::new(Vec::new()));
        let hwnd = 0x7777;
        assert_eq!(
            ole.register_drag_drop(
                hwnd,
                Box::new(RecordingDropTarget {
                    log: Arc::clone(&log),
                    dropped_files: Arc::clone(&dropped),
                })
            ),
            S_OK
        );
        let drag_data = OleDataObject::from_files(vec![r"C:\Users\vida\notes.txt".into()]);
        let outcome = ole
            .do_drag_drop(
                &drag_data,
                DROPEFFECT_COPY | DROPEFFECT_MOVE,
                &[
                    DragDropStep::Move {
                        hwnd,
                        pt: (10, 10),
                        key_state: MK_LBUTTON,
                    },
                    DragDropStep::Move {
                        hwnd,
                        pt: (20, 20),
                        key_state: MK_LBUTTON | MK_CONTROL,
                    },
                    DragDropStep::Drop {
                        hwnd,
                        pt: (20, 20),
                        key_state: MK_CONTROL,
                    },
                ],
            )
            .unwrap();
        assert_eq!(outcome.hresult, DRAGDROP_S_DROP);
        assert_eq!(outcome.effect, DROPEFFECT_COPY);
        assert_eq!(outcome.target_hwnd, Some(hwnd));
        assert_eq!(*log.lock().unwrap(), vec!["enter", "over", "drop"]);
        assert_eq!(
            *dropped.lock().unwrap(),
            vec![r"C:\Users\vida\notes.txt".to_string()]
        );
        assert_eq!(ole.revoke_drag_drop(hwnd), S_OK);

        ole.ole_uninitialize();
        ole.ole_uninitialize();
        assert!(!ole.is_initialized());
    }

    #[test]
    fn shlwapi_paths_urls_strings_and_registry() {
        assert_eq!(
            Shlwapi::path_canonicalize(r"C:\Windows\System32\..\SysWOW64\.\kernel32.dll"),
            r"C:\Windows\SysWOW64\kernel32.dll"
        );
        assert_eq!(
            Shlwapi::path_combine(r"C:\Users\vida", r"..\Public\Documents\readme.txt"),
            r"C:\Users\Public\Documents\readme.txt"
        );
        assert_eq!(
            Shlwapi::path_find_extension(r"C:\dir.v1\archive.tar.gz"),
            ".gz"
        );
        assert_eq!(
            Shlwapi::path_find_file_name(r"C:\Windows\notepad.exe"),
            "notepad.exe"
        );
        assert_eq!(
            Shlwapi::path_remove_file_spec(r"C:\Windows\notepad.exe"),
            r"C:\Windows"
        );
        assert_eq!(Shlwapi::path_remove_file_spec(r"C:\notepad.exe"), r"C:\");
        assert!(Shlwapi::path_is_relative(r"docs\index.html"));
        assert!(!Shlwapi::path_is_relative(r"C:\docs\index.html"));
        assert!(Shlwapi::path_match_spec("README.MD", "*.txt; *.md; *.rst"));
        assert!(!Shlwapi::path_match_spec("photo.png", "*.txt;*.md"));

        assert_eq!(
            Shlwapi::url_canonicalize("HTTPS://Example.COM/a/b/../c/./file name.html", URL_ESCAPE_UNSAFE).unwrap(),
            "https://Example.COM/a/c/file%20name.html"
        );
        assert_eq!(
            Shlwapi::url_combine("https://example.com/app/v1/index.html", "../v2/main.js", 0).unwrap(),
            "https://example.com/app/v2/main.js"
        );

        assert_eq!(
            Shlwapi::str_str_i("Welcome to VibeOS Desktop", "vibeos"),
            Some("VibeOS Desktop")
        );
        assert_eq!(Shlwapi::str_format_byte_size(512), "512 bytes");
        assert_eq!(Shlwapi::str_format_byte_size(1536), "1.50 KB");
        assert_eq!(Shlwapi::str_format_byte_size(15 * 1024 * 1024), "15.0 MB");

        let mut sh = Shlwapi::new();
        sh.set_reg_value(
            "HKLM",
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "SystemPath",
            RegValue::ExpandSz(r"%SystemRoot%\System32".into()),
        );
        assert_eq!(
            sh.sh_reg_get_value(
                "HKLM",
                r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
                "SystemPath",
                RRF_RT_REG_SZ
            ),
            Ok(RegValue::Sz(r"C:\Windows\System32".into()))
        );
        assert_eq!(
            sh.sh_reg_get_value(
                "HKLM",
                r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
                "SystemPath",
                RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND
            ),
            Ok(RegValue::ExpandSz(r"%SystemRoot%\System32".into()))
        );
    }
}
