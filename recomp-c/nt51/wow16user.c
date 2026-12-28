/*
 * wow16user.c - Windows XP SP1 WOW16 USER16 core thunking, handle mapping,
 *               atom table, and menu flag validators ported to freestanding
 *               C->WASM.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/mvdm/wow16/user/user.def     - USER16 exports (CREATEWINDOW,
 *                                       GETMESSAGE, PEEKMESSAGE, POSTMESSAGE,
 *                                       SENDMESSAGE, etc.)
 *   base/mvdm/wow16/user/user.inc     - WM_* constants, CTLCOLOR_*, MF_*,
 *                                       18-byte MSG structure layout
 *   base/mvdm/wow16/user/usermenu.inc - MF_STRING, MF_BITMAP, MF_OWNERDRAW,
 *                                       MF_POPUP, MF_SEPARATOR, MF_CHECKED,
 *                                       MF_GRAYED, MF_DISABLED, FENDMENU
 *   base/mvdm/wow32/wmsg16.c          - WM_COMMAND, WM_ACTIVATE,
 *                                       WM_HSCROLL/WM_VSCROLL,
 *                                       WM_PARENTNOTIFY, WM_CTLCOLOR thunking
 *   public/sdk/inc/winuser.h          - WM_CTLCOLORMSGBOX..WM_CTLCOLORSTATIC
 *                                       (0x0132..0x0138), WM_PARENTNOTIFY
 *                                       (0x0210), SB_ENDSCROLL (8)
 */

typedef unsigned char  uint8_t;
typedef signed short   int16_t;
typedef unsigned short uint16_t;
typedef signed int     int32_t;
typedef unsigned int   uint32_t;
typedef unsigned long  uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Window message constants (user.inc / winuser.h) */
#define WM_CREATE             0x0001u
#define WM_DESTROY            0x0002u
#define WM_ACTIVATE           0x0006u
#define WM_CTLCOLOR16         0x0019u
#define WM_COMMAND            0x0111u
#define WM_HSCROLL            0x0114u
#define WM_VSCROLL            0x0115u
#define WM_CTLCOLORMSGBOX     0x0132u
#define WM_CTLCOLOREDIT       0x0133u
#define WM_CTLCOLORLISTBOX    0x0134u
#define WM_CTLCOLORBTN        0x0135u
#define WM_CTLCOLORDLG        0x0136u
#define WM_CTLCOLORSCROLLBAR  0x0137u
#define WM_CTLCOLORSTATIC     0x0138u
#define WM_PARENTNOTIFY       0x0210u

/* Scrollbar and Win3.0 edit message constants (wmsg16.c / winuser.h) */
#define SB_ENDSCROLL          8u
#define WIN30_EM_LINESCROLL   0x0406u
#define WIN30_EM_GETTHUMB     0x040Eu
#define EM_LINESCROLL         0x00B6u
#define EM_GETTHUMB           0x00BEu

/* Menu item flags (base/mvdm/wow16/user/usermenu.inc) */
#define MF_STRING             0x0000u
#define MF_GRAYED             0x0001u
#define MF_DISABLED           0x0002u
#define MF_BITMAP             0x0004u
#define MF_CHECKED            0x0008u
#define MF_POPUP              0x0010u
#define MF_MENUBARBREAK       0x0020u
#define MF_MENUBREAK          0x0040u
#define MF_HILITE             0x0080u
#define FENDMENU              0x0080u /* MF_END in menu resource templates */
#define MF_OWNERDRAW          0x0100u
#define MF_SEPARATOR          0x0800u
#define MF_HELP               0x4000u

#define MF_TYPE_MASK          (MF_BITMAP | MF_OWNERDRAW | MF_SEPARATOR)
#define MF_VALID_DEF_MASK     (MF_GRAYED | MF_DISABLED | MF_BITMAP | \
                               MF_CHECKED | MF_POPUP | MF_MENUBARBREAK | \
                               MF_MENUBREAK | MF_HILITE | MF_OWNERDRAW | \
                               MF_SEPARATOR | MF_HELP)

/* Atom table constants */
#define MAXINTATOM            0xC000u
#define ATOM_STR_BASE         0xC000u
#define ATOM_MAX_STR_SLOTS    64u
#define ATOM_MAX_LEN          255u

/* Handle table constants */
#define HANDLE_SLOTS          64u
#define HANDLE_KIND_HWND      0u
#define HANDLE_KIND_HMENU     1u

