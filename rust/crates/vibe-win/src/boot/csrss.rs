//! Client/Server Runtime Subsystem (`csrss.exe`).
//!
//! Hosts `\Windows\ApiPort` per session, maintains the CSR client process and
//! thread tables, manages console window host allocation/attachment, queues
//! `NtRaiseHardError` records, and runs deterministic Win32 session shutdown.

use std::collections::{BTreeMap, BTreeSet};

pub const CSR_STATUS_SUCCESS: u32 = 0x0000_0000;
pub const CSR_STATUS_UNSUCCESSFUL: u32 = 0xc000_0001;
pub const CSR_STATUS_NOT_IMPLEMENTED: u32 = 0xc000_0002;
pub const CSR_STATUS_INVALID_PARAMETER: u32 = 0xc000_000d;
pub const CSR_STATUS_ACCESS_DENIED: u32 = 0xc000_0022;
pub const CSR_STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xc000_0034;
pub const CSR_STATUS_OBJECT_NAME_COLLISION: u32 = 0xc000_0035;
pub const CSR_STATUS_PORT_DISCONNECTED: u32 = 0xc000_0037;

pub const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
pub const DEFAULT_SHUTDOWN_LEVEL: u32 = 0x0280;
pub const MIN_SHUTDOWN_LEVEL: u32 = 0x0000;
pub const MAX_SHUTDOWN_LEVEL: u32 = 0x04ff;
pub const SHUTDOWN_NORETRY: u32 = 0x0000_0001;

pub const WM_QUERYENDSESSION: u32 = 0x0011;
pub const WM_ENDSESSION: u32 = 0x0016;

