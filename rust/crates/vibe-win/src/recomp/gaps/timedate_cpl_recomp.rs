//! Reassembled Windows `timedate.cpl` (Date and Time Properties) control panel applet.
//!
//! Embeds authentic PE `RT_DIALOG` templates (`DLG_DATETIME`, `DLG_DATETIMEWIDE`,
//! `DLG_TIMEZONE`, `DLG_ADVANCED`), `RecompControlSpec` arrays, and `RT_STRING` entries
//! verified against NT 5.1 `shell/cpls/utc/timedate.rc` and `rc.h`.
//!
//! Provides live `RecompDialogTree` instantiation, Win32 `DlgProc` message dispatch
//! (`WM_INITDIALOG`, `WM_COMMAND`, `WM_NOTIFY` with `UDN_DELTAPOS` / `PSN_APPLY` /
//! `PSN_RESET` / `MAPN_SELECT`, and 1 Hz `WM_TIMER` clock ticks), interactive custom
//! controls (`CalWndMain`, `ClockWndMain`, `CplWorldMapClass`), and edition metadata
//! plus icon paths for all 10 Windows editions (`win95` through `win11`).

#![forbid(unsafe_code)]

use crate::nt51_desktop_sysdm_cpls::{
    CALENDAR_DAY_HEADERS, CalendarDayCell, CplDialogResult, DateTimeCpl, DateTimeSettings,
    DateTimeTab, MONTH_NAMES, WINDOWS_TIMEZONES, WindowsTimeZone, days_in_month,
};
use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 shell/cpls/utc/rc.h)
// ============================================================================

pub const PE_FILE_NAME: &str = "timedate.cpl";
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";

pub const MAPCTL_CLASSNAME: &str = "CplWorldMapClass";
pub const CALENDAR_CLASS: &str = "CalWndMain";
pub const CLOCK_CLASS: &str = "ClockWndMain";
pub const UPDOWN_CLASS: &str = "msctls_updown32";
pub const WC_LINK: &str = "SysLink";

// Dialog resource IDs
pub const DLG_DATETIME: u32 = 1;
pub const DLG_TIMEZONE: u32 = 2;
pub const DLG_ADVANCED: u32 = 3;
pub const DLG_DATETIMEWIDE: u32 = 10;

// Bitmap and icon resource IDs
pub const IDB_TIMEZONE: u32 = 50;
pub const IDI_TIMEDATE: u32 = 200;

// Property sheet standard button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const ID_APPLY_NOW: u32 = 0x3021;

// Control IDs
pub const IDC_STATIC: u32 = 0xFFFF;
pub const IDD_AUTOMAGIC: u32 = 100;
pub const IDD_TIMEZONES: u32 = 101;
pub const IDD_TIMEMAP: u32 = 102;
pub const IDD_GROUPBOX1: u32 = 103;
pub const IDD_GROUPBOX2: u32 = 104;

pub const DATETIME: u32 = 700;
pub const DATETIME_HOUR: u32 = 701;
pub const DATETIME_MINUTE: u32 = 702;
pub const DATETIME_SECOND: u32 = 703;
pub const DATETIME_MONTH: u32 = 704;
pub const DATETIME_DAY: u32 = 705;
pub const DATETIME_YEAR: u32 = 706;
pub const DATETIME_TSEP1: u32 = 707;
pub const DATETIME_TSEP2: u32 = 708;
pub const DATETIME_TARROW: u32 = 709;
pub const DATETIME_AMPM: u32 = 710;
pub const DATETIME_CALENDAR: u32 = 711;
pub const DATETIME_CLOCK: u32 = 712;
pub const DATETIME_MONTHNAME: u32 = 713;
pub const DATETIME_YARROW: u32 = 714;
pub const DATETIME_TBORDER: u32 = 715;
pub const DATETIME_CURTZ: u32 = 716;

pub const DATETIME_AUTOSETFROMINTERNET: u32 = 720;
pub const DATETIME_INTERNET_SERVER_EDIT: u32 = 721;
pub const DATETIME_INTERNET_SERVER_LABEL: u32 = 722;
pub const DATETIME_INFOTEXTTOP: u32 = 723;
pub const DATETIME_INFOTEXTPROXY: u32 = 724;
pub const DATETIME_INTERNET_ERRORTEXT: u32 = 725;
pub const DATETIME_INTERNET_UPDATENOW: u32 = 726;

// String table IDs
pub const IDS_TIMEDATE: u32 = 300;
pub const IDS_TIMEDATEINFO: u32 = 301;
pub const IDS_WARNAUTOTIMECHANGE: u32 = 302;
pub const IDS_WATC_CAPTION: u32 = 303;
pub const IDS_CAPTION: u32 = 304;
pub const IDS_NOTIMEERROR: u32 = 305;
pub const IDS_ISRAELTIMEZONE: u32 = 306;
pub const IDS_JERUSALEMTIMEZONE: u32 = 307;

pub const IDS_IT_WAITFORSYNC: u32 = 500;
pub const IDS_IT_NEXTSYNC: u32 = 501;
pub const IDS_IT_SUCCESS: u32 = 502;
pub const IDS_IT_SUCCESS2: u32 = 503;
pub const IDS_IT_FAIL1: u32 = 504;
pub const IDS_IT_FAIL2: u32 = 505;
pub const IDS_IT_FAILLAST: u32 = 506;
pub const IDS_TROUBLESHOOT_INTERNETIME: u32 = 507;
pub const IDS_ERR_DATETOOWRONG: u32 = 508;
pub const IDS_ERR_GETINFO_FAIL: u32 = 509;
pub const IDS_NEVER_TRIED_TOSYNC: u32 = 510;
pub const IDS_IT_FAIL3: u32 = 511;

// Win32 Messages
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_TIMECHANGE: u32 = 0x001E;
pub const CLM_UPDATETIME: u32 = 0x0466; // WM_USER + 102
pub const CLM_TIMEHWND: u32 = 0x0467; // WM_USER + 103
pub const CLF_GETTIME: usize = 0;
pub const CLF_SETTIME: usize = 1;

// Win32 Notification Codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const LBN_SELCHANGE: u16 = 1;
pub const EN_SETFOCUS: u16 = 0x0100;
pub const EN_KILLFOCUS: u16 = 0x0200;
pub const EN_CHANGE: u16 = 0x0300;

pub const PSN_SETACTIVE: u32 = (-200i32) as u32;
pub const PSN_KILLACTIVE: u32 = (-201i32) as u32;
pub const PSN_APPLY: u32 = (-202i32) as u32;
pub const PSN_RESET: u32 = (-203i32) as u32;
pub const UDN_DELTAPOS: u32 = (-722i32) as u32;
pub const MAPN_TOUCH: u32 = (-768i32) as u32;
pub const MAPN_SELECT: u32 = (-767i32) as u32;

// Property sheet return codes
pub const PSNRET_NOERROR: isize = 0;
pub const PSNRET_INVALID: isize = 1;

// Timer constants (1 Hz clock tick)
pub const CLOCK_TIMER_ID: usize = 1;
pub const CLOCK_TICK_INTERVAL_MS: u32 = 1000;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;

pub const DS_FIXEDSYS: u32 = 0x0008;
pub const DS_SETFONT: u32 = 0x0040;
pub const DS_MODALFRAME: u32 = 0x0080;

pub const BS_PUSHBUTTON: u32 = 0x0000;
pub const BS_AUTOCHECKBOX: u32 = 0x0003;
pub const BS_GROUPBOX: u32 = 0x0007;

pub const CBS_DROPDOWN: u32 = 0x0002;
pub const CBS_DROPDOWNLIST: u32 = 0x0003;

pub const ES_RIGHT: u32 = 0x0002;
pub const ES_MULTILINE: u32 = 0x0004;

pub const SS_LEFT: u32 = 0x0000;
pub const SS_CENTER: u32 = 0x0001;
pub const SS_NOPREFIX: u32 = 0x0080;

pub const UDS_WRAP: u32 = 0x0001;
pub const UDS_SETBUDDYINT: u32 = 0x0002;
pub const UDS_AUTOBUDDY: u32 = 0x0010;
pub const UDS_ARROWKEYS: u32 = 0x0020;
pub const UDS_NOTHOUSANDS: u32 = 0x0080;

const PAGE_STYLE: u32 = DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS | WS_POPUP | WS_CAPTION | WS_SYSMENU;
const UDS_STANDARD: u32 =
    WS_CHILD | WS_VISIBLE | UDS_AUTOBUDDY | UDS_NOTHOUSANDS | UDS_ARROWKEYS | UDS_SETBUDDYINT | UDS_WRAP;

// ============================================================================
// RT_STRING Table (timedate.rc)
// ============================================================================

pub const RT_STRINGS: &[(u32, &str)] = &[
    (IDS_TIMEDATE, "Date and Time"),
    (IDS_TIMEDATEINFO, "Set the date, time, and time zone for your computer."),
    (
        IDS_WARNAUTOTIMECHANGE,
        "Windows has updated your clock as a result of Daylight Saving Time.  Please verify that your new clock settings are correct.",
    ),
    (IDS_WATC_CAPTION, "New clock settings"),
    (IDS_CAPTION, "Date and Time Properties"),
    (
        IDS_NOTIMEERROR,
        "You do not have the proper privilege level to change the System Time.",
    ),
    (IDS_ISRAELTIMEZONE, "Israel Standard Time"),
    (IDS_JERUSALEMTIMEZONE, "Jerusalem Standard Time"),
    (IDS_IT_WAITFORSYNC, "Please wait while Windows synchronizes with %1!s!"),
    (IDS_IT_NEXTSYNC, "Next synchronization: %1!s! at %2!s!"),
    (
        IDS_IT_SUCCESS,
        "The time has been successfully synchronized with %3!s! on %1!s! at %2!s!.",
    ),
    (
        IDS_IT_SUCCESS2,
        "The time has been successfully synchronized on %1!s! at %2!s!.",
    ),
    (
        IDS_IT_FAIL1,
        "An error occurred while Windows was synchronizing with %1!s!.  %2!s!",
    ),
    (
        IDS_IT_FAIL2,
        "An error occurred while Windows was synchronizing with %1!s!.",
    ),
    (
        IDS_IT_FAIL3,
        "An error occurred while Windows was synchronizing.  %1!s!",
    ),
    (
        IDS_IT_FAILLAST,
        "The time was most recently synchronized on %1!s! at %2!s!.",
    ),
    (
        IDS_TROUBLESHOOT_INTERNETIME,
        "hcp://services/subsite?node=Unmapped/Control_Panel&topic=MS-ITS%3A%25HELP_LOCATION%25%5Cdatetime.chm%3A%3A/windows_date_IT_overview.htm&select=Date_Time_Language_and_Regional_Settings",
    ),
    (
        IDS_ERR_DATETOOWRONG,
        "For security reasons, Windows can not synchronize with the server because your date does not match.  Please fix the date and try again.",
    ),
    (
        IDS_ERR_GETINFO_FAIL,
        "An error occurred getting the status of the last synchronization.  %s",
    ),
    (
        IDS_NEVER_TRIED_TOSYNC,
        "Windows has never attempted to synchronize with an internet time server.",
    ),
];

/// Looks up a string from the embedded `timedate.cpl` `RT_STRING` table.
pub fn load_string(id: u32) -> Option<&'static str> {
    RT_STRINGS
        .iter()
        .find(|(entry_id, _)| *entry_id == id)
        .map(|(_, text)| *text)
}

