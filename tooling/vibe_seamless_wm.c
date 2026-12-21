/*
 * vibe_seamless_wm.c: Lightweight Win32 Seamless Mode WM & Shortcut Agent.
 *
 * Bridges the vibeOS/vibeBox host window and .desktop shortcut table exposed
 * on x86 I/O ports 0x051D (data byte stream) and 0x051E (control register)
 * into native Win32 proxy HWNDs so Windows' taskbar and Alt+Tab switcher
 * display and switch between Windows and Linux host windows in one unified UI.
 *
 * Also materializes merged Linux host .desktop shortcuts on the Windows
 * Desktop as .bat stubs invoking C:\VibeOS\vibeapp.exe --host-exec <id>, and
 * removes only the stubs it created when seamless mode turns off or on exit.
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif

#include <windows.h>
#include <shlobj.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* -------------------------------------------------------------------------- */
/* Protocol constants (matches vibe-dev seamless_bridge.rs)                   */
/* -------------------------------------------------------------------------- */

#define VSWM_PORT_DATA         0x051Du
#define VSWM_PORT_CTRL         0x051Eu

#define VSWM_MAGIC_0           'V'
#define VSWM_MAGIC_1           'S'
#define VSWM_MAGIC_2           'W'
#define VSWM_MAGIC_3           'M'
#define VSWM_VERSION           1u

/* Host bridge control register commands (written to 0x051E). */
#define CMD_RESET_READ         1u
#define CMD_COMMIT_CMD         2u
#define CMD_PING               3u

/* Guest -> Host command opcodes (framed on 0x051D, committed via 0x051E). */
#define G2H_FOCUS              1u
#define G2H_MINIMIZE           2u
#define G2H_MAXIMIZE           3u
#define G2H_RESTORE            4u
#define G2H_MOVE_RESIZE        5u
#define G2H_CLOSE              6u
#define G2H_LAUNCH_SHORTCUT    7u
#define G2H_TOGGLE_SEAMLESS    8u

/* HostWindowEntry.flags bits. */
#define FLAG_VISIBLE           (1u << 0)
#define FLAG_MINIMIZED         (1u << 1)
#define FLAG_MAXIMIZED         (1u << 2)
#define FLAG_FOCUSED           (1u << 3)
#define FLAG_LINUX_HOST        (1u << 4)

/* Resource caps for bounded, crash-safe parsing. */
#define VSWM_MAX_WINDOWS       64
#define VSWM_MAX_SHORTCUTS     128
#define VSWM_MAX_TITLE_UTF8    256
#define VSWM_MAX_ID_UTF8       192
#define VSWM_MAX_NAME_UTF8     192
#define VSWM_MAX_EXEC_UTF8     256
#define VSWM_MAX_ICON_UTF8     256
#define VSWM_MAX_SNAPSHOT_BYTES 65536u
#define VSWM_MAX_CMD_BYTES     512u

#define TIMER_POLL_ID          1u
#define POLL_INTERVAL_MS       120u

#define CTRL_WND_CLASS         L"VibeSeamlessCtrlWnd"
#define PROXY_WND_CLASS        L"VibeSeamlessProxyWnd"
#define SINGLE_INSTANCE_MUTEX  L"Local\\VibeSeamlessWmMutex"
#define VIBEAPP_EXE_PATH       "C:\\VibeOS\\vibeapp.exe"

/* -------------------------------------------------------------------------- */
/* Data structures                                                            */
/* -------------------------------------------------------------------------- */

typedef struct {
    uint64_t host_wid;
    char     title[VSWM_MAX_TITLE_UTF8];
    int32_t  x;
    int32_t  y;
    int32_t  w;
    int32_t  h;
    uint32_t flags;
} HostWindowInfo;

typedef struct {
    char id[VSWM_MAX_ID_UTF8];
    char name[VSWM_MAX_NAME_UTF8];
    char exec[VSWM_MAX_EXEC_UTF8];
    char icon[VSWM_MAX_ICON_UTF8];
} HostShortcutInfo;

typedef struct {
    uint8_t          enabled;
    uint64_t         seq;
    uint32_t         win_count;
    uint32_t         shortcut_count;
    HostWindowInfo   windows[VSWM_MAX_WINDOWS];
    HostShortcutInfo shortcuts[VSWM_MAX_SHORTCUTS];
} HostSnapshot;

typedef struct {
    int      in_use;
    uint64_t host_wid;
    HWND     hwnd;
    int      syncing;
    uint32_t last_flags;
    int32_t  last_x;
    int32_t  last_y;
    int32_t  last_w;
    int32_t  last_h;
    char     last_title[VSWM_MAX_TITLE_UTF8];
} ProxySlot;

typedef struct {
    int   in_use;
    char  id[VSWM_MAX_ID_UTF8];
    WCHAR path[MAX_PATH];
} CreatedStub;

typedef struct {
    uint8_t  buf[VSWM_MAX_CMD_BYTES];
    uint32_t len;
} CmdBuf;

