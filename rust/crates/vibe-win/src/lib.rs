//! Complete Rust rewrite of every Windows subsystem for vibeOS.
//!
//! Modules:
//! - [`boot`]: NT boot daemons (`smss`, `csrss`, `wininit`, `lsass`, `winlogon`, `userinit`, `svchost`) and NT Direct Boot.
//! - [`win32k`]: Window manager (`user32`), GDI, DWM compositor, `uxtheme` visual styles, and TrueType/FON font engine.
//! - [`shell`]: Multi-era Explorer/Progman/Start Menu/Taskbar, `cmd.exe`, `control.exe`/`rundll32`, `msiexec`, and `mmc`.
//! - [`ntdll`]: `ntdll.dll`, `kernel32.dll`, named pipes/mailslots, COM/OLE2 structured storage, and security/crypto.
//! - [`runtime`]: DirectDraw/D3D surfaces, WinMM/DirectSound/WASAPI audio, Win16 NE/GRP/INI, and x86/x64 HLE thunk ABI.
//! - [`help`]: Windows `.CHM` (ITSF/LZX) HTML Help, `.HLP` (WinHelp 3.1/4.0), and WebView2 host runtime.
//! - [`setup`]: `setupapi.dll` `.INF` parser, Win9x `CREG` registry parser, UWP/Appx manifest, and prefix/package manager.
//! - [`controls`]: `comctl32` Common Controls, `comdlg32` Common Dialogs, Property Sheets, and `msvcrt`/`ucrt` stdio + codepages.
//! - [`wininet`]: `wininet.dll` / `winhttp.dll` HTTP client, URL/cookie/cache engine, and `rpcrt4.dll` DCE/RPC runtime.

pub mod boot;
pub mod controls;
pub mod help;
pub mod ntdll;
pub mod runtime;
pub mod setup;
pub mod shell;
pub mod win32k;
pub mod wininet;
