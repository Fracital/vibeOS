// Complete MS-DOS 3.00-6.22 kernel:
// - Real MCB chain (0x4D / 0x5A) with coalescing, strategies (58h), and UMB linking
// - Full PSP layout (0x00..0xFF)
// - COM and MZ EXE loader (relocations, min/max paras, -h load-high, overlays, nested 4Bh EXEC)
// - INT 21h 0x00..0x71: Console, Disk, FCB, DTA, IVT, Date/Time, Version, Dirs, Handles,
//   FindFirst/FindNext, IOCTL, Extended Open, Win95 LFN (71h).

use std::collections::BTreeMap;
use crate::bios::{Bios, Console};
use crate::cpu::{Cpu, CPM_ENTRY_OFF, STUB_SEG};
use crate::vfs::{
    dos_wildcard_match, normalize_dos_path, split_dir_and_name, to_short_83, DirEntry, OpenMode,
    Vfs, ATTR_DIR, ATTR_VOLUME,
};

pub const MEM_TOP_SEG: u16 = 0xA000; // 640 KiB top of conventional RAM
pub const LIST_OF_LISTS_SEG: u16 = 0x0050;
pub const LIST_OF_LISTS_OFF: u16 = 0x00B0;
pub const INDOS_FLAG_SEG: u16 = 0x0050;
pub const INDOS_FLAG_OFF: u16 = 0x0080;

#[derive(Debug, Clone)]
enum HandleTarget {
    StdIn,
    StdOut,
    StdErr,
    StdAux,
    StdPrn,
    Nul,
    VfsFile { vfs_id: usize },
}

#[derive(Debug, Clone)]
struct SearchState {
    entries: Vec<DirEntry>,
    index: usize,
}

#[derive(Debug, Clone)]
struct SavedProcess {
    psp: u16,
    dta_seg: u16,
    dta_off: u16,
    regs: [u16; 8],
    segs: [u16; 4],
    ip: u16,
    flags: u16,
}

#[derive(Debug, Clone)]
struct FcbFile {
    vfs_id: usize,
    size: u32,
}

pub struct DosKernel {
    pub dos_major: u8,
    pub dos_minor: u8,
    pub first_mcb_seg: u16,
    pub current_psp: u16,
    pub dta_seg: u16,
    pub dta_off: u16,
    pub current_drive: u8, // 2 = C:
    pub current_dir: String,
    pub verify_flag: bool,
    pub break_flag: bool,
    pub switchar: u8,
    pub alloc_strategy: u16,
    pub umb_linked: bool,
    pub last_error: u16,
    pub last_child_exit: u16,
    pub exited: bool,
    pub exit_code: u8,
    pub load_high: bool,
    pub fill_memory_blocks: bool,
    pub env_vars: Vec<String>,

    handles: BTreeMap<u16, HandleTarget>,
    next_handle: u16,
    fcb_files: BTreeMap<usize, FcbFile>, // keyed by FCB linear address
    searches: BTreeMap<u32, SearchState>, // keyed by DTA linear address
    lfn_searches: BTreeMap<u16, SearchState>,
    next_lfn_handle: u16,
    process_stack: Vec<SavedProcess>,
}

impl Default for DosKernel {
    fn default() -> Self {
        Self::new()
    }
}

impl DosKernel {
    pub fn new() -> Self {
        let mut handles = BTreeMap::new();
        handles.insert(0, HandleTarget::StdIn);
        handles.insert(1, HandleTarget::StdOut);
        handles.insert(2, HandleTarget::StdErr);
        handles.insert(3, HandleTarget::StdAux);
        handles.insert(4, HandleTarget::StdPrn);

        Self {
            dos_major: 6,
            dos_minor: 22,
            first_mcb_seg: 0x0100,
            current_psp: 0x0101,
            dta_seg: 0x0101,
            dta_off: 0x0080,
            current_drive: 2, // C:
            current_dir: "\\".to_string(),
            verify_flag: false,
            break_flag: false,
            switchar: b'/',
            alloc_strategy: 0,
            umb_linked: false,
            last_error: 0,
            last_child_exit: 0,
            exited: false,
            exit_code: 0,
            load_high: false,
            fill_memory_blocks: false,
            env_vars: vec![
                "PATH=C:\\".to_string(),
                "COMSPEC=C:\\COMMAND.COM".to_string(),
                "PROMPT=$P$G".to_string(),
            ],
            handles,
            next_handle: 5,
            fcb_files: BTreeMap::new(),
            searches: BTreeMap::new(),
            lfn_searches: BTreeMap::new(),
            next_lfn_handle: 1,
            process_stack: Vec::new(),
        }
    }

    /// Initialize MCB chain and DOS List of Lists in guest RAM.
    pub fn init_memory(&mut self, cpu: &mut Cpu) {
        self.first_mcb_seg = if self.load_high { 0x1010 } else { 0x0100 };
        let total_paras = MEM_TOP_SEG.saturating_sub(self.first_mcb_seg + 1);
        self.write_mcb(cpu, self.first_mcb_seg, b'Z', 0x0000, total_paras, b"FREE    ");

        // List of Lists: word at [ES:BX - 2] = first MCB segment
        cpu.write_u16(LIST_OF_LISTS_SEG, LIST_OF_LISTS_OFF.wrapping_sub(2), self.first_mcb_seg);
        // InDOS flag = 0
        cpu.write_u8(INDOS_FLAG_SEG, INDOS_FLAG_OFF, 0);
    }

    // ========================================================================
    // Real MCB Allocator (0x4D / 0x5A)
    // ========================================================================

    fn write_mcb(&self, cpu: &mut Cpu, seg: u16, kind: u8, owner: u16, size: u16, name: &[u8; 8]) {
        cpu.write_u8(seg, 0, kind);
        cpu.write_u16(seg, 1, owner);
        cpu.write_u16(seg, 3, size);
        cpu.write_bytes(seg, 8, name);
    }

    fn read_mcb(&self, cpu: &Cpu, seg: u16) -> Option<(u8, u16, u16)> {
        let kind = cpu.read_u8(seg, 0);
        if kind != b'M' && kind != b'Z' {
            return None;
        }
        let owner = cpu.read_u16(seg, 1);
        let size = cpu.read_u16(seg, 3);
        Some((kind, owner, size))
    }

    fn coalesce_free_mcbs(&self, cpu: &mut Cpu) {
        let mut cur = self.first_mcb_seg;
        for _ in 0..1024 {
            let Some((kind, owner, size)) = self.read_mcb(cpu, cur) else { break; };
            if kind == b'Z' { break; }
            let next = cur.wrapping_add(size).wrapping_add(1);
            if owner == 0 {
                if let Some((n_kind, n_owner, n_size)) = self.read_mcb(cpu, next) {
                    if n_owner == 0 {
                        let merged = size.saturating_add(n_size).saturating_add(1);
                        self.write_mcb(cpu, cur, n_kind, 0, merged, b"FREE    ");
                        continue;
                    }
                }
            }
            cur = next;
        }
    }

    pub fn mcb_alloc(&mut self, cpu: &mut Cpu, req_paras: u16, owner: u16) -> Result<u16, u16> {
        self.coalesce_free_mcbs(cpu);
        let strategy = self.alloc_strategy & 0x03;
        let mut best: Option<(u16, u8, u16)> = None;
        let mut largest_free: u16 = 0;

        let mut cur = self.first_mcb_seg;
        for _ in 0..1024 {
            let Some((kind, own, size)) = self.read_mcb(cpu, cur) else { break; };
            if own == 0 {
                if size > largest_free {
                    largest_free = size;
                }
                if size >= req_paras {
                    match strategy {
                        0 => {
                            // First fit
                            best = Some((cur, kind, size));
                            break;
                        }
                        1 => {
                            // Best fit
                            if best.map(|(_, _, bsz)| size < bsz).unwrap_or(true) {
                                best = Some((cur, kind, size));
                            }
                        }
                        _ => {
                            // Last fit
                            best = Some((cur, kind, size));
                        }
                    }
                }
            }
            if kind == b'Z' { break; }
            cur = cur.wrapping_add(size).wrapping_add(1);
        }

        let Some((mcb_seg, kind, avail)) = best else {
            return Err(largest_free);
        };

        if avail > req_paras {
            if strategy == 2 && avail > req_paras + 1 {
                // Allocate from top of free block for last-fit
                let free_size = avail - req_paras - 1;
                let alloc_mcb = mcb_seg.wrapping_add(free_size).wrapping_add(1);
                self.write_mcb(cpu, mcb_seg, b'M', 0, free_size, b"FREE    ");
                self.write_mcb(cpu, alloc_mcb, kind, owner, req_paras, b"APP     ");
                return Ok(alloc_mcb + 1);
            }
            let rem = avail - req_paras - 1;
            let next_mcb = mcb_seg.wrapping_add(req_paras).wrapping_add(1);
            self.write_mcb(cpu, mcb_seg, b'M', owner, req_paras, b"APP     ");
            self.write_mcb(cpu, next_mcb, kind, 0, rem, b"FREE    ");
        } else {
            self.write_mcb(cpu, mcb_seg, kind, owner, avail, b"APP     ");
        }

        let data_seg = mcb_seg + 1;
        if self.fill_memory_blocks {
            let base = (data_seg as usize) << 4;
            let len = (req_paras as usize) * 16;
            if base + len <= cpu.ram.len() {
                cpu.ram[base..base + len].fill(0x00);
            }
        }
        Ok(data_seg)
    }

    pub fn mcb_free(&mut self, cpu: &mut Cpu, data_seg: u16) -> Result<(), u16> {
        if data_seg <= self.first_mcb_seg {
            return Err(9); // invalid memory block address
        }
        let mcb_seg = data_seg - 1;
        let Some((kind, _, size)) = self.read_mcb(cpu, mcb_seg) else {
            return Err(9);
        };
        self.write_mcb(cpu, mcb_seg, kind, 0, size, b"FREE    ");
        self.coalesce_free_mcbs(cpu);
        Ok(())
    }

