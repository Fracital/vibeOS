//! Local APIC (xAPIC MMIO), I/O APIC, the legacy 8259 pair (remapped and masked, or used
//! for the keyboard when there is no I/O APIC) and LAPIC timer calibration against PIT
//! channel 2.

use crate::arch::{self, inb, outb};
use crate::interrupts::{VEC_PIC_BASE, VEC_SPURIOUS, VEC_TIMER};
use crate::mm::paging::phys_to_virt;
use core::sync::atomic::{AtomicU32, AtomicU64, Ordering};

static LAPIC: AtomicU64 = AtomicU64::new(0);
static IOAPIC: AtomicU64 = AtomicU64::new(0);
static TIMER_COUNT: AtomicU32 = AtomicU32::new(0);
static TSC_PER_MS: AtomicU64 = AtomicU64::new(0);

const REG_ID: u32 = 0x20;
const REG_VER: u32 = 0x30;
const REG_TPR: u32 = 0x80;
const REG_EOI: u32 = 0xB0;
const REG_SVR: u32 = 0xF0;
const REG_ESR: u32 = 0x280;
const REG_ICR_LO: u32 = 0x300;
const REG_ICR_HI: u32 = 0x310;
const REG_LVT_TIMER: u32 = 0x320;
const REG_INIT_COUNT: u32 = 0x380;
const REG_CUR_COUNT: u32 = 0x390;
const REG_DIVIDE: u32 = 0x3E0;

pub const TIMER_HZ: u32 = 100;

fn rd(off: u32) -> u32 {
    let b = LAPIC.load(Ordering::Relaxed);
    unsafe { core::ptr::read_volatile((b + off as u64) as *const u32) }
}
fn wr(off: u32, v: u32) {
    let b = LAPIC.load(Ordering::Relaxed);
    unsafe { core::ptr::write_volatile((b + off as u64) as *mut u32, v) };
}

pub fn present() -> bool {
    LAPIC.load(Ordering::Relaxed) != 0
}

/// Maps the BSP's LAPIC (base from IA32_APIC_BASE, or MADT's override) and enables it.
pub fn init_bsp(madt_base: Option<u64>) -> u64 {
    let (_, _, _, edx) = arch::cpuid(1, 0);
    if edx & (1 << 9) == 0 {
        return 0;
    }
    let msr = unsafe { arch::rdmsr(0x1B) };
    let base = madt_base.unwrap_or(msr & 0xF_FFFF_F000);
    unsafe { arch::wrmsr(0x1B, (msr & 0xFFF) | (base & !0xFFF) | (1 << 11)) };
    LAPIC.store(phys_to_virt(base), Ordering::Relaxed);
    enable_local();
    base
}

pub fn enable_local() {
    wr(REG_TPR, 0);
    wr(REG_SVR, 0x100 | VEC_SPURIOUS as u32);
    wr(REG_ESR, 0);
    wr(REG_ESR, 0);
}

pub fn id() -> u32 {
    if !present() {
        return 0;
    }
    rd(REG_ID) >> 24
}

pub fn version() -> u32 {
    rd(REG_VER)
}

pub fn eoi() {
    if present() {
        wr(REG_EOI, 0);
    }
}

pub fn send_ipi(dest: u32, low: u32) {
    wr(REG_ICR_HI, dest << 24);
    wr(REG_ICR_LO, low);
    let mut spins = 0;
    while rd(REG_ICR_LO) & (1 << 12) != 0 && spins < 1_000_000 {
        arch::pause();
        spins += 1;
    }
}

pub struct Calibration {
    pub lapic_per_10ms: u32,
    pub tsc_per_ms: u64,
    pub via_pit: bool,
}

/// Counts LAPIC timer ticks (divide by 16) and TSC cycles across a 10 ms PIT channel 2
/// one-shot. Channel 2's output is readable at port 0x61 bit 5 without any interrupt.
pub fn calibrate() -> Calibration {
    const PIT_HZ: u32 = 1_193_182;
    let count = PIT_HZ / 100;
    let mut via_pit = true;
    unsafe {
        let ctl = inb(0x61);
        outb(0x61, (ctl & !0x02) | 0x01);
        outb(0x43, 0xB0);
        outb(0x42, count as u8);
        outb(0x42, (count >> 8) as u8);
        wr(REG_DIVIDE, 0x3);
        wr(REG_LVT_TIMER, 1 << 16);
        wr(REG_INIT_COUNT, 0xFFFF_FFFF);
        let t0 = arch::rdtsc();
        let mut spins: u64 = 0;
        while inb(0x61) & 0x20 == 0 {
            spins += 1;
            if spins > 200_000_000 {
                via_pit = false;
                break;
            }
        }
        let lapic = 0xFFFF_FFFFu32 - rd(REG_CUR_COUNT);
        let tsc = arch::rdtsc() - t0;
        wr(REG_INIT_COUNT, 0);
        outb(0x61, ctl);
        let c = if via_pit && lapic > 0 {
            Calibration { lapic_per_10ms: lapic, tsc_per_ms: tsc / 10, via_pit }
        } else {
            // no PIT channel 2 gate: assume a 1 GHz bus / 16 and a 1 GHz TSC so the
            // timer still runs, at an unknown rate
            Calibration { lapic_per_10ms: 625_000, tsc_per_ms: 1_000_000, via_pit: false }
        };
        TIMER_COUNT.store(c.lapic_per_10ms, Ordering::Relaxed);
        TSC_PER_MS.store(c.tsc_per_ms.max(1), Ordering::Relaxed);
        c
    }
}

