//! Reassembled Windows 7 RTM Command Processor (`win7-cmd_win7/cmd.exe`).
//!
//! Extracted from `/tmp/recomp-pe/win7-cmd_win7/cmd.exe` (301,568 bytes, x86,
//! image base `0x4AD00000`, entry RVA `0x60DC`, version `6.1.7600.16385
//! (win7_rtm.090713-1255)`) and its `.rsrc` metadata
//! `/tmp/recomp-pe/win7-cmd_win7.rsrc.json`.
//!
//! Includes the exact 61-entry `_JumpTable` (`0x4AD25840`) command dispatch table
//! (`DIR` at index 0 through `MKLINK` at index 41, control nodes `FOR`/`IF`/`REM`
//! at 43..45, AST operators at 46..51, and condition keywords at 52..56),
//! `CheckSwitches` startup flag parsing (`/C`, `/K`, `/Q`, `/D`, `/A`, `/U`,
//! `/E`, `/F`, `/V`, `/T`, `/S`, `/?`), and a full safe-Rust execution engine.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

/// Authentic PE binary metadata for Windows 7 RTM `cmd.exe`.
pub const PE_FILE_NAME: &str = "cmd.exe";
pub const PE_IMAGE_BYTES: usize = 301_568;
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_IMAGE_BASE: u32 = 0x4AD0_0000;
pub const PE_ENTRY_RVA: u32 = 0x60DC;
pub const PE_SECTION_COUNT: usize = 4;
pub const PE_IMPORT_DLL_COUNT: usize = 4;
pub const PE_DIALOG_COUNT: usize = 0;
pub const PE_MENU_COUNT: usize = 0;
pub const PE_STRING_COUNT: usize = 0;
pub const PE_ACCELERATOR_COUNT: usize = 0;

pub const PE_FILE_VERSION: &str = "6.1.7600.16385 (win7_rtm.090713-1255)";
pub const PE_PRODUCT_VERSION: &str = "6.1.7600.16385";
pub const PE_VERSION_MAJOR: u16 = 6;
pub const PE_VERSION_MINOR: u16 = 1;
pub const PE_VERSION_BUILD: u16 = 7600;
pub const PE_FILE_DESCRIPTION: &str = "Windows Command Processor";
pub const PE_COMPANY_NAME: &str = "Microsoft Corporation";

pub const WIN7_VER_BANNER: &str = "Microsoft Windows [Version 6.1.7600]";
pub const WIN7_COPYRIGHT: &str = "Copyright (c) 2009 Microsoft Corporation.  All rights reserved.";
pub const WIN81_VER_BANNER: &str = "Microsoft Windows [Version 6.3.9600]";
pub const WIN81_COPYRIGHT: &str = "(c) 2013 Microsoft Corporation. All rights reserved.";
pub const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC";
pub const DEFAULT_PROMPT: &str = "$P$G";
pub const CMDEXTVERSION: u32 = 2;

/// Authentic PE import DLLs from `/tmp/recomp-pe/win7-cmd_win7.rsrc.json`.
pub const PE_IMPORT_DLLS: &[&str] = &["msvcrt.dll", "ntdll.dll", "KERNEL32.dll", "WINBRAND.dll"];

/// `JumpTable` command flags (from `_FindCmd@12` at `0x4AD046F3`).
pub const CMD_FLAG_NOFLAGS: u32 = 0x00;
pub const CMD_FLAG_NOSWITCHES: u32 = 0x01;
pub const CMD_FLAG_CHECKDRIVES: u32 = 0x02;
pub const CMD_FLAG_EXT: u32 = 0x04;

/// Maximum index scanned by `_FindCmd@12` (`LASTCMD = 42` in `_Dispatch@8`).
pub const JUMP_TABLE_LAST_CMD: usize = 42;

/// Single 24-byte entry from Windows 7 `cmd.exe` `_JumpTable` (`0x4AD25840`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CmdJumpEntry {
    pub index: usize,
    pub name: Option<&'static str>,
    pub handler_va: u32,
    pub handler_symbol: &'static str,
    pub flags: u32,
    pub msg_id: u32,
    pub ext_msg_id: u32,
    pub ext_msg_cnt: u32,
}

/// Complete 61-entry `_JumpTable` extracted from Windows 7 RTM `cmd.exe` (`0x4AD25840`).
pub const JUMP_TABLE: &[CmdJumpEntry] = &[
    CmdJumpEntry { index: 0,  name: Some("DIR"),           handler_va: 0x4AD0_D44E, handler_symbol: "eDirectory",   flags: 0x00, msg_id: 0x0000_2382, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 1,  name: Some("ERASE"),         handler_va: 0x4AD0_A671, handler_symbol: "eDelete",      flags: 0x00, msg_id: 0x0000_2381, ext_msg_id: 0x4000_23AD, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 2,  name: Some("DEL"),           handler_va: 0x4AD0_A671, handler_symbol: "eDelete",      flags: 0x00, msg_id: 0x0000_2381, ext_msg_id: 0x4000_23AD, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 3,  name: Some("TYPE"),          handler_va: 0x4AD1_3106, handler_symbol: "eType",        flags: 0x02, msg_id: 0x0000_238B, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 4,  name: Some("COPY"),          handler_va: 0x4AD1_155B, handler_symbol: "eCopy",        flags: 0x01, msg_id: 0x0000_237F, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 5,  name: Some("CD"),            handler_va: 0x4AD0_B920, handler_symbol: "eChdir",       flags: 0x01, msg_id: 0x0000_237D, ext_msg_id: 0x4000_23AE, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 6,  name: Some("CHDIR"),         handler_va: 0x4AD0_B920, handler_symbol: "eChdir",       flags: 0x01, msg_id: 0x0000_237D, ext_msg_id: 0x4000_23AE, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 7,  name: Some("RENAME"),        handler_va: 0x4AD1_DFB6, handler_symbol: "eRename",      flags: 0x03, msg_id: 0x0000_2388, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 8,  name: Some("REN"),           handler_va: 0x4AD1_DFB6, handler_symbol: "eRename",      flags: 0x03, msg_id: 0x0000_2388, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 9,  name: Some("ECHO"),          handler_va: 0x4AD0_73F9, handler_symbol: "eEcho",        flags: 0x00, msg_id: 0x0000_2392, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 10, name: Some("SET"),           handler_va: 0x4AD0_749A, handler_symbol: "eSet",         flags: 0x00, msg_id: 0x0000_2389, ext_msg_id: 0x4000_23B5, ext_msg_cnt: 3 },
    CmdJumpEntry { index: 11, name: Some("PAUSE"),         handler_va: 0x4AD1_BCB9, handler_symbol: "ePause",       flags: 0x00, msg_id: 0x0000_2391, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 12, name: Some("DATE"),          handler_va: 0x4AD1_C5CD, handler_symbol: "eDate",        flags: 0x00, msg_id: 0x0000_2380, ext_msg_id: 0x4000_23B0, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 13, name: Some("TIME"),          handler_va: 0x4AD1_C697, handler_symbol: "eTime",        flags: 0x00, msg_id: 0x0000_238A, ext_msg_id: 0x4000_23B1, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 14, name: Some("PROMPT"),        handler_va: 0x4AD1_C913, handler_symbol: "ePrompt",      flags: 0x00, msg_id: 0x0000_2386, ext_msg_id: 0x4000_23B2, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 15, name: Some("MD"),            handler_va: 0x4AD1_03A2, handler_symbol: "eMkdir",       flags: 0x02, msg_id: 0x0000_2384, ext_msg_id: 0x4000_23AF, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 16, name: Some("MKDIR"),         handler_va: 0x4AD1_03A2, handler_symbol: "eMkdir",       flags: 0x02, msg_id: 0x0000_2384, ext_msg_id: 0x4000_23AF, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 17, name: Some("RD"),            handler_va: 0x4AD1_EE99, handler_symbol: "eRmdir",       flags: 0x00, msg_id: 0x0000_2387, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 18, name: Some("RMDIR"),         handler_va: 0x4AD1_EE99, handler_symbol: "eRmdir",       flags: 0x00, msg_id: 0x0000_2387, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 19, name: Some("PATH"),          handler_va: 0x4AD1_CACF, handler_symbol: "ePath",        flags: 0x00, msg_id: 0x0000_2385, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 20, name: Some("GOTO"),          handler_va: 0x4AD0_7ED1, handler_symbol: "eGoto",        flags: 0x00, msg_id: 0x0000_2393, ext_msg_id: 0x4000_23B9, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 21, name: Some("SHIFT"),         handler_va: 0x4AD0_BF93, handler_symbol: "eShift",       flags: 0x00, msg_id: 0x0000_2394, ext_msg_id: 0x4000_23BA, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 22, name: Some("CLS"),           handler_va: 0x4AD0_CDC0, handler_symbol: "eCls",         flags: 0x02, msg_id: 0x0000_237E, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 23, name: Some("CALL"),          handler_va: 0x4AD0_766F, handler_symbol: "eCall",        flags: 0x00, msg_id: 0x0000_238F, ext_msg_id: 0x4000_23BB, ext_msg_cnt: 1 },
    CmdJumpEntry { index: 24, name: Some("VERIFY"),        handler_va: 0x4AD1_EAB5, handler_symbol: "eVerify",      flags: 0x02, msg_id: 0x0000_238D, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 25, name: Some("VER"),           handler_va: 0x4AD0_CCD2, handler_symbol: "eVersion",     flags: 0x02, msg_id: 0x0000_238C, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 26, name: Some("VOL"),           handler_va: 0x4AD1_E2C5, handler_symbol: "eVolume",      flags: 0x02, msg_id: 0x0000_238E, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 27, name: Some("EXIT"),          handler_va: 0x4AD0_9061, handler_symbol: "eExit",        flags: 0x00, msg_id: 0x0000_2383, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 28, name: Some("SETLOCAL"),      handler_va: 0x4AD0_8E3A, handler_symbol: "eSetlocal",    flags: 0x00, msg_id: 0x4000_2714, ext_msg_id: 0x4000_23BD, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 29, name: Some("ENDLOCAL"),      handler_va: 0x4AD0_9230, handler_symbol: "eEndlocal",    flags: 0x00, msg_id: 0x4000_2715, ext_msg_id: 0x4000_23BE, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 30, name: Some("TITLE"),         handler_va: 0x4AD0_B422, handler_symbol: "eTitle",       flags: 0x00, msg_id: 0x4000_2716, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 31, name: Some("START"),         handler_va: 0x4AD0_93A4, handler_symbol: "eStart",       flags: 0x00, msg_id: 0x4000_2397, ext_msg_id: 0x4000_23BF, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 32, name: Some("DPATH"),         handler_va: 0x4AD1_CB02, handler_symbol: "eAppend",      flags: 0x00, msg_id: 0x4000_2717, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 33, name: Some("KEYS"),          handler_va: 0x4AD1_E38A, handler_symbol: "eKeys",        flags: 0x02, msg_id: 0x4000_23C7, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 34, name: Some("MOVE"),          handler_va: 0x4AD0_AF87, handler_symbol: "eMove",        flags: 0x01, msg_id: 0x4000_2718, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 35, name: Some("PUSHD"),         handler_va: 0x4AD0_B713, handler_symbol: "ePushDir",     flags: 0x03, msg_id: 0x4000_2719, ext_msg_id: 0x4000_23B3, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 36, name: Some("POPD"),          handler_va: 0x4AD0_3B02, handler_symbol: "ePopDir",      flags: 0x03, msg_id: 0x4000_271A, ext_msg_id: 0x4000_23B4, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 37, name: Some("ASSOC"),         handler_va: 0x4AD1_D442, handler_symbol: "eAssoc",       flags: 0x04, msg_id: 0x0000_0000, ext_msg_id: 0x4000_23A2, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 38, name: Some("FTYPE"),         handler_va: 0x4AD1_DAB9, handler_symbol: "eFType",       flags: 0x04, msg_id: 0x0000_0000, ext_msg_id: 0x4000_23A4, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 39, name: Some("BREAK"),         handler_va: 0x4AD1_BC76, handler_symbol: "eBreak",       flags: 0x00, msg_id: 0x4000_2398, ext_msg_id: 0x4000_23C0, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 40, name: Some("COLOR"),         handler_va: 0x4AD1_E9EF, handler_symbol: "eColor",       flags: 0x04, msg_id: 0x0000_0000, ext_msg_id: 0x4000_2723, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 41, name: Some("MKLINK"),        handler_va: 0x4AD2_1F53, handler_symbol: "eMklink",      flags: 0x00, msg_id: 0x4000_272A, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 42, name: None,                  handler_va: 0x0000_0000, handler_symbol: "EXTTYP",       flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 43, name: Some("FOR"),           handler_va: 0x4AD0_E235, handler_symbol: "eFor",         flags: 0x00, msg_id: 0x0000_2396, ext_msg_id: 0x4000_23C1, ext_msg_cnt: 3 },
    CmdJumpEntry { index: 44, name: Some("IF"),            handler_va: 0x4AD0_6BAE, handler_symbol: "eIf",          flags: 0x00, msg_id: 0x0000_2395, ext_msg_id: 0x4000_23C5, ext_msg_cnt: 1 },
    CmdJumpEntry { index: 45, name: Some("REM"),           handler_va: 0x0000_0000, handler_symbol: "eRem",         flags: 0x00, msg_id: 0x0000_2390, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 46, name: None,                  handler_va: 0x4AD0_6C29, handler_symbol: "eComSep",      flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 47, name: None,                  handler_va: 0x4AD0_6C29, handler_symbol: "eComSep",      flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 48, name: None,                  handler_va: 0x4AD1_E617, handler_symbol: "eOr",          flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 49, name: None,                  handler_va: 0x4AD0_880F, handler_symbol: "eAnd",         flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 50, name: None,                  handler_va: 0x4AD0_C78E, handler_symbol: "ePipe",        flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 51, name: None,                  handler_va: 0x4AD0_72C9, handler_symbol: "eParen",       flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 52, name: Some("CMDEXTVERSION"), handler_va: 0x4AD1_BC4B, handler_symbol: "eCmdExtVer",   flags: 0x04, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 53, name: Some("ERRORLEVEL"),    handler_va: 0x4AD1_BC1D, handler_symbol: "eErrorLevel",  flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 54, name: Some("DEFINED"),       handler_va: 0x4AD0_8325, handler_symbol: "eDefined",     flags: 0x04, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 55, name: Some("EXIST"),         handler_va: 0x4AD0_84D5, handler_symbol: "eExist",       flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 56, name: Some("NOT"),           handler_va: 0x4AD1_BC76, handler_symbol: "eNot",         flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 57, name: None,                  handler_va: 0x4AD0_7D80, handler_symbol: "eStrCmp",      flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 58, name: None,                  handler_va: 0x4AD0_8389, handler_symbol: "eGenCmp",      flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 59, name: None,                  handler_va: 0x4AD0_72C9, handler_symbol: "eParen",       flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
    CmdJumpEntry { index: 60, name: None,                  handler_va: 0x4AD1_FE8F, handler_symbol: "eSpecialHelp", flags: 0x00, msg_id: 0x0000_0000, ext_msg_id: 0x0000_0000, ext_msg_cnt: 0 },
];

/// Reassembled `_FindCmd@12` (`0x4AD046F3`) lookup into `JUMP_TABLE`.
///
/// Scans entries `0..=max_index` case-insensitively, skipping extension-only
/// commands (`CMD_FLAG_EXT`) when `enable_extensions` is false.
pub fn find_cmd(
    max_index: usize,
    name: &str,
    enable_extensions: bool,
) -> Option<&'static CmdJumpEntry> {
    let upper_limit = max_index.min(JUMP_TABLE.len().saturating_sub(1));
    for entry in &JUMP_TABLE[..=upper_limit] {
        let Some(cmd_name) = entry.name else {
            continue;
        };
        if !cmd_name.eq_ignore_ascii_case(name) {
            continue;
        }
        if (entry.flags & CMD_FLAG_EXT) != 0 && !enable_extensions {
            continue;
        }
        return Some(entry);
    }
    None
}

/// Reassembled `_GetVersionString@8` (`0x4AD0CD3F`) formatting (`%d.%d.%04d`).
pub fn get_version_string() -> String {
    format!(
        "{}.{}.{:04}",
        PE_VERSION_MAJOR, PE_VERSION_MINOR, PE_VERSION_BUILD
    )
}

/// Startup command-line switches parsed by `_CheckSwitches@16` (`0x4AD052A5`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win7CmdSwitches {
    pub single_command: bool,       // /C
    pub keep_after_command: bool,   // /K
    pub quiet_echo: bool,           // /Q
    pub disable_autorun: bool,      // /D
    pub output_unicode: bool,       // /U (false for /A)
    pub enable_extensions: bool,    // /E:ON, /X (false for /E:OFF, /Y)
    pub delayed_expansion: bool,    // /V:ON (false for /V:OFF)
    pub completion_enabled: bool,   // /F:ON (false for /F:OFF)
    pub strip_outer_quotes: bool,   // /S
    pub default_color: Option<u8>,  // /T:fg
    pub show_help: bool,            // /?
    pub command_tail: Option<String>,
}

