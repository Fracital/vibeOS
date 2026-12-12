//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the Windows NT
//! CSRSS Subsystem Server DLLs (`csrsrv.dll`, `basesrv.dll`, `winsrv.dll`,
//! `sxssrv.dll`, and `conhostv2.dll` / `conhost.exe`) across NT 3.1 through
//! Windows 11.

#![forbid(unsafe_code)]

pub mod csrsrv_basesrv;
pub mod winsrv_conhost;

pub use csrsrv_basesrv::{
    AppCompatResult, AppCompatRule, BASEP_CHECK_APPLICATION_COMPATIBILITY, BASEP_CREATE_PROCESS,
    BASEP_CREATE_THREAD, BASEP_DEFINE_DOS_DEVICE, BASEP_EXIT_PROCESS, BASEP_GET_TEMP_FILE,
    BASEP_REGISTER_THREAD, BASEP_SOUND_SENTRY_NOTIFICATION,
    BASEP_SXS_CREATE_ACTIVATION_CONTEXT, BASESRV_SERVERDLL_INDEX, BaseProcessRecord, BaseSrv,
    BaseStaticServerData, CONSRV_SERVERDLL_INDEX, CREATE_NEW_CONSOLE, CREATE_NEW_PROCESS_GROUP,
    CREATE_SUSPENDED, CSRP_CLIENT_CONNECT, CSRP_IDENTIFY_ALERTABLE, CSRP_PROFILE_CONTROL,
    CSRP_SET_PRIORITY_CLASS, CSRP_THREAD_CONNECT, CSRSRV_SERVERDLL_INDEX, CSR_API_PORT_NAME,
    CSR_DEFAULT_SHUTDOWN_LEVEL, CSR_MAX_SHUTDOWN_LEVEL, CSR_MIN_SHUTDOWN_LEVEL,
    CSR_PROCESS_CONNECTED_USER, CSR_PROCESS_CONSOLEAPP, CSR_PROCESS_SYSTEM,
    CSR_PROCESS_TERMINATING, CSR_SB_API_PORT_NAME, ClientId, CsrApiNumber, CsrApiReply,
    CsrApiRequest, CsrExceptionRecord, CsrInitConfig, CsrProcess, CsrServer, CsrServerDll,
    CsrShutdownEvent, CsrShutdownResponse, CsrShutdownSummary, CsrStaticServerThread, CsrThread,
    DDD_EXACT_MATCH_ON_REMOVE, DDD_LUID_BROADCAST_DRIVE, DDD_NO_BROADCAST_SYSTEM,
    DDD_RAW_TARGET_PATH, DDD_REMOVE_DEFINITION, DEBUG_PROCESS, DETACHED_PROCESS,
    EXCEPTION_CONTINUE_EXECUTION, EXCEPTION_CONTINUE_SEARCH, EXCEPTION_EXECUTE_HANDLER, Luid,
    NtStatus, SHUTDOWN_NORETRY, STATUS_ACCESS_DENIED, STATUS_CANCELLED, STATUS_INVALID_HANDLE,
    STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND, STATUS_NOT_IMPLEMENTED, STATUS_NOT_SUPPORTED,
    STATUS_NO_MEMORY, STATUS_OBJECT_NAME_COLLISION, STATUS_OBJECT_NAME_NOT_FOUND,
    STATUS_PORT_DISCONNECTED, STATUS_SHUTDOWN_IN_PROGRESS, STATUS_SUCCESS,
    STATUS_SXS_CANT_GEN_ACTCTX, STATUS_SXS_INVALID_ACTCTXDATA_FORMAT, STATUS_UNSUCCESSFUL,
    SoundSentryEvent, SxsActivationContext, SxsActivationContextRequest, USERSRV_SERVERDLL_INDEX,
};

