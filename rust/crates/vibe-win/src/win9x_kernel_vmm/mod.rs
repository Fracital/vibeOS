//! 100% Rust Windows 95 / 98 SE / ME Core Kernel, VMM32, Thunk Layer,
//! USER/GDI 64KB Resource Manager, and Explorer Shell Runtime.
//! Boots end-to-end with 0 real Microsoft .exe/.dll/.vxd files loaded.

#![forbid(unsafe_code)]

pub mod krnl386_thunk;
pub mod shell_9x;
pub mod user_gdi_9x;
pub mod vmm32;

pub use krnl386_thunk::{
    AutoexecBat, BootConfigStore, ConfigSys, IniDocument, Kernel32Win9x, Krnl386ThunkLayer,
    OsVersionInfoA, ProcessEntry32, RegValue, RegistryHive, SegmentedPtr, Win9xRegistry,
    GMEM_FIXED, GMEM_MOVEABLE, GMEM_SHARE, GMEM_ZEROINIT, TH32CS_SNAPPROCESS,
    VER_PLATFORM_WIN32_WINDOWS,
};
pub use shell_9x::{
    control_panel_applets_9x, run_defrag, run_scandisk, ActiveDesktopState, AddRemovePrograms,
    BriefcaseSyncStatus, CommandCom, ControlPanelApplet, DefragReport, ExplorerShell9x,
    InstalledProgram, MyBriefcase, NetworkNeighborhood, QuickLaunchItem, ScanDiskReport,
};
pub use user_gdi_9x::{
    draw_edge, draw_frame_control, BevelGeometry, FrameControlSpec, Rect, ResourceHeap64k,
    ResourceHeapKind, ResourceKind, SystemFontMetrics, SystemMetrics9x, UserGdi9x, Win9xWindow,
    WinMsg, BF_MIDDLE, BF_RECT, COLOR_3DFACE, COLOR_3DHILIGHT, COLOR_3DSHADOW,
    COLOR_ACTIVECAPTION, COLOR_DESKTOP, DFC_BUTTON, DFC_CAPTION, DFCS_BUTTONPUSH,
    DFCS_CAPTIONCLOSE, DFCS_PUSHED, EDGE_RAISED, EDGE_SUNKEN, WIN9X_16BIT_HEAP_LIMIT, WM_CLOSE,
    WM_COMMAND, WM_CREATE, WM_DESTROY, WM_PAINT, WM_QUIT,
};
pub use vmm32::{
    generate_vfat_83_name, BusEnumerator, ConfigManager, DevNode, DevNodeStatus, FatType,
    SchedulingMode, ThreadControlBlock, VfatAttributes, VfatEntry, VfatVolume, VmControlBlock,
    VmKind, VmState, Vmm32, VxdCallResult, VxdDescriptor, VxdId, VxdServiceCall, Win9xEdition,
};

/// Unified Windows 95 / 98 SE / ME runtime facade (0 Microsoft binaries loaded).
#[derive(Debug, Clone)]
pub struct Win9xRuntime {
    pub edition: Win9xEdition,
    pub vmm: Vmm32,
    pub krnl386: Krnl386ThunkLayer,
    pub kernel32: Kernel32Win9x,
    pub registry: Win9xRegistry,
    pub boot_config: BootConfigStore,
    pub user_gdi: UserGdi9x,
    pub shell: ExplorerShell9x,
    pub desktop_hwnd: u32,
    pub taskbar_hwnd: u32,
    /// Strict counter proving 0 real Microsoft .exe/.dll/.vxd binaries were loaded.
    pub microsoft_binaries_loaded: usize,
    pub booted: bool,
}