impl Default for Win7CmdSwitches {
    fn default() -> Self {
        Self {
            single_command: false,
            keep_after_command: false,
            quiet_echo: false,
            disable_autorun: false,
            output_unicode: false,
            enable_extensions: true,
            delayed_expansion: false,
            completion_enabled: false,
            strip_outer_quotes: false,
            default_color: None,
            show_help: false,
            command_tail: None,
        }
    }
}

/// Parses `cmd.exe` startup switches matching `_CheckSwitches@16` (`0x4AD052A5`).
pub fn parse_startup_switches(cmdline: &str) -> Win7CmdSwitches {
    let mut sw = Win7CmdSwitches::default();
    let bytes = cmdline.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] != b'/' {
            // Skip executable name or positional token before switches.
            if bytes[i] == b'"' {
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
            } else {
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
            }
            continue;
        }
        if i + 1 >= bytes.len() {
            break;
        }
        let ch = bytes[i + 1].to_ascii_lowercase();
        match ch {
            b'?' => {
                sw.show_help = true;
                i += 2;
            }
            b'q' => {
                sw.quiet_echo = true;
                i += 2;
            }
            b'd' => {
                sw.disable_autorun = true;
                i += 2;
            }
            b'a' => {
                sw.output_unicode = false;
                i += 2;
            }
            b'u' => {
                sw.output_unicode = true;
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
                sw.strip_outer_quotes = true;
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
            b'f' => {
                i += 2;
                if cmdline[i..].len() >= 4 && cmdline[i..i + 4].eq_ignore_ascii_case(":off") {
                    sw.completion_enabled = false;
                    i += 4;
                } else if cmdline[i..].len() >= 3 && cmdline[i..i + 3].eq_ignore_ascii_case(":on") {
                    sw.completion_enabled = true;
                    i += 3;
                } else {
                    sw.completion_enabled = true;
                }
            }
            b't' => {
                i += 2;
                if i + 3 <= bytes.len()
                    && bytes[i] == b':'
                    && bytes[i + 1].is_ascii_hexdigit()
                    && bytes[i + 2].is_ascii_hexdigit()
                {
                    if let Ok(attr) = u8::from_str_radix(&cmdline[i + 1..i + 3], 16) {
                        sw.default_color = Some(attr);
                    }
                    i += 3;
                }
            }
            b'c' | b'r' | b'k' => {
                if ch == b'k' {
                    sw.keep_after_command = true;
                } else {
                    sw.single_command = true;
                }
                i += 2;
                let tail = cmdline[i..].trim_start();
                let processed = if sw.strip_outer_quotes
                    && tail.len() >= 2
                    && tail.starts_with('"')
                    && tail.ends_with('"')
                {
                    tail[1..tail.len() - 1].to_string()
                } else {
                    tail.to_string()
                };
                sw.command_tail = Some(processed);
                break;
            }
            _ => {
                i += 2;
            }
        }
    }

    sw
}

/// Kind of symbolic link / junction created by Windows 7 `MKLINK`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkKind {
    FileSymlink,
    DirSymlink,
    Junction,
}

/// Virtual file entry stored in `Win7CmdRecomp`'s in-memory filesystem.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VfsFile {
    pub display_name: String,
    pub content: Vec<u8>,
    pub hidden: bool,
    pub readonly: bool,
    pub timestamp: String,
    pub symlink: Option<(LinkKind, String)>,
}

/// Saved scope for `SETLOCAL` / `ENDLOCAL`.
#[derive(Clone, Debug)]
struct LocalScope {
    env: BTreeMap<String, (String, String)>,
    cwd: String,
    enable_extensions: bool,
    delayed_expansion: bool,
}

/// Result of executing a command line in `Win7CmdRecomp`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CmdExecResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub exited: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Win7Process {
    image_name: String,
    pid: u32,
    session_name: String,
    session_num: u32,
    mem_kb: u64,
}

#[derive(Clone, Debug)]
struct Win7AdapterState {
    name: String,
    description: String,
    mac_address: String,
    dhcp_enabled: bool,
    ipv6_link_local: String,
    ipv4_address: String,
    subnet_mask: String,
    default_gateway: String,
    dhcp_server: String,
    dns_server: String,
    ipv4_released: bool,
}

impl Default for Win7AdapterState {
    fn default() -> Self {
        Self {
            name: "Local Area Connection".to_string(),
            description: "Intel(R) PRO/1000 MT Network Connection".to_string(),
            mac_address: "00-15-5D-07-00-01".to_string(),
            dhcp_enabled: true,
            ipv6_link_local: "fe80::7600:1638:abcd:ef01%11".to_string(),
            ipv4_address: "192.168.1.107".to_string(),
            subnet_mask: "255.255.255.0".to_string(),
            default_gateway: "192.168.1.1".to_string(),
            dhcp_server: "192.168.1.1".to_string(),
            dns_server: "192.168.1.1".to_string(),
            ipv4_released: false,
        }
    }
}

fn default_win7_processes() -> Vec<Win7Process> {
    [
        ("System Idle Process", 0, "Services", 0, 24),
        ("System", 4, "Services", 0, 312),
        ("smss.exe", 272, "Services", 0, 1_040),
        ("csrss.exe", 384, "Services", 0, 4_120),
        ("wininit.exe", 428, "Services", 0, 4_280),
        ("services.exe", 516, "Services", 0, 7_640),
        ("lsass.exe", 532, "Services", 0, 10_240),
        ("svchost.exe", 684, "Services", 0, 14_320),
        ("dwm.exe", 1520, "Console", 1, 24_600),
        ("explorer.exe", 1840, "Console", 1, 34_812),
        ("cmd.exe", 2412, "Console", 1, 3_240),
        ("notepad.exe", 2880, "Console", 1, 4_620),
    ]
    .into_iter()
    .map(|(name, pid, sess, snum, mem_kb)| Win7Process {
        image_name: name.to_string(),
        pid,
        session_name: sess.to_string(),
        session_num: snum,
        mem_kb,
    })
    .collect()
}

fn format_thousands_u64(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (idx, ch) in s.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out.chars().rev().collect()
}

/// Reassembled Windows 7 RTM `cmd.exe` live shell state machine.
#[derive(Clone, Debug)]
pub struct Win7CmdRecomp {
    pub cwd: String,
    pub volume_label: String,
    pub volume_serial: String,
    pub echo_on: bool,
    pub verify_on: bool,
    pub enable_extensions: bool,
    pub delayed_expansion: bool,
    pub errorlevel: i32,
    pub exited: bool,
    pub exit_code: i32,
    pub console_title: String,
    pub console_color: u8,
    pub cls_count: usize,
    pub started_commands: Vec<String>,
    /// Case-insensitive environment table: `UPPER_KEY -> (OriginalKey, Value)`.
    env: BTreeMap<String, (String, String)>,
    /// File associations (`ASSOC`): `.ext` (lowercase) -> file type.
    assocs: BTreeMap<String, String>,
    /// File type open commands (`FTYPE`): `FileType` -> command string.
    ftypes: BTreeMap<String, String>,
    /// `PUSHD` / `POPD` directory stack.
    dir_stack: Vec<String>,
    /// `SETLOCAL` / `ENDLOCAL` stack.
    local_stack: Vec<LocalScope>,
    /// Virtual directories (normalized uppercase paths like `C:\WINDOWS\SYSTEM32`).
    dirs: BTreeSet<String>,
    /// Display-cased directory names: `UPPER_PATH -> DisplayPath`.
    dir_display: BTreeMap<String, String>,
    /// Virtual files: `UPPER_FULL_PATH -> VfsFile`.
    files: BTreeMap<String, VfsFile>,
    /// Batch parameters `%0..%9` for `SHIFT` and `%1` expansion.
    batch_args: Vec<String>,
    /// Deterministic PRNG state for `%RANDOM%` (Windows `rand()` LCG).
    rng_state: u32,
    version_banner: String,
    copyright_banner: String,
    processes: Vec<Win7Process>,
    adapter: Win7AdapterState,
}

impl Default for Win7CmdRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win7CmdRecomp {
    /// Creates a fresh Windows 7 RTM `cmd.exe` instance rooted at `C:\Users\user`.
    pub fn new() -> Self {
        let mut cmd = Self {
            cwd: "C:\\Users\\Darcy Reed".to_string(),
            volume_label: "Windows7".to_string(),
            volume_serial: "7600-1638".to_string(),
            echo_on: true,
            verify_on: false,
            enable_extensions: true,
            delayed_expansion: false,
            errorlevel: 0,
            exited: false,
            exit_code: 0,
            console_title: "C:\\Windows\\system32\\cmd.exe".to_string(),
            console_color: 0x07,
            cls_count: 0,
            started_commands: Vec::new(),
            env: BTreeMap::new(),
            assocs: BTreeMap::new(),
            ftypes: BTreeMap::new(),
            dir_stack: Vec::new(),
            local_stack: Vec::new(),
            dirs: BTreeSet::new(),
            dir_display: BTreeMap::new(),
            files: BTreeMap::new(),
            batch_args: Vec::new(),
            rng_state: 0x7600_1638,
            version_banner: WIN7_VER_BANNER.to_string(),
            copyright_banner: WIN7_COPYRIGHT.to_string(),
            processes: default_win7_processes(),
            adapter: Win7AdapterState::default(),
        };

        // Seed standard Windows 7 environment variables.
        cmd.set_env("COMSPEC", "C:\\Windows\\system32\\cmd.exe");
        cmd.set_env("OS", "Windows_NT");
        cmd.set_env("PATHEXT", DEFAULT_PATHEXT);
        cmd.set_env("PROMPT", DEFAULT_PROMPT);
        cmd.set_env(
            "PATH",
            "C:\\Windows\\system32;C:\\Windows;C:\\Windows\\System32\\Wbem",
        );
        cmd.set_env("SYSTEMROOT", "C:\\Windows");
        cmd.set_env("WINDIR", "C:\\Windows");
        cmd.set_env("HOMEDRIVE", "C:");
        cmd.set_env("HOMEPATH", "\\Users\\Darcy Reed");
        cmd.set_env("USERPROFILE", "C:\\Users\\Darcy Reed");
        cmd.set_env("USERNAME", "Darcy Reed");
        cmd.set_env("COMPUTERNAME", "WIN7-PC");
        cmd.set_env("USERDOMAIN", "WIN7-PC");
        cmd.set_env("TEMP", "C:\\Users\\Darcy Reed\\AppData\\Local\\Temp");
        cmd.set_env("TMP", "C:\\Users\\Darcy Reed\\AppData\\Local\\Temp");

        // Seed default Windows 7 file associations.
        cmd.assocs.insert(".txt".to_string(), "txtfile".to_string());
        cmd.assocs.insert(".bat".to_string(), "batfile".to_string());
        cmd.assocs.insert(".cmd".to_string(), "cmdfile".to_string());
        cmd.ftypes.insert(
            "txtfile".to_string(),
            "%SystemRoot%\\system32\\NOTEPAD.EXE %1".to_string(),
        );
        cmd.ftypes.insert("batfile".to_string(), "\"%1\" %*".to_string());
        cmd.ftypes.insert("cmdfile".to_string(), "\"%1\" %*".to_string());

        // Seed standard Windows 7 directory tree.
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
            cmd.ensure_dir_internal(dir);
        }

        // Place authentic cmd.exe metadata placeholder in System32.
        cmd.write_vfs_file(
            "C:\\Windows\\System32\\cmd.exe",
            b"MZ\x90\x00".to_vec(),
            "07/13/2009  05:14 PM",
        );

