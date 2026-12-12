//! Multi-era NT Syscall Number Tables (`NtOsBuild`, `NtSyscall`).
//!
//! Maps 52 core NT Executive system calls across six Windows builds from
//! Windows 2000 SP4 through Windows 11 22H2, with bidirectional lookup,
//! canonical names, and parameter counts.

/// Base service number for the Win32k Shadow SSDT (`KeServiceDescriptorTableShadow`, table 1).
pub const SHADOW_SSDT_BASE: u32 = 0x1000;

/// Bitmask for the 12-bit service index within an SSDT table.
pub const SSDT_INDEX_MASK: u32 = 0x0FFF;

/// Bitmask for the 2-bit service table selector in bits 12..=13 of a service number.
pub const SSDT_TABLE_SHIFT: u32 = 12;
pub const SSDT_TABLE_MASK: u32 = 0x0003;

/// Highest user-mode virtual address on 32-bit x86 NT (`MM_HIGHEST_USER_ADDRESS`).
pub const USER_MODE_LIMIT_X86: u64 = 0x7FFF_0000;

/// Highest user-mode virtual address on 64-bit x64 NT (`MM_HIGHEST_USER_ADDRESS`).
pub const USER_MODE_LIMIT_X64: u64 = 0x0000_7FFF_FFFF_0000;

/// Target Windows NT build / architecture for syscall number translation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum NtOsBuild {
	Win2kSp4,
	WinXpSp3,
	Win7Sp1X86,
	Win7Sp1X64,
	Win10_22H2X64,
	Win11_22H2X64,
}

impl NtOsBuild {
	/// All supported NT builds in chronological order.
	pub const ALL: &'static [NtOsBuild] = &[
		NtOsBuild::Win2kSp4,
		NtOsBuild::WinXpSp3,
		NtOsBuild::Win7Sp1X86,
		NtOsBuild::Win7Sp1X64,
		NtOsBuild::Win10_22H2X64,
		NtOsBuild::Win11_22H2X64,
	];

	/// Human-readable build identifier.
	pub const fn name(self) -> &'static str {
		match self {
			NtOsBuild::Win2kSp4 => "Windows 2000 SP4 (x86)",
			NtOsBuild::WinXpSp3 => "Windows XP SP3 (x86)",
			NtOsBuild::Win7Sp1X86 => "Windows 7 SP1 (x86)",
			NtOsBuild::Win7Sp1X64 => "Windows 7 SP1 (x64)",
			NtOsBuild::Win10_22H2X64 => "Windows 10 22H2 (x64)",
			NtOsBuild::Win11_22H2X64 => "Windows 11 22H2 (x64)",
		}
	}

	/// Returns true for 64-bit x64 builds and false for 32-bit x86 builds.
	pub const fn is_64bit(self) -> bool {
		match self {
			NtOsBuild::Win2kSp4 | NtOsBuild::WinXpSp3 | NtOsBuild::Win7Sp1X86 => false,
			NtOsBuild::Win7Sp1X64 | NtOsBuild::Win10_22H2X64 | NtOsBuild::Win11_22H2X64 => true,
		}
	}

	/// Upper bound of valid user-mode virtual addresses for pointer probing.
	pub const fn user_mode_limit(self) -> u64 {
		if self.is_64bit() {
			USER_MODE_LIMIT_X64
		} else {
			USER_MODE_LIMIT_X86
		}
	}
}

