//! Reassembled Windows 11 Command Processor (`cmd.exe`, 245,248 bytes, x86, entry RVA 0x1BD70).
//!
//! Extracted from the authentic Windows 11 Version 22H2 (`10.0.22621.608`) `cmd.exe` PE binary:
//! - 61-entry `JumpTable` at VA `0x00401178` (`DIR` through `MKLINK`, control nodes, `IF` predicates, and `eSpecialHelp`)
//! - `FindCmd` (`0x00410E90`) extension-gated command lookup (`fEnableExtensions`)
//! - `CheckSwitches` (`0x0040C1F1`) command-line switch parser (`/C`, `/K`, `/Q`, `/E`, `/V`, `/T`, `/D`, `/F`, `/A`, `/U`, `/S`)
//! - `GetVersionString` (`0x00404466`), `GetVersionRevision` (`0x004044A6`), `eVersion` (`0x00405140`),
//!   and `CmdGetBrandingString` (`0x0042904C`)
//! - `eEcho`, `eSet`, `eIf`, `eGenCmp`, `eFor`, `eChdir`, `eDirectory`, `eType`, `eVolume`, `eExit`,
//!   `ePipe`, `eAnd`, `eOr`, `eComSep`, `eSetlocal`, `eEndlocal`, `ePushDir`, `ePopDir`, and batch flow.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::ported::text_render::{TextStyle, draw_text_rgba32};

/// Default Windows console caret blink interval in milliseconds (`GetCaretBlinkTime`).
pub const CURSOR_BLINK_INTERVAL_MS: u32 = 530;

/// Authentic PE metadata extracted from `win11-cmd_win11/cmd.exe` and `win11-cmd_win11.rsrc.json`.
pub const PE_FILE_NAME: &str = "cmd.exe";
pub const PE_IMAGE_BYTES: usize = 245_248;
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_RVA: u32 = 0x1BD70;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SECTION_COUNT: usize = 6;
pub const PE_IMPORT_DLL_COUNT: usize = 41;
pub const PE_DIALOG_COUNT: usize = 0;
pub const PE_MENU_COUNT: usize = 0;
pub const PE_STRING_COUNT: usize = 0;
pub const PE_ACCELERATOR_COUNT: usize = 0;

/// Authentic `VS_VERSION_INFO` version strings from Windows 11 `cmd.exe`.
pub const PE_FILE_VERSION: &str = "10.0.22621.608";
pub const PE_PRODUCT_VERSION: &str = "10.0.22621.608";
pub const VERSION_BANNER: &str = "Microsoft Windows [Version 10.0.22621.608]";
pub const COPYRIGHT_BANNER: &str = "(c) Microsoft Corporation. All rights reserved.";
pub const COPYRIGHT_FALLBACK: &str = "Copyright (c) Microsoft Corporation. All rights reserved.";

/// Authentic `eCmdExtVer` (`0x00426740`) maximum command extensions version.
pub const CMD_EXT_VERSION: i32 = 2;

/// All 41 import DLLs from `win11-cmd_win11.rsrc.json`.
pub const IMPORT_DLLS: &[&str] = &[
    "api-ms-win-crt-string-l1-1-0.dll",
    "api-ms-win-crt-time-l1-1-0.dll",
    "api-ms-win-crt-runtime-l1-1-0.dll",
    "api-ms-win-crt-private-l1-1-0.dll",
    "ntdll.dll",
    "api-ms-win-core-libraryloader-l1-2-0.dll",
    "api-ms-win-core-synch-l1-1-0.dll",
    "api-ms-win-core-heap-l1-1-0.dll",
    "api-ms-win-core-errorhandling-l1-1-0.dll",
    "api-ms-win-core-threadpool-l1-2-0.dll",
    "api-ms-win-core-processthreads-l1-1-0.dll",
    "api-ms-win-core-localization-l1-2-0.dll",
    "api-ms-win-core-debug-l1-1-0.dll",
    "api-ms-win-core-handle-l1-1-0.dll",
    "api-ms-win-core-memory-l1-1-0.dll",
    "api-ms-win-core-console-l1-1-0.dll",
    "api-ms-win-core-file-l1-1-0.dll",
    "api-ms-win-core-string-l1-1-0.dll",
    "api-ms-win-core-processenvironment-l1-1-0.dll",
    "api-ms-win-core-console-l2-1-0.dll",
    "api-ms-win-security-base-l1-1-0.dll",
    "api-ms-win-core-sysinfo-l1-1-0.dll",
    "api-ms-win-core-timezone-l1-1-0.dll",
    "api-ms-win-core-datetime-l1-1-0.dll",
    "api-ms-win-core-systemtopology-l1-1-0.dll",
    "api-ms-win-core-console-l2-2-0.dll",
    "api-ms-win-core-processenvironment-l1-2-0.dll",
    "api-ms-win-core-registry-l1-1-0.dll",
    "api-ms-win-core-file-l2-1-0.dll",
    "api-ms-win-core-heap-l2-1-0.dll",
    "api-ms-win-core-file-l2-1-2.dll",
    "api-ms-win-core-io-l1-1-0.dll",
    "api-ms-win-core-console-l3-2-0.dll",
    "api-ms-win-core-processtopology-l1-1-0.dll",
    "api-ms-win-core-processthreads-l1-1-1.dll",
    "api-ms-win-core-profile-l1-1-0.dll",
    "api-ms-win-core-interlocked-l1-1-0.dll",
    "api-ms-win-core-misc-l1-1-0.dll",
    "api-ms-win-core-apiquery-l1-1-0.dll",
    "api-ms-win-core-delayload-l1-1-1.dll",
    "api-ms-win-core-delayload-l1-1-0.dll",
];

/// `JumpTable` flag bits observed in `FindCmd` (`0x00410E90`).
pub const CMD_FLAG_NOFLAGS: u16 = 0x0000;
pub const CMD_FLAG_CHECKDRIVES: u16 = 0x0001;
pub const CMD_FLAG_NOSWITCHES: u16 = 0x0002;
pub const CMD_FLAG_EXTCMD: u16 = 0x0004;

/// Maximum internal command index in `JUMP_TABLE` (`MKLINK` = 41).
pub const LAST_INTERNAL_CMD_INDEX: usize = 41;

/// Authentic `JumpTable` entry from VA `0x00401178` (24 bytes per entry in x86 `cmd.exe`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct JumpTableEntry {
    pub index: usize,
    pub name: Option<&'static str>,
    pub handler_va: u32,
    pub handler_name: &'static str,
    pub flags: u16,
    pub msg_id: u32,
    pub ext_msg_id: u32,
    pub no_ext_msg_id: u32,
}

/// Complete 61-entry `JumpTable` extracted verbatim from Windows 11 `cmd.exe` at VA `0x00401178`.
pub const JUMP_TABLE: &[JumpTableEntry] = &[
    JumpTableEntry { index: 0, name: Some("DIR"), handler_va: 0x00415AD0, handler_name: "eDirectory", flags: 0x0000, msg_id: 0x2382, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 1, name: Some("ERASE"), handler_va: 0x00417F10, handler_name: "eDelete", flags: 0x0000, msg_id: 0x2381, ext_msg_id: 0x400023AD, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 2, name: Some("DEL"), handler_va: 0x00417F10, handler_name: "eDelete", flags: 0x0000, msg_id: 0x2381, ext_msg_id: 0x400023AD, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 3, name: Some("TYPE"), handler_va: 0x00404440, handler_name: "eType", flags: 0x0002, msg_id: 0x238B, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 4, name: Some("COPY"), handler_va: 0x00405230, handler_name: "eCopy", flags: 0x0001, msg_id: 0x237F, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 5, name: Some("CD"), handler_va: 0x0041AF60, handler_name: "eChdir", flags: 0x0001, msg_id: 0x237D, ext_msg_id: 0x400023AE, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 6, name: Some("CHDIR"), handler_va: 0x0041AF60, handler_name: "eChdir", flags: 0x0001, msg_id: 0x237D, ext_msg_id: 0x400023AE, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 7, name: Some("RENAME"), handler_va: 0x00429030, handler_name: "eRename", flags: 0x0003, msg_id: 0x2388, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 8, name: Some("REN"), handler_va: 0x00429030, handler_name: "eRename", flags: 0x0003, msg_id: 0x2388, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 9, name: Some("ECHO"), handler_va: 0x0040B860, handler_name: "eEcho", flags: 0x0000, msg_id: 0x2392, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 10, name: Some("SET"), handler_va: 0x0040CBD0, handler_name: "eSet", flags: 0x0000, msg_id: 0x2389, ext_msg_id: 0x400023B5, no_ext_msg_id: 0x3 },
    JumpTableEntry { index: 11, name: Some("PAUSE"), handler_va: 0x004267A0, handler_name: "ePause", flags: 0x0000, msg_id: 0x2391, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 12, name: Some("DATE"), handler_va: 0x00426E60, handler_name: "eDate", flags: 0x0000, msg_id: 0x2380, ext_msg_id: 0x400023B0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 13, name: Some("TIME"), handler_va: 0x00426F30, handler_name: "eTime", flags: 0x0000, msg_id: 0x238A, ext_msg_id: 0x400023B1, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 14, name: Some("PROMPT"), handler_va: 0x00427590, handler_name: "ePrompt", flags: 0x0000, msg_id: 0x2386, ext_msg_id: 0x400023B2, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 15, name: Some("MD"), handler_va: 0x004069A0, handler_name: "eMkdir", flags: 0x0002, msg_id: 0x2384, ext_msg_id: 0x400023AF, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 16, name: Some("MKDIR"), handler_va: 0x004069A0, handler_name: "eMkdir", flags: 0x0002, msg_id: 0x2384, ext_msg_id: 0x400023AF, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 17, name: Some("RD"), handler_va: 0x0041A2A0, handler_name: "eRmdir", flags: 0x0000, msg_id: 0x2387, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 18, name: Some("RMDIR"), handler_va: 0x0041A2A0, handler_name: "eRmdir", flags: 0x0000, msg_id: 0x2387, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 19, name: Some("PATH"), handler_va: 0x00427550, handler_name: "ePath", flags: 0x0000, msg_id: 0x2385, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 20, name: Some("GOTO"), handler_va: 0x0040B8F0, handler_name: "eGoto", flags: 0x0000, msg_id: 0x2393, ext_msg_id: 0x400023B9, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 21, name: Some("SHIFT"), handler_va: 0x0041A1D0, handler_name: "eShift", flags: 0x0000, msg_id: 0x2394, ext_msg_id: 0x400023BA, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 22, name: Some("CLS"), handler_va: 0x0042A4E0, handler_name: "eCls", flags: 0x0002, msg_id: 0x237E, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 23, name: Some("CALL"), handler_va: 0x0040B100, handler_name: "eCall", flags: 0x0000, msg_id: 0x238F, ext_msg_id: 0x400023BB, no_ext_msg_id: 0x1 },
    JumpTableEntry { index: 24, name: Some("VERIFY"), handler_va: 0x0042A680, handler_name: "eVerify", flags: 0x0002, msg_id: 0x238D, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 25, name: Some("VER"), handler_va: 0x00405140, handler_name: "eVersion", flags: 0x0002, msg_id: 0x238C, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 26, name: Some("VOL"), handler_va: 0x004293B0, handler_name: "eVolume", flags: 0x0002, msg_id: 0x238E, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 27, name: Some("EXIT"), handler_va: 0x00408790, handler_name: "eExit", flags: 0x0000, msg_id: 0x2383, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 28, name: Some("SETLOCAL"), handler_va: 0x00408A60, handler_name: "eSetlocal", flags: 0x0000, msg_id: 0x40002714, ext_msg_id: 0x400023BD, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 29, name: Some("ENDLOCAL"), handler_va: 0x00418040, handler_name: "eEndlocal", flags: 0x0000, msg_id: 0x40002715, ext_msg_id: 0x400023BE, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 30, name: Some("TITLE"), handler_va: 0x0041ABD0, handler_name: "eTitle", flags: 0x0000, msg_id: 0x40002716, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 31, name: Some("START"), handler_va: 0x00419E60, handler_name: "eStart", flags: 0x0000, msg_id: 0x40002397, ext_msg_id: 0x400023BF, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 32, name: Some("DPATH"), handler_va: 0x00427510, handler_name: "eAppend", flags: 0x0000, msg_id: 0x40002717, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 33, name: Some("KEYS"), handler_va: 0x004294C0, handler_name: "eKeys", flags: 0x0002, msg_id: 0x400023C7, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 34, name: Some("MOVE"), handler_va: 0x004056C0, handler_name: "eMove", flags: 0x0001, msg_id: 0x40002718, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 35, name: Some("PUSHD"), handler_va: 0x00407530, handler_name: "ePushDir", flags: 0x0003, msg_id: 0x40002719, ext_msg_id: 0x400023B3, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 36, name: Some("POPD"), handler_va: 0x00415130, handler_name: "ePopDir", flags: 0x0003, msg_id: 0x4000271A, ext_msg_id: 0x400023B4, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 37, name: Some("ASSOC"), handler_va: 0x004287F0, handler_name: "eAssoc", flags: 0x0004, msg_id: 0x0, ext_msg_id: 0x400023A2, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 38, name: Some("FTYPE"), handler_va: 0x00428820, handler_name: "eFType", flags: 0x0004, msg_id: 0x0, ext_msg_id: 0x400023A4, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 39, name: Some("BREAK"), handler_va: 0x0041B8F0, handler_name: "eNot", flags: 0x0000, msg_id: 0x40002398, ext_msg_id: 0x400023C0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 40, name: Some("COLOR"), handler_va: 0x0042A5A0, handler_name: "eColor", flags: 0x0004, msg_id: 0x0, ext_msg_id: 0x40002723, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 41, name: Some("MKLINK"), handler_va: 0x0042E990, handler_name: "eMkLink", flags: 0x0000, msg_id: 0x4000272A, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 42, name: None, handler_va: 0x00000000, handler_name: "EXTTYP", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 43, name: Some("FOR"), handler_va: 0x00413710, handler_name: "eFor", flags: 0x0000, msg_id: 0x2396, ext_msg_id: 0x400023C1, no_ext_msg_id: 0x3 },
    JumpTableEntry { index: 44, name: Some("IF"), handler_va: 0x00413340, handler_name: "eIf", flags: 0x0000, msg_id: 0x2395, ext_msg_id: 0x400023C5, no_ext_msg_id: 0x1 },
    JumpTableEntry { index: 45, name: Some("REM"), handler_va: 0x00000000, handler_name: "eRem", flags: 0x0000, msg_id: 0x2390, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 46, name: None, handler_va: 0x0040CC00, handler_name: "eComSep", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 47, name: None, handler_va: 0x0040CC00, handler_name: "eComSep", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 48, name: None, handler_va: 0x00429F90, handler_name: "eOr", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 49, name: None, handler_va: 0x0041B850, handler_name: "eAnd", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 50, name: None, handler_va: 0x004054A0, handler_name: "ePipe", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 51, name: None, handler_va: 0x00413320, handler_name: "eParen", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 52, name: Some("CMDEXTVERSION"), handler_va: 0x00426740, handler_name: "eCmdExtVer", flags: 0x0004, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 53, name: Some("ERRORLEVEL"), handler_va: 0x00426770, handler_name: "eErrorLevel", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 54, name: Some("DEFINED"), handler_va: 0x004166F0, handler_name: "eDefined", flags: 0x0004, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 55, name: Some("EXIST"), handler_va: 0x00416710, handler_name: "eExist", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 56, name: Some("NOT"), handler_va: 0x0041B8F0, handler_name: "eNot", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 57, name: None, handler_va: 0x00414640, handler_name: "eStrCmp", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 58, name: None, handler_va: 0x00415B30, handler_name: "eGenCmp", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 59, name: None, handler_va: 0x00413320, handler_name: "eParen", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
    JumpTableEntry { index: 60, name: None, handler_va: 0x0042BFA0, handler_name: "eSpecialHelp", flags: 0x0000, msg_id: 0x0, ext_msg_id: 0x0, no_ext_msg_id: 0x0 },
];

/// Reassembly of `FindCmd` (`0x00410E90`): scans `JUMP_TABLE[0..=max_index]` case-insensitively,
/// rejecting entries marked `CMD_FLAG_EXTCMD` when `enable_extensions` is false.
pub fn find_cmd(
    name: &str,
    max_index: usize,
    enable_extensions: bool,
) -> Option<&'static JumpTableEntry> {
    let limit = max_index.min(JUMP_TABLE.len().saturating_sub(1));
    for entry in &JUMP_TABLE[..=limit] {
        if let Some(cmd_name) = entry.name {
            if cmd_name.eq_ignore_ascii_case(name) {
                if (entry.flags & CMD_FLAG_EXTCMD) != 0 && !enable_extensions {
                    continue;
                }
                return Some(entry);
            }
        }
    }
    None
}

/// Parsed command-line switches from `CheckSwitches` (`0x0040C1F1`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CmdSwitches {
    pub single_command: bool,
    pub keep_open: bool,
    pub strip_quotes: bool,
    pub echo_off: bool,
    pub disable_autorun: bool,
    pub output_unicode: bool,
    pub enable_extensions: bool,
    pub delayed_expansion: bool,
    pub file_completion: bool,
    pub default_color: Option<u8>,
    pub help_requested: bool,
    pub command_tail: Option<String>,
}

impl Default for CmdSwitches {
    fn default() -> Self {
        Self {
            single_command: false,
            keep_open: false,
            strip_quotes: false,
            echo_off: false,
            disable_autorun: false,
            output_unicode: false,
            enable_extensions: true,
            delayed_expansion: false,
            file_completion: false,
            default_color: None,
            help_requested: false,
            command_tail: None,
        }
    }
}

/// Reassembly of `CheckSwitches` (`0x0040C1F1`).
pub fn parse_switches(cmdline: &str) -> CmdSwitches {
    let mut sw = CmdSwitches::default();
    let bytes = cmdline.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'/' {
            break;
        }
        if i + 1 >= bytes.len() {
            break;
        }
        let ch = bytes[i + 1].to_ascii_lowercase();
        match ch {
            b'?' => {
                sw.help_requested = true;
                return sw;
            }
            b'q' => {
                sw.echo_off = true;
                i += 2;
            }
            b'd' => {
                sw.disable_autorun = true;
                i += 2;
            }
            b'u' => {
                sw.output_unicode = true;
                i += 2;
            }
            b'a' => {
                sw.output_unicode = false;
                i += 2;
            }
            b'x' => {
                sw.enable_extensions = true;
                i += 2;
            }
            b'y' => {
                sw.enable_extensions = false;
                i += 2;
            }
            b's' => {
                sw.strip_quotes = true;
                i += 2;
            }
            b'e' => {
                i += 2;
                if cmdline[i..].len() >= 4 && cmdline[i..i + 4].eq_ignore_ascii_case(":off") {
                    sw.enable_extensions = false;
                    i += 4;
                } else if cmdline[i..].len() >= 3 && cmdline[i..i + 3].eq_ignore_ascii_case(":on") {
                    sw.enable_extensions = true;
                    i += 3;
                } else {
                    sw.enable_extensions = true;
                }
            }
            b'f' => {
                i += 2;
                if cmdline[i..].len() >= 4 && cmdline[i..i + 4].eq_ignore_ascii_case(":off") {
                    sw.file_completion = false;
                    i += 4;
                } else if cmdline[i..].len() >= 3 && cmdline[i..i + 3].eq_ignore_ascii_case(":on") {
                    sw.file_completion = true;
                    i += 3;
                } else {
                    sw.file_completion = true;
                }
            }
            b'v' => {
                i += 2;
                if cmdline[i..].len() >= 4 && cmdline[i..i + 4].eq_ignore_ascii_case(":off") {
                    sw.delayed_expansion = false;
                    i += 4;
                } else if cmdline[i..].len() >= 3 && cmdline[i..i + 3].eq_ignore_ascii_case(":on") {
                    sw.delayed_expansion = true;
                    i += 3;
                } else {
                    sw.delayed_expansion = true;
                }
            }
            b't' => {
                i += 2;
                if i + 3 <= bytes.len()
                    && bytes[i] == b':'
                    && bytes[i + 1].is_ascii_hexdigit()
                    && bytes[i + 2].is_ascii_hexdigit()
                {
                    if sw.enable_extensions {
                        let hi = hex_nibble(bytes[i + 1]);
                        let lo = hex_nibble(bytes[i + 2]);
                        sw.default_color = Some((hi << 4) | lo);
                    }
                    i += 3;
                }
            }
            b'c' | b'r' => {
                sw.single_command = true;
                let tail = cmdline[i + 2..].trim_start();
                sw.command_tail = Some(strip_cmd_quotes(tail, sw.strip_quotes));
                return sw;
            }
            b'k' => {
                sw.keep_open = true;
                let tail = cmdline[i + 2..].trim_start();
                sw.command_tail = Some(strip_cmd_quotes(tail, sw.strip_quotes));
                return sw;
            }
            _ => {
                i += 2;
            }
        }
    }
    sw
}

fn hex_nibble(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => 0,
    }
}

fn strip_cmd_quotes(tail: &str, force_strip: bool) -> String {
    let trimmed = tail.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner = &trimmed[1..trimmed.len() - 1];
        if force_strip || !inner.contains('"') {
            return inner.to_string();
        }
    }
    trimmed.to_string()
}

/// Output captured from a `CmdWin11` invocation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CmdOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

/// File attribute flags matching Win32 `FILE_ATTRIBUTE_*` semantics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileAttrs {
    pub directory: bool,
    pub readonly: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
}

impl FileAttrs {
    pub const fn file() -> Self {
        Self {
            directory: false,
            readonly: false,
            hidden: false,
            system: false,
            archive: true,
        }
    }

    pub const fn dir() -> Self {
        Self {
            directory: true,
            readonly: false,
            hidden: false,
            system: false,
            archive: false,
        }
    }
}

/// Entry stored in the deterministic in-memory Windows filesystem.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FsEntry {
    pub path: String,
    pub attrs: FileAttrs,
    pub content: String,
    pub modified: String,
}

/// Volume metadata for `VOL` and `DIR` headers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VolumeInfo {
    pub label: String,
    pub serial: String,
    pub free_bytes: u64,
}

/// Deterministic in-memory Windows filesystem with case-insensitive path resolution.
#[derive(Clone, Debug)]
pub struct VirtualFs {
    volumes: BTreeMap<char, VolumeInfo>,
    entries: BTreeMap<String, FsEntry>,
}

impl Default for VirtualFs {
    fn default() -> Self {
        let mut fs = Self {
            volumes: BTreeMap::new(),
            entries: BTreeMap::new(),
        };
        fs.volumes.insert(
            'C',
            VolumeInfo {
                label: "Windows".to_string(),
                serial: "A4B2-19F0".to_string(),
                free_bytes: 53_687_091_200,
            },
        );
        for dir in [
            "C:\\",
            "C:\\Program Files",
            "C:\\Users",
            "C:\\Users\\Darcy Reed",
            "C:\\Users\\Darcy Reed\\Desktop",
            "C:\\Users\\Darcy Reed\\Documents",
            "C:\\Users\\Darcy Reed\\Downloads",
            "C:\\Users\\Darcy Reed\\AppData",
            "C:\\Users\\Darcy Reed\\AppData\\Local",
            "C:\\Users\\Darcy Reed\\AppData\\Local\\Temp",
            "C:\\Windows",
            "C:\\Windows\\System32",
        ] {
            fs.insert_dir(dir);
        }
        fs.insert_file("C:\\Windows\\System32\\cmd.exe", "");
        fs
    }
}

impl VirtualFs {
    pub fn add_volume(&mut self, drive: char, label: impl Into<String>, serial: impl Into<String>) {
        let d = drive.to_ascii_uppercase();
        self.volumes.insert(
            d,
            VolumeInfo {
                label: label.into(),
                serial: serial.into(),
                free_bytes: 10_737_418_240,
            },
        );
        self.insert_dir(&format!("{}:\\", d));
    }

    pub fn volume_info(&self, drive: char) -> Option<&VolumeInfo> {
        self.volumes.get(&drive.to_ascii_uppercase())
    }

    pub fn insert_dir(&mut self, path: &str) {
        let norm = normalize_abs_path(path);
        let key = norm.to_ascii_uppercase();
        self.entries.entry(key).or_insert_with(|| FsEntry {
            path: norm,
            attrs: FileAttrs::dir(),
            content: String::new(),
            modified: "12/14/2026  12:00 PM".to_string(),
        });
    }

    pub fn insert_file(&mut self, path: &str, content: impl Into<String>) {
        let norm = normalize_abs_path(path);
        if let Some(parent) = parent_path(&norm) {
            self.ensure_dir_chain(&parent);
        }
        let key = norm.to_ascii_uppercase();
        self.entries.insert(
            key,
            FsEntry {
                path: norm,
                attrs: FileAttrs::file(),
                content: content.into(),
                modified: "12/14/2026  12:00 PM".to_string(),
            },
        );
    }