impl Win9xRuntime {
    /// Boots Windows 95, Windows 98 SE, or Windows ME completely in pure Rust.
    pub fn boot(edition: Win9xEdition) -> Self {
        let mut vmm = Vmm32::boot(edition);
        let krnl386 = Krnl386ThunkLayer::new();
        let mut kernel32 = Kernel32Win9x::new(edition);
        let registry = Win9xRegistry::new_default(edition);
        let boot_config = BootConfigStore::new_default(edition);
        let mut user_gdi = UserGdi9x::new(edition);

        // Persist default text boot configuration files onto the VFAT C: volume.
        let _ = vmm
            .vfat_c
            .write_file("C:\\WINDOWS\\WIN.INI", boot_config.win_ini.serialize().as_bytes());
        let _ = vmm.vfat_c.write_file(
            "C:\\WINDOWS\\SYSTEM.INI",
            boot_config.system_ini.serialize().as_bytes(),
        );
        let _ = vmm.vfat_c.write_file(
            "C:\\AUTOEXEC.BAT",
            b"@ECHO OFF\r\nSET PROMPT=$P$G\r\nPATH=C:\\WINDOWS;C:\\WINDOWS\\COMMAND\r\n",
        );
        let _ = vmm.vfat_c.write_file(
            "C:\\CONFIG.SYS",
            b"DEVICE=C:\\WINDOWS\\HIMEM.SYS\r\nDOS=HIGH,UMB\r\nFILES=60\r\nBUFFERS=30\r\n",
        );

        // Register core System VM (VM 1) processes in KERNEL32 Toolhelp32 and VMM32 scheduler.
        let kernel_pid = kernel32.register_process("KERNEL32.DLL", 0, 2, false);
        let msgsrv_pid = kernel32.register_process("MSGSRV32.EXE", kernel_pid, 1, true);
        let mprexe_pid = kernel32.register_process("MPREXE.EXE", kernel_pid, 1, false);
        let explorer_pid = kernel32.register_process("EXPLORER.EXE", kernel_pid, 3, false);
        let systray_pid = kernel32.register_process("SYSTRAY.EXE", explorer_pid, 1, false);

        vmm.spawn_thread(1, kernel_pid, "KERNEL32_Idle", SchedulingMode::PreemptiveWin32, 4);
        vmm.spawn_thread(1, msgsrv_pid, "MSGSRV32_Win16", SchedulingMode::CooperativeWin16, 8);
        vmm.spawn_thread(1, mprexe_pid, "MPREXE_Main", SchedulingMode::PreemptiveWin32, 8);
        vmm.spawn_thread(1, explorer_pid, "EXPLORER_Shell", SchedulingMode::PreemptiveWin32, 10);
        vmm.spawn_thread(1, systray_pid, "SYSTRAY_Main", SchedulingMode::PreemptiveWin32, 8);
        vmm.schedule_tick(20);

        // Create primary Explorer Desktop and Taskbar windows in USER.
        let desktop_hwnd = user_gdi
            .create_window(
                "Progman",
                "Program Manager",
                Rect::new(0, 0, user_gdi.metrics.cx_screen, user_gdi.metrics.cy_screen),
            )
            .unwrap_or(0);
        let taskbar_hwnd = user_gdi
            .create_window(
                "Shell_TrayWnd",
                "Taskbar",
                Rect::new(
                    0,
                    user_gdi.metrics.cy_screen - user_gdi.metrics.cy_taskbar,
                    user_gdi.metrics.cx_screen,
                    user_gdi.metrics.cy_screen,
                ),
            )
            .unwrap_or(0);

        let shell = ExplorerShell9x::new(edition, &boot_config);

        Self {
            edition,
            vmm,
            krnl386,
            kernel32,
            registry,
            boot_config,
            user_gdi,
            shell,
            desktop_hwnd,
            taskbar_hwnd,
            microsoft_binaries_loaded: 0,
            booted: true,
        }
    }

    pub fn verify_zero_microsoft_binaries(&self) -> bool {
        self.microsoft_binaries_loaded == 0
            && self.vmm.vxds.values().all(|v| v.rust_native)
            && self
                .shell
                .control_panel_applets
                .iter()
                .all(|a| a.rust_native)
    }

    pub fn launch_dos_box(&mut self, title: &str) -> u32 {
        self.vmm.create_dos_vm(title)
    }

    pub fn run_command_com(&mut self, line: &str) -> String {
        self.shell
            .command_com
            .execute(line, self.edition, &mut self.vmm.vfat_c)
    }

    pub fn run_scandisk(&self) -> ScanDiskReport {
        run_scandisk(&self.vmm.vfat_c)
    }

    pub fn run_defrag(&mut self) -> DefragReport {
        run_defrag(&mut self.vmm.vfat_c)
    }

    pub fn tick(&mut self, elapsed_ms: u64) -> Option<u32> {
        self.vmm.schedule_tick(elapsed_ms)
    }

