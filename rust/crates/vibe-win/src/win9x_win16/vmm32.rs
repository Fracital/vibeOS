//! Windows 95/98/ME `VMM32.VXD`, `IFSMGR.VXD`, and `CONFIGMG.VXD` implementation.
//!
//! Provides:
//! - [`Vmm32Kernel`]: Protected-mode Virtual Machine Manager with `VM_CB`
//!   (System VM + DOS VMs), 32-bit flat page allocator (`_PageAllocate` /
//!   `_PageFree`), VxD service table registry, and cooperative/preemptive
//!   time-slice scheduler.
//! - [`IfsMgr`]: Win9x Installable File System Manager with VFAT Long File Name
//!   (LFN) + 8.3 short alias routing and Ring-0 file I/O (`R0_OpenCreateFile`,
//!   `R0_ReadFile`, `R0_WriteFile`, `R0_CloseFile`).
//! - [`ConfigMg`]: Win9x Plug & Play Configuration Manager device node tree
//!   (`CM_Locate_DevNode`, `CM_Get_Child`, `CM_Get_Sibling`,
//!   `CM_Get_DevNode_Status`).

use std::collections::{BTreeMap, HashMap};

/// Standard x86 4 KiB page size used by `VMM32.VXD`.
pub const VMM_PAGE_SIZE: u32 = 4096;

/// System VM handle is always 1 in this implementation.
pub const SYSTEM_VM_HANDLE: u32 = 1;

// Standard Windows 95/98/ME VxD Device IDs.
pub const VXD_ID_VMM: u16 = 0x0001;
pub const VXD_ID_VPICD: u16 = 0x0003;
pub const VXD_ID_VTD: u16 = 0x0005;
pub const VXD_ID_VDD: u16 = 0x000A;
pub const VXD_ID_VKD: u16 = 0x000D;
pub const VXD_ID_VMD: u16 = 0x000C;
pub const VXD_ID_IOS: u16 = 0x0010;
pub const VXD_ID_IFSMGR: u16 = 0x0040;
pub const VXD_ID_CONFIGMG: u16 = 0x0033;
pub const VXD_ID_VFAT: u16 = 0x0486;
pub const VXD_ID_VCACHE: u16 = 0x048B;

// `_PageAllocate` pool and behavior flags.
pub const PG_VM: u32 = 0x0000_0000;
pub const PG_SYS: u32 = 0x0000_0001;
pub const PG_HOOKED: u32 = 0x0000_0003;
pub const PAGEZEROINIT: u32 = 0x0000_0001;
pub const PAGEFIXED: u32 = 0x0000_0008;
pub const PAGELOCKED: u32 = 0x0000_0080;

// `VM_CB` status flags (`CB_VM_Status`).
pub const VMSTAT_EXCLUSIVE: u32 = 0x0000_0001;
pub const VMSTAT_BACKGROUND: u32 = 0x0000_0002;
pub const VMSTAT_CREATING: u32 = 0x0000_0004;
pub const VMSTAT_SUSPENDED: u32 = 0x0000_0008;
pub const VMSTAT_IDLE: u32 = 0x0000_0040;
pub const VMSTAT_PM_EXEC: u32 = 0x0000_0100;

// IFSMGR Ring-0 file access / action constants.
pub const ACCESS_READONLY: u16 = 0x0000;
pub const ACCESS_WRITEONLY: u16 = 0x0001;
pub const ACCESS_READWRITE: u16 = 0x0002;

pub const ACTION_OPENEXISTING: u16 = 0x0001;
pub const ACTION_TRUNCATEEXISTING: u16 = 0x0002;
pub const ACTION_CREATEALWAYS: u16 = 0x0012;
pub const ACTION_OPENALWAYS: u16 = 0x0011;
pub const ACTION_CREATENEW: u16 = 0x0010;

// CONFIGMG return codes (`CONFIGRET`).
pub const CR_SUCCESS: u32 = 0x0000_0000;
pub const CR_OUT_OF_MEMORY: u32 = 0x0000_0002;
pub const CR_INVALID_POINTER: u32 = 0x0000_0003;
pub const CR_INVALID_DEVNODE: u32 = 0x0000_0005;
pub const CR_NO_SUCH_DEVNODE: u32 = 0x0000_000D;

// CONFIGMG DevNode status flags (`DN_*`).
pub const DN_ROOT_ENUMERATED: u32 = 0x0000_0001;
pub const DN_DRIVER_LOADED: u32 = 0x0000_0002;
pub const DN_ENUM_LOADED: u32 = 0x0000_0004;
pub const DN_STARTED: u32 = 0x0000_0008;
pub const DN_DISABLEABLE: u32 = 0x0000_2000;
pub const DN_NT_ENUMERATOR: u32 = 0x0000_4000;
pub const DN_NT_DRIVER: u32 = 0x0000_8000;
pub const DN_HAS_PROBLEM: u32 = 0x0000_0400;

/// Errors returned by `VMM32.VXD` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Vmm32Error {
    VmNotFound(u32),
    CannotDestroySystemVm,
    InvalidPageCount,
    AllocationNotFound(u32),
    AddressOutOfBounds(u32),
    VxdNotFound(u16),
    ServiceNotFound { vxd_id: u16, service_id: u16 },
    NoRunnableVm,
}

/// Saved client register frame inside a `VM_CB`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct VmClientRegs {
    pub eax: u32,
    pub ebx: u32,
    pub ecx: u32,
    pub edx: u32,
    pub esi: u32,
    pub edi: u32,
    pub ebp: u32,
    pub esp: u32,
    pub eip: u32,
    pub eflags: u32,
    pub cs: u16,
    pub ds: u16,
    pub es: u16,
    pub ss: u16,
}

/// Virtual Machine Control Block (`VM_CB`) for the System VM or a DOS VM.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmControlBlock {
    pub vm_handle: u32,
    pub name: String,
    pub is_system_vm: bool,
    pub status_flags: u32,
    pub priority: u32,
    pub time_slice_ms: u32,
    pub remaining_slice_ms: u32,
    pub ticks_executed: u64,
    pub linear_base: u32,
    pub client_regs: VmClientRegs,
    pub owned_allocations: Vec<u32>,
}

/// Registered Virtual Device Driver (`VxD`) descriptor and service table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdDescriptor {
    pub vxd_id: u16,
    pub name: String,
    pub version_major: u8,
    pub version_minor: u8,
    pub init_order: u32,
    pub loaded: bool,
    pub services: BTreeMap<u16, String>,
    pub call_count: u64,
}

/// Result of dispatching a VxD service call (`INT 20h` / VMMCall).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdCallResult {
    pub vxd_id: u16,
    pub vxd_name: String,
    pub service_id: u16,
    pub service_name: String,
    pub status: u32,
}

/// 32-bit flat page allocation owned by the system pool or a specific VM.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageAllocation {
    pub handle: u32,
    pub linear_addr: u32,
    pub num_pages: u32,
    pub pool_type: u32,
    pub flags: u32,
    pub owner_vm: u32,
    pub lock_count: u32,
    pub data: Vec<u8>,
}

