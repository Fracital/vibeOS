// Intel-syntax 8086/186/286 real-mode disassembler for instruction tracing (-i).

use crate::cpu::Cpu;

const REG8: [&str; 8] = ["al", "cl", "dl", "bl", "ah", "ch", "dh", "bh"];
const REG16: [&str; 8] = ["ax", "cx", "dx", "bx", "sp", "bp", "si", "di"];
const SREG: [&str; 4] = ["es", "cs", "ss", "ds"];
const ALU_OPS: [&str; 8] = ["add", "or", "adc", "sbb", "and", "sub", "xor", "cmp"];
const SHIFT_OPS: [&str; 8] = ["rol", "ror", "rcl", "rcr", "shl", "shr", "sal", "sar"];
const JCC_OPS: [&str; 16] = [
    "jo", "jno", "jb", "jae", "je", "jne", "jbe", "ja",
    "js", "jns", "jp", "jnp", "jl", "jge", "jle", "jg",
];
const RM_BASE: [&str; 8] = [
    "bx+si", "bx+di", "bp+si", "bp+di", "si", "di", "bp", "bx",
];

pub struct DisasmResult {
    pub text: String,
    pub len: u16,
}

struct Reader<'a> {
    cpu: &'a Cpu,
    seg_base: u32,
    ip: u16,
    len: u16,
}

impl<'a> Reader<'a> {
    fn new(cpu: &'a Cpu, seg: u16, ip: u16) -> Self {
        Self { cpu, seg_base: (seg as u32) << 4, ip, len: 0 }
    }

    fn u8(&mut self) -> u8 {
        let b = self.cpu.read_u8_base(self.seg_base, self.ip);
        self.ip = self.ip.wrapping_add(1);
        self.len = self.len.wrapping_add(1);
        b
    }

    fn u16(&mut self) -> u16 {
        let lo = self.u8() as u16;
        let hi = self.u8() as u16;
        lo | (hi << 8)
    }
}

fn fmt_rm(r: &mut Reader<'_>, modrm: u8, word: bool, seg_prefix: Option<&str>, size_hint: bool) -> String {
    let md = modrm >> 6;
    let rm = (modrm & 7) as usize;
    if md == 3 {
        return if word { REG16[rm] } else { REG8[rm] }.to_string();
    }
    let ptr = if size_hint {
        if word { "word ptr " } else { "byte ptr " }
    } else {
        ""
    };
    let seg = seg_prefix.map(|s| format!("{s}:")).unwrap_or_default();
    if md == 0 && rm == 6 {
        let disp = r.u16();
        return format!("{ptr}{seg}[{disp:04x}h]");
    }
    let base = RM_BASE[rm];
    match md {
        0 => format!("{ptr}{seg}[{base}]"),
        1 => {
            let d = r.u8() as i8;
            if d >= 0 {
                format!("{ptr}{seg}[{base}+{d:02x}h]")
            } else {
                format!("{ptr}{seg}[{base}-{:02x}h]", -(d as i16))
            }
        }
        2 => {
            let d = r.u16();
            format!("{ptr}{seg}[{base}+{d:04x}h]")
        }
        _ => unreachable!(),
    }
}