/// Core Windows NT Executive system calls (primary SSDT, table 0).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u16)]
pub enum NtSyscall {
	NtClose,
	NtCreateFile,
	NtOpenFile,
	NtReadFile,
	NtWriteFile,
	NtQueryInformationFile,
	NtSetInformationFile,
	NtDeleteFile,
	NtCreateSection,
	NtMapViewOfSection,
	NtUnmapViewOfSection,
	NtAllocateVirtualMemory,
	NtFreeVirtualMemory,
	NtProtectVirtualMemory,
	NtQueryVirtualMemory,
	NtCreateEvent,
	NtOpenEvent,
	NtSetEvent,
	NtResetEvent,
	NtPulseEvent,
	NtCreateMutant,
	NtReleaseMutant,
	NtCreateSemaphore,
	NtReleaseSemaphore,
	NtCreateTimer,
	NtSetTimer,
	NtCancelTimer,
	NtWaitForSingleObject,
	NtWaitForMultipleObjects,
	NtDelayExecution,
	NtYieldExecution,
	NtOpenKey,
	NtCreateKey,
	NtQueryValueKey,
	NtSetValueKey,
	NtEnumerateKey,
	NtEnumerateValueKey,
	NtDeleteKey,
	NtCreateProcessEx,
	NtTerminateProcess,
	NtCreateThreadEx,
	NtTerminateThread,
	NtCreateJobObject,
	NtAssignProcessToJobObject,
	NtAlpcCreatePort,
	NtAlpcConnectPort,
	NtAlpcSendWaitReceivePort,
	NtQuerySystemInformation,
	NtQueryPerformanceCounter,
	NtCreateTransaction,
	NtCommitTransaction,
	NtRollbackTransaction,
}

