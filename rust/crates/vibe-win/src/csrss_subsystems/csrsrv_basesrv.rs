//! Zero-dependency `#![forbid(unsafe_code)]` Rust implementation of
//! `csrsrv.dll`, `basesrv.dll`, and `sxssrv.dll` for the Windows NT CSRSS
//! subsystem server architecture (NT 3.1 through Windows 11).

use std::collections::{BTreeMap, HashMap, VecDeque};

/// NTSTATUS type used across CSRSS subsystem APIs.
pub type NtStatus = i32;

pub const STATUS_SUCCESS: NtStatus = 0x0000_0000_u32 as i32;
pub const STATUS_UNSUCCESSFUL: NtStatus = 0xC000_0001_u32 as i32;
pub const STATUS_NOT_IMPLEMENTED: NtStatus = 0xC000_0002_u32 as i32;
pub const STATUS_INVALID_HANDLE: NtStatus = 0xC000_0008_u32 as i32;
pub const STATUS_INVALID_PARAMETER: NtStatus = 0xC000_000D_u32 as i32;
pub const STATUS_NO_MEMORY: NtStatus = 0xC000_0017_u32 as i32;
pub const STATUS_ACCESS_DENIED: NtStatus = 0xC000_0022_u32 as i32;
pub const STATUS_OBJECT_NAME_NOT_FOUND: NtStatus = 0xC000_0034_u32 as i32;
pub const STATUS_OBJECT_NAME_COLLISION: NtStatus = 0xC000_0035_u32 as i32;
pub const STATUS_PORT_DISCONNECTED: NtStatus = 0xC000_0037_u32 as i32;
pub const STATUS_NOT_SUPPORTED: NtStatus = 0xC000_00BB_u32 as i32;
pub const STATUS_NOT_FOUND: NtStatus = 0xC000_0225_u32 as i32;
pub const STATUS_SHUTDOWN_IN_PROGRESS: NtStatus = 0xC000_02FE_u32 as i32;
pub const STATUS_CANCELLED: NtStatus = 0xC000_0120_u32 as i32;
pub const STATUS_SXS_CANT_GEN_ACTCTX: NtStatus = 0xC015_0002_u32 as i32;
pub const STATUS_SXS_INVALID_ACTCTXDATA_FORMAT: NtStatus = 0xC015_0003_u32 as i32;

/// Well-known CSRSS LPC port names.
pub const CSR_API_PORT_NAME: &str = "\\Windows\\ApiPort";
pub const CSR_SB_API_PORT_NAME: &str = "\\Windows\\SbApiPort";

/// Standard CSRSS server DLL indices.
pub const CSRSRV_SERVERDLL_INDEX: u16 = 0;
pub const BASESRV_SERVERDLL_INDEX: u16 = 1;
pub const CONSRV_SERVERDLL_INDEX: u16 = 2;
pub const USERSRV_SERVERDLL_INDEX: u16 = 3;

/// Default process shutdown priority level (Win32 applications).
pub const CSR_DEFAULT_SHUTDOWN_LEVEL: u32 = 0x0280;
/// Maximum process shutdown priority level (shut down first).
pub const CSR_MAX_SHUTDOWN_LEVEL: u32 = 0x04FF;
/// Minimum process shutdown priority level (shut down last).
pub const CSR_MIN_SHUTDOWN_LEVEL: u32 = 0x0000;

/// Process shutdown flags.
pub const SHUTDOWN_NORETRY: u32 = 0x0000_0001;

/// CsrProcess flags.
pub const CSR_PROCESS_CONSOLEAPP: u32 = 0x0000_0001;
pub const CSR_PROCESS_TERMINATING: u32 = 0x0000_0002;
pub const CSR_PROCESS_SYSTEM: u32 = 0x0000_0004;
pub const CSR_PROCESS_CONNECTED_USER: u32 = 0x0000_0008;

/// `CsrUnhandledExceptionFilter` dispositions.
pub const EXCEPTION_CONTINUE_SEARCH: i32 = 0;
pub const EXCEPTION_EXECUTE_HANDLER: i32 = 1;
pub const EXCEPTION_CONTINUE_EXECUTION: i32 = -1;

/// `DefineDosDeviceW` flags.
pub const DDD_RAW_TARGET_PATH: u32 = 0x0000_0001;
pub const DDD_REMOVE_DEFINITION: u32 = 0x0000_0002;
pub const DDD_EXACT_MATCH_ON_REMOVE: u32 = 0x0000_0004;
pub const DDD_NO_BROADCAST_SYSTEM: u32 = 0x0000_0008;
pub const DDD_LUID_BROADCAST_DRIVE: u32 = 0x0000_0010;

/// Win32 process creation flags relevant to `BaseSrvCreateProcess`.
pub const CREATE_SUSPENDED: u32 = 0x0000_0004;
pub const DETACHED_PROCESS: u32 = 0x0000_0008;
pub const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
pub const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
pub const DEBUG_PROCESS: u32 = 0x0000_0001;

/// Encoded CSRSS API number: high 16 bits = server DLL index, low 16 bits = API ordinal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CsrApiNumber(pub u32);

impl CsrApiNumber {
    pub const fn new(server_dll_index: u16, api_index: u16) -> Self {
        Self(((server_dll_index as u32) << 16) | (api_index as u32))
    }

    pub const fn server_dll_index(self) -> u16 {
        (self.0 >> 16) as u16
    }

    pub const fn api_index(self) -> u16 {
        (self.0 & 0xFFFF) as u16
    }
}

/// Standard `csrsrv.dll` API ordinals (index 0).
pub const CSRP_CLIENT_CONNECT: u16 = 0;
pub const CSRP_THREAD_CONNECT: u16 = 1;
pub const CSRP_PROFILE_CONTROL: u16 = 2;
pub const CSRP_IDENTIFY_ALERTABLE: u16 = 3;
pub const CSRP_SET_PRIORITY_CLASS: u16 = 4;

/// Standard `basesrv.dll` API ordinals (index 1).
pub const BASEP_CREATE_PROCESS: u16 = 0;
pub const BASEP_CREATE_THREAD: u16 = 1;
pub const BASEP_GET_TEMP_FILE: u16 = 2;
pub const BASEP_EXIT_PROCESS: u16 = 3;
pub const BASEP_DEFINE_DOS_DEVICE: u16 = 4;
pub const BASEP_SOUND_SENTRY_NOTIFICATION: u16 = 5;
pub const BASEP_REGISTER_THREAD: u16 = 6;
pub const BASEP_SXS_CREATE_ACTIVATION_CONTEXT: u16 = 7;
pub const BASEP_CHECK_APPLICATION_COMPATIBILITY: u16 = 8;

