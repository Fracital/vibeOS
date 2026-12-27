//! Windows System Sound Schemes (`HKCU\AppEvents\Schemes\...`), `mmsys.cpl`
//! Sounds property sheet dialog, `winmm.dll` (`PlaySoundW`, `PlaySoundA`,
//! `sndPlaySoundW`, `sndPlaySoundA`), and `user32.dll` (`MessageBeep`) backed
//! by the authentic extracted Windows `.wav` catalog in
//! `public/sounds/windows-real/manifest.json`, plus an 800 Hz PC speaker tone
//! reserved strictly for `MessageBeep(0xFFFFFFFF)`.
//!
//! Routes all decoded audio through
//! `crate::win_media_net_full::audio_mixer::AudioEngine` and bridges status
//! codes to `crate::multimedia::mf_winmm::MmResult`.

#![forbid(unsafe_code)]
#![allow(non_snake_case)]

use std::collections::BTreeMap;
#[cfg(not(target_arch = "wasm32"))]
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::multimedia::mf_winmm::MmResult;
use crate::recomp::{
    DialogBaseUnits, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};
use crate::win32k::WindowsEra;
use crate::win_media_net_full::audio_mixer::{
    AudioEngine, AudioError, MIXER_CHANNELS, MIXER_SAMPLE_RATE, VoiceId, WaveFormatEx,
    encode_wav_pcm16, parse_wav, resample_to_48k_stereo, sin_f32,
};

// ============================================================================
// Win32 PlaySound / sndPlaySound Flags (mmsystem.h)
// ============================================================================

/// Play synchronously (default): wait logically until playback finishes.
pub const SND_SYNC: u32 = 0x0000_0000;
/// Play asynchronously and return immediately.
pub const SND_ASYNC: u32 = 0x0000_0001;
/// Silence instead of default sound if the requested sound is not found.
pub const SND_NODEFAULT: u32 = 0x0000_0002;
/// `pszSound` points to an in-memory RIFF/WAV image.
pub const SND_MEMORY: u32 = 0x0000_0004;
/// Loop the sound until `PlaySound(NULL, ...)` is called. Requires `SND_ASYNC`.
pub const SND_LOOP: u32 = 0x0000_0008;
/// Do not interrupt a currently playing sound; return `false` instead.
pub const SND_NOSTOP: u32 = 0x0000_0010;
/// Stop playing non-static sounds associated with the calling task.
pub const SND_PURGE: u32 = 0x0000_0040;
/// Look up the sound using an application-specific association first.
pub const SND_APPLICATION: u32 = 0x0000_0080;
/// Do not wait if the audio driver is busy.
pub const SND_NOWAIT: u32 = 0x0000_2000;
/// `pszSound` is a system-event alias in the registry.
pub const SND_ALIAS: u32 = 0x0001_0000;
/// `pszSound` is a file path.
pub const SND_FILENAME: u32 = 0x0002_0000;
/// `pszSound` is a `WAVE` resource identifier or name (includes `SND_MEMORY` bit).
pub const SND_RESOURCE: u32 = 0x0004_0004;
/// Trigger SoundSentry accessibility visual cue if active.
pub const SND_SENTRY: u32 = 0x0008_0000;
/// Play on the communications/ring stream.
pub const SND_RING: u32 = 0x0010_0000;
/// `pszSound` is a predefined numeric `SND_ALIAS_*` ID (includes `SND_ALIAS` bit).
pub const SND_ALIAS_ID: u32 = 0x0011_0000;
/// Assign playback to the Windows System Sounds audio session.
pub const SND_SYSTEM: u32 = 0x0020_0000;

/// Base value for `SND_ALIAS_ID` identifiers (`mmsystem.h`).
pub const SND_ALIAS_START: u32 = 0;

/// Packs two ASCII characters into a Win32 `sndAlias(ch0, ch1)` identifier.
pub const fn snd_alias_id(ch0: u8, ch1: u8) -> u32 {
    SND_ALIAS_START | (ch0 as u32) | ((ch1 as u32) << 8)
}

pub const SND_ALIAS_SYSTEMASTERISK: u32 = snd_alias_id(b'S', b'*');
pub const SND_ALIAS_SYSTEMQUESTION: u32 = snd_alias_id(b'S', b'?');
pub const SND_ALIAS_SYSTEMHAND: u32 = snd_alias_id(b'S', b'H');
pub const SND_ALIAS_SYSTEMEXIT: u32 = snd_alias_id(b'S', b'E');
pub const SND_ALIAS_SYSTEMSTART: u32 = snd_alias_id(b'S', b'S');
pub const SND_ALIAS_SYSTEMWELCOME: u32 = snd_alias_id(b'S', b'W');
pub const SND_ALIAS_SYSTEMEXCLAMATION: u32 = snd_alias_id(b'S', b'!');
pub const SND_ALIAS_SYSTEMDEFAULT: u32 = snd_alias_id(b'S', b'D');

// ============================================================================
// Win32 MessageBeep Constants (winuser.h)
// ============================================================================

/// Standard system default beep (`SystemDefault`).
pub const MB_OK: u32 = 0x0000_0000;
/// Critical stop / error icon beep (`SystemHand`).
pub const MB_ICONHAND: u32 = 0x0000_0010;
pub const MB_ICONSTOP: u32 = MB_ICONHAND;
pub const MB_ICONERROR: u32 = MB_ICONHAND;
/// Question icon beep (`SystemQuestion`).
pub const MB_ICONQUESTION: u32 = 0x0000_0020;
/// Exclamation / warning icon beep (`SystemExclamation`).
pub const MB_ICONEXCLAMATION: u32 = 0x0000_0030;
pub const MB_ICONWARNING: u32 = MB_ICONEXCLAMATION;
/// Asterisk / information icon beep (`SystemAsterisk`).
pub const MB_ICONASTERISK: u32 = 0x0000_0040;
pub const MB_ICONINFORMATION: u32 = MB_ICONASTERISK;
/// Mask for the icon bits of `MessageBeep(uType)`.
pub const MB_ICONMASK: u32 = 0x0000_00F0;
/// Simple 800 Hz speaker beep (`0xFFFFFFFF`).
pub const MB_SIMPLE_BEEP: u32 = 0xFFFF_FFFF;

/// `SystemParametersInfo` action: query whether system beeps are enabled.
pub const SPI_GETBEEP: u32 = 0x0001;
/// `SystemParametersInfo` action: enable or disable system beeps.
pub const SPI_SETBEEP: u32 = 0x0002;

// ============================================================================
// mmsys.cpl Sounds Tab Dialog Constants & PE Dialog Spec
// ============================================================================

pub const MMSYS_CPL_NAME: &str = "mmsys.cpl";
pub const DLG_MMSYS_SOUNDS: u32 = 1004;

pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const ID_APPLY_NOW: u32 = 0x3021;
pub const IDC_STATIC: u32 = 0xFFFF;

pub const IDC_SOUND_SCHEME_COMBO: u32 = 1001;
pub const IDC_SAVE_SCHEME_BTN: u32 = 1002;
pub const IDC_DELETE_SCHEME_BTN: u32 = 1003;
pub const IDC_PROGRAM_EVENTS_TREE: u32 = 1005;
pub const IDC_SOUNDS_COMBO: u32 = 1006;
pub const IDC_TEST_SOUND_BTN: u32 = 1007;
pub const IDC_BROWSE_SOUND_BTN: u32 = 1008;
pub const IDC_PLAY_STARTUP_CHECK: u32 = 1009;

const WS_CHILD_VISIBLE: u32 = 0x5000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const BS_PUSHBUTTON: u32 = 0x0000;
const BS_AUTOCHECKBOX: u32 = 0x0003;

/// Authentic `mmsys.cpl` "Sounds" property sheet tab control layout.
pub const MMSYS_SOUNDS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "A sound scheme is a set of sounds applied to events in Windows and programs. You can select an existing scheme or save one you have modified.",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Sound &scheme:",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 38,
        cx: 60,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_SOUND_SCHEME_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 7,
        y: 49,
        cx: 138,
        cy: 96,
    },
    RecompControlSpec {
        id: IDC_SAVE_SCHEME_BTN,
        class_name: "BUTTON",
        text: "Save &As...",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 150,
        y: 48,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DELETE_SCHEME_BTN,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 200,
        y: 48,
        cx: 45,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "To change sounds, click a program event in the following list and then select a sound to apply. You can save the changes as a new sound scheme.",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 238,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Program &events:",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 92,
        cx: 72,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_PROGRAM_EVENTS_TREE,
        class_name: "SysTreeView32",
        text: "",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL,
        ex_style: 0x0000_0200,
        x: 7,
        y: 103,
        cx: 238,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Sounds:",
        style: WS_CHILD_VISIBLE,
        ex_style: 0,
        x: 7,
        y: 188,
        cx: 40,
        cy: 9,
    },
    RecompControlSpec {
        id: IDC_SOUNDS_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 7,
        y: 199,
        cx: 138,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_TEST_SOUND_BTN,
        class_name: "BUTTON",
        text: "&Test",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 150,
        y: 198,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BROWSE_SOUND_BTN,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 197,
        y: 198,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PLAY_STARTUP_CHECK,
        class_name: "BUTTON",
        text: "Play Windows &Startup sound",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 218,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 92,
        y: 235,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 145,
        y: 235,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_APPLY_NOW,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 197,
        y: 235,
        cx: 48,
        cy: 14,
    },
];

/// `mmsys.cpl` "Sounds" property sheet tab dialog template.
pub const MMSYS_SOUNDS_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: DLG_MMSYS_SOUNDS,
    title: "Sounds",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 256,
    controls: MMSYS_SOUNDS_CONTROLS,
};

// ============================================================================
// Sound Scheme Profiles & Canonical System Sound Events
// ============================================================================

/// Windows sound scheme era profile, plus the built-in `'No Sounds'` profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SoundSchemeProfile {
    Win95,
    Win98,
    WinXp,
    WinVista,
    Win7,
    Win10,
    Win11,
    NoSounds,
}

impl SoundSchemeProfile {
    pub const ALL: &'static [SoundSchemeProfile] = &[
        Self::Win95,
        Self::Win98,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win10,
        Self::Win11,
        Self::NoSounds,
    ];

    /// Maps any `WindowsEra` to its corresponding built-in sound scheme profile.
    pub const fn from_era(era: WindowsEra) -> Self {
        match era {
            WindowsEra::Win31 | WindowsEra::Win95 | WindowsEra::WinNt4 => Self::Win95,
            WindowsEra::Win98 | WindowsEra::WinMe | WindowsEra::Win2000 => Self::Win98,
            WindowsEra::WinXp => Self::WinXp,
            WindowsEra::WinVista => Self::WinVista,
            WindowsEra::Win7 => Self::Win7,
            WindowsEra::Win81 | WindowsEra::Win10 => Self::Win10,
            WindowsEra::Win11 => Self::Win11,
        }
    }

    /// Registry key under `HKCU\AppEvents\Schemes\Names\<key>`.
    pub const fn scheme_key(self) -> &'static str {
        match self {
            Self::Win95 => "Windows95",
            Self::Win98 => "Windows98",
            Self::WinXp => "WindowsXP",
            Self::WinVista => "WindowsVista",
            Self::Win7 => "Windows7",
            Self::Win10 => "Windows10",
            Self::Win11 => "Windows11",
            Self::NoSounds => ".None",
        }
    }

    /// Human-readable display name shown in `mmsys.cpl`.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win95 => "Windows 95 Default",
            Self::Win98 => "Windows 98 Default",
            Self::WinXp => "Windows XP Default",
            Self::WinVista => "Windows Vista Default",
            Self::Win7 => "Windows 7 Default",
            Self::Win10 => "Windows 10 Default",
            Self::Win11 => "Windows 11 Default",
            Self::NoSounds => "No Sounds",
        }
    }

    /// Returns true if this profile silences all scheme events.
    pub const fn is_silent(self) -> bool {
        matches!(self, Self::NoSounds)
    }

    /// Maps this profile to its edition key in `public/sounds/windows-real/manifest.json`.
    pub const fn manifest_edition(self) -> Option<&'static str> {
        match self {
            Self::Win95 => Some("win95"),
            Self::Win98 => Some("win98"),
            Self::WinXp => Some("winxp"),
            Self::WinVista | Self::Win7 => Some("win7"),
            Self::Win10 => Some("win10"),
            Self::Win11 => Some("win11"),
            Self::NoSounds => None,
        }
    }

    /// Parses a scheme key or display name (case-insensitive).
    pub fn from_scheme_key(key: &str) -> Option<Self> {
        let norm = key.trim().to_ascii_lowercase();
        match norm.as_str() {
            "windows95" | "win95" | "windows 95 default" | "95" => Some(Self::Win95),
            "windows98" | "win98" | "windows 98 default" | "98" => Some(Self::Win98),
            "windowsxp" | "winxp" | "windows xp default" | "xp" => Some(Self::WinXp),
            "windowsvista" | "winvista" | "windows vista default" | "vista" => Some(Self::WinVista),
            "windows7" | "win7" | "windows 7 default" | "7" => Some(Self::Win7),
            "windows10" | "win10" | "windows 10 default" | "10" => Some(Self::Win10),
            "windows11" | "win11" | "windows 11 default" | "11" => Some(Self::Win11),
            ".none" | "none" | "no sounds" | "nosounds" => Some(Self::NoSounds),
            _ => None,
        }
    }
}

impl From<WindowsEra> for SoundSchemeProfile {
    fn from(era: WindowsEra) -> Self {
        Self::from_era(era)
    }
}

/// Maps any `WindowsEra` to its exact edition key in
/// `public/sounds/windows-real/manifest.json`.
pub const fn era_manifest_edition(era: WindowsEra) -> &'static str {
    match era {
        WindowsEra::Win31 => "win31",
        WindowsEra::Win95 => "win95",
        WindowsEra::WinNt4 => "winnt4",
        WindowsEra::Win98 => "win98",
        WindowsEra::WinMe => "winme",
        WindowsEra::Win2000 => "win2k",
        WindowsEra::WinXp => "winxp",
        WindowsEra::WinVista | WindowsEra::Win7 => "win7",
        WindowsEra::Win81 => "win81",
        WindowsEra::Win10 => "win10",
        WindowsEra::Win11 => "win11",
    }
}

/// All 19 canonical Windows system sound event aliases under
/// `HKCU\AppEvents\Schemes\Apps\.Default\<Event>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SystemSoundEvent {
    SystemDefault,
    SystemAsterisk,
    SystemExclamation,
    SystemHand,
    SystemQuestion,
    SystemStart,
    SystemExit,
    WindowsLogon,
    WindowsLogoff,
    Minimize,
    Maximize,
    MenuPopup,
    MenuCommand,
    SystemNotification,
    DeviceConnect,
    DeviceDisconnect,
    EmptyRecycleBin,
    Open,
    Close,
}

