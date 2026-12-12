#![forbid(unsafe_code)]

//! Wave 128: Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the
//! top Win16 & Win9x `.DRV`, `.DLL`, and `.VXD` modules loaded across Windows
//! 1.01, 2.03, 3.0, 3.1, 95, 98, and ME.
//!
//! Submodules:
//! - [`win16_drivers`]: `comm.drv`, `system.drv`, `keyboard.drv`, `mouse.drv`,
//!   `display.drv`/`vga.drv`, `sound.drv`/`mmsystem.dll`, `fonts.dll` (FNT 2.0/3.0),
//!   `shell.dll` (16-bit), `commdlg.dll` (16-bit), `ddeml.dll` (16-bit),
//!   `lzexpand.dll` (SZDD LZSS), and `ver.dll`.
//! - [`win9x_vxds`]: `Win9xVxdFabric` covering `vmm.vxd`, `vpicd.vxd`, `vtd.vxd`,
//!   `vkd.vxd`, `vmouse.vxd`, `vdd.vxd`, `ifsmgr.vxd`, `ios.vxd`, `configmg.vxd`,
//!   `vfat.vxd`, `vcache.vxd`, `vwin32.vxd`, `vxdldr.vxd`, and `ntkern.vxd`.

pub mod win16_drivers;
pub mod win9x_vxds;

pub use win16_drivers::{
    BITSPIXEL, CE_BREAK, CE_CTSTO, CE_DNS, CE_DSRTO, CE_FRAME, CE_IOE, CE_MODE, CE_OOP,
    CE_OVERRUN, CE_PTO, CE_RLSDTO, CE_RXOVER, CE_RXPARITY, CE_TXFULL, COLORRES, ChooseColor16,
    ChooseFont16, ComStat16, CommDlg16Dll, CommDrv, DMLERR_INVALIDPARAMETER, DMLERR_NO_CONV_ESTABLISHED,
    DMLERR_NO_ERROR, DMLERR_NOTPROCESSED, DNS_REGISTER, DNS_UNREGISTER, DRIVERVERSION, DT_RASDISPLAY,
    Dcb16, Ddeml16Dll, DisplayDrv, EVENPARITY, ExtractIconResult, FNT_HEADER_SIZE_20,
    FNT_HEADER_SIZE_30, FNT_VERSION_20, FNT_VERSION_30, FixedFileInfo16, FntGlyphEntry, FntHeader,
    FntParseError, HORZRES, HORZSIZE, IE_BADID, IE_BAUDRATE, IE_BYTESIZE, IE_DEFAULT, IE_HARDWARE,
    IE_MEMORY, IE_NOPEN, IE_OPEN, Icon16, KeyboardDrv, LOGPIXELSX, LOGPIXELSY, LzError, MARKPARITY,
    MAX_SYSTEM_TIMERS, MMSYSERR_BADDEVICEID, MMSYSERR_INVALHANDLE, MMSYSERR_NOERROR, MouseDrv,
    MouseEvent, MouseInfo, NOPARITY, NUMBRUSHES, NUMCOLORS, NUMFONTS, NUMPENS, ODDPARITY,
    ONE5STOPBITS, ONESTOPBIT, OpenFileName16, PLANES, ParsedFntFont, RASTERCAPS, SND_ASYNC,
    SND_LOOP, SND_MEMORY, SND_NODEFAULT, SND_NOSTOP, SND_SYNC, SPACEPARITY, SZDD_MAGIC, Shell16Dll,
    SoundDrv, SystemDrv, SystemDrvError, SystemTimer, TECHNOLOGY, TWOSTOPBITS, VERTRES, VERTSIZE,
    VK_BACK, VK_CAPITAL, VK_CONTROL, VK_ESCAPE, VK_MENU, VK_RETURN, VK_SHIFT, VK_SPACE, VK_TAB,
    VerDll, VerQueryResult, VersionResource, WAVE_FORMAT_PCM, WAVERR_BADFORMAT, WaveFormatEx,
    Win16DeviceDrivers, XTYP_EXECUTE, XTYP_POKE, XTYP_REQUEST, build_synthetic_fnt,
    get_expanded_name, lz_compress_szdd, lz_expand, parse_fnt,
};

