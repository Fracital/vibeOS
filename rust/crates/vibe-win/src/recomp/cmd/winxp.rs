//! Reassembled Windows XP SP3 Command Processor (`cmd.exe`, 389120 bytes, x86, entry `0x5046`).
//!
//! Extracted directly from the authentic Windows XP SP3 PE binary
//! (`5.1.2600.5512 (xpsp.080413-2111)`, image base `0x4AD00000`):
//! - 59-entry `JumpTable` at `0x4AD33BF0` (41 internal commands `0..=40`, 18 parser/operator
//!   entries `41..=58`), with authentic `FindCmd` extension gating (`CMD_FLAG_EXTCMD = 0x04`).
//! - Authentic `RT_VERSION` metadata and `RT_MESSAGETABLE` (183 entries, 12 blocks).
//! - Live `WinXpCmdRecomp` CLI interpreter driving built-in commands, variable expansion,
//!   pipes, redirection, conditional execution, and `FOR` loops.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

/// Authentic PE binary metadata (`winxp-cmd@winxp`).
pub const PE_FILE_NAME: &str = "cmd.exe";
pub const PE_ORIGINAL_FILENAME: &str = "Cmd.Exe";
pub const PE_IMAGE_BYTES: usize = 389_120;
pub const PE_IMAGE_BASE: u32 = 0x4AD0_0000;
pub const PE_ENTRY_RVA: u32 = 0x5046;
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_SECTION_COUNT: usize = 3;
pub const PE_IMPORT_DLL_COUNT: usize = 3;
pub const PE_FILE_VERSION: &str = "5.1.2600.5512 (xpsp.080413-2111)";
pub const PE_PRODUCT_VERSION: &str = "5.1.2600.5512";
pub const PE_WIN_VERSION_SHORT: &str = "5.1.2600";
pub const PE_DIALOG_COUNT: usize = 0;
pub const PE_MENU_COUNT: usize = 0;
pub const PE_ACCELERATOR_COUNT: usize = 0;
pub const PE_MESSAGETABLE_COUNT: usize = 183;

/// Windows XP SP3 `CMDEXTVERSION` (command extensions version 2).
pub const CMD_EXT_VERSION: u32 = 2;

/// `JumpTable` command flags from `0x4AD33BF8` (inspected via `FindCmd`).
pub const CMD_FLAG_NONE: u16 = 0x0000;
pub const CMD_FLAG_NO_DRIVE_CHECK: u16 = 0x0001;
pub const CMD_FLAG_NO_SWITCH_PARSE: u16 = 0x0002;
pub const CMD_FLAG_EXTCMD: u16 = 0x0004;

/// Maximum internal command index scanned by `FindCmd(40, ...)`.
pub const INTERNAL_CMD_MAX_INDEX: usize = 40;

/// Authentic `RT_MESSAGETABLE` message IDs extracted from `cmd.exe`.
pub const MSG_INCORRECT_PARAM: u32 = 9001;
pub const MSG_SYNTAX_INCORRECT: u32 = 9002;
pub const MSG_PRESS_ANY_KEY: u32 = 9003;
pub const MSG_BAD_PATH: u32 = 9006;
pub const MSG_NOT_RECOGNIZED: u32 = 9009;
pub const MSG_COPYRIGHT: u32 = 9012;
pub const MSG_FILES_COPIED: u32 = 9014;
pub const MSG_CURRENT_DATE: u32 = 9015;
pub const MSG_CURRENT_TIME: u32 = 9016;
pub const MSG_DIR_OF: u32 = 9017;
pub const MSG_ECHO_OFF: u32 = 9029;
pub const MSG_ECHO_ON: u32 = 9030;
pub const MSG_VERIFY_OFF: u32 = 9031;
pub const MSG_VERIFY_ON: u32 = 9032;
pub const MSG_UNEXPECTED: u32 = 9034;
pub const MSG_DUPLICATE_OR_NOT_FOUND: u32 = 9037;
pub const MSG_VERSION: u32 = 9040;
pub const MSG_VOL_SERIAL: u32 = 9051;
pub const MSG_ALREADY_EXISTS: u32 = 9052;
pub const MSG_VOL_NO_LABEL: u32 = 9054;
pub const MSG_VOL_LABEL: u32 = 9055;
pub const MSG_KEYS_ON: u32 = 9056;
pub const MSG_KEYS_OFF: u32 = 9057;
pub const MSG_CANNOT_FIND_FILE: u32 = 9059;
pub const MSG_FILES_MOVED: u32 = 9070;
pub const MSG_DIR_TAG: u32 = 9075;
pub const MSG_INVALID_SWITCH: u32 = 9077;
pub const MSG_FILES_SUMMARY: u32 = 9080;
pub const MSG_DIRS_SUMMARY: u32 = 9081;
pub const MSG_FILE_NOT_FOUND: u32 = 10001;
pub const MSG_COULD_NOT_FIND: u32 = 10002;
pub const MSG_MAX_SETLOCAL: u32 = 10012;
pub const MSG_CMD_DISABLED: u32 = 10025;

/// Authentic `RT_MESSAGETABLE` entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CmdMessageEntry {
    pub id: u32,
    pub text: &'static str,
}

/// Core `RT_MESSAGETABLE` entries embedded verbatim from Windows XP SP3 `cmd.exe`.
pub const MESSAGE_TABLE: &[CmdMessageEntry] = &[
    CmdMessageEntry {
        id: MSG_INCORRECT_PARAM,
        text: "An incorrect parameter was\r\nentered for the command.\r\n",
    },
    CmdMessageEntry {
        id: MSG_SYNTAX_INCORRECT,
        text: "The syntax of the command is incorrect.\r\n",
    },
    CmdMessageEntry {
        id: MSG_PRESS_ANY_KEY,
        text: "Press any key to continue . . . ",
    },
    CmdMessageEntry {
        id: MSG_BAD_PATH,
        text: "The system cannot accept the path\r\nor file name requested.\r\n",
    },
    CmdMessageEntry {
        id: MSG_NOT_RECOGNIZED,
        text: "'%1' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n",
    },
    CmdMessageEntry {
        id: MSG_COPYRIGHT,
        text: "(C) Copyright 1985-2001 Microsoft Corp.\r\n",
    },
    CmdMessageEntry {
        id: MSG_FILES_COPIED,
        text: "%1 file(s) copied.\r\n",
    },
    CmdMessageEntry {
        id: MSG_CURRENT_DATE,
        text: "The current date is: ",
    },
    CmdMessageEntry {
        id: MSG_CURRENT_TIME,
        text: "The current time is: ",
    },
    CmdMessageEntry {
        id: MSG_DIR_OF,
        text: " Directory of %1\r\n\r\n",
    },
    CmdMessageEntry {
        id: MSG_ECHO_OFF,
        text: "ECHO is off.\r\n",
    },
    CmdMessageEntry {
        id: MSG_ECHO_ON,
        text: "ECHO is on.\r\n",
    },
    CmdMessageEntry {
        id: MSG_VERIFY_OFF,
        text: "VERIFY is off.\r\n",
    },
    CmdMessageEntry {
        id: MSG_VERIFY_ON,
        text: "VERIFY is on.\r\n",
    },
    CmdMessageEntry {
        id: MSG_UNEXPECTED,
        text: "%1 was unexpected at this time.\r\n",
    },
    CmdMessageEntry {
        id: MSG_DUPLICATE_OR_NOT_FOUND,
        text: "A duplicate file name exists, or the file\r\ncannot be found.\r\n",
    },
    CmdMessageEntry {
        id: MSG_VERSION,
        text: "Microsoft Windows XP [Version %1]",
    },
    CmdMessageEntry {
        id: MSG_VOL_SERIAL,
        text: " Volume Serial Number is %1\r\n",
    },
    CmdMessageEntry {
        id: MSG_ALREADY_EXISTS,
        text: "A subdirectory or file %1 already exists.\r\n",
    },
    CmdMessageEntry {
        id: MSG_VOL_NO_LABEL,
        text: " Volume in drive %1 has no label.\r\n",
    },
    CmdMessageEntry {
        id: MSG_VOL_LABEL,
        text: " Volume in drive %1 is %2\r\n",
    },
    CmdMessageEntry {
        id: MSG_KEYS_ON,
        text: "KEYS is on.\r\n",
    },
    CmdMessageEntry {
        id: MSG_KEYS_OFF,
        text: "KEYS is off.\r\n",
    },
    CmdMessageEntry {
        id: MSG_CANNOT_FIND_FILE,
        text: "The system cannot find the file %1.\r\n",
    },
    CmdMessageEntry {
        id: MSG_FILES_MOVED,
        text: "%1 file(s) moved.\r\n",
    },
    CmdMessageEntry {
        id: MSG_DIR_TAG,
        text: "<DIR>       ",
    },
    CmdMessageEntry {
        id: MSG_INVALID_SWITCH,
        text: "Invalid switch - \"%1\".\r\n",
    },
    CmdMessageEntry {
        id: MSG_FILES_SUMMARY,
        text: "     %1 File(s) %2 bytes\r\n",
    },
    CmdMessageEntry {
        id: MSG_DIRS_SUMMARY,
        text: "     %1 Dir(s)  %2 bytes free\r\n",
    },
    CmdMessageEntry {
        id: MSG_FILE_NOT_FOUND,
        text: "File Not Found\r\n",
    },
    CmdMessageEntry {
        id: MSG_COULD_NOT_FIND,
        text: "Could Not Find %1\r\n",
    },
    CmdMessageEntry {
        id: MSG_MAX_SETLOCAL,
        text: "Maximum setlocal recursion level reached.\r\n",
    },
    CmdMessageEntry {
        id: MSG_CMD_DISABLED,
        text: "\r\nThe command prompt has been disabled by your administrator.\r\n\r\n",
    },
];

/// Looks up a message string by authentic `RT_MESSAGETABLE` ID.
pub fn lookup_message(id: u32) -> Option<&'static str> {
    MESSAGE_TABLE
        .iter()
        .find(|entry| entry.id == id)
        .map(|entry| entry.text)
}

/// Authentic `JumpTable` descriptor extracted from `cmd.exe` at `0x4AD33BF0`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct JumpTableEntry {
    pub index: usize,
    pub name: Option<&'static str>,
    pub handler_va: u32,
    pub handler_symbol: &'static str,
    pub flags: u16,
    pub help_msg_id: u32,
    pub ext_help_msg_id: u32,
    pub ext_help_count: u32,
}