impl SystemSoundEvent {
    pub const ALL: &'static [SystemSoundEvent] = &[
        Self::SystemDefault,
        Self::SystemAsterisk,
        Self::SystemExclamation,
        Self::SystemHand,
        Self::SystemQuestion,
        Self::SystemStart,
        Self::SystemExit,
        Self::WindowsLogon,
        Self::WindowsLogoff,
        Self::Minimize,
        Self::Maximize,
        Self::MenuPopup,
        Self::MenuCommand,
        Self::SystemNotification,
        Self::DeviceConnect,
        Self::DeviceDisconnect,
        Self::EmptyRecycleBin,
        Self::Open,
        Self::Close,
    ];

    /// Canonical registry key name under `Apps\.Default\<Event>`.
    pub const fn alias_name(self) -> &'static str {
        match self {
            Self::SystemDefault => "SystemDefault",
            Self::SystemAsterisk => "SystemAsterisk",
            Self::SystemExclamation => "SystemExclamation",
            Self::SystemHand => "SystemHand",
            Self::SystemQuestion => "SystemQuestion",
            Self::SystemStart => "SystemStart",
            Self::SystemExit => "SystemExit",
            Self::WindowsLogon => "WindowsLogon",
            Self::WindowsLogoff => "WindowsLogoff",
            Self::Minimize => "Minimize",
            Self::Maximize => "Maximize",
            Self::MenuPopup => "MenuPopup",
            Self::MenuCommand => "MenuCommand",
            Self::SystemNotification => "SystemNotification",
            Self::DeviceConnect => "DeviceConnect",
            Self::DeviceDisconnect => "DeviceDisconnect",
            Self::EmptyRecycleBin => "EmptyRecycleBin",
            Self::Open => "Open",
            Self::Close => "Close",
        }
    }

    /// Display label stored under `HKCU\AppEvents\EventLabels\<Event>`.
    pub const fn display_label(self) -> &'static str {
        match self {
            Self::SystemDefault => "Default Beep",
            Self::SystemAsterisk => "Asterisk",
            Self::SystemExclamation => "Exclamation",
            Self::SystemHand => "Critical Stop",
            Self::SystemQuestion => "Question",
            Self::SystemStart => "Start Windows",
            Self::SystemExit => "Exit Windows",
            Self::WindowsLogon => "Windows Logon",
            Self::WindowsLogoff => "Windows Logoff",
            Self::Minimize => "Minimize",
            Self::Maximize => "Maximize",
            Self::MenuPopup => "Menu Popup",
            Self::MenuCommand => "Menu Command",
            Self::SystemNotification => "System Notification",
            Self::DeviceConnect => "Device Connect",
            Self::DeviceDisconnect => "Device Disconnect",
            Self::EmptyRecycleBin => "Empty Recycle Bin",
            Self::Open => "Open Program",
            Self::Close => "Close Program",
        }
    }

    /// Resolves a canonical alias string (case-insensitive).
    pub fn from_alias(alias: &str) -> Option<Self> {
        match alias.trim().to_ascii_lowercase().as_str() {
            "systemdefault" | ".default" | "default" => Some(Self::SystemDefault),
            "systemasterisk" | "asterisk" => Some(Self::SystemAsterisk),
            "systemexclamation" | "exclamation" => Some(Self::SystemExclamation),
            "systemhand" | "criticalstop" | "hand" => Some(Self::SystemHand),
            "systemquestion" | "question" => Some(Self::SystemQuestion),
            "systemstart" | "startwindows" => Some(Self::SystemStart),
            "systemexit" | "exitwindows" => Some(Self::SystemExit),
            "windowslogon" | "systemwelcome" | "logon" => Some(Self::WindowsLogon),
            "windowslogoff" | "logoff" => Some(Self::WindowsLogoff),
            "minimize" => Some(Self::Minimize),
            "maximize" => Some(Self::Maximize),
            "menupopup" => Some(Self::MenuPopup),
            "menucommand" => Some(Self::MenuCommand),
            "systemnotification" | "notification" => Some(Self::SystemNotification),
            "deviceconnect" | "hardwareinsert" => Some(Self::DeviceConnect),
            "devicedisconnect" | "hardwareremove" => Some(Self::DeviceDisconnect),
            "emptyrecyclebin" => Some(Self::EmptyRecycleBin),
            "open" => Some(Self::Open),
            "close" => Some(Self::Close),
            _ => None,
        }
    }

    /// Resolves a Win32 `SND_ALIAS_*` numeric identifier.
    pub const fn from_alias_id(id: u32) -> Option<Self> {
        match id {
            SND_ALIAS_SYSTEMDEFAULT => Some(Self::SystemDefault),
            SND_ALIAS_SYSTEMASTERISK => Some(Self::SystemAsterisk),
            SND_ALIAS_SYSTEMEXCLAMATION => Some(Self::SystemExclamation),
            SND_ALIAS_SYSTEMHAND => Some(Self::SystemHand),
            SND_ALIAS_SYSTEMQUESTION => Some(Self::SystemQuestion),
            SND_ALIAS_SYSTEMSTART => Some(Self::SystemStart),
            SND_ALIAS_SYSTEMEXIT => Some(Self::SystemExit),
            SND_ALIAS_SYSTEMWELCOME => Some(Self::WindowsLogon),
            _ => None,
        }
    }

    /// Returns the numeric `SND_ALIAS_*` identifier if this event has one.
    pub const fn alias_id(self) -> Option<u32> {
        match self {
            Self::SystemDefault => Some(SND_ALIAS_SYSTEMDEFAULT),
            Self::SystemAsterisk => Some(SND_ALIAS_SYSTEMASTERISK),
            Self::SystemExclamation => Some(SND_ALIAS_SYSTEMEXCLAMATION),
            Self::SystemHand => Some(SND_ALIAS_SYSTEMHAND),
            Self::SystemQuestion => Some(SND_ALIAS_SYSTEMQUESTION),
            Self::SystemStart => Some(SND_ALIAS_SYSTEMSTART),
            Self::SystemExit => Some(SND_ALIAS_SYSTEMEXIT),
            Self::WindowsLogon => Some(SND_ALIAS_SYSTEMWELCOME),
            _ => None,
        }
    }

    /// Resolves a `MessageBeep(uType)` icon constant to its canonical event.
    /// Note: `MB_SIMPLE_BEEP` (`0xFFFFFFFF`) is handled separately as an 800 Hz tone.
    pub const fn from_message_beep(u_type: u32) -> Option<Self> {
        if u_type == MB_SIMPLE_BEEP {
            return None;
        }
        match u_type & MB_ICONMASK {
            MB_OK => Some(Self::SystemDefault),
            MB_ICONHAND => Some(Self::SystemHand),
            MB_ICONQUESTION => Some(Self::SystemQuestion),
            MB_ICONEXCLAMATION => Some(Self::SystemExclamation),
            MB_ICONASTERISK => Some(Self::SystemAsterisk),
            _ => Some(Self::SystemDefault),
        }
    }

    /// Returns the event key used in `public/sounds/windows-real/manifest.json`.
    pub const fn manifest_event_key(self) -> Option<&'static str> {
        match self {
            Self::SystemDefault => Some("default"),
            Self::SystemAsterisk => Some("asterisk"),
            Self::SystemExclamation => Some("exclamation"),
            Self::SystemHand => Some("critical"),
            Self::SystemQuestion => Some("exclamation"),
            Self::SystemStart => Some("startup"),
            Self::SystemExit => Some("shutdown"),
            Self::WindowsLogon => Some("logon"),
            Self::WindowsLogoff => Some("logoff"),
            Self::Minimize => Some("minimize"),
            Self::Maximize => Some("maximize"),
            Self::MenuPopup => Some("menuPopup"),
            Self::MenuCommand => Some("menuPopup"),
            Self::SystemNotification => Some("notify"),
            Self::DeviceConnect => Some("deviceConnect"),
            Self::DeviceDisconnect => Some("deviceDisconnect"),
            Self::EmptyRecycleBin => Some("recycle"),
            Self::Open => Some("navClick"),
            Self::Close => None,
        }
    }

    /// Looks up the `/sounds/windows-real/...` URL for `(profile, self)` in
    /// the embedded manifest. Returns `None` when silent or unmapped.
    pub fn manifest_wav_url(self, profile: SoundSchemeProfile) -> Option<&'static str> {
        WindowsSoundManifest::embedded().url_for_profile_event(profile, self)
    }

    /// Looks up the `/sounds/windows-real/...` URL for `(era, self)` in
    /// the embedded manifest. Returns `None` when unmapped.
    pub fn manifest_wav_url_for_era(self, era: WindowsEra) -> Option<&'static str> {
        WindowsSoundManifest::embedded().url_for_era_event(era, self)
    }

    /// Authentic Windows `%SystemRoot%\Media\<file>.wav` path for each era profile,
    /// aligned with `public/sounds/windows-real/manifest.json`.
    /// Returns `""` for `SoundSchemeProfile::NoSounds` and for events unassigned in that era.
    pub const fn default_media_path(self, profile: SoundSchemeProfile) -> &'static str {
        match profile {
            SoundSchemeProfile::NoSounds => "",
            SoundSchemeProfile::Win95 => match self {
                Self::SystemDefault => r"C:\Windows\Media\ding.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\chord.wav",
                Self::SystemExclamation => r"C:\Windows\Media\chord.wav",
                Self::SystemHand => r"C:\Windows\Media\chord.wav",
                Self::SystemQuestion => r"C:\Windows\Media\chord.wav",
                Self::SystemStart => r"C:\Windows\Media\The Microsoft Sound.wav",
                Self::SystemExit => r"C:\Windows\Media\chimes.wav",
                Self::WindowsLogon => r"C:\Windows\Media\The Microsoft Sound.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\chimes.wav",
                Self::SystemNotification => r"C:\Windows\Media\tada.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\recycle.wav",
                Self::Minimize
                | Self::Maximize
                | Self::MenuPopup
                | Self::MenuCommand
                | Self::DeviceConnect
                | Self::DeviceDisconnect
                | Self::Open
                | Self::Close => "",
            },
            SoundSchemeProfile::Win98 => match self {
                Self::SystemDefault => r"C:\Windows\Media\ding.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\chord.wav",
                Self::SystemExclamation => r"C:\Windows\Media\chord.wav",
                Self::SystemHand => r"C:\Windows\Media\chord.wav",
                Self::SystemQuestion => r"C:\Windows\Media\chord.wav",
                Self::SystemStart => r"C:\Windows\Media\The Microsoft Sound.wav",
                Self::SystemExit => r"C:\Windows\Media\logoff.wav",
                Self::WindowsLogon => r"C:\Windows\Media\The Microsoft Sound.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\logoff.wav",
                Self::MenuPopup => r"C:\Windows\Media\start.wav",
                Self::MenuCommand => r"C:\Windows\Media\start.wav",
                Self::SystemNotification => r"C:\Windows\Media\notify.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\recycle.wav",
                Self::Open => r"C:\Windows\Media\start.wav",
                Self::Minimize
                | Self::Maximize
                | Self::DeviceConnect
                | Self::DeviceDisconnect
                | Self::Close => "",
            },
            SoundSchemeProfile::WinXp => match self {
                Self::SystemDefault => r"C:\Windows\Media\ding.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\chord.wav",
                Self::SystemExclamation => r"C:\Windows\Media\chord.wav",
                Self::SystemHand => r"C:\Windows\Media\chord.wav",
                Self::SystemQuestion => r"C:\Windows\Media\chord.wav",
                Self::SystemStart => r"C:\Windows\Media\Windows Logon Sound.wav",
                Self::SystemExit => r"C:\Windows\Media\Windows Logoff Sound.wav",
                Self::WindowsLogon => r"C:\Windows\Media\Windows Logon Sound.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\Windows Logoff Sound.wav",
                Self::MenuPopup => r"C:\Windows\Media\start.wav",
                Self::MenuCommand => r"C:\Windows\Media\start.wav",
                Self::SystemNotification => r"C:\Windows\Media\notify.wav",
                Self::DeviceConnect => r"C:\Windows\Media\ir_begin.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\ir_end.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\recycle.wav",
                Self::Open => r"C:\Windows\Media\start.wav",
                Self::Minimize => r"C:\Windows\Media\Windows XP Minimize.wav",
                Self::Maximize => r"C:\Windows\Media\Windows XP Restore.wav",
                Self::Close => "",
            },
            SoundSchemeProfile::WinVista | SoundSchemeProfile::Win7 => match self {
                Self::SystemDefault => r"C:\Windows\Media\Windows Default.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\Windows Error.wav",
                Self::SystemExclamation => r"C:\Windows\Media\Windows Exclamation.wav",
                Self::SystemHand => r"C:\Windows\Media\Windows Critical Stop.wav",
                Self::SystemQuestion => r"C:\Windows\Media\Windows Exclamation.wav",
                Self::SystemStart => r"C:\Windows\Media\Windows Startup.wav",
                Self::SystemExit => r"C:\Windows\Media\Windows Shutdown.wav",
                Self::WindowsLogon => r"C:\Windows\Media\Windows Logon Sound.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\Windows Logoff Sound.wav",
                Self::Minimize => r"C:\Windows\Media\Windows Minimize.wav",
                Self::Maximize => r"C:\Windows\Media\Windows Restore.wav",
                Self::MenuPopup => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::MenuCommand => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::SystemNotification => r"C:\Windows\Media\Windows Notify.wav",
                Self::DeviceConnect => r"C:\Windows\Media\Windows Hardware Insert.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\Windows Hardware Remove.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\Windows Recycle.wav",
                Self::Open => r"C:\Windows\Media\Windows Navigation Start.wav",
                Self::Close => "",
            },
            SoundSchemeProfile::Win10 | SoundSchemeProfile::Win11 => match self {
                Self::SystemDefault => r"C:\Windows\Media\Windows Background.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\Windows Background.wav",
                Self::SystemExclamation => r"C:\Windows\Media\Windows Background.wav",
                Self::SystemHand => r"C:\Windows\Media\Windows Foreground.wav",
                Self::SystemQuestion => r"C:\Windows\Media\Windows Background.wav",
                Self::SystemStart => r"C:\Windows\Media\Windows Startup.wav",
                Self::SystemExit => r"C:\Windows\Media\Windows Shutdown.wav",
                Self::WindowsLogon => r"C:\Windows\Media\Windows Logon.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\Windows Logoff Sound.wav",
                Self::Minimize => r"C:\Windows\Media\Windows Minimize.wav",
                Self::Maximize => r"C:\Windows\Media\Windows Restore.wav",
                Self::MenuPopup => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::MenuCommand => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::SystemNotification => r"C:\Windows\Media\Windows Notify System Generic.wav",
                Self::DeviceConnect => r"C:\Windows\Media\Windows Hardware Insert.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\Windows Hardware Remove.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\Windows Recycle.wav",
                Self::Open => r"C:\Windows\Media\Windows Navigation Start.wav",
                Self::Close => "",
            },
        }
    }

    /// Maps a well-known Windows media filename (case-insensitive basename) back
    /// to its canonical `SystemSoundEvent` for `SND_FILENAME` manifest lookup.
    pub fn from_media_filename(path: &str) -> Option<Self> {
        let base = path
            .rsplit(|c| c == '\\' || c == '/')
            .next()
            .unwrap_or(path)
            .trim()
            .to_ascii_lowercase();
        match base.as_str() {
            "ding.wav"
            | "default.wav"
            | "windows default.wav"
            | "windows xp ding.wav"
            | "windows ding.wav"
            | "windows background.wav"
            | "background.wav" => Some(Self::SystemDefault),
            "error.wav" | "windows xp error.wav" | "windows error.wav" => {
                Some(Self::SystemAsterisk)
            }
            "chord.wav"
            | "exclamation.wav"
            | "windows xp exclamation.wav"
            | "windows exclamation.wav"
            | "windows foreground.wav"
            | "foreground.wav" => Some(Self::SystemExclamation),
            "critical.wav"
            | "windows xp critical stop.wav"
            | "windows critical stop.wav"
            | "uac.wav"
            | "windows user account control.wav" => Some(Self::SystemHand),
            "the microsoft sound.wav"
            | "startup.wav"
            | "windows xp startup.wav"
            | "windows startup.wav" => Some(Self::SystemStart),
            "chimes.wav"
            | "shutdown.wav"
            | "windows xp shutdown.wav"
            | "windows shutdown.wav" => Some(Self::SystemExit),
            "logon.wav"
            | "windows nt logon sound.wav"
            | "windows xp logon sound.wav"
            | "windows logon sound.wav"
            | "windows logon.wav"
            | "unlock.wav"
            | "windows unlock.wav" => Some(Self::WindowsLogon),
            "tada.wav"
            | "logoff.wav"
            | "windows nt logoff sound.wav"
            | "windows xp logoff sound.wav"
            | "windows logoff sound.wav"
            | "windows logoff.wav" => Some(Self::WindowsLogoff),
            "minimize.wav" | "windows xp minimize.wav" | "windows minimize.wav" => {
                Some(Self::Minimize)
            }
            "restore.wav" | "windows xp restore.wav" | "windows restore.wav" => {
                Some(Self::Maximize)
            }
            "menu.wav"
            | "windows xp pop-up blocked.wav"
            | "windows pop-up blocked.wav"
            | "windows xp menu command.wav"
            | "windows menu command.wav" => Some(Self::MenuCommand),
            "notify.wav"
            | "balloon.wav"
            | "windows notify.wav"
            | "windows xp balloon.wav"
            | "windows balloon.wav"
            | "windows notify system generic.wav" => Some(Self::SystemNotification),
            "ir_begin.wav"
            | "hardware-insert.wav"
            | "windows xp hardware insert.wav"
            | "windows hardware insert.wav" => Some(Self::DeviceConnect),
            "ir_end.wav"
            | "hardware-remove.wav"
            | "windows xp hardware remove.wav"
            | "windows hardware remove.wav" => Some(Self::DeviceDisconnect),
            "recycle.wav" | "windows xp recycle.wav" | "windows recycle.wav" => {
                Some(Self::EmptyRecycleBin)
            }
            "start.wav"
            | "nav-click.wav"
            | "windows xp start.wav"
            | "windows navigation start.wav" => Some(Self::Open),
            "windows xp battery low.wav" => Some(Self::Close),
            _ => None,
        }
    }
}

// ============================================================================
// HKCU\AppEvents\Schemes Registry Catalog
// ============================================================================