pub const ENDSESSION_NONE: u32 = 0x0000_0000;
pub const ENDSESSION_CLOSEAPP: u32 = 0x0000_0001;
pub const ENDSESSION_CRITICAL: u32 = 0x4000_0000;
pub const ENDSESSION_LOGOFF: u32 = 0x8000_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum HardErrorResponseOption {
    AbortRetryIgnore = 0,
    Ok = 1,
    OkCancel = 2,
    RetryCancel = 3,
    YesNo = 4,
    YesNoCancel = 5,
    ShutdownSystem = 6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum HardErrorResponse {
    ReturnToCaller = 0,
    NotHandled = 1,
    Abort = 2,
    Cancel = 3,
    Ignore = 4,
    No = 5,
    Ok = 6,
    Retry = 7,
    Yes = 8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrThreadRecord {
    pub tid: u32,
    pub pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrProcessRecord {
    pub pid: u32,
    pub parent_pid: u32,
    pub session_id: u32,
    pub image_name: String,
    pub shutdown_level: u32,
    pub shutdown_flags: u32,
    pub console_id: Option<u32>,
    pub threads: BTreeMap<u32, CsrThreadRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrConsoleRecord {
    pub console_id: u32,
    pub session_id: u32,
    pub owner_pid: u32,
    pub attached_pids: BTreeSet<u32>,
    pub title: String,
    pub width: u16,
    pub height: u16,
    pub output_lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardErrorEntry {
    pub id: u32,
    pub error_status: u32,
    pub parameters: Vec<String>,
    pub valid_response_options: HardErrorResponseOption,
    pub source_pid: u32,
    pub session_id: u32,
    pub response: HardErrorResponse,
    pub resolved: bool,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrShutdownMessageEvent {
    pub message: u32,
    pub message_name: &'static str,
    pub pid: u32,
    pub image_name: String,
    pub shutdown_level: u32,
    pub shutdown_flags: u32,
    pub ending: bool,
    pub flags: u32,
    pub accepted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsrShutdownResult {
    pub status: u32,
    pub session_id: u32,
    pub completed: bool,
    pub aborted_by_pid: Option<u32>,
    pub ordered_pids: Vec<u32>,
    pub events: Vec<CsrShutdownMessageEvent>,
}

#[derive(Debug, Clone)]
pub struct CsrSubsystem {
    pub pid: u32,
    pub parent_pid: u32,
    pub session_id: u32,
    pub api_port_name: String,
    pub session_api_port_name: String,
    running: bool,
    processes: BTreeMap<u32, CsrProcessRecord>,
    consoles: BTreeMap<u32, CsrConsoleRecord>,
    shutdown_vetoes: BTreeSet<u32>,
    hard_errors: Vec<HardErrorEntry>,
    next_console_id: u32,
    next_hard_error_id: u32,
}

impl CsrSubsystem {
    pub fn new(pid: u32, parent_pid: u32, session_id: u32) -> Self {
        let api_port_name = "\\Windows\\ApiPort".to_string();
        let session_api_port_name = if session_id == 0 {
            api_port_name.clone()
        } else {
            format!("\\Sessions\\{}\\Windows\\ApiPort", session_id)
        };
        Self {
            pid,
            parent_pid,
            session_id,
            api_port_name,
            session_api_port_name,
            running: false,
            processes: BTreeMap::new(),
            consoles: BTreeMap::new(),
            shutdown_vetoes: BTreeSet::new(),
            hard_errors: Vec::new(),
            next_console_id: 1,
            next_hard_error_id: 1,
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    pub fn hosted_ports(&self) -> Vec<&str> {
        if !self.running {
            return Vec::new();
        }
        if self.session_api_port_name == self.api_port_name {
            vec![self.api_port_name.as_str()]
        } else {
            vec![self.session_api_port_name.as_str(), self.api_port_name.as_str()]
        }
    }

    pub fn register_process(
        &mut self,
        pid: u32,
        image_name: impl Into<String>,
        parent_pid: u32,
        initial_tid: Option<u32>,
    ) -> Result<&CsrProcessRecord, u32> {
        if !self.running {
            return Err(CSR_STATUS_PORT_DISCONNECTED);
        }
        if pid == 0 {
            return Err(CSR_STATUS_INVALID_PARAMETER);
        }
        if self.processes.contains_key(&pid) {
            return Err(CSR_STATUS_OBJECT_NAME_COLLISION);
        }
        let mut threads = BTreeMap::new();
        if let Some(tid) = initial_tid {
            if tid > 0 {
                threads.insert(tid, CsrThreadRecord { tid, pid });
            }
        }
        let record = CsrProcessRecord {
            pid,
            parent_pid,
            session_id: self.session_id,
            image_name: image_name.into(),
            shutdown_level: DEFAULT_SHUTDOWN_LEVEL,
            shutdown_flags: 0,
            console_id: None,
            threads,
        };
        self.processes.insert(pid, record);
        Ok(self.processes.get(&pid).expect("process just inserted"))
    }

    pub fn register_thread(&mut self, pid: u32, tid: u32) -> Result<&CsrThreadRecord, u32> {
        if !self.running {
            return Err(CSR_STATUS_PORT_DISCONNECTED);
        }
        if tid == 0 {
            return Err(CSR_STATUS_INVALID_PARAMETER);
        }
        let proc = self
            .processes
            .get_mut(&pid)
            .ok_or(CSR_STATUS_OBJECT_NAME_NOT_FOUND)?;
        if proc.threads.contains_key(&tid) {
            return Err(CSR_STATUS_OBJECT_NAME_COLLISION);
        }
        proc.threads.insert(tid, CsrThreadRecord { tid, pid });
        Ok(proc.threads.get(&tid).expect("thread just inserted"))
    }

    pub fn unregister_thread(&mut self, pid: u32, tid: u32) -> u32 {
        let Some(proc) = self.processes.get_mut(&pid) else {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        if proc.threads.remove(&tid).is_none() {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        }
        CSR_STATUS_SUCCESS
    }

    pub fn unregister_process(&mut self, pid: u32) -> u32 {
        let Some(proc) = self.processes.get(&pid) else {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        if proc.console_id.is_some() {
            let _ = self.free_console(pid);
        }
        self.shutdown_vetoes.remove(&pid);
        self.processes.remove(&pid);
        CSR_STATUS_SUCCESS
    }

    pub fn get_process(&self, pid: u32) -> Option<&CsrProcessRecord> {
        self.processes.get(&pid)
    }

    pub fn list_processes(&self) -> Vec<&CsrProcessRecord> {
        self.processes.values().collect()
    }

    pub fn alloc_console(
        &mut self,
        pid: u32,
        title: Option<&str>,
        width: u16,
        height: u16,
    ) -> Result<&CsrConsoleRecord, u32> {
        if !self.running {
            return Err(CSR_STATUS_PORT_DISCONNECTED);
        }
        let proc = self
            .processes
            .get_mut(&pid)
            .ok_or(CSR_STATUS_OBJECT_NAME_NOT_FOUND)?;
        if proc.console_id.is_some() {
            return Err(CSR_STATUS_ACCESS_DENIED);
        }
        let console_id = self.next_console_id;
        self.next_console_id = self.next_console_id.saturating_add(1);
        let mut attached_pids = BTreeSet::new();
        attached_pids.insert(pid);
        let record = CsrConsoleRecord {
            console_id,
            session_id: self.session_id,
            owner_pid: pid,
            attached_pids,
            title: title.unwrap_or(&proc.image_name).to_string(),
            width: if width == 0 { 80 } else { width },
            height: if height == 0 { 25 } else { height },
            output_lines: Vec::new(),
        };
        proc.console_id = Some(console_id);
        self.consoles.insert(console_id, record);
        Ok(self.consoles.get(&console_id).expect("console just inserted"))
    }

    pub fn attach_console(&mut self, pid: u32, target_pid: u32) -> Result<&CsrConsoleRecord, u32> {
        if !self.running {
            return Err(CSR_STATUS_PORT_DISCONNECTED);
        }
        let (parent_pid, already_has_console) = {
            let proc = self
                .processes
                .get(&pid)
                .ok_or(CSR_STATUS_OBJECT_NAME_NOT_FOUND)?;
            (proc.parent_pid, proc.console_id.is_some())
        };
        if already_has_console {
            return Err(CSR_STATUS_ACCESS_DENIED);
        }
        let resolved_target = if target_pid == ATTACH_PARENT_PROCESS {
            parent_pid
        } else {
            target_pid
        };
        let target_console_id = self
            .processes
            .get(&resolved_target)
            .and_then(|p| p.console_id)
            .ok_or(CSR_STATUS_OBJECT_NAME_NOT_FOUND)?;

        let con = self
            .consoles
            .get_mut(&target_console_id)
            .ok_or(CSR_STATUS_OBJECT_NAME_NOT_FOUND)?;
        con.attached_pids.insert(pid);
        if let Some(proc) = self.processes.get_mut(&pid) {
            proc.console_id = Some(target_console_id);
        }
        Ok(self.consoles.get(&target_console_id).expect("console exists"))
    }

    pub fn free_console(&mut self, pid: u32) -> u32 {
        let Some(proc) = self.processes.get_mut(&pid) else {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        let Some(console_id) = proc.console_id.take() else {
            return CSR_STATUS_INVALID_PARAMETER;
        };
        if let Some(con) = self.consoles.get_mut(&console_id) {
            con.attached_pids.remove(&pid);
            if con.attached_pids.is_empty() {
                self.consoles.remove(&console_id);
            }
        }
        CSR_STATUS_SUCCESS
    }

    pub fn write_console_line(&mut self, pid: u32, line: impl Into<String>) -> u32 {
        let Some(console_id) = self.processes.get(&pid).and_then(|p| p.console_id) else {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        let Some(con) = self.consoles.get_mut(&console_id) else {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        con.output_lines.push(line.into());
        CSR_STATUS_SUCCESS
    }

    pub fn get_console_for_process(&self, pid: u32) -> Option<&CsrConsoleRecord> {
        let console_id = self.processes.get(&pid)?.console_id?;
        self.consoles.get(&console_id)
    }

    pub fn list_consoles(&self) -> Vec<&CsrConsoleRecord> {
        self.consoles.values().collect()
    }

    pub fn set_process_shutdown_parameters(&mut self, pid: u32, level: u32, flags: u32) -> u32 {
        let Some(proc) = self.processes.get_mut(&pid) else {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        };
        if level > MAX_SHUTDOWN_LEVEL {
            return CSR_STATUS_INVALID_PARAMETER;
        }
        proc.shutdown_level = level;
        proc.shutdown_flags = flags;
        CSR_STATUS_SUCCESS
    }

    pub fn get_process_shutdown_parameters(&self, pid: u32) -> Result<(u32, u32), u32> {
        let proc = self
            .processes
            .get(&pid)
            .ok_or(CSR_STATUS_OBJECT_NAME_NOT_FOUND)?;
        Ok((proc.shutdown_level, proc.shutdown_flags))
    }

    pub fn set_shutdown_veto(&mut self, pid: u32, veto: bool) -> u32 {
        if !self.processes.contains_key(&pid) {
            return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
        }
        if veto {
            self.shutdown_vetoes.insert(pid);
        } else {
            self.shutdown_vetoes.remove(&pid);
        }
        CSR_STATUS_SUCCESS
    }

    /// Deterministic Win32 session shutdown sequence:
    /// sorts processes by descending `shutdown_level` (tie-break descending `pid`),
    /// delivers `WM_QUERYENDSESSION`, and then delivers `WM_ENDSESSION`.
    pub fn shutdown_session(&self, flags: u32, force: bool) -> CsrShutdownResult {
        let mut ordered: Vec<&CsrProcessRecord> = self.processes.values().collect();
        ordered.sort_by(|a, b| {
            b.shutdown_level
                .cmp(&a.shutdown_level)
                .then_with(|| b.pid.cmp(&a.pid))
        });

        let ordered_pids: Vec<u32> = ordered.iter().map(|p| p.pid).collect();
        let mut events = Vec::new();
        let mut queried: Vec<&CsrProcessRecord> = Vec::new();
        let mut aborted_by_pid = None;

        for proc in &ordered {
            let wants_veto = self.shutdown_vetoes.contains(&proc.pid);
            let vetoed = wants_veto && !force && (proc.shutdown_flags & SHUTDOWN_NORETRY) == 0;
            events.push(CsrShutdownMessageEvent {
                message: WM_QUERYENDSESSION,
                message_name: "WM_QUERYENDSESSION",
                pid: proc.pid,
                image_name: proc.image_name.clone(),
                shutdown_level: proc.shutdown_level,
                shutdown_flags: proc.shutdown_flags,
                ending: true,
                flags,
                accepted: !vetoed,
            });
            queried.push(proc);
            if vetoed {
                aborted_by_pid = Some(proc.pid);
                break;
            }
        }

        let ending = aborted_by_pid.is_none();
        let end_targets = if ending { &ordered } else { &queried };
        for proc in end_targets {
            events.push(CsrShutdownMessageEvent {
                message: WM_ENDSESSION,
                message_name: "WM_ENDSESSION",
                pid: proc.pid,
                image_name: proc.image_name.clone(),
                shutdown_level: proc.shutdown_level,
                shutdown_flags: proc.shutdown_flags,
                ending,
                flags,
                accepted: ending,
            });
        }

        CsrShutdownResult {
            status: if ending {
                CSR_STATUS_SUCCESS
            } else {
                CSR_STATUS_UNSUCCESSFUL
            },
            session_id: self.session_id,
            completed: ending,
            aborted_by_pid,
            ordered_pids,
            events,
        }
    }

    pub fn raise_hard_error(
        &mut self,
        error_status: u32,
        parameters: Vec<String>,
        valid_response_options: HardErrorResponseOption,
        source_pid: u32,
    ) -> &HardErrorEntry {
        let id = self.next_hard_error_id;
        self.next_hard_error_id = self.next_hard_error_id.saturating_add(1);
        let message = if parameters.is_empty() {
            format!("HardError 0x{:08x}", error_status)
        } else {
            format!("HardError 0x{:08x}: {}", error_status, parameters.join(", "))
        };
        self.hard_errors.push(HardErrorEntry {
            id,
            error_status,
            parameters,
            valid_response_options,
            source_pid,
            session_id: self.session_id,
            response: HardErrorResponse::NotHandled,
            resolved: false,
            message,
        });
        self.hard_errors.last().expect("hard error just pushed")
    }

    pub fn hard_error_queue(&self) -> &[HardErrorEntry] {
        &self.hard_errors
    }

    pub fn resolve_hard_error(&mut self, id: u32, response: HardErrorResponse) -> bool {
        if let Some(entry) = self.hard_errors.iter_mut().find(|e| e.id == id) {
            entry.response = response;
            entry.resolved = true;
            return true;
        }
        false
    }

    pub fn drain_hard_errors(&mut self) -> Vec<HardErrorEntry> {
        std::mem::take(&mut self.hard_errors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csrss_process_thread_and_console_lifecycle() {
        let mut csr = CsrSubsystem::new(300, 260, 1);
        csr.start();
        assert_eq!(
            csr.hosted_ports(),
            vec!["\\Sessions\\1\\Windows\\ApiPort", "\\Windows\\ApiPort"]
        );

        csr.register_process(1000, "cmd.exe", 500, Some(1004))
            .expect("register cmd.exe");
        csr.register_thread(1000, 1008).expect("register thread");
        assert_eq!(csr.get_process(1000).unwrap().threads.len(), 2);

        let con_id = csr
            .alloc_console(1000, Some("Command Prompt"), 80, 25)
            .expect("alloc console")
            .console_id;
        assert_eq!(csr.write_console_line(1000, "C:\\>"), CSR_STATUS_SUCCESS);

        csr.register_process(1020, "findstr.exe", 1000, None)
            .expect("register child");
        let attached = csr
            .attach_console(1020, ATTACH_PARENT_PROCESS)
            .expect("attach parent console");
        assert_eq!(attached.console_id, con_id);
        assert_eq!(attached.attached_pids.len(), 2);

        assert_eq!(csr.unregister_process(1000), CSR_STATUS_SUCCESS);
        assert_eq!(csr.list_consoles().len(), 1);
        assert_eq!(csr.free_console(1020), CSR_STATUS_SUCCESS);
        assert!(csr.list_consoles().is_empty());
    }

    #[test]
    fn csrss_shutdown_ordering_and_veto() {
        let mut csr = CsrSubsystem::new(300, 260, 1);
        csr.start();
        csr.register_process(400, "explorer.exe", 350, None).unwrap();
        csr.register_process(500, "notepad.exe", 400, None).unwrap();
        csr.register_process(600, "service.exe", 350, None).unwrap();

        csr.set_process_shutdown_parameters(600, 0x0100, 0);
        csr.set_process_shutdown_parameters(400, 0x0280, 0);
        csr.set_process_shutdown_parameters(500, 0x0400, 0);

        let res = csr.shutdown_session(ENDSESSION_NONE, false);
        assert!(res.completed);
        assert_eq!(res.ordered_pids, vec![500, 400, 600]);

        csr.set_shutdown_veto(400, true);
        let vetoed = csr.shutdown_session(ENDSESSION_NONE, false);
        assert!(!vetoed.completed);
        assert_eq!(vetoed.aborted_by_pid, Some(400));

        let forced = csr.shutdown_session(ENDSESSION_NONE, true);
        assert!(forced.completed);
        assert_eq!(forced.aborted_by_pid, None);
    }

    #[test]
    fn csrss_hard_error_queue() {
        let mut csr = CsrSubsystem::new(300, 260, 0);
        csr.start();
        let id = csr
            .raise_hard_error(
                0xc000_0135,
                vec!["missing.dll".to_string()],
                HardErrorResponseOption::Ok,
                1000,
            )
            .id;
        assert_eq!(csr.hard_error_queue().len(), 1);
        assert!(csr.resolve_hard_error(id, HardErrorResponse::Ok));
        assert!(csr.hard_error_queue()[0].resolved);
        let drained = csr.drain_hard_errors();
        assert_eq!(drained.len(), 1);
        assert!(csr.hard_error_queue().is_empty());
    }
}
