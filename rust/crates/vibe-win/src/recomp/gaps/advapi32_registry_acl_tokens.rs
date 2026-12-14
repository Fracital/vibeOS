//! `advapi32.dll` ANSI/legacy registry, hive serialization, token privileges,
//! C-ABI security descriptor/ACL binary layouts, `IsTextUnicode`, `GetUserNameW`,
//! and SCM handle management.
//!
//! Delegates core hive storage and token/access-check state to `crate::advapi32_hot`
//! (`RegistryStore` and `SecurityStore`) while adding full Win32 ANSI (CP1252) and
//! 16-bit compatibility entrypoints, `regf` hive save/restore/load/unload, remote
//! registry connections, binary `SECURITY_DESCRIPTOR` / `ACL` / `TOKEN_*` wire
//! serialization, and SCM handle lifecycle tracking.

#![forbid(unsafe_code)]
#![allow(non_snake_case)]

use std::collections::{BTreeMap, BTreeSet};

use crate::advapi32_hot::{
    Ace, Acl, Advapi32HotHost, GenericMapping, HKey, LStatus, Luid, LuidAndAttributes,
    RegValueData, RegistryStore, SecurityDescriptor, SecurityImpersonationLevel, SecurityToken,
    Sid, TokenHandle, TokenInformation, TokenInformationClass, TokenType, ACCESS_ALLOWED_ACE_TYPE,
    ACCESS_DENIED_ACE_TYPE, DELETE, ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND,
    ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, ERROR_INVALID_SID, ERROR_MORE_DATA,
    ERROR_NO_SUCH_PRIVILEGE, ERROR_SUCCESS, HKEY_CLASSES_ROOT, HKEY_CURRENT_CONFIG,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, HKEY_USERS, KEY_ALL_ACCESS, KEY_CREATE_SUB_KEY,
    KEY_READ, KEY_SET_VALUE, KEY_WRITE, MAXIMUM_ALLOWED, READ_CONTROL, REG_EXPAND_SZ,
    REG_MULTI_SZ, REG_OPTION_NON_VOLATILE, REG_SZ, SE_BACKUP_PRIVILEGE, SE_CHANGE_NOTIFY_PRIVILEGE, SE_DEBUG_PRIVILEGE, SE_IMPERSONATE_PRIVILEGE,
    SE_PRIVILEGE_ENABLED, SE_RESTORE_PRIVILEGE, SE_SECURITY_PRIVILEGE, SE_SHUTDOWN_PRIVILEGE,
    SE_TCB_PRIVILEGE, TOKEN_QUERY,
};
use crate::recomp::{RecompControlSpec, RecompDialogSpec};

// ============================================================================
// Additional Win32 constants (registry, errors, security, text, SCM)
// ============================================================================

/// Predefined performance data root handle (`HKEY_PERFORMANCE_DATA`).
pub const HKEY_PERFORMANCE_DATA: HKey = 0x8000_0004;

/// Additional Win32 error codes used by registry, token, ACL, and SCM APIs.
pub const ERROR_BAD_NETPATH: u32 = 53;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_INVALID_DATA: u32 = 13;
pub const ERROR_SHARING_VIOLATION: u32 = 32;
pub const ERROR_UNKNOWN_REVISION: u32 = 1305;
pub const ERROR_PRIVILEGE_NOT_HELD: u32 = 1314;
pub const ERROR_INVALID_ACL: u32 = 1336;
pub const ERROR_INVALID_SECURITY_DESCR: u32 = 1338;
pub const ERROR_SERVICE_DOES_NOT_EXIST: u32 = 1060;

/// Pseudo-handles returned by `GetCurrentProcess()` and `GetCurrentThread()`.
pub const CURRENT_PROCESS_PSEUDO_HANDLE: u64 = 0xFFFF_FFFF;
pub const CURRENT_PROCESS_PSEUDO_HANDLE_64: u64 = u64::MAX;
pub const CURRENT_THREAD_PSEUDO_HANDLE: u64 = 0xFFFF_FFFE;
pub const CURRENT_THREAD_PSEUDO_HANDLE_64: u64 = u64::MAX - 1;

/// `RegRestoreKeyW` flags.
pub const REG_WHOLE_HIVE_VOLATILE: u32 = 0x0000_0001;
pub const REG_REFRESH_HIVE: u32 = 0x0000_0002;
pub const REG_NO_LAZY_FLUSH: u32 = 0x0000_0004;
pub const REG_FORCE_RESTORE: u32 = 0x0000_0008;

/// `RegSaveKeyExW` format flags.
pub const REG_STANDARD_FORMAT: u32 = 1;
pub const REG_LATEST_FORMAT: u32 = 2;
pub const REG_NO_COMPRESSION: u32 = 4;

/// Security descriptor and ACL revision constants.
pub const SECURITY_DESCRIPTOR_REVISION: u32 = 1;
pub const SECURITY_DESCRIPTOR_MIN_LENGTH: usize = 20;
pub const ACL_REVISION: u32 = 2;
pub const ACL_REVISION_DS: u32 = 4;
pub const ACL_HEADER_SIZE: usize = 8;
pub const MAX_ACL_SIZE: usize = 65_535;

/// `SECURITY_DESCRIPTOR_CONTROL` flags.
pub const SE_OWNER_DEFAULTED: u16 = 0x0001;
pub const SE_GROUP_DEFAULTED: u16 = 0x0002;
pub const SE_DACL_PRESENT: u16 = 0x0004;
pub const SE_DACL_DEFAULTED: u16 = 0x0008;
pub const SE_SACL_PRESENT: u16 = 0x0010;
pub const SE_SACL_DEFAULTED: u16 = 0x0020;
pub const SE_SELF_RELATIVE: u16 = 0x8000;

/// Win32 `SECURITY_INFORMATION` bitmask flags for `RegGetKeySecurity` / `RegSetKeySecurity`.
pub const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;
pub const GROUP_SECURITY_INFORMATION: u32 = 0x0000_0002;
pub const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
pub const SACL_SECURITY_INFORMATION: u32 = 0x0000_0008;

/// Standard access rights used for security descriptor queries and updates.
pub const WRITE_DAC: u32 = 0x0004_0000;
pub const WRITE_OWNER: u32 = 0x0008_0000;
pub const ACCESS_SYSTEM_SECURITY: u32 = 0x0100_0000;

/// Privilege LUID low part for `SeTakeOwnershipPrivilege`.
pub const SE_TAKE_OWNERSHIP_PRIVILEGE: u32 = 9;

/// `TOKEN_INFORMATION_CLASS` numeric IDs (Win32 `winnt.h`).
pub const TOKEN_INFO_USER: u32 = 1;
pub const TOKEN_INFO_GROUPS: u32 = 2;
pub const TOKEN_INFO_PRIVILEGES: u32 = 3;
pub const TOKEN_INFO_OWNER: u32 = 4;
pub const TOKEN_INFO_PRIMARY_GROUP: u32 = 5;
pub const TOKEN_INFO_TYPE: u32 = 8;
pub const TOKEN_INFO_IMPERSONATION_LEVEL: u32 = 9;
pub const TOKEN_INFO_STATISTICS: u32 = 10;
pub const TOKEN_INFO_ELEVATION_TYPE: u32 = 18;
pub const TOKEN_INFO_ELEVATION: u32 = 20;
pub const TOKEN_INFO_INTEGRITY_LEVEL: u32 = 25;

/// `TOKEN_ELEVATION_TYPE` values.
pub const TOKEN_ELEVATION_TYPE_DEFAULT: u32 = 1;
pub const TOKEN_ELEVATION_TYPE_FULL: u32 = 2;
pub const TOKEN_ELEVATION_TYPE_LIMITED: u32 = 3;

/// `IsTextUnicode` flags (`winnt.h`).
pub const IS_TEXT_UNICODE_ASCII16: u32 = 0x0001;
pub const IS_TEXT_UNICODE_STATISTICS: u32 = 0x0002;
pub const IS_TEXT_UNICODE_CONTROLS: u32 = 0x0004;
pub const IS_TEXT_UNICODE_SIGNATURE: u32 = 0x0008;
pub const IS_TEXT_UNICODE_REVERSE_ASCII16: u32 = 0x0010;
pub const IS_TEXT_UNICODE_REVERSE_STATISTICS: u32 = 0x0020;
pub const IS_TEXT_UNICODE_REVERSE_CONTROLS: u32 = 0x0040;
pub const IS_TEXT_UNICODE_REVERSE_SIGNATURE: u32 = 0x0080;
pub const IS_TEXT_UNICODE_ILLEGAL_CHARS: u32 = 0x0100;
pub const IS_TEXT_UNICODE_ODD_LENGTH: u32 = 0x0200;
pub const IS_TEXT_UNICODE_DBCS_LEADBYTE: u32 = 0x0400;
pub const IS_TEXT_UNICODE_NULL_BYTES: u32 = 0x1000;
pub const IS_TEXT_UNICODE_UNICODE_MASK: u32 = 0x000F;
pub const IS_TEXT_UNICODE_REVERSE_MASK: u32 = 0x00F0;
pub const IS_TEXT_UNICODE_NOT_UNICODE_MASK: u32 = 0x0F00;
pub const IS_TEXT_UNICODE_NOT_ASCII_MASK: u32 = 0xF000;

/// Service Control Manager handle type (`SC_HANDLE`).
pub type ScHandle = u64;

/// SCM access rights and service states.
pub const SC_MANAGER_CONNECT: u32 = 0x0001;
pub const SC_MANAGER_ALL_ACCESS: u32 = 0x000F_003F;
pub const SERVICE_QUERY_STATUS: u32 = 0x0004;
pub const SERVICE_ALL_ACCESS: u32 = 0x000F_01FF;
pub const SERVICE_STOPPED: u32 = 1;
pub const SERVICE_START_PENDING: u32 = 2;
pub const SERVICE_STOP_PENDING: u32 = 3;
pub const SERVICE_RUNNING: u32 = 4;

/// Complete list of `advapi32.dll` imports covered by this compatibility module.
pub const COVERED_ADVAPI32_EXPORTS: &[&str] = &[
    "RegOpenKeyExA",
    "RegOpenKeyExW",
    "RegOpenKeyA",
    "RegOpenKeyW",
    "RegCreateKeyA",
    "RegCreateKeyW",
    "RegCreateKeyExA",
    "RegCreateKeyExW",
    "RegQueryValueExA",
    "RegQueryValueA",
    "RegQueryValueW",
    "RegSetValueExA",
    "RegSetValueExW",
    "RegSetValueA",
    "RegSetValueW",
    "RegDeleteKeyA",
    "RegDeleteKeyW",
    "RegDeleteValueA",
    "RegDeleteValueW",
    "RegEnumKeyA",
    "RegEnumKeyW",
    "RegEnumKeyExA",
    "RegEnumValueA",
    "RegFlushKey",
    "RegGetKeySecurity",
    "RegSetKeySecurity",
    "RegSaveKeyW",
    "RegSaveKeyExW",
    "RegRestoreKeyW",
    "RegLoadKeyW",
    "RegUnLoadKeyW",
    "RegConnectRegistryW",
    "OpenProcessToken",
    "OpenThreadToken",
    "GetTokenInformation",
    "LookupPrivilegeValueW",
    "LookupPrivilegeValueA",
    "LookupPrivilegeNameW",
    "AdjustTokenPrivileges",
    "InitializeSecurityDescriptor",
    "InitializeAcl",
    "AddAccessAllowedAce",
    "AddAccessDeniedAce",
    "SetSecurityDescriptorDacl",
    "SetSecurityDescriptorOwner",
    "SetSecurityDescriptorGroup",
    "GetSecurityDescriptorDacl",
    "GetSecurityDescriptorOwner",
    "GetUserNameW",
    "GetUserNameA",
    "IsTextUnicode",
    "OpenSCManagerW",
    "OpenServiceW",
    "QueryServiceStatus",
    "CloseServiceHandle",
];

// ============================================================================
// Registry Key Permissions Dialog Spec (used by regedit ACL editing)
// ============================================================================

const WS_CHILD_VISIBLE: u32 = 0x5000_0000;
const WS_TABSTOP_VISIBLE: u32 = 0x5001_0000;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const LBS_NOTIFY_BORDER: u32 = 0x0080_0001;

pub const IDD_REGEDIT_PERMISSIONS: u32 = 2100;
pub const IDC_PERM_KEY_PATH: u32 = 2101;
pub const IDC_PERM_PRINCIPALS_LIST: u32 = 2102;
pub const IDC_PERM_ADD_BTN: u32 = 2103;
pub const IDC_PERM_REMOVE_BTN: u32 = 2104;
pub const IDC_PERM_FULL_ALLOW: u32 = 2105;
pub const IDC_PERM_FULL_DENY: u32 = 2106;
pub const IDC_PERM_READ_ALLOW: u32 = 2107;
pub const IDC_PERM_READ_DENY: u32 = 2108;
pub const IDC_PERM_OWNER_TEXT: u32 = 2109;
pub const IDC_PERM_OK: u32 = 1;
pub const IDC_PERM_CANCEL: u32 = 2;

const REGEDIT_PERMISSIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PERM_KEY_PATH,
        class_name: "STATIC",
        text: "Key:",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 226,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERM_OWNER_TEXT,
        class_name: "STATIC",
        text: "Owner: BUILTIN\\Administrators",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 20,
        cx: 226,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERM_PRINCIPALS_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_TABSTOP_VISIBLE | LBS_NOTIFY_BORDER,
        ex_style: 0x0000_0200,
        x: 7,
        y: 34,
        cx: 226,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_PERM_ADD_BTN,
        class_name: "BUTTON",
        text: "&Add...",
        style: WS_TABSTOP_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 127,
        y: 102,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERM_REMOVE_BTN,
        class_name: "BUTTON",
        text: "&Remove",
        style: WS_TABSTOP_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 102,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERM_FULL_ALLOW,
        class_name: "BUTTON",
        text: "Full Control (Allow)",
        style: WS_TABSTOP_VISIBLE | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 124,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERM_FULL_DENY,
        class_name: "BUTTON",
        text: "Full Control (Deny)",
        style: WS_TABSTOP_VISIBLE | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 124,
        y: 124,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERM_READ_ALLOW,
        class_name: "BUTTON",
        text: "Read (Allow)",
        style: WS_TABSTOP_VISIBLE | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 138,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERM_READ_DENY,
        class_name: "BUTTON",
        text: "Read (Deny)",
        style: WS_TABSTOP_VISIBLE | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 124,
        y: 138,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PERM_OK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_TABSTOP_VISIBLE | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 127,
        y: 158,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERM_CANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_TABSTOP_VISIBLE | BS_PUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 158,
        cx: 50,
        cy: 14,
    },
];

/// Authentic Win32 Registry Permissions dialog template for `regedit.exe`.
pub const REGEDIT_PERMISSIONS_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_REGEDIT_PERMISSIONS,
    title: "Permissions",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C8,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 179,
    controls: REGEDIT_PERMISSIONS_CONTROLS,
};

// ============================================================================
// Windows-1252 (CP_ACP) and UTF-16LE Codepage Conversion
// ============================================================================

/// Windows-1252 mapping for bytes `0x80..=0x9F`.
const CP1252_HIGH_CTRL: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

/// Decodes a Windows-1252 byte slice into a Rust `String`.
pub fn decode_cp1252(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if (0x80..=0x9F).contains(&b) {
            out.push(CP1252_HIGH_CTRL[(b - 0x80) as usize]);
        } else {
            out.push(b as char);
        }
    }
    out
}

/// Decodes a NUL-terminated (or unterminated) Windows-1252 byte slice.
pub fn decode_cp1252_nul(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    decode_cp1252(&bytes[..end])
}

/// Encodes a Rust `&str` to Windows-1252 bytes (unmappable chars become `b'?'`).
pub fn encode_cp1252(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for ch in s.chars() {
        let cp = ch as u32;
        if cp < 0x80 || (0xA0..=0xFF).contains(&cp) {
            out.push(cp as u8);
        } else if let Some(idx) = CP1252_HIGH_CTRL.iter().position(|&c| c == ch) {
            out.push(0x80 + idx as u8);
        } else {
            out.push(b'?');
        }
    }
    out
}

/// Encodes a Rust `&str` to NUL-terminated Windows-1252 bytes.
pub fn encode_cp1252_nul(s: &str) -> Vec<u8> {
    let mut out = encode_cp1252(s);
    out.push(0);
    out
}

/// Encodes a Rust `&str` to NUL-terminated UTF-16LE bytes.
pub fn encode_utf16le_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Decodes a UTF-16LE byte slice up to the first NUL code unit.
pub fn decode_utf16le_nul(bytes: &[u8]) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }
    let mut units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    if let Some(pos) = units.iter().position(|&u| u == 0) {
        units.truncate(pos);
    }
    Some(String::from_utf16_lossy(&units))
}

fn decode_multi_sz_cp1252(bytes: &[u8]) -> Vec<String> {
    let mut items = Vec::new();
    let mut cur = Vec::new();
    for &b in bytes {
        if b == 0 {
            if cur.is_empty() {
                break;
            }
            items.push(decode_cp1252(&cur));
            cur.clear();
        } else {
            cur.push(b);
        }
    }
    if !cur.is_empty() {
        items.push(decode_cp1252(&cur));
    }
    items
}

fn encode_multi_sz_cp1252(items: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    for item in items {
        out.extend_from_slice(&encode_cp1252(item));
        out.push(0);
    }
    out.push(0);
    out
}

