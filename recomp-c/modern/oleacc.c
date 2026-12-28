/*
 * Modern Windows oleacc.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       oleacc.h   (ROLE_SYSTEM_* 0x01..0x40, STATE_SYSTEM_* bit flags,
 *                   STATE_SYSTEM_VALID, CHILDID_SELF, GetRoleTextA/W,
 *                   GetStateTextA/W, AccessibleObjectFromWindow,
 *                   AccessibleObjectFromEvent, AccessibleObjectFromPoint,
 *                   AccessibleChildren, WindowFromAccessibleObject,
 *                   CreateStdAccessibleObject, LresultFromObject,
 *                   ObjectFromLresult, GetProcessHandleFromHwnd,
 *                   IID_IAccessible)
 *       winuser.h  (OBJID_WINDOW..OBJID_SOUND, OBJID_QUERYCLASSNAMEIDX,
 *                   OBJID_NATIVEOM, EVENT_SYSTEM_* 0x0001..0x00FF,
 *                   EVENT_OBJECT_* 0x8000..0x80FF)
 *       winerror.h (S_OK, S_FALSE, E_POINTER, E_INVALIDARG, E_FAIL,
 *                   E_NOINTERFACE, E_OUTOFMEMORY, E_HANDLE)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t HWND;

typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK          ((HRESULT)0x00000000L)
#define S_FALSE       ((HRESULT)0x00000001L)
#define E_NOINTERFACE ((HRESULT)0x80004002L)
#define E_POINTER     ((HRESULT)0x80004003L)
#define E_FAIL        ((HRESULT)0x80004005L)
#define E_HANDLE      ((HRESULT)0x80070006L)
#define E_OUTOFMEMORY ((HRESULT)0x8007000EL)
#define E_INVALIDARG  ((HRESULT)0x80070057L)

/* ---- MSAA Child ID (oleacc.h) ---- */

#define CHILDID_SELF 0L

/* ---- MSAA Object IDs (winuser.h) ---- */

#define OBJID_WINDOW            ((LONG)0x00000000L)
#define OBJID_SYSMENU           ((LONG)0xFFFFFFFFL)
#define OBJID_TITLEBAR          ((LONG)0xFFFFFFFEL)
#define OBJID_MENU              ((LONG)0xFFFFFFFDL)
#define OBJID_CLIENT            ((LONG)0xFFFFFFFCL)
#define OBJID_VSCROLL           ((LONG)0xFFFFFFFBL)
#define OBJID_HSCROLL           ((LONG)0xFFFFFFFAL)
#define OBJID_SIZEGRIP          ((LONG)0xFFFFFFF9L)
#define OBJID_CARET             ((LONG)0xFFFFFFF8L)
#define OBJID_CURSOR            ((LONG)0xFFFFFFF7L)
#define OBJID_ALERT             ((LONG)0xFFFFFFF6L)
#define OBJID_SOUND             ((LONG)0xFFFFFFF5L)
#define OBJID_QUERYCLASSNAMEIDX ((LONG)0xFFFFFFF4L)
#define OBJID_NATIVEOM          ((LONG)0xFFFFFFF0L)

/* OBJID classifier return codes */
#define OLEACC_OBJID_INVALID      0
#define OLEACC_OBJID_WINDOW_ROOT  1
#define OLEACC_OBJID_NONCLIENT    2
#define OLEACC_OBJID_CLIENT_AREA  3
#define OLEACC_OBJID_SCROLLBAR    4
#define OLEACC_OBJID_SYSTEM_UI    5
#define OLEACC_OBJID_QUERY        6
#define OLEACC_OBJID_NATIVE_OM    7
#define OLEACC_OBJID_APP_DEFINED  8

/* ---- MSAA Roles (oleacc.h) ---- */

#define ROLE_SYSTEM_TITLEBAR           0x01U
#define ROLE_SYSTEM_MENUBAR            0x02U
#define ROLE_SYSTEM_SCROLLBAR          0x03U
#define ROLE_SYSTEM_GRIP               0x04U
#define ROLE_SYSTEM_SOUND              0x05U
#define ROLE_SYSTEM_CURSOR             0x06U
#define ROLE_SYSTEM_CARET              0x07U
#define ROLE_SYSTEM_ALERT              0x08U
#define ROLE_SYSTEM_WINDOW             0x09U
#define ROLE_SYSTEM_CLIENT             0x0AU
#define ROLE_SYSTEM_MENUPOPUP          0x0BU
#define ROLE_SYSTEM_MENUITEM           0x0CU
#define ROLE_SYSTEM_TOOLTIP            0x0DU
#define ROLE_SYSTEM_APPLICATION        0x0EU
#define ROLE_SYSTEM_DOCUMENT           0x0FU
#define ROLE_SYSTEM_PANE               0x10U
#define ROLE_SYSTEM_CHART              0x11U
#define ROLE_SYSTEM_DIALOG             0x12U
#define ROLE_SYSTEM_BORDER             0x13U
#define ROLE_SYSTEM_GROUPING           0x14U
#define ROLE_SYSTEM_SEPARATOR          0x15U
#define ROLE_SYSTEM_TOOLBAR            0x16U
#define ROLE_SYSTEM_STATUSBAR          0x17U
#define ROLE_SYSTEM_TABLE              0x18U
#define ROLE_SYSTEM_COLUMNHEADER       0x19U
#define ROLE_SYSTEM_ROWHEADER          0x1AU
#define ROLE_SYSTEM_COLUMN             0x1BU
#define ROLE_SYSTEM_ROW                0x1CU
#define ROLE_SYSTEM_CELL               0x1DU
#define ROLE_SYSTEM_LINK               0x1EU
#define ROLE_SYSTEM_HELPBALLOON        0x1FU
#define ROLE_SYSTEM_CHARACTER          0x20U
#define ROLE_SYSTEM_LIST               0x21U
#define ROLE_SYSTEM_LISTITEM           0x22U
#define ROLE_SYSTEM_OUTLINE            0x23U
#define ROLE_SYSTEM_OUTLINEITEM        0x24U
#define ROLE_SYSTEM_PAGETAB            0x25U
#define ROLE_SYSTEM_PROPERTYPAGE       0x26U
#define ROLE_SYSTEM_INDICATOR          0x27U
#define ROLE_SYSTEM_GRAPHIC            0x28U
#define ROLE_SYSTEM_STATICTEXT         0x29U
#define ROLE_SYSTEM_TEXT               0x2AU
#define ROLE_SYSTEM_PUSHBUTTON         0x2BU
#define ROLE_SYSTEM_CHECKBUTTON        0x2CU
#define ROLE_SYSTEM_RADIOBUTTON        0x2DU
#define ROLE_SYSTEM_COMBOBOX           0x2EU
#define ROLE_SYSTEM_DROPLIST           0x2FU
#define ROLE_SYSTEM_PROGRESSBAR        0x30U
#define ROLE_SYSTEM_DIAL               0x31U
#define ROLE_SYSTEM_HOTKEYFIELD        0x32U
#define ROLE_SYSTEM_SLIDER             0x33U
#define ROLE_SYSTEM_SPINBUTTON         0x34U
#define ROLE_SYSTEM_DIAGRAM            0x35U
#define ROLE_SYSTEM_ANIMATION          0x36U
#define ROLE_SYSTEM_EQUATION           0x37U
#define ROLE_SYSTEM_BUTTONDROPDOWN     0x38U
#define ROLE_SYSTEM_BUTTONMENU         0x39U
#define ROLE_SYSTEM_BUTTONDROPDOWNGRID 0x3AU
#define ROLE_SYSTEM_WHITESPACE         0x3BU
#define ROLE_SYSTEM_PAGETABLIST        0x3CU
#define ROLE_SYSTEM_CLOCK              0x3DU
#define ROLE_SYSTEM_SPLITBUTTON        0x3EU
#define ROLE_SYSTEM_IPADDRESS          0x3FU
#define ROLE_SYSTEM_OUTLINEBUTTON      0x40U

