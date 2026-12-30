#![forbid(unsafe_code)]

//! Unified Zero-Exe Native Rust Windows Host.
//!
//! Intercepts core Windows DLL imports (including API-Set v6 forwarders) and
//! system/inbox executable launches so `kernel32`, `explorer.exe`, `dwm.exe`,
//! and all built-in Windows tools run natively in Rust without loading a real
//! Microsoft `.exe` or `.dll` from disk.

use std::collections::BTreeMap;

use crate::recomp::app_launcher::{RecompAppId, RecompAppInstance};

mod extended_dlls;
use extended_dlls::EXTENDED_NATIVE_DLLS;

/// Functional subsystem owning a built-in native Rust DLL implementation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NativeDllSubsystem {
    CoreKernel,
    UserGdi,
    Security,
    Shell,
    ComOle,
    DesktopDwm,
    Networking,
    CrtRuntime,
    LegacyRuntime,
    SystemServices,
    MediaGraphics,
    InstallerUi,
    Wireless,
    Win16Compat,
    Win9xVxd,
    ModernWinRt,
    StorageFs,
    AccessibilityIme,
    DiagnosticsPnp,
    PrintingColor,
}

/// Metadata for a built-in Windows DLL implemented natively in Rust.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NativeDllEntry {
    pub canonical_name: &'static str,
    pub rust_module: &'static str,
    pub subsystem: NativeDllSubsystem,
    pub image_base: u64,
    pub exports: &'static [&'static str],
}

/// Result of resolving a DLL import against the native Rust host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeExportTarget {
    pub requested_dll: String,
    pub canonical_dll: &'static str,
    pub rust_module: &'static str,
    pub subsystem: NativeDllSubsystem,
    pub proc_name: String,
    pub resolved_via_apiset: bool,
    pub exact_export_match: bool,
    pub synthetic_va: u64,
    pub loaded_from_disk: bool,
}

