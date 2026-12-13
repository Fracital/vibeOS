//! Win32/Win64 Thread Local Storage (TLS) runtime and Structured/Vectored
//! Exception Handling (SEH, x64 `.pdata` unwind lookup, and VEH/VCH) runtime.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use super::apiset_sxs_linker::DllMainReason;
use super::pe_ne_parser::{
    MappedImage, PeFormat, PeImage, RuntimeFunction, TlsDirectory, UNW_FLAG_EHANDLER, UnwindInfo,
    parse_unwind_info_from_mapped,
};

// ---------------------------------------------------------------------------
// Thread Local Storage (TLS) Runtime
// ---------------------------------------------------------------------------

/// Returned by `TlsAlloc` when all 1088 TLS slots are exhausted.
pub const TLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;

/// Minimum guaranteed inline TEB TLS slots in Win32/Win64.
pub const TLS_MINIMUM_AVAILABLE: usize = 64;

/// Total TLS slots per process (64 inline TEB slots + 1024 expansion slots).
pub const TLS_MAX_SLOTS: usize = 1088;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TlsError {
    InvalidIndex(u32),
    OutOfIndexes,
    ThreadNotFound(u32),
}

impl fmt::Display for TlsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidIndex(idx) => write!(f, "invalid or unallocated TLS index {idx}"),
            Self::OutOfIndexes => write!(f, "TLS_OUT_OF_INDEXES (all {TLS_MAX_SLOTS} slots in use)"),
            Self::ThreadNotFound(tid) => write!(f, "thread {tid} not registered in TLS runtime"),
        }
    }
}

impl std::error::Error for TlsError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsCallbackEvent {
    pub module_name: String,
    pub module_handle: u64,
    pub callback_va: u64,
    pub reason: DllMainReason,
    pub thread_id: u32,
}

#[derive(Debug, Clone)]
pub struct StaticTlsModule {
    pub module_name: String,
    pub module_handle: u64,
    pub tls_index: u32,
    pub template_data: Vec<u8>,
    pub size_of_zero_fill: usize,
    pub callback_vas: Vec<u64>,
}

#[derive(Debug, Clone, Default)]
struct ThreadTlsState {
    dynamic_slots: BTreeMap<u32, u64>,
    static_blocks: BTreeMap<u64, Vec<u8>>, // module_handle -> per-thread static TLS data
}

/// Manages Win32/Win64 dynamic TLS slots (`TlsAlloc`/`TlsGetValue`/`TlsSetValue`/`TlsFree`),
/// PE static TLS templates (`IMAGE_DIRECTORY_ENTRY_TLS`), and TLS callback dispatch.
#[derive(Debug, Clone)]
pub struct TlsRuntime {
    allocated_slots: BTreeSet<u32>,
    threads: BTreeMap<u32, ThreadTlsState>,
    static_modules: Vec<StaticTlsModule>,
    callback_events: Vec<TlsCallbackEvent>,
    primary_thread_id: u32,
}

impl Default for TlsRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl TlsRuntime {
    pub fn new() -> Self {
        let mut threads = BTreeMap::new();
        threads.insert(1, ThreadTlsState::default());
        Self {
            allocated_slots: BTreeSet::new(),
            threads,
            static_modules: Vec::new(),
            callback_events: Vec::new(),
            primary_thread_id: 1,
        }
    }

    pub fn primary_thread_id(&self) -> u32 {
        self.primary_thread_id
    }

    pub fn allocated_slot_count(&self) -> usize {
        self.allocated_slots.len()
    }

    pub fn static_modules(&self) -> &[StaticTlsModule] {
        &self.static_modules
    }

    pub fn callback_log(&self) -> &[TlsCallbackEvent] {
        &self.callback_events
    }