// ============================================================================
// All 10 Windows Edition Profiles & Authentic CPL Icon Paths
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TimedateEdition {
    Win95,
    WinNt4,
    Win98,
    Win2k,
    WinMe,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TimedateEditionSpec {
    pub edition: TimedateEdition,
    pub slug: &'static str,
    pub applet_name: &'static str,
    pub sheet_title: &'static str,
    pub icon_16: &'static str,
    pub icon_32: &'static str,
    pub base_units: DialogBaseUnits,
    pub has_internet_time_tab: bool,
    pub default_ntp_server: &'static str,
}

pub const EDITION_SPECS: [TimedateEditionSpec; 10] = [
    TimedateEditionSpec {
        edition: TimedateEdition::Win95,
        slug: "win95",
        applet_name: "Date/Time",
        sheet_title: "Date/Time Properties",
        icon_16: "public/icons/windows-real/cpl/win95/date-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win95/date-time-32.png",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_internet_time_tab: false,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::WinNt4,
        slug: "winnt4",
        applet_name: "Date/Time",
        sheet_title: "Date/Time Properties",
        icon_16: "public/icons/windows-real/cpl/winnt4/date-time-16.png",
        icon_32: "public/icons/windows-real/cpl/winnt4/date-time-32.png",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_internet_time_tab: false,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::Win98,
        slug: "win98",
        applet_name: "Date/Time",
        sheet_title: "Date/Time Properties",
        icon_16: "public/icons/windows-real/cpl/win98/date-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win98/date-time-32.png",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_internet_time_tab: false,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::Win2k,
        slug: "win2k",
        applet_name: "Date/Time",
        sheet_title: "Date/Time Properties",
        icon_16: "public/icons/windows-real/cpl/win2k/date-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win2k/date-time-32.png",
        base_units: DialogBaseUnits::TAHOMA_8,
        has_internet_time_tab: false,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::WinMe,
        slug: "winme",
        applet_name: "Date/Time",
        sheet_title: "Date/Time Properties",
        icon_16: "public/icons/windows-real/cpl/winme/date-time-16.png",
        icon_32: "public/icons/windows-real/cpl/winme/date-time-32.png",
        base_units: DialogBaseUnits::TAHOMA_8,
        has_internet_time_tab: false,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::WinXp,
        slug: "winxp",
        applet_name: "Date and Time",
        sheet_title: "Date and Time Properties",
        icon_16: "public/icons/windows-real/cpl/winxp/date-and-time-16.png",
        icon_32: "public/icons/windows-real/cpl/winxp/date-and-time-32.png",
        base_units: DialogBaseUnits::MS_SHELL_DLG_8,
        has_internet_time_tab: true,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::Win7,
        slug: "win7",
        applet_name: "Date and Time",
        sheet_title: "Date and Time",
        icon_16: "public/icons/windows-real/cpl/win7/date-and-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win7/date-and-time-32.png",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_internet_time_tab: true,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::Win81,
        slug: "win81",
        applet_name: "Date and Time",
        sheet_title: "Date and Time",
        icon_16: "public/icons/windows-real/cpl/win81/date-and-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win81/date-and-time-32.png",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_internet_time_tab: true,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::Win10,
        slug: "win10",
        applet_name: "Date and Time",
        sheet_title: "Date and Time",
        icon_16: "public/icons/windows-real/cpl/win10/date-and-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win10/date-and-time-32.png",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_internet_time_tab: true,
        default_ntp_server: "time.windows.com",
    },
    TimedateEditionSpec {
        edition: TimedateEdition::Win11,
        slug: "win11",
        applet_name: "Date and Time",
        sheet_title: "Date and Time",
        icon_16: "public/icons/windows-real/cpl/win11/date-and-time-16.png",
        icon_32: "public/icons/windows-real/cpl/win11/date-and-time-32.png",
        base_units: DialogBaseUnits::SEGOE_UI_9,
        has_internet_time_tab: true,
        default_ntp_server: "time.windows.com",
    },
];

impl TimedateEdition {
    pub const ALL: [TimedateEdition; 10] = [
        Self::Win95,
        Self::WinNt4,
        Self::Win98,
        Self::Win2k,
        Self::WinMe,
        Self::WinXp,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    pub const fn spec(self) -> &'static TimedateEditionSpec {
        let idx = match self {
            Self::Win95 => 0,
            Self::WinNt4 => 1,
            Self::Win98 => 2,
            Self::Win2k => 3,
            Self::WinMe => 4,
            Self::WinXp => 5,
            Self::Win7 => 6,
            Self::Win81 => 7,
            Self::Win10 => 8,
            Self::Win11 => 9,
        };
        &EDITION_SPECS[idx]
    }

    pub fn from_slug(slug: &str) -> Option<Self> {
        EDITION_SPECS
            .iter()
            .find(|s| s.slug.eq_ignore_ascii_case(slug))
            .map(|s| s.edition)
    }

    pub const fn available_tabs(self) -> &'static [DateTimeTab] {
        if self.spec().has_internet_time_tab {
            &[
                DateTimeTab::DateAndTime,
                DateTimeTab::TimeZone,
                DateTimeTab::InternetTime,
            ]
        } else {
            &[DateTimeTab::DateAndTime, DateTimeTab::TimeZone]
        }
    }
}

// ============================================================================
// Authentic PE RT_DIALOG Templates (timedate.rc)
// ============================================================================

/// Controls for `DLG_DATETIME` (resource ID 1, 252x146 DLU).
pub const DLG_DATETIME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_GROUPBOX1,
        class_name: "BUTTON",
        text: "&Date",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 4,
        y: 2,
        cx: 122,
        cy: 125,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Month",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 17,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_MONTHNAME,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 11,
        y: 17,
        cx: 50,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Year",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 67,
        y: 17,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_YEAR,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER,
        ex_style: 0,
        x: 68,
        y: 17,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: DATETIME_YARROW,
        class_name: UPDOWN_CLASS,
        text: "",
        style: UDS_STANDARD,
        ex_style: 0,
        x: 110,
        y: 17,
        cx: 8,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Day",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 37,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_CALENDAR,
        class_name: CALENDAR_CLASS,
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
        ex_style: 0,
        x: 11,
        y: 37,
        cx: 108,
        cy: 80,
    },
    RecompControlSpec {
        id: IDD_GROUPBOX2,
        class_name: "BUTTON",
        text: "&Time",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 132,
        y: 2,
        cx: 113,
        cy: 125,
    },
    RecompControlSpec {
        id: DATETIME_CLOCK,
        class_name: CLOCK_CLASS,
        text: "",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 144,
        y: 13,
        cx: 90,
        cy: 90,
    },
    RecompControlSpec {
        id: DATETIME_TBORDER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_BORDER,
        ex_style: 0,
        x: 159,
        y: 105,
        cx: 57,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Hour",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 161,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_HOUR,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_RIGHT | ES_MULTILINE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 161,
        y: 107,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: DATETIME_TSEP1,
        class_name: "STATIC",
        text: ":",
        style: WS_CHILD | WS_VISIBLE | SS_CENTER | SS_NOPREFIX,
        ex_style: 0,
        x: 169,
        y: 107,
        cx: 4,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Minute",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 173,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_MINUTE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_RIGHT | ES_MULTILINE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 173,
        y: 107,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: DATETIME_TSEP2,
        class_name: "STATIC",
        text: ":",
        style: WS_CHILD | WS_VISIBLE | SS_CENTER | SS_NOPREFIX,
        ex_style: 0,
        x: 181,
        y: 107,
        cx: 4,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Second",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 185,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_SECOND,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_RIGHT | ES_MULTILINE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 185,
        y: 107,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "AM/PM",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 193,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_AMPM,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 193,
        y: 107,
        cx: 21,
        cy: 17,
    },
    RecompControlSpec {
        id: DATETIME_TARROW,
        class_name: UPDOWN_CLASS,
        text: "",
        style: UDS_STANDARD,
        ex_style: 0,
        x: 217,
        y: 105,
        cx: 7,
        cy: 11,
    },
    RecompControlSpec {
        id: DATETIME_CURTZ,
        class_name: "STATIC",
        text: "Current time zone:  %s",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 136,
        cx: 243,
        cy: 8,
    },
];

pub const DLG_DATETIME_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_DATETIME,
    title: "Date && Time",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: PAGE_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 146,
    controls: DLG_DATETIME_CONTROLS,
};

/// Controls for `DLG_DATETIMEWIDE` (resource ID 10, 252x146 DLU, wider time edit boxes).
pub const DLG_DATETIMEWIDE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDD_GROUPBOX1,
        class_name: "BUTTON",
        text: "&Date",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 4,
        y: 2,
        cx: 122,
        cy: 125,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Month",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 17,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_MONTHNAME,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 11,
        y: 17,
        cx: 50,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Year",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 67,
        y: 17,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_YEAR,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER,
        ex_style: 0,
        x: 68,
        y: 17,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: DATETIME_YARROW,
        class_name: UPDOWN_CLASS,
        text: "",
        style: UDS_STANDARD,
        ex_style: 0,
        x: 110,
        y: 17,
        cx: 8,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Day",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 37,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_CALENDAR,
        class_name: CALENDAR_CLASS,
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
        ex_style: 0,
        x: 11,
        y: 37,
        cx: 108,
        cy: 80,
    },
    RecompControlSpec {
        id: IDD_GROUPBOX2,
        class_name: "BUTTON",
        text: "&Time",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 132,
        y: 2,
        cx: 113,
        cy: 125,
    },
    RecompControlSpec {
        id: DATETIME_CLOCK,
        class_name: CLOCK_CLASS,
        text: "",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 144,
        y: 13,
        cx: 90,
        cy: 90,
    },
    RecompControlSpec {
        id: DATETIME_TBORDER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_BORDER,
        ex_style: 0,
        x: 150,
        y: 105,
        cx: 71,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Hour",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 152,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_HOUR,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_RIGHT | ES_MULTILINE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 152,
        y: 107,
        cx: 11,
        cy: 8,
    },
    RecompControlSpec {
        id: DATETIME_TSEP1,
        class_name: "STATIC",
        text: ":",
        style: WS_CHILD | WS_VISIBLE | SS_CENTER | SS_NOPREFIX,
        ex_style: 0,
        x: 163,
        y: 107,
        cx: 4,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Minute",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 167,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_MINUTE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_RIGHT | ES_MULTILINE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 167,
        y: 107,
        cx: 11,
        cy: 8,
    },
    RecompControlSpec {
        id: DATETIME_TSEP2,
        class_name: "STATIC",
        text: ":",
        style: WS_CHILD | WS_VISIBLE | SS_CENTER | SS_NOPREFIX,
        ex_style: 0,
        x: 178,
        y: 107,
        cx: 4,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Second",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 182,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_SECOND,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_RIGHT | ES_MULTILINE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 182,
        y: 107,
        cx: 11,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "AM/PM",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 193,
        y: 107,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: DATETIME_AMPM,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 193,
        y: 107,
        cx: 26,
        cy: 17,
    },
    RecompControlSpec {
        id: DATETIME_TARROW,
        class_name: UPDOWN_CLASS,
        text: "",
        style: UDS_STANDARD,
        ex_style: 0,
        x: 222,
        y: 105,
        cx: 7,
        cy: 11,
    },
    RecompControlSpec {
        id: DATETIME_CURTZ,
        class_name: "STATIC",
        text: "Current time zone:  %s",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 136,
        cx: 243,
        cy: 8,
    },
];

pub const DLG_DATETIMEWIDE_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_DATETIMEWIDE,
    title: "Date && Time",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: PAGE_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 146,
    controls: DLG_DATETIMEWIDE_CONTROLS,
};

/// Controls for `DLG_TIMEZONE` (resource ID 2, 252x152 DLU).
pub const DLG_TIMEZONE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Time zone",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 3,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDD_TIMEZONES,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 5,
        y: 4,
        cx: 241,
        cy: 136,
    },
    RecompControlSpec {
        id: IDD_TIMEMAP,
        class_name: MAPCTL_CLASSNAME,
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 5,
        y: 22,
        cx: 241,
        cy: 113,
    },
    RecompControlSpec {
        id: IDD_AUTOMAGIC,
        class_name: "BUTTON",
        text: "A&utomatically adjust clock for daylight saving changes",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP | WS_GROUP,
        ex_style: 0,
        x: 5,
        y: 139,
        cx: 242,
        cy: 10,
    },
];

pub const DLG_TIMEZONE_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_TIMEZONE,
    title: "Time Zone",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: PAGE_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 152,
    controls: DLG_TIMEZONE_CONTROLS,
};

/// Controls for `DLG_ADVANCED` (resource ID 3, 252x152 DLU, Internet Time page).
pub const DLG_ADVANCED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: DATETIME_AUTOSETFROMINTERNET,
        class_name: "BUTTON",
        text: "Automatically &synchronize with an Internet time server",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP | WS_GROUP,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 242,
        cy: 10,
    },
    RecompControlSpec {
        id: DATETIME_INTERNET_SERVER_LABEL,
        class_name: "STATIC",
        text: "Server:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 31,
        y: 26,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: DATETIME_INTERNET_SERVER_EDIT,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWN,
        ex_style: 0,
        x: 60,
        y: 24,
        cx: 115,
        cy: 76,
    },
    RecompControlSpec {
        id: DATETIME_INTERNET_UPDATENOW,
        class_name: "BUTTON",
        text: "&Update Now",
        style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON | WS_TABSTOP,
        ex_style: 0,
        x: 180,
        y: 24,
        cx: 55,
        cy: 14,
    },
    RecompControlSpec {
        id: DATETIME_INTERNET_ERRORTEXT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 52,
        cx: 235,
        cy: 48,
    },
    RecompControlSpec {
        id: DATETIME_INFOTEXTTOP,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 108,
        cx: 235,
        cy: 8,
    },
    RecompControlSpec {
        id: DATETIME_INFOTEXTPROXY,
        class_name: WC_LINK,
        text: "Synchronization can occur only when your computer is connected to the Internet.  Learn more about <A ID=\"HelpMe\">time synchronization</A> in Help and Support Center.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 8,
        y: 120,
        cx: 235,
        cy: 24,
    },
];

