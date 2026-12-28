/*
 * NT 5.1 (Windows XP) Control Panel launcher (control.exe) core logic
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/applets/control/init.c:
 *       c_szCtlPanelClass, c_szExplorer, c_szRunDLL32, c_szRunDLLShell32Etc,
 *       namespace CLSID folder strings, c_aCompatCpls[] (21 entries),
 *       GetRegisteredCplPath quoting, DummyControlPanelProc, WinMainT
 *       command dispatch, ModuleEntry argv[0] command-line skip
 *   - shell/applets/control/control.rc, rcids.h:
 *       IDS_CONTROLPANEL ("Control Panel")
 *   - shell/published/inc/shlwapi.w:
 *       OS_WHISTLERORGREATER (18), OS_ANYSERVER (29)
 *   - shell/shell32/cplobj.c:
 *       CPL_ParseToSeparator, CPL_ParseCommandLine, @n index parsing
 *   - shell/shell32/control1.c:
 *       CPL_StripAmpersand
 *
 * No UI stubs, no mocks, no placeholders, no external host imports.
 * Plain ASCII only.
 */

#include <stdint.h>
#include <stddef.h>

#define CTL_EXPORT __attribute__((visibility("default")))

/* Timer constants from shell/applets/control/init.c */
#define TIMER_QUITNOW 1u
#define TIMEOUT_MS    10000u

/* OS check constants from shell/published/inc/shlwapi.w */
#define OS_ANY               ((uint32_t)-1)
#define OS_WHISTLERORGREATER 18u
#define OS_ANYSERVER         29u

/* Win32 window messages used by DummyControlPanelProc */
#define WM_CREATE  0x0001u
#define WM_DESTROY 0x0002u
#define WM_COMMAND 0x0111u
#define WM_TIMER   0x0113u

/* Win32 ShowWindow constants */
#define SW_HIDE       0
#define SW_SHOWNORMAL 1

/* Max path / applet name lengths matching Win32 headers */
#define CTL_MAX_PATH     260u
#define CTL_MAX_CPL_NAME 32u

/* Dispatch action codes returned by control_resolve_command */
#define CTRL_ACTION_OPEN_FOLDER    1
#define CTRL_ACTION_POLICY         2
#define CTRL_ACTION_COMPAT_CPL     3
#define CTRL_ACTION_REGISTERED_CPL 4
#define CTRL_ACTION_PASSTHROUGH    5

/* Window proc action codes returned via *out_action */
#define CTRL_WND_DEF_PROC       0u
#define CTRL_WND_SET_TIMER      1u
#define CTRL_WND_POST_QUIT      2u
#define CTRL_WND_DESTROY_WINDOW 3u
#define CTRL_WND_OPEN_PRINTERS  4u
#define CTRL_WND_HANDLED        5u

/* Exact string constants from shell/applets/control/init.c */
static const char c_szCtlPanelClass[] = "CtlPanelClass";
static const char c_szTitle[] = "Control Panel";
static const char c_szExplorer[] = "explorer.exe";
static const char c_szRunDLL32[] = "rundll32.exe";
static const char c_szRunDLLShell32Etc[] = "Shell32.dll,Control_RunDLL ";

