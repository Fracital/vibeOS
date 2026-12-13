//! NT 5.1 NTVDM BOP (BIOS Operation) decoder and dispatcher.
//!
//! Models the x86 invalid-opcode trap sequence `0xC4 0xC4 <bop_num>` defined in
//! NT 5.1 `base/mvdm/inc/bop.h` and dispatched by
//! `base/mvdm/softpc.new/host/src/nt_bop.c` and `nt_vdd.c`.

use alloc::string::String;
use alloc::vec::Vec;

/// Two-byte BOP opcode prefix (`LES` followed by invalid encoding `0xC4 0xC4`).
pub const BOP_OPCODE_PREFIX: [u8; 2] = [0xC4, 0xC4];

/// Fixed size of a bare BOP instruction (`0xC4 0xC4 <bop_num>`), from `bop.h`.
pub const BOP_SIZE: usize = 3;

/// Maximum number of Microsoft VDD BOP slots in `MS_bop_tab` (`nt_vdd.c`).
pub const MAX_MS_VDD_SLOTS: usize = 32;

/// MSW Protected Mode Enable bit (CR0.PE / MSW bit 0).
pub const MSW_PE: u16 = 0x0001;

/// x86 FLAGS Carry Flag bit.
pub const FLAG_CF: u16 = 0x0001;

/// x86 FLAGS Zero Flag bit.
pub const FLAG_ZF: u16 = 0x0040;

// Exact NT 5.1 assigned BOP numbers from `base/mvdm/inc/bop.h`.
pub const BOP_DOS: u8 = 0x50;
pub const BOP_WOW: u8 = 0x51;
pub const BOP_XMS: u8 = 0x52;
pub const BOP_DPMI: u8 = 0x53;
pub const BOP_CMD: u8 = 0x54;
pub const BOP_VDD_MS: u8 = 0x55;
pub const BOP_DEBUGGER: u8 = 0x56;
pub const BOP_REDIR: u8 = 0x57;
pub const BOP_ISV_VDD: u8 = 0x58;
pub const BOP_NOSUPPORT: u8 = 0x59;
pub const BOP_WAITIFIDLE: u8 = 0x5A;
pub const BOP_DBGBREAKPOINT: u8 = 0x5B;
pub const BOP_KBD: u8 = 0x5C;
pub const BOP_VIDEO: u8 = 0x5D;
pub const BOP_NOTIFICATION: u8 = 0x5E;
pub const BOP_UNIMPINT: u8 = 0x5F;
pub const BOP_SWITCHTOREALMODE: u8 = 0xFD;
pub const BOP_UNSIMULATE: u8 = 0xFE;

// SoftPC BIOS BOP range (`0x00..=0x4F`) used for ROM BIOS service vectors.
pub const BOP_BIOS_RESET: u8 = 0x00;
pub const BOP_BIOS_VIDEO: u8 = 0x10;
pub const BOP_BIOS_EQUIPMENT: u8 = 0x11;
pub const BOP_BIOS_MEMORY: u8 = 0x12;
pub const BOP_BIOS_DISK: u8 = 0x13;
pub const BOP_BIOS_RS232: u8 = 0x14;
pub const BOP_BIOS_CASSETTE: u8 = 0x15;
pub const BOP_BIOS_KEYBOARD: u8 = 0x16;
pub const BOP_BIOS_PRINTER: u8 = 0x17;
pub const BOP_BIOS_TIME: u8 = 0x1A;
pub const BOP_BIOS_MAX: u8 = 0x4F;

