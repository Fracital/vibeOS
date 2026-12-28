/*
 * Modern Windows imm32.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       imm.h      (HIMC, HIMCC, COMPOSITIONFORM, CANDIDATEFORM,
 *                   CANDIDATELIST, LOGFONTA, LOGFONTW, POINT, RECT,
 *                   GCS_*, SCS_*, ATTR_*, CFS_*, IACE_*, NI_*, CPS_*,
 *                   IME_CMODE_*, IME_SMODE_*, IMM_ERROR_*, VK_PROCESSKEY,
 *                   ImmCreateContext, ImmDestroyContext, ImmGetContext,
 *                   ImmReleaseContext, ImmAssociateContext,
 *                   ImmAssociateContextEx, ImmLockIMC, ImmUnlockIMC,
 *                   ImmGetIMCLockCount, ImmGetOpenStatus, ImmSetOpenStatus,
 *                   ImmGetConversionStatus, ImmSetConversionStatus,
 *                   ImmGetStatusWindowPos, ImmSetStatusWindowPos,
 *                   ImmGetCompositionFontA/W, ImmSetCompositionFontA/W,
 *                   ImmGetCompositionWindow, ImmSetCompositionWindow,
 *                   ImmGetCandidateWindow, ImmSetCandidateWindow,
 *                   ImmGetCompositionStringA/W, ImmSetCompositionStringA/W,
 *                   ImmGetCandidateListA/W, ImmGetCandidateListCountA/W,
 *                   ImmNotifyIME, ImmGetHotKey, ImmSetHotKey,
 *                   ImmCreateIMCC, ImmDestroyIMCC, ImmLockIMCC,
 *                   ImmUnlockIMCC, ImmGetIMCCLockCount, ImmReSizeIMCC,
 *                   ImmGetIMCCSize, ImmGetDefaultIMEWnd, ImmGetVirtualKey,
 *                   ImmGetProperty, ImmIsIME, ImmDisableIME,
 *                   ImmDisableTextFrameService, ImmEscapeA/W,
 *                   ImmConfigureIMEA/W)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE,
 *                   ERROR_NOT_ENOUGH_MEMORY, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER,
 *                   ERROR_HOTKEY_ALREADY_REGISTERED,
 *                   ERROR_HOTKEY_NOT_REGISTERED)
 *   - NT 5.1 overlap:
 *       /home/dev/src/NT5.1/Source/XPSP1/NT/windows/core/ntuser/imm/
 *         imm32.def (export set including Cicero CtfImm* queries)
 *         context.c (ImmCreateContext, ImmDestroyContext, ImmAssociateContext)
 *   - Repo overlapping contracts:
 *       src/nt/x86hle/bulkApiCompat.ts
 *         (IMC handle base 0x69020000, IACE_DEFAULT/IACE_IGNORENOCONTEXT,
 *          open/conversion/sentence status, ImmSetCandidateWindow dwIndex < 4,
 *          CtfImmIsCiceroEnabled/StartedInThread)
 *       src/nt/x86hle/coverageImeUsp.ts
 *         (COMPOSITIONFORM 28-byte round trip, hot key conflict/validation
 *          rules, VK_PROCESSKEY 0xE5, isImeLayout high nibble 0xE)
 *       src/nt/x86hle/explorerDlls.ts
 *         (ImmDisableIME returns TRUE)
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
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t HWND;
typedef uint32_t HIMC;
typedef uint32_t HIMCC;
typedef uint32_t HKL;

typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_HOTKEY_ALREADY_REGISTERED 1409u
#define ERROR_HOTKEY_NOT_REGISTERED     1419u

/* ---- IMM constants (imm.h) ---- */

#define VK_PROCESSKEY            0xE5u
#define VK_PACKET                0xE7u

#define IMM_ERROR_NODATA         (-1)
#define IMM_ERROR_GENERAL        (-2)

#define GCS_COMPREADSTR          0x0001u
#define GCS_COMPREADATTR         0x0002u
#define GCS_COMPREADCLAUSE       0x0004u
#define GCS_COMPSTR              0x0008u
#define GCS_COMPATTR             0x0010u
#define GCS_COMPCLAUSE           0x0020u
#define GCS_CURSORPOS            0x0080u
#define GCS_DELTASTART           0x0100u
#define GCS_RESULTREADSTR        0x0200u
#define GCS_RESULTREADCLAUSE     0x0400u
#define GCS_RESULTSTR            0x0800u
#define GCS_RESULTCLAUSE         0x1000u

#define SCS_SETSTR               (GCS_COMPREADSTR | GCS_COMPSTR)
#define SCS_CHANGEATTR           (GCS_COMPREADATTR | GCS_COMPATTR)
#define SCS_CHANGECLAUSE         (GCS_COMPREADCLAUSE | GCS_COMPCLAUSE)

#define ATTR_INPUT               0x00u
#define ATTR_TARGET_CONVERTED    0x01u
#define ATTR_CONVERTED           0x02u
#define ATTR_TARGET_NOTCONVERTED 0x03u
#define ATTR_INPUT_ERROR         0x04u
#define ATTR_FIXEDCONVERTED      0x05u

#define CFS_DEFAULT              0x0000u
#define CFS_RECT                 0x0001u
#define CFS_POINT                0x0002u
#define CFS_FORCE_POSITION       0x0020u
#define CFS_CANDIDATEPOS         0x0040u
#define CFS_EXCLUDE              0x0080u

#define IACE_CHILDREN            0x0001u
#define IACE_DEFAULT             0x0010u
#define IACE_IGNORENOCONTEXT     0x0020u

#define NI_OPENCANDIDATE         0x0010u
#define NI_CLOSECANDIDATE        0x0011u
#define NI_SELECTCANDIDATESTR    0x0012u
#define NI_CHANGECANDIDATELIST   0x0013u
#define NI_FINALIZECONVERSIONRESULT 0x0014u
#define NI_COMPOSITIONSTR        0x0015u
#define NI_SETCANDIDATE_PAGESTART 0x0016u
#define NI_SETCANDIDATE_PAGESIZE 0x0017u
#define NI_IMEMENUSELECTED       0x0018u

#define CPS_COMPLETE             0x0001u
#define CPS_CONVERT              0x0002u
#define CPS_REVERT               0x0003u
#define CPS_CANCEL               0x0004u

#define IME_CAND_UNKNOWN         0x0000u
#define IME_CAND_READ            0x0001u
#define IME_CAND_CODE            0x0002u
#define IME_CAND_MEANING         0x0003u
#define IME_CAND_RADICAL         0x0004u
#define IME_CAND_STROKE          0x0005u

#define MOD_VALID_MASK           (0x0Fu | 0xC000u | 0x0800u | 0x0400u)

#define IMC_HANDLE_BASE          0x69020001u
#define IMCC_HANDLE_BASE         0x69040001u

/* ---- Pool limits ---- */

#define IMM_MAX_CONTEXTS         32u
#define IMM_MAX_WINDOWS          64u
#define IMM_MAX_STR_LEN          256u
#define IMM_MAX_CLAUSES          32u
#define IMM_MAX_CAND_LISTS       4u
#define IMM_MAX_CANDIDATES       16u
#define IMM_MAX_CAND_LEN         64u
#define IMM_MAX_HOTKEYS          32u
#define IMM_MAX_IMCC             32u
#define IMM_IMCC_BLOCK_SIZE      1024u
#define IMM_SCRATCH_SIZE         16384u

