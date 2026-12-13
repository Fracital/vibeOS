#![forbid(unsafe_code)]

//! Wave 224: Clean, independent 1:1 Rust implementation of NT 5.1 `shell32`
//! Namespace (`idlist.cpp`), Recycle Bin (`bitbuck.h`, `bitbuck.c`),
//! `SHFileOperation` (`copy.h`, `copy.c`), and `ShellExecuteEx` /
//! `AssocQueryString` (`shlexec.h`, `shlexec2.c`, `fassoc.cpp`).
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.
//!
//! Submodules:
//! - [`pidl_namespace`]: `SHITEMID`, `ITEMIDLIST`/`Pidl`, PIDL algebra
//!   (`ILCombine`, `ILClone`, `ILFindLastID`, `ILRemoveLastID`, `ILIsEqual`),
//!   `CSIDL_*` resolution, and `ShellNamespace` (`IShellFolder`).
//! - [`bitbucket`]: NT 5.1 `BitBucket` with exact `INFO2` binary format,
//!   modern `$I`/`$R` metadata, `recycle_file`, `restore_file`,
//!   `empty_recycle_bin`, and `sh_query_recycle_bin`.
//! - [`fileop_exec`]: `SHFileOperation` (`FO_MOVE`, `FO_COPY`, `FO_DELETE`,
//!   `FO_RENAME`, undo stack), `ShellExecuteEx`, and `AssocQueryString`.

extern crate alloc;

pub mod bitbucket;
pub mod fileop_exec;
pub mod pidl_namespace;