/* -------------------------------------------------------------------------- */
/* Globals                                                                    */
/* -------------------------------------------------------------------------- */

static HINSTANCE   g_hinst = NULL;
static HWND        g_ctrl_hwnd = NULL;
static int         g_port_io_available = 1;
static uint64_t    g_last_seq = 0;
static int         g_have_snapshot = 0;
static uint8_t     g_seamless_enabled = 0;
static WCHAR       g_desktop_dir[MAX_PATH];
static ProxySlot   g_proxies[VSWM_MAX_WINDOWS];
static CreatedStub g_stubs[VSWM_MAX_SHORTCUTS];

/* -------------------------------------------------------------------------- */
/* Fault-guarded x86 port I/O (Ring-3 NT safe)                                */
/* -------------------------------------------------------------------------- */

#if defined(__i386__) && defined(__GNUC__)

static EXCEPTION_DISPOSITION __cdecl port_io_seh(
    EXCEPTION_RECORD *rec,
    void *frame,
    CONTEXT *ctx,
    void *disp
) {
    (void)rec;
    (void)disp;
    ctx->Eip = ((DWORD *)frame)[2];
    ((DWORD *)frame)[3] = 1; /* faulted flag */
    return ExceptionContinueExecution;
}

static int hw_inb(uint16_t port, uint8_t *out) {
    if (!g_port_io_available) return 0;
    volatile struct {
        DWORD next;
        DWORD handler;
        DWORD recover_eip;
        DWORD faulted;
    } reg;
    reg.handler = (DWORD)(uintptr_t)port_io_seh;
    reg.faulted = 0;
    DWORD saved_next = 0;
    uint8_t val = 0;
    __asm__ __volatile__(
        "movl $1f, %[rec]\n\t"
        "movl %%fs:0, %[tmp]\n\t"
        "movl %[tmp], %[nxt]\n\t"
        "movl %[regp], %%fs:0\n\t"
        "inb %[port], %[val]\n\t"
        "1:\n\t"
        "movl %[tmp], %%fs:0\n\t"
        : [tmp] "=&r"(saved_next),
          [nxt] "=m"(reg.next),
          [rec] "=m"(reg.recover_eip),
          [val] "=a"(val)
        : [regp] "r"(&reg), [port] "Nd"(port)
        : "memory"
    );
    if (reg.faulted) {
        g_port_io_available = 0;
        return 0;
    }
    *out = val;
    return 1;
}

static int hw_outb(uint16_t port, uint8_t val) {
    if (!g_port_io_available) return 0;
    volatile struct {
        DWORD next;
        DWORD handler;
        DWORD recover_eip;
        DWORD faulted;
    } reg;
    reg.handler = (DWORD)(uintptr_t)port_io_seh;
    reg.faulted = 0;
    DWORD saved_next = 0;
    __asm__ __volatile__(
        "movl $1f, %[rec]\n\t"
        "movl %%fs:0, %[tmp]\n\t"
        "movl %[tmp], %[nxt]\n\t"
        "movl %[regp], %%fs:0\n\t"
        "outb %[val], %[port]\n\t"
        "1:\n\t"
        "movl %[tmp], %%fs:0\n\t"
        : [tmp] "=&r"(saved_next),
          [nxt] "=m"(reg.next),
          [rec] "=m"(reg.recover_eip)
        : [regp] "r"(&reg), [port] "Nd"(port), [val] "a"(val)
        : "memory"
    );
    if (reg.faulted) {
        g_port_io_available = 0;
        return 0;
    }
    return 1;
}

#elif defined(__x86_64__) && defined(__GNUC__)

static volatile uintptr_t g_veh_recover_rip = 0;
static volatile LONG      g_veh_faulted = 0;
static PVOID              g_veh_handle = NULL;

static LONG CALLBACK port_io_veh(PEXCEPTION_POINTERS ep) {
    if (ep && ep->ExceptionRecord &&
        ep->ExceptionRecord->ExceptionCode == EXCEPTION_PRIV_INSTRUCTION &&
        g_veh_recover_rip != 0) {
        g_veh_faulted = 1;
        ep->ContextRecord->Rip = (DWORD64)g_veh_recover_rip;
        return EXCEPTION_CONTINUE_EXECUTION;
    }
    return EXCEPTION_CONTINUE_SEARCH;
}

static void ensure_veh_installed(void) {
    if (!g_veh_handle) {
        g_veh_handle = AddVectoredExceptionHandler(1, port_io_veh);
    }
}

static int hw_inb(uint16_t port, uint8_t *out) {
    if (!g_port_io_available) return 0;
    ensure_veh_installed();
    g_veh_faulted = 0;
    uint8_t val = 0;
    __asm__ __volatile__(
        "lea 1f(%%rip), %%rax\n\t"
        "mov %%rax, %[rec]\n\t"
        "inb %[port], %[val]\n\t"
        "1:\n\t"
        "movq $0, %[rec]\n\t"
        : [rec] "=m"(g_veh_recover_rip), [val] "=a"(val)
        : [port] "Nd"(port)
        : "memory"
    );
    if (g_veh_faulted) {
        g_port_io_available = 0;
        return 0;
    }
    *out = val;
    return 1;
}

