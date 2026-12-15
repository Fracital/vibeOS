//! Reassembled Windows XP Version Reporter Applet (`winver.exe`, 5632 bytes, x86, entry 0x12A5).
//!
//! All `RT_STRING` entries (`101` = `"Windows"`, `102` = `"Evaluation copy. Expires "`),
//! `VS_VERSION_INFO` fields (`5.1.2600.5512 (xpsp.080413-2105)`), `RT_MANIFEST` XML, and
//! import tables (`KERNEL32.dll`, `USER32.dll`, `SHELL32.dll`) are embedded verbatim from
//! the authentic Windows XP SP3 `winver.exe` PE binary.
//!
//! `winver.exe` itself has 0 `RT_DIALOG`, 0 `RT_MENU`, and 0 `RT_ACCELERATOR` resources;
//! its `WinMain` (`0x010011D3`) loads `IDS_APPTITLE` (`101`), inspects
//! `KUSER_SHARED_DATA.SystemExpirationDate` at `0x7FFE02C8`, optionally formats the
//! expiration timestamp via `FormatExpirationDate` (`0x0100111C`) and concatenates it onto
//! `IDS_EVALUATION` (`102`) with `StringCchCatW` (`0x0100119A`), and invokes
//! `SHELL32.dll!ShellAboutW`. The hosted `shell32.dll` `DLG_ABOUT` (`14352`) template is
//! embedded as `DLG_SHELL_ABOUT` so `WinXpWinverRecomp` drives a live `RecompDialogTree`
//! and `WM_COMMAND` dispatch.
//!
//! Disassembly addresses verified directly against `/tmp/recomp-pe/winxp-winver_winxp/winver.exe`
//! (`ImageBase = 0x01000000`, `AddressOfEntryPoint = 0x12A5`):
//! - `_start` (`0x010012A5`) -> `__security_init_cookie` (`0x010012B4`) -> `WinMain` (`0x010011D3`)
//! - `StringCopyWorkerW` (`0x01001095`), `StringLengthWorkerW` (`0x010010DE`), `StringCchCatW` (`0x0100119A`)
//! - `FormatExpirationDate` (`0x0100111C`): `FileTimeToLocalFileTime`, `FileTimeToSystemTime`,
//!   `GetDateFormatW(LOCALE_USER_DEFAULT, DATE_SHORTDATE, ...)`, `' '`,
//!   `GetTimeFormatW(LOCALE_USER_DEFAULT, TIME_NOSECONDS, ...)`
//! - `__security_check_cookie` (`0x01001327`) -> `__report_gsfailure` (`0x01001342`)

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "winver.exe";
pub const PE_IMAGE_BYTES: usize = 5_632;
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_RVA: u32 = 0x12A5;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;
pub const PE_SECTION_COUNT: usize = 3;
pub const PE_IMPORT_DLL_COUNT: usize = 3;
pub const PE_DIALOG_COUNT: usize = 0;
pub const PE_MENU_COUNT: usize = 0;
pub const PE_STRING_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 0;

// Fixed user-mode address of KUSER_SHARED_DATA.SystemExpirationDate (LARGE_INTEGER / FILETIME).
pub const KUSER_SHARED_DATA_EXPIRATION_ADDR: u32 = 0x7FFE_02C8;

// Authentic winver.exe RT_STRING IDs (0x65 and 0x66 in WinMain @ 0x010011D3).
pub const IDS_APPTITLE: u32 = 101;
pub const IDS_EVALUATION: u32 = 102;

// Exact stack buffer capacities in WinMain @ 0x010011D3 (push 0x20; mov esi, 0x80).
pub const CCH_APP_TITLE: usize = 32;
pub const CCH_EVAL_BUF: usize = 128;

// Exact Win32 NLS constants pushed in FormatExpirationDate @ 0x0100111C.
pub const LOCALE_USER_DEFAULT: u32 = 0x0400;
pub const DATE_SHORTDATE: u32 = 0x0001;
pub const TIME_NOSECONDS: u32 = 0x0002;

// Exact strsafe.h HRESULT codes returned by StringCopyWorkerW / StringLengthWorkerW.
pub const S_OK: u32 = 0x0000_0000;
pub const STRSAFE_E_INVALID_PARAMETER: u32 = 0x8007_0057;
pub const STRSAFE_E_INSUFFICIENT_BUFFER: u32 = 0x8007_007A;

// GS cookie fallback and failure exit code (__security_init_cookie / __report_gsfailure).
pub const DEFAULT_SECURITY_COOKIE: u32 = 0x0000_BB40;
pub const STATUS_STACK_BUFFER_OVERRUN: u32 = 0xC000_0409;
pub const GS_FAILURE_EXIT_CODE: u32 = 0x0502;

// Authentic shell32.dll DLG_ABOUT resource and control IDs hosted by ShellAboutW.
pub const DLG_ABOUT: u32 = 14_352;
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65_535;
pub const IDD_APPNAME: u32 = 13_095;
pub const IDD_OTHERSTUFF: u32 = 13_096;
pub const IDD_VERSION: u32 = 13_097;
pub const IDD_COPYRIGHT: u32 = 13_098;
pub const IDD_EULA: u32 = 13_099;
pub const IDD_USERNAME: u32 = 13_100;
pub const IDD_COMPANYNAME: u32 = 13_101;
pub const IDD_PHYSICAL_MEM: u32 = 13_102;
pub const IDD_DIVIDER: u32 = 13_103;

// Common Win32 notification and system command constants.
pub const BN_CLICKED: u16 = 0;
pub const SC_CLOSE: u32 = 0xF060;

// Windows XP Luna dialog face background color (#ECE9D8).
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

/// Authentic PE import descriptor table from `winver.exe` `.text` (`0x0100143C`).
pub const PE_IMPORTS: &[(&str, &[&str])] = &[
    (
        "KERNEL32.dll",
        &[
            "GetTimeFormatW",
            "GetDateFormatW",
            "FileTimeToSystemTime",
            "FileTimeToLocalFileTime",
            "GetModuleHandleW",
            "QueryPerformanceCounter",
            "GetTickCount",
            "GetCurrentThreadId",
            "GetCurrentProcessId",
            "GetSystemTimeAsFileTime",
            "TerminateProcess",
            "GetCurrentProcess",
            "UnhandledExceptionFilter",
            "SetUnhandledExceptionFilter",
        ],
    ),
    ("USER32.dll", &["LoadStringW"]),
    ("SHELL32.dll", &["ShellAboutW"]),
];

