//! Clean, independent 1:1 Rust implementation of NT 5.1 `shell32` PIDL algebra
//! (`idlist.cpp`), `CSIDL_*` special folder resolution (`shlobj.h`), and
//! `IShellFolder`-style namespace management.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ---------------------------------------------------------------------------
// CSIDL constants (NT 5.1 public/sdk/inc/shlobj.h)
// ---------------------------------------------------------------------------

pub const CSIDL_DESKTOP: u16 = 0x0000;
pub const CSIDL_INTERNET: u16 = 0x0001;
pub const CSIDL_PROGRAMS: u16 = 0x0002;
pub const CSIDL_CONTROLS: u16 = 0x0003;
pub const CSIDL_PRINTERS: u16 = 0x0004;
pub const CSIDL_PERSONAL: u16 = 0x0005;
pub const CSIDL_FAVORITES: u16 = 0x0006;
pub const CSIDL_STARTUP: u16 = 0x0007;
pub const CSIDL_RECENT: u16 = 0x0008;
pub const CSIDL_SENDTO: u16 = 0x0009;
pub const CSIDL_BITBUCKET: u16 = 0x000A;
pub const CSIDL_STARTMENU: u16 = 0x000B;
pub const CSIDL_MYDOCUMENTS: u16 = 0x000C;
pub const CSIDL_MYMUSIC: u16 = 0x000D;
pub const CSIDL_MYVIDEO: u16 = 0x000E;
pub const CSIDL_DESKTOPDIRECTORY: u16 = 0x0010;
pub const CSIDL_DRIVES: u16 = 0x0011;
pub const CSIDL_NETWORK: u16 = 0x0012;
pub const CSIDL_NETHOOD: u16 = 0x0013;
pub const CSIDL_FONTS: u16 = 0x0014;
pub const CSIDL_TEMPLATES: u16 = 0x0015;
pub const CSIDL_COMMON_STARTMENU: u16 = 0x0016;
pub const CSIDL_COMMON_PROGRAMS: u16 = 0x0017;
pub const CSIDL_COMMON_STARTUP: u16 = 0x0018;
pub const CSIDL_COMMON_DESKTOPDIRECTORY: u16 = 0x0019;
pub const CSIDL_APPDATA: u16 = 0x001A;
pub const CSIDL_PRINTHOOD: u16 = 0x001B;
pub const CSIDL_LOCAL_APPDATA: u16 = 0x001C;
pub const CSIDL_COMMON_APPDATA: u16 = 0x0023;
pub const CSIDL_WINDOWS: u16 = 0x0024;
pub const CSIDL_SYSTEM: u16 = 0x0025;
pub const CSIDL_PROGRAM_FILES: u16 = 0x0026;
pub const CSIDL_MYPICTURES: u16 = 0x0027;
pub const CSIDL_PROFILE: u16 = 0x0028;
pub const CSIDL_PROGRAM_FILES_COMMON: u16 = 0x002B;
pub const CSIDL_COMMON_DOCUMENTS: u16 = 0x002E;

pub const CSIDL_FLAG_CREATE: u16 = 0x8000;
pub const CSIDL_FLAG_DONT_VERIFY: u16 = 0x4000;
pub const CSIDL_FLAG_NO_ALIAS: u16 = 0x1000;
pub const CSIDL_FLAG_PER_USER_INIT: u16 = 0x0800;
pub const CSIDL_FLAG_MASK: u16 = 0xFF00;

// ---------------------------------------------------------------------------
// SHGDN, SHCONTF, SFGAO constants (NT 5.1 public/sdk/inc/shobjidl.h)
// ---------------------------------------------------------------------------

pub const SHGDN_NORMAL: u32 = 0x0000;
pub const SHGDN_INFOLDER: u32 = 0x0001;
pub const SHGDN_FOREDITING: u32 = 0x1000;
pub const SHGDN_FORADDRESSBAR: u32 = 0x4000;
pub const SHGDN_FORPARSING: u32 = 0x8000;

pub const SHCONTF_FOLDERS: u32 = 0x0020;
pub const SHCONTF_NONFOLDERS: u32 = 0x0040;
pub const SHCONTF_INCLUDEHIDDEN: u32 = 0x0080;
pub const SHCONTF_INIT_ON_FIRST_NEXT: u32 = 0x0100;
pub const SHCONTF_STORAGE: u32 = 0x0800;

pub const SFGAO_CANCOPY: u32 = 0x0000_0001;
pub const SFGAO_CANMOVE: u32 = 0x0000_0002;
pub const SFGAO_CANLINK: u32 = 0x0000_0004;
pub const SFGAO_STORAGE: u32 = 0x0000_0008;
pub const SFGAO_CANRENAME: u32 = 0x0000_0010;
pub const SFGAO_CANDELETE: u32 = 0x0000_0020;
pub const SFGAO_HASPROPSHEET: u32 = 0x0000_0040;
pub const SFGAO_DROPTARGET: u32 = 0x0000_0100;
pub const SFGAO_LINK: u32 = 0x0001_0000;
pub const SFGAO_SHARE: u32 = 0x0002_0000;
pub const SFGAO_READONLY: u32 = 0x0004_0000;
pub const SFGAO_HIDDEN: u32 = 0x0008_0000;
pub const SFGAO_FILESYSANCESTOR: u32 = 0x1000_0000;
pub const SFGAO_FOLDER: u32 = 0x2000_0000;
pub const SFGAO_FILESYSTEM: u32 = 0x4000_0000;
pub const SFGAO_HASSUBFOLDER: u32 = 0x8000_0000;

// ---------------------------------------------------------------------------
// Shell item type tags (NT 5.1 shell32 SHITEMID payload lead bytes)
// ---------------------------------------------------------------------------

pub const SHID_ROOT_REGITEM: u8 = 0x1F;
pub const SHID_COMPUTER_FIXED: u8 = 0x2F;
pub const SHID_FS_DIRECTORY: u8 = 0x31;
pub const SHID_FS_FILE: u8 = 0x32;

