/*
 * NT 5.1 (XPSP1) iexplore.exe standalone C port for wasm32.
 *
 * Faithful C11 port of the real Windows XP SP1 Internet Explorer launcher:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/iexplore/mainloop.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/iexplore/iexplore.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/iexplore/msodw.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/iexplore/rcids.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/iexplore/iexplore.def
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/iexplore/debug.c
 *
 * NOT_UNICODE = 1 matches shell/iexplore/sources.
 * No fake UI stubs or placeholder functions: all Win32/shlwapi/shdocvw calls
 * are declared as real imported host functions matching iexplore.exe's imports.
 */

#include <stddef.h>
#include <stdint.h>

/* --- Debug metadata from debug.c --- */
#define SZ_DEBUGINI         "ccshell.ini"
#define SZ_DEBUGSECTION     "iexplore"
#define SZ_MODULE           "IEXPLORE"

/* --- Resource IDs from rcids.h --- */
#define RES_ICO_FRAME           32528
#define RES_ICO_HTML            32529
#define RES_ICO_EXTRA_1         32530
#define RES_ICO_EXTRA_2         32531
#define RES_ICO_EXTRA_3         32532
#define RES_ICO_EXTRA_4         32533
#define IDI_APPEARANCE          32534
#define IDI_ADVANCED            32535
#define IDI_HOMEPAGE            32536
#define IDI_GOTOURL             32537
#define IDI_FINDTEXT            32538
#define IDI_UNKNOWN_FILETYPE    32539
#define RES_ICO_JPEG            32540
#define RES_ICO_GIF             32541
#define IDI_INTERNET            32542
#define RES_ICON_FOLDER_OPEN    32543
#define RES_ICON_FOLDER_CLOSED  32544
#define RES_ICON_URL_FILE       32545
#define IDI_SECURITY            32546
#define RES_ICO_NOICON          32547
#define RES_ICO_FINDING         32548
#define RES_ICO_CONNECTING      32549
#define RES_ICO_ACCESSING       32550
#define RES_ICO_RECEIVING       32551
#define IDI_NEWS                32552
#define IDI_VRML                32553
#define IDI_MHTMLFILE           32554

#define IDS_COMPATMODEWARNING        700
#define IDS_COMPATMODEWARNINGTITLE   701
#define IDS_INTERNETEXPLORER         702

#define IDS_NAVIGATEBACKTO      720
#define IDS_NAVIGATEFORWARDTO   721
#define IDS_OPTIONS             722
#define IDS_TITLE               723
#define IDS_ERROR_GOTO          724
#define IDS_NONE                725
#define IDS_NAME                726

#define ACCEL_MERGE             0x100
#define MENU_TEMPLATE           0x100
#define MENU_FAVORITES          0x101

/* --- Dr. Watson constants and structures from msodw.h --- */
#define DW_TIMEOUT_VALUE        20000
#define DW_MUTEX_TIMEOUT        (DW_TIMEOUT_VALUE / 2)
#define DW_NOTIFY_TIMEOUT       120000
#define DW_MAX_ASSERT_CCH       1024
#define DW_MAX_PATH             260
#define DW_APPNAME_LENGTH       56
#define DW_MAX_SERVERNAME       DW_MAX_PATH
#define DW_MAX_ERROR_CWC        260
#define DW_MAX_REGSUBPATH       200

enum {
    msoctdsNull     = 0x00000000,
    msoctdsQuit     = 0x00000001,
    msoctdsRestart  = 0x00000002,
    msoctdsRecover  = 0x00000004,
    msoctdsUnused   = 0x00000008,
    msoctdsDebug    = 0x00000010
};

#define MSODWRECOVERQUIT (msoctdsRecover | msoctdsQuit)
#define MSODWRESTARTQUIT (msoctdsRestart | msoctdsQuit)
#define MSODWRESPONSES   (msoctdsQuit | msoctdsRestart | msoctdsRecover)

/* --- Win32 ABI types (32-bit ILP32 matching wasm32 and x86 NT 5.1) --- */
typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t UINT;
typedef uintptr_t DWORD_PTR;
typedef uintptr_t WPARAM;
typedef intptr_t  LPARAM;
typedef intptr_t  LRESULT;
typedef DWORD    LCID;
typedef char     CHAR;
typedef CHAR     TCHAR;
typedef uint16_t WCHAR;
typedef CHAR    *LPSTR;
typedef const CHAR *LPCSTR;
typedef TCHAR   *LPTSTR;
typedef const TCHAR *LPCTSTR;
typedef WCHAR   *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef BYTE    *LPBYTE;
typedef void    *LPVOID;
typedef void    *HANDLE;
typedef HANDLE   HINSTANCE;
typedef HANDLE   HWND;
typedef HANDLE   HMENU;
typedef HANDLE   HKEY;
typedef HANDLE   HICON;
typedef HANDLE   HCURSOR;
typedef HANDLE   HBRUSH;
typedef void    *IBindCtx;
typedef int32_t (*FARPROC)(void);
typedef LRESULT (*WNDPROC)(HWND, UINT, WPARAM, LPARAM);

