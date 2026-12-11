//! vibe-kernel: the vibeNative kernel, phase N0 (docs/VIBENATIVE_ROADMAP.md).
//!
//! Boots on x86_64 through Multiboot 1 (QEMU `-kernel`, the BIOS loader in bios/),
//! Multiboot 2 (GRUB) or UEFI (efi/), then brings up serial, a framebuffer console, the
//! physical memory map, 4-level paging with a higher-half kernel, GDT/IDT/TSS, exception
//! dumps, the LAPIC timer, the PS/2 keyboard, a heap and the other CPUs.
//! README.md in this directory has the build and boot commands.
//!
//! Command line switches (Multiboot `-append`): `test=bp|pf|ud|gp|df|de` raises that
//! exception after bring-up, `nosmp` keeps the APs parked, `fb=bochs` ignores the
//! loader's framebuffer and programs the Bochs VBE display directly.

#![no_std]
#![no_main]
#![allow(unsafe_op_in_unsafe_fn)]
#![allow(clippy::missing_safety_doc)]

extern crate alloc;

mod acpi;
mod apic;
mod arch;
mod boot;
mod console;
mod font;
mod gdt;
mod interrupts;
mod mm;
mod ps2;
mod smp;
mod sync;
mod timer;
mod video;

use alloc::collections::BTreeMap;
use alloc::vec::Vec;
use boot::{BootInfo, Proto};
use core::panic::PanicInfo;
use sync::Racy;

static BOOT: Racy<BootInfo> = Racy::new(BootInfo::empty());

fn kind_name(k: u32) -> &'static str {
    match k {
        1 => "usable",
        3 => "ACPI reclaimable",
        4 => "ACPI NVS",
        5 => "bad",
        _ => "reserved",
    }
}

