//! NTDLL, Kernel32, Named Pipes, COM/OLE2, and Security/Crypto subsystems.
//!
//! Pure-Rust, zero-dependency implementation targeting both `x86_64` and
//! `wasm32-unknown-unknown`.

#![allow(dead_code)]

use std::fmt;
use std::str::FromStr;

pub mod com;
pub mod kernel32;
pub mod ntdll;
pub mod pipes;
pub mod security;

pub use com::{BStr, ClassFactory, ComObject, ComObjectId, ComRuntime, MemStorage, MemStream, Moniker, SafeArray, SafeArrayBound, Variant};
pub use kernel32::{ConHost, ConsoleInputRecord, ConsoleScreenBufferInfo, IniFile, Kernel32Runtime};
pub use ntdll::{LdrModuleEntry, MemoryBasicInformation, NtRuntime, SystemInformation, SystemInformationClass};
pub use pipes::{MailslotInfo, NamedPipeInfo, OverlappedStatus, PeekPipeResult, PipeManager};
pub use security::{Ace, AceType, Acl, Csprng, SecurityDescriptor, SecurityRuntime, Sid};

/// Windows NTSTATUS code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct NtStatus(pub u32);

impl NtStatus {
    pub const STATUS_SUCCESS: Self = Self(0x0000_0000);
    pub const STATUS_WAIT_0: Self = Self(0x0000_0000);
    pub const STATUS_ABANDONED_WAIT_0: Self = Self(0x0000_0080);
    pub const STATUS_USER_APC: Self = Self(0x0000_00C0);
    pub const STATUS_TIMEOUT: Self = Self(0x0000_0102);
    pub const STATUS_PENDING: Self = Self(0x0000_0103);
    pub const STATUS_MORE_ENTRIES: Self = Self(0x0000_0105);
    pub const STATUS_NO_YIELD_PERFORMED: Self = Self(0x4000_0024);
    pub const STATUS_BUFFER_OVERFLOW: Self = Self(0x8000_0005);
    pub const STATUS_NO_MORE_FILES: Self = Self(0x8000_0006);
    pub const STATUS_INVALID_INFO_CLASS: Self = Self(0xC000_0003);
    pub const STATUS_INFO_LENGTH_MISMATCH: Self = Self(0xC000_0004);
    pub const STATUS_ACCESS_VIOLATION: Self = Self(0xC000_0005);
    pub const STATUS_INVALID_HANDLE: Self = Self(0xC000_0008);
    pub const STATUS_INVALID_CID: Self = Self(0xC000_000B);
    pub const STATUS_INVALID_PARAMETER: Self = Self(0xC000_000D);
    pub const STATUS_END_OF_FILE: Self = Self(0xC000_0011);
    pub const STATUS_NO_MEMORY: Self = Self(0xC000_0017);
    pub const STATUS_CONFLICTING_ADDRESSES: Self = Self(0xC000_0018);
    pub const STATUS_UNABLE_TO_FREE_VM: Self = Self(0xC000_001A);
    pub const STATUS_ACCESS_DENIED: Self = Self(0xC000_0022);
    pub const STATUS_BUFFER_TOO_SMALL: Self = Self(0xC000_0023);
    pub const STATUS_OBJECT_NAME_INVALID: Self = Self(0xC000_0033);
    pub const STATUS_OBJECT_NAME_NOT_FOUND: Self = Self(0xC000_0034);
    pub const STATUS_OBJECT_NAME_COLLISION: Self = Self(0xC000_0035);
    pub const STATUS_INVALID_PAGE_PROTECTION: Self = Self(0xC000_0045);
    pub const STATUS_MUTANT_NOT_OWNED: Self = Self(0xC000_0046);
    pub const STATUS_SEMAPHORE_LIMIT_EXCEEDED: Self = Self(0xC000_0047);
    pub const STATUS_NO_TOKEN: Self = Self(0xC000_007C);
    pub const STATUS_MEMORY_NOT_ALLOCATED: Self = Self(0xC000_00A0);
    pub const STATUS_NOT_SUPPORTED: Self = Self(0xC000_00BB);
    pub const STATUS_PIPE_EMPTY: Self = Self(0xC000_00D9);
    pub const STATUS_PROCESS_IS_TERMINATING: Self = Self(0xC000_010A);
    pub const STATUS_DLL_NOT_FOUND: Self = Self(0xC000_0135);
    pub const STATUS_PROCEDURE_NOT_FOUND: Self = Self(0xC000_0139);
    pub const STATUS_PIPE_BROKEN: Self = Self(0xC000_014B);
    pub const STATUS_NOT_FOUND: Self = Self(0xC000_0225);
    pub const STATUS_INVALID_SIGNATURE: Self = Self(0xC000_A000);
    pub const STATUS_AUTH_TAG_MISMATCH: Self = Self(0xC000_A002);

