//! Windows 95/98/ME Virtual Device Driver (`.VXD`) service fabric and `DDB`
//! (`VxD_Desc_Block`) registry.
//!
//! Covers all 14 top live-loaded Win9x VxDs:
//! `vmm.vxd`, `vpicd.vxd`, `vtd.vxd`, `vkd.vxd`, `vmouse.vxd`, `vdd.vxd`,
//! `ifsmgr.vxd`, `ios.vxd`, `configmg.vxd`, `vfat.vxd`, `vcache.vxd`,
//! `vwin32.vxd`, `vxdldr.vxd`, and `ntkern.vxd`.

use std::collections::{BTreeMap, VecDeque};

// ============================================================================
// Standard Win9x VxD Device IDs
// ============================================================================

pub const VMM_DEVICE_ID: u16 = 0x0001;
pub const VPICD_DEVICE_ID: u16 = 0x0003;
pub const VTD_DEVICE_ID: u16 = 0x0005;
pub const VDD_DEVICE_ID: u16 = 0x000A;
pub const VMOUSE_DEVICE_ID: u16 = 0x000C;
pub const VKD_DEVICE_ID: u16 = 0x000D;
pub const IOS_DEVICE_ID: u16 = 0x0010;
pub const VXDLDR_DEVICE_ID: u16 = 0x0027;
pub const VWIN32_DEVICE_ID: u16 = 0x002A;
pub const CONFIGMG_DEVICE_ID: u16 = 0x0033;
pub const NTKERN_DEVICE_ID: u16 = 0x003D;
pub const IFSMGR_DEVICE_ID: u16 = 0x0040;
pub const VFAT_DEVICE_ID: u16 = 0x0486;
pub const VCACHE_DEVICE_ID: u16 = 0x048B;

// VMM page/heap allocation flags
pub const PG_VM: u32 = 0;
pub const PG_SYS: u32 = 1;
pub const PAGEZEROINIT: u32 = 0x0000_0001;
pub const PAGEFIXED: u32 = 0x0000_0008;
pub const HEAPZEROINIT: u32 = 0x0000_0001;
pub const VMM_PAGE_SIZE: usize = 4096;

// VWIN32 DIOC codes
pub const DIOC_OPEN: u32 = 0;
pub const DIOC_CLOSEHANDLE: u32 = 0xFFFF_FFFF;
pub const VWIN32_DIOC_DOS_IOCTL: u32 = 1;
pub const VWIN32_DIOC_DOS_INT25: u32 = 2;
pub const VWIN32_DIOC_DOS_INT26: u32 = 3;
pub const VWIN32_DIOC_DOS_INT13: u32 = 4;
pub const VWIN32_DIOC_DOS_DRIVEINFO: u32 = 6;

// VxD control messages
pub const SYS_CRITICAL_INIT: u32 = 0x0000;
pub const DEVICE_INIT: u32 = 0x0001;
pub const SYS_DYNAMIC_DEVICE_INIT: u32 = 0x001B;
pub const SYS_DYNAMIC_DEVICE_EXIT: u32 = 0x001C;
pub const W32_DEVICEIOCONTROL: u32 = 0x0023;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VxdError {
    DeviceNotFound(u16),
    DeviceNameNotFound(String),
    ServiceNotFound { vxd_id: u16, ordinal: u16 },
    InvalidArgument(&'static str),
    OutOfMemory,
    NotFound(String),
    AlreadyExists(String),
    IoError(String),
}

/// 8-byte space-padded ASCII VxD name (`DDB_Name`).
pub fn make_ddb_name(name: &str) -> [u8; 8] {
    let mut out = [b' '; 8];
    let stem = name
        .trim()
        .trim_end_matches(".vxd")
        .trim_end_matches(".VXD")
        .to_ascii_uppercase();
    for (dst, src) in out.iter_mut().zip(stem.as_bytes().iter()) {
        *dst = *src;
    }
    out
}

/// Windows 9x `VxD_Desc_Block` (DDB).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdDdb {
    pub req_device_number: u16,
    pub sdk_version: u16,
    pub dev_major_version: u8,
    pub dev_minor_version: u8,
    pub name: [u8; 8],
    pub init_order: u32,
    pub control_proc_id: u32,
    pub dynamic: bool,
    pub ref_count: u32,
    pub services: BTreeMap<u16, String>,
}

impl VxdDdb {
    pub fn name_str(&self) -> String {
        String::from_utf8_lossy(&self.name).trim_end().to_string()
    }
}

// ============================================================================
// 1. vmm.vxd (Virtual Machine Manager)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmmPageAlloc {
    pub handle: u32,
    pub linear_addr: u32,
    pub num_pages: u32,
    pub page_type: u32,
    pub owner_vm: u32,
    pub flags: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct VmmVxd {
    cur_vm: u32,
    vms: Vec<u32>,
    next_vm_handle: u32,
    next_page_handle: u32,
    next_page_linear: u32,
    page_allocs: BTreeMap<u32, VmmPageAlloc>,
    next_heap_addr: u32,
    heap_allocs: BTreeMap<u32, Vec<u8>>,
    v86_int_chains: BTreeMap<u8, Vec<u32>>,
}

impl Default for VmmVxd {
    fn default() -> Self {
        Self::new()
    }
}

impl VmmVxd {
    pub const SYSTEM_VM_HANDLE: u32 = 0xC000_1000;

    pub fn new() -> Self {
        Self {
            cur_vm: Self::SYSTEM_VM_HANDLE,
            vms: vec![Self::SYSTEM_VM_HANDLE],
            next_vm_handle: Self::SYSTEM_VM_HANDLE + 0x1000,
            next_page_handle: 1,
            next_page_linear: 0xC100_0000,
            page_allocs: BTreeMap::new(),
            next_heap_addr: 0xC800_0000,
            heap_allocs: BTreeMap::new(),
            v86_int_chains: BTreeMap::new(),
        }
    }

