//! Win32 `comctl32.dll` v5.82 and v6.0 ordinal exports, PropertySheet engine,
//! window subclassing chain, DSA/DPA dynamic arrays, and missing named exports.
//!
//! Extends `crate::comctl32_exact` with:
//! - Ordinal export table covering `#17` (`InitCommonControls`), `#320`-`#327` /
//!   `#387`-`#388` (DSA dynamic structure arrays), `#328`-`#340` / `#385`-`#386`
//!   (DPA dynamic pointer arrays), `#344`-`#345` (`TaskDialog` / `TaskDialogIndirect`),
//!   and `#410`-`#413` (`SetWindowSubclass`, `GetWindowSubclass`,
//!   `RemoveWindowSubclass`, `DefSubclassProc`).
//! - Tabbed and wizard `PropertySheetW` / `PropertySheetA` engine with
//!   `CreatePropertySheetPageW` / `CreatePropertySheetPageA`,
//!   `DestroyPropertySheetPage`, full `PSN_*` notification lifecycle, `PSM_*`
//!   message handling, `SysTabControl32` synchronization, and `RecompDialogSpec`
//!   frame trees.
//! - Missing named exports: `CreateStatusWindowW` / `CreateStatusWindowA`,
//!   `CreateToolbarEx`, `ImageList_GetIcon`, `ImageList_SetBkColor`, and
//!   `ImageList_SetIconSize`.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::comctl32_exact::{
    CLR_DEFAULT, CLR_NONE, ComCtlHost, HImageList, ICC_BAR_CLASSES, ICC_WIN95_CLASSES, IDCANCEL,
    IDOK, ILC_COLOR32, ILC_MASK, ILD_MASK, ILD_PRESERVEALPHA, ImageList, Rgba32, RgbaSurface,
    SysTabControl32, TBSTYLE_TOOLTIPS, TbButton, TcItem, TaskDialogConfig, TaskDialogEvent,
    TaskDialogResult, WM_USER, task_dialog_indirect,
};
use crate::recomp::{
    DialogBaseUnits, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};

// ============================================================================
// Ordinal & Named Export Table (comctl32.dll)
// ============================================================================

pub const ORD_INIT_COMMON_CONTROLS: u16 = 17;

pub const ORD_DSA_CREATE: u16 = 320;
pub const ORD_DSA_DESTROY: u16 = 321;
pub const ORD_DSA_GET_ITEM: u16 = 322;
pub const ORD_DSA_GET_ITEM_PTR: u16 = 323;
pub const ORD_DSA_INSERT_ITEM: u16 = 324;
pub const ORD_DSA_SET_ITEM: u16 = 325;
pub const ORD_DSA_DELETE_ITEM: u16 = 326;
pub const ORD_DSA_DELETE_ALL_ITEMS: u16 = 327;

pub const ORD_DPA_CREATE: u16 = 328;
pub const ORD_DPA_DESTROY: u16 = 329;
pub const ORD_DPA_GROW: u16 = 330;
pub const ORD_DPA_CLONE: u16 = 331;
pub const ORD_DPA_GET_PTR: u16 = 332;
pub const ORD_DPA_GET_PTR_INDEX: u16 = 333;
pub const ORD_DPA_INSERT_PTR: u16 = 334;
pub const ORD_DPA_SET_PTR: u16 = 335;
pub const ORD_DPA_DELETE_PTR: u16 = 336;
pub const ORD_DPA_DELETE_ALL_PTRS: u16 = 337;
pub const ORD_DPA_SORT: u16 = 338;
pub const ORD_DPA_SEARCH: u16 = 339;
pub const ORD_DPA_CREATE_EX: u16 = 340;

pub const ORD_TASK_DIALOG: u16 = 344;
pub const ORD_TASK_DIALOG_INDIRECT: u16 = 345;

pub const ORD_DPA_ENUM_CALLBACK: u16 = 385;
pub const ORD_DPA_DESTROY_CALLBACK: u16 = 386;
pub const ORD_DSA_ENUM_CALLBACK: u16 = 387;
pub const ORD_DSA_DESTROY_CALLBACK: u16 = 388;

pub const ORD_SET_WINDOW_SUBCLASS: u16 = 410;
pub const ORD_GET_WINDOW_SUBCLASS: u16 = 411;
pub const ORD_REMOVE_WINDOW_SUBCLASS: u16 = 412;
pub const ORD_DEF_SUBCLASS_PROC: u16 = 413;

/// Functional group for a `comctl32.dll` ordinal export.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ComCtlExportCategory {
    Init,
    Dsa,
    Dpa,
    TaskDialog,
    Subclass,
}

/// Entry in the `comctl32.dll` ordinal export directory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ComCtlOrdinalExport {
    pub ordinal: u16,
    pub name: &'static str,
    pub category: ComCtlExportCategory,
}

/// Authentic `comctl32.dll` ordinal exports implemented by this module.
pub const COMCTL32_ORDINAL_EXPORTS: &[ComCtlOrdinalExport] = &[
    ComCtlOrdinalExport {
        ordinal: ORD_INIT_COMMON_CONTROLS,
        name: "InitCommonControls",
        category: ComCtlExportCategory::Init,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_CREATE,
        name: "DSA_Create",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_DESTROY,
        name: "DSA_Destroy",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_GET_ITEM,
        name: "DSA_GetItem",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_GET_ITEM_PTR,
        name: "DSA_GetItemPtr",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_INSERT_ITEM,
        name: "DSA_InsertItem",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_SET_ITEM,
        name: "DSA_SetItem",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_DELETE_ITEM,
        name: "DSA_DeleteItem",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_DELETE_ALL_ITEMS,
        name: "DSA_DeleteAllItems",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_CREATE,
        name: "DPA_Create",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_DESTROY,
        name: "DPA_Destroy",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_GROW,
        name: "DPA_Grow",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_CLONE,
        name: "DPA_Clone",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_GET_PTR,
        name: "DPA_GetPtr",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_GET_PTR_INDEX,
        name: "DPA_GetPtrIndex",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_INSERT_PTR,
        name: "DPA_InsertPtr",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_SET_PTR,
        name: "DPA_SetPtr",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_DELETE_PTR,
        name: "DPA_DeletePtr",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_DELETE_ALL_PTRS,
        name: "DPA_DeleteAllPtrs",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_SORT,
        name: "DPA_Sort",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_SEARCH,
        name: "DPA_Search",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_CREATE_EX,
        name: "DPA_CreateEx",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_TASK_DIALOG,
        name: "TaskDialog",
        category: ComCtlExportCategory::TaskDialog,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_TASK_DIALOG_INDIRECT,
        name: "TaskDialogIndirect",
        category: ComCtlExportCategory::TaskDialog,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_ENUM_CALLBACK,
        name: "DPA_EnumCallback",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DPA_DESTROY_CALLBACK,
        name: "DPA_DestroyCallback",
        category: ComCtlExportCategory::Dpa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_ENUM_CALLBACK,
        name: "DSA_EnumCallback",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DSA_DESTROY_CALLBACK,
        name: "DSA_DestroyCallback",
        category: ComCtlExportCategory::Dsa,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_SET_WINDOW_SUBCLASS,
        name: "SetWindowSubclass",
        category: ComCtlExportCategory::Subclass,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_GET_WINDOW_SUBCLASS,
        name: "GetWindowSubclass",
        category: ComCtlExportCategory::Subclass,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_REMOVE_WINDOW_SUBCLASS,
        name: "RemoveWindowSubclass",
        category: ComCtlExportCategory::Subclass,
    },
    ComCtlOrdinalExport {
        ordinal: ORD_DEF_SUBCLASS_PROC,
        name: "DefSubclassProc",
        category: ComCtlExportCategory::Subclass,
    },
];

/// Named exports added on top of `crate::comctl32_exact`.
pub const COMCTL32_NAMED_EXPORTS: &[&str] = &[
    "InitCommonControls",
    "CreatePropertySheetPageW",
    "CreatePropertySheetPageA",
    "DestroyPropertySheetPage",
    "PropertySheetW",
    "PropertySheetA",
    "CreateStatusWindowW",
    "CreateStatusWindowA",
    "CreateToolbarEx",
    "ImageList_GetIcon",
    "ImageList_SetBkColor",
    "ImageList_SetIconSize",
    "SetWindowSubclass",
    "GetWindowSubclass",
    "RemoveWindowSubclass",
    "DefSubclassProc",
    "TaskDialog",
    "TaskDialogIndirect",
    "DSA_Create",
    "DSA_Destroy",
    "DSA_GetItem",
    "DSA_GetItemPtr",
    "DSA_InsertItem",
    "DSA_SetItem",
    "DSA_DeleteItem",
    "DSA_DeleteAllItems",
    "DSA_EnumCallback",
    "DSA_DestroyCallback",
    "DPA_Create",
    "DPA_CreateEx",
    "DPA_Destroy",
    "DPA_Grow",
    "DPA_Clone",
    "DPA_GetPtr",
    "DPA_GetPtrIndex",
    "DPA_InsertPtr",
    "DPA_SetPtr",
    "DPA_DeletePtr",
    "DPA_DeleteAllPtrs",
    "DPA_Sort",
    "DPA_Search",
    "DPA_EnumCallback",
    "DPA_DestroyCallback",
];

/// Look up a `comctl32.dll` export by ordinal number.
pub fn resolve_ordinal(ordinal: u16) -> Option<&'static ComCtlOrdinalExport> {
    COMCTL32_ORDINAL_EXPORTS
        .iter()
        .find(|entry| entry.ordinal == ordinal)
}

/// Look up the ordinal assigned to a `comctl32.dll` export name, if exported by ordinal.
pub fn resolve_name_to_ordinal(name: &str) -> Option<u16> {
    COMCTL32_ORDINAL_EXPORTS
        .iter()
        .find(|entry| entry.name == name)
        .map(|entry| entry.ordinal)
}

/// Check whether a named export is provided by this extension module.
pub fn has_named_export(name: &str) -> bool {
    COMCTL32_NAMED_EXPORTS.contains(&name)
}

// ============================================================================
// Dynamic Array Shared Constants (dpa_dsa.h / commctrl.h)
// ============================================================================

pub const DA_LAST: i32 = 0x7FFF_FFFF;
pub const DA_APPEND: i32 = 0x7FFF_FFFF;
pub const DA_ERR: i32 = -1;

pub const DPAS_SORTED: u32 = 0x0001;
pub const DPAS_INSERTBEFORE: u32 = 0x0002;
pub const DPAS_INSERTAFTER: u32 = 0x0004;

/// Opaque handle to a Dynamic Structure Array (`HDSA`). `0` is NULL.
pub type Hdsa = u32;

/// Opaque handle to a Dynamic Pointer Array (`HDPA`). `0` is NULL.
pub type Hdpa = u32;

// ============================================================================
// DSA (#320-#327, #387-#388) - Dynamic Structure Array
// ============================================================================

/// Contiguous byte-packed Dynamic Structure Array (`DSA`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Dsa {
    item_size: usize,
    grow_count: usize,
    count: usize,
    capacity: usize,
    storage: Vec<u8>,
}

impl Dsa {
    /// Allocate a new DSA holding fixed-size `cb_item`-byte structures.
    pub fn create(cb_item: i32, c_item_grow: i32) -> Option<Self> {
        if cb_item <= 0 {
            return None;
        }
        let item_size = cb_item as usize;
        let grow_count = if c_item_grow <= 0 {
            1
        } else {
            c_item_grow as usize
        };
        Some(Self {
            item_size,
            grow_count,
            count: 0,
            capacity: 0,
            storage: Vec::new(),
        })
    }

    pub const fn item_size(&self) -> usize {
        self.item_size
    }

    pub const fn grow_count(&self) -> usize {
        self.grow_count
    }

    pub const fn len(&self) -> usize {
        self.count
    }

    pub const fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub const fn capacity(&self) -> usize {
        self.capacity
    }

    fn ensure_capacity(&mut self, needed: usize) -> bool {
        if needed <= self.capacity {
            return true;
        }
        let rounded = needed
            .checked_add(self.grow_count - 1)
            .map(|n| (n / self.grow_count) * self.grow_count);
        let Some(new_cap) = rounded else {
            return false;
        };
        let Some(new_bytes) = new_cap.checked_mul(self.item_size) else {
            return false;
        };
        if self.storage.capacity() < new_bytes {
            self.storage.reserve(new_bytes - self.storage.len());
        }
        self.capacity = new_cap;
        true
    }

    /// `DSA_GetItem`: copies item bytes at `index` into `out`.
    pub fn get_item(&self, index: i32, out: &mut [u8]) -> bool {
        if out.len() < self.item_size {
            return false;
        }
        let Some(src) = self.get_item_ptr(index) else {
            return false;
        };
        out[..self.item_size].copy_from_slice(src);
        true
    }

    /// `DSA_GetItemPtr`: returns an immutable slice to the item at `index`.
    pub fn get_item_ptr(&self, index: i32) -> Option<&[u8]> {
        if index < 0 {
            return None;
        }
        let idx = index as usize;
        if idx >= self.count {
            return None;
        }
        let start = idx * self.item_size;
        Some(&self.storage[start..start + self.item_size])
    }

    /// Mutable variant of `DSA_GetItemPtr`.
    pub fn get_item_ptr_mut(&mut self, index: i32) -> Option<&mut [u8]> {
        if index < 0 {
            return None;
        }
        let idx = index as usize;
        if idx >= self.count {
            return None;
        }
        let start = idx * self.item_size;
        Some(&mut self.storage[start..start + self.item_size])
    }

    /// `DSA_InsertItem`: inserts `item` (or zero bytes if `None`) at `index`.
    /// Any `index >= count` (including `DA_APPEND` / `DA_LAST`) appends at the end.
    pub fn insert_item(&mut self, index: i32, item: Option<&[u8]>) -> i32 {
        if index < 0 {
            return DA_ERR;
        }
        if let Some(bytes) = item {
            if bytes.len() < self.item_size {
                return DA_ERR;
            }
        }
        let insert_at = (index as usize).min(self.count);
        let new_count = match self.count.checked_add(1) {
            Some(c) if c <= i32::MAX as usize => c,
            _ => return DA_ERR,
        };
        if !self.ensure_capacity(new_count) {
            return DA_ERR;
        }

        let old_len = self.count * self.item_size;
        let new_len = new_count * self.item_size;
        self.storage.resize(new_len, 0);

        let byte_pos = insert_at * self.item_size;
        if insert_at < self.count {
            self.storage
                .copy_within(byte_pos..old_len, byte_pos + self.item_size);
        }

        if let Some(bytes) = item {
            self.storage[byte_pos..byte_pos + self.item_size]
                .copy_from_slice(&bytes[..self.item_size]);
        } else {
            self.storage[byte_pos..byte_pos + self.item_size].fill(0);
        }

        self.count = new_count;
        insert_at as i32
    }

    /// `DSA_SetItem`: writes `item` at `index`, extending with zeroed elements
    /// when `index >= count` (matching Win32 `comctl32` behavior).
    pub fn set_item(&mut self, index: i32, item: &[u8]) -> bool {
        if index < 0 || item.len() < self.item_size {
            return false;
        }
        let idx = index as usize;
        if idx >= self.count {
            let new_count = match idx.checked_add(1) {
                Some(c) if c <= i32::MAX as usize => c,
                _ => return false,
            };
            if !self.ensure_capacity(new_count) {
                return false;
            }
            self.storage.resize(new_count * self.item_size, 0);
            self.count = new_count;
        }
        let start = idx * self.item_size;
        self.storage[start..start + self.item_size].copy_from_slice(&item[..self.item_size]);
        true
    }