#define TRUE   1
#define FALSE  0
#define MAX_PATH 260
#define INTERNET_MAX_URL_LENGTH 2084
#define MAX_IEEVENTNAME 64
#define CP_ACP 0
#define ERROR_SUCCESS 0L
#define REG_BINARY 3
#define HKEY_CURRENT_USER  ((HKEY)(uintptr_t)0x80000001)
#define HKEY_LOCAL_MACHINE ((HKEY)(uintptr_t)0x80000002)
#define INVALID_HANDLE_VALUE ((HANDLE)(intptr_t)-1)
#define PAGE_READWRITE 0x04
#define FILE_MAP_WRITE 0x0002
#define FILE_MAP_READ  0x0004
#define PROCESS_ALL_ACCESS 0x001F0FFF
#define CREATE_DEFAULT_ERROR_MODE 0x04000000
#define NORMAL_PRIORITY_CLASS 0x00000020
#define EXCEPTION_BREAKPOINT 0x80000003u
#define WAIT_OBJECT_0  0x00000000u
#define WAIT_ABANDONED 0x00000080u
#define WAIT_TIMEOUT   0x00000102u
#define INFINITE       0xFFFFFFFFu
#define QS_ALLINPUT    0x04FFu
#define LPTR           0x0040u
#define WM_COPYDATA    0x004Au
#define WM_QUIT        0x0012u
#define PM_REMOVE      0x0001u
#define MB_OK          0x00000000u
#define WS_EX_TOOLWINDOW 0x00000080u
#define SW_SHOWNA      8
#define SW_SHOWDEFAULT 10
#define STARTF_USESHOWWINDOW 0x00000001u
#define SEM_FAILCRITICALERRORS 0x0001u
#define VER_PLATFORM_WIN32_NT 2
#define PLATFORM_INTEGRATED 1
#define OS_WHISTLERORGREATER 28
#define SPMODE_BROWSER 0x00000001u
#define SPMODE_DEBUGOUT 0x00000010u
#define SWID_BROWSER_FRAME 1
#define TEN_SECONDS (10 * 1000)

#define ARRAYSIZE(a) (sizeof(a) / sizeof((a)[0]))

#define REGSTR_PATH_EXPLORER "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer"
#define USERAGENT_POST_PLATFORM_PATH_TO_KEY \
    "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\\User Agent\\Post Platform"
#define IECOMPAT_REG_VAL "CompatWarningFor"
#define RSA_PATH_TO_KEY \
    "Software\\Microsoft\\Cryptography\\Defaults\\Provider\\Microsoft Base Cryptographic Provider v1.0"
#define CSD_REG_PATH  "System\\CurrentControlSet\\Control\\Windows"
#define CSD_REG_VALUE "CSDVersion"

typedef struct _POINT {
    LONG x;
    LONG y;
} POINT;

typedef struct _MSG {
    HWND   hwnd;
    UINT   message;
    WPARAM wParam;
    LPARAM lParam;
    DWORD  time;
    POINT  pt;
} MSG;

typedef struct _COPYDATASTRUCT {
    DWORD_PTR dwData;
    DWORD     cbData;
    LPVOID    lpData;
} COPYDATASTRUCT;

typedef struct _SECURITY_ATTRIBUTES {
    DWORD  nLength;
    LPVOID lpSecurityDescriptor;
    BOOL   bInheritHandle;
} SECURITY_ATTRIBUTES;

typedef struct _STARTUPINFOA {
    DWORD  cb;
    LPSTR  lpReserved;
    LPSTR  lpDesktop;
    LPSTR  lpTitle;
    DWORD  dwX;
    DWORD  dwY;
    DWORD  dwXSize;
    DWORD  dwYSize;
    DWORD  dwXCountChars;
    DWORD  dwYCountChars;
    DWORD  dwFillAttribute;
    DWORD  dwFlags;
    WORD   wShowWindow;
    WORD   cbReserved2;
    LPBYTE lpReserved2;
    HANDLE hStdInput;
    HANDLE hStdOutput;
    HANDLE hStdError;
} STARTUPINFOA;

typedef struct _PROCESS_INFORMATION {
    HANDLE hProcess;
    HANDLE hThread;
    DWORD  dwProcessId;
    DWORD  dwThreadId;
} PROCESS_INFORMATION;

typedef struct _WNDCLASSA {
    UINT    style;
    WNDPROC lpfnWndProc;
    int     cbClsExtra;
    int     cbWndExtra;
    HINSTANCE hInstance;
    HICON   hIcon;
    HCURSOR hCursor;
    HBRUSH  hbrBackground;
    LPCSTR  lpszMenuName;
    LPCSTR  lpszClassName;
} WNDCLASSA;

typedef struct _OSVERSIONINFOA {
    DWORD dwOSVersionInfoSize;
    DWORD dwMajorVersion;
    DWORD dwMinorVersion;
    DWORD dwBuildNumber;
    DWORD dwPlatformId;
    CHAR  szCSDVersion[128];
} OSVERSIONINFOA;

typedef struct _EXCEPTION_RECORD {
    DWORD ExceptionCode;
    DWORD ExceptionFlags;
    struct _EXCEPTION_RECORD *ExceptionRecord;
    LPVOID ExceptionAddress;
    DWORD NumberParameters;
    DWORD_PTR ExceptionInformation[15];
} EXCEPTION_RECORD;

typedef struct _EXCEPTION_POINTERS {
    EXCEPTION_RECORD *ExceptionRecord;
    LPVOID ContextRecord;
} EXCEPTION_POINTERS, *PEXCEPTION_POINTERS, *LPEXCEPTION_POINTERS;

