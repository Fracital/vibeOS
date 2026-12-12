//! Session Manager Subsystem (`smss.exe`).
//!
//! Runs as a child of System (PID 4) in Session 0, configures paging files,
//! seeds `\KnownDlls`, populates DOS devices and system environment variables,
//! processes `PendingFileRenameOperations` and `BootExecute`, registers the
//! `Windows` subsystem (`csrss.exe`), and creates Session 0 and Session 1.

use std::collections::BTreeMap;

use super::WindowsEra;

pub const SM_STATUS_SUCCESS: u32 = 0x0000_0000;
pub const SM_STATUS_UNSUCCESSFUL: u32 = 0xc000_0001;
pub const SM_STATUS_INVALID_PARAMETER: u32 = 0xc000_000d;
pub const SM_STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xc000_0034;

pub const SM_API_PORT_NAME: &str = "\\SmApiPort";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u16)]
pub enum ImageSubsystemType {
    Native = 1,
    WindowsGui = 2,
    WindowsCui = 3,
    Os2Cui = 5,
    PosixCui = 7,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PagingFileSpec {
    pub path: String,
    pub initial_size_mb: u32,
    pub max_size_mb: u32,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownDllEntry {
    pub name: String,
    pub section_path: String,
    pub image_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubsystemRegistration {
    pub name: String,
    pub subsystem_type: ImageSubsystemType,
    pub command_line: String,
    pub required: bool,
    pub sb_api_port_name: Option<String>,
    pub connected: bool,
    pub client_pid: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmSessionState {
    Initializing,
    Active,
    Terminating,
    Terminated,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmSessionRecord {
    pub session_id: u32,
    pub name: String,
    pub interactive: bool,
    pub state: SmSessionState,
    pub csrss_pid: Option<u32>,
    pub controller_pid: Option<u32>,
    pub controller_image: Option<String>,
    pub completion_status: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmConnectionRecord {
    pub port_handle: u32,
    pub subsystem_type: ImageSubsystemType,
    pub sb_api_port_name: String,
    pub client_pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingFileRenameOp {
    pub source: String,
    pub destination: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessedFileRenameResult {
    pub source: String,
    pub destination: Option<String>,
    pub is_delete: bool,
    pub status: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootExecuteResult {
    pub command: String,
    pub program: String,
    pub arguments: String,
    pub exit_status: u32,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessRecord {
    pub pid: u32,
    pub parent_pid: u32,
    pub image_name: String,
    pub image_path: String,
    pub command_line: String,
    pub session_id: u32,
    pub session_name: String,
    pub critical: bool,
    pub exit_code: Option<u32>,
}

/// Standalone NT-style 4-aligned process table seeded with PID 0 (Idle) and PID 4 (System).
#[derive(Debug, Clone)]
pub struct ProcessTable {
    processes: BTreeMap<u32, ProcessRecord>,
    next_pid: u32,
}

impl Default for ProcessTable {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessTable {
    pub fn new() -> Self {
        let mut processes = BTreeMap::new();
        processes.insert(
            0,
            ProcessRecord {
                pid: 0,
                parent_pid: 0,
                image_name: "System Idle Process".to_string(),
                image_path: String::new(),
                command_line: String::new(),
                session_id: 0,
                session_name: "Services".to_string(),
                critical: true,
                exit_code: None,
            },
        );
        processes.insert(
            4,
            ProcessRecord {
                pid: 4,
                parent_pid: 0,
                image_name: "System".to_string(),
                image_path: "\\SystemRoot\\System32\\ntoskrnl.exe".to_string(),
                command_line: "ntoskrnl.exe".to_string(),
                session_id: 0,
                session_name: "Services".to_string(),
                critical: true,
                exit_code: None,
            },
        );
        Self {
            processes,
            next_pid: 260,
        }
    }

    pub fn spawn(
        &mut self,
        parent_pid: u32,
        image_name: impl Into<String>,
        image_path: impl Into<String>,
        command_line: impl Into<String>,
        session_id: u32,
        session_name: impl Into<String>,
        critical: bool,
    ) -> ProcessRecord {
        while self.processes.contains_key(&self.next_pid) {
            self.next_pid = self.next_pid.saturating_add(4);
        }
        let pid = self.next_pid;
        self.next_pid = self.next_pid.saturating_add(4);
        let record = ProcessRecord {
            pid,
            parent_pid,
            image_name: image_name.into(),
            image_path: image_path.into(),
            command_line: command_line.into(),
            session_id,
            session_name: session_name.into(),
            critical,
            exit_code: None,
        };
        self.processes.insert(pid, record.clone());
        record
    }

    pub fn get(&self, pid: u32) -> Option<&ProcessRecord> {
        self.processes.get(&pid)
    }

    pub fn list(&self) -> Vec<&ProcessRecord> {
        self.processes.values().collect()
    }

    pub fn terminate(&mut self, pid: u32, exit_code: u32) -> Option<&ProcessRecord> {
        let proc = self.processes.get_mut(&pid)?;
        if proc.exit_code.is_some() {
            return None;
        }
        proc.exit_code = Some(exit_code);
        Some(proc)
    }
}

#[derive(Debug, Clone)]
pub struct SessionManager {
    pub era: WindowsEra,
    pub system_root: String,
    pub processor_count: u32,
    pub smss_pid: Option<u32>,
    pub object_directories: Vec<String>,
    pub paging_files: Vec<PagingFileSpec>,
    pub dos_devices: BTreeMap<String, String>,
    pub environment: BTreeMap<String, String>,
    pub known_dlls: BTreeMap<String, KnownDllEntry>,
    pub subsystems: BTreeMap<String, SubsystemRegistration>,
    pub sessions: BTreeMap<u32, SmSessionRecord>,
    pub connections: BTreeMap<u32, SmConnectionRecord>,
    pub boot_execute_queue: Vec<String>,
    pub boot_execute_results: Vec<BootExecuteResult>,
    pub pending_renames: Vec<PendingFileRenameOp>,
    pub processed_renames: Vec<ProcessedFileRenameResult>,
    next_port_handle: u32,
    initialized: bool,
}

impl SessionManager {
    pub fn new(era: WindowsEra, processor_count: u32) -> Self {
        Self {
            era,
            system_root: era.system_root().to_string(),
            processor_count: processor_count.max(1),
            smss_pid: None,
            object_directories: Vec::new(),
            paging_files: Vec::new(),
            dos_devices: BTreeMap::new(),
            environment: BTreeMap::new(),
            known_dlls: BTreeMap::new(),
            subsystems: BTreeMap::new(),
            sessions: BTreeMap::new(),
            connections: BTreeMap::new(),
            boot_execute_queue: vec!["autocheck autochk *".to_string()],
            boot_execute_results: Vec::new(),
            pending_renames: Vec::new(),
            processed_renames: Vec::new(),
            next_port_handle: 0x200,
            initialized: false,
        }
    }

    pub fn is_initialized(&self) -> bool {
        self.initialized
    }

    pub fn add_pending_rename(&mut self, source: impl Into<String>, destination: Option<String>) {
        self.pending_renames.push(PendingFileRenameOp {
            source: source.into(),
            destination,
        });
    }

    pub fn set_env(&mut self, key: impl Into<String>, value: impl Into<String>) {
        self.environment.insert(key.into(), value.into());
    }

    pub fn get_env(&self, key: &str) -> Option<&str> {
        self.environment.get(key).map(String::as_str)
    }

    pub fn configure_paging_file(
        &mut self,
        path: impl Into<String>,
        initial_size_mb: u32,
        max_size_mb: u32,
    ) -> u32 {
        let path = path.into();
        if path.trim().is_empty() || initial_size_mb == 0 || max_size_mb < initial_size_mb {
            return SM_STATUS_INVALID_PARAMETER;
        }
        self.paging_files.push(PagingFileSpec {
            path,
            initial_size_mb,
            max_size_mb,
            active: true,
        });
        SM_STATUS_SUCCESS
    }

    pub fn lookup_known_dll(&self, name: &str) -> Option<&KnownDllEntry> {
        self.known_dlls.get(&name.to_ascii_lowercase())
    }

    pub fn register_subsystem(
        &mut self,
        name: impl Into<String>,
        subsystem_type: ImageSubsystemType,
        command_line: impl Into<String>,
        required: bool,
    ) {
        let name = name.into();
        self.subsystems.insert(
            name.clone(),
            SubsystemRegistration {
                name,
                subsystem_type,
                command_line: command_line.into(),
                required,
                sb_api_port_name: None,
                connected: false,
                client_pid: None,
            },
        );
    }

    pub fn connect_subsystem(
        &mut self,
        subsystem_type: ImageSubsystemType,
        sb_api_port_name: impl Into<String>,
        client_pid: u32,
    ) -> Result<u32, u32> {
        let port_name = sb_api_port_name.into();
        if port_name.trim().is_empty() {
            return Err(SM_STATUS_INVALID_PARAMETER);
        }
        let handle = self.next_port_handle;
        self.next_port_handle = self.next_port_handle.saturating_add(4);
        self.connections.insert(
            handle,
            SmConnectionRecord {
                port_handle: handle,
                subsystem_type,
                sb_api_port_name: port_name.clone(),
                client_pid,
            },
        );
        for reg in self.subsystems.values_mut() {
            if reg.subsystem_type == subsystem_type {
                reg.sb_api_port_name = Some(port_name.clone());
                reg.connected = true;
                reg.client_pid = Some(client_pid);
            }
        }
        Ok(handle)
    }

    pub fn create_session(
        &mut self,
        session_id: u32,
        name: impl Into<String>,
        interactive: bool,
    ) -> &SmSessionRecord {
        let record = SmSessionRecord {
            session_id,
            name: name.into(),
            interactive,
            state: SmSessionState::Initializing,
            csrss_pid: None,
            controller_pid: None,
            controller_image: None,
            completion_status: None,
        };
        self.sessions.insert(session_id, record);
        self.sessions.get(&session_id).expect("session just inserted")
    }

    pub fn set_session_csrss(&mut self, session_id: u32, csrss_pid: u32) -> u32 {
        let Some(sess) = self.sessions.get_mut(&session_id) else {
            return SM_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        sess.csrss_pid = Some(csrss_pid);
        SM_STATUS_SUCCESS
    }

    pub fn set_session_controller(
        &mut self,
        session_id: u32,
        controller_pid: u32,
        controller_image: impl Into<String>,
    ) -> u32 {
        let Some(sess) = self.sessions.get_mut(&session_id) else {
            return SM_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        sess.controller_pid = Some(controller_pid);
        sess.controller_image = Some(controller_image.into());
        SM_STATUS_SUCCESS
    }

    pub fn complete_session(&mut self, session_id: u32, status: u32) -> u32 {
        let Some(sess) = self.sessions.get_mut(&session_id) else {
            return SM_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        sess.completion_status = Some(status);
        sess.state = if status == SM_STATUS_SUCCESS {
            SmSessionState::Active
        } else {
            SmSessionState::Terminated
        };
        SM_STATUS_SUCCESS
    }

    /// Runs the full SMSS initialization sequence:
    /// 1. Spawn `smss.exe` under System (PID 4).
    /// 2. Seed NT object directories (`\GLOBAL??`, `\KnownDlls`, `\Sessions`, `\Windows`).
    /// 3. Create DOS device symbolic links.
    /// 4. Build initial system environment block.
    /// 5. Process pending file rename operations and `BootExecute`.
    /// 6. Configure the default paging file (`\??\C:\pagefile.sys`).
    /// 7. Map `\KnownDlls` sections for the active era.
    /// 8. Register the `Windows` subsystem (`csrss.exe`).
    /// 9. Create Session 0 (`Services`) and Session 1 (`Console`).
    pub fn initialize(&mut self, process_table: &mut ProcessTable) -> ProcessRecord {
        if let Some(pid) = self.smss_pid {
            if let Some(existing) = process_table.get(pid) {
                return existing.clone();
            }
        }

        let smss_proc = process_table.spawn(
            4,
            "smss.exe",
            "\\SystemRoot\\System32\\smss.exe",
            "\\SystemRoot\\System32\\smss.exe",
            0,
            "Services",
            true,
        );
        self.smss_pid = Some(smss_proc.pid);

        self.object_directories = vec![
            "\\GLOBAL??".to_string(),
            "\\KnownDlls".to_string(),
            "\\Sessions".to_string(),
            "\\Windows".to_string(),
        ];

        for (name, target) in [
            ("C:", "\\Device\\HarddiskVolume1"),
            ("A:", "\\Device\\Floppy0"),
            ("D:", "\\Device\\CdRom0"),
            ("NUL", "\\Device\\Null"),
            ("CON", "\\Device\\ConDrv"),
        ] {
            self.dos_devices
                .entry(name.to_string())
                .or_insert_with(|| target.to_string());
        }

        let sys32 = format!("{}\\System32", self.system_root);
        let default_env = [
            ("SystemRoot", self.system_root.clone()),
            ("ComSpec", format!("{}\\cmd.exe", sys32)),
            ("Path", format!("{};{};{}\\Wbem", sys32, self.system_root, sys32)),
            ("TEMP", format!("{}\\TEMP", self.system_root)),
            ("TMP", format!("{}\\TEMP", self.system_root)),
            ("OS", "Windows_NT".to_string()),
            ("NUMBER_OF_PROCESSORS", self.processor_count.to_string()),
        ];
        for (k, v) in default_env {
            self.environment.entry(k.to_string()).or_insert(v);
        }

        self.processed_renames.clear();
        for op in &self.pending_renames {
            self.processed_renames.push(ProcessedFileRenameResult {
                source: op.source.clone(),
                destination: op.destination.clone(),
                is_delete: op.destination.is_none(),
                status: SM_STATUS_SUCCESS,
            });
        }

        self.boot_execute_results.clear();
        for raw_cmd in &self.boot_execute_queue {
            let trimmed = raw_cmd.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut parts = trimmed.split_whitespace();
            let program = parts.next().unwrap_or_default().to_string();
            let arguments = parts.collect::<Vec<_>>().join(" ");
            let detail = if program.eq_ignore_ascii_case("autocheck") {
                let target = if arguments.is_empty() { "*" } else { &arguments };
                format!("verified volumes ({})", target)
            } else {
                format!("executed {}", program)
            };
            self.boot_execute_results.push(BootExecuteResult {
                command: trimmed.to_string(),
                program,
                arguments,
                exit_status: SM_STATUS_SUCCESS,
                detail,
            });
        }

        if self.paging_files.is_empty() {
            self.configure_paging_file("\\??\\C:\\pagefile.sys", 256, 1024);
        }

        for dll in self.era.default_known_dlls() {
            let section_path = format!("\\KnownDlls\\{}", dll);
            let image_path = format!("{}\\{}", sys32, dll);
            self.known_dlls.insert(
                dll.to_ascii_lowercase(),
                KnownDllEntry {
                    name: dll.to_string(),
                    section_path,
                    image_path,
                },
            );
        }

        let csrss_cmd = format!(
            "{}\\csrss.exe ObjectDirectory=\\Windows SharedSection=1024,3072,512 Windows=On SubSystemType=Windows ServerDll=basesrv,1 ServerDll=winsrv:UserServerDllInitialization,3 ServerDll=winsrv:ConServerDllInitialization,2 ProfileControl=Off MaxRequestThreads=16",
            sys32
        );
        self.register_subsystem(
            "Windows",
            ImageSubsystemType::WindowsGui,
            csrss_cmd,
            true,
        );

        let uses_wininit = self.era.uses_wininit();
        self.create_session(0, "Services", !uses_wininit);
        self.create_session(1, "Console", true);

        self.initialized = true;
        smss_proc
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smss_initializes_win10_sessions_known_dlls_and_pagefile() {
        let mut table = ProcessTable::new();
        let mut smss = SessionManager::new(WindowsEra::Win10, 4);
        smss.add_pending_rename("\\??\\C:\\old.tmp", None);
        smss.add_pending_rename("\\??\\C:\\a.dll", Some("\\??\\C:\\b.dll".to_string()));

        let proc = smss.initialize(&mut table);
        assert_eq!(proc.parent_pid, 4);
        assert_eq!(proc.image_name, "smss.exe");
        assert!(smss.is_initialized());
        assert_eq!(smss.paging_files.len(), 1);
        assert_eq!(smss.paging_files[0].path, "\\??\\C:\\pagefile.sys");
        assert!(smss.lookup_known_dll("ntdll.dll").is_some());
        assert!(smss.lookup_known_dll("kernelbase.dll").is_some());
        assert!(smss.lookup_known_dll("sechost.dll").is_some());
        assert_eq!(smss.get_env("OS"), Some("Windows_NT"));
        assert_eq!(smss.get_env("NUMBER_OF_PROCESSORS"), Some("4"));
        assert_eq!(smss.processed_renames.len(), 2);
        assert!(smss.processed_renames[0].is_delete);
        assert!(!smss.processed_renames[1].is_delete);
        assert_eq!(smss.boot_execute_results.len(), 1);
        assert_eq!(smss.sessions.len(), 2);
        assert!(!smss.sessions[&0].interactive);
        assert!(smss.sessions[&1].interactive);
        assert!(smss.subsystems.contains_key("Windows"));
    }

    #[test]
    fn smss_legacy_nt_session0_is_interactive_and_uses_winnt() {
        let mut table = ProcessTable::new();
        let mut smss = SessionManager::new(WindowsEra::Win2k, 2);
        smss.initialize(&mut table);
        assert_eq!(smss.system_root, "C:\\WINNT");
        assert!(smss.sessions[&0].interactive);
        assert!(smss.lookup_known_dll("kernelbase.dll").is_none());
        assert!(smss.lookup_known_dll("kernel32.dll").is_some());
    }

    #[test]
    fn smss_connect_subsystem_and_complete_session() {
        let mut table = ProcessTable::new();
        let mut smss = SessionManager::new(WindowsEra::WinXp, 2);
        smss.initialize(&mut table);

        let port = smss
            .connect_subsystem(ImageSubsystemType::WindowsGui, "\\Windows\\ApiPort", 300)
            .expect("connect Windows subsystem");
        assert_eq!(port, 0x200);
        assert!(smss.subsystems["Windows"].connected);
        assert_eq!(smss.subsystems["Windows"].client_pid, Some(300));

        assert_eq!(smss.complete_session(0, SM_STATUS_SUCCESS), SM_STATUS_SUCCESS);
        assert_eq!(smss.sessions[&0].state, SmSessionState::Active);
        assert_eq!(
            smss.complete_session(99, SM_STATUS_SUCCESS),
            SM_STATUS_OBJECT_NAME_NOT_FOUND
        );
    }
}