pub use winsrv_conhost::{
    CONP_ALLOC_CONSOLE, CONP_READ_CONSOLE_INPUT, CONP_RESIZE_BUFFER, CONP_SET_TITLE,
    CONP_WRITE_CONSOLE, CellAttributes, ConHostV2, ConsoleCell, ConsoleColor, ConsoleId,
    ConsoleInstance, ENABLE_ECHO_INPUT, ENABLE_LINE_INPUT, ENABLE_PROCESSED_INPUT,
    ENABLE_PROCESSED_OUTPUT, ENABLE_QUICK_EDIT_MODE, ENABLE_VIRTUAL_TERMINAL_INPUT,
    ENABLE_VIRTUAL_TERMINAL_PROCESSING, ENABLE_WINDOW_INPUT, ENABLE_WRAP_AT_EOL_OUTPUT,
    ENDSESSION_CLOSEAPP, ENDSESSION_CRITICAL, ENDSESSION_LOGOFF, EWX_FORCE, EWX_FORCEIFHUNG,
    EWX_HYBRID_SHUTDOWN, EWX_LOGOFF, EWX_POWEROFF, EWX_REBOOT, EWX_RESTARTAPPS, EWX_SHUTDOWN,
    ExitWindowsOutcome, HardErrorPolicy, HardErrorRecord, HardErrorResponse,
    HardErrorResponseOption, InputRecord, KeyEventRecord, LogonSession, MouseEventRecord,
    ScreenBuffer, ScreenBufferId, ScreenRow, SelectionMode, SelectionRegion, ShutdownWindowClient,
    USERP_END_TASK, USERP_EXIT_WINDOWS_EX, USERP_GET_THREAD_CONSOLE_DESKTOP, USERP_HARD_ERROR,
    USERP_LOGON, USERP_REGISTER_LOGON_PROCESS, USERP_REGISTER_SERVICES_PROCESS, WM_ENDSESSION,
    WM_QUERYENDSESSION, WinSrv, WindowShutdownMessage,
};

/// Result of a full session shutdown orchestrated by `CsrssSubsystemHost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionShutdownReport {
    pub exit_windows: ExitWindowsOutcome,
    pub csr_shutdown: Option<CsrShutdownSummary>,
}

/// Unified CSRSS subsystem host combining `csrsrv.dll`, `basesrv.dll` +
/// `sxssrv.dll`, `winsrv.dll`, and `conhostv2.dll`.
#[derive(Debug, Clone)]
pub struct CsrssSubsystemHost {
    pub csr: CsrServer,
    pub base: BaseSrv,
    pub win: WinSrv,
    pub conhost: ConHostV2,
}

impl Default for CsrssSubsystemHost {
    fn default() -> Self {
        Self::boot_default()
    }
}

impl CsrssSubsystemHost {
    /// Creates an uninitialized subsystem host.
    pub fn new(static_data: BaseStaticServerData) -> Self {
        Self {
            csr: CsrServer::new(),
            base: BaseSrv::new(static_data),
            win: WinSrv::new(),
            conhost: ConHostV2::new(),
        }
    }

    /// Boots a ready-to-use CSRSS subsystem host with `CsrServerInitialization`
    /// and `UserServerDllInitialization` already completed.
    pub fn boot_default() -> Self {
        let mut host = Self::new(BaseStaticServerData::default());
        let _ = host.csr.csr_server_initialization(CsrInitConfig::default());
        let _ = host.win.user_server_dll_initialization(10, 0);
        host
    }

    /// Routes an LPC request arriving on `\Windows\ApiPort` to the matching
    /// server DLL (`csrsrv`, `basesrv`, `conhostv2`, or `winsrv`).
    pub fn dispatch_lpc_request(&mut self, request: &CsrApiRequest) -> CsrApiReply {
        match self.csr.dispatch_api_port(request) {
            Ok(reply) => reply,
            Err(BASESRV_SERVERDLL_INDEX) => self.base.dispatch_api(request),
            Err(CONSRV_SERVERDLL_INDEX) => self.conhost.dispatch_api(request),
            Err(USERSRV_SERVERDLL_INDEX) => self.win.dispatch_api(request),
            Err(_) => CsrApiReply::err(STATUS_NOT_IMPLEMENTED),
        }
    }

