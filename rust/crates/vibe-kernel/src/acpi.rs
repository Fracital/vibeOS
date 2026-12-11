//! Just enough ACPI for bring-up: find the RSDP (from the loader, else the BIOS areas),
//! walk the RSDT or XSDT and read the MADT for the CPU list, I/O APICs and the ISA
//! interrupt overrides.

use crate::boot::BootInfo;
use crate::mm::paging::phys_to_virt;

pub const MAX_CPUS: usize = 64;

#[derive(Clone, Copy)]
pub struct Iso {
    pub source: u8,
    pub gsi: u32,
    pub flags: u16,
}

pub struct Madt {
    pub lapic_addr: u64,
    pub cpus: [u32; MAX_CPUS],
    pub ncpus: usize,
    pub ioapic_addr: u64,
    pub ioapic_gsi_base: u32,
    pub isos: [Iso; 16],
    pub nisos: usize,
}

pub struct Acpi {
    pub rsdp: u64,
    pub revision: u8,
    pub oem: [u8; 6],
    pub tables: [[u8; 4]; 32],
    pub ntables: usize,
    pub madt: Option<Madt>,
}

unsafe fn b(p: u64) -> u8 {
    core::ptr::read_volatile(phys_to_virt(p) as *const u8)
}
unsafe fn w(p: u64) -> u16 {
    core::ptr::read_unaligned(phys_to_virt(p) as *const u16)
}
unsafe fn d(p: u64) -> u32 {
    core::ptr::read_unaligned(phys_to_virt(p) as *const u32)
}
unsafe fn q(p: u64) -> u64 {
    core::ptr::read_unaligned(phys_to_virt(p) as *const u64)
}

unsafe fn sum(p: u64, n: u64) -> u8 {
    let mut s = 0u8;
    for i in 0..n {
        s = s.wrapping_add(b(p + i));
    }
    s
}

unsafe fn scan(start: u64, len: u64) -> Option<u64> {
    let mut p = start;
    while p + 20 <= start + len {
        if q(p) == u64::from_le_bytes(*b"RSD PTR ") && sum(p, 20) == 0 {
            return Some(p);
        }
        p += 16;
    }
    None
}

pub fn init(bi: &BootInfo) -> Option<Acpi> {
    unsafe {
        // a Multiboot 2 or UEFI loader hands over a copy of the RSDP (rsdp = 0 then); the
        // table pointers inside it are physical either way
        let (rev, rsdt, xsdt, at) = if bi.has_rsdp {
            let r = bi.rsdp;
            let rev = r[15];
            let rsdt = u32::from_le_bytes([r[16], r[17], r[18], r[19]]) as u64;
            let xsdt = if rev >= 2 { u64::from_le_bytes(r[24..32].try_into().unwrap()) } else { 0 };
            (rev, rsdt, xsdt, 0)
        } else {
            let ebda = (w(0x40E) as u64) << 4;
            let p = (if ebda >= 0x8_0000 { scan(ebda, 1024) } else { None }).or_else(|| scan(0xE_0000, 0x2_0000))?;
            let rev = b(p + 15);
            let xsdt = if rev >= 2 { q(p + 24) } else { 0 };
            (rev, d(p + 16) as u64, xsdt, p)
        };
        let mut acpi = Acpi { rsdp: at, revision: rev, oem: [0; 6], tables: [[0; 4]; 32], ntables: 0, madt: None };
        for i in 0..6 {
            acpi.oem[i] = if bi.has_rsdp { bi.rsdp[9 + i] } else { b(at + 9 + i as u64) };
        }
        let (root, entry) = if xsdt != 0 { (xsdt, 8) } else { (rsdt, 4) };
        if root == 0 {
            return Some(acpi);
        }
        let len = d(root + 4) as u64;
        let n = (len.saturating_sub(36)) / entry;
        for i in 0..n {
            let t = if entry == 8 { q(root + 36 + i * 8) } else { d(root + 36 + i * 4) as u64 };
            if t == 0 {
                continue;
            }
            let sig = d(t).to_le_bytes();
            if acpi.ntables < 32 {
                acpi.tables[acpi.ntables] = sig;
                acpi.ntables += 1;
            }
            if &sig == b"APIC" {
                acpi.madt = Some(parse_madt(t));
            }
        }
        Some(acpi)
    }
}

unsafe fn parse_madt(t: u64) -> Madt {
    let len = d(t + 4) as u64;
    let mut m = Madt {
        lapic_addr: d(t + 36) as u64,
        cpus: [0; MAX_CPUS],
        ncpus: 0,
        ioapic_addr: 0,
        ioapic_gsi_base: 0,
        isos: [Iso { source: 0, gsi: 0, flags: 0 }; 16],
        nisos: 0,
    };
    let mut p = t + 44;
    while p + 2 <= t + len {
        let ty = b(p);
        let l = b(p + 1) as u64;
        if l < 2 {
            break;
        }
        match ty {
            0 => {
                let apic_id = b(p + 3) as u32;
                let flags = d(p + 4);
                if flags & 3 != 0 && m.ncpus < MAX_CPUS {
                    m.cpus[m.ncpus] = apic_id;
                    m.ncpus += 1;
                }
            }
            1 => {
                if m.ioapic_addr == 0 {
                    m.ioapic_addr = d(p + 4) as u64;
                    m.ioapic_gsi_base = d(p + 8);
                }
            }
            2 => {
                if m.nisos < 16 {
                    m.isos[m.nisos] = Iso { source: b(p + 3), gsi: d(p + 4), flags: w(p + 8) };
                    m.nisos += 1;
                }
            }
            5 => m.lapic_addr = q(p + 4),
            9 => {
                let id = d(p + 4);
                let flags = d(p + 8);
                if flags & 3 != 0 && m.ncpus < MAX_CPUS {
                    m.cpus[m.ncpus] = id;
                    m.ncpus += 1;
                }
            }
            _ => {}
        }
        p += l;
    }
    m
}

impl Madt {
    /// GSI and MPS flags for ISA IRQ `irq`, after the interrupt source overrides.
    pub fn isa(&self, irq: u8) -> (u32, u16) {
        for i in &self.isos[..self.nisos] {
            if i.source == irq {
                return (i.gsi, i.flags);
            }
        }
        (irq as u32, 0)
    }
}
