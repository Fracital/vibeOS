//! UEFI loader for vibe-kernel (BOOTX64.EFI). It carries the flat kernel image (build.sh
//! passes its path in VIBE_KERNEL_BIN), and:
//!
//! 1. picks a 1024x768 GOP mode when the firmware has one and reads the framebuffer,
//! 2. copies the image to a 2 MiB aligned (plus 1 MiB) physical address below 4 GiB and
//!    zeroes its bss,
//! 3. builds the same bootstrap tables as the kernel's `_start32`: low 4 GiB identity and
//!    direct mapped, the kernel window at 0xffffffff80000000,
//! 4. writes a Multiboot 2 info block (command line, loader name, framebuffer, EFI system
//!    table, RSDP, image load base, memory map),
//! 5. exits boot services and jumps to `_start64_high` with the Multiboot 2 magic.
//!
//! The UEFI definitions below are the few the loader needs, written from the UEFI 2.10
//! specification; no external crate is used.

#![no_std]
#![no_main]
#![allow(unsafe_op_in_unsafe_fn)]

use core::ffi::c_void;
use core::ptr::null_mut;

static KERNEL: &[u8] = include_bytes!(env!("VIBE_KERNEL_BIN"));

type Status = usize;
const SUCCESS: Status = 0;
type Handle = *mut c_void;

#[repr(C)]
struct TableHeader {
    signature: u64,
    revision: u32,
    header_size: u32,
    crc32: u32,
    reserved: u32,
}

#[repr(C)]
struct SimpleTextOutput {
    reset: usize,
    output_string: unsafe extern "efiapi" fn(*mut SimpleTextOutput, *const u16) -> Status,
}

#[repr(C)]
struct ConfigTable {
    guid: [u8; 16],
    table: *mut c_void,
}

#[repr(C)]
struct SystemTable {
    hdr: TableHeader,
    firmware_vendor: *const u16,
    firmware_revision: u32,
    console_in_handle: Handle,
    con_in: *mut c_void,
    console_out_handle: Handle,
    con_out: *mut SimpleTextOutput,
    std_err_handle: Handle,
    std_err: *mut c_void,
    runtime: *mut c_void,
    boot: *mut BootServices,
    n_config: usize,
    config: *mut ConfigTable,
}

#[repr(C)]
struct BootServices {
    hdr: TableHeader,
    raise_tpl: usize,
    restore_tpl: usize,
    allocate_pages: unsafe extern "efiapi" fn(u32, u32, usize, *mut u64) -> Status,
    free_pages: usize,
    get_memory_map: unsafe extern "efiapi" fn(*mut usize, *mut u8, *mut usize, *mut usize, *mut u32) -> Status,
    allocate_pool: usize,
    free_pool: usize,
    create_event: usize,
    set_timer: usize,
    wait_for_event: usize,
    signal_event: usize,
    close_event: usize,
    check_event: usize,
    install_protocol_interface: usize,
    reinstall_protocol_interface: usize,
    uninstall_protocol_interface: usize,
    handle_protocol: usize,
    reserved: usize,
    register_protocol_notify: usize,
    locate_handle: usize,
    locate_device_path: usize,
    install_configuration_table: usize,
    load_image: usize,
    start_image: usize,
    exit: usize,
    unload_image: usize,
    exit_boot_services: unsafe extern "efiapi" fn(Handle, usize) -> Status,
    get_next_monotonic_count: usize,
    stall: usize,
    set_watchdog_timer: unsafe extern "efiapi" fn(usize, u64, usize, *const u16) -> Status,
    connect_controller: usize,
    disconnect_controller: usize,
    open_protocol: usize,
    close_protocol: usize,
    open_protocol_information: usize,
    protocols_per_handle: usize,
    locate_handle_buffer: usize,
    locate_protocol: unsafe extern "efiapi" fn(*const [u8; 16], *mut c_void, *mut *mut c_void) -> Status,
}

#[repr(C)]
struct GopModeInfo {
    version: u32,
    width: u32,
    height: u32,
    pixel_format: u32,
    masks: [u32; 4],
    pixels_per_scan_line: u32,
}

#[repr(C)]
struct GopMode {
    max_mode: u32,
    mode: u32,
    info: *mut GopModeInfo,
    size_of_info: usize,
    fb_base: u64,
    fb_size: usize,
}