    /// `_PageAllocate(nPages, pType, hVM, AlignMask, minPhys, maxPhys, PhysAddr, flags)`
    pub fn page_allocate(
        &mut self,
        n_pages: u32,
        p_type: u32,
        hvm: u32,
        flags: u32,
    ) -> Result<VmmPageAlloc, VxdError> {
        if n_pages == 0 || n_pages > 4096 {
            return Err(VxdError::InvalidArgument("n_pages out of range"));
        }
        let byte_len = (n_pages as usize) * VMM_PAGE_SIZE;
        let fill = if (flags & PAGEZEROINIT) != 0 { 0u8 } else { 0xCCu8 };
        let handle = self.next_page_handle;
        self.next_page_handle = self.next_page_handle.wrapping_add(1).max(1);
        let linear_addr = self.next_page_linear;
        self.next_page_linear = self.next_page_linear.wrapping_add(byte_len as u32);
        let alloc = VmmPageAlloc {
            handle,
            linear_addr,
            num_pages: n_pages,
            page_type: p_type,
            owner_vm: if hvm == 0 { self.cur_vm } else { hvm },
            flags,
            data: vec![fill; byte_len],
        };
        self.page_allocs.insert(handle, alloc.clone());
        Ok(alloc)
    }

    pub fn page_free(&mut self, handle: u32) -> Result<(), VxdError> {
        self.page_allocs
            .remove(&handle)
            .map(|_| ())
            .ok_or(VxdError::InvalidArgument("unknown page handle"))
    }

    pub fn page_count(&self) -> usize {
        self.page_allocs.values().map(|p| p.num_pages as usize).sum()
    }

    /// `_HeapAllocate(nBytes, flags)`
    pub fn heap_allocate(&mut self, n_bytes: u32, flags: u32) -> Result<u32, VxdError> {
        if n_bytes == 0 || n_bytes > 16 * 1024 * 1024 {
            return Err(VxdError::InvalidArgument("n_bytes out of range"));
        }
        let addr = self.next_heap_addr;
        let aligned = (n_bytes.saturating_add(15)) & !15;
        self.next_heap_addr = self.next_heap_addr.wrapping_add(aligned);
        let fill = if (flags & HEAPZEROINIT) != 0 { 0u8 } else { 0xCDu8 };
        self.heap_allocs.insert(addr, vec![fill; n_bytes as usize]);
        Ok(addr)
    }

    pub fn heap_free(&mut self, addr: u32) -> Result<(), VxdError> {
        self.heap_allocs
            .remove(&addr)
            .map(|_| ())
            .ok_or(VxdError::InvalidArgument("unknown heap block"))
    }

    pub fn heap_slice(&self, addr: u32) -> Option<&[u8]> {
        self.heap_allocs.get(&addr).map(Vec::as_slice)
    }

    /// `Get_Cur_VM_Handle`
    pub fn get_cur_vm_handle(&self) -> u32 {
        self.cur_vm
    }

    pub fn create_vm(&mut self) -> u32 {
        let hvm = self.next_vm_handle;
        self.next_vm_handle = self.next_vm_handle.wrapping_add(0x1000);
        self.vms.push(hvm);
        hvm
    }

    pub fn switch_vm(&mut self, hvm: u32) -> Result<(), VxdError> {
        if !self.vms.contains(&hvm) {
            return Err(VxdError::InvalidArgument("unknown VM handle"));
        }
        self.cur_vm = hvm;
        Ok(())
    }

    /// `Hook_V86_Int_Chain(int_num, handler_id)`
    pub fn hook_v86_int_chain(&mut self, int_num: u8, handler_id: u32) {
        let chain = self.v86_int_chains.entry(int_num).or_default();
        chain.insert(0, handler_id);
    }

    pub fn unhook_v86_int_chain(&mut self, int_num: u8, handler_id: u32) -> bool {
        if let Some(chain) = self.v86_int_chains.get_mut(&int_num) {
            if let Some(pos) = chain.iter().position(|&id| id == handler_id) {
                chain.remove(pos);
                return true;
            }
        }
        false
    }

    pub fn get_v86_int_chain(&self, int_num: u8) -> &[u32] {
        self.v86_int_chains
            .get(&int_num)
            .map_or(&[], Vec::as_slice)
    }
}

// ============================================================================
// 2. vpicd.vxd (Virtual Programmable Interrupt Controller)
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct VpicdVxd {
    irq_owners: [Option<u16>; 16],
    imr_mask: u16,
    irr_pending: u16,
    isr_in_service: u16,
}

impl VpicdVxd {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn virtualize_irq(&mut self, irq: u8, owner_vxd: u16) -> Result<(), VxdError> {
        if irq >= 16 {
            return Err(VxdError::InvalidArgument("irq >= 16"));
        }
        self.irq_owners[irq as usize] = Some(owner_vxd);
        Ok(())
    }

    pub fn unvirtualize_irq(&mut self, irq: u8) -> Result<(), VxdError> {
        if irq >= 16 {
            return Err(VxdError::InvalidArgument("irq >= 16"));
        }
        self.irq_owners[irq as usize] = None;
        Ok(())
    }

    pub fn physically_mask(&mut self, irq: u8) {
        if irq < 16 {
            self.imr_mask |= 1u16 << irq;
        }
    }

    pub fn physically_unmask(&mut self, irq: u8) {
        if irq < 16 {
            self.imr_mask &= !(1u16 << irq);
        }
    }

    pub fn set_int_request(&mut self, irq: u8) {
        if irq < 16 {
            self.irr_pending |= 1u16 << irq;
        }
    }

    pub fn clear_int_request(&mut self, irq: u8) {
        if irq < 16 {
            self.irr_pending &= !(1u16 << irq);
        }
    }

    pub fn acknowledge_highest(&mut self) -> Option<u8> {
        let deliverable = self.irr_pending & !self.imr_mask;
        if deliverable == 0 {
            return None;
        }
        let irq = deliverable.trailing_zeros() as u8;
        self.irr_pending &= !(1u16 << irq);
        self.isr_in_service |= 1u16 << irq;
        Some(irq)
    }

    pub fn phys_eoi(&mut self, irq: u8) {
        if irq < 16 {
            self.isr_in_service &= !(1u16 << irq);
        }
    }

    pub fn irq_owner(&self, irq: u8) -> Option<u16> {
        self.irq_owners.get(irq as usize).copied().flatten()
    }
}

// ============================================================================
// 3. vtd.vxd (Virtual Timer Device)
// ============================================================================

#[derive(Debug, Clone)]
pub struct VtdVxd {
    cur_ms: u32,
    ticks_840ns: u64,
    min_int_period_ms: u32,
}

impl Default for VtdVxd {
    fn default() -> Self {
        Self::new()
    }
}

impl VtdVxd {
    pub fn new() -> Self {
        Self {
            cur_ms: 0,
            ticks_840ns: 0,
            min_int_period_ms: 55,
        }
    }

    pub fn get_cur_time(&self) -> u32 {
        self.cur_ms
    }

    pub fn get_real_time(&self) -> u64 {
        self.ticks_840ns
    }

