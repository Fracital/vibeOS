//! Core COM / OLE32 runtime hot paths: `Guid` (`CLSID`/`IID`), `CoTaskMemAllocator`,
//! `ComApartmentRuntime` (`CoInitializeEx`, `CoCreateInstance`, `IUnknown_Set`),
//! `MemoryStream` (`IStream` over `HGLOBAL`), and `OleDragClipboard`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;

/// Win32 / COM `HRESULT` status code (`>= 0` indicates success, `< 0` indicates failure).
pub type HResult = i32;

/// Returns `true` when `hr` represents a COM success code (`SUCCEEDED(hr)`).
pub const fn succeeded(hr: HResult) -> bool {
    hr >= 0
}

/// Returns `true` when `hr` represents a COM failure code (`FAILED(hr)`).
pub const fn failed(hr: HResult) -> bool {
    hr < 0
}

pub const S_OK: HResult = 0x0000_0000;
pub const S_FALSE: HResult = 0x0000_0001;
pub const CO_S_NOTALLINTERFACES: HResult = 0x0008_0012;

pub const E_NOTIMPL: HResult = 0x8000_4001u32 as i32;
pub const E_NOINTERFACE: HResult = 0x8000_4002u32 as i32;
pub const E_POINTER: HResult = 0x8000_4003u32 as i32;
pub const E_ABORT: HResult = 0x8000_4004u32 as i32;
pub const E_FAIL: HResult = 0x8000_4005u32 as i32;
pub const E_UNEXPECTED: HResult = 0x8000_FFFFu32 as i32;
pub const E_ACCESSDENIED: HResult = 0x8007_0005u32 as i32;
pub const E_HANDLE: HResult = 0x8007_0006u32 as i32;
pub const E_OUTOFMEMORY: HResult = 0x8007_000Eu32 as i32;
pub const E_INVALIDARG: HResult = 0x8007_0057u32 as i32;

pub const RPC_E_CHANGED_MODE: HResult = 0x8001_0106u32 as i32;

pub const DISP_E_TYPEMISMATCH: HResult = 0x8002_0005u32 as i32;
pub const DISP_E_BADVARTYPE: HResult = 0x8002_0008u32 as i32;
pub const DISP_E_OVERFLOW: HResult = 0x8002_000Au32 as i32;
pub const DISP_E_BADINDEX: HResult = 0x8002_000Bu32 as i32;
pub const DISP_E_ARRAYISLOCKED: HResult = 0x8002_000Du32 as i32;

pub const STG_E_INVALIDFUNCTION: HResult = 0x8003_0001u32 as i32;
pub const STG_E_INVALIDPOINTER: HResult = 0x8003_0009u32 as i32;
pub const STG_E_SEEKERROR: HResult = 0x8003_0019u32 as i32;
pub const STG_E_MEDIUMFULL: HResult = 0x8003_0070u32 as i32;

pub const DRAGDROP_E_NOTREGISTERED: HResult = 0x8004_0100u32 as i32;
pub const DRAGDROP_E_ALREADYREGISTERED: HResult = 0x8004_0101u32 as i32;
pub const DRAGDROP_E_INVALIDHWND: HResult = 0x8004_0102u32 as i32;
pub const DRAGDROP_S_DROP: HResult = 0x0004_0100;
pub const DRAGDROP_S_CANCEL: HResult = 0x0004_0101;
pub const DRAGDROP_S_USEDEFAULTCURSORS: HResult = 0x0004_0102;

pub const CLASS_E_NOAGGREGATION: HResult = 0x8004_0110u32 as i32;
pub const CLASS_E_CLASSNOTAVAILABLE: HResult = 0x8004_0111u32 as i32;
pub const REGDB_E_CLASSNOTREG: HResult = 0x8004_0154u32 as i32;
pub const CLIPBRD_E_CANT_OPEN: HResult = 0x8004_01D0u32 as i32;
pub const CO_E_NOTINITIALIZED: HResult = 0x8004_01F0u32 as i32;
pub const CO_E_ALREADYINITIALIZED: HResult = 0x8004_01F1u32 as i32;
pub const CO_E_CLASSSTRING: HResult = 0x8004_01F3u32 as i32;
pub const CO_E_OBJNOTREG: HResult = 0x8004_01FBu32 as i32;

// ---------------------------------------------------------------------------
// GUID / CLSID / IID
// ---------------------------------------------------------------------------

/// 128-bit COM Globally Unique Identifier (`GUID` / `CLSID` / `IID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, PartialOrd, Ord)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

pub type Clsid = Guid;
pub type Iid = Guid;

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

    /// Encodes the GUID in standard Windows mixed-endian 16-byte wire format.
    pub const fn to_bytes_le(&self) -> [u8; 16] {
        let d1 = self.data1.to_le_bytes();
        let d2 = self.data2.to_le_bytes();
        let d3 = self.data3.to_le_bytes();
        [
            d1[0], d1[1], d1[2], d1[3], d2[0], d2[1], d3[0], d3[1], self.data4[0], self.data4[1],
            self.data4[2], self.data4[3], self.data4[4], self.data4[5], self.data4[6],
            self.data4[7],
        ]
    }

    /// Decodes a GUID from standard Windows mixed-endian 16-byte wire format.
    pub const fn from_bytes_le(b: [u8; 16]) -> Self {
        Self {
            data1: u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
            data2: u16::from_le_bytes([b[4], b[5]]),
            data3: u16::from_le_bytes([b[6], b[7]]),
            data4: [b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]],
        }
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

