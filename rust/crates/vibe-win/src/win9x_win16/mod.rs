//! Classic Windows 9x/Win16 & Runtime Compatibility Subsystems for vibeOS:
//! `VMM32.VXD`, `IFSMGR.VXD`, `CONFIGMG.VXD`, `KRNL386.EXE`, `msxml6.dll`,
//! `urlmon.dll`, and `vcruntime140.dll`.
//!
//! Submodules:
//! - [`vmm32`]: Windows 95/98/ME Protected-Mode Virtual Machine Manager
//!   (`Vmm32Kernel`, `VM_CB`, `_PageAllocate`/`_PageFree`, VxD registry,
//!   cooperative/preemptive scheduler), `IfsMgr` (VFAT LFN + 8.3 routing and
//!   Ring-0 file I/O), and `ConfigMg` (Plug & Play DevNode tree).
//! - [`krnl386`]: Windows 1.x/2.x/3.x/9x `KRNL386.EXE` Win16 Kernel (LDT
//!   selector allocator, Global/Local 64 KiB heaps, `WIN.INI`/`SYSTEM.INI`
//!   profiles, NE segment/export loader, and `WinExec`).
//! - [`runtime_compat`]: `msxml6.dll` (`XmlDom` XML 1.0 parser + XPath subset),
//!   `urlmon.dll` (`find_mime_from_data`, `co_internet_parse_url`,
//!   `url_download_to_file` + `IBindStatusCallback`, security zones), and
//!   `vcruntime140.dll` (`VcRuntimeSeh` x64 `.pdata`/`UNWIND_INFO` binary
//!   search + `__C_specific_handler` + `__try`/`__finally` termination unwind).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod krnl386;
pub mod runtime_compat;
pub mod vmm32;

pub use krnl386::{
    GHND, GMEM_DISCARDABLE, GMEM_FIXED, GMEM_MOVEABLE, GMEM_ZEROINIT, GPTR, GlobalBlock, IniFile,
    Krnl386, LDT_ACCESS_CODE_RX, LDT_ACCESS_DATA_RW, LHND, LMEM_FIXED, LMEM_MOVEABLE,
    LMEM_ZEROINIT, LOCAL_HEAP_BYTES, LPTR, LdtDescriptor, LocalBlockMeta, LocalHeap64K,
    NE_SEG_DATA, NE_SEG_MOVEABLE, NE_SEG_PRELOAD, NeModule, NeSegment, ParsedNeImage,
    WINEXEC_ERR_BAD_FORMAT, WINEXEC_ERR_FILE_NOT_FOUND, WINEXEC_ERR_OOM,
    WINEXEC_ERR_PATH_NOT_FOUND, Win16Error, Win16Task, parse_ne_image,
};
pub use runtime_compat::{
    BindStatus, EXCEPTION_COLLIDED_UNWIND, EXCEPTION_CONTINUE_EXECUTION, EXCEPTION_CONTINUE_SEARCH,
    EXCEPTION_EXECUTE_HANDLER, EXCEPTION_EXIT_UNWIND, EXCEPTION_NONCONTINUABLE,
    EXCEPTION_TARGET_UNWIND, EXCEPTION_UNWINDING, ExceptionDisposition, ExceptionRecord,
    IBindStatusCallback, ParseAction, RecordingBindCallback, RuntimeFunction, ScopeRecord,
    SehDispatchOutcome, SehError, SpecificHandlerResult, UNW_FLAG_CHAININFO, UNW_FLAG_EHANDLER,
    UNW_FLAG_NHANDLER, UNW_FLAG_UHANDLER, UnwindCode, UnwindInfo, UnwindOpCode, UrlMon,
    UrlMonError, UrlZone, VcRuntimeSeh, X64Context, XmlDom, XmlError, XmlNode, XmlNodeId,
    XmlNodeKind, co_internet_parse_url, find_mime_from_data,
};
pub use vmm32::{
    ACCESS_READONLY, ACCESS_READWRITE, ACCESS_WRITEONLY, ACTION_CREATEALWAYS, ACTION_CREATENEW,
    ACTION_OPENALWAYS, ACTION_OPENEXISTING, ACTION_TRUNCATEEXISTING, CR_INVALID_DEVNODE,
    CR_INVALID_POINTER, CR_NO_SUCH_DEVNODE, CR_OUT_OF_MEMORY, CR_SUCCESS, ConfigMg,
    DN_DISABLEABLE, DN_DRIVER_LOADED, DN_ENUM_LOADED, DN_HAS_PROBLEM, DN_NT_DRIVER,
    DN_NT_ENUMERATOR, DN_ROOT_ENUMERATED, DN_STARTED, DevNode, IfsError, IfsMgr, PAGEFIXED,
    PAGELOCKED, PAGEZEROINIT, PG_HOOKED, PG_SYS, PG_VM, PageAllocation, PnPResource,
    SYSTEM_VM_HANDLE, SchedulingMode, VMM_PAGE_SIZE, VMSTAT_BACKGROUND,
    VMSTAT_CREATING, VMSTAT_EXCLUSIVE, VMSTAT_IDLE, VMSTAT_PM_EXEC, VMSTAT_SUSPENDED,
    VXD_ID_CONFIGMG, VXD_ID_IFSMGR, VXD_ID_IOS, VXD_ID_VCACHE, VXD_ID_VDD, VXD_ID_VFAT,
    VXD_ID_VKD, VXD_ID_VMD, VXD_ID_VMM, VXD_ID_VPICD, VXD_ID_VTD, VfatEntry, VmClientRegs,
    VmControlBlock, Vmm32Error, Vmm32Kernel, VxdCallResult, VxdDescriptor,
    generate_vfat_short_name,
};