/// Verbatim `RT_STRING` table extracted from `winver.exe` `.rsrc` (lang `0x0409`).
pub const PE_STRINGS: &[(u32, &str)] = &[
    (IDS_APPTITLE, "Windows"),
    (IDS_EVALUATION, "Evaluation copy. Expires "),
];

/// Verbatim `VS_VERSION_INFO` string table from `winver.exe` `.rsrc`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PeVersionInfo {
    pub company_name: &'static str,
    pub file_description: &'static str,
    pub file_version: &'static str,
    pub internal_name: &'static str,
    pub legal_copyright: &'static str,
    pub original_filename: &'static str,
    pub product_name: &'static str,
    pub product_version: &'static str,
}

pub const PE_VERSION_INFO: PeVersionInfo = PeVersionInfo {
    company_name: "Microsoft Corporation",
    file_description: "Version Reporter Applet",
    file_version: "5.1.2600.5512 (xpsp.080413-2105)",
    internal_name: "winver",
    legal_copyright: "\u{00A9} Microsoft Corporation. All rights reserved.",
    original_filename: "WINVER.EXE",
    product_name: "Microsoft\u{00AE} Windows\u{00AE} Operating System",
    product_version: "5.1.2600.5512",
};

/// Verbatim `RT_MANIFEST` (ID 1) embedded in `winver.exe`.
pub const PE_MANIFEST_XML: &str = concat!(
    "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n",
    "<assembly xmlns=\"urn:schemas-microsoft-com:asm.v1\" manifestVersion=\"1.0\">\r\n",
    "<assemblyIdentity\r\n",
    "    name=\"Microsoft.Windows.Shell.winver\"\r\n",
    "    processorArchitecture=\"x86\"\r\n",
    "    version=\"5.1.0.0\"\r\n",
    "    type=\"win32\"/>\r\n",
    "<description>Windows Shell</description>\r\n",
    "<dependency>\r\n",
    "    <dependentAssembly>\r\n",
    "        <assemblyIdentity\r\n",
    "            type=\"win32\"\r\n",
    "            name=\"Microsoft.Windows.Common-Controls\"\r\n",
    "            version=\"6.0.0.0\"\r\n",
    "            processorArchitecture=\"x86\"\r\n",
    "            publicKeyToken=\"6595b64144ccf1df\"\r\n",
    "            language=\"*\"\r\n",
    "        />\r\n",
    "    </dependentAssembly>\r\n",
    "</dependency>\r\n",
    "</assembly>",
);

/// Looks up a string resource in `winver.exe` (`USER32.dll!LoadStringW`).
pub fn load_string(id: u32) -> Option<&'static str> {
    PE_STRINGS
        .iter()
        .find_map(|&(res_id, text)| if res_id == id { Some(text) } else { None })
}

// Hosted shell32.dll DLG_ABOUT (14352) control template displayed by ShellAboutW.
pub const DLG_SHELL_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_APPNAME,
        class_name: "STATIC",
        text: "Microsoft Windows",
        style: 0x5002_0080, // WS_CHILD | WS_VISIBLE | SS_NOPREFIX | WS_GROUP
        ex_style: 0,
        x: 34,
        y: 55,
        cx: 225,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_VERSION,
        class_name: "STATIC",
        text: "Version 5.1 (Build 2600.xpsp.080413-2105 : Service Pack 3)",
        style: 0x5002_0080,
        ex_style: 0,
        x: 34,
        y: 67,
        cx: 225,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright (C) 1981-2001 Microsoft Corporation",
        style: 0x5002_0080,
        ex_style: 0,
        x: 34,
        y: 79,
        cx: 225,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_OTHERSTUFF,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0,
        x: 34,
        y: 92,
        cx: 225,
        cy: 12,
    },
    RecompControlSpec {
        id: IDD_EULA,
        class_name: "STATIC",
        text: "This product is licensed under the terms of the End-User License Agreement to:",
        style: 0x5002_0100, // WS_CHILD | WS_VISIBLE | SS_NOTIFY
        ex_style: 0,
        x: 34,
        y: 112,
        cx: 225,
        cy: 18,
    },
    RecompControlSpec {
        id: IDD_USERNAME,
        class_name: "STATIC",
        text: "User",
        style: 0x5002_0080,
        ex_style: 0,
        x: 42,
        y: 132,
        cx: 215,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_COMPANYNAME,
        class_name: "STATIC",
        text: "Organization",
        style: 0x5002_0080,
        ex_style: 0,
        x: 42,
        y: 143,
        cx: 215,
        cy: 10,
    },
    RecompControlSpec {
        id: IDD_DIVIDER,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010, // WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ
        ex_style: 0,
        x: 34,
        y: 158,
        cx: 230,
        cy: 1,
    },
    RecompControlSpec {
        id: IDD_PHYSICAL_MEM,
        class_name: "STATIC",
        text: "Physical memory available to Windows:      524,288 KB",
        style: 0x5002_0080,
        ex_style: 0,
        x: 34,
        y: 165,
        cx: 225,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5003_0001, // WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON
        ex_style: 0,
        x: 214,
        y: 182,
        cx: 50,
        cy: 14,
    },
];

/// Hosted `shell32.dll` `DLG_ABOUT` (`14352`) dialog template invoked by `ShellAboutW`.
pub const DLG_SHELL_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_ABOUT,
    title: "About Windows",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_00C4, // WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 275,
    cy: 205,
    controls: DLG_SHELL_ABOUT_CONTROLS,
};

pub const DIALOGS: &[RecompDialogSpec] = &[DLG_SHELL_ABOUT];
pub const MENUS: &[RecompMenuItem] = &[];
pub const ACCELERATORS: &[RecompAccel] = &[];