pub const DLG_ADVANCED_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_ADVANCED,
    title: "Internet Time",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: PAGE_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 152,
    controls: DLG_ADVANCED_CONTROLS,
};

pub const ALL_DIALOG_SPECS: [&RecompDialogSpec; 4] = [
    &DLG_DATETIME_SPEC,
    &DLG_DATETIMEWIDE_SPEC,
    &DLG_TIMEZONE_SPEC,
    &DLG_ADVANCED_SPEC,
];

pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOG_SPECS
        .iter()
        .copied()
        .find(|spec| spec.res_id == res_id)
}

// ============================================================================
// Win32 Notification & Custom Control Data Structures
// ============================================================================

/// Win32 `NMHDR` header passed in `WM_NOTIFY`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NmHdr {
    pub hwnd_from: u32,
    pub id_from: u32,
    pub code: u32,
}

/// Win32 `NMUPDOWN` notification payload for `UDN_DELTAPOS`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NmUpDown {
    pub hdr: NmHdr,
    pub i_pos: i32,
    pub i_delta: i32,
}

/// `CplWorldMapClass` notification payload (`NFYMAPEVENT` in `mapctl.h`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NfyMapEvent {
    pub hdr: NmHdr,
    pub index: usize,
}

/// Structured `WM_NOTIFY` payload for type-safe Rust dispatch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotifyPayload {
    Header(NmHdr),
    UpDown(NmUpDown),
    MapEvent(NfyMapEvent),
}

impl NotifyPayload {
    pub const fn hdr(&self) -> NmHdr {
        match *self {
            Self::Header(h) => h,
            Self::UpDown(u) => u.hdr,
            Self::MapEvent(m) => m.hdr,
        }
    }
}

/// Packs `(control_id, notify_code)` into a Win32 `WM_COMMAND` `wParam`.
pub const fn make_wm_command_wparam(control_id: u32, notify_code: u16) -> usize {
    ((notify_code as usize) << 16) | ((control_id as usize) & 0xFFFF)
}

/// Unpacks `(control_id, notify_code)` from a Win32 `WM_COMMAND` `wParam`.
pub const fn split_wm_command_wparam(wparam: usize) -> (u32, u16) {
    let id = (wparam & 0xFFFF) as u32;
    let code = ((wparam >> 16) & 0xFFFF) as u16;
    (id, code)
}

/// Tracks which sub-field of the digital time box is currently buddied to `DATETIME_TARROW`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimeFieldFocus {
    Hour,
    Minute,
    Second,
    AmPm,
}

/// Outcome of a Win32 `DlgProc` dispatch call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DlgProcOutcome {
    pub handled: bool,
    pub psn_ret: isize,
    pub marked_dirty: bool,
    pub emitted_time_change: bool,
}

impl DlgProcOutcome {
    pub const UNHANDLED: Self = Self {
        handled: false,
        psn_ret: PSNRET_NOERROR,
        marked_dirty: false,
        emitted_time_change: false,
    };

    pub const HANDLED: Self = Self {
        handled: true,
        psn_ret: PSNRET_NOERROR,
        marked_dirty: false,
        emitted_time_change: false,
    };
}

/// Computed analog clock face geometry for `ClockWndMain` (`DATETIME_CLOCK`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AnalogClockGeometry {
    pub center_x: i32,
    pub center_y: i32,
    pub radius: i32,
    pub hour_tip: (i32, i32),
    pub minute_tip: (i32, i32),
    pub second_tip: (i32, i32),
}

impl AnalogClockGeometry {
    /// Computes analog clock hand tips inside `rect` using 60-step lookup trigonometry.
    pub fn compute(rect: PxRect, hour_12: u8, minute: u8, second: u8) -> Self {
        let cx = rect.x + rect.w / 2;
        let cy = rect.y + rect.h / 2;
        let radius = (rect.w.min(rect.h) / 2 - 4).max(8);

        let sec_step = (second % 60) as usize;
        let min_step = (minute % 60) as usize;
        let hour_step = ((((hour_12 % 12) as usize) * 5) + ((minute as usize) / 12)) % 60;

        let hour_tip = clock_hand_endpoint(cx, cy, (radius * 55) / 100, hour_step);
        let minute_tip = clock_hand_endpoint(cx, cy, (radius * 78) / 100, min_step);
        let second_tip = clock_hand_endpoint(cx, cy, (radius * 84) / 100, sec_step);

        Self {
            center_x: cx,
            center_y: cy,
            radius,
            hour_tip,
            minute_tip,
            second_tip,
        }
    }
}

/// 60-step `(sin, -cos)` table scaled by 1000 (matching Windows `clock.c` `CirTab` concept).
const CLOCK_SIN_COS_1000: [(i32, i32); 60] = [
    (0, -1000),
    (105, -995),
    (208, -978),
    (309, -951),
    (407, -914),
    (500, -866),
    (588, -809),
    (669, -743),
    (743, -669),
    (809, -588),
    (866, -500),
    (914, -407),
    (951, -309),
    (978, -208),
    (995, -105),
    (1000, 0),
    (995, 105),
    (978, 208),
    (951, 309),
    (914, 407),
    (866, 500),
    (809, 588),
    (743, 669),
    (669, 743),
    (588, 809),
    (500, 866),
    (407, 914),
    (309, 951),
    (208, 978),
    (105, 995),
    (0, 1000),
    (-105, 995),
    (-208, 978),
    (-309, 951),
    (-407, 914),
    (-500, 866),
    (-588, 809),
    (-669, 743),
    (-743, 669),
    (-809, 588),
    (-866, 500),
    (-914, 407),
    (-951, 309),
    (-978, 208),
    (-995, 105),
    (-1000, 0),
    (-995, -105),
    (-978, -208),
    (-951, -309),
    (-914, -407),
    (-866, -500),
    (-809, -588),
    (-743, -669),
    (-669, -743),
    (-588, -809),
    (-500, -866),
    (-407, -914),
    (-309, -951),
    (-208, -978),
    (-105, -995),
];

fn clock_hand_endpoint(cx: i32, cy: i32, length: i32, step_60: usize) -> (i32, i32) {
    let (dx, dy) = CLOCK_SIN_COS_1000[step_60 % 60];
    (cx + (length * dx) / 1000, cy + (length * dy) / 1000)
}

/// Maps pixel coordinates inside `CalWndMain` (`DATETIME_CALENDAR`) to a 6x7 cell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CalendarHit {
    pub row: u8,
    pub col: u8,
    pub cell: CalendarDayCell,
}

/// Horizontal highlight band on `CplWorldMapClass` (`IDD_TIMEMAP`) for a timezone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorldMapBand {
    pub x: i32,
    pub width: i32,
    pub utc_offset_minutes: i16,
}

impl WorldMapBand {
    /// Projects `utc_offset_minutes` (`-720..=840`) into the world map `PxRect`.
    pub fn from_timezone(map_rect: PxRect, tz: &WindowsTimeZone) -> Self {
        let clamped = tz.utc_offset_minutes.clamp(-720, 840) as i32;
        let span = 840 - (-720); // 1560 minutes across map width
        let band_w = (map_rect.w / 24).max(8);
        let rel = ((clamped + 720) * (map_rect.w - band_w).max(1)) / span;
        Self {
            x: map_rect.x + rel,
            width: band_w,
            utc_offset_minutes: tz.utc_offset_minutes,
        }
    }

    /// Maps a click `px` inside `map_rect` to the closest timezone index in `WINDOWS_TIMEZONES`.
    pub fn timezone_index_from_x(map_rect: PxRect, px: i32) -> usize {
        if map_rect.w <= 0 {
            return 0;
        }
        let clamped_x = (px - map_rect.x).clamp(0, map_rect.w);
        let target_offset = -720 + (clamped_x * 1560) / map_rect.w;
        let mut best_idx = 0usize;
        let mut best_dist = i32::MAX;
        for (idx, tz) in WINDOWS_TIMEZONES.iter().enumerate() {
            let dist = (tz.utc_offset_minutes as i32 - target_offset).abs();
            if dist < best_dist {
                best_dist = dist;
                best_idx = idx;
            }
        }
        best_idx
    }
}

/// NTP synchronization status tracked by the Internet Time page (`DLG_ADVANCED`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NtpSyncStatus {
    NeverSynced,
    Disabled,
    Succeeded {
        server: String,
        date_str: String,
        time_str: String,
        next_sync_date: String,
    },
    Failed {
        server: String,
        reason: String,
    },
}

// ============================================================================
// Live Reassembled timedate.cpl Property Sheet & Win32 DlgProc Runtime
// ============================================================================

/// Live Win32 `timedate.cpl` property sheet combining `RecompDialogTree` pages
/// with `DateTimeCpl` state and authentic Win32 `DlgProc` handlers.
#[derive(Clone, Debug)]
pub struct TimedateRecompHost {
    pub edition: TimedateEdition,
    pub cpl: DateTimeCpl,
    pub date_time_tree: RecompDialogTree,
    pub time_zone_tree: RecompDialogTree,
    pub internet_time_tree: RecompDialogTree,
    pub focused_time_field: TimeFieldFocus,
    pub use_24h_format: bool,
    pub time_separator: &'static str,
    pub clock_timer_active: bool,
    pub clock_ticks_received: u64,
    pub prop_sheet_changed: bool,
    pub time_changed_broadcasts: u32,
    pub ntp_status: NtpSyncStatus,
    pub pending_year_text: String,
    pub pending_hour_text: String,
    pub pending_minute_text: String,
    pub pending_second_text: String,
}

impl TimedateRecompHost {
    /// Instantiates all three `RT_DIALOG` pages for `edition` and runs `WM_INITDIALOG`.
    pub fn new(edition: TimedateEdition) -> Self {
        let base_units = edition.spec().base_units;
        let date_time_tree = RecompDialogTree::from_spec(&DLG_DATETIME_SPEC, 0x1000, base_units);
        let time_zone_tree = RecompDialogTree::from_spec(&DLG_TIMEZONE_SPEC, 0x2000, base_units);
        let internet_time_tree = RecompDialogTree::from_spec(&DLG_ADVANCED_SPEC, 0x3000, base_units);

        let mut host = Self {
            edition,
            cpl: DateTimeCpl::new(),
            date_time_tree,
            time_zone_tree,
            internet_time_tree,
            focused_time_field: TimeFieldFocus::Hour,
            use_24h_format: false,
            time_separator: ":",
            clock_timer_active: false,
            clock_ticks_received: 0,
            prop_sheet_changed: false,
            time_changed_broadcasts: 0,
            ntp_status: NtpSyncStatus::NeverSynced,
            pending_year_text: String::new(),
            pending_hour_text: String::new(),
            pending_minute_text: String::new(),
            pending_second_text: String::new(),
        };

        host.date_time_dlg_proc(WM_INITDIALOG, 0, 0);
        host.time_zone_dlg_proc(WM_INITDIALOG, 0, 0);
        host.internet_time_dlg_proc(WM_INITDIALOG, 0, 0);
        host
    }

    /// Launches `timedate.cpl` from `TrayAction::RunControlPanel(cpl_name)`.
    pub fn from_tray_action(edition: TimedateEdition, cpl_name: &str) -> Option<Self> {
        let normalized = cpl_name.trim();
        if normalized.eq_ignore_ascii_case(PE_FILE_NAME)
            || normalized.eq_ignore_ascii_case("timedate")
        {
            Some(Self::new(edition))
        } else {
            None
        }
    }