/// Exact 59-entry `JumpTable` from Windows XP SP3 `cmd.exe` (`0x4AD33BF0`, stride 24 bytes).
pub const JUMP_TABLE: &[JumpTableEntry] = &[
    JumpTableEntry { index: 0, name: Some("DIR"), handler_va: 0x4AD1_04DC, handler_symbol: "_eDirectory@4", flags: 0x0000, help_msg_id: 9090, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 1, name: Some("ERASE"), handler_va: 0x4AD0_9193, handler_symbol: "_eDelete@4", flags: 0x0000, help_msg_id: 9089, ext_help_msg_id: 9133, ext_help_count: 0 },
    JumpTableEntry { index: 2, name: Some("DEL"), handler_va: 0x4AD0_9193, handler_symbol: "_eDelete@4", flags: 0x0000, help_msg_id: 9089, ext_help_msg_id: 9133, ext_help_count: 0 },
    JumpTableEntry { index: 3, name: Some("TYPE"), handler_va: 0x4AD1_0EF7, handler_symbol: "_eType@4", flags: 0x0002, help_msg_id: 9099, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 4, name: Some("COPY"), handler_va: 0x4AD0_C8F1, handler_symbol: "_eCopy@4", flags: 0x0001, help_msg_id: 9087, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 5, name: Some("CD"), handler_va: 0x4AD0_78E3, handler_symbol: "_eChdir@4", flags: 0x0001, help_msg_id: 9085, ext_help_msg_id: 9134, ext_help_count: 0 },
    JumpTableEntry { index: 6, name: Some("CHDIR"), handler_va: 0x4AD0_78E3, handler_symbol: "_eChdir@4", flags: 0x0001, help_msg_id: 9085, ext_help_msg_id: 9134, ext_help_count: 0 },
    JumpTableEntry { index: 7, name: Some("RENAME"), handler_va: 0x4AD1_BE7F, handler_symbol: "_eRename@4", flags: 0x0003, help_msg_id: 9096, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 8, name: Some("REN"), handler_va: 0x4AD1_BE7F, handler_symbol: "_eRename@4", flags: 0x0003, help_msg_id: 9096, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 9, name: Some("ECHO"), handler_va: 0x4AD0_894D, handler_symbol: "_eEcho@4", flags: 0x0000, help_msg_id: 9106, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 10, name: Some("SET"), handler_va: 0x4AD0_7D2A, handler_symbol: "_eSet@4", flags: 0x0000, help_msg_id: 9097, ext_help_msg_id: 9141, ext_help_count: 3 },
    JumpTableEntry { index: 11, name: Some("PAUSE"), handler_va: 0x4AD1_9599, handler_symbol: "_ePause@4", flags: 0x0000, help_msg_id: 9105, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 12, name: Some("DATE"), handler_va: 0x4AD0_B538, handler_symbol: "_eDate@4", flags: 0x0000, help_msg_id: 9088, ext_help_msg_id: 9136, ext_help_count: 0 },
    JumpTableEntry { index: 13, name: Some("TIME"), handler_va: 0x4AD0_B2EC, handler_symbol: "_eTime@4", flags: 0x0000, help_msg_id: 9098, ext_help_msg_id: 9137, ext_help_count: 0 },
    JumpTableEntry { index: 14, name: Some("PROMPT"), handler_va: 0x4AD1_A767, handler_symbol: "_ePrompt@4", flags: 0x0000, help_msg_id: 9094, ext_help_msg_id: 9138, ext_help_count: 0 },
    JumpTableEntry { index: 15, name: Some("MD"), handler_va: 0x4AD0_B21F, handler_symbol: "_eMkdir@4", flags: 0x0002, help_msg_id: 9092, ext_help_msg_id: 9135, ext_help_count: 0 },
    JumpTableEntry { index: 16, name: Some("MKDIR"), handler_va: 0x4AD0_B21F, handler_symbol: "_eMkdir@4", flags: 0x0002, help_msg_id: 9092, ext_help_msg_id: 9135, ext_help_count: 0 },
    JumpTableEntry { index: 17, name: Some("RD"), handler_va: 0x4AD0_D114, handler_symbol: "_eRmdir@4", flags: 0x0000, help_msg_id: 9095, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 18, name: Some("RMDIR"), handler_va: 0x4AD0_D114, handler_symbol: "_eRmdir@4", flags: 0x0000, help_msg_id: 9095, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 19, name: Some("PATH"), handler_va: 0x4AD1_AA95, handler_symbol: "_ePath@4", flags: 0x0000, help_msg_id: 9093, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 20, name: Some("GOTO"), handler_va: 0x4AD0_A20E, handler_symbol: "_eGoto@4", flags: 0x0000, help_msg_id: 9107, ext_help_msg_id: 9145, ext_help_count: 0 },
    JumpTableEntry { index: 21, name: Some("SHIFT"), handler_va: 0x4AD1_94CD, handler_symbol: "_eShift@4", flags: 0x0000, help_msg_id: 9108, ext_help_msg_id: 9146, ext_help_count: 0 },
    JumpTableEntry { index: 22, name: Some("CLS"), handler_va: 0x4AD1_CFEE, handler_symbol: "_eCls@4", flags: 0x0002, help_msg_id: 9086, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 23, name: Some("CALL"), handler_va: 0x4AD0_703D, handler_symbol: "_eCall@4", flags: 0x0000, help_msg_id: 9103, ext_help_msg_id: 9147, ext_help_count: 1 },
    JumpTableEntry { index: 24, name: Some("VERIFY"), handler_va: 0x4AD1_D1BC, handler_symbol: "_eVerify@4", flags: 0x0002, help_msg_id: 9101, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 25, name: Some("VER"), handler_va: 0x4AD1_BE9A, handler_symbol: "_eVersion@4", flags: 0x0002, help_msg_id: 9100, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 26, name: Some("VOL"), handler_va: 0x4AD1_C09D, handler_symbol: "_eVolume@4", flags: 0x0002, help_msg_id: 9102, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 27, name: Some("EXIT"), handler_va: 0x4AD0_D91B, handler_symbol: "_eExit@4", flags: 0x0000, help_msg_id: 9091, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 28, name: Some("SETLOCAL"), handler_va: 0x4AD0_7E4B, handler_symbol: "_eSetlocal@4", flags: 0x0000, help_msg_id: 10004, ext_help_msg_id: 9149, ext_help_count: 0 },
    JumpTableEntry { index: 29, name: Some("ENDLOCAL"), handler_va: 0x4AD0_7187, handler_symbol: "_eEndlocal@4", flags: 0x0000, help_msg_id: 10005, ext_help_msg_id: 9150, ext_help_count: 0 },
    JumpTableEntry { index: 30, name: Some("TITLE"), handler_va: 0x4AD0_A882, handler_symbol: "_eTitle@4", flags: 0x0000, help_msg_id: 10006, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 31, name: Some("START"), handler_va: 0x4AD0_9558, handler_symbol: "_eStart@4", flags: 0x0000, help_msg_id: 9111, ext_help_msg_id: 9151, ext_help_count: 0 },
    JumpTableEntry { index: 32, name: Some("DPATH"), handler_va: 0x4AD1_AAC8, handler_symbol: "_eAppend@4", flags: 0x0000, help_msg_id: 10007, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 33, name: Some("KEYS"), handler_va: 0x4AD1_C0C2, handler_symbol: "_eKeys@4", flags: 0x0002, help_msg_id: 9159, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 34, name: Some("MOVE"), handler_va: 0x4AD0_B80C, handler_symbol: "_eMove@4", flags: 0x0001, help_msg_id: 10008, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 35, name: Some("PUSHD"), handler_va: 0x4AD0_9D70, handler_symbol: "_ePushDir@4", flags: 0x0003, help_msg_id: 10009, ext_help_msg_id: 9139, ext_help_count: 0 },
    JumpTableEntry { index: 36, name: Some("POPD"), handler_va: 0x4AD0_4105, handler_symbol: "_ePopDir@4", flags: 0x0003, help_msg_id: 10010, ext_help_msg_id: 9140, ext_help_count: 0 },
    JumpTableEntry { index: 37, name: Some("ASSOC"), handler_va: 0x4AD1_B9C5, handler_symbol: "_eAssoc@4", flags: 0x0004, help_msg_id: 0, ext_help_msg_id: 9122, ext_help_count: 0 },
    JumpTableEntry { index: 38, name: Some("FTYPE"), handler_va: 0x4AD1_B9F6, handler_symbol: "_eFType@4", flags: 0x0004, help_msg_id: 0, ext_help_msg_id: 9124, ext_help_count: 0 },
    JumpTableEntry { index: 39, name: Some("BREAK"), handler_va: 0x4AD1_9409, handler_symbol: "_eNot@4", flags: 0x0000, help_msg_id: 9112, ext_help_msg_id: 9152, ext_help_count: 0 },
    JumpTableEntry { index: 40, name: Some("COLOR"), handler_va: 0x4AD1_D0FA, handler_symbol: "_eColor@4", flags: 0x0004, help_msg_id: 0, ext_help_msg_id: 10019, ext_help_count: 0 },
    JumpTableEntry { index: 41, name: Some("FOR"), handler_va: 0x4AD0_81C7, handler_symbol: "_eFor@4", flags: 0x0000, help_msg_id: 9110, ext_help_msg_id: 9153, ext_help_count: 3 },
    JumpTableEntry { index: 42, name: Some("IF"), handler_va: 0x4AD0_82C9, handler_symbol: "_eIf@4", flags: 0x0000, help_msg_id: 9109, ext_help_msg_id: 9157, ext_help_count: 1 },
    JumpTableEntry { index: 43, name: Some("REM"), handler_va: 0x0000_0000, handler_symbol: "NULL", flags: 0x0000, help_msg_id: 9104, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 44, name: None, handler_va: 0x4AD0_818B, handler_symbol: "_eComSep@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 45, name: None, handler_va: 0x4AD0_818B, handler_symbol: "_eComSep@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 46, name: None, handler_va: 0x4AD1_CB7B, handler_symbol: "_eOr@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 47, name: None, handler_va: 0x4AD1_CBAB, handler_symbol: "_eAnd@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 48, name: None, handler_va: 0x4AD0_5767, handler_symbol: "_ePipe@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 49, name: None, handler_va: 0x4AD0_813A, handler_symbol: "_eParen@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 50, name: Some("CMDEXTVERSION"), handler_va: 0x4AD1_93BF, handler_symbol: "_eCmdExtVer@4", flags: 0x0004, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 51, name: Some("ERRORLEVEL"), handler_va: 0x4AD1_9391, handler_symbol: "_eErrorLevel@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 52, name: Some("DEFINED"), handler_va: 0x4AD1_93EA, handler_symbol: "_eDefined@4", flags: 0x0004, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 53, name: Some("EXIST"), handler_va: 0x4AD0_CD4B, handler_symbol: "_eExist@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 54, name: Some("NOT"), handler_va: 0x4AD1_9409, handler_symbol: "_eNot@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 55, name: None, handler_va: 0x4AD0_A752, handler_symbol: "_eStrCmp@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 56, name: None, handler_va: 0x4AD1_9413, handler_symbol: "_eGenCmp@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 57, name: None, handler_va: 0x4AD0_813A, handler_symbol: "_eParen@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
    JumpTableEntry { index: 58, name: None, handler_va: 0x4AD1_E193, handler_symbol: "_eSpecialHelp@4", flags: 0x0000, help_msg_id: 0, ext_help_msg_id: 0, ext_help_count: 0 },
];

/// Mirrors `_FindCmd@12`: scans `JUMP_TABLE[0..=max_index]` case-insensitively and skips
/// `CMD_FLAG_EXTCMD` entries when command extensions are disabled.
pub fn find_cmd(max_index: usize, name: &str, extensions_enabled: bool) -> Option<&'static JumpTableEntry> {
    let limit = max_index.min(JUMP_TABLE.len().saturating_sub(1));
    for entry in &JUMP_TABLE[..=limit] {
        let Some(cmd_name) = entry.name else {
            continue;
        };
        if (entry.flags & CMD_FLAG_EXTCMD) != 0 && !extensions_enabled {
            continue;
        }
        if cmd_name.eq_ignore_ascii_case(name) {
            return Some(entry);
        }
    }
    None
}

/// Formats `MSG_VERSION` (`0x2350`) with `PE_WIN_VERSION_SHORT` (`5.1.2600`).
pub fn version_line() -> String {
    format!("Microsoft Windows XP [Version {PE_WIN_VERSION_SHORT}]")
}

/// Authentic interactive startup banner (`MSG 9040` + `MSG 9012`).
pub fn startup_banner() -> String {
    format!(
        "{}\r\n(C) Copyright 1985-2001 Microsoft Corp.\r\n\r\n",
        version_line()
    )
}

/// Output captured from a single `WinXpCmdRecomp` execution.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CmdExecResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub exited: bool,
}

/// Entry in the in-memory virtual filesystem used by `WinXpCmdRecomp`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VfsNode {
    pub is_dir: bool,
    pub content: Vec<u8>,
    pub modified: String,
}

impl VfsNode {
    pub fn dir(modified: impl Into<String>) -> Self {
        Self {
            is_dir: true,
            content: Vec::new(),
            modified: modified.into(),
        }
    }

    pub fn file(content: impl Into<Vec<u8>>, modified: impl Into<String>) -> Self {
        Self {
            is_dir: false,
            content: content.into(),
            modified: modified.into(),
        }
    }
}

#[derive(Clone, Debug)]
struct LocalScope {
    env: BTreeMap<String, (String, String)>,
    cwd: String,
    extensions_enabled: bool,
    delayed_expansion: bool,
}

#[derive(Clone, Debug)]
struct Redirection {
    stdout_path: Option<(String, bool)>,
    stderr_path: Option<(String, bool)>,
    stderr_to_stdout: bool,
    stdout_to_stderr: bool,
    stdin_path: Option<String>,
}