/// NT `CLIENT_ID` identifying a process and thread pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ClientId {
    pub unique_process: u32,
    pub unique_thread: u32,
}

impl ClientId {
    pub const fn new(unique_process: u32, unique_thread: u32) -> Self {
        Self {
            unique_process,
            unique_thread,
        }
    }
}

/// Locally Unique Identifier (LUID) used for logon sessions and shutdown callers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Luid {
    pub low_part: u32,
    pub high_part: i32,
}

impl Luid {
    pub const fn new(low_part: u32, high_part: i32) -> Self {
        Self {
            low_part,
            high_part,
        }
    }

    pub const SYSTEM: Self = Self {
        low_part: 0x3E7,
        high_part: 0,
    };
}

/// Configuration passed to `CsrServerInitialization`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrInitConfig {
    pub session_id: u32,
    pub object_directory: String,
    pub api_port_name: String,
    pub sb_api_port_name: String,
    pub max_shared_heap_kb: u32,
    pub initial_static_threads: u32,
    pub server_dlls: Vec<String>,
}

impl Default for CsrInitConfig {
    fn default() -> Self {
        Self {
            session_id: 1,
            object_directory: "\\Windows".to_string(),
            api_port_name: CSR_API_PORT_NAME.to_string(),
            sb_api_port_name: CSR_SB_API_PORT_NAME.to_string(),
            max_shared_heap_kb: 3072,
            initial_static_threads: 2,
            server_dlls: vec![
                "csrsrv.dll".to_string(),
                "basesrv.dll".to_string(),
                "winsrv.dll".to_string(),
                "sxssrv.dll".to_string(),
            ],
        }
    }
}

/// Registered CSRSS server DLL entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrServerDll {
    pub index: u16,
    pub name: String,
    pub api_base: u32,
    pub max_api_number: u32,
    pub initialized: bool,
}

/// Static server thread servicing LPC requests on `\Windows\ApiPort`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrStaticServerThread {
    pub thread_handle: u64,
    pub client_id: ClientId,
    pub flags: u32,
    pub active: bool,
    pub handled_requests: u64,
}

/// CSRSS per-process state tracked by `csrsrv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrProcess {
    pub pid: u32,
    pub parent_pid: u32,
    pub session_id: u32,
    pub image_name: String,
    pub shutdown_level: u32,
    pub shutdown_flags: u32,
    pub flags: u32,
    pub reference_count: u32,
    pub lock_count: u32,
    pub luid: Luid,
    pub connected_to_user: bool,
    pub user_connection_handle: Option<u64>,
    pub threads: Vec<u32>,
}

/// CSRSS per-thread state tracked by `csrsrv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrThread {
    pub client_id: ClientId,
    pub thread_handle: u64,
    pub create_time: u64,
    pub flags: u32,
    pub reference_count: u32,
    pub connected_to_user: bool,
}

/// LPC request sent over `\Windows\ApiPort`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrApiRequest {
    pub client_id: ClientId,
    pub api_number: CsrApiNumber,
    pub payload: Vec<u8>,
    pub text_args: Vec<String>,
    pub numeric_args: Vec<u64>,
}

impl CsrApiRequest {
    pub fn new(client_id: ClientId, api_number: CsrApiNumber) -> Self {
        Self {
            client_id,
            api_number,
            payload: Vec::new(),
            text_args: Vec::new(),
            numeric_args: Vec::new(),
        }
    }
}

/// LPC reply returned from `\Windows\ApiPort`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrApiReply {
    pub status: NtStatus,
    pub return_value: u64,
    pub payload: Vec<u8>,
    pub text_result: Option<String>,
}

impl CsrApiReply {
    pub fn ok(return_value: u64) -> Self {
        Self {
            status: STATUS_SUCCESS,
            return_value,
            payload: Vec::new(),
            text_result: None,
        }
    }

    pub fn err(status: NtStatus) -> Self {
        Self {
            status,
            return_value: 0,
            payload: Vec::new(),
            text_result: None,
        }
    }
}

/// Structured record captured by `CsrUnhandledExceptionFilter`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrExceptionRecord {
    pub exception_code: u32,
    pub exception_address: u64,
    pub thread_id: u32,
    pub continuable: bool,
    pub disposition: i32,
    pub description: String,
}

/// Result of a per-process shutdown notification during `CsrShutdownProcesses`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CsrShutdownResponse {
    Continue,
    Cancelled,
    Killed,
    Skipped,
}

/// Audit log entry emitted during `CsrShutdownProcesses`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrShutdownEvent {
    pub pid: u32,
    pub image_name: String,
    pub shutdown_level: u32,
    pub response: CsrShutdownResponse,
}

/// Summary returned by `CsrShutdownProcesses`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrShutdownSummary {
    pub status: NtStatus,
    pub caller_luid: Luid,
    pub flags: u32,
    pub events: Vec<CsrShutdownEvent>,
    pub cancelled_by_pid: Option<u32>,
}

/// `csrsrv.dll` core server state.
#[derive(Debug, Clone)]
pub struct CsrServer {
    initialized: bool,
    config: CsrInitConfig,
    api_port_open: bool,
    sb_api_port_open: bool,
    server_dlls: BTreeMap<u16, CsrServerDll>,
    static_threads: Vec<CsrStaticServerThread>,
    processes: BTreeMap<u32, CsrProcess>,
    threads: HashMap<ClientId, CsrThread>,
    connected_ports: HashMap<u32, u64>,
    exception_log: Vec<CsrExceptionRecord>,
    next_handle: u64,
    next_static_tid: u32,
    tick_counter: u64,
    total_api_dispatches: u64,
    shutdown_in_progress: bool,
}

impl Default for CsrServer {
    fn default() -> Self {
        Self::new()
    }
}

