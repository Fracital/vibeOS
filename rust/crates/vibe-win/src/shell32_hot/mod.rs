#![forbid(unsafe_code)]

//! Clean-room zero-dependency Rust implementation of the hottest `shell32.dll`,
//! `shlwapi.dll`, and `shcore.dll` APIs profiled from `explorer.exe` in IDA Pro 9.5
//! (`ILFree` 215 xrefs, `SHTaskPoolQueueTask` 123 xrefs, `shlwapi` 1,413 xrefs,
//! `shcore` 529 xrefs).

pub mod known_folders_notify;
pub mod pidl_paths;

use std::collections::BTreeMap;

pub use known_folders_notify::{
    Guid, KnownFolderStore, MonitorDpiInfo, MonitorDpiType, ProcessDpiAwareness,
    SHFileOperationW, SHGetFileInfoW, ShChangeEvent, ShChangeNotifyEntry, ShCoreState,
    ShFileInfoW, ShFileOpOutcome, ShFileOpStructW, ShTaskPool, ShellChangeNotifyBus,
    ShellExecuteExW, ShellExecuteInfoW, ShellExecuteResult, TaskPoolItem, TaskPoolPriority,
    VfsEntry, CSIDL_APPDATA, CSIDL_BITBUCKET, CSIDL_COMMON_APPDATA,
    CSIDL_COMMON_DESKTOPDIRECTORY, CSIDL_COMMON_PROGRAMS, CSIDL_COMMON_STARTMENU,
    CSIDL_COMMON_STARTUP, CSIDL_DESKTOP, CSIDL_DESKTOPDIRECTORY, CSIDL_FLAG_CREATE,
    CSIDL_FLAG_MASK, CSIDL_FONTS, CSIDL_LOCAL_APPDATA, CSIDL_MYDOCUMENTS, CSIDL_MYMUSIC,
    CSIDL_MYPICTURES, CSIDL_MYVIDEO, CSIDL_PERSONAL, CSIDL_PROFILE, CSIDL_PROGRAMS,
    CSIDL_PROGRAM_FILES, CSIDL_PROGRAM_FILESX86, CSIDL_PROGRAM_FILES_COMMON, CSIDL_RECENT,
    CSIDL_SENDTO, CSIDL_STARTMENU, CSIDL_STARTUP, CSIDL_SYSTEM, CSIDL_SYSTEMX86, CSIDL_TEMPLATES,
    CSIDL_WINDOWS, E_ACCESSDENIED, E_FAIL, E_INVALIDARG, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_SYSTEM,
    FOF_ALLOWUNDO, FOF_FILESONLY, FOF_MULTIDESTFILES, FOF_NOCONFIRMATION, FOF_NOCONFIRMMKDIR,
    FOF_RENAMEONCOLLISION, FOF_SILENT, FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads,
    FOLDERID_Fonts, FOLDERID_LocalAppData, FOLDERID_Music, FOLDERID_Pictures, FOLDERID_Profile,
    FOLDERID_ProgramData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, FOLDERID_Programs,
    FOLDERID_QuickLaunch, FOLDERID_RecycleBinFolder, FOLDERID_RoamingAppData, FOLDERID_StartMenu,
    FOLDERID_Startup, FOLDERID_System, FOLDERID_SystemX86, FOLDERID_Videos, FOLDERID_Windows,
    FO_COPY, FO_DELETE, FO_MOVE, FO_RENAME, HRESULT_ERROR_FILE_NOT_FOUND, MDT_ANGULAR_DPI,
    MDT_EFFECTIVE_DPI, MDT_RAW_DPI, SE_ERR_FNF, SE_ERR_NOASSOC, SFGAO_CANCOPY, SFGAO_CANDELETE,
    SFGAO_CANMOVE, SFGAO_CANRENAME, SFGAO_FILESYSTEM, SFGAO_FOLDER, SFGAO_HASPROPSHEET,
    SFGAO_HIDDEN, SFGAO_LINK, SFGAO_READONLY, SHCNE_ALLEVENTS, SHCNE_ASSOCCHANGED,
    SHCNE_ATTRIBUTES, SHCNE_CREATE, SHCNE_DELETE, SHCNE_DRIVEADD, SHCNE_DRIVEREMOVED, SHCNE_MKDIR,
    SHCNE_RENAMEFOLDER, SHCNE_RENAMEITEM, SHCNE_RMDIR, SHCNE_UPDATEDIR, SHCNE_UPDATEIMAGE,
    SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_FLUSHNOWAIT, SHCNF_IDLIST, SHCNF_PATHW,
    SHCNRF_INTERRUPTLEVEL, SHCNRF_NEWDELIVERY, SHCNRF_RECURSIVEINTERRUPT, SHCNRF_SHELLLEVEL,
    SHGFI_ATTRIBUTES, SHGFI_DISPLAYNAME, SHGFI_ICON, SHGFI_ICONLOCATION, SHGFI_LARGEICON,
    SHGFI_LINKOVERLAY, SHGFI_OPENICON, SHGFI_PIDL, SHGFI_SHELLICONSIZE, SHGFI_SMALLICON,
    SHGFI_SYSICONINDEX, SHGFI_TYPENAME, SHGFI_USEFILEATTRIBUTES, S_OK,
};
pub use pidl_paths::{
    AssocQueryStringW, AssocRegistry, AssocStr, FileAssociation, ILClone, ILCloneFirst, ILCombine,
    ILCreateFromPathW, ILFindChild, ILFindLastID, ILFree, ILGetNext, ILGetSize, ILIsEqual,
    ILIsParent, ILRemoveLastID, PathAppendW, PathCanonicalizeW, PathCombineW, PathFindExtensionW,
    PathFindFileNameW, PathIsRelativeW, PathIsRootW, PathMatchSpecW, PathRemoveFileSpecW,
    PathStripPathW, Pidl, PidlIter, SHGetPathFromIDListW, ShItemIdView, StrCmpLogicalW,
    StrFormatByteSizeW, ASSOCF_INIT_NOREMAPCLSID, ASSOCF_NONE, ASSOCF_NOTRUNCATE, ASSOCF_VERIFY,
    SHITEM_TYPE_DRIVE, SHITEM_TYPE_FILE, SHITEM_TYPE_FOLDER, SHITEM_TYPE_NETWORK, SHITEM_TYPE_ROOT,
};