    pub const fn edition_spec(&self) -> &'static TimedateEditionSpec {
        self.edition.spec()
    }

    pub const fn active_tab(&self) -> DateTimeTab {
        self.cpl.active_tab
    }

    pub fn active_tree(&self) -> &RecompDialogTree {
        match self.cpl.active_tab {
            DateTimeTab::DateAndTime => &self.date_time_tree,
            DateTimeTab::TimeZone => &self.time_zone_tree,
            DateTimeTab::InternetTime => &self.internet_time_tree,
        }
    }

    /// Switches property sheet pages, rejecting `InternetTime` on pre-XP editions.
    pub fn select_tab(&mut self, tab: DateTimeTab) -> bool {
        if tab == DateTimeTab::InternetTime && !self.edition.spec().has_internet_time_tab {
            return false;
        }
        let prev = self.cpl.active_tab;
        if prev != tab {
            let kill_hdr = NmHdr {
                hwnd_from: 0,
                id_from: 0,
                code: PSN_KILLACTIVE,
            };
            self.dispatch_notify_to_tab(prev, NotifyPayload::Header(kill_hdr));
        }
        self.cpl.select_tab(tab);
        let active_hdr = NmHdr {
            hwnd_from: 0,
            id_from: 0,
            code: PSN_SETACTIVE,
        };
        self.dispatch_notify_to_tab(tab, NotifyPayload::Header(active_hdr));
        true
    }

    // ------------------------------------------------------------------------
    // Date & Time Page DlgProc (DLG_DATETIME)
    // ------------------------------------------------------------------------

    pub fn date_time_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> DlgProcOutcome {
        match msg {
            WM_INITDIALOG => {
                self.clock_timer_active = true;
                self.sync_date_time_tree();
                DlgProcOutcome::HANDLED
            }
            WM_DESTROY => {
                self.clock_timer_active = false;
                DlgProcOutcome::HANDLED
            }
            WM_TIMER => {
                if wparam == CLOCK_TIMER_ID && self.clock_timer_active {
                    self.clock_ticks_received += 1;
                    self.cpl.tick_second();
                    if !self.prop_sheet_changed {
                        self.cpl.committed = self.cpl.pending.clone();
                    }
                    self.sync_date_time_tree();
                    DlgProcOutcome::HANDLED
                } else {
                    DlgProcOutcome::UNHANDLED
                }
            }
            WM_COMMAND => self.handle_date_time_command(wparam, lparam),
            CLM_UPDATETIME => {
                if wparam == CLF_SETTIME {
                    self.sync_date_time_tree();
                }
                DlgProcOutcome::HANDLED
            }
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    pub fn date_time_notify(&mut self, payload: NotifyPayload) -> DlgProcOutcome {
        let hdr = payload.hdr();
        match (hdr.id_from, hdr.code) {
            (DATETIME_YARROW, UDN_DELTAPOS) => {
                if let NotifyPayload::UpDown(ud) = payload {
                    let next_year = (self.cpl.pending.year + ud.i_delta).clamp(1980, 2099);
                    self.cpl.set_year(next_year);
                    self.mark_dirty();
                    self.sync_date_time_tree();
                    return DlgProcOutcome {
                        handled: true,
                        psn_ret: PSNRET_NOERROR,
                        marked_dirty: true,
                        emitted_time_change: false,
                    };
                }
                DlgProcOutcome::UNHANDLED
            }
            (DATETIME_TARROW, UDN_DELTAPOS) => {
                if let NotifyPayload::UpDown(ud) = payload {
                    self.step_focused_time_field(ud.i_delta);
                    self.mark_dirty();
                    self.sync_date_time_tree();
                    return DlgProcOutcome {
                        handled: true,
                        psn_ret: PSNRET_NOERROR,
                        marked_dirty: true,
                        emitted_time_change: false,
                    };
                }
                DlgProcOutcome::UNHANDLED
            }
            (_, PSN_SETACTIVE) => {
                self.sync_date_time_tree();
                DlgProcOutcome::HANDLED
            }
            (_, PSN_APPLY) => {
                self.cpl.apply();
                self.prop_sheet_changed = false;
                self.time_changed_broadcasts += 1;
                self.sync_date_time_tree();
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: false,
                    emitted_time_change: true,
                }
            }
            (_, PSN_RESET) => {
                self.clock_timer_active = false;
                self.cpl.cancel();
                self.prop_sheet_changed = false;
                self.sync_date_time_tree();
                DlgProcOutcome::HANDLED
            }
            (_, PSN_KILLACTIVE) => DlgProcOutcome::HANDLED,
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    fn handle_date_time_command(&mut self, wparam: usize, lparam: isize) -> DlgProcOutcome {
        let (id, code) = split_wm_command_wparam(wparam);
        match (id, code) {
            (DATETIME_MONTHNAME, CBN_SELCHANGE) => {
                // lparam carries 0-based combobox index (0..=11)
                let month = ((lparam as i32).clamp(0, 11) + 1) as u8;
                self.cpl.set_month(month);
                self.mark_dirty();
                self.sync_date_time_tree();
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: true,
                    emitted_time_change: false,
                }
            }
            (DATETIME_YEAR, EN_CHANGE) => {
                if let Ok(year) = self.pending_year_text.trim().parse::<i32>() {
                    if (1980..=2099).contains(&year) {
                        self.cpl.set_year(year);
                        self.mark_dirty();
                        self.sync_date_time_tree();
                        return DlgProcOutcome {
                            handled: true,
                            psn_ret: PSNRET_NOERROR,
                            marked_dirty: true,
                            emitted_time_change: false,
                        };
                    }
                }
                DlgProcOutcome::HANDLED
            }
            (DATETIME_HOUR, EN_SETFOCUS) => {
                self.focused_time_field = TimeFieldFocus::Hour;
                DlgProcOutcome::HANDLED
            }
            (DATETIME_MINUTE, EN_SETFOCUS) => {
                self.focused_time_field = TimeFieldFocus::Minute;
                DlgProcOutcome::HANDLED
            }
            (DATETIME_SECOND, EN_SETFOCUS) => {
                self.focused_time_field = TimeFieldFocus::Second;
                DlgProcOutcome::HANDLED
            }
            (DATETIME_HOUR, EN_CHANGE) => {
                if let Ok(val) = self.pending_hour_text.trim().parse::<u8>() {
                    if self.use_24h_format {
                        if val <= 23 {
                            self.cpl
                                .set_time_24h(val, self.cpl.pending.minute, self.cpl.pending.second);
                            self.mark_dirty();
                            self.sync_date_time_tree();
                        }
                    } else if (1..=12).contains(&val) {
                        self.cpl.set_time_12h(
                            val,
                            self.cpl.pending.minute,
                            self.cpl.pending.second,
                            self.cpl.pending.is_pm,
                        );
                        self.mark_dirty();
                        self.sync_date_time_tree();
                    }
                }
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: self.prop_sheet_changed,
                    emitted_time_change: false,
                }
            }
            (DATETIME_MINUTE, EN_CHANGE) => {
                if let Ok(val) = self.pending_minute_text.trim().parse::<u8>() {
                    if val <= 59 {
                        self.cpl.set_time_12h(
                            self.cpl.pending.hour_12,
                            val,
                            self.cpl.pending.second,
                            self.cpl.pending.is_pm,
                        );
                        self.mark_dirty();
                        self.sync_date_time_tree();
                    }
                }
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: self.prop_sheet_changed,
                    emitted_time_change: false,
                }
            }
            (DATETIME_SECOND, EN_CHANGE) => {
                if let Ok(val) = self.pending_second_text.trim().parse::<u8>() {
                    if val <= 59 {
                        self.cpl.set_time_12h(
                            self.cpl.pending.hour_12,
                            self.cpl.pending.minute,
                            val,
                            self.cpl.pending.is_pm,
                        );
                        self.mark_dirty();
                        self.sync_date_time_tree();
                    }
                }
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: self.prop_sheet_changed,
                    emitted_time_change: false,
                }
            }
            (DATETIME_AMPM, LBN_SELCHANGE) => {
                self.focused_time_field = TimeFieldFocus::AmPm;
                let is_pm = lparam != 0;
                self.cpl.set_time_12h(
                    self.cpl.pending.hour_12,
                    self.cpl.pending.minute,
                    self.cpl.pending.second,
                    is_pm,
                );
                self.mark_dirty();
                self.sync_date_time_tree();
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: true,
                    emitted_time_change: false,
                }
            }
            (DATETIME_YEAR | DATETIME_HOUR | DATETIME_MINUTE | DATETIME_SECOND, EN_KILLFOCUS) => {
                self.sync_date_time_tree();
                DlgProcOutcome::HANDLED
            }
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    fn step_focused_time_field(&mut self, delta: i32) {
        if delta == 0 {
            return;
        }
        match self.focused_time_field {
            TimeFieldFocus::Hour => {
                if self.use_24h_format {
                    let next = (self.cpl.hour_24() as i32 + delta).rem_euclid(24) as u8;
                    self.cpl
                        .set_time_24h(next, self.cpl.pending.minute, self.cpl.pending.second);
                } else {
                    let zero_based = (self.cpl.pending.hour_12 as i32 - 1 + delta).rem_euclid(12);
                    let next_h12 = (zero_based + 1) as u8;
                    self.cpl.set_time_12h(
                        next_h12,
                        self.cpl.pending.minute,
                        self.cpl.pending.second,
                        self.cpl.pending.is_pm,
                    );
                }
            }
            TimeFieldFocus::Minute => {
                let next = (self.cpl.pending.minute as i32 + delta).rem_euclid(60) as u8;
                self.cpl.set_time_12h(
                    self.cpl.pending.hour_12,
                    next,
                    self.cpl.pending.second,
                    self.cpl.pending.is_pm,
                );
            }
            TimeFieldFocus::Second => {
                let next = (self.cpl.pending.second as i32 + delta).rem_euclid(60) as u8;
                self.cpl.set_time_12h(
                    self.cpl.pending.hour_12,
                    self.cpl.pending.minute,
                    next,
                    self.cpl.pending.is_pm,
                );
            }
            TimeFieldFocus::AmPm => {
                if delta.rem_euclid(2) != 0 {
                    self.cpl.set_time_12h(
                        self.cpl.pending.hour_12,
                        self.cpl.pending.minute,
                        self.cpl.pending.second,
                        !self.cpl.pending.is_pm,
                    );
                }
            }
        }
    }

    /// Sets edit text for a Date & Time edit control and dispatches `WM_COMMAND(EN_CHANGE)`.
    pub fn edit_date_time_field(&mut self, control_id: u32, text: &str) -> DlgProcOutcome {
        match control_id {
            DATETIME_YEAR => self.pending_year_text = text.to_string(),
            DATETIME_HOUR => {
                self.focused_time_field = TimeFieldFocus::Hour;
                self.pending_hour_text = text.to_string();
            }
            DATETIME_MINUTE => {
                self.focused_time_field = TimeFieldFocus::Minute;
                self.pending_minute_text = text.to_string();
            }
            DATETIME_SECOND => {
                self.focused_time_field = TimeFieldFocus::Second;
                self.pending_second_text = text.to_string();
            }
            _ => return DlgProcOutcome::UNHANDLED,
        }
        self.date_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(control_id, EN_CHANGE),
            0,
        )
    }

    // ------------------------------------------------------------------------
    // Time Zone Page DlgProc (DLG_TIMEZONE)
    // ------------------------------------------------------------------------

    pub fn time_zone_dlg_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> DlgProcOutcome {
        match msg {
            WM_INITDIALOG => {
                self.sync_time_zone_tree();
                DlgProcOutcome::HANDLED
            }
            WM_COMMAND => {
                let (id, code) = split_wm_command_wparam(wparam);
                match (id, code) {
                    (IDD_TIMEZONES, CBN_SELCHANGE) => {
                        let idx = lparam.max(0) as usize;
                        if self.cpl.select_timezone(idx) {
                            self.mark_dirty();
                            self.sync_time_zone_tree();
                            self.sync_date_time_tree();
                            return DlgProcOutcome {
                                handled: true,
                                psn_ret: PSNRET_NOERROR,
                                marked_dirty: true,
                                emitted_time_change: false,
                            };
                        }
                        DlgProcOutcome::HANDLED
                    }
                    (IDD_AUTOMAGIC, BN_CLICKED) => {
                        if self.cpl.current_timezone().supports_dst {
                            let next = !self.cpl.pending.auto_adjust_dst;
                            self.cpl.set_auto_adjust_dst(next);
                            self.mark_dirty();
                            self.sync_time_zone_tree();
                            return DlgProcOutcome {
                                handled: true,
                                psn_ret: PSNRET_NOERROR,
                                marked_dirty: true,
                                emitted_time_change: false,
                            };
                        }
                        DlgProcOutcome::HANDLED
                    }
                    _ => DlgProcOutcome::UNHANDLED,
                }
            }
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    pub fn time_zone_notify(&mut self, payload: NotifyPayload) -> DlgProcOutcome {
        let hdr = payload.hdr();
        match (hdr.id_from, hdr.code) {
            (IDD_TIMEMAP, MAPN_TOUCH | MAPN_SELECT) => {
                if let NotifyPayload::MapEvent(ev) = payload {
                    if self.cpl.select_timezone(ev.index) {
                        self.mark_dirty();
                        self.sync_time_zone_tree();
                        self.sync_date_time_tree();
                        return DlgProcOutcome {
                            handled: true,
                            psn_ret: PSNRET_NOERROR,
                            marked_dirty: true,
                            emitted_time_change: false,
                        };
                    }
                }
                DlgProcOutcome::HANDLED
            }
            (_, PSN_APPLY) => {
                self.cpl.apply();
                self.prop_sheet_changed = false;
                self.time_changed_broadcasts += 1;
                self.sync_time_zone_tree();
                self.sync_date_time_tree();
                DlgProcOutcome {
                    handled: true,
                    psn_ret: PSNRET_NOERROR,
                    marked_dirty: false,
                    emitted_time_change: true,
                }
            }
            (_, PSN_RESET) => {
                self.cpl.cancel();
                self.prop_sheet_changed = false;
                self.sync_time_zone_tree();
                self.sync_date_time_tree();
                DlgProcOutcome::HANDLED
            }
            (_, PSN_SETACTIVE | PSN_KILLACTIVE) => {
                self.sync_time_zone_tree();
                DlgProcOutcome::HANDLED
            }
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    // ------------------------------------------------------------------------
    // Internet Time Page DlgProc (DLG_ADVANCED)
    // ------------------------------------------------------------------------

    pub fn internet_time_dlg_proc(
        &mut self,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> DlgProcOutcome {
        match msg {
            WM_INITDIALOG => {
                self.sync_internet_time_tree();
                DlgProcOutcome::HANDLED
            }
            WM_COMMAND => {
                let (id, code) = split_wm_command_wparam(wparam);
                match (id, code) {
                    (DATETIME_AUTOSETFROMINTERNET, BN_CLICKED) => {
                        self.cpl.pending.auto_sync_internet_time =
                            !self.cpl.pending.auto_sync_internet_time;
                        if !self.cpl.pending.auto_sync_internet_time {
                            self.ntp_status = NtpSyncStatus::Disabled;
                        }
                        self.mark_dirty();
                        self.sync_internet_time_tree();
                        DlgProcOutcome {
                            handled: true,
                            psn_ret: PSNRET_NOERROR,
                            marked_dirty: true,
                            emitted_time_change: false,
                        }
                    }
                    (DATETIME_INTERNET_SERVER_EDIT, CBN_SELCHANGE) => {
                        let idx = lparam.max(0) as usize;
                        if let Some(server) = self.cpl.ntp_servers.get(idx).cloned() {
                            self.cpl.set_ntp_server(&server);
                            self.mark_dirty();
                            self.sync_internet_time_tree();
                            return DlgProcOutcome {
                                handled: true,
                                psn_ret: PSNRET_NOERROR,
                                marked_dirty: true,
                                emitted_time_change: false,
                            };
                        }
                        DlgProcOutcome::HANDLED
                    }
                    (DATETIME_INTERNET_UPDATENOW, BN_CLICKED) => {
                        self.trigger_ntp_update();
                        self.sync_internet_time_tree();
                        DlgProcOutcome::HANDLED
                    }
                    _ => DlgProcOutcome::UNHANDLED,
                }
            }
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    pub fn internet_time_notify(&mut self, payload: NotifyPayload) -> DlgProcOutcome {
        let hdr = payload.hdr();
        match hdr.code {
            PSN_APPLY => {
                self.cpl.apply();
                self.prop_sheet_changed = false;
                self.sync_internet_time_tree();
                DlgProcOutcome::HANDLED
            }
            PSN_RESET => {
                self.cpl.cancel();
                self.prop_sheet_changed = false;
                self.sync_internet_time_tree();
                DlgProcOutcome::HANDLED
            }
            PSN_SETACTIVE | PSN_KILLACTIVE => {
                self.sync_internet_time_tree();
                DlgProcOutcome::HANDLED
            }
            _ => DlgProcOutcome::UNHANDLED,
        }
    }

    /// Sets a custom NTP server name on `DATETIME_INTERNET_SERVER_EDIT` and marks dirty.
    pub fn set_ntp_server_text(&mut self, server: &str) -> bool {
        let trimmed = server.trim();
        if trimmed.is_empty() {
            return false;
        }
        self.cpl.set_ntp_server(trimmed);
        self.mark_dirty();
        self.sync_internet_time_tree();
        true
    }

    fn trigger_ntp_update(&mut self) {
        if !self.cpl.pending.auto_sync_internet_time {
            self.ntp_status = NtpSyncStatus::Disabled;
            self.cpl.update_now();
            return;
        }
        let server = self.cpl.pending.ntp_server.trim().to_string();
        if server.is_empty() || server.contains(' ') {
            self.ntp_status = NtpSyncStatus::Failed {
                server: server.clone(),
                reason: "The RPC server is unavailable.".to_string(),
            };
            self.cpl.last_sync_message = format!(
                "An error occurred while Windows was synchronizing with {}.  The RPC server is unavailable.",
                server
            );
            return;
        }
        if self.cpl.pending.year < 1990 || self.cpl.pending.year > 2090 {
            let reason = load_string(IDS_ERR_DATETOOWRONG)
                .unwrap_or("Date out of synchronization range.")
                .to_string();
            self.ntp_status = NtpSyncStatus::Failed {
                server: server.clone(),
                reason: reason.clone(),
            };
            self.cpl.last_sync_message = reason;
            return;
        }

        let date_str = format!(
            "{}/{}/{}",
            self.cpl.pending.month, self.cpl.pending.day, self.cpl.pending.year
        );
        let time_str = self.cpl.formatted_time();
        let next_sync_date = compute_next_week_date(
            self.cpl.pending.year,
            self.cpl.pending.month,
            self.cpl.pending.day,
        );
        self.cpl.update_now();
        self.ntp_status = NtpSyncStatus::Succeeded {
            server,
            date_str,
            time_str,
            next_sync_date,
        };
    }

    // ------------------------------------------------------------------------
    // Property Sheet Frame Actions (OK / Apply / Cancel)
    // ------------------------------------------------------------------------

    pub fn press_apply(&mut self) -> DateTimeSettings {
        let apply_hdr = NotifyPayload::Header(NmHdr {
            hwnd_from: 0,
            id_from: 0,
            code: PSN_APPLY,
        });
        self.date_time_notify(apply_hdr);
        self.time_zone_notify(apply_hdr);
        if self.edition.spec().has_internet_time_tab {
            self.internet_time_notify(apply_hdr);
        }
        self.cpl.committed.clone()
    }

    pub fn press_ok(&mut self) -> DateTimeSettings {
        let committed = self.press_apply();
        self.clock_timer_active = false;
        self.cpl.result = CplDialogResult::Accepted;
        committed
    }

    pub fn press_cancel(&mut self) {
        let reset_hdr = NotifyPayload::Header(NmHdr {
            hwnd_from: 0,
            id_from: 0,
            code: PSN_RESET,
        });
        self.date_time_notify(reset_hdr);
        self.time_zone_notify(reset_hdr);
        if self.edition.spec().has_internet_time_tab {
            self.internet_time_notify(reset_hdr);
        }
    }

    // ------------------------------------------------------------------------
    // Interactive Custom Control Hit-Testing & Geometry
    // ------------------------------------------------------------------------

    /// Returns the pixel rect of `DATETIME_CLOCK` and its live analog hand coordinates.
    pub fn analog_clock_geometry(&self) -> Option<AnalogClockGeometry> {
        let rect = self.control_rect(&self.date_time_tree, DATETIME_CLOCK)?;
        Some(AnalogClockGeometry::compute(
            rect,
            self.cpl.pending.hour_12,
            self.cpl.pending.minute,
            self.cpl.pending.second,
        ))
    }

    /// Hit-tests pixel `(px, py)` against `DATETIME_CALENDAR` (`CalWndMain`).
    pub fn hit_test_calendar(&self, px: i32, py: i32) -> Option<CalendarHit> {
        let rect = self.control_rect(&self.date_time_tree, DATETIME_CALENDAR)?;
        if !rect.contains(px, py) {
            return None;
        }
        let header_h = (rect.h / 7).max(14);
        if py < rect.y + header_h {
            return None;
        }
        let grid_y = py - (rect.y + header_h);
        let grid_h = (rect.h - header_h).max(6);
        let col = (((px - rect.x) * 7) / rect.w.max(1)).clamp(0, 6) as u8;
        let row = ((grid_y * 6) / grid_h).clamp(0, 5) as u8;
        let idx = (row as usize) * 7 + (col as usize);
        let cells = self.cpl.calendar_grid();
        cells.get(idx).copied().map(|cell| CalendarHit { row, col, cell })
    }

    /// Handles a mouse click inside `DATETIME_CALENDAR`, selecting the day or stepping month.
    pub fn handle_calendar_click(&mut self, px: i32, py: i32) -> bool {
        let Some(hit) = self.hit_test_calendar(px, py) else {
            return false;
        };
        if hit.cell.in_current_month {
            self.cpl
                .set_date(self.cpl.pending.year, self.cpl.pending.month, hit.cell.day);
        } else if hit.row == 0 {
            // Clicked trailing day from previous month.
            let (prev_y, prev_m) = if self.cpl.pending.month == 1 {
                ((self.cpl.pending.year - 1).max(1980), 12)
            } else {
                (self.cpl.pending.year, self.cpl.pending.month - 1)
            };
            self.cpl.set_date(prev_y, prev_m, hit.cell.day);
        } else {
            // Clicked leading day from next month.
            let (next_y, next_m) = if self.cpl.pending.month == 12 {
                ((self.cpl.pending.year + 1).min(2099), 1)
            } else {
                (self.cpl.pending.year, self.cpl.pending.month + 1)
            };
            self.cpl.set_date(next_y, next_m, hit.cell.day);
        }
        self.mark_dirty();
        self.sync_date_time_tree();
        true
    }

    /// Returns the highlighted world-map timezone band on `IDD_TIMEMAP`.
    pub fn world_map_band(&self) -> Option<WorldMapBand> {
        let rect = self.control_rect(&self.time_zone_tree, IDD_TIMEMAP)?;
        Some(WorldMapBand::from_timezone(rect, self.cpl.current_timezone()))
    }

    /// Handles a mouse click on `IDD_TIMEMAP`, dispatching `WM_NOTIFY(MAPN_SELECT)`.
    pub fn handle_world_map_click(&mut self, px: i32, py: i32) -> Option<usize> {
        let rect = self.control_rect(&self.time_zone_tree, IDD_TIMEMAP)?;
        if !rect.contains(px, py) {
            return None;
        }
        let tz_idx = WorldMapBand::timezone_index_from_x(rect, px);
        let hwnd = self
            .time_zone_tree
            .children
            .iter()
            .find(|c| c.control_id == IDD_TIMEMAP)
            .map(|c| c.hwnd)
            .unwrap_or(0);
        let payload = NotifyPayload::MapEvent(NfyMapEvent {
            hdr: NmHdr {
                hwnd_from: hwnd,
                id_from: IDD_TIMEMAP,
                code: MAPN_SELECT,
            },
            index: tz_idx,
        });
        self.time_zone_notify(payload);
        Some(tz_idx)
    }

    /// Unified mouse click dispatcher for the active property sheet page.
    pub fn handle_mouse_click(&mut self, px: i32, py: i32) -> bool {
        match self.cpl.active_tab {
            DateTimeTab::DateAndTime => {
                if self.handle_calendar_click(px, py) {
                    return true;
                }
                if let Some(r) = self.control_rect(&self.date_time_tree, DATETIME_MONTHNAME) {
                    if r.contains(px, py) {
                        let next_idx = (self.cpl.pending.month as usize) % MONTH_NAMES.len();
                        let wp = ((CBN_SELCHANGE as usize) << 16) | (DATETIME_MONTHNAME as usize);
                        return self.date_time_dlg_proc(WM_COMMAND, wp, next_idx as isize).handled;
                    }
                }
                if let Some(r) = self.control_rect(&self.date_time_tree, DATETIME_YARROW) {
                    if r.contains(px, py) {
                        let delta = if py < r.y + r.h / 2 { 1 } else { -1 };
                        let next_year = (self.cpl.pending.year + delta).clamp(1980, 2099);
                        let max_day = days_in_month(next_year, self.cpl.pending.month);
                        let day = self.cpl.pending.day.min(max_day);
                        self.cpl.set_date(next_year, self.cpl.pending.month, day);
                        self.mark_dirty();
                        self.sync_date_time_tree();
                        return true;
                    }
                }
                if let Some(r) = self.control_rect(&self.date_time_tree, DATETIME_TARROW) {
                    if r.contains(px, py) {
                        let delta = if py < r.y + r.h / 2 { 1 } else { -1 };
                        let payload = NotifyPayload::UpDown(NmUpDown {
                            hdr: NmHdr {
                                hwnd_from: 0,
                                id_from: DATETIME_TARROW,
                                code: UDN_DELTAPOS,
                            },
                            i_pos: 0,
                            i_delta: delta,
                        });
                        return self.date_time_notify(payload).handled;
                    }
                }
                for (cid, field) in [
                    (DATETIME_HOUR, TimeFieldFocus::Hour),
                    (DATETIME_MINUTE, TimeFieldFocus::Minute),
                    (DATETIME_SECOND, TimeFieldFocus::Second),
                    (DATETIME_AMPM, TimeFieldFocus::AmPm),
                ] {
                    if let Some(r) = self.control_rect(&self.date_time_tree, cid) {
                        if r.contains(px, py) {
                            self.focused_time_field = field;
                            return true;
                        }
                    }
                }
                false
            }
            DateTimeTab::TimeZone => {
                if self.handle_world_map_click(px, py).is_some() {
                    return true;
                }
                if let Some(r) = self.control_rect(&self.time_zone_tree, IDD_TIMEZONES) {
                    if r.contains(px, py) {
                        let next_idx = (self.cpl.pending.timezone_index + 1) % WINDOWS_TIMEZONES.len();
                        let wp = ((CBN_SELCHANGE as usize) << 16) | (IDD_TIMEZONES as usize);
                        return self.time_zone_dlg_proc(WM_COMMAND, wp, next_idx as isize).handled;
                    }
                }
                if let Some(r) = self.control_rect(&self.time_zone_tree, IDD_AUTOMAGIC) {
                    if r.contains(px, py) {
                        let wp = ((BN_CLICKED as usize) << 16) | (IDD_AUTOMAGIC as usize);
                        return self.time_zone_dlg_proc(WM_COMMAND, wp, 0).handled;
                    }
                }
                false
            }
            DateTimeTab::InternetTime => {
                if let Some(r) = self.control_rect(&self.internet_time_tree, DATETIME_AUTOSETFROMINTERNET) {
                    if r.contains(px, py) {
                        let wp = ((BN_CLICKED as usize) << 16) | (DATETIME_AUTOSETFROMINTERNET as usize);
                        return self.internet_time_dlg_proc(WM_COMMAND, wp, 0).handled;
                    }
                }
                if let Some(r) = self.control_rect(&self.internet_time_tree, DATETIME_INTERNET_SERVER_EDIT) {
                    if r.contains(px, py) && !self.cpl.ntp_servers.is_empty() {
                        let cur = self
                            .cpl
                            .ntp_servers
                            .iter()
                            .position(|s| s == &self.cpl.pending.ntp_server)
                            .unwrap_or(0);
                        let next_idx = (cur + 1) % self.cpl.ntp_servers.len();
                        let wp = ((CBN_SELCHANGE as usize) << 16)
                            | (DATETIME_INTERNET_SERVER_EDIT as usize);
                        return self.internet_time_dlg_proc(WM_COMMAND, wp, next_idx as isize).handled;
                    }
                }
                if let Some(r) = self.control_rect(&self.internet_time_tree, DATETIME_INTERNET_UPDATENOW) {
                    if r.contains(px, py) {
                        let wp = ((BN_CLICKED as usize) << 16) | (DATETIME_INTERNET_UPDATENOW as usize);
                        return self.internet_time_dlg_proc(WM_COMMAND, wp, 0).handled;
                    }
                }
                false
            }
        }
    }

    /// Unified keyboard dispatcher (`VK_TAB`, arrows, `VK_SPACE`, `VK_RETURN`, `VK_ESCAPE`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            0x09 | 0x75 => {
                // VK_TAB / VK_F6: cycle active property sheet tab
                let next = match self.cpl.active_tab {
                    DateTimeTab::DateAndTime => DateTimeTab::TimeZone,
                    DateTimeTab::TimeZone => {
                        if self.edition.spec().has_internet_time_tab {
                            DateTimeTab::InternetTime
                        } else {
                            DateTimeTab::DateAndTime
                        }
                    }
                    DateTimeTab::InternetTime => DateTimeTab::DateAndTime,
                };
                self.select_tab(next)
            }
            0x25 | 0x26 | 0x27 | 0x28 => {
                let delta: i32 = match vk {
                    0x25 => -1, // VK_LEFT
                    0x27 => 1,  // VK_RIGHT
                    0x26 => -7, // VK_UP
                    _ => 7,     // VK_DOWN
                };
                match self.cpl.active_tab {
                    DateTimeTab::DateAndTime => {
                        let max_d = days_in_month(self.cpl.pending.year, self.cpl.pending.month) as i32;
                        let new_day = (self.cpl.pending.day as i32 + delta).clamp(1, max_d) as u8;
                        self.cpl.set_date(self.cpl.pending.year, self.cpl.pending.month, new_day);
                        self.mark_dirty();
                        self.sync_date_time_tree();
                        true
                    }
                    DateTimeTab::TimeZone => {
                        let step: isize = if delta < 0 { -1 } else { 1 };
                        let len = WINDOWS_TIMEZONES.len() as isize;
                        let next_idx = ((self.cpl.pending.timezone_index as isize + step + len) % len) as usize;
                        let wp = ((CBN_SELCHANGE as usize) << 16) | (IDD_TIMEZONES as usize);
                        self.time_zone_dlg_proc(WM_COMMAND, wp, next_idx as isize).handled
                    }
                    DateTimeTab::InternetTime => {
                        if self.cpl.ntp_servers.is_empty() {
                            return false;
                        }
                        let cur = self
                            .cpl
                            .ntp_servers
                            .iter()
                            .position(|s| s == &self.cpl.pending.ntp_server)
                            .unwrap_or(0) as isize;
                        let step: isize = if delta < 0 { -1 } else { 1 };
                        let len = self.cpl.ntp_servers.len() as isize;
                        let next_idx = ((cur + step + len) % len) as usize;
                        let wp = ((CBN_SELCHANGE as usize) << 16)
                            | (DATETIME_INTERNET_SERVER_EDIT as usize);
                        self.internet_time_dlg_proc(WM_COMMAND, wp, next_idx as isize).handled
                    }
                }
            }
            0x20 => {
                // VK_SPACE: toggle checkbox on Time Zone or Internet Time tab
                match self.cpl.active_tab {
                    DateTimeTab::TimeZone => {
                        let wp = ((BN_CLICKED as usize) << 16) | (IDD_AUTOMAGIC as usize);
                        self.time_zone_dlg_proc(WM_COMMAND, wp, 0).handled
                    }
                    DateTimeTab::InternetTime => {
                        let wp = ((BN_CLICKED as usize) << 16) | (DATETIME_AUTOSETFROMINTERNET as usize);
                        self.internet_time_dlg_proc(WM_COMMAND, wp, 0).handled
                    }
                    DateTimeTab::DateAndTime => false,
                }
            }
            0x0D => {
                self.press_ok();
                true
            }
            0x1B => {
                self.press_cancel();
                true
            }
            _ => false,
        }
    }

    /// Handles character input on the Internet Time NTP server field.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if self.cpl.active_tab != DateTimeTab::InternetTime {
            return false;
        }
        let mut s = self.cpl.pending.ntp_server.clone();
        if ch == '\u{08}' {
            if s.pop().is_none() {
                return false;
            }
        } else if ch.is_ascii_graphic() && s.len() < 64 {
            s.push(ch);
        } else {
            return false;
        }
        self.set_ntp_server_text(&s)
    }

    // ------------------------------------------------------------------------
    // RGBA32 Rendering (RecompDialogTree + Custom Controls)
    // ------------------------------------------------------------------------

    /// Renders the currently active property sheet page into an RGBA32 framebuffer,
    /// including `CalWndMain`, `ClockWndMain`, and `CplWorldMapClass`.
    pub fn render_active_page_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xEC, 0xE9, 0xD8, 0xFF]; // Classic/Luna dialog face
        let mut buf = self.active_tree().render_rgba32(width, height, bg);
        let w = width as usize;
        let h = height as usize;

        match self.cpl.active_tab {
            DateTimeTab::DateAndTime => {
                if let Some(cal_rect) = self.control_rect(&self.date_time_tree, DATETIME_CALENDAR) {
                    self.render_calendar_control(&mut buf, w, h, cal_rect);
                }
                if let Some(clock_rect) = self.control_rect(&self.date_time_tree, DATETIME_CLOCK) {
                    self.render_clock_control(&mut buf, w, h, clock_rect);
                }
            }
            DateTimeTab::TimeZone => {
                if let Some(map_rect) = self.control_rect(&self.time_zone_tree, IDD_TIMEMAP) {
                    self.render_world_map_control(&mut buf, w, h, map_rect);
                }
                if let Some(chk) = self.time_zone_tree.children.iter().find(|c| c.control_id == IDD_AUTOMAGIC) {
                    if chk.visible {
                        self.render_checkbox_control(&mut buf, w, h, chk.rect, chk.checked, chk.enabled, &chk.text);
                    }
                }
            }
            DateTimeTab::InternetTime => {
                if let Some(chk) = self.internet_time_tree.children.iter().find(|c| c.control_id == DATETIME_AUTOSETFROMINTERNET) {
                    if chk.visible {
                        self.render_checkbox_control(&mut buf, w, h, chk.rect, chk.checked, chk.enabled, &chk.text);
                    }
                }
            }
        }

        buf
    }

    #[allow(clippy::too_many_arguments)]
    fn render_checkbox_control(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: PxRect,
        checked: bool,
        enabled: bool,
        label: &str,
    ) {
        let bg = [0xEC, 0xE9, 0xD8, 0xFF];
        fill_rect_rgba(buf, w, h, rect, bg);
        let box_sz = 13;
        let bx = rect.x + 1;
        let by = rect.y + ((rect.h - box_sz) / 2).max(0);
        let box_rect = PxRect { x: bx, y: by, w: box_sz, h: box_sz };
        let fill = if enabled { [0xFF, 0xFF, 0xFF, 0xFF] } else { [0xE4, 0xE1, 0xD2, 0xFF] };
        fill_rect_rgba(buf, w, h, box_rect, fill);
        let border = [0x40, 0x40, 0x40, 0xFF];
        fill_rect_rgba(buf, w, h, PxRect { x: bx, y: by, w: box_sz, h: 1 }, border);
        fill_rect_rgba(buf, w, h, PxRect { x: bx, y: by + box_sz - 1, w: box_sz, h: 1 }, border);
        fill_rect_rgba(buf, w, h, PxRect { x: bx, y: by, w: 1, h: box_sz }, border);
        fill_rect_rgba(buf, w, h, PxRect { x: bx + box_sz - 1, y: by, w: 1, h: box_sz }, border);
        if checked {
            let ck = if enabled { [0x1C, 0x51, 0x80, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
            draw_line_rgba(buf, w, h, bx + 3, by + 6, bx + 5, by + 9, ck);
            draw_line_rgba(buf, w, h, bx + 5, by + 9, bx + 10, by + 3, ck);
            draw_line_rgba(buf, w, h, bx + 3, by + 7, bx + 5, by + 10, ck);
            draw_line_rgba(buf, w, h, bx + 5, by + 10, bx + 10, by + 4, ck);
        }
        let fg = if enabled { [0x00, 0x00, 0x00, 0xFF] } else { [0x80, 0x80, 0x80, 0xFF] };
        let clean = label.replace('&', "");
        draw_text_rgba32(
            buf,
            w,
            bx + box_sz + 5,
            rect.y + 1,
            &clean,
            fg,
            TextStyle::regular(11.0),
            rect.x + rect.w,
        );
    }

    fn render_calendar_control(&self, buf: &mut [u8], w: usize, h: usize, rect: PxRect) {
        fill_rect_rgba(buf, w, h, rect, [0xFF, 0xFF, 0xFF, 0xFF]);
        let header_h = (rect.h / 7).max(14);
        let header_rect = PxRect {
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: header_h,
        };
        fill_rect_rgba(buf, w, h, header_rect, [0x80, 0x80, 0x80, 0xFF]);

        let col_w = (rect.w / 7).max(1);
        let hdr_style = TextStyle::regular(10.0);
        for (col, label) in CALENDAR_DAY_HEADERS.iter().enumerate() {
            let tw = measure_text_px(label, hdr_style);
            let tx = rect.x + (col as i32) * col_w + ((col_w - tw) / 2).max(2);
            draw_text_rgba32(
                buf,
                w,
                tx,
                rect.y + 2,
                label,
                [0xFF, 0xFF, 0xFF, 0xFF],
                hdr_style,
                rect.x + rect.w,
            );
        }

        let row_h = ((rect.h - header_h) / 6).max(1);
        let day_style = TextStyle::regular(10.0);
        for cell in self.cpl.calendar_grid() {
            let cell_rect = PxRect {
                x: rect.x + (cell.col as i32) * col_w,
                y: rect.y + header_h + (cell.row as i32) * row_h,
                w: col_w,
                h: row_h,
            };
            if cell.selected {
                fill_rect_rgba(buf, w, h, cell_rect, [0x0A, 0x24, 0x6A, 0xFF]);
            }
            let fg = if cell.selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if cell.in_current_month {
                [0x00, 0x00, 0x00, 0xFF]
            } else {
                [0xA0, 0xA0, 0xA0, 0xFF]
            };
            let day_str = format!("{}", cell.day);
            let tw = measure_text_px(&day_str, day_style);
            let tx = cell_rect.x + ((cell_rect.w - tw) / 2).max(1);
            draw_text_rgba32(
                buf,
                w,
                tx,
                cell_rect.y + 1,
                &day_str,
                fg,
                day_style,
                cell_rect.x + cell_rect.w,
            );
        }
    }

    fn render_clock_control(&self, buf: &mut [u8], w: usize, h: usize, rect: PxRect) {
        let geom = AnalogClockGeometry::compute(
            rect,
            self.cpl.pending.hour_12,
            self.cpl.pending.minute,
            self.cpl.pending.second,
        );
        // Hour tick marks around the dial
        for hour_idx in 0..12 {
            let step = hour_idx * 5;
            let (tx, ty) = clock_hand_endpoint(geom.center_x, geom.center_y, geom.radius, step);
            let tick_size = if hour_idx % 3 == 0 { 3 } else { 2 };
            fill_rect_rgba(
                buf,
                w,
                h,
                PxRect {
                    x: tx - 1,
                    y: ty - 1,
                    w: tick_size,
                    h: tick_size,
                },
                [0x00, 0x80, 0x80, 0xFF],
            );
        }
        // Hour, minute, and second hands
        draw_line_rgba(
            buf,
            w,
            h,
            geom.center_x,
            geom.center_y,
            geom.hour_tip.0,
            geom.hour_tip.1,
            [0x00, 0x80, 0x80, 0xFF],
        );
        draw_line_rgba(
            buf,
            w,
            h,
            geom.center_x,
            geom.center_y,
            geom.minute_tip.0,
            geom.minute_tip.1,
            [0x00, 0x80, 0x80, 0xFF],
        );
        draw_line_rgba(
            buf,
            w,
            h,
            geom.center_x,
            geom.center_y,
            geom.second_tip.0,
            geom.second_tip.1,
            [0x00, 0x00, 0x00, 0xFF],
        );
    }

    fn render_world_map_control(&self, buf: &mut [u8], w: usize, h: usize, rect: PxRect) {
        // Ocean background
        fill_rect_rgba(buf, w, h, rect, [0x00, 0x54, 0xA6, 0xFF]);
        // Highlighted active timezone band
        let band = WorldMapBand::from_timezone(rect, self.cpl.current_timezone());
        fill_rect_rgba(
            buf,
            w,
            h,
            PxRect {
                x: band.x,
                y: rect.y + 1,
                w: band.width,
                h: (rect.h - 2).max(1),
            },
            [0x3A, 0xA8, 0x56, 0xFF],
        );
    }

    // ------------------------------------------------------------------------
    // Internal Tree Synchronization Helpers
    // ------------------------------------------------------------------------

    fn dispatch_notify_to_tab(&mut self, tab: DateTimeTab, payload: NotifyPayload) {
        match tab {
            DateTimeTab::DateAndTime => {
                self.date_time_notify(payload);
            }
            DateTimeTab::TimeZone => {
                self.time_zone_notify(payload);
            }
            DateTimeTab::InternetTime => {
                self.internet_time_notify(payload);
            }
        }
    }

    fn mark_dirty(&mut self) {
        self.prop_sheet_changed = true;
    }

    fn control_rect(&self, tree: &RecompDialogTree, control_id: u32) -> Option<PxRect> {
        tree.children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.rect)
    }

    fn sync_date_time_tree(&mut self) {
        let month_idx = (self.cpl.pending.month.saturating_sub(1) as usize).min(11);
        let month_name = MONTH_NAMES[month_idx];
        let year_str = format!("{}", self.cpl.pending.year);
        let hour_display = if self.use_24h_format {
            format!("{:02}", self.cpl.hour_24())
        } else {
            format!("{}", self.cpl.pending.hour_12)
        };
        let min_str = format!("{:02}", self.cpl.pending.minute);
        let sec_str = format!("{:02}", self.cpl.pending.second);
        let ampm_str = if self.cpl.pending.is_pm { "PM" } else { "AM" };
        let tz_label = format!(
            "Current time zone:  {}",
            self.cpl.current_timezone().standard_name
        );

        self.pending_year_text = year_str.clone();
        self.pending_hour_text = hour_display.clone();
        self.pending_minute_text = min_str.clone();
        self.pending_second_text = sec_str.clone();

        self.date_time_tree
            .set_dlg_item_text(DATETIME_MONTHNAME, month_name);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_YEAR, year_str);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_HOUR, hour_display);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_TSEP1, self.time_separator);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_MINUTE, min_str);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_TSEP2, self.time_separator);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_SECOND, sec_str);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_AMPM, ampm_str);
        self.date_time_tree
            .set_dlg_item_text(DATETIME_CURTZ, tz_label);

        if let Some(ampm) = self
            .date_time_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == DATETIME_AMPM)
        {
            ampm.visible = !self.use_24h_format;
            ampm.enabled = !self.use_24h_format;
        }
    }

    fn sync_time_zone_tree(&mut self) {
        let tz = self.cpl.current_timezone();
        self.time_zone_tree
            .set_dlg_item_text(IDD_TIMEZONES, tz.display_name);
        self.time_zone_tree
            .set_dlg_item_text(IDD_TIMEMAP, tz.standard_name);
        if let Some(chk) = self
            .time_zone_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDD_AUTOMAGIC)
        {
            chk.enabled = tz.supports_dst;
            chk.visible = tz.supports_dst;
            chk.checked = tz.supports_dst && self.cpl.pending.auto_adjust_dst;
        }
    }

    fn sync_internet_time_tree(&mut self) {
        let enabled = self.cpl.pending.auto_sync_internet_time;
        let server = self.cpl.pending.ntp_server.clone();

        if let Some(chk) = self
            .internet_time_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == DATETIME_AUTOSETFROMINTERNET)
        {
            chk.checked = enabled;
        }
        for id in [
            DATETIME_INTERNET_SERVER_LABEL,
            DATETIME_INTERNET_SERVER_EDIT,
            DATETIME_INTERNET_UPDATENOW,
        ] {
            if let Some(ctrl) = self
                .internet_time_tree
                .children
                .iter_mut()
                .find(|c| c.control_id == id)
            {
                ctrl.enabled = enabled;
            }
        }

        self.internet_time_tree
            .set_dlg_item_text(DATETIME_INTERNET_SERVER_EDIT, server);

        let (status_line, next_line) = match &self.ntp_status {
            NtpSyncStatus::NeverSynced => (
                load_string(IDS_NEVER_TRIED_TOSYNC)
                    .unwrap_or("Windows has never attempted to synchronize with an internet time server.")
                    .to_string(),
                String::new(),
            ),
            NtpSyncStatus::Disabled => (
                "Internet time synchronization is disabled.".to_string(),
                String::new(),
            ),
            NtpSyncStatus::Succeeded {
                server,
                date_str,
                time_str,
                next_sync_date,
            } => (
                format!(
                    "The time has been successfully synchronized with {} on {} at {}.",
                    server, date_str, time_str
                ),
                format!("Next synchronization: {} at {}", next_sync_date, time_str),
            ),
            NtpSyncStatus::Failed { server, reason } => (
                format!(
                    "An error occurred while Windows was synchronizing with {}.  {}",
                    server, reason
                ),
                String::new(),
            ),
        };

        self.internet_time_tree
            .set_dlg_item_text(DATETIME_INTERNET_ERRORTEXT, status_line);
        self.internet_time_tree
            .set_dlg_item_text(DATETIME_INFOTEXTTOP, next_line);
    }
}