impl CsrServer {
    pub fn new() -> Self {
        Self {
            initialized: false,
            config: CsrInitConfig::default(),
            api_port_open: false,
            sb_api_port_open: false,
            server_dlls: BTreeMap::new(),
            static_threads: Vec::new(),
            processes: BTreeMap::new(),
            threads: HashMap::new(),
            connected_ports: HashMap::new(),
            exception_log: Vec::new(),
            next_handle: 0x1000,
            next_static_tid: 100,
            tick_counter: 1,
            total_api_dispatches: 0,
            shutdown_in_progress: false,
        }
    }

    /// `CsrServerInitialization`: initializes CSRSS server DLL table, LPC API
    /// ports (`\Windows\ApiPort` and `\Windows\SbApiPort`), and static server
    /// worker threads.
    pub fn csr_server_initialization(&mut self, config: CsrInitConfig) -> NtStatus {
        if config.api_port_name.is_empty() || config.object_directory.is_empty() {
            return STATUS_INVALID_PARAMETER;
        }
        self.config = config.clone();
        self.api_port_open = true;
        self.sb_api_port_open = true;
        self.server_dlls.clear();

        self.server_dlls.insert(
            CSRSRV_SERVERDLL_INDEX,
            CsrServerDll {
                index: CSRSRV_SERVERDLL_INDEX,
                name: "csrsrv.dll".to_string(),
                api_base: 0,
                max_api_number: 5,
                initialized: true,
            },
        );
        self.server_dlls.insert(
            BASESRV_SERVERDLL_INDEX,
            CsrServerDll {
                index: BASESRV_SERVERDLL_INDEX,
                name: "basesrv.dll".to_string(),
                api_base: 0,
                max_api_number: 16,
                initialized: true,
            },
        );
        self.server_dlls.insert(
            CONSRV_SERVERDLL_INDEX,
            CsrServerDll {
                index: CONSRV_SERVERDLL_INDEX,
                name: "conhostv2.dll".to_string(),
                api_base: 0,
                max_api_number: 64,
                initialized: true,
            },
        );
        self.server_dlls.insert(
            USERSRV_SERVERDLL_INDEX,
            CsrServerDll {
                index: USERSRV_SERVERDLL_INDEX,
                name: "winsrv.dll".to_string(),
                api_base: 0,
                max_api_number: 32,
                initialized: true,
            },
        );

        self.static_threads.clear();
        for _ in 0..config.initial_static_threads.max(1) {
            let tid = self.next_static_tid;
            self.next_static_tid += 4;
            let handle = self.alloc_handle();
            let _ = self.csr_add_static_server_thread(handle, ClientId::new(4, tid), 0);
        }

        self.initialized = true;
        STATUS_SUCCESS
    }

    /// `CsrAddStaticServerThread`: adds a static worker thread to the CSRSS
    /// LPC port listener pool.
    pub fn csr_add_static_server_thread(
        &mut self,
        thread_handle: u64,
        client_id: ClientId,
        flags: u32,
    ) -> Result<CsrStaticServerThread, NtStatus> {
        if thread_handle == 0 || client_id.unique_thread == 0 {
            return Err(STATUS_INVALID_PARAMETER);
        }
        if self
            .static_threads
            .iter()
            .any(|t| t.client_id == client_id && t.active)
        {
            return Err(STATUS_OBJECT_NAME_COLLISION);
        }
        let entry = CsrStaticServerThread {
            thread_handle,
            client_id,
            flags,
            active: true,
            handled_requests: 0,
        };
        self.static_threads.push(entry.clone());
        Ok(entry)
    }

    /// `CsrCreateProcess`: registers a Win32 process with `csrsrv.dll`.
    pub fn csr_create_process(
        &mut self,
        pid: u32,
        parent_pid: u32,
        initial_tid: u32,
        image_name: impl Into<String>,
        flags: u32,
        luid: Luid,
    ) -> NtStatus {
        if pid == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        if self.processes.contains_key(&pid) {
            return STATUS_OBJECT_NAME_COLLISION;
        }
        let inherited_level = self
            .processes
            .get(&parent_pid)
            .map(|p| p.shutdown_level)
            .unwrap_or(CSR_DEFAULT_SHUTDOWN_LEVEL);

        let process = CsrProcess {
            pid,
            parent_pid,
            session_id: self.config.session_id,
            image_name: image_name.into(),
            shutdown_level: inherited_level.clamp(CSR_MIN_SHUTDOWN_LEVEL, CSR_MAX_SHUTDOWN_LEVEL),
            shutdown_flags: 0,
            flags,
            reference_count: 1,
            lock_count: 0,
            luid,
            connected_to_user: false,
            user_connection_handle: None,
            threads: Vec::new(),
        };
        self.processes.insert(pid, process);

        if initial_tid != 0 {
            let handle = self.alloc_handle();
            let status = self.csr_create_thread(ClientId::new(pid, initial_tid), handle, 0);
            if status != STATUS_SUCCESS {
                self.processes.remove(&pid);
                return status;
            }
        }
        STATUS_SUCCESS
    }

    /// `CsrDestroyProcess`: marks a process terminating, detaches all its
    /// threads, and removes it from the CSRSS process table.
    pub fn csr_destroy_process(&mut self, pid: u32) -> NtStatus {
        let Some(mut proc_entry) = self.processes.remove(&pid) else {
            return STATUS_NOT_FOUND;
        };
        proc_entry.flags |= CSR_PROCESS_TERMINATING;
        for tid in &proc_entry.threads {
            self.threads.remove(&ClientId::new(pid, *tid));
        }
        self.connected_ports.remove(&pid);
        STATUS_SUCCESS
    }

    /// `CsrCreateThread`: attaches a new thread to an existing `CsrProcess`.
    pub fn csr_create_thread(
        &mut self,
        client_id: ClientId,
        thread_handle: u64,
        flags: u32,
    ) -> NtStatus {
        if client_id.unique_process == 0 || client_id.unique_thread == 0 || thread_handle == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        let Some(proc_entry) = self.processes.get_mut(&client_id.unique_process) else {
            return STATUS_NOT_FOUND;
        };
        if self.threads.contains_key(&client_id) {
            return STATUS_OBJECT_NAME_COLLISION;
        }
        self.tick_counter += 1;
        let thread = CsrThread {
            client_id,
            thread_handle,
            create_time: self.tick_counter,
            flags,
            reference_count: 1,
            connected_to_user: proc_entry.connected_to_user,
        };
        proc_entry.threads.push(client_id.unique_thread);
        proc_entry.reference_count += 1;
        self.threads.insert(client_id, thread);
        STATUS_SUCCESS
    }