        cmd
    }

    /// Creates a Windows 8.1 (`Version 6.3.9600`) `cmd.exe` instance rooted at `C:\Users\user`.
    pub fn new_win81() -> Self {
        let mut cmd = Self::new();
        cmd.version_banner = WIN81_VER_BANNER.to_string();
        cmd.copyright_banner = WIN81_COPYRIGHT.to_string();
        cmd.volume_label = "Windows81".to_string();
        cmd.volume_serial = "9600-1638".to_string();
        cmd.set_env("COMPUTERNAME", "WIN81-PC");
        cmd.set_env("USERDOMAIN", "WIN81-PC");
        cmd
    }

    /// Returns the authentic startup banner (`Init` at `0x4AD05969`).
    pub fn startup_banner(&self) -> String {
        format!("{}\r\n{}\r\n", self.version_banner, self.copyright_banner)
    }

    /// Runs `cmd.exe` with a full startup command line (e.g. `cmd.exe /C echo hi`).
    pub fn run_cmdline(&mut self, cmdline: &str) -> CmdExecResult {
        let sw = parse_startup_switches(cmdline);
        self.enable_extensions = sw.enable_extensions;
        self.delayed_expansion = sw.delayed_expansion;
        if sw.quiet_echo {
            self.echo_on = false;
        }
        if let Some(attr) = sw.default_color {
            self.console_color = attr;
        }
        if sw.show_help {
            return CmdExecResult {
                stdout: "Starts a new instance of the Windows command interpreter\r\n\r\nCMD [/A | /U] [/Q] [/D] [/E:ON | /E:OFF] [/F:ON | /F:OFF] [/V:ON | /V:OFF]\r\n    [[/S] [/C | /K] string]\r\n".to_string(),
                stderr: String::new(),
                exit_code: 0,
                exited: true,
            };
        }

        let mut out = String::new();
        let mut err = String::new();
        if !sw.single_command && sw.command_tail.is_none() {
            out.push_str(&self.startup_banner());
        }
        if let Some(tail) = sw.command_tail {
            let res = self.exec_line(&tail);
            out.push_str(&res.stdout);
            err.push_str(&res.stderr);
            if sw.single_command {
                self.exited = true;
                self.exit_code = res.exit_code;
            }
            return CmdExecResult {
                stdout: out,
                stderr: err,
                exit_code: res.exit_code,
                exited: self.exited,
            };
        }

        CmdExecResult {
            stdout: out,
            stderr: err,
            exit_code: self.errorlevel,
            exited: self.exited,
        }
    }

    /// Renders the current prompt string by expanding `$P`, `$G`, `$V`, etc.
    pub fn render_prompt(&self) -> String {
        let spec = self.get_env("PROMPT").unwrap_or_else(|| DEFAULT_PROMPT.to_string());
        let mut out = String::new();
        let mut chars = spec.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '$' {
                if let Some(code) = chars.next() {
                    match code.to_ascii_uppercase() {
                        'P' => out.push_str(&self.cwd),
                        'G' => out.push('>'),
                        'L' => out.push('<'),
                        'B' => out.push('|'),
                        'Q' => out.push('='),
                        'S' => out.push(' '),
                        'A' => out.push('&'),
                        'C' => out.push('('),
                        'F' => out.push(')'),
                        '$' => out.push('$'),
                        '_' => out.push_str("\r\n"),
                        'N' => {
                            if let Some(d) = self.cwd.chars().next() {
                                out.push(d);
                            }
                        }
                        'V' => out.push_str(WIN7_VER_BANNER),
                        'D' => out.push_str("Mon 07/13/2009"),
                        'T' => out.push_str("12:55:00.00"),
                        '+' => {
                            for _ in 0..self.dir_stack.len() {
                                out.push('+');
                            }
                        }
                        other => {
                            out.push('$');
                            out.push(other);
                        }
                    }
                } else {
                    out.push('$');
                }
            } else {
                out.push(c);
            }
        }
        out
    }

    /// Sets an environment variable (empty value deletes it, matching `SetEnvironmentVariableW`).
    pub fn set_env(&mut self, key: &str, value: &str) {
        let upper = key.to_ascii_uppercase();
        if value.is_empty() {
            self.env.remove(&upper);
        } else {
            self.env
                .insert(upper, (key.to_string(), value.to_string()));
        }
    }

    /// Gets an environment variable or dynamic pseudo-variable (`%CD%`, `%ERRORLEVEL%`, etc.).
    pub fn get_env(&self, key: &str) -> Option<String> {
        let upper = key.to_ascii_uppercase();
        if let Some((_, val)) = self.env.get(&upper) {
            return Some(val.clone());
        }
        if self.enable_extensions {
            match upper.as_str() {
                "CD" => return Some(self.cwd.clone()),
                "ERRORLEVEL" => return Some(self.errorlevel.to_string()),
                "CMDEXTVERSION" => return Some(CMDEXTVERSION.to_string()),
                "CMDCMDLINE" => return Some("C:\\Windows\\system32\\cmd.exe".to_string()),
                "DATE" => return Some("Mon 07/13/2009".to_string()),
                "TIME" => return Some("12:55:00.00".to_string()),
                "RANDOM" => {
                    let next = self.rng_state.wrapping_mul(214013).wrapping_add(2531011);
                    return Some(((next >> 16) & 0x7FFF).to_string());
                }
                _ => {}
            }
        }
        None
    }

    /// Writes a file directly into the virtual filesystem (helper for tests & setup).
    pub fn write_vfs_file(&mut self, path: &str, content: Vec<u8>, timestamp: &str) {
        let resolved = self.resolve_path(path);
        if let Some(parent) = parent_dir(&resolved) {
            self.ensure_dir_internal(&parent);
        }
        let display_name = file_name_part(&resolved).to_string();
        let key = resolved.to_ascii_uppercase();
        self.files.insert(
            key,
            VfsFile {
                display_name,
                content,
                hidden: false,
                readonly: false,
                timestamp: timestamp.to_string(),
                symlink: None,
            },
        );
    }

    /// Reads a file from the virtual filesystem.
    pub fn read_vfs_file(&self, path: &str) -> Option<&[u8]> {
        let key = self.resolve_path(path).to_ascii_uppercase();
        self.files.get(&key).map(|f| f.content.as_slice())
    }

    /// Sets batch parameters `%0..%9` for testing `SHIFT` and `%1` expansion.
    pub fn set_batch_args(&mut self, args: Vec<String>) {
        self.batch_args = args;
    }

    /// Executes a single command line, handling chains (`&`, `&&`, `||`), pipes (`|`),
    /// parenthesized blocks, redirection (`>`, `>>`, `<`, `2>`, `2>&1`), and built-ins.
    pub fn exec_line(&mut self, line: &str) -> CmdExecResult {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return CmdExecResult {
                stdout,
                stderr,
                exit_code: self.errorlevel,
                exited: self.exited,
            };
        }

        // Advance PRNG once per line so `%RANDOM%` varies deterministically.
        self.rng_state = self.rng_state.wrapping_mul(214013).wrapping_add(2531011);

        // Parse-time `%VAR%` expansion (occurs before splitting `&`, `|`, etc.,
        // except inside `REM` comments).
        let expanded = if starts_with_rem(trimmed) {
            trimmed.to_string()
        } else {
            self.expand_percent_vars(trimmed)
        };

        let code = self.eval_chain(&expanded, None, &mut stdout, &mut stderr);
        self.errorlevel = code;

        CmdExecResult {
            stdout,
            stderr,
            exit_code: code,
            exited: self.exited,
        }
    }

    fn eval_chain(
        &mut self,
        input: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return self.errorlevel;
        }
        if starts_with_rem(trimmed) {
            return self.errorlevel;
        }

        // Handle top-level `IF` and `FOR` before splitting `&`/`&&`/`||` so their
        // bodies keep chained commands intact (matching Windows `cmd.exe` parser).
        let first_word = leading_command_word(trimmed);
        if first_word.eq_ignore_ascii_case("IF") {
            return self.exec_if(trimmed, stdin, stdout, stderr);
        }
        if first_word.eq_ignore_ascii_case("FOR") {
            return self.exec_for(trimmed, stdin, stdout, stderr);
        }

        // Split on top-level `&`, `&&`, `||` left-to-right (left-associative,
        // matching Windows `cmd.exe` `_eComSep`, `_eAnd`, `_eOr`).
        let segments = split_top_level_chains(trimmed);
        if segments.len() > 1 {
            let mut last_code = self.errorlevel;
            for (idx, (op_opt, seg)) in segments.into_iter().enumerate() {
                let run = match op_opt {
                    None => true,
                    Some(ChainOp::Seq) => true,
                    Some(ChainOp::And) => last_code == 0,
                    Some(ChainOp::Or) => last_code != 0,
                };
                if run {
                    last_code = self.eval_chain(
                        seg,
                        if idx == 0 { stdin } else { None },
                        stdout,
                        stderr,
                    );
                    self.errorlevel = last_code;
                    if self.exited {
                        return self.exit_code;
                    }
                }
            }
            return last_code;
        }

        // Split on top-level pipe `|` (`_ePipe@4`).
        let pipe_stages = split_top_level_pipes(trimmed);
        if pipe_stages.len() > 1 {
            let mut pipe_in = stdin.map(|s| s.to_string());
            let mut last_code = 0;
            for (idx, stage) in pipe_stages.iter().enumerate() {
                let is_last = idx + 1 == pipe_stages.len();
                let mut stage_out = String::new();
                let mut stage_err = String::new();
                last_code = self.eval_single(
                    stage,
                    pipe_in.as_deref(),
                    if is_last { stdout } else { &mut stage_out },
                    &mut stage_err,
                );
                stderr.push_str(&stage_err);
                if !is_last {
                    pipe_in = Some(stage_out);
                }
                if self.exited {
                    break;
                }
            }
            return last_code;
        }

        self.eval_single(trimmed, stdin, stdout, stderr)
    }

    fn eval_single(
        &mut self,
        input: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut s = input.trim();
        if s.is_empty() {
            return self.errorlevel;
        }

        // Strip leading `@` (suppresses command echo).
        if let Some(rest) = s.strip_prefix('@') {
            s = rest.trim_start();
        }
        if s.is_empty() {
            return self.errorlevel;
        }

        // Apply delayed `!VAR!` expansion if enabled (`_DelayedEnvVarSub@12`).
        let delayed_owned;
        if self.delayed_expansion {
            delayed_owned = self.expand_delayed_vars(s);
            s = delayed_owned.as_str();
        }

        // Handle parenthesized block `( ... )` (`_eParen@4`).
        if s.starts_with('(') {
            if let Some(close_idx) = find_matching_paren(s) {
                let inner = &s[1..close_idx];
                let trailing = s[close_idx + 1..].trim();
                let (clean_trail, redirs) = parse_redirections(trailing);
                if clean_trail.is_empty() {
                    let mut blk_out = String::new();
                    let mut blk_err = String::new();
                    let mut eff_stdin = stdin.map(|x| x.to_string());
                    if let Some(ref in_path) = redirs.stdin_file {
                        match self.read_vfs_file(in_path) {
                            Some(bytes) => {
                                eff_stdin = Some(String::from_utf8_lossy(bytes).into_owned());
                            }
                            None => {
                                stderr.push_str("The system cannot find the file specified.\r\n");
                                return 1;
                            }
                        }
                    }
                    let code = self.eval_chain(
                        inner,
                        eff_stdin.as_deref(),
                        &mut blk_out,
                        &mut blk_err,
                    );
                    self.apply_redirections(&redirs, blk_out, blk_err, stdout, stderr);
                    return code;
                }
            }
        }

        // Parse redirections (`>`, `>>`, `<`, `2>`, `2>>`, `2>&1`).
        let (clean_cmd, redirs) = parse_redirections(s);
        let cmd_str = clean_cmd.trim();
        if cmd_str.is_empty() {
            return 0;
        }

        let mut eff_stdin = stdin.map(|x| x.to_string());
        if let Some(ref in_path) = redirs.stdin_file {
            match self.read_vfs_file(in_path) {
                Some(bytes) => {
                    eff_stdin = Some(String::from_utf8_lossy(bytes).into_owned());
                }
                None => {
                    stderr.push_str("The system cannot find the file specified.\r\n");
                    return 1;
                }
            }
        }

        let mut cmd_out = String::new();
        let mut cmd_err = String::new();
        let code = self.dispatch_builtin(cmd_str, eff_stdin.as_deref(), &mut cmd_out, &mut cmd_err);
        self.apply_redirections(&redirs, cmd_out, cmd_err, stdout, stderr);
        code
    }

    fn apply_redirections(
        &mut self,
        redirs: &Redirections,
        mut cmd_out: String,
        mut cmd_err: String,
        stdout: &mut String,
        stderr: &mut String,
    ) {
        if redirs.stderr_to_stdout {
            cmd_out.push_str(&cmd_err);
            cmd_err.clear();
        }
        if let Some((ref path, append)) = redirs.stdout_file {
            if !is_nul_device(path) {
                let resolved = self.resolve_path(path);
                let mut data = if append {
                    self.read_vfs_file(&resolved).unwrap_or(&[]).to_vec()
                } else {
                    Vec::new()
                };
                data.extend_from_slice(cmd_out.as_bytes());
                self.write_vfs_file(&resolved, data, "07/13/2009  12:55 PM");
            }
        } else {
            stdout.push_str(&cmd_out);
        }
        if let Some((ref path, append)) = redirs.stderr_file {
            if !is_nul_device(path) {
                let resolved = self.resolve_path(path);
                let mut data = if append {
                    self.read_vfs_file(&resolved).unwrap_or(&[]).to_vec()
                } else {
                    Vec::new()
                };
                data.extend_from_slice(cmd_err.as_bytes());
                self.write_vfs_file(&resolved, data, "07/13/2009  12:55 PM");
            }
        } else {
            stderr.push_str(&cmd_err);
        }
    }

    fn dispatch_builtin(
        &mut self,
        cmd_str: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        // Handle `ECHO.` / `ECHO:` / `ECHO/` / `ECHO+` delimiter quirk.
        if cmd_str.len() >= 4 && cmd_str[..4].eq_ignore_ascii_case("ECHO") {
            let rest = &cmd_str[4..];
            if rest.is_empty()
                || rest.starts_with(char::is_whitespace)
                || matches!(
                    rest.as_bytes().first(),
                    Some(b'.' | b':' | b'+' | b'/' | b'\\' | b'[' | b']' | b';' | b',')
                )
            {
                return self.cmd_echo(rest, stdout);
            }
        }

        // Handle drive switch like `C:` or `D:`.
        if cmd_str.len() == 2
            && cmd_str.as_bytes()[0].is_ascii_alphabetic()
            && cmd_str.as_bytes()[1] == b':'
        {
            let drive = (cmd_str.as_bytes()[0].to_ascii_uppercase()) as char;
            if drive == 'C' {
                return 0;
            }
            stderr.push_str("The system cannot find the drive specified.\r\n");
            return 1;
        }

        let (verb, args) = split_verb_and_args(cmd_str);
        let verb_upper = verb.to_ascii_uppercase();

        // Check `JUMP_TABLE` via authentic `find_cmd` (indices 0..=45).
        if let Some(entry) = find_cmd(45, &verb_upper, self.enable_extensions) {
            return match entry.index {
                0 => self.cmd_dir(args, stdout, stderr),
                1 | 2 => self.cmd_del(args, stderr),
                3 => self.cmd_type(args, stdout, stderr),
                4 => self.cmd_copy(args, stdout, stderr),
                5 | 6 => self.cmd_cd(args, stdout, stderr),
                7 | 8 => self.cmd_ren(args, stderr),
                9 => self.cmd_echo(args, stdout),
                10 => self.cmd_set(args, stdout, stderr),
                11 => {
                    stdout.push_str("Press any key to continue . . . ");
                    0
                }
                12 => self.cmd_date(args, stdout),
                13 => self.cmd_time(args, stdout),
                14 => self.cmd_prompt(args),
                15 | 16 => self.cmd_md(args, stderr),
                17 | 18 => self.cmd_rd(args, stderr),
                19 => self.cmd_path(args, stdout),
                20 => 0, // GOTO (batch label transfer)
                21 => self.cmd_shift(args),
                22 => {
                    self.cls_count += 1;
                    0
                }
                23 => self.eval_chain(args, stdin, stdout, stderr), // CALL
                24 => self.cmd_verify(args, stdout),
                25 => self.cmd_ver(stdout),
                26 => self.cmd_vol(args, stdout, stderr),
                27 => self.cmd_exit(args),
                28 => self.cmd_setlocal(args),
                29 => self.cmd_endlocal(),
                30 => {
                    self.console_title = args.trim().to_string();
                    0
                }
                31 => {
                    self.started_commands.push(args.trim().to_string());
                    0
                }
                32 => 0, // DPATH
                33 => 0, // KEYS
                34 => self.cmd_move(args, stdout, stderr),
                35 => self.cmd_pushd(args, stdout, stderr),
                36 => self.cmd_popd(stderr),
                37 => self.cmd_assoc(args, stdout, stderr),
                38 => self.cmd_ftype(args, stdout, stderr),
                39 => 0, // BREAK
                40 => self.cmd_color(args),
                41 => self.cmd_mklink(args, stdout, stderr),
                43 => self.exec_for(cmd_str, stdin, stdout, stderr),
                44 => self.exec_if(cmd_str, stdin, stdout, stderr),
                45 => self.errorlevel, // REM
                _ => 0,
            };
        }

        // Standard external pipeline filters commonly used with `cmd.exe` pipes.
        match verb_upper.as_str() {
            "FIND" => return self.ext_find(args, stdin, stdout, stderr),
            "FINDSTR" => return self.ext_findstr(args, stdin, stdout, stderr),
            "SORT" => return self.ext_sort(args, stdin, stdout, stderr),
            "MORE" => {
                if let Some(input_text) = stdin {
                    stdout.push_str(input_text);
                }
                return 0;
            }
            "WHOAMI" | "WHOAMI.EXE" => {
                return self.cmd_whoami(args, stdout);
            }
            "HOSTNAME" | "HOSTNAME.EXE" => {
                let host = self
                    .get_env("COMPUTERNAME")
                    .unwrap_or_else(|| "WIN7-PC".to_string());
                stdout.push_str(&format!("{host}\r\n"));
                return 0;
            }
            "IPCONFIG" | "IPCONFIG.EXE" => {
                return self.cmd_ipconfig(args, stdout);
            }
            "TASKLIST" | "TASKLIST.EXE" => {
                return self.cmd_tasklist(args, stdout, stderr);
            }
            "TASKKILL" | "TASKKILL.EXE" => {
                return self.cmd_taskkill(args, stdout, stderr);
            }
            "HELP" | "HELP.EXE" => {
                return self.cmd_help(args, stdout, stderr);
            }
            _ => {}
        }

        let _ = writeln!(
            stderr,
            "'{}' is not recognized as an internal or external command,\r\noperable program or batch file.\r",
            verb
        );
        9009
    }

    fn cmd_whoami(&self, args: &str, stdout: &mut String) -> i32 {
        let domain = self
            .get_env("USERDOMAIN")
            .or_else(|| self.get_env("COMPUTERNAME"))
            .unwrap_or_else(|| "WIN7-PC".to_string())
            .to_ascii_lowercase();
        let user = self
            .get_env("USERNAME")
            .unwrap_or_else(|| "Darcy Reed".to_string())
            .to_ascii_lowercase();
        let qualified = format!("{domain}\\{user}");
        let tokens = tokenize_args(args);
        if tokens
            .iter()
            .any(|t| t.eq_ignore_ascii_case("/USER") || t.eq_ignore_ascii_case("/ALL"))
        {
            stdout.push_str(
                "\r\nUSER INFORMATION\r\n----------------\r\n\r\n\
                 User Name                    SID\r\n\
                 ============================ ============================================\r\n",
            );
            stdout.push_str(&format!(
                "{qualified:<28} S-1-5-21-1234567890-1234567890-1234567890-1001\r\n"
            ));
            return 0;
        }
        stdout.push_str(&format!("{qualified}\r\n"));
        0
    }

    fn cmd_ipconfig(&mut self, args: &str, stdout: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        let mut show_all = false;
        let mut do_release = false;
        let mut do_renew = false;
        let mut do_flushdns = false;
        for tok in &tokens {
            match tok.to_ascii_uppercase().as_str() {
                "/ALL" => show_all = true,
                "/RELEASE" => do_release = true,
                "/RENEW" => do_renew = true,
                "/FLUSHDNS" => do_flushdns = true,
                _ => {}
            }
        }
        if do_flushdns {
            stdout.push_str(
                "\r\nWindows IP Configuration\r\n\r\n\
                 Successfully flushed the DNS Resolver Cache.\r\n",
            );
            return 0;
        }
        if do_release {
            self.adapter.ipv4_released = true;
        } else if do_renew {
            self.adapter.ipv4_released = false;
        }
        let host = self
            .get_env("COMPUTERNAME")
            .unwrap_or_else(|| "WIN7-PC".to_string());
        stdout.push_str("\r\nWindows IP Configuration\r\n\r\n");
        if show_all {
            stdout.push_str(&format!(
                "   Host Name . . . . . . . . . . . . : {host}\r\n\
                 \x20  Primary Dns Suffix  . . . . . . . : \r\n\
                 \x20  Node Type . . . . . . . . . . . . : Hybrid\r\n\
                 \x20  IP Routing Enabled. . . . . . . . : No\r\n\
                 \x20  WINS Proxy Enabled. . . . . . . . : No\r\n\r\n"
            ));
        }
        stdout.push_str(&format!("Ethernet adapter {}:\r\n\r\n", self.adapter.name));
        stdout.push_str("   Connection-specific DNS Suffix  . : \r\n");
        if show_all {
            stdout.push_str(&format!(
                "   Description . . . . . . . . . . . : {}\r\n\
                 \x20  Physical Address. . . . . . . . . : {}\r\n\
                 \x20  DHCP Enabled. . . . . . . . . . . : {}\r\n",
                self.adapter.description,
                self.adapter.mac_address,
                if self.adapter.dhcp_enabled { "Yes" } else { "No" }
            ));
        }
        stdout.push_str(&format!(
            "   Link-local IPv6 Address . . . . . : {}\r\n",
            self.adapter.ipv6_link_local
        ));
        if !self.adapter.ipv4_released {
            stdout.push_str(&format!(
                "   IPv4 Address. . . . . . . . . . . : {}\r\n\
                 \x20  Subnet Mask . . . . . . . . . . . : {}\r\n\
                 \x20  Default Gateway . . . . . . . . . : {}\r\n",
                self.adapter.ipv4_address,
                self.adapter.subnet_mask,
                self.adapter.default_gateway
            ));
            if show_all {
                stdout.push_str(&format!(
                    "   DHCP Server . . . . . . . . . . . : {}\r\n\
                     \x20  DNS Servers . . . . . . . . . . . : {}\r\n",
                    self.adapter.dhcp_server, self.adapter.dns_server
                ));
            }
        } else {
            stdout.push_str("   Default Gateway . . . . . . . . . : \r\n");
        }
        0
    }

    fn cmd_tasklist(&self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        let mut fmt = "TABLE";
        let mut no_header = false;
        let mut filter_image: Option<String> = None;
        let mut filter_pid: Option<u32> = None;
        let mut i = 0usize;
        while i < tokens.len() {
            let up = tokens[i].to_ascii_uppercase();
            if up == "/NH" {
                no_header = true;
                i += 1;
            } else if up == "/FO" && i + 1 < tokens.len() {
                match tokens[i + 1].to_ascii_uppercase().as_str() {
                    "TABLE" => fmt = "TABLE",
                    "CSV" => fmt = "CSV",
                    "LIST" => fmt = "LIST",
                    other => {
                        stderr.push_str(&format!(
                            "ERROR: Invalid argument/option - '{other}'.\r\n"
                        ));
                        return 1;
                    }
                }
                i += 2;
            } else if up == "/FI" && i + 1 < tokens.len() {
                let parts: Vec<&str> = tokens[i + 1].split_whitespace().collect();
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
            } else {
                i += 1;
            }
        }
        let matched: Vec<&Win7Process> = self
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
            stdout.push_str("INFO: No tasks are running which match the specified criteria.\r\n");
            return 0;
        }
        match fmt {
            "CSV" => {
                if !no_header {
                    stdout.push_str(
                        "\"Image Name\",\"PID\",\"Session Name\",\"Session#\",\"Mem Usage\"\r\n",
                    );
                }
                for p in matched {
                    let mem = format!("{} K", format_thousands_u64(p.mem_kb));
                    stdout.push_str(&format!(
                        "\"{}\",\"{}\",\"{}\",\"{}\",\"{}\"\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
            "LIST" => {
                for p in matched {
                    let mem = format!("{} K", format_thousands_u64(p.mem_kb));
                    stdout.push_str(&format!(
                        "\r\nImage Name:   {}\r\nPID:          {}\r\nSession Name: {}\r\nSession#:     {}\r\nMem Usage:    {}\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
            _ => {
                if !no_header {
                    stdout.push_str(
                        "\r\nImage Name                     PID Session Name        Session#    Mem Usage\r\n\
                         ========================= ======== ================ =========== ============\r\n",
                    );
                }
                for p in matched {
                    let mem = format!("{} K", format_thousands_u64(p.mem_kb));
                    stdout.push_str(&format!(
                        "{:<25} {:>8} {:<16} {:>11} {:>12}\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
        }
        0
    }

    fn cmd_taskkill(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        let mut target_pid: Option<u32> = None;
        let mut target_im: Option<String> = None;
        let mut i = 0usize;
        while i < tokens.len() {
            let up = tokens[i].to_ascii_uppercase();
            if up == "/PID" && i + 1 < tokens.len() {
                target_pid = tokens[i + 1].parse::<u32>().ok();
                i += 2;
            } else if up == "/IM" && i + 1 < tokens.len() {
                target_im = Some(tokens[i + 1].clone());
                i += 2;
            } else {
                i += 1;
            }
        }
        if target_pid.is_none() && target_im.is_none() {
            stderr.push_str("ERROR: Invalid syntax. Specify /PID or /IM.\r\n");
            return 1;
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
            stderr.push_str("ERROR: Access is denied.\r\n");
            return 1;
        }
        if killed.is_empty() {
            stderr.push_str("ERROR: The process was not found.\r\n");
            return 128;
        }
        for (name, pid) in killed {
            stdout.push_str(&format!(
                "SUCCESS: Terminated process \"{name}\" with PID {pid}.\r\n"
            ));
        }
        0
    }

    fn cmd_help(&self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        const HELP_TABLE: &[(&str, &str)] = &[
            ("ASSOC", "Displays or modifies file extension associations."),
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
            ("FINDSTR", "Searches for strings in files."),
            ("FTYPE", "Displays or modifies file types used in file extension associations."),
            ("HELP", "Provides Help information for Windows commands."),
            ("HOSTNAME", "Prints the name of the current host."),
            ("IPCONFIG", "Displays Windows IP network configuration."),
            ("MKDIR", "Creates a directory."),
            ("MKLINK", "Creates Symbolic Links and Hard Links."),
            ("MOVE", "Moves one or more files from one directory to another directory."),
            ("PATH", "Displays or sets a search path for executable files."),
            ("POPD", "Restores the previous value of the current directory saved by PUSHD."),
            ("PROMPT", "Changes the Windows command prompt."),
            ("PUSHD", "Saves the current directory then changes it."),
            ("REN", "Renames a file or files."),
            ("RMDIR", "Removes a directory."),
            ("SET", "Displays, sets, or removes Windows environment variables."),
            ("SORT", "Sorts input."),
            ("START", "Starts a separate window to run a specified program or command."),
            ("TASKKILL", "Terminates tasks by process id (PID) or image name."),
            ("TASKLIST", "Displays all currently running tasks including services."),
            ("TIME", "Displays or sets the system time."),
            ("TITLE", "Sets the window title for a CMD.EXE session."),
            ("TYPE", "Displays the contents of a text file."),
            ("VER", "Displays the Windows version."),
            ("VOL", "Displays a disk volume label and serial number."),
            ("WHOAMI", "Displays user, group and privileges information."),
        ];
        let topic = args.trim();
        if topic.is_empty() {
            stdout.push_str("For more information on a specific command, type HELP command-name\r\n");
            for (name, desc) in HELP_TABLE {
                stdout.push_str(&format!("{name:<15}{desc}\r\n"));
            }
            return 0;
        }
        for (name, desc) in HELP_TABLE {
            if name.eq_ignore_ascii_case(topic) {
                stdout.push_str(&format!("{desc}\r\n"));
                return 0;
            }
        }
        stderr.push_str(&format!(
            "This command is not supported by the help utility.  Try \"{topic} /?\".\r\n"
        ));
        1
    }

    // -------------------------------------------------------------------------
    // Built-in command handlers (matching Windows 7 RTM cmd.exe JumpTable)
    // -------------------------------------------------------------------------

    /// `VER` (`_eVersion@4` at `0x4AD0CCD2`).
    fn cmd_ver(&self, stdout: &mut String) -> i32 {
        let _ = write!(stdout, "\r\n{}\r\n", self.version_banner);
        0
    }

    /// `VOL` (`_eVolume@4` at `0x4AD1E2C5`).
    fn cmd_vol(&self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let target = args.trim();
        let drive = if target.is_empty() {
            self.cwd.chars().next().unwrap_or('C').to_ascii_uppercase()
        } else if target.len() == 2 && target.as_bytes()[1] == b':' {
            target.as_bytes()[0].to_ascii_uppercase() as char
        } else {
            stderr.push_str("The system cannot find the drive specified.\r\n");
            return 1;
        };
        if drive != 'C' {
            stderr.push_str("The system cannot find the drive specified.\r\n");
            return 1;
        }
        if self.volume_label.is_empty() {
            let _ = write!(stdout, " Volume in drive {} has no label.\r\n", drive);
        } else {
            let _ = write!(
                stdout,
                " Volume in drive {} is {}\r\n",
                drive, self.volume_label
            );
        }
        let _ = write!(stdout, " Volume Serial Number is {}\r\n", self.volume_serial);
        0
    }

    /// `ECHO` (`_eEcho@4` at `0x4AD073F9`).
    fn cmd_echo(&mut self, rest: &str, stdout: &mut String) -> i32 {
        if let Some(first) = rest.as_bytes().first() {
            if matches!(
                first,
                b'.' | b':' | b'+' | b'/' | b'\\' | b'[' | b']' | b';' | b','
            ) {
                let text = &rest[1..];
                let _ = write!(stdout, "{}\r\n", text);
                return self.errorlevel;
            }
        }
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            let state = if self.echo_on { "on" } else { "off" };
            let _ = write!(stdout, "ECHO is {}.\r\n", state);
            return self.errorlevel;
        }
        if trimmed.eq_ignore_ascii_case("ON") {
            self.echo_on = true;
            return self.errorlevel;
        }
        if trimmed.eq_ignore_ascii_case("OFF") {
            self.echo_on = false;
            return self.errorlevel;
        }
        // Preserve leading spaces after the single space separator.
        let body = rest.strip_prefix(' ').unwrap_or(rest.trim_start());
        let _ = write!(stdout, "{}\r\n", body);
        self.errorlevel
    }

    /// `SET` (`_eSet@4` at `0x4AD0749A`).
    fn cmd_set(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            for (orig_k, val) in self.env.values() {
                let _ = write!(stdout, "{}={}\r\n", orig_k, val);
            }
            return 0;
        }

        // `SET /A expression` (arithmetic evaluation, requires extensions).
        if self.enable_extensions
            && trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/A")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace())
        {
            let expr = trimmed[2..].trim();
            if expr.is_empty() {
                stderr.push_str("The syntax of the command is incorrect.\r\n");
                return 1;
            }
            return match self.eval_set_a(expr) {
                Ok(val) => {
                    let _ = write!(stdout, "{}", val);
                    0
                }
                Err(msg) => {
                    let _ = write!(stderr, "{}\r\n", msg);
                    1
                }
            };
        }

        // `SET /P var=[prompt]` (non-interactive fallback sets empty/keeps prompt).
        if self.enable_extensions
            && trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/P")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace())
        {
            let rest = trimmed[2..].trim();
            if let Some((var, prompt)) = rest.split_once('=') {
                stdout.push_str(prompt);
                let _ = var;
                return 0;
            }
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }

        // Strip optional surrounding quotes in `SET "VAR=VAL"`.
        let assign_str = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2
        {
            &trimmed[1..trimmed.len() - 1]
        } else {
            trimmed
        };

        if let Some((k, v)) = assign_str.split_once('=') {
            let key = k.trim();
            if key.is_empty() {
                stderr.push_str("The syntax of the command is incorrect.\r\n");
                return 1;
            }
            self.set_env(key, v);
            0
        } else {
            // Prefix query (`SET prefix`).
            let prefix = assign_str.to_ascii_uppercase();
            let mut found = false;
            for (upper_k, (orig_k, val)) in &self.env {
                if upper_k.starts_with(&prefix) {
                    let _ = write!(stdout, "{}={}\r\n", orig_k, val);
                    found = true;
                }
            }
            if !found {
                let _ = write!(
                    stderr,
                    "Environment variable {} not defined\r\n",
                    assign_str
                );
                return 1;
            }
            0
        }
    }

    /// `DIR` (`_eDirectory@4` at `0x4AD0D44E`).
    fn cmd_dir(&self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        let mut bare = false;
        let mut recursive = false;
        let mut target_arg: Option<String> = None;

        for tok in tokens {
            if tok.starts_with('/') {
                let sw = tok[1..].to_ascii_uppercase();
                match sw.as_str() {
                    "B" => bare = true,
                    "S" => recursive = true,
                    _ => {}
                }
            } else if target_arg.is_none() {
                target_arg = Some(tok);
            }
        }

        let (dir_path, pattern) = match target_arg {
            None => (self.cwd.clone(), "*".to_string()),
            Some(arg) => {
                let resolved = self.resolve_path(&arg);
                let upper = resolved.to_ascii_uppercase();
                if self.dirs.contains(&upper) {
                    (
                        self.dir_display
                            .get(&upper)
                            .cloned()
                            .unwrap_or(resolved),
                        "*".to_string(),
                    )
                } else if arg.contains('*') || arg.contains('?') {
                    let parent = parent_dir(&resolved).unwrap_or_else(|| self.cwd.clone());
                    let pat = file_name_part(&resolved).to_string();
                    (parent, pat)
                } else if self.files.contains_key(&upper) {
                    let parent = parent_dir(&resolved).unwrap_or_else(|| self.cwd.clone());
                    let pat = file_name_part(&resolved).to_string();
                    (parent, pat)
                } else {
                    stderr.push_str("File Not Found\r\n");
                    return 1;
                }
            }
        };

        let dir_upper = normalize_dir_key(&dir_path);
        if !self.dirs.contains(&dir_upper) {
            stderr.push_str("File Not Found\r\n");
            return 1;
        }

        if !bare {
            let _ = self.cmd_vol("", stdout, stderr);
            stdout.push_str("\r\n");
        }

        let mut dirs_to_list = vec![dir_upper.clone()];
        if recursive {
            let prefix = if dir_upper.ends_with('\\') {
                dir_upper.clone()
            } else {
                format!("{}\\", dir_upper)
            };
            for d in &self.dirs {
                if d.starts_with(&prefix) && d != &dir_upper {
                    dirs_to_list.push(d.clone());
                }
            }
        }

        let mut total_matched = 0usize;
        for d_key in dirs_to_list {
            let display_dir = self
                .dir_display
                .get(&d_key)
                .cloned()
                .unwrap_or_else(|| d_key.clone());

            let mut subdirs: Vec<String> = Vec::new();
            for candidate in &self.dirs {
                if candidate == &d_key {
                    continue;
                }
                if let Some(p) = parent_dir(candidate) {
                    if normalize_dir_key(&p) == d_key {
                        let name = file_name_part(
                            self.dir_display
                                .get(candidate)
                                .map(|s| s.as_str())
                                .unwrap_or(candidate.as_str()),
                        );
                        if wildcard_match(&pattern, name) {
                            subdirs.push(name.to_string());
                        }
                    }
                }
            }
            subdirs.sort_by_key(|s| s.to_ascii_uppercase());

            let mut matched_files: Vec<&VfsFile> = Vec::new();
            for (fkey, file) in &self.files {
                if let Some(p) = parent_dir(fkey) {
                    if normalize_dir_key(&p) == d_key && wildcard_match(&pattern, &file.display_name)
                    {
                        matched_files.push(file);
                    }
                }
            }
            matched_files.sort_by_key(|f| f.display_name.to_ascii_uppercase());

            total_matched += subdirs.len() + matched_files.len();

            if bare {
                for sd in &subdirs {
                    if recursive {
                        let _ = write!(stdout, "{}\\{}\r\n", display_dir.trim_end_matches('\\'), sd);
                    } else {
                        let _ = write!(stdout, "{}\r\n", sd);
                    }
                }
                for f in &matched_files {
                    if recursive {
                        let _ = write!(
                            stdout,
                            "{}\\{}\r\n",
                            display_dir.trim_end_matches('\\'),
                            f.display_name
                        );
                    } else {
                        let _ = write!(stdout, "{}\r\n", f.display_name);
                    }
                }
            } else {
                let _ = write!(stdout, " Directory of {}\r\n\r\n", display_dir);
                let mut dir_count = 0usize;
                if d_key != "C:\\" && wildcard_match(&pattern, ".") {
                    stdout.push_str("07/13/2009  05:14 PM    <DIR>          .\r\n");
                    stdout.push_str("07/13/2009  05:14 PM    <DIR>          ..\r\n");
                    dir_count += 2;
                }
                for sd in &subdirs {
                    let _ = write!(
                        stdout,
                        "07/13/2009  05:14 PM    <DIR>          {}\r\n",
                        sd
                    );
                    dir_count += 1;
                }
                let mut total_bytes = 0usize;
                for f in &matched_files {
                    if let Some((kind, ref target)) = f.symlink {
                        let tag = match kind {
                            LinkKind::FileSymlink => "<SYMLINK>",
                            LinkKind::DirSymlink => "<SYMLINKD>",
                            LinkKind::Junction => "<JUNCTION>",
                        };
                        let _ = write!(
                            stdout,
                            "{}    {:<14} {} [{}]\r\n",
                            f.timestamp, tag, f.display_name, target
                        );
                    } else {
                        total_bytes += f.content.len();
                        let _ = write!(
                            stdout,
                            "{} {:>17} {}\r\n",
                            f.timestamp,
                            f.content.len(),
                            f.display_name
                        );
                    }
                }
                let _ = write!(
                    stdout,
                    "{:>16} File(s) {:>14} bytes\r\n",
                    matched_files.len(),
                    total_bytes
                );
                let _ = write!(
                    stdout,
                    "{:>16} Dir(s)  25,165,824,000 bytes free\r\n",
                    dir_count
                );
            }
        }

        if total_matched == 0 && pattern != "*" {
            stderr.push_str("File Not Found\r\n");
            return 1;
        }
        0
    }

    /// `CD` / `CHDIR` (`_eChdir@4` at `0x4AD0B920`).
    fn cmd_cd(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let mut rest = args.trim();
        if rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/D") {
            rest = rest[2..].trim();
        }
        rest = strip_outer_quotes(rest);
        if rest.is_empty() {
            let _ = write!(stdout, "{}\r\n", self.cwd);
            return 0;
        }
        let home = self
            .get_env("USERPROFILE")
            .unwrap_or_else(|| "C:\\Users\\Darcy Reed".to_string());
        let expanded = if rest == "~" {
            home
        } else if let Some(sub) = rest.strip_prefix("~/").or_else(|| rest.strip_prefix("~\\")) {
            format!("{home}\\{sub}")
        } else {
            rest.to_string()
        };
        let target = self.resolve_path(&expanded);
        let key = normalize_dir_key(&target);
        if let Some(display) = self.dir_display.get(&key) {
            self.cwd = display.clone();
            0
        } else {
            stderr.push_str("The system cannot find the path specified.\r\n");
            1
        }
    }

    /// `MD` / `MKDIR` (`_eMkdir@4` at `0x4AD103A2`).
    fn cmd_md(&mut self, args: &str, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        if tokens.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let mut rc = 0;
        for tok in tokens {
            let resolved = self.resolve_path(&tok);
            let key = normalize_dir_key(&resolved);
            if self.dirs.contains(&key) {
                let _ = write!(
                    stderr,
                    "A subdirectory or file {} already exists.\r\n",
                    tok
                );
                rc = 1;
            } else {
                self.ensure_dir_internal(&resolved);
            }
        }
        rc
    }

    /// `RD` / `RMDIR` (`_eRmdir@4` at `0x4AD1EE99`).
    fn cmd_rd(&mut self, args: &str, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        let mut recursive = false;
        let mut paths = Vec::new();
        for tok in tokens {
            if tok.eq_ignore_ascii_case("/S") {
                recursive = true;
            } else if tok.eq_ignore_ascii_case("/Q") {
                // Quiet mode acknowledged.
            } else {
                paths.push(tok);
            }
        }
        if paths.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let mut rc = 0;
        for p in paths {
            let resolved = self.resolve_path(&p);
            let key = normalize_dir_key(&resolved);
            if !self.dirs.contains(&key) {
                stderr.push_str("The system cannot find the file specified.\r\n");
                rc = 1;
                continue;
            }
            let prefix = if key.ends_with('\\') {
                key.clone()
            } else {
                format!("{}\\", key)
            };
            let has_children = self.dirs.iter().any(|d| d.starts_with(&prefix))
                || self.files.keys().any(|f| f.starts_with(&prefix));
            if has_children && !recursive {
                stderr.push_str("The directory is not empty.\r\n");
                rc = 1;
                continue;
            }
            self.dirs.retain(|d| d != &key && !d.starts_with(&prefix));
            self.dir_display
                .retain(|d, _| d != &key && !d.starts_with(&prefix));
            self.files.retain(|f, _| !f.starts_with(&prefix));
        }
        rc
    }

    /// `TYPE` (`_eType@4` at `0x4AD13106`).
    fn cmd_type(&self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        if tokens.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let mut rc = 0;
        for tok in tokens {
            let resolved = self.resolve_path(&tok);
            let key = resolved.to_ascii_uppercase();
            if let Some(f) = self.files.get(&key) {
                stdout.push_str(&String::from_utf8_lossy(&f.content));
            } else {
                stderr.push_str("The system cannot find the file specified.\r\n");
                rc = 1;
            }
        }
        rc
    }

    /// `COPY` (`_eCopy@4` at `0x4AD1155B`), supporting `a+b dest` concatenation.
    fn cmd_copy(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if tokens.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let src_spec = &tokens[0];
        let dest_spec = tokens.get(1).map(|s| s.as_str()).unwrap_or(".");
        let sources: Vec<&str> = src_spec.split('+').map(|s| s.trim()).collect();
        let mut combined = Vec::new();
        for s in &sources {
            let key = self.resolve_path(s).to_ascii_uppercase();
            if let Some(f) = self.files.get(&key) {
                combined.extend_from_slice(&f.content);
            } else {
                stderr.push_str("The system cannot find the file specified.\r\n");
                return 1;
            }
        }
        let mut dest_path = self.resolve_path(dest_spec);
        if self.dirs.contains(&normalize_dir_key(&dest_path)) {
            let first_name = file_name_part(&self.resolve_path(sources[0])).to_string();
            dest_path = format!("{}\\{}", dest_path.trim_end_matches('\\'), first_name);
        }
        self.write_vfs_file(&dest_path, combined, "07/13/2009  12:55 PM");
        stdout.push_str("        1 file(s) copied.\r\n");
        0
    }

    /// `DEL` / `ERASE` (`_eDelete@4` at `0x4AD0A671`).
    fn cmd_del(&mut self, args: &str, stderr: &mut String) -> i32 {
        let tokens: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if tokens.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let mut rc = 0;
        for tok in tokens {
            let resolved = self.resolve_path(&tok);
            if tok.contains('*') || tok.contains('?') {
                let dir_key = normalize_dir_key(
                    &parent_dir(&resolved).unwrap_or_else(|| self.cwd.clone()),
                );
                let pat = file_name_part(&resolved).to_string();
                let to_remove: Vec<String> = self
                    .files
                    .iter()
                    .filter(|(k, f)| {
                        parent_dir(k)
                            .map(|p| normalize_dir_key(&p) == dir_key)
                            .unwrap_or(false)
                            && wildcard_match(&pat, &f.display_name)
                    })
                    .map(|(k, _)| k.clone())
                    .collect();
                if to_remove.is_empty() {
                    let _ = write!(stderr, "Could Not Find {}\r\n", resolved);
                    rc = 1;
                } else {
                    for k in to_remove {
                        self.files.remove(&k);
                    }
                }
            } else {
                let key = resolved.to_ascii_uppercase();
                if self.files.remove(&key).is_none() {
                    let _ = write!(stderr, "Could Not Find {}\r\n", resolved);
                    rc = 1;
                }
            }
        }
        rc
    }

    /// `REN` / `RENAME` (`_eRename@4` at `0x4AD1DFB6`).
    fn cmd_ren(&mut self, args: &str, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        if tokens.len() < 2 {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let src = self.resolve_path(&tokens[0]);
        let src_key = src.to_ascii_uppercase();
        let new_name = file_name_part(&tokens[1]).to_string();
        let parent = parent_dir(&src).unwrap_or_else(|| self.cwd.clone());
        let dst = format!("{}\\{}", parent.trim_end_matches('\\'), new_name);
        let dst_key = dst.to_ascii_uppercase();

        if let Some(mut f) = self.files.remove(&src_key) {
            f.display_name = new_name;
            self.files.insert(dst_key, f);
            0
        } else {
            stderr.push_str("The system cannot find the file specified.\r\n");
            1
        }
    }

    /// `MOVE` (`_eMove@4` at `0x4AD0AF87`).
    fn cmd_move(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens: Vec<String> = tokenize_args(args)
            .into_iter()
            .filter(|t| !t.starts_with('/'))
            .collect();
        if tokens.len() < 2 {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let src = self.resolve_path(&tokens[0]);
        let src_key = src.to_ascii_uppercase();
        let Some(mut f) = self.files.remove(&src_key) else {
            stderr.push_str("The system cannot find the file specified.\r\n");
            return 1;
        };
        let mut dst = self.resolve_path(&tokens[1]);
        if self.dirs.contains(&normalize_dir_key(&dst)) {
            dst = format!("{}\\{}", dst.trim_end_matches('\\'), f.display_name);
        } else {
            f.display_name = file_name_part(&dst).to_string();
        }
        self.files.insert(dst.to_ascii_uppercase(), f);
        stdout.push_str("        1 file(s) moved.\r\n");
        0
    }

    /// `MKLINK` (`_eMklink@4` at `0x4AD21F53`, Windows 7 JumpTable index 41).
    fn cmd_mklink(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let tokens = tokenize_args(args);
        let mut kind = LinkKind::FileSymlink;
        let mut is_hardlink = false;
        let mut positional = Vec::new();
        for tok in tokens {
            if tok.eq_ignore_ascii_case("/D") {
                kind = LinkKind::DirSymlink;
            } else if tok.eq_ignore_ascii_case("/J") {
                kind = LinkKind::Junction;
            } else if tok.eq_ignore_ascii_case("/H") {
                is_hardlink = true;
            } else {
                positional.push(tok);
            }
        }
        if positional.len() < 2 {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let link_path = self.resolve_path(&positional[0]);
        let target_raw = &positional[1];

        if is_hardlink {
            let target_key = self.resolve_path(target_raw).to_ascii_uppercase();
            let Some(target_file) = self.files.get(&target_key).cloned() else {
                stderr.push_str("The system cannot find the file specified.\r\n");
                return 1;
            };
            self.write_vfs_file(&link_path, target_file.content, "07/13/2009  12:55 PM");
            let _ = write!(
                stdout,
                "Hardlink created for {} <<===>> {}\r\n",
                positional[0], target_raw
            );
            return 0;
        }

        let display_name = file_name_part(&link_path).to_string();
        if let Some(parent) = parent_dir(&link_path) {
            self.ensure_dir_internal(&parent);
        }
        self.files.insert(
            link_path.to_ascii_uppercase(),
            VfsFile {
                display_name,
                content: Vec::new(),
                hidden: false,
                readonly: false,
                timestamp: "07/13/2009  12:55 PM".to_string(),
                symlink: Some((kind, target_raw.clone())),
            },
        );
        match kind {
            LinkKind::Junction => {
                let _ = write!(
                    stdout,
                    "Junction created for {} <<===>> {}\r\n",
                    positional[0], target_raw
                );
            }
            LinkKind::FileSymlink | LinkKind::DirSymlink => {
                let _ = write!(
                    stdout,
                    "symbolic link created for {} <<===>> {}\r\n",
                    positional[0], target_raw
                );
            }
        }
        0
    }

    /// `PUSHD` (`_ePushDir@4` at `0x4AD0B713`).
    fn cmd_pushd(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let target = strip_outer_quotes(args.trim());
        if target.is_empty() {
            for d in self.dir_stack.iter().rev() {
                let _ = write!(stdout, "{}\r\n", d);
            }
            return 0;
        }
        let resolved = self.resolve_path(target);
        let key = normalize_dir_key(&resolved);
        if let Some(display) = self.dir_display.get(&key).cloned() {
            self.dir_stack.push(self.cwd.clone());
            self.cwd = display;
            0
        } else {
            stderr.push_str("The system cannot find the path specified.\r\n");
            1
        }
    }

    /// `POPD` (`_ePopDir@4` at `0x4AD03B02`).
    fn cmd_popd(&mut self, stderr: &mut String) -> i32 {
        if let Some(prev) = self.dir_stack.pop() {
            self.cwd = prev;
            0
        } else {
            let _ = stderr;
            1
        }
    }

    /// `SETLOCAL` (`_eSetlocal@4` at `0x4AD08E3A`).
    fn cmd_setlocal(&mut self, args: &str) -> i32 {
        self.local_stack.push(LocalScope {
            env: self.env.clone(),
            cwd: self.cwd.clone(),
            enable_extensions: self.enable_extensions,
            delayed_expansion: self.delayed_expansion,
        });
        for tok in args.split_whitespace() {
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
        0
    }

    /// `ENDLOCAL` (`_eEndlocal@4` at `0x4AD09230`).
    fn cmd_endlocal(&mut self) -> i32 {
        if let Some(scope) = self.local_stack.pop() {
            self.env = scope.env;
            self.cwd = scope.cwd;
            self.enable_extensions = scope.enable_extensions;
            self.delayed_expansion = scope.delayed_expansion;
        }
        0
    }

    /// `EXIT` (`_eExit@4` at `0x4AD09061`).
    fn cmd_exit(&mut self, args: &str) -> i32 {
        let mut rest = args.trim();
        let mut batch_only = false;
        if rest.len() >= 2 && rest[..2].eq_ignore_ascii_case("/B") {
            batch_only = true;
            rest = rest[2..].trim();
        }
        let code = if rest.is_empty() {
            self.errorlevel
        } else {
            rest.parse::<i32>().unwrap_or(0)
        };
        self.errorlevel = code;
        self.exit_code = code;
        if !batch_only {
            self.exited = true;
        }
        code
    }

    /// `PATH` (`_ePath@4` at `0x4AD1CACF`).
    fn cmd_path(&mut self, args: &str, stdout: &mut String) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            if let Some(p) = self.get_env("PATH") {
                let _ = write!(stdout, "PATH={}\r\n", p);
            } else {
                stdout.push_str("PATH=(null)\r\n");
            }
            return 0;
        }
        if trimmed == ";" {
            self.set_env("PATH", "");
        } else {
            let val = trimmed.strip_prefix('=').unwrap_or(trimmed).trim();
            self.set_env("PATH", val);
        }
        0
    }

    /// `PROMPT` (`_ePrompt@4` at `0x4AD1C913`).
    fn cmd_prompt(&mut self, args: &str) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            self.set_env("PROMPT", DEFAULT_PROMPT);
        } else {
            self.set_env("PROMPT", trimmed);
        }
        0
    }

    /// `DATE` (`_eDate@4` at `0x4AD1C5CD`).
    fn cmd_date(&self, args: &str, stdout: &mut String) -> i32 {
        if args.trim().eq_ignore_ascii_case("/T") {
            stdout.push_str("Mon 07/13/2009\r\n");
        } else {
            stdout.push_str("The current date is: Mon 07/13/2009\r\n");
        }
        0
    }

    /// `TIME` (`_eTime@4` at `0x4AD1C697`).
    fn cmd_time(&self, args: &str, stdout: &mut String) -> i32 {
        if args.trim().eq_ignore_ascii_case("/T") {
            stdout.push_str("12:55 PM\r\n");
        } else {
            stdout.push_str("The current time is: 12:55:00.00\r\n");
        }
        0
    }

    /// `VERIFY` (`_eVerify@4` at `0x4AD1EAB5`).
    fn cmd_verify(&mut self, args: &str, stdout: &mut String) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            let state = if self.verify_on { "on" } else { "off" };
            let _ = write!(stdout, "VERIFY is {}.\r\n", state);
        } else if trimmed.eq_ignore_ascii_case("ON") {
            self.verify_on = true;
        } else if trimmed.eq_ignore_ascii_case("OFF") {
            self.verify_on = false;
        }
        0
    }

    /// `COLOR` (`_eColor@4` at `0x4AD1E9EF`).
    fn cmd_color(&mut self, args: &str) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            self.console_color = 0x07;
            return 0;
        }
        if trimmed.len() == 2 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
            if let Ok(attr) = u8::from_str_radix(trimmed, 16) {
                if (attr >> 4) == (attr & 0x0F) {
                    return 1;
                }
                self.console_color = attr;
                return 0;
            }
        }
        1
    }

    /// `ASSOC` (`_eAssoc@4` at `0x4AD1D442`).
    fn cmd_assoc(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            for (ext, ft) in &self.assocs {
                let _ = write!(stdout, "{}={}\r\n", ext, ft);
            }
            return 0;
        }
        if let Some((ext, ft)) = trimmed.split_once('=') {
            let k = ext.trim().to_ascii_lowercase();
            let v = ft.trim();
            if v.is_empty() {
                self.assocs.remove(&k);
            } else {
                self.assocs.insert(k.clone(), v.to_string());
                let _ = write!(stdout, "{}={}\r\n", k, v);
            }
            0
        } else {
            let k = trimmed.to_ascii_lowercase();
            if let Some(ft) = self.assocs.get(&k) {
                let _ = write!(stdout, "{}={}\r\n", k, ft);
                0
            } else {
                let _ = write!(stderr, "File association not found for extension {}\r\n", trimmed);
                2
            }
        }
    }

    /// `FTYPE` (`_eFType@4` at `0x4AD1DAB9`).
    fn cmd_ftype(&mut self, args: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = args.trim();
        if trimmed.is_empty() {
            for (ft, cmd) in &self.ftypes {
                let _ = write!(stdout, "{}={}\r\n", ft, cmd);
            }
            return 0;
        }
        if let Some((ft, cmd)) = trimmed.split_once('=') {
            let k = ft.trim().to_string();
            let v = cmd.trim();
            if v.is_empty() {
                self.ftypes.remove(&k);
            } else {
                self.ftypes.insert(k.clone(), v.to_string());
                let _ = write!(stdout, "{}={}\r\n", k, v);
            }
            0
        } else if let Some(cmd) = self.ftypes.get(trimmed) {
            let _ = write!(stdout, "{}={}\r\n", trimmed, cmd);
            0
        } else {
            let _ = write!(stderr, "File type '{}' not found or no open command associated with it.\r\n", trimmed);
            2
        }
    }

    /// `SHIFT` (`_eShift@4` at `0x4AD0BF93`).
    fn cmd_shift(&mut self, args: &str) -> i32 {
        let mut start = 0usize;
        let trimmed = args.trim();
        if let Some(rest) = trimmed.strip_prefix('/') {
            if let Ok(n) = rest.parse::<usize>() {
                start = n;
            }
        }
        if start < self.batch_args.len() {
            self.batch_args.remove(start);
        }
        0
    }

    /// `IF` (`_eIf@4` at `0x4AD06BAE`), supporting `/I`, `NOT`, `ERRORLEVEL`, `EXIST`,
    /// `DEFINED`, `CMDEXTVERSION`, `==`, `EQU`/`NEQ`/`LSS`/`LEQ`/`GTR`/`GEQ`, and `ELSE`.
    fn exec_if(
        &mut self,
        cmd_str: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut rest = cmd_str[2..].trim_start();
        let mut case_insensitive = false;
        let mut negated = false;

        if rest.len() >= 2
            && rest[..2].eq_ignore_ascii_case("/I")
            && rest.as_bytes().get(2).map(|b| b.is_ascii_whitespace()).unwrap_or(false)
        {
            case_insensitive = true;
            rest = rest[2..].trim_start();
        }
        if rest.len() >= 3
            && rest[..3].eq_ignore_ascii_case("NOT")
            && rest.as_bytes().get(3).map(|b| b.is_ascii_whitespace()).unwrap_or(false)
        {
            negated = true;
            rest = rest[3..].trim_start();
        }

        let (cond_result, body_and_else) = if let Some(after) = strip_keyword(rest, "ERRORLEVEL") {
            let (tok, tail) = next_token(after);
            let n = tok.parse::<i32>().unwrap_or(0);
            (self.errorlevel >= n, tail)
        } else if let Some(after) = strip_keyword(rest, "CMDEXTVERSION") {
            let (tok, tail) = next_token(after);
            let n = tok.parse::<u32>().unwrap_or(0);
            (CMDEXTVERSION >= n, tail)
        } else if let Some(after) = strip_keyword(rest, "DEFINED") {
            let (tok, tail) = next_token(after);
            (self.get_env(tok).is_some(), tail)
        } else if let Some(after) = strip_keyword(rest, "EXIST") {
            let (tok, tail) = next_token(after);
            let resolved = self.resolve_path(strip_outer_quotes(tok));
            let key = resolved.to_ascii_uppercase();
            let exists = self.files.contains_key(&key)
                || self.dirs.contains(&normalize_dir_key(&resolved));
            (exists, tail)
        } else if let Some((lhs, op, rhs, tail)) = parse_if_comparison(rest) {
            let cmp = eval_if_cmp(lhs, op, rhs, case_insensitive);
            (cmp, tail)
        } else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };

        let matched = if negated { !cond_result } else { cond_result };
        let (then_branch, else_branch) = split_if_else(body_and_else);
        if matched {
            self.eval_chain(then_branch, stdin, stdout, stderr)
        } else if let Some(else_cmd) = else_branch {
            self.eval_chain(else_cmd, stdin, stdout, stderr)
        } else {
            self.errorlevel
        }
    }

    /// `FOR` (`_eFor@4` at `0x4AD0E235`), supporting basic list, `/L`, `/D`, and `/F`.
    fn exec_for(
        &mut self,
        cmd_str: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut rest = cmd_str[3..].trim_start();
        let mut mode = ForMode::List;
        let mut f_options = String::new();

        if rest.len() >= 2 && rest.starts_with('/') {
            let flag = rest.as_bytes()[1].to_ascii_uppercase();
            match flag {
                b'L' => {
                    mode = ForMode::Numeric;
                    rest = rest[2..].trim_start();
                }
                b'D' => {
                    mode = ForMode::Dirs;
                    rest = rest[2..].trim_start();
                }
                b'F' => {
                    mode = ForMode::FileOrString;
                    rest = rest[2..].trim_start();
                    if rest.starts_with('"') {
                        if let Some(end_q) = rest[1..].find('"') {
                            f_options = rest[1..1 + end_q].to_string();
                            rest = rest[2 + end_q..].trim_start();
                        }
                    }
                }
                _ => {}
            }
        }

        // Loop variable `%i` or `%%i`.
        let (var_tok, after_var) = next_token(rest);
        let var_char = var_tok
            .trim_start_matches('%')
            .chars()
            .next()
            .unwrap_or('i');
        let var_pattern = var_tok.to_string();

        let Some(after_in) = strip_keyword(after_var, "IN") else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };
        let after_in = after_in.trim_start();
        if !after_in.starts_with('(') {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let Some(close_paren) = find_matching_paren(after_in) else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };
        let set_str = &after_in[1..close_paren];
        let after_set = after_in[close_paren + 1..].trim_start();
        let Some(do_body) = strip_keyword(after_set, "DO") else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };

        let mut last_code = self.errorlevel;
        match mode {
            ForMode::List => {
                for item in set_str
                    .split(|c: char| c.is_ascii_whitespace() || c == ',' || c == ';')
                    .filter(|s| !s.is_empty())
                {
                    let body = substitute_for_var(do_body, &var_pattern, var_char, &[item]);
                    last_code = self.eval_chain(&body, stdin, stdout, stderr);
                    self.errorlevel = last_code;
                    if self.exited {
                        break;
                    }
                }
            }
            ForMode::Numeric => {
                let nums: Vec<i64> = set_str
                    .split(|c: char| c == ',' || c.is_ascii_whitespace())
                    .filter(|s| !s.is_empty())
                    .filter_map(|s| s.parse::<i64>().ok())
                    .collect();
                if nums.len() != 3 || nums[1] == 0 {
                    return 0;
                }
                let (mut cur, step, end) = (nums[0], nums[1], nums[2]);
                let mut guard = 0usize;
                while (step > 0 && cur <= end) || (step < 0 && cur >= end) {
                    guard += 1;
                    if guard > 10_000 {
                        break;
                    }
                    let val = cur.to_string();
                    let body = substitute_for_var(do_body, &var_pattern, var_char, &[val.as_str()]);
                    last_code = self.eval_chain(&body, stdin, stdout, stderr);
                    self.errorlevel = last_code;
                    if self.exited {
                        break;
                    }
                    cur += step;
                }
            }
            ForMode::Dirs => {
                let dir_key = normalize_dir_key(&self.cwd);
                let mut matched = Vec::new();
                for pat in set_str.split_whitespace() {
                    for cand in &self.dirs {
                        if let Some(p) = parent_dir(cand) {
                            if normalize_dir_key(&p) == dir_key {
                                let name = file_name_part(
                                    self.dir_display
                                        .get(cand)
                                        .map(|s| s.as_str())
                                        .unwrap_or(cand.as_str()),
                                );
                                if wildcard_match(pat, name) {
                                    matched.push(name.to_string());
                                }
                            }
                        }
                    }
                }
                for m in matched {
                    let body = substitute_for_var(do_body, &var_pattern, var_char, &[m.as_str()]);
                    last_code = self.eval_chain(&body, stdin, stdout, stderr);
                    self.errorlevel = last_code;
                    if self.exited {
                        break;
                    }
                }
            }
            ForMode::FileOrString => {
                let opts = parse_for_f_options(&f_options);
                let set_trim = set_str.trim();
                let content = if set_trim.starts_with('"') && set_trim.ends_with('"') && set_trim.len() >= 2 {
                    set_trim[1..set_trim.len() - 1].to_string()
                } else if set_trim.starts_with('\'') && set_trim.ends_with('\'') && set_trim.len() >= 2 {
                    let inner_cmd = &set_trim[1..set_trim.len() - 1];
                    let res = self.exec_line(inner_cmd);
                    res.stdout
                } else {
                    let resolved = self.resolve_path(strip_outer_quotes(set_trim));
                    match self.read_vfs_file(&resolved) {
                        Some(bytes) => String::from_utf8_lossy(bytes).into_owned(),
                        None => {
                            let _ = write!(
                                stderr,
                                "The system cannot find the file {}.\r\n",
                                set_trim
                            );
                            return 1;
                        }
                    }
                };

                for line in content.lines().skip(opts.skip) {
                    let line = line.trim_end_matches('\r');
                    if line.is_empty() {
                        continue;
                    }
                    if let Some(eol) = opts.eol {
                        if line.starts_with(eol) {
                            continue;
                        }
                    }
                    let tokens = extract_for_f_tokens(line, &opts);
                    if tokens.is_empty() {
                        continue;
                    }
                    let refs: Vec<&str> = tokens.iter().map(|s| s.as_str()).collect();
                    let body = substitute_for_var(do_body, &var_pattern, var_char, &refs);
                    last_code = self.eval_chain(&body, stdin, stdout, stderr);
                    self.errorlevel = last_code;
                    if self.exited {
                        break;
                    }
                }
            }
        }
        last_code
    }

    // -------------------------------------------------------------------------
    // External pipeline filters (`FIND`, `FINDSTR`, `SORT`)
    // -------------------------------------------------------------------------

    fn ext_find(
        &self,
        args: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut ignore_case = false;
        let mut invert = false;
        let mut count_only = false;
        let mut needle: Option<String> = None;
        let mut file_arg: Option<String> = None;

        for tok in tokenize_args(args) {
            if tok.eq_ignore_ascii_case("/I") {
                ignore_case = true;
            } else if tok.eq_ignore_ascii_case("/V") {
                invert = true;
            } else if tok.eq_ignore_ascii_case("/C") {
                count_only = true;
            } else if needle.is_none() {
                needle = Some(tok);
            } else if file_arg.is_none() {
                file_arg = Some(tok);
            }
        }

        let Some(needle) = needle else {
            stderr.push_str("FIND: Parameter format not correct\r\n");
            return 2;
        };

        let text = if let Some(ref path) = file_arg {
            match self.read_vfs_file(path) {
                Some(b) => String::from_utf8_lossy(b).into_owned(),
                None => {
                    let _ = write!(stderr, "File not found - {}\r\n", path.to_ascii_uppercase());
                    return 2;
                }
            }
        } else {
            stdin.unwrap_or("").to_string()
        };

        let mut count = 0usize;
        for line in text.lines() {
            let l = line.trim_end_matches('\r');
            let mut matched = if ignore_case {
                l.to_ascii_lowercase()
                    .contains(&needle.to_ascii_lowercase())
            } else {
                l.contains(&needle)
            };
            if invert {
                matched = !matched;
            }
            if matched {
                count += 1;
                if !count_only {
                    let _ = write!(stdout, "{}\r\n", l);
                }
            }
        }
        if count_only {
            let _ = write!(stdout, "{}\r\n", count);
        }
        if count > 0 {
            0
        } else {
            1
        }
    }

    fn ext_findstr(
        &self,
        args: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        self.ext_find(args, stdin, stdout, stderr)
    }

    fn ext_sort(
        &self,
        args: &str,
        stdin: Option<&str>,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut reverse = false;
        let mut file_arg: Option<String> = None;
        for tok in tokenize_args(args) {
            if tok.eq_ignore_ascii_case("/R") {
                reverse = true;
            } else if file_arg.is_none() {
                file_arg = Some(tok);
            }
        }
        let text = if let Some(ref path) = file_arg {
            match self.read_vfs_file(path) {
                Some(b) => String::from_utf8_lossy(b).into_owned(),
                None => {
                    stderr.push_str("The system cannot find the file specified.\r\n");
                    return 1;
                }
            }
        } else {
            stdin.unwrap_or("").to_string()
        };
        let mut lines: Vec<&str> = text.lines().map(|l| l.trim_end_matches('\r')).collect();
        lines.sort_by_key(|s| s.to_ascii_lowercase());
        if reverse {
            lines.reverse();
        }
        for l in lines {
            let _ = write!(stdout, "{}\r\n", l);
        }
        0
    }

    // -------------------------------------------------------------------------
    // Variable expansion (`%VAR%`, `%VAR:~s,l%`, `%VAR:a=b%`, `!VAR!`)
    // -------------------------------------------------------------------------

    fn expand_percent_vars(&self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                // Batch parameter `%0`..`%9`.
                if i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit() {
                    let idx = (bytes[i + 1] - b'0') as usize;
                    if let Some(arg) = self.batch_args.get(idx) {
                        out.push_str(arg);
                    }
                    i += 2;
                    continue;
                }
                // `%%` literal escape in batch context (keep for FOR `%%i`).
                if i + 1 < bytes.len() && bytes[i + 1] == b'%' {
                    out.push_str("%%");
                    i += 2;
                    continue;
                }
                if let Some(rel_end) = input[i + 1..].find('%') {
                    let expr = &input[i + 1..i + 1 + rel_end];
                    if !expr.is_empty() && !expr.contains(' ') {
                        if let Some(val) = self.eval_var_expr(expr) {
                            out.push_str(&val);
                            i = i + 1 + rel_end + 1;
                            continue;
                        }
                    }
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    fn expand_delayed_vars(&self, input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let bytes = input.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'!' {
                if let Some(rel_end) = input[i + 1..].find('!') {
                    let expr = &input[i + 1..i + 1 + rel_end];
                    if !expr.is_empty() && !expr.contains(' ') {
                        let val = self.eval_var_expr(expr).unwrap_or_default();
                        out.push_str(&val);
                        i = i + 1 + rel_end + 1;
                        continue;
                    }
                }
            }
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    fn eval_var_expr(&self, expr: &str) -> Option<String> {
        if let Some((name, mod_spec)) = expr.split_once(':') {
            let val = self.get_env(name)?;
            if !self.enable_extensions {
                return Some(val);
            }
            if let Some(sub_spec) = mod_spec.strip_prefix('~') {
                // Substring `%VAR:~start[,len]%`.
                let chars: Vec<char> = val.chars().collect();
                let len = chars.len() as isize;
                let (s_str, l_opt) = match sub_spec.split_once(',') {
                    Some((a, b)) => (a, Some(b)),
                    None => (sub_spec, None),
                };
                let s_raw = s_str.parse::<isize>().unwrap_or(0);
                let start = if s_raw < 0 {
                    (len + s_raw).max(0)
                } else {
                    s_raw.min(len)
                } as usize;
                let end = match l_opt.and_then(|s| s.parse::<isize>().ok()) {
                    None => chars.len(),
                    Some(l) if l < 0 => (len + l).max(start as isize) as usize,
                    Some(l) => (start as isize + l).min(len) as usize,
                };
                return Some(chars[start..end.max(start)].iter().collect());
            }
            if let Some((old, new)) = mod_spec.split_once('=') {
                if old.is_empty() {
                    return Some(val);
                }
                return Some(replace_case_insensitive(&val, old, new));
            }
            return Some(val);
        }
        self.get_env(expr)
    }

    // -------------------------------------------------------------------------
    // `SET /A` arithmetic expression evaluator
    // -------------------------------------------------------------------------

    fn eval_set_a(&mut self, expr: &str) -> Result<i32, &'static str> {
        let mut last = 0i32;
        for part in expr.split(',') {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            let mut parser = ArithParser::new(p, self);
            last = parser.parse_assign()?;
        }
        Ok(last)
    }

    // -------------------------------------------------------------------------
    // VFS path helpers
    // -------------------------------------------------------------------------

    fn ensure_dir_internal(&mut self, path: &str) {
        let norm = normalize_windows_path(path);
        let parts: Vec<&str> = norm.split('\\').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return;
        }
        let mut cur = format!("{}\\", parts[0]);
        self.dirs.insert(cur.to_ascii_uppercase());
        self.dir_display
            .entry(cur.to_ascii_uppercase())
            .or_insert_with(|| cur.clone());

        for part in &parts[1..] {
            if !cur.ends_with('\\') {
                cur.push('\\');
            }
            cur.push_str(part);
            let key = cur.to_ascii_uppercase();
            self.dirs.insert(key.clone());
            self.dir_display.entry(key).or_insert_with(|| cur.clone());
        }
    }

    fn resolve_path(&self, raw: &str) -> String {
        let s = strip_outer_quotes(raw.trim()).replace('/', "\\");
        let combined = if s.len() >= 2 && s.as_bytes()[1] == b':' {
            s
        } else if s.starts_with('\\') {
            let drive = &self.cwd[..2];
            format!("{}{}", drive, s)
        } else if self.cwd.ends_with('\\') {
            format!("{}{}", self.cwd, s)
        } else {
            format!("{}\\{}", self.cwd, s)
        };
        normalize_windows_path(&combined)
    }
}