    /// Registers a Win32 process across `CsrServer`, `BaseSrv`, and optionally
    /// allocates a `ConHostV2` console if `CREATE_NEW_CONSOLE` is set.
    pub fn spawn_win32_process(
        &mut self,
        pid: u32,
        parent_pid: u32,
        initial_tid: u32,
        image_path: &str,
        creation_flags: u32,
        luid: Luid,
    ) -> Result<Option<ConsoleId>, NtStatus> {
        let csr_flags = if (creation_flags & CREATE_NEW_CONSOLE) != 0 {
            CSR_PROCESS_CONSOLEAPP
        } else {
            0
        };
        let s1 = self.csr.csr_create_process(
            pid,
            parent_pid,
            initial_tid,
            image_path,
            csr_flags,
            luid,
        );
        if s1 != STATUS_SUCCESS {
            return Err(s1);
        }
        let s2 = self.base.base_srv_create_process(
            pid,
            parent_pid,
            initial_tid,
            image_path,
            creation_flags,
        );
        if s2 != STATUS_SUCCESS {
            let _ = self.csr.csr_destroy_process(pid);
            return Err(s2);
        }
        let console_id = if (creation_flags & CREATE_NEW_CONSOLE) != 0 {
            Some(self.conhost.create_console(pid, 80, 25, image_path))
        } else {
            None
        };
        Ok(console_id)
    }