/* Structure sizes (user.inc MSG struc = 18 bytes, Win32 MSG = 28 bytes) */
#define MSG16_SIZE            18u
#define MSG32_SIZE            28u

/* Shared static scratch buffer for JS <-> WASM calls (avoids wasm stack) */
#define SCRATCH_SIZE          1024u
static uint8_t s_scratch[SCRATCH_SIZE];

/* Output registers for multi-value message thunking */
static uint32_t s_res_msg    = 0u;
static uint32_t s_res_wparam = 0u;
static uint32_t s_res_lparam = 0u;
static uint32_t s_res_hwnd   = 0u;

/* Handle mapping table entry (64 slots per kind, generation-tagged) */
typedef struct {
    uint32_t h32;
    uint16_t gen;
    uint8_t  used;
    uint8_t  pad;
} HandleSlot;

static HandleSlot s_hwnd_table[HANDLE_SLOTS];
static HandleSlot s_hmenu_table[HANDLE_SLOTS];
static uint16_t   s_hwnd_next_gen  = 1u;
static uint16_t   s_hmenu_next_gen = 1u;

/* String atom table entry (64 slots, 0xC000..0xC03F) */
typedef struct {
    uint32_t refcount;
    uint32_t len;
    uint8_t  used;
    uint8_t  str[ATOM_MAX_LEN + 1u];
} AtomSlot;

static AtomSlot s_atoms[ATOM_MAX_STR_SLOTS];

/* Helper byte loops (avoid compiler-synthesized memcpy/memset imports) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t loword(uint32_t v) {
    return v & 0xFFFFu;
}

static uint32_t hiword(uint32_t v) {
    return (v >> 16) & 0xFFFFu;
}

static uint32_t makelong(uint32_t lo, uint32_t hi) {
    return (lo & 0xFFFFu) | ((hi & 0xFFFFu) << 16);
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

/* Scratch buffer and result register exports */
WASM_EXPORT uint32_t wow16user_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&s_scratch[0];
}

WASM_EXPORT uint32_t wow16user_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT uint32_t wow16user_get_res_msg(void) {
    return s_res_msg;
}

WASM_EXPORT uint32_t wow16user_get_res_wparam(void) {
    return s_res_wparam;
}

WASM_EXPORT uint32_t wow16user_get_res_lparam(void) {
    return s_res_lparam;
}

WASM_EXPORT uint32_t wow16user_get_res_hwnd(void) {
    return s_res_hwnd;
}

WASM_EXPORT uint32_t wow16user_msg16_size(void) {
    return MSG16_SIZE;
}

WASM_EXPORT uint32_t wow16user_msg32_size(void) {
    return MSG32_SIZE;
}

/* -------------------------------------------------------------------------
 * HWND16 / HMENU16 <-> 32-bit handle slot table (64 slots per kind)
 * Encoding: h16 = ((gen & 0xFF) << 8) | ((slot + 1) & 0xFF)
 * Guarantees h16 != 0 and rejects stale handles after free/realloc.
 * ------------------------------------------------------------------------- */
static HandleSlot *get_handle_table(uint32_t kind, uint16_t **next_gen_out) {
    if (kind == HANDLE_KIND_HMENU) {
        if (next_gen_out) {
            *next_gen_out = &s_hmenu_next_gen;
        }
        return s_hmenu_table;
    }
    if (next_gen_out) {
        *next_gen_out = &s_hwnd_next_gen;
    }
    return s_hwnd_table;
}

static uint32_t make_handle16(uint32_t slot, uint16_t gen) {
    return (((uint32_t)(gen & 0xFFu)) << 8) | ((slot + 1u) & 0xFFu);
}

static uint32_t handle_table_reset(uint32_t kind) {
    uint16_t *next_gen = 0;
    HandleSlot *tbl = get_handle_table(kind, &next_gen);
    uint32_t i;
    for (i = 0u; i < HANDLE_SLOTS; i++) {
        tbl[i].h32  = 0u;
        tbl[i].gen  = 0u;
        tbl[i].used = 0u;
        tbl[i].pad  = 0u;
    }
    *next_gen = 1u;
    return 1u;
}