    /// `CsrDestroyThread`: detaches and removes a thread from its parent process.
    pub fn csr_destroy_thread(&mut self, client_id: ClientId) -> NtStatus {
        if self.threads.remove(&client_id).is_none() {
            return STATUS_NOT_FOUND;
        }
        if let Some(proc_entry) = self.processes.get_mut(&client_id.unique_process) {
            proc_entry
                .threads
                .retain(|&tid| tid != client_id.unique_thread);
            proc_entry.reference_count = proc_entry.reference_count.saturating_sub(1);
        }
        STATUS_SUCCESS
    }

    /// `CsrLockProcessByClientId`: acquires a process reference/lock by PID.
    pub fn csr_lock_process_by_client_id(&mut self, pid: u32) -> Result<CsrProcess, NtStatus> {
        let Some(proc_entry) = self.processes.get_mut(&pid) else {
            return Err(STATUS_NOT_FOUND);
        };
        if (proc_entry.flags & CSR_PROCESS_TERMINATING) != 0 {
            return Err(STATUS_UNSUCCESSFUL);
        }
        proc_entry.lock_count += 1;
        proc_entry.reference_count += 1;
        Ok(proc_entry.clone())
    }

    /// `CsrUnlockProcess`: releases a lock acquired via `CsrLockProcessByClientId`.
    pub fn csr_unlock_process(&mut self, pid: u32) -> NtStatus {
        let Some(proc_entry) = self.processes.get_mut(&pid) else {
            return STATUS_NOT_FOUND;
        };
        if proc_entry.lock_count == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        proc_entry.lock_count -= 1;
        proc_entry.reference_count = proc_entry.reference_count.saturating_sub(1);
        STATUS_SUCCESS
    }

    /// `CsrConnectToUser`: connects the calling process and thread to the
    /// Win32k/USER subsystem, returning a non-zero connection handle.
    pub fn csr_connect_to_user(&mut self, client_id: ClientId) -> Result<u64, NtStatus> {
        if !self.initialized {
            return Err(STATUS_UNSUCCESSFUL);
        }
        if !self.processes.contains_key(&client_id.unique_process) {
            return Err(STATUS_NOT_FOUND);
        }
        let new_handle = self.alloc_handle();
        let proc_entry = self
            .processes
            .get_mut(&client_id.unique_process)
            .expect("checked above");
        let handle = match proc_entry.user_connection_handle {
            Some(existing) => existing,
            None => {
                proc_entry.user_connection_handle = Some(new_handle);
                new_handle
            }
        };
        proc_entry.connected_to_user = true;
        proc_entry.flags |= CSR_PROCESS_CONNECTED_USER;

        if let Some(thread) = self.threads.get_mut(&client_id) {
            thread.connected_to_user = true;
        }
        Ok(handle)
    }

    /// Updates a process's shutdown priority level (`0x000..=0x4FF`) and flags
    /// (`SetProcessShutdownParameters`).
    pub fn set_process_shutdown_parameters(
        &mut self,
        pid: u32,
        level: u32,
        flags: u32,
    ) -> NtStatus {
        if level > CSR_MAX_SHUTDOWN_LEVEL {
            return STATUS_INVALID_PARAMETER;
        }
        let Some(proc_entry) = self.processes.get_mut(&pid) else {
            return STATUS_NOT_FOUND;
        };
        proc_entry.shutdown_level = level;
        proc_entry.shutdown_flags = flags;
        STATUS_SUCCESS
    }

    /// Connects a client process to `\Windows\ApiPort` and returns a port handle.
    pub fn connect_api_port(&mut self, pid: u32) -> Result<u64, NtStatus> {
        if !self.api_port_open {
            return Err(STATUS_PORT_DISCONNECTED);
        }
        if !self.processes.contains_key(&pid) {
            return Err(STATUS_NOT_FOUND);
        }
        if let Some(&existing) = self.connected_ports.get(&pid) {
            return Ok(existing);
        }
        let handle = self.alloc_handle();
        self.connected_ports.insert(pid, handle);
        Ok(handle)
    }

    /// Dispatches an LPC request targeting `\Windows\ApiPort` for `csrsrv.dll`
    /// itself (server DLL index 0). Requests for other server DLLs return
    /// `Err(server_dll_index)` so the host can route them to `BaseSrv`,
    /// `ConHostV2`, or `WinSrv`.
    pub fn dispatch_api_port(&mut self, request: &CsrApiRequest) -> Result<CsrApiReply, u16> {
        if !self.api_port_open {
            return Ok(CsrApiReply::err(STATUS_PORT_DISCONNECTED));
        }
        self.total_api_dispatches += 1;
        if !self.static_threads.is_empty() {
            let idx = (self.total_api_dispatches as usize) % self.static_threads.len();
            self.static_threads[idx].handled_requests += 1;
        }

        let dll_index = request.api_number.server_dll_index();
        if !self.server_dlls.contains_key(&dll_index) {
            return Ok(CsrApiReply::err(STATUS_NOT_IMPLEMENTED));
        }
        if dll_index != CSRSRV_SERVERDLL_INDEX {
            return Err(dll_index);
        }

        let reply = match request.api_number.api_index() {
            CSRP_CLIENT_CONNECT => match self.connect_api_port(request.client_id.unique_process) {
                Ok(handle) => CsrApiReply::ok(handle),
                Err(status) => CsrApiReply::err(status),
            },
            CSRP_THREAD_CONNECT => match self.csr_connect_to_user(request.client_id) {
                Ok(handle) => CsrApiReply::ok(handle),
                Err(status) => CsrApiReply::err(status),
            },
            CSRP_IDENTIFY_ALERTABLE => {
                if self.threads.contains_key(&request.client_id) {
                    CsrApiReply::ok(1)
                } else {
                    CsrApiReply::err(STATUS_NOT_FOUND)
                }
            }
            CSRP_PROFILE_CONTROL | CSRP_SET_PRIORITY_CLASS => CsrApiReply::ok(0),
            _ => CsrApiReply::err(STATUS_NOT_IMPLEMENTED),
        };
        Ok(reply)
    }