/// Scheduler mode for `Vmm32Kernel`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchedulingMode {
    Cooperative,
    Preemptive,
}

/// Windows 95/98/ME Protected-Mode Virtual Machine Manager (`VMM32.VXD`).
#[derive(Debug, Clone)]
pub struct Vmm32Kernel {
    vms: BTreeMap<u32, VmControlBlock>,
    vm_order: Vec<u32>,
    current_vm: u32,
    next_vm_handle: u32,
    scheduling_mode: SchedulingMode,
    total_ticks: u64,
    allocations: BTreeMap<u32, PageAllocation>,
    next_alloc_handle: u32,
    next_sys_linear: u32,
    next_vm_linear: u32,
    vxds: BTreeMap<u16, VxdDescriptor>,
}

impl Default for Vmm32Kernel {
    fn default() -> Self {
        Self::new()
    }
}

impl Vmm32Kernel {
    /// Creates a new `VMM32.VXD` kernel with the System VM and core Win9x VxDs loaded.
    pub fn new() -> Self {
        let mut kernel = Self {
            vms: BTreeMap::new(),
            vm_order: Vec::new(),
            current_vm: SYSTEM_VM_HANDLE,
            next_vm_handle: SYSTEM_VM_HANDLE + 1,
            scheduling_mode: SchedulingMode::Preemptive,
            total_ticks: 0,
            allocations: BTreeMap::new(),
            next_alloc_handle: 1,
            next_sys_linear: 0xC000_0000,
            next_vm_linear: 0x0040_0000,
            vxds: BTreeMap::new(),
        };

        let sys_vm = VmControlBlock {
            vm_handle: SYSTEM_VM_HANDLE,
            name: String::from("System VM"),
            is_system_vm: true,
            status_flags: VMSTAT_BACKGROUND | VMSTAT_PM_EXEC,
            priority: 100,
            time_slice_ms: 20,
            remaining_slice_ms: 20,
            ticks_executed: 0,
            linear_base: 0x0000_0000,
            client_regs: VmClientRegs::default(),
            owned_allocations: Vec::new(),
        };
        kernel.vms.insert(SYSTEM_VM_HANDLE, sys_vm);
        kernel.vm_order.push(SYSTEM_VM_HANDLE);
        kernel.register_builtin_vxds();
        kernel
    }

    fn register_builtin_vxds(&mut self) {
        let builtins: &[(u16, &str, u8, u8, u32, &[(u16, &str)])] = &[
            (
                VXD_ID_VMM,
                "VMM",
                4,
                0,
                0x0000_0000,
                &[
                    (0x0000, "Get_VMM_Version"),
                    (0x0001, "Get_Cur_VM_Handle"),
                    (0x0002, "Test_Cur_VM_Handle"),
                    (0x0003, "Get_Sys_VM_Handle"),
                    (0x0053, "_PageAllocate"),
                    (0x0055, "_PageFree"),
                    (0x0056, "_PageLock"),
                    (0x0057, "_PageUnlock"),
                    (0x0090, "Time_Slice_Sleep"),
                ],
            ),
            (
                VXD_ID_VPICD,
                "VPICD",
                4,
                0,
                0x0C00_0000,
                &[
                    (0x0000, "VPICD_Get_Version"),
                    (0x0001, "VPICD_Virtualize_IRQ"),
                    (0x0002, "VPICD_Set_Int_Request"),
                    (0x0003, "VPICD_Clear_Int_Request"),
                    (0x0004, "VPICD_Phys_EOI"),
                ],
            ),
            (
                VXD_ID_VTD,
                "VTD",
                4,
                0,
                0x1400_0000,
                &[
                    (0x0000, "VTD_Get_Version"),
                    (0x0001, "VTD_Update_System_Clock"),
                    (0x0002, "VTD_Get_Interrupt_Period"),
                    (0x0005, "VTD_Get_Real_Time"),
                ],
            ),
            (
                VXD_ID_VDD,
                "VDD",
                4,
                0,
                0x2000_0000,
                &[
                    (0x0000, "VDD_Get_Version"),
                    (0x0001, "VDD_PIF_State"),
                    (0x0002, "VDD_Get_GrabRtn"),
                    (0x0005, "VDD_Set_VMType"),
                ],
            ),
            (
                VXD_ID_VKD,
                "VKD",
                4,
                0,
                0x2400_0000,
                &[
                    (0x0000, "VKD_Get_Version"),
                    (0x0001, "VKD_Define_Hot_Key"),
                    (0x0005, "VKD_Get_Kbd_Owner"),
                    (0x0008, "VKD_Force_Keys"),
                ],
            ),
            (
                VXD_ID_VMD,
                "VMD",
                4,
                0,
                0x2800_0000,
                &[
                    (0x0000, "VMD_Get_Version"),
                    (0x0001, "VMD_Set_Mouse_Type"),
                    (0x0002, "VMD_Get_Mouse_Owner"),
                ],
            ),
            (
                VXD_ID_IOS,
                "IOS",
                4,
                0,
                0x3000_0000,
                &[
                    (0x0000, "IOS_Get_Version"),
                    (0x0001, "IOS_BD_Register_Device"),
                    (0x0002, "IOS_Find_Int13_Drive"),
                    (0x0004, "IOS_SendCommand"),
                ],
            ),
            (
                VXD_ID_IFSMGR,
                "IFSMGR",
                4,
                0,
                0x4000_0000,
                &[
                    (0x0000, "IFSMgr_Get_Version"),
                    (0x0001, "IFSMgr_RegisterMount"),
                    (0x0032, "IFSMgr_Ring0_FileIO"),
                    (0x0040, "IFSMgr_InstallFileSystemApiHook"),
                ],
            ),
            (
                VXD_ID_CONFIGMG,
                "CONFIGMG",
                4,
                0,
                0x1000_0000,
                &[
                    (0x0000, "CONFIGMG_Get_Version"),
                    (0x0005, "CM_Locate_DevNode"),
                    (0x0006, "CM_Get_Parent"),
                    (0x0007, "CM_Get_Child"),
                    (0x0008, "CM_Get_Sibling"),
                    (0x0009, "CM_Get_DevNode_Status"),
                ],
            ),
            (
                VXD_ID_VFAT,
                "VFAT",
                4,
                0,
                0x4200_0000,
                &[
                    (0x0000, "VFAT_Get_Version"),
                    (0x0001, "VFAT_Mount_Volume"),
                    (0x0002, "VFAT_LFN_To_83"),
                ],
            ),
            (
                VXD_ID_VCACHE,
                "VCACHE",
                4,
                0,
                0x4100_0000,
                &[
                    (0x0000, "VCACHE_Get_Version"),
                    (0x0001, "VCACHE_Register"),
                    (0x0002, "VCACHE_GetSize"),
                    (0x0003, "VCACHE_FindBlock"),
                ],
            ),
        ];

        for &(vxd_id, name, major, minor, init_order, services) in builtins {
            let mut svc_map = BTreeMap::new();
            for &(svc_id, svc_name) in services {
                svc_map.insert(svc_id, String::from(svc_name));
            }
            self.vxds.insert(
                vxd_id,
                VxdDescriptor {
                    vxd_id,
                    name: String::from(name),
                    version_major: major,
                    version_minor: minor,
                    init_order,
                    loaded: true,
                    services: svc_map,
                    call_count: 0,
                },
            );
        }
    }