static uint32_t handle_table_alloc(uint32_t kind, uint32_t h32) {
    uint16_t *next_gen = 0;
    HandleSlot *tbl = get_handle_table(kind, &next_gen);
    uint32_t i;
    uint32_t free_idx = HANDLE_SLOTS;

    /* Prevent zero-handle aliasing: NULL never maps to a slot. */
    if (h32 == 0u) {
        return 0u;
    }

    for (i = 0u; i < HANDLE_SLOTS; i++) {
        if (tbl[i].used && tbl[i].h32 == h32) {
            return make_handle16(i, tbl[i].gen);
        }
        if (!tbl[i].used && free_idx == HANDLE_SLOTS) {
            free_idx = i;
        }
    }

    if (free_idx >= HANDLE_SLOTS) {
        return 0u;
    }

    if (*next_gen == 0u || *next_gen > 0xFFu) {
        *next_gen = 1u;
    }
    tbl[free_idx].h32  = h32;
    tbl[free_idx].gen  = *next_gen;
    tbl[free_idx].used = 1u;
    tbl[free_idx].pad  = 0u;
    *next_gen = (uint16_t)(*next_gen + 1u);
    if (*next_gen > 0xFFu) {
        *next_gen = 1u;
    }
    return make_handle16(free_idx, tbl[free_idx].gen);
}

static uint32_t handle_table_to_32(uint32_t kind, uint32_t h16) {
    HandleSlot *tbl = get_handle_table(kind, 0);
    uint32_t lo = h16 & 0xFFu;
    uint32_t gen = (h16 >> 8) & 0xFFu;
    uint32_t slot;

    if (h16 == 0u || (h16 & 0xFFFF0000u) != 0u || lo == 0u || lo > HANDLE_SLOTS) {
        return 0u;
    }
    slot = lo - 1u;
    if (!tbl[slot].used || tbl[slot].gen != (uint16_t)gen) {
        return 0u;
    }
    return tbl[slot].h32;
}

static uint32_t handle_table_to_16(uint32_t kind, uint32_t h32) {
    HandleSlot *tbl = get_handle_table(kind, 0);
    uint32_t i;
    if (h32 == 0u) {
        return 0u;
    }
    for (i = 0u; i < HANDLE_SLOTS; i++) {
        if (tbl[i].used && tbl[i].h32 == h32) {
            return make_handle16(i, tbl[i].gen);
        }
    }
    return 0u;
}

static uint32_t handle_table_free(uint32_t kind, uint32_t h16) {
    HandleSlot *tbl = get_handle_table(kind, 0);
    uint32_t lo = h16 & 0xFFu;
    uint32_t gen = (h16 >> 8) & 0xFFu;
    uint32_t slot;

    if (h16 == 0u || (h16 & 0xFFFF0000u) != 0u || lo == 0u || lo > HANDLE_SLOTS) {
        return 0u;
    }
    slot = lo - 1u;
    if (!tbl[slot].used || tbl[slot].gen != (uint16_t)gen) {
        return 0u;
    }
    tbl[slot].h32  = 0u;
    tbl[slot].gen  = 0u;
    tbl[slot].used = 0u;
    return 1u;
}

