//! IDT, the 256 entry stubs and the dispatcher. Every stub pushes the same frame (a zero
//! error code where the CPU pushes none, then the vector) so one Rust function sees all
//! interrupts and exceptions. Exceptions other than #BP dump the CPU state and halt that CPU.

use crate::{apic, arch, gdt, kforce, ps2, smp, timer};
use core::arch::{asm, global_asm};

pub const VEC_TIMER: u8 = 0x20;
pub const VEC_KEYBOARD: u8 = 0x21;
pub const VEC_PIC_BASE: u8 = 0x30;
pub const VEC_HALT_IPI: u8 = 0xF0;
pub const VEC_SPURIOUS: u8 = 0xFF;

global_asm!(
    r#"
    .text
    .macro isr_stub n
    .balign 16
    .if (\n == 8) || (\n == 10) || (\n == 11) || (\n == 12) || (\n == 13) || (\n == 14) || (\n == 17) || (\n == 21) || (\n == 29) || (\n == 30)
    .else
    pushq $0
    .endif
    pushq $\n
    jmp isr_common
    .endm

    .balign 16
    .global isr_stubs
isr_stubs:
    .set vec, 0
    .rept 256
    isr_stub vec
    .set vec, vec + 1
    .endr

isr_common:
    pushq %rax
    pushq %rbx
    pushq %rcx
    pushq %rdx
    pushq %rsi
    pushq %rdi
    pushq %rbp
    pushq %r8
    pushq %r9
    pushq %r10
    pushq %r11
    pushq %r12
    pushq %r13
    pushq %r14
    pushq %r15
    movq %rsp, %rdi
    cld
    call isr_dispatch
    popq %r15
    popq %r14
    popq %r13
    popq %r12
    popq %r11
    popq %r10
    popq %r9
    popq %r8
    popq %rbp
    popq %rdi
    popq %rsi
    popq %rdx
    popq %rcx
    popq %rbx
    popq %rax
    addq $16, %rsp
    iretq
"#,
    options(att_syntax)
);

unsafe extern "C" {
    static isr_stubs: u8;
}

#[repr(C)]
pub struct Frame {
    pub r15: u64,
    pub r14: u64,
    pub r13: u64,
    pub r12: u64,
    pub r11: u64,
    pub r10: u64,
    pub r9: u64,
    pub r8: u64,
    pub rbp: u64,
    pub rdi: u64,
    pub rsi: u64,
    pub rdx: u64,
    pub rcx: u64,
    pub rbx: u64,
    pub rax: u64,
    pub vector: u64,
    pub error: u64,
    pub rip: u64,
    pub cs: u64,
    pub rflags: u64,
    pub rsp: u64,
    pub ss: u64,
}

#[repr(C, packed)]
#[derive(Clone, Copy)]
struct Gate {
    off0: u16,
    sel: u16,
    ist: u8,
    attr: u8,
    off1: u16,
    off2: u32,
    _z: u32,
}

static IDT: crate::sync::Racy<[Gate; 256]> =
    crate::sync::Racy::new([Gate { off0: 0, sel: 0, ist: 0, attr: 0, off1: 0, off2: 0, _z: 0 }; 256]);

pub fn init() {
    let base = unsafe { &isr_stubs as *const u8 as u64 };
    let idt = unsafe { IDT.as_mut() };
    for (i, g) in idt.iter_mut().enumerate() {
        let h = base + i as u64 * 16;
        let ist = match i {
            8 => 1,
            2 => 2,
            18 => 3,
            _ => 0,
        };
        *g = Gate { off0: h as u16, sel: gdt::KCODE, ist, attr: 0x8E, off1: (h >> 16) as u16, off2: (h >> 32) as u32, _z: 0 };
    }
    load();
}

/// Loads the shared IDT on the calling CPU.
pub fn load() {
    #[repr(C, packed)]
    struct Ptr {
        limit: u16,
        base: u64,
    }
    let p = Ptr { limit: (256 * 16 - 1) as u16, base: IDT.get() as u64 };
    unsafe { asm!("lidt [{}]", in(reg) &p, options(nostack)) };
}