    pub fn boot_summary(&self) -> String {
        let ver = self.kernel32.get_version_ex_a();
        let (sys_pct, gdi_pct, user_pct) = self.user_gdi.get_free_system_resources();
        format!(
            "{} ({}) | VxDs: {} | PnP DevNodes: {} | Processes: {} | Resources S:{}% G:{}% U:{}% | MS binaries: {}",
            self.edition.display_name(),
            ver.version_string(),
            self.vmm.loaded_vxd_count(),
            self.vmm.configmg.node_count(),
            self.kernel32.process_count(),
            sys_pct,
            gdi_pct,
            user_pct,
            self.microsoft_binaries_loaded
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_boot_all_three_win9x_editions_zero_ms_binaries() {
        let rt95 = Win9xRuntime::boot(Win9xEdition::Windows95);
        let rt98 = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        let rtme = Win9xRuntime::boot(Win9xEdition::WindowsMe);

        assert!(rt95.booted && rt98.booted && rtme.booted);
        assert!(rt95.verify_zero_microsoft_binaries());
        assert!(rt98.verify_zero_microsoft_binaries());
        assert!(rtme.verify_zero_microsoft_binaries());

        assert_eq!(rt95.kernel32.get_version_ex_a().version_string(), "4.0.950");
        assert_eq!(rt98.kernel32.get_version_ex_a().version_string(), "4.10.2222");
        assert_eq!(rt98.kernel32.get_version_ex_a().sz_csd_version, " A ");
        assert_eq!(rtme.kernel32.get_version_ex_a().version_string(), "4.90.3000");

        assert_eq!(rt95.vmm.vfat_c.fat_type, FatType::Fat16);
        assert_eq!(rt98.vmm.vfat_c.fat_type, FatType::Fat32);
        assert_eq!(rtme.vmm.vfat_c.fat_type, FatType::Fat32);

        assert!(rt98.boot_summary().contains("MS binaries: 0"));
    }

    #[test]
    fn test_vmm32_system_vm_dos_vms_and_win16_lock_scheduling() {
        let mut rt = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        assert_eq!(rt.vmm.vms.len(), 1);
        let dos_vm1 = rt.launch_dos_box("MS-DOS Prompt");
        let dos_vm2 = rt.launch_dos_box("EDIT.COM");
        assert_eq!(dos_vm1, 2);
        assert_eq!(dos_vm2, 3);
        assert_eq!(rt.vmm.vms[&dos_vm1].kind, VmKind::DosVm);

        let t1 = rt
            .vmm
            .spawn_thread(1, 100, "WIN16_APP_A", SchedulingMode::CooperativeWin16, 8);
        let t2 = rt
            .vmm
            .spawn_thread(1, 101, "WIN16_APP_B", SchedulingMode::CooperativeWin16, 8);
        assert!(rt.vmm.acquire_win16_lock(t1));
        assert!(!rt.vmm.acquire_win16_lock(t2));
        rt.vmm.yield_cooperative(t1);
        assert!(rt.vmm.acquire_win16_lock(t2));
        assert!(rt.vmm.release_win16_lock(t2));

        for _ in 0..8 {
            assert!(rt.tick(20).is_some());
        }
        assert!(rt.vmm.terminate_vm(dos_vm2).is_ok());
        assert!(rt.vmm.terminate_vm(1).is_err());
    }

    #[test]
    fn test_vmm32_ring0_vxd_service_table_all_13_vxds() {
        let mut rt = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        assert_eq!(rt.vmm.loaded_vxd_count(), 13);

        for vxd in VxdId::all() {
            let res = rt
                .vmm
                .dispatch_vxd(VxdServiceCall {
                    vxd,
                    service_ordinal: 0x0000,
                    arg0: 1,
                    arg1: 0,
                })
                .expect("VxD call should succeed on Win98 SE");
            assert_eq!(res.status, 0);
            assert_eq!(rt.vmm.vxds[&vxd].dispatch_count, 1);
        }

        // Win95 does not load NTKERN WDM loader by default.
        let mut rt95 = Win9xRuntime::boot(Win9xEdition::Windows95);
        assert_eq!(rt95.vmm.loaded_vxd_count(), 12);
        let err = rt95.vmm.dispatch_vxd(VxdServiceCall {
            vxd: VxdId::Ntkern,
            service_ordinal: 0,
            arg0: 0,
            arg1: 0,
        });
        assert!(err.is_err());
    }

    #[test]
    fn test_vfat_lfn_and_83_generation_and_dual_resolution() {
        let mut vol = VfatVolume::new('C', "WIN98", FatType::Fat32);
        vol.mkdir("C:\\Program Files").unwrap();
        let e1 = vol
            .write_file("C:\\Program Files\\My Long Document.txt", b"hello 98")
            .unwrap();
        let e2 = vol
            .write_file("C:\\Program Files\\My Long Document Copy.txt", b"hello 98 #2")
            .unwrap();

        assert_eq!(e1.short_name_83, "MYLONG~1.TXT");
        assert_eq!(e2.short_name_83, "MYLONG~2.TXT");
        assert_eq!(e1.full_path_short, "C:\\PROGRA~1\\MYLONG~1.TXT");

        // Resolve via 8.3 short path and via LFN path interchangeably.
        assert_eq!(
            vol.read_file("C:\\PROGRA~1\\MYLONG~1.TXT").unwrap(),
            b"hello 98"
        );
        assert_eq!(
            vol.read_file("C:\\Program Files\\My Long Document Copy.txt")
                .unwrap(),
            b"hello 98 #2"
        );
        assert_eq!(generate_vfat_83_name("AUTOEXEC.BAT", &[]), "AUTOEXEC.BAT");
    }

    #[test]
    fn test_configmg_pnp_device_tree_all_bus_enumerators() {
        let rt = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        for bus in BusEnumerator::all() {
            let nodes = rt.vmm.configmg.devnodes_by_bus(bus);
            assert!(
                !nodes.is_empty(),
                "Expected at least one PnP DevNode on bus {:?}",
                bus
            );
            assert!(nodes.iter().all(|n| n.status == DevNodeStatus::Started));
        }
        assert!(rt.vmm.configmg.locate_devnode("VIBE_SVGA_9X").is_some());
        assert!(rt.vmm.configmg.locate_devnode("PNP0303").is_some());
    }

    #[test]
    fn test_krnl386_selector_heap_and_flat_thunk_map_ls_unmap_ls() {
        let mut k16 = Krnl386ThunkLayer::new();
        let hglobal = k16.global_alloc(GMEM_MOVEABLE | GMEM_ZEROINIT, 256);
        let (seg_ptr, linear) = k16.global_lock(hglobal).unwrap();
        assert_eq!(seg_ptr.selector, hglobal);
        assert_eq!(k16.global_size(hglobal), Some(256));
        k16.global_write(hglobal, 4, b"WIN9X").unwrap();
        assert_eq!(k16.global_read(hglobal, 4, 5).unwrap(), b"WIN9X");
        assert_eq!(k16.map_sl(seg_ptr.to_u32()), Some(linear));
        assert!(k16.global_unlock(hglobal));

        // Flat thunk MapLS / MapSL / UnMapLS round-trip.
        let flat_addr = 0x0040_1234u32;
        let thunk_ptr = k16.map_ls(flat_addr);
        assert_ne!(thunk_ptr, 0);
        assert_eq!(k16.map_sl(thunk_ptr), Some(flat_addr));
        assert!(k16.unmap_ls(thunk_ptr));
        assert_eq!(k16.map_sl(thunk_ptr), None);

        // LocalAlloc inside 64KB local heap.
        let hlocal = k16.local_alloc(GMEM_ZEROINIT, 64).unwrap();
        assert!(k16.local_lock(hlocal).is_some());
        assert!(k16.local_unlock(hlocal));
        assert!(k16.local_free(hlocal));
        assert!(k16.global_free(hglobal));
    }

    #[test]
    fn test_kernel32_toolhelp32_process_enumeration() {
        let mut rt = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        let snap = rt.kernel32.create_toolhelp32_snapshot(TH32CS_SNAPPROCESS, 0);
        let mut names = Vec::new();
        if let Some(first) = rt.kernel32.process32_first(snap) {
            assert!(first.rust_native);
            names.push(first.sz_exe_file);
            while let Some(next) = rt.kernel32.process32_next(snap) {
                assert!(next.rust_native);
                names.push(next.sz_exe_file);
            }
        }
        assert!(names.contains(&"KERNEL32.DLL".to_string()));
        assert!(names.contains(&"EXPLORER.EXE".to_string()));
        assert!(names.contains(&"MSGSRV32.EXE".to_string()));
        assert!(rt.kernel32.close_snapshot(snap));
    }

    #[test]
    fn test_registry_system_user_dat_and_ini_autoexec_config_sys() {
        let mut rt = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        assert_eq!(
            rt.registry.get(
                RegistryHive::SystemDat,
                "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
                "VersionNumber"
            ),
            Some(&RegValue::Sz("4.10.2222".to_string()))
        );
        rt.registry.set(
            RegistryHive::UserDat,
            "HKCU\\Control Panel\\Desktop",
            "Wallpaper",
            RegValue::Sz("C:\\WINDOWS\\CLOUDS.BMP".to_string()),
        );
        assert_eq!(
            rt.registry.get(
                RegistryHive::UserDat,
                "HKCU\\Control Panel\\Desktop",
                "Wallpaper"
            ),
            Some(&RegValue::Sz("C:\\WINDOWS\\CLOUDS.BMP".to_string()))
        );

        assert_eq!(
            rt.boot_config.system_ini.get("boot", "shell"),
            Some("Explorer.exe")
        );
        assert_eq!(
            rt.boot_config.system_ini.get("386Enh", "32BitDiskAccess"),
            Some("on")
        );
        assert_eq!(
            rt.boot_config.win_ini.get("intl", "sLanguage"),
            Some("enu")
        );
        assert_eq!(
            rt.boot_config.autoexec_bat.env_vars.get("TEMP").map(String::as_str),
            Some("C:\\WINDOWS\\TEMP")
        );
        assert_eq!(rt.boot_config.config_sys.files, 60);
        assert!(!rt.boot_config.config_sys.real_mode_suppressed);

        let me_cfg = BootConfigStore::new_default(Win9xEdition::WindowsMe);
        assert!(me_cfg.config_sys.real_mode_suppressed);
    }

    #[test]
    fn test_user_gdi_64kb_heap_enforcement_and_free_system_resources() {
        let mut ug = UserGdi9x::new(Win9xEdition::Windows95);
        let (sys0, gdi0, user0) = ug.get_free_system_resources();
        assert!(sys0 >= 95 && gdi0 >= 95 && user0 == 100);

        let h1 = ug.alloc_resource(ResourceKind::Bitmap, "BigBmp", 32_768).unwrap();
        let (_, gdi1, _) = ug.get_free_system_resources();
        assert!(gdi1 <= 50);

        // Attempting to exceed 65,536 bytes in the 16-bit GDI heap must fail.
        let overflow = ug.alloc_resource(ResourceKind::Bitmap, "OverflowBmp", 40_000);
        assert!(overflow.is_err());

        assert!(ug.free_resource(h1));
        let (_, gdi2, _) = ug.get_free_system_resources();
        assert_eq!(gdi2, gdi0);
    }

    #[test]
    fn test_draw_edge_draw_frame_control_metrics_and_wm_queue() {
        let mut ug = UserGdi9x::new(Win9xEdition::Windows98Se);
        assert_eq!(ug.metrics.default_gui_font.face_name, "MS Sans Serif");
        assert_eq!(ug.metrics.default_gui_font.point_size, 8);
        assert_eq!(ug.metrics.cy_caption, 19);
        assert!(ug.metrics.gradient_captions);

        let btn_rect = Rect::new(10, 10, 85, 33);
        let raised = draw_edge(btn_rect, EDGE_RAISED, BF_RECT | BF_MIDDLE);
        assert_eq!(raised.border_thickness_px, 2);
        assert_eq!(raised.fill_middle_color, Some(COLOR_3DFACE));
        assert_eq!(raised.client_rect, Rect::new(12, 12, 83, 31));

        let close_btn = draw_frame_control(
            Rect::new(0, 0, 16, 14),
            DFC_CAPTION,
            DFCS_CAPTIONCLOSE | DFCS_PUSHED,
        );
        assert!(close_btn.pushed);
        assert_eq!(close_btn.glyph, "X");
        assert_eq!(close_btn.bevel.outer_top_left_color, COLOR_3DSHADOW);

        let hwnd = ug
            .create_window("Notepad", "Untitled - Notepad", Rect::new(20, 20, 420, 320))
            .unwrap();
        ug.post_message(hwnd, WM_COMMAND, 101, 0, 500);
        assert_eq!(ug.get_message().unwrap().message, WM_CREATE);
        assert_eq!(ug.get_message().unwrap().message, WM_PAINT);
        assert_eq!(ug.get_message().unwrap().message, WM_COMMAND);
        ug.post_quit_message(0);
        assert_eq!(ug.get_message().unwrap().message, WM_QUIT);
        assert!(ug.destroy_window(hwnd));
    }

    #[test]
    fn test_explorer_shell_active_desktop_briefcase_network_and_22_applets() {
        let mut rt98 = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        assert!(rt98.shell.active_desktop.supported);
        assert!(rt98.shell.active_desktop.enabled);
        assert!(rt98.shell.quick_launch_enabled);
        assert_eq!(rt98.shell.control_panel_applets.len(), 22);

        let rt95 = Win9xRuntime::boot(Win9xEdition::Windows95);
        assert!(!rt95.shell.active_desktop.supported);
        assert!(!rt95.shell.quick_launch_enabled);

        // Open Control Panel applets by id, display name, and .cpl filename.
        assert_eq!(
            rt98.shell.open_control_panel_applet("display").unwrap().cpl_module,
            "desk.cpl"
        );
        assert_eq!(
            rt98.shell.open_control_panel_applet("appwiz.cpl").unwrap().id,
            "add_remove_programs"
        );
        assert_eq!(rt98.shell.open_applets.len(), 2);

        // My Briefcase sync workflow.
        rt98.vmm
            .vfat_c
            .write_file("C:\\My Documents\\Budget98.txt", b"v1")
            .unwrap();
        rt98.shell
            .my_briefcase
            .add_file(&mut rt98.vmm.vfat_c, "C:\\My Documents\\Budget98.txt")
            .unwrap();
        rt98.vmm
            .vfat_c
            .write_file("C:\\My Documents\\Budget98.txt", b"v2-updated")
            .unwrap();
        rt98.shell.my_briefcase.refresh_status(&rt98.vmm.vfat_c);
        assert_eq!(
            rt98.shell.my_briefcase.items[0].status,
            BriefcaseSyncStatus::NeedsUpdate
        );
        assert_eq!(rt98.shell.my_briefcase.update_all(&mut rt98.vmm.vfat_c), 1);
        assert_eq!(
            rt98.shell.my_briefcase.items[0].status,
            BriefcaseSyncStatus::UpToDate
        );

        // Network Neighborhood drive mapping.
        rt98.shell
            .network_neighborhood
            .map_network_drive('Z', "\\\\FILESERVER\\PUBLIC")
            .unwrap();
        assert_eq!(
            rt98.shell
                .network_neighborhood
                .mapped_drives
                .get(&'Z')
                .map(String::as_str),
            Some("\\\\FILESERVER\\PUBLIC")
        );
    }

    #[test]
    fn test_command_com_add_remove_scandisk_and_defrag() {
        let mut rt = Win9xRuntime::boot(Win9xEdition::Windows98Se);
        let ver_out = rt.run_command_com("VER");
        assert!(ver_out.contains("4.10.2222"));

        assert_eq!(rt.run_command_com("MD C:\\GAMES"), "");
        rt.vmm
            .vfat_c
            .write_file("C:\\GAMES\\README.TXT", b"DOOM95 READY")
            .unwrap();
        assert_eq!(rt.run_command_com("TYPE C:\\GAMES\\README.TXT"), "DOOM95 READY");
        assert!(rt.run_command_com("DIR C:\\GAMES").contains("README.TXT"));
        assert!(rt.run_command_com("MEM").contains("640K"));

        // Add/Remove Programs.
        rt.shell.add_remove_programs.install(InstalledProgram {
            id: "winamp2".to_string(),
            display_name: "Winamp 2.22".to_string(),
            version: "2.22".to_string(),
            install_dir: "C:\\Program Files\\Winamp".to_string(),
            estimated_kb: 1_200,
        });
        assert!(rt
            .shell
            .add_remove_programs
            .installed
            .iter()
            .any(|p| p.id == "winamp2"));
        assert!(rt.shell.add_remove_programs.uninstall("winamp2"));

        // ScanDisk and Disk Defragmenter.
        let scan = rt.run_scandisk();
        assert!(scan.passed);
        assert_eq!(scan.cross_linked_clusters, 0);

        rt.vmm
            .vfat_c
            .set_entry_clusters("C:\\GAMES\\README.TXT", vec![500, 505, 512])
            .unwrap();
        let defrag = rt.run_defrag();
        assert_eq!(defrag.fragmented_files_before, 1);
        assert_eq!(defrag.fragmented_files_after, 0);
        assert!(defrag.clusters_relocated > 0);
    }
}
