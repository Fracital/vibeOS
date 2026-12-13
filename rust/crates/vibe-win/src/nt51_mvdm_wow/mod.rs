#![forbid(unsafe_code)]

//! Wave 213: Clean-room NT 5.1 NTVDM + WOW32 Subsystem (`core` + `alloc` only,
//! `#![no_std]`-compatible, `#![forbid(unsafe_code)]`).
//!
//! Submodules:
//! - [`bop`]: NT 5.1 BOP (`0xC4 0xC4 <bop_num>`) decoder and dispatcher
//!   (`BOP_DOS`, `BOP_WOW`, `BOP_XMS`, `BOP_DPMI`, `BOP_CMD`, `BOP_VDD_MS`,
//!   `BOP_DEBUGGER`, `BOP_REDIR`, `BOP_ISV_VDD`, `BOP_UNSIMULATE`, BIOS BOPs).
//! - [`dem_handles`]: DEM (DOS Emulation Manager) JFT/SFT -> Win32 handle table
//!   with pre-opened standard handles 0..=4, `CON`/`NUL`/`AUX`/`PRN` character
//!   devices, `dup`/`dup2`, child inheritance, and file I/O.
//! - [`wow32`]: WOW32 16-to-32 handle alias table (`HAND16 <-> HAND32`,
//!   `WOWHandle32`/`WOWHandle16`, 14-bit GDI slot encoding) and 16-bit API
//!   thunk dispatcher (`KERNEL`, `USER`, `GDI`, `KEYBOARD`, `SYSTEM`, `SHELL`,
//!   `COMMDLG`, `MMSYSTEM`).

extern crate alloc;

pub mod bop;
pub mod dem_handles;
pub mod wow32;

pub use bop::{
    bop_takes_subfunction, decode_bop, BopDecodeError, BopDispatcher, BopKind, BopOutcome,
    BopTraceEntry, DecodedBop, IsvVddRegistration, VdmCpuRegs, BOP_BIOS_DISK, BOP_BIOS_KEYBOARD,
    BOP_BIOS_MAX, BOP_BIOS_RESET, BOP_BIOS_TIME, BOP_BIOS_VIDEO, BOP_CMD, BOP_DBGBREAKPOINT,
    BOP_DEBUGGER, BOP_DOS, BOP_DPMI, BOP_ISV_VDD, BOP_KBD, BOP_NOSUPPORT, BOP_NOTIFICATION,
    BOP_OPCODE_PREFIX, BOP_REDIR, BOP_SIZE, BOP_SWITCHTOREALMODE, BOP_UNIMPINT, BOP_UNSIMULATE,
    BOP_VDD_MS, BOP_VIDEO, BOP_WAITIFIDLE, BOP_WOW, BOP_XMS, DPMI_INIT_APP, DPMI_INIT_DOSX,
    DPMI_INIT_DOSX_RM, DPMI_SWITCH_TO_PM, DPMI_SWITCH_TO_RM, DPMI_TERMINATE_APP, FLAG_CF, FLAG_ZF,
    ISV_VDD_DEREGISTER_MODULE, ISV_VDD_DISPATCH_CALL, ISV_VDD_REGISTER_MODULE, MSW_PE,
    SVC_CMD_EXEC, SVC_CMD_EXITVDM, SVC_CMD_GETNEXTCMD, SVC_CMD_GETSTDHANDLE, SVC_DEM_CHGFILEPTR,
    SVC_DEM_CLOSE, SVC_DEM_CREATE, SVC_DEM_CREATENEW, SVC_DEM_LASTSVC, SVC_DEM_OPEN,
    SVC_DEM_PDBTERMINATE, SVC_DEM_QUERYDATE, SVC_DEM_QUERYTIME, SVC_DEM_READ, SVC_DEM_WRITE,
    SVC_RDR_INITIALIZE, SVC_RDR_NETBIOS5C, SVC_RDR_UNINITIALIZE,
};
pub use dem_handles::{
    canonicalize_dos_path, is_named_pipe_name, parse_dos_device_name, DemHandleKind,
    DemHandleManager, DemOpenResult, DosDeviceKind, SftEntry, DEFAULT_JFT_SIZE, DOS_HANDLE_STDAUX,
    DOS_HANDLE_STDERR, DOS_HANDLE_STDIN, DOS_HANDLE_STDOUT, DOS_HANDLE_STDPRN, ERROR_ACCESS_DENIED,
    ERROR_FILE_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_FUNCTION, ERROR_INVALID_HANDLE,
    ERROR_PATH_NOT_FOUND, ERROR_SUCCESS, ERROR_TOO_MANY_OPEN_FILES, FILE_BEGIN, FILE_CURRENT,
    FILE_END, INVALID_WIN32_HANDLE, JFT_UNUSED, OPEN_ACCESS_MASK, OPEN_ACCESS_READ_ONLY,
    OPEN_ACCESS_READ_WRITE, OPEN_ACCESS_WRITE_ONLY, OPEN_NO_INHERIT,
};
pub use wow32::{
    hmod_inst_32, is_inst_16, make_wow_call_id, split_wow_call_id, Hand16, Hand32, TableOffsets,
    ThunkAction, VdmFrame16, Wow32Dispatcher, WowDispatchResult, WowHandleError, WowHandleSlot,
    WowHandleTable, WowHandleType, WowModule, WowThunkEntry, FUN_MASK, FUN_RETURN, MAX_GDI16_INDEX,
    MOD_COMMDLG, MOD_GDI, MOD_KERNEL, MOD_KEYBOARD, MOD_MASK, MOD_MMEDIA, MOD_SHELL, MOD_SOUND,
    MOD_SYSTEM, MOD_TOOLHELP, MOD_USER, MOD_WINSOCK, WOW_INVALID_HAND16, WOW_INVALID_HAND32,
};

