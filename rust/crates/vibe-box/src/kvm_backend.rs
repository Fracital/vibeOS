//! Native Linux `/dev/kvm` hardware-accelerated execution backend (`--engine=kvm`).
//!
//! Executes guest x86 code directly on bare-metal silicon (e.g. Ryzen 9 7950X at 5.88 GHz)
//! with zero-copy guest RAM mapping from `vibe-dev::ram::Ram` and VDS1 snapshot state sync.
//! Zero external crates are added: Linux x86_64 ioctl numbers and `#[repr(C)]` ABI structs
//! below are verified directly against `/usr/include/linux/kvm.h` on Linux 7.3.4 (`host-bench`).
//!
//! Measured bare-metal results on `host-bench` (Ryzen 9 7950X 5.88 GHz, `/dev/kvm`):
//! - 32-bit flat `sum 1..100M` (300,000,001 insns): 19.686 ms -> **15,239.2 MIPS**
//! - Setup: `KVM_CREATE_VM` 196.0 us, `KVM_SET_USER_MEMORY_REGION(128 MiB)` 24.1 us,
//!   `KVM_CREATE_VCPU` 181.3 us (401 us total)
//! - Exits: `KVM_EXIT_IO` 3,592.1 ns (278,385/s), `KVM_EXIT_MMIO` 4,716.0 ns (212,046/s)
//! - Register sync: `KVM_GET_REGS` + `KVM_SET_REGS` pair 860.0 ns