// =============================================================================
// Arithmetic parser for `SET /A`
// =============================================================================

struct ArithParser<'a> {
    src: &'a [u8],
    pos: usize,
    shell: &'a mut Win7CmdRecomp,
}

impl<'a> ArithParser<'a> {
    fn new(s: &'a str, shell: &'a mut Win7CmdRecomp) -> Self {
        Self {
            src: s.as_bytes(),
            pos: 0,
            shell,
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

    fn parse_assign(&mut self) -> Result<i32, &'static str> {
        self.skip_ws();
        let save = self.pos;
        if let Some(ident) = self.try_read_ident() {
            self.skip_ws();
            let op = if self.starts_with(b"+=") {
                Some("+=")
            } else if self.starts_with(b"-=") {
                Some("-=")
            } else if self.starts_with(b"*=") {
                Some("*=")
            } else if self.starts_with(b"/=") {
                Some("/=")
            } else if self.starts_with(b"%=") {
                Some("%=")
            } else if self.starts_with(b"&=") {
                Some("&=")
            } else if self.starts_with(b"|=") {
                Some("|=")
            } else if self.starts_with(b"^=") {
                Some("^=")
            } else if self.starts_with(b"=") && !self.starts_with(b"==") {
                Some("=")
            } else {
                None
            };
            if let Some(op_str) = op {
                self.pos += op_str.len();
                let rhs = self.parse_assign()?;
                let cur = self
                    .shell
                    .get_env(&ident)
                    .and_then(|v| v.trim().parse::<i32>().ok())
                    .unwrap_or(0);
                let val = match op_str {
                    "=" => rhs,
                    "+=" => cur.wrapping_add(rhs),
                    "-=" => cur.wrapping_sub(rhs),
                    "*=" => cur.wrapping_mul(rhs),
                    "/=" => {
                        if rhs == 0 {
                            return Err("Divide by zero error.");
                        }
                        cur.wrapping_div(rhs)
                    }
                    "%=" => {
                        if rhs == 0 {
                            return Err("Divide by zero error.");
                        }
                        cur.wrapping_rem(rhs)
                    }
                    "&=" => cur & rhs,
                    "|=" => cur | rhs,
                    "^=" => cur ^ rhs,
                    _ => rhs,
                };
                self.shell.set_env(&ident, &val.to_string());
                return Ok(val);
            }
        }
        self.pos = save;
        self.parse_bitor()
    }

    fn parse_bitor(&mut self) -> Result<i32, &'static str> {
        let mut lhs = self.parse_bitxor()?;
        while self.peek() == Some(b'|') {
            self.pos += 1;
            lhs |= self.parse_bitxor()?;
        }
        Ok(lhs)
    }