static int hw_outb(uint16_t port, uint8_t val) {
    if (!g_port_io_available) return 0;
    ensure_veh_installed();
    g_veh_faulted = 0;
    __asm__ __volatile__(
        "lea 1f(%%rip), %%r10\n\t"
        "mov %%r10, %[rec]\n\t"
        "outb %[val], %[port]\n\t"
        "1:\n\t"
        "movq $0, %[rec]\n\t"
        : [rec] "=m"(g_veh_recover_rip)
        : [port] "Nd"(port), [val] "a"(val)
        : "r10", "memory"
    );
    if (g_veh_faulted) {
        g_port_io_available = 0;
        return 0;
    }
    return 1;
}

#else

/* Non-x86 fallback for host syntax checking. */
static int hw_inb(uint16_t port, uint8_t *out) {
    (void)port;
    (void)out;
    g_port_io_available = 0;
    return 0;
}

static int hw_outb(uint16_t port, uint8_t val) {
    (void)port;
    (void)val;
    g_port_io_available = 0;
    return 0;
}

#endif

/* -------------------------------------------------------------------------- */
/* Command framing helpers (Guest -> Host)                                    */
/* -------------------------------------------------------------------------- */

static void cmd_init(CmdBuf *c, uint8_t opcode) {
    c->len = 0;
    c->buf[c->len++] = opcode;
}

static void cmd_u8(CmdBuf *c, uint8_t v) {
    if (c->len + 1u <= VSWM_MAX_CMD_BYTES) {
        c->buf[c->len++] = v;
    }
}

static void cmd_u16(CmdBuf *c, uint16_t v) {
    cmd_u8(c, (uint8_t)(v & 0xFFu));
    cmd_u8(c, (uint8_t)((v >> 8) & 0xFFu));
}

static void cmd_u32(CmdBuf *c, uint32_t v) {
    cmd_u8(c, (uint8_t)(v & 0xFFu));
    cmd_u8(c, (uint8_t)((v >> 8) & 0xFFu));
    cmd_u8(c, (uint8_t)((v >> 16) & 0xFFu));
    cmd_u8(c, (uint8_t)((v >> 24) & 0xFFu));
}

static void cmd_i32(CmdBuf *c, int32_t v) {
    cmd_u32(c, (uint32_t)v);
}

static void cmd_u64(CmdBuf *c, uint64_t v) {
    cmd_u32(c, (uint32_t)(v & 0xFFFFFFFFu));
    cmd_u32(c, (uint32_t)((v >> 32) & 0xFFFFFFFFu));
}

static void cmd_str(CmdBuf *c, const char *s) {
    size_t n = s ? strlen(s) : 0;
    if (n > 0xFFFFu) n = 0xFFFFu;
    if (c->len + 2u + n > VSWM_MAX_CMD_BYTES) {
        n = (VSWM_MAX_CMD_BYTES > c->len + 2u) ? (VSWM_MAX_CMD_BYTES - c->len - 2u) : 0u;
    }
    cmd_u16(c, (uint16_t)n);
    for (size_t i = 0; i < n; i++) {
        c->buf[c->len++] = (uint8_t)s[i];
    }
}

static int cmd_commit(const CmdBuf *c) {
    if (!g_port_io_available || !c || c->len == 0) return 0;
    for (uint32_t i = 0; i < c->len; i++) {
        if (!hw_outb(VSWM_PORT_DATA, c->buf[i])) return 0;
    }
    return hw_outb(VSWM_PORT_CTRL, CMD_COMMIT_CMD);
}

static void send_wid_cmd(uint8_t opcode, uint64_t wid) {
    CmdBuf c;
    cmd_init(&c, opcode);
    cmd_u64(&c, wid);
    cmd_commit(&c);
}

static void send_move_resize(uint64_t wid, int32_t x, int32_t y, int32_t w, int32_t h) {
    CmdBuf c;
    cmd_init(&c, G2H_MOVE_RESIZE);
    cmd_u64(&c, wid);
    cmd_i32(&c, x);
    cmd_i32(&c, y);
    cmd_i32(&c, w);
    cmd_i32(&c, h);
    cmd_commit(&c);
}

static void send_launch_shortcut(const char *id) {
    CmdBuf c;
    cmd_init(&c, G2H_LAUNCH_SHORTCUT);
    cmd_str(&c, id);
    cmd_commit(&c);
}

static void send_toggle_seamless(uint8_t enabled) {
    CmdBuf c;
    cmd_init(&c, G2H_TOGGLE_SEAMLESS);
    cmd_u8(&c, enabled ? 1u : 0u);
    cmd_commit(&c);
}

/* -------------------------------------------------------------------------- */
/* Snapshot reader (Host -> Guest)                                            */
/* -------------------------------------------------------------------------- */

typedef struct {
    uint32_t read_count;
} PortReader;

