//! Reassembled Windows 11 Windows PowerShell (`powershell.exe`, 420,864 bytes, x86, entry RVA 0x8730).
//!
//! Extracted from the authentic Windows 11 22H2 (`10.0.22621.1 (WinBuild.160101.0800)`)
//! `powershell.exe` PE binary (`win11-powershell_win11/powershell.exe`) and
//! `win11-powershell_win11.rsrc.json`:
//! - `_wmain` (`0x00405F30`): UI language init, `IsWindowsVersionOrGreater` (`0x00407E50`),
//!   MiniNT WinPE version gate, engine registry resolution, and CLR host launch
//! - `ParseCommandLineArguments` (`0x004073D0`): native host switches (`-version`, `-servermode`,
//!   `-s`, `-runtimeversion`, `-psconsolefile`, `-noprofile`, `-nop`) and Unicode dash prefixes
//! - `OpenLatestMSHEngineRegistry` (`0x004064F0`) and `GetRegistryInfo` (`0x00406900`):
//!   `HKLM\SOFTWARE\Microsoft\PowerShell\<ver>\PowerShellEngine` lookup
//! - `LaunchManagedMonad` (`0x00405840`): `CorBindToRuntimeEx` -> `Microsoft.PowerShell.UnmanagedPSEntry::Start`
//! - Windows PowerShell 5.1 (`5.1.22621.1`) `ConsoleHost` CLI switches, `$PSVersionTable`,
//!   cmdlet/alias dispatch table, expression/control-flow evaluator, pipes, and redirections.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

/// Authentic PE metadata extracted from `win11-powershell_win11/powershell.exe`
/// and `win11-powershell_win11.rsrc.json`.
pub const PE_FILE_NAME: &str = "powershell.exe";
pub const PE_IMAGE_BYTES: usize = 420_864;
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_ENTRY_RVA: u32 = 0x8730;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SECTION_COUNT: usize = 5;
pub const PE_IMPORT_DLL_COUNT: usize = 8;
pub const PE_DIALOG_COUNT: usize = 0;
pub const PE_MENU_COUNT: usize = 0;
pub const PE_STRING_COUNT: usize = 0;
pub const PE_ACCELERATOR_COUNT: usize = 0;

/// Authentic `VS_VERSION_INFO` version strings from Windows 11 `powershell.exe`.
pub const PE_FILE_VERSION: &str = "10.0.22621.1 (WinBuild.160101.0800)";
pub const PE_PRODUCT_VERSION: &str = "10.0.22621.1";
pub const PE_FILE_DESCRIPTION: &str = "Windows PowerShell";
pub const PE_INTERNAL_NAME: &str = "POWERSHELL";
pub const PE_ORIGINAL_FILENAME: &str = "PowerShell.EXE";
pub const PE_COMPANY_NAME: &str = "Microsoft Corporation";
pub const PE_LEGAL_COPYRIGHT: &str = "Copyright (C) Microsoft Corporation. All rights reserved.";

/// Authentic Windows PowerShell 5.1 ConsoleHost version and startup banners on Windows 11 22H2.
pub const PS_VERSION: &str = "5.1.22621.1";
pub const PS_EDITION: &str = "Desktop";
pub const PS_BUILD_VERSION: &str = "10.0.22621.1";
pub const PS_CLR_VERSION: &str = "4.0.30319.42000";
pub const PS_WSMAN_STACK_VERSION: &str = "3.0";
pub const PS_REMOTING_PROTOCOL_VERSION: &str = "2.3";
pub const PS_SERIALIZATION_VERSION: &str = "1.1.0.1";
pub const PS_COMPATIBLE_VERSIONS: &[&str] = &["1.0", "2.0", "3.0", "4.0", "5.0", "5.1.22621.1"];

pub const STARTUP_BANNER: &str = concat!(
    "Windows PowerShell\r\n",
    "Copyright (C) Microsoft Corporation. All rights reserved.\r\n",
    "\r\n",
    "Install the latest PowerShell for new features and improvements! https://aka.ms/PSWindows\r\n"
);

/// Authentic native host function VAs from `powershell.pdb` symbols in `win11-powershell_win11/powershell.exe`.
pub const VA_WMAIN_CRT_STARTUP: u32 = 0x0040_8730;
pub const VA_WMAIN: u32 = 0x0040_5F30;
pub const VA_LAUNCH_MANAGED_MONAD: u32 = 0x0040_5840;
pub const VA_OPEN_LATEST_MSH_ENGINE_REGISTRY: u32 = 0x0040_64F0;
pub const VA_GET_REGISTRY_INFO: u32 = 0x0040_6900;
pub const VA_REG_QUERY_REG_SZ_VALUE: u32 = 0x0040_6F00;
pub const VA_PARSE_COMMAND_LINE_ARGUMENTS: u32 = 0x0040_73D0;
pub const VA_IS_WINDOWS_VERSION_OR_GREATER: u32 = 0x0040_7E50;
pub const VA_CHECK_CONSOLE_FILE_EXTENSION: u32 = 0x0040_AF28;
pub const VA_CREATE_CUSTOM_DESTINATION_LIST: u32 = 0x0040_B02D;
pub const VA_READ_VERSION_FROM_CONSOLE_FILE: u32 = 0x0040_B86C;
pub const VA_VERIFY_MONAD_VERSION_FORMAT: u32 = 0x0040_CFD4;

/// Managed host entry constants embedded in `LaunchManagedMonad` (`0x00405840`).
pub const MANAGED_ENTRY_TYPE: &str = "Microsoft.PowerShell.UnmanagedPSEntry";
pub const MANAGED_ENTRY_METHOD: &str = "Start";
pub const CLR_BUILD_FLAVOR: &str = "wks";
pub const DEFAULT_CONSOLE_HOST_ASSEMBLY: &str =
    "Microsoft.PowerShell.ConsoleHost, Version=3.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35";
pub const DEFAULT_PS_HOME: &str = r"C:\Windows\System32\WindowsPowerShell\v1.0";
pub const REG_POWERSHELL_ROOT: &str = r"SOFTWARE\Microsoft\PowerShell";
pub const REG_POWERSHELL_V3_ENGINE: &str = r"SOFTWARE\Microsoft\PowerShell\3\PowerShellEngine";
pub const REG_MININT_KEY: &str = r"SYSTEM\CurrentControlSet\Control\MiniNT";

/// Authentic native launcher exit codes returned by `_wmain` (`0x00405F30`) and
/// `ParseCommandLineArguments` (`0x004073D0`).
pub const EXIT_SUCCESS: i32 = 0;
pub const ERR_CLR_LAUNCH_FAILURE: i32 = -65_536; // 0xFFFF_0000
pub const ERR_INVALID_ARGUMENTS: i32 = -196_608; // 0xFFFD_0000
pub const ERR_BAD_CONSOLE_FILE: i32 = -262_144; // 0xFFFC_0000
pub const ERR_REGISTRY_FAILURE: i32 = -327_680; // 0xFFFB_0000
pub const ERR_VERSION_NOT_INSTALLED: i32 = -393_216; // 0xFFFA_0000
pub const ERR_MININT_VERSION_UNSUPPORTED: i32 = 35;

/// All 8 import DLLs from `win11-powershell_win11.rsrc.json`.
pub const IMPORT_DLLS: &[&str] = &[
    "msvcrt.dll",
    "ATL.DLL",
    "KERNEL32.dll",
    "OLEAUT32.dll",
    "ADVAPI32.dll",
    "OLE32.dll",
    "USER32.dll",
    "mscoree.dll",
];

/// Authentic native host switch metadata parsed by `ParseCommandLineArguments` (`0x004073D0`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NativeSwitchSpec {
    pub name: &'static str,
    pub short_name: Option<&'static str>,
    pub takes_value: bool,
    pub handler_va: u32,
}

pub const NATIVE_HOST_SWITCHES: &[NativeSwitchSpec] = &[
    NativeSwitchSpec {
        name: "version",
        short_name: None,
        takes_value: true,
        handler_va: VA_PARSE_COMMAND_LINE_ARGUMENTS,
    },
    NativeSwitchSpec {
        name: "servermode",
        short_name: Some("s"),
        takes_value: false,
        handler_va: VA_PARSE_COMMAND_LINE_ARGUMENTS,
    },
    NativeSwitchSpec {
        name: "runtimeversion",
        short_name: None,
        takes_value: true,
        handler_va: VA_PARSE_COMMAND_LINE_ARGUMENTS,
    },
    NativeSwitchSpec {
        name: "psconsolefile",
        short_name: None,
        takes_value: true,
        handler_va: VA_PARSE_COMMAND_LINE_ARGUMENTS,
    },
    NativeSwitchSpec {
        name: "noprofile",
        short_name: Some("nop"),
        takes_value: false,
        handler_va: VA_PARSE_COMMAND_LINE_ARGUMENTS,
    },
];

/// PowerShell 5.1 command kind for `COMMAND_TABLE`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandKind {
    Cmdlet,
    Alias,
    Keyword,
    NativeShim,
}

/// Built-in Windows PowerShell 5.1 command / alias table entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommandEntry {
    pub name: &'static str,
    pub kind: CommandKind,
    pub target: &'static str,
    pub module: &'static str,
}

/// Authentic Windows PowerShell 5.1 core command and alias dispatch table.
pub const COMMAND_TABLE: &[CommandEntry] = &[
    // Core cmdlets
    CommandEntry { name: "Get-ChildItem", kind: CommandKind::Cmdlet, target: "Get-ChildItem", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Set-Location", kind: CommandKind::Cmdlet, target: "Set-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Get-Location", kind: CommandKind::Cmdlet, target: "Get-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Get-Content", kind: CommandKind::Cmdlet, target: "Get-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Set-Content", kind: CommandKind::Cmdlet, target: "Set-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Add-Content", kind: CommandKind::Cmdlet, target: "Add-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "New-Item", kind: CommandKind::Cmdlet, target: "New-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Remove-Item", kind: CommandKind::Cmdlet, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Copy-Item", kind: CommandKind::Cmdlet, target: "Copy-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Move-Item", kind: CommandKind::Cmdlet, target: "Move-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Rename-Item", kind: CommandKind::Cmdlet, target: "Rename-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Test-Path", kind: CommandKind::Cmdlet, target: "Test-Path", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Write-Output", kind: CommandKind::Cmdlet, target: "Write-Output", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Write-Host", kind: CommandKind::Cmdlet, target: "Write-Host", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Write-Error", kind: CommandKind::Cmdlet, target: "Write-Error", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Set-Variable", kind: CommandKind::Cmdlet, target: "Set-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Get-Variable", kind: CommandKind::Cmdlet, target: "Get-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Remove-Variable", kind: CommandKind::Cmdlet, target: "Remove-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Clear-Variable", kind: CommandKind::Cmdlet, target: "Clear-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Select-String", kind: CommandKind::Cmdlet, target: "Select-String", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Sort-Object", kind: CommandKind::Cmdlet, target: "Sort-Object", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Where-Object", kind: CommandKind::Cmdlet, target: "Where-Object", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "ForEach-Object", kind: CommandKind::Cmdlet, target: "ForEach-Object", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "Select-Object", kind: CommandKind::Cmdlet, target: "Select-Object", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Measure-Object", kind: CommandKind::Cmdlet, target: "Measure-Object", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Get-Alias", kind: CommandKind::Cmdlet, target: "Get-Alias", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Get-Command", kind: CommandKind::Cmdlet, target: "Get-Command", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "Get-Host", kind: CommandKind::Cmdlet, target: "Get-Host", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "Get-Volume", kind: CommandKind::Cmdlet, target: "Get-Volume", module: "Storage" },
    CommandEntry { name: "Clear-Host", kind: CommandKind::Cmdlet, target: "Clear-Host", module: "Microsoft.PowerShell.Core" },
    // Standard Windows PowerShell 5.1 aliases
    CommandEntry { name: "dir", kind: CommandKind::Alias, target: "Get-ChildItem", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "ls", kind: CommandKind::Alias, target: "Get-ChildItem", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "gci", kind: CommandKind::Alias, target: "Get-ChildItem", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "cd", kind: CommandKind::Alias, target: "Set-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "chdir", kind: CommandKind::Alias, target: "Set-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "sl", kind: CommandKind::Alias, target: "Set-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "pwd", kind: CommandKind::Alias, target: "Get-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "gl", kind: CommandKind::Alias, target: "Get-Location", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "type", kind: CommandKind::Alias, target: "Get-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "cat", kind: CommandKind::Alias, target: "Get-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "gc", kind: CommandKind::Alias, target: "Get-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "sc", kind: CommandKind::Alias, target: "Set-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "ac", kind: CommandKind::Alias, target: "Add-Content", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "echo", kind: CommandKind::Alias, target: "Write-Output", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "write", kind: CommandKind::Alias, target: "Write-Output", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "set", kind: CommandKind::Alias, target: "Set-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "sv", kind: CommandKind::Alias, target: "Set-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "gv", kind: CommandKind::Alias, target: "Get-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "rv", kind: CommandKind::Alias, target: "Remove-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "clv", kind: CommandKind::Alias, target: "Clear-Variable", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "md", kind: CommandKind::Alias, target: "New-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "mkdir", kind: CommandKind::Alias, target: "New-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "ni", kind: CommandKind::Alias, target: "New-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "del", kind: CommandKind::Alias, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "rm", kind: CommandKind::Alias, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "rd", kind: CommandKind::Alias, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "rmdir", kind: CommandKind::Alias, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "erase", kind: CommandKind::Alias, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "ri", kind: CommandKind::Alias, target: "Remove-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "cp", kind: CommandKind::Alias, target: "Copy-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "copy", kind: CommandKind::Alias, target: "Copy-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "cpi", kind: CommandKind::Alias, target: "Copy-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "mv", kind: CommandKind::Alias, target: "Move-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "move", kind: CommandKind::Alias, target: "Move-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "mi", kind: CommandKind::Alias, target: "Move-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "ren", kind: CommandKind::Alias, target: "Rename-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "rni", kind: CommandKind::Alias, target: "Rename-Item", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "sls", kind: CommandKind::Alias, target: "Select-String", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "sort", kind: CommandKind::Alias, target: "Sort-Object", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "where", kind: CommandKind::Alias, target: "Where-Object", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "?", kind: CommandKind::Alias, target: "Where-Object", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "foreach", kind: CommandKind::Alias, target: "ForEach-Object", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "%", kind: CommandKind::Alias, target: "ForEach-Object", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "select", kind: CommandKind::Alias, target: "Select-Object", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "measure", kind: CommandKind::Alias, target: "Measure-Object", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "gal", kind: CommandKind::Alias, target: "Get-Alias", module: "Microsoft.PowerShell.Utility" },
    CommandEntry { name: "gcm", kind: CommandKind::Alias, target: "Get-Command", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "cls", kind: CommandKind::Alias, target: "Clear-Host", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "clear", kind: CommandKind::Alias, target: "Clear-Host", module: "Microsoft.PowerShell.Core" },
    // Language keywords and compatibility shims
    CommandEntry { name: "if", kind: CommandKind::Keyword, target: "if", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "for", kind: CommandKind::Keyword, target: "for", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "while", kind: CommandKind::Keyword, target: "while", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "exit", kind: CommandKind::Keyword, target: "exit", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "ver", kind: CommandKind::NativeShim, target: "ver", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "vol", kind: CommandKind::NativeShim, target: "Get-Volume", module: "Storage" },
    CommandEntry { name: "whoami", kind: CommandKind::NativeShim, target: "whoami", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "hostname", kind: CommandKind::NativeShim, target: "hostname", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "tasklist", kind: CommandKind::NativeShim, target: "tasklist", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Get-Process", kind: CommandKind::Cmdlet, target: "Get-Process", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "ps", kind: CommandKind::Alias, target: "Get-Process", module: "Microsoft.PowerShell.Management" },
    CommandEntry { name: "Get-Help", kind: CommandKind::Cmdlet, target: "Get-Help", module: "Microsoft.PowerShell.Core" },
    CommandEntry { name: "help", kind: CommandKind::Alias, target: "Get-Help", module: "Microsoft.PowerShell.Core" },
];

/// Looks up a command or alias case-insensitively in `COMMAND_TABLE`.
pub fn lookup_command(name: &str) -> Option<&'static CommandEntry> {
    COMMAND_TABLE
        .iter()
        .find(|entry| entry.name.eq_ignore_ascii_case(name))
}

/// Returns true if `c` is one of the four dash prefix characters accepted by
/// `ParseCommandLineArguments` (`0x004073D0`): ASCII `-` (0x2D), U+2013, U+2014, U+2015.
pub const fn is_ps_dash(c: char) -> bool {
    matches!(c, '-' | '\u{2013}' | '\u{2014}' | '\u{2015}')
}

/// Validates a PowerShell version string per `VerifyMonadVersionFormat` (`0x0040CFD4`).
/// Accepts `<major>` or `<major>.<minor>` where components are non-negative 31-bit decimal integers.
pub fn verify_monad_version_format(version: &str) -> Option<(i32, i32)> {
    if version.is_empty() {
        return None;
    }
    let mut parts = version.split('.');
    let major_str = parts.next()?;
    let minor_str = parts.next();
    if parts.next().is_some() {
        return None;
    }
    if major_str.is_empty() || !major_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let major: u32 = major_str.parse().ok()?;
    if major > i32::MAX as u32 {
        return None;
    }
    let minor = match minor_str {
        Some(m) => {
            if m.is_empty() || !m.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let val: u32 = m.parse().ok()?;
            if val > i32::MAX as u32 {
                return None;
            }
            val as i32
        }
        None => -1,
    };
    Some((major as i32, minor))
}

/// Checks `.psc1` extension per `CheckConsoleFileExtension` (`0x0040AF28`).
pub fn check_console_file_extension(path: &str) -> bool {
    path.len() > 5
        && path[path.len() - 5..].eq_ignore_ascii_case(".psc1")
}

/// Parsed result of native `ParseCommandLineArguments` (`0x004073D0`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NativeHostArgs {
    pub requested_version: Option<String>,
    pub major_version: i32,
    pub minor_version: i32,
    pub server_mode: bool,
    pub runtime_version: Option<String>,
    pub ps_console_file: Option<String>,
    pub no_profile: bool,
    pub managed_start_index: usize,
}