    /// Returns the System VM handle (`1`).
    pub fn get_sys_vm_handle(&self) -> u32 {
        SYSTEM_VM_HANDLE
    }

    /// Returns the currently scheduled VM handle.
    pub fn get_cur_vm_handle(&self) -> u32 {
        self.current_vm
    }

    /// Creates a new DOS Virtual Machine (`VM_CB`) and adds it to the scheduler.
    pub fn create_vm(&mut self, name: &str, priority: u32, time_slice_ms: u32) -> u32 {
        let handle = self.next_vm_handle;
        self.next_vm_handle += 1;
        let linear_base = self.next_vm_linear;
        self.next_vm_linear = self.next_vm_linear.wrapping_add(0x0011_0000);

        let slice = time_slice_ms.max(1);
        let cb = VmControlBlock {
            vm_handle: handle,
            name: String::from(name),
            is_system_vm: false,
            status_flags: VMSTAT_BACKGROUND,
            priority: priority.max(1),
            time_slice_ms: slice,
            remaining_slice_ms: slice,
            ticks_executed: 0,
            linear_base,
            client_regs: VmClientRegs::default(),
            owned_allocations: Vec::new(),
        };
        self.vms.insert(handle, cb);
        self.vm_order.push(handle);
        handle
    }

    /// Destroys a non-system VM and releases all pages owned by it.
    pub fn destroy_vm(&mut self, vm_handle: u32) -> Result<(), Vmm32Error> {
        if vm_handle == SYSTEM_VM_HANDLE {
            return Err(Vmm32Error::CannotDestroySystemVm);
        }
        let cb = self
            .vms
            .remove(&vm_handle)
            .ok_or(Vmm32Error::VmNotFound(vm_handle))?;
        for alloc_handle in cb.owned_allocations {
            self.allocations.remove(&alloc_handle);
        }
        self.vm_order.retain(|&h| h != vm_handle);
        if self.current_vm == vm_handle {
            self.current_vm = SYSTEM_VM_HANDLE;
        }
        Ok(())
    }

    /// Suspends a VM so it is skipped by the scheduler.
    pub fn suspend_vm(&mut self, vm_handle: u32) -> Result<(), Vmm32Error> {
        let cb = self
            .vms
            .get_mut(&vm_handle)
            .ok_or(Vmm32Error::VmNotFound(vm_handle))?;
        cb.status_flags |= VMSTAT_SUSPENDED;
        if self.current_vm == vm_handle {
            let _ = self.select_next_runnable_vm();
        }
        Ok(())
    }

    /// Resumes a previously suspended VM.
    pub fn resume_vm(&mut self, vm_handle: u32) -> Result<(), Vmm32Error> {
        let cb = self
            .vms
            .get_mut(&vm_handle)
            .ok_or(Vmm32Error::VmNotFound(vm_handle))?;
        cb.status_flags &= !VMSTAT_SUSPENDED;
        Ok(())
    }

    /// Updates a VM's scheduling priority and time slice.
    pub fn set_vm_priority(
        &mut self,
        vm_handle: u32,
        priority: u32,
        time_slice_ms: u32,
    ) -> Result<(), Vmm32Error> {
        let cb = self
            .vms
            .get_mut(&vm_handle)
            .ok_or(Vmm32Error::VmNotFound(vm_handle))?;
        cb.priority = priority.max(1);
        cb.time_slice_ms = time_slice_ms.max(1);
        Ok(())
    }

    /// Sets the VM exclusive foreground flag.
    pub fn set_vm_exclusive(&mut self, vm_handle: u32, exclusive: bool) -> Result<(), Vmm32Error> {
        let cb = self
            .vms
            .get_mut(&vm_handle)
            .ok_or(Vmm32Error::VmNotFound(vm_handle))?;
        if exclusive {
            cb.status_flags |= VMSTAT_EXCLUSIVE;
        } else {
            cb.status_flags &= !VMSTAT_EXCLUSIVE;
        }
        Ok(())
    }

    /// Returns a reference to a VM control block.
    pub fn get_vm_cb(&self, vm_handle: u32) -> Option<&VmControlBlock> {
        self.vms.get(&vm_handle)
    }

    /// Returns a mutable reference to a VM control block.
    pub fn get_vm_cb_mut(&mut self, vm_handle: u32) -> Option<&mut VmControlBlock> {
        self.vms.get_mut(&vm_handle)
    }

    /// Lists all active VM handles.
    pub fn list_vms(&self) -> Vec<u32> {
        self.vm_order.clone()
    }

    /// Sets cooperative or preemptive VM scheduling.
    pub fn set_scheduling_mode(&mut self, mode: SchedulingMode) {
        self.scheduling_mode = mode;
    }

    /// Returns the active scheduling mode.
    pub fn scheduling_mode(&self) -> SchedulingMode {
        self.scheduling_mode
    }

    /// Advances the VMM timer by `elapsed_ms`, updating execution counts and
    /// rotating time slices in preemptive mode.
    pub fn schedule_tick(&mut self, elapsed_ms: u32) -> Result<u32, Vmm32Error> {
        let step = elapsed_ms.max(1);
        self.total_ticks += u64::from(step);

        // If any runnable VM is marked exclusive, it runs exclusively.
        if let Some(&excl_handle) = self.vm_order.iter().find(|&&h| {
            self.vms.get(&h).is_some_and(|cb| {
                (cb.status_flags & VMSTAT_SUSPENDED) == 0
                    && (cb.status_flags & VMSTAT_EXCLUSIVE) != 0
            })
        }) {
            self.current_vm = excl_handle;
            if let Some(cb) = self.vms.get_mut(&excl_handle) {
                cb.ticks_executed += u64::from(step);
            }
            return Ok(self.current_vm);
        }

        // Ensure current VM is runnable.
        let cur_runnable = self
            .vms
            .get(&self.current_vm)
            .is_some_and(|cb| (cb.status_flags & VMSTAT_SUSPENDED) == 0);
        if !cur_runnable {
            self.select_next_runnable_vm()?;
        }

        let mut slice_expired = false;
        if let Some(cb) = self.vms.get_mut(&self.current_vm) {
            cb.ticks_executed += u64::from(step);
            if self.scheduling_mode == SchedulingMode::Preemptive {
                if step >= cb.remaining_slice_ms {
                    cb.remaining_slice_ms = cb.time_slice_ms;
                    slice_expired = true;
                } else {
                    cb.remaining_slice_ms -= step;
                }
            }
        }

        if slice_expired {
            self.select_next_runnable_vm()?;
        }

        Ok(self.current_vm)
    }

    /// Cooperatively yields the current VM's time slice to the next runnable VM.
    pub fn yield_current_vm(&mut self) -> Result<u32, Vmm32Error> {
        if let Some(cb) = self.vms.get_mut(&self.current_vm) {
            cb.remaining_slice_ms = cb.time_slice_ms;
        }
        self.select_next_runnable_vm()
    }