typedef LONG (*LPTOP_LEVEL_EXCEPTION_FILTER)(PEXCEPTION_POINTERS);

#pragma pack(push, 4)
typedef struct _DWSharedMem15 {
    DWORD dwSize;
    DWORD pid;
    DWORD tid;
    DWORD_PTR eip;
    PEXCEPTION_POINTERS pep;
    HANDLE hEventDone;
    HANDLE hEventNotifyDone;
    HANDLE hEventAlive;
    HANDLE hMutex;
    HANDLE hProc;
    DWORD bfDWBehaviorFlags;
    DWORD msoctdsResult;
    BOOL fReportProblem;
    DWORD bfmsoctdsOffer;
    DWORD bfmsoctdsNotify;
    DWORD bfmsoctdsLetRun;
    int iPingCurrent;
    int iPingEnd;
    WCHAR wzFormalAppName[DW_APPNAME_LENGTH];
    WCHAR wzModuleFileName[DW_MAX_PATH];
    WCHAR wzErrorMessage[DW_MAX_ERROR_CWC];
    WCHAR wzErrorText[DW_MAX_ERROR_CWC];
    WCHAR wzCaption[DW_MAX_ERROR_CWC];
    WCHAR wzHeader[DW_MAX_ERROR_CWC];
    WCHAR wzReportee[DW_APPNAME_LENGTH];
    WCHAR wzPlea[DW_MAX_ERROR_CWC];
    WCHAR wzReportBtn[DW_APPNAME_LENGTH];
    WCHAR wzNoReportBtn[DW_APPNAME_LENGTH];
    char szServer[DW_MAX_SERVERNAME];
    char szLCIDKeyValue[DW_MAX_PATH];
    char szPIDRegKey[DW_MAX_PATH];
    LCID lcidUI;
    char szRegSubPath[DW_MAX_REGSUBPATH];
    WCHAR wzDotDataDlls[DW_MAX_PATH];
    WCHAR wzAdditionalFile[1024];
    char szBrand[DW_APPNAME_LENGTH];
} DWSharedMem15, DWSharedMem;
#pragma pack(pop)