    pub const fn is_success(self) -> bool {
        (self.0 & 0xC000_0000) == 0
    }

    pub const fn is_info(self) -> bool {
        (self.0 & 0xC000_0000) == 0x4000_0000
    }

    pub const fn is_warning(self) -> bool {
        (self.0 & 0xC000_0000) == 0x8000_0000
    }

    pub const fn is_error(self) -> bool {
        (self.0 & 0xC000_0000) == 0xC000_0000
    }

    pub const fn to_win_error(self) -> WinError {
        match self {
            Self::STATUS_SUCCESS => WinError::ERROR_SUCCESS,
            Self::STATUS_INVALID_HANDLE => WinError::ERROR_INVALID_HANDLE,
            Self::STATUS_INVALID_PARAMETER | Self::STATUS_INVALID_PAGE_PROTECTION => {
                WinError::ERROR_INVALID_PARAMETER
            }
            Self::STATUS_NO_MEMORY => WinError::ERROR_NOT_ENOUGH_MEMORY,
            Self::STATUS_ACCESS_DENIED => WinError::ERROR_ACCESS_DENIED,
            Self::STATUS_BUFFER_TOO_SMALL => WinError::ERROR_INSUFFICIENT_BUFFER,
            Self::STATUS_OBJECT_NAME_NOT_FOUND | Self::STATUS_NOT_FOUND => {
                WinError::ERROR_FILE_NOT_FOUND
            }
            Self::STATUS_OBJECT_NAME_COLLISION => WinError::ERROR_ALREADY_EXISTS,
            Self::STATUS_DLL_NOT_FOUND => WinError::ERROR_MOD_NOT_FOUND,
            Self::STATUS_PROCEDURE_NOT_FOUND => WinError::ERROR_PROC_NOT_FOUND,
            Self::STATUS_PIPE_BROKEN => WinError::ERROR_BROKEN_PIPE,
            Self::STATUS_PIPE_EMPTY => WinError::ERROR_NO_DATA,
            Self::STATUS_TIMEOUT => WinError::ERROR_SEM_TIMEOUT,
            Self::STATUS_MUTANT_NOT_OWNED => WinError::ERROR_NOT_OWNER,
            Self::STATUS_SEMAPHORE_LIMIT_EXCEEDED => WinError::ERROR_TOO_MANY_POSTS,
            Self::STATUS_PENDING => WinError::ERROR_IO_PENDING,
            _ => WinError::ERROR_GEN_FAILURE,
        }
    }
}

impl fmt::Display for NtStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "0x{:08X}", self.0)
    }
}

/// Win32 error code (GetLastError / SetLastError).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct WinError(pub u32);

impl WinError {
    pub const ERROR_SUCCESS: Self = Self(0);
    pub const ERROR_INVALID_FUNCTION: Self = Self(1);
    pub const ERROR_FILE_NOT_FOUND: Self = Self(2);
    pub const ERROR_PATH_NOT_FOUND: Self = Self(3);
    pub const ERROR_ACCESS_DENIED: Self = Self(5);
    pub const ERROR_INVALID_HANDLE: Self = Self(6);
    pub const ERROR_NOT_ENOUGH_MEMORY: Self = Self(8);
    pub const ERROR_INVALID_DATA: Self = Self(13);
    pub const ERROR_OUTOFMEMORY: Self = Self(14);
    pub const ERROR_GEN_FAILURE: Self = Self(31);
    pub const ERROR_NOT_SUPPORTED: Self = Self(50);
    pub const ERROR_INVALID_PARAMETER: Self = Self(87);
    pub const ERROR_BROKEN_PIPE: Self = Self(109);
    pub const ERROR_SEM_TIMEOUT: Self = Self(121);
    pub const ERROR_INSUFFICIENT_BUFFER: Self = Self(122);
    pub const ERROR_MOD_NOT_FOUND: Self = Self(126);
    pub const ERROR_PROC_NOT_FOUND: Self = Self(127);
    pub const ERROR_ALREADY_EXISTS: Self = Self(183);
    pub const ERROR_ENVVAR_NOT_FOUND: Self = Self(203);
    pub const ERROR_PIPE_BUSY: Self = Self(231);
    pub const ERROR_NO_DATA: Self = Self(232);
    pub const ERROR_PIPE_NOT_CONNECTED: Self = Self(233);
    pub const ERROR_MORE_DATA: Self = Self(234);
    pub const ERROR_NO_MORE_ITEMS: Self = Self(259);
    pub const ERROR_NOT_OWNER: Self = Self(288);
    pub const ERROR_TOO_MANY_POSTS: Self = Self(298);
    pub const ERROR_PIPE_CONNECTED: Self = Self(535);
    pub const ERROR_PIPE_LISTENING: Self = Self(536);
    pub const ERROR_IO_PENDING: Self = Self(997);
    pub const ERROR_NOT_FOUND: Self = Self(1168);
    pub const ERROR_NONE_MAPPED: Self = Self(1332);
    pub const ERROR_INVALID_ACL: Self = Self(1336);
    pub const ERROR_INVALID_SID: Self = Self(1337);
    pub const ERROR_INVALID_SECURITY_DESCR: Self = Self(1338);
    pub const ERROR_NO_SUCH_DOMAIN: Self = Self(1355);
    pub const ERROR_INVALID_USER_BUFFER: Self = Self(1784);