    pub fn mcb_resize(&mut self, cpu: &mut Cpu, data_seg: u16, new_paras: u16) -> Result<(), (u16, u16)> {
        if data_seg <= self.first_mcb_seg {
            return Err((9, 0));
        }
        self.coalesce_free_mcbs(cpu);
        let mcb_seg = data_seg - 1;
        let Some((kind, owner, cur_size)) = self.read_mcb(cpu, mcb_seg) else {
            return Err((9, 0));
        };

        if new_paras == cur_size {
            return Ok(());
        }
        if new_paras < cur_size {
            // Shrink block and split remainder into a free MCB
            let rem = cur_size - new_paras - 1;
            let next_mcb = mcb_seg.wrapping_add(new_paras).wrapping_add(1);
            self.write_mcb(cpu, mcb_seg, b'M', owner, new_paras, b"APP     ");
            self.write_mcb(cpu, next_mcb, kind, 0, rem, b"FREE    ");
            self.coalesce_free_mcbs(cpu);
            return Ok(());
        }

        // Grow into adjacent free block if available
        if kind == b'M' {
            let next_mcb = mcb_seg.wrapping_add(cur_size).wrapping_add(1);
            if let Some((n_kind, n_owner, n_size)) = self.read_mcb(cpu, next_mcb) {
                if n_owner == 0 {
                    let max_avail = cur_size.saturating_add(n_size).saturating_add(1);
                    if new_paras <= max_avail {
                        if new_paras < max_avail {
                            let rem = max_avail - new_paras - 1;
                            let split_mcb = mcb_seg.wrapping_add(new_paras).wrapping_add(1);
                            self.write_mcb(cpu, mcb_seg, b'M', owner, new_paras, b"APP     ");
                            self.write_mcb(cpu, split_mcb, n_kind, 0, rem, b"FREE    ");
                        } else {
                            self.write_mcb(cpu, mcb_seg, n_kind, owner, max_avail, b"APP     ");
                        }
                        return Ok(());
                    }
                    return Err((8, max_avail)); // insufficient memory
                }
            }
        }
        Err((8, cur_size))
    }

    pub fn mcb_free_by_owner(&mut self, cpu: &mut Cpu, owner: u16) {
        let mut cur = self.first_mcb_seg;
        for _ in 0..1024 {
            let Some((kind, own, size)) = self.read_mcb(cpu, cur) else { break; };
            if own == owner {
                self.write_mcb(cpu, cur, kind, 0, size, b"FREE    ");
            }
            if kind == b'Z' { break; }
            cur = cur.wrapping_add(size).wrapping_add(1);
        }
        self.coalesce_free_mcbs(cpu);
    }

    // ========================================================================
    // Environment & PSP & COM/MZ EXE Loader
    // ========================================================================

    fn allocate_environment(&mut self, cpu: &mut Cpu, prog_path: &str, owner_hint: u16) -> Result<u16, u16> {
        let mut buf = Vec::new();
        for var in &self.env_vars {
            buf.extend_from_slice(var.as_bytes());
            buf.push(0);
        }
        if buf.is_empty() {
            buf.push(0);
        }
        buf.push(0); // end of environment block
        buf.extend_from_slice(&1u16.to_le_bytes()); // string count = 1
        buf.extend_from_slice(prog_path.as_bytes());
        buf.push(0);

        let paras = ((buf.len() + 15) / 16).max(16) as u16;
        let seg = self.mcb_alloc(cpu, paras, owner_hint)?;
        cpu.write_bytes(seg, 0, &buf);
        Ok(seg)
    }

    fn build_psp(&self, cpu: &mut Cpu, psp_seg: u16, env_seg: u16, mem_top: u16, parent_psp: u16, cmd_tail: &str) {
        // Clear 256-byte PSP
        cpu.write_bytes(psp_seg, 0, &[0u8; 256]);
        // 0x00: INT 20h
        cpu.write_u8(psp_seg, 0x00, 0xCD);
        cpu.write_u8(psp_seg, 0x01, 0x20);
        // 0x02: Top of memory segment
        cpu.write_u16(psp_seg, 0x02, mem_top);
        // 0x05: CALL FAR CP/M entry
        cpu.write_u8(psp_seg, 0x05, 0x9A);
        cpu.write_u16(psp_seg, 0x06, CPM_ENTRY_OFF);
        cpu.write_u16(psp_seg, 0x08, STUB_SEG);
        // 0x0A..0x16: INT 22h, 23h, 24h vectors
        for (i, iv) in [0x22u16, 0x23, 0x24].iter().enumerate() {
            let off = cpu.read_u16(0, iv * 4);
            let seg = cpu.read_u16(0, iv * 4 + 2);
            cpu.write_u16(psp_seg, 0x0A + (i as u16) * 4, off);
            cpu.write_u16(psp_seg, 0x0C + (i as u16) * 4, seg);
        }
        // 0x16: Parent PSP
        cpu.write_u16(psp_seg, 0x16, parent_psp);
        // 0x18..0x2C: Job File Table (20 bytes)
        let mut jft = [0xFFu8; 20];
        jft[0] = 0; jft[1] = 1; jft[2] = 2; jft[3] = 3; jft[4] = 4;
        cpu.write_bytes(psp_seg, 0x18, &jft);
        // 0x2C: Environment segment
        cpu.write_u16(psp_seg, 0x2C, env_seg);
        // 0x32: JFT size & far pointer
        cpu.write_u16(psp_seg, 0x32, 20);
        cpu.write_u16(psp_seg, 0x34, 0x0018);
        cpu.write_u16(psp_seg, 0x36, psp_seg);
        // 0x50: INT 21h; RETF
        cpu.write_bytes(psp_seg, 0x50, &[0xCD, 0x21, 0xCB]);

        // 0x5C & 0x6C: Default FCB1 & FCB2 parsed from first two arguments
        let mut args_iter = cmd_tail.split_whitespace();
        let fcb1 = parse_fcb_bytes(args_iter.next().unwrap_or(""));
        let fcb2 = parse_fcb_bytes(args_iter.next().unwrap_or(""));
        cpu.write_bytes(psp_seg, 0x5C, &fcb1);
        cpu.write_bytes(psp_seg, 0x6C, &fcb2);

        // 0x80: Command tail (length byte + chars + 0x0D)
        let tail_bytes = cmd_tail.as_bytes();
        let len = tail_bytes.len().min(126);
        cpu.write_u8(psp_seg, 0x80, len as u8);
        cpu.write_bytes(psp_seg, 0x81, &tail_bytes[..len]);
        cpu.write_u8(psp_seg, 0x81 + (len as u16), 0x0D);
    }

    /// Load a COM or MZ EXE binary into guest memory and configure CPU registers.
    pub fn load_program(
        &mut self,
        cpu: &mut Cpu,
        data: &[u8],
        prog_path: &str,
        cmd_tail: &str,
        parent_psp: u16,
    ) -> Result<u16, String> {
        let is_mz = data.len() >= 28
            && ((data[0] == b'M' && data[1] == b'Z') || (data[0] == b'Z' && data[1] == b'M'));

        let env_seg = self
            .allocate_environment(cpu, prog_path, 0x0008)
            .map_err(|_| "Out of conventional memory for environment".to_string())?;

        // Find largest free block
        let largest = match self.mcb_alloc(cpu, 0xFFFF, 0x0008) {
            Ok(seg) => {
                let _ = self.mcb_free(cpu, seg);
                0xFFFF
            }
            Err(max_avail) => max_avail,
        };

        if is_mz {
            let bytes_last = u16::from_le_bytes([data[2], data[3]]) as usize;
            let blocks = u16::from_le_bytes([data[4], data[5]]) as usize;
            let num_relocs = u16::from_le_bytes([data[6], data[7]]) as usize;
            let header_paras = u16::from_le_bytes([data[8], data[9]]) as usize;
            let min_extra = u16::from_le_bytes([data[10], data[11]]);
            let max_extra = u16::from_le_bytes([data[12], data[13]]);
            let rel_ss = u16::from_le_bytes([data[14], data[15]]);
            let init_sp = u16::from_le_bytes([data[16], data[17]]);
            let init_ip = u16::from_le_bytes([data[20], data[21]]);
            let rel_cs = u16::from_le_bytes([data[22], data[23]]);
            let reloc_off = u16::from_le_bytes([data[24], data[25]]) as usize;

            let header_bytes = header_paras * 16;
            let total_file_bytes = if blocks == 0 {
                data.len()
            } else if bytes_last == 0 {
                blocks * 512
            } else {
                (blocks - 1) * 512 + bytes_last
            }
            .min(data.len());

            if header_bytes > total_file_bytes {
                return Err("Invalid MZ header size".to_string());
            }
            let image = &data[header_bytes..total_file_bytes];
            let image_paras = ((image.len() + 15) / 16) as u16;
            let min_paras = 16u16.saturating_add(image_paras).saturating_add(min_extra);
            let want_paras = if max_extra == 0xFFFF {
                largest
            } else {
                16u16.saturating_add(image_paras).saturating_add(max_extra).min(largest)
            }
            .max(min_paras);

            let psp_seg = self
                .mcb_alloc(cpu, want_paras, 0x0008)
                .map_err(|avail| format!("Insufficient memory for EXE: need {want_paras} paras, have {avail}"))?;
            // Set MCB owner to self (psp_seg) for both env and program
            cpu.write_u16(env_seg - 1, 1, psp_seg);
            cpu.write_u16(psp_seg - 1, 1, psp_seg);

            let load_seg = psp_seg + 16;
            let mem_top = psp_seg.saturating_add(want_paras);
            self.build_psp(cpu, psp_seg, env_seg, mem_top, parent_psp, cmd_tail);

            // Copy load module to load_seg:0000
            let dst = (load_seg as usize) << 4;
            if dst + image.len() > cpu.ram.len() {
                return Err("EXE image exceeds conventional RAM".to_string());
            }
            cpu.ram[dst..dst + image.len()].copy_from_slice(image);

            // Apply relocations
            for i in 0..num_relocs {
                let off_pos = reloc_off + i * 4;
                if off_pos + 4 > data.len() { break; }
                let r_off = u16::from_le_bytes([data[off_pos], data[off_pos + 1]]);
                let r_seg = u16::from_le_bytes([data[off_pos + 2], data[off_pos + 3]]);
                let seg = load_seg.wrapping_add(r_seg);
                let cur = cpu.read_u16(seg, r_off);
                cpu.write_u16(seg, r_off, cur.wrapping_add(load_seg));
            }

            cpu.set_ds(psp_seg);
            cpu.set_es(psp_seg);
            cpu.set_ss(load_seg.wrapping_add(rel_ss));
            cpu.set_sp(init_sp);
            cpu.set_cs(load_seg.wrapping_add(rel_cs));
            cpu.ip = init_ip;
            cpu.set_ax(0);
            cpu.set_bx(0);
            cpu.set_cx(0x00FF);
            cpu.set_dx(psp_seg);
            cpu.set_si(init_ip);
            cpu.set_di(init_sp);
            cpu.set_bp(0x091C);
            cpu.if_ = true;

            self.current_psp = psp_seg;
            self.dta_seg = psp_seg;
            self.dta_off = 0x0080;
            Ok(psp_seg)
        } else {
            // COM file: allocate all largest free memory
            let min_paras = 16u16.saturating_add(((data.len() + 15) / 16) as u16).max(0x1000);
            let alloc_paras = largest.max(min_paras);
            let psp_seg = self
                .mcb_alloc(cpu, alloc_paras, 0x0008)
                .map_err(|avail| format!("Insufficient memory for COM: need {alloc_paras} paras, have {avail}"))?;
            cpu.write_u16(env_seg - 1, 1, psp_seg);
            cpu.write_u16(psp_seg - 1, 1, psp_seg);

            let mem_top = psp_seg.saturating_add(alloc_paras);
            self.build_psp(cpu, psp_seg, env_seg, mem_top, parent_psp, cmd_tail);

            let dst = ((psp_seg as usize) << 4) + 0x0100;
            let copy_len = data.len().min(0xFF00);
            if dst + copy_len > cpu.ram.len() {
                return Err("COM image exceeds conventional RAM".to_string());
            }
            cpu.ram[dst..dst + copy_len].copy_from_slice(&data[..copy_len]);

            cpu.set_ds(psp_seg);
            cpu.set_es(psp_seg);
            cpu.set_ss(psp_seg);
            cpu.set_cs(psp_seg);
            cpu.ip = 0x0100;
            cpu.set_sp(0xFFFE);
            cpu.write_u16(psp_seg, 0xFFFE, 0x0000); // RET -> PSP:0000 (INT 20h)
            cpu.set_ax(0);
            cpu.set_bx(0);
            cpu.set_cx(0x00FF);
            cpu.set_dx(psp_seg);
            cpu.set_si(0x0100);
            cpu.set_di(0xFFFE);
            cpu.set_bp(0x091C);
            cpu.if_ = true;

            self.current_psp = psp_seg;
            self.dta_seg = psp_seg;
            self.dta_off = 0x0080;
            Ok(psp_seg)
        }
    }

