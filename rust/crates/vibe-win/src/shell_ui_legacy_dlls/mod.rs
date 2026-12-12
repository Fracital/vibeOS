#![forbid(unsafe_code)]

//! Legacy Windows shell, DirectUI, debug helper, multi-language, and browser DLLs:
//! `shdocvw.dll`, `ntshrui.dll`, `browseui.dll`, `imagehlp.dll`, `dbghelp.dll`,
//! `mlang.dll`, `msctf.dll`, `dui70.dll`, `duser.dll`, `explorerframe.dll`,
//! `thumbcache.dll`, `themeui.dll`, `stobject.dll`, and `actxprxy.dll`.

pub mod dbghelp_mlang_ctf;
pub mod shell_dui_browse;

pub use dbghelp_mlang_ctf::{
    CtfThreadMgr, DbgHelpError, DetectEncodingInfo, ImageHlpDbgHelp, LoadedModule, MLangCtfHost,
    MimeCodePageInfo, MultiLanguage2, PeChecksumResult, StackFrame64, SymbolInfo, TfComposition,
    TfLanguageProfile, checksum_mapped_file, minidump_type, symopt_flags, undecorate_symbol_name,
    undname_flags, update_pe_checksum,
};
pub use shell_dui_browse::{
    ActXProxyRegistry, ActXProxyStubEntry, AutoComplete2, AutoCompleteResult, BorderDock,
    DUserGadget, DirectUiEngine, DuiElement, DuiLayoutKind, DuiParseError, DuiPropertyValue,
    DuiRect, DuiStyleRule, DuiXmlParser, NameSpaceTreeControl, NameSpaceTreeNode, NtShrUiState,
    ProgressDialog, ReadyState, ShDocVwBrowseUi, ShareAce, ShellExtensionsHost, SmbShare,
    SysTrayObject, ThemeFile, ThumbnailCache, ThumbnailEntry, ThumbnailKey, UrlHistoryEntry,
    WebBrowser2State, aco_flags, progdlg_flags, share_access, wts_flags,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn make_synthetic_pe(size: usize, e_lfanew: usize, pe32_plus: bool) -> Vec<u8> {
        let mut img = vec![0u8; size];
        img[0] = b'M';
        img[1] = b'Z';
        img[0x3C..0x40].copy_from_slice(&(e_lfanew as u32).to_le_bytes());
        img[e_lfanew..e_lfanew + 4].copy_from_slice(b"PE\0\0");
        let magic: u16 = if pe32_plus { 0x020B } else { 0x010B };
        img[e_lfanew + 24..e_lfanew + 26].copy_from_slice(&magic.to_le_bytes());
        // Seed deterministic payload bytes after headers
        for (i, b) in img.iter_mut().enumerate().skip(e_lfanew + 128) {
            *b = ((i * 37 + 11) & 0xFF) as u8;
        }
        img
    }

    #[test]
    fn test_checksum_mapped_file_exact_and_roundtrip() {
        let mut pe = make_synthetic_pe(515, 0x80, true);
        let initial = checksum_mapped_file(&pe).expect("valid PE32+");
        assert_eq!(initial.header_sum, 0);
        assert_eq!(initial.checksum_offset, 0x80 + 88);
        assert_ne!(initial.check_sum, 0);

        // Manually verify 16-bit folded carry sum + file length (skipping checksum field)
        let mut expected: u32 = 0;
        let mut off = 0usize;
        while off < pe.len() {
            let lo = if off >= initial.checksum_offset && off < initial.checksum_offset + 4 {
                0
            } else {
                pe[off]
            };
            let hi = if off + 1 >= pe.len()
                || (off + 1 >= initial.checksum_offset && off + 1 < initial.checksum_offset + 4)
            {
                0
            } else {
                pe[off + 1]
            };
            expected += u16::from_le_bytes([lo, hi]) as u32;
            expected = (expected & 0xFFFF) + (expected >> 16);
            off += 2;
        }
        expected = (expected & 0xFFFF) + (expected >> 16);
        expected = expected.wrapping_add(pe.len() as u32);
        assert_eq!(initial.check_sum, expected);

        // Updating header must make header_sum == check_sum on subsequent calls
        let updated = update_pe_checksum(&mut pe).expect("update checksum");
        assert_eq!(updated.header_sum, expected);
        let recheck = checksum_mapped_file(&pe).expect("recheck");
        assert_eq!(recheck.header_sum, recheck.check_sum);
        assert_eq!(recheck.check_sum, expected);
    }

    #[test]
    fn test_undecorate_symbol_name_msvc() {
        assert_eq!(
            undecorate_symbol_name("?foo@@YAHH@Z", undname_flags::UNDNAME_COMPLETE),
            "int __cdecl foo(int)"
        );
        assert_eq!(
            undecorate_symbol_name("?foo@@YAHH@Z", undname_flags::UNDNAME_NAME_ONLY),
            "foo"
        );
        assert_eq!(
            undecorate_symbol_name("?Bar@Foo@@QEAAXPEBDH@Z", undname_flags::UNDNAME_COMPLETE),
            "public: void __cdecl Foo::Bar(char const *, int)"
        );
        assert_eq!(
            undecorate_symbol_name("??0Widget@@QEAA@XZ", undname_flags::UNDNAME_COMPLETE),
            "public: __cdecl Widget::Widget(void)"
        );
        assert_eq!(
            undecorate_symbol_name("CreateFileW", undname_flags::UNDNAME_COMPLETE),
            "CreateFileW"
        );
    }

    #[test]
    fn test_dbghelp_symbols_stackwalk_and_minidump() {
        let mut dbg = ImageHlpDbgHelp::default();
        dbg.sym_initialize(Some(r"srv*C:\Symbols"));
        dbg.sym_set_options(symopt_flags::SYMOPT_UNDNAME | symopt_flags::SYMOPT_CASE_INSENSITIVE);
        dbg.sym_load_module_ex_w(
            r"C:\Windows\System32\shell32.dll",
            "shell32",
            0x7FF8_0000_0000,
            0x20_0000,
            0x6500_1234,
            0x0012_3456,
        )
        .expect("load module");
        dbg.sym_add_symbol(0x7FF8_0000_0000, "?foo@@YAHH@Z", 0x7FF8_0001_1000, 0x80)
            .expect("add symbol");

        let (sym, disp) = dbg
            .sym_from_addr(0x7FF8_0001_1024)
            .expect("resolve address");
        assert_eq!(sym.name, "foo");
        assert_eq!(disp, 0x24);

        let by_name = dbg
            .sym_from_name("SHELL32!?foo@@YAHH@Z")
            .expect("lookup by module!name");
        assert_eq!(by_name.address, 0x7FF8_0001_1000);

        // Synthetic 64-bit RBP stack chain: frame0 at 0x1000 -> frame1 at 0x1040 -> 0
        let mut mem = [0u8; 0x200];
        let base = 0x1000u64;
        mem[0x00..0x08].copy_from_slice(&0x1040u64.to_le_bytes());
        mem[0x08..0x10].copy_from_slice(&0x7FF8_0001_1010u64.to_le_bytes());
        mem[0x40..0x48].copy_from_slice(&0u64.to_le_bytes());
        mem[0x48..0x50].copy_from_slice(&0x7FF8_0001_2020u64.to_le_bytes());

        let mut frame = StackFrame64 {
            addr_pc: 0x7FF8_0001_1000,
            addr_frame: 0x1000,
            ..Default::default()
        };
        let reader = |addr: u64, dst: &mut [u8]| -> bool {
            let Some(off) = addr.checked_sub(base) else {
                return false;
            };
            let end = off as usize + dst.len();
            if end > mem.len() {
                return false;
            }
            dst.copy_from_slice(&mem[off as usize..end]);
            true
        };
        assert!(dbg.stack_walk64(true, &mut frame, reader));
        assert_eq!(frame.addr_pc, 0x7FF8_0001_1010);
        assert_eq!(frame.addr_frame, 0x1040);
        assert!(dbg.stack_walk64(true, &mut frame, reader));
        assert_eq!(frame.addr_pc, 0x7FF8_0001_2020);
        assert_eq!(frame.addr_frame, 0);
        assert!(!dbg.stack_walk64(true, &mut frame, reader));

        // Minidump header & stream directory check
        let dump = dbg.minidump_write_dump(0x6600_0000, minidump_type::MINI_DUMP_NORMAL, 9, 8);
        assert_eq!(&dump[0..4], b"MDMP");
        assert_eq!(u32::from_le_bytes(dump[8..12].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(dump[12..16].try_into().unwrap()), 32);
        assert!(dbg.sym_cleanup());
    }

    #[test]
    fn test_dui_xml_parser_layout_and_duser_gadgets() {
        let xml = r#"
        <duixml>
          <stylesheets>
            <style resid="mainstyle">
              <button height="32rp" background="rgb(240,240,240)"/>
            </style>
          </stylesheets>
          <element resid="main" id="atom(root)" layout="borderlayout()">
            <element id="atom(toolbar)" layoutpos="top" height="40rp" layout="flowlayout(1,0,0,8)">
              <button id="atom(backbtn)" width="64rp" content="Back"/>
              <button id="atom(fwdbtn)" width="64rp" content="Forward"/>
            </element>
            <element id="atom(sidebar)" layoutpos="left" width="180rp"/>
            <element id="atom(content)" layoutpos="client" layout="filllayout()">
              <element id="atom(listview)"/>
            </element>
          </element>
        </duixml>
        "#;

        let mut engine = DuiXmlParser::parse(xml).expect("parse DUI XML");
        let root_id = engine.roots[0];
        engine.compute_layout(root_id, DuiRect::new(0, 0, 800, 600));

        let toolbar = engine.find_by_atom_id("toolbar").unwrap();
        assert_eq!(toolbar.bounds, DuiRect::new(0, 0, 800, 40));

        let backbtn = engine.find_by_atom_id("backbtn").unwrap();
        assert_eq!(backbtn.bounds, DuiRect::new(0, 0, 64, 32));
        let fwdbtn = engine.find_by_atom_id("fwdbtn").unwrap();
        assert_eq!(fwdbtn.bounds, DuiRect::new(72, 0, 64, 32));

        let sidebar = engine.find_by_atom_id("sidebar").unwrap();
        assert_eq!(sidebar.bounds, DuiRect::new(0, 40, 180, 560));

        let listview = engine.find_by_atom_id("listview").unwrap();
        assert_eq!(listview.bounds, DuiRect::new(180, 40, 620, 560));

        // DUser hit-test hits the topmost child gadget inside the forward button
        let hit = engine.hit_test_gadget(80, 10).expect("hit forward button");
        assert_eq!(hit.element_id, fwdbtn.id);

        let hgad = hit.hgad;
        assert!(engine.invalidate_gadget(hgad));
        let dirty = engine.take_dirty_rect().expect("dirty rect");
        assert_eq!(dirty, DuiRect::new(72, 0, 64, 32));
        assert!(engine.take_dirty_rect().is_none());
    }

    #[test]
    fn test_shdocvw_browseui_autocomplete_progress_and_nstc() {
        let mut sh = ShDocVwBrowseUi::new(3);
        sh.autocomplete.set_options(
            aco_flags::ACO_AUTOSUGGEST | aco_flags::ACO_AUTOAPPEND | aco_flags::ACO_FILTERPREFIXES,
        );
        sh.navigate("https://example.com/docs", "Docs", 100);
        sh.navigate("https://example.org/home", "Home", 200);
        sh.navigate("https://www.rust-lang.org/", "Rust", 300);

        assert_eq!(
            sh.mru_list(),
            vec![
                "https://www.rust-lang.org/",
                "https://example.org/home",
                "https://example.com/docs"
            ]
        );
        assert!(sh.can_go_back());
        assert!(sh.go_back());
        assert_eq!(sh.browser.location_url, "https://example.org/home");
        assert!(sh.can_go_forward());
        assert!(sh.go_forward());
        assert_eq!(sh.browser.location_url, "https://www.rust-lang.org/");

        let ac = sh.autocomplete_url("rust-");
        assert_eq!(ac.suggestions, vec!["https://www.rust-lang.org/"]);
        let ac_direct = sh.autocomplete_url("https://example.c");
        assert_eq!(ac_direct.append_suffix.as_deref(), Some("om/docs"));

        // IProgressDialog
        sh.progress_dialog
            .start(progdlg_flags::PROGDLG_NORMAL, 1000);
        sh.progress_dialog.set_title("Copying Files");
        assert!(sh.progress_dialog.set_line(1, "From C:\\Temp"));
        sh.progress_dialog.set_progress64(250, 1000);
        assert_eq!(sh.progress_dialog.percent_complete(), 25);
        assert_eq!(sh.progress_dialog.estimated_remaining_ms(2000), Some(3000));
        sh.progress_dialog.request_cancel();
        assert!(sh.progress_dialog.has_user_cancelled());

        // INameSpaceTreeControl
        let pc = sh.nav_tree.insert_root("This PC", "::{20D04FE0}", true);
        let c_drive = sh.nav_tree.append_item(pc, "Local Disk (C:)", "C:\\").unwrap();
        let _win = sh.nav_tree.append_item(c_drive, "Windows", "C:\\Windows").unwrap();
        assert_eq!(sh.nav_tree.visible_rows().len(), 2);
        sh.nav_tree.set_expanded(c_drive, true);
        assert_eq!(sh.nav_tree.visible_rows().len(), 3);
        assert!(sh.nav_tree.select_item(c_drive));
        assert_eq!(sh.nav_tree.selected_item().unwrap().display_name, "Local Disk (C:)");
    }

    #[test]
    fn test_mlang_codepage_detection_and_conversion() {
        let host = MLangCtfHost::default();
        let utf8_info = host.mlang.get_code_page_info(65001).unwrap();
        assert_eq!(utf8_info.web_charset, "utf-8");
        assert_eq!(host.mlang.get_charset_info("shift_jis").unwrap().code_page, 932);

        // UTF-8 detection
        let utf8_res = host.mlang.detect_input_codepage("Hello 世界".as_bytes());
        assert_eq!(utf8_res[0].code_page, 65001);

        // UTF-16LE BOM detection
        let utf16_bytes = [0xFF, 0xFE, b'H', 0x00, b'i', 0x00];
        let utf16_res = host.mlang.detect_input_codepage(&utf16_bytes);
        assert_eq!(utf16_res[0].code_page, 1200);
        assert_eq!(
            host.mlang.convert_string_to_unicode(1200, &utf16_bytes).as_deref(),
            Some("Hi")
        );

        // Shift-JIS ("テスト" = 83 65 83 58 83 67)
        let sjis = [0x83, 0x65, 0x83, 0x58, 0x83, 0x67];
        let sjis_res = host.mlang.detect_input_codepage(&sjis);
        assert_eq!(sjis_res[0].code_page, 932);

        // Windows-1252 (Euro sign 0x80 + "100")
        let cp1252 = [0x80, b'1', b'0', b'0'];
        let cp_res = host.mlang.detect_input_codepage(&cp1252);
        assert_eq!(cp_res[0].code_page, 1252);
        assert_eq!(
            host.mlang.convert_string_to_unicode(1252, &cp1252).as_deref(),
            Some("\u{20AC}100")
        );
    }

    #[test]
    fn test_msctf_thread_mgr_and_composition() {
        let mut host = MLangCtfHost::default();
        let client_id = host.ctf.activate();
        assert!(client_id > 0);
        assert!(host.ctf.is_active());

        let doc = host.ctf.create_document_mgr();
        assert!(host.ctf.set_focus(Some(doc)));
        assert_eq!(host.ctf.get_focus(), Some(doc));

        host.ctf.register_language_profile(
            0x0411,
            "{03B5835F-F03C-411B-9CE2-AA23E1171E36}",
            "{A76C93D9-5523-4E90-AAFA-4DB112F9AC76}",
            "Microsoft IME (Japanese)",
        );
        assert!(host.ctf.change_current_language(0x0411));
        assert_eq!(host.ctf.get_current_language(), 0x0411);

        assert!(host.ctf.start_composition(doc));
        assert!(host.ctf.update_composition("にほんご", 6));
        assert_eq!(host.ctf.end_composition().as_deref(), Some("にほんご"));
        assert!(host.ctf.deactivate());
        assert!(!host.ctf.is_active());
    }

    #[test]
    fn test_thumbcache_lru_eviction() {
        let mut cache = ThumbnailCache::new(128);
        let k1 = ThumbnailKey { item_hash: 1, size_px: 32 };
        let k2 = ThumbnailKey { item_hash: 2, size_px: 32 };
        let k3 = ThumbnailKey { item_hash: 3, size_px: 32 };

        cache.put_thumbnail(k1, 4, 4, vec![1u8; 64]);
        cache.put_thumbnail(k2, 4, 4, vec![2u8; 64]);
        assert_eq!(cache.len(), 2);

        // Access k1 so k2 becomes least-recently-used
        assert!(cache.get_thumbnail(k1, wts_flags::WTS_INCACHEONLY).is_some());
        assert_eq!(cache.hits, 1);

        // Inserting k3 (64 bytes) evicts k2
        cache.put_thumbnail(k3, 4, 4, vec![3u8; 64]);
        assert_eq!(cache.evictions, 1);
        assert!(cache.get_thumbnail(k2, wts_flags::WTS_INCACHEONLY).is_none());
        assert!(cache.get_thumbnail(k1, wts_flags::WTS_INCACHEONLY).is_some());
        assert!(cache.get_thumbnail(k3, wts_flags::WTS_INCACHEONLY).is_some());
    }

    #[test]
    fn test_themeui_dot_theme_parser() {
        let aero_theme = r#"
; Windows 7 Aero Theme
[Theme]
DisplayName=Windows 7

[Control Panel\Desktop]
Wallpaper=%SystemRoot%\web\wallpaper\Windows\img0.jpg
TileWallpaper=0
WallpaperStyle=10

[VisualStyles]
Path=%ResourceDir%\Themes\Aero\Aero.msstyles
ColorStyle=NormalColor
Size=NormalSize
ColorizationColor=0X6B74B8FC

[Control Panel\Colors]
Background=0 78 152
Window=255 255 255

[Sounds]
SchemeName=@%SystemRoot%\System32\mmres.dll,-800
"#;
        let theme = ThemeFile::parse(aero_theme);
        assert_eq!(theme.display_name, "Windows 7");
        assert_eq!(theme.wallpaper, r"%SystemRoot%\web\wallpaper\Windows\img0.jpg");
        assert!(!theme.tile_wallpaper);
        assert_eq!(theme.wallpaper_style, 10);
        assert_eq!(
            theme.visual_style_path,
            r"%ResourceDir%\Themes\Aero\Aero.msstyles"
        );
        assert_eq!(theme.colorization_color, Some(0x6B74_B8FC));
        assert_eq!(theme.system_colors.get("Background"), Some(&(0, 78, 152)));
        assert_eq!(theme.system_colors.get("Window"), Some(&(255, 255, 255)));
    }

    #[test]
    fn test_ntshrui_stobject_and_actxprxy() {
        let mut ext = ShellExtensionsHost::default();
        ext.ntshrui.share_folder(
            "PublicDocs",
            r"C:\Users\Public\Documents",
            "Shared Documents",
            vec![
                ShareAce {
                    principal: "Everyone".to_string(),
                    mask: share_access::READ,
                    allow: true,
                },
                ShareAce {
                    principal: "Admin".to_string(),
                    mask: share_access::FULL,
                    allow: true,
                },
                ShareAce {
                    principal: "Guest".to_string(),
                    mask: share_access::READ,
                    allow: false,
                },
            ],
        );

        assert!(ext.ntshrui.is_path_shared(r"c:\users\public\documents"));
        assert!(ext.ntshrui.check_access("PublicDocs", "Alice", share_access::READ));
        assert!(!ext.ntshrui.check_access("PublicDocs", "Alice", share_access::CHANGE));
        assert!(ext.ntshrui.check_access("PublicDocs", "Admin", share_access::FULL));
        // Explicit deny overrides Everyone allow
        assert!(!ext.ntshrui.check_access("PublicDocs", "Guest", share_access::READ));
        assert!(ext.ntshrui.unshare_folder("PublicDocs"));
        assert!(!ext.ntshrui.is_path_shared(r"C:\Users\Public\Documents"));

        // stobject.dll
        ext.stobject.set_volume(150);
        assert_eq!(ext.stobject.master_volume, 100);
        assert!(ext.stobject.toggle_mute());
        ext.stobject.removable_drives.push("E:".to_string());
        assert!(ext.stobject.eject_drive("e:"));
        assert!(ext.stobject.removable_drives.is_empty());

        // actxprxy.dll
        let wb2 = ext
            .actxprxy
            .lookup_iid("{d30c1661-cdaf-11d0-8a3e-00c04fc9e26e}")
            .expect("IWebBrowser2 registered");
        assert_eq!(wb2.interface_name, "IWebBrowser2");
        assert_eq!(wb2.method_count, 52);
    }
}