#define OLEACC_ROLE_MIN ROLE_SYSTEM_TITLEBAR
#define OLEACC_ROLE_MAX ROLE_SYSTEM_OUTLINEBUTTON

/* ---- MSAA States (oleacc.h) ---- */

#define STATE_SYSTEM_NORMAL          0x00000000U
#define STATE_SYSTEM_UNAVAILABLE     0x00000001U
#define STATE_SYSTEM_SELECTED        0x00000002U
#define STATE_SYSTEM_FOCUSED         0x00000004U
#define STATE_SYSTEM_PRESSED         0x00000008U
#define STATE_SYSTEM_CHECKED         0x00000010U
#define STATE_SYSTEM_MIXED           0x00000020U
#define STATE_SYSTEM_READONLY        0x00000040U
#define STATE_SYSTEM_HOTTRACKED      0x00000080U
#define STATE_SYSTEM_DEFAULT         0x00000100U
#define STATE_SYSTEM_EXPANDED        0x00000200U
#define STATE_SYSTEM_COLLAPSED       0x00000400U
#define STATE_SYSTEM_BUSY            0x00000800U
#define STATE_SYSTEM_FLOATING        0x00001000U
#define STATE_SYSTEM_MARQUEED        0x00002000U
#define STATE_SYSTEM_ANIMATED        0x00004000U
#define STATE_SYSTEM_INVISIBLE       0x00008000U
#define STATE_SYSTEM_OFFSCREEN       0x00010000U
#define STATE_SYSTEM_SIZEABLE        0x00020000U
#define STATE_SYSTEM_MOVEABLE        0x00040000U
#define STATE_SYSTEM_SELFVOICING     0x00080000U
#define STATE_SYSTEM_FOCUSABLE       0x00100000U
#define STATE_SYSTEM_SELECTABLE      0x00200000U
#define STATE_SYSTEM_LINKED          0x00400000U
#define STATE_SYSTEM_TRAVERSED       0x00800000U
#define STATE_SYSTEM_MULTISELECTABLE 0x01000000U
#define STATE_SYSTEM_EXTSELECTABLE   0x02000000U
#define STATE_SYSTEM_ALERT_LOW       0x04000000U
#define STATE_SYSTEM_ALERT_MEDIUM    0x08000000U
#define STATE_SYSTEM_ALERT_HIGH      0x10000000U
#define STATE_SYSTEM_PROTECTED       0x20000000U
#define STATE_SYSTEM_HASPOPUP        0x40000000U
#define STATE_SYSTEM_VALID           0x7FFFFFFFU

/* ---- WinEvent constants (winuser.h) ---- */

#define EVENT_SYSTEM_SOUND               0x0001U
#define EVENT_SYSTEM_ALERT               0x0002U
#define EVENT_SYSTEM_FOREGROUND          0x0003U
#define EVENT_SYSTEM_MENUSTART           0x0004U
#define EVENT_SYSTEM_MENUEND             0x0005U
#define EVENT_SYSTEM_MENUPOPUPSTART      0x0006U
#define EVENT_SYSTEM_MENUPOPUPEND        0x0007U
#define EVENT_SYSTEM_CAPTURESTART        0x0008U
#define EVENT_SYSTEM_CAPTUREEND          0x0009U
#define EVENT_SYSTEM_MOVESIZESTART       0x000AU
#define EVENT_SYSTEM_MOVESIZEEND         0x000BU
#define EVENT_SYSTEM_CONTEXTHELPSTART    0x000CU
#define EVENT_SYSTEM_CONTEXTHELPEND      0x000DU
#define EVENT_SYSTEM_DRAGDROPSTART       0x000EU
#define EVENT_SYSTEM_DRAGDROPEND         0x000FU
#define EVENT_SYSTEM_DIALOGSTART         0x0010U
#define EVENT_SYSTEM_DIALOGEND           0x0011U
#define EVENT_SYSTEM_SCROLLINGSTART      0x0012U
#define EVENT_SYSTEM_SCROLLINGEND        0x0013U
#define EVENT_SYSTEM_SWITCHSTART         0x0014U
#define EVENT_SYSTEM_SWITCHEND           0x0015U
#define EVENT_SYSTEM_MINIMIZESTART       0x0016U
#define EVENT_SYSTEM_MINIMIZEEND         0x0017U
#define EVENT_SYSTEM_DESKTOPSWITCH       0x0020U
#define EVENT_SYSTEM_END                 0x00FFU

#define EVENT_OBJECT_CREATE              0x8000U
#define EVENT_OBJECT_DESTROY             0x8001U
#define EVENT_OBJECT_SHOW                0x8002U
#define EVENT_OBJECT_HIDE                0x8003U
#define EVENT_OBJECT_REORDER             0x8004U
#define EVENT_OBJECT_FOCUS               0x8005U
#define EVENT_OBJECT_SELECTION           0x8006U
#define EVENT_OBJECT_SELECTIONADD        0x8007U
#define EVENT_OBJECT_SELECTIONREMOVE     0x8008U
#define EVENT_OBJECT_SELECTIONWITHIN     0x8009U
#define EVENT_OBJECT_STATECHANGE         0x800AU
#define EVENT_OBJECT_LOCATIONCHANGE      0x800BU
#define EVENT_OBJECT_NAMECHANGE          0x800CU
#define EVENT_OBJECT_DESCRIPTIONCHANGE   0x800DU
#define EVENT_OBJECT_VALUECHANGE         0x800EU
#define EVENT_OBJECT_PARENTCHANGE        0x800FU
#define EVENT_OBJECT_HELPCHANGE          0x8010U
#define EVENT_OBJECT_DEFACTIONCHANGE     0x8011U
#define EVENT_OBJECT_ACCELERATORCHANGE   0x8012U
#define EVENT_OBJECT_INVOKED             0x8013U
#define EVENT_OBJECT_TEXTSELECTIONCHANGED 0x8014U
#define EVENT_OBJECT_CONTENTSCROLLED     0x8015U
#define EVENT_SYSTEM_ARRANGMENTPREVIEW   0x8016U
#define EVENT_OBJECT_CLOAKED             0x8017U
#define EVENT_OBJECT_UNCLOAKED           0x8018U
#define EVENT_OBJECT_LIVEREGIONCHANGED   0x8019U
#define EVENT_OBJECT_HOSTEDOBJECTSINVALIDATED 0x8020U
#define EVENT_OBJECT_DRAGSTART           0x8021U
#define EVENT_OBJECT_DRAGCANCEL          0x8022U
#define EVENT_OBJECT_DRAGCOMPLETE        0x8023U
#define EVENT_OBJECT_DRAGENTER           0x8024U
#define EVENT_OBJECT_DRAGLEAVE           0x8025U
#define EVENT_OBJECT_DRAGDROPPED         0x8026U
#define EVENT_OBJECT_IME_SHOW            0x8027U
#define EVENT_OBJECT_IME_HIDE            0x8028U
#define EVENT_OBJECT_IME_CHANGE          0x8029U
#define EVENT_OBJECT_TEXTEDIT_CONVERSIONTARGETCHANGED 0x8030U
#define EVENT_OBJECT_END                 0x80FFU