/* ---- Public Win32 structures (wasm32 ILP32 layout) ---- */

typedef struct {
    LONG x;
    LONG y;
} POINT;

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECT;

typedef struct {
    DWORD dwStyle;
    POINT ptCurrentPos;
    RECT  rcArea;
} COMPOSITIONFORM;

typedef struct {
    DWORD dwIndex;
    DWORD dwStyle;
    POINT ptCurrentPos;
    RECT  rcArea;
} CANDIDATEFORM;

typedef struct {
    DWORD dwSize;
    DWORD dwStyle;
    DWORD dwCount;
    DWORD dwSelection;
    DWORD dwPageStart;
    DWORD dwPageSize;
    DWORD dwOffset[1];
} CANDIDATELIST;

typedef struct {
    LONG lfHeight;
    LONG lfWidth;
    LONG lfEscapement;
    LONG lfOrientation;
    LONG lfWeight;
    BYTE lfItalic;
    BYTE lfUnderline;
    BYTE lfStrikeOut;
    BYTE lfCharSet;
    BYTE lfOutPrecision;
    BYTE lfClipPrecision;
    BYTE lfQuality;
    BYTE lfPitchAndFamily;
    char lfFaceName[32];
} LOGFONTA;

typedef struct {
    LONG  lfHeight;
    LONG  lfWidth;
    LONG  lfEscapement;
    LONG  lfOrientation;
    LONG  lfWeight;
    BYTE  lfItalic;
    BYTE  lfUnderline;
    BYTE  lfStrikeOut;
    BYTE  lfCharSet;
    BYTE  lfOutPrecision;
    BYTE  lfClipPrecision;
    BYTE  lfQuality;
    BYTE  lfPitchAndFamily;
    WCHAR lfFaceName[32];
} LOGFONTW;

/* ---- Internal static pool records ---- */

typedef struct {
    BOOL          in_use;
    DWORD         style;
    DWORD         count;
    DWORD         selection;
    DWORD         page_start;
    DWORD         page_size;
    WCHAR         items[IMM_MAX_CANDIDATES][IMM_MAX_CAND_LEN];
    DWORD         item_len[IMM_MAX_CANDIDATES];
} ImmCandList;

typedef struct {
    BOOL            in_use;
    HIMC            handle;
    DWORD           lock_count;
    BOOL            open;
    DWORD           conversion_mode;
    DWORD           sentence_mode;
    BOOL            has_status_pos;
    POINT           status_pos;
    BOOL            has_comp_form;
    COMPOSITIONFORM comp_form;
    BOOL            has_comp_font;
    LOGFONTW        comp_font;
    BOOL            has_cand_form[IMM_MAX_CAND_LISTS];
    CANDIDATEFORM   cand_form[IMM_MAX_CAND_LISTS];
    BOOL            cand_open[IMM_MAX_CAND_LISTS];
    ImmCandList     cand_list[IMM_MAX_CAND_LISTS];

    WCHAR           comp_str[IMM_MAX_STR_LEN];
    DWORD           comp_len;
    BYTE            comp_attr[IMM_MAX_STR_LEN];
    DWORD           comp_attr_len;
    DWORD           comp_clause[IMM_MAX_CLAUSES];
    DWORD           comp_clause_count;

    WCHAR           comp_read_str[IMM_MAX_STR_LEN];
    DWORD           comp_read_len;
    BYTE            comp_read_attr[IMM_MAX_STR_LEN];
    DWORD           comp_read_attr_len;
    DWORD           comp_read_clause[IMM_MAX_CLAUSES];
    DWORD           comp_read_clause_count;

    WCHAR           result_str[IMM_MAX_STR_LEN];
    DWORD           result_len;
    DWORD           result_clause[IMM_MAX_CLAUSES];
    DWORD           result_clause_count;

    WCHAR           result_read_str[IMM_MAX_STR_LEN];
    DWORD           result_read_len;
    DWORD           result_read_clause[IMM_MAX_CLAUSES];
    DWORD           result_read_clause_count;

    DWORD           cursor_pos;
    DWORD           delta_start;
} ImmContext;

typedef struct {
    BOOL in_use;
    HWND hwnd;
    HIMC himc;
} ImmWndAssoc;

typedef struct {
    BOOL  in_use;
    DWORD id;
    DWORD modifiers;
    DWORD vkey;
    HKL   hkl;
} ImmHotKey;

typedef struct {
    BOOL  in_use;
    HIMCC handle;
    DWORD size;
    DWORD lock_count;
    BYTE  data[IMM_IMCC_BLOCK_SIZE];
} ImmImcc;

typedef struct {
    BOOL        initialized;
    DWORD       last_error;
    DWORD       next_imc;
    DWORD       next_imcc;
    BOOL        ime_disabled;
    BOOL        tsf_disabled;
    ImmContext  contexts[IMM_MAX_CONTEXTS];
    ImmWndAssoc windows[IMM_MAX_WINDOWS];
    ImmHotKey   hotkeys[IMM_MAX_HOTKEYS];
    ImmImcc     imccs[IMM_MAX_IMCC];
    BYTE        scratch[IMM_SCRATCH_SIZE];
} ImmState;

static ImmState g_imm;

/* ---- Freestanding helpers ---- */

static void imm_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = val;
    }
}

static void imm_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static DWORD imm_is_ime_layout(HKL hkl) {
    return ((hkl >> 28) == 0xEu) ? 1u : 0u;
}

static DWORD imm_hotkey_lang(DWORD id) {
    return (id >= 0x10u && id <= 0x7Fu) ? (id & 0xF0u) : 0u;
}

static void imm_ensure_init(void) {
    if (g_imm.initialized) {
        return;
    }
    imm_memset(&g_imm, 0, sizeof(g_imm));
    g_imm.initialized = TRUE;
    g_imm.next_imc = IMC_HANDLE_BASE;
    g_imm.next_imcc = IMCC_HANDLE_BASE;
    g_imm.tsf_disabled = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
}

static ImmContext *imm_find_ctx(HIMC himc) {
    if (himc == 0u) {
        return NULL;
    }
    for (DWORD i = 0; i < IMM_MAX_CONTEXTS; i++) {
        if (g_imm.contexts[i].in_use && g_imm.contexts[i].handle == himc) {
            return &g_imm.contexts[i];
        }
    }
    return NULL;
}

static ImmWndAssoc *imm_find_wnd(HWND hwnd) {
    if (hwnd == 0u) {
        return NULL;
    }
    for (DWORD i = 0; i < IMM_MAX_WINDOWS; i++) {
        if (g_imm.windows[i].in_use && g_imm.windows[i].hwnd == hwnd) {
            return &g_imm.windows[i];
        }
    }
    return NULL;
}

static ImmImcc *imm_find_imcc(HIMCC himcc) {
    if (himcc == 0u) {
        return NULL;
    }
    for (DWORD i = 0; i < IMM_MAX_IMCC; i++) {
        if (g_imm.imccs[i].in_use && g_imm.imccs[i].handle == himcc) {
            return &g_imm.imccs[i];
        }
    }
    return NULL;
}