/// Authentic reimplementation of `ParseCommandLineArguments` (`0x004073D0`).
///
/// `args` includes `argv[0]` (the executable name) at index 0.
pub fn parse_native_host_args(args: &[&str]) -> Result<NativeHostArgs, i32> {
    let mut out = NativeHostArgs {
        major_version: 3,
        minor_version: -1,
        managed_start_index: 1,
        ..NativeHostArgs::default()
    };
    if args.len() <= 1 {
        return Ok(out);
    }

    let mut idx = 1usize;
    let mut version_explicit = false;

    // 1. -version <ver>
    if idx < args.len() {
        if let Some(flag) = strip_ps_dash(args[idx]) {
            if flag.eq_ignore_ascii_case("version") {
                if idx + 1 >= args.len() {
                    return Err(ERR_INVALID_ARGUMENTS);
                }
                let ver_str = args[idx + 1];
                let Some((maj, min)) = verify_monad_version_format(ver_str) else {
                    return Err(ERR_INVALID_ARGUMENTS);
                };
                out.requested_version = Some(ver_str.to_string());
                out.major_version = maj;
                out.minor_version = min;
                version_explicit = true;
                idx += 2;
            }
        }
    }

    // 2. -servermode / -s
    if idx < args.len() {
        if let Some(flag) = strip_ps_dash(args[idx]) {
            if flag.eq_ignore_ascii_case("servermode") || flag.eq_ignore_ascii_case("s") {
                if !version_explicit {
                    out.requested_version = Some("2.0".to_string());
                    out.major_version = 2;
                    out.minor_version = -1;
                }
                out.server_mode = true;
                idx += 1;
            }
        }
    }

    // 3. -runtimeversion <ver>
    if idx < args.len() {
        if let Some(flag) = strip_ps_dash(args[idx]) {
            if flag.eq_ignore_ascii_case("runtimeversion") {
                if idx + 1 >= args.len() {
                    return Err(ERR_INVALID_ARGUMENTS);
                }
                out.runtime_version = Some(args[idx + 1].to_string());
                idx += 2;
            }
        }
    }

    // 4. -psconsolefile <file.psc1>
    if idx < args.len() {
        if let Some(flag) = strip_ps_dash(args[idx]) {
            if flag.eq_ignore_ascii_case("psconsolefile") {
                if idx + 1 >= args.len() {
                    return Err(ERR_INVALID_ARGUMENTS);
                }
                let file = args[idx + 1];
                if !check_console_file_extension(file) {
                    return Err(ERR_BAD_CONSOLE_FILE);
                }
                out.ps_console_file = Some(file.to_string());
                idx += 2;
            }
        }
    }

    // 5. -noprofile / -nop
    if idx < args.len() {
        if let Some(flag) = strip_ps_dash(args[idx]) {
            if flag.eq_ignore_ascii_case("noprofile") || flag.eq_ignore_ascii_case("nop") {
                out.no_profile = true;
                idx += 1;
            }
        }
    }

    out.managed_start_index = idx;
    Ok(out)
}

/// Authentic `_wmain` (`0x00405F30`) engine version resolution:
/// - Under WinPE (`MiniNT` key present), major versions 1 and 2 fail with code 35.
/// - Otherwise major version 2 maps to registry key `1`, and major versions 4 or 5 map to `3`.
pub fn resolve_engine_registry_version(major: i32, is_minint: bool) -> Result<i32, i32> {
    if is_minint {
        if major == 1 || major == 2 {
            return Err(ERR_MININT_VERSION_UNSUPPORTED);
        }
    } else if major == 2 {
        return Ok(1);
    }
    if major == 4 || major == 5 {
        return Ok(3);
    }
    Ok(major)
}

/// Result of executing a PowerShell command line or invocation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ExecResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

/// Virtual filesystem node for the Windows 11 PowerShell environment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FsEntry {
    Dir,
    File(String),
}

/// Case-insensitive Windows virtual filesystem.
#[derive(Clone, Debug)]
pub struct VirtualFs {
    entries: BTreeMap<String, (String, FsEntry)>,
    pub volume_label: String,
    pub volume_serial: String,
}

impl Default for VirtualFs {
    fn default() -> Self {
        Self::new_win11()
    }
}

impl VirtualFs {
    pub fn new_win11() -> Self {
        let mut fs = Self {
            entries: BTreeMap::new(),
            volume_label: "Windows".to_string(),
            volume_serial: "A4B2-9C11".to_string(),
        };
        for dir in [
            r"C:\",
            r"C:\Program Files",
            r"C:\Program Files (x86)",
            r"C:\Windows",
            r"C:\Windows\System32",
            r"C:\Windows\System32\WindowsPowerShell",
            r"C:\Windows\System32\WindowsPowerShell\v1.0",
            r"C:\Users",
            r"C:\Users\Darcy Reed",
            r"C:\Users\Darcy Reed\Desktop",
            r"C:\Users\Darcy Reed\Documents",
            r"C:\Users\Darcy Reed\Downloads",
            r"C:\Users\Darcy Reed\Music",
            r"C:\Users\Darcy Reed\Pictures",
            r"C:\Users\Darcy Reed\Videos",
            r"C:\Temp",
        ] {
            fs.mkdir_p(dir);
        }
        fs.write_file(
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            "MZ",
        );
        fs.write_file(
            r"C:\Users\Darcy Reed\Documents\readme.txt",
            "Windows 11 PowerShell 5.1\r\n",
        );
        fs
    }

    pub fn normalize_path(cwd: &str, raw: &str) -> String {
        let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
        let replaced = trimmed.replace('/', "\\");
        let combined = if replaced.len() >= 2 && replaced.as_bytes()[1] == b':' {
            replaced
        } else if replaced.starts_with('\\') {
            let drive = cwd.get(0..2).unwrap_or("C:");
            format!("{drive}{replaced}")
        } else if cwd.ends_with('\\') {
            format!("{cwd}{replaced}")
        } else {
            format!("{cwd}\\{replaced}")
        };

        let mut drive = "C:".to_string();
        let rest = if combined.len() >= 2 && combined.as_bytes()[1] == b':' {
            drive = combined[0..2].to_ascii_uppercase();
            &combined[2..]
        } else {
            combined.as_str()
        };

        let mut stack: Vec<&str> = Vec::new();
        for part in rest.split('\\') {
            match part {
                "" | "." => {}
                ".." => {
                    stack.pop();
                }
                p => stack.push(p),
            }
        }
        if stack.is_empty() {
            format!("{drive}\\")
        } else {
            format!("{drive}\\{}", stack.join("\\"))
        }
    }

    fn key(path: &str) -> String {
        path.to_ascii_lowercase()
    }

    pub fn canonical_dir(&self, path: &str) -> Option<String> {
        let (canon, entry) = self.entries.get(&Self::key(path))?;
        match entry {
            FsEntry::Dir => Some(canon.clone()),
            FsEntry::File(_) => None,
        }
    }

    pub fn mkdir_p(&mut self, path: &str) {
        let norm = Self::normalize_path("C:\\", path);
        let parts: Vec<&str> = norm.split('\\').collect();
        if parts.is_empty() {
            return;
        }
        let mut cur = format!("{}\\", parts[0]);
        self.entries
            .entry(Self::key(&cur))
            .or_insert_with(|| (cur.clone(), FsEntry::Dir));
        for part in parts.iter().skip(1) {
            if part.is_empty() {
                continue;
            }
            if cur.ends_with('\\') {
                cur.push_str(part);
            } else {
                cur.push('\\');
                cur.push_str(part);
            }
            self.entries
                .entry(Self::key(&cur))
                .or_insert_with(|| (cur.clone(), FsEntry::Dir));
        }
    }

    pub fn write_file(&mut self, path: &str, content: &str) {
        let norm = Self::normalize_path("C:\\", path);
        if let Some(pos) = norm.rfind('\\') {
            let parent = if pos <= 2 {
                format!("{}\\", &norm[0..2])
            } else {
                norm[0..pos].to_string()
            };
            self.mkdir_p(&parent);
        }
        self.entries
            .insert(Self::key(&norm), (norm, FsEntry::File(content.to_string())));
    }

    pub fn append_file(&mut self, path: &str, content: &str) {
        let norm = Self::normalize_path("C:\\", path);
        let k = Self::key(&norm);
        if let Some((_, FsEntry::File(existing))) = self.entries.get_mut(&k) {
            existing.push_str(content);
        } else {
            self.write_file(&norm, content);
        }
    }

    pub fn read_file(&self, path: &str) -> Option<&str> {
        let norm = Self::normalize_path("C:\\", path);
        match self.entries.get(&Self::key(&norm)) {
            Some((_, FsEntry::File(data))) => Some(data.as_str()),
            _ => None,
        }
    }

    pub fn exists(&self, path: &str) -> bool {
        let norm = Self::normalize_path("C:\\", path);
        self.entries.contains_key(&Self::key(&norm))
    }

    pub fn is_dir(&self, path: &str) -> bool {
        let norm = Self::normalize_path("C:\\", path);
        matches!(self.entries.get(&Self::key(&norm)), Some((_, FsEntry::Dir)))
    }

    pub fn remove(&mut self, path: &str, recurse: bool) -> bool {
        let norm = Self::normalize_path("C:\\", path);
        let k = Self::key(&norm);
        if !self.entries.contains_key(&k) {
            return false;
        }
        if recurse {
            let prefix = if k.ends_with('\\') {
                k.clone()
            } else {
                format!("{k}\\")
            };
            let to_remove: Vec<String> = self
                .entries
                .keys()
                .filter(|ek| *ek == &k || ek.starts_with(&prefix))
                .cloned()
                .collect();
            for ek in to_remove {
                self.entries.remove(&ek);
            }
            true
        } else {
            self.entries.remove(&k).is_some()
        }
    }

    pub fn list_dir(&self, dir: &str) -> Option<Vec<(String, bool, usize)>> {
        let norm = Self::normalize_path("C:\\", dir);
        if !self.is_dir(&norm) {
            return None;
        }
        let dir_key = Self::key(&norm);
        let prefix = if dir_key.ends_with('\\') {
            dir_key.clone()
        } else {
            format!("{dir_key}\\")
        };
        let mut items = Vec::new();
        for (k, (orig, entry)) in &self.entries {
            if k == &dir_key || !k.starts_with(&prefix) {
                continue;
            }
            let rel = &orig[prefix.len()..];
            if rel.contains('\\') || rel.is_empty() {
                continue;
            }
            match entry {
                FsEntry::Dir => items.push((rel.to_string(), true, 0)),
                FsEntry::File(s) => items.push((rel.to_string(), false, s.len())),
            }
        }
        items.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
        Some(items)
    }
}

/// Live Windows 11 Windows PowerShell 5.1 (`powershell.exe`) execution state.
#[derive(Clone, Debug)]
pub struct PowerShellWin11 {
    pub cwd: String,
    pub prev_cwd: Option<String>,
    pub env: BTreeMap<String, String>,
    pub vars: BTreeMap<String, String>,
    pub fs: VirtualFs,
    pub last_exit_code: i32,
    pub last_command_ok: bool,
    pub exited: bool,
    pub exit_code: i32,
    pub is_minint: bool,
    pub net_framework_v4_installed: bool,
    pub no_logo: bool,
    pub no_profile: bool,
    pub execution_policy: String,
    pub pid: u32,
    pub cmd_history: Vec<String>,
    pub history_cursor: Option<usize>,
    pub history_draft: String,
}