    /// `DSA_DeleteItem`: deletes the item at `index` and compacts trailing items.
    pub fn delete_item(&mut self, index: i32) -> bool {
        if index < 0 {
            return false;
        }
        let idx = index as usize;
        if idx >= self.count {
            return false;
        }
        let start = idx * self.item_size;
        let next = start + self.item_size;
        let end = self.count * self.item_size;
        if next < end {
            self.storage.copy_within(next..end, start);
        }
        self.count -= 1;
        self.storage.truncate(self.count * self.item_size);
        true
    }

    /// `DSA_DeleteAllItems`: removes all items while keeping item size and grow count.
    pub fn delete_all_items(&mut self) {
        self.count = 0;
        self.storage.clear();
    }

    /// `DSA_EnumCallback`: visits each item in index order until `callback` returns `false`.
    pub fn enum_callback<F>(&mut self, mut callback: F)
    where
        F: FnMut(&mut [u8]) -> bool,
    {
        for i in 0..self.count {
            let start = i * self.item_size;
            let slice = &mut self.storage[start..start + self.item_size];
            if !callback(slice) {
                break;
            }
        }
    }
}

/// Handle table managing `HDSA` instances (`#320`-`#327`, `#387`-`#388`).
#[derive(Debug, Default)]
pub struct DsaTable {
    next_handle: Hdsa,
    arrays: BTreeMap<Hdsa, Dsa>,
}

impl DsaTable {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            arrays: BTreeMap::new(),
        }
    }

    /// `#320 DSA_Create(cbItem, cItemGrow)`.
    pub fn dsa_create(&mut self, cb_item: i32, c_item_grow: i32) -> Option<Hdsa> {
        let dsa = Dsa::create(cb_item, c_item_grow)?;
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.arrays.insert(handle, dsa);
        Some(handle)
    }

    /// `#321 DSA_Destroy(hdsa)`. Win32 returns `TRUE` when `hdsa == NULL`.
    pub fn dsa_destroy(&mut self, hdsa: Hdsa) -> bool {
        if hdsa == 0 {
            return true;
        }
        self.arrays.remove(&hdsa).is_some()
    }

    /// `DSA_GetItemCount(hdsa)` macro.
    pub fn dsa_get_item_count(&self, hdsa: Hdsa) -> i32 {
        self.arrays.get(&hdsa).map_or(0, |d| d.len() as i32)
    }

    /// `#322 DSA_GetItem(hdsa, i, pitem)`.
    pub fn dsa_get_item(&self, hdsa: Hdsa, index: i32, out: &mut [u8]) -> bool {
        self.arrays
            .get(&hdsa)
            .is_some_and(|d| d.get_item(index, out))
    }

    /// `#323 DSA_GetItemPtr(hdsa, i)` (immutable).
    pub fn dsa_get_item_ptr(&self, hdsa: Hdsa, index: i32) -> Option<&[u8]> {
        self.arrays.get(&hdsa)?.get_item_ptr(index)
    }

    /// `#323 DSA_GetItemPtr(hdsa, i)` (mutable).
    pub fn dsa_get_item_ptr_mut(&mut self, hdsa: Hdsa, index: i32) -> Option<&mut [u8]> {
        self.arrays.get_mut(&hdsa)?.get_item_ptr_mut(index)
    }

    /// `#324 DSA_InsertItem(hdsa, i, pitem)`.
    pub fn dsa_insert_item(&mut self, hdsa: Hdsa, index: i32, item: Option<&[u8]>) -> i32 {
        self.arrays
            .get_mut(&hdsa)
            .map_or(DA_ERR, |d| d.insert_item(index, item))
    }

    /// `#325 DSA_SetItem(hdsa, i, pitem)`.
    pub fn dsa_set_item(&mut self, hdsa: Hdsa, index: i32, item: &[u8]) -> bool {
        self.arrays
            .get_mut(&hdsa)
            .is_some_and(|d| d.set_item(index, item))
    }

    /// `#326 DSA_DeleteItem(hdsa, i)`.
    pub fn dsa_delete_item(&mut self, hdsa: Hdsa, index: i32) -> bool {
        self.arrays
            .get_mut(&hdsa)
            .is_some_and(|d| d.delete_item(index))
    }

    /// `#327 DSA_DeleteAllItems(hdsa)`.
    pub fn dsa_delete_all_items(&mut self, hdsa: Hdsa) -> bool {
        let Some(d) = self.arrays.get_mut(&hdsa) else {
            return false;
        };
        d.delete_all_items();
        true
    }

    /// `#387 DSA_EnumCallback(hdsa, pfnCB, pData)`.
    pub fn dsa_enum_callback<F>(&mut self, hdsa: Hdsa, callback: F)
    where
        F: FnMut(&mut [u8]) -> bool,
    {
        if let Some(d) = self.arrays.get_mut(&hdsa) {
            d.enum_callback(callback);
        }
    }

    /// `#388 DSA_DestroyCallback(hdsa, pfnCB, pData)`.
    pub fn dsa_destroy_callback<F>(&mut self, hdsa: Hdsa, callback: F) -> bool
    where
        F: FnMut(&mut [u8]) -> bool,
    {
        if hdsa == 0 {
            return true;
        }
        let Some(mut d) = self.arrays.remove(&hdsa) else {
            return false;
        };
        d.enum_callback(callback);
        true
    }
}

// ============================================================================
// DPA (#328-#340, #385-#386) - Dynamic Pointer Array
// ============================================================================

/// Dynamic Pointer Array (`DPA`) storing opaque pointer values (`usize`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Dpa {
    grow_count: usize,
    heap_handle: u32,
    items: Vec<usize>,
}

impl Dpa {
    /// Allocate a new DPA with growth increment `cp_grow` and optional heap handle.
    pub fn create_ex(cp_grow: i32, heap_handle: u32) -> Self {
        // Win32 comctl32 clamps grow size to at least 8 when <= 0.
        let grow_count = if cp_grow <= 0 { 8 } else { cp_grow as usize };
        Self {
            grow_count,
            heap_handle,
            items: Vec::new(),
        }
    }

    pub const fn grow_count(&self) -> usize {
        self.grow_count
    }

    pub const fn heap_handle(&self) -> u32 {
        self.heap_handle
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn capacity(&self) -> usize {
        self.items.capacity()
    }

    /// `DPA_Grow`: ensures backing capacity is at least `cp` entries.
    pub fn grow(&mut self, cp: i32) -> bool {
        if cp < 0 {
            return false;
        }
        let needed = cp as usize;
        if needed <= self.items.capacity() {
            return true;
        }
        let rounded = needed
            .checked_add(self.grow_count - 1)
            .map(|n| (n / self.grow_count) * self.grow_count);
        let Some(new_cap) = rounded else {
            return false;
        };
        self.items.reserve(new_cap.saturating_sub(self.items.len()));
        true
    }

    /// `DPA_GetPtr`: returns the pointer at `index`, or `None` if out of bounds.
    pub fn get_ptr(&self, index: i32) -> Option<usize> {
        if index < 0 {
            return None;
        }
        self.items.get(index as usize).copied()
    }

    /// `DPA_GetPtrIndex`: linear search for `ptr`, returning its index or `-1`.
    pub fn get_ptr_index(&self, ptr: usize) -> i32 {
        self.items
            .iter()
            .position(|&p| p == ptr)
            .map_or(DA_ERR, |i| i as i32)
    }

    /// `DPA_InsertPtr`: inserts `ptr` at `index` (clamped to `len` for `DA_APPEND`).
    pub fn insert_ptr(&mut self, index: i32, ptr: usize) -> i32 {
        if index < 0 {
            return DA_ERR;
        }
        let insert_at = (index as usize).min(self.items.len());
        if self.items.len() >= i32::MAX as usize {
            return DA_ERR;
        }
        if self.items.len() == self.items.capacity() {
            let target = self.items.len().saturating_add(self.grow_count);
            self.items.reserve(target - self.items.len());
        }
        self.items.insert(insert_at, ptr);
        insert_at as i32
    }

    /// `DPA_SetPtr`: sets `ptr` at `index`, extending with `0` (NULL) if `index >= len`.
    pub fn set_ptr(&mut self, index: i32, ptr: usize) -> bool {
        if index < 0 {
            return false;
        }
        let idx = index as usize;
        if idx >= self.items.len() {
            let new_len = match idx.checked_add(1) {
                Some(n) if n <= i32::MAX as usize => n,
                _ => return false,
            };
            if !self.grow(new_len as i32) {
                return false;
            }
            self.items.resize(new_len, 0);
        }
        self.items[idx] = ptr;
        true
    }

    /// `DPA_DeletePtr`: removes and returns the pointer at `index`.
    pub fn delete_ptr(&mut self, index: i32) -> Option<usize> {
        if index < 0 {
            return None;
        }
        let idx = index as usize;
        if idx >= self.items.len() {
            return None;
        }
        Some(self.items.remove(idx))
    }

    /// `DPA_DeleteAllPtrs`: empties the array.
    pub fn delete_all_ptrs(&mut self) {
        self.items.clear();
    }

    /// `DPA_Sort`: sorts items using Win32 comparator returning `< 0`, `0`, or `> 0`.
    pub fn sort<F>(&mut self, mut compare: F) -> bool
    where
        F: FnMut(usize, usize) -> i32,
    {
        self.items.sort_by(|&a, &b| compare(a, b).cmp(&0));
        true
    }

    /// `DPA_Search`: searches for `find` starting at `start` using `DPAS_*` options.
    pub fn search<F>(&self, find: usize, start: i32, mut compare: F, options: u32) -> i32
    where
        F: FnMut(usize, usize) -> i32,
    {
        let sorted = (options & DPAS_SORTED) != 0;
        if !sorted {
            let begin = start.max(0) as usize;
            for (i, &p) in self.items.iter().enumerate().skip(begin) {
                if compare(find, p) == 0 {
                    return i as i32;
                }
            }
            return DA_ERR;
        }

        // Binary search on sorted array.
        let mut lo: usize = 0;
        let mut hi: usize = self.items.len();
        let mut found: Option<usize> = None;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let cmp = compare(find, self.items[mid]);
            if cmp == 0 {
                found = Some(mid);
                break;
            } else if cmp < 0 {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }

        if let Some(mut idx) = found {
            if (options & DPAS_INSERTBEFORE) != 0 {
                while idx > 0 && compare(find, self.items[idx - 1]) == 0 {
                    idx -= 1;
                }
            } else if (options & DPAS_INSERTAFTER) != 0 {
                while idx + 1 < self.items.len() && compare(find, self.items[idx + 1]) == 0 {
                    idx += 1;
                }
            }
            return idx as i32;
        }

        if (options & (DPAS_INSERTBEFORE | DPAS_INSERTAFTER)) != 0 {
            lo as i32
        } else {
            DA_ERR
        }
    }

    /// `DPA_EnumCallback`: invokes `callback(ptr)` for each element until it returns `false`.
    pub fn enum_callback<F>(&self, mut callback: F)
    where
        F: FnMut(usize) -> bool,
    {
        for &ptr in &self.items {
            if !callback(ptr) {
                break;
            }
        }
    }
}

/// Handle table managing `HDPA` instances (`#328`-`#340`, `#385`-`#386`).
#[derive(Debug, Default)]
pub struct DpaTable {
    next_handle: Hdpa,
    arrays: BTreeMap<Hdpa, Dpa>,
}

impl DpaTable {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            arrays: BTreeMap::new(),
        }
    }

    /// `#328 DPA_Create(cpGrow)`.
    pub fn dpa_create(&mut self, cp_grow: i32) -> Hdpa {
        self.dpa_create_ex(cp_grow, 0)
    }

    /// `#340 DPA_CreateEx(cpGrow, hheap)`.
    pub fn dpa_create_ex(&mut self, cp_grow: i32, heap_handle: u32) -> Hdpa {
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.arrays
            .insert(handle, Dpa::create_ex(cp_grow, heap_handle));
        handle
    }

    /// `#329 DPA_Destroy(hdpa)`. Win32 returns `TRUE` when `hdpa == NULL`.
    pub fn dpa_destroy(&mut self, hdpa: Hdpa) -> bool {
        if hdpa == 0 {
            return true;
        }
        self.arrays.remove(&hdpa).is_some()
    }

    /// `#330 DPA_Grow(hdpa, cp)`.
    pub fn dpa_grow(&mut self, hdpa: Hdpa, cp: i32) -> bool {
        self.arrays.get_mut(&hdpa).is_some_and(|d| d.grow(cp))
    }

    /// `#331 DPA_Clone(hdpaSource, hdpaNew)`.
    /// If `hdpa_new` is `None`, allocates a new DPA; otherwise overwrites `hdpa_new`.
    pub fn dpa_clone(&mut self, hdpa_src: Hdpa, hdpa_new: Option<Hdpa>) -> Option<Hdpa> {
        let cloned = self.arrays.get(&hdpa_src)?.clone();
        match hdpa_new {
            None => {
                let handle = self.next_handle;
                self.next_handle = self.next_handle.wrapping_add(1).max(1);
                self.arrays.insert(handle, cloned);
                Some(handle)
            }
            Some(dst_handle) => {
                let dst = self.arrays.get_mut(&dst_handle)?;
                dst.items = cloned.items;
                Some(dst_handle)
            }
        }
    }

    /// `DPA_GetPtrCount(hdpa)` macro.
    pub fn dpa_get_ptr_count(&self, hdpa: Hdpa) -> i32 {
        self.arrays.get(&hdpa).map_or(0, |d| d.len() as i32)
    }

    /// `#332 DPA_GetPtr(hdpa, i)`.
    pub fn dpa_get_ptr(&self, hdpa: Hdpa, index: i32) -> Option<usize> {
        self.arrays.get(&hdpa)?.get_ptr(index)
    }

    /// `#333 DPA_GetPtrIndex(hdpa, p)`.
    pub fn dpa_get_ptr_index(&self, hdpa: Hdpa, ptr: usize) -> i32 {
        self.arrays
            .get(&hdpa)
            .map_or(DA_ERR, |d| d.get_ptr_index(ptr))
    }

    /// `#334 DPA_InsertPtr(hdpa, i, p)`.
    pub fn dpa_insert_ptr(&mut self, hdpa: Hdpa, index: i32, ptr: usize) -> i32 {
        self.arrays
            .get_mut(&hdpa)
            .map_or(DA_ERR, |d| d.insert_ptr(index, ptr))
    }

    /// `#335 DPA_SetPtr(hdpa, i, p)`.
    pub fn dpa_set_ptr(&mut self, hdpa: Hdpa, index: i32, ptr: usize) -> bool {
        self.arrays
            .get_mut(&hdpa)
            .is_some_and(|d| d.set_ptr(index, ptr))
    }

    /// `#336 DPA_DeletePtr(hdpa, i)`.
    pub fn dpa_delete_ptr(&mut self, hdpa: Hdpa, index: i32) -> Option<usize> {
        self.arrays.get_mut(&hdpa)?.delete_ptr(index)
    }

    /// `#337 DPA_DeleteAllPtrs(hdpa)`.
    pub fn dpa_delete_all_ptrs(&mut self, hdpa: Hdpa) -> bool {
        let Some(d) = self.arrays.get_mut(&hdpa) else {
            return false;
        };
        d.delete_all_ptrs();
        true
    }

    /// `#338 DPA_Sort(hdpa, pfnCompare, lParam)`.
    pub fn dpa_sort<F>(&mut self, hdpa: Hdpa, compare: F) -> bool
    where
        F: FnMut(usize, usize) -> i32,
    {
        self.arrays.get_mut(&hdpa).is_some_and(|d| d.sort(compare))
    }

    /// `#339 DPA_Search(hdpa, pFind, iStart, pfnCompare, lParam, uOptions)`.
    pub fn dpa_search<F>(
        &self,
        hdpa: Hdpa,
        find: usize,
        start: i32,
        compare: F,
        options: u32,
    ) -> i32
    where
        F: FnMut(usize, usize) -> i32,
    {
        self.arrays
            .get(&hdpa)
            .map_or(DA_ERR, |d| d.search(find, start, compare, options))
    }

    /// `#385 DPA_EnumCallback(hdpa, pfnCB, pData)`.
    pub fn dpa_enum_callback<F>(&self, hdpa: Hdpa, callback: F)
    where
        F: FnMut(usize) -> bool,
    {
        if let Some(d) = self.arrays.get(&hdpa) {
            d.enum_callback(callback);
        }
    }

    /// `#386 DPA_DestroyCallback(hdpa, pfnCB, pData)`.
    pub fn dpa_destroy_callback<F>(&mut self, hdpa: Hdpa, callback: F) -> bool
    where
        F: FnMut(usize) -> bool,
    {
        if hdpa == 0 {
            return true;
        }
        let Some(d) = self.arrays.remove(&hdpa) else {
            return false;
        };
        d.enum_callback(callback);
        true
    }
}

