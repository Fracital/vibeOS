//! Windows 7 / 8 / 10 / 11 API Set Schema v6 resolution table.
//!
//! Maps `api-ms-win-*` and `ext-ms-win-*` virtual contract stems (after stripping
//! `.dll` and the `-lX-Y-Z` version suffix) to their canonical host DLLs.

/// API Set Schema version implemented by this resolver (Windows 10 / 11 Schema v6).
pub const API_SET_SCHEMA_VERSION: u32 = 6;

/// Explicit Windows 7/8/10/11 API Set Schema v6 contract-to-host table.
/// Keys are lowercased contract stems without `.dll` or `-lX-Y-Z` version suffixes.
pub const API_SET_SCHEMA_V6_TABLE: &[(&str, &str)] = &[
    // -----------------------------------------------------------------------
    // Universal CRT (api-ms-win-crt-*) -> ucrtbase.dll
    // -----------------------------------------------------------------------
    ("api-ms-win-crt-conio", "ucrtbase.dll"),
    ("api-ms-win-crt-convert", "ucrtbase.dll"),
    ("api-ms-win-crt-environment", "ucrtbase.dll"),
    ("api-ms-win-crt-filesystem", "ucrtbase.dll"),
    ("api-ms-win-crt-heap", "ucrtbase.dll"),
    ("api-ms-win-crt-locale", "ucrtbase.dll"),
    ("api-ms-win-crt-math", "ucrtbase.dll"),
    ("api-ms-win-crt-multibyte", "ucrtbase.dll"),
    ("api-ms-win-crt-private", "ucrtbase.dll"),
    ("api-ms-win-crt-process", "ucrtbase.dll"),
    ("api-ms-win-crt-runtime", "ucrtbase.dll"),
    ("api-ms-win-crt-stdio", "ucrtbase.dll"),
    ("api-ms-win-crt-string", "ucrtbase.dll"),
    ("api-ms-win-crt-time", "ucrtbase.dll"),
    ("api-ms-win-crt-utility", "ucrtbase.dll"),

    // -----------------------------------------------------------------------
    // Core OS API Sets (api-ms-win-core-*) -> kernelbase.dll / kernel32.dll /
    // ntdll.dll / combase.dll / shcore.dll / advapi32.dll / rpcrt4.dll / ws2_32.dll
    // -----------------------------------------------------------------------
    ("api-ms-win-base-util", "advapi32.dll"),
    ("api-ms-win-core-apiquery", "ntdll.dll"),
    ("api-ms-win-core-appinit", "kernelbase.dll"),
    ("api-ms-win-core-atoms", "kernel32.dll"),
    ("api-ms-win-core-bem", "kernelbase.dll"),
    ("api-ms-win-core-calendar", "kernelbase.dll"),
    ("api-ms-win-core-com", "combase.dll"),
    ("api-ms-win-core-com-midlproxystub", "combase.dll"),
    ("api-ms-win-core-com-private", "combase.dll"),
    ("api-ms-win-core-comm", "kernelbase.dll"),
    ("api-ms-win-core-console", "kernelbase.dll"),
    ("api-ms-win-core-console-ansi", "kernel32.dll"),
    ("api-ms-win-core-crt", "ntdll.dll"),
    ("api-ms-win-core-datetime", "kernelbase.dll"),
    ("api-ms-win-core-debug", "kernelbase.dll"),
    ("api-ms-win-core-delayload", "kernelbase.dll"),
    ("api-ms-win-core-enclave", "kernelbase.dll"),
    ("api-ms-win-core-errorhandling", "kernelbase.dll"),
    ("api-ms-win-core-featurestaging", "shcore.dll"),
    ("api-ms-win-core-fibers", "kernelbase.dll"),
    ("api-ms-win-core-file", "kernelbase.dll"),
    ("api-ms-win-core-file-ansi", "kernelbase.dll"),
    ("api-ms-win-core-file-fromapp", "kernelbase.dll"),
    ("api-ms-win-core-firmware", "kernel32.dll"),
    ("api-ms-win-core-handle", "kernelbase.dll"),
    ("api-ms-win-core-heap", "kernelbase.dll"),
    ("api-ms-win-core-heap-obsolete", "kernel32.dll"),
    ("api-ms-win-core-interlocked", "kernelbase.dll"),
    ("api-ms-win-core-io", "kernelbase.dll"),
    ("api-ms-win-core-job", "kernelbase.dll"),
    ("api-ms-win-core-kernel32-legacy", "kernel32.dll"),
    ("api-ms-win-core-kernel32-legacy-ansi", "kernel32.dll"),
    ("api-ms-win-core-kernel32-private", "kernel32.dll"),
    ("api-ms-win-core-largeinteger", "kernelbase.dll"),
    ("api-ms-win-core-libraryloader", "kernelbase.dll"),
    ("api-ms-win-core-libraryloader-private", "kernelbase.dll"),
    ("api-ms-win-core-localization", "kernelbase.dll"),
    ("api-ms-win-core-localization-ansi", "kernelbase.dll"),
    ("api-ms-win-core-localization-obsolete", "kernelbase.dll"),
    ("api-ms-win-core-marshal", "combase.dll"),
    ("api-ms-win-core-memory", "kernelbase.dll"),
    ("api-ms-win-core-misc", "kernelbase.dll"),
    ("api-ms-win-core-namedpipe", "kernelbase.dll"),
    ("api-ms-win-core-namedpipe-ansi", "kernel32.dll"),
    ("api-ms-win-core-namespace", "kernelbase.dll"),
    ("api-ms-win-core-namespace-ansi", "kernel32.dll"),
    ("api-ms-win-core-normalization", "kernelbase.dll"),
    ("api-ms-win-core-ntdll", "ntdll.dll"),
    ("api-ms-win-core-path", "kernelbase.dll"),
    ("api-ms-win-core-perfcounters", "kernel32.dll"),
    ("api-ms-win-core-privateprofile", "kernel32.dll"),
    ("api-ms-win-core-processenvironment", "kernelbase.dll"),
    ("api-ms-win-core-processsecurity", "kernel32.dll"),
    ("api-ms-win-core-processthreads", "kernelbase.dll"),
    ("api-ms-win-core-processtopology", "kernelbase.dll"),
    ("api-ms-win-core-processtopology-obsolete", "kernel32.dll"),
    ("api-ms-win-core-profile", "kernelbase.dll"),
    ("api-ms-win-core-psapi", "kernelbase.dll"),
    ("api-ms-win-core-psapi-ansi", "kernelbase.dll"),
    ("api-ms-win-core-psapi-obsolete", "kernel32.dll"),
    ("api-ms-win-core-quirks", "kernelbase.dll"),
    ("api-ms-win-core-realtime", "kernelbase.dll"),
    ("api-ms-win-core-registry", "kernelbase.dll"),
    ("api-ms-win-core-registry-private", "advapi32.dll"),
    ("api-ms-win-core-registryuserspecific", "kernelbase.dll"),
    ("api-ms-win-core-rtlsupport", "ntdll.dll"),
    ("api-ms-win-core-shlwapi-legacy", "shcore.dll"),
    ("api-ms-win-core-shlwapi-obsolete", "shcore.dll"),
    ("api-ms-win-core-shutdown", "advapi32.dll"),
    ("api-ms-win-core-sidebyside", "kernel32.dll"),
    ("api-ms-win-core-sidebyside-ansi", "kernel32.dll"),
    ("api-ms-win-core-string", "kernelbase.dll"),
    ("api-ms-win-core-string-obsolete", "kernel32.dll"),
    ("api-ms-win-core-stringansi", "kernel32.dll"),
    ("api-ms-win-core-stringloader", "kernelbase.dll"),
    ("api-ms-win-core-synch", "kernelbase.dll"),
    ("api-ms-win-core-synch-ansi", "kernel32.dll"),
    ("api-ms-win-core-sysinfo", "kernelbase.dll"),
    ("api-ms-win-core-systemtopology", "kernelbase.dll"),
    ("api-ms-win-core-threadpool", "kernelbase.dll"),
    ("api-ms-win-core-threadpool-legacy", "kernelbase.dll"),
    ("api-ms-win-core-threadpool-private", "kernelbase.dll"),
    ("api-ms-win-core-timezone", "kernelbase.dll"),
    ("api-ms-win-core-toolhelp", "kernel32.dll"),
    ("api-ms-win-core-url", "shcore.dll"),
    ("api-ms-win-core-util", "kernelbase.dll"),
    ("api-ms-win-core-version", "kernelbase.dll"),
    ("api-ms-win-core-versionansi", "version.dll"),
    ("api-ms-win-core-windowserrorreporting", "kernelbase.dll"),
    ("api-ms-win-core-winrt", "combase.dll"),
    ("api-ms-win-core-winrt-error", "combase.dll"),
    ("api-ms-win-core-winrt-errorprivate", "combase.dll"),
    ("api-ms-win-core-winrt-registration", "combase.dll"),
    ("api-ms-win-core-winrt-robuffer", "combase.dll"),
    ("api-ms-win-core-winrt-roparameterizediid", "combase.dll"),
    ("api-ms-win-core-winrt-string", "combase.dll"),
    ("api-ms-win-core-winsock", "ws2_32.dll"),
    ("api-ms-win-core-wow64", "kernelbase.dll"),
    ("api-ms-win-core-xstate", "ntdll.dll"),

    // -----------------------------------------------------------------------
    // Security, Service & Eventing API Sets
    // -----------------------------------------------------------------------
    ("api-ms-win-security-activedirectoryclient", "advapi32.dll"),
    ("api-ms-win-security-appcontainer", "kernelbase.dll"),
    ("api-ms-win-security-audit", "sechost.dll"),
    ("api-ms-win-security-base", "kernelbase.dll"),
    ("api-ms-win-security-base-ansi", "advapi32.dll"),
    ("api-ms-win-security-capability", "sechost.dll"),
    ("api-ms-win-security-cpwl", "advapi32.dll"),
    ("api-ms-win-security-credentials", "sechost.dll"),
    ("api-ms-win-security-cryptoapi", "advapi32.dll"),
    ("api-ms-win-security-grouppolicy", "userenv.dll"),
    ("api-ms-win-security-logon", "advapi32.dll"),
    ("api-ms-win-security-lsalookup", "sechost.dll"),
    ("api-ms-win-security-lsalookup-ansi", "advapi32.dll"),
    ("api-ms-win-security-lsapolicy", "sechost.dll"),
    ("api-ms-win-security-provider", "advapi32.dll"),
    ("api-ms-win-security-sddl", "sechost.dll"),
    ("api-ms-win-security-sddl-ansi", "advapi32.dll"),
    ("api-ms-win-security-sddlparsecond", "sechost.dll"),
    ("api-ms-win-security-systemfunctions", "advapi32.dll"),
    ("api-ms-win-security-trustee", "advapi32.dll"),
    ("api-ms-win-service-core", "sechost.dll"),
    ("api-ms-win-service-management", "sechost.dll"),
    ("api-ms-win-service-private", "sechost.dll"),
    ("api-ms-win-service-winsvc", "sechost.dll"),
    ("api-ms-win-eventing-classicprovider", "sechost.dll"),
    ("api-ms-win-eventing-consumer", "sechost.dll"),
    ("api-ms-win-eventing-controller", "sechost.dll"),
    ("api-ms-win-eventing-legacy", "advapi32.dll"),
    ("api-ms-win-eventing-provider", "sechost.dll"),
    ("api-ms-win-eventlog-legacy", "advapi32.dll"),

    // -----------------------------------------------------------------------
    // Shell, SHCore, SHLWAPI, User32, GDI32, COM, OLE, RPC, Networking, MM
    // -----------------------------------------------------------------------
    ("api-ms-win-shcore-comhelpers", "shcore.dll"),
    ("api-ms-win-shcore-obsolete", "shcore.dll"),
    ("api-ms-win-shcore-path", "shcore.dll"),
    ("api-ms-win-shcore-registry", "shcore.dll"),
    ("api-ms-win-shcore-scaling", "shcore.dll"),
    ("api-ms-win-shcore-stream", "shcore.dll"),
    ("api-ms-win-shcore-stream-winrt", "shcore.dll"),
    ("api-ms-win-shcore-sysinfo", "shcore.dll"),
    ("api-ms-win-shcore-taskpool", "shcore.dll"),
    ("api-ms-win-shcore-thread", "shcore.dll"),
    ("api-ms-win-shcore-unicodeansi", "shcore.dll"),
    ("api-ms-win-shell-changenotify", "shell32.dll"),
    ("api-ms-win-shell-dataobject", "shell32.dll"),
    ("api-ms-win-shell-namespace", "shell32.dll"),
    ("api-ms-win-shell-shellcom", "shell32.dll"),
    ("api-ms-win-shell-shellfolders", "shell32.dll"),
    ("api-ms-win-shell-shdirectory", "shell32.dll"),
    ("api-ms-win-shlwapi-ie", "shlwapi.dll"),
    ("api-ms-win-shlwapi-winrt-storage", "shlwapi.dll"),
    ("api-ms-win-gdi-dc", "gdi32.dll"),
    ("api-ms-win-gdi-dc-create", "gdi32.dll"),
    ("api-ms-win-gdi-devcaps", "gdi32.dll"),
    ("api-ms-win-gdi-draw", "gdi32.dll"),
    ("api-ms-win-gdi-font", "gdi32.dll"),
    ("api-ms-win-gdi-metafile", "gdi32.dll"),
    ("api-ms-win-gdi-path", "gdi32.dll"),
    ("api-ms-win-gdi-render", "gdi32.dll"),
    ("api-ms-win-ntuser-dc-access", "user32.dll"),
    ("api-ms-win-ntuser-dialogbox", "user32.dll"),
    ("api-ms-win-ntuser-draw", "user32.dll"),
    ("api-ms-win-ntuser-gui", "user32.dll"),
    ("api-ms-win-ntuser-keyboard", "user32.dll"),
    ("api-ms-win-ntuser-menu", "user32.dll"),
    ("api-ms-win-ntuser-message", "user32.dll"),
    ("api-ms-win-ntuser-misc", "user32.dll"),
    ("api-ms-win-ntuser-mouse", "user32.dll"),
    ("api-ms-win-ntuser-rectangle", "user32.dll"),
    ("api-ms-win-ntuser-sysparams", "user32.dll"),
    ("api-ms-win-ntuser-window", "user32.dll"),
    ("api-ms-win-ntuser-windowclass", "user32.dll"),
    ("api-ms-win-ole32-ie", "ole32.dll"),
    ("api-ms-win-com-ole32", "ole32.dll"),
    ("api-ms-win-ro-typeresolution", "combase.dll"),
    ("api-ms-win-rpc-ssl", "rpcrt4.dll"),
    ("api-ms-win-networking-iphlpapi", "iphlpapi.dll"),
    ("api-ms-win-networking-winhttp", "winhttp.dll"),
    ("api-ms-win-networking-ws2", "ws2_32.dll"),
    ("api-ms-win-mm-joystick", "winmm.dll"),
    ("api-ms-win-mm-mci", "winmm.dll"),
    ("api-ms-win-mm-misc", "winmm.dll"),
    ("api-ms-win-mm-mme", "winmm.dll"),
    ("api-ms-win-mm-playsound", "winmm.dll"),
    ("api-ms-win-mm-time", "winmm.dll"),
    ("api-ms-win-power-base", "powrprof.dll"),
    ("api-ms-win-power-limits", "powrprof.dll"),
    ("api-ms-win-power-setting", "powrprof.dll"),
    ("api-ms-win-devices-config", "cfgmgr32.dll"),
    ("api-ms-win-devices-query", "cfgmgr32.dll"),
    ("api-ms-win-devices-swdevice", "cfgmgr32.dll"),
    ("api-ms-win-appmodel-identity", "kernelbase.dll"),
    ("api-ms-win-appmodel-runtime", "kernelbase.dll"),
    ("api-ms-win-appmodel-state", "kernelbase.dll"),
    ("api-ms-win-rtcore-ntuser-draw", "user32.dll"),
    ("api-ms-win-rtcore-ntuser-synch", "user32.dll"),
    ("api-ms-win-rtcore-ntuser-window", "user32.dll"),
    ("api-ms-win-rtcore-ntuser-winevent", "user32.dll"),
    ("api-ms-win-rtcore-ntuser-wmpointer", "user32.dll"),

    // -----------------------------------------------------------------------
    // Downlevel API Sets (Windows 7 / 8 compatibility shims)
    // -----------------------------------------------------------------------
    ("api-ms-win-downlevel-advapi32", "advapi32.dll"),
    ("api-ms-win-downlevel-kernel32", "kernelbase.dll"),
    ("api-ms-win-downlevel-normaliz", "kernelbase.dll"),
    ("api-ms-win-downlevel-ole32", "combase.dll"),
    ("api-ms-win-downlevel-shell32", "shell32.dll"),
    ("api-ms-win-downlevel-shlwapi", "shcore.dll"),
    ("api-ms-win-downlevel-user32", "user32.dll"),
    ("api-ms-win-downlevel-version", "version.dll"),

    // -----------------------------------------------------------------------
    // Extension API Sets (ext-ms-win-*)
    // -----------------------------------------------------------------------
    ("ext-ms-win-advapi32-encryptedfile", "advapi32.dll"),
    ("ext-ms-win-advapi32-eventlog", "advapi32.dll"),
    ("ext-ms-win-advapi32-lsa", "advapi32.dll"),
    ("ext-ms-win-advapi32-msi", "advapi32.dll"),
    ("ext-ms-win-advapi32-npusername", "advapi32.dll"),
    ("ext-ms-win-advapi32-ntmarta", "advapi32.dll"),
    ("ext-ms-win-advapi32-psm-app", "advapi32.dll"),
    ("ext-ms-win-advapi32-registry", "advapi32.dll"),
    ("ext-ms-win-advapi32-safer", "advapi32.dll"),
    ("ext-ms-win-advapi32-shutdown", "advapi32.dll"),
    ("ext-ms-win-appmodel-shellexecute", "shell32.dll"),
    ("ext-ms-win-bcrypt-primitives", "bcrypt.dll"),
    ("ext-ms-win-branding-winbrand", "winbrand.dll"),
    ("ext-ms-win-cmd-util", "cmdext.dll"),
    ("ext-ms-win-com-clbcatq", "combase.dll"),
    ("ext-ms-win-com-coml2", "ole32.dll"),
    ("ext-ms-win-com-ole32", "ole32.dll"),
    ("ext-ms-win-com-psmregister", "combase.dll"),
    ("ext-ms-win-com-sta", "combase.dll"),
    ("ext-ms-win-com-suspendresiliency", "combase.dll"),
    ("ext-ms-win-comctl32-commctrl", "comctl32.dll"),
    ("ext-ms-win-comdlg32-commdlg", "comdlg32.dll"),
    ("ext-ms-win-crypt32-crypt", "crypt32.dll"),
    ("ext-ms-win-d2d1-d2d", "d2d1.dll"),
    ("ext-ms-win-d3d11-d3d", "d3d11.dll"),
    ("ext-ms-win-dwmapi-ext", "dwmapi.dll"),
    ("ext-ms-win-dwrite-dwrite", "dwrite.dll"),
    ("ext-ms-win-dxgi-dxgi", "dxgi.dll"),
    ("ext-ms-win-gdi-clipping", "gdi32.dll"),
    ("ext-ms-win-gdi-dc", "gdi32.dll"),
    ("ext-ms-win-gdi-dc-create", "gdi32.dll"),
    ("ext-ms-win-gdi-devcaps", "gdi32.dll"),
    ("ext-ms-win-gdi-draw", "gdi32.dll"),
    ("ext-ms-win-gdi-font", "gdi32.dll"),
    ("ext-ms-win-gdi-internal-desktop", "gdi32.dll"),
    ("ext-ms-win-gdi-metafile", "gdi32.dll"),
    ("ext-ms-win-gdi-path", "gdi32.dll"),
    ("ext-ms-win-gdi-print", "gdi32.dll"),
    ("ext-ms-win-gdi-private", "gdi32.dll"),
    ("ext-ms-win-gdi-render", "gdi32.dll"),
    ("ext-ms-win-gdi-rgn", "gdi32.dll"),
    ("ext-ms-win-gdiplus-gdiplus", "gdiplus.dll"),
    ("ext-ms-win-imm-l1", "imm32.dll"),
    ("ext-ms-win-kernel32-appcompat", "kernel32.dll"),
    ("ext-ms-win-kernel32-datetime", "kernel32.dll"),
    ("ext-ms-win-kernel32-errorhandling", "kernel32.dll"),
    ("ext-ms-win-kernel32-file", "kernel32.dll"),
    ("ext-ms-win-kernel32-localization", "kernel32.dll"),
    ("ext-ms-win-kernel32-package", "kernel32.dll"),
    ("ext-ms-win-kernel32-package-current", "kernel32.dll"),
    ("ext-ms-win-kernel32-process", "kernel32.dll"),
    ("ext-ms-win-kernel32-quirks", "kernel32.dll"),
    ("ext-ms-win-kernel32-registry", "kernel32.dll"),
    ("ext-ms-win-kernel32-sidebyside", "kernel32.dll"),
    ("ext-ms-win-kernel32-transacted", "kernel32.dll"),
    ("ext-ms-win-kernel32-windowserrorreporting", "kernel32.dll"),
    ("ext-ms-win-msi-msi", "msi.dll"),
    ("ext-ms-win-netapi32-netapi", "netapi32.dll"),
    ("ext-ms-win-networking-iphlpapi", "iphlpapi.dll"),
    ("ext-ms-win-networking-winhttp", "winhttp.dll"),
    ("ext-ms-win-networking-wininet", "wininet.dll"),
    ("ext-ms-win-networking-ws2", "ws2_32.dll"),
    ("ext-ms-win-ntdll-ntdll", "ntdll.dll"),
    ("ext-ms-win-ntuser-caret", "user32.dll"),
    ("ext-ms-win-ntuser-chartranslation", "user32.dll"),
    ("ext-ms-win-ntuser-dc-access", "user32.dll"),
    ("ext-ms-win-ntuser-dialogbox", "user32.dll"),
    ("ext-ms-win-ntuser-draw", "user32.dll"),
    ("ext-ms-win-ntuser-gui", "user32.dll"),
    ("ext-ms-win-ntuser-keyboard", "user32.dll"),
    ("ext-ms-win-ntuser-menu", "user32.dll"),
    ("ext-ms-win-ntuser-message", "user32.dll"),
    ("ext-ms-win-ntuser-misc", "user32.dll"),
    ("ext-ms-win-ntuser-mit", "user32.dll"),
    ("ext-ms-win-ntuser-mouse", "user32.dll"),
    ("ext-ms-win-ntuser-powermanagement", "user32.dll"),
    ("ext-ms-win-ntuser-private", "user32.dll"),
    ("ext-ms-win-ntuser-rawinput", "user32.dll"),
    ("ext-ms-win-ntuser-rectangle", "user32.dll"),
    ("ext-ms-win-ntuser-rim", "user32.dll"),
    ("ext-ms-win-ntuser-rotationmanager", "user32.dll"),
    ("ext-ms-win-ntuser-server", "user32.dll"),
    ("ext-ms-win-ntuser-synch", "user32.dll"),
    ("ext-ms-win-ntuser-sysparams", "user32.dll"),
    ("ext-ms-win-ntuser-touch", "user32.dll"),
    ("ext-ms-win-ntuser-uicontext", "user32.dll"),
    ("ext-ms-win-ntuser-window", "user32.dll"),
    ("ext-ms-win-ntuser-windowclass", "user32.dll"),
    ("ext-ms-win-ntuser-windowstation", "user32.dll"),
    ("ext-ms-win-ole32-bindctx", "ole32.dll"),
    ("ext-ms-win-ole32-ie-ext", "ole32.dll"),
    ("ext-ms-win-ole32-oleautomation", "oleaut32.dll"),
    ("ext-ms-win-oleaut32-oleaut", "oleaut32.dll"),
    ("ext-ms-win-rpc-ssl", "rpcrt4.dll"),
    ("ext-ms-win-rtcore-gdi-devcaps", "gdi32.dll"),
    ("ext-ms-win-rtcore-gdi-object", "gdi32.dll"),
    ("ext-ms-win-rtcore-gdi-rgn", "gdi32.dll"),
    ("ext-ms-win-rtcore-ntuser-cursor", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-dc-access", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-dpi", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-iam", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-integration", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-keyboard", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-rawinput", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-syscolors", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-sysparams", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-window", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-winevent", "user32.dll"),
    ("ext-ms-win-rtcore-ntuser-wmpointer", "user32.dll"),
    ("ext-ms-win-sechost-sechost", "sechost.dll"),
    ("ext-ms-win-security-capauthz", "advapi32.dll"),
    ("ext-ms-win-security-chambers", "advapi32.dll"),
    ("ext-ms-win-security-credui", "advapi32.dll"),
    ("ext-ms-win-security-cryptui", "crypt32.dll"),
    ("ext-ms-win-security-efs", "advapi32.dll"),
    ("ext-ms-win-security-kerberos", "secur32.dll"),
    ("ext-ms-win-security-slc", "advapi32.dll"),
    ("ext-ms-win-security-winscard", "advapi32.dll"),
    ("ext-ms-win-session-userinit", "userenv.dll"),
    ("ext-ms-win-session-usertoken", "wtsapi32.dll"),
    ("ext-ms-win-session-wininit", "wtsapi32.dll"),
    ("ext-ms-win-session-winsta", "wtsapi32.dll"),
    ("ext-ms-win-setupapi-classinstallers", "setupapi.dll"),
    ("ext-ms-win-setupapi-inf", "setupapi.dll"),
    ("ext-ms-win-setupapi-logging", "setupapi.dll"),
    ("ext-ms-win-shcore-scaling", "shcore.dll"),
    ("ext-ms-win-shell-comctl32-init", "comctl32.dll"),
    ("ext-ms-win-shell-comdlg32", "comdlg32.dll"),
    ("ext-ms-win-shell-directory", "shell32.dll"),
    ("ext-ms-win-shell-embeddedmode", "shell32.dll"),
    ("ext-ms-win-shell-exports-internal", "shell32.dll"),
    ("ext-ms-win-shell-fileplaceholder", "shell32.dll"),
    ("ext-ms-win-shell-ntshrui", "shell32.dll"),
    ("ext-ms-win-shell-propsys", "propsys.dll"),
    ("ext-ms-win-shell-shell32", "shell32.dll"),
    ("ext-ms-win-shell-shlwapi", "shlwapi.dll"),
    ("ext-ms-win-shell-shlwapi-ie", "shlwapi.dll"),
    ("ext-ms-win-shlwapi-shlwapi", "shlwapi.dll"),
    ("ext-ms-win-uxtheme-themes", "uxtheme.dll"),
    ("ext-ms-win-version-version", "version.dll"),
    ("ext-ms-win-winhttp-winhttp", "winhttp.dll"),
    ("ext-ms-win-wininet-wininet", "wininet.dll"),
    ("ext-ms-win-winmm-mci", "winmm.dll"),
    ("ext-ms-win-winmm-time", "winmm.dll"),
    ("ext-ms-win-ws2-ws2", "ws2_32.dll"),
    ("ext-ms-win-wtsapi32-wtsapi", "wtsapi32.dll"),
];