static uint32_t handle_table_count(uint32_t kind) {
    HandleSlot *tbl = get_handle_table(kind, 0);
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < HANDLE_SLOTS; i++) {
        if (tbl[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t wow16user_handle_reset(uint32_t kind) {
    return handle_table_reset(kind);
}

WASM_EXPORT uint32_t wow16user_hwnd_alloc(uint32_t hwnd32) {
    return handle_table_alloc(HANDLE_KIND_HWND, hwnd32);
}

WASM_EXPORT uint32_t wow16user_hwnd_to_32(uint32_t hwnd16) {
    return handle_table_to_32(HANDLE_KIND_HWND, hwnd16);
}

WASM_EXPORT uint32_t wow16user_hwnd_to_16(uint32_t hwnd32) {
    return handle_table_to_16(HANDLE_KIND_HWND, hwnd32);
}

WASM_EXPORT uint32_t wow16user_hwnd_free(uint32_t hwnd16) {
    return handle_table_free(HANDLE_KIND_HWND, hwnd16);
}

WASM_EXPORT uint32_t wow16user_hwnd_count(void) {
    return handle_table_count(HANDLE_KIND_HWND);
}

WASM_EXPORT uint32_t wow16user_hmenu_alloc(uint32_t hmenu32) {
    return handle_table_alloc(HANDLE_KIND_HMENU, hmenu32);
}

WASM_EXPORT uint32_t wow16user_hmenu_to_32(uint32_t hmenu16) {
    return handle_table_to_32(HANDLE_KIND_HMENU, hmenu16);
}

WASM_EXPORT uint32_t wow16user_hmenu_to_16(uint32_t hmenu32) {
    return handle_table_to_16(HANDLE_KIND_HMENU, hmenu32);
}

WASM_EXPORT uint32_t wow16user_hmenu_free(uint32_t hmenu16) {
    return handle_table_free(HANDLE_KIND_HMENU, hmenu16);
}

WASM_EXPORT uint32_t wow16user_hmenu_count(void) {
    return handle_table_count(HANDLE_KIND_HMENU);
}

/* -------------------------------------------------------------------------
 * Win16 <-> Win32 message parameter thunking (base/mvdm/wow32/wmsg16.c)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t wow16user_ctlcolor16_to_32_msg(uint32_t ctl_type) {
    if (ctl_type <= (WM_CTLCOLORSTATIC - WM_CTLCOLORMSGBOX)) {
        return WM_CTLCOLORMSGBOX + ctl_type;
    }
    return WM_CTLCOLOR16;
}

WASM_EXPORT uint32_t wow16user_ctlcolor32_to_16_type(uint32_t msg32) {
    if (msg32 >= WM_CTLCOLORMSGBOX && msg32 <= WM_CTLCOLORSTATIC) {
        return msg32 - WM_CTLCOLORMSGBOX;
    }
    return 0xFFFFFFFFu;
}

/*
 * Convert Win16 (msg16, wParam16, lParam16) to Win32 (msg32, wParam32, lParam32).
 * Results are stored in s_res_msg, s_res_wparam, s_res_lparam.
 * Returns 1 if message required parameter thunking, 0 if passed through.
 */
WASM_EXPORT uint32_t wow16user_thunk_msg_16_to_32(uint32_t msg16,
                                                  uint32_t wparam16,
                                                  uint32_t lparam16) {
    uint32_t m  = loword(msg16);
    uint32_t wp = loword(wparam16);
    uint32_t lp = lparam16;

    s_res_msg    = m;
    s_res_wparam = wp;
    s_res_lparam = lp;

    switch (m) {
    case WM_COMMAND:
        /* wmsg16.c:197-212: HIWORD(wParam32) = notify, lParam32 = HWND32 */
        s_res_wparam = makelong(wp, hiword(lp));
        s_res_lparam = (loword(lp) != 0u)
            ? handle_table_to_32(HANDLE_KIND_HWND, loword(lp))
            : 0u;
        return 1u;

    case WM_HSCROLL:
    case WM_VSCROLL:
        /* wmsg16.c:373-409 */
        if (wp <= SB_ENDSCROLL) {
            s_res_wparam = makelong(wp, loword(lp));
            s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, hiword(lp));
        } else if (wp == WIN30_EM_GETTHUMB) {
            s_res_wparam = EM_GETTHUMB;
            s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, hiword(lp));
        } else if (wp == WIN30_EM_LINESCROLL) {
            s_res_wparam = EM_LINESCROLL;
            s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, hiword(lp));
        } else {
            s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, hiword(lp));
        }
        return 1u;

    case WM_ACTIVATE:
        /* wmsg16.c:188-195: HIWORD(wParam32) = fMinimized, lParam32 = HWND32 */
        s_res_wparam = makelong(wp, hiword(lp));
        s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, loword(lp));
        return 1u;

    case WM_PARENTNOTIFY:
        /* wmsg16.c:411-416: only WM_CREATE/WM_DESTROY carry child HWND */
        if (wp == WM_CREATE || wp == WM_DESTROY) {
            s_res_wparam = makelong(wp, hiword(lp));
            s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, loword(lp));
            return 1u;
        }
        return 0u;

    case WM_CTLCOLOR16:
        /* wmsg16.c:638-643: leave unknown HIWORD(lParam) as WM_CTLCOLOR */
        if (hiword(lp) <= (WM_CTLCOLORSTATIC - WM_CTLCOLORMSGBOX)) {
            s_res_msg    = WM_CTLCOLORMSGBOX + hiword(lp);
            s_res_wparam = wp;
            s_res_lparam = handle_table_to_32(HANDLE_KIND_HWND, loword(lp));
            return 1u;
        }
        return 0u;

    default:
        return 0u;
    }
}

/*
 * Convert Win32 (msg32, wParam32, lParam32) back to Win16.
 * Results are stored in s_res_msg, s_res_wparam, s_res_lparam.
 * Returns 1 if message required parameter thunking, 0 if passed through.
 */
