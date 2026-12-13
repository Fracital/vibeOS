//! NT 5.1 WOW32 16-to-32 handle alias table and API thunk dispatcher.
//!
//! Models `base/mvdm/wow32/{walias.h,walias.c,wowtbl.h,wowtbl.c,wow32.c}`,
//! `base/mvdm/inc/wow.h`, and `public/sdk/inc/wownt32.h`.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

/// 16-bit Win16 handle (`HAND16` / `WORD`).
pub type Hand16 = u16;

/// 32-bit Win32 handle (`HAND32` / `HANDLE`).
pub type Hand32 = u32;

/// Invalid 16-bit handle sentinel returned by `WOWHandle16` (`walias.c`).
pub const WOW_INVALID_HAND16: Hand16 = 0xFFFF;

/// Invalid 32-bit handle sentinel returned by `WOWHandle32` (`walias.c`).
pub const WOW_INVALID_HAND32: Hand32 = 0xFFFF_FFFF;

/// Maximum 14-bit GDI handle table index (`walias.c`: `LOWORD(h32) <= 0x3FFF`).
pub const MAX_GDI16_INDEX: u16 = 0x3FFF;

/// Module and function bitmasks for 16-bit WOW Call IDs (`base/mvdm/inc/wow.h`).
pub const MOD_MASK: u16 = 0xF000;
pub const FUN_MASK: u16 = 0x0FFF;

/// Special function ID for returning from a 16-bit window proc (`wow.h`).
pub const FUN_RETURN: u16 = 0x0000;

// Exact NT 5.1 WOW32 module IDs (`base/mvdm/inc/wow.h`).
pub const MOD_KERNEL: u16 = 0x0000;
pub const MOD_USER: u16 = 0x1000;
pub const MOD_GDI: u16 = 0x2000;
pub const MOD_KEYBOARD: u16 = 0x3000;
pub const MOD_SOUND: u16 = 0x4000;
pub const MOD_SHELL: u16 = 0x5000;
pub const MOD_WINSOCK: u16 = 0x6000;
pub const MOD_TOOLHELP: u16 = 0x7000;
pub const MOD_MMEDIA: u16 = 0x8000;
pub const MOD_COMMDLG: u16 = 0x9000;
pub const MOD_SYSTEM: u16 = 0xA000;

/// Handle types supported by `WOWHandle32` and `WOWHandle16`
/// (`public/sdk/inc/wownt32.h` + `base/mvdm/wow32/walias.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum WowHandleType {
    Hwnd,
    FullHwnd,
    Hmenu,
    Hdwp,
    Hdrop,
    Hdc,
    Hfont,
    Hmetafile,
    Hrgn,
    Hbitmap,
    Hbrush,
    Hpalette,
    Hpen,
    HgdiObj,
    Haccel,
    Hcursor,
    Hicon,
    Hinstance,
    Htask,
}

impl WowHandleType {
    /// Returns `true` if this handle type belongs to the 14-bit GDI handle space
    /// (`hConvert16to32` / `hConvert32to16` in `walias.c`).
    pub const fn is_gdi(self) -> bool {
        matches!(
            self,
            Self::Hdc
                | Self::Hfont
                | Self::Hmetafile
                | Self::Hrgn
                | Self::Hbitmap
                | Self::Hbrush
                | Self::Hpalette
                | Self::Hpen
                | Self::HgdiObj
        )
    }

    /// Returns `true` if a slot of type `stored` satisfies a lookup of type `requested`.
    pub const fn is_compatible_with(self, requested: Self) -> bool {
        if self as u8 == requested as u8 {
            return true;
        }
        if matches!(
            (self, requested),
            (Self::Hwnd, Self::FullHwnd) | (Self::FullHwnd, Self::Hwnd)
        ) {
            return true;
        }
        if matches!(requested, Self::HgdiObj) && self.is_gdi() {
            return true;
        }
        if matches!(self, Self::HgdiObj) && requested.is_gdi() {
            return true;
        }
        false
    }

    /// Returns the GDI `OBJ_*` object type constant for GDI handles.
    pub const fn gdi_object_type_code(self) -> u32 {
        match self {
            Self::Hpen => 1,      // OBJ_PEN
            Self::Hbrush => 2,    // OBJ_BRUSH
            Self::Hdc => 3,       // OBJ_DC
            Self::Hpalette => 5,  // OBJ_PAL
            Self::Hfont => 6,     // OBJ_FONT
            Self::Hbitmap => 7,   // OBJ_BITMAP
            Self::Hrgn => 8,      // OBJ_REGION
            Self::Hmetafile => 9, // OBJ_METAFILE
            Self::HgdiObj => 0,
            _ => 0,
        }
    }
}