    fn select_next_runnable_vm(&mut self) -> Result<u32, Vmm32Error> {
        let count = self.vm_order.len();
        if count == 0 {
            return Err(Vmm32Error::NoRunnableVm);
        }
        let start_idx = self
            .vm_order
            .iter()
            .position(|&h| h == self.current_vm)
            .unwrap_or(0);

        for offset in 1..=count {
            let candidate = self.vm_order[(start_idx + offset) % count];
            if let Some(cb) = self.vms.get(&candidate)
                && (cb.status_flags & VMSTAT_SUSPENDED) == 0
            {
                self.current_vm = candidate;
                return Ok(candidate);
            }
        }
        Err(Vmm32Error::NoRunnableVm)
    }

    /// `_PageAllocate`: allocates `num_pages` contiguous 4 KiB pages in the
    /// 32-bit flat linear address space.
    pub fn page_allocate(
        &mut self,
        num_pages: u32,
        pool_type: u32,
        owner_vm: u32,
        flags: u32,
    ) -> Result<(u32, u32), Vmm32Error> {
        if num_pages == 0 {
            return Err(Vmm32Error::InvalidPageCount);
        }
        let effective_owner = if pool_type == PG_SYS {
            SYSTEM_VM_HANDLE
        } else {
            if !self.vms.contains_key(&owner_vm) {
                return Err(Vmm32Error::VmNotFound(owner_vm));
            }
            owner_vm
        };

        let byte_len = (num_pages as usize)
            .checked_mul(VMM_PAGE_SIZE as usize)
            .ok_or(Vmm32Error::InvalidPageCount)?;
        let linear_addr = if pool_type == PG_SYS {
            let base = self.next_sys_linear;
            self.next_sys_linear = self.next_sys_linear.wrapping_add(byte_len as u32);
            base
        } else {
            let base = self.next_vm_linear;
            self.next_vm_linear = self.next_vm_linear.wrapping_add(byte_len as u32);
            base
        };

        let handle = self.next_alloc_handle;
        self.next_alloc_handle += 1;
        let fill = if (flags & PAGEZEROINIT) != 0 {
            0x00
        } else {
            0xCC
        };
        let lock_count = if (flags & (PAGEFIXED | PAGELOCKED)) != 0 {
            1
        } else {
            0
        };

        let alloc = PageAllocation {
            handle,
            linear_addr,
            num_pages,
            pool_type,
            flags,
            owner_vm: effective_owner,
            lock_count,
            data: vec![fill; byte_len],
        };
        self.allocations.insert(handle, alloc);
        if let Some(cb) = self.vms.get_mut(&effective_owner) {
            cb.owned_allocations.push(handle);
        }
        Ok((handle, linear_addr))
    }

    /// `_PageFree`: releases a page allocation by handle.
    pub fn page_free(&mut self, handle: u32) -> Result<(), Vmm32Error> {
        let alloc = self
            .allocations
            .remove(&handle)
            .ok_or(Vmm32Error::AllocationNotFound(handle))?;
        if let Some(cb) = self.vms.get_mut(&alloc.owner_vm) {
            cb.owned_allocations.retain(|&h| h != handle);
        }
        Ok(())
    }

    /// `_PageLock`: increments the lock count of a page allocation.
    pub fn page_lock(&mut self, handle: u32) -> Result<u32, Vmm32Error> {
        let alloc = self
            .allocations
            .get_mut(&handle)
            .ok_or(Vmm32Error::AllocationNotFound(handle))?;
        alloc.lock_count += 1;
        Ok(alloc.lock_count)
    }

    /// `_PageUnlock`: decrements the lock count of a page allocation.
    pub fn page_unlock(&mut self, handle: u32) -> Result<u32, Vmm32Error> {
        let alloc = self
            .allocations
            .get_mut(&handle)
            .ok_or(Vmm32Error::AllocationNotFound(handle))?;
        alloc.lock_count = alloc.lock_count.saturating_sub(1);
        Ok(alloc.lock_count)
    }

    /// Writes bytes to a 32-bit flat linear address within an allocated page block.
    pub fn write_linear(&mut self, linear_addr: u32, bytes: &[u8]) -> Result<(), Vmm32Error> {
        for alloc in self.allocations.values_mut() {
            let start = alloc.linear_addr;
            let end = start.saturating_add(alloc.data.len() as u32);
            if linear_addr >= start && linear_addr.saturating_add(bytes.len() as u32) <= end {
                let offset = (linear_addr - start) as usize;
                alloc.data[offset..offset + bytes.len()].copy_from_slice(bytes);
                return Ok(());
            }
        }
        Err(Vmm32Error::AddressOutOfBounds(linear_addr))
    }

    /// Reads bytes from a 32-bit flat linear address within an allocated page block.
    pub fn read_linear(&self, linear_addr: u32, len: usize) -> Result<Vec<u8>, Vmm32Error> {
        for alloc in self.allocations.values() {
            let start = alloc.linear_addr;
            let end = start.saturating_add(alloc.data.len() as u32);
            if linear_addr >= start && linear_addr.saturating_add(len as u32) <= end {
                let offset = (linear_addr - start) as usize;
                return Ok(alloc.data[offset..offset + len].to_vec());
            }
        }
        Err(Vmm32Error::AddressOutOfBounds(linear_addr))
    }

    /// Returns total allocated pages across all VMs and the system pool.
    pub fn total_allocated_pages(&self) -> u32 {
        self.allocations.values().map(|a| a.num_pages).sum()
    }

    /// Registers a custom VxD in the service table registry.
    pub fn register_vxd(&mut self, descriptor: VxdDescriptor) {
        self.vxds.insert(descriptor.vxd_id, descriptor);
    }

    /// Looks up a VxD by numeric device ID.
    pub fn get_vxd(&self, vxd_id: u16) -> Option<&VxdDescriptor> {
        self.vxds.get(&vxd_id)
    }

    /// Looks up a VxD by case-insensitive name (e.g. `"IFSMGR"`).
    pub fn get_vxd_by_name(&self, name: &str) -> Option<&VxdDescriptor> {
        self.vxds
            .values()
            .find(|v| v.name.eq_ignore_ascii_case(name))
    }

    /// Lists all loaded VxD descriptors ordered by `vxd_id`.
    pub fn list_vxds(&self) -> Vec<&VxdDescriptor> {
        self.vxds.values().collect()
    }

    /// Resolves a `(vxd_id, service_id)` pair to its symbolic service name.
    pub fn resolve_vxd_service(&self, vxd_id: u16, service_id: u16) -> Option<&str> {
        self.vxds
            .get(&vxd_id)
            .and_then(|vxd| vxd.services.get(&service_id))
            .map(String::as_str)
    }