// ============================================================================
// Window Subclassing Chain (#410-#413)
// ============================================================================

pub const WM_NCDESTROY: u32 = 0x0082;

/// Identifier for a registered `SUBCLASSPROC` callback. `0` is invalid/NULL.
pub type SubclassProcId = usize;

/// Single node in a per-`HWND` subclassing chain (`SUBCLASS_CALL`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SubclassProcEntry {
    pub pfn_subclass: SubclassProcId,
    pub u_id_subclass: usize,
    pub dw_ref_data: usize,
    pub removed: bool,
}

/// Active dispatch frame pushed onto the per-`HWND` frame stack (`SUBCLASS_FRAME`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SubclassFrame {
    /// Index of the next candidate entry to invoke (counting down toward 0).
    next_index: usize,
}

/// Per-`HWND` subclass header (`SUBCLASS_HEADER`) supporting refcounted
/// deferred removal during nested or reentrant message dispatch.
#[derive(Clone, Debug, Default)]
struct SubclassHeader {
    u_refs: u32,
    entries: Vec<SubclassProcEntry>,
    frames: Vec<SubclassFrame>,
}

impl SubclassHeader {
    fn active_count(&self) -> usize {
        self.entries.iter().filter(|e| !e.removed).count()
    }

    fn compact_if_idle(&mut self) -> bool {
        if self.u_refs == 0 {
            self.entries.retain(|e| !e.removed);
            self.entries.is_empty()
        } else {
            false
        }
    }
}

/// Callback dispatcher passed to [`SubclassTable::dispatch_message`] and
/// [`SubclassTable::def_subclass_proc`], enabling clean recursive and reentrant
/// message forwarding without closure aliasing.
pub trait SubclassDispatcher {
    fn invoke_subclass(
        &mut self,
        table: &mut SubclassTable,
        entry: SubclassProcEntry,
        hwnd: u32,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize;

    fn base_wndproc(
        &mut self,
        table: &mut SubclassTable,
        hwnd: u32,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize;
}

/// Window subclassing manager implementing `#410 SetWindowSubclass`,
/// `#411 GetWindowSubclass`, `#412 RemoveWindowSubclass`, and
/// `#413 DefSubclassProc`.
#[derive(Debug, Default)]
pub struct SubclassTable {
    headers: BTreeMap<u32, SubclassHeader>,
}

impl SubclassTable {
    pub fn new() -> Self {
        Self {
            headers: BTreeMap::new(),
        }
    }

    /// `#410 SetWindowSubclass(hWnd, pfnSubclass, uIdSubclass, dwRefData)`.
    ///
    /// If `(pfn_subclass, u_id_subclass)` is already active on `hwnd`, updates
    /// `dw_ref_data` in place without altering chain order. Otherwise pushes a
    /// new entry to the top of the chain (invoked first on next dispatch).
    pub fn set_window_subclass(
        &mut self,
        hwnd: u32,
        pfn_subclass: SubclassProcId,
        u_id_subclass: usize,
        dw_ref_data: usize,
    ) -> bool {
        if hwnd == 0 || pfn_subclass == 0 {
            return false;
        }
        let header = self.headers.entry(hwnd).or_default();
        if let Some(existing) = header.entries.iter_mut().find(|e| {
            !e.removed && e.pfn_subclass == pfn_subclass && e.u_id_subclass == u_id_subclass
        }) {
            existing.dw_ref_data = dw_ref_data;
            return true;
        }
        header.entries.push(SubclassProcEntry {
            pfn_subclass,
            u_id_subclass,
            dw_ref_data,
            removed: false,
        });
        true
    }

    /// `#411 GetWindowSubclass(hWnd, pfnSubclass, uIdSubclass, pdwRefData)`.
    pub fn get_window_subclass(
        &self,
        hwnd: u32,
        pfn_subclass: SubclassProcId,
        u_id_subclass: usize,
    ) -> Option<usize> {
        if hwnd == 0 || pfn_subclass == 0 {
            return None;
        }
        let header = self.headers.get(&hwnd)?;
        header
            .entries
            .iter()
            .find(|e| {
                !e.removed && e.pfn_subclass == pfn_subclass && e.u_id_subclass == u_id_subclass
            })
            .map(|e| e.dw_ref_data)
    }

    /// `#412 RemoveWindowSubclass(hWnd, pfnSubclass, uIdSubclass)`.
    ///
    /// If a message is currently dispatching on `hwnd` (`u_refs > 0`), the entry
    /// is marked removed and compacted once all active frames unwind.
    pub fn remove_window_subclass(
        &mut self,
        hwnd: u32,
        pfn_subclass: SubclassProcId,
        u_id_subclass: usize,
    ) -> bool {
        if hwnd == 0 || pfn_subclass == 0 {
            return false;
        }
        let Some(header) = self.headers.get_mut(&hwnd) else {
            return false;
        };
        let Some(entry) = header.entries.iter_mut().find(|e| {
            !e.removed && e.pfn_subclass == pfn_subclass && e.u_id_subclass == u_id_subclass
        }) else {
            return false;
        };
        entry.removed = true;
        if header.compact_if_idle() {
            self.headers.remove(&hwnd);
        }
        true
    }

    /// Number of active (non-removed) subclass procs attached to `hwnd`.
    pub fn subclass_count(&self, hwnd: u32) -> usize {
        self.headers
            .get(&hwnd)
            .map_or(0, SubclassHeader::active_count)
    }

    /// Current active dispatch reference count for `hwnd`.
    pub fn ref_count(&self, hwnd: u32) -> u32 {
        self.headers.get(&hwnd).map_or(0, |h| h.u_refs)
    }

    /// Dispatch a window message through `hwnd`'s subclass chain, falling back
    /// to `dispatcher.base_wndproc` when the chain completes or when `hwnd` has
    /// no subclasses.
    ///
    /// Inside `dispatcher.invoke_subclass`, call [`SubclassTable::def_subclass_proc`]
    /// to pass the message to the next lower subclass or `base_wndproc`.
    pub fn dispatch_message<D: SubclassDispatcher>(
        &mut self,
        hwnd: u32,
        msg: u32,
        wparam: usize,
        lparam: isize,
        dispatcher: &mut D,
    ) -> isize {
        if !self.headers.contains_key(&hwnd) {
            return dispatcher.base_wndproc(self, hwnd, msg, wparam, lparam);
        }

        {
            let header = self.headers.get_mut(&hwnd).expect("header present");
            header.u_refs += 1;
            let start = header.entries.len();
            header.frames.push(SubclassFrame { next_index: start });
        }

        let result = self.def_subclass_proc(hwnd, msg, wparam, lparam, dispatcher);

        let should_remove_header = if let Some(header) = self.headers.get_mut(&hwnd) {
            header.frames.pop();
            header.u_refs = header.u_refs.saturating_sub(1);
            if msg == WM_NCDESTROY && header.u_refs == 0 {
                true
            } else {
                header.compact_if_idle()
            }
        } else {
            false
        };

        if should_remove_header {
            self.headers.remove(&hwnd);
        }

        result
    }

    /// `#413 DefSubclassProc(hWnd, uMsg, wParam, lParam)`.
    ///
    /// Advances the active dispatch frame for `hwnd` to the next non-removed
    /// subclass entry below the current one, or calls `dispatcher.base_wndproc`
    /// once the bottom of the chain is reached.
    pub fn def_subclass_proc<D: SubclassDispatcher>(
        &mut self,
        hwnd: u32,
        msg: u32,
        wparam: usize,
        lparam: isize,
        dispatcher: &mut D,
    ) -> isize {
        let next_entry = {
            let Some(header) = self.headers.get_mut(&hwnd) else {
                return dispatcher.base_wndproc(self, hwnd, msg, wparam, lparam);
            };
            let Some(frame) = header.frames.last_mut() else {
                return dispatcher.base_wndproc(self, hwnd, msg, wparam, lparam);
            };
            let mut found = None;
            while frame.next_index > 0 {
                frame.next_index -= 1;
                let candidate = header.entries[frame.next_index];
                if !candidate.removed {
                    found = Some(candidate);
                    break;
                }
            }
            found
        };

        match next_entry {
            Some(entry) => dispatcher.invoke_subclass(self, entry, hwnd, msg, wparam, lparam),
            None => dispatcher.base_wndproc(self, hwnd, msg, wparam, lparam),
        }
    }
}

// ============================================================================
// PropertySheet Constants, Dialog Specs & Lifecycle Engine
// ============================================================================

// PROPSHEETHEADER dwFlags
pub const PSH_DEFAULT: u32 = 0x0000_0000;
pub const PSH_PROPTITLE: u32 = 0x0000_0001;
pub const PSH_USEHICON: u32 = 0x0000_0002;
pub const PSH_USEICONID: u32 = 0x0000_0004;
pub const PSH_PROPSHEETPAGE: u32 = 0x0000_0008;
pub const PSH_WIZARDHASFINISH: u32 = 0x0000_0010;
pub const PSH_WIZARD: u32 = 0x0000_0020;
pub const PSH_USEPSTARTPAGE: u32 = 0x0000_0040;
pub const PSH_NOAPPLYNOW: u32 = 0x0000_0080;
pub const PSH_USECALLBACK: u32 = 0x0000_0100;
pub const PSH_HASHELP: u32 = 0x0000_0200;
pub const PSH_MODELESS: u32 = 0x0000_0400;
pub const PSH_RTLREADING: u32 = 0x0000_0800;
pub const PSH_WIZARDCONTEXTHELP: u32 = 0x0000_1000;
pub const PSH_AEROWIZARD: u32 = 0x0000_4000;
pub const PSH_WATERMARK: u32 = 0x0000_8000;
pub const PSH_HEADER: u32 = 0x0008_0000;
pub const PSH_WIZARD97: u32 = 0x0100_0000;

// PROPSHEETPAGE dwFlags
pub const PSP_DEFAULT: u32 = 0x0000_0000;
pub const PSP_DLGINDIRECT: u32 = 0x0000_0001;
pub const PSP_USEHICON: u32 = 0x0000_0002;
pub const PSP_USEICONID: u32 = 0x0000_0004;
pub const PSP_USETITLE: u32 = 0x0000_0008;
pub const PSP_RTLREADING: u32 = 0x0000_0010;
pub const PSP_HASHELP: u32 = 0x0000_0020;
pub const PSP_USEREFPARENT: u32 = 0x0000_0040;
pub const PSP_USECALLBACK: u32 = 0x0000_0080;
pub const PSP_PREMATURE: u32 = 0x0000_0400;
pub const PSP_HIDEHEADER: u32 = 0x0000_0800;
pub const PSP_USEHEADERTITLE: u32 = 0x0000_1000;
pub const PSP_USEHEADERSUBTITLE: u32 = 0x0000_2000;

// PropertySheet notifications (PSN_FIRST = -200 = 0xFFFF_FF38)
pub const PSN_FIRST: u32 = (-200i32) as u32;
pub const PSN_SETACTIVE: u32 = PSN_FIRST;
pub const PSN_KILLACTIVE: u32 = PSN_FIRST.wrapping_sub(1);
pub const PSN_APPLY: u32 = PSN_FIRST.wrapping_sub(2);
pub const PSN_RESET: u32 = PSN_FIRST.wrapping_sub(3);
pub const PSN_HELP: u32 = PSN_FIRST.wrapping_sub(5);
pub const PSN_WIZBACK: u32 = PSN_FIRST.wrapping_sub(6);
pub const PSN_WIZNEXT: u32 = PSN_FIRST.wrapping_sub(7);
pub const PSN_WIZFINISH: u32 = PSN_FIRST.wrapping_sub(8);
pub const PSN_QUERYCANCEL: u32 = PSN_FIRST.wrapping_sub(9);
pub const PSN_GETOBJECT: u32 = PSN_FIRST.wrapping_sub(10);
pub const PSN_TRANSLATEACCELERATOR: u32 = PSN_FIRST.wrapping_sub(12);
pub const PSN_QUERYINITIALFOCUS: u32 = PSN_FIRST.wrapping_sub(13);

// PSN_APPLY return codes
pub const PSNRET_NOERROR: isize = 0;
pub const PSNRET_INVALID: isize = 1;
pub const PSNRET_INVALID_NOCHANGEPAGE: isize = 2;
pub const PSNRET_MESSAGEHANDLED: isize = 3;

// PropertySheet messages (PSM_*)
pub const PSM_SETCURSEL: u32 = WM_USER + 101;
pub const PSM_REMOVEPAGE: u32 = WM_USER + 102;
pub const PSM_ADDPAGE: u32 = WM_USER + 103;
pub const PSM_CHANGED: u32 = WM_USER + 104;
pub const PSM_RESTARTWINDOWS: u32 = WM_USER + 105;
pub const PSM_REBOOTSYSTEM: u32 = WM_USER + 106;
pub const PSM_CANCELTOCLOSE: u32 = WM_USER + 107;
pub const PSM_QUERYSIBLINGS: u32 = WM_USER + 108;
pub const PSM_UNCHANGED: u32 = WM_USER + 109;
pub const PSM_APPLY: u32 = WM_USER + 110;
pub const PSM_SETTITLEA: u32 = WM_USER + 111;
pub const PSM_SETWIZBUTTONS: u32 = WM_USER + 112;
pub const PSM_PRESSBUTTON: u32 = WM_USER + 113;
pub const PSM_SETCURSELID: u32 = WM_USER + 114;
pub const PSM_SETFINISHTEXTA: u32 = WM_USER + 115;
pub const PSM_GETTABCONTROL: u32 = WM_USER + 116;
pub const PSM_ISDIALOGMESSAGE: u32 = WM_USER + 117;
pub const PSM_GETCURRENTPAGEHWND: u32 = WM_USER + 118;
pub const PSM_INSERTPAGE: u32 = WM_USER + 119;
pub const PSM_SETTITLEW: u32 = WM_USER + 120;
pub const PSM_SETFINISHTEXTW: u32 = WM_USER + 121;
pub const PSM_SETHEADERTITLEW: u32 = WM_USER + 125;
pub const PSM_SETHEADERSUBTITLEW: u32 = WM_USER + 127;
pub const PSM_HWNDTOINDEX: u32 = WM_USER + 129;
pub const PSM_INDEXTOHWND: u32 = WM_USER + 130;
pub const PSM_PAGETOINDEX: u32 = WM_USER + 131;
pub const PSM_INDEXTOPAGE: u32 = WM_USER + 132;
pub const PSM_IDTOINDEX: u32 = WM_USER + 133;
pub const PSM_INDEXTOID: u32 = WM_USER + 134;
pub const PSM_GETRESULT: u32 = WM_USER + 135;
pub const PSM_RECALCPAGESIZES: u32 = WM_USER + 136;

// Wizard button flags (PSWIZB_*)
pub const PSWIZB_BACK: u32 = 0x0000_0001;
pub const PSWIZB_NEXT: u32 = 0x0000_0002;
pub const PSWIZB_FINISH: u32 = 0x0000_0004;
pub const PSWIZB_DISABLEDFINISH: u32 = 0x0000_0008;

// Button indices for PSM_PRESSBUTTON (PSBTN_*)
pub const PSBTN_BACK: u32 = 0;
pub const PSBTN_NEXT: u32 = 1;
pub const PSBTN_FINISH: u32 = 2;
pub const PSBTN_OK: u32 = 3;
pub const PSBTN_APPLYNOW: u32 = 4;
pub const PSBTN_CANCEL: u32 = 5;
pub const PSBTN_HELP: u32 = 6;

// PropertySheet callback messages (PSCB_* and PSPCB_*)
pub const PSCB_INITIALIZED: u32 = 1;
pub const PSCB_PRECREATE: u32 = 2;
pub const PSCB_BUTTONPRESSED: u32 = 3;

pub const PSPCB_ADDREF: u32 = 0;
pub const PSPCB_RELEASE: u32 = 1;
pub const PSPCB_CREATE: u32 = 2;

// PropertySheet return values
pub const ID_PSRESTARTWINDOWS: isize = 2;
pub const ID_PSREBOOTSYSTEM: isize = 3;

// Standard PropertySheet frame control IDs (prsht.h)
pub const IDHELP: u32 = 9;
pub const IDC_TAB_CONTROL: u32 = 0x3020;
pub const ID_APPLY_NOW: u32 = 0x3021;
pub const ID_WIZBACK: u32 = 0x3023;
pub const ID_WIZNEXT: u32 = 0x3024;
pub const ID_WIZFINISH: u32 = 0x3025;
pub const ID_WIZDIVIDER: u32 = 0x3026;

// Window styles for frame dialog specs
const WS_CHILD_VISIBLE: u32 = 0x5000_0000;
const WS_VISIBLE_TABSTOP: u32 = 0x5001_0000;
const WS_DISABLED_CHILD: u32 = 0x5801_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const SS_ETCHEDHORZ: u32 = 0x0000_0010;

/// Authentic Win32 tabbed PropertySheet frame `DLGTEMPLATE` (MS Shell Dlg 8pt).
pub const PROPSHEET_TABBED_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: 1006,
    title: "Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_00C4,
    ex_style: 0x0001_0000,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: &[
        RecompControlSpec {
            id: IDC_TAB_CONTROL,
            class_name: "SysTabControl32",
            text: "",
            style: WS_VISIBLE_TABSTOP,
            ex_style: 0,
            x: 7,
            y: 7,
            cx: 238,
            cy: 186,
        },
        RecompControlSpec {
            id: IDOK as u32,
            class_name: "BUTTON",
            text: "OK",
            style: WS_VISIBLE_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 37,
            y: 198,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL as u32,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_VISIBLE_TABSTOP,
            ex_style: 0,
            x: 91,
            y: 198,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: ID_APPLY_NOW,
            class_name: "BUTTON",
            text: "&Apply",
            style: WS_DISABLED_CHILD,
            ex_style: 0,
            x: 145,
            y: 198,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDHELP,
            class_name: "BUTTON",
            text: "Help",
            style: WS_VISIBLE_TABSTOP,
            ex_style: 0,
            x: 199,
            y: 198,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Authentic Win32 Wizard PropertySheet frame `DLGTEMPLATE` (MS Shell Dlg 8pt).
pub const PROPSHEET_WIZARD_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: 1020,
    title: "Wizard",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_00C4,
    ex_style: 0x0001_0000,
    x: 0,
    y: 0,
    cx: 317,
    cy: 193,
    controls: &[
        RecompControlSpec {
            id: ID_WIZDIVIDER,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD_VISIBLE | SS_ETCHEDHORZ,
            ex_style: 0,
            x: 7,
            y: 165,
            cx: 303,
            cy: 2,
        },
        RecompControlSpec {
            id: ID_WIZBACK,
            class_name: "BUTTON",
            text: "< &Back",
            style: WS_DISABLED_CHILD,
            ex_style: 0,
            x: 101,
            y: 172,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: ID_WIZNEXT,
            class_name: "BUTTON",
            text: "&Next >",
            style: WS_VISIBLE_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 151,
            y: 172,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: ID_WIZFINISH,
            class_name: "BUTTON",
            text: "Finish",
            style: 0x4001_0000, // initially hidden until PSWIZB_FINISH
            ex_style: 0,
            x: 151,
            y: 172,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL as u32,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_VISIBLE_TABSTOP,
            ex_style: 0,
            x: 207,
            y: 172,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDHELP,
            class_name: "BUTTON",
            text: "Help",
            style: WS_VISIBLE_TABSTOP,
            ex_style: 0,
            x: 260,
            y: 172,
            cx: 50,
            cy: 14,
        },
    ],
};

/// Opaque handle returned by `CreatePropertySheetPageW` / `CreatePropertySheetPageA`.
pub type HPropSheetPage = u32;

/// Win32 `PROPSHEETPAGEW` descriptor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PropSheetPageW {
    pub flags: u32,
    pub hinstance: u32,
    pub template_id: u32,
    pub template_name: Option<String>,
    pub icon_id: u32,
    pub title: String,
    pub dlg_proc_id: usize,
    pub lparam: isize,
    pub callback_id: usize,
    pub header_title: String,
    pub header_subtitle: String,
}

impl PropSheetPageW {
    pub fn new(template_id: u32, title: impl Into<String>) -> Self {
        Self {
            flags: PSP_USETITLE,
            hinstance: 0,
            template_id,
            template_name: None,
            icon_id: 0,
            title: title.into(),
            dlg_proc_id: 0,
            lparam: 0,
            callback_id: 0,
            header_title: String::new(),
            header_subtitle: String::new(),
        }
    }
}

/// Win32 `PROPSHEETPAGEA` descriptor (ANSI byte strings).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PropSheetPageA {
    pub flags: u32,
    pub hinstance: u32,
    pub template_id: u32,
    pub template_name: Option<Vec<u8>>,
    pub icon_id: u32,
    pub title: Vec<u8>,
    pub dlg_proc_id: usize,
    pub lparam: isize,
    pub callback_id: usize,
    pub header_title: Vec<u8>,
    pub header_subtitle: Vec<u8>,
}

impl PropSheetPageA {
    pub fn to_wide(&self) -> PropSheetPageW {
        PropSheetPageW {
            flags: self.flags,
            hinstance: self.hinstance,
            template_id: self.template_id,
            template_name: self.template_name.as_deref().map(decode_ansi_lossy),
            icon_id: self.icon_id,
            title: decode_ansi_lossy(&self.title),
            dlg_proc_id: self.dlg_proc_id,
            lparam: self.lparam,
            callback_id: self.callback_id,
            header_title: decode_ansi_lossy(&self.header_title),
            header_subtitle: decode_ansi_lossy(&self.header_subtitle),
        }
    }
}

/// Win32 `PROPSHEETHEADERW` descriptor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PropSheetHeaderW {
    pub flags: u32,
    pub hwnd_parent: u32,
    pub hinstance: u32,
    pub icon_id: u32,
    pub caption: String,
    pub start_page: usize,
    pub start_page_name: Option<String>,
    pub pages: Vec<HPropSheetPage>,
    pub inline_pages: Vec<PropSheetPageW>,
    pub callback_id: usize,
}