/// Packs a 16-bit instance and module handle into a 32-bit `HMODINST32`
/// (`walias.h`: `MAKELONG(h16, GetExePtr16(h16))`).
pub const fn hmod_inst_32(hinst16: Hand16, hmod16: Hand16) -> Hand32 {
    ((hmod16 as u32) << 16) | (hinst16 as u32)
}

/// Returns `true` if `h32` represents a 16-bit instance (`ISINST16` in `walias.h`).
pub const fn is_inst_16(h32: Hand32) -> bool {
    (h32 & 0x0000_FFFE) != 0
}

/// Errors produced by WOW32 handle translation and allocation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WowHandleError {
    InvalidHandle,
    TypeMismatch {
        expected: WowHandleType,
        actual: WowHandleType,
    },
    GdiHandleLimitExceeded,
    TableFull,
    AlreadyMapped,
}

/// One slot in the WOW32 16-bit handle alias table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WowHandleSlot {
    pub h16: Hand16,
    pub h32: Hand32,
    pub htype: WowHandleType,
    pub task16: Hand16,
    pub full_unique: u16,
}

/// Validated 16-bit <-> 32-bit WOW32 handle mapping table.
#[derive(Debug, Clone)]
pub struct WowHandleTable {
    /// GDI 14-bit table (`index 1..=0x3FFF`, `h16 = index << 2`).
    gdi_slots: BTreeMap<u16, WowHandleSlot>,
    /// Non-GDI 16-bit table (`h16 in 1..=0xFFFE`).
    user_slots: BTreeMap<Hand16, WowHandleSlot>,
    /// Reverse lookup `h32 -> h16` for GDI handles.
    gdi_rev: BTreeMap<Hand32, Hand16>,
    /// Reverse lookup `(is_gdi=false, h32) -> h16` for USER/KERNEL/TASK handles.
    user_rev: BTreeMap<Hand32, Hand16>,
    next_gdi_index: u16,
    next_user_slot: u16,
    unique_counter: u16,
}

impl Default for WowHandleTable {
    fn default() -> Self {
        Self::new()
    }
}

impl WowHandleTable {
    pub fn new() -> Self {
        Self {
            gdi_slots: BTreeMap::new(),
            user_slots: BTreeMap::new(),
            gdi_rev: BTreeMap::new(),
            user_rev: BTreeMap::new(),
            next_gdi_index: 1,
            next_user_slot: 0x0010,
            unique_counter: 1,
        }
    }

    fn next_unique(&mut self) -> u16 {
        let u = self.unique_counter;
        self.unique_counter = self.unique_counter.wrapping_add(1).max(1);
        u
    }

    /// Registers a 32-bit handle and returns its assigned 16-bit WOW handle.
    ///
    /// For GDI handles, enforces the NT 5.1 14-bit index limit (`<= 0x3FFF`)
    /// and shifts the index left by 2 (`h16 = index << 2`, matching `hConvert32to16`).
    pub fn register_handle(
        &mut self,
        h32: Hand32,
        htype: WowHandleType,
        task16: Hand16,
    ) -> Result<Hand16, WowHandleError> {
        if h32 == 0 || h32 == WOW_INVALID_HAND32 {
            return Err(WowHandleError::InvalidHandle);
        }

        if htype.is_gdi() {
            if self.gdi_rev.contains_key(&h32) {
                return Err(WowHandleError::AlreadyMapped);
            }
            let low_index = (h32 & 0xFFFF) as u16;
            let (index, full_unique, canonical_h32) = if low_index == 0 {
                // Synthesize a 14-bit GDI slot when caller supplies a handle without low index.
                let idx = self.alloc_gdi_index()?;
                let uniq = ((h32 >> 16) as u16).max(self.next_unique());
                (idx, uniq, u32::from(idx) | (u32::from(uniq) << 16))
            } else if low_index > MAX_GDI16_INDEX {
                return Err(WowHandleError::GdiHandleLimitExceeded);
            } else {
                if self.gdi_slots.contains_key(&low_index) {
                    return Err(WowHandleError::AlreadyMapped);
                }
                let uniq = ((h32 >> 16) as u16).max(1);
                (low_index, uniq, h32)
            };

            let h16 = index << 2;
            let slot = WowHandleSlot {
                h16,
                h32: canonical_h32,
                htype,
                task16,
                full_unique,
            };
            self.gdi_slots.insert(index, slot);
            self.gdi_rev.insert(canonical_h32, h16);
            Ok(h16)
        } else {
            if self.user_rev.contains_key(&h32) {
                return Err(WowHandleError::AlreadyMapped);
            }
            let h16 = self.alloc_user_slot()?;
            let uniq = self.next_unique();
            let slot = WowHandleSlot {
                h16,
                h32,
                htype,
                task16,
                full_unique: uniq,
            };
            self.user_slots.insert(h16, slot);
            self.user_rev.insert(h32, h16);
            Ok(h16)
        }
    }