static int pr_u8(PortReader *r, uint8_t *out) {
    if (r->read_count + 1u > VSWM_MAX_SNAPSHOT_BYTES) return 0;
    if (!hw_inb(VSWM_PORT_DATA, out)) return 0;
    r->read_count += 1u;
    return 1;
}

static int pr_u16(PortReader *r, uint16_t *out) {
    uint8_t b0 = 0, b1 = 0;
    if (!pr_u8(r, &b0) || !pr_u8(r, &b1)) return 0;
    *out = (uint16_t)((uint16_t)b0 | ((uint16_t)b1 << 8));
    return 1;
}

static int pr_u32(PortReader *r, uint32_t *out) {
    uint16_t lo = 0, hi = 0;
    if (!pr_u16(r, &lo) || !pr_u16(r, &hi)) return 0;
    *out = (uint32_t)lo | ((uint32_t)hi << 16);
    return 1;
}

static int pr_i32(PortReader *r, int32_t *out) {
    uint32_t v = 0;
    if (!pr_u32(r, &v)) return 0;
    *out = (int32_t)v;
    return 1;
}

static int pr_u64(PortReader *r, uint64_t *out) {
    uint32_t lo = 0, hi = 0;
    if (!pr_u32(r, &lo) || !pr_u32(r, &hi)) return 0;
    *out = (uint64_t)lo | ((uint64_t)hi << 32);
    return 1;
}

static int pr_str(PortReader *r, char *dst, size_t dst_cap) {
    uint16_t len = 0;
    if (!pr_u16(r, &len)) return 0;
    if (r->read_count + (uint32_t)len > VSWM_MAX_SNAPSHOT_BYTES) return 0;
    size_t copy = 0;
    for (uint16_t i = 0; i < len; i++) {
        uint8_t ch = 0;
        if (!pr_u8(r, &ch)) return 0;
        if (copy + 1u < dst_cap) {
            dst[copy++] = (char)ch;
        }
    }
    if (dst_cap > 0) dst[copy] = '\0';
    return 1;
}

static int read_host_snapshot(HostSnapshot *snap) {
    if (!g_port_io_available) return 0;
    if (!hw_outb(VSWM_PORT_CTRL, CMD_RESET_READ)) return 0;

    PortReader r;
    r.read_count = 0;
    uint8_t m[4] = {0};
    if (!pr_u8(&r, &m[0]) || !pr_u8(&r, &m[1]) ||
        !pr_u8(&r, &m[2]) || !pr_u8(&r, &m[3])) {
        return 0;
    }
    if (m[0] != VSWM_MAGIC_0 || m[1] != VSWM_MAGIC_1 ||
        m[2] != VSWM_MAGIC_2 || m[3] != VSWM_MAGIC_3) {
        return 0;
    }

    uint16_t version = 0;
    uint16_t snap_flags = 0;
    if (!pr_u16(&r, &version) || version != VSWM_VERSION) return 0;
    if (!pr_u16(&r, &snap_flags)) return 0;

    memset(snap, 0, sizeof(*snap));
    snap->enabled = (snap_flags & 1u) ? 1u : 0u;
    if (!pr_u64(&r, &snap->seq)) return 0;
    if (!pr_u32(&r, &snap->win_count)) return 0;
    if (!pr_u32(&r, &snap->shortcut_count)) return 0;

    if (snap->win_count > VSWM_MAX_WINDOWS ||
        snap->shortcut_count > VSWM_MAX_SHORTCUTS) {
        return 0;
    }

    for (uint32_t i = 0; i < snap->win_count; i++) {
        HostWindowInfo *w = &snap->windows[i];
        if (!pr_u64(&r, &w->host_wid) ||
            !pr_i32(&r, &w->x) ||
            !pr_i32(&r, &w->y) ||
            !pr_i32(&r, &w->w) ||
            !pr_i32(&r, &w->h) ||
            !pr_u32(&r, &w->flags) ||
            !pr_str(&r, w->title, sizeof(w->title))) {
            return 0;
        }
    }

    for (uint32_t i = 0; i < snap->shortcut_count; i++) {
        HostShortcutInfo *s = &snap->shortcuts[i];
        if (!pr_str(&r, s->id, sizeof(s->id)) ||
            !pr_str(&r, s->name, sizeof(s->name)) ||
            !pr_str(&r, s->exec, sizeof(s->exec)) ||
            !pr_str(&r, s->icon, sizeof(s->icon))) {
            return 0;
        }
    }

    return 1;
}

/* -------------------------------------------------------------------------- */
/* Desktop shortcut stub management                                           */
/* -------------------------------------------------------------------------- */

static int resolve_desktop_dir(void) {
    g_desktop_dir[0] = L'\0';
    if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_DESKTOPDIRECTORY, NULL, 0, g_desktop_dir)) &&
        g_desktop_dir[0] != L'\0') {
        return 1;
    }
    WCHAR profile[MAX_PATH];
    DWORD n = GetEnvironmentVariableW(L"USERPROFILE", profile, MAX_PATH);
    if (n > 0 && n + 10u < MAX_PATH) {
        _snwprintf(g_desktop_dir, MAX_PATH, L"%ls\\Desktop", profile);
        g_desktop_dir[MAX_PATH - 1] = L'\0';
        return 1;
    }
    return 0;
}

