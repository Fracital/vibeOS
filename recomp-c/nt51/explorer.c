/*
 * NT 5.1 (Windows XP SP1) Explorer shell (explorer.exe) core structures,
 * taskbar/tray geometry, notification area table, band descriptors, and
 * wire-format validation helpers ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/explorer/cabinet.h:
 *       STICK_FIRST/LEFT/TOP/RIGHT/BOTTOM/LAST/MAX, STUCK_HORIZONTAL,
 *       IsValidSTUCKPLACE
 *   - shell/explorer/tray.h:
 *       TVSD_NULL/AUTOHIDE/TOPMOST/SMSMALLICONS/HIDECLOCK, TVSD, TVSD95,
 *       TVSDSIG_CURRENT, AH_OFF/ON/HIDING, TPF_*, APPBAR, TRAYVIEWOPTS
 *   - shell/explorer/tray.cpp:
 *       _AppBarSubtractRect, _AppBarQueryPos, _AppBarSetPos,
 *       _AppBarGetAutoHideBar, _AppBarSetAutoHideBar, _AppBarNew,
 *       _AppBarRemove, _GetDockedRect, _OnAppBarMessage
 *   - shell/explorer/taskband.cpp:
 *       GLOM_OLDEST, GLOM_BIGGEST, GLOM_SIZE, taskbar button layout & grouping
 *   - shell/explorer/traynot.h, trayitem.h:
 *       TNM_*, UID_CHEVRONBUTTON, TNUP_*, ICONSTATEFLAG (TIF_*),
 *       GIC_PROMOTED/DEMOTED/ALL
 *   - shell/explorer/trayclok.h, trayclok.cpp:
 *       WM_CALCMINSIZE, TCM_RESET, clock tick hour/minute tracking
 *   - shell/explorer/startmnu.h:
 *       SBM_CANCELMENU, SBM_REBUILDMENU
 *   - shell/inc/trayp.h:
 *       TBC_*, WMTRAY_*, TM_*
 *   - public/sdk/inc/shellapi.h, shell/published/inc/shellapi.w:
 *       ABM_*, ABN_*, ABS_*, ABE_*, ABE_MAX, NIM_*, NIF_*, NIS_*, NIN_*,
 *       NIIF_*, NOTIFYICON_VERSION, NI_SIGNATURE, APPBARDATA,
 *       APPBARDATA3264, TRAYAPPBARDATA, NOTIFYICONDATAA/W, TRAYNOTIFYDATAA/W
 *   - public/sdk/inc/shobjidl.h:
 *       DBIM_*, DBIMF_*, DBIF_VIEWMODE_*, DESKBANDINFO
 *
 * Freestanding wasm32 rules: zero imports, static storage for tables,
 * explicit byte loops instead of memcpy/memset, uint8_t/uint32_t ABI params,
 * plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / Shell base types (32-bit wire layout) ---- */

typedef int32_t  EXP_BOOL;
typedef int32_t  EXP_LONG;
typedef uint32_t EXP_DWORD;
typedef uint32_t EXP_UINT;
typedef uint32_t EXP_HWND32;
typedef uint32_t EXP_HICON32;
typedef uint16_t EXP_WCHAR;
typedef uint8_t  EXP_BYTE;

#define EXP_TRUE  1
#define EXP_FALSE 0

typedef struct _EXP_RECT {
    EXP_LONG left;
    EXP_LONG top;
    EXP_LONG right;
    EXP_LONG bottom;
} EXP_RECT;

typedef struct _EXP_SIZE {
    EXP_LONG cx;
    EXP_LONG cy;
} EXP_SIZE;

typedef struct _EXP_POINTL {
    EXP_LONG x;
    EXP_LONG y;
} EXP_POINTL;

typedef struct _EXP_GUID {
    EXP_DWORD Data1;
    uint16_t  Data2;
    uint16_t  Data3;
    EXP_BYTE  Data4[8];
} EXP_GUID;

/* ---- NT 5.1 constants from shellapi.h / shellapi.w / cabinet.h ---- */

#define EXP_WM_USER 0x0400u

/* ABM_* from public/sdk/inc/shellapi.h */
#define EXP_ABM_NEW              0x00000000u
#define EXP_ABM_REMOVE           0x00000001u
#define EXP_ABM_QUERYPOS         0x00000002u
#define EXP_ABM_SETPOS           0x00000003u
#define EXP_ABM_GETSTATE         0x00000004u
#define EXP_ABM_GETTASKBARPOS    0x00000005u
#define EXP_ABM_ACTIVATE         0x00000006u
#define EXP_ABM_GETAUTOHIDEBAR   0x00000007u
#define EXP_ABM_SETAUTOHIDEBAR   0x00000008u
#define EXP_ABM_WINDOWPOSCHANGED 0x00000009u
#define EXP_ABM_SETSTATE         0x0000000Au

/* ABN_* from public/sdk/inc/shellapi.h */
#define EXP_ABN_STATECHANGE      0x00000000u
#define EXP_ABN_POSCHANGED       0x00000001u
#define EXP_ABN_FULLSCREENAPP    0x00000002u
#define EXP_ABN_WINDOWARRANGE    0x00000003u

/* ABS_* from public/sdk/inc/shellapi.h */
#define EXP_ABS_AUTOHIDE         0x00000001u
#define EXP_ABS_ALWAYSONTOP      0x00000002u

/* ABE_* from public/sdk/inc/shellapi.h and shell/published/inc/shellapi.w */
#define EXP_ABE_LEFT             0u
#define EXP_ABE_TOP              1u
#define EXP_ABE_RIGHT            2u
#define EXP_ABE_BOTTOM           3u
#define EXP_ABE_MAX              4u

/* STUCK_HORIZONTAL from shell/explorer/cabinet.h */
#define EXP_STUCK_HORIZONTAL(x)  (((x) & 1u) != 0u)

/* TVSD_* from shell/explorer/tray.h */
#define EXP_TVSD_NULL            0x0000u
#define EXP_TVSD_AUTOHIDE        0x0001u
#define EXP_TVSD_TOPMOST         0x0002u
#define EXP_TVSD_SMSMALLICONS    0x0004u
#define EXP_TVSD_HIDECLOCK       0x0008u
#define EXP_TVSDSIG_CURRENT      (-1)

/* AH_* from shell/explorer/tray.h */
#define EXP_AH_OFF               0x00u
#define EXP_AH_ON                0x01u
#define EXP_AH_HIDING            0x02u

/* GLOM_* from shell/explorer/taskband.cpp */
#define EXP_GLOM_OLDEST          0u
#define EXP_GLOM_BIGGEST         1u
#define EXP_GLOM_SIZE            2u

/* NIM_* / NIF_* / NIS_* / NIN_* / NI_SIGNATURE from shellapi.h / shellapi.w */
#define EXP_NIM_ADD              0x00000000u
#define EXP_NIM_MODIFY           0x00000001u
#define EXP_NIM_DELETE           0x00000002u
#define EXP_NIM_SETFOCUS         0x00000003u
#define EXP_NIM_SETVERSION       0x00000004u
#define EXP_NOTIFYICON_VERSION   3u

#define EXP_NIF_MESSAGE          0x00000001u
#define EXP_NIF_ICON             0x00000002u
#define EXP_NIF_TIP              0x00000004u
#define EXP_NIF_STATE            0x00000008u
#define EXP_NIF_INFO             0x00000010u
#define EXP_NIF_GUID             0x00000020u

#define EXP_NIS_HIDDEN           0x00000001u
#define EXP_NIS_SHAREDICON       0x00000002u