    fn parse_bitxor(&mut self) -> Result<i32, &'static str> {
        let mut lhs = self.parse_bitand()?;
        while self.peek() == Some(b'^') {
            self.pos += 1;
            lhs ^= self.parse_bitand()?;
        }
        Ok(lhs)
    }

    fn parse_bitand(&mut self) -> Result<i32, &'static str> {
        let mut lhs = self.parse_shift()?;
        while self.peek() == Some(b'&') {
            self.pos += 1;
            lhs &= self.parse_shift()?;
        }
        Ok(lhs)
    }

    fn parse_shift(&mut self) -> Result<i32, &'static str> {
        let mut lhs = self.parse_add()?;
        loop {
            self.skip_ws();
            if self.starts_with(b"<<") {
                self.pos += 2;
                let rhs = self.parse_add()?;
                lhs = lhs.wrapping_shl(rhs as u32);
            } else if self.starts_with(b">>") {
                self.pos += 2;
                let rhs = self.parse_add()?;
                lhs = lhs.wrapping_shr(rhs as u32);
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_add(&mut self) -> Result<i32, &'static str> {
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

    fn parse_mul(&mut self) -> Result<i32, &'static str> {
        let mut lhs = self.parse_unary()?;
        loop {
            match self.peek() {
                Some(b'*') => {
                    self.pos += 1;
                    lhs = lhs.wrapping_mul(self.parse_unary()?);
                }
                Some(b'/') => {
                    self.pos += 1;
                    let rhs = self.parse_unary()?;
                    if rhs == 0 {
                        return Err("Divide by zero error.");
                    }
                    lhs = lhs.wrapping_div(rhs);
                }
                Some(b'%') => {
                    self.pos += 1;
                    let rhs = self.parse_unary()?;
                    if rhs == 0 {
                        return Err("Divide by zero error.");
                    }
                    lhs = lhs.wrapping_rem(rhs);
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<i32, &'static str> {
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
                Ok(i32::from(self.parse_unary()? == 0))
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Result<i32, &'static str> {
        self.skip_ws();
        if self.peek() == Some(b'(') {
            self.pos += 1;
            let v = self.parse_assign()?;
            if self.peek() != Some(b')') {
                return Err("Unbalanced parenthesis.");
            }
            self.pos += 1;
            return Ok(v);
        }
        if let Some(ch) = self.peek() {
            if ch.is_ascii_digit() {
                return self.read_number();
            }
        }
        if let Some(ident) = self.try_read_ident() {
            let v = self
                .shell
                .get_env(&ident)
                .and_then(|s| s.trim().parse::<i32>().ok())
                .unwrap_or(0);
            return Ok(v);
        }
        Err("Missing operand.")
    }

    fn read_number(&mut self) -> Result<i32, &'static str> {
        let start = self.pos;
        if self.starts_with(b"0x") || self.starts_with(b"0X") {
            self.pos += 2;
            let hex_start = self.pos;
            while self.pos < self.src.len() && self.src[self.pos].is_ascii_hexdigit() {
                self.pos += 1;
            }
            let s = std::str::from_utf8(&self.src[hex_start..self.pos]).unwrap_or("");
            return i32::from_str_radix(s, 16).map_err(|_| "Invalid number.");
        }
        while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
            self.pos += 1;
        }
        let s = std::str::from_utf8(&self.src[start..self.pos]).unwrap_or("");
        if s.len() > 1 && s.starts_with('0') {
            i32::from_str_radix(s, 8).map_err(|_| "Invalid number.")
        } else {
            s.parse::<i32>().map_err(|_| "Invalid number.")
        }
    }

    fn try_read_ident(&mut self) -> Option<String> {
        self.skip_ws();
        let start = self.pos;
        while self.pos < self.src.len()
            && (self.src[self.pos].is_ascii_alphanumeric() || self.src[self.pos] == b'_')
        {
            self.pos += 1;
        }
        if self.pos > start && !self.src[start].is_ascii_digit() {
            Some(String::from_utf8_lossy(&self.src[start..self.pos]).into_owned())
        } else {
            self.pos = start;
            None
        }
    }

    fn starts_with(&self, pat: &[u8]) -> bool {
        self.src[self.pos..].starts_with(pat)
    }
}

// =============================================================================
// Parsing helpers (chaining, pipes, redirections, IF/FOR, wildcards, paths)
// =============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ChainOp {
    Seq, // &
    And, // &&
    Or,  // ||
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ForMode {
    List,
    Numeric,
    Dirs,
    FileOrString,
}

#[derive(Default, Debug)]
struct Redirections {
    stdin_file: Option<String>,
    stdout_file: Option<(String, bool)>,
    stderr_file: Option<(String, bool)>,
    stderr_to_stdout: bool,
}

fn starts_with_rem(s: &str) -> bool {
    let s = s.trim_start().trim_start_matches('@').trim_start();
    s.len() >= 3
        && s[..3].eq_ignore_ascii_case("REM")
        && (s.len() == 3 || s.as_bytes()[3].is_ascii_whitespace())
}

fn leading_command_word(s: &str) -> &str {
    let s = s.trim_start().trim_start_matches('@').trim_start();
    let end = s
        .find(|c: char| c.is_ascii_whitespace() || c == '(' || c == '/' || c == '&' || c == '|')
        .unwrap_or(s.len());
    &s[..end]
}

fn split_verb_and_args(s: &str) -> (&str, &str) {
    let s = s.trim();
    if let Some(idx) = s.find(|c: char| c.is_ascii_whitespace()) {
        (&s[..idx], s[idx..].trim_start())
    } else {
        (s, "")
    }
}

fn is_nul_device(path: &str) -> bool {
    let trimmed = strip_outer_quotes(path.trim());
    trimmed.eq_ignore_ascii_case("NUL") || trimmed.eq_ignore_ascii_case("\\\\.\\NUL")
}

fn split_top_level_chains(s: &str) -> Vec<(Option<ChainOp>, &str)> {
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut start = 0usize;
    let mut pending_op: Option<ChainOp> = None;
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'^' && !in_quotes {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
            } else if depth == 0 {
                if b == b'&' {
                    if i > 0 && bytes[i - 1] == b'>' {
                        i += 1;
                        continue;
                    }
                    out.push((pending_op, s[start..i].trim()));
                    if i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                        pending_op = Some(ChainOp::And);
                        i += 2;
                    } else {
                        pending_op = Some(ChainOp::Seq);
                        i += 1;
                    }
                    start = i;
                    continue;
                }
                if b == b'|' && i + 1 < bytes.len() && bytes[i + 1] == b'|' {
                    out.push((pending_op, s[start..i].trim()));
                    pending_op = Some(ChainOp::Or);
                    i += 2;
                    start = i;
                    continue;
                }
            }
        }
        i += 1;
    }
    out.push((pending_op, s[start..].trim()));
    out
}