/// Per-event registry values under `HKCU\AppEvents\Schemes\Apps\<App>\<Event>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppEventEntry {
    /// Value of `\.Current` (empty string means muted / silent).
    pub current: String,
    /// Value of `\.Default`.
    pub default_value: String,
    /// Per-scheme values keyed by scheme key (e.g. `"WindowsXP"`, `".None"`).
    pub per_scheme: BTreeMap<String, String>,
}

/// Result of resolving an alias against `SoundSchemeCatalog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedEventSound {
    pub app_key: String,
    pub event_key: String,
    pub canonical_event: Option<SystemSoundEvent>,
    /// Sound path from `\.Current`. Empty string means explicitly silent.
    pub sound_path: String,
}

/// Complete `HKCU\AppEvents\Schemes\...` sound scheme registry catalog.
#[derive(Debug, Clone)]
pub struct SoundSchemeCatalog {
    /// Active scheme key stored at `HKCU\AppEvents\Schemes` `(Default)`.
    pub active_scheme_key: String,
    /// Active era profile (used for procedural synthesis when playing scheme sounds).
    pub active_profile: SoundSchemeProfile,
    /// Controls `Play Windows Startup sound` (`mmsys.cpl` checkbox).
    pub play_windows_startup_sound: bool,
    /// `HKCU\AppEvents\Schemes\Names\<SchemeKey>` -> display name.
    pub scheme_names: BTreeMap<String, String>,
    /// `HKCU\AppEvents\EventLabels\<EventKey>` -> display label.
    pub event_labels: BTreeMap<String, String>,
    /// `HKCU\AppEvents\Schemes\Apps\<AppName>\<EventKey>` -> entry.
    pub apps: BTreeMap<String, BTreeMap<String, AppEventEntry>>,
}

impl Default for SoundSchemeCatalog {
    fn default() -> Self {
        Self::new(SoundSchemeProfile::WinXp)
    }
}

impl SoundSchemeCatalog {
    /// Creates a catalog populated with all 8 built-in profiles and all 19 canonical events,
    /// initialized to `initial_profile`.
    pub fn new(initial_profile: SoundSchemeProfile) -> Self {
        let mut scheme_names = BTreeMap::new();
        scheme_names.insert(".Default".to_string(), "Windows Default".to_string());
        for &prof in SoundSchemeProfile::ALL {
            scheme_names.insert(
                prof.scheme_key().to_string(),
                prof.display_name().to_string(),
            );
        }

        let mut event_labels = BTreeMap::new();
        let mut default_app_events = BTreeMap::new();

        for &ev in SystemSoundEvent::ALL {
            let key = ev.alias_name().to_string();
            event_labels.insert(key.clone(), ev.display_label().to_string());

            let mut per_scheme = BTreeMap::new();
            for &prof in SoundSchemeProfile::ALL {
                per_scheme.insert(
                    prof.scheme_key().to_string(),
                    ev.default_media_path(prof).to_string(),
                );
            }
            let current = ev.default_media_path(initial_profile).to_string();
            let default_value = ev.default_media_path(initial_profile).to_string();
            per_scheme.insert(".Default".to_string(), default_value.clone());

            default_app_events.insert(
                key,
                AppEventEntry {
                    current,
                    default_value,
                    per_scheme,
                },
            );
        }

        let mut apps = BTreeMap::new();
        apps.insert(".Default".to_string(), default_app_events);

        Self {
            active_scheme_key: initial_profile.scheme_key().to_string(),
            active_profile: initial_profile,
            play_windows_startup_sound: !initial_profile.is_silent(),
            scheme_names,
            event_labels,
            apps,
        }
    }

    /// Creates a catalog initialized for a `WindowsEra`.
    pub fn for_era(era: WindowsEra) -> Self {
        Self::new(SoundSchemeProfile::from_era(era))
    }

    /// Switches the active sound scheme to one of the built-in profiles,
    /// updating every `Apps\.Default\<Event>\.Current` value.
    pub fn apply_profile(&mut self, profile: SoundSchemeProfile) {
        self.active_profile = profile;
        self.active_scheme_key = profile.scheme_key().to_string();
        if let Some(default_events) = self.apps.get_mut(".Default") {
            for &ev in SystemSoundEvent::ALL {
                let path = ev.default_media_path(profile).to_string();
                if let Some(entry) = default_events.get_mut(ev.alias_name()) {
                    entry.current = path;
                }
            }
        }
    }

    /// Applies any registered scheme (built-in or custom saved) by scheme key.
    pub fn apply_scheme_key(&mut self, scheme_key: &str) -> bool {
        let matched_key = self
            .scheme_names
            .keys()
            .find(|k| k.eq_ignore_ascii_case(scheme_key))
            .cloned();
        let Some(key) = matched_key else {
            return false;
        };

        if let Some(prof) = SoundSchemeProfile::from_scheme_key(&key) {
            self.active_profile = prof;
        }
        self.active_scheme_key = key.clone();

        for events in self.apps.values_mut() {
            for entry in events.values_mut() {
                if let Some(val) = entry.per_scheme.get(&key) {
                    entry.current = val.clone();
                } else if key == ".None" {
                    entry.current.clear();
                }
            }
        }
        true
    }

    /// Saves the current `.Current` event assignments as a named custom scheme.
    pub fn save_current_as_scheme(&mut self, scheme_key: &str, display_name: &str) -> bool {
        let key = scheme_key.trim();
        let name = display_name.trim();
        if key.is_empty() || name.is_empty() || key.contains('\\') {
            return false;
        }
        self.scheme_names.insert(key.to_string(), name.to_string());
        for events in self.apps.values_mut() {
            for entry in events.values_mut() {
                entry.per_scheme.insert(key.to_string(), entry.current.clone());
            }
        }
        self.active_scheme_key = key.to_string();
        true
    }

    /// Deletes a custom sound scheme. Built-in schemes (`Windows*`, `.Default`, `.None`) cannot be deleted.
    pub fn delete_scheme(&mut self, scheme_key: &str) -> bool {
        if scheme_key.eq_ignore_ascii_case(".Default")
            || scheme_key.eq_ignore_ascii_case(".None")
            || SoundSchemeProfile::from_scheme_key(scheme_key).is_some()
        {
            return false;
        }
        let matched = self
            .scheme_names
            .keys()
            .find(|k| k.eq_ignore_ascii_case(scheme_key))
            .cloned();
        let Some(key) = matched else {
            return false;
        };
        self.scheme_names.remove(&key);
        for events in self.apps.values_mut() {
            for entry in events.values_mut() {
                entry.per_scheme.remove(&key);
            }
        }
        if self.active_scheme_key.eq_ignore_ascii_case(&key) {
            self.apply_profile(self.active_profile);
        }
        true
    }

    /// Registers or updates an application-specific sound event override under
    /// `HKCU\AppEvents\Schemes\Apps\<app_name>\<event_alias>\.Current`.
    pub fn set_app_event_sound(&mut self, app_name: &str, event_alias: &str, sound_path: &str) {
        let app_map = self.apps.entry(app_name.to_string()).or_default();
        let entry = app_map
            .entry(event_alias.to_string())
            .or_insert_with(|| AppEventEntry {
                current: String::new(),
                default_value: sound_path.to_string(),
                per_scheme: BTreeMap::new(),
            });
        entry.current = sound_path.to_string();
        entry
            .per_scheme
            .insert(self.active_scheme_key.clone(), sound_path.to_string());
    }

    /// Resolves an event alias from `Apps\<app_name>` (when `app_name` is `Some`)
    /// with fallback to `Apps\.Default`.
    pub fn resolve_event_sound(
        &self,
        app_name: Option<&str>,
        event_alias: &str,
    ) -> Option<ResolvedEventSound> {
        let canonical = SystemSoundEvent::from_alias(event_alias);

        if let Some(app) = app_name {
            if let Some(res) = self.lookup_app_event(app, event_alias, canonical) {
                return Some(res);
            }
        }
        self.lookup_app_event(".Default", event_alias, canonical)
    }

    fn lookup_app_event(
        &self,
        app_name: &str,
        event_alias: &str,
        canonical: Option<SystemSoundEvent>,
    ) -> Option<ResolvedEventSound> {
        let (actual_app, events) = self
            .apps
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(app_name))?;

        let target_key = canonical
            .map(SystemSoundEvent::alias_name)
            .unwrap_or(event_alias);

        let (actual_ev, entry) = events
            .iter()
            .find(|(k, _)| {
                k.eq_ignore_ascii_case(event_alias) || k.eq_ignore_ascii_case(target_key)
            })?;

        Some(ResolvedEventSound {
            app_key: actual_app.clone(),
            event_key: actual_ev.clone(),
            canonical_event: canonical.or_else(|| SystemSoundEvent::from_alias(actual_ev)),
            sound_path: entry.current.clone(),
        })
    }

    /// Reads a value from the `HKCU\AppEvents\...` registry hierarchy.
    pub fn get_registry_value(&self, path: &str) -> Option<&str> {
        let rel = normalize_app_events_path(path)?;
        let parts: Vec<&str> = rel.split('\\').filter(|s| !s.is_empty()).collect();
        match parts.as_slice() {
            ["Schemes"] => Some(self.active_scheme_key.as_str()),
            ["Schemes", "Names", scheme] => self
                .scheme_names
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(scheme))
                .map(|(_, v)| v.as_str()),
            ["EventLabels", event] => self
                .event_labels
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(event))
                .map(|(_, v)| v.as_str()),
            ["Schemes", "Apps", app, event, leaf] => {
                let (_, events) = self
                    .apps
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(app))?;
                let (_, entry) = events
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(event))?;
                if leaf.eq_ignore_ascii_case(".Current") {
                    Some(entry.current.as_str())
                } else if leaf.eq_ignore_ascii_case(".Default") {
                    Some(entry.default_value.as_str())
                } else {
                    entry
                        .per_scheme
                        .iter()
                        .find(|(k, _)| k.eq_ignore_ascii_case(leaf))
                        .map(|(_, v)| v.as_str())
                }
            }
            _ => None,
        }
    }

    /// Writes a value into the `HKCU\AppEvents\...` registry hierarchy.
    pub fn set_registry_value(&mut self, path: &str, value: &str) -> bool {
        let Some(rel) = normalize_app_events_path(path) else {
            return false;
        };
        let parts: Vec<&str> = rel.split('\\').filter(|s| !s.is_empty()).collect();
        match parts.as_slice() {
            ["Schemes"] => {
                if !self.apply_scheme_key(value) {
                    self.active_scheme_key = value.to_string();
                }
                true
            }
            ["Schemes", "Names", scheme] => {
                self.scheme_names
                    .insert((*scheme).to_string(), value.to_string());
                true
            }
            ["EventLabels", event] => {
                self.event_labels
                    .insert((*event).to_string(), value.to_string());
                true
            }
            ["Schemes", "Apps", app, event, leaf] => {
                let app_key = self
                    .apps
                    .keys()
                    .find(|k| k.eq_ignore_ascii_case(app))
                    .cloned()
                    .unwrap_or_else(|| (*app).to_string());
                let events = self.apps.entry(app_key).or_default();
                let ev_key = events
                    .keys()
                    .find(|k| k.eq_ignore_ascii_case(event))
                    .cloned()
                    .unwrap_or_else(|| (*event).to_string());
                let entry = events.entry(ev_key).or_insert_with(|| AppEventEntry {
                    current: String::new(),
                    default_value: String::new(),
                    per_scheme: BTreeMap::new(),
                });
                if leaf.eq_ignore_ascii_case(".Current") {
                    entry.current = value.to_string();
                } else if leaf.eq_ignore_ascii_case(".Default") {
                    entry.default_value = value.to_string();
                } else {
                    entry
                        .per_scheme
                        .insert((*leaf).to_string(), value.to_string());
                }
                true
            }
            _ => false,
        }
    }

    /// Exports the entire `HKCU\AppEvents\...` catalog as a sorted key-value map.
    pub fn export_registry_entries(&self) -> BTreeMap<String, String> {
        let mut out = BTreeMap::new();
        out.insert(
            r"HKCU\AppEvents\Schemes".to_string(),
            self.active_scheme_key.clone(),
        );
        for (scheme, name) in &self.scheme_names {
            out.insert(format!(r"HKCU\AppEvents\Schemes\Names\{scheme}"), name.clone());
        }
        for (ev, label) in &self.event_labels {
            out.insert(format!(r"HKCU\AppEvents\EventLabels\{ev}"), label.clone());
        }
        for (app, events) in &self.apps {
            for (ev, entry) in events {
                out.insert(
                    format!(r"HKCU\AppEvents\Schemes\Apps\{app}\{ev}\.Current"),
                    entry.current.clone(),
                );
                out.insert(
                    format!(r"HKCU\AppEvents\Schemes\Apps\{app}\{ev}\.Default"),
                    entry.default_value.clone(),
                );
                for (scheme, path) in &entry.per_scheme {
                    if scheme != ".Default" {
                        out.insert(
                            format!(r"HKCU\AppEvents\Schemes\Apps\{app}\{ev}\{scheme}"),
                            path.clone(),
                        );
                    }
                }
            }
        }
        out
    }
}

fn normalize_app_events_path(path: &str) -> Option<&str> {
    let trimmed = path.trim().trim_matches('\\');
    for prefix in [
        r"HKCU\AppEvents\",
        r"HKEY_CURRENT_USER\AppEvents\",
        r"hkcu\appevents\",
        r"hkey_current_user\appevents\",
    ] {
        if trimmed.len() >= prefix.len()
            && trimmed[..prefix.len()].eq_ignore_ascii_case(prefix)
        {
            return Some(&trimmed[prefix.len()..]);
        }
    }
    None
}

// ============================================================================
// Manifest-Backed Real Windows .WAV Sound Catalog & MS-ADPCM Decoder
// ============================================================================

const TAU: f32 = core::f32::consts::TAU;

/// Base URL prefix used by `public/sounds/windows-real/manifest.json`.
pub const WINDOWS_REAL_SOUNDS_BASE_URL: &str = "/sounds/windows-real";

/// Embedded copy of `public/sounds/windows-real/manifest.json`.
pub const WINDOWS_REAL_SOUNDS_MANIFEST_JSON: &str =
    include_str!("../../../../../../public/sounds/windows-real/manifest.json");

/// Metadata for a single extracted Microsoft `.wav` file from
/// `public/sounds/windows-real/manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestFileMetadata {
    /// Relative path under `public/sounds/windows-real/`, e.g. `"win7/ding.wav"`.
    pub rel_path: String,
    /// Root-relative asset URL, e.g. `"/sounds/windows-real/win7/ding.wav"`.
    pub url: String,
    /// Edition directory the file was extracted from (e.g. `"win7"`).
    pub source_edition: String,
    /// Authentic Windows installation path or PE resource path inside the guest OS.
    pub source_path: String,
    /// Original byte length in the Windows installation image.
    pub raw_bytes: u64,
    /// Byte length of the extracted `.wav` file in `public/sounds/windows-real/`.
    pub bytes: u64,
    /// Whether the extracted file was downsampled for web distribution.
    pub downsampled: bool,
    /// Lowercase hex SHA-256 digest of the extracted `.wav` file.
    pub sha256: String,
}

/// Parsed representation of `public/sounds/windows-real/manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsSoundManifest {
    pub schema_version: u32,
    pub total_files: usize,
    pub total_bytes: u64,
    pub files_by_directory: BTreeMap<String, usize>,
    /// `edition -> (event_key -> "/sounds/windows-real/<dir>/<file>.wav")`.
    pub editions: BTreeMap<String, BTreeMap<String, String>>,
    /// `rel_path` (e.g. `"win7/ding.wav"`) -> metadata.
    pub files: BTreeMap<String, ManifestFileMetadata>,
}

static EMBEDDED_MANIFEST: OnceLock<WindowsSoundManifest> = OnceLock::new();