impl NtSyscall {
	/// All 52 core NT syscalls in declaration order.
	pub const ALL: &'static [NtSyscall] = &[
		NtSyscall::NtClose,
		NtSyscall::NtCreateFile,
		NtSyscall::NtOpenFile,
		NtSyscall::NtReadFile,
		NtSyscall::NtWriteFile,
		NtSyscall::NtQueryInformationFile,
		NtSyscall::NtSetInformationFile,
		NtSyscall::NtDeleteFile,
		NtSyscall::NtCreateSection,
		NtSyscall::NtMapViewOfSection,
		NtSyscall::NtUnmapViewOfSection,
		NtSyscall::NtAllocateVirtualMemory,
		NtSyscall::NtFreeVirtualMemory,
		NtSyscall::NtProtectVirtualMemory,
		NtSyscall::NtQueryVirtualMemory,
		NtSyscall::NtCreateEvent,
		NtSyscall::NtOpenEvent,
		NtSyscall::NtSetEvent,
		NtSyscall::NtResetEvent,
		NtSyscall::NtPulseEvent,
		NtSyscall::NtCreateMutant,
		NtSyscall::NtReleaseMutant,
		NtSyscall::NtCreateSemaphore,
		NtSyscall::NtReleaseSemaphore,
		NtSyscall::NtCreateTimer,
		NtSyscall::NtSetTimer,
		NtSyscall::NtCancelTimer,
		NtSyscall::NtWaitForSingleObject,
		NtSyscall::NtWaitForMultipleObjects,
		NtSyscall::NtDelayExecution,
		NtSyscall::NtYieldExecution,
		NtSyscall::NtOpenKey,
		NtSyscall::NtCreateKey,
		NtSyscall::NtQueryValueKey,
		NtSyscall::NtSetValueKey,
		NtSyscall::NtEnumerateKey,
		NtSyscall::NtEnumerateValueKey,
		NtSyscall::NtDeleteKey,
		NtSyscall::NtCreateProcessEx,
		NtSyscall::NtTerminateProcess,
		NtSyscall::NtCreateThreadEx,
		NtSyscall::NtTerminateThread,
		NtSyscall::NtCreateJobObject,
		NtSyscall::NtAssignProcessToJobObject,
		NtSyscall::NtAlpcCreatePort,
		NtSyscall::NtAlpcConnectPort,
		NtSyscall::NtAlpcSendWaitReceivePort,
		NtSyscall::NtQuerySystemInformation,
		NtSyscall::NtQueryPerformanceCounter,
		NtSyscall::NtCreateTransaction,
		NtSyscall::NtCommitTransaction,
		NtSyscall::NtRollbackTransaction,
	];

	/// Canonical `ntdll.dll` / `ntoskrnl.exe` export name.
	pub const fn name(self) -> &'static str {
		match self {
			NtSyscall::NtClose => "NtClose",
			NtSyscall::NtCreateFile => "NtCreateFile",
			NtSyscall::NtOpenFile => "NtOpenFile",
			NtSyscall::NtReadFile => "NtReadFile",
			NtSyscall::NtWriteFile => "NtWriteFile",
			NtSyscall::NtQueryInformationFile => "NtQueryInformationFile",
			NtSyscall::NtSetInformationFile => "NtSetInformationFile",
			NtSyscall::NtDeleteFile => "NtDeleteFile",
			NtSyscall::NtCreateSection => "NtCreateSection",
			NtSyscall::NtMapViewOfSection => "NtMapViewOfSection",
			NtSyscall::NtUnmapViewOfSection => "NtUnmapViewOfSection",
			NtSyscall::NtAllocateVirtualMemory => "NtAllocateVirtualMemory",
			NtSyscall::NtFreeVirtualMemory => "NtFreeVirtualMemory",
			NtSyscall::NtProtectVirtualMemory => "NtProtectVirtualMemory",
			NtSyscall::NtQueryVirtualMemory => "NtQueryVirtualMemory",
			NtSyscall::NtCreateEvent => "NtCreateEvent",
			NtSyscall::NtOpenEvent => "NtOpenEvent",
			NtSyscall::NtSetEvent => "NtSetEvent",
			NtSyscall::NtResetEvent => "NtResetEvent",
			NtSyscall::NtPulseEvent => "NtPulseEvent",
			NtSyscall::NtCreateMutant => "NtCreateMutant",
			NtSyscall::NtReleaseMutant => "NtReleaseMutant",
			NtSyscall::NtCreateSemaphore => "NtCreateSemaphore",
			NtSyscall::NtReleaseSemaphore => "NtReleaseSemaphore",
			NtSyscall::NtCreateTimer => "NtCreateTimer",
			NtSyscall::NtSetTimer => "NtSetTimer",
			NtSyscall::NtCancelTimer => "NtCancelTimer",
			NtSyscall::NtWaitForSingleObject => "NtWaitForSingleObject",
			NtSyscall::NtWaitForMultipleObjects => "NtWaitForMultipleObjects",
			NtSyscall::NtDelayExecution => "NtDelayExecution",
			NtSyscall::NtYieldExecution => "NtYieldExecution",
			NtSyscall::NtOpenKey => "NtOpenKey",
			NtSyscall::NtCreateKey => "NtCreateKey",
			NtSyscall::NtQueryValueKey => "NtQueryValueKey",
			NtSyscall::NtSetValueKey => "NtSetValueKey",
			NtSyscall::NtEnumerateKey => "NtEnumerateKey",
			NtSyscall::NtEnumerateValueKey => "NtEnumerateValueKey",
			NtSyscall::NtDeleteKey => "NtDeleteKey",
			NtSyscall::NtCreateProcessEx => "NtCreateProcessEx",
			NtSyscall::NtTerminateProcess => "NtTerminateProcess",
			NtSyscall::NtCreateThreadEx => "NtCreateThreadEx",
			NtSyscall::NtTerminateThread => "NtTerminateThread",
			NtSyscall::NtCreateJobObject => "NtCreateJobObject",
			NtSyscall::NtAssignProcessToJobObject => "NtAssignProcessToJobObject",
			NtSyscall::NtAlpcCreatePort => "NtAlpcCreatePort",
			NtSyscall::NtAlpcConnectPort => "NtAlpcConnectPort",
			NtSyscall::NtAlpcSendWaitReceivePort => "NtAlpcSendWaitReceivePort",
			NtSyscall::NtQuerySystemInformation => "NtQuerySystemInformation",
			NtSyscall::NtQueryPerformanceCounter => "NtQueryPerformanceCounter",
			NtSyscall::NtCreateTransaction => "NtCreateTransaction",
			NtSyscall::NtCommitTransaction => "NtCommitTransaction",
			NtSyscall::NtRollbackTransaction => "NtRollbackTransaction",
		}
	}

	/// Number of register/stack parameters expected by the NT system service.
	pub const fn arg_count(self) -> u8 {
		match self {
			NtSyscall::NtYieldExecution => 0,
			NtSyscall::NtClose | NtSyscall::NtDeleteFile | NtSyscall::NtDeleteKey => 1,
			NtSyscall::NtUnmapViewOfSection
			| NtSyscall::NtSetEvent
			| NtSyscall::NtResetEvent
			| NtSyscall::NtPulseEvent
			| NtSyscall::NtReleaseMutant
			| NtSyscall::NtCancelTimer
			| NtSyscall::NtDelayExecution
			| NtSyscall::NtTerminateProcess
			| NtSyscall::NtTerminateThread
			| NtSyscall::NtAssignProcessToJobObject
			| NtSyscall::NtQueryPerformanceCounter
			| NtSyscall::NtCommitTransaction
			| NtSyscall::NtRollbackTransaction => 2,
			NtSyscall::NtOpenEvent
			| NtSyscall::NtReleaseSemaphore
			| NtSyscall::NtWaitForSingleObject
			| NtSyscall::NtOpenKey
			| NtSyscall::NtCreateJobObject
			| NtSyscall::NtAlpcCreatePort => 3,
			NtSyscall::NtFreeVirtualMemory
			| NtSyscall::NtCreateMutant
			| NtSyscall::NtCreateTimer
			| NtSyscall::NtQuerySystemInformation => 4,
			NtSyscall::NtQueryInformationFile
			| NtSyscall::NtSetInformationFile
			| NtSyscall::NtProtectVirtualMemory
			| NtSyscall::NtCreateEvent
			| NtSyscall::NtCreateSemaphore
			| NtSyscall::NtWaitForMultipleObjects => 5,
			NtSyscall::NtOpenFile
			| NtSyscall::NtAllocateVirtualMemory
			| NtSyscall::NtQueryVirtualMemory
			| NtSyscall::NtQueryValueKey
			| NtSyscall::NtSetValueKey
			| NtSyscall::NtEnumerateKey
			| NtSyscall::NtEnumerateValueKey => 6,
			NtSyscall::NtCreateSection | NtSyscall::NtSetTimer | NtSyscall::NtCreateKey => 7,
			NtSyscall::NtAlpcSendWaitReceivePort => 8,
			NtSyscall::NtReadFile | NtSyscall::NtWriteFile | NtSyscall::NtCreateProcessEx => 9,
			NtSyscall::NtMapViewOfSection | NtSyscall::NtCreateTransaction => 10,
			NtSyscall::NtCreateFile
			| NtSyscall::NtCreateThreadEx
			| NtSyscall::NtAlpcConnectPort => 11,
		}
	}
}

