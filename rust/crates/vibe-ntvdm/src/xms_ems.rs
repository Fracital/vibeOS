// INT 2Fh Multiplex, XMS 3.0 (HIMEM.SYS: 64 MiB EMB + HMA + A20),
// and EMS 4.0 (INT 67h: 16 MiB expanded memory, 64 KiB page frame at 0xE000).

use std::collections::BTreeMap;
use crate::cpu::{Cpu, STUB_SEG, XMS_ENTRY_OFF};

pub const XMS_TOTAL_KB: u32 = 64 * 1024; // 64 MiB
pub const EMS_PAGE_SIZE: usize = 16 * 1024; // 16 KiB
pub const EMS_TOTAL_PAGES: u16 = 1024; // 16 MiB
pub const EMS_FRAME_SEG: u16 = 0xE000;
pub const EMS_PHYS_PAGES: usize = 4;

struct XmsBlock {
    data: Vec<u8>,
    lock_count: u8,
    base_addr: u32,
}

struct EmsHandle {
    pages: Vec<Vec<u8>>,
    name: [u8; 8],
}

#[derive(Clone, Copy, Default)]
struct EmsMapping {
    handle: u16,
    logical_page: u16,
    mapped: bool,
}

pub struct XmsEms {
    // XMS 3.0 state
    hma_allocated: bool,
    a20_local_count: i32,
    xms_blocks: BTreeMap<u16, XmsBlock>,
    xms_next_handle: u16,
    xms_used_kb: u32,

    // EMS 4.0 state
    ems_handles: BTreeMap<u16, EmsHandle>,
    ems_next_handle: u16,
    ems_used_pages: u16,
    ems_frame_map: [EmsMapping; EMS_PHYS_PAGES],
    ems_saved_maps: BTreeMap<u16, [EmsMapping; EMS_PHYS_PAGES]>,
}

impl Default for XmsEms {
    fn default() -> Self {
        Self::new()
    }
}

impl XmsEms {
    pub fn new() -> Self {
        let mut ems_handles = BTreeMap::new();
        // Handle 0 is the OS/system handle in EMS 4.0.
        ems_handles.insert(0, EmsHandle { pages: Vec::new(), name: *b"SYSTEM  " });
        Self {
            hma_allocated: false,
            a20_local_count: 0,
            xms_blocks: BTreeMap::new(),
            xms_next_handle: 1,
            xms_used_kb: 0,
            ems_handles,
            ems_next_handle: 1,
            ems_used_pages: 0,
            ems_frame_map: [EmsMapping::default(); EMS_PHYS_PAGES],
            ems_saved_maps: BTreeMap::new(),
        }
    }

    /// INT 2Fh Multiplex Interrupt handler.
    pub fn handle_int2f(&mut self, cpu: &mut Cpu) {
        match cpu.ax() {
            0x4300 => {
                // XMS installation check -> installed
                cpu.set_al(0x80);
            }
            0x4310 => {
                // Get XMS driver far-call entry point
                cpu.set_es(STUB_SEG);
                cpu.set_bx(XMS_ENTRY_OFF);
            }
            0x1600 => {
                // Windows enhanced mode check -> not running Windows
                cpu.set_al(0x00);
            }
            0x1680 => {
                // Release current VM timeslice
                cpu.set_al(0x00);
            }
            _ => {}
        }
    }

    // ========================================================================
    // XMS 3.0 Driver Entry Point
    // ========================================================================

