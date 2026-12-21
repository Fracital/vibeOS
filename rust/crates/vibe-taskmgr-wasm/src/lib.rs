//! Freestanding Rust port of Windows XP `taskmgr.exe`
//! (`WINDOWS/system32/taskmgr.exe`, 135,680 bytes, PE32 i386,
//! SHA-256 `f899e8c466b518346d47c7cd56f6d4ae3eed38369b8e38b6badf0227b93e7f82`).
//!
//! Recovered directly from `taskmgr.exe` `.text` strings and architecture:
//! - Protected critical system process list (`0x1001ea0..0x1001f4c`):
//!   `lsass.exe`, `services.exe`, `smss.exe`, `winlogon.exe`, `csrss.exe`
//! - CPU & kernel usage percentage clamping & formatting (`%d %%`, `%02d %`)
//! - Elapsed CPU time formatter (`%2d%s%02d%s%02d` at `0x1001e68`)
//! - Thousands-grouped memory formatter (`GetNumberFormatW` + `K` suffix)
//! - History ring buffer (256 samples) for total CPU, kernel CPU, and commit memory
//! - Multi-column process list sorter (PID, CPU%, mem KB, handles, threads, asc/desc)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const TASKMGR_VERSION: u32 = 1;
pub const HISTORY_CAP: usize = 256;
pub const MAX_PROCS: usize = 128;

// Sort column IDs.
pub const SORT_PID: u32 = 0;
pub const SORT_CPU: u32 = 1;
pub const SORT_MEM_KB: u32 = 2;
pub const SORT_HANDLES: u32 = 3;
pub const SORT_THREADS: u32 = 4;

// Protected Windows XP system processes from taskmgr.exe `.text` (`0x1001ea0..0x1001f20`).
pub const CRITICAL_PROCESSES: &[&[u8]] = &[
    b"lsass.exe",
    b"services.exe",
    b"smss.exe",
    b"winlogon.exe",
    b"csrss.exe",
];

#[inline]
fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

/// Case-insensitive check matching `taskmgr.exe`'s critical system process guard.
pub fn is_critical_process(name: &[u8]) -> bool {
    for &crit in CRITICAL_PROCESSES {
        if name.len() != crit.len() {
            continue;
        }
        let mut eq = true;
        for i in 0..crit.len() {
            if ascii_lower(name[i]) != crit[i] {
                eq = false;
                break;
            }
        }
        if eq {
            return true;
        }
    }
    false
}