    pub fn load_boot_sector(&mut self, cpu: &mut Cpu, data: &[u8]) {
        let len = data.len().min(512);
        cpu.ram[0x7C00..0x7C00 + len].copy_from_slice(&data[..len]);
        cpu.set_cs(0x0000);
        cpu.ip = 0x7C00;
        cpu.set_ds(0x0000);
        cpu.set_es(0x0000);
        cpu.set_ss(0x0000);
        cpu.set_sp(0x7C00);
        cpu.set_dx(0x0080);
    }

    // ========================================================================
    // Terminate & TSR
    // ========================================================================

    pub fn terminate_process(&mut self, cpu: &mut Cpu, exit_code: u8, tsr_paras: Option<u16>) {
        let child_psp = self.current_psp;
        if let Some(keep) = tsr_paras {
            let _ = self.mcb_resize(cpu, child_psp, keep.max(16));
        } else {
            self.mcb_free_by_owner(cpu, child_psp);
        }

        let term_type: u16 = if tsr_paras.is_some() { 0x0300 } else { 0x0000 };
        self.last_child_exit = term_type | (exit_code as u16);

        if let Some(parent) = self.process_stack.pop() {
            self.current_psp = parent.psp;
            self.dta_seg = parent.dta_seg;
            self.dta_off = parent.dta_off;
            cpu.regs = parent.regs;
            for i in 0..4 {
                cpu.set_seg(i, parent.segs[i]);
            }
            cpu.ip = parent.ip;
            cpu.set_flags(parent.flags);
            cpu.set_iret_carry(false);
        } else {
            self.exited = true;
            self.exit_code = exit_code;
            cpu.halted = true;
            cpu.exit_early = true;
        }
    }

    // ========================================================================
    // INT 20h / INT 27h / CP/M CALL 5 / INT 21h
    // ========================================================================

    pub fn handle_int20(&mut self, cpu: &mut Cpu) {
        self.terminate_process(cpu, 0, None);
    }

    pub fn handle_int27(&mut self, cpu: &mut Cpu) {
        let keep_paras = (cpu.dx().wrapping_add(15)) >> 4;
        self.terminate_process(cpu, 0, Some(keep_paras));
    }

    pub fn handle_cpm_call5(
        &mut self,
        cpu: &mut Cpu,
        bios: &mut Bios,
        console: &mut dyn Console,
        vfs: &mut dyn Vfs,
    ) {
        let func = cpu.cl();
        if func <= 0x24 {
            cpu.set_ah(func);
            self.handle_int21(cpu, bios, console, vfs);
        }
    }

    fn set_error(&mut self, cpu: &mut Cpu, code: u16) {
        self.last_error = code;
        cpu.set_ax(code);
        cpu.set_iret_carry(true);
    }

    fn clear_error(&mut self, cpu: &mut Cpu) {
        self.last_error = 0;
        cpu.set_iret_carry(false);
    }

    fn resolve_dos_path(&self, raw: &str) -> String {
        let parts = normalize_dos_path(&self.current_dir, raw);
        if parts.is_empty() {
            "\\".to_string()
        } else {
            format!("\\{}", parts.join("\\"))
        }
    }

    fn alloc_handle(&mut self, target: HandleTarget) -> u16 {
        let mut h = self.next_handle;
        while self.handles.contains_key(&h) {
            h = h.wrapping_add(1);
            if h < 5 { h = 5; }
        }
        self.next_handle = h.wrapping_add(1).max(5);
        self.handles.insert(h, target);
        h
    }

    fn write_dta_find_entry(&self, cpu: &mut Cpu, entry: &DirEntry) {
        let seg = self.dta_seg;
        let off = self.dta_off;
        cpu.write_u8(seg, off.wrapping_add(0x15), entry.attr);
        cpu.write_u16(seg, off.wrapping_add(0x16), entry.dos_time);
        cpu.write_u16(seg, off.wrapping_add(0x18), entry.dos_date);
        cpu.write_u16(seg, off.wrapping_add(0x1A), entry.size as u16);
        cpu.write_u16(seg, off.wrapping_add(0x1C), (entry.size >> 16) as u16);
        let mut name_buf = [0u8; 13];
        let b = entry.short_name.as_bytes();
        let n = b.len().min(12);
        name_buf[..n].copy_from_slice(&b[..n]);
        cpu.write_bytes(seg, off.wrapping_add(0x1E), &name_buf);
    }

    fn write_lfn_find_data(&self, cpu: &mut Cpu, es: u16, di: u16, entry: &DirEntry) {
        // Win95 WIN32_FIND_DATA (318 bytes)
        cpu.write_bytes(es, di, &[0u8; 318]);
        cpu.write_u16(es, di, entry.attr as u16);
        cpu.write_u16(es, di.wrapping_add(0x14), entry.dos_time);
        cpu.write_u16(es, di.wrapping_add(0x16), entry.dos_date);
        cpu.write_u16(es, di.wrapping_add(0x20), entry.size as u16);
        cpu.write_u16(es, di.wrapping_add(0x22), (entry.size >> 16) as u16);
        let name_b = entry.name.as_bytes();
        let n = name_b.len().min(259);
        cpu.write_bytes(es, di.wrapping_add(0x2C), &name_b[..n]);
        let short_b = entry.short_name.as_bytes();
        let sn = short_b.len().min(13);
        cpu.write_bytes(es, di.wrapping_add(0x130), &short_b[..sn]);
    }

    fn fcb_filename(&self, cpu: &Cpu, seg: u16, off: u16) -> String {
        let raw = cpu.read_bytes(seg, off.wrapping_add(1), 11);
        let stem = String::from_utf8_lossy(&raw[0..8]).trim_end().to_string();
        let ext = String::from_utf8_lossy(&raw[8..11]).trim_end().to_string();
        if ext.is_empty() {
            stem
        } else {
            format!("{stem}.{ext}")
        }
    }

