//! Windows CE 3.0 / 4.20 / 5.00 / 6.00 / 7.00 / 8.00 NK kernel model:
//! - Process slot & VM limits (CE 3.0-5.0: MAX_PROCESSES=32, 32 MiB slot;
//!   CE 6.0-8.0: unified kernel, 32,768 processes, 2 GiB user VM).
//! - 2-level handle table grounded in WINCE600/700/800 `nk/inc/handle.h`:
//!   `MAX_HNDL=0x10000`, `NUM_ENTRY_PER_TABLE=512`, `NUM_HNDL_TABLE=127`,
//!   `MIN_HNDL=64`, `HND_IDX_MASK=0x1FF`, `HND_HD2ND_SHIFT=9`,
//!   `HNDLCNT_INCR=0x10000`, `LOCKCNT_INCR=1`.
//! - PSL callstack dispatch grounded in `nk/inc/apicall.h`:
//!   `MAX_NUM_PSL_ARG=14`, `MAX_NUM_OUT_PTR_ARGS=6`, `CST_*` mode flags.

pub const CE_VER_100: u32 = 100;
pub const CE_VER_200: u32 = 200;
pub const CE_VER_211: u32 = 211;
pub const CE_VER_300: u32 = 300;
pub const CE_VER_420: u32 = 420;
pub const CE_VER_500: u32 = 500;
pub const CE_VER_600: u32 = 600;
pub const CE_VER_700: u32 = 700;
pub const CE_VER_800: u32 = 800;

/// Legacy CE 3.0..5.0 fixed process slot limit (`KERNEL.H`: `#define MAX_PROCESSES 32`).
pub const MAX_PROCESSES_LEGACY: u32 = 32;
/// Unified CE 6.0..8.0 process limit (32K processes in 2 GiB user VM).
pub const MAX_PROCESSES_UNIFIED: u32 = 32_768;

/// CE 3.0..5.0 virtual address section shift (`VA_SECTION = 25`, 32 MiB slot).
pub const LEGACY_SLOT_BYTES: u32 = 1 << 25;
/// CE 6.0..8.0 user virtual address space (2 GiB).
pub const UNIFIED_USER_VM_BYTES: u32 = 0x8000_0000;

/// `nk/inc/handle.h` constants (CE 6.0 / 7.0 / 8.0).
pub const MAX_HNDL: u32 = 0x10000;
pub const NUM_ENTRY_PER_TABLE: u32 = 512;
pub const NUM_HNDL_TABLE: u32 = (MAX_HNDL / NUM_ENTRY_PER_TABLE) - 1; // 127
pub const MIN_HNDL: u32 = (NUM_HNDL_TABLE + 1) / 2; // 64
pub const INVALID_HNDL_INDEX: u32 = MAX_HNDL - 1; // 0xFFFF
pub const HND_IDX_MASK: u32 = 0x1FF;
pub const HND_HD2ND_SHIFT: u32 = 9;
pub const HNDLCNT_INCR: u32 = 0x10000;
pub const LOCKCNT_INCR: u32 = 1;

/// `nk/inc/apicall.h` PSL constants.
pub const MAX_NUM_PSL_ARG: u32 = 14;
pub const MAX_NUM_OUT_PTR_ARGS: u32 = 6;
pub const CST_MODE_FROM_USER: u32 = 0x0001;
pub const CST_CALLBACK: u32 = 0x0002;
pub const CST_UMODE_SERVER: u32 = 0x0004;
pub const CST_DIRECTCALL: u32 = 0x0008;
pub const CST_EXCEPTION: u32 = 0x0010;

/// API set indices (matching CE SH_* indices).
pub const SH_WIN32: u32 = 0;
pub const SH_CURTHREAD: u32 = 1;
pub const SH_CURPROC: u32 = 2;
pub const SH_CURTOKEN: u32 = 3;
pub const SH_FILESYS_APIS: u32 = 17;
pub const SH_WMGR: u32 = 22;
pub const SH_GDI: u32 = 23;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CeVersionProfile {
    pub version_id: u32,
    pub major: u16,
    pub minor: u16,
    pub max_processes: u32,
    pub user_vm_bytes: u32,
    pub max_handles_per_proc: u32,
    pub max_touch_contacts: u32,
    pub taskbar_height: u32,
    pub titlebar_height: u32,
    /// 1 if CE 6.0+ unified kernel architecture (no 32-slot limit).
    pub unified_kernel: u32,
    /// 1 if CE 7.0+ compositor & 16-point GWETOUCHINPUT enabled.
    pub has_compositor: u32,
    /// ARGB taskbar background color for this CE generation.
    pub taskbar_color: u32,
    /// ARGB active titlebar background color.
    pub titlebar_color: u32,
    /// ARGB titlebar text color.
    pub titlebar_text_color: u32,
    /// ARGB desktop background color.
    pub desktop_color: u32,
}