    pub const fn is_ok(self) -> bool {
        self.0 == 0
    }
}

impl fmt::Display for WinError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "WinError({})", self.0)
    }
}

/// COM HRESULT status code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct HResult(pub u32);

impl HResult {
    pub const S_OK: Self = Self(0x0000_0000);
    pub const S_FALSE: Self = Self(0x0000_0001);
    pub const E_NOTIMPL: Self = Self(0x8000_4001);
    pub const E_NOINTERFACE: Self = Self(0x8000_4002);
    pub const E_POINTER: Self = Self(0x8000_4003);
    pub const E_ABORT: Self = Self(0x8000_4004);
    pub const E_FAIL: Self = Self(0x8000_4005);
    pub const E_UNEXPECTED: Self = Self(0x8000_FFFF);
    pub const E_ACCESSDENIED: Self = Self(0x8007_0005);
    pub const E_HANDLE: Self = Self(0x8007_0006);
    pub const E_OUTOFMEMORY: Self = Self(0x8007_000E);
    pub const E_INVALIDARG: Self = Self(0x8007_0057);
    pub const CLASS_E_NOAGGREGATION: Self = Self(0x8004_0110);
    pub const CLASS_E_CLASSNOTAVAILABLE: Self = Self(0x8004_0111);
    pub const REGDB_E_CLASSNOTREG: Self = Self(0x8004_0154);
    pub const CO_E_NOTINITIALIZED: Self = Self(0x8004_01F0);
    pub const MK_E_SYNTAX: Self = Self(0x8004_01E4);
    pub const RPC_E_CHANGED_MODE: Self = Self(0x8001_0106);
    pub const DISP_E_TYPEMISMATCH: Self = Self(0x8002_0005);
    pub const DISP_E_BADINDEX: Self = Self(0x8002_000B);
    pub const STG_E_INVALIDFUNCTION: Self = Self(0x8003_0001);
    pub const STG_E_FILENOTFOUND: Self = Self(0x8003_0002);
    pub const STG_E_ACCESSDENIED: Self = Self(0x8003_0005);
    pub const STG_E_INSUFFICIENTMEMORY: Self = Self(0x8003_0008);
    pub const STG_E_FILEALREADYEXISTS: Self = Self(0x8003_0050);
    pub const STG_E_INVALIDHEADER: Self = Self(0x8003_00FB);

    pub const fn is_ok(self) -> bool {
        (self.0 & 0x8000_0000) == 0
    }

    pub const fn is_err(self) -> bool {
        (self.0 & 0x8000_0000) != 0
    }
}

impl fmt::Display for HResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "0x{:08X}", self.0)
    }
}

/// Kernel or Win32 object handle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Handle(pub u64);

impl Handle {
    pub const NULL: Self = Self(0);
    pub const INVALID: Self = Self(u64::MAX);
    pub const CURRENT_PROCESS: Self = Self(u64::MAX);
    pub const CURRENT_THREAD: Self = Self(u64::MAX - 1);
    pub const STD_INPUT: Self = Self(0xFFFF_FFF6);
    pub const STD_OUTPUT: Self = Self(0xFFFF_FFF5);
    pub const STD_ERROR: Self = Self(0xFFFF_FFF4);

    pub const fn is_valid(self) -> bool {
        self.0 != 0 && self.0 != u64::MAX
    }
}

impl fmt::Display for Handle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "0x{:X}", self.0)
    }
}