    pub fn handle_int21(
        &mut self,
        cpu: &mut Cpu,
        bios: &mut Bios,
        console: &mut dyn Console,
        vfs: &mut dyn Vfs,
    ) {
        let ah = cpu.ah();
        match ah {
            // 00h: Terminate program
            0x00 => self.terminate_process(cpu, 0, None),

            // 01h: Read character from STDIN with echo
            0x01 => {
                let ch = bios.pop_key(cpu, console).map(|k| k.ascii).unwrap_or(0);
                bios.tty_put_char(cpu, console, ch, bios.attr);
                cpu.set_al(ch);
            }

            // 02h: Write character to STDOUT
            0x02 => {
                let ch = cpu.dl();
                bios.tty_put_char(cpu, console, ch, bios.attr);
                cpu.set_al(ch);
            }

            // 03h/04h/05h: AUX/PRN
            0x03 => cpu.set_al(0),
            0x04 | 0x05 => {}

            // 06h: Direct Console I/O
            0x06 => {
                let dl = cpu.dl();
                if dl == 0xFF {
                    if let Some(ev) = bios.pop_key(cpu, console) {
                        cpu.set_al(ev.ascii);
                        cpu.set_iret_zero(false);
                    } else {
                        cpu.set_al(0);
                        cpu.set_iret_zero(true);
                    }
                } else {
                    bios.tty_put_char(cpu, console, dl, bios.attr);
                    cpu.set_al(dl);
                }
            }

            // 07h/08h: Read char without echo
            0x07 | 0x08 => {
                let ch = bios.pop_key(cpu, console).map(|k| k.ascii).unwrap_or(0);
                cpu.set_al(ch);
            }

            // 09h: Write '$'-terminated string at DS:DX
            0x09 => {
                let ds = cpu.ds();
                let mut off = cpu.dx();
                for _ in 0..65536 {
                    let ch = cpu.read_u8(ds, off);
                    if ch == b'$' { break; }
                    bios.tty_put_char(cpu, console, ch, bios.attr);
                    off = off.wrapping_add(1);
                }
                cpu.set_al(b'$');
            }

            // 0Ah: Buffered keyboard input at DS:DX
            0x0A => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let max_len = cpu.read_u8(ds, dx) as usize;
                let mut buf = Vec::new();
                while max_len > 0 {
                    let Some(ev) = bios.pop_key(cpu, console) else { break; };
                    if ev.ascii == b'\r' || ev.ascii == b'\n' {
                        bios.tty_put_char(cpu, console, b'\r', bios.attr);
                        break;
                    }
                    if ev.ascii == 0x08 {
                        if !buf.is_empty() {
                            buf.pop();
                            bios.tty_put_char(cpu, console, 0x08, bios.attr);
                        }
                    } else if buf.len() + 1 < max_len {
                        buf.push(ev.ascii);
                        bios.tty_put_char(cpu, console, ev.ascii, bios.attr);
                    }
                }
                cpu.write_u8(ds, dx.wrapping_add(1), buf.len() as u8);
                cpu.write_bytes(ds, dx.wrapping_add(2), &buf);
                cpu.write_u8(ds, dx.wrapping_add(2 + buf.len() as u16), 0x0D);
            }

            // 0Bh: Check STDIN status
            0x0B => {
                let avail = bios.peek_key(cpu, console).is_some();
                cpu.set_al(if avail { 0xFF } else { 0x00 });
            }

            // 0Ch: Flush keyboard buffer and invoke AL (01/06/07/08/0A)
            0x0C => {
                bios.key_queue.clear();
                let sub = cpu.al();
                if matches!(sub, 0x01 | 0x06 | 0x07 | 0x08 | 0x0A) {
                    cpu.set_ah(sub);
                    self.handle_int21(cpu, bios, console, vfs);
                }
            }

            // 0Dh: Disk reset
            0x0D => {}

            // 0Eh: Select default drive
            0x0E => {
                self.current_drive = cpu.dl().min(25);
                cpu.set_al(26); // logical drives available
            }

            // 0Fh: Open file using FCB at DS:DX
            0x0F => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let name = self.fcb_filename(cpu, ds, dx);
                let path = self.resolve_dos_path(&name);
                match vfs.open_file(&path, OpenMode::ReadWrite, false, false) {
                    Ok(id) => {
                        let size = vfs.stat(&path).map(|e| e.size).unwrap_or(0);
                        let key = cpu.phys_seg(ds, dx);
                        self.fcb_files.insert(key, FcbFile { vfs_id: id, size });
                        cpu.write_u16(ds, dx.wrapping_add(12), 0); // current block
                        cpu.write_u16(ds, dx.wrapping_add(14), 128); // record size
                        cpu.write_u16(ds, dx.wrapping_add(16), size as u16);
                        cpu.write_u16(ds, dx.wrapping_add(18), (size >> 16) as u16);
                        cpu.write_u8(ds, dx.wrapping_add(32), 0); // current record
                        cpu.set_al(0x00);
                    }
                    Err(_) => cpu.set_al(0xFF),
                }
            }

            // 10h: Close file using FCB
            0x10 => {
                let key = cpu.phys_seg(cpu.ds(), cpu.dx());
                if let Some(f) = self.fcb_files.remove(&key) {
                    vfs.close_file(f.vfs_id);
                    cpu.set_al(0x00);
                } else {
                    cpu.set_al(0x00);
                }
            }