    /// `TlsAlloc`: allocates the lowest free TLS slot index in `0..TLS_MAX_SLOTS`
    /// and initializes that slot to `0` across all existing threads.
    /// Returns `TLS_OUT_OF_INDEXES` if all slots are occupied.
    pub fn tls_alloc(&mut self) -> u32 {
        for idx in 0..(TLS_MAX_SLOTS as u32) {
            if !self.allocated_slots.contains(&idx) {
                self.allocated_slots.insert(idx);
                for t in self.threads.values_mut() {
                    t.dynamic_slots.insert(idx, 0);
                }
                return idx;
            }
        }
        TLS_OUT_OF_INDEXES
    }

    /// `TlsFree`: releases an allocated TLS index and clears its value on all threads.
    pub fn tls_free(&mut self, index: u32) -> bool {
        if !self.allocated_slots.remove(&index) {
            return false;
        }
        for t in self.threads.values_mut() {
            t.dynamic_slots.remove(&index);
        }
        true
    }

    /// `TlsSetValue`: writes `value` into `index` for `thread_id`.
    pub fn tls_set_value(
        &mut self,
        thread_id: u32,
        index: u32,
        value: u64,
    ) -> Result<(), TlsError> {
        if !self.allocated_slots.contains(&index) {
            return Err(TlsError::InvalidIndex(index));
        }
        let thread = self.threads.entry(thread_id).or_default();
        thread.dynamic_slots.insert(index, value);
        Ok(())
    }

    /// `TlsGetValue`: reads the value stored at `index` for `thread_id` (0 if unset).
    pub fn tls_get_value(&self, thread_id: u32, index: u32) -> Result<u64, TlsError> {
        if !self.allocated_slots.contains(&index) {
            return Err(TlsError::InvalidIndex(index));
        }
        Ok(self
            .threads
            .get(&thread_id)
            .and_then(|t| t.dynamic_slots.get(&index).copied())
            .unwrap_or(0))
    }

    /// Attaches a new thread: initializes its static TLS data blocks from all
    /// registered PE TLS templates and dispatches `DLL_THREAD_ATTACH` callbacks.
    pub fn attach_thread(&mut self, thread_id: u32) {
        let mut state = ThreadTlsState::default();
        for &slot in &self.allocated_slots {
            state.dynamic_slots.insert(slot, 0);
        }
        for m in &self.static_modules {
            state
                .static_blocks
                .insert(m.module_handle, materialize_static_block(m));
        }
        self.threads.insert(thread_id, state);
        self.dispatch_all_callbacks(DllMainReason::ThreadAttach, thread_id);
    }

    /// Detaches a thread: dispatches `DLL_THREAD_DETACH` callbacks in reverse module
    /// order and removes the thread's dynamic and static TLS state.
    pub fn detach_thread(&mut self, thread_id: u32) {
        self.dispatch_all_callbacks_reverse(DllMainReason::ThreadDetach, thread_id);
        self.threads.remove(&thread_id);
    }