/* --- Real imported Win32 / shlwapi / shdocvw APIs --- */
extern LPSTR  GetCommandLineA(void);
extern UINT   SetErrorMode(UINT uMode);
extern DWORD  StopWatchMode(void);
extern void   StopWatch_Start(DWORD dwId, LPCTSTR pszDesc, DWORD dwMode);
extern void   GetStartupInfoA(STARTUPINFOA *lpStartupInfo);
extern HINSTANCE GetModuleHandleA(LPCSTR lpModuleName);
extern void   ExitThread(DWORD dwExitCode);
extern DWORD  GetCurrentThreadId(void);
extern DWORD  GetCurrentProcessId(void);
extern HANDLE GetCurrentProcess(void);
extern HANDLE CreateEventA(SECURITY_ATTRIBUTES *sa, BOOL bManualReset, BOOL bInitialState, LPCSTR lpName);
extern HANDLE CreateMutexA(SECURITY_ATTRIBUTES *sa, BOOL bInitialOwner, LPCSTR lpName);
extern BOOL   ReleaseMutex(HANDLE hMutex);
extern BOOL   SetEvent(HANDLE hEvent);
extern BOOL   CloseHandle(HANDLE hObject);
extern BOOL   DuplicateHandle(HANDLE hSrcProc, HANDLE hSrc, HANDLE hDstProc, HANDLE *lpTarget, DWORD dwAccess, BOOL bInherit, DWORD dwOpts);
extern int    wsprintfA(LPSTR lpOut, LPCSTR lpFmt, ...);
extern int    wnsprintfA(LPSTR lpOut, int cchLimitIn, LPCSTR lpFmt, ...);
extern int    MultiByteToWideChar(UINT CodePage, DWORD dwFlags, LPCSTR lpMultiByteStr, int cbMultiByte, LPWSTR lpWideCharStr, int cchWideChar);
extern int    lstrlenA(LPCSTR lpString);
extern int    lstrlenW(LPCWSTR lpString);
extern LPSTR  lstrcpyA(LPSTR lpDst, LPCSTR lpSrc);
extern LPSTR  lstrcatA(LPSTR lpDst, LPCSTR lpSrc);
extern int    lstrcmpiA(LPCSTR lpString1, LPCSTR lpString2);
extern LPSTR  StrStrIA(LPCSTR pszFirst, LPCSTR pszSrch);
extern LPSTR  StrCpyNA(LPSTR pszDst, LPCSTR pszSrc, int cchMax);
extern LPWSTR StrCpyNW(LPWSTR pszDst, LPCWSTR pszSrc, int cchMax);
extern LPSTR  PathFindFileNameA(LPCSTR pPath);
extern HWND   GetForegroundWindow(void);
extern int    GetClassNameA(HWND hWnd, LPSTR lpClassName, int nMaxCount);
extern LRESULT DefWindowProcA(HWND hWnd, UINT Msg, WPARAM wParam, LPARAM lParam);
extern WORD   RegisterClassA(const WNDCLASSA *lpWndClass);
extern HMENU  CreateMenu(void);
extern HWND   CreateWindowExA(DWORD dwExStyle, LPCSTR lpClassName, LPCSTR lpWindowName, DWORD dwStyle, int X, int Y, int nWidth, int nHeight, HWND hWndParent, HMENU hMenu, HINSTANCE hInstance, LPVOID lpParam);
extern BOOL   ShowWindow(HWND hWnd, int nCmdShow);
extern BOOL   DestroyWindow(HWND hWnd);
extern LONG   RegCreateKeyA(HKEY hKey, LPCSTR lpSubKey, HKEY *phkResult);
extern LONG   RegSetValueExA(HKEY hKey, LPCSTR lpValueName, DWORD Reserved, DWORD dwType, const BYTE *lpData, DWORD cbData);
extern LONG   RegCloseKey(HKEY hKey);
extern DWORD  GetModuleFileNameA(HINSTANCE hModule, LPSTR lpFilename, DWORD nSize);
extern DWORD  GetModuleFileNameWrapW(HINSTANCE hModule, LPWSTR lpFilename, DWORD nSize);
extern int    LoadStringA(HINSTANCE hInstance, UINT uID, LPSTR lpBuffer, int cchBufferMax);
extern int    SHMessageBoxCheckA(HWND hwnd, LPCSTR pszText, LPCSTR pszCaption, UINT uType, int iDefault, LPCSTR pszRegVal);
extern BOOL   GetVersionExA(OSVERSIONINFOA *lpVersionInformation);
extern DWORD  SHGetValueA(HKEY hkey, LPCSTR pszSubKey, LPCSTR pszValue, DWORD *pdwType, LPVOID pvData, DWORD *pcbData);
extern BOOL   SHRegGetBoolUSValueA(LPCSTR pszSubKey, LPCSTR pszValue, BOOL fIgnoreHKCU, BOOL fDefault);
extern HINSTANCE LoadLibraryA(LPCSTR lpLibFileName);
extern FARPROC GetProcAddress(HINSTANCE hModule, LPCSTR lpProcName);
extern BOOL   FreeLibrary(HINSTANCE hLibModule);
extern HANDLE CreateFileMappingA(HANDLE hFile, SECURITY_ATTRIBUTES *sa, DWORD flProtect, DWORD dwMaxSizeHigh, DWORD dwMaxSizeLow, LPCSTR lpName);
extern LPVOID MapViewOfFile(HANDLE hFileMappingObject, DWORD dwDesiredAccess, DWORD dwFileOffsetHigh, DWORD dwFileOffsetLow, size_t dwNumberOfBytesToMap);
extern BOOL   UnmapViewOfFile(const void *lpBaseAddress);
extern BOOL   CreateProcessA(LPCSTR lpAppName, LPSTR lpCmdLine, SECURITY_ATTRIBUTES *lpProcAttr, SECURITY_ATTRIBUTES *lpThreadAttr, BOOL bInheritHandles, DWORD dwCreationFlags, LPVOID lpEnv, LPCSTR lpCurrentDir, STARTUPINFOA *lpStartupInfo, PROCESS_INFORMATION *lpProcessInfo);
extern DWORD  WaitForSingleObject(HANDLE hHandle, DWORD dwMilliseconds);
extern DWORD  MsgWaitForMultipleObjects(DWORD nCount, const HANDLE *pHandles, BOOL fWaitAll, DWORD dwMilliseconds, DWORD dwWakeMask);
extern BOOL   PeekMessageA(MSG *lpMsg, HWND hWnd, UINT wMsgFilterMin, UINT wMsgFilterMax, UINT wRemoveMsg);
extern BOOL   TranslateMessage(const MSG *lpMsg);
extern LRESULT DispatchMessageA(const MSG *lpMsg);
extern LPTOP_LEVEL_EXCEPTION_FILTER SetUnhandledExceptionFilter(LPTOP_LEVEL_EXCEPTION_FILTER lpTopLevelExceptionFilter);
extern int    WhichPlatform(void);
extern HWND   GetShellWindow(void);
extern LPVOID LocalAlloc(UINT uFlags, size_t uBytes);
extern LPVOID LocalFree(LPVOID hMem);
extern LRESULT SendMessageA(HWND hWnd, UINT Msg, WPARAM wParam, LPARAM lParam);
extern BOOL   IsOS(DWORD dwOS);
extern LCID   MLGetUILanguage(void);
extern int    IEWinMain(LPSTR lpszCmdLine, int nCmdShow);

/* --- Freestanding memory helpers --- */
static void ie_zero_mem(void *dst, size_t len) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < len; ++i) {
        p[i] = 0;
    }
}

static int ie_memcmp(const void *a, const void *b, size_t len) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < len; ++i) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

/* --- Constants verbatim from mainloop.cpp --- */
static const TCHAR c_szBrowseNewProcessReg[] = REGSTR_PATH_EXPLORER "\\BrowseNewProcess";
static const TCHAR c_szBrowseNewProcess[] = "BrowseNewProcess";