// Well-known NT 5.1 shell folder CLSIDs.
pub const CLSID_MY_COMPUTER: &str = "{20D04FE0-3AEA-1069-A2D8-08002B30309D}";
pub const CLSID_RECYCLE_BIN: &str = "{645FF040-5081-101B-9F08-00AA002F954E}";
pub const CLSID_CONTROL_PANEL: &str = "{21EC2020-3AEA-1069-A2DD-08002B30309D}";
pub const CLSID_MY_DOCUMENTS: &str = "{450D8FBA-AD25-11D0-98A8-0800361B1103}";
pub const CLSID_NETWORK_PLACES: &str = "{208D2C60-3AEA-1069-A2D7-08002B30309D}";

// ---------------------------------------------------------------------------
// SHITEMID / ITEMIDLIST (PIDL) structures and algebra
// ---------------------------------------------------------------------------

/// A single `SHITEMID` element (`cb` = `2 + ab_id.len()`, little-endian u16).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ShItemId {
    pub ab_id: Vec<u8>,
}

impl ShItemId {
    /// Creates a new `SHITEMID` from raw payload bytes.
    pub fn new(ab_id: Vec<u8>) -> Self {
        Self { ab_id }
    }

    /// Creates a typed shell item ID with a leading type byte and UTF-8 name.
    pub fn typed(kind: u8, name: &str) -> Self {
        let mut ab_id = Vec::with_capacity(1 + name.len());
        ab_id.push(kind);
        ab_id.extend_from_slice(name.as_bytes());
        Self { ab_id }
    }

    /// Returns the NT `SHITEMID.cb` byte length (2-byte header + payload).
    pub fn cb(&self) -> u16 {
        (2 + self.ab_id.len()) as u16
    }

    /// Returns the leading item type tag, if present.
    pub fn kind(&self) -> Option<u8> {
        self.ab_id.first().copied()
    }

    /// Returns the payload after the leading type tag as UTF-8, if valid.
    pub fn name_str(&self) -> Option<&str> {
        if self.ab_id.len() < 2 {
            return None;
        }
        core::str::from_utf8(&self.ab_id[1..]).ok()
    }
}

/// An NT 5.1 `ITEMIDLIST` (PIDL): a sequence of `SHITEMID` entries terminated
/// on the wire by a 2-byte zero (`cb == 0`).
///
/// An empty `items` list represents the Desktop root PIDL (`cb = 0` alone,
/// wire size 2 bytes).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct ItemIdList {
    pub items: Vec<ShItemId>,
}

/// Alias matching Win32 terminology.
pub type Pidl = ItemIdList;

/// Errors returned during PIDL binary decoding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PidlError {
    Truncated,
    MissingTerminator,
    InvalidItemLength(u16),
}

impl ItemIdList {
    /// Creates the empty root (Desktop) PIDL.
    pub fn empty() -> Self {
        Self { items: Vec::new() }
    }

    /// Creates a single-item PIDL.
    pub fn from_item(item: ShItemId) -> Self {
        Self { items: vec![item] }
    }

    /// Creates a PIDL from a list of `ShItemId` elements.
    pub fn from_items(items: Vec<ShItemId>) -> Self {
        Self { items }
    }

    /// Serializes this PIDL to exact NT 5.1 `ITEMIDLIST` binary wire format:
    /// each `SHITEMID` is prefixed by its 2-byte little-endian `cb` length
    /// (including the 2-byte `cb` field itself), followed by a 2-byte `0x0000`
    /// NUL terminator.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(il_get_size(self));
        for item in &self.items {
            let cb = item.cb();
            out.extend_from_slice(&cb.to_le_bytes());
            out.extend_from_slice(&item.ab_id);
        }
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    /// Parses an `ITEMIDLIST` from its NT 5.1 binary wire representation.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, PidlError> {
        if bytes.len() < 2 {
            return Err(PidlError::Truncated);
        }
        let mut offset = 0usize;
        let mut items = Vec::new();
        loop {
            if offset + 2 > bytes.len() {
                return Err(PidlError::MissingTerminator);
            }
            let cb = u16::from_le_bytes([bytes[offset], bytes[offset + 1]]);
            if cb == 0 {
                return Ok(Self { items });
            }
            if cb < 2 {
                return Err(PidlError::InvalidItemLength(cb));
            }
            let item_len = cb as usize;
            if offset + item_len > bytes.len() {
                return Err(PidlError::Truncated);
            }
            let payload = bytes[offset + 2..offset + item_len].to_vec();
            items.push(ShItemId { ab_id: payload });
            offset += item_len;
        }
    }

    /// Returns the number of `SHITEMID` components (depth).
    pub fn depth(&self) -> usize {
        self.items.len()
    }
}

/// Validates that a raw byte buffer contains a well-formed NUL-terminated PIDL
/// (`SHIsValidPidl` in `idlist.cpp`).
pub fn sh_is_valid_pidl(bytes: &[u8]) -> bool {
    ItemIdList::from_bytes(bytes).is_ok()
}

/// Returns `true` if the PIDL has zero items (the Desktop root PIDL).
pub fn il_is_empty(pidl: &ItemIdList) -> bool {
    pidl.items.is_empty()
}

/// Computes the exact wire size in bytes (including the 2-byte zero terminator)
/// and depth of a PIDL (`ILGetSizeAndDepth` in `idlist.cpp`).
pub fn il_get_size_and_depth(pidl: &ItemIdList) -> (usize, usize) {
    let mut total = 2usize; // terminating u16 cb == 0
    for item in &pidl.items {
        total += item.cb() as usize;
    }
    (total, pidl.items.len())
}

/// Computes the exact wire size in bytes (`ILGetSize` in `idlist.cpp`).
pub fn il_get_size(pidl: &ItemIdList) -> usize {
    il_get_size_and_depth(pidl).0
}