impl WindowsSoundManifest {
    /// Returns the embedded manifest parsed from `public/sounds/windows-real/manifest.json`.
    pub fn embedded() -> &'static Self {
        EMBEDDED_MANIFEST.get_or_init(|| {
            Self::from_json(WINDOWS_REAL_SOUNDS_MANIFEST_JSON)
                .expect("embedded public/sounds/windows-real/manifest.json must be valid")
        })
    }

    /// Parses a `public/sounds/windows-real/manifest.json` document.
    pub fn from_json(json: &str) -> Result<Self, String> {
        let mut p = JsonParser::new(json);
        let root = p.parse_value()?;
        p.skip_ws();
        if !p.is_eof() {
            return Err("trailing characters after JSON root".to_string());
        }
        let JsonValue::Object(root_map) = root else {
            return Err("manifest root must be a JSON object".to_string());
        };

        let schema_version = root_map
            .get("schemaVersion")
            .and_then(JsonValue::as_u64)
            .ok_or_else(|| "missing schemaVersion".to_string())? as u32;
        let total_files = root_map
            .get("totalFiles")
            .and_then(JsonValue::as_u64)
            .ok_or_else(|| "missing totalFiles".to_string())? as usize;
        let total_bytes = root_map
            .get("totalBytes")
            .and_then(JsonValue::as_u64)
            .ok_or_else(|| "missing totalBytes".to_string())?;

        let mut files_by_directory = BTreeMap::new();
        if let Some(JsonValue::Object(dir_map)) = root_map.get("filesByDirectory") {
            for (dir, count) in dir_map {
                let n = count
                    .as_u64()
                    .ok_or_else(|| format!("invalid filesByDirectory count for {dir}"))?;
                files_by_directory.insert(dir.clone(), n as usize);
            }
        }

        let mut editions = BTreeMap::new();
        let Some(JsonValue::Object(ed_map)) = root_map.get("editions") else {
            return Err("missing editions object".to_string());
        };
        for (edition, ev_val) in ed_map {
            let JsonValue::Object(ev_obj) = ev_val else {
                return Err(format!("edition {edition} must be an object"));
            };
            let mut ev_map = BTreeMap::new();
            for (ev_key, url_val) in ev_obj {
                let Some(url) = url_val.as_str() else {
                    return Err(format!("edition {edition} event {ev_key} must be a string"));
                };
                ev_map.insert(ev_key.clone(), url.to_string());
            }
            editions.insert(edition.clone(), ev_map);
        }

        let mut files = BTreeMap::new();
        let Some(JsonValue::Object(files_map)) = root_map.get("files") else {
            return Err("missing files object".to_string());
        };
        for (rel_path, meta_val) in files_map {
            let JsonValue::Object(meta_obj) = meta_val else {
                return Err(format!("file entry {rel_path} must be an object"));
            };
            let source_edition = meta_obj
                .get("sourceEdition")
                .and_then(JsonValue::as_str)
                .ok_or_else(|| format!("missing sourceEdition for {rel_path}"))?
                .to_string();
            let source_path = meta_obj
                .get("sourcePath")
                .and_then(JsonValue::as_str)
                .ok_or_else(|| format!("missing sourcePath for {rel_path}"))?
                .to_string();
            let raw_bytes = meta_obj
                .get("rawBytes")
                .and_then(JsonValue::as_u64)
                .ok_or_else(|| format!("missing rawBytes for {rel_path}"))?;
            let bytes = meta_obj
                .get("bytes")
                .and_then(JsonValue::as_u64)
                .ok_or_else(|| format!("missing bytes for {rel_path}"))?;
            let downsampled = meta_obj
                .get("downsampled")
                .and_then(JsonValue::as_bool)
                .ok_or_else(|| format!("missing downsampled for {rel_path}"))?;
            let sha256 = meta_obj
                .get("sha256")
                .and_then(JsonValue::as_str)
                .ok_or_else(|| format!("missing sha256 for {rel_path}"))?
                .to_string();
            let url = format!("{WINDOWS_REAL_SOUNDS_BASE_URL}/{rel_path}");
            files.insert(
                rel_path.clone(),
                ManifestFileMetadata {
                    rel_path: rel_path.clone(),
                    url,
                    source_edition,
                    source_path,
                    raw_bytes,
                    bytes,
                    downsampled,
                    sha256,
                },
            );
        }

        Ok(Self {
            schema_version,
            total_files,
            total_bytes,
            files_by_directory,
            editions,
            files,
        })
    }

    /// Strips `/sounds/windows-real/` (if present) and normalizes slashes to `/`.
    pub fn normalize_rel_path(path_or_url: &str) -> String {
        let trimmed = path_or_url.trim().replace('\\', "/");
        if let Some(rest) = trimmed.strip_prefix("/sounds/windows-real/") {
            rest.to_string()
        } else if let Some(rest) = trimmed.strip_prefix("sounds/windows-real/") {
            rest.to_string()
        } else {
            trimmed.trim_start_matches('/').to_string()
        }
    }

    /// Looks up the `/sounds/windows-real/...` URL for an edition and manifest event key.
    pub fn url_for_edition_event(&self, edition: &str, event_key: &str) -> Option<&str> {
        let ev_map = self.editions.get(edition)?;
        if let Some(url) = ev_map.get(event_key) {
            return Some(url.as_str());
        }
        ev_map
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(event_key))
            .map(|(_, v)| v.as_str())
    }

    /// Looks up the relative `.wav` path (e.g. `"win7/ding.wav"`) for `(edition, event_key)`.
    pub fn rel_path_for_edition_event(&self, edition: &str, event_key: &str) -> Option<&str> {
        let url = self.url_for_edition_event(edition, event_key)?;
        url.strip_prefix("/sounds/windows-real/").or(Some(url))
    }

    /// Looks up the `/sounds/windows-real/...` URL for `(profile, event)`.
    pub fn url_for_profile_event(
        &self,
        profile: SoundSchemeProfile,
        event: SystemSoundEvent,
    ) -> Option<&str> {
        let edition = profile.manifest_edition()?;
        let event_key = event.manifest_event_key()?;
        self.url_for_edition_event(edition, event_key)
    }

    /// Looks up the relative `.wav` path for `(profile, event)`.
    pub fn rel_path_for_profile_event(
        &self,
        profile: SoundSchemeProfile,
        event: SystemSoundEvent,
    ) -> Option<&str> {
        let url = self.url_for_profile_event(profile, event)?;
        url.strip_prefix("/sounds/windows-real/").or(Some(url))
    }

    /// Looks up the `/sounds/windows-real/...` URL for `(era, event)`.
    pub fn url_for_era_event(&self, era: WindowsEra, event: SystemSoundEvent) -> Option<&str> {
        let edition = era_manifest_edition(era);
        let event_key = event.manifest_event_key()?;
        self.url_for_edition_event(edition, event_key)
    }

    /// Looks up metadata for a manifest relative path or `/sounds/windows-real/...` URL.
    pub fn file_metadata(&self, rel_or_url: &str) -> Option<&ManifestFileMetadata> {
        let norm = Self::normalize_rel_path(rel_or_url);
        self.files.get(&norm)
    }

    /// Matches a Windows path or filename against manifest `sourcePath` entries,
    /// preferring files referenced by `preferred_edition` when provided.
    pub fn lookup_by_source_filename(
        &self,
        preferred_edition: Option<&str>,
        path_or_name: &str,
    ) -> Option<&ManifestFileMetadata> {
        let norm = Self::normalize_rel_path(path_or_name);
        if let Some(meta) = self.files.get(&norm) {
            return Some(meta);
        }

        let target_base = path_or_name
            .rsplit(|c| c == '\\' || c == '/')
            .next()
            .unwrap_or(path_or_name)
            .trim()
            .to_ascii_lowercase();
        if target_base.is_empty() {
            return None;
        }

        if let Some(edition) = preferred_edition {
            if let Some(ev_map) = self.editions.get(edition) {
                for url in ev_map.values() {
                    let rel = Self::normalize_rel_path(url);
                    if let Some(meta) = self.files.get(&rel) {
                        let src_base = meta
                            .source_path
                            .rsplit(|c| c == '\\' || c == '/')
                            .next()
                            .unwrap_or(&meta.source_path)
                            .to_ascii_lowercase();
                        let rel_base = meta
                            .rel_path
                            .rsplit('/')
                            .next()
                            .unwrap_or(&meta.rel_path)
                            .to_ascii_lowercase();
                        if src_base == target_base || rel_base == target_base {
                            return Some(meta);
                        }
                    }
                }
            }
        }

        self.files.values().find(|meta| {
            let src_base = meta
                .source_path
                .rsplit(|c| c == '\\' || c == '/')
                .next()
                .unwrap_or(&meta.source_path)
                .to_ascii_lowercase();
            let rel_base = meta
                .rel_path
                .rsplit('/')
                .next()
                .unwrap_or(&meta.rel_path)
                .to_ascii_lowercase();
            src_base == target_base || rel_base == target_base
        })
    }
}

#[derive(Debug, Clone)]
enum JsonValue {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array,
    Object(BTreeMap<String, JsonValue>),
}

impl JsonValue {
    fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_u64(&self) -> Option<u64> {
        match self {
            Self::Number(n) if *n >= 0.0 && n.is_finite() => Some(*n as u64),
            _ => None,
        }
    }

    fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(b) => Some(*b),
            _ => None,
        }
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.bytes.len()
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn parse_value(&mut self) -> Result<JsonValue, String> {
        self.skip_ws();
        let Some(b) = self.peek() else {
            return Err("unexpected end of JSON".to_string());
        };
        match b {
            b'{' => self.parse_object(),
            b'[' => self.parse_array(),
            b'"' => self.parse_string().map(JsonValue::String),
            b't' => self.expect_literal(b"true", JsonValue::Bool(true)),
            b'f' => self.expect_literal(b"false", JsonValue::Bool(false)),
            b'n' => self.expect_literal(b"null", JsonValue::Null),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(format!("unexpected JSON byte 0x{b:02X} at {}", self.pos)),
        }
    }

    fn expect_literal(&mut self, lit: &[u8], val: JsonValue) -> Result<JsonValue, String> {
        if self.bytes.get(self.pos..self.pos + lit.len()) == Some(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(format!("invalid JSON literal at {}", self.pos))
        }
    }

    fn parse_object(&mut self) -> Result<JsonValue, String> {
        self.pos += 1; // '{'
        let mut map = BTreeMap::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(map));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(format!("expected object key string at {}", self.pos));
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("expected ':' after key at {}", self.pos));
            }
            self.pos += 1;
            let val = self.parse_value()?;
            map.insert(key, val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(map));
                }
                _ => return Err(format!("expected ',' or '}}' at {}", self.pos)),
            }
        }
    }

    fn parse_array(&mut self) -> Result<JsonValue, String> {
        self.pos += 1; // '['
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array);
        }
        loop {
            let _ = self.parse_value()?;
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array);
                }
                _ => return Err(format!("expected ',' or ']' at {}", self.pos)),
            }
        }
    }

    fn parse_string(&mut self) -> Result<String, String> {
        self.pos += 1; // '"'
        let mut out = String::new();
        while let Some(b) = self.peek() {
            self.pos += 1;
            match b {
                b'"' => return Ok(out),
                b'\\' => {
                    let Some(esc) = self.peek() else {
                        return Err("unterminated escape sequence".to_string());
                    };
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000C}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            if self.pos + 4 > self.bytes.len() {
                                return Err("truncated \\u escape".to_string());
                            }
                            let hex = core::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                                .map_err(|_| "invalid UTF-8 in \\u escape".to_string())?;
                            let code = u32::from_str_radix(hex, 16)
                                .map_err(|_| "invalid hex in \\u escape".to_string())?;
                            self.pos += 4;
                            if let Some(ch) = char::from_u32(code) {
                                out.push(ch);
                            }
                        }
                        _ => return Err(format!("unsupported escape \\{}", esc as char)),
                    }
                }
                _ => {
                    let start = self.pos - 1;
                    if b < 0x80 {
                        out.push(b as char);
                    } else {
                        while self.pos < self.bytes.len() && (self.bytes[self.pos] & 0xC0) == 0x80 {
                            self.pos += 1;
                        }
                        let s = core::str::from_utf8(&self.bytes[start..self.pos])
                            .map_err(|_| "invalid UTF-8 in JSON string".to_string())?;
                        out.push_str(s);
                    }
                }
            }
        }
        Err("unterminated JSON string".to_string())
    }

    fn parse_number(&mut self) -> Result<JsonValue, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        while let Some(b) = self.peek() {
            if b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-') {
                self.pos += 1;
            } else {
                break;
            }
        }
        let s = core::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "invalid UTF-8 in number".to_string())?;
        let n = s
            .parse::<f64>()
            .map_err(|_| format!("invalid JSON number '{s}'"))?;
        Ok(JsonValue::Number(n))
    }
}

/// Microsoft ADPCM (`WAVE_FORMAT_ADPCM = 0x0002`) step adaptation table.
const MS_ADPCM_ADAPTATION_TABLE: [i32; 16] = [
    230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230,
];

/// Standard Microsoft ADPCM predictor coefficient pairs.
const MS_ADPCM_DEFAULT_COEFS: [(i16, i16); 7] = [
    (256, 0),
    (512, -256),
    (0, 0),
    (192, 64),
    (240, 0),
    (460, -208),
    (392, -232),
];

/// Decodes a Microsoft ADPCM (format tag `0x0002`) RIFF/WAV file into a
/// standard 16-bit PCM RIFF/WAV file so `audio_mixer::parse_wav` and
/// `AudioEngine::play_sound` can play authentic Win98/Win2K ADPCM assets.
/// Non-ADPCM WAV buffers are returned unchanged.
pub fn normalize_wav_to_pcm16(wav_bytes: &[u8]) -> Result<Vec<u8>, AudioError> {
    if wav_bytes.len() < 12 || &wav_bytes[0..4] != b"RIFF" || &wav_bytes[8..12] != b"WAVE" {
        return Err(AudioError::InvalidWavHeader);
    }

    let mut pos = 12usize;
    let mut fmt_chunk: Option<&[u8]> = None;
    let mut data_chunk: Option<&[u8]> = None;

    while pos + 8 <= wav_bytes.len() {
        let id = &wav_bytes[pos..pos + 4];
        let size = u32::from_le_bytes([
            wav_bytes[pos + 4],
            wav_bytes[pos + 5],
            wav_bytes[pos + 6],
            wav_bytes[pos + 7],
        ]) as usize;
        pos += 8;
        if pos + size > wav_bytes.len() {
            return Err(AudioError::InvalidWavHeader);
        }
        let chunk = &wav_bytes[pos..pos + size];
        if id == b"fmt " {
            fmt_chunk = Some(chunk);
        } else if id == b"data" {
            data_chunk = Some(chunk);
        }
        pos += size + (size & 1);
    }

    let fmt = fmt_chunk.ok_or(AudioError::InvalidWavHeader)?;
    if fmt.len() < 16 {
        return Err(AudioError::InvalidWavHeader);
    }
    let format_tag = u16::from_le_bytes([fmt[0], fmt[1]]);
    if format_tag != 0x0002 {
        // PCM / IEEE float: pass through unchanged.
        return Ok(wav_bytes.to_vec());
    }

    let channels = u16::from_le_bytes([fmt[2], fmt[3]]) as usize;
    let sample_rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
    let block_align = u16::from_le_bytes([fmt[12], fmt[13]]) as usize;
    let bits_per_sample = u16::from_le_bytes([fmt[14], fmt[15]]);
    if channels == 0 || channels > 2 || block_align == 0 || bits_per_sample != 4 {
        return Err(AudioError::UnsupportedWavFormat(format_tag, bits_per_sample));
    }

    let samples_per_block = if fmt.len() >= 20 {
        u16::from_le_bytes([fmt[18], fmt[19]]) as usize
    } else {
        0
    };
    let mut coefs: Vec<(i16, i16)> = Vec::new();
    if fmt.len() >= 22 {
        let num_coef = u16::from_le_bytes([fmt[20], fmt[21]]) as usize;
        let mut cpos = 22usize;
        for _ in 0..num_coef {
            if cpos + 4 > fmt.len() {
                break;
            }
            let c1 = i16::from_le_bytes([fmt[cpos], fmt[cpos + 1]]);
            let c2 = i16::from_le_bytes([fmt[cpos + 2], fmt[cpos + 3]]);
            coefs.push((c1, c2));
            cpos += 4;
        }
    }
    if coefs.is_empty() {
        coefs.extend_from_slice(&MS_ADPCM_DEFAULT_COEFS);
    }

    let data = data_chunk.ok_or(AudioError::InvalidWavHeader)?;
    let header_bytes = 7 * channels;
    let mut pcm_f32: Vec<f32> = Vec::new();

    for block in data.chunks(block_align) {
        if block.len() < header_bytes {
            break;
        }
        let mut pred = [0usize; 2];
        let mut delta = [16i32; 2];
        let mut samp1 = [0i32; 2];
        let mut samp2 = [0i32; 2];

        let mut off = 0usize;
        for c in 0..channels {
            pred[c] = (block[off] as usize).min(coefs.len() - 1);
            off += 1;
        }
        for c in 0..channels {
            delta[c] = i16::from_le_bytes([block[off], block[off + 1]]) as i32;
            off += 2;
        }
        for c in 0..channels {
            samp1[c] = i16::from_le_bytes([block[off], block[off + 1]]) as i32;
            off += 2;
        }
        for c in 0..channels {
            samp2[c] = i16::from_le_bytes([block[off], block[off + 1]]) as i32;
            off += 2;
        }

        // Emit the two preamble frames (older sample first, then newer sample).
        for c in 0..channels {
            pcm_f32.push((samp2[c] as f32) / 32768.0);
        }
        for c in 0..channels {
            pcm_f32.push((samp1[c] as f32) / 32768.0);
        }

        let mut frames_in_block = 2usize;
        let max_frames = if samples_per_block > 0 {
            samples_per_block
        } else {
            usize::MAX
        };

        let mut ch = 0usize;
        for &byte in &block[off..] {
            for nibble_idx in 0..2 {
                if frames_in_block >= max_frames {
                    break;
                }
                let nibble = if nibble_idx == 0 {
                    (byte >> 4) & 0x0F
                } else {
                    byte & 0x0F
                } as usize;
                let signed_nib = if nibble >= 8 {
                    (nibble as i32) - 16
                } else {
                    nibble as i32
                };
                let (c1, c2) = coefs[pred[ch]];
                let predicted = ((samp1[ch] * (c1 as i32)) + (samp2[ch] * (c2 as i32))) / 256
                    + signed_nib * delta[ch];
                let clamped = predicted.clamp(-32768, 32767);
                samp2[ch] = samp1[ch];
                samp1[ch] = clamped;
                delta[ch] = ((MS_ADPCM_ADAPTATION_TABLE[nibble] * delta[ch]) / 256).max(16);
                pcm_f32.push((clamped as f32) / 32768.0);

                ch += 1;
                if ch == channels {
                    ch = 0;
                    frames_in_block += 1;
                }
            }
            if frames_in_block >= max_frames {
                break;
            }
        }
    }

    Ok(encode_wav_pcm16(sample_rate, channels as u16, &pcm_f32))
}

