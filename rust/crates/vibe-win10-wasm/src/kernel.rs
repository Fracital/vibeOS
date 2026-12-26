//! NT10 Executive, RTL, PnP pool tags, WNF, and Silo/Container helpers
//! grounded in Windows 10 Shared Source Kit (`10_1_14354_1000`):
//! - `minkernel/ntos/io/pnpmgr/pooltags.h`
//! - `drivers/spb/miniport/hidi2c/internal.h`

pub const WIN10_MAJOR_VERSION: u32 = 10;
pub const WIN10_MINOR_VERSION: u32 = 0;
pub const WIN10_BUILD_NUMBER: u32 = 14354;
pub const WIN10_UBR: u32 = 1000;

/// Packed version word: `(major << 24) | (minor << 16) | build`.
pub const fn version_packed() -> u32 {
    (WIN10_MAJOR_VERSION << 24) | (WIN10_MINOR_VERSION << 16) | WIN10_BUILD_NUMBER
}

/// Real pool tags from `minkernel/ntos/io/pnpmgr/pooltags.h` and `hidi2c/internal.h`.
/// Stored as little-endian 4-byte ASCII matching Windows kernel multi-char literals.
pub const PNP_POOLTAG_REBALANCE_REQUEST_TABLE: u32 = u32::from_le_bytes(*b"Pnp0");
pub const PNP_POOLTAG_DEVICE_COMPLETION_REQUEST: u32 = u32::from_le_bytes(*b"Pnp1");
pub const PNP_POOLTAG_DEVICE_ACTION_REQUEST: u32 = u32::from_le_bytes(*b"Pnp2");
pub const PNP_POOLTAG_HWPROFILE: u32 = u32::from_le_bytes(*b"Pnp3");
pub const PNP_POOLTAG_CMAPI: u32 = u32::from_le_bytes(*b"Pnp4");
pub const PNP_POOLTAG_ASSIGN_RESOURCES_CONTEXT: u32 = u32::from_le_bytes(*b"Pnp5");
pub const PNP_POOLTAG_RESOURCE_REQUEST: u32 = u32::from_le_bytes(*b"Pnp6");
pub const PNP_POOLTAG_DEFERRED_NOTIFY: u32 = u32::from_le_bytes(*b"Pnp7");
pub const PNP_POOLTAG_ASYNC_TDC_NOTIFY: u32 = u32::from_le_bytes(*b"Pnp8");
pub const PNP_POOLTAG_HW_PROFILE_NOTIFY: u32 = u32::from_le_bytes(*b"Pnp9");
pub const PNP_POOLTAG_PNPRTL_OPERATIONS: u32 = u32::from_le_bytes(*b"PnpA");
pub const PNP_POOLTAG_PENDING_OPERATIONS: u32 = u32::from_le_bytes(*b"PnpB");
pub const PNP_POOLTAG_TARGET_DEVICE_NOTIFY: u32 = u32::from_le_bytes(*b"PnpC");
pub const PNP_POOLTAG_DEVICE_CLASS_NOTIFY: u32 = u32::from_le_bytes(*b"PnpD");
pub const PNP_POOLTAG_RESET_REMOVAL: u32 = u32::from_le_bytes(*b"PnpE");
pub const HIDI2C_POOL_TAG: u32 = u32::from_le_bytes(*b"HidI");

pub fn pnp_pooltag(index: u32) -> u32 {
    match index {
        0 => PNP_POOLTAG_REBALANCE_REQUEST_TABLE,
        1 => PNP_POOLTAG_DEVICE_COMPLETION_REQUEST,
        2 => PNP_POOLTAG_DEVICE_ACTION_REQUEST,
        3 => PNP_POOLTAG_HWPROFILE,
        4 => PNP_POOLTAG_CMAPI,
        5 => PNP_POOLTAG_ASSIGN_RESOURCES_CONTEXT,
        6 => PNP_POOLTAG_RESOURCE_REQUEST,
        7 => PNP_POOLTAG_DEFERRED_NOTIFY,
        8 => PNP_POOLTAG_ASYNC_TDC_NOTIFY,
        9 => PNP_POOLTAG_HW_PROFILE_NOTIFY,
        10 => PNP_POOLTAG_PNPRTL_OPERATIONS,
        11 => PNP_POOLTAG_PENDING_OPERATIONS,
        12 => PNP_POOLTAG_TARGET_DEVICE_NOTIFY,
        13 => PNP_POOLTAG_DEVICE_CLASS_NOTIFY,
        14 => PNP_POOLTAG_RESET_REMOVAL,
        15 => HIDI2C_POOL_TAG,
        _ => 0,
    }
}

/// WNF (Windows Notification Facility) internal state name XOR key (Windows 10 RS1).
pub const WNF_STATE_KEY: u64 = 0x41C6_4E6D_A3BC_0074;
pub const WNF_SLOTS: usize = 32;
pub const WNF_MAX_DATA: usize = 64;