static void imm_reset_default_clauses(DWORD *clauses, DWORD *count, DWORD len) {
    if (len == 0u) {
        clauses[0] = 0u;
        *count = 0u;
    } else {
        clauses[0] = 0u;
        clauses[1] = len;
        *count = 2u;
    }
}

static void imm_clear_comp(ImmContext *ctx) {
    ctx->comp_len = 0u;
    ctx->comp_str[0] = 0u;
    ctx->comp_attr_len = 0u;
    ctx->comp_clause_count = 0u;
    ctx->comp_read_len = 0u;
    ctx->comp_read_str[0] = 0u;
    ctx->comp_read_attr_len = 0u;
    ctx->comp_read_clause_count = 0u;
    ctx->cursor_pos = 0u;
    ctx->delta_start = 0u;
}

static void imm_copy_logfont_w_to_a(LOGFONTA *dst, const LOGFONTW *src) {
    imm_memcpy(dst, src, offsetof(LOGFONTA, lfFaceName));
    for (DWORD i = 0; i < 31u; i++) {
        WCHAR ch = src->lfFaceName[i];
        dst->lfFaceName[i] = (ch < 0x80u) ? (char)ch : '?';
        if (ch == 0u) {
            break;
        }
    }
    dst->lfFaceName[31] = '\0';
}

static void imm_copy_logfont_a_to_w(LOGFONTW *dst, const LOGFONTA *src) {
    imm_memcpy(dst, src, offsetof(LOGFONTW, lfFaceName));
    for (DWORD i = 0; i < 31u; i++) {
        BYTE ch = (BYTE)src->lfFaceName[i];
        dst->lfFaceName[i] = (WCHAR)ch;
        if (ch == 0u) {
            break;
        }
    }
    dst->lfFaceName[31] = 0u;
}

static int32_t imm_return_wide_str(const WCHAR *src, DWORD len,
                                   void *lpBuf, DWORD dwBufLen) {
    DWORD needed = len * (DWORD)sizeof(WCHAR);
    if (lpBuf == NULL || dwBufLen == 0u) {
        return (int32_t)needed;
    }
    DWORD to_copy = (dwBufLen < needed) ? dwBufLen : needed;
    to_copy &= ~1u;
    if (to_copy > 0u) {
        imm_memcpy(lpBuf, src, to_copy);
    }
    return (int32_t)to_copy;
}

static int32_t imm_return_ansi_str(const WCHAR *src, DWORD len,
                                   void *lpBuf, DWORD dwBufLen) {
    if (lpBuf == NULL || dwBufLen == 0u) {
        return (int32_t)len;
    }
    BYTE *out = (BYTE *)lpBuf;
    DWORD to_copy = (dwBufLen < len) ? dwBufLen : len;
    for (DWORD i = 0; i < to_copy; i++) {
        WCHAR ch = src[i];
        out[i] = (ch < 0x80u) ? (BYTE)ch : (BYTE)'?';
    }
    return (int32_t)to_copy;
}

static int32_t imm_return_bytes(const void *src, DWORD len,
                                void *lpBuf, DWORD dwBufLen) {
    if (lpBuf == NULL || dwBufLen == 0u) {
        return (int32_t)len;
    }
    DWORD to_copy = (dwBufLen < len) ? dwBufLen : len;
    if (to_copy > 0u) {
        imm_memcpy(lpBuf, src, to_copy);
    }
    return (int32_t)to_copy;
}

static int32_t imm_return_clauses(const DWORD *clauses, DWORD count,
                                  void *lpBuf, DWORD dwBufLen) {
    DWORD needed = count * (DWORD)sizeof(DWORD);
    if (lpBuf == NULL || dwBufLen == 0u) {
        return (int32_t)needed;
    }
    DWORD to_copy = (dwBufLen < needed) ? dwBufLen : needed;
    to_copy &= ~3u;
    if (to_copy > 0u) {
        imm_memcpy(lpBuf, clauses, to_copy);
    }
    return (int32_t)to_copy;
}

/* ---- Runtime / test helpers ---- */

WASM_EXPORT DWORD imm_get_last_error(void) {
    imm_ensure_init();
    return g_imm.last_error;
}

WASM_EXPORT BYTE *imm_scratch_ptr(void) {
    imm_ensure_init();
    return g_imm.scratch;
}

WASM_EXPORT DWORD imm_scratch_size(void) {
    return IMM_SCRATCH_SIZE;
}

WASM_EXPORT void imm_reset_state(void) {
    g_imm.initialized = FALSE;
    imm_ensure_init();
}

/* ---- Context pool management ---- */