    pub fn ensure_dir_chain(&mut self, path: &str) {
        let norm = normalize_abs_path(path);
        let parts: Vec<&str> = norm.split('\\').collect();
        if parts.is_empty() {
            return;
        }
        let mut cur = format!("{}\\", parts[0]);
        self.insert_dir(&cur);
        for part in &parts[1..] {
            if part.is_empty() {
                continue;
            }
            if !cur.ends_with('\\') {
                cur.push('\\');
            }
            cur.push_str(part);
            self.insert_dir(&cur);
        }
    }

    pub fn resolve(&self, cwd: &str, raw: &str) -> String {
        let cleaned = raw.trim().trim_matches('"').replace('/', "\\");
        if cleaned.is_empty() {
            return normalize_abs_path(cwd);
        }
        let bytes = cleaned.as_bytes();
        let combined = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            if bytes.len() == 2 {
                format!("{}\\", cleaned)
            } else if bytes[2] == b'\\' {
                cleaned
            } else {
                let d = (bytes[0] as char).to_ascii_uppercase();
                let cwd_drive = cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
                if d == cwd_drive {
                    format!("{}\\{}", cwd.trim_end_matches('\\'), &cleaned[2..])
                } else {
                    format!("{}:\\{}", d, &cleaned[2..])
                }
            }
        } else if cleaned.starts_with('\\') {
            let drive = cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
            format!("{}:{}", drive, cleaned)
        } else {
            format!("{}\\{}", cwd.trim_end_matches('\\'), cleaned)
        };
        normalize_abs_path(&combined)
    }

    pub fn get(&self, abs_path: &str) -> Option<&FsEntry> {
        let key = normalize_abs_path(abs_path).to_ascii_uppercase();
        self.entries.get(&key)
    }

    pub fn exists(&self, abs_path: &str) -> bool {
        if abs_path.contains('*') || abs_path.contains('?') {
            return !self.glob_matches(abs_path).is_empty();
        }
        self.get(abs_path).is_some()
    }

    pub fn is_dir(&self, abs_path: &str) -> bool {
        self.get(abs_path).map(|e| e.attrs.directory).unwrap_or(false)
    }

    pub fn read_file(&self, abs_path: &str) -> Option<&str> {
        self.get(abs_path)
            .filter(|e| !e.attrs.directory)
            .map(|e| e.content.as_str())
    }

    pub fn write_file(&mut self, abs_path: &str, content: &str, append: bool) -> Result<(), String> {
        let norm = normalize_abs_path(abs_path);
        if self.is_dir(&norm) {
            return Err("Access is denied.".to_string());
        }
        if let Some(parent) = parent_path(&norm) {
            if !self.is_dir(&parent) {
                return Err("The system cannot find the path specified.".to_string());
            }
        }
        let key = norm.to_ascii_uppercase();
        if append {
            if let Some(entry) = self.entries.get_mut(&key) {
                entry.content.push_str(content);
                return Ok(());
            }
        }
        self.entries.insert(
            key,
            FsEntry {
                path: norm,
                attrs: FileAttrs::file(),
                content: content.to_string(),
                modified: "12/14/2026  12:00 PM".to_string(),
            },
        );
        Ok(())
    }

    pub fn remove_file(&mut self, abs_path: &str) -> bool {
        let key = normalize_abs_path(abs_path).to_ascii_uppercase();
        if let Some(entry) = self.entries.get(&key) {
            if !entry.attrs.directory {
                self.entries.remove(&key);
                return true;
            }
        }
        false
    }

    pub fn remove_dir(&mut self, abs_path: &str, recursive: bool) -> Result<(), String> {
        let norm = normalize_abs_path(abs_path);
        let key = norm.to_ascii_uppercase();
        let is_dir = self
            .entries
            .get(&key)
            .map(|e| e.attrs.directory)
            .ok_or_else(|| "The system cannot find the file specified.".to_string())?;
        if !is_dir {
            return Err("The directory name is invalid.".to_string());
        }
        let prefix = if key.ends_with('\\') {
            key.clone()
        } else {
            format!("{}\\", key)
        };
        let descendants: Vec<String> = self
            .entries
            .keys()
            .filter(|k| k.starts_with(&prefix) && *k != &key)
            .cloned()
            .collect();
        if !descendants.is_empty() && !recursive {
            return Err("The directory is not empty.".to_string());
        }
        for d in descendants {
            self.entries.remove(&d);
        }
        self.entries.remove(&key);
        Ok(())
    }

    pub fn list_direct_children(&self, dir_abs: &str) -> Vec<&FsEntry> {
        let norm = normalize_abs_path(dir_abs);
        let dir_key = norm.to_ascii_uppercase();
        let prefix = if dir_key.ends_with('\\') {
            dir_key.clone()
        } else {
            format!("{}\\", dir_key)
        };
        let mut out = Vec::new();
        for (k, entry) in &self.entries {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('\\') {
                    out.push(entry);
                }
            }
        }
        out
    }

    pub fn glob_matches(&self, abs_pattern: &str) -> Vec<&FsEntry> {
        let norm = normalize_abs_path(abs_pattern);
        let (dir, pat) = match norm.rfind('\\') {
            Some(pos) => {
                let d = if pos == 2 && norm.as_bytes()[1] == b':' {
                    &norm[..=pos]
                } else {
                    &norm[..pos]
                };
                (d, &norm[pos + 1..])
            }
            None => return Vec::new(),
        };
        if !self.is_dir(dir) {
            return Vec::new();
        }
        self.list_direct_children(dir)
            .into_iter()
            .filter(|e| {
                let name = file_name(&e.path);
                wildcard_match(pat, name)
            })
            .collect()
    }
}

fn normalize_abs_path(path: &str) -> String {
    let replaced = path.replace('/', "\\");
    let bytes = replaced.as_bytes();
    let (drive, rest) = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        ((bytes[0] as char).to_ascii_uppercase(), &replaced[2..])
    } else {
        ('C', replaced.as_str())
    };
    let mut stack: Vec<&str> = Vec::new();
    for seg in rest.split('\\') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    if stack.is_empty() {
        format!("{}:\\", drive)
    } else {
        format!("{}:\\{}", drive, stack.join("\\"))
    }
}

fn parent_path(abs_path: &str) -> Option<String> {
    let norm = normalize_abs_path(abs_path);
    if norm.len() <= 3 {
        return None;
    }
    let pos = norm.rfind('\\')?;
    if pos <= 2 {
        Some(norm[..=pos].to_string())
    } else {
        Some(norm[..pos].to_string())
    }
}

fn file_name(abs_path: &str) -> &str {
    match abs_path.rfind('\\') {
        Some(pos) => &abs_path[pos + 1..],
        None => abs_path,
    }
}

/// Case-insensitive DOS/Win32 wildcard matching (`*` and `?`).
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<u8> = pattern.bytes().map(|b| b.to_ascii_uppercase()).collect();
    let t: Vec<u8> = text.bytes().map(|b| b.to_ascii_uppercase()).collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

#[derive(Clone, Debug)]
struct LocalScope {
    env: BTreeMap<String, (String, String)>,
    cwd: String,
    enable_extensions: bool,
    delayed_expansion: bool,
}

/// Zero-based `(row, col)` position inside the interactive console text buffer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct ConsoleCellPos {
    pub row: usize,
    pub col: usize,
}

/// Active text selection spanning from `anchor` to `focus` in console cell coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextSelection {
    pub anchor: ConsoleCellPos,
    pub focus: ConsoleCellPos,
    pub dragging: bool,
}

impl TextSelection {
    /// Returns `(start, end)` in ascending buffer order.
    pub fn ordered(&self) -> (ConsoleCellPos, ConsoleCellPos) {
        if self.anchor <= self.focus {
            (self.anchor, self.focus)
        } else {
            (self.focus, self.anchor)
        }
    }

    /// Returns `true` when the selection covers zero characters.
    pub fn is_empty(&self) -> bool {
        self.anchor == self.focus
    }
}

/// Running process entry reported by `TASKLIST` and updated by `START` / `TASKKILL`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessEntry {
    pub image_name: String,
    pub pid: u32,
    pub session_name: String,
    pub session_num: u32,
    pub mem_usage_kb: u64,
}

/// Virtual network adapter state inspected and mutated by `IPCONFIG`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkAdapterState {
    pub name: String,
    pub description: String,
    pub dns_suffix: String,
    pub mac_address: String,
    pub dhcp_enabled: bool,
    pub ipv6_link_local: String,
    pub ipv4_address: String,
    pub subnet_mask: String,
    pub default_gateway: String,
    pub dhcp_server: String,
    pub dns_servers: Vec<String>,
    pub ipv4_released: bool,
    pub dns_cache_flushes: u32,
}

impl Default for NetworkAdapterState {
    fn default() -> Self {
        Self {
            name: "Ethernet".to_string(),
            description: "Intel(R) PRO/1000 MT Desktop Adapter".to_string(),
            dns_suffix: "localdomain".to_string(),
            mac_address: "00-15-5D-01-23-45".to_string(),
            dhcp_enabled: true,
            ipv6_link_local: "fe80::215:5dff:fe01:2345%4".to_string(),
            ipv4_address: "192.168.1.100".to_string(),
            subnet_mask: "255.255.255.0".to_string(),
            default_gateway: "192.168.1.1".to_string(),
            dhcp_server: "192.168.1.1".to_string(),
            dns_servers: vec!["8.8.8.8".to_string(), "1.1.1.1".to_string()],
            ipv4_released: false,
            dns_cache_flushes: 0,
        }
    }
}

/// Interactive console key events for `CmdWin11::handle_key`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsoleKey {
    Char(char),
    Enter,
    Backspace,
    Delete,
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    Tab,
    ShiftTab,
    Escape,
    Insert,
    PageUp,
    PageDown,
    ShiftLeft,
    ShiftRight,
    ShiftHome,
    ShiftEnd,
    CtrlC,
    CtrlV,
    CtrlA,
    CtrlL,
    CtrlLeft,
    CtrlRight,
}

#[derive(Clone, Debug)]
struct TabCompletionState {
    prefix_before_token: String,
    suffix_after_token: String,
    candidates: Vec<String>,
    index: usize,
}

/// Live Windows 11 `cmd.exe` (`10.0.22621.608`) command processor state machine.
#[derive(Clone, Debug)]
pub struct CmdWin11 {
    pub cwd: String,
    pub echo_on: bool,
    pub enable_extensions: bool,
    pub delayed_expansion: bool,
    pub verify_on: bool,
    pub color: u8,
    pub title: String,
    pub last_ret_code: i32,
    pub exited: bool,
    pub exit_code: i32,
    pub fs: VirtualFs,
    /// Maps UPPERCASE key -> (OriginalCaseKey, Value).
    env: BTreeMap<String, (String, String)>,
    dir_stack: Vec<String>,
    local_stack: Vec<LocalScope>,
    assoc_map: BTreeMap<String, String>,
    ftype_map: BTreeMap<String, String>,
    batch_args: Vec<String>,
    random_state: u32,
    date_str: String,
    time_str: String,
    cmd_cmdline: String,
    console_lines: Vec<String>,
    input_line: String,
    input_cursor: usize,
    insert_mode: bool,
    cursor_visible: bool,
    cursor_blink_ms: u32,
    scroll_offset: usize,
    selection: Option<TextSelection>,
    clipboard: String,
    command_history: Vec<String>,
    history_index: Option<usize>,
    history_draft: String,
    tab_state: Option<TabCompletionState>,
    processes: Vec<ProcessEntry>,
    next_pid: u32,
    adapter: NetworkAdapterState,
    break_on: bool,
    keys_on: bool,
}

impl Default for CmdWin11 {
    fn default() -> Self {
        Self::new()
    }
}

impl CmdWin11 {
    pub fn new() -> Self {
        let mut cmd = Self {
            cwd: "C:\\Users\\Darcy Reed".to_string(),
            echo_on: true,
            enable_extensions: true,
            delayed_expansion: false,
            verify_on: false,
            color: 0x07,
            title: "Command Prompt".to_string(),
            last_ret_code: 0,
            exited: false,
            exit_code: 0,
            fs: VirtualFs::default(),
            env: BTreeMap::new(),
            dir_stack: Vec::new(),
            local_stack: Vec::new(),
            assoc_map: BTreeMap::new(),
            ftype_map: BTreeMap::new(),
            batch_args: Vec::new(),
            random_state: 0x1234_5678,
            date_str: "Mon 12/14/2026".to_string(),
            time_str: "12:00:00.00".to_string(),
            cmd_cmdline: "\"C:\\Windows\\System32\\cmd.exe\"".to_string(),
            console_lines: vec![
                VERSION_BANNER.to_string(),
                COPYRIGHT_BANNER.to_string(),
                String::new(),
            ],
            input_line: String::new(),
            input_cursor: 0,
            insert_mode: true,
            cursor_visible: true,
            cursor_blink_ms: 0,
            scroll_offset: 0,
            selection: None,
            clipboard: String::new(),
            command_history: Vec::new(),
            history_index: None,
            history_draft: String::new(),
            tab_state: None,
            processes: default_win11_processes(),
            next_pid: 4200,
            adapter: NetworkAdapterState::default(),
            break_on: false,
            keys_on: false,
        };
        for (k, v) in [
            ("COMSPEC", "C:\\Windows\\System32\\cmd.exe"),
            ("COMPUTERNAME", "DESKTOP-WIN11"),
            ("USERDOMAIN", "DESKTOP-WIN11"),
            ("HOMEDRIVE", "C:"),
            ("HOMEPATH", "\\Users\\Darcy Reed"),
            ("OS", "Windows_NT"),
            ("PATH", "C:\\Windows\\System32;C:\\Windows"),
            (
                "PATHEXT",
                ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC",
            ),
            ("PROMPT", "$P$G"),
            ("SYSTEMDRIVE", "C:"),
            ("SYSTEMROOT", "C:\\Windows"),
            ("TEMP", "C:\\Users\\Darcy Reed\\AppData\\Local\\Temp"),
            ("TMP", "C:\\Users\\Darcy Reed\\AppData\\Local\\Temp"),
            ("USERNAME", "Darcy Reed"),
            ("USERPROFILE", "C:\\Users\\Darcy Reed"),
            ("WINDIR", "C:\\Windows"),
        ] {
            cmd.set_env(k, v);
        }
        cmd.assoc_map.insert(".TXT".to_string(), "txtfile".to_string());
        cmd.assoc_map.insert(".BAT".to_string(), "batfile".to_string());
        cmd.assoc_map.insert(".CMD".to_string(), "cmdfile".to_string());
        cmd.ftype_map.insert(
            "TXTFILE".to_string(),
            "%SystemRoot%\\system32\\NOTEPAD.EXE %1".to_string(),
        );
        cmd.ftype_map
            .insert("CMDFILE".to_string(), "\"%1\" %*".to_string());
        cmd
    }

    /// Initializes `CmdWin11` with authentic `CheckSwitches` (`0x0040C1F1`) flags.
    pub fn from_switches(sw: &CmdSwitches) -> Self {
        let mut cmd = Self::new();
        cmd.echo_on = !sw.echo_off;
        cmd.enable_extensions = sw.enable_extensions;
        cmd.delayed_expansion = sw.delayed_expansion;
        if let Some(col) = sw.default_color {
            cmd.color = col;
        }
        cmd
    }

    /// Returns the authentic Windows 11 startup banner printed by `Init` (`0x0040A11C`).
    pub fn startup_banner(&self) -> String {
        format!("{}\r\n{}\r\n", VERSION_BANNER, COPYRIGHT_BANNER)
    }

    /// Renders the current prompt string (default `$P$G` -> `C:\Users\user>`).
    pub fn render_prompt(&self) -> String {
        let fmt = self.get_env("PROMPT").unwrap_or_else(|| "$P$G".to_string());
        let mut out = String::new();
        let mut chars = fmt.chars();
        while let Some(c) = chars.next() {
            if c == '$' {
                match chars.next().map(|x| x.to_ascii_uppercase()) {
                    Some('P') => out.push_str(&self.cwd),
                    Some('G') => out.push('>'),
                    Some('L') => out.push('<'),
                    Some('N') => {
                        if let Some(d) = self.cwd.chars().next() {
                            out.push(d);
                        }
                    }
                    Some('V') => out.push_str(VERSION_BANNER),
                    Some('D') => out.push_str(&self.date_str),
                    Some('T') => out.push_str(&self.time_str),
                    Some('_') => out.push_str("\r\n"),
                    Some('S') => out.push(' '),
                    Some('$') => out.push('$'),
                    Some('+') => {
                        for _ in 0..self.dir_stack.len() {
                            out.push('+');
                        }
                    }
                    Some(other) => {
                        out.push('$');
                        out.push(other);
                    }
                    None => out.push('$'),
                }
            } else {
                out.push(c);
            }
        }
        out
    }

    pub fn set_env(&mut self, key: &str, value: &str) {
        let upper = key.to_ascii_uppercase();
        if value.is_empty() {
            self.env.remove(&upper);
        } else {
            self.env
                .insert(upper, (key.to_string(), value.to_string()));
        }
    }

    pub fn get_env(&self, key: &str) -> Option<String> {
        let upper = key.to_ascii_uppercase();
        if let Some((_, v)) = self.env.get(&upper) {
            return Some(v.clone());
        }
        if self.enable_extensions {
            match upper.as_str() {
                "CD" => return Some(self.cwd.clone()),
                "ERRORLEVEL" => return Some(self.last_ret_code.to_string()),
                "CMDEXTVERSION" => return Some(CMD_EXT_VERSION.to_string()),
                "CMDCMDLINE" => return Some(self.cmd_cmdline.clone()),
                "DATE" => return Some(self.date_str.clone()),
                "TIME" => return Some(self.time_str.clone()),
                "HIGHESTNUMANODENUMBER" => return Some("0".to_string()),
                "RANDOM" => {
                    let r = (self.random_state >> 16) & 0x7FFF;
                    return Some(r.to_string());
                }
                _ => {}
            }
        }
        None
    }

    fn next_random(&mut self) -> u32 {
        self.random_state = self
            .random_state
            .wrapping_mul(214_013)
            .wrapping_add(2_531_011);
        (self.random_state >> 16) & 0x7FFF
    }

    /// Executes a full Windows 10 `cmd.exe` command line (with `&`, `&&`, `||`, `|`, redirections).
    pub fn execute_line(&mut self, line: &str) -> CmdOutput {
        let mut out = CmdOutput::default();
        self.exec_compound(line, None, &mut out);
        out.exit_code = self.last_ret_code;
        out
    }

    /// Executes a `cmd.exe` invocation starting from raw switches (e.g. `/C echo hi`).
    pub fn run_invocation(&mut self, cmdline: &str) -> CmdOutput {
        let sw = parse_switches(cmdline);
        self.echo_on = !sw.echo_off;
        self.enable_extensions = sw.enable_extensions;
        self.delayed_expansion = sw.delayed_expansion;
        if let Some(col) = sw.default_color {
            self.color = col;
        }
        if sw.help_requested {
            return CmdOutput {
                stdout: "Starts a new instance of the Windows command interpreter\r\n\r\nCMD [/A | /U] [/Q] [/D] [/E:ON | /E:OFF] [/F:ON | /F:OFF] [/V:ON | /V:OFF]\r\n    [[/S] [/C | /K] string]\r\n".to_string(),
                stderr: String::new(),
                exit_code: 1,
            };
        }
        if let Some(tail) = sw.command_tail {
            let mut out = self.execute_line(&tail);
            if sw.single_command {
                self.exited = true;
                self.exit_code = out.exit_code;
            }
            out.exit_code = self.last_ret_code;
            return out;
        }
        CmdOutput {
            stdout: self.startup_banner(),
            stderr: String::new(),
            exit_code: 0,
        }
    }

    /// Executes a multi-line batch script with labels, `GOTO`, `CALL :label`, `SHIFT`, and `%1..%9`.
    pub fn run_batch(&mut self, script: &str, args: &[&str]) -> CmdOutput {
        let prev_args = std::mem::replace(
            &mut self.batch_args,
            args.iter().map(|s| s.to_string()).collect(),
        );
        let lines: Vec<&str> = script.lines().collect();
        let mut out = CmdOutput::default();
        let mut pc: usize = 0;
        let mut steps: usize = 0;
        const MAX_STEPS: usize = 10_000;

        while pc < lines.len() && !self.exited && steps < MAX_STEPS {
            steps += 1;
            let raw = lines[pc].trim();
            if raw.is_empty() || raw.starts_with(':') {
                pc += 1;
                continue;
            }
            let expanded = self.expand_batch_params(raw);
            let trimmed = expanded.trim_start_matches('@').trim();
            if let Some(target) = parse_goto_target(trimmed) {
                if target.eq_ignore_ascii_case(":EOF") || target.eq_ignore_ascii_case("EOF") {
                    break;
                }
                let want = target.trim_start_matches(':');
                if let Some(idx) = find_label_line(&lines, want) {
                    pc = idx + 1;
                    continue;
                } else {
                    out.stderr.push_str(&format!(
                        "The system cannot find the batch label specified - {}\r\n",
                        want
                    ));
                    self.last_ret_code = 1;
                    break;
                }
            }
            if let Some((label, call_args)) = parse_call_label(trimmed) {
                let want = label.trim_start_matches(':');
                if let Some(idx) = find_label_line(&lines, want) {
                    let sub_script = lines[idx + 1..].join("\n");
                    let arg_refs: Vec<&str> = call_args.iter().map(|s| s.as_str()).collect();
                    let sub_out = self.run_batch(&sub_script, &arg_refs);
                    out.stdout.push_str(&sub_out.stdout);
                    out.stderr.push_str(&sub_out.stderr);
                    pc += 1;
                    continue;
                }
            }
            if trimmed.eq_ignore_ascii_case("SHIFT")
                || trimmed
                    .split_whitespace()
                    .next()
                    .map(|w| w.eq_ignore_ascii_case("SHIFT"))
                    .unwrap_or(false)
            {
                self.exec_shift(trimmed);
                pc += 1;
                continue;
            }
            if is_exit_b(trimmed) {
                self.exec_exit(trimmed, true);
                break;
            }
            self.exec_compound(&expanded, None, &mut out);
            pc += 1;
        }
        self.batch_args = prev_args;
        out.exit_code = self.last_ret_code;
        out
    }

