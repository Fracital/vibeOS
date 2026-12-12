//! Win32 module loader + PE resources, virtual file I/O + Win32 wildcard globbing,
//! and time / environment / error / code-page conversion host.
//!
//! Zero-dependency, `#![forbid(unsafe_code)]`, 1:1 Win32 semantics for
//! `kernel32.dll`, `kernelbase.dll`, and `ntdll.dll`.

use std::collections::{BTreeMap, HashMap};

// ============================================================================
// Common Win32 error codes
// ============================================================================

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_PATH_NOT_FOUND: u32 = 3;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_NOT_ENOUGH_MEMORY: u32 = 8;
pub const ERROR_NO_MORE_FILES: u32 = 18;
pub const ERROR_SHARING_VIOLATION: u32 = 32;
pub const ERROR_FILE_EXISTS: u32 = 80;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_MOD_NOT_FOUND: u32 = 126;
pub const ERROR_PROC_NOT_FOUND: u32 = 127;
pub const ERROR_DIR_NOT_EMPTY: u32 = 145;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_ENVVAR_NOT_FOUND: u32 = 203;
pub const ERROR_NO_UNICODE_TRANSLATION: u32 = 1113;

// ============================================================================
// ModuleLoader: LoadLibraryExW, GetProcAddress, DllDirectory, Resources
// ============================================================================

pub type HModule = u64;
pub type HResource = u64;
pub type HGlobal = u64;
pub type DllDirCookie = u64;

pub const LOAD_LIBRARY_AS_DATAFILE: u32 = 0x0000_0002;
pub const LOAD_WITH_ALTERED_SEARCH_PATH: u32 = 0x0000_0008;
pub const LOAD_IGNORE_CODE_AUTHZ_LEVEL: u32 = 0x0000_0010;
pub const LOAD_LIBRARY_AS_IMAGE_RESOURCE: u32 = 0x0000_0020;
pub const LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE: u32 = 0x0000_0040;
pub const LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR: u32 = 0x0000_0100;
pub const LOAD_LIBRARY_SEARCH_APPLICATION_DIR: u32 = 0x0000_0200;
pub const LOAD_LIBRARY_SEARCH_USER_DIRS: u32 = 0x0000_0400;
pub const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x0000_0800;
pub const LOAD_LIBRARY_SEARCH_DEFAULT_DIRS: u32 = 0x0000_1000;

