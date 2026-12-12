#![forbid(unsafe_code)]

pub mod process_ipc_console;
pub mod volumes_fs_ops;

pub use process_ipc_console::*;
pub use volumes_fs_ops::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_logical_drives_volume_info_and_disk_free_space() {
        let mut fs = VolumeFsManager::new();
        let mask = fs.get_logical_drives();
        assert_ne!(mask & (1 << 2), 0, "C: drive bit should be set");
        assert_eq!(fs.get_drive_type_w(Some("C:\\")), DriveType::Fixed);
        assert_eq!(fs.get_drive_type_w(Some("Z:\\")), DriveType::NoRootDir);

        let info = fs.get_volume_information_w(Some("C:\\")).unwrap();
        assert_eq!(info.volume_name, "Windows");
        assert_eq!(info.file_system_name, "NTFS");
        assert_eq!(info.maximum_component_length, 255);

        let space = fs.get_disk_free_space_ex_w(Some("C:\\")).unwrap();
        assert_eq!(space.total_number_of_bytes, 64 * 1024 * 1024 * 1024);
        assert_eq!(space.free_bytes_available_to_caller, 42 * 1024 * 1024 * 1024);

        let d_guid = "\\\\?\\Volume{00000000-0000-0000-0000-000000000002}\\".to_string();
        fs.register_volume(VolumeRecord {
            volume_guid_path: d_guid.clone(),
            drive_letter: Some('D'),
            mount_points: vec!["D:\\".to_string()],
            drive_type: DriveType::CdRom,
            label: "VIBE_ISO".to_string(),
            serial_number: 0x1234_5678,
            file_system: "CDFS".to_string(),
            fs_flags: FILE_CASE_PRESERVED_NAMES,
            max_component_len: 110,
            total_bytes: 700 * 1024 * 1024,
            free_bytes: 0,
            bytes_per_sector: 2048,
            sectors_per_track: 32,
            tracks_per_cylinder: 16,
            vendor_id: "vibeOS".to_string(),
            product_id: "Virtual CDROM".to_string(),
            product_revision: "1.0".to_string(),
        });
        assert_ne!(fs.get_logical_drives() & (1 << 3), 0, "D: drive bit should be set");
        assert_eq!(fs.get_drive_type_w(Some("D:\\")), DriveType::CdRom);

        // Volume enumeration + mount point lookup
        let (h, v1) = fs.find_first_volume_w().unwrap();
        let v2 = fs.find_next_volume_w(h).unwrap();
        assert!(fs.find_next_volume_w(h).is_err());
        fs.find_volume_close(h).unwrap();
        assert!(v1 != v2);
        let paths = fs.get_volume_path_names_for_volume_name_w(&d_guid).unwrap();
        assert_eq!(paths, vec!["D:\\".to_string()]);
    }

    #[test]
    fn test_dos_devices_define_query_and_remove() {
        let mut fs = VolumeFsManager::new();
        fs.define_dos_device_w(0, "X:", Some("C:\\Users\\user")).unwrap();
        assert_ne!(fs.get_logical_drives() & (1 << 23), 0, "X: should appear in bitmask");
        let queried = fs.query_dos_device_w(Some("X:")).unwrap();
        assert_eq!(queried, vec!["\\??\\C:\\Users\\user".to_string()]);

        let all = fs.query_dos_device_w(None).unwrap();
        assert!(all.contains(&"X:".to_string()));
        assert!(all.contains(&"C:".to_string()));

        fs.define_dos_device_w(
            DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE,
            "X:",
            Some("C:\\Users\\user"),
        )
        .unwrap();
        assert!(fs.query_dos_device_w(Some("X:")).is_err());
    }

    #[test]
    fn test_symlinks_hardlinks_and_device_io_control() {
        let mut fs = VolumeFsManager::new();
        fs.create_regular_file("C:\\data\\origin.txt", b"hello-vibeos".to_vec());

        // Hard link shares inode and data
        fs.create_hard_link_w("C:\\data\\hard.txt", "C:\\data\\origin.txt")
            .unwrap();
        assert_eq!(fs.link_count("C:\\data\\origin.txt"), Some(2));
        fs.write_file("C:\\data\\hard.txt", b"updated-via-hardlink".to_vec())
            .unwrap();
        assert_eq!(
            fs.read_file("C:\\data\\origin.txt").unwrap(),
            b"updated-via-hardlink"
        );

        // Symlink + FSCTL_GET_REPARSE_POINT
        fs.create_symbolic_link_w(
            "C:\\data\\sym.txt",
            "C:\\data\\origin.txt",
            SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE,
        )
        .unwrap();
        assert_eq!(
            fs.read_file("C:\\data\\sym.txt").unwrap(),
            b"updated-via-hardlink"
        );
        let reparse = fs
            .device_io_control("C:\\data\\sym.txt", FSCTL_GET_REPARSE_POINT, &[])
            .unwrap();
        let tag = u32::from_le_bytes([reparse[0], reparse[1], reparse[2], reparse[3]]);
        assert_eq!(tag, IO_REPARSE_TAG_SYMLINK);

        // FSCTL_SET_SPARSE
        assert_eq!(fs.is_sparse("C:\\data\\origin.txt"), Some(false));
        fs.device_io_control("C:\\data\\origin.txt", FSCTL_SET_SPARSE, &[1])
            .unwrap();
        assert_eq!(fs.is_sparse("C:\\data\\origin.txt"), Some(true));

        // IOCTL_DISK_GET_DRIVE_GEOMETRY_EX + IOCTL_STORAGE_QUERY_PROPERTY
        let geom = fs
            .device_io_control("C:\\", IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, &[])
            .unwrap();
        assert_eq!(geom.len(), 32);
        let bps = u32::from_le_bytes([geom[20], geom[21], geom[22], geom[23]]);
        assert_eq!(bps, 512);
        let disk_size = u64::from_le_bytes([
            geom[24], geom[25], geom[26], geom[27], geom[28], geom[29], geom[30], geom[31],
        ]);
        assert_eq!(disk_size, 64 * 1024 * 1024 * 1024);

        let storage = fs
            .device_io_control("C:\\", IOCTL_STORAGE_QUERY_PROPERTY, &[])
            .unwrap();
        let storage_str = String::from_utf8_lossy(&storage[40..]);
        assert!(storage_str.contains("vibeOS"));
        assert!(storage_str.contains("Virtual NVMe"));
    }

    #[test]
    fn test_toolhelp32_psapi_and_job_objects() {
        let mut sub = ProcessJobSubsystem::new();
        sub.register_process(2000, 1000, "worker.exe", ProcessMemoryCountersEx::default());
        sub.register_thread(2004, 2000, 8);
        sub.register_module(
            2000,
            0x0040_0000,
            0x20000,
            "worker.exe",
            "C:\\App\\worker.exe",
        );

        let snap = sub.create_toolhelp32_snapshot(TH32CS_SNAPALL, 2000);
        let mut procs = Vec::new();
        if let Some(p) = sub.process32_first_w(snap) {
            procs.push(p.exe_file);
            while let Some(next) = sub.process32_next_w(snap) {
                procs.push(next.exe_file);
            }
        }
        assert!(procs.contains(&"worker.exe".to_string()));
        assert!(procs.contains(&"explorer.exe".to_string()));

        let t1 = sub.thread32_first(snap).unwrap();
        let t2 = sub.thread32_next(snap).unwrap();
        assert_ne!(t1.thread_id, t2.thread_id);

        let m1 = sub.module32_first_w(snap).unwrap();
        assert_eq!(m1.module_name, "worker.exe");
        assert!(sub.module32_next_w(snap).is_none());

        // psapi EnumProcesses + GetProcessMemoryInfo
        assert!(sub.enum_processes().contains(&2000));
        let mem = sub.get_process_memory_info(2000).unwrap();
        assert_eq!(mem.working_set_size, 4 * 1024 * 1024);

        // Job Objects: create, set limit, assign, enforce limit, terminate
        let job = sub.create_job_object_w(Some("Global\\WorkerJob"));
        sub.set_information_job_object(
            job,
            JobObjectInfoClass::ExtendedLimitInformation {
                limit_flags: 0x2000,
                active_process_limit: 1,
                process_memory_limit: 64 * 1024 * 1024,
                job_memory_limit: 128 * 1024 * 1024,
            },
        )
        .unwrap();
        sub.assign_process_to_job_object(job, 2000).unwrap();
        assert!(sub.assign_process_to_job_object(job, 1000).is_err());

        let killed = sub.terminate_job_object(job, 42).unwrap();
        assert_eq!(killed, 1);
        assert!(sub.get_process(2000).unwrap().terminated);
        assert_eq!(sub.get_process(2000).unwrap().exit_code, 42);
        assert!(!sub.enum_processes().contains(&2000));
    }

    #[test]
    fn test_named_pipes_and_mailslots_ipc() {
        let mut ipc = IpcMemorySubsystem::new();
        let pipe = ipc
            .create_named_pipe_w(
                "\\\\.\\pipe\\vibe_rpc",
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_MESSAGE,
                4,
            )
            .unwrap();
        ipc.connect_named_pipe(pipe).unwrap();
        ipc.write_pipe_server(pipe, b"PONG").unwrap();
        let reply = ipc.call_named_pipe_w("\\\\.\\pipe\\vibe_rpc", b"PING").unwrap();
        assert_eq!(reply, b"PONG");
        assert_eq!(ipc.read_pipe_server(pipe).unwrap(), b"PING");

        let ms = ipc
            .create_mailslot_w("\\\\.\\mailslot\\vibe_events", 256, 1000)
            .unwrap();
        ipc.write_mailslot("\\\\.\\mailslot\\vibe_events", b"event-1")
            .unwrap();
        assert_eq!(ipc.read_mailslot(ms).unwrap(), b"event-1");
        assert!(ipc.write_mailslot("\\\\.\\mailslot\\vibe_events", &[0u8; 300]).is_err());
    }

    #[test]
    fn test_memory_mapped_files_and_global_atoms() {
        let mut ipc = IpcMemorySubsystem::new();
        let hmap = ipc
            .create_file_mapping_w(PAGE_READWRITE, 8192, Some("Local\\SharedBuf"))
            .unwrap();
        let view1 = ipc.map_view_of_file(hmap, FILE_MAP_ALL_ACCESS, 0, 4096).unwrap();
        let view2 = ipc.map_view_of_file(hmap, FILE_MAP_READ, 0, 4096).unwrap();

        ipc.write_mapped_view(view1, 16, b"VIBEOS_SHARED").unwrap();
        assert_eq!(
            ipc.read_mapped_view(view2, 16, 13).unwrap(),
            b"VIBEOS_SHARED"
        );
        assert!(ipc.write_mapped_view(view2, 0, b"nope").is_err());
        ipc.flush_view_of_file(view1).unwrap();
        ipc.unmap_view_of_file(view1).unwrap();
        ipc.unmap_view_of_file(view2).unwrap();

        // Global Atom Table (case-insensitive, reference counted)
        let a1 = ipc.global_add_atom_w("VibeWindowProp").unwrap();
        let a2 = ipc.global_add_atom_w("vibewindowprop").unwrap();
        assert_eq!(a1, a2);
        assert_eq!(ipc.global_find_atom_w("VIBEWINDOWPROP"), Some(a1));
        assert_eq!(ipc.global_get_atom_name_w(a1), Some("VibeWindowProp"));
        ipc.global_delete_atom(a1).unwrap();
        assert_eq!(ipc.global_find_atom_w("VibeWindowProp"), Some(a1));
        ipc.global_delete_atom(a1).unwrap();
        assert_eq!(ipc.global_find_atom_w("VibeWindowProp"), None);
    }

    #[test]
    fn test_console_screen_buffer_color_cls_title_mode_and_scroll() {
        let mut con = ConsoleScreenBuffer::new(40, 10);
        con.set_console_title_w("vibeOS Console");
        con.set_console_mode(false, ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
        assert_eq!(con.title, "vibeOS Console");
        assert_eq!(
            con.output_mode,
            ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING
        );

        // Exact 16-color palette checks
        let (attr, bg, fg) = con.apply_cmd_color_hex("0A").unwrap();
        assert_eq!(attr, 0x0A);
        assert_eq!(bg, "#000000");
        assert_eq!(fg, "#00FF00");
        assert_eq!(con.bg_hex(), "#000000");
        assert_eq!(con.fg_hex(), "#00FF00");

        let (attr1f, bg1f, fg1f) = con.apply_cmd_color_hex("1F").unwrap();
        assert_eq!(attr1f, 0x1F);
        assert_eq!(bg1f, "#000080");
        assert_eq!(fg1f, "#FFFFFF");

        // Same bg==fg fails with ERRORLEVEL=1 and preserves existing colors
        assert_eq!(con.apply_cmd_color_hex("00"), Err(1));
        assert_eq!(con.attributes, 0x1F);

        // Bare COLOR resets to 07
        let (attr07, bg07, fg07) = con.apply_cmd_color_hex("").unwrap();
        assert_eq!(attr07, 0x07);
        assert_eq!(bg07, "#000000");
        assert_eq!(fg07, "#C0C0C0");

        // Write text, scroll, and CLS
        con.write_str("LINE0\nLINE1\nLINE2");
        assert!(con.row_text(0).starts_with("LINE0"));
        assert!(con.row_text(1).starts_with("LINE1"));

        con.scroll_console_screen_buffer_w(
            SmallRect {
                left: 0,
                top: 1,
                right: 39,
                bottom: 2,
            },
            None,
            Coord { x: 0, y: 0 },
            CharInfo {
                ch: ' ',
                attributes: 0x07,
            },
        );
        assert!(con.row_text(0).starts_with("LINE1"));
        assert!(con.row_text(1).starts_with("LINE2"));

        con.apply_cmd_cls();
        let info = con.get_console_screen_buffer_info();
        assert_eq!(info.cursor_position, Coord { x: 0, y: 0 });
        assert!(con.row_text(0).trim().is_empty());
    }

    #[test]
    fn test_host_system_info_memory_cpu_computer_and_user_names() {
        let sys = HostSystemInfo::default();
        let mem = sys.global_memory_status_ex();
        assert_eq!(mem.total_phys, 8 * 1024 * 1024 * 1024);
        assert_eq!(mem.avail_phys, 6 * 1024 * 1024 * 1024);
        assert_eq!(mem.memory_load, 25);

        let si = sys.get_native_system_info();
        assert_eq!(si.processor_architecture, PROCESSOR_ARCHITECTURE_AMD64);
        assert_eq!(si.page_size, 4096);
        assert_eq!(si.number_of_processors, 8);
        assert_eq!(si.active_processor_mask, 0xFF);

        assert_eq!(
            sys.get_computer_name_ex_w(ComputerNameFormat::NetBIOS),
            "DESKTOP-VIBEOS"
        );
        assert_eq!(
            sys.get_computer_name_ex_w(ComputerNameFormat::DnsFullyQualified),
            "desktop-vibeos.vibeos.local"
        );
        assert_eq!(
            sys.get_user_name_ex_w(ExtendedNameFormat::SamCompatible),
            "DESKTOP-VIBEOS\\user"
        );
        assert_eq!(
            sys.get_user_name_ex_w(ExtendedNameFormat::UserPrincipal),
            "user@vibeos.local"
        );
    }
}