/// `CLSIDFromString` / `IIDFromString` parser.
///
/// Accepts `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}` (standard COM braced form)
/// and bare `XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX`.
pub fn clsid_from_string(s: &str) -> Result<Guid, HResult> {
    let trimmed = s.trim();
    let inner = if let Some(rest) = trimmed.strip_prefix('{') {
        rest.strip_suffix('}').ok_or(CO_E_CLASSSTRING)?
    } else {
        trimmed
    };

    let bytes = inner.as_bytes();
    if bytes.len() != 36
        || bytes[8] != b'-'
        || bytes[13] != b'-'
        || bytes[18] != b'-'
        || bytes[23] != b'-'
    {
        return Err(CO_E_CLASSSTRING);
    }

    let data1 = u32::from_str_radix(&inner[0..8], 16).map_err(|_| CO_E_CLASSSTRING)?;
    let data2 = u16::from_str_radix(&inner[9..13], 16).map_err(|_| CO_E_CLASSSTRING)?;
    let data3 = u16::from_str_radix(&inner[14..18], 16).map_err(|_| CO_E_CLASSSTRING)?;

    let mut data4 = [0u8; 8];
    data4[0] = u8::from_str_radix(&inner[19..21], 16).map_err(|_| CO_E_CLASSSTRING)?;
    data4[1] = u8::from_str_radix(&inner[21..23], 16).map_err(|_| CO_E_CLASSSTRING)?;
    for i in 0..6 {
        let start = 24 + i * 2;
        data4[2 + i] =
            u8::from_str_radix(&inner[start..start + 2], 16).map_err(|_| CO_E_CLASSSTRING)?;
    }

    Ok(Guid::new(data1, data2, data3, data4))
}

/// `StringFromGUID2`: formats a `Guid` as uppercase `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`.
pub fn string_from_guid2(guid: &Guid) -> String {
    guid.to_string()
}

/// `StringFromGUID2` into a caller-supplied UTF-16 buffer.
///
/// Returns the number of UTF-16 code units written (including the terminating NUL, always 39),
/// or `0` if `buf` is too small.
pub fn string_from_guid2_utf16(guid: &Guid, buf: &mut [u16]) -> usize {
    let text = guid.to_string();
    let needed = text.len() + 1;
    if buf.len() < needed {
        return 0;
    }
    for (idx, b) in text.bytes().enumerate() {
        buf[idx] = b as u16;
    }
    buf[text.len()] = 0;
    needed
}

/// `IsEqualGUID` / `IsEqualCLSID` / `IsEqualIID`.
pub const fn is_equal_guid(a: &Guid, b: &Guid) -> bool {
    a.data1 == b.data1
        && a.data2 == b.data2
        && a.data3 == b.data3
        && a.data4[0] == b.data4[0]
        && a.data4[1] == b.data4[1]
        && a.data4[2] == b.data4[2]
        && a.data4[3] == b.data4[3]
        && a.data4[4] == b.data4[4]
        && a.data4[5] == b.data4[5]
        && a.data4[6] == b.data4[6]
        && a.data4[7] == b.data4[7]
}