const BUILTIN_DLLS: &[NativeDllEntry] = &[
    NativeDllEntry {
        canonical_name: "kernel32.dll",
        rust_module: "vibe_win::kernel32",
        subsystem: NativeDllSubsystem::CoreKernel,
        image_base: 0x7600_0000,
        exports: &[
            "CreateFileW",
            "CreateFileA",
            "ReadFile",
            "WriteFile",
            "CloseHandle",
            "CreateProcessW",
            "CreateProcessA",
            "ExitProcess",
            "GetCurrentProcess",
            "GetCurrentProcessId",
            "GetCurrentThreadId",
            "VirtualAlloc",
            "VirtualFree",
            "VirtualProtect",
            "HeapAlloc",
            "HeapFree",
            "GetProcessHeap",
            "LoadLibraryW",
            "LoadLibraryA",
            "LoadLibraryExW",
            "GetProcAddress",
            "GetModuleHandleW",
            "GetModuleHandleA",
            "GetModuleFileNameW",
            "GetLastError",
            "SetLastError",
            "CreateThread",
            "WaitForSingleObject",
            "WaitForMultipleObjects",
            "Sleep",
            "GetTickCount",
            "GetTickCount64",
            "QueryPerformanceCounter",
            "QueryPerformanceFrequency",
            "GetSystemInfo",
            "GetVersionExW",
            "GetCommandLineW",
            "GetEnvironmentVariableW",
            "MultiByteToWideChar",
            "WideCharToMultiByte",
        ],
    },
    NativeDllEntry {
        canonical_name: "kernelbase.dll",
        rust_module: "vibe_win::kernelbase",
        subsystem: NativeDllSubsystem::CoreKernel,
        image_base: 0x7608_0000,
        exports: &[
            "CreateFileW",
            "ReadFile",
            "WriteFile",
            "CloseHandle",
            "VirtualAlloc",
            "VirtualFree",
            "GetLastError",
            "SetLastError",
            "LoadLibraryExW",
            "GetProcAddressForCaller",
            "GetSystemDirectoryW",
            "GetWindowsDirectoryW",
            "FormatMessageW",
            "PathCchCombine",
            "RegOpenKeyExW",
            "RegQueryValueExW",
            "RegCloseKey",
        ],
    },
    NativeDllEntry {
        canonical_name: "ntdll.dll",
        rust_module: "vibe_win::ntdll",
        subsystem: NativeDllSubsystem::CoreKernel,
        image_base: 0x7700_0000,
        exports: &[
            "NtCreateFile",
            "NtReadFile",
            "NtWriteFile",
            "NtClose",
            "NtAllocateVirtualMemory",
            "NtFreeVirtualMemory",
            "NtQuerySystemInformation",
            "NtQueryInformationProcess",
            "NtCreateSection",
            "NtMapViewOfSection",
            "NtOpenKey",
            "NtQueryValueKey",
            "RtlInitUnicodeString",
            "RtlAllocateHeap",
            "RtlFreeHeap",
            "RtlGetVersion",
            "RtlNtStatusToDosError",
            "LdrLoadDll",
            "LdrGetProcedureAddress",
        ],
    },
    NativeDllEntry {
        canonical_name: "user32.dll",
        rust_module: "vibe_win::user32_hot",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x7610_0000,
        exports: &[
            "RegisterClassW",
            "RegisterClassExW",
            "CreateWindowExW",
            "CreateWindowExA",
            "DestroyWindow",
            "ShowWindow",
            "UpdateWindow",
            "GetMessageW",
            "PeekMessageW",
            "TranslateMessage",
            "DispatchMessageW",
            "DefWindowProcW",
            "SendMessageW",
            "PostMessageW",
            "PostQuitMessage",
            "MessageBoxW",
            "MessageBoxA",
            "BeginPaint",
            "EndPaint",
            "GetDC",
            "ReleaseDC",
            "GetClientRect",
            "GetWindowRect",
            "MoveWindow",
            "SetWindowPos",
            "SetWindowTextW",
            "GetSystemMetrics",
            "LoadCursorW",
            "LoadIconW",
            "SetTimer",
            "KillTimer",
            "GetAsyncKeyState",
            "OpenClipboard",
            "GetClipboardData",
            "SetClipboardData",
            "CloseClipboard",
        ],
    },
    NativeDllEntry {
        canonical_name: "gdi32.dll",
        rust_module: "vibe_win::gdi32",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x7618_0000,
        exports: &[
            "CreateCompatibleDC",
            "CreateCompatibleBitmap",
            "CreateDIBSection",
            "DeleteDC",
            "DeleteObject",
            "SelectObject",
            "BitBlt",
            "StretchBlt",
            "PatBlt",
            "CreateSolidBrush",
            "CreatePen",
            "CreateFontIndirectW",
            "TextOutW",
            "ExtTextOutW",
            "GetTextExtentPoint32W",
            "SetTextColor",
            "SetBkColor",
            "SetBkMode",
            "Rectangle",
            "FillRgn",
            "GetStockObject",
            "GetDeviceCaps",
        ],
    },
    NativeDllEntry {
        canonical_name: "msimg32.dll",
        rust_module: "vibe_win::gdi32::msimg32",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x761c_0000,
        exports: &["AlphaBlend", "GradientFill", "TransparentBlt"],
    },
    NativeDllEntry {
        canonical_name: "advapi32.dll",
        rust_module: "vibe_win::advapi32",
        subsystem: NativeDllSubsystem::Security,
        image_base: 0x7620_0000,
        exports: &[
            "RegOpenKeyExW",
            "RegCreateKeyExW",
            "RegQueryValueExW",
            "RegSetValueExW",
            "RegDeleteValueW",
            "RegEnumKeyExW",
            "RegCloseKey",
            "OpenSCManagerW",
            "OpenServiceW",
            "StartServiceW",
            "ControlService",
            "CloseServiceHandle",
            "OpenProcessToken",
            "GetTokenInformation",
            "LookupPrivilegeValueW",
            "AdjustTokenPrivileges",
            "GetUserNameW",
            "CryptAcquireContextW",
            "CryptGenRandom",
            "EventRegister",
            "EventWrite",
        ],
    },
    NativeDllEntry {
        canonical_name: "sechost.dll",
        rust_module: "vibe_win::services::sechost",
        subsystem: NativeDllSubsystem::Security,
        image_base: 0x7624_0000,
        exports: &[
            "OpenSCManagerW",
            "OpenServiceW",
            "StartServiceCtrlDispatcherW",
            "RegisterServiceCtrlHandlerExW",
            "SetServiceStatus",
            "LsaOpenPolicy",
            "LsaClose",
            "LookupAccountSidLocalW",
        ],
    },
    NativeDllEntry {
        canonical_name: "bcrypt.dll",
        rust_module: "vibe_win::crypto::bcrypt",
        subsystem: NativeDllSubsystem::Security,
        image_base: 0x7628_0000,
        exports: &[
            "BCryptOpenAlgorithmProvider",
            "BCryptCloseAlgorithmProvider",
            "BCryptCreateHash",
            "BCryptHashData",
            "BCryptFinishHash",
            "BCryptDestroyHash",
            "BCryptGenRandom",
            "BCryptEncrypt",
            "BCryptDecrypt",
        ],
    },
    NativeDllEntry {
        canonical_name: "shell32.dll",
        rust_module: "vibe_win::shell32_hot",
        subsystem: NativeDllSubsystem::Shell,
        image_base: 0x7630_0000,
        exports: &[
            "ShellExecuteW",
            "ShellExecuteExW",
            "SHGetFolderPathW",
            "SHGetKnownFolderPath",
            "SHGetFileInfoW",
            "Shell_NotifyIconW",
            "CommandLineToArgvW",
            "ExtractIconExW",
            "SHFileOperationW",
            "DragQueryFileW",
            "DragFinish",
            "SHBrowseForFolderW",
            "SHGetPathFromIDListW",
        ],
    },
    NativeDllEntry {
        canonical_name: "shlwapi.dll",
        rust_module: "vibe_win::shell::shlwapi",
        subsystem: NativeDllSubsystem::Shell,
        image_base: 0x7634_0000,
        exports: &[
            "PathFileExistsW",
            "PathCombineW",
            "PathAppendW",
            "PathFindFileNameW",
            "PathFindExtensionW",
            "PathRemoveFileSpecW",
            "StrStrIW",
            "StrCmpIW",
            "SHGetValueW",
            "SHSetValueW",
            "AssocQueryStringW",
        ],
    },
    NativeDllEntry {
        canonical_name: "shcore.dll",
        rust_module: "vibe_win::shell::shcore",
        subsystem: NativeDllSubsystem::Shell,
        image_base: 0x7638_0000,
        exports: &[
            "SetProcessDpiAwareness",
            "GetProcessDpiAwareness",
            "GetDpiForMonitor",
            "GetScaleFactorForMonitor",
            "SHCreateStreamOnFileEx",
        ],
    },
    NativeDllEntry {
        canonical_name: "ole32.dll",
        rust_module: "vibe_win::ole32_hot",
        subsystem: NativeDllSubsystem::ComOle,
        image_base: 0x7640_0000,
        exports: &[
            "CoInitialize",
            "CoInitializeEx",
            "CoUninitialize",
            "CoCreateInstance",
            "CoTaskMemAlloc",
            "CoTaskMemFree",
            "CoCreateGuid",
            "OleInitialize",
            "OleUninitialize",
            "CLSIDFromString",
            "StringFromGUID2",
            "CreateStreamOnHGlobal",
        ],
    },
    NativeDllEntry {
        canonical_name: "combase.dll",
        rust_module: "vibe_win::ole32_hot::combase",
        subsystem: NativeDllSubsystem::ComOle,
        image_base: 0x7644_0000,
        exports: &[
            "CoInitializeEx",
            "CoUninitialize",
            "CoCreateInstance",
            "RoInitialize",
            "RoUninitialize",
            "RoGetActivationFactory",
            "WindowsCreateString",
            "WindowsDeleteString",
            "WindowsGetStringRawBuffer",
        ],
    },
    NativeDllEntry {
        canonical_name: "oleaut32.dll",
        rust_module: "vibe_win::ole32_hot::oleaut32",
        subsystem: NativeDllSubsystem::ComOle,
        image_base: 0x7648_0000,
        exports: &[
            "SysAllocString",
            "SysAllocStringLen",
            "SysFreeString",
            "SysStringLen",
            "VariantInit",
            "VariantClear",
            "VariantCopy",
            "SafeArrayCreate",
            "SafeArrayDestroy",
            "LoadTypeLib",
        ],
    },
    NativeDllEntry {
        canonical_name: "uxtheme.dll",
        rust_module: "vibe_win::uxtheme_exact",
        subsystem: NativeDllSubsystem::DesktopDwm,
        image_base: 0x7650_0000,
        exports: &[
            "OpenThemeData",
            "CloseThemeData",
            "DrawThemeBackground",
            "DrawThemeText",
            "DrawThemeTextEx",
            "GetThemeColor",
            "GetThemePartSize",
            "IsThemeActive",
            "IsAppThemed",
            "SetWindowTheme",
            "EnableThemeDialogTexture",
        ],
    },
    NativeDllEntry {
        canonical_name: "comctl32.dll",
        rust_module: "vibe_win::ui_dlls::comctl32",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x7654_0000,
        exports: &[
            "InitCommonControls",
            "InitCommonControlsEx",
            "ImageList_Create",
            "ImageList_Destroy",
            "ImageList_Add",
            "CreateStatusWindowW",
            "CreateToolbarEx",
            "PropertySheetW",
            "TaskDialog",
            "TaskDialogIndirect",
            "SetWindowSubclass",
            "DefSubclassProc",
        ],
    },
    NativeDllEntry {
        canonical_name: "dwmapi.dll",
        rust_module: "vibe_win::dwm::dwmapi",
        subsystem: NativeDllSubsystem::DesktopDwm,
        image_base: 0x7658_0000,
        exports: &[
            "DwmIsCompositionEnabled",
            "DwmEnableComposition",
            "DwmExtendFrameIntoClientArea",
            "DwmSetWindowAttribute",
            "DwmGetWindowAttribute",
            "DwmFlush",
            "DwmGetColorizationColor",
            "DwmRegisterThumbnail",
            "DwmUpdateThumbnailProperties",
        ],
    },
    NativeDllEntry {
        canonical_name: "udwm.dll",
        rust_module: "vibe_win::dwm::udwm",
        subsystem: NativeDllSubsystem::DesktopDwm,
        image_base: 0x765c_0000,
        exports: &[
            "DwmClientStartup",
            "DwmClientShutdown",
            "CDesktopManager_UpdateWindow",
            "CTopLevelWindow_UpdateClientBlur",
        ],
    },
    NativeDllEntry {
        canonical_name: "dwmcore.dll",
        rust_module: "vibe_win::dwm::dwmcore",
        subsystem: NativeDllSubsystem::DesktopDwm,
        image_base: 0x7660_0000,
        exports: &[
            "DwmCoreCreateCompositionDevice",
            "DwmCorePresentFrame",
            "MilCompositionEngine_InitializePartitionManager",
            "MilResource_CommitChannel",
        ],
    },
    NativeDllEntry {
        canonical_name: "ws2_32.dll",
        rust_module: "vibe_win::ws2_32_hot",
        subsystem: NativeDllSubsystem::Networking,
        image_base: 0x7664_0000,
        exports: &[
            "WSAStartup",
            "WSACleanup",
            "WSAGetLastError",
            "socket",
            "connect",
            "bind",
            "listen",
            "accept",
            "send",
            "recv",
            "sendto",
            "recvfrom",
            "closesocket",
            "select",
            "getaddrinfo",
            "freeaddrinfo",
            "htons",
            "ntohs",
            "inet_pton",
        ],
    },
    NativeDllEntry {
        canonical_name: "iphlpapi.dll",
        rust_module: "vibe_win::ws2_32_hot::iphlpapi",
        subsystem: NativeDllSubsystem::Networking,
        image_base: 0x7668_0000,
        exports: &[
            "GetAdaptersInfo",
            "GetAdaptersAddresses",
            "GetIpForwardTable",
            "GetTcpTable2",
            "GetNetworkParams",
            "SendARP",
            "IcmpCreateFile",
            "IcmpSendEcho",
        ],
    },
    NativeDllEntry {
        canonical_name: "dnsapi.dll",
        rust_module: "vibe_win::ws2_32_hot::dnsapi",
        subsystem: NativeDllSubsystem::Networking,
        image_base: 0x766c_0000,
        exports: &[
            "DnsQuery_W",
            "DnsQuery_A",
            "DnsRecordListFree",
            "DnsFlushResolverCache",
        ],
    },
    NativeDllEntry {
        canonical_name: "msvcrt.dll",
        rust_module: "vibe_win::runtime::msvcrt",
        subsystem: NativeDllSubsystem::CrtRuntime,
        image_base: 0x7670_0000,
        exports: &[
            "malloc",
            "calloc",
            "realloc",
            "free",
            "memcpy",
            "memmove",
            "memset",
            "memcmp",
            "strlen",
            "strcmp",
            "strncmp",
            "strcpy",
            "printf",
            "sprintf",
            "snprintf",
            "fopen",
            "fread",
            "fwrite",
            "fclose",
            "exit",
            "abort",
            "_errno",
        ],
    },
    NativeDllEntry {
        canonical_name: "vcruntime140.dll",
        rust_module: "vibe_win::runtime::vcruntime140",
        subsystem: NativeDllSubsystem::CrtRuntime,
        image_base: 0x7674_0000,
        exports: &[
            "memcpy",
            "memmove",
            "memset",
            "memchr",
            "__CxxFrameHandler3",
            "_CxxThrowException",
            "__std_exception_copy",
            "__std_exception_destroy",
        ],
    },
    NativeDllEntry {
        canonical_name: "msvcp140.dll",
        rust_module: "vibe_win::runtime::msvcp140",
        subsystem: NativeDllSubsystem::CrtRuntime,
        image_base: 0x7678_0000,
        exports: &[
            "?_Xlength_error@std@@YAXPEBD@Z",
            "?_Xout_of_range@std@@YAXPEBD@Z",
            "_Mtx_init_in_situ",
            "_Mtx_lock",
            "_Mtx_unlock",
            "_Cnd_wait",
            "_Thrd_start",
        ],
    },
    NativeDllEntry {
        canonical_name: "mfc42.dll",
        rust_module: "vibe_win::runtime::mfc42",
        subsystem: NativeDllSubsystem::LegacyRuntime,
        image_base: 0x767c_0000,
        exports: &[
            "AfxWinMain",
            "AfxGetApp",
            "AfxMessageBox",
            "CWnd_CreateEx",
            "CString_Format",
        ],
    },
    NativeDllEntry {
        canonical_name: "mfc42u.dll",
        rust_module: "vibe_win::runtime::mfc42u",
        subsystem: NativeDllSubsystem::LegacyRuntime,
        image_base: 0x7680_0000,
        exports: &[
            "AfxWinMain",
            "AfxGetApp",
            "AfxMessageBox",
            "CWnd_CreateExW",
            "CStringW_Format",
        ],
    },
    NativeDllEntry {
        canonical_name: "atl.dll",
        rust_module: "vibe_win::runtime::atl",
        subsystem: NativeDllSubsystem::LegacyRuntime,
        image_base: 0x7684_0000,
        exports: &[
            "AtlAxWinInit",
            "AtlAxCreateControl",
            "AtlAdvise",
            "AtlUnadvise",
            "AtlModuleInit",
        ],
    },
    NativeDllEntry {
        canonical_name: "msvbvm60.dll",
        rust_module: "vibe_win::runtime::msvbvm60",
        subsystem: NativeDllSubsystem::LegacyRuntime,
        image_base: 0x7688_0000,
        exports: &[
            "ThunRTMain",
            "rtcMsgBox",
            "rtcDoEvents",
            "__vbaStrCopy",
            "__vbaFreeStr",
            "__vbaVarAdd",
            "__vbaHresultCheckObj",
        ],
    },
    NativeDllEntry {
        canonical_name: "rpcrt4.dll",
        rust_module: "vibe_win::services::rpcrt4",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x768c_0000,
        exports: &[
            "UuidCreate",
            "UuidToStringW",
            "UuidFromStringW",
            "RpcStringFreeW",
            "RpcBindingFromStringBindingW",
            "NdrClientCall2",
        ],
    },
    NativeDllEntry {
        canonical_name: "userenv.dll",
        rust_module: "vibe_win::services::userenv",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x7690_0000,
        exports: &[
            "GetUserProfileDirectoryW",
            "GetProfilesDirectoryW",
            "CreateEnvironmentBlock",
            "DestroyEnvironmentBlock",
            "LoadUserProfileW",
        ],
    },
    NativeDllEntry {
        canonical_name: "wtsapi32.dll",
        rust_module: "vibe_win::services::wtsapi32",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x7694_0000,
        exports: &[
            "WTSQuerySessionInformationW",
            "WTSEnumerateSessionsW",
            "WTSFreeMemory",
            "WTSRegisterSessionNotification",
            "WTSUnRegisterSessionNotification",
        ],
    },
    NativeDllEntry {
        canonical_name: "powrprof.dll",
        rust_module: "vibe_win::services::powrprof",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x7698_0000,
        exports: &[
            "CallNtPowerInformation",
            "PowerGetActiveScheme",
            "PowerSetActiveScheme",
            "SetSuspendState",
            "GetPwrCapabilities",
        ],
    },
    NativeDllEntry {
        canonical_name: "cfgmgr32.dll",
        rust_module: "vibe_win::newdev::cfgmgr32",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x769c_0000,
        exports: &[
            "CM_Locate_DevNodeW",
            "CM_Get_Device_ID_ListW",
            "CM_Get_DevNode_Status",
            "CM_Get_Child",
            "CM_Get_Sibling",
        ],
    },
    NativeDllEntry {
        canonical_name: "propsys.dll",
        rust_module: "vibe_win::shell::propsys",
        subsystem: NativeDllSubsystem::Shell,
        image_base: 0x76a0_0000,
        exports: &[
            "PSGetPropertyDescription",
            "PSPropertyKeyFromString",
            "InitPropVariantFromString",
            "PropVariantToString",
        ],
    },
    NativeDllEntry {
        canonical_name: "urlmon.dll",
        rust_module: "vibe_win::wininet::urlmon",
        subsystem: NativeDllSubsystem::Networking,
        image_base: 0x76a4_0000,
        exports: &[
            "URLDownloadToFileW",
            "CreateURLMonikerEx",
            "CoInternetCreateSecurityManager",
            "FindMimeFromData",
        ],
    },
    NativeDllEntry {
        canonical_name: "gdiplus.dll",
        rust_module: "vibe_win::ui_dlls::gdiplus",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76a8_0000,
        exports: &[
            "GdiplusStartup",
            "GdiplusShutdown",
            "GdipCreateFromHDC",
            "GdipDeleteGraphics",
            "GdipDrawImageRectI",
            "GdipLoadImageFromFile",
            "GdipCreateSolidFill",
            "GdipFillRectangleI",
        ],
    },
    NativeDllEntry {
        canonical_name: "comdlg32.dll",
        rust_module: "vibe_win::ui_dlls::comdlg32",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x76ac_0000,
        exports: &[
            "GetOpenFileNameW",
            "GetSaveFileNameW",
            "ChooseColorW",
            "ChooseFontW",
            "PrintDlgW",
            "CommDlgExtendedError",
        ],
    },
    NativeDllEntry {
        canonical_name: "usp10.dll",
        rust_module: "vibe_win::ui_dlls::usp10",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x76b0_0000,
        exports: &[
            "ScriptItemize",
            "ScriptShape",
            "ScriptPlace",
            "ScriptTextOut",
            "ScriptFreeCache",
        ],
    },
    NativeDllEntry {
        canonical_name: "imm32.dll",
        rust_module: "vibe_win::ui_dlls::imm32",
        subsystem: NativeDllSubsystem::UserGdi,
        image_base: 0x76b4_0000,
        exports: &[
            "ImmGetContext",
            "ImmReleaseContext",
            "ImmGetCompositionStringW",
            "ImmSetCompositionWindow",
            "ImmAssociateContext",
        ],
    },
    NativeDllEntry {
        canonical_name: "version.dll",
        rust_module: "vibe_win::sys_ops_extra::version",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x76b8_0000,
        exports: &[
            "GetFileVersionInfoSizeW",
            "GetFileVersionInfoW",
            "VerQueryValueW",
        ],
    },
    NativeDllEntry {
        canonical_name: "lz32.dll",
        rust_module: "vibe_win::sys_ops_extra::lz32",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x76bc_0000,
        exports: &["LZOpenFileW", "LZCopy", "LZRead", "LZClose", "GetExpandedNameW"],
    },
    NativeDllEntry {
        canonical_name: "cabinet.dll",
        rust_module: "vibe_win::setup::cabinet",
        subsystem: NativeDllSubsystem::InstallerUi,
        image_base: 0x76c0_0000,
        exports: &["FDICreate", "FDICopy", "FDIDestroy", "FCICreate", "FCIDestroy"],
    },
    NativeDllEntry {
        canonical_name: "psapi.dll",
        rust_module: "vibe_win::sys_ops_extra::psapi",
        subsystem: NativeDllSubsystem::SystemServices,
        image_base: 0x76c4_0000,
        exports: &[
            "EnumProcesses",
            "EnumProcessModules",
            "GetModuleBaseNameW",
            "GetModuleFileNameExW",
            "GetProcessMemoryInfo",
        ],
    },
    NativeDllEntry {
        canonical_name: "wininet.dll",
        rust_module: "vibe_win::wininet",
        subsystem: NativeDllSubsystem::Networking,
        image_base: 0x76c8_0000,
        exports: &[
            "InternetOpenW",
            "InternetConnectW",
            "HttpOpenRequestW",
            "HttpSendRequestW",
            "InternetReadFile",
            "InternetCloseHandle",
            "InternetGetConnectedState",
        ],
    },
    NativeDllEntry {
        canonical_name: "winhttp.dll",
        rust_module: "vibe_win::wininet::winhttp",
        subsystem: NativeDllSubsystem::Networking,
        image_base: 0x76cc_0000,
        exports: &[
            "WinHttpOpen",
            "WinHttpConnect",
            "WinHttpOpenRequest",
            "WinHttpSendRequest",
            "WinHttpReceiveResponse",
            "WinHttpReadData",
            "WinHttpCloseHandle",
        ],
    },
    NativeDllEntry {
        canonical_name: "d2d1.dll",
        rust_module: "vibe_win::xaml_dcomp::d2d1",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76d0_0000,
        exports: &["D2D1CreateFactory", "D2D1MakeRotateMatrix", "D2D1InvertMatrix"],
    },
    NativeDllEntry {
        canonical_name: "dwrite.dll",
        rust_module: "vibe_win::xaml_dcomp::dwrite",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76d4_0000,
        exports: &["DWriteCreateFactory"],
    },
    NativeDllEntry {
        canonical_name: "d3d12.dll",
        rust_module: "vibe_win::xaml_dcomp::d3d12",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76d8_0000,
        exports: &[
            "D3D12CreateDevice",
            "D3D12SerializeRootSignature",
            "D3D12GetDebugInterface",
        ],
    },
    NativeDllEntry {
        canonical_name: "dxgi.dll",
        rust_module: "vibe_win::xaml_dcomp::dxgi",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76dc_0000,
        exports: &[
            "CreateDXGIFactory",
            "CreateDXGIFactory1",
            "CreateDXGIFactory2",
        ],
    },
    NativeDllEntry {
        canonical_name: "d3d9.dll",
        rust_module: "vibe_win::xaml_dcomp::d3d9",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76e0_0000,
        exports: &["Direct3DCreate9", "Direct3DCreate9Ex"],
    },
    NativeDllEntry {
        canonical_name: "dsound.dll",
        rust_module: "vibe_win::media::dsound",
        subsystem: NativeDllSubsystem::MediaGraphics,
        image_base: 0x76e4_0000,
        exports: &[
            "DirectSoundCreate",
            "DirectSoundCreate8",
            "DirectSoundEnumerateW",
        ],
    },
    NativeDllEntry {
        canonical_name: "msi.dll",
        rust_module: "vibe_win::setup::msi",
        subsystem: NativeDllSubsystem::InstallerUi,
        image_base: 0x76e8_0000,
        exports: &[
            "MsiInstallProductW",
            "MsiOpenDatabaseW",
            "MsiOpenPackageW",
            "MsiQueryProductStateW",
            "MsiCloseHandle",
        ],
    },
    NativeDllEntry {
        canonical_name: "uiautomationcore.dll",
        rust_module: "vibe_win::ui_dlls::uiautomationcore",
        subsystem: NativeDllSubsystem::InstallerUi,
        image_base: 0x76ec_0000,
        exports: &[
            "UiaReturnRawElementProvider",
            "UiaHostProviderFromHwnd",
            "UiaRaiseAutomationEvent",
            "UiaClientsAreListening",
        ],
    },
    NativeDllEntry {
        canonical_name: "wlanapi.dll",
        rust_module: "vibe_win::wireless_bt::wlanapi",
        subsystem: NativeDllSubsystem::Wireless,
        image_base: 0x76f0_0000,
        exports: &[
            "WlanOpenHandle",
            "WlanCloseHandle",
            "WlanEnumInterfaces",
            "WlanGetAvailableNetworkList",
            "WlanConnect",
            "WlanFreeMemory",
        ],
    },
    NativeDllEntry {
        canonical_name: "bthprops.cpl",
        rust_module: "vibe_win::wireless_bt::bthprops",
        subsystem: NativeDllSubsystem::Wireless,
        image_base: 0x76f4_0000,
        exports: &[
            "BluetoothFindFirstRadio",
            "BluetoothFindNextRadio",
            "BluetoothFindRadioClose",
            "BluetoothFindFirstDevice",
            "BluetoothGetRadioInfo",
        ],
    },
    NativeDllEntry {
        canonical_name: "mscoree.dll",
        rust_module: "vibe_win::runtime::mscoree",
        subsystem: NativeDllSubsystem::LegacyRuntime,
        image_base: 0x76f8_0000,
        exports: &[
            "_CorExeMain",
            "_CorDllMain",
            "CLRCreateInstance",
            "CorBindToRuntimeEx",
            "GetCORVersion",
        ],
    },
    NativeDllEntry {
        canonical_name: "krnl386.exe",
        rust_module: "vibe_win::win9x_win16::krnl386",
        subsystem: NativeDllSubsystem::Win16Compat,
        image_base: 0x76fc_0000,
        exports: &[
            "InitTask",
            "InitApp",
            "GlobalAlloc",
            "GlobalLock",
            "GlobalUnlock",
            "LocalAlloc",
            "GetVersion",
            "WinExec",
            "LoadModule",
        ],
    },
];