/// Reassembled `StringCopyWorkerW` (`0x01001095`).
///
/// Copies UTF-16 code units from `src` into `dest[..cch_dest]`, always null-terminating
/// when `cch_dest > 0`. Returns `S_OK`, `STRSAFE_E_INVALID_PARAMETER` (`0x80070057`), or
/// `STRSAFE_E_INSUFFICIENT_BUFFER` (`0x8007007A`).
pub fn string_copy_worker_w(dest: &mut [u16], cch_dest: usize, src: &[u16]) -> u32 {
    if cch_dest == 0 || cch_dest > dest.len() {
        return STRSAFE_E_INVALID_PARAMETER;
    }
    let mut remaining = cch_dest;
    let mut dst_idx = 0usize;
    let mut src_idx = 0usize;
    while remaining > 0 {
        let ch = src.get(src_idx).copied().unwrap_or(0);
        if ch == 0 {
            break;
        }
        dest[dst_idx] = ch;
        dst_idx += 1;
        src_idx += 1;
        remaining -= 1;
    }
    let hr = if remaining == 0 {
        dst_idx -= 1;
        STRSAFE_E_INSUFFICIENT_BUFFER
    } else {
        S_OK
    };
    dest[dst_idx] = 0;
    hr
}

/// Reassembled `StringLengthWorkerW` (`0x010010DE`).
///
/// Scans up to `cch_max` UTF-16 code units for a null terminator and returns `(hr, len)`.
pub fn string_length_worker_w(buf: &[u16], cch_max: usize) -> (u32, usize) {
    let limit = cch_max.min(buf.len());
    let mut remaining = limit;
    let mut idx = 0usize;
    while remaining > 0 && buf[idx] != 0 {
        idx += 1;
        remaining -= 1;
    }
    if remaining == 0 {
        (STRSAFE_E_INVALID_PARAMETER, 0)
    } else {
        (S_OK, limit - remaining)
    }
}

/// Reassembled `StringCchCatW` (`0x0100119A`).
///
/// Appends null-terminated `src` onto `dest` within `cch_dest` UTF-16 code units.
pub fn string_cch_cat_w(dest: &mut [u16], cch_dest: usize, src: &[u16]) -> u32 {
    let (hr, existing_len) = string_length_worker_w(dest, cch_dest);
    if (hr as i32) < 0 {
        return hr;
    }
    string_copy_worker_w(&mut dest[existing_len..], cch_dest - existing_len, src)
}

/// Win32 `SYSTEMTIME` structure used by `FormatExpirationDate` (`0x0100111C`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SystemTime {
    pub year: u16,
    pub month: u16,
    pub day_of_week: u16,
    pub day: u16,
    pub hour: u16,
    pub minute: u16,
    pub second: u16,
    pub milliseconds: u16,
}

/// Converts a Win32 `FILETIME` (100-ns ticks since 1601-01-01 00:00:00) to `SystemTime`.
///
/// Matches `KERNEL32.dll!FileTimeToSystemTime` for non-negative 64-bit timestamps.
pub fn filetime_to_system_time(filetime: u64) -> Option<SystemTime> {
    // Reject negative signed FILETIME values (bit 63 set), matching Win32 FileTimeToSystemTime.
    if (filetime as i64) < 0 {
        return None;
    }
    const TICKS_PER_MS: u64 = 10_000;
    const MS_PER_DAY: u64 = 86_400_000;

    let total_ms = filetime / TICKS_PER_MS;
    let days_since_1601 = (total_ms / MS_PER_DAY) as i64;
    let ms_in_day = total_ms % MS_PER_DAY;

    let hour = (ms_in_day / 3_600_000) as u16;
    let minute = ((ms_in_day / 60_000) % 60) as u16;
    let second = ((ms_in_day / 1_000) % 60) as u16;
    let milliseconds = (ms_in_day % 1_000) as u16;

    // 1601-01-01 was a Monday (day_of_week = 1, where Sunday = 0).
    let day_of_week = ((days_since_1601 + 1).rem_euclid(7)) as u16;

    // Shift epoch from 1601-01-01 to 0000-03-01 proleptic Gregorian (Howard Hinnant algorithm).
    // Days from 0000-03-01 to 1601-01-01 = 4 * 146_097 + 306 = 584_694.
    let z = days_since_1601 + 584_694;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u16;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u16;
    if month <= 2 {
        year += 1;
    }
    if !(1601..=30827).contains(&year) {
        return None;
    }

    Some(SystemTime {
        year: year as u16,
        month,
        day_of_week,
        day,
        hour,
        minute,
        second,
        milliseconds,
    })
}

/// Applies a local timezone offset in minutes (`FileTimeToLocalFileTime`).
pub fn filetime_to_local_filetime(utc_filetime: u64, tz_offset_minutes: i32) -> Option<u64> {
    const TICKS_PER_MINUTE: i128 = 600_000_000;
    let shifted = (utc_filetime as i128) + (tz_offset_minutes as i128) * TICKS_PER_MINUTE;
    if shifted < 0 || shifted > i64::MAX as i128 {
        return None;
    }
    Some(shifted as u64)
}

/// Formats `DATE_SHORTDATE` (`M/d/yyyy`, en-US default locale `0x0400`).
pub fn format_date_short_us(st: &SystemTime) -> String {
    format!("{}/{}/{}", st.month, st.day, st.year)
}

/// Formats `TIME_NOSECONDS` (`h:mm AM/PM`, en-US default locale `0x0400`).
pub fn format_time_no_seconds_us(st: &SystemTime) -> String {
    let (hour12, suffix) = match st.hour {
        0 => (12, "AM"),
        1..=11 => (st.hour, "AM"),
        12 => (12, "PM"),
        _ => (st.hour - 12, "PM"),
    };
    format!("{}:{:02} {}", hour12, st.minute, suffix)
}

/// Reassembled `FormatExpirationDate` (`0x0100111C`).
///
/// Mirrors the exact call sequence:
/// 1. `FileTimeToLocalFileTime`
/// 2. `FileTimeToSystemTime`
/// 3. `GetDateFormatW(LOCALE_USER_DEFAULT, DATE_SHORTDATE, ...)`
/// 4. Append `' '`
/// 5. `GetTimeFormatW(LOCALE_USER_DEFAULT, TIME_NOSECONDS, ...)`
pub fn format_expiration_date(
    expiration_filetime: u64,
    tz_offset_minutes: i32,
    cch_buf: usize,
) -> Option<String> {
    if cch_buf < 2 {
        return None;
    }
    let local_ft = filetime_to_local_filetime(expiration_filetime, tz_offset_minutes)?;
    let st = filetime_to_system_time(local_ft)?;
    let date_str = format_date_short_us(&st);
    let date_utf16_len = date_str.encode_utf16().count();
    // GetDateFormatW returns char count including NUL; must fit with trailing space + NUL.
    if date_utf16_len + 2 > cch_buf {
        return None;
    }
    let time_str = format_time_no_seconds_us(&st);
    let mut out = String::with_capacity(date_str.len() + 1 + time_str.len());
    out.push_str(&date_str);
    out.push(' ');
    let remaining_for_time = cch_buf.saturating_sub(date_utf16_len + 2);
    if time_str.encode_utf16().count() <= remaining_for_time {
        out.push_str(&time_str);
    }
    Some(out)
}