/// Auto-discovers the `public/sounds/windows-real` directory on native hosts.
#[cfg(not(target_arch = "wasm32"))]
pub fn default_sound_pack_root() -> Option<PathBuf> {
    if let Some(manifest_dir) = option_env!("CARGO_MANIFEST_DIR") {
        let base = Path::new(manifest_dir);
        for rel in [
            "../../../public/sounds/windows-real",
            "../../public/sounds/windows-real",
            "public/sounds/windows-real",
        ] {
            let candidate = base.join(rel);
            if candidate.join("manifest.json").is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(mut cwd) = std::env::current_dir() {
        for _ in 0..6 {
            let candidate = cwd.join("public/sounds/windows-real");
            if candidate.join("manifest.json").is_file() {
                return Some(candidate);
            }
            if !cwd.pop() {
                break;
            }
        }
    }
    None
}

/// Loads a manifest `.wav` file from `public/sounds/windows-real/` on native hosts
/// and normalizes MS-ADPCM files into PCM16 WAV bytes.
#[cfg(not(target_arch = "wasm32"))]
fn load_manifest_wav_from_root(root: &Path, rel_path: &str) -> Option<Vec<u8>> {
    let clean = WindowsSoundManifest::normalize_rel_path(rel_path);
    if clean.is_empty() || clean.contains("..") {
        return None;
    }
    let raw = std::fs::read(root.join(&clean)).ok()?;
    normalize_wav_to_pcm16(&raw).ok()
}

/// Loads the authentic manifest-backed RIFF/WAV buffer for `(profile, event)`.
/// Returns an empty vector for `SoundSchemeProfile::NoSounds`, for events not
/// mapped in `public/sounds/windows-real/manifest.json`, or when no sound pack
/// directory is present on the host (e.g. `wasm32` without preloaded VFS assets).
pub fn synthesize_event_wav(profile: SoundSchemeProfile, event: SystemSoundEvent) -> Vec<u8> {
    if profile.is_silent() {
        return Vec::new();
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let manifest = WindowsSoundManifest::embedded();
        let Some(rel_path) = manifest.rel_path_for_profile_event(profile, event) else {
            return Vec::new();
        };
        let Some(root) = default_sound_pack_root() else {
            return Vec::new();
        };
        load_manifest_wav_from_root(&root, rel_path).unwrap_or_default()
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (profile, event);
        Vec::new()
    }
}

/// Decodes and resamples the authentic manifest-backed `.wav` for `(profile, event)`
/// into 48 kHz interleaved stereo `f32` PCM.
/// Returns an empty vector for `SoundSchemeProfile::NoSounds` or unmapped events.
pub fn synthesize_event_pcm(profile: SoundSchemeProfile, event: SystemSoundEvent) -> Vec<f32> {
    let wav = synthesize_event_wav(profile, event);
    if wav.is_empty() {
        return Vec::new();
    }
    let Ok(parsed) = parse_wav(&wav) else {
        return Vec::new();
    };
    resample_to_48k_stereo(
        &parsed.samples,
        parsed.format.samples_per_sec,
        parsed.format.channels,
    )
}

/// Generates a 48 kHz stereo `f32` PCM IBM PC Speaker hardware tone
/// (default 800 Hz, 150 ms for `MessageBeep(0xFFFFFFFF)`).
pub fn synthesize_simple_beep_pcm(freq_hz: f32, duration_ms: u32) -> Vec<f32> {
    let sr = MIXER_SAMPLE_RATE as f32;
    let dur_s = (duration_ms.max(10) as f32) / 1000.0;
    let total_frames = ((dur_s * sr) as usize).max(1);
    let freq = freq_hz.clamp(37.0, 20_000.0);
    let ramp_frames = ((0.005 * sr) as usize).max(1).min(total_frames / 2);
    let mut stereo = Vec::with_capacity(total_frames * MIXER_CHANNELS);
    for frame in 0..total_frames {
        let phase = TAU * freq * (frame as f32) / sr;
        let env = if frame < ramp_frames {
            (frame as f32) / (ramp_frames as f32)
        } else if frame + ramp_frames >= total_frames {
            ((total_frames - 1 - frame) as f32) / (ramp_frames as f32)
        } else {
            1.0
        };
        let sample = sin_f32(phase) * 0.45 * env;
        stereo.push(sample);
        stereo.push(sample);
    }
    stereo
}

/// Generates the canonical 800 Hz 150 ms RIFF/WAV buffer for `MessageBeep(0xFFFFFFFF)`.
pub fn synthesize_simple_beep_wav() -> Vec<u8> {
    let pcm = synthesize_simple_beep_pcm(800.0, 150);
    encode_wav_pcm16(MIXER_SAMPLE_RATE, MIXER_CHANNELS as u16, &pcm)
}

/// Computes root-mean-square amplitude of an interleaved PCM buffer.
pub fn pcm_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let mut sum_sq = 0.0f64;
    for &s in samples {
        let v = s as f64;
        sum_sq += v * v;
    }
    (sum_sq / (samples.len() as f64)).sqrt() as f32
}

// ============================================================================
// PlaySoundW / PlaySoundA / sndPlaySoundW / MessageBeep Subsystem
// ============================================================================

/// Safe Rust representation of the Win32 `LPCWSTR pszSound` parameter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaySoundSource<'a> {
    /// `NULL`: stops active playback.
    None,
    /// UTF-16 string slice (with or without trailing NUL).
    Wide(&'a [u16]),
    /// Rust UTF-8 string convenience (equivalent to `Wide`).
    Str(&'a str),
    /// In-memory RIFF/WAV image (`SND_MEMORY`).
    Memory(&'a [u8]),
    /// Numeric `SND_ALIAS_*` ID (`SND_ALIAS_ID`).
    AliasId(u32),
    /// Numeric `MAKEINTRESOURCEW(id)` (`SND_RESOURCE`).
    ResourceId(u32),
}

/// Describes how a `PlaySound*` or `MessageBeep` call was resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlaybackResolution {
    Purged,
    SilentSchemeEvent(String),
    MemoryWav,
    ResourceWav { hmod: u32, key: String },
    FileWav(String),
    ManifestWav {
        edition: String,
        rel_path: String,
        url: String,
        event: SystemSoundEvent,
    },
    SynthesizedEvent {
        profile: SoundSchemeProfile,
        event: SystemSoundEvent,
    },
    SimpleBeep800Hz,
    DefaultFallback {
        profile: SoundSchemeProfile,
    },
}

/// Recorded telemetry for the most recent successful playback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaybackRecord {
    pub resolution: PlaybackResolution,
    pub flags: u32,
    pub voice_id: Option<VoiceId>,
    pub synchronous: bool,
    pub looping: bool,
    pub system_session: bool,
    pub frame_count: usize,
    pub duration_ms: u32,
}

/// Full `winmm.dll` `PlaySound` + `user32.dll` `MessageBeep` + system sound
/// schemes runtime backed by `AudioEngine` and `public/sounds/windows-real/manifest.json`.
#[derive(Debug, Clone)]
pub struct WinmmSoundSystem {
    pub engine: AudioEngine,
    pub catalog: SoundSchemeCatalog,
    pub current_app_name: String,
    pub beep_enabled: bool,
    pub system_sounds_volume: f32,
    pub system_sounds_muted: bool,
    manifest: WindowsSoundManifest,
    #[cfg(not(target_arch = "wasm32"))]
    sound_pack_root: Option<PathBuf>,
    vfs_wav_files: BTreeMap<String, Vec<u8>>,
    module_resources_by_id: BTreeMap<(u32, u32), Vec<u8>>,
    module_resources_by_name: BTreeMap<(u32, String), Vec<u8>>,
    manifest_wav_cache: BTreeMap<String, Vec<u8>>,
    simple_beep_wav: Option<Vec<u8>>,
    active_async_voice: Option<VoiceId>,
    pub last_playback: Option<PlaybackRecord>,
    pub playback_history: Vec<PlaybackRecord>,
}

impl Default for WinmmSoundSystem {
    fn default() -> Self {
        Self::new(SoundSchemeProfile::WinXp)
    }
}

impl WinmmSoundSystem {
    /// Creates a new sound system initialized to `profile` with a fresh `AudioEngine`
    /// and the embedded `public/sounds/windows-real/manifest.json` catalog.
    pub fn new(profile: SoundSchemeProfile) -> Self {
        Self {
            engine: AudioEngine::new(),
            catalog: SoundSchemeCatalog::new(profile),
            current_app_name: ".Default".to_string(),
            beep_enabled: true,
            system_sounds_volume: 1.0,
            system_sounds_muted: false,
            manifest: WindowsSoundManifest::embedded().clone(),
            #[cfg(not(target_arch = "wasm32"))]
            sound_pack_root: default_sound_pack_root(),
            vfs_wav_files: BTreeMap::new(),
            module_resources_by_id: BTreeMap::new(),
            module_resources_by_name: BTreeMap::new(),
            manifest_wav_cache: BTreeMap::new(),
            simple_beep_wav: None,
            active_async_voice: None,
            last_playback: None,
            playback_history: Vec::new(),
        }
    }

    /// Creates a new sound system initialized for a `WindowsEra`.
    pub fn for_era(era: WindowsEra) -> Self {
        Self::new(SoundSchemeProfile::from_era(era))
    }

    /// Returns the active sound manifest catalog.
    pub fn manifest(&self) -> &WindowsSoundManifest {
        &self.manifest
    }

    /// Replaces the active sound manifest catalog and clears the decoded WAV cache.
    pub fn set_manifest(&mut self, manifest: WindowsSoundManifest) {
        self.manifest = manifest;
        self.manifest_wav_cache.clear();
    }

    /// Configures the filesystem root directory containing the extracted
    /// `public/sounds/windows-real/` `.wav` files (native hosts only).
    #[cfg(not(target_arch = "wasm32"))]
    pub fn set_sound_pack_root(&mut self, root: Option<PathBuf>) {
        self.sound_pack_root = root;
        self.manifest_wav_cache.clear();
    }

    /// Preloads or registers a manifest `.wav` buffer by relative path
    /// (e.g. `"win7/ding.wav"`) or URL (`"/sounds/windows-real/win7/ding.wav"`).
    /// Useful on `wasm32` hosts that fetch `.wav` files over HTTP.
    pub fn register_manifest_wav(&mut self, rel_or_url: &str, wav_bytes: Vec<u8>) {
        let rel = WindowsSoundManifest::normalize_rel_path(rel_or_url);
        let normalized = normalize_wav_to_pcm16(&wav_bytes).unwrap_or(wav_bytes);
        self.manifest_wav_cache.insert(rel, normalized);
    }

    /// Resolves the `/sounds/windows-real/...` URL for `event` under the active scheme profile.
    pub fn resolve_manifest_url(&self, event: SystemSoundEvent) -> Option<&str> {
        self.manifest
            .url_for_profile_event(self.catalog.active_profile, event)
    }

    /// Loads (with caching) the PCM16-normalized `.wav` bytes for a manifest
    /// relative path such as `"win7/ding.wav"`.
    pub fn load_manifest_wav(&mut self, rel_or_url: &str) -> Option<Vec<u8>> {
        let rel = WindowsSoundManifest::normalize_rel_path(rel_or_url);
        if rel.is_empty() {
            return None;
        }
        if let Some(cached) = self.manifest_wav_cache.get(&rel) {
            return Some(cached.clone());
        }
        let url_key = normalize_win_path(&format!("{WINDOWS_REAL_SOUNDS_BASE_URL}/{rel}"));
        if let Some(bytes) = self.vfs_wav_files.get(&url_key) {
            let norm = normalize_wav_to_pcm16(bytes).ok()?;
            self.manifest_wav_cache.insert(rel, norm.clone());
            return Some(norm);
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            if let Some(ref root) = self.sound_pack_root {
                if let Some(wav) = load_manifest_wav_from_root(root, &rel) {
                    self.manifest_wav_cache.insert(rel, wav.clone());
                    return Some(wav);
                }
            }
        }
        None
    }

    /// Registers a WAV file in the virtual filesystem for `SND_FILENAME` lookup.
    pub fn register_wav_file(&mut self, path: &str, wav_bytes: Vec<u8>) {
        self.vfs_wav_files
            .insert(normalize_win_path(path), wav_bytes);
    }

    /// Removes a WAV file from the virtual filesystem.
    pub fn unregister_wav_file(&mut self, path: &str) -> bool {
        self.vfs_wav_files
            .remove(&normalize_win_path(path))
            .is_some()
    }

    /// Registers a `WAVE` resource by numeric ID (`MAKEINTRESOURCEW`) for `SND_RESOURCE`.
    pub fn register_wave_resource_id(&mut self, hmod: u32, resource_id: u32, wav_bytes: Vec<u8>) {
        self.module_resources_by_id
            .insert((hmod, resource_id), wav_bytes);
    }

    /// Registers a `WAVE` resource by string name for `SND_RESOURCE`.
    pub fn register_wave_resource_name(&mut self, hmod: u32, name: &str, wav_bytes: Vec<u8>) {
        self.module_resources_by_name
            .insert((hmod, name.trim().to_ascii_uppercase()), wav_bytes);
    }

    /// Returns whether an asynchronous `PlaySound` voice is currently active in `AudioEngine`.
    pub fn is_async_playing(&self) -> bool {
        match self.active_async_voice {
            Some(id) => self.engine.voice(id).map(|v| v.playing).unwrap_or(false),
            None => false,
        }
    }

    /// Mixes `num_frames` of 48 kHz stereo `f32` PCM from `AudioEngine` and updates active voice state.
    pub fn mix_frames(&mut self, num_frames: usize) -> Vec<f32> {
        let out = self.engine.mix_frames(num_frames);
        if let Some(id) = self.active_async_voice {
            if !self.engine.voice(id).map(|v| v.playing).unwrap_or(false) {
                self.active_async_voice = None;
            }
        }
        out
    }

    /// Mixes `num_frames` of 48 kHz stereo 16-bit signed PCM from `AudioEngine`.
    pub fn mix_frames_i16(&mut self, num_frames: usize) -> Vec<i16> {
        let out = self.engine.mix_frames_i16(num_frames);
        if let Some(id) = self.active_async_voice {
            if !self.engine.voice(id).map(|v| v.playing).unwrap_or(false) {
                self.active_async_voice = None;
            }
        }
        out
    }

    /// Returns the cached or freshly loaded manifest RIFF/WAV bytes for `(profile, event)`.
    pub fn get_or_synth_event_wav(
        &mut self,
        profile: SoundSchemeProfile,
        event: SystemSoundEvent,
    ) -> Vec<u8> {
        if profile.is_silent() {
            return Vec::new();
        }
        let Some(rel_path) = self
            .manifest
            .rel_path_for_profile_event(profile, event)
            .map(str::to_string)
        else {
            return Vec::new();
        };
        self.load_manifest_wav(&rel_path).unwrap_or_default()
    }

    fn get_or_synth_simple_beep_wav(&mut self) -> Vec<u8> {
        if let Some(ref cached) = self.simple_beep_wav {
            return cached.clone();
        }
        let wav = synthesize_simple_beep_wav();
        self.simple_beep_wav = Some(wav.clone());
        wav
    }

    /// Win32 `SystemParametersInfoW(SPI_GETBEEP / SPI_SETBEEP, ...)`.
    /// Returns `(success, current_beep_enabled)`.
    pub fn SystemParametersInfoBeep(&mut self, ui_action: u32, ui_param: u32) -> (bool, bool) {
        match ui_action {
            SPI_GETBEEP => (true, self.beep_enabled),
            SPI_SETBEEP => {
                self.beep_enabled = ui_param != 0;
                (true, self.beep_enabled)
            }
            _ => (false, self.beep_enabled),
        }
    }

    /// Win32 `winmm.dll!PlaySoundW`.
    pub fn PlaySoundW(&mut self, source: PlaySoundSource<'_>, hmod: u32, fdw_sound: u32) -> bool {
        // 1. NULL source or SND_PURGE with NULL stops playback and succeeds.
        if matches!(source, PlaySoundSource::None) {
            let _ = self.engine.play_sound(None, SND_PURGE);
            self.active_async_voice = None;
            self.record_playback(PlaybackRecord {
                resolution: PlaybackResolution::Purged,
                flags: fdw_sound,
                voice_id: None,
                synchronous: (fdw_sound & SND_ASYNC) == 0,
                looping: false,
                system_session: (fdw_sound & SND_SYSTEM) != 0,
                frame_count: 0,
                duration_ms: 0,
            });
            return true;
        }

        // 2. SND_LOOP requires SND_ASYNC per Win32 PlaySound specification.
        let is_async = (fdw_sound & SND_ASYNC) != 0;
        let is_loop = (fdw_sound & SND_LOOP) != 0;
        if is_loop && !is_async {
            return false;
        }

        // 3. SND_NOSTOP rejects interrupting an active asynchronous PlaySound voice.
        if (fdw_sound & SND_NOSTOP) != 0 && self.is_async_playing() {
            return false;
        }

        // 4. SND_PURGE stops existing voices before starting a new sound.
        if (fdw_sound & SND_PURGE) != 0 {
            let _ = self.engine.play_sound(None, SND_PURGE);
            self.active_async_voice = None;
        }

        let is_system = (fdw_sound & SND_SYSTEM) != 0;
        if is_system && self.system_sounds_muted {
            return true;
        }

        let no_default = (fdw_sound & SND_NODEFAULT) != 0;
        let use_app = (fdw_sound & SND_APPLICATION) != 0;
        let app_lookup = if use_app {
            Some(self.current_app_name.clone())
        } else {
            None
        };

        // 5. Resolve sound bytes according to Win32 flag precedence.
        // Note: SND_RESOURCE includes SND_MEMORY bit; SND_ALIAS_ID includes SND_ALIAS bit.
        let resolved: ResolveOutcome = if (fdw_sound & SND_RESOURCE) == SND_RESOURCE {
            self.resolve_resource(source, hmod)
        } else if (fdw_sound & SND_MEMORY) != 0 {
            match source {
                PlaySoundSource::Memory(bytes) => {
                    ResolveOutcome::Wav(bytes.to_vec(), PlaybackResolution::MemoryWav)
                }
                _ => ResolveOutcome::NotFound,
            }
        } else if (fdw_sound & SND_ALIAS_ID) == SND_ALIAS_ID {
            match source {
                PlaySoundSource::AliasId(id) => self.resolve_alias_id(id, app_lookup.as_deref()),
                _ => ResolveOutcome::NotFound,
            }
        } else if (fdw_sound & SND_ALIAS) != 0 {
            match decode_source_string(source) {
                Some(alias) => self.resolve_alias_str(&alias, app_lookup.as_deref()),
                None => ResolveOutcome::NotFound,
            }
        } else if (fdw_sound & SND_FILENAME) != 0 {
            match decode_source_string(source) {
                Some(path) => self.resolve_filename(&path),
                None => ResolveOutcome::NotFound,
            }
        } else {
            // Auto-detect order: registry alias first, then filename.
            match decode_source_string(source) {
                Some(text) => match self.resolve_alias_str(&text, app_lookup.as_deref()) {
                    ResolveOutcome::NotFound => self.resolve_filename(&text),
                    other => other,
                },
                None => ResolveOutcome::NotFound,
            }
        };

        match resolved {
            ResolveOutcome::IntentionallySilent(event_name) => {
                // Event exists in registry with empty .Current path: silent success, no default fallback.
                let _ = self.engine.play_sound(None, SND_PURGE);
                self.active_async_voice = None;
                self.record_playback(PlaybackRecord {
                    resolution: PlaybackResolution::SilentSchemeEvent(event_name),
                    flags: fdw_sound,
                    voice_id: None,
                    synchronous: !is_async,
                    looping: false,
                    system_session: is_system,
                    frame_count: 0,
                    duration_ms: 0,
                });
                true
            }
            ResolveOutcome::Wav(wav_bytes, resolution) => {
                match self.submit_wav_to_engine(&wav_bytes, fdw_sound, resolution) {
                    Ok(()) => true,
                    Err(_) => {
                        if no_default {
                            false
                        } else {
                            self.play_default_fallback(fdw_sound)
                        }
                    }
                }
            }
            ResolveOutcome::NotFound => {
                if no_default {
                    false
                } else {
                    self.play_default_fallback(fdw_sound)
                }
            }
        }
    }

    /// Win32 `winmm.dll!PlaySoundA` (CP1252 / ANSI byte string).
    pub fn PlaySoundA(&mut self, source: Option<&[u8]>, hmod: u32, fdw_sound: u32) -> bool {
        let Some(bytes) = source else {
            return self.PlaySoundW(PlaySoundSource::None, hmod, fdw_sound);
        };
        if (fdw_sound & SND_RESOURCE) == SND_RESOURCE {
            let name = decode_ansi_cstr(bytes);
            return self.PlaySoundW(PlaySoundSource::Str(&name), hmod, fdw_sound);
        }
        if (fdw_sound & SND_MEMORY) != 0 {
            return self.PlaySoundW(PlaySoundSource::Memory(bytes), hmod, fdw_sound);
        }
        let text = decode_ansi_cstr(bytes);
        self.PlaySoundW(PlaySoundSource::Str(&text), hmod, fdw_sound)
    }

    /// Win32 `winmm.dll!sndPlaySoundW` (legacy wrapper over `PlaySoundW`).
    pub fn sndPlaySoundW(&mut self, source: PlaySoundSource<'_>, fu_sound: u32) -> bool {
        // sndPlaySound only supports the low subset of PlaySound flags.
        const SND_PLAY_SOUND_MASK: u32 = SND_SYNC
            | SND_ASYNC
            | SND_NODEFAULT
            | SND_MEMORY
            | SND_LOOP
            | SND_NOSTOP
            | SND_NOWAIT;
        let masked = fu_sound & SND_PLAY_SOUND_MASK;
        self.PlaySoundW(source, 0, masked)
    }

    /// Win32 `winmm.dll!sndPlaySoundA` (ANSI legacy wrapper).
    pub fn sndPlaySoundA(&mut self, source: Option<&[u8]>, fu_sound: u32) -> bool {
        const SND_PLAY_SOUND_MASK: u32 = SND_SYNC
            | SND_ASYNC
            | SND_NODEFAULT
            | SND_MEMORY
            | SND_LOOP
            | SND_NOSTOP
            | SND_NOWAIT;
        let masked = fu_sound & SND_PLAY_SOUND_MASK;
        self.PlaySoundA(source, 0, masked)
    }

    /// Win32 `user32.dll!MessageBeep(UINT uType)`.
    pub fn MessageBeep(&mut self, u_type: u32) -> bool {
        if !self.beep_enabled {
            return true;
        }
        if u_type == MB_SIMPLE_BEEP {
            let wav = self.get_or_synth_simple_beep_wav();
            let flags = SND_ASYNC | SND_MEMORY | SND_SYSTEM;
            return self
                .submit_wav_to_engine(&wav, flags, PlaybackResolution::SimpleBeep800Hz)
                .is_ok();
        }
        let event = SystemSoundEvent::from_message_beep(u_type)
            .unwrap_or(SystemSoundEvent::SystemDefault);
        let flags = SND_ALIAS | SND_ASYNC | SND_SYSTEM;
        self.PlaySoundW(PlaySoundSource::Str(event.alias_name()), 0, flags)
    }

    /// Bridges `PlaySoundW` to `crate::multimedia::mf_winmm::MmResult`.
    pub fn play_sound_mmresult(
        &mut self,
        source: PlaySoundSource<'_>,
        hmod: u32,
        fdw_sound: u32,
    ) -> MmResult {
        if (fdw_sound & SND_LOOP) != 0 && (fdw_sound & SND_ASYNC) == 0 {
            return MmResult::InvalFlag;
        }
        if (fdw_sound & SND_NOSTOP) != 0 && self.is_async_playing() {
            return MmResult::WavStillPlaying;
        }
        if self.PlaySoundW(source, hmod, fdw_sound) {
            MmResult::NoError
        } else {
            MmResult::Error
        }
    }

    fn resolve_resource(&self, source: PlaySoundSource<'_>, hmod: u32) -> ResolveOutcome {
        match source {
            PlaySoundSource::ResourceId(id) => {
                if let Some(bytes) = self.module_resources_by_id.get(&(hmod, id)) {
                    ResolveOutcome::Wav(
                        bytes.clone(),
                        PlaybackResolution::ResourceWav {
                            hmod,
                            key: format!("#{id}"),
                        },
                    )
                } else {
                    ResolveOutcome::NotFound
                }
            }
            _ => {
                if let Some(name) = decode_source_string(source) {
                    let key = name.trim().to_ascii_uppercase();
                    if let Some(bytes) = self.module_resources_by_name.get(&(hmod, key.clone())) {
                        return ResolveOutcome::Wav(
                            bytes.clone(),
                            PlaybackResolution::ResourceWav { hmod, key },
                        );
                    }
                }
                ResolveOutcome::NotFound
            }
        }
    }

    fn resolve_alias_id(&mut self, id: u32, app_lookup: Option<&str>) -> ResolveOutcome {
        let Some(event) = SystemSoundEvent::from_alias_id(id) else {
            return ResolveOutcome::NotFound;
        };
        self.resolve_alias_str(event.alias_name(), app_lookup)
    }

    fn resolve_alias_str(&mut self, alias: &str, app_lookup: Option<&str>) -> ResolveOutcome {
        let Some(resolved) = self.catalog.resolve_event_sound(app_lookup, alias) else {
            return ResolveOutcome::NotFound;
        };

        // Respect Play Windows Startup sound checkbox for SystemStart.
        if resolved.canonical_event == Some(SystemSoundEvent::SystemStart)
            && !self.catalog.play_windows_startup_sound
        {
            return ResolveOutcome::IntentionallySilent(resolved.event_key);
        }

        if resolved.sound_path.trim().is_empty() {
            return ResolveOutcome::IntentionallySilent(resolved.event_key);
        }

        // First check if a custom WAV file is mounted in VFS at that path.
        let norm_path = normalize_win_path(&resolved.sound_path);
        if let Some(bytes) = self.vfs_wav_files.get(&norm_path) {
            return ResolveOutcome::Wav(
                bytes.clone(),
                PlaybackResolution::FileWav(resolved.sound_path),
            );
        }

        // Resolve via the authentic Windows manifest for the active era profile.
        let profile = self.catalog.active_profile;
        if profile.is_silent() {
            return ResolveOutcome::IntentionallySilent(resolved.event_key);
        }

        if let Some(ev) = resolved.canonical_event {
            return self.resolve_manifest_event(profile, ev, &resolved.event_key);
        }

        // Non-canonical event pointing to a known manifest or Windows media filename.
        if let Some(ev) = SystemSoundEvent::from_media_filename(&resolved.sound_path) {
            return self.resolve_manifest_event(profile, ev, &resolved.event_key);
        }

        if let Some(meta) = self
            .manifest
            .lookup_by_source_filename(profile.manifest_edition(), &resolved.sound_path)
            .cloned()
        {
            if let Some(wav) = self.load_manifest_wav(&meta.rel_path) {
                let edition = profile
                    .manifest_edition()
                    .unwrap_or(&meta.source_edition)
                    .to_string();
                let event = SystemSoundEvent::from_media_filename(&meta.source_path)
                    .unwrap_or(SystemSoundEvent::SystemDefault);
                return ResolveOutcome::Wav(
                    wav,
                    PlaybackResolution::ManifestWav {
                        edition,
                        rel_path: meta.rel_path,
                        url: meta.url,
                        event,
                    },
                );
            }
        }

        ResolveOutcome::NotFound
    }

    fn resolve_manifest_event(
        &mut self,
        profile: SoundSchemeProfile,
        event: SystemSoundEvent,
        event_key: &str,
    ) -> ResolveOutcome {
        let Some(edition) = profile.manifest_edition() else {
            return ResolveOutcome::IntentionallySilent(event_key.to_string());
        };
        let Some(url) = self
            .manifest
            .url_for_profile_event(profile, event)
            .map(str::to_string)
        else {
            return ResolveOutcome::IntentionallySilent(event_key.to_string());
        };
        let rel_path = WindowsSoundManifest::normalize_rel_path(&url);
        let Some(wav) = self.load_manifest_wav(&rel_path) else {
            return ResolveOutcome::NotFound;
        };
        ResolveOutcome::Wav(
            wav,
            PlaybackResolution::ManifestWav {
                edition: edition.to_string(),
                rel_path,
                url,
                event,
            },
        )
    }

    fn resolve_filename(&mut self, path: &str) -> ResolveOutcome {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return ResolveOutcome::NotFound;
        }
        let norm = normalize_win_path(trimmed);
        if let Some(bytes) = self.vfs_wav_files.get(&norm) {
            return ResolveOutcome::Wav(
                bytes.clone(),
                PlaybackResolution::FileWav(trimmed.to_string()),
            );
        }

        let effective_profile = if self.catalog.active_profile.is_silent() {
            SoundSchemeProfile::WinXp
        } else {
            self.catalog.active_profile
        };
        let preferred_edition = effective_profile.manifest_edition();

        // Direct manifest URL, relative path, or authentic Windows sourcePath lookup.
        if let Some(meta) = self
            .manifest
            .lookup_by_source_filename(preferred_edition, trimmed)
            .cloned()
        {
            if let Some(wav) = self.load_manifest_wav(&meta.rel_path) {
                let edition = preferred_edition
                    .unwrap_or(&meta.source_edition)
                    .to_string();
                let event = SystemSoundEvent::from_media_filename(trimmed)
                    .or_else(|| SystemSoundEvent::from_media_filename(&meta.source_path))
                    .unwrap_or(SystemSoundEvent::SystemDefault);
                return ResolveOutcome::Wav(
                    wav,
                    PlaybackResolution::ManifestWav {
                        edition,
                        rel_path: meta.rel_path,
                        url: meta.url,
                        event,
                    },
                );
            }
        }

        if let Some(ev) = SystemSoundEvent::from_media_filename(trimmed) {
            let outcome = self.resolve_manifest_event(effective_profile, ev, ev.alias_name());
            if !matches!(outcome, ResolveOutcome::IntentionallySilent(_)) {
                return outcome;
            }
            // Fallback to Win7 manifest if the active edition did not map that legacy filename.
            let win7_outcome =
                self.resolve_manifest_event(SoundSchemeProfile::Win7, ev, ev.alias_name());
            if !matches!(win7_outcome, ResolveOutcome::IntentionallySilent(_)) {
                return win7_outcome;
            }
        }
        ResolveOutcome::NotFound
    }

    fn play_default_fallback(&mut self, fdw_sound: u32) -> bool {
        let profile = self.catalog.active_profile;
        if let Some(res) = self
            .catalog
            .resolve_event_sound(None, SystemSoundEvent::SystemDefault.alias_name())
        {
            if res.sound_path.trim().is_empty() || profile.is_silent() {
                self.record_playback(PlaybackRecord {
                    resolution: PlaybackResolution::SilentSchemeEvent(
                        SystemSoundEvent::SystemDefault.alias_name().to_string(),
                    ),
                    flags: fdw_sound,
                    voice_id: None,
                    synchronous: (fdw_sound & SND_ASYNC) == 0,
                    looping: false,
                    system_session: (fdw_sound & SND_SYSTEM) != 0,
                    frame_count: 0,
                    duration_ms: 0,
                });
                return true;
            }
        }
        let wav = self.get_or_synth_event_wav(profile, SystemSoundEvent::SystemDefault);
        if wav.is_empty() {
            return true;
        }
        self.submit_wav_to_engine(
            &wav,
            fdw_sound & !SND_LOOP,
            PlaybackResolution::DefaultFallback { profile },
        )
        .is_ok()
    }

    fn submit_wav_to_engine(
        &mut self,
        wav_bytes: &[u8],
        fdw_sound: u32,
        resolution: PlaybackResolution,
    ) -> Result<(), AudioError> {
        let normalized = normalize_wav_to_pcm16(wav_bytes)?;
        let parsed = parse_wav(&normalized)?;
        let channels = parsed.format.channels.max(1) as usize;
        let src_frames = parsed.samples.len() / channels;
        let duration_ms = if parsed.format.samples_per_sec > 0 {
            ((src_frames as u64) * 1000 / (parsed.format.samples_per_sec as u64)) as u32
        } else {
            0
        };
        let out_frames = if parsed.format.samples_per_sec > 0 {
            ((src_frames as u64) * (MIXER_SAMPLE_RATE as u64)
                / (parsed.format.samples_per_sec as u64)) as usize
        } else {
            src_frames
        };

        // Single-channel PlaySound semantics: purge prior PlaySound voice first.
        let is_async = (fdw_sound & SND_ASYNC) != 0;
        let is_loop = (fdw_sound & SND_LOOP) != 0;
        let is_system = (fdw_sound & SND_SYSTEM) != 0;
        let engine_flags = SND_PURGE | if is_loop { SND_LOOP } else { 0 };
        let voice_id = self.engine.play_sound(Some(&normalized), engine_flags)?;

        if is_system {
            if let Some(vid) = voice_id {
                let _ = self
                    .engine
                    .xaudio2_set_volume(vid, self.system_sounds_volume.clamp(0.0, 2.0));
            }
        }

        // Only asynchronous voices remain logically "in progress" after PlaySound returns.
        self.active_async_voice = if is_async { voice_id } else { None };

        self.record_playback(PlaybackRecord {
            resolution,
            flags: fdw_sound,
            voice_id,
            synchronous: !is_async,
            looping: is_loop,
            system_session: is_system,
            frame_count: out_frames,
            duration_ms,
        });
        Ok(())
    }

    fn record_playback(&mut self, record: PlaybackRecord) {
        self.last_playback = Some(record.clone());
        self.playback_history.push(record);
    }
}