    pub fn begin_min_int_period(&mut self, period_ms: u32) {
        let p = period_ms.clamp(1, 55);
        if p < self.min_int_period_ms {
            self.min_int_period_ms = p;
        }
    }

    pub fn end_min_int_period(&mut self, _period_ms: u32) {
        self.min_int_period_ms = 55;
    }

    pub fn advance_ms(&mut self, delta_ms: u32) {
        self.cur_ms = self.cur_ms.wrapping_add(delta_ms);
        // 1.193182 MHz PIT frequency => ~1193 ticks per ms (838 ns each).
        self.ticks_840ns = self.ticks_840ns.saturating_add((delta_ms as u64) * 1193);
    }

    pub fn min_int_period_ms(&self) -> u32 {
        self.min_int_period_ms
    }
}

// ============================================================================
// 4. vkd.vxd (Virtual Keyboard Device)
// ============================================================================

#[derive(Debug, Clone, Default)]
pub struct VkdVxd {
    scancode_queue: VecDeque<u8>,
    hotkeys: BTreeMap<(u8, u16), u32>,
    shift_state: u16,
}

impl VkdVxd {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn define_hotkey(&mut self, scan_code: u8, shift_mask: u16, callback_id: u32) {
        self.hotkeys.insert((scan_code, shift_mask), callback_id);
    }

    pub fn remove_hotkey(&mut self, scan_code: u8, shift_mask: u16) -> bool {
        self.hotkeys.remove(&(scan_code, shift_mask)).is_some()
    }

    pub fn force_keys(&mut self, scancodes: &[u8]) {
        self.scancode_queue.extend(scancodes.iter().copied());
    }

    pub fn read_scancode(&mut self) -> Option<u8> {
        self.scancode_queue.pop_front()
    }

    pub fn set_shift_state(&mut self, state: u16) {
        self.shift_state = state;
    }

    pub fn shift_state(&self) -> u16 {
        self.shift_state
    }
}

// ============================================================================
// 5. vmouse.vxd (Virtual Mouse Device)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VmouseEvent {
    pub x: i32,
    pub y: i32,
    pub buttons: u8,
}

#[derive(Debug, Clone, Default)]
pub struct VmouseVxd {
    x: i32,
    y: i32,
    buttons: u8,
    queue: VecDeque<VmouseEvent>,
}

impl VmouseVxd {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn post_pointer_event(&mut self, dx: i32, dy: i32, buttons: u8) {
        self.x += dx;
        self.y += dy;
        self.buttons = buttons;
        self.queue.push_back(VmouseEvent {
            x: self.x,
            y: self.y,
            buttons,
        });
    }

    pub fn pop_pointer_event(&mut self) -> Option<VmouseEvent> {
        self.queue.pop_front()
    }

    pub fn position(&self) -> (i32, i32, u8) {
        (self.x, self.y, self.buttons)
    }
}

// ============================================================================
// 6. vdd.vxd (Virtual Display Device)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VddMode {
    pub mode_num: u16,
    pub width: u16,
    pub height: u16,
    pub bpp: u8,
    pub text_mode: bool,
}

#[derive(Debug, Clone)]
pub struct VddVxd {
    mode: VddMode,
    registered_driver: Option<String>,
    crtc_regs: [u8; 25],
}

impl Default for VddVxd {
    fn default() -> Self {
        Self::new()
    }
}

impl VddVxd {
    pub fn new() -> Self {
        Self {
            mode: VddMode {
                mode_num: 0x03,
                width: 80,
                height: 25,
                bpp: 4,
                text_mode: true,
            },
            registered_driver: None,
            crtc_regs: [0; 25],
        }
    }

    pub fn set_mode(&mut self, mode: VddMode) {
        self.mode = mode;
    }

    pub fn get_mode(&self) -> VddMode {
        self.mode
    }

    pub fn register_display_driver(&mut self, name: &str) {
        self.registered_driver = Some(name.to_string());
    }

    pub fn write_crtc(&mut self, index: usize, value: u8) {
        if index < self.crtc_regs.len() {
            self.crtc_regs[index] = value;
        }
    }

    pub fn read_crtc(&self, index: usize) -> u8 {
        self.crtc_regs.get(index).copied().unwrap_or(0)
    }
}