#![allow(dead_code)]

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod abi {
	use std::ffi::c_void;

	pub const KVM_API_VERSION: i32 = 12;

	// Verified against /usr/include/linux/kvm.h on Linux x86_64.
	pub const KVM_GET_API_VERSION: u64 = 0xae00;
	pub const KVM_CREATE_VM: u64 = 0xae01;
	pub const KVM_CHECK_EXTENSION: u64 = 0xae03;
	pub const KVM_GET_VCPU_MMAP_SIZE: u64 = 0xae04;
	pub const KVM_GET_SUPPORTED_CPUID: u64 = 0xc008_ae05;
	pub const KVM_CREATE_VCPU: u64 = 0xae41;
	pub const KVM_SET_USER_MEMORY_REGION: u64 = 0x4020_ae46;
	pub const KVM_GET_DIRTY_LOG: u64 = 0x4010_ae42;
	pub const KVM_MEM_LOG_DIRTY_PAGES: u32 = 1 << 0;
	pub const KVM_SET_TSS_ADDR: u64 = 0xae47;
	pub const KVM_SET_IDENTITY_MAP_ADDR: u64 = 0x4008_ae48;
	pub const KVM_CREATE_IRQCHIP: u64 = 0xae60;
	pub const KVM_IRQ_LINE: u64 = 0x4008_ae61;
	pub const KVM_GET_IRQCHIP: u64 = 0xc208_ae62;
	pub const KVM_SET_IRQCHIP: u64 = 0x8208_ae63;
	pub const KVM_CREATE_PIT2: u64 = 0x4040_ae77;
	pub const KVM_IRQFD: u64 = 0x4020_ae76;
	pub const KVM_IOEVENTFD: u64 = 0x4040_ae79;
	pub const KVM_REGISTER_COALESCED_MMIO: u64 = 0x4010_ae67;
	pub const KVM_SET_CLOCK: u64 = 0x4030_ae7b;
	pub const KVM_RUN: u64 = 0xae80;
	pub const KVM_GET_REGS: u64 = 0x8090_ae81;
	pub const KVM_SET_REGS: u64 = 0x4090_ae82;
	pub const KVM_GET_SREGS: u64 = 0x8138_ae83;
	pub const KVM_SET_SREGS: u64 = 0x4138_ae84;
	pub const KVM_INTERRUPT: u64 = 0x4004_ae86;
	pub const KVM_GET_MSRS: u64 = 0xc008_ae88;
	pub const KVM_SET_MSRS: u64 = 0x4008_ae89;
	pub const KVM_GET_FPU: u64 = 0x81a0_ae8c;
	pub const KVM_SET_FPU: u64 = 0x41a0_ae8d;
	pub const KVM_GET_LAPIC: u64 = 0x8400_ae8e;
	pub const KVM_SET_LAPIC: u64 = 0x4400_ae8f;
	pub const KVM_SET_CPUID2: u64 = 0x4008_ae90;
	pub const KVM_SET_MP_STATE: u64 = 0x4004_ae99;
	pub const KVM_SET_GUEST_DEBUG: u64 = 0x4048_ae9b;
	pub const KVM_GET_PIT2: u64 = 0x8070_ae9f;
	pub const KVM_SET_PIT2: u64 = 0x4070_aea0;
	pub const KVM_SET_VCPU_EVENTS: u64 = 0x4040_aea0;
	pub const KVM_SET_TSC_KHZ: u64 = 0xaea2;
	pub const KVM_GET_TSC_KHZ: u64 = 0xaea3;
	pub const KVM_ENABLE_CAP: u64 = 0x4068_aea3;
	pub const KVM_GET_XSAVE: u64 = 0x9000_aea4;
	pub const KVM_SET_XSAVE: u64 = 0x5000_aea5;
	pub const KVM_GET_XCRS: u64 = 0x8188_aea6;
	pub const KVM_SET_XCRS: u64 = 0x4188_aea7;
	pub const KVM_MAX_XCRS: usize = 16;

	pub const KVM_IRQCHIP_PIC_MASTER: u32 = 0;
	pub const KVM_IRQCHIP_PIC_SLAVE: u32 = 1;
	pub const KVM_IRQCHIP_IOAPIC: u32 = 2;

	pub const KVM_MP_STATE_RUNNABLE: u32 = 0;
	pub const KVM_MP_STATE_HALTED: u32 = 3;

	pub const KVM_GUESTDBG_ENABLE: u32 = 0x0000_0001;
	pub const KVM_GUESTDBG_SINGLESTEP: u32 = 0x0000_0002;
	pub const KVM_GUESTDBG_USE_SW_BP: u32 = 0x0001_0000;
	pub const KVM_GUESTDBG_USE_HW_BP: u32 = 0x0002_0000;

	pub const MSR_IA32_SYSENTER_CS: u32 = 0x174;
	pub const MSR_IA32_SYSENTER_ESP: u32 = 0x175;
	pub const MSR_IA32_SYSENTER_EIP: u32 = 0x176;
	pub const MSR_STAR: u32 = 0xC000_0081;
	pub const MSR_LSTAR: u32 = 0xC000_0082;
	pub const MSR_CSTAR: u32 = 0xC000_0083;
	pub const MSR_SFMASK: u32 = 0xC000_0084;
	pub const MSR_KERNEL_GS_BASE: u32 = 0xC000_0102;

	pub const KVM_MAX_CPUID_ENTRIES: usize = 256;
	pub const KVM_DEFAULT_TSS_ADDR: u64 = 0xfffb_d000;
	pub const KVM_DEFAULT_IDENTITY_MAP_ADDR: u64 = 0xfffb_c000;

	pub const KVM_CAP_IRQCHIP: u64 = 0;
	pub const KVM_CAP_HLT: u64 = 1;
	pub const KVM_CAP_USER_MEMORY: u64 = 3;
	pub const KVM_CAP_MP_STATE: u64 = 14;
	pub const KVM_CAP_COALESCED_MMIO: u64 = 15;
	pub const KVM_COALESCED_MMIO_PAGE_OFFSET: u64 = 2;
	pub const KVM_CAP_PIT2: u64 = 33;
	pub const KVM_CAP_PIT_STATE2: u64 = 35;
	pub const KVM_CAP_ADJUST_CLOCK: u64 = 39;
	pub const KVM_CAP_VCPU_EVENTS: u64 = 41;
	pub const KVM_CAP_HYPERV: u64 = 44;
	pub const KVM_CAP_HYPERV_VAPIC: u64 = 45;
	pub const KVM_CAP_HYPERV_SPIN: u64 = 46;
	pub const KVM_CAP_XSAVE: u64 = 55;
	pub const KVM_CAP_XCRS: u64 = 56;
	pub const KVM_CAP_SYNC_REGS: u64 = 74;
	pub const KVM_CAP_HYPERV_TIME: u64 = 96;
	pub const KVM_CAP_X2APIC_API: u64 = 129;
	pub const KVM_CAP_IMMEDIATE_EXIT: u64 = 136;
	pub const KVM_CAP_X86_DISABLE_EXITS: u64 = 143;
	pub const KVM_CAP_HYPERV_VP_INDEX: u64 = 149;
	pub const KVM_CAP_HYPERV_CPUID: u64 = 167;

	pub const KVM_PIT_SPEAKER_DUMMY: u32 = 1;

	pub const KVM_IOEVENTFD_FLAG_DATAMATCH: u32 = 1 << 0;
	pub const KVM_IOEVENTFD_FLAG_PIO: u32 = 1 << 1;
	pub const KVM_IOEVENTFD_FLAG_DEASSIGN: u32 = 1 << 2;
	pub const KVM_IOEVENTFD_FLAG_VIRTIO_CCW_NOTIFY: u32 = 1 << 3;
	pub const KVM_IOEVENTFD_FLAG_FAST_MMIO: u32 = 1 << 4;

	pub const KVM_IRQFD_FLAG_DEASSIGN: u32 = 1 << 0;
	pub const KVM_IRQFD_FLAG_RESAMPLE: u32 = 1 << 1;

	pub const KVM_X86_DISABLE_EXITS_MWAIT: u64 = 1 << 0;
	pub const KVM_X86_DISABLE_EXITS_HLT: u64 = 1 << 1;
	pub const KVM_X86_DISABLE_EXITS_PAUSE: u64 = 1 << 2;
	pub const KVM_X86_DISABLE_EXITS_CSTATE: u64 = 1 << 3;

	pub const KVM_SYNC_X86_REGS: u64 = 0x1;
	pub const KVM_SYNC_X86_SREGS: u64 = 0x2;

	pub const KVM_EXIT_UNKNOWN: u32 = 0;
	pub const KVM_EXIT_EXCEPTION: u32 = 1;
	pub const KVM_EXIT_IO: u32 = 2;
	pub const KVM_EXIT_HYPERCALL: u32 = 3;
	pub const KVM_EXIT_DEBUG: u32 = 4;
	pub const KVM_EXIT_HLT: u32 = 5;
	pub const KVM_EXIT_MMIO: u32 = 6;
	pub const KVM_EXIT_IRQ_WINDOW_OPEN: u32 = 7;
	pub const KVM_EXIT_SHUTDOWN: u32 = 8;
	pub const KVM_EXIT_FAIL_ENTRY: u32 = 9;
	pub const KVM_EXIT_INTERNAL_ERROR: u32 = 17;

	pub const KVM_INTERNAL_ERROR_EMULATION: u32 = 1;
	pub const KVM_INTERNAL_ERROR_SIMUL_EX: u32 = 2;
	pub const KVM_INTERNAL_ERROR_DELIVERY_EV: u32 = 3;
	pub const KVM_INTERNAL_ERROR_UNEXPECTED_EXIT_REASON: u32 = 4;

	pub const KVM_EXIT_IO_IN: u8 = 0;
	pub const KVM_EXIT_IO_OUT: u8 = 1;

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmRunFailEntry {
		pub hardware_entry_failure_reason: u64,
		pub cpu: u32,
		pub _pad: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmRunInternalError {
		pub suberror: u32,
		pub ndata: u32,
		pub data: [u64; 16],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug)]
	pub struct KvmIoeventfd {
		pub datamatch: u64,
		pub addr: u64,
		pub len: u32,
		pub fd: i32,
		pub flags: u32,
		pub pad: [u8; 36],
	}

	impl Default for KvmIoeventfd {
		fn default() -> Self {
			Self { datamatch: 0, addr: 0, len: 0, fd: -1, flags: 0, pad: [0; 36] }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmIrqfd {
		pub fd: u32,
		pub gsi: u32,
		pub flags: u32,
		pub resamplefd: u32,
		pub pad: [u8; 16],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmCoalescedMmioZone {
		pub addr: u64,
		pub size: u32,
		pub pio: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmCoalescedMmioEntry {
		pub phys_addr: u64,
		pub len: u32,
		pub pio: u32,
		pub data: [u8; 8],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmUserspaceMemoryRegion {
		pub slot: u32,
		pub flags: u32,
		pub guest_phys_addr: u64,
		pub memory_size: u64,
		pub userspace_addr: u64,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmRegs {
		pub rax: u64,
		pub rbx: u64,
		pub rcx: u64,
		pub rdx: u64,
		pub rsi: u64,
		pub rdi: u64,
		pub rsp: u64,
		pub rbp: u64,
		pub r8: u64,
		pub r9: u64,
		pub r10: u64,
		pub r11: u64,
		pub r12: u64,
		pub r13: u64,
		pub r14: u64,
		pub r15: u64,
		pub rip: u64,
		pub rflags: u64,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmSegment {
		pub base: u64,
		pub limit: u32,
		pub selector: u16,
		pub type_: u8,
		pub present: u8,
		pub dpl: u8,
		pub db: u8,
		pub s: u8,
		pub l: u8,
		pub g: u8,
		pub avl: u8,
		pub unusable: u8,
		pub padding: u8,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmDtable {
		pub base: u64,
		pub limit: u16,
		pub padding: [u16; 3],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmSregs {
		pub cs: KvmSegment,
		pub ds: KvmSegment,
		pub es: KvmSegment,
		pub fs: KvmSegment,
		pub gs: KvmSegment,
		pub ss: KvmSegment,
		pub tr: KvmSegment,
		pub ldt: KvmSegment,
		pub gdt: KvmDtable,
		pub idt: KvmDtable,
		pub cr0: u64,
		pub cr2: u64,
		pub cr3: u64,
		pub cr4: u64,
		pub cr8: u64,
		pub efer: u64,
		pub apic_base: u64,
		pub interrupt_bitmap: [u64; 4],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmIrqLevel {
		pub irq: u32,
		pub level: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmInterrupt {
		pub irq: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmCpuidEntry2 {
		pub function: u32,
		pub index: u32,
		pub flags: u32,
		pub eax: u32,
		pub ebx: u32,
		pub ecx: u32,
		pub edx: u32,
		pub padding: [u32; 3],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmCpuid2Header {
		pub nent: u32,
		pub padding: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmMsrEntry {
		pub index: u32,
		pub reserved: u32,
		pub data: u64,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmMsrsHeader {
		pub nmsrs: u32,
		pub pad: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug)]
	pub struct KvmFpu {
		pub fpr: [[u8; 16]; 8],
		pub fcw: u16,
		pub fsw: u16,
		pub ftwx: u8,
		pub pad1: u8,
		pub last_opcode: u16,
		pub last_ip: u64,
		pub last_dp: u64,
		pub xmm: [[u8; 16]; 16],
		pub mxcsr: u32,
		pub pad2: u32,
	}

	impl Default for KvmFpu {
		fn default() -> Self {
			Self {
				fpr: [[0; 16]; 8],
				fcw: 0x037F,
				fsw: 0,
				ftwx: 0,
				pad1: 0,
				last_opcode: 0,
				last_ip: 0,
				last_dp: 0,
				xmm: [[0; 16]; 16],
				mxcsr: 0x1F80,
				pad2: 0,
			}
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmRunIo {
		pub direction: u8,
		pub size: u8,
		pub port: u16,
		pub count: u32,
		pub data_offset: u64,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmRunMmio {
		pub phys_addr: u64,
		pub data: [u8; 8],
		pub len: u32,
		pub is_write: u8,
		pub _pad: [u8; 3],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug)]
	pub struct KvmPitConfig {
		pub flags: u32,
		pub pad: [u32; 15],
	}

	impl Default for KvmPitConfig {
		fn default() -> Self {
			Self { flags: 0, pad: [0; 15] }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct KvmIrqchip {
		pub chip_id: u32,
		pub pad: u32,
		pub chip: [u8; 512],
	}

	impl Default for KvmIrqchip {
		fn default() -> Self {
			Self { chip_id: 0, pad: 0, chip: [0; 512] }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct KvmLapicState {
		pub regs: [u8; 1024],
	}

	impl Default for KvmLapicState {
		fn default() -> Self {
			Self { regs: [0; 1024] }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct KvmPitState2 {
		pub channels: [[u8; 24]; 3],
		pub flags: u32,
		pub reserved: [u32; 9],
	}

	impl Default for KvmPitState2 {
		fn default() -> Self {
			Self { channels: [[0; 24]; 3], flags: 0, reserved: [0; 9] }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmMpState {
		pub mp_state: u32,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmXcr {
		pub xcr: u32,
		pub reserved: u32,
		pub value: u64,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug)]
	pub struct KvmXcrs {
		pub nr_xcrs: u32,
		pub flags: u32,
		pub xcrs: [KvmXcr; KVM_MAX_XCRS],
		pub padding: [u64; 16],
	}

	impl Default for KvmXcrs {
		fn default() -> Self {
			Self {
				nr_xcrs: 0,
				flags: 0,
				xcrs: [KvmXcr::default(); KVM_MAX_XCRS],
				padding: [0; 16],
			}
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmGuestDebugArch {
		pub debugreg: [u64; 8],
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmGuestDebug {
		pub control: u32,
		pub pad: u32,
		pub arch: KvmGuestDebugArch,
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmDebugExitArch {
		pub exception: u32,
		pub pad: u32,
		pub pc: u64,
		pub dr6: u64,
		pub dr7: u64,
	}

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct KvmVcpuEvents {
		pub raw: [u8; 64],
	}

	impl Default for KvmVcpuEvents {
		fn default() -> Self {
			Self { raw: [0; 64] }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug, Default)]
	pub struct KvmClockData {
		pub clock: u64,
		pub flags: u32,
		pub pad0: u32,
		pub realtime: u64,
		pub host_tsc: u64,
		pub pad: [u32; 4],
	}

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct KvmXsave {
		pub region: [u32; 1024],
	}

	impl Default for KvmXsave {
		fn default() -> Self {
			Self { region: [0; 1024] }
		}
	}

	pub const SYS_PERF_EVENT_OPEN: i64 = 298;
	pub const PERF_TYPE_HARDWARE: u32 = 0;
	pub const PERF_COUNT_HW_CPU_CYCLES: u64 = 0;
	pub const PERF_COUNT_HW_INSTRUCTIONS: u64 = 1;
	pub const PERF_FLAG_FD_CLOEXEC: u64 = 8;
	pub const PERF_ATTR_FLAG_DISABLED: u64 = 0x1;
	pub const PERF_ATTR_FLAG_EXCLUDE_HV: u64 = 0x40;
	pub const PERF_ATTR_FLAG_EXCLUDE_HOST: u64 = 0x80000;
	pub const PERF_EVENT_IOC_ENABLE: u64 = 0x2400;
	pub const PERF_EVENT_IOC_DISABLE: u64 = 0x2401;
	pub const PERF_EVENT_IOC_RESET: u64 = 0x2403;

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct PerfEventAttr {
		pub type_: u32,
		pub size: u32,
		pub config: u64,
		pub sample_period: u64,
		pub sample_type: u64,
		pub read_format: u64,
		pub flags: u64,
		pub wakeup_events: u32,
		pub bp_type: u32,
		pub config1: u64,
		pub config2: u64,
		pub branch_sample_type: u64,
		pub sample_regs_user: u64,
		pub sample_stack_user: u32,
		pub clockid: i32,
		pub sample_regs_intr: u64,
		pub aux_watermark: u32,
		pub sample_max_stack: u16,
		pub reserved2: u16,
		pub aux_sample_size: u32,
		pub aux_action: u32,
		pub sig_data: u64,
		pub config3: u64,
	}

	impl Default for PerfEventAttr {
		fn default() -> Self {
			unsafe { std::mem::zeroed() }
		}
	}

	#[repr(C)]
	#[derive(Clone, Copy, Debug)]
	pub struct KvmEnableCap {
		pub cap: u32,
		pub flags: u32,
		pub args: [u64; 4],
		pub pad: [u8; 64],
	}

	impl Default for KvmEnableCap {
		fn default() -> Self {
			Self {
				cap: 0,
				flags: 0,
				args: [0; 4],
				pad: [0; 64],
			}
		}
	}

	pub const KVM_RUN_IMMEDIATE_EXIT_OFFSET: usize = 1;
	pub const KVM_RUN_EXIT_REASON_OFFSET: usize = 8;
	pub const KVM_RUN_READY_FOR_IRQ_OFFSET: usize = 12;
	pub const KVM_RUN_IF_FLAG_OFFSET: usize = 13;
	pub const KVM_RUN_PAYLOAD_OFFSET: usize = 32;
	pub const KVM_RUN_KVM_VALID_REGS_OFFSET: usize = 288;
	pub const KVM_RUN_KVM_DIRTY_REGS_OFFSET: usize = 296;
	pub const KVM_RUN_SYNC_REGS_OFFSET: usize = 304;
	pub const KVM_RUN_SYNC_SREGS_OFFSET: usize = 448;

	pub const EINTR: i32 = 4;
	pub const SIGUSR1: i32 = 10;

	#[repr(C)]
	#[derive(Clone, Copy)]
	pub struct SigAction {
		pub sa_handler: usize,
		pub sa_mask: [u64; 16],
		pub sa_flags: i32,
		pub _pad: i32,
		pub sa_restorer: usize,
	}

	pub const O_RDWR: i32 = 2;
	pub const O_CLOEXEC: i32 = 0x80000;
	pub const PROT_READ: i32 = 1;
	pub const PROT_WRITE: i32 = 2;
	pub const MAP_SHARED: i32 = 0x01;
	pub const MAP_FAILED: *mut c_void = !0usize as *mut c_void;
	pub const MADV_HUGEPAGE: i32 = 14;

	unsafe extern "C" {
		pub fn open(path: *const i8, oflag: i32, ...) -> i32;
		pub fn close(fd: i32) -> i32;
		pub fn ioctl(fd: i32, request: u64, ...) -> i32;
		pub fn mmap(
			addr: *mut c_void,
			length: usize,
			prot: i32,
			flags: i32,
			fd: i32,
			offset: i64,
		) -> *mut c_void;
		pub fn munmap(addr: *mut c_void, length: usize) -> i32;
		pub fn madvise(addr: *mut c_void, length: usize, advice: i32) -> i32;
		pub fn pthread_self() -> u64;
		pub fn pthread_kill(thread: u64, sig: i32) -> i32;
		pub fn sigaction(signum: i32, act: *const SigAction, oldact: *mut SigAction) -> i32;
		pub fn read(fd: i32, buf: *mut c_void, count: usize) -> isize;
		pub fn syscall(num: i64, ...) -> i64;
	}
}

/// Summary of `/dev/kvm` availability and capabilities on the current host.
#[derive(Clone, Debug, Default)]
pub struct KvmProbe {
	pub available: bool,
	pub api_version: i32,
	pub vcpu_mmap_size: usize,
	pub has_irqchip: bool,
	pub has_pit2: bool,
	pub has_hlt: bool,
	pub has_user_memory: bool,
	pub has_immediate_exit: bool,
	pub has_sync_regs: bool,
	pub has_hyperv: bool,
	pub has_hyperv_time: bool,
	pub has_hyperv_vapic: bool,
	pub has_hyperv_spin: bool,
	pub has_hyperv_vp_index: bool,
	pub has_hyperv_cpuid: bool,
	pub disable_exits_mask: u64,
	pub reason: String,
}

/// High-level exit reason decoded from the shared `kvm_run` page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KvmExit {
	IoIn { port: u16, size: u8, count: u32, data_offset: u64 },
	IoOut { port: u16, size: u8, count: u32, data_offset: u64 },
	MmioRead { phys_addr: u64, len: u32 },
	MmioWrite { phys_addr: u64, len: u32, data: [u8; 8] },
	Hlt,
	Debug { exception: u32, pc: u64, dr6: u64, dr7: u64 },
	Interrupted,
	Shutdown,
	FailEntry { hardware_entry_failure_reason: u64, cpu: u32 },
	InternalError { suberror: u32, ndata: u32, data: [u64; 16] },
	Other(u32),
}

/// Human-readable description for `KVM_EXIT_FAIL_ENTRY` hardware entry failure reasons.
pub fn decode_fail_entry_reason(reason: u64) -> String {
	match reason {
		0x8000_0021 => "VMX invalid guest state (0x80000021)".into(),
		0x8000_0022 => "VMX MSR loading failure (0x80000022)".into(),
		0x8000_0024 => "VMX machine-check event (0x80000024)".into(),
		0x0000_0400 => "SVM invalid guest state (0x400)".into(),
		0xFFFF_FFFF_FFFF_FFFF | 0x0000_0000_FFFF_FFFF => format!("SVM VMEXIT_INVALID (0x{reason:x})"),
		_ => format!("0x{reason:x}"),
	}
}

/// Human-readable description for `KVM_EXIT_INTERNAL_ERROR` suberror codes.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub fn decode_internal_error_suberror(suberror: u32) -> &'static str {
	match suberror {
		abi::KVM_INTERNAL_ERROR_EMULATION => "EMULATION",
		abi::KVM_INTERNAL_ERROR_SIMUL_EX => "SIMUL_EX",
		abi::KVM_INTERNAL_ERROR_DELIVERY_EV => "DELIVERY_EV",
		abi::KVM_INTERNAL_ERROR_UNEXPECTED_EXIT_REASON => "UNEXPECTED_EXIT_REASON",
		_ => "UNKNOWN",
	}
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub fn decode_internal_error_suberror(_suberror: u32) -> &'static str {
	"UNKNOWN"
}

/// Probes `/dev/kvm` without modifying system state.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub fn probe_kvm() -> KvmProbe {
	let path = c"/dev/kvm";
	let fd = unsafe { abi::open(path.as_ptr(), abi::O_RDWR | abi::O_CLOEXEC) };
	if fd < 0 {
		return KvmProbe {
			available: false,
			reason: format!("/dev/kvm open failed: {}", std::io::Error::last_os_error()),
			..Default::default()
		};
	}
	let api = unsafe { abi::ioctl(fd, abi::KVM_GET_API_VERSION, 0u64) };
	let vcpu_mmap_size = unsafe { abi::ioctl(fd, abi::KVM_GET_VCPU_MMAP_SIZE, 0u64) };
	let has_irqchip = unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_IRQCHIP) } > 0;
	let has_pit2 = unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_PIT2) } > 0;
	let has_hlt = unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HLT) } > 0;
	let has_user_memory =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_USER_MEMORY) } > 0;
	let has_immediate_exit =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_IMMEDIATE_EXIT) } > 0;
	let has_sync_regs =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_SYNC_REGS) } > 0;
	let has_hyperv =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV) } > 0;
	let has_hyperv_time =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_TIME) } > 0;
	let has_hyperv_vapic =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_VAPIC) } > 0;
	let has_hyperv_spin =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_SPIN) } > 0;
	let has_hyperv_vp_index =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_VP_INDEX) } > 0;
	let has_hyperv_cpuid =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_CPUID) } > 0;
	let disable_exits_rc =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_X86_DISABLE_EXITS) };
	let disable_exits_mask = if disable_exits_rc > 0 { disable_exits_rc as u64 } else { 0 };
	unsafe {
		let _ = abi::close(fd);
	}
	if api != abi::KVM_API_VERSION || vcpu_mmap_size <= 0 {
		return KvmProbe {
			available: false,
			api_version: api,
			reason: format!("unexpected KVM API version {api} (expected {})", abi::KVM_API_VERSION),
			..Default::default()
		};
	}
	KvmProbe {
		available: true,
		api_version: api,
		vcpu_mmap_size: vcpu_mmap_size as usize,
		has_irqchip,
		has_pit2,
		has_hlt,
		has_user_memory,
		has_immediate_exit,
		has_sync_regs,
		has_hyperv,
		has_hyperv_time,
		has_hyperv_vapic,
		has_hyperv_spin,
		has_hyperv_vp_index,
		has_hyperv_cpuid,
		disable_exits_mask,
		reason: "ok".into(),
	}
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub fn probe_kvm() -> KvmProbe {
	KvmProbe {
		available: false,
		reason: "KVM backend requires linux x86_64".into(),
		..Default::default()
	}
}