    fn expand_batch_params(&self, line: &str) -> String {
        let mut out = String::with_capacity(line.len());
        let bytes = line.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'%' && i + 1 < bytes.len() {
                let next = bytes[i + 1];
                if next == b'*' {
                    if self.batch_args.len() > 1 {
                        out.push_str(&self.batch_args[1..].join(" "));
                    }
                    i += 2;
                    continue;
                }
                if next.is_ascii_digit() {
                    let idx = (next - b'0') as usize;
                    if let Some(val) = self.batch_args.get(idx) {
                        out.push_str(val);
                    }
                    i += 2;
                    continue;
                }
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }

    fn exec_shift(&mut self, cmd: &str) {
        let mut start = 0usize;
        if let Some(arg) = cmd.split_whitespace().nth(1) {
            if let Some(n) = arg.strip_prefix('/') {
                if let Ok(parsed) = n.parse::<usize>() {
                    start = parsed;
                }
            }
        }
        if start < self.batch_args.len() {
            self.batch_args.remove(start);
        }
    }

    fn exec_compound(&mut self, raw: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let trimmed = raw.trim();
        if trimmed.is_empty() || self.exited {
            return;
        }
        // Keep IF and FOR intact so compound statements inside their bodies stay scoped to them.
        let lead = trimmed.trim_start_matches('@').trim_start();
        let first_word = lead.split(|c: char| c.is_ascii_whitespace() || c == '(').next().unwrap_or("");
        if first_word.eq_ignore_ascii_case("IF") {
            let expanded = self.expand_percent_vars(lead);
            self.exec_if(&expanded, stdin, out);
            return;
        }
        if first_word.eq_ignore_ascii_case("FOR") {
            self.exec_for(lead, stdin, out);
            return;
        }
        if first_word.eq_ignore_ascii_case("REM") {
            return;
        }

        // Split on top-level &, &&, || outside quotes and parentheses.
        let parts = split_compound_ops(trimmed);
        if parts.len() > 1 {
            for (op, seg) in parts {
                if self.exited {
                    break;
                }
                let run_next = match op {
                    CompoundOp::First | CompoundOp::Seq => true,
                    CompoundOp::And => self.last_ret_code == 0,
                    CompoundOp::Or => self.last_ret_code != 0,
                };
                if run_next {
                    self.exec_compound(&seg, stdin, out);
                }
            }
            return;
        }

        // Split on top-level pipe `|`.
        let pipe_stages = split_top_level_char(trimmed, '|');
        if pipe_stages.len() > 1 {
            let mut pipe_in = stdin.map(|s| s.to_string());
            for (idx, stage) in pipe_stages.iter().enumerate() {
                if self.exited {
                    break;
                }
                let is_last = idx + 1 == pipe_stages.len();
                if is_last {
                    self.exec_compound(stage, pipe_in.as_deref(), out);
                } else {
                    let mut stage_out = CmdOutput::default();
                    self.exec_compound(stage, pipe_in.as_deref(), &mut stage_out);
                    out.stderr.push_str(&stage_out.stderr);
                    pipe_in = Some(stage_out.stdout);
                }
            }
            return;
        }

        // Strip enclosing parentheses block `(...)`.
        if trimmed.starts_with('(') && trimmed.ends_with(')') && matching_paren_end(trimmed) == Some(trimmed.len() - 1) {
            let inner = &trimmed[1..trimmed.len() - 1];
            self.exec_compound(inner, stdin, out);
            return;
        }

        // Expand `%VAR%` and `!VAR!` (when delayed expansion is active).
        let expanded = self.expand_percent_vars(trimmed);
        let expanded = if self.delayed_expansion {
            self.expand_delayed_vars(&expanded)
        } else {
            expanded
        };

        // Parse and apply redirections (`>`, `>>`, `2>`, `2>>`, `2>&1`, `1>&2`, `<`).
        let (clean_cmd, redir) = extract_redirections(&expanded);
        let eff_stdin = if let Some(ref in_path) = redir.stdin_file {
            let abs = self.fs.resolve(&self.cwd, in_path);
            match self.fs.read_file(&abs) {
                Some(content) => Some(content.to_string()),
                None => {
                    out.stderr
                        .push_str("The system cannot find the file specified.\r\n");
                    self.last_ret_code = 1;
                    return;
                }
            }
        } else {
            stdin.map(|s| s.to_string())
        };

        let mut local_out = CmdOutput::default();
        self.exec_simple(&clean_cmd, eff_stdin.as_deref(), &mut local_out);

        if redir.stderr_to_stdout {
            local_out.stdout.push_str(&local_out.stderr);
            local_out.stderr.clear();
        } else if redir.stdout_to_stderr {
            local_out.stderr.push_str(&local_out.stdout);
            local_out.stdout.clear();
        }

        if let Some((ref path, append)) = redir.stdout_file {
            if !path.eq_ignore_ascii_case("NUL") {
                let abs = self.fs.resolve(&self.cwd, path);
                if let Err(e) = self.fs.write_file(&abs, &local_out.stdout, append) {
                    out.stderr.push_str(&format!("{}\r\n", e));
                    self.last_ret_code = 1;
                }
            }
        } else {
            out.stdout.push_str(&local_out.stdout);
        }

        if let Some((ref path, append)) = redir.stderr_file {
            if !path.eq_ignore_ascii_case("NUL") {
                let abs = self.fs.resolve(&self.cwd, path);
                if let Err(e) = self.fs.write_file(&abs, &local_out.stderr, append) {
                    out.stderr.push_str(&format!("{}\r\n", e));
                    self.last_ret_code = 1;
                }
            }
        } else {
            out.stderr.push_str(&local_out.stderr);
        }
    }

    fn exec_simple(&mut self, raw: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let trimmed = raw.trim().trim_start_matches('@').trim();
        if trimmed.is_empty() {
            return;
        }

        // Bare drive switch (e.g. `D:`).
        let tb = trimmed.as_bytes();
        if tb.len() == 2 && tb[0].is_ascii_alphabetic() && tb[1] == b':' {
            let d = (tb[0] as char).to_ascii_uppercase();
            if self.fs.volume_info(d).is_some() {
                self.cwd = format!("{}:\\", d);
                self.last_ret_code = 0;
            } else {
                out.stderr
                    .push_str("The system cannot find the drive specified.\r\n");
                self.last_ret_code = 1;
            }
            return;
        }

        // Handle `ECHO.` / `ECHO:` / `ECHO/` / `ECHO+` delimiter forms before splitting verb.
        let (verb, rest) = split_verb_and_args(trimmed);
        let verb_upper = verb.to_ascii_uppercase();

        // Check authentic JumpTable first for internal commands (0..=41) plus REM/FOR/IF.
        if let Some(entry) = find_cmd(&verb_upper, 45, self.enable_extensions) {
            match entry.index {
                0 => self.cmd_dir(rest, out),
                1 | 2 => self.cmd_del(rest, out),
                3 => self.cmd_type(rest, out),
                4 => self.cmd_copy(rest, out),
                5 | 6 => self.cmd_cd(rest, out),
                7 | 8 => self.cmd_ren(rest, out),
                9 => self.cmd_echo(trimmed, rest, out),
                10 => self.cmd_set(rest, stdin, out),
                11 => {
                    out.stdout
                        .push_str("Press any key to continue . . . \r\n");
                    self.last_ret_code = 0;
                }
                12 => {
                    if rest.trim().eq_ignore_ascii_case("/T") {
                        out.stdout.push_str(&format!("{}\r\n", self.date_str));
                    } else {
                        out.stdout
                            .push_str(&format!("The current date is: {}\r\n", self.date_str));
                    }
                    self.last_ret_code = 0;
                }
                13 => {
                    if rest.trim().eq_ignore_ascii_case("/T") {
                        out.stdout.push_str(&format!("{}\r\n", self.time_str));
                    } else {
                        out.stdout
                            .push_str(&format!("The current time is: {}\r\n", self.time_str));
                    }
                    self.last_ret_code = 0;
                }
                14 => {
                    let arg = rest.trim();
                    if arg.is_empty() {
                        self.set_env("PROMPT", "$P$G");
                    } else {
                        self.set_env("PROMPT", arg);
                    }
                    self.last_ret_code = 0;
                }
                15 | 16 => self.cmd_mkdir(rest, out),
                17 | 18 => self.cmd_rmdir(rest, out),
                19 => self.cmd_path(rest, out),
                22 => {
                    out.stdout.push_str("\x1b[2J\x1b[H");
                    self.console_lines.clear();
                    self.scroll_offset = 0;
                    self.selection = None;
                    self.last_ret_code = 0;
                }
                23 => {
                    // Inline CALL of another command.
                    self.exec_compound(rest, stdin, out);
                }
                24 => self.cmd_verify(rest, out),
                25 => {
                    // Authentic eVersion (0x00405140): CrLf + PutStdOut(0x2350) + CrLf.
                    out.stdout
                        .push_str(&format!("\r\n{}\r\n", VERSION_BANNER));
                    self.last_ret_code = 0;
                }
                26 => self.cmd_vol(rest, out),
                27 => self.exec_exit(trimmed, false),
                28 => self.cmd_setlocal(rest),
                29 => self.cmd_endlocal(),
                30 => {
                    self.title = rest.trim().to_string();
                    self.last_ret_code = 0;
                }
                31 => self.cmd_start(rest, out),
                33 => self.cmd_keys(rest, out),
                34 => self.cmd_move(rest, out),
                35 => self.cmd_pushd(rest, out),
                36 => self.cmd_popd(out),
                37 => self.cmd_assoc(rest, out),
                38 => self.cmd_ftype(rest, out),
                39 => self.cmd_break(rest, out),
                40 => self.cmd_color(rest, out),
                41 => self.cmd_mklink(rest, out),
                43 => self.exec_for(trimmed, stdin, out),
                44 => self.exec_if(trimmed, stdin, out),
                45 => {}
                _ => {
                    self.last_ret_code = 0;
                }
            }
            return;
        }

        // Standard Windows console utilities and pipeline filters.
        match verb_upper.as_str() {
            "FIND" | "FIND.EXE" => {
                self.cmd_find(rest, stdin, out);
                return;
            }
            "SORT" | "SORT.EXE" => {
                self.cmd_sort(rest, stdin, out);
                return;
            }
            "MORE" | "MORE.COM" => {
                if let Some(s) = stdin {
                    out.stdout.push_str(s);
                }
                self.last_ret_code = 0;
                return;
            }
            "IPCONFIG" | "IPCONFIG.EXE" => {
                self.cmd_ipconfig(rest, out);
                return;
            }
            "TASKLIST" | "TASKLIST.EXE" => {
                self.cmd_tasklist(rest, out);
                return;
            }
            "TASKKILL" | "TASKKILL.EXE" => {
                self.cmd_taskkill(rest, out);
                return;
            }
            "DOSKEY" | "DOSKEY.EXE" => {
                self.cmd_doskey(rest, out);
                return;
            }
            "WHOAMI" | "WHOAMI.EXE" => {
                let domain = self
                    .get_env("USERDOMAIN")
                    .or_else(|| self.get_env("COMPUTERNAME"))
                    .unwrap_or_else(|| "DESKTOP-WIN11".to_string())
                    .to_ascii_lowercase();
                let user = self
                    .get_env("USERNAME")
                    .unwrap_or_else(|| "Darcy Reed".to_string())
                    .to_ascii_lowercase();
                let qualified = format!("{}\\{}", domain, user);
                let args = tokenize_args(rest);
                if args
                    .iter()
                    .any(|a| a.eq_ignore_ascii_case("/USER") || a.eq_ignore_ascii_case("/ALL"))
                {
                    out.stdout.push_str(
                        "\r\nUSER INFORMATION\r\n----------------\r\n\r\n\
                         User Name                    SID\r\n\
                         ============================ ============================================\r\n",
                    );
                    out.stdout.push_str(&format!(
                        "{:<28} S-1-5-21-1234567890-1234567890-1234567890-1001\r\n",
                        qualified
                    ));
                } else {
                    out.stdout.push_str(&format!("{}\r\n", qualified));
                }
                self.last_ret_code = 0;
                return;
            }
            "HOSTNAME" | "HOSTNAME.EXE" => {
                let host = self
                    .get_env("COMPUTERNAME")
                    .unwrap_or_else(|| "DESKTOP-WIN11".to_string());
                out.stdout.push_str(&format!("{}\r\n", host));
                self.last_ret_code = 0;
                return;
            }
            "HELP" | "HELP.EXE" => {
                self.cmd_help(rest, out);
                return;
            }
            _ => {}
        }

        out.stderr.push_str(&format!(
            "'{}' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n",
            verb
        ));
        self.last_ret_code = 9009;
    }

    fn cmd_echo(&mut self, full: &str, rest: &str, out: &mut CmdOutput) {
        let after_echo = if full.len() >= 4 { &full[4..] } else { "" };
        if let Some(first) = after_echo.chars().next() {
            if matches!(first, '.' | ':' | ';' | '/' | '\\' | '+' | '[' | ']') {
                out.stdout.push_str(&after_echo[1..]);
                out.stdout.push_str("\r\n");
                return;
            }
        }
        let t = rest.trim();
        if t.is_empty() {
            if self.echo_on {
                out.stdout.push_str("ECHO is on.\r\n");
            } else {
                out.stdout.push_str("ECHO is off.\r\n");
            }
        } else if t.eq_ignore_ascii_case("ON") {
            self.echo_on = true;
        } else if t.eq_ignore_ascii_case("OFF") {
            self.echo_on = false;
        } else {
            // Preserve leading whitespace after the single delimiter space after ECHO.
            let payload = after_echo.strip_prefix(' ').unwrap_or(rest);
            out.stdout.push_str(payload);
            out.stdout.push_str("\r\n");
        }
    }

    fn cmd_set(&mut self, rest: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            for (_, (orig, val)) in &self.env {
                out.stdout.push_str(&format!("{}={}\r\n", orig, val));
            }
            self.last_ret_code = 0;
            return;
        }

        if self.enable_extensions
            && trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/A")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace() || trimmed.as_bytes()[2] == b'"')
        {
            let expr = trimmed[2..].trim().trim_matches('"');
            match self.eval_set_arith(expr) {
                Ok(val) => {
                    out.stdout.push_str(&val.to_string());
                    self.last_ret_code = 0;
                }
                Err(msg) => {
                    out.stderr.push_str(&format!("{}\r\n", msg));
                    self.last_ret_code = 1;
                }
            }
            return;
        }

        if self.enable_extensions
            && trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/P")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace())
        {
            let body = trimmed[2..].trim();
            if let Some(eq) = body.find('=') {
                let var = body[..eq].trim();
                let prompt = &body[eq + 1..];
                if !prompt.is_empty() {
                    out.stdout.push_str(prompt);
                }
                if let Some(input) = stdin {
                    if let Some(first_line) = input.lines().next() {
                        self.set_env(var, first_line.trim_end_matches('\r'));
                        self.last_ret_code = 0;
                    } else {
                        self.last_ret_code = 1;
                    }
                } else {
                    self.last_ret_code = 1;
                }
                return;
            }
        }

        // Handle quoted assignment `SET "VAR=VAL"` (authentic cmd.exe behavior).
        let assign_str = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
            &trimmed[1..trimmed.len() - 1]
        } else {
            trimmed
        };