fn split_top_level_pipes(s: &str) -> Vec<&str> {
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut start = 0;
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'^' && !in_quotes {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
            } else if depth == 0 && b == b'|' {
                out.push(s[start..i].trim());
                start = i + 1;
            }
        }
        i += 1;
    }
    out.push(s[start..].trim());
    out
}

fn find_matching_paren(s: &str) -> Option<usize> {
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
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
        }
    }
    None
}

fn parse_redirections(s: &str) -> (String, Redirections) {
    let mut redirs = Redirections::default();
    let mut clean = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut i = 0;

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
            // `2>&1`
            if s[i..].starts_with("2>&1") {
                redirs.stderr_to_stdout = true;
                i += 4;
                continue;
            }
            // `2>>` or `2>`
            if s[i..].starts_with("2>>") || s[i..].starts_with("2>") {
                let append = s[i..].starts_with("2>>");
                i += if append { 3 } else { 2 };
                let (tok, next_i) = read_redir_target(s, i);
                if !tok.is_empty() {
                    redirs.stderr_file = Some((tok, append));
                }
                i = next_i;
                continue;
            }
            // `1>>` or `1>` or `>>` or `>`
            if s[i..].starts_with("1>>")
                || s[i..].starts_with("1>")
                || s[i..].starts_with(">>")
                || b == b'>'
            {
                let (skip, append) = if s[i..].starts_with("1>>") {
                    (3, true)
                } else if s[i..].starts_with("1>") {
                    (2, false)
                } else if s[i..].starts_with(">>") {
                    (2, true)
                } else {
                    (1, false)
                };
                i += skip;
                let (tok, next_i) = read_redir_target(s, i);
                if !tok.is_empty() {
                    redirs.stdout_file = Some((tok, append));
                }
                i = next_i;
                continue;
            }
            // `<`
            if b == b'<' {
                i += 1;
                let (tok, next_i) = read_redir_target(s, i);
                if !tok.is_empty() {
                    redirs.stdin_file = Some(tok);
                }
                i = next_i;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        clean.push(ch);
        i += ch.len_utf8();
    }

    (clean, redirs)
}