impl PropSheetHeaderW {
    pub fn new(caption: impl Into<String>, flags: u32) -> Self {
        Self {
            flags,
            hwnd_parent: 0,
            hinstance: 0,
            icon_id: 0,
            caption: caption.into(),
            start_page: 0,
            start_page_name: None,
            pages: Vec::new(),
            inline_pages: Vec::new(),
            callback_id: 0,
        }
    }
}

/// Win32 `PROPSHEETHEADERA` descriptor (ANSI byte strings).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PropSheetHeaderA {
    pub flags: u32,
    pub hwnd_parent: u32,
    pub hinstance: u32,
    pub icon_id: u32,
    pub caption: Vec<u8>,
    pub start_page: usize,
    pub start_page_name: Option<Vec<u8>>,
    pub pages: Vec<HPropSheetPage>,
    pub inline_pages: Vec<PropSheetPageA>,
    pub callback_id: usize,
}

impl PropSheetHeaderA {
    pub fn to_wide(&self) -> PropSheetHeaderW {
        PropSheetHeaderW {
            flags: self.flags,
            hwnd_parent: self.hwnd_parent,
            hinstance: self.hinstance,
            icon_id: self.icon_id,
            caption: decode_ansi_lossy(&self.caption),
            start_page: self.start_page,
            start_page_name: self.start_page_name.as_deref().map(decode_ansi_lossy),
            pages: self.pages.clone(),
            inline_pages: self.inline_pages.iter().map(PropSheetPageA::to_wide).collect(),
            callback_id: self.callback_id,
        }
    }
}

/// Handle table for `CreatePropertySheetPageW/A` and `DestroyPropertySheetPage`.
#[derive(Debug, Default)]
pub struct PropSheetPageTable {
    next_handle: HPropSheetPage,
    pages: BTreeMap<HPropSheetPage, PropSheetPageW>,
}

impl PropSheetPageTable {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            pages: BTreeMap::new(),
        }
    }

    /// `CreatePropertySheetPageW`.
    pub fn create_page_w(&mut self, page: PropSheetPageW) -> HPropSheetPage {
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.pages.insert(handle, page);
        handle
    }

    /// `CreatePropertySheetPageA`.
    pub fn create_page_a(&mut self, page: &PropSheetPageA) -> HPropSheetPage {
        self.create_page_w(page.to_wide())
    }

    /// `DestroyPropertySheetPage`.
    pub fn destroy_page(&mut self, hpage: HPropSheetPage) -> bool {
        self.pages.remove(&hpage).is_some()
    }

    pub fn get(&self, hpage: HPropSheetPage) -> Option<&PropSheetPageW> {
        self.pages.get(&hpage)
    }

    pub fn take(&mut self, hpage: HPropSheetPage) -> Option<PropSheetPageW> {
        self.pages.remove(&hpage)
    }
}

/// Event delivered to a PropertySheet's page/sheet callback handler.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PropSheetEvent {
    /// Sheet-level `PFNPROPSHEETCALLBACK` (`PSCB_INITIALIZED`, `PSCB_BUTTONPRESSED`).
    SheetCallback { msg: u32, lparam: isize },
    /// Page-level `LPFNPSPCALLBACK` (`PSPCB_CREATE`, `PSPCB_RELEASE`).
    PageCallback {
        hpage: HPropSheetPage,
        template_id: u32,
        msg: u32,
    },
    /// Page `WM_NOTIFY` carrying `PSHNOTIFY` (`PSN_SETACTIVE`, `PSN_KILLACTIVE`,
    /// `PSN_APPLY`, `PSN_RESET`, `PSN_WIZBACK`, `PSN_WIZNEXT`, `PSN_WIZFINISH`,
    /// `PSN_QUERYCANCEL`, `PSN_HELP`).
    PageNotify {
        page_index: usize,
        page_hwnd: u32,
        template_id: u32,
        dlg_proc_id: usize,
        code: u32,
        lparam: isize,
    },
    /// `PSM_QUERYSIBLINGS` forwarded to a created page.
    QuerySiblings {
        page_index: usize,
        page_hwnd: u32,
        template_id: u32,
        wparam: usize,
        lparam: isize,
    },
}

/// Live runtime state of a single page inside a `PropertySheetSession`.
#[derive(Clone, Debug)]
pub struct LivePropSheetPage {
    pub handle: HPropSheetPage,
    pub hwnd: u32,
    pub spec: PropSheetPageW,
    pub created: bool,
    pub dirty: bool,
}

/// Live `PropertySheetW` / `PropertySheetA` session supporting both tabbed
/// property sheets and `PSH_WIZARD` / `PSH_WIZARD97` wizards.
#[derive(Clone, Debug)]
pub struct PropertySheetSession {
    pub hwnd_sheet: u32,
    pub hwnd_tab: u32,
    pub flags: u32,
    pub caption: String,
    pub pages: Vec<LivePropSheetPage>,
    pub active_index: usize,
    pub tab_control: SysTabControl32,
    pub frame_tree: RecompDialogTree,
    pub apply_enabled: bool,
    pub cancel_is_close: bool,
    pub wizard_buttons: u32,
    pub finish_text: String,
    pub restart_windows: bool,
    pub reboot_system: bool,
    pub closed: bool,
    pub result: isize,
    next_page_hwnd: u32,
    next_inline_handle: HPropSheetPage,
}

impl PropertySheetSession {
    /// Instantiate a PropertySheet session from a `PropSheetHeaderW`, consuming
    /// any `HPropSheetPage` handles referenced from `page_table` (matching Win32
    /// ownership semantics where `PropertySheet` owns and frees its pages).
    pub fn open<F>(
        header: &PropSheetHeaderW,
        page_table: &mut PropSheetPageTable,
        sheet_hwnd: u32,
        mut handler: F,
    ) -> Option<Self>
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        let mut live_pages = Vec::new();
        let mut next_page_hwnd = sheet_hwnd.saturating_add(0x0100);
        let mut next_inline_handle: HPropSheetPage = 0x8000_0001;

        if (header.flags & PSH_PROPSHEETPAGE) != 0 && !header.inline_pages.is_empty() {
            for spec in &header.inline_pages {
                let handle = next_inline_handle;
                next_inline_handle = next_inline_handle.wrapping_add(1);
                let hwnd = next_page_hwnd;
                next_page_hwnd = next_page_hwnd.wrapping_add(0x10);
                live_pages.push(LivePropSheetPage {
                    handle,
                    hwnd,
                    spec: spec.clone(),
                    created: false,
                    dirty: false,
                });
            }
        } else {
            for &hpage in &header.pages {
                let Some(spec) = page_table.take(hpage) else {
                    continue;
                };
                let hwnd = next_page_hwnd;
                next_page_hwnd = next_page_hwnd.wrapping_add(0x10);
                live_pages.push(LivePropSheetPage {
                    handle: hpage,
                    hwnd,
                    spec,
                    created: false,
                    dirty: false,
                });
            }
        }

        if live_pages.is_empty() {
            return None;
        }

        let is_wizard = (header.flags & (PSH_WIZARD | PSH_WIZARD97 | PSH_AEROWIZARD)) != 0;
        let caption = format_sheet_caption(header.flags, &header.caption);

        let start_idx = if (header.flags & PSH_USEPSTARTPAGE) != 0 {
            if let Some(ref target_name) = header.start_page_name {
                live_pages
                    .iter()
                    .position(|p| p.spec.title == *target_name)
                    .unwrap_or(0)
            } else {
                0
            }
        } else {
            header.start_page.min(live_pages.len() - 1)
        };

        let mut tab_control = SysTabControl32::new(357, 302);
        for (i, page) in live_pages.iter().enumerate() {
            tab_control.insert_item(i, TcItem::new(page.spec.title.clone()));
        }
        tab_control.set_cur_sel(start_idx as i32);

        let spec = if is_wizard {
            &PROPSHEET_WIZARD_DIALOG_SPEC
        } else {
            &PROPSHEET_TABBED_DIALOG_SPEC
        };
        let mut frame_tree =
            RecompDialogTree::from_spec(spec, sheet_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        frame_tree.title = caption.clone();

        let hwnd_tab = frame_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_TAB_CONTROL)
            .map_or(0, |c| c.hwnd);

        let default_wiz_buttons = if live_pages.len() == 1 {
            PSWIZB_FINISH
        } else if start_idx == 0 {
            PSWIZB_NEXT
        } else if start_idx + 1 == live_pages.len() {
            PSWIZB_BACK | PSWIZB_FINISH
        } else {
            PSWIZB_BACK | PSWIZB_NEXT
        };

