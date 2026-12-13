// 8086/186/286 real-mode CPU core with 1 MiB + 64 KiB HMA contiguous RAM,
// cached segment bases, 256-entry parity table, TF single-step, cycle counter,
// and native IVT/XMS host trap opcodes.

pub const RAM_SIZE: usize = 0x11_0000; // 1 MiB + 64 KiB HMA
pub const STUB_SEG: u16 = 0xF000;
pub const XMS_ENTRY_OFF: u16 = 0x0500;
pub const CPM_ENTRY_OFF: u16 = 0x0510;

// General-purpose 16-bit register indices in x86 encoding order.
pub const REG_AX: usize = 0;
pub const REG_CX: usize = 1;
pub const REG_DX: usize = 2;
pub const REG_BX: usize = 3;
pub const REG_SP: usize = 4;
pub const REG_BP: usize = 5;
pub const REG_SI: usize = 6;
pub const REG_DI: usize = 7;

// Segment register indices in x86 encoding order.
pub const SEG_ES: usize = 0;
pub const SEG_CS: usize = 1;
pub const SEG_SS: usize = 2;
pub const SEG_DS: usize = 3;

const PARITY_TABLE: [bool; 256] = {
    let mut table = [false; 256];
    let mut i = 0usize;
    while i < 256 {
        table[i] = (i.count_ones() & 1) == 0;
        i += 1;
    }
    table
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CpuLevel {
    I8086,
    I80186,
    I80286,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrapKind {
    Interrupt(u8),
    XmsEntry,
    CpmCall5,
}

pub trait HostHandler {
    fn on_trap(&mut self, cpu: &mut Cpu, trap: TrapKind);
    fn port_in8(&mut self, cpu: &mut Cpu, port: u16) -> u8;
    fn port_out8(&mut self, cpu: &mut Cpu, port: u16, val: u8);
    fn port_in16(&mut self, cpu: &mut Cpu, port: u16) -> u16 {
        let lo = self.port_in8(cpu, port) as u16;
        let hi = self.port_in8(cpu, port.wrapping_add(1)) as u16;
        lo | (hi << 8)
    }
    fn port_out16(&mut self, cpu: &mut Cpu, port: u16, val: u16) {
        self.port_out8(cpu, port, val as u8);
        self.port_out8(cpu, port.wrapping_add(1), (val >> 8) as u8);
    }
    fn on_trace(&mut self, _cpu: &Cpu) {}
}

pub struct Cpu {
    pub ram: Box<[u8; RAM_SIZE]>,
    pub regs: [u16; 8],
    pub segs: [u16; 4],
    pub seg_base: [u32; 4],
    pub ip: u16,

    // Individual flag booleans for fast branching in hot paths.
    pub cf: bool,
    pub pf: bool,
    pub af: bool,
    pub zf: bool,
    pub sf: bool,
    pub tf: bool,
    pub if_: bool,
    pub df: bool,
    pub of: bool,

    pub a20_enabled: bool,
    pub cpu_level: CpuLevel,
    pub halted: bool,
    pub exit_early: bool,
    pub trace_enabled: bool,

    pub cycles: u64,
    pub instructions: u64,
    inhibit_interrupts: bool,
}

impl Default for Cpu {
    fn default() -> Self {
        Self::new()
    }
}

impl Cpu {
    pub fn new() -> Self {
        let mut cpu = Self {
            ram: vec![0u8; RAM_SIZE].into_boxed_slice().try_into().unwrap(),
            regs: [0; 8],
            segs: [0; 4],
            seg_base: [0; 4],
            ip: 0,
            cf: false,
            pf: false,
            af: false,
            zf: false,
            sf: false,
            tf: false,
            if_: true,
            df: false,
            of: false,
            a20_enabled: false,
            cpu_level: CpuLevel::I80286,
            halted: false,
            exit_early: false,
            trace_enabled: false,
            cycles: 0,
            instructions: 0,
            inhibit_interrupts: false,
        };
        cpu.install_default_ivt();
        cpu
    }

    pub fn reset(&mut self) {
        self.regs = [0; 8];
        self.segs = [0; 4];
        self.seg_base = [0; 4];
        self.ip = 0;
        self.cf = false;
        self.pf = false;
        self.af = false;
        self.zf = false;
        self.sf = false;
        self.tf = false;
        self.if_ = true;
        self.df = false;
        self.of = false;
        self.halted = false;
        self.exit_early = false;
        self.cycles = 0;
        self.instructions = 0;
        self.inhibit_interrupts = false;
    }

    /// Populate IVT 0x00..0xFF with pointers to 4-byte trap stubs in STUB_SEG,
    /// plus XMS and CP/M entry stubs.
    pub fn install_default_ivt(&mut self) {
        let stub_base = (STUB_SEG as usize) << 4;
        for int_num in 0u16..256 {
            let off = int_num * 4;
            let ivt_addr = (int_num as usize) * 4;
            self.ram[ivt_addr] = off as u8;
            self.ram[ivt_addr + 1] = (off >> 8) as u8;
            self.ram[ivt_addr + 2] = STUB_SEG as u8;
            self.ram[ivt_addr + 3] = (STUB_SEG >> 8) as u8;

            let s = stub_base + (off as usize);
            // 0xFE 0x38 <int_num> 0xCF (host trap + IRET)
            self.ram[s] = 0xFE;
            self.ram[s + 1] = 0x38;
            self.ram[s + 2] = int_num as u8;
            self.ram[s + 3] = 0xCF;
        }

        // XMS 3.0 far-call entry point: 0xFE 0x39 0x00 0xCB (trap + RETF)
        let xms = stub_base + (XMS_ENTRY_OFF as usize);
        self.ram[xms] = 0xFE;
        self.ram[xms + 1] = 0x39;
        self.ram[xms + 2] = 0x00;
        self.ram[xms + 3] = 0xCB;

        // CP/M CALL 5 entry point: 0xFE 0x3A 0x00 0xCB (trap + RETF)
        let cpm = stub_base + (CPM_ENTRY_OFF as usize);
        self.ram[cpm] = 0xFE;
        self.ram[cpm + 1] = 0x3A;
        self.ram[cpm + 2] = 0x00;
        self.ram[cpm + 3] = 0xCB;
    }

    // --- Register accessors ---

    #[inline(always)]
    pub fn ax(&self) -> u16 { self.regs[REG_AX] }
    #[inline(always)]
    pub fn cx(&self) -> u16 { self.regs[REG_CX] }
    #[inline(always)]
    pub fn dx(&self) -> u16 { self.regs[REG_DX] }
    #[inline(always)]
    pub fn bx(&self) -> u16 { self.regs[REG_BX] }
    #[inline(always)]
    pub fn sp(&self) -> u16 { self.regs[REG_SP] }
    #[inline(always)]
    pub fn bp(&self) -> u16 { self.regs[REG_BP] }
    #[inline(always)]
    pub fn si(&self) -> u16 { self.regs[REG_SI] }
    #[inline(always)]
    pub fn di(&self) -> u16 { self.regs[REG_DI] }

    #[inline(always)]
    pub fn set_ax(&mut self, v: u16) { self.regs[REG_AX] = v; }
    #[inline(always)]
    pub fn set_cx(&mut self, v: u16) { self.regs[REG_CX] = v; }
    #[inline(always)]
    pub fn set_dx(&mut self, v: u16) { self.regs[REG_DX] = v; }
    #[inline(always)]
    pub fn set_bx(&mut self, v: u16) { self.regs[REG_BX] = v; }
    #[inline(always)]
    pub fn set_sp(&mut self, v: u16) { self.regs[REG_SP] = v; }
    #[inline(always)]
    pub fn set_bp(&mut self, v: u16) { self.regs[REG_BP] = v; }
    #[inline(always)]
    pub fn set_si(&mut self, v: u16) { self.regs[REG_SI] = v; }
    #[inline(always)]
    pub fn set_di(&mut self, v: u16) { self.regs[REG_DI] = v; }

    #[inline(always)]
    pub fn al(&self) -> u8 { self.regs[REG_AX] as u8 }
    #[inline(always)]
    pub fn ah(&self) -> u8 { (self.regs[REG_AX] >> 8) as u8 }
    #[inline(always)]
    pub fn cl(&self) -> u8 { self.regs[REG_CX] as u8 }
    #[inline(always)]
    pub fn ch(&self) -> u8 { (self.regs[REG_CX] >> 8) as u8 }
    #[inline(always)]
    pub fn dl(&self) -> u8 { self.regs[REG_DX] as u8 }
    #[inline(always)]
    pub fn dh(&self) -> u8 { (self.regs[REG_DX] >> 8) as u8 }
    #[inline(always)]
    pub fn bl(&self) -> u8 { self.regs[REG_BX] as u8 }
    #[inline(always)]
    pub fn bh(&self) -> u8 { (self.regs[REG_BX] >> 8) as u8 }

    #[inline(always)]
    pub fn set_al(&mut self, v: u8) { self.regs[REG_AX] = (self.regs[REG_AX] & 0xFF00) | (v as u16); }
    #[inline(always)]
    pub fn set_ah(&mut self, v: u8) { self.regs[REG_AX] = (self.regs[REG_AX] & 0x00FF) | ((v as u16) << 8); }
    #[inline(always)]
    pub fn set_cl(&mut self, v: u8) { self.regs[REG_CX] = (self.regs[REG_CX] & 0xFF00) | (v as u16); }
    #[inline(always)]
    pub fn set_ch(&mut self, v: u8) { self.regs[REG_CX] = (self.regs[REG_CX] & 0x00FF) | ((v as u16) << 8); }
    #[inline(always)]
    pub fn set_dl(&mut self, v: u8) { self.regs[REG_DX] = (self.regs[REG_DX] & 0xFF00) | (v as u16); }
    #[inline(always)]
    pub fn set_dh(&mut self, v: u8) { self.regs[REG_DX] = (self.regs[REG_DX] & 0x00FF) | ((v as u16) << 8); }
    #[inline(always)]
    pub fn set_bl(&mut self, v: u8) { self.regs[REG_BX] = (self.regs[REG_BX] & 0xFF00) | (v as u16); }
    #[inline(always)]
    pub fn set_bh(&mut self, v: u8) { self.regs[REG_BX] = (self.regs[REG_BX] & 0x00FF) | ((v as u16) << 8); }

    #[inline(always)]
    pub fn es(&self) -> u16 { self.segs[SEG_ES] }
    #[inline(always)]
    pub fn cs(&self) -> u16 { self.segs[SEG_CS] }
    #[inline(always)]
    pub fn ss(&self) -> u16 { self.segs[SEG_SS] }
    #[inline(always)]
    pub fn ds(&self) -> u16 { self.segs[SEG_DS] }

    #[inline(always)]
    pub fn set_seg(&mut self, idx: usize, val: u16) {
        let i = idx & 3;
        self.segs[i] = val;
        self.seg_base[i] = (val as u32) << 4;
    }

    #[inline(always)]
    pub fn set_es(&mut self, v: u16) { self.set_seg(SEG_ES, v); }
    #[inline(always)]
    pub fn set_cs(&mut self, v: u16) { self.set_seg(SEG_CS, v); }
    #[inline(always)]
    pub fn set_ss(&mut self, v: u16) { self.set_seg(SEG_SS, v); }
    #[inline(always)]
    pub fn set_ds(&mut self, v: u16) { self.set_seg(SEG_DS, v); }

    #[inline(always)]
    pub fn get_reg8(&self, idx: u8) -> u8 {
        let r = self.regs[(idx & 3) as usize];
        if (idx & 4) != 0 { (r >> 8) as u8 } else { r as u8 }
    }

    #[inline(always)]
    pub fn set_reg8(&mut self, idx: u8, val: u8) {
        let r = &mut self.regs[(idx & 3) as usize];
        if (idx & 4) != 0 {
            *r = (*r & 0x00FF) | ((val as u16) << 8);
        } else {
            *r = (*r & 0xFF00) | (val as u16);
        }
    }

    #[inline(always)]
    pub fn get_flags(&self) -> u16 {
        let mut f: u16 = match self.cpu_level {
            CpuLevel::I8086 | CpuLevel::I80186 => 0xF002,
            CpuLevel::I80286 => 0x0002,
        };
        if self.cf { f |= 0x0001; }
        if self.pf { f |= 0x0004; }
        if self.af { f |= 0x0010; }
        if self.zf { f |= 0x0040; }
        if self.sf { f |= 0x0080; }
        if self.tf { f |= 0x0100; }
        if self.if_ { f |= 0x0200; }
        if self.df { f |= 0x0400; }
        if self.of { f |= 0x0800; }
        f
    }

    #[inline(always)]
    pub fn set_flags(&mut self, f: u16) {
        self.cf = (f & 0x0001) != 0;
        self.pf = (f & 0x0004) != 0;
        self.af = (f & 0x0010) != 0;
        self.zf = (f & 0x0040) != 0;
        self.sf = (f & 0x0080) != 0;
        self.tf = (f & 0x0100) != 0;
        self.if_ = (f & 0x0200) != 0;
        self.df = (f & 0x0400) != 0;
        self.of = (f & 0x0800) != 0;
    }

    // --- Memory access ---

    #[inline(always)]
    pub fn phys(&self, seg_base: u32, off: u16) -> usize {
        let raw = seg_base.wrapping_add(off as u32);
        if self.a20_enabled {
            if (raw as usize) < RAM_SIZE { raw as usize } else { (raw & 0xF_FFFF) as usize }
        } else {
            (raw & 0xF_FFFF) as usize
        }
    }

    #[inline(always)]
    pub fn phys_seg(&self, seg: u16, off: u16) -> usize {
        self.phys((seg as u32) << 4, off)
    }

    #[inline(always)]
    pub fn read_u8_base(&self, seg_base: u32, off: u16) -> u8 {
        self.ram[self.phys(seg_base, off)]
    }

    #[inline(always)]
    pub fn write_u8_base(&mut self, seg_base: u32, off: u16, val: u8) {
        let a = self.phys(seg_base, off);
        self.ram[a] = val;
    }

    #[inline(always)]
    pub fn read_u16_base(&self, seg_base: u32, off: u16) -> u16 {
        if off != 0xFFFF {
            let a = self.phys(seg_base, off);
            if a + 1 < RAM_SIZE && (self.a20_enabled || a != 0xF_FFFF) {
                return u16::from_le_bytes([self.ram[a], self.ram[a + 1]]);
            }
        }
        let lo = self.read_u8_base(seg_base, off) as u16;
        let hi = self.read_u8_base(seg_base, off.wrapping_add(1)) as u16;
        lo | (hi << 8)
    }

    #[inline(always)]
    pub fn write_u16_base(&mut self, seg_base: u32, off: u16, val: u16) {
        if off != 0xFFFF {
            let a = self.phys(seg_base, off);
            if a + 1 < RAM_SIZE && (self.a20_enabled || a != 0xF_FFFF) {
                let bytes = val.to_le_bytes();
                self.ram[a] = bytes[0];
                self.ram[a + 1] = bytes[1];
                return;
            }
        }
        self.write_u8_base(seg_base, off, val as u8);
        self.write_u8_base(seg_base, off.wrapping_add(1), (val >> 8) as u8);
    }

    #[inline(always)]
    pub fn read_u8(&self, seg: u16, off: u16) -> u8 {
        self.read_u8_base((seg as u32) << 4, off)
    }

    #[inline(always)]
    pub fn write_u8(&mut self, seg: u16, off: u16, val: u8) {
        self.write_u8_base((seg as u32) << 4, off, val);
    }

    #[inline(always)]
    pub fn read_u16(&self, seg: u16, off: u16) -> u16 {
        self.read_u16_base((seg as u32) << 4, off)
    }

    #[inline(always)]
    pub fn write_u16(&mut self, seg: u16, off: u16, val: u16) {
        self.write_u16_base((seg as u32) << 4, off, val);
    }

    pub fn read_bytes(&self, seg: u16, off: u16, len: usize) -> Vec<u8> {
        let base = (seg as u32) << 4;
        let mut out = Vec::with_capacity(len);
        for i in 0..len {
            out.push(self.read_u8_base(base, off.wrapping_add(i as u16)));
        }
        out
    }

    pub fn write_bytes(&mut self, seg: u16, off: u16, data: &[u8]) {
        let base = (seg as u32) << 4;
        for (i, &b) in data.iter().enumerate() {
            self.write_u8_base(base, off.wrapping_add(i as u16), b);
        }
    }

    pub fn read_cstr(&self, seg: u16, off: u16, max_len: usize) -> String {
        let base = (seg as u32) << 4;
        let mut bytes = Vec::new();
        for i in 0..max_len {
            let b = self.read_u8_base(base, off.wrapping_add(i as u16));
            if b == 0 { break; }
            bytes.push(b);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }

    // --- Stack and interrupt helpers ---

    #[inline(always)]
    pub fn push(&mut self, val: u16) {
        let sp = self.regs[REG_SP].wrapping_sub(2);
        self.regs[REG_SP] = sp;
        let ss_base = self.seg_base[SEG_SS];
        self.write_u16_base(ss_base, sp, val);
    }

    #[inline(always)]
    pub fn pop(&mut self) -> u16 {
        let sp = self.regs[REG_SP];
        let ss_base = self.seg_base[SEG_SS];
        let val = self.read_u16_base(ss_base, sp);
        self.regs[REG_SP] = sp.wrapping_add(2);
        val
    }

    /// Update Carry Flag in both CPU and the FLAGS word on stack for the pending IRET.
    #[inline(always)]
    pub fn set_iret_carry(&mut self, carry: bool) {
        self.cf = carry;
        let fl_off = self.regs[REG_SP].wrapping_add(4);
        let ss_base = self.seg_base[SEG_SS];
        let mut fl = self.read_u16_base(ss_base, fl_off);
        if carry { fl |= 0x0001; } else { fl &= !0x0001; }
        self.write_u16_base(ss_base, fl_off, fl);
    }

    /// Update Zero Flag in both CPU and the FLAGS word on stack for the pending IRET.
    #[inline(always)]
    pub fn set_iret_zero(&mut self, zero: bool) {
        self.zf = zero;
        let fl_off = self.regs[REG_SP].wrapping_add(4);
        let ss_base = self.seg_base[SEG_SS];
        let mut fl = self.read_u16_base(ss_base, fl_off);
        if zero { fl |= 0x0040; } else { fl &= !0x0040; }
        self.write_u16_base(ss_base, fl_off, fl);
    }

    #[inline(always)]
    pub fn invoke_interrupt(&mut self, int_num: u8) {
        let flags = self.get_flags();
        self.push(flags);
        self.push(self.segs[SEG_CS]);
        self.push(self.ip);
        self.if_ = false;
        self.tf = false;
        let ivt = (int_num as usize) * 4;
        let new_ip = u16::from_le_bytes([self.ram[ivt], self.ram[ivt + 1]]);
        let new_cs = u16::from_le_bytes([self.ram[ivt + 2], self.ram[ivt + 3]]);
        self.set_cs(new_cs);
        self.ip = new_ip;
        self.cycles = self.cycles.wrapping_add(51);
    }

    pub fn external_interrupt(&mut self, int_num: u8) -> bool {
        if !self.if_ || self.inhibit_interrupts {
            return false;
        }
        self.halted = false;
        self.invoke_interrupt(int_num);
        true
    }

    pub fn is_interrupt_hooked(&self, int_num: u8) -> bool {
        let ivt = (int_num as usize) * 4;
        let seg = u16::from_le_bytes([self.ram[ivt + 2], self.ram[ivt + 3]]);
        seg != STUB_SEG
    }

    // --- Fetch helpers ---

    #[inline(always)]
    fn fetch_u8(&mut self) -> u8 {
        let b = self.read_u8_base(self.seg_base[SEG_CS], self.ip);
        self.ip = self.ip.wrapping_add(1);
        b
    }

    #[inline(always)]
    fn fetch_u16(&mut self) -> u16 {
        let w = self.read_u16_base(self.seg_base[SEG_CS], self.ip);
        self.ip = self.ip.wrapping_add(2);
        w
    }

    // --- ModRM effective address decoding ---

    #[inline(always)]
    fn decode_ea(&mut self, modrm: u8, seg_override: Option<usize>) -> (u32, u16) {
        let md = modrm >> 6;
        let rm = modrm & 7;
        let (off, default_seg) = match (md, rm) {
            (0, 6) => {
                let disp = self.fetch_u16();
                (disp, SEG_DS)
            }
            _ => {
                let (base, seg) = match rm {
                    0 => (self.regs[REG_BX].wrapping_add(self.regs[REG_SI]), SEG_DS),
                    1 => (self.regs[REG_BX].wrapping_add(self.regs[REG_DI]), SEG_DS),
                    2 => (self.regs[REG_BP].wrapping_add(self.regs[REG_SI]), SEG_SS),
                    3 => (self.regs[REG_BP].wrapping_add(self.regs[REG_DI]), SEG_SS),
                    4 => (self.regs[REG_SI], SEG_DS),
                    5 => (self.regs[REG_DI], SEG_DS),
                    6 => (self.regs[REG_BP], SEG_SS),
                    7 => (self.regs[REG_BX], SEG_DS),
                    _ => unreachable!(),
                };
                let disp = match md {
                    0 => 0u16,
                    1 => (self.fetch_u8() as i8) as i16 as u16,
                    2 => self.fetch_u16(),
                    _ => unreachable!(),
                };
                (base.wrapping_add(disp), seg)
            }
        };
        let seg_idx = seg_override.unwrap_or(default_seg);
        (self.seg_base[seg_idx], off)
    }

    #[inline(always)]
    fn read_rm8(&mut self, modrm: u8, seg_ov: Option<usize>) -> (u8, Option<(u32, u16)>) {
        if (modrm & 0xC0) == 0xC0 {
            (self.get_reg8(modrm & 7), None)
        } else {
            let ea = self.decode_ea(modrm, seg_ov);
            (self.read_u8_base(ea.0, ea.1), Some(ea))
        }
    }

    #[inline(always)]
    fn write_rm8(&mut self, modrm: u8, ea: Option<(u32, u16)>, val: u8) {
        if let Some((base, off)) = ea {
            self.write_u8_base(base, off, val);
        } else {
            self.set_reg8(modrm & 7, val);
        }
    }

    #[inline(always)]
    fn read_rm16(&mut self, modrm: u8, seg_ov: Option<usize>) -> (u16, Option<(u32, u16)>) {
        if (modrm & 0xC0) == 0xC0 {
            (self.regs[(modrm & 7) as usize], None)
        } else {
            let ea = self.decode_ea(modrm, seg_ov);
            (self.read_u16_base(ea.0, ea.1), Some(ea))
        }
    }

    #[inline(always)]
    fn write_rm16(&mut self, modrm: u8, ea: Option<(u32, u16)>, val: u16) {
        if let Some((base, off)) = ea {
            self.write_u16_base(base, off, val);
        } else {
            self.regs[(modrm & 7) as usize] = val;
        }
    }

    // --- ALU flag helpers ---

    #[inline(always)]
    fn set_szp8(&mut self, res: u8) {
        self.zf = res == 0;
        self.sf = (res & 0x80) != 0;
        self.pf = PARITY_TABLE[res as usize];
    }

    #[inline(always)]
    fn set_szp16(&mut self, res: u16) {
        self.zf = res == 0;
        self.sf = (res & 0x8000) != 0;
        self.pf = PARITY_TABLE[(res & 0xFF) as usize];
    }

    #[inline(always)]
    fn alu8(&mut self, op: u8, dst: u8, src: u8) -> u8 {
        match op {
            0 => {
                // ADD
                let res = (dst as u16) + (src as u16);
                let r = res as u8;
                self.cf = res > 0xFF;
                self.of = ((!(dst ^ src)) & (dst ^ r) & 0x80) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp8(r);
                r
            }
            1 => {
                // OR
                let r = dst | src;
                self.cf = false;
                self.of = false;
                self.af = false;
                self.set_szp8(r);
                r
            }
            2 => {
                // ADC
                let c = self.cf as u16;
                let res = (dst as u16) + (src as u16) + c;
                let r = res as u8;
                self.cf = res > 0xFF;
                self.of = ((!(dst ^ src)) & (dst ^ r) & 0x80) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp8(r);
                r
            }
            3 => {
                // SBB
                let c = self.cf as u16;
                let res = (dst as u16).wrapping_sub(src as u16).wrapping_sub(c);
                let r = res as u8;
                self.cf = (dst as u16) < (src as u16) + c;
                self.of = ((dst ^ src) & (dst ^ r) & 0x80) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp8(r);
                r
            }
            4 => {
                // AND
                let r = dst & src;
                self.cf = false;
                self.of = false;
                self.af = false;
                self.set_szp8(r);
                r
            }
            5 | 7 => {
                // SUB / CMP
                let r = dst.wrapping_sub(src);
                self.cf = dst < src;
                self.of = ((dst ^ src) & (dst ^ r) & 0x80) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp8(r);
                r
            }
            6 => {
                // XOR
                let r = dst ^ src;
                self.cf = false;
                self.of = false;
                self.af = false;
                self.set_szp8(r);
                r
            }
            _ => unreachable!(),
        }
    }

    #[inline(always)]
    fn alu16(&mut self, op: u8, dst: u16, src: u16) -> u16 {
        match op {
            0 => {
                // ADD
                let res = (dst as u32) + (src as u32);
                let r = res as u16;
                self.cf = res > 0xFFFF;
                self.of = ((!(dst ^ src)) & (dst ^ r) & 0x8000) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp16(r);
                r
            }
            1 => {
                // OR
                let r = dst | src;
                self.cf = false;
                self.of = false;
                self.af = false;
                self.set_szp16(r);
                r
            }
            2 => {
                // ADC
                let c = self.cf as u32;
                let res = (dst as u32) + (src as u32) + c;
                let r = res as u16;
                self.cf = res > 0xFFFF;
                self.of = ((!(dst ^ src)) & (dst ^ r) & 0x8000) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp16(r);
                r
            }
            3 => {
                // SBB
                let c = self.cf as u32;
                let res = (dst as u32).wrapping_sub(src as u32).wrapping_sub(c);
                let r = res as u16;
                self.cf = (dst as u32) < (src as u32) + c;
                self.of = ((dst ^ src) & (dst ^ r) & 0x8000) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp16(r);
                r
            }
            4 => {
                // AND
                let r = dst & src;
                self.cf = false;
                self.of = false;
                self.af = false;
                self.set_szp16(r);
                r
            }
            5 | 7 => {
                // SUB / CMP
                let r = dst.wrapping_sub(src);
                self.cf = dst < src;
                self.of = ((dst ^ src) & (dst ^ r) & 0x8000) != 0;
                self.af = ((dst ^ src ^ r) & 0x10) != 0;
                self.set_szp16(r);
                r
            }
            6 => {
                // XOR
                let r = dst ^ src;
                self.cf = false;
                self.of = false;
                self.af = false;
                self.set_szp16(r);
                r
            }
            _ => unreachable!(),
        }
    }

    #[inline(always)]
    fn shift8(&mut self, op: u8, val: u8, raw_count: u8) -> u8 {
        let count = match self.cpu_level {
            CpuLevel::I8086 => raw_count,
            CpuLevel::I80186 | CpuLevel::I80286 => raw_count & 0x1F,
        };
        if count == 0 {
            return val;
        }
        let mut r = val;
        match op {
            0 => {
                // ROL
                let c = count & 7;
                if c != 0 {
                    r = val.rotate_left(c as u32);
                }
                self.cf = (r & 1) != 0;
                self.of = ((r >> 7) ^ (r & 1)) != 0;
            }
            1 => {
                // ROR
                let c = count & 7;
                if c != 0 {
                    r = val.rotate_right(c as u32);
                }
                self.cf = (r & 0x80) != 0;
                self.of = (((r >> 7) ^ (r >> 6)) & 1) != 0;
            }
            2 => {
                // RCL
                let c = (count % 9) as u8;
                let mut cf = self.cf;
                for _ in 0..c {
                    let next_cf = (r & 0x80) != 0;
                    r = (r << 1) | (cf as u8);
                    cf = next_cf;
                }
                self.cf = cf;
                self.of = ((r >> 7) != 0) ^ cf;
            }
            3 => {
                // RCR
                let c = (count % 9) as u8;
                let mut cf = self.cf;
                for _ in 0..c {
                    let next_cf = (r & 1) != 0;
                    r = (r >> 1) | ((cf as u8) << 7);
                    cf = next_cf;
                }
                self.cf = cf;
                self.of = (((r >> 7) ^ (r >> 6)) & 1) != 0;
            }
            4 | 6 => {
                // SHL / SAL
                if count < 8 {
                    self.cf = ((val >> (8 - count)) & 1) != 0;
                    r = val << count;
                } else if count == 8 {
                    self.cf = (val & 1) != 0;
                    r = 0;
                } else {
                    self.cf = false;
                    r = 0;
                }
                self.of = ((r & 0x80) != 0) ^ self.cf;
                self.set_szp8(r);
            }
            5 => {
                // SHR
                if count < 8 {
                    self.cf = ((val >> (count - 1)) & 1) != 0;
                    r = val >> count;
                } else if count == 8 {
                    self.cf = (val & 0x80) != 0;
                    r = 0;
                } else {
                    self.cf = false;
                    r = 0;
                }
                self.of = (val & 0x80) != 0;
                self.set_szp8(r);
            }
            7 => {
                // SAR
                let s = val as i8;
                if count < 8 {
                    self.cf = ((val >> (count - 1)) & 1) != 0;
                    r = (s >> count) as u8;
                } else {
                    self.cf = s < 0;
                    r = if s < 0 { 0xFF } else { 0 };
                }
                self.of = false;
                self.set_szp8(r);
            }
            _ => unreachable!(),
        }
        r
    }

    #[inline(always)]
    fn shift16(&mut self, op: u8, val: u16, raw_count: u8) -> u16 {
        let count = match self.cpu_level {
            CpuLevel::I8086 => raw_count,
            CpuLevel::I80186 | CpuLevel::I80286 => raw_count & 0x1F,
        };
        if count == 0 {
            return val;
        }
        let mut r = val;
        match op {
            0 => {
                // ROL
                let c = count & 15;
                if c != 0 {
                    r = val.rotate_left(c as u32);
                }
                self.cf = (r & 1) != 0;
                self.of = (((r >> 15) ^ r) & 1) != 0;
            }
            1 => {
                // ROR
                let c = count & 15;
                if c != 0 {
                    r = val.rotate_right(c as u32);
                }
                self.cf = (r & 0x8000) != 0;
                self.of = (((r >> 15) ^ (r >> 14)) & 1) != 0;
            }
            2 => {
                // RCL
                let c = (count % 17) as u8;
                let mut cf = self.cf;
                for _ in 0..c {
                    let next_cf = (r & 0x8000) != 0;
                    r = (r << 1) | (cf as u16);
                    cf = next_cf;
                }
                self.cf = cf;
                self.of = ((r & 0x8000) != 0) ^ cf;
            }
            3 => {
                // RCR
                let c = (count % 17) as u8;
                let mut cf = self.cf;
                for _ in 0..c {
                    let next_cf = (r & 1) != 0;
                    r = (r >> 1) | ((cf as u16) << 15);
                    cf = next_cf;
                }
                self.cf = cf;
                self.of = (((r >> 15) ^ (r >> 14)) & 1) != 0;
            }
            4 | 6 => {
                // SHL / SAL
                if count < 16 {
                    self.cf = ((val >> (16 - count)) & 1) != 0;
                    r = val << count;
                } else if count == 16 {
                    self.cf = (val & 1) != 0;
                    r = 0;
                } else {
                    self.cf = false;
                    r = 0;
                }
                self.of = ((r & 0x8000) != 0) ^ self.cf;
                self.set_szp16(r);
            }
            5 => {
                // SHR
                if count < 16 {
                    self.cf = ((val >> (count - 1)) & 1) != 0;
                    r = val >> count;
                } else if count == 16 {
                    self.cf = (val & 0x8000) != 0;
                    r = 0;
                } else {
                    self.cf = false;
                    r = 0;
                }
                self.of = (val & 0x8000) != 0;
                self.set_szp16(r);
            }
            7 => {
                // SAR
                let s = val as i16;
                if count < 16 {
                    self.cf = ((val >> (count - 1)) & 1) != 0;
                    r = (s >> count) as u16;
                } else {
                    self.cf = s < 0;
                    r = if s < 0 { 0xFFFF } else { 0 };
                }
                self.of = false;
                self.set_szp16(r);
            }
            _ => unreachable!(),
        }
        r
    }

    #[inline(always)]
    fn jcc_cond(&self, cc: u8) -> bool {
        match cc & 0xF {
            0x0 => self.of,
            0x1 => !self.of,
            0x2 => self.cf,
            0x3 => !self.cf,
            0x4 => self.zf,
            0x5 => !self.zf,
            0x6 => self.cf || self.zf,
            0x7 => !self.cf && !self.zf,
            0x8 => self.sf,
            0x9 => !self.sf,
            0xA => self.pf,
            0xB => !self.pf,
            0xC => self.sf != self.of,
            0xD => self.sf == self.of,
            0xE => self.zf || (self.sf != self.of),
            0xF => !self.zf && (self.sf == self.of),
            _ => unreachable!(),
        }
    }

    /// Execute up to `max_cycles` cycles (or until `halted` / `exit_early`).
    /// Returns the number of cycles executed in this call.
    pub fn run_cycles(&mut self, max_cycles: u64, host: &mut impl HostHandler) -> u64 {
        let start_cycles = self.cycles;
        let target = start_cycles.saturating_add(max_cycles);
        self.exit_early = false;

        while self.cycles < target && !self.halted && !self.exit_early {
            self.step(host);
        }

        self.cycles.wrapping_sub(start_cycles)
    }

    /// Execute a single instruction (including any prefixes and REP iterations).
    #[inline]
    pub fn step(&mut self, host: &mut impl HostHandler) {
        if self.trace_enabled {
            host.on_trace(self);
        }

        let trap_before = self.tf && !self.inhibit_interrupts;
        self.inhibit_interrupts = false;

        let mut seg_ov: Option<usize> = None;
        let mut rep: u8 = 0; // 0 = none, 0xF2 = REPNE, 0xF3 = REP/REPE

        let op = loop {
            let b = self.fetch_u8();
            match b {
                0x26 => seg_ov = Some(SEG_ES),
                0x2E => seg_ov = Some(SEG_CS),
                0x36 => seg_ov = Some(SEG_SS),
                0x3E => seg_ov = Some(SEG_DS),
                0xF0 => {} // LOCK
                0xF2 => rep = 0xF2,
                0xF3 => rep = 0xF3,
                _ => break b,
            }
        };

        self.instructions = self.instructions.wrapping_add(1);
        let mut cyc: u64 = 4;

        match op {
            // ALU r/m8, r8
            0x00 | 0x08 | 0x10 | 0x18 | 0x20 | 0x28 | 0x30 | 0x38 => {
                let alu = (op >> 3) & 7;
                let modrm = self.fetch_u8();
                let src = self.get_reg8((modrm >> 3) & 7);
                let (dst, ea) = self.read_rm8(modrm, seg_ov);
                let res = self.alu8(alu, dst, src);
                if alu != 7 {
                    self.write_rm8(modrm, ea, res);
                }
                cyc = if ea.is_some() { 16 } else { 3 };
            }
            // ALU r/m16, r16
            0x01 | 0x09 | 0x11 | 0x19 | 0x21 | 0x29 | 0x31 | 0x39 => {
                let alu = (op >> 3) & 7;
                let modrm = self.fetch_u8();
                let src = self.regs[((modrm >> 3) & 7) as usize];
                let (dst, ea) = self.read_rm16(modrm, seg_ov);
                let res = self.alu16(alu, dst, src);
                if alu != 7 {
                    self.write_rm16(modrm, ea, res);
                }
                cyc = if ea.is_some() { 16 } else { 3 };
            }
            // ALU r8, r/m8
            0x02 | 0x0A | 0x12 | 0x1A | 0x22 | 0x2A | 0x32 | 0x3A => {
                let alu = (op >> 3) & 7;
                let modrm = self.fetch_u8();
                let reg = (modrm >> 3) & 7;
                let (src, ea) = self.read_rm8(modrm, seg_ov);
                let dst = self.get_reg8(reg);
                let res = self.alu8(alu, dst, src);
                if alu != 7 {
                    self.set_reg8(reg, res);
                }
                cyc = if ea.is_some() { 9 } else { 3 };
            }
            // ALU r16, r/m16
            0x03 | 0x0B | 0x13 | 0x1B | 0x23 | 0x2B | 0x33 | 0x3B => {
                let alu = (op >> 3) & 7;
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (src, ea) = self.read_rm16(modrm, seg_ov);
                let dst = self.regs[reg];
                let res = self.alu16(alu, dst, src);
                if alu != 7 {
                    self.regs[reg] = res;
                }
                cyc = if ea.is_some() { 9 } else { 3 };
            }
            // ALU AL, imm8
            0x04 | 0x0C | 0x14 | 0x1C | 0x24 | 0x2C | 0x34 | 0x3C => {
                let alu = (op >> 3) & 7;
                let imm = self.fetch_u8();
                let res = self.alu8(alu, self.al(), imm);
                if alu != 7 {
                    self.set_al(res);
                }
                cyc = 4;
            }
            // ALU AX, imm16
            0x05 | 0x0D | 0x15 | 0x1D | 0x25 | 0x2D | 0x35 | 0x3D => {
                let alu = (op >> 3) & 7;
                let imm = self.fetch_u16();
                let res = self.alu16(alu, self.ax(), imm);
                if alu != 7 {
                    self.set_ax(res);
                }
                cyc = 4;
            }

            // PUSH/POP segment registers
            0x06 => { let v = self.segs[SEG_ES]; self.push(v); cyc = 10; }
            0x07 => { let v = self.pop(); self.set_es(v); cyc = 8; }
            0x0E => { let v = self.segs[SEG_CS]; self.push(v); cyc = 10; }
            0x16 => { let v = self.segs[SEG_SS]; self.push(v); cyc = 10; }
            0x17 => { let v = self.pop(); self.set_ss(v); self.inhibit_interrupts = true; cyc = 8; }
            0x1E => { let v = self.segs[SEG_DS]; self.push(v); cyc = 10; }
            0x1F => { let v = self.pop(); self.set_ds(v); cyc = 8; }

            // 0x0F: 286 extended opcodes
            0x0F => {
                let ext = self.fetch_u8();
                match ext {
                    0x01 => {
                        let modrm = self.fetch_u8();
                        let sub = (modrm >> 3) & 7;
                        match sub {
                            4 => {
                                // SMSW r/m16 -> real mode (MSW = 0xFFF0 on 286)
                                let (_, ea) = self.read_rm16(modrm, seg_ov);
                                self.write_rm16(modrm, ea, 0xFFF0);
                            }
                            _ => {
                                let _ = self.read_rm16(modrm, seg_ov);
                            }
                        }
                    }
                    0x80..=0x8F => {
                        let rel = self.fetch_u16();
                        if self.jcc_cond(ext) {
                            self.ip = self.ip.wrapping_add(rel);
                        }
                    }
                    _ => {}
                }
            }

            // BCD adjust instructions
            0x27 => {
                // DAA
                let old_al = self.al();
                let old_cf = self.cf;
                let mut al = old_al;
                self.cf = false;
                if (al & 0x0F) > 9 || self.af {
                    let sum = (al as u16) + 6;
                    al = sum as u8;
                    self.cf = old_cf || sum > 0xFF;
                    self.af = true;
                } else {
                    self.af = false;
                }
                if old_al > 0x99 || old_cf {
                    al = al.wrapping_add(0x60);
                    self.cf = true;
                }
                self.set_al(al);
                self.set_szp8(al);
            }
            0x2F => {
                // DAS
                let old_al = self.al();
                let old_cf = self.cf;
                let mut al = old_al;
                self.cf = false;
                if (al & 0x0F) > 9 || self.af {
                    let borrow = al < 6;
                    al = al.wrapping_sub(6);
                    self.cf = old_cf || borrow;
                    self.af = true;
                } else {
                    self.af = false;
                }
                if old_al > 0x99 || old_cf {
                    al = al.wrapping_sub(0x60);
                    self.cf = true;
                }
                self.set_al(al);
                self.set_szp8(al);
            }
            0x37 => {
                // AAA
                if (self.al() & 0x0F) > 9 || self.af {
                    let ax = self.ax().wrapping_add(0x0106);
                    self.set_ax(ax);
                    self.af = true;
                    self.cf = true;
                } else {
                    self.af = false;
                    self.cf = false;
                }
                self.set_al(self.al() & 0x0F);
            }
            0x3F => {
                // AAS
                if (self.al() & 0x0F) > 9 || self.af {
                    let al = self.al().wrapping_sub(6);
                    let ah = self.ah().wrapping_sub(1);
                    self.set_al(al & 0x0F);
                    self.set_ah(ah);
                    self.af = true;
                    self.cf = true;
                } else {
                    self.af = false;
                    self.cf = false;
                    self.set_al(self.al() & 0x0F);
                }
            }

            // INC r16
            0x40..=0x47 => {
                let idx = (op & 7) as usize;
                let dst = self.regs[idx];
                let r = dst.wrapping_add(1);
                self.regs[idx] = r;
                self.of = dst == 0x7FFF;
                self.af = (dst & 0x0F) == 0x0F;
                self.set_szp16(r);
                cyc = 2;
            }
            // DEC r16
            0x48..=0x4F => {
                let idx = (op & 7) as usize;
                let dst = self.regs[idx];
                let r = dst.wrapping_sub(1);
                self.regs[idx] = r;
                self.of = dst == 0x8000;
                self.af = (dst & 0x0F) == 0;
                self.set_szp16(r);
                cyc = 2;
            }

            // PUSH r16
            0x50..=0x57 => {
                let idx = (op & 7) as usize;
                let val = if idx == REG_SP && self.cpu_level == CpuLevel::I8086 {
                    self.regs[REG_SP].wrapping_sub(2)
                } else {
                    self.regs[idx]
                };
                self.push(val);
                cyc = 11;
            }
            // POP r16
            0x58..=0x5F => {
                let idx = (op & 7) as usize;
                let val = self.pop();
                self.regs[idx] = val;
                cyc = 8;
            }

            // 80186/286 instructions
            0x60 => {
                // PUSHA
                let sp = self.regs[REG_SP];
                for r in [REG_AX, REG_CX, REG_DX, REG_BX] {
                    let v = self.regs[r];
                    self.push(v);
                }
                self.push(sp);
                for r in [REG_BP, REG_SI, REG_DI] {
                    let v = self.regs[r];
                    self.push(v);
                }
                cyc = 36;
            }
            0x61 => {
                // POPA
                self.regs[REG_DI] = self.pop();
                self.regs[REG_SI] = self.pop();
                self.regs[REG_BP] = self.pop();
                let _ = self.pop(); // skip SP
                self.regs[REG_BX] = self.pop();
                self.regs[REG_DX] = self.pop();
                self.regs[REG_CX] = self.pop();
                self.regs[REG_AX] = self.pop();
                cyc = 51;
            }
            0x62 => {
                // BOUND r16, m16&16
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (base, off) = self.decode_ea(modrm, seg_ov);
                let lo = self.read_u16_base(base, off) as i16;
                let hi = self.read_u16_base(base, off.wrapping_add(2)) as i16;
                let idx = self.regs[reg] as i16;
                if idx < lo || idx > hi {
                    self.invoke_interrupt(5);
                }
                cyc = 33;
            }
            0x68 => {
                // PUSH imm16
                let imm = self.fetch_u16();
                self.push(imm);
                cyc = 10;
            }
            0x69 => {
                // IMUL r16, r/m16, imm16
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (val, _) = self.read_rm16(modrm, seg_ov);
                let imm = self.fetch_u16() as i16 as i32;
                let prod = (val as i16 as i32) * imm;
                let res = prod as u16;
                self.regs[reg] = res;
                let ov = prod != (res as i16 as i32);
                self.cf = ov;
                self.of = ov;
                cyc = 22;
            }
            0x6A => {
                // PUSH imm8 (sign-extended)
                let imm = (self.fetch_u8() as i8) as i16 as u16;
                self.push(imm);
                cyc = 10;
            }
            0x6B => {
                // IMUL r16, r/m16, imm8 (sign-extended)
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (val, _) = self.read_rm16(modrm, seg_ov);
                let imm = (self.fetch_u8() as i8) as i32;
                let prod = (val as i16 as i32) * imm;
                let res = prod as u16;
                self.regs[reg] = res;
                let ov = prod != (res as i16 as i32);
                self.cf = ov;
                self.of = ov;
                cyc = 22;
            }
            0x6C => {
                // INSB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let count = if rep != 0 { self.regs[REG_CX] } else { 1 };
                let port = self.regs[REG_DX];
                let es_base = self.seg_base[SEG_ES];
                for _ in 0..count {
                    let v = host.port_in8(self, port);
                    let di = self.regs[REG_DI];
                    self.write_u8_base(es_base, di, v);
                    self.regs[REG_DI] = di.wrapping_add(step);
                }
                if rep != 0 { self.regs[REG_CX] = 0; }
                cyc = 14 * (count as u64).max(1);
            }
            0x6D => {
                // INSW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let count = if rep != 0 { self.regs[REG_CX] } else { 1 };
                let port = self.regs[REG_DX];
                let es_base = self.seg_base[SEG_ES];
                for _ in 0..count {
                    let v = host.port_in16(self, port);
                    let di = self.regs[REG_DI];
                    self.write_u16_base(es_base, di, v);
                    self.regs[REG_DI] = di.wrapping_add(step);
                }
                if rep != 0 { self.regs[REG_CX] = 0; }
                cyc = 14 * (count as u64).max(1);
            }
            0x6E => {
                // OUTSB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let count = if rep != 0 { self.regs[REG_CX] } else { 1 };
                let port = self.regs[REG_DX];
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                for _ in 0..count {
                    let si = self.regs[REG_SI];
                    let v = self.read_u8_base(src_base, si);
                    host.port_out8(self, port, v);
                    self.regs[REG_SI] = si.wrapping_add(step);
                }
                if rep != 0 { self.regs[REG_CX] = 0; }
                cyc = 14 * (count as u64).max(1);
            }
            0x6F => {
                // OUTSW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let count = if rep != 0 { self.regs[REG_CX] } else { 1 };
                let port = self.regs[REG_DX];
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                for _ in 0..count {
                    let si = self.regs[REG_SI];
                    let v = self.read_u16_base(src_base, si);
                    host.port_out16(self, port, v);
                    self.regs[REG_SI] = si.wrapping_add(step);
                }
                if rep != 0 { self.regs[REG_CX] = 0; }
                cyc = 14 * (count as u64).max(1);
            }

            // Jcc rel8
            0x70..=0x7F => {
                let rel = (self.fetch_u8() as i8) as i16 as u16;
                if self.jcc_cond(op) {
                    self.ip = self.ip.wrapping_add(rel);
                    cyc = 16;
                } else {
                    cyc = 4;
                }
            }

            // Grp1 ALU r/m8, imm8
            0x80 | 0x82 => {
                let modrm = self.fetch_u8();
                let alu = (modrm >> 3) & 7;
                let (dst, ea) = self.read_rm8(modrm, seg_ov);
                let imm = self.fetch_u8();
                let res = self.alu8(alu, dst, imm);
                if alu != 7 {
                    self.write_rm8(modrm, ea, res);
                }
                cyc = if ea.is_some() { 17 } else { 4 };
            }
            // Grp1 ALU r/m16, imm16
            0x81 => {
                let modrm = self.fetch_u8();
                let alu = (modrm >> 3) & 7;
                let (dst, ea) = self.read_rm16(modrm, seg_ov);
                let imm = self.fetch_u16();
                let res = self.alu16(alu, dst, imm);
                if alu != 7 {
                    self.write_rm16(modrm, ea, res);
                }
                cyc = if ea.is_some() { 17 } else { 4 };
            }
            // Grp1 ALU r/m16, sign-extended imm8
            0x83 => {
                let modrm = self.fetch_u8();
                let alu = (modrm >> 3) & 7;
                let (dst, ea) = self.read_rm16(modrm, seg_ov);
                let imm = (self.fetch_u8() as i8) as i16 as u16;
                let res = self.alu16(alu, dst, imm);
                if alu != 7 {
                    self.write_rm16(modrm, ea, res);
                }
                cyc = if ea.is_some() { 17 } else { 4 };
            }

            // TEST r/m, r
            0x84 => {
                let modrm = self.fetch_u8();
                let src = self.get_reg8((modrm >> 3) & 7);
                let (dst, _) = self.read_rm8(modrm, seg_ov);
                let _ = self.alu8(4, dst, src);
                cyc = 3;
            }
            0x85 => {
                let modrm = self.fetch_u8();
                let src = self.regs[((modrm >> 3) & 7) as usize];
                let (dst, _) = self.read_rm16(modrm, seg_ov);
                let _ = self.alu16(4, dst, src);
                cyc = 3;
            }

            // XCHG r, r/m
            0x86 => {
                let modrm = self.fetch_u8();
                let reg = (modrm >> 3) & 7;
                let (rm_val, ea) = self.read_rm8(modrm, seg_ov);
                let r_val = self.get_reg8(reg);
                self.set_reg8(reg, rm_val);
                self.write_rm8(modrm, ea, r_val);
                cyc = 4;
            }
            0x87 => {
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (rm_val, ea) = self.read_rm16(modrm, seg_ov);
                let r_val = self.regs[reg];
                self.regs[reg] = rm_val;
                self.write_rm16(modrm, ea, r_val);
                cyc = 4;
            }

            // MOV r/m, r and r, r/m
            0x88 => {
                let modrm = self.fetch_u8();
                let src = self.get_reg8((modrm >> 3) & 7);
                if (modrm & 0xC0) == 0xC0 {
                    self.set_reg8(modrm & 7, src);
                    cyc = 2;
                } else {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    self.write_u8_base(base, off, src);
                    cyc = 9;
                }
            }
            0x89 => {
                let modrm = self.fetch_u8();
                let src = self.regs[((modrm >> 3) & 7) as usize];
                if (modrm & 0xC0) == 0xC0 {
                    self.regs[(modrm & 7) as usize] = src;
                    cyc = 2;
                } else {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    self.write_u16_base(base, off, src);
                    cyc = 9;
                }
            }
            0x8A => {
                let modrm = self.fetch_u8();
                let reg = (modrm >> 3) & 7;
                let (src, ea) = self.read_rm8(modrm, seg_ov);
                self.set_reg8(reg, src);
                cyc = if ea.is_some() { 8 } else { 2 };
            }
            0x8B => {
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (src, ea) = self.read_rm16(modrm, seg_ov);
                self.regs[reg] = src;
                cyc = if ea.is_some() { 8 } else { 2 };
            }
            0x8C => {
                // MOV r/m16, Sreg
                let modrm = self.fetch_u8();
                let sreg = ((modrm >> 3) & 3) as usize;
                let val = self.segs[sreg];
                if (modrm & 0xC0) == 0xC0 {
                    self.regs[(modrm & 7) as usize] = val;
                    cyc = 2;
                } else {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    self.write_u16_base(base, off, val);
                    cyc = 9;
                }
            }
            0x8D => {
                // LEA r16, m
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                if (modrm & 0xC0) != 0xC0 {
                    let (_, off) = self.decode_ea(modrm, seg_ov);
                    self.regs[reg] = off;
                }
                cyc = 2;
            }
            0x8E => {
                // MOV Sreg, r/m16
                let modrm = self.fetch_u8();
                let sreg = ((modrm >> 3) & 3) as usize;
                let (val, _) = self.read_rm16(modrm, seg_ov);
                self.set_seg(sreg, val);
                if sreg == SEG_SS {
                    self.inhibit_interrupts = true;
                }
                cyc = 8;
            }
            0x8F => {
                // POP r/m16
                let modrm = self.fetch_u8();
                let val = self.pop();
                if (modrm & 0xC0) == 0xC0 {
                    self.regs[(modrm & 7) as usize] = val;
                } else {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    self.write_u16_base(base, off, val);
                }
                cyc = 17;
            }

            // NOP / XCHG AX, r16
            0x90 => { cyc = 3; }
            0x91..=0x97 => {
                let idx = (op & 7) as usize;
                self.regs.swap(REG_AX, idx);
                cyc = 3;
            }

            0x98 => {
                // CBW
                let v = (self.al() as i8) as i16 as u16;
                self.set_ax(v);
                cyc = 2;
            }
            0x99 => {
                // CWD
                self.regs[REG_DX] = if (self.regs[REG_AX] & 0x8000) != 0 { 0xFFFF } else { 0 };
                cyc = 5;
            }
            0x9A => {
                // CALL ptr16:16
                let new_ip = self.fetch_u16();
                let new_cs = self.fetch_u16();
                let old_cs = self.segs[SEG_CS];
                let old_ip = self.ip;
                self.push(old_cs);
                self.push(old_ip);
                self.set_cs(new_cs);
                self.ip = new_ip;
                cyc = 28;
            }
            0x9B => { cyc = 3; } // WAIT
            0x9C => {
                // PUSHF
                let f = self.get_flags();
                self.push(f);
                cyc = 10;
            }
            0x9D => {
                // POPF
                let f = self.pop();
                let old_tf = self.tf;
                self.set_flags(f);
                if !old_tf && self.tf {
                    self.inhibit_interrupts = true;
                }
                cyc = 8;
            }
            0x9E => {
                // SAHF
                let ah = self.ah();
                self.cf = (ah & 0x01) != 0;
                self.pf = (ah & 0x04) != 0;
                self.af = (ah & 0x10) != 0;
                self.zf = (ah & 0x40) != 0;
                self.sf = (ah & 0x80) != 0;
                cyc = 4;
            }
            0x9F => {
                // LAHF
                let mut ah = 0x02u8;
                if self.cf { ah |= 0x01; }
                if self.pf { ah |= 0x04; }
                if self.af { ah |= 0x10; }
                if self.zf { ah |= 0x40; }
                if self.sf { ah |= 0x80; }
                self.set_ah(ah);
                cyc = 4;
            }

            // MOV AL/AX, moffs and moffs, AL/AX
            0xA0 => {
                let off = self.fetch_u16();
                let base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let v = self.read_u8_base(base, off);
                self.set_al(v);
                cyc = 10;
            }
            0xA1 => {
                let off = self.fetch_u16();
                let base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let v = self.read_u16_base(base, off);
                self.set_ax(v);
                cyc = 10;
            }
            0xA2 => {
                let off = self.fetch_u16();
                let base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let v = self.al();
                self.write_u8_base(base, off, v);
                cyc = 10;
            }
            0xA3 => {
                let off = self.fetch_u16();
                let base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let v = self.ax();
                self.write_u16_base(base, off, v);
                cyc = 10;
            }

            // String operations
            0xA4 => {
                // MOVSB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let dst_base = self.seg_base[SEG_ES];
                if rep != 0 {
                    let count = self.regs[REG_CX];
                    let mut si = self.regs[REG_SI];
                    let mut di = self.regs[REG_DI];
                    for _ in 0..count {
                        let v = self.read_u8_base(src_base, si);
                        self.write_u8_base(dst_base, di, v);
                        si = si.wrapping_add(step);
                        di = di.wrapping_add(step);
                    }
                    self.regs[REG_SI] = si;
                    self.regs[REG_DI] = di;
                    self.regs[REG_CX] = 0;
                    cyc = 9 + 17 * (count as u64);
                } else {
                    let si = self.regs[REG_SI];
                    let di = self.regs[REG_DI];
                    let v = self.read_u8_base(src_base, si);
                    self.write_u8_base(dst_base, di, v);
                    self.regs[REG_SI] = si.wrapping_add(step);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 18;
                }
            }
            0xA5 => {
                // MOVSW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let dst_base = self.seg_base[SEG_ES];
                if rep != 0 {
                    let count = self.regs[REG_CX];
                    let mut si = self.regs[REG_SI];
                    let mut di = self.regs[REG_DI];
                    for _ in 0..count {
                        let v = self.read_u16_base(src_base, si);
                        self.write_u16_base(dst_base, di, v);
                        si = si.wrapping_add(step);
                        di = di.wrapping_add(step);
                    }
                    self.regs[REG_SI] = si;
                    self.regs[REG_DI] = di;
                    self.regs[REG_CX] = 0;
                    cyc = 9 + 17 * (count as u64);
                } else {
                    let si = self.regs[REG_SI];
                    let di = self.regs[REG_DI];
                    let v = self.read_u16_base(src_base, si);
                    self.write_u16_base(dst_base, di, v);
                    self.regs[REG_SI] = si.wrapping_add(step);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 18;
                }
            }
            0xA6 => {
                // CMPSB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let dst_base = self.seg_base[SEG_ES];
                if rep != 0 {
                    let mut count = self.regs[REG_CX];
                    let mut iters = 0u64;
                    while count > 0 {
                        let si = self.regs[REG_SI];
                        let di = self.regs[REG_DI];
                        let a = self.read_u8_base(src_base, si);
                        let b = self.read_u8_base(dst_base, di);
                        self.alu8(7, a, b);
                        self.regs[REG_SI] = si.wrapping_add(step);
                        self.regs[REG_DI] = di.wrapping_add(step);
                        count -= 1;
                        iters += 1;
                        if (rep == 0xF3 && !self.zf) || (rep == 0xF2 && self.zf) {
                            break;
                        }
                    }
                    self.regs[REG_CX] = count;
                    cyc = 9 + 22 * iters;
                } else {
                    let si = self.regs[REG_SI];
                    let di = self.regs[REG_DI];
                    let a = self.read_u8_base(src_base, si);
                    let b = self.read_u8_base(dst_base, di);
                    self.alu8(7, a, b);
                    self.regs[REG_SI] = si.wrapping_add(step);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 22;
                }
            }
            0xA7 => {
                // CMPSW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let dst_base = self.seg_base[SEG_ES];
                if rep != 0 {
                    let mut count = self.regs[REG_CX];
                    let mut iters = 0u64;
                    while count > 0 {
                        let si = self.regs[REG_SI];
                        let di = self.regs[REG_DI];
                        let a = self.read_u16_base(src_base, si);
                        let b = self.read_u16_base(dst_base, di);
                        self.alu16(7, a, b);
                        self.regs[REG_SI] = si.wrapping_add(step);
                        self.regs[REG_DI] = di.wrapping_add(step);
                        count -= 1;
                        iters += 1;
                        if (rep == 0xF3 && !self.zf) || (rep == 0xF2 && self.zf) {
                            break;
                        }
                    }
                    self.regs[REG_CX] = count;
                    cyc = 9 + 22 * iters;
                } else {
                    let si = self.regs[REG_SI];
                    let di = self.regs[REG_DI];
                    let a = self.read_u16_base(src_base, si);
                    let b = self.read_u16_base(dst_base, di);
                    self.alu16(7, a, b);
                    self.regs[REG_SI] = si.wrapping_add(step);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 22;
                }
            }
            0xA8 => {
                let imm = self.fetch_u8();
                let _ = self.alu8(4, self.al(), imm);
                cyc = 4;
            }
            0xA9 => {
                let imm = self.fetch_u16();
                let _ = self.alu16(4, self.ax(), imm);
                cyc = 4;
            }
            0xAA => {
                // STOSB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let dst_base = self.seg_base[SEG_ES];
                let al = self.al();
                if rep != 0 {
                    let count = self.regs[REG_CX];
                    let mut di = self.regs[REG_DI];
                    for _ in 0..count {
                        self.write_u8_base(dst_base, di, al);
                        di = di.wrapping_add(step);
                    }
                    self.regs[REG_DI] = di;
                    self.regs[REG_CX] = 0;
                    cyc = 9 + 10 * (count as u64);
                } else {
                    let di = self.regs[REG_DI];
                    self.write_u8_base(dst_base, di, al);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 11;
                }
            }
            0xAB => {
                // STOSW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let dst_base = self.seg_base[SEG_ES];
                let ax = self.ax();
                if rep != 0 {
                    let count = self.regs[REG_CX];
                    let mut di = self.regs[REG_DI];
                    for _ in 0..count {
                        self.write_u16_base(dst_base, di, ax);
                        di = di.wrapping_add(step);
                    }
                    self.regs[REG_DI] = di;
                    self.regs[REG_CX] = 0;
                    cyc = 9 + 10 * (count as u64);
                } else {
                    let di = self.regs[REG_DI];
                    self.write_u16_base(dst_base, di, ax);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 11;
                }
            }
            0xAC => {
                // LODSB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                if rep != 0 {
                    let count = self.regs[REG_CX];
                    let mut si = self.regs[REG_SI];
                    for _ in 0..count {
                        let v = self.read_u8_base(src_base, si);
                        self.set_al(v);
                        si = si.wrapping_add(step);
                    }
                    self.regs[REG_SI] = si;
                    self.regs[REG_CX] = 0;
                    cyc = 9 + 13 * (count as u64);
                } else {
                    let si = self.regs[REG_SI];
                    let v = self.read_u8_base(src_base, si);
                    self.set_al(v);
                    self.regs[REG_SI] = si.wrapping_add(step);
                    cyc = 12;
                }
            }
            0xAD => {
                // LODSW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let src_base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                if rep != 0 {
                    let count = self.regs[REG_CX];
                    let mut si = self.regs[REG_SI];
                    for _ in 0..count {
                        let v = self.read_u16_base(src_base, si);
                        self.set_ax(v);
                        si = si.wrapping_add(step);
                    }
                    self.regs[REG_SI] = si;
                    self.regs[REG_CX] = 0;
                    cyc = 9 + 13 * (count as u64);
                } else {
                    let si = self.regs[REG_SI];
                    let v = self.read_u16_base(src_base, si);
                    self.set_ax(v);
                    self.regs[REG_SI] = si.wrapping_add(step);
                    cyc = 12;
                }
            }
            0xAE => {
                // SCASB
                let step = if self.df { 0xFFFFu16 } else { 1u16 };
                let dst_base = self.seg_base[SEG_ES];
                let al = self.al();
                if rep != 0 {
                    let mut count = self.regs[REG_CX];
                    let mut iters = 0u64;
                    while count > 0 {
                        let di = self.regs[REG_DI];
                        let v = self.read_u8_base(dst_base, di);
                        self.alu8(7, al, v);
                        self.regs[REG_DI] = di.wrapping_add(step);
                        count -= 1;
                        iters += 1;
                        if (rep == 0xF3 && !self.zf) || (rep == 0xF2 && self.zf) {
                            break;
                        }
                    }
                    self.regs[REG_CX] = count;
                    cyc = 9 + 15 * iters;
                } else {
                    let di = self.regs[REG_DI];
                    let v = self.read_u8_base(dst_base, di);
                    self.alu8(7, al, v);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 15;
                }
            }
            0xAF => {
                // SCASW
                let step = if self.df { 0xFFFEu16 } else { 2u16 };
                let dst_base = self.seg_base[SEG_ES];
                let ax = self.ax();
                if rep != 0 {
                    let mut count = self.regs[REG_CX];
                    let mut iters = 0u64;
                    while count > 0 {
                        let di = self.regs[REG_DI];
                        let v = self.read_u16_base(dst_base, di);
                        self.alu16(7, ax, v);
                        self.regs[REG_DI] = di.wrapping_add(step);
                        count -= 1;
                        iters += 1;
                        if (rep == 0xF3 && !self.zf) || (rep == 0xF2 && self.zf) {
                            break;
                        }
                    }
                    self.regs[REG_CX] = count;
                    cyc = 9 + 15 * iters;
                } else {
                    let di = self.regs[REG_DI];
                    let v = self.read_u16_base(dst_base, di);
                    self.alu16(7, ax, v);
                    self.regs[REG_DI] = di.wrapping_add(step);
                    cyc = 15;
                }
            }

            // MOV r8, imm8
            0xB0..=0xB7 => {
                let imm = self.fetch_u8();
                self.set_reg8(op & 7, imm);
                cyc = 4;
            }
            // MOV r16, imm16
            0xB8..=0xBF => {
                let imm = self.fetch_u16();
                self.regs[(op & 7) as usize] = imm;
                cyc = 4;
            }

            // 186/286 Shift/Rotate r/m, imm8
            0xC0 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm8(modrm, seg_ov);
                let cnt = self.fetch_u8();
                let res = self.shift8(sub, val, cnt);
                self.write_rm8(modrm, ea, res);
                cyc = 8;
            }
            0xC1 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm16(modrm, seg_ov);
                let cnt = self.fetch_u8();
                let res = self.shift16(sub, val, cnt);
                self.write_rm16(modrm, ea, res);
                cyc = 8;
            }

            // RET near
            0xC2 => {
                let imm = self.fetch_u16();
                self.ip = self.pop();
                self.regs[REG_SP] = self.regs[REG_SP].wrapping_add(imm);
                cyc = 20;
            }
            0xC3 => {
                self.ip = self.pop();
                cyc = 16;
            }

            // LES / LDS
            0xC4 => {
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (base, off) = self.decode_ea(modrm, seg_ov);
                let new_off = self.read_u16_base(base, off);
                let new_seg = self.read_u16_base(base, off.wrapping_add(2));
                self.regs[reg] = new_off;
                self.set_es(new_seg);
                cyc = 16;
            }
            0xC5 => {
                let modrm = self.fetch_u8();
                let reg = ((modrm >> 3) & 7) as usize;
                let (base, off) = self.decode_ea(modrm, seg_ov);
                let new_off = self.read_u16_base(base, off);
                let new_seg = self.read_u16_base(base, off.wrapping_add(2));
                self.regs[reg] = new_off;
                self.set_ds(new_seg);
                cyc = 16;
            }

            // MOV r/m, imm
            0xC6 => {
                let modrm = self.fetch_u8();
                if (modrm & 0xC0) == 0xC0 {
                    let imm = self.fetch_u8();
                    self.set_reg8(modrm & 7, imm);
                } else {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    let imm = self.fetch_u8();
                    self.write_u8_base(base, off, imm);
                }
                cyc = 10;
            }
            0xC7 => {
                let modrm = self.fetch_u8();
                if (modrm & 0xC0) == 0xC0 {
                    let imm = self.fetch_u16();
                    self.regs[(modrm & 7) as usize] = imm;
                } else {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    let imm = self.fetch_u16();
                    self.write_u16_base(base, off, imm);
                }
                cyc = 10;
            }

            // 186/286 ENTER / LEAVE
            0xC8 => {
                let alloc = self.fetch_u16();
                let level = self.fetch_u8() & 0x1F;
                let old_bp = self.regs[REG_BP];
                self.push(old_bp);
                let frame_ptr = self.regs[REG_SP];
                if level > 0 {
                    let mut bp = old_bp;
                    for _ in 1..level {
                        bp = bp.wrapping_sub(2);
                        let v = self.read_u16_base(self.seg_base[SEG_SS], bp);
                        self.push(v);
                    }
                    self.push(frame_ptr);
                }
                self.regs[REG_BP] = frame_ptr;
                self.regs[REG_SP] = self.regs[REG_SP].wrapping_sub(alloc);
                cyc = 15;
            }
            0xC9 => {
                self.regs[REG_SP] = self.regs[REG_BP];
                self.regs[REG_BP] = self.pop();
                cyc = 8;
            }

            // RETF
            0xCA => {
                let imm = self.fetch_u16();
                let new_ip = self.pop();
                let new_cs = self.pop();
                self.regs[REG_SP] = self.regs[REG_SP].wrapping_add(imm);
                self.ip = new_ip;
                self.set_cs(new_cs);
                cyc = 25;
            }
            0xCB => {
                let new_ip = self.pop();
                let new_cs = self.pop();
                self.ip = new_ip;
                self.set_cs(new_cs);
                cyc = 26;
            }

            // INT / INTO / IRET
            0xCC => {
                self.invoke_interrupt(3);
                cyc = 52;
            }
            0xCD => {
                let num = self.fetch_u8();
                self.invoke_interrupt(num);
                cyc = 51;
            }
            0xCE => {
                if self.of {
                    self.invoke_interrupt(4);
                    cyc = 53;
                } else {
                    cyc = 4;
                }
            }
            0xCF => {
                let new_ip = self.pop();
                let new_cs = self.pop();
                let new_flags = self.pop();
                self.ip = new_ip;
                self.set_cs(new_cs);
                self.set_flags(new_flags);
                cyc = 32;
            }

            // Shift/Rotate by 1 or CL
            0xD0 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm8(modrm, seg_ov);
                let res = self.shift8(sub, val, 1);
                self.write_rm8(modrm, ea, res);
                cyc = 2;
            }
            0xD1 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm16(modrm, seg_ov);
                let res = self.shift16(sub, val, 1);
                self.write_rm16(modrm, ea, res);
                cyc = 2;
            }
            0xD2 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm8(modrm, seg_ov);
                let cnt = self.cl();
                let res = self.shift8(sub, val, cnt);
                self.write_rm8(modrm, ea, res);
                cyc = 8 + 4 * (cnt as u64);
            }
            0xD3 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm16(modrm, seg_ov);
                let cnt = self.cl();
                let res = self.shift16(sub, val, cnt);
                self.write_rm16(modrm, ea, res);
                cyc = 8 + 4 * (cnt as u64);
            }

            // AAM / AAD / SALC / XLAT
            0xD4 => {
                let base = self.fetch_u8();
                if base == 0 {
                    self.invoke_interrupt(0);
                } else {
                    let al = self.al();
                    self.set_ah(al / base);
                    let rem = al % base;
                    self.set_al(rem);
                    self.set_szp8(rem);
                }
                cyc = 83;
            }
            0xD5 => {
                let base = self.fetch_u8();
                let al = self.al().wrapping_add(self.ah().wrapping_mul(base));
                self.set_al(al);
                self.set_ah(0);
                self.set_szp8(al);
                cyc = 60;
            }
            0xD6 => {
                // Undocumented SALC
                self.set_al(if self.cf { 0xFF } else { 0x00 });
                cyc = 4;
            }
            0xD7 => {
                // XLAT
                let base = self.seg_base[seg_ov.unwrap_or(SEG_DS)];
                let off = self.regs[REG_BX].wrapping_add(self.al() as u16);
                let v = self.read_u8_base(base, off);
                self.set_al(v);
                cyc = 11;
            }

            // x87 FPU escape opcodes (decode ModRM safely so FPU probes succeed)
            0xD8..=0xDF => {
                let modrm = self.fetch_u8();
                if (modrm & 0xC0) != 0xC0 {
                    let (base, off) = self.decode_ea(modrm, seg_ov);
                    // FNSTSW m16 (DD /7) or FNSTCW m16 (D9 /7): return non-zero so probes see no 8087
                    if (op == 0xDD || op == 0xD9) && ((modrm >> 3) & 7) == 7 {
                        self.write_u16_base(base, off, 0xFFFF);
                    }
                } else if op == 0xDF && modrm == 0xE0 {
                    // FNSTSW AX
                    self.set_ax(0xFFFF);
                }
                cyc = 8;
            }

            // LOOPNE / LOOPE / LOOP / JCXZ
            0xE0 => {
                let rel = (self.fetch_u8() as i8) as i16 as u16;
                let cx = self.regs[REG_CX].wrapping_sub(1);
                self.regs[REG_CX] = cx;
                if cx != 0 && !self.zf {
                    self.ip = self.ip.wrapping_add(rel);
                    cyc = 19;
                } else {
                    cyc = 5;
                }
            }
            0xE1 => {
                let rel = (self.fetch_u8() as i8) as i16 as u16;
                let cx = self.regs[REG_CX].wrapping_sub(1);
                self.regs[REG_CX] = cx;
                if cx != 0 && self.zf {
                    self.ip = self.ip.wrapping_add(rel);
                    cyc = 18;
                } else {
                    cyc = 6;
                }
            }
            0xE2 => {
                let rel = (self.fetch_u8() as i8) as i16 as u16;
                let cx = self.regs[REG_CX].wrapping_sub(1);
                self.regs[REG_CX] = cx;
                if cx != 0 {
                    self.ip = self.ip.wrapping_add(rel);
                    cyc = 17;
                } else {
                    cyc = 5;
                }
            }
            0xE3 => {
                let rel = (self.fetch_u8() as i8) as i16 as u16;
                if self.regs[REG_CX] == 0 {
                    self.ip = self.ip.wrapping_add(rel);
                    cyc = 18;
                } else {
                    cyc = 6;
                }
            }

            // Port I/O
            0xE4 => {
                let port = self.fetch_u8() as u16;
                let v = host.port_in8(self, port);
                self.set_al(v);
                cyc = 10;
            }
            0xE5 => {
                let port = self.fetch_u8() as u16;
                let v = host.port_in16(self, port);
                self.set_ax(v);
                cyc = 10;
            }
            0xE6 => {
                let port = self.fetch_u8() as u16;
                let v = self.al();
                host.port_out8(self, port, v);
                cyc = 10;
            }
            0xE7 => {
                let port = self.fetch_u8() as u16;
                let v = self.ax();
                host.port_out16(self, port, v);
                cyc = 10;
            }

            // CALL rel16 / JMP rel16 / JMP far / JMP rel8
            0xE8 => {
                let rel = self.fetch_u16();
                let ret = self.ip;
                self.push(ret);
                self.ip = ret.wrapping_add(rel);
                cyc = 19;
            }
            0xE9 => {
                let rel = self.fetch_u16();
                self.ip = self.ip.wrapping_add(rel);
                cyc = 15;
            }
            0xEA => {
                let new_ip = self.fetch_u16();
                let new_cs = self.fetch_u16();
                self.set_cs(new_cs);
                self.ip = new_ip;
                cyc = 15;
            }
            0xEB => {
                let rel = (self.fetch_u8() as i8) as i16 as u16;
                self.ip = self.ip.wrapping_add(rel);
                cyc = 15;
            }

            // Port I/O via DX
            0xEC => {
                let port = self.regs[REG_DX];
                let v = host.port_in8(self, port);
                self.set_al(v);
                cyc = 8;
            }
            0xED => {
                let port = self.regs[REG_DX];
                let v = host.port_in16(self, port);
                self.set_ax(v);
                cyc = 8;
            }
            0xEE => {
                let port = self.regs[REG_DX];
                let v = self.al();
                host.port_out8(self, port, v);
                cyc = 8;
            }
            0xEF => {
                let port = self.regs[REG_DX];
                let v = self.ax();
                host.port_out16(self, port, v);
                cyc = 8;
            }

            // HLT / CMC / Flag ops
            0xF1 => { cyc = 2; }
            0xF4 => {
                self.halted = true;
                cyc = 2;
            }
            0xF5 => { self.cf = !self.cf; cyc = 2; }
            0xF8 => { self.cf = false; cyc = 2; }
            0xF9 => { self.cf = true; cyc = 2; }
            0xFA => { self.if_ = false; cyc = 2; }
            0xFB => { self.if_ = true; self.inhibit_interrupts = true; cyc = 2; }
            0xFC => { self.df = false; cyc = 2; }
            0xFD => { self.df = true; cyc = 2; }

            // Grp3 r/m8
            0xF6 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm8(modrm, seg_ov);
                match sub {
                    0 | 1 => {
                        let imm = self.fetch_u8();
                        let _ = self.alu8(4, val, imm);
                        cyc = 5;
                    }
                    2 => {
                        self.write_rm8(modrm, ea, !val);
                        cyc = 3;
                    }
                    3 => {
                        let res = self.alu8(5, 0, val);
                        self.cf = val != 0;
                        self.write_rm8(modrm, ea, res);
                        cyc = 3;
                    }
                    4 => {
                        // MUL r/m8
                        let prod = (self.al() as u16) * (val as u16);
                        self.set_ax(prod);
                        let hi = (prod >> 8) != 0;
                        self.cf = hi;
                        self.of = hi;
                        cyc = 70;
                    }
                    5 => {
                        // IMUL r/m8
                        let prod = ((self.al() as i8 as i16) * (val as i8 as i16)) as u16;
                        self.set_ax(prod);
                        let ov = (prod as i16) != ((prod as u8) as i8 as i16);
                        self.cf = ov;
                        self.of = ov;
                        cyc = 80;
                    }
                    6 => {
                        // DIV r/m8
                        if val == 0 {
                            self.invoke_interrupt(0);
                        } else {
                            let num = self.ax();
                            let q = num / (val as u16);
                            let r = num % (val as u16);
                            if q > 0xFF {
                                self.invoke_interrupt(0);
                            } else {
                                self.set_al(q as u8);
                                self.set_ah(r as u8);
                            }
                        }
                        cyc = 80;
                    }
                    7 => {
                        // IDIV r/m8
                        if val == 0 {
                            self.invoke_interrupt(0);
                        } else {
                            let num = self.ax() as i16;
                            let den = val as i8 as i16;
                            let q = num / den;
                            let r = num % den;
                            if !(-128..=127).contains(&q) {
                                self.invoke_interrupt(0);
                            } else {
                                self.set_al(q as i8 as u8);
                                self.set_ah(r as i8 as u8);
                            }
                        }
                        cyc = 101;
                    }
                    _ => unreachable!(),
                }
            }

            // Grp3 r/m16
            0xF7 => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                let (val, ea) = self.read_rm16(modrm, seg_ov);
                match sub {
                    0 | 1 => {
                        let imm = self.fetch_u16();
                        let _ = self.alu16(4, val, imm);
                        cyc = 5;
                    }
                    2 => {
                        self.write_rm16(modrm, ea, !val);
                        cyc = 3;
                    }
                    3 => {
                        let res = self.alu16(5, 0, val);
                        self.cf = val != 0;
                        self.write_rm16(modrm, ea, res);
                        cyc = 3;
                    }
                    4 => {
                        // MUL r/m16
                        let prod = (self.ax() as u32) * (val as u32);
                        self.set_ax(prod as u16);
                        self.set_dx((prod >> 16) as u16);
                        let hi = (prod >> 16) != 0;
                        self.cf = hi;
                        self.of = hi;
                        cyc = 118;
                    }
                    5 => {
                        // IMUL r/m16
                        let prod = ((self.ax() as i16 as i32) * (val as i16 as i32)) as u32;
                        self.set_ax(prod as u16);
                        self.set_dx((prod >> 16) as u16);
                        let ov = (prod as i32) != ((prod as u16) as i16 as i32);
                        self.cf = ov;
                        self.of = ov;
                        cyc = 128;
                    }
                    6 => {
                        // DIV r/m16
                        if val == 0 {
                            self.invoke_interrupt(0);
                        } else {
                            let num = ((self.dx() as u32) << 16) | (self.ax() as u32);
                            let q = num / (val as u32);
                            let r = num % (val as u32);
                            if q > 0xFFFF {
                                self.invoke_interrupt(0);
                            } else {
                                self.set_ax(q as u16);
                                self.set_dx(r as u16);
                            }
                        }
                        cyc = 144;
                    }
                    7 => {
                        // IDIV r/m16
                        if val == 0 {
                            self.invoke_interrupt(0);
                        } else {
                            let num = (((self.dx() as u32) << 16) | (self.ax() as u32)) as i32;
                            let den = val as i16 as i32;
                            let q = num / den;
                            let r = num % den;
                            if !(-32768..=32767).contains(&q) {
                                self.invoke_interrupt(0);
                            } else {
                                self.set_ax(q as i16 as u16);
                                self.set_dx(r as i16 as u16);
                            }
                        }
                        cyc = 165;
                    }
                    _ => unreachable!(),
                }
            }

            // Grp4 r/m8 + Host callback traps (0xFE 0x38/0x39/0x3A)
            0xFE => {
                let modrm = self.fetch_u8();
                match modrm {
                    0x38 => {
                        let int_num = self.fetch_u8();
                        host.on_trap(self, TrapKind::Interrupt(int_num));
                    }
                    0x39 => {
                        let _ = self.fetch_u8();
                        host.on_trap(self, TrapKind::XmsEntry);
                    }
                    0x3A => {
                        let _ = self.fetch_u8();
                        host.on_trap(self, TrapKind::CpmCall5);
                    }
                    _ => {
                        let sub = (modrm >> 3) & 7;
                        let (val, ea) = self.read_rm8(modrm, seg_ov);
                        match sub {
                            0 => {
                                let r = val.wrapping_add(1);
                                self.of = val == 0x7F;
                                self.af = (val & 0x0F) == 0x0F;
                                self.set_szp8(r);
                                self.write_rm8(modrm, ea, r);
                            }
                            1 => {
                                let r = val.wrapping_sub(1);
                                self.of = val == 0x80;
                                self.af = (val & 0x0F) == 0;
                                self.set_szp8(r);
                                self.write_rm8(modrm, ea, r);
                            }
                            _ => {}
                        }
                    }
                }
                cyc = 3;
            }

            // Grp5 r/m16
            0xFF => {
                let modrm = self.fetch_u8();
                let sub = (modrm >> 3) & 7;
                match sub {
                    0 => {
                        let (val, ea) = self.read_rm16(modrm, seg_ov);
                        let r = val.wrapping_add(1);
                        self.of = val == 0x7FFF;
                        self.af = (val & 0x0F) == 0x0F;
                        self.set_szp16(r);
                        self.write_rm16(modrm, ea, r);
                        cyc = 3;
                    }
                    1 => {
                        let (val, ea) = self.read_rm16(modrm, seg_ov);
                        let r = val.wrapping_sub(1);
                        self.of = val == 0x8000;
                        self.af = (val & 0x0F) == 0;
                        self.set_szp16(r);
                        self.write_rm16(modrm, ea, r);
                        cyc = 3;
                    }
                    2 => {
                        // CALL r/m16
                        let (target, _) = self.read_rm16(modrm, seg_ov);
                        let ret = self.ip;
                        self.push(ret);
                        self.ip = target;
                        cyc = 16;
                    }
                    3 => {
                        // CALL m16:16
                        let (base, off) = self.decode_ea(modrm, seg_ov);
                        let new_ip = self.read_u16_base(base, off);
                        let new_cs = self.read_u16_base(base, off.wrapping_add(2));
                        let old_cs = self.segs[SEG_CS];
                        let old_ip = self.ip;
                        self.push(old_cs);
                        self.push(old_ip);
                        self.set_cs(new_cs);
                        self.ip = new_ip;
                        cyc = 37;
                    }
                    4 => {
                        // JMP r/m16
                        let (target, _) = self.read_rm16(modrm, seg_ov);
                        self.ip = target;
                        cyc = 11;
                    }
                    5 => {
                        // JMP m16:16
                        let (base, off) = self.decode_ea(modrm, seg_ov);
                        let new_ip = self.read_u16_base(base, off);
                        let new_cs = self.read_u16_base(base, off.wrapping_add(2));
                        self.set_cs(new_cs);
                        self.ip = new_ip;
                        cyc = 24;
                    }
                    6 | 7 => {
                        // PUSH r/m16
                        let (val, _) = self.read_rm16(modrm, seg_ov);
                        self.push(val);
                        cyc = 16;
                    }
                    _ => unreachable!(),
                }
            }

            // Unimplemented/unused opcodes (e.g., 0x63..0x67, 0x26.. already handled)
            _ => {
                cyc = 2;
            }
        }

        self.cycles = self.cycles.wrapping_add(cyc);

        // Single-step trap (INT 1) if TF was active before this instruction.
        if trap_before && !self.inhibit_interrupts && !self.halted {
            self.invoke_interrupt(1);
        }
    }
}
