//! Windows 2000 shell and administrative helpers (`mmc`, `eventvwr`, `regedt32`, `taskmgr`, `winmsd`).
//! Grounded in:
//! - `/home/dev/src/win2k/private/shell/applets/taskmgr/perfpage.cpp`
//! - `/home/dev/src/win2k/private/eventlog/server/elfdef.h`

use crate::kernel::{ELF_RECORD_SIGNATURE, NT_BUILD_NUMBER, NT_MAJOR_VERSION, NT_MINOR_VERSION};

pub const TASKMGR_HISTORY_LEN: usize = 60;

// Registry root hive handles (Win32 constants).
pub const HKEY_CLASSES_ROOT: u32 = 0x8000_0000;
pub const HKEY_CURRENT_USER: u32 = 0x8000_0001;
pub const HKEY_LOCAL_MACHINE: u32 = 0x8000_0002;
pub const HKEY_USERS: u32 = 0x8000_0003;
pub const HKEY_CURRENT_CONFIG: u32 = 0x8000_0005;

// EventLog event types.
pub const EVENTLOG_ERROR_TYPE: u16 = 0x0001;
pub const EVENTLOG_WARNING_TYPE: u16 = 0x0002;
pub const EVENTLOG_INFORMATION_TYPE: u16 = 0x0004;
pub const EVENTLOG_AUDIT_SUCCESS: u16 = 0x0008;
pub const EVENTLOG_AUDIT_FAILURE: u16 = 0x0010;

// MMC built-in snap-in IDs.
pub const MMC_SNAPIN_EVENTVWR: u32 = 1;
pub const MMC_SNAPIN_DEVMGMT: u32 = 2;
pub const MMC_SNAPIN_SERVICES: u32 = 3;
pub const MMC_SNAPIN_DISKMGMT: u32 = 4;
pub const MMC_SNAPIN_COMPMGMT: u32 = 5;
pub const MMC_SNAPIN_SECPOL: u32 = 6;

pub struct TaskmgrPerf {
    prev_idle: u64,
    prev_total: u64,
    history: [u8; TASKMGR_HISTORY_LEN],
    head: usize,
    samples: usize,
    last_cpu_pct: u8,
}

impl TaskmgrPerf {
    pub const fn new() -> Self {
        Self {
            prev_idle: 0,
            prev_total: 0,
            history: [0; TASKMGR_HISTORY_LEN],
            head: 0,
            samples: 0,
            last_cpu_pct: 0,
        }
    }

    pub fn reset(&mut self) {
        self.prev_idle = 0;
        self.prev_total = 0;
        self.history = [0; TASKMGR_HISTORY_LEN];
        self.head = 0;
        self.samples = 0;
        self.last_cpu_pct = 0;
    }

    /// Updates CPU usage percentage from cumulative idle/kernel/user tick counters
    /// matching `perfpage.cpp` delta math.
    pub fn sample_cpu(&mut self, idle: u64, kernel: u64, user: u64) -> u8 {
        let total = kernel.saturating_add(user);
        let pct = if self.samples == 0 || total <= self.prev_total {
            0
        } else {
            let d_total = total - self.prev_total;
            let d_idle = idle.saturating_sub(self.prev_idle).min(d_total);
            (((d_total - d_idle) * 100) / d_total).min(100) as u8
        };
        self.prev_idle = idle;
        self.prev_total = total;
        self.last_cpu_pct = pct;
        self.history[self.head] = pct;
        self.head = (self.head + 1) % TASKMGR_HISTORY_LEN;
        if self.samples < TASKMGR_HISTORY_LEN {
            self.samples += 1;
        }
        pct
    }

    pub fn last_cpu_pct(&self) -> u8 {
        self.last_cpu_pct
    }

    pub fn copy_history(&self, out: &mut [u8]) -> usize {
        let n = self.samples.min(out.len());
        let start = if self.samples < TASKMGR_HISTORY_LEN {
            0
        } else {
            self.head
        };
        for i in 0..n {
            out[i] = self.history[(start + i) % TASKMGR_HISTORY_LEN];
        }
        n
    }
}

#[inline]
fn eq_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        let ca = if a[i] >= b'A' && a[i] <= b'Z' { a[i] + 32 } else { a[i] };
        let cb = if b[i] >= b'A' && b[i] <= b'Z' { b[i] + 32 } else { b[i] };
        if ca != cb {
            return false;
        }
    }
    true
}