/// Unified host combining the `shell32.dll`, `shlwapi.dll`, and `shcore.dll` hot-path state.
#[derive(Debug)]
pub struct Shell32HotHost {
    pub assoc: AssocRegistry,
    pub known_folders: KnownFolderStore,
    pub notify_bus: ShellChangeNotifyBus,
    pub shcore: ShCoreState,
    pub task_pool: ShTaskPool,
    pub vfs: BTreeMap<String, VfsEntry>,
    next_pid: u32,
}

impl Default for Shell32HotHost {
    fn default() -> Self {
        Self::new("C:", "User")
    }
}

impl Shell32HotHost {
    pub fn new(system_drive: &str, username: &str) -> Self {
        Self {
            assoc: AssocRegistry::with_windows_defaults(),
            known_folders: KnownFolderStore::new(system_drive, username),
            notify_bus: ShellChangeNotifyBus::new(),
            shcore: ShCoreState::default(),
            task_pool: ShTaskPool::new(),
            vfs: BTreeMap::new(),
            next_pid: 4000,
        }
    }

    /// Inserts a virtual filesystem node used by `SHFileOperationW` and `SHGetFileInfoW`.
    pub fn vfs_insert(&mut self, path: &str, is_dir: bool, size_bytes: u64, attributes: u32) {
        let canon = PathCanonicalizeW(path);
        let key = canon.to_ascii_lowercase();
        let attrs = if is_dir {
            attributes | FILE_ATTRIBUTE_DIRECTORY
        } else {
            attributes
        };
        self.vfs.insert(
            key,
            VfsEntry {
                path: canon,
                is_dir,
                size_bytes,
                attributes: attrs,
            },
        );
    }

    /// Checks whether a path exists in the virtual filesystem.
    pub fn vfs_exists(&self, path: &str) -> bool {
        let key = PathCanonicalizeW(path).to_ascii_lowercase();
        self.vfs.contains_key(&key)
    }