pub const RT_CURSOR: u16 = 1;
pub const RT_BITMAP: u16 = 2;
pub const RT_ICON: u16 = 3;
pub const RT_MENU: u16 = 4;
pub const RT_DIALOG: u16 = 5;
pub const RT_STRING: u16 = 6;
pub const RT_RCDATA: u16 = 10;
pub const RT_MESSAGETABLE: u16 = 11;
pub const RT_GROUP_ICON: u16 = 14;
pub const RT_VERSION: u16 = 16;
pub const RT_MANIFEST: u16 = 24;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProcLookup<'a> {
    ByName(&'a str),
    ByOrdinal(u16),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResourceId {
    Int(u16),
    Name(String),
}

impl ResourceId {
    fn matches(&self, other: &ResourceId) -> bool {
        match (self, other) {
            (ResourceId::Int(a), ResourceId::Int(b)) => a == b,
            (ResourceId::Name(a), ResourceId::Name(b)) => a.eq_ignore_ascii_case(b),
            _ => false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ModuleExport {
    pub name: Option<String>,
    pub ordinal: u16,
    pub address: u64,
    pub forwarder: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ModuleResource {
    pub res_type: ResourceId,
    pub res_name: ResourceId,
    pub lang_id: u16,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct ModuleImage {
    pub file_name: String,
    pub full_path: String,
    pub base_address: HModule,
    pub exports: Vec<ModuleExport>,
    pub resources: Vec<ModuleResource>,
    pub pinned: bool,
}

#[derive(Debug, Clone)]
struct LoadedModule {
    image: ModuleImage,
    ref_count: u32,
    #[allow(dead_code)]
    load_flags: u32,
}

#[derive(Debug, Clone)]
struct ResourceRef {
    module: HModule,
    resource_index: usize,
}

fn normalize_win_sep(path: &str) -> String {
    path.replace('/', "\\")
}

fn ensure_dll_extension(name: &str) -> String {
    if let Some(stripped) = name.strip_suffix('.') {
        // Win32: trailing dot suppresses automatic ".dll" suffix.
        return stripped.to_string();
    }
    let leaf = name.rsplit(['\\', '/']).next().unwrap_or(name);
    if leaf.contains('.') {
        name.to_string()
    } else {
        format!("{name}.dll")
    }
}

fn join_win_dir(dir: &str, file: &str) -> String {
    let d = normalize_win_sep(dir);
    let trimmed = d.trim_end_matches('\\');
    format!("{trimmed}\\{file}")
}

/// Manages DLL loading, reference counting, search directories, export lookup,
/// and PE resource handles (`FindResourceW`/`LoadResource`/`LockResource`/`SizeofResource`).
#[derive(Debug, Clone)]
pub struct ModuleLoader {
    /// Registered module images available to load, keyed by lowercase full path.
    catalog: HashMap<String, ModuleImage>,
    /// Currently loaded modules keyed by `HModule` (base address).
    loaded: BTreeMap<HModule, LoadedModule>,
    main_module: Option<HModule>,
    application_dir: String,
    system_dir: String,
    dll_directory: Option<String>,
    next_dir_cookie: DllDirCookie,
    user_dll_dirs: Vec<(DllDirCookie, String)>,
    next_res_handle: HResource,
    res_handles: BTreeMap<HResource, ResourceRef>,
    next_global_handle: HGlobal,
    loaded_resources: BTreeMap<HGlobal, ResourceRef>,
}

impl Default for ModuleLoader {
    fn default() -> Self {
        Self::new()
    }
}

impl ModuleLoader {
    pub fn new() -> Self {
        Self {
            catalog: HashMap::new(),
            loaded: BTreeMap::new(),
            main_module: None,
            application_dir: "C:\\App".to_string(),
            system_dir: "C:\\Windows\\System32".to_string(),
            dll_directory: None,
            next_dir_cookie: 1,
            user_dll_dirs: Vec::new(),
            next_res_handle: 0x0010_0001,
            res_handles: BTreeMap::new(),
            next_global_handle: 0x0020_0001,
            loaded_resources: BTreeMap::new(),
        }
    }

    pub fn set_application_dir(&mut self, dir: &str) {
        self.application_dir = normalize_win_sep(dir);
    }

    pub fn set_system_dir(&mut self, dir: &str) {
        self.system_dir = normalize_win_sep(dir);
    }

    /// Registers a PE image in the virtual loader catalog so `LoadLibraryExW` can find it.
    pub fn register_image(&mut self, mut image: ModuleImage) {
        image.full_path = normalize_win_sep(&image.full_path);
        self.catalog
            .insert(image.full_path.to_ascii_lowercase(), image);
    }

    /// Loads an image directly as the main executable (`GetModuleHandleW(None)`).
    pub fn load_main_module(&mut self, mut image: ModuleImage) -> HModule {
        image.full_path = normalize_win_sep(&image.full_path);
        let base = image.base_address;
        self.catalog
            .insert(image.full_path.to_ascii_lowercase(), image.clone());
        self.loaded.insert(
            base,
            LoadedModule {
                image,
                ref_count: 1,
                load_flags: 0,
            },
        );
        self.main_module = Some(base);
        base
    }

    /// `AddDllDirectory`
    pub fn add_dll_directory(&mut self, dir: &str) -> DllDirCookie {
        let cookie = self.next_dir_cookie;
        self.next_dir_cookie += 1;
        self.user_dll_dirs.push((cookie, normalize_win_sep(dir)));
        cookie
    }

    /// `RemoveDllDirectory`
    pub fn remove_dll_directory(&mut self, cookie: DllDirCookie) -> bool {
        if let Some(pos) = self.user_dll_dirs.iter().position(|(c, _)| *c == cookie) {
            self.user_dll_dirs.remove(pos);
            true
        } else {
            false
        }
    }

    /// `SetDllDirectoryW`
    pub fn set_dll_directory_w(&mut self, path: Option<&str>) -> bool {
        self.dll_directory = match path {
            None => None,
            Some("") => Some(String::new()),
            Some(p) => Some(normalize_win_sep(p)),
        };
        true
    }

    fn find_loaded_by_name(&self, query: &str) -> Option<HModule> {
        let q_norm = normalize_win_sep(&ensure_dll_extension(query));
        let has_sep = q_norm.contains('\\') || q_norm.contains(':');
        for (&base, m) in &self.loaded {
            if has_sep {
                if m.image.full_path.eq_ignore_ascii_case(&q_norm) {
                    return Some(base);
                }
            } else if m.image.file_name.eq_ignore_ascii_case(&q_norm) {
                return Some(base);
            }
        }
        None
    }

    fn resolve_image(&self, name: &str, flags: u32) -> Option<ModuleImage> {
        let norm = normalize_win_sep(&ensure_dll_extension(name));
        let has_sep = norm.contains('\\') || norm.contains(':');
        if has_sep {
            return self.catalog.get(&norm.to_ascii_lowercase()).cloned();
        }

        let mut search_dirs: Vec<String> = Vec::new();
        let restricted = (flags
            & (LOAD_LIBRARY_SEARCH_APPLICATION_DIR
                | LOAD_LIBRARY_SEARCH_USER_DIRS
                | LOAD_LIBRARY_SEARCH_SYSTEM32
                | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS))
            != 0;

        if restricted {
            let default_dirs = (flags & LOAD_LIBRARY_SEARCH_DEFAULT_DIRS) != 0;
            if default_dirs || (flags & LOAD_LIBRARY_SEARCH_APPLICATION_DIR) != 0 {
                search_dirs.push(self.application_dir.clone());
            }
            if default_dirs || (flags & LOAD_LIBRARY_SEARCH_USER_DIRS) != 0 {
                for (_, dir) in self.user_dll_dirs.iter().rev() {
                    search_dirs.push(dir.clone());
                }
                if let Some(ref d) = self.dll_directory {
                    if !d.is_empty() {
                        search_dirs.push(d.clone());
                    }
                }
            }
            if default_dirs || (flags & LOAD_LIBRARY_SEARCH_SYSTEM32) != 0 {
                search_dirs.push(self.system_dir.clone());
            }
        } else {
            search_dirs.push(self.application_dir.clone());
            if let Some(ref d) = self.dll_directory {
                if !d.is_empty() {
                    search_dirs.push(d.clone());
                }
            }
            for (_, dir) in self.user_dll_dirs.iter().rev() {
                search_dirs.push(dir.clone());
            }
            search_dirs.push(self.system_dir.clone());
        }

        for dir in &search_dirs {
            let candidate = join_win_dir(dir, &norm).to_ascii_lowercase();
            if let Some(img) = self.catalog.get(&candidate) {
                return Some(img.clone());
            }
        }
        None
    }

    /// `LoadLibraryExW`
    pub fn load_library_ex_w(&mut self, name: &str, flags: u32) -> Option<HModule> {
        if name.is_empty() {
            return None;
        }
        if let Some(base) = self.find_loaded_by_name(name) {
            if let Some(m) = self.loaded.get_mut(&base) {
                m.ref_count = m.ref_count.saturating_add(1);
                return Some(base);
            }
        }
        let img = self.resolve_image(name, flags)?;
        let base = img.base_address;
        if let Some(existing) = self.loaded.get_mut(&base) {
            existing.ref_count = existing.ref_count.saturating_add(1);
            return Some(base);
        }
        self.loaded.insert(
            base,
            LoadedModule {
                image: img,
                ref_count: 1,
                load_flags: flags,
            },
        );
        Some(base)
    }

    /// `FreeLibrary`
    pub fn free_library(&mut self, module: HModule) -> bool {
        let Some(m) = self.loaded.get_mut(&module) else {
            return false;
        };
        if m.image.pinned {
            return true;
        }
        if m.ref_count > 1 {
            m.ref_count -= 1;
            return true;
        }
        self.loaded.remove(&module);
        self.res_handles.retain(|_, r| r.module != module);
        self.loaded_resources.retain(|_, r| r.module != module);
        true
    }

    /// `GetModuleHandleW`
    pub fn get_module_handle_w(&self, name: Option<&str>) -> Option<HModule> {
        match name {
            None => self.main_module,
            Some(n) if n.is_empty() => self.main_module,
            Some(n) => self.find_loaded_by_name(n),
        }
    }

    /// `GetModuleFileNameW`
    pub fn get_module_file_name_w(&self, module: Option<HModule>) -> Option<String> {
        let h = match module {
            Some(0) | None => self.main_module?,
            Some(h) => h,
        };
        self.loaded.get(&h).map(|m| m.image.full_path.clone())
    }

    /// `GetProcAddress` (supports export name, ordinal, and DLL forwarders like `NTDLL.RtlAllocateHeap`).
    pub fn get_proc_address(&self, module: HModule, lookup: ProcLookup<'_>) -> Option<u64> {
        self.get_proc_address_inner(module, lookup, 0)
    }

    fn get_proc_address_inner(
        &self,
        module: HModule,
        lookup: ProcLookup<'_>,
        depth: u8,
    ) -> Option<u64> {
        if depth > 8 {
            return None;
        }
        let loaded = self.loaded.get(&module)?;
        let export = loaded.image.exports.iter().find(|e| match lookup {
            // Win32 GetProcAddress export name matching is case-sensitive.
            ProcLookup::ByName(name) => e.name.as_deref() == Some(name),
            ProcLookup::ByOrdinal(ord) => e.ordinal == ord,
        })?;

        if let Some(ref fwd) = export.forwarder {
            let (target_dll, target_sym) = fwd.split_once('.')?;
            let target_mod = self.find_loaded_by_name(target_dll)?;
            let next_lookup = if let Some(ord_str) = target_sym.strip_prefix('#') {
                ProcLookup::ByOrdinal(ord_str.parse::<u16>().ok()?)
            } else {
                ProcLookup::ByName(target_sym)
            };
            return self.get_proc_address_inner(target_mod, next_lookup, depth + 1);
        }

        Some(export.address)
    }

    /// `FindResourceW`
    pub fn find_resource_w(
        &mut self,
        module: Option<HModule>,
        name: &ResourceId,
        res_type: &ResourceId,
    ) -> Option<HResource> {
        let hmod = match module {
            Some(0) | None => self.main_module?,
            Some(h) => h,
        };
        let loaded = self.loaded.get(&hmod)?;
        let idx = loaded
            .image
            .resources
            .iter()
            .position(|r| r.res_type.matches(res_type) && r.res_name.matches(name))?;
        let handle = self.next_res_handle;
        self.next_res_handle += 1;
        self.res_handles.insert(
            handle,
            ResourceRef {
                module: hmod,
                resource_index: idx,
            },
        );
        Some(handle)
    }

    /// `LoadResource`
    pub fn load_resource(
        &mut self,
        module: Option<HModule>,
        res_info: HResource,
    ) -> Option<HGlobal> {
        let rref = self.res_handles.get(&res_info)?.clone();
        if let Some(h) = module {
            if h != 0 && h != rref.module {
                return None;
            }
        }
        let handle = self.next_global_handle;
        self.next_global_handle += 1;
        self.loaded_resources.insert(handle, rref);
        Some(handle)
    }

    /// `LockResource`
    pub fn lock_resource(&self, res_data: HGlobal) -> Option<&[u8]> {
        let rref = self.loaded_resources.get(&res_data)?;
        let loaded = self.loaded.get(&rref.module)?;
        loaded
            .image
            .resources
            .get(rref.resource_index)
            .map(|r| r.data.as_slice())
    }

    /// `SizeofResource`
    pub fn sizeof_resource(&self, module: Option<HModule>, res_info: HResource) -> u32 {
        let Some(rref) = self.res_handles.get(&res_info) else {
            return 0;
        };
        if let Some(h) = module {
            if h != 0 && h != rref.module {
                return 0;
            }
        }
        self.loaded
            .get(&rref.module)
            .and_then(|m| m.image.resources.get(rref.resource_index))
            .map(|r| r.data.len() as u32)
            .unwrap_or(0)
    }
}

// ============================================================================
// FileIoHost: Virtual Win32 filesystem, handles, Win32 globbing
// ============================================================================

pub type FileHandle = u64;
pub type FindHandle = u64;

pub const CREATE_NEW: u32 = 1;
pub const CREATE_ALWAYS: u32 = 2;
pub const OPEN_EXISTING: u32 = 3;
pub const OPEN_ALWAYS: u32 = 4;
pub const TRUNCATE_EXISTING: u32 = 5;

pub const GENERIC_READ: u32 = 0x8000_0000;
pub const GENERIC_WRITE: u32 = 0x4000_0000;
pub const GENERIC_EXECUTE: u32 = 0x2000_0000;
pub const GENERIC_ALL: u32 = 0x1000_0000;

pub const FILE_BEGIN: u32 = 0;
pub const FILE_CURRENT: u32 = 1;
pub const FILE_END: u32 = 2;

pub const FILE_ATTRIBUTE_READONLY: u32 = 0x0000_0001;
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x0000_0004;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
pub const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x0000_0020;
pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
pub const FILE_ATTRIBUTE_TEMPORARY: u32 = 0x0000_0100;
pub const INVALID_FILE_ATTRIBUTES: u32 = 0xFFFF_FFFF;

pub const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
pub const MOVEFILE_COPY_ALLOWED: u32 = 0x0000_0002;
pub const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win32FileAttributeData {
    pub file_attributes: u32,
    pub creation_time: u64,
    pub last_access_time: u64,
    pub last_write_time: u64,
    pub file_size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win32FindDataW {
    pub file_attributes: u32,
    pub creation_time: u64,
    pub last_access_time: u64,
    pub last_write_time: u64,
    pub file_size: u64,
    pub file_name: String,
}

#[derive(Debug, Clone)]
struct FsEntry {
    /// Original-case full normalized path (e.g. `C:\Temp\Hello.txt`).
    full_path: String,
    is_dir: bool,
    attributes: u32,
    creation_time: u64,
    last_access_time: u64,
    last_write_time: u64,
    data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct OpenFileHandle {
    path_key: String,
    desired_access: u32,
    cursor: u64,
}

#[derive(Debug, Clone)]
struct FindSearchState {
    matches: Vec<Win32FindDataW>,
    next_index: usize,
}

/// Win32 case-insensitive wildcard matching (`*` and `?`, including classic `*.*`).
pub fn win32_wildcard_match(pattern: &str, name: &str) -> bool {
    if pattern == "*" || pattern == "*.*" {
        return true;
    }
    let p: Vec<char> = pattern.chars().map(|c| c.to_ascii_lowercase()).collect();
    let s: Vec<char> = name.chars().map(|c| c.to_ascii_lowercase()).collect();
    let (mut pi, mut si) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_si = 0usize;

    while si < s.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_si = si;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_si += 1;
            si = star_si;
        } else {
            return false;
        }
    }
    while pi < p.len() && (p[pi] == '*' || p[pi] == '?') {
        pi += 1;
    }
    pi == p.len()
}

fn split_parent_and_leaf(norm_path: &str) -> (String, String) {
    if norm_path.len() <= 3 && norm_path.ends_with(":\\") {
        return (norm_path.to_string(), String::new());
    }
    match norm_path.rfind('\\') {
        Some(pos) => {
            let parent = if pos <= 2 {
                format!("{}\\", &norm_path[..pos])
            } else {
                norm_path[..pos].to_string()
            };
            (parent, norm_path[pos + 1..].to_string())
        }
        None => (String::new(), norm_path.to_string()),
    }
}

/// Pure in-memory Win32 file I/O host (works identically on native and wasm32).
#[derive(Debug, Clone)]
pub struct FileIoHost {
    current_dir: String,
    temp_dir: String,
    default_timestamp: u64,
    entries: BTreeMap<String, FsEntry>,
    next_file_handle: FileHandle,
    open_files: BTreeMap<FileHandle, OpenFileHandle>,
    next_find_handle: FindHandle,
    find_handles: BTreeMap<FindHandle, FindSearchState>,
}

impl Default for FileIoHost {
    fn default() -> Self {
        Self::new()
    }
}

impl FileIoHost {
    pub fn new() -> Self {
        let mut host = Self {
            current_dir: "C:\\".to_string(),
            temp_dir: "C:\\Users\\Default\\AppData\\Local\\Temp\\".to_string(),
            default_timestamp: 134_117_280_000_000_000,
            entries: BTreeMap::new(),
            next_file_handle: 0x1000,
            open_files: BTreeMap::new(),
            next_find_handle: 0x8000,
            find_handles: BTreeMap::new(),
        };
        for dir in [
            "C:\\",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Users",
            "C:\\Users\\Default",
            "C:\\Users\\Default\\AppData",
            "C:\\Users\\Default\\AppData\\Local",
            "C:\\Users\\Default\\AppData\\Local\\Temp",
        ] {
            host.insert_dir_raw(dir);
        }
        host
    }

    fn insert_dir_raw(&mut self, full_path: &str) {
        let key = full_path.to_ascii_lowercase();
        self.entries.insert(
            key,
            FsEntry {
                full_path: full_path.to_string(),
                is_dir: true,
                attributes: FILE_ATTRIBUTE_DIRECTORY,
                creation_time: self.default_timestamp,
                last_access_time: self.default_timestamp,
                last_write_time: self.default_timestamp,
                data: Vec::new(),
            },
        );
    }

    pub fn set_timestamp(&mut self, filetime_100ns: u64) {
        self.default_timestamp = filetime_100ns;
    }

    pub fn set_temp_path(&mut self, path: &str) {
        let mut full = self.get_full_path_name_w(path);
        if !full.ends_with('\\') {
            full.push('\\');
        }
        self.temp_dir = full;
    }

    /// `GetTempPathW`
    pub fn get_temp_path_w(&self) -> String {
        self.temp_dir.clone()
    }

    /// `SetCurrentDirectoryW`
    pub fn set_current_directory_w(&mut self, path: &str) -> Result<(), u32> {
        let full = self.get_full_path_name_w(path);
        let key = full.to_ascii_lowercase();
        match self.entries.get(&key) {
            Some(e) if e.is_dir => {
                self.current_dir = full;
                Ok(())
            }
            Some(_) => Err(ERROR_PATH_NOT_FOUND),
            None => Err(ERROR_FILE_NOT_FOUND),
        }
    }

    /// `GetFullPathNameW`
    pub fn get_full_path_name_w(&self, path: &str) -> String {
        let raw = normalize_win_sep(path.trim());
        let combined = if raw.len() >= 2 && raw.as_bytes()[1] == b':' {
            let drive = raw.as_bytes()[0].to_ascii_uppercase() as char;
            let rest = &raw[2..];
            if rest.starts_with('\\') {
                format!("{drive}:{rest}")
            } else if self.current_dir.as_bytes().first().copied().map(|b| b.to_ascii_uppercase() as char) == Some(drive) {
                join_win_dir(&self.current_dir, rest)
            } else {
                format!("{drive}:\\{rest}")
            }
        } else if let Some(stripped) = raw.strip_prefix('\\') {
            let drive = self.current_dir.as_bytes().first().copied().unwrap_or(b'C') as char;
            format!("{drive}:\\{stripped}")
        } else if raw.is_empty() {
            self.current_dir.clone()
        } else {
            join_win_dir(&self.current_dir, &raw)
        };

        let drive = combined
            .as_bytes()
            .first()
            .copied()
            .unwrap_or(b'C')
            .to_ascii_uppercase() as char;
        let tail = combined.get(2..).unwrap_or("");
        let mut parts: Vec<&str> = Vec::new();
        for seg in tail.split('\\') {
            match seg {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                s => parts.push(s),
            }
        }
        if parts.is_empty() {
            format!("{drive}:\\")
        } else {
            format!("{drive}:\\{}", parts.join("\\"))
        }
    }

    fn parent_dir_exists(&self, norm_path: &str) -> bool {
        let (parent, leaf) = split_parent_and_leaf(norm_path);
        if leaf.is_empty() {
            return true;
        }
        self.entries
            .get(&parent.to_ascii_lowercase())
            .map(|e| e.is_dir)
            .unwrap_or(false)
    }

    /// `CreateDirectoryW`
    pub fn create_directory_w(&mut self, path: &str) -> Result<(), u32> {
        let full = self.get_full_path_name_w(path);
        let key = full.to_ascii_lowercase();
        if self.entries.contains_key(&key) {
            return Err(ERROR_ALREADY_EXISTS);
        }
        if !self.parent_dir_exists(&full) {
            return Err(ERROR_PATH_NOT_FOUND);
        }
        self.insert_dir_raw(&full);
        Ok(())
    }

    /// `CreateFileW` -> returns `Ok((handle, already_existed))`.
    pub fn create_file_w(
        &mut self,
        path: &str,
        desired_access: u32,
        creation_disposition: u32,
        flags_and_attrs: u32,
    ) -> Result<(FileHandle, bool), u32> {
        let full = self.get_full_path_name_w(path);
        let key = full.to_ascii_lowercase();
        let existed = match self.entries.get(&key) {
            Some(e) if e.is_dir => return Err(ERROR_ACCESS_DENIED),
            Some(_) => true,
            None => false,
        };

        let attrs = if (flags_and_attrs & 0xFFFF) == 0 {
            FILE_ATTRIBUTE_NORMAL
        } else {
            flags_and_attrs & 0xFFFF
        };

        match creation_disposition {
            CREATE_NEW => {
                if existed {
                    return Err(ERROR_FILE_EXISTS);
                }
                if !self.parent_dir_exists(&full) {
                    return Err(ERROR_PATH_NOT_FOUND);
                }
                self.entries.insert(
                    key.clone(),
                    FsEntry {
                        full_path: full,
                        is_dir: false,
                        attributes: attrs,
                        creation_time: self.default_timestamp,
                        last_access_time: self.default_timestamp,
                        last_write_time: self.default_timestamp,
                        data: Vec::new(),
                    },
                );
            }
            CREATE_ALWAYS => {
                if !existed && !self.parent_dir_exists(&full) {
                    return Err(ERROR_PATH_NOT_FOUND);
                }
                self.entries.insert(
                    key.clone(),
                    FsEntry {
                        full_path: full,
                        is_dir: false,
                        attributes: attrs,
                        creation_time: self.default_timestamp,
                        last_access_time: self.default_timestamp,
                        last_write_time: self.default_timestamp,
                        data: Vec::new(),
                    },
                );
            }
            OPEN_EXISTING => {
                if !existed {
                    return Err(ERROR_FILE_NOT_FOUND);
                }
            }
            OPEN_ALWAYS => {
                if !existed {
                    if !self.parent_dir_exists(&full) {
                        return Err(ERROR_PATH_NOT_FOUND);
                    }
                    self.entries.insert(
                        key.clone(),
                        FsEntry {
                            full_path: full,
                            is_dir: false,
                            attributes: attrs,
                            creation_time: self.default_timestamp,
                            last_access_time: self.default_timestamp,
                            last_write_time: self.default_timestamp,
                            data: Vec::new(),
                        },
                    );
                }
            }
            TRUNCATE_EXISTING => {
                if !existed {
                    return Err(ERROR_FILE_NOT_FOUND);
                }
                if (desired_access & (GENERIC_WRITE | GENERIC_ALL)) == 0 {
                    return Err(ERROR_ACCESS_DENIED);
                }
                if let Some(entry) = self.entries.get_mut(&key) {
                    entry.data.clear();
                    entry.last_write_time = self.default_timestamp;
                }
            }
            _ => return Err(ERROR_INVALID_PARAMETER),
        }

        let handle = self.next_file_handle;
        self.next_file_handle += 4;
        self.open_files.insert(
            handle,
            OpenFileHandle {
                path_key: key,
                desired_access,
                cursor: 0,
            },
        );
        Ok((handle, existed))
    }

    /// `ReadFile`
    pub fn read_file(&mut self, handle: FileHandle, buf: &mut [u8]) -> Result<usize, u32> {
        let open = self.open_files.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        if (open.desired_access & (GENERIC_READ | GENERIC_ALL)) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let entry = self
            .entries
            .get_mut(&open.path_key)
            .ok_or(ERROR_INVALID_HANDLE)?;
        let pos = open.cursor as usize;
        if pos >= entry.data.len() {
            return Ok(0);
        }
        let avail = entry.data.len() - pos;
        let to_read = avail.min(buf.len());
        buf[..to_read].copy_from_slice(&entry.data[pos..pos + to_read]);
        open.cursor += to_read as u64;
        entry.last_access_time = self.default_timestamp;
        Ok(to_read)
    }

    /// `WriteFile`
    pub fn write_file(&mut self, handle: FileHandle, data: &[u8]) -> Result<usize, u32> {
        let open = self.open_files.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        if (open.desired_access & (GENERIC_WRITE | GENERIC_ALL)) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        let entry = self
            .entries
            .get_mut(&open.path_key)
            .ok_or(ERROR_INVALID_HANDLE)?;
        let pos = open.cursor as usize;
        let end = pos.saturating_add(data.len());
        if end > entry.data.len() {
            entry.data.resize(end, 0);
        }
        entry.data[pos..end].copy_from_slice(data);
        open.cursor = end as u64;
        entry.last_write_time = self.default_timestamp;
        Ok(data.len())
    }

    /// `SetFilePointerEx`
    pub fn set_file_pointer_ex(
        &mut self,
        handle: FileHandle,
        distance: i64,
        move_method: u32,
    ) -> Result<u64, u32> {
        let open = self.open_files.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        let file_len = self
            .entries
            .get(&open.path_key)
            .ok_or(ERROR_INVALID_HANDLE)?
            .data
            .len() as i128;
        let base: i128 = match move_method {
            FILE_BEGIN => 0,
            FILE_CURRENT => open.cursor as i128,
            FILE_END => file_len,
            _ => return Err(ERROR_INVALID_PARAMETER),
        };
        let target = base + distance as i128;
        if target < 0 || target > u64::MAX as i128 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        open.cursor = target as u64;
        Ok(open.cursor)
    }

    /// `GetFileSizeEx`
    pub fn get_file_size_ex(&self, handle: FileHandle) -> Result<u64, u32> {
        let open = self.open_files.get(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        let entry = self
            .entries
            .get(&open.path_key)
            .ok_or(ERROR_INVALID_HANDLE)?;
        Ok(entry.data.len() as u64)
    }

    /// `CloseHandle` for file handles.
    pub fn close_file(&mut self, handle: FileHandle) -> bool {
        self.open_files.remove(&handle).is_some()
    }

    /// `GetFileAttributesExW`
    pub fn get_file_attributes_ex_w(&self, path: &str) -> Result<Win32FileAttributeData, u32> {
        let full = self.get_full_path_name_w(path);
        let entry = self
            .entries
            .get(&full.to_ascii_lowercase())
            .ok_or(ERROR_FILE_NOT_FOUND)?;
        Ok(Win32FileAttributeData {
            file_attributes: entry.attributes,
            creation_time: entry.creation_time,
            last_access_time: entry.last_access_time,
            last_write_time: entry.last_write_time,
            file_size: if entry.is_dir {
                0
            } else {
                entry.data.len() as u64
            },
        })
    }

    /// `FindFirstFileW`
    pub fn find_first_file_w(&mut self, pattern: &str) -> Result<(FindHandle, Win32FindDataW), u32> {
        let full_pattern = self.get_full_path_name_w(pattern);
        let (dir_path, leaf_pattern) = split_parent_and_leaf(&full_pattern);
        if leaf_pattern.is_empty() {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        let dir_key = dir_path.to_ascii_lowercase();
        if !self
            .entries
            .get(&dir_key)
            .map(|e| e.is_dir)
            .unwrap_or(false)
        {
            return Err(ERROR_PATH_NOT_FOUND);
        }

        let mut matches = Vec::new();
        for entry in self.entries.values() {
            let (entry_parent, entry_leaf) = split_parent_and_leaf(&entry.full_path);
            if entry_leaf.is_empty() {
                continue;
            }
            if entry_parent.eq_ignore_ascii_case(&dir_path)
                && win32_wildcard_match(&leaf_pattern, &entry_leaf)
            {
                matches.push(Win32FindDataW {
                    file_attributes: entry.attributes,
                    creation_time: entry.creation_time,
                    last_access_time: entry.last_access_time,
                    last_write_time: entry.last_write_time,
                    file_size: if entry.is_dir {
                        0
                    } else {
                        entry.data.len() as u64
                    },
                    file_name: entry_leaf,
                });
            }
        }

        if matches.is_empty() {
            return Err(ERROR_FILE_NOT_FOUND);
        }

        let first = matches[0].clone();
        let handle = self.next_find_handle;
        self.next_find_handle += 4;
        self.find_handles.insert(
            handle,
            FindSearchState {
                matches,
                next_index: 1,
            },
        );
        Ok((handle, first))
    }

    /// `FindNextFileW`
    pub fn find_next_file_w(&mut self, handle: FindHandle) -> Result<Option<Win32FindDataW>, u32> {
        let state = self
            .find_handles
            .get_mut(&handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if state.next_index >= state.matches.len() {
            return Ok(None);
        }
        let item = state.matches[state.next_index].clone();
        state.next_index += 1;
        Ok(Some(item))
    }

    /// `FindClose`
    pub fn find_close(&mut self, handle: FindHandle) -> bool {
        self.find_handles.remove(&handle).is_some()
    }

    /// `DeleteFileW`
    pub fn delete_file_w(&mut self, path: &str) -> Result<(), u32> {
        let full = self.get_full_path_name_w(path);
        let key = full.to_ascii_lowercase();
        match self.entries.get(&key) {
            None => return Err(ERROR_FILE_NOT_FOUND),
            Some(e) if e.is_dir => return Err(ERROR_ACCESS_DENIED),
            Some(_) => {}
        }
        self.entries.remove(&key);
        Ok(())
    }

    /// `MoveFileExW`
    pub fn move_file_ex_w(
        &mut self,
        existing_path: &str,
        new_path: &str,
        flags: u32,
    ) -> Result<(), u32> {
        let src_full = self.get_full_path_name_w(existing_path);
        let dst_full = self.get_full_path_name_w(new_path);
        let src_key = src_full.to_ascii_lowercase();
        let dst_key = dst_full.to_ascii_lowercase();

        if !self.entries.contains_key(&src_key) {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        if !self.parent_dir_exists(&dst_full) {
            return Err(ERROR_PATH_NOT_FOUND);
        }
        if src_key != dst_key && self.entries.contains_key(&dst_key) {
            if (flags & MOVEFILE_REPLACE_EXISTING) == 0 {
                return Err(ERROR_ALREADY_EXISTS);
            }
            if self.entries[&dst_key].is_dir {
                return Err(ERROR_ACCESS_DENIED);
            }
        }
        let mut entry = self.entries.remove(&src_key).ok_or(ERROR_FILE_NOT_FOUND)?;
        entry.full_path = dst_full;
        self.entries.insert(dst_key.clone(), entry);
        for open in self.open_files.values_mut() {
            if open.path_key == src_key {
                open.path_key = dst_key.clone();
            }
        }
        Ok(())
    }
}

// ============================================================================
// TimeEnvHost: Clocks, FILETIME/SYSTEMTIME, Environment, LastError, Code Pages
// ============================================================================

pub const CP_ACP: u32 = 0;
pub const CP_OEMCP: u32 = 1;
pub const CP_UTF8: u32 = 65001;

pub const MB_ERR_INVALID_CHARS: u32 = 0x0000_0008;
pub const WC_ERR_INVALID_CHARS: u32 = 0x0000_0080;

pub const FORMAT_MESSAGE_IGNORE_INSERTS: u32 = 0x0000_0200;
pub const FORMAT_MESSAGE_FROM_SYSTEM: u32 = 0x0000_1000;

/// 100-nanosecond intervals between 1601-01-01 and 1970-01-01.
const FILETIME_UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
const TICKS_PER_MS: u64 = 10_000;
const TICKS_PER_SECOND: u64 = 10_000_000;
const TICKS_PER_DAY: u64 = 864_000_000_000;
/// Standard 15.625 ms Windows system timer quantum (156,250 100-ns ticks).
const SYSTEM_TIME_QUANTUM_TICKS: u64 = 156_250;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileTime {
    pub low_date_time: u32,
    pub high_date_time: u32,
}

impl FileTime {
    pub const fn from_u64(ticks: u64) -> Self {
        Self {
            low_date_time: (ticks & 0xFFFF_FFFF) as u32,
            high_date_time: (ticks >> 32) as u32,
        }
    }

    pub const fn to_u64(self) -> u64 {
        ((self.high_date_time as u64) << 32) | (self.low_date_time as u64)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemTime {
    pub year: u16,
    pub month: u16,
    pub day_of_week: u16,
    pub day: u16,
    pub hour: u16,
    pub minute: u16,
    pub second: u16,
    pub milliseconds: u16,
}

/// Converts a Win32 `FILETIME` (100-ns intervals since 1601-01-01) to `SYSTEMTIME`.
pub fn file_time_to_system_time(ft: FileTime) -> SystemTime {
    let ticks = ft.to_u64();
    let days_since_1601 = (ticks / TICKS_PER_DAY) as i64;
    let rem_ticks = ticks % TICKS_PER_DAY;

    let total_secs = rem_ticks / TICKS_PER_SECOND;
    let milliseconds = ((rem_ticks % TICKS_PER_SECOND) / TICKS_PER_MS) as u16;
    let hour = (total_secs / 3600) as u16;
    let minute = ((total_secs % 3600) / 60) as u16;
    let second = (total_secs % 60) as u16;

    // 1601-01-01 was a Monday (day_of_week = 1, where Sunday = 0).
    let day_of_week = ((days_since_1601 + 1).rem_euclid(7)) as u16;

    // Convert days since 1601-01-01 to days since 1970-01-01 (134774 days apart).
    let z = days_since_1601 - 134_774 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = (y + if m <= 2 { 1 } else { 0 }) as u16;

    SystemTime {
        year,
        month: m as u16,
        day_of_week,
        day: d as u16,
        hour,
        minute,
        second,
        milliseconds,
    }
}

/// Windows-1252 (CP_ACP) mapping for bytes 0x80..=0x9F.
const CP1252_80_9F: [u16; 32] = [
    0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160,
    0x2039, 0x0152, 0x008D, 0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
    0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
];

/// CP437 (CP_OEMCP) mapping for bytes 0x80..=0xFF.
const CP437_80_FF: [u16; 128] = [
    0x00C7, 0x00FC, 0x00E9, 0x00E2, 0x00E4, 0x00E0, 0x00E5, 0x00E7, 0x00EA, 0x00EB, 0x00E8,
    0x00EF, 0x00EE, 0x00EC, 0x00C4, 0x00C5, 0x00C9, 0x00E6, 0x00C6, 0x00F4, 0x00F6, 0x00F2,
    0x00FB, 0x00F9, 0x00FF, 0x00D6, 0x00DC, 0x00A2, 0x00A3, 0x00A5, 0x20A7, 0x0192, 0x00E1,
    0x00ED, 0x00F3, 0x00FA, 0x00F1, 0x00D1, 0x00AA, 0x00BA, 0x00BF, 0x2310, 0x00AC, 0x00BD,
    0x00BC, 0x00A1, 0x00AB, 0x00BB, 0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562,
    0x2556, 0x2555, 0x2563, 0x2551, 0x2557, 0x255D, 0x255C, 0x255B, 0x2510, 0x2514, 0x2534,
    0x252C, 0x251C, 0x2500, 0x253C, 0x255E, 0x255F, 0x255A, 0x2554, 0x2569, 0x2566, 0x2560,
    0x2550, 0x256C, 0x2567, 0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256B,
    0x256A, 0x2518, 0x250C, 0x2588, 0x2584, 0x258C, 0x2590, 0x2580, 0x03B1, 0x00DF, 0x0393,
    0x03C0, 0x03A3, 0x03C3, 0x00B5, 0x03C4, 0x03A6, 0x0398, 0x03A9, 0x03B4, 0x221E, 0x03C6,
    0x03B5, 0x2229, 0x2261, 0x00B1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00F7, 0x2248, 0x00B0,
    0x2219, 0x00B7, 0x221A, 0x207F, 0x00B2, 0x25A0, 0x00A0,
];

fn cp1252_to_u16(b: u8) -> u16 {
    if (0x80..=0x9F).contains(&b) {
        CP1252_80_9F[(b - 0x80) as usize]
    } else {
        b as u16
    }
}

fn u16_to_cp1252(ch: u16) -> Option<u8> {
    if ch < 0x80 || (0xA0..=0xFF).contains(&ch) {
        return Some(ch as u8);
    }
    for (i, &mapped) in CP1252_80_9F.iter().enumerate() {
        if mapped == ch {
            return Some(0x80 + i as u8);
        }
    }
    None
}

fn cp437_to_u16(b: u8) -> u16 {
    if b < 0x80 {
        b as u16
    } else {
        CP437_80_FF[(b - 0x80) as usize]
    }
}

fn u16_to_cp437(ch: u16) -> Option<u8> {
    if ch < 0x80 {
        return Some(ch as u8);
    }
    for (i, &mapped) in CP437_80_FF.iter().enumerate() {
        if mapped == ch {
            return Some(0x80 + i as u8);
        }
    }
    None
}

/// Manages Win32 clocks, environment variables, per-thread `LastError`,
/// `FormatMessageW`, and `MultiByteToWideChar` / `WideCharToMultiByte`.
#[derive(Debug, Clone)]
pub struct TimeEnvHost {
    tick_count_ms: u64,
    qpc_frequency: i64,
    qpc_counter: i64,
    system_file_time_100ns: u64,
    /// Local timezone offset in minutes relative to UTC (e.g. -300 for UTC-5).
    tz_offset_minutes: i32,
    /// Environment variables keyed by lowercase name -> `(original_name, value)`.
    env: HashMap<String, (String, String)>,
    /// Per-thread `LastErrorValue` (`TEB.LastErrorValue`).
    last_errors: HashMap<u32, u32>,
}

impl Default for TimeEnvHost {
    fn default() -> Self {
        Self::new()
    }
}

impl TimeEnvHost {
    pub fn new() -> Self {
        // Default: 2026-01-01T00:00:00.000Z (Unix timestamp 1767225600).
        let default_ft = FILETIME_UNIX_EPOCH_TICKS + 1_767_225_600 * TICKS_PER_SECOND;
        let mut host = Self {
            tick_count_ms: 1000,
            qpc_frequency: 10_000_000, // 10 MHz standard Windows QPC frequency
            qpc_counter: 10_000_000,
            system_file_time_100ns: default_ft,
            tz_offset_minutes: 0,
            env: HashMap::new(),
            last_errors: HashMap::new(),
        };
        host.set_environment_variable_w("SystemRoot", Some("C:\\Windows"));
        host.set_environment_variable_w("TEMP", Some("C:\\Users\\Default\\AppData\\Local\\Temp"));
        host.set_environment_variable_w("TMP", Some("C:\\Users\\Default\\AppData\\Local\\Temp"));
        host.set_environment_variable_w("PATHEXT", Some(".COM;.EXE;.BAT;.CMD"));
        host
    }

    /// Advances all monotonic and wall-clock counters together by `micros` microseconds.
    pub fn advance_time_us(&mut self, micros: u64) {
        self.tick_count_ms = self.tick_count_ms.saturating_add(micros / 1000);
        let qpc_delta = ((micros as i128) * (self.qpc_frequency as i128)) / 1_000_000;
        self.qpc_counter = self.qpc_counter.saturating_add(qpc_delta as i64);
        self.system_file_time_100ns = self
            .system_file_time_100ns
            .saturating_add(micros.saturating_mul(10));
    }

    pub fn set_system_file_time(&mut self, ticks_100ns: u64) {
        self.system_file_time_100ns = ticks_100ns;
    }

    pub fn set_timezone_offset_minutes(&mut self, offset_minutes: i32) {
        self.tz_offset_minutes = offset_minutes;
    }

    /// `GetTickCount64`
    pub fn get_tick_count64(&self) -> u64 {
        self.tick_count_ms
    }

    /// `QueryPerformanceCounter`
    pub fn query_performance_counter(&self) -> i64 {
        self.qpc_counter
    }

    /// `QueryPerformanceFrequency`
    pub fn query_performance_frequency(&self) -> i64 {
        self.qpc_frequency
    }

    /// `GetSystemTimeAsFileTime` (quantized to the 15.625 ms system clock tick).
    pub fn get_system_time_as_file_time(&self) -> FileTime {
        let quantized =
            (self.system_file_time_100ns / SYSTEM_TIME_QUANTUM_TICKS) * SYSTEM_TIME_QUANTUM_TICKS;
        FileTime::from_u64(quantized)
    }

    /// `GetSystemTimePreciseAsFileTime` (full 100-ns precision).
    pub fn get_system_time_precise_as_file_time(&self) -> FileTime {
        FileTime::from_u64(self.system_file_time_100ns)
    }

    /// `GetLocalTime`
    pub fn get_local_time(&self) -> SystemTime {
        let offset_ticks = (self.tz_offset_minutes as i64) * 60 * (TICKS_PER_SECOND as i64);
        let local_ticks = if offset_ticks >= 0 {
            self.system_file_time_100ns.saturating_add(offset_ticks as u64)
        } else {
            self.system_file_time_100ns
                .saturating_sub(offset_ticks.unsigned_abs())
        };
        file_time_to_system_time(FileTime::from_u64(local_ticks))
    }

    // ---- Environment ----

    /// `GetEnvironmentVariableW`
    pub fn get_environment_variable_w(&self, name: &str) -> Option<String> {
        self.env
            .get(&name.to_ascii_lowercase())
            .map(|(_, v)| v.clone())
    }

    /// `SetEnvironmentVariableW` (`None` deletes the variable).
    pub fn set_environment_variable_w(&mut self, name: &str, value: Option<&str>) -> bool {
        if name.is_empty() || name.contains('=') {
            return false;
        }
        let key = name.to_ascii_lowercase();
        match value {
            Some(v) => {
                self.env.insert(key, (name.to_string(), v.to_string()));
            }
            None => {
                self.env.remove(&key);
            }
        }
        true
    }

    /// `ExpandEnvironmentStringsW`
    pub fn expand_environment_strings_w(&self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let var_name = &input[i + 1..i + 1 + rel_end];
                    if !var_name.is_empty() {
                        if let Some(val) = self.get_environment_variable_w(var_name) {
                            out.push_str(&val);
                            i += rel_end + 2;
                            continue;
                        }
                    }
                    // Unknown variable: Win32 preserves `%NAME%` verbatim.
                    out.push_str(&input[i..i + rel_end + 2]);
                    i += rel_end + 2;
                    continue;
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    // ---- LastError and FormatMessageW ----

    /// `GetLastError`
    pub fn get_last_error(&self, thread_id: u32) -> u32 {
        self.last_errors.get(&thread_id).copied().unwrap_or(ERROR_SUCCESS)
    }

    /// `SetLastError`
    pub fn set_last_error(&mut self, thread_id: u32, code: u32) {
        self.last_errors.insert(thread_id, code);
    }

    /// `FormatMessageW` (supports `FORMAT_MESSAGE_FROM_SYSTEM`).
    pub fn format_message_w(&self, flags: u32, message_id: u32) -> Option<String> {
        if (flags & FORMAT_MESSAGE_FROM_SYSTEM) == 0 {
            return None;
        }
        let msg = match message_id {
            ERROR_SUCCESS => "The operation completed successfully.",
            ERROR_FILE_NOT_FOUND => "The system cannot find the file specified.",
            ERROR_PATH_NOT_FOUND => "The system cannot find the path specified.",
            ERROR_ACCESS_DENIED => "Access is denied.",
            ERROR_INVALID_HANDLE => "The handle is invalid.",
            ERROR_NOT_ENOUGH_MEMORY => "Not enough memory resources are available to process this command.",
            ERROR_NO_MORE_FILES => "There are no more files.",
            ERROR_SHARING_VIOLATION => "The process cannot access the file because it is being used by another process.",
            ERROR_FILE_EXISTS => "The file exists.",
            ERROR_INVALID_PARAMETER => "The parameter is incorrect.",
            ERROR_INSUFFICIENT_BUFFER => "The data area passed to a system call is too small.",
            ERROR_MOD_NOT_FOUND => "The specified module could not be found.",
            ERROR_PROC_NOT_FOUND => "The specified procedure could not be found.",
            ERROR_DIR_NOT_EMPTY => "The directory is not empty.",
            ERROR_ALREADY_EXISTS => "Cannot create a file when that file already exists.",
            ERROR_ENVVAR_NOT_FOUND => "The system could not find the environment option that was entered.",
            ERROR_NO_UNICODE_TRANSLATION => "No mapping for the Unicode character exists in the target multi-byte code page.",
            _ => return None,
        };
        Some(format!("{msg}\r\n"))
    }

    // ---- Code-page conversions ----

    /// `MultiByteToWideChar` supporting `CP_UTF8`, `CP_ACP` (Windows-1252), and `CP_OEMCP` (CP437).
    pub fn multi_byte_to_wide_char(
        &self,
        code_page: u32,
        flags: u32,
        input: &[u8],
    ) -> Result<Vec<u16>, u32> {
        match code_page {
            CP_UTF8 => {
                if (flags & MB_ERR_INVALID_CHARS) != 0 {
                    let s = std::str::from_utf8(input).map_err(|_| ERROR_NO_UNICODE_TRANSLATION)?;
                    Ok(s.encode_utf16().collect())
                } else {
                    let s = String::from_utf8_lossy(input);
                    Ok(s.encode_utf16().collect())
                }
            }
            CP_ACP => Ok(input.iter().map(|&b| cp1252_to_u16(b)).collect()),
            CP_OEMCP => Ok(input.iter().map(|&b| cp437_to_u16(b)).collect()),
            _ => Err(ERROR_INVALID_PARAMETER),
        }
    }

    /// `WideCharToMultiByte` supporting `CP_UTF8`, `CP_ACP` (Windows-1252), and `CP_OEMCP` (CP437).
    /// Returns `Ok((bytes, used_default_char))`.
    pub fn wide_char_to_multi_byte(
        &self,
        code_page: u32,
        flags: u32,
        input: &[u16],
        default_char: Option<u8>,
    ) -> Result<(Vec<u8>, bool), u32> {
        let fallback = default_char.unwrap_or(b'?');
        match code_page {
            CP_UTF8 => {
                if (flags & WC_ERR_INVALID_CHARS) != 0 {
                    let s =
                        String::from_utf16(input).map_err(|_| ERROR_NO_UNICODE_TRANSLATION)?;
                    Ok((s.into_bytes(), false))
                } else {
                    let s = String::from_utf16_lossy(input);
                    Ok((s.into_bytes(), false))
                }
            }
            CP_ACP => {
                let mut out = Vec::with_capacity(input.len());
                let mut used_default = false;
                for &u in input {
                    match u16_to_cp1252(u) {
                        Some(b) => out.push(b),
                        None => {
                            out.push(fallback);
                            used_default = true;
                        }
                    }
                }
                Ok((out, used_default))
            }
            CP_OEMCP => {
                let mut out = Vec::with_capacity(input.len());
                let mut used_default = false;
                for &u in input {
                    match u16_to_cp437(u) {
                        Some(b) => out.push(b),
                        None => {
                            out.push(fallback);
                            used_default = true;
                        }
                    }
                }
                Ok((out, used_default))
            }
            _ => Err(ERROR_INVALID_PARAMETER),
        }
    }
}