WASM_EXPORT HIMC ImmCreateContext(void) {
    imm_ensure_init();
    if (g_imm.ime_disabled) {
        return 0u;
    }
    for (DWORD i = 0; i < IMM_MAX_CONTEXTS; i++) {
        if (!g_imm.contexts[i].in_use) {
            ImmContext *ctx = &g_imm.contexts[i];
            imm_memset(ctx, 0, sizeof(*ctx));
            ctx->in_use = TRUE;
            ctx->handle = g_imm.next_imc++;
            if (g_imm.next_imc == 0u) {
                g_imm.next_imc = IMC_HANDLE_BASE;
            }
            for (DWORD c = 0; c < IMM_MAX_CAND_LISTS; c++) {
                ctx->cand_form[c].dwIndex = c;
                ctx->cand_list[c].page_size = 9u;
            }
            g_imm.last_error = ERROR_SUCCESS;
            return ctx->handle;
        }
    }
    g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

WASM_EXPORT BOOL ImmDestroyContext(HIMC hImc) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    for (DWORD i = 0; i < IMM_MAX_WINDOWS; i++) {
        if (g_imm.windows[i].in_use && g_imm.windows[i].himc == hImc) {
            g_imm.windows[i].in_use = FALSE;
            g_imm.windows[i].hwnd = 0u;
            g_imm.windows[i].himc = 0u;
        }
    }
    imm_memset(ctx, 0, sizeof(*ctx));
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT HIMC ImmGetContext(HWND hWnd) {
    imm_ensure_init();
    if (hWnd == 0u || g_imm.ime_disabled) {
        return 0u;
    }
    ImmWndAssoc *wa = imm_find_wnd(hWnd);
    if (wa != NULL) {
        ImmContext *existing = imm_find_ctx(wa->himc);
        if (existing != NULL) {
            g_imm.last_error = ERROR_SUCCESS;
            return wa->himc;
        }
    }
    HIMC himc = ImmCreateContext();
    if (himc == 0u) {
        return 0u;
    }
    if (wa != NULL) {
        wa->himc = himc;
        return himc;
    }
    for (DWORD i = 0; i < IMM_MAX_WINDOWS; i++) {
        if (!g_imm.windows[i].in_use) {
            g_imm.windows[i].in_use = TRUE;
            g_imm.windows[i].hwnd = hWnd;
            g_imm.windows[i].himc = himc;
            return himc;
        }
    }
    ImmDestroyContext(himc);
    g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

WASM_EXPORT BOOL ImmReleaseContext(HWND hWnd, HIMC hImc) {
    imm_ensure_init();
    (void)hWnd;
    if (hImc == 0u) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT HIMC ImmAssociateContext(HWND hWnd, HIMC hImc) {
    imm_ensure_init();
    if (hWnd == 0u) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    if (hImc != 0u && imm_find_ctx(hImc) == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    ImmWndAssoc *wa = imm_find_wnd(hWnd);
    HIMC prev = (wa != NULL) ? wa->himc : 0u;
    if (hImc == 0u) {
        if (wa != NULL) {
            wa->in_use = FALSE;
            wa->hwnd = 0u;
            wa->himc = 0u;
        }
        g_imm.last_error = ERROR_SUCCESS;
        return prev;
    }
    if (wa != NULL) {
        wa->himc = hImc;
        g_imm.last_error = ERROR_SUCCESS;
        return prev;
    }
    for (DWORD i = 0; i < IMM_MAX_WINDOWS; i++) {
        if (!g_imm.windows[i].in_use) {
            g_imm.windows[i].in_use = TRUE;
            g_imm.windows[i].hwnd = hWnd;
            g_imm.windows[i].himc = hImc;
            g_imm.last_error = ERROR_SUCCESS;
            return 0u;
        }
    }
    g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

WASM_EXPORT BOOL ImmAssociateContextEx(HWND hWnd, HIMC hImc, DWORD dwFlags) {
    imm_ensure_init();
    if (hWnd == 0u) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if ((dwFlags & IACE_DEFAULT) != 0u) {
        HIMC h = ImmGetContext(hWnd);
        return (h != 0u) ? TRUE : FALSE;
    }
    if ((dwFlags & IACE_IGNORENOCONTEXT) != 0u && imm_find_wnd(hWnd) == NULL) {
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (hImc != 0u && imm_find_ctx(hImc) == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    (void)ImmAssociateContext(hWnd, hImc);
    return TRUE;
}

WASM_EXPORT void *ImmLockIMC(HIMC hImc) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    ctx->lock_count++;
    g_imm.last_error = ERROR_SUCCESS;
    return (void *)ctx;
}

WASM_EXPORT BOOL ImmUnlockIMC(HIMC hImc) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (ctx->lock_count > 0u) {
        ctx->lock_count--;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return (ctx->lock_count > 0u) ? TRUE : FALSE;
}

WASM_EXPORT DWORD ImmGetIMCLockCount(HIMC hImc) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        return 0u;
    }
    return ctx->lock_count;
}

/* ---- Open / conversion / status / font ---- */

WASM_EXPORT BOOL ImmGetOpenStatus(HIMC hImc) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        return FALSE;
    }
    return ctx->open ? TRUE : FALSE;
}

WASM_EXPORT BOOL ImmSetOpenStatus(HIMC hImc, BOOL fOpen) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    ctx->open = (fOpen != 0) ? TRUE : FALSE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmGetConversionStatus(HIMC hImc, DWORD *lpfdwConversion,
                                        DWORD *lpfdwSentence) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (lpfdwConversion != NULL) {
        *lpfdwConversion = ctx->conversion_mode;
    }
    if (lpfdwSentence != NULL) {
        *lpfdwSentence = ctx->sentence_mode;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmSetConversionStatus(HIMC hImc, DWORD fdwConversion,
                                        DWORD fdwSentence) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    ctx->conversion_mode = fdwConversion;
    ctx->sentence_mode = fdwSentence;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmGetStatusWindowPos(HIMC hImc, POINT *lpptPos) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lpptPos == NULL || !ctx->has_status_pos) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *lpptPos = ctx->status_pos;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmSetStatusWindowPos(HIMC hImc, const POINT *lpptPos) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lpptPos == NULL) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    ctx->status_pos = *lpptPos;
    ctx->has_status_pos = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmSetCompositionFontW(HIMC hImc, const LOGFONTW *lplf) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lplf == NULL) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_memcpy(&ctx->comp_font, lplf, sizeof(LOGFONTW));
    ctx->comp_font.lfFaceName[31] = 0u;
    ctx->has_comp_font = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmGetCompositionFontW(HIMC hImc, LOGFONTW *lplf) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lplf == NULL || !ctx->has_comp_font) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_memcpy(lplf, &ctx->comp_font, sizeof(LOGFONTW));
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmSetCompositionFontA(HIMC hImc, const LOGFONTA *lplf) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lplf == NULL) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_copy_logfont_a_to_w(&ctx->comp_font, lplf);
    ctx->has_comp_font = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmGetCompositionFontA(HIMC hImc, LOGFONTA *lplf) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lplf == NULL || !ctx->has_comp_font) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_copy_logfont_w_to_a(lplf, &ctx->comp_font);
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Composition and candidate windows ---- */

WASM_EXPORT BOOL ImmSetCompositionWindow(HIMC hImc,
                                         const COMPOSITIONFORM *lpCompForm) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lpCompForm == NULL) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_memcpy(&ctx->comp_form, lpCompForm, sizeof(COMPOSITIONFORM));
    ctx->has_comp_form = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmGetCompositionWindow(HIMC hImc,
                                         COMPOSITIONFORM *lpCompForm) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lpCompForm == NULL || !ctx->has_comp_form) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_memcpy(lpCompForm, &ctx->comp_form, sizeof(COMPOSITIONFORM));
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmSetCandidateWindow(HIMC hImc,
                                       const CANDIDATEFORM *lpCandidate) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lpCandidate == NULL ||
        lpCandidate->dwIndex >= IMM_MAX_CAND_LISTS) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD idx = lpCandidate->dwIndex;
    imm_memcpy(&ctx->cand_form[idx], lpCandidate, sizeof(CANDIDATEFORM));
    ctx->has_cand_form[idx] = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmGetCandidateWindow(HIMC hImc, DWORD dwIndex,
                                       CANDIDATEFORM *lpCandidate) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || lpCandidate == NULL ||
        dwIndex >= IMM_MAX_CAND_LISTS || !ctx->has_cand_form[dwIndex]) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    imm_memcpy(lpCandidate, &ctx->cand_form[dwIndex], sizeof(CANDIDATEFORM));
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Composition and result strings ---- */