fn encode_multi_sz_utf16le(items: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    for item in items {
        for unit in item.encode_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn ensure_utf16le_nul(bytes: &[u8]) -> Vec<u8> {
    let mut out = bytes.to_vec();
    if out.len() % 2 != 0 {
        out.push(0);
    }
    let has_nul = out.len() >= 2 && out[out.len() - 2] == 0 && out[out.len() - 1] == 0;
    if !has_nul {
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    out
}

// ============================================================================
// Privilege Name <-> LUID Table (LookupPrivilegeValueW / LookupPrivilegeNameW)
// ============================================================================

const PRIVILEGE_TABLE: &[(&str, u32)] = &[
    ("SeCreateTokenPrivilege", 2),
    ("SeAssignPrimaryTokenPrivilege", 3),
    ("SeLockMemoryPrivilege", 4),
    ("SeIncreaseQuotaPrivilege", 5),
    ("SeMachineAccountPrivilege", 6),
    ("SeTcbPrivilege", SE_TCB_PRIVILEGE),
    ("SeSecurityPrivilege", SE_SECURITY_PRIVILEGE),
    ("SeTakeOwnershipPrivilege", 9),
    ("SeLoadDriverPrivilege", 10),
    ("SeSystemProfilePrivilege", 11),
    ("SeSystemtimePrivilege", 12),
    ("SeProfileSingleProcessPrivilege", 13),
    ("SeIncreaseBasePriorityPrivilege", 14),
    ("SeCreatePagefilePrivilege", 15),
    ("SeCreatePermanentPrivilege", 16),
    ("SeBackupPrivilege", SE_BACKUP_PRIVILEGE),
    ("SeRestorePrivilege", SE_RESTORE_PRIVILEGE),
    ("SeShutdownPrivilege", SE_SHUTDOWN_PRIVILEGE),
    ("SeDebugPrivilege", SE_DEBUG_PRIVILEGE),
    ("SeAuditPrivilege", 21),
    ("SeSystemEnvironmentPrivilege", 22),
    ("SeChangeNotifyPrivilege", SE_CHANGE_NOTIFY_PRIVILEGE),
    ("SeRemoteShutdownPrivilege", 24),
    ("SeUndockPrivilege", 25),
    ("SeSyncAgentPrivilege", 26),
    ("SeEnableDelegationPrivilege", 27),
    ("SeManageVolumePrivilege", 28),
    ("SeImpersonatePrivilege", SE_IMPERSONATE_PRIVILEGE),
    ("SeCreateGlobalPrivilege", 30),
    ("SeTrustedCredManAccessPrivilege", 31),
    ("SeRelabelPrivilege", 32),
    ("SeIncreaseWorkingSetPrivilege", 33),
    ("SeTimeZonePrivilege", 34),
    ("SeCreateSymbolicLinkPrivilege", 35),
];

/// `LookupPrivilegeValueW`: resolves a Windows privilege name to its `LUID`.
pub fn LookupPrivilegeValueW(_system_name: Option<&str>, name: &str) -> Result<Luid, u32> {
    for &(priv_name, low_part) in PRIVILEGE_TABLE {
        if priv_name.eq_ignore_ascii_case(name) {
            return Ok(Luid::new(low_part, 0));
        }
    }
    Err(ERROR_NO_SUCH_PRIVILEGE)
}

/// `LookupPrivilegeValueA`: ANSI wrapper around `LookupPrivilegeValueW`.
pub fn LookupPrivilegeValueA(system_name: Option<&[u8]>, name: &[u8]) -> Result<Luid, u32> {
    let sys = system_name.map(decode_cp1252_nul);
    let priv_name = decode_cp1252_nul(name);
    LookupPrivilegeValueW(sys.as_deref(), &priv_name)
}

/// `LookupPrivilegeNameW`: resolves a `LUID` back to its canonical privilege name.
pub fn LookupPrivilegeNameW(_system_name: Option<&str>, luid: Luid) -> Result<&'static str, u32> {
    if luid.high_part != 0 {
        return Err(ERROR_NO_SUCH_PRIVILEGE);
    }
    for &(priv_name, low_part) in PRIVILEGE_TABLE {
        if low_part == luid.low_part {
            return Ok(priv_name);
        }
    }
    Err(ERROR_NO_SUCH_PRIVILEGE)
}

// ============================================================================
// Binary ACL and SECURITY_DESCRIPTOR (C-ABI Wire Format)
// ============================================================================

/// Win32 `ACL` with capacity limit, revision, and canonical binary wire layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BinaryAcl {
    pub revision: u8,
    pub capacity: u16,
    pub aces: Vec<Ace>,
}

impl BinaryAcl {
    /// `InitializeAcl`: creates an empty ACL with the given byte capacity and revision.
    pub fn initialize(acl_length: u32, acl_revision: u32) -> Result<Self, u32> {
        if acl_revision != ACL_REVISION && acl_revision != ACL_REVISION_DS {
            return Err(ERROR_UNKNOWN_REVISION);
        }
        if (acl_length as usize) < ACL_HEADER_SIZE {
            return Err(ERROR_INSUFFICIENT_BUFFER);
        }
        if (acl_length as usize) > MAX_ACL_SIZE {
            return Err(ERROR_INVALID_PARAMETER);
        }
        // Win32 aligns ACL size down to a 4-byte boundary.
        let aligned = (acl_length & !3) as u16;
        if (aligned as usize) < ACL_HEADER_SIZE {
            return Err(ERROR_INSUFFICIENT_BUFFER);
        }
        Ok(Self {
            revision: acl_revision as u8,
            capacity: aligned,
            aces: Vec::new(),
        })
    }

    /// Computes the serialized byte length of a single ACE (`ACCESS_ALLOWED_ACE` / `ACCESS_DENIED_ACE`).
    pub fn ace_wire_size(ace: &Ace) -> usize {
        // 4-byte ACE_HEADER + 4-byte ACCESS_MASK + SID bytes, padded to 4-byte alignment.
        let raw = 8 + ace.sid.to_bytes().len();
        (raw + 3) & !3
    }

    /// Returns the number of bytes currently used by the header and all ACEs.
    pub fn used_bytes(&self) -> usize {
        ACL_HEADER_SIZE + self.aces.iter().map(Self::ace_wire_size).sum::<usize>()
    }

    /// Appends an ACE if it fits within the initialized ACL buffer capacity.
    pub fn add_ace(&mut self, ace_revision: u32, ace: Ace) -> u32 {
        if ace_revision != ACL_REVISION && ace_revision != ACL_REVISION_DS {
            return ERROR_UNKNOWN_REVISION;
        }
        if ace.sid.revision != 1 || ace.sid.sub_authorities.len() > 15 {
            return ERROR_INVALID_SID;
        }
        let needed = self.used_bytes() + Self::ace_wire_size(&ace);
        if needed > self.capacity as usize {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        self.aces.push(ace);
        ERROR_SUCCESS
    }

    /// `AddAccessAllowedAce`: appends an `ACCESS_ALLOWED_ACE`.
    pub fn add_access_allowed_ace(&mut self, ace_revision: u32, access_mask: u32, sid: Sid) -> u32 {
        self.add_ace(ace_revision, Ace::access_allowed(sid, access_mask))
    }

    /// `AddAccessDeniedAce`: appends an `ACCESS_DENIED_ACE`.
    pub fn add_access_denied_ace(&mut self, ace_revision: u32, access_mask: u32, sid: Sid) -> u32 {
        self.add_ace(ace_revision, Ace::access_denied(sid, access_mask))
    }

    /// Serializes the ACL into the canonical Windows `ACL` + `ACE` byte layout.
    pub fn to_bytes(&self) -> Vec<u8> {
        let total_size = self.capacity as usize;
        let mut out = vec![0u8; total_size];
        out[0] = self.revision;
        out[1] = 0; // Sbz1
        out[2..4].copy_from_slice(&self.capacity.to_le_bytes());
        out[4..6].copy_from_slice(&(self.aces.len() as u16).to_le_bytes());
        out[6..8].copy_from_slice(&0u16.to_le_bytes());

        let mut offset = ACL_HEADER_SIZE;
        for ace in &self.aces {
            let sid_bytes = ace.sid.to_bytes();
            let ace_size = Self::ace_wire_size(ace);
            out[offset] = ace.ace_type;
            out[offset + 1] = ace.flags;
            out[offset + 2..offset + 4].copy_from_slice(&(ace_size as u16).to_le_bytes());
            out[offset + 4..offset + 8].copy_from_slice(&ace.access_mask.to_le_bytes());
            out[offset + 8..offset + 8 + sid_bytes.len()].copy_from_slice(&sid_bytes);
            offset += ace_size;
        }
        out
    }

    /// Parses a Windows binary `ACL` buffer back into a `BinaryAcl`.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, u32> {
        if bytes.len() < ACL_HEADER_SIZE {
            return Err(ERROR_INVALID_ACL);
        }
        let revision = bytes[0];
        if revision != ACL_REVISION as u8 && revision != ACL_REVISION_DS as u8 {
            return Err(ERROR_INVALID_ACL);
        }
        let acl_size = u16::from_le_bytes([bytes[2], bytes[3]]) as usize;
        let ace_count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
        if acl_size < ACL_HEADER_SIZE || acl_size > bytes.len() {
            return Err(ERROR_INVALID_ACL);
        }
        let mut offset = ACL_HEADER_SIZE;
        let mut aces = Vec::with_capacity(ace_count);
        for _ in 0..ace_count {
            if offset + 8 > acl_size {
                return Err(ERROR_INVALID_ACL);
            }
            let ace_type = bytes[offset];
            let flags = bytes[offset + 1];
            let ace_size = u16::from_le_bytes([bytes[offset + 2], bytes[offset + 3]]) as usize;
            if ace_size < 16 || offset + ace_size > acl_size {
                return Err(ERROR_INVALID_ACL);
            }
            let access_mask = u32::from_le_bytes([
                bytes[offset + 4],
                bytes[offset + 5],
                bytes[offset + 6],
                bytes[offset + 7],
            ]);
            let sid = Sid::from_bytes(&bytes[offset + 8..offset + ace_size])
                .map_err(|_| ERROR_INVALID_ACL)?;
            if ace_type != ACCESS_ALLOWED_ACE_TYPE && ace_type != ACCESS_DENIED_ACE_TYPE {
                return Err(ERROR_INVALID_ACL);
            }
            aces.push(Ace {
                ace_type,
                flags,
                access_mask,
                sid,
            });
            offset += ace_size;
        }
        Ok(Self {
            revision,
            capacity: acl_size as u16,
            aces,
        })
    }

    /// Converts to `crate::advapi32_hot::Acl` for `SecurityStore::AccessCheck`.
    pub fn to_hot_acl(&self) -> Acl {
        Acl::new(self.aces.clone())
    }
}

/// Win32 `SECURITY_DESCRIPTOR` with control flags, owner/group SIDs, DACL/SACL,
/// and self-relative binary wire serialization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BinarySecurityDescriptor {
    pub revision: u8,
    pub control: u16,
    pub owner: Option<Sid>,
    pub group: Option<Sid>,
    pub dacl: Option<BinaryAcl>,
    pub sacl: Option<BinaryAcl>,
}

impl BinarySecurityDescriptor {
    /// `InitializeSecurityDescriptor`: creates an empty revision-1 descriptor.
    pub fn initialize(revision: u32) -> Result<Self, u32> {
        if revision != SECURITY_DESCRIPTOR_REVISION {
            return Err(ERROR_UNKNOWN_REVISION);
        }
        Ok(Self {
            revision: SECURITY_DESCRIPTOR_REVISION as u8,
            control: 0,
            owner: None,
            group: None,
            dacl: None,
            sacl: None,
        })
    }

    /// `SetSecurityDescriptorDacl`: sets or clears the DACL and updates control flags.
    pub fn set_dacl(
        &mut self,
        dacl_present: bool,
        dacl: Option<BinaryAcl>,
        dacl_defaulted: bool,
    ) -> u32 {
        if self.revision != SECURITY_DESCRIPTOR_REVISION as u8 {
            return ERROR_UNKNOWN_REVISION;
        }
        if (self.control & SE_SELF_RELATIVE) != 0 {
            return ERROR_INVALID_SECURITY_DESCR;
        }
        if dacl_present {
            self.control |= SE_DACL_PRESENT;
            if dacl_defaulted {
                self.control |= SE_DACL_DEFAULTED;
            } else {
                self.control &= !SE_DACL_DEFAULTED;
            }
            self.dacl = dacl;
        } else {
            self.control &= !(SE_DACL_PRESENT | SE_DACL_DEFAULTED);
            self.dacl = None;
        }
        ERROR_SUCCESS
    }

    /// `SetSecurityDescriptorOwner`: sets or clears the owner SID.
    pub fn set_owner(&mut self, owner: Option<Sid>, owner_defaulted: bool) -> u32 {
        if self.revision != SECURITY_DESCRIPTOR_REVISION as u8 {
            return ERROR_UNKNOWN_REVISION;
        }
        if (self.control & SE_SELF_RELATIVE) != 0 {
            return ERROR_INVALID_SECURITY_DESCR;
        }
        if let Some(ref sid) = owner {
            if sid.revision != 1 || sid.sub_authorities.len() > 15 {
                return ERROR_INVALID_SID;
            }
        }
        self.owner = owner;
        if owner_defaulted {
            self.control |= SE_OWNER_DEFAULTED;
        } else {
            self.control &= !SE_OWNER_DEFAULTED;
        }
        ERROR_SUCCESS
    }

    /// `SetSecurityDescriptorGroup`: sets or clears the primary group SID.
    pub fn set_group(&mut self, group: Option<Sid>, group_defaulted: bool) -> u32 {
        if self.revision != SECURITY_DESCRIPTOR_REVISION as u8 {
            return ERROR_UNKNOWN_REVISION;
        }
        if (self.control & SE_SELF_RELATIVE) != 0 {
            return ERROR_INVALID_SECURITY_DESCR;
        }
        if let Some(ref sid) = group {
            if sid.revision != 1 || sid.sub_authorities.len() > 15 {
                return ERROR_INVALID_SID;
            }
        }
        self.group = group;
        if group_defaulted {
            self.control |= SE_GROUP_DEFAULTED;
        } else {
            self.control &= !SE_GROUP_DEFAULTED;
        }
        ERROR_SUCCESS
    }

    /// `GetSecurityDescriptorDacl`: returns `(dacl_present, dacl_ref, dacl_defaulted)`.
    pub fn get_dacl(&self) -> (bool, Option<&BinaryAcl>, bool) {
        let present = (self.control & SE_DACL_PRESENT) != 0;
        let defaulted = (self.control & SE_DACL_DEFAULTED) != 0;
        (present, if present { self.dacl.as_ref() } else { None }, defaulted)
    }

    /// `GetSecurityDescriptorOwner`: returns `(owner_ref, owner_defaulted)`.
    pub fn get_owner(&self) -> (Option<&Sid>, bool) {
        (self.owner.as_ref(), (self.control & SE_OWNER_DEFAULTED) != 0)
    }

    /// Serializes into a canonical Windows `SECURITY_DESCRIPTOR_RELATIVE` byte buffer.
    pub fn to_self_relative_bytes(&self) -> Vec<u8> {
        let mut out = vec![0u8; SECURITY_DESCRIPTOR_MIN_LENGTH];
        let control = self.control | SE_SELF_RELATIVE;
        out[0] = self.revision;
        out[1] = 0;
        out[2..4].copy_from_slice(&control.to_le_bytes());

        let sacl_off = if let Some(ref sacl) = self.sacl {
            let off = out.len() as u32;
            out.extend_from_slice(&sacl.to_bytes());
            pad_to_4(&mut out);
            off
        } else {
            0u32
        };

        let dacl_off = if (self.control & SE_DACL_PRESENT) != 0 {
            if let Some(ref dacl) = self.dacl {
                let off = out.len() as u32;
                out.extend_from_slice(&dacl.to_bytes());
                pad_to_4(&mut out);
                off
            } else {
                0u32
            }
        } else {
            0u32
        };

        let owner_off = if let Some(ref owner) = self.owner {
            let off = out.len() as u32;
            out.extend_from_slice(&owner.to_bytes());
            pad_to_4(&mut out);
            off
        } else {
            0u32
        };

        let group_off = if let Some(ref group) = self.group {
            let off = out.len() as u32;
            out.extend_from_slice(&group.to_bytes());
            pad_to_4(&mut out);
            off
        } else {
            0u32
        };

        out[4..8].copy_from_slice(&owner_off.to_le_bytes());
        out[8..12].copy_from_slice(&group_off.to_le_bytes());
        out[12..16].copy_from_slice(&sacl_off.to_le_bytes());
        out[16..20].copy_from_slice(&dacl_off.to_le_bytes());
        out
    }

    /// Parses a self-relative `SECURITY_DESCRIPTOR_RELATIVE` byte buffer.
    pub fn from_self_relative_bytes(bytes: &[u8]) -> Result<Self, u32> {
        if bytes.len() < SECURITY_DESCRIPTOR_MIN_LENGTH {
            return Err(ERROR_INVALID_SECURITY_DESCR);
        }
        let revision = bytes[0];
        if revision != SECURITY_DESCRIPTOR_REVISION as u8 {
            return Err(ERROR_UNKNOWN_REVISION);
        }
        let control = u16::from_le_bytes([bytes[2], bytes[3]]);
        let owner_off = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
        let group_off = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
        let sacl_off = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
        let dacl_off = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) as usize;

        let owner = if owner_off != 0 {
            if owner_off >= bytes.len() {
                return Err(ERROR_INVALID_SECURITY_DESCR);
            }
            Some(Sid::from_bytes(&bytes[owner_off..]).map_err(|_| ERROR_INVALID_SECURITY_DESCR)?)
        } else {
            None
        };

        let group = if group_off != 0 {
            if group_off >= bytes.len() {
                return Err(ERROR_INVALID_SECURITY_DESCR);
            }
            Some(Sid::from_bytes(&bytes[group_off..]).map_err(|_| ERROR_INVALID_SECURITY_DESCR)?)
        } else {
            None
        };

        let sacl = if sacl_off != 0 {
            if sacl_off >= bytes.len() {
                return Err(ERROR_INVALID_SECURITY_DESCR);
            }
            Some(
                BinaryAcl::from_bytes(&bytes[sacl_off..])
                    .map_err(|_| ERROR_INVALID_SECURITY_DESCR)?,
            )
        } else {
            None
        };

        let dacl = if dacl_off != 0 {
            if dacl_off >= bytes.len() {
                return Err(ERROR_INVALID_SECURITY_DESCR);
            }
            Some(
                BinaryAcl::from_bytes(&bytes[dacl_off..])
                    .map_err(|_| ERROR_INVALID_SECURITY_DESCR)?,
            )
        } else {
            None
        };

        Ok(Self {
            revision,
            control,
            owner,
            group,
            dacl,
            sacl,
        })
    }

    /// Converts to `crate::advapi32_hot::SecurityDescriptor` for `AccessCheck`.
    pub fn to_security_descriptor(&self) -> SecurityDescriptor {
        let dacl = if (self.control & SE_DACL_PRESENT) != 0 {
            self.dacl.as_ref().map(BinaryAcl::to_hot_acl)
        } else {
            None
        };
        SecurityDescriptor {
            owner: self.owner.clone(),
            group: self.group.clone(),
            dacl,
        }
    }
}

fn pad_to_4(buf: &mut Vec<u8>) {
    while buf.len() % 4 != 0 {
        buf.push(0);
    }
}

/// Free-function Win32 wrapper: `InitializeSecurityDescriptor`.
pub fn InitializeSecurityDescriptor(revision: u32) -> Result<BinarySecurityDescriptor, u32> {
    BinarySecurityDescriptor::initialize(revision)
}

/// Free-function Win32 wrapper: `InitializeAcl`.
pub fn InitializeAcl(acl_length: u32, acl_revision: u32) -> Result<BinaryAcl, u32> {
    BinaryAcl::initialize(acl_length, acl_revision)
}

/// Free-function Win32 wrapper: `SetSecurityDescriptorDacl`.
pub fn SetSecurityDescriptorDacl(
    sd: &mut BinarySecurityDescriptor,
    dacl_present: bool,
    dacl: Option<BinaryAcl>,
    dacl_defaulted: bool,
) -> u32 {
    sd.set_dacl(dacl_present, dacl, dacl_defaulted)
}

/// Free-function Win32 wrapper: `SetSecurityDescriptorOwner`.
pub fn SetSecurityDescriptorOwner(
    sd: &mut BinarySecurityDescriptor,
    owner: Option<Sid>,
    owner_defaulted: bool,
) -> u32 {
    sd.set_owner(owner, owner_defaulted)
}

// ============================================================================
// Binary TOKEN_PRIVILEGES and GetTokenInformation C-ABI Marshalling
// ============================================================================

/// Parses a Win32 `TOKEN_PRIVILEGES` binary struct:
/// `u32 PrivilegeCount` followed by `PrivilegeCount` 12-byte `LUID_AND_ATTRIBUTES` records.
pub fn parse_token_privileges_bytes(bytes: &[u8]) -> Result<Vec<LuidAndAttributes>, u32> {
    if bytes.len() < 4 {
        return Err(ERROR_INVALID_PARAMETER);
    }
    let count = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let required = 4usize.checked_add(count.checked_mul(12).ok_or(ERROR_INVALID_PARAMETER)?)
        .ok_or(ERROR_INVALID_PARAMETER)?;
    if bytes.len() < required {
        return Err(ERROR_INVALID_PARAMETER);
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let off = 4 + i * 12;
        let low = u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]);
        let high =
            i32::from_le_bytes([bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]]);
        let attrs =
            u32::from_le_bytes([bytes[off + 8], bytes[off + 9], bytes[off + 10], bytes[off + 11]]);
        out.push(LuidAndAttributes {
            luid: Luid::new(low, high),
            attributes: attrs,
        });
    }
    Ok(out)
}

/// Serializes `TOKEN_PRIVILEGES` into its canonical Win32 C-ABI byte layout.
pub fn serialize_token_privileges_bytes(privs: &[LuidAndAttributes]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + privs.len() * 12);
    out.extend_from_slice(&(privs.len() as u32).to_le_bytes());
    for p in privs {
        out.extend_from_slice(&p.luid.low_part.to_le_bytes());
        out.extend_from_slice(&p.luid.high_part.to_le_bytes());
        out.extend_from_slice(&p.attributes.to_le_bytes());
    }
    out
}

/// Serializes a single `SID_AND_ATTRIBUTES` plus trailing SID payload (32-bit pointer layout).
/// The first 4 bytes hold the byte offset from the start of the buffer to the SID payload.
fn serialize_sid_and_attributes_32(sid: &Sid, attributes: u32) -> Vec<u8> {
    let sid_bytes = sid.to_bytes();
    let mut out = Vec::with_capacity(8 + sid_bytes.len());
    out.extend_from_slice(&8u32.to_le_bytes()); // offset/ptr to SID
    out.extend_from_slice(&attributes.to_le_bytes());
    out.extend_from_slice(&sid_bytes);
    out
}

/// Serializes `TOKEN_GROUPS` in 32-bit C-ABI layout (`u32 GroupCount` + entries + SIDs).
fn serialize_token_groups_32(groups: &[crate::advapi32_hot::SidAndAttributes]) -> Vec<u8> {
    let header_len = 4 + groups.len() * 8;
    let mut out = vec![0u8; header_len];
    out[0..4].copy_from_slice(&(groups.len() as u32).to_le_bytes());
    for (i, g) in groups.iter().enumerate() {
        let sid_off = out.len() as u32;
        let entry_off = 4 + i * 8;
        out[entry_off..entry_off + 4].copy_from_slice(&sid_off.to_le_bytes());
        out[entry_off + 4..entry_off + 8].copy_from_slice(&g.attributes.to_le_bytes());
        out.extend_from_slice(&g.sid.to_bytes());
        pad_to_4(&mut out);
    }
    out
}

// ============================================================================
// IsTextUnicode (Authentic Win32 RtlIsTextUnicode heuristics)
// ============================================================================

