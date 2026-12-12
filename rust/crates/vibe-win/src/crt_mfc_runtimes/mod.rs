//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the core
//! Windows C/C++/MFC/ATL/VB runtimes loaded across Win 95 through Win 11:
//! `msvcrt.dll`, `vcruntime140.dll`, `msvcp140.dll`, `mfc42.dll`/`mfc42u.dll`,
//! `atl.dll`/`atl100.dll`, and `msvbvm60.dll`.

#![forbid(unsafe_code)]

pub mod crt_vcruntime;
pub mod mfc_atl_vb;

pub use crt_vcruntime::{
    bsearch_s, i64tow_s, makepath_s, qsort_s, splitpath_s, strtod, strtol, utf16_to_string, wcstol,
    AtExitEntry, CndHandle, CxxExceptionRecord, EhFrame, ExceptionDisposition, FmtArg,
    LocaleCategory, LocaleData, LocaleId, MsvcrtRuntime, MtxHandle, MtxType, ScanValue,
    ScopeTableEntry, SplitPath, ThreadCrtState, ThrdStatus, UnwindTrace, EACCES, EBADF, EBUSY,
    EDEADLK, EEXIST, EILSEQ, EINVAL, EIO, ENOENT, ENOMEM, EPERM, ERANGE,
    EXCEPTION_ACCESS_VIOLATION, EXCEPTION_CPP_EH, EXCEPTION_INT_DIVIDE_BY_ZERO, STRUNCATE,
    _TRUNCATE,
};
pub use mfc_atl_vb::{
    AfxMsgMap, AfxMsgMapEntry, AtlClassSpec, AtlComObject, AtlGuid, AtlRuntime, AtlVariant,
    AtlWndProcThunk, CDocTemplate, CDocument, CObject, CRuntimeClass, CString, CView, CWinApp,
    CWinAppState, CWnd, ComInterfaceEntry, DispatchMember, DispatchedMessage, Mfc42Runtime,
    Vb6AppInfo, Vb6Runtime, VbMsgBoxRecord, VbVariant, CLASS_E_CLASSNOTAVAILABLE, CN_COMMAND,
    DISPATCH_METHOD, DISPATCH_PROPERTYGET, DISPATCH_PROPERTYPUT, DISP_E_BADPARAMCOUNT,
    DISP_E_MEMBERNOTFOUND, DISP_E_UNKNOWNNAME, E_NOINTERFACE, IID_IDISPATCH, IID_IUNKNOWN, S_OK,
    VB_ABORT, VB_BINARY_COMPARE, VB_CANCEL, VB_ERR_FILE_NOT_FOUND, VB_ERR_INVALID_PROCEDURE_CALL,
    VB_ERR_TYPE_MISMATCH, VB_IGNORE, VB_LOWER_CASE, VB_NO, VB_OK, VB_OK_CANCEL, VB_OK_ONLY,
    VB_PROPER_CASE, VB_RETRY, VB_TEXT_COMPARE, VB_UPPER_CASE, VB_YES, VB_YES_NO, VB_YES_NO_CANCEL,
    WM_CLOSE, WM_COMMAND, WM_CREATE, WM_DESTROY, WM_PAINT, WM_QUIT, WM_SIZE, WM_SYSCOMMAND,
    WM_TIMER,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_swprintf_s_and_vsnprintf_s_format_specifiers() {
        let mut crt = MsvcrtRuntime::new();
        let wide_hello: Vec<u16> = "Win32".encode_utf16().chain(Some(0)).collect();
        let args = [
            FmtArg::Int(-42),
            FmtArg::UInt(300),
            FmtArg::UInt(0x1a2b),
            FmtArg::UInt(0xCAFE),
            FmtArg::UInt(0x4F),
            FmtArg::Str("crt".to_string()),
            FmtArg::WideStr(wide_hello),
            FmtArg::Char('!'),
            FmtArg::Float(3.14159),
            FmtArg::Float(2.5),
            FmtArg::Ptr(0x0040_1000),
        ];
        let fmt = "d=%d u=%u x=%x X=%X pad=%08x s=%s ls=%ls c=%c f=%.2f f2=%f p=%p pct=%%";
        let (wide_buf, written) = crt.swprintf_s(1, 256, fmt, &args).expect("swprintf_s");
        let rendered = utf16_to_string(&wide_buf);
        assert_eq!(written, rendered.encode_utf16().count());
        assert_eq!(
            rendered,
            "d=-42 u=300 x=1a2b X=CAFE pad=0000004f s=crt ls=Win32 c=! f=3.14 f2=2.500000 p=00401000 pct=%"
        );

        // Verify _vsnprintf_s with _TRUNCATE sets STRUNCATE and truncates cleanly.
        let (trunc, _) = crt
            .vsnprintf_s(1, 8, _TRUNCATE, "Hello %s", &[FmtArg::Str("World".into())])
            .expect("truncate");
        assert_eq!(trunc, "Hello W");
        assert_eq!(crt.get_errno(1), STRUNCATE);

        // Verify _vsnprintf_s without _TRUNCATE returns ERANGE on overflow.
        let err = crt.vsnprintf_s(1, 5, 5, "TooLong", &[]).unwrap_err();
        assert_eq!(err, ERANGE);
        assert_eq!(crt.get_errno(1), ERANGE);
    }

    #[test]
    fn test_sscanf_s_parsing_and_bounds() {
        let mut crt = MsvcrtRuntime::new();
        let vals = crt
            .sscanf_s(
                7,
                "ID=-19 HEX=0x1F4F PTR=00402000 VAL=12.75 NAME=mspaint WIDE=wordpad CH=Z %",
                "ID=%d HEX=%x PTR=%p VAL=%f NAME=%s WIDE=%ls CH=%c %%",
                &[16, 16, 1],
            )
            .expect("sscanf_s");
        assert_eq!(vals.len(), 7);
        assert_eq!(vals[0], ScanValue::Int(-19));
        assert_eq!(vals[1], ScanValue::UInt(0x1F4F));
        assert_eq!(vals[2], ScanValue::Ptr(0x0040_2000));
        match vals[3] {
            ScanValue::Float(f) => assert!((f - 12.75).abs() < 1e-9),
            _ => panic!("expected Float"),
        }
        assert_eq!(vals[4], ScanValue::Str("mspaint".to_string()));
        let expected_wide: Vec<u16> = "wordpad".encode_utf16().chain(Some(0)).collect();
        assert_eq!(vals[5], ScanValue::WideStr(expected_wide));
        assert_eq!(vals[6], ScanValue::Char('Z'));

        // Buffer limit enforcement in sscanf_s.
        let err = crt
            .sscanf_s(7, "overflowing", "%s", &[5])
            .unwrap_err();
        assert_eq!(err, ERANGE);
        assert_eq!(crt.get_errno(7), ERANGE);
    }

    #[test]
    fn test_conversions_qsort_bsearch_and_splitpath_makepath() {
        assert_eq!(strtol("  -0x2a rest", 0), (-42, 7, 0));
        assert_eq!(strtol("0755", 0), (0o755, 4, 0));
        let wide_num: Vec<u16> = "  123456".encode_utf16().chain(Some(0)).collect();
        assert_eq!(wcstol(&wide_num, 10), (123456, 8, 0));

        let (flt, consumed, err) = strtod("  -3.5e2xyz");
        assert_eq!(err, 0);
        assert_eq!(consumed, 8);
        assert!((flt - (-350.0)).abs() < 1e-9);

        let w10 = i64tow_s(-9876543210, 32, 10).expect("i64tow_s base 10");
        assert_eq!(utf16_to_string(&w10), "-9876543210");
        let w16 = i64tow_s(0xBEEF, 16, 16).expect("i64tow_s base 16");
        assert_eq!(utf16_to_string(&w16), "beef");

        // Context-passing qsort_s and bsearch_s (ascending vs descending via context).
        let mut nums = [40, 10, 30, 20, 50];
        let mut descending = false;
        qsort_s(&mut nums, &mut descending, |desc, a, b| {
            if *desc { b - a } else { a - b }
        });
        assert_eq!(nums, [10, 20, 30, 40, 50]);
        let found = bsearch_s(&nums, &30, &mut descending, |_, k, elem| k - elem);
        assert_eq!(found, Some(2));
        assert_eq!(bsearch_s(&nums, &25, &mut descending, |_, k, elem| k - elem), None);

        // _splitpath_s and _makepath_s round trip.
        let sp = splitpath_s(r"C:\WINDOWS\System32\mspaint.exe", 4, 64, 32, 16)
            .expect("splitpath_s");
        assert_eq!(sp.drive, "C:");
        assert_eq!(sp.dir, r"\WINDOWS\System32\");
        assert_eq!(sp.fname, "mspaint");
        assert_eq!(sp.ext, ".exe");

        let rebuilt = makepath_s(128, "C", r"\WINDOWS\System32", "mspaint", "exe")
            .expect("makepath_s");
        assert_eq!(rebuilt, r"C:\WINDOWS\System32\mspaint.exe");
        assert_eq!(splitpath_s(r"C:\a\longname.txt", 4, 16, 4, 8), Err(ERANGE));
    }

    #[test]
    fn test_locale_errno_and_atexit_lifo() {
        let mut crt = MsvcrtRuntime::new();

        // Per-thread errno and _doserrno isolation.
        crt.set_errno(1, ENOENT);
        crt.set_doserrno(1, 2);
        crt.set_errno(2, EACCES);
        crt.set_doserrno(2, 5);
        assert_eq!(crt.get_errno(1), ENOENT);
        assert_eq!(crt.get_doserrno(1), 2);
        assert_eq!(crt.get_errno(2), EACCES);
        assert_eq!(crt.get_doserrno(2), 5);

        // setlocale and _create_locale.
        assert_eq!(
            crt.setlocale(1, LocaleCategory::LcAll, None).as_deref(),
            Some("C")
        );
        assert_eq!(
            crt.setlocale(1, LocaleCategory::LcAll, Some(".UTF8")).as_deref(),
            Some("English_United States.utf8")
        );
        let de_loc = crt
            .create_locale(LocaleCategory::LcNumeric, "de-DE")
            .expect("create_locale");
        assert_eq!(crt.get_locale(de_loc).unwrap().decimal_point, ',');
        assert!(crt.set_thread_locale(2, Some(de_loc)));
        assert_eq!(
            crt.setlocale(2, LocaleCategory::LcNumeric, None).as_deref(),
            Some("German_Germany.1252")
        );
        assert!(crt.free_locale(de_loc));

        // atexit / _onexit strict LIFO execution (including dynamic registration).
        assert_eq!(crt.atexit("first", 0x1001), 0);
        assert_eq!(crt.onexit("second", 0x1002), 0x1002);
        assert_eq!(crt.atexit("third", 0x1003), 0);

        let mut order = Vec::new();
        let ran = crt.run_atexit(|entry, rt| {
            order.push(entry.name.clone());
            if entry.name == "second" {
                rt.atexit("nested_from_second", 0x1004);
            }
        });
        assert_eq!(ran.len(), 4);
        assert_eq!(
            order,
            vec!["third", "second", "nested_from_second", "first"]
        );
        assert_eq!(crt.atexit_count(), 0);
    }

    #[test]
    fn test_seh_cxx_eh_and_mutex_condvar() {
        let mut crt = MsvcrtRuntime::new();

        // Outer frame catches std::runtime_error; inner frame has a __finally cleanup.
        crt.push_eh_frame(
            10,
            EhFrame {
                frame_id: 1,
                establisher_sp: 0x0010_F000,
                scope_table: vec![ScopeTableEntry {
                    begin_addr: 0x401000,
                    end_addr: 0x402000,
                    handler_addr: 0x401900,
                    target_addr: 0x401950,
                    is_finally: false,
                    filter_accepts: true,
                }],
                catch_types: vec!["std::runtime_error".to_string()],
                catch_target_addr: 0x401A00,
                unwound: false,
            },
        );
        crt.push_eh_frame(
            10,
            EhFrame {
                frame_id: 2,
                establisher_sp: 0x0010_EE00,
                scope_table: vec![ScopeTableEntry {
                    begin_addr: 0x401100,
                    end_addr: 0x401500,
                    handler_addr: 0x4014F0,
                    target_addr: 0,
                    is_finally: true,
                    filter_accepts: false,
                }],
                catch_types: vec!["std::bad_alloc".to_string()],
                catch_target_addr: 0x4014E0,
                unwound: false,
            },
        );

        let seh = crt.c_specific_handler(10, EXCEPTION_ACCESS_VIOLATION, 0x401200);
        assert_eq!(seh.disposition, ExceptionDisposition::ContinueExecution);
        assert_eq!(seh.matched_frame_id, Some(1));
        assert_eq!(seh.target_addr, Some(0x401950));
        assert_eq!(seh.finally_handlers_run, vec![0x4014F0]);
        assert_eq!(seh.unwound_frames, vec![2]);

        let cxx = crt.cxx_throw_exception(10, "std::runtime_error", "disk full", 0x401250);
        assert_eq!(cxx.disposition, ExceptionDisposition::ContinueExecution);
        assert_eq!(cxx.matched_frame_id, Some(1));
        assert_eq!(cxx.target_addr, Some(0x401A00));
        assert_eq!(
            crt.active_cxx_exception(10).unwrap().message,
            "disk full"
        );

        // msvcp140.dll _Mtx_* and _Cnd_*.
        let mtx = crt.mtx_init(MtxType::RECURSIVE);
        let cnd = crt.cnd_init();
        assert_eq!(crt.mtx_lock(mtx, 1), ThrdStatus::Success);
        assert_eq!(crt.mtx_lock(mtx, 1), ThrdStatus::Success); // recursive re-entry
        assert_eq!(crt.mtx_trylock(mtx, 2), ThrdStatus::Busy);
        assert_eq!(crt.mtx_unlock(mtx, 1), ThrdStatus::Success);
        assert_eq!(crt.mtx_owner(mtx), Some(1));
        // Wait unlocks the last lock count and parks thread 1 on cnd.
        assert_eq!(crt.cnd_wait(cnd, mtx, 1), ThrdStatus::Success);
        assert_eq!(crt.mtx_owner(mtx), None);

        assert_eq!(crt.mtx_lock(mtx, 2), ThrdStatus::Success);
        let (st, woken) = crt.cnd_signal(cnd);
        assert_eq!(st, ThrdStatus::Success);
        assert_eq!(woken, Some(1));
        assert_eq!(crt.mtx_unlock(mtx, 2), ThrdStatus::Success);
        assert_eq!(crt.cnd_destroy(cnd), ThrdStatus::Success);
        assert_eq!(crt.mtx_destroy(mtx), ThrdStatus::Success);
    }

    #[test]
    fn test_mfc42_rtti_cstring_cow_and_afx_msgmap() {
        let mut mfc = Mfc42Runtime::new();
        mfc.register_class("CPaintView", 128, 1, Some("CView"));
        mfc.register_class("CPaintFrame", 160, 1, Some("CFrameWnd"));

        // CObject / CRuntimeClass RTTI.
        let view_obj = mfc.create_object("CPaintView").expect("create_object");
        assert!(view_obj.is_kind_of(&mfc, "CPaintView"));
        assert!(view_obj.is_kind_of(&mfc, "CView"));
        assert!(view_obj.is_kind_of(&mfc, "CWnd"));
        assert!(view_obj.is_kind_of(&mfc, "CCmdTarget"));
        assert!(view_obj.is_kind_of(&mfc, "CObject"));
        assert!(!view_obj.is_kind_of(&mfc, "CDocument"));

        // Refcounted COW CString.
        let s1 = CString::new("mspaint");
        let mut s2 = s1.clone();
        assert_eq!(s1.ref_count(), 2);
        assert_eq!(s2.ref_count(), 2);
        s2.append(".exe");
        assert_eq!(s1.ref_count(), 1);
        assert_eq!(s2.ref_count(), 1);
        assert_eq!(s1.as_str_owned(), "mspaint");
        assert_eq!(s2.as_str_owned(), "mspaint.exe");
        assert_eq!(s2.left(7).as_str_owned(), "mspaint");
        assert_eq!(s2.right(4).as_str_owned(), ".exe");
        assert_eq!(s2.mid(2, Some(5)).as_str_owned(), "paint");
        assert_eq!(s2.find("paint"), 2);

        // AFX_MSGMAP ON_COMMAND, ON_WM_PAINT, ON_WM_SIZE routing.
        mfc.register_msg_map(AfxMsgMap {
            class_name: "CPaintFrame".to_string(),
            base_class_name: Some("CFrameWnd".to_string()),
            entries: vec![
                AfxMsgMapEntry::on_wm_paint("CPaintFrame::OnPaint"),
                AfxMsgMapEntry::on_wm_size("CPaintFrame::OnSize"),
                AfxMsgMapEntry::on_command(0xE100, "CPaintFrame::OnFileNew"),
            ],
        });

        let hwnd = mfc.create_window("CPaintFrame", "Untitled - Paint", 640, 480, None);
        let paint = mfc
            .dispatch_window_message(hwnd, WM_PAINT, 0, 0)
            .expect("WM_PAINT");
        assert_eq!(paint.handler_name, "CPaintFrame::OnPaint");

        let lparam_size = ((720isize) << 16) | 1024isize;
        let size = mfc
            .dispatch_window_message(hwnd, WM_SIZE, 0, lparam_size)
            .expect("WM_SIZE");
        assert_eq!(size.handler_name, "CPaintFrame::OnSize");
        assert_eq!(mfc.get_window(hwnd).unwrap().width, 1024);
        assert_eq!(mfc.get_window(hwnd).unwrap().height, 720);

        let cmd = mfc
            .dispatch_window_message(hwnd, WM_COMMAND, 0xE100, 0)
            .expect("WM_COMMAND");
        assert_eq!(cmd.handler_name, "CPaintFrame::OnFileNew");
    }

    #[test]
    fn test_mfc42_doc_view_and_winapp_lifecycle() {
        let mut mfc = Mfc42Runtime::new();
        mfc.register_class("CWordPadApp", 200, 1, Some("CWinApp"));
        mfc.register_class("CWordPadDoc", 120, 1, Some("CDocument"));
        mfc.register_class("CWordPadView", 120, 1, Some("CEditView"));
        mfc.register_class("CWordPadFrame", 160, 1, Some("CFrameWnd"));

        // Register a command handler on CDocument to verify Frame -> View -> Doc routing.
        mfc.register_msg_map(AfxMsgMap {
            class_name: "CWordPadDoc".to_string(),
            base_class_name: Some("CDocument".to_string()),
            entries: vec![AfxMsgMapEntry::on_command(0xE103, "CWordPadDoc::OnFileSave")],
        });

        mfc.init_app("WordPad", "CWordPadApp", "notes.rtf", 1);
        let tmpl = mfc.add_doc_template(
            false,
            128,
            "CWordPadDoc",
            "CWordPadFrame",
            "CWordPadView",
            ".rtf",
        );
        let (doc_id, frame_hwnd, view1) = mfc
            .open_document_file(tmpl, Some("notes.rtf"))
            .expect("open_document_file");
        let view2 = mfc
            .attach_view(doc_id, "CWordPadView", frame_hwnd)
            .expect("attach_view");

        // UpdateAllViews from view1 invalidates view2 but not view1.
        let updated = mfc.update_all_views(doc_id, Some(view1), 42);
        assert_eq!(updated, 1);
        assert!(mfc.get_document(doc_id).unwrap().modified);
        assert!(!mfc.get_view(view1).unwrap().invalidated);
        assert!(mfc.get_view(view2).unwrap().invalidated);
        assert_eq!(mfc.get_view(view2).unwrap().last_hint, 42);

        // WM_COMMAND sent to frame routes through active view to CWordPadDoc.
        let routed = mfc
            .dispatch_window_message(frame_hwnd, WM_COMMAND, 0xE103, 0)
            .expect("command routed to document");
        assert_eq!(routed.target_class, "CWordPadDoc");
        assert_eq!(routed.handler_name, "CWordPadDoc::OnFileSave");

        assert!(mfc.run_app());
        assert_eq!(mfc.app().unwrap().state, CWinAppState::Running);
        assert_eq!(mfc.exit_app(0), Some(0));
        assert_eq!(
            mfc.app().unwrap().lifecycle_log,
            vec!["InitInstance", "Run", "ExitInstance(0)"]
        );
    }

    #[test]
    fn test_atl_com_aggregation_idispatch_and_window_thunk() {
        let mut atl = AtlRuntime::new();
        let clsid_outer = AtlGuid(0x1111_2222, 0x3333, 0x4444, [1, 2, 3, 4, 5, 6, 7, 8]);
        let clsid_inner = AtlGuid(0xAAAA_BBBB, 0xCCCC, 0xDDDD, [8, 7, 6, 5, 4, 3, 2, 1]);
        let iid_outer_dual = AtlGuid(0x5555_6666, 0x7777, 0x8888, [1, 1, 2, 2, 3, 3, 4, 4]);
        let iid_inner_agg = AtlGuid(0x9999_0000, 0x1234, 0x5678, [9, 8, 7, 6, 5, 4, 3, 2]);

        atl.register_class(AtlClassSpec {
            clsid: clsid_outer,
            prog_id: "Vibe.OuterCtrl.1".to_string(),
            interfaces: vec![
                ComInterfaceEntry {
                    iid: IID_IDISPATCH,
                    name: "IDispatch".to_string(),
                    aggregated_inner_id: None,
                },
                ComInterfaceEntry {
                    iid: iid_outer_dual,
                    name: "IOuterDual".to_string(),
                    aggregated_inner_id: None,
                },
            ],
            dispatch_members: vec![
                DispatchMember {
                    dispid: 1,
                    name: "Caption".to_string(),
                    is_property: true,
                    value: AtlVariant::Bstr("Initial".to_string()),
                },
                DispatchMember {
                    dispid: 2,
                    name: "Count".to_string(),
                    is_property: true,
                    value: AtlVariant::I4(10),
                },
            ],
        });
        atl.register_class(AtlClassSpec {
            clsid: clsid_inner,
            prog_id: "Vibe.InnerAgg.1".to_string(),
            interfaces: vec![ComInterfaceEntry {
                iid: iid_inner_agg,
                name: "IInnerAgg".to_string(),
                aggregated_inner_id: None,
            }],
            dispatch_members: Vec::new(),
        });

        let outer = atl.create_object(clsid_outer, None).expect("outer");
        let inner = atl.create_object(clsid_inner, Some(outer)).expect("inner");
        assert_eq!(atl.module_lock_count(), 2);
        assert!(atl.attach_aggregate(outer, iid_inner_agg, "IInnerAgg", inner));

        // QueryInterface on outer for aggregated interface resolves to inner.
        assert_eq!(atl.query_interface(outer, iid_inner_agg), Ok(inner));
        // QueryInterface on inner delegates to outer and resolves outer's dual interface!
        assert_eq!(atl.query_interface(inner, iid_outer_dual), Ok(outer));

        // IDispatch case-insensitive GetIDsOfNames + Invoke GET/PUT.
        let dispids = atl
            .get_ids_of_names(outer, &["caption", "COUNT"])
            .expect("GetIDsOfNames");
        assert_eq!(dispids, vec![1, 2]);
        assert_eq!(
            atl.invoke(outer, 1, DISPATCH_PROPERTYGET, &[]),
            Ok(AtlVariant::Bstr("Initial".to_string()))
        );
        assert_eq!(
            atl.invoke(
                outer,
                1,
                DISPATCH_PROPERTYPUT,
                &[AtlVariant::Bstr("Updated".to_string())],
            ),
            Ok(AtlVariant::Bstr("Updated".to_string()))
        );
        assert_eq!(
            atl.invoke(outer, 1, DISPATCH_PROPERTYGET, &[]),
            Ok(AtlVariant::Bstr("Updated".to_string()))
        );

        // CWindowImpl thunking maps HWND -> C++ this_ptr + WndProc.
        let thunk = atl.create_window_thunk(0x0024_8800, "CMyAtlWnd::WindowProc");
        assert!(atl.attach_thunk_to_hwnd(thunk, 0x0001_0042));
        let (this_ptr, proc_name, count) = atl.dispatch_via_thunk(0x0001_0042).expect("thunk");
        assert_eq!(this_ptr, 0x0024_8800);
        assert_eq!(proc_name, "CMyAtlWnd::WindowProc");
        assert_eq!(count, 1);
    }

    #[test]
    fn test_vb6_runtime_thunrtmain_strings_and_variants() {
        let mut vb = Vb6Runtime::new();
        assert_eq!(vb.thun_rt_main("InventoryApp", "frmMain"), 0);
        assert!(vb.app.as_ref().unwrap().running);

        // rtcMsgBox with custom response and default title from project_name.
        vb.set_next_msgbox_response(VB_NO);
        let resp = vb.rtc_msg_box("Save changes?", VB_YES_NO, None);
        assert_eq!(resp, VB_NO);
        assert_eq!(vb.msgbox_log[0].title, "InventoryApp");

        // rtcFileLen virtual file lookup.
        vb.register_virtual_file(r"C:\App\data.mdb", 65536);
        assert_eq!(vb.rtc_file_len(r"c:\app\DATA.MDB"), Ok(65536));
        assert_eq!(vb.rtc_file_len(r"C:\missing.dat"), Err(VB_ERR_FILE_NOT_FOUND));

        // 1-based VB6 string helpers: Mid$, Left$, Right$, InStr, StrConv.
        let s = VbVariant::String("Visual Basic 6.0".to_string());
        assert_eq!(
            vb.rtc_mid_char_var(&s, 8, Some(5)),
            Ok(VbVariant::String("Basic".to_string()))
        );
        assert_eq!(
            vb.rtc_left_char_var(&s, 6),
            Ok(VbVariant::String("Visual".to_string()))
        );
        assert_eq!(
            vb.rtc_right_char_var(&s, 3),
            Ok(VbVariant::String("6.0".to_string()))
        );
        assert_eq!(
            vb.rtc_mid_char_var(&s, 0, Some(2)),
            Err(VB_ERR_INVALID_PROCEDURE_CALL)
        );
        assert_eq!(
            vb.rtc_in_str(1, "Visual Basic 6.0", "basic", VB_BINARY_COMPARE),
            Ok(0)
        );
        assert_eq!(
            vb.rtc_in_str(1, "Visual Basic 6.0", "basic", VB_TEXT_COMPARE),
            Ok(8)
        );
        assert_eq!(
            vb.rtc_str_conv("visual basic runtime", VB_PROPER_CASE),
            "Visual Basic Runtime"
        );
        assert_eq!(vb.rtc_str_conv("AbC", VB_UPPER_CASE), "ABC");
        assert_eq!(vb.rtc_str_conv("AbC", VB_LOWER_CASE), "abc");

        // __vbaVarAdd, __vbaVarCat, __vbaStrCmp.
        assert_eq!(
            vb.vba_var_add(&VbVariant::Long(100), &VbVariant::Long(23)),
            Ok(VbVariant::Long(123))
        );
        assert_eq!(
            vb.vba_var_add(
                &VbVariant::String("VB".to_string()),
                &VbVariant::String("6".to_string()),
            ),
            Ok(VbVariant::String("VB6".to_string()))
        );
        assert_eq!(
            vb.vba_var_cat(&VbVariant::String("Row ".to_string()), &VbVariant::Long(42)),
            VbVariant::String("Row 42".to_string())
        );
        assert_eq!(vb.vba_str_cmp("Alpha", "Beta"), -1);
        assert_eq!(vb.vba_str_cmp("Alpha", "Alpha"), 0);
        assert_eq!(vb.vba_str_cmp("Gamma", "Beta"), 1);
    }
}