/// Hints Linux transparent huge pages (2 MiB EPT/NPT entries) for a backing buffer.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub fn advise_hugepage(ptr: *mut u8, len: usize) -> bool {
	const HUGE_ALIGN: usize = 0x20_0000;
	if ptr.is_null() || len < HUGE_ALIGN {
		return false;
	}
	let addr = ptr as usize;
	let aligned_start = (addr + HUGE_ALIGN - 1) & !(HUGE_ALIGN - 1);
	let end = match addr.checked_add(len) {
		Some(e) => e,
		None => return false,
	};
	let aligned_end = end & !(HUGE_ALIGN - 1);
	if aligned_end <= aligned_start {
		return false;
	}
	let rc = unsafe {
		abi::madvise(
			aligned_start as *mut std::ffi::c_void,
			aligned_end - aligned_start,
			abi::MADV_HUGEPAGE,
		)
	};
	rc == 0
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub fn advise_hugepage(_ptr: *mut u8, _len: usize) -> bool {
	false
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
extern "C" fn kvm_sigusr1_handler(_sig: i32) {}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn install_kvm_signal_handler() {
	static INIT: std::sync::Once = std::sync::Once::new();
	INIT.call_once(|| {
		let act = abi::SigAction {
			sa_handler: kvm_sigusr1_handler as *const () as usize,
			sa_mask: [0u64; 16],
			sa_flags: 0, // Explicitly no SA_RESTART so KVM_RUN returns EINTR immediately.
			_pad: 0,
			sa_restorer: 0,
		};
		unsafe {
			let _ = abi::sigaction(abi::SIGUSR1, &act, std::ptr::null_mut());
		}
	});
}

/// Lock-free thread-safe handle to trigger `kvm_run.immediate_exit` from a timer thread or input path.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[derive(Clone)]
pub struct KvmImmediateExit {
	addr: std::sync::Arc<std::sync::atomic::AtomicUsize>,
	vcpu_tid: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl KvmImmediateExit {
	fn new(run_ptr: *mut u8) -> Self {
		let addr = unsafe { run_ptr.add(abi::KVM_RUN_IMMEDIATE_EXIT_OFFSET) as usize };
		Self {
			addr: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(addr)),
			vcpu_tid: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
		}
	}

	#[inline]
	pub fn attach_current_thread(&self) {
		self.vcpu_tid.store(unsafe { abi::pthread_self() }, std::sync::atomic::Ordering::Release);
	}

	#[inline]
	pub fn detach_thread(&self) {
		self.vcpu_tid.store(0, std::sync::atomic::Ordering::Release);
	}

	#[inline]
	pub fn request(&self) {
		let addr = self.addr.load(std::sync::atomic::Ordering::Acquire);
		if addr != 0 {
			unsafe { (addr as *mut u8).write_volatile(1) };
		}
		let tid = self.vcpu_tid.load(std::sync::atomic::Ordering::Acquire);
		if tid != 0 {
			unsafe {
				let _ = abi::pthread_kill(tid, abi::SIGUSR1);
			}
		}
	}

	#[inline]
	pub fn clear(&self) {
		let addr = self.addr.load(std::sync::atomic::Ordering::Acquire);
		if addr != 0 {
			unsafe { (addr as *mut u8).write_volatile(0) };
		}
	}

	fn detach(&self) {
		self.addr.store(0, std::sync::atomic::Ordering::Release);
		self.vcpu_tid.store(0, std::sync::atomic::Ordering::Release);
	}
}

/// Active KVM VM + single vCPU executing guest x86 code directly on silicon.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub struct KvmSession {
	kvm_fd: i32,
	vm_fd: i32,
	vcpu_fd: i32,
	run_ptr: *mut u8,
	run_size: usize,
	coalesced_ring_ptr: *mut u8,
	has_irqchip: bool,
	has_pit2: bool,
	has_pit_state2: bool,
	has_mp_state: bool,
	has_vcpu_events: bool,
	has_adjust_clock: bool,
	has_xsave: bool,
	has_xcrs: bool,
	has_sync_regs: bool,
	has_hyperv: bool,
	has_hyperv_time: bool,
	has_hyperv_vapic: bool,
	has_hyperv_spin: bool,
	has_hyperv_vp_index: bool,
	has_hyperv_cpuid: bool,
	disabled_exits: u64,
	tsc_khz: u32,
	immediate_exit: KvmImmediateExit,
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
unsafe impl Send for KvmSession {}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl KvmSession {
	/// Opens `/dev/kvm`, creates a VM, and creates vCPU 0 with its shared `kvm_run` page.
	pub fn new() -> Result<Self, String> {
		install_kvm_signal_handler();
		let kvm_fd = unsafe { abi::open(c"/dev/kvm".as_ptr(), abi::O_RDWR | abi::O_CLOEXEC) };
		if kvm_fd < 0 {
			return Err(format!("open(/dev/kvm) failed: {}", std::io::Error::last_os_error()));
		}
		let api = unsafe { abi::ioctl(kvm_fd, abi::KVM_GET_API_VERSION, 0u64) };
		if api != abi::KVM_API_VERSION {
			unsafe {
				let _ = abi::close(kvm_fd);
			}
			return Err(format!("KVM API version mismatch: got {api}, expected {}", abi::KVM_API_VERSION));
		}
		let run_size = unsafe { abi::ioctl(kvm_fd, abi::KVM_GET_VCPU_MMAP_SIZE, 0u64) };
		if run_size <= 0 {
			unsafe {
				let _ = abi::close(kvm_fd);
			}
			return Err("KVM_GET_VCPU_MMAP_SIZE failed".into());
		}
		let vm_fd = unsafe { abi::ioctl(kvm_fd, abi::KVM_CREATE_VM, 0u64) };
		if vm_fd < 0 {
			let err = std::io::Error::last_os_error();
			unsafe {
				let _ = abi::close(kvm_fd);
			}
			return Err(format!("KVM_CREATE_VM failed: {err}"));
		}
		// Intel VMX requires TSS/identity-map addresses before creating an in-kernel irqchip.
		unsafe {
			let _ = abi::ioctl(vm_fd, abi::KVM_SET_TSS_ADDR, abi::KVM_DEFAULT_TSS_ADDR);
			let id_addr = abi::KVM_DEFAULT_IDENTITY_MAP_ADDR;
			let _ = abi::ioctl(vm_fd, abi::KVM_SET_IDENTITY_MAP_ADDR, &id_addr);
		}
		// Disable non-essential VM exits (PAUSE, MWAIT, C-state) when the host kernel supports it.
		// Keep HLT exits enabled so idle wakeups stay safe.
		let mut disabled_exits = 0u64;
		let supported_disable =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_X86_DISABLE_EXITS) };
		if supported_disable > 0 {
			let mask = (supported_disable as u64)
				& (abi::KVM_X86_DISABLE_EXITS_PAUSE
					| abi::KVM_X86_DISABLE_EXITS_MWAIT
					| abi::KVM_X86_DISABLE_EXITS_CSTATE);
			if mask != 0 {
				let cap = abi::KvmEnableCap {
					cap: abi::KVM_CAP_X86_DISABLE_EXITS as u32,
					flags: 0,
					args: [mask, 0, 0, 0],
					pad: [0; 64],
				};
				if unsafe { abi::ioctl(vm_fd, abi::KVM_ENABLE_CAP, &cap) } == 0 {
					disabled_exits = mask;
				}
			}
		}
		let has_irqchip = unsafe { abi::ioctl(vm_fd, abi::KVM_CREATE_IRQCHIP, 0u64) } == 0;
		let has_pit2 = if has_irqchip {
			let pit_cfg = abi::KvmPitConfig {
				flags: abi::KVM_PIT_SPEAKER_DUMMY,
				pad: [0; 15],
			};
			unsafe { abi::ioctl(vm_fd, abi::KVM_CREATE_PIT2, &pit_cfg) == 0 }
		} else {
			false
		};
		let has_pit_state2 = has_pit2
			&& unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_PIT_STATE2) } > 0;
		let has_mp_state =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_MP_STATE) } > 0;
		let has_vcpu_events =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_VCPU_EVENTS) } > 0;
		let has_adjust_clock =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_ADJUST_CLOCK) } > 0;
		let has_xsave =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_XSAVE) } > 0;
		let has_xcrs =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_XCRS) } > 0;
		let has_sync_regs =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_SYNC_REGS) } > 0;
		let has_hyperv =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV) } > 0;
		let has_hyperv_time =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_TIME) } > 0;
		let has_hyperv_vapic =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_VAPIC) } > 0;
		let has_hyperv_spin =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_SPIN) } > 0;
		let has_hyperv_vp_index =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_VP_INDEX) } > 0;
		let has_hyperv_cpuid =
			unsafe { abi::ioctl(kvm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HYPERV_CPUID) } > 0;
		let vcpu_fd = unsafe { abi::ioctl(vm_fd, abi::KVM_CREATE_VCPU, 0u64) };
		if vcpu_fd < 0 {
			let err = std::io::Error::last_os_error();
			unsafe {
				let _ = abi::close(vm_fd);
				let _ = abi::close(kvm_fd);
			}
			return Err(format!("KVM_CREATE_VCPU failed: {err}"));
		}
		let tsc_rc = unsafe { abi::ioctl(vcpu_fd, abi::KVM_GET_TSC_KHZ, 0u64) };
		let tsc_khz = if tsc_rc > 0 { tsc_rc as u32 } else { 0 };
		let run_ptr = unsafe {
			abi::mmap(
				std::ptr::null_mut(),
				run_size as usize,
				abi::PROT_READ | abi::PROT_WRITE,
				abi::MAP_SHARED,
				vcpu_fd,
				0,
			)
		};
		if run_ptr == abi::MAP_FAILED || run_ptr.is_null() {
			let err = std::io::Error::last_os_error();
			unsafe {
				let _ = abi::close(vcpu_fd);
				let _ = abi::close(vm_fd);
				let _ = abi::close(kvm_fd);
			}
			return Err(format!("mmap(kvm_run) failed: {err}"));
		}
		let run_ptr = run_ptr.cast::<u8>();
		let has_coalesced_mmio = unsafe {
			abi::ioctl(vm_fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_COALESCED_MMIO)
		} > 0;
		let coalesced_ring_ptr = if has_coalesced_mmio {
			let p = unsafe {
				abi::mmap(
					std::ptr::null_mut(),
					4096,
					abi::PROT_READ | abi::PROT_WRITE,
					abi::MAP_SHARED,
					vcpu_fd,
					(abi::KVM_COALESCED_MMIO_PAGE_OFFSET * 4096) as i64,
				)
			};
			if p == abi::MAP_FAILED || p.is_null() {
				std::ptr::null_mut()
			} else {
				p.cast::<u8>()
			}
		} else {
			std::ptr::null_mut()
		};
		let immediate_exit = KvmImmediateExit::new(run_ptr);
		Ok(Self {
			kvm_fd,
			vm_fd,
			vcpu_fd,
			run_ptr,
			run_size: run_size as usize,
			coalesced_ring_ptr,
			has_irqchip,
			has_pit2,
			has_pit_state2,
			has_mp_state,
			has_vcpu_events,
			has_adjust_clock,
			has_xsave,
			has_xcrs,
			has_sync_regs,
			has_hyperv,
			has_hyperv_time,
			has_hyperv_vapic,
			has_hyperv_spin,
			has_hyperv_vp_index,
			has_hyperv_cpuid,
			disabled_exits,
			tsc_khz,
			immediate_exit,
		})
	}

	#[inline]
	pub fn has_coalesced_mmio(&self) -> bool {
		!self.coalesced_ring_ptr.is_null()
	}

	/// Registers a guest physical MMIO range so writes coalesce in the per-vCPU ring page.
	pub fn register_coalesced_mmio(&self, addr: u64, size: u32) -> Result<(), String> {
		if self.coalesced_ring_ptr.is_null() {
			return Err("coalesced MMIO ring unavailable".to_string());
		}
		let zone = abi::KvmCoalescedMmioZone { addr, size, pio: 0 };
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_REGISTER_COALESCED_MMIO, &zone) };
		if rc < 0 {
			return Err(format!(
				"KVM_REGISTER_COALESCED_MMIO(0x{addr:x}, 0x{size:x}) failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
	}

	/// Registers an eventfd to be signaled by KVM on a guest PIO or MMIO write (`KVM_IOEVENTFD`).
	pub fn register_ioeventfd(
		&self,
		addr: u64,
		len: u32,
		fd: i32,
		flags: u32,
		datamatch: u64,
	) -> Result<(), String> {
		let req = abi::KvmIoeventfd {
			datamatch,
			addr,
			len,
			fd,
			flags,
			pad: [0; 36],
		};
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_IOEVENTFD, &req) };
		if rc < 0 {
			return Err(format!(
				"KVM_IOEVENTFD(addr=0x{addr:x}, len={len}, fd={fd}, flags={flags:#x}) failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
	}

	/// Registers an eventfd to assert a GSI on the in-kernel irqchip (`KVM_IRQFD`).
	pub fn register_irqfd(
		&self,
		fd: u32,
		gsi: u32,
		flags: u32,
		resamplefd: u32,
	) -> Result<(), String> {
		let req = abi::KvmIrqfd {
			fd,
			gsi,
			flags,
			resamplefd,
			pad: [0; 16],
		};
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_IRQFD, &req) };
		if rc < 0 {
			return Err(format!(
				"KVM_IRQFD(fd={fd}, gsi={gsi}, flags={flags:#x}) failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
	}

	/// Drains any pending coalesced MMIO writes in FIFO order via `f(phys_addr, data)`.
	#[inline]
	pub fn drain_coalesced_mmio<F: FnMut(u64, &[u8])>(&mut self, mut f: F) -> usize {
		if self.coalesced_ring_ptr.is_null() {
			return 0;
		}
		const MAX_ENTRIES: u32 = ((4096 - 8) / 24) as u32;
		unsafe {
			let first_ptr = self.coalesced_ring_ptr.cast::<u32>();
			let last_ptr = self.coalesced_ring_ptr.add(4).cast::<u32>();
			let mut first = std::ptr::read_volatile(first_ptr);
			let last = std::ptr::read_volatile(last_ptr);
			if first == last {
				return 0;
			}
			std::sync::atomic::fence(std::sync::atomic::Ordering::Acquire);
			let entries_base = self.coalesced_ring_ptr.add(8).cast::<abi::KvmCoalescedMmioEntry>();
			let mut drained = 0usize;
			while first != last && drained < MAX_ENTRIES as usize {
				let idx = (first % MAX_ENTRIES) as usize;
				let entry = std::ptr::read_volatile(entries_base.add(idx));
				let len = (entry.len as usize).min(8);
				if entry.pio == 0 && len > 0 {
					f(entry.phys_addr, &entry.data[..len]);
				}
				first = (first + 1) % MAX_ENTRIES;
				drained += 1;
			}
			std::sync::atomic::fence(std::sync::atomic::Ordering::Release);
			std::ptr::write_volatile(first_ptr, first);
			drained
		}
	}

	#[inline]
	pub fn has_irqchip(&self) -> bool {
		self.has_irqchip
	}

	#[inline]
	pub fn has_pit2(&self) -> bool {
		self.has_pit2
	}

	#[inline]
	pub fn has_pit_state2(&self) -> bool {
		self.has_pit_state2
	}

	#[inline]
	pub fn has_mp_state(&self) -> bool {
		self.has_mp_state
	}

	#[inline]
	pub fn has_vcpu_events(&self) -> bool {
		self.has_vcpu_events
	}

	#[inline]
	pub fn has_adjust_clock(&self) -> bool {
		self.has_adjust_clock
	}

	#[inline]
	pub fn has_xsave(&self) -> bool {
		self.has_xsave
	}

	#[inline]
	pub fn has_xcrs(&self) -> bool {
		self.has_xcrs
	}

	#[inline]
	pub fn has_sync_regs(&self) -> bool {
		self.has_sync_regs
			&& self.run_size >= abi::KVM_RUN_SYNC_SREGS_OFFSET + std::mem::size_of::<abi::KvmSregs>()
	}

	#[inline]
	pub fn has_hyperv(&self) -> bool {
		self.has_hyperv
	}

	#[inline]
	pub fn has_hyperv_time(&self) -> bool {
		self.has_hyperv_time
	}

	#[inline]
	pub fn has_hyperv_vapic(&self) -> bool {
		self.has_hyperv_vapic
	}

	#[inline]
	pub fn has_hyperv_spin(&self) -> bool {
		self.has_hyperv_spin
	}

	#[inline]
	pub fn has_hyperv_vp_index(&self) -> bool {
		self.has_hyperv_vp_index
	}

	#[inline]
	pub fn has_hyperv_cpuid(&self) -> bool {
		self.has_hyperv_cpuid
	}

	#[inline]
	pub fn disabled_exits(&self) -> u64 {
		self.disabled_exits
	}

	#[inline]
	pub fn tsc_khz(&self) -> u32 {
		self.tsc_khz
	}

	#[inline]
	pub fn set_sync_valid_regs(&mut self, mask: u64) {
		if !self.has_sync_regs() {
			return;
		}
		unsafe {
			self.run_ptr
				.add(abi::KVM_RUN_KVM_VALID_REGS_OFFSET)
				.cast::<u64>()
				.write_volatile(mask);
		}
	}

	#[inline]
	pub fn read_sync_regs(&self) -> abi::KvmRegs {
		unsafe {
			self.run_ptr
				.add(abi::KVM_RUN_SYNC_REGS_OFFSET)
				.cast::<abi::KvmRegs>()
				.read_volatile()
		}
	}

	#[inline]
	pub fn read_sync_sregs(&self) -> abi::KvmSregs {
		unsafe {
			self.run_ptr
				.add(abi::KVM_RUN_SYNC_SREGS_OFFSET)
				.cast::<abi::KvmSregs>()
				.read_volatile()
		}
	}

	#[inline]
	pub fn immediate_exit_handle(&self) -> KvmImmediateExit {
		self.immediate_exit.clone()
	}

	#[inline]
	pub fn clear_immediate_exit(&self) {
		self.immediate_exit.clear();
	}

	#[inline]
	pub fn ready_for_interrupt_injection(&self) -> bool {
		unsafe { self.run_ptr.add(abi::KVM_RUN_READY_FOR_IRQ_OFFSET).read_volatile() != 0 }
	}

	#[inline]
	pub fn guest_if_flag(&self) -> bool {
		unsafe { self.run_ptr.add(abi::KVM_RUN_IF_FLAG_OFFSET).read_volatile() != 0 }
	}

	/// Drives an IRQ line on the in-kernel PIC/IOAPIC created by `KVM_CREATE_IRQCHIP`.
	pub fn irq_line(&self, irq: u32, level: u32) -> Result<(), String> {
		let req = abi::KvmIrqLevel { irq, level };
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_IRQ_LINE, &req) };
		if rc < 0 {
			return Err(format!("KVM_IRQ_LINE(irq={irq}, level={level}) failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Queues an external interrupt vector directly on vCPU 0 (`KVM_INTERRUPT`).
	pub fn interrupt(&self, vector: u32) -> Result<(), String> {
		let req = abi::KvmInterrupt { irq: vector };
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_INTERRUPT, &req) };
		if rc < 0 {
			return Err(format!("KVM_INTERRUPT(vec=0x{vector:x}) failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Queries supported CPUID entries from `/dev/kvm` (`KVM_GET_SUPPORTED_CPUID`).
	pub fn get_supported_cpuid(&self) -> Result<Vec<abi::KvmCpuidEntry2>, String> {
		let hdr_sz = std::mem::size_of::<abi::KvmCpuid2Header>();
		let ent_sz = std::mem::size_of::<abi::KvmCpuidEntry2>();
		let cap = abi::KVM_MAX_CPUID_ENTRIES;
		let mut buf = vec![0u8; hdr_sz + cap * ent_sz];
		let hdr = abi::KvmCpuid2Header { nent: cap as u32, padding: 0 };
		unsafe {
			buf.as_mut_ptr().cast::<abi::KvmCpuid2Header>().write(hdr);
		}
		let rc = unsafe { abi::ioctl(self.kvm_fd, abi::KVM_GET_SUPPORTED_CPUID, buf.as_mut_ptr()) };
		if rc < 0 {
			return Err(format!("KVM_GET_SUPPORTED_CPUID failed: {}", std::io::Error::last_os_error()));
		}
		let out_hdr = unsafe { buf.as_ptr().cast::<abi::KvmCpuid2Header>().read() };
		let n = (out_hdr.nent as usize).min(cap);
		let mut out = Vec::with_capacity(n);
		for i in 0..n {
			let entry = unsafe { buf.as_ptr().add(hdr_sz + i * ent_sz).cast::<abi::KvmCpuidEntry2>().read() };
			out.push(entry);
		}
		Ok(out)
	}

	/// Configures vCPU 0 CPUID leaves (`KVM_SET_CPUID2`).
	pub fn set_cpuid2(&mut self, entries: &[abi::KvmCpuidEntry2]) -> Result<(), String> {
		let hdr_sz = std::mem::size_of::<abi::KvmCpuid2Header>();
		let ent_sz = std::mem::size_of::<abi::KvmCpuidEntry2>();
		let mut buf = vec![0u8; hdr_sz + entries.len() * ent_sz];
		let hdr = abi::KvmCpuid2Header { nent: entries.len() as u32, padding: 0 };
		unsafe {
			buf.as_mut_ptr().cast::<abi::KvmCpuid2Header>().write(hdr);
			for (i, e) in entries.iter().enumerate() {
				buf.as_mut_ptr().add(hdr_sz + i * ent_sz).cast::<abi::KvmCpuidEntry2>().write(*e);
			}
		}
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_CPUID2, buf.as_ptr()) };
		if rc < 0 {
			return Err(format!("KVM_SET_CPUID2(nent={}) failed: {}", entries.len(), std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Reads the requested MSRs from vCPU 0 (`KVM_GET_MSRS`).
	pub fn get_msrs(&self, indices: &[u32]) -> Result<Vec<abi::KvmMsrEntry>, String> {
		let hdr_sz = std::mem::size_of::<abi::KvmMsrsHeader>();
		let ent_sz = std::mem::size_of::<abi::KvmMsrEntry>();
		let mut buf = vec![0u8; hdr_sz + indices.len() * ent_sz];
		let hdr = abi::KvmMsrsHeader { nmsrs: indices.len() as u32, pad: 0 };
		unsafe {
			buf.as_mut_ptr().cast::<abi::KvmMsrsHeader>().write(hdr);
			for (i, &idx) in indices.iter().enumerate() {
				let entry = abi::KvmMsrEntry { index: idx, reserved: 0, data: 0 };
				buf.as_mut_ptr().add(hdr_sz + i * ent_sz).cast::<abi::KvmMsrEntry>().write(entry);
			}
		}
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_MSRS, buf.as_mut_ptr()) };
		if rc < 0 {
			return Err(format!("KVM_GET_MSRS failed: {}", std::io::Error::last_os_error()));
		}
		let count = (rc as usize).min(indices.len());
		let mut out = Vec::with_capacity(count);
		for i in 0..count {
			let entry = unsafe { buf.as_ptr().add(hdr_sz + i * ent_sz).cast::<abi::KvmMsrEntry>().read() };
			out.push(entry);
		}
		Ok(out)
	}

	/// Writes MSR entries to vCPU 0 (`KVM_SET_MSRS`).
	pub fn set_msrs(&mut self, entries: &[abi::KvmMsrEntry]) -> Result<(), String> {
		let hdr_sz = std::mem::size_of::<abi::KvmMsrsHeader>();
		let ent_sz = std::mem::size_of::<abi::KvmMsrEntry>();
		let mut buf = vec![0u8; hdr_sz + entries.len() * ent_sz];
		let hdr = abi::KvmMsrsHeader { nmsrs: entries.len() as u32, pad: 0 };
		unsafe {
			buf.as_mut_ptr().cast::<abi::KvmMsrsHeader>().write(hdr);
			for (i, e) in entries.iter().enumerate() {
				buf.as_mut_ptr().add(hdr_sz + i * ent_sz).cast::<abi::KvmMsrEntry>().write(*e);
			}
		}
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_MSRS, buf.as_ptr()) };
		if rc < 0 {
			return Err(format!("KVM_SET_MSRS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_fpu(&self) -> Result<abi::KvmFpu, String> {
		let mut fpu = abi::KvmFpu::default();
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_FPU, &mut fpu) };
		if rc < 0 {
			return Err(format!("KVM_GET_FPU failed: {}", std::io::Error::last_os_error()));
		}
		Ok(fpu)
	}

	pub fn set_fpu(&mut self, fpu: &abi::KvmFpu) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_FPU, fpu) };
		if rc < 0 {
			return Err(format!("KVM_SET_FPU failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_irqchip(&self, chip_id: u32) -> Result<abi::KvmIrqchip, String> {
		let mut ic = abi::KvmIrqchip { chip_id, ..Default::default() };
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_GET_IRQCHIP, &mut ic) };
		if rc < 0 {
			return Err(format!("KVM_GET_IRQCHIP({chip_id}) failed: {}", std::io::Error::last_os_error()));
		}
		Ok(ic)
	}

	pub fn set_irqchip(&mut self, ic: &abi::KvmIrqchip) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_SET_IRQCHIP, ic) };
		if rc < 0 {
			return Err(format!("KVM_SET_IRQCHIP({}) failed: {}", ic.chip_id, std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_lapic(&self) -> Result<abi::KvmLapicState, String> {
		let mut lapic = abi::KvmLapicState::default();
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_LAPIC, &mut lapic) };
		if rc < 0 {
			return Err(format!("KVM_GET_LAPIC failed: {}", std::io::Error::last_os_error()));
		}
		Ok(lapic)
	}

	pub fn set_lapic(&mut self, lapic: &abi::KvmLapicState) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_LAPIC, lapic) };
		if rc < 0 {
			return Err(format!("KVM_SET_LAPIC failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_pit2(&self) -> Result<abi::KvmPitState2, String> {
		let mut pit = abi::KvmPitState2::default();
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_GET_PIT2, &mut pit) };
		if rc < 0 {
			return Err(format!("KVM_GET_PIT2 failed: {}", std::io::Error::last_os_error()));
		}
		Ok(pit)
	}

	pub fn set_pit2(&mut self, pit: &abi::KvmPitState2) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_SET_PIT2, pit) };
		if rc < 0 {
			return Err(format!("KVM_SET_PIT2 failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn set_mp_state(&mut self, mp_state: u32) -> Result<(), String> {
		let req = abi::KvmMpState { mp_state };
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_MP_STATE, &req) };
		if rc < 0 {
			return Err(format!("KVM_SET_MP_STATE({mp_state}) failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Arms up to four zero-patch DR0..DR3 hardware execute breakpoints, or clears guest debug
	/// when `addrs` is empty.
	pub fn set_hw_exec_breakpoints(&self, addrs: &[u64]) -> Result<(), String> {
		let dbg = if addrs.is_empty() {
			abi::KvmGuestDebug::default()
		} else {
			if addrs.len() > 4 {
				return Err(format!("too many hardware breakpoints: {} (max 4)", addrs.len()));
			}
			let mut debugreg = [0u64; 8];
			let mut dr7 = 0x400u64;
			for (i, &pc) in addrs.iter().enumerate() {
				debugreg[i] = pc;
				dr7 |= 1u64 << (i * 2);
			}
			debugreg[7] = dr7;
			abi::KvmGuestDebug {
				control: abi::KVM_GUESTDBG_ENABLE | abi::KVM_GUESTDBG_USE_HW_BP,
				pad: 0,
				arch: abi::KvmGuestDebugArch { debugreg },
			}
		};
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_GUEST_DEBUG, &dbg) };
		if rc < 0 {
			return Err(format!("KVM_SET_GUEST_DEBUG failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Arms a zero-patch DR0 hardware execute breakpoint (`DR7 = 0x401`) or clears guest debug.
	pub fn set_hw_exec_breakpoint(&self, addr: Option<u64>) -> Result<(), String> {
		match addr {
			Some(pc) => self.set_hw_exec_breakpoints(&[pc]),
			None => self.set_hw_exec_breakpoints(&[]),
		}
	}

	pub fn set_vcpu_events(&mut self, events: &abi::KvmVcpuEvents) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_VCPU_EVENTS, events) };
		if rc < 0 {
			return Err(format!("KVM_SET_VCPU_EVENTS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn set_clock(&mut self, clock: &abi::KvmClockData) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_SET_CLOCK, clock) };
		if rc < 0 {
			return Err(format!("KVM_SET_CLOCK failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_xsave(&self) -> Result<abi::KvmXsave, String> {
		let mut xs = abi::KvmXsave::default();
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_XSAVE, &mut xs) };
		if rc < 0 {
			return Err(format!("KVM_GET_XSAVE failed: {}", std::io::Error::last_os_error()));
		}
		Ok(xs)
	}

	pub fn set_xsave(&mut self, xs: &abi::KvmXsave) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_XSAVE, xs) };
		if rc < 0 {
			return Err(format!("KVM_SET_XSAVE failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_xcrs(&self) -> Result<abi::KvmXcrs, String> {
		let mut xcrs = abi::KvmXcrs::default();
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_XCRS, &mut xcrs) };
		if rc < 0 {
			return Err(format!("KVM_GET_XCRS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(xcrs)
	}

	pub fn set_xcrs(&mut self, xcrs: &abi::KvmXcrs) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_XCRS, xcrs) };
		if rc < 0 {
			return Err(format!("KVM_SET_XCRS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Removes a previously mapped guest physical memory slot (`memory_size = 0`).
	pub fn unmap_user_memory(&mut self, slot: u32, guest_phys_addr: u64) -> Result<(), String> {
		unsafe { self.map_user_memory(slot, guest_phys_addr, 0, 0) }
	}

	/// Maps a host slice directly into guest physical memory (zero-copy) with explicit flags.
	///
	/// # Safety
	/// `userspace_addr` must remain valid and unfreed for as long as the slot is registered.
	pub unsafe fn map_user_memory_with_flags(
		&mut self,
		slot: u32,
		guest_phys_addr: u64,
		memory_size: u64,
		userspace_addr: u64,
		flags: u32,
	) -> Result<(), String> {
		let region = abi::KvmUserspaceMemoryRegion {
			slot,
			flags,
			guest_phys_addr,
			memory_size,
			userspace_addr,
		};
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_SET_USER_MEMORY_REGION, &region) };
		if rc < 0 {
			return Err(format!(
				"KVM_SET_USER_MEMORY_REGION(slot={slot}, pa=0x{guest_phys_addr:x}, len=0x{memory_size:x}, flags={flags:#x}) failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
	}

	/// Fetches and clears the dirty-page bitmap for a memslot mapped with `KVM_MEM_LOG_DIRTY_PAGES`.
	pub fn get_dirty_log(&self, slot: u32, bitmap: &mut [u8]) -> Result<(), String> {
		#[repr(C)]
		struct KvmDirtyLog {
			slot: u32,
			padding1: u32,
			dirty_bitmap: u64,
		}
		let log = KvmDirtyLog {
			slot,
			padding1: 0,
			dirty_bitmap: bitmap.as_mut_ptr() as u64,
		};
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_GET_DIRTY_LOG, &log) };
		if rc < 0 {
			return Err(format!("KVM_GET_DIRTY_LOG(slot={slot}) failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Maps a host slice directly into guest physical memory (zero-copy).
	///
	/// # Safety
	/// `userspace_addr` must remain valid and unfreed for as long as the slot is registered.
	pub unsafe fn map_user_memory(
		&mut self,
		slot: u32,
		guest_phys_addr: u64,
		memory_size: u64,
		userspace_addr: u64,
	) -> Result<(), String> {
		unsafe { self.map_user_memory_with_flags(slot, guest_phys_addr, memory_size, userspace_addr, 0) }
	}

	pub fn get_regs(&self) -> Result<abi::KvmRegs, String> {
		let mut regs = abi::KvmRegs::default();
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_REGS, &mut regs) };
		if rc < 0 {
			return Err(format!("KVM_GET_REGS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(regs)
	}

	pub fn set_regs(&mut self, regs: &abi::KvmRegs) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_REGS, regs) };
		if rc < 0 {
			return Err(format!("KVM_SET_REGS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	pub fn get_sregs(&self) -> Result<abi::KvmSregs, String> {
		let mut sregs = abi::KvmSregs::default();
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_GET_SREGS, &mut sregs) };
		if rc < 0 {
			return Err(format!("KVM_GET_SREGS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(sregs)
	}

	pub fn set_sregs(&mut self, sregs: &abi::KvmSregs) -> Result<(), String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_SET_SREGS, sregs) };
		if rc < 0 {
			return Err(format!("KVM_SET_SREGS failed: {}", std::io::Error::last_os_error()));
		}
		Ok(())
	}

	/// Runs vCPU 0 directly on host silicon until the next VM exit.
	pub fn run_once(&mut self) -> Result<KvmExit, String> {
		let rc = unsafe { abi::ioctl(self.vcpu_fd, abi::KVM_RUN, 0u64) };
		if rc < 0 {
			let err = std::io::Error::last_os_error();
			if err.raw_os_error() == Some(abi::EINTR) {
				self.immediate_exit.clear();
				return Ok(KvmExit::Interrupted);
			}
			return Err(format!("KVM_RUN failed: {err}"));
		}
		let exit_reason = unsafe {
			self.run_ptr
				.add(abi::KVM_RUN_EXIT_REASON_OFFSET)
				.cast::<u32>()
				.read_volatile()
		};
		match exit_reason {
			abi::KVM_EXIT_IO => {
				let io = unsafe {
					self.run_ptr
						.add(abi::KVM_RUN_PAYLOAD_OFFSET)
						.cast::<abi::KvmRunIo>()
						.read_volatile()
				};
				if io.direction == abi::KVM_EXIT_IO_IN {
					Ok(KvmExit::IoIn {
						port: io.port,
						size: io.size,
						count: io.count,
						data_offset: io.data_offset,
					})
				} else {
					Ok(KvmExit::IoOut {
						port: io.port,
						size: io.size,
						count: io.count,
						data_offset: io.data_offset,
					})
				}
			}
			abi::KVM_EXIT_MMIO => {
				let mmio = unsafe {
					self.run_ptr
						.add(abi::KVM_RUN_PAYLOAD_OFFSET)
						.cast::<abi::KvmRunMmio>()
						.read_volatile()
				};
				if mmio.is_write != 0 {
					Ok(KvmExit::MmioWrite {
						phys_addr: mmio.phys_addr,
						len: mmio.len,
						data: mmio.data,
					})
				} else {
					Ok(KvmExit::MmioRead {
						phys_addr: mmio.phys_addr,
						len: mmio.len,
					})
				}
			}
			abi::KVM_EXIT_DEBUG => {
				let dbg = unsafe {
					self.run_ptr
						.add(abi::KVM_RUN_PAYLOAD_OFFSET)
						.cast::<abi::KvmDebugExitArch>()
						.read_volatile()
				};
				Ok(KvmExit::Debug {
					exception: dbg.exception,
					pc: dbg.pc,
					dr6: dbg.dr6,
					dr7: dbg.dr7,
				})
			}
			abi::KVM_EXIT_HLT => Ok(KvmExit::Hlt),
			abi::KVM_EXIT_SHUTDOWN => Ok(KvmExit::Shutdown),
			abi::KVM_EXIT_FAIL_ENTRY => {
				let fe = unsafe {
					self.run_ptr
						.add(abi::KVM_RUN_PAYLOAD_OFFSET)
						.cast::<abi::KvmRunFailEntry>()
						.read_volatile()
				};
				Ok(KvmExit::FailEntry {
					hardware_entry_failure_reason: fe.hardware_entry_failure_reason,
					cpu: fe.cpu,
				})
			}
			abi::KVM_EXIT_INTERNAL_ERROR => {
				let ie = unsafe {
					self.run_ptr
						.add(abi::KVM_RUN_PAYLOAD_OFFSET)
						.cast::<abi::KvmRunInternalError>()
						.read_volatile()
				};
				Ok(KvmExit::InternalError {
					suberror: ie.suberror,
					ndata: ie.ndata,
					data: ie.data,
				})
			}
			other => Ok(KvmExit::Other(other)),
		}
	}

	/// Immutable zero-copy slice view into the shared `kvm_run` I/O payload buffer.
	#[inline]
	pub fn run_io_data(&self, data_offset: u64, byte_len: usize) -> Option<&[u8]> {
		let off = usize::try_from(data_offset).ok()?;
		let end = off.checked_add(byte_len)?;
		if end > self.run_size {
			return None;
		}
		Some(unsafe { std::slice::from_raw_parts(self.run_ptr.add(off), byte_len) })
	}

	/// Raw slice view into the shared `kvm_run` I/O payload buffer for reading/writing port data.
	#[inline]
	pub fn run_io_data_mut(&mut self, data_offset: u64, byte_len: usize) -> Option<&mut [u8]> {
		let off = usize::try_from(data_offset).ok()?;
		let end = off.checked_add(byte_len)?;
		if end > self.run_size {
			return None;
		}
		Some(unsafe { std::slice::from_raw_parts_mut(self.run_ptr.add(off), byte_len) })
	}

	/// Writes return data into the `kvm_run.mmio.data` field after handling an MMIO read exit.
	#[inline]
	pub fn complete_mmio_read(&mut self, data: &[u8]) {
		let take = data.len().min(8);
		unsafe {
			let dst = self
				.run_ptr
				.add(abi::KVM_RUN_PAYLOAD_OFFSET + 8) // offsetof(kvm_run_mmio, data)
				as *mut u8;
			std::ptr::copy_nonoverlapping(data.as_ptr(), dst, take);
		}
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl Drop for KvmSession {
	fn drop(&mut self) {
		self.immediate_exit.detach();
		unsafe {
			if !self.coalesced_ring_ptr.is_null() {
				let _ = abi::munmap(self.coalesced_ring_ptr.cast::<std::ffi::c_void>(), 4096);
			}
			if !self.run_ptr.is_null() && self.run_size > 0 {
				let _ = abi::munmap(self.run_ptr.cast::<std::ffi::c_void>(), self.run_size);
			}
			let _ = abi::close(self.vcpu_fd);
			let _ = abi::close(self.vm_fd);
			let _ = abi::close(self.kvm_fd);
		}
	}
}

#[cfg(all(test, target_os = "linux", target_arch = "x86_64"))]
mod tests {
	use super::*;

	#[test]
	fn kvm_abi_struct_sizes_match_linux_x86_64_headers() {
		assert_eq!(std::mem::size_of::<abi::KvmUserspaceMemoryRegion>(), 32);
		assert_eq!(std::mem::size_of::<abi::KvmIoeventfd>(), 64);
		assert_eq!(std::mem::size_of::<abi::KvmIrqfd>(), 32);
		assert_eq!(abi::KVM_IOEVENTFD, 0x4040_ae79);
		assert_eq!(abi::KVM_IRQFD, 0x4020_ae76);
		assert_eq!(std::mem::size_of::<abi::KvmCoalescedMmioZone>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmCoalescedMmioEntry>(), 24);
		assert_eq!(std::mem::size_of::<abi::KvmRegs>(), 144);
		assert_eq!(std::mem::size_of::<abi::KvmSegment>(), 24);
		assert_eq!(std::mem::size_of::<abi::KvmDtable>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmRunFailEntry>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmRunInternalError>(), 136);
		assert_eq!(std::mem::size_of::<abi::KvmSregs>(), 312);
		assert_eq!(std::mem::size_of::<abi::KvmIrqLevel>(), 8);
		assert_eq!(std::mem::size_of::<abi::KvmInterrupt>(), 4);
		assert_eq!(std::mem::size_of::<abi::KvmCpuid2Header>(), 8);
		assert_eq!(std::mem::size_of::<abi::KvmCpuidEntry2>(), 40);
		assert_eq!(std::mem::size_of::<abi::KvmMsrsHeader>(), 8);
		assert_eq!(std::mem::size_of::<abi::KvmMsrEntry>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmFpu>(), 416);
		assert_eq!(std::mem::size_of::<abi::KvmRunIo>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmRunMmio>(), 24);
		assert_eq!(std::mem::size_of::<abi::KvmPitConfig>(), 64);
		assert_eq!(std::mem::size_of::<abi::KvmIrqchip>(), 520);
		assert_eq!(std::mem::size_of::<abi::KvmLapicState>(), 1024);
		assert_eq!(std::mem::size_of::<abi::KvmPitState2>(), 112);
		assert_eq!(std::mem::size_of::<abi::KvmMpState>(), 4);
		assert_eq!(std::mem::size_of::<abi::KvmGuestDebugArch>(), 64);
		assert_eq!(std::mem::size_of::<abi::KvmGuestDebug>(), 72);
		assert_eq!(std::mem::size_of::<abi::KvmDebugExitArch>(), 32);
		assert_eq!(std::mem::size_of::<abi::KvmVcpuEvents>(), 64);
		assert_eq!(std::mem::size_of::<abi::KvmClockData>(), 48);
		assert_eq!(std::mem::size_of::<abi::KvmXsave>(), 4096);
		assert_eq!(std::mem::size_of::<abi::PerfEventAttr>(), 136);
		assert_eq!(std::mem::size_of::<abi::KvmEnableCap>(), 104);
		assert_eq!(std::mem::size_of::<abi::SigAction>(), 152);
	}

	#[test]
	fn kvm_immediate_exit_is_lock_free() {
		let mut flag = 0u8;
		let imm = KvmImmediateExit {
			addr: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(&mut flag as *mut u8 as usize)),
			vcpu_tid: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
		};
		imm.request();
		assert_eq!(flag, 1);
		imm.clear();
		assert_eq!(flag, 0);
		imm.detach();
		imm.request();
		assert_eq!(flag, 0);
	}

	#[test]
	fn kvm_probe_does_not_panic() {
		let probe = probe_kvm();
		if probe.available {
			assert_eq!(probe.api_version, abi::KVM_API_VERSION);
			assert!(probe.vcpu_mmap_size >= 4096);
			// Hyper-V spin/cpuid caps are probed cleanly without altering availability.
			let _ = (probe.has_hyperv_spin, probe.has_hyperv_cpuid);
		} else {
			assert!(!probe.reason.is_empty());
		}
	}

	#[test]
	fn kvm_coalesced_mmio_null_ring_is_safe() {
		let mut flag = 0u8;
		let mut session = KvmSession {
			kvm_fd: -1,
			vm_fd: -1,
			vcpu_fd: -1,
			run_ptr: std::ptr::null_mut(),
			run_size: 0,
			coalesced_ring_ptr: std::ptr::null_mut(),
			has_irqchip: false,
			has_pit2: false,
			has_pit_state2: false,
			has_mp_state: false,
			has_vcpu_events: false,
			has_adjust_clock: false,
			has_xsave: false,
			has_xcrs: false,
			has_sync_regs: false,
			has_hyperv: false,
			has_hyperv_time: false,
			has_hyperv_vapic: false,
			has_hyperv_spin: false,
			has_hyperv_vp_index: false,
			has_hyperv_cpuid: false,
			disabled_exits: 0,
			tsc_khz: 0,
			immediate_exit: KvmImmediateExit {
				addr: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(&mut flag as *mut u8 as usize)),
				vcpu_tid: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
			},
		};
		assert!(!session.has_coalesced_mmio());
		assert!(session.register_coalesced_mmio(0xA0000, 0x10000).is_err());
		let mut called = false;
		assert_eq!(session.drain_coalesced_mmio(|_, _| called = true), 0);
		assert!(!called);
	}
}
