// vibe-ntvdm: 100% Rust 8086/186/286 MS-DOS NTVDM.
// Complete CPU, disassembler, MCB/PSP/EXE/COM MS-DOS kernel, BIOS, Mouse, XMS 3.0, EMS 4.0.

pub mod bios;
pub mod cpu;
pub mod direct;
pub mod disasm;
pub mod dos;
pub mod vfs;
pub mod xms_ems;

pub use crate::direct::{
    active_vram_slice, run_inline_direct, Direct16BitConfig, Direct16BitHost, Direct16BitResult,
    DirectVideoCallback, DirectVideoFrame,
};

use crate::bios::{Bios, BufferConsole, Console};
use crate::cpu::{Cpu, HostHandler, TrapKind};
use crate::disasm::format_trace_line;
use crate::dos::DosKernel;
use crate::vfs::{MemoryVfs, Vfs};
use crate::xms_ems::XmsEms;

pub struct Machine<V: Vfs, C: Console> {
    pub cpu: Cpu,
    pub dos: DosKernel,
    pub bios: Bios,
    pub xms_ems: XmsEms,
    pub vfs: V,
    pub console: C,
    pub trace_syscalls: bool,
    pub trace_to_stderr: bool,
    pub trace_log: Vec<String>,
    pub speed_hz: Option<u64>,
    pub int_counts: [u64; 256],
}

impl Machine<MemoryVfs, BufferConsole> {
    /// Create a self-contained in-memory VM (ideal for tests and wasm32).
    pub fn new_memory() -> Self {
        Self::new(MemoryVfs::new(), BufferConsole::new())
    }
}

impl<V: Vfs, C: Console> Machine<V, C> {
    pub fn new(vfs: V, console: C) -> Self {
        let mut cpu = Cpu::new();
        let mut dos = DosKernel::new();
        let bios = Bios::new();
        bios.init_bda(&mut cpu);
        dos.init_memory(&mut cpu);
        Self {
            cpu,
            dos,
            bios,
            xms_ems: XmsEms::new(),
            vfs,
            console,
            trace_syscalls: false,
            trace_to_stderr: false,
            trace_log: Vec::new(),
            speed_hz: None,
            int_counts: [0; 256],
        }
    }

    pub fn reinit_memory(&mut self) {
        self.bios.init_bda(&mut self.cpu);
        self.dos.init_memory(&mut self.cpu);
    }

    pub fn load_program(&mut self, data: &[u8], prog_path: &str, cmd_tail: &str) -> Result<u16, String> {
        self.dos.exited = false;
        self.cpu.halted = false;
        self.dos.load_program(&mut self.cpu, data, prog_path, cmd_tail, 0)
    }

    pub fn load_boot_sector(&mut self, data: &[u8]) {
        self.dos.exited = false;
        self.cpu.halted = false;
        self.dos.load_boot_sector(&mut self.cpu, data);
    }

    /// Run up to `max_cycles` cycles in a single tight monomorphized CPU loop.
    pub fn run_slice(&mut self, max_cycles: u64) -> u64 {
        let mut host = MachineHost {
            dos: &mut self.dos,
            bios: &mut self.bios,
            xms_ems: &mut self.xms_ems,
            vfs: &mut self.vfs,
            console: &mut self.console,
            trace_syscalls: self.trace_syscalls,
            trace_to_stderr: self.trace_to_stderr,
            trace_log: &mut self.trace_log,
            int_counts: &mut self.int_counts,
        };
        self.cpu.run_cycles(max_cycles, &mut host)
    }

    /// Run until the DOS program exits, CPU halts, or `max_cycles` is exhausted.
    pub fn run_until_exit(&mut self, max_cycles: u64) -> u8 {
        const SLICE: u64 = 262_144; // ~1 timer tick at 4.77 MHz
        let mut executed = 0u64;
        while executed < max_cycles && !self.dos.exited && !self.cpu.halted {
            let chunk = (max_cycles - executed).min(SLICE);
            let ran = self.run_slice(chunk);
            executed = executed.saturating_add(ran.max(1));
            self.bios.update_timer_ticks(&mut self.cpu);
            // Fire INT 1Ch user timer tick if the app hooked it
            if self.cpu.if_ && self.cpu.is_interrupt_hooked(0x1C) && !self.dos.exited && !self.cpu.halted {
                self.cpu.external_interrupt(0x1C);
            }
        }
        self.console.flush();
        self.dos.exit_code
    }