/// Resolves an MMC console filename (e.g. `eventvwr.msc`) to a built-in snap-in ID.
pub fn mmc_resolve_snapin(name: &[u8]) -> u32 {
    if eq_ci(name, b"eventvwr.msc") {
        MMC_SNAPIN_EVENTVWR
    } else if eq_ci(name, b"devmgmt.msc") {
        MMC_SNAPIN_DEVMGMT
    } else if eq_ci(name, b"services.msc") {
        MMC_SNAPIN_SERVICES
    } else if eq_ci(name, b"diskmgmt.msc") {
        MMC_SNAPIN_DISKMGMT
    } else if eq_ci(name, b"compmgmt.msc") {
        MMC_SNAPIN_COMPMGMT
    } else if eq_ci(name, b"secpol.msc") {
        MMC_SNAPIN_SECPOL
    } else {
        0
    }
}

/// Classifies a registry root hive prefix (`HKLM`, `HKEY_LOCAL_MACHINE`, etc.).
/// Returns the Win32 root handle, or 0 if unrecognized.
pub fn regedt32_classify_root(path: &[u8]) -> u32 {
    let root_end = path
        .iter()
        .position(|&b| b == b'\\' || b == b'/')
        .unwrap_or(path.len());
    let root = &path[..root_end];
    if eq_ci(root, b"HKLM") || eq_ci(root, b"HKEY_LOCAL_MACHINE") {
        HKEY_LOCAL_MACHINE
    } else if eq_ci(root, b"HKCU") || eq_ci(root, b"HKEY_CURRENT_USER") {
        HKEY_CURRENT_USER
    } else if eq_ci(root, b"HKCR") || eq_ci(root, b"HKEY_CLASSES_ROOT") {
        HKEY_CLASSES_ROOT
    } else if eq_ci(root, b"HKU") || eq_ci(root, b"HKEY_USERS") {
        HKEY_USERS
    } else if eq_ci(root, b"HKCC") || eq_ci(root, b"HKEY_CURRENT_CONFIG") {
        HKEY_CURRENT_CONFIG
    } else {
        0
    }
}

/// Parses a Windows 2000 EventLog record header (`EVENTLOGRECORD`) validating `ELF_RECORD_SIGNATURE`.
/// Returns `(record_len, event_id, event_type)` packed as `(len > 0)`.
/// Writes `[length, record_number, time_generated, event_id, event_type]` into `out`.
pub fn eventvwr_parse_record(data: &[u8], out: &mut [u32; 5]) -> bool {
    if data.len() < 56 {
        return false;
    }
    let len = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    let sig = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    if sig != ELF_RECORD_SIGNATURE || len < 56 || (len as usize) > data.len() {
        return false;
    }
    let rec_num = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);
    let time_gen = u32::from_le_bytes([data[12], data[13], data[14], data[15]]);
    let event_id = u32::from_le_bytes([data[20], data[21], data[22], data[23]]);
    let event_type = u16::from_le_bytes([data[24], data[25]]) as u32;
    *out = [len, rec_num, time_gen, event_id, event_type];
    true
}

/// Formats a compact `winmsd` NT 5.0.2195 system summary string into `out`.
pub fn winmsd_format_summary(mem_mb: u32, cpu_count: u32, out: &mut [u8]) -> usize {
    let prefix = b"Windows 2000 NT ";
    let mut pos = 0usize;
    let mut push_bytes = |s: &[u8]| {
        for &b in s {
            if pos < out.len() {
                out[pos] = b;
                pos += 1;
            }
        }
    };
    let mut buf = [0u8; 16];
    push_bytes(prefix);
    push_bytes(fmt_u32(NT_MAJOR_VERSION, &mut buf));
    push_bytes(b".");
    push_bytes(fmt_u32(NT_MINOR_VERSION, &mut buf));
    push_bytes(b".");
    push_bytes(fmt_u32(NT_BUILD_NUMBER, &mut buf));
    push_bytes(b" CPUs=");
    push_bytes(fmt_u32(cpu_count, &mut buf));
    push_bytes(b" RAM=");
    push_bytes(fmt_u32(mem_mb, &mut buf));
    push_bytes(b"MB");
    pos
}

fn fmt_u32(mut v: u32, buf: &mut [u8; 16]) -> &[u8] {
    if v == 0 {
        buf[0] = b'0';
        return &buf[..1];
    }
    let mut i = buf.len();
    while v > 0 && i > 0 {
        i -= 1;
        buf[i] = b'0' + (v % 10) as u8;
        v /= 10;
    }
    &buf[i..]
}