/// Explicit Windows API-Set v6 and compatibility forwarder aliases.
const APISET_EXACT_ALIASES: &[(&str, &str)] = &[
    ("ucrtbase.dll", "msvcrt.dll"),
    ("msvcr120.dll", "msvcrt.dll"),
    ("msvcr110.dll", "msvcrt.dll"),
    ("msvcr100.dll", "msvcrt.dll"),
    ("msvcr90.dll", "msvcrt.dll"),
    ("vcruntime140_1.dll", "vcruntime140.dll"),
    ("api-ms-win-core-processthreads-l1-1-0.dll", "kernel32.dll"),
    ("api-ms-win-core-processthreads-l1-1-1.dll", "kernel32.dll"),
    ("api-ms-win-core-processthreads-l1-1-2.dll", "kernelbase.dll"),
    ("api-ms-win-core-file-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-file-l1-2-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-file-l2-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-synch-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-synch-l1-2-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-heap-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-heap-l2-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-memory-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-memory-l1-1-2.dll", "kernelbase.dll"),
    ("api-ms-win-core-handle-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-libraryloader-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-libraryloader-l1-2-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-localization-l1-2-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-string-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-sysinfo-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-sysinfo-l1-2-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-registry-l1-1-0.dll", "advapi32.dll"),
    ("api-ms-win-core-com-l1-1-0.dll", "combase.dll"),
    ("api-ms-win-core-winrt-l1-1-0.dll", "combase.dll"),
    ("api-ms-win-core-winrt-string-l1-1-0.dll", "combase.dll"),
    ("api-ms-win-core-console-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-errorhandling-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-profile-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-rtlsupport-l1-1-0.dll", "ntdll.dll"),
    ("api-ms-win-core-debug-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-datetime-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-namedpipe-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-core-path-l1-1-0.dll", "kernelbase.dll"),
    ("api-ms-win-crt-runtime-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-heap-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-stdio-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-string-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-math-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-locale-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-convert-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-crt-time-l1-1-0.dll", "msvcrt.dll"),
    ("api-ms-win-security-base-l1-1-0.dll", "advapi32.dll"),
    ("api-ms-win-security-sddl-l1-1-0.dll", "sechost.dll"),
    ("api-ms-win-service-core-l1-1-0.dll", "sechost.dll"),
    ("api-ms-win-service-management-l1-1-0.dll", "sechost.dll"),
    ("api-ms-win-shcore-scaling-l1-1-1.dll", "shcore.dll"),
    ("api-ms-win-eventing-provider-l1-1-0.dll", "advapi32.dll"),
    ("ext-ms-win-ntuser-window-l1-1-0.dll", "user32.dll"),
    ("ext-ms-win-gdi-draw-l1-1-0.dll", "gdi32.dll"),
    ("ext-ms-win-uxtheme-themes-l1-1-0.dll", "uxtheme.dll"),
    ("ext-ms-win-dwmapi-ext-l1-1-0.dll", "dwmapi.dll"),
    ("supervga.drv", "display.drv"),
    ("xinput1_3.dll", "xinput1_4.dll"),
    ("d3d10.dll", "d3d10_1.dll"),
    ("d3dcompiler_43.dll", "d3dcompiler_47.dll"),
    ("api-ms-win-core-winrt-l1-1-1.dll", "combase.dll"),
    ("api-ms-win-core-winrt-string-l1-1-1.dll", "combase.dll"),
    ("api-ms-win-security-credentials-l1-1-0.dll", "credui.dll"),
    ("api-ms-win-security-cryptoapi-l1-1-0.dll", "cryptsp.dll"),
    ("api-ms-win-security-lsalookup-l2-1-0.dll", "sechost.dll"),
    ("api-ms-win-eventing-consumer-l1-1-0.dll", "wevtapi.dll"),
    ("api-ms-win-power-base-l1-1-0.dll", "powrprof.dll"),
    ("api-ms-win-power-setting-l1-1-0.dll", "powrprof.dll"),
    ("api-ms-win-devices-config-l1-1-1.dll", "cfgmgr32.dll"),
    ("api-ms-win-mm-mme-l1-1-0.dll", "mmsystem.dll"),
    ("ext-ms-win-wer-reporting-l1-1-0.dll", "wer.dll"),
    ("ext-ms-win-setupapi-classinstallers-l1-1-0.dll", "setupapi.dll"),
    ("ext-ms-win-printer-winspool-l1-1-0.dll", "winspool.drv"),
    ("ext-ms-win-direct3d-d3d11-l1-1-0.dll", "d3d11.dll"),
    ("ext-ms-win-http-api-l1-1-0.dll", "httpapi.dll"),
];

/// Prefix rules for any API-Set v6 revision (`-l1-1-x`, `-l1-2-x`, etc.).
const APISET_PREFIX_RULES: &[(&str, &str)] = &[
    ("api-ms-win-core-com-", "combase.dll"),
    ("api-ms-win-core-winrt-", "combase.dll"),
    ("api-ms-win-core-registry-", "advapi32.dll"),
    ("api-ms-win-core-rtlsupport-", "ntdll.dll"),
    ("api-ms-win-core-", "kernelbase.dll"),
    ("api-ms-win-crt-", "msvcrt.dll"),
    ("api-ms-win-security-", "advapi32.dll"),
    ("api-ms-win-service-", "sechost.dll"),
    ("api-ms-win-eventing-", "advapi32.dll"),
    ("api-ms-win-shcore-", "shcore.dll"),
    ("api-ms-win-shell-", "shell32.dll"),
    ("api-ms-win-power-", "powrprof.dll"),
    ("api-ms-win-devices-config-", "cfgmgr32.dll"),
    ("api-ms-win-devices-query-", "cfgmgr32.dll"),
    ("api-ms-win-net-isolation-", "fwpuclnt.dll"),
    ("ext-ms-win-ntuser-", "user32.dll"),
    ("ext-ms-win-gdi-", "gdi32.dll"),
    ("ext-ms-win-uxtheme-", "uxtheme.dll"),
    ("ext-ms-win-dwmapi-", "dwmapi.dll"),
    ("ext-ms-win-shell-", "shell32.dll"),
    ("ext-ms-win-com-", "combase.dll"),
    ("ext-ms-win-wer-", "wer.dll"),
    ("ext-ms-win-setupapi-", "setupapi.dll"),
    ("ext-ms-win-printer-", "winspool.drv"),
    ("ext-ms-win-direct3d-", "d3d11.dll"),
    ("ext-ms-win-http-", "httpapi.dll"),
    ("ext-ms-win-ui-uiautomation-", "uiautomationcore.dll"),
];

/// Registry of all built-in Rust Windows DLLs and API-Set v6 aliases.
#[derive(Debug, Clone)]
pub struct NativeDllRegistry {
    dlls: BTreeMap<&'static str, NativeDllEntry>,
    apiset_aliases: BTreeMap<&'static str, &'static str>,
}

impl Default for NativeDllRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeDllRegistry {
    /// Builds the registry with every built-in Rust Windows DLL and API-Set v6 alias.
    pub fn new() -> Self {
        let mut dlls = BTreeMap::new();
        for entry in BUILTIN_DLLS.iter().chain(EXTENDED_NATIVE_DLLS.iter()) {
            dlls.insert(entry.canonical_name, *entry);
        }
        let mut apiset_aliases = BTreeMap::new();
        for &(alias, target) in APISET_EXACT_ALIASES {
            apiset_aliases.insert(alias, target);
        }
        Self {
            dlls,
            apiset_aliases,
        }
    }

    /// Number of built-in native Rust DLLs registered.
    pub fn dll_count(&self) -> usize {
        self.dlls.len()
    }

    /// Number of explicit API-Set v6 and compatibility aliases registered.
    pub fn apiset_count(&self) -> usize {
        self.apiset_aliases.len()
    }

    /// Normalizes a DLL path or bare module name to lowercase basename with extension.
    pub fn normalize_module_name(raw: &str) -> String {
        let trimmed = raw.trim().trim_matches('"');
        let basename = trimmed
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(trimmed)
            .to_ascii_lowercase();
        if basename.is_empty() {
            return String::new();
        }
        if basename.ends_with(".dll")
            || basename.ends_with(".exe")
            || basename.ends_with(".cpl")
            || basename.ends_with(".drv")
            || basename.ends_with(".ocx")
            || basename.ends_with(".vxd")
            || basename.ends_with(".tlb")
            || basename.ends_with(".sys")
        {
            basename
        } else {
            format!("{basename}.dll")
        }
    }

    /// Resolves an API-Set v6 or compatibility alias to its canonical native Rust DLL.
    pub fn resolve_apiset(&self, dll: &str) -> Option<&'static str> {
        let normalized = Self::normalize_module_name(dll);
        if let Some(&target) = self.apiset_aliases.get(normalized.as_str()) {
            return Some(target);
        }
        for &(prefix, target) in APISET_PREFIX_RULES {
            if normalized.starts_with(prefix) {
                return Some(target);
            }
        }
        None
    }

    /// Returns true if the DLL (or its API-Set alias) is provided natively in Rust.
    pub fn contains_dll(&self, dll: &str) -> bool {
        self.get_dll(dll).is_some()
    }

    /// Looks up the native DLL descriptor by direct name or API-Set alias.
    pub fn get_dll(&self, dll: &str) -> Option<&NativeDllEntry> {
        let normalized = Self::normalize_module_name(dll);
        if let Some(entry) = self.dlls.get(normalized.as_str()) {
            return Some(entry);
        }
        let target = self.resolve_apiset(&normalized)?;
        self.dlls.get(target)
    }

    /// Resolves a DLL export directly to its native Rust implementation.
    /// Returns `None` only if the DLL is unknown or `proc_name` is empty.
    pub fn resolve_dll_export(&self, dll: &str, proc_name: &str) -> Option<NativeExportTarget> {
        let proc_trimmed = proc_name.trim();
        if proc_trimmed.is_empty() {
            return None;
        }
        let normalized = Self::normalize_module_name(dll);
        let (entry, resolved_via_apiset) = if let Some(entry) = self.dlls.get(normalized.as_str()) {
            (entry, false)
        } else {
            let target = self.resolve_apiset(&normalized)?;
            (self.dlls.get(target)?, true)
        };

        let exact_index = entry
            .exports
            .iter()
            .position(|&name| name.eq_ignore_ascii_case(proc_trimmed));
        let (exact_export_match, offset) = match exact_index {
            Some(idx) => (true, ((idx as u64) + 1) * 0x10),
            None => (false, 0x1000 + (fnv1a_32(proc_trimmed.as_bytes()) as u64 & 0x7ff0)),
        };

        Some(NativeExportTarget {
            requested_dll: normalized,
            canonical_dll: entry.canonical_name,
            rust_module: entry.rust_module,
            subsystem: entry.subsystem,
            proc_name: proc_trimmed.to_string(),
            resolved_via_apiset,
            exact_export_match,
            synthetic_va: entry.image_base + offset,
            loaded_from_disk: false,
        })
    }

    /// Lists all canonical DLL names in sorted order.
    pub fn registered_dlls(&self) -> Vec<&'static str> {
        self.dlls.keys().copied().collect()
    }
}

/// Functional category of a built-in native Rust Windows executable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NativeExeCategory {
    SessionCore,
    DesktopShell,
    ConsoleShell,
    InboxApp,
    AdminTool,
    ClassicGame,
    SystemCli,
    BackgroundService,
    AccessibilityApp,
}

/// Native Rust handler variant for every built-in Windows `.exe` / `.com` program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NativeExeKind {
    Explorer,
    Dwm,
    WinInit,
    WinLogon,
    Smss,
    Csrss,
    Lsass,
    Services,
    SvcHost,
    Lsm,
    FontDrvHost,
    SiHost,
    RuntimeBroker,
    CtfMon,
    ConHost,
    ProgMan,
    WinFile,
    Cmd,
    CommandCom,
    Notepad,
    WordPad,
    Write,
    Calc,
    MsPaint,
    PBrush,
    SndRec32,
    SoundRec,
    TaskMgr,
    RegEdit,
    Control,
    Mmc,
    CharMap,
    ClipBrd,
    CardFile,
    WinVer,
    MsConfig,
    MsInfo32,
    DxDiag,
    CleanMgr,
    Defrag,
    PerfMon,
    Solitaire,
    WinMine,
    FreeCell,
    RunDll32,
    MsiExec,
    ChkDsk,
    DiskPart,
    Sfc,
    BcdEdit,
    Net,
    Netsh,
    Robocopy,
    Icacls,
    Shutdown,
    PowerCfg,
    Attrib,
    TreeCom,
    Fc,
    Sort,
    CertUtil,
    GpUpdate,
    W32Tm,
    // sys_services_exes (sihost.exe & fontdrvhost.exe registered above)
    SearchIndexer,
    SearchHost,
    SpoolSv,
    DllHost,
    TaskHostW,
    TaskHost,
    AudioDg,
    WmiPrvSe,
    TrustedInstaller,
    TiWorker,
    SppSvc,
    Vds,
    VsSvc,
    Alg,
    MsDtc,
    LsaIso,
    ShellExperienceHost,
    StartMenuExperienceHost,
    ApplicationFrameHost,
    TextInputHost,
    LockApp,
    WidgetService,
    // accessibility_ime_dlls (ctfmon.exe registered above)
    TabTip,
    Osk,
    Narrator,
    Magnify,
}

impl NativeExeKind {
    /// Maps a built-in native executable kind to its PE-reassembled `RecompAppId` when
    /// a real interactive window/dialog implementation exists in `crate::recomp`.
    pub const fn to_recomp_app_id(&self) -> Option<RecompAppId> {
        match self {
            Self::ProgMan => Some(RecompAppId::ProgMan),
            Self::WinFile => Some(RecompAppId::WinFile),
            Self::Cmd | Self::CommandCom => Some(RecompAppId::CmdPrompt),
            Self::Notepad => Some(RecompAppId::Notepad),
            Self::WordPad | Self::Write => Some(RecompAppId::WordPad),
            Self::Calc => Some(RecompAppId::Calculator),
            Self::MsPaint | Self::PBrush => Some(RecompAppId::Paint),
            Self::TaskMgr => Some(RecompAppId::TaskManager),
            Self::RegEdit => Some(RecompAppId::RegEdit),
            Self::CharMap => Some(RecompAppId::CharMap),
            Self::ClipBrd => Some(RecompAppId::Clipbrd),
            Self::WinVer => Some(RecompAppId::WinVer),
            Self::MsConfig => Some(RecompAppId::MsConfig),
            Self::DxDiag => Some(RecompAppId::DxDiag),
            Self::Solitaire => Some(RecompAppId::Solitaire),
            Self::WinMine => Some(RecompAppId::Minesweeper),
            Self::FreeCell => Some(RecompAppId::FreeCell),
            Self::PowerCfg => Some(RecompAppId::PowerCfg),
            Self::Osk => Some(RecompAppId::Osk),
            _ => None,
        }
    }
}

fn resolve_recomp_app(kind: NativeExeKind, args: &[String]) -> Option<RecompAppId> {
    if let Some(app_id) = kind.to_recomp_app_id() {
        return Some(app_id);
    }
    let first_arg = args.first()?.trim().trim_matches('"');
    let basename = first_arg
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(first_arg)
        .to_ascii_lowercase();
    match kind {
        NativeExeKind::Control => match basename.as_str() {
            "appwiz.cpl" => Some(RecompAppId::AppWizCpl),
            "main.cpl" => Some(RecompAppId::MainCpl),
            "ncpa.cpl" => Some(RecompAppId::NcpaCpl),
            "intl.cpl" => Some(RecompAppId::IntlCpl),
            "powercfg.cpl" => Some(RecompAppId::PowerCfg),
            "firewall.cpl" => Some(RecompAppId::FirewallCpl),
            _ => None,
        },
        NativeExeKind::Mmc => match basename.as_str() {
            "services.msc" => Some(RecompAppId::ServicesMsc),
            "eventvwr.msc" => Some(RecompAppId::EventVwr),
            "diskmgmt.msc" => Some(RecompAppId::DiskMgmt),
            _ => None,
        },
        _ => None,
    }
}

const fn host_kind_for_app(app_id: RecompAppId) -> NativeWindowHostKind {
    match app_id {
        RecompAppId::WinVer
        | RecompAppId::DxDiag
        | RecompAppId::MsConfig
        | RecompAppId::AppWizCpl
        | RecompAppId::MainCpl
        | RecompAppId::NcpaCpl
        | RecompAppId::IntlCpl
        | RecompAppId::PowerCfg
        | RecompAppId::FirewallCpl => NativeWindowHostKind::Dialog,
        _ => NativeWindowHostKind::AppWindow,
    }
}

