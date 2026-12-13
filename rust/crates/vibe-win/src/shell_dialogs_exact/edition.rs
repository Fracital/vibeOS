//! Shared Windows edition metadata and dialog UI primitives for
//! `shell_dialogs_exact`.
//!
//! Covers all 13 Windows editions from Windows 3.1 through Windows 11 with
//! zero external dependencies and pure safe Rust.

/// All Windows editions supported by the shell dialogs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// All 13 Windows editions in chronological order.
    pub const ALL: [Self; 13] = [
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win8,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Short marketing name of the edition.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win8 => "Windows 8",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// Full Microsoft product name shown in About Windows and banners.
    pub const fn product_name(self) -> &'static str {
        match self {
            Self::Win31 => "Microsoft Windows 3.11",
            Self::Win95 => "Microsoft Windows 95",
            Self::Win98 => "Microsoft Windows 98 Second Edition",
            Self::WinMe => "Microsoft Windows Millennium Edition",
            Self::WinNt4 => "Microsoft Windows NT Workstation 4.0",
            Self::Win2000 => "Microsoft Windows 2000 Professional",
            Self::WinXp => "Microsoft Windows XP Professional",
            Self::WinVista => "Microsoft Windows Vista Ultimate",
            Self::Win7 => "Microsoft Windows 7 Ultimate",
            Self::Win8 => "Microsoft Windows 8 Pro",
            Self::Win81 => "Microsoft Windows 8.1 Pro",
            Self::Win10 => "Microsoft Windows 10 Pro",
            Self::Win11 => "Microsoft Windows 11 Pro",
        }
    }

    /// Version and OS build string displayed in `winver.exe`.
    pub const fn version_build_string(self) -> &'static str {
        match self {
            Self::Win31 => "Version 3.11",
            Self::Win95 => "Version 4.00.950 B",
            Self::Win98 => "Version 4.10.2222 A",
            Self::WinMe => "Version 4.90.3000",
            Self::WinNt4 => "Version 4.0 (Build 1381: Service Pack 6)",
            Self::Win2000 => "Version 5.0 (Build 2195: Service Pack 4)",
            Self::WinXp => "Version 5.1 (Build 2600.xpsp_sp3_gdr.130704-0421: Service Pack 3)",
            Self::WinVista => "Version 6.0 (Build 6002: Service Pack 2)",
            Self::Win7 => "Version 6.1 (Build 7601: Service Pack 1)",
            Self::Win8 => "Version 6.2 (Build 9200)",
            Self::Win81 => "Version 6.3 (Build 9600)",
            Self::Win10 => "Version 22H2 (OS Build 19045.4291)",
            Self::Win11 => "Version 24H2 (OS Build 26100.2033)",
        }
    }

    /// Numeric Windows build number.
    pub const fn build_number(self) -> u32 {
        match self {
            Self::Win31 => 103,
            Self::Win95 => 950,
            Self::Win98 => 2222,
            Self::WinMe => 3000,
            Self::WinNt4 => 1381,
            Self::Win2000 => 2195,
            Self::WinXp => 2600,
            Self::WinVista => 6002,
            Self::Win7 => 7601,
            Self::Win8 => 9200,
            Self::Win81 => 9600,
            Self::Win10 => 19045,
            Self::Win11 => 26100,
        }
    }

    /// Era-accurate copyright notice (plain ASCII).
    pub const fn copyright_notice(self) -> &'static str {
        match self {
            Self::Win31 => "Copyright (C) 1985-1993 Microsoft Corp.",
            Self::Win95 => "Copyright (C) 1981-1995 Microsoft Corp.",
            Self::Win98 => "Copyright (C) 1981-1999 Microsoft Corp.",
            Self::WinMe => "Copyright (C) 1981-2000 Microsoft Corp.",
            Self::WinNt4 => "Copyright (C) 1985-1996 Microsoft Corp.",
            Self::Win2000 => "Copyright (C) 1985-1999 Microsoft Corp.",
            Self::WinXp => "Copyright (C) 1985-2001 Microsoft Corporation",
            Self::WinVista => "Copyright (C) 2007 Microsoft Corporation. All rights reserved.",
            Self::Win7 => "Copyright (C) 2009 Microsoft Corporation. All rights reserved.",
            Self::Win8 => "Copyright (C) 2012 Microsoft Corporation. All rights reserved.",
            Self::Win81 => "Copyright (C) 2013 Microsoft Corporation. All rights reserved.",
            Self::Win10 => "Copyright (C) Microsoft Corporation. All rights reserved.",
            Self::Win11 => "Copyright (C) Microsoft Corporation. All rights reserved.",
        }
    }

    /// Whether this is the 16-bit Program Manager / File Manager era.
    pub const fn is_win16(self) -> bool {
        matches!(self, Self::Win31)
    }

    /// Whether this is the DOS-based Win9x family.
    pub const fn is_win9x(self) -> bool {
        matches!(self, Self::Win95 | Self::Win98 | Self::WinMe)
    }

    /// Whether this edition runs on the Windows NT kernel.
    pub const fn is_nt(self) -> bool {
        matches!(
            self,
            Self::WinNt4
                | Self::Win2000
                | Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win8
                | Self::Win81
                | Self::Win10
                | Self::Win11
        )
    }

    /// Whether this edition supports NTFS Security ACL tabs.
    pub const fn supports_ntfs_security(self) -> bool {
        self.is_nt()
    }

    /// Whether this edition has User Account Control (Vista and later).
    pub const fn supports_uac(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Whether this edition includes the Compatibility property sheet tab for executables.
    pub const fn supports_compatibility_tab(self) -> bool {
        matches!(
            self,
            Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win8
                | Self::Win81
                | Self::Win10
                | Self::Win11
        )
    }

    /// Whether this edition includes the Previous Versions (VSS) property tab.
    pub const fn supports_previous_versions(self) -> bool {
        self.supports_uac()
    }

    /// Whether this edition supports Aero Peek / Desktop Peek on the taskbar.
    pub const fn supports_desktop_peek(self) -> bool {
        matches!(
            self,
            Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Authentic file manager name for this edition.
    pub const fn explorer_name(self) -> &'static str {
        match self {
            Self::Win31 => "File Manager",
            Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::WinNt4
            | Self::Win2000
            | Self::WinXp
            | Self::WinVista
            | Self::Win7 => "Windows Explorer",
            Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11 => "File Explorer",
        }
    }
}

/// Standard modal dialog button identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DialogButtonId {
    Ok,
    Cancel,
    Apply,
    Browse,
    Help,
    Yes,
    No,
    RestoreDefaults,
    Change,
    Advanced,
    Customize,
}