    fn alloc_gdi_index(&mut self) -> Result<u16, WowHandleError> {
        let start = self.next_gdi_index;
        let mut idx = start;
        loop {
            if idx >= 1 && idx <= MAX_GDI16_INDEX && !self.gdi_slots.contains_key(&idx) {
                self.next_gdi_index = if idx >= MAX_GDI16_INDEX { 1 } else { idx + 1 };
                return Ok(idx);
            }
            idx = if idx >= MAX_GDI16_INDEX { 1 } else { idx + 1 };
            if idx == start {
                return Err(WowHandleError::GdiHandleLimitExceeded);
            }
        }
    }

    fn alloc_user_slot(&mut self) -> Result<Hand16, WowHandleError> {
        let start = self.next_user_slot;
        let mut slot = start;
        loop {
            if slot != 0 && slot != WOW_INVALID_HAND16 && !self.user_slots.contains_key(&slot) {
                self.next_user_slot = if slot >= 0xFFFE { 0x0010 } else { slot + 1 };
                return Ok(slot);
            }
            slot = if slot >= 0xFFFE { 0x0010 } else { slot + 1 };
            if slot == start {
                return Err(WowHandleError::TableFull);
            }
        }
    }

    /// Translates a 16-bit WOW handle to its 32-bit handle (`WOWHandle32`).
    pub fn wow_handle_32(
        &self,
        h16: Hand16,
        htype: WowHandleType,
    ) -> Result<Hand32, WowHandleError> {
        if h16 == 0 {
            return Ok(0);
        }
        if h16 == WOW_INVALID_HAND16 {
            return Err(WowHandleError::InvalidHandle);
        }
        if htype.is_gdi() {
            // GDI16 handles must have low two bits zero (`h16 = index << 2`).
            if (h16 & 0x0003) != 0 {
                return Err(WowHandleError::InvalidHandle);
            }
            let index = h16 >> 2;
            let slot = self
                .gdi_slots
                .get(&index)
                .ok_or(WowHandleError::InvalidHandle)?;
            if !slot.htype.is_compatible_with(htype) {
                return Err(WowHandleError::TypeMismatch {
                    expected: htype,
                    actual: slot.htype,
                });
            }
            Ok(slot.h32)
        } else {
            let slot = self
                .user_slots
                .get(&h16)
                .ok_or(WowHandleError::InvalidHandle)?;
            if !slot.htype.is_compatible_with(htype) {
                return Err(WowHandleError::TypeMismatch {
                    expected: htype,
                    actual: slot.htype,
                });
            }
            Ok(slot.h32)
        }
    }

    /// Raw C-ABI `WOWHandle32`: returns `WOW_INVALID_HAND32` on validation failure.
    pub fn wow_handle_32_raw(&self, h16: Hand16, htype: WowHandleType) -> Hand32 {
        self.wow_handle_32(h16, htype).unwrap_or(WOW_INVALID_HAND32)
    }

