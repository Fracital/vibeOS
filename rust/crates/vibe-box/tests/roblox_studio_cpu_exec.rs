//! Real PE32 x86 execution harness for `RobloxStudioBeta.exe` (0.578.0.5780566).
//!
//! Loads the real binary and its 13 local DLLs through `vibe-win`'s
//! `NativeModuleLinker`, maps all PE images into `vibe-cpu` linear 32-bit
//! memory, replaces host-DLL IAT entries with `FE 38 00` (`step_hle`) trap
//! thunks while keeping PE-to-PE exports pointing at real mapped code, and
//! executes real x86 instructions starting at the PE entry point.
//!
//! Dispatches real Win32/CRT stdcall/cdecl ABI semantics (virtual memory,
//! process heap, TLS/FLS, critical sections, SRWLocks, condition variables,
//! clocks, module lookup, dynamic `GetProcAddress`, command line, environment,
//! encoding/decoding, code pages, filesystem mapping to staged assets).
//! Stops at the first unimplemented Win32 API thunk or CPU fault and reports
//! the exact trace, instruction count, unique API counts, and blocker.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use vibe_cpu::{Bus, CS, Cpu, DS, ES, FS, Mode, SS, vector};
use vibe_win::pe_native_loader::{
    ImportLookup, LoadedModuleKind, NativeModuleLinker, PeFormat,
};

const STAGE_DIR: &str = "/tmp/roblox-studio-build/stage/RobloxStudio";
const WIN_EXE_DIR: &str = r"C:\RobloxStudio";
const WIN_EXE_PATH: &str = r"C:\RobloxStudio\RobloxStudioBeta.exe";

const LOCAL_DLLS: &[&str] = &[
    "Qt5Core.dll",
    "Qt5Gui.dll",
    "Qt5Widgets.dll",
    "Qt5Network.dll",
    "Qt5Qml.dll",
    "Qt5QmlModels.dll",
    "Qt5Quick.dll",
    "Qt5Xml.dll",
    "QtitanBase.dll",
    "QtitanDocking.dll",
    "QtitanRibbon.dll",
    "libfbxsdk.dll",
    "sgCore.dll",
];

const STACK_BASE: u32 = 0x2000_0000;
const STACK_SIZE: u32 = 0x0040_0000; // 4 MiB
const STACK_TOP: u32 = STACK_BASE + STACK_SIZE;
const INITIAL_ESP: u32 = STACK_TOP - 0x10;

const THUNK_BASE: u32 = 0x7000_0000;
const THUNK_REGION_SIZE: u32 = 0x0010_0000; // 1 MiB = 262,144 thunks
const THUNK_STRIDE: u32 = 4; // FE 38 00 90 (step_hle callback id=0 + nop)
const SENTINEL_RET_ADDR: u32 = 0x7FFF_0000;
const INITTERM_RET_ADDR: u32 = 0x7FFF_0100;

const PEB_BASE: u32 = 0x7FFD_E000;
const TEB_BASE: u32 = 0x7FFD_F000;
const TLS_ARRAY_BASE: u32 = 0x7FFD_D000;
const STATIC_DATA_BASE: u32 = 0x7FFC_0000;
const STATIC_DATA_SIZE: u32 = 0x0001_0000;

const VM_ARENA_BASE: u32 = 0x3000_0000;
const VM_ARENA_LIMIT: u32 = 0x6F00_0000;

const PROCESS_ID: u32 = 0x1000;
const THREAD_ID: u32 = 0x1004;
const PROCESS_HANDLE: u32 = 0xFFFF_FFFF;
const THREAD_HANDLE: u32 = 0xFFFF_FFFE;
const DEFAULT_HEAP_HANDLE: u32 = 0x0001_0000;
const STDIN_HANDLE: u32 = 0x0000_0010;
const STDOUT_HANDLE: u32 = 0x0000_0014;
const STDERR_HANDLE: u32 = 0x0000_0018;
const POINTER_COOKIE: u32 = 0x5A3C_9E71;

const ERROR_SUCCESS: u32 = 0;
const ERROR_FILE_NOT_FOUND: u32 = 2;
const ERROR_INVALID_HANDLE: u32 = 6;
const ERROR_NOT_ENOUGH_MEMORY: u32 = 8;
const ERROR_INVALID_PARAMETER: u32 = 87;
const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
const ERROR_MOD_NOT_FOUND: u32 = 126;
const ERROR_PROC_NOT_FOUND: u32 = 127;
const ERROR_ENVVAR_NOT_FOUND: u32 = 203;
const ERROR_NO_MORE_FILES: u32 = 18;

const MEM_COMMIT: u32 = 0x0000_1000;
const MEM_RESERVE: u32 = 0x0000_2000;
const MEM_RELEASE: u32 = 0x0000_8000;
const MEM_FREE: u32 = 0x0001_0000;
const PAGE_NOACCESS: u32 = 0x01;
const PAGE_READONLY: u32 = 0x02;
const PAGE_READWRITE: u32 = 0x04;
const PAGE_EXECUTE_READ: u32 = 0x20;
const PAGE_EXECUTE_READWRITE: u32 = 0x40;

const HEAP_ZERO_MEMORY: u32 = 0x0000_0008;
const TLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;
const FLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;

const FILE_TYPE_UNKNOWN: u32 = 0;
const FILE_TYPE_DISK: u32 = 1;
const FILE_TYPE_CHAR: u32 = 2;

const DEFAULT_MAX_STEPS: u64 = 500_000_000;
const TRACE_RING_CAP: usize = 64;

#[derive(Debug, Clone)]
struct ThunkInfo {
    caller_module: String,
    dll_name: String,
    symbol: String,
    original_va: u64,
}

#[derive(Debug, Clone)]
struct ApiCallRecord {
    step: u64,
    thunk_addr: u32,
    caller_module: String,
    dll_name: String,
    symbol: String,
    original_va: u64,
    return_addr: u32,
    esp: u32,
    stack_args: [u32; 4],
}

#[derive(Debug, Clone)]
struct MemRegion {
    name: String,
    base: u32,
    data: Vec<u8>,
}

impl MemRegion {
    fn end(&self) -> u64 {
        self.base as u64 + self.data.len() as u64
    }
}

#[derive(Debug, Clone)]
struct VmAlloc {
    base: u32,
    size: u32,
    protect: u32,
    state: u32,
    alloc_type: u32,
}

#[derive(Debug, Clone)]
struct HeapBlock {
    ptr: u32,
    size: u32,
    arena_base: u32,
}

#[derive(Debug, Clone)]
struct HeapState {
    handle: u32,
    next_cursor: u32,
    arena_end: u32,
    blocks: BTreeMap<u32, HeapBlock>,
}

#[derive(Debug, Clone)]
struct ModuleInfo {
    name: String,
    full_path_win: String,
    base: u32,
    size: u32,
    exports: HashMap<String, u32>,
    ordinal_exports: HashMap<u16, u32>,
}

#[derive(Debug, Clone)]
struct OpenFile {
    path: PathBuf,
    data: Vec<u8>,
    pos: usize,
}

#[derive(Debug)]
enum StopReason {
    UnimplementedApi(ApiCallRecord),
    EntryReturned { eax: u32 },
    ExitProcess { code: u32 },
    CpuFault {
        vector: u8,
        unimplemented: bool,
        eip: u32,
        bytes: Vec<u8>,
    },
    StepLimit(u64),
}

#[derive(Debug, Clone)]
struct InitTermFrame {
    caller_ret: u32,
    caller_esp: u32,
    is_e: bool,
    cur_ptr: u32,
    end_ptr: u32,
}

enum DispatchResult {
    /// stdcall return with `arg_count` 32-bit stack args popped.
    Stdcall { arg_count: u32, eax: u32, edx: Option<u32> },
    /// cdecl return (caller cleans stack).
    Cdecl { eax: u32 },
    /// Redirect CPU directly (e.g., `_initterm` / `_initterm_e` trampoline).
    Redirect,
    /// API not yet implemented; stop execution and report.
    Unimplemented,
    /// Terminate execution cleanly (e.g., ExitProcess).
    Exit { code: u32 },
}

fn fpu_push_f64(cpu: &mut Cpu, val: f64) {
    let bits = val.to_bits();
    let sign = ((bits >> 63) as u16) << 15;
    let exp = ((bits >> 52) & 0x7FF) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    let (m, se, tag_bits) = if exp == 0 && frac == 0 {
        (0u64, sign, 1u16) // zero
    } else if exp == 0x7FF {
        let m = if frac == 0 { 1u64 << 63 } else { (1u64 << 63) | (1u64 << 62) | (frac << 11) };
        (m, sign | 0x7FFF, 2u16) // special
    } else if exp == 0 {
        // Subnormal
        let shift = frac.leading_zeros() - 11;
        let m = frac << shift;
        let e80 = (16383 - 1022 - (shift as i32 - 11)) as u16;
        (m, sign | e80, 0u16)
    } else {
        let e80 = (exp - 1023 + 16383) as u16;
        let m = (1u64 << 63) | (frac << 11);
        (m, sign | e80, 0u16) // valid
    };
    cpu.fpu.top = cpu.fpu.top.wrapping_sub(1) & 7;
    let top = cpu.fpu.top as usize;
    cpu.fpu.st[top].m = m;
    cpu.fpu.st[top].se = se;
    let shift = top * 2;
    cpu.fpu.tag = (cpu.fpu.tag & !(3u16 << shift)) | (tag_bits << shift);
}

fn read_arg_f64(args: &[u32; 8], idx: usize) -> f64 {
    let bits = (args[idx] as u64) | ((args[idx + 1] as u64) << 32);
    f64::from_bits(bits)
}

fn align_up(val: u32, align: u32) -> u32 {
    let rem = val % align;
    if rem == 0 {
        val
    } else {
        val.wrapping_add(align - rem)
    }
}

fn normalize_dll_name(name: &str) -> String {
    let base = name.rsplit(['\\', '/']).next().unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    if lower.ends_with(".dll") || lower.ends_with(".exe") {
        lower
    } else {
        format!("{lower}.dll")
    }
}

fn unix_to_filetime(now: SystemTime) -> u64 {
    const EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
    match now.duration_since(UNIX_EPOCH) {
        Ok(d) => {
            let ticks = d.as_secs().saturating_mul(10_000_000)
                + (d.subsec_nanos() as u64) / 100;
            EPOCH_DIFF_100NS.saturating_add(ticks)
        }
        Err(_) => EPOCH_DIFF_100NS,
    }
}

fn filetime_to_systemtime(ft: u64) -> [u16; 8] {
    // Convert Windows FILETIME (100ns since 1601-01-01) to UTC SYSTEMTIME fields:
    // [year, month, day_of_week, day, hour, minute, second, millisecond]
    const EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
    let unix_100ns = ft.saturating_sub(EPOCH_DIFF_100NS);
    let total_secs = unix_100ns / 10_000_000;
    let millis = ((unix_100ns % 10_000_000) / 10_000) as u16;
    let secs_in_day = total_secs % 86_400;
    let days = (total_secs / 86_400) as i64;
    let hour = (secs_in_day / 3600) as u16;
    let minute = ((secs_in_day % 3600) / 60) as u16;
    let second = (secs_in_day % 60) as u16;
    // Civil from days (Howard Hinnant algorithm)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + if m <= 2 { 1 } else { 0 }) as u16;
    let dow = ((days + 4).rem_euclid(7)) as u16;
    [year, m as u16, dow, d as u16, hour, minute, second, millis]
}

struct PeExecBus {
    regions: Vec<MemRegion>,
    last_region_idx: usize,
    thunks: HashMap<u32, ThunkInfo>,
    thunk_by_key: HashMap<(String, String), u32>,
    next_thunk: u32,
    thunk_region_idx: usize,

    api_trace: Vec<ApiCallRecord>,
    api_counts: BTreeMap<String, u64>,
    current_step: u64,
    stop_reason: Option<StopReason>,
    last_fault_addr: Option<u64>,
    last_fault_write: bool,

    // OS state
    start_instant: Instant,
    last_error: u32,
    vm_next: u32,
    vm_allocs: BTreeMap<u32, VmAlloc>,
    heaps: BTreeMap<u32, HeapState>,
    next_heap_handle: u32,

    tls_values: Vec<Option<u32>>,
    fls_values: Vec<Option<(u32, u32)>>, // (value, callback)

    modules_by_name: HashMap<String, ModuleInfo>,
    modules_by_base: HashMap<u32, String>,
    exe_base: u32,
    host_dll_handles: HashMap<String, u32>,
    host_dll_by_handle: HashMap<u32, String>,
    next_host_handle: u32,

    // Static strings in guest memory
    cmdline_a: u32,
    cmdline_w: u32,
    env_a: u32,
    env_w: u32,
    env_vars: BTreeMap<String, String>,

    // Unhandled exception filter & VEH
    unhandled_filter: u32,
    veh_list: Vec<(u32, u32)>,
    next_veh_handle: u32,

    // Files
    files: BTreeMap<u32, OpenFile>,
    next_file_handle: u32,

    // Real Win32 sync kernel objects (events/mutexes/semaphores)
    events: BTreeMap<u32, (bool, bool)>, // (manual_reset, signaled)
    next_sync_handle: u32,

    // Debug output captured
    debug_output: Vec<String>,

    // Real MSVC UCRT initterm execution stack
    initterm_stack: Vec<InitTermFrame>,
    // Real CRT global pointers
    commode_ptr: u32,
    fmode_ptr: u32,
    new_mode: u32,
    app_type: u32,
    argc_ptr: u32,
    argv_ptr: u32,
    wargv_ptr: u32,
    envp_a_ptr: u32,
    envp_w_ptr: u32,
    onexit_entries: HashMap<u32, Vec<u32>>,
    atexit_entries: Vec<u32>,
    thread_local_atexit_cb: u32,
    matherr_cb: u32,
    purecall_handler: u32,
    iob_base: u32,
}

impl PeExecBus {
    fn new(exe_base: u32) -> Self {
        let mut env_vars = BTreeMap::new();
        env_vars.insert("PATH".to_string(), r"C:\Windows\System32;C:\Windows;C:\RobloxStudio".to_string());
        env_vars.insert("SystemRoot".to_string(), r"C:\Windows".to_string());
        env_vars.insert("WINDIR".to_string(), r"C:\Windows".to_string());
        env_vars.insert("TEMP".to_string(), r"C:\Temp".to_string());
        env_vars.insert("TMP".to_string(), r"C:\Temp".to_string());
        env_vars.insert("USERPROFILE".to_string(), r"C:\Users\dev".to_string());
        env_vars.insert("LOCALAPPDATA".to_string(), r"C:\Users\dev\AppData\Local".to_string());
        env_vars.insert("APPDATA".to_string(), r"C:\Users\dev\AppData\Roaming".to_string());
        env_vars.insert("PROGRAMFILES".to_string(), r"C:\Program Files".to_string());
        env_vars.insert("COMPUTERNAME".to_string(), "VIBEOS".to_string());
        env_vars.insert("USERNAME".to_string(), "dev".to_string());
        env_vars.insert("NUMBER_OF_PROCESSORS".to_string(), "4".to_string());
        env_vars.insert("OS".to_string(), "Windows_NT".to_string());

        Self {
            regions: Vec::new(),
            last_region_idx: 0,
            thunks: HashMap::new(),
            thunk_by_key: HashMap::new(),
            next_thunk: THUNK_BASE,
            thunk_region_idx: 0,
            api_trace: Vec::new(),
            api_counts: BTreeMap::new(),
            current_step: 0,
            stop_reason: None,
            last_fault_addr: None,
            last_fault_write: false,
            start_instant: Instant::now(),
            last_error: ERROR_SUCCESS,
            vm_next: VM_ARENA_BASE,
            vm_allocs: BTreeMap::new(),
            heaps: BTreeMap::new(),
            next_heap_handle: DEFAULT_HEAP_HANDLE + 0x1000,
            tls_values: vec![None; 1088],
            fls_values: vec![None; 128],
            modules_by_name: HashMap::new(),
            modules_by_base: HashMap::new(),
            exe_base,
            host_dll_handles: HashMap::new(),
            host_dll_by_handle: HashMap::new(),
            next_host_handle: 0x7100_0000,
            cmdline_a: 0,
            cmdline_w: 0,
            env_a: 0,
            env_w: 0,
            env_vars,
            unhandled_filter: 0,
            veh_list: Vec::new(),
            next_veh_handle: 0x00A0_0001,
            files: BTreeMap::new(),
            next_file_handle: 0x0000_0100,
            events: BTreeMap::new(),
            next_sync_handle: 0x0000_0400,
            debug_output: Vec::new(),
            initterm_stack: Vec::new(),
            commode_ptr: 0,
            fmode_ptr: 0,
            new_mode: 0,
            app_type: 0,
            argc_ptr: 0,
            argv_ptr: 0,
            wargv_ptr: 0,
            envp_a_ptr: 0,
            envp_w_ptr: 0,
            onexit_entries: HashMap::new(),
            atexit_entries: Vec::new(),
            thread_local_atexit_cb: 0,
            matherr_cb: 0,
            purecall_handler: 0,
            iob_base: 0,
        }
    }

    fn add_region(&mut self, name: impl Into<String>, base: u32, data: Vec<u8>) -> usize {
        let idx = self.regions.len();
        self.regions.push(MemRegion {
            name: name.into(),
            base,
            data,
        });
        idx
    }

    fn get_or_alloc_thunk(&mut self, caller_module: &str, dll_name: &str, symbol: &str, original_va: u64) -> u32 {
        let key = (normalize_dll_name(dll_name), symbol.to_string());
        if let Some(&addr) = self.thunk_by_key.get(&key) {
            return addr;
        }
        let addr = self.next_thunk;
        self.next_thunk = self.next_thunk.checked_add(THUNK_STRIDE).expect("thunk overflow");
        let off = (addr - THUNK_BASE) as usize;
        let region = &mut self.regions[self.thunk_region_idx];
        assert!(off + 4 <= region.data.len(), "thunk region exhausted");
        // FE 38 00 = vibe-cpu HLE callback id=0; 90 = NOP pad
        region.data[off..off + 4].copy_from_slice(&[0xFE, 0x38, 0x00, 0x90]);
        self.thunks.insert(
            addr,
            ThunkInfo {
                caller_module: caller_module.to_string(),
                dll_name: dll_name.to_string(),
                symbol: symbol.to_string(),
                original_va,
            },
        );
        self.thunk_by_key.insert(key, addr);
        addr
    }