#[derive(Copy, Clone)]
pub struct WnfEntry {
    pub active: bool,
    pub state_name: u64,
    pub change_stamp: u32,
    pub data_len: u16,
    pub data: [u8; WNF_MAX_DATA],
}

impl WnfEntry {
    pub const fn empty() -> Self {
        Self {
            active: false,
            state_name: 0,
            change_stamp: 0,
            data_len: 0,
            data: [0; WNF_MAX_DATA],
        }
    }
}

pub struct WnfStore {
    entries: [WnfEntry; WNF_SLOTS],
}

impl WnfStore {
    pub const fn new() -> Self {
        Self {
            entries: [WnfEntry::empty(); WNF_SLOTS],
        }
    }

    pub fn reset(&mut self) {
        self.entries = [WnfEntry::empty(); WNF_SLOTS];
    }

    /// Pack a WNF_STATE_NAME word and XOR with `WNF_STATE_KEY`.
    /// Layout: version (4b) | lifetime (2b) | data_scope (4b) | permanent (1b) | sequence (53b).
    pub const fn pack_state_name(
        version: u32,
        lifetime: u32,
        data_scope: u32,
        permanent: u32,
        sequence: u64,
    ) -> u64 {
        let raw = ((version as u64) & 0xF)
            | (((lifetime as u64) & 0x3) << 4)
            | (((data_scope as u64) & 0xF) << 6)
            | (((permanent as u64) & 0x1) << 10)
            | ((sequence & 0x001F_FFFF_FFFF_FFFF) << 11);
        raw ^ WNF_STATE_KEY
    }

    pub const fn unpack_lifetime(state_name: u64) -> u32 {
        (((state_name ^ WNF_STATE_KEY) >> 4) & 0x3) as u32
    }

    pub const fn unpack_data_scope(state_name: u64) -> u32 {
        (((state_name ^ WNF_STATE_KEY) >> 6) & 0xF) as u32
    }

    pub fn publish(&mut self, state_name: u64, payload: &[u8]) -> u32 {
        let n = if payload.len() > WNF_MAX_DATA {
            WNF_MAX_DATA
        } else {
            payload.len()
        };
        let mut free_idx: Option<usize> = None;
        for (i, entry) in self.entries.iter_mut().enumerate() {
            if entry.active && entry.state_name == state_name {
                entry.change_stamp = entry.change_stamp.wrapping_add(1);
                entry.data_len = n as u16;
                entry.data[..n].copy_from_slice(&payload[..n]);
                return entry.change_stamp;
            }
            if !entry.active && free_idx.is_none() {
                free_idx = Some(i);
            }
        }
        if let Some(i) = free_idx {
            let entry = &mut self.entries[i];
            entry.active = true;
            entry.state_name = state_name;
            entry.change_stamp = 1;
            entry.data_len = n as u16;
            entry.data[..n].copy_from_slice(&payload[..n]);
            return entry.change_stamp;
        }
        0
    }

    pub fn query(&self, state_name: u64, out: &mut [u8]) -> (u32, usize) {
        for entry in self.entries.iter() {
            if entry.active && entry.state_name == state_name {
                let n = (entry.data_len as usize).min(out.len());
                out[..n].copy_from_slice(&entry.data[..n]);
                return (entry.change_stamp, n);
            }
        }
        (0, 0)
    }

    pub fn active_count(&self) -> u32 {
        let mut count = 0u32;
        for entry in self.entries.iter() {
            if entry.active {
                count += 1;
            }
        }
        count
    }
}

/// Lightweight NT10 Silo / Container table (Job Object Silo flags).
pub const MAX_SILOS: usize = 16;
pub const SILO_FLAG_SERVER: u32 = 0x01;
pub const SILO_FLAG_APPLICATION: u32 = 0x02;
pub const SILO_FLAG_ACTIVE: u32 = 0x80;

#[derive(Copy, Clone)]
pub struct SiloEntry {
    pub active: bool,
    pub parent_id: u16,
    pub flags: u32,
    pub ref_count: u32,
}

impl SiloEntry {
    pub const fn empty() -> Self {
        Self {
            active: false,
            parent_id: 0,
            flags: 0,
            ref_count: 0,
        }
    }
}

pub struct SiloTable {
    slots: [SiloEntry; MAX_SILOS],
}

impl SiloTable {
    pub const fn new() -> Self {
        Self {
            slots: [SiloEntry::empty(); MAX_SILOS],
        }
    }

    pub fn reset(&mut self) {
        self.slots = [SiloEntry::empty(); MAX_SILOS];
        // Slot 0 is always the host silo.
        self.slots[0] = SiloEntry {
            active: true,
            parent_id: 0,
            flags: SILO_FLAG_ACTIVE,
            ref_count: 1,
        };
    }