// ============================================================================
// 7. ifsmgr.vxd (Installable File System Manager + LFN 8.3 Generator)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ring0FileOp {
    OpenCreate,
    Read,
    Write,
    Close,
    GetFileSize,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ring0FileResult {
    pub handle: u32,
    pub bytes_transferred: usize,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct Ring0OpenHandle {
    path_key: String,
    cursor: usize,
}

/// `ifsmgr.vxd`: `IFSMgr_Ring0_FileIO` and VFAT LFN -> 8.3 short-name generation.
#[derive(Debug, Clone, Default)]
pub struct IfsMgrVxd {
    files: BTreeMap<String, Vec<u8>>,
    next_handle: u32,
    open_handles: BTreeMap<u32, Ring0OpenHandle>,
}

impl IfsMgrVxd {
    pub fn new() -> Self {
        Self {
            files: BTreeMap::new(),
            next_handle: 1,
            open_handles: BTreeMap::new(),
        }
    }

    /// Generates an authentic Win9x VFAT 8.3 short filename from a Long File Name (LFN),
    /// resolving collisions against `existing_short_names` with `~1`, `~2`, ... suffixes.
    pub fn generate_short_name_83(long_name: &str, existing_short_names: &[String]) -> String {
        let trimmed = long_name.trim();
        let existing_upper: Vec<String> = existing_short_names
            .iter()
            .map(|s| s.to_ascii_uppercase())
            .collect();

        // Split on the last dot (ignoring leading dots).
        let trimmed_leading = trimmed.trim_start_matches('.');
        let (raw_base, raw_ext) = match trimmed_leading.rfind('.') {
            Some(dot_pos) if dot_pos > 0 => (&trimmed_leading[..dot_pos], &trimmed_leading[dot_pos + 1..]),
            _ => (trimmed_leading, ""),
        };

        let is_valid_83_char = |c: char| -> bool {
            c.is_ascii_alphanumeric()
                || matches!(
                    c,
                    '!' | '#' | '$' | '%' | '&' | '\'' | '(' | ')' | '-' | '@' | '^' | '_' | '`' | '{' | '}' | '~'
                )
        };

        let mut lossy = trimmed.starts_with('.') || trimmed.contains(' ');
        let mut clean_base = String::new();
        for ch in raw_base.chars() {
            if ch == ' ' || ch == '.' {
                lossy = true;
                continue;
            }
            if is_valid_83_char(ch) {
                clean_base.push(ch.to_ascii_uppercase());
            } else {
                lossy = true;
                clean_base.push('_');
            }
        }
        if clean_base.is_empty() {
            clean_base.push('_');
            lossy = true;
        }

        let mut clean_ext = String::new();
        for ch in raw_ext.chars() {
            if ch == ' ' {
                lossy = true;
                continue;
            }
            if is_valid_83_char(ch) {
                clean_ext.push(ch.to_ascii_uppercase());
            } else {
                lossy = true;
                clean_ext.push('_');
            }
        }
        if clean_ext.len() > 3 {
            clean_ext.truncate(3);
            lossy = true;
        }

        if !lossy && clean_base.len() <= 8 {
            let direct = if clean_ext.is_empty() {
                clean_base.clone()
            } else {
                format!("{clean_base}.{clean_ext}")
            };
            if !existing_upper.contains(&direct) {
                return direct;
            }
        }

        for n in 1u32..=999_999 {
            let suffix = format!("~{n}");
            let max_prefix = 8usize.saturating_sub(suffix.len());
            let prefix: String = clean_base.chars().take(max_prefix).collect();
            let candidate = if clean_ext.is_empty() {
                format!("{prefix}{suffix}")
            } else {
                format!("{prefix}{suffix}.{clean_ext}")
            };
            if !existing_upper.contains(&candidate) {
                return candidate;
            }
        }
        "NONAME~1".to_string()
    }

    /// `IFSMgr_Ring0_FileIO` dispatcher.
    pub fn ring0_file_io(
        &mut self,
        op: Ring0FileOp,
        path_or_handle: &str,
        handle: u32,
        data: &[u8],
    ) -> Result<Ring0FileResult, VxdError> {
        match op {
            Ring0FileOp::OpenCreate => {
                let key = path_or_handle.to_ascii_uppercase();
                self.files.entry(key.clone()).or_default();
                let h = self.next_handle;
                self.next_handle = self.next_handle.wrapping_add(1).max(1);
                self.open_handles.insert(
                    h,
                    Ring0OpenHandle {
                        path_key: key,
                        cursor: 0,
                    },
                );
                Ok(Ring0FileResult {
                    handle: h,
                    bytes_transferred: 0,
                    data: Vec::new(),
                })
            }
            Ring0FileOp::Write => {
                let oh = self
                    .open_handles
                    .get_mut(&handle)
                    .ok_or(VxdError::InvalidArgument("invalid Ring0 handle"))?;
                let buf = self
                    .files
                    .get_mut(&oh.path_key)
                    .ok_or_else(|| VxdError::NotFound(oh.path_key.clone()))?;
                let end = oh.cursor + data.len();
                if end > buf.len() {
                    buf.resize(end, 0);
                }
                buf[oh.cursor..end].copy_from_slice(data);
                oh.cursor = end;
                Ok(Ring0FileResult {
                    handle,
                    bytes_transferred: data.len(),
                    data: Vec::new(),
                })
            }
            Ring0FileOp::Read => {
                let oh = self
                    .open_handles
                    .get_mut(&handle)
                    .ok_or(VxdError::InvalidArgument("invalid Ring0 handle"))?;
                let buf = self
                    .files
                    .get(&oh.path_key)
                    .ok_or_else(|| VxdError::NotFound(oh.path_key.clone()))?;
                let req = if data.is_empty() {
                    buf.len().saturating_sub(oh.cursor)
                } else {
                    data.len().min(buf.len().saturating_sub(oh.cursor))
                };
                let slice = buf[oh.cursor..oh.cursor + req].to_vec();
                oh.cursor += slice.len();
                Ok(Ring0FileResult {
                    handle,
                    bytes_transferred: slice.len(),
                    data: slice,
                })
            }
            Ring0FileOp::GetFileSize => {
                let oh = self
                    .open_handles
                    .get(&handle)
                    .ok_or(VxdError::InvalidArgument("invalid Ring0 handle"))?;
                let len = self
                    .files
                    .get(&oh.path_key)
                    .map_or(0, Vec::len);
                Ok(Ring0FileResult {
                    handle,
                    bytes_transferred: len,
                    data: Vec::new(),
                })
            }
            Ring0FileOp::Close => {
                self.open_handles
                    .remove(&handle)
                    .ok_or(VxdError::InvalidArgument("invalid Ring0 handle"))?;
                Ok(Ring0FileResult {
                    handle,
                    bytes_transferred: 0,
                    data: Vec::new(),
                })
            }
            Ring0FileOp::Delete => {
                let key = path_or_handle.to_ascii_uppercase();
                self.files
                    .remove(&key)
                    .ok_or_else(|| VxdError::NotFound(key))?;
                Ok(Ring0FileResult {
                    handle: 0,
                    bytes_transferred: 0,
                    data: Vec::new(),
                })
            }
        }
    }
}

// ============================================================================
// 8. ios.vxd (I/O Supervisor)
// ============================================================================

#[derive(Debug, Clone)]
pub struct IosDevice {
    pub unit_id: u8,
    pub name: String,
    pub sector_size: usize,
    pub sectors: BTreeMap<u64, Vec<u8>>,
}

#[derive(Debug, Clone, Default)]
pub struct IosVxd {
    devices: BTreeMap<u8, IosDevice>,
    io_count: u64,
}

impl IosVxd {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_dcb(&mut self, unit_id: u8, name: &str, sector_size: usize) {
        self.devices.insert(
            unit_id,
            IosDevice {
                unit_id,
                name: name.to_string(),
                sector_size: sector_size.max(512),
                sectors: BTreeMap::new(),
            },
        );
    }

    pub fn write_sector(&mut self, unit_id: u8, lba: u64, data: &[u8]) -> Result<(), VxdError> {
        let dev = self
            .devices
            .get_mut(&unit_id)
            .ok_or(VxdError::InvalidArgument("unknown IOS unit"))?;
        let mut sector = vec![0u8; dev.sector_size];
        let copy_len = data.len().min(dev.sector_size);
        sector[..copy_len].copy_from_slice(&data[..copy_len]);
        dev.sectors.insert(lba, sector);
        self.io_count += 1;
        Ok(())
    }

    pub fn read_sector(&mut self, unit_id: u8, lba: u64) -> Result<Vec<u8>, VxdError> {
        let dev = self
            .devices
            .get(&unit_id)
            .ok_or(VxdError::InvalidArgument("unknown IOS unit"))?;
        self.io_count += 1;
        Ok(dev
            .sectors
            .get(&lba)
            .cloned()
            .unwrap_or_else(|| vec![0u8; dev.sector_size]))
    }

    pub fn total_io_ops(&self) -> u64 {
        self.io_count
    }
}

// ============================================================================
// 9. configmg.vxd (Plug & Play Configuration Manager DevNode Tree)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PnPDevNode {
    pub handle: u32,
    pub parent: u32,
    pub device_id: String,
    pub status: u32,
    pub problem: u32,
    pub irq: Option<u8>,
    pub io_base: Option<u16>,
    pub mem_base: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct ConfigMgVxd {
    next_handle: u32,
    nodes: BTreeMap<u32, PnPDevNode>,
}

impl Default for ConfigMgVxd {
    fn default() -> Self {
        Self::new()
    }
}

impl ConfigMgVxd {
    pub const ROOT_DEVNODE: u32 = 1;

    pub fn new() -> Self {
        let mut nodes = BTreeMap::new();
        nodes.insert(
            Self::ROOT_DEVNODE,
            PnPDevNode {
                handle: Self::ROOT_DEVNODE,
                parent: 0,
                device_id: "HTREE\\ROOT\\0".to_string(),
                status: 0x0000_0001, // DN_ROOT_ENUMERATED
                problem: 0,
                irq: None,
                io_base: None,
                mem_base: None,
            },
        );
        Self {
            next_handle: 2,
            nodes,
        }
    }

    pub fn create_devnode(&mut self, parent: u32, device_id: &str) -> Result<u32, VxdError> {
        if !self.nodes.contains_key(&parent) {
            return Err(VxdError::InvalidArgument("parent devnode not found"));
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.nodes.insert(
            handle,
            PnPDevNode {
                handle,
                parent,
                device_id: device_id.to_string(),
                status: 0x0000_000A, // DN_DRIVER_LOADED | DN_STARTED
                problem: 0,
                irq: None,
                io_base: None,
                mem_base: None,
            },
        );
        Ok(handle)
    }

    pub fn allocate_resources(
        &mut self,
        devnode: u32,
        irq: Option<u8>,
        io_base: Option<u16>,
        mem_base: Option<u32>,
    ) -> Result<(), VxdError> {
        let node = self
            .nodes
            .get_mut(&devnode)
            .ok_or(VxdError::InvalidArgument("devnode not found"))?;
        node.irq = irq;
        node.io_base = io_base;
        node.mem_base = mem_base;
        Ok(())
    }

    pub fn locate_devnode(&self, device_id: &str) -> Option<&PnPDevNode> {
        self.nodes
            .values()
            .find(|n| n.device_id.eq_ignore_ascii_case(device_id))
    }

    pub fn get_children(&self, parent: u32) -> Vec<u32> {
        self.nodes
            .values()
            .filter(|n| n.parent == parent)
            .map(|n| n.handle)
            .collect()
    }
}

// ============================================================================
// 10. vfat.vxd (32-bit VFAT LFN Filesystem Driver)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfatFileEntry {
    pub long_name: String,
    pub short_name: String,
    pub data: Vec<u8>,
    pub attributes: u8,
}

#[derive(Debug, Clone, Default)]
pub struct VfatVxd {
    entries: Vec<VfatFileEntry>,
}

impl VfatVxd {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create_file(&mut self, long_name: &str, data: Vec<u8>) -> Result<&VfatFileEntry, VxdError> {
        if self
            .entries
            .iter()
            .any(|e| e.long_name.eq_ignore_ascii_case(long_name))
        {
            return Err(VxdError::AlreadyExists(long_name.to_string()));
        }
        let existing_short: Vec<String> = self.entries.iter().map(|e| e.short_name.clone()).collect();
        let short_name = IfsMgrVxd::generate_short_name_83(long_name, &existing_short);
        self.entries.push(VfatFileEntry {
            long_name: long_name.to_string(),
            short_name,
            data,
            attributes: 0x20, // FILE_ATTRIBUTE_ARCHIVE
        });
        Ok(self.entries.last().expect("entry just pushed"))
    }

    /// Looks up a VFAT entry by either its Long File Name or its 8.3 short name (case-insensitive).
    pub fn lookup(&self, name: &str) -> Option<&VfatFileEntry> {
        self.entries.iter().find(|e| {
            e.long_name.eq_ignore_ascii_case(name) || e.short_name.eq_ignore_ascii_case(name)
        })
    }

    pub fn delete(&mut self, name: &str) -> bool {
        if let Some(pos) = self.entries.iter().position(|e| {
            e.long_name.eq_ignore_ascii_case(name) || e.short_name.eq_ignore_ascii_case(name)
        }) {
            self.entries.remove(pos);
            true
        } else {
            false
        }
    }
}

// ============================================================================
// 11. vcache.vxd (LRU Disk Cache)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct VcacheBlockKey {
    pub volume_id: u32,
    pub block_num: u64,
}

