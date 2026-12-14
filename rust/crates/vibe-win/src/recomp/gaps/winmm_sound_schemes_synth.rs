//! Windows System Sound Schemes (`HKCU\AppEvents\Schemes\...`), `mmsys.cpl`
//! Sounds property sheet dialog, `winmm.dll` (`PlaySoundW`, `PlaySoundA`,
//! `sndPlaySoundW`, `sndPlaySoundA`), and `user32.dll` (`MessageBeep`) with
//! deterministic 48 kHz stereo procedural PCM/WAV synthesis.
//!
//! Routes all synthesized and decoded audio through
//! `crate::win_media_net_full::audio_mixer::AudioEngine` and bridges status
//! codes to `crate::multimedia::mf_winmm::MmResult`.

#![forbid(unsafe_code)]
#![allow(non_snake_case)]

use std::collections::BTreeMap;

use crate::multimedia::mf_winmm::MmResult;
use crate::recomp::{
    DialogBaseUnits, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};
use crate::win32k::WindowsEra;
use crate::win_media_net_full::audio_mixer::{
    AudioEngine, AudioError, MIXER_CHANNELS, MIXER_SAMPLE_RATE, VoiceId, WaveFormatEx,
    encode_wav_pcm16, midi_note_to_hz, parse_wav, pow2_f32, sin_f32,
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

    /// Authentic Windows `%SystemRoot%\Media\<file>.wav` path for each era profile.
    /// Returns `""` for `SoundSchemeProfile::NoSounds`.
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
                Self::WindowsLogoff => r"C:\Windows\Media\tada.wav",
                Self::Minimize => r"C:\Windows\Media\win95_minimize.wav",
                Self::Maximize => r"C:\Windows\Media\win95_maximize.wav",
                Self::MenuPopup => r"C:\Windows\Media\win95_menupopup.wav",
                Self::MenuCommand => r"C:\Windows\Media\win95_menucommand.wav",
                Self::SystemNotification => r"C:\Windows\Media\notify.wav",
                Self::DeviceConnect => r"C:\Windows\Media\win95_devconnect.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\win95_devdisconnect.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\recycle.wav",
                Self::Open => r"C:\Windows\Media\win95_open.wav",
                Self::Close => r"C:\Windows\Media\win95_close.wav",
            },
            SoundSchemeProfile::Win98 => match self {
                Self::SystemDefault => r"C:\Windows\Media\ding.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\chord.wav",
                Self::SystemExclamation => r"C:\Windows\Media\chimes.wav",
                Self::SystemHand => r"C:\Windows\Media\chord.wav",
                Self::SystemQuestion => r"C:\Windows\Media\chord.wav",
                Self::SystemStart => r"C:\Windows\Media\logon98.wav",
                Self::SystemExit => r"C:\Windows\Media\logoff98.wav",
                Self::WindowsLogon => r"C:\Windows\Media\logon98.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\logoff98.wav",
                Self::Minimize => r"C:\Windows\Media\win98_minimize.wav",
                Self::Maximize => r"C:\Windows\Media\win98_maximize.wav",
                Self::MenuPopup => r"C:\Windows\Media\win98_menupopup.wav",
                Self::MenuCommand => r"C:\Windows\Media\win98_menucommand.wav",
                Self::SystemNotification => r"C:\Windows\Media\notify.wav",
                Self::DeviceConnect => r"C:\Windows\Media\win98_devconnect.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\win98_devdisconnect.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\recycle.wav",
                Self::Open => r"C:\Windows\Media\win98_open.wav",
                Self::Close => r"C:\Windows\Media\win98_close.wav",
            },
            SoundSchemeProfile::WinXp => match self {
                Self::SystemDefault => r"C:\Windows\Media\Windows XP Ding.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\Windows XP Error.wav",
                Self::SystemExclamation => r"C:\Windows\Media\Windows XP Exclamation.wav",
                Self::SystemHand => r"C:\Windows\Media\Windows XP Critical Stop.wav",
                Self::SystemQuestion => r"C:\Windows\Media\Windows XP Exclamation.wav",
                Self::SystemStart => r"C:\Windows\Media\Windows XP Startup.wav",
                Self::SystemExit => r"C:\Windows\Media\Windows XP Shutdown.wav",
                Self::WindowsLogon => r"C:\Windows\Media\Windows XP Logon Sound.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\Windows XP Logoff Sound.wav",
                Self::Minimize => r"C:\Windows\Media\Windows XP Minimize.wav",
                Self::Maximize => r"C:\Windows\Media\Windows XP Restore.wav",
                Self::MenuPopup => r"C:\Windows\Media\Windows XP Pop-up Blocked.wav",
                Self::MenuCommand => r"C:\Windows\Media\Windows XP Menu Command.wav",
                Self::SystemNotification => r"C:\Windows\Media\Windows XP Balloon.wav",
                Self::DeviceConnect => r"C:\Windows\Media\Windows XP Hardware Insert.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\Windows XP Hardware Remove.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\Windows XP Recycle.wav",
                Self::Open => r"C:\Windows\Media\Windows XP Start.wav",
                Self::Close => r"C:\Windows\Media\Windows XP Battery Low.wav",
            },
            SoundSchemeProfile::WinVista | SoundSchemeProfile::Win7 => match self {
                Self::SystemDefault => r"C:\Windows\Media\Windows Ding.wav",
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
                Self::MenuPopup => r"C:\Windows\Media\Windows Navigation Start.wav",
                Self::MenuCommand => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::SystemNotification => r"C:\Windows\Media\Windows Balloon.wav",
                Self::DeviceConnect => r"C:\Windows\Media\Windows Hardware Insert.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\Windows Hardware Remove.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\Windows Recycle.wav",
                Self::Open => r"C:\Windows\Media\Windows Navigation Start.wav",
                Self::Close => r"C:\Windows\Media\Windows Pop-up Blocked.wav",
            },
            SoundSchemeProfile::Win10 | SoundSchemeProfile::Win11 => match self {
                Self::SystemDefault => r"C:\Windows\Media\Windows Background.wav",
                Self::SystemAsterisk => r"C:\Windows\Media\Windows Background.wav",
                Self::SystemExclamation => r"C:\Windows\Media\Windows Foreground.wav",
                Self::SystemHand => r"C:\Windows\Media\Windows Critical Stop.wav",
                Self::SystemQuestion => r"C:\Windows\Media\Windows Foreground.wav",
                Self::SystemStart => r"C:\Windows\Media\Windows Startup.wav",
                Self::SystemExit => r"C:\Windows\Media\Windows Shutdown.wav",
                Self::WindowsLogon => r"C:\Windows\Media\Windows Logon.wav",
                Self::WindowsLogoff => r"C:\Windows\Media\Windows Logoff.wav",
                Self::Minimize => r"C:\Windows\Media\Windows Minimize.wav",
                Self::Maximize => r"C:\Windows\Media\Windows Restore.wav",
                Self::MenuPopup => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::MenuCommand => r"C:\Windows\Media\Windows Menu Command.wav",
                Self::SystemNotification => r"C:\Windows\Media\Windows Notify System Generic.wav",
                Self::DeviceConnect => r"C:\Windows\Media\Windows Hardware Insert.wav",
                Self::DeviceDisconnect => r"C:\Windows\Media\Windows Hardware Remove.wav",
                Self::EmptyRecycleBin => r"C:\Windows\Media\Windows Recycle.wav",
                Self::Open => r"C:\Windows\Media\Windows Navigation Start.wav",
                Self::Close => r"C:\Windows\Media\Windows Pop-up Blocked.wav",
            },
        }
    }

    /// Maps a well-known Windows media filename (case-insensitive basename) back
    /// to its canonical `SystemSoundEvent` for `SND_FILENAME` fallback synthesis.
    pub fn from_media_filename(path: &str) -> Option<Self> {
        let base = path
            .rsplit(|c| c == '\\' || c == '/')
            .next()
            .unwrap_or(path)
            .trim()
            .to_ascii_lowercase();
        match base.as_str() {
            "ding.wav" | "windows xp ding.wav" | "windows ding.wav" | "windows background.wav" => {
                Some(Self::SystemDefault)
            }
            "windows xp error.wav" | "windows error.wav" => Some(Self::SystemAsterisk),
            "chord.wav"
            | "windows xp exclamation.wav"
            | "windows exclamation.wav"
            | "windows foreground.wav" => Some(Self::SystemExclamation),
            "windows xp critical stop.wav" | "windows critical stop.wav" => Some(Self::SystemHand),
            "the microsoft sound.wav"
            | "logon98.wav"
            | "windows xp startup.wav"
            | "windows startup.wav" => Some(Self::SystemStart),
            "chimes.wav"
            | "logoff98.wav"
            | "windows xp shutdown.wav"
            | "windows shutdown.wav" => Some(Self::SystemExit),
            "windows xp logon sound.wav" | "windows logon sound.wav" | "windows logon.wav" => {
                Some(Self::WindowsLogon)
            }
            "tada.wav"
            | "windows xp logoff sound.wav"
            | "windows logoff sound.wav"
            | "windows logoff.wav" => Some(Self::WindowsLogoff),
            "win95_minimize.wav"
            | "win98_minimize.wav"
            | "windows xp minimize.wav"
            | "windows minimize.wav" => Some(Self::Minimize),
            "win95_maximize.wav"
            | "win98_maximize.wav"
            | "windows xp restore.wav"
            | "windows restore.wav" => Some(Self::Maximize),
            "win95_menupopup.wav"
            | "win98_menupopup.wav"
            | "windows xp pop-up blocked.wav"
            | "windows pop-up blocked.wav" => Some(Self::MenuPopup),
            "win95_menucommand.wav"
            | "win98_menucommand.wav"
            | "windows xp menu command.wav"
            | "windows menu command.wav" => Some(Self::MenuCommand),
            "notify.wav"
            | "windows xp balloon.wav"
            | "windows balloon.wav"
            | "windows notify system generic.wav" => Some(Self::SystemNotification),
            "win95_devconnect.wav"
            | "win98_devconnect.wav"
            | "windows xp hardware insert.wav"
            | "windows hardware insert.wav" => Some(Self::DeviceConnect),
            "win95_devdisconnect.wav"
            | "win98_devdisconnect.wav"
            | "windows xp hardware remove.wav"
            | "windows hardware remove.wav" => Some(Self::DeviceDisconnect),
            "recycle.wav" | "windows xp recycle.wav" | "windows recycle.wav" => {
                Some(Self::EmptyRecycleBin)
            }
            "win95_open.wav"
            | "win98_open.wav"
            | "windows xp start.wav"
            | "windows navigation start.wav" => Some(Self::Open),
            "win95_close.wav" | "win98_close.wav" | "windows xp battery low.wav" => {
                Some(Self::Close)
            }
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
// Deterministic 48 kHz Stereo Procedural PCM / WAV Synthesizer
// ============================================================================

const TAU: f32 = core::f32::consts::TAU;

#[derive(Debug, Clone, Copy)]
enum SynthOsc {
    Sine,
    Triangle,
    SoftSquare,
    FmBell { ratio: f32, mod_index: f32 },
    WarmPad { detune_ratio: f32 },
    GlassyMarimba,
    NoiseBurst { seed: u32 },
}

#[derive(Debug, Clone, Copy)]
struct AdsrEnvelope {
    attack_s: f32,
    decay_s: f32,
    sustain_level: f32,
    release_s: f32,
}

impl AdsrEnvelope {
    fn sample(self, t: f32, duration_s: f32) -> f32 {
        if t < 0.0 || t >= duration_s {
            return 0.0;
        }
        let release_start = (duration_s - self.release_s).max(0.0);
        let env = if t < self.attack_s && self.attack_s > 0.0 {
            t / self.attack_s
        } else if t < self.attack_s + self.decay_s && self.decay_s > 0.0 {
            let dt = (t - self.attack_s) / self.decay_s;
            1.0 - (1.0 - self.sustain_level) * dt
        } else {
            self.sustain_level
        };

        if t >= release_start && self.release_s > 0.0 {
            let rt = (t - release_start) / self.release_s;
            env * (1.0 - rt).clamp(0.0, 1.0)
        } else {
            env
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct SynthNote {
    start_s: f32,
    duration_s: f32,
    freq_hz: f32,
    end_freq_hz: f32,
    gain: f32,
    pan: f32,
    osc: SynthOsc,
    env: AdsrEnvelope,
}

#[derive(Debug, Clone, Copy)]
struct EraTimbre {
    transpose_semitones: f32,
    primary_osc: SynthOsc,
    chime_osc: SynthOsc,
    pad_osc: SynthOsc,
    stereo_width: f32,
    reverb_mix: f32,
    decay_scale: f32,
}

fn era_timbre(profile: SoundSchemeProfile) -> EraTimbre {
    match profile {
        SoundSchemeProfile::Win95 => EraTimbre {
            transpose_semitones: -2.0,
            primary_osc: SynthOsc::FmBell {
                ratio: 2.0,
                mod_index: 1.6,
            },
            chime_osc: SynthOsc::WarmPad {
                detune_ratio: 1.006,
            },
            pad_osc: SynthOsc::WarmPad {
                detune_ratio: 1.008,
            },
            stereo_width: 0.35,
            reverb_mix: 0.24,
            decay_scale: 1.15,
        },
        SoundSchemeProfile::Win98 => EraTimbre {
            transpose_semitones: -1.0,
            primary_osc: SynthOsc::FmBell {
                ratio: 3.0,
                mod_index: 1.4,
            },
            chime_osc: SynthOsc::FmBell {
                ratio: 2.0,
                mod_index: 1.2,
            },
            pad_osc: SynthOsc::WarmPad {
                detune_ratio: 1.005,
            },
            stereo_width: 0.40,
            reverb_mix: 0.22,
            decay_scale: 1.08,
        },
        SoundSchemeProfile::WinXp => EraTimbre {
            transpose_semitones: 0.0,
            primary_osc: SynthOsc::FmBell {
                ratio: 2.0,
                mod_index: 0.95,
            },
            chime_osc: SynthOsc::GlassyMarimba,
            pad_osc: SynthOsc::WarmPad {
                detune_ratio: 1.004,
            },
            stereo_width: 0.45,
            reverb_mix: 0.20,
            decay_scale: 1.0,
        },
        SoundSchemeProfile::WinVista => EraTimbre {
            transpose_semitones: 1.0,
            primary_osc: SynthOsc::GlassyMarimba,
            chime_osc: SynthOsc::FmBell {
                ratio: 2.756,
                mod_index: 0.75,
            },
            pad_osc: SynthOsc::WarmPad {
                detune_ratio: 1.003,
            },
            stereo_width: 0.55,
            reverb_mix: 0.28,
            decay_scale: 1.12,
        },
        SoundSchemeProfile::Win7 => EraTimbre {
            transpose_semitones: 2.0,
            primary_osc: SynthOsc::GlassyMarimba,
            chime_osc: SynthOsc::GlassyMarimba,
            pad_osc: SynthOsc::WarmPad {
                detune_ratio: 1.0025,
            },
            stereo_width: 0.50,
            reverb_mix: 0.22,
            decay_scale: 0.96,
        },
        SoundSchemeProfile::Win10 => EraTimbre {
            transpose_semitones: 0.0,
            primary_osc: SynthOsc::Triangle,
            chime_osc: SynthOsc::Sine,
            pad_osc: SynthOsc::Triangle,
            stereo_width: 0.30,
            reverb_mix: 0.14,
            decay_scale: 0.85,
        },
        SoundSchemeProfile::Win11 => EraTimbre {
            transpose_semitones: 3.0,
            primary_osc: SynthOsc::Sine,
            chime_osc: SynthOsc::GlassyMarimba,
            pad_osc: SynthOsc::WarmPad {
                detune_ratio: 1.002,
            },
            stereo_width: 0.42,
            reverb_mix: 0.18,
            decay_scale: 0.92,
        },
        SoundSchemeProfile::NoSounds => EraTimbre {
            transpose_semitones: 0.0,
            primary_osc: SynthOsc::Sine,
            chime_osc: SynthOsc::Sine,
            pad_osc: SynthOsc::Sine,
            stereo_width: 0.0,
            reverb_mix: 0.0,
            decay_scale: 1.0,
        },
    }
}

#[inline]
fn shifted_midi_hz(midi_note: u8, semitone_shift: f32) -> f32 {
    midi_note_to_hz(midi_note) * pow2_f32(semitone_shift / 12.0)
}

#[inline]
fn xorshift32(state: &mut u32) -> f32 {
    let mut x = *state;
    if x == 0 {
        x = 0x6D2B_79F5;
    }
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *state = x;
    ((x as f32) / (u32::MAX as f32)) * 2.0 - 1.0
}

fn eval_osc(osc: SynthOsc, phase: f32, t: f32, noise_state: &mut u32) -> f32 {
    match osc {
        SynthOsc::Sine => sin_f32(phase),
        SynthOsc::Triangle => {
            let p = (phase / TAU) - ((phase / TAU) as i32 as f32);
            let frac = if p < 0.0 { p + 1.0 } else { p };
            if frac < 0.25 {
                frac * 4.0
            } else if frac < 0.75 {
                2.0 - frac * 4.0
            } else {
                frac * 4.0 - 4.0
            }
        }
        SynthOsc::SoftSquare => {
            let s1 = sin_f32(phase);
            let s3 = sin_f32(phase * 3.0) * 0.28;
            let s5 = sin_f32(phase * 5.0) * 0.12;
            (s1 + s3 + s5) * 0.78
        }
        SynthOsc::FmBell { ratio, mod_index } => {
            let mod_decay = pow2_f32(-t * 5.5);
            let modulator = sin_f32(phase * ratio) * mod_index * mod_decay;
            sin_f32(phase + modulator) * 0.82 + sin_f32(phase * 2.0) * 0.18 * mod_decay
        }
        SynthOsc::WarmPad { detune_ratio } => {
            let a = sin_f32(phase);
            let b = sin_f32(phase * detune_ratio);
            let c = sin_f32(phase * 2.0) * 0.24;
            let d = sin_f32(phase * 0.5) * 0.22;
            (a + b + c + d) * 0.42
        }
        SynthOsc::GlassyMarimba => {
            let overtone_decay = pow2_f32(-t * 8.0);
            let fundamental = sin_f32(phase);
            let fourth = sin_f32(phase * 4.0) * 0.22 * overtone_decay;
            let second = sin_f32(phase * 2.0) * 0.15 * overtone_decay;
            (fundamental + second + fourth) * 0.85
        }
        SynthOsc::NoiseBurst { .. } => {
            let white = xorshift32(noise_state);
            let mod_env = 0.55 + 0.45 * sin_f32(phase * 0.25);
            white * mod_env
        }
    }
}

fn render_notes(notes: &[SynthNote], total_s: f32, reverb_mix: f32) -> Vec<f32> {
    let sr = MIXER_SAMPLE_RATE as f32;
    let total_frames = ((total_s * sr) as usize).max(1);
    let mut stereo = vec![0.0f32; total_frames * MIXER_CHANNELS];

    for note in notes {
        let start_frame = ((note.start_s * sr) as usize).min(total_frames);
        let dur_frames = ((note.duration_s * sr) as usize).max(1);
        let end_frame = (start_frame + dur_frames).min(total_frames);

        let pan = note.pan.clamp(-1.0, 1.0);
        let gain_l = note.gain * (0.5 * (1.0 - pan)).sqrt();
        let gain_r = note.gain * (0.5 * (1.0 + pan)).sqrt();

        let mut phase = 0.0f32;
        let mut noise_state = match note.osc {
            SynthOsc::NoiseBurst { seed } => seed,
            _ => 0x1234_5678,
        };
        let mut lp_state = 0.0f32;

        for frame in start_frame..end_frame {
            let local_frame = frame - start_frame;
            let t = (local_frame as f32) / sr;
            let frac = (t / note.duration_s).clamp(0.0, 1.0);
            let freq = note.freq_hz + (note.end_freq_hz - note.freq_hz) * frac;
            phase += TAU * freq / sr;

            let env = note.env.sample(t, note.duration_s);
            let mut raw = eval_osc(note.osc, phase, t, &mut noise_state);
            if matches!(note.osc, SynthOsc::NoiseBurst { .. }) {
                // Simple 1-pole low-pass + high-pass shaping for paper crumple texture.
                lp_state += 0.22 * (raw - lp_state);
                raw = lp_state * 0.85 + raw * 0.15;
            }
            let sample = raw * env;
            stereo[frame * 2] += sample * gain_l;
            stereo[frame * 2 + 1] += sample * gain_r;
        }
    }

    // Deterministic short stereo diffuser for chimes and fanfares.
    if reverb_mix > 0.001 && total_frames > 2400 {
        let tap_l = 1392usize; // 29 ms at 48 kHz
        let tap_r = 1776usize; // 37 ms at 48 kHz
        let mut wet = vec![0.0f32; stereo.len()];
        for f in 0..total_frames {
            let mut wl = 0.0f32;
            let mut wr = 0.0f32;
            if f >= tap_l {
                wl += stereo[(f - tap_l) * 2 + 1] * 0.55;
            }
            if f >= tap_r {
                wr += stereo[(f - tap_r) * 2] * 0.55;
            }
            wet[f * 2] = wl;
            wet[f * 2 + 1] = wr;
        }
        for i in 0..stereo.len() {
            stereo[i] = (stereo[i] + wet[i] * reverb_mix).clamp(-1.0, 1.0);
        }
    } else {
        for s in &mut stereo {
            *s = s.clamp(-1.0, 1.0);
        }
    }

    stereo
}

fn build_event_notes(profile: SoundSchemeProfile, event: SystemSoundEvent) -> (Vec<SynthNote>, f32) {
    let t = era_timbre(profile);
    let ds = t.decay_scale;
    let sw = t.stereo_width;
    let shift = t.transpose_semitones;

    let mut notes = Vec::new();
    let total_s: f32;

    match event {
        SystemSoundEvent::SystemDefault => {
            let f0 = shifted_midi_hz(81, shift); // A5
            let dur = 0.24 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f0,
                end_freq_hz: f0,
                gain: 0.52,
                pan: 0.0,
                osc: t.primary_osc,
                env: AdsrEnvelope {
                    attack_s: 0.004,
                    decay_s: dur * 0.72,
                    sustain_level: 0.08,
                    release_s: dur * 0.24,
                },
            });
            total_s = dur + 0.04;
        }
        SystemSoundEvent::SystemAsterisk => {
            let f1 = shifted_midi_hz(76, shift); // E5
            let f2 = shifted_midi_hz(83, shift); // B5
            let dur = 0.22 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f1,
                end_freq_hz: f1,
                gain: 0.44,
                pan: -sw * 0.5,
                osc: t.chime_osc,
                env: AdsrEnvelope {
                    attack_s: 0.004,
                    decay_s: dur * 0.65,
                    sustain_level: 0.12,
                    release_s: dur * 0.30,
                },
            });
            notes.push(SynthNote {
                start_s: 0.09,
                duration_s: dur * 1.15,
                freq_hz: f2,
                end_freq_hz: f2,
                gain: 0.46,
                pan: sw * 0.5,
                osc: t.chime_osc,
                env: AdsrEnvelope {
                    attack_s: 0.004,
                    decay_s: dur * 0.75,
                    sustain_level: 0.10,
                    release_s: dur * 0.30,
                },
            });
            total_s = 0.09 + dur * 1.15 + 0.05;
        }
        SystemSoundEvent::SystemExclamation => {
            // Iconic alert chord / attention triad.
            let chord = [69u8, 73, 76]; // A4, C#5, E5
            let dur = 0.36 * ds;
            for (idx, &midi) in chord.iter().enumerate() {
                let f = shifted_midi_hz(midi, shift);
                let pan = ((idx as f32) - 1.0) * sw * 0.6;
                notes.push(SynthNote {
                    start_s: (idx as f32) * 0.018,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f,
                    gain: 0.34,
                    pan,
                    osc: t.primary_osc,
                    env: AdsrEnvelope {
                        attack_s: 0.003,
                        decay_s: dur * 0.68,
                        sustain_level: 0.14,
                        release_s: dur * 0.25,
                    },
                });
            }
            total_s = dur + 0.08;
        }
        SystemSoundEvent::SystemHand => {
            // Critical Stop: unmistakable low dissonant double-thud.
            let dur = 0.32 * ds;
            let low_a = shifted_midi_hz(45, shift * 0.5); // A2
            let low_b = shifted_midi_hz(51, shift * 0.5); // Eb3 (tritone)
            let mid = shifted_midi_hz(57, shift * 0.5); // A3
            for &(f, g, p, start) in &[
                (low_a, 0.48, -sw * 0.3, 0.0),
                (low_b, 0.36, sw * 0.3, 0.0),
                (mid, 0.28, 0.0, 0.012),
            ] {
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f * 0.96,
                    gain: g,
                    pan: p,
                    osc: SynthOsc::SoftSquare,
                    env: AdsrEnvelope {
                        attack_s: 0.003,
                        decay_s: dur * 0.60,
                        sustain_level: 0.10,
                        release_s: dur * 0.30,
                    },
                });
            }
            total_s = dur + 0.06;
        }
        SystemSoundEvent::SystemQuestion => {
            // Rising interrogative interval (C5 -> G5).
            let f1 = shifted_midi_hz(72, shift);
            let f2 = shifted_midi_hz(79, shift);
            let dur = 0.20 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f1,
                end_freq_hz: f1 * 1.01,
                gain: 0.42,
                pan: -sw * 0.4,
                osc: t.primary_osc,
                env: AdsrEnvelope {
                    attack_s: 0.005,
                    decay_s: dur * 0.65,
                    sustain_level: 0.15,
                    release_s: dur * 0.25,
                },
            });
            notes.push(SynthNote {
                start_s: 0.11,
                duration_s: dur * 1.15,
                freq_hz: f2,
                end_freq_hz: f2 * 1.02,
                gain: 0.45,
                pan: sw * 0.4,
                osc: t.chime_osc,
                env: AdsrEnvelope {
                    attack_s: 0.005,
                    decay_s: dur * 0.75,
                    sustain_level: 0.12,
                    release_s: dur * 0.25,
                },
            });
            total_s = 0.11 + dur * 1.15 + 0.05;
        }
        SystemSoundEvent::SystemStart | SystemSoundEvent::WindowsLogon => {
            // Era-specific iconic startup / logon chime progression.
            let is_logon = matches!(event, SystemSoundEvent::WindowsLogon);
            let progression: &[(u8, f32, f32)] = match profile {
                SoundSchemeProfile::Win95 => &[
                    (58, 0.00, 0.72),
                    (65, 0.08, 0.68),
                    (70, 0.18, 0.64),
                    (74, 0.30, 0.58),
                    (77, 0.42, 0.52),
                ],
                SoundSchemeProfile::Win98 => &[
                    (60, 0.00, 0.45),
                    (67, 0.12, 0.45),
                    (72, 0.24, 0.50),
                    (76, 0.36, 0.52),
                ],
                SoundSchemeProfile::WinXp => &[
                    (75, 0.00, 0.32), // Eb5
                    (70, 0.16, 0.28), // Bb4
                    (65, 0.32, 0.30), // F4
                    (70, 0.48, 0.44), // Bb4
                    (75, 0.52, 0.44), // Eb5 shimmer
                ],
                SoundSchemeProfile::WinVista | SoundSchemeProfile::Win7 => &[
                    (66, 0.00, 0.34), // F#4
                    (71, 0.14, 0.34), // B4
                    (73, 0.28, 0.36), // C#5
                    (78, 0.42, 0.48), // F#5
                ],
                SoundSchemeProfile::Win10 | SoundSchemeProfile::Win11 => &[
                    (65, 0.00, 0.36), // F4
                    (69, 0.12, 0.36), // A4
                    (72, 0.24, 0.38), // C5
                    (76, 0.36, 0.46), // E5
                ],
                SoundSchemeProfile::NoSounds => &[],
            };

            let extra_shift = if is_logon { 2.0 } else { 0.0 };
            let mut max_end = 0.2f32;
            for (idx, &(midi, start, dur_base)) in progression.iter().enumerate() {
                let dur = dur_base * ds;
                let f = shifted_midi_hz(midi, shift * 0.5 + extra_shift);
                let pan = if idx % 2 == 0 { -sw * 0.55 } else { sw * 0.55 };
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f,
                    gain: 0.32,
                    pan,
                    osc: if idx == 0 { t.pad_osc } else { t.chime_osc },
                    env: AdsrEnvelope {
                        attack_s: 0.014,
                        decay_s: dur * 0.55,
                        sustain_level: 0.26,
                        release_s: dur * 0.35,
                    },
                });
                max_end = max_end.max(start + dur);
            }
            total_s = max_end + 0.08;
        }
        SystemSoundEvent::SystemExit | SystemSoundEvent::WindowsLogoff => {
            // Descending resolution cadence.
            let seq: &[(u8, f32)] = if matches!(event, SystemSoundEvent::WindowsLogoff) {
                &[(79, 0.00), (74, 0.13), (71, 0.26), (67, 0.39)]
            } else {
                &[(76, 0.00), (72, 0.14), (67, 0.28), (60, 0.42)]
            };
            let dur = 0.28 * ds;
            for (idx, &(midi, start)) in seq.iter().enumerate() {
                let f = shifted_midi_hz(midi, shift * 0.5);
                let pan = ((1.5 - idx as f32) / 1.5) * sw * 0.5;
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f,
                    gain: 0.34,
                    pan,
                    osc: t.chime_osc,
                    env: AdsrEnvelope {
                        attack_s: 0.008,
                        decay_s: dur * 0.60,
                        sustain_level: 0.18,
                        release_s: dur * 0.32,
                    },
                });
            }
            total_s = 0.42 + dur + 0.06;
        }
        SystemSoundEvent::Minimize => {
            let f_hi = shifted_midi_hz(84, shift);
            let f_lo = shifted_midi_hz(67, shift);
            let dur = 0.12 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f_hi,
                end_freq_hz: f_lo,
                gain: 0.36,
                pan: 0.0,
                osc: SynthOsc::Sine,
                env: AdsrEnvelope {
                    attack_s: 0.004,
                    decay_s: dur * 0.65,
                    sustain_level: 0.15,
                    release_s: dur * 0.25,
                },
            });
            total_s = dur + 0.02;
        }
        SystemSoundEvent::Maximize => {
            let f_lo = shifted_midi_hz(67, shift);
            let f_hi = shifted_midi_hz(84, shift);
            let dur = 0.12 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f_lo,
                end_freq_hz: f_hi,
                gain: 0.36,
                pan: 0.0,
                osc: SynthOsc::Sine,
                env: AdsrEnvelope {
                    attack_s: 0.004,
                    decay_s: dur * 0.65,
                    sustain_level: 0.15,
                    release_s: dur * 0.25,
                },
            });
            total_s = dur + 0.02;
        }
        SystemSoundEvent::MenuPopup => {
            let f = shifted_midi_hz(88, shift);
            let dur = 0.032;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f,
                end_freq_hz: f * 0.88,
                gain: 0.30,
                pan: 0.0,
                osc: SynthOsc::Triangle,
                env: AdsrEnvelope {
                    attack_s: 0.002,
                    decay_s: 0.020,
                    sustain_level: 0.05,
                    release_s: 0.008,
                },
            });
            total_s = 0.04;
        }
        SystemSoundEvent::MenuCommand => {
            let f = shifted_midi_hz(84, shift);
            let dur = 0.042;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f,
                end_freq_hz: f * 1.06,
                gain: 0.34,
                pan: 0.0,
                osc: t.primary_osc,
                env: AdsrEnvelope {
                    attack_s: 0.002,
                    decay_s: 0.028,
                    sustain_level: 0.06,
                    release_s: 0.010,
                },
            });
            total_s = 0.05;
        }
        SystemSoundEvent::SystemNotification => {
            // Pleasant 3-note toast notification chime.
            let seq = [(74u8, 0.00f32), (79, 0.08), (86, 0.16)];
            let dur = 0.22 * ds;
            for (idx, &(midi, start)) in seq.iter().enumerate() {
                let f = shifted_midi_hz(midi, shift);
                let pan = ((idx as f32) - 1.0) * sw * 0.45;
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f,
                    gain: 0.36,
                    pan,
                    osc: t.chime_osc,
                    env: AdsrEnvelope {
                        attack_s: 0.004,
                        decay_s: dur * 0.65,
                        sustain_level: 0.12,
                        release_s: dur * 0.28,
                    },
                });
            }
            total_s = 0.16 + dur + 0.05;
        }
        SystemSoundEvent::DeviceConnect => {
            // Iconic rising USB connect chime (G4 -> C5 -> E5).
            let seq = [(67u8, 0.00f32), (72, 0.085), (76, 0.17)];
            let dur = 0.18 * ds;
            for (idx, &(midi, start)) in seq.iter().enumerate() {
                let f = shifted_midi_hz(midi, shift);
                let pan = ((idx as f32) - 1.0) * sw * 0.4;
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f,
                    gain: 0.42,
                    pan,
                    osc: t.primary_osc,
                    env: AdsrEnvelope {
                        attack_s: 0.003,
                        decay_s: dur * 0.65,
                        sustain_level: 0.14,
                        release_s: dur * 0.25,
                    },
                });
            }
            total_s = 0.17 + dur + 0.05;
        }
        SystemSoundEvent::DeviceDisconnect => {
            // Iconic falling USB disconnect chime (E5 -> C5 -> G4).
            let seq = [(76u8, 0.00f32), (72, 0.085), (67, 0.17)];
            let dur = 0.18 * ds;
            for (idx, &(midi, start)) in seq.iter().enumerate() {
                let f = shifted_midi_hz(midi, shift);
                let pan = ((1.0 - idx as f32)) * sw * 0.4;
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: f,
                    end_freq_hz: f,
                    gain: 0.42,
                    pan,
                    osc: t.primary_osc,
                    env: AdsrEnvelope {
                        attack_s: 0.003,
                        decay_s: dur * 0.65,
                        sustain_level: 0.14,
                        release_s: dur * 0.25,
                    },
                });
            }
            total_s = 0.17 + dur + 0.05;
        }
        SystemSoundEvent::EmptyRecycleBin => {
            // Deterministic procedural paper-crumple noise burst (3 staggered crinkles).
            let base_seed = 0xC001_5EEDu32 ^ ((profile as u32) << 8);
            for (idx, &(start, dur, pan)) in [
                (0.00f32, 0.09f32, -0.30f32),
                (0.06, 0.11, 0.25),
                (0.14, 0.12, -0.10),
            ]
            .iter()
            .enumerate()
            {
                notes.push(SynthNote {
                    start_s: start,
                    duration_s: dur,
                    freq_hz: 180.0 + (idx as f32) * 65.0,
                    end_freq_hz: 260.0 + (idx as f32) * 50.0,
                    gain: 0.42,
                    pan,
                    osc: SynthOsc::NoiseBurst {
                        seed: base_seed
                            .wrapping_add((idx as u32 + 1).wrapping_mul(0x9E37_79B9)),
                    },
                    env: AdsrEnvelope {
                        attack_s: 0.006,
                        decay_s: dur * 0.55,
                        sustain_level: 0.25,
                        release_s: dur * 0.35,
                    },
                });
            }
            total_s = 0.30;
        }
        SystemSoundEvent::Open => {
            let f1 = shifted_midi_hz(72, shift);
            let f2 = shifted_midi_hz(77, shift);
            let dur = 0.11 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f1,
                end_freq_hz: f2,
                gain: 0.34,
                pan: -sw * 0.2,
                osc: t.primary_osc,
                env: AdsrEnvelope {
                    attack_s: 0.003,
                    decay_s: dur * 0.65,
                    sustain_level: 0.12,
                    release_s: dur * 0.25,
                },
            });
            total_s = dur + 0.02;
        }
        SystemSoundEvent::Close => {
            let f1 = shifted_midi_hz(77, shift);
            let f2 = shifted_midi_hz(70, shift);
            let dur = 0.11 * ds;
            notes.push(SynthNote {
                start_s: 0.0,
                duration_s: dur,
                freq_hz: f1,
                end_freq_hz: f2,
                gain: 0.34,
                pan: sw * 0.2,
                osc: t.primary_osc,
                env: AdsrEnvelope {
                    attack_s: 0.003,
                    decay_s: dur * 0.65,
                    sustain_level: 0.12,
                    release_s: dur * 0.25,
                },
            });
            total_s = dur + 0.02;
        }
    }

    (notes, total_s)
}