            // 11h/12h: FindFirst / FindNext using FCB
            0x11 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let pat = self.fcb_filename(cpu, ds, dx);
                let entries = vfs
                    .list_dir(&self.current_dir)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|e| dos_wildcard_match(&pat, &e.short_name))
                    .collect::<Vec<_>>();
                let dta_key = cpu.phys_seg(self.dta_seg, self.dta_off) as u32;
                if let Some(first) = entries.first() {
                    let fcb_bytes = parse_fcb_bytes(&first.short_name);
                    cpu.write_bytes(self.dta_seg, self.dta_off, &fcb_bytes);
                    self.searches.insert(dta_key, SearchState { entries, index: 1 });
                    cpu.set_al(0x00);
                } else {
                    cpu.set_al(0xFF);
                }
            }
            0x12 => {
                let dta_key = cpu.phys_seg(self.dta_seg, self.dta_off) as u32;
                if let Some(st) = self.searches.get_mut(&dta_key) {
                    if st.index < st.entries.len() {
                        let e = st.entries[st.index].clone();
                        st.index += 1;
                        let fcb_bytes = parse_fcb_bytes(&e.short_name);
                        cpu.write_bytes(self.dta_seg, self.dta_off, &fcb_bytes);
                        cpu.set_al(0x00);
                        return;
                    }
                }
                cpu.set_al(0xFF);
            }

            // 13h: Delete file using FCB
            0x13 => {
                let name = self.fcb_filename(cpu, cpu.ds(), cpu.dx());
                let path = self.resolve_dos_path(&name);
                cpu.set_al(if vfs.delete_file(&path).is_ok() { 0x00 } else { 0xFF });
            }

            // 14h: Sequential read from FCB
            0x14 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let key = cpu.phys_seg(ds, dx);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as usize;
                let block = cpu.read_u16(ds, dx.wrapping_add(12)) as u32;
                let rec = cpu.read_u8(ds, dx.wrapping_add(32)) as u32;
                let offset = (block * 128 + rec) * (rec_size as u32);
                if let Some(f) = self.fcb_files.get(&key) {
                    let _ = vfs.seek_file(f.vfs_id, offset as i64, 0);
                    let mut buf = vec![0u8; rec_size];
                    match vfs.read_file(f.vfs_id, &mut buf) {
                        Ok(0) => cpu.set_al(0x01), // EOF
                        Ok(n) => {
                            cpu.write_bytes(self.dta_seg, self.dta_off, &buf);
                            let next_rec = rec + 1;
                            if next_rec >= 128 {
                                cpu.write_u8(ds, dx.wrapping_add(32), 0);
                                cpu.write_u16(ds, dx.wrapping_add(12), (block + 1) as u16);
                            } else {
                                cpu.write_u8(ds, dx.wrapping_add(32), next_rec as u8);
                            }
                            cpu.set_al(if n < rec_size { 0x03 } else { 0x00 });
                        }
                        Err(_) => cpu.set_al(0x01),
                    }
                } else {
                    cpu.set_al(0x01);
                }
            }

            // 15h: Sequential write to FCB
            0x15 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let key = cpu.phys_seg(ds, dx);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as usize;
                let block = cpu.read_u16(ds, dx.wrapping_add(12)) as u32;
                let rec = cpu.read_u8(ds, dx.wrapping_add(32)) as u32;
                let offset = (block * 128 + rec) * (rec_size as u32);
                let data = cpu.read_bytes(self.dta_seg, self.dta_off, rec_size);
                if let Some(f) = self.fcb_files.get_mut(&key) {
                    let _ = vfs.seek_file(f.vfs_id, offset as i64, 0);
                    match vfs.write_file(f.vfs_id, &data) {
                        Ok(_) => {
                            let new_end = offset + (rec_size as u32);
                            if new_end > f.size {
                                f.size = new_end;
                                cpu.write_u16(ds, dx.wrapping_add(16), f.size as u16);
                                cpu.write_u16(ds, dx.wrapping_add(18), (f.size >> 16) as u16);
                            }
                            let next_rec = rec + 1;
                            if next_rec >= 128 {
                                cpu.write_u8(ds, dx.wrapping_add(32), 0);
                                cpu.write_u16(ds, dx.wrapping_add(12), (block + 1) as u16);
                            } else {
                                cpu.write_u8(ds, dx.wrapping_add(32), next_rec as u8);
                            }
                            cpu.set_al(0x00);
                        }
                        Err(_) => cpu.set_al(0x01),
                    }
                } else {
                    cpu.set_al(0x01);
                }
            }

            // 16h: Create file using FCB
            0x16 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let name = self.fcb_filename(cpu, ds, dx);
                let path = self.resolve_dos_path(&name);
                match vfs.open_file(&path, OpenMode::ReadWrite, true, true) {
                    Ok(id) => {
                        let key = cpu.phys_seg(ds, dx);
                        self.fcb_files.insert(key, FcbFile { vfs_id: id, size: 0 });
                        cpu.write_u16(ds, dx.wrapping_add(12), 0);
                        cpu.write_u16(ds, dx.wrapping_add(14), 128);
                        cpu.write_u16(ds, dx.wrapping_add(16), 0);
                        cpu.write_u16(ds, dx.wrapping_add(18), 0);
                        cpu.write_u8(ds, dx.wrapping_add(32), 0);
                        cpu.set_al(0x00);
                    }
                    Err(_) => cpu.set_al(0xFF),
                }
            }

            // 17h: Rename file using FCB
            0x17 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let old_name = self.fcb_filename(cpu, ds, dx);
                let new_name = self.fcb_filename(cpu, ds, dx.wrapping_add(16));
                let old_p = self.resolve_dos_path(&old_name);
                let new_p = self.resolve_dos_path(&new_name);
                cpu.set_al(if vfs.rename(&old_p, &new_p).is_ok() { 0x00 } else { 0xFF });
            }

            // 19h: Get current default drive
            0x19 => cpu.set_al(self.current_drive),

            // 1Ah: Set DTA address (DS:DX)
            0x1A => {
                self.dta_seg = cpu.ds();
                self.dta_off = cpu.dx();
            }

            // 1Bh/1Ch: Get allocation info for default/specified drive
            0x1B | 0x1C => {
                cpu.set_al(8);      // sectors per cluster
                cpu.set_cx(512);    // bytes per sector
                cpu.set_dx(0x7FFF); // total clusters
            }

            // 21h/22h: Random read/write FCB
            0x21 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let key = cpu.phys_seg(ds, dx);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as usize;
                let rand_rec = (cpu.read_u16(ds, dx.wrapping_add(33)) as u32)
                    | ((cpu.read_u16(ds, dx.wrapping_add(35)) as u32) << 16);
                let offset = rand_rec * (rec_size as u32);
                if let Some(f) = self.fcb_files.get(&key) {
                    let _ = vfs.seek_file(f.vfs_id, offset as i64, 0);
                    let mut buf = vec![0u8; rec_size];
                    match vfs.read_file(f.vfs_id, &mut buf) {
                        Ok(0) => cpu.set_al(0x01),
                        Ok(n) => {
                            cpu.write_bytes(self.dta_seg, self.dta_off, &buf);
                            cpu.set_al(if n < rec_size { 0x03 } else { 0x00 });
                        }
                        Err(_) => cpu.set_al(0x01),
                    }
                } else {
                    cpu.set_al(0x01);
                }
            }
            0x22 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let key = cpu.phys_seg(ds, dx);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as usize;
                let rand_rec = (cpu.read_u16(ds, dx.wrapping_add(33)) as u32)
                    | ((cpu.read_u16(ds, dx.wrapping_add(35)) as u32) << 16);
                let offset = rand_rec * (rec_size as u32);
                let data = cpu.read_bytes(self.dta_seg, self.dta_off, rec_size);
                if let Some(f) = self.fcb_files.get_mut(&key) {
                    let _ = vfs.seek_file(f.vfs_id, offset as i64, 0);
                    if vfs.write_file(f.vfs_id, &data).is_ok() {
                        cpu.set_al(0x00);
                    } else {
                        cpu.set_al(0x01);
                    }
                } else {
                    cpu.set_al(0x01);
                }
            }

            // 23h: Get file size for FCB
            0x23 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let name = self.fcb_filename(cpu, ds, dx);
                let path = self.resolve_dos_path(&name);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as u32;
                if let Ok(st) = vfs.stat(&path) {
                    let recs = (st.size + rec_size - 1) / rec_size;
                    cpu.write_u16(ds, dx.wrapping_add(33), recs as u16);
                    cpu.write_u16(ds, dx.wrapping_add(35), (recs >> 16) as u16);
                    cpu.set_al(0x00);
                } else {
                    cpu.set_al(0xFF);
                }
            }

            // 24h: Set random record number from sequential position
            0x24 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let block = cpu.read_u16(ds, dx.wrapping_add(12)) as u32;
                let rec = cpu.read_u8(ds, dx.wrapping_add(32)) as u32;
                let rand = block * 128 + rec;
                cpu.write_u16(ds, dx.wrapping_add(33), rand as u16);
                cpu.write_u16(ds, dx.wrapping_add(35), (rand >> 16) as u16);
            }

            // 25h: Set interrupt vector AL to DS:DX
            0x25 => {
                let int_num = cpu.al() as u16;
                cpu.write_u16(0, int_num * 4, cpu.dx());
                cpu.write_u16(0, int_num * 4 + 2, cpu.ds());
            }

            // 27h/28h: Random block read/write FCB
            0x27 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let count = cpu.cx();
                let key = cpu.phys_seg(ds, dx);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as usize;
                let mut rand_rec = (cpu.read_u16(ds, dx.wrapping_add(33)) as u32)
                    | ((cpu.read_u16(ds, dx.wrapping_add(35)) as u32) << 16);
                let mut read_recs = 0u16;
                let mut status = 0u8;
                if let Some(f) = self.fcb_files.get(&key) {
                    let _ = vfs.seek_file(f.vfs_id, (rand_rec * (rec_size as u32)) as i64, 0);
                    let mut dta_off = self.dta_off;
                    for _ in 0..count {
                        let mut buf = vec![0u8; rec_size];
                        match vfs.read_file(f.vfs_id, &mut buf) {
                            Ok(0) => { status = 1; break; }
                            Ok(n) => {
                                cpu.write_bytes(self.dta_seg, dta_off, &buf);
                                dta_off = dta_off.wrapping_add(rec_size as u16);
                                rand_rec += 1;
                                read_recs += 1;
                                if n < rec_size { status = 3; break; }
                            }
                            Err(_) => { status = 1; break; }
                        }
                    }
                    cpu.write_u16(ds, dx.wrapping_add(33), rand_rec as u16);
                    cpu.write_u16(ds, dx.wrapping_add(35), (rand_rec >> 16) as u16);
                } else {
                    status = 1;
                }
                cpu.set_cx(read_recs);
                cpu.set_al(status);
            }
            0x28 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let count = cpu.cx();
                let key = cpu.phys_seg(ds, dx);
                let rec_size = cpu.read_u16(ds, dx.wrapping_add(14)).max(1) as usize;
                let mut rand_rec = (cpu.read_u16(ds, dx.wrapping_add(33)) as u32)
                    | ((cpu.read_u16(ds, dx.wrapping_add(35)) as u32) << 16);
                let mut written = 0u16;
                let mut status = 0u8;
                if let Some(f) = self.fcb_files.get_mut(&key) {
                    let _ = vfs.seek_file(f.vfs_id, (rand_rec * (rec_size as u32)) as i64, 0);
                    let mut dta_off = self.dta_off;
                    for _ in 0..count {
                        let data = cpu.read_bytes(self.dta_seg, dta_off, rec_size);
                        if vfs.write_file(f.vfs_id, &data).is_err() {
                            status = 1;
                            break;
                        }
                        dta_off = dta_off.wrapping_add(rec_size as u16);
                        rand_rec += 1;
                        written += 1;
                    }
                    cpu.write_u16(ds, dx.wrapping_add(33), rand_rec as u16);
                    cpu.write_u16(ds, dx.wrapping_add(35), (rand_rec >> 16) as u16);
                } else {
                    status = 1;
                }
                cpu.set_cx(written);
                cpu.set_al(status);
            }

            // 29h: Parse filename into FCB (DS:SI -> ES:DI)
            0x29 => {
                let ds = cpu.ds();
                let mut si = cpu.si();
                let es = cpu.es();
                let di = cpu.di();
                let mut s = String::new();
                // Skip leading spaces/tabs
                loop {
                    let b = cpu.read_u8(ds, si);
                    if b == b' ' || b == b'\t' {
                        si = si.wrapping_add(1);
                    } else {
                        break;
                    }
                }
                loop {
                    let b = cpu.read_u8(ds, si);
                    if b == 0 || b == b' ' || b == b'\t' || b == b'\r' || b == b'\n' || b == b',' || b == b';' {
                        break;
                    }
                    s.push(b as char);
                    si = si.wrapping_add(1);
                }
                let fcb = parse_fcb_bytes(&s);
                cpu.write_bytes(es, di, &fcb);
                cpu.set_si(si);
                let has_wild = s.contains('*') || s.contains('?');
                cpu.set_al(if has_wild { 1 } else { 0 });
            }

            // 2Ah: Get system date
            0x2A => {
                cpu.set_cx(2026); // year
                cpu.set_dh(12);   // month
                cpu.set_dl(13);   // day
                cpu.set_al(0);    // Sunday
            }

            // 2Bh: Set system date
            0x2B => cpu.set_al(0),

            // 2Ch: Get system time
            0x2C => {
                bios.update_timer_ticks(cpu);
                let total_cs = ((bios.timer_ticks as u64) * 1000 / 182) as u64;
                let cs = (total_cs % 100) as u8;
                let secs = ((total_cs / 100) % 60) as u8;
                let mins = ((total_cs / 6000) % 60) as u8;
                let hrs = ((total_cs / 360000) % 24) as u8;
                cpu.set_ch(hrs);
                cpu.set_cl(mins);
                cpu.set_dh(secs);
                cpu.set_dl(cs);
            }

            // 2Dh: Set system time
            0x2D => cpu.set_al(0),

            // 2Eh: Set verify flag
            0x2E => self.verify_flag = cpu.al() != 0,

            // 2Fh: Get DTA address -> ES:BX
            0x2F => {
                cpu.set_es(self.dta_seg);
                cpu.set_bx(self.dta_off);
            }

            // 30h: Get DOS version
            0x30 => {
                cpu.set_al(self.dos_major);
                cpu.set_ah(self.dos_minor);
                cpu.set_bx(0x0000);
                cpu.set_cx(0x0000);
            }

            // 31h: Terminate and Stay Resident (TSR)
            0x31 => {
                let code = cpu.al();
                let keep = cpu.dx();
                self.terminate_process(cpu, code, Some(keep));
            }

            // 33h: Extended Break Checking / True DOS Version (3306h)
            0x33 => match cpu.al() {
                0x00 => cpu.set_dl(if self.break_flag { 1 } else { 0 }),
                0x01 => self.break_flag = cpu.dl() != 0,
                0x05 => cpu.set_dl(3), // boot drive C:
                0x06 => {
                    cpu.set_bl(self.dos_major);
                    cpu.set_bh(self.dos_minor);
                    cpu.set_dl(0);
                    cpu.set_dh(0x10); // DOS in HMA
                }
                _ => {}
            },

            // 34h: Get address of InDOS flag -> ES:BX
            0x34 => {
                cpu.set_es(INDOS_FLAG_SEG);
                cpu.set_bx(INDOS_FLAG_OFF);
            }

            // 35h: Get interrupt vector AL -> ES:BX
            0x35 => {
                let int_num = cpu.al() as u16;
                let off = cpu.read_u16(0, int_num * 4);
                let seg = cpu.read_u16(0, int_num * 4 + 2);
                cpu.set_bx(off);
                cpu.set_es(seg);
            }

            // 36h: Get free disk space
            0x36 => {
                cpu.set_ax(8);      // sectors per cluster
                cpu.set_bx(0x7FFF); // available clusters (~128 MB)
                cpu.set_cx(512);    // bytes per sector
                cpu.set_dx(0x7FFF); // total clusters
            }

            // 37h: Get/Set switchar
            0x37 => match cpu.al() {
                0x00 => { cpu.set_dl(self.switchar); cpu.set_al(0x00); }
                0x01 => { self.switchar = cpu.dl(); cpu.set_al(0x00); }
                _ => cpu.set_al(0xFF),
            },

            // 38h: Get country-specific information
            0x38 => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let mut info = [0u8; 34];
                info[0] = 0; // date format MM-DD-YY
                info[2] = b'$';
                info[7] = b',';
                info[9] = b'.';
                info[11] = b'-';
                info[13] = b':';
                info[15] = 0;
                info[16] = 2; // currency digits
                cpu.write_bytes(ds, dx, &info);
                cpu.set_bx(1); // US
                self.clear_error(cpu);
            }

            // 39h: MKDIR
            0x39 => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match vfs.mkdir(&path) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 3Ah: RMDIR
            0x3A => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match vfs.rmdir(&path) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 3Bh: CHDIR
            0x3B => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                if path == "\\" || vfs.is_dir(&path) {
                    self.current_dir = path;
                    self.clear_error(cpu);
                } else {
                    self.set_error(cpu, 3); // path not found
                }
            }

            // 3Ch: Create or truncate file
            0x3C => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                if let Some(dev) = detect_device(&raw) {
                    let h = self.alloc_handle(dev);
                    cpu.set_ax(h);
                    self.clear_error(cpu);
                    return;
                }
                let path = self.resolve_dos_path(&raw);
                match vfs.open_file(&path, OpenMode::ReadWrite, true, true) {
                    Ok(id) => {
                        let h = self.alloc_handle(HandleTarget::VfsFile { vfs_id: id });
                        cpu.set_ax(h);
                        self.clear_error(cpu);
                    }
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 3Dh: Open existing file
            0x3D => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                if let Some(dev) = detect_device(&raw) {
                    let h = self.alloc_handle(dev);
                    cpu.set_ax(h);
                    self.clear_error(cpu);
                    return;
                }
                let mode = match cpu.al() & 0x03 {
                    0 => OpenMode::ReadOnly,
                    1 => OpenMode::WriteOnly,
                    _ => OpenMode::ReadWrite,
                };
                let path = self.resolve_dos_path(&raw);
                match vfs.open_file(&path, mode, false, false) {
                    Ok(id) => {
                        let h = self.alloc_handle(HandleTarget::VfsFile { vfs_id: id });
                        cpu.set_ax(h);
                        self.clear_error(cpu);
                    }
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 3Eh: Close file handle
            0x3E => {
                let h = cpu.bx();
                if h < 5 {
                    self.clear_error(cpu);
                    return;
                }
                match self.handles.remove(&h) {
                    Some(HandleTarget::VfsFile { vfs_id, .. }) => {
                        vfs.close_file(vfs_id);
                        self.clear_error(cpu);
                    }
                    Some(_) => self.clear_error(cpu),
                    None => self.set_error(cpu, 6), // invalid handle
                }
            }

            // 3Fh: Read from file or device
            0x3F => {
                let h = cpu.bx();
                let count = cpu.cx() as usize;
                let ds = cpu.ds();
                let dx = cpu.dx();
                match self.handles.get(&h).cloned() {
                    None => self.set_error(cpu, 6),
                    Some(HandleTarget::Nul) => {
                        cpu.set_ax(0);
                        self.clear_error(cpu);
                    }
                    Some(HandleTarget::StdIn) => {
                        let mut buf = Vec::with_capacity(count);
                        while buf.len() < count {
                            let Some(ev) = bios.pop_key(cpu, console) else { break; };
                            buf.push(ev.ascii);
                            if ev.ascii == b'\r' || ev.ascii == b'\n' { break; }
                        }
                        cpu.write_bytes(ds, dx, &buf);
                        cpu.set_ax(buf.len() as u16);
                        self.clear_error(cpu);
                    }
                    Some(HandleTarget::VfsFile { vfs_id, .. }) => {
                        let mut buf = vec![0u8; count];
                        match vfs.read_file(vfs_id, &mut buf) {
                            Ok(n) => {
                                cpu.write_bytes(ds, dx, &buf[..n]);
                                cpu.set_ax(n as u16);
                                self.clear_error(cpu);
                            }
                            Err(e) => self.set_error(cpu, e.to_dos_error()),
                        }
                    }
                    Some(_) => {
                        cpu.set_ax(0);
                        self.clear_error(cpu);
                    }
                }
            }

            // 40h: Write to file or device
            0x40 => {
                let h = cpu.bx();
                let count = cpu.cx() as usize;
                let data = cpu.read_bytes(cpu.ds(), cpu.dx(), count);
                match self.handles.get(&h).cloned() {
                    None => self.set_error(cpu, 6),
                    Some(HandleTarget::StdOut | HandleTarget::StdErr) => {
                        for &b in &data {
                            bios.tty_put_char(cpu, console, b, bios.attr);
                        }
                        cpu.set_ax(count as u16);
                        self.clear_error(cpu);
                    }
                    Some(HandleTarget::Nul | HandleTarget::StdAux | HandleTarget::StdPrn | HandleTarget::StdIn) => {
                        cpu.set_ax(count as u16);
                        self.clear_error(cpu);
                    }
                    Some(HandleTarget::VfsFile { vfs_id, .. }) => {
                        match vfs.write_file(vfs_id, &data) {
                            Ok(n) => {
                                cpu.set_ax(n as u16);
                                self.clear_error(cpu);
                            }
                            Err(e) => self.set_error(cpu, e.to_dos_error()),
                        }
                    }
                }
            }

            // 41h: Delete file
            0x41 => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match vfs.delete_file(&path) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 42h: LSEEK
            0x42 => {
                let h = cpu.bx();
                let origin = cpu.al();
                let offset = (((cpu.cx() as u32) << 16) | (cpu.dx() as u32)) as i32 as i64;
                match self.handles.get(&h) {
                    None => self.set_error(cpu, 6),
                    Some(HandleTarget::VfsFile { vfs_id, .. }) => {
                        match vfs.seek_file(*vfs_id, offset, origin) {
                            Ok(pos) => {
                                cpu.set_ax(pos as u16);
                                cpu.set_dx((pos >> 16) as u16);
                                self.clear_error(cpu);
                            }
                            Err(e) => self.set_error(cpu, e.to_dos_error()),
                        }
                    }
                    Some(_) => {
                        cpu.set_ax(0);
                        cpu.set_dx(0);
                        self.clear_error(cpu);
                    }
                }
            }

            // 43h: Get/Set file attributes
            0x43 => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match cpu.al() {
                    0x00 => match vfs.stat(&path) {
                        Ok(st) => {
                            cpu.set_cx(st.attr as u16);
                            self.clear_error(cpu);
                        }
                        Err(e) => self.set_error(cpu, e.to_dos_error()),
                    },
                    0x01 => match vfs.set_attr(&path, cpu.cl()) {
                        Ok(()) => self.clear_error(cpu),
                        Err(e) => self.set_error(cpu, e.to_dos_error()),
                    },
                    _ => self.set_error(cpu, 1),
                }
            }

            // 44h: IOCTL
            0x44 => match cpu.al() {
                0x00 => {
                    // Get device information
                    let h = cpu.bx();
                    match self.handles.get(&h) {
                        None => self.set_error(cpu, 6),
                        Some(HandleTarget::StdIn) => { cpu.set_dx(0x0081); self.clear_error(cpu); }
                        Some(HandleTarget::StdOut | HandleTarget::StdErr) => { cpu.set_dx(0x0082); self.clear_error(cpu); }
                        Some(HandleTarget::Nul) => { cpu.set_dx(0x0084); self.clear_error(cpu); }
                        Some(HandleTarget::StdAux | HandleTarget::StdPrn) => { cpu.set_dx(0x0080); self.clear_error(cpu); }
                        Some(HandleTarget::VfsFile { .. }) => { cpu.set_dx(self.current_drive as u16); self.clear_error(cpu); }
                    }
                }
                0x01 => self.clear_error(cpu),
                0x06 | 0x07 => { cpu.set_al(0xFF); self.clear_error(cpu); }
                0x08 => { cpu.set_ax(1); self.clear_error(cpu); } // non-removable fixed disk
                0x09 | 0x0A => { cpu.set_dx(0); self.clear_error(cpu); }
                _ => self.set_error(cpu, 1),
            },

            // 45h: DUP handle
            0x45 => {
                let h = cpu.bx();
                match self.handles.get(&h).cloned() {
                    None => self.set_error(cpu, 6),
                    Some(target) => {
                        let new_h = self.alloc_handle(target);
                        cpu.set_ax(new_h);
                        self.clear_error(cpu);
                    }
                }
            }

            // 46h: DUP2 handle (BX -> CX)
            0x46 => {
                let src = cpu.bx();
                let dst = cpu.cx();
                match self.handles.get(&src).cloned() {
                    None => self.set_error(cpu, 6),
                    Some(target) => {
                        self.handles.insert(dst, target);
                        self.clear_error(cpu);
                    }
                }
            }

            // 47h: Get current directory (DL=drive, DS:SI=64-byte buffer, without leading '\')
            0x47 => {
                let trimmed = self.current_dir.trim_start_matches('\\');
                let bytes = trimmed.as_bytes();
                let n = bytes.len().min(63);
                cpu.write_bytes(cpu.ds(), cpu.si(), &bytes[..n]);
                cpu.write_u8(cpu.ds(), cpu.si().wrapping_add(n as u16), 0);
                self.clear_error(cpu);
            }

            // 48h: Allocate memory (BX = paragraphs)
            0x48 => {
                match self.mcb_alloc(cpu, cpu.bx(), self.current_psp) {
                    Ok(seg) => {
                        cpu.set_ax(seg);
                        self.clear_error(cpu);
                    }
                    Err(max_avail) => {
                        cpu.set_bx(max_avail);
                        self.set_error(cpu, 8); // insufficient memory
                    }
                }
            }

            // 49h: Free memory (ES = segment)
            0x49 => {
                match self.mcb_free(cpu, cpu.es()) {
                    Ok(()) => self.clear_error(cpu),
                    Err(code) => self.set_error(cpu, code),
                }
            }

            // 4Ah: Resize memory block (ES = segment, BX = new paragraphs)
            0x4A => {
                match self.mcb_resize(cpu, cpu.es(), cpu.bx()) {
                    Ok(()) => self.clear_error(cpu),
                    Err((code, max_avail)) => {
                        cpu.set_bx(max_avail);
                        self.set_error(cpu, code);
                    }
                }
            }

            // 4Bh: EXEC (AL=00h Load & Execute, AL=03h Load Overlay)
            0x4B => {
                let mode = cpu.al();
                let raw_path = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw_path);
                let data = match vfs.read_whole_file(&path) {
                    Ok(d) => d,
                    Err(e) => {
                        self.set_error(cpu, e.to_dos_error());
                        return;
                    }
                };
                let pb_seg = cpu.es();
                let pb_off = cpu.bx();
                match mode {
                    0x00 => {
                        // Read command tail from parameter block (offset 2: off, offset 4: seg)
                        let tail_off = cpu.read_u16(pb_seg, pb_off.wrapping_add(2));
                        let tail_seg = cpu.read_u16(pb_seg, pb_off.wrapping_add(4));
                        let tail_len = cpu.read_u8(tail_seg, tail_off) as usize;
                        let tail_raw = cpu.read_bytes(tail_seg, tail_off.wrapping_add(1), tail_len.min(126));
                        let cmd_tail = String::from_utf8_lossy(&tail_raw).into_owned();

                        let saved = SavedProcess {
                            psp: self.current_psp,
                            dta_seg: self.dta_seg,
                            dta_off: self.dta_off,
                            regs: cpu.regs,
                            segs: cpu.segs,
                            ip: cpu.ip,
                            flags: cpu.get_flags(),
                        };
                        let parent_psp = self.current_psp;
                        match self.load_program(cpu, &data, &path, &cmd_tail, parent_psp) {
                            Ok(_) => {
                                self.process_stack.push(saved);
                            }
                            Err(_) => self.set_error(cpu, 8),
                        }
                    }
                    0x03 => {
                        // Load overlay
                        let load_seg = cpu.read_u16(pb_seg, pb_off);
                        let reloc_factor = cpu.read_u16(pb_seg, pb_off.wrapping_add(2));
                        let is_mz = data.len() >= 28 && data[0] == b'M' && data[1] == b'Z';
                        if is_mz {
                            let header_bytes = (u16::from_le_bytes([data[8], data[9]]) as usize) * 16;
                            let num_relocs = u16::from_le_bytes([data[6], data[7]]) as usize;
                            let reloc_off = u16::from_le_bytes([data[24], data[25]]) as usize;
                            let image = &data[header_bytes..];
                            let dst = (load_seg as usize) << 4;
                            if dst + image.len() <= cpu.ram.len() {
                                cpu.ram[dst..dst + image.len()].copy_from_slice(image);
                                for i in 0..num_relocs {
                                    let p = reloc_off + i * 4;
                                    if p + 4 > data.len() { break; }
                                    let r_off = u16::from_le_bytes([data[p], data[p + 1]]);
                                    let r_seg = u16::from_le_bytes([data[p + 2], data[p + 3]]);
                                    let s = load_seg.wrapping_add(r_seg);
                                    let v = cpu.read_u16(s, r_off);
                                    cpu.write_u16(s, r_off, v.wrapping_add(reloc_factor));
                                }
                            }
                        } else {
                            let dst = (load_seg as usize) << 4;
                            if dst + data.len() <= cpu.ram.len() {
                                cpu.ram[dst..dst + data.len()].copy_from_slice(&data);
                            }
                        }
                        self.clear_error(cpu);
                    }
                    _ => self.set_error(cpu, 1),
                }
            }

            // 4Ch: Terminate with return code
            0x4C => self.terminate_process(cpu, cpu.al(), None),

            // 4Dh: Get child return code
            0x4D => {
                cpu.set_ax(self.last_child_exit);
                self.last_child_exit = 0;
            }

            // 4Eh: FindFirst
            0x4E => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let attr_mask = cpu.cl();
                let (dir, pat) = split_dir_and_name(&self.current_dir, &raw);
                let entries = match vfs.list_dir(&dir) {
                    Ok(list) => list
                        .into_iter()
                        .filter(|e| {
                            if (e.attr & ATTR_VOLUME) != 0 && (attr_mask & ATTR_VOLUME) == 0 {
                                return false;
                            }
                            if (e.attr & ATTR_DIR) != 0 && (attr_mask & ATTR_DIR) == 0 {
                                return false;
                            }
                            dos_wildcard_match(&pat, &e.short_name) || dos_wildcard_match(&pat, &e.name)
                        })
                        .collect::<Vec<_>>(),
                    Err(_) => Vec::new(),
                };
                if let Some(first) = entries.first() {
                    self.write_dta_find_entry(cpu, first);
                    let key = cpu.phys_seg(self.dta_seg, self.dta_off) as u32;
                    self.searches.insert(key, SearchState { entries, index: 1 });
                    self.clear_error(cpu);
                } else {
                    self.set_error(cpu, 18); // no more files
                }
            }

            // 4Fh: FindNext
            0x4F => {
                let key = cpu.phys_seg(self.dta_seg, self.dta_off) as u32;
                let next_entry = self.searches.get_mut(&key).and_then(|st| {
                    if st.index < st.entries.len() {
                        let e = st.entries[st.index].clone();
                        st.index += 1;
                        Some(e)
                    } else {
                        None
                    }
                });
                if let Some(entry) = next_entry {
                    self.write_dta_find_entry(cpu, &entry);
                    self.clear_error(cpu);
                } else {
                    self.set_error(cpu, 18);
                }
            }

            // 50h: Set current PSP
            0x50 => self.current_psp = cpu.bx(),

            // 51h / 62h: Get current PSP
            0x51 | 0x62 => cpu.set_bx(self.current_psp),

            // 52h: Get List of Lists -> ES:BX
            0x52 => {
                cpu.set_es(LIST_OF_LISTS_SEG);
                cpu.set_bx(LIST_OF_LISTS_OFF);
            }

            // 54h: Get verify flag
            0x54 => cpu.set_al(if self.verify_flag { 1 } else { 0 }),

            // 56h: Rename file (DS:DX -> ES:DI)
            0x56 => {
                let old_raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let new_raw = cpu.read_cstr(cpu.es(), cpu.di(), 260);
                let old_p = self.resolve_dos_path(&old_raw);
                let new_p = self.resolve_dos_path(&new_raw);
                match vfs.rename(&old_p, &new_p) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 57h: Get/Set file date and time
            0x57 => {
                let h = cpu.bx();
                match self.handles.get(&h) {
                    Some(HandleTarget::VfsFile { vfs_id, .. }) => match cpu.al() {
                        0x00 => match vfs.file_datetime(*vfs_id) {
                            Ok((time, date)) => {
                                cpu.set_cx(time);
                                cpu.set_dx(date);
                                self.clear_error(cpu);
                            }
                            Err(e) => self.set_error(cpu, e.to_dos_error()),
                        },
                        0x01 => match vfs.set_file_datetime(*vfs_id, cpu.cx(), cpu.dx()) {
                            Ok(()) => self.clear_error(cpu),
                            Err(e) => self.set_error(cpu, e.to_dos_error()),
                        },
                        _ => self.set_error(cpu, 1),
                    },
                    _ => self.set_error(cpu, 6),
                }
            }

            // 58h: Get/Set memory allocation strategy and UMB link state
            0x58 => match cpu.al() {
                0x00 => { cpu.set_ax(self.alloc_strategy); self.clear_error(cpu); }
                0x01 => { self.alloc_strategy = cpu.bx(); self.clear_error(cpu); }
                0x02 => { cpu.set_al(if self.umb_linked { 1 } else { 0 }); self.clear_error(cpu); }
                0x03 => { self.umb_linked = cpu.bx() != 0; self.clear_error(cpu); }
                _ => self.set_error(cpu, 1),
            },

            // 59h: Get extended error information
            0x59 => {
                cpu.set_ax(self.last_error);
                cpu.set_bh(1); // error class
                cpu.set_bl(4); // suggested action
                cpu.set_ch(2); // locus
            }

            // 5Ah: Create temporary file
            0x5A => {
                let ds = cpu.ds();
                let dx = cpu.dx();
                let mut dir = cpu.read_cstr(ds, dx, 240);
                if !dir.is_empty() && !dir.ends_with('\\') && !dir.ends_with('/') {
                    dir.push('\\');
                }
                let fname = format!("TMP{:04X}.TMP", self.next_handle);
                dir.push_str(&fname);
                let path = self.resolve_dos_path(&dir);
                match vfs.open_file(&path, OpenMode::ReadWrite, true, true) {
                    Ok(id) => {
                        let h = self.alloc_handle(HandleTarget::VfsFile { vfs_id: id });
                        let mut full = dir.into_bytes();
                        full.push(0);
                        cpu.write_bytes(ds, dx, &full);
                        cpu.set_ax(h);
                        self.clear_error(cpu);
                    }
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 5Bh: Create new file (fail if exists)
            0x5B => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                if vfs.stat(&path).is_ok() {
                    self.set_error(cpu, 80); // file already exists
                    return;
                }
                match vfs.open_file(&path, OpenMode::ReadWrite, true, true) {
                    Ok(id) => {
                        let h = self.alloc_handle(HandleTarget::VfsFile { vfs_id: id });
                        cpu.set_ax(h);
                        self.clear_error(cpu);
                    }
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 5Ch: Record locking (stub success)
            0x5C => self.clear_error(cpu),

            // 65h: Get extended country info
            0x65 => self.set_error(cpu, 1),

            // 67h: Set handle count
            0x67 => self.clear_error(cpu),

            // 68h / 6Ah: Commit file
            0x68 | 0x6A => {
                let h = cpu.bx();
                if let Some(HandleTarget::VfsFile { vfs_id, .. }) = self.handles.get(&h) {
                    let _ = vfs.flush_file(*vfs_id);
                }
                self.clear_error(cpu);
            }

            // 6Ch: Extended Open/Create (DS:SI=name, BX=mode, DX=action)
            0x6C => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.si(), 260);
                let path = self.resolve_dos_path(&raw);
                let mode = match cpu.bl() & 0x03 {
                    0 => OpenMode::ReadOnly,
                    1 => OpenMode::WriteOnly,
                    _ => OpenMode::ReadWrite,
                };
                let action = cpu.dl();
                let exists = vfs.stat(&path).is_ok();
                let (create, truncate, result_action) = if exists {
                    match action & 0x0F {
                        1 => (false, false, 1u16), // opened
                        2 => (false, true, 3u16),  // replaced
                        _ => { self.set_error(cpu, 80); return; }
                    }
                } else if (action & 0x10) != 0 {
                    (true, true, 2u16) // created
                } else {
                    self.set_error(cpu, 2);
                    return;
                };
                match vfs.open_file(&path, mode, create, truncate) {
                    Ok(id) => {
                        let h = self.alloc_handle(HandleTarget::VfsFile { vfs_id: id });
                        cpu.set_ax(h);
                        cpu.set_cx(result_action);
                        self.clear_error(cpu);
                    }
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }

            // 71h: Windows 95 Long File Name (LFN) API
            0x71 => self.handle_lfn(cpu, vfs),

            _ => {
                // Unknown/unimplemented function
                cpu.set_al(0);
            }
        }
    }

    fn handle_lfn(&mut self, cpu: &mut Cpu, vfs: &mut dyn Vfs) {
        match cpu.al() {
            0x39 => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match vfs.mkdir(&path) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }
            0x3A => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match vfs.rmdir(&path) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }
            0x3B => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                if path == "\\" || vfs.is_dir(&path) {
                    self.current_dir = path;
                    self.clear_error(cpu);
                } else {
                    self.set_error(cpu, 3);
                }
            }
            0x41 => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match vfs.delete_file(&path) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }
            0x43 => {
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let path = self.resolve_dos_path(&raw);
                match cpu.bl() {
                    0 => match vfs.stat(&path) {
                        Ok(st) => { cpu.set_cx(st.attr as u16); self.clear_error(cpu); }
                        Err(e) => self.set_error(cpu, e.to_dos_error()),
                    },
                    1 => match vfs.set_attr(&path, cpu.cl()) {
                        Ok(()) => self.clear_error(cpu),
                        Err(e) => self.set_error(cpu, e.to_dos_error()),
                    },
                    _ => self.set_error(cpu, 1),
                }
            }
            0x47 => {
                let trimmed = self.current_dir.trim_start_matches('\\');
                let b = trimmed.as_bytes();
                let n = b.len().min(259);
                cpu.write_bytes(cpu.ds(), cpu.si(), &b[..n]);
                cpu.write_u8(cpu.ds(), cpu.si().wrapping_add(n as u16), 0);
                self.clear_error(cpu);
            }
            0x4E => {
                // LFN FindFirst: DS:DX=spec, CX=attr, ES:DI=WIN32_FIND_DATA -> AX=handle
                let raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let _attr_mask = cpu.cl();
                let (dir, pat) = split_dir_and_name(&self.current_dir, &raw);
                let entries = match vfs.list_dir(&dir) {
                    Ok(list) => list
                        .into_iter()
                        .filter(|e| dos_wildcard_match(&pat, &e.name) || dos_wildcard_match(&pat, &e.short_name))
                        .collect::<Vec<_>>(),
                    Err(_) => Vec::new(),
                };
                if let Some(first) = entries.first() {
                    self.write_lfn_find_data(cpu, cpu.es(), cpu.di(), first);
                    let h = self.next_lfn_handle;
                    self.next_lfn_handle = self.next_lfn_handle.wrapping_add(1).max(1);
                    self.lfn_searches.insert(h, SearchState { entries, index: 1 });
                    cpu.set_ax(h);
                    cpu.set_cx(0);
                    self.clear_error(cpu);
                } else {
                    self.set_error(cpu, 18);
                }
            }
            0x4F => {
                let h = cpu.bx();
                let next_entry = self.lfn_searches.get_mut(&h).and_then(|st| {
                    if st.index < st.entries.len() {
                        let e = st.entries[st.index].clone();
                        st.index += 1;
                        Some(e)
                    } else {
                        None
                    }
                });
                if let Some(entry) = next_entry {
                    self.write_lfn_find_data(cpu, cpu.es(), cpu.di(), &entry);
                    cpu.set_cx(0);
                    self.clear_error(cpu);
                } else {
                    self.set_error(cpu, 18);
                }
            }
            0x56 => {
                let old_raw = cpu.read_cstr(cpu.ds(), cpu.dx(), 260);
                let new_raw = cpu.read_cstr(cpu.es(), cpu.di(), 260);
                match vfs.rename(&self.resolve_dos_path(&old_raw), &self.resolve_dos_path(&new_raw)) {
                    Ok(()) => self.clear_error(cpu),
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }
            0x60 => {
                // Canonicalize / Short / Long path name (DS:SI -> ES:DI)
                let raw = cpu.read_cstr(cpu.ds(), cpu.si(), 260);
                let resolved = self.resolve_dos_path(&raw);
                let out = match cpu.cl() {
                    1 => {
                        let parts: Vec<String> = normalize_dos_path("\\", &resolved)
                            .iter()
                            .map(|p| to_short_83(p))
                            .collect();
                        format!("C:\\{}", parts.join("\\"))
                    }
                    _ => format!("C:{resolved}"),
                };
                let b = out.as_bytes();
                let n = b.len().min(259);
                cpu.write_bytes(cpu.es(), cpu.di(), &b[..n]);
                cpu.write_u8(cpu.es(), cpu.di().wrapping_add(n as u16), 0);
                self.clear_error(cpu);
            }
            0x6C => {
                // LFN Extended Open/Create (same semantics as 6Ch)
                cpu.set_ah(0x6C);
                // Delegate directly
                let raw = cpu.read_cstr(cpu.ds(), cpu.si(), 260);
                let path = self.resolve_dos_path(&raw);
                let mode = match cpu.bl() & 0x03 {
                    0 => OpenMode::ReadOnly,
                    1 => OpenMode::WriteOnly,
                    _ => OpenMode::ReadWrite,
                };
                let action = cpu.dl();
                let exists = vfs.stat(&path).is_ok();
                let (create, truncate, result_action) = if exists {
                    match action & 0x0F {
                        1 => (false, false, 1u16),
                        2 => (false, true, 3u16),
                        _ => { self.set_error(cpu, 80); return; }
                    }
                } else if (action & 0x10) != 0 {
                    (true, true, 2u16)
                } else {
                    self.set_error(cpu, 2);
                    return;
                };
                match vfs.open_file(&path, mode, create, truncate) {
                    Ok(id) => {
                        let h = self.alloc_handle(HandleTarget::VfsFile { vfs_id: id });
                        cpu.set_ax(h);
                        cpu.set_cx(result_action);
                        self.clear_error(cpu);
                    }
                    Err(e) => self.set_error(cpu, e.to_dos_error()),
                }
            }
            0xA0 => {
                // Get volume information (ES:DI = FS name buffer, CX = size)
                let fs = b"FAT32\0";
                let n = fs.len().min(cpu.cx() as usize);
                cpu.write_bytes(cpu.es(), cpu.di(), &fs[..n]);
                cpu.set_bx(0x4006); // LFN supported, case-preserving
                cpu.set_cx(255);    // max filename len
                cpu.set_dx(260);    // max path len
                self.clear_error(cpu);
            }
            0xA1 => {
                // LFN FindClose
                self.lfn_searches.remove(&cpu.bx());
                self.clear_error(cpu);
            }
            _ => self.set_error(cpu, 1),
        }
    }
}