#[derive(Debug, Clone)]
struct VcacheBlock {
    data: Vec<u8>,
    dirty: bool,
    last_used_tick: u64,
}

#[derive(Debug, Clone)]
pub struct VcacheVxd {
    max_blocks: usize,
    tick: u64,
    blocks: BTreeMap<VcacheBlockKey, VcacheBlock>,
    hits: u64,
    misses: u64,
    evictions: u64,
    flushed_dirty_blocks: Vec<(VcacheBlockKey, Vec<u8>)>,
}

impl Default for VcacheVxd {
    fn default() -> Self {
        Self::new(64)
    }
}

impl VcacheVxd {
    pub fn new(max_blocks: usize) -> Self {
        Self {
            max_blocks: max_blocks.max(1),
            tick: 0,
            blocks: BTreeMap::new(),
            hits: 0,
            misses: 0,
            evictions: 0,
            flushed_dirty_blocks: Vec::new(),
        }
    }

    pub fn find_block(&mut self, key: VcacheBlockKey) -> Option<&[u8]> {
        self.tick += 1;
        let tick = self.tick;
        if let Some(blk) = self.blocks.get_mut(&key) {
            blk.last_used_tick = tick;
            self.hits += 1;
            Some(blk.data.as_slice())
        } else {
            self.misses += 1;
            None
        }
    }