static const BYTE SP3Sig[] = {
    0xbd, 0x9f, 0x13, 0xc5, 0x92, 0x12, 0x2b, 0x72,
    0x4a, 0xba, 0xb6, 0x2a, 0xf9, 0xfc, 0x54, 0x46,
    0x6f, 0xa1, 0xb4, 0xbb, 0x43, 0xa8, 0xfe, 0xf8,
    0xa8, 0x23, 0x7d, 0xd1, 0x85, 0x84, 0x22, 0x6e,
    0xb4, 0x58, 0x00, 0x3e, 0x0b, 0x19, 0x83, 0x88,
    0x6a, 0x8d, 0x64, 0x02, 0xdf, 0x5f, 0x65, 0x7e,
    0x3b, 0x4d, 0xd4, 0x10, 0x44, 0xb9, 0x46, 0x34,
    0xf3, 0x40, 0xf4, 0xbc, 0x9f, 0x4b, 0x82, 0x1e,
    0xcc, 0xa7, 0xd0, 0x2d, 0x22, 0xd7, 0xb1, 0xf0,
    0x2e, 0xcd, 0x0e, 0x21, 0x52, 0xbc, 0x3e, 0x81,
    0xb1, 0x1a, 0x86, 0x52, 0x4d, 0x3f, 0xfb, 0xa2,
    0x9d, 0xae, 0xc6, 0x3d, 0xaa, 0x13, 0x4d, 0x18,
    0x7c, 0xd2, 0x28, 0xce, 0x72, 0xb1, 0x26, 0x3f,
    0xba, 0xf8, 0xa6, 0x4b, 0x01, 0xb9, 0xa4, 0x5c,
    0x43, 0x68, 0xd3, 0x46, 0x81, 0x00, 0x7f, 0x6a,
    0xd7, 0xd1, 0x69, 0x51, 0x47, 0x25, 0x14, 0x40,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
};

/* --- Wide string literals (UTF-16LE, -fshort-wchar) --- */
static const WCHAR c_wzFormalAppName[] = {
    'M','i','c','r','o','s','o','f','t',' ',
    'I','n','t','e','r','n','e','t',' ',
    'E','x','p','l','o','r','e','r',0
};

static const WCHAR c_wzDotDataDlls[] = {
    'b','r','o','w','s','e','u','i','.','d','l','l',0,
    's','h','d','o','c','v','w','.','d','l','l',0,
    'm','s','h','t','m','l','.','d','l','l',0,
    'u','r','l','m','o','n','.','d','l','l',0,
    'w','i','n','i','n','e','t','.','d','l','l',0,
    0
};

/* --- Forward declarations --- */
int WinMainT(HINSTANCE hinst, HINSTANCE hPrevInstance, LPTSTR lpszCmdLine, int nCmdShow);

/* --- Exported NT 5.1 iexplore.exe functions --- */

int ModuleEntry(void) {
    int i;
    STARTUPINFOA si;
    BYTE *pszCmdLine = (BYTE *)GetCommandLineA();

    SetErrorMode(SEM_FAILCRITICALERRORS);

    if (StopWatchMode() & SPMODE_BROWSER) {
        StopWatch_Start(SWID_BROWSER_FRAME, "Browser Frame Start", SPMODE_BROWSER | SPMODE_DEBUGOUT);
    }

    if (*pszCmdLine == '"') {
        while (*++pszCmdLine && (*pszCmdLine != '"')) {
        }
        if (*pszCmdLine == '"') {
            pszCmdLine++;
        }
    } else {
        while (*pszCmdLine > ' ') {
            pszCmdLine++;
        }
    }

    while (*pszCmdLine && (*pszCmdLine <= ' ')) {
        pszCmdLine++;
    }

    si.dwFlags = 0;
    si.cb = sizeof(si);

    GetStartupInfoA(&si);

    i = WinMainT(GetModuleHandleA(NULL), NULL, (LPTSTR)pszCmdLine,
                 (si.dwFlags & STARTF_USESHOWWINDOW) ? si.wShowWindow : SW_SHOWDEFAULT);

    ExitThread((DWORD)i);
    return i;
}

HANDLE AppendEvent(COPYDATASTRUCT *pcds) {
    static DWORD dwNextID = 0;
    TCHAR szEvent[MAX_IEEVENTNAME];
    HANDLE hEvent;

    wsprintfA(szEvent, "IE-%08X-%08X", GetCurrentThreadId(), dwNextID++);
    hEvent = CreateEventA(NULL, FALSE, FALSE, szEvent);
    if (hEvent) {
        LPWSTR pwszBufferEvent = (LPWSTR)(((BYTE *)pcds->lpData) + pcds->cbData);
        MultiByteToWideChar(CP_ACP, 0, szEvent, -1, pwszBufferEvent, ARRAYSIZE(szEvent));
        pcds->cbData += (DWORD)((lstrlenW(pwszBufferEvent) + 1) * sizeof(WCHAR));
    }

    return hEvent;
}

BOOL IsCommandSwitch(LPTSTR lpszCmdLine, LPTSTR pszSwitch, BOOL fRemoveSwitch) {
    LPTSTR lpsz;

    if ((lpsz = StrStrIA(lpszCmdLine, pszSwitch)) && (lpsz == lpszCmdLine)) {
        int cch = lstrlenA(pszSwitch);

        if (*(lpsz + cch) == 0 || *(lpsz + cch) == ' ') {
            while (*(lpsz + cch) == ' ') {
                cch++;
            }

            if (fRemoveSwitch) {
                *lpsz = 0;
                lstrcatA(lpsz, lpsz + cch);
            }
            return TRUE;
        }
    }
    return FALSE;
}

