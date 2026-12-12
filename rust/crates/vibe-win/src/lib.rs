//! Complete Rust rewrite of every Windows subsystem for vibeOS.
//!
//! Modules:
//! - [`boot`]: NT boot daemons (`smss`, `csrss`, `wininit`, `lsass`, `winlogon`, `userinit`, `svchost`) and NT Direct Boot.
//! - [`win32k`]: Window manager (`user32`), GDI, DWM compositor, `uxtheme` visual styles, and TrueType/FON font engine.
//! - [`shell`]: Multi-era Explorer/Progman/Start Menu/Taskbar, `cmd.exe`, `control.exe`/`rundll32`, `msiexec`, and `mmc`.
//! - [`ntdll`]: `ntdll.dll`, `kernel32.dll`, named pipes/mailslots, COM/OLE2 structured storage, and security/crypto.
//! - [`runtime`]: DirectDraw/D3D surfaces, WinMM/DirectSound/WASAPI audio, Win16 NE/GRP/INI, and x86/x64 HLE thunk ABI.

pub mod boot;
pub mod ntdll;
pub mod runtime;
pub mod shell;
pub mod win32k;