// Standard COM interface IDs (IIDs)
pub const IID_IUNKNOWN: Iid =
    Guid::new(0x0000_0000, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_ICLASSFACTORY: Iid =
    Guid::new(0x0000_0001, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_ISTREAM: Iid =
    Guid::new(0x0000_000C, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_IDISPATCH: Iid =
    Guid::new(0x0002_0400, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_IDATAOBJECT: Iid =
    Guid::new(0x0000_010E, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_IDROPSOURCE: Iid =
    Guid::new(0x0000_0121, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_IDROPTARGET: Iid =
    Guid::new(0x0000_0122, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);

// Shell / Explorer interface IDs
pub const IID_ITASKBARLIST: Iid =
    Guid::new(0x56FD_F342, 0xFD6D, 0x11D0, [0x95, 0x8A, 0x00, 0x60, 0x97, 0xC9, 0xA0, 0x90]);
pub const IID_ITASKBARLIST3: Iid =
    Guid::new(0xEA1A_FB91, 0x9E28, 0x4B86, [0x90, 0xE9, 0x9E, 0x9F, 0x8A, 0x5E, 0xEF, 0xAF]);
pub const IID_ISHELLLINKW: Iid =
    Guid::new(0x0002_14F9, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const IID_IKNOWNFOLDERMANAGER: Iid =
    Guid::new(0x8BE2_D872, 0x86AA, 0x4D47, [0xB7, 0x76, 0x32, 0xCC, 0xA4, 0x0C, 0x70, 0x18]);
pub const IID_IDROPTARGETHELPER: Iid =
    Guid::new(0x4657_278B, 0x411B, 0x11D2, [0x83, 0x9A, 0x00, 0xC0, 0x4F, 0xD9, 0x18, 0xD0]);
pub const IID_IFILEOPENDIALOG: Iid =
    Guid::new(0xD57C_7288, 0xD4AD, 0x4768, [0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60]);
pub const IID_IAPPLICATIONACTIVATIONMANAGER: Iid =
    Guid::new(0x2E94_1141, 0x7F97, 0x4756, [0xBA, 0x1D, 0x9D, 0xEC, 0xDE, 0x89, 0x4A, 0x3D]);

// Pre-registered Shell / Explorer CLSIDs
pub const CLSID_TASKBAR_LIST: Clsid =
    Guid::new(0x56FD_F344, 0xFD6D, 0x11D0, [0x95, 0x8A, 0x00, 0x60, 0x97, 0xC9, 0xA0, 0x90]);
pub const CLSID_SHELL_LINK: Clsid =
    Guid::new(0x0002_1401, 0x0000, 0x0000, [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
pub const CLSID_KNOWN_FOLDER_MANAGER: Clsid =
    Guid::new(0x4DF0_C730, 0xDF9D, 0x4AE3, [0x91, 0x53, 0xAA, 0x6B, 0x82, 0xE9, 0x79, 0x5A]);
pub const CLSID_DRAG_DROP_HELPER: Clsid =
    Guid::new(0x4657_278A, 0x411B, 0x11D2, [0x83, 0x9A, 0x00, 0xC0, 0x4F, 0xD9, 0x18, 0xD0]);
pub const CLSID_FILE_OPEN_DIALOG: Clsid =
    Guid::new(0xDC1C_5A9C, 0xE88A, 0x4DDE, [0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7]);
pub const CLSID_APPLICATION_ACTIVATION_MANAGER: Clsid =
    Guid::new(0x45BA_127D, 0x10A8, 0x46EA, [0x8A, 0xB7, 0x56, 0xEA, 0x90, 0x78, 0x94, 0x3C]);

// ---------------------------------------------------------------------------
// CoTaskMemAllocator
// ---------------------------------------------------------------------------

/// Synthetic pointer handle returned by `CoTaskMemAlloc` / `CoTaskMemRealloc` (`0` = NULL).
pub type CoTaskPtr = u64;

/// O(1) COM task memory allocator (`CoTaskMemAlloc`, `CoTaskMemRealloc`, `CoTaskMemFree`)
/// with double-free detection and monotonic 16-byte aligned addresses.
#[derive(Debug, Clone)]
pub struct CoTaskMemAllocator {
    next_addr: CoTaskPtr,
    live: HashMap<CoTaskPtr, Vec<u8>>,
    freed: HashSet<CoTaskPtr>,
    live_bytes: usize,
    double_free_count: u64,
}

impl Default for CoTaskMemAllocator {
    fn default() -> Self {
        Self::new()
    }
}

impl CoTaskMemAllocator {
    const BASE_ADDR: CoTaskPtr = 0x1000_0000;
    const ALIGN: CoTaskPtr = 16;

    pub fn new() -> Self {
        Self {
            next_addr: Self::BASE_ADDR,
            live: HashMap::new(),
            freed: HashSet::new(),
            live_bytes: 0,
            double_free_count: 0,
        }
    }

    /// `CoTaskMemAlloc(cb)`: allocates `size` zero-initialized bytes.
    /// Per COM `IMalloc` semantics, `size == 0` still returns a valid non-null pointer.
    pub fn co_task_mem_alloc(&mut self, size: usize) -> CoTaskPtr {
        let ptr = self.next_addr;
        let step = ((size as u64).max(1) + Self::ALIGN - 1) & !(Self::ALIGN - 1);
        self.next_addr = self.next_addr.saturating_add(step.max(Self::ALIGN));
        self.live.insert(ptr, vec![0u8; size]);
        self.live_bytes += size;
        ptr
    }

    /// `CoTaskMemRealloc(pv, cb)`:
    /// - `ptr == 0` allocates a new block of `new_size` bytes.
    /// - `new_size == 0` frees `ptr` and returns `0`.
    /// - Otherwise resizes the live block while preserving `min(old, new)` bytes.
    pub fn co_task_mem_realloc(&mut self, ptr: CoTaskPtr, new_size: usize) -> CoTaskPtr {
        if ptr == 0 {
            return self.co_task_mem_alloc(new_size);
        }
        if new_size == 0 {
            self.co_task_mem_free(ptr);
            return 0;
        }
        let Some(buf) = self.live.get_mut(&ptr) else {
            return 0;
        };
        let old_size = buf.len();
        buf.resize(new_size, 0);
        self.live_bytes = self.live_bytes + new_size - old_size;
        ptr
    }

    /// `CoTaskMemFree(pv)`:
    /// - `ptr == 0` is a safe no-op returning `true`.
    /// - Freeing a live block removes it in O(1) and returns `true`.
    /// - Freeing an already-freed block increments `double_free_count` and returns `false`.
    pub fn co_task_mem_free(&mut self, ptr: CoTaskPtr) -> bool {
        if ptr == 0 {
            return true;
        }
        if let Some(buf) = self.live.remove(&ptr) {
            self.live_bytes -= buf.len();
            self.freed.insert(ptr);
            return true;
        }
        if self.freed.contains(&ptr) {
            self.double_free_count += 1;
        }
        false
    }

    pub fn read(&self, ptr: CoTaskPtr) -> Option<&[u8]> {
        self.live.get(&ptr).map(Vec::as_slice)
    }

    pub fn read_mut(&mut self, ptr: CoTaskPtr) -> Option<&mut [u8]> {
        self.live.get_mut(&ptr).map(Vec::as_mut_slice)
    }

    pub fn write(&mut self, ptr: CoTaskPtr, data: &[u8]) -> bool {
        let Some(buf) = self.live.get_mut(&ptr) else {
            return false;
        };
        if data.len() > buf.len() {
            return false;
        }
        buf[..data.len()].copy_from_slice(data);
        true
    }

    pub fn alloc_size(&self, ptr: CoTaskPtr) -> Option<usize> {
        self.live.get(&ptr).map(Vec::len)
    }

    pub fn is_live(&self, ptr: CoTaskPtr) -> bool {
        self.live.contains_key(&ptr)
    }

    pub fn live_count(&self) -> usize {
        self.live.len()
    }

    pub fn live_bytes(&self) -> usize {
        self.live_bytes
    }

    pub fn double_free_count(&self) -> u64 {
        self.double_free_count
    }
}

// ---------------------------------------------------------------------------
// ComApartmentRuntime
// ---------------------------------------------------------------------------

pub const COINIT_MULTITHREADED: u32 = 0x0;
pub const COINIT_APARTMENTTHREADED: u32 = 0x2;
pub const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
pub const COINIT_SPEED_OVER_MEMORY: u32 = 0x8;

pub const CLSCTX_INPROC_SERVER: u32 = 0x1;
pub const CLSCTX_INPROC_HANDLER: u32 = 0x2;
pub const CLSCTX_LOCAL_SERVER: u32 = 0x4;
pub const CLSCTX_REMOTE_SERVER: u32 = 0x10;
pub const CLSCTX_ALL: u32 =
    CLSCTX_INPROC_SERVER | CLSCTX_INPROC_HANDLER | CLSCTX_LOCAL_SERVER | CLSCTX_REMOTE_SERVER;

pub const REGCLS_SINGLEUSE: u32 = 0;
pub const REGCLS_MULTIPLEUSE: u32 = 1;
pub const REGCLS_MULTI_SEPARATE: u32 = 2;
pub const REGCLS_SUSPENDED: u32 = 4;

pub type ThreadId = u32;
pub type ComObjectId = u64;
pub type ClassCookie = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApartmentMode {
    Sta,
    Mta,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ThreadApartment {
    mode: ApartmentMode,
    init_count: u32,
}

#[derive(Debug, Clone)]
pub struct ComObject {
    pub id: ComObjectId,
    pub clsid: Clsid,
    pub interfaces: Vec<Iid>,
    pub ref_count: u32,
    pub tag: String,
}

#[derive(Debug, Clone)]
pub struct ClassRegistration {
    pub cookie: ClassCookie,
    pub clsid: Clsid,
    pub factory_id: ComObjectId,
    pub cls_context: u32,
    pub flags: u32,
    pub supported_iids: Vec<Iid>,
    pub tag: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MultiQiResult {
    pub iid: Iid,
    pub object: ComObjectId,
    pub hr: HResult,
}

/// COM apartment runtime (`CoInitializeEx`, `CoUninitialize`, `CoRegisterClassObject`,
/// `CoRevokeClassObject`, `CoGetClassObject`, `CoCreateInstance`, `CoCreateInstanceEx`,
/// and `IUnknown` reference counting + `IUnknown_Set`).
#[derive(Debug, Clone)]
pub struct ComApartmentRuntime {
    apartments: HashMap<ThreadId, ThreadApartment>,
    classes: HashMap<Clsid, ClassRegistration>,
    cookies: HashMap<ClassCookie, Clsid>,
    objects: HashMap<ComObjectId, ComObject>,
    next_object_id: ComObjectId,
    next_cookie: ClassCookie,
}

impl Default for ComApartmentRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl ComApartmentRuntime {
    pub fn new() -> Self {
        let mut rt = Self {
            apartments: HashMap::new(),
            classes: HashMap::new(),
            cookies: HashMap::new(),
            objects: HashMap::new(),
            next_object_id: 1,
            next_cookie: 1,
        };
        rt.register_builtin_shell_classes();
        rt
    }

    fn register_builtin_shell_classes(&mut self) {
        let builtins: &[(Clsid, &str, &[Iid])] = &[
            (
                CLSID_TASKBAR_LIST,
                "CLSID_TaskbarList",
                &[IID_IUNKNOWN, IID_ITASKBARLIST, IID_ITASKBARLIST3],
            ),
            (
                CLSID_SHELL_LINK,
                "CLSID_ShellLink",
                &[IID_IUNKNOWN, IID_ISHELLLINKW],
            ),
            (
                CLSID_KNOWN_FOLDER_MANAGER,
                "CLSID_KnownFolderManager",
                &[IID_IUNKNOWN, IID_IKNOWNFOLDERMANAGER],
            ),
            (
                CLSID_DRAG_DROP_HELPER,
                "CLSID_DragDropHelper",
                &[IID_IUNKNOWN, IID_IDROPTARGETHELPER],
            ),
            (
                CLSID_FILE_OPEN_DIALOG,
                "CLSID_FileOpenDialog",
                &[IID_IUNKNOWN, IID_IFILEOPENDIALOG],
            ),
            (
                CLSID_APPLICATION_ACTIVATION_MANAGER,
                "CLSID_ApplicationActivationManager",
                &[IID_IUNKNOWN, IID_IAPPLICATIONACTIVATIONMANAGER],
            ),
        ];

        for &(clsid, name, iids) in builtins {
            let factory_id = self.alloc_object(
                clsid,
                vec![IID_IUNKNOWN, IID_ICLASSFACTORY],
                format!("{name}::ClassFactory"),
            );
            let _ = self.co_register_class_object_named(
                clsid,
                factory_id,
                CLSCTX_INPROC_SERVER | CLSCTX_LOCAL_SERVER,
                REGCLS_MULTIPLEUSE,
                iids.to_vec(),
                name.to_string(),
            );
        }
    }

    fn alloc_object(&mut self, clsid: Clsid, mut interfaces: Vec<Iid>, tag: String) -> ComObjectId {
        if !interfaces.iter().any(|id| is_equal_guid(id, &IID_IUNKNOWN)) {
            interfaces.insert(0, IID_IUNKNOWN);
        }
        let id = self.next_object_id;
        self.next_object_id += 1;
        self.objects.insert(
            id,
            ComObject {
                id,
                clsid,
                interfaces,
                ref_count: 1,
                tag,
            },
        );
        id
    }

    /// `CoInitializeEx(NULL, dwCoInit)` for thread `tid`.
    ///
    /// Returns `S_OK` on first init, `S_FALSE` on matching re-init, or
    /// `RPC_E_CHANGED_MODE` if the thread already joined the opposite apartment model.
    pub fn co_initialize_ex(&mut self, tid: ThreadId, dw_co_init: u32) -> HResult {
        let requested = if (dw_co_init & COINIT_APARTMENTTHREADED) != 0 {
            ApartmentMode::Sta
        } else {
            ApartmentMode::Mta
        };

        if let Some(entry) = self.apartments.get_mut(&tid) {
            if entry.mode != requested {
                return RPC_E_CHANGED_MODE;
            }
            entry.init_count = entry.init_count.saturating_add(1);
            return S_FALSE;
        }

        self.apartments.insert(
            tid,
            ThreadApartment {
                mode: requested,
                init_count: 1,
            },
        );
        S_OK
    }

    /// `CoUninitialize()` for thread `tid`. Returns `true` if the thread was initialized.
    pub fn co_uninitialize(&mut self, tid: ThreadId) -> bool {
        let Some(entry) = self.apartments.get_mut(&tid) else {
            return false;
        };
        if entry.init_count <= 1 {
            self.apartments.remove(&tid);
        } else {
            entry.init_count -= 1;
        }
        true
    }

    pub fn apartment_mode(&self, tid: ThreadId) -> Option<ApartmentMode> {
        self.apartments.get(&tid).map(|a| a.mode)
    }

    pub fn apartment_init_count(&self, tid: ThreadId) -> u32 {
        self.apartments.get(&tid).map_or(0, |a| a.init_count)
    }

    /// `CoRegisterClassObject`: registers a class factory for `clsid` and returns its revoke cookie.
    pub fn co_register_class_object(
        &mut self,
        clsid: Clsid,
        factory_id: ComObjectId,
        cls_context: u32,
        flags: u32,
        supported_iids: Vec<Iid>,
    ) -> Result<ClassCookie, HResult> {
        self.co_register_class_object_named(
            clsid,
            factory_id,
            cls_context,
            flags,
            supported_iids,
            format!("CustomClass({})", string_from_guid2(&clsid)),
        )
    }

    fn co_register_class_object_named(
        &mut self,
        clsid: Clsid,
        factory_id: ComObjectId,
        cls_context: u32,
        flags: u32,
        mut supported_iids: Vec<Iid>,
        tag: String,
    ) -> Result<ClassCookie, HResult> {
        if factory_id == 0 || !self.objects.contains_key(&factory_id) {
            return Err(E_INVALIDARG);
        }
        if !supported_iids
            .iter()
            .any(|id| is_equal_guid(id, &IID_IUNKNOWN))
        {
            supported_iids.insert(0, IID_IUNKNOWN);
        }
        let cookie = self.next_cookie;
        self.next_cookie += 1;

        // Hold an internal COM reference on the registered factory object.
        self.add_ref(factory_id);

        if let Some(old) = self.classes.insert(
            clsid,
            ClassRegistration {
                cookie,
                clsid,
                factory_id,
                cls_context,
                flags,
                supported_iids,
                tag,
            },
        ) {
            self.cookies.remove(&old.cookie);
            self.release(old.factory_id);
        }
        self.cookies.insert(cookie, clsid);
        Ok(cookie)
    }

    /// `CoRevokeClassObject(dwRegister)`.
    pub fn co_revoke_class_object(&mut self, cookie: ClassCookie) -> HResult {
        let Some(clsid) = self.cookies.remove(&cookie) else {
            return E_INVALIDARG;
        };
        if let Some(reg) = self.classes.remove(&clsid) {
            self.release(reg.factory_id);
        }
        S_OK
    }

    /// `CoGetClassObject(rclsid, dwClsContext, NULL, riid, ppv)`.
    pub fn co_get_class_object(
        &mut self,
        tid: ThreadId,
        clsid: &Clsid,
        cls_context: u32,
        riid: &Iid,
    ) -> Result<ComObjectId, HResult> {
        if !self.apartments.contains_key(&tid) {
            return Err(CO_E_NOTINITIALIZED);
        }
        let reg = self.classes.get(clsid).ok_or(REGDB_E_CLASSNOTREG)?;
        if cls_context != 0 && (reg.cls_context & cls_context) == 0 {
            return Err(REGDB_E_CLASSNOTREG);
        }
        let factory_id = reg.factory_id;
        self.query_interface(factory_id, riid)
    }

    /// `CoCreateInstance(rclsid, pUnkOuter, dwClsContext, riid, ppv)`.
    pub fn co_create_instance(
        &mut self,
        tid: ThreadId,
        clsid: &Clsid,
        outer: ComObjectId,
        cls_context: u32,
        riid: &Iid,
    ) -> Result<ComObjectId, HResult> {
        if !self.apartments.contains_key(&tid) {
            return Err(CO_E_NOTINITIALIZED);
        }
        if outer != 0 && !is_equal_guid(riid, &IID_IUNKNOWN) {
            return Err(CLASS_E_NOAGGREGATION);
        }
        let reg = self.classes.get(clsid).ok_or(REGDB_E_CLASSNOTREG)?.clone();
        if cls_context != 0 && (reg.cls_context & cls_context) == 0 {
            return Err(REGDB_E_CLASSNOTREG);
        }
        if !reg
            .supported_iids
            .iter()
            .any(|supported| is_equal_guid(supported, riid))
        {
            return Err(E_NOINTERFACE);
        }
        let id = self.alloc_object(*clsid, reg.supported_iids, reg.tag);
        Ok(id)
    }

    /// `CoCreateInstanceEx(rclsid, pUnkOuter, dwClsContext, NULL, cmq, pResults)`.
    ///
    /// Returns `(overall_hr, results)` where `overall_hr` is `S_OK` when every
    /// requested interface succeeded, `CO_S_NOTALLINTERFACES` when some succeeded,
    /// or `E_NOINTERFACE` when none succeeded.
    pub fn co_create_instance_ex(
        &mut self,
        tid: ThreadId,
        clsid: &Clsid,
        outer: ComObjectId,
        cls_context: u32,
        iids: &[Iid],
    ) -> Result<(HResult, Vec<MultiQiResult>), HResult> {
        if iids.is_empty() {
            return Err(E_INVALIDARG);
        }
        if !self.apartments.contains_key(&tid) {
            return Err(CO_E_NOTINITIALIZED);
        }
        if outer != 0 {
            return Err(CLASS_E_NOAGGREGATION);
        }
        let reg = self.classes.get(clsid).ok_or(REGDB_E_CLASSNOTREG)?.clone();
        if cls_context != 0 && (reg.cls_context & cls_context) == 0 {
            return Err(REGDB_E_CLASSNOTREG);
        }

        let obj_id = self.alloc_object(*clsid, reg.supported_iids, reg.tag);
        let mut results = Vec::with_capacity(iids.len());
        let mut ok_count = 0usize;

        for &iid in iids {
            match self.query_interface(obj_id, &iid) {
                Ok(ptr) => {
                    ok_count += 1;
                    results.push(MultiQiResult {
                        iid,
                        object: ptr,
                        hr: S_OK,
                    });
                }
                Err(hr) => {
                    results.push(MultiQiResult {
                        iid,
                        object: 0,
                        hr,
                    });
                }
            }
        }

        // Release the initial construction reference; callers own the QI references.
        self.release(obj_id);

        let overall = if ok_count == iids.len() {
            S_OK
        } else if ok_count > 0 {
            CO_S_NOTALLINTERFACES
        } else {
            E_NOINTERFACE
        };
        Ok((overall, results))
    }

    /// Creates a standalone COM object directly (for custom factories or test objects).
    pub fn create_custom_object(
        &mut self,
        clsid: Clsid,
        interfaces: Vec<Iid>,
        tag: impl Into<String>,
    ) -> ComObjectId {
        self.alloc_object(clsid, interfaces, tag.into())
    }

    /// `IUnknown::AddRef`. Returns the new reference count (or `0` if invalid).
    pub fn add_ref(&mut self, obj: ComObjectId) -> u32 {
        let Some(entry) = self.objects.get_mut(&obj) else {
            return 0;
        };
        entry.ref_count = entry.ref_count.saturating_add(1);
        entry.ref_count
    }

    /// `IUnknown::Release`. Destroys the object when the reference count reaches `0`.
    pub fn release(&mut self, obj: ComObjectId) -> u32 {
        let Some(entry) = self.objects.get_mut(&obj) else {
            return 0;
        };
        if entry.ref_count <= 1 {
            self.objects.remove(&obj);
            return 0;
        }
        entry.ref_count -= 1;
        entry.ref_count
    }

    /// `IUnknown::QueryInterface`. Increments refcount on success.
    pub fn query_interface(&mut self, obj: ComObjectId, riid: &Iid) -> Result<ComObjectId, HResult> {
        let supported = self
            .objects
            .get(&obj)
            .ok_or(E_POINTER)?
            .interfaces
            .iter()
            .any(|id| is_equal_guid(id, riid));
        if !supported {
            return Err(E_NOINTERFACE);
        }
        self.add_ref(obj);
        Ok(obj)
    }

    /// `IUnknown_Set(ppunk, punk)`:
    /// AddRefs `new_obj` before releasing the previous `*target` so self-assignment
    /// with a refcount of 1 never destroys the live object.
    pub fn iunknown_set(&mut self, target: &mut ComObjectId, new_obj: ComObjectId) {
        if new_obj != 0 {
            self.add_ref(new_obj);
        }
        let old = *target;
        *target = new_obj;
        if old != 0 {
            self.release(old);
        }
    }

    pub fn ref_count(&self, obj: ComObjectId) -> u32 {
        self.objects.get(&obj).map_or(0, |o| o.ref_count)
    }

    pub fn get_object(&self, obj: ComObjectId) -> Option<&ComObject> {
        self.objects.get(&obj)
    }

    pub fn live_object_count(&self) -> usize {
        self.objects.len()
    }
}

// ---------------------------------------------------------------------------
// MemoryStream (IStream over HGLOBAL)
// ---------------------------------------------------------------------------

pub type HGlobal = u64;

pub const STREAM_SEEK_SET: u32 = 0;
pub const STREAM_SEEK_CUR: u32 = 1;
pub const STREAM_SEEK_END: u32 = 2;

pub const STGTY_STREAM: u32 = 2;

/// Subset of COM `STATSTG` returned by `IStream::Stat`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatStg {
    pub name: String,
    pub stg_type: u32,
    pub cb_size: u64,
    pub mode: u32,
}

/// In-memory `IStream` backed by an `HGLOBAL` (`CreateStreamOnHGlobal` / `GetHGlobalFromStream`).
#[derive(Debug, Clone)]
pub struct MemoryStream {
    hglobal: HGlobal,
    data: Vec<u8>,
    pos: u64,
    delete_on_release: bool,
    ref_count: u32,
}

impl MemoryStream {
    /// `CreateStreamOnHGlobal(hGlobal, fDeleteOnRelease, ppstm)`.
    pub fn create_stream_on_hglobal(
        hglobal: HGlobal,
        initial_data: Vec<u8>,
        delete_on_release: bool,
    ) -> Self {
        Self {
            hglobal,
            data: initial_data,
            pos: 0,
            delete_on_release,
            ref_count: 1,
        }
    }

    /// `GetHGlobalFromStream(pstm, phglobal)`.
    pub fn get_hglobal_from_stream(&self) -> HGlobal {
        self.hglobal
    }

    pub fn delete_on_release(&self) -> bool {
        self.delete_on_release
    }

    pub fn add_ref(&mut self) -> u32 {
        self.ref_count = self.ref_count.saturating_add(1);
        self.ref_count
    }

    pub fn release(&mut self) -> u32 {
        self.ref_count = self.ref_count.saturating_sub(1);
        self.ref_count
    }

    pub fn ref_count(&self) -> u32 {
        self.ref_count
    }

    /// `IStream::Read`: copies up to `buf.len()` bytes from the current position.
    /// Returns `S_OK` if `buf` was completely filled, or `S_FALSE` on EOF.
    pub fn read(&mut self, buf: &mut [u8]) -> (HResult, usize) {
        if buf.is_empty() {
            return (S_OK, 0);
        }
        let pos = self.pos as usize;
        if pos >= self.data.len() {
            return (S_FALSE, 0);
        }
        let avail = self.data.len() - pos;
        let to_read = avail.min(buf.len());
        buf[..to_read].copy_from_slice(&self.data[pos..pos + to_read]);
        self.pos += to_read as u64;
        let hr = if to_read == buf.len() { S_OK } else { S_FALSE };
        (hr, to_read)
    }

    /// `IStream::Write`: writes `src` at the current seek position, extending the stream if needed.
    pub fn write(&mut self, src: &[u8]) -> (HResult, usize) {
        if src.is_empty() {
            return (S_OK, 0);
        }
        let start = self.pos as usize;
        let Some(end) = start.checked_add(src.len()) else {
            return (STG_E_MEDIUMFULL, 0);
        };
        if end > self.data.len() {
            self.data.resize(end, 0);
        }
        self.data[start..end].copy_from_slice(src);
        self.pos = end as u64;
        (S_OK, src.len())
    }

    /// `IStream::Seek`: moves the stream cursor relative to `STREAM_SEEK_SET`, `CUR`, or `END`.
    pub fn seek(&mut self, dlib_move: i64, origin: u32) -> Result<u64, HResult> {
        let base: i128 = match origin {
            STREAM_SEEK_SET => 0,
            STREAM_SEEK_CUR => self.pos as i128,
            STREAM_SEEK_END => self.data.len() as i128,
            _ => return Err(STG_E_INVALIDFUNCTION),
        };
        let next = base + dlib_move as i128;
        if next < 0 || next > u64::MAX as i128 {
            return Err(STG_E_SEEKERROR);
        }
        self.pos = next as u64;
        Ok(self.pos)
    }

    /// `IStream::SetSize`: truncates or zero-extends the stream without moving the cursor.
    pub fn set_size(&mut self, new_size: u64) -> HResult {
        let Ok(len) = usize::try_from(new_size) else {
            return STG_E_MEDIUMFULL;
        };
        self.data.resize(len, 0);
        S_OK
    }

    /// `IStream::Stat`.
    pub fn stat(&self) -> StatStg {
        StatStg {
            name: String::new(),
            stg_type: STGTY_STREAM,
            cb_size: self.data.len() as u64,
            mode: 0,
        }
    }

    /// `IStream::Clone`: creates a stream clone with an independent seek cursor.
    pub fn clone_stream(&self) -> Self {
        Self {
            hglobal: self.hglobal,
            data: self.data.clone(),
            pos: self.pos,
            delete_on_release: false,
            ref_count: 1,
        }
    }

    pub fn data(&self) -> &[u8] {
        &self.data
    }

    pub fn position(&self) -> u64 {
        self.pos
    }
}

// ---------------------------------------------------------------------------
// OleDragClipboard
// ---------------------------------------------------------------------------

pub type Hwnd = u64;

pub const DROPEFFECT_NONE: u32 = 0;
pub const DROPEFFECT_COPY: u32 = 1;
pub const DROPEFFECT_MOVE: u32 = 2;
pub const DROPEFFECT_LINK: u32 = 4;
pub const DROPEFFECT_SCROLL: u32 = 0x8000_0000;

pub const CF_TEXT: u32 = 1;
pub const CF_BITMAP: u32 = 2;
pub const CF_UNICODETEXT: u32 = 13;
pub const CF_HDROP: u32 = 15;

/// Lightweight OLE `IDataObject` payload keyed by Win32 clipboard format IDs (`CF_*`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ClipboardDataObject {
    pub id: ComObjectId,
    pub formats: BTreeMap<u32, Vec<u8>>,
}

impl ClipboardDataObject {
    pub fn new(id: ComObjectId) -> Self {
        Self {
            id,
            formats: BTreeMap::new(),
        }
    }

    pub fn with_format(mut self, format: u32, data: Vec<u8>) -> Self {
        self.formats.insert(format, data);
        self
    }

    pub fn get_format(&self, format: u32) -> Option<&[u8]> {
        self.formats.get(&format).map(Vec::as_slice)
    }
}

/// OLE drag-and-drop registration table and clipboard host
/// (`RegisterDragDrop`, `RevokeDragDrop`, `DoDragDrop`, `OleGetClipboard`,
/// `OleSetClipboard`, `OleFlushClipboard`).
#[derive(Debug, Clone, Default)]
pub struct OleDragClipboard {
    drop_targets: HashMap<Hwnd, ComObjectId>,
    clipboard_owner: Option<ComObjectId>,
    clipboard_data: BTreeMap<u32, Vec<u8>>,
    flushed: bool,
}

impl OleDragClipboard {
    pub fn new() -> Self {
        Self::default()
    }

    /// `RegisterDragDrop(hwnd, pDropTarget)`.
    pub fn register_drag_drop(&mut self, hwnd: Hwnd, drop_target: ComObjectId) -> HResult {
        if hwnd == 0 {
            return DRAGDROP_E_INVALIDHWND;
        }
        if drop_target == 0 {
            return E_INVALIDARG;
        }
        if self.drop_targets.contains_key(&hwnd) {
            return DRAGDROP_E_ALREADYREGISTERED;
        }
        self.drop_targets.insert(hwnd, drop_target);
        S_OK
    }

    /// `RevokeDragDrop(hwnd)`.
    pub fn revoke_drag_drop(&mut self, hwnd: Hwnd) -> HResult {
        if hwnd == 0 {
            return DRAGDROP_E_INVALIDHWND;
        }
        if self.drop_targets.remove(&hwnd).is_none() {
            return DRAGDROP_E_NOTREGISTERED;
        }
        S_OK
    }

    pub fn drop_target_for(&self, hwnd: Hwnd) -> Option<ComObjectId> {
        self.drop_targets.get(&hwnd).copied()
    }

    /// `DoDragDrop(pDataObj, pDropSource, dwOKEffects, pdwEffect)`.
    ///
    /// Resolves the drop against `target_hwnd`: if `target_hwnd` has a registered
    /// drop target and `ok_effects` allows a valid effect, returns `(DRAGDROP_S_DROP, effect)`.
    /// Otherwise returns `(DRAGDROP_S_CANCEL, DROPEFFECT_NONE)`.
    pub fn do_drag_drop(
        &self,
        data_obj: ComObjectId,
        drop_source: ComObjectId,
        target_hwnd: Hwnd,
        ok_effects: u32,
    ) -> (HResult, u32) {
        if data_obj == 0 || drop_source == 0 {
            return (E_INVALIDARG, DROPEFFECT_NONE);
        }
        if !self.drop_targets.contains_key(&target_hwnd) || ok_effects == DROPEFFECT_NONE {
            return (DRAGDROP_S_CANCEL, DROPEFFECT_NONE);
        }
        let chosen = if (ok_effects & DROPEFFECT_COPY) != 0 {
            DROPEFFECT_COPY
        } else if (ok_effects & DROPEFFECT_MOVE) != 0 {
            DROPEFFECT_MOVE
        } else if (ok_effects & DROPEFFECT_LINK) != 0 {
            DROPEFFECT_LINK
        } else {
            return (DRAGDROP_S_CANCEL, DROPEFFECT_NONE);
        };
        (DRAGDROP_S_DROP, chosen)
    }

    /// `OleSetClipboard(pDataObj)`: `Some(obj)` publishes data to the OLE clipboard;
    /// `None` clears the clipboard.
    pub fn ole_set_clipboard(&mut self, data_obj: Option<ClipboardDataObject>) -> HResult {
        match data_obj {
            Some(obj) => {
                self.clipboard_owner = Some(obj.id);
                self.clipboard_data = obj.formats;
                self.flushed = false;
                S_OK
            }
            None => {
                self.clipboard_owner = None;
                self.clipboard_data.clear();
                self.flushed = false;
                S_OK
            }
        }
    }

    /// `OleGetClipboard(ppDataObj)`: retrieves a snapshot `IDataObject` of the current clipboard.
    pub fn ole_get_clipboard(&self) -> Result<ClipboardDataObject, HResult> {
        Ok(ClipboardDataObject {
            id: self.clipboard_owner.unwrap_or(0),
            formats: self.clipboard_data.clone(),
        })
    }

    /// `OleFlushClipboard()`: detaches the source `IDataObject` while preserving
    /// rendered clipboard formats for future pastes.
    pub fn ole_flush_clipboard(&mut self) -> HResult {
        self.clipboard_owner = None;
        self.flushed = true;
        S_OK
    }

    /// `OleIsCurrentClipboard(pDataObj)`.
    pub fn ole_is_current_clipboard(&self, data_obj: ComObjectId) -> HResult {
        if self.clipboard_owner == Some(data_obj) {
            S_OK
        } else {
            S_FALSE
        }
    }

    pub fn is_flushed(&self) -> bool {
        self.flushed
    }
}