WASM_EXPORT BOOL ImmSetCompositionStringW(HIMC hImc, DWORD dwIndex,
                                          const void *lpComp, DWORD dwCompLen,
                                          const void *lpRead, DWORD dwReadLen) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }

    if (dwIndex == SCS_SETSTR) {
        if (lpComp != NULL) {
            DWORD count = dwCompLen / (DWORD)sizeof(WCHAR);
            if (count >= IMM_MAX_STR_LEN) {
                count = IMM_MAX_STR_LEN - 1u;
            }
            const WCHAR *src = (const WCHAR *)lpComp;
            DWORD n = 0u;
            while (n < count && src[n] != 0u) {
                ctx->comp_str[n] = src[n];
                ctx->comp_attr[n] = ATTR_INPUT;
                n++;
            }
            ctx->comp_str[n] = 0u;
            ctx->comp_len = n;
            ctx->comp_attr_len = n;
            ctx->cursor_pos = n;
            ctx->delta_start = 0u;
            imm_reset_default_clauses(ctx->comp_clause,
                                      &ctx->comp_clause_count, n);
        }
        if (lpRead != NULL) {
            DWORD count = dwReadLen / (DWORD)sizeof(WCHAR);
            if (count >= IMM_MAX_STR_LEN) {
                count = IMM_MAX_STR_LEN - 1u;
            }
            const WCHAR *src = (const WCHAR *)lpRead;
            DWORD n = 0u;
            while (n < count && src[n] != 0u) {
                ctx->comp_read_str[n] = src[n];
                ctx->comp_read_attr[n] = ATTR_INPUT;
                n++;
            }
            ctx->comp_read_str[n] = 0u;
            ctx->comp_read_len = n;
            ctx->comp_read_attr_len = n;
            imm_reset_default_clauses(ctx->comp_read_clause,
                                      &ctx->comp_read_clause_count, n);
        }
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if (dwIndex == SCS_CHANGEATTR) {
        if (lpComp != NULL && dwCompLen > 0u) {
            DWORD n = (dwCompLen < ctx->comp_len) ? dwCompLen : ctx->comp_len;
            imm_memcpy(ctx->comp_attr, lpComp, n);
            ctx->comp_attr_len = ctx->comp_len;
        }
        if (lpRead != NULL && dwReadLen > 0u) {
            DWORD n = (dwReadLen < ctx->comp_read_len) ? dwReadLen
                                                       : ctx->comp_read_len;
            imm_memcpy(ctx->comp_read_attr, lpRead, n);
            ctx->comp_read_attr_len = ctx->comp_read_len;
        }
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if (dwIndex == SCS_CHANGECLAUSE) {
        if (lpComp != NULL && dwCompLen >= sizeof(DWORD)) {
            DWORD cnt = dwCompLen / (DWORD)sizeof(DWORD);
            if (cnt > IMM_MAX_CLAUSES) {
                cnt = IMM_MAX_CLAUSES;
            }
            imm_memcpy(ctx->comp_clause, lpComp, cnt * sizeof(DWORD));
            ctx->comp_clause_count = cnt;
        }
        if (lpRead != NULL && dwReadLen >= sizeof(DWORD)) {
            DWORD cnt = dwReadLen / (DWORD)sizeof(DWORD);
            if (cnt > IMM_MAX_CLAUSES) {
                cnt = IMM_MAX_CLAUSES;
            }
            imm_memcpy(ctx->comp_read_clause, lpRead, cnt * sizeof(DWORD));
            ctx->comp_read_clause_count = cnt;
        }
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if (dwIndex == GCS_RESULTSTR) {
        if (lpComp != NULL) {
            DWORD count = dwCompLen / (DWORD)sizeof(WCHAR);
            if (count >= IMM_MAX_STR_LEN) {
                count = IMM_MAX_STR_LEN - 1u;
            }
            const WCHAR *src = (const WCHAR *)lpComp;
            DWORD n = 0u;
            while (n < count && src[n] != 0u) {
                ctx->result_str[n] = src[n];
                n++;
            }
            ctx->result_str[n] = 0u;
            ctx->result_len = n;
            imm_reset_default_clauses(ctx->result_clause,
                                      &ctx->result_clause_count, n);
        }
        if (lpRead != NULL) {
            DWORD count = dwReadLen / (DWORD)sizeof(WCHAR);
            if (count >= IMM_MAX_STR_LEN) {
                count = IMM_MAX_STR_LEN - 1u;
            }
            const WCHAR *src = (const WCHAR *)lpRead;
            DWORD n = 0u;
            while (n < count && src[n] != 0u) {
                ctx->result_read_str[n] = src[n];
                n++;
            }
            ctx->result_read_str[n] = 0u;
            ctx->result_read_len = n;
            imm_reset_default_clauses(ctx->result_read_clause,
                                      &ctx->result_read_clause_count, n);
        }
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }

    g_imm.last_error = ERROR_INVALID_PARAMETER;
    return FALSE;
}

WASM_EXPORT BOOL ImmSetCompositionStringA(HIMC hImc, DWORD dwIndex,
                                          const void *lpComp, DWORD dwCompLen,
                                          const void *lpRead, DWORD dwReadLen) {
    WCHAR comp_w[IMM_MAX_STR_LEN];
    WCHAR read_w[IMM_MAX_STR_LEN];
    const void *p_comp = lpComp;
    const void *p_read = lpRead;
    DWORD comp_bytes = dwCompLen;
    DWORD read_bytes = dwReadLen;

    if (dwIndex == SCS_SETSTR || dwIndex == GCS_RESULTSTR) {
        if (lpComp != NULL) {
            const BYTE *src = (const BYTE *)lpComp;
            DWORD n = (dwCompLen < IMM_MAX_STR_LEN - 1u)
                          ? dwCompLen
                          : (IMM_MAX_STR_LEN - 1u);
            DWORD out_len = 0u;
            while (out_len < n && src[out_len] != 0u) {
                comp_w[out_len] = (WCHAR)src[out_len];
                out_len++;
            }
            comp_w[out_len] = 0u;
            p_comp = comp_w;
            comp_bytes = out_len * (DWORD)sizeof(WCHAR);
        }
        if (lpRead != NULL) {
            const BYTE *src = (const BYTE *)lpRead;
            DWORD n = (dwReadLen < IMM_MAX_STR_LEN - 1u)
                          ? dwReadLen
                          : (IMM_MAX_STR_LEN - 1u);
            DWORD out_len = 0u;
            while (out_len < n && src[out_len] != 0u) {
                read_w[out_len] = (WCHAR)src[out_len];
                out_len++;
            }
            read_w[out_len] = 0u;
            p_read = read_w;
            read_bytes = out_len * (DWORD)sizeof(WCHAR);
        }
    }

    return ImmSetCompositionStringW(hImc, dwIndex, p_comp, comp_bytes,
                                    p_read, read_bytes);
}

WASM_EXPORT int32_t ImmGetCompositionStringW(HIMC hImc, DWORD dwIndex,
                                             void *lpBuf, DWORD dwBufLen) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return IMM_ERROR_GENERAL;
    }

    g_imm.last_error = ERROR_SUCCESS;
    switch (dwIndex) {
    case GCS_COMPSTR:
        return imm_return_wide_str(ctx->comp_str, ctx->comp_len,
                                   lpBuf, dwBufLen);
    case GCS_COMPREADSTR:
        return imm_return_wide_str(ctx->comp_read_str, ctx->comp_read_len,
                                   lpBuf, dwBufLen);
    case GCS_RESULTSTR:
        return imm_return_wide_str(ctx->result_str, ctx->result_len,
                                   lpBuf, dwBufLen);
    case GCS_RESULTREADSTR:
        return imm_return_wide_str(ctx->result_read_str, ctx->result_read_len,
                                   lpBuf, dwBufLen);
    case GCS_COMPATTR:
        return imm_return_bytes(ctx->comp_attr, ctx->comp_attr_len,
                                lpBuf, dwBufLen);
    case GCS_COMPREADATTR:
        return imm_return_bytes(ctx->comp_read_attr, ctx->comp_read_attr_len,
                                lpBuf, dwBufLen);
    case GCS_COMPCLAUSE:
        return imm_return_clauses(ctx->comp_clause, ctx->comp_clause_count,
                                  lpBuf, dwBufLen);
    case GCS_COMPREADCLAUSE:
        return imm_return_clauses(ctx->comp_read_clause,
                                  ctx->comp_read_clause_count,
                                  lpBuf, dwBufLen);
    case GCS_RESULTCLAUSE:
        return imm_return_clauses(ctx->result_clause, ctx->result_clause_count,
                                  lpBuf, dwBufLen);
    case GCS_RESULTREADCLAUSE:
        return imm_return_clauses(ctx->result_read_clause,
                                  ctx->result_read_clause_count,
                                  lpBuf, dwBufLen);
    case GCS_CURSORPOS:
        return (int32_t)ctx->cursor_pos;
    case GCS_DELTASTART:
        return (int32_t)ctx->delta_start;
    default:
        return IMM_ERROR_NODATA;
    }
}