/// Built-in Schema v6 host-specific exceptions: `(contract_stem, importing_dll, host_dll)`.
pub const API_SET_SCHEMA_V6_HOST_EXCEPTIONS: &[(&str, &str, &str)] = &[
    ("api-ms-win-core-kernel32-legacy", "kernelbase.dll", "kernel32.dll"),
    ("api-ms-win-core-processthreads", "kernel32.dll", "kernelbase.dll"),
    ("api-ms-win-core-registry", "advapi32.dll", "kernelbase.dll"),
    ("api-ms-win-core-file", "kernel32.dll", "kernelbase.dll"),
    ("api-ms-win-core-memory", "kernel32.dll", "kernelbase.dll"),
    ("api-ms-win-core-synch", "kernel32.dll", "kernelbase.dll"),
    ("api-ms-win-core-heap", "kernel32.dll", "kernelbase.dll"),
    ("api-ms-win-core-com", "ole32.dll", "combase.dll"),
];

/// Returns the static Windows 7/8/10/11 API Set Schema v6 table.
pub fn schema_v6_table() -> &'static [(&'static str, &'static str)] {
    API_SET_SCHEMA_V6_TABLE
}

/// Looks up a built-in Schema v6 host exception for `(stem, parent_dll)`.
pub fn schema_v6_host_exception(stem: &str, parent_dll_norm: &str) -> Option<&'static str> {
    for &(contract, parent, host) in API_SET_SCHEMA_V6_HOST_EXCEPTIONS {
        if contract == stem && parent == parent_dll_norm {
            return Some(host);
        }
    }
    None
}