/// Returns a new PIDL starting after the first `SHITEMID` (`ILGetNext` in
/// `idlist.cpp`), or `None` if the PIDL is empty.
pub fn il_get_next(pidl: &ItemIdList) -> Option<ItemIdList> {
    if pidl.items.is_empty() {
        return None;
    }
    Some(ItemIdList {
        items: pidl.items[1..].to_vec(),
    })
}

/// Clones a PIDL (`ILClone` in `idlist.cpp`).
pub fn il_clone(pidl: &ItemIdList) -> ItemIdList {
    pidl.clone()
}

/// Clones only the first `SHITEMID` into a single-element PIDL
/// (`ILCloneFirst` in `idlist.cpp`).
pub fn il_clone_first(pidl: &ItemIdList) -> ItemIdList {
    match pidl.items.first() {
        Some(first) => ItemIdList::from_item(first.clone()),
        None => ItemIdList::empty(),
    }
}

/// Concatenates two PIDLs (`ILCombine` in `idlist.cpp`).
///
/// Matches NT 5.1 semantics when either operand is `None`:
/// - `(None, None)` -> `None`
/// - `(Some(a), None)` -> `Some(ILClone(a))`
/// - `(None, Some(b))` -> `Some(ILClone(b))`
/// - `(Some(a), Some(b))` -> `Some(a || b)`
pub fn il_combine(pidl1: Option<&ItemIdList>, pidl2: Option<&ItemIdList>) -> Option<ItemIdList> {
    match (pidl1, pidl2) {
        (None, None) => None,
        (Some(p1), None) => Some(il_clone(p1)),
        (None, Some(p2)) => Some(il_clone(p2)),
        (Some(p1), Some(p2)) => {
            let mut items = Vec::with_capacity(p1.items.len() + p2.items.len());
            items.extend(p1.items.iter().cloned());
            items.extend(p2.items.iter().cloned());
            Some(ItemIdList { items })
        }
    }
}

/// Appends or prepends a single `SHITEMID` to a PIDL (`ILAppendID` in
/// `idlist.cpp`).
pub fn il_append_id(pidl: Option<&ItemIdList>, item: ShItemId, append: bool) -> ItemIdList {
    let mut out = pidl.cloned().unwrap_or_else(ItemIdList::empty);
    if append {
        out.items.push(item);
    } else {
        out.items.insert(0, item);
    }
    out
}

/// Returns a single-item PIDL containing the last `SHITEMID` (`ILFindLastID`
/// in `idlist.cpp`), or an empty PIDL if `pidl` is empty.
pub fn il_find_last_id(pidl: &ItemIdList) -> ItemIdList {
    match pidl.items.last() {
        Some(last) => ItemIdList::from_item(last.clone()),
        None => ItemIdList::empty(),
    }
}

/// Removes the last `SHITEMID` from `pidl` in place (`ILRemoveLastID` in
/// `idlist.cpp`). Returns `true` if an item was removed, `false` if already
/// empty.
pub fn il_remove_last_id(pidl: &mut ItemIdList) -> bool {
    pidl.items.pop().is_some()
}

/// Compares two PIDLs for canonical equality (`ILIsEqual` in `idlist.cpp`).
///
/// Exact byte equality is checked first; for filesystem items, ASCII case
/// folding matches NT 5.1 canonical comparison.
pub fn il_is_equal(pidl1: &ItemIdList, pidl2: &ItemIdList) -> bool {
    if pidl1.items.len() != pidl2.items.len() {
        return false;
    }
    for (a, b) in pidl1.items.iter().zip(pidl2.items.iter()) {
        if !sh_item_id_equal(a, b) {
            return false;
        }
    }
    true
}

fn sh_item_id_equal(a: &ShItemId, b: &ShItemId) -> bool {
    if a.ab_id == b.ab_id {
        return true;
    }
    if a.ab_id.len() != b.ab_id.len() || a.ab_id.is_empty() {
        return false;
    }
    if a.ab_id[0] != b.ab_id[0] {
        return false;
    }
    a.ab_id[1..].eq_ignore_ascii_case(&b.ab_id[1..])
}

/// Checks whether `parent` is an ancestor of `below` (`ILIsParent` in
/// `idlist.cpp`). If `immediate` is `true`, `below` must be a direct child
/// (depth difference == 1).
pub fn il_is_parent(parent: &ItemIdList, below: &ItemIdList, immediate: bool) -> bool {
    if below.items.len() < parent.items.len() {
        return false;
    }
    if immediate && below.items.len() != parent.items.len() + 1 {
        return false;
    }
    for (p, b) in parent.items.iter().zip(below.items.iter()) {
        if !sh_item_id_equal(p, b) {
            return false;
        }
    }
    true
}

/// Returns the relative child PIDL under `parent` (`ILFindChild` in
/// `idlist.cpp`), or `None` if `parent` is not an ancestor of `child`.
pub fn il_find_child(parent: &ItemIdList, child: &ItemIdList) -> Option<ItemIdList> {
    if !il_is_parent(parent, child, false) {
        return None;
    }
    Some(ItemIdList {
        items: child.items[parent.items.len()..].to_vec(),
    })
}

// ---------------------------------------------------------------------------
// ShellNamespace (IShellFolder + CSIDL resolver + in-memory VFS)
// ---------------------------------------------------------------------------

/// Errors returned by `ShellNamespace` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NamespaceError {
    NotFound(String),
    NotAFolder(String),
    AlreadyExists(String),
    InvalidPath(String),
    UnsupportedCsidl(u16),
    InvalidPidl,
}

/// Kind of node inside `ShellNamespace`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NamespaceNodeKind {
    VirtualFolder { clsid: String },
    Drive,
    Folder,
    File,
}

/// Metadata and optional file payload stored in `ShellNamespace`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamespaceNode {
    pub display_name: String,
    pub parsing_name: String,
    pub kind: NamespaceNodeKind,
    pub attributes: u32,
    pub data: Vec<u8>,
}

