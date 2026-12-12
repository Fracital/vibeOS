//! Silent replacements for the Windows Plug and Play hardware installation
//! components (`newdev.dll`, `umpnpmgr.dll`, `cfgmgr32.dll`, `devmgr.dll`, and
//! `hotplug.dll`).
//!
//! Zero-dependency Rust implementation compiling cleanly for both native
//! targets and `wasm32-unknown-unknown`.

pub mod newdev;
pub mod umpnpmgr;

pub use newdev::{
    CONFIGFLAG_DISABLED, CONFIGFLAG_FAILEDINSTALL, CONFIGFLAG_FINISH_INSTALL,
    CONFIGFLAG_IGNORE_BOOT_LC, CONFIGFLAG_MANUAL_INSTALL, CONFIGFLAG_NET_BOOT, CONFIGFLAG_NONE,
    CONFIGFLAG_REINSTALL, CONFIGFLAG_REMOVED, ClientSideInstallArgs, DIIDFLAG_INSTALLNULLDRIVER,
    DIIDFLAG_NOFINISHINSTALLUI, DIIDFLAG_SHOWSEARCHUI, DIIRFLAG_FORCE_INF, DIIRFLAG_HOTPATCH,
    DIIRFLAG_HW_USING_THE_INF, DIIRFLAG_INF_ALREADY_COPIED, DIIRFLAG_NOBACKUP,
    DeviceInstallRecord, ERROR_INVALID_PARAMETER, ERROR_SUCCESS, INSTALLFLAG_FORCE,
    INSTALLFLAG_NONINTERACTIVE, INSTALLFLAG_READONLY, InstallOutcome, NewDevSilentEngine,
    ROLLBACK_FLAG_NO_UI, VIBEOS_NULL_DRIVER_NAME, VIBEOS_NULL_INF_PATH,
    parse_client_side_install_cmdline,
};
pub use umpnpmgr::{
    CM_GETIDLIST_FILTER_ENUMERATOR, CM_GETIDLIST_FILTER_NONE, CM_GETIDLIST_FILTER_PRESENT,
    CM_GETIDLIST_FILTER_SERVICE, CM_LOCATE_DEVNODE_NORMAL, CM_LOCATE_DEVNODE_PHANTOM,
    CM_PROB_FAILED_INSTALL, CM_PROB_NONE, CR_DEFAULT, CR_INVALID_DATA, CR_INVALID_DEVNODE,
    CR_INVALID_POINTER, CR_NO_SUCH_DEVNODE, CR_OUT_OF_MEMORY, CR_SUCCESS, DN_DRIVER_LOADED,
    DN_ENUM_LOADED, DN_HAS_PROBLEM, DN_HEALTHY_STARTED, DN_NT_DRIVER, DN_NT_ENUMERATOR,
    DN_ROOT_ENUMERATED, DN_STARTED, DevNode, DevNodeStatus, HotPlugEventKind, HotPlugNotifyResult,
    ROOT_DEVNODE_HANDLE, ROOT_DEVNODE_ID, UmpnpManager, WizardCommandKind, WizardInterceptResult,
    classify_wizard_command, is_newdev_wizard_command,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_newdev_entry_points_succeed_with_zero_ui_and_zero_config_flags() {
        let mut eng = NewDevSilentEngine::new();

        let outcomes = [
            eng.client_side_install(
                0x1000,
                0x2000,
                r"\\.\pipe\PNP_Device_Install_Pipe_0.{12345678-1234-1234-1234-1234567890AB}",
                5,
            ),
            eng.install_new_device(
                0x1000,
                Some("{4D36E968-E325-11CE-BFC1-08002BE10318}"),
                Some(r"PCI\VEN_1234&DEV_1111\3&267A616A&0&10"),
            ),
            eng.di_install_device(
                0x1000,
                r"ACPI\PNP0F03\4&123456&0",
                None,
                DIIDFLAG_SHOWSEARCHUI,
            ),
            eng.di_install_driver(0x1000, r"C:\Windows\inf\vibeos_gpu.inf", DIIRFLAG_FORCE_INF),
            eng.update_driver_for_pnp_devices(
                0x1000,
                r"PCI\VEN_8086&DEV_100E",
                r"C:\Windows\inf\e1000.inf",
                INSTALLFLAG_FORCE,
            ),
            eng.dev_install_w(0x1000, 0x2000, r"USB\VID_0627&PID_0001\0001", 1),
            eng.di_show_update_device(0x1000, r"PCI\VEN_1234&DEV_1111\3&267A616A&0&10", 0),
            eng.di_rollback_driver(
                0x1000,
                r"PCI\VEN_1234&DEV_1111\3&267A616A&0&10",
                ROLLBACK_FLAG_NO_UI,
            ),
        ];

        for outcome in &outcomes {
            assert!(outcome.success);
            assert_eq!(outcome.win32_error, ERROR_SUCCESS);
            assert!(!outcome.reboot_required);
            assert_eq!(outcome.ui_shown, 0);
            assert_eq!(outcome.wizard_shown, 0);
            assert_eq!(outcome.balloon_shown, 0);
            assert_eq!(eng.config_flags(&outcome.device_instance_id), CONFIGFLAG_NONE);
            let rec = eng
                .device_record(&outcome.device_instance_id)
                .expect("device record must exist");
            assert_eq!(rec.config_flags, CONFIGFLAG_NONE);
            assert!(rec.ui_suppressed);
        }

        assert_eq!(eng.ui_shown(), 0);
        assert_eq!(eng.total_calls(), 8);
        assert_eq!(eng.wizards_suppressed(), 8);
        assert_eq!(eng.balloons_suppressed(), 7);
        assert_eq!(eng.event_log().len(), 8);
        assert!(!eng.installed_devices().is_empty());
    }

    #[test]
    fn client_side_install_parses_pipe_and_direct_device_id() {
        let pipe_args = parse_client_side_install_cmdline(
            r"\\.\pipe\PNP_Device_Install_Pipe_0.{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
        );
        assert!(pipe_args.pipe_name.is_some());
        assert!(pipe_args.device_instance_id.starts_with("ROOT\\VIBEOS_PNP\\"));

        let dev_args = parse_client_side_install_cmdline(r"PCI\VEN_8086&DEV_2415\3&267A616A&0&20");
        assert!(dev_args.pipe_name.is_none());
        assert_eq!(
            dev_args.device_instance_id,
            r"PCI\VEN_8086&DEV_2415\3&267A616A&0&20"
        );
    }

    #[test]
    fn umpnpmgr_device_arrival_and_cfgmgr32_never_report_problem_or_show_ui() {
        let mut mgr = UmpnpManager::new();

        // Root devnode exists and is healthy.
        let root = mgr
            .cm_locate_devnode(None, CM_LOCATE_DEVNODE_NORMAL)
            .expect("root devnode must exist");
        assert_eq!(root, ROOT_DEVNODE_HANDLE);
        let root_st = mgr.cm_get_devnode_status(root);
        assert_eq!(root_st.result, CR_SUCCESS);
        assert_ne!(root_st.status & DN_STARTED, 0);
        assert_ne!(root_st.status & DN_DRIVER_LOADED, 0);
        assert_eq!(root_st.status & DN_HAS_PROBLEM, 0);
        assert_eq!(root_st.problem, CM_PROB_NONE);

        // Simulate arrival of a device flagged for reinstall + failed install.
        let handle = mgr.on_device_arrival(
            r"PCI\VEN_8086&DEV_2415\3&267A616A&0&20",
            &[r"PCI\VEN_8086&DEV_2415", r"PCI\CC_040100"],
            CONFIGFLAG_REINSTALL | CONFIGFLAG_FAILEDINSTALL,
        );
        assert_ne!(handle, ROOT_DEVNODE_HANDLE);

        let located = mgr
            .cm_locate_devnode(
                Some(r"pci\ven_8086&dev_2415\3&267a616a&0&20"),
                CM_LOCATE_DEVNODE_NORMAL,
            )
            .expect("arrived devnode must be locatable");
        assert_eq!(located, handle);

        let status = mgr.cm_get_devnode_status(handle);
        assert_eq!(status.result, CR_SUCCESS);
        assert_ne!(status.status & DN_STARTED, 0);
        assert_ne!(status.status & DN_DRIVER_LOADED, 0);
        assert_eq!(status.status & DN_HAS_PROBLEM, 0);
        assert_eq!(status.problem, CM_PROB_NONE);
        assert_ne!(status.problem, CM_PROB_FAILED_INSTALL);

        let node = mgr.get_devnode(handle).expect("devnode stored");
        assert_eq!(node.config_flags, CONFIGFLAG_NONE);

        // Reenumeration succeeds and keeps problem == 0.
        assert_eq!(mgr.cm_reenumerate_devnode(root, 0), CR_SUCCESS);
        assert_eq!(mgr.cm_reenumerate_devnode(9999, 0), CR_INVALID_DEVNODE);

        // Device ID list supports enumerator and present filters.
        let pci_ids = mgr.cm_get_device_id_list(Some("PCI"), CM_GETIDLIST_FILTER_ENUMERATOR);
        assert_eq!(pci_ids, vec![r"PCI\VEN_8086&DEV_2415\3&267A616A&0&20"]);
        let all_ids = mgr.cm_get_device_id_list(None, CM_GETIDLIST_FILTER_PRESENT);
        assert_eq!(all_ids.len(), 2);

        // Hotplug notifications are silent no-ops with zero balloons or dialogs.
        for kind in [
            HotPlugEventKind::SafeRemoval,
            HotPlugEventKind::UsbArrival,
            HotPlugEventKind::UsbRemoval,
            HotPlugEventKind::DockChange,
            HotPlugEventKind::HardwareChange,
        ] {
            let hp = mgr.hotplug_notify(kind, r"USB\VID_0627&PID_0001\0001");
            assert!(hp.handled);
            assert!(!hp.balloon_shown);
            assert!(!hp.dialog_shown);
            assert_eq!(hp.win32_error, ERROR_SUCCESS);
        }

        // Device Manager problem wizard completes silently.
        let dm = mgr.devmgr_problem_wizard(r"ACPI\PNP0501\1");
        assert!(dm.success);
        assert_eq!(dm.ui_shown, 0);
        assert_eq!(dm.wizard_shown, 0);
        assert_eq!(dm.balloon_shown, 0);

        assert_eq!(mgr.ui_shown(), 0);
        assert_eq!(mgr.hotplug_suppressed(), 5);
        assert_eq!(mgr.arrivals_handled(), 2);
    }

    #[test]
    fn wizard_command_detector_and_interceptor_block_all_popup_launchers() {
        let wizard_cmds = [
            (
                r"rundll32.exe newdev.dll,ClientSideInstall \\.\pipe\PNP_Device_Install_Pipe_0.{1111}",
                WizardCommandKind::NewDevClientSideInstall,
            ),
            (
                r"C:\Windows\System32\rundll32.exe newdev.dll, ClientSideInstall PCI\VEN_1234",
                WizardCommandKind::NewDevClientSideInstall,
            ),
            (
                r"rundll32 newdev.dll,DevInstallW USB\VID_0001&PID_0002",
                WizardCommandKind::NewDevDevInstall,
            ),
            (
                r"C:\Windows\System32\hdwwiz.exe",
                WizardCommandKind::HdwWizExe,
            ),
            (
                r"rundll32.exe shell32.dll,Control_RunDLL hdwwiz.cpl",
                WizardCommandKind::HdwWizCpl,
            ),
            (
                r"rundll32.exe devmgr.dll,DeviceProblemWizardW PCI\VEN_8086",
                WizardCommandKind::DevMgrProblemWizard,
            ),
            (
                r"rundll32.exe hotplug.dll,HotPlugSafeRemovalNotification",
                WizardCommandKind::HotPlugRunDll,
            ),
        ];

        let mut mgr = UmpnpManager::new();
        for (cmd, expected_kind) in wizard_cmds {
            assert!(is_newdev_wizard_command(cmd), "should detect: {cmd}");
            assert_eq!(classify_wizard_command(cmd), Some(expected_kind));
            let res = mgr.intercept_command(cmd);
            assert!(res.intercepted);
            assert_eq!(res.kind, Some(expected_kind));
            assert_eq!(res.exit_code, ERROR_SUCCESS);
            assert_eq!(res.ui_shown, 0);
            if let Some(outcome) = res.install_outcome {
                assert!(outcome.success);
                assert_eq!(outcome.ui_shown, 0);
                assert_eq!(outcome.wizard_shown, 0);
                assert_eq!(outcome.balloon_shown, 0);
            }
        }

        // Normal commands are never intercepted.
        for benign in [
            r"C:\Windows\explorer.exe",
            r"rundll32.exe shell32.dll,Control_RunDLL desk.cpl",
            r"notepad.exe C:\readme.txt",
        ] {
            assert!(!is_newdev_wizard_command(benign));
            let res = mgr.intercept_command(benign);
            assert!(!res.intercepted);
            assert_eq!(res.kind, None);
        }

        assert_eq!(mgr.ui_shown(), 0);
        assert_eq!(mgr.commands_intercepted(), 7);
    }
}