    /// Translates a 32-bit handle to its 16-bit WOW handle (`WOWHandle16`).
    pub fn wow_handle_16(
        &self,
        h32: Hand32,
        htype: WowHandleType,
    ) -> Result<Hand16, WowHandleError> {
        if h32 == 0 {
            return Ok(0);
        }
        if h32 == WOW_INVALID_HAND32 {
            return Err(WowHandleError::InvalidHandle);
        }
        if htype.is_gdi() {
            if (h32 & 0xFFFF) > u32::from(MAX_GDI16_INDEX) {
                return Err(WowHandleError::GdiHandleLimitExceeded);
            }
            let &h16 = self
                .gdi_rev
                .get(&h32)
                .ok_or(WowHandleError::InvalidHandle)?;
            let slot = self
                .gdi_slots
                .get(&(h16 >> 2))
                .ok_or(WowHandleError::InvalidHandle)?;
            if !slot.htype.is_compatible_with(htype) {
                return Err(WowHandleError::TypeMismatch {
                    expected: htype,
                    actual: slot.htype,
                });
            }
            Ok(h16)
        } else {
            let &h16 = self
                .user_rev
                .get(&h32)
                .ok_or(WowHandleError::InvalidHandle)?;
            let slot = self
                .user_slots
                .get(&h16)
                .ok_or(WowHandleError::InvalidHandle)?;
            if !slot.htype.is_compatible_with(htype) {
                return Err(WowHandleError::TypeMismatch {
                    expected: htype,
                    actual: slot.htype,
                });
            }
            Ok(h16)
        }
    }

    /// Raw C-ABI `WOWHandle16`: returns `WOW_INVALID_HAND16` (`0xFFFF`) on failure.
    pub fn wow_handle_16_raw(&self, h32: Hand32, htype: WowHandleType) -> Hand16 {
        self.wow_handle_16(h32, htype).unwrap_or(WOW_INVALID_HAND16)
    }

    /// Looks up full slot metadata for a 16-bit handle.
    pub fn inspect_16(&self, h16: Hand16, is_gdi: bool) -> Option<WowHandleSlot> {
        if is_gdi {
            if (h16 & 0x0003) != 0 {
                return None;
            }
            self.gdi_slots.get(&(h16 >> 2)).copied()
        } else {
            self.user_slots.get(&h16).copied()
        }
    }

    /// Frees a 16-bit handle alias slot.
    pub fn free_handle_16(&mut self, h16: Hand16, is_gdi: bool) -> bool {
        if is_gdi {
            if (h16 & 0x0003) != 0 {
                return false;
            }
            if let Some(slot) = self.gdi_slots.remove(&(h16 >> 2)) {
                self.gdi_rev.remove(&slot.h32);
                return true;
            }
            false
        } else if let Some(slot) = self.user_slots.remove(&h16) {
            self.user_rev.remove(&slot.h32);
            true
        } else {
            false
        }
    }

    /// Frees every 16-bit handle owned by `task16` when a Win16 task exits.
    pub fn free_task_handles(&mut self, task16: Hand16) -> usize {
        let mut freed = 0;
        let gdi_keys: Vec<u16> = self
            .gdi_slots
            .iter()
            .filter(|(_, s)| s.task16 == task16)
            .map(|(&k, _)| k)
            .collect();
        for k in gdi_keys {
            if let Some(slot) = self.gdi_slots.remove(&k) {
                self.gdi_rev.remove(&slot.h32);
                freed += 1;
            }
        }
        let user_keys: Vec<Hand16> = self
            .user_slots
            .iter()
            .filter(|(_, s)| s.task16 == task16)
            .map(|(&k, _)| k)
            .collect();
        for k in user_keys {
            if let Some(slot) = self.user_slots.remove(&k) {
                self.user_rev.remove(&slot.h32);
                freed += 1;
            }
        }
        freed
    }

    pub fn active_gdi_count(&self) -> usize {
        self.gdi_slots.len()
    }

    pub fn active_user_count(&self) -> usize {
        self.user_slots.len()
    }
}

/// WOW32 Win16 module identifiers (`wow.h` + `wowtbl.c`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum WowModule {
    Kernel,
    User,
    Gdi,
    Keyboard,
    Sound,
    Shell,
    Winsock,
    Toolhelp,
    Mmsystem,
    CommDlg,
    System,
}

impl WowModule {
    pub const fn mod_id(self) -> u16 {
        match self {
            Self::Kernel => MOD_KERNEL,
            Self::User => MOD_USER,
            Self::Gdi => MOD_GDI,
            Self::Keyboard => MOD_KEYBOARD,
            Self::Sound => MOD_SOUND,
            Self::Shell => MOD_SHELL,
            Self::Winsock => MOD_WINSOCK,
            Self::Toolhelp => MOD_TOOLHELP,
            Self::Mmsystem => MOD_MMEDIA,
            Self::CommDlg => MOD_COMMDLG,
            Self::System => MOD_SYSTEM,
        }
    }