WASM_EXPORT uint32_t wow16user_thunk_msg_32_to_16(uint32_t msg32,
                                                  uint32_t wparam32,
                                                  uint32_t lparam32) {
    s_res_msg    = msg32;
    s_res_wparam = loword(wparam32);
    s_res_lparam = lparam32;

    if (msg32 >= WM_CTLCOLORMSGBOX && msg32 <= WM_CTLCOLORSTATIC) {
        s_res_msg    = WM_CTLCOLOR16;
        s_res_wparam = loword(wparam32);
        s_res_lparam = makelong(handle_table_to_16(HANDLE_KIND_HWND, lparam32),
                                msg32 - WM_CTLCOLORMSGBOX);
        return 1u;
    }

    switch (msg32) {
    case WM_COMMAND:
        s_res_wparam = loword(wparam32);
        s_res_lparam = makelong(
            lparam32 != 0u ? handle_table_to_16(HANDLE_KIND_HWND, lparam32) : 0u,
            hiword(wparam32));
        return 1u;

    case WM_HSCROLL:
    case WM_VSCROLL:
        if (loword(wparam32) <= SB_ENDSCROLL) {
            s_res_wparam = loword(wparam32);
            s_res_lparam = makelong(
                hiword(wparam32),
                handle_table_to_16(HANDLE_KIND_HWND, lparam32));
        } else if (wparam32 == EM_GETTHUMB) {
            s_res_wparam = WIN30_EM_GETTHUMB;
            s_res_lparam = makelong(
                0u, handle_table_to_16(HANDLE_KIND_HWND, lparam32));
        } else if (wparam32 == EM_LINESCROLL) {
            s_res_wparam = WIN30_EM_LINESCROLL;
            s_res_lparam = makelong(
                0u, handle_table_to_16(HANDLE_KIND_HWND, lparam32));
        } else {
            s_res_wparam = loword(wparam32);
            s_res_lparam = makelong(
                hiword(wparam32),
                handle_table_to_16(HANDLE_KIND_HWND, lparam32));
        }
        return 1u;

    case WM_ACTIVATE:
        s_res_wparam = loword(wparam32);
        s_res_lparam = makelong(
            handle_table_to_16(HANDLE_KIND_HWND, lparam32),
            hiword(wparam32));
        return 1u;

    case WM_PARENTNOTIFY:
        if (loword(wparam32) == WM_CREATE || loword(wparam32) == WM_DESTROY) {
            s_res_wparam = loword(wparam32);
            s_res_lparam = makelong(
                handle_table_to_16(HANDLE_KIND_HWND, lparam32),
                hiword(wparam32));
            return 1u;
        }
        return 0u;

    default:
        return 0u;
    }
}

