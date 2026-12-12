//! Zero-dependency, `#![forbid(unsafe_code)]` Rust implementation of Windows 3.0 / 3.1 / NT 3.x
//! Program Manager (`progman.exe`) and File Manager (`winfile.exe`).

#![forbid(unsafe_code)]

pub mod progman;
pub mod winfile;

pub use progman::{
    DdeCommand, DdeError, GRP_MAGIC_PMCC, GroupWindow, GrpError, GrpFile, GrpItem, LaunchRequest,
    Point16, ProgmanIni, ProgmanRestrictions, ProgmanSettings, ProgramManager, Rect16,
    SW_MINIMIZE, SW_RESTORE, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SW_SHOWNORMAL, parse_dde_script,
};
pub use winfile::{
    ConfirmOptions, DosDateTime, DriveType, DriveVolume, FileAttributes, FileListEntry,
    FileManager, FileProperties, FileTypeFilter, FsNode, SortOrder, TreeNode, ViewDetails,
    WinFileError, WinFileIni, match_wildcard,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grp_pmcc_binary_roundtrip_and_checksum() {
        let mut grp = GrpFile::new("Main");
        grp.cmd_show = SW_SHOWNORMAL;
        grp.rc_normal = Rect16::new(10, 20, 410, 260);
        grp.pt_min = Point16 { x: 32, y: 380 };

        let mut fm = GrpItem::new("File Manager", "WINFILE.EXE");
        fm.icon_path = "C:\\WINDOWS\\WINFILE.EXE".to_string();
        fm.icon_index = 0;
        fm.position = Point16 { x: 20, y: 12 };
        fm.working_dir = "C:\\WINDOWS".to_string();
        fm.hotkey = 0x0646; // Ctrl+Alt+F
        fm.minimize_on_run = false;

        let mut cp = GrpItem::new("Control Panel", "CONTROL.EXE");
        cp.icon_path = "C:\\WINDOWS\\CONTROL.EXE".to_string();
        cp.icon_index = 2;
        cp.position = Point16 { x: 95, y: 12 };
        cp.working_dir = "C:\\WINDOWS\\SYSTEM".to_string();
        cp.hotkey = 0x0243;
        cp.minimize_on_run = true;
        cp.separate_vdm = true;
        cp.icon_header = vec![1, 2, 3, 4];
        cp.icon_and_plane = vec![0xFF; 8];
        cp.icon_xor_plane = vec![0xAA; 16];

        grp.items.push(fm);
        grp.items.push(cp);

        let bytes = grp.to_bytes();
        assert_eq!(&bytes[0..4], b"PMCC");
        assert!(GrpFile::verify_checksum(&bytes), "PMCC checksum must sum to zero");

        let parsed = GrpFile::parse(&bytes).expect("parse valid PMCC .GRP");
        assert_eq!(parsed.magic, GRP_MAGIC_PMCC);
        assert_eq!(parsed.name, "Main");
        assert_eq!(parsed.cmd_show, SW_SHOWNORMAL);
        assert_eq!(parsed.rc_normal, Rect16::new(10, 20, 410, 260));
        assert_eq!(parsed.pt_min, Point16 { x: 32, y: 380 });
        assert_eq!(parsed.items.len(), 2);

        assert_eq!(parsed.items[0].name, "File Manager");
        assert_eq!(parsed.items[0].command, "WINFILE.EXE");
        assert_eq!(parsed.items[0].working_dir, "C:\\WINDOWS");
        assert_eq!(parsed.items[0].hotkey, 0x0646);
        assert!(!parsed.items[0].minimize_on_run);

        assert_eq!(parsed.items[1].name, "Control Panel");
        assert_eq!(parsed.items[1].icon_index, 2);
        assert_eq!(parsed.items[1].position, Point16 { x: 95, y: 12 });
        assert_eq!(parsed.items[1].working_dir, "C:\\WINDOWS\\SYSTEM");
        assert!(parsed.items[1].minimize_on_run);
        assert!(parsed.items[1].separate_vdm);
        assert_eq!(parsed.items[1].icon_header, vec![1, 2, 3, 4]);
        assert_eq!(parsed.items[1].icon_and_plane, vec![0xFF; 8]);
        assert_eq!(parsed.items[1].icon_xor_plane, vec![0xAA; 16]);
    }

    #[test]
    fn grp_rejects_bad_magic_and_detects_bad_checksum() {
        let grp = GrpFile::new("Accessories");
        let mut bytes = grp.to_bytes();
        assert!(GrpFile::verify_checksum(&bytes));

        // Flip a byte in the payload: checksum fails.
        bytes[10] ^= 0x01;
        assert!(!GrpFile::verify_checksum(&bytes));

        // Corrupt magic header: parser returns InvalidMagic.
        bytes[0] = b'X';
        let err = GrpFile::parse(&bytes).unwrap_err();
        assert!(matches!(err, GrpError::InvalidMagic(_)));
    }

    #[test]
    fn progman_ini_parse_and_serialize() {
        let raw = "\
[Settings]
Window=68 48 580 384 1
SaveSettings=1
MinOnRun=1
AutoArrange=0
Startup=StartUp
Order= 1 3 2
display.drv=supervga.drv

[Groups]
Group1=C:\\WINDOWS\\MAIN.GRP
Group2=C:\\WINDOWS\\ACCESSOR.GRP
Group3=C:\\WINDOWS\\GAMES.GRP

[Restrictions]
NoRun=1
NoClose=0
NoSaveSettings=1
NoFileMenu=0
EditLevel=2
";
        let ini = ProgmanIni::parse(raw);
        assert_eq!(ini.settings.window_rect, Rect16::new(68, 48, 580, 384));
        assert_eq!(ini.settings.window_show, 1);
        assert!(ini.settings.save_settings);
        assert!(ini.settings.min_on_run);
        assert!(!ini.settings.auto_arrange);
        assert_eq!(ini.settings.order, vec![1, 3, 2]);
        assert_eq!(ini.groups.len(), 3);
        assert_eq!(ini.groups[&2], "C:\\WINDOWS\\ACCESSOR.GRP");
        assert!(ini.restrictions.no_run);
        assert!(ini.restrictions.no_save_settings);
        assert_eq!(ini.restrictions.edit_level, 2);

        let serialized = ini.to_ini_string();
        let reparsed = ProgmanIni::parse(&serialized);
        assert_eq!(reparsed, ini);
    }

    #[test]
    fn progman_dde_full_installer_script() {
        let mut pm = ProgramManager::new(640, 480);
        pm.settings.auto_arrange = false;

        let script = r#"
            [CreateGroup("Visual Studio", "VSTUDIO.GRP")]
            [AddItem(C:\VS\IDE.EXE, "Visual IDE", C:\VS\IDE.EXE, 1, 40, 30, C:\VS, 1622, 0)]
            [AddItem(C:\VS\HELP.HLP, "Reference, Vol 1", , 0, 120, 30, C:\VS, 0, 1)]
            [ShowGroup("Visual Studio", 1)]
        "#;
        let count = pm.execute_dde(script).expect("execute installer DDE script");
        assert_eq!(count, 4);
        assert_eq!(pm.groups.len(), 1);
        let grp = &pm.groups[0].group;
        assert_eq!(grp.name, "Visual Studio");
        assert_eq!(grp.items.len(), 2);
        assert_eq!(grp.items[0].position, Point16 { x: 40, y: 30 });
        assert_eq!(grp.items[0].hotkey, 1622);
        assert_eq!(grp.items[1].name, "Reference, Vol 1");
        assert!(grp.items[1].minimize_on_run);

        // Save snapshot, mutate, then test ReplaceItem preserving exact coordinates.
        pm.export_group_bytes(0).unwrap();
        pm.execute_dde(r#"[ReplaceItem("Visual IDE")][AddItem(C:\VS\IDE2.EXE, "Visual IDE 2")]"#)
            .expect("ReplaceItem + AddItem");
        let ide2 = pm.groups[0]
            .group
            .items
            .iter()
            .find(|i| i.name == "Visual IDE 2")
            .unwrap();
        assert_eq!(ide2.position, Point16 { x: 40, y: 30 });

        // Test DDE GROUPS request and group content request.
        let groups_resp = pm.request_dde("GROUPS").unwrap();
        assert_eq!(groups_resp, "Visual Studio\r\n");
        let grp_resp = pm.request_dde("Visual Studio").unwrap();
        assert!(grp_resp.contains("\"Visual IDE 2\""));

        // Reload restores the pre-ReplaceItem snapshot.
        pm.execute_dde(r#"[Reload("Visual Studio")]"#).unwrap();
        assert!(
            pm.groups[0]
                .group
                .items
                .iter()
                .any(|i| i.name == "Visual IDE")
        );

        // DeleteItem, DeleteGroup, ExitProgman.
        pm.execute_dde(r#"[DeleteItem("Visual IDE")][DeleteGroup("Visual Studio")][ExitProgman(1)]"#)
            .unwrap();
        assert!(pm.groups.is_empty());
        assert_eq!(pm.exit_requested, Some(true));
    }

    #[test]
    fn progman_restrictions_block_dde_edits() {
        let mut pm = ProgramManager::new(640, 480);
        pm.execute_dde("[CreateGroup(Main)]").unwrap();
        pm.restrictions.edit_level = 1;
        assert!(matches!(
            pm.execute_dde("[CreateGroup(Blocked)]"),
            Err(DdeError::Restricted(_))
        ));
        assert!(matches!(
            pm.execute_dde("[DeleteGroup(Main)]"),
            Err(DdeError::Restricted(_))
        ));

        pm.restrictions.edit_level = 2;
        assert!(matches!(
            pm.execute_dde("[AddItem(notepad.exe, Notepad)]"),
            Err(DdeError::Restricted(_))
        ));
    }

    #[test]
    fn progman_mdi_cascade_tile_arrange_and_minimize_on_use() {
        let mut pm = ProgramManager::new(600, 400);
        pm.execute_dde(
            "[CreateGroup(Main)][AddItem(winfile.exe, File Manager)][AddItem(control.exe, Control Panel)]\
             [CreateGroup(Accessories)][AddItem(notepad.exe, Notepad)]\
             [CreateGroup(Games)][ShowGroup(Games, 2)]",
        )
        .unwrap();

        // Cascade arranges the two non-minimized groups at stepped offsets.
        pm.cascade();
        assert_eq!(pm.groups[0].group.rc_normal.left, 0);
        assert_eq!(pm.groups[0].group.rc_normal.top, 0);
        assert_eq!(pm.groups[1].group.rc_normal.left, 22);
        assert_eq!(pm.groups[1].group.rc_normal.top, 22);
        assert_eq!(pm.groups[2].group.cmd_show, SW_SHOWMINIMIZED);

        // Tile partitions the client width across the two open groups and reserves bottom strip for Games icon.
        pm.tile();
        let r0 = pm.groups[0].group.rc_normal;
        let r1 = pm.groups[1].group.rc_normal;
        assert_eq!(r0.left, 0);
        assert_eq!(r0.right, 300);
        assert_eq!(r1.left, 300);
        assert_eq!(r1.right, 600);
        assert_eq!(r0.bottom, 400 - progman::ICON_SPACING_Y);
        assert_eq!(pm.groups[2].group.pt_min.y, 400 - progman::ICON_SPACING_Y);

        // Minimize on Use minimizes Program Manager on launch.
        pm.toggle_minimize_on_use();
        let req = pm.launch_item(0, 0).expect("launch File Manager");
        assert_eq!(req.command, "winfile.exe");
        assert!(req.minimize_progman);
        assert!(pm.minimized);
    }

    fn build_sample_winfile() -> FileManager {
        let mut fm = FileManager::new();
        fm.mount_drive(DriveVolume::new(
            'A',
            DriveType::Removable,
            "BOOTDISK",
            1_457_664,
        ));
        fm.mount_drive(DriveVolume::new(
            'D',
            DriveType::CdRom,
            "WIN31_CD",
            650 * 1024 * 1024,
        ));

        fm.create_directory("C:\\WINDOWS").unwrap();
        fm.create_directory("C:\\WINDOWS\\SYSTEM").unwrap();
        fm.create_directory("C:\\WINDOWS\\SYSTEM\\DRIVERS").unwrap();
        fm.create_directory("C:\\DOS").unwrap();

        fm.put_file(
            "C:\\WINDOWS\\NOTEPAD.EXE",
            vec![0x4D, 0x5A, 0x90, 0x00, 0x01, 0x02],
            FileAttributes::ARCHIVE,
            DosDateTime::new(1992, 4, 6, 3, 10, 0),
        )
        .unwrap();
        fm.put_file(
            "C:\\WINDOWS\\README.TXT",
            b"Welcome to Windows 3.1".to_vec(),
            FileAttributes::ARCHIVE,
            DosDateTime::new(1993, 11, 1, 9, 0, 0),
        )
        .unwrap();
        fm.put_file(
            "C:\\WINDOWS\\WIN.INI",
            b"[windows]\r\n".to_vec(),
            FileAttributes::ARCHIVE,
            DosDateTime::new(1994, 1, 15, 14, 30, 0),
        )
        .unwrap();
        fm.put_file(
            "C:\\WINDOWS\\DATA.BIN",
            vec![0u8; 256],
            FileAttributes::ARCHIVE,
            DosDateTime::new(1992, 5, 1, 12, 0, 0),
        )
        .unwrap();
        fm.put_file(
            "C:\\WINDOWS\\SWAP.SYS",
            vec![0u8; 1024],
            FileAttributes::HIDDEN.union(FileAttributes::SYSTEM),
            DosDateTime::new(1992, 4, 6, 3, 10, 0),
        )
        .unwrap();
        fm.put_file(
            "C:\\WINDOWS\\SYSTEM\\GDI.EXE",
            vec![0u8; 512],
            FileAttributes::READONLY.union(FileAttributes::ARCHIVE),
            DosDateTime::new(1992, 4, 6, 3, 10, 0),
        )
        .unwrap();
        fm.put_file(
            "C:\\DOS\\EDIT.COM",
            vec![0u8; 64],
            FileAttributes::ARCHIVE,
            DosDateTime::new(1993, 3, 10, 6, 0, 0),
        )
        .unwrap();
        fm
    }

    #[test]
    fn winfile_drive_bar_and_directory_tree_expand_collapse() {
        let mut fm = build_sample_winfile();
        assert_eq!(fm.drive_bar(), vec!['A', 'C', 'D']);

        // Initially only C:\ is expanded, so DOS and WINDOWS are visible, not SYSTEM.
        let initial: Vec<String> = fm.visible_tree_nodes().into_iter().map(|n| n.path).collect();
        assert_eq!(initial, vec!["C:\\", "C:\\DOS", "C:\\WINDOWS"]);

        // Expand branch C:\WINDOWS -> reveals SYSTEM and SYSTEM\DRIVERS.
        fm.expand_branch("C:\\WINDOWS").unwrap();
        let expanded: Vec<String> = fm.visible_tree_nodes().into_iter().map(|n| n.path).collect();
        assert_eq!(
            expanded,
            vec![
                "C:\\",
                "C:\\DOS",
                "C:\\WINDOWS",
                "C:\\WINDOWS\\SYSTEM",
                "C:\\WINDOWS\\SYSTEM\\DRIVERS",
            ]
        );

        // Collapse C:\WINDOWS hides SYSTEM and DRIVERS again.
        fm.collapse_branch("C:\\WINDOWS").unwrap();
        let collapsed: Vec<String> = fm.visible_tree_nodes().into_iter().map(|n| n.path).collect();
        assert_eq!(collapsed, vec!["C:\\", "C:\\DOS", "C:\\WINDOWS"]);

        // Expand All expands every directory on active drive.
        fm.expand_all().unwrap();
        assert_eq!(fm.visible_tree_nodes().len(), 5);

        // Switching drive bar to A: shows A:\ tree.
        fm.select_drive('A').unwrap();
        let a_tree: Vec<String> = fm.visible_tree_nodes().into_iter().map(|n| n.path).collect();
        assert_eq!(a_tree, vec!["A:\\"]);
    }

    #[test]
    fn winfile_by_file_type_filtering_and_sort_modes() {
        let mut fm = build_sample_winfile();
        fm.select_directory("C:\\WINDOWS").unwrap();

        // Default filter hides SWAP.SYS (Hidden+System), shows SYSTEM dir + 4 files.
        let names: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(
            names,
            vec!["SYSTEM", "DATA.BIN", "NOTEPAD.EXE", "README.TXT", "WIN.INI"]
        );

        // Show Hidden/System reveals SWAP.SYS.
        fm.filter.show_hidden_system = true;
        let with_sys: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert!(with_sys.iter().any(|n| n == "SWAP.SYS"));

        // Programs only (hide dirs, docs, other, hidden/sys).
        fm.filter = FileTypeFilter {
            name_pattern: "*.*".to_string(),
            show_directories: false,
            show_programs: true,
            show_documents: false,
            show_other_files: false,
            show_hidden_system: false,
        };
        let progs: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(progs, vec!["NOTEPAD.EXE"]);

        // Wildcard pattern `*.???` + Documents only.
        fm.filter = FileTypeFilter {
            name_pattern: "*.???".to_string(),
            show_directories: false,
            show_programs: false,
            show_documents: true,
            show_other_files: false,
            show_hidden_system: false,
        };
        let docs: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(docs, vec!["README.TXT", "WIN.INI"]);

        // Test sort by Size (descending), Type (extension), and LastModificationDate (newest first).
        fm.filter = FileTypeFilter::default();
        fm.sort_order = SortOrder::Size;
        let by_size: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(
            by_size,
            vec!["SYSTEM", "DATA.BIN", "README.TXT", "WIN.INI", "NOTEPAD.EXE"]
        );

        fm.sort_order = SortOrder::Type;
        let by_type: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(
            by_type,
            vec!["SYSTEM", "DATA.BIN", "NOTEPAD.EXE", "WIN.INI", "README.TXT"]
        );

        fm.sort_order = SortOrder::LastModificationDate;
        let by_date: Vec<String> = fm.file_list().unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(
            by_date,
            vec!["SYSTEM", "WIN.INI", "README.TXT", "DATA.BIN", "NOTEPAD.EXE"]
        );
    }

    #[test]
    fn winfile_file_operations_select_associate_properties() {
        let mut fm = build_sample_winfile();
        fm.select_directory("C:\\WINDOWS").unwrap();

        // Select Files by wildcard.
        let selected = fm.select_files("*.TXT").unwrap();
        assert_eq!(selected, 1);
        assert!(fm.selected_files.contains("README.TXT"));

        // Cross-drive Copy C:\WINDOWS\README.TXT -> A:\
        let copied = fm.copy_path("C:\\WINDOWS\\README.TXT", "A:\\", false).unwrap();
        assert_eq!(copied, "A:\\README.TXT");
        assert_eq!(fm.read_file_bytes("A:\\README.TXT").unwrap(), b"Welcome to Windows 3.1");

        // Move and Rename.
        fm.move_path("A:\\README.TXT", "A:\\NOTES.TXT", false).unwrap();
        assert!(fm.properties("A:\\README.TXT").is_err());
        let renamed = fm.rename_path("A:\\NOTES.TXT", "MANUAL.TXT").unwrap();
        assert_eq!(renamed, "A:\\MANUAL.TXT");

        // Read-only protection on Delete, then clear R attribute via Properties and delete.
        assert!(matches!(
            fm.delete_path("C:\\WINDOWS\\SYSTEM\\GDI.EXE", false, false),
            Err(WinFileError::ReadOnlyProtected(_))
        ));
        let props = fm.properties("C:\\WINDOWS\\SYSTEM\\GDI.EXE").unwrap();
        assert_eq!(props.attrs.format_rhsa(), "r--a");
        fm.set_attributes("C:\\WINDOWS\\SYSTEM\\GDI.EXE", FileAttributes::ARCHIVE)
            .unwrap();
        fm.delete_path("C:\\WINDOWS\\SYSTEM\\GDI.EXE", false, false)
            .unwrap();
        assert!(fm.properties("C:\\WINDOWS\\SYSTEM\\GDI.EXE").is_err());

        // Associate extension.
        fm.associate(".asm", "NOTEPAD.EXE ^.ASM");
        assert_eq!(fm.get_association("ASM"), Some("NOTEPAD.EXE ^.ASM"));
    }

    #[test]
    fn winfile_recursive_wildcard_search() {
        let mut fm = build_sample_winfile();
        let exes = fm.search("C:\\", "*.EXE", true).unwrap();
        assert_eq!(
            exes,
            vec!["C:\\WINDOWS\\NOTEPAD.EXE", "C:\\WINDOWS\\SYSTEM\\GDI.EXE"]
        );

        // Non-recursive search in C:\WINDOWS does not descend into SYSTEM.
        let top_only = fm.search("C:\\WINDOWS", "*.EXE", false).unwrap();
        assert_eq!(top_only, vec!["C:\\WINDOWS\\NOTEPAD.EXE"]);

        // Hidden/system files are skipped unless show_hidden_system is enabled.
        let sys_hidden = fm.search("C:\\", "*.SYS", true).unwrap();
        assert!(sys_hidden.is_empty());
        fm.filter.show_hidden_system = true;
        let sys_visible = fm.search("C:\\", "*.SYS", true).unwrap();
        assert_eq!(sys_visible, vec!["C:\\WINDOWS\\SWAP.SYS"]);
    }

    #[test]
    fn winfile_ini_roundtrip() {
        let raw = "\
[Settings]
Window=12 16 628 440 1
SaveSettings=1
StatusBar=1
DriveBar=1
Toolbar=0
LowerCase=1
ConfirmDelete=1
ConfirmSubDel=0
ConfirmReplace=1
ConfirmMouse=0
ConfirmFormat=1
dir1=0,0,300,200,0,0,1,C:\\WINDOWS\\*.*
dir2=10,10,310,210,0,0,1,C:\\DOS\\*.*

[AddOns]
Mail=MAILMGR.DLL
";
        let ini = WinFileIni::parse(raw);
        assert_eq!(ini.window_rect, [12, 16, 628, 440]);
        assert!(!ini.toolbar);
        assert!(ini.lower_case);
        assert!(!ini.confirm.directory_delete);
        assert_eq!(ini.saved_dirs.len(), 2);
        assert_eq!(ini.addons.get("Mail").map(String::as_str), Some("MAILMGR.DLL"));

        let out = ini.to_ini_string();
        let reparsed = WinFileIni::parse(&out);
        assert_eq!(reparsed, ini);
    }
}