const NAMES: [&str; 32] = [
    "#DE divide error",
    "#DB debug",
    "NMI",
    "#BP breakpoint",
    "#OF overflow",
    "#BR bound range",
    "#UD invalid opcode",
    "#NM device not available",
    "#DF double fault",
    "coprocessor segment overrun",
    "#TS invalid TSS",
    "#NP segment not present",
    "#SS stack fault",
    "#GP general protection",
    "#PF page fault",
    "reserved 15",
    "#MF x87 error",
    "#AC alignment check",
    "#MC machine check",
    "#XM SIMD error",
    "#VE virtualization",
    "#CP control protection",
    "reserved 22",
    "reserved 23",
    "reserved 24",
    "reserved 25",
    "reserved 26",
    "reserved 27",
    "#HV hypervisor injection",
    "#VC VMM communication",
    "#SX security",
    "reserved 31",
];

#[unsafe(no_mangle)]
extern "C" fn isr_dispatch(f: &mut Frame) {
    let v = f.vector as u8;
    match v {
        3 => {
            kforce!("cpu{}: breakpoint at {:#018x}, resuming\n", smp::current_cpu(), f.rip);
        }
        0..=31 => exception(f),
        VEC_TIMER => {
            timer::tick();
            apic::eoi();
        }
        VEC_KEYBOARD => {
            ps2::irq();
            apic::eoi();
        }
        VEC_HALT_IPI => arch::halt_forever(),
        VEC_SPURIOUS => {}
        x if (VEC_PIC_BASE..VEC_PIC_BASE + 16).contains(&x) => {
            let irq = x - VEC_PIC_BASE;
            if apic::pic_irq(irq) && irq == 1 {
                ps2::irq();
            }
        }
        _ => {
            kforce!("cpu{}: unexpected vector {:#x}\n", smp::current_cpu(), v);
            apic::eoi();
        }
    }
}

fn exception(f: &Frame) -> ! {
    let cpu = smp::current_cpu();
    smp::halt_others();
    let v = f.vector as usize;
    kforce!("\n*** EXCEPTION {} (vector {}) on cpu{}, error code {:#x}\n", NAMES[v], v, cpu, f.error);
    if v == 14 {
        let e = f.error;
        kforce!(
            "    page fault at {:#018x}: {}, {}, {}{}\n",
            arch::read_cr2(),
            if e & 1 != 0 { "protection violation" } else { "page not present" },
            if e & 2 != 0 { "write" } else { "read" },
            if e & 4 != 0 { "user" } else { "kernel" },
            if e & 16 != 0 { ", instruction fetch" } else { "" }
        );
    }
    kforce!("    RIP {:#018x}  CS {:#06x}  RFLAGS {:#018x}\n", f.rip, f.cs, f.rflags);
    kforce!("    RSP {:#018x}  SS {:#06x}\n", f.rsp, f.ss);
    kforce!("    RAX {:#018x}  RBX {:#018x}  RCX {:#018x}\n", f.rax, f.rbx, f.rcx);
    kforce!("    RDX {:#018x}  RSI {:#018x}  RDI {:#018x}\n", f.rdx, f.rsi, f.rdi);
    kforce!("    RBP {:#018x}  R8  {:#018x}  R9  {:#018x}\n", f.rbp, f.r8, f.r9);
    kforce!("    R10 {:#018x}  R11 {:#018x}  R12 {:#018x}\n", f.r10, f.r11, f.r12);
    kforce!("    R13 {:#018x}  R14 {:#018x}  R15 {:#018x}\n", f.r13, f.r14, f.r15);
    kforce!(
        "    CR0 {:#018x}  CR2 {:#018x}  CR3 {:#018x}  CR4 {:#018x}\n",
        arch::read_cr0(),
        arch::read_cr2(),
        arch::read_cr3(),
        arch::read_cr4()
    );
    backtrace(f.rbp);
    kforce!("    cpu{} halted\n", cpu);
    arch::halt_forever();
}

/// Walks the frame-pointer chain (the kernel is built with frame pointers forced on).
pub fn backtrace(mut rbp: u64) {
    kforce!("    backtrace:");
    for _ in 0..12 {
        if rbp < 0xffff_8000_0000_0000 || rbp & 7 != 0 || crate::mm::paging::translate(rbp).is_none() {
            break;
        }
        let ret = unsafe { *((rbp + 8) as *const u64) };
        if ret == 0 {
            break;
        }
        kforce!(" {:#x}", ret);
        rbp = unsafe { *(rbp as *const u64) };
    }
    kforce!("\n");
}