    /// Registers a PE module's `TlsDirectory`, allocates its static TLS index, patches
    /// `address_of_index` in `mapped`, initializes per-thread static TLS blocks, and
    /// dispatches its TLS callbacks with `DLL_PROCESS_ATTACH`.
    pub fn register_pe_tls(
        &mut self,
        module_name: &str,
        module_handle: u64,
        tls_dir: &TlsDirectory,
        mapped: &mut MappedImage,
    ) -> Result<u32, TlsError> {
        let tls_index = self.tls_alloc();
        if tls_index == TLS_OUT_OF_INDEXES {
            return Err(TlsError::OutOfIndexes);
        }

        let delta = mapped.base_address.wrapping_sub(mapped.preferred_base);

        // Patch the module's _tls_index variable in mapped memory if it falls inside the image.
        if tls_dir.address_of_index != 0 {
            let idx_va = relocate_va_if_preferred(tls_dir.address_of_index, mapped, delta);
            if idx_va >= mapped.base_address {
                let idx_rva = (idx_va - mapped.base_address) as u32;
                let _ = mapped.write_u32_at_rva(idx_rva, tls_index);
            }
        }

        // Copy raw TLS template bytes from mapped memory.
        let mut template_data = Vec::new();
        if tls_dir.start_address_of_raw_data != 0
            && tls_dir.end_address_of_raw_data > tls_dir.start_address_of_raw_data
        {
            let start_va =
                relocate_va_if_preferred(tls_dir.start_address_of_raw_data, mapped, delta);
            let end_va = relocate_va_if_preferred(tls_dir.end_address_of_raw_data, mapped, delta);
            if start_va >= mapped.base_address && end_va > start_va {
                let start_off = (start_va - mapped.base_address) as usize;
                let len = (end_va - start_va) as usize;
                let end_off = start_off.saturating_add(len).min(mapped.memory.len());
                if start_off < end_off {
                    template_data.extend_from_slice(&mapped.memory[start_off..end_off]);
                }
            }
        }

        // Read relocated callback VAs (falling back to preferred callback_vas + delta).
        let mut callback_vas = Vec::new();
        if tls_dir.address_of_callbacks != 0 {
            let cb_table_va =
                relocate_va_if_preferred(tls_dir.address_of_callbacks, mapped, delta);
            if cb_table_va >= mapped.base_address {
                let mut rva = (cb_table_va - mapped.base_address) as u32;
                let step = match mapped.format {
                    PeFormat::Pe32 => 4u32,
                    PeFormat::Pe32Plus => 8u32,
                };
                for _ in 0..256 {
                    let Ok(va) = mapped.read_pointer_at_rva(rva) else {
                        break;
                    };
                    if va == 0 {
                        break;
                    }
                    callback_vas.push(relocate_va_if_preferred(va, mapped, delta));
                    rva = rva.saturating_add(step);
                }
            }
        }
        if callback_vas.is_empty() && !tls_dir.callback_vas.is_empty() {
            for &va in &tls_dir.callback_vas {
                callback_vas.push(relocate_va_if_preferred(va, mapped, delta));
            }
        }

        let static_mod = StaticTlsModule {
            module_name: module_name.to_string(),
            module_handle,
            tls_index,
            template_data,
            size_of_zero_fill: tls_dir.size_of_zero_fill as usize,
            callback_vas: callback_vas.clone(),
        };

        for thread_state in self.threads.values_mut() {
            thread_state
                .static_blocks
                .insert(module_handle, materialize_static_block(&static_mod));
        }

        self.static_modules.push(static_mod);

        // Dispatch TLS callbacks for DLL_PROCESS_ATTACH on the primary thread.
        let tid = self.primary_thread_id;
        for cb_va in callback_vas {
            self.callback_events.push(TlsCallbackEvent {
                module_name: module_name.to_string(),
                module_handle,
                callback_va: cb_va,
                reason: DllMainReason::ProcessAttach,
                thread_id: tid,
            });
        }

        Ok(tls_index)
    }

    /// Unregisters a PE module's static TLS entry, dispatching `DLL_PROCESS_DETACH`
    /// callbacks and freeing its static TLS index and per-thread data blocks.
    pub fn unregister_pe_tls(&mut self, module_handle: u64) {
        let Some(pos) = self
            .static_modules
            .iter()
            .position(|m| m.module_handle == module_handle)
        else {
            return;
        };
        let removed = self.static_modules.remove(pos);
        let tid = self.primary_thread_id;
        for cb_va in removed.callback_vas {
            self.callback_events.push(TlsCallbackEvent {
                module_name: removed.module_name.clone(),
                module_handle,
                callback_va: cb_va,
                reason: DllMainReason::ProcessDetach,
                thread_id: tid,
            });
        }
        self.tls_free(removed.tls_index);
        for t in self.threads.values_mut() {
            t.static_blocks.remove(&module_handle);
        }
    }

    /// Reads a thread's initialized static TLS block for `module_handle`.
    pub fn get_static_tls_data(&self, thread_id: u32, module_handle: u64) -> Option<&[u8]> {
        self.threads
            .get(&thread_id)?
            .static_blocks
            .get(&module_handle)
            .map(Vec::as_slice)
    }