/// Synthesizes deterministic 48 kHz stereo `f32` PCM for a `(profile, event)` pair.
/// Returns an empty vector for `SoundSchemeProfile::NoSounds`.
pub fn synthesize_event_pcm(profile: SoundSchemeProfile, event: SystemSoundEvent) -> Vec<f32> {
    if profile.is_silent() {
        return Vec::new();
    }
    let timbre = era_timbre(profile);
    let (notes, total_s) = build_event_notes(profile, event);
    render_notes(&notes, total_s, timbre.reverb_mix)
}

/// Synthesizes a deterministic 48 kHz stereo 16-bit RIFF/WAV buffer for `(profile, event)`.
/// Returns an empty vector for `SoundSchemeProfile::NoSounds`.
pub fn synthesize_event_wav(profile: SoundSchemeProfile, event: SystemSoundEvent) -> Vec<u8> {
    let pcm = synthesize_event_pcm(profile, event);
    if pcm.is_empty() {
        return Vec::new();
    }
    encode_wav_pcm16(MIXER_SAMPLE_RATE, MIXER_CHANNELS as u16, &pcm)
}

/// Synthesizes a deterministic 48 kHz stereo `f32` PCM simple beep tone
/// (default 800 Hz, 150 ms for `MessageBeep(0xFFFFFFFF)`).
pub fn synthesize_simple_beep_pcm(freq_hz: f32, duration_ms: u32) -> Vec<f32> {
    let dur_s = (duration_ms.max(10) as f32) / 1000.0;
    let note = SynthNote {
        start_s: 0.0,
        duration_s: dur_s,
        freq_hz: freq_hz.clamp(37.0, 20_000.0),
        end_freq_hz: freq_hz.clamp(37.0, 20_000.0),
        gain: 0.45,
        pan: 0.0,
        osc: SynthOsc::Sine,
        env: AdsrEnvelope {
            attack_s: 0.005,
            decay_s: 0.010,
            sustain_level: 1.0,
            release_s: 0.008,
        },
    };
    render_notes(&[note], dur_s, 0.0)
}