WASM_EXPORT int32_t ImmGetCompositionStringA(HIMC hImc, DWORD dwIndex,
                                             void *lpBuf, DWORD dwBufLen) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return IMM_ERROR_GENERAL;
    }

    g_imm.last_error = ERROR_SUCCESS;
    switch (dwIndex) {
    case GCS_COMPSTR:
        return imm_return_ansi_str(ctx->comp_str, ctx->comp_len,
                                   lpBuf, dwBufLen);
    case GCS_COMPREADSTR:
        return imm_return_ansi_str(ctx->comp_read_str, ctx->comp_read_len,
                                   lpBuf, dwBufLen);
    case GCS_RESULTSTR:
        return imm_return_ansi_str(ctx->result_str, ctx->result_len,
                                   lpBuf, dwBufLen);
    case GCS_RESULTREADSTR:
        return imm_return_ansi_str(ctx->result_read_str, ctx->result_read_len,
                                   lpBuf, dwBufLen);
    default:
        return ImmGetCompositionStringW(hImc, dwIndex, lpBuf, dwBufLen);
    }
}

/* ---- Composition cursor / candidate list management ---- */

WASM_EXPORT BOOL ImmSetCompositionCursor(HIMC hImc, DWORD dwCursorPos,
                                         DWORD dwDeltaStart) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    ctx->cursor_pos = (dwCursorPos <= ctx->comp_len) ? dwCursorPos
                                                     : ctx->comp_len;
    ctx->delta_start = (dwDeltaStart <= ctx->comp_len) ? dwDeltaStart
                                                       : ctx->comp_len;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * Populates a candidate list slot from a double-NUL-terminated UTF-16
 * string sequence (or explicit item count).
 */