    /// Dispatches a `VMMCall` / `VxDCall` (`(vxd_id << 16) | service_id`).
    pub fn dispatch_vxd_call(&mut self, call_dword: u32) -> Result<VxdCallResult, Vmm32Error> {
        let vxd_id = (call_dword >> 16) as u16;
        let service_id = (call_dword & 0xFFFF) as u16;
        let vxd = self
            .vxds
            .get_mut(&vxd_id)
            .ok_or(Vmm32Error::VxdNotFound(vxd_id))?;
        let service_name = vxd
            .services
            .get(&service_id)
            .cloned()
            .ok_or(Vmm32Error::ServiceNotFound { vxd_id, service_id })?;
        vxd.call_count += 1;
        Ok(VxdCallResult {
            vxd_id,
            vxd_name: vxd.name.clone(),
            service_id,
            service_name,
            status: 0,
        })
    }

    /// Returns total VMM ticks elapsed across all VMs.
    pub fn total_ticks(&self) -> u64 {
        self.total_ticks
    }
}

// ---------------------------------------------------------------------------
// IFSMGR.VXD: Installable File System Manager (VFAT LFN + 8.3 + Ring-0 I/O)
// ---------------------------------------------------------------------------

/// Errors returned by `IFSMGR.VXD` Ring-0 file I/O.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IfsError {
    InvalidPath(String),
    VolumeNotFound(char),
    FileNotFound(String),
    AlreadyExists(String),
    InvalidHandle(u32),
    AccessDenied,
    NotADirectory(String),
    IsADirectory(String),
}

/// VFAT directory or file node carrying both LFN and 8.3 short alias.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfatEntry {
    pub lfn: String,
    pub short_name: String,
    pub is_dir: bool,
    pub attributes: u8,
    pub data: Vec<u8>,
    pub children: BTreeMap<String, VfatEntry>,
}

impl VfatEntry {
    fn new_dir(lfn: &str, short_name: &str) -> Self {
        Self {
            lfn: String::from(lfn),
            short_name: String::from(short_name),
            is_dir: true,
            attributes: 0x10,
            data: Vec::new(),
            children: BTreeMap::new(),
        }
    }

    fn new_file(lfn: &str, short_name: &str, attributes: u8) -> Self {
        Self {
            lfn: String::from(lfn),
            short_name: String::from(short_name),
            is_dir: false,
            attributes,
            data: Vec::new(),
            children: BTreeMap::new(),
        }
    }

    fn find_child_key(&self, component: &str) -> Option<String> {
        let lower = component.to_ascii_lowercase();
        if self.children.contains_key(&lower) {
            return Some(lower);
        }
        let upper = component.to_ascii_uppercase();
        for (k, entry) in &self.children {
            if entry.short_name == upper || entry.lfn.eq_ignore_ascii_case(component) {
                return Some(k.clone());
            }
        }
        None
    }
}

/// Generates a Windows 95 VFAT 8.3 short alias (`PROGRA~1`, `MYFILE~1.TXT`)
/// avoiding collisions with `existing_shorts`.
pub fn generate_vfat_short_name(lfn: &str, existing_shorts: &[String]) -> String {
    let trimmed = lfn.trim_matches(|c: char| c == ' ' || c == '.');
    let (raw_stem, raw_ext) = match trimmed.rfind('.') {
        Some(idx) if idx > 0 => (&trimmed[..idx], &trimmed[idx + 1..]),
        _ => (trimmed, ""),
    };

    let clean = |s: &str| -> String {
        s.chars()
            .filter(|c| !c.is_whitespace() && *c != '.')
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '$' | '!' | '#' | '%') {
                    c.to_ascii_uppercase()
                } else {
                    '_'
                }
            })
            .collect()
    };

    let stem = clean(raw_stem);
    let ext: String = clean(raw_ext).chars().take(3).collect();
    let needs_tilde = stem.len() > 8
        || raw_ext.len() > 3
        || lfn.contains(' ')
        || raw_stem.contains('.')
        || stem.is_empty();

    if !needs_tilde {
        let candidate = if ext.is_empty() {
            stem.clone()
        } else {
            format!("{stem}.{ext}")
        };
        if !existing_shorts.iter().any(|s| s == &candidate) {
            return candidate;
        }
    }

    let base_stem = if stem.is_empty() {
        String::from("FILE")
    } else {
        stem
    };

    for n in 1..=9999u32 {
        let suffix = format!("~{n}");
        let max_prefix = 8usize.saturating_sub(suffix.len());
        let prefix: String = base_stem.chars().take(max_prefix).collect();
        let candidate = if ext.is_empty() {
            format!("{prefix}{suffix}")
        } else {
            format!("{prefix}{suffix}.{ext}")
        };
        if !existing_shorts.iter().any(|s| s == &candidate) {
            return candidate;
        }
    }
    String::from("SHORT~1")
}

#[derive(Debug, Clone)]
struct R0OpenFile {
    drive: char,
    lfn_components: Vec<String>,
    access_mode: u16,
    position: usize,
}

/// Windows 95/98/ME Installable File System Manager (`IFSMGR.VXD`).
#[derive(Debug, Clone)]
pub struct IfsMgr {
    volumes: BTreeMap<char, VfatEntry>,
    open_files: HashMap<u32, R0OpenFile>,
    next_handle: u32,
}

impl Default for IfsMgr {
    fn default() -> Self {
        Self::new()
    }
}

impl IfsMgr {
    /// Creates an `IfsMgr` with a mounted `C:` VFAT volume and standard Win9x directories.
    pub fn new() -> Self {
        let mut mgr = Self {
            volumes: BTreeMap::new(),
            open_files: HashMap::new(),
            next_handle: 1,
        };
        mgr.mount_volume('C');
        let _ = mgr.mkdir("C:\\WINDOWS");
        let _ = mgr.mkdir("C:\\WINDOWS\\SYSTEM");
        let _ = mgr.mkdir("C:\\Program Files");
        mgr
    }

    /// Mounts a new VFAT drive letter (e.g. `'C'`, `'D'`).
    pub fn mount_volume(&mut self, drive: char) {
        let d = drive.to_ascii_uppercase();
        self.volumes
            .entry(d)
            .or_insert_with(|| VfatEntry::new_dir("", ""));
    }

    fn parse_path(path: &str) -> Result<(char, Vec<String>), IfsError> {
        let normalized = path.replace('/', "\\");
        let bytes = normalized.as_bytes();
        if bytes.len() < 2 || bytes[1] != b':' || !bytes[0].is_ascii_alphabetic() {
            return Err(IfsError::InvalidPath(String::from(path)));
        }
        let drive = (bytes[0] as char).to_ascii_uppercase();
        let rest = &normalized[2..];
        let components: Vec<String> = rest
            .split('\\')
            .filter(|s| !s.is_empty() && *s != ".")
            .map(String::from)
            .collect();
        Ok((drive, components))
    }