    pub fn insert_block(&mut self, key: VcacheBlockKey, data: Vec<u8>, dirty: bool) {
        self.tick += 1;
        let tick = self.tick;
        if !self.blocks.contains_key(&key) && self.blocks.len() >= self.max_blocks {
            if let Some((&lru_key, _)) = self
                .blocks
                .iter()
                .min_by_key(|(_, blk)| blk.last_used_tick)
            {
                if let Some(evicted) = self.blocks.remove(&lru_key) {
                    self.evictions += 1;
                    if evicted.dirty {
                        self.flushed_dirty_blocks.push((lru_key, evicted.data));
                    }
                }
            }
        }
        self.blocks.insert(
            key,
            VcacheBlock {
                data,
                dirty,
                last_used_tick: tick,
            },
        );
    }

    pub fn flush_volume(&mut self, volume_id: u32) -> usize {
        let mut flushed = 0usize;
        for (&key, blk) in self.blocks.iter_mut() {
            if key.volume_id == volume_id && blk.dirty {
                blk.dirty = false;
                self.flushed_dirty_blocks.push((key, blk.data.clone()));
                flushed += 1;
            }
        }
        flushed
    }

    pub fn stats(&self) -> (u64, u64, u64) {
        (self.hits, self.misses, self.evictions)
    }

    pub fn flushed_dirty_blocks(&self) -> &[(VcacheBlockKey, Vec<u8>)] {
        &self.flushed_dirty_blocks
    }
}

// ============================================================================
// 12. vwin32.vxd (Win32 Ring-3 -> Ring-0 DeviceIoControl + DIOC Completion)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiocCompletion {
    pub vxd_name: String,
    pub ioctl_code: u32,
    pub overlapped_event: Option<u32>,
    pub bytes_returned: usize,
    pub status: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiocResult {
    pub status: u32,
    pub out_buf: Vec<u8>,
}

#[derive(Debug, Clone, Default)]
pub struct Vwin32Vxd {
    completions: Vec<DiocCompletion>,
}

impl Vwin32Vxd {
    pub fn new() -> Self {
        Self::default()
    }

    /// `VWIN32_DIOCCompletionRoutine` & synchronous/asynchronous `DeviceIoControl` dispatch.
    pub fn device_io_control(
        &mut self,
        vxd_name: &str,
        ioctl_code: u32,
        in_buf: &[u8],
        overlapped_event: Option<u32>,
    ) -> DiocResult {
        let out_buf = match ioctl_code {
            DIOC_OPEN | DIOC_CLOSEHANDLE => Vec::new(),
            VWIN32_DIOC_DOS_DRIVEINFO => {
                // Return a compact 16-byte synthetic FAT32 drive geometry response.
                let mut info = vec![0u8; 16];
                info[0..4].copy_from_slice(&512u32.to_le_bytes()); // bytes/sector
                info[4..8].copy_from_slice(&8u32.to_le_bytes()); // sectors/cluster
                info[8..12].copy_from_slice(&65536u32.to_le_bytes()); // total clusters
                info[12..16].copy_from_slice(&32768u32.to_le_bytes()); // free clusters
                info
            }
            VWIN32_DIOC_DOS_IOCTL
            | VWIN32_DIOC_DOS_INT25
            | VWIN32_DIOC_DOS_INT26
            | VWIN32_DIOC_DOS_INT13 => in_buf.to_vec(),
            _ => in_buf.to_vec(),
        };

        self.completions.push(DiocCompletion {
            vxd_name: vxd_name.to_ascii_uppercase(),
            ioctl_code,
            overlapped_event,
            bytes_returned: out_buf.len(),
            status: 0,
        });

        DiocResult { status: 0, out_buf }
    }

    pub fn completions(&self) -> &[DiocCompletion] {
        &self.completions
    }
}

// ============================================================================
// 13. vxdldr.vxd (Dynamic VxD Loader state)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdLdrEvent {
    pub name: String,
    pub control_msg: u32,
}

#[derive(Debug, Clone, Default)]
pub struct VxdLdrVxd {
    event_log: Vec<VxdLdrEvent>,
}

impl VxdLdrVxd {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn log_event(&mut self, name: &str, control_msg: u32) {
        self.event_log.push(VxdLdrEvent {
            name: name.to_ascii_uppercase(),
            control_msg,
        });
    }

    pub fn events(&self) -> &[VxdLdrEvent] {
        &self.event_log
    }
}

// ============================================================================
// 14. ntkern.vxd (Win98/ME WDM Kernel Shim)
// ============================================================================