#[cfg(test)]
mod integration_tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn win9x_vmm32_ifsmgr_configmg_and_krnl386_boot_flow() {
        // 1. Boot VMM32, spawn a DOS VM, allocate flat pages, and dispatch VxD calls.
        let mut vmm = Vmm32Kernel::new();
        let dos_vm = vmm.create_vm("MSDOS7", 40, 15);
        let (page_h, lin_addr) = vmm
            .page_allocate(1, PG_SYS, SYSTEM_VM_HANDLE, PAGEZEROINIT | PAGEFIXED)
            .unwrap();
        vmm.write_linear(lin_addr, b"VMM32_BOOT").unwrap();
        assert_eq!(vmm.read_linear(lin_addr, 10).unwrap(), b"VMM32_BOOT");
        assert_eq!(
            vmm.dispatch_vxd_call(((VXD_ID_IFSMGR as u32) << 16) | 0x0032)
                .unwrap()
                .service_name,
            "IFSMgr_Ring0_FileIO"
        );
        vmm.schedule_tick(25).unwrap();
        assert_eq!(vmm.get_cur_vm_handle(), dos_vm);
        vmm.page_free(page_h).unwrap();

        // 2. Verify CONFIGMG PnP tree reports every device clean and started.
        let cm = ConfigMg::new();
        for dn in cm.enumerate_all() {
            let (status, problem) = cm.cm_get_devnode_status(dn).unwrap();
            assert_eq!(problem, 0);
            assert_ne!(status & DN_STARTED, 0);
        }

        // 3. Persist WIN.INI via IFSMGR Ring-0 I/O and load into KRNL386.
        let mut ifs = IfsMgr::new();
        let fh = ifs
            .r0_open_create_file(
                "C:\\WINDOWS\\Long Profile Backup.ini",
                ACCESS_READWRITE,
                ACTION_CREATEALWAYS,
                0x20,
            )
            .unwrap();
        let mut krnl = Krnl386::new();
        krnl.write_profile_string("vibeOS", "Version", Some("98SE"));
        let ini_text = format!(
            "[vibeOS]\r\nVersion={}\r\n",
            krnl.get_profile_string("vibeOS", "Version", "")
        );
        ifs.r0_write_file(fh, Some(0), ini_text.as_bytes()).unwrap();
        ifs.r0_close_file(fh).unwrap();

