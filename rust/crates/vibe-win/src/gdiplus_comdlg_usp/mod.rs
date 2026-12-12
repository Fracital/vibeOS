//! Zero-dependency `#![forbid(unsafe_code)]` Rust implementations of Windows
//! `gdiplus.dll`, `usp10.dll`, `imm32.dll`, `comdlg32.dll`, `version.dll`,
//! `lz32.dll`, and `cabinet.dll`.

#![forbid(unsafe_code)]

pub mod comdlg_version_archive;
pub mod gdiplus_usp_imm;

pub use comdlg_version_archive::*;
pub use gdiplus_usp_imm::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_gdiplus_rgba_rendering_and_bilinear_alpha() {
        let mut gp = GdiPlusRuntime::new();
        let (token, _) = gp
            .GdiplusStartup(&GdiplusStartupInput::default())
            .expect("GdiplusStartup");

        // Destination 16x16 ARGB bitmap cleared to opaque dark blue.
        let dst = gp
            .GdipCreateBitmapFromScan0(16, 16, 0, PIXEL_FORMAT_32BPP_ARGB, None)
            .expect("create dst");
        let gfx = gp.GdipGetImageGraphicsContext(dst).expect("gfx");
        assert_eq!(gp.GdipGraphicsClear(gfx, gp_argb(255, 0, 0, 100)), GpStatus::Ok);
        assert_eq!(gp.GdipBitmapGetPixel(dst, 0, 0), Ok(gp_argb(255, 0, 0, 100)));

        // Fill rectangle with 50% alpha red over opaque blue.
        let red_half = gp
            .GdipCreateSolidFill(gp_argb(128, 255, 0, 0))
            .expect("brush");
        assert_eq!(
            gp.GdipFillRectangleI(gfx, red_half, 2, 2, 6, 6),
            GpStatus::Ok
        );
        let blended = gp.GdipBitmapGetPixel(dst, 4, 4).expect("pixel");
        let (ba, br, bg, bb) = gp_unpack_argb(blended);
        assert_eq!(ba, 255);
        assert!((126..=130).contains(&br), "expected ~128 red, got {br}");
        assert_eq!(bg, 0);
        assert!((48..=52).contains(&bb), "expected ~50 blue, got {bb}");

        // Draw rectangle border, line, and filled ellipse.
        let green_pen = gp
            .GdipCreatePen1(gp_argb(255, 0, 255, 0), 1.0, UNIT_PIXEL)
            .expect("pen");
        assert_eq!(gp.GdipDrawRectangleI(gfx, green_pen, 1, 1, 10, 10), GpStatus::Ok);
        assert_eq!(gp.GdipBitmapGetPixel(dst, 1, 1), Ok(gp_argb(255, 0, 255, 0)));
        assert_eq!(gp.GdipDrawLineI(gfx, green_pen, 0, 15, 15, 15), GpStatus::Ok);
        assert_eq!(gp.GdipBitmapGetPixel(dst, 7, 15), Ok(gp_argb(255, 0, 255, 0)));

        let white_brush = gp
            .GdipCreateSolidFill(gp_argb(255, 255, 255, 255))
            .expect("white brush");
        assert_eq!(gp.GdipFillEllipseI(gfx, white_brush, 10, 2, 6, 6), GpStatus::Ok);
        assert_eq!(
            gp.GdipBitmapGetPixel(dst, 13, 5),
            Ok(gp_argb(255, 255, 255, 255))
        );

        // 2x2 source bitmap with semi-transparent gradient drawn scaled to 4x4 via bilinear + alpha.
        let src = gp
            .GdipCreateBitmapFromScan0(2, 2, 0, PIXEL_FORMAT_32BPP_ARGB, None)
            .expect("src");
        assert_eq!(gp.GdipBitmapSetPixel(src, 0, 0, gp_argb(128, 255, 0, 0)), GpStatus::Ok);
        assert_eq!(gp.GdipBitmapSetPixel(src, 1, 0, gp_argb(128, 0, 255, 0)), GpStatus::Ok);
        assert_eq!(gp.GdipBitmapSetPixel(src, 0, 1, gp_argb(128, 0, 0, 255)), GpStatus::Ok);
        assert_eq!(gp.GdipBitmapSetPixel(src, 1, 1, gp_argb(128, 255, 255, 0)), GpStatus::Ok);

        assert_eq!(gp.GdipGraphicsClear(gfx, gp_argb(255, 0, 0, 0)), GpStatus::Ok);
        assert_eq!(gp.GdipDrawImageRectI(gfx, src, 0, 0, 4, 4), GpStatus::Ok);
        let center = gp.GdipBitmapGetPixel(dst, 1, 1).expect("center");
        let (ca, cr, cg, cb) = gp_unpack_argb(center);
        assert_eq!(ca, 255);
        assert!(cr > 0 && cg > 0 && cb > 0, "expected bilinear mix, got ({cr},{cg},{cb})");

        assert_eq!(gp.GdipDeleteBrush(red_half), GpStatus::Ok);
        assert_eq!(gp.GdipDeleteBrush(white_brush), GpStatus::Ok);
        assert_eq!(gp.GdipDeletePen(green_pen), GpStatus::Ok);
        assert_eq!(gp.GdipDeleteGraphics(gfx), GpStatus::Ok);
        assert_eq!(gp.GdipDisposeImage(src), GpStatus::Ok);
        assert_eq!(gp.GdipDisposeImage(dst), GpStatus::Ok);
        assert_eq!(gp.GdiplusShutdown(token), GpStatus::Ok);
    }

    #[test]
    fn test_uniscribe_bidi_itemizing_and_cp_x() {
        let mut usp = UniscribeRuntime::new();
        // Mixed Latin + Arabic + Digits + Hebrew + CJK string.
        let text_str = "Hi \u{0633}\u{0644}\u{0627}\u{0645} 123 \u{05E9}\u{05DC}\u{05D5}\u{05DD} \u{4E2D}\u{6587}";
        let utf16: Vec<u16> = text_str.encode_utf16().collect();

        let items = usp
            .ScriptItemize(&utf16, 32, None, None)
            .expect("ScriptItemize");
        // Last item must be sentinel with i_char_pos == utf16.len().
        assert_eq!(items.last().unwrap().i_char_pos as usize, utf16.len());
        let scripts: Vec<u16> = items[..items.len() - 1]
            .iter()
            .map(|it| it.a.e_script)
            .collect();
        assert!(scripts.contains(&SCRIPT_LATIN));
        assert!(scripts.contains(&SCRIPT_ARABIC));
        assert!(scripts.contains(&SCRIPT_DIGITS));
        assert!(scripts.contains(&SCRIPT_HEBREW));
        assert!(scripts.contains(&SCRIPT_CJK));

        // Arabic and Hebrew runs must be RTL; Digits inside RTL must have even BiDi level (2).
        for it in &items[..items.len() - 1] {
            if it.a.e_script == SCRIPT_ARABIC || it.a.e_script == SCRIPT_HEBREW {
                assert!(it.a.f_rtl);
                assert_eq!(it.a.s.u_bidi_level, 1);
            } else if it.a.e_script == SCRIPT_DIGITS {
                assert!(!it.a.f_rtl);
                assert_eq!(it.a.s.u_bidi_level, 2);
            }
        }

        // ScriptShape + ScriptPlace on Arabic run produces contextual glyphs.
        let ar_item = items
            .iter()
            .enumerate()
            .find(|(_, it)| it.a.e_script == SCRIPT_ARABIC)
            .unwrap();
        let ar_start = ar_item.1.i_char_pos as usize;
        let ar_end = items[ar_item.0 + 1].i_char_pos as usize;
        let mut ar_analysis = ar_item.1.a;
        let (glyphs, log_clust, vis_attrs) = usp
            .ScriptShape(&utf16[ar_start..ar_end], &mut ar_analysis)
            .expect("ScriptShape");
        assert_eq!(glyphs.len(), ar_end - ar_start);
        assert_eq!(log_clust.len(), ar_end - ar_start);
        let (advances, _offsets, abc) = usp
            .ScriptPlace(&glyphs, &vis_attrs, &ar_analysis, 16)
            .expect("ScriptPlace");
        assert_eq!(advances.len(), glyphs.len());
        assert!(abc.abc_b > 0);

        // ScriptStringAnalyse + ScriptStringOut + CP <-> X round-trip.
        let ssa = usp
            .ScriptStringAnalyse(&utf16, 16, SSA_GLYPHS)
            .expect("ScriptStringAnalyse");
        let out = usp.ScriptStringOut(ssa, 10, 20, 0).expect("ScriptStringOut");
        assert_eq!(out.len(), utf16.len());
        assert_eq!(out[0].x, 10);
        assert_eq!(out[0].y, 20);

        // Check LTR char 0 leading edge < trailing edge, and XtoCP round-trips.
        let x_lead = usp.ScriptStringCPtoX(ssa, 0, false).unwrap();
        let x_trail = usp.ScriptStringCPtoX(ssa, 0, true).unwrap();
        assert!(x_lead < x_trail);
        let (cp_hit, trailing_hit) = usp.ScriptStringXtoCP(ssa, x_lead + 1).unwrap();
        assert_eq!(cp_hit, 0);
        assert_eq!(trailing_hit, 0);

        // Check RTL Arabic char leading edge > trailing edge.
        let ar_cp = ar_start as i32;
        let rx_lead = usp.ScriptStringCPtoX(ssa, ar_cp, false).unwrap();
        let rx_trail = usp.ScriptStringCPtoX(ssa, ar_cp, true).unwrap();
        assert!(rx_lead > rx_trail);
        let (rcp_hit, _) = usp.ScriptStringXtoCP(ssa, (rx_lead + rx_trail) / 2).unwrap();
        assert_eq!(rcp_hit, ar_cp);

        assert_eq!(usp.ScriptStringFree(ssa), USP_S_OK);
    }

    #[test]
    fn test_imm32_context_and_composition() {
        let mut imm = Imm32Runtime::new();
        let hwnd = 0x1001;
        let himc = imm.ImmGetContext(hwnd);
        assert_ne!(himc, 0);

        assert!(!imm.ImmGetOpenStatus(himc));
        assert!(imm.ImmSetOpenStatus(himc, true));
        assert!(imm.ImmGetOpenStatus(himc));

        let form = CompositionForm {
            dw_style: CFS_POINT,
            pt_current_pos: ImmPoint { x: 120, y: 240 },
            rc_area: ImmRect::default(),
        };
        assert!(imm.ImmSetCompositionWindow(himc, form));
        assert_eq!(imm.ImmGetCompositionWindow(himc), Some(form));

        let comp_u16: Vec<u16> = "\u{65E5}\u{672C}\u{8A9E}".encode_utf16().collect();
        assert!(imm.ImmSetCompositionStringW(himc, SCS_SETSTR, Some(&comp_u16), None));
        let raw_comp = imm
            .ImmGetCompositionStringW(himc, GCS_COMPSTR)
            .expect("GCS_COMPSTR");
        assert_eq!(raw_comp.len(), comp_u16.len() * 2);

        assert!(imm.commit_composition(himc));
        let raw_result = imm
            .ImmGetCompositionStringW(himc, GCS_RESULTSTR)
            .expect("GCS_RESULTSTR");
        assert_eq!(raw_result, raw_comp);
        assert!(imm.ImmGetCompositionStringW(himc, GCS_COMPSTR).unwrap().is_empty());

        // Disassociate IME context (disable IME on hwnd) and restore.
        let prev = imm.ImmAssociateContext(hwnd, 0);
        assert_eq!(prev, himc);
        assert_eq!(imm.ImmGetContext(hwnd), 0);
        assert_eq!(imm.ImmAssociateContext(hwnd, himc), 0);
        assert_eq!(imm.ImmGetContext(hwnd), himc);
        assert!(imm.ImmReleaseContext(hwnd, himc));
    }

    #[test]
    fn test_comdlg32_filters_multiselect_and_dialogs() {
        let filter_str = "Text Files\0*.txt;*.log\0All Files\0*.*\0\0";
        let filters = parse_double_nul_filter(filter_str);
        assert_eq!(filters.len(), 2);
        assert_eq!(filters[0].description, "Text Files");
        assert_eq!(filters[0].patterns, vec!["*.txt", "*.log"]);
        assert_eq!(filters[1].description, "All Files");
        assert_eq!(filters[1].patterns, vec!["*.*"]);

        let filter_u16: Vec<u16> = filter_str.encode_utf16().collect();
        assert_eq!(parse_double_nul_filter_utf16(&filter_u16), filters);

        let mut dlg = ComDlg32Host::new();

        // Multi-select Explorer open dialog.
        dlg.queue_open_result(Some(vec![
            "C:\\Docs\\a.txt".to_string(),
            "C:\\Docs\\b.txt".to_string(),
        ]));
        let mut ofn = OpenFileNameW {
            filter: filter_str.to_string(),
            flags: OFN_ALLOWMULTISELECT | OFN_EXPLORER,
            max_file: 260,
            ..Default::default()
        };
        assert!(dlg.GetOpenFileNameW(&mut ofn));
        assert_eq!(ofn.file, "C:\\Docs\0a.txt\0b.txt\0");
        assert_eq!(ofn.selected_files.len(), 2);
        assert_eq!(dlg.CommDlgExtendedError(), CDERR_OK);

        // Save dialog appends default extension when missing.
        dlg.queue_save_result(Some("C:\\Docs\\notes".to_string()));
        let mut save_ofn = OpenFileNameW {
            filter: filter_str.to_string(),
            def_ext: Some("txt".to_string()),
            max_file: 260,
            ..Default::default()
        };
        assert!(dlg.GetSaveFileNameW(&mut save_ofn));
        assert_eq!(save_ofn.file, "C:\\Docs\\notes.txt");
        assert_eq!(&save_ofn.file[save_ofn.file_extension as usize..], "txt");

        // Buffer too small triggers FNERR_BUFFERTOOSMALL.
        dlg.queue_save_result(Some("C:\\VeryLongDirectoryName\\document.txt".to_string()));
        let mut tiny_ofn = OpenFileNameW {
            max_file: 8,
            ..Default::default()
        };
        assert!(!dlg.GetSaveFileNameW(&mut tiny_ofn));
        assert_eq!(dlg.CommDlgExtendedError(), FNERR_BUFFERTOOSMALL);

        // ChooseColorW, ChooseFontW, PrintDlgExW, FindTextW, ReplaceTextW.
        dlg.queue_color_result(Some(0x0011_2233));
        let mut cc = ChooseColorW::default();
        assert!(dlg.ChooseColorW(&mut cc));
        assert_eq!(cc.rgb_result, 0x0011_2233);

        dlg.queue_font_result(Some((
            LogFontW {
                lf_face_name: "Consolas".to_string(),
                lf_weight: 700,
                ..Default::default()
            },
            120,
            0x00FF_0000,
        )));
        let mut cf = ChooseFontW::default();
        assert!(dlg.ChooseFontW(&mut cf));
        assert_eq!(cf.log_font.lf_face_name, "Consolas");
        assert_eq!(cf.i_point_size, 120);

        dlg.queue_print_result(PD_RESULT_PRINT, 3, "HP LaserJet".to_string());
        let mut pd = PrintDlgExW::default();
        assert_eq!(dlg.PrintDlgExW(&mut pd), COMDLG_S_OK);
        assert_eq!(pd.dw_result_action, PD_RESULT_PRINT);
        assert_eq!(pd.n_copies, 3);

        let hfind = dlg.FindTextW(&FindReplaceW {
            find_what: "needle".to_string(),
            buffer_len: 64,
            ..Default::default()
        });
        assert_ne!(hfind, 0);
        let hrepl = dlg.ReplaceTextW(&FindReplaceW {
            find_what: "old".to_string(),
            replace_with: "new".to_string(),
            buffer_len: 64,
            ..Default::default()
        });
        assert_ne!(hrepl, 0);
        assert_eq!(dlg.active_find_dialog(hrepl).unwrap().0, true);
    }

    #[test]
    fn test_version_host_binary_vs_versioninfo() {
        let ffi = VsFixedFileInfo {
            dw_file_version_ms: 0x0005_0001, // 5.1
            dw_file_version_ls: 0x0A28_1588, // 2600.5512
            dw_product_version_ms: 0x0005_0001,
            dw_product_version_ls: 0x0A28_1588,
            ..Default::default()
        };
        let blob = build_vs_version_info(
            &ffi,
            &[(0x0409, 0x04B0)],
            &[(
                "040904B0",
                &[
                    ("CompanyName", "Microsoft Corporation"),
                    ("ProductName", "Microsoft Windows Operating System"),
                    ("FileVersion", "5.1.2600.5512"),
                ],
            )],
        );

        let mut ver = VersionHost::new();
        ver.register_file_version_blob("C:\\WINDOWS\\system32\\notepad.exe", blob);

        let size = ver.GetFileVersionInfoSizeW("c:\\windows\\system32\\NOTEPAD.EXE");
        assert!(size > 52);
        let data = ver
            .GetFileVersionInfoW("C:\\WINDOWS\\system32\\notepad.exe", size as usize)
            .expect("GetFileVersionInfoW");

        assert_eq!(
            ver.VerQueryValueW(&data, "\\"),
            Some(VerQueryResult::FixedFileInfo(ffi))
        );
        assert_eq!(
            ver.VerQueryValueW(&data, "\\VarFileInfo\\Translation"),
            Some(VerQueryResult::Translations(vec![(0x0409, 0x04B0)]))
        );
        assert_eq!(
            ver.VerQueryValueW(&data, "\\StringFileInfo\\040904B0\\FileVersion"),
            Some(VerQueryResult::StringValue("5.1.2600.5512".to_string()))
        );
        assert_eq!(
            ver.VerQueryValueW(&data, "\\StringFileInfo\\040904b0\\ProductName"),
            Some(VerQueryResult::StringValue(
                "Microsoft Windows Operating System".to_string()
            ))
        );
        assert_eq!(
            ver.VerQueryValueW(&data, "\\StringFileInfo\\040904B0\\CompanyName"),
            Some(VerQueryResult::StringValue(
                "Microsoft Corporation".to_string()
            ))
        );
    }

    #[test]
    fn test_lz32_szdd_lzss_decompression_and_expanded_name() {
        let original = b"    Windows 95/98/XP SZDD LZSS test! Windows 95/98/XP SZDD LZSS test! AAAAAAAAAAAAAAAA";
        let compressed = szdd_compress(original, b'e');
        assert_eq!(&compressed[0..8], &SZDD_MAGIC);
        assert_eq!(compressed[8], b'A');
        assert_eq!(compressed[9], b'e');
        assert!(compressed.len() < original.len());

        let decompressed = szdd_decompress(&compressed).expect("szdd_decompress");
        assert_eq!(decompressed.as_slice(), original);

        // Hand-crafted SZDD stream exercising initial 0x20 space ring buffer backreference.
        // 1 control byte = 0x02 (bit 0 = 0 backreference from offset 0 len 4 -> "    ", bit 1 = 1 literal 'X').
        let mut handcrafted = Vec::new();
        handcrafted.extend_from_slice(&SZDD_MAGIC);
        handcrafted.push(b'A');
        handcrafted.push(b'l');
        handcrafted.extend_from_slice(&5u32.to_le_bytes());
        handcrafted.push(0x02); // bit0=match, bit1=literal
        handcrafted.push(0x00); // offset low = 0
        handcrafted.push(0x01); // offset high = 0, len = 1 + 3 = 4 spaces
        handcrafted.push(b'X');
        assert_eq!(szdd_decompress(&handcrafted).unwrap(), b"    X");

        // Test Lz32CabinetHost LZOpenFileW / GetExpandedNameW / LZRead / LZCopy.
        let mut host = Lz32CabinetHost::new();
        host.register_file("C:\\SETUP\\NOTEPAD.EX_", compressed);
        assert_eq!(
            host.GetExpandedNameW("C:\\SETUP\\NOTEPAD.EX_").unwrap(),
            "C:\\SETUP\\NOTEPAD.EXE"
        );
        let hf_src = host.LZOpenFileW("C:\\SETUP\\NOTEPAD.EX_").expect("LZOpenFileW");
        let mut head = [0u8; 11];
        assert_eq!(host.LZRead(hf_src, &mut head).unwrap(), 11);
        assert_eq!(&head, b"    Windows");
        assert_eq!(host.LZSeek(hf_src, 0, SEEK_SET).unwrap(), 0);

        let hf_dst = host.create_writable_handle();
        let copied = host.LZCopy(hf_src, hf_dst).expect("LZCopy");
        assert_eq!(copied, original.len());
        assert_eq!(host.handle_data(hf_dst).unwrap(), original);
        host.LZClose(hf_src);
        host.LZClose(hf_dst);
    }

    #[test]
    fn test_cabinet_mscf_parsing_and_fdi_extract() {
        let f1_data = b"Hello from vibeOS CAB file #1! ".repeat(40);
        let f2_data = b"Second file inside MSCF cabinet archive.\r\n".to_vec();
        // Split across multiple 256-byte CFDATA blocks to exercise multi-block extraction.
        let cab_bytes = build_uncompressed_cab(
            &[("readme.txt", &f1_data), ("setup\\info.ini", &f2_data)],
            0x1234,
            256,
        );
        assert_eq!(&cab_bytes[0..4], b"MSCF");

        let mut host = Lz32CabinetHost::new();
        let hfdi = host.FDICreate().expect("FDICreate");

        let info = host
            .FDIIsCabinet(hfdi, &cab_bytes)
            .expect("FDIIsCabinet");
        assert_eq!(info.cb_cabinet as usize, cab_bytes.len());
        assert_eq!(info.c_folders, 1);
        assert_eq!(info.c_files, 2);
        assert_eq!(info.set_id, 0x1234);
        assert_eq!(info.version_major, 1);
        assert_eq!(info.version_minor, 3);

        let extracted = host.FDICopy(hfdi, &cab_bytes).expect("FDICopy");
        assert_eq!(extracted.len(), 2);
        assert_eq!(extracted[0].name, "readme.txt");
        assert_eq!(extracted[0].data, f1_data);
        assert_eq!(extracted[1].name, "setup\\info.ini");
        assert_eq!(extracted[1].data, f2_data);

        assert!(host.FDIDestroy(hfdi));
        assert_eq!(host.FDIIsCabinet(hfdi, &cab_bytes), Err(FdiError::InvalidHandle));
    }

    #[test]
    fn test_error_paths_for_invalid_archives_and_handles() {
        let mut host = Lz32CabinetHost::new();
        let hfdi = host.FDICreate().unwrap();
        assert_eq!(
            host.FDIIsCabinet(hfdi, b"NOT_A_CABINET_AT_ALL_0000000000000000"),
            Err(FdiError::NotACabinet)
        );
        assert_eq!(szdd_decompress(b"BAD_MAGIC_HEADER"), Err(LZERROR_UNKNOWNALG));

        let mut gp = GdiPlusRuntime::new();
        assert_eq!(
            gp.GdipCreateSolidFill(gp_argb(255, 0, 0, 0)),
            Err(GpStatus::GdiplusNotInitialized)
        );
    }
}