/// `IsTextUnicode`: determines whether a buffer is likely UTF-16LE/BE text.
/// Returns `(is_unicode, matched_flags)` matching Win32 `advapi32!IsTextUnicode`.
pub fn IsTextUnicode(bytes: &[u8], requested_flags: u32) -> (bool, u32) {
    let mask = if requested_flags == 0 {
        IS_TEXT_UNICODE_UNICODE_MASK
            | IS_TEXT_UNICODE_REVERSE_MASK
            | IS_TEXT_UNICODE_NOT_UNICODE_MASK
            | IS_TEXT_UNICODE_NOT_ASCII_MASK
    } else {
        requested_flags
    };

    if bytes.len() < 2 {
        let mut out = 0u32;
        if (bytes.len() % 2 != 0) && (mask & IS_TEXT_UNICODE_ODD_LENGTH) != 0 {
            out |= IS_TEXT_UNICODE_ODD_LENGTH;
        }
        return (false, out);
    }

    let mut result_flags = 0u32;
    let odd_len = bytes.len() % 2 != 0;
    if odd_len && (mask & IS_TEXT_UNICODE_ODD_LENGTH) != 0 {
        result_flags |= IS_TEXT_UNICODE_ODD_LENGTH;
    }

    let pair_count = bytes.len() / 2;
    let mut le_units = Vec::with_capacity(pair_count);
    for chunk in bytes[..pair_count * 2].chunks_exact(2) {
        le_units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
    }

    // BOM checks.
    if (mask & IS_TEXT_UNICODE_SIGNATURE) != 0 && le_units[0] == 0xFEFF {
        result_flags |= IS_TEXT_UNICODE_SIGNATURE;
    }
    if (mask & IS_TEXT_UNICODE_REVERSE_SIGNATURE) != 0 && le_units[0] == 0xFFFE {
        result_flags |= IS_TEXT_UNICODE_REVERSE_SIGNATURE;
    }

    // Null byte check.
    if (mask & IS_TEXT_UNICODE_NULL_BYTES) != 0 && bytes.contains(&0) {
        result_flags |= IS_TEXT_UNICODE_NULL_BYTES;
    }

    // ASCII16 (all code units in 0x0001..=0x007F) and REVERSE_ASCII16.
    let mut all_ascii16 = true;
    let mut all_rev_ascii16 = true;
    let mut has_le_ctrl = false;
    let mut has_be_ctrl = false;
    let mut has_illegal = false;
    let mut low_byte_zero = 0usize;
    let mut high_byte_zero = 0usize;

    for (idx, &u) in le_units.iter().enumerate() {
        let lo = (u & 0x00FF) as u8;
        let hi = (u >> 8) as u8;
        if hi == 0 {
            high_byte_zero += 1;
        }
        if lo == 0 {
            low_byte_zero += 1;
        }
        if hi != 0 || lo == 0 || lo > 0x7F {
            all_ascii16 = false;
        }
        if lo != 0 || hi == 0 || hi > 0x7F {
            all_rev_ascii16 = false;
        }
        if matches!(u, 0x000D | 0x000A | 0x0009 | 0x0020 | 0x3000) {
            has_le_ctrl = true;
        }
        if matches!(u, 0x0D00 | 0x0A00 | 0x0900 | 0x2000) {
            has_be_ctrl = true;
        }
        if u == 0xFFFF || (idx > 0 && u == 0xFFFE) || u == 0x0000 {
            has_illegal = true;
        }
    }

    if (mask & IS_TEXT_UNICODE_ASCII16) != 0 && all_ascii16 {
        result_flags |= IS_TEXT_UNICODE_ASCII16;
    }
    if (mask & IS_TEXT_UNICODE_REVERSE_ASCII16) != 0 && all_rev_ascii16 {
        result_flags |= IS_TEXT_UNICODE_REVERSE_ASCII16;
    }
    if (mask & IS_TEXT_UNICODE_CONTROLS) != 0 && has_le_ctrl {
        result_flags |= IS_TEXT_UNICODE_CONTROLS;
    }
    if (mask & IS_TEXT_UNICODE_REVERSE_CONTROLS) != 0 && has_be_ctrl {
        result_flags |= IS_TEXT_UNICODE_REVERSE_CONTROLS;
    }
    if (mask & IS_TEXT_UNICODE_ILLEGAL_CHARS) != 0 && has_illegal {
        result_flags |= IS_TEXT_UNICODE_ILLEGAL_CHARS;
    }

    // Statistical distribution check: UTF-16LE Latin text has far more zero high bytes
    // than zero low bytes (and vice versa for UTF-16BE).
    if (mask & IS_TEXT_UNICODE_STATISTICS) != 0
        && pair_count >= 2
        && high_byte_zero * 3 >= pair_count * 2
        && high_byte_zero > low_byte_zero * 2
    {
        result_flags |= IS_TEXT_UNICODE_STATISTICS;
    }
    if (mask & IS_TEXT_UNICODE_REVERSE_STATISTICS) != 0
        && pair_count >= 2
        && low_byte_zero * 3 >= pair_count * 2
        && low_byte_zero > high_byte_zero * 2
    {
        result_flags |= IS_TEXT_UNICODE_REVERSE_STATISTICS;
    }

    // Determine boolean verdict matching Win32 behavior.
    let positive_unicode = (result_flags & IS_TEXT_UNICODE_UNICODE_MASK) != 0;
    let positive_reverse = (result_flags & IS_TEXT_UNICODE_REVERSE_MASK) != 0;
    let disqualified = (result_flags & (IS_TEXT_UNICODE_ODD_LENGTH | IS_TEXT_UNICODE_ILLEGAL_CHARS)) != 0;
    let is_unicode = !disqualified && (positive_unicode || positive_reverse);
    (is_unicode, result_flags)
}

// ============================================================================
// Binary Registry Hive Format (`regf`) for RegSaveKeyW / RegRestoreKeyW / RegLoadKeyW
// ============================================================================

const REGF_MAGIC: &[u8; 4] = b"regf";
const REGF_HEADER_SIZE: usize = 64;

#[derive(Debug, Clone)]
struct HiveSnapshotNode {
    name: String,
    class: String,
    values: Vec<(String, u32, Vec<u8>)>,
    security_descriptor: Option<Vec<u8>>,
    subkeys: Vec<HiveSnapshotNode>,
}

fn compute_regf_checksum(header_prefix: &[u8]) -> u32 {
    let mut xor_sum = 0u32;
    for chunk in header_prefix.chunks_exact(4) {
        xor_sum ^= u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    xor_sum
}

fn normalize_reg_path(path: &str) -> String {
    path.trim_matches('\\').to_ascii_uppercase()
}

fn capture_subtree(
    store: &mut RegistryStore,
    key_acls: &BTreeMap<String, BinarySecurityDescriptor>,
    hkey: HKey,
    name: String,
) -> Result<HiveSnapshotNode, LStatus> {
    let info = store.RegQueryInfoKeyW(hkey)?;
    let security_descriptor = store
        .handle_path(hkey)
        .and_then(|p| key_acls.get(&normalize_reg_path(&p)))
        .map(BinarySecurityDescriptor::to_self_relative_bytes);
    let mut values = Vec::with_capacity(info.value_count as usize);
    for idx in 0..info.value_count {
        let v = store.RegEnumValueW(hkey, idx)?;
        values.push((v.name, v.value_type, v.data));
    }
    let mut subkeys = Vec::with_capacity(info.subkey_count as usize);
    for idx in 0..info.subkey_count {
        let sk = store.RegEnumKeyExW(hkey, idx)?;
        let child_hkey = store.RegOpenKeyExW(hkey, &sk.name, 0, KEY_READ)?;
        let child_res = capture_subtree(store, key_acls, child_hkey, sk.name);
        let _ = store.RegCloseKey(child_hkey);
        subkeys.push(child_res?);
    }
    Ok(HiveSnapshotNode {
        name,
        class: info.class,
        values,
        security_descriptor,
        subkeys,
    })
}

fn write_len_str(out: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

fn read_len_str(buf: &[u8], pos: &mut usize) -> Result<String, LStatus> {
    if *pos + 4 > buf.len() {
        return Err(ERROR_INVALID_DATA);
    }
    let len = u32::from_le_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]) as usize;
    *pos += 4;
    if *pos + len > buf.len() {
        return Err(ERROR_INVALID_DATA);
    }
    let s = String::from_utf8(buf[*pos..*pos + len].to_vec()).map_err(|_| ERROR_INVALID_DATA)?;
    *pos += len;
    Ok(s)
}

fn serialize_hive_node(node: &HiveSnapshotNode, out: &mut Vec<u8>) {
    write_len_str(out, &node.name);
    write_len_str(out, &node.class);
    out.extend_from_slice(&(node.values.len() as u32).to_le_bytes());
    for (vname, vtype, vdata) in &node.values {
        write_len_str(out, vname);
        out.extend_from_slice(&vtype.to_le_bytes());
        out.extend_from_slice(&(vdata.len() as u32).to_le_bytes());
        out.extend_from_slice(vdata);
    }
    match &node.security_descriptor {
        Some(sd_bytes) => {
            out.extend_from_slice(&(sd_bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(sd_bytes);
        }
        None => {
            out.extend_from_slice(&0u32.to_le_bytes());
        }
    }
    out.extend_from_slice(&(node.subkeys.len() as u32).to_le_bytes());
    for child in &node.subkeys {
        serialize_hive_node(child, out);
    }
}

fn deserialize_hive_node(buf: &[u8], pos: &mut usize) -> Result<HiveSnapshotNode, LStatus> {
    let name = read_len_str(buf, pos)?;
    let class = read_len_str(buf, pos)?;
    if *pos + 4 > buf.len() {
        return Err(ERROR_INVALID_DATA);
    }
    let value_count =
        u32::from_le_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]) as usize;
    *pos += 4;
    let mut values = Vec::with_capacity(value_count);
    for _ in 0..value_count {
        let vname = read_len_str(buf, pos)?;
        if *pos + 8 > buf.len() {
            return Err(ERROR_INVALID_DATA);
        }
        let vtype = u32::from_le_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]);
        let vlen =
            u32::from_le_bytes([buf[*pos + 4], buf[*pos + 5], buf[*pos + 6], buf[*pos + 7]])
                as usize;
        *pos += 8;
        if *pos + vlen > buf.len() {
            return Err(ERROR_INVALID_DATA);
        }
        let vdata = buf[*pos..*pos + vlen].to_vec();
        *pos += vlen;
        values.push((vname, vtype, vdata));
    }
    if *pos + 4 > buf.len() {
        return Err(ERROR_INVALID_DATA);
    }
    let sd_len =
        u32::from_le_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]) as usize;
    *pos += 4;
    let security_descriptor = if sd_len > 0 {
        if *pos + sd_len > buf.len() {
            return Err(ERROR_INVALID_DATA);
        }
        let sd_bytes = buf[*pos..*pos + sd_len].to_vec();
        *pos += sd_len;
        Some(sd_bytes)
    } else {
        None
    };
    if *pos + 4 > buf.len() {
        return Err(ERROR_INVALID_DATA);
    }
    let subkey_count =
        u32::from_le_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]) as usize;
    *pos += 4;
    let mut subkeys = Vec::with_capacity(subkey_count);
    for _ in 0..subkey_count {
        subkeys.push(deserialize_hive_node(buf, pos)?);
    }
    Ok(HiveSnapshotNode {
        name,
        class,
        values,
        security_descriptor,
        subkeys,
    })
}

fn encode_regf_hive(
    root: &HiveSnapshotNode,
    format_version: u32,
    sequence: u32,
    timestamp: u64,
) -> Vec<u8> {
    let mut payload = Vec::new();
    serialize_hive_node(root, &mut payload);

    let mut header = vec![0u8; REGF_HEADER_SIZE];
    header[0..4].copy_from_slice(REGF_MAGIC);
    header[4..8].copy_from_slice(&sequence.to_le_bytes()); // Sequence1
    header[8..12].copy_from_slice(&sequence.to_le_bytes()); // Sequence2
    header[12..20].copy_from_slice(&timestamp.to_le_bytes()); // LastWriteTime (FILETIME)
    header[20..24].copy_from_slice(&1u32.to_le_bytes()); // MajorVersion
    header[24..28].copy_from_slice(&format_version.to_le_bytes()); // MinorVersion
    header[40..44].copy_from_slice(&(payload.len() as u32).to_le_bytes()); // PayloadLength
    let csum = compute_regf_checksum(&header[..60]);
    header[60..64].copy_from_slice(&csum.to_le_bytes());

    let mut out = Vec::with_capacity(header.len() + payload.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&payload);
    out
}

fn decode_regf_hive(bytes: &[u8]) -> Result<HiveSnapshotNode, LStatus> {
    if bytes.len() < REGF_HEADER_SIZE || &bytes[0..4] != REGF_MAGIC {
        return Err(ERROR_INVALID_DATA);
    }
    let seq1 = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let seq2 = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if seq1 != seq2 {
        return Err(ERROR_INVALID_DATA);
    }
    let expected_csum = u32::from_le_bytes([bytes[60], bytes[61], bytes[62], bytes[63]]);
    let actual_csum = compute_regf_checksum(&bytes[..60]);
    if expected_csum != actual_csum {
        return Err(ERROR_INVALID_DATA);
    }
    let payload_len = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;
    if bytes.len() < REGF_HEADER_SIZE + payload_len {
        return Err(ERROR_INVALID_DATA);
    }
    let mut pos = REGF_HEADER_SIZE;
    deserialize_hive_node(&bytes[..REGF_HEADER_SIZE + payload_len], &mut pos)
}

fn apply_hive_node(
    store: &mut RegistryStore,
    key_acls: &mut BTreeMap<String, BinarySecurityDescriptor>,
    hkey: HKey,
    node: &HiveSnapshotNode,
    options: u32,
) -> LStatus {
    if let Some(ref sd_bytes) = node.security_descriptor {
        if let Some(path) = store.handle_path(hkey) {
            if let Ok(mut sd) = BinarySecurityDescriptor::from_self_relative_bytes(sd_bytes) {
                sd.control &= !SE_SELF_RELATIVE;
                key_acls.insert(normalize_reg_path(&path), sd);
            }
        }
    }
    for (vname, vtype, vdata) in &node.values {
        let st = store.RegSetValueExW(hkey, vname, *vtype, vdata);
        if st != ERROR_SUCCESS {
            return st;
        }
    }
    for child in &node.subkeys {
        let (child_hkey, _) = match store.RegCreateKeyExW(
            hkey,
            &child.name,
            0,
            &child.class,
            options,
            KEY_ALL_ACCESS,
        ) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let st = apply_hive_node(store, key_acls, child_hkey, child, options);
        let _ = store.RegCloseKey(child_hkey);
        if st != ERROR_SUCCESS {
            return st;
        }
    }
    ERROR_SUCCESS
}

// ============================================================================
// SCM Handle Table (OpenSCManagerW / OpenServiceW / CloseServiceHandle)
// ============================================================================

/// Win32 `SERVICE_STATUS` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServiceStatus {
    pub service_type: u32,
    pub current_state: u32,
    pub controls_accepted: u32,
    pub win32_exit_code: u32,
    pub service_specific_exit_code: u32,
    pub check_point: u32,
    pub wait_hint: u32,
}

#[derive(Debug, Clone)]
enum ScmHandleKind {
    Manager {
        machine: String,
        database: String,
        access: u32,
    },
    Service {
        service_name: String,
        access: u32,
    },
}

// ============================================================================
// Buffer Query Result for RegQueryValueExA / RegQueryValueExW
// ============================================================================

/// Result of a buffer-sized Win32 registry query (`RegQueryValueExA` / `RegQueryValueExW`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegQueryBufferResult {
    pub status: LStatus,
    pub value_type: u32,
    pub bytes_required: u32,
}

// ============================================================================
// Unified Advapi32CompatEngine
// ============================================================================

/// Complete `advapi32.dll` compatibility host extending `Advapi32HotHost` with:
/// - ANSI (CP1252) and legacy 16-bit-compat registry APIs
/// - `regf` hive save, restore, load, unload, and remote registry connections
/// - Pseudo-handle token opens, C-ABI `GetTokenInformation` / `AdjustTokenPrivileges`
/// - `GetUserNameW` / `GetUserNameA`, `IsTextUnicode`, and SCM handle lifecycle
#[derive(Debug, Clone)]
pub struct Advapi32CompatEngine {
    pub host: Advapi32HotHost,
    pub current_pid: u32,
    pub current_tid: u32,
    pub current_username: String,
    pub machine_name: String,
    pub enforce_privileges: bool,
    pub enforce_acls: bool,
    flush_count: u64,
    hive_sequence: u32,
    hive_timestamp: u64,
    dirty_hives: BTreeSet<HKey>,
    key_acls: BTreeMap<String, BinarySecurityDescriptor>,
    hive_files: BTreeMap<String, Vec<u8>>,
    loaded_hives: BTreeMap<(HKey, String), String>,
    remote_registries: BTreeMap<String, RegistryStore>,
    remote_handles: BTreeMap<HKey, (String, HKey)>,
    next_remote_handle: HKey,
    token_meta: BTreeMap<TokenHandle, (TokenType, SecurityImpersonationLevel)>,
    scm_handles: BTreeMap<ScHandle, ScmHandleKind>,
    services: BTreeMap<String, ServiceStatus>,
    next_scm_handle: ScHandle,
}

impl Default for Advapi32CompatEngine {
    fn default() -> Self {
        Self::new()
    }
}

fn reg_generic_mapping() -> GenericMapping {
    GenericMapping {
        generic_read: KEY_READ,
        generic_write: KEY_WRITE,
        generic_execute: KEY_READ,
        generic_all: KEY_ALL_ACCESS,
    }
}

fn build_hklm_default_sd() -> BinarySecurityDescriptor {
    let mut sd = BinarySecurityDescriptor::initialize(SECURITY_DESCRIPTOR_REVISION)
        .expect("revision 1 is valid");
    let _ = sd.set_owner(Some(Sid::administrators()), false);
    let _ = sd.set_group(Some(Sid::local_system()), false);
    let mut dacl = BinaryAcl::initialize(256, ACL_REVISION).expect("valid default ACL size");
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::local_system());
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::administrators());
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_READ, Sid::users());
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_READ, Sid::everyone());
    let _ = sd.set_dacl(true, Some(dacl), false);
    sd
}

fn build_hkcu_default_sd(owner_sid: Sid) -> BinarySecurityDescriptor {
    let mut sd = BinarySecurityDescriptor::initialize(SECURITY_DESCRIPTOR_REVISION)
        .expect("revision 1 is valid");
    let _ = sd.set_owner(Some(owner_sid.clone()), false);
    let _ = sd.set_group(Some(Sid::users()), false);
    let mut dacl = BinaryAcl::initialize(256, ACL_REVISION).expect("valid default ACL size");
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::local_system());
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::administrators());
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, owner_sid);
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::users());
    let _ = dacl.add_access_allowed_ace(ACL_REVISION, KEY_READ, Sid::everyone());
    let _ = sd.set_dacl(true, Some(dacl), false);
    sd
}

fn seed_default_key_acls() -> BTreeMap<String, BinarySecurityDescriptor> {
    let mut acls = BTreeMap::new();
    let hklm_sd = build_hklm_default_sd();
    let hkcu_sd = build_hkcu_default_sd(Sid::administrators());
    acls.insert("HKEY_LOCAL_MACHINE".to_string(), hklm_sd.clone());
    acls.insert("HKEY_CLASSES_ROOT".to_string(), hklm_sd.clone());
    acls.insert("HKEY_CURRENT_CONFIG".to_string(), hklm_sd.clone());
    acls.insert("HKEY_USERS".to_string(), hklm_sd);
    acls.insert("HKEY_CURRENT_USER".to_string(), hkcu_sd);
    acls
}

fn seed_user_settings_and_themes(registry: &mut RegistryStore) {
    let set_sz = |reg: &mut RegistryStore, h: HKey, name: &str, val: &str| {
        let _ = reg.set_value_data(h, name, &RegValueData::sz(val));
    };
    let set_expand = |reg: &mut RegistryStore, h: HKey, name: &str, val: &str| {
        let _ = reg.set_value_data(h, name, &RegValueData::expand_sz(val));
    };
    let set_dword = |reg: &mut RegistryStore, h: HKey, name: &str, val: u32| {
        let _ = reg.set_value_data(h, name, &RegValueData::dword(val));
    };

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_CURRENT_USER,
        "Control Panel\\Desktop",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_sz(registry, h, "Wallpaper", "");
        set_sz(registry, h, "WallpaperStyle", "2");
        set_sz(registry, h, "TileWallpaper", "0");
        set_sz(registry, h, "FontSmoothing", "2");
        set_dword(registry, h, "FontSmoothingType", 2);
        set_sz(registry, h, "ScreenSaveActive", "1");
        set_sz(registry, h, "ScreenSaveTimeOut", "600");
        set_sz(registry, h, "DragFullWindows", "1");
        let _ = registry.RegCloseKey(h);
    }

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_CURRENT_USER,
        "Control Panel\\Colors",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_sz(registry, h, "Background", "58 110 165");
        set_sz(registry, h, "ActiveTitle", "0 84 227");
        set_sz(registry, h, "InactiveTitle", "122 150 223");
        set_sz(registry, h, "ButtonFace", "236 233 216");
        set_sz(registry, h, "Window", "255 255 255");
        set_sz(registry, h, "WindowText", "0 0 0");
        set_sz(registry, h, "Hilight", "49 106 197");
        set_sz(registry, h, "HilightText", "255 255 255");
        let _ = registry.RegCloseKey(h);
    }

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_CURRENT_USER,
        "Control Panel\\Appearance",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_sz(registry, h, "Current", "Windows Standard");
        let _ = registry.RegCloseKey(h);
    }

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_CURRENT_USER,
        "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_sz(registry, h, "ThemeActive", "1");
        set_expand(
            registry,
            h,
            "DllName",
            "%SystemRoot%\\Resources\\Themes\\Luna\\Luna.msstyles",
        );
        set_sz(registry, h, "ColorName", "NormalColor");
        set_sz(registry, h, "SizeName", "NormalSize");
        let _ = registry.RegCloseKey(h);
    }

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_CURRENT_USER,
        "Software\\Microsoft\\Windows\\CurrentVersion\\Themes",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_expand(
            registry,
            h,
            "CurrentTheme",
            "%SystemRoot%\\Resources\\Themes\\Luna.theme",
        );
        set_expand(
            registry,
            h,
            "InstallTheme",
            "%SystemRoot%\\Resources\\Themes\\Luna.theme",
        );
        let _ = registry.RegCloseKey(h);
    }

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_LOCAL_MACHINE,
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_expand(
            registry,
            h,
            "InstallVisualStyle",
            "%SystemRoot%\\Resources\\Themes\\Luna\\Luna.msstyles",
        );
        set_sz(registry, h, "InstallVisualStyleColor", "NormalColor");
        set_sz(registry, h, "InstallVisualStyleSize", "NormalSize");
        set_dword(registry, h, "ThemePolicy", 0);
        let _ = registry.RegCloseKey(h);
    }

    if let Ok((h, _)) = registry.RegCreateKeyExW(
        HKEY_LOCAL_MACHINE,
        "SYSTEM\\CurrentControlSet\\Services\\Themes",
        0,
        "",
        REG_OPTION_NON_VOLATILE,
        KEY_ALL_ACCESS,
    ) {
        set_sz(registry, h, "DisplayName", "Themes");
        set_dword(registry, h, "Start", 2);
        set_dword(registry, h, "Type", 0x20);
        set_expand(
            registry,
            h,
            "ImagePath",
            "%SystemRoot%\\System32\\svchost.exe -k netsvcs",
        );
        let _ = registry.RegCloseKey(h);
    }
}