/// Periodic LAPIC timer at TIMER_HZ on the calling CPU.
pub fn start_timer() {
    let per_10ms = TIMER_COUNT.load(Ordering::Relaxed);
    let count = per_10ms * 100 / TIMER_HZ;
    wr(REG_DIVIDE, 0x3);
    wr(REG_LVT_TIMER, VEC_TIMER as u32 | (1 << 17));
    wr(REG_INIT_COUNT, count.max(1));
}

pub fn tsc_per_ms() -> u64 {
    TSC_PER_MS.load(Ordering::Relaxed)
}

/// Busy wait on the TSC (calibrated by `calibrate`).
pub fn delay_us(us: u64) {
    let per_ms = tsc_per_ms().max(1);
    let end = arch::rdtsc() + per_ms * us / 1000;
    while arch::rdtsc() < end {
        arch::pause();
    }
}

// ---- 8259 PIC ----

pub fn pic_remap_and_mask() {
    unsafe {
        outb(0x20, 0x11);
        outb(0xA0, 0x11);
        outb(0x21, VEC_PIC_BASE);
        outb(0xA1, VEC_PIC_BASE + 8);
        outb(0x21, 4);
        outb(0xA1, 2);
        outb(0x21, 1);
        outb(0xA1, 1);
        outb(0x21, 0xFF);
        outb(0xA1, 0xFF);
    }
}

pub fn pic_unmask(irq: u8) {
    unsafe {
        if irq < 8 {
            outb(0x21, inb(0x21) & !(1 << irq));
        } else {
            outb(0xA1, inb(0xA1) & !(1 << (irq - 8)));
            outb(0x21, inb(0x21) & !(1 << 2));
        }
    }
}

/// Acknowledges a PIC interrupt. False for the spurious IRQ 7 and 15, which must not be
/// acknowledged at the chip that did not raise them.
pub fn pic_irq(irq: u8) -> bool {
    unsafe {
        if irq == 7 || irq == 15 {
            let port = if irq == 7 { 0x20 } else { 0xA0 };
            outb(port, 0x0B);
            if inb(port) & 0x80 == 0 {
                if irq == 15 {
                    outb(0x20, 0x20);
                }
                return false;
            }
        }
        if irq >= 8 {
            outb(0xA0, 0x20);
        }
        outb(0x20, 0x20);
    }
    true
}

// ---- I/O APIC ----

pub fn ioapic_init(phys: u64) -> u32 {
    IOAPIC.store(phys_to_virt(phys), Ordering::Relaxed);
    let ver = ioapic_read(1);
    let entries = ((ver >> 16) & 0xFF) + 1;
    for i in 0..entries {
        ioapic_write(0x10 + 2 * i, 1 << 16);
        ioapic_write(0x11 + 2 * i, 0);
    }
    entries
}

fn ioapic_read(reg: u32) -> u32 {
    let b = IOAPIC.load(Ordering::Relaxed);
    unsafe {
        core::ptr::write_volatile(b as *mut u32, reg);
        core::ptr::read_volatile((b + 0x10) as *const u32)
    }
}
fn ioapic_write(reg: u32, v: u32) {
    let b = IOAPIC.load(Ordering::Relaxed);
    unsafe {
        core::ptr::write_volatile(b as *mut u32, reg);
        core::ptr::write_volatile((b + 0x10) as *mut u32, v);
    }
}

/// Routes `gsi` to `vector` on the CPU with LAPIC id `dest`. `flags` are the MADT MPS
/// INTI flags: polarity in bits 0-1 (3 = active low), trigger in bits 2-3 (3 = level).
pub fn ioapic_route(gsi: u32, vector: u8, dest: u32, flags: u16) {
    let mut lo = vector as u32;
    if flags & 3 == 3 {
        lo |= 1 << 13;
    }
    if (flags >> 2) & 3 == 3 {
        lo |= 1 << 15;
    }
    ioapic_write(0x11 + 2 * gsi, dest << 24);
    ioapic_write(0x10 + 2 * gsi, lo);
}