    pub fn handle_xms(&mut self, cpu: &mut Cpu) {
        let func = cpu.ah();
        match func {
            0x00 => {
                // Get XMS version number
                cpu.set_ax(0x0300); // XMS 3.00
                cpu.set_bx(0x0309); // driver revision 3.09
                cpu.set_dx(0x0001); // HMA exists
            }
            0x01 => {
                // Request HMA
                if self.hma_allocated {
                    cpu.set_ax(0);
                    cpu.set_bl(0x91); // HMA already in use
                } else {
                    self.hma_allocated = true;
                    cpu.set_ax(1);
                }
            }
            0x02 => {
                // Release HMA
                if !self.hma_allocated {
                    cpu.set_ax(0);
                    cpu.set_bl(0x93); // HMA not allocated
                } else {
                    self.hma_allocated = false;
                    cpu.set_ax(1);
                }
            }
            0x03 => {
                // Global Enable A20
                cpu.a20_enabled = true;
                cpu.set_ax(1);
            }
            0x04 => {
                // Global Disable A20
                if self.a20_local_count <= 0 {
                    cpu.a20_enabled = false;
                }
                cpu.set_ax(1);
            }
            0x05 => {
                // Local Enable A20
                self.a20_local_count += 1;
                cpu.a20_enabled = true;
                cpu.set_ax(1);
            }
            0x06 => {
                // Local Disable A20
                self.a20_local_count = (self.a20_local_count - 1).max(0);
                if self.a20_local_count == 0 {
                    cpu.a20_enabled = false;
                }
                cpu.set_ax(1);
            }
            0x07 => {
                // Query A20
                cpu.set_ax(if cpu.a20_enabled { 1 } else { 0 });
                cpu.set_bl(0x00);
            }
            0x08 => {
                // Query Free Extended Memory (16-bit KB)
                let free_kb = XMS_TOTAL_KB.saturating_sub(self.xms_used_kb).min(0xFFFF) as u16;
                cpu.set_ax(free_kb);
                cpu.set_dx(free_kb);
                cpu.set_bl(if free_kb == 0 { 0xA0 } else { 0x00 });
            }
            0x09 => {
                // Allocate EMB (DX = size in KB)
                let req_kb = cpu.dx() as u32;
                let free_kb = XMS_TOTAL_KB.saturating_sub(self.xms_used_kb);
                if req_kb > free_kb {
                    cpu.set_ax(0);
                    cpu.set_bl(0xA0); // all extended memory allocated
                } else {
                    let handle = self.xms_next_handle;
                    self.xms_next_handle = self.xms_next_handle.wrapping_add(1).max(1);
                    let base_addr = 0x0011_0000u32.wrapping_add((handle as u32) << 16);
                    self.xms_blocks.insert(handle, XmsBlock {
                        data: vec![0u8; (req_kb as usize) * 1024],
                        lock_count: 0,
                        base_addr,
                    });
                    self.xms_used_kb += req_kb;
                    cpu.set_ax(1);
                    cpu.set_dx(handle);
                }
            }
            0x0A => {
                // Free EMB (DX = handle)
                let handle = cpu.dx();
                match self.xms_blocks.get(&handle) {
                    None => {
                        cpu.set_ax(0);
                        cpu.set_bl(0xA2); // invalid handle
                    }
                    Some(b) if b.lock_count > 0 => {
                        cpu.set_ax(0);
                        cpu.set_bl(0xAB); // handle is locked
                    }
                    Some(_) => {
                        if let Some(b) = self.xms_blocks.remove(&handle) {
                            self.xms_used_kb = self.xms_used_kb.saturating_sub((b.data.len() / 1024) as u32);
                        }
                        cpu.set_ax(1);
                    }
                }
            }
            0x0B => {
                // Move Extended Memory Block (DS:SI -> 16-byte ExtMemMoveStruct)
                let ds = cpu.ds();
                let si = cpu.si();
                let raw = cpu.read_bytes(ds, si, 16);
                let len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
                let src_handle = u16::from_le_bytes([raw[4], raw[5]]);
                let src_off = u32::from_le_bytes([raw[6], raw[7], raw[8], raw[9]]);
                let dst_handle = u16::from_le_bytes([raw[10], raw[11]]);
                let dst_off = u32::from_le_bytes([raw[12], raw[13], raw[14], raw[15]]);

                if (len & 1) != 0 {
                    cpu.set_ax(0);
                    cpu.set_bl(0xA7); // invalid length (must be even)
                    return;
                }

                // Read source bytes
                let src_bytes = if src_handle == 0 {
                    let off = (src_off & 0xFFFF) as u16;
                    let seg = (src_off >> 16) as u16;
                    cpu.read_bytes(seg, off, len)
                } else {
                    match self.xms_blocks.get(&src_handle) {
                        None => { cpu.set_ax(0); cpu.set_bl(0xA3); return; }
                        Some(b) => {
                            let s = src_off as usize;
                            if s.saturating_add(len) > b.data.len() {
                                cpu.set_ax(0); cpu.set_bl(0xA4); return;
                            }
                            b.data[s..s + len].to_vec()
                        }
                    }
                };

                // Write destination bytes
                if dst_handle == 0 {
                    let off = (dst_off & 0xFFFF) as u16;
                    let seg = (dst_off >> 16) as u16;
                    cpu.write_bytes(seg, off, &src_bytes);
                } else {
                    match self.xms_blocks.get_mut(&dst_handle) {
                        None => { cpu.set_ax(0); cpu.set_bl(0xA5); return; }
                        Some(b) => {
                            let d = dst_off as usize;
                            if d.saturating_add(len) > b.data.len() {
                                cpu.set_ax(0); cpu.set_bl(0xA6); return;
                            }
                            b.data[d..d + len].copy_from_slice(&src_bytes);
                        }
                    }
                }
                cpu.set_ax(1);
            }
            0x0C => {
                // Lock EMB
                let handle = cpu.dx();
                match self.xms_blocks.get_mut(&handle) {
                    None => { cpu.set_ax(0); cpu.set_bl(0xA2); }
                    Some(b) => {
                        b.lock_count = b.lock_count.saturating_add(1);
                        cpu.set_ax(1);
                        cpu.set_dx((b.base_addr >> 16) as u16);
                        cpu.set_bx(b.base_addr as u16);
                    }
                }
            }
            0x0D => {
                // Unlock EMB
                let handle = cpu.dx();
                match self.xms_blocks.get_mut(&handle) {
                    None => { cpu.set_ax(0); cpu.set_bl(0xA2); }
                    Some(b) if b.lock_count == 0 => { cpu.set_ax(0); cpu.set_bl(0xAA); }
                    Some(b) => {
                        b.lock_count -= 1;
                        cpu.set_ax(1);
                    }
                }
            }
            0x0E => {
                // Get EMB Handle Information
                let handle = cpu.dx();
                match self.xms_blocks.get(&handle) {
                    None => { cpu.set_ax(0); cpu.set_bl(0xA2); }
                    Some(b) => {
                        let free_handles = 128usize.saturating_sub(self.xms_blocks.len()) as u8;
                        cpu.set_ax(1);
                        cpu.set_bh(b.lock_count);
                        cpu.set_bl(free_handles);
                        cpu.set_dx((b.data.len() / 1024).min(0xFFFF) as u16);
                    }
                }
            }
            0x0F => {
                // Reallocate EMB (DX=handle, BX=new size in KB)
                let handle = cpu.dx();
                let new_kb = cpu.bx() as u32;
                let Some(b) = self.xms_blocks.get(&handle) else {
                    cpu.set_ax(0); cpu.set_bl(0xA2); return;
                };
                if b.lock_count > 0 {
                    cpu.set_ax(0); cpu.set_bl(0xAB); return;
                }
                let old_kb = (b.data.len() / 1024) as u32;
                let free_kb = XMS_TOTAL_KB.saturating_sub(self.xms_used_kb) + old_kb;
                if new_kb > free_kb {
                    cpu.set_ax(0); cpu.set_bl(0xA0); return;
                }
                if let Some(b) = self.xms_blocks.get_mut(&handle) {
                    b.data.resize((new_kb as usize) * 1024, 0);
                }
                self.xms_used_kb = self.xms_used_kb - old_kb + new_kb;
                cpu.set_ax(1);
            }
            0x10 => {
                // Request UMB (none available via HIMEM)
                cpu.set_ax(0);
                cpu.set_bl(0xB1);
                cpu.set_dx(0);
            }
            _ => {
                cpu.set_ax(0);
                cpu.set_bl(0x80); // function not implemented
            }
        }
    }