impl Default for Redirection {
    fn default() -> Self {
        Self {
            stdout_path: None,
            stderr_path: None,
            stderr_to_stdout: false,
            stdout_to_stderr: false,
            stdin_path: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct WinXpProcess {
    image_name: String,
    pid: u32,
    session_name: String,
    session_num: u32,
    mem_kb: u64,
}

#[derive(Clone, Debug)]
struct WinXpAdapterState {
    name: String,
    description: String,
    mac_address: String,
    dhcp_enabled: bool,
    ipv4_address: String,
    subnet_mask: String,
    default_gateway: String,
    dhcp_server: String,
    dns_server: String,
    ipv4_released: bool,
}

impl Default for WinXpAdapterState {
    fn default() -> Self {
        Self {
            name: "Local Area Connection".to_string(),
            description: "Intel(R) PRO/1000 MT Desktop Adapter".to_string(),
            mac_address: "00-15-5D-01-02-03".to_string(),
            dhcp_enabled: true,
            ipv4_address: "10.0.2.15".to_string(),
            subnet_mask: "255.255.255.0".to_string(),
            default_gateway: "10.0.2.2".to_string(),
            dhcp_server: "10.0.2.2".to_string(),
            dns_server: "10.0.2.3".to_string(),
            ipv4_released: false,
        }
    }
}

fn default_winxp_processes() -> Vec<WinXpProcess> {
    [
        ("System Idle Process", 0, "Console", 0, 16),
        ("System", 4, "Console", 0, 236),
        ("smss.exe", 368, "Console", 0, 384),
        ("csrss.exe", 424, "Console", 0, 3_412),
        ("winlogon.exe", 448, "Console", 0, 4_280),
        ("services.exe", 492, "Console", 0, 3_120),
        ("lsass.exe", 504, "Console", 0, 5_640),
        ("svchost.exe", 668, "Console", 0, 4_892),
        ("explorer.exe", 1420, "Console", 0, 18_432),
        ("cmd.exe", 1804, "Console", 0, 2_680),
        ("notepad.exe", 2048, "Console", 0, 3_120),
    ]
    .into_iter()
    .map(|(name, pid, sess, snum, mem_kb)| WinXpProcess {
        image_name: name.to_string(),
        pid,
        session_name: sess.to_string(),
        session_num: snum,
        mem_kb,
    })
    .collect()
}

/// Reassembled Windows XP SP3 `cmd.exe` shell state machine.
#[derive(Clone, Debug)]
pub struct WinXpCmdRecomp {
    /// Case-insensitive env map: uppercase key -> (original key, value).
    env: BTreeMap<String, (String, String)>,
    /// Case-insensitive VFS map: uppercase normalized Windows path -> node.
    vfs: BTreeMap<String, (String, VfsNode)>,
    pub cwd: String,
    pub volume_label: String,
    pub volume_serial: String,
    pub free_bytes: u64,
    pub echo_on: bool,
    pub verify_on: bool,
    pub keys_on: bool,
    pub extensions_enabled: bool,
    pub delayed_expansion: bool,
    pub errorlevel: i32,
    pub exited: bool,
    pub exit_code: i32,
    pub title: String,
    pub color: u8,
    pub cleared_count: usize,
    pub date_str: String,
    pub time_str: String,
    pub cmd_line: String,
    dir_stack: Vec<String>,
    local_stack: Vec<LocalScope>,
    assoc_map: BTreeMap<String, String>,
    ftype_map: BTreeMap<String, String>,
    rng_state: u32,
    processes: Vec<WinXpProcess>,
    adapter: WinXpAdapterState,
}

impl Default for WinXpCmdRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpCmdRecomp {
    /// Creates a new Windows XP SP3 `cmd.exe` instance with default XP environment and filesystem.
    pub fn new() -> Self {
        let mut sh = Self {
            env: BTreeMap::new(),
            vfs: BTreeMap::new(),
            cwd: "C:\\Documents and Settings\\user".to_string(),
            volume_label: String::new(),
            volume_serial: "A4B2-5126".to_string(),
            free_bytes: 10_737_418_240,
            echo_on: true,
            verify_on: false,
            keys_on: false,
            extensions_enabled: true,
            delayed_expansion: false,
            errorlevel: 0,
            exited: false,
            exit_code: 0,
            title: "C:\\WINDOWS\\system32\\cmd.exe".to_string(),
            color: 0x07,
            cleared_count: 0,
            date_str: "Mon 04/14/2008".to_string(),
            time_str: "12:00:00.00".to_string(),
            cmd_line: "C:\\WINDOWS\\system32\\cmd.exe".to_string(),
            dir_stack: Vec::new(),
            local_stack: Vec::new(),
            assoc_map: BTreeMap::new(),
            ftype_map: BTreeMap::new(),
            rng_state: 0x5126_0055,
            processes: default_winxp_processes(),
            adapter: WinXpAdapterState::default(),
        };

        sh.set_env("COMSPEC", "C:\\WINDOWS\\system32\\cmd.exe");
        sh.set_env("OS", "Windows_NT");
        sh.set_env("PATH", "C:\\WINDOWS\\system32;C:\\WINDOWS;C:\\WINDOWS\\System32\\Wbem");
        sh.set_env("PATHEXT", ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH");
        sh.set_env("PROMPT", "$P$G");
        sh.set_env("SYSTEMDRIVE", "C:");
        sh.set_env("SYSTEMROOT", "C:\\WINDOWS");
        sh.set_env("WINDIR", "C:\\WINDOWS");
        sh.set_env("HOMEDRIVE", "C:");
        sh.set_env("HOMEPATH", "\\Documents and Settings\\user");
        sh.set_env("USERPROFILE", "C:\\Documents and Settings\\user");
        sh.set_env("TEMP", "C:\\Documents and Settings\\user\\Local Settings\\Temp");
        sh.set_env("TMP", "C:\\Documents and Settings\\user\\Local Settings\\Temp");
        sh.set_env("USERNAME", "user");
        sh.set_env("COMPUTERNAME", "WINXP-PC");
        sh.set_env("USERDOMAIN", "WINXP-PC");

        sh.assoc_map.insert(".TXT".to_string(), "txtfile".to_string());
        sh.assoc_map.insert(".BAT".to_string(), "batfile".to_string());
        sh.assoc_map.insert(".CMD".to_string(), "cmdfile".to_string());
        sh.ftype_map.insert(
            "txtfile".to_string(),
            "%SystemRoot%\\system32\\NOTEPAD.EXE %1".to_string(),
        );
        sh.ftype_map.insert("batfile".to_string(), "\"%1\" %*".to_string());
        sh.ftype_map.insert("cmdfile".to_string(), "\"%1\" %*".to_string());

        sh.mkdir_p("C:\\");
        sh.mkdir_p("C:\\Program Files");
        sh.mkdir_p("C:\\WINDOWS");
        sh.mkdir_p("C:\\WINDOWS\\system32");
        sh.mkdir_p("C:\\Documents and Settings");
        sh.mkdir_p("C:\\Documents and Settings\\user");
        sh.mkdir_p("C:\\Documents and Settings\\user\\Desktop");
        sh.mkdir_p("C:\\Documents and Settings\\user\\My Documents");
        sh.mkdir_p("C:\\Documents and Settings\\user\\Downloads");
        sh.write_file(
            "C:\\WINDOWS\\system32\\cmd.exe",
            b"MZ\x90\x00".to_vec(),
            "04/14/2008  12:00 AM",
        );
        sh
    }

    pub fn set_env(&mut self, key: &str, val: &str) {
        let upper = key.to_ascii_uppercase();
        if val.is_empty() {
            self.env.remove(&upper);
        } else {
            self.env.insert(upper, (key.to_string(), val.to_string()));
        }
    }

    pub fn get_env(&self, key: &str) -> Option<String> {
        let upper = key.to_ascii_uppercase();
        if let Some((_, val)) = self.env.get(&upper) {
            return Some(val.clone());
        }
        if self.extensions_enabled {
            match upper.as_str() {
                "CD" => return Some(self.cwd.clone()),
                "DATE" => return Some(self.date_str.clone()),
                "TIME" => return Some(self.time_str.clone()),
                "ERRORLEVEL" => return Some(self.errorlevel.to_string()),
                "CMDEXTVERSION" => return Some(CMD_EXT_VERSION.to_string()),
                "CMDCMDLINE" => return Some(self.cmd_line.clone()),
                "RANDOM" => return Some(((self.rng_state >> 16) & 0x7FFF).to_string()),
                _ => {}
            }
        }
        None
    }

    pub fn mkdir_p(&mut self, path: &str) {
        let norm = self.resolve_path(path);
        let mut cur = String::new();
        for (i, part) in norm.split('\\').enumerate() {
            if i == 0 {
                cur.push_str(part);
                cur.push('\\');
            } else if !part.is_empty() {
                if !cur.ends_with('\\') {
                    cur.push('\\');
                }
                cur.push_str(part);
            }
            let key = cur.to_ascii_uppercase();
            self.vfs
                .entry(key)
                .or_insert_with(|| (cur.clone(), VfsNode::dir("04/14/2008  12:00 AM")));
        }
    }

    pub fn write_file(&mut self, path: &str, content: Vec<u8>, modified: &str) {
        let norm = self.resolve_path(path);
        if let Some(parent) = parent_dir(&norm) {
            self.mkdir_p(&parent);
        }
        let key = norm.to_ascii_uppercase();
        self.vfs
            .insert(key, (norm, VfsNode::file(content, modified)));
    }

    pub fn read_file(&self, path: &str) -> Option<&[u8]> {
        let norm = self.resolve_path(path);
        let key = norm.to_ascii_uppercase();
        self.vfs
            .get(&key)
            .filter(|(_, node)| !node.is_dir)
            .map(|(_, node)| node.content.as_slice())
    }

    pub fn exists(&self, path: &str) -> bool {
        let norm = self.resolve_path(path);
        if norm.contains('*') || norm.contains('?') {
            return !self.glob_matches(&norm).is_empty();
        }
        let key = norm.to_ascii_uppercase();
        self.vfs.contains_key(&key)
    }

    pub fn is_dir(&self, path: &str) -> bool {
        let norm = self.resolve_path(path);
        let key = norm.to_ascii_uppercase();
        self.vfs.get(&key).map(|(_, n)| n.is_dir).unwrap_or(false)
    }

    /// Formats the active `PROMPT` string using authentic XP `$` codes (`MSG 9094`).
    pub fn format_prompt(&self) -> String {
        let tmpl = self.get_env("PROMPT").unwrap_or_else(|| "$P$G".to_string());
        let mut out = String::new();
        let mut chars = tmpl.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '$' {
                match chars.next().map(|n| n.to_ascii_uppercase()) {
                    Some('A') => out.push('&'),
                    Some('B') => out.push('|'),
                    Some('C') => out.push('('),
                    Some('D') => out.push_str(&self.date_str),
                    Some('E') => out.push('\x1B'),
                    Some('F') => out.push(')'),
                    Some('G') => out.push('>'),
                    Some('H') => {
                        out.pop();
                    }
                    Some('L') => out.push('<'),
                    Some('N') => out.push(self.cwd.chars().next().unwrap_or('C')),
                    Some('P') => out.push_str(&self.cwd),
                    Some('Q') => out.push('='),
                    Some('S') => out.push(' '),
                    Some('T') => out.push_str(&self.time_str),
                    Some('V') => out.push_str(&version_line()),
                    Some('_') => out.push_str("\r\n"),
                    Some('$') => out.push('$'),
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

    /// Executes `cmd.exe` command-line switches (`/C`, `/K`, `/Q`, `/E:ON|OFF`, `/V:ON|OFF`, `/D`, `/S`, `/X`, `/Y`, `/R`).
    pub fn run_cmdline(&mut self, args: &str) -> CmdExecResult {
        self.cmd_line = format!("cmd.exe {args}");
        let mut rest = args.trim_start();
        let mut single_cmd = false;
        let mut stay_open = false;

        loop {
            if !rest.starts_with('/') {
                break;
            }
            let bytes = rest.as_bytes();
            if bytes.len() < 2 {
                break;
            }
            let sw = (bytes[1] as char).to_ascii_uppercase();
            match sw {
                'C' | 'R' => {
                    single_cmd = true;
                    rest = rest[2..].trim_start();
                    break;
                }
                'K' => {
                    stay_open = true;
                    rest = rest[2..].trim_start();
                    break;
                }
                'Q' => {
                    self.echo_on = false;
                    rest = rest[2..].trim_start();
                }
                'D' | 'A' | 'U' | 'S' => {
                    rest = rest[2..].trim_start();
                }
                'X' => {
                    self.extensions_enabled = true;
                    rest = rest[2..].trim_start();
                }
                'Y' => {
                    self.extensions_enabled = false;
                    rest = rest[2..].trim_start();
                }
                'E' | 'V' | 'F' | 'T' => {
                    let next_ws = rest.find(char::is_whitespace).unwrap_or(rest.len());
                    let tok = &rest[..next_ws];
                    let upper = tok.to_ascii_uppercase();
                    if upper == "/E:ON" {
                        self.extensions_enabled = true;
                    } else if upper == "/E:OFF" {
                        self.extensions_enabled = false;
                    } else if upper == "/V:ON" {
                        self.delayed_expansion = true;
                    } else if upper == "/V:OFF" {
                        self.delayed_expansion = false;
                    }
                    rest = rest[next_ws..].trim_start();
                }
                _ => {
                    let next_ws = rest.find(char::is_whitespace).unwrap_or(rest.len());
                    rest = rest[next_ws..].trim_start();
                }
            }
        }

        if single_cmd || stay_open {
            let cmd = strip_outer_quotes_cmd(rest);
            let mut res = self.exec_line(cmd);
            if single_cmd {
                self.exited = true;
                self.exit_code = res.exit_code;
                res.exited = true;
            }
            res
        } else {
            CmdExecResult {
                stdout: startup_banner(),
                stderr: String::new(),
                exit_code: 0,
                exited: false,
            }
        }
    }

    /// Executes one command line (supporting `&`, `&&`, `||`, `|`, parentheses, and redirection).
    pub fn exec_line(&mut self, line: &str) -> CmdExecResult {
        self.exec_line_with_stdin(line, "")
    }

    pub fn exec_line_with_stdin(&mut self, line: &str, stdin: &str) -> CmdExecResult {
        let mut out = String::new();
        let mut err = String::new();
        let expanded = self.expand_percent_vars(line);
        let code = self.eval_compound(&expanded, stdin, &mut out, &mut err);
        self.errorlevel = code;
        CmdExecResult {
            stdout: out,
            stderr: err,
            exit_code: code,
            exited: self.exited,
        }
    }

    fn eval_compound(
        &mut self,
        input: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return self.errorlevel;
        }
        // Strip leading '@' silent prefix.
        let trimmed = trimmed.strip_prefix('@').map(str::trim_start).unwrap_or(trimmed);
        if trimmed.is_empty() {
            return self.errorlevel;
        }
        // Check top-level REM before splitting operators (authentic cmd.exe behavior).
        if is_rem_line(trimmed) {
            return 0;
        }

        // Split on top-level &, &&, || (outside quotes and parentheses, not escaped by ^).
        let parts = split_compound_ops(trimmed);
        if parts.len() > 1 {
            let mut last_code = 0;
            for (op, segment) in parts {
                if self.exited {
                    break;
                }
                let run = match op {
                    CompoundOp::First | CompoundOp::Seq => true,
                    CompoundOp::And => last_code == 0,
                    CompoundOp::Or => last_code != 0,
                };
                if run {
                    last_code = self.eval_compound(&segment, stdin, stdout, stderr);
                    self.errorlevel = last_code;
                }
            }
            return last_code;
        }

        // Check if this is an IF or FOR statement before splitting pipes so DO / body handles its own pipes.
        let first_word = first_command_word(trimmed);
        if first_word.eq_ignore_ascii_case("IF") {
            return self.exec_if(trimmed, stdin, stdout, stderr);
        }
        if first_word.eq_ignore_ascii_case("FOR") {
            return self.exec_for(trimmed, stdin, stdout, stderr);
        }

        // Split top-level pipes `|`.
        let stages = split_pipes(trimmed);
        if stages.len() > 1 {
            let mut pipe_in = stdin.to_string();
            let mut last_code = 0;
            for (idx, stage) in stages.iter().enumerate() {
                let is_last = idx + 1 == stages.len();
                let mut stage_out = String::new();
                let mut stage_err = String::new();
                last_code = self.eval_compound(stage, &pipe_in, &mut stage_out, &mut stage_err);
                stderr.push_str(&stage_err);
                if is_last {
                    stdout.push_str(&stage_out);
                } else {
                    pipe_in = stage_out;
                }
            }
            return last_code;
        }

        // Parenthesized block `( ... )` with optional trailing redirection.
        if trimmed.starts_with('(') {
            if let Some((inner, tail)) = extract_paren_block(trimmed) {
                let (clean_tail, redir) = parse_redirections(tail);
                if clean_tail.trim().is_empty() {
                    return self.exec_with_redir(&redir, stdin, stdout, stderr, |sh, s_in, s_out, s_err| {
                        let mut code = 0;
                        for subline in inner.lines() {
                            if sh.exited {
                                break;
                            }
                            code = sh.eval_compound(subline, s_in, s_out, s_err);
                            sh.errorlevel = code;
                        }
                        code
                    });
                }
            }
        }

        self.exec_simple(trimmed, stdin, stdout, stderr)
    }

    fn exec_simple(
        &mut self,
        raw: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let line = if self.delayed_expansion {
            self.expand_delayed_vars(raw)
        } else {
            raw.to_string()
        };
        let (clean_cmd, redir) = parse_redirections(&line);
        let cmd_str = clean_cmd.trim();
        if cmd_str.is_empty() {
            return 0;
        }

        self.exec_with_redir(&redir, stdin, stdout, stderr, |sh, s_in, s_out, s_err| {
            sh.dispatch_builtin(cmd_str, s_in, s_out, s_err)
        })
    }

    fn exec_with_redir<F>(
        &mut self,
        redir: &Redirection,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
        f: F,
    ) -> i32
    where
        F: FnOnce(&mut Self, &str, &mut String, &mut String) -> i32,
    {
        let effective_stdin = if let Some(ref in_path) = redir.stdin_path {
            match self.read_file(in_path) {
                Some(bytes) => String::from_utf8_lossy(bytes).into_owned(),
                None => {
                    stderr.push_str(&format!(
                        "The system cannot find the file specified.\r\n"
                    ));
                    return 1;
                }
            }
        } else {
            stdin.to_string()
        };

        let mut local_out = String::new();
        let mut local_err = String::new();
        let code = f(self, &effective_stdin, &mut local_out, &mut local_err);

        if redir.stderr_to_stdout {
            local_out.push_str(&local_err);
            local_err.clear();
        }
        if redir.stdout_to_stderr {
            local_err.push_str(&local_out);
            local_out.clear();
        }

        if let Some((ref path, append)) = redir.stdout_path {
            if !path.eq_ignore_ascii_case("NUL") {
                self.write_redir_file(path, local_out.as_bytes(), append);
            }
        } else {
            stdout.push_str(&local_out);
        }

        if let Some((ref path, append)) = redir.stderr_path {
            if !path.eq_ignore_ascii_case("NUL") {
                self.write_redir_file(path, local_err.as_bytes(), append);
            }
        } else {
            stderr.push_str(&local_err);
        }

        code
    }

    fn write_redir_file(&mut self, path: &str, bytes: &[u8], append: bool) {
        let mut buf = if append {
            self.read_file(path).map(|b| b.to_vec()).unwrap_or_default()
        } else {
            Vec::new()
        };
        buf.extend_from_slice(bytes);
        self.write_file(path, buf, "04/14/2008  12:00 AM");
    }

    fn dispatch_builtin(
        &mut self,
        cmd_str: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        // Drive letter switch (e.g. `C:`).
        if cmd_str.len() == 2 && cmd_str.as_bytes()[1] == b':' && cmd_str.as_bytes()[0].is_ascii_alphabetic() {
            let drv = (cmd_str.as_bytes()[0] as char).to_ascii_uppercase();
            if drv == 'C' {
                return 0;
            }
            stderr.push_str("The system cannot find the drive specified.\r\n");
            return 1;
        }

        // Special ECHO delimiter syntax: `echo.`, `echo:`, `echo/`, `echo+`, `echo;`, `echo,`
        let (verb, rest) = split_command_verb(cmd_str);
        if verb.eq_ignore_ascii_case("ECHO") {
            return self.cmd_echo(rest, stdout);
        }
        if verb.eq_ignore_ascii_case("REM") {
            return 0;
        }

        // Consult authentic JumpTable (`FindCmd(40, ...)`).
        if let Some(entry) = find_cmd(INTERNAL_CMD_MAX_INDEX, verb, self.extensions_enabled) {
            return match entry.index {
                0 => self.cmd_dir(rest, stdout, stderr),
                1 | 2 => self.cmd_del(rest, stderr),
                3 => self.cmd_type(rest, stdout, stderr),
                4 => self.cmd_copy(rest, stdout, stderr),
                5 | 6 => self.cmd_cd(rest, stdout, stderr),
                7 | 8 => self.cmd_ren(rest, stderr),
                9 => self.cmd_echo(rest, stdout),
                10 => self.cmd_set(rest, stdout, stderr),
                11 => {
                    stdout.push_str("Press any key to continue . . . \r\n");
                    0
                }
                12 => self.cmd_date(rest, stdout),
                13 => self.cmd_time(rest, stdout),
                14 => self.cmd_prompt(rest),
                15 | 16 => self.cmd_mkdir(rest, stderr),
                17 | 18 => self.cmd_rmdir(rest, stderr),
                19 => self.cmd_path(rest, stdout),
                20 | 21 | 23 | 31 | 32 | 39 => 0,
                22 => {
                    self.cleared_count += 1;
                    0
                }
                24 => self.cmd_verify(rest, stdout),
                25 => self.cmd_ver(stdout),
                26 => self.cmd_vol(rest, stdout, stderr),
                27 => self.cmd_exit(rest),
                28 => self.cmd_setlocal(rest, stderr),
                29 => self.cmd_endlocal(),
                30 => {
                    self.title = rest.trim().to_string();
                    0
                }
                33 => self.cmd_keys(rest, stdout),
                34 => self.cmd_move(rest, stdout, stderr),
                35 => self.cmd_pushd(rest, stdout, stderr),
                36 => self.cmd_popd(stderr),
                37 => self.cmd_assoc(rest, stdout, stderr),
                38 => self.cmd_ftype(rest, stdout, stderr),
                40 => self.cmd_color(rest),
                _ => 0,
            };
        }

        // Standard Windows XP console filter utilities commonly used with pipes.
        if verb.eq_ignore_ascii_case("FIND") {
            return self.cmd_find(rest, stdin, stdout, stderr);
        }
        if verb.eq_ignore_ascii_case("SORT") {
            return self.cmd_sort(rest, stdin, stdout, stderr);
        }
        if verb.eq_ignore_ascii_case("MORE") {
            stdout.push_str(stdin);
            return 0;
        }
        if verb.eq_ignore_ascii_case("WHOAMI") || verb.eq_ignore_ascii_case("WHOAMI.EXE") {
            return self.cmd_whoami(rest, stdout);
        }
        if verb.eq_ignore_ascii_case("HOSTNAME") || verb.eq_ignore_ascii_case("HOSTNAME.EXE") {
            let host = self
                .get_env("COMPUTERNAME")
                .unwrap_or_else(|| "WINXP-PC".to_string());
            stdout.push_str(&format!("{host}\r\n"));
            return 0;
        }
        if verb.eq_ignore_ascii_case("IPCONFIG") || verb.eq_ignore_ascii_case("IPCONFIG.EXE") {
            return self.cmd_ipconfig(rest, stdout);
        }
        if verb.eq_ignore_ascii_case("TASKLIST") || verb.eq_ignore_ascii_case("TASKLIST.EXE") {
            return self.cmd_tasklist(rest, stdout, stderr);
        }
        if verb.eq_ignore_ascii_case("TASKKILL") || verb.eq_ignore_ascii_case("TASKKILL.EXE") {
            return self.cmd_taskkill(rest, stdout, stderr);
        }
        if verb.eq_ignore_ascii_case("HELP") || verb.eq_ignore_ascii_case("HELP.EXE") {
            return self.cmd_help(rest, stdout, stderr);
        }

        // Authentic `MSG 9009 (0x2331)` error message.
        stderr.push_str(&format!(
            "'{verb}' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"
        ));
        1
    }

    fn cmd_whoami(&self, rest: &str, stdout: &mut String) -> i32 {
        let domain = self
            .get_env("USERDOMAIN")
            .or_else(|| self.get_env("COMPUTERNAME"))
            .unwrap_or_else(|| "WINXP-PC".to_string())
            .to_ascii_lowercase();
        let user = self
            .get_env("USERNAME")
            .unwrap_or_else(|| "user".to_string())
            .to_ascii_lowercase();
        let qualified = format!("{domain}\\{user}");
        let args = split_args(rest);
        if args
            .iter()
            .any(|a| a.eq_ignore_ascii_case("/USER") || a.eq_ignore_ascii_case("/ALL"))
        {
            stdout.push_str(
                "\r\nUSER INFORMATION\r\n----------------\r\n\r\n\
                 User Name                    SID\r\n\
                 ============================ ============================================\r\n",
            );
            stdout.push_str(&format!(
                "{qualified:<28} S-1-5-21-1234567890-1234567890-1234567890-1000\r\n"
            ));
            return 0;
        }
        stdout.push_str(&format!("{qualified}\r\n"));
        0
    }

    fn cmd_ipconfig(&mut self, rest: &str, stdout: &mut String) -> i32 {
        let args = split_args(rest);
        let mut show_all = false;
        let mut do_release = false;
        let mut do_renew = false;
        let mut do_flushdns = false;
        for arg in &args {
            match arg.to_ascii_uppercase().as_str() {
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
            .unwrap_or_else(|| "WINXP-PC".to_string());
        stdout.push_str("\r\nWindows IP Configuration\r\n\r\n");
        if show_all {
            stdout.push_str(&format!(
                "        Host Name . . . . . . . . . . . . : {host}\r\n\
                 \x20       Primary Dns Suffix  . . . . . . . : \r\n\
                 \x20       Node Type . . . . . . . . . . . . : Unknown\r\n\
                 \x20       IP Routing Enabled. . . . . . . . : No\r\n\
                 \x20       WINS Proxy Enabled. . . . . . . . : No\r\n\r\n"
            ));
        }
        stdout.push_str(&format!("Ethernet adapter {}:\r\n\r\n", self.adapter.name));
        stdout.push_str("        Connection-specific DNS Suffix  . : \r\n");
        if show_all {
            stdout.push_str(&format!(
                "        Description . . . . . . . . . . . : {}\r\n\
                 \x20       Physical Address. . . . . . . . . : {}\r\n\
                 \x20       Dhcp Enabled. . . . . . . . . . . : {}\r\n",
                self.adapter.description,
                self.adapter.mac_address,
                if self.adapter.dhcp_enabled { "Yes" } else { "No" }
            ));
        }
        if !self.adapter.ipv4_released {
            stdout.push_str(&format!(
                "        IP Address. . . . . . . . . . . . : {}\r\n\
                 \x20       Subnet Mask . . . . . . . . . . . : {}\r\n\
                 \x20       Default Gateway . . . . . . . . . : {}\r\n",
                self.adapter.ipv4_address,
                self.adapter.subnet_mask,
                self.adapter.default_gateway
            ));
            if show_all {
                stdout.push_str(&format!(
                    "        DHCP Server . . . . . . . . . . . : {}\r\n\
                     \x20       DNS Servers . . . . . . . . . . . : {}\r\n",
                    self.adapter.dhcp_server, self.adapter.dns_server
                ));
            }
        } else {
            stdout.push_str(
                "        IP Address. . . . . . . . . . . . : 0.0.0.0\r\n\
                 \x20       Subnet Mask . . . . . . . . . . . : 0.0.0.0\r\n\
                 \x20       Default Gateway . . . . . . . . . : \r\n",
            );
        }
        0
    }

    fn cmd_tasklist(&self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let args = split_args(rest);
        let mut fmt = "TABLE";
        let mut no_header = false;
        let mut filter_image: Option<String> = None;
        let mut filter_pid: Option<u32> = None;
        let mut i = 0usize;
        while i < args.len() {
            let up = args[i].to_ascii_uppercase();
            if up == "/NH" {
                no_header = true;
                i += 1;
            } else if up == "/FO" && i + 1 < args.len() {
                match args[i + 1].to_ascii_uppercase().as_str() {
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
            } else if up == "/FI" && i + 1 < args.len() {
                let parts: Vec<&str> = args[i + 1].split_whitespace().collect();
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
        let matched: Vec<&WinXpProcess> = self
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
                    let mem = format!("{} K", format_u64_commas(p.mem_kb));
                    stdout.push_str(&format!(
                        "\"{}\",\"{}\",\"{}\",\"{}\",\"{}\"\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
            "LIST" => {
                for p in matched {
                    let mem = format!("{} K", format_u64_commas(p.mem_kb));
                    stdout.push_str(&format!(
                        "\r\nImage Name:   {}\r\nPID:          {}\r\nSession Name: {}\r\nSession#:     {}\r\nMem Usage:    {}\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
            _ => {
                if !no_header {
                    stdout.push_str(
                        "\r\nImage Name                   PID Session Name     Session#    Mem Usage\r\n\
                         ========================= ====== ================ ======== ============\r\n",
                    );
                }
                for p in matched {
                    let mem = format!("{} K", format_u64_commas(p.mem_kb));
                    stdout.push_str(&format!(
                        "{:<25} {:>6} {:<16} {:>8} {:>12}\r\n",
                        p.image_name, p.pid, p.session_name, p.session_num, mem
                    ));
                }
            }
        }
        0
    }

    fn cmd_taskkill(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let args = split_args(rest);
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

    fn cmd_help(&self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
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
            ("FTYPE", "Displays or modifies file types used in file extension associations."),
            ("HELP", "Provides Help information for Windows commands."),
            ("HOSTNAME", "Prints the name of the current host."),
            ("IPCONFIG", "Displays all current TCP/IP network configuration values."),
            ("MKDIR", "Creates a directory."),
            ("MOVE", "Moves one or more files from one directory to another directory."),
            ("PATH", "Displays or sets a search path for executable files."),
            ("POPD", "Restores the previous value of the current directory saved by PUSHD."),
            ("PROMPT", "Changes the Windows command prompt."),
            ("PUSHD", "Saves the current directory then changes it."),
            ("REN", "Renames a file or files."),
            ("RMDIR", "Removes a directory."),
            ("SET", "Displays, sets, or removes Windows environment variables."),
            ("SORT", "Sorts input."),
            ("TASKKILL", "Terminates tasks by process id (PID) or image name."),
            ("TASKLIST", "Displays all currently running tasks including services."),
            ("TIME", "Displays or sets the system time."),
            ("TITLE", "Sets the window title for a CMD.EXE session."),
            ("TYPE", "Displays the contents of a text file."),
            ("VER", "Displays the Windows version."),
            ("VOL", "Displays a disk volume label and serial number."),
            ("WHOAMI", "Displays user, group and privileges information."),
        ];
        let topic = rest.trim();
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

    fn cmd_ver(&mut self, stdout: &mut String) -> i32 {
        // Mirrors `_eVersion@4`: `\r\n`, `MSG 9040`, `\r\n\r\n`, `LastRetCode = 0`.
        stdout.push_str("\r\n");
        stdout.push_str(&version_line());
        stdout.push_str("\r\n\r\n");
        0
    }

    fn cmd_vol(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let drv = rest
            .trim()
            .chars()
            .next()
            .map(|c| c.to_ascii_uppercase())
            .unwrap_or_else(|| self.cwd.chars().next().unwrap_or('C'));
        if drv != 'C' {
            stderr.push_str("The system cannot find the drive specified.\r\n");
            return 1;
        }
        if self.volume_label.is_empty() {
            stdout.push_str(&format!(" Volume in drive {drv} has no label.\r\n"));
        } else {
            stdout.push_str(&format!(
                " Volume in drive {drv} is {}\r\n",
                self.volume_label
            ));
        }
        stdout.push_str(&format!(
            " Volume Serial Number is {}\r\n",
            self.volume_serial
        ));
        0
    }

    fn cmd_echo(&mut self, rest: &str, stdout: &mut String) -> i32 {
        // Check `ECHO.`, `ECHO:`, `ECHO+`, `ECHO/`, `ECHO;`, `ECHO,`
        if let Some(first) = rest.chars().next() {
            if matches!(first, '.' | ':' | '+' | ';' | ',' | '[' | ']' | '\\') {
                let tail = &rest[first.len_utf8()..];
                stdout.push_str(tail);
                stdout.push_str("\r\n");
                return 0;
            }
        }
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            if self.echo_on {
                stdout.push_str("ECHO is on.\r\n");
            } else {
                stdout.push_str("ECHO is off.\r\n");
            }
            return 0;
        }
        if trimmed.eq_ignore_ascii_case("ON") {
            self.echo_on = true;
            return 0;
        }
        if trimmed.eq_ignore_ascii_case("OFF") {
            self.echo_on = false;
            return 0;
        }
        let payload = rest.strip_prefix(' ').unwrap_or(rest);
        stdout.push_str(payload);
        stdout.push_str("\r\n");
        0
    }

    fn cmd_verify(&mut self, rest: &str, stdout: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            stdout.push_str(if self.verify_on {
                "VERIFY is on.\r\n"
            } else {
                "VERIFY is off.\r\n"
            });
            return 0;
        }
        if trimmed.eq_ignore_ascii_case("ON") {
            self.verify_on = true;
        } else if trimmed.eq_ignore_ascii_case("OFF") {
            self.verify_on = false;
        }
        0
    }

    fn cmd_keys(&mut self, rest: &str, stdout: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            stdout.push_str(if self.keys_on {
                "KEYS is on.\r\n"
            } else {
                "KEYS is off.\r\n"
            });
        } else if trimmed.eq_ignore_ascii_case("ON") {
            self.keys_on = true;
        } else if trimmed.eq_ignore_ascii_case("OFF") {
            self.keys_on = false;
        }
        0
    }

    fn cmd_date(&mut self, rest: &str, stdout: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.eq_ignore_ascii_case("/T") {
            stdout.push_str(&self.date_str);
            stdout.push_str("\r\n");
        } else if trimmed.is_empty() {
            stdout.push_str("The current date is: ");
            stdout.push_str(&self.date_str);
            stdout.push_str("\r\n");
        } else {
            self.date_str = trimmed.to_string();
        }
        0
    }

    fn cmd_time(&mut self, rest: &str, stdout: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.eq_ignore_ascii_case("/T") {
            stdout.push_str(&self.time_str);
            stdout.push_str("\r\n");
        } else if trimmed.is_empty() {
            stdout.push_str("The current time is: ");
            stdout.push_str(&self.time_str);
            stdout.push_str("\r\n");
        } else {
            self.time_str = trimmed.to_string();
        }
        0
    }

    fn cmd_prompt(&mut self, rest: &str) -> i32 {
        let val = rest.trim();
        if val.is_empty() {
            self.set_env("PROMPT", "$P$G");
        } else {
            self.set_env("PROMPT", val);
        }
        0
    }

    fn cmd_path(&mut self, rest: &str, stdout: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            match self.get_env("PATH") {
                Some(p) => stdout.push_str(&format!("PATH={p}\r\n")),
                None => stdout.push_str("No Path\r\n"),
            }
        } else if trimmed == ";" {
            self.set_env("PATH", "");
        } else {
            let val = trimmed.strip_prefix('=').unwrap_or(trimmed).trim();
            self.set_env("PATH", val);
        }
        0
    }

    fn cmd_color(&mut self, rest: &str) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            self.color = 0x07;
            return 0;
        }
        if trimmed.len() <= 2 {
            if let Ok(v) = u8::from_str_radix(trimmed, 16) {
                let bg = (v >> 4) & 0x0F;
                let fg = v & 0x0F;
                if bg == fg && trimmed.len() == 2 {
                    return 1;
                }
                self.color = v;
                return 0;
            }
        }
        1
    }

    fn cmd_exit(&mut self, rest: &str) -> i32 {
        // Mirrors `_eExit@4`: optional `/B` followed by optional `%d` integer exit code.
        let mut s = rest.trim_start();
        let mut batch_only = false;
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/B") {
            batch_only = true;
            s = s[2..].trim_start();
        }
        let code = if s.is_empty() {
            self.errorlevel
        } else {
            let tok = s.split_whitespace().next().unwrap_or("");
            tok.parse::<i32>().unwrap_or(self.errorlevel)
        };
        self.errorlevel = code;
        self.exit_code = code;
        if !batch_only {
            self.exited = true;
        }
        code
    }

    fn cmd_set(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = rest.trim_start();
        if trimmed.is_empty() {
            for (orig, val) in self.env.values() {
                stdout.push_str(&format!("{orig}={val}\r\n"));
            }
            return 0;
        }

        // `SET /A expr` (Windows XP command extensions arithmetic).
        if self.extensions_enabled
            && trimmed.len() >= 2
            && trimmed[..2].eq_ignore_ascii_case("/A")
            && (trimmed.len() == 2 || trimmed.as_bytes()[2].is_ascii_whitespace())
        {
            let expr = unquote(trimmed[2..].trim());
            match self.eval_set_arith(expr) {
                Ok(val) => {
                    stdout.push_str(&format!("{val}"));
                    return 0;
                }
                Err(msg) => {
                    stderr.push_str(msg);
                    stderr.push_str("\r\n");
                    return 1;
                }
            }
        }

        // Strip outer quotes for `SET "VAR=VALUE"` syntax.
        let assign_str = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2
        {
            &trimmed[1..trimmed.len() - 1]
        } else {
            trimmed
        };

        if let Some(eq_idx) = assign_str.find('=') {
            let key = assign_str[..eq_idx].trim();
            let val = &assign_str[eq_idx + 1..];
            if key.is_empty() {
                stderr.push_str("The syntax of the command is incorrect.\r\n");
                return 1;
            }
            self.set_env(key, val);
            return 0;
        }

        // Prefix display: `SET prefix`.
        let prefix = assign_str.trim().to_ascii_uppercase();
        let mut found = false;
        for (upper, (orig, val)) in &self.env {
            if upper.starts_with(&prefix) {
                stdout.push_str(&format!("{orig}={val}\r\n"));
                found = true;
            }
        }
        if !found {
            stderr.push_str(&format!(
                "Environment variable {} not defined\r\n",
                assign_str.trim()
            ));
            return 1;
        }
        0
    }

    fn cmd_cd(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let mut s = rest.trim();
        if s.is_empty() {
            stdout.push_str(&self.cwd);
            stdout.push_str("\r\n");
            return 0;
        }
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/D") {
            s = s[2..].trim();
        }
        let target_raw = unquote(s);
        let home = self
            .get_env("USERPROFILE")
            .unwrap_or_else(|| "C:\\Documents and Settings\\user".to_string());
        let expanded = if target_raw == "~" {
            home
        } else if let Some(rest) = target_raw
            .strip_prefix("~/")
            .or_else(|| target_raw.strip_prefix("~\\"))
        {
            format!("{home}\\{rest}")
        } else {
            target_raw.to_string()
        };
        let resolved = self.resolve_path(&expanded);
        if self.is_dir(&resolved) {
            let key = resolved.to_ascii_uppercase();
            if let Some((canon, _)) = self.vfs.get(&key) {
                self.cwd = canon.clone();
            } else {
                self.cwd = resolved;
            }
            0
        } else {
            stderr.push_str("The system cannot find the path specified.\r\n");
            1
        }
    }

    fn cmd_mkdir(&mut self, rest: &str, stderr: &mut String) -> i32 {
        let args = split_args(rest);
        if args.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        for arg in args {
            let resolved = self.resolve_path(&arg);
            if self.exists(&resolved) {
                stderr.push_str(&format!("A subdirectory or file {arg} already exists.\r\n"));
                return 1;
            }
            self.mkdir_p(&resolved);
        }
        0
    }

    fn cmd_rmdir(&mut self, rest: &str, stderr: &mut String) -> i32 {
        let args = split_args(rest);
        let mut recursive = false;
        let mut targets = Vec::new();
        for a in args {
            if a.eq_ignore_ascii_case("/S") {
                recursive = true;
            } else if a.eq_ignore_ascii_case("/Q") {
                // Quiet mode flag accepted.
            } else {
                targets.push(a);
            }
        }
        if targets.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        for t in targets {
            let resolved = self.resolve_path(&t);
            let key = resolved.to_ascii_uppercase();
            if !self.is_dir(&resolved) {
                stderr.push_str("The system cannot find the file specified.\r\n");
                return 2;
            }
            let prefix = if key.ends_with('\\') {
                key.clone()
            } else {
                format!("{key}\\")
            };
            let children: Vec<String> = self
                .vfs
                .keys()
                .filter(|k| k.starts_with(&prefix))
                .cloned()
                .collect();
            if !children.is_empty() && !recursive {
                stderr.push_str("The directory is not empty.\r\n");
                return 145;
            }
            for c in children {
                self.vfs.remove(&c);
            }
            self.vfs.remove(&key);
        }
        0
    }

    fn cmd_dir(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let args = split_args(rest);
        let mut bare = false;
        let mut dirs_only = false;
        let mut files_only = false;
        let mut target_arg: Option<String> = None;

        for a in args {
            let up = a.to_ascii_uppercase();
            if up == "/B" {
                bare = true;
            } else if up == "/AD" || up == "/A:D" {
                dirs_only = true;
            } else if up == "/A-D" || up == "/A:-D" {
                files_only = true;
            } else if up.starts_with('/') {
                // Ignore /O:N, /W, /P, /N for deterministic output.
            } else {
                target_arg = Some(a);
            }
        }

        let (dir_path, pattern) = match target_arg {
            None => (self.cwd.clone(), "*".to_string()),
            Some(t) => {
                let resolved = self.resolve_path(&t);
                if self.is_dir(&resolved) {
                    (resolved, "*".to_string())
                } else {
                    let parent = parent_dir(&resolved).unwrap_or_else(|| self.cwd.clone());
                    let pat = file_name(&resolved).to_string();
                    (parent, pat)
                }
            }
        };

        let dir_canon = self
            .vfs
            .get(&dir_path.to_ascii_uppercase())
            .map(|(p, _)| p.clone())
            .unwrap_or_else(|| dir_path.clone());

        if !bare {
            let drv = dir_canon.chars().next().unwrap_or('C');
            if self.volume_label.is_empty() {
                stdout.push_str(&format!(" Volume in drive {drv} has no label.\r\n"));
            } else {
                stdout.push_str(&format!(
                    " Volume in drive {drv} is {}\r\n",
                    self.volume_label
                ));
            }
            stdout.push_str(&format!(
                " Volume Serial Number is {}\r\n\r\n",
                self.volume_serial
            ));
            stdout.push_str(&format!(" Directory of {dir_canon}\r\n\r\n"));
        }

        let prefix = if dir_canon.ends_with('\\') {
            dir_canon.to_ascii_uppercase()
        } else {
            format!("{}\\", dir_canon.to_ascii_uppercase())
        };

        let mut entries: Vec<(String, &VfsNode)> = Vec::new();
        for (upper, (orig, node)) in &self.vfs {
            if !upper.starts_with(&prefix) {
                continue;
            }
            let rel = &orig[prefix.len()..];
            if rel.is_empty() || rel.contains('\\') {
                continue;
            }
            if !wildcard_match(&pattern, rel) {
                continue;
            }
            if dirs_only && !node.is_dir {
                continue;
            }
            if files_only && node.is_dir {
                continue;
            }
            entries.push((rel.to_string(), node));
        }

        entries.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));

        if entries.is_empty() && pattern != "*" {
            stderr.push_str("File Not Found\r\n");
            return 1;
        }

        let mut file_count = 0usize;
        let mut dir_count = 0usize;
        let mut total_bytes = 0u64;

        if !bare && !files_only && pattern == "*" && dir_canon.len() > 3 {
            stdout.push_str("04/14/2008  12:00 AM    <DIR>          .\r\n");
            stdout.push_str("04/14/2008  12:00 AM    <DIR>          ..\r\n");
            dir_count += 2;
        }

        for (name, node) in entries {
            if bare {
                stdout.push_str(&name);
                stdout.push_str("\r\n");
            } else if node.is_dir {
                dir_count += 1;
                stdout.push_str(&format!("{}    <DIR>          {}\r\n", node.modified, name));
            } else {
                file_count += 1;
                let sz = node.content.len() as u64;
                total_bytes += sz;
                stdout.push_str(&format!(
                    "{} {:>17} {}\r\n",
                    node.modified,
                    format_u64_commas(sz),
                    name
                ));
            }
        }

        if !bare {
            stdout.push_str(&format!(
                "{:>16} File(s) {:>14} bytes\r\n",
                file_count,
                format_u64_commas(total_bytes)
            ));
            stdout.push_str(&format!(
                "{:>16} Dir(s)  {:>14} bytes free\r\n",
                dir_count,
                format_u64_commas(self.free_bytes)
            ));
        }
        0
    }

    fn cmd_type(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let args = split_args(rest);
        if args.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let mut rc = 0;
        for arg in args {
            let resolved = self.resolve_path(&arg);
            match self.read_file(&resolved) {
                Some(bytes) => stdout.push_str(&String::from_utf8_lossy(bytes)),
                None => {
                    stderr.push_str("The system cannot find the file specified.\r\n");
                    rc = 1;
                }
            }
        }
        rc
    }

    fn cmd_copy(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let args: Vec<String> = split_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if args.len() < 2 {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let src = self.resolve_path(&args[0]);
        let dst_raw = self.resolve_path(&args[1]);
        let Some(bytes) = self.read_file(&src).map(|b| b.to_vec()) else {
            stderr.push_str("The system cannot find the file specified.\r\n");
            return 1;
        };
        let dst = if self.is_dir(&dst_raw) {
            join_win_path(&dst_raw, file_name(&src))
        } else {
            dst_raw
        };
        self.write_file(&dst, bytes, "04/14/2008  12:00 AM");
        stdout.push_str("        1 file(s) copied.\r\n");
        0
    }

    fn cmd_del(&mut self, rest: &str, stderr: &mut String) -> i32 {
        let args: Vec<String> = split_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if args.is_empty() {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let mut rc = 0;
        for arg in args {
            let resolved = self.resolve_path(&arg);
            let matches = self.glob_matches(&resolved);
            if matches.is_empty() {
                stderr.push_str(&format!("Could Not Find {resolved}\r\n"));
                rc = 1;
            } else {
                for m in matches {
                    let key = m.to_ascii_uppercase();
                    if let Some((_, node)) = self.vfs.get(&key) {
                        if !node.is_dir {
                            self.vfs.remove(&key);
                        }
                    }
                }
            }
        }
        rc
    }

    fn cmd_ren(&mut self, rest: &str, stderr: &mut String) -> i32 {
        let args = split_args(rest);
        if args.len() != 2 {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let src = self.resolve_path(&args[0]);
        let src_key = src.to_ascii_uppercase();
        let Some((_, node)) = self.vfs.remove(&src_key) else {
            stderr.push_str("The system cannot find the file specified.\r\n");
            return 1;
        };
        let parent = parent_dir(&src).unwrap_or_else(|| self.cwd.clone());
        let dst = join_win_path(&parent, &args[1]);
        self.vfs.insert(dst.to_ascii_uppercase(), (dst, node));
        0
    }

    fn cmd_move(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let args: Vec<String> = split_args(rest)
            .into_iter()
            .filter(|a| !a.starts_with('/'))
            .collect();
        if args.len() != 2 {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        }
        let src = self.resolve_path(&args[0]);
        let src_key = src.to_ascii_uppercase();
        let Some((_, node)) = self.vfs.remove(&src_key) else {
            stderr.push_str("The system cannot find the file specified.\r\n");
            return 1;
        };
        let dst_raw = self.resolve_path(&args[1]);
        let dst = if self.is_dir(&dst_raw) {
            join_win_path(&dst_raw, file_name(&src))
        } else {
            dst_raw
        };
        self.vfs.insert(dst.to_ascii_uppercase(), (dst, node));
        stdout.push_str("        1 file(s) moved.\r\n");
        0
    }

    fn cmd_pushd(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            for d in self.dir_stack.iter().rev() {
                stdout.push_str(d);
                stdout.push_str("\r\n");
            }
            return 0;
        }
        let prev = self.cwd.clone();
        let rc = self.cmd_cd(trimmed, stdout, stderr);
        if rc == 0 {
            self.dir_stack.push(prev);
        }
        rc
    }

    fn cmd_popd(&mut self, _stderr: &mut String) -> i32 {
        if let Some(prev) = self.dir_stack.pop() {
            self.cwd = prev;
        }
        0
    }

    fn cmd_setlocal(&mut self, rest: &str, stderr: &mut String) -> i32 {
        if self.local_stack.len() >= 32 {
            stderr.push_str("Maximum setlocal recursion level reached.\r\n");
            return 1;
        }
        self.local_stack.push(LocalScope {
            env: self.env.clone(),
            cwd: self.cwd.clone(),
            extensions_enabled: self.extensions_enabled,
            delayed_expansion: self.delayed_expansion,
        });
        for tok in rest.split_whitespace() {
            if tok.eq_ignore_ascii_case("ENABLEEXTENSIONS") {
                self.extensions_enabled = true;
            } else if tok.eq_ignore_ascii_case("DISABLEEXTENSIONS") {
                self.extensions_enabled = false;
            } else if tok.eq_ignore_ascii_case("ENABLEDELAYEDEXPANSION") {
                self.delayed_expansion = true;
            } else if tok.eq_ignore_ascii_case("DISABLEDELAYEDEXPANSION") {
                self.delayed_expansion = false;
            }
        }
        0
    }

    fn cmd_endlocal(&mut self) -> i32 {
        if let Some(scope) = self.local_stack.pop() {
            self.env = scope.env;
            self.cwd = scope.cwd;
            self.extensions_enabled = scope.extensions_enabled;
            self.delayed_expansion = scope.delayed_expansion;
        }
        0
    }

    fn cmd_assoc(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            for (ext, ft) in &self.assoc_map {
                stdout.push_str(&format!("{ext}={ft}\r\n"));
            }
            return 0;
        }
        if let Some(eq) = trimmed.find('=') {
            let ext = trimmed[..eq].trim().to_ascii_uppercase();
            let ft = trimmed[eq + 1..].trim();
            if ft.is_empty() {
                self.assoc_map.remove(&ext);
            } else {
                self.assoc_map.insert(ext, ft.to_string());
            }
            return 0;
        }
        let key = trimmed.to_ascii_uppercase();
        if let Some(ft) = self.assoc_map.get(&key) {
            stdout.push_str(&format!("{key}={ft}\r\n"));
            0
        } else {
            stderr.push_str(&format!("File association not found for extension {trimmed}\r\n"));
            1
        }
    }

    fn cmd_ftype(&mut self, rest: &str, stdout: &mut String, stderr: &mut String) -> i32 {
        let trimmed = rest.trim();
        if trimmed.is_empty() {
            for (ft, cmd) in &self.ftype_map {
                stdout.push_str(&format!("{ft}={cmd}\r\n"));
            }
            return 0;
        }
        if let Some(eq) = trimmed.find('=') {
            let ft = trimmed[..eq].trim().to_string();
            let cmd = trimmed[eq + 1..].trim();
            if cmd.is_empty() {
                self.ftype_map.remove(&ft);
            } else {
                self.ftype_map.insert(ft, cmd.to_string());
            }
            return 0;
        }
        if let Some(cmd) = self.ftype_map.get(trimmed) {
            stdout.push_str(&format!("{trimmed}={cmd}\r\n"));
            0
        } else {
            stderr.push_str(&format!("File type '{trimmed}' not found or no open command associated with it.\r\n"));
            1
        }
    }

    fn cmd_find(
        &mut self,
        rest: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut ignore_case = false;
        let mut invert = false;
        let mut count_only = false;
        let mut needle: Option<String> = None;
        let mut file_arg: Option<String> = None;

        for tok in split_args(rest) {
            if tok.eq_ignore_ascii_case("/I") {
                ignore_case = true;
            } else if tok.eq_ignore_ascii_case("/V") {
                invert = true;
            } else if tok.eq_ignore_ascii_case("/C") {
                count_only = true;
            } else if needle.is_none() {
                needle = Some(tok);
            } else {
                file_arg = Some(tok);
            }
        }

        let Some(needle) = needle else {
            stderr.push_str("FIND: Parameter format not correct\r\n");
            return 2;
        };

        let text = if let Some(ref f) = file_arg {
            match self.read_file(f) {
                Some(b) => String::from_utf8_lossy(b).into_owned(),
                None => {
                    stderr.push_str(&format!("File not found - {}\r\n", f.to_ascii_uppercase()));
                    return 2;
                }
            }
        } else {
            stdin.to_string()
        };

        let mut matched = 0usize;
        for line in text.lines() {
            let hit = if ignore_case {
                line.to_ascii_lowercase().contains(&needle.to_ascii_lowercase())
            } else {
                line.contains(&needle)
            };
            if hit ^ invert {
                matched += 1;
                if !count_only {
                    stdout.push_str(line);
                    stdout.push_str("\r\n");
                }
            }
        }
        if count_only {
            stdout.push_str(&format!("{matched}\r\n"));
        }
        if matched > 0 { 0 } else { 1 }
    }

    fn cmd_sort(
        &mut self,
        rest: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut reverse = false;
        let mut file_arg: Option<String> = None;
        for tok in split_args(rest) {
            if tok.eq_ignore_ascii_case("/R") {
                reverse = true;
            } else if !tok.starts_with('/') {
                file_arg = Some(tok);
            }
        }
        let text = if let Some(ref f) = file_arg {
            match self.read_file(f) {
                Some(b) => String::from_utf8_lossy(b).into_owned(),
                None => {
                    stderr.push_str("The system cannot find the file specified.\r\n");
                    return 1;
                }
            }
        } else {
            stdin.to_string()
        };
        let mut lines: Vec<&str> = text.lines().collect();
        lines.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
        if reverse {
            lines.reverse();
        }
        for l in lines {
            stdout.push_str(l);
            stdout.push_str("\r\n");
        }
        0
    }

    /// Mirrors `_eIf@4`: `IF [/I] [NOT] (ERRORLEVEL n | EXIST path | DEFINED var | CMDEXTVERSION n | lhs==rhs | lhs OP rhs) cmd [ELSE cmd]`.
    fn exec_if(
        &mut self,
        line: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut rest = line[2..].trim_start();
        let mut case_insensitive = false;
        let mut negated = false;

        if self.extensions_enabled
            && rest.len() >= 2
            && rest[..2].eq_ignore_ascii_case("/I")
            && (rest.len() == 2 || rest.as_bytes()[2].is_ascii_whitespace())
        {
            case_insensitive = true;
            rest = rest[2..].trim_start();
        }
        if rest.len() >= 3
            && rest[..3].eq_ignore_ascii_case("NOT")
            && (rest.len() == 3 || rest.as_bytes()[3].is_ascii_whitespace())
        {
            negated = true;
            rest = rest[3..].trim_start();
        }

        let (cond_result, after_cond) = if let Some(r) = strip_keyword(rest, "ERRORLEVEL") {
            let (num_tok, body) = next_token(r);
            let Ok(n) = num_tok.parse::<i32>() else {
                stderr.push_str(&format!("{num_tok} was unexpected at this time.\r\n"));
                return 1;
            };
            (self.errorlevel >= n, body)
        } else if self.extensions_enabled && strip_keyword(rest, "CMDEXTVERSION").is_some() {
            let r = strip_keyword(rest, "CMDEXTVERSION").unwrap();
            let (num_tok, body) = next_token(r);
            let Ok(n) = num_tok.parse::<u32>() else {
                stderr.push_str(&format!("{num_tok} was unexpected at this time.\r\n"));
                return 1;
            };
            (CMD_EXT_VERSION >= n, body)
        } else if let Some(r) = strip_keyword(rest, "EXIST") {
            let (path_tok, body) = next_token(r);
            (self.exists(unquote(path_tok)), body)
        } else if self.extensions_enabled && strip_keyword(rest, "DEFINED").is_some() {
            let r = strip_keyword(rest, "DEFINED").unwrap();
            let (var_tok, body) = next_token(r);
            (self.get_env(var_tok).is_some(), body)
        } else if let Some((lhs, rhs, body)) = parse_double_equals(rest) {
            let eq = if case_insensitive {
                lhs.eq_ignore_ascii_case(rhs)
            } else {
                lhs == rhs
            };
            (eq, body)
        } else if self.extensions_enabled {
            let (lhs, r1) = next_token(rest);
            let (op, r2) = next_token(r1);
            let (rhs, body) = next_token(r2);
            match eval_gen_cmp(lhs, op, rhs, case_insensitive) {
                Some(b) => (b, body),
                None => {
                    stderr.push_str("The syntax of the command is incorrect.\r\n");
                    return 1;
                }
            }
        } else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };

        let (then_branch, else_branch) = split_if_else(after_cond);
        let take_then = cond_result ^ negated;
        if take_then {
            self.eval_compound(then_branch, stdin, stdout, stderr)
        } else if let Some(else_cmd) = else_branch {
            self.eval_compound(else_cmd, stdin, stdout, stderr)
        } else {
            self.errorlevel
        }
    }

    /// Mirrors `_eFor@4`: supports `FOR %v IN (set) DO cmd`, `FOR /L`, `FOR /D`, and `FOR /F`.
    fn exec_for(
        &mut self,
        line: &str,
        stdin: &str,
        stdout: &mut String,
        stderr: &mut String,
    ) -> i32 {
        let mut rest = line[3..].trim_start();
        let mut mode = ForMode::Basic;
        let mut f_opts = String::new();

        if self.extensions_enabled && rest.starts_with('/') {
            let (sw, after_sw) = next_token(rest);
            if sw.eq_ignore_ascii_case("/L") {
                mode = ForMode::Numeric;
                rest = after_sw;
            } else if sw.eq_ignore_ascii_case("/D") {
                mode = ForMode::Dirs;
                rest = after_sw;
            } else if sw.eq_ignore_ascii_case("/F") {
                mode = ForMode::Parse;
                rest = after_sw;
                if rest.starts_with('"') {
                    let (opts_tok, after_opts) = next_token(rest);
                    f_opts = unquote(opts_tok).to_string();
                    rest = after_opts;
                }
            }
        }

        let (var_tok, after_var) = next_token(rest);
        let Some(var_char) = parse_for_var(var_tok) else {
            stderr.push_str(&format!("{var_tok} was unexpected at this time.\r\n"));
            return 1;
        };

        let Some(after_in) = strip_keyword(after_var, "IN") else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };
        let Some((set_inner, after_set)) = extract_paren_block(after_in.trim_start()) else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };
        let Some(do_body) = strip_keyword(after_set.trim_start(), "DO") else {
            stderr.push_str("The syntax of the command is incorrect.\r\n");
            return 1;
        };

        let mut last_code = 0;
        match mode {
            ForMode::Basic => {
                let items = split_for_set(set_inner);
                for item in items {
                    if self.exited {
                        break;
                    }
                    let expanded = substitute_for_var(do_body, var_char, &item);
                    last_code = self.eval_compound(&expanded, stdin, stdout, stderr);
                }
            }
            ForMode::Numeric => {
                let nums: Vec<i64> = split_for_set(set_inner)
                    .into_iter()
                    .filter_map(|s| s.parse::<i64>().ok())
                    .collect();
                if nums.len() != 3 || nums[1] == 0 {
                    stderr.push_str("The syntax of the command is incorrect.\r\n");
                    return 1;
                }
                let (mut cur, step, end) = (nums[0], nums[1], nums[2]);
                while (step > 0 && cur <= end) || (step < 0 && cur >= end) {
                    if self.exited {
                        break;
                    }
                    let expanded = substitute_for_var(do_body, var_char, &cur.to_string());
                    last_code = self.eval_compound(&expanded, stdin, stdout, stderr);
                    cur += step;
                }
            }
            ForMode::Dirs => {
                for pat in split_for_set(set_inner) {
                    let resolved = self.resolve_path(&pat);
                    for m in self.glob_matches(&resolved) {
                        if self.is_dir(&m) {
                            let name = file_name(&m);
                            let expanded = substitute_for_var(do_body, var_char, name);
                            last_code = self.eval_compound(&expanded, stdin, stdout, stderr);
                        }
                    }
                }
            }
            ForMode::Parse => {
                let (delims, tokens_spec, skip) = parse_for_f_options(&f_opts);
                let set_trim = set_inner.trim();
                let source_text = if set_trim.starts_with('"') && set_trim.ends_with('"') && set_trim.len() >= 2 {
                    set_trim[1..set_trim.len() - 1].to_string()
                } else if set_trim.starts_with('\'') && set_trim.ends_with('\'') && set_trim.len() >= 2 {
                    let sub = &set_trim[1..set_trim.len() - 1];
                    let res = self.exec_line(sub);
                    res.stdout
                } else {
                    let resolved = self.resolve_path(unquote(set_trim));
                    match self.read_file(&resolved) {
                        Some(b) => String::from_utf8_lossy(b).into_owned(),
                        None => {
                            stderr.push_str(&format!("The system cannot find the file {set_trim}.\r\n"));
                            return 1;
                        }
                    }
                };

                for line in source_text.lines().skip(skip) {
                    if self.exited {
                        break;
                    }
                    if line.trim().is_empty() || line.starts_with(';') {
                        continue;
                    }
                    let fields = split_delims(line, &delims);
                    if fields.is_empty() {
                        continue;
                    }
                    let mut expanded = do_body.to_string();
                    for (slot_idx, tok_idx) in tokens_spec.iter().enumerate() {
                        let target_char = ((var_char as u8) + (slot_idx as u8)) as char;
                        let val = fields.get(*tok_idx).map(String::as_str).unwrap_or("");
                        expanded = substitute_for_var(&expanded, target_char, val);
                    }
                    last_code = self.eval_compound(&expanded, stdin, stdout, stderr);
                }
            }
        }
        last_code
    }

    fn expand_percent_vars(&mut self, input: &str) -> String {
        self.expand_delimited_vars(input, '%')
    }

    fn expand_delayed_vars(&mut self, input: &str) -> String {
        self.expand_delimited_vars(input, '!')
    }

    fn expand_delimited_vars(&mut self, input: &str, delim: char) -> String {
        let mut out = String::with_capacity(input.len());
        let chars: Vec<char> = input.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == delim {
                if delim == '%' && i + 1 < chars.len() && chars[i + 1] == '%' {
                    out.push('%');
                    i += 2;
                    continue;
                }
                if let Some(end) = chars[i + 1..].iter().position(|&c| c == delim) {
                    let expr: String = chars[i + 1..i + 1 + end].iter().collect();
                    if !expr.is_empty() && !expr.contains(' ') {
                        if let Some(val) = self.eval_var_expr(&expr) {
                            out.push_str(&val);
                            i = i + 2 + end;
                            continue;
                        }
                    }
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }

    fn eval_var_expr(&mut self, expr: &str) -> Option<String> {
        if expr.eq_ignore_ascii_case("RANDOM") {
            self.rng_state = self.rng_state.wrapping_mul(214_013).wrapping_add(2_531_011);
        }
        if !self.extensions_enabled {
            return self.get_env(expr);
        }
        if let Some(colon) = expr.find(':') {
            let name = &expr[..colon];
            let spec = &expr[colon + 1..];
            let val = self.get_env(name)?;
            if let Some(sub) = spec.strip_prefix('~') {
                return Some(apply_substring(&val, sub));
            }
            if let Some(eq) = spec.find('=') {
                let from = &spec[..eq];
                let to = &spec[eq + 1..];
                return Some(replace_ci(&val, from, to));
            }
        }
        self.get_env(expr)
    }

    fn eval_set_arith(&mut self, expr: &str) -> Result<i32, &'static str> {
        let mut last = 0i32;
        for sub in expr.split(',') {
            let s = sub.trim();
            if s.is_empty() {
                continue;
            }
            last = self.eval_arith_assign(s)?;
        }
        Ok(last)
    }

    fn eval_arith_assign(&mut self, expr: &str) -> Result<i32, &'static str> {
        let compound_ops = ["+=", "-=", "*=", "/=", "%=", "&=", "|=", "^="];
        for op in compound_ops {
            if let Some(idx) = expr.find(op) {
                let lhs = expr[..idx].trim();
                let rhs = expr[idx + op.len()..].trim();
                let cur = self
                    .get_env(lhs)
                    .and_then(|v| v.trim().parse::<i32>().ok())
                    .unwrap_or(0);
                let rval = self.eval_arith_expr(rhs)?;
                let res = match op {
                    "+=" => cur.wrapping_add(rval),
                    "-=" => cur.wrapping_sub(rval),
                    "*=" => cur.wrapping_mul(rval),
                    "/=" => {
                        if rval == 0 {
                            return Err("Divide by zero error.");
                        }
                        cur.wrapping_div(rval)
                    }
                    "%=" => {
                        if rval == 0 {
                            return Err("Divide by zero error.");
                        }
                        cur.wrapping_rem(rval)
                    }
                    "&=" => cur & rval,
                    "|=" => cur | rval,
                    "^=" => cur ^ rval,
                    _ => unreachable!(),
                };
                self.set_env(lhs, &res.to_string());
                return Ok(res);
            }
        }
        if let Some(idx) = expr.find('=') {
            let lhs = expr[..idx].trim();
            let rhs = expr[idx + 1..].trim();
            let res = self.eval_arith_expr(rhs)?;
            self.set_env(lhs, &res.to_string());
            return Ok(res);
        }
        self.eval_arith_expr(expr)
    }

    fn eval_arith_expr(&self, expr: &str) -> Result<i32, &'static str> {
        let tokens = tokenize_arith(expr)?;
        let mut pos = 0usize;
        let val = self.parse_bitor(&tokens, &mut pos)?;
        if pos != tokens.len() {
            return Err("Missing operator.");
        }
        Ok(val)
    }

    fn parse_bitor(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        let mut v = self.parse_bitxor(toks, pos)?;
        while matches!(toks.get(*pos), Some(ArithTok::Op("|"))) {
            *pos += 1;
            v |= self.parse_bitxor(toks, pos)?;
        }
        Ok(v)
    }

    fn parse_bitxor(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        let mut v = self.parse_bitand(toks, pos)?;
        while matches!(toks.get(*pos), Some(ArithTok::Op("^"))) {
            *pos += 1;
            v ^= self.parse_bitand(toks, pos)?;
        }
        Ok(v)
    }

    fn parse_bitand(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        let mut v = self.parse_shift(toks, pos)?;
        while matches!(toks.get(*pos), Some(ArithTok::Op("&"))) {
            *pos += 1;
            v &= self.parse_shift(toks, pos)?;
        }
        Ok(v)
    }

    fn parse_shift(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        let mut v = self.parse_add(toks, pos)?;
        loop {
            match toks.get(*pos) {
                Some(ArithTok::Op("<<")) => {
                    *pos += 1;
                    let r = self.parse_add(toks, pos)?;
                    v = v.wrapping_shl(r as u32);
                }
                Some(ArithTok::Op(">>")) => {
                    *pos += 1;
                    let r = self.parse_add(toks, pos)?;
                    v = v.wrapping_shr(r as u32);
                }
                _ => break,
            }
        }
        Ok(v)
    }

    fn parse_add(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        let mut v = self.parse_mul(toks, pos)?;
        loop {
            match toks.get(*pos) {
                Some(ArithTok::Op("+")) => {
                    *pos += 1;
                    v = v.wrapping_add(self.parse_mul(toks, pos)?);
                }
                Some(ArithTok::Op("-")) => {
                    *pos += 1;
                    v = v.wrapping_sub(self.parse_mul(toks, pos)?);
                }
                _ => break,
            }
        }
        Ok(v)
    }

    fn parse_mul(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        let mut v = self.parse_unary(toks, pos)?;
        loop {
            match toks.get(*pos) {
                Some(ArithTok::Op("*")) => {
                    *pos += 1;
                    v = v.wrapping_mul(self.parse_unary(toks, pos)?);
                }
                Some(ArithTok::Op("/")) => {
                    *pos += 1;
                    let r = self.parse_unary(toks, pos)?;
                    if r == 0 {
                        return Err("Divide by zero error.");
                    }
                    v = v.wrapping_div(r);
                }
                Some(ArithTok::Op("%")) => {
                    *pos += 1;
                    let r = self.parse_unary(toks, pos)?;
                    if r == 0 {
                        return Err("Divide by zero error.");
                    }
                    v = v.wrapping_rem(r);
                }
                _ => break,
            }
        }
        Ok(v)
    }

    fn parse_unary(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        match toks.get(*pos) {
            Some(ArithTok::Op("-")) => {
                *pos += 1;
                Ok(self.parse_unary(toks, pos)?.wrapping_neg())
            }
            Some(ArithTok::Op("+")) => {
                *pos += 1;
                self.parse_unary(toks, pos)
            }
            Some(ArithTok::Op("~")) => {
                *pos += 1;
                Ok(!self.parse_unary(toks, pos)?)
            }
            Some(ArithTok::Op("!")) => {
                *pos += 1;
                Ok(if self.parse_unary(toks, pos)? == 0 { 1 } else { 0 })
            }
            _ => self.parse_primary(toks, pos),
        }
    }

    fn parse_primary(&self, toks: &[ArithTok], pos: &mut usize) -> Result<i32, &'static str> {
        match toks.get(*pos) {
            Some(ArithTok::Num(n)) => {
                *pos += 1;
                Ok(*n)
            }
            Some(ArithTok::Ident(name)) => {
                *pos += 1;
                let v = self
                    .get_env(name)
                    .and_then(|s| parse_int_literal(s.trim()))
                    .unwrap_or(0);
                Ok(v)
            }
            Some(ArithTok::LParen) => {
                *pos += 1;
                let v = self.parse_bitor(toks, pos)?;
                if !matches!(toks.get(*pos), Some(ArithTok::RParen)) {
                    return Err("Unbalanced parenthesis.");
                }
                *pos += 1;
                Ok(v)
            }
            _ => Err("Missing operand."),
        }
    }

    fn resolve_path(&self, raw: &str) -> String {
        let cleaned = unquote(raw.trim()).replace('/', "\\");
        let combined = if cleaned.len() >= 2 && cleaned.as_bytes()[1] == b':' {
            if cleaned.len() == 2 {
                format!("{cleaned}\\")
            } else {
                cleaned
            }
        } else if cleaned.starts_with('\\') {
            let drv = self.cwd.chars().next().unwrap_or('C');
            format!("{drv}:{cleaned}")
        } else {
            join_win_path(&self.cwd, &cleaned)
        };
        normalize_win_path(&combined)
    }

    fn glob_matches(&self, resolved_pattern: &str) -> Vec<String> {
        let parent = parent_dir(resolved_pattern).unwrap_or_else(|| self.cwd.clone());
        let pat = file_name(resolved_pattern);
        let prefix = if parent.ends_with('\\') {
            parent.to_ascii_uppercase()
        } else {
            format!("{}\\", parent.to_ascii_uppercase())
        };
        let mut out = Vec::new();
        for (upper, (orig, _)) in &self.vfs {
            if !upper.starts_with(&prefix) {
                continue;
            }
            let rel = &orig[prefix.len()..];
            if rel.is_empty() || rel.contains('\\') {
                continue;
            }
            if wildcard_match(pat, rel) {
                out.push(orig.clone());
            }
        }
        out.sort();
        out
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CompoundOp {
    First,
    Seq,
    And,
    Or,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ForMode {
    Basic,
    Numeric,
    Dirs,
    Parse,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ArithTok {
    Num(i32),
    Ident(String),
    Op(&'static str),
    LParen,
    RParen,
}

fn tokenize_arith(expr: &str) -> Result<Vec<ArithTok>, &'static str> {
    let mut out = Vec::new();
    let bytes = expr.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'(' {
            out.push(ArithTok::LParen);
            i += 1;
        } else if b == b')' {
            out.push(ArithTok::RParen);
            i += 1;
        } else if i + 1 < bytes.len() && &expr[i..i + 2] == "<<" {
            out.push(ArithTok::Op("<<"));
            i += 2;
        } else if i + 1 < bytes.len() && &expr[i..i + 2] == ">>" {
            out.push(ArithTok::Op(">>"));
            i += 2;
        } else if let Some(op) = match b {
            b'+' => Some("+"),
            b'-' => Some("-"),
            b'*' => Some("*"),
            b'/' => Some("/"),
            b'%' => Some("%"),
            b'&' => Some("&"),
            b'|' => Some("|"),
            b'^' => Some("^"),
            b'~' => Some("~"),
            b'!' => Some("!"),
            _ => None,
        } {
            out.push(ArithTok::Op(op));
            i += 1;
        } else if b.is_ascii_digit() {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric()) {
                i += 1;
            }
            let lit = &expr[start..i];
            let n = parse_int_literal(lit).ok_or("Invalid number.")?;
            out.push(ArithTok::Num(n));
        } else if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            out.push(ArithTok::Ident(expr[start..i].to_string()));
        } else {
            return Err("Invalid number.");
        }
    }
    Ok(out)
}

fn parse_int_literal(s: &str) -> Option<i32> {
    if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        i32::from_str_radix(hex, 16).ok()
    } else if s.len() > 1 && s.starts_with('0') && s.chars().all(|c| ('0'..='7').contains(&c)) {
        i32::from_str_radix(&s[1..], 8).ok()
    } else {
        s.parse::<i32>().ok()
    }
}

fn strip_outer_quotes_cmd(s: &str) -> &str {
    let t = s.trim();
    if t.starts_with('"') && t.ends_with('"') && t.len() >= 2 {
        &t[1..t.len() - 1]
    } else {
        t
    }
}

fn unquote(s: &str) -> &str {
    if s.starts_with('"') && s.ends_with('"') && s.len() >= 2 {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn is_rem_line(s: &str) -> bool {
    if s.len() < 3 || !s[..3].eq_ignore_ascii_case("REM") {
        return false;
    }
    s.len() == 3 || s.as_bytes()[3].is_ascii_whitespace()
}

fn first_command_word(s: &str) -> &str {
    let end = s
        .find(|c: char| c.is_ascii_whitespace() || matches!(c, '(' | '&' | '|' | '>' | '<'))
        .unwrap_or(s.len());
    &s[..end]
}

fn split_command_verb(s: &str) -> (&str, &str) {
    let t = s.trim_start();
    if t.len() >= 4
        && t[..4].eq_ignore_ascii_case("ECHO")
        && t.len() > 4
        && matches!(
            t.as_bytes()[4],
            b'.' | b':' | b'+' | b';' | b',' | b'[' | b']' | b'\\'
        )
    {
        return (&t[..4], &t[4..]);
    }
    let end = t.find(char::is_whitespace).unwrap_or(t.len());
    (&t[..end], &t[end..])
}

fn split_compound_ops(input: &str) -> Vec<(CompoundOp, String)> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut cur = String::new();
    let mut pending_op = CompoundOp::First;
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if c == '^' && !in_quotes && i + 1 < chars.len() {
            cur.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '"' {
            in_quotes = !in_quotes;
            cur.push(c);
            i += 1;
            continue;
        }
        if !in_quotes {
            if c == '(' {
                depth += 1;
            } else if c == ')' && depth > 0 {
                depth -= 1;
            } else if depth == 0 {
                if c == '&' && i + 1 < chars.len() && chars[i + 1] == '&' {
                    out.push((pending_op, cur.trim().to_string()));
                    cur.clear();
                    pending_op = CompoundOp::And;
                    i += 2;
                    continue;
                }
                if c == '|' && i + 1 < chars.len() && chars[i + 1] == '|' {
                    out.push((pending_op, cur.trim().to_string()));
                    cur.clear();
                    pending_op = CompoundOp::Or;
                    i += 2;
                    continue;
                }
                if c == '&' {
                    // Do not split `2>&1` or `1>&2` redirections.
                    let prev_is_gt = cur.ends_with('>');
                    if !prev_is_gt {
                        out.push((pending_op, cur.trim().to_string()));
                        cur.clear();
                        pending_op = CompoundOp::Seq;
                        i += 1;
                        continue;
                    }
                }
            }
        }
        cur.push(c);
        i += 1;
    }
    if !cur.trim().is_empty() || !out.is_empty() {
        out.push((pending_op, cur.trim().to_string()));
    }
    out
}

fn split_pipes(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '^' && !in_quotes && i + 1 < chars.len() {
            cur.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '"' {
            in_quotes = !in_quotes;
            cur.push(c);
            i += 1;
            continue;
        }
        if !in_quotes {
            if c == '(' {
                depth += 1;
            } else if c == ')' && depth > 0 {
                depth -= 1;
            } else if depth == 0 && c == '|' {
                out.push(cur.trim().to_string());
                cur.clear();
                i += 1;
                continue;
            }
        }
        cur.push(c);
        i += 1;
    }
    out.push(cur.trim().to_string());
    out
}

fn extract_paren_block(s: &str) -> Option<(&str, &str)> {
    if !s.starts_with('(') {
        return None;
    }
    let mut in_quotes = false;
    let mut depth = 0usize;
    for (idx, c) in s.char_indices() {
        if c == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if c == '(' {
                depth += 1;
            } else if c == ')' {
                depth -= 1;
                if depth == 0 {
                    return Some((&s[1..idx], &s[idx + 1..]));
                }
            }
        }
    }
    None
}

fn parse_redirections(input: &str) -> (String, Redirection) {
    let mut redir = Redirection::default();
    let mut clean = String::new();
    let bytes = input.as_bytes();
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
            if i + 4 <= bytes.len() && &input[i..i + 4] == "2>&1" {
                redir.stderr_to_stdout = true;
                i += 4;
                continue;
            }
            if i + 4 <= bytes.len() && &input[i..i + 4] == "1>&2" {
                redir.stdout_to_stderr = true;
                i += 4;
                continue;
            }
            if i + 3 <= bytes.len() && &input[i..i + 3] == "2>>" {
                let (tok, next_i) = read_redir_target(input, i + 3);
                redir.stderr_path = Some((tok, true));
                i = next_i;
                continue;
            }
            if i + 2 <= bytes.len() && &input[i..i + 2] == "2>" {
                let (tok, next_i) = read_redir_target(input, i + 2);
                redir.stderr_path = Some((tok, false));
                i = next_i;
                continue;
            }
            if i + 2 <= bytes.len() && &input[i..i + 2] == ">>" {
                let (tok, next_i) = read_redir_target(input, i + 2);
                redir.stdout_path = Some((tok, true));
                i = next_i;
                continue;
            }
            if b == b'>' {
                if clean.ends_with('1') && (clean.len() == 1 || clean.as_bytes()[clean.len() - 2].is_ascii_whitespace()) {
                    clean.pop();
                }
                let (tok, next_i) = read_redir_target(input, i + 1);
                redir.stdout_path = Some((tok, false));
                i = next_i;
                continue;
            }
            if b == b'<' {
                let (tok, next_i) = read_redir_target(input, i + 1);
                redir.stdin_path = Some(tok);
                i = next_i;
                continue;
            }
        }
        clean.push(b as char);
        i += 1;
    }
    (clean, redir)
}

fn read_redir_target(input: &str, start: usize) -> (String, usize) {
    let bytes = input.as_bytes();
    let mut i = start;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let mut tok = String::new();
    let mut in_quotes = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes && (b.is_ascii_whitespace() || matches!(b, b'>' | b'<' | b'|' | b'&')) {
            break;
        }
        tok.push(b as char);
        i += 1;
    }
    (tok, i)
}