    pub const fn from_mod_id(mod_id: u16) -> Option<Self> {
        match mod_id & MOD_MASK {
            MOD_KERNEL => Some(Self::Kernel),
            MOD_USER => Some(Self::User),
            MOD_GDI => Some(Self::Gdi),
            MOD_KEYBOARD => Some(Self::Keyboard),
            MOD_SOUND => Some(Self::Sound),
            MOD_SHELL => Some(Self::Shell),
            MOD_WINSOCK => Some(Self::Winsock),
            MOD_TOOLHELP => Some(Self::Toolhelp),
            MOD_MMEDIA => Some(Self::Mmsystem),
            MOD_COMMDLG => Some(Self::CommDlg),
            MOD_SYSTEM => Some(Self::System),
            _ => None,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Kernel => "KERNEL",
            Self::User => "USER",
            Self::Gdi => "GDI",
            Self::Keyboard => "KEYBOARD",
            Self::Sound => "SOUND",
            Self::Shell => "SHELL",
            Self::Winsock => "WINSOCK",
            Self::Toolhelp => "TOOLHELP",
            Self::Mmsystem => "MMSYSTEM",
            Self::CommDlg => "COMMDLG",
            Self::System => "SYSTEM",
        }
    }
}

/// Builds a 16-bit WOW Call ID (`mod_id | ordinal`, `wow.h`).
pub const fn make_wow_call_id(module: WowModule, ordinal: u16) -> u16 {
    module.mod_id() | (ordinal & FUN_MASK)
}

/// Splits a 16-bit WOW Call ID into `(WowModule, ordinal)`.
pub const fn split_wow_call_id(call_id: u16) -> Option<(WowModule, u16)> {
    match WowModule::from_mod_id(call_id) {
        Some(m) => Some((m, call_id & FUN_MASK)),
        None => None,
    }
}

/// Per-module base offsets into the unified thunk table (`TABLEOFFSETS` in `wowtbl.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TableOffsets {
    pub kernel: u16,
    pub user: u16,
    pub gdi: u16,
    pub keyboard: u16,
    pub sound: u16,
    pub shell: u16,
    pub winsock: u16,
    pub toolhelp: u16,
    pub mmsystem: u16,
    pub commdlg: u16,
    pub system: u16,
}

/// 16-bit VDM stack frame passed to `W32Dispatch` (`VDMFRAME` in `wow32.c`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VdmFrame16 {
    pub tdb: Hand16,
    pub call_id: u16,
    pub thunk_cs_ip: u32,
    pub args: Vec<u16>,
}

/// Thunk handler action stored in the WOW32 thunk table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThunkAction {
    /// Sentinel separating module blocks in `aw32WOW[]` (`wowtbl.c`).
    TableSeparator,
    GetVersion,
    GetCurrentTask,
    GetTickCount,
    IsWindow,
    IsMenu,
    GetObjectType,
    GetKeyState,
    GetSystemMsecCount,
    DragQueryFile,
    CommDlgExtendedError,
    TimeGetTime,
    ConstantReturn(u32),
    Nop,
    Unimplemented,
}

/// One entry in the WOW32 thunk dispatch table (`W32` in `wowtbl.c`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WowThunkEntry {
    pub module: WowModule,
    pub ordinal: u16,
    pub name: String,
    pub arg_bytes: u8,
    pub action: ThunkAction,
}

/// Outcome returned by `Wow32Dispatcher::dispatch`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WowDispatchResult {
    /// Normal API thunk return value (`DX:AX` = `ret_val`).
    Returned {
        module: WowModule,
        api_name: String,
        ret_val: u32,
    },
    /// `FUN_RETURN (0)`: returning from a 16-bit WndProc callback.
    CallbackReturn,
    /// Unknown module or unimplemented thunk.
    Unimplemented { call_id: u16 },
}

/// NT 5.1 WOW32 subsystem combining handle alias mapping and thunk dispatch.
#[derive(Debug, Clone)]
pub struct Wow32Dispatcher {
    pub handles: WowHandleTable,
    pub tick_count_ms: u32,
    pub last_commdlg_error: u32,
    pub total_thunks_dispatched: u64,
    key_states: BTreeMap<u16, u16>,
    thunks: BTreeMap<(WowModule, u16), WowThunkEntry>,
    flat_table: Vec<WowThunkEntry>,
    offsets: TableOffsets,
}