fn root_hkey_from_path(canonical_path: &str) -> Option<HKey> {
    let root_name = canonical_path.split('\\').next().unwrap_or("");
    if root_name.eq_ignore_ascii_case("HKEY_CLASSES_ROOT") {
        Some(HKEY_CLASSES_ROOT)
    } else if root_name.eq_ignore_ascii_case("HKEY_CURRENT_USER") {
        Some(HKEY_CURRENT_USER)
    } else if root_name.eq_ignore_ascii_case("HKEY_LOCAL_MACHINE") {
        Some(HKEY_LOCAL_MACHINE)
    } else if root_name.eq_ignore_ascii_case("HKEY_USERS") {
        Some(HKEY_USERS)
    } else if root_name.eq_ignore_ascii_case("HKEY_CURRENT_CONFIG") {
        Some(HKEY_CURRENT_CONFIG)
    } else {
        None
    }
}

impl Advapi32CompatEngine {
    /// Creates a new engine initialized with a default elevated process token for PID 1000,
    /// authentic HKCU/HKLM user settings and theme keys, default NT hive ACLs, and
    /// standard Windows inbox services (`RpcSs`, `EventLog`, `Schedule`, `Spooler`, `Themes`).
    pub fn new() -> Self {
        let mut host = Advapi32HotHost::new();
        let pid = 1000u32;
        let tid = 1004u32;
        host.security
            .set_process_token(pid, SecurityToken::system_token());
        seed_user_settings_and_themes(&mut host.registry);

        let mut services = BTreeMap::new();
        for &svc in &["rpcss", "eventlog", "schedule", "spooler", "themes", "audiosrv"] {
            services.insert(
                svc.to_string(),
                ServiceStatus {
                    service_type: 0x20,
                    current_state: SERVICE_RUNNING,
                    controls_accepted: 0x01,
                    win32_exit_code: 0,
                    service_specific_exit_code: 0,
                    check_point: 0,
                    wait_hint: 0,
                },
            );
        }

        Self {
            host,
            current_pid: pid,
            current_tid: tid,
            current_username: "Administrator".to_string(),
            machine_name: "VIBEOS-PC".to_string(),
            enforce_privileges: false,
            enforce_acls: true,
            flush_count: 0,
            hive_sequence: 1,
            hive_timestamp: 133_500_000_000_000_000u64,
            dirty_hives: BTreeSet::new(),
            key_acls: seed_default_key_acls(),
            hive_files: BTreeMap::new(),
            loaded_hives: BTreeMap::new(),
            remote_registries: BTreeMap::new(),
            remote_handles: BTreeMap::new(),
            next_remote_handle: 0x7000_0100,
            token_meta: BTreeMap::new(),
            scm_handles: BTreeMap::new(),
            services,
            next_scm_handle: 0x0000_2000,
        }
    }

    /// Switches the active interactive user name and process token, updating the
    /// default owner on `HKEY_CURRENT_USER` to the new user's SID.
    pub fn switch_user_context(&mut self, username: &str, token: SecurityToken) {
        let user_sid = token.user.sid.clone();
        self.current_username = username.to_string();
        self.host.security.set_process_token(self.current_pid, token);
        self.key_acls.insert(
            "HKEY_CURRENT_USER".to_string(),
            build_hkcu_default_sd(user_sid),
        );
    }

    /// Returns the default persistent `regf` file path for a predefined root hive.
    pub fn default_hive_file_path(&self, root: HKey) -> Option<String> {
        match root {
            HKEY_CURRENT_USER => Some(format!(
                "C:\\Documents and Settings\\{}\\NTUSER.DAT",
                self.current_username
            )),
            HKEY_LOCAL_MACHINE => Some("C:\\WINDOWS\\system32\\config\\SOFTWARE".to_string()),
            HKEY_USERS => Some("C:\\WINDOWS\\system32\\config\\DEFAULT".to_string()),
            HKEY_CLASSES_ROOT => Some("C:\\WINDOWS\\system32\\config\\CLASSES".to_string()),
            HKEY_CURRENT_CONFIG => Some("C:\\WINDOWS\\system32\\config\\SYSTEM".to_string()),
            _ => None,
        }
    }

    /// Returns true if the given root hive has unflushed modifications.
    pub fn is_hive_dirty(&self, root: HKey) -> bool {
        self.dirty_hives.contains(&root)
    }

    /// Flushes both `HKEY_CURRENT_USER` and `HKEY_LOCAL_MACHINE` to their persistent
    /// `regf` hive files (`NTUSER.DAT` and `SOFTWARE`).
    pub fn persist_user_and_machine_hives(&mut self) -> LStatus {
        let st_cu = self.RegFlushKey(HKEY_CURRENT_USER);
        if st_cu != ERROR_SUCCESS {
            return st_cu;
        }
        self.RegFlushKey(HKEY_LOCAL_MACHINE)
    }

    /// Reloads a previously persisted `regf` hive file into `root`, restoring both
    /// registry values/subkeys and per-key security descriptors.
    pub fn reload_persisted_hive(&mut self, root: HKey, file_path: &str) -> LStatus {
        if self.host.registry.handle_path(root).is_none() {
            return ERROR_INVALID_HANDLE;
        }
        let Some(bytes) = self.hive_files.get(&file_path.to_ascii_lowercase()).cloned() else {
            return ERROR_FILE_NOT_FOUND;
        };
        let snapshot = match decode_regf_hive(&bytes) {
            Ok(s) => s,
            Err(e) => return e,
        };
        let root_prefix = self
            .host
            .registry
            .handle_path(root)
            .map(|p| normalize_reg_path(&p))
            .unwrap_or_default();
        self.key_acls.retain(|k, _| {
            k != &root_prefix && !k.starts_with(&format!("{}\\", root_prefix))
        });
        let clear_status = self.host.registry.RegDeleteTreeW(root, None);
        if clear_status != ERROR_SUCCESS {
            return clear_status;
        }
        let st = apply_hive_node(
            &mut self.host.registry,
            &mut self.key_acls,
            root,
            &snapshot,
            REG_OPTION_NON_VOLATILE,
        );
        if st == ERROR_SUCCESS {
            self.dirty_hives.remove(&root);
        }
        st
    }

    fn next_hive_meta(&mut self) -> (u32, u64) {
        self.hive_sequence = self.hive_sequence.wrapping_add(1).max(1);
        self.hive_timestamp = self.hive_timestamp.wrapping_add(10_000);
        (self.hive_sequence, self.hive_timestamp)
    }

    fn mark_path_dirty(&mut self, canonical_path: &str) {
        if let Some(root) = root_hkey_from_path(canonical_path) {
            self.dirty_hives.insert(root);
        }
    }

    fn resolve_child_path(&self, hkey: HKey, subkey: &str) -> Option<String> {
        let base = self.host.registry.handle_path(hkey)?;
        let trimmed = subkey.trim_matches('\\');
        if trimmed.is_empty() {
            Some(normalize_reg_path(&base))
        } else {
            Some(normalize_reg_path(&format!("{}\\{}", base, trimmed)))
        }
    }

    /// Resolves the effective `BinarySecurityDescriptor` for `canonical_path` by walking
    /// up parent keys (authentic Windows NT registry ACL inheritance).
    pub fn resolve_effective_key_sd(&self, canonical_path: &str) -> BinarySecurityDescriptor {
        let norm = normalize_reg_path(canonical_path);
        let mut cursor = norm.as_str();
        loop {
            if let Some(sd) = self.key_acls.get(cursor) {
                return sd.clone();
            }
            match cursor.rsplit_once('\\') {
                Some((parent, _)) => cursor = parent,
                None => break,
            }
        }
        build_hklm_default_sd()
    }

    fn open_effective_token(&mut self) -> Result<TokenHandle, LStatus> {
        if let Ok(tok) = self
            .host
            .security
            .OpenThreadToken(self.current_tid, TOKEN_QUERY, false)
        {
            return Ok(tok);
        }
        self.host
            .security
            .OpenProcessToken(self.current_pid, TOKEN_QUERY)
    }

    /// Evaluates Windows `AccessCheck` against the effective security descriptor for
    /// `canonical_path` using the active thread impersonation or process token.
    pub fn check_key_access(&mut self, canonical_path: &str, desired_access: u32) -> Result<u32, LStatus> {
        if !self.enforce_acls {
            return Ok(desired_access);
        }
        let sd = self.resolve_effective_key_sd(canonical_path);
        let tok = self.open_effective_token()?;
        let mapping = reg_generic_mapping();

        // Handle WRITE_OWNER bypass via SeTakeOwnershipPrivilege.
        let mut effective_desired = desired_access;
        if (effective_desired & WRITE_OWNER) != 0
            && self.current_process_has_privilege(SE_TAKE_OWNERSHIP_PRIVILEGE)
        {
            effective_desired &= !WRITE_OWNER;
        }
        if (effective_desired & ACCESS_SYSTEM_SECURITY) != 0 {
            if !self.current_process_has_privilege(SE_SECURITY_PRIVILEGE) {
                let _ = self.host.security.CloseToken(tok);
                return Err(ERROR_PRIVILEGE_NOT_HELD);
            }
            effective_desired &= !ACCESS_SYSTEM_SECURITY;
        }

        let res = self.host.security.AccessCheck(
            &sd.to_security_descriptor(),
            tok,
            effective_desired,
            &mapping,
        );
        let _ = self.host.security.CloseToken(tok);
        match res {
            Ok(check) if check.access_status => Ok(check.granted_access),
            Ok(_) => Err(ERROR_ACCESS_DENIED),
            Err(e) => Err(e),
        }
    }

    /// `RegGetKeySecurity`: queries the requested `SECURITY_INFORMATION` sections of `hkey`.
    pub fn RegGetKeySecurity(
        &mut self,
        hkey: HKey,
        security_information: u32,
    ) -> Result<BinarySecurityDescriptor, LStatus> {
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        let norm = normalize_reg_path(&path);
        let mut needed = 0u32;
        if (security_information
            & (OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION))
            != 0
        {
            needed |= READ_CONTROL;
        }
        if (security_information & SACL_SECURITY_INFORMATION) != 0 {
            needed |= ACCESS_SYSTEM_SECURITY;
        }
        if needed != 0 {
            self.check_key_access(&norm, needed)?;
        }

        let effective = self.resolve_effective_key_sd(&norm);
        let mut out = BinarySecurityDescriptor::initialize(SECURITY_DESCRIPTOR_REVISION)?;
        if (security_information & OWNER_SECURITY_INFORMATION) != 0 {
            let defaulted = (effective.control & SE_OWNER_DEFAULTED) != 0;
            let _ = out.set_owner(effective.owner.clone(), defaulted);
        }
        if (security_information & GROUP_SECURITY_INFORMATION) != 0 {
            let defaulted = (effective.control & SE_GROUP_DEFAULTED) != 0;
            let _ = out.set_group(effective.group.clone(), defaulted);
        }
        if (security_information & DACL_SECURITY_INFORMATION) != 0 {
            let present = (effective.control & SE_DACL_PRESENT) != 0;
            let defaulted = (effective.control & SE_DACL_DEFAULTED) != 0;
            let _ = out.set_dacl(present, effective.dacl.clone(), defaulted);
        }
        if (security_information & SACL_SECURITY_INFORMATION) != 0 && effective.sacl.is_some() {
            out.sacl = effective.sacl.clone();
            out.control |= SE_SACL_PRESENT;
        }
        Ok(out)
    }