    // ========================================================================
    // EMS 4.0 (INT 67h)
    // ========================================================================

    fn ems_sync_out_phys(&mut self, cpu: &Cpu, phys_idx: usize) {
        let m = self.ems_frame_map[phys_idx];
        if m.mapped {
            if let Some(h) = self.ems_handles.get_mut(&m.handle) {
                if let Some(page) = h.pages.get_mut(m.logical_page as usize) {
                    let frame_off = ((EMS_FRAME_SEG as usize) << 4) + phys_idx * EMS_PAGE_SIZE;
                    page.copy_from_slice(&cpu.ram[frame_off..frame_off + EMS_PAGE_SIZE]);
                }
            }
        }
    }

    fn ems_map_page(&mut self, cpu: &mut Cpu, phys_idx: usize, handle: u16, logical_page: u16) -> u8 {
        if phys_idx >= EMS_PHYS_PAGES {
            return 0x8B; // physical page out of range
        }
        // Flush previous page contents back to backing store
        self.ems_sync_out_phys(cpu, phys_idx);

        if logical_page == 0xFFFF {
            self.ems_frame_map[phys_idx] = EmsMapping::default();
            return 0x00;
        }

        let Some(h) = self.ems_handles.get(&handle) else {
            return 0x83; // invalid handle
        };
        let Some(page) = h.pages.get(logical_page as usize) else {
            return 0x8A; // logical page out of range
        };

        let frame_off = ((EMS_FRAME_SEG as usize) << 4) + phys_idx * EMS_PAGE_SIZE;
        cpu.ram[frame_off..frame_off + EMS_PAGE_SIZE].copy_from_slice(page);
        self.ems_frame_map[phys_idx] = EmsMapping {
            handle,
            logical_page,
            mapped: true,
        };
        0x00
    }

