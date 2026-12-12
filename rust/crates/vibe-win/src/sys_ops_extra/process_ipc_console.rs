use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub const TH32CS_SNAPHEAPLIST: u32 = 0x0000_0001;
pub const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
pub const TH32CS_SNAPTHREAD: u32 = 0x0000_0004;
pub const TH32CS_SNAPMODULE: u32 = 0x0000_0008;
pub const TH32CS_SNAPALL: u32 =
    TH32CS_SNAPHEAPLIST | TH32CS_SNAPPROCESS | TH32CS_SNAPTHREAD | TH32CS_SNAPMODULE;

pub const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;
pub const PIPE_ACCESS_OUTBOUND: u32 = 0x0000_0002;
pub const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
pub const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
pub const PIPE_TYPE_MESSAGE: u32 = 0x0000_0004;

pub const PAGE_READONLY: u32 = 0x02;
pub const PAGE_READWRITE: u32 = 0x04;
pub const FILE_MAP_WRITE: u32 = 0x0002;
pub const FILE_MAP_READ: u32 = 0x0004;
pub const FILE_MAP_ALL_ACCESS: u32 = 0x000F_001F;

pub const ENABLE_PROCESSED_INPUT: u32 = 0x0001;
pub const ENABLE_LINE_INPUT: u32 = 0x0002;
pub const ENABLE_ECHO_INPUT: u32 = 0x0004;
pub const ENABLE_PROCESSED_OUTPUT: u32 = 0x0001;
pub const ENABLE_WRAP_AT_EOL_OUTPUT: u32 = 0x0002;
pub const ENABLE_VIRTUAL_TERMINAL_PROCESSING: u32 = 0x0004;

pub const PROCESSOR_ARCHITECTURE_AMD64: u16 = 9;
pub const PROCESSOR_ARCHITECTURE_INTEL: u16 = 0;