    /// `CsrUnhandledExceptionFilter`: records an unhandled exception in a
    /// CSRSS thread without terminating the subsystem host.
    pub fn csr_unhandled_exception_filter(
        &mut self,
        exception_code: u32,
        exception_address: u64,
        thread_id: u32,
        continuable: bool,
        description: impl Into<String>,
    ) -> i32 {
        let disposition = if continuable {
            EXCEPTION_EXECUTE_HANDLER
        } else {
            EXCEPTION_CONTINUE_SEARCH
        };
        self.exception_log.push(CsrExceptionRecord {
            exception_code,
            exception_address,
            thread_id,
            continuable,
            disposition,
            description: description.into(),
        });
        disposition
    }

    /// `CsrShutdownProcesses`: shuts down registered Win32 processes in strict
    /// descending priority-level order from `0x4FF` down to `0x000`.
    ///
    /// Within the same priority level, processes are visited in descending PID
    /// order (most recently created first). System-flagged processes
    /// (`CSR_PROCESS_SYSTEM`) are skipped. The caller-supplied callback decides
    /// how each process responds (`Continue`, `Cancelled`, `Killed`, `Skipped`);
    /// if `force` is true, `Cancelled` responses are upgraded to `Killed`.
    pub fn csr_shutdown_processes<F>(
        &mut self,
        caller_luid: Luid,
        flags: u32,
        force: bool,
        mut notify_process: F,
    ) -> CsrShutdownSummary
    where
        F: FnMut(&CsrProcess, u32) -> CsrShutdownResponse,
    {
        if self.shutdown_in_progress {
            return CsrShutdownSummary {
                status: STATUS_SHUTDOWN_IN_PROGRESS,
                caller_luid,
                flags,
                events: Vec::new(),
                cancelled_by_pid: None,
            };
        }
        self.shutdown_in_progress = true;

        let mut buckets: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
        for proc_entry in self.processes.values() {
            let level = proc_entry
                .shutdown_level
                .clamp(CSR_MIN_SHUTDOWN_LEVEL, CSR_MAX_SHUTDOWN_LEVEL);
            buckets.entry(level).or_default().push(proc_entry.pid);
        }

        let mut events = Vec::new();
        let mut cancelled_by_pid = None;
        let mut to_destroy = Vec::new();

        'outer: for level in (CSR_MIN_SHUTDOWN_LEVEL..=CSR_MAX_SHUTDOWN_LEVEL).rev() {
            let Some(mut pids) = buckets.remove(&level) else {
                continue;
            };
            pids.sort_unstable_by(|a, b| b.cmp(a));
            for pid in pids {
                let Some(proc_snapshot) = self.processes.get(&pid).cloned() else {
                    continue;
                };
                if (proc_snapshot.flags & CSR_PROCESS_SYSTEM) != 0 {
                    events.push(CsrShutdownEvent {
                        pid,
                        image_name: proc_snapshot.image_name,
                        shutdown_level: level,
                        response: CsrShutdownResponse::Skipped,
                    });
                    continue;
                }

                let mut response = notify_process(&proc_snapshot, flags);
                if response == CsrShutdownResponse::Cancelled && force {
                    response = CsrShutdownResponse::Killed;
                }

                events.push(CsrShutdownEvent {
                    pid,
                    image_name: proc_snapshot.image_name.clone(),
                    shutdown_level: level,
                    response,
                });

                match response {
                    CsrShutdownResponse::Continue | CsrShutdownResponse::Killed => {
                        to_destroy.push(pid);
                    }
                    CsrShutdownResponse::Skipped => {}
                    CsrShutdownResponse::Cancelled => {
                        cancelled_by_pid = Some(pid);
                        break 'outer;
                    }
                }
            }
        }

        let status = if cancelled_by_pid.is_some() {
            STATUS_CANCELLED
        } else {
            for pid in to_destroy {
                let _ = self.csr_destroy_process(pid);
            }
            STATUS_SUCCESS
        };

        self.shutdown_in_progress = false;
        CsrShutdownSummary {
            status,
            caller_luid,
            flags,
            events,
            cancelled_by_pid,
        }
    }

    pub fn is_initialized(&self) -> bool {
        self.initialized
    }

    pub fn is_api_port_open(&self) -> bool {
        self.api_port_open
    }

    pub fn api_port_name(&self) -> &str {
        &self.config.api_port_name
    }

    pub fn static_threads(&self) -> &[CsrStaticServerThread] {
        &self.static_threads
    }

    pub fn server_dlls(&self) -> &BTreeMap<u16, CsrServerDll> {
        &self.server_dlls
    }

    pub fn process(&self, pid: u32) -> Option<&CsrProcess> {
        self.processes.get(&pid)
    }

    pub fn process_count(&self) -> usize {
        self.processes.len()
    }

    pub fn thread(&self, client_id: ClientId) -> Option<&CsrThread> {
        self.threads.get(&client_id)
    }

    pub fn exception_log(&self) -> &[CsrExceptionRecord] {
        &self.exception_log
    }

    pub fn total_api_dispatches(&self) -> u64 {
        self.total_api_dispatches
    }

    fn alloc_handle(&mut self) -> u64 {
        let h = self.next_handle;
        self.next_handle += 4;
        h
    }
}

/// `BASE_STATIC_SERVER_DATA` shared read-only section populated by `basesrv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseStaticServerData {
    pub windows_directory: String,
    pub windows_system_directory: String,
    pub named_object_directory: String,
    pub windows_major_version: u32,
    pub windows_minor_version: u32,
    pub build_number: u32,
    pub csd_number: u16,
    pub default_separate_vdm: bool,
    pub is_wow64: bool,
    pub page_size: u32,
}

impl Default for BaseStaticServerData {
    fn default() -> Self {
        Self {
            windows_directory: "C:\\Windows".to_string(),
            windows_system_directory: "C:\\Windows\\System32".to_string(),
            named_object_directory: "\\Sessions\\1\\BaseNamedObjects".to_string(),
            windows_major_version: 10,
            windows_minor_version: 0,
            build_number: 19045,
            csd_number: 0,
            default_separate_vdm: false,
            is_wow64: false,
            page_size: 4096,
        }
    }
}

/// Process record tracked by `basesrv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseProcessRecord {
    pub pid: u32,
    pub parent_pid: u32,
    pub image_path: String,
    pub creation_flags: u32,
    pub threads: Vec<u32>,
    pub exit_code: Option<u32>,
    pub active: bool,
}