        let mut session = Self {
            hwnd_sheet: sheet_hwnd,
            hwnd_tab,
            flags: header.flags,
            caption,
            pages: live_pages,
            active_index: start_idx,
            tab_control,
            frame_tree,
            apply_enabled: false,
            cancel_is_close: false,
            wizard_buttons: default_wiz_buttons,
            finish_text: "Finish".to_string(),
            restart_windows: false,
            reboot_system: false,
            closed: false,
            result: 0,
            next_page_hwnd,
            next_inline_handle,
        };

        if (header.flags & PSH_USECALLBACK) != 0 {
            handler(&PropSheetEvent::SheetCallback {
                msg: PSCB_INITIALIZED,
                lparam: 0,
            });
        }

        // Create any PSP_PREMATURE pages immediately.
        for i in 0..session.pages.len() {
            if (session.pages[i].spec.flags & PSP_PREMATURE) != 0 {
                session.ensure_page_created(i, &mut handler);
            }
        }

        // Activate start page (honoring -1 refusal in wizard mode).
        session.activate_page_internal(start_idx, 1, &mut handler);
        session.sync_frame_controls();

        Some(session)
    }

    pub const fn is_wizard(&self) -> bool {
        (self.flags & (PSH_WIZARD | PSH_WIZARD97 | PSH_AEROWIZARD)) != 0
    }

    pub fn current_page_hwnd(&self) -> u32 {
        self.pages.get(self.active_index).map_or(0, |p| p.hwnd)
    }

    fn ensure_page_created<F>(&mut self, index: usize, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        let Some(page) = self.pages.get_mut(index) else {
            return false;
        };
        if page.created {
            return true;
        }
        if (page.spec.flags & PSP_USECALLBACK) != 0 {
            let allow = handler(&PropSheetEvent::PageCallback {
                hpage: page.handle,
                template_id: page.spec.template_id,
                msg: PSPCB_CREATE,
            });
            if allow == 0 {
                return false;
            }
        }
        page.created = true;
        true
    }

    fn activate_page_internal<F>(&mut self, mut target: usize, direction: isize, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        let len = self.pages.len();
        if len == 0 || target >= len {
            return false;
        }
        let mut attempts = 0;
        while attempts < len {
            attempts += 1;
            self.ensure_page_created(target, handler);
            let page = &self.pages[target];
            let res = handler(&PropSheetEvent::PageNotify {
                page_index: target,
                page_hwnd: page.hwnd,
                template_id: page.spec.template_id,
                dlg_proc_id: page.spec.dlg_proc_id,
                code: PSN_SETACTIVE,
                lparam: 0,
            });
            if res == -1 {
                if self.is_wizard() {
                    if direction >= 0 && target + 1 < len {
                        target += 1;
                        continue;
                    } else if direction < 0 && target > 0 {
                        target -= 1;
                        continue;
                    }
                }
                return false;
            }
            self.active_index = target;
            self.tab_control.set_cur_sel(target as i32);
            self.sync_frame_controls();
            return true;
        }
        false
    }

    /// Switch to `new_index` with `PSN_KILLACTIVE` validation and `PSN_SETACTIVE`.
    pub fn set_cur_sel<F>(&mut self, new_index: usize, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        self.set_cur_sel_ref(new_index, &mut handler)
    }

    fn set_cur_sel_ref<F>(&mut self, new_index: usize, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if self.closed || new_index >= self.pages.len() {
            return false;
        }
        if new_index == self.active_index {
            return true;
        }

        let cur = &self.pages[self.active_index];
        let kill_res = handler(&PropSheetEvent::PageNotify {
            page_index: self.active_index,
            page_hwnd: cur.hwnd,
            template_id: cur.spec.template_id,
            dlg_proc_id: cur.spec.dlg_proc_id,
            code: PSN_KILLACTIVE,
            lparam: 0,
        });
        if kill_res != 0 {
            return false;
        }

        let dir = if new_index > self.active_index { 1 } else { -1 };
        self.activate_page_internal(new_index, dir, handler)
    }

    /// Apply all created pages (`PSN_KILLACTIVE` on active page, then `PSN_APPLY`
    /// on every created page). When `is_ok` is `true`, closes the sheet on success.
    pub fn apply<F>(&mut self, is_ok: bool, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        self.apply_ref(is_ok, &mut handler)
    }

    fn apply_ref<F>(&mut self, is_ok: bool, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if self.closed {
            return false;
        }
        let cur = &self.pages[self.active_index];
        let kill_res = handler(&PropSheetEvent::PageNotify {
            page_index: self.active_index,
            page_hwnd: cur.hwnd,
            template_id: cur.spec.template_id,
            dlg_proc_id: cur.spec.dlg_proc_id,
            code: PSN_KILLACTIVE,
            lparam: 0,
        });
        if kill_res != 0 {
            return false;
        }

        for i in 0..self.pages.len() {
            if !self.pages[i].created {
                continue;
            }
            let page = &self.pages[i];
            let apply_res = handler(&PropSheetEvent::PageNotify {
                page_index: i,
                page_hwnd: page.hwnd,
                template_id: page.spec.template_id,
                dlg_proc_id: page.spec.dlg_proc_id,
                code: PSN_APPLY,
                lparam: if is_ok { 1 } else { 0 },
            });
            if apply_res == PSNRET_INVALID {
                self.activate_page_internal(i, 1, handler);
                return false;
            }
            if apply_res == PSNRET_INVALID_NOCHANGEPAGE {
                return false;
            }
        }

        for page in &mut self.pages {
            page.dirty = false;
        }
        self.apply_enabled = false;
        self.sync_frame_controls();

        if is_ok {
            self.close_sheet(IDOK as isize, handler);
        }
        true
    }

    /// Cancel the sheet: sends `PSN_QUERYCANCEL` to active page, then `PSN_RESET`
    /// to all created pages if not vetoed.
    pub fn cancel<F>(&mut self, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        self.cancel_ref(&mut handler)
    }

    fn cancel_ref<F>(&mut self, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if self.closed {
            return false;
        }
        let cur = &self.pages[self.active_index];
        let query_res = handler(&PropSheetEvent::PageNotify {
            page_index: self.active_index,
            page_hwnd: cur.hwnd,
            template_id: cur.spec.template_id,
            dlg_proc_id: cur.spec.dlg_proc_id,
            code: PSN_QUERYCANCEL,
            lparam: 0,
        });
        if query_res != 0 {
            return false;
        }

        for i in 0..self.pages.len() {
            if !self.pages[i].created {
                continue;
            }
            let page = &self.pages[i];
            handler(&PropSheetEvent::PageNotify {
                page_index: i,
                page_hwnd: page.hwnd,
                template_id: page.spec.template_id,
                dlg_proc_id: page.spec.dlg_proc_id,
                code: PSN_RESET,
                lparam: 0,
            });
        }

        let ret = if self.cancel_is_close {
            IDOK as isize
        } else {
            0
        };
        self.close_sheet(ret, handler);
        true
    }

    fn wizard_step<F>(&mut self, forward: bool, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if self.closed || !self.is_wizard() {
            return false;
        }
        let code = if forward { PSN_WIZNEXT } else { PSN_WIZBACK };
        let cur = &self.pages[self.active_index];
        let res = handler(&PropSheetEvent::PageNotify {
            page_index: self.active_index,
            page_hwnd: cur.hwnd,
            template_id: cur.spec.template_id,
            dlg_proc_id: cur.spec.dlg_proc_id,
            code,
            lparam: 0,
        });
        if res == -1 {
            return false;
        }
        let target = if res > 0 {
            let tid = res as u32;
            match self.pages.iter().position(|p| p.spec.template_id == tid) {
                Some(idx) => idx,
                None => return false,
            }
        } else if forward {
            if self.active_index + 1 >= self.pages.len() {
                return false;
            }
            self.active_index + 1
        } else {
            if self.active_index == 0 {
                return false;
            }
            self.active_index - 1
        };

        let dir = if forward { 1 } else { -1 };
        self.activate_page_internal(target, dir, handler)
    }

    fn wizard_finish<F>(&mut self, handler: &mut F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if self.closed || !self.is_wizard() {
            return false;
        }
        let cur = &self.pages[self.active_index];
        let res = handler(&PropSheetEvent::PageNotify {
            page_index: self.active_index,
            page_hwnd: cur.hwnd,
            template_id: cur.spec.template_id,
            dlg_proc_id: cur.spec.dlg_proc_id,
            code: PSN_WIZFINISH,
            lparam: 0,
        });
        if res != 0 {
            return false;
        }
        self.close_sheet(IDOK as isize, handler);
        true
    }

    fn close_sheet<F>(&mut self, base_result: isize, handler: &mut F)
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if self.closed {
            return;
        }
        for page in &self.pages {
            if (page.spec.flags & PSP_USECALLBACK) != 0 {
                handler(&PropSheetEvent::PageCallback {
                    hpage: page.handle,
                    template_id: page.spec.template_id,
                    msg: PSPCB_RELEASE,
                });
            }
        }
        self.closed = true;
        self.result = if self.reboot_system {
            ID_PSREBOOTSYSTEM
        } else if self.restart_windows {
            ID_PSRESTARTWINDOWS
        } else {
            base_result
        };
    }

    /// Process a `PSM_*` PropertySheet message.
    pub fn send_psm<F>(&mut self, msg: u32, wparam: usize, lparam: isize, mut handler: F) -> isize
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        match msg {
            PSM_SETCURSEL => {
                let target = if lparam != 0 {
                    let hpage = lparam as HPropSheetPage;
                    self.pages.iter().position(|p| p.handle == hpage)
                } else {
                    Some(wparam)
                };
                match target {
                    Some(idx) => isize::from(self.set_cur_sel_ref(idx, &mut handler)),
                    None => 0,
                }
            }
            PSM_SETCURSELID => {
                let tid = lparam as u32;
                match self.pages.iter().position(|p| p.spec.template_id == tid) {
                    Some(idx) => isize::from(self.set_cur_sel_ref(idx, &mut handler)),
                    None => 0,
                }
            }
            PSM_CHANGED => {
                let hwnd_page = wparam as u32;
                if let Some(p) = self.pages.iter_mut().find(|p| p.hwnd == hwnd_page) {
                    p.dirty = true;
                    if (self.flags & PSH_NOAPPLYNOW) == 0 {
                        self.apply_enabled = true;
                    }
                    self.sync_frame_controls();
                }
                0
            }
            PSM_UNCHANGED => {
                let hwnd_page = wparam as u32;
                if let Some(p) = self.pages.iter_mut().find(|p| p.hwnd == hwnd_page) {
                    p.dirty = false;
                }
                self.apply_enabled =
                    (self.flags & PSH_NOAPPLYNOW) == 0 && self.pages.iter().any(|p| p.dirty);
                self.sync_frame_controls();
                0
            }
            PSM_APPLY => isize::from(self.apply_ref(false, &mut handler)),
            PSM_CANCELTOCLOSE => {
                self.cancel_is_close = true;
                self.sync_frame_controls();
                0
            }
            PSM_RESTARTWINDOWS => {
                self.restart_windows = true;
                0
            }
            PSM_REBOOTSYSTEM => {
                self.reboot_system = true;
                0
            }
            PSM_QUERYSIBLINGS => {
                for i in 0..self.pages.len() {
                    if !self.pages[i].created {
                        continue;
                    }
                    let page = &self.pages[i];
                    let r = handler(&PropSheetEvent::QuerySiblings {
                        page_index: i,
                        page_hwnd: page.hwnd,
                        template_id: page.spec.template_id,
                        wparam,
                        lparam,
                    });
                    if r != 0 {
                        return r;
                    }
                }
                0
            }
            PSM_SETWIZBUTTONS => {
                self.wizard_buttons = lparam as u32;
                self.sync_frame_controls();
                0
            }
            PSM_PRESSBUTTON => {
                let btn = wparam as u32;
                if (self.flags & PSH_USECALLBACK) != 0 {
                    handler(&PropSheetEvent::SheetCallback {
                        msg: PSCB_BUTTONPRESSED,
                        lparam: btn as isize,
                    });
                }
                match btn {
                    PSBTN_OK => isize::from(self.apply_ref(true, &mut handler)),
                    PSBTN_APPLYNOW => isize::from(self.apply_ref(false, &mut handler)),
                    PSBTN_CANCEL => isize::from(self.cancel_ref(&mut handler)),
                    PSBTN_BACK => isize::from(self.wizard_step(false, &mut handler)),
                    PSBTN_NEXT => isize::from(self.wizard_step(true, &mut handler)),
                    PSBTN_FINISH => isize::from(self.wizard_finish(&mut handler)),
                    PSBTN_HELP => {
                        if let Some(cur) = self.pages.get(self.active_index) {
                            handler(&PropSheetEvent::PageNotify {
                                page_index: self.active_index,
                                page_hwnd: cur.hwnd,
                                template_id: cur.spec.template_id,
                                dlg_proc_id: cur.spec.dlg_proc_id,
                                code: PSN_HELP,
                                lparam: 0,
                            });
                            1
                        } else {
                            0
                        }
                    }
                    _ => 0,
                }
            }
            PSM_GETTABCONTROL => self.hwnd_tab as isize,
            PSM_GETCURRENTPAGEHWND => self.current_page_hwnd() as isize,
            PSM_HWNDTOINDEX => {
                let target_hwnd = wparam as u32;
                self.pages
                    .iter()
                    .position(|p| p.hwnd == target_hwnd)
                    .map_or(-1, |i| i as isize)
            }
            PSM_INDEXTOHWND => self.pages.get(wparam).map_or(0, |p| p.hwnd as isize),
            PSM_PAGETOINDEX => {
                let hpage = lparam as HPropSheetPage;
                self.pages
                    .iter()
                    .position(|p| p.handle == hpage)
                    .map_or(-1, |i| i as isize)
            }
            PSM_INDEXTOPAGE => self.pages.get(wparam).map_or(0, |p| p.handle as isize),
            PSM_IDTOINDEX => {
                let tid = lparam as u32;
                self.pages
                    .iter()
                    .position(|p| p.spec.template_id == tid)
                    .map_or(-1, |i| i as isize)
            }
            PSM_INDEXTOID => self
                .pages
                .get(wparam)
                .map_or(0, |p| p.spec.template_id as isize),
            PSM_GETRESULT => self.result,
            PSM_RECALCPAGESIZES => 1,
            _ => 0,
        }
    }

    /// `PSM_SETTITLEW`: updates the PropertySheet caption.
    pub fn set_title_w(&mut self, style_flags: u32, title: &str) {
        self.caption = format_sheet_caption(style_flags, title);
        self.frame_tree.title = self.caption.clone();
    }

    /// `PSM_SETTITLEA`: ANSI variant of `PSM_SETTITLEW`.
    pub fn set_title_a(&mut self, style_flags: u32, title_bytes: &[u8]) {
        let wide = decode_ansi_lossy(title_bytes);
        self.set_title_w(style_flags, &wide);
    }

    /// `PSM_SETFINISHTEXTW`: sets wizard Finish button text and shows Finish.
    pub fn set_finish_text_w(&mut self, text: &str) {
        self.finish_text = text.to_string();
        self.wizard_buttons = (self.wizard_buttons & !PSWIZB_NEXT) | PSWIZB_FINISH;
        self.sync_frame_controls();
    }

    /// `PSM_SETFINISHTEXTA`: ANSI variant of `PSM_SETFINISHTEXTW`.
    pub fn set_finish_text_a(&mut self, text_bytes: &[u8]) {
        let wide = decode_ansi_lossy(text_bytes);
        self.set_finish_text_w(&wide);
    }

    /// `PSM_ADDPAGE`: appends a page to the sheet and tab control.
    pub fn add_page(&mut self, page_spec: PropSheetPageW, handle: Option<HPropSheetPage>) -> usize {
        let idx = self.pages.len();
        self.insert_page(idx, page_spec, handle);
        idx
    }

    /// `PSM_INSERTPAGE`: inserts a page at `index`, updating active index and tabs.
    pub fn insert_page(
        &mut self,
        index: usize,
        page_spec: PropSheetPageW,
        handle: Option<HPropSheetPage>,
    ) -> usize {
        let pos = index.min(self.pages.len());
        let hpage = handle.unwrap_or_else(|| {
            let h = self.next_inline_handle;
            self.next_inline_handle = self.next_inline_handle.wrapping_add(1);
            h
        });
        let hwnd = self.next_page_hwnd;
        self.next_page_hwnd = self.next_page_hwnd.wrapping_add(0x10);
        let tab_title = page_spec.title.clone();
        self.pages.insert(
            pos,
            LivePropSheetPage {
                handle: hpage,
                hwnd,
                spec: page_spec,
                created: false,
                dirty: false,
            },
        );
        self.tab_control.insert_item(pos, TcItem::new(tab_title));
        if pos <= self.active_index && self.pages.len() > 1 {
            self.active_index += 1;
            self.tab_control.set_cur_sel(self.active_index as i32);
        }
        pos
    }

    /// `PSM_REMOVEPAGE`: removes a page by index or handle and adjusts active page.
    pub fn remove_page<F>(&mut self, index: usize, mut handler: F) -> bool
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        if index >= self.pages.len() {
            return false;
        }
        let removed = self.pages.remove(index);
        self.tab_control.delete_item(index);
        if (removed.spec.flags & PSP_USECALLBACK) != 0 {
            handler(&PropSheetEvent::PageCallback {
                hpage: removed.handle,
                template_id: removed.spec.template_id,
                msg: PSPCB_RELEASE,
            });
        }
        if self.pages.is_empty() {
            self.active_index = 0;
            self.closed = true;
            return true;
        }
        if index < self.active_index {
            self.active_index -= 1;
            self.tab_control.set_cur_sel(self.active_index as i32);
        } else if index == self.active_index {
            let new_idx = self.active_index.min(self.pages.len() - 1);
            self.activate_page_internal(new_idx, 1, &mut handler);
        }
        self.apply_enabled =
            (self.flags & PSH_NOAPPLYNOW) == 0 && self.pages.iter().any(|p| p.dirty);
        self.sync_frame_controls();
        true
    }

    fn sync_frame_controls(&mut self) {
        let has_help = (self.flags & PSH_HASHELP) != 0
            || self
                .pages
                .get(self.active_index)
                .is_some_and(|p| (p.spec.flags & PSP_HASHELP) != 0);
        let no_apply = (self.flags & PSH_NOAPPLYNOW) != 0;
        let show_finish = (self.wizard_buttons & (PSWIZB_FINISH | PSWIZB_DISABLEDFINISH)) != 0
            || (self.flags & PSH_WIZARDHASFINISH) != 0;

        for child in &mut self.frame_tree.children {
            match child.control_id {
                ID_APPLY_NOW => {
                    child.visible = !no_apply;
                    child.enabled = !no_apply && self.apply_enabled;
                }
                id if id == IDCANCEL as u32 => {
                    child.text = if self.cancel_is_close {
                        "Close".to_string()
                    } else {
                        "Cancel".to_string()
                    };
                }
                IDHELP => {
                    child.visible = has_help;
                    child.enabled = has_help;
                }
                ID_WIZBACK => {
                    child.enabled = (self.wizard_buttons & PSWIZB_BACK) != 0;
                }
                ID_WIZNEXT => {
                    child.visible = !show_finish || (self.flags & PSH_WIZARDHASFINISH) != 0;
                    child.enabled = (self.wizard_buttons & PSWIZB_NEXT) != 0;
                }
                ID_WIZFINISH => {
                    child.visible = show_finish;
                    child.enabled = (self.wizard_buttons & PSWIZB_FINISH) != 0
                        && (self.wizard_buttons & PSWIZB_DISABLEDFINISH) == 0;
                    child.text = self.finish_text.clone();
                }
                _ => {}
            }
        }
    }
}