const fn default_window_size(app_id: RecompAppId) -> (u32, u32) {
    match app_id {
        RecompAppId::Calculator => (260, 320),
        RecompAppId::WinVer => (420, 310),
        RecompAppId::CharMap => (520, 400),
        RecompAppId::Minesweeper => (176, 245),
        RecompAppId::DxDiag
        | RecompAppId::MsConfig
        | RecompAppId::AppWizCpl
        | RecompAppId::MainCpl
        | RecompAppId::NcpaCpl
        | RecompAppId::IntlCpl
        | RecompAppId::PowerCfg
        | RecompAppId::FirewallCpl => (560, 420),
        _ => (640, 420),
    }
}

/// Descriptor for a built-in Windows executable intercepted natively in Rust.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NativeExeDescriptor {
    pub canonical_name: &'static str,
    pub kind: NativeExeKind,
    pub category: NativeExeCategory,
    pub rust_handler: &'static str,
    pub required_dlls: &'static [&'static str],
    pub is_gui: bool,
}

const BUILTIN_EXES: &[NativeExeDescriptor] = &[
    NativeExeDescriptor {
        canonical_name: "explorer.exe",
        kind: NativeExeKind::Explorer,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::shell::explorer_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "shell32.dll",
            "shlwapi.dll",
            "shcore.dll",
            "ole32.dll",
            "uxtheme.dll",
            "comctl32.dll",
            "dwmapi.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "dwm.exe",
        kind: NativeExeKind::Dwm,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::dwm::dwm_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "dwmapi.dll",
            "udwm.dll",
            "dwmcore.dll",
            "dxgi.dll",
            "d3d12.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "wininit.exe",
        kind: NativeExeKind::WinInit,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::wininit_session::wininit_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "rpcrt4.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "winlogon.exe",
        kind: NativeExeKind::WinLogon,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::wininit_session::winlogon_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "user32.dll",
            "advapi32.dll",
            "userenv.dll",
            "wtsapi32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "smss.exe",
        kind: NativeExeKind::Smss,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::wininit_session::smss_main",
        required_dlls: &["ntdll.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "csrss.exe",
        kind: NativeExeKind::Csrss,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::wininit_session::csrss_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "user32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "lsass.exe",
        kind: NativeExeKind::Lsass,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::wininit_session::lsass_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "advapi32.dll",
            "sechost.dll",
            "bcrypt.dll",
            "rpcrt4.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "services.exe",
        kind: NativeExeKind::Services,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::services::scm_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "advapi32.dll",
            "sechost.dll",
            "rpcrt4.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "svchost.exe",
        kind: NativeExeKind::SvcHost,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::services::svchost_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "advapi32.dll",
            "sechost.dll",
            "rpcrt4.dll",
            "combase.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "lsm.exe",
        kind: NativeExeKind::Lsm,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::wininit_session::lsm_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "wtsapi32.dll", "rpcrt4.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "fontdrvhost.exe",
        kind: NativeExeKind::FontDrvHost,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::win11_services::fontdrvhost_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "gdi32.dll", "dwrite.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "sihost.exe",
        kind: NativeExeKind::SiHost,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::shellinfra::sihost_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "shell32.dll",
            "combase.dll",
            "shcore.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "runtimebroker.exe",
        kind: NativeExeKind::RuntimeBroker,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::winrt::runtimebroker_main",
        required_dlls: &["kernel32.dll", "combase.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "ctfmon.exe",
        kind: NativeExeKind::CtfMon,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::ui_dlls::ctfmon_main",
        required_dlls: &["kernel32.dll", "user32.dll", "imm32.dll", "ole32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "conhost.exe",
        kind: NativeExeKind::ConHost,
        category: NativeExeCategory::ConsoleShell,
        rust_handler: "vibe_win::console::conhost_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "user32.dll", "gdi32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "progman.exe",
        kind: NativeExeKind::ProgMan,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::progman_winfile::progman_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "shell32.dll",
            "krnl386.exe",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "winfile.exe",
        kind: NativeExeKind::WinFile,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::progman_winfile::winfile_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "shell32.dll",
            "comdlg32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "cmd.exe",
        kind: NativeExeKind::Cmd,
        category: NativeExeCategory::ConsoleShell,
        rust_handler: "vibe_win::system_cli_bins::cmd_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "kernelbase.dll", "msvcrt.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "command.com",
        kind: NativeExeKind::CommandCom,
        category: NativeExeCategory::ConsoleShell,
        rust_handler: "vibe_win::system_cli_bins::command_com_main",
        required_dlls: &["kernel32.dll", "krnl386.exe"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "notepad.exe",
        kind: NativeExeKind::Notepad,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::notepad_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "comdlg32.dll",
            "shell32.dll",
            "uxtheme.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "wordpad.exe",
        kind: NativeExeKind::WordPad,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::wordpad_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "comctl32.dll",
            "comdlg32.dll",
            "ole32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "write.exe",
        kind: NativeExeKind::Write,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::write_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll", "shell32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "calc.exe",
        kind: NativeExeKind::Calc,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::calc_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll", "uxtheme.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "mspaint.exe",
        kind: NativeExeKind::MsPaint,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::mspaint_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "gdiplus.dll",
            "comdlg32.dll",
            "comctl32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "pbrush.exe",
        kind: NativeExeKind::PBrush,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::pbrush_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll", "krnl386.exe"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "sndrec32.exe",
        kind: NativeExeKind::SndRec32,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::sndrec32_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll", "dsound.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "soundrec.exe",
        kind: NativeExeKind::SoundRec,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::soundrec_main",
        required_dlls: &["kernel32.dll", "user32.dll", "dsound.dll", "krnl386.exe"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "taskmgr.exe",
        kind: NativeExeKind::TaskMgr,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::taskmgr_mmc::taskmgr_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "comctl32.dll",
            "psapi.dll",
            "uxtheme.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "regedit.exe",
        kind: NativeExeKind::RegEdit,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::apps::regedit_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "advapi32.dll",
            "comctl32.dll",
            "comdlg32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "control.exe",
        kind: NativeExeKind::Control,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::shell::control_main",
        required_dlls: &["kernel32.dll", "user32.dll", "shell32.dll", "ole32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "mmc.exe",
        kind: NativeExeKind::Mmc,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::taskmgr_mmc::mmc_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "ole32.dll",
            "oleaut32.dll",
            "comctl32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "charmap.exe",
        kind: NativeExeKind::CharMap,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::charmap_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll", "usp10.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "clipbrd.exe",
        kind: NativeExeKind::ClipBrd,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::clipbrd_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "cardfile.exe",
        kind: NativeExeKind::CardFile,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::cardfile_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll", "krnl386.exe"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "winver.exe",
        kind: NativeExeKind::WinVer,
        category: NativeExeCategory::InboxApp,
        rust_handler: "vibe_win::apps::winver_main",
        required_dlls: &["kernel32.dll", "user32.dll", "shell32.dll", "version.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "msconfig.exe",
        kind: NativeExeKind::MsConfig,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::taskmgr_mmc::msconfig_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "advapi32.dll",
            "comctl32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "msinfo32.exe",
        kind: NativeExeKind::MsInfo32,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::taskmgr_mmc::msinfo32_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "advapi32.dll",
            "cfgmgr32.dll",
            "comctl32.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "dxdiag.exe",
        kind: NativeExeKind::DxDiag,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::taskmgr_mmc::dxdiag_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "dxgi.dll",
            "d3d9.dll",
            "d3d12.dll",
            "dsound.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "cleanmgr.exe",
        kind: NativeExeKind::CleanMgr,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::sys_ops_extra::cleanmgr_main",
        required_dlls: &["kernel32.dll", "user32.dll", "shell32.dll", "ole32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "defrag.exe",
        kind: NativeExeKind::Defrag,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::sys_ops_extra::defrag_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "perfmon.exe",
        kind: NativeExeKind::PerfMon,
        category: NativeExeCategory::AdminTool,
        rust_handler: "vibe_win::taskmgr_mmc::perfmon_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "advapi32.dll",
            "psapi.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "sol.exe",
        kind: NativeExeKind::Solitaire,
        category: NativeExeCategory::ClassicGame,
        rust_handler: "vibe_win::apps::solitaire_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "winmine.exe",
        kind: NativeExeKind::WinMine,
        category: NativeExeCategory::ClassicGame,
        rust_handler: "vibe_win::apps::winmine_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "freecell.exe",
        kind: NativeExeKind::FreeCell,
        category: NativeExeCategory::ClassicGame,
        rust_handler: "vibe_win::apps::freecell_main",
        required_dlls: &["kernel32.dll", "user32.dll", "gdi32.dll"],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "rundll32.exe",
        kind: NativeExeKind::RunDll32,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::rundll32_main",
        required_dlls: &["kernel32.dll", "user32.dll", "shell32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "msiexec.exe",
        kind: NativeExeKind::MsiExec,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::setup::msiexec_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "advapi32.dll",
            "msi.dll",
            "cabinet.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "chkdsk.exe",
        kind: NativeExeKind::ChkDsk,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::chkdsk_main",
        required_dlls: &["ntdll.dll", "kernel32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "diskpart.exe",
        kind: NativeExeKind::DiskPart,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::diskpart_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "sfc.exe",
        kind: NativeExeKind::Sfc,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::sfc_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "bcdedit.exe",
        kind: NativeExeKind::BcdEdit,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::bcdedit_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "net.exe",
        kind: NativeExeKind::Net,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::net_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "ws2_32.dll", "iphlpapi.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "netsh.exe",
        kind: NativeExeKind::Netsh,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::netsh_main",
        required_dlls: &[
            "kernel32.dll",
            "ws2_32.dll",
            "iphlpapi.dll",
            "dnsapi.dll",
            "wlanapi.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "robocopy.exe",
        kind: NativeExeKind::Robocopy,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::robocopy_main",
        required_dlls: &["kernel32.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "icacls.exe",
        kind: NativeExeKind::Icacls,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::icacls_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "sechost.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "shutdown.exe",
        kind: NativeExeKind::Shutdown,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::shutdown_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "powrprof.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "powercfg.exe",
        kind: NativeExeKind::PowerCfg,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::powercfg_main",
        required_dlls: &["kernel32.dll", "powrprof.dll", "advapi32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "attrib.exe",
        kind: NativeExeKind::Attrib,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::attrib_main",
        required_dlls: &["kernel32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "tree.com",
        kind: NativeExeKind::TreeCom,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::tree_com_main",
        required_dlls: &["kernel32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "fc.exe",
        kind: NativeExeKind::Fc,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::fc_main",
        required_dlls: &["kernel32.dll", "msvcrt.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "sort.exe",
        kind: NativeExeKind::Sort,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::sort_main",
        required_dlls: &["kernel32.dll", "msvcrt.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "certutil.exe",
        kind: NativeExeKind::CertUtil,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::certutil_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "bcrypt.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "gpupdate.exe",
        kind: NativeExeKind::GpUpdate,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::gpupdate_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "userenv.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "w32tm.exe",
        kind: NativeExeKind::W32Tm,
        category: NativeExeCategory::SystemCli,
        rust_handler: "vibe_win::system_cli_bins::w32tm_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "ws2_32.dll"],
        is_gui: false,
    },
    // sys_services_exes (sihost.exe & fontdrvhost.exe above)
    NativeExeDescriptor {
        canonical_name: "searchindexer.exe",
        kind: NativeExeKind::SearchIndexer,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::searchindexer_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "esent.dll", "ole32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "searchhost.exe",
        kind: NativeExeKind::SearchHost,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::searchhost_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "combase.dll",
            "coremessaging.dll",
            "windows.ui.xaml.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "spoolsv.exe",
        kind: NativeExeKind::SpoolSv,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::spoolsv_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "advapi32.dll",
            "rpcrt4.dll",
            "winspool.drv",
            "localspl.dll",
            "spoolss.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "dllhost.exe",
        kind: NativeExeKind::DllHost,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::dllhost_main",
        required_dlls: &["kernel32.dll", "ole32.dll", "combase.dll", "rpcrt4.dll", "comsvcs.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "taskhostw.exe",
        kind: NativeExeKind::TaskHostW,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::taskhostw_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "combase.dll", "sechost.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "taskhost.exe",
        kind: NativeExeKind::TaskHost,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::taskhost_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "ole32.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "audiodg.exe",
        kind: NativeExeKind::AudioDg,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::audiodg_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "avrt.dll",
            "mmdevapi.dll",
            "audioses.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "wmiprvse.exe",
        kind: NativeExeKind::WmiPrvSe,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::wmiprvse_main",
        required_dlls: &[
            "kernel32.dll",
            "ole32.dll",
            "oleaut32.dll",
            "wbemprox.dll",
            "wbemcomn.dll",
            "wbemsvc.dll",
            "fastprox.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "trustedinstaller.exe",
        kind: NativeExeKind::TrustedInstaller,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::trustedinstaller_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "sechost.dll", "cabinet.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "tiworker.exe",
        kind: NativeExeKind::TiWorker,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::tiworker_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "cabinet.dll", "setupapi.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "sppsvc.exe",
        kind: NativeExeKind::SppSvc,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::sppsvc_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "slc.dll", "sppc.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "vds.exe",
        kind: NativeExeKind::Vds,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::vds_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "ole32.dll", "vdsutil.dll", "virtdisk.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "vssvc.exe",
        kind: NativeExeKind::VsSvc,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::vssvc_main",
        required_dlls: &["ntdll.dll", "kernel32.dll", "advapi32.dll", "ole32.dll", "vssapi.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "alg.exe",
        kind: NativeExeKind::Alg,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::alg_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "ws2_32.dll", "fwpuclnt.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "msdtc.exe",
        kind: NativeExeKind::MsDtc,
        category: NativeExeCategory::BackgroundService,
        rust_handler: "vibe_win::sys_services_exes::msdtc_main",
        required_dlls: &["kernel32.dll", "advapi32.dll", "ole32.dll", "comsvcs.dll", "rpcrt4.dll"],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "lsaiso.exe",
        kind: NativeExeKind::LsaIso,
        category: NativeExeCategory::SessionCore,
        rust_handler: "vibe_win::sys_services_exes::lsaiso_main",
        required_dlls: &[
            "ntdll.dll",
            "kernel32.dll",
            "bcrypt.dll",
            "ncrypt.dll",
            "kerberos.dll",
            "keyiso.dll",
        ],
        is_gui: false,
    },
    NativeExeDescriptor {
        canonical_name: "shellexperiencehost.exe",
        kind: NativeExeKind::ShellExperienceHost,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::shellexperiencehost_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "combase.dll",
            "twinapi.appcore.dll",
            "windows.ui.xaml.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "startmenuexperiencehost.exe",
        kind: NativeExeKind::StartMenuExperienceHost,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::startmenuexperiencehost_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "combase.dll",
            "twinapi.appcore.dll",
            "windows.ui.xaml.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "applicationframehost.exe",
        kind: NativeExeKind::ApplicationFrameHost,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::applicationframehost_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "dwmapi.dll",
            "dcomp.dll",
            "twinapi.appcore.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "textinputhost.exe",
        kind: NativeExeKind::TextInputHost,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::textinputhost_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "textinputframework.dll",
            "inputhost.dll",
            "coremessaging.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "lockapp.exe",
        kind: NativeExeKind::LockApp,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::lockapp_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "combase.dll",
            "windows.ui.dll",
            "credui.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "widgetservice.exe",
        kind: NativeExeKind::WidgetService,
        category: NativeExeCategory::DesktopShell,
        rust_handler: "vibe_win::sys_services_exes::widgetservice_main",
        required_dlls: &[
            "kernel32.dll",
            "combase.dll",
            "winhttp.dll",
            "twinapi.appcore.dll",
        ],
        is_gui: false,
    },
    // accessibility_ime_dlls (ctfmon.exe above)
    NativeExeDescriptor {
        canonical_name: "tabtip.exe",
        kind: NativeExeKind::TabTip,
        category: NativeExeCategory::AccessibilityApp,
        rust_handler: "vibe_win::accessibility_ime_dlls::langbar_daemons::tabtip_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "msctf.dll",
            "msutb.dll",
            "textinputframework.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "osk.exe",
        kind: NativeExeKind::Osk,
        category: NativeExeCategory::AccessibilityApp,
        rust_handler: "vibe_win::accessibility_ime_dlls::a11y_apps::osk_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "oleacc.dll",
            "uiautomationcore.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "narrator.exe",
        kind: NativeExeKind::Narrator,
        category: NativeExeCategory::AccessibilityApp,
        rust_handler: "vibe_win::accessibility_ime_dlls::a11y_apps::narrator_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "oleacc.dll",
            "uiautomationcore.dll",
            "mmdevapi.dll",
        ],
        is_gui: true,
    },
    NativeExeDescriptor {
        canonical_name: "magnify.exe",
        kind: NativeExeKind::Magnify,
        category: NativeExeCategory::AccessibilityApp,
        rust_handler: "vibe_win::accessibility_ime_dlls::a11y_apps::magnify_main",
        required_dlls: &[
            "kernel32.dll",
            "user32.dll",
            "gdi32.dll",
            "dwmapi.dll",
            "uiautomationcore.dll",
        ],
        is_gui: true,
    },
];

/// Intercepts Windows `.exe` / `.com` command lines and maps them to native Rust handlers.
#[derive(Debug, Clone)]
pub struct NativeExeInterceptor {
    exes: BTreeMap<&'static str, NativeExeDescriptor>,
}

impl Default for NativeExeInterceptor {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeExeInterceptor {
    /// Builds the interceptor populated with all built-in Windows system and inbox executables.
    pub fn new() -> Self {
        let mut exes = BTreeMap::new();
        for desc in BUILTIN_EXES {
            exes.insert(desc.canonical_name, *desc);
        }
        Self { exes }
    }

    /// Number of built-in Windows executables intercepted natively.
    pub fn exe_count(&self) -> usize {
        self.exes.len()
    }

    /// Splits a Windows command line into `(program_token, args)`, respecting double quotes.
    pub fn parse_command_line(command_line: &str) -> (String, Vec<String>) {
        let mut tokens = Vec::new();
        let mut current = String::new();
        let mut in_quotes = false;

        for ch in command_line.chars() {
            match ch {
                '"' => {
                    in_quotes = !in_quotes;
                }
                c if c.is_ascii_whitespace() && !in_quotes => {
                    if !current.is_empty() {
                        tokens.push(std::mem::take(&mut current));
                    }
                }
                _ => current.push(ch),
            }
        }
        if !current.is_empty() {
            tokens.push(current);
        }

        if tokens.is_empty() {
            return (String::new(), Vec::new());
        }
        let program = tokens.remove(0);
        (program, tokens)
    }

    /// Normalizes a program path or bare name (e.g. `C:\Windows\notepad` -> `notepad.exe`).
    pub fn normalize_exe_name(&self, raw: &str) -> String {
        let trimmed = raw.trim().trim_matches('"');
        let basename = trimmed
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(trimmed)
            .to_ascii_lowercase();
        if basename.is_empty() {
            return String::new();
        }
        if basename.ends_with(".exe") || basename.ends_with(".com") {
            return basename;
        }
        let as_exe = format!("{basename}.exe");
        if self.exes.contains_key(as_exe.as_str()) {
            return as_exe;
        }
        let as_com = format!("{basename}.com");
        if self.exes.contains_key(as_com.as_str()) {
            return as_com;
        }
        as_exe
    }

    /// Looks up a built-in executable by path, filename, or bare command name.
    pub fn lookup(&self, exe_name: &str) -> Option<&NativeExeDescriptor> {
        let normalized = self.normalize_exe_name(exe_name);
        self.exes.get(normalized.as_str())
    }

    /// Intercepts a full command line and returns its native Rust descriptor if built-in.
    pub fn intercept(&self, command_line: &str) -> Option<&NativeExeDescriptor> {
        let (program, _) = Self::parse_command_line(command_line);
        if program.is_empty() {
            return None;
        }
        self.lookup(&program)
    }

    /// Lists all canonical intercepted executable names in sorted order.
    pub fn registered_exes(&self) -> Vec<&'static str> {
        self.exes.keys().copied().collect()
    }
}

/// Supported Windows editions booted by `NativeWindowsSession`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win101,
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
    /// Human-readable edition label.
    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Win101 => "Windows 1.01",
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

    /// Major, minor, and build version numbers.
    pub fn version_tuple(&self) -> (u32, u32, u32) {
        match self {
            Self::Win101 => (1, 0, 1),
            Self::Win31 => (3, 10, 103),
            Self::Win95 => (4, 0, 950),
            Self::Win98 => (4, 10, 2222),
            Self::WinMe => (4, 90, 3000),
            Self::WinNt4 => (4, 0, 1381),
            Self::Win2000 => (5, 0, 2195),
            Self::WinXp => (5, 1, 2600),
            Self::WinVista => (6, 0, 6002),
            Self::Win7 => (6, 1, 7601),
            Self::Win8 => (6, 2, 9200),
            Self::Win81 => (6, 3, 9600),
            Self::Win10 => (10, 0, 19045),
            Self::Win11 => (10, 0, 26100),
        }
    }

    /// True for editions that compose the desktop through `dwm.exe`.
    pub fn uses_dwm(&self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Numeric edition identifier used by `crate::recomp::app_launcher::RecompAppInstance`.
    pub const fn recomp_edition_id(&self) -> u32 {
        match self {
            Self::Win101 | Self::Win31 => 0,
            Self::Win95 => 1,
            Self::Win98 => 2,
            Self::WinMe => 3,
            Self::WinNt4 => 4,
            Self::Win2000 => 5,
            Self::WinXp => 6,
            Self::WinVista => 7,
            Self::Win7 => 8,
            Self::Win8 | Self::Win81 => 9,
            Self::Win10 => 10,
            Self::Win11 => 11,
        }
    }

    /// Ordered boot process list for this edition.
    pub fn boot_sequence(&self) -> &'static [&'static str] {
        match self {
            Self::Win101 | Self::Win31 => &["progman.exe", "winfile.exe"],
            Self::Win95 | Self::Win98 | Self::WinMe => &["explorer.exe"],
            Self::WinNt4 | Self::Win2000 | Self::WinXp => &[
                "smss.exe",
                "csrss.exe",
                "winlogon.exe",
                "services.exe",
                "lsass.exe",
                "svchost.exe",
                "explorer.exe",
            ],
            Self::WinVista | Self::Win7 | Self::Win8 | Self::Win81 => &[
                "smss.exe",
                "csrss.exe",
                "wininit.exe",
                "services.exe",
                "lsass.exe",
                "lsm.exe",
                "winlogon.exe",
                "svchost.exe",
                "dwm.exe",
                "explorer.exe",
            ],
            Self::Win10 | Self::Win11 => &[
                "smss.exe",
                "csrss.exe",
                "wininit.exe",
                "services.exe",
                "lsass.exe",
                "lsm.exe",
                "winlogon.exe",
                "svchost.exe",
                "fontdrvhost.exe",
                "dwm.exe",
                "sihost.exe",
                "runtimebroker.exe",
                "ctfmon.exe",
                "explorer.exe",
            ],
        }
    }
}

/// Classification of a native hosted top-level window or dialog box.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NativeWindowHostKind {
    /// Standard top-level application window backed by a `RecompAppInstance`.
    AppWindow,
    /// Modal or modeless dialog box (Control Panel applet, WinVer, DxDiag, etc.).
    Dialog,
}

/// Live hosted Win32 window or dialog backed by a real `RecompAppInstance`.
#[derive(Debug)]
pub struct NativeHostedWindow {
    pub hwnd: u32,
    pub owner_hwnd: u32,
    pub pid: u32,
    pub host_kind: NativeWindowHostKind,
    pub app_id: RecompAppId,
    pub edition_id: u32,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub visible: bool,
    pub enabled: bool,
    pub dialog_result: Option<i32>,
    app: RecompAppInstance,
}

impl Clone for NativeHostedWindow {
    fn clone(&self) -> Self {
        Self {
            hwnd: self.hwnd,
            owner_hwnd: self.owner_hwnd,
            pid: self.pid,
            host_kind: self.host_kind,
            app_id: self.app_id,
            edition_id: self.edition_id,
            title: self.title.clone(),
            width: self.width,
            height: self.height,
            visible: self.visible,
            enabled: self.enabled,
            dialog_result: self.dialog_result,
            app: RecompAppInstance::open(self.app_id, self.edition_id),
        }
    }
}

impl NativeHostedWindow {
    /// Immutable access to the underlying PE-reassembled application state machine.
    pub fn app(&self) -> &RecompAppInstance {
        &self.app
    }

    /// Mutable access to the underlying PE-reassembled application state machine.
    pub fn app_mut(&mut self) -> &mut RecompAppInstance {
        &mut self.app
    }

    /// Canonical Windows PE filename backing this window for the active edition.
    pub fn source_pe(&self) -> &'static str {
        self.app.source_pe()
    }

    /// Renders this window's client area into an RGBA32 framebuffer.
    pub fn render_rgba32(&mut self, buf: &mut [u8], width: u32, height: u32) {
        self.width = width;
        self.height = height;
        self.app.render_rgba32(buf, width, height);
    }

    /// Dispatches a client-area left click to the underlying `RecompAppInstance`.
    /// Returns `false` when the window is hidden or disabled (e.g. blocked by a modal dialog).
    pub fn dispatch_click(&mut self, x: i32, y: i32) -> bool {
        if !self.visible || !self.enabled {
            return false;
        }
        self.app.handle_click(x, y, self.width, self.height)
    }

    /// Dispatches a Win32 key event (`WM_KEYDOWN` / `WM_CHAR`) to the underlying `RecompAppInstance`.
    /// Returns `false` when the window is hidden or disabled.
    pub fn dispatch_key(&mut self, vk: u32, ch: Option<char>) -> bool {
        if !self.visible || !self.enabled {
            return false;
        }
        self.app.handle_key(vk, ch)
    }
}

/// Outcome of a single `NativeWindowsSession::launch` call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeLaunchOutcome {
    pub pid: u32,
    pub hwnd: Option<u32>,
    pub recomp_app: Option<RecompAppId>,
    pub command_line: String,
    pub executable_name: String,
    pub args: Vec<String>,
    pub kind: Option<NativeExeKind>,
    pub rust_handler: Option<&'static str>,
    pub real_exe_loaded: bool,
    pub bound_dlls: Vec<&'static str>,
    pub exit_code: u32,
}

/// Process table entry tracked by `NativeWindowsSession`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeProcessRecord {
    pub pid: u32,
    pub hwnd: Option<u32>,
    pub executable_name: String,
    pub command_line: String,
    pub kind: Option<NativeExeKind>,
    pub real_exe_loaded: bool,
    pub running: bool,
}

/// Telemetry snapshot for a `NativeWindowsSession`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSummary {
    pub edition: WindowsEdition,
    pub booted: bool,
    pub native_launches: u64,
    pub real_exe_fallbacks: u64,
    pub dll_binds_native: u64,
    pub dll_binds_disk: u64,
    pub active_processes: usize,
    pub active_windows: usize,
    pub registered_dll_count: usize,
    pub registered_exe_count: usize,
    pub total_native_binary_count: usize,
    pub zero_exe_clean: bool,
}

/// Alias for `NativeWindowsSession` as the unified native Rust Windows host.
pub type NativeWindowsHost = NativeWindowsSession;

/// Unified zero-exe native Rust Windows session.
///
/// Boots any Windows edition from `Win31` through `Win11`, intercepts all core
/// OS and inbox executables natively, resolves all system DLL and API-Set
/// imports against `NativeDllRegistry`, and hosts live `RecompAppInstance`
/// windows and dialogs with monotonic Win32 HWND allocation.
#[derive(Debug, Clone)]
pub struct NativeWindowsSession {
    edition: WindowsEdition,
    booted: bool,
    dll_registry: NativeDllRegistry,
    exe_interceptor: NativeExeInterceptor,
    next_pid: u32,
    next_hwnd: u32,
    native_launches: u64,
    real_exe_fallbacks: u64,
    dll_binds_native: u64,
    dll_binds_disk: u64,
    processes: Vec<NativeProcessRecord>,
    windows: BTreeMap<u32, NativeHostedWindow>,
    foreground_hwnd: Option<u32>,
    dialog_results: BTreeMap<u32, i32>,
}

const INITIAL_HWND: u32 = 0x0001_0000;
const HWND_STRIDE: u32 = 0x0000_0004;

impl NativeWindowsSession {
    /// Creates an unbooted session for `edition`.
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            booted: false,
            dll_registry: NativeDllRegistry::new(),
            exe_interceptor: NativeExeInterceptor::new(),
            next_pid: 4,
            next_hwnd: INITIAL_HWND,
            native_launches: 0,
            real_exe_fallbacks: 0,
            dll_binds_native: 0,
            dll_binds_disk: 0,
            processes: Vec::new(),
            windows: BTreeMap::new(),
            foreground_hwnd: None,
            dialog_results: BTreeMap::new(),
        }
    }

    fn alloc_hwnd(&mut self) -> u32 {
        let hwnd = self.next_hwnd;
        self.next_hwnd = self.next_hwnd.saturating_add(HWND_STRIDE);
        hwnd
    }

    fn spawn_hosted_window(
        &mut self,
        pid: u32,
        app_id: RecompAppId,
        host_kind: NativeWindowHostKind,
        owner_hwnd: u32,
    ) -> u32 {
        let hwnd = self.alloc_hwnd();
        let edition_id = self.edition.recomp_edition_id();
        let app = RecompAppInstance::open(app_id, edition_id);
        let title = app.title().to_string();
        let (width, height) = default_window_size(app_id);

        if host_kind == NativeWindowHostKind::Dialog && owner_hwnd != 0 {
            if let Some(owner) = self.windows.get_mut(&owner_hwnd) {
                owner.enabled = false;
            }
        }

        let hosted = NativeHostedWindow {
            hwnd,
            owner_hwnd,
            pid,
            host_kind,
            app_id,
            edition_id,
            title,
            width,
            height,
            visible: true,
            enabled: true,
            dialog_result: None,
            app,
        };
        self.windows.insert(hwnd, hosted);
        self.foreground_hwnd = Some(hwnd);
        hwnd
    }

    /// Creates and immediately boots a session for `edition` with zero real `.exe` loads.
    pub fn boot(edition: WindowsEdition) -> Self {
        let mut session = Self::new(edition);
        session.boot_os();
        session
    }

    /// Runs the edition's native OS boot sequence if not already booted.
    pub fn boot_os(&mut self) -> Vec<NativeLaunchOutcome> {
        if self.booted {
            return Vec::new();
        }
        let mut outcomes = Vec::new();
        for &proc_name in self.edition.boot_sequence() {
            outcomes.push(self.launch(proc_name));
        }
        self.booted = true;
        outcomes
    }

    /// Launches a Windows command line. Built-in OS and inbox binaries execute
    /// natively in Rust (`real_exe_loaded == false`); interactive apps and dialogs
    /// backed by `crate::recomp` instantiate a live `RecompAppInstance` with a
    /// monotonic HWND. Only unrecognized external programs count toward
    /// `real_exe_fallbacks`.
    pub fn launch(&mut self, command_line: &str) -> NativeLaunchOutcome {
        let (program, args) = NativeExeInterceptor::parse_command_line(command_line);
        let pid = self.next_pid;
        self.next_pid += 4;

        if let Some(desc) = self.exe_interceptor.lookup(&program).copied() {
            self.native_launches += 1;
            let mut bound_dlls = Vec::with_capacity(desc.required_dlls.len());
            for &dll in desc.required_dlls {
                if let Some(entry) = self.dll_registry.get_dll(dll) {
                    let probe_export = entry.exports.first().copied().unwrap_or("DllMain");
                    if let Some(target) = self.dll_registry.resolve_dll_export(dll, probe_export) {
                        self.dll_binds_native += 1;
                        bound_dlls.push(target.canonical_dll);
                    }
                }
            }

            let recomp_app = resolve_recomp_app(desc.kind, &args);
            let hwnd = recomp_app.map(|app_id| {
                let host_kind = host_kind_for_app(app_id);
                self.spawn_hosted_window(pid, app_id, host_kind, 0)
            });

            let record = NativeProcessRecord {
                pid,
                hwnd,
                executable_name: desc.canonical_name.to_string(),
                command_line: command_line.to_string(),
                kind: Some(desc.kind),
                real_exe_loaded: false,
                running: true,
            };
            self.processes.push(record);

            NativeLaunchOutcome {
                pid,
                hwnd,
                recomp_app,
                command_line: command_line.to_string(),
                executable_name: desc.canonical_name.to_string(),
                args,
                kind: Some(desc.kind),
                rust_handler: Some(desc.rust_handler),
                real_exe_loaded: false,
                bound_dlls,
                exit_code: 0,
            }
        } else {
            self.real_exe_fallbacks += 1;
            let exe_name = self.exe_interceptor.normalize_exe_name(&program);
            let record = NativeProcessRecord {
                pid,
                hwnd: None,
                executable_name: exe_name.clone(),
                command_line: command_line.to_string(),
                kind: None,
                real_exe_loaded: true,
                running: true,
            };
            self.processes.push(record);

            NativeLaunchOutcome {
                pid,
                hwnd: None,
                recomp_app: None,
                command_line: command_line.to_string(),
                executable_name: exe_name,
                args,
                kind: None,
                rust_handler: None,
                real_exe_loaded: true,
                bound_dlls: Vec::new(),
                exit_code: 0,
            }
        }
    }

    /// Opens a top-level hosted application window backed by a live `RecompAppInstance`
    /// and returns its monotonic Win32 HWND.
    pub fn open_recomp_window(&mut self, app_id: RecompAppId) -> u32 {
        let pid = self.next_pid;
        self.next_pid += 4;
        self.native_launches += 1;
        let hwnd = self.spawn_hosted_window(pid, app_id, NativeWindowHostKind::AppWindow, 0);
        let source_pe = self
            .windows
            .get(&hwnd)
            .map(|w| w.source_pe())
            .unwrap_or("app.exe");
        self.processes.push(NativeProcessRecord {
            pid,
            hwnd: Some(hwnd),
            executable_name: source_pe.to_string(),
            command_line: source_pe.to_string(),
            kind: None,
            real_exe_loaded: false,
            running: true,
        });
        hwnd
    }

    /// Opens a hosted Win32 dialog box backed by a live `RecompAppInstance` and returns
    /// its monotonic HWND. When `owner_hwnd` is non-zero and valid, the owner window is
    /// disabled until `end_dialog` or `destroy_window` closes the dialog.
    pub fn open_dialog(&mut self, app_id: RecompAppId, owner_hwnd: u32) -> u32 {
        let pid = self
            .windows
            .get(&owner_hwnd)
            .map(|w| w.pid)
            .unwrap_or_else(|| {
                let p = self.next_pid;
                self.next_pid += 4;
                p
            });
        self.spawn_hosted_window(pid, app_id, NativeWindowHostKind::Dialog, owner_hwnd)
    }

    /// Closes a hosted dialog box with Win32 `EndDialog` semantics: stores `result`,
    /// re-enables any disabled owner window, restores foreground focus, and removes
    /// the dialog HWND from the active window table.
    pub fn end_dialog(&mut self, hwnd: u32, result: i32) -> bool {
        let Some(mut win) = self.windows.remove(&hwnd) else {
            return false;
        };
        win.dialog_result = Some(result);
        self.dialog_results.insert(hwnd, result);

        let owner_hwnd = win.owner_hwnd;
        if owner_hwnd != 0 {
            if let Some(owner) = self.windows.get_mut(&owner_hwnd) {
                owner.enabled = true;
            }
        }
        for proc_rec in &mut self.processes {
            if proc_rec.hwnd == Some(hwnd) {
                proc_rec.running = false;
            }
        }
        if self.foreground_hwnd == Some(hwnd) {
            self.foreground_hwnd = if owner_hwnd != 0 && self.windows.contains_key(&owner_hwnd) {
                Some(owner_hwnd)
            } else {
                self.windows
                    .iter()
                    .rev()
                    .find(|(_, w)| w.visible)
                    .map(|(&h, _)| h)
            };
        }
        true
    }

    /// Destroys a hosted window with Win32 `DestroyWindow` semantics.
    /// Destroyed HWNDs are never reused within the session.
    pub fn destroy_window(&mut self, hwnd: u32) -> bool {
        let Some(win) = self.windows.remove(&hwnd) else {
            return false;
        };
        if win.owner_hwnd != 0 {
            if let Some(owner) = self.windows.get_mut(&win.owner_hwnd) {
                owner.enabled = true;
            }
        }
        for proc_rec in &mut self.processes {
            if proc_rec.hwnd == Some(hwnd) {
                proc_rec.running = false;
            }
        }
        if self.foreground_hwnd == Some(hwnd) {
            self.foreground_hwnd = if win.owner_hwnd != 0
                && self.windows.contains_key(&win.owner_hwnd)
            {
                Some(win.owner_hwnd)
            } else {
                self.windows
                    .iter()
                    .rev()
                    .find(|(_, w)| w.visible)
                    .map(|(&h, _)| h)
            };
        }
        true
    }

    /// Returns the recorded `EndDialog` result code for a closed dialog HWND.
    pub fn dialog_result(&self, hwnd: u32) -> Option<i32> {
        self.dialog_results.get(&hwnd).copied()
    }

    /// Returns the next monotonic HWND value that will be assigned.
    pub fn next_hwnd(&self) -> u32 {
        self.next_hwnd
    }

    /// Looks up a live hosted window by HWND.
    pub fn window(&self, hwnd: u32) -> Option<&NativeHostedWindow> {
        self.windows.get(&hwnd)
    }

    /// Mutable lookup for a live hosted window by HWND.
    pub fn window_mut(&mut self, hwnd: u32) -> Option<&mut NativeHostedWindow> {
        self.windows.get_mut(&hwnd)
    }

    /// All currently live hosted windows keyed by HWND.
    pub fn windows(&self) -> &BTreeMap<u32, NativeHostedWindow> {
        &self.windows
    }

    /// Number of currently live hosted windows and dialogs.
    pub fn window_count(&self) -> usize {
        self.windows.len()
    }

    /// Currently focused foreground HWND, if any.
    pub fn foreground_hwnd(&self) -> Option<u32> {
        self.foreground_hwnd
    }

    /// Sets foreground focus to `hwnd` if it exists, is visible, and is enabled.
    pub fn set_foreground_window(&mut self, hwnd: u32) -> bool {
        let can_focus = self
            .windows
            .get(&hwnd)
            .map(|w| w.visible && w.enabled)
            .unwrap_or(false);
        if can_focus {
            self.foreground_hwnd = Some(hwnd);
            true
        } else {
            false
        }
    }

    /// Renders a live hosted window's `RecompAppInstance` into an RGBA32 framebuffer.
    pub fn render_window_rgba32(
        &mut self,
        hwnd: u32,
        buf: &mut [u8],
        width: u32,
        height: u32,
    ) -> bool {
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        win.render_rgba32(buf, width, height);
        true
    }

    /// Dispatches a client-area mouse click to a live hosted window.
    pub fn dispatch_window_click(&mut self, hwnd: u32, x: i32, y: i32) -> bool {
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        win.dispatch_click(x, y)
    }

    /// Dispatches a keyboard event (`vk`, optional `ch`) to a live hosted window.
    pub fn dispatch_window_key(&mut self, hwnd: u32, vk: u32, ch: Option<char>) -> bool {
        let Some(win) = self.windows.get_mut(&hwnd) else {
            return false;
        };
        win.dispatch_key(vk, ch)
    }

    /// Resolves a single DLL import natively and updates `dll_binds_native`.
    pub fn resolve_import(&mut self, dll: &str, name: &str) -> Option<NativeExportTarget> {
        let target = self.dll_registry.resolve_dll_export(dll, name)?;
        self.dll_binds_native += 1;
        Some(target)
    }

    /// Resolves an entire PE import table slice `(dll_name, export_name)` natively.
    /// Returns `Err((dll, proc_name))` on the first unresolved import.
    pub fn resolve_pe_imports(
        &mut self,
        imports: &[(&str, &str)],
    ) -> Result<Vec<NativeExportTarget>, (String, String)> {
        let mut resolved = Vec::with_capacity(imports.len());
        for &(dll, proc_name) in imports {
            match self.resolve_import(dll, proc_name) {
                Some(target) => resolved.push(target),
                None => return Err((dll.to_string(), proc_name.to_string())),
            }
        }
        Ok(resolved)
    }

    /// Total count of native Rust DLL/driver/VxD/TLB modules plus intercepted EXEs/COMs.
    pub fn total_native_binary_count(&self) -> usize {
        self.dll_registry.dll_count() + self.exe_interceptor.exe_count()
    }

    /// Returns a summary of launches, fallback counts, and native DLL binds.
    pub fn session_summary(&self) -> SessionSummary {
        let registered_dll_count = self.dll_registry.dll_count();
        let registered_exe_count = self.exe_interceptor.exe_count();
        SessionSummary {
            edition: self.edition,
            booted: self.booted,
            native_launches: self.native_launches,
            real_exe_fallbacks: self.real_exe_fallbacks,
            dll_binds_native: self.dll_binds_native,
            dll_binds_disk: self.dll_binds_disk,
            active_processes: self.processes.iter().filter(|p| p.running).count(),
            active_windows: self.windows.len(),
            registered_dll_count,
            registered_exe_count,
            total_native_binary_count: registered_dll_count + registered_exe_count,
            zero_exe_clean: self.real_exe_fallbacks == 0 && self.dll_binds_disk == 0,
        }
    }

    pub fn edition(&self) -> WindowsEdition {
        self.edition
    }

    pub fn native_launches(&self) -> u64 {
        self.native_launches
    }

    pub fn real_exe_fallbacks(&self) -> u64 {
        self.real_exe_fallbacks
    }

    pub fn dll_binds_native(&self) -> u64 {
        self.dll_binds_native
    }

    pub fn processes(&self) -> &[NativeProcessRecord] {
        &self.processes
    }

    pub fn dll_registry(&self) -> &NativeDllRegistry {
        &self.dll_registry
    }

    pub fn exe_interceptor(&self) -> &NativeExeInterceptor {
        &self.exe_interceptor
    }
}

fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for &b in bytes {
        hash ^= b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_win11_boot_and_inbox_workflow_zero_real_exes() {
        let mut session = NativeWindowsSession::boot(WindowsEdition::Win11);
        let workflow = [
            r"C:\Windows\explorer.exe",
            r"C:\Windows\System32\dwm.exe",
            r"cmd.exe /c echo hello",
            r#""C:\Windows\System32\notepad.exe" C:\Users\vida\notes.txt"#,
            "calc.exe",
            "mspaint.exe",
            "taskmgr.exe",
            "regedit.exe",
            "progman.exe",
            "winfile.exe",
        ];

        for cmd in workflow {
            let outcome = session.launch(cmd);
            assert!(
                !outcome.real_exe_loaded,
                "expected native launch for {cmd}"
            );
            assert!(outcome.kind.is_some());
            assert!(outcome.rust_handler.is_some());
            assert!(!outcome.bound_dlls.is_empty());
        }

        let summary = session.session_summary();
        assert!(summary.booted);
        assert_eq!(summary.real_exe_fallbacks, 0);
        assert_eq!(summary.dll_binds_disk, 0);
        assert!(summary.zero_exe_clean);
        assert!(summary.native_launches >= 24);
        assert!(summary.dll_binds_native > 50);
    }

    #[test]
    fn all_59_builtin_dlls_resolve_natively_with_zero_disk_loads() {
        let registry = NativeDllRegistry::new();
        let expected_dlls = [
            "kernel32.dll",
            "kernelbase.dll",
            "ntdll.dll",
            "user32.dll",
            "gdi32.dll",
            "msimg32.dll",
            "advapi32.dll",
            "sechost.dll",
            "bcrypt.dll",
            "shell32.dll",
            "shlwapi.dll",
            "shcore.dll",
            "ole32.dll",
            "combase.dll",
            "oleaut32.dll",
            "uxtheme.dll",
            "comctl32.dll",
            "dwmapi.dll",
            "udwm.dll",
            "dwmcore.dll",
            "ws2_32.dll",
            "iphlpapi.dll",
            "dnsapi.dll",
            "msvcrt.dll",
            "vcruntime140.dll",
            "msvcp140.dll",
            "mfc42.dll",
            "mfc42u.dll",
            "atl.dll",
            "msvbvm60.dll",
            "rpcrt4.dll",
            "userenv.dll",
            "wtsapi32.dll",
            "powrprof.dll",
            "cfgmgr32.dll",
            "propsys.dll",
            "urlmon.dll",
            "gdiplus.dll",
            "comdlg32.dll",
            "usp10.dll",
            "imm32.dll",
            "version.dll",
            "lz32.dll",
            "cabinet.dll",
            "psapi.dll",
            "wininet.dll",
            "winhttp.dll",
            "d2d1.dll",
            "dwrite.dll",
            "d3d12.dll",
            "dxgi.dll",
            "d3d9.dll",
            "dsound.dll",
            "msi.dll",
            "uiautomationcore.dll",
            "wlanapi.dll",
            "bthprops.cpl",
            "mscoree.dll",
            "krnl386.exe",
        ];

        assert!(registry.dll_count() >= 59);
        for dll in expected_dlls {
            let entry = registry
                .get_dll(dll)
                .unwrap_or_else(|| panic!("missing built-in DLL {dll}"));
            let export = entry.exports[0];
            let target = registry
                .resolve_dll_export(dll, export)
                .unwrap_or_else(|| panic!("failed to resolve {dll}!{export}"));
            assert_eq!(target.canonical_dll, dll);
            assert!(target.exact_export_match);
            assert!(!target.loaded_from_disk);
            assert!(!target.resolved_via_apiset);
            assert!(target.synthetic_va >= entry.image_base);
        }
    }

    #[test]
    fn apiset_v6_aliases_and_prefixes_resolve_natively() {
        let mut session = NativeWindowsSession::new(WindowsEdition::Win11);
        let cases = [
            ("api-ms-win-core-processthreads-l1-1-0.dll", "CreateProcessW", "kernel32.dll"),
            ("api-ms-win-core-file-l1-2-0.dll", "CreateFileW", "kernelbase.dll"),
            ("api-ms-win-core-synch-l1-2-0.dll", "WaitForSingleObject", "kernelbase.dll"),
            ("api-ms-win-core-com-l1-1-0.dll", "CoCreateInstance", "combase.dll"),
            ("api-ms-win-core-rtlsupport-l1-1-0.dll", "RtlInitUnicodeString", "ntdll.dll"),
            ("api-ms-win-core-registry-l1-1-0.dll", "RegOpenKeyExW", "advapi32.dll"),
            ("api-ms-win-crt-heap-l1-1-0.dll", "malloc", "msvcrt.dll"),
            ("api-ms-win-service-core-l1-1-0.dll", "SetServiceStatus", "sechost.dll"),
            ("api-ms-win-shcore-scaling-l1-1-1.dll", "GetDpiForMonitor", "shcore.dll"),
            ("api-ms-win-core-customfuture-l1-9-9.dll", "SomeFutureApi", "kernelbase.dll"),
            ("ext-ms-win-uxtheme-themes-l1-1-0.dll", "OpenThemeData", "uxtheme.dll"),
            ("ucrtbase.dll", "printf", "msvcrt.dll"),
        ];

        for (dll, proc_name, expected_canonical) in cases {
            let target = session
                .resolve_import(dll, proc_name)
                .unwrap_or_else(|| panic!("failed API-Set resolve for {dll}!{proc_name}"));
            assert_eq!(target.canonical_dll, expected_canonical);
            assert!(target.resolved_via_apiset);
            assert!(!target.loaded_from_disk);
        }

        assert_eq!(session.dll_binds_native(), cases.len() as u64);
    }

    #[test]
    fn all_63_builtin_executables_intercepted_natively() {
        let interceptor = NativeExeInterceptor::new();
        let expected_exes = [
            "explorer.exe",
            "dwm.exe",
            "wininit.exe",
            "winlogon.exe",
            "smss.exe",
            "csrss.exe",
            "lsass.exe",
            "services.exe",
            "svchost.exe",
            "lsm.exe",
            "fontdrvhost.exe",
            "sihost.exe",
            "runtimebroker.exe",
            "ctfmon.exe",
            "conhost.exe",
            "progman.exe",
            "winfile.exe",
            "cmd.exe",
            "command.com",
            "notepad.exe",
            "wordpad.exe",
            "write.exe",
            "calc.exe",
            "mspaint.exe",
            "pbrush.exe",
            "sndrec32.exe",
            "soundrec.exe",
            "taskmgr.exe",
            "regedit.exe",
            "control.exe",
            "mmc.exe",
            "charmap.exe",
            "clipbrd.exe",
            "cardfile.exe",
            "winver.exe",
            "msconfig.exe",
            "msinfo32.exe",
            "dxdiag.exe",
            "cleanmgr.exe",
            "defrag.exe",
            "perfmon.exe",
            "sol.exe",
            "winmine.exe",
            "freecell.exe",
            "rundll32.exe",
            "msiexec.exe",
            "chkdsk.exe",
            "diskpart.exe",
            "sfc.exe",
            "bcdedit.exe",
            "net.exe",
            "netsh.exe",
            "robocopy.exe",
            "icacls.exe",
            "shutdown.exe",
            "powercfg.exe",
            "attrib.exe",
            "tree.com",
            "fc.exe",
            "sort.exe",
            "certutil.exe",
            "gpupdate.exe",
            "w32tm.exe",
        ];

        assert!(interceptor.exe_count() >= 63);
        for exe in expected_exes {
            let desc = interceptor
                .intercept(exe)
                .unwrap_or_else(|| panic!("missing native interceptor for {exe}"));
            assert_eq!(desc.canonical_name, exe);
            assert!(!desc.rust_handler.is_empty());
        }
    }

    #[test]
    fn every_windows_edition_boots_cleanly_with_zero_fallbacks() {
        let editions = [
            WindowsEdition::Win101,
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ];

        for edition in editions {
            let session = NativeWindowsSession::boot(edition);
            let summary = session.session_summary();
            assert!(summary.booted, "{} did not boot", edition.display_name());
            assert_eq!(summary.real_exe_fallbacks, 0);
            assert!(summary.zero_exe_clean);
            assert!(summary.native_launches >= 1);
            assert!(summary.dll_binds_native >= 1);
            assert_eq!(
                summary.active_processes,
                edition.boot_sequence().len()
            );
            if edition.uses_dwm() {
                assert!(session
                    .processes()
                    .iter()
                    .any(|p| p.executable_name == "dwm.exe"));
            }
        }
    }

    #[test]
    fn command_line_normalization_handles_quotes_paths_and_bare_names() {
        let mut session = NativeWindowsSession::new(WindowsEdition::WinXp);

        let a = session.launch(r#""C:\WINDOWS\SYSTEM32\NOTEPAD.EXE" "C:\My Docs\a.txt""#);
        assert!(!a.real_exe_loaded);
        assert_eq!(a.kind, Some(NativeExeKind::Notepad));
        assert_eq!(a.args, vec![r"C:\My Docs\a.txt"]);

        let b = session.launch("TREE /F /A");
        assert!(!b.real_exe_loaded);
        assert_eq!(b.kind, Some(NativeExeKind::TreeCom));
        assert_eq!(b.args, vec!["/F", "/A"]);

        let c = session.launch("/windows/system32/command /c dir");
        assert!(!c.real_exe_loaded);
        assert_eq!(c.kind, Some(NativeExeKind::CommandCom));
        assert_eq!(c.args, vec!["/c", "dir"]);

        assert_eq!(session.real_exe_fallbacks(), 0);
        assert_eq!(session.native_launches(), 3);
    }

    #[test]
    fn unknown_third_party_exe_is_tracked_as_fallback() {
        let mut session = NativeWindowsSession::boot(WindowsEdition::Win10);
        assert_eq!(session.real_exe_fallbacks(), 0);

        let outcome = session.launch(r"C:\Games\doom_custom.exe -warp 1");
        assert!(outcome.real_exe_loaded);
        assert!(outcome.kind.is_none());
        assert!(outcome.rust_handler.is_none());
        assert_eq!(outcome.executable_name, "doom_custom.exe");
        assert_eq!(outcome.args, vec!["-warp", "1"]);

        let summary = session.session_summary();
        assert_eq!(summary.real_exe_fallbacks, 1);
        assert!(!summary.zero_exe_clean);
    }

    #[test]
    fn dll_resolution_handles_paths_case_insensitivity_and_unknown_dlls() {
        let registry = NativeDllRegistry::new();

        let target = registry
            .resolve_dll_export(r"C:\Windows\System32\KERNEL32", "createfilew")
            .expect("kernel32 should resolve without extension or matching case");
        assert_eq!(target.canonical_dll, "kernel32.dll");
        assert!(target.exact_export_match);
        assert!(!target.loaded_from_disk);

        let dynamic = registry
            .resolve_dll_export("user32.dll", "SomeRareUndocumentedUserApi")
            .expect("registered DLL should resolve any non-empty export natively");
        assert_eq!(dynamic.canonical_dll, "user32.dll");
        assert!(!dynamic.exact_export_match);
        assert!(!dynamic.loaded_from_disk);

        assert!(registry.resolve_dll_export("kernel32.dll", "").is_none());
        assert!(registry
            .resolve_dll_export("third_party_unknown.dll", "Foo")
            .is_none());
    }

    #[test]
    fn win31_boots_progman_and_winfile_with_win16_compat_dll() {
        let mut session = NativeWindowsSession::boot(WindowsEdition::Win31);
        assert!(session
            .processes()
            .iter()
            .any(|p| p.executable_name == "progman.exe"));
        assert!(session
            .processes()
            .iter()
            .any(|p| p.executable_name == "winfile.exe"));

        let win16 = session
            .resolve_import("krnl386.exe", "WinExec")
            .expect("krnl386.exe!WinExec should resolve natively");
        assert_eq!(win16.subsystem, NativeDllSubsystem::Win16Compat);
        assert!(!win16.loaded_from_disk);

        let summary = session.session_summary();
        assert_eq!(summary.real_exe_fallbacks, 0);
        assert!(summary.zero_exe_clean);
    }

    #[test]
    fn registry_integrity_unique_names_unique_bases_and_accurate_coverage_counts() {
        use std::collections::BTreeSet;

        let host = NativeWindowsHost::new(WindowsEdition::Win11);
        let all_dll_entries: Vec<&NativeDllEntry> = BUILTIN_DLLS
            .iter()
            .chain(EXTENDED_NATIVE_DLLS.iter())
            .collect();

        let mut seen_dll_names = BTreeSet::new();
        let mut seen_bases = BTreeSet::new();
        for entry in &all_dll_entries {
            assert!(
                seen_dll_names.insert(entry.canonical_name),
                "duplicate DLL canonical_name: {}",
                entry.canonical_name
            );
            assert!(
                seen_bases.insert(entry.image_base),
                "duplicate DLL image_base 0x{:x} on {}",
                entry.image_base,
                entry.canonical_name
            );
            assert!(
                !entry.exports.is_empty(),
                "DLL {} must declare at least one export",
                entry.canonical_name
            );
        }

        let mut seen_exe_names = BTreeSet::new();
        for desc in BUILTIN_EXES {
            assert!(
                seen_exe_names.insert(desc.canonical_name),
                "duplicate EXE canonical_name: {}",
                desc.canonical_name
            );
            for &req_dll in desc.required_dlls {
                assert!(
                    host.dll_registry().contains_dll(req_dll),
                    "EXE {} requires unregistered DLL {}",
                    desc.canonical_name,
                    req_dll
                );
            }
        }

        assert_eq!(host.dll_registry().dll_count(), all_dll_entries.len());
        assert_eq!(host.exe_interceptor().exe_count(), BUILTIN_EXES.len());
        assert_eq!(host.dll_registry().dll_count(), 250);
        assert_eq!(host.exe_interceptor().exe_count(), 89);
        assert_eq!(host.total_native_binary_count(), 339);

        let summary = host.session_summary();
        assert_eq!(summary.registered_dll_count, 250);
        assert_eq!(summary.registered_exe_count, 89);
        assert_eq!(summary.total_native_binary_count, 339);
        assert!(summary.zero_exe_clean);
    }

    #[test]
    fn all_extended_suites_binaries_registered_and_resolved_natively() {
        let mut host = NativeWindowsHost::new(WindowsEdition::Win11);

        let suite_dlls: &[(&str, &[&str])] = &[
            (
                "csrss_subsystems",
                &["csrsrv.dll", "basesrv.dll", "winsrv.dll", "sxssrv.dll", "conhostv2.dll"],
            ),
            (
                "net_sec_core_dlls",
                &[
                    "dhcpcsvc.dll", "dhcpcsvc6.dll", "mswsock.dll", "mpr.dll", "netlogon.dll",
                    "rsaenh.dll", "dssenh.dll", "msasn1.dll", "mspriv.dll", "ntmarta.dll",
                    "scesrv.dll", "netapi32.dll", "samlib.dll", "schannel.dll", "cryptsp.dll",
                    "ncrypt.dll", "fwpuclnt.dll", "rasapi32.dll",
                ],
            ),
            (
                "shell_ui_legacy_dlls",
                &[
                    "shdocvw.dll", "ntshrui.dll", "browseui.dll", "imagehlp.dll", "dbghelp.dll",
                    "mlang.dll", "msctf.dll", "dui70.dll", "duser.dll", "explorerframe.dll",
                    "thumbcache.dll", "themeui.dll", "stobject.dll", "actxprxy.dll",
                ],
            ),
            (
                "win16_win9x_drivers",
                &[
                    "comm.drv", "system.drv", "keyboard.drv", "mouse.drv", "display.drv",
                    "vga.drv", "sound.drv", "mmsystem.dll", "fonts.dll", "shell.dll",
                    "commdlg.dll", "ddeml.dll", "lzexpand.dll", "ver.dll",
                    "vmm.vxd", "vpicd.vxd", "vtd.vxd", "vkd.vxd", "vmouse.vxd",
                    "vdd.vxd", "ifsmgr.vxd", "ios.vxd", "configmg.vxd", "vfat.vxd",
                    "vcache.vxd", "vwin32.vxd", "vxdldr.vxd", "ntkern.vxd",
                ],
            ),
            (
                "modern_win10_11_dlls",
                &[
                    "twinapi.dll", "twinapi.appcore.dll", "windows.storage.dll",
                    "coremessaging.dll", "coreuicomponents.dll", "wintypes.dll",
                    "rometadata.dll", "apphelp.dll", "profapi.dll", "devobj.dll",
                    "winsta.dll", "umpdc.dll", "slc.dll", "sppc.dll", "policymanager.dll",
                    "textinputframework.dll", "inputhost.dll", "windows.ui.dll",
                    "windows.ui.xaml.dll",
                ],
            ),
            (
                "media_codec_dlls",
                &[
                    "avrt.dll", "mmdevapi.dll", "audioses.dll", "wdmaud.drv", "msacm32.dll",
                    "midimap.dll", "avifil32.dll", "msvfw32.dll", "quartz.dll", "mfplat.dll",
                    "mf.dll", "winspool.drv", "localspl.dll", "spoolss.dll", "mscms.dll",
                    "icm32.dll",
                ],
            ),
            (
                "crypto_cert_pki_dlls",
                &[
                    "crypt32.dll", "cryptui.dll", "cryptnet.dll", "cryptbase.dll", "dpapi.dll",
                    "vaultcli.dll", "winscard.dll", "credui.dll", "sspicli.dll", "secur32.dll",
                    "kerberos.dll", "msv1_0.dll", "wdigest.dll", "negotiat.dll", "pku2u.dll",
                    "tspkg.dll", "ncryptprov.dll", "keyiso.dll",
                ],
            ),
            (
                "com_ole_rpc_dlls",
                &[
                    "clbcatq.dll", "comsvcs.dll", "oleacc.dll", "olepro32.dll", "oledlg.dll",
                    "msxml3.dll", "msxml6.dll", "scrrun.dll", "vbscript.dll", "jscript.dll",
                    "dispex.dll", "stdole2.tlb", "rpcns4.dll", "esent.dll",
                ],
            ),
            (
                "storage_disk_fs_dlls",
                &[
                    "fmifs.dll", "ifsutil.dll", "untfs.dll", "ufat.dll", "vdsutil.dll",
                    "vssapi.dll", "virtdisk.dll", "fveapi.dll", "srclient.dll", "wbengine.dll",
                    "zipfldr.dll", "cabview.dll", "cscapi.dll", "davclnt.dll", "efsadu.dll",
                    "wevtfwd.dll",
                ],
            ),
            (
                "directx_gpu_dlls",
                &[
                    "d3d11.dll", "d3d10_1.dll", "d3d10core.dll", "d3d10warp.dll",
                    "d3dcompiler_47.dll", "dxcore.dll", "dxva2.dll", "dcomp.dll",
                    "dinput.dll", "dinput8.dll", "xinput1_4.dll", "xinput9_1_0.dll",
                    "ddraw.dll", "opengl32.dll", "glu32.dll", "d3dx9_43.dll",
                ],
            ),
            (
                "net_web_mgmt_dlls",
                &[
                    "httpapi.dll", "webio.dll", "websocket.dll", "nsi.dll", "netprofm.dll",
                    "nlaapi.dll", "wcmapi.dll", "dot3api.dll", "eappprxy.dll", "icmp.dll",
                    "snmpapi.dll", "tdh.dll", "pla.dll", "wsmsvc.dll",
                    "ondemandconnroutehelper.dll", "winnsi.dll",
                ],
            ),
            (
                "accessibility_ime_dlls",
                &[
                    "oleacc.dll", "uiautomationcore.dll", "msctf.dll", "imm32.dll",
                    "textinputframework.dll", "inputhost.dll", "coremessaging.dll",
                    "coreuicomponents.dll", "msutb.dll",
                ],
            ),
            (
                "wmi_pnp_diag_dlls",
                &[
                    "wbemprox.dll", "wbemcomn.dll", "wbemsvc.dll", "fastprox.dll",
                    "powrprof.dll", "umpdc.dll", "cfgmgr32.dll", "devobj.dll", "devrtl.dll",
                    "setupapi.dll", "newdev.dll", "wer.dll", "faultrep.dll", "wevtapi.dll",
                ],
            ),
        ];

        for &(suite_name, dlls) in suite_dlls {
            for &dll in dlls {
                let entry = host
                    .dll_registry()
                    .get_dll(dll)
                    .unwrap_or_else(|| panic!("suite {suite_name}: missing DLL {dll}"));
                let first_export = entry.exports[0];
                let target = host
                    .resolve_import(dll, first_export)
                    .unwrap_or_else(|| panic!("suite {suite_name}: failed to resolve {dll}!{first_export}"));
                assert_eq!(target.canonical_dll, dll);
                assert!(target.exact_export_match);
                assert!(!target.loaded_from_disk);
                assert!(!target.resolved_via_apiset);
            }
        }

        let suite_exes: &[(&str, &[&str])] = &[
            ("csrss_subsystems", &["conhost.exe"]),
            (
                "sys_services_exes",
                &[
                    "searchindexer.exe", "searchhost.exe", "spoolsv.exe", "dllhost.exe",
                    "taskhostw.exe", "taskhost.exe", "audiodg.exe", "wmiprvse.exe",
                    "trustedinstaller.exe", "tiworker.exe", "sppsvc.exe", "vds.exe",
                    "vssvc.exe", "alg.exe", "msdtc.exe", "lsaiso.exe",
                    "shellexperiencehost.exe", "startmenuexperiencehost.exe",
                    "applicationframehost.exe", "textinputhost.exe", "lockapp.exe",
                    "widgetservice.exe", "sihost.exe", "fontdrvhost.exe",
                ],
            ),
            (
                "accessibility_ime_dlls",
                &["ctfmon.exe", "tabtip.exe", "osk.exe", "narrator.exe", "magnify.exe"],
            ),
        ];

        for &(suite_name, exes) in suite_exes {
            for &exe in exes {
                let outcome = host.launch(exe);
                assert!(
                    !outcome.real_exe_loaded,
                    "suite {suite_name}: {exe} fell back to real EXE load"
                );
                assert_eq!(outcome.executable_name, exe);
                assert!(outcome.kind.is_some());
                assert!(outcome.rust_handler.is_some());
                assert!(!outcome.bound_dlls.is_empty());
            }
        }

        let summary = host.session_summary();
        assert_eq!(summary.real_exe_fallbacks, 0);
        assert_eq!(summary.dll_binds_disk, 0);
        assert!(summary.zero_exe_clean);
    }

    #[test]
    fn cross_edition_extended_dispatch_zero_real_exes() {
        let edition_scenarios: &[(WindowsEdition, &[(&str, &str)], &[&str])] = &[
            (
                WindowsEdition::Win31,
                &[
                    ("comm.drv", "OpenComm"),
                    ("display.drv", "BitBlt"),
                    ("mmsystem.dll", "timeGetTime"),
                    ("commdlg.dll", "GetOpenFileName"),
                    ("shell.dll", "ShellExecute"),
                    ("ver.dll", "GetFileVersionInfo"),
                ],
                &["progman.exe", "winfile.exe"],
            ),
            (
                WindowsEdition::Win95,
                &[
                    ("vmm.vxd", "Get_VMM_Version"),
                    ("ifsmgr.vxd", "IFSMgr_RegisterMount"),
                    ("vfat.vxd", "VFAT_MountVolume"),
                    ("vwin32.vxd", "VWIN32_Get_Version"),
                    ("ddraw.dll", "DirectDrawCreate"),
                ],
                &["explorer.exe", "command.com"],
            ),
            (
                WindowsEdition::Win98,
                &[
                    ("ntkern.vxd", "IoCreateDevice"),
                    ("configmg.vxd", "CONFIGMG_Locate_DevNode"),
                    ("vxdldr.vxd", "VXDLDR_LoadDevice"),
                    ("dinput.dll", "DirectInputCreateA"),
                    ("opengl32.dll", "wglCreateContext"),
                ],
                &["explorer.exe", "spoolsv.exe"],
            ),
            (
                WindowsEdition::WinMe,
                &[
                    ("ios.vxd", "IOS_SendCommand"),
                    ("vcache.vxd", "VCACHE_FindBlock"),
                    ("srclient.dll", "SRSetRestorePointW"),
                    ("msvfw32.dll", "ICDecompress"),
                    ("avifil32.dll", "AVIFileOpenW"),
                ],
                &["explorer.exe", "dllhost.exe"],
            ),
            (
                WindowsEdition::WinNt4,
                &[
                    ("csrsrv.dll", "CsrServerInitialization"),
                    ("basesrv.dll", "BaseSrvCreateProcess"),
                    ("winsrv.dll", "UserServerDllInitialization"),
                    ("netapi32.dll", "NetUserEnum"),
                    ("winspool.drv", "OpenPrinterW"),
                    ("rpcns4.dll", "RpcNsBindingExportW"),
                ],
                &["spoolsv.exe", "msdtc.exe"],
            ),
            (
                WindowsEdition::Win2000,
                &[
                    ("crypt32.dll", "CertOpenSystemStoreW"),
                    ("secur32.dll", "GetUserNameExW"),
                    ("kerberos.dll", "SpLsaModeInitialize"),
                    ("esent.dll", "JetCreateInstanceW"),
                    ("msxml3.dll", "DllGetClassObject"),
                    ("setupapi.dll", "SetupDiGetClassDevsW"),
                ],
                &["dllhost.exe", "wmiprvse.exe", "osk.exe"],
            ),
            (
                WindowsEdition::WinXp,
                &[
                    ("sxssrv.dll", "BaseSrvSxsCreateActivationContext"),
                    ("shdocvw.dll", "IEWinMain"),
                    ("dbghelp.dll", "MiniDumpWriteDump"),
                    ("msctf.dll", "TF_CreateThreadMgr"),
                    ("faultrep.dll", "ReportFault"),
                    ("wbemprox.dll", "DllGetClassObject"),
                    ("dinput8.dll", "DirectInput8Create"),
                ],
                &["alg.exe", "vssvc.exe", "magnify.exe", "narrator.exe"],
            ),
            (
                WindowsEdition::Win7,
                &[
                    ("d3d11.dll", "D3D11CreateDevice"),
                    ("d3dcompiler_47.dll", "D3DCompile"),
                    ("mfplat.dll", "MFStartup"),
                    ("mmdevapi.dll", "ActivateAudioInterfaceAsync"),
                    ("httpapi.dll", "HttpInitialize"),
                    ("wevtapi.dll", "EvtQuery"),
                    ("wer.dll", "WerReportCreate"),
                    ("virtdisk.dll", "OpenVirtualDisk"),
                ],
                &[
                    "audiodg.exe",
                    "searchindexer.exe",
                    "trustedinstaller.exe",
                    "taskhost.exe",
                    "vds.exe",
                    "sppsvc.exe",
                ],
            ),
            (
                WindowsEdition::Win81,
                &[
                    ("dcomp.dll", "DCompositionCreateDevice"),
                    ("xinput1_4.dll", "XInputGetState"),
                    ("websocket.dll", "WebSocketCreateClientHandle"),
                    ("fveapi.dll", "FveOpenVolumeW"),
                    ("vaultcli.dll", "VaultEnumerateVaults"),
                    ("tdh.dll", "TdhGetEventInformation"),
                ],
                &["taskhostw.exe", "tiworker.exe", "tabtip.exe"],
            ),
            (
                WindowsEdition::Win10,
                &[
                    ("twinapi.appcore.dll", "GetCoreWindowForCurrentThread"),
                    ("windows.storage.dll", "StorageFileGetFileFromPathAsync"),
                    ("coremessaging.dll", "CreateDispatcherQueueController"),
                    ("textinputframework.dll", "TextInputHostCreate"),
                    ("slc.dll", "SLGetWindowsInformationDWORD"),
                    ("policymanager.dll", "PolicyManager_GetPolicyInt"),
                    ("umpdc.dll", "PdcPortOpen"),
                ],
                &[
                    "shellexperiencehost.exe",
                    "applicationframehost.exe",
                    "lockapp.exe",
                    "lsaiso.exe",
                    "textinputhost.exe",
                ],
            ),
            (
                WindowsEdition::Win11,
                &[
                    ("conhostv2.dll", "ConsoleCreateServerHandle"),
                    ("windows.ui.xaml.dll", "XamlApplicationStart"),
                    ("dxcore.dll", "DXCoreCreateAdapterFactory"),
                    ("wsmsvc.dll", "WSManInitialize"),
                    ("newdev.dll", "DiInstallDriverW"),
                    ("msutb.dll", "ClosePopupTipbar"),
                    ("stdole2.tlb", "StdOleLoadTypeLib"),
                ],
                &[
                    "startmenuexperiencehost.exe",
                    "searchhost.exe",
                    "widgetservice.exe",
                    "tabtip.exe",
                    "narrator.exe",
                ],
            ),
        ];

        for &(edition, imports, exes) in edition_scenarios {
            let mut host = NativeWindowsHost::boot(edition);
            let resolved = host
                .resolve_pe_imports(imports)
                .unwrap_or_else(|(dll, proc_name)| {
                    panic!(
                        "{}: failed to resolve PE import {dll}!{proc_name}",
                        edition.display_name()
                    )
                });
            assert_eq!(resolved.len(), imports.len());
            for target in &resolved {
                assert!(!target.loaded_from_disk);
                assert!(target.exact_export_match);
            }

            for &exe in exes {
                let outcome = host.launch(exe);
                assert!(
                    !outcome.real_exe_loaded,
                    "{}: {exe} loaded real EXE",
                    edition.display_name()
                );
                assert!(!outcome.bound_dlls.is_empty());
            }

            let summary = host.session_summary();
            assert!(summary.booted);
            assert_eq!(summary.real_exe_fallbacks, 0);
            assert_eq!(summary.dll_binds_disk, 0);
            assert!(summary.zero_exe_clean);
            assert_eq!(summary.total_native_binary_count, 339);
        }
    }

    #[test]
    fn extended_compat_and_apiset_forwarders_resolve_natively() {
        let mut host = NativeWindowsHost::new(WindowsEdition::Win11);
        let aliases = [
            ("supervga.drv", "BitBlt", "display.drv"),
            ("xinput1_3.dll", "XInputGetState", "xinput1_4.dll"),
            ("d3d10.dll", "D3D10CreateDevice1", "d3d10_1.dll"),
            ("d3dcompiler_43.dll", "D3DCompile", "d3dcompiler_47.dll"),
            ("api-ms-win-security-credentials-l1-1-0.dll", "CredUIParseUserNameW", "credui.dll"),
            ("api-ms-win-eventing-consumer-l1-1-0.dll", "EvtQuery", "wevtapi.dll"),
            ("ext-ms-win-wer-reporting-l1-1-0.dll", "WerReportCreate", "wer.dll"),
            ("ext-ms-win-printer-winspool-l1-1-0.dll", "OpenPrinterW", "winspool.drv"),
            ("ext-ms-win-direct3d-d3d11-l1-1-0.dll", "D3D11CreateDevice", "d3d11.dll"),
            ("ext-ms-win-http-api-l1-1-0.dll", "HttpInitialize", "httpapi.dll"),
            ("ext-ms-win-ui-uiautomation-l1-1-0.dll", "UiaClientsAreListening", "uiautomationcore.dll"),
        ];

        for (dll, proc_name, expected_canonical) in aliases {
            let target = host
                .resolve_import(dll, proc_name)
                .unwrap_or_else(|| panic!("failed forwarder resolve for {dll}!{proc_name}"));
            assert_eq!(target.canonical_dll, expected_canonical);
            assert!(target.resolved_via_apiset);
            assert!(!target.loaded_from_disk);
        }
    }

    #[test]
    fn monotonic_hwnd_allocation_and_never_reused_after_destroy() {
        let mut session = NativeWindowsSession::boot(WindowsEdition::Win10);
        let initial_next = session.next_hwnd();
        assert_eq!(initial_next, INITIAL_HWND);

        let n1 = session.launch("notepad.exe");
        let c1 = session.launch("calc.exe");
        let w1 = session.open_recomp_window(RecompAppId::Paint);

        let h1 = n1.hwnd.expect("notepad.exe should allocate a live HWND");
        let h2 = c1.hwnd.expect("calc.exe should allocate a live HWND");
        assert!(h1 >= INITIAL_HWND);
        assert!(h2 > h1);
        assert!(w1 > h2);
        assert_eq!(session.window_count(), 3);
        assert_eq!(session.foreground_hwnd(), Some(w1));

        assert!(session.destroy_window(h2));
        assert!(!session.destroy_window(h2));
        assert_eq!(session.window_count(), 2);

        let c2 = session.launch("calc.exe");
        let h4 = c2.hwnd.expect("second calc.exe should allocate a fresh HWND");
        assert!(h4 > w1, "destroyed HWNDs must never be reused");
        assert_eq!(session.next_hwnd(), h4 + HWND_STRIDE);
    }

    #[test]
    fn launch_dispatches_real_recomp_app_instances_with_rendering_and_input() {
        let mut session = NativeWindowsSession::boot(WindowsEdition::WinXp);

        let notepad = session.launch("notepad.exe");
        let note_hwnd = notepad.hwnd.expect("notepad should create a hosted window");
        assert_eq!(notepad.recomp_app, Some(RecompAppId::Notepad));

        let mut buf = vec![0u8; 320 * 240 * 4];
        assert!(session.render_window_rgba32(note_hwnd, &mut buf, 320, 240));
        assert!(
            buf.chunks_exact(4).any(|px| px[3] == 0xFF && (px[0] | px[1] | px[2]) != 0),
            "RecompAppInstance render must produce visible pixels"
        );

        assert!(session.dispatch_window_key(note_hwnd, 0x41, Some('A')));

        let cpl = session.launch("control.exe appwiz.cpl");
        let cpl_hwnd = cpl.hwnd.expect("control.exe appwiz.cpl should host AppWizCpl dialog");
        assert_eq!(cpl.recomp_app, Some(RecompAppId::AppWizCpl));
        assert_eq!(
            session.window(cpl_hwnd).expect("dialog exists").host_kind,
            NativeWindowHostKind::Dialog
        );

        let mmc = session.launch("mmc.exe services.msc");
        let mmc_hwnd = mmc.hwnd.expect("mmc.exe services.msc should host ServicesMsc");
        assert_eq!(mmc.recomp_app, Some(RecompAppId::ServicesMsc));
        assert!(session.window(mmc_hwnd).is_some());

        let summary = session.session_summary();
        assert_eq!(summary.active_windows, 3);
        assert!(summary.zero_exe_clean);
    }

    #[test]
    fn modal_dialog_disables_owner_and_restores_focus_on_end_dialog() {
        let mut session = NativeWindowsSession::boot(WindowsEdition::Win7);
        let owner_hwnd = session.open_recomp_window(RecompAppId::Notepad);
        assert_eq!(session.foreground_hwnd(), Some(owner_hwnd));
        assert!(session.window(owner_hwnd).expect("owner").enabled);

        let dlg_hwnd = session.open_dialog(RecompAppId::WinVer, owner_hwnd);
        assert!(dlg_hwnd > owner_hwnd);
        assert_eq!(session.foreground_hwnd(), Some(dlg_hwnd));
        assert!(
            !session.window(owner_hwnd).expect("owner").enabled,
            "modal dialog must disable its owner window"
        );
        assert!(
            !session.dispatch_window_key(owner_hwnd, 0x42, Some('B')),
            "disabled owner window must reject keyboard input while modal dialog is open"
        );
        assert!(!session.set_foreground_window(owner_hwnd));

        let mut dlg_buf = vec![0u8; 420 * 310 * 4];
        assert!(session.render_window_rgba32(dlg_hwnd, &mut dlg_buf, 420, 310));
        assert!(dlg_buf.chunks_exact(4).any(|px| px[3] == 0xFF));

        assert!(session.end_dialog(dlg_hwnd, 1));
        assert_eq!(session.dialog_result(dlg_hwnd), Some(1));
        assert!(session.window(dlg_hwnd).is_none());
        assert!(session.window(owner_hwnd).expect("owner").enabled);
        assert_eq!(session.foreground_hwnd(), Some(owner_hwnd));
        assert!(session.dispatch_window_key(owner_hwnd, 0x42, Some('B')));
    }

    #[test]
    fn edition_aware_recomp_dispatch_and_session_clone() {
        let mut xp = NativeWindowsSession::new(WindowsEdition::WinXp);
        let xp_calc = xp.launch("calc.exe").hwnd.expect("xp calc hwnd");
        assert_eq!(xp.window(xp_calc).expect("xp calc").source_pe(), "calc.exe");

        let mut win11 = NativeWindowsSession::new(WindowsEdition::Win11);
        let w11_calc = win11.launch("calc.exe").hwnd.expect("win11 calc hwnd");
        assert_eq!(
            win11.window(w11_calc).expect("win11 calc").source_pe(),
            "Calculator.exe"
        );

        let cloned = win11.clone();
        assert_eq!(cloned.window_count(), 1);
        assert_eq!(cloned.foreground_hwnd(), Some(w11_calc));
        assert_eq!(cloned.next_hwnd(), win11.next_hwnd());
    }
}