/// Returns true if `service_number` targets the Win32k Shadow SSDT (table 1, `0x1000..=0x1FFF`).
pub const fn is_shadow_service(service_number: u32) -> bool {
	service_number >= SHADOW_SSDT_BASE
		&& ((service_number >> SSDT_TABLE_SHIFT) & SSDT_TABLE_MASK) == 1
		&& (service_number >> 14) == 0
}

/// Extracts the 12-bit table-local index from a raw NT service number.
pub const fn service_table_index(service_number: u32) -> u32 {
	service_number & SSDT_INDEX_MASK
}

/// Looks up the raw SSDT service number for `sc` on `build`.
///
/// Returns `None` when the syscall did not exist in that Windows release
/// (for example ALPC, KTM transactions, or `NtCreateThreadEx` on Windows 2000/XP).
pub const fn number_for_syscall(build: NtOsBuild, sc: NtSyscall) -> Option<u32> {
	match build {
		NtOsBuild::Win2kSp4 => number_win2k_sp4(sc),
		NtOsBuild::WinXpSp3 => number_winxp_sp3(sc),
		NtOsBuild::Win7Sp1X86 => number_win7_sp1_x86(sc),
		NtOsBuild::Win7Sp1X64 => number_win7_sp1_x64(sc),
		NtOsBuild::Win10_22H2X64 => number_win10_22h2_x64(sc),
		NtOsBuild::Win11_22H2X64 => number_win11_22h2_x64(sc),
	}
}

