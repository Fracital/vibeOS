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
//! - [`winrt`]: `combase.dll`, `HSTRING`, `CoreMessaging.dll`, `twinapi.appcore.dll`, and `.winmd` metadata.
//! - [`xaml_dcomp`]: `dcomp.dll` DirectComposition (Acrylic/Mica), `Windows.UI.Xaml.dll` parser & layout, and Win 11 shell hosts.
//! - [`win11_services`]: `StateRepository`, `AppXSvc`, `BrokerInfrastructure`, `DcomLaunch`/`rpcss` OXID, `profsvc`, `NlaSvc`, `WpnService`, `BFE`.
//! - [`d3d12_wic`]: `d3d12.dll`, `d3dcompiler_47.dll` DXBC->WGSL, `windowscodecs.dll` WIC, and `mmdevapi`/`audioses` WASAPI mixer.
//! - [`win11_compat`]: `shcore`, `propsys`, `windows.storage`, `oleaut32`, `cabinet`, `samlib`, `ncrypt`, `version`, `psapi`, `wtsapi32`, `powrprof`.
//! - [`win9x_win16`]: `VMM32.VXD`, `KRNL386.EXE`, `IFSMGR.VXD`, `CONFIGMG.VXD`, `msxml6`, `urlmon`, and `vcruntime140` SEH.
//! - [`msi_ucrt`]: `msi.dll` relational SQL, `ucrtbase`, `bcryptprimitives`, `taskschd`, and `wevtapi` XML.
//! - [`directx_legacy`]: `d3d8`, `d3d10`, `glu32`, `dsound` 3D mixer, `xaudio2`, `mfreadwrite`, and `evr`.
//! - [`auth_sec`]: `kerberos` KRB5/PAC, `msv1_0`, `credssp`, `wintrust` PKCS#7/Authenticode, and `dpapisrv`.
//! - [`accessibility`]: `uiautomationcore`, `oleacc` MSAA, `sapi`, `magnification`, and `osk`.
//! - [`enterprise_mgmt`]: Group Policy `PReg`, `wuauserv`/`wuapi`, `dism`/`cbs`, and `vssapi`.
//! - [`clr_scripting`]: `wscript`/`cscript` WSH, `powershell` pipeline/cmdlets, and `mscoree.dll` .NET CLR/CLI.
//! - [`wireless_bt`]: `wlanapi`, `bluetooth`/BLE GATT, `winusb`, `portabledeviceapi` WPD/MTP, and `sensors`/`location`.

extern crate alloc;