/* Event classifier return codes */
#define OLEACC_EVENT_UNKNOWN 0
#define OLEACC_EVENT_SYSTEM  1
#define OLEACC_EVENT_OBJECT  2

/* ---- Registry limits & handle encoding ---- */

#define OLEACC_MAX_OBJECTS  128
#define OLEACC_MAX_LRESULTS 64
#define OLEACC_HANDLE_BASE  0x6A010000U
#define OLEACC_LRESULT_BASE 0x00410000L
#define OLEACC_SCRATCH_SIZE 4096U

/* ---- Static scratch buffer for JS wasm callers ---- */

static BYTE g_scratch[OLEACC_SCRATCH_SIZE];

/* ---- Role text table (oleacc.h 0x01..0x40) ---- */

static const char *const g_role_texts[OLEACC_ROLE_MAX] = {
    "title bar",             /* 0x01 ROLE_SYSTEM_TITLEBAR */
    "menu bar",              /* 0x02 ROLE_SYSTEM_MENUBAR */
    "scroll bar",            /* 0x03 ROLE_SYSTEM_SCROLLBAR */
    "grip",                  /* 0x04 ROLE_SYSTEM_GRIP */
    "sound",                 /* 0x05 ROLE_SYSTEM_SOUND */
    "cursor",                /* 0x06 ROLE_SYSTEM_CURSOR */
    "caret",                 /* 0x07 ROLE_SYSTEM_CARET */
    "alert",                 /* 0x08 ROLE_SYSTEM_ALERT */
    "window",                /* 0x09 ROLE_SYSTEM_WINDOW */
    "client",                /* 0x0A ROLE_SYSTEM_CLIENT */
    "popup menu",            /* 0x0B ROLE_SYSTEM_MENUPOPUP */
    "menu item",             /* 0x0C ROLE_SYSTEM_MENUITEM */
    "tool tip",              /* 0x0D ROLE_SYSTEM_TOOLTIP */
    "application",           /* 0x0E ROLE_SYSTEM_APPLICATION */
    "document",              /* 0x0F ROLE_SYSTEM_DOCUMENT */
    "pane",                  /* 0x10 ROLE_SYSTEM_PANE */
    "chart",                 /* 0x11 ROLE_SYSTEM_CHART */
    "dialog",                /* 0x12 ROLE_SYSTEM_DIALOG */
    "border",                /* 0x13 ROLE_SYSTEM_BORDER */
    "grouping",              /* 0x14 ROLE_SYSTEM_GROUPING */
    "separator",             /* 0x15 ROLE_SYSTEM_SEPARATOR */
    "tool bar",              /* 0x16 ROLE_SYSTEM_TOOLBAR */
    "status bar",            /* 0x17 ROLE_SYSTEM_STATUSBAR */
    "table",                 /* 0x18 ROLE_SYSTEM_TABLE */
    "column header",         /* 0x19 ROLE_SYSTEM_COLUMNHEADER */
    "row header",            /* 0x1A ROLE_SYSTEM_ROWHEADER */
    "column",                /* 0x1B ROLE_SYSTEM_COLUMN */
    "row",                   /* 0x1C ROLE_SYSTEM_ROW */
    "cell",                  /* 0x1D ROLE_SYSTEM_CELL */
    "link",                  /* 0x1E ROLE_SYSTEM_LINK */
    "help balloon",          /* 0x1F ROLE_SYSTEM_HELPBALLOON */
    "character",             /* 0x20 ROLE_SYSTEM_CHARACTER */
    "list",                  /* 0x21 ROLE_SYSTEM_LIST */
    "list item",             /* 0x22 ROLE_SYSTEM_LISTITEM */
    "outline",               /* 0x23 ROLE_SYSTEM_OUTLINE */
    "outline item",          /* 0x24 ROLE_SYSTEM_OUTLINEITEM */
    "page tab",              /* 0x25 ROLE_SYSTEM_PAGETAB */
    "property page",         /* 0x26 ROLE_SYSTEM_PROPERTYPAGE */
    "indicator",             /* 0x27 ROLE_SYSTEM_INDICATOR */
    "graphic",               /* 0x28 ROLE_SYSTEM_GRAPHIC */
    "text",                  /* 0x29 ROLE_SYSTEM_STATICTEXT */
    "editable text",         /* 0x2A ROLE_SYSTEM_TEXT */
    "push button",           /* 0x2B ROLE_SYSTEM_PUSHBUTTON */
    "check box",             /* 0x2C ROLE_SYSTEM_CHECKBUTTON */
    "radio button",          /* 0x2D ROLE_SYSTEM_RADIOBUTTON */
    "combo box",             /* 0x2E ROLE_SYSTEM_COMBOBOX */
    "drop down",             /* 0x2F ROLE_SYSTEM_DROPLIST */
    "progress bar",          /* 0x30 ROLE_SYSTEM_PROGRESSBAR */
    "dial",                  /* 0x31 ROLE_SYSTEM_DIAL */
    "hot key",               /* 0x32 ROLE_SYSTEM_HOTKEYFIELD */
    "slider",                /* 0x33 ROLE_SYSTEM_SLIDER */
    "spin box",              /* 0x34 ROLE_SYSTEM_SPINBUTTON */
    "diagram",               /* 0x35 ROLE_SYSTEM_DIAGRAM */
    "animation",             /* 0x36 ROLE_SYSTEM_ANIMATION */
    "equation",              /* 0x37 ROLE_SYSTEM_EQUATION */
    "drop down button",      /* 0x38 ROLE_SYSTEM_BUTTONDROPDOWN */
    "menu button",           /* 0x39 ROLE_SYSTEM_BUTTONMENU */
    "grid drop down button", /* 0x3A ROLE_SYSTEM_BUTTONDROPDOWNGRID */
    "white space",           /* 0x3B ROLE_SYSTEM_WHITESPACE */
    "page tab list",         /* 0x3C ROLE_SYSTEM_PAGETABLIST */
    "clock",                 /* 0x3D ROLE_SYSTEM_CLOCK */
    "split button",          /* 0x3E ROLE_SYSTEM_SPLITBUTTON */
    "IP address",            /* 0x3F ROLE_SYSTEM_IPADDRESS */
    "outline button"         /* 0x40 ROLE_SYSTEM_OUTLINEBUTTON */
};