    /// C-ABI buffer variant of `RegGetKeySecurity` writing self-relative `SECURITY_DESCRIPTOR` bytes.
    pub fn RegGetKeySecurity_bytes(
        &mut self,
        hkey: HKey,
        security_information: u32,
        out_buf: Option<&mut [u8]>,
    ) -> Result<u32, (LStatus, u32)> {
        let sd = self
            .RegGetKeySecurity(hkey, security_information)
            .map_err(|e| (e, 0))?;
        let bytes = sd.to_self_relative_bytes();
        let required = bytes.len() as u32;
        match out_buf {
            None => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) if buf.len() < bytes.len() => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) => {
                buf[..bytes.len()].copy_from_slice(&bytes);
                Ok(required)
            }
        }
    }

    /// `RegSetKeySecurity`: updates the requested `SECURITY_INFORMATION` sections on `hkey`.
    pub fn RegSetKeySecurity(
        &mut self,
        hkey: HKey,
        security_information: u32,
        sd: &BinarySecurityDescriptor,
    ) -> LStatus {
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return ERROR_INVALID_HANDLE;
        };
        let norm = normalize_reg_path(&path);
        let mut needed = 0u32;
        if (security_information & (OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION)) != 0 {
            needed |= WRITE_OWNER;
        }
        if (security_information & DACL_SECURITY_INFORMATION) != 0 {
            needed |= WRITE_DAC;
        }
        if (security_information & SACL_SECURITY_INFORMATION) != 0 {
            needed |= ACCESS_SYSTEM_SECURITY;
        }
        if needed != 0 {
            if let Err(e) = self.check_key_access(&norm, needed) {
                return e;
            }
        }

        let mut merged = self.resolve_effective_key_sd(&norm);
        merged.control &= !SE_SELF_RELATIVE;
        if (security_information & OWNER_SECURITY_INFORMATION) != 0 {
            let st = merged.set_owner(sd.owner.clone(), (sd.control & SE_OWNER_DEFAULTED) != 0);
            if st != ERROR_SUCCESS {
                return st;
            }
        }
        if (security_information & GROUP_SECURITY_INFORMATION) != 0 {
            let st = merged.set_group(sd.group.clone(), (sd.control & SE_GROUP_DEFAULTED) != 0);
            if st != ERROR_SUCCESS {
                return st;
            }
        }
        if (security_information & DACL_SECURITY_INFORMATION) != 0 {
            let present = (sd.control & SE_DACL_PRESENT) != 0;
            let defaulted = (sd.control & SE_DACL_DEFAULTED) != 0;
            let st = merged.set_dacl(present, sd.dacl.clone(), defaulted);
            if st != ERROR_SUCCESS {
                return st;
            }
        }
        if (security_information & SACL_SECURITY_INFORMATION) != 0 {
            merged.sacl = sd.sacl.clone();
            if merged.sacl.is_some() {
                merged.control |= SE_SACL_PRESENT;
            } else {
                merged.control &= !SE_SACL_PRESENT;
            }
        }
        self.key_acls.insert(norm.clone(), merged);
        self.mark_path_dirty(&norm);
        ERROR_SUCCESS
    }

    /// Registers a simulated remote machine registry for `RegConnectRegistryW`.
    pub fn register_remote_machine(&mut self, machine_name: &str, store: RegistryStore) {
        let key = normalize_machine_name(machine_name);
        self.remote_registries.insert(key, store);
    }

    /// Returns the number of successful `RegFlushKey` calls.
    pub fn flush_count(&self) -> u64 {
        self.flush_count
    }

    /// Returns the raw serialized `regf` hive bytes stored at `file_path`, if any.
    pub fn hive_file_bytes(&self, file_path: &str) -> Option<&[u8]> {
        self.hive_files.get(&file_path.to_ascii_lowercase()).map(Vec::as_slice)
    }

    /// Inserts raw hive bytes into the virtual hive store (for testing/restoring external hives).
    pub fn insert_hive_file(&mut self, file_path: &str, bytes: Vec<u8>) {
        self.hive_files.insert(file_path.to_ascii_lowercase(), bytes);
    }

    fn current_process_has_privilege(&mut self, priv_low_part: u32) -> bool {
        let Ok(tok) = self.host.security.OpenProcessToken(self.current_pid, TOKEN_QUERY) else {
            return false;
        };
        let has = match self
            .host
            .security
            .GetTokenInformation(tok, TokenInformationClass::TokenPrivileges)
        {
            Ok(TokenInformation::TokenPrivileges(privs)) => privs.iter().any(|p| {
                p.luid.low_part == priv_low_part
                    && p.luid.high_part == 0
                    && (p.attributes & SE_PRIVILEGE_ENABLED) != 0
            }),
            _ => false,
        };
        let _ = self.host.security.CloseToken(tok);
        has
    }

    // ------------------------------------------------------------------------
    // ANSI and Legacy 16-bit-compat Registry Entrypoints
    // ------------------------------------------------------------------------

    /// `RegOpenKeyExW`: ACL-checked wide key open supporting local and remote handles.
    pub fn RegOpenKeyExW(
        &mut self,
        hkey: HKey,
        subkey: &str,
        options: u32,
        sam_desired: u32,
    ) -> Result<HKey, LStatus> {
        if let Some((machine, remote_hkey)) = self.remote_handles.get(&hkey).cloned() {
            let store = self
                .remote_registries
                .get_mut(&machine)
                .ok_or(ERROR_INVALID_HANDLE)?;
            let inner = store.RegOpenKeyExW(remote_hkey, subkey, options, sam_desired)?;
            return Ok(self.alloc_remote_handle(machine, inner));
        }
        let target_path = self
            .resolve_child_path(hkey, subkey)
            .ok_or(ERROR_INVALID_HANDLE)?;
        let effective_sam = if sam_desired == 0 {
            KEY_READ
        } else {
            sam_desired
        };
        let granted = self.check_key_access(&target_path, effective_sam)?;
        let open_sam = if (effective_sam & MAXIMUM_ALLOWED) != 0 {
            granted
        } else {
            effective_sam
        };
        self.host
            .registry
            .RegOpenKeyExW(hkey, subkey, options, open_sam)
    }

    /// `RegOpenKeyExA`: ANSI key open delegating to `RegOpenKeyExW`.
    pub fn RegOpenKeyExA(
        &mut self,
        hkey: HKey,
        subkey_ansi: &[u8],
        options: u32,
        sam_desired: u32,
    ) -> Result<HKey, LStatus> {
        let subkey = decode_cp1252_nul(subkey_ansi);
        self.RegOpenKeyExW(hkey, &subkey, options, sam_desired)
    }

    /// `RegOpenKeyW`: legacy 16-bit-compatible key open.
    pub fn RegOpenKeyW(&mut self, hkey: HKey, subkey: &str) -> Result<HKey, LStatus> {
        if subkey.is_empty() && self.host.registry.handle_path(hkey).is_some() {
            return self.RegOpenKeyExW(hkey, "", 0, KEY_ALL_ACCESS);
        }
        self.RegOpenKeyExW(hkey, subkey, 0, KEY_ALL_ACCESS)
    }

    /// `RegOpenKeyA`: ANSI legacy 16-bit-compatible key open.
    pub fn RegOpenKeyA(&mut self, hkey: HKey, subkey_ansi: &[u8]) -> Result<HKey, LStatus> {
        let subkey = decode_cp1252_nul(subkey_ansi);
        self.RegOpenKeyW(hkey, &subkey)
    }

    /// `RegCreateKeyExW`: ACL-checked wide key creation supporting local and remote handles.
    pub fn RegCreateKeyExW(
        &mut self,
        hkey: HKey,
        subkey: &str,
        reserved: u32,
        class: &str,
        options: u32,
        sam_desired: u32,
    ) -> Result<(HKey, u32), LStatus> {
        if let Some((machine, remote_hkey)) = self.remote_handles.get(&hkey).cloned() {
            let store = self
                .remote_registries
                .get_mut(&machine)
                .ok_or(ERROR_INVALID_HANDLE)?;
            let (inner, disp) =
                store.RegCreateKeyExW(remote_hkey, subkey, reserved, class, options, sam_desired)?;
            return Ok((self.alloc_remote_handle(machine, inner), disp));
        }
        let parent_path = self
            .host
            .registry
            .handle_path(hkey)
            .map(|p| normalize_reg_path(&p))
            .ok_or(ERROR_INVALID_HANDLE)?;
        let target_path = self
            .resolve_child_path(hkey, subkey)
            .ok_or(ERROR_INVALID_HANDLE)?;
        let effective_sam = if sam_desired == 0 {
            KEY_ALL_ACCESS
        } else {
            sam_desired
        };

        // Check if target already exists; if not, require KEY_CREATE_SUB_KEY on parent.
        let already_exists = match self.host.registry.RegOpenKeyExW(hkey, subkey, 0, KEY_READ) {
            Ok(probe) => {
                let _ = self.host.registry.RegCloseKey(probe);
                true
            }
            Err(_) => false,
        };
        if !already_exists {
            self.check_key_access(&parent_path, KEY_CREATE_SUB_KEY)?;
        }
        let granted = self.check_key_access(&target_path, effective_sam)?;
        let open_sam = if (effective_sam & MAXIMUM_ALLOWED) != 0 {
            granted
        } else {
            effective_sam
        };
        let (handle, disp) = self.host.registry.RegCreateKeyExW(
            hkey, subkey, reserved, class, options, open_sam,
        )?;
        if disp == crate::advapi32_hot::REG_CREATED_NEW_KEY {
            self.mark_path_dirty(&target_path);
        }
        Ok((handle, disp))
    }

    /// `RegCreateKeyW`: legacy 16-bit-compatible key creation (non-volatile, `KEY_ALL_ACCESS`).
    pub fn RegCreateKeyW(&mut self, hkey: HKey, subkey: &str) -> Result<HKey, LStatus> {
        let (handle, _) =
            self.RegCreateKeyExW(hkey, subkey, 0, "", REG_OPTION_NON_VOLATILE, KEY_ALL_ACCESS)?;
        Ok(handle)
    }

    /// `RegCreateKeyA`: ANSI legacy 16-bit-compatible key creation.
    pub fn RegCreateKeyA(&mut self, hkey: HKey, subkey_ansi: &[u8]) -> Result<HKey, LStatus> {
        let subkey = decode_cp1252_nul(subkey_ansi);
        self.RegCreateKeyW(hkey, &subkey)
    }

    /// `RegCreateKeyExA`: ANSI key creation with class, options, and SAM desired.
    pub fn RegCreateKeyExA(
        &mut self,
        hkey: HKey,
        subkey_ansi: &[u8],
        reserved: u32,
        class_ansi: &[u8],
        options: u32,
        sam_desired: u32,
    ) -> Result<(HKey, u32), LStatus> {
        let subkey = decode_cp1252_nul(subkey_ansi);
        let class = decode_cp1252_nul(class_ansi);
        self.RegCreateKeyExW(hkey, &subkey, reserved, &class, options, sam_desired)
    }

    /// `RegCloseKey`: closes either a local or remote registry handle.
    pub fn RegCloseKey(&mut self, hkey: HKey) -> LStatus {
        if let Some((machine, inner)) = self.remote_handles.remove(&hkey) {
            if let Some(store) = self.remote_registries.get_mut(&machine) {
                return store.RegCloseKey(inner);
            }
            return ERROR_SUCCESS;
        }
        self.host.registry.RegCloseKey(hkey)
    }

    /// `RegQueryValueExA`: ANSI value query with CP1252 conversion, `REG_SZ`/`REG_EXPAND_SZ`
    /// NUL termination, and exact Win32 `ERROR_MORE_DATA` buffer sizing.
    pub fn RegQueryValueExA(
        &self,
        hkey: HKey,
        value_name_ansi: &[u8],
        out_buf: Option<&mut [u8]>,
    ) -> RegQueryBufferResult {
        let value_name = decode_cp1252_nul(value_name_ansi);
        let val = match self.query_raw_value(hkey, &value_name) {
            Ok(v) => v,
            Err(status) => {
                return RegQueryBufferResult {
                    status,
                    value_type: 0,
                    bytes_required: 0,
                };
            }
        };

        let converted = convert_reg_value_to_ansi(&val);
        let required = converted.len() as u32;
        match out_buf {
            None => RegQueryBufferResult {
                status: ERROR_SUCCESS,
                value_type: val.value_type,
                bytes_required: required,
            },
            Some(buf) => {
                if buf.len() < converted.len() {
                    RegQueryBufferResult {
                        status: ERROR_MORE_DATA,
                        value_type: val.value_type,
                        bytes_required: required,
                    }
                } else {
                    buf[..converted.len()].copy_from_slice(&converted);
                    RegQueryBufferResult {
                        status: ERROR_SUCCESS,
                        value_type: val.value_type,
                        bytes_required: required,
                    }
                }
            }
        }
    }

    /// Buffer-sized `RegQueryValueExW` with guaranteed UTF-16LE NUL termination
    /// on `REG_SZ`/`REG_EXPAND_SZ` and `ERROR_MORE_DATA` sizing.
    pub fn RegQueryValueExW_buf(
        &self,
        hkey: HKey,
        value_name: &str,
        out_buf: Option<&mut [u8]>,
    ) -> RegQueryBufferResult {
        let val = match self.query_raw_value(hkey, value_name) {
            Ok(v) => v,
            Err(status) => {
                return RegQueryBufferResult {
                    status,
                    value_type: 0,
                    bytes_required: 0,
                };
            }
        };

        let payload = if val.value_type == REG_SZ || val.value_type == REG_EXPAND_SZ {
            ensure_utf16le_nul(&val.data)
        } else {
            val.data
        };
        let required = payload.len() as u32;
        match out_buf {
            None => RegQueryBufferResult {
                status: ERROR_SUCCESS,
                value_type: val.value_type,
                bytes_required: required,
            },
            Some(buf) => {
                if buf.len() < payload.len() {
                    RegQueryBufferResult {
                        status: ERROR_MORE_DATA,
                        value_type: val.value_type,
                        bytes_required: required,
                    }
                } else {
                    buf[..payload.len()].copy_from_slice(&payload);
                    RegQueryBufferResult {
                        status: ERROR_SUCCESS,
                        value_type: val.value_type,
                        bytes_required: required,
                    }
                }
            }
        }
    }

    /// `RegQueryValueW`: legacy 16-bit default-value query for `hkey\subkey`.
    pub fn RegQueryValueW(
        &mut self,
        hkey: HKey,
        subkey: Option<&str>,
        out_buf: Option<&mut [u8]>,
    ) -> RegQueryBufferResult {
        let (target_hkey, must_close) = match subkey {
            Some(sk) if !sk.is_empty() => match self.host.registry.RegOpenKeyExW(hkey, sk, 0, KEY_READ) {
                Ok(h) => (h, true),
                Err(status) => {
                    return RegQueryBufferResult {
                        status,
                        value_type: 0,
                        bytes_required: 0,
                    };
                }
            },
            _ => (hkey, false),
        };
        let res = self.RegQueryValueExW_buf(target_hkey, "", out_buf);
        if must_close {
            let _ = self.host.registry.RegCloseKey(target_hkey);
        }
        res
    }

    /// `RegQueryValueA`: ANSI legacy 16-bit default-value query.
    pub fn RegQueryValueA(
        &mut self,
        hkey: HKey,
        subkey_ansi: Option<&[u8]>,
        out_buf: Option<&mut [u8]>,
    ) -> RegQueryBufferResult {
        let subkey = subkey_ansi.map(decode_cp1252_nul);
        let (target_hkey, must_close) = match subkey.as_deref() {
            Some(sk) if !sk.is_empty() => match self.host.registry.RegOpenKeyExW(hkey, sk, 0, KEY_READ) {
                Ok(h) => (h, true),
                Err(status) => {
                    return RegQueryBufferResult {
                        status,
                        value_type: 0,
                        bytes_required: 0,
                    };
                }
            },
            _ => (hkey, false),
        };
        let res = self.RegQueryValueExA(target_hkey, b"", out_buf);
        if must_close {
            let _ = self.host.registry.RegCloseKey(target_hkey);
        }
        res
    }

    /// `RegSetValueExW`: ACL-checked wide value write supporting local and remote handles.
    pub fn RegSetValueExW(
        &mut self,
        hkey: HKey,
        value_name: &str,
        value_type: u32,
        data: &[u8],
    ) -> LStatus {
        if let Some((machine, remote_hkey)) = self.remote_handles.get(&hkey).cloned() {
            let Some(store) = self.remote_registries.get_mut(&machine) else {
                return ERROR_INVALID_HANDLE;
            };
            return store.RegSetValueExW(remote_hkey, value_name, value_type, data);
        }
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return ERROR_INVALID_HANDLE;
        };
        let norm = normalize_reg_path(&path);
        if let Err(e) = self.check_key_access(&norm, KEY_SET_VALUE) {
            return e;
        }
        let st = self
            .host
            .registry
            .RegSetValueExW(hkey, value_name, value_type, data);
        if st == ERROR_SUCCESS {
            self.mark_path_dirty(&norm);
        }
        st
    }

    /// `RegSetValueExA`: ANSI value write converting CP1252 strings to NUL-terminated UTF-16LE.
    pub fn RegSetValueExA(
        &mut self,
        hkey: HKey,
        value_name_ansi: &[u8],
        value_type: u32,
        data: &[u8],
    ) -> LStatus {
        let value_name = decode_cp1252_nul(value_name_ansi);
        let stored = match value_type {
            REG_SZ | REG_EXPAND_SZ => {
                let s = decode_cp1252_nul(data);
                encode_utf16le_nul(&s)
            }
            REG_MULTI_SZ => {
                let items = decode_multi_sz_cp1252(data);
                encode_multi_sz_utf16le(&items)
            }
            _ => data.to_vec(),
        };
        self.RegSetValueExW(hkey, &value_name, value_type, &stored)
    }

    /// `RegSetValueW`: legacy 16-bit API setting the default (`REG_SZ`) value of `hkey\subkey`.
    /// Creates `subkey` if it does not already exist.
    pub fn RegSetValueW(
        &mut self,
        hkey: HKey,
        subkey: Option<&str>,
        value_type: u32,
        data: &str,
    ) -> LStatus {
        if value_type != REG_SZ {
            return ERROR_INVALID_PARAMETER;
        }
        let encoded = encode_utf16le_nul(data);
        match subkey {
            Some(sk) if !sk.is_empty() => {
                let (target, _) = match self.RegCreateKeyExW(
                    hkey,
                    sk,
                    0,
                    "",
                    REG_OPTION_NON_VOLATILE,
                    KEY_ALL_ACCESS,
                ) {
                    Ok(v) => v,
                    Err(e) => return e,
                };
                let status = self.RegSetValueExW(target, "", REG_SZ, &encoded);
                let _ = self.RegCloseKey(target);
                status
            }
            _ => self.RegSetValueExW(hkey, "", REG_SZ, &encoded),
        }
    }

    /// `RegSetValueA`: ANSI legacy 16-bit default-value write.
    pub fn RegSetValueA(
        &mut self,
        hkey: HKey,
        subkey_ansi: Option<&[u8]>,
        value_type: u32,
        data_ansi: &[u8],
    ) -> LStatus {
        let subkey = subkey_ansi.map(decode_cp1252_nul);
        let data = decode_cp1252_nul(data_ansi);
        self.RegSetValueW(hkey, subkey.as_deref(), value_type, &data)
    }

    /// `RegDeleteKeyW`: ACL-checked deletion of an empty subkey under `hkey`.
    pub fn RegDeleteKeyW(&mut self, hkey: HKey, subkey: &str) -> LStatus {
        if let Some((machine, remote_hkey)) = self.remote_handles.get(&hkey).cloned() {
            let Some(store) = self.remote_registries.get_mut(&machine) else {
                return ERROR_INVALID_HANDLE;
            };
            return store.RegDeleteKeyExW(remote_hkey, subkey, 0, 0);
        }
        let Some(target_path) = self.resolve_child_path(hkey, subkey) else {
            return ERROR_INVALID_HANDLE;
        };
        if let Err(e) = self.check_key_access(&target_path, DELETE) {
            return e;
        }
        let st = self.host.registry.RegDeleteKeyExW(hkey, subkey, 0, 0);
        if st == ERROR_SUCCESS {
            self.key_acls.remove(&target_path);
            self.mark_path_dirty(&target_path);
        }
        st
    }

    /// `RegDeleteKeyA`: ANSI subkey deletion.
    pub fn RegDeleteKeyA(&mut self, hkey: HKey, subkey_ansi: &[u8]) -> LStatus {
        let subkey = decode_cp1252_nul(subkey_ansi);
        self.RegDeleteKeyW(hkey, &subkey)
    }

    /// `RegDeleteValueW`: ACL-checked wide value deletion.
    pub fn RegDeleteValueW(&mut self, hkey: HKey, value_name: &str) -> LStatus {
        if let Some((machine, remote_hkey)) = self.remote_handles.get(&hkey).cloned() {
            let Some(store) = self.remote_registries.get_mut(&machine) else {
                return ERROR_INVALID_HANDLE;
            };
            return store.RegDeleteValueW(remote_hkey, value_name);
        }
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return ERROR_INVALID_HANDLE;
        };
        let norm = normalize_reg_path(&path);
        if let Err(e) = self.check_key_access(&norm, KEY_SET_VALUE) {
            return e;
        }
        let st = self.host.registry.RegDeleteValueW(hkey, value_name);
        if st == ERROR_SUCCESS {
            self.mark_path_dirty(&norm);
        }
        st
    }

    /// `RegDeleteValueA`: ANSI value deletion.
    pub fn RegDeleteValueA(&mut self, hkey: HKey, value_name_ansi: &[u8]) -> LStatus {
        let value_name = decode_cp1252_nul(value_name_ansi);
        self.RegDeleteValueW(hkey, &value_name)
    }

    fn enum_key_raw(
        &self,
        hkey: HKey,
        index: u32,
    ) -> Result<crate::advapi32_hot::RegEnumKeyInfo, LStatus> {
        if let Some((machine, inner)) = self.remote_handles.get(&hkey) {
            let store = self
                .remote_registries
                .get(machine)
                .ok_or(ERROR_INVALID_HANDLE)?;
            return store.RegEnumKeyExW(*inner, index);
        }
        self.host.registry.RegEnumKeyExW(hkey, index)
    }

    fn enum_value_raw(
        &self,
        hkey: HKey,
        index: u32,
    ) -> Result<crate::advapi32_hot::RegEnumValueInfo, LStatus> {
        if let Some((machine, inner)) = self.remote_handles.get(&hkey) {
            let store = self
                .remote_registries
                .get(machine)
                .ok_or(ERROR_INVALID_HANDLE)?;
            return store.RegEnumValueW(*inner, index);
        }
        self.host.registry.RegEnumValueW(hkey, index)
    }

    /// `RegEnumKeyW`: legacy 16-bit UTF-16 subkey enumeration with NUL termination.
    pub fn RegEnumKeyW(&self, hkey: HKey, index: u32, out_name: &mut [u16]) -> LStatus {
        let info = match self.enum_key_raw(hkey, index) {
            Ok(i) => i,
            Err(e) => return e,
        };
        let units: Vec<u16> = info.name.encode_utf16().collect();
        if out_name.len() < units.len() + 1 {
            return ERROR_MORE_DATA;
        }
        out_name[..units.len()].copy_from_slice(&units);
        out_name[units.len()] = 0;
        ERROR_SUCCESS
    }

    /// `RegEnumKeyA`: legacy 16-bit ANSI subkey enumeration with NUL termination.
    pub fn RegEnumKeyA(&self, hkey: HKey, index: u32, out_name: &mut [u8]) -> LStatus {
        let info = match self.enum_key_raw(hkey, index) {
            Ok(i) => i,
            Err(e) => return e,
        };
        let bytes = encode_cp1252_nul(&info.name);
        if out_name.len() < bytes.len() {
            return ERROR_MORE_DATA;
        }
        out_name[..bytes.len()].copy_from_slice(&bytes);
        ERROR_SUCCESS
    }

    /// `RegEnumKeyExA`: ANSI subkey enumeration returning `(name_len, class_len, last_write_time)`.
    pub fn RegEnumKeyExA(
        &self,
        hkey: HKey,
        index: u32,
        out_name: &mut [u8],
        out_class: Option<&mut [u8]>,
    ) -> Result<(usize, usize, u64), LStatus> {
        let info = self.enum_key_raw(hkey, index)?;
        let name_bytes = encode_cp1252_nul(&info.name);
        if out_name.len() < name_bytes.len() {
            return Err(ERROR_MORE_DATA);
        }
        out_name[..name_bytes.len()].copy_from_slice(&name_bytes);

        let class_len = if let Some(cls_buf) = out_class {
            let cls_bytes = encode_cp1252_nul(&info.class);
            if cls_buf.len() < cls_bytes.len() {
                return Err(ERROR_MORE_DATA);
            }
            cls_buf[..cls_bytes.len()].copy_from_slice(&cls_bytes);
            cls_bytes.len() - 1
        } else {
            0
        };
        Ok((name_bytes.len() - 1, class_len, info.last_write_time))
    }

    /// `RegEnumValueA`: ANSI value enumeration returning `(name_len, value_type, data_len)`.
    pub fn RegEnumValueA(
        &self,
        hkey: HKey,
        index: u32,
        out_name: &mut [u8],
        out_data: Option<&mut [u8]>,
    ) -> Result<(usize, u32, usize), LStatus> {
        let info = self.enum_value_raw(hkey, index)?;
        let name_bytes = encode_cp1252_nul(&info.name);
        if out_name.len() < name_bytes.len() {
            return Err(ERROR_MORE_DATA);
        }
        out_name[..name_bytes.len()].copy_from_slice(&name_bytes);

        let val = RegValueData {
            value_type: info.value_type,
            data: info.data,
        };
        let converted = convert_reg_value_to_ansi(&val);
        if let Some(buf) = out_data {
            if buf.len() < converted.len() {
                return Err(ERROR_MORE_DATA);
            }
            buf[..converted.len()].copy_from_slice(&converted);
        }
        Ok((name_bytes.len() - 1, val.value_type, converted.len()))
    }

    /// `RegFlushKey`: validates `hkey` and commits its owning hive (or loaded hive mount)
    /// to a persistent `regf` snapshot in `hive_files` including values, subkeys, and ACLs.
    pub fn RegFlushKey(&mut self, hkey: HKey) -> LStatus {
        if self.remote_handles.contains_key(&hkey) {
            self.flush_count = self.flush_count.wrapping_add(1);
            return ERROR_SUCCESS;
        }
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return ERROR_INVALID_HANDLE;
        };
        let norm = normalize_reg_path(&path);

        // If the key resides under a RegLoadKeyW mount, flush that mount back to its hive file.
        if let Some(root) = root_hkey_from_path(&norm) {
            let mut segments = norm.split('\\');
            let _root_seg = segments.next();
            if let Some(first_sub) = segments.next() {
                let mount_key = (root, first_sub.to_ascii_lowercase());
                if let Some(file_path) = self.loaded_hives.get(&mount_key).cloned() {
                    if let Ok(mount_h) = self.host.registry.RegOpenKeyExW(root, first_sub, 0, KEY_READ) {
                        let snap = capture_subtree(
                            &mut self.host.registry,
                            &self.key_acls,
                            mount_h,
                            first_sub.to_string(),
                        );
                        let _ = self.host.registry.RegCloseKey(mount_h);
                        if let Ok(node) = snap {
                            let (seq, ts) = self.next_hive_meta();
                            let bytes = encode_regf_hive(&node, REG_STANDARD_FORMAT, seq, ts);
                            self.hive_files.insert(file_path.to_ascii_lowercase(), bytes);
                        }
                    }
                    self.dirty_hives.remove(&root);
                    self.flush_count = self.flush_count.wrapping_add(1);
                    return ERROR_SUCCESS;
                }
            }

            if let Some(file_path) = self.default_hive_file_path(root) {
                let root_name = norm.split('\\').next().unwrap_or(&norm).to_string();
                let snap = capture_subtree(&mut self.host.registry, &self.key_acls, root, root_name);
                match snap {
                    Ok(node) => {
                        let (seq, ts) = self.next_hive_meta();
                        let bytes = encode_regf_hive(&node, REG_STANDARD_FORMAT, seq, ts);
                        self.hive_files.insert(file_path.to_ascii_lowercase(), bytes);
                    }
                    Err(e) => return e,
                }
            }
            self.dirty_hives.remove(&root);
        }

        self.flush_count = self.flush_count.wrapping_add(1);
        ERROR_SUCCESS
    }

    // ------------------------------------------------------------------------
    // Regedit Hive Operations (RegSaveKeyW, RegRestoreKeyW, RegLoadKeyW,
    // RegUnLoadKeyW, RegConnectRegistryW)
    // ------------------------------------------------------------------------

    /// `RegSaveKeyW`: serializes the subtree rooted at `hkey` into a `regf` hive file.
    pub fn RegSaveKeyW(&mut self, hkey: HKey, file_path: &str) -> LStatus {
        self.RegSaveKeyExW(hkey, file_path, REG_STANDARD_FORMAT)
    }

    /// `RegSaveKeyExW`: serializes the subtree rooted at `hkey` with an explicit format version.
    pub fn RegSaveKeyExW(&mut self, hkey: HKey, file_path: &str, flags: u32) -> LStatus {
        if file_path.is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        if self.enforce_privileges && !self.current_process_has_privilege(SE_BACKUP_PRIVILEGE) {
            return ERROR_PRIVILEGE_NOT_HELD;
        }
        let key_lower = file_path.to_ascii_lowercase();
        if self.hive_files.contains_key(&key_lower) {
            return ERROR_ALREADY_EXISTS;
        }
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return ERROR_INVALID_HANDLE;
        };
        let root_name = path.rsplit('\\').next().unwrap_or(&path).to_string();
        let snapshot = match capture_subtree(&mut self.host.registry, &self.key_acls, hkey, root_name) {
            Ok(s) => s,
            Err(e) => return e,
        };
        let format_ver = if flags == 0 { REG_STANDARD_FORMAT } else { flags };
        let (seq, ts) = self.next_hive_meta();
        let bytes = encode_regf_hive(&snapshot, format_ver, seq, ts);
        self.hive_files.insert(key_lower, bytes);
        ERROR_SUCCESS
    }

    /// `RegRestoreKeyW`: replaces the contents of `hkey` from a saved `regf` hive file,
    /// restoring values, subkeys, and per-key security descriptors.
    pub fn RegRestoreKeyW(&mut self, hkey: HKey, file_path: &str, flags: u32) -> LStatus {
        if file_path.is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        if self.enforce_privileges && !self.current_process_has_privilege(SE_RESTORE_PRIVILEGE) {
            return ERROR_PRIVILEGE_NOT_HELD;
        }
        let Some(path) = self.host.registry.handle_path(hkey) else {
            return ERROR_INVALID_HANDLE;
        };
        let Some(bytes) = self.hive_files.get(&file_path.to_ascii_lowercase()).cloned() else {
            return ERROR_FILE_NOT_FOUND;
        };
        let snapshot = match decode_regf_hive(&bytes) {
            Ok(s) => s,
            Err(e) => return e,
        };
        let clear_status = self.host.registry.RegDeleteTreeW(hkey, None);
        if clear_status != ERROR_SUCCESS {
            return clear_status;
        }
        let create_opts = if (flags & REG_WHOLE_HIVE_VOLATILE) != 0 {
            crate::advapi32_hot::REG_OPTION_VOLATILE
        } else {
            REG_OPTION_NON_VOLATILE
        };
        let st = apply_hive_node(
            &mut self.host.registry,
            &mut self.key_acls,
            hkey,
            &snapshot,
            create_opts,
        );
        if st == ERROR_SUCCESS {
            self.mark_path_dirty(&normalize_reg_path(&path));
        }
        st
    }

    /// `RegLoadKeyW`: mounts a saved `regf` hive file under `HKEY_LOCAL_MACHINE\subkey`
    /// or `HKEY_USERS\subkey`.
    pub fn RegLoadKeyW(&mut self, hkey: HKey, subkey: &str, file_path: &str) -> LStatus {
        if (hkey != HKEY_LOCAL_MACHINE && hkey != HKEY_USERS)
            || subkey.is_empty()
            || subkey.contains('\\')
            || file_path.is_empty()
        {
            return ERROR_INVALID_PARAMETER;
        }
        if self.enforce_privileges && !self.current_process_has_privilege(SE_RESTORE_PRIVILEGE) {
            return ERROR_PRIVILEGE_NOT_HELD;
        }
        let mount_key = (hkey, subkey.to_ascii_lowercase());
        if self.loaded_hives.contains_key(&mount_key) {
            return ERROR_SHARING_VIOLATION;
        }
        let Some(bytes) = self.hive_files.get(&file_path.to_ascii_lowercase()).cloned() else {
            return ERROR_FILE_NOT_FOUND;
        };
        let snapshot = match decode_regf_hive(&bytes) {
            Ok(s) => s,
            Err(e) => return e,
        };
        let (mounted_handle, _) = match self.host.registry.RegCreateKeyExW(
            hkey,
            subkey,
            0,
            &snapshot.class,
            REG_OPTION_NON_VOLATILE,
            KEY_ALL_ACCESS,
        ) {
            Ok(v) => v,
            Err(e) => return e,
        };
        let st = apply_hive_node(
            &mut self.host.registry,
            &mut self.key_acls,
            mounted_handle,
            &snapshot,
            REG_OPTION_NON_VOLATILE,
        );
        let _ = self.host.registry.RegCloseKey(mounted_handle);
        if st != ERROR_SUCCESS {
            return st;
        }
        self.loaded_hives.insert(mount_key, file_path.to_string());
        ERROR_SUCCESS
    }

    /// `RegUnLoadKeyW`: flushes modified keys back to the backing hive file and unmounts
    /// a hive previously mounted via `RegLoadKeyW`.
    pub fn RegUnLoadKeyW(&mut self, hkey: HKey, subkey: &str) -> LStatus {
        if (hkey != HKEY_LOCAL_MACHINE && hkey != HKEY_USERS)
            || subkey.is_empty()
            || subkey.contains('\\')
        {
            return ERROR_INVALID_PARAMETER;
        }
        if self.enforce_privileges && !self.current_process_has_privilege(SE_RESTORE_PRIVILEGE) {
            return ERROR_PRIVILEGE_NOT_HELD;
        }
        let mount_key = (hkey, subkey.to_ascii_lowercase());
        let Some(backing_file) = self.loaded_hives.remove(&mount_key) else {
            return ERROR_INVALID_PARAMETER;
        };
        // Persist live changes back to the hive file before unloading.
        if let Ok(mount_h) = self.host.registry.RegOpenKeyExW(hkey, subkey, 0, KEY_READ) {
            let snap = capture_subtree(
                &mut self.host.registry,
                &self.key_acls,
                mount_h,
                subkey.to_string(),
            );
            let _ = self.host.registry.RegCloseKey(mount_h);
            if let Ok(node) = snap {
                let (seq, ts) = self.next_hive_meta();
                let bytes = encode_regf_hive(&node, REG_STANDARD_FORMAT, seq, ts);
                self.hive_files.insert(backing_file.to_ascii_lowercase(), bytes);
            }
        }
        if let Some(mount_path) = self.resolve_child_path(hkey, subkey) {
            let prefix = format!("{}\\", mount_path);
            self.key_acls
                .retain(|k, _| k != &mount_path && !k.starts_with(&prefix));
        }
        self.host.registry.RegDeleteTreeW(hkey, Some(subkey))
    }

    /// `RegConnectRegistryW`: connects to a predefined root hive on the local machine
    /// or a registered remote machine.
    pub fn RegConnectRegistryW(
        &mut self,
        machine_name: Option<&str>,
        hkey: HKey,
    ) -> Result<HKey, LStatus> {
        if hkey != HKEY_LOCAL_MACHINE && hkey != HKEY_USERS && hkey != HKEY_PERFORMANCE_DATA {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let norm = machine_name
            .map(normalize_machine_name)
            .unwrap_or_default();
        let is_local = norm.is_empty()
            || norm == "."
            || norm == "localhost"
            || norm == self.machine_name.to_ascii_lowercase();

        if is_local {
            let target = if hkey == HKEY_PERFORMANCE_DATA {
                HKEY_LOCAL_MACHINE
            } else {
                hkey
            };
            return self
                .host
                .registry
                .RegOpenKeyExW(target, "", 0, KEY_ALL_ACCESS);
        }

        let target = if hkey == HKEY_PERFORMANCE_DATA {
            HKEY_LOCAL_MACHINE
        } else {
            hkey
        };
        let store = self
            .remote_registries
            .get_mut(&norm)
            .ok_or(ERROR_BAD_NETPATH)?;
        let inner = store.RegOpenKeyExW(target, "", 0, KEY_ALL_ACCESS)?;
        Ok(self.alloc_remote_handle(norm, inner))
    }

    fn alloc_remote_handle(&mut self, machine: String, inner: HKey) -> HKey {
        let h = self.next_remote_handle;
        self.next_remote_handle = self.next_remote_handle.wrapping_add(4);
        self.remote_handles.insert(h, (machine, inner));
        h
    }

    fn query_raw_value(&self, hkey: HKey, value_name: &str) -> Result<RegValueData, LStatus> {
        if let Some((machine, inner)) = self.remote_handles.get(&hkey) {
            let store = self
                .remote_registries
                .get(machine)
                .ok_or(ERROR_INVALID_HANDLE)?;
            return store.RegQueryValueExW(*inner, value_name);
        }
        self.host.registry.RegQueryValueExW(hkey, value_name)
    }

    // ------------------------------------------------------------------------
    // Token and Privilege C-ABI Entrypoints
    // ------------------------------------------------------------------------

    /// `OpenProcessToken`: supports pseudo-handle `GetCurrentProcess()` (`-1`) as well
    /// as explicit process IDs.
    pub fn OpenProcessToken(
        &mut self,
        process_handle: u64,
        desired_access: u32,
    ) -> Result<TokenHandle, u32> {
        let pid = if process_handle == CURRENT_PROCESS_PSEUDO_HANDLE
            || process_handle == CURRENT_PROCESS_PSEUDO_HANDLE_64
        {
            self.current_pid
        } else {
            process_handle as u32
        };
        let handle = self.host.security.OpenProcessToken(pid, desired_access)?;
        self.token_meta.insert(
            handle,
            (
                TokenType::TokenPrimary,
                SecurityImpersonationLevel::SecurityImpersonation,
            ),
        );
        Ok(handle)
    }

    /// `OpenThreadToken`: supports pseudo-handle `GetCurrentThread()` (`-2`) as well
    /// as explicit thread IDs.
    pub fn OpenThreadToken(
        &mut self,
        thread_handle: u64,
        desired_access: u32,
        open_as_self: bool,
    ) -> Result<TokenHandle, u32> {
        let tid = if thread_handle == CURRENT_THREAD_PSEUDO_HANDLE
            || thread_handle == CURRENT_THREAD_PSEUDO_HANDLE_64
        {
            self.current_tid
        } else {
            thread_handle as u32
        };
        let handle = self
            .host
            .security
            .OpenThreadToken(tid, desired_access, open_as_self)?;
        self.token_meta.insert(
            handle,
            (
                TokenType::TokenImpersonation,
                SecurityImpersonationLevel::SecurityImpersonation,
            ),
        );
        Ok(handle)
    }

    /// `GetTokenInformation` (C-ABI binary buffer variant): serializes the requested
    /// `TOKEN_INFORMATION_CLASS` into `out_buf`, returning `Ok(bytes_written)` or
    /// `Err((ERROR_INSUFFICIENT_BUFFER, required_len))` when the buffer is too small.
    pub fn GetTokenInformation_bytes(
        &self,
        token_handle: TokenHandle,
        info_class_id: u32,
        out_buf: Option<&mut [u8]>,
    ) -> Result<u32, (u32, u32)> {
        let payload = self
            .serialize_token_info(token_handle, info_class_id)
            .map_err(|e| (e, 0))?;
        let required = payload.len() as u32;
        match out_buf {
            None => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) if buf.len() < payload.len() => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) => {
                buf[..payload.len()].copy_from_slice(&payload);
                Ok(required)
            }
        }
    }

    fn serialize_token_info(
        &self,
        token_handle: TokenHandle,
        info_class_id: u32,
    ) -> Result<Vec<u8>, u32> {
        match info_class_id {
            TOKEN_INFO_USER => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenUser)?
            {
                TokenInformation::TokenUser(u) => {
                    Ok(serialize_sid_and_attributes_32(&u.sid, u.attributes))
                }
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_GROUPS => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenGroups)?
            {
                TokenInformation::TokenGroups(g) => Ok(serialize_token_groups_32(&g)),
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_PRIVILEGES => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenPrivileges)?
            {
                TokenInformation::TokenPrivileges(p) => Ok(serialize_token_privileges_bytes(&p)),
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_OWNER => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenUser)?
            {
                TokenInformation::TokenUser(u) => {
                    let sid_bytes = u.sid.to_bytes();
                    let mut out = Vec::with_capacity(4 + sid_bytes.len());
                    out.extend_from_slice(&4u32.to_le_bytes());
                    out.extend_from_slice(&sid_bytes);
                    Ok(out)
                }
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_PRIMARY_GROUP => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenGroups)?
            {
                TokenInformation::TokenGroups(g) => {
                    let sid = g
                        .first()
                        .map(|x| x.sid.clone())
                        .unwrap_or_else(Sid::everyone);
                    let sid_bytes = sid.to_bytes();
                    let mut out = Vec::with_capacity(4 + sid_bytes.len());
                    out.extend_from_slice(&4u32.to_le_bytes());
                    out.extend_from_slice(&sid_bytes);
                    Ok(out)
                }
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_TYPE => {
                // Validate handle and TOKEN_QUERY access first.
                let _ = self
                    .host
                    .security
                    .GetTokenInformation(token_handle, TokenInformationClass::TokenElevation)?;
                let (tok_type, _) = self
                    .token_meta
                    .get(&token_handle)
                    .copied()
                    .unwrap_or((
                        TokenType::TokenPrimary,
                        SecurityImpersonationLevel::SecurityImpersonation,
                    ));
                Ok((tok_type as u32).to_le_bytes().to_vec())
            }
            TOKEN_INFO_IMPERSONATION_LEVEL => {
                let _ = self
                    .host
                    .security
                    .GetTokenInformation(token_handle, TokenInformationClass::TokenElevation)?;
                let (_, imp_level) = self
                    .token_meta
                    .get(&token_handle)
                    .copied()
                    .unwrap_or((
                        TokenType::TokenPrimary,
                        SecurityImpersonationLevel::SecurityImpersonation,
                    ));
                Ok((imp_level as u32).to_le_bytes().to_vec())
            }
            TOKEN_INFO_STATISTICS => {
                let user_sid = match self
                    .host
                    .security
                    .GetTokenInformation(token_handle, TokenInformationClass::TokenUser)?
                {
                    TokenInformation::TokenUser(u) => u.sid,
                    _ => return Err(ERROR_INVALID_PARAMETER),
                };
                let groups_len = match self
                    .host
                    .security
                    .GetTokenInformation(token_handle, TokenInformationClass::TokenGroups)?
                {
                    TokenInformation::TokenGroups(g) => g.len() as u32,
                    _ => 0,
                };
                let privs_len = match self
                    .host
                    .security
                    .GetTokenInformation(token_handle, TokenInformationClass::TokenPrivileges)?
                {
                    TokenInformation::TokenPrivileges(p) => p.len() as u32,
                    _ => 0,
                };
                let (tok_type, imp_level) = self
                    .token_meta
                    .get(&token_handle)
                    .copied()
                    .unwrap_or((
                        TokenType::TokenPrimary,
                        SecurityImpersonationLevel::SecurityImpersonation,
                    ));
                let auth_id_low: u32 = if user_sid == Sid::local_system() {
                    0x03E7 // SYSTEM_LUID
                } else {
                    0x0001_0000 | user_sid.sub_authorities.last().copied().unwrap_or(1)
                };
                // 56-byte TOKEN_STATISTICS layout.
                let mut out = vec![0u8; 56];
                out[0..4].copy_from_slice(&(token_handle as u32).to_le_bytes()); // TokenId.LowPart
                out[8..12].copy_from_slice(&auth_id_low.to_le_bytes()); // AuthenticationId.LowPart
                out[24..28].copy_from_slice(&(tok_type as u32).to_le_bytes());
                out[28..32].copy_from_slice(&(imp_level as u32).to_le_bytes());
                out[40..44].copy_from_slice(&groups_len.to_le_bytes());
                out[44..48].copy_from_slice(&privs_len.to_le_bytes());
                Ok(out)
            }
            TOKEN_INFO_ELEVATION_TYPE => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenElevation)?
            {
                TokenInformation::TokenElevation(e) => {
                    let kind = if e.token_is_elevated {
                        TOKEN_ELEVATION_TYPE_FULL
                    } else {
                        TOKEN_ELEVATION_TYPE_LIMITED
                    };
                    Ok(kind.to_le_bytes().to_vec())
                }
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_ELEVATION => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenElevation)?
            {
                TokenInformation::TokenElevation(e) => {
                    let v: u32 = if e.token_is_elevated { 1 } else { 0 };
                    Ok(v.to_le_bytes().to_vec())
                }
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            TOKEN_INFO_INTEGRITY_LEVEL => match self
                .host
                .security
                .GetTokenInformation(token_handle, TokenInformationClass::TokenIntegrityLevel)?
            {
                TokenInformation::TokenIntegrityLevel(il) => {
                    Ok(serialize_sid_and_attributes_32(&il.sid, il.attributes))
                }
                _ => Err(ERROR_INVALID_PARAMETER),
            },
            _ => Err(ERROR_INVALID_PARAMETER),
        }
    }

    /// `AdjustTokenPrivileges` (C-ABI binary buffer variant): parses `new_state_bytes`,
    /// applies the adjustment to `token_handle`, and optionally writes `previous_state_buf`.
    /// Returns `(last_error, return_length)` where `last_error` is `ERROR_SUCCESS`,
    /// `ERROR_NOT_ALL_ASSIGNED`, `ERROR_INSUFFICIENT_BUFFER`, `ERROR_ACCESS_DENIED`,
    /// or `ERROR_INVALID_HANDLE`.
    pub fn AdjustTokenPrivileges_bytes(
        &mut self,
        token_handle: TokenHandle,
        disable_all_privileges: bool,
        new_state_bytes: Option<&[u8]>,
        previous_state_buf: Option<&mut [u8]>,
    ) -> (u32, u32) {
        let parsed = if disable_all_privileges {
            Vec::new()
        } else {
            let Some(bytes) = new_state_bytes else {
                return (ERROR_INVALID_PARAMETER, 0);
            };
            match parse_token_privileges_bytes(bytes) {
                Ok(v) => v,
                Err(e) => return (e, 0),
            }
        };

        let (prev, status) = match self.host.security.AdjustTokenPrivileges(
            token_handle,
            disable_all_privileges,
            &parsed,
        ) {
            Ok(v) => v,
            Err(e) => return (e, 0),
        };

        if let Some(out_buf) = previous_state_buf {
            let encoded = serialize_token_privileges_bytes(&prev);
            let req = encoded.len() as u32;
            if out_buf.len() < encoded.len() {
                return (ERROR_INSUFFICIENT_BUFFER, req);
            }
            out_buf[..encoded.len()].copy_from_slice(&encoded);
            (status, req)
        } else {
            (status, 0)
        }
    }

    // ------------------------------------------------------------------------
    // GetUserNameW / GetUserNameA
    // ------------------------------------------------------------------------

    /// `GetUserNameW`: copies the current user name (including terminating NUL) into `out_buf`.
    /// On success returns `Ok(chars_including_nul)`.
    /// On insufficient buffer returns `Err((ERROR_INSUFFICIENT_BUFFER, required_chars_including_nul))`.
    pub fn GetUserNameW(&self, out_buf: Option<&mut [u16]>) -> Result<u32, (u32, u32)> {
        let units: Vec<u16> = self.current_username.encode_utf16().collect();
        let required = (units.len() + 1) as u32;
        match out_buf {
            None => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) if buf.len() < units.len() + 1 => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) => {
                buf[..units.len()].copy_from_slice(&units);
                buf[units.len()] = 0;
                Ok(required)
            }
        }
    }

    /// `GetUserNameA`: ANSI counterpart to `GetUserNameW`.
    pub fn GetUserNameA(&self, out_buf: Option<&mut [u8]>) -> Result<u32, (u32, u32)> {
        let bytes = encode_cp1252_nul(&self.current_username);
        let required = bytes.len() as u32;
        match out_buf {
            None => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) if buf.len() < bytes.len() => Err((ERROR_INSUFFICIENT_BUFFER, required)),
            Some(buf) => {
                buf[..bytes.len()].copy_from_slice(&bytes);
                Ok(required)
            }
        }
    }

    // ------------------------------------------------------------------------
    // Service Control Manager Handles (OpenSCManagerW / OpenServiceW / CloseServiceHandle)
    // ------------------------------------------------------------------------

    /// `OpenSCManagerW`: opens a handle to the Service Control Manager database.
    pub fn OpenSCManagerW(
        &mut self,
        machine_name: Option<&str>,
        database_name: Option<&str>,
        desired_access: u32,
    ) -> Result<ScHandle, u32> {
        let h = self.next_scm_handle;
        self.next_scm_handle = self.next_scm_handle.wrapping_add(4);
        self.scm_handles.insert(
            h,
            ScmHandleKind::Manager {
                machine: machine_name.unwrap_or(&self.machine_name).to_string(),
                database: database_name.unwrap_or("ServicesActive").to_string(),
                access: if desired_access == 0 {
                    SC_MANAGER_CONNECT
                } else {
                    desired_access
                },
            },
        );
        Ok(h)
    }

    /// `OpenServiceW`: opens a handle to a named service through an open SCM handle.
    pub fn OpenServiceW(
        &mut self,
        h_sc_manager: ScHandle,
        service_name: &str,
        desired_access: u32,
    ) -> Result<ScHandle, u32> {
        match self.scm_handles.get(&h_sc_manager) {
            Some(ScmHandleKind::Manager { access, .. }) => {
                if (*access & SC_MANAGER_CONNECT) == 0 {
                    return Err(ERROR_ACCESS_DENIED);
                }
            }
            _ => return Err(ERROR_INVALID_HANDLE),
        }
        let key = service_name.to_ascii_lowercase();
        if !self.services.contains_key(&key) {
            return Err(ERROR_SERVICE_DOES_NOT_EXIST);
        }
        let h = self.next_scm_handle;
        self.next_scm_handle = self.next_scm_handle.wrapping_add(4);
        self.scm_handles.insert(
            h,
            ScmHandleKind::Service {
                service_name: key,
                access: if desired_access == 0 {
                    SERVICE_QUERY_STATUS
                } else {
                    desired_access
                },
            },
        );
        Ok(h)
    }

    /// `QueryServiceStatus`: queries the live `SERVICE_STATUS` for an open service handle.
    pub fn QueryServiceStatus(&self, h_service: ScHandle) -> Result<ServiceStatus, u32> {
        let (service_name, access) = match self.scm_handles.get(&h_service) {
            Some(ScmHandleKind::Service {
                service_name,
                access,
            }) => (service_name, *access),
            _ => return Err(ERROR_INVALID_HANDLE),
        };
        if (access & SERVICE_QUERY_STATUS) == 0 {
            return Err(ERROR_ACCESS_DENIED);
        }
        self.services
            .get(service_name)
            .copied()
            .ok_or(ERROR_SERVICE_DOES_NOT_EXIST)
    }

    /// `CloseServiceHandle`: closes an open SCM or service handle.
    pub fn CloseServiceHandle(&mut self, h_sc_object: ScHandle) -> Result<(), u32> {
        if self.scm_handles.remove(&h_sc_object).is_some() {
            Ok(())
        } else {
            Err(ERROR_INVALID_HANDLE)
        }
    }

    /// Returns the number of currently open SCM/service handles.
    pub fn open_scm_handle_count(&self) -> usize {
        self.scm_handles.len()
    }

    /// Returns `(machine, database)` for an open SCM manager handle.
    pub fn scm_manager_info(&self, h_sc_manager: ScHandle) -> Option<(&str, &str)> {
        match self.scm_handles.get(&h_sc_manager) {
            Some(ScmHandleKind::Manager {
                machine, database, ..
            }) => Some((machine.as_str(), database.as_str())),
            _ => None,
        }
    }
}