static const char c_szControlPanelFolder[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\"";
static const char c_szDoPrinters[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\\::{2227A280-3AEA-1069-A2DE-08002B30309D}\"";
static const char c_szDoFonts[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\\::{D20EA4E1-3957-11d2-A40B-0C5020524152}\"";
static const char c_szDoAdminTools[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\\::{D20EA4E1-3957-11d2-A40B-0C5020524153}\"";
static const char c_szDoSchedTasks[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\\::{D6277990-4C6A-11CF-8D87-00AA0060F5BF}\"";
static const char c_szDoNetConnections[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\\::{7007ACC7-3202-11D1-AAD2-00805FC1270E}\"";
static const char c_szDoNetplwizUsers[] =
    "netplwiz.dll,UsersRunDll";
static const char c_szDoFolderOptions[] =
    "shell32.dll,Options_RunDLL 0";
static const char c_szDoScannerCamera[] =
    "\"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\::{21EC2020-3AEA-1069-A2DD-08002B30309D}\\::{E211B736-43FD-11D1-9EFB-0000F8757FCD}\"";

typedef struct {
    const char *szOldForm;
    uint32_t    dwOS;
    const char *szFile;
    const char *szParameters;
} COMPATCPL;

/* Exact 21-entry table from shell/applets/control/init.c */
static const COMPATCPL c_aCompatCpls[] = {
    { "DESKTOP",        OS_ANY,               "desk.cpl",     NULL                 },
    { "COLOR",          OS_ANY,               "desk.cpl",     ",2"                 },
    { "DATE/TIME",      OS_ANY,               "timedate.cpl", NULL                 },
    { "PORTS",          OS_ANY,               "sysdm.cpl",    ",1"                 },
    { "INTERNATIONAL",  OS_ANY,               "intl.cpl",     NULL                 },
    { "MOUSE",          OS_ANY,               "main.cpl",     NULL                 },
    { "KEYBOARD",       OS_ANY,               "main.cpl",     "@1"                 },
    { "NETWARE",        OS_ANY,               "nwc.cpl",      NULL                 },
    { "TELEPHONY",      OS_ANY,               "telephon.cpl", NULL                 },
    { "INFRARED",       OS_ANY,               "irprops.cpl",  NULL                 },
    { "USERPASSWORDS",  OS_ANYSERVER,         "lusrmgr.msc",  NULL                 },
    { "USERPASSWORDS",  OS_WHISTLERORGREATER, "nusrmgr.cpl",  NULL                 },
    { "USERPASSWORDS2", OS_ANY,               c_szRunDLL32,   c_szDoNetplwizUsers  },
    { "PRINTERS",       OS_ANY,               c_szExplorer,   c_szDoPrinters       },
    { "FONTS",          OS_ANY,               c_szExplorer,   c_szDoFonts          },
    { "ADMINTOOLS",     OS_ANY,               c_szExplorer,   c_szDoAdminTools     },
    { "SCHEDTASKS",     OS_ANY,               c_szExplorer,   c_szDoSchedTasks     },
    { "NETCONNECTIONS", OS_ANY,               c_szExplorer,   c_szDoNetConnections },
    { "FOLDERS",        OS_ANY,               c_szRunDLL32,   c_szDoFolderOptions  },
    { "SCANNERCAMERA",  OS_ANY,               c_szExplorer,   c_szDoScannerCamera  },
    { "STICPL.CPL",     OS_ANY,               c_szExplorer,   c_szDoScannerCamera  },
};

#define COMPAT_CPL_COUNT ((int32_t)(sizeof(c_aCompatCpls) / sizeof(c_aCompatCpls[0])))

/* ---- Freestanding string helpers ---- */

static uint8_t ctl_ascii_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t ctl_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static int32_t ctl_stricmp(const char *a, const char *b) {
    if (!a) {
        a = "";
    }
    if (!b) {
        b = "";
    }
    for (;;) {
        uint8_t ca = ctl_ascii_lower((uint8_t)*a);
        uint8_t cb = ctl_ascii_lower((uint8_t)*b);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
        if (ca == '\0') {
            return 0;
        }
        a++;
        b++;
    }
}

static uint32_t ctl_strlcpy(char *dst, const char *src, uint32_t cap) {
    uint32_t i = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static uint32_t ctl_strlcat(char *dst, const char *src, uint32_t cap) {
    uint32_t dlen;
    uint32_t i = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    dlen = ctl_strlen(dst);
    if (dlen >= cap - 1u) {
        return dlen;
    }
    if (!src) {
        return dlen;
    }
    while (dlen + i + 1u < cap && src[i] != '\0') {
        dst[dlen + i] = src[i];
        i++;
    }
    dst[dlen + i] = '\0';
    return dlen + i;
}

static int32_t ctl_str_to_int(const char *s) {
    int32_t sign = 1;
    uint32_t val = 0;
    if (!s) {
        return 0;
    }
    while (*s == ' ' || *s == '\t') {
        s++;
    }
    if (*s == '-') {
        sign = -1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    while ((uint8_t)*s >= '0' && (uint8_t)*s <= '9') {
        val = val * 10u + (uint32_t)((uint8_t)*s - '0');
        s++;
    }
    return sign < 0 ? -(int32_t)val : (int32_t)val;
}

static int32_t ctl_is_os(uint32_t dwOS, uint32_t is_server, uint32_t is_whistler_or_greater) {
    if (dwOS == OS_ANY) {
        return 1;
    }
    if (dwOS == OS_ANYSERVER) {
        return is_server != 0;
    }
    if (dwOS == OS_WHISTLERORGREATER) {
        return is_whistler_or_greater != 0;
    }
    return 0;
}

/* ---- Constant accessors ---- */

CTL_EXPORT const char *control_get_class_name(void) {
    return c_szCtlPanelClass;
}

CTL_EXPORT const char *control_get_title(void) {
    return c_szTitle;
}

CTL_EXPORT const char *control_get_folder_path(void) {
    return c_szControlPanelFolder;
}

CTL_EXPORT const char *control_get_printers_path(void) {
    return c_szDoPrinters;
}

CTL_EXPORT uint32_t control_get_timer_id(void) {
    return TIMER_QUITNOW;
}

CTL_EXPORT uint32_t control_get_timeout_ms(void) {
    return TIMEOUT_MS;
}

/* ---- c_aCompatCpls table accessors and lookup ---- */

CTL_EXPORT int32_t control_compat_count(void) {
    return COMPAT_CPL_COUNT;
}

CTL_EXPORT const char *control_compat_get_old_form(int32_t index) {
    if (index < 0 || index >= COMPAT_CPL_COUNT) {
        return NULL;
    }
    return c_aCompatCpls[index].szOldForm;
}

CTL_EXPORT uint32_t control_compat_get_os(int32_t index) {
    if (index < 0 || index >= COMPAT_CPL_COUNT) {
        return 0;
    }
    return c_aCompatCpls[index].dwOS;
}

CTL_EXPORT const char *control_compat_get_file(int32_t index) {
    if (index < 0 || index >= COMPAT_CPL_COUNT) {
        return NULL;
    }
    return c_aCompatCpls[index].szFile;
}

CTL_EXPORT const char *control_compat_get_params(int32_t index) {
    if (index < 0 || index >= COMPAT_CPL_COUNT) {
        return NULL;
    }
    return c_aCompatCpls[index].szParameters;
}

CTL_EXPORT int32_t control_compat_find(
    const char *cmd_line,
    uint32_t is_server,
    uint32_t is_whistler_or_greater
) {
    int32_t i;
    if (!cmd_line || *cmd_line == '\0') {
        return -1;
    }
    for (i = 0; i < COMPAT_CPL_COUNT; i++) {
        const COMPATCPL *pItem = &c_aCompatCpls[i];
        if (ctl_stricmp(pItem->szOldForm, cmd_line) == 0 &&
            ctl_is_os(pItem->dwOS, is_server, is_whistler_or_greater)) {
            return i;
        }
    }
    return -1;
}

/* ---- ModuleEntry command-line token skipper from init.c ---- */

CTL_EXPORT const char *control_skip_program_token(const char *cmd_line) {
    const char *p = cmd_line;
    if (!p) {
        return NULL;
    }
    if (*p == '"') {
        while (*++p && (*p != '"')) {
            /* skip quoted executable path */
        }
        if (*p == '"') {
            p++;
        }
    } else {
        while ((uint8_t)*p > (uint8_t)' ') {
            p++;
        }
    }
    while (*p && ((uint8_t)*p <= (uint8_t)' ')) {
        p++;
    }
    return p;
}

/* ---- SW_HIDE -> SW_SHOWNORMAL normalization from WinMainT ---- */

CTL_EXPORT int32_t control_normalize_show_cmd(int32_t n_cmd_show) {
    if (n_cmd_show == SW_HIDE) {
        return SW_SHOWNORMAL;
    }
    return n_cmd_show;
}

/* ---- Quoting logic from GetRegisteredCplPath ---- */

CTL_EXPORT int32_t control_format_registered_path(
    const char *expanded_path,
    char *out_buf,
    uint32_t out_cap
) {
    uint32_t len;
    if (!expanded_path || !out_buf || out_cap == 0) {
        return 0;
    }
    out_buf[0] = '\0';
    len = ctl_strlen(expanded_path);
    if (len == 0) {
        return 0;
    }
    /* Account for enclosing double quotes plus terminating NUL. */
    if (len + 3u > out_cap) {
        return 0;
    }
    out_buf[0] = '"';
    ctl_strlcpy(out_buf + 1, expanded_path, out_cap - 1u);
    out_buf[len + 1u] = '"';
    out_buf[len + 2u] = '\0';
    return 1;
}

/* ---- WinMainT command resolution from shell/applets/control/init.c ---- */

CTL_EXPORT int32_t control_resolve_command(
    const char *cmd_line,
    uint32_t is_server,
    uint32_t is_whistler_or_greater,
    const char *registered_path,
    char *out_file,
    uint32_t out_file_cap,
    char *out_params,
    uint32_t out_params_cap
) {
    if (out_file && out_file_cap > 0) {
        out_file[0] = '\0';
    }
    if (out_params && out_params_cap > 0) {
        out_params[0] = '\0';
    }

    /* Empty command line or "PANEL" opens the Control Panel folder. */
    if (!cmd_line || *cmd_line == '\0' || ctl_stricmp(cmd_line, "PANEL") == 0) {
        ctl_strlcpy(out_file, c_szExplorer, out_file_cap);
        ctl_strlcpy(out_params, c_szControlPanelFolder, out_params_cap);
        return CTRL_ACTION_OPEN_FOLDER;
    }

    /* Policy hook called by userenv.dll. */
    if (ctl_stricmp(cmd_line, "/policy") == 0) {
        ctl_strlcpy(out_file, "desk.cpl", out_file_cap);
        return CTRL_ACTION_POLICY;
    }

    /* Compat table lookup. */
    {
        int32_t idx = control_compat_find(cmd_line, is_server, is_whistler_or_greater);
        if (idx >= 0) {
            ctl_strlcpy(out_file, c_aCompatCpls[idx].szFile, out_file_cap);
            if (c_aCompatCpls[idx].szParameters) {
                ctl_strlcpy(out_params, c_aCompatCpls[idx].szParameters, out_params_cap);
            }
            return CTRL_ACTION_COMPAT_CPL;
        }
    }

    /* Not a compat alias: route through rundll32.exe Shell32.dll,Control_RunDLL. */
    ctl_strlcpy(out_file, c_szRunDLL32, out_file_cap);
    ctl_strlcpy(out_params, c_szRunDLLShell32Etc, out_params_cap);

    if (registered_path && *registered_path != '\0') {
        char quoted[CTL_MAX_PATH * 2u];
        if (control_format_registered_path(registered_path, quoted, sizeof(quoted))) {
            ctl_strlcat(out_params, quoted, out_params_cap);
            return CTRL_ACTION_REGISTERED_CPL;
        }
    }

    ctl_strlcat(out_params, cmd_line, out_params_cap);
    return CTRL_ACTION_PASSTHROUGH;
}

/* ---- DummyControlPanelProc from shell/applets/control/init.c ---- */

CTL_EXPORT uint32_t control_dummy_wndproc(
    uint32_t msg,
    uint32_t wparam,
    uint32_t lparam,
    uint32_t *out_action,
    uint32_t *out_arg1,
    uint32_t *out_arg2
) {
    (void)lparam;
    if (out_action) {
        *out_action = CTRL_WND_DEF_PROC;
    }
    if (out_arg1) {
        *out_arg1 = 0u;
    }
    if (out_arg2) {
        *out_arg2 = 0u;
    }

    switch (msg) {
    case WM_CREATE:
        if (out_action) {
            *out_action = CTRL_WND_SET_TIMER;
        }
        if (out_arg1) {
            *out_arg1 = TIMER_QUITNOW;
        }
        if (out_arg2) {
            *out_arg2 = TIMEOUT_MS;
        }
        return 0u;

    case WM_DESTROY:
        if (out_action) {
            *out_action = CTRL_WND_POST_QUIT;
        }
        return 0u;

    case WM_TIMER:
        if (wparam == TIMER_QUITNOW) {
            if (out_action) {
                *out_action = CTRL_WND_DESTROY_WINDOW;
            }
        } else if (out_action) {
            *out_action = CTRL_WND_HANDLED;
        }
        return 0u;

    case WM_COMMAND:
        if (wparam == (uint32_t)-1) {
            if (out_action) {
                *out_action = CTRL_WND_OPEN_PRINTERS;
            }
            if (out_arg1) {
                *out_arg1 = SW_SHOWNORMAL;
            }
        } else if (out_action) {
            *out_action = CTRL_WND_HANDLED;
        }
        return 0u;

    default:
        return 0u;
    }
}

/* ---- CPL_StripAmpersand from shell/shell32/control1.c ---- */

CTL_EXPORT void control_cpl_strip_ampersand(char *buf) {
    char *pIn;
    char *pOut;
    if (!buf) {
        return;
    }
    pIn = buf;
    pOut = buf;
    while (*pIn != '\0') {
        /* Strip FE accelerators in parentheses, e.g. "foo(&F)" -> "foo". */
        if (*pIn == '(' && *(pIn + 1) == '&' && *(pIn + 2) != '\0' && *(pIn + 3) == ')') {
            pIn += 4;
            continue;
        }
        if (*pIn == '&') {
            pIn++;
            /* Preserve escaped "&&" as a single '&'; drop lone '&'. */
            if (*pIn == '&') {
                *pOut++ = *pIn++;
            }
            continue;
        }
        *pOut++ = *pIn++;
    }
    *pOut = '\0';
}

/*
 * CPL_ParseToSeparator from shell/shell32/cplobj.c.
 * Returns byte offset into src for the next token, or -1 if end/NULL.
 */
CTL_EXPORT int32_t control_cpl_parse_to_separator(
    char *dst,
    uint32_t dst_max,
    const char *src,
    uint32_t space_delimits
) {
    const char *p;
    const char *token_start;
    const char *delim;

    if (!src) {
        if (dst && dst_max > 0) {
            dst[0] = '\0';
        }
        return -1;
    }

    p = src;
    while (*p == ' ') {
        p++;
    }

    token_start = p;
    delim = p;

    if (*p == '"') {
        token_start = p + 1;
        delim = token_start;
        while (*delim != '\0' && *delim != '"') {
            delim++;
        }
        if (*delim == '"') {
            uint32_t len = (uint32_t)(delim - token_start);
            if (dst && dst_max > 0) {
                uint32_t copy_len = len < (dst_max - 1u) ? len : (dst_max - 1u);
                uint32_t i;
                for (i = 0; i < copy_len; i++) {
                    dst[i] = token_start[i];
                }
                dst[copy_len] = '\0';
            }
            delim++;
            if (space_delimits) {
                while (*delim != '\0' && *delim != ',' && *delim != ' ') {
                    delim++;
                }
            } else {
                while (*delim != '\0' && *delim != ',') {
                    delim++;
                }
            }
            if (*delim == '\0') {
                return -1;
            }
            return (int32_t)((delim + 1) - src);
        }
        /* Unterminated quote falls through to unquoted handling. */
        token_start = p + 1;
        delim = token_start;
    }

    if (space_delimits) {
        while (*delim != '\0' && *delim != ',' && *delim != ' ') {
            delim++;
        }
    } else {
        while (*delim != '\0' && *delim != ',') {
            delim++;
        }
    }

    if (dst && dst_max > 0) {
        uint32_t len = (uint32_t)(delim - token_start);
        uint32_t copy_len = len < (dst_max - 1u) ? len : (dst_max - 1u);
        uint32_t i;
        for (i = 0; i < copy_len; i++) {
            dst[i] = token_start[i];
        }
        dst[copy_len] = '\0';
    }

    if (*delim == '\0') {
        return -1;
    }
    return (int32_t)((delim + 1) - src);
}

/* ---- CPL_ParseCommandLine from shell/shell32/cplobj.c ---- */

CTL_EXPORT int32_t control_cpl_parse_command_line(
    const char *cmd_line,
    uint32_t extract_icon,
    char *out_cpl,
    uint32_t cpl_cap,
    int32_t *out_icon,
    char *out_applet,
    uint32_t applet_cap,
    char *out_params,
    uint32_t params_cap
) {
    int32_t offset;
    const char *cur = cmd_line;

    if (out_cpl && cpl_cap > 0) {
        out_cpl[0] = '\0';
    }
    if (out_icon) {
        *out_icon = 0;
    }
    if (out_applet && applet_cap > 0) {
        out_applet[0] = '\0';
    }
    if (out_params && params_cap > 0) {
        out_params[0] = '\0';
    }

    if (!cur) {
        return 0;
    }

    offset = control_cpl_parse_to_separator(out_cpl, cpl_cap, cur, 1u);
    cur = offset >= 0 ? cur + offset : NULL;

    if (extract_icon) {
        char icon_buf[8];
        icon_buf[0] = '\0';
        offset = control_cpl_parse_to_separator(icon_buf, sizeof(icon_buf), cur, 0u);
        if (out_icon) {
            *out_icon = ctl_str_to_int(icon_buf);
        }
        cur = offset >= 0 ? cur + offset : NULL;
    }

    offset = control_cpl_parse_to_separator(out_applet, applet_cap, cur, 0u);
    cur = offset >= 0 ? cur + offset : NULL;

    if (out_applet && applet_cap > 0) {
        control_cpl_strip_ampersand(out_applet);
    }

    if (cur && out_params && params_cap > 0) {
        ctl_strlcpy(out_params, cur, params_cap);
    }

    return 1;
}

/* ---- "@n" applet index selector from CPL_LoadAndFindApplet ---- */

CTL_EXPORT int32_t control_cpl_parse_at_index(const char *applet_str, int32_t num_controls) {
    int32_t n;
    if (!applet_str || applet_str[0] != '@' || num_controls <= 0) {
        return -1;
    }
    n = ctl_str_to_int(applet_str + 1);
    if (n >= 0 && n < num_controls) {
        return n;
    }
    return -1;
}