pub fn disassemble_at(cpu: &Cpu, seg: u16, ip: u16) -> DisasmResult {
    let mut r = Reader::new(cpu, seg, ip);
    let mut seg_prefix: Option<&str> = None;
    let mut rep_prefix: Option<&str> = None;
    let mut lock = false;

    let op = loop {
        if r.len >= 6 {
            return DisasmResult { text: "???".into(), len: r.len };
        }
        let b = r.u8();
        match b {
            0x26 => seg_prefix = Some("es"),
            0x2E => seg_prefix = Some("cs"),
            0x36 => seg_prefix = Some("ss"),
            0x3E => seg_prefix = Some("ds"),
            0xF0 => lock = true,
            0xF2 => rep_prefix = Some("repne "),
            0xF3 => rep_prefix = Some("rep "),
            _ => break b,
        }
    };

    let body = match op {
        0x00 | 0x08 | 0x10 | 0x18 | 0x20 | 0x28 | 0x30 | 0x38 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, false);
            format!("{} {rm}, {}", ALU_OPS[((op >> 3) & 7) as usize], REG8[((m >> 3) & 7) as usize])
        }
        0x01 | 0x09 | 0x11 | 0x19 | 0x21 | 0x29 | 0x31 | 0x39 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("{} {rm}, {}", ALU_OPS[((op >> 3) & 7) as usize], REG16[((m >> 3) & 7) as usize])
        }
        0x02 | 0x0A | 0x12 | 0x1A | 0x22 | 0x2A | 0x32 | 0x3A => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, false);
            format!("{} {}, {rm}", ALU_OPS[((op >> 3) & 7) as usize], REG8[((m >> 3) & 7) as usize])
        }
        0x03 | 0x0B | 0x13 | 0x1B | 0x23 | 0x2B | 0x33 | 0x3B => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("{} {}, {rm}", ALU_OPS[((op >> 3) & 7) as usize], REG16[((m >> 3) & 7) as usize])
        }
        0x04 | 0x0C | 0x14 | 0x1C | 0x24 | 0x2C | 0x34 | 0x3C => {
            let imm = r.u8();
            format!("{} al, {imm:02x}h", ALU_OPS[((op >> 3) & 7) as usize])
        }
        0x05 | 0x0D | 0x15 | 0x1D | 0x25 | 0x2D | 0x35 | 0x3D => {
            let imm = r.u16();
            format!("{} ax, {imm:04x}h", ALU_OPS[((op >> 3) & 7) as usize])
        }
        0x06 => "push es".into(),
        0x07 => "pop es".into(),
        0x0E => "push cs".into(),
        0x16 => "push ss".into(),
        0x17 => "pop ss".into(),
        0x1E => "push ds".into(),
        0x1F => "pop ds".into(),
        0x27 => "daa".into(),
        0x2F => "das".into(),
        0x37 => "aaa".into(),
        0x3F => "aas".into(),
        0x40..=0x47 => format!("inc {}", REG16[(op & 7) as usize]),
        0x48..=0x4F => format!("dec {}", REG16[(op & 7) as usize]),
        0x50..=0x57 => format!("push {}", REG16[(op & 7) as usize]),
        0x58..=0x5F => format!("pop {}", REG16[(op & 7) as usize]),
        0x60 => "pusha".into(),
        0x61 => "popa".into(),
        0x62 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("bound {}, {rm}", REG16[((m >> 3) & 7) as usize])
        }
        0x68 => format!("push {:04x}h", r.u16()),
        0x69 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            let imm = r.u16();
            format!("imul {}, {rm}, {imm:04x}h", REG16[((m >> 3) & 7) as usize])
        }
        0x6A => format!("push {:02x}h", r.u8()),
        0x6B => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            let imm = r.u8();
            format!("imul {}, {rm}, {imm:02x}h", REG16[((m >> 3) & 7) as usize])
        }
        0x6C => "insb".into(),
        0x6D => "insw".into(),
        0x6E => "outsb".into(),
        0x6F => "outsw".into(),
        0x70..=0x7F => {
            let rel = (r.u8() as i8) as i16 as u16;
            let dst = r.ip.wrapping_add(rel);
            format!("{} {dst:04x}h", JCC_OPS[(op & 0xF) as usize])
        }
        0x80 | 0x82 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
            let imm = r.u8();
            format!("{} {rm}, {imm:02x}h", ALU_OPS[((m >> 3) & 7) as usize])
        }
        0x81 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            let imm = r.u16();
            format!("{} {rm}, {imm:04x}h", ALU_OPS[((m >> 3) & 7) as usize])
        }
        0x83 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            let imm = (r.u8() as i8) as i16 as u16;
            format!("{} {rm}, {imm:04x}h", ALU_OPS[((m >> 3) & 7) as usize])
        }
        0x84 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, false);
            format!("test {rm}, {}", REG8[((m >> 3) & 7) as usize])
        }
        0x85 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("test {rm}, {}", REG16[((m >> 3) & 7) as usize])
        }
        0x86 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, false);
            format!("xchg {}, {rm}", REG8[((m >> 3) & 7) as usize])
        }
        0x87 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("xchg {}, {rm}", REG16[((m >> 3) & 7) as usize])
        }
        0x88 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, false);
            format!("mov {rm}, {}", REG8[((m >> 3) & 7) as usize])
        }
        0x89 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("mov {rm}, {}", REG16[((m >> 3) & 7) as usize])
        }
        0x8A => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, false);
            format!("mov {}, {rm}", REG8[((m >> 3) & 7) as usize])
        }
        0x8B => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("mov {}, {rm}", REG16[((m >> 3) & 7) as usize])
        }
        0x8C => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("mov {rm}, {}", SREG[((m >> 3) & 3) as usize])
        }
        0x8D => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("lea {}, {rm}", REG16[((m >> 3) & 7) as usize])
        }
        0x8E => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("mov {}, {rm}", SREG[((m >> 3) & 3) as usize])
        }
        0x8F => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            format!("pop {rm}")
        }
        0x90 => "nop".into(),
        0x91..=0x97 => format!("xchg ax, {}", REG16[(op & 7) as usize]),
        0x98 => "cbw".into(),
        0x99 => "cwd".into(),
        0x9A => {
            let off = r.u16();
            let sg = r.u16();
            format!("call {sg:04x}h:{off:04x}h")
        }
        0x9B => "wait".into(),
        0x9C => "pushf".into(),
        0x9D => "popf".into(),
        0x9E => "sahf".into(),
        0x9F => "lahf".into(),
        0xA0 => format!("mov al, [{} {:04x}h]", seg_prefix.unwrap_or("ds"), r.u16()).replace(" ", ""),
        0xA1 => format!("mov ax, [{} {:04x}h]", seg_prefix.unwrap_or("ds"), r.u16()).replace(" ", ""),
        0xA2 => format!("mov [{}:{:04x}h], al", seg_prefix.unwrap_or("ds"), r.u16()),
        0xA3 => format!("mov [{}:{:04x}h], ax", seg_prefix.unwrap_or("ds"), r.u16()),
        0xA4 => "movsb".into(),
        0xA5 => "movsw".into(),
        0xA6 => "cmpsb".into(),
        0xA7 => "cmpsw".into(),
        0xA8 => format!("test al, {:02x}h", r.u8()),
        0xA9 => format!("test ax, {:04x}h", r.u16()),
        0xAA => "stosb".into(),
        0xAB => "stosw".into(),
        0xAC => "lodsb".into(),
        0xAD => "lodsw".into(),
        0xAE => "scasb".into(),
        0xAF => "scasw".into(),
        0xB0..=0xB7 => format!("mov {}, {:02x}h", REG8[(op & 7) as usize], r.u8()),
        0xB8..=0xBF => format!("mov {}, {:04x}h", REG16[(op & 7) as usize], r.u16()),
        0xC0 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
            let cnt = r.u8();
            format!("{} {rm}, {cnt:02x}h", SHIFT_OPS[((m >> 3) & 7) as usize])
        }
        0xC1 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            let cnt = r.u8();
            format!("{} {rm}, {cnt:02x}h", SHIFT_OPS[((m >> 3) & 7) as usize])
        }
        0xC2 => format!("ret {:04x}h", r.u16()),
        0xC3 => "ret".into(),
        0xC4 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("les {}, {rm}", REG16[((m >> 3) & 7) as usize])
        }
        0xC5 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, false);
            format!("lds {}, {rm}", REG16[((m >> 3) & 7) as usize])
        }
        0xC6 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
            format!("mov {rm}, {:02x}h", r.u8())
        }
        0xC7 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            format!("mov {rm}, {:04x}h", r.u16())
        }
        0xC8 => {
            let alloc = r.u16();
            let level = r.u8();
            format!("enter {alloc:04x}h, {level:02x}h")
        }
        0xC9 => "leave".into(),
        0xCA => format!("retf {:04x}h", r.u16()),
        0xCB => "retf".into(),
        0xCC => "int 3".into(),
        0xCD => format!("int {:02x}h", r.u8()),
        0xCE => "into".into(),
        0xCF => "iret".into(),
        0xD0 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
            format!("{} {rm}, 1", SHIFT_OPS[((m >> 3) & 7) as usize])
        }
        0xD1 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            format!("{} {rm}, 1", SHIFT_OPS[((m >> 3) & 7) as usize])
        }
        0xD2 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
            format!("{} {rm}, cl", SHIFT_OPS[((m >> 3) & 7) as usize])
        }
        0xD3 => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            format!("{} {rm}, cl", SHIFT_OPS[((m >> 3) & 7) as usize])
        }
        0xD4 => format!("aam {:02x}h", r.u8()),
        0xD5 => format!("aad {:02x}h", r.u8()),
        0xD6 => "salc".into(),
        0xD7 => "xlat".into(),
        0xE0 => format!("loopne {:04x}h", r.ip.wrapping_add((r.u8() as i8) as i16 as u16).wrapping_add(1)),
        0xE1 => format!("loope {:04x}h", r.ip.wrapping_add((r.u8() as i8) as i16 as u16).wrapping_add(1)),
        0xE2 => format!("loop {:04x}h", r.ip.wrapping_add((r.u8() as i8) as i16 as u16).wrapping_add(1)),
        0xE3 => format!("jcxz {:04x}h", r.ip.wrapping_add((r.u8() as i8) as i16 as u16).wrapping_add(1)),
        0xE4 => format!("in al, {:02x}h", r.u8()),
        0xE5 => format!("in ax, {:02x}h", r.u8()),
        0xE6 => format!("out {:02x}h, al", r.u8()),
        0xE7 => format!("out {:02x}h, ax", r.u8()),
        0xE8 => {
            let rel = r.u16();
            format!("call {:04x}h", r.ip.wrapping_add(rel))
        }
        0xE9 => {
            let rel = r.u16();
            format!("jmp {:04x}h", r.ip.wrapping_add(rel))
        }
        0xEA => {
            let off = r.u16();
            let sg = r.u16();
            format!("jmp {sg:04x}h:{off:04x}h")
        }
        0xEB => {
            let rel = (r.u8() as i8) as i16 as u16;
            format!("jmp {:04x}h", r.ip.wrapping_add(rel))
        }
        0xEC => "in al, dx".into(),
        0xED => "in ax, dx".into(),
        0xEE => "out dx, al".into(),
        0xEF => "out dx, ax".into(),
        0xF4 => "hlt".into(),
        0xF5 => "cmc".into(),
        0xF6 => {
            let m = r.u8();
            let sub = (m >> 3) & 7;
            let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
            match sub {
                0 | 1 => format!("test {rm}, {:02x}h", r.u8()),
                2 => format!("not {rm}"),
                3 => format!("neg {rm}"),
                4 => format!("mul {rm}"),
                5 => format!("imul {rm}"),
                6 => format!("div {rm}"),
                7 => format!("idiv {rm}"),
                _ => unreachable!(),
            }
        }
        0xF7 => {
            let m = r.u8();
            let sub = (m >> 3) & 7;
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            match sub {
                0 | 1 => format!("test {rm}, {:04x}h", r.u16()),
                2 => format!("not {rm}"),
                3 => format!("neg {rm}"),
                4 => format!("mul {rm}"),
                5 => format!("imul {rm}"),
                6 => format!("div {rm}"),
                7 => format!("idiv {rm}"),
                _ => unreachable!(),
            }
        }
        0xF8 => "clc".into(),
        0xF9 => "stc".into(),
        0xFA => "cli".into(),
        0xFB => "sti".into(),
        0xFC => "cld".into(),
        0xFD => "std".into(),
        0xFE => {
            let m = r.u8();
            match m {
                0x38 => format!("vdm_int {:02x}h", r.u8()),
                0x39 => { let _ = r.u8(); "vdm_xms".into() }
                0x3A => { let _ = r.u8(); "vdm_cpm5".into() }
                _ => {
                    let rm = fmt_rm(&mut r, m, false, seg_prefix, true);
                    match (m >> 3) & 7 {
                        0 => format!("inc {rm}"),
                        1 => format!("dec {rm}"),
                        _ => format!("db 0feh, {m:02x}h"),
                    }
                }
            }
        }
        0xFF => {
            let m = r.u8();
            let rm = fmt_rm(&mut r, m, true, seg_prefix, true);
            match (m >> 3) & 7 {
                0 => format!("inc {rm}"),
                1 => format!("dec {rm}"),
                2 => format!("call {rm}"),
                3 => format!("call far {rm}"),
                4 => format!("jmp {rm}"),
                5 => format!("jmp far {rm}"),
                6 => format!("push {rm}"),
                _ => format!("db 0ffh, {m:02x}h"),
            }
        }
        _ => format!("db {op:02x}h"),
    };

    let mut text = String::new();
    if lock { text.push_str("lock "); }
    if let Some(rp) = rep_prefix { text.push_str(rp); }
    text.push_str(&body);
    DisasmResult { text, len: r.len }
}

pub fn format_trace_line(cpu: &Cpu) -> String {
    let d = disassemble_at(cpu, cpu.cs(), cpu.ip);
    format!(
        "{:04X}:{:04X} {:<26} AX={:04X} BX={:04X} CX={:04X} DX={:04X} SI={:04X} DI={:04X} BP={:04X} SP={:04X} DS={:04X} ES={:04X} SS={:04X} FL={:04X}",
        cpu.cs(), cpu.ip, d.text,
        cpu.ax(), cpu.bx(), cpu.cx(), cpu.dx(),
        cpu.si(), cpu.di(), cpu.bp(), cpu.sp(),
        cpu.ds(), cpu.es(), cpu.ss(), cpu.get_flags()
    )
}
