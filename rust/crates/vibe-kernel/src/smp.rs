//! SMP bring-up. Each AP gets INIT, then STARTUP with vector 0x08: it starts in real mode at
//! physical 0x8000, where the trampoline below switches straight to long mode on the kernel
//! page tables and jumps to `ap_entry` in the higher half. The page at 0x8000 is identity
//! mapped only while APs are starting.

use crate::acpi::MAX_CPUS;
use crate::arch;
use crate::gdt::{self, CpuTables, IST_STACK};
use crate::mm::paging::{self, phys_to_virt};
use crate::{apic, interrupts, kprintln};
use alloc::boxed::Box;
use alloc::vec;
use core::arch::global_asm;
use core::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};

pub const TRAMPOLINE: u64 = 0x8000;
const AP_STACK: usize = 64 * 1024;

global_asm!(
    r#"
    .section .rodata.trampoline, "a"
    .global ap_tramp_start
    .global ap_tramp_end
    .global ap_tr_cr3
    .global ap_tr_stack
    .global ap_tr_entry
    .global ap_tr_arg
    .global ap_tr_efer
    .code16
ap_tramp_start:
    cli
    cld
    xorw %ax, %ax
    movw %ax, %ds
    lgdtl 0x8000 + (ap_tr_gdtr - ap_tramp_start)
    movl %cr4, %eax
    orl $0xA0, %eax
    movl %eax, %cr4
    movl 0x8000 + (ap_tr_cr3 - ap_tramp_start), %eax
    movl %eax, %cr3
    movl $0xC0000080, %ecx
    rdmsr
    orl 0x8000 + (ap_tr_efer - ap_tramp_start), %eax
    wrmsr
    movl %cr0, %eax
    orl $0x80010001, %eax
    movl %eax, %cr0
    .byte 0x66, 0xEA
    .long 0x8000 + (ap_tr_long - ap_tramp_start)
    .short 0x08
    .code64
ap_tr_long:
    movw $0x10, %ax
    movw %ax, %ds
    movw %ax, %es
    movw %ax, %ss
    xorl %eax, %eax
    movw %ax, %fs
    movw %ax, %gs
    movq 0x8000 + (ap_tr_stack - ap_tramp_start), %rsp
    movq 0x8000 + (ap_tr_arg - ap_tramp_start), %rdi
    movq 0x8000 + (ap_tr_entry - ap_tramp_start), %rax
    xorl %ebp, %ebp
    jmpq *%rax
    .balign 8
ap_tr_gdt:
    .quad 0
    .quad 0x00AF9A000000FFFF
    .quad 0x00CF92000000FFFF
ap_tr_gdtr:
    .short 23
    .long 0x8000 + (ap_tr_gdt - ap_tramp_start)
    .balign 8
ap_tr_cr3:   .quad 0
ap_tr_stack: .quad 0
ap_tr_entry: .quad 0
ap_tr_arg:   .quad 0
ap_tr_efer:  .quad 0
ap_tramp_end:
    .text
"#,
    options(att_syntax)
);

unsafe extern "C" {
    static ap_tramp_start: u8;
    static ap_tramp_end: u8;
    static ap_tr_cr3: u8;
    static ap_tr_stack: u8;
    static ap_tr_entry: u8;
    static ap_tr_arg: u8;
    static ap_tr_efer: u8;
}

static CPU_APIC: [AtomicU32; MAX_CPUS] = [const { AtomicU32::new(u32::MAX) }; MAX_CPUS];
static CPU_TABLES: [AtomicU64; MAX_CPUS] = [const { AtomicU64::new(0) }; MAX_CPUS];
static ONLINE: AtomicUsize = AtomicUsize::new(1);
static STARTED: AtomicBool = AtomicBool::new(false);
static BSP_TABLES: crate::sync::Racy<CpuTables> = crate::sync::Racy::new(CpuTables::new());
static BSP_IST: crate::sync::Racy<[[u8; IST_STACK]; 3]> = crate::sync::Racy::new([[0; IST_STACK]; 3]);

pub fn online() -> usize {
    ONLINE.load(Ordering::Acquire)
}

pub fn apic_id_of(cpu: usize) -> u32 {
    CPU_APIC[cpu].load(Ordering::Relaxed)
}

pub fn current_cpu() -> usize {
    if !apic::present() {
        return 0;
    }
    let id = apic::id();
    for (i, a) in CPU_APIC.iter().enumerate() {
        if a.load(Ordering::Relaxed) == id {
            return i;
        }
    }
    0
}