    /// Create a child silo under `parent_id`. Returns silo id (1..15) or 0 on failure.
    pub fn create(&mut self, parent_id: u32, flags: u32) -> u32 {
        if !self.slots[0].active {
            self.reset();
        }
        let pid = parent_id as usize;
        if pid >= MAX_SILOS || !self.slots[pid].active {
            return 0;
        }
        for i in 1..MAX_SILOS {
            if !self.slots[i].active {
                self.slots[i] = SiloEntry {
                    active: true,
                    parent_id: pid as u16,
                    flags: (flags & (SILO_FLAG_SERVER | SILO_FLAG_APPLICATION)) | SILO_FLAG_ACTIVE,
                    ref_count: 1,
                };
                return i as u32;
            }
        }
        0
    }

    pub fn enter(&mut self, silo_id: u32) -> u32 {
        let id = silo_id as usize;
        if id >= MAX_SILOS || !self.slots[id].active {
            return 0;
        }
        self.slots[id].ref_count = self.slots[id].ref_count.saturating_add(1);
        self.slots[id].ref_count
    }

    pub fn destroy(&mut self, silo_id: u32) -> u32 {
        let id = silo_id as usize;
        if id == 0 || id >= MAX_SILOS || !self.slots[id].active {
            return 0;
        }
        self.slots[id] = SiloEntry::empty();
        1
    }

    pub fn flags(&self, silo_id: u32) -> u32 {
        let id = silo_id as usize;
        if id >= MAX_SILOS || !self.slots[id].active {
            return 0;
        }
        self.slots[id].flags
    }
}

/// FNV-1a 32-bit hash over UTF-8 bytes (case-insensitive ASCII).
pub fn rtl_hash_ci(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &b in bytes {
        let lo = if b.is_ascii_uppercase() { b + 32 } else { b };
        h ^= lo as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// Case-insensitive ASCII byte comparison returning -1, 0, or 1.
pub fn rtl_compare_ci(a: &[u8], b: &[u8]) -> i32 {
    let n = a.len().min(b.len());
    for i in 0..n {
        let ca = if a[i].is_ascii_uppercase() { a[i] + 32 } else { a[i] };
        let cb = if b[i].is_ascii_uppercase() { b[i] + 32 } else { b[i] };
        if ca < cb {
            return -1;
        }
        if ca > cb {
            return 1;
        }
    }
    if a.len() < b.len() {
        -1
    } else if a.len() > b.len() {
        1
    } else {
        0
    }
}

/// Map common NTSTATUS codes to Win32 error codes (`RtlNtStatusToDosError`).
pub const fn rtl_ntstatus_to_win32(status: u32) -> u32 {
    match status {
        0x0000_0000 => 0,     // STATUS_SUCCESS -> ERROR_SUCCESS
        0x0000_0103 => 259,   // STATUS_PENDING -> ERROR_NO_MORE_ITEMS / WAIT
        0xC000_0001 => 31,    // STATUS_UNSUCCESSFUL -> ERROR_GEN_FAILURE
        0xC000_0002 => 1,     // STATUS_NOT_IMPLEMENTED -> ERROR_INVALID_FUNCTION
        0xC000_0005 => 998,   // STATUS_ACCESS_VIOLATION -> ERROR_NOACCESS
        0xC000_0008 => 6,     // STATUS_INVALID_HANDLE -> ERROR_INVALID_HANDLE
        0xC000_000D => 87,    // STATUS_INVALID_PARAMETER -> ERROR_INVALID_PARAMETER
        0xC000_000F => 2,     // STATUS_NO_SUCH_FILE -> ERROR_FILE_NOT_FOUND
        0xC000_0010 => 1,     // STATUS_INVALID_DEVICE_REQUEST -> ERROR_INVALID_FUNCTION
        0xC000_0011 => 38,    // STATUS_END_OF_FILE -> ERROR_HANDLE_EOF
        0xC000_0017 => 8,     // STATUS_NO_MEMORY -> ERROR_NOT_ENOUGH_MEMORY
        0xC000_0022 => 5,     // STATUS_ACCESS_DENIED -> ERROR_ACCESS_DENIED
        0xC000_0023 => 122,   // STATUS_BUFFER_TOO_SMALL -> ERROR_INSUFFICIENT_BUFFER
        0xC000_0034 => 2,     // STATUS_OBJECT_NAME_NOT_FOUND -> ERROR_FILE_NOT_FOUND
        0xC000_0035 => 183,   // STATUS_OBJECT_NAME_COLLISION -> ERROR_ALREADY_EXISTS
        0xC000_003A => 3,     // STATUS_OBJECT_PATH_NOT_FOUND -> ERROR_PATH_NOT_FOUND
        0xC000_0043 => 32,    // STATUS_SHARING_VIOLATION -> ERROR_SHARING_VIOLATION
        0xC000_009A => 1450,  // STATUS_INSUFFICIENT_RESOURCES -> ERROR_NO_SYSTEM_RESOURCES
        0xC000_00BB => 50,    // STATUS_NOT_SUPPORTED -> ERROR_NOT_SUPPORTED
        0xC000_0120 => 995,   // STATUS_CANCELLED -> ERROR_OPERATION_ABORTED
        _ => 317,             // ERROR_MR_MID_NOT_FOUND
    }
}
