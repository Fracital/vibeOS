#![forbid(unsafe_code)]

//! Multi-hypervisor paravirtualization engine (Hyper-V, KVM, Xen), hypercall
//! dispatch, zero-exit PV MSRs, Xen grant tables, KVM dirty-page tracking, and
//! KSM page deduplication.
//!
//! Designed to run cleanly on both native targets and `wasm32-unknown-unknown`
//! without `unsafe` code or platform-specific syscalls.

use std::collections::BTreeMap;

/// Standard x86 4 KiB page size in bytes.
pub const PAGE_SIZE: usize = 4096;

/// Log2 of [`PAGE_SIZE`].
pub const PAGE_SHIFT: u32 = 12;

/// Default guest TSC frequency (3.0 GHz).
pub const DEFAULT_TSC_FREQ_HZ: u64 = 3_000_000_000;

/// Default virtual APIC timer frequency (200 MHz).
pub const DEFAULT_APIC_FREQ_HZ: u64 = 200_000_000;

// ---------------------------------------------------------------------------
// Hyper-V constants (Microsoft Hypervisor Top-Level Functional Specification)
// ---------------------------------------------------------------------------

pub const HV_CPUID_VENDOR_AND_MAX_FUNCTIONS: u32 = 0x4000_0000;
pub const HV_CPUID_INTERFACE: u32 = 0x4000_0001;
pub const HV_CPUID_VERSION: u32 = 0x4000_0002;
pub const HV_CPUID_FEATURES: u32 = 0x4000_0003;
pub const HV_CPUID_ENLIGHTMENT_INFO: u32 = 0x4000_0004;
pub const HV_CPUID_IMPLEMENT_LIMITS: u32 = 0x4000_0005;
pub const HV_CPUID_HW_FEATURES: u32 = 0x4000_0006;
pub const HV_CPUID_MAX_LEAF: u32 = 0x4000_000A;

pub const HV_X64_MSR_TIME_REF_COUNT_AVAILABLE: u32 = 1 << 1;
pub const HV_X64_MSR_SYNIC_AVAILABLE: u32 = 1 << 2;
pub const HV_X64_MSR_SYNTIMER_AVAILABLE: u32 = 1 << 3;
pub const HV_X64_MSR_APIC_ACCESS_AVAILABLE: u32 = 1 << 4;
pub const HV_X64_MSR_HYPERCALL_AVAILABLE: u32 = 1 << 5;
pub const HV_X64_MSR_VP_INDEX_AVAILABLE: u32 = 1 << 6;
pub const HV_X64_MSR_REFERENCE_TSC_AVAILABLE: u32 = 1 << 9;
pub const HV_X64_MSR_TSC_FREQUENCY_AVAILABLE: u32 = 1 << 11;

pub const HV_X64_REMOTE_TLB_FLUSH_RECOMMENDED: u32 = 1 << 2;
pub const HV_X64_APIC_ACCESS_RECOMMENDED: u32 = 1 << 3;
pub const HV_X64_RELAXED_TIMING_RECOMMENDED: u32 = 1 << 5;
pub const HV_X64_CLUSTER_IPI_RECOMMENDED: u32 = 1 << 10;

pub const HV_SPINLOCK_RETRIES_DEFAULT: u32 = 0x0FFF;

pub const HV_X64_MSR_GUEST_OS_ID: u32 = 0x4000_0000;
pub const HV_X64_MSR_HYPERCALL: u32 = 0x4000_0001;
pub const HV_X64_MSR_VP_INDEX: u32 = 0x4000_0002;
pub const HV_X64_MSR_TIME_REF_COUNT: u32 = 0x4000_0020;
pub const HV_X64_MSR_REFERENCE_TSC: u32 = 0x4000_0021;
pub const HV_X64_MSR_TSC_FREQUENCY: u32 = 0x4000_0022;
pub const HV_X64_MSR_APIC_FREQUENCY: u32 = 0x4000_0023;
pub const HV_X64_MSR_EOI: u32 = 0x4000_0070;
pub const HV_X64_MSR_ICR: u32 = 0x4000_0071;
pub const HV_X64_MSR_TPR: u32 = 0x4000_0072;

pub const HV_CALL_FLUSH_VIRTUAL_ADDRESS_SPACE: u16 = 0x0002;
pub const HV_CALL_FLUSH_VIRTUAL_ADDRESS_LIST: u16 = 0x0003;
pub const HV_CALL_NOTIFY_LONG_SPIN_WAIT: u16 = 0x0008;
pub const HV_CALL_POST_MESSAGE: u16 = 0x005C;
pub const HV_CALL_SIGNAL_EVENT: u16 = 0x005D;
pub const HV_HYPERCALL_FAST_BIT: u64 = 1 << 16;

pub const HV_STATUS_SUCCESS: u64 = 0x0000;
pub const HV_STATUS_INVALID_HYPERCALL_CODE: u64 = 0x0002;
pub const HV_STATUS_INVALID_HYPERCALL_INPUT: u64 = 0x0003;
pub const HV_STATUS_INVALID_PARAMETER: u64 = 0x0005;

// ---------------------------------------------------------------------------
// KVM constants (Linux arch/x86/include/uapi/asm/kvm_para.h)
// ---------------------------------------------------------------------------

pub const KVM_CPUID_SIGNATURE: u32 = 0x4000_0000;
pub const KVM_CPUID_FEATURES: u32 = 0x4000_0001;

pub const KVM_FEATURE_NOP_IO_DELAY: u32 = 1 << 1;
pub const KVM_FEATURE_CLOCKSOURCE2: u32 = 1 << 3;
pub const KVM_FEATURE_STEAL_TIME: u32 = 1 << 5;
pub const KVM_FEATURE_PV_EOI: u32 = 1 << 6;
pub const KVM_FEATURE_PV_UNHALT: u32 = 1 << 7;
pub const KVM_FEATURE_CLOCKSOURCE_STABLE_BIT: u32 = 1 << 24;

pub const MSR_KVM_WALL_CLOCK_NEW: u32 = 0x4B56_4D00;
pub const MSR_KVM_SYSTEM_TIME_NEW: u32 = 0x4B56_4D01;
pub const MSR_KVM_STEAL_TIME: u32 = 0x4B56_4D03;
pub const MSR_KVM_PV_EOI_EN: u32 = 0x4B56_4D04;

pub const PVCLOCK_TSC_STABLE_BIT: u8 = 1 << 0;

pub const KVM_HC_VAPIC_POLL_IRQ: u64 = 1;
pub const KVM_HC_KICK_CPU: u64 = 5;
pub const KVM_HC_CLOCK_PAIRING: u64 = 9;
pub const KVM_CLOCK_PAIRING_WALLCLOCK: u64 = 0;

pub const KVM_ENOSYS: u64 = (-1000i64) as u64;
pub const KVM_EFAULT: u64 = (-14i64) as u64;
pub const KVM_EOPNOTSUPP: u64 = (-95i64) as u64;

// ---------------------------------------------------------------------------
// Xen constants (Xen public headers: cpuid.h, sched.h, event_channel.h, grant_table.h)
// ---------------------------------------------------------------------------

pub const XEN_CPUID_SIGNATURE: u32 = 0x4000_0000;
pub const XEN_CPUID_VERSION: u32 = 0x4000_0001;
pub const XEN_CPUID_HYPERCALL_PAGES: u32 = 0x4000_0002;
pub const XEN_CPUID_TSC_INFO: u32 = 0x4000_0003;
pub const XEN_CPUID_HVM_FEATURES: u32 = 0x4000_0004;
pub const XEN_CPUID_MAX_LEAF: u32 = 0x4000_0005;

pub const XEN_VERSION_MAJOR: u32 = 4;
pub const XEN_VERSION_MINOR: u32 = 18;
pub const XEN_MSR_HYPERCALL: u32 = 0x4000_0000;

pub const XEN_HVM_CPUID_APIC_ACCESS_VIRT: u32 = 1 << 0;
pub const XEN_HVM_CPUID_X2APIC_VIRT: u32 = 1 << 1;
pub const XEN_HVM_CPUID_VCPU_ID_PRESENT: u32 = 1 << 3;

pub const XEN_HYPERCALL_GRANT_TABLE_OP: u64 = 20;
pub const XEN_HYPERCALL_SCHED_OP: u64 = 29;
pub const XEN_HYPERCALL_EVTCHN_OP: u64 = 32;

pub const SCHEDOP_YIELD: u64 = 0;
pub const SCHEDOP_BLOCK: u64 = 1;
pub const SCHEDOP_SHUTDOWN: u64 = 2;

pub const EVTCHNOP_SEND: u64 = 4;

pub const GNTTABOP_SETUP_TABLE: u64 = 2;
pub const GNTTABOP_COPY: u64 = 5;

pub const GNTST_OKAY: i16 = 0;
pub const GNTST_GENERAL_ERROR: i16 = -1;
pub const GNTST_BAD_GNTREF: i16 = -2;

pub const XEN_ENOSYS: u64 = (-38i64) as u64;
pub const XEN_EFAULT: u64 = (-14i64) as u64;
pub const XEN_EINVAL: u64 = (-22i64) as u64;

/// Number of 64-bit words in the Xen event channel bitmap (64 * 64 = 4096 ports).
pub const XEN_EVTCHN_WORDS: usize = 64;

/// Byte offsets inside the compact Xen shared info page written to guest RAM.
pub const XEN_SHARED_INFO_VCPU_TIME_OFFSET: u64 = 0x000;
pub const XEN_SHARED_INFO_UPCALL_PENDING_OFFSET: u64 = 0x020;
pub const XEN_SHARED_INFO_PENDING_SEL_OFFSET: u64 = 0x028;
pub const XEN_SHARED_INFO_EVTCHN_PENDING_OFFSET: u64 = 0x040;
pub const XEN_SHARED_INFO_EVTCHN_MASK_OFFSET: u64 = 0x240;

// ---------------------------------------------------------------------------
// Guest memory abstraction
// ---------------------------------------------------------------------------

/// Minimal guest physical memory interface for paravirtual page updates,
/// hypercall stub installation, and Xen grant-table copies.
pub trait GuestMemory {
    /// Reads `buf.len()` bytes starting at guest physical address `gpa`.
    /// Returns `false` if the range is out of bounds.
    fn read_bytes(&self, gpa: u64, buf: &mut [u8]) -> bool;

    /// Writes `data` starting at guest physical address `gpa`.
    /// Returns `false` if the range is out of bounds.
    fn write_bytes(&mut self, gpa: u64, data: &[u8]) -> bool;

    fn read_u16(&self, gpa: u64) -> Option<u16> {
        let mut b = [0u8; 2];
        self.read_bytes(gpa, &mut b).then(|| u16::from_le_bytes(b))
    }

    fn read_u32(&self, gpa: u64) -> Option<u32> {
        let mut b = [0u8; 4];
        self.read_bytes(gpa, &mut b).then(|| u32::from_le_bytes(b))
    }

    fn read_u64(&self, gpa: u64) -> Option<u64> {
        let mut b = [0u8; 8];
        self.read_bytes(gpa, &mut b).then(|| u64::from_le_bytes(b))
    }

    fn write_u8(&mut self, gpa: u64, val: u8) -> bool {
        self.write_bytes(gpa, &[val])
    }