pub mod accessibility;
pub mod accessibility_ime_dlls;
pub mod advapi32_hot;
pub mod app_catalog_launcher;
pub mod app_compat_installer_dlls;
pub mod apps_draw_calls;
pub mod auth_sec;
pub mod boot;
pub mod boot_runtimes;
pub mod bootloader;
pub mod chrome_transitions_scrollbars;
pub mod classic_apps_games;
pub mod clr_scripting;
pub mod cmd_conhost_exact;
pub mod com_ole_rpc_dlls;
pub mod comctl32_exact;
pub mod compat_win32_dlls;
pub mod conhost_properties_exact;
pub mod console;
pub mod context_menus_exact_all_editions;
pub mod control_panel_ida_parity;
pub mod controls;
pub mod crt_mfc_runtimes;
pub mod crypto;
pub mod crypto_cert_pki_dlls;
pub mod csrss_subsystems;
pub mod d2d_dwrite;
pub mod d3d12_wic;
pub mod desktop_icons_exact;
pub mod directx_gpu_dlls;
pub mod directx_legacy;
pub mod directx_rasterizer;
pub mod display_mode_apis_exact;
pub mod draw_call_executor;
pub mod draw_call_harness;
pub mod draw_snapshot_engine;
pub mod drivers;
pub mod dwm_api;
pub mod dwm_exact;
pub mod enterprise_mgmt;
pub mod exe_hwnd_draw_parity;
pub mod exe_replacement_engine;
pub mod exe_sync_bugcheck;
pub mod ported;
pub mod recomp;
pub mod explorer_classic;
pub mod explorer_hot;
pub mod explorer_menus_exact;
pub mod explorer_pages_exact;
pub mod explorer_parity_all_editions;
pub mod explorer_shell;
pub mod full_app_catalog;
pub mod gdi32_hot;
pub mod gdi_full;
pub mod gdiplus_comdlg_usp;
pub mod handle_state_parity;
pub mod help;
pub mod ida_parity_tables;
pub mod ie_ida_draw_calls_exact;
pub mod inbox_editors;
pub mod inbox_media_tools;
pub mod input_io;
pub mod kernel32_hot;
pub mod libernt_drivers;
pub mod live_preview_drawcalls;
pub mod logon;
pub mod luna_exact;
pub mod media_codec_dlls;
pub mod media_imaging_fonts_dlls;
pub mod menu_bar_animations_exact;
pub mod modern_win10_11_dlls;
pub mod msi_ucrt;
pub mod multi_user;
pub mod multimedia;
pub mod native_win_host;
pub mod net_dlls;
pub mod net_sec_core_dlls;
pub mod net_web_mgmt_dlls;
pub mod netstack;
pub mod newdev;
pub mod nt51_accessories_deep_parity;
pub mod nt51_admin_tools_deep_parity;
pub mod nt51_apps_menu_parity;
pub mod nt51_audio_mixer_tray;
pub mod nt51_cmd_wordpad_exact;
pub mod nt51_comctl_comdlg;
pub mod nt51_desktop_sysdm_cpls;
pub mod nt51_editors_deep_parity;
pub mod nt51_explorer_ie_rewrite;
pub mod nt51_explorer_tray;
pub mod nt51_mvdm_wow;
pub mod nt51_shell32_vfs;
pub mod nt51_taskmgr_notepad;
pub mod nt51_win32k_gdi;
pub mod ntdll;
pub mod ole32_hot;
pub mod open_shell_compat;
pub mod pe_native_loader;
pub mod pnp_silent_drivers_exact;
pub mod powershell_engine_exact;
pub mod progman_winfile;
pub mod progman_winfile_exact;
pub mod roblox_client_native;
pub mod runtime;
pub mod services;
pub mod setup;
pub mod shell;
pub mod shell32_hot;
pub mod shell_dialogs_exact;
pub mod shell_draw_calls;
pub mod shell_ui_legacy_dlls;
pub mod shellinfra;
pub mod spool;
pub mod start_menu_parity_all_editions;
pub mod startallback_compat_shims;
pub mod startallback_draw_parity_tests;
pub mod startallback_shell_port;
pub mod storage_disk_fs_dlls;
pub mod sys_ops_extra;
pub mod sys_services_exes;
pub mod system_cli_bins;
pub mod system_overlays_exact;
pub mod taskmgr_ida_parity;
pub mod taskmgr_mmc;
pub mod taskbar_flyouts_exact;
pub mod taskbar_items_exact;
pub mod taskbar_preview_exact;
pub mod ui_dlls;
pub mod unified_catalog_ntvdm;
pub mod vbin_ipc;
pub mod vbs2_snapshot;
pub mod universal_boot_turbo;
pub mod user32_hot;
pub mod uxtheme_exact;
pub mod win10_11_modern_shell_exact;
pub mod win11_compat;
pub mod win11_services;
pub mod win16_win9x_drivers;
pub mod win1x_2x_3x_kernel;
pub mod win32k;
pub mod win7_hover_transitions_exact;
pub mod win81_metro_exact;
pub mod win9x_win16;
pub mod win_admin_cli_suite;
pub mod win_bg_daemons_full;
pub mod win_draw_calls;
pub mod win_inbox_apps_extra;
pub mod win_media_net_full;
pub mod win9x_kernel_vmm;
pub mod window_snap_aero_fx;
pub mod windows_electron_runtime;
pub mod wininet;
pub mod wininit_session;
pub mod winrt;
pub mod wmi_pnp_diag_dlls;
pub mod wireless_bt;
pub mod wmi;
pub mod ws2_32_hot;
pub mod xaml_dcomp;