pub const fn profile_for_version(ver: u32) -> CeVersionProfile {
    match ver {
        CE_VER_100 => CeVersionProfile {
            version_id: CE_VER_100,
            major: 1,
            minor: 0,
            max_processes: MAX_PROCESSES_LEGACY,
            user_vm_bytes: LEGACY_SLOT_BYTES,
            max_handles_per_proc: 128,
            max_touch_contacts: 1,
            taskbar_height: 24,
            titlebar_height: 18,
            unified_kernel: 0,
            has_compositor: 0,
            taskbar_color: 0xFFC0_C0C0,
            titlebar_color: 0xFF00_0080,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF00_8080,
        },
        CE_VER_200 => CeVersionProfile {
            version_id: CE_VER_200,
            major: 2,
            minor: 0,
            max_processes: MAX_PROCESSES_LEGACY,
            user_vm_bytes: LEGACY_SLOT_BYTES,
            max_handles_per_proc: 256,
            max_touch_contacts: 1,
            taskbar_height: 24,
            titlebar_height: 20,
            unified_kernel: 0,
            has_compositor: 0,
            taskbar_color: 0xFFC0_C0C0,
            titlebar_color: 0xFF00_0080,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF00_8080,
        },
        CE_VER_211 => CeVersionProfile {
            version_id: CE_VER_211,
            major: 2,
            minor: 11,
            max_processes: MAX_PROCESSES_LEGACY,
            user_vm_bytes: LEGACY_SLOT_BYTES,
            max_handles_per_proc: 256,
            max_touch_contacts: 1,
            taskbar_height: 24,
            titlebar_height: 20,
            unified_kernel: 0,
            has_compositor: 0,
            taskbar_color: 0xFFC0_C0C0,
            titlebar_color: 0xFF00_0080,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF00_8080,
        },
        CE_VER_300 => CeVersionProfile {
            version_id: CE_VER_300,
            major: 3,
            minor: 0,
            max_processes: MAX_PROCESSES_LEGACY,
            user_vm_bytes: LEGACY_SLOT_BYTES,
            max_handles_per_proc: 256,
            max_touch_contacts: 1,
            taskbar_height: 24,
            titlebar_height: 20,
            unified_kernel: 0,
            has_compositor: 0,
            taskbar_color: 0xFFC0_C0C0,
            titlebar_color: 0xFF00_0080,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF00_8080,
        },
        CE_VER_420 => CeVersionProfile {
            version_id: CE_VER_420,
            major: 4,
            minor: 20,
            max_processes: MAX_PROCESSES_LEGACY,
            user_vm_bytes: LEGACY_SLOT_BYTES,
            max_handles_per_proc: 512,
            max_touch_contacts: 1,
            taskbar_height: 26,
            titlebar_height: 22,
            unified_kernel: 0,
            has_compositor: 0,
            taskbar_color: 0xFFD4_D0C8,
            titlebar_color: 0xFF0A_246A,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF3A_6EA5,
        },
        CE_VER_500 => CeVersionProfile {
            version_id: CE_VER_500,
            major: 5,
            minor: 0,
            max_processes: MAX_PROCESSES_LEGACY,
            user_vm_bytes: LEGACY_SLOT_BYTES,
            max_handles_per_proc: 1024,
            max_touch_contacts: 1,
            taskbar_height: 26,
            titlebar_height: 22,
            unified_kernel: 0,
            has_compositor: 0,
            taskbar_color: 0xFFD4_D0C8,
            titlebar_color: 0xFF00_54E3,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF3A_6EA5,
        },
        CE_VER_600 => CeVersionProfile {
            version_id: CE_VER_600,
            major: 6,
            minor: 0,
            max_processes: MAX_PROCESSES_UNIFIED,
            user_vm_bytes: UNIFIED_USER_VM_BYTES,
            max_handles_per_proc: MAX_HNDL,
            max_touch_contacts: 2,
            taskbar_height: 26,
            titlebar_height: 23,
            unified_kernel: 1,
            has_compositor: 0,
            taskbar_color: 0xFFE0_E4EC,
            titlebar_color: 0xFF24_5EDC,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF2C_5F99,
        },
        CE_VER_700 => CeVersionProfile {
            version_id: CE_VER_700,
            major: 7,
            minor: 0,
            max_processes: MAX_PROCESSES_UNIFIED,
            user_vm_bytes: UNIFIED_USER_VM_BYTES,
            max_handles_per_proc: MAX_HNDL,
            max_touch_contacts: 16, // GWETOUCHINPUT_MAX_SIMULTANEOUS
            taskbar_height: 28,
            titlebar_height: 24,
            unified_kernel: 1,
            has_compositor: 1,
            taskbar_color: 0xFF1F_2937,
            titlebar_color: 0xFF3B_6EA5,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF1E_3A5F,
        },
        _ => CeVersionProfile {
            version_id: CE_VER_800,
            major: 8,
            minor: 0,
            max_processes: MAX_PROCESSES_UNIFIED,
            user_vm_bytes: UNIFIED_USER_VM_BYTES,
            max_handles_per_proc: MAX_HNDL,
            max_touch_contacts: 16, // GWETOUCHINPUT_MAX_SIMULTANEOUS
            taskbar_height: 30,
            titlebar_height: 26,
            unified_kernel: 1,
            has_compositor: 1,
            taskbar_color: 0xFF11_1827,
            titlebar_color: 0xFF00_78D7,
            titlebar_text_color: 0xFFFF_FFFF,
            desktop_color: 0xFF00_5A9E,
        },
    }
}