/// Unified NT 5.1 NTVDM + WOW32 subsystem facade combining BOP dispatch,
/// DEM file-handle management, and WOW32 thunk/handle translation.
#[derive(Debug, Clone)]
pub struct Nt51MvdmWowSubsystem {
    pub bop: BopDispatcher,
    pub dem: DemHandleManager,
    pub wow: Wow32Dispatcher,
    pub current_pdb: u16,
}

impl Default for Nt51MvdmWowSubsystem {
    fn default() -> Self {
        Self::new(0x0100)
    }
}

impl Nt51MvdmWowSubsystem {
    pub fn new(root_pdb: u16) -> Self {
        Self {
            bop: BopDispatcher::new(),
            dem: DemHandleManager::new(root_pdb),
            wow: Wow32Dispatcher::new(),
            current_pdb: root_pdb,
        }
    }

    /// Executes a raw BOP instruction sequence and routes `BOP_WOW` calls
    /// through `Wow32Dispatcher` when a 16-bit `VdmFrame16` is supplied.
    pub fn execute_bop(
        &mut self,
        code: &[u8],
        regs: &mut VdmCpuRegs,
        wow_frame: Option<&VdmFrame16>,
    ) -> Result<(BopOutcome, Option<WowDispatchResult>), BopDecodeError> {
        let outcome = self.bop.execute_bytes(code, regs)?;
        if matches!(outcome, BopOutcome::Handled(BopKind::Wow)) {
            if let Some(frame) = wow_frame {
                let res = self.wow.dispatch(frame);
                if let WowDispatchResult::Returned { ret_val, .. } = &res {
                    regs.set_u32_dx_ax(*ret_val);
                }
                return Ok((outcome, Some(res)));
            }
        }
        Ok((outcome, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    #[test]
    fn bop_decode_and_prefix_validation() {
        assert_eq!(decode_bop(&[0xC4, 0xC4]), Err(BopDecodeError::TooShort));
        assert_eq!(
            decode_bop(&[0x90, 0x90, 0x50]),
            Err(BopDecodeError::InvalidPrefix([0x90, 0x90]))
        );
        assert_eq!(
            decode_bop(&[0xC4, 0xC4, BOP_DOS]),
            Err(BopDecodeError::MissingSubfunction(BOP_DOS))
        );

        let dos = decode_bop(&[0xC4, 0xC4, BOP_DOS, SVC_DEM_OPEN]).unwrap();
        assert_eq!(dos.bop_num, BOP_DOS);
        assert_eq!(dos.subfunc, Some(SVC_DEM_OPEN));
        assert_eq!(dos.instruction_len, 4);

        let unsim = decode_bop(&[0xC4, 0xC4, BOP_UNSIMULATE]).unwrap();
        assert_eq!(unsim.bop_num, BOP_UNSIMULATE);
        assert_eq!(unsim.subfunc, None);
        assert_eq!(unsim.instruction_len, 3);
    }

    #[test]
    fn bop_dispatch_all_nt51_vectors() {
        let mut disp = BopDispatcher::new();
        let mut regs = VdmCpuRegs::new();
        regs.cs = 0x0070;
        regs.ip = 0x0100;

        // BIOS BOP (0x10 video)
        let out = disp.execute_bytes(&[0xC4, 0xC4, BOP_BIOS_VIDEO], &mut regs).unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Bios(BOP_BIOS_VIDEO)));
        assert_eq!(regs.ip, 0x0103);
        assert!(!regs.cf());

        // BOP_DOS (0x50): QueryTime does not bump idle_disabled_ticks; Open does.
        let out = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DOS, SVC_DEM_QUERYTIME], &mut regs)
            .unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Dos(SVC_DEM_QUERYTIME)));
        assert_eq!(disp.idle_disabled_ticks, 0);

        let out = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DOS, SVC_DEM_OPEN], &mut regs)
            .unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Dos(SVC_DEM_OPEN)));
        assert_eq!(disp.idle_disabled_ticks, 1);

        // Out-of-range DEM SVC sets CF and AX=1.
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DOS, SVC_DEM_LASTSVC], &mut regs)
            .unwrap();
        assert!(regs.cf());
        assert_eq!(regs.ax, 1);

        // BOP_WOW (0x51) initializes WOW mode.
        assert!(!disp.wow_initialized);
        let out = disp.execute_bytes(&[0xC4, 0xC4, BOP_WOW], &mut regs).unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Wow));
        assert!(disp.wow_initialized);

        // BOP_XMS (0x52)
        let out = disp.execute_bytes(&[0xC4, 0xC4, BOP_XMS], &mut regs).unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Xms));

        // BOP_DPMI (0x53): InitApp + SwitchToPM + SwitchToRM.
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DPMI, DPMI_INIT_APP], &mut regs)
            .unwrap();
        assert!(disp.dpmi_in_use);
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DPMI, DPMI_SWITCH_TO_PM], &mut regs)
            .unwrap();
        assert!(regs.is_protected_mode());
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_SWITCHTOREALMODE], &mut regs)
            .unwrap();
        assert!(!regs.is_protected_mode());

        // BOP_CMD (0x54)
        let out = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_CMD, SVC_CMD_GETSTDHANDLE], &mut regs)
            .unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Cmd(SVC_CMD_GETSTDHANDLE)));
        assert!(!regs.cf());

        // BOP_VDD_MS (0x55) slot table
        let slot = disp.register_ms_vdd_slot(0xDEAD_BEEF).unwrap();
        regs.set_ah(slot);
        let out = disp.execute_bytes(&[0xC4, 0xC4, BOP_VDD_MS], &mut regs).unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::MsVdd(slot)));
        assert!(!regs.cf());
        assert!(disp.free_ms_vdd_slot(slot));

        // BOP_DEBUGGER (0x56) and BOP_DBGBREAKPOINT (0x5B)
        let out = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DEBUGGER, 0x01], &mut regs)
            .unwrap();
        assert_eq!(out, BopOutcome::Handled(BopKind::Debugger(0x01)));
        let out = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_DBGBREAKPOINT], &mut regs)
            .unwrap();
        assert_eq!(out, BopOutcome::DebuggerBreak);

        // BOP_REDIR (0x57): fails before init, succeeds after init.
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_REDIR, SVC_RDR_NETBIOS5C], &mut regs)
            .unwrap();
        assert!(regs.cf());
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_REDIR, SVC_RDR_INITIALIZE], &mut regs)
            .unwrap();
        assert!(disp.redir_loaded);
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_REDIR, SVC_RDR_NETBIOS5C], &mut regs)
            .unwrap();
        assert!(!regs.cf());

        // BOP_ISV_VDD (0x58): register, dispatch, deregister.
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_ISV_VDD, ISV_VDD_REGISTER_MODULE], &mut regs)
            .unwrap();
        assert!(!regs.cf());
        let vdd_handle = regs.ax;
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_ISV_VDD, ISV_VDD_DISPATCH_CALL], &mut regs)
            .unwrap();
        assert!(!regs.cf());
        assert_eq!(disp.isv_vdds()[0].dispatch_calls, 1);
        regs.ax = vdd_handle;
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_ISV_VDD, ISV_VDD_DEREGISTER_MODULE], &mut regs)
            .unwrap();
        assert!(!regs.cf());
        assert!(disp.isv_vdds().is_empty());

        // BOP_WAITIFIDLE (0x5A) and BOP_NOTIFICATION (0x5E)
        regs.ax = 0;
        assert_eq!(
            disp.execute_bytes(&[0xC4, 0xC4, BOP_WAITIFIDLE], &mut regs).unwrap(),
            BopOutcome::IdleControl { sleep: true }
        );
        regs.set_al(0);
        let _ = disp
            .execute_bytes(&[0xC4, 0xC4, BOP_NOTIFICATION], &mut regs)
            .unwrap();
        assert!(disp.config_sys_complete);

        // BOP_UNSIMULATE (0xFE)
        assert_eq!(
            disp.execute_bytes(&[0xC4, 0xC4, BOP_UNSIMULATE], &mut regs).unwrap(),
            BopOutcome::Unsimulate
        );
    }

    #[test]
    fn dem_std_handles_and_devices_never_invalid() {
        let pdb = 0x0200;
        let mut dem = DemHandleManager::new(pdb);

        // Standard handles 0..=4 are all pre-mapped to valid Win32 handles.
        for h in 0..=4u16 {
            let sft = dem.lookup_dos_handle(pdb, h).unwrap();
            assert_ne!(sft.win32_handle, 0);
            assert_ne!(sft.win32_handle, INVALID_WIN32_HANDLE);
            assert!(dem.lookup_win32_handle(sft.win32_handle).is_ok());
        }

        // Write to STDOUT (1), STDERR (2), STDAUX (3), STDPRN (4).
        assert_eq!(dem.dem_file_write(pdb, DOS_HANDLE_STDOUT, b"HELLO ").unwrap(), 6);
        assert_eq!(dem.dem_file_write(pdb, DOS_HANDLE_STDERR, b"DOS").unwrap(), 3);
        assert_eq!(dem.console_output(), b"HELLO DOS");
        assert_eq!(dem.dem_file_write(pdb, DOS_HANDLE_STDAUX, b"AT").unwrap(), 2);
        assert_eq!(dem.aux_output(), b"AT");
        assert_eq!(dem.dem_file_write(pdb, DOS_HANDLE_STDPRN, b"LPT").unwrap(), 3);
        assert_eq!(dem.prn_output(), b"LPT");

        // Read from STDIN (0).
        dem.push_console_input(b"DIR\r");
        assert_eq!(dem.dem_file_read(pdb, DOS_HANDLE_STDIN, 4).unwrap(), b"DIR\r");

        // Access control: writing to read-only STDIN or reading from write-only STDOUT fails with ACCESS_DENIED.
        assert_eq!(
            dem.dem_file_write(pdb, DOS_HANDLE_STDIN, b"X"),
            Err(ERROR_ACCESS_DENIED)
        );
        assert_eq!(
            dem.dem_file_read(pdb, DOS_HANDLE_STDOUT, 1),
            Err(ERROR_ACCESS_DENIED)
        );

        // Open CON and NUL (including case/path variants).
        let nul = dem
            .dem_file_open(pdb, "c:/temp/nul.txt", OPEN_ACCESS_READ_WRITE)
            .unwrap();
        assert!(nul.is_device);
        assert_eq!(dem.dem_file_write(pdb, nul.dos_handle, b"discard").unwrap(), 7);
        assert_eq!(dem.dem_file_read(pdb, nul.dos_handle, 16).unwrap(), b"");
        assert_eq!(dem.dem_file_seek(pdb, nul.dos_handle, 0, FILE_END).unwrap(), 0);

        let con = dem
            .dem_file_open(pdb, "con:", OPEN_ACCESS_READ_WRITE)
            .unwrap();
        assert!(con.is_device);
        assert_eq!(dem.dem_file_write(pdb, con.dos_handle, b"!").unwrap(), 1);
        assert_eq!(dem.console_output(), b"HELLO DOS!");
    }

    #[test]
    fn dem_file_io_dup_dup2_inheritance_and_invalid_handles() {
        let parent_pdb = 0x0300;
        let child_pdb = 0x0400;
        let mut dem = DemHandleManager::new(parent_pdb);

        // Create, write, seek, read, and DOS CX=0 truncate.
        let created = dem.dem_file_create(parent_pdb, "c:/test/data.bin").unwrap();
        assert_eq!(created.dos_handle, 5);
        assert_eq!(
            dem.dem_file_write(parent_pdb, created.dos_handle, b"ABCDEFGH")
                .unwrap(),
            8
        );
        assert_eq!(
            dem.dem_file_seek(parent_pdb, created.dos_handle, -4, FILE_END)
                .unwrap(),
            4
        );
        assert_eq!(
            dem.dem_file_read(parent_pdb, created.dos_handle, 4).unwrap(),
            b"EFGH"
        );
        assert_eq!(
            dem.dem_file_seek(parent_pdb, created.dos_handle, 5, FILE_BEGIN)
                .unwrap(),
            5
        );
        // Zero-length write truncates to current pointer (5).
        assert_eq!(
            dem.dem_file_write(parent_pdb, created.dos_handle, b"")
                .unwrap(),
            0
        );
        assert_eq!(dem.read_vfs_file("C:\\TEST\\DATA.BIN").unwrap(), b"ABCDE");

        // CreateNew rejects existing file.
        assert_eq!(
            dem.dem_file_create_new(parent_pdb, "C:\\TEST\\DATA.BIN"),
            Err(ERROR_FILE_EXISTS)
        );

        // Dup shares SFT and file position.
        let dup_h = dem.dem_dup(parent_pdb, created.dos_handle).unwrap();
        assert_eq!(dup_h, 6);
        assert_eq!(dem.dem_file_seek(parent_pdb, dup_h, 1, FILE_BEGIN).unwrap(), 1);
        assert_eq!(
            dem.dem_file_read(parent_pdb, created.dos_handle, 2).unwrap(),
            b"BC"
        );

        // Closing original keeps dup alive because ref_count > 1.
        dem.dem_file_close(parent_pdb, created.dos_handle, None).unwrap();
        assert_eq!(
            dem.dem_file_read(parent_pdb, created.dos_handle, 1),
            Err(ERROR_INVALID_HANDLE)
        );
        assert_eq!(dem.dem_file_read(parent_pdb, dup_h, 2).unwrap(), b"DE");

        // Dup2 redirects STDOUT (1) to dup_h.
        dem.dem_dup2(parent_pdb, dup_h, DOS_HANDLE_STDOUT).unwrap();
        assert_eq!(dem.dem_file_write(parent_pdb, DOS_HANDLE_STDOUT, b"Z").unwrap(), 1);
        assert_eq!(dem.read_vfs_file("C:\\TEST\\DATA.BIN").unwrap(), b"ABCDEZ");

        // Open a NO_INHERIT file and spawn child PDB.
        dem.seed_file("C:\\SECRET.TXT", b"NOINHERIT");
        let priv_h = dem
            .dem_file_open(
                parent_pdb,
                "C:\\SECRET.TXT",
                OPEN_ACCESS_READ_ONLY | OPEN_NO_INHERIT,
            )
            .unwrap();
        dem.spawn_child_pdb(parent_pdb, child_pdb).unwrap();
        // Child inherits dup_h and redirected STDOUT, but NOT priv_h.
        assert!(dem.lookup_dos_handle(child_pdb, dup_h).is_ok());
        assert_eq!(
            dem.lookup_dos_handle(child_pdb, priv_h.dos_handle),
            Err(ERROR_INVALID_HANDLE)
        );

        // Named pipe detection (`demfile.c`).
        assert!(is_named_pipe_name("\\\\SERVER01\\PIPE\\SPOOLSS"));
        assert!(!is_named_pipe_name("C:\\PIPE\\FILE.TXT"));

        // Invalid handle rejection.
        assert_eq!(dem.dem_file_read(parent_pdb, 19, 4), Err(ERROR_INVALID_HANDLE));
        assert_eq!(dem.dem_file_read(parent_pdb, 99, 4), Err(ERROR_INVALID_HANDLE));
        assert_eq!(dem.lookup_win32_handle(0), Err(ERROR_INVALID_HANDLE));
        assert_eq!(
            dem.lookup_win32_handle(INVALID_WIN32_HANDLE),
            Err(ERROR_INVALID_HANDLE)
        );

        // Child teardown leaves parent handles intact.
        assert!(dem.terminate_pdb(child_pdb) >= 5);
        assert!(dem.lookup_dos_handle(parent_pdb, dup_h).is_ok());
    }

    #[test]
    fn wow32_handle_mapping_validation_and_gdi_limit() {
        let mut tbl = WowHandleTable::new();
        let task = 0x1234;

        // NULL handles map 0 <-> 0.
        assert_eq!(tbl.wow_handle_32(0, WowHandleType::Hwnd), Ok(0));
        assert_eq!(tbl.wow_handle_16(0, WowHandleType::Hdc), Ok(0));

        // USER handles: HWND16, HMENU16, HINSTANCE16, HCURSOR16, HICON16.
        let hwnd16 = tbl.register_handle(0x0001_0040, WowHandleType::Hwnd, task).unwrap();
        let hmenu16 = tbl.register_handle(0x0002_0080, WowHandleType::Hmenu, task).unwrap();
        let hinst16 = tbl
            .register_handle(hmod_inst_32(0x10AF, 0x10AE), WowHandleType::Hinstance, task)
            .unwrap();
        let hcur16 = tbl.register_handle(0x0003_0010, WowHandleType::Hcursor, task).unwrap();
        let hicon16 = tbl.register_handle(0x0004_0020, WowHandleType::Hicon, task).unwrap();

        assert!(is_inst_16(hmod_inst_32(0x10AF, 0x10AE)));
        assert_eq!(tbl.wow_handle_32(hwnd16, WowHandleType::Hwnd), Ok(0x0001_0040));
        assert_eq!(tbl.wow_handle_32(hwnd16, WowHandleType::FullHwnd), Ok(0x0001_0040));
        assert_eq!(tbl.wow_handle_16(0x0001_0040, WowHandleType::Hwnd), Ok(hwnd16));
        assert_eq!(tbl.wow_handle_32(hmenu16, WowHandleType::Hmenu), Ok(0x0002_0080));
        assert_eq!(tbl.wow_handle_32(hinst16, WowHandleType::Hinstance), Ok(hmod_inst_32(0x10AF, 0x10AE)));
        assert_eq!(tbl.wow_handle_32(hcur16, WowHandleType::Hcursor), Ok(0x0003_0010));
        assert_eq!(tbl.wow_handle_32(hicon16, WowHandleType::Hicon), Ok(0x0004_0020));

        // Type mismatch rejected.
        assert_eq!(
            tbl.wow_handle_32(hwnd16, WowHandleType::Hmenu),
            Err(WowHandleError::TypeMismatch {
                expected: WowHandleType::Hmenu,
                actual: WowHandleType::Hwnd,
            })
        );
        assert_eq!(
            tbl.wow_handle_32_raw(hwnd16, WowHandleType::Hmenu),
            WOW_INVALID_HAND32
        );
        assert_eq!(
            tbl.wow_handle_16_raw(0x0001_0040, WowHandleType::Hmenu),
            WOW_INVALID_HAND16
        );

        // GDI handles: 14-bit index shifted left by 2 (`hConvert32to16`).
        let hdc32 = 0x0007_002Au32;
        let hdc16 = tbl.register_handle(hdc32, WowHandleType::Hdc, task).unwrap();
        assert_eq!(hdc16, 0x002A << 2);
        assert_eq!(tbl.wow_handle_32(hdc16, WowHandleType::Hdc), Ok(hdc32));
        assert_eq!(tbl.wow_handle_32(hdc16, WowHandleType::HgdiObj), Ok(hdc32));
        assert_eq!(tbl.wow_handle_16(hdc32, WowHandleType::Hdc), Ok(hdc16));

        // Misaligned GDI16 handle (low 2 bits nonzero) is rejected.
        assert_eq!(
            tbl.wow_handle_32(hdc16 | 1, WowHandleType::Hdc),
            Err(WowHandleError::InvalidHandle)
        );

        // GDI 14-bit limit (> 0x3FFF) rejected cleanly (Whistler #435401).
        assert_eq!(
            tbl.register_handle(0x0001_4000, WowHandleType::Hbrush, task),
            Err(WowHandleError::GdiHandleLimitExceeded)
        );

        // Task cleanup frees all handles owned by `task`.
        assert_eq!(tbl.free_task_handles(task), 6);
        assert_eq!(tbl.active_gdi_count(), 0);
        assert_eq!(tbl.active_user_count(), 0);
        assert_eq!(
            tbl.wow_handle_32(hwnd16, WowHandleType::Hwnd),
            Err(WowHandleError::InvalidHandle)
        );
    }

    #[test]
    fn wow32_thunk_dispatch_all_modules_and_bop_integration() {
        let mut sub = Nt51MvdmWowSubsystem::new(0x0500);
        let task = 0x0A10;

        let hwnd16 = sub
            .wow
            .handles
            .register_handle(0x0001_0100, WowHandleType::Hwnd, task)
            .unwrap();
        let hmenu16 = sub
            .wow
            .handles
            .register_handle(0x0002_0200, WowHandleType::Hmenu, task)
            .unwrap();
        let hpen16 = sub
            .wow
            .handles
            .register_handle(0x0005_0012, WowHandleType::Hpen, task)
            .unwrap();
        let hdrop16 = sub
            .wow
            .handles
            .register_handle(0x0009_0300, WowHandleType::Hdrop, task)
            .unwrap();

        sub.wow.tick_count_ms = 42_000;
        sub.wow.last_commdlg_error = 0x3002;
        sub.wow.set_key_state(0x10, 0x8000); // VK_SHIFT pressed

        // Verify TableOffsets and ModFromCallID across modules.
        let offsets = sub.wow.table_offsets();
        assert_eq!(sub.wow.mod_from_flat_index(offsets.kernel), Some(WowModule::Kernel));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.user), Some(WowModule::User));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.gdi), Some(WowModule::Gdi));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.keyboard), Some(WowModule::Keyboard));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.shell), Some(WowModule::Shell));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.mmsystem), Some(WowModule::Mmsystem));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.commdlg), Some(WowModule::CommDlg));
        assert_eq!(sub.wow.mod_from_flat_index(offsets.system), Some(WowModule::System));

        // Dispatch across all 8 required WOW32 modules via BOP_WOW (0x51).
        let cases: [(WowModule, u16, Vec<u16>, u32); 10] = [
            (WowModule::Kernel, 3, vec![], 0x0500_0A03),
            (WowModule::Kernel, 36, vec![], u32::from(task)),
            (WowModule::User, 13, vec![], 42_000),
            (WowModule::User, 47, vec![hwnd16], 1),
            (WowModule::User, 358, vec![hmenu16], 1),
            (WowModule::Gdi, 468, vec![hpen16], 1), // OBJ_PEN
            (WowModule::Keyboard, 106, vec![0x10], 0x8000),
            (WowModule::System, 6, vec![], 42_000),
            (WowModule::Shell, 11, vec![hdrop16], 1),
            (WowModule::CommDlg, 26, vec![], 0x3002),
        ];

        let mut regs = VdmCpuRegs::new();
        for (module, ordinal, args, expected) in cases {
            let frame = VdmFrame16 {
                tdb: task,
                call_id: make_wow_call_id(module, ordinal),
                thunk_cs_ip: 0x0100_0000,
                args,
            };
            let (bop_out, wow_out) = sub
                .execute_bop(&[0xC4, 0xC4, BOP_WOW], &mut regs, Some(&frame))
                .unwrap();
            assert_eq!(bop_out, BopOutcome::Handled(BopKind::Wow));
            match wow_out {
                Some(WowDispatchResult::Returned {
                    module: m,
                    ret_val,
                    ..
                }) => {
                    assert_eq!(m, module);
                    assert_eq!(ret_val, expected);
                }
                other => panic!("unexpected WOW result: {:?}", other),
            }
            assert_eq!(((regs.dx as u32) << 16) | (regs.ax as u32), expected);
        }

        // MMSYSTEM!timeGetTime
        let mm_frame = VdmFrame16 {
            tdb: task,
            call_id: make_wow_call_id(WowModule::Mmsystem, 607),
            thunk_cs_ip: 0x0100_0004,
            args: vec![],
        };
        assert!(matches!(
            sub.wow.dispatch(&mm_frame),
            WowDispatchResult::Returned {
                module: WowModule::Mmsystem,
                ret_val: 42_000,
                ..
            }
        ));

        // FUN_RETURN (0) signals callback return.
        let ret_frame = VdmFrame16 {
            tdb: task,
            call_id: FUN_RETURN,
            thunk_cs_ip: 0,
            args: vec![],
        };
        assert_eq!(sub.wow.dispatch(&ret_frame), WowDispatchResult::CallbackReturn);

        // Unknown ordinal returns Unimplemented.
        let bad_frame = VdmFrame16 {
            tdb: task,
            call_id: make_wow_call_id(WowModule::User, 0x0FFE),
            thunk_cs_ip: 0,
            args: vec![],
        };
        assert_eq!(
            sub.wow.dispatch(&bad_frame),
            WowDispatchResult::Unimplemented {
                call_id: make_wow_call_id(WowModule::User, 0x0FFE)
            }
        );
    }
}