fn split_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for c in s.chars() {
        if c == '"' {
            in_quotes = !in_quotes;
        } else if c.is_ascii_whitespace() && !in_quotes {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn strip_keyword<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    let t = s.trim_start();
    if t.len() < kw.len() || !t[..kw.len()].eq_ignore_ascii_case(kw) {
        return None;
    }
    if t.len() == kw.len() || t.as_bytes()[kw.len()].is_ascii_whitespace() {
        Some(t[kw.len()..].trim_start())
    } else {
        None
    }
}

fn next_token(s: &str) -> (&str, &str) {
    let t = s.trim_start();
    let mut in_quotes = false;
    for (idx, c) in t.char_indices() {
        if c == '"' {
            in_quotes = !in_quotes;
        } else if c.is_ascii_whitespace() && !in_quotes {
            return (&t[..idx], t[idx..].trim_start());
        }
    }
    (t, "")
}

fn parse_double_equals(s: &str) -> Option<(&str, &str, &str)> {
    let mut in_quotes = false;
    let bytes = s.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && i + 1 < bytes.len() && bytes[i] == b'=' && bytes[i + 1] == b'=' {
            let lhs = s[..i].trim();
            let after_eq = s[i + 2..].trim_start();
            let (rhs, body) = next_token(after_eq);
            if !lhs.is_empty() && !rhs.is_empty() {
                return Some((lhs, rhs, body));
            }
        }
    }
    None
}