    fn write_u16(&mut self, gpa: u64, val: u16) -> bool {
        self.write_bytes(gpa, &val.to_le_bytes())
    }

    fn write_i16(&mut self, gpa: u64, val: i16) -> bool {
        self.write_bytes(gpa, &val.to_le_bytes())
    }

    fn write_u32(&mut self, gpa: u64, val: u32) -> bool {
        self.write_bytes(gpa, &val.to_le_bytes())
    }

    fn write_u64(&mut self, gpa: u64, val: u64) -> bool {
        self.write_bytes(gpa, &val.to_le_bytes())
    }

    fn write_i64(&mut self, gpa: u64, val: i64) -> bool {
        self.write_bytes(gpa, &val.to_le_bytes())
    }
}

impl GuestMemory for [u8] {
    fn read_bytes(&self, gpa: u64, buf: &mut [u8]) -> bool {
        let start = match usize::try_from(gpa) {
            Ok(v) => v,
            Err(_) => return false,
        };
        let end = match start.checked_add(buf.len()) {
            Some(v) if v <= self.len() => v,
            _ => return false,
        };
        buf.copy_from_slice(&self[start..end]);
        true
    }

    fn write_bytes(&mut self, gpa: u64, data: &[u8]) -> bool {
        let start = match usize::try_from(gpa) {
            Ok(v) => v,
            Err(_) => return false,
        };
        let end = match start.checked_add(data.len()) {
            Some(v) if v <= self.len() => v,
            _ => return false,
        };
        self[start..end].copy_from_slice(data);
        true
    }
}

impl GuestMemory for Vec<u8> {
    fn read_bytes(&self, gpa: u64, buf: &mut [u8]) -> bool {
        self.as_slice().read_bytes(gpa, buf)
    }

    fn write_bytes(&mut self, gpa: u64, data: &[u8]) -> bool {
        self.as_mut_slice().write_bytes(gpa, data)
    }
}

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

/// Active paravirtualization hypervisor personality exposed to the guest.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HypervisorMode {
    /// No paravirtualization leaves or MSRs exposed.
    Disabled,
    /// Microsoft Hyper-V enlightenments (Windows 7/8.1/10/11).
    HyperV,
    /// Linux KVM paravirtualization (pvclock, steal time, PV EOI, kick).
    Kvm,
    /// Xen HVM paravirtualization (hypercall page, shared info, evtchn, grant table).
    Xen,
}

/// CPU instruction emitted into guest hypercall transfer pages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HypercallInsn {
    /// Intel VT-x `vmcall` (`0F 01 C1`).
    Vmcall,
    /// AMD-V `vmmcall` (`0F 01 D9`).
    Vmmcall,
}

impl HypercallInsn {
    #[inline]
    pub const fn opcode(self) -> [u8; 3] {
        match self {
            Self::Vmcall => [0x0F, 0x01, 0xC1],
            Self::Vmmcall => [0x0F, 0x01, 0xD9],
        }
    }
}

/// Result of a CPUID query (`eax`, `ebx`, `ecx`, `edx`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CpuidResult {
    pub eax: u32,
    pub ebx: u32,
    pub ecx: u32,
    pub edx: u32,
}

/// Side effect produced by a paravirtual MSR write that the vCPU/LAPIC should apply.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsrWriteEffect {
    /// MSR state was updated internally; no further vCPU action needed.
    None,
    /// Guest wrote `HV_X64_MSR_EOI`: acknowledge highest-priority LAPIC ISR vector.
    ApicEoi,
    /// Guest wrote `HV_X64_MSR_ICR`: dispatch an inter-processor interrupt.
    ApicIcr(u64),
    /// Guest wrote `HV_X64_MSR_TPR`: update the LAPIC task priority register.
    ApicTpr(u8),
}

/// Register snapshot passed into [`PvHypervisor::handle_hypercall`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HypercallRegs {
    pub rax: u64,
    pub rbx: u64,
    pub rcx: u64,
    pub rdx: u64,
    pub rsi: u64,
    pub rdi: u64,
    pub r8: u64,
    pub r10: u64,
}

/// Action requested by a guest hypercall for the VMM run loop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HypercallAction {
    None,
    /// Flush TLB across all guest address spaces.
    FlushTlbAll,
    /// Flush `count` TLB entries (rep hypercall).
    FlushTlbList { count: u32 },
    /// Yield the current vCPU timeslice (spinlock contention or `SCHEDOP_yield`).
    Yield,
    /// Block the current vCPU until an event/interrupt arrives (`SCHEDOP_block`).
    Block,
    /// Poll virtual APIC pending interrupts (`KVM_HC_VAPIC_POLL_IRQ`).
    PollIrq,
    /// Wake a halted target vCPU (`KVM_HC_KICK_CPU`).
    KickVcpu(u32),
    /// Guest requested shutdown with the given Xen reason code.
    Shutdown(u32),
    /// Guest posted a SynIC message on `connection_id`.
    PostMessage { connection_id: u32 },
    /// Guest signaled an event channel or Hyper-V SynIC event.
    SignalEvent(u32),
    /// Guest completed a Xen grant-table copy totaling `bytes`.
    GrantCopy { bytes: usize },
}

/// Output of [`PvHypervisor::handle_hypercall`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HypercallResult {
    /// Return value written back to guest `RAX`.
    pub status: u64,
    /// VMM-level side effect to execute after the hypercall.
    pub action: HypercallAction,
}

/// Queued Hyper-V SynIC message posted via `HvCallPostMessage`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HvMessage {
    pub connection_id: u32,
    pub message_type: u32,
    pub payload: Vec<u8>,
}

/// Runtime telemetry counters for paravirtualization activity.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PvStats {
    pub msr_reads: u64,
    pub msr_writes: u64,
    pub hypercalls: u64,
    pub pv_eoi_count: u64,
    pub tlb_flushes: u64,
    pub spin_wait_yields: u64,
    pub vcpu_kicks: u64,
    pub grant_copy_bytes: u64,
}

// ---------------------------------------------------------------------------
// Per-hypervisor state
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct HyperVState {
    guest_os_id: u64,
    hypercall_msr: u64,
    reference_tsc_msr: u64,
    tsc_sequence: u32,
    icr: u64,
    tpr: u8,
    spinlock_retries: u32,
    posted_messages: Vec<HvMessage>,
    signaled_events: Vec<u32>,
}

#[derive(Debug, Clone, Default)]
struct KvmVcpuState {
    system_time_msr: u64,
    system_time_version: u32,
    steal_time_msr: u64,
    steal_time_version: u32,
    steal_ns: u64,
    pv_eoi_msr: u64,
    pv_eoi_armed: bool,
}

#[derive(Debug, Clone, Default)]
struct KvmState {
    wall_clock_msr: u64,
    wall_clock_version: u32,
    vcpus: BTreeMap<u32, KvmVcpuState>,
}

/// Xen shared info state (pvclock `vcpu_time_info` + lockless event channel bitmasks).
#[derive(Debug, Clone)]
pub struct XenSharedInfo {
    pub gpa: Option<u64>,
    pub time_version: u32,
    pub upcall_pending: bool,
    pub pending_sel: u64,
    pub evtchn_pending: [u64; XEN_EVTCHN_WORDS],
    pub evtchn_mask: [u64; XEN_EVTCHN_WORDS],
}

impl Default for XenSharedInfo {
    fn default() -> Self {
        Self {
            gpa: None,
            time_version: 0,
            upcall_pending: false,
            pending_sel: 0,
            evtchn_pending: [0u64; XEN_EVTCHN_WORDS],
            evtchn_mask: [0u64; XEN_EVTCHN_WORDS],
        }
    }
}

#[derive(Debug, Clone, Default)]
struct XenState {
    hypercall_msr: u64,
    shared_info: XenSharedInfo,
    grant_table_frames: Vec<u64>,
}

/// Descriptor layout for a single `GNTTABOP_copy` operation in guest RAM (32 bytes).
///
/// Layout (little-endian):
/// - `0x00`: `source_gfn: u64` (guest frame number of source page)
/// - `0x08`: `dest_gfn: u64` (guest frame number of destination page)
/// - `0x10`: `source_offset: u16`
/// - `0x12`: `dest_offset: u16`
/// - `0x14`: `len: u16`
/// - `0x16`: `flags: u16`
/// - `0x18`: `status: i16` (output: `GNTST_OKAY` or negative error)
/// - `0x1A`: `reserved: [u8; 6]`
pub const XEN_GNTTAB_COPY_OP_SIZE: u64 = 32;

// ---------------------------------------------------------------------------
// PvHypervisor
// ---------------------------------------------------------------------------

/// Multi-hypervisor paravirtualization engine.
#[derive(Debug, Clone)]
pub struct PvHypervisor {
    mode: HypervisorMode,
    hypercall_insn: HypercallInsn,
    tsc_freq_hz: u64,
    apic_freq_hz: u64,
    boot_wall_sec: u64,
    boot_wall_nsec: u32,
    hv: HyperVState,
    kvm: KvmState,
    xen: XenState,
    stats: PvStats,
}

impl PvHypervisor {
    /// Creates a new paravirtualization engine in the given mode.
    pub fn new(mode: HypervisorMode) -> Self {
        let mut hv = HyperVState::default();
        hv.spinlock_retries = HV_SPINLOCK_RETRIES_DEFAULT;
        Self {
            mode,
            hypercall_insn: HypercallInsn::Vmcall,
            tsc_freq_hz: DEFAULT_TSC_FREQ_HZ,
            apic_freq_hz: DEFAULT_APIC_FREQ_HZ,
            boot_wall_sec: 1_700_000_000,
            boot_wall_nsec: 0,
            hv,
            kvm: KvmState::default(),
            xen: XenState::default(),
            stats: PvStats::default(),
        }
    }

    pub fn mode(&self) -> HypervisorMode {
        self.mode
    }

    pub fn set_mode(&mut self, mode: HypervisorMode) {
        self.mode = mode;
    }

    pub fn set_hypercall_insn(&mut self, insn: HypercallInsn) {
        self.hypercall_insn = insn;
    }

    pub fn set_tsc_freq_hz(&mut self, freq_hz: u64) {
        self.tsc_freq_hz = freq_hz.max(1);
    }

    pub fn tsc_freq_hz(&self) -> u64 {
        self.tsc_freq_hz
    }

    pub fn set_boot_wall_clock(&mut self, sec: u64, nsec: u32) {
        self.boot_wall_sec = sec;
        self.boot_wall_nsec = nsec % 1_000_000_000;
    }

    pub fn stats(&self) -> PvStats {
        self.stats
    }

    pub fn hv_messages(&self) -> &[HvMessage] {
        &self.hv.posted_messages
    }

    pub fn hv_signaled_events(&self) -> &[u32] {
        &self.hv.signaled_events
    }

    pub fn xen_shared_info(&self) -> &XenSharedInfo {
        &self.xen.shared_info
    }

    // -----------------------------------------------------------------------
    // CPUID leaves 0x40000000..=0x4000000A
    // -----------------------------------------------------------------------