#define EXP_NIN_SELECT           (EXP_WM_USER + 0u)
#define EXP_NINF_KEY             0x1u
#define EXP_NIN_KEYSELECT        (EXP_NIN_SELECT | EXP_NINF_KEY)
#define EXP_NIN_BALLOONSHOW      (EXP_WM_USER + 2u)
#define EXP_NIN_BALLOONHIDE      (EXP_WM_USER + 3u)
#define EXP_NIN_BALLOONTIMEOUT   (EXP_WM_USER + 4u)
#define EXP_NIN_BALLOONUSERCLICK (EXP_WM_USER + 5u)

#define EXP_NI_SIGNATURE         0x34753423u

/* TNUP_* and ICONSTATEFLAG (TIF_*) from shell/explorer/trayitem.h */
#define EXP_TNUP_AUTOMATIC       0u
#define EXP_TNUP_DEMOTED         1u
#define EXP_TNUP_PROMOTED        2u

#define EXP_TIF_HIDDEN           0u
#define EXP_TIF_DEMOTED          1u
#define EXP_TIF_STARTUPICON      2u
#define EXP_TIF_SHARED           3u
#define EXP_TIF_SHAREDICONSOURCE 4u
#define EXP_TIF_ONCEVISIBLE      5u
#define EXP_TIF_ITEMCLICKED      6u
#define EXP_TIF_ITEMSAMEICONMODIFY 7u

/* GIC_* from shell/explorer/trayitem.h */
#define EXP_GIC_PROMOTED         0u
#define EXP_GIC_DEMOTED          1u
#define EXP_GIC_ALL              2u

/* TNM_* from shell/explorer/traynot.h */
#define EXP_TNM_GETCLOCK         (EXP_WM_USER + 1u)
#define EXP_TNM_HIDECLOCK        (EXP_WM_USER + 2u)
#define EXP_TNM_TRAYHIDE         (EXP_WM_USER + 3u)
#define EXP_TNM_TRAYPOSCHANGED   (EXP_WM_USER + 4u)
#define EXP_TNM_SAVESTATE        (EXP_WM_USER + 8u)
#define EXP_TNM_NOTIFY           (EXP_WM_USER + 9u)
#define EXP_TNM_SHOWTRAYBALLOON  (EXP_WM_USER + 90u)

/* Tray clock messages from shell/explorer/trayclok.h */
#define EXP_WM_CALCMINSIZE       (EXP_WM_USER + 100u)
#define EXP_TCM_RESET            (EXP_WM_USER + 101u)

/* Start menu messages from shell/explorer/startmnu.h */
#define EXP_SBM_CANCELMENU       (EXP_WM_USER + 12u)
#define EXP_SBM_REBUILDMENU      (EXP_WM_USER + 13u)

/* Private tray messages from shell/inc/trayp.h */
#define EXP_TBC_SETACTIVEALT     (EXP_WM_USER + 50u)
#define EXP_TBC_MINIMIZEALL      (EXP_WM_USER + 53u)
#define EXP_TBC_BUTTONHEIGHT     (EXP_WM_USER + 62u)
#define EXP_TM_RELAYPOSCHANGED   (EXP_WM_USER + 0x150u)
#define EXP_TM_CHANGENOTIFY      (EXP_WM_USER + 0x151u)
#define EXP_TM_BRINGTOTOP        (EXP_WM_USER + 0x152u)
#define EXP_TM_GETHMONITOR       (EXP_WM_USER + 0x15Au)
#define EXP_TM_REFRESH           (EXP_WM_USER + 0x161u)
#define EXP_TM_DOTRAYPROPERTIES  (EXP_WM_USER + 0x163u)
#define EXP_TM_WORKSTATIONLOCKED (EXP_WM_USER + 0x181u)
#define EXP_TM_STARTMENUDISMISSED (EXP_WM_USER + 0x182u)
#define EXP_TM_SHOWTRAYBALLOON   (EXP_WM_USER + 0x190u)

/* DBIM_* / DBIMF_* / DBIF_* from public/sdk/inc/shobjidl.h */
#define EXP_DBIM_MINSIZE         0x0001u
#define EXP_DBIM_MAXSIZE         0x0002u
#define EXP_DBIM_INTEGRAL        0x0004u
#define EXP_DBIM_ACTUAL          0x0008u
#define EXP_DBIM_TITLE           0x0010u
#define EXP_DBIM_MODEFLAGS       0x0020u
#define EXP_DBIM_BKCOLOR         0x0040u

#define EXP_DBIMF_NORMAL         0x0000u
#define EXP_DBIMF_FIXED          0x0001u
#define EXP_DBIMF_FIXEDBMP       0x0004u
#define EXP_DBIMF_VARIABLEHEIGHT 0x0008u
#define EXP_DBIMF_UNDELETEABLE   0x0010u
#define EXP_DBIMF_DEBOSSED       0x0020u
#define EXP_DBIMF_BKCOLOR        0x0040u
#define EXP_DBIMF_USECHEVRON     0x0080u
#define EXP_DBIMF_BREAK          0x0100u
#define EXP_DBIMF_ADDTOFRONT     0x0200u
#define EXP_DBIMF_TOPALIGN       0x0400u

#define EXP_DBIF_VIEWMODE_NORMAL      0x0000u
#define EXP_DBIF_VIEWMODE_VERTICAL    0x0001u
#define EXP_DBIF_VIEWMODE_FLOATING    0x0002u
#define EXP_DBIF_VIEWMODE_TRANSPARENT 0x0004u

/* ---- Real NT 5.1 wire-format structs (32-bit x86 / wasm32 layout) ---- */

typedef struct _EXP_APPBARDATA {
    EXP_DWORD cbSize;
    EXP_HWND32 hWnd;
    EXP_UINT  uCallbackMessage;
    EXP_UINT  uEdge;
    EXP_RECT  rc;
    int32_t   lParam;
} EXP_APPBARDATA;

#pragma pack(push, 8)
typedef struct _EXP_APPBARDATA3264 {
    EXP_DWORD cbSize;
    EXP_DWORD dwWnd;
    EXP_UINT  uCallbackMessage;
    EXP_UINT  uEdge;
    EXP_RECT  rc;
    uint64_t  lParam;
} EXP_APPBARDATA3264;

typedef struct _EXP_TRAYAPPBARDATA {
    EXP_APPBARDATA3264 abd;
    EXP_DWORD dwMessage;
    EXP_DWORD hSharedABD;
    EXP_DWORD dwProcId;
} EXP_TRAYAPPBARDATA;
#pragma pack(pop)

typedef struct _EXP_NOTIFYICONDATAA {
    EXP_DWORD   cbSize;
    EXP_HWND32  hWnd;
    EXP_UINT    uID;
    EXP_UINT    uFlags;
    EXP_UINT    uCallbackMessage;
    EXP_HICON32 hIcon;
    uint8_t     szTip[128];
    EXP_DWORD   dwState;
    EXP_DWORD   dwStateMask;
    uint8_t     szInfo[256];
    EXP_UINT    uTimeoutOrVersion;
    uint8_t     szInfoTitle[64];
    EXP_DWORD   dwInfoFlags;
    EXP_GUID    guidItem;
} EXP_NOTIFYICONDATAA;

typedef struct _EXP_NOTIFYICONDATAW {
    EXP_DWORD   cbSize;
    EXP_HWND32  hWnd;
    EXP_UINT    uID;
    EXP_UINT    uFlags;
    EXP_UINT    uCallbackMessage;
    EXP_HICON32 hIcon;
    EXP_WCHAR   szTip[128];
    EXP_DWORD   dwState;
    EXP_DWORD   dwStateMask;
    EXP_WCHAR   szInfo[256];
    EXP_UINT    uTimeoutOrVersion;
    EXP_WCHAR   szInfoTitle[64];
    EXP_DWORD   dwInfoFlags;
    EXP_GUID    guidItem;
} EXP_NOTIFYICONDATAW;

typedef struct _EXP_TRAYNOTIFYDATAA_HEADER {
    EXP_DWORD dwSignature;
    EXP_DWORD dwMessage;
    EXP_NOTIFYICONDATAA nid;
} EXP_TRAYNOTIFYDATAA_HEADER;