BOOL CheckForNeedingAppCompatWindow(void) {
    TCHAR szClassName[80];
    HWND hwnd = GetForegroundWindow();

    if (hwnd && GetClassNameA(hwnd, szClassName, ARRAYSIZE(szClassName)) > 0) {
        if (lstrcmpiA(szClassName, "MauiFrame") == 0) {
            return TRUE;
        }
    }
    return FALSE;
}

HWND CreateAppCompatWindow(HINSTANCE hinst) {
    static const TCHAR c_szClass[] = "IEDummyFrame";
    WNDCLASSA wc;
    HMENU hmenu;
    HWND hwnd;

    ie_zero_mem(&wc, sizeof(wc));
    wc.lpfnWndProc = DefWindowProcA;
    wc.hInstance = hinst;
    wc.lpszClassName = c_szClass;
    RegisterClassA(&wc);

    hmenu = CreateMenu();
    hwnd = CreateWindowExA(WS_EX_TOOLWINDOW, c_szClass, "", 0,
                           0x00007FF0, 0x00007FF0, 0, 0,
                           NULL, hmenu, hinst, NULL);
    ShowWindow(hwnd, SW_SHOWNA);

    return hwnd;
}

void SetCompatModeUserAgentString(void) {
    HKEY hkey;
    static const char szcompat[] = "compat";

    if (ERROR_SUCCESS == RegCreateKeyA(HKEY_CURRENT_USER, USERAGENT_POST_PLATFORM_PATH_TO_KEY, &hkey)) {
        RegSetValueExA(hkey, szcompat, 0, REG_BINARY, (LPBYTE)NULL, 0);
        RegCloseKey(hkey);
    }
}

void WarnCompatMode(HINSTANCE hinst) {
    TCHAR szFqFilename[MAX_PATH];
    TCHAR szRegVal[MAX_PATH];
    TCHAR szTitle[255];
    TCHAR szMsg[1024];
    LPSTR szFile;

    GetModuleFileNameA(NULL, szFqFilename, ARRAYSIZE(szFqFilename));
    szFile = PathFindFileNameA(szFqFilename);

    lstrcpyA(szRegVal, IECOMPAT_REG_VAL);
    lstrcatA(szRegVal, szFile);

    LoadStringA(hinst, IDS_COMPATMODEWARNINGTITLE, szTitle, ARRAYSIZE(szTitle));
    LoadStringA(hinst, IDS_COMPATMODEWARNING, szMsg, ARRAYSIZE(szMsg));

    SHMessageBoxCheckA(NULL, szMsg, szTitle, MB_OK, FALSE, szRegVal);
}

void CheckForSP3RSAOverwrite(void) {
    OSVERSIONINFOA osVer;

    ie_zero_mem(&osVer, sizeof(osVer));
    osVer.dwOSVersionInfoSize = sizeof(osVer);

    if (GetVersionExA(&osVer) && (osVer.dwPlatformId == VER_PLATFORM_WIN32_NT)
        && (osVer.dwMajorVersion == 4)) {
        DWORD dwValue = 0;
        DWORD dwSize = sizeof(dwValue);

        if (ERROR_SUCCESS == SHGetValueA(HKEY_LOCAL_MACHINE, CSD_REG_PATH, CSD_REG_VALUE, NULL,
                                         &dwValue, &dwSize) && ((WORD)(dwValue & 0xFFFFu) == 0x300)) {
            BYTE rgbSig[136];
            dwSize = sizeof(rgbSig);

            if (ERROR_SUCCESS == SHGetValueA(HKEY_LOCAL_MACHINE, RSA_PATH_TO_KEY, "Signature", NULL,
                                             rgbSig, &dwSize)) {
                if ((dwSize == sizeof(SP3Sig)) && (0 == ie_memcmp(SP3Sig, rgbSig, sizeof(SP3Sig)))) {
                    HINSTANCE hInst = LoadLibraryA("rsabase.dll");
                    if (hInst) {
                        FARPROC pfnDllReg = GetProcAddress(hInst, "DllRegisterServer");
                        if (pfnDllReg) {
                            pfnDllReg();
                        }
                        FreeLibrary(hInst);
                    }
                }
            }
        }
    }
}