    pub fn handle_int67(&mut self, cpu: &mut Cpu) {
        let ah = cpu.ah();
        match ah {
            0x40 => {
                // Get Manager Status
                cpu.set_ah(0x00);
            }
            0x41 => {
                // Get Page Frame Segment
                cpu.set_bx(EMS_FRAME_SEG);
                cpu.set_ah(0x00);
            }
            0x42 => {
                // Get Unallocated Page Count
                let free = EMS_TOTAL_PAGES.saturating_sub(self.ems_used_pages);
                cpu.set_bx(free);
                cpu.set_dx(EMS_TOTAL_PAGES);
                cpu.set_ah(0x00);
            }
            0x43 => {
                // Allocate Pages (BX = count -> DX = handle)
                let count = cpu.bx();
                if count == 0 {
                    cpu.set_ah(0x89); // zero pages
                    return;
                }
                let free = EMS_TOTAL_PAGES.saturating_sub(self.ems_used_pages);
                if count > free {
                    cpu.set_ah(0x88); // not enough unallocated pages
                    return;
                }
                let handle = self.ems_next_handle;
                self.ems_next_handle = self.ems_next_handle.wrapping_add(1).max(1);
                let mut pages = Vec::with_capacity(count as usize);
                for _ in 0..count {
                    pages.push(vec![0u8; EMS_PAGE_SIZE]);
                }
                self.ems_handles.insert(handle, EmsHandle { pages, name: [0; 8] });
                self.ems_used_pages += count;
                cpu.set_dx(handle);
                cpu.set_ah(0x00);
            }
            0x44 => {
                // Map/Unmap Handle Page (AL=phys, BX=logical, DX=handle)
                let err = self.ems_map_page(cpu, cpu.al() as usize, cpu.dx(), cpu.bx());
                cpu.set_ah(err);
            }
            0x45 => {
                // Deallocate Pages (DX = handle)
                let handle = cpu.dx();
                if handle == 0 {
                    cpu.set_ah(0x00);
                    return;
                }
                for p in 0..EMS_PHYS_PAGES {
                    if self.ems_frame_map[p].mapped && self.ems_frame_map[p].handle == handle {
                        self.ems_frame_map[p] = EmsMapping::default();
                    }
                }
                if let Some(h) = self.ems_handles.remove(&handle) {
                    self.ems_used_pages = self.ems_used_pages.saturating_sub(h.pages.len() as u16);
                    self.ems_saved_maps.remove(&handle);
                    cpu.set_ah(0x00);
                } else {
                    cpu.set_ah(0x83);
                }
            }
            0x46 => {
                // Get EMM Version (EMS 4.0)
                cpu.set_al(0x40);
                cpu.set_ah(0x00);
            }
            0x47 => {
                // Save Page Map (DX = handle)
                let handle = cpu.dx();
                if !self.ems_handles.contains_key(&handle) {
                    cpu.set_ah(0x83);
                    return;
                }
                for p in 0..EMS_PHYS_PAGES {
                    self.ems_sync_out_phys(cpu, p);
                }
                self.ems_saved_maps.insert(handle, self.ems_frame_map);
                cpu.set_ah(0x00);
            }
            0x48 => {
                // Restore Page Map (DX = handle)
                let handle = cpu.dx();
                let Some(saved) = self.ems_saved_maps.remove(&handle) else {
                    cpu.set_ah(0x8E); // no page map saved
                    return;
                };
                for p in 0..EMS_PHYS_PAGES {
                    if saved[p].mapped {
                        let _ = self.ems_map_page(cpu, p, saved[p].handle, saved[p].logical_page);
                    } else {
                        let _ = self.ems_map_page(cpu, p, 0, 0xFFFF);
                    }
                }
                cpu.set_ah(0x00);
            }
            0x4B => {
                // Get Handle Count
                cpu.set_bx(self.ems_handles.len() as u16);
                cpu.set_ah(0x00);
            }
            0x4C => {
                // Get Handle Pages
                match self.ems_handles.get(&cpu.dx()) {
                    Some(h) => { cpu.set_bx(h.pages.len() as u16); cpu.set_ah(0x00); }
                    None => cpu.set_ah(0x83),
                }
            }
            0x4D => {
                // Get All Handle Pages (ES:DI)
                let es = cpu.es();
                let mut di = cpu.di();
                for (&h_id, h) in &self.ems_handles {
                    cpu.write_u16(es, di, h_id);
                    cpu.write_u16(es, di.wrapping_add(2), h.pages.len() as u16);
                    di = di.wrapping_add(4);
                }
                cpu.set_bx(self.ems_handles.len() as u16);
                cpu.set_ah(0x00);
            }
            0x51 => {
                // Reallocate Pages (DX=handle, BX=new page count)
                let handle = cpu.dx();
                let new_count = cpu.bx();
                let Some(old_count) = self.ems_handles.get(&handle).map(|h| h.pages.len() as u16) else {
                    cpu.set_ah(0x83);
                    return;
                };
                let avail = EMS_TOTAL_PAGES.saturating_sub(self.ems_used_pages) + old_count;
                if new_count > avail {
                    cpu.set_ah(0x88);
                    return;
                }
                if let Some(h) = self.ems_handles.get_mut(&handle) {
                    h.pages.resize_with(new_count as usize, || vec![0u8; EMS_PAGE_SIZE]);
                }
                self.ems_used_pages = self.ems_used_pages - old_count + new_count;
                cpu.set_bx(new_count);
                cpu.set_ah(0x00);
            }
            0x53 => {
                // Get/Set Handle Name (AL=0 get to ES:DI, AL=1 set from DS:SI)
                let handle = cpu.dx();
                match cpu.al() {
                    0 => {
                        if let Some(h) = self.ems_handles.get(&handle) {
                            let es = cpu.es();
                            let di = cpu.di();
                            cpu.write_bytes(es, di, &h.name);
                            cpu.set_ah(0x00);
                        } else {
                            cpu.set_ah(0x83);
                        }
                    }
                    1 => {
                        let ds = cpu.ds();
                        let si = cpu.si();
                        let raw = cpu.read_bytes(ds, si, 8);
                        if let Some(h) = self.ems_handles.get_mut(&handle) {
                            h.name.copy_from_slice(&raw);
                            cpu.set_ah(0x00);
                        } else {
                            cpu.set_ah(0x83);
                        }
                    }
                    _ => cpu.set_ah(0x8F),
                }
            }
            0x58 => {
                // Get Mappable Physical Address Array
                match cpu.al() {
                    0 => {
                        let es = cpu.es();
                        let mut di = cpu.di();
                        for p in 0..EMS_PHYS_PAGES {
                            cpu.write_u16(es, di, EMS_FRAME_SEG + (p as u16) * 0x0400);
                            cpu.write_u16(es, di.wrapping_add(2), p as u16);
                            di = di.wrapping_add(4);
                        }
                        cpu.set_cx(EMS_PHYS_PAGES as u16);
                        cpu.set_ah(0x00);
                    }
                    1 => {
                        cpu.set_cx(EMS_PHYS_PAGES as u16);
                        cpu.set_ah(0x00);
                    }
                    _ => cpu.set_ah(0x8F),
                }
            }
            _ => {
                cpu.set_ah(0x84); // undefined function
            }
        }
    }
}