impl Default for PowerShellWin11 {
    fn default() -> Self {
        Self::new()
    }
}

impl PowerShellWin11 {
    pub fn new() -> Self {
        let mut env = BTreeMap::new();
        env.insert("COMPUTERNAME".to_string(), "WIN11-PC".to_string());
        env.insert("USERNAME".to_string(), "Darcy Reed".to_string());
        env.insert("USERPROFILE".to_string(), r"C:\Users\Darcy Reed".to_string());
        env.insert("OS".to_string(), "Windows_NT".to_string());
        env.insert("SYSTEMROOT".to_string(), r"C:\Windows".to_string());
        env.insert("WINDIR".to_string(), r"C:\Windows".to_string());
        env.insert(
            "COMSPEC".to_string(),
            r"C:\Windows\System32\cmd.exe".to_string(),
        );
        env.insert(
            "PSMODULEPATH".to_string(),
            r"C:\Users\Darcy Reed\Documents\WindowsPowerShell\Modules;C:\Windows\System32\WindowsPowerShell\v1.0\Modules"
                .to_string(),
        );

        Self {
            cwd: r"C:\Users\Darcy Reed".to_string(),
            prev_cwd: None,
            env,
            vars: BTreeMap::new(),
            fs: VirtualFs::new_win11(),
            last_exit_code: 0,
            last_command_ok: true,
            exited: false,
            exit_code: 0,
            is_minint: false,
            net_framework_v4_installed: true,
            no_logo: false,
            no_profile: false,
            execution_policy: "Restricted".to_string(),
            pid: 4096,
            cmd_history: Vec::new(),
            history_cursor: None,
            history_draft: String::new(),
        }
    }