/// Descriptive button state in a dialog footer or page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DialogButton {
    pub id: DialogButtonId,
    pub label: &'static str,
    pub enabled: bool,
    pub is_default: bool,
}

impl DialogButton {
    pub const fn new(
        id: DialogButtonId,
        label: &'static str,
        enabled: bool,
        is_default: bool,
    ) -> Self {
        Self {
            id,
            label,
            enabled,
            is_default,
        }
    }
}

/// Lifecycle state of a modal shell dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DialogLifecycle {
    Open,
    Accepted,
    Cancelled,
}

/// Format a byte count with thousands separators, matching Windows Properties formatting.
pub fn format_bytes_with_commas(bytes: u64) -> String {
    let raw = bytes.to_string();
    let len = raw.len();
    let mut out = String::with_capacity(len + len / 3);
    for (idx, ch) in raw.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// Format a human-readable file size as Windows `StrFormatByteSizeW` does,
/// paired with the exact byte count in parentheses (e.g. `1.45 KB (1,488 bytes)`).
pub fn format_windows_size(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = 1024 * 1024;
    const GB: u64 = 1024 * 1024 * 1024;
    const TB: u64 = 1024 * 1024 * 1024 * 1024;

    let exact = format_bytes_with_commas(bytes);
    if bytes < KB {
        return format!("{} bytes ({} bytes)", exact, exact);
    }

    let (unit, divisor) = if bytes >= TB {
        ("TB", TB as f64)
    } else if bytes >= GB {
        ("GB", GB as f64)
    } else if bytes >= MB {
        ("MB", MB as f64)
    } else {
        ("KB", KB as f64)
    };
    let val = (bytes as f64) / divisor;
    format!("{:.2} {} ({} bytes)", val, unit, exact)
}

/// Round a file size up to the nearest allocation cluster boundary (default 4096 bytes).
pub const fn size_on_disk(bytes: u64, cluster_size: u64) -> u64 {
    if bytes == 0 {
        return 0;
    }
    let c = if cluster_size == 0 { 4096 } else { cluster_size };
    let rem = bytes % c;
    if rem == 0 {
        bytes
    } else {
        bytes + (c - rem)
    }
}