/* -------------------------------------------------------------------------
 * MSG16 (18 bytes) <-> MSG32 (28 bytes) structure conversion
 * user.inc MSG struc:
 *   +0  WORD  hwnd16
 *   +2  WORD  message
 *   +4  WORD  wParam16
 *   +6  DWORD lParam16
 *   +10 DWORD time
 *   +14 INT16 pt.x, +16 INT16 pt.y
 * Win32 MSG:
 *   +0  DWORD hwnd32
 *   +4  DWORD message
 *   +8  DWORD wParam32
 *   +12 DWORD lParam32
 *   +16 DWORD time
 *   +20 INT32 pt.x, +24 INT32 pt.y
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t wow16user_convert_msg16_to_32(uint32_t src_off,
                                                   uint32_t dst_off) {
    uint8_t *src;
    uint8_t *dst;
    uint32_t hwnd16, msg16, wp16, lp16, time;
    int32_t ptx, pty;
    uint32_t hwnd32;

    if (src_off + MSG16_SIZE > SCRATCH_SIZE || dst_off + MSG32_SIZE > SCRATCH_SIZE) {
        return 0u;
    }
    src = &s_scratch[src_off];
    dst = &s_scratch[dst_off];

    hwnd16 = read_u16_le(src + 0u);
    msg16  = read_u16_le(src + 2u);
    wp16   = read_u16_le(src + 4u);
    lp16   = read_u32_le(src + 6u);
    time   = read_u32_le(src + 10u);
    ptx    = (int32_t)(int16_t)read_u16_le(src + 14u);
    pty    = (int32_t)(int16_t)read_u16_le(src + 16u);

    hwnd32 = handle_table_to_32(HANDLE_KIND_HWND, hwnd16);
    wow16user_thunk_msg_16_to_32(msg16, wp16, lp16);
    s_res_hwnd = hwnd32;

    write_u32_le(dst + 0u,  hwnd32);
    write_u32_le(dst + 4u,  s_res_msg);
    write_u32_le(dst + 8u,  s_res_wparam);
    write_u32_le(dst + 12u, s_res_lparam);
    write_u32_le(dst + 16u, time);
    write_u32_le(dst + 20u, (uint32_t)ptx);
    write_u32_le(dst + 24u, (uint32_t)pty);
    return 1u;
}

WASM_EXPORT uint32_t wow16user_convert_msg32_to_16(uint32_t src_off,
                                                   uint32_t dst_off) {
    uint8_t *src;
    uint8_t *dst;
    uint32_t hwnd32, msg32, wp32, lp32, time;
    uint16_t ptx, pty;
    uint32_t hwnd16;

    if (src_off + MSG32_SIZE > SCRATCH_SIZE || dst_off + MSG16_SIZE > SCRATCH_SIZE) {
        return 0u;
    }
    src = &s_scratch[src_off];
    dst = &s_scratch[dst_off];

    hwnd32 = read_u32_le(src + 0u);
    msg32  = read_u32_le(src + 4u);
    wp32   = read_u32_le(src + 8u);
    lp32   = read_u32_le(src + 12u);
    time   = read_u32_le(src + 16u);
    ptx    = (uint16_t)(read_u32_le(src + 20u) & 0xFFFFu);
    pty    = (uint16_t)(read_u32_le(src + 24u) & 0xFFFFu);

    hwnd16 = handle_table_to_16(HANDLE_KIND_HWND, hwnd32);
    wow16user_thunk_msg_32_to_16(msg32, wp32, lp32);
    s_res_hwnd = hwnd16;

    write_u16_le(dst + 0u,  (uint16_t)(hwnd16 & 0xFFFFu));
    write_u16_le(dst + 2u,  (uint16_t)(s_res_msg & 0xFFFFu));
    write_u16_le(dst + 4u,  (uint16_t)(s_res_wparam & 0xFFFFu));
    write_u32_le(dst + 6u,  s_res_lparam);
    write_u32_le(dst + 10u, time);
    write_u16_le(dst + 14u, ptx);
    write_u16_le(dst + 16u, pty);
    return 1u;
}

/* -------------------------------------------------------------------------
 * Win16 string/integer atom table
 *   0x0001..0xBFFF: integer atoms (no refcount)
 *   0xC000..0xFFFF: case-insensitive string atoms (refcounted, 64 slots)
 * ------------------------------------------------------------------------- */