    /// Records a non-empty command line into PowerShell interactive history.
    pub fn record_history(&mut self, line: &str) {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            if self.cmd_history.last().map(String::as_str) != Some(trimmed) {
                self.cmd_history.push(trimmed.to_string());
            }
        }
        self.history_cursor = None;
        self.history_draft.clear();
    }

    /// Recalls the previous command in history (Up arrow), saving the current draft on first step.
    pub fn recall_history_up(&mut self, current_input: &str) -> Option<String> {
        if self.cmd_history.is_empty() {
            return None;
        }
        let next_idx = match self.history_cursor {
            None => {
                self.history_draft = current_input.to_string();
                self.cmd_history.len() - 1
            }
            Some(0) => 0,
            Some(i) => i - 1,
        };
        self.history_cursor = Some(next_idx);
        self.cmd_history.get(next_idx).cloned()
    }

    /// Recalls the next command in history (Down arrow), restoring the saved draft at the end.
    pub fn recall_history_down(&mut self) -> Option<String> {
        let cur = self.history_cursor?;
        if cur + 1 < self.cmd_history.len() {
            let next_idx = cur + 1;
            self.history_cursor = Some(next_idx);
            self.cmd_history.get(next_idx).cloned()
        } else {
            self.history_cursor = None;
            Some(std::mem::take(&mut self.history_draft))
        }
    }

    /// Completes the trailing command or filename token in `input` (Tab autocomplete).
    pub fn tab_complete(&self, input: &str) -> Option<String> {
        let (prefix, token) = match input.rfind(char::is_whitespace) {
            Some(pos) => (&input[..=pos], &input[pos + 1..]),
            None => ("", input),
        };
        let tok_lower = token.to_ascii_lowercase();
        if prefix.is_empty() {
            // Complete command/cmdlet/alias name from COMMAND_TABLE.
            let mut matches: Vec<&str> = COMMAND_TABLE
                .iter()
                .map(|e| e.name)
                .filter(|name| name.to_ascii_lowercase().starts_with(&tok_lower))
                .collect();
            matches.sort_by_key(|s| s.to_ascii_lowercase());
            if let Some(m) = matches.first() {
                return Some((*m).to_string());
            }
        }
        // Complete filename or subdirectory in current working directory.
        let items = self.fs.list_dir(&self.cwd)?;
        for (name, _is_dir, _) in items {
            if name.to_ascii_lowercase().starts_with(&tok_lower) {
                return Some(format!("{prefix}{name}"));
            }
        }
        None
    }

    pub fn prompt(&self) -> String {
        format!("PS {}> ", self.cwd)
    }

    pub fn get_env(&self, name: &str) -> Option<String> {
        self.env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.clone())
    }

    pub fn set_env(&mut self, name: &str, value: &str) {
        if let Some(existing_key) = self
            .env
            .keys()
            .find(|k| k.eq_ignore_ascii_case(name))
            .cloned()
        {
            self.env.insert(existing_key, value.to_string());
        } else {
            self.env.insert(name.to_string(), value.to_string());
        }
    }

    pub fn get_var(&self, name: &str) -> Option<String> {
        if let Some(env_name) = strip_prefix_ci(name, "env:") {
            return self.get_env(env_name);
        }
        match name.to_ascii_lowercase().as_str() {
            "pwd" => Some(self.cwd.clone()),
            "lastexitcode" => Some(self.last_exit_code.to_string()),
            "?" => Some(if self.last_command_ok {
                "True".to_string()
            } else {
                "False".to_string()
            }),
            "true" => Some("True".to_string()),
            "false" => Some("False".to_string()),
            "null" => Some(String::new()),
            "pid" => Some(self.pid.to_string()),
            "pshome" => Some(DEFAULT_PS_HOME.to_string()),
            "psversiontable" => Some(format_ps_version_table()),
            "host" => Some(format_host_info()),
            _ => self
                .vars
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.clone()),
        }
    }

    pub fn set_var(&mut self, name: &str, value: &str) {
        if let Some(env_name) = strip_prefix_ci(name, "env:") {
            self.set_env(env_name, value);
            return;
        }
        if let Some(existing_key) = self
            .vars
            .keys()
            .find(|k| k.eq_ignore_ascii_case(name))
            .cloned()
        {
            self.vars.insert(existing_key, value.to_string());
        } else {
            self.vars.insert(name.to_string(), value.to_string());
        }
    }

    pub fn remove_var(&mut self, name: &str) -> bool {
        if let Some(env_name) = strip_prefix_ci(name, "env:") {
            if let Some(k) = self
                .env
                .keys()
                .find(|k| k.eq_ignore_ascii_case(env_name))
                .cloned()
            {
                self.env.remove(&k);
                return true;
            }
            return false;
        }
        if let Some(k) = self
            .vars
            .keys()
            .find(|k| k.eq_ignore_ascii_case(name))
            .cloned()
        {
            self.vars.remove(&k);
            true
        } else {
            false
        }
    }

    /// Runs a full `powershell.exe` command-line invocation (`_wmain` + managed `ConsoleHost`).
    pub fn run_invocation(&mut self, argv: &[&str]) -> ExecResult {
        let mut full_argv = Vec::with_capacity(argv.len() + 1);
        if argv
            .first()
            .map(|a| a.to_ascii_lowercase().ends_with("powershell.exe"))
            .unwrap_or(false)
        {
            full_argv.extend_from_slice(argv);
        } else {
            full_argv.push("powershell.exe");
            full_argv.extend_from_slice(argv);
        }

        // Phase 1: Native host ParseCommandLineArguments (0x004073D0)
        let native = match parse_native_host_args(&full_argv) {
            Ok(n) => n,
            Err(code) => {
                self.last_exit_code = code;
                self.last_command_ok = false;
                return ExecResult {
                    stdout: String::new(),
                    stderr: format!(
                        "Windows PowerShell native host failed to parse arguments (error {code}).\r\n"
                    ),
                    exit_code: code,
                };
            }
        };

        // Phase 2: _wmain (0x00405F30) MiniNT + registry + .NET v4 checks
        if let Err(code) = resolve_engine_registry_version(native.major_version, self.is_minint) {
            self.last_exit_code = code;
            self.last_command_ok = false;
            return ExecResult {
                stdout: String::new(),
                stderr: format!(
                    "Windows PowerShell version {} is not supported under MiniNT (error {code}).\r\n",
                    native.major_version
                ),
                exit_code: code,
            };
        }
        if !self.net_framework_v4_installed {
            self.last_exit_code = ERR_CLR_LAUNCH_FAILURE;
            self.last_command_ok = false;
            return ExecResult {
                stdout: String::new(),
                stderr: "Unable to initialize .NET Framework v4 runtime.\r\n".to_string(),
                exit_code: ERR_CLR_LAUNCH_FAILURE,
            };
        }
        if native.no_profile {
            self.no_profile = true;
        }

        // Phase 3: Managed ConsoleHost switches (Microsoft.PowerShell.UnmanagedPSEntry::Start)
        let mut idx = native.managed_start_index;
        let mut command_script: Option<String> = None;
        let mut file_script: Option<String> = None;

        while idx < full_argv.len() {
            let arg = full_argv[idx];
            if let Some(flag) = strip_ps_dash(arg) {
                let lower = flag.to_ascii_lowercase();
                match lower.as_str() {
                    "nologo" | "nol" => {
                        self.no_logo = true;
                        idx += 1;
                    }
                    "noprofile" | "nop" => {
                        self.no_profile = true;
                        idx += 1;
                    }
                    "noexit" | "noe" | "noninteractive" | "noni" | "sta" | "mta" => {
                        idx += 1;
                    }
                    "executionpolicy" | "ep" => {
                        if idx + 1 >= full_argv.len() {
                            return self.fail_result(
                                1,
                                "Missing an argument for parameter 'ExecutionPolicy'.\r\n",
                            );
                        }
                        self.execution_policy = full_argv[idx + 1].to_string();
                        idx += 2;
                    }
                    "windowstyle" | "w" | "inputformat" | "if" | "outputformat" | "of" => {
                        if idx + 1 >= full_argv.len() {
                            return self.fail_result(
                                1,
                                &format!("Missing an argument for parameter '{flag}'.\r\n"),
                            );
                        }
                        idx += 2;
                    }
                    "command" | "c" => {
                        let rest = &full_argv[idx + 1..];
                        command_script = Some(rest.join(" "));
                        break;
                    }
                    "encodedcommand" | "e" | "ec" | "encoded" => {
                        if idx + 1 >= full_argv.len() {
                            return self.fail_result(
                                1,
                                "Missing an argument for parameter 'EncodedCommand'.\r\n",
                            );
                        }
                        match decode_utf16le_base64(full_argv[idx + 1]) {
                            Some(decoded) => {
                                command_script = Some(decoded);
                                break;
                            }
                            None => {
                                return self.fail_result(
                                    1,
                                    "The value of EncodedCommand is not a valid Base64-encoded UTF-16LE string.\r\n",
                                );
                            }
                        }
                    }
                    "file" | "f" => {
                        if idx + 1 >= full_argv.len() {
                            return self.fail_result(
                                1,
                                "Missing an argument for parameter 'File'.\r\n",
                            );
                        }
                        file_script = Some(full_argv[idx + 1].to_string());
                        break;
                    }
                    "help" | "?" | "h" => {
                        return ExecResult {
                            stdout: format_help_text(),
                            stderr: String::new(),
                            exit_code: 0,
                        };
                    }
                    _ => {
                        // Treat unknown positional/switch text as a command.
                        command_script = Some(full_argv[idx..].join(" "));
                        break;
                    }
                }
            } else {
                command_script = Some(full_argv[idx..].join(" "));
                break;
            }
        }

        if let Some(path) = file_script {
            let norm = VirtualFs::normalize_path(&self.cwd, &path);
            let Some(script) = self.fs.read_file(&norm).map(str::to_string) else {
                return self.fail_result(
                    1,
                    &format!("The argument '{path}' to the -File parameter does not exist.\r\n"),
                );
            };
            return self.execute_script(&script);
        }

        if let Some(cmd) = command_script {
            return self.execute_script(&cmd);
        }

        // Interactive startup banner when launched with no command.
        let stdout = if self.no_logo {
            String::new()
        } else {
            STARTUP_BANNER.to_string()
        };
        ExecResult {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn fail_result(&mut self, code: i32, msg: &str) -> ExecResult {
        self.last_exit_code = code;
        self.last_command_ok = false;
        ExecResult {
            stdout: String::new(),
            stderr: msg.to_string(),
            exit_code: code,
        }
    }

    /// Executes a single PowerShell line or semicolon-separated script.
    pub fn execute_line(&mut self, line: &str) -> ExecResult {
        self.execute_script(line)
    }

    /// Executes a multi-statement PowerShell script.
    pub fn execute_script(&mut self, script: &str) -> ExecResult {
        let mut total_out = String::new();
        let mut total_err = String::new();
        let mut last_code = 0i32;

        for stmt in split_statements(script) {
            if self.exited {
                break;
            }
            let trimmed = strip_line_comment(stmt).trim();
            if trimmed.is_empty() {
                continue;
            }
            let res = self.execute_statement(trimmed);
            total_out.push_str(&res.stdout);
            total_err.push_str(&res.stderr);
            last_code = res.exit_code;
            if self.exited {
                last_code = self.exit_code;
                break;
            }
        }

        ExecResult {
            stdout: total_out,
            stderr: total_err,
            exit_code: last_code,
        }
    }

    fn execute_statement(&mut self, stmt: &str) -> ExecResult {
        let trimmed = stmt.trim();
        if trimmed.is_empty() {
            return ExecResult::default();
        }

        // Control-flow keywords first.
        if starts_with_keyword_ci(trimmed, "if") {
            return self.exec_if(trimmed);
        }
        if starts_with_keyword_ci(trimmed, "for") && !starts_with_keyword_ci(trimmed, "foreach") {
            return self.exec_for(trimmed);
        }
        if starts_with_keyword_ci(trimmed, "foreach") && trimmed[7..].trim_start().starts_with('(')
        {
            return self.exec_foreach(trimmed);
        }
        if starts_with_keyword_ci(trimmed, "while") {
            return self.exec_while(trimmed);
        }

        // Variable assignment: `$var = expr` or `$var += expr` or `$var++` / `$var--`
        if let Some(res) = self.try_exec_assignment(trimmed) {
            return res;
        }

        // Pipeline (`stage1 | stage2 | ...`)
        let stages = split_top_level(trimmed, '|');
        if stages.len() > 1 {
            return self.exec_pipeline(&stages);
        }

        self.exec_single_command(trimmed, None)
    }

    fn exec_pipeline(&mut self, stages: &[&str]) -> ExecResult {
        let mut pipe_input: Option<Vec<String>> = None;
        let mut total_err = String::new();
        let mut last_res = ExecResult::default();

        for (i, stage) in stages.iter().enumerate() {
            let res = self.exec_single_command(stage.trim(), pipe_input.as_deref());
            total_err.push_str(&res.stderr);
            if i + 1 < stages.len() {
                let lines: Vec<String> = res
                    .stdout
                    .lines()
                    .map(|l| l.trim_end_matches('\r').to_string())
                    .collect();
                pipe_input = Some(lines);
            } else {
                last_res = res;
            }
            if self.exited {
                break;
            }
        }

        ExecResult {
            stdout: last_res.stdout,
            stderr: total_err,
            exit_code: last_res.exit_code,
        }
    }

    fn exec_single_command(&mut self, raw_cmd: &str, pipe_in: Option<&[String]>) -> ExecResult {
        let (cmd_part, redirs) = parse_redirections(raw_cmd);
        let trimmed = cmd_part.trim();
        if trimmed.is_empty() {
            return ExecResult::default();
        }

        let mut res = self.dispatch_command(trimmed, pipe_in);

        // Apply redirections in order.
        let mut merge_err_to_out = false;
        let mut stdout_target: Option<(String, bool)> = None;
        let mut stderr_target: Option<(String, bool)> = None;

        for r in redirs {
            match r {
                Redirection::StdoutOverwrite(path) => stdout_target = Some((path, false)),
                Redirection::StdoutAppend(path) => stdout_target = Some((path, true)),
                Redirection::StderrOverwrite(path) => stderr_target = Some((path, false)),
                Redirection::StderrAppend(path) => stderr_target = Some((path, true)),
                Redirection::StderrToStdout => merge_err_to_out = true,
            }
        }

        if merge_err_to_out {
            res.stdout.push_str(&res.stderr);
            res.stderr.clear();
        }

        if let Some((path, append)) = stderr_target {
            let target = self.expand_token(&path);
            if !is_null_device(&target) {
                let norm = VirtualFs::normalize_path(&self.cwd, &target);
                if append {
                    self.fs.append_file(&norm, &res.stderr);
                } else {
                    self.fs.write_file(&norm, &res.stderr);
                }
            }
            res.stderr.clear();
        }

        if let Some((path, append)) = stdout_target {
            let target = self.expand_token(&path);
            if !is_null_device(&target) {
                let norm = VirtualFs::normalize_path(&self.cwd, &target);
                if append {
                    self.fs.append_file(&norm, &res.stdout);
                } else {
                    self.fs.write_file(&norm, &res.stdout);
                }
            }
            res.stdout.clear();
        }

        res
    }

    fn dispatch_command(&mut self, cmd: &str, pipe_in: Option<&[String]>) -> ExecResult {
        // Standalone `$PSVersionTable` or `$var` or expression evaluation.
        if cmd.starts_with('$') || cmd.starts_with('(') || cmd.starts_with('"') || cmd.starts_with('\'')
            || cmd.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
        {
            let val = self.eval_expr(cmd);
            self.last_command_ok = true;
            let stdout = if val.is_empty() {
                String::new()
            } else if val.ends_with('\n') {
                val
            } else {
                format!("{val}\r\n")
            };
            return ExecResult {
                stdout,
                stderr: String::new(),
                exit_code: 0,
            };
        }

        let tokens = tokenize_command(cmd);
        if tokens.is_empty() {
            return ExecResult::default();
        }

        let head = &tokens[0];
        let args = &tokens[1..];
        let head_low = head.to_ascii_lowercase();
        let (canonical, synthetic_args): (&str, Option<Vec<String>>) = if head_low == "cd.." {
            ("set-location", Some(vec!["..".to_string()]))
        } else if head_low == "cd\\" || head_low == "cd/" {
            ("set-location", Some(vec!["\\".to_string()]))
        } else {
            let c = lookup_command(head)
                .map(|e| e.target)
                .unwrap_or(head.as_str());
            (c, None)
        };
        let eff_args: &[String] = synthetic_args.as_deref().unwrap_or(args);

        let res = match canonical.to_ascii_lowercase().as_str() {
            "write-output" => self.cmd_write_output(eff_args),
            "write-host" => self.cmd_write_host(eff_args),
            "write-error" => self.cmd_write_error(eff_args),
            "get-childitem" => self.cmd_get_child_item(eff_args),
            "set-location" => self.cmd_set_location(eff_args),
            "get-location" => self.cmd_get_location(),
            "get-content" => self.cmd_get_content(eff_args),
            "set-content" => self.cmd_set_content(eff_args, pipe_in, false),
            "add-content" => self.cmd_set_content(eff_args, pipe_in, true),
            "set-variable" => self.cmd_set_variable(eff_args),
            "get-variable" => self.cmd_get_variable(eff_args),
            "remove-variable" => self.cmd_remove_variable(eff_args),
            "clear-variable" => self.cmd_clear_variable(eff_args),
            "new-item" => self.cmd_new_item(head, eff_args),
            "remove-item" => self.cmd_remove_item(eff_args),
            "copy-item" => self.cmd_copy_item(eff_args),
            "move-item" => self.cmd_move_item(eff_args),
            "rename-item" => self.cmd_rename_item(eff_args),
            "test-path" => self.cmd_test_path(eff_args),
            "select-string" => self.cmd_select_string(eff_args, pipe_in),
            "sort-object" => self.cmd_sort_object(eff_args, pipe_in),
            "measure-object" => self.cmd_measure_object(eff_args, pipe_in),
            "where-object" => self.cmd_where_object(eff_args, pipe_in),
            "foreach-object" => self.cmd_foreach_object(eff_args, pipe_in),
            "select-object" => self.cmd_select_object(eff_args, pipe_in),
            "get-alias" => self.cmd_get_alias(eff_args),
            "get-command" => self.cmd_get_command(eff_args),
            "get-host" => ExecResult {
                stdout: format_host_info(),
                stderr: String::new(),
                exit_code: 0,
            },
            "get-volume" => self.cmd_get_volume(),
            "clear-host" => ExecResult::default(),
            "ipconfig" => ExecResult {
                stdout: concat!(
                    "\r\nWindows IP Configuration\r\n\r\n",
                    "Ethernet adapter Ethernet:\r\n\r\n",
                    "   Connection-specific DNS Suffix  . : local\r\n",
                    "   IPv4 Address. . . . . . . . . . . : 192.168.1.100\r\n",
                    "   Subnet Mask . . . . . . . . . . . : 255.255.255.0\r\n",
                    "   Default Gateway . . . . . . . . . : 192.168.1.1\r\n",
                )
                .to_string(),
                stderr: String::new(),
                exit_code: 0,
            },
            "env" => {
                let mut out = String::new();
                for (k, v) in &self.env {
                    out.push_str(&format!("{k}={v}\r\n"));
                }
                ExecResult {
                    stdout: out,
                    stderr: String::new(),
                    exit_code: 0,
                }
            }
            "ver" => ExecResult {
                stdout: format!("Microsoft Windows [Version {PS_BUILD_VERSION}]\r\n"),
                stderr: String::new(),
                exit_code: 0,
            },
            "whoami" => {
                let host = self
                    .get_env("COMPUTERNAME")
                    .unwrap_or_else(|| "WIN11-PC".to_string())
                    .to_ascii_lowercase();
                let user = self
                    .get_env("USERNAME")
                    .unwrap_or_else(|| "Darcy Reed".to_string())
                    .to_ascii_lowercase();
                ExecResult {
                    stdout: format!("{host}\\{user}\r\n"),
                    stderr: String::new(),
                    exit_code: 0,
                }
            }
            "hostname" => {
                let host = self
                    .get_env("COMPUTERNAME")
                    .unwrap_or_else(|| "WIN11-PC".to_string());
                ExecResult {
                    stdout: format!("{host}\r\n"),
                    stderr: String::new(),
                    exit_code: 0,
                }
            }
            "tasklist" | "get-process" => ExecResult {
                stdout: concat!(
                    "Image Name                     PID Session Name        Session#    Mem Usage\r\n",
                    "========================= ======== ================ =========== ============\r\n",
                    "System Idle Process              0 Services                   0          8 K\r\n",
                    "System                           4 Services                   0        148 K\r\n",
                    "explorer.exe                  2184 Console                    1     84,120 K\r\n",
                    "powershell.exe                4096 Console                    1     62,480 K\r\n",
                )
                .to_string(),
                stderr: String::new(),
                exit_code: 0,
            },
            "get-help" => ExecResult {
                stdout: format_help_text(),
                stderr: String::new(),
                exit_code: 0,
            },
            "exit" => self.cmd_exit(args),
            _ => {
                self.last_command_ok = false;
                self.last_exit_code = 1;
                return ExecResult {
                    stdout: String::new(),
                    stderr: format!(
                        "{head} : The term '{head}' is not recognized as the name of a cmdlet, function, script file, or operable program.\r\n"
                    ),
                    exit_code: 1,
                };
            }
        };

        self.last_command_ok = res.exit_code == 0;
        if canonical.eq_ignore_ascii_case("exit") {
            self.last_exit_code = res.exit_code;
        }
        res
    }

    fn cmd_write_output(&self, args: &[String]) -> ExecResult {
        if args.is_empty() {
            return ExecResult::default();
        }
        let mut out = String::new();
        let mut i = 0;
        while i < args.len() {
            if args[i].eq_ignore_ascii_case("-InputObject") {
                i += 1;
                continue;
            }
            let val = self.eval_arg_token(&args[i]);
            out.push_str(&val);
            if !val.ends_with('\n') {
                out.push_str("\r\n");
            }
            i += 1;
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_write_host(&self, args: &[String]) -> ExecResult {
        let mut no_newline = false;
        let mut parts = Vec::new();
        let mut i = 0;
        while i < args.len() {
            let lower = args[i].to_ascii_lowercase();
            match lower.as_str() {
                "-nonewline" => {
                    no_newline = true;
                    i += 1;
                }
                "-foregroundcolor" | "-backgroundcolor" | "-separator" => {
                    i += 2;
                }
                _ => {
                    parts.push(self.eval_arg_token(&args[i]));
                    i += 1;
                }
            }
        }
        let mut stdout = parts.join(" ");
        if !no_newline {
            stdout.push_str("\r\n");
        }
        ExecResult {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_write_error(&mut self, args: &[String]) -> ExecResult {
        let msg: Vec<String> = args.iter().map(|a| self.eval_arg_token(a)).collect();
        self.last_exit_code = 1;
        ExecResult {
            stdout: String::new(),
            stderr: format!("Write-Error : {}\r\n", msg.join(" ")),
            exit_code: 1,
        }
    }

    fn cmd_get_child_item(&self, args: &[String]) -> ExecResult {
        let mut name_only = false;
        let mut raw_target: Option<String> = None;
        let mut i = 0;
        while i < args.len() {
            let a = &args[i];
            if a.eq_ignore_ascii_case("-Name") {
                name_only = true;
                i += 1;
            } else if a.eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                raw_target = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if !a.starts_with('-') {
                raw_target = Some(self.eval_arg_token(a));
                i += 1;
            } else {
                i += 1;
            }
        }

        if raw_target
            .as_deref()
            .map(|p| p.eq_ignore_ascii_case("env:"))
            .unwrap_or(false)
        {
            let mut out = String::from("\r\nName                           Value\r\n----                           -----\r\n");
            for (k, v) in &self.env {
                out.push_str(&format!("{k:<30} {v}\r\n"));
            }
            return ExecResult {
                stdout: out,
                stderr: String::new(),
                exit_code: 0,
            };
        }

        let target_path = raw_target
            .map(|p| VirtualFs::normalize_path(&self.cwd, &p))
            .unwrap_or_else(|| self.cwd.clone());

        let Some(entries) = self.fs.list_dir(&target_path) else {
            return ExecResult {
                stdout: String::new(),
                stderr: format!(
                    "Get-ChildItem : Cannot find path '{target_path}' because it does not exist.\r\n"
                ),
                exit_code: 1,
            };
        };

        let mut out = String::new();
        if name_only {
            for (name, _, _) in entries {
                out.push_str(&name);
                out.push_str("\r\n");
            }
        } else {
            out.push_str(&format!("\r\n    Directory: {target_path}\r\n\r\n"));
            out.push_str("Mode                 LastWriteTime         Length Name\r\n");
            out.push_str("----                 -------------         ------ ----\r\n");
            for (name, is_dir, len) in entries {
                let mode = if is_dir { "d-----" } else { "-a----" };
                let len_str = if is_dir {
                    String::new()
                } else {
                    len.to_string()
                };
                out.push_str(&format!(
                    "{mode:<6}        12/14/2026   2:00 AM {len_str:>14} {name}\r\n"
                ));
            }
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_set_location(&mut self, args: &[String]) -> ExecResult {
        let mut raw_opt: Option<String> = None;
        let mut i = 0;
        while i < args.len() {
            let a = &args[i];
            if a.eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                raw_opt = Some(self.eval_arg_token(&args[i + 1]));
                break;
            } else if a.eq_ignore_ascii_case("/d") {
                i += 1;
                continue;
            } else if a == "-" {
                raw_opt = Some("-".to_string());
                break;
            } else if a.starts_with('-') {
                i += 1;
                continue;
            } else {
                raw_opt = Some(self.eval_arg_token(a));
                break;
            }
        }

        let home = self
            .get_env("USERPROFILE")
            .unwrap_or_else(|| r"C:\Users\Darcy Reed".to_string());
        let raw = raw_opt.unwrap_or_else(|| home.clone());
        let target = if raw == "-" {
            self.prev_cwd.clone().unwrap_or_else(|| self.cwd.clone())
        } else if raw == "~" {
            home
        } else if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
            VirtualFs::normalize_path(&home, rest)
        } else {
            VirtualFs::normalize_path(&self.cwd, &raw)
        };

        if let Some(canon) = self.fs.canonical_dir(&target) {
            if !canon.eq_ignore_ascii_case(&self.cwd) {
                self.prev_cwd = Some(self.cwd.clone());
            }
            self.cwd = canon;
            ExecResult::default()
        } else {
            ExecResult {
                stdout: String::new(),
                stderr: format!(
                    "Set-Location : Cannot find path '{target}' because it does not exist.\r\n"
                ),
                exit_code: 1,
            }
        }
    }

    fn cmd_get_location(&self) -> ExecResult {
        ExecResult {
            stdout: format!("\r\nPath\r\n----\r\n{}\r\n\r\n", self.cwd),
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_get_content(&self, args: &[String]) -> ExecResult {
        let path_arg = args.iter().find(|a| !a.starts_with('-'));
        let Some(raw) = path_arg else {
            return ExecResult {
                stdout: String::new(),
                stderr: "Get-Content : Missing path argument.\r\n".to_string(),
                exit_code: 1,
            };
        };
        let norm = VirtualFs::normalize_path(&self.cwd, &self.eval_arg_token(raw));
        let Some(data) = self.fs.read_file(&norm) else {
            return ExecResult {
                stdout: String::new(),
                stderr: format!(
                    "Get-Content : Cannot find path '{norm}' because it does not exist.\r\n"
                ),
                exit_code: 1,
            };
        };
        let mut out = String::new();
        for line in data.lines() {
            out.push_str(line.trim_end_matches('\r'));
            out.push_str("\r\n");
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_set_content(
        &mut self,
        args: &[String],
        pipe_in: Option<&[String]>,
        append: bool,
    ) -> ExecResult {
        let mut path: Option<String> = None;
        let mut value: Option<String> = None;
        let mut i = 0;
        while i < args.len() {
            if args[i].eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                path = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Value") && i + 1 < args.len() {
                value = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if path.is_none() {
                path = Some(self.eval_arg_token(&args[i]));
                i += 1;
            } else if value.is_none() {
                value = Some(self.eval_arg_token(&args[i]));
                i += 1;
            } else {
                i += 1;
            }
        }
        let Some(p) = path else {
            return ExecResult {
                stdout: String::new(),
                stderr: "Set-Content : Missing path argument.\r\n".to_string(),
                exit_code: 1,
            };
        };
        let content = if let Some(v) = value {
            format!("{v}\r\n")
        } else if let Some(lines) = pipe_in {
            let mut s = lines.join("\r\n");
            if !s.is_empty() {
                s.push_str("\r\n");
            }
            s
        } else {
            String::new()
        };
        let norm = VirtualFs::normalize_path(&self.cwd, &p);
        if append {
            self.fs.append_file(&norm, &content);
        } else {
            self.fs.write_file(&norm, &content);
        }
        ExecResult::default()
    }

    fn cmd_set_variable(&mut self, args: &[String]) -> ExecResult {
        let mut name: Option<String> = None;
        let mut value: Option<String> = None;
        let mut i = 0;
        while i < args.len() {
            if args[i].eq_ignore_ascii_case("-Name") && i + 1 < args.len() {
                name = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Value") && i + 1 < args.len() {
                value = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if name.is_none() {
                name = Some(self.eval_arg_token(&args[i]));
                i += 1;
            } else if value.is_none() {
                value = Some(self.eval_arg_token(&args[i]));
                i += 1;
            } else {
                i += 1;
            }
        }
        let Some(n) = name else {
            return ExecResult {
                stdout: String::new(),
                stderr: "Set-Variable : Missing variable name.\r\n".to_string(),
                exit_code: 1,
            };
        };
        let clean_name = n.trim_start_matches('$');
        self.set_var(clean_name, value.as_deref().unwrap_or(""));
        ExecResult::default()
    }

    fn cmd_get_variable(&self, args: &[String]) -> ExecResult {
        let mut out = String::new();
        if let Some(arg) = args.iter().find(|a| !a.starts_with('-')) {
            let name = self.eval_arg_token(arg);
            let clean = name.trim_start_matches('$');
            if let Some(val) = self.get_var(clean) {
                if args.iter().any(|a| a.eq_ignore_ascii_case("-ValueOnly")) {
                    out.push_str(&val);
                    out.push_str("\r\n");
                } else {
                    out.push_str(&format!("{clean:<24} {val}\r\n"));
                }
                return ExecResult {
                    stdout: out,
                    stderr: String::new(),
                    exit_code: 0,
                };
            }
            return ExecResult {
                stdout: String::new(),
                stderr: format!("Get-Variable : Cannot find a variable with the name '{clean}'.\r\n"),
                exit_code: 1,
            };
        }
        for (k, v) in &self.vars {
            out.push_str(&format!("{k:<24} {v}\r\n"));
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_remove_variable(&mut self, args: &[String]) -> ExecResult {
        let Some(arg) = args.iter().find(|a| !a.starts_with('-')) else {
            return ExecResult {
                stdout: String::new(),
                stderr: "Remove-Variable : Missing variable name.\r\n".to_string(),
                exit_code: 1,
            };
        };
        let name = self.eval_arg_token(arg);
        let clean = name.trim_start_matches('$');
        if self.remove_var(clean) {
            ExecResult::default()
        } else {
            ExecResult {
                stdout: String::new(),
                stderr: format!("Remove-Variable : Cannot find a variable with the name '{clean}'.\r\n"),
                exit_code: 1,
            }
        }
    }

    fn cmd_clear_variable(&mut self, args: &[String]) -> ExecResult {
        if let Some(arg) = args.iter().find(|a| !a.starts_with('-')) {
            let name = self.eval_arg_token(arg);
            let clean = name.trim_start_matches('$');
            self.set_var(clean, "");
        }
        ExecResult::default()
    }

    fn cmd_new_item(&mut self, invoked_as: &str, args: &[String]) -> ExecResult {
        let mut is_dir = invoked_as.eq_ignore_ascii_case("md")
            || invoked_as.eq_ignore_ascii_case("mkdir");
        let mut path: Option<String> = None;
        let mut value = String::new();
        let mut i = 0;
        while i < args.len() {
            if args[i].eq_ignore_ascii_case("-ItemType") && i + 1 < args.len() {
                is_dir = args[i + 1].eq_ignore_ascii_case("Directory");
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                path = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Value") && i + 1 < args.len() {
                value = self.eval_arg_token(&args[i + 1]);
                i += 2;
            } else if !args[i].starts_with('-') && path.is_none() {
                path = Some(self.eval_arg_token(&args[i]));
                i += 1;
            } else {
                i += 1;
            }
        }
        let Some(p) = path else {
            return ExecResult {
                stdout: String::new(),
                stderr: "New-Item : Missing path argument.\r\n".to_string(),
                exit_code: 1,
            };
        };
        let norm = VirtualFs::normalize_path(&self.cwd, &p);
        if is_dir {
            self.fs.mkdir_p(&norm);
        } else {
            self.fs.write_file(&norm, &value);
        }
        ExecResult {
            stdout: format!("{norm}\r\n"),
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_remove_item(&mut self, args: &[String]) -> ExecResult {
        let recurse = args
            .iter()
            .any(|a| a.eq_ignore_ascii_case("-Recurse") || a.eq_ignore_ascii_case("-Force"));
        let Some(raw) = args.iter().find(|a| !a.starts_with('-')) else {
            return ExecResult {
                stdout: String::new(),
                stderr: "Remove-Item : Missing path argument.\r\n".to_string(),
                exit_code: 1,
            };
        };
        let norm = VirtualFs::normalize_path(&self.cwd, &self.eval_arg_token(raw));
        if self.fs.remove(&norm, recurse) {
            ExecResult::default()
        } else {
            ExecResult {
                stdout: String::new(),
                stderr: format!(
                    "Remove-Item : Cannot find path '{norm}' because it does not exist.\r\n"
                ),
                exit_code: 1,
            }
        }
    }

    fn cmd_copy_item(&mut self, args: &[String]) -> ExecResult {
        let pos: Vec<String> = args
            .iter()
            .filter(|a| !a.starts_with('-'))
            .map(|a| self.eval_arg_token(a))
            .collect();
        if pos.len() < 2 {
            return ExecResult {
                stdout: String::new(),
                stderr: "Copy-Item : Source and destination paths are required.\r\n".to_string(),
                exit_code: 1,
            };
        }
        let src = VirtualFs::normalize_path(&self.cwd, &pos[0]);
        let dst = VirtualFs::normalize_path(&self.cwd, &pos[1]);
        let Some(data) = self.fs.read_file(&src).map(str::to_string) else {
            return ExecResult {
                stdout: String::new(),
                stderr: format!("Copy-Item : Cannot find path '{src}'.\r\n"),
                exit_code: 1,
            };
        };
        self.fs.write_file(&dst, &data);
        ExecResult::default()
    }

    fn cmd_move_item(&mut self, args: &[String]) -> ExecResult {
        let res = self.cmd_copy_item(args);
        if res.exit_code != 0 {
            return res;
        }
        if let Some(src_arg) = args.iter().find(|a| !a.starts_with('-')) {
            let src = VirtualFs::normalize_path(&self.cwd, &self.eval_arg_token(src_arg));
            self.fs.remove(&src, false);
        }
        ExecResult::default()
    }

    fn cmd_rename_item(&mut self, args: &[String]) -> ExecResult {
        self.cmd_move_item(args)
    }

    fn cmd_test_path(&self, args: &[String]) -> ExecResult {
        let Some(raw) = args.iter().find(|a| !a.starts_with('-')) else {
            return ExecResult {
                stdout: "False\r\n".to_string(),
                stderr: String::new(),
                exit_code: 0,
            };
        };
        let norm = VirtualFs::normalize_path(&self.cwd, &self.eval_arg_token(raw));
        let exists = self.fs.exists(&norm);
        ExecResult {
            stdout: if exists {
                "True\r\n".to_string()
            } else {
                "False\r\n".to_string()
            },
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_select_string(&self, args: &[String], pipe_in: Option<&[String]>) -> ExecResult {
        let mut pattern: Option<String> = None;
        let mut path: Option<String> = None;
        let mut case_sensitive = false;
        let mut i = 0;
        while i < args.len() {
            if args[i].eq_ignore_ascii_case("-CaseSensitive") {
                case_sensitive = true;
                i += 1;
            } else if args[i].eq_ignore_ascii_case("-Pattern") && i + 1 < args.len() {
                pattern = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                path = Some(self.eval_arg_token(&args[i + 1]));
                i += 2;
            } else if !args[i].starts_with('-') {
                if pattern.is_none() {
                    pattern = Some(self.eval_arg_token(&args[i]));
                } else if path.is_none() {
                    path = Some(self.eval_arg_token(&args[i]));
                }
                i += 1;
            } else {
                i += 1;
            }
        }

        let Some(pat) = pattern else {
            return ExecResult {
                stdout: String::new(),
                stderr: "Select-String : Missing pattern.\r\n".to_string(),
                exit_code: 1,
            };
        };

        let owned_lines: Vec<String>;
        let lines: &[String] = if let Some(p) = path {
            let norm = VirtualFs::normalize_path(&self.cwd, &p);
            let Some(data) = self.fs.read_file(&norm) else {
                return ExecResult {
                    stdout: String::new(),
                    stderr: format!("Select-String : Cannot find path '{norm}'.\r\n"),
                    exit_code: 1,
                };
            };
            owned_lines = data
                .lines()
                .map(|l| l.trim_end_matches('\r').to_string())
                .collect();
            &owned_lines
        } else if let Some(inp) = pipe_in {
            inp
        } else {
            &[]
        };

        let mut out = String::new();
        for line in lines {
            let matched = if case_sensitive {
                line.contains(&pat)
            } else {
                line.to_ascii_lowercase().contains(&pat.to_ascii_lowercase())
            };
            if matched {
                out.push_str(line);
                out.push_str("\r\n");
            }
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_sort_object(&self, args: &[String], pipe_in: Option<&[String]>) -> ExecResult {
        let descending = args.iter().any(|a| a.eq_ignore_ascii_case("-Descending"));
        let unique = args.iter().any(|a| a.eq_ignore_ascii_case("-Unique"));
        let mut items: Vec<String> = pipe_in.map(|s| s.to_vec()).unwrap_or_default();
        items.sort_by(|a, b| {
            let ord = a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase());
            if descending {
                ord.reverse()
            } else {
                ord
            }
        });
        if unique {
            items.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        }
        let mut out = String::new();
        for item in items {
            out.push_str(&item);
            out.push_str("\r\n");
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_measure_object(&self, args: &[String], pipe_in: Option<&[String]>) -> ExecResult {
        let lines = pipe_in.unwrap_or(&[]);
        let want_line = args.iter().any(|a| a.eq_ignore_ascii_case("-Line"));
        let want_word = args.iter().any(|a| a.eq_ignore_ascii_case("-Word"));
        let want_char = args.iter().any(|a| a.eq_ignore_ascii_case("-Character"));
        if want_line || want_word || want_char {
            let line_count = lines.len();
            let word_count: usize = lines.iter().map(|l| l.split_whitespace().count()).sum();
            let char_count: usize = lines.iter().map(|l| l.chars().count()).sum();
            return ExecResult {
                stdout: format!(
                    "Lines : {line_count}\r\nWords : {word_count}\r\nCharacters : {char_count}\r\n"
                ),
                stderr: String::new(),
                exit_code: 0,
            };
        }
        ExecResult {
            stdout: format!("Count : {}\r\n", lines.len()),
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_where_object(&mut self, args: &[String], pipe_in: Option<&[String]>) -> ExecResult {
        let Some(lines) = pipe_in else {
            return ExecResult::default();
        };
        let block = extract_script_block(args);
        let mut out = String::new();
        for item in lines {
            self.set_var("_", item);
            self.set_var("PSItem", item);
            if self.eval_condition(&block) {
                out.push_str(item);
                out.push_str("\r\n");
            }
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_foreach_object(&mut self, args: &[String], pipe_in: Option<&[String]>) -> ExecResult {
        let Some(lines) = pipe_in else {
            return ExecResult::default();
        };
        let block = extract_script_block(args);
        let mut out = String::new();
        let mut err = String::new();
        let mut code = 0;
        for item in lines {
            self.set_var("_", item);
            self.set_var("PSItem", item);
            let res = self.execute_script(&block);
            out.push_str(&res.stdout);
            err.push_str(&res.stderr);
            code = res.exit_code;
        }
        ExecResult {
            stdout: out,
            stderr: err,
            exit_code: code,
        }
    }

    fn cmd_select_object(&self, args: &[String], pipe_in: Option<&[String]>) -> ExecResult {
        let Some(lines) = pipe_in else {
            return ExecResult::default();
        };
        let mut first: Option<usize> = None;
        let mut last: Option<usize> = None;
        let mut skip: usize = 0;
        let mut i = 0;
        while i < args.len() {
            if args[i].eq_ignore_ascii_case("-First") && i + 1 < args.len() {
                first = args[i + 1].parse().ok();
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Last") && i + 1 < args.len() {
                last = args[i + 1].parse().ok();
                i += 2;
            } else if args[i].eq_ignore_ascii_case("-Skip") && i + 1 < args.len() {
                skip = args[i + 1].parse().unwrap_or(0);
                i += 2;
            } else {
                i += 1;
            }
        }
        let sliced: Vec<&String> = if let Some(n) = last {
            let start = lines.len().saturating_sub(n);
            lines[start..].iter().collect()
        } else {
            let iter = lines.iter().skip(skip);
            match first {
                Some(n) => iter.take(n).collect(),
                None => iter.collect(),
            }
        };
        let mut out = String::new();
        for l in sliced {
            out.push_str(l);
            out.push_str("\r\n");
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_get_alias(&self, args: &[String]) -> ExecResult {
        let filter = args.iter().find(|a| !a.starts_with('-')).map(|a| self.eval_arg_token(a));
        let mut out = String::new();
        for entry in COMMAND_TABLE.iter().filter(|e| e.kind == CommandKind::Alias) {
            if let Some(ref f) = filter {
                if !entry.name.eq_ignore_ascii_case(f) {
                    continue;
                }
            }
            out.push_str(&format!("Alias   {:<12} -> {}\r\n", entry.name, entry.target));
        }
        if filter.is_some() && out.is_empty() {
            return ExecResult {
                stdout: String::new(),
                stderr: format!(
                    "Get-Alias : This command cannot find a matching alias because an alias with the name '{}' does not exist.\r\n",
                    filter.unwrap_or_default()
                ),
                exit_code: 1,
            };
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_get_command(&self, args: &[String]) -> ExecResult {
        let filter = args.iter().find(|a| !a.starts_with('-')).map(|a| self.eval_arg_token(a));
        let mut out = String::new();
        for entry in COMMAND_TABLE {
            if let Some(ref f) = filter {
                if !wildcard_match_ci(f, entry.name) {
                    continue;
                }
            }
            let kind = match entry.kind {
                CommandKind::Cmdlet => "Cmdlet",
                CommandKind::Alias => "Alias",
                CommandKind::Keyword => "Keyword",
                CommandKind::NativeShim => "Application",
            };
            out.push_str(&format!("{kind:<12} {:<20} {}\r\n", entry.name, entry.module));
        }
        ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_get_volume(&self) -> ExecResult {
        let stdout = format!(
            "DriveLetter FriendlyName FileSystemType DriveType HealthStatus OperationalStatus\r\n\
             ----------- ------------ -------------- --------- ------------ -----------------\r\n\
             C           {:<12} NTFS           Fixed     Healthy      OK\r\n",
            self.fs.volume_label
        );
        ExecResult {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn cmd_exit(&mut self, args: &[String]) -> ExecResult {
        let code = args
            .first()
            .and_then(|a| self.eval_expr(a).trim().parse::<i32>().ok())
            .unwrap_or(0);
        self.exited = true;
        self.exit_code = code;
        self.last_exit_code = code;
        ExecResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: code,
        }
    }

    fn try_exec_assignment(&mut self, stmt: &str) -> Option<ExecResult> {
        let trimmed = stmt.trim();
        if !trimmed.starts_with('$') {
            return None;
        }
        // Postfix increment/decrement: `$i++` or `$i--`
        if let Some(var_part) = trimmed.strip_suffix("++") {
            let name = var_part.trim().trim_start_matches('$');
            if is_valid_var_name(name) {
                let cur: i64 = self
                    .get_var(name)
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                self.set_var(name, &(cur + 1).to_string());
                return Some(ExecResult::default());
            }
        }
        if let Some(var_part) = trimmed.strip_suffix("--") {
            let name = var_part.trim().trim_start_matches('$');
            if is_valid_var_name(name) {
                let cur: i64 = self
                    .get_var(name)
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                self.set_var(name, &(cur - 1).to_string());
                return Some(ExecResult::default());
            }
        }

        // Find top-level `=`, `+=`, `-=`
        let eq_pos = find_top_level_char(trimmed, '=')?;
        let lhs_raw = trimmed[..eq_pos].trim();
        let rhs_raw = trimmed[eq_pos + 1..].trim();

        let (op, var_raw) = if let Some(v) = lhs_raw.strip_suffix('+') {
            ("+", v.trim())
        } else if let Some(v) = lhs_raw.strip_suffix('-') {
            ("-", v.trim())
        } else {
            ("=", lhs_raw)
        };

        let name = var_raw.strip_prefix('$')?;
        if !is_valid_var_name(name) {
            return None;
        }
        let rhs_val = self.eval_expr(rhs_raw);
        let final_val = match op {
            "+" => {
                let cur = self.get_var(name).unwrap_or_default();
                if let (Ok(a), Ok(b)) = (cur.parse::<i64>(), rhs_val.parse::<i64>()) {
                    (a + b).to_string()
                } else {
                    format!("{cur}{rhs_val}")
                }
            }
            "-" => {
                let cur: i64 = self
                    .get_var(name)
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                let b: i64 = rhs_val.parse().unwrap_or(0);
                (cur - b).to_string()
            }
            _ => rhs_val,
        };
        self.set_var(name, &final_val);
        Some(ExecResult::default())
    }

    fn exec_if(&mut self, stmt: &str) -> ExecResult {
        let mut rest = stmt.trim();
        loop {
            if starts_with_keyword_ci(rest, "if") {
                rest = rest[2..].trim_start();
            } else if starts_with_keyword_ci(rest, "elseif") {
                rest = rest[6..].trim_start();
            } else if starts_with_keyword_ci(rest, "else") {
                rest = rest[4..].trim_start();
                if let Some((body, _)) = extract_braced(rest) {
                    return self.execute_script(body);
                }
                return ExecResult::default();
            } else {
                return ExecResult::default();
            }

            let Some((cond, after_cond)) = extract_paren(rest) else {
                return self.fail_result(1, "Missing condition in if statement.\r\n");
            };
            let Some((body, after_body)) = extract_braced(after_cond.trim_start()) else {
                return self.fail_result(1, "Missing body block in if statement.\r\n");
            };
            if self.eval_condition(cond) {
                return self.execute_script(body);
            }
            rest = after_body.trim_start();
            if rest.is_empty() {
                return ExecResult::default();
            }
        }
    }

    fn exec_for(&mut self, stmt: &str) -> ExecResult {
        let rest = stmt.trim()[3..].trim_start();
        let Some((header, after_header)) = extract_paren(rest) else {
            return self.fail_result(1, "Missing header in for statement.\r\n");
        };
        let Some((body, _)) = extract_braced(after_header.trim_start()) else {
            return self.fail_result(1, "Missing body block in for statement.\r\n");
        };
        let parts = split_top_level(header, ';');
        if parts.len() != 3 {
            return self.fail_result(1, "Invalid for loop header.\r\n");
        }
        let init = parts[0].trim();
        let cond = parts[1].trim();
        let step = parts[2].trim();

        if !init.is_empty() {
            self.execute_statement(init);
        }
        let mut out = String::new();
        let mut err = String::new();
        let mut code = 0;
        let mut guard = 0usize;
        while (cond.is_empty() || self.eval_condition(cond)) && !self.exited && guard < 10_000 {
            guard += 1;
            let res = self.execute_script(body);
            out.push_str(&res.stdout);
            err.push_str(&res.stderr);
            code = res.exit_code;
            if self.exited {
                break;
            }
            if !step.is_empty() {
                self.execute_statement(step);
            }
        }
        ExecResult {
            stdout: out,
            stderr: err,
            exit_code: code,
        }
    }

    fn exec_foreach(&mut self, stmt: &str) -> ExecResult {
        let rest = stmt.trim()[7..].trim_start();
        let Some((header, after_header)) = extract_paren(rest) else {
            return self.fail_result(1, "Missing header in foreach statement.\r\n");
        };
        let Some((body, _)) = extract_braced(after_header.trim_start()) else {
            return self.fail_result(1, "Missing body block in foreach statement.\r\n");
        };
        let lower = header.to_ascii_lowercase();
        let Some(in_pos) = lower.find(" in ") else {
            return self.fail_result(1, "Missing 'in' keyword in foreach statement.\r\n");
        };
        let var_name = header[..in_pos].trim().trim_start_matches('$');
        let list_raw = header[in_pos + 4..].trim();
        let items: Vec<String> = if let Some(dotdot) = list_raw.find("..") {
            let start: i64 = self.eval_expr(&list_raw[..dotdot]).parse().unwrap_or(0);
            let end: i64 = self.eval_expr(&list_raw[dotdot + 2..]).parse().unwrap_or(0);
            if start <= end {
                (start..=end).map(|n| n.to_string()).collect()
            } else {
                (end..=start).rev().map(|n| n.to_string()).collect()
            }
        } else {
            split_top_level(list_raw, ',')
                .into_iter()
                .map(|s| self.eval_expr(s.trim()))
                .collect()
        };

        let mut out = String::new();
        let mut err = String::new();
        let mut code = 0;
        for item in items {
            self.set_var(var_name, &item);
            let res = self.execute_script(body);
            out.push_str(&res.stdout);
            err.push_str(&res.stderr);
            code = res.exit_code;
            if self.exited {
                break;
            }
        }
        ExecResult {
            stdout: out,
            stderr: err,
            exit_code: code,
        }
    }

    fn exec_while(&mut self, stmt: &str) -> ExecResult {
        let rest = stmt.trim()[5..].trim_start();
        let Some((cond, after_cond)) = extract_paren(rest) else {
            return self.fail_result(1, "Missing condition in while statement.\r\n");
        };
        let Some((body, _)) = extract_braced(after_cond.trim_start()) else {
            return self.fail_result(1, "Missing body block in while statement.\r\n");
        };
        let mut out = String::new();
        let mut err = String::new();
        let mut code = 0;
        let mut guard = 0usize;
        while self.eval_condition(cond) && !self.exited && guard < 10_000 {
            guard += 1;
            let res = self.execute_script(body);
            out.push_str(&res.stdout);
            err.push_str(&res.stderr);
            code = res.exit_code;
        }
        ExecResult {
            stdout: out,
            stderr: err,
            exit_code: code,
        }
    }

    fn eval_condition(&self, raw: &str) -> bool {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return false;
        }
        // Strip outer parentheses if they wrap the entire expression.
        if let Some((inner, rest)) = extract_paren(trimmed) {
            if rest.trim().is_empty() {
                return self.eval_condition(inner);
            }
        }
        if let Some((l, r)) = split_operator_ci(trimmed, "-or") {
            return self.eval_condition(l) || self.eval_condition(r);
        }
        if let Some((l, r)) = split_operator_ci(trimmed, "-and") {
            return self.eval_condition(l) && self.eval_condition(r);
        }
        if let Some(rest) = strip_prefix_ci(trimmed, "-not ") {
            return !self.eval_condition(rest);
        }
        if let Some(rest) = trimmed.strip_prefix('!') {
            return !self.eval_condition(rest);
        }

        for op in [
            "-ceq", "-ieq", "-eq", "-cne", "-ine", "-ne", "-lt", "-le", "-gt", "-ge", "-like",
            "-notlike", "-match",
        ] {
            if let Some((l, r)) = split_operator_ci(trimmed, op) {
                let lv = self.eval_expr(l);
                let rv = self.eval_expr(r);
                return compare_ps_values(&lv, &rv, op);
            }
        }

        let v = self.eval_expr(trimmed);
        !v.is_empty() && !v.eq_ignore_ascii_case("false") && v != "0"
    }

    fn eval_expr(&self, raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        if let Some((inner, rest)) = extract_paren(trimmed) {
            if rest.trim().is_empty() {
                return self.eval_expr(inner);
            }
        }
        // Single-quoted literal string (no variable expansion).
        if trimmed.len() >= 2 && trimmed.starts_with('\'') && trimmed.ends_with('\'') {
            return trimmed[1..trimmed.len() - 1].replace("''", "'");
        }
        // Double-quoted interpolated string.
        if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
            return self.expand_double_quoted(&trimmed[1..trimmed.len() - 1]);
        }
        // Binary arithmetic: `+`, `-`, `*`, `/`, `%` (lowest precedence first).
        for op in ['+', '-'] {
            if let Some(pos) = find_top_level_arith_op(trimmed, op) {
                let lv = self.eval_expr(&trimmed[..pos]);
                let rv = self.eval_expr(&trimmed[pos + 1..]);
                if let (Ok(a), Ok(b)) = (lv.parse::<i64>(), rv.parse::<i64>()) {
                    return if op == '+' {
                        (a + b).to_string()
                    } else {
                        (a - b).to_string()
                    };
                }
                if op == '+' {
                    return format!("{lv}{rv}");
                }
            }
        }
        for op in ['*', '/', '%'] {
            if let Some(pos) = find_top_level_arith_op(trimmed, op) {
                let lv = self.eval_expr(&trimmed[..pos]);
                let rv = self.eval_expr(&trimmed[pos + 1..]);
                if let (Ok(a), Ok(b)) = (lv.parse::<i64>(), rv.parse::<i64>()) {
                    return match op {
                        '*' => (a * b).to_string(),
                        '/' if b != 0 => (a / b).to_string(),
                        '%' if b != 0 => (a % b).to_string(),
                        _ => "0".to_string(),
                    };
                }
            }
        }

        // Variable reference: `$name` or `$PSVersionTable.PSVersion`
        if let Some(var_expr) = trimmed.strip_prefix('$') {
            if let Some(dot) = var_expr.find('.') {
                let base = &var_expr[..dot];
                let prop = &var_expr[dot + 1..];
                if base.eq_ignore_ascii_case("PSVersionTable") {
                    return ps_version_table_property(prop).unwrap_or_default().to_string();
                }
            }
            return self.get_var(var_expr).unwrap_or_default();
        }

        trimmed.to_string()
    }

    fn eval_arg_token(&self, tok: &str) -> String {
        if tok.starts_with('\'') || tok.starts_with('"') || tok.starts_with('$') || tok.starts_with('(') {
            self.eval_expr(tok)
        } else {
            self.expand_double_quoted(tok)
        }
    }

    fn expand_token(&self, tok: &str) -> String {
        self.eval_arg_token(tok)
    }

    fn expand_double_quoted(&self, s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        let bytes = s.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'`' && i + 1 < bytes.len() {
                match bytes[i + 1] {
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    other => out.push(other as char),
                }
                i += 2;
                continue;
            }
            if bytes[i] == b'$' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'(' {
                    if let Some((inner, rest)) = extract_paren(&s[i + 1..]) {
                        out.push_str(&self.eval_expr(inner));
                        i = s.len() - rest.len();
                        continue;
                    }
                }
                let start = i + 1;
                let mut end = start;
                if end < bytes.len() && bytes[end] == b'?' {
                    end += 1;
                } else {
                    while end < bytes.len()
                        && (bytes[end].is_ascii_alphanumeric()
                            || bytes[end] == b'_'
                            || bytes[end] == b':')
                    {
                        end += 1;
                    }
                }
                if end > start {
                    let var_name = &s[start..end];
                    if let Some(val) = self.get_var(var_name) {
                        out.push_str(&val);
                    }
                    i = end;
                    continue;
                }
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }
}

/// Formats `$PSVersionTable` matching Windows 11 22H2 Windows PowerShell 5.1 output.
pub fn format_ps_version_table() -> String {
    let compat = format!("{{{}}}", PS_COMPATIBLE_VERSIONS.join(", "));
    format!(
        "Name                           Value\r\n\
         ----                           -----\r\n\
         PSVersion                      {PS_VERSION}\r\n\
         PSEdition                      {PS_EDITION}\r\n\
         PSCompatibleVersions           {compat}\r\n\
         BuildVersion                   {PS_BUILD_VERSION}\r\n\
         CLRVersion                     {PS_CLR_VERSION}\r\n\
         WSManStackVersion              {PS_WSMAN_STACK_VERSION}\r\n\
         PSRemotingProtocolVersion      {PS_REMOTING_PROTOCOL_VERSION}\r\n\
         SerializationVersion           {PS_SERIALIZATION_VERSION}\r\n"
    )
}

pub fn ps_version_table_property(prop: &str) -> Option<&'static str> {
    match prop.to_ascii_lowercase().as_str() {
        "psversion" => Some(PS_VERSION),
        "psedition" => Some(PS_EDITION),
        "buildversion" => Some(PS_BUILD_VERSION),
        "clrversion" => Some(PS_CLR_VERSION),
        "wsmanstackversion" => Some(PS_WSMAN_STACK_VERSION),
        "psremotingprotocolversion" => Some(PS_REMOTING_PROTOCOL_VERSION),
        "serializationversion" => Some(PS_SERIALIZATION_VERSION),
        _ => None,
    }
}

fn format_host_info() -> String {
    format!(
        "Name             : ConsoleHost\r\n\
         Version          : {PS_VERSION}\r\n\
         InstanceId       : 00000000-0000-0000-0000-000000000000\r\n\
         CurrentCulture   : en-US\r\n\
         CurrentUICulture : en-US\r\n"
    )
}

fn format_help_text() -> String {
    concat!(
        "PowerShell[.exe] [-PSConsoleFile <file> | -Version <version>]\r\n",
        "    [-NoLogo] [-NoExit] [-Sta] [-Mta] [-NoProfile] [-NonInteractive]\r\n",
        "    [-InputFormat {Text | XML}] [-OutputFormat {Text | XML}]\r\n",
        "    [-WindowStyle <style>] [-EncodedCommand <Base64EncodedCommand>]\r\n",
        "    [-ExecutionPolicy <ExecutionPolicy>] [-File <filePath> <args>]\r\n",
        "    [-Command { - | <script-block> [-args <arg-array>] | <string> [<CommandParameters>] }]\r\n"
    )
    .to_string()
}

/// Decodes a Base64-encoded UTF-16LE string (used by `-EncodedCommand` / `-e`).
pub fn decode_utf16le_base64(input: &str) -> Option<String> {
    let bytes = decode_base64(input)?;
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16(&units).ok()
}

/// Encodes a UTF-8 string into PowerShell `-EncodedCommand` Base64 (UTF-16LE).
pub fn encode_utf16le_base64(text: &str) -> String {
    let mut raw = Vec::with_capacity(text.len() * 2);
    for u in text.encode_utf16() {
        raw.extend_from_slice(&u.to_le_bytes());
    }
    encode_base64(&raw)
}

fn decode_base64(input: &str) -> Option<Vec<u8>> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (idx, &ch) in chunk.iter().enumerate() {
            if ch == b'=' {
                vals[idx] = 0;
                pad += 1;
            } else {
                let pos = TABLE.iter().position(|&t| t == ch)?;
                vals[idx] = pos as u8;
            }
        }
        let n = ((vals[0] as u32) << 18)
            | ((vals[1] as u32) << 12)
            | ((vals[2] as u32) << 6)
            | (vals[3] as u32);
        out.push(((n >> 16) & 0xFF) as u8);
        if pad < 2 {
            out.push(((n >> 8) & 0xFF) as u8);
        }
        if pad < 1 {
            out.push((n & 0xFF) as u8);
        }
    }
    Some(out)
}

fn encode_base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[derive(Clone, Debug)]
enum Redirection {
    StdoutOverwrite(String),
    StdoutAppend(String),
    StderrOverwrite(String),
    StderrAppend(String),
    StderrToStdout,
}

fn parse_redirections(cmd: &str) -> (String, Vec<Redirection>) {
    let mut clean = String::new();
    let mut redirs = Vec::new();
    let chars: Vec<char> = cmd.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;
    let mut brace_depth = 0usize;

    while i < chars.len() {
        let c = chars[i];
        if c == '\'' && !in_double {
            in_single = !in_single;
            clean.push(c);
            i += 1;
            continue;
        }
        if c == '"' && !in_single {
            in_double = !in_double;
            clean.push(c);
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if c == '{' {
                brace_depth += 1;
            } else if c == '}' {
                brace_depth = brace_depth.saturating_sub(1);
            }
            if brace_depth == 0 {
                // Check `2>&1`
                if c == '2'
                    && i + 3 < chars.len()
                    && chars[i + 1] == '>'
                    && chars[i + 2] == '&'
                    && chars[i + 3] == '1'
                {
                    redirs.push(Redirection::StderrToStdout);
                    i += 4;
                    continue;
                }
                // Check `2>>` or `2>`
                if c == '2' && i + 1 < chars.len() && chars[i + 1] == '>' {
                    let append = i + 2 < chars.len() && chars[i + 2] == '>';
                    i += if append { 3 } else { 2 };
                    let target = take_redir_target(&chars, &mut i);
                    if !target.is_empty() {
                        redirs.push(if append {
                            Redirection::StderrAppend(target)
                        } else {
                            Redirection::StderrOverwrite(target)
                        });
                    }
                    continue;
                }
                // Check `>>` or `>`
                if c == '>' {
                    let append = i + 1 < chars.len() && chars[i + 1] == '>';
                    i += if append { 2 } else { 1 };
                    let target = take_redir_target(&chars, &mut i);
                    if !target.is_empty() {
                        redirs.push(if append {
                            Redirection::StdoutAppend(target)
                        } else {
                            Redirection::StdoutOverwrite(target)
                        });
                    }
                    continue;
                }
            }
        }
        clean.push(c);
        i += 1;
    }
    (clean, redirs)
}

fn take_redir_target(chars: &[char], i: &mut usize) -> String {
    while *i < chars.len() && chars[*i].is_whitespace() {
        *i += 1;
    }
    let mut target = String::new();
    let mut quote: Option<char> = None;
    while *i < chars.len() {
        let c = chars[*i];
        if let Some(q) = quote {
            target.push(c);
            *i += 1;
            if c == q {
                break;
            }
        } else if c == '"' || c == '\'' {
            quote = Some(c);
            target.push(c);
            *i += 1;
        } else if c.is_whitespace() || c == '>' || c == '|' {
            break;
        } else {
            target.push(c);
            *i += 1;
        }
    }
    target
}

fn is_null_device(target: &str) -> bool {
    target.is_empty() || target.eq_ignore_ascii_case("nul") || target.eq_ignore_ascii_case("$null")
}

fn strip_ps_dash(s: &str) -> Option<&str> {
    let mut chars = s.chars();
    let first = chars.next()?;
    if is_ps_dash(first) {
        Some(chars.as_str())
    } else {
        None
    }
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn starts_with_keyword_ci(s: &str, kw: &str) -> bool {
    if let Some(rest) = strip_prefix_ci(s, kw) {
        rest.is_empty()
            || rest.starts_with(char::is_whitespace)
            || rest.starts_with('(')
            || rest.starts_with('{')
    } else {
        false
    }
}

fn is_valid_var_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b':')
}

fn strip_line_comment(s: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    for (idx, c) in s.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if c == '#' && !in_single && !in_double {
            return &s[..idx];
        }
    }
    s
}

fn split_statements(script: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut brace = 0usize;
    let mut paren = 0usize;

    for (idx, c) in script.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            match c {
                '{' => brace += 1,
                '}' => brace = brace.saturating_sub(1),
                '(' => paren += 1,
                ')' => paren = paren.saturating_sub(1),
                ';' | '\n' if brace == 0 && paren == 0 => {
                    out.push(&script[start..idx]);
                    start = idx + c.len_utf8();
                }
                _ => {}
            }
        }
    }
    if start < script.len() {
        out.push(&script[start..]);
    }
    out
}

fn split_top_level(s: &str, sep: char) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut brace = 0usize;
    let mut paren = 0usize;

    for (idx, c) in s.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            match c {
                '{' => brace += 1,
                '}' => brace = brace.saturating_sub(1),
                '(' => paren += 1,
                ')' => paren = paren.saturating_sub(1),
                ch if ch == sep && brace == 0 && paren == 0 => {
                    out.push(&s[start..idx]);
                    start = idx + ch.len_utf8();
                }
                _ => {}
            }
        }
    }
    out.push(&s[start..]);
    out
}

fn find_top_level_char(s: &str, target: char) -> Option<usize> {
    let mut in_single = false;
    let mut in_double = false;
    let mut brace = 0usize;
    let mut paren = 0usize;
    for (idx, c) in s.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            match c {
                '{' => brace += 1,
                '}' => brace = brace.saturating_sub(1),
                '(' => paren += 1,
                ')' => paren = paren.saturating_sub(1),
                ch if ch == target && brace == 0 && paren == 0 => return Some(idx),
                _ => {}
            }
        }
    }
    None
}

fn find_top_level_arith_op(s: &str, op: char) -> Option<usize> {
    let mut in_single = false;
    let mut in_double = false;
    let mut paren = 0usize;
    let mut last_match = None;
    let bytes = s.as_bytes();
    for (idx, c) in s.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            match c {
                '(' => paren += 1,
                ')' => paren = paren.saturating_sub(1),
                ch if ch == op && paren == 0 && idx > 0 => {
                    // Avoid matching `-eq` / `-lt` / unary `-` at start.
                    let prev_ws = bytes[idx - 1].is_ascii_whitespace();
                    let next_ws = bytes
                        .get(idx + 1)
                        .map(|b| b.is_ascii_whitespace())
                        .unwrap_or(false);
                    if prev_ws && next_ws {
                        last_match = Some(idx);
                    }
                }
                _ => {}
            }
        }
    }
    last_match
}

fn split_operator_ci<'a>(s: &'a str, op: &str) -> Option<(&'a str, &'a str)> {
    let mut in_single = false;
    let mut in_double = false;
    let mut paren = 0usize;
    let op_len = op.len();
    for (idx, c) in s.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            match c {
                '(' => paren += 1,
                ')' => paren = paren.saturating_sub(1),
                _ if paren == 0 && idx + op_len <= s.len() => {
                    if s[idx..idx + op_len].eq_ignore_ascii_case(op) {
                        let left_ok = idx == 0
                            || s[..idx].ends_with(char::is_whitespace)
                            || s[..idx].ends_with(')');
                        let right_ok = idx + op_len == s.len()
                            || s[idx + op_len..].starts_with(char::is_whitespace)
                            || s[idx + op_len..].starts_with('(');
                        if left_ok && right_ok {
                            return Some((s[..idx].trim(), s[idx + op_len..].trim()));
                        }
                    }
                }
                _ => {}
            }
        }
    }
    None
}

fn compare_ps_values(left: &str, right: &str, op: &str) -> bool {
    let num_pair = (left.trim().parse::<i64>(), right.trim().parse::<i64>());
    match op {
        "-ceq" => left == right,
        "-cne" => left != right,
        "-eq" | "-ieq" => match num_pair {
            (Ok(a), Ok(b)) => a == b,
            _ => left.eq_ignore_ascii_case(right),
        },
        "-ne" | "-ine" => match num_pair {
            (Ok(a), Ok(b)) => a != b,
            _ => !left.eq_ignore_ascii_case(right),
        },
        "-lt" => match num_pair {
            (Ok(a), Ok(b)) => a < b,
            _ => left.to_ascii_lowercase() < right.to_ascii_lowercase(),
        },
        "-le" => match num_pair {
            (Ok(a), Ok(b)) => a <= b,
            _ => left.to_ascii_lowercase() <= right.to_ascii_lowercase(),
        },
        "-gt" => match num_pair {
            (Ok(a), Ok(b)) => a > b,
            _ => left.to_ascii_lowercase() > right.to_ascii_lowercase(),
        },
        "-ge" => match num_pair {
            (Ok(a), Ok(b)) => a >= b,
            _ => left.to_ascii_lowercase() >= right.to_ascii_lowercase(),
        },
        "-like" => wildcard_match_ci(right, left),
        "-notlike" => !wildcard_match_ci(right, left),
        "-match" => left.to_ascii_lowercase().contains(&right.to_ascii_lowercase()),
        _ => false,
    }
}

fn wildcard_match_ci(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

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

fn extract_delimited(s: &str, open: char, close: char) -> Option<(&str, &str)> {
    let trimmed = s.trim_start();
    if !trimmed.starts_with(open) {
        return None;
    }
    let mut depth = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    for (idx, c) in trimmed.char_indices() {
        if c == '\'' && !in_double {
            in_single = !in_single;
        } else if c == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            if c == open {
                depth += 1;
            } else if c == close {
                depth -= 1;
                if depth == 0 {
                    return Some((&trimmed[open.len_utf8()..idx], &trimmed[idx + close.len_utf8()..]));
                }
            }
        }
    }
    None
}

fn extract_paren(s: &str) -> Option<(&str, &str)> {
    extract_delimited(s, '(', ')')
}

fn extract_braced(s: &str) -> Option<(&str, &str)> {
    extract_delimited(s, '{', '}')
}

fn extract_script_block(args: &[String]) -> String {
    let joined = args.join(" ");
    if let Some((inner, _)) = extract_braced(&joined) {
        inner.trim().to_string()
    } else {
        joined
    }
}

fn tokenize_command(cmd: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut brace = 0usize;
    let mut paren = 0usize;

    for c in cmd.chars() {
        if c == '\'' && !in_double && brace == 0 {
            in_single = !in_single;
            cur.push(c);
        } else if c == '"' && !in_single && brace == 0 {
            in_double = !in_double;
            cur.push(c);
        } else if !in_single && !in_double {
            match c {
                '{' => {
                    brace += 1;
                    cur.push(c);
                }
                '}' => {
                    brace = brace.saturating_sub(1);
                    cur.push(c);
                }
                '(' => {
                    paren += 1;
                    cur.push(c);
                }
                ')' => {
                    paren = paren.saturating_sub(1);
                    cur.push(c);
                }
                ch if ch.is_whitespace() && brace == 0 && paren == 0 => {
                    if !cur.is_empty() {
                        tokens.push(std::mem::take(&mut cur));
                    }
                }
                _ => cur.push(c),
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_imports_match_win11_powershell() {
        assert_eq!(PE_FILE_NAME, "powershell.exe");
        assert_eq!(PE_IMAGE_BYTES, 420_864);
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_MACHINE, 0x014C);
        assert_eq!(PE_ENTRY_RVA, 0x8730);
        assert_eq!(PE_SECTION_COUNT, 5);
        assert_eq!(PE_IMPORT_DLL_COUNT, 8);
        assert_eq!(IMPORT_DLLS.len(), PE_IMPORT_DLL_COUNT);
        assert!(IMPORT_DLLS.contains(&"mscoree.dll"));
        assert!(IMPORT_DLLS.contains(&"KERNEL32.dll"));
        assert_eq!(PE_DIALOG_COUNT, 0);
        assert_eq!(PE_MENU_COUNT, 0);
        assert_eq!(PE_PRODUCT_VERSION, "10.0.22621.1");
        assert_eq!(MANAGED_ENTRY_TYPE, "Microsoft.PowerShell.UnmanagedPSEntry");
        assert_eq!(MANAGED_ENTRY_METHOD, "Start");
    }

    #[test]
    fn native_host_parse_command_line_arguments() {
        let parsed = parse_native_host_args(&[
            "powershell.exe",
            "-version",
            "5.1",
            "-runtimeversion",
            "v4.0.30319",
            "-psconsolefile",
            "custom.psc1",
            "-nop",
            "-Command",
            "echo hi",
        ])
        .expect("valid native args");
        assert_eq!(parsed.requested_version.as_deref(), Some("5.1"));
        assert_eq!(parsed.major_version, 5);
        assert_eq!(parsed.minor_version, 1);
        assert_eq!(parsed.runtime_version.as_deref(), Some("v4.0.30319"));
        assert_eq!(parsed.ps_console_file.as_deref(), Some("custom.psc1"));
        assert!(parsed.no_profile);
        assert_eq!(parsed.managed_start_index, 8);

        // -s / -servermode defaults to version 2.0 when -version is omitted.
        let srv = parse_native_host_args(&["powershell.exe", "-s"]).expect("servermode");
        assert!(srv.server_mode);
        assert_eq!(srv.major_version, 2);
        assert_eq!(srv.requested_version.as_deref(), Some("2.0"));

        // Unicode dash prefix (U+2013) accepted just like ParseCommandLineArguments (0x004073D0).
        let u_dash = parse_native_host_args(&["powershell.exe", "\u{2013}noprofile"]).expect("unicode dash");
        assert!(u_dash.no_profile);

        // Error codes match authentic binary constants.
        assert_eq!(
            parse_native_host_args(&["powershell.exe", "-version"]),
            Err(ERR_INVALID_ARGUMENTS)
        );
        assert_eq!(
            parse_native_host_args(&["powershell.exe", "-version", "abc"]),
            Err(ERR_INVALID_ARGUMENTS)
        );
        assert_eq!(
            parse_native_host_args(&["powershell.exe", "-psconsolefile", "bad.txt"]),
            Err(ERR_BAD_CONSOLE_FILE)
        );
    }

    #[test]
    fn wmain_version_mapping_and_minint_gate() {
        assert_eq!(resolve_engine_registry_version(5, false), Ok(3));
        assert_eq!(resolve_engine_registry_version(4, false), Ok(3));
        assert_eq!(resolve_engine_registry_version(2, false), Ok(1));
        assert_eq!(resolve_engine_registry_version(3, false), Ok(3));
        assert_eq!(
            resolve_engine_registry_version(2, true),
            Err(ERR_MININT_VERSION_UNSUPPORTED)
        );
        assert_eq!(
            resolve_engine_registry_version(1, true),
            Err(ERR_MININT_VERSION_UNSUPPORTED)
        );
        assert_eq!(resolve_engine_registry_version(5, true), Ok(3));

        let mut ps = PowerShellWin11::new();
        ps.is_minint = true;
        let res = ps.run_invocation(&["-version", "2.0"]);
        assert_eq!(res.exit_code, ERR_MININT_VERSION_UNSUPPORTED);
    }

    #[test]
    fn version_banner_psversiontable_and_ver() {
        let mut ps = PowerShellWin11::new();
        let banner = ps.run_invocation(&[]);
        assert_eq!(banner.exit_code, 0);
        assert!(banner.stdout.contains("Windows PowerShell"));
        assert!(banner.stdout.contains("Copyright (C) Microsoft Corporation."));

        let nologo = ps.run_invocation(&["-NoLogo"]);
        assert_eq!(nologo.stdout, "");

        let table = ps.execute_line("$PSVersionTable");
        assert_eq!(table.exit_code, 0);
        assert!(table.stdout.contains("5.1.22621.1"));
        assert!(table.stdout.contains("Desktop"));
        assert!(table.stdout.contains("10.0.22621.1"));
        assert!(table.stdout.contains("4.0.30319.42000"));

        let prop = ps.execute_line("echo $PSVersionTable.PSVersion");
        assert_eq!(prop.stdout, "5.1.22621.1\r\n");

        let ver = ps.execute_line("ver");
        assert_eq!(ver.exit_code, 0);
        assert_eq!(ver.stdout, "Microsoft Windows [Version 10.0.22621.1]\r\n");
    }

    #[test]
    fn cli_command_encoded_command_and_exit_code() {
        let mut ps = PowerShellWin11::new();
        let res = ps.run_invocation(&["-NoProfile", "-Command", "echo 'hello win11'"]);
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "hello win11\r\n");
        assert!(ps.no_profile);

        let encoded = encode_utf16le_base64("Write-Output 'from-base64'");
        let enc_res = ps.run_invocation(&["-EncodedCommand", &encoded]);
        assert_eq!(enc_res.exit_code, 0);
        assert_eq!(enc_res.stdout, "from-base64\r\n");

        let exit_res = ps.run_invocation(&["-Command", "echo bye; exit 42; echo never"]);
        assert_eq!(exit_res.exit_code, 42);
        assert_eq!(exit_res.stdout, "bye\r\n");
        assert!(ps.exited);
        assert_eq!(ps.last_exit_code, 42);
    }

    #[test]
    fn filesystem_dir_cd_type_vol_and_test_path() {
        let mut ps = PowerShellWin11::new();
        assert_eq!(
            ps.execute_line("Test-Path C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")
                .stdout,
            "True\r\n"
        );
        assert_eq!(ps.execute_line("md work").exit_code, 0);
        assert_eq!(ps.execute_line("cd work").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Users\Darcy Reed\work");

        assert_eq!(
            ps.execute_line("Set-Content notes.txt 'line1'").exit_code,
            0
        );
        assert_eq!(
            ps.execute_line("Add-Content notes.txt 'line2'").exit_code,
            0
        );
        let typed = ps.execute_line("type notes.txt");
        assert_eq!(typed.exit_code, 0);
        assert_eq!(typed.stdout, "line1\r\nline2\r\n");

        let dir_out = ps.execute_line("dir -Name");
        assert_eq!(dir_out.stdout, "notes.txt\r\n");

        let vol_out = ps.execute_line("vol");
        assert_eq!(vol_out.exit_code, 0);
        assert!(vol_out.stdout.contains("NTFS"));
        assert!(vol_out.stdout.contains("Windows"));

        assert_eq!(ps.execute_line("cd ..").exit_code, 0);
        assert_eq!(ps.execute_line("del -Recurse work").exit_code, 0);
        assert_eq!(ps.execute_line("Test-Path work").stdout, "False\r\n");
    }

    #[test]
    fn variables_env_if_for_and_foreach() {
        let mut ps = PowerShellWin11::new();
        ps.execute_line("set greeting 'hi'");
        assert_eq!(ps.execute_line("echo \"$greeting $env:USERNAME\"").stdout, "hi Darcy Reed\r\n");

        let cond = ps.execute_line("if (9 -lt 10) { echo yes } else { echo no }");
        assert_eq!(cond.stdout, "yes\r\n");

        let cmp_case = ps.execute_line("if ('abc' -ceq 'ABC') { echo eq } else { echo ne }");
        assert_eq!(cmp_case.stdout, "ne\r\n");

        let for_out = ps.execute_line("for ($i = 1; $i -le 3; $i++) { echo $i }");
        assert_eq!(for_out.stdout, "1\r\n2\r\n3\r\n");

        let fe_out = ps.execute_line("foreach ($x in 1..3) { echo \"item-$x\" }");
        assert_eq!(fe_out.stdout, "item-1\r\nitem-2\r\nitem-3\r\n");
    }

    #[test]
    fn pipes_redirections_and_object_cmdlets() {
        let mut ps = PowerShellWin11::new();
        let redir = ps.execute_line("echo zebra > list.txt; echo apple >> list.txt; echo mango >> list.txt");
        assert_eq!(redir.exit_code, 0);

        let sorted = ps.execute_line("type list.txt | Sort-Object");
        assert_eq!(sorted.exit_code, 0);
        assert_eq!(sorted.stdout, "apple\r\nmango\r\nzebra\r\n");

        let filtered = ps.execute_line("type list.txt | Select-String 'an'");
        assert_eq!(filtered.stdout, "mango\r\n");

        let where_out = ps.execute_line("type list.txt | Where-Object { $_ -like 'a*' }");
        assert_eq!(where_out.stdout, "apple\r\n");

        let count_out = ps.execute_line("type list.txt | Measure-Object");
        assert_eq!(count_out.stdout, "Count : 3\r\n");

        let merged = ps.execute_line("type missing.txt 2>&1");
        assert!(merged.stdout.contains("Cannot find path"));
        assert_eq!(merged.stderr, "");

        let suppressed = ps.execute_line("type missing.txt 2>$null");
        assert_eq!(suppressed.stderr, "");
        assert_eq!(suppressed.exit_code, 1);
    }

    #[test]
    fn command_table_and_aliases_lookup() {
        let mut ps = PowerShellWin11::new();
        assert_eq!(lookup_command("dir").map(|e| e.target), Some("Get-ChildItem"));
        assert_eq!(lookup_command("ECHO").map(|e| e.target), Some("Write-Output"));
        assert_eq!(lookup_command("set").map(|e| e.target), Some("Set-Variable"));
        assert_eq!(lookup_command("type").map(|e| e.target), Some("Get-Content"));

        let gal = ps.execute_line("Get-Alias dir");
        assert_eq!(gal.exit_code, 0);
        assert!(gal.stdout.contains("Get-ChildItem"));

        let gcm = ps.execute_line("Get-Command Get-*");
        assert_eq!(gcm.exit_code, 0);
        assert!(gcm.stdout.contains("Get-ChildItem"));
        assert!(gcm.stdout.contains("Get-Content"));
    }

    #[test]
    fn core_commands_history_recall_and_tab_autocomplete() {
        let mut ps = PowerShellWin11::new();
        ps.fs.write_file(r"C:\Users\Darcy Reed\readme.txt", "hello");

        // Core commands: ver, whoami, hostname, dir, cls, tasklist, help.
        assert!(ps.execute_line("ver").stdout.contains("Microsoft Windows"));
        assert!(ps.execute_line("whoami").stdout.contains("win11-pc\\darcy reed"));
        assert_eq!(ps.execute_line("hostname").stdout.trim(), "WIN11-PC");
        assert!(ps.execute_line("dir").stdout.contains("readme.txt"));
        assert_eq!(ps.execute_line("cls").exit_code, 0);
        assert!(ps.execute_line("tasklist").stdout.contains("powershell.exe"));
        assert!(ps.execute_line("help").stdout.contains("PowerShell"));

        // Up/Down history recall with draft preservation.
        ps.record_history("ver");
        ps.record_history("whoami");
        assert_eq!(ps.recall_history_up("host"), Some("whoami".to_string()));
        assert_eq!(ps.recall_history_up("host"), Some("ver".to_string()));
        assert_eq!(ps.recall_history_down(), Some("whoami".to_string()));
        assert_eq!(ps.recall_history_down(), Some("host".to_string()));

        // Tab autocomplete for commands and filenames.
        assert_eq!(ps.tab_complete("who"), Some("whoami".to_string()));
        assert_eq!(ps.tab_complete("taskl"), Some("tasklist".to_string()));
        assert_eq!(ps.tab_complete("type read"), Some("type readme.txt".to_string()));
    }

    #[test]
    fn cd_set_location_and_vfs_full_parity() {
        let mut ps = PowerShellWin11::new();
        assert_eq!(ps.prompt(), r"PS C:\Users\Darcy Reed> ");

        // Relative cd + case-insensitive canonical casing + prompt update
        assert_eq!(ps.execute_line("cd desktop").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Users\Darcy Reed\Desktop");
        assert_eq!(ps.prompt(), r"PS C:\Users\Darcy Reed\Desktop> ");

        // cd .. and cd - (previous directory)
        assert_eq!(ps.execute_line("cd ..").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Users\Darcy Reed");
        assert_eq!(ps.execute_line("cd -").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Users\Darcy Reed\Desktop");

        // cd \ + quoted "Program Files" + cd ~
        assert_eq!(ps.execute_line(r"cd \").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\");
        assert_eq!(ps.execute_line(r#"Set-Location "Program Files""#).exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Program Files");
        assert_eq!(ps.execute_line("sl ~").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Users\Darcy Reed");

        // Attached cd.. and cd\
        assert_eq!(ps.execute_line("cd..").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\Users");
        assert_eq!(ps.execute_line(r"cd\").exit_code, 0);
        assert_eq!(ps.cwd, r"C:\");

        // Invalid path returns clean PowerShell error and leaves cwd unchanged
        let bad = ps.execute_line("cd DoesNotExist999");
        assert_ne!(bad.exit_code, 0);
        assert!(bad.stderr.contains("Cannot find path"));
        assert_eq!(ps.cwd, r"C:\");

        // mkdir + cd + echo > file + dir/ls + type/cat + del/rm
        assert_eq!(ps.execute_line("cd ~").exit_code, 0);
        assert_eq!(ps.execute_line("mkdir demo_ps").exit_code, 0);
        assert_eq!(ps.execute_line("cd demo_ps").exit_code, 0);
        assert_eq!(ps.execute_line("echo ps_data > sample.txt").exit_code, 0);
        assert!(ps.execute_line("ls").stdout.contains("sample.txt"));
        assert!(ps.execute_line("cat sample.txt").stdout.contains("ps_data"));
        assert_eq!(ps.execute_line("rm sample.txt").exit_code, 0);
        assert_ne!(ps.execute_line("type sample.txt").exit_code, 0);

        // ipconfig and Get-ChildItem Env:
        assert!(ps.execute_line("ipconfig").stdout.contains("192.168.1.100"));
        assert!(ps.execute_line("Get-ChildItem Env:").stdout.contains("COMPUTERNAME"));
    }
}