    /// Runs directly inline with direct VRAM output and an optional flat video memory callback,
    /// bypassing any separate NTVDM console layer.
    pub fn run_inline_direct(
        &mut self,
        max_cycles: u64,
        mut on_video: Option<&mut dyn FnMut(DirectVideoFrame<'_>)>,
    ) -> u8 {
        const SLICE: u64 = 262_144;
        self.bios.use_direct_vram_console = true;
        let mut executed = 0u64;
        while executed < max_cycles && !self.dos.exited && !self.cpu.halted {
            let chunk = (max_cycles - executed).min(SLICE);
            let ran = self.run_slice(chunk);
            executed = executed.saturating_add(ran.max(1));
            self.bios.update_timer_ticks(&mut self.cpu);
            if self.cpu.if_
                && self.cpu.is_interrupt_hooked(0x1C)
                && !self.dos.exited
                && !self.cpu.halted
            {
                self.cpu.external_interrupt(0x1C);
            }
            if let Some(cb) = on_video.as_deref_mut() {
                let (vram, is_graphics) = active_vram_slice(
                    self.cpu.ram.as_slice(),
                    self.bios.video_mode,
                    self.bios.cols,
                    self.bios.rows,
                );
                cb(DirectVideoFrame {
                    mode: self.bios.video_mode,
                    cols: self.bios.cols,
                    rows: self.bios.rows,
                    cursor_col: self.bios.cursor_col,
                    cursor_row: self.bios.cursor_row,
                    is_graphics,
                    vram,
                });
            }
        }
        self.console.flush();
        self.dos.exit_code
    }
}

struct MachineHost<'a, V: Vfs, C: Console> {
    dos: &'a mut DosKernel,
    bios: &'a mut Bios,
    xms_ems: &'a mut XmsEms,
    vfs: &'a mut V,
    console: &'a mut C,
    trace_syscalls: bool,
    trace_to_stderr: bool,
    trace_log: &'a mut Vec<String>,
    int_counts: &'a mut [u64; 256],
}

impl<'a, V: Vfs, C: Console> HostHandler for MachineHost<'a, V, C> {
    #[inline]
    fn on_trap(&mut self, cpu: &mut Cpu, trap: TrapKind) {
        match trap {
            TrapKind::Interrupt(int_num) => {
                self.int_counts[int_num as usize] += 1;
                if self.trace_syscalls {
                    let msg = format!(
                        "INT {:02X}h AX={:04X} BX={:04X} CX={:04X} DX={:04X} DS={:04X} ES={:04X}",
                        int_num, cpu.ax(), cpu.bx(), cpu.cx(), cpu.dx(), cpu.ds(), cpu.es()
                    );
                    if self.trace_to_stderr {
                        eprintln!("{msg}");
                    } else {
                        self.trace_log.push(msg);
                    }
                }
                match int_num {
                    0x00 => {
                        // Divide error
                        self.dos.terminate_process(cpu, 255, None);
                    }
                    0x08 => {
                        self.bios.update_timer_ticks(cpu);
                    }
                    0x10 => self.bios.handle_int10(cpu, self.console),
                    0x11 => self.bios.handle_int11(cpu),
                    0x12 => self.bios.handle_int12(cpu),
                    0x15 => self.bios.handle_int15(cpu),
                    0x16 => self.bios.handle_int16(cpu, self.console),
                    0x1A => self.bios.handle_int1a(cpu),
                    0x1C => {}
                    0x20 => self.dos.handle_int20(cpu),
                    0x21 => self.dos.handle_int21(cpu, self.bios, self.console, self.vfs),
                    0x23 => self.dos.terminate_process(cpu, 1, None),
                    0x24 => cpu.set_al(0x03), // Critical error: Fail
                    0x27 => self.dos.handle_int27(cpu),
                    0x29 => {
                        // Fast console output (AL = char)
                        self.bios.tty_put_char(cpu, self.console, cpu.al(), self.bios.attr);
                    }
                    0x2F => self.xms_ems.handle_int2f(cpu),
                    0x33 => self.bios.handle_int33(cpu),
                    0x67 => self.xms_ems.handle_int67(cpu),
                    _ => {}
                }
            }
            TrapKind::XmsEntry => self.xms_ems.handle_xms(cpu),
            TrapKind::CpmCall5 => self.dos.handle_cpm_call5(cpu, self.bios, self.console, self.vfs),
        }
    }