fn detect_device(raw: &str) -> Option<HandleTarget> {
    let base = raw.rsplit(['\\', '/', ':']).next().unwrap_or(raw).to_ascii_uppercase();
    match base.as_str() {
        "NUL" | "NUL:" => Some(HandleTarget::Nul),
        "CON" | "CON:" => Some(HandleTarget::StdOut),
        "AUX" | "AUX:" | "COM1" => Some(HandleTarget::StdAux),
        "PRN" | "PRN:" | "LPT1" => Some(HandleTarget::StdPrn),
        _ => None,
    }
}

fn parse_fcb_bytes(arg: &str) -> [u8; 16] {
    let mut fcb = [0u8; 16];
    fcb[1..12].fill(b' ');
    let mut s = arg.trim();
    if s.len() >= 2 && s.as_bytes()[1] == b':' {
        let d = s.as_bytes()[0].to_ascii_uppercase();
        if d.is_ascii_uppercase() {
            fcb[0] = (d - b'A') + 1;
        }
        s = &s[2..];
    }
    let upper = s.to_ascii_uppercase();
    let (stem, ext) = match upper.find('.') {
        Some(pos) => (&upper[..pos], &upper[pos + 1..]),
        None => (upper.as_str(), ""),
    };
    let mut idx = 0;
    for b in stem.bytes() {
        if b == b'*' {
            while idx < 8 {
                fcb[1 + idx] = b'?';
                idx += 1;
            }
            break;
        }
        if idx < 8 {
            fcb[1 + idx] = b;
            idx += 1;
        }
    }
    let mut eidx = 0;
    for b in ext.bytes() {
        if b == b'*' {
            while eidx < 3 {
                fcb[9 + eidx] = b'?';
                eidx += 1;
            }
            break;
        }
        if eidx < 3 {
            fcb[9 + eidx] = b;
            eidx += 1;
        }
    }
    fcb
}