enum ResolveOutcome {
    Wav(Vec<u8>, PlaybackResolution),
    IntentionallySilent(String),
    NotFound,
}

fn decode_source_string(source: PlaySoundSource<'_>) -> Option<String> {
    match source {
        PlaySoundSource::Str(s) => Some(s.to_string()),
        PlaySoundSource::Wide(units) => {
            let end = units.iter().position(|&c| c == 0).unwrap_or(units.len());
            Some(String::from_utf16_lossy(&units[..end]))
        }
        _ => None,
    }
}

fn decode_ansi_cstr(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    // CP1252 / Latin-1 byte-to-char mapping for ASCII and printable bytes.
    bytes[..end].iter().map(|&b| b as char).collect()
}

fn normalize_win_path(path: &str) -> String {
    let mut s = path.trim().replace('/', "\\");
    if s.len() >= 12 && s[..12].eq_ignore_ascii_case("%systemroot%") {
        s = format!("C:\\Windows{}", &s[12..]);
    }
    s.to_ascii_lowercase()
}

// ============================================================================
// mmsys.cpl "Sounds" Tab Interactive Dialog Controller
// ============================================================================

/// Live Win32 dialog state machine for the `mmsys.cpl` Sounds tab.
#[derive(Debug, Clone)]
pub struct SoundsCplDialogState {
    pub tree: RecompDialogTree,
    pub staged_catalog: SoundSchemeCatalog,
    pub selected_event: SystemSoundEvent,
    pub dirty: bool,
    pub closed: bool,
    pub accepted: bool,
}