#[unsafe(no_mangle)]
extern "C" fn kmain_entry(magic: u32, info: u32) -> ! {
    console::init_serial();
    kprintln!("vibe-kernel {} (x86_64)", env!("CARGO_PKG_VERSION"));

    let bi = unsafe { BOOT.as_mut() };
    unsafe { boot::parse(magic, info as u64, bi) };
    let proto = match bi.proto {
        Proto::Multiboot1 => "Multiboot 1",
        Proto::Multiboot2 => "Multiboot 2",
        Proto::Unknown => "unknown",
    };
    kprintln!("boot: {} (magic {:#x}, info at {:#x}), loader \"{}\", cmdline \"{}\"", proto, magic, info, bi.loader(), bi.cmdline());
    if bi.proto == Proto::Unknown {
        kprintln!("boot: no boot information, halting");
        arch::halt_forever();
    }
    let mut brand = [0u8; 48];
    kprintln!("cpu: {}", arch::cpu_brand(&mut brand));

    smp::init_bsp_tables();
    interrupts::init();
    kprintln!("gdt: kernel code {:#x}, data {:#x}, tss {:#x}; idt: 256 gates, IST1 #DF, IST2 NMI, IST3 #MC", gdt::KCODE, gdt::KDATA, gdt::TSS_SEL);

    kprintln!("memory map ({} entries):", bi.nregions);
    for r in &bi.regions[..bi.nregions] {
        kprintln!("  {:#014x}-{:#014x} {:>8} KiB {}", r.base, r.base + r.len, r.len / 1024, kind_name(r.kind));
    }
    let (img0, img1) = bi.image_phys_range();
    kprintln!("kernel: physical {:#x}-{:#x}, virtual {:#x}, slide {:#x}", img0, img1, boot::KERNEL_VMA, bi.slide);

    let ps = mm::phys::init(bi, &[(img0, img1)]);
    kprintln!(
        "phys: {} MiB usable, {} MiB free, highest usable address {:#x}",
        ps.total_usable >> 20,
        ps.free >> 20,
        ps.max_phys
    );

    let pg = mm::paging::init(bi, ps.max_phys);
    kprintln!(
        "paging: new PML4 at {:#x}, direct map {} GiB at {:#x}, kernel {} pages at {:#x}, NX {}",
        pg.pml4,
        pg.hhdm_bytes >> 30,
        mm::paging::HHDM,
        pg.kernel_pages,
        boot::KERNEL_VMA,
        if pg.nx { "on" } else { "off" }
    );

    mm::heap::init();
    heap_selftest();

    // framebuffer: the loader's, else the Bochs VBE display
    let want_bochs = bi.arg("fb") == Some("bochs");
    let fb = match bi.fb {
        Some(f) if !want_bochs && (f.bpp == 32 || f.bpp == 24 || f.bpp == 16) => {
            kprintln!("fb: {}x{} {} bpp at {:#x} (pitch {}) from the loader", f.width, f.height, f.bpp, f.addr, f.pitch);
            Some(f)
        }
        _ => match video::bochs_set_mode(1024, 768) {
            Some((f, id)) => {
                kprintln!("fb: Bochs VBE (DISPI id {:#x}) {}x{} 32 bpp at {:#x}", id, f.width, f.height, f.addr);
                Some(f)
            }
            None => {
                kprintln!("fb: no framebuffer (serial only)");
                None
            }
        },
    };
    if let Some(f) = fb {
        console::attach_framebuffer(console::Framebuffer { base: mm::paging::phys_to_virt(f.addr) as *mut u8, info: f });
    }

    let acpi = acpi::init(bi);
    let madt = acpi.as_ref().and_then(|a| a.madt.as_ref());
    match &acpi {
        Some(a) => {
            let mut sigs = [0u8; 32 * 5];
            let mut n = 0;
            for t in &a.tables[..a.ntables] {
                sigs[n..n + 4].copy_from_slice(t);
                sigs[n + 4] = b' ';
                n += 5;
            }
            kprintln!(
                "acpi: RSDP rev {} OEM \"{}\" at {:#x}; tables: {}",
                a.revision,
                core::str::from_utf8(&a.oem).unwrap_or("?"),
                a.rsdp,
                core::str::from_utf8(&sigs[..n]).unwrap_or("?").trim_end()
            );
        }
        None => kprintln!("acpi: no RSDP found"),
    }
    if let Some(m) = madt {
        kprintln!("acpi: MADT {} CPUs (apic ids {:?}), I/O APIC at {:#x}, {} overrides", m.ncpus, &m.cpus[..m.ncpus], m.ioapic_addr, m.nisos);
    }

    apic::pic_remap_and_mask();
    let lapic = apic::init_bsp(madt.map(|m| m.lapic_addr));
    if lapic == 0 {
        kprintln!("apic: no local APIC, halting");
        arch::halt_forever();
    }
    smp::set_bsp_apic_id(apic::id());
    kprintln!("apic: local APIC at {:#x}, id {}, version {:#x}", lapic, apic::id(), apic::version());
    let cal = apic::calibrate();
    kprintln!(
        "timer: LAPIC {} ticks per 10 ms (divide 16), TSC {} kHz, {}",
        cal.lapic_per_10ms,
        cal.tsc_per_ms,
        if cal.via_pit { "calibrated on PIT channel 2" } else { "PIT channel 2 never fired, rate is a guess" }
    );

    let kbd = ps2::init();
    match madt.filter(|m| m.ioapic_addr != 0) {
        Some(m) => {
            let n = apic::ioapic_init(m.ioapic_addr);
            let (gsi, flags) = m.isa(1);
            apic::ioapic_route(gsi - m.ioapic_gsi_base, interrupts::VEC_KEYBOARD, apic::id(), flags);
            kprintln!("ioapic: {} pins at {:#x}, keyboard IRQ 1 -> GSI {} -> vector {:#x}", n, m.ioapic_addr, gsi, interrupts::VEC_KEYBOARD);
        }
        None => {
            apic::pic_unmask(1);
            kprintln!("ioapic: none, keyboard on the 8259 (vector {:#x})", interrupts::VEC_PIC_BASE + 1);
        }
    }
    match kbd {
        Some(cfg) => kprintln!("ps2: 8042 config {:#04x}, keyboard IRQ enabled", cfg),
        None => kprintln!("ps2: no 8042 controller"),
    }

    apic::start_timer();
    unsafe { arch::sti() };
    let t0 = arch::rdtsc();
    while timer::ticks(0) < apic::TIMER_HZ as u64 {
        arch::sti_hlt();
    }
    let ms = (arch::rdtsc() - t0) / apic::tsc_per_ms().max(1);
    kprintln!("timer: {} Hz periodic, first {} ticks took {} ms by the TSC", apic::TIMER_HZ, apic::TIMER_HZ, ms);

    if bi.arg("nosmp").is_none() {
        let ids: Vec<u32> = match madt {
            Some(m) => m.cpus[..m.ncpus].to_vec(),
            None => Vec::new(),
        };
        if ids.len() > 1 {
            let r = smp::start_aps(&ids);
            // give the APs' log lines and first timer ticks time to land
            let until = timer::ticks(0) + 20;
            while timer::ticks(0) < until {
                arch::sti_hlt();
            }
            kprintln!("smp: {} of {} CPUs online ({} failed to start)", smp::online(), ids.len(), r.failed);
            for c in 0..smp::online() {
                kprintln!("smp: cpu{} apic id {} timer ticks {}", c, smp::apic_id_of(c), timer::ticks(c));
            }
        } else {
            kprintln!("smp: single CPU");
        }
    }

    let hs = mm::heap::stats();
    kprintln!(
        "ready: {} MiB free, heap {} KiB mapped, {} CPUs. Type on the PS/2 keyboard.",
        mm::phys::free_bytes() >> 20,
        hs.mapped >> 10,
        smp::online()
    );

    if let Some(t) = bi.arg("test") {
        run_test(t);
    }

    kprint!("> ");
    let mut last_report = timer::ticks(0);
    loop {
        while let Some(c) = ps2::read_char() {
            match c {
                b'\n' => console::echo_str("\n> "),
                _ => console::echo(c),
            }
        }
        // a heartbeat on the serial port every 10 s shows the timer and the CPUs are alive
        let now = timer::ticks(0);
        if now - last_report >= 10 * apic::TIMER_HZ as u64 {
            last_report = now;
            console::serial_line(format_args!("[uptime {} s]", now / apic::TIMER_HZ as u64));
        }
        arch::sti_hlt();
    }
}