fn compute_next_week_date(year: i32, month: u8, day: u8) -> String {
    let mut y = year;
    let mut m = month;
    let mut d = day as i32 + 7;
    loop {
        let max_d = days_in_month(y, m) as i32;
        if d <= max_d {
            break;
        }
        d -= max_d;
        if m < 12 {
            m += 1;
        } else {
            m = 1;
            y = (y + 1).min(2099);
        }
    }
    format!("{}/{}/{}", m, d, y)
}

fn fill_rect_rgba(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn draw_line_rgba(
    buf: &mut [u8],
    w: usize,
    h: usize,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    col: [u8; 4],
) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        if x0 >= 0 && y0 >= 0 && (x0 as usize) < w && (y0 as usize) < h {
            let idx = ((y0 as usize) * w + (x0 as usize)) * 4;
            buf[idx..idx + 4].copy_from_slice(&col);
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_dialog_specs_and_control_counts_match_nt51_rc() {
        assert_eq!(DLG_DATETIME_SPEC.res_id, 1);
        assert_eq!(DLG_DATETIME_SPEC.cx, 252);
        assert_eq!(DLG_DATETIME_SPEC.cy, 146);
        assert_eq!(DLG_DATETIME_CONTROLS.len(), 23);

        assert_eq!(DLG_DATETIMEWIDE_SPEC.res_id, 10);
        assert_eq!(DLG_DATETIMEWIDE_CONTROLS.len(), 23);

        assert_eq!(DLG_TIMEZONE_SPEC.res_id, 2);
        assert_eq!(DLG_TIMEZONE_SPEC.cx, 252);
        assert_eq!(DLG_TIMEZONE_SPEC.cy, 152);
        assert_eq!(DLG_TIMEZONE_CONTROLS.len(), 4);

        assert_eq!(DLG_ADVANCED_SPEC.res_id, 3);
        assert_eq!(DLG_ADVANCED_SPEC.cx, 252);
        assert_eq!(DLG_ADVANCED_SPEC.cy, 152);
        assert_eq!(DLG_ADVANCED_CONTROLS.len(), 7);

        assert_eq!(dialog_spec_by_id(DLG_DATETIME), Some(&DLG_DATETIME_SPEC));
        assert_eq!(dialog_spec_by_id(DLG_TIMEZONE), Some(&DLG_TIMEZONE_SPEC));
        assert_eq!(dialog_spec_by_id(DLG_ADVANCED), Some(&DLG_ADVANCED_SPEC));
        assert_eq!(
            dialog_spec_by_id(DLG_DATETIMEWIDE),
            Some(&DLG_DATETIMEWIDE_SPEC)
        );
        assert_eq!(dialog_spec_by_id(999), None);
    }

    #[test]
    fn all_ten_editions_have_valid_icon_paths_and_tab_capabilities() {
        assert_eq!(EDITION_SPECS.len(), 10);
        for edition in TimedateEdition::ALL {
            let spec = edition.spec();
            assert_eq!(TimedateEdition::from_slug(spec.slug), Some(edition));
            assert!(spec.icon_16.starts_with("public/icons/windows-real/cpl/"));
            assert!(spec.icon_16.ends_with("-16.png"));
            assert!(spec.icon_32.starts_with("public/icons/windows-real/cpl/"));
            assert!(spec.icon_32.ends_with("-32.png"));
            assert!(spec.icon_16.contains(spec.slug));
            assert!(spec.icon_32.contains(spec.slug));
        }

        // Pre-XP editions use date-time-{16,32}.png and 2 tabs.
        assert_eq!(
            TimedateEdition::Win95.spec().icon_16,
            "public/icons/windows-real/cpl/win95/date-time-16.png"
        );
        assert_eq!(TimedateEdition::Win2k.available_tabs().len(), 2);

        // XP+ editions use date-and-time-{16,32}.png and 3 tabs.
        assert_eq!(
            TimedateEdition::WinXp.spec().icon_32,
            "public/icons/windows-real/cpl/winxp/date-and-time-32.png"
        );
        assert_eq!(
            TimedateEdition::Win11.spec().icon_32,
            "public/icons/windows-real/cpl/win11/date-and-time-32.png"
        );
        assert_eq!(TimedateEdition::WinXp.available_tabs().len(), 3);
        assert_eq!(
            TimedateEdition::Win7.spec().base_units,
            DialogBaseUnits::SEGOE_UI_9
        );
    }

    #[test]
    fn tray_launch_and_edition_tab_gating_work() {
        assert!(TimedateRecompHost::from_tray_action(TimedateEdition::WinXp, "desk.cpl").is_none());
        let mut xp =
            TimedateRecompHost::from_tray_action(TimedateEdition::WinXp, "TIMEDATE.CPL").unwrap();
        assert!(xp.clock_timer_active);
        assert!(xp.select_tab(DateTimeTab::InternetTime));
        assert_eq!(xp.active_tab(), DateTimeTab::InternetTime);

        let mut win98 =
            TimedateRecompHost::from_tray_action(TimedateEdition::Win98, "timedate.cpl").unwrap();
        assert!(!win98.select_tab(DateTimeTab::InternetTime));
        assert_eq!(win98.active_tab(), DateTimeTab::DateAndTime);
        assert!(win98.select_tab(DateTimeTab::TimeZone));
        assert_eq!(win98.active_tab(), DateTimeTab::TimeZone);
    }

    #[test]
    fn initdialog_populates_dialog_trees_from_specs() {
        let host = TimedateRecompHost::new(TimedateEdition::WinXp);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_MONTHNAME),
            Some("October")
        );
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_YEAR),
            Some("2002")
        );
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_HOUR),
            Some("12")
        );
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_MINUTE),
            Some("00")
        );
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_SECOND),
            Some("00")
        );
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_AMPM),
            Some("PM")
        );
        assert!(
            host.date_time_tree
                .get_dlg_item_text(DATETIME_CURTZ)
                .unwrap()
                .contains("Pacific Standard Time")
        );
        assert_eq!(
            host.internet_time_tree
                .get_dlg_item_text(DATETIME_INTERNET_SERVER_EDIT),
            Some("time.windows.com")
        );
        assert_eq!(
            host.internet_time_tree
                .get_dlg_item_text(DATETIME_INTERNET_ERRORTEXT),
            load_string(IDS_NEVER_TRIED_TOSYNC)
        );
    }

    #[test]
    fn wm_command_month_and_udn_deltapos_year_clamp_leap_day() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        // Set Feb 29, 2004 (leap year)
        host.cpl.set_date(2004, 2, 29);
        host.sync_date_time_tree();
        assert_eq!(host.cpl.pending.day, 29);

        // Spin year +1 via UDN_DELTAPOS -> 2005 (non-leap), day must clamp to 28
        let ud = NotifyPayload::UpDown(NmUpDown {
            hdr: NmHdr {
                hwnd_from: 0,
                id_from: DATETIME_YARROW,
                code: UDN_DELTAPOS,
            },
            i_pos: 2004,
            i_delta: 1,
        });
        let out = host.date_time_notify(ud);
        assert!(out.handled);
        assert!(out.marked_dirty);
        assert_eq!(host.cpl.pending.year, 2005);
        assert_eq!(host.cpl.pending.day, 28);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_YEAR),
            Some("2005")
        );

        // Change month to April (index 3) via WM_COMMAND CBN_SELCHANGE
        let out = host.date_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(DATETIME_MONTHNAME, CBN_SELCHANGE),
            3,
        );
        assert!(out.handled);
        assert_eq!(host.cpl.pending.month, 4);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_MONTHNAME),
            Some("April")
        );
    }

    #[test]
    fn digital_time_focus_and_tarrow_updown_spin_all_fields() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        host.cpl.set_time_12h(12, 59, 58, true);
        host.sync_date_time_tree();

        // Focus minute edit and spin +1 -> wraps 59 -> 00
        host.date_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(DATETIME_MINUTE, EN_SETFOCUS),
            0,
        );
        let spin_up = NotifyPayload::UpDown(NmUpDown {
            hdr: NmHdr {
                hwnd_from: 0,
                id_from: DATETIME_TARROW,
                code: UDN_DELTAPOS,
            },
            i_pos: 59,
            i_delta: 1,
        });
        host.date_time_notify(spin_up);
        assert_eq!(host.cpl.pending.minute, 0);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_MINUTE),
            Some("00")
        );

        // Toggle AM/PM via LBN_SELCHANGE
        host.date_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(DATETIME_AMPM, LBN_SELCHANGE),
            0, // AM
        );
        assert!(!host.cpl.pending.is_pm);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_AMPM),
            Some("AM")
        );

        // Edit hour directly
        let out = host.edit_date_time_field(DATETIME_HOUR, "9");
        assert!(out.handled);
        assert_eq!(host.cpl.pending.hour_12, 9);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_HOUR),
            Some("9")
        );
    }

    #[test]
    fn wm_timer_ticks_clock_at_1hz_and_updates_analog_hands() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        host.cpl.set_time_12h(12, 0, 0, true);
        host.sync_date_time_tree();

        let g0 = host.analog_clock_geometry().unwrap();
        // At 12:00:00, second hand points straight up (x == center_x, y < center_y)
        assert_eq!(g0.second_tip.0, g0.center_x);
        assert!(g0.second_tip.1 < g0.center_y);

        // Advance 15 seconds via 15 WM_TIMER ticks -> second hand points right (3 o'clock)
        for _ in 0..15 {
            let out = host.date_time_dlg_proc(WM_TIMER, CLOCK_TIMER_ID, 0);
            assert!(out.handled);
        }
        assert_eq!(host.clock_ticks_received, 15);
        assert_eq!(host.cpl.pending.second, 15);
        assert_eq!(
            host.date_time_tree.get_dlg_item_text(DATETIME_SECOND),
            Some("15")
        );

        let g15 = host.analog_clock_geometry().unwrap();
        assert!(g15.second_tip.0 > g15.center_x);
        assert_eq!(g15.second_tip.1, g15.center_y);

        // WM_DESTROY stops timer
        host.date_time_dlg_proc(WM_DESTROY, 0, 0);
        assert!(!host.clock_timer_active);
        let ignored = host.date_time_dlg_proc(WM_TIMER, CLOCK_TIMER_ID, 0);
        assert!(!ignored.handled);
        assert_eq!(host.clock_ticks_received, 15);
    }

    #[test]
    fn calendar_grid_click_selects_day_and_navigates_overflow_months() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        // October 2002: Oct 1 is Tuesday (col 2), so row 0 col 0 is Sept 29.
        host.cpl.set_date(2002, 10, 25);
        host.sync_date_time_tree();

        let cal_rect = host
            .control_rect(&host.date_time_tree, DATETIME_CALENDAR)
            .unwrap();
        let header_h = (cal_rect.h / 7).max(14);
        let col_w = cal_rect.w / 7;
        let row_h = (cal_rect.h - header_h) / 6;

        // Click row 0, col 2 -> Oct 1, 2002
        let click_x = cal_rect.x + col_w * 2 + col_w / 2;
        let click_y = cal_rect.y + header_h + row_h / 2;
        assert!(host.handle_calendar_click(click_x, click_y));
        assert_eq!(host.cpl.pending.month, 10);
        assert_eq!(host.cpl.pending.day, 1);

        // Click row 0, col 0 -> Sept 29, 2002 (previous month)
        let prev_x = cal_rect.x + col_w / 2;
        assert!(host.handle_calendar_click(prev_x, click_y));
        assert_eq!(host.cpl.pending.month, 9);
        assert_eq!(host.cpl.pending.day, 29);
    }

    #[test]
    fn timezone_page_combobox_dst_checkbox_and_world_map_clicks() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        assert!(host.select_tab(DateTimeTab::TimeZone));

        // Select Hawaii (index 2, UTC-10:00, supports_dst = false)
        let out = host.time_zone_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(IDD_TIMEZONES, CBN_SELCHANGE),
            2,
        );
        assert!(out.handled);
        assert!(out.marked_dirty);
        assert_eq!(host.cpl.current_timezone().standard_name, "Hawaiian Standard Time");
        let dst_chk = host
            .time_zone_tree
            .children
            .iter()
            .find(|c| c.control_id == IDD_AUTOMAGIC)
            .unwrap();
        assert!(!dst_chk.enabled);
        assert!(!dst_chk.checked);

        // Click on the right side of the world map (positive UTC offset)
        let map_rect = host
            .control_rect(&host.time_zone_tree, IDD_TIMEMAP)
            .unwrap();
        let selected = host
            .handle_world_map_click(map_rect.x + map_rect.w - 10, map_rect.y + map_rect.h / 2)
            .unwrap();
        assert!(WINDOWS_TIMEZONES[selected].utc_offset_minutes > 0);
        assert!(
            host.date_time_tree
                .get_dlg_item_text(DATETIME_CURTZ)
                .unwrap()
                .contains(WINDOWS_TIMEZONES[selected].standard_name)
        );
    }

    #[test]
    fn internet_time_page_sync_disable_and_error_paths() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        assert!(host.select_tab(DateTimeTab::InternetTime));

        // Select time.nist.gov (index 1) and click Update Now
        host.internet_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(DATETIME_INTERNET_SERVER_EDIT, CBN_SELCHANGE),
            1,
        );
        assert_eq!(host.cpl.pending.ntp_server, "time.nist.gov");

        host.internet_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(DATETIME_INTERNET_UPDATENOW, BN_CLICKED),
            0,
        );
        assert!(matches!(host.ntp_status, NtpSyncStatus::Succeeded { .. }));
        assert!(
            host.internet_time_tree
                .get_dlg_item_text(DATETIME_INTERNET_ERRORTEXT)
                .unwrap()
                .contains("time.nist.gov")
        );
        assert!(
            host.internet_time_tree
                .get_dlg_item_text(DATETIME_INFOTEXTTOP)
                .unwrap()
                .starts_with("Next synchronization:")
        );

        // Uncheck auto-sync -> disables server combo and Update Now button
        host.internet_time_dlg_proc(
            WM_COMMAND,
            make_wm_command_wparam(DATETIME_AUTOSETFROMINTERNET, BN_CLICKED),
            0,
        );
        assert!(!host.cpl.pending.auto_sync_internet_time);
        let update_btn = host
            .internet_time_tree
            .children
            .iter()
            .find(|c| c.control_id == DATETIME_INTERNET_UPDATENOW)
            .unwrap();
        assert!(!update_btn.enabled);
    }

    #[test]
    fn psn_apply_and_psn_reset_commit_or_revert_changes() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        let orig_year = host.cpl.committed.year;

        host.edit_date_time_field(DATETIME_YEAR, "2026");
        assert!(host.prop_sheet_changed);
        assert_eq!(host.cpl.pending.year, 2026);
        assert_eq!(host.cpl.committed.year, orig_year);

        // Cancel reverts pending state
        host.press_cancel();
        assert_eq!(host.cpl.pending.year, orig_year);
        assert_eq!(host.cpl.result, CplDialogResult::Cancelled);

        // Edit again and Apply commits and emits WM_TIMECHANGE
        host.edit_date_time_field(DATETIME_YEAR, "2026");
        let committed = host.press_ok();
        assert_eq!(committed.year, 2026);
        assert_eq!(host.cpl.result, CplDialogResult::Accepted);
        assert!(host.time_changed_broadcasts >= 1);
    }

    #[test]
    fn render_active_page_produces_non_uniform_rgba_for_all_tabs() {
        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        for tab in [
            DateTimeTab::DateAndTime,
            DateTimeTab::TimeZone,
            DateTimeTab::InternetTime,
        ] {
            assert!(host.select_tab(tab));
            let size = host.active_tree().client_size;
            let w = size.w.max(320) as u32;
            let h = size.h.max(240) as u32;
            let fb = host.render_active_page_rgba32(w, h);
            assert_eq!(fb.len(), (w * h * 4) as usize);
            let first_px = &fb[0..4];
            assert!(fb.chunks_exact(4).any(|px| px != first_px));
        }
    }

    #[test]
    fn interactive_mouse_keyboard_tabs_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut host = TimedateRecompHost::new(TimedateEdition::WinXp);
        let size = host.active_tree().client_size;
        let w = size.w.max(360) as u32;
        let h = size.h.max(260) as u32;

        let fb_initial = host.render_active_page_rgba32(w, h);

        // Keyboard right arrow advances calendar day and produces RGBA32 pixel diff
        let day_before = host.cpl.pending.day;
        assert!(host.handle_keydown(0x27));
        assert_ne!(host.cpl.pending.day, day_before);
        let fb_day_next = host.render_active_page_rgba32(w, h);
        assert_ne!(fb_initial, fb_day_next);

        // Mouse click on month combo cycles month
        let month_before = host.cpl.pending.month;
        let month_r = host
            .control_rect(&host.date_time_tree, DATETIME_MONTHNAME)
            .expect("month combo");
        assert!(host.handle_mouse_click(month_r.x + 10, month_r.y + 6));
        assert_ne!(host.cpl.pending.month, month_before);
        let fb_month_next = host.render_active_page_rgba32(w, h);
        assert_ne!(fb_day_next, fb_month_next);

        // Verify host TrueType text renderer draw & measure callbacks fire on Date & Time page
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = host.render_active_page_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
        drop(_guard);

        // VK_TAB switches to Time Zone tab; click DST checkbox and verify pixel diff
        assert!(host.handle_keydown(0x09));
        assert_eq!(host.active_tab(), DateTimeTab::TimeZone);
        let fb_tz_before = host.render_active_page_rgba32(w, h);
        let dst_before = host.cpl.pending.auto_adjust_dst;
        let dst_r = host
            .control_rect(&host.time_zone_tree, IDD_AUTOMAGIC)
            .expect("dst checkbox");
        assert!(host.handle_mouse_click(dst_r.x + 6, dst_r.y + 4));
        assert_ne!(host.cpl.pending.auto_adjust_dst, dst_before);
        let fb_tz_after = host.render_active_page_rgba32(w, h);
        assert_ne!(fb_tz_before, fb_tz_after);

        // VK_TAB switches to Internet Time tab; edit NTP server via handle_char + click Update Now
        assert!(host.handle_keydown(0x09));
        assert_eq!(host.active_tab(), DateTimeTab::InternetTime);
        assert!(host.handle_char('1'));
        assert!(host.cpl.pending.ntp_server.ends_with('1'));
        let upd_r = host
            .control_rect(&host.internet_time_tree, DATETIME_INTERNET_UPDATENOW)
            .expect("update now");
        assert!(host.handle_mouse_click(upd_r.x + 10, upd_r.y + 6));
    }
}