impl SoundsCplDialogState {
    /// Creates and initializes the `mmsys.cpl` Sounds dialog tree from the live sound system.
    pub fn open(sound_sys: &WinmmSoundSystem, base_hwnd: u32) -> Self {
        let mut state = Self {
            tree: RecompDialogTree::from_spec(
                &MMSYS_SOUNDS_DIALOG_SPEC,
                base_hwnd,
                DialogBaseUnits::TAHOMA_8,
            ),
            staged_catalog: sound_sys.catalog.clone(),
            selected_event: SystemSoundEvent::SystemDefault,
            dirty: false,
            closed: false,
            accepted: false,
        };
        state.sync_controls();
        state
    }

    /// Synchronizes child HWND control text/checked/enabled states with `staged_catalog`.
    pub fn sync_controls(&mut self) {
        let scheme_display = self
            .staged_catalog
            .scheme_names
            .get(&self.staged_catalog.active_scheme_key)
            .cloned()
            .unwrap_or_else(|| self.staged_catalog.active_scheme_key.clone());

        let event_sound_path = self
            .staged_catalog
            .resolve_event_sound(None, self.selected_event.alias_name())
            .map(|r| r.sound_path)
            .unwrap_or_default();

        let can_delete = SoundSchemeProfile::from_scheme_key(&self.staged_catalog.active_scheme_key)
            .is_none()
            && !self
                .staged_catalog
                .active_scheme_key
                .eq_ignore_ascii_case(".Default");

        let has_sound = !event_sound_path.trim().is_empty();

        for child in &mut self.tree.children {
            match child.control_id {
                IDC_SOUND_SCHEME_COMBO => child.text = scheme_display.clone(),
                IDC_SOUNDS_COMBO => {
                    child.text = if has_sound {
                        event_sound_path.clone()
                    } else {
                        "(None)".to_string()
                    };
                }
                IDC_TEST_SOUND_BTN => child.enabled = has_sound,
                IDC_DELETE_SCHEME_BTN => child.enabled = can_delete,
                IDC_PLAY_STARTUP_CHECK => {
                    child.checked = self.staged_catalog.play_windows_startup_sound;
                }
                ID_APPLY_NOW => child.enabled = self.dirty,
                _ => {}
            }
        }
    }

    /// Selects a scheme key in the staged dialog.
    pub fn select_scheme(&mut self, scheme_key: &str) -> bool {
        if self.staged_catalog.apply_scheme_key(scheme_key) {
            self.dirty = true;
            self.sync_controls();
            true
        } else {
            false
        }
    }

    /// Selects a program event in `IDC_PROGRAM_EVENTS_TREE`.
    pub fn select_event(&mut self, event: SystemSoundEvent) {
        self.selected_event = event;
        self.sync_controls();
    }

    /// Assigns a custom sound file path to the currently selected event.
    pub fn set_selected_event_sound(&mut self, path: &str) {
        self.staged_catalog
            .set_app_event_sound(".Default", self.selected_event.alias_name(), path);
        self.dirty = true;
        self.sync_controls();
    }

    /// Saves the staged configuration under a new custom scheme name.
    pub fn save_scheme_as(&mut self, scheme_key: &str, display_name: &str) -> bool {
        if self
            .staged_catalog
            .save_current_as_scheme(scheme_key, display_name)
        {
            self.dirty = true;
            self.sync_controls();
            true
        } else {
            false
        }
    }

    /// Dispatches `WM_INITDIALOG` / `WM_COMMAND` messages to the Sounds dialog controller.
    pub fn dispatch_message(
        &mut self,
        msg: u32,
        wparam: u32,
        sound_sys: &mut WinmmSoundSystem,
    ) -> bool {
        match msg {
            WM_INITDIALOG => {
                self.sync_controls();
                true
            }
            WM_COMMAND => {
                let control_id = wparam & 0xFFFF;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                match (control_id, notify_code) {
                    (IDC_TEST_SOUND_BTN, BN_CLICKED) => {
                        // Preview the staged event sound via WinmmSoundSystem.
                        let saved = sound_sys.catalog.clone();
                        sound_sys.catalog = self.staged_catalog.clone();
                        let ok = sound_sys.PlaySoundW(
                            PlaySoundSource::Str(self.selected_event.alias_name()),
                            0,
                            SND_ALIAS | SND_ASYNC | SND_NODEFAULT | SND_SYSTEM,
                        );
                        sound_sys.catalog = saved;
                        ok
                    }
                    (IDC_PLAY_STARTUP_CHECK, BN_CLICKED) => {
                        self.staged_catalog.play_windows_startup_sound =
                            !self.staged_catalog.play_windows_startup_sound;
                        self.dirty = true;
                        self.sync_controls();
                        true
                    }
                    (IDC_DELETE_SCHEME_BTN, BN_CLICKED) => {
                        let key = self.staged_catalog.active_scheme_key.clone();
                        if self.staged_catalog.delete_scheme(&key) {
                            self.dirty = true;
                            self.sync_controls();
                            true
                        } else {
                            false
                        }
                    }
                    (ID_APPLY_NOW, BN_CLICKED) => {
                        sound_sys.catalog = self.staged_catalog.clone();
                        self.dirty = false;
                        self.sync_controls();
                        true
                    }
                    (IDOK, BN_CLICKED) => {
                        sound_sys.catalog = self.staged_catalog.clone();
                        self.dirty = false;
                        self.accepted = true;
                        self.closed = true;
                        self.sync_controls();
                        true
                    }
                    (IDCANCEL, BN_CLICKED) => {
                        self.staged_catalog = sound_sys.catalog.clone();
                        self.dirty = false;
                        self.accepted = false;
                        self.closed = true;
                        self.sync_controls();
                        true
                    }
                    (IDC_SOUND_SCHEME_COMBO, CBN_SELCHANGE) => {
                        self.dirty = true;
                        self.sync_controls();
                        true
                    }
                    _ => false,
                }
            }
            _ => false,
        }
    }
}