/// GDT, TSS and IST stacks for the BSP, from static storage (the heap does not exist yet).
pub fn init_bsp_tables() {
    unsafe {
        let ist = BSP_IST.as_mut();
        let tops = [0, 1, 2].map(|i| ist[i].as_ptr() as u64 + IST_STACK as u64);
        gdt::load(BSP_TABLES.as_mut(), tops);
    }
}

pub fn set_bsp_apic_id(id: u32) {
    CPU_APIC[0].store(id, Ordering::Relaxed);
}

/// Stops every other CPU (exception and panic path).
pub fn halt_others() {
    if online() > 1 && apic::present() {
        apic::send_ipi(0, interrupts::VEC_HALT_IPI as u32 | (3 << 18));
    }
}

#[unsafe(no_mangle)]
extern "C" fn ap_entry(cpu: u64) -> ! {
    let cpu = cpu as usize;
    let t = CPU_TABLES[cpu].load(Ordering::Acquire) as *mut CpuTables;
    unsafe {
        let ist0 = (t as u64) + core::mem::size_of::<CpuTables>().next_multiple_of(16) as u64;
        let tops = [ist0 + IST_STACK as u64, ist0 + 2 * IST_STACK as u64, ist0 + 3 * IST_STACK as u64];
        gdt::load(&mut *t, tops);
    }
    interrupts::load();
    apic::enable_local();
    apic::start_timer();
    ONLINE.fetch_add(1, Ordering::AcqRel);
    STARTED.store(true, Ordering::Release);
    kprintln!("smp: cpu{} online (apic id {})", cpu, apic::id());
    loop {
        arch::sti_hlt();
    }
}

pub struct SmpResult {
    pub started: usize,
    pub failed: usize,
}

/// Starts every CPU in `apic_ids` other than the BSP, one at a time.
pub fn start_aps(apic_ids: &[u32]) -> SmpResult {
    let bsp = apic::id();
    let pml4 = paging::kernel_pml4();
    assert!(pml4 < 0x1_0000_0000, "the AP trampoline loads a 32-bit CR3");
    let code = unsafe { &ap_tramp_start as *const u8 };
    let len = unsafe { &ap_tramp_end as *const u8 as usize - code as usize };
    let off = |s: &u8| s as *const u8 as usize - code as usize;
    unsafe {
        core::ptr::copy_nonoverlapping(code, phys_to_virt(TRAMPOLINE) as *mut u8, len);
    }
    let base = phys_to_virt(TRAMPOLINE) as *mut u8;
    let put = |o: usize, v: u64| unsafe { core::ptr::write_volatile(base.add(o) as *mut u64, v) };
    unsafe {
        put(off(&ap_tr_cr3), pml4);
        put(off(&ap_tr_entry), ap_entry as *const () as u64);
        put(off(&ap_tr_efer), 0x100 | if paging::nx() != 0 { 0x800 } else { 0 });
    }
    paging::map_4k(pml4, TRAMPOLINE, TRAMPOLINE, paging::W);

    let mut res = SmpResult { started: 0, failed: 0 };
    let mut next = 1;
    for &id in apic_ids {
        if id == bsp || next >= MAX_CPUS {
            continue;
        }
        // tables, then three IST stacks, in one allocation that ap_entry splits again
        let tsize = core::mem::size_of::<CpuTables>().next_multiple_of(16);
        let block = vec![0u8; tsize + 3 * IST_STACK + 16].leak();
        let t = (block.as_mut_ptr() as usize).next_multiple_of(16) as *mut CpuTables;
        unsafe { t.write(CpuTables::new()) };
        let stack = Box::leak(vec![0u8; AP_STACK].into_boxed_slice());
        CPU_TABLES[next].store(t as u64, Ordering::Release);
        CPU_APIC[next].store(id, Ordering::Release);
        unsafe {
            put(off(&ap_tr_stack), stack.as_ptr() as u64 + AP_STACK as u64);
            put(off(&ap_tr_arg), next as u64);
        }
        STARTED.store(false, Ordering::Release);
        apic::send_ipi(id, 0x4500);
        apic::delay_us(10_000);
        let sipi = 0x4600 | (TRAMPOLINE >> 12) as u32;
        let mut ok = false;
        for _attempt in 0..2 {
            apic::send_ipi(id, sipi);
            for _ in 0..200 {
                apic::delay_us(1000);
                if STARTED.load(Ordering::Acquire) {
                    ok = true;
                    break;
                }
            }
            if ok {
                break;
            }
        }
        if ok {
            res.started += 1;
            next += 1;
        } else {
            kprintln!("smp: apic id {} did not start", id);
            CPU_APIC[next].store(u32::MAX, Ordering::Release);
            res.failed += 1;
        }
    }
    paging::unmap_4k(pml4, TRAMPOLINE);
    res
}
