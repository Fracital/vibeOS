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
//! - [`services`]: `services.exe` SCM, `svchost.exe`, `wininit.exe` Session 0, and `lsm.exe` Local Session Manager.
//! - [`console`]: `conhost.exe` 2D cell buffer, ConPTY/VT100 parser, `rundll32.exe`, `regsvr32.exe`, and `reg.exe` / `.reg`.
//! - [`wmi`]: `wmiprvse.exe` WQL/CIMv2 providers, `taskeng.exe` / `schtasks`, and `taskmgr` / `pdh.dll` counters.
//! - [`spool`]: `spoolsv.exe` / `winspool.drv` PDF 1.4 printer, `eventlog` / `wevtapi.dll`, `werfault.exe`, and `dbghelp.dll`.
//! - [`crypto`]: `crypt32.dll`, `bcrypt.dll` CNG, FIPS 197 AES-128/256, MD5/SHA-1/SHA-256/HMAC/PBKDF2/ChaCha20, DPAPI, X.509, `WinVerifyTrust`.
//! - [`shellinfra`]: `sihost.exe`, `RuntimeBroker.exe`, `SearchIndexer.exe`, `wow64.dll`, and `ntvdm.exe` / DPMI 0.9.
//! - [`bootloader`]: `bootmgr` / `BCD` / `winload.exe`, `NTLDR` / `boot.ini` / `NTDETECT`, and `IO.SYS` / `VMM32.VXD`.
//! - [`drivers`]: `hal.dll`, kernel PnP / `acpi.sys` / `pci.sys`, `partmgr`/`volmgr`/`mountmgr`/`fltmgr`, `ci.dll`, and `ksecdd.sys`.
//! - [`netstack`]: `dxgkrnl.sys` / `cdd.dll`, `fontdrvhost.exe`, and `ndis.sys` / `tcpip.sys` / `afd.sys` / `dnscache`.
//! - [`logon`]: `LogonUI.exe`, `userinit.exe`, `ctfmon.exe`, and `VibeBootPipeline` 100% Rust boot orchestrator.
//! - [`gdi_full`]: Complete `gdi32.dll`, `msimg32.dll`, and `gdiplus.dll` rasterizers and metafiles.
//! - [`d2d_dwrite`]: `usp10.dll` Uniscribe, `dwrite.dll` DirectWrite, `d2d1.dll` Direct2D, `dxgi.dll`, and `opengl32.dll` WGL.
//! - [`ui_dlls`]: `imm32.dll`, `dwmapi.dll`, `uxtheme.dll`, `ole32.dll` clipboard/drag-drop, and `shlwapi.dll`.
//! - [`input_io`]: `keyboard.dll`/`kbdus.dll`, `mouse.dll`/`i8042prt.sys`, `hidparse.sys`, Raw Input, `dinput8.dll`, and `xinput1_4.dll`.
//! - [`multimedia`]: `d3d9.dll`, `d3d11.dll`, `mfplat.dll` Media Foundation, and `winmm.dll` Wave/MIDI/Timers/Joystick.
//! - [`net_dlls`]: `ws2_32.dll` Winsock2, `iphlpapi.dll`, `netapi32.dll`, and `secur32.dll` SSPI/NTLMv2/Schannel.
//! - [`newdev`]: Silent zero-popup `newdev.dll`, `umpnpmgr.dll`, `cfgmgr32.dll`, `devmgr.dll`, and `hotplug.dll`.

pub mod boot;
pub mod bootloader;
pub mod console;
pub mod controls;
pub mod crypto;
pub mod d2d_dwrite;
pub mod drivers;
pub mod gdi_full;
pub mod help;
pub mod input_io;
pub mod logon;
pub mod multimedia;
pub mod net_dlls;
pub mod netstack;
pub mod newdev;
pub mod ntdll;
pub mod runtime;
pub mod services;
pub mod setup;
pub mod shell;
pub mod shellinfra;
pub mod spool;
pub mod ui_dlls;
pub mod win32k;
pub mod wininet;
pub mod wmi;