/// DEM supervisory call (SVC) numbers from `base/mvdm/inc/dossvc.h`.
pub const SVC_DEM_CHGFILEPTR: u8 = 0x00;
pub const SVC_DEM_CHMOD: u8 = 0x01;
pub const SVC_DEM_CLOSE: u8 = 0x02;
pub const SVC_DEM_CREATE: u8 = 0x03;
pub const SVC_DEM_CREATEDIR: u8 = 0x04;
pub const SVC_DEM_DELETE: u8 = 0x05;
pub const SVC_DEM_DELETEDIR: u8 = 0x06;
pub const SVC_DEM_FILETIMES: u8 = 0x08;
pub const SVC_DEM_FINDFIRST: u8 = 0x09;
pub const SVC_DEM_FINDNEXT: u8 = 0x0B;
pub const SVC_DEM_GETBOOTDRIVE: u8 = 0x0D;
pub const SVC_DEM_GETDRIVEFREESPACE: u8 = 0x0E;
pub const SVC_DEM_GETDRIVES: u8 = 0x0F;
pub const SVC_DEM_LOADDOS: u8 = 0x11;
pub const SVC_DEM_OPEN: u8 = 0x12;
pub const SVC_DEM_QUERYCURRENTDIR: u8 = 0x13;
pub const SVC_DEM_QUERYDATE: u8 = 0x14;
pub const SVC_DEM_QUERYTIME: u8 = 0x15;
pub const SVC_DEM_READ: u8 = 0x16;
pub const SVC_DEM_RENAME: u8 = 0x17;
pub const SVC_DEM_SETCURRENTDIR: u8 = 0x18;
pub const SVC_DEM_SETDEFAULTDRIVE: u8 = 0x1A;
pub const SVC_DEM_WRITE: u8 = 0x1E;
pub const SVC_DEM_IOCTL: u8 = 0x21;
pub const SVC_DEM_CREATENEW: u8 = 0x22;
pub const SVC_DEM_COMMIT: u8 = 0x27;
pub const SVC_DEM_EXTHANDLE: u8 = 0x28;
pub const SVC_DEM_PDBTERMINATE: u8 = 0x3C;
pub const SVC_DEM_EXITVDM: u8 = 0x3D;
pub const SVC_DEM_LFNENTRY: u8 = 0x49;
pub const SVC_DEM_LASTSVC: u8 = 0x4B;

/// DPMI BOP subfunction numbers from `base/mvdm/inc/dpmi.h`.
pub const DPMI_INIT_DOSX_RM: u8 = 0;
pub const DPMI_INIT_DOSX: u8 = 1;
pub const DPMI_INIT_LDT: u8 = 2;
pub const DPMI_GET_FAST_BOP_ADDRESS: u8 = 3;
pub const DPMI_INIT_IDT: u8 = 4;
pub const DPMI_INIT_APP: u8 = 6;
pub const DPMI_TERMINATE_APP: u8 = 7;
pub const DPMI_SWITCH_TO_PM: u8 = 10;
pub const DPMI_SWITCH_TO_RM: u8 = 11;
pub const DPMI_INT31_CALL: u8 = 27;
pub const DPMI_MAX_FUNC: u8 = 29;

/// Command.com BOP subfunction numbers from `base/mvdm/inc/cmdsvc.h`.
pub const SVC_CMD_EXITVDM: u8 = 0;
pub const SVC_CMD_GETNEXTCMD: u8 = 1;
pub const SVC_CMD_COMSPEC: u8 = 2;
pub const SVC_CMD_GETCURDIR: u8 = 4;
pub const SVC_CMD_GETSTDHANDLE: u8 = 6;
pub const SVC_CMD_EXEC: u8 = 8;
pub const SVC_CMD_LASTSVC: u8 = 31;

/// VdmRedir BOP subfunction numbers from `base/mvdm/inc/rdrsvc.h`.
pub const SVC_RDR_INITIALIZE: u8 = 0x00;
pub const SVC_RDR_UNINITIALIZE: u8 = 0x01;
pub const SVC_RDR_QNMPIPEINFO: u8 = 0x02;
pub const SVC_RDR_PEEKNMPIPE: u8 = 0x05;
pub const SVC_RDR_TRANSACTNMPIPE: u8 = 0x06;
pub const SVC_RDR_NETBIOS5C: u8 = 0x25;

/// Third-party ISV VDD subfunctions (`MS_bop_8` in `nt_bop.c`).
pub const ISV_VDD_REGISTER_MODULE: u8 = 0;
pub const ISV_VDD_DEREGISTER_MODULE: u8 = 1;
pub const ISV_VDD_DISPATCH_CALL: u8 = 2;