        let short = ifs
            .resolve_to_short("C:\\WINDOWS\\Long Profile Backup.ini")
            .unwrap();
        assert_eq!(short, "C:\\WINDOWS\\LONGPR~1.INI");

        // 4. Launch a Win16 task and resolve built-in USER export.
        let huser = krnl.get_module_handle("USER").unwrap();
        let (sel, off) = krnl.get_proc_address_by_name(huser, "MessageBox").unwrap();
        assert_ne!(sel, 0);
        assert!(off > 0);
        assert!(krnl.win_exec("WINFILE.EXE", 1) > 31);
    }

    #[test]
    fn runtime_compat_urlmon_msxml6_and_vcruntime140_pipeline() {
        // 1. Download an XML manifest via urlmon.dll with IBindStatusCallback.
        let manifest_xml = br#"<?xml version="1.0"?><manifest><pkg name="vc140" arch="x64">ready</pkg></manifest>"#;
        let mut um = UrlMon::new();
        um.register_resource("https://updates.vibeos.example/manifest.xml", manifest_xml.to_vec(), None);
        assert_eq!(
            um.map_url_to_zone("https://updates.vibeos.example/manifest.xml"),
            UrlZone::Internet
        );
        let mut cb = RecordingBindCallback::default();
        let mime = um
            .url_download_to_file(
                "https://updates.vibeos.example/manifest.xml",
                "C:\\TEMP\\manifest.xml",
                16,
                &mut cb,
            )
            .unwrap();
        assert_eq!(mime, "text/xml");

        // 2. Parse downloaded bytes with msxml6.dll XmlDom and query via XPath.
        let raw = um.get_downloaded_file("C:\\TEMP\\manifest.xml").unwrap();
        let mut dom = XmlDom::new();
        dom.load_xml(std::str::from_utf8(raw).unwrap()).unwrap();
        let node = dom
            .select_single_node("/manifest/pkg[@arch='x64']")
            .unwrap()
            .unwrap();
        assert_eq!(dom.attribute(node, "name"), Some("vc140"));
        assert_eq!(dom.text_content(node), "ready");

        // 3. Exercise vcruntime140.dll SEH ContinueExecution filter + constant-1 handler.
        let base = 0x0000_0001_4000_0000u64;
        let mut seh = VcRuntimeSeh::new();
        let mut infos = BTreeMap::new();
        infos.insert(
            0x3000,
            UnwindInfo {
                version: 1,
                flags: UNW_FLAG_EHANDLER | UNW_FLAG_UHANDLER,
                size_of_prolog: 0,
                frame_register: 0,
                frame_offset: 0,
                unwind_codes: Vec::new(),
                exception_handler_rva: 0x4000,
                scope_table: vec![
                    ScopeRecord {
                        begin_address: 0x1010,
                        end_address: 0x1050,
                        handler_address: 0x1060,
                        jump_target: 0, // __finally
                    },
                    ScopeRecord {
                        begin_address: 0x1000,
                        end_address: 0x1080,
                        handler_address: 1, // __except(1)
                        jump_target: 0x1090,
                    },
                ],
            },
        );
        seh.add_function_table(
            base,
            0x10000,
            vec![RuntimeFunction {
                begin_address: 0x1000,
                end_address: 0x1100,
                unwind_info_address: 0x3000,
            }],
            infos,
        );

        let mut ctx = X64Context {
            rip: base + 0x1020,
            rsp: 0x20_0000,
            ..X64Context::default()
        };
        let exc = ExceptionRecord {
            exception_code: 0xE06D_7363, // MSVC C++ EH code
            exception_flags: 0,
            exception_address: ctx.rip,
            parameters: Vec::new(),
        };
        let outcome = seh.dispatch_exception(&exc, &mut ctx, |_, _| EXCEPTION_CONTINUE_SEARCH, |_, _| {});
        assert_eq!(
            outcome,
            SehDispatchOutcome::Handled {
                handler_rip: base + 0x1090,
                finally_handlers_run: vec![0x1060],
            }
        );
    }
}