    fn get_or_create_host_handle(&mut self, dll_name: &str) -> u32 {
        let norm = normalize_dll_name(dll_name);
        if let Some(&h) = self.host_dll_handles.get(&norm) {
            return h;
        }
        let h = self.next_host_handle;
        self.next_host_handle += 0x0001_0000;
        self.host_dll_handles.insert(norm.clone(), h);
        self.host_dll_by_handle.insert(h, dll_name.to_string());
        h
    }

    fn find_region_for_byte(&mut self, addr: u64) -> Option<usize> {
        if let Some(r) = self.regions.get(self.last_region_idx) {
            if addr >= r.base as u64 && addr < r.end() {
                return Some(self.last_region_idx);
            }
        }
        let idx = self
            .regions
            .iter()
            .position(|r| addr >= r.base as u64 && addr < r.end())?;
        self.last_region_idx = idx;
        Some(idx)
    }

    fn find_region_for_byte_immut(&self, addr: u64) -> Option<usize> {
        if let Some(r) = self.regions.get(self.last_region_idx) {
            if addr >= r.base as u64 && addr < r.end() {
                return Some(self.last_region_idx);
            }
        }
        self.regions
            .iter()
            .position(|r| addr >= r.base as u64 && addr < r.end())
    }

    fn read_u8_raw(&self, addr: u32) -> Option<u8> {
        let idx = self.find_region_for_byte_immut(addr as u64)?;
        let r = &self.regions[idx];
        Some(r.data[(addr - r.base) as usize])
    }

    fn read_u16_raw(&self, addr: u32) -> Option<u16> {
        let mut buf = [0u8; 2];
        for (i, b) in buf.iter_mut().enumerate() {
            *b = self.read_u8_raw(addr.wrapping_add(i as u32))?;
        }
        Some(u16::from_le_bytes(buf))
    }

    fn read_u32_raw(&self, addr: u32) -> Option<u32> {
        let mut buf = [0u8; 4];
        for (i, b) in buf.iter_mut().enumerate() {
            *b = self.read_u8_raw(addr.wrapping_add(i as u32))?;
        }
        Some(u32::from_le_bytes(buf))
    }

    fn read_bytes_raw(&self, addr: u32, len: usize) -> Option<Vec<u8>> {
        let mut out = vec![0u8; len];
        let mut pos = 0usize;
        while pos < len {
            let a = addr as u64 + pos as u64;
            let idx = self.find_region_for_byte_immut(a)?;
            let r = &self.regions[idx];
            let off = (a - r.base as u64) as usize;
            let take = (r.data.len() - off).min(len - pos);
            out[pos..pos + take].copy_from_slice(&r.data[off..off + take]);
            pos += take;
        }
        Some(out)
    }

    fn read_cstr(&self, addr: u32) -> Option<String> {
        if addr == 0 {
            return None;
        }
        let mut bytes = Vec::new();
        for i in 0..4096u32 {
            let b = self.read_u8_raw(addr.wrapping_add(i))?;
            if b == 0 {
                break;
            }
            bytes.push(b);
        }
        Some(String::from_utf8_lossy(&bytes).into_owned())
    }

    fn read_wstr(&self, addr: u32) -> Option<String> {
        if addr == 0 {
            return None;
        }
        let mut units = Vec::new();
        for i in 0..4096u32 {
            let u = self.read_u16_raw(addr.wrapping_add(i * 2))?;
            if u == 0 {
                break;
            }
            units.push(u);
        }
        Some(String::from_utf16_lossy(&units))
    }

    fn write_bytes_unchecked(&mut self, addr: u32, data: &[u8]) -> bool {
        let mut pos = 0usize;
        while pos < data.len() {
            let a = (addr as u64) + pos as u64;
            let Some(idx) = self.find_region_for_byte(a) else {
                return false;
            };
            let r = &mut self.regions[idx];
            let off = (a - r.base as u64) as usize;
            let take = (r.data.len() - off).min(data.len() - pos);
            r.data[off..off + take].copy_from_slice(&data[pos..pos + take]);
            pos += take;
        }
        true
    }

    fn write_u16(&mut self, addr: u32, val: u16) -> bool {
        self.write_bytes_unchecked(addr, &val.to_le_bytes())
    }

    fn write_u32(&mut self, addr: u32, val: u32) -> bool {
        self.write_bytes_unchecked(addr, &val.to_le_bytes())
    }

    fn write_u64(&mut self, addr: u32, val: u64) -> bool {
        self.write_bytes_unchecked(addr, &val.to_le_bytes())
    }

    fn zero_bytes(&mut self, addr: u32, len: usize) -> bool {
        let mut pos = 0usize;
        while pos < len {
            let a = (addr as u64) + pos as u64;
            let Some(idx) = self.find_region_for_byte(a) else {
                return false;
            };
            let r = &mut self.regions[idx];
            let off = (a - r.base as u64) as usize;
            let take = (r.data.len() - off).min(len - pos);
            r.data[off..off + take].fill(0);
            pos += take;
        }
        true
    }

    fn read_bytes_lossy(&self, addr: u32, len: usize) -> Vec<u8> {
        let mut out = Vec::with_capacity(len);
        for i in 0..len {
            let a = (addr as u64).wrapping_add(i as u64);
            let Some(idx) = self.find_region_for_byte_immut(a) else {
                break;
            };
            let r = &self.regions[idx];
            out.push(r.data[(a - r.base as u64) as usize]);
        }
        out
    }

    fn module_name_for_addr(&self, addr: u64) -> Option<&str> {
        self.find_region_for_byte_immut(addr)
            .map(|idx| self.regions[idx].name.as_str())
    }

    fn vm_alloc(&mut self, requested_addr: u32, size: u32, alloc_type: u32, protect: u32) -> u32 {
        let aligned_size = align_up(size.max(0x1000), 0x1000);
        // If committing inside an existing reservation, update state & protect.
        if requested_addr != 0 && (alloc_type & MEM_RESERVE) == 0 && (alloc_type & MEM_COMMIT) != 0 {
            let page_addr = requested_addr & !0xFFF;
            if let Some(alloc) = self.vm_allocs.values_mut().find(|a| {
                page_addr >= a.base && page_addr.saturating_add(aligned_size) <= a.base.saturating_add(a.size)
            }) {
                alloc.state |= MEM_COMMIT;
                alloc.protect = protect;
                return page_addr;
            }
        }
        let base = align_up(self.vm_next, 0x10000);
        if base.checked_add(aligned_size).map_or(true, |end| end > VM_ARENA_LIMIT) {
            self.last_error = ERROR_NOT_ENOUGH_MEMORY;
            return 0;
        }
        self.vm_next = align_up(base + aligned_size, 0x10000);
        self.add_region(format!("vm_0x{base:08X}"), base, vec![0u8; aligned_size as usize]);
        self.vm_allocs.insert(
            base,
            VmAlloc {
                base,
                size: aligned_size,
                protect,
                state: if (alloc_type & MEM_COMMIT) != 0 { MEM_COMMIT } else { MEM_RESERVE },
                alloc_type,
            },
        );
        base
    }

    fn vm_free(&mut self, addr: u32, _size: u32, free_type: u32) -> bool {
        if (free_type & MEM_RELEASE) != 0 {
            if let Some(_removed) = self.vm_allocs.remove(&addr) {
                return true;
            }
        }
        // Decommit keeps reservation backing.
        true
    }

    fn ensure_default_heap(&mut self) {
        if !self.heaps.contains_key(&DEFAULT_HEAP_HANDLE) {
            self.create_heap_with_handle(DEFAULT_HEAP_HANDLE, 4 * 1024 * 1024);
        }
    }

    fn create_heap_with_handle(&mut self, handle: u32, initial_size: u32) -> u32 {
        let cap = align_up(initial_size.max(1024 * 1024), 0x10000);
        let base = self.vm_alloc(0, cap, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
        if base == 0 {
            return 0;
        }
        self.heaps.insert(
            handle,
            HeapState {
                handle,
                next_cursor: base,
                arena_end: base + cap,
                blocks: BTreeMap::new(),
            },
        );
        handle
    }

    fn heap_alloc(&mut self, handle: u32, flags: u32, size: u32) -> u32 {
        self.ensure_default_heap();
        let real_handle = if self.heaps.contains_key(&handle) {
            handle
        } else {
            DEFAULT_HEAP_HANDLE
        };
        let aligned = align_up(size.max(1), 16);
        let need_new_arena = {
            let h = self.heaps.get(&real_handle).unwrap();
            h.next_cursor.checked_add(aligned).map_or(true, |end| end > h.arena_end)
        };
        if need_new_arena {
            let grow = align_up(aligned.max(4 * 1024 * 1024), 0x10000);
            let new_base = self.vm_alloc(0, grow, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
            if new_base == 0 {
                self.last_error = ERROR_NOT_ENOUGH_MEMORY;
                return 0;
            }
            let h = self.heaps.get_mut(&real_handle).unwrap();
            h.next_cursor = new_base;
            h.arena_end = new_base + grow;
        }
        let ptr = {
            let h = self.heaps.get_mut(&real_handle).unwrap();
            let p = h.next_cursor;
            h.next_cursor += aligned;
            h.blocks.insert(
                p,
                HeapBlock {
                    ptr: p,
                    size,
                    arena_base: p,
                },
            );
            p
        };
        if (flags & HEAP_ZERO_MEMORY) != 0 {
            self.zero_bytes(ptr, size as usize);
        }
        ptr
    }

    fn heap_size(&self, handle: u32, ptr: u32) -> u32 {
        let h = self.heaps.get(&handle).or_else(|| self.heaps.get(&DEFAULT_HEAP_HANDLE));
        h.and_then(|hs| hs.blocks.get(&ptr)).map_or(u32::MAX, |b| b.size)
    }

    fn heap_free(&mut self, handle: u32, ptr: u32) -> bool {
        if ptr == 0 {
            return true;
        }
        if let Some(h) = self.heaps.get_mut(&handle) {
            if h.blocks.remove(&ptr).is_some() {
                return true;
            }
        }
        if let Some(h) = self.heaps.get_mut(&DEFAULT_HEAP_HANDLE) {
            if h.blocks.remove(&ptr).is_some() {
                return true;
            }
        }
        true
    }

    fn heap_realloc(&mut self, handle: u32, flags: u32, old_ptr: u32, new_size: u32) -> u32 {
        if old_ptr == 0 {
            return self.heap_alloc(handle, flags, new_size);
        }
        let old_size = self.heap_size(handle, old_ptr);
        if old_size == u32::MAX {
            self.last_error = ERROR_INVALID_PARAMETER;
            return 0;
        }
        let new_ptr = self.heap_alloc(handle, flags, new_size);
        if new_ptr == 0 {
            return 0;
        }
        let copy_len = old_size.min(new_size) as usize;
        if let Some(data) = self.read_bytes_raw(old_ptr, copy_len) {
            self.write_bytes_unchecked(new_ptr, &data);
        }
        self.heap_free(handle, old_ptr);
        new_ptr
    }

    fn map_win_path(&self, win_path: &str) -> Option<PathBuf> {
        let normalized = win_path.replace('\\', "/");
        let lower = normalized.to_ascii_lowercase();
        let stage = Path::new(STAGE_DIR);
        for prefix in ["c:/robloxstudio/", "c:/program files/roblox/", "./"] {
            if let Some(idx) = lower.find(prefix) {
                let rel = &normalized[idx + prefix.len()..];
                return Some(stage.join(rel));
            }
        }
        // Fallback: direct filename in stage directory
        let base = normalized.rsplit('/').next().unwrap_or(&normalized);
        let candidate = stage.join(base);
        if candidate.exists() {
            return Some(candidate);
        }
        None
    }

    fn format_printf_c(&self, fmt: &str, mut va_ptr: u32) -> String {
        let mut out = String::new();
        let bytes = fmt.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] != b'%' {
                out.push(bytes[i] as char);
                i += 1;
                continue;
            }
            i += 1;
            if i >= bytes.len() { break; }
            if bytes[i] == b'%' {
                out.push('%');
                i += 1;
                continue;
            }
            // Skip flags
            while i < bytes.len() && matches!(bytes[i], b'-' | b'+' | b' ' | b'#' | b'0') {
                i += 1;
            }
            // Skip width
            while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
            // Skip precision
            if i < bytes.len() && bytes[i] == b'.' {
                i += 1;
                if i < bytes.len() && bytes[i] == b'*' {
                    i += 1;
                    va_ptr = va_ptr.wrapping_add(4);
                } else {
                    while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
                }
            }
            // Length modifier
            let mut is_64 = false;
            if i < bytes.len() {
                if bytes[i] == b'l' && i + 1 < bytes.len() && bytes[i + 1] == b'l' {
                    is_64 = true;
                    i += 2;
                } else if matches!(bytes[i], b'l' | b'h' | b'z' | b'I') {
                    i += 1;
                    if i < bytes.len() && bytes[i - 1] == b'I' && i + 1 < bytes.len() && bytes[i] == b'6' && bytes[i + 1] == b'4' {
                        is_64 = true;
                        i += 2;
                    }
                }
            }
            if i >= bytes.len() { break; }
            let spec = bytes[i];
            i += 1;
            match spec {
                b's' => {
                    let p = self.read_u32_raw(va_ptr).unwrap_or(0);
                    va_ptr = va_ptr.wrapping_add(4);
                    if p != 0 {
                        out.push_str(&self.read_cstr(p).unwrap_or_default());
                    } else {
                        out.push_str("(null)");
                    }
                }
                b'S' => {
                    let p = self.read_u32_raw(va_ptr).unwrap_or(0);
                    va_ptr = va_ptr.wrapping_add(4);
                    if p != 0 {
                        out.push_str(&self.read_wstr(p).unwrap_or_default());
                    } else {
                        out.push_str("(null)");
                    }
                }
                b'd' | b'i' => {
                    if is_64 {
                        let lo = self.read_u32_raw(va_ptr).unwrap_or(0) as u64;
                        let hi = self.read_u32_raw(va_ptr + 4).unwrap_or(0) as u64;
                        va_ptr = va_ptr.wrapping_add(8);
                        out.push_str(&format!("{}", ((hi << 32) | lo) as i64));
                    } else {
                        let v = self.read_u32_raw(va_ptr).unwrap_or(0) as i32;
                        va_ptr = va_ptr.wrapping_add(4);
                        out.push_str(&format!("{v}"));
                    }
                }
                b'u' => {
                    if is_64 {
                        let lo = self.read_u32_raw(va_ptr).unwrap_or(0) as u64;
                        let hi = self.read_u32_raw(va_ptr + 4).unwrap_or(0) as u64;
                        va_ptr = va_ptr.wrapping_add(8);
                        out.push_str(&format!("{}", (hi << 32) | lo));
                    } else {
                        let v = self.read_u32_raw(va_ptr).unwrap_or(0);
                        va_ptr = va_ptr.wrapping_add(4);
                        out.push_str(&format!("{v}"));
                    }
                }
                b'x' => {
                    let v = self.read_u32_raw(va_ptr).unwrap_or(0);
                    va_ptr = va_ptr.wrapping_add(4);
                    out.push_str(&format!("{v:x}"));
                }
                b'X' | b'p' => {
                    let v = self.read_u32_raw(va_ptr).unwrap_or(0);
                    va_ptr = va_ptr.wrapping_add(4);
                    out.push_str(&format!("{v:08X}"));
                }
                b'c' => {
                    let v = self.read_u32_raw(va_ptr).unwrap_or(0) as u8;
                    va_ptr = va_ptr.wrapping_add(4);
                    out.push(v as char);
                }
                b'f' | b'g' | b'e' => {
                    let lo = self.read_u32_raw(va_ptr).unwrap_or(0) as u64;
                    let hi = self.read_u32_raw(va_ptr + 4).unwrap_or(0) as u64;
                    va_ptr = va_ptr.wrapping_add(8);
                    out.push_str(&format!("{}", f64::from_bits((hi << 32) | lo)));
                }
                other => {
                    out.push('%');
                    out.push(other as char);
                }
            }
        }
        out
    }

    fn advance_initterm(&mut self, cpu: &mut Cpu, last_eax: u32) -> bool {
        loop {
            let Some(frame) = self.initterm_stack.last_mut() else {
                return false;
            };
            if frame.is_e && last_eax != 0 {
                let f = self.initterm_stack.pop().unwrap();
                cpu.gpr[0] = last_eax as u64;
                cpu.rip = f.caller_ret as u64;
                cpu.gpr[4] = f.caller_esp.wrapping_add(4) as u64;
                return true;
            }
            if frame.cur_ptr >= frame.end_ptr {
                let f = self.initterm_stack.pop().unwrap();
                cpu.gpr[0] = 0;
                cpu.rip = f.caller_ret as u64;
                cpu.gpr[4] = f.caller_esp.wrapping_add(4) as u64;
                return true;
            }
            let slot = frame.cur_ptr;
            let caller_esp = frame.caller_esp;
            frame.cur_ptr = frame.cur_ptr.wrapping_add(4);
            let fn_ptr = self.read_u32_raw(slot).unwrap_or(0);
            if fn_ptr != 0 {
                let call_esp = caller_esp.wrapping_sub(4);
                self.write_u32(call_esp, INITTERM_RET_ADDR);
                cpu.gpr[4] = call_esp as u64;
                cpu.rip = fn_ptr as u64;
                return true;
            }
            // Skip NULL entry and loop.
        }
    }