/// Clean in-memory NT 5.1 Shell Namespace (`IShellFolder` + `CSIDL_*` + VFS).
///
/// Maintains the standard Windows XP folder hierarchy rooted at the Desktop
/// (empty PIDL), with virtual folders (My Computer, Recycle Bin, Control Panel)
/// and filesystem nodes under `C:\`.
#[derive(Debug, Clone)]
pub struct ShellNamespace {
    user_name: String,
    nodes: BTreeMap<String, NamespaceNode>,
    virtual_children: BTreeMap<String, Vec<String>>,
}

impl Default for ShellNamespace {
    fn default() -> Self {
        Self::new("Administrator")
    }
}

impl ShellNamespace {
    /// Creates a default Windows XP (NT 5.1) shell namespace for `user_name`.
    pub fn new(user_name: &str) -> Self {
        let mut ns = Self {
            user_name: user_name.to_string(),
            nodes: BTreeMap::new(),
            virtual_children: BTreeMap::new(),
        };
        ns.init_standard_tree();
        ns
    }

    fn init_standard_tree(&mut self) {
        let user = self.user_name.clone();

        // Desktop root (empty parsing key "").
        self.nodes.insert(
            String::new(),
            NamespaceNode {
                display_name: String::from("Desktop"),
                parsing_name: String::new(),
                kind: NamespaceNodeKind::VirtualFolder {
                    clsid: String::from("{00021400-0000-0000-C000-000000000046}"),
                },
                attributes: SFGAO_FOLDER | SFGAO_FILESYSANCESTOR | SFGAO_HASSUBFOLDER,
                data: Vec::new(),
            },
        );

        // Top-level virtual folders under Desktop.
        self.insert_virtual_folder(
            "",
            CLSID_MY_COMPUTER,
            "My Computer",
            SFGAO_FOLDER | SFGAO_FILESYSANCESTOR | SFGAO_HASSUBFOLDER | SFGAO_CANRENAME,
        );
        self.insert_virtual_folder(
            "",
            CLSID_RECYCLE_BIN,
            "Recycle Bin",
            SFGAO_FOLDER | SFGAO_DROPTARGET | SFGAO_HASPROPSHEET,
        );
        self.insert_virtual_folder(
            "",
            CLSID_MY_DOCUMENTS,
            "My Documents",
            SFGAO_FOLDER | SFGAO_FILESYSANCESTOR | SFGAO_FILESYSTEM | SFGAO_HASSUBFOLDER,
        );
        self.insert_virtual_folder(
            "",
            CLSID_NETWORK_PLACES,
            "My Network Places",
            SFGAO_FOLDER | SFGAO_FILESYSANCESTOR,
        );

        // Control Panel sits under My Computer in NT 5.1.
        let my_computer_key = format!("::{}", CLSID_MY_COMPUTER).to_ascii_lowercase();
        self.insert_virtual_folder(
            &my_computer_key,
            CLSID_CONTROL_PANEL,
            "Control Panel",
            SFGAO_FOLDER | SFGAO_HASPROPSHEET,
        );

        // Drive C:\ under My Computer.
        self.add_drive("C:");

        // Standard Windows XP filesystem directories.
        let dirs = [
            format!("C:\\Documents and Settings"),
            format!("C:\\Documents and Settings\\{}", user),
            format!("C:\\Documents and Settings\\{}\\Desktop", user),
            format!("C:\\Documents and Settings\\{}\\My Documents", user),
            format!("C:\\Documents and Settings\\{}\\Application Data", user),
            format!("C:\\Documents and Settings\\{}\\Local Settings", user),
            format!(
                "C:\\Documents and Settings\\{}\\Local Settings\\Application Data",
                user
            ),
            format!("C:\\Documents and Settings\\{}\\Start Menu", user),
            format!("C:\\Documents and Settings\\{}\\Start Menu\\Programs", user),
            format!(
                "C:\\Documents and Settings\\{}\\Start Menu\\Programs\\Startup",
                user
            ),
            format!("C:\\Documents and Settings\\{}\\Favorites", user),
            format!("C:\\Documents and Settings\\{}\\Recent", user),
            format!("C:\\Documents and Settings\\{}\\SendTo", user),
            String::from("C:\\WINDOWS"),
            String::from("C:\\WINDOWS\\system32"),
            String::from("C:\\WINDOWS\\Fonts"),
            String::from("C:\\Program Files"),
            String::from("C:\\Program Files\\Common Files"),
            String::from("C:\\RECYCLER"),
        ];
        for dir in &dirs {
            let _ = self.create_folder(dir);
        }
        // Mark C:\RECYCLER hidden+system like NT 5.1.
        if let Some(node) = self.nodes.get_mut(&normalize_key("C:\\RECYCLER")) {
            node.attributes |= SFGAO_HIDDEN;
        }
    }

    fn insert_virtual_folder(&mut self, parent_key: &str, clsid: &str, name: &str, attrs: u32) {
        let parsing = format!("::{}", clsid);
        let key = parsing.to_ascii_lowercase();
        self.nodes.insert(
            key.clone(),
            NamespaceNode {
                display_name: name.to_string(),
                parsing_name: parsing,
                kind: NamespaceNodeKind::VirtualFolder {
                    clsid: clsid.to_string(),
                },
                attributes: attrs,
                data: Vec::new(),
            },
        );
        self.virtual_children
            .entry(parent_key.to_string())
            .or_default()
            .push(key);
    }

    /// Registers a logical drive root (e.g. `"C:"` or `"D:\\"`).
    pub fn add_drive(&mut self, drive: &str) {
        let letter = drive
            .chars()
            .next()
            .unwrap_or('C')
            .to_ascii_uppercase();
        let parsing = format!("{}:\\", letter);
        let key = normalize_key(&parsing);
        if self.nodes.contains_key(&key) {
            return;
        }
        self.nodes.insert(
            key.clone(),
            NamespaceNode {
                display_name: format!("Local Disk ({}:)", letter),
                parsing_name: parsing,
                kind: NamespaceNodeKind::Drive,
                attributes: SFGAO_FOLDER
                    | SFGAO_FILESYSTEM
                    | SFGAO_FILESYSANCESTOR
                    | SFGAO_HASSUBFOLDER
                    | SFGAO_STORAGE
                    | SFGAO_DROPTARGET
                    | SFGAO_HASPROPSHEET,
                data: Vec::new(),
            },
        );
        let mc_key = format!("::{}", CLSID_MY_COMPUTER).to_ascii_lowercase();
        let children = self.virtual_children.entry(mc_key).or_default();
        if !children.contains(&key) {
            children.push(key);
        }
    }