pub const IRP_MJ_CREATE: u8 = 0x00;
pub const IRP_MJ_CLOSE: u8 = 0x02;
pub const IRP_MJ_READ: u8 = 0x03;
pub const IRP_MJ_WRITE: u8 = 0x04;
pub const IRP_MJ_DEVICE_CONTROL: u8 = 0x0E;
pub const IRP_MJ_PNP: u8 = 0x1B;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WdmDriverObject {
    pub driver_id: u32,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WdmDeviceObject {
    pub device_id: u32,
    pub driver_id: u32,
    pub device_name: String,
    pub irp_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IrpCompletion {
    pub status: i32,
    pub information: usize,
}

#[derive(Debug, Clone)]
pub struct NtKernVxd {
    next_driver_id: u32,
    next_device_id: u32,
    drivers: BTreeMap<u32, WdmDriverObject>,
    devices: BTreeMap<u32, WdmDeviceObject>,
    system_time_100ns: u64,
}

impl Default for NtKernVxd {
    fn default() -> Self {
        Self::new()
    }
}

impl NtKernVxd {
    pub fn new() -> Self {
        Self {
            next_driver_id: 1,
            next_device_id: 1,
            drivers: BTreeMap::new(),
            devices: BTreeMap::new(),
            // 1998-06-25 Windows 98 release epoch in 100ns FILETIME ticks
            system_time_100ns: 125_430_208_000_000_000,
        }
    }

    pub fn load_wdm_driver(&mut self, name: &str) -> u32 {
        let id = self.next_driver_id;
        self.next_driver_id += 1;
        self.drivers.insert(
            id,
            WdmDriverObject {
                driver_id: id,
                name: name.to_string(),
            },
        );
        id
    }

    pub fn io_create_device(&mut self, driver_id: u32, device_name: &str) -> Result<u32, VxdError> {
        if !self.drivers.contains_key(&driver_id) {
            return Err(VxdError::InvalidArgument("unknown WDM driver_id"));
        }
        let dev_id = self.next_device_id;
        self.next_device_id += 1;
        self.devices.insert(
            dev_id,
            WdmDeviceObject {
                device_id: dev_id,
                driver_id,
                device_name: device_name.to_string(),
                irp_count: 0,
            },
        );
        Ok(dev_id)
    }

    pub fn io_call_driver(
        &mut self,
        device_id: u32,
        _major_fn: u8,
        payload: &[u8],
    ) -> Result<IrpCompletion, VxdError> {
        let dev = self
            .devices
            .get_mut(&device_id)
            .ok_or(VxdError::InvalidArgument("unknown WDM device_id"))?;
        dev.irp_count += 1;
        Ok(IrpCompletion {
            status: 0, // STATUS_SUCCESS
            information: payload.len(),
        })
    }

    pub fn ke_query_system_time(&self) -> u64 {
        self.system_time_100ns
    }

    pub fn advance_ms(&mut self, delta_ms: u32) {
        self.system_time_100ns = self
            .system_time_100ns
            .saturating_add((delta_ms as u64) * 10_000);
    }
}

// ============================================================================
// Unified Win9xVxdFabric
// ============================================================================

/// Unified Windows 95/98/ME Virtual Device Driver fabric & `DDB` registry.
#[derive(Debug, Clone)]
pub struct Win9xVxdFabric {
    ddbs: BTreeMap<u16, VxdDdb>,
    pub vmm: VmmVxd,
    pub vpicd: VpicdVxd,
    pub vtd: VtdVxd,
    pub vkd: VkdVxd,
    pub vmouse: VmouseVxd,
    pub vdd: VddVxd,
    pub ifsmgr: IfsMgrVxd,
    pub ios: IosVxd,
    pub configmg: ConfigMgVxd,
    pub vfat: VfatVxd,
    pub vcache: VcacheVxd,
    pub vwin32: Vwin32Vxd,
    pub vxdldr: VxdLdrVxd,
    pub ntkern: NtKernVxd,
}

impl Default for Win9xVxdFabric {
    fn default() -> Self {
        Self::new()
    }
}

impl Win9xVxdFabric {
    pub fn new() -> Self {
        let mut fabric = Self {
            ddbs: BTreeMap::new(),
            vmm: VmmVxd::new(),
            vpicd: VpicdVxd::new(),
            vtd: VtdVxd::new(),
            vkd: VkdVxd::new(),
            vmouse: VmouseVxd::new(),
            vdd: VddVxd::new(),
            ifsmgr: IfsMgrVxd::new(),
            ios: IosVxd::new(),
            configmg: ConfigMgVxd::new(),
            vfat: VfatVxd::new(),
            vcache: VcacheVxd::new(64),
            vwin32: Vwin32Vxd::new(),
            vxdldr: VxdLdrVxd::new(),
            ntkern: NtKernVxd::new(),
        };
        fabric.register_builtin_ddbs();
        fabric
    }

    fn register_builtin_ddbs(&mut self) {
        let builtins: &[(u16, &str, u32, &[(u16, &str)])] = &[
            (
                VMM_DEVICE_ID,
                "VMM",
                0x0000_0000,
                &[
                    (0x0000, "Get_VMM_Version"),
                    (0x0001, "Get_Cur_VM_Handle"),
                    (0x0053, "_PageAllocate"),
                    (0x0055, "_PageFree"),
                    (0x004F, "_HeapAllocate"),
                    (0x0050, "_HeapFree"),
                    (0x0041, "Hook_V86_Int_Chain"),
                ],
            ),
            (
                VPICD_DEVICE_ID,
                "VPICD",
                0x0C00_0000,
                &[
                    (0x0000, "VPICD_Get_Version"),
                    (0x0001, "VPICD_Virtualize_IRQ"),
                    (0x0002, "VPICD_Set_Int_Request"),
                    (0x0005, "VPICD_Phys_EOI"),
                ],
            ),
            (
                VTD_DEVICE_ID,
                "VTD",
                0x1400_0000,
                &[
                    (0x0000, "VTD_Get_Version"),
                    (0x0004, "VTD_Get_Real_Time"),
                    (0x0007, "VTD_Get_Cur_Time"),
                ],
            ),
            (
                VDD_DEVICE_ID,
                "VDD",
                0x2000_0000,
                &[(0x0000, "VDD_Get_Version")],
            ),
            (
                VMOUSE_DEVICE_ID,
                "VMOUSE",
                0x2400_0000,
                &[(0x0000, "VMOUSE_Get_Version")],
            ),
            (
                VKD_DEVICE_ID,
                "VKD",
                0x2200_0000,
                &[(0x0000, "VKD_Get_Version")],
            ),
            (
                IOS_DEVICE_ID,
                "IOS",
                0x3000_0000,
                &[(0x0000, "IOS_Get_Version")],
            ),
            (
                VXDLDR_DEVICE_ID,
                "VXDLDR",
                0x0400_0000,
                &[
                    (0x0000, "VXDLDR_GetVersion"),
                    (0x0001, "VXDLDR_LoadDevice"),
                    (0x0002, "VXDLDR_UnloadDevice"),
                ],
            ),
            (
                VWIN32_DEVICE_ID,
                "VWIN32",
                0x4000_0000,
                &[
                    (0x0000, "VWIN32_Get_Version"),
                    (0x0001, "VWIN32_DIOCCompletionRoutine"),
                ],
            ),
            (
                CONFIGMG_DEVICE_ID,
                "CONFIGMG",
                0x0800_0000,
                &[(0x0000, "CONFIGMG_Get_Version")],
            ),
            (
                NTKERN_DEVICE_ID,
                "NTKERN",
                0x0900_0000,
                &[(0x0000, "NTKERN_Get_Version")],
            ),
            (
                IFSMGR_DEVICE_ID,
                "IFSMGR",
                0x3200_0000,
                &[
                    (0x0000, "IFSMgr_Get_Version"),
                    (0x0032, "IFSMgr_Ring0_FileIO"),
                ],
            ),
            (
                VFAT_DEVICE_ID,
                "VFAT",
                0x3400_0000,
                &[(0x0000, "VFAT_Get_Version")],
            ),
            (
                VCACHE_DEVICE_ID,
                "VCACHE",
                0x3300_0000,
                &[(0x0000, "VCACHE_Get_Version")],
            ),
        ];

        for &(id, name, init_order, svcs) in builtins {
            let mut services = BTreeMap::new();
            for &(ord, svc_name) in svcs {
                services.insert(ord, svc_name.to_string());
            }
            self.ddbs.insert(
                id,
                VxdDdb {
                    req_device_number: id,
                    sdk_version: 0x040A, // Win98 4.10
                    dev_major_version: 4,
                    dev_minor_version: 10,
                    name: make_ddb_name(name),
                    init_order,
                    control_proc_id: id as u32,
                    dynamic: false,
                    ref_count: 1,
                    services,
                },
            );
        }
    }

    pub fn get_ddb(&self, vxd_id: u16) -> Option<&VxdDdb> {
        self.ddbs.get(&vxd_id)
    }

    pub fn find_ddb_by_name(&self, name: &str) -> Option<&VxdDdb> {
        let target = make_ddb_name(name);
        self.ddbs.values().find(|ddb| ddb.name == target)
    }

    pub fn loaded_vxd_count(&self) -> usize {
        self.ddbs.len()
    }

    pub fn loaded_vxd_names(&self) -> Vec<String> {
        self.ddbs.values().map(VxdDdb::name_str).collect()
    }

    /// `VXDLDR_LoadDevice`: dynamically loads (or bumps refcount of) a `.VXD` module.
    pub fn vxdldr_load_device(
        &mut self,
        name: &str,
        vxd_id: u16,
        init_order: u32,
    ) -> Result<u16, VxdError> {
        let ddb_name = make_ddb_name(name);
        if let Some(existing) = self.ddbs.values_mut().find(|d| d.name == ddb_name) {
            existing.ref_count += 1;
            return Ok(existing.req_device_number);
        }
        let mut services = BTreeMap::new();
        services.insert(0x0000, format!("{}_Get_Version", name.to_ascii_uppercase()));
        self.ddbs.insert(
            vxd_id,
            VxdDdb {
                req_device_number: vxd_id,
                sdk_version: 0x040A,
                dev_major_version: 4,
                dev_minor_version: 10,
                name: ddb_name,
                init_order,
                control_proc_id: vxd_id as u32,
                dynamic: true,
                ref_count: 1,
                services,
            },
        );
        self.vxdldr.log_event(name, SYS_DYNAMIC_DEVICE_INIT);
        Ok(vxd_id)
    }

    /// `VXDLDR_UnloadDevice`: decrements refcount and unloads dynamic VxD when it reaches 0.
    /// Returns `Ok(true)` if unloaded, `Ok(false)` if still referenced.
    pub fn vxdldr_unload_device(&mut self, name: &str) -> Result<bool, VxdError> {
        let target = make_ddb_name(name);
        let Some((&id, _)) = self.ddbs.iter().find(|(_, d)| d.name == target) else {
            return Err(VxdError::DeviceNameNotFound(name.to_string()));
        };
        let should_remove = {
            let ddb = self.ddbs.get_mut(&id).expect("id found");
            if !ddb.dynamic {
                return Err(VxdError::InvalidArgument("cannot unload static VxD"));
            }
            ddb.ref_count = ddb.ref_count.saturating_sub(1);
            ddb.ref_count == 0
        };
        if should_remove {
            self.ddbs.remove(&id);
            self.vxdldr.log_event(name, SYS_DYNAMIC_DEVICE_EXIT);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    /// Dispatches a Win9x `VMMCall` / `VxDCall` 32-bit service ID `((vxd_id << 16) | ordinal)`.
    pub fn dispatch_vxd_call(&mut self, service_dword: u32, args: &[u32]) -> Result<u32, VxdError> {
        let vxd_id = (service_dword >> 16) as u16;
        let ordinal = (service_dword & 0xFFFF) as u16;
        self.call_service(vxd_id, ordinal, args)
    }

    /// Calls a registered VxD service by `(vxd_id, service_ordinal)`.
    pub fn call_service(
        &mut self,
        vxd_id: u16,
        ordinal: u16,
        args: &[u32],
    ) -> Result<u32, VxdError> {
        let ddb = self
            .ddbs
            .get(&vxd_id)
            .ok_or(VxdError::DeviceNotFound(vxd_id))?;
        if !ddb.services.contains_key(&ordinal) {
            return Err(VxdError::ServiceNotFound { vxd_id, ordinal });
        }

        match (vxd_id, ordinal) {
            (_, 0x0000) => Ok(((ddb.dev_major_version as u32) << 8) | (ddb.dev_minor_version as u32)),
            (VMM_DEVICE_ID, 0x0001) => Ok(self.vmm.get_cur_vm_handle()),
            (VMM_DEVICE_ID, 0x0053) => {
                let n_pages = args.first().copied().unwrap_or(1);
                let p_type = args.get(1).copied().unwrap_or(PG_SYS);
                let hvm = args.get(2).copied().unwrap_or(0);
                let flags = args.get(3).copied().unwrap_or(PAGEZEROINIT);
                let alloc = self.vmm.page_allocate(n_pages, p_type, hvm, flags)?;
                Ok(alloc.handle)
            }
            (VMM_DEVICE_ID, 0x0055) => {
                let handle = args.first().copied().unwrap_or(0);
                self.vmm.page_free(handle)?;
                Ok(1)
            }
            (VMM_DEVICE_ID, 0x004F) => {
                let n_bytes = args.first().copied().unwrap_or(0);
                let flags = args.get(1).copied().unwrap_or(HEAPZEROINIT);
                self.vmm.heap_allocate(n_bytes, flags)
            }
            (VMM_DEVICE_ID, 0x0050) => {
                let addr = args.first().copied().unwrap_or(0);
                self.vmm.heap_free(addr)?;
                Ok(1)
            }
            (VMM_DEVICE_ID, 0x0041) => {
                let int_num = args.first().copied().unwrap_or(0) as u8;
                let handler_id = args.get(1).copied().unwrap_or(0);
                self.vmm.hook_v86_int_chain(int_num, handler_id);
                Ok(1)
            }
            (VTD_DEVICE_ID, 0x0004) => Ok((self.vtd.get_real_time() & 0xFFFF_FFFF) as u32),
            (VTD_DEVICE_ID, 0x0007) => Ok(self.vtd.get_cur_time()),
            (VPICD_DEVICE_ID, 0x0001) => {
                let irq = args.first().copied().unwrap_or(0) as u8;
                let owner = args.get(1).copied().unwrap_or(0) as u16;
                self.vpicd.virtualize_irq(irq, owner)?;
                Ok(1)
            }
            (VPICD_DEVICE_ID, 0x0002) => {
                let irq = args.first().copied().unwrap_or(0) as u8;
                self.vpicd.set_int_request(irq);
                Ok(1)
            }
            (VPICD_DEVICE_ID, 0x0005) => {
                let irq = args.first().copied().unwrap_or(0) as u8;
                self.vpicd.phys_eoi(irq);
                Ok(1)
            }
            _ => Ok(0),
        }
    }
}