/// Resolves a primary SSDT service number to its canonical `NtSyscall` on `build`.
///
/// Returns `None` for Shadow SSDT numbers (`>= 0x1000`) and for unmapped indices.
pub const fn syscall_from_number(build: NtOsBuild, num: u32) -> Option<NtSyscall> {
	if num >= SHADOW_SSDT_BASE {
		return None;
	}
	match build {
		NtOsBuild::Win2kSp4 => syscall_win2k_sp4(num),
		NtOsBuild::WinXpSp3 => syscall_winxp_sp3(num),
		NtOsBuild::Win7Sp1X86 => syscall_win7_sp1_x86(num),
		NtOsBuild::Win7Sp1X64 => syscall_win7_sp1_x64(num),
		NtOsBuild::Win10_22H2X64 => syscall_win10_22h2_x64(num),
		NtOsBuild::Win11_22H2X64 => syscall_win11_22h2_x64(num),
	}
}

// Macro generates both forward (`NtSyscall -> Option<u32>`) and reverse (`u32 -> Option<NtSyscall>`)
// const lookup tables from a single source of truth so the two directions can never drift apart.
macro_rules! define_syscall_table {
	(partial $fwd:ident, $rev:ident, [ $( $sc:ident => $num:literal ),* $(,)? ]) => {
		const fn $fwd(sc: NtSyscall) -> Option<u32> {
			match sc {
				$( NtSyscall::$sc => Some($num), )*
				_ => None,
			}
		}

		const fn $rev(num: u32) -> Option<NtSyscall> {
			match num {
				$( $num => Some(NtSyscall::$sc), )*
				_ => None,
			}
		}
	};
	(complete $fwd:ident, $rev:ident, [ $( $sc:ident => $num:literal ),* $(,)? ]) => {
		const fn $fwd(sc: NtSyscall) -> Option<u32> {
			match sc {
				$( NtSyscall::$sc => Some($num), )*
			}
		}

		const fn $rev(num: u32) -> Option<NtSyscall> {
			match num {
				$( $num => Some(NtSyscall::$sc), )*
				_ => None,
			}
		}
	};
}

define_syscall_table!(
	partial number_win2k_sp4,
	syscall_win2k_sp4,
	[
		NtAllocateVirtualMemory => 0x0010,
		NtAssignProcessToJobObject => 0x0012,
		NtCancelTimer => 0x0016,
		NtClose => 0x0018,
		NtCreateEvent => 0x001E,
		NtCreateFile => 0x0020,
		NtCreateJobObject => 0x0022,
		NtCreateKey => 0x0023,
		NtCreateMutant => 0x0026,
		NtCreateSection => 0x002B,
		NtCreateSemaphore => 0x002C,
		NtCreateTimer => 0x002F,
		NtDelayExecution => 0x0032,
		NtDeleteFile => 0x0034,
		NtDeleteKey => 0x0035,
		NtEnumerateKey => 0x003C,
		NtEnumerateValueKey => 0x003D,
		NtFreeVirtualMemory => 0x0047,
		NtMapViewOfSection => 0x005D,
		NtOpenEvent => 0x0062,
		NtOpenFile => 0x0064,
		NtOpenKey => 0x0067,
		NtProtectVirtualMemory => 0x0077,
		NtPulseEvent => 0x0078,
		NtQueryInformationFile => 0x0086,
		NtQueryPerformanceCounter => 0x0092,
		NtQuerySystemInformation => 0x0097,
		NtQueryValueKey => 0x009B,
		NtQueryVirtualMemory => 0x009C,
		NtReadFile => 0x00A1,
		NtReleaseMutant => 0x00A5,
		NtReleaseSemaphore => 0x00A6,
		NtResetEvent => 0x00AC,
		NtSetEvent => 0x00BC,
		NtSetInformationFile => 0x00C2,
		NtSetTimer => 0x00DC,
		NtSetValueKey => 0x00DF,
		NtTerminateProcess => 0x00E0,
		NtTerminateThread => 0x00E1,
		NtUnmapViewOfSection => 0x00E7,
		NtWaitForMultipleObjects => 0x00E9,
		NtWaitForSingleObject => 0x00EA,
		NtWriteFile => 0x00ED,
		NtYieldExecution => 0x00F4,
	]
);