/// Windows GUID / CLSID / IID with `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}` formatting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const ZERO: Self = Self {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };

    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    /// Decode a 16-byte Windows mixed-endian GUID representation.
    pub const fn from_bytes_le(b: [u8; 16]) -> Self {
        Self {
            data1: u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
            data2: u16::from_le_bytes([b[4], b[5]]),
            data3: u16::from_le_bytes([b[6], b[7]]),
            data4: [b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]],
        }
    }

    /// Encode to 16-byte Windows mixed-endian GUID representation.
    pub const fn to_bytes_le(self) -> [u8; 16] {
        let d1 = self.data1.to_le_bytes();
        let d2 = self.data2.to_le_bytes();
        let d3 = self.data3.to_le_bytes();
        [
            d1[0], d1[1], d1[2], d1[3], d2[0], d2[1], d3[0], d3[1], self.data4[0], self.data4[1],
            self.data4[2], self.data4[3], self.data4[4], self.data4[5], self.data4[6],
            self.data4[7],
        ]
    }

    /// Parse `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}` or bare `XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX`.
    pub fn parse(input: &str) -> Result<Self, NtStatus> {
        let s = input.trim();
        let inner = if s.starts_with('{') && s.ends_with('}') {
            &s[1..s.len() - 1]
        } else if s.starts_with('{') || s.ends_with('}') {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        } else {
            s
        };

        let parts: Vec<&str> = inner.split('-').collect();
        if parts.len() != 5 {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        if parts[0].len() != 8
            || parts[1].len() != 4
            || parts[2].len() != 4
            || parts[3].len() != 4
            || parts[4].len() != 12
        {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }

        let data1 = u32::from_str_radix(parts[0], 16).map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
        let data2 = u16::from_str_radix(parts[1], 16).map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
        let data3 = u16::from_str_radix(parts[2], 16).map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
        let mut data4 = [0u8; 8];
        for i in 0..2 {
            data4[i] = u8::from_str_radix(&parts[3][i * 2..i * 2 + 2], 16)
                .map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
        }
        for i in 0..6 {
            data4[2 + i] = u8::from_str_radix(&parts[4][i * 2..i * 2 + 2], 16)
                .map_err(|_| NtStatus::STATUS_INVALID_PARAMETER)?;
        }

        Ok(Self {
            data1,
            data2,
            data3,
            data4,
        })
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{{{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
            self.data1,
            self.data2,
            self.data3,
            self.data4[0],
            self.data4[1],
            self.data4[2],
            self.data4[3],
            self.data4[4],
            self.data4[5],
            self.data4[6],
            self.data4[7],
        )
    }
}

impl FromStr for Guid {
    type Err = NtStatus;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guid_parse_and_format_roundtrip() {
        let g = Guid::parse("{4BF4C442-9B8A-41A0-B380-DD4A704DDB28}").unwrap();
        assert_eq!(g.to_string(), "{4BF4C442-9B8A-41A0-B380-DD4A704DDB28}");
        let bare: Guid = "4bf4c442-9b8a-41a0-b380-dd4a704ddb28".parse().unwrap();
        assert_eq!(g, bare);

        let bytes = g.to_bytes_le();
        assert_eq!(
            bytes,
            [
                0x42, 0xC4, 0xF4, 0x4B, 0x8A, 0x9B, 0xA0, 0x41, 0xB3, 0x80, 0xDD, 0x4A, 0x70, 0x4D,
                0xDB, 0x28,
            ]
        );
        assert_eq!(Guid::from_bytes_le(bytes), g);
    }

    #[test]
    fn guid_rejects_invalid_strings() {
        assert!(Guid::parse("{4BF4C442-9B8A-41A0-B380-DD4A704DDB28").is_err());
        assert!(Guid::parse("not-a-guid").is_err());
        assert!(Guid::parse("{ZZZZZZZZ-9B8A-41A0-B380-DD4A704DDB28}").is_err());
    }

    #[test]
    fn status_classification_and_winerror_mapping() {
        assert!(NtStatus::STATUS_SUCCESS.is_success());
        assert!(NtStatus::STATUS_NO_YIELD_PERFORMED.is_info());
        assert!(NtStatus::STATUS_BUFFER_OVERFLOW.is_warning());
        assert!(NtStatus::STATUS_ACCESS_DENIED.is_error());
        assert_eq!(
            NtStatus::STATUS_ACCESS_DENIED.to_win_error(),
            WinError::ERROR_ACCESS_DENIED
        );
        assert_eq!(
            NtStatus::STATUS_INVALID_HANDLE.to_win_error(),
            WinError::ERROR_INVALID_HANDLE
        );
        assert!(Handle(0x10).is_valid());
        assert!(!Handle::NULL.is_valid());
        assert!(!Handle::INVALID.is_valid());
    }
}