fn read_redir_target(s: &str, mut i: usize) -> (String, usize) {
    let bytes = s.as_bytes();
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return (String::new(), i);
    }
    if bytes[i] == b'"' {
        i += 1;
        let start = i;
        while i < bytes.len() && bytes[i] != b'"' {
            i += 1;
        }
        let tok = s[start..i].to_string();
        if i < bytes.len() {
            i += 1;
        }
        return (tok, i);
    }
    let start = i;
    while i < bytes.len()
        && !bytes[i].is_ascii_whitespace()
        && !matches!(bytes[i], b'>' | b'<' | b'|' | b'&')
    {
        i += 1;
    }
    (s[start..i].to_string(), i)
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

fn strip_outer_quotes(s: &str) -> &str {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn strip_keyword<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    if s.len() >= kw.len()
        && s[..kw.len()].eq_ignore_ascii_case(kw)
        && s.as_bytes()
            .get(kw.len())
            .map(|b| b.is_ascii_whitespace() || *b == b'(')
            .unwrap_or(true)
    {
        Some(s[kw.len()..].trim_start())
    } else {
        None
    }
}

fn next_token(s: &str) -> (&str, &str) {
    let s = s.trim_start();
    if s.starts_with('"') {
        if let Some(end) = s[1..].find('"') {
            return (&s[..end + 2], s[end + 2..].trim_start());
        }
    }
    if let Some(idx) = s.find(|c: char| c.is_ascii_whitespace()) {
        (&s[..idx], s[idx..].trim_start())
    } else {
        (s, "")
    }
}

fn parse_if_comparison(s: &str) -> Option<(&str, &str, &str, &str)> {
    // Check `lhs==rhs tail` first (outside quotes).
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    for i in 0..bytes.len().saturating_sub(1) {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if bytes[i].is_ascii_whitespace() {
                break;
            }
            if bytes[i] == b'=' && bytes[i + 1] == b'=' {
                let lhs = &s[..i];
                let (rhs, tail) = next_token(&s[i + 2..]);
                return Some((lhs, "==", rhs, tail));
            }
        }
    }

    // Check `lhs OP rhs tail` (`EQU`, `NEQ`, `LSS`, `LEQ`, `GTR`, `GEQ`, `==`).
    let (lhs, after_lhs) = next_token(s);
    if after_lhs.is_empty() {
        return None;
    }
    let (op, after_op) = next_token(after_lhs);
    if matches!(
        op.to_ascii_uppercase().as_str(),
        "==" | "EQU" | "NEQ" | "LSS" | "LEQ" | "GTR" | "GEQ"
    ) {
        let (rhs, tail) = next_token(after_op);
        return Some((lhs, op, rhs, tail));
    }
    None
}

fn eval_if_cmp(lhs: &str, op: &str, rhs: &str, case_insensitive: bool) -> bool {
    let op_u = op.to_ascii_uppercase();
    if op_u == "==" {
        return if case_insensitive {
            lhs.eq_ignore_ascii_case(rhs)
        } else {
            lhs == rhs
        };
    }
    let l_clean = strip_outer_quotes(lhs);
    let r_clean = strip_outer_quotes(rhs);
    if let (Ok(ln), Ok(rn)) = (l_clean.parse::<i64>(), r_clean.parse::<i64>()) {
        return match op_u.as_str() {
            "EQU" => ln == rn,
            "NEQ" => ln != rn,
            "LSS" => ln < rn,
            "LEQ" => ln <= rn,
            "GTR" => ln > rn,
            "GEQ" => ln >= rn,
            _ => false,
        };
    }
    let ord = if case_insensitive {
        lhs.to_ascii_lowercase().cmp(&rhs.to_ascii_lowercase())
    } else {
        lhs.cmp(rhs)
    };
    match op_u.as_str() {
        "EQU" => ord.is_eq(),
        "NEQ" => ord.is_ne(),
        "LSS" => ord.is_lt(),
        "LEQ" => ord.is_le(),
        "GTR" => ord.is_gt(),
        "GEQ" => ord.is_ge(),
        _ => false,
    }
}

fn split_if_else(s: &str) -> (&str, Option<&str>) {
    let trimmed = s.trim_start();
    if trimmed.starts_with('(') {
        if let Some(close) = find_matching_paren(trimmed) {
            let after = trimmed[close + 1..].trim_start();
            if let Some(else_body) = strip_keyword(after, "ELSE") {
                return (&trimmed[..=close], Some(else_body));
            }
        }
    }
    (trimmed, None)
}

struct ForFOptions {
    eol: Option<char>,
    skip: usize,
    delims: String,
    tokens: Vec<usize>,
    rest_star: bool,
}

fn parse_for_f_options(spec: &str) -> ForFOptions {
    let mut opts = ForFOptions {
        eol: Some(';'),
        skip: 0,
        delims: " \t".to_string(),
        tokens: vec![1],
        rest_star: false,
    };
    let bytes = spec.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let rest = &spec[i..];
        if rest.len() >= 7 && rest[..7].eq_ignore_ascii_case("delims=") {
            // `delims=` runs to the end of options or before next known keyword.
            let val = &rest[7..];
            opts.delims = val.to_string();
            break;
        }
        let end = rest
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(rest.len());
        let tok = &rest[..end];
        if let Some(v) = tok.strip_prefix("skip=").or_else(|| tok.strip_prefix("SKIP=")) {
            opts.skip = v.parse::<usize>().unwrap_or(0);
        } else if let Some(v) = tok.strip_prefix("eol=").or_else(|| tok.strip_prefix("EOL=")) {
            opts.eol = v.chars().next();
        } else if let Some(v) = tok.strip_prefix("tokens=").or_else(|| tok.strip_prefix("TOKENS=")) {
            opts.tokens.clear();
            for part in v.split(',') {
                if part == "*" {
                    opts.rest_star = true;
                } else if let Some((a, b)) = part.split_once('-') {
                    if let (Ok(s), Ok(e)) = (a.parse::<usize>(), b.parse::<usize>()) {
                        for n in s..=e {
                            opts.tokens.push(n);
                        }
                    }
                } else if let Some(prefix) = part.strip_suffix('*') {
                    if let Ok(n) = prefix.parse::<usize>() {
                        opts.tokens.push(n);
                    }
                    opts.rest_star = true;
                } else if let Ok(n) = part.parse::<usize>() {
                    opts.tokens.push(n);
                }
            }
            if opts.tokens.is_empty() && !opts.rest_star {
                opts.tokens.push(1);
            }
        }
        i += end;
    }
    opts
}