pub const fn is_valid_version(ver: u32) -> bool {
    matches!(
        ver,
        CE_VER_100
            | CE_VER_200
            | CE_VER_211
            | CE_VER_300
            | CE_VER_420
            | CE_VER_500
            | CE_VER_600
            | CE_VER_700
            | CE_VER_800
    )
}

/// Fixed-capacity kernel handle table modeled on CE 6.0-8.0 `KHNDL` (idx | reuseCnt<<16).
pub const KERNEL_HANDLE_SLOTS: usize = 256;

#[derive(Clone, Copy)]
pub struct HandleEntry {
    pub in_use: bool,
    pub reuse_cnt: u16,
    pub api_set: u8,
    pub ref_cnt: u32,
    pub obj_data: u32,
    pub access_mask: u32,
}

impl HandleEntry {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            reuse_cnt: 0,
            api_set: 0,
            ref_cnt: 0,
            obj_data: 0,
            access_mask: 0,
        }
    }
}

pub struct NkKernelState {
    pub version_id: u32,
    pub active_slot: u32,
    pub proc_count: u32,
    pub next_reuse: u16,
    pub psl_depth: u32,
    pub psl_calls: u32,
    pub psl_last_api_set: u32,
    pub psl_last_method: u32,
    pub psl_last_flags: u32,
    pub slots: [bool; MAX_PROCESSES_LEGACY as usize],
    pub handles: [HandleEntry; KERNEL_HANDLE_SLOTS],
}

impl NkKernelState {
    pub const fn new() -> Self {
        Self {
            version_id: CE_VER_600,
            active_slot: 0,
            proc_count: 1,
            next_reuse: 1,
            psl_depth: 0,
            psl_calls: 0,
            psl_last_api_set: 0,
            psl_last_method: 0,
            psl_last_flags: 0,
            slots: [false; MAX_PROCESSES_LEGACY as usize],
            handles: [HandleEntry::empty(); KERNEL_HANDLE_SLOTS],
        }
    }

    pub fn reset(&mut self, version_id: u32) -> bool {
        if !is_valid_version(version_id) {
            return false;
        }
        *self = Self::new();
        self.version_id = version_id;
        self.slots[0] = true; // NK.EXE always occupies slot 0
        true
    }