/// Builds a synthetic 48 kHz mono 16-bit WAV tone for tests and callers.
pub fn build_test_tone_wav(freq_hz: f32, duration_ms: u32) -> Vec<u8> {
    let sr = MIXER_SAMPLE_RATE;
    let frames = ((sr as u64) * (duration_ms as u64) / 1000).max(1) as usize;
    let mut mono = Vec::with_capacity(frames);
    for i in 0..frames {
        let phase = TAU * freq_hz * (i as f32) / (sr as f32);
        mono.push(sin_f32(phase) * 0.5);
    }
    let fmt = WaveFormatEx::pcm(sr, 1, 16);
    debug_assert_eq!(fmt.samples_per_sec, MIXER_SAMPLE_RATE);
    encode_wav_pcm16(sr, 1, &mono)
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn to_wide_nul(s: &str) -> Vec<u16> {
        let mut out: Vec<u16> = s.encode_utf16().collect();
        out.push(0);
        out
    }

    #[test]
    fn canonical_events_and_registry_catalog_complete() {
        assert_eq!(SystemSoundEvent::ALL.len(), 19);
        assert_eq!(SoundSchemeProfile::ALL.len(), 8);

        let catalog = SoundSchemeCatalog::for_era(WindowsEra::WinXp);
        assert_eq!(
            catalog.get_registry_value(r"HKCU\AppEvents\Schemes"),
            Some("WindowsXP")
        );
        assert_eq!(
            catalog.get_registry_value(r"HKCU\AppEvents\Schemes\Names\WindowsXP"),
            Some("Windows XP Default")
        );
        assert_eq!(
            catalog.get_registry_value(r"HKCU\AppEvents\Schemes\Names\.None"),
            Some("No Sounds")
        );

        for &ev in SystemSoundEvent::ALL {
            let cur_path = format!(
                r"HKCU\AppEvents\Schemes\Apps\.Default\{}\.Current",
                ev.alias_name()
            );
            let val = catalog
                .get_registry_value(&cur_path)
                .expect("every canonical event must have a .Current registry value");
            if ev.manifest_wav_url(SoundSchemeProfile::WinXp).is_some() {
                assert!(
                    !val.is_empty(),
                    "WinXP manifest-mapped event {} must map to a non-empty WAV path",
                    ev.alias_name()
                );
            } else {
                assert!(
                    val.is_empty(),
                    "WinXP unmapped event {} must be empty",
                    ev.alias_name()
                );
            }

            let label_path = format!(r"HKCU\AppEvents\EventLabels\{}", ev.alias_name());
            assert_eq!(
                catalog.get_registry_value(&label_path),
                Some(ev.display_label())
            );
        }

        let exported = catalog.export_registry_entries();
        assert!(exported.contains_key(r"HKCU\AppEvents\Schemes\Apps\.Default\DeviceConnect\.Current"));
        assert!(exported.contains_key(r"HKCU\AppEvents\Schemes\Apps\.Default\EmptyRecycleBin\.Current"));
    }

    #[test]
    fn embedded_manifest_matches_all_67_real_wav_files() {
        let manifest = WindowsSoundManifest::embedded();
        assert_eq!(manifest.schema_version, 1);
        assert_eq!(manifest.total_files, 67);
        assert_eq!(manifest.total_bytes, 7_539_038);
        assert_eq!(manifest.files.len(), 67);
        assert_eq!(manifest.editions.len(), 11);

        for edition in [
            "win31", "win95", "win98", "winme", "winnt4", "win2k", "winxp", "win7", "win81",
            "win10", "win11",
        ] {
            let ev_map = manifest
                .editions
                .get(edition)
                .unwrap_or_else(|| panic!("missing edition {edition}"));
            assert!(
                !ev_map.is_empty(),
                "edition {edition} must have sound mappings"
            );
            for (ev_key, url) in ev_map {
                let rel = WindowsSoundManifest::normalize_rel_path(url);
                assert!(
                    manifest.files.contains_key(&rel),
                    "edition {edition} event {ev_key} points to missing file {rel}"
                );
            }
        }

        #[cfg(not(target_arch = "wasm32"))]
        {
            let root = default_sound_pack_root()
                .expect("public/sounds/windows-real directory must be discoverable");
            for (rel_path, meta) in &manifest.files {
                let full_path = root.join(rel_path);
                let raw = std::fs::read(&full_path)
                    .unwrap_or_else(|e| panic!("failed to read {}: {e}", full_path.display()));
                assert_eq!(
                    raw.len() as u64,
                    meta.bytes,
                    "byte size mismatch for {rel_path}"
                );
                let normalized = normalize_wav_to_pcm16(&raw)
                    .unwrap_or_else(|e| panic!("failed to normalize {rel_path}: {e:?}"));
                let parsed = parse_wav(&normalized)
                    .unwrap_or_else(|e| panic!("failed to parse {rel_path}: {e:?}"));
                assert!(
                    !parsed.samples.is_empty(),
                    "decoded PCM for {rel_path} must be non-empty"
                );
                assert!(
                    pcm_rms(&parsed.samples) > 0.001,
                    "decoded PCM for {rel_path} must be audible"
                );
            }
        }
    }

    #[test]
    fn registry_mutations_and_custom_scheme_lifecycle() {
        let mut catalog = SoundSchemeCatalog::new(SoundSchemeProfile::Win7);
        let custom_path = r"C:\Windows\Media\custom_ding.wav";
        assert!(catalog.set_registry_value(
            r"HKEY_CURRENT_USER\AppEvents\Schemes\Apps\.Default\SystemDefault\.Current",
            custom_path
        ));
        assert_eq!(
            catalog.get_registry_value(
                r"HKCU\AppEvents\Schemes\Apps\.Default\SystemDefault\.Current"
            ),
            Some(custom_path)
        );

        assert!(catalog.save_current_as_scheme("RetroCustom", "Retro Custom"));
        assert_eq!(catalog.active_scheme_key, "RetroCustom");

        // Built-in schemes cannot be deleted.
        assert!(!catalog.delete_scheme("Windows7"));
        assert!(!catalog.delete_scheme(".None"));
        assert!(!catalog.delete_scheme(".Default"));

        // Switch to No Sounds and verify every event is empty.
        assert!(catalog.apply_scheme_key(".None"));
        assert_eq!(catalog.active_profile, SoundSchemeProfile::NoSounds);
        for &ev in SystemSoundEvent::ALL {
            let p = format!(
                r"HKCU\AppEvents\Schemes\Apps\.Default\{}\.Current",
                ev.alias_name()
            );
            assert_eq!(catalog.get_registry_value(&p), Some(""));
        }

        // Switch back to saved custom scheme and verify custom path restored.
        assert!(catalog.apply_scheme_key("RetroCustom"));
        assert_eq!(
            catalog.get_registry_value(
                r"HKCU\AppEvents\Schemes\Apps\.Default\SystemDefault\.Current"
            ),
            Some(custom_path)
        );

        // Delete custom scheme succeeds.
        assert!(catalog.delete_scheme("RetroCustom"));
        assert!(catalog
            .get_registry_value(r"HKCU\AppEvents\Schemes\Names\RetroCustom")
            .is_none());
    }

    #[test]
    fn manifest_wav_loading_deterministic_and_distinct_across_eras() {
        for &prof in SoundSchemeProfile::ALL {
            if prof.is_silent() {
                assert!(synthesize_event_pcm(prof, SystemSoundEvent::SystemDefault).is_empty());
                assert!(synthesize_event_wav(prof, SystemSoundEvent::SystemDefault).is_empty());
                continue;
            }
            for &ev in SystemSoundEvent::ALL {
                let mapped = ev.manifest_wav_url(prof).is_some();
                let pcm_a = synthesize_event_pcm(prof, ev);
                let pcm_b = synthesize_event_pcm(prof, ev);
                assert_eq!(pcm_a, pcm_b, "manifest WAV decode must be deterministic");
                if mapped {
                    assert!(
                        !pcm_a.is_empty(),
                        "mapped event {:?}/{:?} must decode to non-empty PCM",
                        prof,
                        ev
                    );
                    assert_eq!(pcm_a.len() % MIXER_CHANNELS, 0);
                    let rms = pcm_rms(&pcm_a);
                    assert!(
                        rms > 0.001 && rms < 1.0,
                        "event {:?}/{:?} RMS out of audible bounds: {}",
                        prof,
                        ev,
                        rms
                    );
                } else {
                    assert!(
                        pcm_a.is_empty(),
                        "unmapped event {:?}/{:?} must be silent",
                        prof,
                        ev
                    );
                }
            }
        }

        // Distinct eras load distinct authentic Microsoft startup WAV assets.
        let w95_start =
            synthesize_event_wav(SoundSchemeProfile::Win95, SystemSoundEvent::SystemStart);
        let w98_start =
            synthesize_event_wav(SoundSchemeProfile::Win98, SystemSoundEvent::SystemStart);
        let xp_start =
            synthesize_event_wav(SoundSchemeProfile::WinXp, SystemSoundEvent::SystemStart);
        let w7_start =
            synthesize_event_wav(SoundSchemeProfile::Win7, SystemSoundEvent::SystemStart);
        let w11_start =
            synthesize_event_wav(SoundSchemeProfile::Win11, SystemSoundEvent::SystemStart);
        assert_ne!(w95_start, w98_start);
        assert_ne!(w98_start, xp_start);
        assert_ne!(xp_start, w7_start);
        assert_ne!(w7_start, w11_start);

        let parsed = parse_wav(&w11_start).expect("manifest WAV must parse cleanly");
        assert!(parsed.format.samples_per_sec >= 11_025);
        assert!(parsed.format.channels >= 1);
    }

    #[test]
    fn play_sound_w_alias_alias_id_and_mixer_output() {
        let mut sys = WinmmSoundSystem::for_era(WindowsEra::Win11);

        // PlaySoundW with UTF-16 SND_ALIAS | SND_ASYNC.
        let wide_alias = to_wide_nul("DeviceConnect");
        assert!(sys.PlaySoundW(
            PlaySoundSource::Wide(&wide_alias),
            0,
            SND_ALIAS | SND_ASYNC
        ));
        assert!(sys.is_async_playing());
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::ManifestWav {
                edition: "win11".to_string(),
                rel_path: "win11/hardware-insert.wav".to_string(),
                url: "/sounds/windows-real/win11/hardware-insert.wav".to_string(),
                event: SystemSoundEvent::DeviceConnect,
            })
        );

        let mix = sys.mix_frames(4096);
        assert!(pcm_rms(&mix) > 0.001, "AudioEngine must output audible PCM");

        // PlaySoundW with SND_ALIAS_ID.
        assert!(sys.PlaySoundW(
            PlaySoundSource::AliasId(SND_ALIAS_SYSTEMHAND),
            0,
            SND_ALIAS_ID | SND_SYNC
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::ManifestWav {
                edition: "win11".to_string(),
                rel_path: "win11/foreground.wav".to_string(),
                url: "/sounds/windows-real/win11/foreground.wav".to_string(),
                event: SystemSoundEvent::SystemHand,
            })
        );
        assert!(sys.last_playback.as_ref().unwrap().synchronous);
        let hand_frames = sys.last_playback.as_ref().unwrap().frame_count.min(48_000);
        let hand_mix = sys.mix_frames(hand_frames.max(4096));
        assert!(pcm_rms(&hand_mix) > 0.001);
    }

    #[test]
    fn play_sound_flags_nostop_loop_purge_nodefault_system() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::WinXp);

        // SND_LOOP without SND_ASYNC must fail.
        assert!(!sys.PlaySoundW(
            PlaySoundSource::Str("SystemDefault"),
            0,
            SND_ALIAS | SND_LOOP
        ));
        assert_eq!(
            sys.play_sound_mmresult(
                PlaySoundSource::Str("SystemDefault"),
                0,
                SND_ALIAS | SND_LOOP
            ),
            MmResult::InvalFlag
        );

        // Start a looping async sound.
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("SystemDefault"),
            0,
            SND_ALIAS | SND_ASYNC | SND_LOOP
        ));
        assert!(sys.is_async_playing());

        // SND_NOSTOP refuses to interrupt the active async sound.
        assert!(!sys.PlaySoundW(
            PlaySoundSource::Str("SystemExclamation"),
            0,
            SND_ALIAS | SND_ASYNC | SND_NOSTOP
        ));
        assert_eq!(
            sys.play_sound_mmresult(
                PlaySoundSource::Str("SystemExclamation"),
                0,
                SND_ALIAS | SND_ASYNC | SND_NOSTOP
            ),
            MmResult::WavStillPlaying
        );

        // NULL source / SND_PURGE stops the looping voice.
        assert!(sys.PlaySoundW(PlaySoundSource::None, 0, SND_PURGE));
        assert!(!sys.is_async_playing());

        // Missing alias with SND_NODEFAULT returns false and plays nothing.
        assert!(!sys.PlaySoundW(
            PlaySoundSource::Str("NonExistentEventXYZ"),
            0,
            SND_ALIAS | SND_ASYNC | SND_NODEFAULT
        ));

        // Missing alias without SND_NODEFAULT falls back to SystemDefault.
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("NonExistentEventXYZ"),
            0,
            SND_ALIAS | SND_ASYNC
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::DefaultFallback {
                profile: SoundSchemeProfile::WinXp,
            })
        );

        // SND_SYSTEM respects system_sounds_muted and system_sounds_volume.
        assert!(sys.PlaySoundW(PlaySoundSource::None, 0, SND_PURGE));
        sys.system_sounds_muted = true;
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("SystemAsterisk"),
            0,
            SND_ALIAS | SND_ASYNC | SND_SYSTEM
        ));
        assert!(!sys.is_async_playing());

        sys.system_sounds_muted = false;
        sys.system_sounds_volume = 0.5;
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("SystemAsterisk"),
            0,
            SND_ALIAS | SND_ASYNC | SND_SYSTEM
        ));
        let vid = sys.last_playback.as_ref().unwrap().voice_id.unwrap();
        let voice = sys.engine.voice(vid).unwrap();
        assert!((voice.volume - 0.5).abs() < 1e-4);
    }

    #[test]
    fn play_sound_memory_filename_resource_application_and_ansi() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::Win10);
        let tone_wav = build_test_tone_wav(440.0, 120);

        // SND_MEMORY
        assert!(sys.PlaySoundW(
            PlaySoundSource::Memory(&tone_wav),
            0,
            SND_MEMORY | SND_ASYNC
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::MemoryWav)
        );
        assert!(pcm_rms(&sys.mix_frames(1024)) > 0.05);

        // SND_FILENAME via VFS
        sys.register_wav_file(r"C:\Temp\alert.wav", tone_wav.clone());
        assert!(sys.PlaySoundA(
            Some(b"C:\\Temp\\alert.wav\0"),
            0,
            SND_FILENAME | SND_ASYNC | SND_NODEFAULT
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::FileWav(r"C:\Temp\alert.wav".to_string()))
        );

        // SND_RESOURCE by ID and by name (verifies SND_RESOURCE takes precedence over SND_MEMORY bit)
        sys.register_wave_resource_id(0x0040_0000, 101, tone_wav.clone());
        sys.register_wave_resource_name(0x0040_0000, "IDR_CHIME", tone_wav.clone());
        assert!(sys.PlaySoundW(
            PlaySoundSource::ResourceId(101),
            0x0040_0000,
            SND_RESOURCE | SND_ASYNC | SND_NODEFAULT
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::ResourceWav {
                hmod: 0x0040_0000,
                key: "#101".to_string(),
            })
        );
        assert!(sys.PlaySoundA(
            Some(b"IDR_CHIME\0"),
            0x0040_0000,
            SND_RESOURCE | SND_ASYNC | SND_NODEFAULT
        ));

        // SND_APPLICATION resolves app-specific override first
        sys.current_app_name = "MyApp".to_string();
        sys.catalog
            .set_app_event_sound("MyApp", "CustomPing", r"C:\Temp\alert.wav");
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("CustomPing"),
            0,
            SND_ALIAS | SND_APPLICATION | SND_ASYNC | SND_NODEFAULT
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::FileWav(r"C:\Temp\alert.wav".to_string()))
        );

        // sndPlaySoundW wrapper
        assert!(sys.sndPlaySoundW(PlaySoundSource::Str("SystemNotification"), SND_ASYNC));
        assert!(sys.is_async_playing());
    }

    #[test]
    fn message_beep_all_types_and_no_sounds_scheme() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::Win7);

        for &(u_type, expected_event, expected_rel) in &[
            (MB_OK, SystemSoundEvent::SystemDefault, "win7/default.wav"),
            (
                MB_ICONHAND,
                SystemSoundEvent::SystemHand,
                "win7/critical.wav",
            ),
            (
                MB_ICONQUESTION,
                SystemSoundEvent::SystemQuestion,
                "win7/exclamation.wav",
            ),
            (
                MB_ICONEXCLAMATION,
                SystemSoundEvent::SystemExclamation,
                "win7/exclamation.wav",
            ),
            (
                MB_ICONASTERISK,
                SystemSoundEvent::SystemAsterisk,
                "win7/error.wav",
            ),
        ] {
            assert!(sys.MessageBeep(u_type));
            assert_eq!(
                sys.last_playback.as_ref().map(|r| &r.resolution),
                Some(&PlaybackResolution::ManifestWav {
                    edition: "win7".to_string(),
                    rel_path: expected_rel.to_string(),
                    url: format!("/sounds/windows-real/{expected_rel}"),
                    event: expected_event,
                })
            );
            assert!(pcm_rms(&sys.mix_frames(4096)) > 0.001);
        }

        // 0xFFFFFFFF simple 800 Hz PC speaker beep
        assert!(sys.MessageBeep(MB_SIMPLE_BEEP));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::SimpleBeep800Hz)
        );
        let beep_mix = sys.mix_frames(2048);
        assert!(pcm_rms(&beep_mix) > 0.1);

        // Switch to 'No Sounds' scheme: standard MessageBeep is silent, 0xFFFFFFFF still beeps.
        sys.catalog.apply_profile(SoundSchemeProfile::NoSounds);
        assert!(sys.MessageBeep(MB_ICONEXCLAMATION));
        assert!(matches!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(PlaybackResolution::SilentSchemeEvent(_))
        ));
        assert!(sys.MessageBeep(MB_SIMPLE_BEEP));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::SimpleBeep800Hz)
        );

        // SPI_SETBEEP(0) disables MessageBeep globally.
        let (ok, enabled) = sys.SystemParametersInfoBeep(SPI_SETBEEP, 0);
        assert!(ok && !enabled);
        assert!(sys.PlaySoundW(PlaySoundSource::None, 0, SND_PURGE));
        assert!(sys.MessageBeep(MB_SIMPLE_BEEP));
        assert!(!sys.is_async_playing());
    }

    #[test]
    fn mmsys_sounds_dialog_tree_and_command_flow() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::WinXp);
        let mut dlg = SoundsCplDialogState::open(&sys, 0x1000);

        assert_eq!(dlg.tree.dialog_res_id, DLG_MMSYS_SOUNDS);
        assert_eq!(dlg.tree.children.len(), MMSYS_SOUNDS_CONTROLS.len());
        assert!(dlg.dispatch_message(WM_INITDIALOG, 0, &mut sys));

        // Select DeviceDisconnect and press Test (loads win2k/hardware-remove.wav).
        dlg.select_event(SystemSoundEvent::DeviceDisconnect);
        assert!(dlg.dispatch_message(
            WM_COMMAND,
            IDC_TEST_SOUND_BTN | ((BN_CLICKED as u32) << 16),
            &mut sys
        ));
        assert!(sys.is_async_playing());

        // Switch scheme to Windows11, toggle startup sound, and Apply.
        assert!(dlg.select_scheme("Windows11"));
        assert!(dlg.dirty);
        assert!(dlg.dispatch_message(
            WM_COMMAND,
            IDC_PLAY_STARTUP_CHECK | ((BN_CLICKED as u32) << 16),
            &mut sys
        ));
        assert!(dlg.dispatch_message(
            WM_COMMAND,
            ID_APPLY_NOW | ((BN_CLICKED as u32) << 16),
            &mut sys
        ));
        assert!(!dlg.dirty);
        assert_eq!(sys.catalog.active_profile, SoundSchemeProfile::Win11);
        assert!(!sys.catalog.play_windows_startup_sound);

        // With Play Windows Startup sound unchecked, SystemStart is silent.
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("SystemStart"),
            0,
            SND_ALIAS | SND_ASYNC
        ));
        assert!(matches!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(PlaybackResolution::SilentSchemeEvent(_))
        ));

        // Cancel discards unsaved staged changes.
        assert!(dlg.select_scheme(".None"));
        assert!(dlg.dispatch_message(
            WM_COMMAND,
            IDCANCEL | ((BN_CLICKED as u32) << 16),
            &mut sys
        ));
        assert!(dlg.closed && !dlg.accepted);
        assert_eq!(sys.catalog.active_profile, SoundSchemeProfile::Win11);
    }

    #[test]
    fn async_voice_drains_and_allows_subsequent_nostop_and_i16_mix() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::Win98);

        // Win98 MenuPopup is win98/nav-click.wav (authentic MS-ADPCM short click, ~44 ms).
        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("MenuPopup"),
            0,
            SND_ALIAS | SND_ASYNC
        ));
        assert!(sys.is_async_playing());
        assert!(!sys.PlaySoundW(
            PlaySoundSource::Str("SystemDefault"),
            0,
            SND_ALIAS | SND_ASYNC | SND_NOSTOP
        ));

        // Drain 4096 frames via mix_frames_i16; voice finishes and SND_NOSTOP now succeeds.
        let i16_samples = sys.mix_frames_i16(4096);
        assert_eq!(i16_samples.len(), 4096 * MIXER_CHANNELS);
        assert!(i16_samples.iter().any(|&s| s.abs() > 100));
        assert!(!sys.is_async_playing());

        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("SystemDefault"),
            0,
            SND_ALIAS | SND_ASYNC | SND_NOSTOP
        ));
        assert!(sys.is_async_playing());
    }

    #[test]
    fn corrupt_memory_wav_and_systemroot_filename_expansion() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::Win98);
        let corrupt = b"NOT_A_WAV_HEADER";

        // Corrupt SND_MEMORY with SND_NODEFAULT returns false.
        assert!(!sys.PlaySoundW(
            PlaySoundSource::Memory(corrupt),
            0,
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT
        ));

        // Corrupt SND_MEMORY without SND_NODEFAULT falls back to SystemDefault.
        assert!(sys.PlaySoundW(
            PlaySoundSource::Memory(corrupt),
            0,
            SND_MEMORY | SND_ASYNC
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::DefaultFallback {
                profile: SoundSchemeProfile::Win98,
            })
        );

        // %SystemRoot%\Media\<known file> resolves via the real manifest catalog.
        assert!(sys.sndPlaySoundA(
            Some(b"%SystemRoot%\\Media\\Windows Hardware Insert.wav\0"),
            SND_ASYNC | SND_NODEFAULT
        ));
        assert!(matches!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(PlaybackResolution::ManifestWav {
                event: SystemSoundEvent::DeviceConnect,
                ..
            })
        ));
    }

    #[test]
    fn preloaded_manifest_wav_works_without_disk_sound_pack() {
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::Win7);
        #[cfg(not(target_arch = "wasm32"))]
        sys.set_sound_pack_root(None);

        let custom_wav = build_test_tone_wav(523.25, 80);
        sys.register_manifest_wav("/sounds/windows-real/win7/default.wav", custom_wav);

        assert!(sys.PlaySoundW(
            PlaySoundSource::Str("SystemDefault"),
            0,
            SND_ALIAS | SND_ASYNC | SND_NODEFAULT
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::ManifestWav {
                edition: "win7".to_string(),
                rel_path: "win7/default.wav".to_string(),
                url: "/sounds/windows-real/win7/default.wav".to_string(),
                event: SystemSoundEvent::SystemDefault,
            })
        );
        assert!(pcm_rms(&sys.mix_frames(1024)) > 0.05);
    }
}