#[repr(C)]
struct Gop {
    query_mode: unsafe extern "efiapi" fn(*mut Gop, u32, *mut usize, *mut *mut GopModeInfo) -> Status,
    set_mode: unsafe extern "efiapi" fn(*mut Gop, u32) -> Status,
    blt: usize,
    mode: *mut GopMode,
}

const fn guid(a: u32, b: u16, c: u16, d: [u8; 8]) -> [u8; 16] {
    let a = a.to_le_bytes();
    let b = b.to_le_bytes();
    let c = c.to_le_bytes();
    [a[0], a[1], a[2], a[3], b[0], b[1], c[0], c[1], d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]]
}

const GOP_GUID: [u8; 16] = guid(0x9042a9de, 0x23dc, 0x4a38, [0x96, 0xfb, 0x7a, 0xde, 0xd0, 0x80, 0x51, 0x6a]);
const ACPI20_GUID: [u8; 16] = guid(0x8868e871, 0xe4f1, 0x11d3, [0xbc, 0x22, 0x00, 0x80, 0xc7, 0x3c, 0x88, 0x81]);
const ACPI10_GUID: [u8; 16] = guid(0xeb9d2d30, 0x2d88, 0x11d3, [0x9a, 0x16, 0x00, 0x90, 0x27, 0x3f, 0xc1, 0x4d]);

const ALLOCATE_MAX_ADDRESS: u32 = 1;
const LOADER_DATA: u32 = 2;
const MB2_MAGIC: u32 = 0x36D7_6289;
const LINK_PHYS: u64 = 0x10_0000;

static mut CON: *mut SimpleTextOutput = null_mut();

fn print(s: &str) {
    unsafe {
        if CON.is_null() {
            return;
        }
        let mut buf = [0u16; 128];
        let mut n = 0;
        for b in s.bytes() {
            if b == b'\n' {
                buf[n] = b'\r' as u16;
                n += 1;
            }
            buf[n] = b as u16;
            n += 1;
            if n >= 120 {
                buf[n] = 0;
                ((*CON).output_string)(CON, buf.as_ptr());
                n = 0;
            }
        }
        buf[n] = 0;
        ((*CON).output_string)(CON, buf.as_ptr());
    }
}

fn fail(s: &str) -> ! {
    print("vibe-kernel loader: ");
    print(s);
    print("\n");
    loop {
        unsafe { core::arch::asm!("hlt") };
    }
}

struct Writer {
    p: *mut u8,
    n: usize,
}
impl Writer {
    unsafe fn u8(&mut self, v: u8) {
        *self.p.add(self.n) = v;
        self.n += 1;
    }
    unsafe fn u16(&mut self, v: u16) {
        for b in v.to_le_bytes() {
            self.u8(b);
        }
    }
    unsafe fn u32(&mut self, v: u32) {
        for b in v.to_le_bytes() {
            self.u8(b);
        }
    }
    unsafe fn u64(&mut self, v: u64) {
        for b in v.to_le_bytes() {
            self.u8(b);
        }
    }
    unsafe fn bytes(&mut self, s: &[u8]) {
        for &b in s {
            self.u8(b);
        }
    }
    unsafe fn align8(&mut self) {
        while self.n % 8 != 0 {
            self.u8(0);
        }
    }
    unsafe fn set_u32(&mut self, at: usize, v: u32) {
        core::ptr::write_unaligned(self.p.add(at) as *mut u32, v);
    }
    unsafe fn tag_start(&mut self, ty: u32) -> usize {
        let at = self.n;
        self.u32(ty);
        self.u32(0);
        at
    }
    unsafe fn tag_end(&mut self, at: usize) {
        let size = (self.n - at) as u32;
        self.set_u32(at + 4, size);
        self.align8();
    }
}

unsafe fn alloc_below_4g(bs: &BootServices, pages: usize) -> u64 {
    let mut addr: u64 = 0xFFFF_FFFF;
    if (bs.allocate_pages)(ALLOCATE_MAX_ADDRESS, LOADER_DATA, pages, &mut addr) != SUCCESS {
        fail("AllocatePages failed");
    }
    core::ptr::write_bytes(addr as *mut u8, 0, pages * 4096);
    addr
}