impl Default for Wow32Dispatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl Wow32Dispatcher {
    /// Creates a WOW32 dispatcher pre-populated with core NT 5.1 thunks across
    /// `KERNEL`, `USER`, `GDI`, `KEYBOARD`, `SYSTEM`, `SHELL`, `COMMDLG`, and `MMSYSTEM`.
    pub fn new() -> Self {
        let mut disp = Self {
            handles: WowHandleTable::new(),
            tick_count_ms: 1000,
            last_commdlg_error: 0,
            total_thunks_dispatched: 0,
            key_states: BTreeMap::new(),
            thunks: BTreeMap::new(),
            flat_table: Vec::new(),
            offsets: TableOffsets::default(),
        };

        // Core Win16 ordinals across all 8 required WOW32 modules.
        disp.register_thunk(WowModule::Kernel, 3, "GetVersion", 0, ThunkAction::GetVersion);
        disp.register_thunk(
            WowModule::Kernel,
            36,
            "GetCurrentTask",
            0,
            ThunkAction::GetCurrentTask,
        );
        disp.register_thunk(WowModule::User, 13, "GetTickCount", 0, ThunkAction::GetTickCount);
        disp.register_thunk(WowModule::User, 47, "IsWindow", 2, ThunkAction::IsWindow);
        disp.register_thunk(WowModule::User, 358, "IsMenu", 2, ThunkAction::IsMenu);
        disp.register_thunk(
            WowModule::Gdi,
            468,
            "GetObjectType",
            2,
            ThunkAction::GetObjectType,
        );
        disp.register_thunk(
            WowModule::Keyboard,
            106,
            "GetKeyState",
            2,
            ThunkAction::GetKeyState,
        );
        disp.register_thunk(
            WowModule::System,
            6,
            "GetSystemMsecCount",
            0,
            ThunkAction::GetSystemMsecCount,
        );
        disp.register_thunk(
            WowModule::Shell,
            11,
            "DragQueryFile",
            8,
            ThunkAction::DragQueryFile,
        );
        disp.register_thunk(
            WowModule::CommDlg,
            26,
            "CommDlgExtendedError",
            0,
            ThunkAction::CommDlgExtendedError,
        );
        disp.register_thunk(
            WowModule::Mmsystem,
            607,
            "timeGetTime",
            0,
            ThunkAction::TimeGetTime,
        );

        disp.rebuild_flat_table();
        disp
    }

    /// Registers or overrides a thunk for `(module, ordinal)`.
    pub fn register_thunk(
        &mut self,
        module: WowModule,
        ordinal: u16,
        name: &str,
        arg_bytes: u8,
        action: ThunkAction,
    ) {
        let entry = WowThunkEntry {
            module,
            ordinal,
            name: String::from(name),
            arg_bytes,
            action,
        };
        self.thunks.insert((module, ordinal), entry);
    }

    /// Rebuilds the flat `aw32WOW`-style table and recomputes `TableOffsets`
    /// (`InitThunkTableOffsets` in `wowtbl.c`).
    pub fn rebuild_flat_table(&mut self) {
        self.flat_table.clear();
        let modules = [
            WowModule::Kernel,
            WowModule::User,
            WowModule::Gdi,
            WowModule::Keyboard,
            WowModule::Sound,
            WowModule::Shell,
            WowModule::Winsock,
            WowModule::Toolhelp,
            WowModule::Mmsystem,
            WowModule::CommDlg,
            WowModule::System,
        ];

        for module in modules {
            let offset = self.flat_table.len() as u16;
            match module {
                WowModule::Kernel => self.offsets.kernel = offset,
                WowModule::User => self.offsets.user = offset,
                WowModule::Gdi => self.offsets.gdi = offset,
                WowModule::Keyboard => self.offsets.keyboard = offset,
                WowModule::Sound => self.offsets.sound = offset,
                WowModule::Shell => self.offsets.shell = offset,
                WowModule::Winsock => self.offsets.winsock = offset,
                WowModule::Toolhelp => self.offsets.toolhelp = offset,
                WowModule::Mmsystem => self.offsets.mmsystem = offset,
                WowModule::CommDlg => self.offsets.commdlg = offset,
                WowModule::System => self.offsets.system = offset,
            }
            for entry in self.thunks.values().filter(|e| e.module == module) {
                self.flat_table.push(entry.clone());
            }
            self.flat_table.push(WowThunkEntry {
                module,
                ordinal: 0,
                name: String::from("TABLESEPARATOR"),
                arg_bytes: 0,
                action: ThunkAction::TableSeparator,
            });
        }
    }