/// Parsed Side-by-Side (`sxssrv.dll`) activation context.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SxsActivationContext {
    pub handle: u64,
    pub owner_pid: u32,
    pub assembly_name: String,
    pub version: String,
    pub processor_architecture: String,
    pub public_key_token: String,
    pub dll_redirections: BTreeMap<String, String>,
    pub com_classes: Vec<String>,
}

/// Request input to `BaseSrvSxsCreateActivationContext`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SxsActivationContextRequest {
    pub owner_pid: u32,
    pub assembly_name: String,
    pub version: String,
    pub processor_architecture: String,
    pub public_key_token: String,
    pub manifest_xml: Option<String>,
    pub dependent_dlls: Vec<(String, String)>,
}

/// SoundSentry accessibility flash notification recorded by `basesrv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoundSentryEvent {
    pub process_id: u32,
    pub video_mode: u32,
    pub milliseconds: u32,
}

/// Application compatibility shim rule stored in `BaseSrv`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppCompatRule {
    pub exe_name_lower: String,
    pub compat_layer: String,
    pub shim_flags: u64,
    pub elevation_required: bool,
    pub blocked: bool,
}

/// Result returned by `BaseSrvCheckApplicationCompatibility`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppCompatResult {
    pub status: NtStatus,
    pub matched: bool,
    pub compat_layer: String,
    pub shim_flags: u64,
    pub elevation_required: bool,
    pub blocked: bool,
}

/// `basesrv.dll` + `sxssrv.dll` server state.
#[derive(Debug, Clone)]
pub struct BaseSrv {
    static_data: BaseStaticServerData,
    processes: BTreeMap<u32, BaseProcessRecord>,
    registered_threads: HashMap<ClientId, u64>,
    dos_devices: BTreeMap<String, VecDeque<String>>,
    temp_file_counter: u16,
    sxs_contexts: BTreeMap<u64, SxsActivationContext>,
    next_sxs_handle: u64,
    sound_sentry_enabled: bool,
    sound_sentry_events: Vec<SoundSentryEvent>,
    appcompat_rules: HashMap<String, AppCompatRule>,
}

impl Default for BaseSrv {
    fn default() -> Self {
        Self::new(BaseStaticServerData::default())
    }
}

impl BaseSrv {
    pub fn new(static_data: BaseStaticServerData) -> Self {
        let mut dos_devices: BTreeMap<String, VecDeque<String>> = BTreeMap::new();
        dos_devices.insert(
            "C:".to_string(),
            VecDeque::from(["\\Device\\HarddiskVolume1".to_string()]),
        );
        dos_devices.insert(
            "NUL".to_string(),
            VecDeque::from(["\\Device\\Null".to_string()]),
        );
        dos_devices.insert(
            "CON".to_string(),
            VecDeque::from(["\\Device\\ConDrv\\Console".to_string()]),
        );

        let mut appcompat_rules = HashMap::new();
        appcompat_rules.insert(
            "setup.exe".to_string(),
            AppCompatRule {
                exe_name_lower: "setup.exe".to_string(),
                compat_layer: "RUNASADMIN".to_string(),
                shim_flags: 0x0001,
                elevation_required: true,
                blocked: false,
            },
        );
        appcompat_rules.insert(
            "legacy_nt4.exe".to_string(),
            AppCompatRule {
                exe_name_lower: "legacy_nt4.exe".to_string(),
                compat_layer: "WINXPSP3".to_string(),
                shim_flags: 0x0010,
                elevation_required: false,
                blocked: false,
            },
        );

        Self {
            static_data,
            processes: BTreeMap::new(),
            registered_threads: HashMap::new(),
            dos_devices,
            temp_file_counter: 0,
            sxs_contexts: BTreeMap::new(),
            next_sxs_handle: 0x5000,
            sound_sentry_enabled: true,
            sound_sentry_events: Vec::new(),
            appcompat_rules,
        }
    }

    /// Returns `BASE_STATIC_SERVER_DATA`.
    pub fn static_server_data(&self) -> &BaseStaticServerData {
        &self.static_data
    }

    /// `BaseSrvCreateProcess`: registers a Win32 process in `basesrv.dll`.
    pub fn base_srv_create_process(
        &mut self,
        pid: u32,
        parent_pid: u32,
        initial_tid: u32,
        image_path: impl Into<String>,
        creation_flags: u32,
    ) -> NtStatus {
        if pid == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        if self.processes.contains_key(&pid) {
            return STATUS_OBJECT_NAME_COLLISION;
        }
        let mut threads = Vec::new();
        if initial_tid != 0 {
            threads.push(initial_tid);
            self.registered_threads
                .insert(ClientId::new(pid, initial_tid), 1);
        }
        self.processes.insert(
            pid,
            BaseProcessRecord {
                pid,
                parent_pid,
                image_path: image_path.into(),
                creation_flags,
                threads,
                exit_code: None,
                active: true,
            },
        );
        STATUS_SUCCESS
    }

    /// `BaseSrvCreateThread`: registers a new thread in an existing Win32 process.
    pub fn base_srv_create_thread(&mut self, client_id: ClientId) -> NtStatus {
        if client_id.unique_process == 0 || client_id.unique_thread == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        let Some(proc_rec) = self.processes.get_mut(&client_id.unique_process) else {
            return STATUS_NOT_FOUND;
        };
        if !proc_rec.active {
            return STATUS_UNSUCCESSFUL;
        }
        if !proc_rec.threads.contains(&client_id.unique_thread) {
            proc_rec.threads.push(client_id.unique_thread);
        }
        self.registered_threads.insert(client_id, 1);
        STATUS_SUCCESS
    }

    /// `BaseSrvExitProcess`: records process exit code and releases per-process
    /// thread registrations and SxS activation contexts.
    pub fn base_srv_exit_process(&mut self, pid: u32, exit_code: u32) -> NtStatus {
        let Some(proc_rec) = self.processes.get_mut(&pid) else {
            return STATUS_NOT_FOUND;
        };
        proc_rec.exit_code = Some(exit_code);
        proc_rec.active = false;
        let tids = std::mem::take(&mut proc_rec.threads);
        for tid in tids {
            self.registered_threads.remove(&ClientId::new(pid, tid));
        }
        self.sxs_contexts.retain(|_, ctx| ctx.owner_pid != pid);
        STATUS_SUCCESS
    }

