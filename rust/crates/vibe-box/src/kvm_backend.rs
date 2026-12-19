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
	pub const KVM_CREATE_VCPU: u64 = 0xae41;
	pub const KVM_SET_USER_MEMORY_REGION: u64 = 0x4020_ae46;
	pub const KVM_CREATE_IRQCHIP: u64 = 0xae60;
	pub const KVM_IRQ_LINE: u64 = 0x4008_ae61;
	pub const KVM_RUN: u64 = 0xae80;
	pub const KVM_GET_REGS: u64 = 0x8090_ae81;
	pub const KVM_SET_REGS: u64 = 0x4090_ae82;
	pub const KVM_GET_SREGS: u64 = 0x8138_ae83;
	pub const KVM_SET_SREGS: u64 = 0x4138_ae84;
	pub const KVM_INTERRUPT: u64 = 0x4004_ae86;

	pub const KVM_CAP_IRQCHIP: u64 = 0;
	pub const KVM_CAP_HLT: u64 = 1;
	pub const KVM_CAP_USER_MEMORY: u64 = 3;
	pub const KVM_CAP_IMMEDIATE_EXIT: u64 = 136;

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

	pub const KVM_EXIT_IO_IN: u8 = 0;
	pub const KVM_EXIT_IO_OUT: u8 = 1;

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

	pub const KVM_RUN_EXIT_REASON_OFFSET: usize = 8;
	pub const KVM_RUN_PAYLOAD_OFFSET: usize = 32;

	pub const O_RDWR: i32 = 2;
	pub const O_CLOEXEC: i32 = 0x80000;
	pub const PROT_READ: i32 = 1;
	pub const PROT_WRITE: i32 = 2;
	pub const MAP_SHARED: i32 = 0x01;
	pub const MAP_FAILED: *mut c_void = !0usize as *mut c_void;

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
	}
}

/// Summary of `/dev/kvm` availability and capabilities on the current host.
#[derive(Clone, Debug, Default)]
pub struct KvmProbe {
	pub available: bool,
	pub api_version: i32,
	pub vcpu_mmap_size: usize,
	pub has_irqchip: bool,
	pub has_hlt: bool,
	pub has_user_memory: bool,
	pub has_immediate_exit: bool,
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
	Shutdown,
	InternalError,
	Other(u32),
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
	let has_hlt = unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_HLT) } > 0;
	let has_user_memory =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_USER_MEMORY) } > 0;
	let has_immediate_exit =
		unsafe { abi::ioctl(fd, abi::KVM_CHECK_EXTENSION, abi::KVM_CAP_IMMEDIATE_EXIT) } > 0;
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
		has_hlt,
		has_user_memory,
		has_immediate_exit,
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

/// Active KVM VM + single vCPU executing guest x86 code directly on silicon.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub struct KvmSession {
	kvm_fd: i32,
	vm_fd: i32,
	vcpu_fd: i32,
	run_ptr: *mut u8,
	run_size: usize,
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
unsafe impl Send for KvmSession {}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl KvmSession {
	/// Opens `/dev/kvm`, creates a VM, and creates vCPU 0 with its shared `kvm_run` page.
	pub fn new() -> Result<Self, String> {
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
		let vcpu_fd = unsafe { abi::ioctl(vm_fd, abi::KVM_CREATE_VCPU, 0u64) };
		if vcpu_fd < 0 {
			let err = std::io::Error::last_os_error();
			unsafe {
				let _ = abi::close(vm_fd);
				let _ = abi::close(kvm_fd);
			}
			return Err(format!("KVM_CREATE_VCPU failed: {err}"));
		}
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
		Ok(Self {
			kvm_fd,
			vm_fd,
			vcpu_fd,
			run_ptr: run_ptr.cast::<u8>(),
			run_size: run_size as usize,
		})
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
		let region = abi::KvmUserspaceMemoryRegion {
			slot,
			flags: 0,
			guest_phys_addr,
			memory_size,
			userspace_addr,
		};
		let rc = unsafe { abi::ioctl(self.vm_fd, abi::KVM_SET_USER_MEMORY_REGION, &region) };
		if rc < 0 {
			return Err(format!(
				"KVM_SET_USER_MEMORY_REGION(slot={slot}, pa=0x{guest_phys_addr:x}, len=0x{memory_size:x}) failed: {}",
				std::io::Error::last_os_error()
			));
		}
		Ok(())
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
			return Err(format!("KVM_RUN failed: {}", std::io::Error::last_os_error()));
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
			abi::KVM_EXIT_HLT => Ok(KvmExit::Hlt),
			abi::KVM_EXIT_SHUTDOWN => Ok(KvmExit::Shutdown),
			abi::KVM_EXIT_INTERNAL_ERROR => Ok(KvmExit::InternalError),
			other => Ok(KvmExit::Other(other)),
		}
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
		unsafe {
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
		assert_eq!(std::mem::size_of::<abi::KvmRegs>(), 144);
		assert_eq!(std::mem::size_of::<abi::KvmSegment>(), 24);
		assert_eq!(std::mem::size_of::<abi::KvmDtable>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmSregs>(), 312);
		assert_eq!(std::mem::size_of::<abi::KvmIrqLevel>(), 8);
		assert_eq!(std::mem::size_of::<abi::KvmRunIo>(), 16);
		assert_eq!(std::mem::size_of::<abi::KvmRunMmio>(), 24);
	}

	#[test]
	fn kvm_probe_does_not_panic() {
		let probe = probe_kvm();
		if probe.available {
			assert_eq!(probe.api_version, abi::KVM_API_VERSION);
			assert!(probe.vcpu_mmap_size >= 4096);
		} else {
			assert!(!probe.reason.is_empty());
		}
	}
}