fn heap_selftest() {
    let mut v: Vec<u64> = Vec::new();
    for i in 0..100_000u64 {
        v.push(i * i);
    }
    let sum: u64 = v.iter().sum();
    let mut m = BTreeMap::new();
    for i in 0..1000u32 {
        m.insert(i.wrapping_mul(2_654_435_761), i);
    }
    let boxes: Vec<alloc::boxed::Box<[u8; 4096]>> = (0..64).map(|_| alloc::boxed::Box::new([0x5A; 4096])).collect();
    let ok = boxes.iter().all(|b| b[4095] == 0x5A) && m.len() == 1000 && sum == 333_328_333_350_000;
    let during = mm::heap::stats();
    drop(boxes);
    drop(m);
    drop(v);
    let after = mm::heap::stats();
    kprintln!(
        "heap: {} KiB mapped at {:#x}; self test {} (peak {} KiB in use, {} B after free, {} KiB in {} free blocks)",
        after.mapped >> 10,
        mm::paging::HEAP_BASE,
        if ok { "passed" } else { "FAILED" },
        during.used >> 10,
        after.used,
        after.free >> 10,
        after.blocks
    );
}

#[inline(never)]
fn run_test(t: &str) {
    kprintln!("test: raising {}", t);
    unsafe {
        match t {
            "bp" => core::arch::asm!("int3"),
            "ud" => core::arch::asm!("ud2"),
            "de" => core::arch::asm!("xor edx, edx", "xor eax, eax", "xor ecx, ecx", "div ecx", out("eax") _, out("edx") _, out("ecx") _),
            "pf" => core::ptr::write_volatile(0x0000_dead_0000 as *mut u64, 1),
            "gp" => {
                core::ptr::read_volatile(0x8000_0000_0000_0000u64 as *const u64);
            }
            // a stack pointer in unmapped memory: the #PF cannot push its frame, so the CPU
            // raises #DF, which runs on IST 1
            "df" => core::arch::asm!("mov rsp, 0x1000", "push rax"),
            _ => kprintln!("test: unknown test \"{}\"", t),
        }
    }
    kprintln!("test: {} returned", t);
}

#[panic_handler]
fn panic(info: &PanicInfo) -> ! {
    unsafe { arch::cli() };
    smp::halt_others();
    kforce!("\n*** KERNEL PANIC on cpu{}: {}\n", smp::current_cpu(), info);
    let rbp: u64;
    unsafe { core::arch::asm!("mov {}, rbp", out(reg) rbp) };
    interrupts::backtrace(rbp);
    arch::halt_forever();
}