    /// Mutably borrows a thread's initialized static TLS block for `module_handle`.
    pub fn get_static_tls_data_mut(
        &mut self,
        thread_id: u32,
        module_handle: u64,
    ) -> Option<&mut [u8]> {
        self.threads
            .get_mut(&thread_id)?
            .static_blocks
            .get_mut(&module_handle)
            .map(Vec::as_mut_slice)
    }

    fn dispatch_all_callbacks(&mut self, reason: DllMainReason, thread_id: u32) {
        for m in &self.static_modules {
            for &cb_va in &m.callback_vas {
                self.callback_events.push(TlsCallbackEvent {
                    module_name: m.module_name.clone(),
                    module_handle: m.module_handle,
                    callback_va: cb_va,
                    reason,
                    thread_id,
                });
            }
        }
    }

    fn dispatch_all_callbacks_reverse(&mut self, reason: DllMainReason, thread_id: u32) {
        for m in self.static_modules.iter().rev() {
            for &cb_va in &m.callback_vas {
                self.callback_events.push(TlsCallbackEvent {
                    module_name: m.module_name.clone(),
                    module_handle: m.module_handle,
                    callback_va: cb_va,
                    reason,
                    thread_id,
                });
            }
        }
    }
}

fn materialize_static_block(m: &StaticTlsModule) -> Vec<u8> {
    let mut buf = Vec::with_capacity(m.template_data.len() + m.size_of_zero_fill);
    buf.extend_from_slice(&m.template_data);
    buf.resize(m.template_data.len() + m.size_of_zero_fill, 0);
    buf
}

fn relocate_va_if_preferred(va: u64, mapped: &MappedImage, delta: u64) -> u64 {
    if delta == 0 {
        return va;
    }
    let img_len = mapped.memory.len() as u64;
    let in_mapped = va >= mapped.base_address && va < mapped.base_address.saturating_add(img_len);
    if in_mapped {
        return va;
    }
    let in_preferred =
        va >= mapped.preferred_base && va < mapped.preferred_base.saturating_add(img_len);
    if in_preferred {
        return va.wrapping_add(delta);
    }
    va
}

// ---------------------------------------------------------------------------
// SEH, x64 Unwind (.pdata / RtlLookupFunctionEntry) & VEH / VCH Runtime
// ---------------------------------------------------------------------------

pub const EXCEPTION_CONTINUE_EXECUTION: i32 = -1;
pub const EXCEPTION_CONTINUE_SEARCH: i32 = 0;
pub const EXCEPTION_EXECUTE_HANDLER: i32 = 1;

pub const STATUS_ACCESS_VIOLATION: u32 = 0xC000_0005;
pub const STATUS_ILLEGAL_INSTRUCTION: u32 = 0xC000_001D;
pub const STATUS_ARRAY_BOUNDS_EXCEEDED: u32 = 0xC000_008C;
pub const STATUS_INTEGER_DIVIDE_BY_ZERO: u32 = 0xC000_0094;
pub const STATUS_PRIVILEGED_INSTRUCTION: u32 = 0xC000_0096;
pub const STATUS_STACK_OVERFLOW: u32 = 0xC000_00FD;
pub const STATUS_BREAKPOINT: u32 = 0x8000_0003;
pub const STATUS_SINGLE_STEP: u32 = 0x8000_0004;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExceptionRecord {
    pub exception_code: u32,
    pub exception_flags: u32,
    pub exception_address: u64,
    pub exception_information: Vec<u64>,
}