    /// `BaseSrvDefineDosDevice`: defines, pushes, or removes a DOS device
    /// symbolic link mapping (such as `C:`, `Z:`, `COM1`).
    pub fn base_srv_define_dos_device(
        &mut self,
        flags: u32,
        device_name: &str,
        target_path: Option<&str>,
    ) -> NtStatus {
        let trimmed = device_name.trim();
        if trimmed.is_empty() {
            return STATUS_INVALID_PARAMETER;
        }
        let key = trimmed.to_ascii_uppercase();

        if (flags & DDD_REMOVE_DEFINITION) != 0 {
            let Some(stack) = self.dos_devices.get_mut(&key) else {
                return STATUS_OBJECT_NAME_NOT_FOUND;
            };
            if let Some(target) = target_path {
                let normalized = normalize_dos_target(flags, target);
                if (flags & DDD_EXACT_MATCH_ON_REMOVE) != 0 {
                    if let Some(pos) = stack
                        .iter()
                        .position(|entry| entry.eq_ignore_ascii_case(&normalized))
                    {
                        stack.remove(pos);
                    } else {
                        return STATUS_OBJECT_NAME_NOT_FOUND;
                    }
                } else if stack
                    .front()
                    .is_some_and(|head| head.eq_ignore_ascii_case(&normalized))
                {
                    stack.pop_front();
                } else {
                    return STATUS_OBJECT_NAME_NOT_FOUND;
                }
            } else {
                stack.pop_front();
            }
            if stack.is_empty() {
                self.dos_devices.remove(&key);
            }
            return STATUS_SUCCESS;
        }

        let Some(target) = target_path else {
            return STATUS_INVALID_PARAMETER;
        };
        if target.is_empty() {
            return STATUS_INVALID_PARAMETER;
        }
        let normalized = normalize_dos_target(flags, target);
        self.dos_devices
            .entry(key)
            .or_default()
            .push_front(normalized);
        STATUS_SUCCESS
    }

    /// Queries the current top DOS device target mapping (`QueryDosDeviceW`).
    pub fn query_dos_device(&self, device_name: &str) -> Option<&str> {
        let key = device_name.trim().to_ascii_uppercase();
        self.dos_devices
            .get(&key)
            .and_then(|stack| stack.front())
            .map(String::as_str)
    }

    /// `BaseSrvGetTempFile`: returns the next non-zero 16-bit unique temp file
    /// identifier (wrapping from `0xFFFF` back to `1`).
    pub fn base_srv_get_temp_file(&mut self) -> u16 {
        let next = self.temp_file_counter.wrapping_add(1);
        self.temp_file_counter = if next == 0 { 1 } else { next };
        self.temp_file_counter
    }

    /// `BaseSrvSxsCreateActivationContext` (`sxssrv.dll`): builds and registers
    /// a Side-by-Side activation context with DLL redirections.
    pub fn base_srv_sxs_create_activation_context(
        &mut self,
        request: SxsActivationContextRequest,
    ) -> Result<SxsActivationContext, NtStatus> {
        if request.assembly_name.trim().is_empty() || request.version.trim().is_empty() {
            return Err(STATUS_SXS_CANT_GEN_ACTCTX);
        }

        let mut dll_redirections = BTreeMap::new();
        let mut com_classes = Vec::new();

        for (dll, target) in request.dependent_dlls {
            dll_redirections.insert(dll.to_ascii_lowercase(), target);
        }

        if let Some(xml) = &request.manifest_xml {
            if !xml.contains("<assembly") {
                return Err(STATUS_SXS_INVALID_ACTCTXDATA_FORMAT);
            }
            // Extract simple `<file name="..."/>` and `comctl32` v6 dependency patterns.
            if xml.contains("Microsoft.Windows.Common-Controls") && xml.contains("6.0.") {
                dll_redirections
                    .entry("comctl32.dll".to_string())
                    .or_insert_with(|| {
                        format!(
                            "{}\\WinSxS\\{}_microsoft.windows.common-controls_6595b64144ccf1df_6.0.19041.1_none\\comctl32.dll",
                            self.static_data.windows_directory,
                            if request.processor_architecture.is_empty() {
                                "amd64"
                            } else {
                                request.processor_architecture.as_str()
                            }
                        )
                    });
            }
            for segment in xml.split("<comClass") {
                if let Some(clsid_start) = segment.find("clsid=\"") {
                    let rest = &segment[clsid_start + 7..];
                    if let Some(end) = rest.find('"') {
                        com_classes.push(rest[..end].to_string());
                    }
                }
            }
        }

        let handle = self.next_sxs_handle;
        self.next_sxs_handle += 4;
        let ctx = SxsActivationContext {
            handle,
            owner_pid: request.owner_pid,
            assembly_name: request.assembly_name,
            version: request.version,
            processor_architecture: if request.processor_architecture.is_empty() {
                "amd64".to_string()
            } else {
                request.processor_architecture
            },
            public_key_token: request.public_key_token,
            dll_redirections,
            com_classes,
        };
        self.sxs_contexts.insert(handle, ctx.clone());
        Ok(ctx)
    }

    /// Resolves a DLL name through an active SxS activation context.
    pub fn resolve_sxs_dll(&self, actctx_handle: u64, dll_name: &str) -> Option<&str> {
        self.sxs_contexts
            .get(&actctx_handle)
            .and_then(|ctx| ctx.dll_redirections.get(&dll_name.to_ascii_lowercase()))
            .map(String::as_str)
    }

    /// `BaseSrvSoundSentryNotification`: records a SoundSentry visual alert.
    pub fn base_srv_sound_sentry_notification(
        &mut self,
        process_id: u32,
        video_mode: u32,
        milliseconds: u32,
    ) -> NtStatus {
        if !self.sound_sentry_enabled {
            return STATUS_SUCCESS;
        }
        self.sound_sentry_events.push(SoundSentryEvent {
            process_id,
            video_mode,
            milliseconds,
        });
        STATUS_SUCCESS
    }

    /// `BaseSrvRegisterThread`: registers a thread with `basesrv.dll`.
    pub fn base_srv_register_thread(&mut self, client_id: ClientId, flags: u64) -> NtStatus {
        if client_id.unique_process == 0 || client_id.unique_thread == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        self.registered_threads.insert(client_id, flags);
        if let Some(proc_rec) = self.processes.get_mut(&client_id.unique_process) {
            if !proc_rec.threads.contains(&client_id.unique_thread) {
                proc_rec.threads.push(client_id.unique_thread);
            }
        }
        STATUS_SUCCESS
    }