typedef struct _EXP_TVSD {
    EXP_DWORD dwSize;
    EXP_LONG  lSignature;
    EXP_DWORD dwFlags;
    EXP_DWORD uStuckPlace;
    EXP_SIZE  sStuckWidths;
    EXP_RECT  rcLastStuck;
} EXP_TVSD;

#pragma pack(push, 8)
typedef struct _EXP_DESKBANDINFO {
    EXP_DWORD  dwMask;
    EXP_POINTL ptMinSize;
    EXP_POINTL ptMaxSize;
    EXP_POINTL ptIntegral;
    EXP_POINTL ptActual;
    EXP_WCHAR  wszTitle[256];
    EXP_DWORD  dwModeFlags;
    EXP_DWORD  crBkgnd;
} EXP_DESKBANDINFO;
#pragma pack(pop)

/* Compile-time layout checks matching NT 5.1 shellapi.h / shellapi.w / packchk. */
_Static_assert(sizeof(EXP_APPBARDATA) == 36u, "APPBARDATA size");
_Static_assert(sizeof(EXP_APPBARDATA3264) == 40u, "APPBARDATA3264 size");
_Static_assert(sizeof(EXP_TRAYAPPBARDATA) == 56u, "TRAYAPPBARDATA size");
_Static_assert(offsetof(EXP_NOTIFYICONDATAA, szTip) == 24u, "NIDA szTip offset");
_Static_assert(offsetof(EXP_NOTIFYICONDATAA, dwState) == 152u, "NIDA dwState offset");
_Static_assert(offsetof(EXP_NOTIFYICONDATAA, guidItem) == 488u, "NIDA V2 size");
_Static_assert(sizeof(EXP_NOTIFYICONDATAA) == 504u, "NIDA V3 size");
_Static_assert(offsetof(EXP_NOTIFYICONDATAW, guidItem) == 936u, "NIDW V2 size");
_Static_assert(sizeof(EXP_NOTIFYICONDATAW) == 952u, "NIDW V3 size");
_Static_assert(offsetof(EXP_TRAYNOTIFYDATAA_HEADER, nid) == 8u, "TRAYNOTIFYDATA nid offset");
_Static_assert(sizeof(EXP_TVSD) == 40u, "TVSD size");
_Static_assert(offsetof(EXP_DESKBANDINFO, dwModeFlags) == 548u, "DESKBANDINFO dwModeFlags");

/* ---- Freestanding byte helpers (no libc memcpy/memset imports) ---- */