impl ExceptionRecord {
    pub fn new(exception_code: u32, exception_address: u64) -> Self {
        Self {
            exception_code,
            exception_flags: 0,
            exception_address,
            exception_information: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExceptionContext {
    pub rip: u64,
    pub rsp: u64,
    pub rbp: u64,
    pub rax: u64,
    pub rbx: u64,
    pub rcx: u64,
    pub rdx: u64,
    pub rsi: u64,
    pub rdi: u64,
    pub r8: u64,
    pub r9: u64,
    pub r10: u64,
    pub r11: u64,
    pub r12: u64,
    pub r13: u64,
    pub r14: u64,
    pub r15: u64,
    pub eflags: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExceptionDisposition {
    ContinueExecution,
    ContinueSearch,
    ExecuteHandler,
}

impl ExceptionDisposition {
    pub fn from_nt_code(code: i32) -> Self {
        match code {
            EXCEPTION_CONTINUE_EXECUTION => Self::ContinueExecution,
            EXCEPTION_EXECUTE_HANDLER => Self::ExecuteHandler,
            _ => Self::ContinueSearch,
        }
    }
}

pub type VehCallbackFn = fn(&ExceptionRecord, &mut ExceptionContext) -> ExceptionDisposition;

#[derive(Clone)]
pub struct VectoredHandlerEntry {
    pub handle: u64,
    pub handler_va: u64,
    pub callback: Option<VehCallbackFn>,
}

impl fmt::Debug for VectoredHandlerEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VectoredHandlerEntry")
            .field("handle", &self.handle)
            .field("handler_va", &self.handler_va)
            .field("has_callback", &self.callback.is_some())
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DynamicFunctionTable {
    pub id: u64,
    pub base_address: u64,
    pub entries: Vec<RuntimeFunction>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FunctionEntryLookup {
    pub image_base: u64,
    pub runtime_function: RuntimeFunction,
    pub unwind_info: Option<UnwindInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExceptionDispatchResult {
    HandledByVeh {
        handle: u64,
        handler_va: u64,
        vch_invoked: Vec<u64>,
    },
    FrameHandlerFound {
        image_base: u64,
        runtime_function: RuntimeFunction,
        unwind_info: Option<UnwindInfo>,
        handler_va: Option<u64>,
    },
    Unhandled,
}

/// Manages x64 `RUNTIME_FUNCTION` lookup (`RtlLookupFunctionEntry`, `RtlAddFunctionTable`),
/// 32-bit SafeSEH validation, and Vectored Exception/Continue Handlers (VEH/VCH).
#[derive(Debug, Clone)]
pub struct SehRuntime {
    next_veh_handle: u64,
    next_table_id: u64,
    veh_handlers: Vec<VectoredHandlerEntry>,
    vch_handlers: Vec<VectoredHandlerEntry>,
    dynamic_tables: Vec<DynamicFunctionTable>,
}

impl Default for SehRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl SehRuntime {
    pub fn new() -> Self {
        Self {
            next_veh_handle: 0x0001_0001,
            next_table_id: 1,
            veh_handlers: Vec::new(),
            vch_handlers: Vec::new(),
            dynamic_tables: Vec::new(),
        }
    }

    /// `AddVectoredExceptionHandler(First, Handler)`: registers a VEH handler address.
    /// If `first` is `true`, inserts at the front of the VEH list; otherwise appends.
    pub fn add_vectored_exception_handler(&mut self, first: bool, handler_va: u64) -> u64 {
        self.add_vectored_exception_handler_internal(first, handler_va, None)
    }

    /// Registers a VEH handler with an in-process Rust callback for exception dispatch.
    pub fn add_vectored_exception_handler_with_fn(
        &mut self,
        first: bool,
        handler_va: u64,
        callback: VehCallbackFn,
    ) -> u64 {
        self.add_vectored_exception_handler_internal(first, handler_va, Some(callback))
    }

    fn add_vectored_exception_handler_internal(
        &mut self,
        first: bool,
        handler_va: u64,
        callback: Option<VehCallbackFn>,
    ) -> u64 {
        let handle = self.next_veh_handle;
        self.next_veh_handle += 1;
        let entry = VectoredHandlerEntry {
            handle,
            handler_va,
            callback,
        };
        if first {
            self.veh_handlers.insert(0, entry);
        } else {
            self.veh_handlers.push(entry);
        }
        handle
    }

    /// `RemoveVectoredExceptionHandler(Handle)`.
    pub fn remove_vectored_exception_handler(&mut self, handle: u64) -> bool {
        if let Some(pos) = self.veh_handlers.iter().position(|h| h.handle == handle) {
            self.veh_handlers.remove(pos);
            true
        } else {
            false
        }
    }

    /// `AddVectoredContinueHandler(First, Handler)`.
    pub fn add_vectored_continue_handler(
        &mut self,
        first: bool,
        handler_va: u64,
        callback: Option<VehCallbackFn>,
    ) -> u64 {
        let handle = self.next_veh_handle;
        self.next_veh_handle += 1;
        let entry = VectoredHandlerEntry {
            handle,
            handler_va,
            callback,
        };
        if first {
            self.vch_handlers.insert(0, entry);
        } else {
            self.vch_handlers.push(entry);
        }
        handle
    }

    /// `RemoveVectoredContinueHandler(Handle)`.
    pub fn remove_vectored_continue_handler(&mut self, handle: u64) -> bool {
        if let Some(pos) = self.vch_handlers.iter().position(|h| h.handle == handle) {
            self.vch_handlers.remove(pos);
            true
        } else {
            false
        }
    }

    pub fn veh_handlers(&self) -> &[VectoredHandlerEntry] {
        &self.veh_handlers
    }

    pub fn vch_handlers(&self) -> &[VectoredHandlerEntry] {
        &self.vch_handlers
    }

    /// `RtlAddFunctionTable`: registers a dynamic x64 `.pdata` table (used by JITs).
    pub fn rtl_add_function_table(
        &mut self,
        base_address: u64,
        mut entries: Vec<RuntimeFunction>,
    ) -> u64 {
        entries.sort_by_key(|e| e.begin_address);
        let id = self.next_table_id;
        self.next_table_id += 1;
        self.dynamic_tables.push(DynamicFunctionTable {
            id,
            base_address,
            entries,
        });
        id
    }

    /// `RtlDeleteFunctionTable`: removes a previously registered dynamic table.
    pub fn rtl_delete_function_table(&mut self, table_id: u64) -> bool {
        if let Some(pos) = self.dynamic_tables.iter().position(|t| t.id == table_id) {
            self.dynamic_tables.remove(pos);
            true
        } else {
            false
        }
    }

    /// `RtlLookupFunctionEntry`: locates the `RUNTIME_FUNCTION` entry covering
    /// `control_pc` via binary search over loaded PE32+ `.pdata` tables and dynamic
    /// function tables, and parses its `UNWIND_INFO` if present in the mapped image.
    pub fn rtl_lookup_function_entry(
        &self,
        control_pc: u64,
        modules: &[(&PeImage, &MappedImage)],
    ) -> Option<FunctionEntryLookup> {
        // 1. Search statically loaded PE modules.
        for &(pe, mapped) in modules {
            let base = mapped.base_address;
            let end = base.saturating_add(mapped.memory.len() as u64);
            if control_pc >= base && control_pc < end {
                let rva = (control_pc - base) as u32;
                if let Some(rf) = binary_search_runtime_function(&pe.exception_table, rva) {
                    let unwind_info =
                        parse_unwind_info_from_mapped(mapped, rf.unwind_info_address).ok();
                    return Some(FunctionEntryLookup {
                        image_base: base,
                        runtime_function: rf,
                        unwind_info,
                    });
                }
            }
        }

        // 2. Search dynamically registered function tables.
        for table in &self.dynamic_tables {
            if control_pc >= table.base_address {
                let delta = control_pc - table.base_address;
                if delta <= u32::MAX as u64 {
                    if let Some(rf) = binary_search_runtime_function(&table.entries, delta as u32) {
                        return Some(FunctionEntryLookup {
                            image_base: table.base_address,
                            runtime_function: rf,
                            unwind_info: None,
                        });
                    }
                }
            }
        }

        None
    }

    /// Validates a 32-bit x86 SEH handler VA against the PE's SafeSEH table in
    /// `IMAGE_LOAD_CONFIG_DIRECTORY` (returns `true` if no SafeSEH table is declared
    /// or if the handler's RVA is present in the sorted `SEHandlerTable`).
    pub fn is_valid_safe_seh_handler(
        pe: &PeImage,
        mapped: &MappedImage,
        handler_va: u64,
    ) -> bool {
        let Some(lc) = &pe.load_config else {
            return true;
        };
        if lc.se_handler_table == 0 || lc.se_handler_count == 0 {
            return true;
        }
        if handler_va < mapped.base_address {
            return false;
        }
        let target_rva = (handler_va - mapped.base_address) as u32;
        let delta = mapped.base_address.wrapping_sub(mapped.preferred_base);
        let table_va = relocate_va_if_preferred(lc.se_handler_table, mapped, delta);
        if table_va < mapped.base_address {
            return false;
        }
        let table_rva = (table_va - mapped.base_address) as u32;
        let count = lc.se_handler_count.min(4096) as usize;

        // Binary search the sorted array of 32-bit handler RVAs.
        let mut lo = 0usize;
        let mut hi = count;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let entry_rva = table_rva.saturating_add((mid * 4) as u32);
            let Ok(val) = mapped.read_u32_at_rva(entry_rva) else {
                return false;
            };
            if val == target_rva {
                return true;
            } else if val < target_rva {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        false
    }

    /// Dispatches an exception following Windows NT order:
    /// 1. Walk VEH handlers front-to-back. If one returns `ContinueExecution`,
    ///    invoke VCH handlers and return `HandledByVeh`.
    /// 2. Otherwise call `RtlLookupFunctionEntry(context.rip)` to find the x64
    ///    frame's `RUNTIME_FUNCTION` and `UNWIND_INFO` exception handler.
    pub fn dispatch_exception(
        &self,
        record: &ExceptionRecord,
        context: &mut ExceptionContext,
        modules: &[(&PeImage, &MappedImage)],
    ) -> ExceptionDispatchResult {
        for veh in &self.veh_handlers {
            if let Some(cb) = veh.callback {
                if cb(record, context) == ExceptionDisposition::ContinueExecution {
                    let mut vch_invoked = Vec::new();
                    for vch in &self.vch_handlers {
                        vch_invoked.push(vch.handle);
                        if let Some(vch_cb) = vch.callback {
                            let _ = vch_cb(record, context);
                        }
                    }
                    return ExceptionDispatchResult::HandledByVeh {
                        handle: veh.handle,
                        handler_va: veh.handler_va,
                        vch_invoked,
                    };
                }
            }
        }

        let pc = if context.rip != 0 {
            context.rip
        } else {
            record.exception_address
        };

        if let Some(found) = self.rtl_lookup_function_entry(pc, modules) {
            let handler_va = found.unwind_info.as_ref().and_then(|ui| {
                if (ui.flags & UNW_FLAG_EHANDLER) != 0 {
                    ui.exception_handler_rva
                        .map(|rva| found.image_base.wrapping_add(rva as u64))
                } else {
                    None
                }
            });
            return ExceptionDispatchResult::FrameHandlerFound {
                image_base: found.image_base,
                runtime_function: found.runtime_function,
                unwind_info: found.unwind_info,
                handler_va,
            };
        }

        ExceptionDispatchResult::Unhandled
    }
}

/// Binary searches a sorted slice of `RuntimeFunction` entries for `begin_address <= rva < end_address`.
pub fn binary_search_runtime_function(
    table: &[RuntimeFunction],
    rva: u32,
) -> Option<RuntimeFunction> {
    if table.is_empty() {
        return None;
    }
    let idx = table.partition_point(|f| f.begin_address <= rva);
    if idx == 0 {
        return None;
    }
    let candidate = table[idx - 1];
    if rva >= candidate.begin_address && rva < candidate.end_address {
        Some(candidate)
    } else {
        None
    }
}