pub use win9x_vxds::{
    CONFIGMG_DEVICE_ID, ConfigMgVxd, DEVICE_INIT, DIOC_CLOSEHANDLE, DIOC_OPEN, DiocCompletion,
    DiocResult, HEAPZEROINIT, IFSMGR_DEVICE_ID, IOS_DEVICE_ID, IRP_MJ_CLOSE, IRP_MJ_CREATE,
    IRP_MJ_DEVICE_CONTROL, IRP_MJ_PNP, IRP_MJ_READ, IRP_MJ_WRITE, IfsMgrVxd, IosDevice, IosVxd,
    IrpCompletion, NTKERN_DEVICE_ID, NtKernVxd, PAGEFIXED, PAGEZEROINIT, PG_SYS, PG_VM,
    PnPDevNode, Ring0FileOp, Ring0FileResult, SYS_CRITICAL_INIT, SYS_DYNAMIC_DEVICE_EXIT,
    SYS_DYNAMIC_DEVICE_INIT, VCACHE_DEVICE_ID, VDD_DEVICE_ID, VFAT_DEVICE_ID, VKD_DEVICE_ID,
    VMM_DEVICE_ID, VMM_PAGE_SIZE, VMOUSE_DEVICE_ID, VPICD_DEVICE_ID, VTD_DEVICE_ID,
    VWIN32_DEVICE_ID, VWIN32_DIOC_DOS_DRIVEINFO, VWIN32_DIOC_DOS_INT13, VWIN32_DIOC_DOS_INT25,
    VWIN32_DIOC_DOS_INT26, VWIN32_DIOC_DOS_IOCTL, VXDLDR_DEVICE_ID, VcacheBlockKey, VcacheVxd,
    VddMode, VddVxd, VfatFileEntry, VfatVxd, VkdVxd, VmmPageAlloc, VmmVxd, VmouseEvent, VmouseVxd,
    VpicdVxd, VtdVxd, Vwin32Vxd, VxdDdb, VxdError, VxdLdrEvent, VxdLdrVxd, W32_DEVICEIOCONTROL,
    WdmDeviceObject, WdmDriverObject, Win9xVxdFabric, make_ddb_name,
};

/// Unified Win16 & Win9x driver and VxD runtime.
#[derive(Debug, Clone)]
pub struct Win16Win9xRuntime {
    pub comm: CommDrv,
    pub system: SystemDrv,
    pub devices: Win16DeviceDrivers,
    pub vxds: Win9xVxdFabric,
}

impl Default for Win16Win9xRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl Win16Win9xRuntime {
    pub fn new() -> Self {
        Self {
            comm: CommDrv::new(),
            system: SystemDrv::new(),
            devices: Win16DeviceDrivers::new(),
            vxds: Win9xVxdFabric::new(),
        }
    }

    /// Advances `system.drv`, `mmsystem.dll`, `vtd.vxd`, and `ntkern.vxd` clocks together.
    /// Returns any `system.drv` timer callbacks fired during `delta_ms`.
    pub fn tick_ms(&mut self, delta_ms: u32) -> Vec<(u16, u32)> {
        self.devices.sound.advance_time(delta_ms);
        self.vxds.vtd.advance_ms(delta_ms);
        self.vxds.ntkern.advance_ms(delta_ms);
        self.system.advance_msec(delta_ms)
    }