/// Resolves a stripped, lowercased API set stem (no `.dll`, no `-lX-Y-Z` suffix)
/// against the full Schema v6 table, falling back to structured prefix rules for
/// unlisted Windows 10/11 sub-contracts.
pub fn schema_v6_lookup(stem: &str) -> Option<&'static str> {
    // 1. Exact table lookup (covers all standard Win7/8/10/11 contracts).
    for &(contract, host) in API_SET_SCHEMA_V6_TABLE {
        if contract == stem {
            return Some(host);
        }
    }

    // 2. Structured prefix fallback for sub-contracts and newer Win11 revisions.
    if stem.starts_with("api-ms-win-crt-") {
        return Some("ucrtbase.dll");
    }

    if stem.starts_with("api-ms-win-base-") {
        return Some("advapi32.dll");
    }

    if let Some(rest) = stem.strip_prefix("api-ms-win-core-") {
        if rest.starts_with("com") || rest.starts_with("winrt") || rest.starts_with("marshal") {
            return Some("combase.dll");
        }
        if rest.starts_with("rtlsupport")
            || rest.starts_with("xstate")
            || rest.starts_with("ntdll")
            || rest.starts_with("apiquery")
        {
            return Some("ntdll.dll");
        }
        if rest.starts_with("shlwapi") || rest.starts_with("url") {
            return Some("shcore.dll");
        }
        if rest.starts_with("winsock") {
            return Some("ws2_32.dll");
        }
        if rest.starts_with("rpc") {
            return Some("rpcrt4.dll");
        }
        if rest.starts_with("kernel32-legacy")
            || rest.starts_with("kernel32-private")
            || rest.starts_with("sidebyside")
            || rest.starts_with("toolhelp")
            || rest.starts_with("atoms")
            || rest.starts_with("privateprofile")
            || rest.starts_with("perfcounters")
        {
            return Some("kernel32.dll");
        }
        return Some("kernelbase.dll");
    }

    if let Some(rest) = stem.strip_prefix("api-ms-win-security-") {
        if rest.starts_with("base") || rest.starts_with("appcontainer") {
            return Some("kernelbase.dll");
        }
        if rest.starts_with("sddl")
            || rest.starts_with("lsalookup")
            || rest.starts_with("lsapolicy")
            || rest.starts_with("capability")
            || rest.starts_with("audit")
            || rest.starts_with("credentials")
        {
            return Some("sechost.dll");
        }
        return Some("advapi32.dll");
    }

    if stem.starts_with("api-ms-win-service-") || stem.starts_with("api-ms-win-eventing-") {
        return Some("sechost.dll");
    }
    if stem.starts_with("api-ms-win-shcore-") {
        return Some("shcore.dll");
    }
    if stem.starts_with("api-ms-win-shell-") {
        return Some("shell32.dll");
    }
    if stem.starts_with("api-ms-win-shlwapi-") {
        return Some("shlwapi.dll");
    }
    if stem.starts_with("api-ms-win-gdi-") {
        return Some("gdi32.dll");
    }
    if stem.starts_with("api-ms-win-ntuser-") || stem.starts_with("api-ms-win-rtcore-ntuser-") {
        return Some("user32.dll");
    }
    if stem.starts_with("api-ms-win-ole32-") {
        return Some("ole32.dll");
    }
    if stem.starts_with("api-ms-win-com-") || stem.starts_with("api-ms-win-ro-") {
        return Some("combase.dll");
    }
    if stem.starts_with("api-ms-win-rpc-") {
        return Some("rpcrt4.dll");
    }
    if stem.starts_with("api-ms-win-networking-ws2") {
        return Some("ws2_32.dll");
    }
    if stem.starts_with("api-ms-win-networking-iphlpapi") {
        return Some("iphlpapi.dll");
    }
    if stem.starts_with("api-ms-win-networking-winhttp") {
        return Some("winhttp.dll");
    }
    if stem.starts_with("api-ms-win-networking-") {
        return Some("ws2_32.dll");
    }
    if stem.starts_with("api-ms-win-mm-") {
        return Some("winmm.dll");
    }
    if stem.starts_with("api-ms-win-power-") {
        return Some("powrprof.dll");
    }
    if stem.starts_with("api-ms-win-devices-") {
        return Some("cfgmgr32.dll");
    }
    if stem.starts_with("api-ms-win-appmodel-") {
        return Some("kernelbase.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-kernel32") {
        return Some("kernelbase.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-advapi32") {
        return Some("advapi32.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-user32") {
        return Some("user32.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-shlwapi") {
        return Some("shcore.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-ole32") {
        return Some("combase.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-shell32") {
        return Some("shell32.dll");
    }
    if stem.starts_with("api-ms-win-downlevel-version") {
        return Some("version.dll");
    }

    // Extension API Sets (ext-ms-win-*)
    if stem.starts_with("ext-ms-win-ntuser-")
        || stem.starts_with("ext-ms-win-user-")
        || stem.starts_with("ext-ms-win-rtcore-ntuser-")
    {
        return Some("user32.dll");
    }
    if stem.starts_with("ext-ms-win-gdi-") || stem.starts_with("ext-ms-win-rtcore-gdi-") {
        return Some("gdi32.dll");
    }
    if stem.starts_with("ext-ms-win-advapi32-") || stem.starts_with("ext-ms-win-security-") {
        return Some("advapi32.dll");
    }
    if stem.starts_with("ext-ms-win-shell-") {
        return Some("shell32.dll");
    }
    if stem.starts_with("ext-ms-win-shcore-") {
        return Some("shcore.dll");
    }
    if stem.starts_with("ext-ms-win-shlwapi-") {
        return Some("shlwapi.dll");
    }
    if stem.starts_with("ext-ms-win-oleaut32-") {
        return Some("oleaut32.dll");
    }
    if stem.starts_with("ext-ms-win-ole32-") {
        return Some("ole32.dll");
    }
    if stem.starts_with("ext-ms-win-com-") {
        return Some("combase.dll");
    }
    if stem.starts_with("ext-ms-win-rpc-") {
        return Some("rpcrt4.dll");
    }
    if stem.starts_with("ext-ms-win-ws2-") || stem.starts_with("ext-ms-win-networking-") {
        return Some("ws2_32.dll");
    }
    if stem.starts_with("ext-ms-win-kernel32-") {
        return Some("kernel32.dll");
    }
    if stem.starts_with("ext-ms-win-ntdll-") {
        return Some("ntdll.dll");
    }
    if stem.starts_with("ext-ms-win-sechost-") {
        return Some("sechost.dll");
    }
    if stem.starts_with("ext-ms-win-dwmapi-") {
        return Some("dwmapi.dll");
    }
    if stem.starts_with("ext-ms-win-uxtheme-") {
        return Some("uxtheme.dll");
    }
    if stem.starts_with("ext-ms-win-imm-") {
        return Some("imm32.dll");
    }
    if stem.starts_with("ext-ms-win-comctl32-") {
        return Some("comctl32.dll");
    }
    if stem.starts_with("ext-ms-win-comdlg32-") {
        return Some("comdlg32.dll");
    }
    if stem.starts_with("ext-ms-win-winmm-") {
        return Some("winmm.dll");
    }
    if stem.starts_with("ext-ms-win-setupapi-") {
        return Some("setupapi.dll");
    }
    if stem.starts_with("ext-ms-win-crypt32-") {
        return Some("crypt32.dll");
    }
    if stem.starts_with("ext-ms-win-bcrypt-") {
        return Some("bcrypt.dll");
    }
    if stem.starts_with("ext-ms-win-version-") {
        return Some("version.dll");
    }
    if stem.starts_with("ext-ms-win-wtsapi32-") {
        return Some("wtsapi32.dll");
    }
    if stem.starts_with("ext-ms-win-branding-") {
        return Some("winbrand.dll");
    }
    if stem.starts_with("ext-ms-win-cmd-") {
        return Some("cmdext.dll");
    }
    if stem.starts_with("ext-ms-win-appmodel-shellexecute") {
        return Some("shell32.dll");
    }
    if stem.starts_with("ext-ms-win-appmodel-") {
        return Some("kernelbase.dll");
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_windows_cmd_and_notepad_apisets() {
        assert_eq!(schema_v6_lookup("api-ms-win-base-util"), Some("advapi32.dll"));
        assert_eq!(schema_v6_lookup("api-ms-win-core-misc"), Some("kernelbase.dll"));
        assert_eq!(
            schema_v6_lookup("ext-ms-win-appmodel-shellexecute"),
            Some("shell32.dll")
        );
        assert_eq!(
            schema_v6_lookup("ext-ms-win-branding-winbrand"),
            Some("winbrand.dll")
        );
        assert_eq!(schema_v6_lookup("ext-ms-win-cmd-util"), Some("cmdext.dll"));
    }

    #[test]
    fn resolves_prefix_fallbacks_for_new_contracts() {
        assert_eq!(schema_v6_lookup("api-ms-win-base-future"), Some("advapi32.dll"));
        assert_eq!(
            schema_v6_lookup("ext-ms-win-branding-extended"),
            Some("winbrand.dll")
        );
        assert_eq!(schema_v6_lookup("ext-ms-win-cmd-ext"), Some("cmdext.dll"));
        assert_eq!(
            schema_v6_lookup("ext-ms-win-appmodel-state"),
            Some("kernelbase.dll")
        );
    }

    #[test]
    fn table_has_no_duplicate_contract_stems() {
        let mut seen = alloc::collections::BTreeSet::new();
        for &(contract, host) in API_SET_SCHEMA_V6_TABLE {
            assert!(
                seen.insert(contract),
                "duplicate api-set contract stem: {contract}"
            );
            assert!(
                host.ends_with(".dll"),
                "api-set host must end with .dll: {host}"
            );
        }
    }
}