static void sanitize_filename_w(const char *utf8_name, WCHAR *out, size_t cap) {
    WCHAR wide[VSWM_MAX_NAME_UTF8];
    int n = MultiByteToWideChar(CP_UTF8, 0, utf8_name ? utf8_name : "", -1, wide, VSWM_MAX_NAME_UTF8);
    if (n <= 0) {
        wcsncpy(out, L"host-app", cap - 1u);
        out[cap - 1u] = L'\0';
        return;
    }
    size_t dst = 0;
    for (int i = 0; wide[i] != L'\0' && dst + 1u < cap; i++) {
        WCHAR ch = wide[i];
        if (ch < 32 || ch == L'<' || ch == L'>' || ch == L':' || ch == L'"' ||
            ch == L'/' || ch == L'\\' || ch == L'|' || ch == L'?' || ch == L'*') {
            ch = L'_';
        }
        out[dst++] = ch;
    }
    while (dst > 0 && (out[dst - 1] == L' ' || out[dst - 1] == L'.')) {
        dst--;
    }
    if (dst == 0 && cap > 8u) {
        wcsncpy(out, L"host-app", cap - 1u);
        out[cap - 1u] = L'\0';
        return;
    }
    out[dst] = L'\0';
}

static void remove_stub_at(int idx) {
    if (idx < 0 || idx >= VSWM_MAX_SHORTCUTS || !g_stubs[idx].in_use) return;
    DeleteFileW(g_stubs[idx].path);
    g_stubs[idx].in_use = 0;
    g_stubs[idx].id[0] = '\0';
    g_stubs[idx].path[0] = L'\0';
}

static void remove_all_stubs(void) {
    for (int i = 0; i < VSWM_MAX_SHORTCUTS; i++) {
        if (g_stubs[i].in_use) {
            remove_stub_at(i);
        }
    }
}

static int find_stub_by_id(const char *id) {
    for (int i = 0; i < VSWM_MAX_SHORTCUTS; i++) {
        if (g_stubs[i].in_use && strcmp(g_stubs[i].id, id) == 0) {
            return i;
        }
    }
    return -1;
}