    /// Creates a directory (and missing parent directories), generating 8.3 aliases.
    pub fn mkdir(&mut self, path: &str) -> Result<(), IfsError> {
        let (drive, components) = Self::parse_path(path)?;
        let mut cur = self
            .volumes
            .get_mut(&drive)
            .ok_or(IfsError::VolumeNotFound(drive))?;

        for comp in components {
            if let Some(existing_key) = cur.find_child_key(&comp) {
                let entry = cur.children.get_mut(&existing_key).unwrap();
                if !entry.is_dir {
                    return Err(IfsError::NotADirectory(comp));
                }
                cur = entry;
            } else {
                let existing_shorts: Vec<String> = cur
                    .children
                    .values()
                    .map(|e| e.short_name.clone())
                    .collect();
                let short = generate_vfat_short_name(&comp, &existing_shorts);
                let key = comp.to_ascii_lowercase();
                cur.children
                    .insert(key.clone(), VfatEntry::new_dir(&comp, &short));
                cur = cur.children.get_mut(&key).unwrap();
            }
        }
        Ok(())
    }

    /// `R0_OpenCreateFile`: opens or creates a file via either its LFN or 8.3 short path.
    pub fn r0_open_create_file(
        &mut self,
        path: &str,
        access_mode: u16,
        action: u16,
        attributes: u8,
    ) -> Result<u32, IfsError> {
        let (drive, components) = Self::parse_path(path)?;
        if components.is_empty() {
            return Err(IfsError::InvalidPath(String::from(path)));
        }

        let (dir_parts, file_name) = components.split_at(components.len() - 1);
        let file_name = &file_name[0];

        let mut cur = self
            .volumes
            .get_mut(&drive)
            .ok_or(IfsError::VolumeNotFound(drive))?;
        let mut resolved_lfn_path = Vec::with_capacity(components.len());

        for comp in dir_parts {
            let key = cur
                .find_child_key(comp)
                .ok_or_else(|| IfsError::FileNotFound(String::from(path)))?;
            let entry = cur.children.get_mut(&key).unwrap();
            if !entry.is_dir {
                return Err(IfsError::NotADirectory(comp.clone()));
            }
            resolved_lfn_path.push(entry.lfn.clone());
            cur = entry;
        }

        let existing_key = cur.find_child_key(file_name);
        match (existing_key, action) {
            (Some(key), ACTION_CREATENEW) => {
                let _ = key;
                return Err(IfsError::AlreadyExists(String::from(path)));
            }
            (Some(key), ACTION_CREATEALWAYS | ACTION_TRUNCATEEXISTING) => {
                let entry = cur.children.get_mut(&key).unwrap();
                if entry.is_dir {
                    return Err(IfsError::IsADirectory(String::from(path)));
                }
                entry.data.clear();
                resolved_lfn_path.push(entry.lfn.clone());
            }
            (Some(key), _) => {
                let entry = cur.children.get(&key).unwrap();
                if entry.is_dir {
                    return Err(IfsError::IsADirectory(String::from(path)));
                }
                resolved_lfn_path.push(entry.lfn.clone());
            }
            (None, ACTION_CREATEALWAYS | ACTION_OPENALWAYS | ACTION_CREATENEW) => {
                let existing_shorts: Vec<String> = cur
                    .children
                    .values()
                    .map(|e| e.short_name.clone())
                    .collect();
                let short = generate_vfat_short_name(file_name, &existing_shorts);
                let key = file_name.to_ascii_lowercase();
                cur.children
                    .insert(key, VfatEntry::new_file(file_name, &short, attributes));
                resolved_lfn_path.push(file_name.clone());
            }
            (None, _) => {
                return Err(IfsError::FileNotFound(String::from(path)));
            }
        }

        let handle = self.next_handle;
        self.next_handle += 1;
        self.open_files.insert(
            handle,
            R0OpenFile {
                drive,
                lfn_components: resolved_lfn_path,
                access_mode,
                position: 0,
            },
        );
        Ok(handle)
    }

    fn lookup_entry_mut(
        &mut self,
        drive: char,
        components: &[String],
    ) -> Result<&mut VfatEntry, IfsError> {
        let mut cur = self
            .volumes
            .get_mut(&drive)
            .ok_or(IfsError::VolumeNotFound(drive))?;
        for comp in components {
            let key = cur
                .find_child_key(comp)
                .ok_or_else(|| IfsError::FileNotFound(comp.clone()))?;
            cur = cur.children.get_mut(&key).unwrap();
        }
        Ok(cur)
    }

    fn lookup_entry(&self, drive: char, components: &[String]) -> Result<&VfatEntry, IfsError> {
        let mut cur = self
            .volumes
            .get(&drive)
            .ok_or(IfsError::VolumeNotFound(drive))?;
        for comp in components {
            let key = cur
                .find_child_key(comp)
                .ok_or_else(|| IfsError::FileNotFound(comp.clone()))?;
            cur = cur.children.get(&key).unwrap();
        }
        Ok(cur)
    }

    /// `R0_WriteFile`: writes `bytes` at `offset` (or current cursor if `offset` is `None`).
    pub fn r0_write_file(
        &mut self,
        handle: u32,
        offset: Option<usize>,
        bytes: &[u8],
    ) -> Result<usize, IfsError> {
        let open = self
            .open_files
            .get(&handle)
            .ok_or(IfsError::InvalidHandle(handle))?
            .clone();
        if open.access_mode == ACCESS_READONLY {
            return Err(IfsError::AccessDenied);
        }
        let pos = offset.unwrap_or(open.position);
        let entry = self.lookup_entry_mut(open.drive, &open.lfn_components)?;
        let end = pos + bytes.len();
        if entry.data.len() < end {
            entry.data.resize(end, 0);
        }
        entry.data[pos..end].copy_from_slice(bytes);
        if let Some(f) = self.open_files.get_mut(&handle) {
            f.position = end;
        }
        Ok(bytes.len())
    }

    /// `R0_ReadFile`: reads up to `len` bytes at `offset` (or current cursor if `offset` is `None`).
    pub fn r0_read_file(
        &mut self,
        handle: u32,
        offset: Option<usize>,
        len: usize,
    ) -> Result<Vec<u8>, IfsError> {
        let open = self
            .open_files
            .get(&handle)
            .ok_or(IfsError::InvalidHandle(handle))?
            .clone();
        if open.access_mode == ACCESS_WRITEONLY {
            return Err(IfsError::AccessDenied);
        }
        let pos = offset.unwrap_or(open.position);
        let entry = self.lookup_entry(open.drive, &open.lfn_components)?;
        if pos >= entry.data.len() {
            return Ok(Vec::new());
        }
        let end = (pos + len).min(entry.data.len());
        let out = entry.data[pos..end].to_vec();
        if let Some(f) = self.open_files.get_mut(&handle) {
            f.position = end;
        }
        Ok(out)
    }

    /// `R0_CloseFile`: closes an open Ring-0 file handle.
    pub fn r0_close_file(&mut self, handle: u32) -> Result<(), IfsError> {
        self.open_files
            .remove(&handle)
            .map(|_| ())
            .ok_or(IfsError::InvalidHandle(handle))
    }

    /// `R0_GetFileSize`: returns the byte length of an open file.
    pub fn r0_get_file_size(&self, handle: u32) -> Result<usize, IfsError> {
        let open = self
            .open_files
            .get(&handle)
            .ok_or(IfsError::InvalidHandle(handle))?;
        let entry = self.lookup_entry(open.drive, &open.lfn_components)?;
        Ok(entry.data.len())
    }