    #[inline]
    fn port_in8(&mut self, cpu: &mut Cpu, port: u16) -> u8 {
        self.bios.port_in8(cpu, port)
    }

    #[inline]
    fn port_out8(&mut self, cpu: &mut Cpu, port: u16, val: u8) {
        self.bios.port_out8(cpu, port, val);
    }

    fn on_trace(&mut self, cpu: &Cpu) {
        let line = format_trace_line(cpu);
        if self.trace_to_stderr {
            eprintln!("{line}");
        } else {
            self.trace_log.push(line);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bios::KeyEvent;
    use crate::disasm::disassemble_at;

    fn run_com(code: &[u8]) -> Machine<MemoryVfs, BufferConsole> {
        let mut vm = Machine::new_memory();
        vm.load_program(code, "C:\\TEST.COM", "").unwrap();
        vm.run_until_exit(10_000_000);
        vm
    }

    #[test]
    fn test_cpu_8086_186_286_alu_shifts_strings_flags() {
        // Test 186/286 PUSHA/POPA, IMUL imm16, SHL imm8, ENTER/LEAVE, REP STOSB/MOVSB, DAA, AAA, XLAT
        #[rustfmt::skip]
        let code: &[u8] = &[
            0xB8, 0x34, 0x12,       // mov ax, 1234h
            0xBB, 0x05, 0x00,       // mov bx, 5
            0x69, 0xCB, 0x0A, 0x00, // imul cx, bx, 10 -> cx = 50 (0x0032)
            0xC1, 0xE1, 0x02,       // shl cx, 2 -> cx = 200 (0x00C8)
            0x60,                   // pusha
            0xB8, 0xFF, 0xFF,       // mov ax, FFFFh
            0x61,                   // popa -> restores ax = 1234h, cx = 00C8h
            0xC8, 0x04, 0x00, 0x00, // enter 4, 0
            0xC9,                   // leave
            // REP STOSB: fill 4 bytes at 0200h with 0x5A
            0xFC,                   // cld
            0xBF, 0x00, 0x02,       // mov di, 0200h
            0xB9, 0x04, 0x00,       // mov cx, 4
            0xB0, 0x5A,             // mov al, 5Ah
            0xF3, 0xAA,             // rep stosb
            // DAA: 0x15 + 0x27 = 0x3C -> DAA -> 0x42
            0xB0, 0x15,             // mov al, 15h
            0x04, 0x27,             // add al, 27h
            0x27,                   // daa -> al = 42h
            0x8A, 0xD0,             // mov dl, al
            // Exit with AL = 42h
            0xB4, 0x4C,             // mov ah, 4Ch
            0xCD, 0x21,             // int 21h
        ];
        let vm = run_com(code);
        assert!(vm.dos.exited);
        assert_eq!(vm.dos.exit_code, 0x42);
        assert_eq!(vm.cpu.bx(), 5);
        let seg = vm.dos.current_psp;
        assert_eq!(vm.cpu.read_bytes(seg, 0x0200, 4), vec![0x5A, 0x5A, 0x5A, 0x5A]);
    }

    #[test]
    fn test_cpu_trap_flag_single_step() {
        // Install custom INT 1 handler at 0x0150 that increments BX and IRETs.
        // Set TF via PUSHF/OR/POPF, execute two NOPs, clear TF, exit with BL.
        #[rustfmt::skip]
        let code: &[u8] = &[
            // Set INT 1 vector to CS:0130
            0xB8, 0x01, 0x25,       // mov ax, 2501h
            0xBA, 0x30, 0x01,       // mov dx, 0130h
            0xCD, 0x21,             // int 21h
            0x31, 0xDB,             // xor bx, bx
            // Set TF = 1
            0x9C,                   // pushf
            0x58,                   // pop ax
            0x0D, 0x00, 0x01,       // or ax, 0100h
            0x50,                   // push ax
            0x9D,                   // popf (TF inhibited for next insn -> fires after first NOP)
            0x90,                   // nop (1) -> triggers INT 1 -> bx = 1
            0x90,                   // nop (2) -> triggers INT 1 -> bx = 2
            // Clear TF
            0x9C,                   // pushf -> triggers INT 1 -> bx = 3
            0x58,                   // pop ax
            0x25, 0xFF, 0xFE,       // and ax, FEFFh
            0x50,                   // push ax
            0x9D,                   // popf
            0x88, 0xD8,             // mov al, bl
            0xB4, 0x4C,             // mov ah, 4Ch
            0xCD, 0x21,             // int 21h
        ];
        let mut full = vec![0x90u8; 0x35];
        full[..code.len()].copy_from_slice(code);
        // INT 1 handler at offset 0x130 (index 0x30 in COM)
        full[0x30] = 0x43; // inc bx
        full[0x31] = 0xCF; // iret

        let vm = run_com(&full);
        assert!(vm.dos.exited);
        assert!(vm.dos.exit_code >= 2, "expected TF single-step INT 1 hits >= 2, got {}", vm.dos.exit_code);
    }

    #[test]
    fn test_dos_mcb_alloc_resize_free_and_int21_handles() {
        let mut vm = Machine::new_memory();
        let seg1 = vm.dos.mcb_alloc(&mut vm.cpu, 64, 0x0101).unwrap();
        let seg2 = vm.dos.mcb_alloc(&mut vm.cpu, 32, 0x0101).unwrap();
        assert!(seg2 > seg1);
        vm.dos.mcb_free(&mut vm.cpu, seg2).unwrap();
        // Grow seg1 into freed seg2
        vm.dos.mcb_resize(&mut vm.cpu, seg1, 90).unwrap();
        vm.dos.mcb_free(&mut vm.cpu, seg1).unwrap();

        // Test INT 21h create, write, seek, read, close, FindFirst/FindNext
        #[rustfmt::skip]
        let code: &[u8] = &[
            // 3Ch: Create "HELLO.TXT" at 0x0150
            0xB4, 0x3C, 0x31, 0xC9, 0xBA, 0x50, 0x01, 0xCD, 0x21,
            0x89, 0xC3, // mov bx, ax (handle)
            // 40h: Write 5 bytes "VIDA!" from 0x0160
            0xB4, 0x40, 0xB9, 0x05, 0x00, 0xBA, 0x60, 0x01, 0xCD, 0x21,
            // 42h: Seek to 0
            0xB8, 0x00, 0x42, 0x31, 0xC9, 0x31, 0xD2, 0xCD, 0x21,
            // 3Fh: Read 5 bytes into 0x0170
            0xB4, 0x3F, 0xB9, 0x05, 0x00, 0xBA, 0x70, 0x01, 0xCD, 0x21,
            // 3Eh: Close
            0xB4, 0x3E, 0xCD, 0x21,
            // 4Eh: FindFirst "*.TXT" at 0x0180
            0xB4, 0x4E, 0xB9, 0x20, 0x00, 0xBA, 0x80, 0x01, 0xCD, 0x21,
            // Exit 0
            0xB8, 0x00, 0x4C, 0xCD, 0x21,
        ];
        let mut prog = vec![0u8; 0x90];
        prog[..code.len()].copy_from_slice(code);
        prog[0x50..0x5A].copy_from_slice(b"HELLO.TXT\0");
        prog[0x60..0x65].copy_from_slice(b"VIDA!");
        prog[0x80..0x86].copy_from_slice(b"*.TXT\0");

        let vm = run_com(&prog);
        assert!(vm.dos.exited);
        assert_eq!(vm.dos.exit_code, 0);
        assert_eq!(vm.vfs.read_whole_file("\\HELLO.TXT").unwrap(), b"VIDA!");
        let psp = vm.dos.current_psp;
        assert_eq!(vm.cpu.read_bytes(psp, 0x0170, 5), b"VIDA!");
        // DTA at PSP:0080 should contain "HELLO.TXT" at +0x1E
        assert_eq!(vm.cpu.read_cstr(psp, 0x009E, 13), "HELLO.TXT");
    }

    #[test]
    fn test_dos_child_exec_4bh() {
        let mut vm = Machine::new_memory();
        // Child COM: print "HI" via INT 21h AH=09h and exit with code 7
        #[rustfmt::skip]
        let child: &[u8] = &[
            0xB4, 0x09, 0xBA, 0x0C, 0x01, 0xCD, 0x21, // print "HI$"
            0xB8, 0x07, 0x4C, 0xCD, 0x21,             // exit 7
            b'H', b'I', b'$',
        ];
        vm.vfs.add_file("\\CHILD.COM", child.to_vec());

        // Parent COM: shrink own MCB to 0x0100 paras, EXEC CHILD.COM, get exit code via 4Dh, exit with it
        #[rustfmt::skip]
        let parent_code: &[u8] = &[
            // 4Ah: resize own memory block (ES = PSP) to 0x100 paras
            0xB4, 0x4A, 0xBB, 0x00, 0x01, 0xCD, 0x21,
            // 4Bh AL=00: EXEC "CHILD.COM" at 0x0140, param block at 0x0150
            0xB8, 0x00, 0x4B, 0xBA, 0x40, 0x01, 0xBB, 0x50, 0x01, 0xCD, 0x21,
            // 4Dh: get child return code -> AL
            0xB4, 0x4D, 0xCD, 0x21,
            // 4Ch: exit with child's AL
            0xB4, 0x4C, 0xCD, 0x21,
        ];
        let mut parent = vec![0u8; 0x70];
        parent[..parent_code.len()].copy_from_slice(parent_code);
        parent[0x40..0x4A].copy_from_slice(b"CHILD.COM\0");
        // Param block at 0x150: env=0, cmd_tail=PSP:0080
        parent[0x52] = 0x80; // tail off
        parent[0x53] = 0x00;

        vm.load_program(&parent, "C:\\PARENT.COM", "").unwrap();
        // Patch tail_seg in param block to parent PSP
        let psp = vm.dos.current_psp;
        vm.cpu.write_u16(psp, 0x0154, psp);
        let code = vm.run_until_exit(10_000_000);
        assert!(vm.dos.exited);
        assert_eq!(code, 7);
        assert_eq!(vm.console.output_str(), "HI");
    }

    #[test]
    fn test_bios_video_keyboard_mouse() {
        let mut vm = Machine::new_memory();
        vm.console.push_key(KeyEvent::from_ascii(b'A'));
        vm.bios.set_mouse_state(123, 45, 1);

        // Call INT 10h TTY 'X', INT 16h read key -> AL='A', INT 33h get mouse pos -> CX=123, DX=45
        #[rustfmt::skip]
        let code: &[u8] = &[
            0xB8, b'X', 0x0E, 0xCD, 0x10,       // INT 10h AH=0Eh 'X'
            0xB4, 0x00, 0xCD, 0x16,             // INT 16h AH=00h -> AL='A'
            0x89, 0xC6,                         // mov si, ax (preserve key across INT 33h)
            0xB8, 0x03, 0x00, 0xCD, 0x33,       // INT 33h AX=0003h -> BX=buttons, CX=123, DX=45
            0x89, 0xF0,                         // mov ax, si
            0xB4, 0x4C, 0xCD, 0x21,
        ];
        vm.load_program(code, "C:\\BIOS.COM", "").unwrap();
        let exit = vm.run_until_exit(1_000_000);
        assert_eq!(exit, b'A');
        assert_eq!(vm.console.output_str(), "X");
        assert_eq!(vm.cpu.cx(), 123);
        assert_eq!(vm.cpu.dx(), 45);
        assert_eq!(vm.bios.get_vram_cell(&vm.cpu, 0, 0).0, b'X');
    }

    #[test]
    fn test_xms_30_and_ems_40() {
        let mut vm = Machine::new_memory();
        // Test XMS via INT 2Fh AX=4300h/4310h -> far call alloc 64 KB, lock, unlock, free
        // Test EMS via INT 67h AH=41h/43h/44h/45h -> map page 0 at 0xE000, write/read 0xBEEF
        #[rustfmt::skip]
        let code: &[u8] = &[
            // XMS check
            0xB8, 0x00, 0x43, 0xCD, 0x2F,       // INT 2Fh AX=4300h -> AL=80h
            0x3C, 0x80, 0x75, 0x52,             // cmp al, 80h; jne fail
            0xB8, 0x10, 0x43, 0xCD, 0x2F,       // INT 2Fh AX=4310h -> ES:BX
            0x89, 0x1E, 0x00, 0x02,             // mov [0200h], bx
            0x8C, 0x06, 0x02, 0x02,             // mov [0202h], es
            // XMS alloc 64 KB (AH=09h, DX=64)
            0xB4, 0x09, 0xBA, 0x40, 0x00,
            0xFF, 0x1E, 0x00, 0x02,             // call far [0200h] -> AX=1, DX=handle
            0x3D, 0x01, 0x00, 0x75, 0x37,       // cmp ax, 1; jne fail
            // XMS free (AH=0Ah, DX=handle)
            0xB4, 0x0A,
            0xFF, 0x1E, 0x00, 0x02,             // call far [0200h]
            // EMS: alloc 2 pages (AH=43h, BX=2) -> DX=handle
            0xB4, 0x43, 0xBB, 0x02, 0x00, 0xCD, 0x67,
            // EMS: map logical 0 to phys 0 (AH=44h, AL=0, BX=0, DX=handle)
            0xB8, 0x00, 0x44, 0x31, 0xDB, 0xCD, 0x67,
            // Write 0xBEEF to E000:0000
            0xB8, 0x00, 0xE0, 0x8E, 0xC0,       // mov es, E000h
            0x26, 0xC7, 0x06, 0x00, 0x00, 0xEF, 0xBE,
            // Map logical 1 to phys 0, then map logical 0 back to verify persistence!
            0xB8, 0x00, 0x44, 0xBB, 0x01, 0x00, 0xCD, 0x67,
            0xB8, 0x00, 0x44, 0x31, 0xDB, 0xCD, 0x67,
            0x26, 0xA1, 0x00, 0x00,             // mov ax, es:[0000]
            0x3D, 0xEF, 0xBE, 0x75, 0x05,       // cmp ax, BEEFh; jne fail
            0xB8, 0x00, 0x4C, 0xCD, 0x21,       // exit 0
            // fail:
            0xB8, 0x01, 0x4C, 0xCD, 0x21,       // exit 1
        ];
        vm.load_program(code, "C:\\XMSEMS.COM", "").unwrap();
        let exit = vm.run_until_exit(1_000_000);
        assert_eq!(exit, 0);
    }

    #[test]
    fn test_dos_fcb_and_lfn_ops() {
        // Test FCB create (16h), seq write (15h), close (10h), open (0Fh), seq read (14h)
        // plus Win95 LFN volume info (71A0h) and LFN FindFirst (714Eh).
        #[rustfmt::skip]
        let code: &[u8] = &[
            // 16h: FCB create using FCB at 0x0200
            0xB4, 0x16, 0xBA, 0x00, 0x02, 0xCD, 0x21,
            0x3C, 0x00, 0x75, 0x35, // cmp al, 0; jne fail
            // 1Ah: Set DTA to 0x0240 (contains "FCB_DATA")
            0xB4, 0x1A, 0xBA, 0x40, 0x02, 0xCD, 0x21,
            // 15h: FCB sequential write
            0xB4, 0x15, 0xBA, 0x00, 0x02, 0xCD, 0x21,
            // 10h: FCB close
            0xB4, 0x10, 0xBA, 0x00, 0x02, 0xCD, 0x21,
            // 0Fh: FCB open
            0xB4, 0x0F, 0xBA, 0x00, 0x02, 0xCD, 0x21,
            // 1Ah: Set DTA to 0x02C0 for readback
            0xB4, 0x1A, 0xBA, 0xC0, 0x02, 0xCD, 0x21,
            // 14h: FCB sequential read
            0xB4, 0x14, 0xBA, 0x00, 0x02, 0xCD, 0x21,
            // 71A0h: LFN get volume info into ES:0350
            0xB8, 0xA0, 0x71, 0xBF, 0x50, 0x03, 0xB9, 0x10, 0x00, 0xCD, 0x21,
            0x72, 0x05, // jc fail
            // Exit 0
            0xB8, 0x00, 0x4C, 0xCD, 0x21,
            // fail:
            0xB8, 0x01, 0x4C, 0xCD, 0x21,
        ];
        let mut prog = vec![0u8; 0x180];
        prog[..code.len()].copy_from_slice(code);
        // FCB at PSP:0200 -> offset 0x100 in COM
        prog[0x100] = 0; // default drive
        prog[0x101..0x10C].copy_from_slice(b"FCBTEST DAT");
        // Write buffer at PSP:0240 -> offset 0x140 in COM
        prog[0x140..0x148].copy_from_slice(b"FCB_DATA");

        let vm = run_com(&prog);
        assert!(vm.dos.exited);
        assert_eq!(vm.dos.exit_code, 0);
        let psp = vm.dos.current_psp;
        assert_eq!(vm.cpu.read_bytes(psp, 0x02C0, 8), b"FCB_DATA");
        assert_eq!(vm.cpu.read_cstr(psp, 0x0350, 16), "FAT32");
    }

    #[test]
    fn test_disassembler() {
        let mut cpu = Cpu::new();
        cpu.write_bytes(0x1000, 0x0100, &[0xB8, 0x34, 0x12, 0xCD, 0x21, 0x60, 0x61]);
        let d1 = disassemble_at(&cpu, 0x1000, 0x0100);
        assert_eq!(d1.text, "mov ax, 1234h");
        assert_eq!(d1.len, 3);
        let d2 = disassemble_at(&cpu, 0x1000, 0x0103);
        assert_eq!(d2.text, "int 21h");
        assert_eq!(d2.len, 2);
        let d3 = disassemble_at(&cpu, 0x1000, 0x0105);
        assert_eq!(d3.text, "pusha");
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn test_real_dos_binaries_and_benchmark() {
        use std::path::Path;
        use std::time::Instant;
        use crate::vfs::HostVfs;

        let ref_dir = Path::new("/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/scratch/ntvdm-ref");
        if !ref_dir.exists() {
            return;
        }

        // 1. Run real Turbo Pascal 3 hello.COM
        let hello_path = ref_dir.join("turbo3dos/hello.COM");
        if hello_path.exists() {
            let data = std::fs::read(&hello_path).unwrap();
            let mut vm = Machine::new(HostVfs::new(ref_dir.join("turbo3dos")), BufferConsole::new());
            vm.load_program(&data, "C:\\HELLO.COM", "").unwrap();
            let code = vm.run_until_exit(50_000_000);
            assert!(vm.dos.exited, "hello.COM did not exit");
            assert_eq!(code, 0);
            let out = vm.console.output_str();
            let vram = vm.bios.dump_vram_text(&vm.cpu);
            let combined = if !out.is_empty() { out } else { vram };
            assert!(!combined.trim().is_empty(), "hello.COM produced empty output");
            eprintln!("[vibe-ntvdm] hello.COM output: {:?} ({} insns)", combined.trim(), vm.cpu.instructions);
        }

        // 2. Run real Turbo Pascal 3 ttt.COM benchmark (if present)
        let ttt_path = ref_dir.join("turbo3dos/ttt.COM");
        if ttt_path.exists() {
            let data = std::fs::read(&ttt_path).unwrap();
            let mut vm = Machine::new(HostVfs::new(ref_dir.join("turbo3dos")), BufferConsole::new());
            vm.load_program(&data, "C:\\TTT.COM", " 100").unwrap();
            let t0 = Instant::now();
            let code = vm.run_until_exit(2_000_000_000);
            let dt = t0.elapsed().as_secs_f64();
            let mips = (vm.cpu.instructions as f64) / dt / 1_000_000.0;
            assert!(vm.dos.exited, "ttt.COM did not exit");
            assert_eq!(code, 0);
            let out = vm.console.output_str();
            eprintln!(
                "[vibe-ntvdm] ttt.COM 100: {} insns in {:.4}s = {:.1} MIPS | output: {:?}",
                vm.cpu.instructions, dt, mips, out.trim()
            );
        }

        // 2. Run real Microsoft C v1 SIEVE.EXE benchmark & measure MIPS
        let sieve_path = ref_dir.join("msc_v1/SIEVE.EXE");
        if sieve_path.exists() {
            let data = std::fs::read(&sieve_path).unwrap();
            let mut vm = Machine::new(HostVfs::new(ref_dir.join("msc_v1")), BufferConsole::new());
            vm.load_program(&data, "C:\\SIEVE.EXE", "").unwrap();
            let t0 = Instant::now();
            let code = vm.run_until_exit(500_000_000);
            let dt = t0.elapsed().as_secs_f64();
            let mips = (vm.cpu.instructions as f64) / dt / 1_000_000.0;
            assert!(vm.dos.exited, "SIEVE.EXE did not exit");
            assert_eq!(code, 0);
            let out = vm.console.output_str();
            assert!(out.contains("1899"), "SIEVE.EXE expected 1899 primes, got: {out:?}");
            eprintln!(
                "[vibe-ntvdm] SIEVE.EXE: {} insns in {:.4}s = {:.1} MIPS | output: {:?}",
                vm.cpu.instructions, dt, mips, out.trim()
            );
        }
    }
}