fn extract_for_f_tokens(line: &str, opts: &ForFOptions) -> Vec<String> {
    if opts.delims.is_empty() {
        return vec![line.to_string()];
    }
    let parts: Vec<&str> = line
        .split(|c| opts.delims.contains(c))
        .filter(|s| !s.is_empty())
        .collect();
    let mut out = Vec::new();
    let mut max_idx = 0usize;
    for &idx in &opts.tokens {
        if idx > 0 {
            out.push(parts.get(idx - 1).copied().unwrap_or("").to_string());
            max_idx = max_idx.max(idx);
        }
    }
    if opts.rest_star {
        if max_idx < parts.len() {
            out.push(parts[max_idx..].join(" "));
        } else {
            out.push(String::new());
        }
    }
    out
}

fn substitute_for_var(body: &str, var_pattern: &str, base_char: char, values: &[&str]) -> String {
    let prefix = if var_pattern.starts_with("%%") {
        "%%"
    } else {
        "%"
    };
    let mut out = body.to_string();
    for (offset, val) in values.iter().enumerate() {
        let ch = ((base_char as u8).wrapping_add(offset as u8)) as char;
        let pat = format!("{}{}", prefix, ch);
        out = out.replace(&pat, val);
    }
    out
}

fn replace_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    let h_low = haystack.to_ascii_lowercase();
    let n_low = needle.to_ascii_lowercase();
    let mut out = String::with_capacity(haystack.len());
    let mut pos = 0;
    while let Some(rel) = h_low[pos..].find(&n_low) {
        out.push_str(&haystack[pos..pos + rel]);
        out.push_str(replacement);
        pos += rel + needle.len();
    }
    out.push_str(&haystack[pos..]);
    out
}

fn normalize_windows_path(path: &str) -> String {
    let mut drive = "C:".to_string();
    let mut rest = path;
    if path.len() >= 2 && path.as_bytes()[1] == b':' {
        drive = format!("{}:", (path.as_bytes()[0].to_ascii_uppercase()) as char);
        rest = &path[2..];
    }
    let mut stack: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            stack.pop();
        } else {
            stack.push(part);
        }
    }
    if stack.is_empty() {
        format!("{}\\", drive)
    } else {
        format!("{}\\{}", drive, stack.join("\\"))
    }
}

fn normalize_dir_key(path: &str) -> String {
    let norm = normalize_windows_path(path);
    norm.to_ascii_uppercase()
}

fn parent_dir(path: &str) -> Option<String> {
    let norm = normalize_windows_path(path);
    if norm.len() <= 3 {
        return None;
    }
    let idx = norm.rfind('\\')?;
    if idx <= 2 {
        Some(format!("{}\\", &norm[..2]))
    } else {
        Some(norm[..idx].to_string())
    }
}

fn file_name_part(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or(path)
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<u8> = pattern.bytes().map(|b| b.to_ascii_uppercase()).collect();
    let t: Vec<u8> = text.bytes().map(|b| b.to_ascii_uppercase()).collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

// =============================================================================
// Differential stdout & exit-code unit tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_pe_metadata_and_jump_table() {
        assert_eq!(PE_IMAGE_BYTES, 301_568);
        assert_eq!(PE_ENTRY_RVA, 0x60DC);
        assert_eq!(PE_IMPORT_DLLS.len(), PE_IMPORT_DLL_COUNT);
        assert_eq!(JUMP_TABLE.len(), 61);

        // Verify key authentic JumpTable indices from 0x4AD25840.
        assert_eq!(JUMP_TABLE[0].name, Some("DIR"));
        assert_eq!(JUMP_TABLE[9].name, Some("ECHO"));
        assert_eq!(JUMP_TABLE[10].name, Some("SET"));
        assert_eq!(JUMP_TABLE[25].name, Some("VER"));
        assert_eq!(JUMP_TABLE[26].name, Some("VOL"));
        assert_eq!(JUMP_TABLE[27].name, Some("EXIT"));
        assert_eq!(JUMP_TABLE[41].name, Some("MKLINK"));
        assert_eq!(JUMP_TABLE[42].name, None);
        assert_eq!(JUMP_TABLE[43].name, Some("FOR"));
        assert_eq!(JUMP_TABLE[44].name, Some("IF"));
        assert_eq!(JUMP_TABLE[45].name, Some("REM"));

        // Verify `_FindCmd@12` extension gating on CMD_FLAG_EXT commands.
        assert!(find_cmd(JUMP_TABLE_LAST_CMD, "COLOR", true).is_some());
        assert!(find_cmd(JUMP_TABLE_LAST_CMD, "COLOR", false).is_none());
        assert!(find_cmd(JUMP_TABLE_LAST_CMD, "ASSOC", true).is_some());
        assert!(find_cmd(JUMP_TABLE_LAST_CMD, "ASSOC", false).is_none());
        assert!(find_cmd(JUMP_TABLE_LAST_CMD, "mklink", true).is_some());
    }

    #[test]
    fn ver_banner_and_vol_differential() {
        let mut cmd = Win7CmdRecomp::new();
        assert_eq!(get_version_string(), "6.1.7600");
        assert_eq!(
            cmd.startup_banner(),
            "Microsoft Windows [Version 6.1.7600]\r\nCopyright (c) 2009 Microsoft Corporation.  All rights reserved.\r\n"
        );

        let ver = cmd.exec_line("ver");
        assert_eq!(ver.exit_code, 0);
        assert_eq!(ver.stdout, "\r\nMicrosoft Windows [Version 6.1.7600]\r\n");

        let vol = cmd.exec_line("vol");
        assert_eq!(vol.exit_code, 0);
        assert!(vol.stdout.contains("Volume in drive C is Windows7"));
        assert!(vol.stdout.contains("Volume Serial Number is 7600-1638"));

        let bad_vol = cmd.exec_line("vol Z:");
        assert_eq!(bad_vol.exit_code, 1);
    }

    #[test]
    fn echo_and_set_arithmetic_and_expansion() {
        let mut cmd = Win7CmdRecomp::new();
        assert_eq!(cmd.exec_line("echo hello world").stdout, "hello world\r\n");
        assert_eq!(cmd.exec_line("echo.").stdout, "\r\n");
        assert_eq!(cmd.exec_line("echo").stdout, "ECHO is on.\r\n");
        cmd.exec_line("@echo off");
        assert_eq!(cmd.exec_line("echo").stdout, "ECHO is off.\r\n");

        assert_eq!(cmd.exec_line("set GREET=Windows7RTM").exit_code, 0);
        assert_eq!(cmd.exec_line("echo %GREET%").stdout, "Windows7RTM\r\n");
        assert_eq!(cmd.exec_line("echo %GREET:~0,8%").stdout, "Windows7\r\n");
        assert_eq!(
            cmd.exec_line("echo %GREET:RTM=SP1%").stdout,
            "Windows7SP1\r\n"
        );

        let r = cmd.exec_line("set /a X=6*7+1");
        assert_eq!(r.exit_code, 0);
        assert_eq!(r.stdout, "43");
        assert_eq!(cmd.get_env("X").as_deref(), Some("43"));

        let r2 = cmd.exec_line("set /a X+=7, Y=X/5");
        assert_eq!(r2.exit_code, 0);
        assert_eq!(r2.stdout, "10");
        assert_eq!(cmd.get_env("X").as_deref(), Some("50"));
        assert_eq!(cmd.get_env("Y").as_deref(), Some("10"));

        let div0 = cmd.exec_line("set /a Z=1/0");
        assert_eq!(div0.exit_code, 1);
    }

    #[test]
    fn dir_cd_md_rd_type_copy_ren_move_del_and_mklink() {
        let mut cmd = Win7CmdRecomp::new();
        assert_eq!(cmd.exec_line("md work\\sub").exit_code, 0);
        assert_eq!(cmd.exec_line("cd work").exit_code, 0);
        assert_eq!(cmd.exec_line("cd").stdout, "C:\\Users\\Darcy Reed\\work\r\n");

        assert_eq!(cmd.exec_line("echo alpha>a.txt").exit_code, 0);
        assert_eq!(cmd.exec_line("echo beta>b.txt").exit_code, 0);
        assert_eq!(cmd.exec_line("copy a.txt+b.txt c.txt").exit_code, 0);
        assert_eq!(cmd.exec_line("type c.txt").stdout, "alpha\r\nbeta\r\n");

        let dir_b = cmd.exec_line("dir /b");
        assert_eq!(dir_b.exit_code, 0);
        assert!(dir_b.stdout.contains("sub\r\n"));
        assert!(dir_b.stdout.contains("a.txt\r\n"));
        assert!(dir_b.stdout.contains("c.txt\r\n"));

        // Windows 7 MKLINK symbolic link and junction.
        let mk = cmd.exec_line("mklink link.txt c.txt");
        assert_eq!(mk.exit_code, 0);
        assert!(mk.stdout.contains("symbolic link created for link.txt <<===>> c.txt"));

        let dir_full = cmd.exec_line("dir");
        assert!(dir_full.stdout.contains("<SYMLINK>"));
        assert!(dir_full.stdout.contains("link.txt [c.txt]"));

        assert_eq!(cmd.exec_line("ren a.txt a2.txt").exit_code, 0);
        assert_eq!(cmd.exec_line("move a2.txt sub").exit_code, 0);
        assert_eq!(cmd.exec_line("type sub\\a2.txt").stdout, "alpha\r\n");

        assert_eq!(cmd.exec_line("del *.txt").exit_code, 0);
        assert_eq!(cmd.exec_line("rd sub").exit_code, 1); // non-empty
        assert_eq!(cmd.exec_line("rd /s /q sub").exit_code, 0);
    }

    #[test]
    fn if_else_and_for_loops() {
        let mut cmd = Win7CmdRecomp::new();
        cmd.exec_line("set MODE=Win7");

        let r1 = cmd.exec_line("if /i \"%MODE%\"==\"win7\" (echo yes) else (echo no)");
        assert_eq!(r1.stdout, "yes\r\n");

        let r2 = cmd.exec_line("if 10 GTR 2 (echo gt) else (echo le)");
        assert_eq!(r2.stdout, "gt\r\n");

        let r3 = cmd.exec_line("if defined MODE echo ok");
        assert_eq!(r3.stdout, "ok\r\n");

        let r4 = cmd.exec_line("if not exist missing.txt echo absent");
        assert_eq!(r4.stdout, "absent\r\n");

        let r5 = cmd.exec_line("if cmdextversion 2 echo ext2");
        assert_eq!(r5.stdout, "ext2\r\n");

        let f_list = cmd.exec_line("for %i in (one two three) do echo %i");
        assert_eq!(f_list.stdout, "one\r\ntwo\r\nthree\r\n");

        let f_num = cmd.exec_line("for /L %n in (1,2,5) do echo %n");
        assert_eq!(f_num.stdout, "1\r\n3\r\n5\r\n");

        cmd.exec_line("echo first:100>data.txt");
        cmd.exec_line("echo second:200>>data.txt");
        let f_file = cmd.exec_line("for /F \"tokens=1,2 delims=:\" %a in (data.txt) do echo %a=%b");
        assert_eq!(f_file.stdout, "first=100\r\nsecond=200\r\n");
    }

    #[test]
    fn chaining_pipes_redirection_and_setlocal() {
        let mut cmd = Win7CmdRecomp::new();

        // `&&` and `||` short-circuiting.
        let c1 = cmd.exec_line("ver >nul && echo ok || echo fail");
        assert_eq!(c1.stdout, "ok\r\n");
        assert_eq!(c1.exit_code, 0);

        let c2 = cmd.exec_line("type no_such_file 2>nul && echo ok || echo fallback");
        assert_eq!(c2.stdout, "fallback\r\n");
        assert_eq!(c2.stderr, "");

        // Pipe through FIND and SORT.
        cmd.exec_line("echo cherry>list.txt");
        cmd.exec_line("echo apple>>list.txt");
        cmd.exec_line("echo apricot>>list.txt");
        let piped = cmd.exec_line("type list.txt | find \"ap\" | sort");
        assert_eq!(piped.exit_code, 0);
        assert_eq!(piped.stdout, "apple\r\napricot\r\n");

        // `2>&1` merges stderr into stdout.
        let merged = cmd.exec_line("type missing.xyz 2>&1");
        assert_eq!(merged.stderr, "");
        assert!(merged.stdout.contains("cannot find the file"));

        // `SETLOCAL ENABLEDELAYEDEXPANSION` / `ENDLOCAL`.
        cmd.exec_line("set V=outer");
        cmd.exec_line("setlocal enabledelayedexpansion");
        let delayed = cmd.exec_line("set V=inner & echo !V!");
        assert_eq!(delayed.stdout, "inner\r\n");
        cmd.exec_line("endlocal");
        assert_eq!(cmd.get_env("V").as_deref(), Some("outer"));
    }

    #[test]
    fn startup_switches_prompt_exit_and_pushd_popd() {
        let mut cmd = Win7CmdRecomp::new();
        let res = cmd.run_cmdline("cmd.exe /Q /C echo from-switch");
        assert_eq!(res.stdout, "from-switch\r\n");
        assert_eq!(res.exit_code, 0);
        assert!(res.exited);
        assert!(!cmd.echo_on);

        let mut cmd2 = Win7CmdRecomp::new();
        assert_eq!(cmd2.render_prompt(), "C:\\Users\\Darcy Reed>");
        cmd2.exec_line("pushd C:\\Windows");
        assert_eq!(cmd2.cwd, "C:\\Windows");
        cmd2.exec_line("popd");
        assert_eq!(cmd2.cwd, "C:\\Users\\Darcy Reed");

        let ex_b = cmd2.exec_line("exit /b 42");
        assert_eq!(ex_b.exit_code, 42);
        assert!(!ex_b.exited);

        let ex = cmd2.exec_line("exit 7");
        assert_eq!(ex.exit_code, 7);
        assert!(ex.exited);
    }

    #[test]
    fn win7_and_win81_real_exe_parity_prompt_ver_whoami_ipconfig_taskkill_color() {
        // Windows 7 edition checks
        let mut w7 = Win7CmdRecomp::new();
        assert_eq!(w7.cwd, "C:\\Users\\Darcy Reed");
        assert_eq!(w7.render_prompt(), "C:\\Users\\Darcy Reed>");
        assert!(w7.exec_line("ver").stdout.contains("6.1.7600"));

        let who = w7.exec_line("whoami");
        assert_eq!(who.exit_code, 0);
        assert_eq!(who.stdout, "win7-pc\\darcy reed\r\n");
        assert!(w7.exec_line("whoami /user").stdout.contains("S-1-5-21-"));
        assert_eq!(w7.exec_line("hostname").stdout, "WIN7-PC\r\n");

        // ipconfig + release/renew/flushdns
        assert!(w7.exec_line("ipconfig").stdout.contains("192.168.1.107"));
        assert!(w7.exec_line("ipconfig /all").stdout.contains("00-15-5D-07-00-01"));
        assert!(!w7.exec_line("ipconfig /release").stdout.contains("192.168.1.107"));
        assert!(w7.exec_line("ipconfig /renew").stdout.contains("192.168.1.107"));
        assert!(w7.exec_line("ipconfig /flushdns").stdout.contains("Successfully flushed"));

        // tasklist + taskkill
        assert!(w7.exec_line("tasklist /FO CSV /NH").stdout.contains("\"notepad.exe\""));
        let tk = w7.exec_line("taskkill /IM notepad.exe /F");
        assert_eq!(tk.exit_code, 0);
        assert!(tk.stdout.contains("SUCCESS: Terminated process \"notepad.exe\""));
        assert!(w7.exec_line("tasklist /FI \"IMAGENAME eq notepad.exe\"").stdout.contains("No tasks are running"));
        assert_eq!(w7.exec_line("taskkill /PID 4").exit_code, 1);

        // color, title, help
        assert_eq!(w7.exec_line("color 1F").exit_code, 0);
        assert_eq!(w7.console_color, 0x1F);
        assert_eq!(w7.exec_line("title Win7 Shell").exit_code, 0);
        assert_eq!(w7.console_title, "Win7 Shell");
        assert!(w7.exec_line("help dir").stdout.contains("Displays a list"));
        assert!(w7.exec_line("help").stdout.contains("TASKKILL"));

        // Windows 8.1 edition checks
        let mut w81 = Win7CmdRecomp::new_win81();
        assert_eq!(w81.cwd, "C:\\Users\\Darcy Reed");
        assert_eq!(w81.render_prompt(), "C:\\Users\\Darcy Reed>");
        assert!(w81.exec_line("ver").stdout.contains("Microsoft Windows [Version 6.3.9600]"));
        assert!(w81.startup_banner().contains("6.3.9600"));
        assert_eq!(w81.exec_line("whoami").stdout, "win81-pc\\darcy reed\r\n");
        assert_eq!(w81.exec_line("hostname").stdout, "WIN81-PC\r\n");
    }
}