fn eval_gen_cmp(lhs: &str, op: &str, rhs: &str, ci: bool) -> Option<bool> {
    let ord = match (lhs.parse::<i64>(), rhs.parse::<i64>()) {
        (Ok(a), Ok(b)) => a.cmp(&b),
        _ => {
            if ci {
                lhs.to_ascii_lowercase().cmp(&rhs.to_ascii_lowercase())
            } else {
                lhs.cmp(rhs)
            }
        }
    };
    match op.to_ascii_uppercase().as_str() {
        "EQU" => Some(ord.is_eq()),
        "NEQ" => Some(ord.is_ne()),
        "LSS" => Some(ord.is_lt()),
        "LEQ" => Some(ord.is_le()),
        "GTR" => Some(ord.is_gt()),
        "GEQ" => Some(ord.is_ge()),
        _ => None,
    }
}

fn split_if_else(body: &str) -> (&str, Option<&str>) {
    let t = body.trim();
    let mut in_quotes = false;
    let mut depth = 0usize;
    let bytes = t.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if bytes[i] == b'(' {
                depth += 1;
            } else if bytes[i] == b')' && depth > 0 {
                depth -= 1;
            } else if depth == 0 && i + 4 <= bytes.len() && t[i..i + 4].eq_ignore_ascii_case("ELSE") {
                let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')';
                let next_ok = i + 4 == bytes.len() || bytes[i + 4].is_ascii_whitespace() || bytes[i + 4] == b'(';
                if prev_ok && next_ok {
                    return (t[..i].trim(), Some(t[i + 4..].trim()));
                }
            }
        }
    }
    (t, None)
}