/// Exact 16-color VGA/CMD palette (`0=#000000` .. `F=#FFFFFF`).
pub const CMD_PALETTE_16: [&str; 16] = [
    "#000000", // 0: Black
    "#000080", // 1: Blue
    "#008000", // 2: Green
    "#008080", // 3: Aqua
    "#800000", // 4: Red
    "#800080", // 5: Purple
    "#808000", // 6: Yellow
    "#C0C0C0", // 7: White (Light Gray)
    "#808080", // 8: Gray
    "#0000FF", // 9: Light Blue
    "#00FF00", // A: Light Green
    "#00FFFF", // B: Light Aqua
    "#FF0000", // C: Light Red
    "#FF00FF", // D: Light Purple
    "#FFFF00", // E: Light Yellow
    "#FFFFFF", // F: Bright White
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SysOpError {
    pub code: u32,
    pub message: String,
}

impl SysOpError {
    pub fn new(code: u32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

// ============================================================================
// ToolHelp32 + psapi.dll + Job Objects
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry32W {
    pub process_id: u32,
    pub parent_process_id: u32,
    pub thread_count: u32,
    pub base_priority: i32,
    pub exe_file: String,
    pub terminated: bool,
    pub exit_code: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadEntry32 {
    pub thread_id: u32,
    pub owner_process_id: u32,
    pub base_priority: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleEntry32W {
    pub process_id: u32,
    pub base_addr: u64,
    pub base_size: u32,
    pub module_name: String,
    pub exe_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessMemoryCountersEx {
    pub page_fault_count: u32,
    pub peak_working_set_size: u64,
    pub working_set_size: u64,
    pub quota_peak_paged_pool_usage: u64,
    pub quota_paged_pool_usage: u64,
    pub quota_peak_non_paged_pool_usage: u64,
    pub quota_non_paged_pool_usage: u64,
    pub pagefile_usage: u64,
    pub peak_pagefile_usage: u64,
    pub private_usage: u64,
}

impl Default for ProcessMemoryCountersEx {
    fn default() -> Self {
        Self {
            page_fault_count: 128,
            peak_working_set_size: 8 * 1024 * 1024,
            working_set_size: 4 * 1024 * 1024,
            quota_peak_paged_pool_usage: 256 * 1024,
            quota_paged_pool_usage: 128 * 1024,
            quota_peak_non_paged_pool_usage: 64 * 1024,
            quota_non_paged_pool_usage: 32 * 1024,
            pagefile_usage: 6 * 1024 * 1024,
            peak_pagefile_usage: 10 * 1024 * 1024,
            private_usage: 6 * 1024 * 1024,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JobObjectInfoClass {
    BasicLimitInformation {
        limit_flags: u32,
        active_process_limit: u32,
        priority_class: u32,
    },
    ExtendedLimitInformation {
        limit_flags: u32,
        active_process_limit: u32,
        process_memory_limit: u64,
        job_memory_limit: u64,
    },
}

#[derive(Debug, Clone)]
pub struct JobObjectRecord {
    pub handle: u64,
    pub name: Option<String>,
    pub assigned_pids: BTreeSet<u32>,
    pub limit_flags: u32,
    pub active_process_limit: u32,
    pub process_memory_limit: u64,
    pub job_memory_limit: u64,
    pub terminated: bool,
}

#[derive(Debug, Clone)]
struct SnapshotState {
    processes: Vec<ProcessEntry32W>,
    proc_cursor: usize,
    threads: Vec<ThreadEntry32>,
    thread_cursor: usize,
    modules: Vec<ModuleEntry32W>,
    module_cursor: usize,
}

#[derive(Debug, Clone)]
pub struct ProcessJobSubsystem {
    processes: BTreeMap<u32, ProcessEntry32W>,
    process_memory: BTreeMap<u32, ProcessMemoryCountersEx>,
    threads: Vec<ThreadEntry32>,
    modules: Vec<ModuleEntry32W>,
    snapshots: BTreeMap<u64, SnapshotState>,
    jobs: BTreeMap<u64, JobObjectRecord>,
    job_names: BTreeMap<String, u64>,
    next_handle: u64,
}

impl Default for ProcessJobSubsystem {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessJobSubsystem {
    pub fn new() -> Self {
        let mut sub = Self {
            processes: BTreeMap::new(),
            process_memory: BTreeMap::new(),
            threads: Vec::new(),
            modules: Vec::new(),
            snapshots: BTreeMap::new(),
            jobs: BTreeMap::new(),
            job_names: BTreeMap::new(),
            next_handle: 0x100,
        };
        sub.register_process(
            4,
            0,
            "System",
            ProcessMemoryCountersEx {
                working_set_size: 2 * 1024 * 1024,
                private_usage: 512 * 1024,
                ..ProcessMemoryCountersEx::default()
            },
        );
        sub.register_process(
            1000,
            4,
            "explorer.exe",
            ProcessMemoryCountersEx {
                working_set_size: 32 * 1024 * 1024,
                private_usage: 24 * 1024 * 1024,
                ..ProcessMemoryCountersEx::default()
            },
        );
        sub.register_thread(1004, 1000, 8);
        sub.register_module(
            1000,
            0x0000_7FF6_0000_0000,
            0x0040_0000,
            "explorer.exe",
            "C:\\Windows\\explorer.exe",
        );
        sub.register_module(
            1000,
            0x0000_7FF8_1000_0000,
            0x001F_0000,
            "ntdll.dll",
            "C:\\Windows\\System32\\ntdll.dll",
        );
        sub
    }

    pub fn register_process(
        &mut self,
        pid: u32,
        parent_pid: u32,
        exe_file: &str,
        mem: ProcessMemoryCountersEx,
    ) {
        self.processes.insert(
            pid,
            ProcessEntry32W {
                process_id: pid,
                parent_process_id: parent_pid,
                thread_count: 1,
                base_priority: 8,
                exe_file: exe_file.to_string(),
                terminated: false,
                exit_code: 0,
            },
        );
        self.process_memory.insert(pid, mem);
    }

    pub fn register_thread(&mut self, tid: u32, owner_pid: u32, base_priority: i32) {
        self.threads.push(ThreadEntry32 {
            thread_id: tid,
            owner_process_id: owner_pid,
            base_priority,
        });
        if let Some(p) = self.processes.get_mut(&owner_pid) {
            let count = self
                .threads
                .iter()
                .filter(|t| t.owner_process_id == owner_pid)
                .count() as u32;
            p.thread_count = count.max(1);
        }
    }

    pub fn register_module(
        &mut self,
        pid: u32,
        base_addr: u64,
        base_size: u32,
        module_name: &str,
        exe_path: &str,
    ) {
        self.modules.push(ModuleEntry32W {
            process_id: pid,
            base_addr,
            base_size,
            module_name: module_name.to_string(),
            exe_path: exe_path.to_string(),
        });
    }

    pub fn get_process(&self, pid: u32) -> Option<&ProcessEntry32W> {
        self.processes.get(&pid)
    }

    /// Win32 `CreateToolhelp32Snapshot`.
    pub fn create_toolhelp32_snapshot(&mut self, flags: u32, pid: u32) -> u64 {
        let handle = self.next_handle;
        self.next_handle += 1;
        let processes = if (flags & TH32CS_SNAPPROCESS) != 0 {
            self.processes
                .values()
                .filter(|p| !p.terminated)
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let threads = if (flags & TH32CS_SNAPTHREAD) != 0 {
            self.threads
                .iter()
                .filter(|t| {
                    self.processes
                        .get(&t.owner_process_id)
                        .map(|p| !p.terminated)
                        .unwrap_or(true)
                })
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let modules = if (flags & TH32CS_SNAPMODULE) != 0 {
            self.modules
                .iter()
                .filter(|m| pid == 0 || m.process_id == pid)
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        self.snapshots.insert(
            handle,
            SnapshotState {
                processes,
                proc_cursor: 0,
                threads,
                thread_cursor: 0,
                modules,
                module_cursor: 0,
            },
        );
        handle
    }

    /// Win32 `Process32FirstW`.
    pub fn process32_first_w(&mut self, snapshot: u64) -> Option<ProcessEntry32W> {
        let st = self.snapshots.get_mut(&snapshot)?;
        st.proc_cursor = 0;
        let first = st.processes.first().cloned()?;
        st.proc_cursor = 1;
        Some(first)
    }

    /// Win32 `Process32NextW`.
    pub fn process32_next_w(&mut self, snapshot: u64) -> Option<ProcessEntry32W> {
        let st = self.snapshots.get_mut(&snapshot)?;
        let item = st.processes.get(st.proc_cursor).cloned()?;
        st.proc_cursor += 1;
        Some(item)
    }

    /// Win32 `Thread32First`.
    pub fn thread32_first(&mut self, snapshot: u64) -> Option<ThreadEntry32> {
        let st = self.snapshots.get_mut(&snapshot)?;
        st.thread_cursor = 0;
        let first = st.threads.first().cloned()?;
        st.thread_cursor = 1;
        Some(first)
    }

    /// Win32 `Thread32Next`.
    pub fn thread32_next(&mut self, snapshot: u64) -> Option<ThreadEntry32> {
        let st = self.snapshots.get_mut(&snapshot)?;
        let item = st.threads.get(st.thread_cursor).cloned()?;
        st.thread_cursor += 1;
        Some(item)
    }

    /// Win32 `Module32FirstW`.
    pub fn module32_first_w(&mut self, snapshot: u64) -> Option<ModuleEntry32W> {
        let st = self.snapshots.get_mut(&snapshot)?;
        st.module_cursor = 0;
        let first = st.modules.first().cloned()?;
        st.module_cursor = 1;
        Some(first)
    }

    /// Win32 `Module32NextW`.
    pub fn module32_next_w(&mut self, snapshot: u64) -> Option<ModuleEntry32W> {
        let st = self.snapshots.get_mut(&snapshot)?;
        let item = st.modules.get(st.module_cursor).cloned()?;
        st.module_cursor += 1;
        Some(item)
    }

    /// Win32 `CreateJobObjectW`.
    pub fn create_job_object_w(&mut self, name: Option<&str>) -> u64 {
        if let Some(n) = name {
            let key = n.to_ascii_uppercase();
            if let Some(&existing) = self.job_names.get(&key) {
                return existing;
            }
            let handle = self.next_handle;
            self.next_handle += 1;
            self.job_names.insert(key, handle);
            self.jobs.insert(
                handle,
                JobObjectRecord {
                    handle,
                    name: Some(n.to_string()),
                    assigned_pids: BTreeSet::new(),
                    limit_flags: 0,
                    active_process_limit: 0,
                    process_memory_limit: 0,
                    job_memory_limit: 0,
                    terminated: false,
                },
            );
            return handle;
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.jobs.insert(
            handle,
            JobObjectRecord {
                handle,
                name: None,
                assigned_pids: BTreeSet::new(),
                limit_flags: 0,
                active_process_limit: 0,
                process_memory_limit: 0,
                job_memory_limit: 0,
                terminated: false,
            },
        );
        handle
    }

    /// Win32 `AssignProcessToJobObject`.
    pub fn assign_process_to_job_object(
        &mut self,
        job_handle: u64,
        pid: u32,
    ) -> Result<(), SysOpError> {
        if !self.processes.contains_key(&pid) {
            return Err(SysOpError::new(87, "Process not found"));
        }
        let job = self
            .jobs
            .get_mut(&job_handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid job handle"))?;
        if job.active_process_limit > 0
            && job.assigned_pids.len() as u32 >= job.active_process_limit
        {
            return Err(SysOpError::new(1816, "Job active process limit reached"));
        }
        job.assigned_pids.insert(pid);
        Ok(())
    }

    /// Win32 `SetInformationJobObject`.
    pub fn set_information_job_object(
        &mut self,
        job_handle: u64,
        info: JobObjectInfoClass,
    ) -> Result<(), SysOpError> {
        let job = self
            .jobs
            .get_mut(&job_handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid job handle"))?;
        match info {
            JobObjectInfoClass::BasicLimitInformation {
                limit_flags,
                active_process_limit,
                ..
            } => {
                job.limit_flags = limit_flags;
                job.active_process_limit = active_process_limit;
            }
            JobObjectInfoClass::ExtendedLimitInformation {
                limit_flags,
                active_process_limit,
                process_memory_limit,
                job_memory_limit,
            } => {
                job.limit_flags = limit_flags;
                job.active_process_limit = active_process_limit;
                job.process_memory_limit = process_memory_limit;
                job.job_memory_limit = job_memory_limit;
            }
        }
        Ok(())
    }

    /// Win32 `TerminateJobObject`.
    pub fn terminate_job_object(
        &mut self,
        job_handle: u64,
        exit_code: u32,
    ) -> Result<usize, SysOpError> {
        let pids: Vec<u32> = {
            let job = self
                .jobs
                .get_mut(&job_handle)
                .ok_or_else(|| SysOpError::new(6, "Invalid job handle"))?;
            job.terminated = true;
            job.assigned_pids.iter().copied().collect()
        };
        let mut terminated = 0usize;
        for pid in pids {
            if let Some(p) = self.processes.get_mut(&pid) {
                if !p.terminated {
                    p.terminated = true;
                    p.exit_code = exit_code;
                    terminated += 1;
                }
            }
        }
        Ok(terminated)
    }

    /// `psapi.dll!EnumProcesses`.
    pub fn enum_processes(&self) -> Vec<u32> {
        self.processes
            .values()
            .filter(|p| !p.terminated)
            .map(|p| p.process_id)
            .collect()
    }

    /// `psapi.dll!GetProcessMemoryInfo`.
    pub fn get_process_memory_info(&self, pid: u32) -> Result<ProcessMemoryCountersEx, SysOpError> {
        self.process_memory
            .get(&pid)
            .copied()
            .ok_or_else(|| SysOpError::new(6, "Invalid process handle/PID"))
    }
}

// ============================================================================
// IPC (Named Pipes, Mailslots, Memory-Mapped Files, Global Atom Table)
// ============================================================================

#[derive(Debug, Clone)]
pub struct NamedPipeInstance {
    pub handle: u64,
    pub name: String,
    pub open_mode: u32,
    pub pipe_mode: u32,
    pub max_instances: u32,
    pub connected: bool,
    pub server_to_client: VecDeque<Vec<u8>>,
    pub client_to_server: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct MailslotInstance {
    pub handle: u64,
    pub name: String,
    pub max_message_size: u32,
    pub read_timeout_ms: u32,
    pub messages: VecDeque<Vec<u8>>,
}

#[derive(Debug, Clone)]
struct FileMappingObject {
    pub protect: u32,
    pub data: Vec<u8>,
    pub dirty: bool,
}

#[derive(Debug, Clone)]
struct MappedView {
    pub mapping_handle: u64,
    pub offset: usize,
    pub length: usize,
    pub writable: bool,
}

#[derive(Debug, Clone)]
struct AtomEntry {
    pub name: String,
    pub ref_count: u32,
}

#[derive(Debug, Clone)]
pub struct IpcMemorySubsystem {
    pipes: BTreeMap<u64, NamedPipeInstance>,
    pipe_names: BTreeMap<String, u64>,
    mailslots: BTreeMap<u64, MailslotInstance>,
    mailslot_names: BTreeMap<String, u64>,
    mappings: BTreeMap<u64, FileMappingObject>,
    mapping_names: BTreeMap<String, u64>,
    views: BTreeMap<u64, MappedView>,
    atoms: BTreeMap<u16, AtomEntry>,
    atom_lookup: BTreeMap<String, u16>,
    next_handle: u64,
    next_view_addr: u64,
    next_atom: u16,
}

impl Default for IpcMemorySubsystem {
    fn default() -> Self {
        Self::new()
    }
}

impl IpcMemorySubsystem {
    pub fn new() -> Self {
        Self {
            pipes: BTreeMap::new(),
            pipe_names: BTreeMap::new(),
            mailslots: BTreeMap::new(),
            mailslot_names: BTreeMap::new(),
            mappings: BTreeMap::new(),
            mapping_names: BTreeMap::new(),
            views: BTreeMap::new(),
            atoms: BTreeMap::new(),
            atom_lookup: BTreeMap::new(),
            next_handle: 0x200,
            next_view_addr: 0x0000_0001_0000_0000,
            next_atom: 0xC000,
        }
    }

    /// Win32 `CreateNamedPipeW`.
    pub fn create_named_pipe_w(
        &mut self,
        name: &str,
        open_mode: u32,
        pipe_mode: u32,
        max_instances: u32,
    ) -> Result<u64, SysOpError> {
        if !name.starts_with("\\\\.\\pipe\\") && !name.starts_with("\\\\.\\PIPE\\") {
            return Err(SysOpError::new(123, "Invalid named pipe path"));
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        let key = name.to_ascii_uppercase();
        self.pipe_names.insert(key, handle);
        self.pipes.insert(
            handle,
            NamedPipeInstance {
                handle,
                name: name.to_string(),
                open_mode,
                pipe_mode,
                max_instances: max_instances.max(1),
                connected: false,
                server_to_client: VecDeque::new(),
                client_to_server: VecDeque::new(),
            },
        );
        Ok(handle)
    }

    /// Win32 `ConnectNamedPipe`.
    pub fn connect_named_pipe(&mut self, handle: u64) -> Result<(), SysOpError> {
        let pipe = self
            .pipes
            .get_mut(&handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid pipe handle"))?;
        pipe.connected = true;
        Ok(())
    }

    pub fn write_pipe_server(&mut self, handle: u64, data: &[u8]) -> Result<usize, SysOpError> {
        let pipe = self
            .pipes
            .get_mut(&handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid pipe handle"))?;
        pipe.server_to_client.push_back(data.to_vec());
        Ok(data.len())
    }

    pub fn read_pipe_server(&mut self, handle: u64) -> Result<Vec<u8>, SysOpError> {
        let pipe = self
            .pipes
            .get_mut(&handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid pipe handle"))?;
        pipe.client_to_server
            .pop_front()
            .ok_or_else(|| SysOpError::new(232, "No data in pipe"))
    }

    /// Win32 `CallNamedPipeW`: sends a request message to a named pipe and reads back the server reply.
    pub fn call_named_pipe_w(
        &mut self,
        pipe_name: &str,
        in_buffer: &[u8],
    ) -> Result<Vec<u8>, SysOpError> {
        let key = pipe_name.to_ascii_uppercase();
        let &handle = self
            .pipe_names
            .get(&key)
            .ok_or_else(|| SysOpError::new(2, "Named pipe not found"))?;
        let pipe = self
            .pipes
            .get_mut(&handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid pipe handle"))?;
        pipe.connected = true;
        pipe.client_to_server.push_back(in_buffer.to_vec());
        Ok(pipe.server_to_client.pop_front().unwrap_or_default())
    }

    /// Win32 `CreateMailslotW`.
    pub fn create_mailslot_w(
        &mut self,
        name: &str,
        max_message_size: u32,
        read_timeout_ms: u32,
    ) -> Result<u64, SysOpError> {
        if !name.to_ascii_lowercase().starts_with("\\\\.\\mailslot\\") {
            return Err(SysOpError::new(123, "Invalid mailslot name"));
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        let key = name.to_ascii_uppercase();
        self.mailslot_names.insert(key, handle);
        self.mailslots.insert(
            handle,
            MailslotInstance {
                handle,
                name: name.to_string(),
                max_message_size,
                read_timeout_ms,
                messages: VecDeque::new(),
            },
        );
        Ok(handle)
    }

    pub fn write_mailslot(&mut self, name: &str, message: &[u8]) -> Result<usize, SysOpError> {
        let key = name.to_ascii_uppercase();
        let &handle = self
            .mailslot_names
            .get(&key)
            .ok_or_else(|| SysOpError::new(2, "Mailslot not found"))?;
        let ms = self
            .mailslots
            .get_mut(&handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid mailslot handle"))?;
        if ms.max_message_size > 0 && message.len() > ms.max_message_size as usize {
            return Err(SysOpError::new(111, "Mailslot message exceeds max size"));
        }
        ms.messages.push_back(message.to_vec());
        Ok(message.len())
    }

    pub fn read_mailslot(&mut self, handle: u64) -> Result<Vec<u8>, SysOpError> {
        let ms = self
            .mailslots
            .get_mut(&handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid mailslot handle"))?;
        ms.messages
            .pop_front()
            .ok_or_else(|| SysOpError::new(121, "Mailslot empty"))
    }

    /// Win32 `CreateFileMappingW`.
    pub fn create_file_mapping_w(
        &mut self,
        protect: u32,
        max_size: usize,
        name: Option<&str>,
    ) -> Result<u64, SysOpError> {
        if let Some(n) = name {
            let key = n.to_ascii_uppercase();
            if let Some(&existing) = self.mapping_names.get(&key) {
                return Ok(existing);
            }
            let handle = self.next_handle;
            self.next_handle += 1;
            self.mapping_names.insert(key, handle);
            self.mappings.insert(
                handle,
                FileMappingObject {
                    protect,
                    data: vec![0u8; max_size.max(4096)],
                    dirty: false,
                },
            );
            return Ok(handle);
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.mappings.insert(
            handle,
            FileMappingObject {
                protect,
                data: vec![0u8; max_size.max(4096)],
                dirty: false,
            },
        );
        Ok(handle)
    }

    /// Win32 `MapViewOfFile`: returns a synthetic base address for the mapped view.
    pub fn map_view_of_file(
        &mut self,
        mapping_handle: u64,
        desired_access: u32,
        offset: usize,
        bytes_to_map: usize,
    ) -> Result<u64, SysOpError> {
        let mapping = self
            .mappings
            .get(&mapping_handle)
            .ok_or_else(|| SysOpError::new(6, "Invalid file mapping handle"))?;
        if offset >= mapping.data.len() {
            return Err(SysOpError::new(87, "Mapping offset out of range"));
        }
        let writable = (desired_access & FILE_MAP_WRITE) != 0
            || desired_access == FILE_MAP_ALL_ACCESS;
        if writable && mapping.protect == PAGE_READONLY {
            return Err(SysOpError::new(5, "Access denied: read-only mapping"));
        }
        let len = if bytes_to_map == 0 {
            mapping.data.len() - offset
        } else {
            bytes_to_map.min(mapping.data.len() - offset)
        };
        let base_addr = self.next_view_addr;
        self.next_view_addr += ((len as u64).div_ceil(0x10000)) * 0x10000;
        self.views.insert(
            base_addr,
            MappedView {
                mapping_handle,
                offset,
                length: len,
                writable,
            },
        );
        Ok(base_addr)
    }

    pub fn write_mapped_view(
        &mut self,
        base_addr: u64,
        rel_offset: usize,
        bytes: &[u8],
    ) -> Result<(), SysOpError> {
        let view = self
            .views
            .get(&base_addr)
            .ok_or_else(|| SysOpError::new(87, "Invalid mapped view address"))?;
        if !view.writable {
            return Err(SysOpError::new(5, "Mapped view is read-only"));
        }
        if rel_offset + bytes.len() > view.length {
            return Err(SysOpError::new(87, "Write exceeds mapped view length"));
        }
        let start = view.offset + rel_offset;
        let mapping = self
            .mappings
            .get_mut(&view.mapping_handle)
            .ok_or_else(|| SysOpError::new(6, "Backing mapping missing"))?;
        mapping.data[start..start + bytes.len()].copy_from_slice(bytes);
        mapping.dirty = true;
        Ok(())
    }

    pub fn read_mapped_view(
        &self,
        base_addr: u64,
        rel_offset: usize,
        len: usize,
    ) -> Result<Vec<u8>, SysOpError> {
        let view = self
            .views
            .get(&base_addr)
            .ok_or_else(|| SysOpError::new(87, "Invalid mapped view address"))?;
        if rel_offset + len > view.length {
            return Err(SysOpError::new(87, "Read exceeds mapped view length"));
        }
        let start = view.offset + rel_offset;
        let mapping = self
            .mappings
            .get(&view.mapping_handle)
            .ok_or_else(|| SysOpError::new(6, "Backing mapping missing"))?;
        Ok(mapping.data[start..start + len].to_vec())
    }

    /// Win32 `FlushViewOfFile`.
    pub fn flush_view_of_file(&mut self, base_addr: u64) -> Result<(), SysOpError> {
        let view = self
            .views
            .get(&base_addr)
            .ok_or_else(|| SysOpError::new(87, "Invalid mapped view address"))?;
        let mapping = self
            .mappings
            .get_mut(&view.mapping_handle)
            .ok_or_else(|| SysOpError::new(6, "Backing mapping missing"))?;
        mapping.dirty = false;
        Ok(())
    }

    /// Win32 `UnmapViewOfFile`.
    pub fn unmap_view_of_file(&mut self, base_addr: u64) -> Result<(), SysOpError> {
        self.views
            .remove(&base_addr)
            .map(|_| ())
            .ok_or_else(|| SysOpError::new(87, "Invalid mapped view address"))
    }

    /// Win32 `GlobalAddAtomW`.
    pub fn global_add_atom_w(&mut self, name: &str) -> Result<u16, SysOpError> {
        if name.is_empty() || name.len() > 255 {
            return Err(SysOpError::new(87, "Invalid atom string length"));
        }
        let key = name.to_ascii_uppercase();
        if let Some(&atom) = self.atom_lookup.get(&key) {
            if let Some(entry) = self.atoms.get_mut(&atom) {
                entry.ref_count = entry.ref_count.saturating_add(1);
            }
            return Ok(atom);
        }
        let atom = self.next_atom;
        self.next_atom = self.next_atom.wrapping_add(1);
        if self.next_atom < 0xC000 {
            self.next_atom = 0xC000;
        }
        self.atom_lookup.insert(key, atom);
        self.atoms.insert(
            atom,
            AtomEntry {
                name: name.to_string(),
                ref_count: 1,
            },
        );
        Ok(atom)
    }

    /// Win32 `GlobalFindAtomW`.
    pub fn global_find_atom_w(&self, name: &str) -> Option<u16> {
        self.atom_lookup.get(&name.to_ascii_uppercase()).copied()
    }

    /// Win32 `GlobalGetAtomNameW`.
    pub fn global_get_atom_name_w(&self, atom: u16) -> Option<&str> {
        self.atoms.get(&atom).map(|e| e.name.as_str())
    }

    /// Win32 `GlobalDeleteAtom`.
    pub fn global_delete_atom(&mut self, atom: u16) -> Result<(), SysOpError> {
        let should_remove = {
            let entry = self
                .atoms
                .get_mut(&atom)
                .ok_or_else(|| SysOpError::new(2, "Atom not found"))?;
            if entry.ref_count > 1 {
                entry.ref_count -= 1;
                false
            } else {
                true
            }
        };
        if should_remove {
            if let Some(removed) = self.atoms.remove(&atom) {
                self.atom_lookup.remove(&removed.name.to_ascii_uppercase());
            }
        }
        Ok(())
    }
}

// ============================================================================
// Live Win32 Console Screen Buffer APIs
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Coord {
    pub x: i16,
    pub y: i16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SmallRect {
    pub left: i16,
    pub top: i16,
    pub right: i16,
    pub bottom: i16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CharInfo {
    pub ch: char,
    pub attributes: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConsoleScreenBufferInfo {
    pub size: Coord,
    pub cursor_position: Coord,
    pub attributes: u16,
    pub window: SmallRect,
    pub maximum_window_size: Coord,
}

#[derive(Debug, Clone)]
pub struct ConsoleScreenBuffer {
    pub width: u16,
    pub height: u16,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub attributes: u16,
    pub title: String,
    pub input_mode: u32,
    pub output_mode: u32,
    pub code_page: u32,
    pub cells: Vec<CharInfo>,
}

impl ConsoleScreenBuffer {
    pub fn new(width: u16, height: u16) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        let default_attr = 0x0007u16;
        Self {
            width: w,
            height: h,
            cursor_x: 0,
            cursor_y: 0,
            attributes: default_attr,
            title: "Command Prompt".to_string(),
            input_mode: ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT,
            output_mode: ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT,
            code_page: 437,
            cells: vec![
                CharInfo {
                    ch: ' ',
                    attributes: default_attr,
                };
                (w as usize) * (h as usize)
            ],
        }
    }

    pub fn fg_hex(&self) -> &'static str {
        CMD_PALETTE_16[(self.attributes & 0x0f) as usize]
    }

    pub fn bg_hex(&self) -> &'static str {
        CMD_PALETTE_16[((self.attributes >> 4) & 0x0f) as usize]
    }

    pub fn write_str(&mut self, text: &str) {
        for ch in text.chars() {
            match ch {
                '\r' => self.cursor_x = 0,
                '\n' => {
                    self.cursor_x = 0;
                    self.cursor_y += 1;
                    if self.cursor_y >= self.height {
                        self.scroll_up_one_line();
                        self.cursor_y = self.height - 1;
                    }
                }
                c => {
                    let idx = (self.cursor_y as usize) * (self.width as usize)
                        + (self.cursor_x as usize);
                    if let Some(cell) = self.cells.get_mut(idx) {
                        cell.ch = c;
                        cell.attributes = self.attributes;
                    }
                    self.cursor_x += 1;
                    if self.cursor_x >= self.width {
                        self.cursor_x = 0;
                        self.cursor_y += 1;
                        if self.cursor_y >= self.height {
                            self.scroll_up_one_line();
                            self.cursor_y = self.height - 1;
                        }
                    }
                }
            }
        }
    }

    fn scroll_up_one_line(&mut self) {
        let w = self.width as usize;
        let h = self.height as usize;
        if h <= 1 {
            return;
        }
        self.cells.copy_within(w..(w * h), 0);
        let fill = CharInfo {
            ch: ' ',
            attributes: self.attributes,
        };
        for cell in &mut self.cells[((h - 1) * w)..(h * w)] {
            *cell = fill;
        }
    }

    /// Win32 `SetConsoleTextAttribute`.
    pub fn set_console_text_attribute(&mut self, attr: u16) {
        self.attributes = attr;
    }

    /// Win32 `FillConsoleOutputCharacterW`.
    pub fn fill_console_output_character_w(
        &mut self,
        ch: char,
        length: u32,
        write_coord: Coord,
    ) -> u32 {
        if write_coord.x < 0 || write_coord.y < 0 {
            return 0;
        }
        let start = (write_coord.y as usize) * (self.width as usize) + (write_coord.x as usize);
        if start >= self.cells.len() {
            return 0;
        }
        let count = (length as usize).min(self.cells.len() - start);
        for cell in &mut self.cells[start..start + count] {
            cell.ch = ch;
        }
        count as u32
    }

    /// Win32 `FillConsoleOutputAttribute`.
    pub fn fill_console_output_attribute(
        &mut self,
        attribute: u16,
        length: u32,
        write_coord: Coord,
    ) -> u32 {
        if write_coord.x < 0 || write_coord.y < 0 {
            return 0;
        }
        let start = (write_coord.y as usize) * (self.width as usize) + (write_coord.x as usize);
        if start >= self.cells.len() {
            return 0;
        }
        let count = (length as usize).min(self.cells.len() - start);
        for cell in &mut self.cells[start..start + count] {
            cell.attributes = attribute;
        }
        count as u32
    }

    /// Win32 `SetConsoleCursorPosition`.
    pub fn set_console_cursor_position(&mut self, pos: Coord) -> Result<(), SysOpError> {
        if pos.x < 0
            || pos.y < 0
            || pos.x as u16 >= self.width
            || pos.y as u16 >= self.height
        {
            return Err(SysOpError::new(87, "Cursor position out of bounds"));
        }
        self.cursor_x = pos.x as u16;
        self.cursor_y = pos.y as u16;
        Ok(())
    }

    /// Win32 `SetConsoleTitleW`.
    pub fn set_console_title_w(&mut self, title: &str) {
        self.title = title.to_string();
    }

    /// Win32 `SetConsoleMode` (`is_input = true` sets input mode, `false` sets output mode).
    pub fn set_console_mode(&mut self, is_input: bool, mode: u32) {
        if is_input {
            self.input_mode = mode;
        } else {
            self.output_mode = mode;
        }
    }

    /// Win32 `GetConsoleScreenBufferInfo`.
    pub fn get_console_screen_buffer_info(&self) -> ConsoleScreenBufferInfo {
        ConsoleScreenBufferInfo {
            size: Coord {
                x: self.width as i16,
                y: self.height as i16,
            },
            cursor_position: Coord {
                x: self.cursor_x as i16,
                y: self.cursor_y as i16,
            },
            attributes: self.attributes,
            window: SmallRect {
                left: 0,
                top: 0,
                right: (self.width.saturating_sub(1)) as i16,
                bottom: (self.height.saturating_sub(1)) as i16,
            },
            maximum_window_size: Coord {
                x: self.width as i16,
                y: self.height as i16,
            },
        }
    }

    /// Win32 `ScrollConsoleScreenBufferW`.
    pub fn scroll_console_screen_buffer_w(
        &mut self,
        scroll_rect: SmallRect,
        clip_rect: Option<SmallRect>,
        destination_origin: Coord,
        fill: CharInfo,
    ) {
        let w = self.width as i16;
        let h = self.height as i16;
        let clip = clip_rect.unwrap_or(SmallRect {
            left: 0,
            top: 0,
            right: w - 1,
            bottom: h - 1,
        });
        let src_left = scroll_rect.left.max(0);
        let src_top = scroll_rect.top.max(0);
        let src_right = scroll_rect.right.min(w - 1);
        let src_bottom = scroll_rect.bottom.min(h - 1);
        if src_left > src_right || src_top > src_bottom {
            return;
        }

        let rect_w = (src_right - src_left + 1) as usize;
        let rect_h = (src_bottom - src_top + 1) as usize;
        let mut temp = vec![fill; rect_w * rect_h];

        // Copy source cells and clear source region with fill
        for ry in 0..rect_h {
            for rx in 0..rect_w {
                let sx = (src_left + rx as i16) as usize;
                let sy = (src_top + ry as i16) as usize;
                let idx = sy * (self.width as usize) + sx;
                temp[ry * rect_w + rx] = self.cells[idx];
                if (sx as i16) >= clip.left
                    && (sx as i16) <= clip.right
                    && (sy as i16) >= clip.top
                    && (sy as i16) <= clip.bottom
                {
                    self.cells[idx] = fill;
                }
            }
        }

        // Write copied cells into destination clipped by clip_rect
        for ry in 0..rect_h {
            for rx in 0..rect_w {
                let dx = destination_origin.x + rx as i16;
                let dy = destination_origin.y + ry as i16;
                if dx >= 0
                    && dx < w
                    && dy >= 0
                    && dy < h
                    && dx >= clip.left
                    && dx <= clip.right
                    && dy >= clip.top
                    && dy <= clip.bottom
                {
                    let idx = (dy as usize) * (self.width as usize) + (dx as usize);
                    self.cells[idx] = temp[ry * rect_w + rx];
                }
            }
        }
    }

    /// Applies `COLOR [attr]` semantics to the live console screen buffer.
    /// Returns `Ok((attr, bg_hex, fg_hex))` on success, or `Err(1)` if `bg == fg` or invalid.
    pub fn apply_cmd_color_hex(
        &mut self,
        arg: &str,
    ) -> Result<(u8, &'static str, &'static str), u32> {
        let trimmed = arg.trim();
        let (bg, fg) = if trimmed.is_empty() {
            (0u8, 7u8)
        } else {
            let bytes = trimmed.as_bytes();
            if bytes.len() == 1 && bytes[0].is_ascii_hexdigit() {
                (0u8, u8::from_str_radix(trimmed, 16).map_err(|_| 1u32)?)
            } else if bytes.len() == 2
                && bytes[0].is_ascii_hexdigit()
                && bytes[1].is_ascii_hexdigit()
            {
                let bg_n = u8::from_str_radix(&trimmed[0..1], 16).map_err(|_| 1u32)?;
                let fg_n = u8::from_str_radix(&trimmed[1..2], 16).map_err(|_| 1u32)?;
                (bg_n, fg_n)
            } else {
                return Err(1);
            }
        };
        if bg == fg {
            return Err(1);
        }
        let attr = (bg << 4) | fg;
        self.set_console_text_attribute(attr as u16);
        let total = (self.width as u32) * (self.height as u32);
        self.fill_console_output_attribute(attr as u16, total, Coord { x: 0, y: 0 });
        Ok((attr, CMD_PALETTE_16[bg as usize], CMD_PALETTE_16[fg as usize]))
    }

    /// Applies `CLS` semantics: fills the screen buffer with spaces + current attr and resets cursor to `(0, 0)`.
    pub fn apply_cmd_cls(&mut self) {
        let total = (self.width as u32) * (self.height as u32);
        let origin = Coord { x: 0, y: 0 };
        self.fill_console_output_character_w(' ', total, origin);
        self.fill_console_output_attribute(self.attributes, total, origin);
        let _ = self.set_console_cursor_position(origin);
    }

    pub fn row_text(&self, row: u16) -> String {
        if row >= self.height {
            return String::new();
        }
        let start = (row as usize) * (self.width as usize);
        let end = start + (self.width as usize);
        self.cells[start..end].iter().map(|c| c.ch).collect()
    }
}

// ============================================================================
// System Information APIs
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MemoryStatusEx {
    pub memory_load: u32,
    pub total_phys: u64,
    pub avail_phys: u64,
    pub total_page_file: u64,
    pub avail_page_file: u64,
    pub total_virtual: u64,
    pub avail_virtual: u64,
    pub avail_extended_virtual: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemInfo {
    pub processor_architecture: u16,
    pub page_size: u32,
    pub minimum_application_address: u64,
    pub maximum_application_address: u64,
    pub active_processor_mask: u64,
    pub number_of_processors: u32,
    pub allocation_granularity: u32,
    pub processor_level: u16,
    pub processor_revision: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComputerNameFormat {
    NetBIOS,
    DnsHostname,
    DnsDomain,
    DnsFullyQualified,
    PhysicalNetBIOS,
    PhysicalDnsHostname,
    PhysicalDnsDomain,
    PhysicalDnsFullyQualified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtendedNameFormat {
    FullyQualifiedDN,
    SamCompatible,
    Display,
    UserPrincipal,
    Canonical,
}

#[derive(Debug, Clone)]
pub struct HostSystemInfo {
    pub total_phys_bytes: u64,
    pub avail_phys_bytes: u64,
    pub processor_count: u32,
    pub computer_name: String,
    pub dns_domain: String,
    pub user_name: String,
    pub display_name: String,
    pub domain_name: String,
}

impl Default for HostSystemInfo {
    fn default() -> Self {
        Self {
            total_phys_bytes: 8 * 1024 * 1024 * 1024,
            avail_phys_bytes: 6 * 1024 * 1024 * 1024,
            processor_count: 8,
            computer_name: "DESKTOP-VIBEOS".to_string(),
            dns_domain: "vibeos.local".to_string(),
            user_name: "user".to_string(),
            display_name: "vibeOS User".to_string(),
            domain_name: "DESKTOP-VIBEOS".to_string(),
        }
    }
}

impl HostSystemInfo {
    /// Win32 `GlobalMemoryStatusEx`.
    pub fn global_memory_status_ex(&self) -> MemoryStatusEx {
        let used = self.total_phys_bytes.saturating_sub(self.avail_phys_bytes);
        let load = if self.total_phys_bytes > 0 {
            ((used.saturating_mul(100)) / self.total_phys_bytes) as u32
        } else {
            0
        };
        let total_pf = self.total_phys_bytes.saturating_mul(2);
        let avail_pf = self.avail_phys_bytes.saturating_mul(2);
        MemoryStatusEx {
            memory_load: load.min(100),
            total_phys: self.total_phys_bytes,
            avail_phys: self.avail_phys_bytes,
            total_page_file: total_pf,
            avail_page_file: avail_pf,
            total_virtual: 128u64 * 1024 * 1024 * 1024 * 1024,
            avail_virtual: 127u64 * 1024 * 1024 * 1024 * 1024,
            avail_extended_virtual: 0,
        }
    }

    /// Win32 `GetNativeSystemInfo`.
    pub fn get_native_system_info(&self) -> SystemInfo {
        let cpus = self.processor_count.max(1);
        let mask = if cpus >= 64 {
            u64::MAX
        } else {
            (1u64 << cpus) - 1
        };
        SystemInfo {
            processor_architecture: PROCESSOR_ARCHITECTURE_AMD64,
            page_size: 4096,
            minimum_application_address: 0x0000_0000_0001_0000,
            maximum_application_address: 0x0000_7FFF_FFFE_FFFF,
            active_processor_mask: mask,
            number_of_processors: cpus,
            allocation_granularity: 65536,
            processor_level: 6,
            processor_revision: 0x9E0A,
        }
    }

    /// Win32 `GetComputerNameExW`.
    pub fn get_computer_name_ex_w(&self, format: ComputerNameFormat) -> String {
        match format {
            ComputerNameFormat::NetBIOS | ComputerNameFormat::PhysicalNetBIOS => {
                self.computer_name.to_ascii_uppercase()
            }
            ComputerNameFormat::DnsHostname | ComputerNameFormat::PhysicalDnsHostname => {
                self.computer_name.to_ascii_lowercase()
            }
            ComputerNameFormat::DnsDomain | ComputerNameFormat::PhysicalDnsDomain => {
                self.dns_domain.clone()
            }
            ComputerNameFormat::DnsFullyQualified
            | ComputerNameFormat::PhysicalDnsFullyQualified => {
                if self.dns_domain.is_empty() {
                    self.computer_name.to_ascii_lowercase()
                } else {
                    format!(
                        "{}.{}",
                        self.computer_name.to_ascii_lowercase(),
                        self.dns_domain
                    )
                }
            }
        }
    }

    /// Win32 `GetUserNameExW`.
    pub fn get_user_name_ex_w(&self, format: ExtendedNameFormat) -> String {
        match format {
            ExtendedNameFormat::SamCompatible => {
                format!("{}\\{}", self.domain_name, self.user_name)
            }
            ExtendedNameFormat::Display => self.display_name.clone(),
            ExtendedNameFormat::UserPrincipal => {
                format!("{}@{}", self.user_name, self.dns_domain)
            }
            ExtendedNameFormat::Canonical => {
                format!("{}/Users/{}", self.dns_domain, self.user_name)
            }
            ExtendedNameFormat::FullyQualifiedDN => {
                let dc_parts: Vec<String> = self
                    .dns_domain
                    .split('.')
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("DC={}", s))
                    .collect();
                format!("CN={},CN=Users,{}", self.user_name, dc_parts.join(","))
            }
        }
    }
}