define_syscall_table!(
	partial number_winxp_sp3,
	syscall_winxp_sp3,
	[
		NtAllocateVirtualMemory => 0x0011,
		NtAssignProcessToJobObject => 0x0013,
		NtCancelTimer => 0x0017,
		NtClose => 0x0019,
		NtCreateEvent => 0x0023,
		NtCreateFile => 0x0025,
		NtCreateJobObject => 0x0028,
		NtCreateKey => 0x0029,
		NtCreateMutant => 0x002B,
		NtCreateProcessEx => 0x0030,
		NtCreateSection => 0x0032,
		NtCreateSemaphore => 0x0033,
		NtCreateTimer => 0x0036,
		NtDelayExecution => 0x003B,
		NtDeleteFile => 0x003E,
		NtDeleteKey => 0x003F,
		NtEnumerateKey => 0x0047,
		NtEnumerateValueKey => 0x0049,
		NtFreeVirtualMemory => 0x0053,
		NtMapViewOfSection => 0x006C,
		NtOpenEvent => 0x0072,
		NtOpenFile => 0x0074,
		NtOpenKey => 0x0077,
		NtProtectVirtualMemory => 0x0089,
		NtPulseEvent => 0x008A,
		NtQueryInformationFile => 0x0097,
		NtQueryPerformanceCounter => 0x00A4,
		NtQuerySystemInformation => 0x00AD,
		NtQueryValueKey => 0x00B1,
		NtQueryVirtualMemory => 0x00B2,
		NtReadFile => 0x00B7,
		NtReleaseMutant => 0x00C2,
		NtReleaseSemaphore => 0x00C3,
		NtResetEvent => 0x00CA,
		NtSetEvent => 0x00DB,
		NtSetInformationFile => 0x00E0,
		NtSetTimer => 0x00F4,
		NtSetValueKey => 0x00F7,
		NtTerminateProcess => 0x0101,
		NtTerminateThread => 0x0102,
		NtUnmapViewOfSection => 0x010B,
		NtWaitForMultipleObjects => 0x010E,
		NtWaitForSingleObject => 0x010F,
		NtWriteFile => 0x0112,
		NtYieldExecution => 0x0116,
	]
);

define_syscall_table!(
	complete number_win7_sp1_x86,
	syscall_win7_sp1_x86,
	[
		NtAllocateVirtualMemory => 0x0013,
		NtAlpcConnectPort => 0x0018,
		NtAlpcCreatePort => 0x0019,
		NtAlpcSendWaitReceivePort => 0x0028,
		NtAssignProcessToJobObject => 0x002B,
		NtCancelTimer => 0x002F,
		NtClose => 0x0032,
		NtCommitTransaction => 0x0036,
		NtCreateEvent => 0x0040,
		NtCreateFile => 0x0042,
		NtCreateJobObject => 0x0045,
		NtCreateKey => 0x0046,
		NtCreateMutant => 0x0049,
		NtCreateProcessEx => 0x004F,
		NtCreateSection => 0x0054,
		NtCreateSemaphore => 0x0055,
		NtCreateThreadEx => 0x0058,
		NtCreateTimer => 0x005A,
		NtCreateTransaction => 0x005C,
		NtDelayExecution => 0x0065,
		NtDeleteFile => 0x0066,
		NtDeleteKey => 0x0067,
		NtEnumerateKey => 0x0074,
		NtEnumerateValueKey => 0x0077,
		NtFreeVirtualMemory => 0x0083,
		NtMapViewOfSection => 0x00A8,
		NtOpenEvent => 0x00B0,
		NtOpenFile => 0x00B3,
		NtOpenKey => 0x00B6,
		NtProtectVirtualMemory => 0x00D7,
		NtPulseEvent => 0x00D8,
		NtQueryInformationFile => 0x00E5,
		NtQueryPerformanceCounter => 0x00FA,
		NtQuerySystemInformation => 0x0105,
		NtQueryValueKey => 0x010A,
		NtQueryVirtualMemory => 0x010B,
		NtReadFile => 0x0111,
		NtReleaseMutant => 0x0121,
		NtReleaseSemaphore => 0x0122,
		NtResetEvent => 0x012C,
		NtRollbackTransaction => 0x0134,
		NtSetEvent => 0x0143,
		NtSetInformationFile => 0x0149,
		NtSetTimer => 0x0162,
		NtSetValueKey => 0x0166,
		NtTerminateProcess => 0x0172,
		NtTerminateThread => 0x0173,
		NtUnmapViewOfSection => 0x0181,
		NtWaitForMultipleObjects => 0x0186,
		NtWaitForSingleObject => 0x0187,
		NtWriteFile => 0x018C,
		NtYieldExecution => 0x0190,
	]
);