    /// Evaluates hypervisor CPUID leaves `0x40000000..=0x4000000A`.
    /// Returns `None` if paravirtualization is disabled or `leaf` is outside
    /// the hypervisor range.
    pub fn cpuid_leaf(&self, leaf: u32, subleaf: u32, vcpu_id: u32) -> Option<CpuidResult> {
        if !(0x4000_0000..=0x4000_000A).contains(&leaf) {
            return None;
        }
        match self.mode {
            HypervisorMode::Disabled => None,
            HypervisorMode::HyperV => Some(self.cpuid_hyperv(leaf)),
            HypervisorMode::Kvm => Some(self.cpuid_kvm(leaf)),
            HypervisorMode::Xen => Some(self.cpuid_xen(leaf, subleaf, vcpu_id)),
        }
    }

    fn cpuid_hyperv(&self, leaf: u32) -> CpuidResult {
        match leaf {
            HV_CPUID_VENDOR_AND_MAX_FUNCTIONS => {
                // "Microsoft Hv"
                let (ebx, ecx, edx) = pack_vendor_12(b"Microsoft Hv");
                CpuidResult {
                    eax: HV_CPUID_MAX_LEAF,
                    ebx,
                    ecx,
                    edx,
                }
            }
            HV_CPUID_INTERFACE => {
                // "Hv#1"
                CpuidResult {
                    eax: u32::from_le_bytes(*b"Hv#1"),
                    ebx: 0,
                    ecx: 0,
                    edx: 0,
                }
            }
            HV_CPUID_VERSION => CpuidResult {
                eax: 19041,
                ebx: (10 << 16),
                ecx: 0,
                edx: 0,
            },
            HV_CPUID_FEATURES => CpuidResult {
                eax: HV_X64_MSR_TIME_REF_COUNT_AVAILABLE
                    | HV_X64_MSR_SYNIC_AVAILABLE
                    | HV_X64_MSR_SYNTIMER_AVAILABLE
                    | HV_X64_MSR_APIC_ACCESS_AVAILABLE
                    | HV_X64_MSR_HYPERCALL_AVAILABLE
                    | HV_X64_MSR_VP_INDEX_AVAILABLE
                    | HV_X64_MSR_REFERENCE_TSC_AVAILABLE
                    | HV_X64_MSR_TSC_FREQUENCY_AVAILABLE,
                ebx: 0,
                ecx: 0,
                // Bit 3: invariant TSC available.
                edx: 1 << 3,
            },
            HV_CPUID_ENLIGHTMENT_INFO => CpuidResult {
                eax: HV_X64_REMOTE_TLB_FLUSH_RECOMMENDED
                    | HV_X64_APIC_ACCESS_RECOMMENDED
                    | HV_X64_RELAXED_TIMING_RECOMMENDED
                    | HV_X64_CLUSTER_IPI_RECOMMENDED,
                ebx: self.hv.spinlock_retries,
                ecx: 0,
                edx: 0,
            },
            HV_CPUID_IMPLEMENT_LIMITS => CpuidResult {
                eax: 64,
                ebx: 64,
                ecx: 0,
                edx: 0,
            },
            HV_CPUID_HW_FEATURES => CpuidResult {
                // APIC overlay assist (bit 0) + MSR bitmaps (bit 1) + SLAT (bit 3).
                eax: (1 << 0) | (1 << 1) | (1 << 3),
                ebx: 0,
                ecx: 0,
                edx: 0,
            },
            _ => CpuidResult::default(),
        }
    }

    fn cpuid_kvm(&self, leaf: u32) -> CpuidResult {
        match leaf {
            KVM_CPUID_SIGNATURE => {
                // "KVMKVMKVM\0\0\0"
                let (ebx, ecx, edx) = pack_vendor_12(b"KVMKVMKVM\0\0\0");
                CpuidResult {
                    eax: KVM_CPUID_FEATURES,
                    ebx,
                    ecx,
                    edx,
                }
            }
            KVM_CPUID_FEATURES => CpuidResult {
                eax: KVM_FEATURE_CLOCKSOURCE2
                    | KVM_FEATURE_NOP_IO_DELAY
                    | KVM_FEATURE_STEAL_TIME
                    | KVM_FEATURE_PV_EOI
                    | KVM_FEATURE_PV_UNHALT
                    | KVM_FEATURE_CLOCKSOURCE_STABLE_BIT,
                ebx: 0,
                ecx: 0,
                edx: 0,
            },
            _ => CpuidResult::default(),
        }
    }

    fn cpuid_xen(&self, leaf: u32, subleaf: u32, vcpu_id: u32) -> CpuidResult {
        match leaf {
            XEN_CPUID_SIGNATURE => {
                let (ebx, ecx, edx) = pack_vendor_12(b"XenVMMXenVMM");
                CpuidResult {
                    eax: XEN_CPUID_MAX_LEAF,
                    ebx,
                    ecx,
                    edx,
                }
            }
            XEN_CPUID_VERSION => CpuidResult {
                eax: (XEN_VERSION_MAJOR << 16) | XEN_VERSION_MINOR,
                ebx: 0,
                ecx: 0,
                edx: 0,
            },
            XEN_CPUID_HYPERCALL_PAGES => CpuidResult {
                eax: 1,
                ebx: XEN_MSR_HYPERCALL,
                ecx: 0,
                edx: 0,
            },
            XEN_CPUID_TSC_INFO => match subleaf {
                0 => CpuidResult {
                    // Mode 1: always native/invariant TSC.
                    eax: 1,
                    ebx: 0,
                    ecx: (self.tsc_freq_hz / 1000) as u32,
                    edx: 0,
                },
                1 => {
                    let (mul, shift) = compute_pvclock_mul_shift(self.tsc_freq_hz);
                    CpuidResult {
                        eax: 0,
                        ebx: 0,
                        ecx: mul,
                        edx: shift as i32 as u32,
                    }
                }
                2 => CpuidResult {
                    eax: (self.tsc_freq_hz / 1000) as u32,
                    ebx: 0,
                    ecx: 0,
                    edx: 0,
                },
                _ => CpuidResult::default(),
            },
            XEN_CPUID_HVM_FEATURES => CpuidResult {
                eax: XEN_HVM_CPUID_APIC_ACCESS_VIRT
                    | XEN_HVM_CPUID_X2APIC_VIRT
                    | XEN_HVM_CPUID_VCPU_ID_PRESENT,
                ebx: vcpu_id,
                ecx: 0,
                edx: 0,
            },
            XEN_CPUID_MAX_LEAF => CpuidResult {
                eax: 40,
                ebx: 0,
                ecx: 0,
                edx: 0,
            },
            _ => CpuidResult::default(),
        }
    }

    // -----------------------------------------------------------------------
    // Zero-exit Paravirtual MSRs (rdmsr / wrmsr)
    // -----------------------------------------------------------------------

    /// Reads a paravirtual MSR. Returns `None` if the MSR does not belong to
    /// the active hypervisor mode.
    pub fn rdmsr(&mut self, vcpu_id: u32, msr: u32, now_ns: u64) -> Option<u64> {
        let val = match self.mode {
            HypervisorMode::Disabled => return None,
            HypervisorMode::HyperV => match msr {
                HV_X64_MSR_GUEST_OS_ID => self.hv.guest_os_id,
                HV_X64_MSR_HYPERCALL => self.hv.hypercall_msr,
                HV_X64_MSR_VP_INDEX => u64::from(vcpu_id),
                HV_X64_MSR_TIME_REF_COUNT => now_ns / 100,
                HV_X64_MSR_REFERENCE_TSC => self.hv.reference_tsc_msr,
                HV_X64_MSR_TSC_FREQUENCY => self.tsc_freq_hz,
                HV_X64_MSR_APIC_FREQUENCY => self.apic_freq_hz,
                HV_X64_MSR_EOI => 0,
                HV_X64_MSR_ICR => self.hv.icr,
                HV_X64_MSR_TPR => u64::from(self.hv.tpr),
                _ => return None,
            },
            HypervisorMode::Kvm => match msr {
                MSR_KVM_WALL_CLOCK_NEW => self.kvm.wall_clock_msr,
                MSR_KVM_SYSTEM_TIME_NEW => self
                    .kvm
                    .vcpus
                    .get(&vcpu_id)
                    .map(|v| v.system_time_msr)
                    .unwrap_or(0),
                MSR_KVM_STEAL_TIME => self
                    .kvm
                    .vcpus
                    .get(&vcpu_id)
                    .map(|v| v.steal_time_msr)
                    .unwrap_or(0),
                MSR_KVM_PV_EOI_EN => self
                    .kvm
                    .vcpus
                    .get(&vcpu_id)
                    .map(|v| v.pv_eoi_msr)
                    .unwrap_or(0),
                _ => return None,
            },
            HypervisorMode::Xen => match msr {
                XEN_MSR_HYPERCALL => self.xen.hypercall_msr,
                _ => return None,
            },
        };
        self.stats.msr_reads += 1;
        Some(val)
    }