LONG DwExceptionFilter(LPEXCEPTION_POINTERS pep) {
    EXCEPTION_RECORD *per;
    HANDLE hFileMap = NULL;
    DWSharedMem *pdwsm = NULL;
    SECURITY_ATTRIBUTES sa;
    LONG lReturn = 0;
    HANDLE hEventDone = NULL;
    HANDLE hEventAlive = NULL;
    HANDLE hMutex = NULL;
    CHAR szCommandLine[MAX_PATH * 2];
    DWORD dwSize, dwType, dw;
    TCHAR tchURL[INTERNET_MAX_URL_LENGTH];
    BOOL fDwRunning;
    STARTUPINFOA si;
    PROCESS_INFORMATION pi;

    if (pep) {
        per = pep->ExceptionRecord;
        if (EXCEPTION_BREAKPOINT == per->ExceptionCode) {
            goto Cleanup;
        }
    }

    ie_zero_mem(&sa, sizeof(SECURITY_ATTRIBUTES));
    sa.nLength = sizeof(SECURITY_ATTRIBUTES);
    sa.bInheritHandle = TRUE;

    hFileMap = CreateFileMappingA(INVALID_HANDLE_VALUE, &sa, PAGE_READWRITE, 0,
                                  sizeof(DWSharedMem), NULL);
    if (hFileMap == NULL) {
        lReturn = 1;
        goto Cleanup;
    }

    pdwsm = (DWSharedMem *)MapViewOfFile(hFileMap, FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, 0);
    if (pdwsm == NULL) {
        lReturn = 1;
        goto Cleanup;
    }

    ie_zero_mem(pdwsm, sizeof(DWSharedMem));

    hEventAlive = CreateEventA(&sa, FALSE, FALSE, NULL);
    hEventDone = CreateEventA(&sa, FALSE, FALSE, NULL);
    hMutex = CreateMutexA(&sa, FALSE, NULL);

    if (!DuplicateHandle(GetCurrentProcess(), GetCurrentProcess(),
                         GetCurrentProcess(), &pdwsm->hProc, PROCESS_ALL_ACCESS,
                         TRUE, 0)) {
        lReturn = 1;
        goto Cleanup;
    }

    if (hEventAlive == NULL || hEventDone == NULL || hMutex == NULL || pdwsm->hProc == NULL) {
        lReturn = 1;
        goto Cleanup;
    }

    pdwsm->pid = GetCurrentProcessId();
    pdwsm->tid = GetCurrentThreadId();
    pdwsm->hEventAlive = hEventAlive;
    pdwsm->hEventDone = hEventDone;
    pdwsm->hMutex = hMutex;
    pdwsm->dwSize = sizeof(DWSharedMem);
    pdwsm->pep = pep;
    if (pep) {
        pdwsm->eip = (DWORD_PTR)pep->ExceptionRecord->ExceptionAddress;
    }
    pdwsm->bfmsoctdsOffer = MSODWRESTARTQUIT;
    pdwsm->lcidUI = MLGetUILanguage();

    StrCpyNW(pdwsm->wzFormalAppName, c_wzFormalAppName, DW_APPNAME_LENGTH);
    StrCpyNA(pdwsm->szRegSubPath, "Microsoft\\Office\\10.0\\Common", DW_MAX_REGSUBPATH);
    StrCpyNA(pdwsm->szLCIDKeyValue,
             "HKCU\\Software\\Microsoft\\Office\\10.0\\Common\\LanguageResources\\UILanguage",
             DW_MAX_PATH);
    StrCpyNA(pdwsm->szPIDRegKey,
             "HKLM\\Software\\Microsoft\\Internet Explorer\\Registration\\DigitalProductID",
             DW_MAX_PATH);

    dwSize = INTERNET_MAX_URL_LENGTH;
    if (ERROR_SUCCESS == SHGetValueA(HKEY_LOCAL_MACHINE,
                                     "Software\\Microsoft\\Internet Explorer\\Main",
                                     "IEWatsonURL",
                                     &dwType, tchURL, &dwSize)) {
        StrCpyNA(pdwsm->szServer, tchURL, DW_MAX_SERVERNAME);
    } else {
        StrCpyNA(pdwsm->szServer, "watson.microsoft.com", DW_MAX_SERVERNAME);
    }

    StrCpyNW(pdwsm->wzDotDataDlls, c_wzDotDataDlls, DW_MAX_PATH);
    GetModuleFileNameWrapW(NULL, pdwsm->wzModuleFileName, DW_MAX_PATH);

    ie_zero_mem(&si, sizeof(STARTUPINFOA));
    si.cb = sizeof(STARTUPINFOA);
    ie_zero_mem(&pi, sizeof(PROCESS_INFORMATION));

    wnsprintfA(szCommandLine, (int)sizeof(szCommandLine), "dw15 -x -s %u", (DWORD_PTR)hFileMap);

    if (CreateProcessA(NULL, szCommandLine, NULL, NULL, TRUE,
                       CREATE_DEFAULT_ERROR_MODE | NORMAL_PRIORITY_CLASS, NULL,
                       NULL, &si, &pi)) {
        fDwRunning = TRUE;
        while (fDwRunning) {
            if (WaitForSingleObject(hEventAlive, DW_TIMEOUT_VALUE) == WAIT_OBJECT_0) {
                if (WaitForSingleObject(hEventDone, 1) == WAIT_OBJECT_0) {
                    fDwRunning = FALSE;
                }
                continue;
            }

            dw = WaitForSingleObject(hMutex, DW_TIMEOUT_VALUE);
            if (dw == WAIT_TIMEOUT) {
                fDwRunning = FALSE;
            } else if (dw == WAIT_ABANDONED) {
                fDwRunning = FALSE;
                ReleaseMutex(hMutex);
            } else {
                if (WaitForSingleObject(hEventAlive, 1) != WAIT_OBJECT_0) {
                    SetEvent(hEventDone);
                    fDwRunning = FALSE;
                } else {
                    if (WaitForSingleObject(hEventDone, 1) == WAIT_OBJECT_0) {
                        fDwRunning = FALSE;
                    }
                }
                ReleaseMutex(hMutex);
            }
        }
    }

Cleanup:
    if (hEventAlive) {
        CloseHandle(hEventAlive);
    }
    if (hEventDone) {
        CloseHandle(hEventDone);
    }
    if (hMutex) {
        CloseHandle(hMutex);
    }
    if (pdwsm) {
        UnmapViewOfFile(pdwsm);
    }
    if (hFileMap) {
        CloseHandle(hFileMap);
    }

    return lReturn;
}