/// Exact arguments passed by `winver.exe` `WinMain` (`0x010011D3`) to `SHELL32.dll!ShellAboutW`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellAboutArgs {
    pub app_title: String,
    pub other_stuff: Option<String>,
}

/// Reassembled `WinMain` (`0x010011D3`) string preparation before calling `ShellAboutW`.
pub fn win_main_prepare_shell_about(
    system_expiration_filetime: u64,
    tz_offset_minutes: i32,
) -> Option<ShellAboutArgs> {
    // LoadStringW(GetModuleHandleW(NULL), 101, szAppTitle, 32)
    let raw_title = load_string(IDS_APPTITLE)?;
    let mut title_buf = [0u16; CCH_APP_TITLE];
    let title_src: Vec<u16> = raw_title.encode_utf16().chain(Some(0)).collect();
    let _ = string_copy_worker_w(&mut title_buf, CCH_APP_TITLE, &title_src);
    let app_title = utf16z_to_string(&title_buf);

    if system_expiration_filetime == 0 {
        // Retail / non-evaluation build: ShellAboutW(NULL, szAppTitle, NULL, NULL)
        return Some(ShellAboutArgs {
            app_title,
            other_stuff: None,
        });
    }

    // Evaluation build: format expiration date, load IDS_EVALUATION (102), StringCchCatW.
    let formatted_date =
        format_expiration_date(system_expiration_filetime, tz_offset_minutes, CCH_EVAL_BUF)?;
    let raw_eval = load_string(IDS_EVALUATION)?;
    let mut eval_buf = [0u16; CCH_EVAL_BUF];
    let eval_src: Vec<u16> = raw_eval.encode_utf16().chain(Some(0)).collect();
    let _ = string_copy_worker_w(&mut eval_buf, CCH_EVAL_BUF, &eval_src);
    let date_src: Vec<u16> = formatted_date.encode_utf16().chain(Some(0)).collect();
    let _ = string_cch_cat_w(&mut eval_buf, CCH_EVAL_BUF, &date_src);

    Some(ShellAboutArgs {
        app_title,
        other_stuff: Some(utf16z_to_string(&eval_buf)),
    })
}

fn utf16z_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/// Formats an unsigned integer with ASCII comma thousands separators (e.g. `524,288`).
pub fn format_number_with_commas(value: u64) -> String {
    let digits = value.to_string();
    let len = digits.len();
    let mut out = String::with_capacity(len + len / 3);
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// System state read by `winver.exe` and `shell32.dll!ShellAboutW` (`_InitAboutDlg`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WinverSystemConfig {
    /// `KUSER_SHARED_DATA.SystemExpirationDate` at `0x7FFE02C8` (0 for retail builds).
    pub system_expiration_filetime: u64,
    /// Local timezone offset in minutes applied by `FileTimeToLocalFileTime`.
    pub tz_offset_minutes: i32,
    pub registered_user: String,
    pub registered_org: String,
    pub physical_memory_kb: u64,
    pub build_lab: String,
    pub service_pack: String,
}

impl Default for WinverSystemConfig {
    fn default() -> Self {
        Self {
            system_expiration_filetime: 0,
            tz_offset_minutes: 0,
            registered_user: "User".to_string(),
            registered_org: "Microsoft".to_string(),
            physical_memory_kb: 524_288,
            build_lab: "2600.xpsp.080413-2105".to_string(),
            service_pack: "Service Pack 3".to_string(),
        }
    }
}

/// Side-effect actions emitted by `WinXpWinverRecomp`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WinverAction {
    ShellAboutInvoked {
        app_title: String,
        other_stuff: Option<String>,
    },
    OpenEula(&'static str),
    EndDialog(u32),
    PostQuitMessage(i32),
}

/// Keyboard keys handled by `AboutDlgProc`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WinverKey {
    Enter,
    Escape,
    Space,
}

/// Live reassembled Windows XP `winver.exe` state machine driving `RecompDialogTree`.
#[derive(Clone, Debug)]
pub struct WinXpWinverRecomp {
    pub config: WinverSystemConfig,
    pub shell_about_args: ShellAboutArgs,
    pub dialog_tree: RecompDialogTree,
    pub closed: bool,
    pub exit_code: i32,
    pub pending_actions: Vec<WinverAction>,
    pub eula_viewer_open: bool,
    pub hovered_eula: bool,
    pub ok_pressed: bool,
}

impl Default for WinXpWinverRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpWinverRecomp {
    /// Launches `winver.exe` with default retail Windows XP SP3 configuration.
    pub fn new() -> Self {
        Self::with_config(WinverSystemConfig::default())
    }