/// 16-bit VDM CPU register snapshot passed to BOP handlers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VdmCpuRegs {
    pub ax: u16,
    pub bx: u16,
    pub cx: u16,
    pub dx: u16,
    pub si: u16,
    pub di: u16,
    pub bp: u16,
    pub sp: u16,
    pub cs: u16,
    pub ds: u16,
    pub es: u16,
    pub ss: u16,
    pub ip: u16,
    pub flags: u16,
    pub msw: u16,
}

impl VdmCpuRegs {
    pub fn new() -> Self {
        Self::default()
    }

    pub const fn al(&self) -> u8 {
        (self.ax & 0x00FF) as u8
    }

    pub const fn ah(&self) -> u8 {
        (self.ax >> 8) as u8
    }

    pub fn set_al(&mut self, val: u8) {
        self.ax = (self.ax & 0xFF00) | u16::from(val);
    }

    pub fn set_ah(&mut self, val: u8) {
        self.ax = (self.ax & 0x00FF) | (u16::from(val) << 8);
    }

    pub const fn bl(&self) -> u8 {
        (self.bx & 0x00FF) as u8
    }

    pub const fn bh(&self) -> u8 {
        (self.bx >> 8) as u8
    }

    pub const fn cf(&self) -> bool {
        (self.flags & FLAG_CF) != 0
    }

    pub fn set_cf(&mut self, set: bool) {
        if set {
            self.flags |= FLAG_CF;
        } else {
            self.flags &= !FLAG_CF;
        }
    }

    pub const fn zf(&self) -> bool {
        (self.flags & FLAG_ZF) != 0
    }

    pub fn set_zf(&mut self, set: bool) {
        if set {
            self.flags |= FLAG_ZF;
        } else {
            self.flags &= !FLAG_ZF;
        }
    }

    pub const fn is_protected_mode(&self) -> bool {
        (self.msw & MSW_PE) != 0
    }

    /// Reconstructs a 32-bit DEM Win32 handle from `AX:BP` (`GETHANDLE(getAX(), getBP())`).
    pub const fn get_handle_ax_bp(&self) -> u32 {
        ((self.ax as u32) << 16) | (self.bp as u32)
    }

    /// Stores a 32-bit DEM Win32 handle into `AX:BP`.
    pub fn set_handle_ax_bp(&mut self, handle: u32) {
        self.ax = (handle >> 16) as u16;
        self.bp = (handle & 0xFFFF) as u16;
    }

    /// Reconstructs a 32-bit value from `CX:DX`.
    pub const fn get_u32_cx_dx(&self) -> u32 {
        ((self.cx as u32) << 16) | (self.dx as u32)
    }

    /// Stores a 32-bit value into `DX:AX` (standard DOS seek return convention).
    pub fn set_u32_dx_ax(&mut self, val: u32) {
        self.dx = (val >> 16) as u16;
        self.ax = (val & 0xFFFF) as u16;
    }
}

/// Decoded BOP instruction stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecodedBop {
    pub bop_num: u8,
    pub subfunc: Option<u8>,
    pub instruction_len: usize,
}

/// Errors returned by BOP decoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BopDecodeError {
    TooShort,
    InvalidPrefix([u8; 2]),
    MissingSubfunction(u8),
}

/// Returns `true` if `bop_num` consumes an inline 1-byte subfunction after `0xC4 0xC4 <bop_num>`.
pub const fn bop_takes_subfunction(bop_num: u8) -> bool {
    matches!(
        bop_num,
        BOP_DOS | BOP_DPMI | BOP_CMD | BOP_DEBUGGER | BOP_REDIR | BOP_ISV_VDD | BOP_VIDEO
    )
}

/// Decodes a BOP sequence starting at `bytes[0]`.
pub fn decode_bop(bytes: &[u8]) -> Result<DecodedBop, BopDecodeError> {
    if bytes.len() < BOP_SIZE {
        return Err(BopDecodeError::TooShort);
    }
    if bytes[0] != BOP_OPCODE_PREFIX[0] || bytes[1] != BOP_OPCODE_PREFIX[1] {
        return Err(BopDecodeError::InvalidPrefix([bytes[0], bytes[1]]));
    }
    let bop_num = bytes[2];
    if bop_takes_subfunction(bop_num) {
        if bytes.len() < BOP_SIZE + 1 {
            return Err(BopDecodeError::MissingSubfunction(bop_num));
        }
        Ok(DecodedBop {
            bop_num,
            subfunc: Some(bytes[3]),
            instruction_len: BOP_SIZE + 1,
        })
    } else {
        Ok(DecodedBop {
            bop_num,
            subfunc: None,
            instruction_len: BOP_SIZE,
        })
    }
}