    fn dispatch_api(
        &mut self,
        cpu: &mut Cpu,
        info: &ThunkInfo,
        esp: u32,
        args: &[u32; 8],
    ) -> DispatchResult {
        let dll = normalize_dll_name(&info.dll_name);
        let eff_dll = if dll.starts_with("api-ms-win-core-") || dll.starts_with("ext-ms-win-") {
            "kernel32.dll"
        } else {
            dll.as_str()
        };
        let sym = info.symbol.as_str();
        match (eff_dll, sym) {
            // === Time & Performance Counters ===
            ("kernel32.dll", "GetSystemTimeAsFileTime")
            | ("kernel32.dll", "GetSystemTimePreciseAsFileTime") => {
                let ft = unix_to_filetime(SystemTime::now());
                self.write_u64(args[0], ft);
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "GetSystemTime") => {
                let ft = unix_to_filetime(SystemTime::now());
                let st = filetime_to_systemtime(ft);
                for (i, v) in st.iter().enumerate() {
                    self.write_u16(args[0] + (i as u32) * 2, *v);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "GetLocalTime") => {
                let ft = unix_to_filetime(SystemTime::now());
                let st = filetime_to_systemtime(ft);
                for (i, v) in st.iter().enumerate() {
                    self.write_u16(args[0] + (i as u32) * 2, *v);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "GetTickCount") => {
                let ms = self.start_instant.elapsed().as_millis() as u32;
                DispatchResult::Stdcall { arg_count: 0, eax: ms, edx: None }
            }
            ("kernel32.dll", "GetTickCount64") => {
                let ms = self.start_instant.elapsed().as_millis() as u64;
                DispatchResult::Stdcall {
                    arg_count: 0,
                    eax: ms as u32,
                    edx: Some((ms >> 32) as u32),
                }
            }
            ("kernel32.dll", "QueryPerformanceCounter") => {
                let ns = self.start_instant.elapsed().as_nanos() as u64;
                // 10 MHz counter
                let qpc = (ns / 100).max(1);
                self.write_u64(args[0], qpc);
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "QueryPerformanceFrequency") => {
                self.write_u64(args[0], 10_000_000);
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "GetTimeZoneInformation") => {
                self.zero_bytes(args[0], 172);
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None } // TIME_ZONE_ID_STANDARD
            }
            ("kernel32.dll", "FileTimeToSystemTime") => {
                let lo = self.read_u32_raw(args[0]).unwrap_or(0) as u64;
                let hi = self.read_u32_raw(args[0] + 4).unwrap_or(0) as u64;
                let st = filetime_to_systemtime((hi << 32) | lo);
                for (i, v) in st.iter().enumerate() {
                    self.write_u16(args[1] + (i as u32) * 2, *v);
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
            }

            // === Process / Thread / Error Identity ===
            ("kernel32.dll", "GetCurrentProcess") => {
                DispatchResult::Stdcall { arg_count: 0, eax: PROCESS_HANDLE, edx: None }
            }
            ("kernel32.dll", "GetCurrentProcessId") => {
                DispatchResult::Stdcall { arg_count: 0, eax: PROCESS_ID, edx: None }
            }
            ("kernel32.dll", "GetCurrentThread") => {
                DispatchResult::Stdcall { arg_count: 0, eax: THREAD_HANDLE, edx: None }
            }
            ("kernel32.dll", "GetCurrentThreadId") => {
                DispatchResult::Stdcall { arg_count: 0, eax: THREAD_ID, edx: None }
            }
            ("kernel32.dll", "GetLastError") | ("ntdll.dll", "RtlGetLastWin32Error") => {
                DispatchResult::Stdcall { arg_count: 0, eax: self.last_error, edx: None }
            }
            ("kernel32.dll", "SetLastError") | ("ntdll.dll", "RtlSetLastWin32Error") => {
                self.last_error = args[0];
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "IsDebuggerPresent") => {
                DispatchResult::Stdcall { arg_count: 0, eax: 0, edx: None }
            }
            ("kernel32.dll", "CheckRemoteDebuggerPresent") => {
                if args[1] != 0 {
                    self.write_u32(args[1], 0);
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
            }
            ("kernel32.dll", "IsProcessorFeaturePresent") => {
                let feat = args[0];
                // x86 features present on host CPU
                let present = matches!(feat, 3 | 6 | 10 | 12 | 13 | 17 | 23 | 28 | 29 | 32 | 36);
                DispatchResult::Stdcall { arg_count: 1, eax: present as u32, edx: None }
            }
            ("kernel32.dll", "GetSystemInfo") | ("kernel32.dll", "GetNativeSystemInfo") => {
                let p = args[0];
                if p != 0 {
                    self.zero_bytes(p, 36);
                    self.write_u16(p + 0, 0); // PROCESSOR_ARCHITECTURE_INTEL
                    self.write_u32(p + 4, 0x1000); // dwPageSize
                    self.write_u32(p + 8, 0x0001_0000); // lpMinimumApplicationAddress
                    self.write_u32(p + 12, 0x7FFE_FFFF); // lpMaximumApplicationAddress
                    self.write_u32(p + 16, 0x0F); // dwActiveProcessorMask
                    self.write_u32(p + 20, 4); // dwNumberOfProcessors
                    self.write_u32(p + 24, 586); // dwProcessorType
                    self.write_u32(p + 28, 0x10000); // dwAllocationGranularity
                    self.write_u16(p + 32, 6); // wProcessorLevel
                    self.write_u16(p + 34, 0x2000); // wProcessorRevision
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "GetVersion") => {
                // Windows 10 (10.0.19045)
                DispatchResult::Stdcall { arg_count: 0, eax: 0x4A65_000A, edx: None }
            }
            ("kernel32.dll", "GetVersionExA") => {
                let p = args[0];
                if p != 0 {
                    let sz = self.read_u32_raw(p).unwrap_or(148);
                    self.zero_bytes(p, sz as usize);
                    self.write_u32(p + 0, sz);
                    self.write_u32(p + 4, 10); // dwMajorVersion
                    self.write_u32(p + 8, 0); // dwMinorVersion
                    self.write_u32(p + 12, 19045); // dwBuildNumber
                    self.write_u32(p + 16, 2); // VER_PLATFORM_WIN32_NT
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "GetVersionExW") => {
                let p = args[0];
                if p != 0 {
                    let sz = self.read_u32_raw(p).unwrap_or(276);
                    self.zero_bytes(p, sz as usize);
                    self.write_u32(p + 0, sz);
                    self.write_u32(p + 4, 10);
                    self.write_u32(p + 8, 0);
                    self.write_u32(p + 12, 19045);
                    self.write_u32(p + 16, 2);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "ExitProcess") => {
                DispatchResult::Exit { code: args[0] }
            }
            ("kernel32.dll", "TerminateProcess") => {
                DispatchResult::Exit { code: args[1] }
            }
            ("kernel32.dll", "Sleep") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "SwitchToThread") => {
                DispatchResult::Stdcall { arg_count: 0, eax: 0, edx: None }
            }

            // === Pointer Encoding ===
            ("kernel32.dll", "EncodePointer") | ("ntdll.dll", "RtlEncodePointer") => {
                DispatchResult::Stdcall { arg_count: 1, eax: args[0] ^ POINTER_COOKIE, edx: None }
            }
            ("kernel32.dll", "DecodePointer") | ("ntdll.dll", "RtlDecodePointer") => {
                DispatchResult::Stdcall { arg_count: 1, eax: args[0] ^ POINTER_COOKIE, edx: None }
            }

            // === Virtual Memory ===
            ("kernel32.dll", "VirtualAlloc") => {
                let addr = self.vm_alloc(args[0], args[1], args[2], args[3]);
                DispatchResult::Stdcall { arg_count: 4, eax: addr, edx: None }
            }
            ("kernel32.dll", "VirtualFree") => {
                let ok = self.vm_free(args[0], args[1], args[2]);
                DispatchResult::Stdcall { arg_count: 3, eax: ok as u32, edx: None }
            }
            ("kernel32.dll", "VirtualProtect") => {
                let addr = args[0] & !0xFFF;
                let old_prot_ptr = args[3];
                let old_prot = self
                    .vm_allocs
                    .values_mut()
                    .find(|a| addr >= a.base && addr < a.base + a.size)
                    .map(|a| {
                        let prev = a.protect;
                        a.protect = args[2];
                        prev
                    })
                    .unwrap_or(PAGE_EXECUTE_READWRITE);
                if old_prot_ptr != 0 {
                    self.write_u32(old_prot_ptr, old_prot);
                }
                DispatchResult::Stdcall { arg_count: 4, eax: 1, edx: None }
            }
            ("kernel32.dll", "VirtualQuery") => {
                let addr = args[0];
                let mbi = args[1];
                let len = args[2];
                if mbi != 0 && len >= 28 {
                    if let Some(a) = self
                        .vm_allocs
                        .values()
                        .find(|a| addr >= a.base && addr < a.base + a.size)
                        .cloned()
                    {
                        self.write_u32(mbi + 0, addr & !0xFFF);
                        self.write_u32(mbi + 4, a.base);
                        self.write_u32(mbi + 8, a.protect);
                        self.write_u32(mbi + 12, (a.base + a.size).saturating_sub(addr & !0xFFF));
                        self.write_u32(mbi + 16, a.state);
                        self.write_u32(mbi + 20, a.protect);
                        self.write_u32(mbi + 24, 0x20000); // MEM_PRIVATE
                        DispatchResult::Stdcall { arg_count: 3, eax: 28, edx: None }
                    } else if let Some(ridx) = self.find_region_for_byte_immut(addr as u64) {
                        let r_base = self.regions[ridx].base;
                        let r_end = r_base + self.regions[ridx].data.len() as u32;
                        self.write_u32(mbi + 0, addr & !0xFFF);
                        self.write_u32(mbi + 4, r_base);
                        self.write_u32(mbi + 8, PAGE_EXECUTE_READWRITE);
                        self.write_u32(mbi + 12, r_end.saturating_sub(addr & !0xFFF));
                        self.write_u32(mbi + 16, MEM_COMMIT);
                        self.write_u32(mbi + 20, PAGE_EXECUTE_READWRITE);
                        self.write_u32(mbi + 24, 0x1000000); // MEM_IMAGE
                        DispatchResult::Stdcall { arg_count: 3, eax: 28, edx: None }
                    } else {
                        self.zero_bytes(mbi, 28);
                        self.write_u32(mbi + 0, addr & !0xFFF);
                        self.write_u32(mbi + 12, 0x10000);
                        self.write_u32(mbi + 16, MEM_FREE);
                        self.write_u32(mbi + 20, PAGE_NOACCESS);
                        DispatchResult::Stdcall { arg_count: 3, eax: 28, edx: None }
                    }
                } else {
                    self.last_error = ERROR_INVALID_PARAMETER;
                    DispatchResult::Stdcall { arg_count: 3, eax: 0, edx: None }
                }
            }

            // === Heap Management ===
            ("kernel32.dll", "GetProcessHeap") => {
                self.ensure_default_heap();
                DispatchResult::Stdcall { arg_count: 0, eax: DEFAULT_HEAP_HANDLE, edx: None }
            }
            ("kernel32.dll", "GetProcessHeaps") => {
                self.ensure_default_heap();
                let count = args[0];
                let buf = args[1];
                let total = self.heaps.len() as u32;
                if count > 0 && buf != 0 {
                    let handles: Vec<u32> = self.heaps.keys().take(count as usize).copied().collect();
                    for (i, h) in handles.into_iter().enumerate() {
                        self.write_u32(buf + (i as u32) * 4, h);
                    }
                }
                DispatchResult::Stdcall { arg_count: 2, eax: total, edx: None }
            }
            ("kernel32.dll", "HeapCreate") => {
                let handle = self.next_heap_handle;
                self.next_heap_handle += 0x1000;
                let h = self.create_heap_with_handle(handle, args[1]);
                DispatchResult::Stdcall { arg_count: 3, eax: h, edx: None }
            }
            ("kernel32.dll", "HeapDestroy") => {
                if args[0] != DEFAULT_HEAP_HANDLE {
                    self.heaps.remove(&args[0]);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "HeapAlloc") | ("ntdll.dll", "RtlAllocateHeap") => {
                let p = self.heap_alloc(args[0], args[1], args[2]);
                DispatchResult::Stdcall { arg_count: 3, eax: p, edx: None }
            }
            ("kernel32.dll", "HeapReAlloc") | ("ntdll.dll", "RtlReAllocateHeap") => {
                let p = self.heap_realloc(args[0], args[1], args[2], args[3]);
                DispatchResult::Stdcall { arg_count: 4, eax: p, edx: None }
            }
            ("kernel32.dll", "HeapFree") | ("ntdll.dll", "RtlFreeHeap") => {
                let ok = self.heap_free(args[0], args[2]);
                DispatchResult::Stdcall { arg_count: 3, eax: ok as u32, edx: None }
            }
            ("kernel32.dll", "HeapSize") | ("ntdll.dll", "RtlSizeHeap") => {
                let sz = self.heap_size(args[0], args[2]);
                DispatchResult::Stdcall { arg_count: 3, eax: sz, edx: None }
            }
            ("kernel32.dll", "HeapValidate") => {
                DispatchResult::Stdcall { arg_count: 3, eax: 1, edx: None }
            }
            ("kernel32.dll", "HeapSetInformation") => {
                DispatchResult::Stdcall { arg_count: 4, eax: 1, edx: None }
            }
            ("kernel32.dll", "HeapQueryInformation") => {
                if args[4] != 0 {
                    self.write_u32(args[4], 0);
                }
                DispatchResult::Stdcall { arg_count: 5, eax: 1, edx: None }
            }

            // === TLS & FLS ===
            ("kernel32.dll", "TlsAlloc") => {
                if let Some(idx) = self.tls_values.iter().position(|v| v.is_none()) {
                    self.tls_values[idx] = Some(0);
                    if idx < 64 {
                        self.write_u32(TEB_BASE + 0x0E10 + (idx as u32) * 4, 0);
                    }
                    DispatchResult::Stdcall { arg_count: 0, eax: idx as u32, edx: None }
                } else {
                    self.last_error = ERROR_NOT_ENOUGH_MEMORY;
                    DispatchResult::Stdcall { arg_count: 0, eax: TLS_OUT_OF_INDEXES, edx: None }
                }
            }
            ("kernel32.dll", "TlsGetValue") => {
                self.last_error = ERROR_SUCCESS;
                let idx = args[0] as usize;
                let val = self.tls_values.get(idx).and_then(|v| *v).unwrap_or(0);
                DispatchResult::Stdcall { arg_count: 1, eax: val, edx: None }
            }
            ("kernel32.dll", "TlsSetValue") => {
                let idx = args[0] as usize;
                if idx < self.tls_values.len() {
                    self.tls_values[idx] = Some(args[1]);
                    if idx < 64 {
                        self.write_u32(TEB_BASE + 0x0E10 + (idx as u32) * 4, args[1]);
                    }
                    DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
                } else {
                    self.last_error = ERROR_INVALID_PARAMETER;
                    DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "TlsFree") => {
                let idx = args[0] as usize;
                if idx < self.tls_values.len() {
                    self.tls_values[idx] = None;
                    DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
                } else {
                    DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "FlsAlloc") => {
                if let Some(idx) = self.fls_values.iter().position(|v| v.is_none()) {
                    self.fls_values[idx] = Some((0, args[0]));
                    DispatchResult::Stdcall { arg_count: 1, eax: idx as u32, edx: None }
                } else {
                    self.last_error = ERROR_NOT_ENOUGH_MEMORY;
                    DispatchResult::Stdcall { arg_count: 1, eax: FLS_OUT_OF_INDEXES, edx: None }
                }
            }
            ("kernel32.dll", "FlsGetValue") => {
                self.last_error = ERROR_SUCCESS;
                let idx = args[0] as usize;
                let val = self.fls_values.get(idx).and_then(|v| *v).map(|(v, _)| v).unwrap_or(0);
                DispatchResult::Stdcall { arg_count: 1, eax: val, edx: None }
            }
            ("kernel32.dll", "FlsSetValue") => {
                let idx = args[0] as usize;
                if idx < self.fls_values.len() {
                    let cb = self.fls_values[idx].map(|(_, c)| c).unwrap_or(0);
                    self.fls_values[idx] = Some((args[1], cb));
                    DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
                } else {
                    self.last_error = ERROR_INVALID_PARAMETER;
                    DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "FlsFree") => {
                let idx = args[0] as usize;
                if idx < self.fls_values.len() {
                    self.fls_values[idx] = None;
                    DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
                } else {
                    DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
                }
            }

            // === Critical Sections / SRWLock / Condition Variables / InitOnce ===
            ("kernel32.dll", "InitializeCriticalSection")
            | ("ntdll.dll", "RtlInitializeCriticalSection") => {
                let p = args[0];
                if p != 0 {
                    self.zero_bytes(p, 24);
                    self.write_u32(p + 4, u32::MAX); // LockCount = -1 (unlocked)
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "InitializeCriticalSectionAndSpinCount")
            | ("ntdll.dll", "RtlInitializeCriticalSectionAndSpinCount") => {
                let p = args[0];
                if p != 0 {
                    self.zero_bytes(p, 24);
                    self.write_u32(p + 4, u32::MAX); // LockCount = -1
                    self.write_u32(p + 20, args[1]); // SpinCount
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
            }
            ("kernel32.dll", "InitializeCriticalSectionEx") => {
                let p = args[0];
                if p != 0 {
                    self.zero_bytes(p, 24);
                    self.write_u32(p + 4, u32::MAX);
                    self.write_u32(p + 20, args[1]);
                }
                DispatchResult::Stdcall { arg_count: 3, eax: 1, edx: None }
            }
            ("kernel32.dll", "DeleteCriticalSection")
            | ("ntdll.dll", "RtlDeleteCriticalSection") => {
                if args[0] != 0 {
                    self.zero_bytes(args[0], 24);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "EnterCriticalSection")
            | ("ntdll.dll", "RtlEnterCriticalSection") => {
                let p = args[0];
                if p != 0 {
                    let lock_cnt = self.read_u32_raw(p + 4).unwrap_or(u32::MAX);
                    let rec_cnt = self.read_u32_raw(p + 8).unwrap_or(0);
                    self.write_u32(p + 4, lock_cnt.wrapping_add(1));
                    self.write_u32(p + 8, rec_cnt.wrapping_add(1));
                    self.write_u32(p + 12, THREAD_ID);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "TryEnterCriticalSection")
            | ("ntdll.dll", "RtlTryEnterCriticalSection") => {
                let p = args[0];
                if p != 0 {
                    let lock_cnt = self.read_u32_raw(p + 4).unwrap_or(u32::MAX);
                    let rec_cnt = self.read_u32_raw(p + 8).unwrap_or(0);
                    self.write_u32(p + 4, lock_cnt.wrapping_add(1));
                    self.write_u32(p + 8, rec_cnt.wrapping_add(1));
                    self.write_u32(p + 12, THREAD_ID);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "LeaveCriticalSection")
            | ("ntdll.dll", "RtlLeaveCriticalSection") => {
                let p = args[0];
                if p != 0 {
                    let lock_cnt = self.read_u32_raw(p + 4).unwrap_or(0);
                    let rec_cnt = self.read_u32_raw(p + 8).unwrap_or(1);
                    let new_rec = rec_cnt.saturating_sub(1);
                    self.write_u32(p + 4, lock_cnt.wrapping_sub(1));
                    self.write_u32(p + 8, new_rec);
                    if new_rec == 0 {
                        self.write_u32(p + 12, 0);
                    }
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "SetCriticalSectionSpinCount") => {
                let p = args[0];
                let old = if p != 0 {
                    let prev = self.read_u32_raw(p + 20).unwrap_or(0);
                    self.write_u32(p + 20, args[1]);
                    prev
                } else {
                    0
                };
                DispatchResult::Stdcall { arg_count: 2, eax: old, edx: None }
            }
            ("kernel32.dll", "InitializeSRWLock") | ("ntdll.dll", "RtlInitializeSRWLock") => {
                if args[0] != 0 {
                    self.write_u32(args[0], 0);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "AcquireSRWLockExclusive")
            | ("ntdll.dll", "RtlAcquireSRWLockExclusive") => {
                if args[0] != 0 {
                    self.write_u32(args[0], 1);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "ReleaseSRWLockExclusive")
            | ("ntdll.dll", "RtlReleaseSRWLockExclusive") => {
                if args[0] != 0 {
                    self.write_u32(args[0], 0);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "AcquireSRWLockShared")
            | ("ntdll.dll", "RtlAcquireSRWLockShared") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "ReleaseSRWLockShared")
            | ("ntdll.dll", "RtlReleaseSRWLockShared") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "InitializeConditionVariable")
            | ("ntdll.dll", "RtlInitializeConditionVariable") => {
                if args[0] != 0 {
                    self.write_u32(args[0], 0);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "WakeConditionVariable")
            | ("kernel32.dll", "WakeAllConditionVariable")
            | ("ntdll.dll", "RtlWakeConditionVariable")
            | ("ntdll.dll", "RtlWakeAllConditionVariable") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "CreateEventW") | ("kernel32.dll", "CreateEventA") => {
                let manual_reset = args[1] != 0;
                let signaled = args[2] != 0;
                let h = self.next_sync_handle;
                self.next_sync_handle += 4;
                self.events.insert(h, (manual_reset, signaled));
                self.last_error = ERROR_SUCCESS;
                DispatchResult::Stdcall { arg_count: 4, eax: h, edx: None }
            }
            ("kernel32.dll", "CreateEventExW") | ("kernel32.dll", "CreateEventExA") => {
                let flags = args[2];
                let manual_reset = (flags & 1) != 0;
                let signaled = (flags & 2) != 0;
                let h = self.next_sync_handle;
                self.next_sync_handle += 4;
                self.events.insert(h, (manual_reset, signaled));
                self.last_error = ERROR_SUCCESS;
                DispatchResult::Stdcall { arg_count: 4, eax: h, edx: None }
            }
            ("kernel32.dll", "SetEvent") => {
                if let Some((_, sig)) = self.events.get_mut(&args[0]) {
                    *sig = true;
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "ResetEvent") => {
                if let Some((_, sig)) = self.events.get_mut(&args[0]) {
                    *sig = false;
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "PulseEvent") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "CreateMutexW") | ("kernel32.dll", "CreateMutexA") => {
                let h = self.next_sync_handle;
                self.next_sync_handle += 4;
                self.events.insert(h, (false, true));
                self.last_error = ERROR_SUCCESS;
                DispatchResult::Stdcall { arg_count: 3, eax: h, edx: None }
            }
            ("kernel32.dll", "ReleaseMutex") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "CreateSemaphoreW") | ("kernel32.dll", "CreateSemaphoreA") => {
                let h = self.next_sync_handle;
                self.next_sync_handle += 4;
                self.events.insert(h, (false, args[1] > 0));
                self.last_error = ERROR_SUCCESS;
                DispatchResult::Stdcall { arg_count: 4, eax: h, edx: None }
            }
            ("kernel32.dll", "ReleaseSemaphore") => {
                if args[2] != 0 {
                    self.write_u32(args[2], 1);
                }
                DispatchResult::Stdcall { arg_count: 3, eax: 1, edx: None }
            }
            ("kernel32.dll", "WaitForSingleObject") => {
                if let Some((manual, sig)) = self.events.get_mut(&args[0]) {
                    if !*manual {
                        *sig = false;
                    }
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None } // WAIT_OBJECT_0
            }
            ("kernel32.dll", "WaitForMultipleObjects") => {
                DispatchResult::Stdcall { arg_count: 4, eax: 0, edx: None } // WAIT_OBJECT_0
            }
            ("kernel32.dll", "InitOnceBeginInitialize") => {
                // Single-threaded: report pending (fPending=1) so caller runs initializer once.
                let lp_init = args[0];
                let state = self.read_u32_raw(lp_init).unwrap_or(0);
                if (state & 1) != 0 {
                    // Already completed.
                    if args[2] != 0 { self.write_u32(args[2], 0); }
                    if args[3] != 0 { self.write_u32(args[3], state & !3); }
                    DispatchResult::Stdcall { arg_count: 4, eax: 1, edx: None }
                } else {
                    if args[2] != 0 { self.write_u32(args[2], 1); }
                    DispatchResult::Stdcall { arg_count: 4, eax: 1, edx: None }
                }
            }
            ("kernel32.dll", "InitOnceComplete") => {
                let lp_init = args[0];
                let ctx = args[2];
                if lp_init != 0 {
                    self.write_u32(lp_init, (ctx & !3) | 2);
                }
                DispatchResult::Stdcall { arg_count: 3, eax: 1, edx: None }
            }

            // === Module Loading & Symbol Resolution ===
            ("kernel32.dll", "GetModuleHandleA") => {
                if args[0] == 0 {
                    DispatchResult::Stdcall { arg_count: 1, eax: self.exe_base, edx: None }
                } else if let Some(name) = self.read_cstr(args[0]) {
                    let norm = normalize_dll_name(&name);
                    if let Some(m) = self.modules_by_name.get(&norm) {
                        DispatchResult::Stdcall { arg_count: 1, eax: m.base, edx: None }
                    } else {
                        let h = self.get_or_create_host_handle(&name);
                        DispatchResult::Stdcall { arg_count: 1, eax: h, edx: None }
                    }
                } else {
                    self.last_error = ERROR_MOD_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "GetModuleHandleW") => {
                if args[0] == 0 {
                    DispatchResult::Stdcall { arg_count: 1, eax: self.exe_base, edx: None }
                } else if let Some(name) = self.read_wstr(args[0]) {
                    let norm = normalize_dll_name(&name);
                    if let Some(m) = self.modules_by_name.get(&norm) {
                        DispatchResult::Stdcall { arg_count: 1, eax: m.base, edx: None }
                    } else {
                        let h = self.get_or_create_host_handle(&name);
                        DispatchResult::Stdcall { arg_count: 1, eax: h, edx: None }
                    }
                } else {
                    self.last_error = ERROR_MOD_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "GetModuleHandleExW") => {
                let flags = args[0];
                let name_ptr = args[1];
                let out_ptr = args[2];
                let handle = if (flags & 0x04) != 0 {
                    // GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS
                    self.modules_by_name
                        .values()
                        .find(|m| name_ptr >= m.base && name_ptr < m.base + m.size)
                        .map(|m| m.base)
                        .unwrap_or(self.exe_base)
                } else if name_ptr == 0 {
                    self.exe_base
                } else if let Some(name) = self.read_wstr(name_ptr) {
                    let norm = normalize_dll_name(&name);
                    self.modules_by_name
                        .get(&norm)
                        .map(|m| m.base)
                        .unwrap_or_else(|| self.get_or_create_host_handle(&name))
                } else {
                    0
                };
                if out_ptr != 0 {
                    self.write_u32(out_ptr, handle);
                }
                let ok = if handle != 0 { 1 } else { self.last_error = ERROR_MOD_NOT_FOUND; 0 };
                DispatchResult::Stdcall { arg_count: 3, eax: ok, edx: None }
            }
            ("kernel32.dll", "GetModuleHandleExA") => {
                let flags = args[0];
                let name_ptr = args[1];
                let out_ptr = args[2];
                let handle = if (flags & 0x04) != 0 {
                    self.modules_by_name
                        .values()
                        .find(|m| name_ptr >= m.base && name_ptr < m.base + m.size)
                        .map(|m| m.base)
                        .unwrap_or(self.exe_base)
                } else if name_ptr == 0 {
                    self.exe_base
                } else if let Some(name) = self.read_cstr(name_ptr) {
                    let norm = normalize_dll_name(&name);
                    self.modules_by_name
                        .get(&norm)
                        .map(|m| m.base)
                        .unwrap_or_else(|| self.get_or_create_host_handle(&name))
                } else {
                    0
                };
                if out_ptr != 0 {
                    self.write_u32(out_ptr, handle);
                }
                let ok = if handle != 0 { 1 } else { self.last_error = ERROR_MOD_NOT_FOUND; 0 };
                DispatchResult::Stdcall { arg_count: 3, eax: ok, edx: None }
            }
            ("kernel32.dll", "GetModuleFileNameA") => {
                let hmod = if args[0] == 0 { self.exe_base } else { args[0] };
                let buf = args[1];
                let size = args[2] as usize;
                let path = self
                    .modules_by_base
                    .get(&hmod)
                    .and_then(|n| self.modules_by_name.get(n))
                    .map(|m| m.full_path_win.clone())
                    .or_else(|| self.host_dll_by_handle.get(&hmod).map(|d| format!(r"C:\Windows\System32\{d}")))
                    .unwrap_or_else(|| WIN_EXE_PATH.to_string());
                let bytes = path.as_bytes();
                let copy_len = bytes.len().min(size.saturating_sub(1));
                if buf != 0 && size > 0 {
                    self.write_bytes_unchecked(buf, &bytes[..copy_len]);
                    self.write_bytes_unchecked(buf + copy_len as u32, &[0]);
                }
                DispatchResult::Stdcall { arg_count: 3, eax: copy_len as u32, edx: None }
            }
            ("kernel32.dll", "GetModuleFileNameW") => {
                let hmod = if args[0] == 0 { self.exe_base } else { args[0] };
                let buf = args[1];
                let size = args[2] as usize;
                let path = self
                    .modules_by_base
                    .get(&hmod)
                    .and_then(|n| self.modules_by_name.get(n))
                    .map(|m| m.full_path_win.clone())
                    .or_else(|| self.host_dll_by_handle.get(&hmod).map(|d| format!(r"C:\Windows\System32\{d}")))
                    .unwrap_or_else(|| WIN_EXE_PATH.to_string());
                let units: Vec<u16> = path.encode_utf16().collect();
                let copy_len = units.len().min(size.saturating_sub(1));
                if buf != 0 && size > 0 {
                    for (i, u) in units[..copy_len].iter().enumerate() {
                        self.write_u16(buf + (i as u32) * 2, *u);
                    }
                    self.write_u16(buf + (copy_len as u32) * 2, 0);
                }
                DispatchResult::Stdcall { arg_count: 3, eax: copy_len as u32, edx: None }
            }
            ("kernel32.dll", "LoadLibraryA") => {
                if let Some(name) = self.read_cstr(args[0]) {
                    let norm = normalize_dll_name(&name);
                    let h = self
                        .modules_by_name
                        .get(&norm)
                        .map(|m| m.base)
                        .unwrap_or_else(|| self.get_or_create_host_handle(&name));
                    DispatchResult::Stdcall { arg_count: 1, eax: h, edx: None }
                } else {
                    self.last_error = ERROR_MOD_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "LoadLibraryW") => {
                if let Some(name) = self.read_wstr(args[0]) {
                    let norm = normalize_dll_name(&name);
                    let h = self
                        .modules_by_name
                        .get(&norm)
                        .map(|m| m.base)
                        .unwrap_or_else(|| self.get_or_create_host_handle(&name));
                    DispatchResult::Stdcall { arg_count: 1, eax: h, edx: None }
                } else {
                    self.last_error = ERROR_MOD_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "LoadLibraryExW") => {
                if let Some(name) = self.read_wstr(args[0]) {
                    let norm = normalize_dll_name(&name);
                    let h = self
                        .modules_by_name
                        .get(&norm)
                        .map(|m| m.base)
                        .unwrap_or_else(|| self.get_or_create_host_handle(&name));
                    DispatchResult::Stdcall { arg_count: 3, eax: h, edx: None }
                } else {
                    self.last_error = ERROR_MOD_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 3, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "LoadLibraryExA") => {
                if let Some(name) = self.read_cstr(args[0]) {
                    let norm = normalize_dll_name(&name);
                    let h = self
                        .modules_by_name
                        .get(&norm)
                        .map(|m| m.base)
                        .unwrap_or_else(|| self.get_or_create_host_handle(&name));
                    DispatchResult::Stdcall { arg_count: 3, eax: h, edx: None }
                } else {
                    self.last_error = ERROR_MOD_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 3, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "FreeLibrary") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "GetProcAddress") => {
                let hmod = args[0];
                let proc_arg = args[1];
                // Check if real mapped PE module first.
                if let Some(mod_name) = self.modules_by_base.get(&hmod).cloned() {
                    if let Some(m) = self.modules_by_name.get(&mod_name) {
                        let va = if proc_arg <= 0xFFFF {
                            m.ordinal_exports.get(&(proc_arg as u16)).copied()
                        } else if let Some(sym_name) = self.read_cstr(proc_arg) {
                            m.exports.get(&sym_name).copied()
                        } else {
                            None
                        };
                        if let Some(addr) = va {
                            return DispatchResult::Stdcall { arg_count: 2, eax: addr, edx: None };
                        }
                        self.last_error = ERROR_PROC_NOT_FOUND;
                        return DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None };
                    }
                }
                // Host DLL: dynamically allocate a thunk so execution routes right back here!
                let host_dll = self
                    .host_dll_by_handle
                    .get(&hmod)
                    .cloned()
                    .unwrap_or_else(|| "KERNEL32.dll".to_string());
                let sym_name = if proc_arg <= 0xFFFF {
                    format!("#{proc_arg}")
                } else if let Some(s) = self.read_cstr(proc_arg) {
                    s
                } else {
                    self.last_error = ERROR_PROC_NOT_FOUND;
                    return DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None };
                };
                let caller = info.caller_module.clone();
                let thunk = self.get_or_alloc_thunk(&caller, &host_dll, &sym_name, 0);
                DispatchResult::Stdcall { arg_count: 2, eax: thunk, edx: None }
            }

            // === Command Line, Environment, StartupInfo, Std Handles ===
            ("kernel32.dll", "GetCommandLineA") => {
                DispatchResult::Stdcall { arg_count: 0, eax: self.cmdline_a, edx: None }
            }
            ("kernel32.dll", "GetCommandLineW") => {
                DispatchResult::Stdcall { arg_count: 0, eax: self.cmdline_w, edx: None }
            }
            ("kernel32.dll", "GetEnvironmentStrings") => {
                DispatchResult::Stdcall { arg_count: 0, eax: self.env_a, edx: None }
            }
            ("kernel32.dll", "GetEnvironmentStringsW") => {
                DispatchResult::Stdcall { arg_count: 0, eax: self.env_w, edx: None }
            }
            ("kernel32.dll", "FreeEnvironmentStringsA")
            | ("kernel32.dll", "FreeEnvironmentStringsW") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
            }
            ("kernel32.dll", "GetEnvironmentVariableA") => {
                let name = self.read_cstr(args[0]).unwrap_or_default();
                let key = name.to_ascii_uppercase();
                let val = self.env_vars.iter().find(|(k, _)| k.to_ascii_uppercase() == key).map(|(_, v)| v.clone());
                if let Some(v) = val {
                    let bytes = v.as_bytes();
                    let sz = args[2] as usize;
                    if sz <= bytes.len() {
                        DispatchResult::Stdcall { arg_count: 3, eax: (bytes.len() + 1) as u32, edx: None }
                    } else {
                        if args[1] != 0 {
                            self.write_bytes_unchecked(args[1], bytes);
                            self.write_bytes_unchecked(args[1] + bytes.len() as u32, &[0]);
                        }
                        DispatchResult::Stdcall { arg_count: 3, eax: bytes.len() as u32, edx: None }
                    }
                } else {
                    self.last_error = ERROR_ENVVAR_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 3, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "GetEnvironmentVariableW") => {
                let name = self.read_wstr(args[0]).unwrap_or_default();
                let key = name.to_ascii_uppercase();
                let val = self.env_vars.iter().find(|(k, _)| k.to_ascii_uppercase() == key).map(|(_, v)| v.clone());
                if let Some(v) = val {
                    let units: Vec<u16> = v.encode_utf16().collect();
                    let sz = args[2] as usize;
                    if sz <= units.len() {
                        DispatchResult::Stdcall { arg_count: 3, eax: (units.len() + 1) as u32, edx: None }
                    } else {
                        if args[1] != 0 {
                            for (i, u) in units.iter().enumerate() {
                                self.write_u16(args[1] + (i as u32) * 2, *u);
                            }
                            self.write_u16(args[1] + (units.len() as u32) * 2, 0);
                        }
                        DispatchResult::Stdcall { arg_count: 3, eax: units.len() as u32, edx: None }
                    }
                } else {
                    self.last_error = ERROR_ENVVAR_NOT_FOUND;
                    DispatchResult::Stdcall { arg_count: 3, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "SetEnvironmentVariableW") => {
                if let Some(name) = self.read_wstr(args[0]) {
                    if args[1] == 0 {
                        self.env_vars.remove(&name);
                    } else if let Some(val) = self.read_wstr(args[1]) {
                        self.env_vars.insert(name, val);
                    }
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
            }
            ("kernel32.dll", "GetStartupInfoA") | ("kernel32.dll", "GetStartupInfoW") => {
                let p = args[0];
                if p != 0 {
                    self.zero_bytes(p, 68);
                    self.write_u32(p, 68); // cb = sizeof(STARTUPINFO)
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "GetStdHandle") => {
                let h = match args[0] as i32 {
                    -10 => STDIN_HANDLE,
                    -11 => STDOUT_HANDLE,
                    -12 => STDERR_HANDLE,
                    _ => u32::MAX,
                };
                DispatchResult::Stdcall { arg_count: 1, eax: h, edx: None }
            }
            ("kernel32.dll", "GetFileType") => {
                let ft = match args[0] {
                    STDIN_HANDLE | STDOUT_HANDLE | STDERR_HANDLE => FILE_TYPE_CHAR,
                    h if self.files.contains_key(&h) => FILE_TYPE_DISK,
                    _ => FILE_TYPE_UNKNOWN,
                };
                DispatchResult::Stdcall { arg_count: 1, eax: ft, edx: None }
            }

            // === Code Pages, Strings & Locale ===
            ("kernel32.dll", "GetACP") => {
                DispatchResult::Stdcall { arg_count: 0, eax: 1252, edx: None }
            }
            ("kernel32.dll", "GetOEMCP") => {
                DispatchResult::Stdcall { arg_count: 0, eax: 437, edx: None }
            }
            ("kernel32.dll", "IsValidCodePage") => {
                let valid = matches!(args[0], 0 | 437 | 1252 | 65000 | 65001);
                DispatchResult::Stdcall { arg_count: 1, eax: valid as u32, edx: None }
            }
            ("kernel32.dll", "GetCPInfo") => {
                let p = args[1];
                if p != 0 {
                    self.zero_bytes(p, 20);
                    let max_char = if args[0] == 65001 { 4 } else { 1 };
                    self.write_u32(p + 0, max_char);
                    self.write_bytes_unchecked(p + 4, &[b'?', 0]);
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
            }
            ("kernel32.dll", "MultiByteToWideChar") => {
                let _cp = args[0];
                let _flags = args[1];
                let src_ptr = args[2];
                let src_len = args[3] as i32;
                let dst_ptr = args[4];
                let dst_len = args[5] as i32;
                let bytes = if src_len < 0 {
                    let mut v = Vec::new();
                    for i in 0..65536u32 {
                        let b = self.read_u8_raw(src_ptr.wrapping_add(i)).unwrap_or(0);
                        v.push(b);
                        if b == 0 { break; }
                    }
                    v
                } else {
                    self.read_bytes_raw(src_ptr, src_len as usize).unwrap_or_default()
                };
                let s = String::from_utf8_lossy(&bytes);
                let units: Vec<u16> = s.encode_utf16().collect();
                if dst_len == 0 {
                    DispatchResult::Stdcall { arg_count: 6, eax: units.len() as u32, edx: None }
                } else if (dst_len as usize) < units.len() {
                    self.last_error = ERROR_INSUFFICIENT_BUFFER;
                    DispatchResult::Stdcall { arg_count: 6, eax: 0, edx: None }
                } else {
                    for (i, u) in units.iter().enumerate() {
                        self.write_u16(dst_ptr + (i as u32) * 2, *u);
                    }
                    DispatchResult::Stdcall { arg_count: 6, eax: units.len() as u32, edx: None }
                }
            }
            ("kernel32.dll", "WideCharToMultiByte") => {
                let _cp = args[0];
                let _flags = args[1];
                let src_ptr = args[2];
                let src_len = args[3] as i32;
                let dst_ptr = args[4];
                let dst_len = args[5] as i32;
                let units = if src_len < 0 {
                    let mut v = Vec::new();
                    for i in 0..65536u32 {
                        let u = self.read_u16_raw(src_ptr.wrapping_add(i * 2)).unwrap_or(0);
                        v.push(u);
                        if u == 0 { break; }
                    }
                    v
                } else {
                    let mut v = Vec::with_capacity(src_len as usize);
                    for i in 0..src_len as u32 {
                        v.push(self.read_u16_raw(src_ptr.wrapping_add(i * 2)).unwrap_or(0));
                    }
                    v
                };
                let s = String::from_utf16_lossy(&units);
                let bytes = s.as_bytes();
                if dst_len == 0 {
                    DispatchResult::Stdcall { arg_count: 8, eax: bytes.len() as u32, edx: None }
                } else if (dst_len as usize) < bytes.len() {
                    self.last_error = ERROR_INSUFFICIENT_BUFFER;
                    DispatchResult::Stdcall { arg_count: 8, eax: 0, edx: None }
                } else {
                    self.write_bytes_unchecked(dst_ptr, bytes);
                    DispatchResult::Stdcall { arg_count: 8, eax: bytes.len() as u32, edx: None }
                }
            }
            ("kernel32.dll", "GetStringTypeW") => {
                let src_ptr = args[1];
                let count = args[2] as i32;
                let out_ptr = args[3];
                let n = if count < 0 {
                    let mut c = 0usize;
                    while self.read_u16_raw(src_ptr + (c as u32) * 2).unwrap_or(0) != 0 {
                        c += 1;
                    }
                    c + 1
                } else {
                    count as usize
                };
                for i in 0..n {
                    let ch = self.read_u16_raw(src_ptr + (i as u32) * 2).unwrap_or(0);
                    let mut ctype = 0u16;
                    if ch < 0x80 {
                        let c = ch as u8;
                        if c.is_ascii_uppercase() { ctype |= 0x0001 | 0x0100; }
                        if c.is_ascii_lowercase() { ctype |= 0x0002 | 0x0100; }
                        if c.is_ascii_digit() { ctype |= 0x0004 | 0x0080; }
                        if c.is_ascii_hexdigit() { ctype |= 0x0080; }
                        if c.is_ascii_whitespace() { ctype |= 0x0008; }
                        if c.is_ascii_punctuation() { ctype |= 0x0010; }
                        if c.is_ascii_control() { ctype |= 0x0020; }
                        if c == b' ' || c == b'\t' { ctype |= 0x0040; }
                    } else if let Some(ch_u) = char::from_u32(ch as u32) {
                        if ch_u.is_uppercase() { ctype |= 0x0001 | 0x0100; }
                        if ch_u.is_lowercase() { ctype |= 0x0002 | 0x0100; }
                        if ch_u.is_numeric() { ctype |= 0x0004; }
                        if ch_u.is_whitespace() { ctype |= 0x0008; }
                    }
                    if out_ptr != 0 {
                        self.write_u16(out_ptr + (i as u32) * 2, ctype);
                    }
                }
                DispatchResult::Stdcall { arg_count: 4, eax: 1, edx: None }
            }
            ("kernel32.dll", "LCMapStringW") => {
                let flags = args[1];
                let src = args[2];
                let src_len = args[3] as i32;
                let dst = args[4];
                let dst_len = args[5] as i32;
                let n = if src_len < 0 {
                    let mut c = 0u32;
                    while self.read_u16_raw(src + c * 2).unwrap_or(0) != 0 { c += 1; }
                    c + 1
                } else {
                    src_len as u32
                };
                if dst_len == 0 {
                    DispatchResult::Stdcall { arg_count: 6, eax: n, edx: None }
                } else {
                    for i in 0..n.min(dst_len as u32) {
                        let mut u = self.read_u16_raw(src + i * 2).unwrap_or(0);
                        if (flags & 0x100) != 0 && u < 128 {
                            u = (u as u8).to_ascii_lowercase() as u16;
                        } else if (flags & 0x200) != 0 && u < 128 {
                            u = (u as u8).to_ascii_uppercase() as u16;
                        }
                        self.write_u16(dst + i * 2, u);
                    }
                    DispatchResult::Stdcall { arg_count: 6, eax: n.min(dst_len as u32), edx: None }
                }
            }
            ("kernel32.dll", "GetUserDefaultLCID") | ("kernel32.dll", "GetSystemDefaultLCID") => {
                DispatchResult::Stdcall { arg_count: 0, eax: 0x0409, edx: None } // en-US
            }
            ("kernel32.dll", "GetLocaleInfoW") => {
                let val = "en-US";
                let units: Vec<u16> = val.encode_utf16().chain(std::iter::once(0)).collect();
                let dst = args[2];
                let cap = args[3] as usize;
                if cap == 0 {
                    DispatchResult::Stdcall { arg_count: 4, eax: units.len() as u32, edx: None }
                } else {
                    let n = units.len().min(cap);
                    for (i, u) in units[..n].iter().enumerate() {
                        self.write_u16(dst + (i as u32) * 2, *u);
                    }
                    DispatchResult::Stdcall { arg_count: 4, eax: n as u32, edx: None }
                }
            }

            // === Exception Handling & Vectored Handlers ===
            ("kernel32.dll", "SetUnhandledExceptionFilter") => {
                let prev = self.unhandled_filter;
                self.unhandled_filter = args[0];
                DispatchResult::Stdcall { arg_count: 1, eax: prev, edx: None }
            }
            ("kernel32.dll", "UnhandledExceptionFilter") => {
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None } // EXCEPTION_CONTINUE_SEARCH
            }
            ("kernel32.dll", "AddVectoredExceptionHandler") => {
                let h = self.next_veh_handle;
                self.next_veh_handle += 1;
                if args[0] != 0 {
                    self.veh_list.insert(0, (h, args[1]));
                } else {
                    self.veh_list.push((h, args[1]));
                }
                DispatchResult::Stdcall { arg_count: 2, eax: h, edx: None }
            }
            ("kernel32.dll", "RemoveVectoredExceptionHandler") => {
                let before = self.veh_list.len();
                self.veh_list.retain(|(h, _)| *h != args[0]);
                DispatchResult::Stdcall { arg_count: 1, eax: (self.veh_list.len() < before) as u32, edx: None }
            }
            ("kernel32.dll", "RtlPcToFileHeader") | ("ntdll.dll", "RtlPcToFileHeader") => {
                let pc = args[0];
                let out_ptr = args[1];
                let base = self
                    .modules_by_name
                    .values()
                    .find(|m| pc >= m.base && pc < m.base + m.size)
                    .map(|m| m.base)
                    .unwrap_or(0);
                if out_ptr != 0 {
                    self.write_u32(out_ptr, base);
                }
                DispatchResult::Stdcall { arg_count: 2, eax: base, edx: None }
            }

            // === Debug Output ===
            ("kernel32.dll", "OutputDebugStringA") => {
                if let Some(s) = self.read_cstr(args[0]) {
                    self.debug_output.push(s);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "OutputDebugStringW") => {
                if let Some(s) = self.read_wstr(args[0]) {
                    self.debug_output.push(s);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }

            // === Filesystem (mapped to real staged RobloxStudio directory) ===
            ("kernel32.dll", "CloseHandle") => {
                let h = args[0];
                if self.files.remove(&h).is_some() {
                    DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
                } else {
                    DispatchResult::Stdcall { arg_count: 1, eax: 1, edx: None }
                }
            }
            ("kernel32.dll", "GetFileAttributesW") => {
                if let Some(p) = self.read_wstr(args[0]).and_then(|w| self.map_win_path(&w)) {
                    if p.is_dir() {
                        return DispatchResult::Stdcall { arg_count: 1, eax: 0x10, edx: None };
                    } else if p.is_file() {
                        return DispatchResult::Stdcall { arg_count: 1, eax: 0x80, edx: None };
                    }
                }
                self.last_error = ERROR_FILE_NOT_FOUND;
                DispatchResult::Stdcall { arg_count: 1, eax: u32::MAX, edx: None }
            }
            ("kernel32.dll", "GetFileAttributesA") => {
                if let Some(p) = self.read_cstr(args[0]).and_then(|s| self.map_win_path(&s)) {
                    if p.is_dir() {
                        return DispatchResult::Stdcall { arg_count: 1, eax: 0x10, edx: None };
                    } else if p.is_file() {
                        return DispatchResult::Stdcall { arg_count: 1, eax: 0x80, edx: None };
                    }
                }
                self.last_error = ERROR_FILE_NOT_FOUND;
                DispatchResult::Stdcall { arg_count: 1, eax: u32::MAX, edx: None }
            }
            ("kernel32.dll", "CreateFileW") => {
                if let Some(p) = self.read_wstr(args[0]).and_then(|w| self.map_win_path(&w)) {
                    if let Ok(data) = fs::read(&p) {
                        let h = self.next_file_handle;
                        self.next_file_handle += 4;
                        self.files.insert(h, OpenFile { path: p, data, pos: 0 });
                        return DispatchResult::Stdcall { arg_count: 7, eax: h, edx: None };
                    }
                }
                self.last_error = ERROR_FILE_NOT_FOUND;
                DispatchResult::Stdcall { arg_count: 7, eax: u32::MAX, edx: None }
            }
            ("kernel32.dll", "CreateFileA") => {
                if let Some(p) = self.read_cstr(args[0]).and_then(|s| self.map_win_path(&s)) {
                    if let Ok(data) = fs::read(&p) {
                        let h = self.next_file_handle;
                        self.next_file_handle += 4;
                        self.files.insert(h, OpenFile { path: p, data, pos: 0 });
                        return DispatchResult::Stdcall { arg_count: 7, eax: h, edx: None };
                    }
                }
                self.last_error = ERROR_FILE_NOT_FOUND;
                DispatchResult::Stdcall { arg_count: 7, eax: u32::MAX, edx: None }
            }
            ("kernel32.dll", "ReadFile") => {
                let h = args[0];
                let buf = args[1];
                let to_read = args[2] as usize;
                let read_ptr = args[3];
                if let Some(f) = self.files.get_mut(&h) {
                    let avail = f.data.len().saturating_sub(f.pos);
                    let n = to_read.min(avail);
                    let chunk = f.data[f.pos..f.pos + n].to_vec();
                    f.pos += n;
                    self.write_bytes_unchecked(buf, &chunk);
                    if read_ptr != 0 {
                        self.write_u32(read_ptr, n as u32);
                    }
                    DispatchResult::Stdcall { arg_count: 5, eax: 1, edx: None }
                } else {
                    self.last_error = ERROR_INVALID_HANDLE;
                    DispatchResult::Stdcall { arg_count: 5, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "GetFileSizeEx") => {
                if let Some(f) = self.files.get(&args[0]) {
                    self.write_u64(args[1], f.data.len() as u64);
                    DispatchResult::Stdcall { arg_count: 2, eax: 1, edx: None }
                } else {
                    self.last_error = ERROR_INVALID_HANDLE;
                    DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None }
                }
            }
            ("kernel32.dll", "WriteFile") => {
                let h = args[0];
                let buf = args[1];
                let len = args[2] as usize;
                let written_ptr = args[3];
                if h == STDOUT_HANDLE || h == STDERR_HANDLE {
                    if let Some(data) = self.read_bytes_raw(buf, len) {
                        self.debug_output.push(String::from_utf8_lossy(&data).into_owned());
                    }
                    if written_ptr != 0 {
                        self.write_u32(written_ptr, len as u32);
                    }
                    DispatchResult::Stdcall { arg_count: 5, eax: 1, edx: None }
                } else {
                    self.last_error = ERROR_INVALID_HANDLE;
                    DispatchResult::Stdcall { arg_count: 5, eax: 0, edx: None }
                }
            }

            // === Synchronized / Atomics / SList ===
            ("kernel32.dll", "InitializeSListHead") | ("ntdll.dll", "RtlInitializeSListHead") => {
                if args[0] != 0 {
                    self.write_u64(args[0], 0);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }
            ("kernel32.dll", "InterlockedFlushSList") | ("ntdll.dll", "RtlInterlockedFlushSList") => {
                let first = if args[0] != 0 {
                    let prev = self.read_u32_raw(args[0]).unwrap_or(0);
                    self.write_u64(args[0], 0);
                    prev
                } else {
                    0
                };
                DispatchResult::Stdcall { arg_count: 1, eax: first, edx: None }
            }
            ("kernel32.dll", "QueryDepthSList") | ("ntdll.dll", "RtlQueryDepthSList") => {
                let depth = if args[0] != 0 {
                    self.read_u16_raw(args[0] + 4).unwrap_or(0) as u32
                } else {
                    0
                };
                DispatchResult::Stdcall { arg_count: 1, eax: depth, edx: None }
            }
            ("kernel32.dll", "InterlockedIncrement") => {
                let cur = self.read_u32_raw(args[0]).unwrap_or(0).wrapping_add(1);
                self.write_u32(args[0], cur);
                DispatchResult::Stdcall { arg_count: 1, eax: cur, edx: None }
            }
            ("kernel32.dll", "InterlockedDecrement") => {
                let cur = self.read_u32_raw(args[0]).unwrap_or(0).wrapping_sub(1);
                self.write_u32(args[0], cur);
                DispatchResult::Stdcall { arg_count: 1, eax: cur, edx: None }
            }
            ("kernel32.dll", "InterlockedExchange") => {
                let prev = self.read_u32_raw(args[0]).unwrap_or(0);
                self.write_u32(args[0], args[1]);
                DispatchResult::Stdcall { arg_count: 2, eax: prev, edx: None }
            }
            ("kernel32.dll", "InterlockedCompareExchange") => {
                let prev = self.read_u32_raw(args[0]).unwrap_or(0);
                if prev == args[2] {
                    self.write_u32(args[0], args[1]);
                }
                DispatchResult::Stdcall { arg_count: 3, eax: prev, edx: None }
            }

            // === MSVC UCRT Startup & Runtime ===
            (d, "_initterm_e") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let first = args[0];
                let last = args[1];
                let caller_ret = self.read_u32_raw(esp).unwrap_or(0);
                self.initterm_stack.push(InitTermFrame {
                    caller_ret,
                    caller_esp: esp,
                    is_e: true,
                    cur_ptr: first,
                    end_ptr: last,
                });
                self.advance_initterm(cpu, 0);
                DispatchResult::Redirect
            }
            (d, "_initterm") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let first = args[0];
                let last = args[1];
                let caller_ret = self.read_u32_raw(esp).unwrap_or(0);
                self.initterm_stack.push(InitTermFrame {
                    caller_ret,
                    caller_esp: esp,
                    is_e: false,
                    cur_ptr: first,
                    end_ptr: last,
                });
                self.advance_initterm(cpu, 0);
                DispatchResult::Redirect
            }
            (d, "_initialize_onexit_table") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let table = args[0];
                if table != 0 {
                    self.write_u32(table + 0, u32::MAX); // _first
                    self.write_u32(table + 4, u32::MAX); // _last
                    self.write_u32(table + 8, u32::MAX); // _end
                    self.onexit_entries.insert(table, Vec::new());
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_register_onexit_function") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                self.onexit_entries.entry(args[0]).or_default().push(args[1]);
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_execute_onexit_table") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_crt_atexit") | (d, "atexit") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                self.atexit_entries.push(args[0]);
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_register_thread_local_exe_atexit_callback") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                self.thread_local_atexit_cb = args[0];
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_configure_narrow_argv") | (d, "_configure_wide_argv") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_initialize_narrow_environment") | (d, "_initialize_wide_environment") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_get_initial_narrow_environment") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.envp_a_ptr }
            }
            (d, "_get_initial_wide_environment") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.envp_w_ptr }
            }
            (d, "__p___argc") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.argc_ptr }
            }
            (d, "__p___argv") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.argv_ptr }
            }
            (d, "__p___wargv") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.wargv_ptr }
            }
            (d, "__p__commode") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.commode_ptr }
            }
            (d, "__p__fmode") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.fmode_ptr }
            }
            (d, "_set_app_type") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                self.app_type = args[0];
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_set_fmode") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                if self.fmode_ptr != 0 {
                    self.write_u32(self.fmode_ptr, args[0]);
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_set_new_mode") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let prev = self.new_mode;
                self.new_mode = args[0];
                DispatchResult::Cdecl { eax: prev }
            }
            (d, "_configthreadlocale") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 2 } // _DISABLE_PER_THREAD_LOCALE
            }
            (d, "__setusermatherr") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                self.matherr_cb = args[0];
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "__acrt_iob_func") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let idx = args[0].min(2);
                DispatchResult::Cdecl { eax: self.iob_base + idx * 48 }
            }
            (d, "__stdio_common_vfprintf") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                // (uint64 options, FILE* stream, const char* fmt, _locale_t locale, va_list arglist)
                // args[0..1] = options (u64), args[2] = stream, args[3] = fmt, args[4] = locale, args[5] = arglist
                let fmt = self.read_cstr(args[3]).unwrap_or_default();
                let formatted = self.format_printf_c(&fmt, args[5]);
                let len = formatted.len() as u32;
                self.debug_output.push(formatted);
                DispatchResult::Cdecl { eax: len }
            }
            (d, "__stdio_common_vsprintf") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                // (uint64 options, char* buf, size_t count, const char* fmt, _locale_t locale, va_list arglist)
                let buf = args[2];
                let count = args[3] as usize;
                let fmt = self.read_cstr(args[4]).unwrap_or_default();
                let formatted = self.format_printf_c(&fmt, args[6]);
                if buf != 0 && count > 0 {
                    let bytes = formatted.as_bytes();
                    let n = bytes.len().min(count.saturating_sub(1));
                    self.write_bytes_unchecked(buf, &bytes[..n]);
                    self.write_bytes_unchecked(buf + n as u32, &[0]);
                }
                DispatchResult::Cdecl { eax: formatted.len() as u32 }
            }
            (d, "__stdio_common_vsnprintf_s") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let buf = args[2];
                let count = args[3] as usize;
                let _max_count = args[4] as usize;
                let fmt = self.read_cstr(args[5]).unwrap_or_default();
                let formatted = self.format_printf_c(&fmt, args[7]);
                if buf != 0 && count > 0 {
                    let bytes = formatted.as_bytes();
                    let n = bytes.len().min(count.saturating_sub(1));
                    self.write_bytes_unchecked(buf, &bytes[..n]);
                    self.write_bytes_unchecked(buf + n as u32, &[0]);
                }
                DispatchResult::Cdecl { eax: formatted.len() as u32 }
            }
            (d, "_seh_filter_exe") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 } // EXCEPTION_CONTINUE_SEARCH
            }
            (d, "_c_exit") | (d, "_cexit") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "exit") | (d, "_exit") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Exit { code: args[0] }
            }
            (d, "_controlfp_s") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                if args[0] != 0 {
                    self.write_u32(args[0], 0);
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_invalid_parameter_noinfo") | (d, "_invalid_parameter_noinfo_noreturn") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "terminate") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Exit { code: 3 }
            }

            // === UCRT Heap / Memory / String ===
            (d, "malloc") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let p = self.heap_alloc(DEFAULT_HEAP_HANDLE, 0, args[0]);
                DispatchResult::Cdecl { eax: p }
            }
            (d, "_msize") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let sz = self.heap_size(DEFAULT_HEAP_HANDLE, args[0]);
                DispatchResult::Cdecl { eax: sz }
            }
            (d, "_aligned_malloc") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let size = args[0];
                let _align = args[1];
                let p = self.heap_alloc(DEFAULT_HEAP_HANDLE, 0, size);
                DispatchResult::Cdecl { eax: p }
            }
            (d, "_aligned_free") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                self.heap_free(DEFAULT_HEAP_HANDLE, args[0]);
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_callnewh") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "_query_new_mode") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                DispatchResult::Cdecl { eax: self.new_mode }
            }
            (d, "_recalloc") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let total = args[1].saturating_mul(args[2]);
                let p = self.heap_realloc(DEFAULT_HEAP_HANDLE, HEAP_ZERO_MEMORY, args[0], total);
                DispatchResult::Cdecl { eax: p }
            }
            (d, "calloc") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let total = args[0].saturating_mul(args[1]);
                let p = self.heap_alloc(DEFAULT_HEAP_HANDLE, HEAP_ZERO_MEMORY, total);
                DispatchResult::Cdecl { eax: p }
            }
            (d, "realloc") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let p = self.heap_realloc(DEFAULT_HEAP_HANDLE, 0, args[0], args[1]);
                DispatchResult::Cdecl { eax: p }
            }
            (d, "free") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                self.heap_free(DEFAULT_HEAP_HANDLE, args[0]);
                DispatchResult::Cdecl { eax: 0 }
            }
            (d, "memcpy") | (d, "memmove") if d.starts_with("api-ms-win-crt-") || d == "vcruntime140.dll" || d == "ucrtbase.dll" => {
                let dst = args[0];
                let src = args[1];
                let len = args[2] as usize;
                if let Some(data) = self.read_bytes_raw(src, len) {
                    self.write_bytes_unchecked(dst, &data);
                }
                DispatchResult::Cdecl { eax: dst }
            }
            (d, "memset") if d.starts_with("api-ms-win-crt-") || d == "vcruntime140.dll" || d == "ucrtbase.dll" => {
                let dst = args[0];
                let val = args[1] as u8;
                let len = args[2] as usize;
                let buf = vec![val; len];
                self.write_bytes_unchecked(dst, &buf);
                DispatchResult::Cdecl { eax: dst }
            }
            (d, "memcmp") if d.starts_with("api-ms-win-crt-") || d == "vcruntime140.dll" || d == "ucrtbase.dll" => {
                let len = args[2] as usize;
                let a = self.read_bytes_raw(args[0], len).unwrap_or_default();
                let b = self.read_bytes_raw(args[1], len).unwrap_or_default();
                let cmp = a.cmp(&b) as i32;
                DispatchResult::Cdecl { eax: cmp as u32 }
            }
            (d, "strlen") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let n = self.read_cstr(args[0]).map_or(0, |s| s.len() as u32);
                DispatchResult::Cdecl { eax: n }
            }
            (d, "wcslen") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let n = self.read_wstr(args[0]).map_or(0, |s| s.encode_utf16().count() as u32);
                DispatchResult::Cdecl { eax: n }
            }
            (d, "strnlen") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let ptr = args[0];
                let max_len = args[1];
                let mut n = 0u32;
                if ptr != 0 {
                    while n < max_len {
                        match self.read_u8_raw(ptr.wrapping_add(n)) {
                            Some(0) | None => break,
                            Some(_) => n += 1,
                        }
                    }
                }
                DispatchResult::Cdecl { eax: n }
            }
            (d, "wcsnlen") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let ptr = args[0];
                let max_len = args[1];
                let mut n = 0u32;
                if ptr != 0 {
                    while n < max_len {
                        match self.read_u16_raw(ptr.wrapping_add(n.wrapping_mul(2))) {
                            Some(0) | None => break,
                            Some(_) => n += 1,
                        }
                    }
                }
                DispatchResult::Cdecl { eax: n }
            }

            // === UCRT Environment ===
            (d, "getenv_s") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                // errno_t getenv_s(size_t *pReturnValue, char *buffer, size_t numberOfElements, const char *varname)
                let ret_ptr = args[0];
                let buf = args[1];
                let buf_sz = args[2] as usize;
                let varname = self.read_cstr(args[3]).unwrap_or_default();
                let key = varname.to_ascii_uppercase();
                let found = self
                    .env_vars
                    .iter()
                    .find(|(k, _)| k.to_ascii_uppercase() == key)
                    .map(|(_, v)| v.clone());
                if let Some(val) = found {
                    let needed = val.len() + 1;
                    if ret_ptr != 0 {
                        self.write_u32(ret_ptr, needed as u32);
                    }
                    if buf == 0 || buf_sz == 0 {
                        DispatchResult::Cdecl { eax: 0 }
                    } else if buf_sz < needed {
                        DispatchResult::Cdecl { eax: 34 } // ERANGE
                    } else {
                        self.write_bytes_unchecked(buf, val.as_bytes());
                        self.write_bytes_unchecked(buf + val.len() as u32, &[0]);
                        DispatchResult::Cdecl { eax: 0 }
                    }
                } else {
                    if ret_ptr != 0 {
                        self.write_u32(ret_ptr, 0);
                    }
                    if buf != 0 && buf_sz > 0 {
                        self.write_bytes_unchecked(buf, &[0]);
                    }
                    DispatchResult::Cdecl { eax: 0 }
                }
            }
            (d, "getenv") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let varname = self.read_cstr(args[0]).unwrap_or_default();
                let key = varname.to_ascii_uppercase();
                let found = self
                    .env_vars
                    .iter()
                    .find(|(k, _)| k.to_ascii_uppercase() == key)
                    .map(|(_, v)| v.clone());
                if let Some(val) = found {
                    let p = self.heap_alloc(DEFAULT_HEAP_HANDLE, 0, val.len() as u32 + 1);
                    self.write_bytes_unchecked(p, val.as_bytes());
                    self.write_bytes_unchecked(p + val.len() as u32, &[0]);
                    DispatchResult::Cdecl { eax: p }
                } else {
                    DispatchResult::Cdecl { eax: 0 }
                }
            }
            (d, "_dupenv_s") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let out_ptr = args[0];
                let out_sz = args[1];
                let varname = self.read_cstr(args[2]).unwrap_or_default();
                let key = varname.to_ascii_uppercase();
                let found = self
                    .env_vars
                    .iter()
                    .find(|(k, _)| k.to_ascii_uppercase() == key)
                    .map(|(_, v)| v.clone());
                if let Some(val) = found {
                    let p = self.heap_alloc(DEFAULT_HEAP_HANDLE, 0, val.len() as u32 + 1);
                    self.write_bytes_unchecked(p, val.as_bytes());
                    self.write_bytes_unchecked(p + val.len() as u32, &[0]);
                    if out_ptr != 0 { self.write_u32(out_ptr, p); }
                    if out_sz != 0 { self.write_u32(out_sz, val.len() as u32 + 1); }
                } else {
                    if out_ptr != 0 { self.write_u32(out_ptr, 0); }
                    if out_sz != 0 { self.write_u32(out_sz, 0); }
                }
                DispatchResult::Cdecl { eax: 0 }
            }

            // === UCRT String ===
            (d, "strcmp") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let a = self.read_cstr(args[0]).unwrap_or_default();
                let b = self.read_cstr(args[1]).unwrap_or_default();
                DispatchResult::Cdecl { eax: (a.cmp(&b) as i32) as u32 }
            }
            (d, "strncmp") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let n = args[2] as usize;
                let a = self.read_cstr(args[0]).unwrap_or_default();
                let b = self.read_cstr(args[1]).unwrap_or_default();
                let sa = &a.as_bytes()[..a.len().min(n)];
                let sb = &b.as_bytes()[..b.len().min(n)];
                DispatchResult::Cdecl { eax: (sa.cmp(sb) as i32) as u32 }
            }
            (d, "_stricmp") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let a = self.read_cstr(args[0]).unwrap_or_default().to_ascii_lowercase();
                let b = self.read_cstr(args[1]).unwrap_or_default().to_ascii_lowercase();
                DispatchResult::Cdecl { eax: (a.cmp(&b) as i32) as u32 }
            }
            (d, "wcscmp") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let a = self.read_wstr(args[0]).unwrap_or_default();
                let b = self.read_wstr(args[1]).unwrap_or_default();
                DispatchResult::Cdecl { eax: (a.cmp(&b) as i32) as u32 }
            }
            (d, "strcpy_s") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" => {
                let dst = args[0];
                let cap = args[1] as usize;
                let src = self.read_cstr(args[2]).unwrap_or_default();
                if cap <= src.len() {
                    DispatchResult::Cdecl { eax: 34 }
                } else {
                    self.write_bytes_unchecked(dst, src.as_bytes());
                    self.write_bytes_unchecked(dst + src.len() as u32, &[0]);
                    DispatchResult::Cdecl { eax: 0 }
                }
            }
            (d, "tolower") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                DispatchResult::Cdecl { eax: (args[0] as u8).to_ascii_lowercase() as u32 }
            }
            (d, "toupper") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                DispatchResult::Cdecl { eax: (args[0] as u8).to_ascii_uppercase() as u32 }
            }
            (d, "isalpha") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_alphabetic() { 1 } else { 0 } }
            }
            (d, "isdigit") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_digit() { 1 } else { 0 } }
            }
            (d, "isalnum") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_alphanumeric() { 1 } else { 0 } }
            }
            (d, "isspace") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_whitespace() { 1 } else { 0 } }
            }
            (d, "isupper") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_uppercase() { 1 } else { 0 } }
            }
            (d, "islower") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_lowercase() { 1 } else { 0 } }
            }
            (d, "isxdigit") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_hexdigit() { 1 } else { 0 } }
            }
            (d, "isprint") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if (0x20..=0x7E).contains(&c) { 1 } else { 0 } }
            }
            (d, "ispunct") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_punctuation() { 1 } else { 0 } }
            }
            (d, "iscntrl") if d.starts_with("api-ms-win-crt-") || d == "ucrtbase.dll" || d == "msvcrt.dll" => {
                let c = args[0] as u8;
                DispatchResult::Cdecl { eax: if c.is_ascii_control() { 1 } else { 0 } }
            }

            // === UCRT Math (x87 ST(0) double return or SSE2 XMM0 return, real IEEE-754) ===
            (d, sym) if d == "api-ms-win-crt-math-l1-1-0.dll" || d == "ucrtbase.dll" => {
                if let Some(base) = sym.strip_prefix("_libm_sse2_") {
                    let name = base.strip_suffix("_precise").unwrap_or(base);
                    let sx = f64::from_bits(cpu.fpu.xmm[0] as u64);
                    let sy = f64::from_bits(cpu.fpu.xmm[1] as u64);
                    let sres = match name {
                        "sin" => Some(sx.sin()),
                        "cos" => Some(sx.cos()),
                        "tan" => Some(sx.tan()),
                        "asin" => Some(sx.asin()),
                        "acos" => Some(sx.acos()),
                        "atan" => Some(sx.atan()),
                        "atan2" => Some(sx.atan2(sy)),
                        "exp" => Some(sx.exp()),
                        "log" => Some(sx.ln()),
                        "log10" => Some(sx.log10()),
                        "log2" => Some(sx.log2()),
                        "pow" => Some(sx.powf(sy)),
                        "sqrt" => Some(sx.sqrt()),
                        "sinh" => Some(sx.sinh()),
                        "cosh" => Some(sx.cosh()),
                        "tanh" => Some(sx.tanh()),
                        _ => None,
                    };
                    if let Some(val) = sres {
                        let bits = val.to_bits() as u128;
                        cpu.fpu.xmm[0] = (cpu.fpu.xmm[0] & !(u64::MAX as u128)) | bits;
                        return DispatchResult::Cdecl { eax: 0 };
                    }
                    return DispatchResult::Unimplemented;
                }
                let x = read_arg_f64(args, 0);
                let y = read_arg_f64(args, 2);
                let res = match sym {
                    "ceil" => Some(x.ceil()),
                    "floor" => Some(x.floor()),
                    "sqrt" => Some(x.sqrt()),
                    "fabs" => Some(x.abs()),
                    "round" => Some(x.round()),
                    "trunc" => Some(x.trunc()),
                    "sin" => Some(x.sin()),
                    "cos" => Some(x.cos()),
                    "tan" => Some(x.tan()),
                    "asin" => Some(x.asin()),
                    "acos" => Some(x.acos()),
                    "atan" => Some(x.atan()),
                    "atan2" => Some(x.atan2(y)),
                    "exp" => Some(x.exp()),
                    "log" => Some(x.ln()),
                    "log10" => Some(x.log10()),
                    "log2" => Some(x.log2()),
                    "pow" => Some(x.powf(y)),
                    "fmod" => Some(x % y),
                    "sinh" => Some(x.sinh()),
                    "cosh" => Some(x.cosh()),
                    "tanh" => Some(x.tanh()),
                    "ldexp" => Some(x * (2.0f64).powi(args[2] as i32)),
                    _ => None,
                };
                if let Some(val) = res {
                    fpu_push_f64(cpu, val);
                    DispatchResult::Cdecl { eax: 0 }
                } else {
                    DispatchResult::Unimplemented
                }
            }

            // === WS2_32.dll Winsock2 ===
            ("ws2_32.dll", "#115") | ("ws2_32.dll", "WSAStartup") => {
                let ver_req = args[0] as u16;
                let wsadata = args[1];
                if wsadata != 0 {
                    self.zero_bytes(wsadata, 400);
                    self.write_u16(wsadata + 0, ver_req); // wVersion
                    self.write_u16(wsadata + 2, 0x0202); // wHighVersion = 2.2
                    self.write_bytes_unchecked(wsadata + 4, b"WinSock 2.0\0");
                    self.write_bytes_unchecked(wsadata + 261, b"Running\0");
                    self.write_u16(wsadata + 390, 32767); // iMaxSockets
                    self.write_u16(wsadata + 392, 65467); // iMaxUdpDg
                }
                DispatchResult::Stdcall { arg_count: 2, eax: 0, edx: None }
            }
            ("ws2_32.dll", "#116") | ("ws2_32.dll", "WSACleanup") => {
                DispatchResult::Stdcall { arg_count: 0, eax: 0, edx: None }
            }
            ("ws2_32.dll", "#111") | ("ws2_32.dll", "WSAGetLastError") => {
                DispatchResult::Stdcall { arg_count: 0, eax: self.last_error, edx: None }
            }
            ("ws2_32.dll", "#112") | ("ws2_32.dll", "WSASetLastError") => {
                self.last_error = args[0];
                DispatchResult::Stdcall { arg_count: 1, eax: 0, edx: None }
            }

            // === ADVAPI32.dll Crypto / Registry ===
            ("advapi32.dll", "SystemFunction036") => {
                // BOOLEAN RtlGenRandom(PVOID RandomBuffer, ULONG RandomBufferLength)
                let buf_ptr = args[0];
                let len = args[1] as usize;
                let mut bytes = vec![0u8; len];
                if let Ok(mut f) = fs::File::open("/dev/urandom") {
                    use std::io::Read;
                    let _ = f.read_exact(&mut bytes);
                } else {
                    let seed = self.start_instant.elapsed().as_nanos() as u64;
                    for (i, b) in bytes.iter_mut().enumerate() {
                        *b = ((seed.wrapping_mul(6364136223846793005).wrapping_add(i as u64)) >> 33) as u8;
                    }
                }
                let ok = self.write_bytes_unchecked(buf_ptr, &bytes);
                DispatchResult::Stdcall { arg_count: 2, eax: ok as u32, edx: None }
            }
            ("advapi32.dll", "RegOpenKeyExW") | ("advapi32.dll", "RegOpenKeyExA") => {
                DispatchResult::Stdcall { arg_count: 5, eax: ERROR_FILE_NOT_FOUND, edx: None }
            }
            ("advapi32.dll", "RegQueryValueExW") | ("advapi32.dll", "RegQueryValueExA") => {
                DispatchResult::Stdcall { arg_count: 6, eax: ERROR_FILE_NOT_FOUND, edx: None }
            }
            ("advapi32.dll", "RegCloseKey") => {
                DispatchResult::Stdcall { arg_count: 1, eax: ERROR_SUCCESS, edx: None }
            }

            // === VCRUNTIME140.dll C++ Exception & RTTI ===
            ("vcruntime140.dll", "__std_exception_copy") => {
                // struct __std_exception_data { const char* _What; bool _DoFree; };
                let from = args[0];
                let to = args[1];
                if from != 0 && to != 0 {
                    let what = self.read_u32_raw(from).unwrap_or(0);
                    let do_free = self.read_u8_raw(from + 4).unwrap_or(0);
                    if do_free != 0 && what != 0 {
                        let s = self.read_cstr(what).unwrap_or_default();
                        let len = s.len() as u32 + 1;
                        let copy = self.heap_alloc(DEFAULT_HEAP_HANDLE, 0, len);
                        self.write_bytes_unchecked(copy, s.as_bytes());
                        self.write_bytes_unchecked(copy + s.len() as u32, &[0]);
                        self.write_u32(to, copy);
                        self.write_bytes_unchecked(to + 4, &[1]);
                    } else {
                        self.write_u32(to, what);
                        self.write_bytes_unchecked(to + 4, &[0]);
                    }
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("vcruntime140.dll", "__std_exception_destroy") => {
                let data = args[0];
                if data != 0 {
                    let what = self.read_u32_raw(data).unwrap_or(0);
                    let do_free = self.read_u8_raw(data + 4).unwrap_or(0);
                    if do_free != 0 && what != 0 {
                        self.heap_free(DEFAULT_HEAP_HANDLE, what);
                    }
                    self.write_u32(data, 0);
                    self.write_bytes_unchecked(data + 4, &[0]);
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("vcruntime140.dll", "__std_terminate") => {
                DispatchResult::Exit { code: 3 }
            }
            ("vcruntime140.dll", "__std_type_info_compare") => {
                // struct __std_type_info_data { const char* _UndecoratedName; char _DecoratedName[1]; };
                let lhs = self.read_cstr(args[0].wrapping_add(4)).unwrap_or_default();
                let rhs = self.read_cstr(args[1].wrapping_add(4)).unwrap_or_default();
                let cmp = lhs.cmp(&rhs) as i32;
                DispatchResult::Cdecl { eax: cmp as u32 }
            }
            ("vcruntime140.dll", "__std_type_info_hash") => {
                let name = self.read_cstr(args[0].wrapping_add(4)).unwrap_or_default();
                let mut h: u32 = 2166136261;
                for b in name.bytes() {
                    h ^= b as u32;
                    h = h.wrapping_mul(16777619);
                }
                DispatchResult::Cdecl { eax: h }
            }
            ("vcruntime140.dll", "memchr") => {
                let ptr = args[0];
                let ch = args[1] as u8;
                let len = args[2] as usize;
                let found = self
                    .read_bytes_raw(ptr, len)
                    .and_then(|v| v.iter().position(|&b| b == ch))
                    .map(|idx| ptr.wrapping_add(idx as u32))
                    .unwrap_or(0);
                DispatchResult::Cdecl { eax: found }
            }
            ("vcruntime140.dll", "strchr") => {
                let ptr = args[0];
                let ch = args[1] as u8;
                let mut found = 0u32;
                for i in 0..65536u32 {
                    let b = self.read_u8_raw(ptr.wrapping_add(i)).unwrap_or(0);
                    if b == ch {
                        found = ptr.wrapping_add(i);
                        break;
                    }
                    if b == 0 {
                        break;
                    }
                }
                DispatchResult::Cdecl { eax: found }
            }
            ("vcruntime140.dll", "strrchr") => {
                let ptr = args[0];
                let ch = args[1] as u8;
                let mut found = 0u32;
                for i in 0..65536u32 {
                    let b = self.read_u8_raw(ptr.wrapping_add(i)).unwrap_or(0);
                    if b == ch {
                        found = ptr.wrapping_add(i);
                    }
                    if b == 0 {
                        break;
                    }
                }
                DispatchResult::Cdecl { eax: found }
            }
            ("vcruntime140.dll", "strstr") => {
                let hay_ptr = args[0];
                let needle = self.read_cstr(args[1]).unwrap_or_default();
                let hay = self.read_cstr(hay_ptr).unwrap_or_default();
                let found = hay.find(&needle).map(|i| hay_ptr.wrapping_add(i as u32)).unwrap_or(0);
                DispatchResult::Cdecl { eax: found }
            }
            ("vcruntime140.dll", "_set_purecall_handler") => {
                let prev = self.purecall_handler;
                self.purecall_handler = args[0];
                DispatchResult::Cdecl { eax: prev }
            }
            ("vcruntime140.dll", "_get_purecall_handler") => {
                DispatchResult::Cdecl { eax: self.purecall_handler }
            }

            // === MSVCP140.dll Mutex / CondVar / Thread / Time ===
            ("msvcp140.dll", "_Mtx_init_in_situ") => {
                // _Mtx_internal_imp_t: zero out and initialize cleanly
                if args[0] != 0 {
                    self.zero_bytes(args[0], 48);
                    self.write_u32(args[0], args[1]); // type
                }
                DispatchResult::Cdecl { eax: 0 } // _Thrd_success
            }
            ("msvcp140.dll", "_Mtx_destroy_in_situ") => {
                if args[0] != 0 {
                    self.zero_bytes(args[0], 48);
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("msvcp140.dll", "_Mtx_lock") => {
                if args[0] != 0 {
                    let count = self.read_u32_raw(args[0] + 44).unwrap_or(0);
                    self.write_u32(args[0] + 40, THREAD_ID);
                    self.write_u32(args[0] + 44, count.wrapping_add(1));
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("msvcp140.dll", "_Mtx_trylock") => {
                if args[0] != 0 {
                    let count = self.read_u32_raw(args[0] + 44).unwrap_or(0);
                    self.write_u32(args[0] + 40, THREAD_ID);
                    self.write_u32(args[0] + 44, count.wrapping_add(1));
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("msvcp140.dll", "_Mtx_unlock") => {
                if args[0] != 0 {
                    let count = self.read_u32_raw(args[0] + 44).unwrap_or(1).saturating_sub(1);
                    self.write_u32(args[0] + 44, count);
                    if count == 0 {
                        self.write_u32(args[0] + 40, 0);
                    }
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("msvcp140.dll", "_Cnd_init_in_situ") | ("msvcp140.dll", "_Cnd_destroy_in_situ") => {
                if args[0] != 0 {
                    self.zero_bytes(args[0], 40);
                }
                DispatchResult::Cdecl { eax: 0 }
            }
            ("msvcp140.dll", "_Cnd_signal") | ("msvcp140.dll", "_Cnd_broadcast") => {
                DispatchResult::Cdecl { eax: 0 }
            }
            ("msvcp140.dll", "_Thrd_id") => {
                DispatchResult::Cdecl { eax: THREAD_ID }
            }
            ("msvcp140.dll", "_Thrd_hardware_concurrency") => {
                DispatchResult::Cdecl { eax: 4 }
            }
            ("msvcp140.dll", "_Query_perf_counter") => {
                let ns = self.start_instant.elapsed().as_nanos() as u64;
                let qpc = (ns / 100).max(1);
                DispatchResult::Stdcall {
                    arg_count: 0,
                    eax: qpc as u32,
                    edx: Some((qpc >> 32) as u32),
                }
            }
            ("msvcp140.dll", "_Query_perf_frequency") => {
                let freq: u64 = 10_000_000;
                DispatchResult::Stdcall {
                    arg_count: 0,
                    eax: freq as u32,
                    edx: Some((freq >> 32) as u32),
                }
            }
            ("msvcp140.dll", "_Xtime_get_ticks") => {
                let ticks = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs().saturating_mul(10_000_000) + (d.subsec_nanos() as u64) / 100)
                    .unwrap_or(1);
                DispatchResult::Stdcall {
                    arg_count: 0,
                    eax: ticks as u32,
                    edx: Some((ticks >> 32) as u32),
                }
            }
            ("msvcp140.dll", "?_Init@locale@std@@CAPAV_Locimp@12@_N@Z") => {
                // Static std::locale::_Locimp* __cdecl _Init(bool _Do_incref)
                let p = self.heap_alloc(DEFAULT_HEAP_HANDLE, HEAP_ZERO_MEMORY, 128);
                // Put a minimal zeroed vtable ptr at [p+0] and refcount=1 at [p+4]
                let vtbl = self.heap_alloc(DEFAULT_HEAP_HANDLE, HEAP_ZERO_MEMORY, 64);
                self.write_u32(p, vtbl);
                self.write_u32(p + 4, 1);
                DispatchResult::Cdecl { eax: p }
            }
            ("msvcp140.dll", "??0facet@locale@std@@IAE@I@Z") => {
                // std::locale::facet::facet(size_t _Refs) (__thiscall: this=ECX)
                let this = cpu.gpr[1] as u32;
                let refs = args[0];
                if this != 0 {
                    self.write_u32(this + 4, refs);
                }
                DispatchResult::Stdcall { arg_count: 1, eax: this, edx: None }
            }

            // Silence unused warning on cpu/esp for future fastcall/thiscall handlers.
            _ => {
                let _ = (cpu, esp);
                DispatchResult::Unimplemented
            }
        }
    }
}

impl Bus for PeExecBus {
    fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
        let mut pos = 0usize;
        while pos < buf.len() {
            let a = addr.wrapping_add(pos as u64);
            let Some(idx) = self.find_region_for_byte(a) else {
                self.last_fault_addr = Some(a);
                self.last_fault_write = false;
                return false;
            };
            let r = &self.regions[idx];
            let off = (a - r.base as u64) as usize;
            let take = (r.data.len() - off).min(buf.len() - pos);
            buf[pos..pos + take].copy_from_slice(&r.data[off..off + take]);
            pos += take;
        }
        true
    }

    fn write(&mut self, addr: u64, data: &[u8]) -> bool {
        let mut pos = 0usize;
        while pos < data.len() {
            let a = addr.wrapping_add(pos as u64);
            let Some(idx) = self.find_region_for_byte(a) else {
                self.last_fault_addr = Some(a);
                self.last_fault_write = true;
                return false;
            };
            let r = &mut self.regions[idx];
            let off = (a - r.base as u64) as usize;
            let take = (r.data.len() - off).min(data.len() - pos);
            r.data[off..off + take].copy_from_slice(&data[pos..pos + take]);
            pos += take;
        }
        true
    }

    fn callback(&mut self, cpu: &mut Cpu, id: u8) -> bool {
        if id == 0xFF {
            self.stop_reason = Some(StopReason::EntryReturned {
                eax: cpu.gpr[0] as u32,
            });
            return true;
        }
        if id == 0x01 {
            // Return from an `_initterm` / `_initterm_e` initializer function.
            let last_eax = cpu.gpr[0] as u32;
            return self.advance_initterm(cpu, last_eax);
        }
        if id != 0 {
            return false;
        }
        let thunk_addr = (cpu.rip as u32).wrapping_sub(3);
        let Some(info) = self.thunks.get(&thunk_addr).cloned() else {
            return false;
        };
        let esp = cpu.gpr[4] as u32;
        let return_addr = self.read_u32_raw(esp).unwrap_or(0);
        let args = [
            self.read_u32_raw(esp.wrapping_add(4)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(8)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(12)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(16)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(20)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(24)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(28)).unwrap_or(0),
            self.read_u32_raw(esp.wrapping_add(32)).unwrap_or(0),
        ];
        let rec = ApiCallRecord {
            step: self.current_step,
            thunk_addr,
            caller_module: info.caller_module.clone(),
            dll_name: info.dll_name.clone(),
            symbol: info.symbol.clone(),
            original_va: info.original_va,
            return_addr,
            esp,
            stack_args: [args[0], args[1], args[2], args[3]],
        };

        let key = format!("{}!{}", info.dll_name, info.symbol);
        *self.api_counts.entry(key).or_insert(0) += 1;
        if self.api_trace.len() >= TRACE_RING_CAP {
            self.api_trace.remove(0);
        }
        self.api_trace.push(rec.clone());

        match self.dispatch_api(cpu, &info, esp, &args) {
            DispatchResult::Stdcall { arg_count, eax, edx } => {
                cpu.gpr[0] = eax as u64;
                if let Some(d) = edx {
                    cpu.gpr[2] = d as u64;
                }
                cpu.rip = return_addr as u64;
                cpu.gpr[4] = esp.wrapping_add(4 + arg_count * 4) as u64;
                true
            }
            DispatchResult::Cdecl { eax } => {
                cpu.gpr[0] = eax as u64;
                cpu.rip = return_addr as u64;
                cpu.gpr[4] = esp.wrapping_add(4) as u64;
                true
            }
            DispatchResult::Redirect => true,
            DispatchResult::Exit { code } => {
                self.stop_reason = Some(StopReason::ExitProcess { code });
                true
            }
            DispatchResult::Unimplemented => {
                self.stop_reason = Some(StopReason::UnimplementedApi(rec));
                true
            }
        }
    }
}

fn format_hex_bytes(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
#[ignore = "loads 94.9 MB real RobloxStudioBeta.exe and executes real x86 instructions"]
fn roblox_studio_pe32_cpu_exec() {
    let stage = Path::new(STAGE_DIR);
    let exe_path = stage.join("RobloxStudioBeta.exe");
    assert!(
        exe_path.is_file(),
        "missing real staged binary: {}",
        exe_path.display()
    );

    let mut linker = NativeModuleLinker::with_vibe_win_defaults();

    for dll in LOCAL_DLLS {
        let path = stage.join(dll);
        let bytes = fs::read(&path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
        linker.register_image(dll, bytes);
    }

    let exe_bytes = fs::read(&exe_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", exe_path.display()));
    linker.register_image("RobloxStudioBeta.exe", exe_bytes);

    let exe_handle = linker
        .ldr_load_dll("RobloxStudioBeta.exe")
        .expect("RobloxStudioBeta.exe and all local DLLs must resolve imports");

    let mut all_modules: Vec<&str> = Vec::with_capacity(LOCAL_DLLS.len() + 1);
    all_modules.extend_from_slice(LOCAL_DLLS);
    all_modules.push("RobloxStudioBeta.exe");

    let (entry_va, exe_base) = {
        let exe_mod = linker
            .get_module(exe_handle)
            .expect("RobloxStudioBeta.exe module missing");
        let LoadedModuleKind::Pe(pm) = &exe_mod.kind else {
            panic!("expected PE module for RobloxStudioBeta.exe");
        };
        assert_eq!(pm.mapped.format, PeFormat::Pe32);
        (pm.mapped.entry_point_va, pm.mapped.base_address)
    };

    let mut bus = PeExecBus::new(exe_base as u32);
    bus.thunk_region_idx = bus.add_region("iat_thunks", THUNK_BASE, vec![0u8; THUNK_REGION_SIZE as usize]);

    // Map all real PE modules (13 local DLLs + RobloxStudioBeta.exe) at their linked VAs.
    let mut pe_ranges: Vec<(u64, u64)> = Vec::new();
    for mod_name in &all_modules {
        let m = linker
            .get_module_by_name(mod_name)
            .unwrap_or_else(|| panic!("module {mod_name} not loaded"));
        let LoadedModuleKind::Pe(pm) = &m.kind else {
            panic!("expected PE module for {mod_name}");
        };
        let base = pm.mapped.base_address;
        let len = pm.mapped.memory.len() as u64;
        assert!(
            base <= u32::MAX as u64 && base + len <= u32::MAX as u64 + 1,
            "module {mod_name} exceeds 32-bit VA space: base=0x{base:X} len=0x{len:X}"
        );
        pe_ranges.push((base, base + len));
        bus.add_region(*mod_name, base as u32, pm.mapped.memory.clone());

        let mut exports = HashMap::new();
        let mut ordinal_exports = HashMap::new();
        if let Some(exp_dir) = &pm.pe.exports {
            for exp in &exp_dir.exports {
                let va = (base + exp.rva as u64) as u32;
                ordinal_exports.insert(exp.ordinal, va);
                if let Some(name) = &exp.name {
                    exports.insert(name.clone(), va);
                }
            }
        }
        let norm = normalize_dll_name(mod_name);
        bus.modules_by_base.insert(base as u32, norm.clone());
        bus.modules_by_name.insert(
            norm,
            ModuleInfo {
                name: (*mod_name).to_string(),
                full_path_win: format!(r"{WIN_EXE_DIR}\{mod_name}"),
                base: base as u32,
                size: len as u32,
                exports,
                ordinal_exports,
            },
        );
    }

    // Install IAT thunk traps for every host-DLL import across all loaded PE modules.
    // Only imports targeting one of the real mapped local DLLs remain direct PE-to-PE calls.
    let mut total_iat_entries = 0usize;
    let mut host_thunks_installed = 0usize;
    let mut pe_direct_imports = 0usize;

    for mod_name in &all_modules {
        let m = linker.get_module_by_name(mod_name).unwrap();
        let LoadedModuleKind::Pe(pm) = &m.kind else {
            continue;
        };
        let base = pm.mapped.base_address as u32;
        for desc in &pm.pe.imports {
            let target_is_local_pe = bus.modules_by_name.contains_key(&normalize_dll_name(&desc.dll_name));
            for entry in &desc.entries {
                total_iat_entries += 1;
                let orig_va = pm
                    .mapped
                    .read_pointer_at_rva(entry.iat_rva)
                    .expect("failed reading bound IAT slot");
                let inside_pe = target_is_local_pe
                    && pe_ranges
                        .iter()
                        .any(|(s, e)| orig_va >= *s && orig_va < *e);
                if inside_pe {
                    pe_direct_imports += 1;
                    continue;
                }
                let symbol = match &entry.lookup {
                    ImportLookup::ByName { name, .. } => name.clone(),
                    ImportLookup::ByOrdinal(ord) => format!("#{ord}"),
                };
                let thunk_addr = bus.get_or_alloc_thunk(mod_name, &desc.dll_name, &symbol, orig_va);
                let iat_va = base.wrapping_add(entry.iat_rva);
                assert!(
                    bus.write_bytes_unchecked(iat_va, &thunk_addr.to_le_bytes()),
                    "failed patching IAT slot at 0x{iat_va:08X} in {mod_name}"
                );
                host_thunks_installed += 1;
            }
        }
    }

    bus.add_region("sentinel", SENTINEL_RET_ADDR, vec![0xFE, 0x38, 0xFF, 0x90]);
    bus.add_region("initterm_tramp", INITTERM_RET_ADDR, vec![0xFE, 0x38, 0x01, 0x90]);
    bus.add_region("stack", STACK_BASE, vec![0u8; STACK_SIZE as usize]);
    bus.add_region("tls_array", TLS_ARRAY_BASE, vec![0u8; 0x1000]);
    bus.add_region("peb", PEB_BASE, vec![0u8; 0x1000]);
    bus.add_region("teb", TEB_BASE, vec![0u8; 0x1000]);
    bus.add_region("static_data", STATIC_DATA_BASE, vec![0u8; STATIC_DATA_SIZE as usize]);

    // Initialize real Windows static TLS (IMAGE_DIRECTORY_ENTRY_TLS, index 9) for every
    // mapped PE32 module so `mov eax, fs:[0x2C]; mov eax, [eax + tls_index*4]` points
    // at real per-module TLS data initialized from the PE's TLS template.
    let mut next_tls_index: u32 = 0;
    for mod_name in &all_modules {
        let m = linker.get_module_by_name(mod_name).unwrap();
        let LoadedModuleKind::Pe(pm) = &m.kind else {
            continue;
        };
        let base = pm.mapped.base_address as u32;
        // Read DOS e_lfanew -> PE optional header -> DataDirectory[9] (TLS)
        let Some(e_lfanew) = bus.read_u32_raw(base + 0x3C) else { continue };
        let opt_hdr = base + e_lfanew + 24;
        let tls_dir_rva = bus.read_u32_raw(opt_hdr + 96 + 9 * 8).unwrap_or(0);
        let tls_dir_sz = bus.read_u32_raw(opt_hdr + 96 + 9 * 8 + 4).unwrap_or(0);
        if tls_dir_rva == 0 || tls_dir_sz < 24 {
            continue;
        }
        let tls_dir = base + tls_dir_rva;
        let start_va = bus.read_u32_raw(tls_dir + 0).unwrap_or(0);
        let end_va = bus.read_u32_raw(tls_dir + 4).unwrap_or(0);
        let index_va = bus.read_u32_raw(tls_dir + 8).unwrap_or(0);
        let zero_fill = bus.read_u32_raw(tls_dir + 16).unwrap_or(0);
        let raw_len = end_va.saturating_sub(start_va);
        let total_len = align_up(raw_len.saturating_add(zero_fill).max(16), 16);
        let tls_idx = next_tls_index;
        next_tls_index += 1;
        let tls_block = bus.vm_alloc(0, total_len.max(0x1000), MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
        if raw_len > 0 {
            if let Some(init_data) = bus.read_bytes_raw(start_va, raw_len as usize) {
                bus.write_bytes_unchecked(tls_block, &init_data);
            }
        }
        if index_va != 0 {
            bus.write_u32(index_va, tls_idx);
        }
        bus.write_u32(TLS_ARRAY_BASE + tls_idx * 4, tls_block);
        println!(
            "TLS_INIT: {mod_name} idx={tls_idx} block=0x{tls_block:08X} raw={raw_len} zero={zero_fill} index_va=0x{index_va:08X}"
        );
    }

    // Populate command line & environment blocks in static_data.
    let mut cur = STATIC_DATA_BASE;
    let cmd_str = format!("\"{WIN_EXE_PATH}\"");
    bus.cmdline_a = cur;
    bus.write_bytes_unchecked(cur, cmd_str.as_bytes());
    cur += cmd_str.len() as u32 + 1;
    cur = align_up(cur, 4);

    let cmd_w: Vec<u16> = cmd_str.encode_utf16().chain(std::iter::once(0)).collect();
    bus.cmdline_w = cur;
    for (i, u) in cmd_w.iter().enumerate() {
        bus.write_u16(cur + (i as u32) * 2, *u);
    }
    cur += (cmd_w.len() as u32) * 2;
    cur = align_up(cur, 4);

    let env_entries: Vec<String> = bus
        .env_vars
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect();
    bus.env_a = cur;
    for e in &env_entries {
        bus.write_bytes_unchecked(cur, e.as_bytes());
        cur += e.len() as u32 + 1;
    }
    cur += 1; // double null
    cur = align_up(cur, 4);

    bus.env_w = cur;
    for e in &env_entries {
        for u in e.encode_utf16().chain(std::iter::once(0)) {
            bus.write_u16(cur, u);
            cur += 2;
        }
    }
    bus.write_u16(cur, 0); // double null
    cur = align_up(cur + 2, 4);

    // Populate CRT global slots (argc, argv, wargv, commode, fmode, iob).
    let exe_a_ptr = cur;
    bus.write_bytes_unchecked(cur, WIN_EXE_PATH.as_bytes());
    cur = align_up(cur + WIN_EXE_PATH.len() as u32 + 1, 4);

    let exe_w_units: Vec<u16> = WIN_EXE_PATH.encode_utf16().chain(std::iter::once(0)).collect();
    let exe_w_ptr = cur;
    for (i, u) in exe_w_units.iter().enumerate() {
        bus.write_u16(cur + (i as u32) * 2, *u);
    }
    cur = align_up(cur + (exe_w_units.len() as u32) * 2, 4);

    let argv_arr_ptr = cur;
    bus.write_u32(cur, exe_a_ptr);
    bus.write_u32(cur + 4, 0);
    cur += 8;

    let wargv_arr_ptr = cur;
    bus.write_u32(cur, exe_w_ptr);
    bus.write_u32(cur + 4, 0);
    cur += 8;

    bus.argc_ptr = cur;
    bus.write_u32(cur, 1);
    cur += 4;

    bus.argv_ptr = cur;
    bus.write_u32(cur, argv_arr_ptr);
    cur += 4;

    bus.wargv_ptr = cur;
    bus.write_u32(cur, wargv_arr_ptr);
    cur += 4;

    bus.envp_a_ptr = bus.env_a;
    bus.envp_w_ptr = bus.env_w;

    bus.commode_ptr = cur;
    bus.write_u32(cur, 0);
    cur += 4;

    bus.fmode_ptr = cur;
    bus.write_u32(cur, 0x4000); // _O_TEXT
    cur += 4;

    bus.iob_base = cur; // 3 * 48 bytes zeroed for stdin/stdout/stderr FILE structs

    // Minimal valid Win32 PEB/TEB fields.
    bus.write_bytes_unchecked(PEB_BASE + 0x08, &(exe_base as u32).to_le_bytes()); // ImageBaseAddress
    bus.write_bytes_unchecked(TEB_BASE + 0x00, &0xFFFF_FFFFu32.to_le_bytes()); // ExceptionList end
    bus.write_bytes_unchecked(TEB_BASE + 0x04, &STACK_TOP.to_le_bytes()); // StackBase (high)
    bus.write_bytes_unchecked(TEB_BASE + 0x08, &STACK_BASE.to_le_bytes()); // StackLimit (low)
    bus.write_bytes_unchecked(TEB_BASE + 0x18, &TEB_BASE.to_le_bytes()); // Self pointer
    bus.write_bytes_unchecked(TEB_BASE + 0x20, &PROCESS_ID.to_le_bytes()); // UniqueProcessId
    bus.write_bytes_unchecked(TEB_BASE + 0x24, &THREAD_ID.to_le_bytes()); // UniqueThreadId
    bus.write_bytes_unchecked(TEB_BASE + 0x2C, &TLS_ARRAY_BASE.to_le_bytes()); // ThreadLocalStoragePointer
    bus.write_bytes_unchecked(TEB_BASE + 0x30, &PEB_BASE.to_le_bytes()); // ProcessEnvironmentBlock

    // Push sentinel return address for entry point.
    bus.write_bytes_unchecked(INITIAL_ESP, &SENTINEL_RET_ADDR.to_le_bytes());

    let mut cpu = Cpu::new(Mode::Bits32);
    for seg_idx in [ES, CS, SS, DS] {
        cpu.seg[seg_idx].base = 0;
        cpu.seg[seg_idx].limit = 0xFFFF_FFFF;
        cpu.seg[seg_idx].big = true;
    }
    cpu.seg[FS].base = TEB_BASE as u64;
    cpu.seg[FS].limit = 0x0FFF;
    cpu.seg[FS].big = true;
    cpu.refresh_flat_segs();

    cpu.gpr[4] = INITIAL_ESP as u64; // ESP
    cpu.rip = entry_va;

    println!(
        "MAPPED: modules={} exe_base=0x{exe_base:08X} entry_va=0x{entry_va:08X} iat_total={total_iat_entries} host_thunks={host_thunks_installed} unique_thunks={} pe_direct={pe_direct_imports}",
        all_modules.len(),
        bus.thunks.len()
    );
    let entry_bytes = bus.read_bytes_lossy(entry_va as u32, 16);
    println!("ENTRY_BYTES: {}", format_hex_bytes(&entry_bytes));

    let max_steps: u64 = std::env::var("MAX_STEPS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(DEFAULT_MAX_STEPS);
    let mut executed: u64 = 0;
    let mut eip_ring = [0u32; 32];
    for step in 0..max_steps {
        bus.current_step = step;
        let pre_eip = cpu.rip as u32;
        eip_ring[(executed as usize) & 31] = pre_eip;
        match cpu.step(&mut bus) {
            Ok(()) => {
                executed += 1;
                if bus.stop_reason.is_some() {
                    break;
                }
            }
            Err(fault) => {
                let bytes = bus.read_bytes_lossy(pre_eip, 16);
                bus.stop_reason = Some(StopReason::CpuFault {
                    vector: fault.vector,
                    unimplemented: fault.unimplemented,
                    eip: pre_eip,
                    bytes,
                });
                break;
            }
        }
    }

    let reason = bus
        .stop_reason
        .take()
        .unwrap_or(StopReason::StepLimit(max_steps));

    println!("INSTRUCTIONS_EXECUTED: {executed}");
    println!(
        "REGS: EAX=0x{:08X} ECX=0x{:08X} EDX=0x{:08X} EBX=0x{:08X} ESP=0x{:08X} EBP=0x{:08X} ESI=0x{:08X} EDI=0x{:08X} EIP=0x{:08X} EFLAGS=0x{:08X}",
        cpu.gpr[0] as u32,
        cpu.gpr[1] as u32,
        cpu.gpr[2] as u32,
        cpu.gpr[3] as u32,
        cpu.gpr[4] as u32,
        cpu.gpr[5] as u32,
        cpu.gpr[6] as u32,
        cpu.gpr[7] as u32,
        cpu.rip as u32,
        cpu.rflags as u32,
    );
    let total_api_calls: u64 = bus.api_counts.values().sum();
    if !bus.debug_output.is_empty() {
        println!("DEBUG_OUTPUT ({}):", bus.debug_output.len());
        for line in &bus.debug_output {
            print!("  OUT: {line}");
            if !line.ends_with('\n') {
                println!();
            }
        }
    }
    println!("TOTAL_API_CALLS: {total_api_calls} UNIQUE_APIS: {}", bus.api_counts.len());
    for (k, v) in &bus.api_counts {
        println!("  API_STAT: {k} = {v}");
    }
    println!("LAST_API_TRACE ({}):", bus.api_trace.len());
    for call in bus.api_trace.iter().rev().take(20).rev() {
        println!(
            "  step={} {} -> {}!{} (ret=0x{:08X} in {}, args=[0x{:08X}, 0x{:08X}, 0x{:08X}, 0x{:08X}])",
            call.step,
            call.caller_module,
            call.dll_name,
            call.symbol,
            call.return_addr,
            bus.module_name_for_addr(call.return_addr as u64)
                .unwrap_or("<unmapped>"),
            call.stack_args[0],
            call.stack_args[1],
            call.stack_args[2],
            call.stack_args[3],
        );
    }

    match &reason {
        StopReason::UnimplementedApi(call) => {
            println!(
                "STOP: UNIMPLEMENTED_API {}!{} called by {} at step {} (ret=0x{:08X} in {})",
                call.dll_name,
                call.symbol,
                call.caller_module,
                call.step,
                call.return_addr,
                bus.module_name_for_addr(call.return_addr as u64)
                    .unwrap_or("<unmapped>")
            );
        }
        StopReason::EntryReturned { eax } => {
            println!("STOP: ENTRY_RETURNED eax=0x{eax:08X}");
        }
        StopReason::ExitProcess { code } => {
            println!("STOP: EXIT_PROCESS code=0x{code:08X}");
        }
        StopReason::CpuFault {
            vector: vec_num,
            unimplemented,
            eip,
            bytes,
        } => {
            let name = match *vec_num {
                vector::DE => "#DE",
                vector::DB => "#DB",
                vector::BP => "#BP",
                vector::OF => "#OF",
                vector::BR => "#BR",
                vector::UD => "#UD",
                vector::NM => "#NM",
                vector::DF => "#DF",
                vector::GP => "#GP",
                vector::PF => "#PF",
                vector::AC => "#AC",
                _ => "EXC",
            };
            println!(
                "STOP: CPU_FAULT {name}(vec={vec_num}) unimplemented={unimplemented} eip=0x{eip:08X} ({}) bytes=[{}] fault_addr={:?} fault_write={}",
                bus.module_name_for_addr(*eip as u64)
                    .unwrap_or("<unmapped>"),
                format_hex_bytes(bytes),
                bus.last_fault_addr.map(|a| format!("0x{a:08X}")),
                bus.last_fault_write,
            );
            print!("LAST_EIPS:");
            for i in 0..32 {
                let idx = (executed.saturating_sub(32) as usize + i) & 31;
                print!(" 0x{:08X}", eip_ring[idx]);
            }
            println!();
        }
        StopReason::StepLimit(limit) => {
            println!("STOP: STEP_LIMIT {limit}");
        }
    }

    assert!(executed > 0, "expected real x86 instructions to execute");
}