    /// Launches `winver.exe` with custom `KUSER_SHARED_DATA` / registry / memory state.
    pub fn with_config(config: WinverSystemConfig) -> Self {
        let shell_about_args = win_main_prepare_shell_about(
            config.system_expiration_filetime,
            config.tz_offset_minutes,
        )
        .unwrap_or_else(|| ShellAboutArgs {
            app_title: "Windows".to_string(),
            other_stuff: None,
        });

        let mut dialog_tree = RecompDialogTree::from_spec(
            &DLG_SHELL_ABOUT,
            0x0001_0000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        dialog_tree.title = format!("About {}", shell_about_args.app_title);

        let version_line = if config.service_pack.is_empty() {
            format!("Version 5.1 (Build {})", config.build_lab)
        } else {
            format!(
                "Version 5.1 (Build {} : {})",
                config.build_lab, config.service_pack
            )
        };
        let phys_mem_line = format!(
            "Physical memory available to Windows:      {} KB",
            format_number_with_commas(config.physical_memory_kb)
        );

        dialog_tree.set_dlg_item_text(IDD_APPNAME, format!("Microsoft {}", shell_about_args.app_title));
        dialog_tree.set_dlg_item_text(IDD_VERSION, version_line);
        dialog_tree.set_dlg_item_text(
            IDD_COPYRIGHT,
            "Copyright (C) 1981-2001 Microsoft Corporation",
        );
        dialog_tree.set_dlg_item_text(
            IDD_OTHERSTUFF,
            shell_about_args
                .other_stuff
                .clone()
                .unwrap_or_default(),
        );
        dialog_tree.set_dlg_item_text(IDD_USERNAME, config.registered_user.clone());
        dialog_tree.set_dlg_item_text(IDD_COMPANYNAME, config.registered_org.clone());
        dialog_tree.set_dlg_item_text(IDD_PHYSICAL_MEM, phys_mem_line);

        let pending_actions = vec![WinverAction::ShellAboutInvoked {
            app_title: shell_about_args.app_title.clone(),
            other_stuff: shell_about_args.other_stuff.clone(),
        }];

        Self {
            config,
            shell_about_args,
            dialog_tree,
            closed: false,
            exit_code: 0,
            pending_actions,
            eula_viewer_open: false,
            hovered_eula: false,
            ok_pressed: false,
        }
    }

    /// Dispatches `WM_COMMAND` to `AboutDlgProc`.
    pub fn wm_command(&mut self, control_id: u32, notify_code: u16) -> bool {
        if self.closed {
            return false;
        }
        match (control_id, notify_code) {
            (IDOK, BN_CLICKED) | (IDCANCEL, BN_CLICKED) => {
                self.close_with_result(control_id);
                true
            }
            (IDD_EULA, BN_CLICKED) => {
                self.eula_viewer_open = !self.eula_viewer_open;
                self.pending_actions
                    .push(WinverAction::OpenEula("eula.txt"));
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_SYSCOMMAND` (`SC_CLOSE`).
    pub fn wm_syscommand(&mut self, cmd: u32) -> bool {
        if self.closed {
            return false;
        }
        if (cmd & 0xFFF0) == SC_CLOSE {
            self.close_with_result(IDCANCEL);
            return true;
        }
        false
    }

    /// Dispatches a keyboard press inside the modal `About Windows` dialog.
    pub fn press_key(&mut self, key: WinverKey) -> bool {
        match key {
            WinverKey::Enter | WinverKey::Space => self.wm_command(IDOK, BN_CLICKED),
            WinverKey::Escape => self.wm_command(IDCANCEL, BN_CLICKED),
        }
    }

    /// Hit-tests client pixel coordinates `(x, y)` against `RecompDialogTree` and dispatches click.
    pub fn click_at(&mut self, x: i32, y: i32) -> bool {
        if self.closed {
            return false;
        }
        if let Some(ctrl_id) = self.dialog_tree.hit_test_control(x, y) {
            return self.wm_command(ctrl_id, BN_CLICKED);
        }
        false
    }

    /// Returns `(x, y, w, h)` of the clickable EULA link in client coordinates.
    pub fn eula_link_rect(width: u32, height: u32) -> (i32, i32, i32, i32) {
        let y = (height as i32 - 84).max(168);
        (56, y, (width as i32 - 76).max(160), 18)
    }

    /// Returns `(x, y, w, h)` of the bottom-right OK button in client coordinates.
    pub fn ok_button_rect(width: u32, height: u32) -> (i32, i32, i32, i32) {
        ((width as i32 - 88).max(16), (height as i32 - 34).max(40), 75, 23)
    }

    /// Handles a left mouse button press on the EULA link or OK button.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.closed {
            return false;
        }
        let (ox, oy, ow, oh) = Self::ok_button_rect(width, height);
        if x >= ox && x < ox + ow && y >= oy && y < oy + oh {
            self.ok_pressed = true;
            return true;
        }
        let (ex, ey, ew, eh) = Self::eula_link_rect(width, height);
        if x >= ex && x < ex + ew && y >= ey && y < ey + eh {
            return self.wm_command(IDD_EULA, BN_CLICKED);
        }
        self.click_at(x, y)
    }

    /// Updates hover state for the clickable EULA link.
    pub fn wm_mousemove(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.closed {
            return false;
        }
        let (ex, ey, ew, eh) = Self::eula_link_rect(width, height);
        let over = x >= ex && x < ex + ew && y >= ey && y < ey + eh;
        if over != self.hovered_eula {
            self.hovered_eula = over;
            return true;
        }
        false
    }

    /// Completes an OK button click on mouse release.
    pub fn wm_lbuttonup(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if !self.ok_pressed {
            return false;
        }
        self.ok_pressed = false;
        let (ox, oy, ow, oh) = Self::ok_button_rect(width, height);
        if x >= ox && x < ox + ow && y >= oy && y < oy + oh {
            return self.wm_command(IDOK, BN_CLICKED);
        }
        true
    }

    /// Dispatches a Win32 virtual key (`VK_RETURN`, `VK_SPACE`, `VK_ESCAPE`, `'E'` for EULA).
    pub fn wm_keydown(&mut self, vk: u32) -> bool {
        if self.closed {
            return false;
        }
        match vk {
            0x0D => self.press_key(WinverKey::Enter),
            0x20 => self.press_key(WinverKey::Space),
            0x1B => {
                if self.eula_viewer_open {
                    self.eula_viewer_open = false;
                    true
                } else {
                    self.press_key(WinverKey::Escape)
                }
            }
            0x45 => self.wm_command(IDD_EULA, BN_CLICKED),
            _ => false,
        }
    }

    /// Renders the Windows XP `About Windows` dialog with authentic banner and `draw_text_rgba32`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&XP_DIALOG_BG_RGBA);
        }

        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_shadow = [0x80, 0x80, 0x80, 0xFF];
        let c_dark = [0x40, 0x40, 0x40, 0xFF];

        // 1. Royal-blue Windows XP header banner + orange accent bar.
        let banner_h = 68i32.min(h as i32);
        for py in 0..banner_h {
            let t = (py as u32 * 255) / (banner_h.max(1) as u32);
            let r = (18 + (t * 36) / 255) as u8;
            let g = (58 + (t * 68) / 255) as u8;
            let b = (158 + (t * 62) / 255) as u8;
            winver_fill_rect(&mut buf, w, h, 0, py, w as i32, 1, [r, g, b, 0xFF]);
        }
        // 4-color Windows XP flag mark on left of banner.
        winver_fill_rect(&mut buf, w, h, 16, 16, 14, 14, [0xE8, 0x4C, 0x24, 0xFF]);
        winver_fill_rect(&mut buf, w, h, 32, 16, 14, 14, [0x7C, 0xB8, 0x2F, 0xFF]);
        winver_fill_rect(&mut buf, w, h, 16, 32, 14, 14, [0x24, 0x98, 0xE8, 0xFF]);
        winver_fill_rect(&mut buf, w, h, 32, 32, 14, 14, [0xF6, 0xBD, 0x22, 0xFF]);

        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            58,
            14,
            "Microsoft",
            [0xD8, 0xE8, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            (w as i32 - 12).max(58),
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            58,
            28,
            "Windows XP",
            c_white,
            crate::ported::text_render::TextStyle::bold(18.0),
            (w as i32 - 12).max(58),
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            58,
            49,
            "Professional",
            [0xE6, 0xF0, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            (w as i32 - 12).max(58),
        );
        // Classic XP orange-gold separator stripe.
        winver_fill_rect(&mut buf, w, h, 0, banner_h, w as i32, 3, [0xE6, 0x95, 0x28, 0xFF]);

        // 2. Body: either inline EULA preview or standard About Windows details.
        let max_x = (w as i32 - 16).max(60);
        if self.eula_viewer_open {
            let box_h = (h as i32 - banner_h - 60).max(40);
            winver_fill_rect(&mut buf, w, h, 16, banner_h + 12, (w as i32 - 32).max(40), box_h, c_white);
            winver_draw_sunken(&mut buf, w, h, 16, banner_h + 12, (w as i32 - 32).max(40), box_h, c_dark, c_white);
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                24,
                banner_h + 18,
                "END-USER LICENSE AGREEMENT FOR MICROSOFT SOFTWARE",
                c_black,
                crate::ported::text_render::TextStyle::bold(10.5),
                max_x - 8,
            );
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                24,
                banner_h + 36,
                "IMPORTANT-READ CAREFULLY: This End-User License Agreement (EULA)",
                c_black,
                crate::ported::text_render::TextStyle::regular(10.0),
                max_x - 8,
            );
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                24,
                banner_h + 52,
                "is a legal agreement between you and Microsoft Corporation.",
                c_black,
                crate::ported::text_render::TextStyle::regular(10.0),
                max_x - 8,
            );
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                24,
                banner_h + 72,
                "Click the link below or press Esc to return to About Windows.",
                c_shadow,
                crate::ported::text_render::TextStyle::regular(10.0),
                max_x - 8,
            );
        } else {
            let app_name = self.dialog_tree.get_dlg_item_text(IDD_APPNAME).unwrap_or("Microsoft Windows");
            let version = self.dialog_tree.get_dlg_item_text(IDD_VERSION).unwrap_or("Version 5.1");
            let copyright = self.dialog_tree.get_dlg_item_text(IDD_COPYRIGHT).unwrap_or("");
            let other = self.dialog_tree.get_dlg_item_text(IDD_OTHERSTUFF).unwrap_or("");
            let user = self.dialog_tree.get_dlg_item_text(IDD_USERNAME).unwrap_or("");
            let org = self.dialog_tree.get_dlg_item_text(IDD_COMPANYNAME).unwrap_or("");

            let mut cy = banner_h + 14;
            for line in [app_name, version, copyright] {
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    56,
                    cy,
                    line,
                    c_black,
                    crate::ported::text_render::TextStyle::regular(11.0),
                    max_x,
                );
                cy += 16;
            }
            if !other.is_empty() {
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    56,
                    cy + 2,
                    other,
                    [0x8B, 0x1A, 0x1A, 0xFF],
                    crate::ported::text_render::TextStyle::bold(10.5),
                    max_x,
                );
                cy += 18;
            }
            cy += 8;
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                56,
                cy,
                "This product is licensed under the terms of the:",
                c_black,
                crate::ported::text_render::TextStyle::regular(10.5),
                max_x,
            );
            cy += 18;
            for lic_line in [user, org] {
                if !lic_line.is_empty() {
                    crate::ported::text_render::draw_text_rgba32(
                        &mut buf,
                        w,
                        72,
                        cy,
                        lic_line,
                        c_black,
                        crate::ported::text_render::TextStyle::regular(10.5),
                        max_x,
                    );
                    cy += 15;
                }
            }
        }

        // 3. Clickable EULA hyperlink.
        let (ex, ey, ew, eh) = Self::eula_link_rect(width, height);
        let link_col = if self.hovered_eula {
            [0xCC, 0x22, 0x22, 0xFF]
        } else {
            [0x00, 0x33, 0x99, 0xFF]
        };
        let link_text = if self.eula_viewer_open {
            "Back to About Windows"
        } else {
            "End-User License Agreement"
        };
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            ex,
            ey + 2,
            link_text,
            link_col,
            crate::ported::text_render::TextStyle::regular(10.5),
            (ex + ew).min(max_x),
        );
        winver_fill_rect(&mut buf, w, h, ex, ey + eh - 3, 156.min(ew), 1, link_col);

        // 4. Etched divider + physical memory line.
        let div_y = (h as i32 - 60).max(ey + eh + 4);
        winver_fill_rect(&mut buf, w, h, 16, div_y, (w as i32 - 32).max(16), 1, c_shadow);
        winver_fill_rect(&mut buf, w, h, 16, div_y + 1, (w as i32 - 32).max(16), 1, c_white);
        let mem = self
            .dialog_tree
            .get_dlg_item_text(IDD_PHYSICAL_MEM)
            .unwrap_or("Physical memory available to Windows: 524,288 KB");
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            56,
            div_y + 8,
            mem,
            c_black,
            crate::ported::text_render::TextStyle::regular(10.5),
            max_x,
        );

        // 5. Classic 3D OK button.
        let (ox, oy, ow, oh) = Self::ok_button_rect(width, height);
        if self.ok_pressed {
            winver_fill_rect(&mut buf, w, h, ox, oy, ow, oh, [0xC4, 0xC0, 0xB8, 0xFF]);
            winver_draw_sunken(&mut buf, w, h, ox, oy, ow, oh, c_dark, c_white);
        } else {
            winver_draw_raised(&mut buf, w, h, ox, oy, ow, oh, XP_DIALOG_BG_RGBA, c_white, c_dark);
        }
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            ox + 28,
            oy + 6,
            "OK",
            c_black,
            crate::ported::text_render::TextStyle::bold(11.0),
            ox + ow - 4,
        );

        buf
    }

    fn close_with_result(&mut self, dialog_result: u32) {
        self.closed = true;
        self.exit_code = 0;
        self.pending_actions
            .push(WinverAction::EndDialog(dialog_result));
        self.pending_actions.push(WinverAction::PostQuitMessage(0));
    }
}

fn winver_fill_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    rgba: [u8; 4],
) {
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + rw).clamp(0, w as i32) as usize;
    let y1 = (y + rh).clamp(0, h as i32) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn winver_draw_raised(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    face: [u8; 4],
    light: [u8; 4],
    dark: [u8; 4],
) {
    winver_fill_rect(buf, w, h, x, y, rw, rh, face);
    winver_fill_rect(buf, w, h, x, y, rw, 1, light);
    winver_fill_rect(buf, w, h, x, y, 1, rh, light);
    winver_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, dark);
    winver_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, dark);
}

fn winver_draw_sunken(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    dark: [u8; 4],
    light: [u8; 4],
) {
    winver_fill_rect(buf, w, h, x, y, rw, 1, dark);
    winver_fill_rect(buf, w, h, x, y, 1, rh, dark);
    winver_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, light);
    winver_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, light);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_imports_and_strings_match_authentic_binary() {
        assert_eq!(PE_FILE_NAME, "winver.exe");
        assert_eq!(PE_IMAGE_BYTES, 5_632);
        assert_eq!(PE_ENTRY_RVA, 0x12A5);
        assert_eq!(PE_MACHINE, 0x014C);
        assert_eq!(PE_SECTION_COUNT, 3);
        assert_eq!(PE_IMPORT_DLL_COUNT, 3);
        assert_eq!(PE_DIALOG_COUNT, 0);
        assert_eq!(PE_MENU_COUNT, 0);
        assert_eq!(PE_STRING_COUNT, 2);
        assert_eq!(PE_ACCEL_COUNT, 0);

        assert_eq!(PE_IMPORTS.len(), 3);
        assert_eq!(PE_IMPORTS[0].0, "KERNEL32.dll");
        assert_eq!(PE_IMPORTS[0].1.len(), 14);
        assert_eq!(PE_IMPORTS[1], ("USER32.dll", &["LoadStringW"][..]));
        assert_eq!(PE_IMPORTS[2], ("SHELL32.dll", &["ShellAboutW"][..]));

        assert_eq!(load_string(IDS_APPTITLE), Some("Windows"));
        assert_eq!(
            load_string(IDS_EVALUATION),
            Some("Evaluation copy. Expires ")
        );
        assert_eq!(load_string(999), None);

        assert_eq!(
            PE_VERSION_INFO.file_version,
            "5.1.2600.5512 (xpsp.080413-2105)"
        );
        assert_eq!(PE_VERSION_INFO.original_filename, "WINVER.EXE");
        assert!(PE_MANIFEST_XML.contains("Microsoft.Windows.Shell.winver"));
        assert!(PE_MANIFEST_XML.contains("Microsoft.Windows.Common-Controls"));
    }

    #[test]
    fn strsafe_workers_match_disassembly_semantics() {
        let mut buf = [0u16; 8];
        let src: Vec<u16> = "Hello".encode_utf16().chain(Some(0)).collect();
        assert_eq!(string_copy_worker_w(&mut buf, 8, &src), S_OK);
        assert_eq!(utf16z_to_string(&buf), "Hello");
        assert_eq!(string_length_worker_w(&buf, 8), (S_OK, 5));

        // Concatenation that fits.
        let tail: Vec<u16> = "!".encode_utf16().chain(Some(0)).collect();
        assert_eq!(string_cch_cat_w(&mut buf, 8, &tail), S_OK);
        assert_eq!(utf16z_to_string(&buf), "Hello!");

        // Concatenation that overflows truncates and returns STRSAFE_E_INSUFFICIENT_BUFFER.
        let overflow: Vec<u16> = "12345".encode_utf16().chain(Some(0)).collect();
        assert_eq!(
            string_cch_cat_w(&mut buf, 8, &overflow),
            STRSAFE_E_INSUFFICIENT_BUFFER
        );
        assert_eq!(utf16z_to_string(&buf), "Hello!1");

        // Zero capacity returns STRSAFE_E_INVALID_PARAMETER.
        assert_eq!(
            string_copy_worker_w(&mut buf, 0, &src),
            STRSAFE_E_INVALID_PARAMETER
        );
        assert_eq!(
            string_length_worker_w(&[b'A' as u16; 4], 4),
            (STRSAFE_E_INVALID_PARAMETER, 0)
        );
    }

    #[test]
    fn filetime_and_expiration_date_formatting() {
        // Epoch 0 = 1601-01-01 00:00:00 (Monday).
        let epoch = filetime_to_system_time(0).expect("1601 epoch");
        assert_eq!(
            (epoch.year, epoch.month, epoch.day, epoch.day_of_week),
            (1601, 1, 1, 1)
        );

        // Unix epoch 1970-01-01 00:00:00 (Thursday) = 116_444_736_000_000_000.
        let unix = filetime_to_system_time(116_444_736_000_000_000).expect("1970 epoch");
        assert_eq!(
            (unix.year, unix.month, unix.day, unix.day_of_week),
            (1970, 1, 1, 4)
        );

        // 2008-04-13 14:37:00 UTC = 128_525_710_200_000_000 (100-ns ticks since 1601-01-01).
        // Days from 1601-01-01 to 2008-04-13:
        // 407 years (1601..2008): 407*365 + 98 leap days (1604..2004 = 101 - 3 century non-leaps 1700,1800,1900)
        // + Jan(31) + Feb(29, 2008 leap) + Mar(31) + 12 days = 148_653 + 103 = 148_756 days.
        let days: u64 = 148_756;
        let secs: u64 = days * 86_400 + 14 * 3_600 + 37 * 60;
        let ft: u64 = secs * 10_000_000;

        let st = filetime_to_system_time(ft).expect("valid FILETIME");
        assert_eq!(st.year, 2008);
        assert_eq!(st.month, 4);
        assert_eq!(st.day, 13);
        assert_eq!(st.day_of_week, 0); // Sunday
        assert_eq!(st.hour, 14);
        assert_eq!(st.minute, 37);

        let utc_formatted = format_expiration_date(ft, 0, CCH_EVAL_BUF).expect("format UTC");
        assert_eq!(utc_formatted, "4/13/2008 2:37 PM");

        // UTC-5 (EST) shifts 14:37 UTC to 9:37 AM local.
        let est_formatted = format_expiration_date(ft, -300, CCH_EVAL_BUF).expect("format EST");
        assert_eq!(est_formatted, "4/13/2008 9:37 AM");

        // Negative signed FILETIME rejected.
        assert_eq!(filetime_to_system_time(u64::MAX), None);
    }

    #[test]
    fn win_main_retail_and_evaluation_shell_about_args() {
        // Retail build: KUSER_SHARED_DATA.SystemExpirationDate == 0.
        let retail = win_main_prepare_shell_about(0, 0).expect("retail args");
        assert_eq!(retail.app_title, "Windows");
        assert_eq!(retail.other_stuff, None);

        // Evaluation build: KUSER_SHARED_DATA.SystemExpirationDate != 0.
        let days: u64 = 148_756;
        let ft = (days * 86_400 + 14 * 3_600 + 37 * 60) * 10_000_000;
        let eval = win_main_prepare_shell_about(ft, 0).expect("eval args");
        assert_eq!(eval.app_title, "Windows");
        assert_eq!(
            eval.other_stuff.as_deref(),
            Some("Evaluation copy. Expires 4/13/2008 2:37 PM")
        );
    }

    #[test]
    fn recomp_dialog_tree_commands_hit_test_and_render() {
        let mut app = WinXpWinverRecomp::new();
        assert!(!app.closed);
        assert_eq!(app.dialog_tree.dialog_res_id, DLG_ABOUT);
        assert_eq!(app.dialog_tree.title, "About Windows");
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_APPNAME),
            Some("Microsoft Windows")
        );
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_VERSION),
            Some("Version 5.1 (Build 2600.xpsp.080413-2105 : Service Pack 3)")
        );
        assert_eq!(app.dialog_tree.get_dlg_item_text(IDD_OTHERSTUFF), Some(""));
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_PHYSICAL_MEM),
            Some("Physical memory available to Windows:      524,288 KB")
        );
        assert_eq!(
            app.pending_actions,
            vec![WinverAction::ShellAboutInvoked {
                app_title: "Windows".to_string(),
                other_stuff: None,
            }]
        );

        // Clicking EULA static link emits OpenEula without closing.
        assert!(app.wm_command(IDD_EULA, BN_CLICKED));
        assert!(!app.closed);
        assert!(app
            .pending_actions
            .contains(&WinverAction::OpenEula("eula.txt")));

        // Render RGBA32 framebuffer matches expected dimensions.
        let w = app.dialog_tree.client_size.w as u32;
        let h = app.dialog_tree.client_size.h as u32;
        let frame = app.render_rgba32(w, h);
        assert_eq!(frame.len(), (w * h * 4) as usize);

        // Hit-test the OK button center and click it to close.
        let ok_rect = app
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .expect("OK button")
            .rect;
        assert!(app.click_at(ok_rect.x + ok_rect.w / 2, ok_rect.y + ok_rect.h / 2));
        assert!(app.closed);
        assert_eq!(app.exit_code, 0);
        assert!(app.pending_actions.contains(&WinverAction::EndDialog(IDOK)));
        assert!(app
            .pending_actions
            .contains(&WinverAction::PostQuitMessage(0)));
    }

    #[test]
    fn evaluation_build_dialog_and_escape_syscommand_close() {
        let days: u64 = 148_756;
        let ft = (days * 86_400 + 14 * 3_600 + 37 * 60) * 10_000_000;
        let mut app = WinXpWinverRecomp::with_config(WinverSystemConfig {
            system_expiration_filetime: ft,
            tz_offset_minutes: 0,
            registered_user: "Darcy Reed".to_string(),
            registered_org: "vibeOS".to_string(),
            physical_memory_kb: 1_048_576,
            ..WinverSystemConfig::default()
        });

        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_OTHERSTUFF),
            Some("Evaluation copy. Expires 4/13/2008 2:37 PM")
        );
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_USERNAME),
            Some("Darcy Reed")
        );
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_COMPANYNAME),
            Some("vibeOS")
        );
        assert_eq!(
            app.dialog_tree.get_dlg_item_text(IDD_PHYSICAL_MEM),
            Some("Physical memory available to Windows:      1,048,576 KB")
        );

        assert!(app.wm_syscommand(SC_CLOSE));
        assert!(app.closed);
        assert!(app
            .pending_actions
            .contains(&WinverAction::EndDialog(IDCANCEL)));
        // Further commands after close are ignored.
        assert!(!app.press_key(WinverKey::Enter));
    }

    #[test]
    fn interactive_eula_hover_click_ok_and_rgba32_frame_diff() {
        let mut app = WinXpWinverRecomp::new();
        let (w, h) = (420, 320);
        let initial = app.render_rgba32(w, h);
        assert_eq!(initial.len(), (w * h * 4) as usize);

        // Hover and click EULA link -> opens inline EULA viewer and changes RGBA32 output.
        let (ex, ey, _, _) = WinXpWinverRecomp::eula_link_rect(w, h);
        assert!(app.wm_mousemove(ex + 10, ey + 6, w, h));
        assert!(app.hovered_eula);
        let hovered = app.render_rgba32(w, h);
        assert_ne!(initial, hovered, "hovering EULA link must change RGBA32 frame");

        assert!(app.wm_lbuttondown(ex + 10, ey + 6, w, h));
        assert!(app.eula_viewer_open);
        let eula_open = app.render_rgba32(w, h);
        assert_ne!(hovered, eula_open, "opening inline EULA viewer must change RGBA32 frame");

        // Escape closes EULA viewer without closing dialog.
        assert!(app.wm_keydown(0x1B));
        assert!(!app.eula_viewer_open);
        assert!(!app.closed);

        // Press and release OK button closes the dialog.
        let (ox, oy, _, _) = WinXpWinverRecomp::ok_button_rect(w, h);
        assert!(app.wm_lbuttondown(ox + 12, oy + 10, w, h));
        assert!(app.ok_pressed);
        let ok_down = app.render_rgba32(w, h);
        assert_ne!(initial, ok_down, "pressing OK button must change RGBA32 frame");
        assert!(app.wm_lbuttonup(ox + 12, oy + 10, w, h));
        assert!(app.closed);
    }
}