static void exp_zero(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void exp_copy_rect(EXP_RECT *dst, const EXP_RECT *src) {
    dst->left = src->left;
    dst->top = src->top;
    dst->right = src->right;
    dst->bottom = src->bottom;
}

static EXP_LONG exp_clamp_long(EXP_LONG v, EXP_LONG lo, EXP_LONG hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

/* ---- Static module state ---- */

#define EXP_MAX_APPBARS      16u
#define EXP_MAX_TRAY_ICONS   64u
#define EXP_MAX_BANDS        16u
#define EXP_TRAY_DEFAULT_W   160u
#define EXP_TRAY_DEFAULT_H   30u
#define EXP_AUTOHIDE_SLIVER  2u

/* CTray state mirroring tray.h */
static EXP_RECT  g_screen_rc;
static EXP_RECT  g_tray_rc;
static EXP_RECT  g_work_rc;
static uint32_t  g_stuck_edge = EXP_ABE_BOTTOM;
static uint32_t  g_tray_state = EXP_ABS_ALWAYSONTOP;
static uint32_t  g_autohide_state = EXP_AH_OFF;
static uint32_t  g_autohide_bar[EXP_ABE_MAX];
static uint32_t  g_hide_clock = 0u;
static uint32_t  g_small_icons = 0u;

typedef struct _EXP_APPBAR_SLOT {
    uint32_t in_use;
    uint32_t hwnd;
    uint32_t callback_msg;
    uint32_t edge;
    EXP_RECT rc;
} EXP_APPBAR_SLOT;

static EXP_APPBAR_SLOT g_appbars[EXP_MAX_APPBARS];

/* Taskbar button layout output buffer (for zero-malloc JS reads) */
static uint32_t g_layout_out[8];

/* TrayNotify icon slot table mirroring CTrayItem in trayitem.h */
typedef struct _EXP_TRAY_ICON {
    uint32_t in_use;
    uint32_t hwnd;
    uint32_t uid;
    uint32_t callback_msg;
    uint32_t hicon;
    uint32_t dw_state;
    uint32_t item_flags;   /* bitmask of EXP_TIF_* */
    uint32_t user_pref;    /* EXP_TNUP_* */
    uint32_t version;
    uint32_t tip_hash;
    uint32_t info_flags;
} EXP_TRAY_ICON;

static EXP_TRAY_ICON g_tray_icons[EXP_MAX_TRAY_ICONS];
static uint32_t g_tray_icon_count = 0u;

/* Band descriptor table mirroring DESKBANDINFO / BandSite */
typedef struct _EXP_BAND_SLOT {
    uint32_t in_use;
    uint32_t band_id;
    uint32_t mode_flags;   /* EXP_DBIMF_* */
    uint32_t view_mode;    /* EXP_DBIF_VIEWMODE_* */
    uint32_t visible;
    uint32_t docked_edge;  /* EXP_ABE_* */
    EXP_SIZE min_size;
    EXP_SIZE max_size;
    EXP_SIZE ideal_size;
} EXP_BAND_SLOT;

static EXP_BAND_SLOT g_bands[EXP_MAX_BANDS];

/* Tray clock state mirroring CClockCtl in trayclok.cpp */
static uint32_t g_clock_last_hour = 0u;
static uint32_t g_clock_last_minute = 0u;
static uint32_t g_clock_running = 0u;
static uint32_t g_clock_clipped = 0u;
static uint32_t g_clock_reset_count = 0u;

/* Start menu state machine mirroring startmnu.h / trayp.h */
#define EXP_SM_CLOSED     0u
#define EXP_SM_OPEN       1u
#define EXP_SM_SUBMENU    2u
#define EXP_SM_REBUILDING 3u

static uint32_t g_start_state = EXP_SM_CLOSED;
static uint32_t g_start_submenu_depth = 0u;
static uint32_t g_start_rebuild_count = 0u;

/* Shared scratch buffer for rect/out exports */
static EXP_RECT g_out_rect;

/* ---- Internal helpers ---- */

static void exp_subtract_rect_edge(uint32_t edge, const EXP_RECT *bar, EXP_RECT *work) {
    /* Mirrors CTray::_AppBarSubtractRect in shell/explorer/tray.cpp. */
    switch (edge) {
    case EXP_ABE_TOP:
        if (bar->bottom > work->top) {
            work->top = bar->bottom;
        }
        break;
    case EXP_ABE_LEFT:
        if (bar->right > work->left) {
            work->left = bar->right;
        }
        break;
    case EXP_ABE_BOTTOM:
        if (bar->top < work->bottom) {
            work->bottom = bar->top;
        }
        break;
    case EXP_ABE_RIGHT:
        if (bar->left < work->right) {
            work->right = bar->left;
        }
        break;
    default:
        break;
    }
}

static void exp_compute_hidden_rect(const EXP_RECT *src, uint32_t edge, EXP_RECT *dst) {
    EXP_LONG w = src->right - src->left;
    EXP_LONG h = src->bottom - src->top;
    exp_copy_rect(dst, src);
    switch (edge) {
    case EXP_ABE_LEFT:
        dst->right = src->left + (EXP_LONG)EXP_AUTOHIDE_SLIVER;
        dst->left = dst->right - w;
        break;
    case EXP_ABE_TOP:
        dst->bottom = src->top + (EXP_LONG)EXP_AUTOHIDE_SLIVER;
        dst->top = dst->bottom - h;
        break;
    case EXP_ABE_RIGHT:
        dst->left = src->right - (EXP_LONG)EXP_AUTOHIDE_SLIVER;
        dst->right = dst->left + w;
        break;
    case EXP_ABE_BOTTOM:
        dst->top = src->bottom - (EXP_LONG)EXP_AUTOHIDE_SLIVER;
        dst->bottom = dst->top + h;
        break;
    default:
        break;
    }
}

static void exp_recompute_work_area(void) {
    uint32_t i;
    exp_copy_rect(&g_work_rc, &g_screen_rc);
    if ((g_tray_state & EXP_ABS_AUTOHIDE) == 0u) {
        exp_subtract_rect_edge(g_stuck_edge, &g_tray_rc, &g_work_rc);
    }
    for (i = 0u; i < EXP_MAX_APPBARS; i++) {
        if (g_appbars[i].in_use != 0u && g_appbars[i].edge < EXP_ABE_MAX) {
            exp_subtract_rect_edge(g_appbars[i].edge, &g_appbars[i].rc, &g_work_rc);
        }
    }
    if (g_work_rc.right < g_work_rc.left) {
        g_work_rc.right = g_work_rc.left;
    }
    if (g_work_rc.bottom < g_work_rc.top) {
        g_work_rc.bottom = g_work_rc.top;
    }
}

static int32_t exp_find_appbar(uint32_t hwnd) {
    uint32_t i;
    if (hwnd == 0u) return -1;
    for (i = 0u; i < EXP_MAX_APPBARS; i++) {
        if (g_appbars[i].in_use != 0u && g_appbars[i].hwnd == hwnd) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t exp_find_tray_icon(uint32_t hwnd, uint32_t uid) {
    uint32_t i;
    for (i = 0u; i < EXP_MAX_TRAY_ICONS; i++) {
        if (g_tray_icons[i].in_use != 0u &&
            g_tray_icons[i].hwnd == hwnd &&
            g_tray_icons[i].uid == uid) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t exp_find_band(uint32_t band_id) {
    uint32_t i;
    for (i = 0u; i < EXP_MAX_BANDS; i++) {
        if (g_bands[i].in_use != 0u && g_bands[i].band_id == band_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* ---- Exported state reset & buffer accessor ---- */

WASM_EXPORT void explorer_reset(void) {
    exp_zero(g_appbars, (uint32_t)sizeof(g_appbars));
    exp_zero(g_tray_icons, (uint32_t)sizeof(g_tray_icons));
    exp_zero(g_bands, (uint32_t)sizeof(g_bands));
    exp_zero(g_autohide_bar, (uint32_t)sizeof(g_autohide_bar));
    exp_zero(g_layout_out, (uint32_t)sizeof(g_layout_out));

    g_screen_rc.left = 0;
    g_screen_rc.top = 0;
    g_screen_rc.right = 1024;
    g_screen_rc.bottom = 768;

    g_stuck_edge = EXP_ABE_BOTTOM;
    g_tray_rc.left = 0;
    g_tray_rc.top = 738;
    g_tray_rc.right = 1024;
    g_tray_rc.bottom = 768;

    g_tray_state = EXP_ABS_ALWAYSONTOP;
    g_autohide_state = EXP_AH_OFF;
    g_hide_clock = 0u;
    g_small_icons = 0u;
    g_tray_icon_count = 0u;

    g_clock_last_hour = 0u;
    g_clock_last_minute = 0u;
    g_clock_running = 0u;
    g_clock_clipped = 0u;
    g_clock_reset_count = 0u;

    g_start_state = EXP_SM_CLOSED;
    g_start_submenu_depth = 0u;
    g_start_rebuild_count = 0u;

    exp_zero(&g_out_rect, (uint32_t)sizeof(g_out_rect));
    exp_recompute_work_area();
}

WASM_EXPORT uint32_t explorer_get_out_rect_ptr(void) {
    return (uint32_t)(uintptr_t)&g_out_rect;
}

WASM_EXPORT uint32_t explorer_get_layout_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_layout_out;
}

/* ---- Taskbar / CTray edge, state flags, appbar & work-area ---- */

WASM_EXPORT uint32_t explorer_is_valid_edge(uint32_t edge) {
    return (edge < EXP_ABE_MAX) ? 1u : 0u;
}

WASM_EXPORT uint32_t explorer_is_edge_horizontal(uint32_t edge) {
    if (edge >= EXP_ABE_MAX) return 0u;
    return EXP_STUCK_HORIZONTAL(edge) ? 1u : 0u;
}

WASM_EXPORT uint32_t explorer_set_screen_rect(
    int32_t left, int32_t top, int32_t right, int32_t bottom) {
    if (right <= left || bottom <= top) {
        return 0u;
    }
    g_screen_rc.left = left;
    g_screen_rc.top = top;
    g_screen_rc.right = right;
    g_screen_rc.bottom = bottom;
    exp_recompute_work_area();
    return 1u;
}

WASM_EXPORT uint32_t explorer_set_tray_rect(
    uint32_t edge, int32_t left, int32_t top, int32_t right, int32_t bottom) {
    if (edge >= EXP_ABE_MAX || right <= left || bottom <= top) {
        return 0u;
    }
    g_stuck_edge = edge;
    g_tray_rc.left = left;
    g_tray_rc.top = top;
    g_tray_rc.right = right;
    g_tray_rc.bottom = bottom;
    exp_recompute_work_area();
    return 1u;
}

WASM_EXPORT uint32_t explorer_get_tray_edge(void) {
    return g_stuck_edge;
}

WASM_EXPORT uint32_t explorer_set_tray_state(uint32_t state_flags) {
    uint32_t masked = state_flags & (EXP_ABS_AUTOHIDE | EXP_ABS_ALWAYSONTOP);
    g_tray_state = masked;
    if ((masked & EXP_ABS_AUTOHIDE) != 0u) {
        g_autohide_state = EXP_AH_ON;
    } else {
        g_autohide_state = EXP_AH_OFF;
    }
    exp_recompute_work_area();
    return g_tray_state;
}

WASM_EXPORT uint32_t explorer_get_tray_state(void) {
    return g_tray_state;
}

WASM_EXPORT uint32_t explorer_set_autohide_phase(uint32_t phase) {
    if ((phase & ~(EXP_AH_ON | EXP_AH_HIDING)) != 0u) return 0u;
    if ((g_tray_state & EXP_ABS_AUTOHIDE) == 0u && phase != EXP_AH_OFF) {
        return 0u;
    }
    g_autohide_state = phase;
    return 1u;
}

WASM_EXPORT uint32_t explorer_get_autohide_phase(void) {
    return g_autohide_state;
}

WASM_EXPORT uint32_t explorer_get_tvsd_flags(void) {
    uint32_t f = EXP_TVSD_NULL;
    if ((g_tray_state & EXP_ABS_AUTOHIDE) != 0u) f |= EXP_TVSD_AUTOHIDE;
    if ((g_tray_state & EXP_ABS_ALWAYSONTOP) != 0u) f |= EXP_TVSD_TOPMOST;
    if (g_small_icons != 0u) f |= EXP_TVSD_SMSMALLICONS;
    if (g_hide_clock != 0u) f |= EXP_TVSD_HIDECLOCK;
    return f;
}

WASM_EXPORT uint32_t explorer_apply_tvsd_flags(uint32_t tvsd_flags) {
    uint32_t state = 0u;
    if ((tvsd_flags & EXP_TVSD_AUTOHIDE) != 0u) state |= EXP_ABS_AUTOHIDE;
    if ((tvsd_flags & EXP_TVSD_TOPMOST) != 0u) state |= EXP_ABS_ALWAYSONTOP;
    g_small_icons = ((tvsd_flags & EXP_TVSD_SMSMALLICONS) != 0u) ? 1u : 0u;
    g_hide_clock = ((tvsd_flags & EXP_TVSD_HIDECLOCK) != 0u) ? 1u : 0u;
    return explorer_set_tray_state(state);
}

WASM_EXPORT uint32_t explorer_get_docked_rect(uint32_t apply_autohide) {
    if (apply_autohide != 0u &&
        (g_autohide_state & (EXP_AH_ON | EXP_AH_HIDING)) == (EXP_AH_ON | EXP_AH_HIDING)) {
        exp_compute_hidden_rect(&g_tray_rc, g_stuck_edge, &g_out_rect);
    } else {
        exp_copy_rect(&g_out_rect, &g_tray_rc);
    }
    return g_stuck_edge;
}

WASM_EXPORT uint32_t explorer_compute_work_area(
    int32_t scr_left, int32_t scr_top, int32_t scr_right, int32_t scr_bottom,
    int32_t tray_left, int32_t tray_top, int32_t tray_right, int32_t tray_bottom,
    uint32_t edge, uint32_t abs_state) {
    EXP_RECT tray;
    if (edge >= EXP_ABE_MAX || scr_right <= scr_left || scr_bottom <= scr_top) {
        return 0u;
    }
    g_out_rect.left = scr_left;
    g_out_rect.top = scr_top;
    g_out_rect.right = scr_right;
    g_out_rect.bottom = scr_bottom;
    tray.left = tray_left;
    tray.top = tray_top;
    tray.right = tray_right;
    tray.bottom = tray_bottom;
    if ((abs_state & EXP_ABS_AUTOHIDE) == 0u) {
        exp_subtract_rect_edge(edge, &tray, &g_out_rect);
    }
    if (g_out_rect.right < g_out_rect.left) g_out_rect.right = g_out_rect.left;
    if (g_out_rect.bottom < g_out_rect.top) g_out_rect.bottom = g_out_rect.top;
    return 1u;
}

WASM_EXPORT uint32_t explorer_get_work_area(void) {
    exp_recompute_work_area();
    exp_copy_rect(&g_out_rect, &g_work_rc);
    return 1u;
}

WASM_EXPORT int32_t explorer_get_out_rect_field(uint32_t index) {
    switch (index) {
    case 0u: return g_out_rect.left;
    case 1u: return g_out_rect.top;
    case 2u: return g_out_rect.right;
    case 3u: return g_out_rect.bottom;
    default: return 0;
    }
}

WASM_EXPORT uint32_t explorer_appbar_message(
    uint32_t msg, uint32_t hwnd, uint32_t callback_msg, uint32_t edge,
    int32_t left, int32_t top, int32_t right, int32_t bottom, uint32_t lparam) {
    int32_t idx;
    uint32_t i;

    switch (msg) {
    case EXP_ABM_NEW:
        if (hwnd == 0u || exp_find_appbar(hwnd) >= 0) return 0u;
        for (i = 0u; i < EXP_MAX_APPBARS; i++) {
            if (g_appbars[i].in_use == 0u) {
                g_appbars[i].in_use = 1u;
                g_appbars[i].hwnd = hwnd;
                g_appbars[i].callback_msg = callback_msg;
                g_appbars[i].edge = EXP_ABE_MAX;
                exp_zero(&g_appbars[i].rc, (uint32_t)sizeof(EXP_RECT));
                return 1u;
            }
        }
        return 0u;

    case EXP_ABM_REMOVE:
        idx = exp_find_appbar(hwnd);
        if (idx < 0) return 0u;
        for (i = 0u; i < EXP_ABE_MAX; i++) {
            if (g_autohide_bar[i] == hwnd) {
                g_autohide_bar[i] = 0u;
            }
        }
        exp_zero(&g_appbars[idx], (uint32_t)sizeof(EXP_APPBAR_SLOT));
        exp_recompute_work_area();
        return 1u;

    case EXP_ABM_QUERYPOS:
        if (edge >= EXP_ABE_MAX) return 0u;
        idx = exp_find_appbar(hwnd);
        if (idx < 0) return 0u;
        g_out_rect.left = left;
        g_out_rect.top = top;
        g_out_rect.right = right;
        g_out_rect.bottom = bottom;
        if ((g_tray_state & EXP_ABS_AUTOHIDE) == 0u) {
            exp_subtract_rect_edge(g_stuck_edge, &g_tray_rc, &g_out_rect);
        }
        for (i = 0u; i < EXP_MAX_APPBARS; i++) {
            if (g_appbars[i].in_use != 0u &&
                g_appbars[i].hwnd != hwnd &&
                g_appbars[i].edge < EXP_ABE_MAX) {
                uint32_t other_h = EXP_STUCK_HORIZONTAL(g_appbars[i].edge) ? 1u : 0u;
                uint32_t req_h = EXP_STUCK_HORIZONTAL(edge) ? 1u : 0u;
                if ((other_h != 0u && req_h == 0u) || g_appbars[i].edge == edge) {
                    exp_subtract_rect_edge(g_appbars[i].edge, &g_appbars[i].rc, &g_out_rect);
                }
            }
        }
        return 1u;

    case EXP_ABM_SETPOS:
        if (edge >= EXP_ABE_MAX) return 0u;
        idx = exp_find_appbar(hwnd);
        if (idx < 0) return 0u;
        g_appbars[idx].edge = edge;
        g_appbars[idx].rc.left = left;
        g_appbars[idx].rc.top = top;
        g_appbars[idx].rc.right = right;
        g_appbars[idx].rc.bottom = bottom;
        exp_copy_rect(&g_out_rect, &g_appbars[idx].rc);
        exp_recompute_work_area();
        return 1u;

    case EXP_ABM_GETSTATE:
        return g_tray_state;

    case EXP_ABM_SETSTATE:
        return explorer_set_tray_state(lparam);

    case EXP_ABM_GETTASKBARPOS:
        exp_copy_rect(&g_out_rect, &g_tray_rc);
        return g_stuck_edge;

    case EXP_ABM_GETAUTOHIDEBAR:
        if (edge >= EXP_ABE_MAX) return 0u;
        return g_autohide_bar[edge];

    case EXP_ABM_SETAUTOHIDEBAR:
        if (edge >= EXP_ABE_MAX) return 0u;
        if (lparam != 0u) {
            if (g_autohide_bar[edge] == 0u) {
                g_autohide_bar[edge] = hwnd;
            }
            return (g_autohide_bar[edge] == hwnd) ? 1u : 0u;
        }
        if (g_autohide_bar[edge] == hwnd) {
            g_autohide_bar[edge] = 0u;
        }
        return 1u;

    default:
        return 0u;
    }
}

/* ---- Taskbar button layout / packing / grouping / hit-test ---- */

/*
 * Computes horizontal taskbar button layout and writes results to g_layout_out:
 *   [0] button_width (px)
 *   [1] visible_slots
 *   [2] overflow (0 or 1)
 *   [3] should_group (0 or 1)
 *   [4] used_width (px)
 *   [5] gap (px)
 * Returns button_width.
 */
WASM_EXPORT uint32_t explorer_calc_button_layout(
    uint32_t available_width,
    uint32_t button_count,
    uint32_t min_button_width,
    uint32_t max_button_width,
    uint32_t gap,
    uint32_t glom_enabled,
    uint32_t glom_policy) {
    uint32_t width = 0u;
    uint32_t total_gaps;
    uint32_t usable;
    uint32_t max_slots;
    uint32_t overflow = 0u;
    uint32_t should_group = 0u;
    uint32_t visible = 0u;
    uint32_t used = 0u;

    if (min_button_width == 0u) min_button_width = 1u;
    if (max_button_width < min_button_width) max_button_width = min_button_width;

    if (button_count == 0u || available_width == 0u) {
        g_layout_out[0] = 0u;
        g_layout_out[1] = 0u;
        g_layout_out[2] = 0u;
        g_layout_out[3] = 0u;
        g_layout_out[4] = 0u;
        g_layout_out[5] = gap;
        return 0u;
    }

    total_gaps = (button_count > 1u) ? ((button_count - 1u) * gap) : 0u;
    usable = (available_width > total_gaps) ? (available_width - total_gaps) : 0u;
    width = usable / button_count;

    if (width > max_button_width) {
        width = max_button_width;
    } else if (width < min_button_width) {
        width = min_button_width;
        overflow = 1u;
    }

    max_slots = (available_width + gap) / (min_button_width + gap);
    if (max_slots == 0u) max_slots = 1u;

    if (button_count > max_slots) {
        overflow = 1u;
        visible = max_slots;
    } else {
        visible = button_count;
    }

    if (glom_enabled != 0u) {
        if (glom_policy >= EXP_GLOM_SIZE) {
            if (button_count >= glom_policy) {
                should_group = 1u;
            }
        } else if (overflow != 0u) {
            /* GLOM_OLDEST (0) or GLOM_BIGGEST (1) group on overflow. */
            should_group = 1u;
        }
    }

    used = (visible * width) + ((visible > 1u) ? ((visible - 1u) * gap) : 0u);
    if (used > available_width) used = available_width;

    g_layout_out[0] = width;
    g_layout_out[1] = visible;
    g_layout_out[2] = overflow;
    g_layout_out[3] = should_group;
    g_layout_out[4] = used;
    g_layout_out[5] = gap;
    return width;
}

WASM_EXPORT uint32_t explorer_get_layout_field(uint32_t index) {
    if (index >= 8u) return 0u;
    return g_layout_out[index];
}

WASM_EXPORT int32_t explorer_hittest_task_button(
    int32_t bar_origin_x,
    int32_t bar_origin_y,
    uint32_t button_width,
    uint32_t button_height,
    uint32_t gap,
    uint32_t button_count,
    int32_t hit_x,
    int32_t hit_y) {
    int32_t rel_x;
    int32_t rel_y;
    uint32_t stride;
    uint32_t idx;
    uint32_t offset_in_stride;

    if (button_count == 0u || button_width == 0u || button_height == 0u) {
        return -1;
    }
    rel_x = hit_x - bar_origin_x;
    rel_y = hit_y - bar_origin_y;
    if (rel_x < 0 || rel_y < 0 || rel_y >= (int32_t)button_height) {
        return -1;
    }
    stride = button_width + gap;
    idx = (uint32_t)rel_x / stride;
    offset_in_stride = (uint32_t)rel_x % stride;
    if (idx >= button_count || offset_in_stride >= button_width) {
        return -1;
    }
    return (int32_t)idx;
}

/* ---- Notification area (TrayNotify) icon slot table ---- */

WASM_EXPORT uint32_t explorer_hash_tooltip_ascii(uint32_t ptr, uint32_t max_len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t h = 2166136261u;
    uint32_t i;
    if (ptr == 0u) return 0u;
    for (i = 0u; i < max_len; i++) {
        uint8_t c = s[i];
        if (c == 0u) break;
        h ^= (uint32_t)c;
        h *= 16777619u;
    }
    return h;
}

WASM_EXPORT uint32_t explorer_hash_tooltip_utf16(uint32_t ptr, uint32_t max_chars) {
    const uint16_t *s = (const uint16_t *)(uintptr_t)ptr;
    uint32_t h = 2166136261u;
    uint32_t i;
    if (ptr == 0u) return 0u;
    for (i = 0u; i < max_chars; i++) {
        uint16_t c = s[i];
        if (c == 0u) break;
        h ^= (uint32_t)c;
        h *= 16777619u;
    }
    return h;
}

WASM_EXPORT int32_t explorer_tray_notify_find(uint32_t hwnd, uint32_t uid) {
    return exp_find_tray_icon(hwnd, uid);
}

WASM_EXPORT uint32_t explorer_tray_notify_op(
    uint32_t message,
    uint32_t hwnd,
    uint32_t uid,
    uint32_t flags,
    uint32_t callback_msg,
    uint32_t hicon,
    uint32_t dw_state,
    uint32_t dw_state_mask,
    uint32_t version_or_timeout,
    uint32_t tip_hash) {
    int32_t idx;
    uint32_t i;

    switch (message) {
    case EXP_NIM_ADD:
        if (exp_find_tray_icon(hwnd, uid) >= 0) {
            return 0u;
        }
        for (i = 0u; i < EXP_MAX_TRAY_ICONS; i++) {
            if (g_tray_icons[i].in_use == 0u) {
                EXP_TRAY_ICON *ti = &g_tray_icons[i];
                exp_zero(ti, (uint32_t)sizeof(EXP_TRAY_ICON));
                ti->in_use = 1u;
                ti->hwnd = hwnd;
                ti->uid = uid;
                ti->callback_msg = ((flags & EXP_NIF_MESSAGE) != 0u) ? callback_msg : 0u;
                ti->hicon = ((flags & EXP_NIF_ICON) != 0u) ? hicon : 0u;
                ti->tip_hash = ((flags & EXP_NIF_TIP) != 0u) ? tip_hash : 0u;
                if ((flags & EXP_NIF_STATE) != 0u) {
                    ti->dw_state = dw_state & dw_state_mask;
                    if ((ti->dw_state & EXP_NIS_HIDDEN) != 0u) {
                        ti->item_flags |= (1u << EXP_TIF_HIDDEN);
                    } else {
                        ti->item_flags |= (1u << EXP_TIF_ONCEVISIBLE);
                    }
                    if ((ti->dw_state & EXP_NIS_SHAREDICON) != 0u) {
                        ti->item_flags |= (1u << EXP_TIF_SHARED);
                    }
                } else {
                    ti->item_flags |= (1u << EXP_TIF_ONCEVISIBLE);
                }
                g_tray_icon_count++;
                return 1u;
            }
        }
        return 0u;

    case EXP_NIM_MODIFY:
        idx = exp_find_tray_icon(hwnd, uid);
        if (idx < 0) return 0u;
        if ((flags & EXP_NIF_MESSAGE) != 0u) {
            g_tray_icons[idx].callback_msg = callback_msg;
        }
        if ((flags & EXP_NIF_ICON) != 0u) {
            if (g_tray_icons[idx].hicon == hicon) {
                g_tray_icons[idx].item_flags |= (1u << EXP_TIF_ITEMSAMEICONMODIFY);
            } else {
                g_tray_icons[idx].item_flags &= ~(1u << EXP_TIF_ITEMSAMEICONMODIFY);
            }
            g_tray_icons[idx].hicon = hicon;
        }
        if ((flags & EXP_NIF_TIP) != 0u) {
            g_tray_icons[idx].tip_hash = tip_hash;
        }
        if ((flags & EXP_NIF_STATE) != 0u) {
            g_tray_icons[idx].dw_state =
                (g_tray_icons[idx].dw_state & ~dw_state_mask) |
                (dw_state & dw_state_mask);
            if ((g_tray_icons[idx].dw_state & EXP_NIS_HIDDEN) != 0u) {
                g_tray_icons[idx].item_flags |= (1u << EXP_TIF_HIDDEN);
            } else {
                g_tray_icons[idx].item_flags &= ~(1u << EXP_TIF_HIDDEN);
                g_tray_icons[idx].item_flags |= (1u << EXP_TIF_ONCEVISIBLE);
            }
            if ((g_tray_icons[idx].dw_state & EXP_NIS_SHAREDICON) != 0u) {
                g_tray_icons[idx].item_flags |= (1u << EXP_TIF_SHARED);
            } else {
                g_tray_icons[idx].item_flags &= ~(1u << EXP_TIF_SHARED);
            }
        }
        return 1u;

    case EXP_NIM_DELETE:
        idx = exp_find_tray_icon(hwnd, uid);
        if (idx < 0) return 0u;
        exp_zero(&g_tray_icons[idx], (uint32_t)sizeof(EXP_TRAY_ICON));
        if (g_tray_icon_count > 0u) g_tray_icon_count--;
        return 1u;

    case EXP_NIM_SETFOCUS:
        idx = exp_find_tray_icon(hwnd, uid);
        if (idx < 0) return 0u;
        return 1u;

    case EXP_NIM_SETVERSION:
        idx = exp_find_tray_icon(hwnd, uid);
        if (idx < 0) return 0u;
        if (version_or_timeout > EXP_NOTIFYICON_VERSION) return 0u;
        g_tray_icons[idx].version = version_or_timeout;
        return 1u;

    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t explorer_tray_notify_set_pref(uint32_t hwnd, uint32_t uid, uint32_t pref) {
    int32_t idx = exp_find_tray_icon(hwnd, uid);
    if (idx < 0 || pref > EXP_TNUP_PROMOTED) return 0u;
    g_tray_icons[idx].user_pref = pref;
    if (pref == EXP_TNUP_DEMOTED) {
        g_tray_icons[idx].item_flags |= (1u << EXP_TIF_DEMOTED);
    } else if (pref == EXP_TNUP_PROMOTED) {
        g_tray_icons[idx].item_flags &= ~(1u << EXP_TIF_DEMOTED);
    }
    return 1u;
}

WASM_EXPORT uint32_t explorer_tray_notify_get_field(int32_t slot, uint32_t field) {
    if (slot < 0 || (uint32_t)slot >= EXP_MAX_TRAY_ICONS) return 0u;
    if (g_tray_icons[slot].in_use == 0u) return 0u;
    switch (field) {
    case 0u: return g_tray_icons[slot].hwnd;
    case 1u: return g_tray_icons[slot].uid;
    case 2u: return g_tray_icons[slot].callback_msg;
    case 3u: return g_tray_icons[slot].hicon;
    case 4u: return g_tray_icons[slot].dw_state;
    case 5u: return g_tray_icons[slot].item_flags;
    case 6u: return g_tray_icons[slot].user_pref;
    case 7u: return g_tray_icons[slot].version;
    case 8u: return g_tray_icons[slot].tip_hash;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t explorer_tray_notify_count(uint32_t gic_mode) {
    uint32_t i;
    uint32_t c = 0u;
    if (gic_mode == EXP_GIC_ALL) {
        return g_tray_icon_count;
    }
    for (i = 0u; i < EXP_MAX_TRAY_ICONS; i++) {
        if (g_tray_icons[i].in_use != 0u &&
            (g_tray_icons[i].item_flags & (1u << EXP_TIF_HIDDEN)) == 0u) {
            uint32_t demoted = (g_tray_icons[i].item_flags & (1u << EXP_TIF_DEMOTED)) != 0u;
            if (gic_mode == EXP_GIC_DEMOTED && demoted) c++;
            if (gic_mode == EXP_GIC_PROMOTED && !demoted) c++;
        }
    }
    return c;
}

WASM_EXPORT uint32_t explorer_tray_icon_rect(
    int32_t area_left, int32_t area_top,
    uint32_t icon_size, uint32_t padding,
    uint32_t slot_index, uint32_t columns, uint32_t horizontal) {
    uint32_t step;
    uint32_t col;
    uint32_t row;

    if (icon_size == 0u) icon_size = 16u;
    step = icon_size + padding;
    if (horizontal != 0u) {
        col = slot_index;
        row = 0u;
    } else {
        if (columns == 0u) columns = 1u;
        col = slot_index % columns;
        row = slot_index / columns;
    }
    g_out_rect.left = area_left + (EXP_LONG)(col * step);
    g_out_rect.top = area_top + (EXP_LONG)(row * step);
    g_out_rect.right = g_out_rect.left + (EXP_LONG)icon_size;
    g_out_rect.bottom = g_out_rect.top + (EXP_LONG)icon_size;
    return 1u;
}

/* ---- Band descriptor table (DESKBANDINFO / BandSite) ---- */

WASM_EXPORT uint32_t explorer_band_register(
    uint32_t band_id,
    uint32_t mode_flags,
    uint32_t view_mode,
    int32_t min_cx, int32_t min_cy,
    int32_t ideal_cx, int32_t ideal_cy,
    uint32_t visible,
    uint32_t docked_edge) {
    int32_t idx;
    uint32_t i;

    if (docked_edge >= EXP_ABE_MAX) return 0u;
    idx = exp_find_band(band_id);
    if (idx < 0) {
        for (i = 0u; i < EXP_MAX_BANDS; i++) {
            if (g_bands[i].in_use == 0u) {
                idx = (int32_t)i;
                break;
            }
        }
    }
    if (idx < 0) return 0u;

    g_bands[idx].in_use = 1u;
    g_bands[idx].band_id = band_id;
    g_bands[idx].mode_flags = mode_flags;
    g_bands[idx].view_mode = view_mode;
    g_bands[idx].visible = (visible != 0u) ? 1u : 0u;
    g_bands[idx].docked_edge = docked_edge;
    g_bands[idx].min_size.cx = (min_cx < 0) ? 0 : min_cx;
    g_bands[idx].min_size.cy = (min_cy < 0) ? 0 : min_cy;
    g_bands[idx].max_size.cx = -1;
    g_bands[idx].max_size.cy = -1;
    g_bands[idx].ideal_size.cx = exp_clamp_long(ideal_cx, g_bands[idx].min_size.cx, 32767);
    g_bands[idx].ideal_size.cy = exp_clamp_long(ideal_cy, g_bands[idx].min_size.cy, 32767);
    return 1u;
}

WASM_EXPORT uint32_t explorer_band_remove(uint32_t band_id) {
    int32_t idx = exp_find_band(band_id);
    if (idx < 0) return 0u;
    exp_zero(&g_bands[idx], (uint32_t)sizeof(EXP_BAND_SLOT));
    return 1u;
}

WASM_EXPORT uint32_t explorer_band_set_visible(uint32_t band_id, uint32_t visible) {
    int32_t idx = exp_find_band(band_id);
    if (idx < 0) return 0u;
    g_bands[idx].visible = (visible != 0u) ? 1u : 0u;
    return 1u;
}

WASM_EXPORT uint32_t explorer_band_get_field(uint32_t band_id, uint32_t field) {
    int32_t idx = exp_find_band(band_id);
    if (idx < 0) return 0u;
    switch (field) {
    case 0u: return g_bands[idx].band_id;
    case 1u: return g_bands[idx].mode_flags;
    case 2u: return g_bands[idx].view_mode;
    case 3u: return g_bands[idx].visible;
    case 4u: return g_bands[idx].docked_edge;
    case 5u: return (uint32_t)g_bands[idx].min_size.cx;
    case 6u: return (uint32_t)g_bands[idx].min_size.cy;
    case 7u: return (uint32_t)g_bands[idx].ideal_size.cx;
    case 8u: return (uint32_t)g_bands[idx].ideal_size.cy;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t explorer_band_count_visible(void) {
    uint32_t i;
    uint32_t c = 0u;
    for (i = 0u; i < EXP_MAX_BANDS; i++) {
        if (g_bands[i].in_use != 0u && g_bands[i].visible != 0u) {
            c++;
        }
    }
    return c;
}

/* ---- Tray clock & Start menu state machines ---- */

WASM_EXPORT uint32_t explorer_clock_update(uint32_t hour, uint32_t minute, uint32_t msg) {
    uint32_t changed = 0u;
    if (msg == EXP_TCM_RESET) {
        g_clock_reset_count++;
        g_clock_last_hour = hour % 24u;
        g_clock_last_minute = minute % 60u;
        return 2u;
    }
    hour %= 24u;
    minute %= 60u;
    if (g_clock_last_hour != hour || g_clock_last_minute != minute) {
        g_clock_last_hour = hour;
        g_clock_last_minute = minute;
        changed = 1u;
    }
    g_clock_running = 1u;
    return changed;
}

WASM_EXPORT uint32_t explorer_clock_get_state(uint32_t field) {
    switch (field) {
    case 0u: return g_clock_last_hour;
    case 1u: return g_clock_last_minute;
    case 2u: return g_clock_running;
    case 3u: return g_clock_clipped;
    case 4u: return g_clock_reset_count;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t explorer_start_menu_transition(uint32_t event_code) {
    /*
     * event_code:
     *   0 = open / toggle Start menu
     *   1 = open submenu
     *   2 = close submenu
     *   3 = SBM_CANCELMENU / TM_STARTMENUDISMISSED
     *   4 = SBM_REBUILDMENU
     */
    switch (event_code) {
    case 0u:
        if (g_start_state == EXP_SM_CLOSED) {
            g_start_state = EXP_SM_OPEN;
            g_start_submenu_depth = 0u;
        } else {
            g_start_state = EXP_SM_CLOSED;
            g_start_submenu_depth = 0u;
        }
        break;
    case 1u:
        if (g_start_state == EXP_SM_OPEN || g_start_state == EXP_SM_SUBMENU) {
            g_start_state = EXP_SM_SUBMENU;
            if (g_start_submenu_depth < 16u) g_start_submenu_depth++;
        }
        break;
    case 2u:
        if (g_start_state == EXP_SM_SUBMENU) {
            if (g_start_submenu_depth > 0u) g_start_submenu_depth--;
            if (g_start_submenu_depth == 0u) g_start_state = EXP_SM_OPEN;
        }
        break;
    case 3u:
        g_start_state = EXP_SM_CLOSED;
        g_start_submenu_depth = 0u;
        break;
    case 4u:
        g_start_rebuild_count++;
        if (g_start_state != EXP_SM_CLOSED) {
            g_start_state = EXP_SM_REBUILDING;
            g_start_submenu_depth = 0u;
        }
        break;
    default:
        break;
    }
    return g_start_state;
}

WASM_EXPORT uint32_t explorer_start_menu_get_state(uint32_t field) {
    switch (field) {
    case 0u: return g_start_state;
    case 1u: return g_start_submenu_depth;
    case 2u: return g_start_rebuild_count;
    default: return 0u;
    }
}

/* ---- NT 5.1 wire / struct offset validation helpers ---- */

WASM_EXPORT uint32_t explorer_struct_size(uint32_t which) {
    switch (which) {
    case 0u: return (uint32_t)sizeof(EXP_APPBARDATA);       /* 36 */
    case 1u: return (uint32_t)sizeof(EXP_APPBARDATA3264);   /* 40 */
    case 2u: return (uint32_t)sizeof(EXP_TRAYAPPBARDATA);   /* 56 */
    case 3u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAA, szTip[64]); /* V1: 88 */
    case 4u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAA, guidItem);  /* V2: 488 */
    case 5u: return (uint32_t)sizeof(EXP_NOTIFYICONDATAA);  /* V3: 504 */
    case 6u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAW, szTip[64]); /* V1: 152 */
    case 7u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAW, guidItem);  /* V2: 936 */
    case 8u: return (uint32_t)sizeof(EXP_NOTIFYICONDATAW);  /* V3: 952 */
    case 9u: return 8u + (uint32_t)offsetof(EXP_NOTIFYICONDATAA, guidItem); /* TRAYNOTIFYDATAA V2: 496 */
    case 10u: return (uint32_t)sizeof(EXP_TVSD);            /* 40 */
    case 11u: return (uint32_t)sizeof(EXP_DESKBANDINFO);    /* 556 */
    default: return 0u;
    }
}

WASM_EXPORT uint32_t explorer_struct_offset(uint32_t struct_id, uint32_t field_id) {
    if (struct_id == 0u) { /* APPBARDATA */
        switch (field_id) {
        case 0u: return (uint32_t)offsetof(EXP_APPBARDATA, cbSize);
        case 1u: return (uint32_t)offsetof(EXP_APPBARDATA, hWnd);
        case 2u: return (uint32_t)offsetof(EXP_APPBARDATA, uCallbackMessage);
        case 3u: return (uint32_t)offsetof(EXP_APPBARDATA, uEdge);
        case 4u: return (uint32_t)offsetof(EXP_APPBARDATA, rc);
        case 5u: return (uint32_t)offsetof(EXP_APPBARDATA, lParam);
        default: return 0xFFFFFFFFu;
        }
    }
    if (struct_id == 1u) { /* TRAYNOTIFYDATA header + NOTIFYICONDATAA */
        switch (field_id) {
        case 0u: return (uint32_t)offsetof(EXP_TRAYNOTIFYDATAA_HEADER, dwSignature);
        case 1u: return (uint32_t)offsetof(EXP_TRAYNOTIFYDATAA_HEADER, dwMessage);
        case 2u: return (uint32_t)offsetof(EXP_TRAYNOTIFYDATAA_HEADER, nid);
        case 3u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAA, dwState);
        case 4u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAA, szInfo);
        case 5u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAA, uTimeoutOrVersion);
        case 6u: return (uint32_t)offsetof(EXP_NOTIFYICONDATAA, guidItem);
        default: return 0xFFFFFFFFu;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t explorer_validate_appbar_data(uint32_t cb_size, uint32_t u_edge) {
    if (cb_size != (uint32_t)sizeof(EXP_APPBARDATA) &&
        cb_size != (uint32_t)sizeof(EXP_APPBARDATA3264)) {
        return 0u;
    }
    if (u_edge >= EXP_ABE_MAX) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t explorer_validate_tray_notify_header(
    uint32_t signature, uint32_t dw_message, uint32_t nid_cb_size) {
    if (signature != EXP_NI_SIGNATURE) {
        return 0u;
    }
    if (dw_message > EXP_NIM_SETVERSION) {
        return 0u;
    }
    if (nid_cb_size != (uint32_t)offsetof(EXP_NOTIFYICONDATAA, szTip[64]) &&
        nid_cb_size != (uint32_t)offsetof(EXP_NOTIFYICONDATAA, guidItem) &&
        nid_cb_size != (uint32_t)sizeof(EXP_NOTIFYICONDATAA) &&
        nid_cb_size != (uint32_t)offsetof(EXP_NOTIFYICONDATAW, szTip[64]) &&
        nid_cb_size != (uint32_t)offsetof(EXP_NOTIFYICONDATAW, guidItem) &&
        nid_cb_size != (uint32_t)sizeof(EXP_NOTIFYICONDATAW)) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t explorer_validate_tvsd(uint32_t dw_size, int32_t signature) {
    if (dw_size >= (uint32_t)sizeof(EXP_TVSD) && signature < 0) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t explorer_get_shell_msg(uint32_t which) {
    switch (which) {
    case 0u: return EXP_NIN_SELECT;
    case 1u: return EXP_NIN_KEYSELECT;
    case 2u: return EXP_NIN_BALLOONSHOW;
    case 3u: return EXP_NIN_BALLOONHIDE;
    case 4u: return EXP_NIN_BALLOONTIMEOUT;
    case 5u: return EXP_NIN_BALLOONUSERCLICK;
    case 6u: return EXP_TNM_GETCLOCK;
    case 7u: return EXP_TNM_TRAYPOSCHANGED;
    case 8u: return EXP_TNM_SHOWTRAYBALLOON;
    case 9u: return EXP_WM_CALCMINSIZE;
    case 10u: return EXP_TCM_RESET;
    case 11u: return EXP_SBM_CANCELMENU;
    case 12u: return EXP_SBM_REBUILDMENU;
    case 13u: return EXP_TM_RELAYPOSCHANGED;
    case 14u: return EXP_TM_GETHMONITOR;
    case 15u: return EXP_TM_STARTMENUDISMISSED;
    case 16u: return EXP_NI_SIGNATURE;
    default: return 0u;
    }
}