    /// Resolves any LFN or 8.3 path to its canonical Long File Name path.
    pub fn resolve_to_lfn(&self, path: &str) -> Result<String, IfsError> {
        let (drive, components) = Self::parse_path(path)?;
        let mut cur = self
            .volumes
            .get(&drive)
            .ok_or(IfsError::VolumeNotFound(drive))?;
        let mut out = format!("{drive}:");
        for comp in &components {
            let key = cur
                .find_child_key(comp)
                .ok_or_else(|| IfsError::FileNotFound(String::from(path)))?;
            let entry = cur.children.get(&key).unwrap();
            out.push('\\');
            out.push_str(&entry.lfn);
            cur = entry;
        }
        if components.is_empty() {
            out.push('\\');
        }
        Ok(out)
    }

    /// Resolves any LFN or 8.3 path to its canonical 8.3 short alias path.
    pub fn resolve_to_short(&self, path: &str) -> Result<String, IfsError> {
        let (drive, components) = Self::parse_path(path)?;
        let mut cur = self
            .volumes
            .get(&drive)
            .ok_or(IfsError::VolumeNotFound(drive))?;
        let mut out = format!("{drive}:");
        for comp in &components {
            let key = cur
                .find_child_key(comp)
                .ok_or_else(|| IfsError::FileNotFound(String::from(path)))?;
            let entry = cur.children.get(&key).unwrap();
            out.push('\\');
            out.push_str(&entry.short_name);
            cur = entry;
        }
        if components.is_empty() {
            out.push('\\');
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------
// CONFIGMG.VXD: Win9x Plug & Play Configuration Manager
// ---------------------------------------------------------------------------

/// Hardware resource assigned to a Plug & Play device node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PnPResource {
    Irq(u8),
    IoPort { start: u16, end: u16 },
    Memory { start: u32, end: u32 },
    Dma(u8),
}

/// Plug & Play device node (`DEVNODE`) managed by `CONFIGMG.VXD`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevNode {
    pub devnode: u32,
    pub device_id: String,
    pub description: String,
    pub class_name: String,
    pub driver_vxd: String,
    pub parent: Option<u32>,
    pub children: Vec<u32>,
    pub status: u32,
    pub problem_code: u32,
    pub resources: Vec<PnPResource>,
}

/// Windows 95/98/ME Plug & Play Configuration Manager (`CONFIGMG.VXD`).
#[derive(Debug, Clone)]
pub struct ConfigMg {
    nodes: BTreeMap<u32, DevNode>,
    root_devnode: u32,
    next_devnode: u32,
}

impl Default for ConfigMg {
    fn default() -> Self {
        Self::new()
    }
}

impl ConfigMg {
    /// Creates a `ConfigMg` populated with a clean, started Win9x Plug & Play tree.
    pub fn new() -> Self {
        let mut cm = Self {
            nodes: BTreeMap::new(),
            root_devnode: 1,
            next_devnode: 2,
        };

        let root = DevNode {
            devnode: 1,
            device_id: String::from("HTREE\\ROOT\\0"),
            description: String::from("Plug and Play BIOS Root"),
            class_name: String::from("System"),
            driver_vxd: String::from("CONFIGMG.VXD"),
            parent: None,
            children: Vec::new(),
            status: DN_ROOT_ENUMERATED | DN_DRIVER_LOADED | DN_ENUM_LOADED | DN_STARTED,
            problem_code: 0,
            resources: Vec::new(),
        };
        cm.nodes.insert(1, root);

        let pci_bus = cm.add_devnode(
            1,
            "ACPI\\*PNP0A03\\0",
            "PCI Bus",
            "System",
            "PCI.VXD",
            vec![PnPResource::IoPort {
                start: 0x0CF8,
                end: 0x0CFF,
            }],
        );
        let _ = cm.add_devnode(
            pci_bus,
            "PCI\\VEN_1234&DEV_1111\\0000",
            "vibeOS Bochs/VGA Display Adapter",
            "Display",
            "VDD.VXD",
            vec![PnPResource::Memory {
                start: 0xE000_0000,
                end: 0xE0FF_FFFF,
            }],
        );
        let _ = cm.add_devnode(
            pci_bus,
            "PCI\\VEN_8086&DEV_7111\\0001",
            "Intel 82371AB/EB PCI Bus Master IDE Controller",
            "hdc",
            "ESDI_506.PDR",
            vec![
                PnPResource::Irq(14),
                PnPResource::IoPort {
                    start: 0x01F0,
                    end: 0x01F7,
                },
            ],
        );
        let _ = cm.add_devnode(
            pci_bus,
            "PCI\\VEN_10EC&DEV_8139\\0002",
            "Realtek RTL8139 Fast Ethernet NIC",
            "Net",
            "NDIS.VXD",
            vec![
                PnPResource::Irq(11),
                PnPResource::IoPort {
                    start: 0xC000,
                    end: 0xC0FF,
                },
            ],
        );
        let isa_bus = cm.add_devnode(
            1,
            "ISAPNP\\READDATAPORT\\0",
            "ISA Plug and Play Bus",
            "System",
            "ISAPNP.VXD",
            Vec::new(),
        );
        let _ = cm.add_devnode(
            isa_bus,
            "ISAPNP\\CTL0031\\0",
            "Creative Sound Blaster 16",
            "MEDIA",
            "SB16.VXD",
            vec![
                PnPResource::Irq(5),
                PnPResource::Dma(1),
                PnPResource::IoPort {
                    start: 0x0220,
                    end: 0x022F,
                },
            ],
        );
        cm
    }

    /// Adds a child device node under `parent_devnode`, always marked clean and started.
    pub fn add_devnode(
        &mut self,
        parent_devnode: u32,
        device_id: &str,
        description: &str,
        class_name: &str,
        driver_vxd: &str,
        resources: Vec<PnPResource>,
    ) -> u32 {
        let id = self.next_devnode;
        self.next_devnode += 1;
        let node = DevNode {
            devnode: id,
            device_id: String::from(device_id),
            description: String::from(description),
            class_name: String::from(class_name),
            driver_vxd: String::from(driver_vxd),
            parent: Some(parent_devnode),
            children: Vec::new(),
            status: DN_DRIVER_LOADED | DN_ENUM_LOADED | DN_STARTED | DN_DISABLEABLE,
            problem_code: 0,
            resources,
        };
        self.nodes.insert(id, node);
        if let Some(parent) = self.nodes.get_mut(&parent_devnode) {
            parent.children.push(id);
        }
        id
    }