    pub fn get_file_info(&self, path: &str, file_attributes: u32, flags: u32) -> ShFileInfoW {
        let attrs = if (flags & SHGFI_USEFILEATTRIBUTES) != 0 {
            file_attributes
        } else {
            let key = PathCanonicalizeW(path).to_ascii_lowercase();
            self.vfs
                .get(&key)
                .map(|e| e.attributes)
                .unwrap_or(file_attributes)
        };
        SHGetFileInfoW(path, attrs, flags, &self.assoc)
    }

    pub fn shell_execute(&mut self, info: &ShellExecuteInfoW) -> Result<ShellExecuteResult, u32> {
        ShellExecuteExW(info, &self.assoc, &mut self.next_pid)
    }

    pub fn file_operation(&mut self, op: &ShFileOpStructW) -> ShFileOpOutcome {
        SHFileOperationW(op, &mut self.vfs, &mut self.notify_bus)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering;

    #[test]
    fn pidl_binary_roundtrip_and_il_operations() {
        let full = ILCreateFromPathW("C:\\Users\\vida\\Documents\\report.txt").unwrap();
        assert_eq!(full.item_count(), 5);
        assert_eq!(
            SHGetPathFromIDListW(&full).as_deref(),
            Some("C:\\Users\\vida\\Documents\\report.txt")
        );

        // Verify exact binary framing: every item has u16 LE cb >= 2, ending in 0x0000.
        let bytes = full.as_bytes();
        assert_eq!(ILGetSize(Some(&full)) as usize, bytes.len());
        assert_eq!(&bytes[bytes.len() - 2..], &[0x00, 0x00]);
        assert_eq!(ILGetSize(None), 0);
        assert_eq!(ILGetSize(Some(&Pidl::desktop_root())), 2);

        // Clone, CloneFirst, GetNext, FindLastID
        let cloned = ILClone(&full);
        assert!(ILIsEqual(&full, &cloned));

        let case_diff = ILCreateFromPathW("c:/users/VIDA/documents/REPORT.TXT").unwrap();
        assert!(ILIsEqual(&full, &case_diff));

        let first = ILCloneFirst(&full);
        assert_eq!(first.item_count(), 1);
        assert_eq!(SHGetPathFromIDListW(&first).as_deref(), Some("C:\\"));

        let next = ILGetNext(&full).unwrap();
        assert_eq!(next.item_count(), 4);
        let recombined = ILCombine(Some(&first), Some(&next)).unwrap();
        assert!(ILIsEqual(&full, &recombined));

        let last = ILFindLastID(&full);
        assert_eq!(last.item_count(), 1);
        assert_eq!(SHGetPathFromIDListW(&last).as_deref(), Some("report.txt"));

        // ILIsParent & ILFindChild
        let parent = ILCreateFromPathW("C:\\Users\\vida").unwrap();
        let immediate_parent = ILCreateFromPathW("C:\\Users\\vida\\Documents").unwrap();
        assert!(ILIsParent(&parent, &full, false));
        assert!(!ILIsParent(&parent, &full, true));
        assert!(ILIsParent(&immediate_parent, &full, true));

        let rel = ILFindChild(&parent, &full).unwrap();
        assert_eq!(rel.item_count(), 2);
        assert_eq!(
            SHGetPathFromIDListW(&rel).as_deref(),
            Some("Documents\\report.txt")
        );

        // ILRemoveLastID & ILFree
        let mut trimmed = ILClone(&full);
        assert!(ILRemoveLastID(&mut trimmed));
        assert!(ILIsEqual(&trimmed, &immediate_parent));

        let mut owned = Some(trimmed);
        ILFree(&mut owned);
        assert!(owned.is_none());

        // UNC path round-trip
        let unc = ILCreateFromPathW("\\\\fileserver\\public\\notes\\todo.txt").unwrap();
        assert_eq!(
            SHGetPathFromIDListW(&unc).as_deref(),
            Some("\\\\fileserver\\public\\notes\\todo.txt")
        );
    }

    #[test]
    fn shlwapi_path_utilities() {
        assert_eq!(
            PathCanonicalizeW("C:\\Windows\\System32\\..\\SysWOW64\\.\\cmd.exe"),
            "C:\\Windows\\SysWOW64\\cmd.exe"
        );
        assert_eq!(PathCanonicalizeW("C:\\..\\..\\Windows"), "C:\\Windows");
        assert_eq!(
            PathCombineW(Some("C:\\Users\\vida"), Some("..\\Public\\Desktop")).as_deref(),
            Some("C:\\Users\\Public\\Desktop")
        );
        assert_eq!(
            PathCombineW(Some("C:\\Users\\vida"), Some("\\Windows\\win.ini")).as_deref(),
            Some("C:\\Windows\\win.ini")
        );

        let mut p = "C:\\Program Files".to_string();
        assert!(PathAppendW(&mut p, "\\vibeOS\\bin"));
        assert_eq!(p, "C:\\Program Files\\vibeOS\\bin");

        assert_eq!(PathFindFileNameW("C:\\Windows\\explorer.exe"), "explorer.exe");
        assert_eq!(PathFindExtensionW("C:\\dir.with.dots\\readme.md"), ".md");
        assert_eq!(PathFindExtensionW("C:\\dir.with.dots\\README"), "");

        let mut rm = "C:\\Windows\\System32\\shell32.dll".to_string();
        assert!(PathRemoveFileSpecW(&mut rm));
        assert_eq!(rm, "C:\\Windows\\System32");

        let mut stripped = "C:\\Windows\\System32\\shlwapi.dll".to_string();
        PathStripPathW(&mut stripped);
        assert_eq!(stripped, "shlwapi.dll");

        assert!(PathIsRelativeW("docs\\notes.txt"));
        assert!(!PathIsRelativeW("C:\\docs\\notes.txt"));
        assert!(!PathIsRelativeW("\\\\server\\share"));

        assert!(PathIsRootW("C:\\"));
        assert!(PathIsRootW("\\"));
        assert!(PathIsRootW("\\\\server\\share"));
        assert!(!PathIsRootW("C:\\Windows"));
    }

    #[test]
    fn natural_sort_and_byte_size_formatting() {
        let mut names = vec![
            "file10.txt",
            "file2.txt",
            "file1.txt",
            "file20.txt",
            "FILE3.TXT",
            "file02.txt",
        ];
        names.sort_by(|a, b| StrCmpLogicalW(a, b));
        assert_eq!(
            names,
            vec![
                "file1.txt",
                "file02.txt",
                "file2.txt",
                "FILE3.TXT",
                "file10.txt",
                "file20.txt",
            ]
        );
        assert_eq!(StrCmpLogicalW("file2.txt", "file10.txt"), Ordering::Less);
        assert_eq!(StrCmpLogicalW("readme.txt", "README.TXT"), Ordering::Equal);

        assert_eq!(StrFormatByteSizeW(512), "512 bytes");
        assert_eq!(StrFormatByteSizeW(42 * 1024), "42.0 KB");
        assert_eq!(StrFormatByteSizeW(1536 * 1024), "1.50 MB");
        assert_eq!(StrFormatByteSizeW(2 * 1024 * 1024 * 1024), "2.00 GB");
    }

    #[test]
    fn path_match_spec_wildcards_and_multi_pattern() {
        assert!(PathMatchSpecW("explorer.exe", "*.exe"));
        assert!(PathMatchSpecW("EXPLORER.EXE", "*.dll; *.exe; *.sys"));
        assert!(!PathMatchSpecW("notes.txt", "*.dll;*.exe;*.sys"));
        assert!(PathMatchSpecW("item7.log", "item?.log"));
        assert!(!PathMatchSpecW("item10.log", "item?.log"));
        assert!(PathMatchSpecW("README", "*.*"));
        assert!(PathMatchSpecW("a_very_long_name_match.png", "a*long*match.p?g"));
        // Verify non-exponential termination on pathological wildcard pattern.
        assert!(!PathMatchSpecW("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaac", "a*a*a*a*a*a*b"));
    }

    #[test]
    fn known_folders_csidl_and_folderid_resolution() {
        let store = KnownFolderStore::new("C:", "vida");

        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Desktop, 0).unwrap(),
            "C:\\Users\\vida\\Desktop"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Documents, 0).unwrap(),
            "C:\\Users\\vida\\Documents"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Downloads, 0).unwrap(),
            "C:\\Users\\vida\\Downloads"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Pictures, 0).unwrap(),
            "C:\\Users\\vida\\Pictures"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Music, 0).unwrap(),
            "C:\\Users\\vida\\Music"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Videos, 0).unwrap(),
            "C:\\Users\\vida\\Videos"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_ProgramFiles, 0).unwrap(),
            "C:\\Program Files"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_ProgramFilesX86, 0).unwrap(),
            "C:\\Program Files (x86)"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Windows, 0).unwrap(),
            "C:\\Windows"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_System, 0).unwrap(),
            "C:\\Windows\\System32"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_SystemX86, 0).unwrap(),
            "C:\\Windows\\SysWOW64"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_RoamingAppData, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Roaming"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_LocalAppData, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Local"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_ProgramData, 0).unwrap(),
            "C:\\ProgramData"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_StartMenu, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Programs, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Startup, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Fonts, 0).unwrap(),
            "C:\\Windows\\Fonts"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_Profile, 0).unwrap(),
            "C:\\Users\\vida"
        );
        assert_eq!(
            store.SHGetKnownFolderPath(&FOLDERID_QuickLaunch, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch"
        );
        assert_eq!(
            store
                .SHGetKnownFolderPath(&FOLDERID_RecycleBinFolder, 0)
                .unwrap(),
            "::{645FF040-5081-101B-9F08-00AA002F954E}"
        );

        assert_eq!(
            store.SHGetFolderPathW(CSIDL_APPDATA | CSIDL_FLAG_CREATE, 0).unwrap(),
            "C:\\Users\\vida\\AppData\\Roaming"
        );
        assert_eq!(
            store.SHGetFolderPathW(CSIDL_SYSTEM, 0).unwrap(),
            "C:\\Windows\\System32"
        );
        assert_eq!(
            store.SHGetFolderPathW(CSIDL_DESKTOPDIRECTORY, 0).unwrap(),
            "C:\\Users\\vida\\Desktop"
        );
    }

    #[test]
    fn assoc_query_and_shgetfileinfo() {
        let host = Shell32HotHost::new("C:", "vida");
        assert_eq!(
            AssocQueryStringW(&host.assoc, ASSOCF_NONE, AssocStr::ProgId, ".txt", None).as_deref(),
            Some("txtfile")
        );
        assert_eq!(
            AssocQueryStringW(
                &host.assoc,
                ASSOCF_NONE,
                AssocStr::FriendlyDocName,
                ".txt",
                None
            )
            .as_deref(),
            Some("Text Document")
        );
        assert_eq!(
            AssocQueryStringW(
                &host.assoc,
                ASSOCF_NONE,
                AssocStr::Command,
                ".png",
                Some("edit")
            )
            .as_deref(),
            Some("C:\\Windows\\System32\\mspaint.exe \"%1\"")
        );

        let info = host.get_file_info(
            "C:\\Users\\vida\\notes.txt",
            FILE_ATTRIBUTE_NORMAL | FILE_ATTRIBUTE_READONLY,
            SHGFI_USEFILEATTRIBUTES
                | SHGFI_ICON
                | SHGFI_SMALLICON
                | SHGFI_DISPLAYNAME
                | SHGFI_TYPENAME
                | SHGFI_ATTRIBUTES,
        );
        assert_eq!(info.display_name, "notes.txt");
        assert_eq!(info.type_name, "Text Document");
        assert_eq!(info.icon_size_px, 16);
        assert_ne!(info.h_icon, 0);
        assert_ne!(info.dw_attributes & SFGAO_READONLY, 0);
        assert_eq!(info.dw_attributes & SFGAO_FOLDER, 0);

        let dir_info = host.get_file_info(
            "C:\\Users\\vida\\Desktop",
            FILE_ATTRIBUTE_DIRECTORY,
            SHGFI_USEFILEATTRIBUTES | SHGFI_ICON | SHGFI_LARGEICON | SHGFI_TYPENAME | SHGFI_ATTRIBUTES,
        );
        assert_eq!(dir_info.type_name, "File folder");
        assert_eq!(dir_info.icon_size_px, 32);
        assert_ne!(dir_info.dw_attributes & SFGAO_FOLDER, 0);
    }

    #[test]
    fn change_notify_bus_and_shfileoperation() {
        let mut host = Shell32HotHost::new("C:", "vida");
        host.vfs_insert("C:\\Work", true, 0, FILE_ATTRIBUTE_DIRECTORY);
        host.vfs_insert("C:\\Work\\Sub", true, 0, FILE_ATTRIBUTE_DIRECTORY);
        host.vfs_insert("C:\\Work\\draft.txt", false, 128, FILE_ATTRIBUTE_NORMAL);

        let watch_work = ILCreateFromPathW("C:\\Work").unwrap();
        let reg_rec = host.notify_bus.SHChangeNotifyRegister(
            0x1001,
            SHCNRF_SHELLLEVEL | SHCNRF_NEWDELIVERY,
            SHCNE_CREATE | SHCNE_DELETE | SHCNE_RENAMEITEM | SHCNE_ASSOCCHANGED,
            0x0401,
            vec![ShChangeNotifyEntry {
                pidl: Some(ILClone(&watch_work)),
                recursive: true,
            }],
        );
        let reg_shallow = host.notify_bus.SHChangeNotifyRegister(
            0x1002,
            SHCNRF_SHELLLEVEL,
            SHCNE_CREATE | SHCNE_DELETE | SHCNE_RENAMEITEM,
            0x0402,
            vec![ShChangeNotifyEntry {
                pidl: Some(watch_work),
                recursive: false,
            }],
        );

        // Copy into nested subfolder: recursive watcher sees it, shallow watcher does not.
        let copy_out = host.file_operation(&ShFileOpStructW {
            func: FO_COPY,
            from: vec!["C:\\Work\\draft.txt".to_string()],
            to: vec!["C:\\Work\\Sub".to_string()],
            flags: FOF_SILENT | FOF_NOCONFIRMATION,
        });
        assert_eq!(copy_out.return_code, 0);
        assert!(host.vfs_exists("C:\\Work\\Sub\\draft.txt"));

        // Rename top-level file: both watchers see it.
        let ren_out = host.file_operation(&ShFileOpStructW {
            func: FO_RENAME,
            from: vec!["C:\\Work\\draft.txt".to_string()],
            to: vec!["C:\\Work\\final.txt".to_string()],
            flags: FOF_SILENT,
        });
        assert_eq!(ren_out.return_code, 0);
        assert!(!host.vfs_exists("C:\\Work\\draft.txt"));
        assert!(host.vfs_exists("C:\\Work\\final.txt"));

        // Delete top-level file.
        let del_out = host.file_operation(&ShFileOpStructW {
            func: FO_DELETE,
            from: vec!["C:\\Work\\final.txt".to_string()],
            to: Vec::new(),
            flags: FOF_SILENT | FOF_ALLOWUNDO,
        });
        assert_eq!(del_out.return_code, 0);
        assert!(!host.vfs_exists("C:\\Work\\final.txt"));

        // Global ASSOCCHANGED notification.
        let delivered = host
            .notify_bus
            .SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        assert_eq!(delivered, 1);

        let rec_events = host.notify_bus.drain_events(reg_rec);
        assert_eq!(rec_events.len(), 4);
        assert_eq!(rec_events[0].event_id, SHCNE_CREATE);
        assert_eq!(rec_events[1].event_id, SHCNE_RENAMEITEM);
        assert_eq!(rec_events[2].event_id, SHCNE_DELETE);
        assert_eq!(rec_events[3].event_id, SHCNE_ASSOCCHANGED);

        let shallow_events = host.notify_bus.drain_events(reg_shallow);
        assert_eq!(shallow_events.len(), 2);
        assert_eq!(shallow_events[0].event_id, SHCNE_RENAMEITEM);
        assert_eq!(shallow_events[1].event_id, SHCNE_DELETE);

        assert!(host.notify_bus.SHChangeNotifyDeregister(reg_shallow));
        assert!(!host.notify_bus.SHChangeNotifyDeregister(reg_shallow));
        assert_eq!(host.notify_bus.active_registration_count(), 1);
    }

    #[test]
    fn shell_execute_and_shcore_dpi_and_task_pool() {
        let mut host = Shell32HotHost::new("C:", "vida");

        // ShellExecuteExW verbs
        let open_txt = host
            .shell_execute(&ShellExecuteInfoW {
                verb: Some("open".to_string()),
                file: "C:\\Users\\vida\\notes.txt".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(open_txt.executable, "C:\\Windows\\System32\\notepad.exe");
        assert!(!open_txt.elevated);

        let edit_png = host
            .shell_execute(&ShellExecuteInfoW {
                verb: Some("edit".to_string()),
                file: "C:\\Users\\vida\\pic.png".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(edit_png.executable, "C:\\Windows\\System32\\mspaint.exe");

        let explore_dir = host
            .shell_execute(&ShellExecuteInfoW {
                verb: Some("explore".to_string()),
                file: "C:\\Users\\vida".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(explore_dir.executable, "C:\\Windows\\explorer.exe");
        assert!(explore_dir.arguments.starts_with("/e,"));

        let props = host
            .shell_execute(&ShellExecuteInfoW {
                verb: Some("properties".to_string()),
                file: "C:\\Users\\vida\\notes.txt".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert!(props.arguments.contains("SHObjectProperties"));

        let runas = host
            .shell_execute(&ShellExecuteInfoW {
                verb: Some("runas".to_string()),
                file: "C:\\Windows\\System32\\cmd.exe".to_string(),
                parameters: Some("/k echo hi".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert!(runas.elevated);
        assert_eq!(runas.executable, "C:\\Windows\\System32\\cmd.exe");

        // shcore DPI awareness and monitor queries
        host.shcore.set_monitor(MonitorDpiInfo {
            hmonitor: 2,
            is_primary: false,
            effective_dpi_x: 192,
            effective_dpi_y: 192,
            angular_dpi_x: 180,
            angular_dpi_y: 180,
            raw_dpi_x: 210,
            raw_dpi_y: 210,
            scale_factor: 200,
        });
        // While Unaware, effective DPI reports 96.
        assert_eq!(
            host.shcore.GetDpiForMonitor(2, MDT_EFFECTIVE_DPI).unwrap(),
            (96, 96)
        );
        assert_eq!(
            host.shcore
                .SetProcessDpiAwareness(ProcessDpiAwareness::PerMonitorDpiAware),
            S_OK
        );
        // Second call fails with E_ACCESSDENIED per Win32 contract.
        assert_eq!(
            host.shcore
                .SetProcessDpiAwareness(ProcessDpiAwareness::SystemDpiAware),
            E_ACCESSDENIED
        );
        assert_eq!(
            host.shcore.GetDpiForMonitor(2, MDT_EFFECTIVE_DPI).unwrap(),
            (192, 192)
        );
        assert_eq!(
            host.shcore.GetDpiForMonitor(2, MDT_ANGULAR_DPI).unwrap(),
            (180, 180)
        );
        assert_eq!(
            host.shcore.GetDpiForMonitor(2, MDT_RAW_DPI).unwrap(),
            (210, 210)
        );
        assert_eq!(host.shcore.GetScaleFactorForMonitor(2).unwrap(), 200);

        // SHTaskPoolQueueTask priority + FIFO + dedup
        let t_low = host.task_pool.SHTaskPoolQueueTask(
            TaskPoolPriority::Low,
            "thumbnail",
            "thumb-a",
            Some("thumb:a"),
        );
        let t_norm1 = host.task_pool.SHTaskPoolQueueTask(
            TaskPoolPriority::Normal,
            "enum",
            "dir-1",
            None,
        );
        let t_high = host.task_pool.SHTaskPoolQueueTask(
            TaskPoolPriority::High,
            "input",
            "click-1",
            None,
        );
        let t_norm2 = host.task_pool.SHTaskPoolQueueTask(
            TaskPoolPriority::Normal,
            "enum",
            "dir-2",
            None,
        );
        // Deduplicating an existing key upgrades priority and updates payload.
        let t_dedup = host.task_pool.SHTaskPoolQueueTask(
            TaskPoolPriority::High,
            "thumbnail",
            "thumb-a-v2",
            Some("thumb:a"),
        );
        assert_eq!(t_dedup, t_low);
        assert_eq!(host.task_pool.pending_len(), 4);

        let drained = host.task_pool.SHTaskPoolDrain(None);
        assert_eq!(drained.len(), 4);
        // Both High tasks come first in FIFO order of original enqueue (t_low was seq 1, t_high seq 3).
        assert_eq!(drained[0].task_id, t_low);
        assert_eq!(drained[0].payload, "thumb-a-v2");
        assert_eq!(drained[1].task_id, t_high);
        assert_eq!(drained[2].task_id, t_norm1);
        assert_eq!(drained[3].task_id, t_norm2);
        assert_eq!(host.task_pool.completed_count(), 4);
    }
}
