//! Framebuffer for boots whose loader set no graphics mode (QEMU's Multiboot loader never
//! does): find the Bochs/QEMU VBE display (PCI 1234:1111, also vibeDOS's svga.ts) and
//! program a linear 32 bpp mode through the DISPI registers.

use crate::arch::{inl, inw, outl, outw};
use crate::boot::FbInfo;

const DISPI_INDEX: u16 = 0x1CE;
const DISPI_DATA: u16 = 0x1CF;

pub fn pci_read(bus: u8, dev: u8, func: u8, off: u8) -> u32 {
    let addr = 0x8000_0000u32 | (bus as u32) << 16 | (dev as u32) << 11 | (func as u32) << 8 | (off as u32 & 0xFC);
    unsafe {
        outl(0xCF8, addr);
        inl(0xCFC)
    }
}

/// First PCI function with this vendor and device id: (bus, device, function).
pub fn pci_find(vendor: u16, device: u16) -> Option<(u8, u8, u8)> {
    for bus in 0..=255u8 {
        for dev in 0..32u8 {
            let id = pci_read(bus, dev, 0, 0);
            if id & 0xFFFF == 0xFFFF {
                continue;
            }
            let hdr = (pci_read(bus, dev, 0, 0x0C) >> 16) & 0xFF;
            let nfunc = if hdr & 0x80 != 0 { 8 } else { 1 };
            for func in 0..nfunc {
                let id = pci_read(bus, dev, func, 0);
                if id & 0xFFFF == vendor as u32 && id >> 16 == device as u32 {
                    return Some((bus, dev, func));
                }
            }
        }
    }
    None
}

fn dispi_w(idx: u16, v: u16) {
    unsafe {
        outw(DISPI_INDEX, idx);
        outw(DISPI_DATA, v);
    }
}
fn dispi_r(idx: u16) -> u16 {
    unsafe {
        outw(DISPI_INDEX, idx);
        inw(DISPI_DATA)
    }
}

pub fn bochs_set_mode(width: u32, height: u32) -> Option<(FbInfo, u16)> {
    let (bus, dev, func) = pci_find(0x1234, 0x1111)?;
    let lfb = (pci_read(bus, dev, func, 0x10) & 0xFFFF_FFF0) as u64;
    let id = dispi_r(0);
    if !(0xB0C0..=0xB0CF).contains(&id) {
        return None;
    }
    dispi_w(4, 0);
    dispi_w(1, width as u16);
    dispi_w(2, height as u16);
    dispi_w(3, 32);
    dispi_w(6, width as u16);
    dispi_w(8, 0);
    dispi_w(9, 0);
    dispi_w(4, 0x41);
    let w = dispi_r(1) as u32;
    let h = dispi_r(2) as u32;
    if w != width || h != height {
        return None;
    }
    Some((FbInfo { addr: lfb, pitch: width * 4, width, height, bpp: 32, rpos: 16, gpos: 8, bpos: 0 }, id))
}