/// Categorized BOP target for tracing and dispatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BopKind {
    Bios(u8),
    Dos(u8),
    Wow,
    Xms,
    Dpmi(u8),
    Cmd(u8),
    MsVdd(u8),
    Debugger(u8),
    Redir(u8),
    IsvVdd(u8),
    NoSupport,
    WaitIfIdle,
    DbgBreakPoint,
    Kbd,
    VideoIretHook(u8),
    Notification,
    UnimpInt,
    SwitchToRealMode,
    Unsimulate,
    Illegal(u8),
}

/// Result returned by `BopDispatcher::dispatch`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BopOutcome {
    Handled(BopKind),
    /// `BOP_UNSIMULATE (0xFE)` ends the nested 16-bit VDM simulation loop.
    Unsimulate,
    /// `BOP_WAITIFIDLE (0x5A)` requested host idle (`true`) or wake (`false`).
    IdleControl { sleep: bool },
    /// `BOP_DBGBREAKPOINT (0x5B)` hit a 32-bit debugger break.
    DebuggerBreak,
    /// Unimplemented or illegal BOP number.
    IllegalBop(u8),
}

/// Registered third-party ISV VDD entry (`MS_bop_8`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsvVddRegistration {
    pub handle: u16,
    pub dll_name: String,
    pub init_entry: String,
    pub dispatch_entry: String,
    pub dispatch_calls: u64,
}

/// Trace entry recorded for each dispatched BOP.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BopTraceEntry {
    pub bop_num: u8,
    pub subfunc: Option<u8>,
    pub kind: BopKind,
    pub cs: u16,
    pub ip: u16,
}

/// NT 5.1 NTVDM BOP dispatcher.
#[derive(Debug, Clone)]
pub struct BopDispatcher {
    pub wow_initialized: bool,
    pub dpmi_in_use: bool,
    pub redir_loaded: bool,
    pub config_sys_complete: bool,
    pub idle_disabled_ticks: u64,
    pub total_dispatches: u64,
    ms_vdd_slots: [Option<u32>; MAX_MS_VDD_SLOTS],
    isv_vdds: Vec<IsvVddRegistration>,
    next_isv_handle: u16,
    trace: Vec<BopTraceEntry>,
}

impl Default for BopDispatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl BopDispatcher {
    pub fn new() -> Self {
        Self {
            wow_initialized: false,
            dpmi_in_use: false,
            redir_loaded: false,
            config_sys_complete: false,
            idle_disabled_ticks: 0,
            total_dispatches: 0,
            ms_vdd_slots: [None; MAX_MS_VDD_SLOTS],
            isv_vdds: Vec::new(),
            next_isv_handle: 1,
            trace: Vec::new(),
        }
    }

    /// Registers a Microsoft internal VDD handler slot for `BOP_VDD_MS (0x55)`.
    /// Mirrors `get_MS_bop_index` in `nt_vdd.c`.
    pub fn register_ms_vdd_slot(&mut self, handler_tag: u32) -> Option<u8> {
        for (idx, slot) in self.ms_vdd_slots.iter_mut().enumerate() {
            if slot.is_none() {
                *slot = Some(handler_tag);
                return Some(idx as u8);
            }
        }
        None
    }

    /// Releases a Microsoft internal VDD slot (`free_MS_bop_index` in `nt_vdd.c`).
    pub fn free_ms_vdd_slot(&mut self, index: u8) -> bool {
        if let Some(slot) = self.ms_vdd_slots.get_mut(index as usize) {
            if slot.is_some() {
                *slot = None;
                return true;
            }
        }
        false
    }

    /// Looks up the registered Microsoft VDD handler tag for slot `index`.
    pub fn get_ms_vdd_slot(&self, index: u8) -> Option<u32> {
        self.ms_vdd_slots.get(index as usize).copied().flatten()
    }