define_syscall_table!(
	complete number_win7_sp1_x64,
	syscall_win7_sp1_x64,
	[
		NtWaitForSingleObject => 0x0001,
		NtReadFile => 0x0003,
		NtWriteFile => 0x0005,
		NtSetEvent => 0x000B,
		NtClose => 0x000C,
		NtQueryInformationFile => 0x000E,
		NtOpenKey => 0x000F,
		NtEnumerateValueKey => 0x0010,
		NtQueryValueKey => 0x0014,
		NtAllocateVirtualMemory => 0x0015,
		NtCreateKey => 0x001A,
		NtFreeVirtualMemory => 0x001B,
		NtQueryVirtualMemory => 0x0020,
		NtSetInformationFile => 0x0024,
		NtMapViewOfSection => 0x0025,
		NtUnmapViewOfSection => 0x0027,
		NtTerminateProcess => 0x0029,
		NtQueryPerformanceCounter => 0x002E,
		NtEnumerateKey => 0x002F,
		NtOpenFile => 0x0030,
		NtDelayExecution => 0x0031,
		NtQuerySystemInformation => 0x0033,
		NtOpenEvent => 0x003D,
		NtCreateEvent => 0x0045,
		NtCreateSection => 0x0047,
		NtProtectVirtualMemory => 0x004D,
		NtTerminateThread => 0x0050,
		NtCreateFile => 0x0052,
		NtWaitForMultipleObjects => 0x0058,
		NtSetValueKey => 0x005D,
		NtCancelTimer => 0x005E,
		NtSetTimer => 0x005F,
		NtAlpcConnectPort => 0x0072,
		NtAlpcCreatePort => 0x0073,
		NtAlpcSendWaitReceivePort => 0x0082,
		NtAssignProcessToJobObject => 0x0085,
		NtCommitTransaction => 0x008D,
		NtCreateJobObject => 0x009B,
		NtCreateMutant => 0x009E,
		NtCreateProcessEx => 0x00A3,
		NtCreateThreadEx => 0x00A5,
		NtCreateSemaphore => 0x00A7,
		NtCreateTimer => 0x00A9,
		NtCreateTransaction => 0x00AB,
		NtDeleteFile => 0x00B5,
		NtDeleteKey => 0x00B6,
		NtPulseEvent => 0x011A,
		NtReleaseMutant => 0x0134,
		NtReleaseSemaphore => 0x0135,
		NtResetEvent => 0x013E,
		NtRollbackTransaction => 0x0144,
		NtYieldExecution => 0x018E,
	]
);