fn efi_to_mb(t: u32) -> u32 {
    match t {
        // boot services code/data and conventional memory are free once boot services exit;
        // loader code/data (this loader, the kernel image, its tables, this info block) stay
        // reserved so the kernel does not hand them out
        3 | 4 | 7 => 1,
        9 => 3,
        10 => 4,
        8 => 5,
        _ => 2,
    }
}

#[unsafe(no_mangle)]
extern "efiapi" fn efi_main(image: Handle, st: *mut SystemTable) -> Status {
    unsafe { boot(image, &mut *st) }
}

unsafe fn boot(image: Handle, st: &mut SystemTable) -> ! {
    CON = st.con_out;
    let bs = &*st.boot;
    print("vibe-kernel UEFI loader\n");
    (bs.set_watchdog_timer)(0, 0, 0, core::ptr::null());

    // kernel header ("VIBEKRNL", entry, image start, load end, bss end), in the first 8 KiB
    let mut hdr = None;
    let mut i = 0;
    while i + 40 <= KERNEL.len().min(8192) {
        if &KERNEL[i..i + 8] == b"VIBEKRNL" {
            let q = |o: usize| u64::from_le_bytes(KERNEL[i + o..i + o + 8].try_into().unwrap());
            hdr = Some((q(8), q(16), q(24), q(32)));
            break;
        }
        i += 8;
    }
    let Some((entry, img_start, _load_end, bss_end)) = hdr else { fail("no VIBEKRNL header in the kernel image") };
    if img_start != LINK_PHYS {
        fail("kernel is not linked at 1 MiB");
    }
    let mem_size = (bss_end - img_start) as usize;

    // graphics
    let mut gop: *mut c_void = null_mut();
    let mut fb: Option<(u64, u32, u32, u32, u32)> = None;
    if (bs.locate_protocol)(&GOP_GUID, null_mut(), &mut gop) == SUCCESS && !gop.is_null() {
        let gop = gop as *mut Gop;
        let mode = &*(*gop).mode;
        for m in 0..mode.max_mode {
            let mut size = 0usize;
            let mut info: *mut GopModeInfo = null_mut();
            if ((*gop).query_mode)(gop, m, &mut size, &mut info) == SUCCESS {
                let inf = &*info;
                if inf.width == 1024 && inf.height == 768 && inf.pixel_format < 2 {
                    ((*gop).set_mode)(gop, m);
                    break;
                }
            }
        }
        let mode = &*(*gop).mode;
        let inf = &*mode.info;
        if inf.pixel_format < 2 {
            fb = Some((mode.fb_base, inf.pixels_per_scan_line * 4, inf.width, inf.height, inf.pixel_format));
        }
    }

    // place the kernel: base 2 MiB aligned, image at base + 1 MiB as linked
    let pages = (mem_size + (4 << 20)) / 4096;
    let region = alloc_below_4g(bs, pages);
    let base = (region + 0x1F_FFFF) & !0x1F_FFFF;
    let load = base + LINK_PHYS;
    core::ptr::copy_nonoverlapping(KERNEL.as_ptr(), load as *mut u8, KERNEL.len());
    core::ptr::write_bytes((load as usize + KERNEL.len()) as *mut u8, 0, mem_size.saturating_sub(KERNEL.len()));

    // bootstrap tables: pml4, pdpt low, 4 pd low, pdpt high, pd high
    let t = alloc_below_4g(bs, 8);
    let pml4 = t as *mut u64;
    let pdpt_lo = (t + 0x1000) as *mut u64;
    let pd_lo = (t + 0x2000) as *mut u64;
    let pdpt_hi = (t + 0x6000) as *mut u64;
    let pd_hi = (t + 0x7000) as *mut u64;
    *pml4 = (t + 0x1000) | 3;
    *pml4.add(256) = (t + 0x1000) | 3;
    *pml4.add(511) = (t + 0x6000) | 3;
    for g in 0..4 {
        *pdpt_lo.add(g) = (t + 0x2000 + g as u64 * 0x1000) | 3;
    }
    for e in 0..2048u64 {
        *pd_lo.add(e as usize) = (e << 21) | 0x83;
    }
    *pdpt_hi.add(510) = (t + 0x7000) | 3;
    for e in 0..512u64 {
        *pd_hi.add(e as usize) = (base + (e << 21)) | 0x83;
    }

    // Multiboot 2 info block; the memory map tag goes last, right before ExitBootServices
    let info = alloc_below_4g(bs, 16);
    let mut w = Writer { p: info as *mut u8, n: 8 };
    let at = w.tag_start(1);
    w.bytes(b"uefi\0");
    w.tag_end(at);
    let at = w.tag_start(2);
    w.bytes(b"vibe-kernel efi loader\0");
    w.tag_end(at);
    let at = w.tag_start(21);
    w.u32(load as u32);
    w.tag_end(at);
    let at = w.tag_start(12);
    w.u64(st as *mut SystemTable as u64);
    w.tag_end(at);
    if let Some((addr, pitch, width, height, fmt)) = fb {
        let at = w.tag_start(8);
        w.u64(addr);
        w.u32(pitch);
        w.u32(width);
        w.u32(height);
        w.u8(32);
        w.u8(1);
        w.u16(0);
        // format 0: red in byte 0; format 1: blue in byte 0
        let (r, b) = if fmt == 0 { (0, 16) } else { (16, 0) };
        w.bytes(&[r, 8, 8, 8, b, 8]);
        w.tag_end(at);
    }
    let mut rsdp: (*const u8, u32) = (core::ptr::null(), 0);
    for k in 0..st.n_config {
        let c = &*st.config.add(k);
        if c.guid == ACPI20_GUID {
            rsdp = (c.table as *const u8, 15);
        } else if c.guid == ACPI10_GUID && rsdp.1 == 0 {
            rsdp = (c.table as *const u8, 14);
        }
    }
    if !rsdp.0.is_null() {
        let at = w.tag_start(rsdp.1);
        let n = if rsdp.1 == 15 { 36 } else { 20 };
        w.bytes(core::slice::from_raw_parts(rsdp.0, n));
        w.tag_end(at);
    }

    let map_buf = alloc_below_4g(bs, 16) as *mut u8;
    let map_cap = 16 * 4096;
    print("vibe-kernel loader: exiting boot services\n");
    let mut key = 0usize;
    for _try in 0..4 {
        let mut size = map_cap;
        let mut desc_size = 0usize;
        let mut ver = 0u32;
        if (bs.get_memory_map)(&mut size, map_buf, &mut key, &mut desc_size, &mut ver) != SUCCESS {
            fail("GetMemoryMap failed");
        }
        let mut wm = Writer { p: w.p, n: w.n };
        let at = wm.tag_start(6);
        wm.u32(24);
        wm.u32(0);
        let mut d = 0;
        while d + desc_size <= size {
            let p = map_buf.add(d);
            let ty = core::ptr::read_unaligned(p as *const u32);
            let start = core::ptr::read_unaligned(p.add(8) as *const u64);
            let npages = core::ptr::read_unaligned(p.add(24) as *const u64);
            let kind = efi_to_mb(ty);
            let len = npages * 4096;
            // OVMF reports a hundred small runs; merging contiguous runs of the same
            // Multiboot type keeps the map short without losing anything
            let prev = wm.n - 24;
            if wm.n - at > 16
                && core::ptr::read_unaligned(wm.p.add(prev + 16) as *const u32) == kind
                && core::ptr::read_unaligned(wm.p.add(prev) as *const u64)
                    + core::ptr::read_unaligned(wm.p.add(prev + 8) as *const u64)
                    == start
            {
                let merged = core::ptr::read_unaligned(wm.p.add(prev + 8) as *const u64) + len;
                core::ptr::write_unaligned(wm.p.add(prev + 8) as *mut u64, merged);
            } else {
                wm.u64(start);
                wm.u64(len);
                wm.u32(kind);
                wm.u32(0);
            }
            d += desc_size;
        }
        wm.tag_end(at);
        wm.u32(0);
        wm.u32(8);
        let total = wm.n as u32;
        wm.set_u32(0, total);
        wm.set_u32(4, 0);
        if (bs.exit_boot_services)(image, key) == SUCCESS {
            core::arch::asm!(
                "cli",
                "mov cr3, {pml4}",
                "jmp {entry}",
                pml4 = in(reg) t,
                entry = in(reg) entry,
                in("edi") MB2_MAGIC,
                in("esi") info as u32,
                options(noreturn)
            );
        }
    }
    fail("ExitBootServices failed");
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    fail("panic");
}