pub use bitbucket::{
    deleted_file_name_from_parts, drive_char, drive_id_from_path, BbDataEntryW, BbDataHeader,
    BitBucket, BitBucketError, DollarIMetadata, DriveBucketConfig, Info2Database, RecycledItem,
    RestoredItem, ShQueryRbInfo, BBDATAENTRYA_SIZE, BBDATAENTRYW_SIZE, BBDATAHEADER_SIZE,
    BBDELETE_CANCELLED, BBDELETE_CANNOT_DELETE, BBDELETE_FORCE_NUKE, BBDELETE_NUKE_OFFLINE,
    BBDELETE_PATH_TOO_LONG, BBDELETE_SIZE_TOO_BIG, BBDELETE_SUCCESS, BBDELETE_UNKNOWN_ERROR,
    BITBUCKET_FINAL_VERSION, BITBUCKET_NT4_VERSION, BITBUCKET_WIN95_VERSION,
    BITBUCKET_WIN98IE4INT_VERSION, DOLLAR_I_V1_SIZE, DOLLAR_I_VERSION_1, DOLLAR_I_VERSION_2,
    MAX_BITBUCKETS, MAX_DRIVES, MAX_PATH, SERVER_DRIVE, SHERB_NOCONFIRMATION,
    SHERB_NOPROGRESSUI, SHERB_NOSOUND,
};
pub use fileop_exec::{
    shell_execute_ex, AssocRegistry, FileAssociation, ShFileOpResult, ShFileOpStruct,
    ShNameMapping, ShellExecuteAction, ShellExecuteInfo, ShellExecuteResult, ShellFileOpEngine,
    UndoRecord, UndoStep, ASSOCF_IGNOREBASECLASS, ASSOCF_INIT_BYEXENAME,
    ASSOCF_INIT_DEFAULTTOFOLDER, ASSOCF_INIT_DEFAULTTOSTAR, ASSOCF_INIT_NOREMAPCLSID,
    ASSOCF_NOFIXUPS, ASSOCF_NONE, ASSOCF_NOTRUNCATE, ASSOCF_NOUSERSETTINGS, ASSOCF_REMAPRUNDLL,
    ASSOCF_VERIFY, ASSOCSTR_COMMAND, ASSOCSTR_CONTENTTYPE, ASSOCSTR_DEFAULTICON,
    ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME, ASSOCSTR_FRIENDLYDOCNAME, ASSOCSTR_NOOPEN,
    DE_ACCESSDENIEDSRC, DE_COMPRESSEDVOLUME, DE_DESTSAMETREE, DE_DESTSUBTREE, DE_DIFFDIR,
    DE_FILEDESTISFLD, DE_FILENAMETOOLONG, DE_FLDDESTISFILE, DE_INVALIDFILES, DE_MANYDEST,
    DE_MANYSRC1DEST, DE_PATHTODEEP, DE_ROOTDIR, DE_SAMEFILE, DE_SUCCESS, DE_WINDOWSFILE,
    ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_PARAMETER, FOF_ALLOWUNDO,
    FOF_CONFIRMMOUSE, FOF_FILESONLY, FOF_MULTIDESTFILES, FOF_NOCONFIRMATION, FOF_NOCONFIRMMKDIR,
    FOF_NOCOPYSECURITYATTRIBS, FOF_NOERRORUI, FOF_NORECURSEREPARSE, FOF_NORECURSION,
    FOF_NO_CONNECTED_ELEMENTS, FOF_RENAMEONCOLLISION, FOF_SILENT, FOF_SIMPLEPROGRESS,
    FOF_WANTMAPPINGHANDLE, FOF_WANTNUKEWARNING, FO_COPY, FO_DELETE, FO_MOVE, FO_RENAME,
    SEE_MASK_ASYNCOK, SEE_MASK_CLASSKEY, SEE_MASK_CLASSNAME, SEE_MASK_CONNECTNETDRV,
    SEE_MASK_DOENVSUBST, SEE_MASK_FLAG_DDEWAIT, SEE_MASK_FLAG_NO_UI, SEE_MASK_HMONITOR,
    SEE_MASK_HOTKEY, SEE_MASK_ICON, SEE_MASK_IDLIST, SEE_MASK_INVOKEIDLIST,
    SEE_MASK_NOCLOSEPROCESS, SEE_MASK_NOZONECHECKS, SEE_MASK_NO_CONSOLE, SEE_MASK_UNICODE,
    SE_ERR_ACCESSDENIED, SE_ERR_ASSOCINCOMPLETE, SE_ERR_DDEBUSY, SE_ERR_DDEFAIL,
    SE_ERR_DDETIMEOUT, SE_ERR_DLLNOTFOUND, SE_ERR_FNF, SE_ERR_NOASSOC, SE_ERR_OOM, SE_ERR_PNF,
    SE_ERR_SHARE, SE_HINST_SUCCESS, SW_HIDE, SW_SHOW, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED,
    SW_SHOWNORMAL,
};
pub use pidl_namespace::{
    il_append_id, il_clone, il_clone_first, il_combine, il_find_child, il_find_last_id,
    il_get_next, il_get_size, il_get_size_and_depth, il_is_empty, il_is_equal, il_is_parent,
    il_remove_last_id, sh_is_valid_pidl, ItemIdList, NamespaceError, NamespaceNode,
    NamespaceNodeKind, Pidl, PidlError, ShItemId, ShellNamespace, CLSID_CONTROL_PANEL,
    CLSID_MY_COMPUTER, CLSID_MY_DOCUMENTS, CLSID_NETWORK_PLACES, CLSID_RECYCLE_BIN,
    CSIDL_APPDATA, CSIDL_BITBUCKET, CSIDL_COMMON_APPDATA, CSIDL_COMMON_DESKTOPDIRECTORY,
    CSIDL_COMMON_DOCUMENTS, CSIDL_COMMON_PROGRAMS, CSIDL_COMMON_STARTMENU, CSIDL_COMMON_STARTUP,
    CSIDL_CONTROLS, CSIDL_DESKTOP, CSIDL_DESKTOPDIRECTORY, CSIDL_DRIVES, CSIDL_FAVORITES,
    CSIDL_FLAG_CREATE, CSIDL_FLAG_DONT_VERIFY, CSIDL_FLAG_MASK, CSIDL_FLAG_NO_ALIAS,
    CSIDL_FLAG_PER_USER_INIT, CSIDL_FONTS, CSIDL_INTERNET, CSIDL_LOCAL_APPDATA,
    CSIDL_MYDOCUMENTS, CSIDL_MYMUSIC, CSIDL_MYPICTURES, CSIDL_MYVIDEO, CSIDL_NETHOOD,
    CSIDL_NETWORK, CSIDL_PERSONAL, CSIDL_PRINTERS, CSIDL_PRINTHOOD, CSIDL_PROFILE,
    CSIDL_PROGRAMS, CSIDL_PROGRAM_FILES, CSIDL_PROGRAM_FILES_COMMON, CSIDL_RECENT, CSIDL_SENDTO,
    CSIDL_STARTMENU, CSIDL_STARTUP, CSIDL_SYSTEM, CSIDL_TEMPLATES, CSIDL_WINDOWS, SFGAO_CANCOPY,
    SFGAO_CANDELETE, SFGAO_CANLINK, SFGAO_CANMOVE, SFGAO_CANRENAME, SFGAO_DROPTARGET,
    SFGAO_FILESYSANCESTOR, SFGAO_FILESYSTEM, SFGAO_FOLDER, SFGAO_HASPROPSHEET,
    SFGAO_HASSUBFOLDER, SFGAO_HIDDEN, SFGAO_LINK, SFGAO_READONLY, SFGAO_SHARE, SFGAO_STORAGE,
    SHCONTF_FOLDERS, SHCONTF_INCLUDEHIDDEN, SHCONTF_INIT_ON_FIRST_NEXT, SHCONTF_NONFOLDERS,
    SHCONTF_STORAGE, SHGDN_FORADDRESSBAR, SHGDN_FOREDITING, SHGDN_FORPARSING, SHGDN_INFOLDER,
    SHGDN_NORMAL, SHID_COMPUTER_FIXED, SHID_FS_DIRECTORY, SHID_FS_FILE, SHID_ROOT_REGITEM,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::String;
    use alloc::vec;
    use alloc::vec::Vec;

    // -----------------------------------------------------------------------
    // 1. PIDL algebra tests
    // -----------------------------------------------------------------------

    #[test]
    fn pidl_wire_roundtrip_and_algebra() {
        let empty = Pidl::empty();
        assert!(il_is_empty(&empty));
        assert_eq!(il_get_size(&empty), 2);
        assert_eq!(empty.to_bytes(), vec![0u8, 0u8]);
        assert!(sh_is_valid_pidl(&empty.to_bytes()));

        let mc = Pidl::from_item(ShItemId::typed(SHID_ROOT_REGITEM, CLSID_MY_COMPUTER));
        let drv = Pidl::from_item(ShItemId::typed(SHID_COMPUTER_FIXED, "C:\\"));
        let win = Pidl::from_item(ShItemId::typed(SHID_FS_DIRECTORY, "WINDOWS"));
        let note = Pidl::from_item(ShItemId::typed(SHID_FS_FILE, "notepad.exe"));

        let c_root = il_combine(Some(&mc), Some(&drv)).unwrap();
        let c_win = il_combine(Some(&c_root), Some(&win)).unwrap();
        let full = il_combine(Some(&c_win), Some(&note)).unwrap();

        assert_eq!(full.depth(), 4);
        assert_eq!(il_combine(None, None), None);
        assert_eq!(il_combine(Some(&mc), None), Some(il_clone(&mc)));
        assert_eq!(il_combine(None, Some(&drv)), Some(il_clone(&drv)));

        // Binary wire round-trip
        let wire = full.to_bytes();
        assert_eq!(wire.len(), il_get_size(&full));
        assert!(sh_is_valid_pidl(&wire));
        let parsed = Pidl::from_bytes(&wire).unwrap();
        assert!(il_is_equal(&full, &parsed));

        // Case-insensitive canonical equality for filesystem items
        let full_lower = il_combine(
            Some(&c_root),
            Some(&Pidl::from_items(vec![
                ShItemId::typed(SHID_FS_DIRECTORY, "windows"),
                ShItemId::typed(SHID_FS_FILE, "NOTEPAD.EXE"),
            ])),
        )
        .unwrap();
        assert!(il_is_equal(&full, &full_lower));

        // ILFindLastID, ILCloneFirst, ILGetNext, ILIsParent, ILFindChild
        assert!(il_is_equal(&il_find_last_id(&full), &note));
        assert!(il_is_equal(&il_clone_first(&full), &mc));
        let next = il_get_next(&full).unwrap();
        assert_eq!(next.depth(), 3);
        assert!(il_is_parent(&c_root, &full, false));
        assert!(!il_is_parent(&c_root, &full, true));
        assert!(il_is_parent(&c_win, &full, true));
        let rel = il_find_child(&c_root, &full).unwrap();
        assert_eq!(rel.depth(), 2);
        assert!(il_is_equal(&il_find_last_id(&rel), &note));

        // ILRemoveLastID
        let mut trimmed = il_clone(&full);
        assert!(il_remove_last_id(&mut trimmed));
        assert!(il_is_equal(&trimmed, &c_win));
        assert!(il_remove_last_id(&mut trimmed));
        assert!(il_is_equal(&trimmed, &c_root));
        let mut e = Pidl::empty();
        assert!(!il_remove_last_id(&mut e));
    }

    // -----------------------------------------------------------------------
    // 2. CSIDL resolution & ShellNamespace (IShellFolder) tests
    // -----------------------------------------------------------------------

    #[test]
    fn csidl_resolution_and_shell_namespace_enum() {
        let mut ns = ShellNamespace::new("vida");

        assert_eq!(
            ns.sh_get_folder_path(CSIDL_DESKTOP).unwrap(),
            "C:\\Documents and Settings\\vida\\Desktop"
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_PERSONAL).unwrap(),
            "C:\\Documents and Settings\\vida\\My Documents"
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_WINDOWS).unwrap(),
            "C:\\WINDOWS"
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_SYSTEM).unwrap(),
            "C:\\WINDOWS\\system32"
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_PROGRAM_FILES).unwrap(),
            "C:\\Program Files"
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_APPDATA).unwrap(),
            "C:\\Documents and Settings\\vida\\Application Data"
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_DRIVES).unwrap(),
            format!("::{}", CLSID_MY_COMPUTER)
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_BITBUCKET).unwrap(),
            format!("::{}", CLSID_RECYCLE_BIN)
        );
        assert_eq!(
            ns.sh_get_folder_path(CSIDL_CONTROLS).unwrap(),
            format!("::{}::{}", CLSID_MY_COMPUTER, CLSID_CONTROL_PANEL)
        );

        // Special folder PIDLs and GetDisplayNameOf
        let desk_pidl = ns.sh_get_special_folder_location(CSIDL_DESKTOP).unwrap();
        assert!(il_is_empty(&desk_pidl));
        assert_eq!(
            ns.get_display_name_of(&desk_pidl, SHGDN_NORMAL).unwrap(),
            "Desktop"
        );

        let controls_pidl = ns.sh_get_special_folder_location(CSIDL_CONTROLS).unwrap();
        assert_eq!(controls_pidl.depth(), 2);
        assert_eq!(
            ns.get_display_name_of(&controls_pidl, SHGDN_NORMAL).unwrap(),
            "Control Panel"
        );

        let sys_pidl = ns.sh_get_special_folder_location(CSIDL_SYSTEM).unwrap();
        assert_eq!(
            ns.get_display_name_of(&sys_pidl, SHGDN_FORPARSING).unwrap(),
            "C:\\WINDOWS\\system32"
        );
        assert_eq!(
            ns.get_display_name_of(&sys_pidl, SHGDN_INFOLDER).unwrap(),
            "system32"
        );

        // Create visible + hidden files and verify SHCONTF filtering
        ns.create_file("C:\\WINDOWS\\readme.txt", b"hello".to_vec(), false)
            .unwrap();
        ns.create_file("C:\\WINDOWS\\hidden.ini", b"secret".to_vec(), false)
            .unwrap();
        ns.set_hidden("C:\\WINDOWS\\hidden.ini", true).unwrap();

        let win_pidl = ns.parse_display_name("C:\\WINDOWS").unwrap();
        let folders_only = ns.enum_objects(&win_pidl, SHCONTF_FOLDERS).unwrap();
        assert!(folders_only.iter().any(|p| {
            ns.get_display_name_of(p, SHGDN_INFOLDER).unwrap() == "system32"
        }));
        assert!(!folders_only.iter().any(|p| {
            ns.get_display_name_of(p, SHGDN_INFOLDER).unwrap() == "readme.txt"
        }));

        let visible_files = ns.enum_objects(&win_pidl, SHCONTF_NONFOLDERS).unwrap();
        assert_eq!(visible_files.len(), 1);
        assert_eq!(
            ns.get_display_name_of(&visible_files[0], SHGDN_INFOLDER)
                .unwrap(),
            "readme.txt"
        );

        let all_files = ns
            .enum_objects(&win_pidl, SHCONTF_NONFOLDERS | SHCONTF_INCLUDEHIDDEN)
            .unwrap();
        assert_eq!(all_files.len(), 2);
    }

    // -----------------------------------------------------------------------
    // 3. Recycle Bin (BitBucket INFO2 + $I/$R) tests
    // -----------------------------------------------------------------------

    #[test]
    fn bitbucket_info2_binary_dollar_i_restore_and_empty() {
        let mut bb = BitBucket::new();
        let ft1 = 126_484_416_000_000_000u64;
        let ft2 = ft1 + 50_000_000;

        let r1 = bb
            .recycle_file("C:\\docs\\report.txt", b"hello xp".to_vec(), false, ft1)
            .unwrap();
        let r2 = bb
            .recycle_file("D:\\pics\\logo.png", vec![0x89, 0x50, 0x4E, 0x47], false, ft2)
            .unwrap();

        assert_eq!(r1.info2_entry.deleted_file_name(), "Dc1.txt");
        assert_eq!(r2.info2_entry.deleted_file_name(), "Dd2.png");
        assert_eq!(r1.dollar_i_name, "$I000001.txt");
        assert_eq!(r1.dollar_r_name, "$R000001.txt");

        // SHQueryRecycleBin global and per-drive
        let q_all = bb.sh_query_recycle_bin(None);
        assert_eq!(q_all.i64_num_items, 2);
        assert_eq!(q_all.i64_size, 12);

        let q_c = bb.sh_query_recycle_bin(Some("C:\\"));
        assert_eq!(q_c.i64_num_items, 1);
        assert_eq!(q_c.i64_size, 8);

        // Exact INFO2 binary serialize & parse round-trip
        let db = bb.export_info2(Some(2));
        let raw = db.to_bytes();
        assert_eq!(raw.len(), BBDATAHEADER_SIZE + BBDATAENTRYW_SIZE);
        let parsed = Info2Database::from_bytes(&raw).unwrap();
        assert_eq!(parsed.header.id_version, BITBUCKET_FINAL_VERSION);
        assert_eq!(parsed.header.c_files, 1);
        assert_eq!(parsed.header.cb_data_entry_size as usize, BBDATAENTRYW_SIZE);
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].sz_original, "C:\\docs\\report.txt");
        assert_eq!(parsed.entries[0].deletion_filetime, ft1);
        assert!(!parsed.entries[0].is_deleted);

        // Modern $I metadata v1 and v2 round-trip
        let v2_bytes = r1.dollar_i_meta.to_bytes().unwrap();
        let v2_parsed = DollarIMetadata::from_bytes(&v2_bytes).unwrap();
        assert_eq!(v2_parsed, r1.dollar_i_meta);

        let v1_meta = DollarIMetadata {
            version: DOLLAR_I_VERSION_1,
            original_size: 4096,
            deletion_filetime: ft2,
            original_path: String::from("C:\\old\\vista.bin"),
        };
        let v1_bytes = v1_meta.to_bytes().unwrap();
        assert_eq!(v1_bytes.len(), DOLLAR_I_V1_SIZE);
        assert_eq!(DollarIMetadata::from_bytes(&v1_bytes).unwrap(), v1_meta);

        // Restore item 1 and verify INFO2 tombstone is emitted
        let restored = bb.restore_file(r1.info2_entry.i_index).unwrap();
        assert_eq!(restored.original_path, "C:\\docs\\report.txt");
        assert_eq!(restored.data, b"hello xp");

        let db_after_restore = bb.export_info2(Some(2));
        assert_eq!(db_after_restore.header.c_files, 0);
        assert_eq!(db_after_restore.entries.len(), 1);
        assert!(db_after_restore.entries[0].is_deleted);
        let reparsed = Info2Database::from_bytes(&db_after_restore.to_bytes()).unwrap();
        assert!(reparsed.entries[0].is_deleted);

        // Empty Recycle Bin
        let purged = bb.empty_recycle_bin(None, SHERB_NOCONFIRMATION | SHERB_NOSOUND);
        assert_eq!(purged, 1);
        let q_empty = bb.sh_query_recycle_bin(None);
        assert_eq!(q_empty.i64_num_items, 0);
        assert_eq!(q_empty.i64_size, 0);
    }

    // -----------------------------------------------------------------------
    // 4. SHFileOperation copy/move/rename/delete/undo tests
    // -----------------------------------------------------------------------

    #[test]
    fn sh_file_operation_copy_move_rename_delete_and_undo() {
        let mut ns = ShellNamespace::new("Administrator");
        let mut bb = BitBucket::new();
        let mut engine = ShellFileOpEngine::new();

        ns.create_file("C:\\work\\alpha.txt", b"payload-a".to_vec(), true)
            .unwrap();
        ns.create_folder_all("C:\\dest").unwrap();

        // FO_COPY with collision rename + mapping + undo
        let cp1 = engine.sh_file_operation(
            &mut ns,
            &mut bb,
            &ShFileOpStruct {
                w_func: FO_COPY,
                from: vec![String::from("C:\\work\\alpha.txt")],
                to: vec![String::from("C:\\work\\alpha.txt")],
                f_flags: FOF_RENAMEONCOLLISION | FOF_WANTMAPPINGHANDLE | FOF_ALLOWUNDO,
                progress_title: None,
            },
        );
        assert_eq!(cp1.error_code, DE_SUCCESS);
        assert_eq!(cp1.name_mappings.len(), 1);
        assert_eq!(cp1.name_mappings[0].new_path, "C:\\work\\Copy of alpha.txt");
        assert_eq!(
            ns.read_file("C:\\work\\Copy of alpha.txt"),
            Some(b"payload-a".as_slice())
        );

        // Undo copy removes the copied file
        assert!(engine.undo_last(&mut ns, &mut bb));
        assert!(!ns.exists("C:\\work\\Copy of alpha.txt"));

        // FO_RENAME within same directory + undo
        let ren_bad = engine.sh_file_operation(
            &mut ns,
            &mut bb,
            &ShFileOpStruct {
                w_func: FO_RENAME,
                from: vec![String::from("C:\\work\\alpha.txt")],
                to: vec![String::from("C:\\dest\\beta.txt")],
                f_flags: FOF_NOCONFIRMATION,
                progress_title: None,
            },
        );
        assert_eq!(ren_bad.error_code, DE_DIFFDIR);

        let ren_ok = engine.sh_file_operation(
            &mut ns,
            &mut bb,
            &ShFileOpStruct {
                w_func: FO_RENAME,
                from: vec![String::from("C:\\work\\alpha.txt")],
                to: vec![String::from("C:\\work\\beta.txt")],
                f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION,
                progress_title: None,
            },
        );
        assert_eq!(ren_ok.error_code, DE_SUCCESS);
        assert!(!ns.exists("C:\\work\\alpha.txt"));
        assert!(ns.exists("C:\\work\\beta.txt"));

        // FO_MOVE into C:\dest + undo
        let mv = engine.sh_file_operation(
            &mut ns,
            &mut bb,
            &ShFileOpStruct {
                w_func: FO_MOVE,
                from: vec![String::from("C:\\work\\beta.txt")],
                to: vec![String::from("C:\\dest")],
                f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION,
                progress_title: None,
            },
        );
        assert_eq!(mv.error_code, DE_SUCCESS);
        assert!(!ns.exists("C:\\work\\beta.txt"));
        assert_eq!(
            ns.read_file("C:\\dest\\beta.txt"),
            Some(b"payload-a".as_slice())
        );

        // FO_DELETE with FOF_ALLOWUNDO sends to BitBucket, then undo restores it
        let del = engine.sh_file_operation(
            &mut ns,
            &mut bb,
            &ShFileOpStruct {
                w_func: FO_DELETE,
                from: vec![String::from("C:\\dest\\beta.txt")],
                to: Vec::new(),
                f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION,
                progress_title: None,
            },
        );
        assert_eq!(del.error_code, DE_SUCCESS);
        assert!(!ns.exists("C:\\dest\\beta.txt"));
        assert_eq!(bb.sh_query_recycle_bin(None).i64_num_items, 1);

        // Unwind entire undo stack: delete -> move -> rename
        assert!(engine.undo_last(&mut ns, &mut bb));
        assert!(ns.exists("C:\\dest\\beta.txt"));
        assert_eq!(bb.sh_query_recycle_bin(None).i64_num_items, 0);

        assert!(engine.undo_last(&mut ns, &mut bb));
        assert!(ns.exists("C:\\work\\beta.txt"));

        assert!(engine.undo_last(&mut ns, &mut bb));
        assert!(ns.exists("C:\\work\\alpha.txt"));
        assert_eq!(engine.undo_depth(), 0);
    }

    // -----------------------------------------------------------------------
    // 5. AssocQueryString & ShellExecuteEx tests
    // -----------------------------------------------------------------------

    #[test]
    fn assoc_query_string_and_shell_execute_ex() {
        let mut ns = ShellNamespace::new("Administrator");
        ns.create_file("C:\\notes.txt", b"hi".to_vec(), false)
            .unwrap();
        let assocs = AssocRegistry::new_nt51_defaults();

        // Required NT 5.1 extension mappings
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".txt", Some("open"))
                .unwrap(),
            "notepad.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".bmp", Some("open"))
                .unwrap(),
            "mspaint.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".png", Some("edit"))
                .unwrap(),
            "mspaint.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".bat", Some("open"))
                .unwrap(),
            "cmd.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".cmd", Some("open"))
                .unwrap(),
            "cmd.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".ps1", Some("open"))
                .unwrap(),
            "powershell.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".reg", Some("open"))
                .unwrap(),
            "regedit.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".rtf", Some("open"))
                .unwrap(),
            "wordpad.exe"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".exe", Some("open"))
                .unwrap(),
            "%1"
        );
        assert_eq!(
            assocs
                .assoc_query_string(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ".com", Some("open"))
                .unwrap(),
            "%1"
        );

        // ShellExecuteEx: open .txt
        let res_open = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                file: String::from("C:\\notes.txt"),
                ..Default::default()
            },
        );
        assert!(res_open.succeeded);
        assert!(res_open.h_inst_app > 32);
        assert_eq!(
            res_open.action,
            Some(ShellExecuteAction::LaunchProcess {
                executable: String::from("notepad.exe"),
                command_line: String::from("notepad.exe \"C:\\notes.txt\""),
                working_dir: String::from("C:\\"),
                n_show: SW_SHOWNORMAL,
                elevated: false,
            })
        );

        // ShellExecuteEx: print .txt
        let res_print = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                verb: Some(String::from("print")),
                file: String::from("C:\\notes.txt"),
                ..Default::default()
            },
        );
        assert!(res_print.succeeded);
        assert_eq!(
            res_print.action,
            Some(ShellExecuteAction::LaunchProcess {
                executable: String::from("notepad.exe"),
                command_line: String::from("notepad.exe /p \"C:\\notes.txt\""),
                working_dir: String::from("C:\\"),
                n_show: SW_SHOWNORMAL,
                elevated: false,
            })
        );

        // ShellExecuteEx: direct .exe with runas
        let res_runas = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                verb: Some(String::from("runas")),
                file: String::from("C:\\WINDOWS\\system32\\cmd.exe"),
                parameters: Some(String::from("/k ver")),
                ..Default::default()
            },
        );
        assert!(res_runas.succeeded);
        assert_eq!(
            res_runas.action,
            Some(ShellExecuteAction::LaunchProcess {
                executable: String::from("C:\\WINDOWS\\system32\\cmd.exe"),
                command_line: String::from("\"C:\\WINDOWS\\system32\\cmd.exe\" /k ver"),
                working_dir: String::from("C:\\WINDOWS\\system32"),
                n_show: SW_SHOWNORMAL,
                elevated: true,
            })
        );

        // ShellExecuteEx: explore, find, properties, and SEE_MASK_IDLIST
        let res_explore = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                verb: Some(String::from("explore")),
                file: String::from("C:\\WINDOWS"),
                ..Default::default()
            },
        );
        assert!(res_explore.succeeded);
        assert_eq!(
            res_explore.action,
            Some(ShellExecuteAction::LaunchProcess {
                executable: String::from("explorer.exe"),
                command_line: String::from("explorer.exe /e,\"C:\\WINDOWS\""),
                working_dir: String::from("C:\\"),
                n_show: SW_SHOWNORMAL,
                elevated: false,
            })
        );

        let res_find = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                verb: Some(String::from("find")),
                file: String::from("C:\\WINDOWS"),
                ..Default::default()
            },
        );
        assert_eq!(
            res_find.action,
            Some(ShellExecuteAction::OpenSearch {
                target_dir: String::from("C:\\WINDOWS"),
            })
        );

        let res_props = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                verb: Some(String::from("properties")),
                file: String::from("C:\\notes.txt"),
                ..Default::default()
            },
        );
        assert_eq!(
            res_props.action,
            Some(ShellExecuteAction::ShowProperties {
                target: String::from("C:\\notes.txt"),
            })
        );

        // PIDL-based execution
        let notes_pidl = ns.parse_display_name("C:\\notes.txt").unwrap();
        let res_pidl = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                f_mask: SEE_MASK_INVOKEIDLIST,
                verb: Some(String::from("edit")),
                pidl: Some(notes_pidl),
                ..Default::default()
            },
        );
        assert!(res_pidl.succeeded);

        // Unknown extension returns SE_ERR_NOASSOC
        let res_unknown = shell_execute_ex(
            &ns,
            &assocs,
            &ShellExecuteInfo {
                file: String::from("C:\\mystery.zzz"),
                ..Default::default()
            },
        );
        assert!(!res_unknown.succeeded);
        assert_eq!(res_unknown.h_inst_app, SE_ERR_NOASSOC);
    }
}