    /// Returns a summary of all built-in Win16 drivers/DLLs and currently loaded Win9x VxDs.
    pub fn loaded_module_summary(&self) -> Vec<String> {
        let mut out = vec![
            "comm.drv".to_string(),
            "system.drv".to_string(),
            "keyboard.drv".to_string(),
            "mouse.drv".to_string(),
            self.devices.display.driver_name.clone(),
            "sound.drv".to_string(),
            "mmsystem.dll".to_string(),
            "fonts.dll".to_string(),
            "shell.dll".to_string(),
            "commdlg.dll".to_string(),
            "ddeml.dll".to_string(),
            "lzexpand.dll".to_string(),
            "ver.dll".to_string(),
        ];
        for vxd_name in self.vxds.loaded_vxd_names() {
            out.push(format!("{}.vxd", vxd_name.to_ascii_lowercase()));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn test_comm_drv_serial_and_parallel_io() {
        let mut comm = CommDrv::new();

        // Open COM1 and enable loopback
        let cid = comm.open_comm("COM1:", 128, 128).expect("open COM1");
        assert_eq!(cid, 0);
        assert_eq!(comm.open_comm("COM1", 128, 128), Err(IE_OPEN));

        let mut dcb = comm.get_comm_state(cid).expect("get DCB");
        dcb.baud_rate = 19200;
        dcb.byte_size = 8;
        assert_eq!(comm.set_comm_state(&dcb), 0);
        assert_eq!(comm.get_comm_state(cid).unwrap().baud_rate, 19200);

        // Invalid byte size rejected
        let mut bad_dcb = dcb.clone();
        bad_dcb.byte_size = 9;
        assert_eq!(comm.set_comm_state(&bad_dcb), IE_BYTESIZE);

        // Loopback write + read
        comm.set_loopback(cid, true).unwrap();
        assert_eq!(comm.write_comm(cid, b"ATZ\r\n").unwrap(), 5);
        let (err_flags, stat) = comm.get_comm_error(cid).unwrap();
        assert_eq!(err_flags, 0);
        assert_eq!(stat.cb_in_que, 5);
        assert_eq!(comm.read_comm(cid, 3).unwrap(), b"ATZ");
        assert_eq!(comm.read_comm(cid, 10).unwrap(), b"\r\n");

        // LPT1 parallel printer port
        let lpt = comm.open_comm("LPT1:", 0, 256).expect("open LPT1");
        assert_eq!(lpt, 0x80);
        assert_eq!(comm.write_comm(lpt, b"HELLO LPT1").unwrap(), 10);
        assert_eq!(comm.drain_tx(lpt).unwrap(), b"HELLO LPT1");

        assert_eq!(comm.close_comm(cid), 0);
        assert_eq!(comm.close_comm(cid), IE_NOPEN);
        assert_eq!(comm.close_comm(lpt), 0);
    }

    #[test]
    fn test_system_drv_timers_inquire_and_fpu_size() {
        let mut sys = SystemDrv::new();
        assert_eq!(sys.inquire_system(0, 0), (55, 0));
        assert_eq!(sys.get_80x87_save_size(), 94);
        sys.set_protected_32bit_fpu(true);
        assert_eq!(sys.get_80x87_save_size(), 108);

        let t1 = sys.create_system_timer(100, 0x1001).expect("timer 1");
        let t2 = sys.create_system_timer(200, 0x2002).expect("timer 2");
        assert_eq!(sys.active_timer_count(), 2);

        let fired1 = sys.advance_msec(150);
        assert_eq!(fired1, vec![(t1, 0x1001)]);
        assert_eq!(sys.get_system_msec_count(), 150);

        let fired2 = sys.advance_msec(100);
        assert_eq!(fired2, vec![(t1, 0x1001), (t2, 0x2002)]);
        assert_eq!(sys.get_system_msec_count(), 250);

        sys.kill_system_timer(t1).unwrap();
        assert_eq!(sys.active_timer_count(), 1);
        assert_eq!(sys.kill_system_timer(t1), Err(SystemDrvError::InvalidTimerHandle(t1)));
    }

    #[test]
    fn test_win16_keyboard_mouse_display_sound_drivers() {
        let mut dev = Win16DeviceDrivers::new();

        // keyboard.drv
        let scan_a = dev.keyboard.oem_key_scan(b'A');
        assert_eq!(scan_a & 0xFFFF, 0x1E);
        assert_eq!(scan_a >> 16, 1); // Shift bit
        let vk_q = dev.keyboard.vk_key_scan(b'q');
        assert_eq!(vk_q & 0xFF, b'Q' as u16);
        assert_eq!(vk_q >> 8, 0);
        let mut key_state = [0u8; 256];
        key_state[VK_SHIFT as usize] = 0x80;
        assert_eq!(dev.keyboard.to_ascii(b'A' as u16, 0x1E, &key_state), vec![b'A']);
        assert_eq!(dev.keyboard.to_ascii(b'1' as u16, 0x02, &key_state), vec![b'!']);

        // mouse.drv
        let info = dev.mouse.inquire();
        assert!(info.ms_exists && info.ms_num_buttons == 2);
        assert!(dev.mouse.inject_event(10, -5, 1).is_none());
        dev.mouse.enable(0xCAFE);
        let ev = dev.mouse.inject_event(10, -5, 1).expect("mouse event");
        assert_eq!(ev.callback_id, 0xCAFE);
        dev.mouse.disable();
        assert!(!dev.mouse.is_enabled());

        // display.drv / vga.drv
        assert_eq!(dev.display.get_device_caps(HORZRES), 640);
        assert_eq!(dev.display.get_device_caps(VERTRES), 480);
        assert_eq!(dev.display.get_device_caps(NUMCOLORS), 16);
        assert_eq!(dev.display.get_device_caps(LOGPIXELSX), 96);

        // sound.drv / mmsystem.dll
        assert!(dev.sound.snd_play_sound(Some("CHORD.WAV"), SND_ASYNC));
        assert!(!dev.sound.snd_play_sound(Some("DING.WAV"), SND_ASYNC | SND_NOSTOP));
        assert!(dev.sound.snd_play_sound(None, 0));
        let fmt = WaveFormatEx {
            format_tag: WAVE_FORMAT_PCM,
            channels: 1,
            samples_per_sec: 22050,
            avg_bytes_per_sec: 22050,
            block_align: 1,
            bits_per_sample: 8,
        };
        let hwo = dev.sound.wave_out_open(0, fmt).expect("waveOutOpen");
        assert_eq!(dev.sound.wave_out_write(hwo, &[0x80; 512]), MMSYSERR_NOERROR);
        assert_eq!(dev.sound.wave_out_bytes_written(hwo), Some(512));
        assert_eq!(dev.sound.wave_out_close(hwo), MMSYSERR_NOERROR);
        dev.sound.advance_time(42);
        assert_eq!(dev.sound.time_get_time(), 42);
    }

    #[test]
    fn test_fonts_dll_fnt_20_and_30_parsing() {
        let blob20 = build_synthetic_fnt(FNT_VERSION_20, "System", 16, 32, 126);
        let parsed20 = parse_fnt(&blob20).expect("parse FNT 2.0");
        assert_eq!(parsed20.header.version, FNT_VERSION_20);
        assert_eq!(parsed20.header.face_name, "System");
        assert_eq!(parsed20.header.pix_height, 16);
        assert_eq!(parsed20.glyphs.len(), 95);
        assert_eq!(parsed20.glyphs[0].ch, b' ');
        assert_eq!(parsed20.glyphs[0].width, 8);

        let blob30 = build_synthetic_fnt(FNT_VERSION_30, "Fixedsys", 15, 32, 127);
        let parsed30 = parse_fnt(&blob30).expect("parse FNT 3.0");
        assert_eq!(parsed30.header.version, FNT_VERSION_30);
        assert_eq!(parsed30.header.face_name, "Fixedsys");
        assert_eq!(parsed30.header.flags, 0x0001);
        assert_eq!(parsed30.glyphs.len(), 96);

        let mut dev = Win16DeviceDrivers::new();
        let idx = dev.load_fnt_font(&blob30).expect("load FNT 3.0");
        assert_eq!(idx, 0);
        assert_eq!(dev.loaded_fonts[0].header.face_name, "Fixedsys");
    }

    #[test]
    fn test_shell16_and_commdlg16() {
        let mut dev = Win16DeviceDrivers::new();

        // shell.dll DragAcceptFiles + ExtractIcon
        dev.shell.drag_accept_files(0x0100, true);
        let hdrop = dev
            .shell
            .drop_files(0x0100, vec!["C:\\README.TXT".into(), "C:\\WIN.INI".into()])
            .expect("hdrop");
        assert_eq!(dev.shell.drag_query_file_count(hdrop), 2);
        assert_eq!(dev.shell.drag_query_file(hdrop, 1), Some("C:\\WIN.INI"));
        assert!(dev.shell.drag_finish(hdrop));

        dev.shell.register_icon_archive(
            "PROGMAN.EXE",
            vec![
                Icon16 { handle: 0x101, width: 32, height: 32, bpp: 4 },
                Icon16 { handle: 0x102, width: 32, height: 32, bpp: 4 },
            ],
        );
        assert_eq!(dev.shell.extract_icon("progman.exe", -1), ExtractIconResult::Count(2));
        assert_eq!(dev.shell.extract_icon("progman.exe", 1), ExtractIconResult::Handle(0x102));

        // commdlg.dll
        dev.commdlg
            .queue_open_file_response(Some("C:\\WINDOWS\\NOTEPAD.EXE".into()));
        let mut ofn = OpenFileName16 {
            title: "Open".into(),
            filter: "*.EXE".into(),
            initial_dir: "C:\\WINDOWS".into(),
            file_path: String::new(),
            flags: 0,
        };
        assert!(dev.commdlg.get_open_file_name(&mut ofn));
        assert_eq!(ofn.file_path, "C:\\WINDOWS\\NOTEPAD.EXE");
    }

    #[test]
    fn test_ddeml16_initialize_connect_and_transactions() {
        let mut dde = Ddeml16Dll::new();
        let server_inst = dde.dde_initialize(0).expect("server init");
        let client_inst = dde.dde_initialize(0).expect("client init");

        assert_eq!(
            dde.dde_name_service(server_inst, "PROGMAN", DNS_REGISTER),
            DMLERR_NO_ERROR
        );
        dde.dde_register_topic_item("PROGMAN", "PROGMAN", "GROUPS", b"Main\r\nGames\r\n".to_vec());

        let hconv = dde
            .dde_connect(client_inst, "PROGMAN", "PROGMAN")
            .expect("DdeConnect");
        let groups = dde
            .dde_client_transaction(client_inst, hconv, XTYP_REQUEST, "GROUPS", &[])
            .expect("XTYP_REQUEST");
        assert_eq!(groups, b"Main\r\nGames\r\n");

        dde.dde_client_transaction(client_inst, hconv, XTYP_POKE, "STATUS", b"READY")
            .expect("XTYP_POKE");
        let status = dde
            .dde_client_transaction(client_inst, hconv, XTYP_REQUEST, "STATUS", &[])
            .expect("XTYP_REQUEST status");
        assert_eq!(status, b"READY");

        dde.dde_client_transaction(
            client_inst,
            hconv,
            XTYP_EXECUTE,
            "",
            b"[CreateGroup(Accessories)]",
        )
        .expect("XTYP_EXECUTE");
        assert_eq!(dde.executed_commands().len(), 1);
        assert_eq!(dde.executed_commands()[0].2, "[CreateGroup(Accessories)]");

        assert!(dde.dde_disconnect(hconv));
        assert!(dde.dde_uninitialize(client_inst));
        assert!(dde.dde_uninitialize(server_inst));
    }

    #[test]
    fn test_lzexpand_szdd_roundtrip_and_ver_dll() {
        let original = b"Windows 3.1 Setup File! Windows 3.1 Setup File! AAAAAAAAAAAAAAAABBBBBBBB";
        let compressed = lz_compress_szdd(original, b'l');
        assert_eq!(&compressed[..8], &SZDD_MAGIC);
        assert!(compressed.len() < original.len());
        let expanded = lz_expand(&compressed).expect("lz_expand");
        assert_eq!(expanded, original);
        assert_eq!(get_expanded_name("KRNL386.DL_", b'L'), "KRNL386.DLL");

        // ver.dll
        let mut ver = VerDll::new();
        let mut strings = BTreeMap::new();
        strings.insert("FileDescription".into(), "Windows Kernel".into());
        strings.insert("FileVersion".into(), "3.10".into());
        ver.register_file_version(
            "C:\\WINDOWS\\SYSTEM\\KRNL386.EXE",
            VersionResource {
                fixed: FixedFileInfo16 {
                    file_version_ms: 0x0003_000A,
                    file_version_ls: 0,
                    product_version_ms: 0x0003_000A,
                    product_version_ls: 0,
                    file_flags: 0,
                    file_os: 0x0001_0001,
                    file_type: 1,
                },
                strings,
            },
        );
        assert!(ver.get_file_version_info_size("C:\\WINDOWS\\SYSTEM\\KRNL386.EXE") > 52);
        let res = ver
            .get_file_version_info("c:\\windows\\system\\krnl386.exe")
            .expect("ver info");
        assert_eq!(
            ver.ver_query_value(res, "\\StringFileInfo\\040904E4\\FileDescription"),
            Some(VerQueryResult::Text("Windows Kernel"))
        );
    }

    #[test]
    fn test_vmm_vxd_pages_heap_vm_and_v86_int_chain() {
        let mut fabric = Win9xVxdFabric::new();
        assert_eq!(fabric.loaded_vxd_count(), 14);

        // VMMCall Get_Cur_VM_Handle
        let cur_vm = fabric
            .dispatch_vxd_call(((VMM_DEVICE_ID as u32) << 16) | 0x0001, &[])
            .expect("Get_Cur_VM_Handle");
        assert_eq!(cur_vm, VmmVxd::SYSTEM_VM_HANDLE);

        // _PageAllocate & _HeapAllocate
        let page_alloc = fabric
            .vmm
            .page_allocate(4, PG_SYS, 0, PAGEZEROINIT | PAGEFIXED)
            .expect("_PageAllocate");
        assert_eq!(page_alloc.data.len(), 4 * VMM_PAGE_SIZE);
        assert!(page_alloc.data.iter().all(|&b| b == 0));
        assert_eq!(fabric.vmm.page_count(), 4);

        let heap_ptr = fabric
            .vmm
            .heap_allocate(256, HEAPZEROINIT)
            .expect("_HeapAllocate");
        assert_eq!(fabric.vmm.heap_slice(heap_ptr).unwrap().len(), 256);

        // Hook_V86_Int_Chain (LIFO order)
        fabric.vmm.hook_v86_int_chain(0x21, 0xAAAA);
        fabric.vmm.hook_v86_int_chain(0x21, 0xBBBB);
        assert_eq!(fabric.vmm.get_v86_int_chain(0x21), &[0xBBBB, 0xAAAA]);
        assert!(fabric.vmm.unhook_v86_int_chain(0x21, 0xBBBB));
        assert_eq!(fabric.vmm.get_v86_int_chain(0x21), &[0xAAAA]);

        fabric.vmm.page_free(page_alloc.handle).unwrap();
        fabric.vmm.heap_free(heap_ptr).unwrap();
    }

    #[test]
    fn test_ifsmgr_vxd_ring0_fileio_and_lfn_83_short_names() {
        let mut fabric = Win9xVxdFabric::new();

        // LFN -> 8.3 generation with collision resolution
        let mut existing = Vec::new();
        let s1 = IfsMgrVxd::generate_short_name_83("Program Files", &existing);
        assert_eq!(s1, "PROGRA~1");
        existing.push(s1);

        let s2 = IfsMgrVxd::generate_short_name_83("Program Files (x86)", &existing);
        assert_eq!(s2, "PROGRA~2");
        existing.push(s2);

        let s3 = IfsMgrVxd::generate_short_name_83("My Long Document.html", &existing);
        assert_eq!(s3, "MYLONG~1.HTM");

        let s4 = IfsMgrVxd::generate_short_name_83("AUTOEXEC.BAT", &existing);
        assert_eq!(s4, "AUTOEXEC.BAT");

        // IFSMgr_Ring0_FileIO
        let opened = fabric
            .ifsmgr
            .ring0_file_io(Ring0FileOp::OpenCreate, "C:\\WINDOWS\\SYSTEM.DAT", 0, &[])
            .expect("R0 open");
        fabric
            .ifsmgr
            .ring0_file_io(Ring0FileOp::Write, "", opened.handle, b"CREG\x01\x00\x00\x00")
            .expect("R0 write");
        let sz = fabric
            .ifsmgr
            .ring0_file_io(Ring0FileOp::GetFileSize, "", opened.handle, &[])
            .expect("R0 size");
        assert_eq!(sz.bytes_transferred, 8);
        fabric
            .ifsmgr
            .ring0_file_io(Ring0FileOp::Close, "", opened.handle, &[])
            .expect("R0 close");

        // vfat.vxd lookup by both LFN and 8.3 short name
        fabric
            .vfat
            .create_file("My Long Report.txt", b"hello vfat".to_vec())
            .expect("vfat create");
        assert_eq!(
            fabric.vfat.lookup("MYLONG~1.TXT").unwrap().data,
            b"hello vfat"
        );
        assert_eq!(
            fabric.vfat.lookup("my long report.txt").unwrap().short_name,
            "MYLONG~1.TXT"
        );
    }

    #[test]
    fn test_vcache_vxd_lru_eviction_and_dirty_flush() {
        let mut vcache = VcacheVxd::new(2);
        let k1 = VcacheBlockKey { volume_id: 1, block_num: 10 };
        let k2 = VcacheBlockKey { volume_id: 1, block_num: 20 };
        let k3 = VcacheBlockKey { volume_id: 1, block_num: 30 };

        vcache.insert_block(k1, vec![1, 2, 3], true);
        vcache.insert_block(k2, vec![4, 5, 6], false);

        // Touch k1 so k2 becomes LRU
        assert_eq!(vcache.find_block(k1), Some(&[1, 2, 3][..]));
        assert_eq!(vcache.find_block(k3), None);

        // Inserting k3 evicts k2 (clean)
        vcache.insert_block(k3, vec![7, 8, 9], true);
        assert_eq!(vcache.find_block(k2), None);
        assert_eq!(vcache.find_block(k1), Some(&[1, 2, 3][..]));
        assert_eq!(vcache.find_block(k3), Some(&[7, 8, 9][..]));

        let flushed = vcache.flush_volume(1);
        assert_eq!(flushed, 2);
        let (hits, misses, evictions) = vcache.stats();
        assert_eq!(hits, 3);
        assert_eq!(misses, 2);
        assert_eq!(evictions, 1);
        assert_eq!(vcache.flushed_dirty_blocks().len(), 2);
    }

    #[test]
    fn test_vxdldr_dynamic_lifecycle_and_vwin32_dioc() {
        let mut fabric = Win9xVxdFabric::new();

        // Dynamic VxD load + refcounting + unload
        let id = fabric
            .vxdldr_load_device("CUSTOM.VXD", 0x1234, 0x5000_0000)
            .expect("load custom vxd");
        assert_eq!(id, 0x1234);
        assert!(fabric.find_ddb_by_name("CUSTOM").is_some());

        // Second load increments refcount
        assert_eq!(
            fabric.vxdldr_load_device("CUSTOM.VXD", 0x1234, 0x5000_0000).unwrap(),
            0x1234
        );
        assert!(!fabric.vxdldr_unload_device("CUSTOM").unwrap());
        assert!(fabric.vxdldr_unload_device("CUSTOM").unwrap());
        assert!(fabric.find_ddb_by_name("CUSTOM").is_none());
        assert_eq!(fabric.vxdldr.events().len(), 2);
        assert_eq!(fabric.vxdldr.events()[0].control_msg, SYS_DYNAMIC_DEVICE_INIT);
        assert_eq!(fabric.vxdldr.events()[1].control_msg, SYS_DYNAMIC_DEVICE_EXIT);

        // Static VxD cannot be unloaded
        assert!(fabric.vxdldr_unload_device("VMM").is_err());

        // vwin32.vxd DeviceIoControl + DIOC completion log
        let res = fabric.vwin32.device_io_control(
            "VWIN32",
            VWIN32_DIOC_DOS_DRIVEINFO,
            &[],
            Some(0xBEEF),
        );
        assert_eq!(res.status, 0);
        assert_eq!(res.out_buf.len(), 16);
        assert_eq!(fabric.vwin32.completions().len(), 1);
        assert_eq!(fabric.vwin32.completions()[0].overlapped_event, Some(0xBEEF));
    }

    #[test]
    fn test_runtime_tick_and_remaining_vxds_integration() {
        let mut rt = Win16Win9xRuntime::new();

        // vpicd.vxd IRQ virtualization
        rt.vxds.vpicd.virtualize_irq(1, VKD_DEVICE_ID).unwrap();
        rt.vxds.vpicd.set_int_request(1);
        assert_eq!(rt.vxds.vpicd.acknowledge_highest(), Some(1));
        rt.vxds.vpicd.phys_eoi(1);

        // configmg.vxd PnP tree
        let pci_bus = rt
            .vxds
            .configmg
            .create_devnode(ConfigMgVxd::ROOT_DEVNODE, "PCI\\VEN_8086&DEV_1237")
            .unwrap();
        rt.vxds
            .configmg
            .allocate_resources(pci_bus, Some(11), Some(0xC000), Some(0xE000_0000))
            .unwrap();
        assert_eq!(rt.vxds.configmg.get_children(ConfigMgVxd::ROOT_DEVNODE), vec![pci_bus]);

        // ios.vxd sector I/O
        rt.vxds.ios.register_dcb(0x80, "IDE0", 512);
        rt.vxds.ios.write_sector(0x80, 0, b"BOOTSECTOR").unwrap();
        let sec0 = rt.vxds.ios.read_sector(0x80, 0).unwrap();
        assert_eq!(&sec0[..10], b"BOOTSECTOR");

        // ntkern.vxd WDM shim
        let drv = rt.vxds.ntkern.load_wdm_driver("usbhub.sys");
        let dev = rt
            .vxds
            .ntkern
            .io_create_device(drv, "\\Device\\USBPDO-0")
            .unwrap();
        let irp = rt
            .vxds
            .ntkern
            .io_call_driver(dev, IRP_MJ_PNP, &[1, 2, 3, 4])
            .unwrap();
        assert_eq!(irp.status, 0);
        assert_eq!(irp.information, 4);

        // Unified runtime clock tick
        let timer = rt.system.create_system_timer(60, 0x777).unwrap();
        let fired = rt.tick_ms(120);
        assert_eq!(fired, vec![(timer, 0x777), (timer, 0x777)]);
        assert_eq!(rt.devices.sound.time_get_time(), 120);
        assert_eq!(rt.vxds.vtd.get_cur_time(), 120);
        assert!(rt.loaded_module_summary().len() >= 27);
    }
}