    /// Resolves a `CSIDL_*` constant (masking off `CSIDL_FLAG_*`) to its NT 5.1
    /// filesystem path (or `::{CLSID}` for virtual folders).
    pub fn sh_get_folder_path(&mut self, csidl: u16) -> Result<String, NamespaceError> {
        let base = csidl & !CSIDL_FLAG_MASK;
        let create = (csidl & CSIDL_FLAG_CREATE) != 0;
        let user = &self.user_name;
        let path = match base {
            CSIDL_DESKTOP | CSIDL_DESKTOPDIRECTORY => {
                format!("C:\\Documents and Settings\\{}\\Desktop", user)
            }
            CSIDL_PERSONAL | CSIDL_MYDOCUMENTS => {
                format!("C:\\Documents and Settings\\{}\\My Documents", user)
            }
            CSIDL_DRIVES => format!("::{}", CLSID_MY_COMPUTER),
            CSIDL_CONTROLS => format!("::{}::{}", CLSID_MY_COMPUTER, CLSID_CONTROL_PANEL),
            CSIDL_BITBUCKET => format!("::{}", CLSID_RECYCLE_BIN),
            CSIDL_NETWORK => format!("::{}", CLSID_NETWORK_PLACES),
            CSIDL_WINDOWS => String::from("C:\\WINDOWS"),
            CSIDL_SYSTEM => String::from("C:\\WINDOWS\\system32"),
            CSIDL_FONTS => String::from("C:\\WINDOWS\\Fonts"),
            CSIDL_PROGRAM_FILES => String::from("C:\\Program Files"),
            CSIDL_PROGRAM_FILES_COMMON => String::from("C:\\Program Files\\Common Files"),
            CSIDL_APPDATA => format!("C:\\Documents and Settings\\{}\\Application Data", user),
            CSIDL_LOCAL_APPDATA => format!(
                "C:\\Documents and Settings\\{}\\Local Settings\\Application Data",
                user
            ),
            CSIDL_PROFILE => format!("C:\\Documents and Settings\\{}", user),
            CSIDL_STARTMENU => format!("C:\\Documents and Settings\\{}\\Start Menu", user),
            CSIDL_PROGRAMS => {
                format!("C:\\Documents and Settings\\{}\\Start Menu\\Programs", user)
            }
            CSIDL_STARTUP => format!(
                "C:\\Documents and Settings\\{}\\Start Menu\\Programs\\Startup",
                user
            ),
            CSIDL_FAVORITES => format!("C:\\Documents and Settings\\{}\\Favorites", user),
            CSIDL_RECENT => format!("C:\\Documents and Settings\\{}\\Recent", user),
            CSIDL_SENDTO => format!("C:\\Documents and Settings\\{}\\SendTo", user),
            _ => return Err(NamespaceError::UnsupportedCsidl(base)),
        };

        if create && !path.starts_with("::") {
            let _ = self.create_folder_all(&path);
        }
        Ok(path)
    }

    /// Resolves a `CSIDL_*` constant to its canonical `ITEMIDLIST`
    /// (`SHGetSpecialFolderLocation` in `shlobj.h`).
    pub fn sh_get_special_folder_location(&mut self, csidl: u16) -> Result<Pidl, NamespaceError> {
        let base = csidl & !CSIDL_FLAG_MASK;
        if base == CSIDL_DESKTOP {
            return Ok(ItemIdList::empty());
        }
        if base == CSIDL_DRIVES {
            return Ok(ItemIdList::from_item(ShItemId::typed(
                SHID_ROOT_REGITEM,
                CLSID_MY_COMPUTER,
            )));
        }
        if base == CSIDL_BITBUCKET {
            return Ok(ItemIdList::from_item(ShItemId::typed(
                SHID_ROOT_REGITEM,
                CLSID_RECYCLE_BIN,
            )));
        }
        if base == CSIDL_CONTROLS {
            return Ok(ItemIdList::from_items(vec![
                ShItemId::typed(SHID_ROOT_REGITEM, CLSID_MY_COMPUTER),
                ShItemId::typed(SHID_ROOT_REGITEM, CLSID_CONTROL_PANEL),
            ]));
        }
        if base == CSIDL_NETWORK {
            return Ok(ItemIdList::from_item(ShItemId::typed(
                SHID_ROOT_REGITEM,
                CLSID_NETWORK_PLACES,
            )));
        }
        let path = self.sh_get_folder_path(csidl)?;
        self.parse_display_name(&path)
    }

    /// Creates a folder (requires parent to exist).
    pub fn create_folder(&mut self, path: &str) -> Result<(), NamespaceError> {
        let canonical = canonicalize_fs_path(path)?;
        let key = normalize_key(&canonical);
        if self.nodes.contains_key(&key) {
            return Err(NamespaceError::AlreadyExists(canonical));
        }
        if let Some(parent) = parent_fs_path(&canonical) {
            let pkey = normalize_key(&parent);
            match self.nodes.get(&pkey) {
                Some(pnode) if (pnode.attributes & SFGAO_FOLDER) != 0 => {}
                Some(_) => return Err(NamespaceError::NotAFolder(parent)),
                None => return Err(NamespaceError::NotFound(parent)),
            }
        }
        let name = leaf_name(&canonical).to_string();
        self.nodes.insert(
            key,
            NamespaceNode {
                display_name: name,
                parsing_name: canonical,
                kind: NamespaceNodeKind::Folder,
                attributes: SFGAO_FOLDER
                    | SFGAO_FILESYSTEM
                    | SFGAO_FILESYSANCESTOR
                    | SFGAO_STORAGE
                    | SFGAO_CANCOPY
                    | SFGAO_CANMOVE
                    | SFGAO_CANRENAME
                    | SFGAO_CANDELETE
                    | SFGAO_DROPTARGET
                    | SFGAO_HASPROPSHEET,
                data: Vec::new(),
            },
        );
        Ok(())
    }