fn parse_for_var(tok: &str) -> Option<char> {
    let s = tok.strip_prefix("%%").or_else(|| tok.strip_prefix('%'))?;
    let mut chars = s.chars();
    let c = chars.next()?;
    if chars.next().is_none() && c.is_ascii_alphabetic() {
        Some(c)
    } else {
        None
    }
}

fn split_for_set(set_inner: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for c in set_inner.chars() {
        if c == '"' {
            in_quotes = !in_quotes;
            cur.push(c);
        } else if !in_quotes && (c.is_ascii_whitespace() || matches!(c, ',' | ';')) {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn substitute_for_var(body: &str, var_char: char, val: &str) -> String {
    let needle_single = format!("%{var_char}");
    let needle_double = format!("%%{var_char}");
    body.replace(&needle_double, val).replace(&needle_single, val)
}

fn parse_for_f_options(opts: &str) -> (String, Vec<usize>, usize) {
    let mut delims = " \t".to_string();
    let mut tokens_spec = vec![0usize];
    let mut skip = 0usize;
    for part in opts.split_whitespace() {
        let lower = part.to_ascii_lowercase();
        if lower.starts_with("delims=") {
            delims = part[7..].to_string();
        } else if let Some(t) = lower.strip_prefix("tokens=") {
            let mut list = Vec::new();
            for piece in t.split(',') {
                if let Ok(n) = piece.parse::<usize>() {
                    if n >= 1 {
                        list.push(n - 1);
                    }
                }
            }
            if !list.is_empty() {
                tokens_spec = list;
            }
        } else if let Some(sk) = lower.strip_prefix("skip=") {
            if let Ok(n) = sk.parse::<usize>() {
                skip = n;
            }
        }
    }
    (delims, tokens_spec, skip)
}

fn split_delims(line: &str, delims: &str) -> Vec<String> {
    if delims.is_empty() {
        return vec![line.to_string()];
    }
    line.split(|c: char| delims.contains(c))
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

fn apply_substring(val: &str, spec: &str) -> String {
    let chars: Vec<char> = val.chars().collect();
    let len = chars.len() as isize;
    let (start_s, len_s) = match spec.find(',') {
        Some(i) => (&spec[..i], Some(&spec[i + 1..])),
        None => (spec, None),
    };
    let raw_start = start_s.parse::<isize>().unwrap_or(0);
    let start = if raw_start < 0 {
        (len + raw_start).max(0) as usize
    } else {
        raw_start.min(len) as usize
    };
    let end = match len_s.and_then(|s| s.parse::<isize>().ok()) {
        None => chars.len(),
        Some(l) if l < 0 => (len + l).max(start as isize) as usize,
        Some(l) => (start + l as usize).min(chars.len()),
    };
    if start >= end {
        String::new()
    } else {
        chars[start..end].iter().collect()
    }
}

fn replace_ci(haystack: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return haystack.to_string();
    }
    let h_low = haystack.to_ascii_lowercase();
    let n_low = needle.to_ascii_lowercase();
    let mut out = String::new();
    let mut pos = 0;
    while let Some(idx) = h_low[pos..].find(&n_low) {
        out.push_str(&haystack[pos..pos + idx]);
        out.push_str(replacement);
        pos += idx + needle.len();
    }
    out.push_str(&haystack[pos..]);
    out
}

fn join_win_path(base: &str, rel: &str) -> String {
    if base.ends_with('\\') {
        format!("{base}{rel}")
    } else {
        format!("{base}\\{rel}")
    }
}

fn normalize_win_path(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let mut drive = "C:";
    for (idx, seg) in path.split('\\').enumerate() {
        if idx == 0 && seg.len() == 2 && seg.as_bytes()[1] == b':' {
            drive = seg;
            continue;
        }
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    let drv_upper = drive.to_ascii_uppercase();
    if parts.is_empty() {
        format!("{drv_upper}\\")
    } else {
        format!("{drv_upper}\\{}", parts.join("\\"))
    }
}

fn parent_dir(path: &str) -> Option<String> {
    let norm = normalize_win_path(path);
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

fn file_name(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or(path)
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_pi, mut star_ti) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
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
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn format_u64_commas(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, ch) in s.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out.chars().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_jump_table_match_winxp_sp3() {
        assert_eq!(PE_FILE_NAME, "cmd.exe");
        assert_eq!(PE_IMAGE_BYTES, 389_120);
        assert_eq!(PE_IMAGE_BASE, 0x4AD0_0000);
        assert_eq!(PE_ENTRY_RVA, 0x5046);
        assert_eq!(PE_DIALOG_COUNT, 0);
        assert_eq!(PE_MENU_COUNT, 0);
        assert_eq!(JUMP_TABLE.len(), 59);
        assert_eq!(JUMP_TABLE[0].name, Some("DIR"));
        assert_eq!(JUMP_TABLE[25].name, Some("VER"));
        assert_eq!(JUMP_TABLE[25].handler_va, 0x4AD1_BE9A);
        assert_eq!(JUMP_TABLE[26].name, Some("VOL"));
        assert_eq!(JUMP_TABLE[27].name, Some("EXIT"));
        assert_eq!(JUMP_TABLE[40].name, Some("COLOR"));
        assert_eq!(JUMP_TABLE[41].name, Some("FOR"));
        assert_eq!(JUMP_TABLE[42].name, Some("IF"));

        // Authentic `FindCmd` extension gating for `COLOR` (flags = 0x04).
        assert!(find_cmd(INTERNAL_CMD_MAX_INDEX, "color", true).is_some());
        assert!(find_cmd(INTERNAL_CMD_MAX_INDEX, "color", false).is_none());
        assert!(find_cmd(INTERNAL_CMD_MAX_INDEX, "assoc", false).is_none());
        assert!(find_cmd(INTERNAL_CMD_MAX_INDEX, "ftype", false).is_none());
        assert_eq!(
            lookup_message(MSG_VERSION),
            Some("Microsoft Windows XP [Version %1]")
        );
        assert_eq!(
            lookup_message(MSG_COPYRIGHT),
            Some("(C) Copyright 1985-2001 Microsoft Corp.\r\n")
        );
    }

    #[test]
    fn diff_ver_and_startup_banner() {
        let mut sh = WinXpCmdRecomp::new();
        let banner = sh.run_cmdline("");
        assert_eq!(banner.exit_code, 0);
        assert_eq!(
            banner.stdout,
            "Microsoft Windows XP [Version 5.1.2600]\r\n(C) Copyright 1985-2001 Microsoft Corp.\r\n\r\n"
        );

        let ver = sh.exec_line("ver");
        assert_eq!(ver.exit_code, 0);
        assert_eq!(ver.stdout, "\r\nMicrosoft Windows XP [Version 5.1.2600]\r\n\r\n");
    }

    #[test]
    fn diff_echo_and_vol() {
        let mut sh = WinXpCmdRecomp::new();
        assert_eq!(sh.exec_line("echo").stdout, "ECHO is on.\r\n");
        assert_eq!(sh.exec_line("echo off").stdout, "");
        assert_eq!(sh.exec_line("echo").stdout, "ECHO is off.\r\n");
        assert_eq!(sh.exec_line("echo.").stdout, "\r\n");
        assert_eq!(sh.exec_line("echo hello world").stdout, "hello world\r\n");

        sh.volume_label = "WINXP".to_string();
        let vol = sh.exec_line("vol c:");
        assert_eq!(vol.exit_code, 0);
        assert_eq!(
            vol.stdout,
            " Volume in drive C is WINXP\r\n Volume Serial Number is A4B2-5126\r\n"
        );
        let bad_vol = sh.exec_line("vol z:");
        assert_eq!(bad_vol.exit_code, 1);
    }

    #[test]
    fn diff_set_expansion_and_arithmetic() {
        let mut sh = WinXpCmdRecomp::new();
        assert_eq!(sh.exec_line("set FOO=HelloWorld").exit_code, 0);
        assert_eq!(sh.exec_line("echo %FOO%").stdout, "HelloWorld\r\n");
        assert_eq!(sh.exec_line("echo %FOO:World=XP%").stdout, "HelloXP\r\n");
        assert_eq!(sh.exec_line("echo %FOO:~0,5%").stdout, "Hello\r\n");
        assert_eq!(sh.exec_line("set FOO").stdout, "FOO=HelloWorld\r\n");

        let arith = sh.exec_line("set /a X=6*7+3");
        assert_eq!(arith.exit_code, 0);
        assert_eq!(arith.stdout, "45");
        assert_eq!(sh.exec_line("echo %X%").stdout, "45\r\n");

        assert_eq!(sh.exec_line("set /a X+=5").stdout, "50");
        assert_eq!(sh.exec_line("set FOO=").exit_code, 0);
        assert_eq!(sh.exec_line("set FOO").exit_code, 1);
    }

    #[test]
    fn diff_cd_dir_type_and_file_ops() {
        let mut sh = WinXpCmdRecomp::new();
        assert_eq!(sh.exec_line("cd C:\\").exit_code, 0);
        assert_eq!(sh.exec_line("cd").stdout, "C:\\\r\n");
        assert_eq!(sh.exec_line("md work").exit_code, 0);
        assert_eq!(sh.exec_line("cd work").exit_code, 0);
        assert_eq!(sh.exec_line("echo alpha>a.txt").exit_code, 0);
        assert_eq!(sh.exec_line("echo beta>>a.txt").exit_code, 0);

        let typed = sh.exec_line("type a.txt");
        assert_eq!(typed.exit_code, 0);
        assert_eq!(typed.stdout, "alpha\r\nbeta\r\n");

        assert_eq!(sh.exec_line("copy a.txt b.txt").exit_code, 0);
        let dir_bare = sh.exec_line("dir /b *.txt");
        assert_eq!(dir_bare.exit_code, 0);
        assert_eq!(dir_bare.stdout, "a.txt\r\nb.txt\r\n");

        let dir_full = sh.exec_line("dir");
        assert_eq!(dir_full.exit_code, 0);
        assert!(dir_full.stdout.contains(" Directory of C:\\work"));
        assert!(dir_full.stdout.contains("2 File(s)"));

        assert_eq!(sh.exec_line("del b.txt").exit_code, 0);
        assert_eq!(sh.exec_line("type b.txt").exit_code, 1);
    }

    #[test]
    fn diff_if_and_for_control_flow() {
        let mut sh = WinXpCmdRecomp::new();
        assert_eq!(
            sh.exec_line("if /i foo==FOO echo MATCH else echo MISS").stdout,
            "MATCH\r\n"
        );
        assert_eq!(
            sh.exec_line("if 10 GTR 2 echo BIG else echo SMALL").stdout,
            "BIG\r\n"
        );
        assert_eq!(
            sh.exec_line("if not defined NO_SUCH_VAR echo UNDEF").stdout,
            "UNDEF\r\n"
        );
        assert_eq!(
            sh.exec_line("if cmdextversion 2 echo EXT2").stdout,
            "EXT2\r\n"
        );
        assert_eq!(
            sh.exec_line("for %i in (one two three) do @echo %i").stdout,
            "one\r\ntwo\r\nthree\r\n"
        );
        assert_eq!(
            sh.exec_line("for /L %n in (1,1,4) do @echo %n").stdout,
            "1\r\n2\r\n3\r\n4\r\n"
        );
        assert_eq!(
            sh.exec_line("for /F \"tokens=1,2 delims=,\" %a in (\"xp,2600\") do @echo %a-%b")
                .stdout,
            "xp-2600\r\n"
        );
    }

    #[test]
    fn diff_pipes_chaining_redirection_and_exit_codes() {
        let mut sh = WinXpCmdRecomp::new();
        let piped = sh.exec_line("(echo cherry & echo apple & echo banana) | sort | find \"a\"");
        assert_eq!(piped.exit_code, 0);
        assert_eq!(piped.stdout, "apple\r\nbanana\r\n");

        let chain = sh.exec_line("no_such_cmd 2>NUL || echo RECOVERED && echo DONE");
        assert_eq!(chain.exit_code, 0);
        assert_eq!(chain.stderr, "");
        assert_eq!(chain.stdout, "RECOVERED\r\nDONE\r\n");

        let unknown = sh.exec_line("definitely_not_a_cmd");
        assert_eq!(unknown.exit_code, 1);
        assert_eq!(
            unknown.stderr,
            "'definitely_not_a_cmd' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"
        );

        let cmd_c = sh.run_cmdline("/C \"ver && exit /b 42\"");
        assert_eq!(cmd_c.exit_code, 42);
        assert!(cmd_c.exited);
        assert!(cmd_c.stdout.contains("Microsoft Windows XP [Version 5.1.2600]"));
    }

    #[test]
    fn diff_setlocal_endlocal_and_pushd_popd() {
        let mut sh = WinXpCmdRecomp::new();
        sh.mkdir_p("C:\\a");
        sh.mkdir_p("C:\\b");
        sh.exec_line("cd C:\\a");
        sh.exec_line("set LOCAL_TEST=outer");
        sh.exec_line("setlocal ENABLEDELAYEDEXPANSION");
        sh.exec_line("set LOCAL_TEST=inner");
        sh.exec_line("pushd C:\\b");
        assert_eq!(sh.cwd, "C:\\b");
        assert_eq!(sh.exec_line("echo !LOCAL_TEST!").stdout, "inner\r\n");
        sh.exec_line("popd");
        assert_eq!(sh.cwd, "C:\\a");
        sh.exec_line("endlocal");
        assert_eq!(sh.get_env("LOCAL_TEST").as_deref(), Some("outer"));
        assert!(!sh.delayed_expansion);
    }

    #[test]
    fn winxp_real_exe_parity_prompt_whoami_ipconfig_taskkill_color_title_help() {
        let mut sh = WinXpCmdRecomp::new();
        // Authentic WinXP user path (never Darcy Reed)
        assert_eq!(sh.cwd, "C:\\Documents and Settings\\user");
        assert_eq!(sh.format_prompt(), "C:\\Documents and Settings\\user>");
        assert_eq!(
            sh.get_env("USERPROFILE").as_deref(),
            Some("C:\\Documents and Settings\\user")
        );

        let who = sh.exec_line("whoami");
        assert_eq!(who.exit_code, 0);
        assert_eq!(who.stdout, "winxp-pc\\user\r\n");
        assert!(!who.stdout.to_ascii_lowercase().contains("darcy"));
        let who_u = sh.exec_line("whoami /user");
        assert_eq!(who_u.exit_code, 0);
        assert!(who_u.stdout.contains("S-1-5-21-"));

        assert_eq!(sh.exec_line("hostname").stdout, "WINXP-PC\r\n");

        // ipconfig default, /all, /release, /renew, /flushdns
        let ip = sh.exec_line("ipconfig");
        assert_eq!(ip.exit_code, 0);
        assert!(ip.stdout.contains("10.0.2.15"));
        let ip_all = sh.exec_line("ipconfig /all");
        assert!(ip_all.stdout.contains("WINXP-PC"));
        assert!(ip_all.stdout.contains("00-15-5D-01-02-03"));
        let ip_rel = sh.exec_line("ipconfig /release");
        assert!(ip_rel.stdout.contains("0.0.0.0"));
        let ip_ren = sh.exec_line("ipconfig /renew");
        assert!(ip_ren.stdout.contains("10.0.2.15"));
        let ip_flush = sh.exec_line("ipconfig /flushdns");
        assert!(ip_flush.stdout.contains("Successfully flushed"));

        // tasklist + taskkill live process table
        let tl = sh.exec_line("tasklist /FO CSV /NH");
        assert_eq!(tl.exit_code, 0);
        assert!(tl.stdout.contains("\"notepad.exe\""));
        let tk = sh.exec_line("taskkill /IM notepad.exe /F");
        assert_eq!(tk.exit_code, 0);
        assert!(tk.stdout.contains("SUCCESS: Terminated process \"notepad.exe\""));
        let tl2 = sh.exec_line("tasklist /FI \"IMAGENAME eq notepad.exe\"");
        assert!(tl2.stdout.contains("No tasks are running"));
        assert_eq!(sh.exec_line("taskkill /PID 4").exit_code, 1);

        // color, title, help
        assert_eq!(sh.exec_line("color 0A").exit_code, 0);
        assert_eq!(sh.color, 0x0A);
        assert_eq!(sh.exec_line("title XP Shell").exit_code, 0);
        assert_eq!(sh.title, "XP Shell");
        assert!(sh.exec_line("help dir").stdout.contains("Displays a list"));
        assert!(sh.exec_line("help").stdout.contains("IPCONFIG"));
    }
}