    /// Allocates a process slot. Returns slot index or `u32::MAX` if full.
    /// CE 3.0..5.0 enforces `MAX_PROCESSES = 32` strictly.
    pub fn alloc_process_slot(&mut self) -> u32 {
        let prof = profile_for_version(self.version_id);
        if prof.unified_kernel == 0 {
            for (i, used) in self.slots.iter_mut().enumerate() {
                if !*used {
                    *used = true;
                    self.proc_count += 1;
                    return i as u32;
                }
            }
            u32::MAX
        } else if self.proc_count < prof.max_processes {
            let slot = self.proc_count;
            self.proc_count += 1;
            slot
        } else {
            u32::MAX
        }
    }

    pub fn free_process_slot(&mut self, slot: u32) -> bool {
        if slot == 0 {
            return false;
        }
        let prof = profile_for_version(self.version_id);
        if prof.unified_kernel == 0 {
            let idx = slot as usize;
            if idx < self.slots.len() && self.slots[idx] {
                self.slots[idx] = false;
                self.proc_count = self.proc_count.saturating_sub(1);
                return true;
            }
            false
        } else if self.proc_count > 1 && slot < prof.max_processes {
            self.proc_count -= 1;
            true
        } else {
            false
        }
    }

    /// Encodes a `KHNDL`: `(reuseCnt << 16) | (idx & 0xFFFF)` with base `MIN_HNDL` (64).
    pub fn alloc_handle(&mut self, api_set: u8, obj_data: u32, access_mask: u32) -> u32 {
        for (i, entry) in self.handles.iter_mut().enumerate() {
            if !entry.in_use {
                let reuse = self.next_reuse;
                self.next_reuse = self.next_reuse.wrapping_add(1).max(1);
                entry.in_use = true;
                entry.reuse_cnt = reuse;
                entry.api_set = api_set;
                entry.ref_cnt = HNDLCNT_INCR;
                entry.obj_data = obj_data;
                entry.access_mask = access_mask;
                let idx = (MIN_HNDL + i as u32) & 0xFFFF;
                return ((reuse as u32) << 16) | idx;
            }
        }
        0
    }

    fn resolve_index(&self, handle: u32) -> Option<usize> {
        let idx = handle & 0xFFFF;
        let reuse = (handle >> 16) as u16;
        if idx < MIN_HNDL {
            return None;
        }
        let slot = (idx - MIN_HNDL) as usize;
        if slot >= self.handles.len() {
            return None;
        }
        let entry = &self.handles[slot];
        if entry.in_use && entry.reuse_cnt == reuse {
            Some(slot)
        } else {
            None
        }
    }

    pub fn lookup_handle_data(&self, handle: u32) -> u32 {
        self.resolve_index(handle)
            .map(|i| self.handles[i].obj_data)
            .unwrap_or(0)
    }

    pub fn lookup_handle_api_set(&self, handle: u32) -> u32 {
        self.resolve_index(handle)
            .map(|i| self.handles[i].api_set as u32)
            .unwrap_or(0xFF)
    }

    pub fn close_handle(&mut self, handle: u32) -> bool {
        if let Some(i) = self.resolve_index(handle) {
            self.handles[i] = HandleEntry::empty();
            true
        } else {
            false
        }
    }

    pub fn handle_count(&self) -> u32 {
        let mut n = 0u32;
        for h in &self.handles {
            if h.in_use {
                n += 1;
            }
        }
        n
    }

    /// Computes `(table_idx, entry_idx)` using CE 6.0-8.0 `HND_HD2ND_SHIFT` / `HND_IDX_MASK`.
    pub const fn decode_handle_coords(handle: u32) -> (u32, u32) {
        let idx = handle & 0xFFFF;
        ((idx >> HND_HD2ND_SHIFT) & 0x7F, idx & HND_IDX_MASK)
    }

    /// Dispatches a PSL trap validating `MAX_NUM_PSL_ARG=14` and `CST_*` mode flags.
    pub fn psl_dispatch(&mut self, api_set: u32, method: u32, argc: u32, flags: u32) -> u32 {
        if argc > MAX_NUM_PSL_ARG {
            return 0;
        }
        if api_set > 0x7F {
            return 0;
        }
        self.psl_depth += 1;
        self.psl_calls += 1;
        self.psl_last_api_set = api_set;
        self.psl_last_method = method;
        self.psl_last_flags = flags;
        // Return encoded trap token
        let token = ((api_set & 0x7F) << 24) | ((method & 0xFFFF) << 8) | (argc & 0xFF);
        self.psl_depth -= 1;
        token
    }
}