/// Synthesizes the canonical 800 Hz 150 ms RIFF/WAV buffer for `MessageBeep(0xFFFFFFFF)`.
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
/// schemes runtime backed by `AudioEngine`.
#[derive(Debug, Clone)]
pub struct WinmmSoundSystem {
    pub engine: AudioEngine,
    pub catalog: SoundSchemeCatalog,
    pub current_app_name: String,
    pub beep_enabled: bool,
    pub system_sounds_volume: f32,
    pub system_sounds_muted: bool,
    vfs_wav_files: BTreeMap<String, Vec<u8>>,
    module_resources_by_id: BTreeMap<(u32, u32), Vec<u8>>,
    module_resources_by_name: BTreeMap<(u32, String), Vec<u8>>,
    synth_cache: BTreeMap<(SoundSchemeProfile, SystemSoundEvent), Vec<u8>>,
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
    /// Creates a new sound system initialized to `profile` with a fresh `AudioEngine`.
    pub fn new(profile: SoundSchemeProfile) -> Self {
        Self {
            engine: AudioEngine::new(),
            catalog: SoundSchemeCatalog::new(profile),
            current_app_name: ".Default".to_string(),
            beep_enabled: true,
            system_sounds_volume: 1.0,
            system_sounds_muted: false,
            vfs_wav_files: BTreeMap::new(),
            module_resources_by_id: BTreeMap::new(),
            module_resources_by_name: BTreeMap::new(),
            synth_cache: BTreeMap::new(),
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

    /// Returns cached or freshly synthesized RIFF/WAV bytes for `(profile, event)`.
    pub fn get_or_synth_event_wav(
        &mut self,
        profile: SoundSchemeProfile,
        event: SystemSoundEvent,
    ) -> Vec<u8> {
        if profile.is_silent() {
            return Vec::new();
        }
        if let Some(cached) = self.synth_cache.get(&(profile, event)) {
            return cached.clone();
        }
        let wav = synthesize_event_wav(profile, event);
        self.synth_cache.insert((profile, event), wav.clone());
        wav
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

        // Otherwise synthesize deterministically for the active era profile.
        if let Some(ev) = resolved.canonical_event {
            let profile = self.catalog.active_profile;
            if profile.is_silent() {
                return ResolveOutcome::IntentionallySilent(resolved.event_key);
            }
            let wav = self.get_or_synth_event_wav(profile, ev);
            return ResolveOutcome::Wav(
                wav,
                PlaybackResolution::SynthesizedEvent { profile, event: ev },
            );
        }

        // Non-canonical event pointing to a known media filename.
        if let Some(ev) = SystemSoundEvent::from_media_filename(&resolved.sound_path) {
            let profile = self.catalog.active_profile;
            if profile.is_silent() {
                return ResolveOutcome::IntentionallySilent(resolved.event_key);
            }
            let wav = self.get_or_synth_event_wav(profile, ev);
            return ResolveOutcome::Wav(
                wav,
                PlaybackResolution::SynthesizedEvent { profile, event: ev },
            );
        }

        ResolveOutcome::NotFound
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
        if let Some(ev) = SystemSoundEvent::from_media_filename(trimmed) {
            let profile = if self.catalog.active_profile.is_silent() {
                SoundSchemeProfile::WinXp
            } else {
                self.catalog.active_profile
            };
            let wav = self.get_or_synth_event_wav(profile, ev);
            return ResolveOutcome::Wav(
                wav,
                PlaybackResolution::SynthesizedEvent { profile, event: ev },
            );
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
        let parsed = parse_wav(wav_bytes)?;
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
        let voice_id = self.engine.play_sound(Some(wav_bytes), engine_flags)?;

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
            assert!(
                !val.is_empty(),
                "WinXP event {} must map to a non-empty WAV path",
                ev.alias_name()
            );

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
    fn procedural_synth_deterministic_and_distinct_across_eras_and_events() {
        for &prof in SoundSchemeProfile::ALL {
            if prof.is_silent() {
                assert!(synthesize_event_pcm(prof, SystemSoundEvent::SystemDefault).is_empty());
                assert!(synthesize_event_wav(prof, SystemSoundEvent::SystemDefault).is_empty());
                continue;
            }
            for &ev in SystemSoundEvent::ALL {
                let pcm_a = synthesize_event_pcm(prof, ev);
                let pcm_b = synthesize_event_pcm(prof, ev);
                assert_eq!(pcm_a, pcm_b, "synthesis must be 100% deterministic");
                assert!(!pcm_a.is_empty());
                assert_eq!(pcm_a.len() % MIXER_CHANNELS, 0);
                let rms = pcm_rms(&pcm_a);
                assert!(
                    rms > 0.01 && rms < 0.95,
                    "event {:?}/{:?} RMS out of audible bounds: {}",
                    prof,
                    ev,
                    rms
                );
            }
        }

        // Distinct eras produce distinct waveforms for the same event.
        let xp_start = synthesize_event_wav(SoundSchemeProfile::WinXp, SystemSoundEvent::SystemStart);
        let w95_start =
            synthesize_event_wav(SoundSchemeProfile::Win95, SystemSoundEvent::SystemStart);
        let w11_start =
            synthesize_event_wav(SoundSchemeProfile::Win11, SystemSoundEvent::SystemStart);
        assert_ne!(xp_start, w95_start);
        assert_ne!(xp_start, w11_start);
        assert_ne!(w95_start, w11_start);

        // Verify valid 48 kHz stereo PCM16 RIFF/WAV header.
        let parsed = parse_wav(&xp_start).expect("synthesized WAV must parse cleanly");
        assert_eq!(parsed.format.samples_per_sec, MIXER_SAMPLE_RATE);
        assert_eq!(parsed.format.channels, 2);
        assert_eq!(parsed.format.bits_per_sample, 16);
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

        let mix = sys.mix_frames(2048);
        assert!(pcm_rms(&mix) > 0.01, "AudioEngine must output audible PCM");

        // PlaySoundW with SND_ALIAS_ID.
        assert!(sys.PlaySoundW(
            PlaySoundSource::AliasId(SND_ALIAS_SYSTEMHAND),
            0,
            SND_ALIAS_ID | SND_SYNC
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::SynthesizedEvent {
                profile: SoundSchemeProfile::Win11,
                event: SystemSoundEvent::SystemHand,
            })
        );
        assert!(sys.last_playback.as_ref().unwrap().synchronous);
        let hand_mix = sys.mix_frames(2048);
        assert!(pcm_rms(&hand_mix) > 0.01);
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

        for &(u_type, expected_event) in &[
            (MB_OK, SystemSoundEvent::SystemDefault),
            (MB_ICONHAND, SystemSoundEvent::SystemHand),
            (MB_ICONQUESTION, SystemSoundEvent::SystemQuestion),
            (MB_ICONEXCLAMATION, SystemSoundEvent::SystemExclamation),
            (MB_ICONASTERISK, SystemSoundEvent::SystemAsterisk),
        ] {
            assert!(sys.MessageBeep(u_type));
            assert_eq!(
                sys.last_playback.as_ref().map(|r| &r.resolution),
                Some(&PlaybackResolution::SynthesizedEvent {
                    profile: SoundSchemeProfile::Win7,
                    event: expected_event,
                })
            );
            assert!(pcm_rms(&sys.mix_frames(1024)) > 0.01);
        }

        // 0xFFFFFFFF simple 800 Hz beep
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

        // Select DeviceDisconnect and press Test.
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
        let mut sys = WinmmSoundSystem::new(SoundSchemeProfile::Win95);

        // MenuPopup is a short (~40 ms = 1920 frames) sound.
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

        // %SystemRoot%\Media\<known file> resolves via procedural synthesis.
        assert!(sys.sndPlaySoundA(
            Some(b"%SystemRoot%\\Media\\Windows Hardware Insert.wav\0"),
            SND_ASYNC | SND_NODEFAULT
        ));
        assert_eq!(
            sys.last_playback.as_ref().map(|r| &r.resolution),
            Some(&PlaybackResolution::SynthesizedEvent {
                profile: SoundSchemeProfile::Win98,
                event: SystemSoundEvent::DeviceConnect,
            })
        );
    }
}