        if let Some(eq) = assign_str.find('=') {
            let var = assign_str[..eq].trim();
            let val = &assign_str[eq + 1..];
            if var.is_empty() {
                out.stderr.push_str("The syntax of the command is incorrect.\r\n");
                self.last_ret_code = 1;
                return;
            }
            self.set_env(var, val);
            self.last_ret_code = 0;
        } else {
            let prefix = assign_str.to_ascii_uppercase();
            let mut found = false;
            for (k, (orig, val)) in &self.env {
                if k.starts_with(&prefix) {
                    out.stdout.push_str(&format!("{}={}\r\n", orig, val));
                    found = true;
                }
            }
            if found {
                self.last_ret_code = 0;
            } else {
                out.stderr.push_str(&format!(
                    "Environment variable {} not defined\r\n",
                    assign_str
                ));
                self.last_ret_code = 1;
            }
        }
    }

    fn cmd_cd(&mut self, rest: &str, out: &mut CmdOutput) {
        let mut arg = rest.trim();
        if arg.is_empty() {
            out.stdout.push_str(&format!("{}\r\n", self.cwd));
            self.last_ret_code = 0;
            return;
        }
        let mut allow_drive = false;
        if arg.len() >= 2 && arg[..2].eq_ignore_ascii_case("/D") {
            allow_drive = true;
            arg = arg[2..].trim();
        }
        let target = arg.trim_matches('"');
        if target.is_empty() {
            out.stdout.push_str(&format!("{}\r\n", self.cwd));
            self.last_ret_code = 0;
            return;
        }
        let home = self
            .get_env("USERPROFILE")
            .unwrap_or_else(|| "C:\\Users\\Darcy Reed".to_string());
        let expanded = if target == "~" {
            home
        } else if let Some(sub) = target.strip_prefix("~/").or_else(|| target.strip_prefix("~\\")) {
            format!("{home}\\{sub}")
        } else {
            target.to_string()
        };
        let resolved = self.fs.resolve(&self.cwd, &expanded);
        let cur_drive = self.cwd.chars().next().unwrap_or('C').to_ascii_uppercase();
        let new_drive = resolved.chars().next().unwrap_or('C').to_ascii_uppercase();
        if !self.fs.is_dir(&resolved) {
            out.stderr
                .push_str("The system cannot find the path specified.\r\n");
            self.last_ret_code = 1;
            return;
        }
        if allow_drive || cur_drive == new_drive {
            self.cwd = resolved;
        }
        self.last_ret_code = 0;
    }

    fn cmd_dir(&mut self, rest: &str, out: &mut CmdOutput) {
        let mut bare = false;
        let mut recursive = false;
        let mut attr_dirs_only = false;
        let mut attr_files_only = false;
        let mut sort_mode: Option<String> = None;
        let mut target_arg: Option<String> = None;

        for tok in tokenize_args(rest) {
            if tok.starts_with('/') {
                let u = tok.to_ascii_uppercase();
                match u.as_str() {
                    "/B" => bare = true,
                    "/S" => recursive = true,
                    "/AD" | "/A:D" => attr_dirs_only = true,
                    "/A-D" | "/A:-D" => attr_files_only = true,
                    _ if u.starts_with("/O") => {
                        sort_mode = Some(u.trim_start_matches("/O").trim_start_matches(':').to_string());
                    }
                    _ => {}
                }
            } else if target_arg.is_none() {
                target_arg = Some(tok);
            }
        }

        let target = target_arg.unwrap_or_else(|| self.cwd.clone());
        let resolved = self.fs.resolve(&self.cwd, &target);
        let drive = resolved.chars().next().unwrap_or('C').to_ascii_uppercase();

        if !bare {
            if let Some(vol) = self.fs.volume_info(drive) {
                if vol.label.is_empty() {
                    out.stdout
                        .push_str(&format!(" Volume in drive {} has no label.\r\n", drive));
                } else {
                    out.stdout
                        .push_str(&format!(" Volume in drive {} is {}\r\n", drive, vol.label));
                }
                out.stdout
                    .push_str(&format!(" Volume Serial Number is {}\r\n\r\n", vol.serial));
            }
        }

        let (base_dir, pattern) = if self.fs.is_dir(&resolved) {
            (resolved.clone(), "*".to_string())
        } else if let Some(pos) = resolved.rfind('\\') {
            let d = if pos == 2 && resolved.as_bytes()[1] == b':' {
                resolved[..=pos].to_string()
            } else {
                resolved[..pos].to_string()
            };
            (d, resolved[pos + 1..].to_string())
        } else {
            (self.cwd.clone(), resolved.clone())
        };

        if !self.fs.is_dir(&base_dir) {
            out.stderr.push_str("File Not Found\r\n");
            self.last_ret_code = 1;
            return;
        }

        let mut dirs_to_scan = vec![base_dir.clone()];
        if recursive {
            let mut idx = 0usize;
            while idx < dirs_to_scan.len() {
                let d = dirs_to_scan[idx].clone();
                let mut subdirs: Vec<String> = self
                    .fs
                    .list_direct_children(&d)
                    .into_iter()
                    .filter(|e| e.attrs.directory)
                    .map(|e| e.path.clone())
                    .collect();
                subdirs.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
                dirs_to_scan.extend(subdirs);
                idx += 1;
            }
        }

        let mut any_found = false;
        for dir in &dirs_to_scan {
            let mut items: Vec<FsEntry> = self
                .fs
                .list_direct_children(dir)
                .into_iter()
                .filter(|e| wildcard_match(&pattern, file_name(&e.path)))
                .filter(|e| {
                    if attr_dirs_only {
                        e.attrs.directory
                    } else if attr_files_only {
                        !e.attrs.directory
                    } else {
                        true
                    }
                })
                .cloned()
                .collect();

            match sort_mode.as_deref() {
                Some("-N") => items.sort_by(|a, b| {
                    file_name(&b.path)
                        .to_ascii_lowercase()
                        .cmp(&file_name(&a.path).to_ascii_lowercase())
                }),
                Some("S") => items.sort_by_key(|e| e.content.len()),
                Some("-S") => items.sort_by(|a, b| b.content.len().cmp(&a.content.len())),
                _ => items.sort_by(|a, b| {
                    file_name(&a.path)
                        .to_ascii_lowercase()
                        .cmp(&file_name(&b.path).to_ascii_lowercase())
                }),
            }

            if items.is_empty() && (pattern != "*" || recursive) {
                continue;
            }
            any_found = true;

            if bare {
                for item in &items {
                    if recursive {
                        out.stdout.push_str(&format!("{}\r\n", item.path));
                    } else {
                        out.stdout.push_str(&format!("{}\r\n", file_name(&item.path)));
                    }
                }
            } else {
                out.stdout.push_str(&format!(" Directory of {}\r\n\r\n", dir));
                let mut file_count = 0usize;
                let mut dir_count = 0usize;
                let mut total_bytes = 0usize;
                for item in &items {
                    if item.attrs.directory {
                        dir_count += 1;
                        out.stdout.push_str(&format!(
                            "{}    <DIR>          {}\r\n",
                            item.modified,
                            file_name(&item.path)
                        ));
                    } else {
                        file_count += 1;
                        let sz = item.content.len();
                        total_bytes += sz;
                        out.stdout.push_str(&format!(
                            "{}    {:>14} {}\r\n",
                            item.modified,
                            sz,
                            file_name(&item.path)
                        ));
                    }
                }
                let free = self
                    .fs
                    .volume_info(drive)
                    .map(|v| v.free_bytes)
                    .unwrap_or(0);
                out.stdout.push_str(&format!(
                    "{:>16} File(s) {:>14} bytes\r\n",
                    file_count, total_bytes
                ));
                out.stdout.push_str(&format!(
                    "{:>16} Dir(s)  {:>14} bytes free\r\n",
                    dir_count, free
                ));
            }
        }

        if !any_found {
            out.stderr.push_str("File Not Found\r\n");
            self.last_ret_code = 1;
        } else {
            self.last_ret_code = 0;
        }
    }

    fn cmd_type(&mut self, rest: &str, out: &mut CmdOutput) {
        let args = tokenize_args(rest);
        if args.is_empty() {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let mut exit_code = 0;
        for arg in args {
            let abs = self.fs.resolve(&self.cwd, &arg);
            if let Some(content) = self.fs.read_file(&abs) {
                out.stdout.push_str(content);
            } else {
                out.stderr
                    .push_str("The system cannot find the file specified.\r\n");
                exit_code = 1;
            }
        }
        self.last_ret_code = exit_code;
    }

    fn cmd_vol(&mut self, rest: &str, out: &mut CmdOutput) {
        let arg = rest.trim();
        let drive = if !arg.is_empty() {
            arg.chars().next().unwrap_or('C').to_ascii_uppercase()
        } else {
            self.cwd.chars().next().unwrap_or('C').to_ascii_uppercase()
        };
        if let Some(vol) = self.fs.volume_info(drive) {
            if vol.label.is_empty() {
                out.stdout
                    .push_str(&format!(" Volume in drive {} has no label.\r\n", drive));
            } else {
                out.stdout
                    .push_str(&format!(" Volume in drive {} is {}\r\n", drive, vol.label));
            }
            out.stdout
                .push_str(&format!(" Volume Serial Number is {}\r\n", vol.serial));
            self.last_ret_code = 0;
        } else {
            out.stderr
                .push_str("The system cannot find the drive specified.\r\n");
            self.last_ret_code = 1;
        }
    }

    fn exec_exit(&mut self, full: &str, force_batch_only: bool) {
        let rest = full.trim()[4..].trim();
        let mut cursor = rest;
        let mut batch_only = force_batch_only;
        if cursor.len() >= 2 && cursor[..2].eq_ignore_ascii_case("/B") {
            batch_only = true;
            cursor = cursor[2..].trim();
        }
        if !cursor.is_empty() {
            if let Some(tok) = cursor.split_whitespace().next() {
                if let Ok(code) = tok.parse::<i32>() {
                    self.last_ret_code = code;
                }
            }
        }
        self.exit_code = self.last_ret_code;
        if !batch_only {
            self.exited = true;
        }
    }

    fn cmd_mkdir(&mut self, rest: &str, out: &mut CmdOutput) {
        let args = tokenize_args(rest);
        if args.is_empty() {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        for arg in args {
            let abs = self.fs.resolve(&self.cwd, &arg);
            if self.fs.exists(&abs) {
                out.stderr.push_str(&format!(
                    "A subdirectory or file {} already exists.\r\n",
                    arg
                ));
                self.last_ret_code = 1;
                return;
            }
            self.fs.ensure_dir_chain(&abs);
        }
        self.last_ret_code = 0;
    }

    fn cmd_rmdir(&mut self, rest: &str, out: &mut CmdOutput) {
        let mut recursive = false;
        let mut dirs = Vec::new();
        for tok in tokenize_args(rest) {
            if tok.eq_ignore_ascii_case("/S") || tok.eq_ignore_ascii_case("/Q") {
                if tok.eq_ignore_ascii_case("/S") {
                    recursive = true;
                }
            } else {
                dirs.push(tok);
            }
        }
        if dirs.is_empty() {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        for d in dirs {
            let abs = self.fs.resolve(&self.cwd, &d);
            if let Err(e) = self.fs.remove_dir(&abs, recursive) {
                out.stderr.push_str(&format!("{}\r\n", e));
                self.last_ret_code = 1;
                return;
            }
        }
        self.last_ret_code = 0;
    }

    fn cmd_copy(&mut self, rest: &str, out: &mut CmdOutput) {
        let args: Vec<String> = tokenize_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if args.len() < 2 {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let src = self.fs.resolve(&self.cwd, &args[0]);
        let dst = self.fs.resolve(&self.cwd, &args[1]);
        let content = match self.fs.read_file(&src) {
            Some(c) => c.to_string(),
            None => {
                out.stderr
                    .push_str("The system cannot find the file specified.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };
        let target = if self.fs.is_dir(&dst) {
            format!("{}\\{}", dst.trim_end_matches('\\'), file_name(&src))
        } else {
            dst
        };
        match self.fs.write_file(&target, &content, false) {
            Ok(()) => {
                out.stdout.push_str("        1 file(s) copied.\r\n");
                self.last_ret_code = 0;
            }
            Err(e) => {
                out.stderr.push_str(&format!("{}\r\n", e));
                self.last_ret_code = 1;
            }
        }
    }

    fn cmd_del(&mut self, rest: &str, out: &mut CmdOutput) {
        let targets: Vec<String> = tokenize_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if targets.is_empty() {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let mut deleted_any = false;
        for t in targets {
            let abs = self.fs.resolve(&self.cwd, &t);
            if abs.contains('*') || abs.contains('?') {
                let paths: Vec<String> = self
                    .fs
                    .glob_matches(&abs)
                    .into_iter()
                    .filter(|e| !e.attrs.directory)
                    .map(|e| e.path.clone())
                    .collect();
                for p in paths {
                    if self.fs.remove_file(&p) {
                        deleted_any = true;
                    }
                }
            } else if self.fs.remove_file(&abs) {
                deleted_any = true;
            }
        }
        if !deleted_any {
            out.stderr
                .push_str("Could Not Find matching file.\r\n");
        }
        self.last_ret_code = 0;
    }

    fn cmd_ren(&mut self, rest: &str, out: &mut CmdOutput) {
        let args = tokenize_args(rest);
        if args.len() < 2 {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let src = self.fs.resolve(&self.cwd, &args[0]);
        let content = match self.fs.read_file(&src) {
            Some(c) => c.to_string(),
            None => {
                out.stderr
                    .push_str("The system cannot find the file specified.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };
        let parent = parent_path(&src).unwrap_or_else(|| self.cwd.clone());
        let dst = format!(
            "{}\\{}",
            parent.trim_end_matches('\\'),
            args[1].trim_matches('"')
        );
        self.fs.remove_file(&src);
        let _ = self.fs.write_file(&dst, &content, false);
        self.last_ret_code = 0;
    }

    fn cmd_move(&mut self, rest: &str, out: &mut CmdOutput) {
        let args: Vec<String> = tokenize_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if args.len() < 2 {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let src = self.fs.resolve(&self.cwd, &args[0]);
        let dst = self.fs.resolve(&self.cwd, &args[1]);
        let content = match self.fs.read_file(&src) {
            Some(c) => c.to_string(),
            None => {
                out.stderr
                    .push_str("The system cannot find the file specified.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };
        let target = if self.fs.is_dir(&dst) {
            format!("{}\\{}", dst.trim_end_matches('\\'), file_name(&src))
        } else {
            dst
        };
        if let Err(e) = self.fs.write_file(&target, &content, false) {
            out.stderr.push_str(&format!("{}\r\n", e));
            self.last_ret_code = 1;
            return;
        }
        self.fs.remove_file(&src);
        out.stdout.push_str("        1 file(s) moved.\r\n");
        self.last_ret_code = 0;
    }

    fn cmd_pushd(&mut self, rest: &str, out: &mut CmdOutput) {
        let arg = rest.trim();
        if arg.is_empty() {
            for d in self.dir_stack.iter().rev() {
                out.stdout.push_str(&format!("{}\r\n", d));
            }
            self.last_ret_code = 0;
            return;
        }
        let target = self.fs.resolve(&self.cwd, arg);
        if !self.fs.is_dir(&target) {
            out.stderr
                .push_str("The system cannot find the path specified.\r\n");
            self.last_ret_code = 1;
            return;
        }
        self.dir_stack.push(self.cwd.clone());
        self.cwd = target;
        self.last_ret_code = 0;
    }

    fn cmd_popd(&mut self, _out: &mut CmdOutput) {
        if let Some(prev) = self.dir_stack.pop() {
            self.cwd = prev;
        }
        self.last_ret_code = 0;
    }

    fn cmd_setlocal(&mut self, rest: &str) {
        self.local_stack.push(LocalScope {
            env: self.env.clone(),
            cwd: self.cwd.clone(),
            enable_extensions: self.enable_extensions,
            delayed_expansion: self.delayed_expansion,
        });
        for tok in rest.split_whitespace() {
            if tok.eq_ignore_ascii_case("ENABLEEXTENSIONS") {
                self.enable_extensions = true;
            } else if tok.eq_ignore_ascii_case("DISABLEEXTENSIONS") {
                self.enable_extensions = false;
            } else if tok.eq_ignore_ascii_case("ENABLEDELAYEDEXPANSION") {
                self.delayed_expansion = true;
            } else if tok.eq_ignore_ascii_case("DISABLEDELAYEDEXPANSION") {
                self.delayed_expansion = false;
            }
        }
        self.last_ret_code = 0;
    }

    fn cmd_endlocal(&mut self) {
        if let Some(scope) = self.local_stack.pop() {
            self.env = scope.env;
            self.cwd = scope.cwd;
            self.enable_extensions = scope.enable_extensions;
            self.delayed_expansion = scope.delayed_expansion;
        }
        self.last_ret_code = 0;
    }

    fn cmd_path(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            match self.get_env("PATH") {
                Some(v) => out.stdout.push_str(&format!("PATH={}\r\n", v)),
                None => out.stdout.push_str("(null)\r\n"),
            }
        } else if t == ";" {
            self.set_env("PATH", "");
        } else {
            self.set_env("PATH", t.trim_start_matches('='));
        }
        self.last_ret_code = 0;
    }

    fn cmd_verify(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            out.stdout.push_str(if self.verify_on {
                "VERIFY is on.\r\n"
            } else {
                "VERIFY is off.\r\n"
            });
            self.last_ret_code = 0;
        } else if t.eq_ignore_ascii_case("ON") {
            self.verify_on = true;
            self.last_ret_code = 0;
        } else if t.eq_ignore_ascii_case("OFF") {
            self.verify_on = false;
            self.last_ret_code = 0;
        } else {
            out.stderr
                .push_str("Must specify ON or OFF.\r\n");
            self.last_ret_code = 1;
        }
    }

    fn cmd_color(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            self.color = 0x07;
            self.last_ret_code = 0;
            return;
        }
        let b = t.as_bytes();
        if b.len() == 2 && b[0].is_ascii_hexdigit() && b[1].is_ascii_hexdigit() && b[0] != b[1] {
            self.color = (hex_nibble(b[0]) << 4) | hex_nibble(b[1]);
            self.last_ret_code = 0;
        } else {
            out.stderr.push_str("Invalid color specification.\r\n");
            self.last_ret_code = 1;
        }
    }

    fn cmd_assoc(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            for (k, v) in &self.assoc_map {
                out.stdout.push_str(&format!("{}={}\r\n", k.to_ascii_lowercase(), v));
            }
            self.last_ret_code = 0;
        } else if let Some(eq) = t.find('=') {
            let ext = t[..eq].trim().to_ascii_uppercase();
            let ft = t[eq + 1..].trim();
            if ft.is_empty() {
                self.assoc_map.remove(&ext);
            } else {
                self.assoc_map.insert(ext.clone(), ft.to_string());
                out.stdout
                    .push_str(&format!("{}={}\r\n", t[..eq].trim(), ft));
            }
            self.last_ret_code = 0;
        } else {
            let ext = t.to_ascii_uppercase();
            if let Some(ft) = self.assoc_map.get(&ext) {
                out.stdout.push_str(&format!("{}={}\r\n", t, ft));
                self.last_ret_code = 0;
            } else {
                out.stderr.push_str(&format!(
                    "File association not found for extension {}\r\n",
                    t
                ));
                self.last_ret_code = 2;
            }
        }
    }

    fn cmd_ftype(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            for (k, v) in &self.ftype_map {
                out.stdout.push_str(&format!("{}={}\r\n", k.to_ascii_lowercase(), v));
            }
            self.last_ret_code = 0;
        } else if let Some(eq) = t.find('=') {
            let ft = t[..eq].trim().to_ascii_uppercase();
            let cmd = t[eq + 1..].trim();
            if cmd.is_empty() {
                self.ftype_map.remove(&ft);
            } else {
                self.ftype_map.insert(ft, cmd.to_string());
                out.stdout
                    .push_str(&format!("{}={}\r\n", t[..eq].trim(), cmd));
            }
            self.last_ret_code = 0;
        } else {
            let ft = t.to_ascii_uppercase();
            if let Some(cmd) = self.ftype_map.get(&ft) {
                out.stdout.push_str(&format!("{}={}\r\n", t, cmd));
                self.last_ret_code = 0;
            } else {
                out.stderr.push_str(&format!(
                    "File type '{}' not found or no open command associated with it.\r\n",
                    t
                ));
                self.last_ret_code = 2;
            }
        }
    }

    fn cmd_mklink(&mut self, rest: &str, out: &mut CmdOutput) {
        let args: Vec<String> = tokenize_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if args.len() < 2 {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let link = self.fs.resolve(&self.cwd, &args[0]);
        let target = self.fs.resolve(&self.cwd, &args[1]);
        let content = self.fs.read_file(&target).unwrap_or("").to_string();
        let _ = self.fs.write_file(&link, &content, false);
        out.stdout.push_str(&format!(
            "symbolic link created for {} <<===>> {}\r\n",
            args[0], args[1]
        ));
        self.last_ret_code = 0;
    }

    fn cmd_find(&mut self, rest: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let mut ignore_case = false;
        let mut invert = false;
        let mut count_only = false;
        let mut needle: Option<String> = None;
        let mut file_arg: Option<String> = None;

        for tok in tokenize_args(rest) {
            if tok.starts_with('/') && needle.is_none() {
                match tok.to_ascii_uppercase().as_str() {
                    "/I" => ignore_case = true,
                    "/V" => invert = true,
                    "/C" => count_only = true,
                    _ => {}
                }
            } else if needle.is_none() {
                needle = Some(tok);
            } else {
                file_arg = Some(tok);
            }
        }
        let needle = match needle {
            Some(n) => n,
            None => {
                out.stderr.push_str("FIND: Parameter format not correct\r\n");
                self.last_ret_code = 2;
                return;
            }
        };
        let input = if let Some(ref f) = file_arg {
            let abs = self.fs.resolve(&self.cwd, f);
            match self.fs.read_file(&abs) {
                Some(c) => c.to_string(),
                None => {
                    out.stderr.push_str(&format!("File not found - {}\r\n", f));
                    self.last_ret_code = 2;
                    return;
                }
            }
        } else {
            stdin.unwrap_or("").to_string()
        };

        let mut matches = 0usize;
        let needle_cmp = if ignore_case {
            needle.to_ascii_lowercase()
        } else {
            needle.clone()
        };
        for line in input.lines() {
            let clean = line.trim_end_matches('\r');
            let hit = if ignore_case {
                clean.to_ascii_lowercase().contains(&needle_cmp)
            } else {
                clean.contains(&needle_cmp)
            };
            if hit ^ invert {
                matches += 1;
                if !count_only {
                    out.stdout.push_str(clean);
                    out.stdout.push_str("\r\n");
                }
            }
        }
        if count_only {
            out.stdout.push_str(&format!("{}\r\n", matches));
        }
        self.last_ret_code = if matches > 0 { 0 } else { 1 };
    }

    fn cmd_sort(&mut self, rest: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let mut reverse = false;
        let mut file_arg: Option<String> = None;
        for tok in tokenize_args(rest) {
            if tok.eq_ignore_ascii_case("/R") {
                reverse = true;
            } else if !tok.starts_with('/') {
                file_arg = Some(tok);
            }
        }
        let input = if let Some(ref f) = file_arg {
            let abs = self.fs.resolve(&self.cwd, f);
            match self.fs.read_file(&abs) {
                Some(c) => c.to_string(),
                None => {
                    out.stderr
                        .push_str("The system cannot find the file specified.\r\n");
                    self.last_ret_code = 1;
                    return;
                }
            }
        } else {
            stdin.unwrap_or("").to_string()
        };
        let mut lines: Vec<&str> = input
            .lines()
            .map(|l| l.trim_end_matches('\r'))
            .filter(|l| !l.is_empty())
            .collect();
        lines.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
        if reverse {
            lines.reverse();
        }
        for l in lines {
            out.stdout.push_str(l);
            out.stdout.push_str("\r\n");
        }
        self.last_ret_code = 0;
    }

    /// Reassembly of `eIf` (`0x00413340`), `eStrCmp` (`0x00414640`), `eGenCmp` (`0x00415B30`),
    /// `eErrorLevel` (`0x00426770`), `eCmdExtVer` (`0x00426740`), `eDefined` (`0x004166F0`),
    /// and `eExist` (`0x00416710`).
    fn exec_if(&mut self, raw: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let mut s = raw.trim();
        if s.len() < 2 || !s[..2].eq_ignore_ascii_case("IF") {
            return;
        }
        s = s[2..].trim_start();

        let mut ignore_case = false;
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/I") && s[2..].starts_with(|c: char| c.is_ascii_whitespace()) {
            ignore_case = true;
            s = s[2..].trim_start();
        }

        let mut negate = false;
        if s.len() >= 3
            && s[..3].eq_ignore_ascii_case("NOT")
            && s[3..].starts_with(|c: char| c.is_ascii_whitespace())
        {
            negate = true;
            s = s[3..].trim_start();
        }

        let (cond_val, rest_after_cond) = if let Some(after) = strip_keyword_prefix(s, "ERRORLEVEL") {
            let (num_tok, rem) = split_first_token(after);
            let n: i32 = match num_tok.parse() {
                Ok(v) => v,
                Err(_) => {
                    out.stderr
                        .push_str(&format!("{} was unexpected at this time.\r\n", num_tok));
                    self.last_ret_code = 1;
                    return;
                }
            };
            (self.last_ret_code >= n, rem)
        } else if self.enable_extensions
            && strip_keyword_prefix(s, "CMDEXTVERSION").is_some()
        {
            let after = strip_keyword_prefix(s, "CMDEXTVERSION").unwrap_or("");
            let (num_tok, rem) = split_first_token(after);
            let n: i32 = match num_tok.parse() {
                Ok(v) => v,
                Err(_) => {
                    out.stderr
                        .push_str(&format!("{} was unexpected at this time.\r\n", num_tok));
                    self.last_ret_code = 1;
                    return;
                }
            };
            (n <= CMD_EXT_VERSION, rem)
        } else if self.enable_extensions && strip_keyword_prefix(s, "DEFINED").is_some() {
            let after = strip_keyword_prefix(s, "DEFINED").unwrap_or("");
            let (var_tok, rem) = split_first_token(after);
            (self.get_env(&var_tok).is_some(), rem)
        } else if let Some(after) = strip_keyword_prefix(s, "EXIST") {
            let (path_tok, rem) = split_first_token(after);
            let abs = self.fs.resolve(&self.cwd, &path_tok);
            (self.fs.exists(&abs), rem)
        } else if let Some((lhs, rhs, rem)) = parse_eq_eq_condition(s) {
            let eq = if ignore_case {
                lhs.eq_ignore_ascii_case(&rhs)
            } else {
                lhs == rhs
            };
            (eq, rem)
        } else if let Some((lhs, op, rhs, rem)) = parse_gen_cmp_condition(s) {
            (eval_gen_cmp(&lhs, op, &rhs, ignore_case), rem)
        } else {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        };

        let (then_branch, else_branch) = split_if_else(rest_after_cond.trim_start());
        let final_cond = if negate { !cond_val } else { cond_val };
        if final_cond {
            self.exec_compound(&then_branch, stdin, out);
        } else if let Some(eb) = else_branch {
            self.exec_compound(&eb, stdin, out);
        }
    }

    /// Reassembly of `eFor` (`0x00413710`): supports standard set, `/L`, `/D`, and `/F`.
    fn exec_for(&mut self, raw: &str, stdin: Option<&str>, out: &mut CmdOutput) {
        let mut s = raw.trim();
        if s.len() < 3 || !s[..3].eq_ignore_ascii_case("FOR") {
            return;
        }
        s = s[3..].trim_start();

        #[derive(PartialEq, Eq)]
        enum ForMode {
            Standard,
            LoopNum,
            Dirs,
            ParseFile,
        }

        let mut mode = ForMode::Standard;
        let mut f_opts = String::new();

        if s.len() >= 2 && s.as_bytes()[0] == b'/' {
            match s.as_bytes()[1].to_ascii_uppercase() {
                b'L' => {
                    mode = ForMode::LoopNum;
                    s = s[2..].trim_start();
                }
                b'D' => {
                    mode = ForMode::Dirs;
                    s = s[2..].trim_start();
                }
                b'F' => {
                    mode = ForMode::ParseFile;
                    s = s[2..].trim_start();
                    if s.starts_with('"') {
                        if let Some(end_q) = s[1..].find('"') {
                            f_opts = s[1..1 + end_q].to_string();
                            s = s[2 + end_q..].trim_start();
                        }
                    }
                }
                _ => {}
            }
        }

        // Parse loop variable `%i` or `%%i`.
        let (var_token, after_var) = split_first_token(s);
        let var_char = match var_token.trim_start_matches('%').chars().next() {
            Some(c) if c.is_ascii_alphabetic() => c,
            _ => {
                out.stderr
                    .push_str("The syntax of the command is incorrect.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };

        let after_in = match strip_keyword_prefix(after_var.trim_start(), "IN") {
            Some(rest) => rest.trim_start(),
            None => {
                out.stderr
                    .push_str("The syntax of the command is incorrect.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };

        if !after_in.starts_with('(') {
            out.stderr
                .push_str("The syntax of the command is incorrect.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let close_paren = match matching_paren_end(after_in) {
            Some(pos) => pos,
            None => {
                out.stderr
                    .push_str("The syntax of the command is incorrect.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };
        let set_raw = &after_in[1..close_paren];
        let after_set = after_in[close_paren + 1..].trim_start();
        let body = match strip_keyword_prefix(after_set, "DO") {
            Some(b) => b.trim_start(),
            None => {
                out.stderr
                    .push_str("The syntax of the command is incorrect.\r\n");
                self.last_ret_code = 1;
                return;
            }
        };

        match mode {
            ForMode::LoopNum => {
                let expanded_set = self.expand_percent_vars(set_raw);
                let nums: Vec<i64> = expanded_set
                    .split(|c: char| c == ',' || c.is_ascii_whitespace())
                    .filter(|t| !t.is_empty())
                    .filter_map(|t| t.parse::<i64>().ok())
                    .collect();
                if nums.len() < 3 {
                    return;
                }
                let (start, step, end) = (nums[0], nums[1], nums[2]);
                if step == 0 {
                    return;
                }
                let mut cur = start;
                let mut guard = 0usize;
                while ((step > 0 && cur <= end) || (step < 0 && cur >= end)) && guard < 10_000 {
                    guard += 1;
                    let inst = substitute_for_var(body, var_char, &cur.to_string());
                    self.exec_compound(&inst, stdin, out);
                    if self.exited {
                        break;
                    }
                    cur += step;
                }
            }
            ForMode::Dirs => {
                let expanded_set = self.expand_percent_vars(set_raw);
                for item in split_for_set(&expanded_set) {
                    let abs = self.fs.resolve(&self.cwd, &item);
                    let matches: Vec<String> = self
                        .fs
                        .glob_matches(&abs)
                        .into_iter()
                        .filter(|e| e.attrs.directory)
                        .map(|e| file_name(&e.path).to_string())
                        .collect();
                    for m in matches {
                        let inst = substitute_for_var(body, var_char, &m);
                        self.exec_compound(&inst, stdin, out);
                        if self.exited {
                            return;
                        }
                    }
                }
            }
            ForMode::Standard => {
                let expanded_set = self.expand_percent_vars(set_raw);
                for item in split_for_set(&expanded_set) {
                    if item.contains('*') || item.contains('?') {
                        let abs = self.fs.resolve(&self.cwd, &item);
                        let matches: Vec<String> = self
                            .fs
                            .glob_matches(&abs)
                            .into_iter()
                            .filter(|e| !e.attrs.directory)
                            .map(|e| file_name(&e.path).to_string())
                            .collect();
                        for m in matches {
                            let inst = substitute_for_var(body, var_char, &m);
                            self.exec_compound(&inst, stdin, out);
                            if self.exited {
                                return;
                            }
                        }
                    } else {
                        let inst = substitute_for_var(body, var_char, &item);
                        self.exec_compound(&inst, stdin, out);
                        if self.exited {
                            return;
                        }
                    }
                }
            }
            ForMode::ParseFile => {
                let opts = parse_for_f_options(&f_opts);
                let set_trim = set_raw.trim();
                let source_text = if !opts.usebackq && set_trim.starts_with('"') && set_trim.ends_with('"') && set_trim.len() >= 2 {
                    self.expand_percent_vars(&set_trim[1..set_trim.len() - 1])
                } else if opts.usebackq && set_trim.starts_with('\'') && set_trim.ends_with('\'') && set_trim.len() >= 2 {
                    self.expand_percent_vars(&set_trim[1..set_trim.len() - 1])
                } else if (!opts.usebackq && set_trim.starts_with('\'') && set_trim.ends_with('\'') && set_trim.len() >= 2)
                    || (opts.usebackq && set_trim.starts_with('`') && set_trim.ends_with('`') && set_trim.len() >= 2)
                {
                    let inner_cmd = &set_trim[1..set_trim.len() - 1];
                    let sub = self.execute_line(inner_cmd);
                    sub.stdout
                } else {
                    let fname = self.expand_percent_vars(set_trim.trim_matches('"'));
                    let abs = self.fs.resolve(&self.cwd, &fname);
                    self.fs.read_file(&abs).unwrap_or("").to_string()
                };

                for line in source_text.lines().skip(opts.skip) {
                    let clean = line.trim_end_matches('\r');
                    if clean.is_empty() {
                        continue;
                    }
                    if let Some(eol) = opts.eol {
                        if clean.starts_with(eol) {
                            continue;
                        }
                    }
                    let tokens = split_for_f_tokens(clean, &opts.delims, &opts.tokens);
                    if tokens.is_empty() {
                        continue;
                    }
                    let mut inst = body.to_string();
                    for (idx, tok) in tokens.iter().enumerate() {
                        let ch = ((var_char as u8).wrapping_add(idx as u8)) as char;
                        inst = substitute_for_var(&inst, ch, tok);
                    }
                    self.exec_compound(&inst, stdin, out);
                    if self.exited {
                        break;
                    }
                }
            }
        }
    }

    fn expand_percent_vars(&mut self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'%' {
                    out.push('%');
                    i += 2;
                    continue;
                }
                if let Some(end_rel) = input[i + 1..].find('%') {
                    let spec = &input[i + 1..i + 1 + end_rel];
                    if !spec.is_empty() && !spec.contains(' ') {
                        let val = self.eval_var_spec(spec);
                        out.push_str(&val);
                        i = i + 2 + end_rel;
                        continue;
                    }
                }
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }

    fn expand_delayed_vars(&mut self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'!' {
                if let Some(end_rel) = input[i + 1..].find('!') {
                    let spec = &input[i + 1..i + 1 + end_rel];
                    if !spec.is_empty() && !spec.contains(' ') {
                        let val = self.eval_var_spec(spec);
                        out.push_str(&val);
                        i = i + 2 + end_rel;
                        continue;
                    }
                }
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }

    fn eval_var_spec(&mut self, spec: &str) -> String {
        if let Some(colon) = spec.find(':') {
            let name = &spec[..colon];
            let modifier = &spec[colon + 1..];
            let base = if name.eq_ignore_ascii_case("RANDOM") && self.env.get("RANDOM").is_none() {
                self.next_random().to_string()
            } else {
                self.get_env(name).unwrap_or_default()
            };
            if let Some(slice_spec) = modifier.strip_prefix('~') {
                return slice_var(&base, slice_spec);
            }
            if let Some(eq) = modifier.find('=') {
                let from = &modifier[..eq];
                let to = &modifier[eq + 1..];
                if !from.is_empty() {
                    return replace_case_insensitive(&base, from, to);
                }
            }
            return base;
        }
        if spec.eq_ignore_ascii_case("RANDOM") && self.env.get("RANDOM").is_none() {
            return self.next_random().to_string();
        }
        self.get_env(spec).unwrap_or_default()
    }

    /// Evaluates a `SET /A` 32-bit signed integer expression (comma-separated assignments & ops).
    fn eval_set_arith(&mut self, expr: &str) -> Result<i32, String> {
        let mut p = ArithParser::new(expr, self);
        let val = p.parse_comma()?;
        Ok(val)
    }

    fn cmd_start(&mut self, rest: &str, _out: &mut CmdOutput) {
        let trimmed = rest.trim();
        let mut remainder = trimmed;
        if remainder.starts_with('"') {
            if let Some(end_q) = remainder[1..].find('"') {
                let win_title = &remainder[1..1 + end_q];
                if !win_title.is_empty() {
                    self.title = win_title.to_string();
                }
                remainder = remainder[2 + end_q..].trim_start();
            }
        }
        let tokens: Vec<String> = tokenize_args(remainder)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        let image = if let Some(first) = tokens.first() {
            let base = file_name(first);
            if base.contains('.') {
                base.to_string()
            } else {
                format!("{}.exe", base)
            }
        } else {
            "cmd.exe".to_string()
        };
        let pid = self.next_pid;
        self.next_pid = self.next_pid.wrapping_add(4);
        self.processes.push(ProcessEntry {
            image_name: image,
            pid,
            session_name: "Console".to_string(),
            session_num: 1,
            mem_usage_kb: 8_192,
        });
        self.last_ret_code = 0;
    }

    fn cmd_keys(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            out.stdout.push_str(if self.keys_on {
                "KEYS is on.\r\n"
            } else {
                "KEYS is off.\r\n"
            });
            self.last_ret_code = 0;
        } else if t.eq_ignore_ascii_case("ON") {
            self.keys_on = true;
            self.last_ret_code = 0;
        } else if t.eq_ignore_ascii_case("OFF") {
            self.keys_on = false;
            self.last_ret_code = 0;
        } else {
            out.stderr.push_str("Must specify ON or OFF.\r\n");
            self.last_ret_code = 1;
        }
    }

    fn cmd_break(&mut self, rest: &str, out: &mut CmdOutput) {
        let t = rest.trim();
        if t.is_empty() {
            out.stdout.push_str(if self.break_on {
                "BREAK is on.\r\n"
            } else {
                "BREAK is off.\r\n"
            });
            self.last_ret_code = 0;
        } else if t.eq_ignore_ascii_case("ON") {
            self.break_on = true;
            self.last_ret_code = 0;
        } else if t.eq_ignore_ascii_case("OFF") {
            self.break_on = false;
            self.last_ret_code = 0;
        } else {
            out.stderr.push_str("Must specify ON or OFF.\r\n");
            self.last_ret_code = 1;
        }
    }

    fn cmd_ipconfig(&mut self, rest: &str, out: &mut CmdOutput) {
        let args = tokenize_args(rest);
        let mut show_all = false;
        let mut flush_dns = false;
        let mut release = false;
        let mut renew = false;
        let mut show_help = false;

        for tok in &args {
            match tok.to_ascii_uppercase().as_str() {
                "/ALL" => show_all = true,
                "/FLUSHDNS" => flush_dns = true,
                "/RELEASE" => release = true,
                "/RENEW" => renew = true,
                "/?" | "-?" | "/HELP" => show_help = true,
                other => {
                    out.stderr
                        .push_str(&format!("Error: unrecognized or incomplete command line: {}\r\n", other));
                    self.last_ret_code = 1;
                    return;
                }
            }
        }

        if show_help {
            out.stdout.push_str(
                "\r\nUSAGE:\r\n    ipconfig [/all | /release | /renew | /flushdns]\r\n",
            );
            self.last_ret_code = 0;
            return;
        }

        out.stdout.push_str("\r\nWindows IP Configuration\r\n\r\n");

        if flush_dns {
            self.adapter.dns_cache_flushes = self.adapter.dns_cache_flushes.saturating_add(1);
            out.stdout
                .push_str("Successfully flushed the DNS Resolver Cache.\r\n");
            self.last_ret_code = 0;
            return;
        }

        if release {
            self.adapter.ipv4_released = true;
        } else if renew {
            self.adapter.ipv4_released = false;
        }

        let host = self
            .get_env("COMPUTERNAME")
            .unwrap_or_else(|| "DESKTOP-WIN11".to_string());

        if show_all {
            out.stdout
                .push_str(&format!("   Host Name . . . . . . . . . . . . : {}\r\n", host));
            out.stdout
                .push_str("   Primary Dns Suffix  . . . . . . . : \r\n");
            out.stdout
                .push_str("   Node Type . . . . . . . . . . . . : Hybrid\r\n");
            out.stdout
                .push_str("   IP Routing Enabled. . . . . . . . : No\r\n");
            out.stdout
                .push_str("   WINS Proxy Enabled. . . . . . . . : No\r\n\r\n");
        }

        out.stdout.push_str(&format!(
            "Ethernet adapter {}:\r\n\r\n",
            self.adapter.name
        ));
        out.stdout.push_str(&format!(
            "   Connection-specific DNS Suffix  . : {}\r\n",
            self.adapter.dns_suffix
        ));
        if show_all {
            out.stdout.push_str(&format!(
                "   Description . . . . . . . . . . . : {}\r\n",
                self.adapter.description
            ));
            out.stdout.push_str(&format!(
                "   Physical Address. . . . . . . . . : {}\r\n",
                self.adapter.mac_address
            ));
            out.stdout.push_str(&format!(
                "   DHCP Enabled. . . . . . . . . . . : {}\r\n",
                if self.adapter.dhcp_enabled { "Yes" } else { "No" }
            ));
        }
        out.stdout.push_str(&format!(
            "   Link-local IPv6 Address . . . . . : {}\r\n",
            self.adapter.ipv6_link_local
        ));
        if !self.adapter.ipv4_released {
            out.stdout.push_str(&format!(
                "   IPv4 Address. . . . . . . . . . . : {}\r\n",
                self.adapter.ipv4_address
            ));
            out.stdout.push_str(&format!(
                "   Subnet Mask . . . . . . . . . . . : {}\r\n",
                self.adapter.subnet_mask
            ));
            out.stdout.push_str(&format!(
                "   Default Gateway . . . . . . . . . : {}\r\n",
                self.adapter.default_gateway
            ));
        } else {
            out.stdout
                .push_str("   Default Gateway . . . . . . . . . : \r\n");
        }
        if show_all {
            if !self.adapter.ipv4_released {
                out.stdout.push_str(&format!(
                    "   DHCP Server . . . . . . . . . . . : {}\r\n",
                    self.adapter.dhcp_server
                ));
            }
            for (idx, dns) in self.adapter.dns_servers.iter().enumerate() {
                if idx == 0 {
                    out.stdout
                        .push_str(&format!("   DNS Servers . . . . . . . . . . . : {}\r\n", dns));
                } else {
                    out.stdout
                        .push_str(&format!("                                       {}\r\n", dns));
                }
            }
        }
        self.last_ret_code = 0;
    }

    fn cmd_tasklist(&mut self, rest: &str, out: &mut CmdOutput) {
        #[derive(Clone, Copy, PartialEq, Eq)]
        enum OutputFmt {
            Table,
            List,
            Csv,
        }

        let args = tokenize_args(rest);
        let mut fmt = OutputFmt::Table;
        let mut no_header = false;
        let mut filter_image: Option<String> = None;
        let mut filter_pid: Option<u32> = None;
        let mut i = 0usize;

        while i < args.len() {
            let up = args[i].to_ascii_uppercase();
            match up.as_str() {
                "/?" => {
                    out.stdout.push_str(
                        "TASKLIST [/FO format] [/NH] [/FI filter]\r\n  /FO   TABLE | LIST | CSV\r\n",
                    );
                    self.last_ret_code = 0;
                    return;
                }
                "/NH" => {
                    no_header = true;
                    i += 1;
                }
                "/FO" => {
                    if i + 1 >= args.len() {
                        out.stderr.push_str("ERROR: Invalid syntax. Value expected for '/FO'.\r\n");
                        self.last_ret_code = 1;
                        return;
                    }
                    match args[i + 1].to_ascii_uppercase().as_str() {
                        "TABLE" => fmt = OutputFmt::Table,
                        "LIST" => fmt = OutputFmt::List,
                        "CSV" => fmt = OutputFmt::Csv,
                        other => {
                            out.stderr.push_str(&format!(
                                "ERROR: Invalid argument/option - '{}'.\r\n",
                                other
                            ));
                            self.last_ret_code = 1;
                            return;
                        }
                    }
                    i += 2;
                }
                "/FI" => {
                    if i + 1 >= args.len() {
                        out.stderr.push_str("ERROR: Invalid syntax. Value expected for '/FI'.\r\n");
                        self.last_ret_code = 1;
                        return;
                    }
                    let expr = args[i + 1].trim();
                    let parts: Vec<&str> = expr.split_whitespace().collect();
                    if parts.len() >= 3 && parts[1].eq_ignore_ascii_case("EQ") {
                        let key = parts[0].to_ascii_uppercase();
                        let val = parts[2..].join(" ");
                        if key == "IMAGENAME" {
                            filter_image = Some(val);
                        } else if key == "PID" {
                            filter_pid = val.parse::<u32>().ok();
                        }
                    }
                    i += 2;
                }
                _ => {
                    i += 1;
                }
            }
        }

        let matched: Vec<&ProcessEntry> = self
            .processes
            .iter()
            .filter(|p| {
                if let Some(ref img) = filter_image {
                    if !wildcard_match(img, &p.image_name) {
                        return false;
                    }
                }
                if let Some(pid) = filter_pid {
                    if p.pid != pid {
                        return false;
                    }
                }
                true
            })
            .collect();

        if matched.is_empty() {
            out.stdout.push_str(
                "INFO: No tasks are running which match the specified criteria.\r\n",
            );
            self.last_ret_code = 0;
            return;
        }

        match fmt {
            OutputFmt::Table => {
                if !no_header {
                    out.stdout.push_str("\r\nImage Name                     PID Session Name        Session#    Mem Usage\r\n");
                    out.stdout.push_str("========================= ======== ================ =========== ============\r\n");
                }
                for p in matched {
                    let mem = format!("{} K", format_thousands(p.mem_usage_kb));
                    out.stdout.push_str(&format!(
                        "{:<25} {:>8} {:<16} {:>11} {:>12}\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
            OutputFmt::Csv => {
                if !no_header {
                    out.stdout.push_str(
                        "\"Image Name\",\"PID\",\"Session Name\",\"Session#\",\"Mem Usage\"\r\n",
                    );
                }
                for p in matched {
                    let mem = format!("{} K", format_thousands(p.mem_usage_kb));
                    out.stdout.push_str(&format!(
                        "\"{}\",\"{}\",\"{}\",\"{}\",\"{}\"\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
            OutputFmt::List => {
                for p in matched {
                    let mem = format!("{} K", format_thousands(p.mem_usage_kb));
                    out.stdout.push_str(&format!(
                        "\r\nImage Name:   {}\r\nPID:          {}\r\nSession Name: {}\r\nSession#:     {}\r\nMem Usage:    {}\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
        }
        self.last_ret_code = 0;
    }

    fn cmd_taskkill(&mut self, rest: &str, out: &mut CmdOutput) {
        let args = tokenize_args(rest);
        let mut target_pid: Option<u32> = None;
        let mut target_im: Option<String> = None;
        let mut i = 0usize;
        while i < args.len() {
            let up = args[i].to_ascii_uppercase();
            if up == "/PID" && i + 1 < args.len() {
                target_pid = args[i + 1].parse::<u32>().ok();
                i += 2;
            } else if up == "/IM" && i + 1 < args.len() {
                target_im = Some(args[i + 1].clone());
                i += 2;
            } else {
                i += 1;
            }
        }
        if target_pid.is_none() && target_im.is_none() {
            out.stderr.push_str("ERROR: Invalid syntax. Specify /PID or /IM.\r\n");
            self.last_ret_code = 1;
            return;
        }
        let mut killed = Vec::new();
        let mut denied = false;
        self.processes.retain(|p| {
            let hit = target_pid.map(|pid| p.pid == pid).unwrap_or(false)
                || target_im
                    .as_ref()
                    .map(|im| wildcard_match(im, &p.image_name))
                    .unwrap_or(false);
            if hit {
                if p.pid <= 4 {
                    denied = true;
                    true
                } else {
                    killed.push((p.image_name.clone(), p.pid));
                    false
                }
            } else {
                true
            }
        });
        if denied {
            out.stderr.push_str("ERROR: Access is denied.\r\n");
            self.last_ret_code = 1;
            return;
        }
        if killed.is_empty() {
            out.stderr
                .push_str("ERROR: The process was not found.\r\n");
            self.last_ret_code = 128;
            return;
        }
        for (name, pid) in killed {
            out.stdout.push_str(&format!(
                "SUCCESS: Terminated process \"{}\" with PID {}.\r\n",
                name, pid
            ));
        }
        self.last_ret_code = 0;
    }

    fn cmd_doskey(&mut self, rest: &str, out: &mut CmdOutput) {
        let up = rest.trim().to_ascii_uppercase();
        if up == "/HISTORY" || up == "/H" {
            for entry in &self.command_history {
                out.stdout.push_str(entry);
                out.stdout.push_str("\r\n");
            }
            self.last_ret_code = 0;
        } else {
            out.stdout
                .push_str("DOSKEY [/HISTORY]\r\n");
            self.last_ret_code = 0;
        }
    }

    fn cmd_help(&mut self, rest: &str, out: &mut CmdOutput) {
        const HELP_TABLE: &[(&str, &str)] = &[
            ("ASSOC", "Displays or modifies file extension associations."),
            ("BREAK", "Sets or clears extended CTRL+C checking."),
            ("CD", "Displays the name of or changes the current directory."),
            ("CLS", "Clears the screen."),
            ("COLOR", "Sets the default console foreground and background colors."),
            ("COPY", "Copies one or more files to another location."),
            ("DATE", "Displays or sets the date."),
            ("DEL", "Deletes one or more files."),
            ("DIR", "Displays a list of files and subdirectories in a directory."),
            ("ECHO", "Displays messages, or turns command echoing on or off."),
            ("EXIT", "Quits the CMD.EXE program (command interpreter)."),
            ("FIND", "Searches for a text string in a file or files."),
            ("HELP", "Provides Help information for Windows commands."),
            ("HOSTNAME", "Prints the name of the current host."),
            ("IPCONFIG", "Displays Windows IP network configuration."),
            ("MKDIR", "Creates a directory."),
            ("MOVE", "Moves one or more files from one directory to another."),
            ("POPD", "Restores the previous value of the current directory."),
            ("PROMPT", "Changes the Windows command prompt."),
            ("PUSHD", "Saves the current directory then changes it."),
            ("REN", "Renames a file or files."),
            ("RMDIR", "Removes a directory."),
            ("SET", "Displays, sets, or removes Windows environment variables."),
            ("SORT", "Sorts input."),
            ("START", "Starts a separate window to run a specified program or command."),
            ("TASKKILL", "Terminates tasks by process id (PID) or image name."),
            ("TASKLIST", "Displays all currently running tasks."),
            ("TIME", "Displays or sets the system time."),
            ("TITLE", "Sets the window title for a CMD.EXE session."),
            ("TYPE", "Displays the contents of a text file."),
            ("VER", "Displays the Windows version."),
            ("VOL", "Displays a disk volume label and serial number."),
            ("WHOAMI", "Displays user, group and privileges information."),
        ];
        let topic = rest.trim();
        if topic.is_empty() {
            out.stdout.push_str(
                "For more information on a specific command, type HELP command-name\r\n",
            );
            for (name, desc) in HELP_TABLE {
                out.stdout.push_str(&format!("{name:<15}{desc}\r\n"));
            }
            self.last_ret_code = 0;
            return;
        }
        for (name, desc) in HELP_TABLE {
            if name.eq_ignore_ascii_case(topic) {
                out.stdout.push_str(&format!("{desc}\r\n"));
                self.last_ret_code = 0;
                return;
            }
        }
        out.stderr.push_str(&format!(
            "This command is not supported by the help utility.  Try \"{topic} /?\".\r\n"
        ));
        self.last_ret_code = 1;
    }

    // -----------------------------------------------------------------------
    // Interactive Console State, History, Tab Completion, Selection & Cursor
    // -----------------------------------------------------------------------

    /// Returns the scrollback lines currently in the console buffer.
    pub fn console_lines(&self) -> &[String] {
        &self.console_lines
    }

    /// Returns the current unsent command line text.
    pub fn input_line(&self) -> &str {
        &self.input_line
    }

    /// Returns the character cursor index inside `input_line()`.
    pub fn input_cursor(&self) -> usize {
        self.input_cursor
    }

    /// Returns `true` when typing inserts characters rather than overwriting.
    pub fn insert_mode(&self) -> bool {
        self.insert_mode
    }

    /// Returns `true` when the blinking cursor is currently visible.
    pub fn cursor_visible(&self) -> bool {
        self.cursor_visible
    }

    /// Returns the current upward scroll offset in lines (0 = pinned to bottom).
    pub fn scroll_offset(&self) -> usize {
        self.scroll_offset
    }

    /// Returns the active text selection, if any.
    pub fn selection(&self) -> Option<TextSelection> {
        self.selection
    }

    /// Returns the current console clipboard text.
    pub fn clipboard(&self) -> &str {
        &self.clipboard
    }

    /// Returns the command history in execution order (oldest first).
    pub fn history(&self) -> &[String] {
        &self.command_history
    }

    /// Returns the live process table used by `TASKLIST` / `START` / `TASKKILL`.
    pub fn processes(&self) -> &[ProcessEntry] {
        &self.processes
    }

    /// Returns the virtual network adapter state used by `IPCONFIG`.
    pub fn adapter(&self) -> &NetworkAdapterState {
        &self.adapter
    }

    /// Advances the console caret blink timer by `dt_ms` milliseconds.
    /// Returns `true` if `cursor_visible` changed state.
    pub fn tick_ms(&mut self, dt_ms: u32) -> bool {
        self.cursor_blink_ms = self.cursor_blink_ms.saturating_add(dt_ms);
        let mut toggled = false;
        while self.cursor_blink_ms >= CURSOR_BLINK_INTERVAL_MS {
            self.cursor_blink_ms -= CURSOR_BLINK_INTERVAL_MS;
            self.cursor_visible = !self.cursor_visible;
            toggled = true;
        }
        toggled
    }

    /// Forces the caret visible and resets its blink timer (called on user input).
    pub fn reset_cursor_blink(&mut self) {
        self.cursor_visible = true;
        self.cursor_blink_ms = 0;
    }

    /// Pushes a command into the command history ring (deduplicating consecutive identical entries).
    pub fn push_history(&mut self, cmd: &str) {
        let trimmed = cmd.trim();
        if trimmed.is_empty() {
            return;
        }
        if self.command_history.last().map(|s| s.as_str()) != Some(trimmed) {
            self.command_history.push(trimmed.to_string());
            if self.command_history.len() > 256 {
                self.command_history.remove(0);
            }
        }
        self.history_index = None;
        self.history_draft.clear();
    }

    /// Navigates to the previous (older) command in history (`Up` arrow).
    pub fn history_up(&mut self) -> bool {
        if self.command_history.is_empty() {
            return false;
        }
        let next_idx = match self.history_index {
            None => {
                self.history_draft = self.input_line.clone();
                self.command_history.len() - 1
            }
            Some(0) => 0,
            Some(idx) => idx - 1,
        };
        self.history_index = Some(next_idx);
        self.input_line = self.command_history[next_idx].clone();
        self.input_cursor = self.input_line.chars().count();
        self.tab_state = None;
        self.selection = None;
        self.scroll_offset = 0;
        self.reset_cursor_blink();
        true
    }

    /// Navigates to the next (newer) command in history (`Down` arrow), restoring the draft at the end.
    pub fn history_down(&mut self) -> bool {
        let Some(idx) = self.history_index else {
            return false;
        };
        if idx + 1 < self.command_history.len() {
            let next_idx = idx + 1;
            self.history_index = Some(next_idx);
            self.input_line = self.command_history[next_idx].clone();
        } else {
            self.history_index = None;
            self.input_line = std::mem::take(&mut self.history_draft);
        }
        self.input_cursor = self.input_line.chars().count();
        self.tab_state = None;
        self.selection = None;
        self.scroll_offset = 0;
        self.reset_cursor_blink();
        true
    }

    /// Performs Windows `cmd.exe` tab completion at the current cursor position.
    /// Pass `reverse = true` for `Shift+Tab` reverse cycling.
    pub fn tab_complete(&mut self, reverse: bool) -> bool {
        if let Some(ref mut ts) = self.tab_state {
            if ts.candidates.is_empty() {
                return false;
            }
            let n = ts.candidates.len();
            ts.index = if reverse {
                (ts.index + n - 1) % n
            } else {
                (ts.index + 1) % n
            };
            let chosen = &ts.candidates[ts.index];
            self.input_line = format!(
                "{}{}{}",
                ts.prefix_before_token, chosen, ts.suffix_after_token
            );
            self.input_cursor =
                ts.prefix_before_token.chars().count() + chosen.chars().count();
            self.selection = None;
            self.scroll_offset = 0;
            self.reset_cursor_blink();
            return true;
        }

        let cursor_byte = char_to_byte_idx(&self.input_line, self.input_cursor);
        let before_cursor = self.input_line[..cursor_byte].to_string();
        let after_cursor = self.input_line[cursor_byte..].to_string();

        // Locate start of the active token respecting quotes.
        let mut in_quotes = false;
        let mut tok_start = 0usize;
        for (idx, ch) in before_cursor.char_indices() {
            if ch == '"' {
                in_quotes = !in_quotes;
            } else if ch.is_ascii_whitespace() && !in_quotes {
                tok_start = idx + ch.len_utf8();
            }
        }

        let prefix_before_token = before_cursor[..tok_start].to_string();
        let raw_token = &before_cursor[tok_start..];
        let had_quote = raw_token.starts_with('"');
        let token = raw_token.trim_start_matches('"');
        let is_first_token = prefix_before_token.trim().is_empty();

        let (dir_display, dir_abs, name_prefix) =
            if let Some(sep_pos) = token.rfind(['\\', '/']) {
                let dir_part = &token[..sep_pos];
                let resolve_dir = if dir_part.is_empty() {
                    "\\"
                } else if dir_part.len() == 2 && dir_part.as_bytes()[1] == b':' {
                    // Drive root like `C:` -> `C:\`
                    ""
                } else {
                    dir_part
                };
                let abs = if resolve_dir.is_empty() {
                    format!("{}\\", dir_part)
                } else {
                    self.fs.resolve(&self.cwd, resolve_dir)
                };
                (
                    format!("{}\\", dir_part),
                    abs,
                    &token[sep_pos + 1..],
                )
            } else {
                (String::new(), self.cwd.clone(), token)
            };

        let prefix_low = name_prefix.to_ascii_lowercase();
        let mut candidates: Vec<String> = Vec::new();

        // Files and directories in the resolved target directory.
        for entry in self.fs.list_direct_children(&dir_abs) {
            let name = file_name(&entry.path);
            if name.to_ascii_lowercase().starts_with(&prefix_low) {
                let full = format!("{}{}", dir_display, name);
                if had_quote || full.contains(' ') {
                    candidates.push(format!("\"{}\"", full));
                } else {
                    candidates.push(full);
                }
            }
        }

        // Internal & built-in external command names when completing the first token.
        if is_first_token && dir_display.is_empty() && !had_quote && !prefix_low.is_empty() {
            for entry in &JUMP_TABLE[..=LAST_INTERNAL_CMD_INDEX] {
                if (entry.flags & CMD_FLAG_EXTCMD) != 0 && !self.enable_extensions {
                    continue;
                }
                if let Some(cmd_name) = entry.name {
                    let lower = cmd_name.to_ascii_lowercase();
                    if lower.starts_with(&prefix_low)
                        && !candidates.iter().any(|c| c.eq_ignore_ascii_case(&lower))
                    {
                        candidates.push(lower);
                    }
                }
            }
            for ext in [
                "doskey", "find", "help", "hostname", "ipconfig", "more", "sort", "taskkill",
                "tasklist", "whoami",
            ] {
                if ext.starts_with(&prefix_low)
                    && !candidates.iter().any(|c| c.eq_ignore_ascii_case(ext))
                {
                    candidates.push(ext.to_string());
                }
            }
        }

        candidates.sort_by(|a, b| {
            a.trim_matches('"')
                .to_ascii_lowercase()
                .cmp(&b.trim_matches('"').to_ascii_lowercase())
        });

        if candidates.is_empty() {
            return false;
        }

        let start_idx = if reverse { candidates.len() - 1 } else { 0 };
        let chosen = candidates[start_idx].clone();
        self.input_line = format!("{}{}{}", prefix_before_token, chosen, after_cursor);
        self.input_cursor = prefix_before_token.chars().count() + chosen.chars().count();
        self.tab_state = Some(TabCompletionState {
            prefix_before_token,
            suffix_after_token: after_cursor.to_string(),
            candidates,
            index: start_idx,
        });
        self.selection = None;
        self.scroll_offset = 0;
        self.reset_cursor_blink();
        true
    }

    /// Submits the current `input_line`, executes it, records history, and appends output to `console_lines`.
    pub fn submit_input(&mut self) -> CmdOutput {
        let cmd = std::mem::take(&mut self.input_line);
        self.input_cursor = 0;
        self.tab_state = None;
        self.selection = None;
        self.scroll_offset = 0;
        self.reset_cursor_blink();

        let prompt = self.render_prompt();
        self.console_lines.push(format!("{}{}", prompt, cmd));
        self.push_history(&cmd);

        let res = self.execute_line(&cmd);
        let stdout_body = if let Some(pos) = res.stdout.rfind("\x1b[2J\x1b[H") {
            self.console_lines.clear();
            self.scroll_offset = 0;
            self.selection = None;
            &res.stdout[pos + "\x1b[2J\x1b[H".len()..]
        } else {
            res.stdout.as_str()
        };

        for line in stdout_body.lines() {
            self.console_lines
                .push(line.trim_end_matches('\r').to_string());
        }
        for line in res.stderr.lines() {
            self.console_lines
                .push(line.trim_end_matches('\r').to_string());
        }
        const MAX_SCROLLBACK: usize = 2000;
        if self.console_lines.len() > MAX_SCROLLBACK {
            let drain = self.console_lines.len() - MAX_SCROLLBACK;
            self.console_lines.drain(0..drain);
        }
        res
    }

    /// Handles an interactive console key event. Returns `true` if state changed and requires repaint.
    pub fn handle_key(&mut self, key: ConsoleKey) -> bool {
        match key {
            ConsoleKey::Enter => {
                self.submit_input();
                true
            }
            ConsoleKey::Tab => self.tab_complete(false),
            ConsoleKey::ShiftTab => self.tab_complete(true),
            ConsoleKey::Up => self.history_up(),
            ConsoleKey::Down => self.history_down(),
            ConsoleKey::Escape => {
                let had_text = !self.input_line.is_empty() || self.selection.is_some();
                self.input_line.clear();
                self.input_cursor = 0;
                self.history_index = None;
                self.history_draft.clear();
                self.tab_state = None;
                self.selection = None;
                self.reset_cursor_blink();
                had_text
            }
            ConsoleKey::Insert => {
                self.insert_mode = !self.insert_mode;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::Backspace => {
                self.tab_state = None;
                self.selection = None;
                if self.input_cursor == 0 {
                    return false;
                }
                let end_b = char_to_byte_idx(&self.input_line, self.input_cursor);
                let start_b = char_to_byte_idx(&self.input_line, self.input_cursor - 1);
                self.input_line.replace_range(start_b..end_b, "");
                self.input_cursor -= 1;
                self.scroll_offset = 0;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::Delete => {
                self.tab_state = None;
                self.selection = None;
                let total_chars = self.input_line.chars().count();
                if self.input_cursor >= total_chars {
                    return false;
                }
                let start_b = char_to_byte_idx(&self.input_line, self.input_cursor);
                let end_b = char_to_byte_idx(&self.input_line, self.input_cursor + 1);
                self.input_line.replace_range(start_b..end_b, "");
                self.scroll_offset = 0;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::Left => {
                self.tab_state = None;
                self.selection = None;
                if self.input_cursor > 0 {
                    self.input_cursor -= 1;
                    self.reset_cursor_blink();
                    true
                } else {
                    false
                }
            }
            ConsoleKey::Right => {
                self.tab_state = None;
                self.selection = None;
                let total = self.input_line.chars().count();
                if self.input_cursor < total {
                    self.input_cursor += 1;
                    self.reset_cursor_blink();
                    true
                } else {
                    false
                }
            }
            ConsoleKey::CtrlLeft => {
                self.tab_state = None;
                self.selection = None;
                if self.input_cursor == 0 {
                    return false;
                }
                let chars: Vec<char> = self.input_line.chars().collect();
                let mut pos = self.input_cursor;
                while pos > 0 && chars[pos - 1].is_ascii_whitespace() {
                    pos -= 1;
                }
                while pos > 0 && !chars[pos - 1].is_ascii_whitespace() {
                    pos -= 1;
                }
                self.input_cursor = pos;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::CtrlRight => {
                self.tab_state = None;
                self.selection = None;
                let chars: Vec<char> = self.input_line.chars().collect();
                let total = chars.len();
                if self.input_cursor >= total {
                    return false;
                }
                let mut pos = self.input_cursor;
                while pos < total && !chars[pos].is_ascii_whitespace() {
                    pos += 1;
                }
                while pos < total && chars[pos].is_ascii_whitespace() {
                    pos += 1;
                }
                self.input_cursor = pos;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::Home => {
                self.tab_state = None;
                self.selection = None;
                if self.input_cursor != 0 {
                    self.input_cursor = 0;
                    self.reset_cursor_blink();
                    true
                } else {
                    false
                }
            }
            ConsoleKey::End => {
                self.tab_state = None;
                self.selection = None;
                let total = self.input_line.chars().count();
                if self.input_cursor != total {
                    self.input_cursor = total;
                    self.reset_cursor_blink();
                    true
                } else {
                    false
                }
            }
            ConsoleKey::ShiftLeft => self.extend_input_selection(-1),
            ConsoleKey::ShiftRight => self.extend_input_selection(1),
            ConsoleKey::ShiftHome => {
                let delta = -(self.input_cursor as isize);
                self.extend_input_selection(delta)
            }
            ConsoleKey::ShiftEnd => {
                let total = self.input_line.chars().count();
                let delta = total.saturating_sub(self.input_cursor) as isize;
                self.extend_input_selection(delta)
            }
            ConsoleKey::CtrlC => {
                if self.copy_selection().is_some() {
                    return true;
                }
                let prompt = self.render_prompt();
                let cancelled = std::mem::take(&mut self.input_line);
                self.console_lines.push(format!("{}{}^C", prompt, cancelled));
                self.input_cursor = 0;
                self.tab_state = None;
                self.history_index = None;
                self.scroll_offset = 0;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::CtrlV => {
                let clip = self.clipboard.clone();
                self.paste(&clip)
            }
            ConsoleKey::CtrlA => {
                self.select_all();
                true
            }
            ConsoleKey::CtrlL => {
                self.console_lines.clear();
                self.scroll_offset = 0;
                self.selection = None;
                self.reset_cursor_blink();
                true
            }
            ConsoleKey::PageUp => self.scroll_lines(10),
            ConsoleKey::PageDown => self.scroll_lines(-10),
            ConsoleKey::Char(ch) => {
                if ch.is_control() {
                    return false;
                }
                self.tab_state = None;
                self.selection = None;
                let total = self.input_line.chars().count();
                if !self.insert_mode && self.input_cursor < total {
                    let start_b = char_to_byte_idx(&self.input_line, self.input_cursor);
                    let end_b = char_to_byte_idx(&self.input_line, self.input_cursor + 1);
                    let mut s = [0u8; 4];
                    self.input_line
                        .replace_range(start_b..end_b, ch.encode_utf8(&mut s));
                } else {
                    let byte_idx = char_to_byte_idx(&self.input_line, self.input_cursor);
                    self.input_line.insert(byte_idx, ch);
                }
                self.input_cursor += 1;
                self.scroll_offset = 0;
                self.reset_cursor_blink();
                true
            }
        }
    }

    /// Win32 Virtual-Key adapter forwarding `VK_*` codes to `handle_key`.
    pub fn handle_vk(&mut self, vk: u16, ch: Option<char>, shift: bool, ctrl: bool) -> bool {
        let key = match vk {
            0x0D => ConsoleKey::Enter,
            0x08 => ConsoleKey::Backspace,
            0x2E => ConsoleKey::Delete,
            0x09 => {
                if shift {
                    ConsoleKey::ShiftTab
                } else {
                    ConsoleKey::Tab
                }
            }
            0x1B => ConsoleKey::Escape,
            0x2D => ConsoleKey::Insert,
            0x21 => ConsoleKey::PageUp,
            0x22 => ConsoleKey::PageDown,
            0x26 => ConsoleKey::Up,
            0x28 => ConsoleKey::Down,
            0x25 => {
                if ctrl {
                    ConsoleKey::CtrlLeft
                } else if shift {
                    ConsoleKey::ShiftLeft
                } else {
                    ConsoleKey::Left
                }
            }
            0x27 => {
                if ctrl {
                    ConsoleKey::CtrlRight
                } else if shift {
                    ConsoleKey::ShiftRight
                } else {
                    ConsoleKey::Right
                }
            }
            0x24 => {
                if shift {
                    ConsoleKey::ShiftHome
                } else {
                    ConsoleKey::Home
                }
            }
            0x23 => {
                if shift {
                    ConsoleKey::ShiftEnd
                } else {
                    ConsoleKey::End
                }
            }
            0x43 if ctrl => ConsoleKey::CtrlC,
            0x56 if ctrl => ConsoleKey::CtrlV,
            0x41 if ctrl => ConsoleKey::CtrlA,
            0x4C if ctrl => ConsoleKey::CtrlL,
            _ => match ch {
                Some(c) if !c.is_control() => ConsoleKey::Char(c),
                _ => return false,
            },
        };
        self.handle_key(key)
    }

    fn extend_input_selection(&mut self, delta: isize) -> bool {
        self.tab_state = None;
        let prompt_len = self.render_prompt().chars().count();
        let row = self.console_lines.len();
        let total = self.input_line.chars().count();
        let old_cursor = self.input_cursor;
        let new_cursor = (old_cursor as isize + delta).clamp(0, total as isize) as usize;
        if new_cursor == old_cursor {
            return false;
        }
        let anchor = match self.selection {
            Some(sel) if sel.anchor.row == row => sel.anchor,
            _ => ConsoleCellPos {
                row,
                col: prompt_len + old_cursor,
            },
        };
        let focus = ConsoleCellPos {
            row,
            col: prompt_len + new_cursor,
        };
        self.input_cursor = new_cursor;
        if anchor == focus {
            self.selection = None;
        } else {
            self.selection = Some(TextSelection {
                anchor,
                focus,
                dragging: false,
            });
        }
        self.reset_cursor_blink();
        true
    }

    /// Total number of display rows (scrollback lines plus the active prompt/input row).
    pub fn display_row_count(&self) -> usize {
        self.console_lines.len() + 1
    }

    /// Returns the text of display row `row` (0-based across scrollback + active input line).
    pub fn display_row_text(&self, row: usize) -> Option<String> {
        if row < self.console_lines.len() {
            Some(self.console_lines[row].clone())
        } else if row == self.console_lines.len() {
            Some(format!("{}{}", self.render_prompt(), self.input_line))
        } else {
            None
        }
    }

    fn clamp_cell(&self, row: usize, col: usize) -> ConsoleCellPos {
        let max_row = self.console_lines.len();
        let clamped_row = row.min(max_row);
        let line_len = self
            .display_row_text(clamped_row)
            .map(|s| s.chars().count())
            .unwrap_or(0);
        ConsoleCellPos {
            row: clamped_row,
            col: col.min(line_len),
        }
    }

    /// Starts a new text selection at buffer cell `(row, col)`.
    pub fn begin_selection(&mut self, row: usize, col: usize) {
        let pos = self.clamp_cell(row, col);
        self.selection = Some(TextSelection {
            anchor: pos,
            focus: pos,
            dragging: true,
        });
    }

    /// Extends the active text selection focus to buffer cell `(row, col)`.
    pub fn update_selection(&mut self, row: usize, col: usize) {
        let pos = self.clamp_cell(row, col);
        if let Some(ref mut sel) = self.selection {
            sel.focus = pos;
        } else {
            self.selection = Some(TextSelection {
                anchor: pos,
                focus: pos,
                dragging: true,
            });
        }
    }

    /// Finishes an active drag selection (clearing it if zero characters are selected).
    pub fn end_selection(&mut self) {
        if let Some(ref mut sel) = self.selection {
            sel.dragging = false;
            if sel.is_empty() {
                self.selection = None;
            }
        }
    }

    /// Clears any active text selection.
    pub fn clear_selection(&mut self) {
        self.selection = None;
    }

    /// Selects the entire console buffer from `(0, 0)` through the end of the active input line.
    pub fn select_all(&mut self) {
        let last_row = self.console_lines.len();
        let last_col = self
            .display_row_text(last_row)
            .map(|s| s.chars().count())
            .unwrap_or(0);
        if last_row == 0 && last_col == 0 {
            self.selection = None;
            return;
        }
        self.selection = Some(TextSelection {
            anchor: ConsoleCellPos { row: 0, col: 0 },
            focus: ConsoleCellPos {
                row: last_row,
                col: last_col,
            },
            dragging: false,
        });
    }

    /// Extracts the currently selected text across one or more console lines.
    pub fn selected_text(&self) -> Option<String> {
        let sel = self.selection?;
        if sel.is_empty() {
            return None;
        }
        let (start, end) = sel.ordered();
        let mut parts = Vec::new();
        for r in start.row..=end.row {
            let line = self.display_row_text(r).unwrap_or_default();
            let chars: Vec<char> = line.chars().collect();
            let c0 = if r == start.row {
                start.col.min(chars.len())
            } else {
                0
            };
            let c1 = if r == end.row {
                end.col.min(chars.len())
            } else {
                chars.len()
            };
            if c0 <= c1 {
                parts.push(chars[c0..c1].iter().collect::<String>());
            }
        }
        Some(parts.join("\r\n"))
    }

    /// Copies the active selection into the console clipboard, clears the selection, and returns it.
    pub fn copy_selection(&mut self) -> Option<String> {
        let text = self.selected_text()?;
        self.clipboard = text.clone();
        self.selection = None;
        Some(text)
    }

    /// Pastes text into the current input line at `input_cursor` (stripping control chars).
    pub fn paste(&mut self, text: &str) -> bool {
        let clean: String = text
            .chars()
            .take_while(|&c| c != '\r' && c != '\n')
            .filter(|c| !c.is_control())
            .collect();
        if clean.is_empty() {
            return false;
        }
        self.tab_state = None;
        self.selection = None;
        let byte_idx = char_to_byte_idx(&self.input_line, self.input_cursor);
        self.input_line.insert_str(byte_idx, &clean);
        self.input_cursor += clean.chars().count();
        self.scroll_offset = 0;
        self.reset_cursor_blink();
        true
    }

    /// Scrolls the console viewport up (`delta > 0`) or down (`delta < 0`) by `delta` lines.
    pub fn scroll_lines(&mut self, delta: i32) -> bool {
        let max_scroll = self.console_lines.len();
        let next = if delta >= 0 {
            self.scroll_offset
                .saturating_add(delta as usize)
                .min(max_scroll)
        } else {
            self.scroll_offset.saturating_sub((-delta) as usize)
        };
        let changed = next != self.scroll_offset;
        self.scroll_offset = next;
        changed
    }

    /// Maps a viewport pixel `(x, y)` to a console buffer `(row, col)` cell.
    pub fn pixel_to_cell(&self, x: i32, y: i32, width: u32, height: u32) -> ConsoleCellPos {
        let _ = width;
        let vis_rows = visible_console_rows(height);
        let total_rows = self.display_row_count();
        let max_first = total_rows.saturating_sub(vis_rows);
        let first_row = max_first.saturating_sub(self.scroll_offset.min(max_first));
        let rel_row = ((y - CONSOLE_PAD_Y).max(0) / CONSOLE_CELL_H) as usize;
        let rel_col = ((x - CONSOLE_PAD_X).max(0) / CONSOLE_CELL_W) as usize;
        self.clamp_cell(first_row + rel_row, rel_col)
    }

    /// Begins mouse drag text selection at viewport pixel `(x, y)`.
    pub fn mouse_down(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let pos = self.pixel_to_cell(x, y, width, height);
        self.begin_selection(pos.row, pos.col);
        true
    }

    /// Extends mouse drag text selection while dragging.
    pub fn mouse_move(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let Some(sel) = self.selection else {
            return false;
        };
        if !sel.dragging {
            return false;
        }
        let pos = self.pixel_to_cell(x, y, width, height);
        self.update_selection(pos.row, pos.col);
        true
    }

    /// Finishes mouse drag text selection.
    pub fn mouse_up(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let Some(sel) = self.selection else {
            return false;
        };
        if !sel.dragging {
            return false;
        }
        let pos = self.pixel_to_cell(x, y, width, height);
        self.update_selection(pos.row, pos.col);
        self.end_selection();
        true
    }

    // -----------------------------------------------------------------------
    // Crisp RGBA32 Software Console Renderer (Windows 11 Campbell Palette)
    // -----------------------------------------------------------------------

    /// Renders the interactive Windows 11 Command Prompt console into a fresh RGBA32 buffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; w * h * 4];
        self.render_rgba32_into(&mut buf, width, height);
        buf
    }

    /// Renders the interactive Windows 11 Command Prompt console into an existing RGBA32 buffer.
    pub fn render_rgba32_into(&self, buf: &mut [u8], width: u32, height: u32) {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 || buf.len() < w * h * 4 {
            return;
        }

        let bg = campbell_rgba((self.color >> 4) & 0x0F);
        let fg = campbell_rgba(self.color & 0x0F);
        let prompt_fg = if (self.color & 0x0F) == 0x07 {
            [0xF2, 0xF2, 0xF2, 0xFF]
        } else {
            fg
        };
        let sel_bg = [0x26, 0x4F, 0x78, 0xFF];
        let sel_fg = [0xFF, 0xFF, 0xFF, 0xFF];

        // 1. Fill console background.
        fill_rect_rgba32(buf, w, h, 0, 0, w as i32, h as i32, bg);

        let vis_rows = visible_console_rows(height);
        let total_rows = self.display_row_count();
        let max_first = total_rows.saturating_sub(vis_rows);
        let first_row = max_first.saturating_sub(self.scroll_offset.min(max_first));
        let has_scrollbar = total_rows > vis_rows;
        let text_max_x = if has_scrollbar {
            (w as i32 - CONSOLE_SCROLLBAR_W - 6).max(CONSOLE_PAD_X)
        } else {
            (w as i32 - CONSOLE_PAD_X).max(CONSOLE_PAD_X)
        };

        let style = TextStyle::mono(13.0);
        let active_row = self.console_lines.len();
        let prompt_str = self.render_prompt();
        let prompt_chars = prompt_str.chars().count();

        // 2. Render visible console lines, selection highlights, and blinking caret.
        for vis_i in 0..vis_rows {
            let row = first_row + vis_i;
            let Some(line) = self.display_row_text(row) else {
                break;
            };
            let y = CONSOLE_PAD_Y + (vis_i as i32) * CONSOLE_CELL_H;
            if y + CONSOLE_CELL_H > h as i32 {
                break;
            }

            let line_chars: Vec<char> = line.chars().collect();
            let sel_range = self.selection.and_then(|sel| {
                if sel.is_empty() {
                    return None;
                }
                let (s, e) = sel.ordered();
                if row < s.row || row > e.row {
                    return None;
                }
                let c0 = if row == s.row {
                    s.col.min(line_chars.len())
                } else {
                    0
                };
                let c1 = if row == e.row {
                    e.col.min(line_chars.len())
                } else {
                    line_chars.len()
                };
                if c0 < c1 { Some((c0, c1)) } else { None }
            });

            if let Some((c0, c1)) = sel_range {
                let sx0 = CONSOLE_PAD_X + (c0 as i32) * CONSOLE_CELL_W;
                let sx1 = (CONSOLE_PAD_X + (c1 as i32) * CONSOLE_CELL_W).min(text_max_x);
                if sx1 > sx0 {
                    fill_rect_rgba32(buf, w, h, sx0, y, sx1 - sx0, CONSOLE_CELL_H, sel_bg);
                }
            }

            let row_fg = if row == active_row { prompt_fg } else { fg };
            if let Some((c0, c1)) = sel_range {
                let pre: String = line_chars[..c0].iter().collect();
                let mid: String = line_chars[c0..c1].iter().collect();
                let post: String = line_chars[c1..].iter().collect();
                if !pre.is_empty() {
                    draw_text_rgba32(buf, w, CONSOLE_PAD_X, y + 2, &pre, row_fg, style, text_max_x);
                }
                if !mid.is_empty() {
                    let mx = CONSOLE_PAD_X + (c0 as i32) * CONSOLE_CELL_W;
                    draw_text_rgba32(buf, w, mx, y + 2, &mid, sel_fg, style, text_max_x);
                }
                if !post.is_empty() {
                    let px = CONSOLE_PAD_X + (c1 as i32) * CONSOLE_CELL_W;
                    draw_text_rgba32(buf, w, px, y + 2, &post, row_fg, style, text_max_x);
                }
            } else if !line.is_empty() {
                draw_text_rgba32(buf, w, CONSOLE_PAD_X, y + 2, &line, row_fg, style, text_max_x);
            }

            // 3. Draw blinking cursor on the active input row.
            if row == active_row && self.cursor_visible {
                let cx = CONSOLE_PAD_X + ((prompt_chars + self.input_cursor) as i32) * CONSOLE_CELL_W;
                if cx + 2 <= text_max_x {
                    let cw = CONSOLE_CELL_W.min(text_max_x - cx).max(2);
                    if self.insert_mode {
                        // Crisp Windows 11 underline/bar caret.
                        fill_rect_rgba32(buf, w, h, cx, y + CONSOLE_CELL_H - 3, cw, 2, prompt_fg);
                    } else {
                        // Overwrite block caret.
                        fill_rect_rgba32(buf, w, h, cx, y + 1, cw, CONSOLE_CELL_H - 2, prompt_fg);
                    }
                }
            }
        }

        // 4. Draw subtle dark-mode Windows 11 scrollbar when scrollback exceeds viewport.
        if has_scrollbar && w as i32 > CONSOLE_SCROLLBAR_W + 4 {
            let track_x = w as i32 - CONSOLE_SCROLLBAR_W - 2;
            let track_y = 4;
            let track_h = (h as i32 - 8).max(16);
            fill_rect_rgba32(
                buf,
                w,
                h,
                track_x,
                track_y,
                CONSOLE_SCROLLBAR_W,
                track_h,
                [0x1E, 0x1E, 0x1E, 0xFF],
            );
            let thumb_h = ((vis_rows as i64 * track_h as i64) / (total_rows as i64))
                .clamp(20, track_h as i64) as i32;
            let travel = (track_h - thumb_h).max(0);
            let thumb_y = if max_first == 0 {
                track_y + travel
            } else {
                track_y + ((first_row as i64 * travel as i64) / (max_first as i64)) as i32
            };
            fill_rect_rgba32(
                buf,
                w,
                h,
                track_x + 2,
                thumb_y,
                CONSOLE_SCROLLBAR_W - 4,
                thumb_h,
                [0x66, 0x66, 0x66, 0xFF],
            );
        }
    }
}

const CONSOLE_PAD_X: i32 = 10;
const CONSOLE_PAD_Y: i32 = 8;
const CONSOLE_CELL_W: i32 = 8;
const CONSOLE_CELL_H: i32 = 16;
const CONSOLE_SCROLLBAR_W: i32 = 10;

fn visible_console_rows(height: u32) -> usize {
    let usable = (height as i32 - CONSOLE_PAD_Y * 2).max(CONSOLE_CELL_H);
    (usable / CONSOLE_CELL_H).max(1) as usize
}

fn char_to_byte_idx(s: &str, char_idx: usize) -> usize {
    s.char_indices()
        .nth(char_idx)
        .map(|(b, _)| b)
        .unwrap_or(s.len())
}

fn format_thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    let len = digits.len();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn default_win11_processes() -> Vec<ProcessEntry> {
    vec![
        ProcessEntry {
            image_name: "System Idle Process".to_string(),
            pid: 0,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 8,
        },
        ProcessEntry {
            image_name: "System".to_string(),
            pid: 4,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 144,
        },
        ProcessEntry {
            image_name: "Registry".to_string(),
            pid: 108,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 42_120,
        },
        ProcessEntry {
            image_name: "smss.exe".to_string(),
            pid: 384,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 1_120,
        },
        ProcessEntry {
            image_name: "csrss.exe".to_string(),
            pid: 512,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 5_480,
        },
        ProcessEntry {
            image_name: "wininit.exe".to_string(),
            pid: 604,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 6_240,
        },
        ProcessEntry {
            image_name: "services.exe".to_string(),
            pid: 716,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 10_840,
        },
        ProcessEntry {
            image_name: "lsass.exe".to_string(),
            pid: 740,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 18_432,
        },
        ProcessEntry {
            image_name: "svchost.exe".to_string(),
            pid: 928,
            session_name: "Services".to_string(),
            session_num: 0,
            mem_usage_kb: 24_960,
        },
        ProcessEntry {
            image_name: "dwm.exe".to_string(),
            pid: 1244,
            session_name: "Console".to_string(),
            session_num: 1,
            mem_usage_kb: 68_400,
        },
        ProcessEntry {
            image_name: "explorer.exe".to_string(),
            pid: 2480,
            session_name: "Console".to_string(),
            session_num: 1,
            mem_usage_kb: 94_208,
        },
        ProcessEntry {
            image_name: "conhost.exe".to_string(),
            pid: 3820,
            session_name: "Console".to_string(),
            session_num: 1,
            mem_usage_kb: 12_288,
        },
        ProcessEntry {
            image_name: "cmd.exe".to_string(),
            pid: 3844,
            session_name: "Console".to_string(),
            session_num: 1,
            mem_usage_kb: 5_120,
        },
    ]
}

fn campbell_rgba(nibble: u8) -> [u8; 4] {
    match nibble & 0x0F {
        0x0 => [0x0C, 0x0C, 0x0C, 0xFF],
        0x1 => [0x00, 0x37, 0xDA, 0xFF],
        0x2 => [0x13, 0xA1, 0x0E, 0xFF],
        0x3 => [0x3A, 0x96, 0xDD, 0xFF],
        0x4 => [0xC5, 0x0F, 0x1F, 0xFF],
        0x5 => [0x88, 0x17, 0x98, 0xFF],
        0x6 => [0xC1, 0x9C, 0x00, 0xFF],
        0x7 => [0xCC, 0xCC, 0xCC, 0xFF],
        0x8 => [0x76, 0x76, 0x76, 0xFF],
        0x9 => [0x3B, 0x78, 0xFF, 0xFF],
        0xA => [0x16, 0xC6, 0x0C, 0xFF],
        0xB => [0x61, 0xD6, 0xD6, 0xFF],
        0xC => [0xE7, 0x48, 0x56, 0xFF],
        0xD => [0xB4, 0x00, 0x9E, 0xFF],
        0xE => [0xF9, 0xF1, 0xA5, 0xFF],
        _ => [0xF2, 0xF2, 0xF2, 0xFF],
    }
}

fn fill_rect_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    rgba: [u8; 4],
) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + rw).clamp(0, stride_px as i32) as usize;
    let y1 = (y + rh).clamp(0, height_px as i32) as usize;
    for py in y0..y1 {
        let row_base = py * stride_px * 4;
        for px in x0..x1 {
            let off = row_base + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn slice_var(base: &str, spec: &str) -> String {
    let chars: Vec<char> = base.chars().collect();
    let len = chars.len() as isize;
    let mut parts = spec.split(',');
    let start_raw = parts.next().unwrap_or("0").parse::<isize>().unwrap_or(0);
    let start = if start_raw < 0 {
        (len + start_raw).max(0)
    } else {
        start_raw.min(len)
    } as usize;

    let end = match parts.next() {
        None => chars.len(),
        Some(l_str) => {
            let l_raw = l_str.parse::<isize>().unwrap_or(0);
            if l_raw < 0 {
                (len + l_raw).max(start as isize) as usize
            } else {
                (start + l_raw as usize).min(chars.len())
            }
        }
    };
    chars[start..end].iter().collect()
}

fn replace_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    let h_low = haystack.to_ascii_lowercase();
    let n_low = needle.to_ascii_lowercase();
    let mut out = String::new();
    let mut i = 0usize;
    while i < haystack.len() {
        if h_low[i..].starts_with(&n_low) {
            out.push_str(replacement);
            i += needle.len();
        } else {
            let ch = haystack[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CompoundOp {
    First,
    Seq,
    And,
    Or,
}

fn split_compound_ops(s: &str) -> Vec<(CompoundOp, String)> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut cur = String::new();
    let mut pending_op = CompoundOp::First;
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'^' && !in_quotes && i + 1 < bytes.len() {
            cur.push(b as char);
            cur.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
            cur.push('"');
            i += 1;
            continue;
        }
        if !in_quotes {
            if b == b'(' {
                depth += 1;
            } else if b == b')' && depth > 0 {
                depth -= 1;
            } else if depth == 0 {
                if b == b'&' && i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                    out.push((pending_op, cur.trim().to_string()));
                    cur.clear();
                    pending_op = CompoundOp::And;
                    i += 2;
                    continue;
                }
                if b == b'|' && i + 1 < bytes.len() && bytes[i + 1] == b'|' {
                    out.push((pending_op, cur.trim().to_string()));
                    cur.clear();
                    pending_op = CompoundOp::Or;
                    i += 2;
                    continue;
                }
                if b == b'&' {
                    // Do not split on `2>&1` or `1>&2` redirections.
                    let is_redir = cur.ends_with('>');
                    if !is_redir {
                        out.push((pending_op, cur.trim().to_string()));
                        cur.clear();
                        pending_op = CompoundOp::Seq;
                        i += 1;
                        continue;
                    }
                }
            }
        }
        cur.push(b as char);
        i += 1;
    }
    if !cur.trim().is_empty() || !out.is_empty() {
        out.push((pending_op, cur.trim().to_string()));
    }
    out
}

fn split_top_level_char(s: &str, delim: char) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut cur = String::new();
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'^' && !in_quotes && i + 1 < bytes.len() {
            cur.push(b as char);
            cur.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                depth += 1;
            } else if b == b')' && depth > 0 {
                depth -= 1;
            } else if depth == 0 && b as char == delim {
                out.push(cur.trim().to_string());
                cur.clear();
                i += 1;
                continue;
            }
        }
        cur.push(b as char);
        i += 1;
    }
    out.push(cur.trim().to_string());
    out
}

fn matching_paren_end(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut depth = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                if depth == 0 {
                    return None;
                }
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
        }
    }
    None
}

#[derive(Default)]
struct Redirections {
    stdout_file: Option<(String, bool)>,
    stderr_file: Option<(String, bool)>,
    stdin_file: Option<String>,
    stderr_to_stdout: bool,
    stdout_to_stderr: bool,
}

fn extract_redirections(cmd: &str) -> (String, Redirections) {
    let mut redir = Redirections::default();
    let mut clean = String::with_capacity(cmd.len());
    let bytes = cmd.as_bytes();
    let mut in_quotes = false;
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'^' && !in_quotes && i + 1 < bytes.len() {
            clean.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
            clean.push('"');
            i += 1;
            continue;
        }
        if !in_quotes {
            if cmd[i..].starts_with("2>&1") {
                redir.stderr_to_stdout = true;
                i += 4;
                continue;
            }
            if cmd[i..].starts_with("1>&2") {
                redir.stdout_to_stderr = true;
                i += 4;
                continue;
            }
            if (b == b'1' || b == b'2') && i + 1 < bytes.len() && bytes[i + 1] == b'>' {
                let fd = b;
                let (append, next_i) = if i + 2 < bytes.len() && bytes[i + 2] == b'>' {
                    (true, i + 3)
                } else {
                    (false, i + 2)
                };
                let (fname, after) = read_redir_target(cmd, next_i);
                if fd == b'2' {
                    redir.stderr_file = Some((fname, append));
                } else {
                    redir.stdout_file = Some((fname, append));
                }
                i = after;
                continue;
            }
            if b == b'>' {
                let (append, next_i) = if i + 1 < bytes.len() && bytes[i + 1] == b'>' {
                    (true, i + 2)
                } else {
                    (false, i + 1)
                };
                let (fname, after) = read_redir_target(cmd, next_i);
                redir.stdout_file = Some((fname, append));
                i = after;
                continue;
            }
            if b == b'<' {
                let (fname, after) = read_redir_target(cmd, i + 1);
                redir.stdin_file = Some(fname);
                i = after;
                continue;
            }
        }
        clean.push(b as char);
        i += 1;
    }
    (clean.trim_end().to_string(), redir)
}

fn read_redir_target(s: &str, mut i: usize) -> (String, usize) {
    let bytes = s.as_bytes();
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let mut out = String::new();
    let mut in_quotes = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes && (b.is_ascii_whitespace() || b == b'>' || b == b'<') {
            break;
        }
        out.push(b as char);
        i += 1;
    }
    (out, i)
}

fn split_verb_and_args(s: &str) -> (&str, &str) {
    // Handle `ECHO.`, `ECHO:`, `ECHO/`, `CD..`, `CD\`, etc.
    if s.len() >= 4 && s[..4].eq_ignore_ascii_case("ECHO") {
        if let Some(next) = s[4..].chars().next() {
            if matches!(next, '.' | ':' | ';' | '/' | '\\' | '+' | '[' | ']') {
                return (&s[..4], &s[4..]);
            }
        }
    }
    if s.len() >= 2 && s[..2].eq_ignore_ascii_case("CD") {
        if let Some(next) = s[2..].chars().next() {
            if matches!(next, '.' | '\\' | '/') {
                return (&s[..2], &s[2..]);
            }
        }
    }
    match s.find(|c: char| c.is_ascii_whitespace()) {
        Some(pos) => (&s[..pos], s[pos..].trim_start()),
        None => (s, ""),
    }
}

fn tokenize_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in s.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch.is_ascii_whitespace() && !in_quotes {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn strip_keyword_prefix<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    if s.len() >= kw.len() && s[..kw.len()].eq_ignore_ascii_case(kw) {
        let rest = &s[kw.len()..];
        if rest.is_empty() || rest.starts_with(|c: char| c.is_ascii_whitespace() || c == '(') {
            return Some(rest.trim_start());
        }
    }
    None
}

fn split_first_token(s: &str) -> (String, &str) {
    let s = s.trim_start();
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && bytes[i].is_ascii_whitespace() {
            break;
        }
        i += 1;
    }
    (s[..i].to_string(), s[i..].trim_start())
}

fn parse_eq_eq_condition(s: &str) -> Option<(String, String, &str)> {
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if bytes[i].is_ascii_whitespace() {
                return None;
            }
            if bytes[i] == b'=' && bytes[i + 1] == b'=' {
                let lhs = s[..i].to_string();
                let (rhs, rem) = split_first_token(&s[i + 2..]);
                return Some((lhs, rhs, rem));
            }
        }
        i += 1;
    }
    None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GenCmpOp {
    Equ,
    Neq,
    Lss,
    Leq,
    Gtr,
    Geq,
}

fn parse_gen_cmp_condition(s: &str) -> Option<(String, GenCmpOp, String, &str)> {
    let (lhs, after_lhs) = split_first_token(s);
    let (op_tok, after_op) = split_first_token(after_lhs);
    let op = match op_tok.to_ascii_uppercase().as_str() {
        "EQU" => GenCmpOp::Equ,
        "NEQ" => GenCmpOp::Neq,
        "LSS" => GenCmpOp::Lss,
        "LEQ" => GenCmpOp::Leq,
        "GTR" => GenCmpOp::Gtr,
        "GEQ" => GenCmpOp::Geq,
        _ => return None,
    };
    let (rhs, rem) = split_first_token(after_op);
    Some((lhs, op, rhs, rem))
}

/// Reassembly of `eGenCmp` (`0x00415B30`): tries integer parse (radix 0: decimal, `0x` hex, `0` octal)
/// first; falls back to string comparison (`lstrcmpiW` when `/I`, else `lstrcmpW`).
fn eval_gen_cmp(lhs: &str, op: GenCmpOp, rhs: &str, ignore_case: bool) -> bool {
    let cmp = match (parse_c_int_radix0(lhs), parse_c_int_radix0(rhs)) {
        (Some(a), Some(b)) => a.cmp(&b),
        _ => {
            if ignore_case {
                lhs.to_ascii_lowercase().cmp(&rhs.to_ascii_lowercase())
            } else {
                lhs.cmp(rhs)
            }
        }
    };
    match op {
        GenCmpOp::Equ => cmp.is_eq(),
        GenCmpOp::Neq => cmp.is_ne(),
        GenCmpOp::Lss => cmp.is_lt(),
        GenCmpOp::Leq => cmp.is_le(),
        GenCmpOp::Gtr => cmp.is_gt(),
        GenCmpOp::Geq => cmp.is_ge(),
    }
}

fn parse_c_int_radix0(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    let (neg, body) = if let Some(rest) = t.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = t.strip_prefix('+') {
        (false, rest)
    } else {
        (false, t)
    };
    let mag = if let Some(hex) = body.strip_prefix("0x").or_else(|| body.strip_prefix("0X")) {
        i64::from_str_radix(hex, 16).ok()?
    } else if body.len() > 1 && body.starts_with('0') {
        i64::from_str_radix(&body[1..], 8).ok()?
    } else {
        body.parse::<i64>().ok()?
    };
    Some(if neg { -mag } else { mag })
}

fn split_if_else(s: &str) -> (String, Option<String>) {
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if bytes[i] == b'(' {
                depth += 1;
            } else if bytes[i] == b')' && depth > 0 {
                depth -= 1;
            } else if depth == 0
                && i > 0
                && (bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')')
                && s[i..].len() >= 5
                && s[i..i + 4].eq_ignore_ascii_case("ELSE")
                && s.as_bytes()[i + 4].is_ascii_whitespace()
            {
                return (
                    s[..i].trim().to_string(),
                    Some(s[i + 4..].trim().to_string()),
                );
            }
        }
        i += 1;
    }
    (s.trim().to_string(), None)
}

fn split_for_set(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in s.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
            cur.push(ch);
        } else if !in_quotes && (ch.is_ascii_whitespace() || ch == ',' || ch == ';') {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn substitute_for_var(body: &str, var_char: char, value: &str) -> String {
    let double_pat = format!("%%{}", var_char);
    let single_pat = format!("%{}", var_char);
    body.replace(&double_pat, value).replace(&single_pat, value)
}

struct ForFOptions {
    eol: Option<char>,
    skip: usize,
    delims: String,
    tokens: Vec<usize>,
    usebackq: bool,
}

fn parse_for_f_options(opts: &str) -> ForFOptions {
    let mut res = ForFOptions {
        eol: Some(';'),
        skip: 0,
        delims: " \t".to_string(),
        tokens: vec![1],
        usebackq: false,
    };
    let mut i = 0usize;
    let bytes = opts.as_bytes();
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let rem = &opts[i..];
        if rem.len() >= 8 && rem[..8].eq_ignore_ascii_case("usebackq") {
            res.usebackq = true;
            i += 8;
        } else if rem.len() >= 4 && rem[..4].eq_ignore_ascii_case("eol=") {
            res.eol = rem[4..].chars().next();
            i += 5.min(rem.len());
        } else if rem.len() >= 5 && rem[..5].eq_ignore_ascii_case("skip=") {
            let start = i + 5;
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            res.skip = opts[start..end].parse().unwrap_or(0);
            i = end;
        } else if rem.len() >= 7 && rem[..7].eq_ignore_ascii_case("tokens=") {
            let start = i + 7;
            let mut end = start;
            while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                end += 1;
            }
            let spec = &opts[start..end];
            let mut toks = Vec::new();
            for part in spec.split(',') {
                if let Some(dash) = part.find('-') {
                    if let (Ok(a), Ok(b)) = (
                        part[..dash].parse::<usize>(),
                        part[dash + 1..].parse::<usize>(),
                    ) {
                        for n in a..=b {
                            toks.push(n);
                        }
                    }
                } else if let Ok(n) = part.parse::<usize>() {
                    toks.push(n);
                }
            }
            if !toks.is_empty() {
                res.tokens = toks;
            }
            i = end;
        } else if rem.len() >= 7 && rem[..7].eq_ignore_ascii_case("delims=") {
            // `delims=` consumes to end of option string (or until next space-delimited keyword).
            res.delims = rem[7..].to_string();
            break;
        } else {
            i += 1;
        }
    }
    res
}

fn split_for_f_tokens(line: &str, delims: &str, token_indices: &[usize]) -> Vec<String> {
    if delims.is_empty() {
        return vec![line.to_string()];
    }
    let fields: Vec<&str> = line
        .split(|c| delims.contains(c))
        .filter(|s| !s.is_empty())
        .collect();
    let mut out = Vec::new();
    for &idx in token_indices {
        if idx >= 1 && idx <= fields.len() {
            out.push(fields[idx - 1].to_string());
        } else {
            out.push(String::new());
        }
    }
    out
}

fn parse_goto_target(s: &str) -> Option<&str> {
    let rest = strip_keyword_prefix(s, "GOTO")?;
    rest.split_whitespace().next()
}

fn parse_call_label(s: &str) -> Option<(&str, Vec<String>)> {
    let rest = strip_keyword_prefix(s, "CALL")?;
    let mut parts = tokenize_args(rest);
    if parts.first().map(|p| p.starts_with(':')).unwrap_or(false) {
        let label_end = rest.find(|c: char| c.is_ascii_whitespace()).unwrap_or(rest.len());
        let label = &rest[..label_end];
        let mut args = vec![label.to_string()];
        args.extend(parts.drain(1..));
        return Some((label, args));
    }
    None
}

fn find_label_line(lines: &[&str], label: &str) -> Option<usize> {
    for (idx, line) in lines.iter().enumerate() {
        let t = line.trim();
        if let Some(after_colon) = t.strip_prefix(':') {
            let name = after_colon.split_whitespace().next().unwrap_or("");
            if name.eq_ignore_ascii_case(label) {
                return Some(idx);
            }
        }
    }
    None
}

fn is_exit_b(s: &str) -> bool {
    if let Some(rest) = strip_keyword_prefix(s, "EXIT") {
        return rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/B");
    }
    false
}

/// Recursive-descent 32-bit signed integer expression parser for `SET /A`.
struct ArithParser<'a> {
    src: &'a [u8],
    pos: usize,
    cmd: &'a mut CmdWin11,
}

impl<'a> ArithParser<'a> {
    fn new(expr: &'a str, cmd: &'a mut CmdWin11) -> Self {
        Self {
            src: expr.as_bytes(),
            pos: 0,
            cmd,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.src.len() && self.src[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.src.get(self.pos).copied()
    }

    fn starts_with(&mut self, pat: &[u8]) -> bool {
        self.skip_ws();
        self.src[self.pos..].starts_with(pat)
    }

    fn parse_comma(&mut self) -> Result<i32, String> {
        let mut val = self.parse_assign()?;
        while self.peek() == Some(b',') {
            self.pos += 1;
            val = self.parse_assign()?;
        }
        Ok(val)
    }

    fn parse_assign(&mut self) -> Result<i32, String> {
        self.skip_ws();
        let saved = self.pos;
        if let Some(ident) = self.try_read_ident() {
            self.skip_ws();
            let op = if self.starts_with(b"<<=") {
                self.pos += 3;
                Some("<<=")
            } else if self.starts_with(b">>=") {
                self.pos += 3;
                Some(">>=")
            } else if self.starts_with(b"+=") {
                self.pos += 2;
                Some("+=")
            } else if self.starts_with(b"-=") {
                self.pos += 2;
                Some("-=")
            } else if self.starts_with(b"*=") {
                self.pos += 2;
                Some("*=")
            } else if self.starts_with(b"/=") {
                self.pos += 2;
                Some("/=")
            } else if self.starts_with(b"%=") {
                self.pos += 2;
                Some("%=")
            } else if self.starts_with(b"&=") {
                self.pos += 2;
                Some("&=")
            } else if self.starts_with(b"^=") {
                self.pos += 2;
                Some("^=")
            } else if self.starts_with(b"|=") {
                self.pos += 2;
                Some("|=")
            } else if self.starts_with(b"=") {
                self.pos += 1;
                Some("=")
            } else {
                None
            };
            if let Some(op_str) = op {
                let rhs = self.parse_assign()?;
                let cur = self
                    .cmd
                    .get_env(&ident)
                    .and_then(|s| parse_c_int_radix0(&s))
                    .unwrap_or(0) as i32;
                let res = match op_str {
                    "=" => rhs,
                    "+=" => cur.wrapping_add(rhs),
                    "-=" => cur.wrapping_sub(rhs),
                    "*=" => cur.wrapping_mul(rhs),
                    "/=" => {
                        if rhs == 0 {
                            return Err("Divide by zero error.".to_string());
                        }
                        cur.wrapping_div(rhs)
                    }
                    "%=" => {
                        if rhs == 0 {
                            return Err("Divide by zero error.".to_string());
                        }
                        cur.wrapping_rem(rhs)
                    }
                    "&=" => cur & rhs,
                    "^=" => cur ^ rhs,
                    "|=" => cur | rhs,
                    "<<=" => cur.wrapping_shl(rhs as u32),
                    ">>=" => cur.wrapping_shr(rhs as u32),
                    _ => rhs,
                };
                self.cmd.set_env(&ident, &res.to_string());
                return Ok(res);
            }
        }
        self.pos = saved;
        self.parse_bitor()
    }

    fn parse_bitor(&mut self) -> Result<i32, String> {
        let mut lhs = self.parse_bitxor()?;
        while self.peek() == Some(b'|') {
            self.pos += 1;
            lhs |= self.parse_bitxor()?;
        }
        Ok(lhs)
    }

    fn parse_bitxor(&mut self) -> Result<i32, String> {
        let mut lhs = self.parse_bitand()?;
        while self.peek() == Some(b'^') {
            self.pos += 1;
            lhs ^= self.parse_bitand()?;
        }
        Ok(lhs)
    }

    fn parse_bitand(&mut self) -> Result<i32, String> {
        let mut lhs = self.parse_shift()?;
        while self.peek() == Some(b'&') {
            self.pos += 1;
            lhs &= self.parse_shift()?;
        }
        Ok(lhs)
    }

    fn parse_shift(&mut self) -> Result<i32, String> {
        let mut lhs = self.parse_add()?;
        loop {
            if self.starts_with(b"<<") {
                self.pos += 2;
                let r = self.parse_add()?;
                lhs = lhs.wrapping_shl(r as u32);
            } else if self.starts_with(b">>") {
                self.pos += 2;
                let r = self.parse_add()?;
                lhs = lhs.wrapping_shr(r as u32);
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_add(&mut self) -> Result<i32, String> {
        let mut lhs = self.parse_mul()?;
        loop {
            match self.peek() {
                Some(b'+') => {
                    self.pos += 1;
                    lhs = lhs.wrapping_add(self.parse_mul()?);
                }
                Some(b'-') => {
                    self.pos += 1;
                    lhs = lhs.wrapping_sub(self.parse_mul()?);
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_mul(&mut self) -> Result<i32, String> {
        let mut lhs = self.parse_unary()?;
        loop {
            match self.peek() {
                Some(b'*') => {
                    self.pos += 1;
                    lhs = lhs.wrapping_mul(self.parse_unary()?);
                }
                Some(b'/') => {
                    self.pos += 1;
                    let r = self.parse_unary()?;
                    if r == 0 {
                        return Err("Divide by zero error.".to_string());
                    }
                    lhs = lhs.wrapping_div(r);
                }
                Some(b'%') => {
                    self.pos += 1;
                    let r = self.parse_unary()?;
                    if r == 0 {
                        return Err("Divide by zero error.".to_string());
                    }
                    lhs = lhs.wrapping_rem(r);
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<i32, String> {
        match self.peek() {
            Some(b'+') => {
                self.pos += 1;
                self.parse_unary()
            }
            Some(b'-') => {
                self.pos += 1;
                Ok(self.parse_unary()?.wrapping_neg())
            }
            Some(b'~') => {
                self.pos += 1;
                Ok(!self.parse_unary()?)
            }
            Some(b'!') => {
                self.pos += 1;
                Ok(if self.parse_unary()? == 0 { 1 } else { 0 })
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Result<i32, String> {
        match self.peek() {
            Some(b'(') => {
                self.pos += 1;
                let v = self.parse_comma()?;
                if self.peek() != Some(b')') {
                    return Err("Unbalanced parenthesis.".to_string());
                }
                self.pos += 1;
                Ok(v)
            }
            Some(b) if b.is_ascii_digit() => {
                let start = self.pos;
                while self.pos < self.src.len()
                    && (self.src[self.pos].is_ascii_alphanumeric())
                {
                    self.pos += 1;
                }
                let tok = std::str::from_utf8(&self.src[start..self.pos]).unwrap_or("");
                parse_c_int_radix0(tok)
                    .map(|v| v as i32)
                    .ok_or_else(|| "Invalid number.".to_string())
            }
            Some(_) => {
                if let Some(ident) = self.try_read_ident() {
                    let v = self
                        .cmd
                        .get_env(&ident)
                        .and_then(|s| parse_c_int_radix0(&s))
                        .unwrap_or(0) as i32;
                    Ok(v)
                } else {
                    Err("Missing operand.".to_string())
                }
            }
            None => Err("Missing operand.".to_string()),
        }
    }

    fn try_read_ident(&mut self) -> Option<String> {
        self.skip_ws();
        let start = self.pos;
        if start < self.src.len() && (self.src[start].is_ascii_alphabetic() || self.src[start] == b'_') {
            self.pos += 1;
            while self.pos < self.src.len()
                && (self.src[self.pos].is_ascii_alphanumeric() || self.src[self.pos] == b'_')
            {
                self.pos += 1;
            }
            return std::str::from_utf8(&self.src[start..self.pos])
                .ok()
                .map(|s| s.to_string());
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_jump_table_match_win11_binary() {
        assert_eq!(PE_FILE_NAME, "cmd.exe");
        assert_eq!(PE_IMAGE_BYTES, 245_248);
        assert_eq!(PE_ENTRY_RVA, 0x1BD70);
        assert_eq!(PE_SECTION_COUNT, 6);
        assert_eq!(IMPORT_DLLS.len(), PE_IMPORT_DLL_COUNT);
        assert_eq!(PE_IMPORT_DLL_COUNT, 41);
        assert!(IMPORT_DLLS.contains(&"api-ms-win-crt-private-l1-1-0.dll"));
        assert!(IMPORT_DLLS.contains(&"ntdll.dll"));
        assert_eq!(JUMP_TABLE.len(), 61);
        assert_eq!(JUMP_TABLE[0].name, Some("DIR"));
        assert_eq!(JUMP_TABLE[0].handler_va, 0x00415AD0);
        assert_eq!(JUMP_TABLE[25].name, Some("VER"));
        assert_eq!(JUMP_TABLE[25].handler_va, 0x00405140);
        assert_eq!(JUMP_TABLE[27].name, Some("EXIT"));
        assert_eq!(JUMP_TABLE[27].handler_va, 0x00408790);
        assert_eq!(JUMP_TABLE[41].name, Some("MKLINK"));
        assert_eq!(JUMP_TABLE[41].handler_va, 0x0042E990);
        assert_eq!(JUMP_TABLE[60].handler_name, "eSpecialHelp");
        assert_eq!(JUMP_TABLE[60].handler_va, 0x0042BFA0);

        // Extension-gated commands (ASSOC, FTYPE, COLOR, CMDEXTVERSION, DEFINED) require fEnableExtensions.
        assert!(find_cmd("COLOR", LAST_INTERNAL_CMD_INDEX, true).is_some());
        assert!(find_cmd("COLOR", LAST_INTERNAL_CMD_INDEX, false).is_none());
        assert!(find_cmd("ASSOC", LAST_INTERNAL_CMD_INDEX, false).is_none());
        assert!(find_cmd("FTYPE", LAST_INTERNAL_CMD_INDEX, false).is_none());
        assert!(find_cmd("DEFINED", 60, true).is_some());
        assert!(find_cmd("DEFINED", 60, false).is_none());
        assert!(find_cmd("CMDEXTVERSION", 60, true).is_some());
        assert!(find_cmd("CMDEXTVERSION", 60, false).is_none());
        assert!(find_cmd("dir", LAST_INTERNAL_CMD_INDEX, false).is_some());
    }

    #[test]
    fn parse_switches_matches_checkswitches() {
        let sw = parse_switches("/Q /D /E:OFF /V:ON /T:0A /C \"echo hello\"");
        assert!(sw.echo_off);
        assert!(sw.disable_autorun);
        assert!(!sw.enable_extensions);
        assert!(sw.delayed_expansion);
        assert_eq!(sw.default_color, None); // /E:OFF disables /T parsing as in CheckSwitches
        assert!(sw.single_command);
        assert_eq!(sw.command_tail.as_deref(), Some("echo hello"));

        let sw2 = parse_switches("/T:1F /K ver");
        assert_eq!(sw2.default_color, Some(0x1F));
        assert!(sw2.keep_open);
        assert_eq!(sw2.command_tail.as_deref(), Some("ver"));

        let sw3 = parse_switches("/U /S /C \"echo win11\"");
        assert!(sw3.output_unicode);
        assert!(sw3.strip_quotes);
        assert!(sw3.single_command);
        assert_eq!(sw3.command_tail.as_deref(), Some("echo win11"));
    }

    #[test]
    fn ver_startup_banner_and_vol_match_win11() {
        let mut cmd = CmdWin11::new();
        assert_eq!(
            cmd.startup_banner(),
            "Microsoft Windows [Version 10.0.22621.608]\r\n(c) Microsoft Corporation. All rights reserved.\r\n"
        );

        let ver = cmd.execute_line("ver");
        assert_eq!(ver.exit_code, 0);
        assert_eq!(ver.stdout, "\r\nMicrosoft Windows [Version 10.0.22621.608]\r\n");

        let vol = cmd.execute_line("vol C:");
        assert_eq!(vol.exit_code, 0);
        assert!(vol.stdout.contains("Volume in drive C is Windows"));
        assert!(vol.stdout.contains("Volume Serial Number is A4B2-19F0"));

        let bad_vol = cmd.execute_line("vol Z:");
        assert_eq!(bad_vol.exit_code, 1);
        assert!(bad_vol.stderr.contains("cannot find the drive"));
    }

    #[test]
    fn echo_and_prompt_behavior() {
        let mut cmd = CmdWin11::new();
        assert_eq!(cmd.execute_line("echo").stdout, "ECHO is on.\r\n");
        cmd.execute_line("echo off");
        assert_eq!(cmd.execute_line("echo").stdout, "ECHO is off.\r\n");
        assert_eq!(cmd.execute_line("echo.").stdout, "\r\n");
        assert_eq!(cmd.execute_line("echo Hello Windows 11").stdout, "Hello Windows 11\r\n");
        assert_eq!(cmd.render_prompt(), "C:\\Users\\Darcy Reed>");
    }

    #[test]
    fn set_env_expansion_slicing_replace_and_arith() {
        let mut cmd = CmdWin11::new();
        cmd.execute_line("set GREET=HelloWorld");
        assert_eq!(cmd.execute_line("echo %GREET%").stdout, "HelloWorld\r\n");
        assert_eq!(cmd.execute_line("echo %GREET:~0,5%").stdout, "Hello\r\n");
        assert_eq!(cmd.execute_line("echo %GREET:~-5%").stdout, "World\r\n");
        assert_eq!(
            cmd.execute_line("echo %GREET:World=Win11%").stdout,
            "HelloWin11\r\n"
        );

        let arith = cmd.execute_line("set /a \"x=2+3*4, y=0x10>>1\"");
        assert_eq!(arith.exit_code, 0);
        assert_eq!(arith.stdout, "8");
        assert_eq!(cmd.get_env("x").as_deref(), Some("14"));
        assert_eq!(cmd.get_env("y").as_deref(), Some("8"));

        let div0 = cmd.execute_line("set /a z=10/0");
        assert_eq!(div0.exit_code, 1);
        assert!(div0.stderr.contains("Divide by zero"));

        let missing = cmd.execute_line("set NO_SUCH_VAR_XYZ");
        assert_eq!(missing.exit_code, 1);
        assert!(missing.stderr.contains("not defined"));
    }

    #[test]
    fn cd_mkdir_rmdir_pushd_popd_and_dir_type() {
        let mut cmd = CmdWin11::new();
        assert_eq!(cmd.execute_line("md work").exit_code, 0);
        assert_eq!(cmd.execute_line("cd work").exit_code, 0);
        assert_eq!(cmd.execute_line("cd").stdout, "C:\\Users\\Darcy Reed\\work\r\n");

        cmd.fs
            .insert_file("C:\\Users\\Darcy Reed\\work\\alpha.txt", "line1\r\nline2\r\n");
        cmd.fs
            .insert_file("C:\\Users\\Darcy Reed\\work\\beta.log", "logdata\r\n");

        let dir_b = cmd.execute_line("dir /b *.txt");
        assert_eq!(dir_b.exit_code, 0);
        assert_eq!(dir_b.stdout, "alpha.txt\r\n");

        let dir_full = cmd.execute_line("dir");
        assert_eq!(dir_full.exit_code, 0);
        assert!(dir_full.stdout.contains("Directory of C:\\Users\\Darcy Reed\\work"));
        assert!(dir_full.stdout.contains("2 File(s)"));

        let typed = cmd.execute_line("type alpha.txt");
        assert_eq!(typed.exit_code, 0);
        assert_eq!(typed.stdout, "line1\r\nline2\r\n");

        let missing = cmd.execute_line("type nope.txt");
        assert_eq!(missing.exit_code, 1);

        assert_eq!(cmd.execute_line("pushd C:\\Windows").exit_code, 0);
        assert_eq!(cmd.cwd, "C:\\Windows");
        assert_eq!(cmd.execute_line("popd").exit_code, 0);
        assert_eq!(cmd.cwd, "C:\\Users\\Darcy Reed\\work");

        assert_eq!(cmd.execute_line("cd ..").exit_code, 0);
        assert_eq!(cmd.execute_line("rd /s /q work").exit_code, 0);
        assert!(!cmd.fs.exists("C:\\Users\\Darcy Reed\\work"));
    }

    #[test]
    fn if_conditions_and_egen_cmp_semantics() {
        let mut cmd = CmdWin11::new();
        assert_eq!(
            cmd.execute_line("if /i foo==FOO echo yes else echo no").stdout,
            "yes\r\n"
        );
        assert_eq!(
            cmd.execute_line("if foo==FOO echo yes else echo no").stdout,
            "no\r\n"
        );
        // Numeric comparison in eGenCmp (0x00415B30): 9 < 10 even though "9" > "10" lexicographically.
        assert_eq!(
            cmd.execute_line("if 9 LSS 10 echo num else echo str").stdout,
            "num\r\n"
        );
        assert_eq!(
            cmd.execute_line("if 0x10 EQU 16 echo hex").stdout,
            "hex\r\n"
        );
        assert_eq!(
            cmd.execute_line("if cmdextversion 2 echo ok").stdout,
            "ok\r\n"
        );
        assert_eq!(
            cmd.execute_line("if not cmdextversion 3 echo ok").stdout,
            "ok\r\n"
        );
        cmd.execute_line("set MYVAR=1");
        assert_eq!(
            cmd.execute_line("if defined MYVAR echo def").stdout,
            "def\r\n"
        );
        assert_eq!(
            cmd.execute_line("if exist C:\\Windows\\System32\\cmd.exe echo found").stdout,
            "found\r\n"
        );
        cmd.last_ret_code = 5;
        assert_eq!(
            cmd.execute_line("if errorlevel 5 echo err5").stdout,
            "err5\r\n"
        );
    }

    #[test]
    fn for_loops_standard_numeric_and_parse_f() {
        let mut cmd = CmdWin11::new();
        let std_loop = cmd.execute_line("for %i in (a b c) do echo %i");
        assert_eq!(std_loop.stdout, "a\r\nb\r\nc\r\n");

        let num_loop = cmd.execute_line("for /L %i in (1,2,5) do echo %i");
        assert_eq!(num_loop.stdout, "1\r\n3\r\n5\r\n");

        let f_loop = cmd.execute_line("for /f \"tokens=1,3 delims=,\" %a in (\"one,two,three\") do echo %a-%b");
        assert_eq!(f_loop.stdout, "one-three\r\n");
    }

    #[test]
    fn pipes_redirections_and_compound_chaining() {
        let mut cmd = CmdWin11::new();
        let out = cmd.execute_line("echo first > out.txt && echo second >> out.txt && type out.txt");
        assert_eq!(out.exit_code, 0);
        assert_eq!(out.stdout, "first\r\nsecond\r\n");

        let piped = cmd.execute_line("type out.txt | find \"sec\"");
        assert_eq!(piped.exit_code, 0);
        assert_eq!(piped.stdout, "second\r\n");

        let sorted = cmd.execute_line("(echo zebra & echo apple & echo mango) | sort");
        assert_eq!(sorted.exit_code, 0);
        assert_eq!(sorted.stdout, "apple\r\nmango\r\nzebra\r\n");

        // Authentic eEcho (0x0040B860) preserves LastRetCode; VER resets it to 0.
        let fallback = cmd.execute_line("type missing.txt 2>nul || echo recovered");
        assert_eq!(fallback.exit_code, 1);
        assert_eq!(fallback.stdout, "recovered\r\n");
        assert_eq!(fallback.stderr, "");

        let recovered_ok = cmd.execute_line("type missing.txt 2>nul || ver >nul");
        assert_eq!(recovered_ok.exit_code, 0);

        let merged = cmd.execute_line("type missing.txt 2>&1");
        assert!(merged.stdout.contains("cannot find the file"));
        assert_eq!(merged.stderr, "");
    }

    #[test]
    fn setlocal_endlocal_and_exit_codes() {
        let mut cmd = CmdWin11::new();
        cmd.execute_line("set X=outer");
        cmd.execute_line("setlocal enabledelayedexpansion");
        cmd.execute_line("set X=inner");
        assert_eq!(cmd.execute_line("echo !X!").stdout, "inner\r\n");
        cmd.execute_line("endlocal");
        assert_eq!(cmd.get_env("X").as_deref(), Some("outer"));
        assert!(!cmd.delayed_expansion);

        let ex = cmd.run_invocation("/c exit 42");
        assert_eq!(ex.exit_code, 42);
        assert!(cmd.exited);
        assert_eq!(cmd.exit_code, 42);
    }

    #[test]
    fn batch_goto_call_and_shift() {
        let mut cmd = CmdWin11::new();
        let script = r#"
@echo off
call :greet %1 %2
goto :done
echo skipped
:greet
echo hi %1
shift
echo next %1
goto :eof
:done
exit /b 7
"#;
        let res = cmd.run_batch(script, &["test.bat", "vida", "win11"]);
        assert_eq!(res.exit_code, 7);
        assert_eq!(res.stdout, "hi vida\r\nnext win11\r\n");
        assert!(!cmd.exited);
    }

    #[test]
    fn differential_exit_codes_for_builtins_and_unknown_commands() {
        let mut cmd = CmdWin11::new();
        let unk = cmd.execute_line("nonexistent_win11_cmd_xyz");
        assert_eq!(unk.exit_code, 9009);
        assert!(unk.stderr.contains("is not recognized"));

        let ok_set = cmd.execute_line("set FOO=bar");
        assert_eq!(ok_set.exit_code, 0);
        assert_eq!(cmd.execute_line("echo %FOO%").stdout, "bar\r\n");

        let ok_ver = cmd.execute_line("ver");
        assert_eq!(ok_ver.exit_code, 0);
        assert!(ok_ver.stdout.contains("10.0.22621.608"));

        let bad_cd = cmd.execute_line("cd C:\\NoSuchDirWin11");
        assert_eq!(bad_cd.exit_code, 1);
    }

    #[test]
    fn ipconfig_default_all_release_renew_and_flushdns() {
        let mut cmd = CmdWin11::new();
        let basic = cmd.execute_line("ipconfig");
        assert_eq!(basic.exit_code, 0);
        assert!(basic.stdout.contains("Windows IP Configuration"));
        assert!(basic.stdout.contains("192.168.1.100"));
        assert!(basic.stdout.contains("255.255.255.0"));
        assert!(basic.stdout.contains("192.168.1.1"));

        let all = cmd.execute_line("ipconfig /all");
        assert_eq!(all.exit_code, 0);
        assert!(all.stdout.contains("Physical Address"));
        assert!(all.stdout.contains("00-15-5D-01-23-45"));
        assert!(all.stdout.contains("DNS Servers"));
        assert!(all.stdout.contains("8.8.8.8"));

        let rel = cmd.execute_line("ipconfig /release");
        assert_eq!(rel.exit_code, 0);
        assert!(cmd.adapter().ipv4_released);
        assert!(!rel.stdout.contains("192.168.1.100"));

        let ren = cmd.execute_line("ipconfig /renew");
        assert_eq!(ren.exit_code, 0);
        assert!(!cmd.adapter().ipv4_released);
        assert!(ren.stdout.contains("192.168.1.100"));

        let flush = cmd.execute_line("ipconfig /flushdns");
        assert_eq!(flush.exit_code, 0);
        assert!(flush.stdout.contains("Successfully flushed the DNS Resolver Cache."));
        assert_eq!(cmd.adapter().dns_cache_flushes, 1);
    }

    #[test]
    fn tasklist_formats_filters_start_and_taskkill() {
        let mut cmd = CmdWin11::new();
        let tbl = cmd.execute_line("tasklist");
        assert_eq!(tbl.exit_code, 0);
        assert!(tbl.stdout.contains("Image Name"));
        assert!(tbl.stdout.contains("explorer.exe"));
        assert!(tbl.stdout.contains("cmd.exe"));

        let csv = cmd.execute_line("tasklist /fo csv /nh /fi \"IMAGENAME eq cmd.exe\"");
        assert_eq!(csv.exit_code, 0);
        assert!(!csv.stdout.contains("\"Image Name\""));
        assert!(csv.stdout.contains("\"cmd.exe\""));

        let list = cmd.execute_line("tasklist /fo list /fi \"PID eq 4\"");
        assert_eq!(list.exit_code, 0);
        assert!(list.stdout.contains("Image Name:   System"));
        assert!(list.stdout.contains("PID:          4"));

        // START replaces stub: spawns a real tracked process and updates title.
        let before = cmd.processes().len();
        let st = cmd.execute_line("start \"Editor\" notepad");
        assert_eq!(st.exit_code, 0);
        assert_eq!(cmd.title, "Editor");
        assert_eq!(cmd.processes().len(), before + 1);
        let after_start = cmd.execute_line("tasklist /fi \"IMAGENAME eq notepad.exe\"");
        assert!(after_start.stdout.contains("notepad.exe"));

        // TASKKILL terminates user process and rejects protected System PID 4.
        let deny = cmd.execute_line("taskkill /pid 4");
        assert_eq!(deny.exit_code, 1);
        assert!(deny.stderr.contains("Access is denied"));

        let kill = cmd.execute_line("taskkill /im notepad.exe");
        assert_eq!(kill.exit_code, 0);
        assert!(kill.stdout.contains("SUCCESS: Terminated process \"notepad.exe\""));
        assert_eq!(cmd.processes().len(), before);
    }

    #[test]
    fn command_history_up_down_draft_and_doskey() {
        let mut cmd = CmdWin11::new();
        for ch in "ver".chars() {
            assert!(cmd.handle_key(ConsoleKey::Char(ch)));
        }
        assert!(cmd.handle_key(ConsoleKey::Enter));

        for ch in "dir".chars() {
            assert!(cmd.handle_key(ConsoleKey::Char(ch)));
        }
        assert!(cmd.handle_key(ConsoleKey::Enter));

        // Start typing a draft, then browse up through history and back down to restore draft.
        for ch in "ec".chars() {
            cmd.handle_key(ConsoleKey::Char(ch));
        }
        assert_eq!(cmd.input_line(), "ec");

        assert!(cmd.handle_key(ConsoleKey::Up));
        assert_eq!(cmd.input_line(), "dir");
        assert_eq!(cmd.input_cursor(), 3);

        assert!(cmd.handle_key(ConsoleKey::Up));
        assert_eq!(cmd.input_line(), "ver");

        // Pressing Up at oldest entry stays at oldest.
        assert!(cmd.handle_key(ConsoleKey::Up));
        assert_eq!(cmd.input_line(), "ver");

        assert!(cmd.handle_key(ConsoleKey::Down));
        assert_eq!(cmd.input_line(), "dir");

        assert!(cmd.handle_key(ConsoleKey::Down));
        assert_eq!(cmd.input_line(), "ec");

        // Down past draft returns false.
        assert!(!cmd.handle_key(ConsoleKey::Down));

        let doskey = cmd.execute_line("doskey /history");
        assert_eq!(doskey.exit_code, 0);
        assert_eq!(doskey.stdout, "ver\r\ndir\r\n");
    }

    #[test]
    fn tab_completion_files_dirs_commands_and_cycling() {
        let mut cmd = CmdWin11::new();
        cmd.fs.insert_file("C:\\Users\\Darcy Reed\\alpha.txt", "a");
        cmd.fs.insert_file("C:\\Users\\Darcy Reed\\alpine.log", "b");
        cmd.fs.insert_dir("C:\\Users\\Darcy Reed\\My Docs");

        // Argument file completion + Tab / Shift+Tab cycling.
        for ch in "type al".chars() {
            cmd.handle_key(ConsoleKey::Char(ch));
        }
        assert!(cmd.handle_key(ConsoleKey::Tab));
        assert_eq!(cmd.input_line(), "type alpha.txt");

        assert!(cmd.handle_key(ConsoleKey::Tab));
        assert_eq!(cmd.input_line(), "type alpine.log");

        assert!(cmd.handle_key(ConsoleKey::ShiftTab));
        assert_eq!(cmd.input_line(), "type alpha.txt");

        // Quoting directories with spaces.
        cmd.handle_key(ConsoleKey::Escape);
        for ch in "cd My".chars() {
            cmd.handle_key(ConsoleKey::Char(ch));
        }
        assert!(cmd.handle_key(ConsoleKey::Tab));
        assert_eq!(cmd.input_line(), "cd \"My Docs\"");

        // Command name completion on first token.
        cmd.handle_key(ConsoleKey::Escape);
        for ch in "ipco".chars() {
            cmd.handle_key(ConsoleKey::Char(ch));
        }
        assert!(cmd.handle_key(ConsoleKey::Tab));
        assert_eq!(cmd.input_line(), "ipconfig");
    }

    #[test]
    fn real_text_selection_mouse_keyboard_copy_and_paste() {
        let mut cmd = CmdWin11::new();
        // Banner line 0 is "Microsoft Windows [Version 10.0.22621.608]"
        cmd.begin_selection(0, 0);
        cmd.update_selection(0, 17);
        cmd.end_selection();
        assert_eq!(cmd.selected_text().as_deref(), Some("Microsoft Windows"));

        // Reverse drag across multiple rows.
        cmd.begin_selection(1, 13);
        cmd.update_selection(0, 10);
        cmd.end_selection();
        let multi = cmd.selected_text().expect("multi-line selection");
        assert!(multi.contains("Windows [Version 10.0.22621.608]\r\n(c) Microsoft"));

        // Mouse pixel drag selection on row 0.
        assert!(cmd.mouse_down(CONSOLE_PAD_X, CONSOLE_PAD_Y, 640, 400));
        assert!(cmd.mouse_move(CONSOLE_PAD_X + 9 * CONSOLE_CELL_W, CONSOLE_PAD_Y, 640, 400));
        assert!(cmd.mouse_up(CONSOLE_PAD_X + 9 * CONSOLE_CELL_W, CONSOLE_PAD_Y, 640, 400));
        assert_eq!(cmd.selected_text().as_deref(), Some("Microsoft"));

        // Ctrl+C copies active selection and clears selection; Ctrl+V pastes into input.
        assert!(cmd.handle_key(ConsoleKey::CtrlC));
        assert_eq!(cmd.clipboard(), "Microsoft");
        assert!(cmd.selection().is_none());
        assert!(cmd.handle_key(ConsoleKey::CtrlV));
        assert_eq!(cmd.input_line(), "Microsoft");

        // Shift+Left selects input characters; Ctrl+C copies them.
        assert!(cmd.handle_key(ConsoleKey::ShiftLeft));
        assert!(cmd.handle_key(ConsoleKey::ShiftLeft));
        assert!(cmd.handle_key(ConsoleKey::ShiftLeft));
        assert!(cmd.handle_key(ConsoleKey::ShiftLeft));
        assert_eq!(cmd.selected_text().as_deref(), Some("soft"));

        // Ctrl+C with no selection cancels input line with ^C.
        cmd.clear_selection();
        assert!(cmd.handle_key(ConsoleKey::CtrlC));
        assert!(cmd.input_line().is_empty());
        assert!(cmd.console_lines().last().unwrap().ends_with("Microsoft^C"));
    }

    #[test]
    fn cls_clears_console_buffer_and_interactive_fs_commands() {
        let mut cmd = CmdWin11::new();
        assert!(!cmd.console_lines().is_empty());

        for line in [
            "mkdir lab",
            "cd lab",
            "echo hello win11 > note.txt",
            "type note.txt",
            "dir /b",
            "del note.txt",
            "ver",
        ] {
            for ch in line.chars() {
                cmd.handle_key(ConsoleKey::Char(ch));
            }
            let out = cmd.submit_input();
            assert_eq!(out.exit_code, 0, "command failed: {}", line);
        }
        assert!(cmd.console_lines().iter().any(|l| l.contains("hello win11")));
        assert!(cmd.console_lines().iter().any(|l| l.contains("10.0.22621.608")));
        assert!(!cmd.fs.exists("C:\\Users\\Darcy Reed\\lab\\note.txt"));

        // CLS clears the interactive console scrollback buffer completely.
        for ch in "cls".chars() {
            cmd.handle_key(ConsoleKey::Char(ch));
        }
        let cls_out = cmd.submit_input();
        assert_eq!(cls_out.exit_code, 0);
        assert!(cmd.console_lines().is_empty());
        assert_eq!(cmd.scroll_offset(), 0);
    }

    #[test]
    fn blinking_cursor_and_crisp_rgba32_rendering() {
        let mut cmd = CmdWin11::new();
        assert!(cmd.cursor_visible());

        // Blink toggles after CURSOR_BLINK_INTERVAL_MS (530 ms).
        assert!(!cmd.tick_ms(200));
        assert!(cmd.cursor_visible());
        assert!(cmd.tick_ms(330));
        assert!(!cmd.cursor_visible());

        let frame_hidden = cmd.render_rgba32(640, 320);
        assert_eq!(frame_hidden.len(), 640 * 320 * 4);

        // Typing resets cursor visibility to true immediately.
        cmd.handle_key(ConsoleKey::Char('a'));
        assert!(cmd.cursor_visible());
        let frame_with_cursor = cmd.render_rgba32(640, 320);

        // Toggle cursor off without changing text to verify cursor pixels actually render.
        assert!(cmd.tick_ms(CURSOR_BLINK_INTERVAL_MS));
        assert!(!cmd.cursor_visible());
        let frame_no_cursor = cmd.render_rgba32(640, 320);
        assert_ne!(frame_with_cursor, frame_no_cursor);

        // Selection highlight visibly changes pixels.
        cmd.begin_selection(0, 0);
        cmd.update_selection(0, 10);
        cmd.end_selection();
        let frame_selected = cmd.render_rgba32(640, 320);
        assert_ne!(frame_no_cursor, frame_selected);

        // COLOR 1F changes background to Campbell blue [0x00, 0x37, 0xDA, 0xFF].
        cmd.execute_line("color 1F");
        let frame_blue = cmd.render_rgba32(320, 200);
        assert_eq!(&frame_blue[0..4], &[0x00, 0x37, 0xDA, 0xFF]);
    }

    #[test]
    fn break_keys_whoami_hostname_and_help() {
        let mut cmd = CmdWin11::new();
        assert_eq!(cmd.execute_line("break").stdout, "BREAK is off.\r\n");
        cmd.execute_line("break on");
        assert_eq!(cmd.execute_line("break").stdout, "BREAK is on.\r\n");

        assert_eq!(cmd.execute_line("keys").stdout, "KEYS is off.\r\n");
        cmd.execute_line("keys on");
        assert_eq!(cmd.execute_line("keys").stdout, "KEYS is on.\r\n");

        let who = cmd.execute_line("whoami");
        assert_eq!(who.exit_code, 0);
        assert_eq!(who.stdout, "desktop-win11\\darcy reed\r\n");
        assert!(cmd.execute_line("whoami /user").stdout.contains("S-1-5-21-"));

        let host = cmd.execute_line("hostname");
        assert_eq!(host.exit_code, 0);
        assert_eq!(host.stdout, "DESKTOP-WIN11\r\n");

        assert_eq!(cmd.cwd, "C:\\Users\\Darcy Reed");
        assert_eq!(cmd.render_prompt(), "C:\\Users\\Darcy Reed>");

        let help = cmd.execute_line("help");
        assert_eq!(help.exit_code, 0);
        assert!(help.stdout.contains("IPCONFIG"));
        assert!(help.stdout.contains("TASKLIST"));
        assert!(help.stdout.contains("WHOAMI"));
        assert!(cmd.execute_line("help dir").stdout.contains("Displays a list"));

        // Scrollback wheel scrolling
        for i in 0..40 {
            cmd.paste(&format!("echo scroll-line-{i}"));
            cmd.submit_input();
        }
        assert_eq!(cmd.scroll_offset(), 0);
        assert!(cmd.scroll_lines(5));
        assert_eq!(cmd.scroll_offset(), 5);
        assert!(cmd.scroll_lines(-5));
        assert_eq!(cmd.scroll_offset(), 0);
    }
}