    /// Registers a third-party ISV VDD (`MS_bop_8`, subfunc 0).
    pub fn register_isv_vdd(
        &mut self,
        dll_name: &str,
        init_entry: &str,
        dispatch_entry: &str,
    ) -> u16 {
        let handle = self.next_isv_handle;
        self.next_isv_handle = self.next_isv_handle.wrapping_add(1).max(1);
        self.isv_vdds.push(IsvVddRegistration {
            handle,
            dll_name: String::from(dll_name),
            init_entry: String::from(init_entry),
            dispatch_entry: String::from(dispatch_entry),
            dispatch_calls: 0,
        });
        handle
    }

    /// Deregisters a third-party ISV VDD (`MS_bop_8`, subfunc 1).
    pub fn deregister_isv_vdd(&mut self, handle: u16) -> bool {
        if let Some(pos) = self.isv_vdds.iter().position(|v| v.handle == handle) {
            self.isv_vdds.remove(pos);
            true
        } else {
            false
        }
    }

    /// Returns the registered ISV VDD table.
    pub fn isv_vdds(&self) -> &[IsvVddRegistration] {
        &self.isv_vdds
    }

    /// Returns the recorded BOP dispatch trace.
    pub fn trace(&self) -> &[BopTraceEntry] {
        &self.trace
    }

    /// Decodes a raw byte slice at `CS:IP` and dispatches it, advancing `regs.ip`.
    pub fn execute_bytes(
        &mut self,
        bytes: &[u8],
        regs: &mut VdmCpuRegs,
    ) -> Result<BopOutcome, BopDecodeError> {
        let decoded = decode_bop(bytes)?;
        let outcome = self.dispatch(decoded.bop_num, decoded.subfunc, regs);
        regs.ip = regs.ip.wrapping_add(decoded.instruction_len as u16);
        Ok(outcome)
    }