    /// Creates a folder and any missing ancestor folders.
    pub fn create_folder_all(&mut self, path: &str) -> Result<(), NamespaceError> {
        let canonical = canonicalize_fs_path(path)?;
        let parts: Vec<&str> = canonical.split('\\').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return Err(NamespaceError::InvalidPath(path.to_string()));
        }
        self.add_drive(parts[0]);
        let mut cur = format!("{}\\", parts[0]);
        for part in &parts[1..] {
            if cur.ends_with('\\') {
                cur.push_str(part);
            } else {
                cur.push('\\');
                cur.push_str(part);
            }
            if !self.exists(&cur) {
                self.create_folder(&cur)?;
            }
        }
        Ok(())
    }

    /// Creates or overwrites a file at `path` (creating parent folders if missing
    /// when `create_parents` is `true`).
    pub fn create_file(
        &mut self,
        path: &str,
        data: Vec<u8>,
        create_parents: bool,
    ) -> Result<(), NamespaceError> {
        let canonical = canonicalize_fs_path(path)?;
        if let Some(parent) = parent_fs_path(&canonical) {
            if create_parents && !self.exists(&parent) {
                self.create_folder_all(&parent)?;
            }
            let pkey = normalize_key(&parent);
            match self.nodes.get(&pkey) {
                Some(pnode) if (pnode.attributes & SFGAO_FOLDER) != 0 => {}
                Some(_) => return Err(NamespaceError::NotAFolder(parent)),
                None => return Err(NamespaceError::NotFound(parent)),
            }
        }
        let name = leaf_name(&canonical).to_string();
        let key = normalize_key(&canonical);
        self.nodes.insert(
            key,
            NamespaceNode {
                display_name: name,
                parsing_name: canonical,
                kind: NamespaceNodeKind::File,
                attributes: SFGAO_FILESYSTEM
                    | SFGAO_CANCOPY
                    | SFGAO_CANMOVE
                    | SFGAO_CANLINK
                    | SFGAO_CANRENAME
                    | SFGAO_CANDELETE
                    | SFGAO_HASPROPSHEET,
                data,
            },
        );
        Ok(())
    }

    /// Sets or clears the `SFGAO_HIDDEN` attribute on an existing node.
    pub fn set_hidden(&mut self, path: &str, hidden: bool) -> Result<(), NamespaceError> {
        let key = normalize_key(&canonicalize_fs_path(path)?);
        let node = self
            .nodes
            .get_mut(&key)
            .ok_or_else(|| NamespaceError::NotFound(path.to_string()))?;
        if hidden {
            node.attributes |= SFGAO_HIDDEN;
        } else {
            node.attributes &= !SFGAO_HIDDEN;
        }
        Ok(())
    }

    /// Returns `true` if a node exists at `path`.
    pub fn exists(&self, path: &str) -> bool {
        if path.is_empty() {
            return true;
        }
        if path.starts_with("::") {
            return self.nodes.contains_key(&path.to_ascii_lowercase());
        }
        match canonicalize_fs_path(path) {
            Ok(c) => self.nodes.contains_key(&normalize_key(&c)),
            Err(_) => false,
        }
    }

    /// Returns a reference to a node by path or `::{CLSID}`.
    pub fn get_node(&self, path: &str) -> Option<&NamespaceNode> {
        if path.is_empty() {
            return self.nodes.get("");
        }
        if path.starts_with("::") {
            return self.nodes.get(&path.to_ascii_lowercase());
        }
        let canonical = canonicalize_fs_path(path).ok()?;
        self.nodes.get(&normalize_key(&canonical))
    }

    /// Returns `true` if `path` exists and is a folder or drive.
    pub fn is_folder(&self, path: &str) -> bool {
        self.get_node(path)
            .map(|n| (n.attributes & SFGAO_FOLDER) != 0)
            .unwrap_or(false)
    }

    /// Returns `true` if `path` exists and is a regular file.
    pub fn is_file(&self, path: &str) -> bool {
        self.get_node(path)
            .map(|n| n.kind == NamespaceNodeKind::File)
            .unwrap_or(false)
    }

    /// Reads file bytes at `path`.
    pub fn read_file(&self, path: &str) -> Option<&[u8]> {
        self.get_node(path).and_then(|n| {
            if n.kind == NamespaceNodeKind::File {
                Some(n.data.as_slice())
            } else {
                None
            }
        })
    }

    /// Removes a file or an entire folder subtree from the namespace.
    pub fn remove_subtree(&mut self, path: &str) -> Result<Vec<NamespaceNode>, NamespaceError> {
        let canonical = canonicalize_fs_path(path)?;
        let key = normalize_key(&canonical);
        if !self.nodes.contains_key(&key) {
            return Err(NamespaceError::NotFound(canonical));
        }
        let prefix = if key.ends_with('\\') {
            key.clone()
        } else {
            format!("{}\\", key)
        };
        let to_remove: Vec<String> = self
            .nodes
            .keys()
            .filter(|k| **k == key || k.starts_with(&prefix))
            .cloned()
            .collect();
        let mut removed = Vec::with_capacity(to_remove.len());
        for k in to_remove {
            if let Some(node) = self.nodes.remove(&k) {
                removed.push(node);
            }
        }
        Ok(removed)
    }

    /// Lists direct filesystem child paths under `folder_path`.
    pub fn list_direct_fs_children(&self, folder_path: &str) -> Vec<String> {
        let canonical = match canonicalize_fs_path(folder_path) {
            Ok(c) => c,
            Err(_) => return Vec::new(),
        };
        let parent_key = normalize_key(&canonical);
        let prefix = if parent_key.ends_with('\\') {
            parent_key.clone()
        } else {
            format!("{}\\", parent_key)
        };
        let mut out = Vec::new();
        for (k, node) in &self.nodes {
            if k.starts_with(&prefix) && k.len() > prefix.len() {
                let rest = &k[prefix.len()..];
                if !rest.contains('\\') {
                    out.push(node.parsing_name.clone());
                }
            }
        }
        out
    }

    /// `IShellFolder::ParseDisplayName`: parses a filesystem path or virtual
    /// `::{CLSID}` string into an absolute `Pidl`.
    pub fn parse_display_name(&self, name: &str) -> Result<Pidl, NamespaceError> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("Desktop") {
            return Ok(ItemIdList::empty());
        }

        // Virtual CLSID paths such as `::{20D04FE0-...}` or `::{MC}::{CP}`.
        if trimmed.starts_with("::") {
            let mut items = Vec::new();
            for seg in trimmed.split("::").filter(|s| !s.is_empty()) {
                let key = format!("::{}", seg).to_ascii_lowercase();
                let node = self
                    .nodes
                    .get(&key)
                    .ok_or_else(|| NamespaceError::NotFound(trimmed.to_string()))?;
                if let NamespaceNodeKind::VirtualFolder { ref clsid } = node.kind {
                    items.push(ShItemId::typed(SHID_ROOT_REGITEM, clsid));
                } else {
                    return Err(NamespaceError::InvalidPath(trimmed.to_string()));
                }
            }
            return Ok(ItemIdList::from_items(items));
        }

        // Filesystem path: anchored under My Computer -> Drive -> folders/file.
        let canonical = canonicalize_fs_path(trimmed)?;
        let key = normalize_key(&canonical);
        if !self.nodes.contains_key(&key) {
            return Err(NamespaceError::NotFound(canonical));
        }

        let mut items = Vec::new();
        items.push(ShItemId::typed(SHID_ROOT_REGITEM, CLSID_MY_COMPUTER));

        let parts: Vec<&str> = canonical.split('\\').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return Err(NamespaceError::InvalidPath(trimmed.to_string()));
        }

        // Drive component, e.g. "C:\".
        let drive_str = format!("{}\\", parts[0].to_ascii_uppercase());
        items.push(ShItemId::typed(SHID_COMPUTER_FIXED, &drive_str));

        let mut accum = drive_str;
        for part in &parts[1..] {
            if accum.ends_with('\\') {
                accum.push_str(part);
            } else {
                accum.push('\\');
                accum.push_str(part);
            }
            let akey = normalize_key(&accum);
            let node = self
                .nodes
                .get(&akey)
                .ok_or_else(|| NamespaceError::NotFound(accum.clone()))?;
            let tag = match node.kind {
                NamespaceNodeKind::File => SHID_FS_FILE,
                _ => SHID_FS_DIRECTORY,
            };
            items.push(ShItemId::typed(tag, &node.display_name));
        }

        Ok(ItemIdList::from_items(items))
    }

    /// `IShellFolder::GetDisplayNameOf`: formats a PIDL according to `SHGDN_*`.
    pub fn get_display_name_of(&self, pidl: &Pidl, shgdn: u32) -> Result<String, NamespaceError> {
        let key = self.pidl_to_node_key(pidl)?;
        let node = self
            .nodes
            .get(&key)
            .ok_or(NamespaceError::InvalidPidl)?;

        let for_parsing = (shgdn & SHGDN_FORPARSING) != 0;
        let in_folder = (shgdn & SHGDN_INFOLDER) != 0;
        let for_editing = (shgdn & SHGDN_FOREDITING) != 0;

        if for_parsing {
            if in_folder {
                return Ok(node.display_name.clone());
            }
            if key.is_empty() {
                return Ok(String::from("Desktop"));
            }
            // Control Panel nested under My Computer.
            if let NamespaceNodeKind::VirtualFolder { ref clsid } = node.kind {
                if pidl.items.len() == 2 && clsid == CLSID_CONTROL_PANEL {
                    return Ok(format!("::{}::{}", CLSID_MY_COMPUTER, CLSID_CONTROL_PANEL));
                }
            }
            return Ok(node.parsing_name.clone());
        }

        if for_editing || in_folder {
            return Ok(node.display_name.clone());
        }

        // SHGDN_NORMAL / SHGDN_FORADDRESSBAR
        Ok(node.display_name.clone())
    }

    /// `IShellFolder::GetAttributesOf`: returns `SFGAO_*` flags for `pidl`.
    pub fn get_attributes_of(&self, pidl: &Pidl) -> Result<u32, NamespaceError> {
        let key = self.pidl_to_node_key(pidl)?;
        let node = self
            .nodes
            .get(&key)
            .ok_or(NamespaceError::InvalidPidl)?;
        Ok(node.attributes)
    }

    /// `IShellFolder::EnumObjects`: enumerates direct child PIDLs of `folder_pidl`
    /// filtered by `SHCONTF_*` flags (`SHCONTF_FOLDERS`, `SHCONTF_NONFOLDERS`,
    /// `SHCONTF_INCLUDEHIDDEN`).
    pub fn enum_objects(&self, folder_pidl: &Pidl, shcontf: u32) -> Result<Vec<Pidl>, NamespaceError> {
        let key = self.pidl_to_node_key(folder_pidl)?;
        let folder = self
            .nodes
            .get(&key)
            .ok_or(NamespaceError::InvalidPidl)?;
        if (folder.attributes & SFGAO_FOLDER) == 0 {
            return Err(NamespaceError::NotAFolder(folder.parsing_name.clone()));
        }

        let want_folders = (shcontf & SHCONTF_FOLDERS) != 0;
        let want_nonfolders = (shcontf & SHCONTF_NONFOLDERS) != 0;
        let want_hidden = (shcontf & SHCONTF_INCLUDEHIDDEN) != 0;

        let mut results = Vec::new();

        // Virtual children (e.g. Desktop -> My Computer/Recycle Bin; My Computer -> C:\, Control Panel).
        if let Some(vchildren) = self.virtual_children.get(&key) {
            for child_key in vchildren {
                if let Some(child) = self.nodes.get(child_key) {
                    if !matches_shcontf(child.attributes, want_folders, want_nonfolders, want_hidden) {
                        continue;
                    }
                    let item = match &child.kind {
                        NamespaceNodeKind::VirtualFolder { clsid } => {
                            ShItemId::typed(SHID_ROOT_REGITEM, clsid)
                        }
                        NamespaceNodeKind::Drive => {
                            ShItemId::typed(SHID_COMPUTER_FIXED, &child.parsing_name)
                        }
                        NamespaceNodeKind::Folder => {
                            ShItemId::typed(SHID_FS_DIRECTORY, &child.display_name)
                        }
                        NamespaceNodeKind::File => {
                            ShItemId::typed(SHID_FS_FILE, &child.display_name)
                        }
                    };
                    results.push(il_append_id(Some(folder_pidl), item, true));
                }
            }
        }

        // Filesystem children if this node is a drive or folder.
        if matches!(folder.kind, NamespaceNodeKind::Drive | NamespaceNodeKind::Folder) {
            for child_path in self.list_direct_fs_children(&folder.parsing_name) {
                if let Some(child) = self.get_node(&child_path) {
                    if !matches_shcontf(child.attributes, want_folders, want_nonfolders, want_hidden) {
                        continue;
                    }
                    let tag = match child.kind {
                        NamespaceNodeKind::File => SHID_FS_FILE,
                        _ => SHID_FS_DIRECTORY,
                    };
                    let item = ShItemId::typed(tag, &child.display_name);
                    results.push(il_append_id(Some(folder_pidl), item, true));
                }
            }
        }

        Ok(results)
    }

    fn pidl_to_node_key(&self, pidl: &Pidl) -> Result<String, NamespaceError> {
        if pidl.items.is_empty() {
            return Ok(String::new());
        }
        let first = &pidl.items[0];
        let first_kind = first.kind().ok_or(NamespaceError::InvalidPidl)?;
        let first_name = first.name_str().ok_or(NamespaceError::InvalidPidl)?;

        if first_kind == SHID_ROOT_REGITEM {
            if pidl.items.len() == 1 {
                let key = format!("::{}", first_name).to_ascii_lowercase();
                if self.nodes.contains_key(&key) {
                    return Ok(key);
                }
                return Err(NamespaceError::InvalidPidl);
            }

            // Nested under My Computer: either a virtual folder (Control Panel) or a drive.
            if first_name.eq_ignore_ascii_case(CLSID_MY_COMPUTER) {
                let second = &pidl.items[1];
                let second_kind = second.kind().ok_or(NamespaceError::InvalidPidl)?;
                let second_name = second.name_str().ok_or(NamespaceError::InvalidPidl)?;

                if second_kind == SHID_ROOT_REGITEM && pidl.items.len() == 2 {
                    let key = format!("::{}", second_name).to_ascii_lowercase();
                    if self.nodes.contains_key(&key) {
                        return Ok(key);
                    }
                    return Err(NamespaceError::InvalidPidl);
                }

                if second_kind == SHID_COMPUTER_FIXED {
                    let mut path = second_name.to_string();
                    for item in &pidl.items[2..] {
                        let seg = item.name_str().ok_or(NamespaceError::InvalidPidl)?;
                        if !path.ends_with('\\') {
                            path.push('\\');
                        }
                        path.push_str(seg);
                    }
                    let canonical = canonicalize_fs_path(&path)?;
                    let key = normalize_key(&canonical);
                    if self.nodes.contains_key(&key) {
                        return Ok(key);
                    }
                }
            }
        }

        Err(NamespaceError::InvalidPidl)
    }
}