/* ---- State text table (oleacc.h bits 0..30) ---- */

static const char *const g_state_texts[31] = {
    "unavailable",         /* 0x00000001 */
    "selected",            /* 0x00000002 */
    "focused",             /* 0x00000004 */
    "pressed",             /* 0x00000008 */
    "checked",             /* 0x00000010 */
    "mixed",               /* 0x00000020 */
    "read only",           /* 0x00000040 */
    "hot tracked",         /* 0x00000080 */
    "default",             /* 0x00000100 */
    "expanded",            /* 0x00000200 */
    "collapsed",           /* 0x00000400 */
    "busy",                /* 0x00000800 */
    "floating",            /* 0x00001000 */
    "marqueed",            /* 0x00002000 */
    "animated",            /* 0x00004000 */
    "invisible",           /* 0x00008000 */
    "off screen",          /* 0x00010000 */
    "sizeable",            /* 0x00020000 */
    "moveable",            /* 0x00040000 */
    "self voicing",        /* 0x00080000 */
    "focusable",           /* 0x00100000 */
    "selectable",          /* 0x00200000 */
    "linked",              /* 0x00400000 */
    "traversed",           /* 0x00800000 */
    "multi selectable",    /* 0x01000000 */
    "extended selectable", /* 0x02000000 */
    "alert low",           /* 0x04000000 */
    "alert medium",        /* 0x08000000 */
    "alert high",          /* 0x10000000 */
    "protected",           /* 0x20000000 */
    "has popup"            /* 0x40000000 */
};

/* ---- Event name table (winuser.h) ---- */

typedef struct {
    DWORD code;
    const char *name;
} OleaccEventEntry;

static const OleaccEventEntry g_event_table[] = {
    { EVENT_SYSTEM_SOUND,             "EVENT_SYSTEM_SOUND" },
    { EVENT_SYSTEM_ALERT,             "EVENT_SYSTEM_ALERT" },
    { EVENT_SYSTEM_FOREGROUND,        "EVENT_SYSTEM_FOREGROUND" },
    { EVENT_SYSTEM_MENUSTART,         "EVENT_SYSTEM_MENUSTART" },
    { EVENT_SYSTEM_MENUEND,           "EVENT_SYSTEM_MENUEND" },
    { EVENT_SYSTEM_MENUPOPUPSTART,    "EVENT_SYSTEM_MENUPOPUPSTART" },
    { EVENT_SYSTEM_MENUPOPUPEND,      "EVENT_SYSTEM_MENUPOPUPEND" },
    { EVENT_SYSTEM_CAPTURESTART,      "EVENT_SYSTEM_CAPTURESTART" },
    { EVENT_SYSTEM_CAPTUREEND,        "EVENT_SYSTEM_CAPTUREEND" },
    { EVENT_SYSTEM_MOVESIZESTART,     "EVENT_SYSTEM_MOVESIZESTART" },
    { EVENT_SYSTEM_MOVESIZEEND,       "EVENT_SYSTEM_MOVESIZEEND" },
    { EVENT_SYSTEM_CONTEXTHELPSTART,  "EVENT_SYSTEM_CONTEXTHELPSTART" },
    { EVENT_SYSTEM_CONTEXTHELPEND,    "EVENT_SYSTEM_CONTEXTHELPEND" },
    { EVENT_SYSTEM_DRAGDROPSTART,     "EVENT_SYSTEM_DRAGDROPSTART" },
    { EVENT_SYSTEM_DRAGDROPEND,       "EVENT_SYSTEM_DRAGDROPEND" },
    { EVENT_SYSTEM_DIALOGSTART,       "EVENT_SYSTEM_DIALOGSTART" },
    { EVENT_SYSTEM_DIALOGEND,         "EVENT_SYSTEM_DIALOGEND" },
    { EVENT_SYSTEM_SCROLLINGSTART,    "EVENT_SYSTEM_SCROLLINGSTART" },
    { EVENT_SYSTEM_SCROLLINGEND,      "EVENT_SYSTEM_SCROLLINGEND" },
    { EVENT_SYSTEM_SWITCHSTART,       "EVENT_SYSTEM_SWITCHSTART" },
    { EVENT_SYSTEM_SWITCHEND,         "EVENT_SYSTEM_SWITCHEND" },
    { EVENT_SYSTEM_MINIMIZESTART,     "EVENT_SYSTEM_MINIMIZESTART" },
    { EVENT_SYSTEM_MINIMIZEEND,       "EVENT_SYSTEM_MINIMIZEEND" },
    { EVENT_SYSTEM_DESKTOPSWITCH,     "EVENT_SYSTEM_DESKTOPSWITCH" },
    { EVENT_OBJECT_CREATE,            "EVENT_OBJECT_CREATE" },
    { EVENT_OBJECT_DESTROY,           "EVENT_OBJECT_DESTROY" },
    { EVENT_OBJECT_SHOW,              "EVENT_OBJECT_SHOW" },
    { EVENT_OBJECT_HIDE,              "EVENT_OBJECT_HIDE" },
    { EVENT_OBJECT_REORDER,           "EVENT_OBJECT_REORDER" },
    { EVENT_OBJECT_FOCUS,             "EVENT_OBJECT_FOCUS" },
    { EVENT_OBJECT_SELECTION,         "EVENT_OBJECT_SELECTION" },
    { EVENT_OBJECT_SELECTIONADD,      "EVENT_OBJECT_SELECTIONADD" },
    { EVENT_OBJECT_SELECTIONREMOVE,   "EVENT_OBJECT_SELECTIONREMOVE" },
    { EVENT_OBJECT_SELECTIONWITHIN,   "EVENT_OBJECT_SELECTIONWITHIN" },
    { EVENT_OBJECT_STATECHANGE,       "EVENT_OBJECT_STATECHANGE" },
    { EVENT_OBJECT_LOCATIONCHANGE,    "EVENT_OBJECT_LOCATIONCHANGE" },
    { EVENT_OBJECT_NAMECHANGE,        "EVENT_OBJECT_NAMECHANGE" },
    { EVENT_OBJECT_DESCRIPTIONCHANGE, "EVENT_OBJECT_DESCRIPTIONCHANGE" },
    { EVENT_OBJECT_VALUECHANGE,       "EVENT_OBJECT_VALUECHANGE" },
    { EVENT_OBJECT_PARENTCHANGE,      "EVENT_OBJECT_PARENTCHANGE" },
    { EVENT_OBJECT_HELPCHANGE,        "EVENT_OBJECT_HELPCHANGE" },
    { EVENT_OBJECT_DEFACTIONCHANGE,   "EVENT_OBJECT_DEFACTIONCHANGE" },
    { EVENT_OBJECT_ACCELERATORCHANGE, "EVENT_OBJECT_ACCELERATORCHANGE" },
    { EVENT_OBJECT_INVOKED,           "EVENT_OBJECT_INVOKED" },
    { EVENT_OBJECT_TEXTSELECTIONCHANGED, "EVENT_OBJECT_TEXTSELECTIONCHANGED" },
    { EVENT_OBJECT_CONTENTSCROLLED,   "EVENT_OBJECT_CONTENTSCROLLED" },
    { EVENT_SYSTEM_ARRANGMENTPREVIEW, "EVENT_SYSTEM_ARRANGMENTPREVIEW" },
    { EVENT_OBJECT_CLOAKED,           "EVENT_OBJECT_CLOAKED" },
    { EVENT_OBJECT_UNCLOAKED,         "EVENT_OBJECT_UNCLOAKED" },
    { EVENT_OBJECT_LIVEREGIONCHANGED, "EVENT_OBJECT_LIVEREGIONCHANGED" },
    { EVENT_OBJECT_HOSTEDOBJECTSINVALIDATED, "EVENT_OBJECT_HOSTEDOBJECTSINVALIDATED" },
    { EVENT_OBJECT_DRAGSTART,         "EVENT_OBJECT_DRAGSTART" },
    { EVENT_OBJECT_DRAGCANCEL,        "EVENT_OBJECT_DRAGCANCEL" },
    { EVENT_OBJECT_DRAGCOMPLETE,      "EVENT_OBJECT_DRAGCOMPLETE" },
    { EVENT_OBJECT_DRAGENTER,         "EVENT_OBJECT_DRAGENTER" },
    { EVENT_OBJECT_DRAGLEAVE,         "EVENT_OBJECT_DRAGLEAVE" },
    { EVENT_OBJECT_DRAGDROPPED,       "EVENT_OBJECT_DRAGDROPPED" },
    { EVENT_OBJECT_IME_SHOW,          "EVENT_OBJECT_IME_SHOW" },
    { EVENT_OBJECT_IME_HIDE,          "EVENT_OBJECT_IME_HIDE" },
    { EVENT_OBJECT_IME_CHANGE,        "EVENT_OBJECT_IME_CHANGE" },
    { EVENT_OBJECT_TEXTEDIT_CONVERSIONTARGETCHANGED, "EVENT_OBJECT_TEXTEDIT_CONVERSIONTARGETCHANGED" }
};