    /// Returns the computed `TableOffsets` (`TABLEOFFSETS` in `wowtbl.h`).
    pub const fn table_offsets(&self) -> TableOffsets {
        self.offsets
    }

    /// Resolves a flat table index back to its `WowModule` (`ModFromCallID` in `wowtbl.c`).
    pub fn mod_from_flat_index(&self, index: u16) -> Option<WowModule> {
        if usize::from(index) >= self.flat_table.len() {
            return None;
        }
        let o = self.offsets;
        if index < o.user {
            Some(WowModule::Kernel)
        } else if index < o.gdi {
            Some(WowModule::User)
        } else if index < o.keyboard {
            Some(WowModule::Gdi)
        } else if index < o.sound {
            Some(WowModule::Keyboard)
        } else if index < o.shell {
            Some(WowModule::Sound)
        } else if index < o.winsock {
            Some(WowModule::Shell)
        } else if index < o.toolhelp {
            Some(WowModule::Winsock)
        } else if index < o.mmsystem {
            Some(WowModule::Toolhelp)
        } else if index < o.commdlg {
            Some(WowModule::Mmsystem)
        } else if index < o.system {
            Some(WowModule::CommDlg)
        } else {
            Some(WowModule::System)
        }
    }

    /// Sets simulated virtual-key state for `KEYBOARD!GetKeyState`.
    pub fn set_key_state(&mut self, vk: u16, state: u16) {
        self.key_states.insert(vk, state);
    }

    /// Dispatches a 16-bit WOW32 API call (`W32Dispatch` in `wow32.c`).
    pub fn dispatch(&mut self, frame: &VdmFrame16) -> WowDispatchResult {
        if frame.call_id == FUN_RETURN {
            return WowDispatchResult::CallbackReturn;
        }
        let Some((module, ordinal)) = split_wow_call_id(frame.call_id) else {
            return WowDispatchResult::Unimplemented {
                call_id: frame.call_id,
            };
        };
        let Some(entry) = self.thunks.get(&(module, ordinal)).cloned() else {
            return WowDispatchResult::Unimplemented {
                call_id: frame.call_id,
            };
        };

        self.total_thunks_dispatched += 1;

        let ret_val = match entry.action {
            ThunkAction::GetVersion => {
                // Windows 3.10 (0x0A03 in low word) + MS-DOS 5.00 (0x0500 in high word).
                0x0500_0A03
            }
            ThunkAction::GetCurrentTask => u32::from(frame.tdb),
            ThunkAction::GetTickCount | ThunkAction::GetSystemMsecCount | ThunkAction::TimeGetTime => {
                self.tick_count_ms
            }
            ThunkAction::IsWindow => {
                let h16 = frame.args.first().copied().unwrap_or(0);
                if h16 != 0 && self.handles.wow_handle_32(h16, WowHandleType::Hwnd).is_ok() {
                    1
                } else {
                    0
                }
            }
            ThunkAction::IsMenu => {
                let h16 = frame.args.first().copied().unwrap_or(0);
                if h16 != 0 && self.handles.wow_handle_32(h16, WowHandleType::Hmenu).is_ok() {
                    1
                } else {
                    0
                }
            }
            ThunkAction::GetObjectType => {
                let h16 = frame.args.first().copied().unwrap_or(0);
                match self.handles.inspect_16(h16, true) {
                    Some(slot) => slot.htype.gdi_object_type_code(),
                    None => 0,
                }
            }
            ThunkAction::GetKeyState => {
                let vk = frame.args.first().copied().unwrap_or(0);
                u32::from(self.key_states.get(&vk).copied().unwrap_or(0))
            }
            ThunkAction::DragQueryFile => {
                let hdrop16 = frame.args.first().copied().unwrap_or(0);
                if hdrop16 != 0
                    && self
                        .handles
                        .wow_handle_32(hdrop16, WowHandleType::Hdrop)
                        .is_ok()
                {
                    1
                } else {
                    0
                }
            }
            ThunkAction::CommDlgExtendedError => self.last_commdlg_error,
            ThunkAction::ConstantReturn(v) => v,
            ThunkAction::Nop | ThunkAction::TableSeparator | ThunkAction::Unimplemented => 0,
        };

        WowDispatchResult::Returned {
            module,
            api_name: entry.name,
            ret_val,
        }
    }
}