    /// Orchestrates a clean Windows session shutdown: first runs `WinSrv`'s
    /// `SrvExitWindowsEx` (`WM_QUERYENDSESSION`/`WM_ENDSESSION`), and if not
    /// vetoed, executes `CsrServer::CsrShutdownProcesses` in strict descending
    /// `0x4FF..=0x000` priority order.
    pub fn shutdown_session(&mut self, caller_luid: Luid, flags: u32) -> SessionShutdownReport {
        let exit_windows = self.win.srv_exit_windows_ex(flags);
        let force = (flags & (EWX_FORCE | EWX_FORCEIFHUNG)) != 0;
        let csr_shutdown = match &exit_windows {
            ExitWindowsOutcome::Completed { .. } => {
                let summary = self
                    .csr
                    .csr_shutdown_processes(caller_luid, flags, force, |_, _| {
                        CsrShutdownResponse::Continue
                    });
                for ev in &summary.events {
                    if matches!(
                        ev.response,
                        CsrShutdownResponse::Continue | CsrShutdownResponse::Killed
                    ) {
                        let _ = self.base.base_srv_exit_process(ev.pid, 0);
                        let _ = self.conhost.detach_process(ev.pid);
                    }
                }
                Some(summary)
            }
            ExitWindowsOutcome::Vetoed { .. } => None,
        };
        SessionShutdownReport {
            exit_windows,
            csr_shutdown,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_csr_server_init_process_thread_lock_user_and_exception_filter() {
        let mut csr = CsrServer::new();
        assert!(!csr.is_initialized());
        assert_eq!(
            csr.csr_server_initialization(CsrInitConfig::default()),
            STATUS_SUCCESS
        );
        assert!(csr.is_initialized());
        assert!(csr.is_api_port_open());
        assert_eq!(csr.api_port_name(), CSR_API_PORT_NAME);
        assert_eq!(csr.static_threads().len(), 2);

        let extra_thread = csr
            .csr_add_static_server_thread(0x9000, ClientId::new(4, 204), 0)
            .expect("add static thread");
        assert_eq!(extra_thread.client_id, ClientId::new(4, 204));
        assert_eq!(csr.static_threads().len(), 3);

        assert_eq!(
            csr.csr_create_process(1000, 4, 1004, "notepad.exe", 0, Luid::SYSTEM),
            STATUS_SUCCESS
        );
        assert_eq!(
            csr.csr_create_thread(ClientId::new(1000, 1008), 0x2004, 0),
            STATUS_SUCCESS
        );

        let locked = csr
            .csr_lock_process_by_client_id(1000)
            .expect("lock process");
        assert_eq!(locked.lock_count, 1);
        assert_eq!(locked.threads, vec![1004, 1008]);
        assert_eq!(csr.csr_unlock_process(1000), STATUS_SUCCESS);

        let user_handle = csr
            .csr_connect_to_user(ClientId::new(1000, 1004))
            .expect("connect to user");
        assert_ne!(user_handle, 0);
        assert!(csr.process(1000).unwrap().connected_to_user);
        assert!(csr.thread(ClientId::new(1000, 1004)).unwrap().connected_to_user);

        let disp = csr.csr_unhandled_exception_filter(
            0xC000_0005,
            0x7FF6_0000_1234,
            1004,
            true,
            "Access violation in CSRSS worker",
        );
        assert_eq!(disp, EXCEPTION_EXECUTE_HANDLER);
        assert_eq!(csr.exception_log().len(), 1);

        assert_eq!(csr.csr_destroy_thread(ClientId::new(1000, 1008)), STATUS_SUCCESS);
        assert_eq!(csr.csr_destroy_process(1000), STATUS_SUCCESS);
        assert!(csr.process(1000).is_none());
    }

    #[test]
    fn test_csr_shutdown_processes_reverse_priority_order_0x4ff_to_0x000() {
        let mut csr = CsrServer::new();
        assert_eq!(
            csr.csr_server_initialization(CsrInitConfig::default()),
            STATUS_SUCCESS
        );

        assert_eq!(
            csr.csr_create_process(100, 4, 104, "system_svc.exe", CSR_PROCESS_SYSTEM, Luid::SYSTEM),
            STATUS_SUCCESS
        );
        assert_eq!(
            csr.csr_create_process(200, 4, 204, "low_prio.exe", 0, Luid::SYSTEM),
            STATUS_SUCCESS
        );
        assert_eq!(
            csr.csr_create_process(300, 4, 304, "default_app.exe", 0, Luid::SYSTEM),
            STATUS_SUCCESS
        );
        assert_eq!(
            csr.csr_create_process(400, 4, 404, "first_out.exe", 0, Luid::SYSTEM),
            STATUS_SUCCESS
        );
        assert_eq!(
            csr.csr_create_process(500, 4, 504, "last_out.exe", 0, Luid::SYSTEM),
            STATUS_SUCCESS
        );

        assert_eq!(csr.set_process_shutdown_parameters(400, 0x4FF, 0), STATUS_SUCCESS);
        assert_eq!(csr.set_process_shutdown_parameters(300, 0x280, 0), STATUS_SUCCESS);
        assert_eq!(csr.set_process_shutdown_parameters(200, 0x100, 0), STATUS_SUCCESS);
        assert_eq!(csr.set_process_shutdown_parameters(500, 0x000, 0), STATUS_SUCCESS);
        assert_eq!(
            csr.set_process_shutdown_parameters(500, 0x500, 0),
            STATUS_INVALID_PARAMETER
        );

        let summary = csr.csr_shutdown_processes(Luid::SYSTEM, EWX_SHUTDOWN, false, |_, _| {
            CsrShutdownResponse::Continue
        });
        assert_eq!(summary.status, STATUS_SUCCESS);
        let non_skipped: Vec<(u32, u32)> = summary
            .events
            .iter()
            .filter(|e| e.response != CsrShutdownResponse::Skipped)
            .map(|e| (e.pid, e.shutdown_level))
            .collect();
        assert_eq!(
            non_skipped,
            vec![(400, 0x4FF), (300, 0x280), (200, 0x100), (500, 0x000)]
        );
        // System process survived while user processes were destroyed.
        assert!(csr.process(100).is_some());
        assert_eq!(csr.process_count(), 1);
    }

    #[test]
    fn test_csr_shutdown_cancellation_and_force_override() {
        let mut csr = CsrServer::new();
        csr.csr_server_initialization(CsrInitConfig::default());
        csr.csr_create_process(201, 4, 205, "stubborn.exe", 0, Luid::SYSTEM);
        csr.set_process_shutdown_parameters(201, 0x400, 0);

        let cancelled = csr.csr_shutdown_processes(Luid::SYSTEM, EWX_LOGOFF, false, |_, _| {
            CsrShutdownResponse::Cancelled
        });
        assert_eq!(cancelled.status, STATUS_CANCELLED);
        assert_eq!(cancelled.cancelled_by_pid, Some(201));
        assert!(csr.process(201).is_some());

        let forced = csr.csr_shutdown_processes(Luid::SYSTEM, EWX_LOGOFF | EWX_FORCE, true, |_, _| {
            CsrShutdownResponse::Cancelled
        });
        assert_eq!(forced.status, STATUS_SUCCESS);
        assert_eq!(forced.events[0].response, CsrShutdownResponse::Killed);
        assert!(csr.process(201).is_none());
    }

    #[test]
    fn test_basesrv_dos_devices_temp_file_and_process_lifecycle() {
        let mut base = BaseSrv::default();
        assert_eq!(base.static_server_data().windows_directory, "C:\\Windows");
        assert_eq!(
            base.static_server_data().windows_system_directory,
            "C:\\Windows\\System32"
        );
        assert_eq!(
            base.static_server_data().named_object_directory,
            "\\Sessions\\1\\BaseNamedObjects"
        );

        assert_eq!(
            base.base_srv_create_process(700, 4, 704, "C:\\Windows\\System32\\cmd.exe", CREATE_NEW_CONSOLE),
            STATUS_SUCCESS
        );
        assert_eq!(base.base_srv_create_thread(ClientId::new(700, 708)), STATUS_SUCCESS);
        assert_eq!(base.base_srv_register_thread(ClientId::new(700, 712), 0x1), STATUS_SUCCESS);
        assert!(base.is_thread_registered(ClientId::new(700, 712)));

        // DefineDosDevice stack push + pop + exact match removal.
        assert_eq!(
            base.base_srv_define_dos_device(0, "Z:", Some("C:\\Mounted")),
            STATUS_SUCCESS
        );
        assert_eq!(base.query_dos_device("z:"), Some("\\??\\C:\\Mounted"));
        assert_eq!(
            base.base_srv_define_dos_device(DDD_RAW_TARGET_PATH, "Z:", Some("\\Device\\Ramdisk0")),
            STATUS_SUCCESS
        );
        assert_eq!(base.query_dos_device("Z:"), Some("\\Device\\Ramdisk0"));
        assert_eq!(
            base.base_srv_define_dos_device(
                DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE | DDD_RAW_TARGET_PATH,
                "Z:",
                Some("\\Device\\Ramdisk0"),
            ),
            STATUS_SUCCESS
        );
        assert_eq!(base.query_dos_device("Z:"), Some("\\??\\C:\\Mounted"));

        let t1 = base.base_srv_get_temp_file();
        let t2 = base.base_srv_get_temp_file();
        assert_eq!(t1, 1);
        assert_eq!(t2, 2);

        assert_eq!(base.base_srv_exit_process(700, 42), STATUS_SUCCESS);
        assert_eq!(base.process(700).unwrap().exit_code, Some(42));
        assert!(!base.process(700).unwrap().active);
    }

    #[test]
    fn test_basesrv_sxs_activation_context_soundsentry_and_appcompat() {
        let mut base = BaseSrv::default();
        let manifest = r#"<assembly manifestVersion="1.0">
            <dependency><dependentAssembly>
                <assemblyIdentity name="Microsoft.Windows.Common-Controls" version="6.0.0.0" />
            </dependentAssembly></dependency>
            <comClass clsid="{11111111-2222-3333-4444-555555555555}" />
        </assembly>"#;

        let ctx = base
            .base_srv_sxs_create_activation_context(SxsActivationContextRequest {
                owner_pid: 800,
                assembly_name: "Contoso.App".to_string(),
                version: "1.2.3.4".to_string(),
                processor_architecture: "amd64".to_string(),
                public_key_token: "6595b64144ccf1df".to_string(),
                manifest_xml: Some(manifest.to_string()),
                dependent_dlls: vec![],
            })
            .expect("create SxS activation context");

        let comctl_path = base
            .resolve_sxs_dll(ctx.handle, "COMCTL32.DLL")
            .expect("comctl32 v6 redirection");
        assert!(comctl_path.contains("WinSxS"));
        assert_eq!(
            ctx.com_classes,
            vec!["{11111111-2222-3333-4444-555555555555}"]
        );

        assert_eq!(
            base.base_srv_sound_sentry_notification(800, 1, 250),
            STATUS_SUCCESS
        );
        assert_eq!(base.sound_sentry_events().len(), 1);
        assert_eq!(base.sound_sentry_events()[0].milliseconds, 250);

        let compat = base.base_srv_check_application_compatibility("D:\\Installer\\setup.exe");
        assert!(compat.matched);
        assert_eq!(compat.compat_layer, "RUNASADMIN");
        assert!(compat.elevation_required);
    }

    #[test]
    fn test_winsrv_init_silent_hard_error_logon_services_and_desktop() {
        let mut win = WinSrv::new();
        assert_eq!(win.user_server_dll_initialization(10, 0), STATUS_SUCCESS);
        assert!(win.is_initialized());
        assert_eq!(win.hard_error_policy(), HardErrorPolicy::SilentNonBlocking);

        // Silent/non-blocking hard error must never stall and must log every call.
        let r1 = win.user_hard_error(
            STATUS_ACCESS_DENIED,
            500,
            504,
            HardErrorResponseOption::AbortRetryIgnore,
            "vibeOS",
            "Missing DLL",
        );
        let r2 = win.user_hard_error(
            STATUS_UNSUCCESSFUL,
            500,
            504,
            HardErrorResponseOption::Ok,
            "vibeOS",
            "Application fault",
        );
        assert_eq!(r1, HardErrorResponse::Ignore);
        assert_eq!(r2, HardErrorResponse::Ok);
        assert_eq!(win.hard_error_log().len(), 2);
        assert!(win.hard_error_log().iter().all(|rec| !rec.blocked));

        // Services and logon process registration rules.
        assert_eq!(win.srv_register_services_process(600), STATUS_SUCCESS);
        assert_eq!(win.srv_register_services_process(604), STATUS_ACCESS_DENIED);
        assert_eq!(win.srv_register_logon_process(620, true), STATUS_SUCCESS);
        assert_eq!(win.srv_register_logon_process(624, true), STATUS_ACCESS_DENIED);

        // Unregistered caller cannot invoke SrvLogon.
        assert_eq!(
            win.srv_logon(999, true, Luid::new(0x2000, 0), 1, "vida"),
            STATUS_ACCESS_DENIED
        );
        assert_eq!(
            win.srv_logon(620, true, Luid::new(0x2000, 0), 1, "vida"),
            STATUS_SUCCESS
        );
        assert_eq!(win.active_logon().unwrap().user_name, "vida");

        let (hdesk, name) = win
            .srv_get_thread_console_desktop(504)
            .expect("default console desktop");
        assert_ne!(hdesk, 0);
        assert_eq!(name, "WinSta0\\Default");
    }

    #[test]
    fn test_winsrv_exit_windows_ex_query_veto_rollback_and_force() {
        let mut win = WinSrv::new();
        win.user_server_dll_initialization(10, 0);

        win.register_shutdown_window(ShutdownWindowClient {
            hwnd: 0x10,
            pid: 1001,
            title: "Editor".to_string(),
            shutdown_level: 0x300,
            veto_query: false,
        });
        win.register_shutdown_window(ShutdownWindowClient {
            hwnd: 0x20,
            pid: 1002,
            title: "UnsavedDoc".to_string(),
            shutdown_level: 0x200,
            veto_query: true,
        });

        let vetoed = win.srv_exit_windows_ex(EWX_SHUTDOWN);
        match vetoed {
            ExitWindowsOutcome::Vetoed {
                vetoing_pid,
                vetoing_hwnd,
                messages,
                ..
            } => {
                assert_eq!(vetoing_pid, 1002);
                assert_eq!(vetoing_hwnd, 0x20);
                // 2 WM_QUERYENDSESSION + 2 rollback WM_ENDSESSION(wparam=0)
                assert_eq!(messages.len(), 4);
                assert_eq!(messages[0].message, WM_QUERYENDSESSION);
                assert_eq!(messages[0].hwnd, 0x10);
                assert_eq!(messages[1].message, WM_QUERYENDSESSION);
                assert!(!messages[1].accepted);
                assert_eq!(messages[2].message, WM_ENDSESSION);
                assert_eq!(messages[2].wparam, 0);
                assert_eq!(messages[3].message, WM_ENDSESSION);
                assert_eq!(messages[3].wparam, 0);
            }
            other => panic!("expected Vetoed, got {other:?}"),
        }

        // Now force shutdown through EWX_FORCE.
        let completed = win.srv_exit_windows_ex(EWX_SHUTDOWN | EWX_FORCE);
        match completed {
            ExitWindowsOutcome::Completed { messages, .. } => {
                assert_eq!(messages.len(), 4);
                assert_eq!(messages[2].message, WM_ENDSESSION);
                assert_eq!(messages[2].wparam, 1);
                assert_eq!(messages[3].message, WM_ENDSESSION);
                assert_eq!(messages[3].wparam, 1);
            }
            other => panic!("expected Completed, got {other:?}"),
        }
    }

    #[test]
    fn test_conhostv2_vt100_ansi_parser_colors_clear_cursor_and_osc_title() {
        let mut con = ConHostV2::new();
        let cid = con.create_console(900, 40, 10, "Initial");

        assert_eq!(
            con.write_output(
                cid,
                "\x1b]0;vibeOS PowerShell\x07\x1b[31mRED\x1b[0m normal\nSecond"
            ),
            STATUS_SUCCESS
        );
        let inst = con.console(cid).unwrap();
        assert_eq!(inst.title, "vibeOS PowerShell");
        assert_eq!(inst.active_buffer().row_text(0), "RED normal");
        assert_eq!(inst.active_buffer().row_text(1), "Second");
        assert_eq!(
            inst.active_buffer().cell(0, 0).unwrap().attr.fg,
            ConsoleColor::Indexed(1)
        );
        assert_eq!(
            inst.active_buffer().cell(4, 0).unwrap().attr.fg,
            ConsoleColor::Default
        );

        // Clear screen (\x1b[2J) and home cursor (\x1b[H), then write RGB text.
        assert_eq!(
            con.write_output(cid, "\x1b[2J\x1b[H\x1b[38;2;12;34;56mOK"),
            STATUS_SUCCESS
        );
        let inst = con.console(cid).unwrap();
        assert_eq!(inst.active_buffer().row_text(0), "OK");
        assert_eq!(inst.active_buffer().row_text(1), "");
        assert_eq!(
            inst.active_buffer().cell(0, 0).unwrap().attr.fg,
            ConsoleColor::Rgb(12, 34, 56)
        );

        // Alternate screen buffer switch (\x1b[?1049h / \x1b[?1049l).
        con.write_output(cid, "\x1b[?1049hALT");
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(0), "ALT");
        con.write_output(cid, "\x1b[?1049l");
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(0), "OK");
    }