/* ---- Accessible object registry ---- */

typedef struct {
    BOOL  used;
    DWORD handle;
    HWND  hwnd;
    DWORD idObject;
    DWORD role;
    DWORD state;
    LONG  childCount;
    DWORD pid;
    LONG  left;
    LONG  top;
    LONG  right;
    LONG  bottom;
    BOOL  hasRect;
    DWORD refCount;
} OleaccObject;

typedef struct {
    BOOL  used;
    LONG  lresult;
    DWORD accHandle;
} OleaccLresult;

static OleaccObject  g_objects[OLEACC_MAX_OBJECTS];
static OleaccLresult g_lresults[OLEACC_MAX_LRESULTS];
static DWORD         g_next_gen = 1;
static LONG          g_next_lresult = 1;

/* ---- Internal helpers ---- */

static UINT cstr_len(LPCSTR s) {
    UINT n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static UINT copy_ascii_to_a(LPCSTR src, LPSTR dst, UINT cchMax) {
    UINT len = cstr_len(src);
    if (!dst) {
        return len;
    }
    if (cchMax == 0) {
        return 0;
    }
    UINT toCopy = (len < cchMax - 1) ? len : (cchMax - 1);
    for (UINT i = 0; i < toCopy; i++) {
        dst[i] = src[i];
    }
    dst[toCopy] = '\0';
    return toCopy;
}

static UINT copy_ascii_to_w(LPCSTR src, LPWSTR dst, UINT cchMax) {
    UINT len = cstr_len(src);
    if (!dst) {
        return len;
    }
    if (cchMax == 0) {
        return 0;
    }
    UINT toCopy = (len < cchMax - 1) ? len : (cchMax - 1);
    for (UINT i = 0; i < toCopy; i++) {
        dst[i] = (WCHAR)(BYTE)src[i];
    }
    dst[toCopy] = (WCHAR)0;
    return toCopy;
}

static LPCSTR lookup_role_str(DWORD role) {
    if (role < OLEACC_ROLE_MIN || role > OLEACC_ROLE_MAX) {
        return NULL;
    }
    return g_role_texts[role - 1];
}

static LPCSTR lookup_state_str(DWORD stateBit) {
    if (stateBit == STATE_SYSTEM_NORMAL) {
        return "normal";
    }
    /* Windows GetStateText matches a single known bit flag only. */
    if ((stateBit & (stateBit - 1U)) != 0U) {
        return NULL;
    }
    if ((stateBit & STATE_SYSTEM_VALID) == 0U) {
        return NULL;
    }
    for (UINT i = 0; i < 31U; i++) {
        if (stateBit == (1U << i)) {
            return g_state_texts[i];
        }
    }
    return NULL;
}

static LPCSTR lookup_objid_str(LONG idObject) {
    switch (idObject) {
        case OBJID_WINDOW:            return "OBJID_WINDOW";
        case OBJID_SYSMENU:           return "OBJID_SYSMENU";
        case OBJID_TITLEBAR:          return "OBJID_TITLEBAR";
        case OBJID_MENU:              return "OBJID_MENU";
        case OBJID_CLIENT:            return "OBJID_CLIENT";
        case OBJID_VSCROLL:           return "OBJID_VSCROLL";
        case OBJID_HSCROLL:           return "OBJID_HSCROLL";
        case OBJID_SIZEGRIP:          return "OBJID_SIZEGRIP";
        case OBJID_CARET:             return "OBJID_CARET";
        case OBJID_CURSOR:            return "OBJID_CURSOR";
        case OBJID_ALERT:             return "OBJID_ALERT";
        case OBJID_SOUND:             return "OBJID_SOUND";
        case OBJID_QUERYCLASSNAMEIDX: return "OBJID_QUERYCLASSNAMEIDX";
        case OBJID_NATIVEOM:          return "OBJID_NATIVEOM";
        default:                      return NULL;
    }
}

static LPCSTR lookup_event_str(DWORD event) {
    UINT count = (UINT)(sizeof(g_event_table) / sizeof(g_event_table[0]));
    for (UINT i = 0; i < count; i++) {
        if (g_event_table[i].code == event) {
            return g_event_table[i].name;
        }
    }
    return NULL;
}

static OleaccObject *find_object_by_handle(DWORD accHandle) {
    if (accHandle == 0U) {
        return NULL;
    }
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        if (g_objects[i].used && g_objects[i].handle == accHandle) {
            return &g_objects[i];
        }
    }
    return NULL;
}

static OleaccObject *find_object_by_hwnd_objid(HWND hwnd, DWORD idObject) {
    if (hwnd == 0U) {
        return NULL;
    }
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        if (g_objects[i].used &&
            g_objects[i].hwnd == hwnd &&
            g_objects[i].idObject == idObject) {
            return &g_objects[i];
        }
    }
    return NULL;
}