static int write_shortcut_stub(const WCHAR *path, const char *id) {
    /* Escape '%' as '%%' and strip '"' or CR/LF so the batch file stays safe. */
    char escaped[VSWM_MAX_ID_UTF8 * 2];
    size_t e = 0;
    for (size_t i = 0; id[i] != '\0' && e + 2u < sizeof(escaped); i++) {
        char ch = id[i];
        if (ch == '"' || ch == '\r' || ch == '\n') continue;
        if (ch == '%') {
            escaped[e++] = '%';
            escaped[e++] = '%';
        } else {
            escaped[e++] = ch;
        }
    }
    escaped[e] = '\0';

    char body[512];
    int n = _snprintf(
        body,
        sizeof(body),
        "@echo off\r\nstart \"\" \"%s\" --host-exec \"%s\"\r\n",
        VIBEAPP_EXE_PATH,
        escaped
    );
    if (n <= 0 || (size_t)n >= sizeof(body)) return 0;

    HANDLE h = CreateFileW(
        path,
        GENERIC_WRITE,
        FILE_SHARE_READ,
        NULL,
        CREATE_NEW, /* Never overwrite a pre-existing user file. */
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    if (h == INVALID_HANDLE_VALUE) return 0;

    DWORD written = 0;
    BOOL ok = WriteFile(h, body, (DWORD)n, &written, NULL);
    CloseHandle(h);
    return (ok && written == (DWORD)n) ? 1 : 0;
}

static void sync_shortcuts(const HostSnapshot *snap) {
    if (!snap->enabled || g_desktop_dir[0] == L'\0') {
        remove_all_stubs();
        return;
    }

    /* 1. Remove stubs whose shortcut ID vanished from the snapshot. */
    for (int i = 0; i < VSWM_MAX_SHORTCUTS; i++) {
        if (!g_stubs[i].in_use) continue;
        int still_present = 0;
        for (uint32_t j = 0; j < snap->shortcut_count; j++) {
            if (strcmp(g_stubs[i].id, snap->shortcuts[j].id) == 0) {
                still_present = 1;
                break;
            }
        }
        if (!still_present) {
            remove_stub_at(i);
        }
    }

    /* 2. Materialize newly advertised host shortcuts. */
    for (uint32_t i = 0; i < snap->shortcut_count; i++) {
        const HostShortcutInfo *sc = &snap->shortcuts[i];
        if (sc->id[0] == '\0') continue;
        if (find_stub_by_id(sc->id) >= 0) continue;

        int slot = -1;
        for (int k = 0; k < VSWM_MAX_SHORTCUTS; k++) {
            if (!g_stubs[k].in_use) {
                slot = k;
                break;
            }
        }
        if (slot < 0) break;

        WCHAR safe_name[VSWM_MAX_NAME_UTF8];
        sanitize_filename_w(sc->name[0] ? sc->name : sc->id, safe_name, VSWM_MAX_NAME_UTF8);

        WCHAR path[MAX_PATH];
        int pn = _snwprintf(path, MAX_PATH, L"%ls\\%ls.bat", g_desktop_dir, safe_name);
        if (pn <= 0 || pn >= MAX_PATH) continue;

        if (GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES) {
            /* Do not clobber a pre-existing file on the user's Desktop. */
            continue;
        }
        if (write_shortcut_stub(path, sc->id)) {
            g_stubs[slot].in_use = 1;
            strncpy(g_stubs[slot].id, sc->id, sizeof(g_stubs[slot].id) - 1u);
            g_stubs[slot].id[sizeof(g_stubs[slot].id) - 1u] = '\0';
            wcsncpy(g_stubs[slot].path, path, MAX_PATH - 1u);
            g_stubs[slot].path[MAX_PATH - 1u] = L'\0';
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Win32 proxy HWNDs (unified taskbar + Alt+Tab)                              */
/* -------------------------------------------------------------------------- */

static ProxySlot *find_proxy_by_wid(uint64_t wid) {
    for (int i = 0; i < VSWM_MAX_WINDOWS; i++) {
        if (g_proxies[i].in_use && g_proxies[i].host_wid == wid) {
            return &g_proxies[i];
        }
    }
    return NULL;
}

static ProxySlot *find_proxy_by_hwnd(HWND hwnd) {
    for (int i = 0; i < VSWM_MAX_WINDOWS; i++) {
        if (g_proxies[i].in_use && g_proxies[i].hwnd == hwnd) {
            return &g_proxies[i];
        }
    }
    return NULL;
}

static void destroy_proxy(ProxySlot *slot) {
    if (!slot || !slot->in_use) return;
    HWND hwnd = slot->hwnd;
    slot->in_use = 0;
    slot->hwnd = NULL;
    slot->host_wid = 0;
    if (hwnd && IsWindow(hwnd)) {
        DestroyWindow(hwnd);
    }
}

static void destroy_all_proxies(void) {
    for (int i = 0; i < VSWM_MAX_WINDOWS; i++) {
        if (g_proxies[i].in_use) {
            destroy_proxy(&g_proxies[i]);
        }
    }
}

static void set_proxy_title(HWND hwnd, const char *utf8_title) {
    WCHAR wide[VSWM_MAX_TITLE_UTF8];
    int n = MultiByteToWideChar(CP_UTF8, 0, utf8_title ? utf8_title : "", -1, wide, VSWM_MAX_TITLE_UTF8);
    if (n > 0) {
        SetWindowTextW(hwnd, wide);
    } else {
        SetWindowTextW(hwnd, L"Host Window");
    }
}

static LRESULT CALLBACK proxy_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    ProxySlot *slot = find_proxy_by_hwnd(hwnd);

    switch (msg) {
    case WM_ACTIVATE:
        if (slot && !slot->syncing && LOWORD(wp) != WA_INACTIVE) {
            send_wid_cmd(G2H_FOCUS, slot->host_wid);
        }
        break;

    case WM_SYSCOMMAND:
        if (slot && !slot->syncing) {
            UINT cmd = (UINT)(wp & 0xFFF0u);
            if (cmd == SC_MINIMIZE) {
                send_wid_cmd(G2H_MINIMIZE, slot->host_wid);
            } else if (cmd == SC_MAXIMIZE) {
                send_wid_cmd(G2H_MAXIMIZE, slot->host_wid);
            } else if (cmd == SC_RESTORE) {
                send_wid_cmd(G2H_RESTORE, slot->host_wid);
            } else if (cmd == SC_CLOSE) {
                /* Let the host own window closing; proxy disappears on next snapshot. */
                send_wid_cmd(G2H_CLOSE, slot->host_wid);
                return 0;
            }
        }
        break;

    case WM_WINDOWPOSCHANGED:
        if (slot && !slot->syncing && lp != 0 && !IsIconic(hwnd)) {
            const WINDOWPOS *pos = (const WINDOWPOS *)lp;
            if ((pos->flags & (SWP_NOMOVE | SWP_NOSIZE)) != (SWP_NOMOVE | SWP_NOSIZE)) {
                int32_t nw = (pos->flags & SWP_NOSIZE) ? slot->last_w : pos->cx;
                int32_t nh = (pos->flags & SWP_NOSIZE) ? slot->last_h : pos->cy;
                int32_t nx = (pos->flags & SWP_NOMOVE) ? slot->last_x : pos->x;
                int32_t ny = (pos->flags & SWP_NOMOVE) ? slot->last_y : pos->y;
                if (nw > 0 && nh > 0 &&
                    (nx != slot->last_x || ny != slot->last_y ||
                     nw != slot->last_w || nh != slot->last_h)) {
                    slot->last_x = nx;
                    slot->last_y = ny;
                    slot->last_w = nw;
                    slot->last_h = nh;
                    send_move_resize(slot->host_wid, nx, ny, nw, nh);
                }
            }
        }
        break;

    case WM_ERASEBKGND:
        return 1;

    default:
        break;
    }

    return DefWindowProcW(hwnd, msg, wp, lp);
}

static ProxySlot *create_proxy(const HostWindowInfo *w) {
    int free_idx = -1;
    for (int i = 0; i < VSWM_MAX_WINDOWS; i++) {
        if (!g_proxies[i].in_use) {
            free_idx = i;
            break;
        }
    }
    if (free_idx < 0) return NULL;

    int32_t cw = (w->w > 0) ? w->w : 320;
    int32_t ch = (w->h > 0) ? w->h : 240;

    ProxySlot *slot = &g_proxies[free_idx];
    memset(slot, 0, sizeof(*slot));
    slot->in_use = 1;
    slot->host_wid = w->host_wid;
    slot->syncing = 1;
    slot->last_x = w->x;
    slot->last_y = w->y;
    slot->last_w = cw;
    slot->last_h = ch;
    slot->last_flags = w->flags;
    strncpy(slot->last_title, w->title, sizeof(slot->last_title) - 1u);

    HWND hwnd = CreateWindowExW(
        WS_EX_APPWINDOW | WS_EX_LAYERED,
        PROXY_WND_CLASS,
        L"Host Window",
        WS_OVERLAPPEDWINDOW,
        w->x, w->y, cw, ch,
        NULL,
        NULL,
        g_hinst,
        NULL
    );
    if (!hwnd) {
        slot->in_use = 0;
        return NULL;
    }

    slot->hwnd = hwnd;
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)(uintptr_t)slot);
    /* Keep the proxy virtually invisible so the composited Linux host window shines through,
     * while preserving full Win32 taskbar and Alt+Tab participation. */
    SetLayeredWindowAttributes(hwnd, 0, 1, LWA_ALPHA);
    set_proxy_title(hwnd, w->title);

    if (w->flags & FLAG_MINIMIZED) {
        ShowWindow(hwnd, SW_SHOWMINNOACTIVE);
    } else if (w->flags & FLAG_MAXIMIZED) {
        ShowWindow(hwnd, SW_SHOWMAXIMIZED);
    } else if (w->flags & FLAG_VISIBLE) {
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    } else {
        ShowWindow(hwnd, SW_HIDE);
    }
    slot->syncing = 0;
    return slot;
}

static void sync_proxy_windows(const HostSnapshot *snap) {
    if (!snap->enabled) {
        destroy_all_proxies();
        return;
    }

    /* 1. Destroy proxies for windows no longer present in the snapshot. */
    for (int i = 0; i < VSWM_MAX_WINDOWS; i++) {
        if (!g_proxies[i].in_use) continue;
        int found = 0;
        for (uint32_t j = 0; j < snap->win_count; j++) {
            if (snap->windows[j].host_wid == g_proxies[i].host_wid) {
                found = 1;
                break;
            }
        }
        if (!found) {
            destroy_proxy(&g_proxies[i]);
        }
    }

    /* 2. Create or update proxies for current host windows. */
    for (uint32_t i = 0; i < snap->win_count; i++) {
        const HostWindowInfo *w = &snap->windows[i];
        ProxySlot *slot = find_proxy_by_wid(w->host_wid);
        if (!slot) {
            create_proxy(w);
            continue;
        }

        slot->syncing = 1;

        if (strcmp(slot->last_title, w->title) != 0) {
            strncpy(slot->last_title, w->title, sizeof(slot->last_title) - 1u);
            slot->last_title[sizeof(slot->last_title) - 1u] = '\0';
            set_proxy_title(slot->hwnd, w->title);
        }

        int32_t nw = (w->w > 0) ? w->w : 320;
        int32_t nh = (w->h > 0) ? w->h : 240;
        if (!(w->flags & (FLAG_MINIMIZED | FLAG_MAXIMIZED)) &&
            (slot->last_x != w->x || slot->last_y != w->y ||
             slot->last_w != nw || slot->last_h != nh)) {
            slot->last_x = w->x;
            slot->last_y = w->y;
            slot->last_w = nw;
            slot->last_h = nh;
            SetWindowPos(
                slot->hwnd,
                NULL,
                w->x, w->y, nw, nh,
                SWP_NOZORDER | SWP_NOACTIVATE
            );
        }

        if (slot->last_flags != w->flags) {
            if (w->flags & FLAG_MINIMIZED) {
                ShowWindow(slot->hwnd, SW_SHOWMINNOACTIVE);
            } else if (w->flags & FLAG_MAXIMIZED) {
                ShowWindow(slot->hwnd, SW_SHOWMAXIMIZED);
            } else if (w->flags & FLAG_VISIBLE) {
                ShowWindow(slot->hwnd, SW_SHOWNOACTIVATE);
            } else {
                ShowWindow(slot->hwnd, SW_HIDE);
            }
            slot->last_flags = w->flags;
        }

        slot->syncing = 0;
    }
}

/* -------------------------------------------------------------------------- */
/* Polling loop and control window                                            */
/* -------------------------------------------------------------------------- */

static void poll_once(void) {
    static HostSnapshot snap;
    if (!read_host_snapshot(&snap)) {
        return;
    }
    if (g_have_snapshot && snap.seq == g_last_seq && snap.enabled == g_seamless_enabled) {
        return;
    }
    g_have_snapshot = 1;
    g_last_seq = snap.seq;
    g_seamless_enabled = snap.enabled;

    sync_proxy_windows(&snap);
    sync_shortcuts(&snap);
}

static LRESULT CALLBACK ctrl_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_TIMER:
        if (wp == TIMER_POLL_ID) {
            poll_once();
        }
        return 0;

    case WM_DESTROY:
        KillTimer(hwnd, TIMER_POLL_ID);
        destroy_all_proxies();
        remove_all_stubs();
        PostQuitMessage(0);
        return 0;

    default:
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
}