    /// Adds or replaces an application compatibility rule in the shim database.
    pub fn register_appcompat_rule(&mut self, rule: AppCompatRule) {
        self.appcompat_rules
            .insert(rule.exe_name_lower.to_ascii_lowercase(), rule);
    }

    /// `BaseSrvCheckApplicationCompatibility`: looks up executable shim metadata.
    pub fn base_srv_check_application_compatibility(&self, image_path: &str) -> AppCompatResult {
        let basename = image_path
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(image_path)
            .to_ascii_lowercase();
        if let Some(rule) = self.appcompat_rules.get(&basename) {
            AppCompatResult {
                status: STATUS_SUCCESS,
                matched: true,
                compat_layer: rule.compat_layer.clone(),
                shim_flags: rule.shim_flags,
                elevation_required: rule.elevation_required,
                blocked: rule.blocked,
            }
        } else {
            AppCompatResult {
                status: STATUS_SUCCESS,
                matched: false,
                compat_layer: String::new(),
                shim_flags: 0,
                elevation_required: false,
                blocked: false,
            }
        }
    }

    /// Dispatches an LPC request targeting `BASESRV_SERVERDLL_INDEX` (1).
    pub fn dispatch_api(&mut self, request: &CsrApiRequest) -> CsrApiReply {
        match request.api_number.api_index() {
            BASEP_CREATE_PROCESS => {
                let pid = request
                    .numeric_args
                    .first()
                    .copied()
                    .unwrap_or(request.client_id.unique_process as u64)
                    as u32;
                let parent_pid = request.numeric_args.get(1).copied().unwrap_or(0) as u32;
                let initial_tid = request
                    .numeric_args
                    .get(2)
                    .copied()
                    .unwrap_or(request.client_id.unique_thread as u64)
                    as u32;
                let flags = request.numeric_args.get(3).copied().unwrap_or(0) as u32;
                let image = request
                    .text_args
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "unknown.exe".to_string());
                let status =
                    self.base_srv_create_process(pid, parent_pid, initial_tid, image, flags);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(pid as u64)
                } else {
                    CsrApiReply::err(status)
                }
            }
            BASEP_CREATE_THREAD => {
                let status = self.base_srv_create_thread(request.client_id);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(request.client_id.unique_thread as u64)
                } else {
                    CsrApiReply::err(status)
                }
            }
            BASEP_GET_TEMP_FILE => CsrApiReply::ok(self.base_srv_get_temp_file() as u64),
            BASEP_EXIT_PROCESS => {
                let exit_code = request.numeric_args.first().copied().unwrap_or(0) as u32;
                let status =
                    self.base_srv_exit_process(request.client_id.unique_process, exit_code);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(0)
                } else {
                    CsrApiReply::err(status)
                }
            }
            BASEP_DEFINE_DOS_DEVICE => {
                let flags = request.numeric_args.first().copied().unwrap_or(0) as u32;
                let dev = request
                    .text_args
                    .first()
                    .map(String::as_str)
                    .unwrap_or("");
                let target = request.text_args.get(1).map(String::as_str);
                let status = self.base_srv_define_dos_device(flags, dev, target);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(0)
                } else {
                    CsrApiReply::err(status)
                }
            }
            BASEP_SOUND_SENTRY_NOTIFICATION => {
                let video_mode = request.numeric_args.first().copied().unwrap_or(0) as u32;
                let ms = request.numeric_args.get(1).copied().unwrap_or(100) as u32;
                let status = self.base_srv_sound_sentry_notification(
                    request.client_id.unique_process,
                    video_mode,
                    ms,
                );
                CsrApiReply {
                    status,
                    return_value: 0,
                    payload: Vec::new(),
                    text_result: None,
                }
            }
            BASEP_REGISTER_THREAD => {
                let flags = request.numeric_args.first().copied().unwrap_or(0);
                let status = self.base_srv_register_thread(request.client_id, flags);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(1)
                } else {
                    CsrApiReply::err(status)
                }
            }
            BASEP_SXS_CREATE_ACTIVATION_CONTEXT => {
                let name = request
                    .text_args
                    .first()
                    .cloned()
                    .unwrap_or_default();
                let version = request
                    .text_args
                    .get(1)
                    .cloned()
                    .unwrap_or_else(|| "1.0.0.0".to_string());
                let manifest = request.text_args.get(2).cloned();
                match self.base_srv_sxs_create_activation_context(SxsActivationContextRequest {
                    owner_pid: request.client_id.unique_process,
                    assembly_name: name,
                    version,
                    processor_architecture: "amd64".to_string(),
                    public_key_token: String::new(),
                    manifest_xml: manifest,
                    dependent_dlls: Vec::new(),
                }) {
                    Ok(ctx) => CsrApiReply::ok(ctx.handle),
                    Err(status) => CsrApiReply::err(status),
                }
            }
            BASEP_CHECK_APPLICATION_COMPATIBILITY => {
                let path = request
                    .text_args
                    .first()
                    .map(String::as_str)
                    .unwrap_or("");
                let result = self.base_srv_check_application_compatibility(path);
                CsrApiReply {
                    status: result.status,
                    return_value: result.shim_flags,
                    payload: Vec::new(),
                    text_result: if result.matched {
                        Some(result.compat_layer)
                    } else {
                        None
                    },
                }
            }
            _ => CsrApiReply::err(STATUS_NOT_IMPLEMENTED),
        }
    }

    pub fn process(&self, pid: u32) -> Option<&BaseProcessRecord> {
        self.processes.get(&pid)
    }

    pub fn is_thread_registered(&self, client_id: ClientId) -> bool {
        self.registered_threads.contains_key(&client_id)
    }

    pub fn sxs_context(&self, handle: u64) -> Option<&SxsActivationContext> {
        self.sxs_contexts.get(&handle)
    }

    pub fn sound_sentry_events(&self) -> &[SoundSentryEvent] {
        &self.sound_sentry_events
    }
}

fn normalize_dos_target(flags: u32, target: &str) -> String {
    if (flags & DDD_RAW_TARGET_PATH) != 0 || target.starts_with("\\??\\") || target.starts_with("\\Device\\") {
        target.to_string()
    } else {
        format!("\\??\\{target}")
    }
}