static OleaccObject *alloc_object_slot(void) {
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        if (!g_objects[i].used) {
            OleaccObject *obj = &g_objects[i];
            obj->used = TRUE;
            obj->handle = OLEACC_HANDLE_BASE + (g_next_gen++ << 8) + i;
            obj->hwnd = 0U;
            obj->idObject = 0U;
            obj->role = ROLE_SYSTEM_WINDOW;
            obj->state = STATE_SYSTEM_NORMAL;
            obj->childCount = 0;
            obj->pid = 0U;
            obj->left = 0;
            obj->top = 0;
            obj->right = 0;
            obj->bottom = 0;
            obj->hasRect = FALSE;
            obj->refCount = 1U;
            return obj;
        }
    }
    return NULL;
}

/* ---- Exported helpers ---- */

WASM_EXPORT DWORD oleacc_version(void) {
    return 0x00070002U; /* 7.2 (modern Windows oleacc.dll era) */
}

WASM_EXPORT BYTE *oleacc_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT UINT oleacc_scratch_size(void) {
    return OLEACC_SCRATCH_SIZE;
}

WASM_EXPORT BOOL oleacc_guid_match(const BYTE *a, const BYTE *b) {
    if (!a || !b) {
        return FALSE;
    }
    for (UINT i = 0; i < 16U; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Role & state validation and text APIs ---- */

WASM_EXPORT BOOL oleacc_is_valid_role(DWORD role) {
    return (role >= OLEACC_ROLE_MIN && role <= OLEACC_ROLE_MAX) ? TRUE : FALSE;
}

WASM_EXPORT UINT oleacc_role_count(void) {
    return OLEACC_ROLE_MAX;
}

WASM_EXPORT UINT GetRoleTextA(DWORD lRole, LPSTR lpszRole, UINT cchRoleMax) {
    LPCSTR str = lookup_role_str(lRole);
    if (!str) {
        if (lpszRole && cchRoleMax > 0) {
            lpszRole[0] = '\0';
        }
        return 0;
    }
    return copy_ascii_to_a(str, lpszRole, cchRoleMax);
}

WASM_EXPORT UINT GetRoleTextW(DWORD lRole, LPWSTR lpszRole, UINT cchRoleMax) {
    LPCSTR str = lookup_role_str(lRole);
    if (!str) {
        if (lpszRole && cchRoleMax > 0) {
            lpszRole[0] = (WCHAR)0;
        }
        return 0;
    }
    return copy_ascii_to_w(str, lpszRole, cchRoleMax);
}

WASM_EXPORT BOOL oleacc_is_valid_state_bit(DWORD stateBit) {
    return (lookup_state_str(stateBit) != NULL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL oleacc_is_valid_state_mask(DWORD stateMask) {
    return ((stateMask & ~STATE_SYSTEM_VALID) == 0U) ? TRUE : FALSE;
}

WASM_EXPORT UINT GetStateTextA(DWORD lStateBit, LPSTR lpszState, UINT cchState) {
    LPCSTR str = lookup_state_str(lStateBit);
    if (!str) {
        if (lpszState && cchState > 0) {
            lpszState[0] = '\0';
        }
        return 0;
    }
    return copy_ascii_to_a(str, lpszState, cchState);
}

WASM_EXPORT UINT GetStateTextW(DWORD lStateBit, LPWSTR lpszState, UINT cchState) {
    LPCSTR str = lookup_state_str(lStateBit);
    if (!str) {
        if (lpszState && cchState > 0) {
            lpszState[0] = (WCHAR)0;
        }
        return 0;
    }
    return copy_ascii_to_w(str, lpszState, cchState);
}

/* Multi-bit state mask formatter: joins active bits with ", ". */
WASM_EXPORT UINT oleacc_format_state_mask_a(DWORD stateMask, LPSTR buf, UINT cchBuf) {
    DWORD masked = stateMask & STATE_SYSTEM_VALID;
    if (masked == 0U) {
        return copy_ascii_to_a("normal", buf, cchBuf);
    }
    UINT total = 0;
    UINT written = 0;
    BOOL first = TRUE;
    for (UINT i = 0; i < 31U; i++) {
        if ((masked & (1U << i)) == 0U) {
            continue;
        }
        LPCSTR label = g_state_texts[i];
        UINT labelLen = cstr_len(label);
        if (!first) {
            total += 2U;
            if (buf && cchBuf > 0 && written + 1U < cchBuf) {
                buf[written++] = ',';
            }
            if (buf && cchBuf > 0 && written + 1U < cchBuf) {
                buf[written++] = ' ';
            }
        }
        total += labelLen;
        if (buf && cchBuf > 0) {
            for (UINT j = 0; j < labelLen && written + 1U < cchBuf; j++) {
                buf[written++] = label[j];
            }
        }
        first = FALSE;
    }
    if (!buf) {
        return total;
    }
    if (cchBuf == 0) {
        return 0;
    }
    buf[written] = '\0';
    return written;
}

WASM_EXPORT UINT oleacc_format_state_mask_w(DWORD stateMask, LPWSTR buf, UINT cchBuf) {
    DWORD masked = stateMask & STATE_SYSTEM_VALID;
    if (masked == 0U) {
        return copy_ascii_to_w("normal", buf, cchBuf);
    }
    UINT total = 0;
    UINT written = 0;
    BOOL first = TRUE;
    for (UINT i = 0; i < 31U; i++) {
        if ((masked & (1U << i)) == 0U) {
            continue;
        }
        LPCSTR label = g_state_texts[i];
        UINT labelLen = cstr_len(label);
        if (!first) {
            total += 2U;
            if (buf && cchBuf > 0 && written + 1U < cchBuf) {
                buf[written++] = (WCHAR)',';
            }
            if (buf && cchBuf > 0 && written + 1U < cchBuf) {
                buf[written++] = (WCHAR)' ';
            }
        }
        total += labelLen;
        if (buf && cchBuf > 0) {
            for (UINT j = 0; j < labelLen && written + 1U < cchBuf; j++) {
                buf[written++] = (WCHAR)(BYTE)label[j];
            }
        }
        first = FALSE;
    }
    if (!buf) {
        return total;
    }
    if (cchBuf == 0) {
        return 0;
    }
    buf[written] = (WCHAR)0;
    return written;
}

/* ---- OBJID & child ID validation / classification ---- */

WASM_EXPORT int32_t oleacc_classify_objid(LONG idObject) {
    switch (idObject) {
        case OBJID_WINDOW:
            return OLEACC_OBJID_WINDOW_ROOT;
        case OBJID_SYSMENU:
        case OBJID_TITLEBAR:
        case OBJID_MENU:
            return OLEACC_OBJID_NONCLIENT;
        case OBJID_CLIENT:
            return OLEACC_OBJID_CLIENT_AREA;
        case OBJID_VSCROLL:
        case OBJID_HSCROLL:
        case OBJID_SIZEGRIP:
            return OLEACC_OBJID_SCROLLBAR;
        case OBJID_CARET:
        case OBJID_CURSOR:
        case OBJID_ALERT:
        case OBJID_SOUND:
            return OLEACC_OBJID_SYSTEM_UI;
        case OBJID_QUERYCLASSNAMEIDX:
            return OLEACC_OBJID_QUERY;
        case OBJID_NATIVEOM:
            return OLEACC_OBJID_NATIVE_OM;
        default:
            /* Positive non-zero object IDs are application-defined (winuser.h). */
            if (idObject > 0) {
                return OLEACC_OBJID_APP_DEFINED;
            }
            return OLEACC_OBJID_INVALID;
    }
}

WASM_EXPORT BOOL oleacc_is_valid_objid(LONG idObject) {
    return (oleacc_classify_objid(idObject) != OLEACC_OBJID_INVALID) ? TRUE : FALSE;
}

WASM_EXPORT DWORD oleacc_objid_to_role(LONG idObject) {
    switch (idObject) {
        case OBJID_WINDOW:   return ROLE_SYSTEM_WINDOW;
        case OBJID_SYSMENU:  return ROLE_SYSTEM_MENUBAR;
        case OBJID_TITLEBAR: return ROLE_SYSTEM_TITLEBAR;
        case OBJID_MENU:     return ROLE_SYSTEM_MENUPOPUP;
        case OBJID_CLIENT:   return ROLE_SYSTEM_CLIENT;
        case OBJID_VSCROLL:  return ROLE_SYSTEM_SCROLLBAR;
        case OBJID_HSCROLL:  return ROLE_SYSTEM_SCROLLBAR;
        case OBJID_SIZEGRIP: return ROLE_SYSTEM_GRIP;
        case OBJID_CARET:    return ROLE_SYSTEM_CARET;
        case OBJID_CURSOR:   return ROLE_SYSTEM_CURSOR;
        case OBJID_ALERT:    return ROLE_SYSTEM_ALERT;
        case OBJID_SOUND:    return ROLE_SYSTEM_SOUND;
        default:             return 0U;
    }
}

WASM_EXPORT UINT oleacc_get_objid_name_a(LONG idObject, LPSTR buf, UINT cchBuf) {
    LPCSTR str = lookup_objid_str(idObject);
    if (!str) {
        if (buf && cchBuf > 0) {
            buf[0] = '\0';
        }
        return 0;
    }
    return copy_ascii_to_a(str, buf, cchBuf);
}

WASM_EXPORT UINT oleacc_get_objid_name_w(LONG idObject, LPWSTR buf, UINT cchBuf) {
    LPCSTR str = lookup_objid_str(idObject);
    if (!str) {
        if (buf && cchBuf > 0) {
            buf[0] = (WCHAR)0;
        }
        return 0;
    }
    return copy_ascii_to_w(str, buf, cchBuf);
}

/* Returns TRUE if childId == CHILDID_SELF (0) or 1 <= childId <= maxChildren. */
WASM_EXPORT BOOL oleacc_validate_child_id(LONG childId, LONG maxChildren) {
    if (childId == CHILDID_SELF) {
        return TRUE;
    }
    if (childId < 0 || maxChildren <= 0) {
        return FALSE;
    }
    return (childId <= maxChildren) ? TRUE : FALSE;
}

/* ---- WinEvent validation & lookup ---- */

WASM_EXPORT int32_t oleacc_classify_event(DWORD event) {
    if (event >= EVENT_SYSTEM_SOUND && event <= EVENT_SYSTEM_END) {
        return OLEACC_EVENT_SYSTEM;
    }
    if (event >= EVENT_OBJECT_CREATE && event <= EVENT_OBJECT_END) {
        return OLEACC_EVENT_OBJECT;
    }
    return OLEACC_EVENT_UNKNOWN;
}

WASM_EXPORT BOOL oleacc_is_valid_event(DWORD event) {
    return (oleacc_classify_event(event) != OLEACC_EVENT_UNKNOWN) ? TRUE : FALSE;
}

WASM_EXPORT UINT oleacc_get_event_name_a(DWORD event, LPSTR buf, UINT cchBuf) {
    LPCSTR str = lookup_event_str(event);
    if (!str) {
        if (buf && cchBuf > 0) {
            buf[0] = '\0';
        }
        return 0;
    }
    return copy_ascii_to_a(str, buf, cchBuf);
}

WASM_EXPORT UINT oleacc_get_event_name_w(DWORD event, LPWSTR buf, UINT cchBuf) {
    LPCSTR str = lookup_event_str(event);
    if (!str) {
        if (buf && cchBuf > 0) {
            buf[0] = (WCHAR)0;
        }
        return 0;
    }
    return copy_ascii_to_w(str, buf, cchBuf);
}

/* ---- Accessible object static registry ---- */

WASM_EXPORT void oleacc_registry_reset(void) {
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        g_objects[i].used = FALSE;
    }
    for (UINT i = 0; i < OLEACC_MAX_LRESULTS; i++) {
        g_lresults[i].used = FALSE;
    }
    g_next_gen = 1U;
    g_next_lresult = 1L;
}

WASM_EXPORT UINT oleacc_registry_count(void) {
    UINT count = 0;
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        if (g_objects[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD oleacc_registry_register(
    HWND  hwnd,
    DWORD idObject,
    DWORD role,
    DWORD state,
    LONG  childCount,
    DWORD pid)
{
    if (hwnd == 0U || !oleacc_is_valid_objid((LONG)idObject)) {
        return 0U;
    }
    if (role == 0U) {
        role = oleacc_objid_to_role((LONG)idObject);
        if (role == 0U) {
            role = ROLE_SYSTEM_CLIENT;
        }
    }
    if (!oleacc_is_valid_role(role) || childCount < 0) {
        return 0U;
    }

    OleaccObject *obj = find_object_by_hwnd_objid(hwnd, idObject);
    if (!obj) {
        obj = alloc_object_slot();
        if (!obj) {
            return 0U;
        }
        obj->hwnd = hwnd;
        obj->idObject = idObject;
    }
    obj->role = role;
    obj->state = state & STATE_SYSTEM_VALID;
    obj->childCount = childCount;
    obj->pid = pid;
    return obj->handle;
}

WASM_EXPORT BOOL oleacc_registry_unregister(HWND hwnd, DWORD idObject) {
    OleaccObject *obj = find_object_by_hwnd_objid(hwnd, idObject);
    if (!obj) {
        return FALSE;
    }
    obj->used = FALSE;
    return TRUE;
}

WASM_EXPORT BOOL oleacc_registry_set_rect(
    DWORD accHandle,
    LONG  left,
    LONG  top,
    LONG  right,
    LONG  bottom)
{
    OleaccObject *obj = find_object_by_handle(accHandle);
    if (!obj || right < left || bottom < top) {
        return FALSE;
    }
    obj->left = left;
    obj->top = top;
    obj->right = right;
    obj->bottom = bottom;
    obj->hasRect = TRUE;
    return TRUE;
}

WASM_EXPORT BOOL oleacc_registry_set_state(DWORD accHandle, DWORD state) {
    OleaccObject *obj = find_object_by_handle(accHandle);
    if (!obj) {
        return FALSE;
    }
    obj->state = state & STATE_SYSTEM_VALID;
    return TRUE;
}

WASM_EXPORT BOOL oleacc_registry_get_info(
    DWORD  accHandle,
    DWORD *outRole,
    DWORD *outState,
    LONG  *outChildCount,
    DWORD *outPid)
{
    OleaccObject *obj = find_object_by_handle(accHandle);
    if (!obj) {
        return FALSE;
    }
    if (outRole) {
        *outRole = obj->role;
    }
    if (outState) {
        *outState = obj->state;
    }
    if (outChildCount) {
        *outChildCount = obj->childCount;
    }
    if (outPid) {
        *outPid = obj->pid;
    }
    return TRUE;
}

/* ---- Core oleacc.dll APIs backed by the static registry ---- */

WASM_EXPORT HRESULT WindowFromAccessibleObject(DWORD pacc, HWND *phwnd) {
    if (!phwnd) {
        return E_POINTER;
    }
    OleaccObject *obj = find_object_by_handle(pacc);
    if (!obj) {
        *phwnd = 0U;
        return E_INVALIDARG;
    }
    *phwnd = obj->hwnd;
    return S_OK;
}

WASM_EXPORT HRESULT AccessibleObjectFromWindow(
    HWND        hwnd,
    DWORD       dwId,
    const BYTE *riid,
    DWORD      *ppvObject)
{
    (void)riid;
    if (!ppvObject) {
        return E_POINTER;
    }
    *ppvObject = 0U;
    if (hwnd == 0U || !oleacc_is_valid_objid((LONG)dwId)) {
        return E_INVALIDARG;
    }
    OleaccObject *obj = find_object_by_hwnd_objid(hwnd, dwId);
    if (!obj) {
        return E_FAIL;
    }
    obj->refCount++;
    *ppvObject = obj->handle;
    return S_OK;
}

WASM_EXPORT HRESULT CreateStdAccessibleObject(
    HWND        hwnd,
    LONG        idObject,
    const BYTE *riid,
    DWORD      *ppvObject)
{
    (void)riid;
    if (!ppvObject) {
        return E_POINTER;
    }
    *ppvObject = 0U;
    if (hwnd == 0U || !oleacc_is_valid_objid(idObject)) {
        return E_INVALIDARG;
    }
    DWORD role = oleacc_objid_to_role(idObject);
    if (role == 0U) {
        role = ROLE_SYSTEM_CLIENT;
    }
    DWORD handle = oleacc_registry_register(
        hwnd, (DWORD)idObject, role, STATE_SYSTEM_NORMAL, 0, 0U);
    if (handle == 0U) {
        return E_OUTOFMEMORY;
    }
    *ppvObject = handle;
    return S_OK;
}

WASM_EXPORT HRESULT AccessibleObjectFromEvent(
    HWND   hwnd,
    DWORD  dwId,
    DWORD  dwChildId,
    DWORD *ppacc,
    LONG  *pvarChild)
{
    if (!ppacc || !pvarChild) {
        return E_POINTER;
    }
    *ppacc = 0U;
    *pvarChild = CHILDID_SELF;
    if (hwnd == 0U || !oleacc_is_valid_objid((LONG)dwId)) {
        return E_INVALIDARG;
    }
    OleaccObject *obj = find_object_by_hwnd_objid(hwnd, dwId);
    if (!obj) {
        return E_FAIL;
    }
    if (!oleacc_validate_child_id((LONG)dwChildId, obj->childCount)) {
        return E_INVALIDARG;
    }
    obj->refCount++;
    *ppacc = obj->handle;
    *pvarChild = (LONG)dwChildId;
    return S_OK;
}

WASM_EXPORT HRESULT AccessibleObjectFromPoint(
    LONG   ptX,
    LONG   ptY,
    DWORD *ppacc,
    LONG  *pvarChild)
{
    if (!ppacc || !pvarChild) {
        return E_POINTER;
    }
    *ppacc = 0U;
    *pvarChild = CHILDID_SELF;
    OleaccObject *best = NULL;
    LONG bestArea = 0;
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        OleaccObject *obj = &g_objects[i];
        if (!obj->used || !obj->hasRect) {
            continue;
        }
        if ((obj->state & STATE_SYSTEM_INVISIBLE) != 0U) {
            continue;
        }
        if (ptX >= obj->left && ptX < obj->right &&
            ptY >= obj->top && ptY < obj->bottom) {
            LONG area = (obj->right - obj->left) * (obj->bottom - obj->top);
            if (!best || area < bestArea) {
                best = obj;
                bestArea = area;
            }
        }
    }
    if (!best) {
        return E_FAIL;
    }
    best->refCount++;
    *ppacc = best->handle;
    *pvarChild = CHILDID_SELF;
    return S_OK;
}

WASM_EXPORT HRESULT AccessibleChildren(
    DWORD  paccContainer,
    LONG   iChildStart,
    LONG   cChildren,
    LONG  *rgvarChildIds,
    LONG  *pcObtained)
{
    if (!rgvarChildIds || !pcObtained) {
        return E_POINTER;
    }
    *pcObtained = 0;
    OleaccObject *obj = find_object_by_handle(paccContainer);
    if (!obj) {
        return E_INVALIDARG;
    }
    if (iChildStart < 0 || cChildren < 0) {
        return E_INVALIDARG;
    }
    LONG available = obj->childCount - iChildStart;
    if (available <= 0 || cChildren == 0) {
        return (cChildren == 0) ? S_OK : S_FALSE;
    }
    LONG count = (cChildren < available) ? cChildren : available;
    for (LONG i = 0; i < count; i++) {
        rgvarChildIds[i] = iChildStart + i + 1;
    }
    *pcObtained = count;
    return (count == cChildren) ? S_OK : S_FALSE;
}

WASM_EXPORT DWORD GetProcessHandleFromHwnd(HWND hwnd) {
    if (hwnd == 0U) {
        return 0U;
    }
    for (UINT i = 0; i < OLEACC_MAX_OBJECTS; i++) {
        if (g_objects[i].used && g_objects[i].hwnd == hwnd && g_objects[i].pid != 0U) {
            return g_objects[i].pid;
        }
    }
    return 0U;
}

WASM_EXPORT LONG LresultFromObject(const BYTE *riid, DWORD wParam, DWORD punk) {
    (void)riid;
    (void)wParam;
    OleaccObject *obj = find_object_by_handle(punk);
    if (!obj) {
        return E_INVALIDARG;
    }
    for (UINT i = 0; i < OLEACC_MAX_LRESULTS; i++) {
        if (!g_lresults[i].used) {
            LONG token = OLEACC_LRESULT_BASE + (g_next_lresult++);
            g_lresults[i].used = TRUE;
            g_lresults[i].lresult = token;
            g_lresults[i].accHandle = punk;
            obj->refCount++;
            return token;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT ObjectFromLresult(
    LONG        lResult,
    const BYTE *riid,
    DWORD       wParam,
    DWORD      *ppvObject)
{
    (void)riid;
    (void)wParam;
    if (!ppvObject) {
        return E_POINTER;
    }
    *ppvObject = 0U;
    for (UINT i = 0; i < OLEACC_MAX_LRESULTS; i++) {
        if (g_lresults[i].used && g_lresults[i].lresult == lResult) {
            OleaccObject *obj = find_object_by_handle(g_lresults[i].accHandle);
            if (!obj) {
                g_lresults[i].used = FALSE;
                return E_HANDLE;
            }
            *ppvObject = obj->handle;
            g_lresults[i].used = FALSE;
            return S_OK;
        }
    }
    return E_INVALIDARG;
}