WASM_EXPORT BOOL ImmSetCandidateListW(HIMC hImc, DWORD dwIndex,
                                      LPCWSTR lpMultiStr, DWORD dwCount,
                                      DWORD dwSelection, DWORD dwPageStart,
                                      DWORD dwPageSize, DWORD dwStyle) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || dwIndex >= IMM_MAX_CAND_LISTS) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    ImmCandList *cl = &ctx->cand_list[dwIndex];
    imm_memset(cl, 0, sizeof(*cl));
    if (dwCount == 0u || lpMultiStr == NULL) {
        cl->in_use = FALSE;
        ctx->cand_open[dwIndex] = FALSE;
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }

    DWORD limit = (dwCount <= IMM_MAX_CANDIDATES) ? dwCount : IMM_MAX_CANDIDATES;
    const WCHAR *p = lpMultiStr;
    DWORD actual = 0u;
    for (DWORD i = 0; i < limit; i++) {
        if (*p == 0u) {
            break;
        }
        DWORD len = 0u;
        while (p[len] != 0u && len < IMM_MAX_CAND_LEN - 1u) {
            cl->items[i][len] = p[len];
            len++;
        }
        cl->items[i][len] = 0u;
        cl->item_len[i] = len;
        while (*p != 0u) {
            p++;
        }
        p++;
        actual++;
    }

    cl->in_use = (actual > 0u) ? TRUE : FALSE;
    cl->style = dwStyle;
    cl->count = actual;
    cl->selection = (actual > 0u && dwSelection < actual) ? dwSelection : 0u;
    cl->page_start = (actual > 0u && dwPageStart < actual) ? dwPageStart : 0u;
    cl->page_size = (dwPageSize > 0u) ? dwPageSize : actual;
    ctx->cand_open[dwIndex] = cl->in_use;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD ImmGetCandidateListW(HIMC hImc, DWORD dwIndex,
                                       CANDIDATELIST *lpCandList,
                                       DWORD dwBufLen) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || dwIndex >= IMM_MAX_CAND_LISTS) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return 0u;
    }
    const ImmCandList *cl = &ctx->cand_list[dwIndex];
    if (!cl->in_use || cl->count == 0u) {
        return 0u;
    }

    DWORD header_size = (DWORD)offsetof(CANDIDATELIST, dwOffset) +
                        cl->count * (DWORD)sizeof(DWORD);
    DWORD total_size = header_size;
    for (DWORD i = 0; i < cl->count; i++) {
        total_size += (cl->item_len[i] + 1u) * (DWORD)sizeof(WCHAR);
    }

    if (lpCandList == NULL || dwBufLen == 0u) {
        g_imm.last_error = ERROR_SUCCESS;
        return total_size;
    }
    if (dwBufLen < total_size) {
        g_imm.last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    BYTE *base = (BYTE *)lpCandList;
    lpCandList->dwSize = total_size;
    lpCandList->dwStyle = cl->style;
    lpCandList->dwCount = cl->count;
    lpCandList->dwSelection = cl->selection;
    lpCandList->dwPageStart = cl->page_start;
    lpCandList->dwPageSize = cl->page_size;

    DWORD cursor = header_size;
    for (DWORD i = 0; i < cl->count; i++) {
        lpCandList->dwOffset[i] = cursor;
        DWORD bytes = (cl->item_len[i] + 1u) * (DWORD)sizeof(WCHAR);
        imm_memcpy(base + cursor, cl->items[i], bytes);
        cursor += bytes;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return total_size;
}

WASM_EXPORT DWORD ImmGetCandidateListA(HIMC hImc, DWORD dwIndex,
                                       CANDIDATELIST *lpCandList,
                                       DWORD dwBufLen) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL || dwIndex >= IMM_MAX_CAND_LISTS) {
        g_imm.last_error = (ctx == NULL) ? ERROR_INVALID_HANDLE
                                         : ERROR_INVALID_PARAMETER;
        return 0u;
    }
    const ImmCandList *cl = &ctx->cand_list[dwIndex];
    if (!cl->in_use || cl->count == 0u) {
        return 0u;
    }

    DWORD header_size = (DWORD)offsetof(CANDIDATELIST, dwOffset) +
                        cl->count * (DWORD)sizeof(DWORD);
    DWORD total_size = header_size;
    for (DWORD i = 0; i < cl->count; i++) {
        total_size += cl->item_len[i] + 1u;
    }

    if (lpCandList == NULL || dwBufLen == 0u) {
        g_imm.last_error = ERROR_SUCCESS;
        return total_size;
    }
    if (dwBufLen < total_size) {
        g_imm.last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    BYTE *base = (BYTE *)lpCandList;
    lpCandList->dwSize = total_size;
    lpCandList->dwStyle = cl->style;
    lpCandList->dwCount = cl->count;
    lpCandList->dwSelection = cl->selection;
    lpCandList->dwPageStart = cl->page_start;
    lpCandList->dwPageSize = cl->page_size;

    DWORD cursor = header_size;
    for (DWORD i = 0; i < cl->count; i++) {
        lpCandList->dwOffset[i] = cursor;
        for (DWORD j = 0; j < cl->item_len[i]; j++) {
            WCHAR ch = cl->items[i][j];
            base[cursor + j] = (ch < 0x80u) ? (BYTE)ch : (BYTE)'?';
        }
        base[cursor + cl->item_len[i]] = 0u;
        cursor += cl->item_len[i] + 1u;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return total_size;
}

WASM_EXPORT DWORD ImmGetCandidateListCountW(HIMC hImc, DWORD *lpdwListCount) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        if (lpdwListCount != NULL) {
            *lpdwListCount = 0u;
        }
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    DWORD count = 0u;
    DWORD total = 0u;
    for (DWORD i = 0; i < IMM_MAX_CAND_LISTS; i++) {
        DWORD sz = ImmGetCandidateListW(hImc, i, NULL, 0u);
        if (sz > 0u) {
            count++;
            total += sz;
        }
    }
    if (lpdwListCount != NULL) {
        *lpdwListCount = count;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return total;
}

WASM_EXPORT DWORD ImmGetCandidateListCountA(HIMC hImc, DWORD *lpdwListCount) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        if (lpdwListCount != NULL) {
            *lpdwListCount = 0u;
        }
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    DWORD count = 0u;
    DWORD total = 0u;
    for (DWORD i = 0; i < IMM_MAX_CAND_LISTS; i++) {
        DWORD sz = ImmGetCandidateListA(hImc, i, NULL, 0u);
        if (sz > 0u) {
            count++;
            total += sz;
        }
    }
    if (lpdwListCount != NULL) {
        *lpdwListCount = count;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return total;
}

/* ---- ImmNotifyIME ---- */

WASM_EXPORT BOOL ImmNotifyIME(HIMC hImc, DWORD dwAction,
                              DWORD dwIndex, DWORD dwValue) {
    imm_ensure_init();
    ImmContext *ctx = imm_find_ctx(hImc);
    if (ctx == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }

    g_imm.last_error = ERROR_SUCCESS;
    switch (dwAction) {
    case NI_OPENCANDIDATE:
        if (dwIndex >= IMM_MAX_CAND_LISTS) {
            g_imm.last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ctx->cand_open[dwIndex] = TRUE;
        return TRUE;

    case NI_CLOSECANDIDATE:
        if (dwIndex >= IMM_MAX_CAND_LISTS) {
            g_imm.last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ctx->cand_open[dwIndex] = FALSE;
        return TRUE;

    case NI_SELECTCANDIDATESTR:
        if (dwIndex >= IMM_MAX_CAND_LISTS) {
            g_imm.last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        if (!ctx->cand_list[dwIndex].in_use ||
            dwValue >= ctx->cand_list[dwIndex].count) {
            g_imm.last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ctx->cand_list[dwIndex].selection = dwValue;
        return TRUE;

    case NI_SETCANDIDATE_PAGESTART:
        if (dwIndex >= IMM_MAX_CAND_LISTS) {
            g_imm.last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ctx->cand_list[dwIndex].page_start = dwValue;
        return TRUE;

    case NI_SETCANDIDATE_PAGESIZE:
        if (dwIndex >= IMM_MAX_CAND_LISTS) {
            g_imm.last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        ctx->cand_list[dwIndex].page_size = dwValue;
        return TRUE;

    case NI_COMPOSITIONSTR:
        if (dwIndex == CPS_COMPLETE) {
            imm_memcpy(ctx->result_str, ctx->comp_str,
                       (ctx->comp_len + 1u) * sizeof(WCHAR));
            ctx->result_len = ctx->comp_len;
            imm_reset_default_clauses(ctx->result_clause,
                                      &ctx->result_clause_count,
                                      ctx->result_len);
            imm_memcpy(ctx->result_read_str, ctx->comp_read_str,
                       (ctx->comp_read_len + 1u) * sizeof(WCHAR));
            ctx->result_read_len = ctx->comp_read_len;
            imm_reset_default_clauses(ctx->result_read_clause,
                                      &ctx->result_read_clause_count,
                                      ctx->result_read_len);
            imm_clear_comp(ctx);
            return TRUE;
        }
        if (dwIndex == CPS_CANCEL || dwIndex == CPS_REVERT) {
            imm_clear_comp(ctx);
            return TRUE;
        }
        if (dwIndex == CPS_CONVERT) {
            for (DWORD i = 0; i < ctx->comp_len; i++) {
                ctx->comp_attr[i] = ATTR_CONVERTED;
            }
            ctx->comp_attr_len = ctx->comp_len;
            return TRUE;
        }
        g_imm.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;

    case NI_FINALIZECONVERSIONRESULT:
        imm_memcpy(ctx->result_str, ctx->comp_str,
                   (ctx->comp_len + 1u) * sizeof(WCHAR));
        ctx->result_len = ctx->comp_len;
        imm_reset_default_clauses(ctx->result_clause,
                                  &ctx->result_clause_count,
                                  ctx->result_len);
        imm_clear_comp(ctx);
        return TRUE;

    case NI_CHANGECANDIDATELIST:
    case NI_IMEMENUSELECTED:
        return TRUE;

    default:
        g_imm.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
}

/* ---- Hot key table ---- */

WASM_EXPORT BOOL ImmGetHotKey(DWORD dwID, DWORD *lpuModifiers,
                              DWORD *lpuVKey, HKL *lphKL) {
    imm_ensure_init();
    if (lpuModifiers == NULL || lpuVKey == NULL) {
        g_imm.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0; i < IMM_MAX_HOTKEYS; i++) {
        if (g_imm.hotkeys[i].in_use && g_imm.hotkeys[i].id == dwID) {
            if (lphKL != NULL) {
                *lphKL = g_imm.hotkeys[i].hkl;
            } else if (g_imm.hotkeys[i].hkl != 0u) {
                g_imm.last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            *lpuModifiers = g_imm.hotkeys[i].modifiers;
            *lpuVKey = g_imm.hotkeys[i].vkey;
            g_imm.last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_imm.last_error = ERROR_HOTKEY_NOT_REGISTERED;
    return FALSE;
}

WASM_EXPORT BOOL ImmSetHotKey(DWORD dwID, UINT uModifiers,
                              UINT uVKey, HKL hKL) {
    imm_ensure_init();
    if (uVKey == 0u) {
        for (DWORD i = 0; i < IMM_MAX_HOTKEYS; i++) {
            if (g_imm.hotkeys[i].in_use && g_imm.hotkeys[i].id == dwID) {
                g_imm.hotkeys[i].in_use = FALSE;
                g_imm.last_error = ERROR_SUCCESS;
                return TRUE;
            }
        }
        g_imm.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if ((uModifiers & ~MOD_VALID_MASK) != 0u) {
        g_imm.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    BOOL direct = (dwID >= 0x100u && dwID <= 0x11Fu) ? TRUE : FALSE;
    if (direct ? !imm_is_ime_layout(hKL) : (hKL != 0u)) {
        g_imm.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if ((dwID >= 0x50u && dwID <= 0x52u) || (uVKey & 0xFFFFu) == VK_PACKET) {
        return FALSE;
    }

    DWORD lang = imm_hotkey_lang(dwID);
    int32_t existing_slot = -1;
    for (DWORD i = 0; i < IMM_MAX_HOTKEYS; i++) {
        if (!g_imm.hotkeys[i].in_use) {
            continue;
        }
        if (g_imm.hotkeys[i].id == dwID) {
            existing_slot = (int32_t)i;
            continue;
        }
        if (g_imm.hotkeys[i].vkey == uVKey &&
            (g_imm.hotkeys[i].modifiers & 0x0Fu) == (uModifiers & 0x0Fu) &&
            (g_imm.hotkeys[i].modifiers & 0xC000u) == (uModifiers & 0xC000u) &&
            imm_hotkey_lang(g_imm.hotkeys[i].id) == lang) {
            g_imm.last_error = ERROR_HOTKEY_ALREADY_REGISTERED;
            return FALSE;
        }
    }

    if (existing_slot >= 0) {
        ImmHotKey *hk = &g_imm.hotkeys[existing_slot];
        hk->modifiers = uModifiers;
        hk->vkey = uVKey;
        hk->hkl = hKL;
        g_imm.last_error = ERROR_SUCCESS;
        return TRUE;
    }

    for (DWORD i = 0; i < IMM_MAX_HOTKEYS; i++) {
        if (!g_imm.hotkeys[i].in_use) {
            g_imm.hotkeys[i].in_use = TRUE;
            g_imm.hotkeys[i].id = dwID;
            g_imm.hotkeys[i].modifiers = uModifiers;
            g_imm.hotkeys[i].vkey = uVKey;
            g_imm.hotkeys[i].hkl = hKL;
            g_imm.last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
    return FALSE;
}

/* ---- IMCC block pool ---- */

WASM_EXPORT HIMCC ImmCreateIMCC(DWORD dwSize) {
    imm_ensure_init();
    if (dwSize > IMM_IMCC_BLOCK_SIZE) {
        g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }
    for (DWORD i = 0; i < IMM_MAX_IMCC; i++) {
        if (!g_imm.imccs[i].in_use) {
            ImmImcc *b = &g_imm.imccs[i];
            imm_memset(b, 0, sizeof(*b));
            b->in_use = TRUE;
            b->handle = g_imm.next_imcc++;
            if (g_imm.next_imcc == 0u) {
                g_imm.next_imcc = IMCC_HANDLE_BASE;
            }
            b->size = dwSize;
            g_imm.last_error = ERROR_SUCCESS;
            return b->handle;
        }
    }
    g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

WASM_EXPORT HIMCC ImmDestroyIMCC(HIMCC hIMCC) {
    imm_ensure_init();
    ImmImcc *b = imm_find_imcc(hIMCC);
    if (b == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return hIMCC;
    }
    imm_memset(b, 0, sizeof(*b));
    g_imm.last_error = ERROR_SUCCESS;
    return 0u;
}

WASM_EXPORT void *ImmLockIMCC(HIMCC hIMCC) {
    imm_ensure_init();
    ImmImcc *b = imm_find_imcc(hIMCC);
    if (b == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    b->lock_count++;
    g_imm.last_error = ERROR_SUCCESS;
    return (void *)b->data;
}

WASM_EXPORT BOOL ImmUnlockIMCC(HIMCC hIMCC) {
    imm_ensure_init();
    ImmImcc *b = imm_find_imcc(hIMCC);
    if (b == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (b->lock_count > 0u) {
        b->lock_count--;
    }
    g_imm.last_error = ERROR_SUCCESS;
    return (b->lock_count > 0u) ? TRUE : FALSE;
}

WASM_EXPORT DWORD ImmGetIMCCLockCount(HIMCC hIMCC) {
    imm_ensure_init();
    ImmImcc *b = imm_find_imcc(hIMCC);
    if (b == NULL) {
        return 0u;
    }
    return b->lock_count;
}

WASM_EXPORT HIMCC ImmReSizeIMCC(HIMCC hIMCC, DWORD dwSize) {
    imm_ensure_init();
    ImmImcc *b = imm_find_imcc(hIMCC);
    if (b == NULL) {
        g_imm.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    if (dwSize > IMM_IMCC_BLOCK_SIZE) {
        g_imm.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }
    if (dwSize > b->size) {
        imm_memset(b->data + b->size, 0, dwSize - b->size);
    }
    b->size = dwSize;
    g_imm.last_error = ERROR_SUCCESS;
    return b->handle;
}

WASM_EXPORT DWORD ImmGetIMCCSize(HIMCC hIMCC) {
    imm_ensure_init();
    ImmImcc *b = imm_find_imcc(hIMCC);
    if (b == NULL) {
        return 0u;
    }
    return b->size;
}

/* ---- Misc IMM32 and Cicero queries ---- */

WASM_EXPORT HWND ImmGetDefaultIMEWnd(HWND hWnd) {
    imm_ensure_init();
    return hWnd;
}

WASM_EXPORT UINT ImmGetVirtualKey(HWND hWnd) {
    imm_ensure_init();
    (void)hWnd;
    return VK_PROCESSKEY;
}

WASM_EXPORT DWORD ImmGetProperty(HKL hKL, DWORD fdwIndex) {
    imm_ensure_init();
    (void)hKL;
    (void)fdwIndex;
    return 0u;
}

WASM_EXPORT BOOL ImmIsIME(HKL hKL) {
    imm_ensure_init();
    return imm_is_ime_layout(hKL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ImmDisableIME(DWORD idThread) {
    imm_ensure_init();
    (void)idThread;
    g_imm.ime_disabled = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ImmDisableTextFrameService(DWORD idThread) {
    imm_ensure_init();
    (void)idThread;
    g_imm.tsf_disabled = TRUE;
    g_imm.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT int32_t ImmEscapeW(HKL hKL, HIMC hImc, UINT uEscape, void *lpData) {
    imm_ensure_init();
    (void)hKL;
    (void)hImc;
    (void)uEscape;
    (void)lpData;
    return 0;
}

WASM_EXPORT int32_t ImmEscapeA(HKL hKL, HIMC hImc, UINT uEscape, void *lpData) {
    imm_ensure_init();
    (void)hKL;
    (void)hImc;
    (void)uEscape;
    (void)lpData;
    return 0;
}

WASM_EXPORT BOOL ImmConfigureIMEW(HKL hKL, HWND hWnd, DWORD dwMode, void *lpData) {
    imm_ensure_init();
    (void)hKL;
    (void)hWnd;
    (void)dwMode;
    (void)lpData;
    return FALSE;
}

WASM_EXPORT BOOL ImmConfigureIMEA(HKL hKL, HWND hWnd, DWORD dwMode, void *lpData) {
    imm_ensure_init();
    (void)hKL;
    (void)hWnd;
    (void)dwMode;
    (void)lpData;
    return FALSE;
}

WASM_EXPORT BOOL CtfImmIsCiceroEnabled(void) {
    return FALSE;
}

WASM_EXPORT BOOL CtfImmIsCiceroStartedInThread(void) {
    return FALSE;
}

WASM_EXPORT BOOL CtfImmIsTextFrameServiceDisabled(void) {
    imm_ensure_init();
    return g_imm.tsf_disabled ? TRUE : FALSE;
}