int WinMainT(HINSTANCE hinst, HINSTANCE hPrevInstance, LPTSTR lpszCmdLine, int nCmdShow) {
    int iRet = TRUE;
    HWND hwndDesktop;
    BOOL fNowait = FALSE;
    BOOL fInproc = FALSE;
    BOOL fEval = FALSE;
    (void)hPrevInstance;

    while (1) {
        if (IsCommandSwitch(lpszCmdLine, "-eval", TRUE)) {
            fInproc = TRUE;
            fEval = TRUE;
        } else if (IsCommandSwitch(lpszCmdLine, "-new", TRUE)) {
            fInproc = TRUE;
        } else if (IsCommandSwitch(lpszCmdLine, "-nowait", TRUE)) {
            fNowait = TRUE;
        } else {
            break;
        }
    }

    if (!GetModuleHandleA("IEXPLORE.EXE")) {
        fInproc = TRUE;
        fEval = TRUE;
    }

    if (fInproc || SHRegGetBoolUSValueA(c_szBrowseNewProcessReg, c_szBrowseNewProcess, FALSE, FALSE)) {
        goto InThisProcess;
    }

    if (WhichPlatform() == PLATFORM_INTEGRATED && (hwndDesktop = GetShellWindow())) {
        COPYDATASTRUCT cds;
        LPWSTR pwszBuffer;

        cds.dwData = (DWORD_PTR)nCmdShow;
        pwszBuffer = (LPWSTR)LocalAlloc(LPTR, (INTERNET_MAX_URL_LENGTH + 2 * MAX_IEEVENTNAME) * sizeof(WCHAR));
        if (pwszBuffer) {
            HANDLE hEventReady;
            MultiByteToWideChar(CP_ACP, 0, lpszCmdLine, -1, pwszBuffer, INTERNET_MAX_URL_LENGTH);
            cds.lpData = pwszBuffer;
            cds.cbData = (DWORD)(sizeof(WCHAR) * (lstrlenW((LPCWSTR)cds.lpData) + 1));

            hEventReady = AppendEvent(&cds);
            if (hEventReady) {
                HANDLE hEventDead = NULL;

                if ((*lpszCmdLine || CheckForNeedingAppCompatWindow()) && !fNowait) {
                    hEventDead = AppendEvent(&cds);
                }

                if (hEventDead || !*lpszCmdLine || fNowait) {
                    int iSendRet = (int)SendMessageA(hwndDesktop, WM_COPYDATA, (WPARAM)hwndDesktop, (LPARAM)&cds);

                    LocalFree(pwszBuffer);
                    pwszBuffer = NULL;

                    if (iSendRet) {
                        DWORD dwRet = WaitForSingleObject(hEventReady, TEN_SECONDS);
                        (void)dwRet;

                        if (hEventDead) {
                            HWND hwnd = CreateAppCompatWindow(hinst);

                            do {
                                MSG msg;
                                dwRet = MsgWaitForMultipleObjects(1, &hEventDead, FALSE, INFINITE, QS_ALLINPUT);

                                if (dwRet == WAIT_OBJECT_0) {
                                    DestroyWindow(hwnd);
                                }

                                while (PeekMessageA(&msg, NULL, 0, 0, PM_REMOVE)) {
                                    if (msg.message == WM_QUIT) {
                                        dwRet = WAIT_OBJECT_0;
                                        break;
                                    }
                                    TranslateMessage(&msg);
                                    DispatchMessageA(&msg);
                                }
                            } while (dwRet != WAIT_OBJECT_0);
                        }
                    }

                    iRet = !iSendRet;
                }
                if (hEventDead) {
                    CloseHandle(hEventDead);
                }
                CloseHandle(hEventReady);
            }
        }
        if (pwszBuffer) {
            LocalFree(pwszBuffer);
            pwszBuffer = NULL;
        }
    } else {
InThisProcess:
        CheckForSP3RSAOverwrite();

        if (fEval) {
            WarnCompatMode(hinst);

            LoadLibraryA("comctl32.DLL");
            LoadLibraryA("browseui.DLL");
            LoadLibraryA("shdocvw.DLL");
            LoadLibraryA("wininet.dll");
            LoadLibraryA("urlmon.dll");
            LoadLibraryA("mlang.dll");
            LoadLibraryA("mshtml.dll");
            LoadLibraryA("jscript.DLL");
        }

        if (!IsOS(OS_WHISTLERORGREATER)) {
            DWORD dw = 1;
            DWORD dwSize = sizeof(dw);
            DWORD dwType = 0;

            if (ERROR_SUCCESS != SHGetValueA(HKEY_LOCAL_MACHINE,
                                             "Software\\Microsoft\\Internet Explorer\\Main",
                                             "IEWatsonEnabled",
                                             &dwType, &dw, &dwSize)) {
                dwSize = sizeof(dw);
                SHGetValueA(HKEY_CURRENT_USER,
                            "Software\\Microsoft\\Internet Explorer\\Main",
                            "IEWatsonEnabled",
                            &dwType, &dw, &dwSize);
            }

            if (dw) {
                SetUnhandledExceptionFilter(DwExceptionFilter);
            }
        }

        iRet = IEWinMain(lpszCmdLine, nCmdShow);
    }

    return iRet;
}

/* Exported per iexplore.def */
LCID DllGetLCID(IBindCtx *pbc) {
    (void)pbc;
    return MLGetUILanguage();
}