    /// Writes a paravirtual MSR, updating any guest-mapped paravirtual pages.
    /// Returns `None` if the MSR does not belong to the active hypervisor mode.
    pub fn wrmsr<M: GuestMemory + ?Sized>(
        &mut self,
        vcpu_id: u32,
        msr: u32,
        value: u64,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> Option<MsrWriteEffect> {
        let effect = match self.mode {
            HypervisorMode::Disabled => return None,
            HypervisorMode::HyperV => self.wrmsr_hyperv(msr, value, now_ns, tsc, mem)?,
            HypervisorMode::Kvm => self.wrmsr_kvm(vcpu_id, msr, value, now_ns, tsc, mem)?,
            HypervisorMode::Xen => self.wrmsr_xen(msr, value, mem)?,
        };
        self.stats.msr_writes += 1;
        Some(effect)
    }

    fn wrmsr_hyperv<M: GuestMemory + ?Sized>(
        &mut self,
        msr: u32,
        value: u64,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> Option<MsrWriteEffect> {
        match msr {
            HV_X64_MSR_GUEST_OS_ID => {
                self.hv.guest_os_id = value;
                if value == 0 {
                    // TLFS: clearing GuestOsId disables the hypercall page.
                    self.hv.hypercall_msr &= !1;
                }
                Some(MsrWriteEffect::None)
            }
            HV_X64_MSR_HYPERCALL => {
                let enable = (value & 1) != 0 && self.hv.guest_os_id != 0;
                let gpa = value & !0xFFF;
                if enable {
                    let mut page = [0xCCu8; PAGE_SIZE];
                    let op = self.hypercall_insn.opcode();
                    page[0] = op[0];
                    page[1] = op[1];
                    page[2] = op[2];
                    page[3] = 0xC3; // ret
                    if mem.write_bytes(gpa, &page) {
                        self.hv.hypercall_msr = gpa | 1;
                    }
                } else {
                    self.hv.hypercall_msr = gpa;
                }
                Some(MsrWriteEffect::None)
            }
            HV_X64_MSR_REFERENCE_TSC => {
                let enable = (value & 1) != 0;
                let gpa = value & !0xFFF;
                self.hv.reference_tsc_msr = value;
                if enable {
                    self.write_hv_reference_tsc_page(gpa, now_ns, tsc, mem);
                }
                Some(MsrWriteEffect::None)
            }
            HV_X64_MSR_EOI => {
                self.stats.pv_eoi_count += 1;
                Some(MsrWriteEffect::ApicEoi)
            }
            HV_X64_MSR_ICR => {
                self.hv.icr = value;
                Some(MsrWriteEffect::ApicIcr(value))
            }
            HV_X64_MSR_TPR => {
                let tpr = (value & 0xFF) as u8;
                self.hv.tpr = tpr;
                Some(MsrWriteEffect::ApicTpr(tpr))
            }
            _ => None,
        }
    }

    /// Writes `HV_REFERENCE_TSC_PAGE` (sequence, scale, offset) to guest memory.
    pub fn write_hv_reference_tsc_page<M: GuestMemory + ?Sized>(
        &mut self,
        gpa: u64,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> bool {
        // Sequence 0 or 0xFFFF_FFFF tells Windows to fall back to the MSR.
        self.hv.tsc_sequence = self.hv.tsc_sequence.wrapping_add(1);
        if self.hv.tsc_sequence == 0 || self.hv.tsc_sequence == u32::MAX {
            self.hv.tsc_sequence = 1;
        }
        // tsc_scale = floor((10_000_000 * 2^64) / tsc_freq_hz) for 100ns ticks.
        let scale = (((10_000_000u128) << 64) / u128::from(self.tsc_freq_hz.max(1))) as u64;
        let scaled_tsc = ((u128::from(tsc) * u128::from(scale)) >> 64) as i64;
        let now_100ns = (now_ns / 100) as i64;
        let offset = now_100ns.wrapping_sub(scaled_tsc);

        let mut page = [0u8; 24];
        page[0..4].copy_from_slice(&self.hv.tsc_sequence.to_le_bytes());
        page[4..8].copy_from_slice(&0u32.to_le_bytes());
        page[8..16].copy_from_slice(&scale.to_le_bytes());
        page[16..24].copy_from_slice(&offset.to_le_bytes());
        mem.write_bytes(gpa, &page)
    }

    fn wrmsr_kvm<M: GuestMemory + ?Sized>(
        &mut self,
        vcpu_id: u32,
        msr: u32,
        value: u64,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> Option<MsrWriteEffect> {
        match msr {
            MSR_KVM_WALL_CLOCK_NEW => {
                self.kvm.wall_clock_msr = value;
                self.write_kvm_wall_clock(value, mem);
                Some(MsrWriteEffect::None)
            }
            MSR_KVM_SYSTEM_TIME_NEW => {
                let vcpu = self.kvm.vcpus.entry(vcpu_id).or_default();
                vcpu.system_time_msr = value;
                if (value & 1) != 0 {
                    let gpa = value & !1;
                    let ver = next_seqlock_version(vcpu.system_time_version);
                    vcpu.system_time_version = ver;
                    write_pvclock_vcpu_time_info(
                        gpa,
                        ver,
                        tsc,
                        now_ns,
                        self.tsc_freq_hz,
                        PVCLOCK_TSC_STABLE_BIT,
                        mem,
                    );
                }
                Some(MsrWriteEffect::None)
            }
            MSR_KVM_STEAL_TIME => {
                let vcpu = self.kvm.vcpus.entry(vcpu_id).or_default();
                vcpu.steal_time_msr = value;
                if (value & 1) != 0 {
                    let gpa = value & !0x3F;
                    let ver = next_seqlock_version(vcpu.steal_time_version);
                    vcpu.steal_time_version = ver;
                    let steal = vcpu.steal_ns;
                    write_kvm_steal_time(gpa, ver, steal, mem);
                }
                Some(MsrWriteEffect::None)
            }
            MSR_KVM_PV_EOI_EN => {
                let vcpu = self.kvm.vcpus.entry(vcpu_id).or_default();
                vcpu.pv_eoi_msr = value;
                vcpu.pv_eoi_armed = false;
                if (value & 1) != 0 {
                    let gpa = value & !3;
                    let _ = mem.write_u32(gpa, 0);
                }
                Some(MsrWriteEffect::None)
            }
            _ => None,
        }
    }

    fn write_kvm_wall_clock<M: GuestMemory + ?Sized>(&mut self, gpa: u64, mem: &mut M) -> bool {
        let ver = next_seqlock_version(self.kvm.wall_clock_version);
        self.kvm.wall_clock_version = ver;
        // Seqlock protocol: publish odd version, write payload, publish even version.
        if !mem.write_u32(gpa, ver.wrapping_sub(1)) {
            return false;
        }
        let ok = mem.write_u32(gpa + 4, self.boot_wall_sec as u32)
            && mem.write_u32(gpa + 8, self.boot_wall_nsec)
            && mem.write_u32(gpa, ver);
        ok
    }

    /// Arms the lockless KVM PV-EOI word in guest memory before injecting an
    /// edge-triggered interrupt on `vcpu_id`.
    pub fn kvm_pv_eoi_arm<M: GuestMemory + ?Sized>(&mut self, vcpu_id: u32, mem: &mut M) -> bool {
        let Some(vcpu) = self.kvm.vcpus.get_mut(&vcpu_id) else {
            return false;
        };
        if (vcpu.pv_eoi_msr & 1) == 0 {
            return false;
        }
        let gpa = vcpu.pv_eoi_msr & !3;
        if mem.write_u32(gpa, 1) {
            vcpu.pv_eoi_armed = true;
            true
        } else {
            false
        }
    }

    /// Checks whether the guest cleared the lockless KVM PV-EOI bit in memory
    /// without causing a VM exit. Returns `true` if a PV EOI occurred.
    pub fn kvm_pv_eoi_consume<M: GuestMemory + ?Sized>(&mut self, vcpu_id: u32, mem: &M) -> bool {
        let Some(vcpu) = self.kvm.vcpus.get_mut(&vcpu_id) else {
            return false;
        };
        if !vcpu.pv_eoi_armed || (vcpu.pv_eoi_msr & 1) == 0 {
            return false;
        }
        let gpa = vcpu.pv_eoi_msr & !3;
        if let Some(word) = mem.read_u32(gpa) {
            if (word & 1) == 0 {
                vcpu.pv_eoi_armed = false;
                self.stats.pv_eoi_count += 1;
                return true;
            }
        }
        false
    }

    /// Adds stolen host time (in nanoseconds) to a KVM vCPU and refreshes its
    /// `kvm_steal_time` page if enabled.
    pub fn kvm_record_steal_time<M: GuestMemory + ?Sized>(
        &mut self,
        vcpu_id: u32,
        delta_ns: u64,
        mem: &mut M,
    ) -> bool {
        let vcpu = self.kvm.vcpus.entry(vcpu_id).or_default();
        vcpu.steal_ns = vcpu.steal_ns.saturating_add(delta_ns);
        if (vcpu.steal_time_msr & 1) == 0 {
            return false;
        }
        let gpa = vcpu.steal_time_msr & !0x3F;
        let ver = next_seqlock_version(vcpu.steal_time_version);
        vcpu.steal_time_version = ver;
        write_kvm_steal_time(gpa, ver, vcpu.steal_ns, mem)
    }

    fn wrmsr_xen<M: GuestMemory + ?Sized>(
        &mut self,
        msr: u32,
        value: u64,
        mem: &mut M,
    ) -> Option<MsrWriteEffect> {
        if msr != XEN_MSR_HYPERCALL {
            return None;
        }
        let gpa = value & !0xFFF;
        let mut page = [0xCCu8; PAGE_SIZE];
        let op = self.hypercall_insn.opcode();
        // Xen HVM hypercall transfer page: 128 slots of 32 bytes each.
        // Slot `nr`: mov eax, nr; vmcall/vmmcall; ret.
        for nr in 0..128u32 {
            let off = (nr as usize) * 32;
            page[off] = 0xB8;
            page[off + 1..off + 5].copy_from_slice(&nr.to_le_bytes());
            page[off + 5] = op[0];
            page[off + 6] = op[1];
            page[off + 7] = op[2];
            page[off + 8] = 0xC3;
        }
        if mem.write_bytes(gpa, &page) {
            self.xen.hypercall_msr = value;
        }
        Some(MsrWriteEffect::None)
    }

    // -----------------------------------------------------------------------
    // Xen Shared Info (vcpu_time_info + lockless evtchn bitmask)
    // -----------------------------------------------------------------------

    /// Maps the Xen shared info page at `gpa` and synchronizes time and event
    /// channel bitmasks into guest RAM.
    pub fn xen_map_shared_info<M: GuestMemory + ?Sized>(
        &mut self,
        gpa: u64,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> bool {
        self.xen.shared_info.gpa = Some(gpa & !0xFFF);
        self.xen_sync_shared_info(now_ns, tsc, mem)
    }

    /// Writes `vcpu_time_info` and the lockless `evtchn_pending`/`evtchn_mask`
    /// bitmasks into the mapped Xen shared info page.
    pub fn xen_sync_shared_info<M: GuestMemory + ?Sized>(
        &mut self,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> bool {
        let Some(gpa) = self.xen.shared_info.gpa else {
            return false;
        };
        let ver = next_seqlock_version(self.xen.shared_info.time_version);
        self.xen.shared_info.time_version = ver;
        let ok_time = write_pvclock_vcpu_time_info(
            gpa + XEN_SHARED_INFO_VCPU_TIME_OFFSET,
            ver,
            tsc,
            now_ns,
            self.tsc_freq_hz,
            PVCLOCK_TSC_STABLE_BIT,
            mem,
        );
        ok_time && self.xen_flush_evtchn_to_guest(mem)
    }

    /// Raises an event channel port (`0..4096`) in Xen shared info.
    pub fn xen_evtchn_raise<M: GuestMemory + ?Sized>(&mut self, port: u32, mem: &mut M) -> bool {
        let idx = (port as usize) / 64;
        let bit = (port as usize) % 64;
        if idx >= XEN_EVTCHN_WORDS {
            return false;
        }
        self.xen.shared_info.evtchn_pending[idx] |= 1u64 << bit;
        self.xen_recompute_upcall();
        if self.xen.shared_info.gpa.is_some() {
            self.xen_flush_evtchn_to_guest(mem);
        }
        true
    }

    /// Sets or clears the mask bit for a Xen event channel port.
    pub fn xen_evtchn_set_mask<M: GuestMemory + ?Sized>(
        &mut self,
        port: u32,
        masked: bool,
        mem: &mut M,
    ) -> bool {
        let idx = (port as usize) / 64;
        let bit = (port as usize) % 64;
        if idx >= XEN_EVTCHN_WORDS {
            return false;
        }
        if masked {
            self.xen.shared_info.evtchn_mask[idx] |= 1u64 << bit;
        } else {
            self.xen.shared_info.evtchn_mask[idx] &= !(1u64 << bit);
        }
        self.xen_recompute_upcall();
        if self.xen.shared_info.gpa.is_some() {
            self.xen_flush_evtchn_to_guest(mem);
        }
        true
    }

    /// Clears a pending Xen event channel port.
    pub fn xen_evtchn_clear<M: GuestMemory + ?Sized>(&mut self, port: u32, mem: &mut M) -> bool {
        let idx = (port as usize) / 64;
        let bit = (port as usize) % 64;
        if idx >= XEN_EVTCHN_WORDS {
            return false;
        }
        self.xen.shared_info.evtchn_pending[idx] &= !(1u64 << bit);
        self.xen_recompute_upcall();
        if self.xen.shared_info.gpa.is_some() {
            self.xen_flush_evtchn_to_guest(mem);
        }
        true
    }

    /// Returns the lowest-numbered unmasked pending Xen event channel port.
    pub fn xen_evtchn_next_pending(&self) -> Option<u32> {
        let sel = self.xen.shared_info.pending_sel;
        if sel == 0 {
            return None;
        }
        let word_idx = sel.trailing_zeros() as usize;
        let active = self.xen.shared_info.evtchn_pending[word_idx]
            & !self.xen.shared_info.evtchn_mask[word_idx];
        if active == 0 {
            return None;
        }
        Some((word_idx * 64 + active.trailing_zeros() as usize) as u32)
    }

    fn xen_recompute_upcall(&mut self) {
        let mut sel = 0u64;
        for i in 0..XEN_EVTCHN_WORDS {
            if (self.xen.shared_info.evtchn_pending[i] & !self.xen.shared_info.evtchn_mask[i]) != 0
            {
                sel |= 1u64 << i;
            }
        }
        self.xen.shared_info.pending_sel = sel;
        self.xen.shared_info.upcall_pending = sel != 0;
    }

    fn xen_flush_evtchn_to_guest<M: GuestMemory + ?Sized>(&self, mem: &mut M) -> bool {
        let Some(gpa) = self.xen.shared_info.gpa else {
            return false;
        };
        let mut ok = mem.write_u8(
            gpa + XEN_SHARED_INFO_UPCALL_PENDING_OFFSET,
            u8::from(self.xen.shared_info.upcall_pending),
        );
        ok &= mem.write_u64(
            gpa + XEN_SHARED_INFO_PENDING_SEL_OFFSET,
            self.xen.shared_info.pending_sel,
        );
        let mut pending_bytes = [0u8; XEN_EVTCHN_WORDS * 8];
        let mut mask_bytes = [0u8; XEN_EVTCHN_WORDS * 8];
        for i in 0..XEN_EVTCHN_WORDS {
            let off = i * 8;
            pending_bytes[off..off + 8]
                .copy_from_slice(&self.xen.shared_info.evtchn_pending[i].to_le_bytes());
            mask_bytes[off..off + 8]
                .copy_from_slice(&self.xen.shared_info.evtchn_mask[i].to_le_bytes());
        }
        ok &= mem.write_bytes(gpa + XEN_SHARED_INFO_EVTCHN_PENDING_OFFSET, &pending_bytes);
        ok &= mem.write_bytes(gpa + XEN_SHARED_INFO_EVTCHN_MASK_OFFSET, &mask_bytes);
        ok
    }

    // -----------------------------------------------------------------------
    // Hypercall Dispatcher
    // -----------------------------------------------------------------------

    /// Dispatches a `vmcall` / `vmmcall` hypercall for the active hypervisor mode.
    pub fn handle_hypercall<M: GuestMemory + ?Sized>(
        &mut self,
        regs: HypercallRegs,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> HypercallResult {
        self.stats.hypercalls += 1;
        match self.mode {
            HypervisorMode::Disabled => HypercallResult {
                status: u64::MAX,
                action: HypercallAction::None,
            },
            HypervisorMode::HyperV => self.hypercall_hyperv(regs, mem),
            HypervisorMode::Kvm => self.hypercall_kvm(regs, now_ns, tsc, mem),
            HypervisorMode::Xen => self.hypercall_xen(regs, mem),
        }
    }

    fn hypercall_hyperv<M: GuestMemory + ?Sized>(
        &mut self,
        regs: HypercallRegs,
        mem: &M,
    ) -> HypercallResult {
        let call_code = (regs.rcx & 0xFFFF) as u16;
        let is_fast = (regs.rcx & HV_HYPERCALL_FAST_BIT) != 0;
        let rep_count = ((regs.rcx >> 32) & 0x0FFF) as u32;

        match call_code {
            HV_CALL_FLUSH_VIRTUAL_ADDRESS_SPACE => {
                self.stats.tlb_flushes += 1;
                HypercallResult {
                    status: HV_STATUS_SUCCESS,
                    action: HypercallAction::FlushTlbAll,
                }
            }
            HV_CALL_FLUSH_VIRTUAL_ADDRESS_LIST => {
                self.stats.tlb_flushes += 1;
                let completed = u64::from(rep_count) << 32;
                HypercallResult {
                    status: HV_STATUS_SUCCESS | completed,
                    action: HypercallAction::FlushTlbList { count: rep_count },
                }
            }
            HV_CALL_NOTIFY_LONG_SPIN_WAIT => {
                self.stats.spin_wait_yields += 1;
                HypercallResult {
                    status: HV_STATUS_SUCCESS,
                    action: HypercallAction::Yield,
                }
            }
            HV_CALL_POST_MESSAGE => {
                if is_fast {
                    // Fast call: rdx = connection_id (low 32) | message_type (high 32),
                    // r8 = 8-byte inline payload.
                    let connection_id = regs.rdx as u32;
                    let message_type = (regs.rdx >> 32) as u32;
                    self.hv.posted_messages.push(HvMessage {
                        connection_id,
                        message_type,
                        payload: regs.r8.to_le_bytes().to_vec(),
                    });
                    return HypercallResult {
                        status: HV_STATUS_SUCCESS,
                        action: HypercallAction::PostMessage { connection_id },
                    };
                }
                let input_gpa = regs.rdx;
                let Some(connection_id) = mem.read_u32(input_gpa) else {
                    return HypercallResult {
                        status: HV_STATUS_INVALID_HYPERCALL_INPUT,
                        action: HypercallAction::None,
                    };
                };
                let Some(message_type) = mem.read_u32(input_gpa + 8) else {
                    return HypercallResult {
                        status: HV_STATUS_INVALID_HYPERCALL_INPUT,
                        action: HypercallAction::None,
                    };
                };
                let Some(payload_size) = mem.read_u32(input_gpa + 12) else {
                    return HypercallResult {
                        status: HV_STATUS_INVALID_HYPERCALL_INPUT,
                        action: HypercallAction::None,
                    };
                };
                if payload_size > 240 {
                    return HypercallResult {
                        status: HV_STATUS_INVALID_PARAMETER,
                        action: HypercallAction::None,
                    };
                }
                let mut payload = vec![0u8; payload_size as usize];
                if !mem.read_bytes(input_gpa + 16, &mut payload) {
                    return HypercallResult {
                        status: HV_STATUS_INVALID_HYPERCALL_INPUT,
                        action: HypercallAction::None,
                    };
                }
                self.hv.posted_messages.push(HvMessage {
                    connection_id,
                    message_type,
                    payload,
                });
                HypercallResult {
                    status: HV_STATUS_SUCCESS,
                    action: HypercallAction::PostMessage { connection_id },
                }
            }
            HV_CALL_SIGNAL_EVENT => {
                let connection_id = if is_fast {
                    regs.rdx as u32
                } else {
                    match mem.read_u32(regs.rdx) {
                        Some(id) => id,
                        None => {
                            return HypercallResult {
                                status: HV_STATUS_INVALID_HYPERCALL_INPUT,
                                action: HypercallAction::None,
                            };
                        }
                    }
                };
                self.hv.signaled_events.push(connection_id);
                HypercallResult {
                    status: HV_STATUS_SUCCESS,
                    action: HypercallAction::SignalEvent(connection_id),
                }
            }
            _ => HypercallResult {
                status: HV_STATUS_INVALID_HYPERCALL_CODE,
                action: HypercallAction::None,
            },
        }
    }

    fn hypercall_kvm<M: GuestMemory + ?Sized>(
        &mut self,
        regs: HypercallRegs,
        now_ns: u64,
        tsc: u64,
        mem: &mut M,
    ) -> HypercallResult {
        match regs.rax {
            KVM_HC_VAPIC_POLL_IRQ => HypercallResult {
                status: 0,
                action: HypercallAction::PollIrq,
            },
            KVM_HC_KICK_CPU => {
                let target_vcpu = regs.rcx as u32;
                self.stats.vcpu_kicks += 1;
                HypercallResult {
                    status: 0,
                    action: HypercallAction::KickVcpu(target_vcpu),
                }
            }
            KVM_HC_CLOCK_PAIRING => {
                let gpa = regs.rbx;
                let clock_type = regs.rcx;
                if clock_type != KVM_CLOCK_PAIRING_WALLCLOCK {
                    return HypercallResult {
                        status: KVM_EOPNOTSUPP,
                        action: HypercallAction::None,
                    };
                }
                let total_nsec = u64::from(self.boot_wall_nsec) + (now_ns % 1_000_000_000);
                let sec = self.boot_wall_sec + (now_ns / 1_000_000_000) + (total_nsec / 1_000_000_000);
                let nsec = total_nsec % 1_000_000_000;
                // struct kvm_clock_pairing { i64 sec; i64 nsec; u64 tsc; u32 flags; u32 pad[9]; }
                let mut buf = [0u8; 64];
                buf[0..8].copy_from_slice(&(sec as i64).to_le_bytes());
                buf[8..16].copy_from_slice(&(nsec as i64).to_le_bytes());
                buf[16..24].copy_from_slice(&tsc.to_le_bytes());
                let status = if mem.write_bytes(gpa, &buf) {
                    0
                } else {
                    KVM_EFAULT
                };
                HypercallResult {
                    status,
                    action: HypercallAction::None,
                }
            }
            _ => HypercallResult {
                status: KVM_ENOSYS,
                action: HypercallAction::None,
            },
        }
    }

    fn hypercall_xen<M: GuestMemory + ?Sized>(
        &mut self,
        regs: HypercallRegs,
        mem: &mut M,
    ) -> HypercallResult {
        match regs.rax {
            XEN_HYPERCALL_SCHED_OP => match regs.rdi {
                SCHEDOP_YIELD => HypercallResult {
                    status: 0,
                    action: HypercallAction::Yield,
                },
                SCHEDOP_BLOCK => HypercallResult {
                    status: 0,
                    action: HypercallAction::Block,
                },
                SCHEDOP_SHUTDOWN => {
                    let Some(reason) = mem.read_u32(regs.rsi) else {
                        return HypercallResult {
                            status: XEN_EFAULT,
                            action: HypercallAction::None,
                        };
                    };
                    HypercallResult {
                        status: 0,
                        action: HypercallAction::Shutdown(reason),
                    }
                }
                _ => HypercallResult {
                    status: XEN_EINVAL,
                    action: HypercallAction::None,
                },
            },
            XEN_HYPERCALL_EVTCHN_OP => match regs.rdi {
                EVTCHNOP_SEND => {
                    let Some(port) = mem.read_u32(regs.rsi) else {
                        return HypercallResult {
                            status: XEN_EFAULT,
                            action: HypercallAction::None,
                        };
                    };
                    if !self.xen_evtchn_raise(port, mem) {
                        return HypercallResult {
                            status: XEN_EINVAL,
                            action: HypercallAction::None,
                        };
                    }
                    HypercallResult {
                        status: 0,
                        action: HypercallAction::SignalEvent(port),
                    }
                }
                _ => HypercallResult {
                    status: XEN_ENOSYS,
                    action: HypercallAction::None,
                },
            },
            XEN_HYPERCALL_GRANT_TABLE_OP => {
                let cmd = regs.rdi;
                let uop_gpa = regs.rsi;
                let count = regs.rdx;
                match cmd {
                    GNTTABOP_SETUP_TABLE => self.xen_gnttab_setup_table(uop_gpa, mem),
                    GNTTABOP_COPY => self.xen_gnttab_copy(uop_gpa, count, mem),
                    _ => HypercallResult {
                        status: XEN_ENOSYS,
                        action: HypercallAction::None,
                    },
                }
            }
            _ => HypercallResult {
                status: XEN_ENOSYS,
                action: HypercallAction::None,
            },
        }
    }

    /// Handles `GNTTABOP_setup_table`: records grant-table frame list and writes
    /// `GNTST_OKAY` plus sequential frame numbers into guest memory.
    ///
    /// Layout at `uop_gpa`:
    /// - `0x00`: `dom: u16`, `pad: u16`
    /// - `0x04`: `nr_frames: u32`
    /// - `0x08`: `status: i16`, `pad: [u8; 6]`
    /// - `0x10`: `frame_list_gpa: u64` (array of `nr_frames` `u64` frame numbers)
    fn xen_gnttab_setup_table<M: GuestMemory + ?Sized>(
        &mut self,
        uop_gpa: u64,
        mem: &mut M,
    ) -> HypercallResult {
        let Some(nr_frames) = mem.read_u32(uop_gpa + 4) else {
            return HypercallResult {
                status: XEN_EFAULT,
                action: HypercallAction::None,
            };
        };
        let Some(frame_list_gpa) = mem.read_u64(uop_gpa + 16) else {
            return HypercallResult {
                status: XEN_EFAULT,
                action: HypercallAction::None,
            };
        };
        if nr_frames == 0 || nr_frames > 64 {
            let _ = mem.write_i16(uop_gpa + 8, GNTST_GENERAL_ERROR);
            return HypercallResult {
                status: 0,
                action: HypercallAction::None,
            };
        }
        self.xen.grant_table_frames.clear();
        for i in 0..u64::from(nr_frames) {
            let frame = 0x1000 + i;
            self.xen.grant_table_frames.push(frame);
            if !mem.write_u64(frame_list_gpa + i * 8, frame) {
                let _ = mem.write_i16(uop_gpa + 8, GNTST_GENERAL_ERROR);
                return HypercallResult {
                    status: XEN_EFAULT,
                    action: HypercallAction::None,
                };
            }
        }
        let _ = mem.write_i16(uop_gpa + 8, GNTST_OKAY);
        HypercallResult {
            status: 0,
            action: HypercallAction::None,
        }
    }

    /// Handles `GNTTABOP_copy`: performs direct guest-to-guest page transfers
    /// across `count` descriptors in `uop_gpa`.
    fn xen_gnttab_copy<M: GuestMemory + ?Sized>(
        &mut self,
        uop_gpa: u64,
        count: u64,
        mem: &mut M,
    ) -> HypercallResult {
        let mut total_bytes = 0usize;
        let mut scratch = [0u8; PAGE_SIZE];
        for i in 0..count {
            let desc_gpa = match uop_gpa.checked_add(i.saturating_mul(XEN_GNTTAB_COPY_OP_SIZE)) {
                Some(g) => g,
                None => {
                    return HypercallResult {
                        status: XEN_EFAULT,
                        action: HypercallAction::GrantCopy { bytes: total_bytes },
                    };
                }
            };
            let Some(src_gfn) = mem.read_u64(desc_gpa) else {
                return HypercallResult {
                    status: XEN_EFAULT,
                    action: HypercallAction::GrantCopy { bytes: total_bytes },
                };
            };
            let Some(dst_gfn) = mem.read_u64(desc_gpa + 8) else {
                return HypercallResult {
                    status: XEN_EFAULT,
                    action: HypercallAction::GrantCopy { bytes: total_bytes },
                };
            };
            let Some(src_off) = mem.read_u16(desc_gpa + 16) else {
                return HypercallResult {
                    status: XEN_EFAULT,
                    action: HypercallAction::GrantCopy { bytes: total_bytes },
                };
            };
            let Some(dst_off) = mem.read_u16(desc_gpa + 18) else {
                return HypercallResult {
                    status: XEN_EFAULT,
                    action: HypercallAction::GrantCopy { bytes: total_bytes },
                };
            };
            let Some(len) = mem.read_u16(desc_gpa + 20) else {
                return HypercallResult {
                    status: XEN_EFAULT,
                    action: HypercallAction::GrantCopy { bytes: total_bytes },
                };
            };
            let len_usize = usize::from(len);
            if usize::from(src_off) + len_usize > PAGE_SIZE
                || usize::from(dst_off) + len_usize > PAGE_SIZE
            {
                let _ = mem.write_i16(desc_gpa + 24, GNTST_BAD_GNTREF);
                continue;
            }
            let src_gpa = (src_gfn << PAGE_SHIFT) + u64::from(src_off);
            let dst_gpa = (dst_gfn << PAGE_SHIFT) + u64::from(dst_off);
            if !mem.read_bytes(src_gpa, &mut scratch[..len_usize])
                || !mem.write_bytes(dst_gpa, &scratch[..len_usize])
            {
                let _ = mem.write_i16(desc_gpa + 24, GNTST_GENERAL_ERROR);
                continue;
            }
            let _ = mem.write_i16(desc_gpa + 24, GNTST_OKAY);
            total_bytes += len_usize;
        }
        self.stats.grant_copy_bytes += total_bytes as u64;
        HypercallResult {
            status: 0,
            action: HypercallAction::GrantCopy { bytes: total_bytes },
        }
    }
}

// ---------------------------------------------------------------------------
// KVM Dirty-Page Bitmap Logger (O(dirty) incremental snapshots & rewind)
// ---------------------------------------------------------------------------

/// Compact bitset tracking dirty 4 KiB guest physical pages for incremental
/// snapshots, live kernel HMR, and `vibebox --rewind`.
#[derive(Debug, Clone)]
pub struct DirtyPageLog {
    num_pages: usize,
    words: Vec<u64>,
    dirty_count: usize,
}

impl DirtyPageLog {
    /// Allocates a clean dirty-page bitmap for `num_pages` 4 KiB pages.
    pub fn new(num_pages: usize) -> Self {
        let num_words = (num_pages + 63) / 64;
        Self {
            num_pages,
            words: vec![0u64; num_words],
            dirty_count: 0,
        }
    }

    /// Allocates a bitmap covering `memory_bytes` of guest RAM (rounded up to 4 KiB).
    pub fn from_memory_size(memory_bytes: usize) -> Self {
        let pages = (memory_bytes + PAGE_SIZE - 1) / PAGE_SIZE;
        Self::new(pages)
    }

    /// Total number of tracked 4 KiB pages.
    pub fn num_pages(&self) -> usize {
        self.num_pages
    }

    /// Number of currently dirty pages.
    pub fn dirty_count(&self) -> usize {
        self.dirty_count
    }

    /// Marks page frame number `pfn` as dirty.
    #[inline]
    pub fn mark_dirty(&mut self, pfn: u64) {
        let Ok(idx) = usize::try_from(pfn) else {
            return;
        };
        if idx >= self.num_pages {
            return;
        }
        let word = idx / 64;
        let mask = 1u64 << (idx % 64);
        if (self.words[word] & mask) == 0 {
            self.words[word] |= mask;
            self.dirty_count += 1;
        }
    }

    /// Marks the 4 KiB page containing guest physical address `gpa` as dirty.
    #[inline]
    pub fn mark_dirty_gpa(&mut self, gpa: u64) {
        self.mark_dirty(gpa >> PAGE_SHIFT);
    }

    /// Marks every 4 KiB page overlapped by `[gpa, gpa + len)` as dirty.
    pub fn mark_dirty_range(&mut self, gpa: u64, len: usize) {
        if len == 0 {
            return;
        }
        let start_pfn = gpa >> PAGE_SHIFT;
        let end_gpa = gpa.saturating_add((len - 1) as u64);
        let end_pfn = end_gpa >> PAGE_SHIFT;
        let max_pfn = self.num_pages.saturating_sub(1) as u64;
        let clamped_end = end_pfn.min(max_pfn);
        for pfn in start_pfn..=clamped_end {
            self.mark_dirty(pfn);
        }
    }

    /// Returns `true` if `pfn` is currently marked dirty.
    #[inline]
    pub fn is_dirty(&self, pfn: u64) -> bool {
        let Ok(idx) = usize::try_from(pfn) else {
            return false;
        };
        if idx >= self.num_pages {
            return false;
        }
        (self.words[idx / 64] & (1u64 << (idx % 64))) != 0
    }

    /// Returns all dirty PFNs in ascending order and atomically clears the log.
    pub fn take_dirty_pfns(&mut self) -> Vec<u64> {
        let mut out = Vec::with_capacity(self.dirty_count);
        for (word_idx, word) in self.words.iter_mut().enumerate() {
            let mut w = *word;
            if w == 0 {
                continue;
            }
            *word = 0;
            let base = (word_idx as u64) * 64;
            while w != 0 {
                let bit = w.trailing_zeros() as u64;
                out.push(base + bit);
                w &= w - 1;
            }
        }
        self.dirty_count = 0;
        out
    }

    /// Clears all dirty bits in the log.
    pub fn clear(&mut self) {
        if self.dirty_count == 0 {
            return;
        }
        for w in &mut self.words {
            *w = 0;
        }
        self.dirty_count = 0;
    }

    /// Exposes the raw packed `u64` bitmap words.
    pub fn bitmap(&self) -> &[u64] {
        &self.words
    }
}

// ---------------------------------------------------------------------------
// KSM Page Deduplicator (Kernel Samepage Merging scanner)
// ---------------------------------------------------------------------------

/// A duplicate page pair identified by [`KsmDeduplicator::scan_pages`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KsmMergeCandidate {
    pub duplicate_pfn: u64,
    pub canonical_pfn: u64,
}

/// Summary produced by [`KsmDeduplicator::scan_pages`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct KsmScanReport {
    /// Total number of complete 4 KiB pages scanned.
    pub total_pages: usize,
    /// Number of all-zero pages (can all point to one shared zero page).
    pub zero_pages: usize,
    /// Number of distinct non-zero pages retained as canonical copies.
    pub unique_nonzero_pages: usize,
    /// Number of non-zero pages whose contents exactly match an earlier page.
    pub duplicate_pages: usize,
    /// Total bytes reclaimable by merging zero pages and duplicate pages.
    pub reclaimable_bytes: usize,
    /// Exact `(duplicate_pfn, canonical_pfn)` pairs verified byte-for-byte.
    pub merges: Vec<KsmMergeCandidate>,
}

/// Scans guest RAM in 4 KiB pages using a fast 64-bit Wyhash/FNV-1a mixer to
/// find zero pages and byte-verified duplicate pages.
#[derive(Debug, Default)]
pub struct KsmDeduplicator {
    /// Maps page content hash -> list of canonical PFNs with that hash.
    buckets: BTreeMap<u64, Vec<usize>>,
}

impl KsmDeduplicator {
    pub fn new() -> Self {
        Self::default()
    }

    /// Computes a fast 64-bit content hash over a page slice using 64-bit
    /// FNV-1a/Wyhash-style mixing.
    pub fn hash_page(page: &[u8]) -> u64 {
        let mut h: u64 = 0xCBF2_9CE4_8422_2325;
        let mut chunks = page.chunks_exact(8);
        for chunk in &mut chunks {
            let word = u64::from_le_bytes([
                chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
            ]);
            h ^= word;
            h = h.wrapping_mul(0x0000_0100_0000_01B3);
            h ^= h >> 33;
        }
        for &b in chunks.remainder() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0000_0100_0000_01B3);
        }
        // Final avalanche mix.
        h ^= h >> 33;
        h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
        h ^= h >> 33;
        h
    }

    /// Returns `true` if every byte in `page` is zero.
    pub fn is_zero_page(page: &[u8]) -> bool {
        let mut chunks = page.chunks_exact(8);
        for chunk in &mut chunks {
            let word = u64::from_le_bytes([
                chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
            ]);
            if word != 0 {
                return false;
            }
        }
        chunks.remainder().iter().all(|&b| b == 0)
    }

    /// Scans `ram` in 4 KiB pages and reports zero pages, byte-verified
    /// duplicate non-zero pages, and total reclaimable bytes.
    pub fn scan_pages(&mut self, ram: &[u8]) -> KsmScanReport {
        self.buckets.clear();
        let total_pages = ram.len() / PAGE_SIZE;
        let mut report = KsmScanReport {
            total_pages,
            ..KsmScanReport::default()
        };

        for pfn in 0..total_pages {
            let start = pfn * PAGE_SIZE;
            let page = &ram[start..start + PAGE_SIZE];
            if Self::is_zero_page(page) {
                report.zero_pages += 1;
                continue;
            }
            let hash = Self::hash_page(page);
            let candidates = self.buckets.entry(hash).or_default();
            let mut matched_canonical = None;
            for &cand_pfn in candidates.iter() {
                let cstart = cand_pfn * PAGE_SIZE;
                if &ram[cstart..cstart + PAGE_SIZE] == page {
                    matched_canonical = Some(cand_pfn);
                    break;
                }
            }
            if let Some(canonical_pfn) = matched_canonical {
                report.duplicate_pages += 1;
                report.merges.push(KsmMergeCandidate {
                    duplicate_pfn: pfn as u64,
                    canonical_pfn: canonical_pfn as u64,
                });
            } else {
                candidates.push(pfn);
                report.unique_nonzero_pages += 1;
            }
        }

        report.reclaimable_bytes = (report.zero_pages + report.duplicate_pages) * PAGE_SIZE;
        report
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn pack_vendor_12(vendor: &[u8; 12]) -> (u32, u32, u32) {
    let ebx = u32::from_le_bytes([vendor[0], vendor[1], vendor[2], vendor[3]]);
    let ecx = u32::from_le_bytes([vendor[4], vendor[5], vendor[6], vendor[7]]);
    let edx = u32::from_le_bytes([vendor[8], vendor[9], vendor[10], vendor[11]]);
    (ebx, ecx, edx)
}

/// Advances a KVM/Xen pvclock seqlock version to the next even number (>= 2).
#[inline]
fn next_seqlock_version(prev: u32) -> u32 {
    let next = (prev & !1).wrapping_add(2);
    if next == 0 {
        2
    } else {
        next
    }
}

/// Computes `(tsc_to_system_mul, tsc_shift)` for KVM/Xen pvclock so that:
/// `delta_ns = ((delta_tsc << shift) * mul) >> 32`.
pub fn compute_pvclock_mul_shift(tsc_freq_hz: u64) -> (u32, i8) {
    let freq = tsc_freq_hz.max(1);
    let mut shift: i8 = 0;
    let mut scaled_freq = u128::from(freq);

    // Choose shift so (1e9 << 32) / scaled_freq fits cleanly in u32 with high precision.
    let target = 1_000_000_000u128 << 32;
    while (target / scaled_freq) > u128::from(u32::MAX) && shift > -31 {
        scaled_freq <<= 1;
        shift -= 1;
    }
    while (target / scaled_freq) < (1u128 << 31) && shift < 31 {
        if scaled_freq <= 1 {
            break;
        }
        scaled_freq >>= 1;
        shift += 1;
    }
    let mul = (target / scaled_freq.max(1)).min(u128::from(u32::MAX)) as u32;
    (mul, shift)
}

/// Writes a 32-byte `pvclock_vcpu_time_info` structure using the odd/even
/// seqlock protocol.
fn write_pvclock_vcpu_time_info<M: GuestMemory + ?Sized>(
    gpa: u64,
    even_version: u32,
    tsc: u64,
    system_time_ns: u64,
    tsc_freq_hz: u64,
    flags: u8,
    mem: &mut M,
) -> bool {
    let (mul, shift) = compute_pvclock_mul_shift(tsc_freq_hz);
    // Publish odd version while updating fields.
    if !mem.write_u32(gpa, even_version.wrapping_sub(1)) {
        return false;
    }
    let mut payload = [0u8; 28];
    payload[0..4].copy_from_slice(&0u32.to_le_bytes()); // pad0
    payload[4..12].copy_from_slice(&tsc.to_le_bytes());
    payload[12..20].copy_from_slice(&system_time_ns.to_le_bytes());
    payload[20..24].copy_from_slice(&mul.to_le_bytes());
    payload[24] = shift as u8;
    payload[25] = flags;
    if !mem.write_bytes(gpa + 4, &payload) {
        return false;
    }
    // Publish even version to commit the snapshot.
    mem.write_u32(gpa, even_version)
}

/// Writes a 64-byte `kvm_steal_time` structure using the odd/even seqlock protocol.
fn write_kvm_steal_time<M: GuestMemory + ?Sized>(
    gpa: u64,
    even_version: u32,
    steal_ns: u64,
    mem: &mut M,
) -> bool {
    // Version sits at offset 8 in `struct kvm_steal_time`.
    if !mem.write_u32(gpa + 8, even_version.wrapping_sub(1)) {
        return false;
    }
    let mut zeros = [0u8; 64];
    zeros[0..8].copy_from_slice(&steal_ns.to_le_bytes());
    zeros[8..12].copy_from_slice(&even_version.to_le_bytes());
    mem.write_bytes(gpa, &zeros)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpuid_hyperv_leaves() {
        let hv = PvHypervisor::new(HypervisorMode::HyperV);
        let l0 = hv.cpuid_leaf(0x4000_0000, 0, 0).unwrap();
        assert_eq!(l0.eax, HV_CPUID_MAX_LEAF);
        let mut vendor = [0u8; 12];
        vendor[0..4].copy_from_slice(&l0.ebx.to_le_bytes());
        vendor[4..8].copy_from_slice(&l0.ecx.to_le_bytes());
        vendor[8..12].copy_from_slice(&l0.edx.to_le_bytes());
        assert_eq!(&vendor, b"Microsoft Hv");

        let l1 = hv.cpuid_leaf(0x4000_0001, 0, 0).unwrap();
        assert_eq!(&l1.eax.to_le_bytes(), b"Hv#1");

        let l3 = hv.cpuid_leaf(0x4000_0003, 0, 0).unwrap();
        assert_ne!(l3.eax & HV_X64_MSR_TIME_REF_COUNT_AVAILABLE, 0);
        assert_ne!(l3.eax & HV_X64_MSR_REFERENCE_TSC_AVAILABLE, 0);
        assert_ne!(l3.eax & HV_X64_MSR_APIC_ACCESS_AVAILABLE, 0);
        assert_ne!(l3.eax & HV_X64_MSR_HYPERCALL_AVAILABLE, 0);
        assert_ne!(l3.eax & HV_X64_MSR_VP_INDEX_AVAILABLE, 0);

        let l4 = hv.cpuid_leaf(0x4000_0004, 0, 0).unwrap();
        assert_ne!(l4.eax & HV_X64_RELAXED_TIMING_RECOMMENDED, 0);
        assert_ne!(l4.eax & HV_X64_APIC_ACCESS_RECOMMENDED, 0);
        assert_ne!(l4.eax & HV_X64_CLUSTER_IPI_RECOMMENDED, 0);
        assert_eq!(l4.ebx, 0x0FFF);
    }

    #[test]
    fn cpuid_kvm_and_xen_leaves() {
        let kvm = PvHypervisor::new(HypervisorMode::Kvm);
        let l0 = kvm.cpuid_leaf(0x4000_0000, 0, 0).unwrap();
        let mut vendor = [0u8; 12];
        vendor[0..4].copy_from_slice(&l0.ebx.to_le_bytes());
        vendor[4..8].copy_from_slice(&l0.ecx.to_le_bytes());
        vendor[8..12].copy_from_slice(&l0.edx.to_le_bytes());
        assert_eq!(&vendor, b"KVMKVMKVM\0\0\0");

        let l1 = kvm.cpuid_leaf(0x4000_0001, 0, 0).unwrap();
        assert_ne!(l1.eax & KVM_FEATURE_CLOCKSOURCE2, 0);
        assert_ne!(l1.eax & KVM_FEATURE_NOP_IO_DELAY, 0);
        assert_ne!(l1.eax & KVM_FEATURE_STEAL_TIME, 0);
        assert_ne!(l1.eax & KVM_FEATURE_PV_EOI, 0);
        assert_ne!(l1.eax & KVM_FEATURE_PV_UNHALT, 0);
        assert_ne!(l1.eax & KVM_FEATURE_CLOCKSOURCE_STABLE_BIT, 0);

        let xen = PvHypervisor::new(HypervisorMode::Xen);
        let x0 = xen.cpuid_leaf(0x4000_0000, 0, 0).unwrap();
        vendor[0..4].copy_from_slice(&x0.ebx.to_le_bytes());
        vendor[4..8].copy_from_slice(&x0.ecx.to_le_bytes());
        vendor[8..12].copy_from_slice(&x0.edx.to_le_bytes());
        assert_eq!(&vendor, b"XenVMMXenVMM");

        let x1 = xen.cpuid_leaf(0x4000_0001, 0, 0).unwrap();
        assert_eq!(x1.eax, (4 << 16) | 18);

        let x2 = xen.cpuid_leaf(0x4000_0002, 0, 0).unwrap();
        assert_eq!(x2.eax, 1);
        assert_eq!(x2.ebx, XEN_MSR_HYPERCALL);

        let x3 = xen.cpuid_leaf(0x4000_0003, 0, 0).unwrap();
        assert_eq!(x3.eax, 1);
        assert_eq!(x3.ecx, (DEFAULT_TSC_FREQ_HZ / 1000) as u32);
    }

    #[test]
    fn hyperv_msrs_and_hypercall_page() {
        let mut hv = PvHypervisor::new(HypervisorMode::HyperV);
        let mut ram = vec![0u8; 64 * 1024];

        hv.wrmsr(0, HV_X64_MSR_GUEST_OS_ID, 0x0001_0A00_0000_4A61, 0, 0, &mut ram)
            .unwrap();
        hv.wrmsr(0, HV_X64_MSR_HYPERCALL, 0x2001, 0, 0, &mut ram)
            .unwrap();
        // Verify vmcall; ret stub at GPA 0x2000.
        assert_eq!(&ram[0x2000..0x2004], &[0x0F, 0x01, 0xC1, 0xC3]);

        // Reference TSC page at GPA 0x4000.
        let now_ns = 5_000_000_000u64;
        let tsc = 15_000_000_000u64;
        hv.wrmsr(0, HV_X64_MSR_REFERENCE_TSC, 0x4001, now_ns, tsc, &mut ram)
            .unwrap();
        let seq = ram.read_u32(0x4000).unwrap();
        let scale = ram.read_u64(0x4008).unwrap();
        let offset = ram.read_u64(0x4010).unwrap() as i64;
        assert_eq!(seq, 1);
        assert_ne!(scale, 0);
        let computed = (((u128::from(tsc) * u128::from(scale)) >> 64) as i64).wrapping_add(offset);
        assert_eq!(computed as u64, now_ns / 100);

        // VP index and 100ns time ref count.
        assert_eq!(hv.rdmsr(3, HV_X64_MSR_VP_INDEX, now_ns), Some(3));
        assert_eq!(
            hv.rdmsr(0, HV_X64_MSR_TIME_REF_COUNT, now_ns),
            Some(now_ns / 100)
        );

        // Zero-exit APIC MSRs.
        assert_eq!(
            hv.wrmsr(0, HV_X64_MSR_EOI, 0, now_ns, tsc, &mut ram),
            Some(MsrWriteEffect::ApicEoi)
        );
        assert_eq!(
            hv.wrmsr(0, HV_X64_MSR_TPR, 0x20, now_ns, tsc, &mut ram),
            Some(MsrWriteEffect::ApicTpr(0x20))
        );
        assert_eq!(hv.rdmsr(0, HV_X64_MSR_TPR, now_ns), Some(0x20));
    }

    #[test]
    fn hyperv_hypercalls_fast_and_memory() {
        let mut hv = PvHypervisor::new(HypervisorMode::HyperV);
        let mut ram = vec![0u8; 64 * 1024];

        let r = hv.handle_hypercall(
            HypercallRegs {
                rcx: u64::from(HV_CALL_FLUSH_VIRTUAL_ADDRESS_SPACE),
                ..Default::default()
            },
            0,
            0,
            &mut ram,
        );
        assert_eq!(r.status, HV_STATUS_SUCCESS);
        assert_eq!(r.action, HypercallAction::FlushTlbAll);

        let r = hv.handle_hypercall(
            HypercallRegs {
                rcx: u64::from(HV_CALL_NOTIFY_LONG_SPIN_WAIT) | HV_HYPERCALL_FAST_BIT,
                ..Default::default()
            },
            0,
            0,
            &mut ram,
        );
        assert_eq!(r.status, HV_STATUS_SUCCESS);
        assert_eq!(r.action, HypercallAction::Yield);

        // Fast-call SignalEvent.
        let r = hv.handle_hypercall(
            HypercallRegs {
                rcx: u64::from(HV_CALL_SIGNAL_EVENT) | HV_HYPERCALL_FAST_BIT,
                rdx: 42,
                ..Default::default()
            },
            0,
            0,
            &mut ram,
        );
        assert_eq!(r.status, HV_STATUS_SUCCESS);
        assert_eq!(r.action, HypercallAction::SignalEvent(42));

        // Memory-based PostMessage.
        let gpa = 0x1000u64;
        ram.write_u32(gpa, 7); // connection_id
        ram.write_u32(gpa + 8, 1); // message_type
        ram.write_u32(gpa + 12, 4); // payload_size
        ram.write_bytes(gpa + 16, b"vibe");
        let r = hv.handle_hypercall(
            HypercallRegs {
                rcx: u64::from(HV_CALL_POST_MESSAGE),
                rdx: gpa,
                ..Default::default()
            },
            0,
            0,
            &mut ram,
        );
        assert_eq!(r.status, HV_STATUS_SUCCESS);
        assert_eq!(hv.hv_messages().len(), 1);
        assert_eq!(hv.hv_messages()[0].payload, b"vibe");
    }

    #[test]
    fn kvm_pvclock_pveoi_and_hypercalls() {
        let mut kvm = PvHypervisor::new(HypervisorMode::Kvm);
        let mut ram = vec![0u8; 64 * 1024];

        // Enable pvclock at GPA 0x2000.
        kvm.wrmsr(
            0,
            MSR_KVM_SYSTEM_TIME_NEW,
            0x2001,
            1_000_000_000,
            3_000_000_000,
            &mut ram,
        )
        .unwrap();
        let ver = ram.read_u32(0x2000).unwrap();
        assert_eq!(ver & 1, 0); // even seqlock version
        assert!(ver >= 2);
        assert_eq!(ram.read_u64(0x2008).unwrap(), 3_000_000_000);
        assert_eq!(ram.read_u64(0x2010).unwrap(), 1_000_000_000);
        assert_eq!(ram[0x201D], PVCLOCK_TSC_STABLE_BIT);

        // Lockless PV-EOI at GPA 0x3000.
        kvm.wrmsr(0, MSR_KVM_PV_EOI_EN, 0x3001, 0, 0, &mut ram)
            .unwrap();
        assert!(kvm.kvm_pv_eoi_arm(0, &mut ram));
        assert_eq!(ram.read_u32(0x3000).unwrap(), 1);
        // Guest clears bit 0 in memory without a VM exit.
        ram.write_u32(0x3000, 0);
        assert!(kvm.kvm_pv_eoi_consume(0, &ram));
        assert_eq!(kvm.stats().pv_eoi_count, 1);

        // KVM_HC_KICK_CPU + KVM_HC_CLOCK_PAIRING.
        let kick = kvm.handle_hypercall(
            HypercallRegs {
                rax: KVM_HC_KICK_CPU,
                rcx: 2,
                ..Default::default()
            },
            0,
            0,
            &mut ram,
        );
        assert_eq!(kick.status, 0);
        assert_eq!(kick.action, HypercallAction::KickVcpu(2));

        let pair = kvm.handle_hypercall(
            HypercallRegs {
                rax: KVM_HC_CLOCK_PAIRING,
                rbx: 0x4000,
                rcx: KVM_CLOCK_PAIRING_WALLCLOCK,
                ..Default::default()
            },
            2_500_000_000,
            7_500_000_000,
            &mut ram,
        );
        assert_eq!(pair.status, 0);
        assert_eq!(ram.read_u64(0x4010).unwrap(), 7_500_000_000);
    }

    #[test]
    fn xen_evtchn_and_grant_table_copy() {
        let mut xen = PvHypervisor::new(HypervisorMode::Xen);
        let mut ram = vec![0u8; 64 * 1024];

        // Install Xen hypercall transfer page at 0x1000.
        xen.wrmsr(0, XEN_MSR_HYPERCALL, 0x1000, 0, 0, &mut ram)
            .unwrap();
        // Slot 29 (SCHED_OP) at offset 29 * 32.
        let slot29 = 0x1000 + 29 * 32;
        assert_eq!(ram[slot29], 0xB8);
        assert_eq!(ram.read_u32((slot29 + 1) as u64).unwrap(), 29);
        assert_eq!(&ram[slot29 + 5..slot29 + 9], &[0x0F, 0x01, 0xC1, 0xC3]);

        // Map shared info at 0x2000 and test lockless event channels.
        assert!(xen.xen_map_shared_info(0x2000, 1_000_000, 3_000_000, &mut ram));
        assert!(xen.xen_evtchn_raise(70, &mut ram));
        assert_eq!(xen.xen_evtchn_next_pending(), Some(70));
        assert!(xen.xen_evtchn_set_mask(70, true, &mut ram));
        assert_eq!(xen.xen_evtchn_next_pending(), None);
        assert!(xen.xen_evtchn_set_mask(70, false, &mut ram));
        assert_eq!(xen.xen_evtchn_next_pending(), Some(70));

        // Grant table zero-copy between GFN 4 (0x4000) and GFN 5 (0x5000).
        ram.write_bytes(0x4000 + 16, b"xen-grant-copy!");
        let desc = 0x3000u64;
        ram.write_u64(desc, 4); // source_gfn
        ram.write_u64(desc + 8, 5); // dest_gfn
        ram.write_u16(desc + 16, 16); // source_offset
        ram.write_u16(desc + 18, 32); // dest_offset
        ram.write_u16(desc + 20, 15); // len

        let res = xen.handle_hypercall(
            HypercallRegs {
                rax: XEN_HYPERCALL_GRANT_TABLE_OP,
                rdi: GNTTABOP_COPY,
                rsi: desc,
                rdx: 1,
                ..Default::default()
            },
            0,
            0,
            &mut ram,
        );
        assert_eq!(res.status, 0);
        assert_eq!(res.action, HypercallAction::GrantCopy { bytes: 15 });
        assert_eq!(ram.read_u16(desc + 24).unwrap() as i16, GNTST_OKAY);
        assert_eq!(&ram[0x5000 + 32..0x5000 + 47], b"xen-grant-copy!");
    }

    #[test]
    fn dirty_page_log_tracks_and_drains_pfns() {
        let mut log = DirtyPageLog::from_memory_size(1024 * 1024); // 256 pages
        log.mark_dirty(0);
        log.mark_dirty(63);
        log.mark_dirty(64);
        log.mark_dirty(64); // duplicate mark must not double-count
        log.mark_dirty_range(0x8000, PAGE_SIZE * 2 + 128); // PFNs 8, 9, 10
        assert_eq!(log.dirty_count(), 6);
        assert!(log.is_dirty(64));

        let pfns = log.take_dirty_pfns();
        assert_eq!(pfns, vec![0, 8, 9, 10, 63, 64]);
        assert_eq!(log.dirty_count(), 0);
        assert!(!log.is_dirty(64));
    }

    #[test]
    fn ksm_deduplicator_detects_zero_and_duplicate_pages() {
        let mut ram = vec![0u8; PAGE_SIZE * 6];
        // Page 0: zero
        // Page 1: pattern A
        ram[PAGE_SIZE..PAGE_SIZE * 2].fill(0xAA);
        // Page 2: pattern B
        ram[PAGE_SIZE * 2..PAGE_SIZE * 3].fill(0x55);
        // Page 3: duplicate of pattern A
        ram[PAGE_SIZE * 3..PAGE_SIZE * 4].fill(0xAA);
        // Page 4: zero
        // Page 5: duplicate of pattern A
        ram[PAGE_SIZE * 5..PAGE_SIZE * 6].fill(0xAA);

        let mut ksm = KsmDeduplicator::new();
        let report = ksm.scan_pages(&ram);
        assert_eq!(report.total_pages, 6);
        assert_eq!(report.zero_pages, 2);
        assert_eq!(report.unique_nonzero_pages, 2);
        assert_eq!(report.duplicate_pages, 2);
        assert_eq!(report.reclaimable_bytes, 4 * PAGE_SIZE);
        assert_eq!(
            report.merges,
            vec![
                KsmMergeCandidate {
                    duplicate_pfn: 3,
                    canonical_pfn: 1,
                },
                KsmMergeCandidate {
                    duplicate_pfn: 5,
                    canonical_pfn: 1,
                },
            ]
        );
    }
}