static BOOL WINAPI console_ctrl_handler(DWORD ctrl_type) {
    (void)ctrl_type;
    if (g_ctrl_hwnd && IsWindow(g_ctrl_hwnd)) {
        PostMessageW(g_ctrl_hwnd, WM_CLOSE, 0, 0);
    } else {
        destroy_all_proxies();
        remove_all_stubs();
    }
    return TRUE;
}

static int register_window_classes(HINSTANCE hinst) {
    WNDCLASSEXW wc;
    memset(&wc, 0, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.hInstance = hinst;
    wc.lpfnWndProc = ctrl_wnd_proc;
    wc.lpszClassName = CTRL_WND_CLASS;
    if (!RegisterClassExW(&wc)) return 0;

    memset(&wc, 0, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.hInstance = hinst;
    wc.lpfnWndProc = proxy_wnd_proc;
    wc.lpszClassName = PROXY_WND_CLASS;
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    if (!RegisterClassExW(&wc)) return 0;

    return 1;
}

/* -------------------------------------------------------------------------- */
/* Minimal CLI flag handling and entry point                                  */
/* -------------------------------------------------------------------------- */

static int handle_cli_flags(const char *cmdline) {
    if (!cmdline || !*cmdline) return -1;

    if (strstr(cmdline, "--once") != NULL) {
        poll_once();
        destroy_all_proxies();
        remove_all_stubs();
        return g_port_io_available ? 0 : 1;
    }

    const char *toggle = strstr(cmdline, "--toggle ");
    if (toggle != NULL) {
        uint8_t en = (toggle[9] == '1') ? 1u : 0u;
        send_toggle_seamless(en);
        return g_port_io_available ? 0 : 1;
    }

    const char *launch = strstr(cmdline, "--launch ");
    if (launch != NULL) {
        const char *id = launch + 9;
        while (*id == ' ') id++;
        if (*id == '"') id++;
        char clean[VSWM_MAX_ID_UTF8];
        size_t i = 0;
        while (id[i] && id[i] != '"' && id[i] != ' ' && i + 1u < sizeof(clean)) {
            clean[i] = id[i];
            i++;
        }
        clean[i] = '\0';
        if (clean[0]) send_launch_shortcut(clean);
        return g_port_io_available ? 0 : 1;
    }

    return -1;
}

int WINAPI WinMain(HINSTANCE hinst, HINSTANCE prev, LPSTR cmdline, int show) {
    (void)prev;
    (void)show;
    g_hinst = hinst;

    int cli_rc = handle_cli_flags(cmdline);
    if (cli_rc >= 0) {
        return cli_rc;
    }

    HANDLE mutex = CreateMutexW(NULL, TRUE, SINGLE_INSTANCE_MUTEX);
    if (mutex && GetLastError() == ERROR_ALREADY_EXISTS) {
        CloseHandle(mutex);
        return 0;
    }

    resolve_desktop_dir();
    SetConsoleCtrlHandler(console_ctrl_handler, TRUE);

    if (!register_window_classes(hinst)) {
        if (mutex) CloseHandle(mutex);
        return 1;
    }

    g_ctrl_hwnd = CreateWindowExW(
        0,
        CTRL_WND_CLASS,
        L"vibeSeamlessWM",
        0,
        0, 0, 0, 0,
        NULL,
        NULL,
        hinst,
        NULL
    );
    if (!g_ctrl_hwnd) {
        if (mutex) CloseHandle(mutex);
        return 1;
    }

    /* Probe host bridge cleanly via CMD_RESET_READ; stay alive gracefully if port I/O is denied. */
    poll_once();

    SetTimer(g_ctrl_hwnd, TIMER_POLL_ID, POLL_INTERVAL_MS, NULL);

    MSG msg;
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    destroy_all_proxies();
    remove_all_stubs();
    if (mutex) CloseHandle(mutex);
    return (int)msg.wParam;
}