    #[test]
    fn test_conhostv2_utf16_input_selection_copy_paste_and_resize_reflow() {
        let mut con = ConHostV2::new();
        let cid = con.create_console(910, 10, 5, "Reflow");

        // Write a 15-char line into a 10-col buffer -> wraps to 2 rows.
        con.write_output(cid, "ABCDEFGHIJKLMNO");
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(0), "ABCDEFGHIJ");
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(1), "KLMNO");

        // Stream copy across wrapped line joins cleanly without artificial newline.
        con.set_selection(
            cid,
            SelectionRegion {
                start_col: 0,
                start_row: 0,
                end_col: 4,
                end_row: 1,
                mode: SelectionMode::Stream,
            },
        );
        assert_eq!(con.copy_selection(cid).unwrap(), "ABCDEFGHIJKLMNO");

        // Rectangular selection extracts column slice.
        con.set_selection(
            cid,
            SelectionRegion {
                start_col: 1,
                start_row: 0,
                end_col: 3,
                end_row: 1,
                mode: SelectionMode::Rectangular,
            },
        );
        assert_eq!(con.copy_selection(cid).unwrap(), "BCD\nLMN");

        // Widen to 20 columns -> wrapped paragraph reflows back into 1 single row!
        assert_eq!(con.resize_console(cid, 20, 5), STATUS_SUCCESS);
        assert_eq!(
            con.console(cid).unwrap().active_buffer().row_text(0),
            "ABCDEFGHIJKLMNO"
        );
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(1), "");

        // Narrow to 5 columns -> reflows into 3 rows of 5 chars.
        assert_eq!(con.resize_console(cid, 5, 5), STATUS_SUCCESS);
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(0), "ABCDE");
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(1), "FGHIJ");
        assert_eq!(con.console(cid).unwrap().active_buffer().row_text(2), "KLMNO");

        // Paste UTF-16 text including a non-BMP emoji (surrogate pair = 2 UTF-16 units).
        let pushed = con.paste_text(cid, "Hi\u{1F680}").unwrap();
        assert_eq!(pushed, 4);

        let records = con.read_input_records(cid, 10).unwrap();
        // 2 WindowBufferSizeEvent records from resizes + 4 UTF-16 KeyEvent records.
        assert_eq!(records.len(), 6);
        assert!(matches!(
            records[0],
            InputRecord::WindowBufferSizeEvent { cols: 20, rows: 5 }
        ));
        assert!(matches!(
            records[1],
            InputRecord::WindowBufferSizeEvent { cols: 5, rows: 5 }
        ));
        if let InputRecord::KeyEvent(k) = records[4] {
            assert_eq!(k.unicode_char, 0xD83D);
        } else {
            panic!("expected high surrogate KeyEvent");
        }
        if let InputRecord::KeyEvent(k) = records[5] {
            assert_eq!(k.unicode_char, 0xDE80);
        } else {
            panic!("expected low surrogate KeyEvent");
        }
    }

    #[test]
    fn test_csrss_subsystem_host_end_to_end_lpc_and_shutdown() {
        let mut host = CsrssSubsystemHost::boot_default();

        // Spawn a console app and a GUI app.
        let con_id = host
            .spawn_win32_process(
                2000,
                4,
                2004,
                "C:\\Windows\\System32\\cmd.exe",
                CREATE_NEW_CONSOLE,
                Luid::SYSTEM,
            )
            .expect("spawn cmd")
            .expect("console allocated");
        assert_eq!(
            host.spawn_win32_process(
                3000,
                4,
                3004,
                "C:\\Windows\\explorer.exe",
                0,
                Luid::SYSTEM,
            )
            .expect("spawn explorer"),
            None
        );

        // Dispatch LPC calls across all 4 server DLL indices over \Windows\ApiPort.
        let mut connect_req =
            CsrApiRequest::new(ClientId::new(2000, 2004), CsrApiNumber::new(CSRSRV_SERVERDLL_INDEX, CSRP_CLIENT_CONNECT));
        connect_req.numeric_args.push(0);
        assert_eq!(host.dispatch_lpc_request(&connect_req).status, STATUS_SUCCESS);

        let temp_req = CsrApiRequest::new(
            ClientId::new(2000, 2004),
            CsrApiNumber::new(BASESRV_SERVERDLL_INDEX, BASEP_GET_TEMP_FILE),
        );
        let temp_reply = host.dispatch_lpc_request(&temp_req);
        assert_eq!(temp_reply.status, STATUS_SUCCESS);
        assert_eq!(temp_reply.return_value, 1);

        let mut write_req = CsrApiRequest::new(
            ClientId::new(2000, 2004),
            CsrApiNumber::new(CONSRV_SERVERDLL_INDEX, CONP_WRITE_CONSOLE),
        );
        write_req.text_args.push("\x1b[32mREADY\x1b[0m".to_string());
        assert_eq!(host.dispatch_lpc_request(&write_req).status, STATUS_SUCCESS);
        assert_eq!(
            host.conhost.console(con_id).unwrap().active_buffer().row_text(0),
            "READY"
        );

        let desk_req = CsrApiRequest::new(
            ClientId::new(3000, 3004),
            CsrApiNumber::new(USERSRV_SERVERDLL_INDEX, USERP_GET_THREAD_CONSOLE_DESKTOP),
        );
        let desk_reply = host.dispatch_lpc_request(&desk_req);
        assert_eq!(desk_reply.status, STATUS_SUCCESS);
        assert_eq!(desk_reply.text_result.as_deref(), Some("WinSta0\\Default"));

        // Register GUI window and shutdown priorities, then run clean session shutdown.
        host.csr.set_process_shutdown_parameters(2000, 0x350, 0);
        host.csr.set_process_shutdown_parameters(3000, 0x100, 0);
        host.win.register_shutdown_window(ShutdownWindowClient {
            hwnd: 0x300,
            pid: 3000,
            title: "Explorer".to_string(),
            shutdown_level: 0x100,
            veto_query: false,
        });

        let report = host.shutdown_session(Luid::SYSTEM, EWX_SHUTDOWN);
        assert!(matches!(
            report.exit_windows,
            ExitWindowsOutcome::Completed { .. }
        ));
        let csr_summary = report.csr_shutdown.expect("csr shutdown executed");
        assert_eq!(csr_summary.status, STATUS_SUCCESS);
        let pids: Vec<u32> = csr_summary.events.iter().map(|e| e.pid).collect();
        assert_eq!(pids, vec![2000, 3000]);
        assert_eq!(host.conhost.console_count(), 0);
    }
}