fn format_sheet_caption(flags: u32, caption: &str) -> String {
    if (flags & PSH_PROPTITLE) != 0 {
        format!("Properties for {caption}")
    } else {
        caption.to_string()
    }
}

fn decode_ansi_lossy(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    bytes[..end].iter().map(|&b| b as char).collect()
}

// ============================================================================
// Missing Named Exports: CreateStatusWindowW/A, CreateToolbarEx, ImageList_*
// ============================================================================

/// Opaque icon handle returned by `ImageList_GetIcon`.
pub type HIcon = u32;

/// Extracted icon bitmap and monochrome AND mask produced by `ImageList_GetIcon`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractedIcon {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<Rgba32>,
    /// Row-major `width * height` AND mask (`1` = transparent, `0` = opaque).
    pub and_mask: Vec<u8>,
    pub draw_flags: u32,
}

/// Metadata recorded for a status bar created by `CreateStatusWindowW` / `CreateStatusWindowA`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusWindowMeta {
    pub hwnd: u32,
    pub hwnd_parent: u32,
    pub control_id: u32,
    pub style: u32,
}

/// Parameters for `CreateToolbarEx`.
#[derive(Clone, Debug)]
pub struct CreateToolbarExParams<'a> {
    pub hwnd_parent: u32,
    pub style: u32,
    pub control_id: u32,
    pub num_bitmaps: i32,
    pub hbm_inst: u32,
    pub bm_id: u32,
    pub buttons: &'a [TbButton],
    pub dx_button: i32,
    pub dy_button: i32,
    pub dx_bitmap: i32,
    pub dy_bitmap: i32,
    pub struct_size: u32,
    pub initial_width: i32,
}

/// Metadata recorded for a toolbar created by `CreateToolbarEx`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolbarExMeta {
    pub hwnd: u32,
    pub hwnd_parent: u32,
    pub control_id: u32,
    pub style: u32,
    pub num_bitmaps: i32,
    pub hbm_inst: u32,
    pub bm_id: u32,
    pub image_list: Option<HImageList>,
    pub struct_size: u32,
}

// ============================================================================
// Unified Extended comctl32 Host
// ============================================================================

/// Extended `comctl32.dll` runtime wrapping [`ComCtlHost`] with DSA/DPA tables,
/// window subclassing chains, PropertySheet page/session management, and the
/// missing named exports (`CreateStatusWindowW/A`, `CreateToolbarEx`,
/// `ImageList_GetIcon`, `ImageList_SetBkColor`, `ImageList_SetIconSize`).
#[derive(Debug)]
pub struct ComCtlExtendedHost {
    pub host: ComCtlHost,
    pub dsa: DsaTable,
    pub dpa: DpaTable,
    pub subclasses: SubclassTable,
    pub prop_pages: PropSheetPageTable,
    pub icons: BTreeMap<HIcon, ExtractedIcon>,
    pub status_windows: BTreeMap<u32, StatusWindowMeta>,
    pub toolbars_ex: BTreeMap<u32, ToolbarExMeta>,
    next_icon_handle: HIcon,
    next_sheet_hwnd: u32,
}

impl Default for ComCtlExtendedHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ComCtlExtendedHost {
    pub fn new() -> Self {
        Self {
            host: ComCtlHost::new(),
            dsa: DsaTable::new(),
            dpa: DpaTable::new(),
            subclasses: SubclassTable::new(),
            prop_pages: PropSheetPageTable::new(),
            icons: BTreeMap::new(),
            status_windows: BTreeMap::new(),
            toolbars_ex: BTreeMap::new(),
            next_icon_handle: 0x0010_0001,
            next_sheet_hwnd: 0x0020_0000,
        }
    }

    /// `#17 InitCommonControls()`: registers all Win95 common control classes.
    pub fn init_common_controls(&mut self) -> usize {
        self.host.init_common_controls_ex(ICC_WIN95_CLASSES)
    }

    /// `#344 TaskDialog`: simplified task dialog wrapper over `TaskDialogIndirect`.
    pub fn task_dialog(
        &self,
        window_title: impl Into<String>,
        main_instruction: impl Into<String>,
        content: impl Into<String>,
        common_buttons: u32,
    ) -> TaskDialogResult {
        let cfg = TaskDialogConfig {
            window_title: window_title.into(),
            main_instruction: main_instruction.into(),
            content: content.into(),
            common_buttons,
            ..TaskDialogConfig::default()
        };
        task_dialog_indirect(&cfg, &[], |_, _| true)
    }

    /// `#345 TaskDialogIndirect`: delegates to `comctl32_exact::task_dialog_indirect`.
    pub fn task_dialog_indirect<F>(
        &self,
        cfg: &TaskDialogConfig,
        events: &[TaskDialogEvent],
        callback: F,
    ) -> TaskDialogResult
    where
        F: FnMut(u32, usize) -> bool,
    {
        task_dialog_indirect(cfg, events, callback)
    }

    // ---- PropertySheet API ----

    /// `CreatePropertySheetPageW`.
    pub fn create_property_sheet_page_w(&mut self, page: PropSheetPageW) -> HPropSheetPage {
        self.prop_pages.create_page_w(page)
    }

    /// `CreatePropertySheetPageA`.
    pub fn create_property_sheet_page_a(&mut self, page: &PropSheetPageA) -> HPropSheetPage {
        self.prop_pages.create_page_a(page)
    }

    /// `DestroyPropertySheetPage`.
    pub fn destroy_property_sheet_page(&mut self, hpage: HPropSheetPage) -> bool {
        self.prop_pages.destroy_page(hpage)
    }