    /// Dispatches a decoded BOP number and optional subfunction against `regs`.
    pub fn dispatch(
        &mut self,
        bop_num: u8,
        subfunc: Option<u8>,
        regs: &mut VdmCpuRegs,
    ) -> BopOutcome {
        self.total_dispatches += 1;
        let cs = regs.cs;
        let ip = regs.ip;

        let (kind, outcome) = match bop_num {
            0x00..=BOP_BIOS_MAX => {
                regs.set_cf(false);
                let kind = BopKind::Bios(bop_num);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_DOS => {
                let svc = subfunc.unwrap_or(0xFF);
                if svc >= SVC_DEM_LASTSVC {
                    regs.set_cf(true);
                    regs.ax = 1; // ERROR_INVALID_FUNCTION
                } else {
                    regs.set_cf(false);
                    // Mirror `nt_bop.c` `MS_bop_0`: prevent idle on disk I/O except GetDate/GetTime.
                    if svc != SVC_DEM_QUERYDATE && svc != SVC_DEM_QUERYTIME {
                        self.idle_disabled_ticks += 1;
                    }
                }
                let kind = BopKind::Dos(svc);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_WOW => {
                self.wow_initialized = true;
                regs.set_cf(false);
                (BopKind::Wow, BopOutcome::Handled(BopKind::Wow))
            }
            BOP_XMS => {
                regs.set_cf(false);
                (BopKind::Xms, BopOutcome::Handled(BopKind::Xms))
            }
            BOP_DPMI => {
                let func = subfunc.unwrap_or(0xFF);
                if func >= DPMI_MAX_FUNC {
                    regs.set_cf(true);
                } else {
                    match func {
                        DPMI_INIT_DOSX_RM | DPMI_INIT_DOSX | DPMI_INIT_APP => {
                            self.dpmi_in_use = true;
                        }
                        DPMI_SWITCH_TO_PM => {
                            regs.msw |= MSW_PE;
                        }
                        DPMI_SWITCH_TO_RM => {
                            regs.msw &= !MSW_PE;
                        }
                        DPMI_TERMINATE_APP => {
                            self.dpmi_in_use = false;
                        }
                        _ => {}
                    }
                    regs.set_cf(false);
                }
                let kind = BopKind::Dpmi(func);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_CMD => {
                let svc = subfunc.unwrap_or(0xFF);
                if svc >= SVC_CMD_LASTSVC {
                    regs.set_cf(true);
                } else {
                    regs.set_cf(false);
                }
                let kind = BopKind::Cmd(svc);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_VDD_MS => {
                let slot = regs.ah();
                if self.get_ms_vdd_slot(slot).is_some() {
                    regs.set_cf(false);
                } else {
                    regs.set_cf(true);
                }
                let kind = BopKind::MsVdd(slot);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_DEBUGGER => {
                let svc = subfunc.unwrap_or(0);
                regs.set_cf(false);
                let kind = BopKind::Debugger(svc);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_REDIR => {
                let svc = subfunc.unwrap_or(0xFF);
                match svc {
                    SVC_RDR_INITIALIZE => {
                        self.redir_loaded = true;
                        regs.set_cf(false);
                    }
                    SVC_RDR_UNINITIALIZE => {
                        self.redir_loaded = false;
                        regs.set_cf(false);
                    }
                    _ if self.redir_loaded && svc <= SVC_RDR_NETBIOS5C => {
                        regs.set_cf(false);
                    }
                    _ => {
                        regs.set_cf(true);
                    }
                }
                let kind = BopKind::Redir(svc);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_ISV_VDD => {
                let func = subfunc.unwrap_or(0xFF);
                match func {
                    ISV_VDD_REGISTER_MODULE => {
                        let handle = self.register_isv_vdd("ISV.DLL", "VDDInit", "VDDDispatch");
                        regs.ax = handle;
                        regs.set_cf(false);
                    }
                    ISV_VDD_DEREGISTER_MODULE => {
                        let ok = self.deregister_isv_vdd(regs.ax);
                        regs.set_cf(!ok);
                    }
                    ISV_VDD_DISPATCH_CALL => {
                        if let Some(entry) = self.isv_vdds.iter_mut().find(|v| v.handle == regs.ax)
                        {
                            entry.dispatch_calls += 1;
                            regs.set_cf(false);
                        } else {
                            regs.set_cf(true);
                        }
                    }
                    _ => {
                        regs.set_cf(true);
                    }
                }
                let kind = BopKind::IsvVdd(func);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_NOSUPPORT => {
                regs.set_cf(true);
                (BopKind::NoSupport, BopOutcome::Handled(BopKind::NoSupport))
            }
            BOP_WAITIFIDLE => {
                let sleep = regs.ax == 0;
                (BopKind::WaitIfIdle, BopOutcome::IdleControl { sleep })
            }
            BOP_DBGBREAKPOINT => (BopKind::DbgBreakPoint, BopOutcome::DebuggerBreak),
            BOP_KBD => (BopKind::Kbd, BopOutcome::IllegalBop(BOP_KBD)),
            BOP_VIDEO => {
                let iret_index = subfunc.unwrap_or(0);
                regs.set_cf(false);
                let kind = BopKind::VideoIretHook(iret_index);
                (kind, BopOutcome::Handled(kind))
            }
            BOP_NOTIFICATION => {
                if regs.al() == 0 {
                    self.config_sys_complete = true;
                    regs.set_cf(false);
                } else {
                    regs.set_cf(true);
                }
                (
                    BopKind::Notification,
                    BopOutcome::Handled(BopKind::Notification),
                )
            }
            BOP_UNIMPINT => {
                regs.set_cf(false);
                (BopKind::UnimpInt, BopOutcome::Handled(BopKind::UnimpInt))
            }
            BOP_SWITCHTOREALMODE => {
                regs.msw &= !MSW_PE;
                regs.set_cf(false);
                (
                    BopKind::SwitchToRealMode,
                    BopOutcome::Handled(BopKind::SwitchToRealMode),
                )
            }
            BOP_UNSIMULATE => (BopKind::Unsimulate, BopOutcome::Unsimulate),
            other => {
                regs.set_cf(true);
                (BopKind::Illegal(other), BopOutcome::IllegalBop(other))
            }
        };

        self.trace.push(BopTraceEntry {
            bop_num,
            subfunc,
            kind,
            cs,
            ip,
        });

        outcome
    }
}