define_syscall_table!(
	complete number_win10_22h2_x64,
	syscall_win10_22h2_x64,
	[
		NtWaitForSingleObject => 0x0004,
		NtReadFile => 0x0006,
		NtWriteFile => 0x0008,
		NtSetEvent => 0x000E,
		NtClose => 0x000F,
		NtQueryInformationFile => 0x0011,
		NtOpenKey => 0x0012,
		NtEnumerateValueKey => 0x0013,
		NtQueryValueKey => 0x0017,
		NtAllocateVirtualMemory => 0x0018,
		NtCreateKey => 0x001D,
		NtFreeVirtualMemory => 0x001E,
		NtQueryVirtualMemory => 0x0023,
		NtSetInformationFile => 0x0027,
		NtMapViewOfSection => 0x0028,
		NtUnmapViewOfSection => 0x002A,
		NtTerminateProcess => 0x002C,
		NtQueryPerformanceCounter => 0x0031,
		NtEnumerateKey => 0x0032,
		NtOpenFile => 0x0033,
		NtDelayExecution => 0x0034,
		NtQuerySystemInformation => 0x0036,
		NtOpenEvent => 0x0040,
		NtCreateEvent => 0x0048,
		NtCreateSection => 0x004A,
		NtProtectVirtualMemory => 0x0050,
		NtTerminateThread => 0x0053,
		NtCreateFile => 0x0055,
		NtWaitForMultipleObjects => 0x005B,
		NtSetValueKey => 0x0060,
		NtCancelTimer => 0x0061,
		NtSetTimer => 0x0062,
		NtAlpcConnectPort => 0x007C,
		NtAlpcCreatePort => 0x007E,
		NtAlpcSendWaitReceivePort => 0x008E,
		NtAssignProcessToJobObject => 0x0092,
		NtCommitTransaction => 0x009A,
		NtCreateJobObject => 0x00AE,
		NtCreateMutant => 0x00B3,
		NtCreateProcessEx => 0x00B9,
		NtCreateSemaphore => 0x00BF,
		NtCreateThreadEx => 0x00C1,
		NtCreateTimer => 0x00C2,
		NtCreateTransaction => 0x00C5,
		NtDeleteFile => 0x00D1,
		NtDeleteKey => 0x00D2,
		NtPulseEvent => 0x0151,
		NtReleaseMutant => 0x016E,
		NtReleaseSemaphore => 0x016F,
		NtResetEvent => 0x0179,
		NtRollbackTransaction => 0x0180,
		NtYieldExecution => 0x01CE,
	]
);

define_syscall_table!(
	complete number_win11_22h2_x64,
	syscall_win11_22h2_x64,
	[
		NtWaitForSingleObject => 0x0004,
		NtReadFile => 0x0006,
		NtWriteFile => 0x0008,
		NtSetEvent => 0x000E,
		NtClose => 0x000F,
		NtQueryInformationFile => 0x0011,
		NtOpenKey => 0x0012,
		NtEnumerateValueKey => 0x0013,
		NtQueryValueKey => 0x0017,
		NtAllocateVirtualMemory => 0x0018,
		NtCreateKey => 0x001D,
		NtFreeVirtualMemory => 0x001E,
		NtQueryVirtualMemory => 0x0023,
		NtSetInformationFile => 0x0027,
		NtMapViewOfSection => 0x0028,
		NtUnmapViewOfSection => 0x002A,
		NtTerminateProcess => 0x002C,
		NtQueryPerformanceCounter => 0x0031,
		NtEnumerateKey => 0x0032,
		NtOpenFile => 0x0033,
		NtDelayExecution => 0x0034,
		NtQuerySystemInformation => 0x0036,
		NtOpenEvent => 0x0040,
		NtCreateEvent => 0x0048,
		NtCreateSection => 0x004A,
		NtProtectVirtualMemory => 0x0050,
		NtTerminateThread => 0x0053,
		NtCreateFile => 0x0055,
		NtWaitForMultipleObjects => 0x005B,
		NtSetValueKey => 0x0060,
		NtCancelTimer => 0x0061,
		NtSetTimer => 0x0062,
		NtAlpcConnectPort => 0x007E,
		NtAlpcCreatePort => 0x0080,
		NtAlpcSendWaitReceivePort => 0x0090,
		NtAssignProcessToJobObject => 0x0094,
		NtCommitTransaction => 0x009D,
		NtCreateJobObject => 0x00B2,
		NtCreateMutant => 0x00B7,
		NtCreateProcessEx => 0x00BE,
		NtCreateSemaphore => 0x00C4,
		NtCreateThreadEx => 0x00C6,
		NtCreateTimer => 0x00C7,
		NtCreateTransaction => 0x00CA,
		NtDeleteFile => 0x00D6,
		NtDeleteKey => 0x00D7,
		NtPulseEvent => 0x015D,
		NtReleaseMutant => 0x017C,
		NtReleaseSemaphore => 0x017D,
		NtResetEvent => 0x0188,
		NtRollbackTransaction => 0x0190,
		NtYieldExecution => 0x01E2,
	]
);