    /// `CM_Locate_DevNode`: locates a device node by ID, or returns the root node when `None`.
    pub fn cm_locate_devnode(&self, device_id: Option<&str>) -> Result<u32, u32> {
        let Some(id) = device_id else {
            return Ok(self.root_devnode);
        };
        self.nodes
            .values()
            .find(|n| n.device_id.eq_ignore_ascii_case(id))
            .map(|n| n.devnode)
            .ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Child`: returns the first child devnode of `devnode`.
    pub fn cm_get_child(&self, devnode: u32) -> Result<u32, u32> {
        let node = self.nodes.get(&devnode).ok_or(CR_INVALID_DEVNODE)?;
        node.children.first().copied().ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Sibling`: returns the next sibling devnode of `devnode`.
    pub fn cm_get_sibling(&self, devnode: u32) -> Result<u32, u32> {
        let node = self.nodes.get(&devnode).ok_or(CR_INVALID_DEVNODE)?;
        let parent_id = node.parent.ok_or(CR_NO_SUCH_DEVNODE)?;
        let parent = self.nodes.get(&parent_id).ok_or(CR_INVALID_DEVNODE)?;
        let pos = parent
            .children
            .iter()
            .position(|&c| c == devnode)
            .ok_or(CR_NO_SUCH_DEVNODE)?;
        parent
            .children
            .get(pos + 1)
            .copied()
            .ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_Parent`: returns the parent devnode of `devnode`.
    pub fn cm_get_parent(&self, devnode: u32) -> Result<u32, u32> {
        let node = self.nodes.get(&devnode).ok_or(CR_INVALID_DEVNODE)?;
        node.parent.ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// `CM_Get_DevNode_Status`: returns `(status, problem_code)`, always clean and started.
    pub fn cm_get_devnode_status(&self, devnode: u32) -> Result<(u32, u32), u32> {
        let node = self.nodes.get(&devnode).ok_or(CR_INVALID_DEVNODE)?;
        let clean_status = (node.status & !DN_HAS_PROBLEM) | DN_DRIVER_LOADED | DN_STARTED;
        Ok((clean_status, 0))
    }

    /// Returns the full `DevNode` metadata for inspection.
    pub fn get_devnode(&self, devnode: u32) -> Option<&DevNode> {
        self.nodes.get(&devnode)
    }

    /// Enumerates all devnodes in tree order (depth-first).
    pub fn enumerate_all(&self) -> Vec<u32> {
        let mut result = Vec::new();
        let mut stack = vec![self.root_devnode];
        while let Some(id) = stack.pop() {
            result.push(id);
            if let Some(node) = self.nodes.get(&id) {
                for &child in node.children.iter().rev() {
                    stack.push(child);
                }
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vmm32_vm_lifecycle_scheduler_and_pages() {
        let mut vmm = Vmm32Kernel::new();
        assert_eq!(vmm.get_sys_vm_handle(), SYSTEM_VM_HANDLE);
        assert_eq!(vmm.get_cur_vm_handle(), SYSTEM_VM_HANDLE);
        assert!(vmm.get_vxd_by_name("IFSMGR").is_some());
        assert!(vmm.get_vxd_by_name("CONFIGMG").is_some());
        assert!(vmm.get_vxd_by_name("VFAT").is_some());
        assert!(vmm.get_vxd_by_name("VCACHE").is_some());

        let dos_vm = vmm.create_vm("COMMAND.COM", 50, 10);
        assert_ne!(dos_vm, SYSTEM_VM_HANDLE);

        // Preemptive scheduler rotates from System VM (20ms) to DOS VM.
        assert_eq!(vmm.schedule_tick(10).unwrap(), SYSTEM_VM_HANDLE);
        assert_eq!(vmm.schedule_tick(10).unwrap(), dos_vm);
        assert_eq!(vmm.schedule_tick(10).unwrap(), SYSTEM_VM_HANDLE);

        // Cooperative yield switches immediately.
        vmm.set_scheduling_mode(SchedulingMode::Cooperative);
        assert_eq!(vmm.schedule_tick(50).unwrap(), SYSTEM_VM_HANDLE);
        assert_eq!(vmm.yield_current_vm().unwrap(), dos_vm);

        // Flat page allocator.
        let (h, addr) = vmm
            .page_allocate(2, PG_VM, dos_vm, PAGEZEROINIT | PAGELOCKED)
            .unwrap();
        assert_eq!(vmm.total_allocated_pages(), 2);
        vmm.write_linear(addr + 128, b"VMM32_OK").unwrap();
        assert_eq!(vmm.read_linear(addr + 128, 8).unwrap(), b"VMM32_OK");
        assert_eq!(vmm.page_lock(h).unwrap(), 2);
        assert_eq!(vmm.page_unlock(h).unwrap(), 1);
        vmm.page_free(h).unwrap();
        assert_eq!(vmm.total_allocated_pages(), 0);

        // VxD service call dispatch.
        let call = ((VXD_ID_VMM as u32) << 16) | 0x0053;
        let res = vmm.dispatch_vxd_call(call).unwrap();
        assert_eq!(res.service_name, "_PageAllocate");

        vmm.destroy_vm(dos_vm).unwrap();
        assert_eq!(vmm.list_vms(), vec![SYSTEM_VM_HANDLE]);
    }

    #[test]
    fn ifsmgr_vfat_lfn_and_83_ring0_io() {
        let mut ifs = IfsMgr::new();
        ifs.mkdir("C:\\Program Files\\My Cool App").unwrap();

        let h = ifs
            .r0_open_create_file(
                "C:\\Program Files\\My Cool App\\Configuration Notes.txt",
                ACCESS_READWRITE,
                ACTION_CREATEALWAYS,
                0x20,
            )
            .unwrap();
        ifs.r0_write_file(h, None, b"Win98 VFAT LFN test").unwrap();
        assert_eq!(ifs.r0_get_file_size(h).unwrap(), 19);
        ifs.r0_close_file(h).unwrap();

        let short_path = ifs
            .resolve_to_short("C:\\Program Files\\My Cool App\\Configuration Notes.txt")
            .unwrap();
        assert_eq!(short_path, "C:\\PROGRA~1\\MYCOOL~1\\CONFIG~1.TXT");

        // Open the same file via its 8.3 short alias path.
        let h2 = ifs
            .r0_open_create_file(&short_path, ACCESS_READONLY, ACTION_OPENEXISTING, 0)
            .unwrap();
        let data = ifs.r0_read_file(h2, Some(0), 64).unwrap();
        assert_eq!(data, b"Win98 VFAT LFN test");
        ifs.r0_close_file(h2).unwrap();

        let lfn_path = ifs.resolve_to_lfn(&short_path).unwrap();
        assert_eq!(
            lfn_path,
            "C:\\Program Files\\My Cool App\\Configuration Notes.txt"
        );
    }

    #[test]
    fn configmg_devnode_tree_and_clean_status() {
        let cm = ConfigMg::new();
        let root = cm.cm_locate_devnode(None).unwrap();
        let first_child = cm.cm_get_child(root).unwrap();
        let second_child = cm.cm_get_sibling(first_child).unwrap();
        assert_ne!(first_child, second_child);
        assert_eq!(cm.cm_get_parent(first_child).unwrap(), root);

        let vga = cm
            .cm_locate_devnode(Some("PCI\\VEN_1234&DEV_1111\\0000"))
            .unwrap();
        let (status, problem) = cm.cm_get_devnode_status(vga).unwrap();
        assert_eq!(problem, 0);
        assert_ne!(status & DN_STARTED, 0);
        assert_eq!(status & DN_HAS_PROBLEM, 0);
        assert!(cm.enumerate_all().len() >= 6);
    }
}