fn matches_shcontf(attrs: u32, want_folders: bool, want_nonfolders: bool, want_hidden: bool) -> bool {
    if (attrs & SFGAO_HIDDEN) != 0 && !want_hidden {
        return false;
    }
    let is_folder = (attrs & SFGAO_FOLDER) != 0;
    (is_folder && want_folders) || (!is_folder && want_nonfolders)
}

// ---------------------------------------------------------------------------
// Path canonicalization helpers (shared across submodules)
// ---------------------------------------------------------------------------

/// Canonicalizes a Windows drive path (`/` -> `\`, collapses duplicate slashes,
/// uppercases drive letter, strips trailing backslash except on drive root).
pub(crate) fn canonicalize_fs_path(path: &str) -> Result<String, NamespaceError> {
    let trimmed = path.trim();
    if trimmed.len() < 2 {
        return Err(NamespaceError::InvalidPath(path.to_string()));
    }
    let bytes = trimmed.as_bytes();
    if !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return Err(NamespaceError::InvalidPath(path.to_string()));
    }
    let drive = (bytes[0] as char).to_ascii_uppercase();
    let rest = &trimmed[2..];
    let mut parts: Vec<&str> = Vec::new();
    for seg in rest.split(|c| c == '\\' || c == '/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    if parts.is_empty() {
        Ok(format!("{}:\\", drive))
    } else {
        let mut out = format!("{}:", drive);
        for p in parts {
            out.push('\\');
            out.push_str(p);
        }
        Ok(out)
    }
}

/// Lowercases a canonical path for case-insensitive NT lookup.
pub(crate) fn normalize_key(canonical: &str) -> String {
    canonical.to_ascii_lowercase()
}

/// Returns the parent directory path of a canonical path, or `None` for a drive root.
pub(crate) fn parent_fs_path(canonical: &str) -> Option<String> {
    if canonical.len() <= 3 {
        return None;
    }
    let idx = canonical.rfind('\\')?;
    if idx <= 2 {
        Some(format!("{}\\", &canonical[..2]))
    } else {
        Some(canonical[..idx].to_string())
    }
}

/// Returns the final path component (file or folder name).
pub(crate) fn leaf_name(canonical: &str) -> &str {
    if canonical.len() <= 3 {
        return canonical;
    }
    match canonical.rfind('\\') {
        Some(idx) => &canonical[idx + 1..],
        None => canonical,
    }
}