fn normalize_machine_name(raw: &str) -> String {
    raw.trim_start_matches('\\').to_ascii_lowercase()
}

fn convert_reg_value_to_ansi(val: &RegValueData) -> Vec<u8> {
    match val.value_type {
        REG_SZ | REG_EXPAND_SZ => {
            let s = decode_utf16le_nul(&val.data).unwrap_or_default();
            encode_cp1252_nul(&s)
        }
        REG_MULTI_SZ => {
            let items = val.as_multi_sz().unwrap_or_default();
            encode_multi_sz_cp1252(&items)
        }
        _ => val.data.clone(),
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::advapi32_hot::{
        GenericMapping, RegValueData, ERROR_NOT_ALL_ASSIGNED, ERROR_NO_MORE_ITEMS,
        HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, REG_BINARY, REG_DWORD, SE_PRIVILEGE_REMOVED,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_ALL_ACCESS,
    };
    use crate::recomp::{DialogBaseUnits, RecompDialogTree};

    #[test]
    fn cp1252_roundtrip_and_high_table() {
        let text = "Euro \u{20AC} café \u{2122} \u{2022}";
        let encoded = encode_cp1252_nul(text);
        assert_eq!(*encoded.last().unwrap(), 0);
        assert_eq!(encoded[5], 0x80); // Euro sign in CP1252
        assert_eq!(decode_cp1252_nul(&encoded), text);

        // Unmappable Unicode code point falls back to '?'.
        let fallback = encode_cp1252("ok\u{2603}");
        assert_eq!(fallback, b"ok?");
    }

    #[test]
    fn ansi_and_legacy_registry_crud_and_error_more_data() {
        let mut eng = Advapi32CompatEngine::new();

        // Legacy RegCreateKeyW + RegSetValueW (sets default value on subkey).
        let h_root = eng
            .RegCreateKeyW(HKEY_CURRENT_USER, "Software\\LegacyApp")
            .unwrap();
        assert_eq!(
            eng.RegSetValueW(h_root, Some("DefaultSub"), REG_SZ, "Hello Legacy"),
            ERROR_SUCCESS
        );
        // Reject non-REG_SZ in RegSetValueW.
        assert_eq!(
            eng.RegSetValueW(h_root, Some("DefaultSub"), REG_DWORD, "123"),
            ERROR_INVALID_PARAMETER
        );

        // Query default value with RegQueryValueA (size query, then too small, then exact).
        let q_size = eng.RegQueryValueA(h_root, Some(b"DefaultSub\0"), None);
        assert_eq!(q_size.status, ERROR_SUCCESS);
        assert_eq!(q_size.value_type, REG_SZ);
        assert_eq!(q_size.bytes_required, 13); // "Hello Legacy\0"

        let mut tiny = [0u8; 4];
        let q_small = eng.RegQueryValueA(h_root, Some(b"DefaultSub\0"), Some(&mut tiny));
        assert_eq!(q_small.status, ERROR_MORE_DATA);
        assert_eq!(q_small.bytes_required, 13);

        let mut exact = vec![0u8; q_size.bytes_required as usize];
        let q_ok = eng.RegQueryValueA(h_root, Some(b"DefaultSub\0"), Some(&mut exact));
        assert_eq!(q_ok.status, ERROR_SUCCESS);
        assert_eq!(exact, b"Hello Legacy\0");

        // ANSI RegOpenKeyExA + RegSetValueExA (with CP1252 Euro sign and unterminated input).
        let h_sub = eng
            .RegOpenKeyExA(h_root, b"DefaultSub\0", 0, KEY_ALL_ACCESS)
            .unwrap();
        let ansi_val = b"Price: 5\x80"; // no NUL terminator on input
        assert_eq!(
            eng.RegSetValueExA(h_sub, b"Cost\0", REG_SZ, ansi_val),
            ERROR_SUCCESS
        );
        assert_eq!(
            eng.RegSetValueExA(h_sub, b"Expand\0", REG_EXPAND_SZ, b"%WINDIR%\\sys"),
            ERROR_SUCCESS
        );
        assert_eq!(
            eng.RegSetValueExA(h_sub, b"Flags\0", REG_DWORD, &42u32.to_le_bytes()),
            ERROR_SUCCESS
        );

        // Stored value in RegistryStore is NUL-terminated UTF-16LE.
        let wide_stored = eng.host.registry.RegQueryValueExW(h_sub, "Cost").unwrap();
        assert_eq!(wide_stored.as_string().as_deref(), Some("Price: 5\u{20AC}"));

        // Read back via RegQueryValueExA: NUL-terminated CP1252.
        let mut out = [0u8; 32];
        let r = eng.RegQueryValueExA(h_sub, b"Cost\0", Some(&mut out));
        assert_eq!(r.status, ERROR_SUCCESS);
        assert_eq!(r.value_type, REG_SZ);
        assert_eq!(&out[..r.bytes_required as usize], b"Price: 5\x80\0");

        // RegFlushKey validates handles.
        assert_eq!(eng.RegFlushKey(h_sub), ERROR_SUCCESS);
        assert_eq!(eng.flush_count(), 1);
        assert_eq!(eng.RegFlushKey(0xDEAD_BEEF), ERROR_INVALID_HANDLE);

        // RegDeleteValueA + RegDeleteKeyA.
        assert_eq!(eng.RegDeleteValueA(h_sub, b"Cost\0"), ERROR_SUCCESS);
        assert_eq!(eng.RegDeleteValueA(h_sub, b"Cost\0"), ERROR_FILE_NOT_FOUND);
        assert_eq!(eng.RegCloseKey(h_sub), ERROR_SUCCESS);
        assert_eq!(eng.RegDeleteKeyA(h_root, b"DefaultSub\0"), ERROR_SUCCESS);
        assert_eq!(eng.RegDeleteKeyW(HKEY_CURRENT_USER, "Software\\LegacyApp"), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_root), ERROR_SUCCESS);
    }

    #[test]
    fn legacy_reg_enum_key_w_and_ansi_enum() {
        let mut eng = Advapi32CompatEngine::new();
        let h = eng.RegCreateKeyW(HKEY_CURRENT_USER, "Software\\EnumRoot").unwrap();
        let h_a = eng.RegCreateKeyW(h, "Alpha").unwrap();
        let h_b = eng.RegCreateKeyW(h, "BetaKey").unwrap();
        assert_eq!(eng.RegCloseKey(h_a), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_b), ERROR_SUCCESS);

        // Buffer too small -> ERROR_MORE_DATA.
        let mut small_w = [0u16; 3];
        assert_eq!(eng.RegEnumKeyW(h, 0, &mut small_w), ERROR_MORE_DATA);

        // Exact buffer -> NUL-terminated UTF-16.
        let mut buf_w = [0u16; 16];
        assert_eq!(eng.RegEnumKeyW(h, 0, &mut buf_w), ERROR_SUCCESS);
        let first = String::from_utf16_lossy(&buf_w[..5]);
        assert_eq!(first, "Alpha");
        assert_eq!(buf_w[5], 0);

        // ANSI RegEnumKeyA.
        let mut buf_a = [0u8; 16];
        assert_eq!(eng.RegEnumKeyA(h, 1, &mut buf_a), ERROR_SUCCESS);
        assert_eq!(decode_cp1252_nul(&buf_a), "BetaKey");

        // Past end -> ERROR_NO_MORE_ITEMS.
        assert_eq!(eng.RegEnumKeyW(h, 2, &mut buf_w), ERROR_NO_MORE_ITEMS);
        assert_eq!(eng.RegCloseKey(h), ERROR_SUCCESS);
    }

    #[test]
    fn regedit_save_restore_load_unload_and_remote_connect() {
        let mut eng = Advapi32CompatEngine::new();

        // Populate a subtree to save.
        let h_src = eng
            .RegCreateKeyW(HKEY_CURRENT_USER, "Software\\HiveSrc")
            .unwrap();
        assert_eq!(
            eng.host
                .registry
                .set_value_data(h_src, "Version", &RegValueData::dword(7)),
            ERROR_SUCCESS
        );
        let h_child = eng.RegCreateKeyW(h_src, "Nested").unwrap();
        assert_eq!(
            eng.host
                .registry
                .set_value_data(h_child, "Label", &RegValueData::sz("SavedHive")),
            ERROR_SUCCESS
        );
        assert_eq!(eng.RegCloseKey(h_child), ERROR_SUCCESS);

        // Enforce SE_BACKUP_PRIVILEGE when privilege enforcement is active.
        eng.enforce_privileges = true;
        assert_eq!(
            eng.RegSaveKeyW(h_src, "C:\\temp\\test.hiv"),
            ERROR_PRIVILEGE_NOT_HELD
        );

        // Enable SeBackupPrivilege and SeRestorePrivilege on the process token?
        // Note: OpenProcessToken opens a copy; enable directly on process token via host.
        let mut sys_tok = SecurityToken::system_token();
        for p in &mut sys_tok.privileges {
            if p.luid.low_part == SE_BACKUP_PRIVILEGE || p.luid.low_part == SE_RESTORE_PRIVILEGE {
                p.attributes |= SE_PRIVILEGE_ENABLED;
            }
        }
        eng.host.security.set_process_token(eng.current_pid, sys_tok);

        assert_eq!(eng.RegSaveKeyW(h_src, "C:\\temp\\test.hiv"), ERROR_SUCCESS);
        // Verify regf magic header.
        let raw = eng.hive_file_bytes("C:\\temp\\test.hiv").unwrap();
        assert_eq!(&raw[0..4], b"regf");
        // Saving over existing path fails with ERROR_ALREADY_EXISTS.
        assert_eq!(
            eng.RegSaveKeyW(h_src, "C:\\temp\\test.hiv"),
            ERROR_ALREADY_EXISTS
        );
        assert_eq!(eng.RegCloseKey(h_src), ERROR_SUCCESS);

        // RegRestoreKeyW into a fresh destination key.
        let h_dst = eng
            .RegCreateKeyW(HKEY_CURRENT_USER, "Software\\HiveDst")
            .unwrap();
        assert_eq!(
            eng.RegRestoreKeyW(h_dst, "C:\\temp\\test.hiv", REG_FORCE_RESTORE),
            ERROR_SUCCESS
        );
        assert_eq!(
            eng.host
                .registry
                .RegQueryValueExW(h_dst, "Version")
                .unwrap()
                .as_dword(),
            Some(7)
        );
        let h_nested = eng.RegOpenKeyW(h_dst, "Nested").unwrap();
        assert_eq!(
            eng.host
                .registry
                .RegQueryValueExW(h_nested, "Label")
                .unwrap()
                .as_string()
                .as_deref(),
            Some("SavedHive")
        );
        assert_eq!(eng.RegCloseKey(h_nested), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_dst), ERROR_SUCCESS);

        // RegLoadKeyW / RegUnLoadKeyW under HKEY_USERS.
        assert_eq!(
            eng.RegLoadKeyW(HKEY_CURRENT_USER, "BadRoot", "C:\\temp\\test.hiv"),
            ERROR_INVALID_PARAMETER
        );
        assert_eq!(
            eng.RegLoadKeyW(HKEY_USERS, "TempUser", "C:\\temp\\test.hiv"),
            ERROR_SUCCESS
        );
        // Double mount -> ERROR_SHARING_VIOLATION.
        assert_eq!(
            eng.RegLoadKeyW(HKEY_USERS, "TempUser", "C:\\temp\\test.hiv"),
            ERROR_SHARING_VIOLATION
        );
        let h_mounted = eng.RegOpenKeyW(HKEY_USERS, "TempUser\\Nested").unwrap();
        assert_eq!(
            eng.host
                .registry
                .RegQueryValueExW(h_mounted, "Label")
                .unwrap()
                .as_string()
                .as_deref(),
            Some("SavedHive")
        );
        assert_eq!(eng.RegCloseKey(h_mounted), ERROR_SUCCESS);
        assert_eq!(eng.RegUnLoadKeyW(HKEY_USERS, "TempUser"), ERROR_SUCCESS);
        assert_eq!(
            eng.RegOpenKeyW(HKEY_USERS, "TempUser"),
            Err(ERROR_FILE_NOT_FOUND)
        );

        // RegConnectRegistryW (local + registered remote + unknown remote).
        let mut remote_store = RegistryStore::new();
        let (rh, _) = remote_store
            .RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                "SOFTWARE\\RemoteOnly",
                0,
                "",
                REG_OPTION_NON_VOLATILE,
                KEY_ALL_ACCESS,
            )
            .unwrap();
        let _ = remote_store.set_value_data(rh, "Host", &RegValueData::sz("SERVER01"));
        let _ = remote_store.RegCloseKey(rh);
        eng.register_remote_machine("\\\\SERVER01", remote_store);

        assert_eq!(
            eng.RegConnectRegistryW(Some("\\\\MISSING"), HKEY_LOCAL_MACHINE),
            Err(ERROR_BAD_NETPATH)
        );
        assert_eq!(
            eng.RegConnectRegistryW(Some("\\\\SERVER01"), HKEY_CLASSES_ROOT),
            Err(ERROR_INVALID_PARAMETER)
        );
        let h_rem_root = eng
            .RegConnectRegistryW(Some("\\\\SERVER01"), HKEY_LOCAL_MACHINE)
            .unwrap();
        let h_rem_key = eng
            .RegOpenKeyExA(h_rem_root, b"SOFTWARE\\RemoteOnly\0", 0, KEY_READ)
            .unwrap();
        let mut buf = [0u8; 32];
        let rq = eng.RegQueryValueExA(h_rem_key, b"Host\0", Some(&mut buf));
        assert_eq!(rq.status, ERROR_SUCCESS);
        assert_eq!(&buf[..rq.bytes_required as usize], b"SERVER01\0");
        assert_eq!(eng.RegCloseKey(h_rem_key), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_rem_root), ERROR_SUCCESS);
    }

    #[test]
    fn token_privileges_lookup_and_c_abi_marshalling() {
        let mut eng = Advapi32CompatEngine::new();

        // Pseudo-handle OpenProcessToken.
        let tok = eng
            .OpenProcessToken(
                CURRENT_PROCESS_PSEUDO_HANDLE,
                TOKEN_QUERY | TOKEN_ADJUST_PRIVILEGES,
            )
            .unwrap();

        // OpenThreadToken fails with ERROR_NO_TOKEN when no impersonation token is set.
        assert_eq!(
            eng.OpenThreadToken(CURRENT_THREAD_PSEUDO_HANDLE, TOKEN_QUERY, true),
            Err(crate::advapi32_hot::ERROR_NO_TOKEN)
        );
        // Set a thread token and open via pseudo-handle.
        eng.host.security.set_thread_token(
            eng.current_tid,
            Some(SecurityToken::standard_user_token(Sid::new(5, vec![21, 1001]))),
        );
        let t_tok = eng
            .OpenThreadToken(CURRENT_THREAD_PSEUDO_HANDLE, TOKEN_QUERY, false)
            .unwrap();
        let mut elev_buf = [0u8; 4];
        let written = eng
            .GetTokenInformation_bytes(t_tok, TOKEN_INFO_ELEVATION, Some(&mut elev_buf))
            .unwrap();
        assert_eq!(written, 4);
        assert_eq!(u32::from_le_bytes(elev_buf), 0); // standard user is not elevated

        // Query TokenElevation on SYSTEM process token -> 1.
        let written2 = eng
            .GetTokenInformation_bytes(tok, TOKEN_INFO_ELEVATION, Some(&mut elev_buf))
            .unwrap();
        assert_eq!(written2, 4);
        assert_eq!(u32::from_le_bytes(elev_buf), 1);

        // Query TokenPrivileges size first -> ERROR_INSUFFICIENT_BUFFER with exact length.
        let (err, req_len) = eng
            .GetTokenInformation_bytes(tok, TOKEN_INFO_PRIVILEGES, None)
            .unwrap_err();
        assert_eq!(err, ERROR_INSUFFICIENT_BUFFER);
        let mut priv_buf = vec![0u8; req_len as usize];
        assert_eq!(
            eng.GetTokenInformation_bytes(tok, TOKEN_INFO_PRIVILEGES, Some(&mut priv_buf))
                .unwrap(),
            req_len
        );
        let parsed = parse_token_privileges_bytes(&priv_buf).unwrap();
        assert!(parsed.iter().any(|p| p.luid.low_part == SE_DEBUG_PRIVILEGE));

        // LookupPrivilegeValueW / LookupPrivilegeValueA / LookupPrivilegeNameW.
        let backup_luid = LookupPrivilegeValueW(None, "SeBackupPrivilege").unwrap();
        assert_eq!(backup_luid, Luid::new(SE_BACKUP_PRIVILEGE, 0));
        assert_eq!(
            LookupPrivilegeValueA(None, b"sedebugprivilege\0").unwrap(),
            Luid::new(SE_DEBUG_PRIVILEGE, 0)
        );
        assert_eq!(
            LookupPrivilegeNameW(None, backup_luid).unwrap(),
            "SeBackupPrivilege"
        );
        assert_eq!(
            LookupPrivilegeValueW(None, "SeDoesNotExist"),
            Err(ERROR_NO_SUCH_PRIVILEGE)
        );

        // AdjustTokenPrivileges_bytes: enable SeBackupPrivilege and capture previous state.
        let new_state = serialize_token_privileges_bytes(&[LuidAndAttributes {
            luid: backup_luid,
            attributes: SE_PRIVILEGE_ENABLED,
        }]);
        let mut prev_buf = [0u8; 64];
        let (st, prev_len) =
            eng.AdjustTokenPrivileges_bytes(tok, false, Some(&new_state), Some(&mut prev_buf));
        assert_eq!(st, ERROR_SUCCESS);
        let prev = parse_token_privileges_bytes(&prev_buf[..prev_len as usize]).unwrap();
        assert_eq!(prev.len(), 1);
        assert_eq!(prev[0].attributes & SE_PRIVILEGE_ENABLED, 0);

        // Removing an absent privilege returns ERROR_NOT_ALL_ASSIGNED.
        let missing = serialize_token_privileges_bytes(&[LuidAndAttributes {
            luid: Luid::new(35, 0),
            attributes: SE_PRIVILEGE_REMOVED,
        }]);
        let (st2, _) = eng.AdjustTokenPrivileges_bytes(tok, false, Some(&missing), None);
        assert_eq!(st2, ERROR_NOT_ALL_ASSIGNED);

        assert_eq!(eng.host.security.CloseToken(tok), ERROR_SUCCESS);
        assert_eq!(eng.host.security.CloseToken(t_tok), ERROR_SUCCESS);
    }

    #[test]
    fn security_descriptor_and_acl_binary_roundtrip_and_access_check() {
        // InitializeSecurityDescriptor rejects invalid revision.
        assert_eq!(
            InitializeSecurityDescriptor(99),
            Err(ERROR_UNKNOWN_REVISION)
        );
        let mut sd = InitializeSecurityDescriptor(SECURITY_DESCRIPTOR_REVISION).unwrap();

        // InitializeAcl validates revision and size.
        assert_eq!(InitializeAcl(4, ACL_REVISION), Err(ERROR_INSUFFICIENT_BUFFER));
        let mut acl = InitializeAcl(128, ACL_REVISION).unwrap();
        assert_eq!(
            acl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::administrators()),
            ERROR_SUCCESS
        );
        assert_eq!(
            acl.add_access_denied_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::users()),
            ERROR_SUCCESS
        );

        // Wire roundtrip of BinaryAcl.
        let acl_bytes = acl.to_bytes();
        assert_eq!(acl_bytes.len(), 128);
        let parsed_acl = BinaryAcl::from_bytes(&acl_bytes).unwrap();
        assert_eq!(parsed_acl.aces, acl.aces);

        // Wire roundtrip of BinarySecurityDescriptor.
        assert_eq!(
            SetSecurityDescriptorOwner(&mut sd, Some(Sid::administrators()), false),
            ERROR_SUCCESS
        );
        assert_eq!(
            SetSecurityDescriptorDacl(&mut sd, true, Some(acl), false),
            ERROR_SUCCESS
        );
        let sd_bytes = sd.to_self_relative_bytes();
        assert!(sd_bytes.len() >= SECURITY_DESCRIPTOR_MIN_LENGTH);
        let parsed_sd = BinarySecurityDescriptor::from_self_relative_bytes(&sd_bytes).unwrap();
        assert_eq!(parsed_sd.owner, Some(Sid::administrators()));
        assert_eq!((parsed_sd.control & SE_DACL_PRESENT) != 0, true);
        assert_eq!((parsed_sd.control & SE_SELF_RELATIVE) != 0, true);

        // Bridge into SecurityStore::AccessCheck.
        let mut eng = Advapi32CompatEngine::new();
        let sys_tok = eng
            .OpenProcessToken(CURRENT_PROCESS_PSEUDO_HANDLE, TOKEN_ALL_ACCESS)
            .unwrap();
        let hot_sd = parsed_sd.to_security_descriptor();
        let mapping = GenericMapping {
            generic_read: KEY_READ,
            generic_write: crate::advapi32_hot::KEY_WRITE,
            generic_execute: KEY_READ,
            generic_all: KEY_ALL_ACCESS,
        };
        let check = eng
            .host
            .security
            .AccessCheck(&hot_sd, sys_tok, KEY_READ, &mapping)
            .unwrap();
        assert!(check.access_status);
        assert_eq!(check.granted_access, KEY_READ);
    }

    #[test]
    fn get_user_name_is_text_unicode_and_scm_handles() {
        let mut eng = Advapi32CompatEngine::new();
        eng.current_username = "vida".to_string();

        // GetUserNameW buffer sizing.
        let (err, req) = eng.GetUserNameW(None).unwrap_err();
        assert_eq!(err, ERROR_INSUFFICIENT_BUFFER);
        assert_eq!(req, 5); // "vida\0"
        let mut name_w = [0u16; 8];
        let written = eng.GetUserNameW(Some(&mut name_w)).unwrap();
        assert_eq!(written, 5);
        assert_eq!(String::from_utf16_lossy(&name_w[..4]), "vida");
        assert_eq!(name_w[4], 0);

        // GetUserNameA.
        let mut name_a = [0u8; 8];
        assert_eq!(eng.GetUserNameA(Some(&mut name_a)).unwrap(), 5);
        assert_eq!(&name_a[..5], b"vida\0");

        // IsTextUnicode: UTF-16LE with BOM, plain ASCII, UTF-16BE with BOM, odd length.
        let utf16_bom: Vec<u8> = [0xFFu8, 0xFE, b'H', 0, b'i', 0, b'\r', 0, b'\n', 0].to_vec();
        let (is_u, flags) = IsTextUnicode(&utf16_bom, 0);
        assert!(is_u);
        assert_ne!(flags & IS_TEXT_UNICODE_SIGNATURE, 0);
        assert_ne!(flags & IS_TEXT_UNICODE_CONTROLS, 0);

        let plain_ascii = b"Hello, Windows NT!\r\n";
        let (is_u_ascii, _) = IsTextUnicode(plain_ascii, 0);
        assert!(!is_u_ascii);

        let odd_bytes = b"ABC";
        let (is_u_odd, odd_flags) = IsTextUnicode(odd_bytes, 0);
        assert!(!is_u_odd);
        assert_ne!(odd_flags & IS_TEXT_UNICODE_ODD_LENGTH, 0);

        // SCM OpenSCManagerW -> OpenServiceW -> QueryServiceStatus -> CloseServiceHandle.
        let scm = eng.OpenSCManagerW(None, None, SC_MANAGER_ALL_ACCESS).unwrap();
        assert_eq!(
            eng.OpenServiceW(scm, "NoSuchService", SERVICE_QUERY_STATUS),
            Err(ERROR_SERVICE_DOES_NOT_EXIST)
        );
        let svc = eng.OpenServiceW(scm, "RpcSs", SERVICE_ALL_ACCESS).unwrap();
        let status = eng.QueryServiceStatus(svc).unwrap();
        assert_eq!(status.current_state, SERVICE_RUNNING);
        assert_eq!(eng.open_scm_handle_count(), 2);

        assert_eq!(eng.CloseServiceHandle(svc), Ok(()));
        assert_eq!(eng.CloseServiceHandle(svc), Err(ERROR_INVALID_HANDLE));
        assert_eq!(eng.CloseServiceHandle(scm), Ok(()));
        assert_eq!(eng.open_scm_handle_count(), 0);
    }

    #[test]
    fn regedit_permissions_dialog_instantiates_and_covers_exports() {
        let tree = RecompDialogTree::from_spec(
            &REGEDIT_PERMISSIONS_DIALOG,
            0x3000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        assert_eq!(tree.dialog_res_id, IDD_REGEDIT_PERMISSIONS);
        assert_eq!(tree.children.len(), REGEDIT_PERMISSIONS_CONTROLS.len());
        assert_eq!(tree.get_dlg_item_text(IDC_PERM_OK), Some("OK"));
        assert!(COVERED_ADVAPI32_EXPORTS.contains(&"RegOpenKeyExA"));
        assert!(COVERED_ADVAPI32_EXPORTS.contains(&"OpenProcessToken"));
        assert!(COVERED_ADVAPI32_EXPORTS.contains(&"CloseServiceHandle"));
        assert!(COVERED_ADVAPI32_EXPORTS.contains(&"IsTextUnicode"));

        // Verify REG_BINARY passthrough in RegSetValueExA / RegQueryValueExA.
        let mut eng = Advapi32CompatEngine::new();
        let h = eng.RegCreateKeyW(HKEY_CURRENT_USER, "Software\\BinTest").unwrap();
        let raw = [0x00, 0xFF, 0x80, 0x42];
        assert_eq!(eng.RegSetValueExA(h, b"Raw\0", REG_BINARY, &raw), ERROR_SUCCESS);
        let mut out = [0u8; 8];
        let q = eng.RegQueryValueExA(h, b"Raw\0", Some(&mut out));
        assert_eq!(q.status, ERROR_SUCCESS);
        assert_eq!(q.value_type, REG_BINARY);
        assert_eq!(&out[..q.bytes_required as usize], &raw);
        assert_eq!(eng.RegCloseKey(h), ERROR_SUCCESS);
    }

    #[test]
    fn hkcu_hklm_user_settings_themes_and_acl_enforcement() {
        let mut eng = Advapi32CompatEngine::new();

        // Verify seeded HKCU user settings and theme values.
        let h_desk = eng
            .RegOpenKeyExW(HKEY_CURRENT_USER, "Control Panel\\Desktop", 0, KEY_READ)
            .unwrap();
        let mut buf = [0u8; 64];
        let q = eng.RegQueryValueExA(h_desk, b"WallpaperStyle\0", Some(&mut buf));
        assert_eq!(q.status, ERROR_SUCCESS);
        assert_eq!(&buf[..q.bytes_required as usize], b"2\0");
        assert_eq!(eng.RegCloseKey(h_desk), ERROR_SUCCESS);

        let h_tm = eng
            .RegOpenKeyExW(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager",
                0,
                KEY_READ,
            )
            .unwrap();
        let q_color = eng.RegQueryValueExA(h_tm, b"ColorName\0", Some(&mut buf));
        assert_eq!(q_color.status, ERROR_SUCCESS);
        assert_eq!(&buf[..q_color.bytes_required as usize], b"NormalColor\0");
        assert_eq!(eng.RegCloseKey(h_tm), ERROR_SUCCESS);

        // Switch to a standard non-elevated user token.
        let user_sid = Sid::new(5, vec![21, 1001]);
        eng.switch_user_context("vida", SecurityToken::standard_user_token(user_sid.clone()));

        // Standard user CAN read HKLM Themes.
        let h_lm_ro = eng
            .RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes",
                0,
                KEY_READ,
            )
            .unwrap();
        let q_lm = eng.RegQueryValueExA(h_lm_ro, b"InstallVisualStyleColor\0", Some(&mut buf));
        assert_eq!(q_lm.status, ERROR_SUCCESS);
        assert_eq!(&buf[..q_lm.bytes_required as usize], b"NormalColor\0");
        // Writing to a read-only HKLM key is denied by ACL check.
        assert_eq!(
            eng.RegSetValueExA(h_lm_ro, b"InstallVisualStyleColor\0", REG_SZ, b"Homestead\0"),
            ERROR_ACCESS_DENIED
        );
        assert_eq!(eng.RegCloseKey(h_lm_ro), ERROR_SUCCESS);

        // Standard user CANNOT open HKLM Themes for write or create subkeys in HKLM.
        assert_eq!(
            eng.RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes",
                0,
                KEY_WRITE,
            ),
            Err(ERROR_ACCESS_DENIED)
        );
        assert_eq!(
            eng.RegCreateKeyW(HKEY_LOCAL_MACHINE, "SOFTWARE\\UnauthorizedApp"),
            Err(ERROR_ACCESS_DENIED)
        );

        // Standard user CAN read and write their own HKCU Desktop, Colors, and ThemeManager.
        let h_cu_colors = eng
            .RegOpenKeyExW(HKEY_CURRENT_USER, "Control Panel\\Colors", 0, KEY_ALL_ACCESS)
            .unwrap();
        assert_eq!(
            eng.RegSetValueExA(h_cu_colors, b"Background\0", REG_SZ, b"32 48 96\0"),
            ERROR_SUCCESS
        );
        assert!(eng.is_hive_dirty(HKEY_CURRENT_USER));
        assert_eq!(eng.RegCloseKey(h_cu_colors), ERROR_SUCCESS);
    }

    #[test]
    fn reg_get_set_key_security_inheritance_and_explicit_deny() {
        let mut eng = Advapi32CompatEngine::new();
        let user_sid = Sid::new(5, vec![21, 2002]);

        // Create a parent theme policy key and a nested child key as SYSTEM.
        let h_parent = eng
            .RegCreateKeyW(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\PolicyLock",
            )
            .unwrap();
        let h_child = eng.RegCreateKeyW(h_parent, "LockedStyle").unwrap();

        // Restrict PolicyLock so user_sid is explicitly denied KEY_SET_VALUE while allowed KEY_READ.
        let mut sd = InitializeSecurityDescriptor(SECURITY_DESCRIPTOR_REVISION).unwrap();
        assert_eq!(sd.set_owner(Some(Sid::administrators()), false), ERROR_SUCCESS);
        let mut dacl = InitializeAcl(256, ACL_REVISION).unwrap();
        assert_eq!(
            dacl.add_access_denied_ace(ACL_REVISION, KEY_SET_VALUE | KEY_CREATE_SUB_KEY, user_sid.clone()),
            ERROR_SUCCESS
        );
        assert_eq!(
            dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::local_system()),
            ERROR_SUCCESS
        );
        assert_eq!(
            dacl.add_access_allowed_ace(ACL_REVISION, KEY_READ, user_sid.clone()),
            ERROR_SUCCESS
        );
        assert_eq!(sd.set_dacl(true, Some(dacl), false), ERROR_SUCCESS);
        assert_eq!(
            eng.RegSetKeySecurity(
                h_parent,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &sd,
            ),
            ERROR_SUCCESS
        );

        // Query via RegGetKeySecurity_bytes on the child key (inherits parent's DACL).
        let (err, req) = eng
            .RegGetKeySecurity_bytes(h_child, DACL_SECURITY_INFORMATION, None)
            .unwrap_err();
        assert_eq!(err, ERROR_INSUFFICIENT_BUFFER);
        let mut sd_buf = vec![0u8; req as usize];
        assert_eq!(
            eng.RegGetKeySecurity_bytes(h_child, DACL_SECURITY_INFORMATION, Some(&mut sd_buf))
                .unwrap(),
            req
        );
        let parsed = BinarySecurityDescriptor::from_self_relative_bytes(&sd_buf).unwrap();
        assert!(parsed.dacl.is_some());
        assert_eq!(eng.RegCloseKey(h_child), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_parent), ERROR_SUCCESS);

        // Switch to user_sid: child key inherits the DENY on write but allows KEY_READ.
        eng.switch_user_context("guest", SecurityToken::standard_user_token(user_sid));
        let h_ro = eng
            .RegOpenKeyExW(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\PolicyLock\\LockedStyle",
                0,
                KEY_READ,
            )
            .unwrap();
        assert_eq!(
            eng.RegSetValueExA(h_ro, b"ThemeActive\0", REG_SZ, b"0\0"),
            ERROR_ACCESS_DENIED
        );
        // Non-admin user also cannot overwrite the DACL (WRITE_DAC denied).
        assert_eq!(
            eng.RegSetKeySecurity(h_ro, DACL_SECURITY_INFORMATION, &sd),
            ERROR_ACCESS_DENIED
        );
        assert_eq!(eng.RegCloseKey(h_ro), ERROR_SUCCESS);
    }

    #[test]
    fn hkcu_hklm_persistence_flush_reload_and_unload_writeback() {
        let mut eng = Advapi32CompatEngine::new();
        eng.current_username = "vida".to_string();

        // Modify HKCU theme & desktop settings plus a custom ACL on ThemeManager.
        let h_tm = eng
            .RegOpenKeyExW(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager",
                0,
                KEY_ALL_ACCESS,
            )
            .unwrap();
        assert_eq!(
            eng.RegSetValueExA(h_tm, b"ColorName\0", REG_SZ, b"Metallic\0"),
            ERROR_SUCCESS
        );
        let mut custom_sd = InitializeSecurityDescriptor(SECURITY_DESCRIPTOR_REVISION).unwrap();
        assert_eq!(
            custom_sd.set_owner(Some(Sid::administrators()), false),
            ERROR_SUCCESS
        );
        let mut custom_dacl = InitializeAcl(192, ACL_REVISION).unwrap();
        assert_eq!(
            custom_dacl.add_access_allowed_ace(ACL_REVISION, KEY_ALL_ACCESS, Sid::local_system()),
            ERROR_SUCCESS
        );
        assert_eq!(
            custom_dacl.add_access_allowed_ace(ACL_REVISION, KEY_READ, Sid::users()),
            ERROR_SUCCESS
        );
        assert_eq!(custom_sd.set_dacl(true, Some(custom_dacl), false), ERROR_SUCCESS);
        assert_eq!(
            eng.RegSetKeySecurity(
                h_tm,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &custom_sd,
            ),
            ERROR_SUCCESS
        );
        assert_eq!(eng.RegCloseKey(h_tm), ERROR_SUCCESS);

        // Persist HKCU and HKLM to NTUSER.DAT and SOFTWARE regf hives.
        assert_eq!(eng.persist_user_and_machine_hives(), ERROR_SUCCESS);
        assert!(!eng.is_hive_dirty(HKEY_CURRENT_USER));
        let ntuser_path = eng.default_hive_file_path(HKEY_CURRENT_USER).unwrap();
        let raw_hive = eng.hive_file_bytes(&ntuser_path).unwrap();
        assert_eq!(&raw_hive[0..4], b"regf");
        // Verify non-zero timestamp and matching sequence numbers in regf header.
        let seq1 = u32::from_le_bytes([raw_hive[4], raw_hive[5], raw_hive[6], raw_hive[7]]);
        let seq2 = u32::from_le_bytes([raw_hive[8], raw_hive[9], raw_hive[10], raw_hive[11]]);
        let ts = u64::from_le_bytes(raw_hive[12..20].try_into().unwrap());
        assert_eq!(seq1, seq2);
        assert!(ts > 0);

        // Overwrite live ColorName and then reload NTUSER.DAT to verify persistence + ACL restore.
        let h_tm2 = eng
            .RegOpenKeyExW(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager",
                0,
                KEY_ALL_ACCESS,
            )
            .unwrap();
        assert_eq!(
            eng.RegSetValueExA(h_tm2, b"ColorName\0", REG_SZ, b"UnsavedTemp\0"),
            ERROR_SUCCESS
        );
        assert_eq!(eng.RegCloseKey(h_tm2), ERROR_SUCCESS);

        assert_eq!(eng.reload_persisted_hive(HKEY_CURRENT_USER, &ntuser_path), ERROR_SUCCESS);
        let h_tm3 = eng
            .RegOpenKeyExW(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager",
                0,
                KEY_READ,
            )
            .unwrap();
        let mut buf = [0u8; 32];
        let q = eng.RegQueryValueExA(h_tm3, b"ColorName\0", Some(&mut buf));
        assert_eq!(q.status, ERROR_SUCCESS);
        assert_eq!(&buf[..q.bytes_required as usize], b"Metallic\0");
        let restored_sd = eng
            .RegGetKeySecurity(h_tm3, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION)
            .unwrap();
        assert_eq!(restored_sd.owner, Some(Sid::administrators()));
        assert_eq!(restored_sd.dacl.unwrap().aces.len(), 2);
        assert_eq!(eng.RegCloseKey(h_tm3), ERROR_SUCCESS);

        // Verify RegLoadKeyW -> mutate -> RegUnLoadKeyW writes back changes to backing hive file.
        assert_eq!(
            eng.RegLoadKeyW(HKEY_USERS, "ProfileBackup", &ntuser_path),
            ERROR_SUCCESS
        );
        let h_mounted = eng
            .RegOpenKeyExW(
                HKEY_USERS,
                "ProfileBackup\\Control Panel\\Desktop",
                0,
                KEY_ALL_ACCESS,
            )
            .unwrap();
        assert_eq!(
            eng.RegSetValueExA(h_mounted, b"Wallpaper\0", REG_SZ, b"C:\\WINDOWS\\Bliss.bmp\0"),
            ERROR_SUCCESS
        );
        assert_eq!(eng.RegCloseKey(h_mounted), ERROR_SUCCESS);
        assert_eq!(eng.RegUnLoadKeyW(HKEY_USERS, "ProfileBackup"), ERROR_SUCCESS);

        // Remount and verify the wallpaper mutation persisted across unload/reload.
        assert_eq!(
            eng.RegLoadKeyW(HKEY_USERS, "ProfileBackup", &ntuser_path),
            ERROR_SUCCESS
        );
        let h_remount = eng
            .RegOpenKeyExW(
                HKEY_USERS,
                "ProfileBackup\\Control Panel\\Desktop",
                0,
                KEY_READ,
            )
            .unwrap();
        let mut wp_buf = [0u8; 64];
        let q_wp = eng.RegQueryValueExA(h_remount, b"Wallpaper\0", Some(&mut wp_buf));
        assert_eq!(q_wp.status, ERROR_SUCCESS);
        assert_eq!(&wp_buf[..q_wp.bytes_required as usize], b"C:\\WINDOWS\\Bliss.bmp\0");
        assert_eq!(eng.RegCloseKey(h_remount), ERROR_SUCCESS);
        assert_eq!(eng.RegUnLoadKeyW(HKEY_USERS, "ProfileBackup"), ERROR_SUCCESS);
    }

    #[test]
    fn token_statistics_and_type_reflect_primary_vs_impersonation_and_user_sid() {
        let mut eng = Advapi32CompatEngine::new();
        let p_tok = eng
            .OpenProcessToken(CURRENT_PROCESS_PSEUDO_HANDLE, TOKEN_QUERY)
            .unwrap();
        let mut type_buf = [0u8; 4];
        eng.GetTokenInformation_bytes(p_tok, TOKEN_INFO_TYPE, Some(&mut type_buf))
            .unwrap();
        assert_eq!(u32::from_le_bytes(type_buf), TokenType::TokenPrimary as u32);

        let mut stats_sys = [0u8; 56];
        eng.GetTokenInformation_bytes(p_tok, TOKEN_INFO_STATISTICS, Some(&mut stats_sys))
            .unwrap();
        assert_eq!(u32::from_le_bytes(stats_sys[8..12].try_into().unwrap()), 0x03E7);

        // Set a standard user impersonation token on current_tid.
        eng.host.security.set_thread_token(
            eng.current_tid,
            Some(SecurityToken::standard_user_token(Sid::new(5, vec![21, 1009]))),
        );
        let t_tok = eng
            .OpenThreadToken(CURRENT_THREAD_PSEUDO_HANDLE, TOKEN_QUERY, false)
            .unwrap();
        eng.GetTokenInformation_bytes(t_tok, TOKEN_INFO_TYPE, Some(&mut type_buf))
            .unwrap();
        assert_eq!(
            u32::from_le_bytes(type_buf),
            TokenType::TokenImpersonation as u32
        );
        let mut stats_usr = [0u8; 56];
        eng.GetTokenInformation_bytes(t_tok, TOKEN_INFO_STATISTICS, Some(&mut stats_usr))
            .unwrap();
        assert_eq!(
            u32::from_le_bytes(stats_usr[8..12].try_into().unwrap()),
            0x0001_0000 | 1009
        );
        assert_eq!(
            u32::from_le_bytes(stats_usr[24..28].try_into().unwrap()),
            TokenType::TokenImpersonation as u32
        );
        assert_eq!(eng.host.security.CloseToken(p_tok), ERROR_SUCCESS);
        assert_eq!(eng.host.security.CloseToken(t_tok), ERROR_SUCCESS);
    }

    #[test]
    fn remote_registry_create_set_enum_delete_routing() {
        let mut eng = Advapi32CompatEngine::new();
        eng.register_remote_machine("\\\\THEMEHOST", RegistryStore::new());
        let h_root = eng
            .RegConnectRegistryW(Some("\\\\THEMEHOST"), HKEY_LOCAL_MACHINE)
            .unwrap();
        let h_key = eng.RegCreateKeyW(h_root, "SOFTWARE\\RemoteTheme").unwrap();
        assert_eq!(
            eng.RegSetValueExA(h_key, b"Style\0", REG_SZ, b"Royale\0"),
            ERROR_SUCCESS
        );
        let mut name_buf = [0u8; 32];
        let mut data_buf = [0u8; 32];
        let (nlen, vtype, dlen) = eng
            .RegEnumValueA(h_key, 0, &mut name_buf, Some(&mut data_buf))
            .unwrap();
        assert_eq!(&name_buf[..nlen], b"Style");
        assert_eq!(vtype, REG_SZ);
        assert_eq!(&data_buf[..dlen], b"Royale\0");
        assert_eq!(eng.RegDeleteValueA(h_key, b"Style\0"), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_key), ERROR_SUCCESS);
        assert_eq!(eng.RegDeleteKeyW(h_root, "SOFTWARE\\RemoteTheme"), ERROR_SUCCESS);
        assert_eq!(eng.RegCloseKey(h_root), ERROR_SUCCESS);
    }
}