static uint32_t parse_int_atom_str(const uint8_t *s, uint32_t len) {
    uint32_t i;
    uint32_t val = 0u;

    if (len < 2u || s[0] != (uint8_t)'#') {
        return 0u;
    }
    for (i = 1u; i < len; i++) {
        uint8_t c = s[i];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        val = val * 10u + (uint32_t)(c - (uint8_t)'0');
        if (val >= MAXINTATOM) {
            return 0u;
        }
    }
    return (val >= 1u && val < MAXINTATOM) ? val : 0u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen,
                          const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (to_upper_ascii(a[i]) != to_upper_ascii(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t wow16user_atom_reset(void) {
    uint32_t i;
    for (i = 0u; i < ATOM_MAX_STR_SLOTS; i++) {
        s_atoms[i].refcount = 0u;
        s_atoms[i].len      = 0u;
        s_atoms[i].used     = 0u;
        zero_bytes(s_atoms[i].str, ATOM_MAX_LEN + 1u);
    }
    return 1u;
}

WASM_EXPORT uint32_t wow16user_is_int_atom(uint32_t atom) {
    return (atom >= 1u && atom < MAXINTATOM) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16user_add_atom_int(uint32_t val) {
    if (val >= 1u && val < MAXINTATOM) {
        return val;
    }
    return 0u;
}

WASM_EXPORT uint32_t wow16user_add_atom_str(uint32_t src_off, uint32_t len) {
    const uint8_t *s;
    uint32_t int_atom;
    uint32_t i;
    uint32_t free_idx = ATOM_MAX_STR_SLOTS;

    if (len == 0u || len > ATOM_MAX_LEN || src_off + len > SCRATCH_SIZE) {
        return 0u;
    }
    s = &s_scratch[src_off];

    int_atom = parse_int_atom_str(s, len);
    if (int_atom != 0u) {
        return int_atom;
    }

    for (i = 0u; i < ATOM_MAX_STR_SLOTS; i++) {
        if (s_atoms[i].used) {
            if (str_eq_ci(s_atoms[i].str, s_atoms[i].len, s, len)) {
                s_atoms[i].refcount++;
                return ATOM_STR_BASE + i;
            }
        } else if (free_idx == ATOM_MAX_STR_SLOTS) {
            free_idx = i;
        }
    }

    if (free_idx >= ATOM_MAX_STR_SLOTS) {
        return 0u;
    }
    s_atoms[free_idx].used     = 1u;
    s_atoms[free_idx].refcount = 1u;
    s_atoms[free_idx].len      = len;
    copy_bytes(s_atoms[free_idx].str, s, len);
    s_atoms[free_idx].str[len] = 0u;
    return ATOM_STR_BASE + free_idx;
}

WASM_EXPORT uint32_t wow16user_find_atom_str(uint32_t src_off, uint32_t len) {
    const uint8_t *s;
    uint32_t int_atom;
    uint32_t i;

    if (len == 0u || len > ATOM_MAX_LEN || src_off + len > SCRATCH_SIZE) {
        return 0u;
    }
    s = &s_scratch[src_off];

    int_atom = parse_int_atom_str(s, len);
    if (int_atom != 0u) {
        return int_atom;
    }

    for (i = 0u; i < ATOM_MAX_STR_SLOTS; i++) {
        if (s_atoms[i].used && str_eq_ci(s_atoms[i].str, s_atoms[i].len, s, len)) {
            return ATOM_STR_BASE + i;
        }
    }
    return 0u;
}

/* Returns 0 on success, returns atom on failure/not found (Win16/Win32 spec). */
WASM_EXPORT uint32_t wow16user_delete_atom(uint32_t atom) {
    uint32_t idx;
    if (atom >= 1u && atom < MAXINTATOM) {
        return 0u;
    }
    if (atom < ATOM_STR_BASE || atom >= ATOM_STR_BASE + ATOM_MAX_STR_SLOTS) {
        return atom;
    }
    idx = atom - ATOM_STR_BASE;
    if (!s_atoms[idx].used) {
        return atom;
    }
    if (s_atoms[idx].refcount > 1u) {
        s_atoms[idx].refcount--;
        return 0u;
    }
    s_atoms[idx].used     = 0u;
    s_atoms[idx].refcount = 0u;
    s_atoms[idx].len      = 0u;
    s_atoms[idx].str[0]   = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16user_get_atom_refcount(uint32_t atom) {
    uint32_t idx;
    if (atom < ATOM_STR_BASE || atom >= ATOM_STR_BASE + ATOM_MAX_STR_SLOTS) {
        return 0u;
    }
    idx = atom - ATOM_STR_BASE;
    return s_atoms[idx].used ? s_atoms[idx].refcount : 0u;
}

WASM_EXPORT uint32_t wow16user_get_atom_name(uint32_t atom,
                                             uint32_t dst_off,
                                             uint32_t max_len) {
    uint8_t tmp[8];
    uint32_t n = 0u;
    uint32_t i;
    uint32_t idx;

    if (max_len == 0u || dst_off + max_len > SCRATCH_SIZE) {
        return 0u;
    }

    if (atom >= 1u && atom < MAXINTATOM) {
        uint32_t v = atom;
        uint32_t d = 0u;
        while (v > 0u && d < 6u) {
            tmp[d++] = (uint8_t)('0' + (v % 10u));
            v /= 10u;
        }
        if (d + 2u > max_len) {
            return 0u;
        }
        s_scratch[dst_off + n++] = (uint8_t)'#';
        for (i = 0u; i < d; i++) {
            s_scratch[dst_off + n++] = tmp[d - 1u - i];
        }
        s_scratch[dst_off + n] = 0u;
        return n;
    }

    if (atom < ATOM_STR_BASE || atom >= ATOM_STR_BASE + ATOM_MAX_STR_SLOTS) {
        return 0u;
    }
    idx = atom - ATOM_STR_BASE;
    if (!s_atoms[idx].used) {
        return 0u;
    }
    n = s_atoms[idx].len;
    if (n + 1u > max_len) {
        n = max_len - 1u;
    }
    copy_bytes(&s_scratch[dst_off], s_atoms[idx].str, n);
    s_scratch[dst_off + n] = 0u;
    return n;
}

/* -------------------------------------------------------------------------
 * Win16 dialog template / menu item flag validators (usermenu.inc)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t wow16user_validate_menu_flags(uint32_t flags) {
    uint32_t type_bits = flags & MF_TYPE_MASK;
    uint32_t type_count = 0u;

    if ((flags & ~MF_VALID_DEF_MASK) != 0u) {
        return 0u;
    }
    if (type_bits & MF_BITMAP) {
        type_count++;
    }
    if (type_bits & MF_OWNERDRAW) {
        type_count++;
    }
    if (type_bits & MF_SEPARATOR) {
        type_count++;
    }
    if (type_count > 1u) {
        return 0u;
    }
    /* A separator cannot be a popup submenu. */
    if ((flags & MF_SEPARATOR) && (flags & MF_POPUP)) {
        return 0u;
    }
    return 1u;
}

/*
 * Classify menu item kind:
 *   0 = MF_STRING, 1 = MF_BITMAP, 2 = MF_OWNERDRAW,
 *   3 = MF_SEPARATOR, 4 = MF_POPUP, 0xFFFFFFFF = invalid combination.
 */
WASM_EXPORT uint32_t wow16user_classify_menu_item(uint32_t flags) {
    if (!wow16user_validate_menu_flags(flags)) {
        return 0xFFFFFFFFu;
    }
    if (flags & MF_SEPARATOR) {
        return 3u;
    }
    if (flags & MF_OWNERDRAW) {
        return 2u;
    }
    if (flags & MF_BITMAP) {
        return 1u;
    }
    if (flags & MF_POPUP) {
        return 4u;
    }
    return 0u;
}

WASM_EXPORT uint32_t wow16user_normalize_menu_state(uint32_t flags) {
    uint32_t out = flags & MF_VALID_DEF_MASK;
    if (out & MF_GRAYED) {
        out |= MF_DISABLED;
    }
    if ((out & MF_SEPARATOR) || (out & MF_POPUP)) {
        out &= ~MF_CHECKED;
    }
    return out;
}

/*
 * Validate a Win16 menu resource template placed in s_scratch[off..off+len].
 * Format: MENUITEMTEMPLATEHEADER (WORD version=0, WORD offset=0) followed by
 * items: WORD mtOption, [WORD mtID if not MF_POPUP], null-terminated text.
 * Returns total item count on success, 0 on error.
 */
WASM_EXPORT uint32_t wow16user_validate_menu_template(uint32_t off,
                                                      uint32_t len) {
    uint32_t pos = off;
    uint32_t end = off + len;
    uint32_t items = 0u;
    uint32_t depth = 1u;
    uint8_t  end_stack[32];
    uint16_t version;
    uint16_t hdr_off;

    if (len < 4u || off > SCRATCH_SIZE || end > SCRATCH_SIZE || end < off) {
        return 0u;
    }
    version = read_u16_le(&s_scratch[pos]);
    hdr_off = read_u16_le(&s_scratch[pos + 2u]);
    if (version != 0u || hdr_off != 0u) {
        return 0u;
    }
    pos += 4u;
    end_stack[0] = 0u;

    while (depth > 0u) {
        uint16_t opt;
        uint32_t nul_found = 0u;

        if (pos + 2u > end) {
            return 0u;
        }
        opt = read_u16_le(&s_scratch[pos]);
        pos += 2u;

        if (!wow16user_validate_menu_flags(opt)) {
            return 0u;
        }
        items++;

        if ((opt & MF_POPUP) == 0u) {
            if (pos + 2u > end) {
                return 0u;
            }
            pos += 2u; /* mtID */
        }

        while (pos < end) {
            uint8_t c = s_scratch[pos++];
            if (c == 0u) {
                nul_found = 1u;
                break;
            }
        }
        if (!nul_found) {
            return 0u;
        }

        if (opt & MF_POPUP) {
            if (depth >= 32u) {
                return 0u;
            }
            end_stack[depth] = (opt & FENDMENU) ? 1u : 0u;
            depth++;
        } else if (opt & FENDMENU) {
            while (depth > 0u) {
                uint8_t parent_end = end_stack[depth - 1u];
                depth--;
                if (!parent_end) {
                    break;
                }
            }
        }
    }

    return items;
}