    /// `PropertySheetW`: creates and initializes a live [`PropertySheetSession`].
    pub fn property_sheet_w<F>(
        &mut self,
        header: &PropSheetHeaderW,
        handler: F,
    ) -> Option<PropertySheetSession>
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        self.host.init_common_controls_ex(ICC_WIN95_CLASSES);
        let sheet_hwnd = self.next_sheet_hwnd;
        self.next_sheet_hwnd = self.next_sheet_hwnd.wrapping_add(0x1000).max(0x0020_0000);
        PropertySheetSession::open(header, &mut self.prop_pages, sheet_hwnd, handler)
    }

    /// `PropertySheetA`: ANSI wrapper around `PropertySheetW`.
    pub fn property_sheet_a<F>(
        &mut self,
        header: &PropSheetHeaderA,
        handler: F,
    ) -> Option<PropertySheetSession>
    where
        F: FnMut(&PropSheetEvent) -> isize,
    {
        let wide = header.to_wide();
        self.property_sheet_w(&wide, handler)
    }

    // ---- CreateStatusWindowW / CreateStatusWindowA ----

    /// `CreateStatusWindowW(style, lpszText, hwndParent, wID)`.
    pub fn create_status_window_w(
        &mut self,
        style: u32,
        text: &str,
        hwnd_parent: u32,
        control_id: u32,
        initial_width: i32,
    ) -> u32 {
        self.host.init_common_controls_ex(ICC_BAR_CLASSES);
        let width = initial_width.max(1);
        let hwnd = self.host.create_status_bar(width, 22);
        if let Some(sb) = self.host.status_bars.get_mut(&hwnd) {
            sb.set_parts(&[-1]);
            sb.set_text(0, text);
        }
        self.status_windows.insert(
            hwnd,
            StatusWindowMeta {
                hwnd,
                hwnd_parent,
                control_id,
                style,
            },
        );
        hwnd
    }

    /// `CreateStatusWindowA(style, lpszText, hwndParent, wID)`.
    pub fn create_status_window_a(
        &mut self,
        style: u32,
        text_bytes: &[u8],
        hwnd_parent: u32,
        control_id: u32,
        initial_width: i32,
    ) -> u32 {
        let wide = decode_ansi_lossy(text_bytes);
        self.create_status_window_w(style, &wide, hwnd_parent, control_id, initial_width)
    }

    // ---- CreateToolbarEx ----

    /// `CreateToolbarEx(hwnd, ws, wID, nBitmaps, hBMInst, wBMID, lpButtons,
    /// iNumButtons, dxButton, dyButton, dxBitmap, dyBitmap, uStructSize)`.
    pub fn create_toolbar_ex(&mut self, params: &CreateToolbarExParams<'_>) -> Option<u32> {
        if params.struct_size == 0 {
            return None;
        }
        self.host.init_common_controls_ex(ICC_BAR_CLASSES);

        let bmp_w = if params.dx_bitmap > 0 {
            params.dx_bitmap
        } else {
            16
        };
        let bmp_h = if params.dy_bitmap > 0 {
            params.dy_bitmap
        } else {
            15
        };
        let btn_w = if params.dx_button > 0 {
            params.dx_button
        } else {
            bmp_w + 7
        };
        let btn_h = if params.dy_button > 0 {
            params.dy_button
        } else {
            bmp_h + 7
        };

        let hwnd = self
            .host
            .create_toolbar(params.style | TBSTYLE_TOOLTIPS, params.initial_width.max(1));

        let image_list = if params.num_bitmaps > 0 {
            let himl = self.host.image_lists.image_list_create(
                bmp_w,
                bmp_h,
                ILC_COLOR32 | ILC_MASK,
                params.num_bitmaps,
                4,
            );
            if let Some(h) = himl {
                // Populate placeholder bitmap strip cells so bitmap indices 0..num_bitmaps are valid.
                let cell_len = (bmp_w as usize) * (bmp_h as usize);
                let total = cell_len * (params.num_bitmaps as usize);
                let strip = vec![Rgba32::new(0xC0, 0xC0, 0xC0, 0xFF); total];
                self.host.image_lists.image_list_add(h, &strip, None);
            }
            himl
        } else {
            None
        };

        if let Some(tb) = self.host.toolbars.get_mut(&hwnd) {
            tb.set_bitmap_size(bmp_w, bmp_h);
            tb.set_button_size(btn_w, btn_h);
            if let Some(himl) = image_list {
                tb.set_image_list(Some(himl));
            }
            if !params.buttons.is_empty() {
                tb.add_buttons(params.buttons);
            }
            tb.autosize();
        }

        self.toolbars_ex.insert(
            hwnd,
            ToolbarExMeta {
                hwnd,
                hwnd_parent: params.hwnd_parent,
                control_id: params.control_id,
                style: params.style,
                num_bitmaps: params.num_bitmaps,
                hbm_inst: params.hbm_inst,
                bm_id: params.bm_id,
                image_list,
                struct_size: params.struct_size,
            },
        );
        Some(hwnd)
    }

    // ---- ImageList_GetIcon, ImageList_SetBkColor, ImageList_SetIconSize ----

    /// `ImageList_GetIcon(himl, i, flags)` -> `HICON`.
    ///
    /// Renders image `i` onto an RGBA32 surface with `flags` (honoring
    /// `ILD_BLEND25`, `ILD_BLEND50`, `ILD_TRANSPARENT`, `ILD_OVERLAYMASK`) and
    /// extracts the monochrome AND mask into an [`ExtractedIcon`].
    pub fn image_list_get_icon(
        &mut self,
        himl: HImageList,
        index: i32,
        flags: u32,
    ) -> Option<HIcon> {
        let list = self.host.image_lists.get(himl)?;
        if index < 0 || index >= list.get_image_count() {
            return None;
        }
        let (cx, cy) = list.get_icon_size();
        let w = cx as u32;
        let h = cy as u32;

        let mut color_surface = RgbaSurface::new(w, h, Rgba32::TRANSPARENT);
        if !list.draw_ex(
            index,
            &mut color_surface,
            0,
            0,
            cx,
            cy,
            CLR_NONE,
            CLR_DEFAULT,
            flags | ILD_PRESERVEALPHA,
        ) {
            return None;
        }

        let mut mask_surface = RgbaSurface::new(w, h, Rgba32::new(0, 0, 0, 255));
        list.draw_ex(
            index,
            &mut mask_surface,
            0,
            0,
            cx,
            cy,
            CLR_NONE,
            CLR_DEFAULT,
            ILD_MASK,
        );

        let and_mask = mask_surface
            .pixels
            .iter()
            .zip(color_surface.pixels.iter())
            .map(|(m, c)| if m.r > 0 || c.a == 0 { 1u8 } else { 0u8 })
            .collect();

        let hicon = self.next_icon_handle;
        self.next_icon_handle = self.next_icon_handle.wrapping_add(1).max(1);
        self.icons.insert(
            hicon,
            ExtractedIcon {
                width: w,
                height: h,
                pixels: color_surface.pixels,
                and_mask,
                draw_flags: flags,
            },
        );
        Some(hicon)
    }

    /// `DestroyIcon` companion for icons created by `ImageList_GetIcon`.
    pub fn destroy_icon(&mut self, hicon: HIcon) -> bool {
        self.icons.remove(&hicon).is_some()
    }

    /// `ImageList_SetBkColor(himl, clrBk)` -> previous `COLORREF` (or `CLR_NONE` if invalid).
    pub fn image_list_set_bk_color(&mut self, himl: HImageList, clr_bk: u32) -> u32 {
        self.host
            .image_lists
            .get_mut(himl)
            .map_or(CLR_NONE, |list| list.set_bk_color(clr_bk))
    }

    /// `ImageList_SetIconSize(himl, cx, cy)` -> `BOOL`.
    ///
    /// Per Win32 specification, resizing an image list removes all existing
    /// images while preserving creation flags, grow count, and background color.
    pub fn image_list_set_icon_size(&mut self, himl: HImageList, cx: i32, cy: i32) -> bool {
        let Some(list) = self.host.image_lists.get_mut(himl) else {
            return false;
        };
        let flags = list.flags();
        let grow = list.grow_count();
        let bk_color = list.get_bk_color();
        let Some(mut resized) = ImageList::create(cx, cy, flags, 0, grow) else {
            return false;
        };
        resized.set_bk_color(bk_color);
        *list = resized;
        true
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::comctl32_exact::{
        ILD_BLEND50, ILD_TRANSPARENT, Point, TDCBF_OK_BUTTON, TBSTYLE_FLAT, index_to_overlay_mask,
    };

    #[test]
    fn ordinal_and_named_export_table_resolution() {
        assert_eq!(resolve_ordinal(17).unwrap().name, "InitCommonControls");
        assert_eq!(resolve_ordinal(320).unwrap().name, "DSA_Create");
        assert_eq!(resolve_ordinal(327).unwrap().name, "DSA_DeleteAllItems");
        assert_eq!(resolve_ordinal(328).unwrap().name, "DPA_Create");
        assert_eq!(resolve_ordinal(338).unwrap().name, "DPA_Sort");
        assert_eq!(resolve_ordinal(345).unwrap().name, "TaskDialogIndirect");
        assert_eq!(resolve_ordinal(385).unwrap().name, "DPA_EnumCallback");
        assert_eq!(resolve_ordinal(386).unwrap().name, "DPA_DestroyCallback");
        assert_eq!(resolve_ordinal(387).unwrap().name, "DSA_EnumCallback");
        assert_eq!(resolve_ordinal(410).unwrap().name, "SetWindowSubclass");
        assert_eq!(resolve_ordinal(411).unwrap().name, "GetWindowSubclass");
        assert_eq!(resolve_ordinal(412).unwrap().name, "RemoveWindowSubclass");
        assert_eq!(resolve_ordinal(413).unwrap().name, "DefSubclassProc");
        assert!(resolve_ordinal(999).is_none());

        assert_eq!(resolve_name_to_ordinal("SetWindowSubclass"), Some(410));
        assert_eq!(resolve_name_to_ordinal("DPA_Sort"), Some(338));
        assert!(has_named_export("CreatePropertySheetPageW"));
        assert!(has_named_export("PropertySheetA"));
        assert!(has_named_export("CreateStatusWindowW"));
        assert!(has_named_export("CreateToolbarEx"));
        assert!(has_named_export("ImageList_GetIcon"));
        assert!(has_named_export("ImageList_SetBkColor"));
        assert!(has_named_export("ImageList_SetIconSize"));
    }

    #[test]
    fn init_common_controls_and_task_dialog_ordinals() {
        let mut ext = ComCtlExtendedHost::new();
        let count = ext.init_common_controls();
        assert!(count >= 10);
        assert!(ext.host.is_class_registered("SysListView32"));
        assert!(ext.host.is_class_registered("SysTreeView32"));
        assert!(ext.host.is_class_registered("SysTabControl32"));
        assert!(ext.host.is_class_registered("msctls_statusbar32"));
        assert!(ext.host.is_class_registered("ToolbarWindow32"));

        let td = ext.task_dialog("Title", "Instruction", "Content", TDCBF_OK_BUTTON);
        assert_eq!(td.button_id, IDOK);
    }

    #[test]
    fn dsa_full_lifecycle_insert_set_grow_delete_enum_destroy() {
        let mut tbl = DsaTable::new();
        assert!(tbl.dsa_create(0, 4).is_none());
        assert!(tbl.dsa_create(-8, 4).is_none());

        let hdsa = tbl.dsa_create(4, 2).unwrap();
        assert_eq!(tbl.dsa_get_item_count(hdsa), 0);

        // Append with DA_APPEND and insert at front and middle.
        assert_eq!(
            tbl.dsa_insert_item(hdsa, DA_APPEND, Some(&10u32.to_le_bytes())),
            0
        );
        assert_eq!(
            tbl.dsa_insert_item(hdsa, DA_APPEND, Some(&30u32.to_le_bytes())),
            1
        );
        assert_eq!(
            tbl.dsa_insert_item(hdsa, 1, Some(&20u32.to_le_bytes())),
            1
        );
        // NULL item zero-fills slot.
        assert_eq!(tbl.dsa_insert_item(hdsa, 0, None), 0);
        assert_eq!(tbl.dsa_insert_item(hdsa, -1, None), DA_ERR);
        assert_eq!(tbl.dsa_get_item_count(hdsa), 4);

        let mut buf = [0u8; 4];
        assert!(tbl.dsa_get_item(hdsa, 0, &mut buf));
        assert_eq!(u32::from_le_bytes(buf), 0);
        assert!(tbl.dsa_get_item(hdsa, 2, &mut buf));
        assert_eq!(u32::from_le_bytes(buf), 20);
        assert!(!tbl.dsa_get_item(hdsa, 4, &mut buf));

        // Mutate in place via DSA_GetItemPtr.
        tbl.dsa_get_item_ptr_mut(hdsa, 0)
            .unwrap()
            .copy_from_slice(&5u32.to_le_bytes());

        // DSA_SetItem beyond current count auto-grows with zero-fill.
        assert!(tbl.dsa_set_item(hdsa, 6, &70u32.to_le_bytes()));
        assert_eq!(tbl.dsa_get_item_count(hdsa), 7);
        assert_eq!(
            tbl.dsa_get_item_ptr(hdsa, 5).unwrap(),
            &0u32.to_le_bytes()
        );
        assert_eq!(
            tbl.dsa_get_item_ptr(hdsa, 6).unwrap(),
            &70u32.to_le_bytes()
        );

        // Delete middle element and verify compaction.
        assert!(tbl.dsa_delete_item(hdsa, 1));
        assert_eq!(tbl.dsa_get_item_count(hdsa), 6);
        assert_eq!(
            tbl.dsa_get_item_ptr(hdsa, 1).unwrap(),
            &20u32.to_le_bytes()
        );

        // EnumCallback with early stop after 3 items.
        let mut seen = Vec::new();
        tbl.dsa_enum_callback(hdsa, |bytes| {
            let v = u32::from_le_bytes(bytes.try_into().unwrap());
            seen.push(v);
            seen.len() < 3
        });
        assert_eq!(seen, vec![5, 20, 30]);

        // DestroyCallback visits remaining items and frees handle.
        let mut destroyed = Vec::new();
        assert!(tbl.dsa_destroy_callback(hdsa, |bytes| {
            destroyed.push(u32::from_le_bytes(bytes.try_into().unwrap()));
            true
        }));
        assert_eq!(destroyed, vec![5, 20, 30, 0, 0, 70]);
        assert_eq!(tbl.dsa_get_item_count(hdsa), 0);
        assert!(tbl.dsa_destroy(0)); // NULL is a valid no-op returning true
        assert!(!tbl.dsa_destroy(hdsa));
    }

    #[test]
    fn dpa_full_lifecycle_clone_sort_search_and_callbacks() {
        let mut tbl = DpaTable::new();
        let hdpa = tbl.dpa_create(4);
        assert!(tbl.dpa_grow(hdpa, 16));

        assert_eq!(tbl.dpa_insert_ptr(hdpa, DA_APPEND, 0x3000), 0);
        assert_eq!(tbl.dpa_insert_ptr(hdpa, DA_APPEND, 0x1000), 1);
        assert_eq!(tbl.dpa_insert_ptr(hdpa, 1, 0x2000), 1);
        assert_eq!(tbl.dpa_insert_ptr(hdpa, -1, 0x9999), DA_ERR);

        // Auto-extend via DPA_SetPtr.
        assert!(tbl.dpa_set_ptr(hdpa, 4, 0x5000));
        assert_eq!(tbl.dpa_get_ptr(hdpa, 3), Some(0));
        assert_eq!(tbl.dpa_get_ptr(hdpa, 4), Some(0x5000));
        assert_eq!(tbl.dpa_get_ptr_index(hdpa, 0x2000), 1);
        assert_eq!(tbl.dpa_get_ptr_index(hdpa, 0xDEAD), DA_ERR);

        // Delete the NULL gap at index 3.
        assert_eq!(tbl.dpa_delete_ptr(hdpa, 3), Some(0));
        assert_eq!(tbl.dpa_get_ptr_count(hdpa), 4);

        // Clone into a fresh DPA.
        let cloned = tbl.dpa_clone(hdpa, None).unwrap();
        assert_eq!(tbl.dpa_get_ptr_count(cloned), 4);

        // Sort ascending.
        assert!(tbl.dpa_sort(hdpa, |a, b| (a as isize - b as isize) as i32));
        assert_eq!(tbl.dpa_get_ptr(hdpa, 0), Some(0x1000));
        assert_eq!(tbl.dpa_get_ptr(hdpa, 1), Some(0x2000));
        assert_eq!(tbl.dpa_get_ptr(hdpa, 2), Some(0x3000));
        assert_eq!(tbl.dpa_get_ptr(hdpa, 3), Some(0x5000));

        // Sorted binary search: exact hit and insertion point.
        assert_eq!(
            tbl.dpa_search(
                hdpa,
                0x3000,
                0,
                |a, b| (a as isize - b as isize) as i32,
                DPAS_SORTED,
            ),
            2
        );
        assert_eq!(
            tbl.dpa_search(
                hdpa,
                0x4000,
                0,
                |a, b| (a as isize - b as isize) as i32,
                DPAS_SORTED | DPAS_INSERTBEFORE,
            ),
            3
        );
        assert_eq!(
            tbl.dpa_search(
                hdpa,
                0x4000,
                0,
                |a, b| (a as isize - b as isize) as i32,
                DPAS_SORTED,
            ),
            DA_ERR
        );

        // Unsorted linear search on cloned DPA starting from index 1.
        assert_eq!(
            tbl.dpa_search(
                cloned,
                0x1000,
                1,
                |a, b| (a as isize - b as isize) as i32,
                0,
            ),
            2
        );

        // EnumCallback and DestroyCallback.
        let mut visited = Vec::new();
        tbl.dpa_enum_callback(hdpa, |p| {
            visited.push(p);
            p != 0x2000
        });
        assert_eq!(visited, vec![0x1000, 0x2000]);

        let mut freed = Vec::new();
        assert!(tbl.dpa_destroy_callback(hdpa, |p| {
            freed.push(p);
            true
        }));
        assert_eq!(freed, vec![0x1000, 0x2000, 0x3000, 0x5000]);
        assert!(tbl.dpa_delete_all_ptrs(cloned));
        assert_eq!(tbl.dpa_get_ptr_count(cloned), 0);
        assert!(tbl.dpa_destroy(cloned));
        assert!(tbl.dpa_destroy(0));
    }

    #[test]
    fn subclass_chain_lifo_update_self_removal_and_reentrant_dispatch() {
        let mut tbl = SubclassTable::new();
        let hwnd = 0x1000;

        // Install two subclasses (100 then 200); 200 is on top (called first).
        assert!(tbl.set_window_subclass(hwnd, 100, 1, 0xAA));
        assert!(tbl.set_window_subclass(hwnd, 200, 1, 0xBB));
        assert_eq!(tbl.get_window_subclass(hwnd, 100, 1), Some(0xAA));
        assert_eq!(tbl.get_window_subclass(hwnd, 200, 1), Some(0xBB));

        // Updating existing (100, 1) replaces ref_data without moving it above 200.
        assert!(tbl.set_window_subclass(hwnd, 100, 1, 0xCC));
        assert_eq!(tbl.get_window_subclass(hwnd, 100, 1), Some(0xCC));
        assert_eq!(tbl.subclass_count(hwnd), 2);

        struct TestDispatcher {
            trace: Vec<(SubclassProcId, usize, u32)>,
        }

        impl SubclassDispatcher for TestDispatcher {
            fn invoke_subclass(
                &mut self,
                table: &mut SubclassTable,
                entry: SubclassProcEntry,
                hwnd: u32,
                msg: u32,
                wparam: usize,
                lparam: isize,
            ) -> isize {
                self.trace.push((entry.pfn_subclass, entry.dw_ref_data, msg));
                // On msg 0x500, subclass 200 removes itself during dispatch AND
                // reentrantly dispatches msg 0x501 before calling DefSubclassProc.
                if entry.pfn_subclass == 200 && msg == 0x500 {
                    assert!(table.ref_count(hwnd) >= 1);
                    assert!(table.remove_window_subclass(hwnd, 200, 1));
                    let nested = table.dispatch_message(hwnd, 0x501, 0, 0, self);
                    assert_eq!(nested, 0x501);
                }
                table.def_subclass_proc(hwnd, msg, wparam, lparam, self)
            }

            fn base_wndproc(
                &mut self,
                _table: &mut SubclassTable,
                _hwnd: u32,
                msg: u32,
                wparam: usize,
                _lparam: isize,
            ) -> isize {
                if msg == 0x501 {
                    0x501
                } else {
                    (wparam as isize) + 1
                }
            }
        }

        let mut disp = TestDispatcher { trace: Vec::new() };
        let res = tbl.dispatch_message(hwnd, 0x500, 41, 0, &mut disp);
        assert_eq!(res, 42);
        assert_eq!(
            disp.trace,
            vec![
                (200, 0xBB, 0x500),
                (100, 0xCC, 0x501),
                (100, 0xCC, 0x500),
            ]
        );
        // After unwind, ref_count is 0 and subclass 200 has been compacted out.
        assert_eq!(tbl.ref_count(hwnd), 0);
        assert_eq!(tbl.subclass_count(hwnd), 1);
        assert_eq!(tbl.get_window_subclass(hwnd, 200, 1), None);
        assert_eq!(tbl.get_window_subclass(hwnd, 100, 1), Some(0xCC));

        // WM_NCDESTROY tears down remaining subclass header cleanly.
        tbl.dispatch_message(hwnd, WM_NCDESTROY, 0, 0, &mut disp);
        assert_eq!(tbl.subclass_count(hwnd), 0);
    }

    #[test]
    fn propsheet_tabbed_lifecycle_dirty_apply_veto_and_dynamic_pages() {
        let mut ext = ComCtlExtendedHost::new();
        let mut p1 = PropSheetPageW::new(101, "General");
        p1.flags |= PSP_USECALLBACK;
        let mut p2 = PropSheetPageW::new(102, "Advanced");
        p2.flags |= PSP_USECALLBACK;
        let h1 = ext.create_property_sheet_page_w(p1);
        let h2 = ext.create_property_sheet_page_w(p2);

        let mut hdr = PropSheetHeaderW::new("Taskbar", PSH_PROPTITLE | PSH_USECALLBACK);
        hdr.pages = vec![h1, h2];

        let mut events = Vec::new();
        let mut sheet = ext
            .property_sheet_w(&hdr, |ev| {
                events.push(ev.clone());
                match ev {
                    PropSheetEvent::PageCallback { msg: PSPCB_CREATE, .. } => 1,
                    _ => 0,
                }
            })
            .unwrap();

        assert_eq!(sheet.caption, "Properties for Taskbar");
        assert_eq!(sheet.active_index, 0);
        assert_eq!(sheet.tab_control.get_item_count(), 2);
        assert!(!sheet.apply_enabled);

        // Verify PSCB_INITIALIZED, PSPCB_CREATE, and PSN_SETACTIVE fired.
        assert!(events.iter().any(|e| matches!(
            e,
            PropSheetEvent::SheetCallback {
                msg: PSCB_INITIALIZED,
                ..
            }
        )));
        assert!(events.iter().any(|e| matches!(
            e,
            PropSheetEvent::PageNotify {
                template_id: 101,
                code: PSN_SETACTIVE,
                ..
            }
        )));

        // Mark page 0 dirty via PSM_CHANGED -> Apply button becomes enabled.
        let p0_hwnd = sheet.send_psm(PSM_GETCURRENTPAGEHWND, 0, 0, |_| 0) as u32;
        sheet.send_psm(PSM_CHANGED, p0_hwnd as usize, 0, |_| 0);
        assert!(sheet.apply_enabled);
        assert!(
            sheet
                .frame_tree
                .children
                .iter()
                .find(|c| c.control_id == ID_APPLY_NOW)
                .unwrap()
                .enabled
        );

        // Veto tab switch via PSN_KILLACTIVE returning non-zero.
        let switched = sheet.send_psm(PSM_SETCURSEL, 1, 0, |ev| match ev {
            PropSheetEvent::PageNotify {
                code: PSN_KILLACTIVE,
                ..
            } => 1,
            _ => 0,
        });
        assert_eq!(switched, 0);
        assert_eq!(sheet.active_index, 0);

        // Allow switch to page 1 via PSM_SETCURSELID.
        let switched2 = sheet.send_psm(PSM_SETCURSELID, 0, 102, |ev| match ev {
            PropSheetEvent::PageCallback { msg: PSPCB_CREATE, .. } => 1,
            _ => 0,
        });
        assert_eq!(switched2, 1);
        assert_eq!(sheet.active_index, 1);

        // PSM_QUERYSIBLINGS stops at first non-zero response.
        let q = sheet.send_psm(PSM_QUERYSIBLINGS, 7, 9, |ev| match ev {
            PropSheetEvent::QuerySiblings { template_id: 102, .. } => 99,
            _ => 0,
        });
        assert_eq!(q, 99);

        // PSM_APPLY with PSNRET_INVALID on page 0 jumps back to page 0 and aborts apply.
        let apply_fail = sheet.send_psm(PSM_APPLY, 0, 0, |ev| match ev {
            PropSheetEvent::PageNotify {
                template_id: 101,
                code: PSN_APPLY,
                ..
            } => PSNRET_INVALID,
            _ => PSNRET_NOERROR,
        });
        assert_eq!(apply_fail, 0);
        assert_eq!(sheet.active_index, 0);
        assert!(sheet.apply_enabled);

        // Dynamic PSM_ADDPAGE and PSM_CANCELTOCLOSE + PSM_REBOOTSYSTEM.
        sheet.add_page(PropSheetPageW::new(103, "Security"), None);
        assert_eq!(sheet.tab_control.get_item_count(), 3);
        sheet.send_psm(PSM_CANCELTOCLOSE, 0, 0, |_| 0);
        assert_eq!(
            sheet.frame_tree.get_dlg_item_text(IDCANCEL as u32),
            Some("Close")
        );
        sheet.send_psm(PSM_REBOOTSYSTEM, 0, 0, |_| 0);

        // Press OK -> succeeds and closes with ID_PSREBOOTSYSTEM.
        let ok = sheet.send_psm(PSM_PRESSBUTTON, PSBTN_OK as usize, 0, |_| PSNRET_NOERROR);
        assert_eq!(ok, 1);
        assert!(sheet.closed);
        assert_eq!(sheet.send_psm(PSM_GETRESULT, 0, 0, |_| 0), ID_PSREBOOTSYSTEM);
    }

    #[test]
    fn propsheet_wizard_navigation_skip_jump_and_ansi_entry() {
        let mut ext = ComCtlExtendedHost::new();
        let pa1 = PropSheetPageA {
            flags: PSP_USETITLE,
            hinstance: 0,
            template_id: 201,
            template_name: None,
            icon_id: 0,
            title: b"Welcome\0".to_vec(),
            dlg_proc_id: 1,
            lparam: 0,
            callback_id: 0,
            header_title: Vec::new(),
            header_subtitle: Vec::new(),
        };
        let pa2 = PropSheetPageA {
            template_id: 202,
            title: b"Skipped\0".to_vec(),
            ..pa1.clone()
        };
        let pa3 = PropSheetPageA {
            template_id: 203,
            title: b"Finish\0".to_vec(),
            ..pa1.clone()
        };
        let h1 = ext.create_property_sheet_page_a(&pa1);
        let h2 = ext.create_property_sheet_page_a(&pa2);
        let h3 = ext.create_property_sheet_page_a(&pa3);

        let hdr = PropSheetHeaderA {
            flags: PSH_WIZARD97,
            hwnd_parent: 0,
            hinstance: 0,
            icon_id: 0,
            caption: b"Install Wizard\0".to_vec(),
            start_page: 0,
            start_page_name: None,
            pages: vec![h1, h2, h3],
            inline_pages: Vec::new(),
            callback_id: 0,
        };

        let mut wiz = ext.property_sheet_a(&hdr, |_| 0).unwrap();
        assert!(wiz.is_wizard());
        assert_eq!(wiz.caption, "Install Wizard");
        assert_eq!(wiz.active_index, 0);

        // Next skips page 202 when its PSN_SETACTIVE returns -1, landing on 203.
        let stepped = wiz.send_psm(PSM_PRESSBUTTON, PSBTN_NEXT as usize, 0, |ev| match ev {
            PropSheetEvent::PageNotify {
                template_id: 202,
                code: PSN_SETACTIVE,
                ..
            } => -1,
            _ => 0,
        });
        assert_eq!(stepped, 1);
        assert_eq!(wiz.active_index, 2);

        // Set finish text and enable finish button.
        wiz.set_finish_text_a(b"Complete\0");
        assert_eq!(wiz.frame_tree.get_dlg_item_text(ID_WIZFINISH), Some("Complete"));

        // Press Finish -> closes with IDOK.
        let done = wiz.send_psm(PSM_PRESSBUTTON, PSBTN_FINISH as usize, 0, |_| 0);
        assert_eq!(done, 1);
        assert!(wiz.closed);
        assert_eq!(wiz.result, IDOK as isize);
    }

    #[test]
    fn create_status_window_toolbar_ex_and_imagelist_exports() {
        let mut ext = ComCtlExtendedHost::new();

        // CreateStatusWindowW and CreateStatusWindowA.
        let sb_w = ext.create_status_window_w(0x5000_0000, "Ready", 0x100, 501, 640);
        assert_eq!(
            ext.host.status_bars.get(&sb_w).unwrap().get_text(0),
            Some(("Ready", 0))
        );
        assert_eq!(ext.status_windows.get(&sb_w).unwrap().control_id, 501);

        let sb_a = ext.create_status_window_a(0x5000_0000, b"ANSI Ready\0", 0x100, 502, 640);
        assert_eq!(
            ext.host.status_bars.get(&sb_a).unwrap().get_text(0),
            Some(("ANSI Ready", 0))
        );

        // CreateToolbarEx with 2 buttons + separator.
        let buttons = [
            TbButton::button(0, 1001, "New"),
            TbButton::separator(8),
            TbButton::button(1, 1002, "Open"),
        ];
        let tb = ext
            .create_toolbar_ex(&CreateToolbarExParams {
                hwnd_parent: 0x100,
                style: TBSTYLE_FLAT,
                control_id: 601,
                num_bitmaps: 2,
                hbm_inst: 0x4000,
                bm_id: 120,
                buttons: &buttons,
                dx_button: 24,
                dy_button: 22,
                dx_bitmap: 16,
                dy_bitmap: 16,
                struct_size: 20,
                initial_width: 400,
            })
            .unwrap();
        let toolbar = ext.host.toolbars.get(&tb).unwrap();
        assert_eq!(toolbar.button_count(), 3);
        assert_eq!(toolbar.command_to_index(1002), Some(2));
        assert_eq!(toolbar.hit_test(Point::new(4, 4)), 0);
        let tb_meta = ext.toolbars_ex.get(&tb).unwrap();
        assert!(tb_meta.image_list.is_some());

        // ImageList_SetBkColor, ImageList_GetIcon (with mask + overlay + blend), ImageList_SetIconSize.
        let himl = ext
            .host
            .image_lists
            .image_list_create(2, 2, ILC_COLOR32 | ILC_MASK, 2, 2)
            .unwrap();
        assert_eq!(ext.image_list_set_bk_color(himl, 0x0011_2233), CLR_NONE);
        assert_eq!(ext.image_list_set_bk_color(himl, CLR_NONE), 0x0011_2233);

        let icon_px = [
            Rgba32::new(200, 40, 40, 255),
            Rgba32::new(0, 0, 0, 0),
            Rgba32::new(40, 200, 40, 255),
            Rgba32::new(40, 40, 200, 255),
        ];
        let icon_mask = [0u8, 1, 0, 0];
        let idx = ext
            .host
            .image_lists
            .image_list_add(himl, &icon_px, Some(&icon_mask))
            .unwrap();
        let ov_px = [Rgba32::new(255, 255, 0, 255); 4];
        let ov_mask = [1u8, 1, 1, 0];
        let ov_idx = ext
            .host
            .image_lists
            .image_list_add(himl, &ov_px, Some(&ov_mask))
            .unwrap();
        ext.host
            .image_lists
            .get_mut(himl)
            .unwrap()
            .set_overlay_image(ov_idx, 1);

        let hicon = ext
            .image_list_get_icon(
                himl,
                idx,
                ILD_TRANSPARENT | ILD_BLEND50 | index_to_overlay_mask(1),
            )
            .unwrap();
        let extracted = ext.icons.get(&hicon).unwrap();
        assert_eq!((extracted.width, extracted.height), (2, 2));
        assert_eq!(extracted.and_mask[1], 1);
        assert_eq!(extracted.and_mask[0], 0);
        // Bottom-right pixel receives overlay (255, 255, 0) blended 50% with highlight (49, 106, 197).
        assert_eq!(extracted.pixels[3], Rgba32::new(152, 181, 99, 255));
        assert!(ext.destroy_icon(hicon));

        let hicon_unblended = ext
            .image_list_get_icon(himl, idx, ILD_TRANSPARENT | index_to_overlay_mask(1))
            .unwrap();
        assert_eq!(
            ext.icons.get(&hicon_unblended).unwrap().pixels[3],
            Rgba32::new(255, 255, 0, 255)
        );
        assert!(ext.destroy_icon(hicon_unblended));

        // ImageList_SetIconSize resizes and clears existing images while preserving bk_color.
        assert_eq!(ext.image_list_set_bk_color(himl, 0x0044_5566), CLR_NONE);
        assert!(ext.image_list_set_icon_size(himl, 32, 32));
        assert_eq!(ext.host.image_lists.image_list_get_icon_size(himl), Some((32, 32)));
        assert_eq!(ext.host.image_lists.image_list_get_image_count(himl), 0);
        assert_eq!(
            ext.host.image_lists.get(himl).unwrap().get_bk_color(),
            0x0044_5566
        );
        assert!(!ext.image_list_set_icon_size(himl, 0, 16));
    }

    #[test]
    fn propsheet_querycancel_veto_reset_and_remove_page() {
        let mut ext = ComCtlExtendedHost::new();
        let h1 = ext.create_property_sheet_page_w(PropSheetPageW::new(301, "Page 1"));
        let h2 = ext.create_property_sheet_page_w(PropSheetPageW::new(302, "Page 2"));
        let mut hdr = PropSheetHeaderW::new("Options", PSH_DEFAULT);
        hdr.pages = vec![h1, h2];

        let mut sheet = ext.property_sheet_w(&hdr, |_| 0).unwrap();
        let p0_hwnd = sheet.current_page_hwnd();
        sheet.send_psm(PSM_CHANGED, p0_hwnd as usize, 0, |_| 0);
        assert!(sheet.apply_enabled);
        sheet.send_psm(PSM_UNCHANGED, p0_hwnd as usize, 0, |_| 0);
        assert!(!sheet.apply_enabled);

        // Insert a page at index 0 -> active_index shifts from 0 to 1.
        sheet.insert_page(0, PropSheetPageW::new(300, "Page 0"), None);
        assert_eq!(sheet.active_index, 1);
        assert_eq!(sheet.tab_control.get_item_count(), 3);

        // Remove active page -> activates next valid page.
        assert!(sheet.remove_page(1, |_| 0));
        assert_eq!(sheet.pages.len(), 2);
        assert_eq!(sheet.pages[sheet.active_index].spec.template_id, 302);

        // Veto cancel via PSN_QUERYCANCEL returning non-zero.
        let cancel_blocked = sheet.send_psm(PSM_PRESSBUTTON, PSBTN_CANCEL as usize, 0, |ev| {
            match ev {
                PropSheetEvent::PageNotify {
                    code: PSN_QUERYCANCEL,
                    ..
                } => 1,
                _ => 0,
            }
        });
        assert_eq!(cancel_blocked, 0);
        assert!(!sheet.closed);

        // Allow cancel -> fires PSN_RESET and closes with 0.
        let mut reset_ids = Vec::new();
        let cancel_ok = sheet.send_psm(PSM_PRESSBUTTON, PSBTN_CANCEL as usize, 0, |ev| {
            if let PropSheetEvent::PageNotify {
                template_id,
                code: PSN_RESET,
                ..
            } = ev
            {
                reset_ids.push(*template_id);
            }
            0
        });
        assert_eq!(cancel_ok, 1);
        assert!(sheet.closed);
        assert_eq!(sheet.result, 0);
        assert_eq!(reset_ids, vec![302]);
    }

    #[test]
    fn propsheet_wizard_explicit_jump_and_back() {
        let mut ext = ComCtlExtendedHost::new();
        let mut hdr = PropSheetHeaderW::new("Setup", PSH_WIZARD | PSH_PROPSHEETPAGE);
        hdr.inline_pages = vec![
            PropSheetPageW::new(401, "Step 1"),
            PropSheetPageW::new(402, "Step 2"),
            PropSheetPageW::new(403, "Step 3"),
        ];
        let mut wiz = ext.property_sheet_w(&hdr, |_| 0).unwrap();
        assert_eq!(wiz.active_index, 0);

        // PSN_WIZNEXT returns explicit target template ID 403.
        assert_eq!(
            wiz.send_psm(PSM_PRESSBUTTON, PSBTN_NEXT as usize, 0, |ev| match ev {
                PropSheetEvent::PageNotify {
                    code: PSN_WIZNEXT, ..
                } => 403,
                _ => 0,
            }),
            1
        );
        assert_eq!(wiz.active_index, 2);

        // PSN_WIZBACK returns 0 -> steps back to index 1 (402).
        assert_eq!(
            wiz.send_psm(PSM_PRESSBUTTON, PSBTN_BACK as usize, 0, |_| 0),
            1
        );
        assert_eq!(wiz.active_index, 1);
    }
}