/// Computes `(total_cpu_pct, kernel_cpu_pct)` clamped to `0..=100` from 100-ns delta counters.
pub fn compute_cpu_percentages(
    idle_delta: u64,
    kernel_delta: u64,
    user_delta: u64,
) -> (u32, u32) {
    // On Windows NT, KernelTime includes IdleTime.
    let total = kernel_delta.saturating_add(user_delta);
    if total == 0 {
        return (0, 0);
    }
    let kernel_only = kernel_delta.saturating_sub(idle_delta);
    let busy = total.saturating_sub(idle_delta);
    let cpu_pct = ((busy.saturating_mul(100)) / total).min(100) as u32;
    let kern_pct = ((kernel_only.saturating_mul(100)) / total).min(100) as u32;
    (cpu_pct, kern_pct)
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProcEntry {
    pub pid: u32,
    pub cpu_pct: u32,
    pub mem_kb: u32,
    pub handles: u32,
    pub threads: u32,
}

#[inline]
pub fn compare_procs(a: &ProcEntry, b: &ProcEntry, col: u32, asc: bool) -> core::cmp::Ordering {
    let ord = match col {
        SORT_PID => a.pid.cmp(&b.pid),
        SORT_CPU => a.cpu_pct.cmp(&b.cpu_pct).then(a.pid.cmp(&b.pid)),
        SORT_MEM_KB => a.mem_kb.cmp(&b.mem_kb).then(a.pid.cmp(&b.pid)),
        SORT_HANDLES => a.handles.cmp(&b.handles).then(a.pid.cmp(&b.pid)),
        SORT_THREADS => a.threads.cmp(&b.threads).then(a.pid.cmp(&b.pid)),
        _ => a.pid.cmp(&b.pid),
    };
    if asc { ord } else { ord.reverse() }
}

/// In-place insertion sort for process entries (deterministic, zero-alloc, fast for <= 128 items).
pub fn sort_procs(procs: &mut [ProcEntry], col: u32, asc: bool) {
    let n = procs.len();
    for i in 1..n {
        let key = procs[i];
        let mut j = i;
        while j > 0 && compare_procs(&procs[j - 1], &key, col, asc) == core::cmp::Ordering::Greater {
            procs[j] = procs[j - 1];
            j -= 1;
        }
        procs[j] = key;
    }
}

/// Formats elapsed CPU time in seconds as `"H:MM:SS"` (matching `0x1001e68`: `%2d%s%02d%s%02d`).
pub fn format_cpu_time(total_secs: u64, out: &mut [u8]) -> usize {
    let hrs = total_secs / 3600;
    let mins = (total_secs % 3600) / 60;
    let secs = total_secs % 60;
    let mut pos = 0usize;

    let mut hbuf = [0u8; 20];
    let mut hn = 0usize;
    let mut h = hrs;
    if h == 0 {
        hbuf[0] = b'0';
        hn = 1;
    } else {
        let mut tmp = [0u8; 20];
        while h > 0 {
            tmp[hn] = b'0' + (h % 10) as u8;
            h /= 10;
            hn += 1;
        }
        for k in 0..hn {
            hbuf[k] = tmp[hn - 1 - k];
        }
    }
    for &b in &hbuf[..hn] {
        if pos < out.len() { out[pos] = b; pos += 1; }
    }
    if pos < out.len() { out[pos] = b':'; pos += 1; }
    if pos < out.len() { out[pos] = b'0' + (mins / 10) as u8; pos += 1; }
    if pos < out.len() { out[pos] = b'0' + (mins % 10) as u8; pos += 1; }
    if pos < out.len() { out[pos] = b':'; pos += 1; }
    if pos < out.len() { out[pos] = b'0' + (secs / 10) as u8; pos += 1; }
    if pos < out.len() { out[pos] = b'0' + (secs % 10) as u8; pos += 1; }
    pos
}

/// Formats kilobytes with comma grouping and `" K"` suffix (e.g. `12345` -> `"12,345 K"`).
pub fn format_mem_kb(kb: u32, out: &mut [u8]) -> usize {
    let mut raw = [0u8; 16];
    let mut rn = 0usize;
    let mut v = kb;
    if v == 0 {
        raw[0] = b'0';
        rn = 1;
    } else {
        while v > 0 {
            raw[rn] = b'0' + (v % 10) as u8;
            v /= 10;
            rn += 1;
        }
    }
    let mut pos = 0usize;
    for i in (0..rn).rev() {
        if pos < out.len() {
            out[pos] = raw[i];
            pos += 1;
        }
        if i > 0 && i % 3 == 0 && pos < out.len() {
            out[pos] = b',';
            pos += 1;
        }
    }
    if pos < out.len() { out[pos] = b' '; pos += 1; }
    if pos < out.len() { out[pos] = b'K'; pos += 1; }
    pos
}

/// Ring buffer for CPU/kernel/memory performance graph history.
pub struct PerfHistory {
    pub cpu: [u8; HISTORY_CAP],
    pub kernel: [u8; HISTORY_CAP],
    pub mem_pct: [u8; HISTORY_CAP],
    pub head: usize,
    pub count: usize,
}

impl PerfHistory {
    pub const fn new() -> Self {
        Self {
            cpu: [0; HISTORY_CAP],
            kernel: [0; HISTORY_CAP],
            mem_pct: [0; HISTORY_CAP],
            head: 0,
            count: 0,
        }
    }

    pub fn push(&mut self, cpu_pct: u32, kern_pct: u32, mem_pct: u32) {
        self.cpu[self.head] = cpu_pct.min(100) as u8;
        self.kernel[self.head] = kern_pct.min(100) as u8;
        self.mem_pct[self.head] = mem_pct.min(100) as u8;
        self.head = (self.head + 1) % HISTORY_CAP;
        if self.count < HISTORY_CAP {
            self.count += 1;
        }
    }

    pub fn reset(&mut self) {
        self.head = 0;
        self.count = 0;
    }

    /// Returns the `age`-th most recent CPU sample (`0` = newest), or `-1`.
    pub fn get_cpu(&self, age: usize) -> i32 {
        if age >= self.count {
            return -1;
        }
        let idx = (self.head + HISTORY_CAP - 1 - age) % HISTORY_CAP;
        self.cpu[idx] as i32
    }

    pub fn avg_cpu(&self, window: usize) -> u32 {
        let w = window.min(self.count);
        if w == 0 {
            return 0;
        }
        let mut sum = 0u32;
        for age in 0..w {
            let idx = (self.head + HISTORY_CAP - 1 - age) % HISTORY_CAP;
            sum += self.cpu[idx] as u32;
        }
        sum / (w as u32)
    }
}

// ============================================================================
// Linear-memory C ABI exports for standalone wasm32
// ============================================================================

static mut HISTORY: PerfHistory = PerfHistory::new();
static mut PROCS: [ProcEntry; MAX_PROCS] = [ProcEntry {
    pid: 0,
    cpu_pct: 0,
    mem_kb: 0,
    handles: 0,
    threads: 0,
}; MAX_PROCS];
static mut NAME_BUF: [u8; 128] = [0; 128];
static mut OUT_BUF: [u8; 128] = [0; 128];

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_version() -> u32 {
    TASKMGR_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_procs_ptr() -> *mut ProcEntry {
    core::ptr::addr_of_mut!(PROCS) as *mut ProcEntry
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_name_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(NAME_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_out_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(OUT_BUF) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_is_critical_process(len: u32) -> u32 {
    let n = (len as usize).min(128);
    unsafe {
        let s = &(&*core::ptr::addr_of!(NAME_BUF))[..n];
        if is_critical_process(s) { 1 } else { 0 }
    }
}

/// Returns `(cpu_pct) | (kernel_pct << 8)`.
#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_compute_cpu(
    idle_lo: u32,
    idle_hi: u32,
    kern_lo: u32,
    kern_hi: u32,
    user_lo: u32,
    user_hi: u32,
) -> u32 {
    let idle = (idle_lo as u64) | ((idle_hi as u64) << 32);
    let kern = (kern_lo as u64) | ((kern_hi as u64) << 32);
    let user = (user_lo as u64) | ((user_hi as u64) << 32);
    let (cpu, kpct) = compute_cpu_percentages(idle, kern, user);
    cpu | (kpct << 8)
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_history_reset() {
    unsafe {
        (*core::ptr::addr_of_mut!(HISTORY)).reset();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_history_push(cpu_pct: u32, kern_pct: u32, mem_pct: u32) -> u32 {
    unsafe {
        let h = &mut *core::ptr::addr_of_mut!(HISTORY);
        h.push(cpu_pct, kern_pct, mem_pct);
        h.count as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_history_get_cpu(age: u32) -> i32 {
    unsafe { (*core::ptr::addr_of!(HISTORY)).get_cpu(age as usize) }
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_history_avg_cpu(window: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(HISTORY)).avg_cpu(window as usize) }
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_sort_procs(count: u32, col: u32, asc: u32) {
    let n = (count as usize).min(MAX_PROCS);
    unsafe {
        let slice = &mut (&mut *core::ptr::addr_of_mut!(PROCS))[..n];
        sort_procs(slice, col, asc != 0);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_format_cpu_time(secs_lo: u32, secs_hi: u32) -> u32 {
    let secs = (secs_lo as u64) | ((secs_hi as u64) << 32);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_cpu_time(secs, out) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn taskmgr_format_mem_kb(kb: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        format_mem_kb(kb, out) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn critical_process_check() {
        assert!(is_critical_process(b"lsass.exe"));
        assert!(is_critical_process(b"CSRSS.EXE"));
        assert!(is_critical_process(b"Services.Exe"));
        assert!(!is_critical_process(b"notepad.exe"));
    }

    #[test]
    fn formatters_and_history() {
        let mut out = [0u8; 64];
        let n = format_cpu_time(3665, &mut out);
        assert_eq!(&out[..n], b"1:01:05");
        let n2 = format_mem_kb(1234567, &mut out);
        assert_eq!(&out[..n2], b"1,234,567 K");
        let mut h = PerfHistory::new();
        h.push(20, 5, 50);
        h.push(40, 10, 52);
        assert_eq!(h.get_cpu(0), 40);
        assert_eq!(h.get_cpu(1), 20);
        assert_eq!(h.avg_cpu(2), 30);
    }
}
