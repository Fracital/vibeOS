/*
 * NT 5.1 (Windows XP SP1) DOS APPEND core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/append/append.asm:
 *       INT 2Fh multiplexer equates (append_2f=0B7h, append_inst=0FFh,
 *       are_you_there=0, old_dir_ptr=1, get_app_version=2, tv_vector=3,
 *       dir_ptr=4, get_state=6, set_state=7, DOS_version=10h, true_name=11h).
 *       INT 21h trap codes (FCB_opn=0Fh, file_sz=23h, handle_opn=3Dh,
 *       FCB_sch1=11h, handle_fnd1=4Eh, exec_proc=4Bh, ext_handle_opn=6Ch).
 *       PSP truename one-shot flag (true_name_flag=01h, PDB_Append).
 *       Internal mode_flags equates (lines 340-346):
 *         X_mode=8000h, E_mode=4000h, Path_mode=2000h,
 *         Drive_mode=1000h, Enabled=0001h.
 *         Initial mode_flags = Path_mode + Drive_mode + Enabled.
 *       Directory list storage (app_dirs: leading ';', 128-byte body, NUL).
 *       Support routines: check_for_drive, check_for_path, get_fname,
 *         get_app_dir (skips duplicate ';' per @@16), append_fname,
 *         Scan_For_Equal (skips '=', space, tab), cap_dl (ASCII uppercase),
 *         do_appends (INT 2Fh/B7h dispatcher).
 *   - base/mvdm/dos/v86/cmd/append/appendp.inc:
 *       Parser blocks p_block1 / p_block2, px_block1 / px_block2,
 *       switches /E, /X (optional :ON/:OFF), /? , /PATH (:ON/:OFF required),
 *       and single optional positional dirs_control.
 *   - base/mvdm/dos/v86/cmd/append/appendm.asm:
 *       Message identifiers (bad_append_msg, path_error_msg, parm_error_msg,
 *       path_parm_error_msg, no_append_msg, append_assign_msg, append_tv_msg,
 *       bad_DOS_msg, second_append_msg).
 *
 * State bitmask note:
 *   append.asm lines 340-346 store internal mode_flags as:
 *     X_mode=0x8000, E_mode=0x4000, Path_mode=0x2000,
 *     Drive_mode=0x1000, Enabled=0x0001.
 *   The public WASM state bitmask used by INT 2Fh/B706h/B707h here uses:
 *     ENABLED=0x0001, E_ENV=0x0002, DRIVE=0x2000, PATH=0x4000, X=0x8000.
 *   Conversion helpers append16_state_to_nt51_mode_flags() and
 *   append16_nt51_mode_flags_to_state() translate faithfully between both.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Public INT 2Fh/B706h/B707h state bitmask ---- */

#define APPEND_STATE_ENABLED      0x0001u
#define APPEND_STATE_E_ENV        0x0002u
#define APPEND_STATE_DRIVE        0x2000u
#define APPEND_STATE_PATH         0x4000u
#define APPEND_STATE_X            0x8000u

#define APPEND_STATE_DEFAULT      (APPEND_STATE_ENABLED | APPEND_STATE_DRIVE | APPEND_STATE_PATH)
#define APPEND_STATE_KNOWN_MASK   (APPEND_STATE_ENABLED | APPEND_STATE_E_ENV | \
                                   APPEND_STATE_DRIVE | APPEND_STATE_PATH | APPEND_STATE_X)

/* ---- Real NT 5.1 append.asm internal mode_flags equates (lines 340-346) ---- */

#define NT51_APPEND_ENABLED       0x0001u
#define NT51_APPEND_DRIVE_MODE    0x1000u
#define NT51_APPEND_PATH_MODE     0x2000u
#define NT51_APPEND_E_MODE        0x4000u
#define NT51_APPEND_X_MODE        0x8000u

/* ---- INT 2Fh/B7h multiplexer equates (append.asm lines 183-201) ---- */

#define APPEND_INT2F_FUNC         0xB7u
#define APPEND_INST_FLAG          0xFFu
#define APPEND_VERSION_NOT_NET    0xFFFFu
#define APPEND_DOS_MAJOR          5u
#define APPEND_DOS_MINOR          0u

#define APPEND_FN_ARE_YOU_THERE   0x00u /* B700h: install check */
#define APPEND_FN_OLD_DIR_PTR     0x01u /* B701h: APPEND 1.0 conflict */
#define APPEND_FN_GET_APP_VERSION 0x02u /* B702h: get APPEND version */
#define APPEND_FN_TV_VECTOR       0x03u /* B703h: TopView vector */
#define APPEND_FN_DIR_PTR         0x04u /* B704h: get dir list pointer */
#define APPEND_FN_GET_STATE       0x06u /* B706h: get state word in BX */
#define APPEND_FN_SET_STATE       0x07u /* B707h: set state word from BX */
#define APPEND_FN_DOS_VERSION     0x10u /* B710h: get DOS version + flags */
#define APPEND_FN_TRUE_NAME       0x11u /* B711h: set one-shot truename flag */

/* ---- PSP truename flag (append.asm line 218, PDB_Append) ---- */

#define APPEND_TRUE_NAME_FLAG     0x01u

/* ---- INT 21h trap codes (append.asm lines 205-212) ---- */

#define APPEND_I21_FCB_OPEN       0x0Fu
#define APPEND_I21_FCB_SEARCH1    0x11u
#define APPEND_I21_FILE_SIZE      0x23u
#define APPEND_I21_HANDLE_OPEN    0x3Du
#define APPEND_I21_EXEC_PROC      0x4Bu
#define APPEND_I21_HANDLE_FIND1   0x4Eu
#define APPEND_I21_EXT_OPEN       0x6Cu

/* ---- Buffer and table limits (append.asm line 297: app_dirs db ";", 128 dup(0), 0) ---- */

#define APPEND_MAX_DIRLIST        128u
#define APPEND_APP_DIRS_CAP       (APPEND_MAX_DIRLIST + 2u) /* leading ';' + body + NUL */
#define APPEND_MAX_ENTRIES        32u
#define APPEND_MAX_CANDIDATE      260u
#define APPEND_IO_BUF_CAP         512u
#define APPEND_INVALID            0xFFFFFFFFu

/* ---- Status / error codes ---- */

#define APPEND_OK                 0u
#define APPEND_ERR_NULL           1u
#define APPEND_ERR_BAD_SWITCH     2u
#define APPEND_ERR_BAD_VALUE      3u
#define APPEND_ERR_DUP_SWITCH     4u
#define APPEND_ERR_E_NOT_FIRST    5u
#define APPEND_ERR_TOO_MANY_DIRS  6u
#define APPEND_ERR_LIST_TOO_LONG  7u
#define APPEND_ERR_BAD_INDEX      8u
#define APPEND_ERR_BUF_TOO_SMALL  9u
#define APPEND_ERR_DISABLED       10u
#define APPEND_ERR_DRIVE_CONFLICT 11u
#define APPEND_ERR_PATH_CONFLICT  12u
#define APPEND_ERR_EMPTY_LIST     13u
#define APPEND_ERR_OLD_VERSION    14u

/* ---- INT 2Fh dispatcher return values ---- */

#define APPEND_INT2F_PASS         0u
#define APPEND_INT2F_HANDLED      1u

/* ---- Static state (keep off the 64 KiB wasm32 stack) ---- */

static uint32_t g_state = APPEND_STATE_DEFAULT;
static uint32_t g_pdb_append = 0u;      /* simulated PSP PDB_Append word */
static uint32_t g_initial_pass = 1u;    /* append.asm initial_pass */
static uint32_t g_last_error = APPEND_OK;
static uint32_t g_help_requested = 0u;
static uint32_t g_show_dirs = 0u;
static uint32_t g_has_dirs_arg = 0u;

/* append.asm app_dirs: ';' for empty list, otherwise "DIR1;DIR2\0" */
static uint8_t g_app_dirs[APPEND_APP_DIRS_CAP];
static uint32_t g_app_dirs_len = 1u;    /* ';' */

/* Parsed search directory table (offsets into g_app_dirs) */
static uint32_t g_entry_off[APPEND_MAX_ENTRIES];
static uint32_t g_entry_len[APPEND_MAX_ENTRIES];
static uint32_t g_entry_count = 0u;

/* Scratch buffers for candidate building and JS I/O */
static uint8_t g_candidate_buf[APPEND_MAX_CANDIDATE];
static uint8_t g_parse_dirs_buf[APPEND_APP_DIRS_CAP];
static uint8_t g_io_buf[APPEND_IO_BUF_CAP];
static uint8_t g_io_buf2[APPEND_IO_BUF_CAP];

/* Saved register outputs for INT 2Fh/B7h dispatcher */
static uint32_t g_reg_ax = 0u;
static uint32_t g_reg_bx = 0u;
static uint32_t g_reg_cx = 0u;
static uint32_t g_reg_dx = 0u;
static uint32_t g_reg_di = 0u;

/* ---- Static byte helpers (avoid libc memcpy/memset) ---- */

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

/* append.asm cap_dl: ASCII lowercase to uppercase */
static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t is_space_or_tab(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t') ? 1u : 0u;
}

static uint32_t is_path_sep(uint8_t c) {
    return (c == (uint8_t)'\\' || c == (uint8_t)'/') ? 1u : 0u;
}

static uint32_t match_ci_token(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(s[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static void clear_dir_table_to_empty(void) {
    zero_bytes(g_app_dirs, APPEND_APP_DIRS_CAP);
    g_app_dirs[0] = (uint8_t)';';
    g_app_dirs[1] = 0u;
    g_app_dirs_len = 1u;
    g_entry_count = 0u;
}

/*
 * Index semicolon-separated entries in g_app_dirs.
 * Mirrors get_app_dir in append.asm (skips empty/repeated ';', @@16).
 */
static void rebuild_dir_table(void) {
    uint32_t i = 0u;
    uint32_t start = 0u;
    g_entry_count = 0u;

    while (i < g_app_dirs_len && g_app_dirs[i] != 0u) {
        while (i < g_app_dirs_len && g_app_dirs[i] == (uint8_t)';') {
            i++;
        }
        if (i >= g_app_dirs_len || g_app_dirs[i] == 0u) {
            break;
        }
        start = i;
        while (i < g_app_dirs_len && g_app_dirs[i] != 0u && g_app_dirs[i] != (uint8_t)';') {
            i++;
        }
        if (i > start && g_entry_count < APPEND_MAX_ENTRIES) {
            g_entry_off[g_entry_count] = start;
            g_entry_len[g_entry_count] = i - start;
            g_entry_count++;
        }
    }
}

/*
 * Store a semicolon-separated dir list into g_app_dirs (uppercased,
 * matching $P_CAP_File / cap_dl in appendp.inc and append.asm).
 */
static uint32_t store_dirlist_internal(const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t out_pos = 0u;
    uint32_t any_non_semi = 0u;

    if (len > APPEND_MAX_DIRLIST) {
        g_last_error = APPEND_ERR_LIST_TOO_LONG;
        return APPEND_ERR_LIST_TOO_LONG;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = src[i];
        if (c == 0u) {
            break;
        }
        if (c != (uint8_t)';') {
            any_non_semi = 1u;
        }
        g_app_dirs[out_pos++] = ascii_upper(c);
    }

    if (out_pos == 0u || any_non_semi == 0u) {
        clear_dir_table_to_empty();
        g_last_error = APPEND_OK;
        return APPEND_OK;
    }

    g_app_dirs[out_pos] = 0u;
    g_app_dirs_len = out_pos;
    for (i = out_pos + 1u; i < APPEND_APP_DIRS_CAP; i++) {
        g_app_dirs[i] = 0u;
    }
    rebuild_dir_table();
    g_last_error = APPEND_OK;
    return APPEND_OK;
}

/* ---- Core state & reset exports ---- */

WASM_EXPORT void append16_reset(void) {
    g_state = APPEND_STATE_DEFAULT;
    g_pdb_append = 0u;
    g_initial_pass = 1u;
    g_last_error = APPEND_OK;
    g_help_requested = 0u;
    g_show_dirs = 0u;
    g_has_dirs_arg = 0u;
    clear_dir_table_to_empty();
    zero_bytes(g_candidate_buf, APPEND_MAX_CANDIDATE);
    zero_bytes(g_parse_dirs_buf, APPEND_APP_DIRS_CAP);
    g_reg_ax = 0u;
    g_reg_bx = 0u;
    g_reg_cx = 0u;
    g_reg_dx = 0u;
    g_reg_di = 0u;
}

WASM_EXPORT uint32_t append16_get_state(void) {
    return g_state;
}

WASM_EXPORT uint32_t append16_set_state(uint32_t state) {
    g_state = state & 0xFFFFu;
    return g_state;
}

WASM_EXPORT uint32_t append16_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t append16_get_help_requested(void) {
    return g_help_requested;
}

WASM_EXPORT uint32_t append16_get_show_dirs(void) {
    return g_show_dirs;
}

WASM_EXPORT uint32_t append16_get_has_dirs_arg(void) {
    return g_has_dirs_arg;
}

WASM_EXPORT uint32_t append16_get_initial_pass(void) {
    return g_initial_pass;
}

WASM_EXPORT void append16_set_initial_pass(uint32_t is_first) {
    g_initial_pass = is_first ? 1u : 0u;
}

/* Translate public B706h/B707h bitmask <-> real NT 5.1 append.asm mode_flags */
WASM_EXPORT uint32_t append16_state_to_nt51_mode_flags(uint32_t state) {
    uint32_t out = 0u;
    if (state & APPEND_STATE_ENABLED) out |= NT51_APPEND_ENABLED;
    if (state & APPEND_STATE_E_ENV)   out |= NT51_APPEND_E_MODE;
    if (state & APPEND_STATE_DRIVE)   out |= NT51_APPEND_DRIVE_MODE;
    if (state & APPEND_STATE_PATH)    out |= NT51_APPEND_PATH_MODE;
    if (state & APPEND_STATE_X)       out |= NT51_APPEND_X_MODE;
    return out;
}

WASM_EXPORT uint32_t append16_nt51_mode_flags_to_state(uint32_t mode_flags) {
    uint32_t out = 0u;
    if (mode_flags & NT51_APPEND_ENABLED)    out |= APPEND_STATE_ENABLED;
    if (mode_flags & NT51_APPEND_E_MODE)     out |= APPEND_STATE_E_ENV;
    if (mode_flags & NT51_APPEND_DRIVE_MODE) out |= APPEND_STATE_DRIVE;
    if (mode_flags & NT51_APPEND_PATH_MODE)  out |= APPEND_STATE_PATH;
    if (mode_flags & NT51_APPEND_X_MODE)     out |= APPEND_STATE_X;
    return out;
}

/* ---- Truename one-shot flag helpers (append.asm PDB_Append / B711h) ---- */

WASM_EXPORT uint32_t append16_get_truename_flag(void) {
    return (g_pdb_append & APPEND_TRUE_NAME_FLAG) ? 1u : 0u;
}

WASM_EXPORT uint32_t append16_consume_truename_flag(void) {
    uint32_t was_set = (g_pdb_append & APPEND_TRUE_NAME_FLAG) ? 1u : 0u;
    g_pdb_append &= ~APPEND_TRUE_NAME_FLAG;
    return was_set;
}

/* ---- Static I/O buffer accessors for JS callers ---- */

WASM_EXPORT uint32_t append16_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t append16_get_io_buf2_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf2;
}

WASM_EXPORT uint32_t append16_get_io_buf_cap(void) {
    return APPEND_IO_BUF_CAP;
}

WASM_EXPORT uint32_t append16_get_dirlist_ptr(void) {
    return (uint32_t)(uintptr_t)g_app_dirs;
}

WASM_EXPORT uint32_t append16_get_dirlist_len(void) {
    return g_app_dirs_len;
}

WASM_EXPORT uint32_t append16_get_candidate_ptr(void) {
    return (uint32_t)(uintptr_t)g_candidate_buf;
}

/* ---- INT 21h trap predicate (append.asm resident_routine, lines 409-460) ---- */

WASM_EXPORT uint32_t append16_should_trap_int21(uint8_t ah, uint8_t al, uint8_t is_vol_label) {
    if ((g_state & APPEND_STATE_ENABLED) == 0u) {
        return 0u;
    }
    if (ah == APPEND_I21_FCB_OPEN ||
        ah == APPEND_I21_HANDLE_OPEN ||
        ah == APPEND_I21_EXT_OPEN ||
        ah == APPEND_I21_FILE_SIZE) {
        return 1u;
    }
    if ((g_state & APPEND_STATE_X) == 0u) {
        return 0u;
    }
    /* Bug #121 checks: skip volume-label searches for FCB/handle find-first */
    if (ah == APPEND_I21_FCB_SEARCH1) {
        return is_vol_label ? 0u : 1u;
    }
    if (ah == APPEND_I21_HANDLE_FIND1) {
        return is_vol_label ? 0u : 1u;
    }
    if (ah == APPEND_I21_EXEC_PROC && (al == 0x00u || al == 0x03u)) {
        return 1u;
    }
    return 0u;
}

/* ---- Path/drive/filename helpers (append.asm lines 1344-1420, 1982-2060) ---- */

/* append.asm check_for_drive: second char is ':' */
WASM_EXPORT uint32_t append16_check_for_drive(uint32_t path_ptr, uint32_t path_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)path_ptr;
    if (p == 0 || path_len < 2u) {
        return 0u;
    }
    if (p[0] == 0u) {
        return 0u;
    }
    return (p[1] == (uint8_t)':') ? 1u : 0u;
}

/* append.asm check_for_path: contains '\' or '/' */
WASM_EXPORT uint32_t append16_check_for_path(uint32_t path_ptr, uint32_t path_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)path_ptr;
    uint32_t i;
    if (p == 0) {
        return 0u;
    }
    for (i = 0u; i < path_len; i++) {
        uint8_t c = p[i];
        if (c == 0u) {
            break;
        }
        if (is_path_sep(c)) {
            return 1u;
        }
    }
    return 0u;
}

/* append.asm get_fname: strip basename after last '\', '/', or ':' */
WASM_EXPORT uint32_t append16_extract_fname(
    uint32_t path_ptr,
    uint32_t path_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)path_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t real_len = 0u;
    uint32_t start = 0u;
    uint32_t i;
    uint32_t copy_len;

    if (p == 0 || out == 0 || out_cap == 0u) {
        g_last_error = APPEND_ERR_NULL;
        return APPEND_INVALID;
    }

    while (real_len < path_len && p[real_len] != 0u) {
        real_len++;
    }

    for (i = real_len; i > 0u; i--) {
        uint8_t c = p[i - 1u];
        if (c == (uint8_t)'/' || c == (uint8_t)'\\' || c == (uint8_t)':') {
            start = i;
            break;
        }
    }

    copy_len = real_len - start;
    if (copy_len + 1u > out_cap) {
        g_last_error = APPEND_ERR_BUF_TOO_SMALL;
        return APPEND_INVALID;
    }

    for (i = 0u; i < copy_len; i++) {
        out[i] = p[start + i];
    }
    out[copy_len] = 0u;
    g_last_error = APPEND_OK;
    return copy_len;
}

/* ---- Search path list table exports ---- */

WASM_EXPORT uint32_t append16_set_dirlist(uint32_t ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)ptr;
    if (src == 0) {
        g_last_error = APPEND_ERR_NULL;
        return APPEND_ERR_NULL;
    }
    return store_dirlist_internal(src, len);
}

WASM_EXPORT uint32_t append16_get_dir_count(void) {
    return g_entry_count;
}

WASM_EXPORT uint32_t append16_get_dir_entry(uint32_t index, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t off;
    uint32_t len;

    if (out == 0 || out_cap == 0u) {
        g_last_error = APPEND_ERR_NULL;
        return APPEND_INVALID;
    }
    if (index >= g_entry_count) {
        g_last_error = APPEND_ERR_BAD_INDEX;
        return APPEND_INVALID;
    }

    off = g_entry_off[index];
    len = g_entry_len[index];
    if (len + 1u > out_cap) {
        g_last_error = APPEND_ERR_BUF_TOO_SMALL;
        return APPEND_INVALID;
    }

    copy_bytes(out, g_app_dirs + off, len);
    out[len] = 0u;
    g_last_error = APPEND_OK;
    return len;
}

/*
 * Candidate path builder matching append.asm handle_openx (lines 1032-1120)
 * and append_fname (lines 1920-1980):
 *   - Rejects when APPEND is disabled.
 *   - Rejects drive-prefixed filename when DRIVE mode is off.
 *   - Rejects path-prefixed (or drive-prefixed) filename when PATH mode is off.
 *   - Strips dirname from filename via get_fname logic.
 *   - Joins dir entry[index] + '\' (unless dir already ends with '\' or '/')
 *     + basename into out_ptr (NUL-terminated).
 */
WASM_EXPORT uint32_t append16_build_candidate(
    uint32_t index,
    uint32_t filename_ptr,
    uint32_t filename_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    const uint8_t *fname = (const uint8_t *)(uintptr_t)filename_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t real_len = 0u;
    uint32_t has_drive;
    uint32_t has_path;
    uint32_t base_start = 0u;
    uint32_t base_len;
    uint32_t dir_off;
    uint32_t dir_len;
    uint32_t need_sep;
    uint32_t total_len;
    uint32_t pos = 0u;
    uint32_t i;

    if (fname == 0 || out == 0 || out_cap == 0u) {
        g_last_error = APPEND_ERR_NULL;
        return APPEND_INVALID;
    }
    if ((g_state & APPEND_STATE_ENABLED) == 0u) {
        g_last_error = APPEND_ERR_DISABLED;
        return APPEND_INVALID;
    }

    while (real_len < filename_len && fname[real_len] != 0u) {
        real_len++;
    }

    has_drive = append16_check_for_drive(filename_ptr, real_len);
    has_path = append16_check_for_path(filename_ptr, real_len);

    /* append.asm lines 1032-1068 */
    if ((g_state & APPEND_STATE_DRIVE) == 0u && has_drive) {
        g_last_error = APPEND_ERR_DRIVE_CONFLICT;
        return APPEND_INVALID;
    }
    if ((g_state & APPEND_STATE_PATH) == 0u) {
        if (has_path) {
            g_last_error = APPEND_ERR_PATH_CONFLICT;
            return APPEND_INVALID;
        }
        if (has_drive) {
            g_last_error = APPEND_ERR_DRIVE_CONFLICT;
            return APPEND_INVALID;
        }
    }

    if (g_entry_count == 0u) {
        g_last_error = APPEND_ERR_EMPTY_LIST;
        return APPEND_INVALID;
    }
    if (index >= g_entry_count) {
        g_last_error = APPEND_ERR_BAD_INDEX;
        return APPEND_INVALID;
    }

    for (i = real_len; i > 0u; i--) {
        uint8_t c = fname[i - 1u];
        if (c == (uint8_t)'/' || c == (uint8_t)'\\' || c == (uint8_t)':') {
            base_start = i;
            break;
        }
    }
    base_len = real_len - base_start;

    dir_off = g_entry_off[index];
    dir_len = g_entry_len[index];
    need_sep = (dir_len > 0u && is_path_sep(g_app_dirs[dir_off + dir_len - 1u])) ? 0u : 1u;

    total_len = dir_len + need_sep + base_len;
    if (total_len + 1u > out_cap || total_len + 1u > APPEND_MAX_CANDIDATE) {
        g_last_error = APPEND_ERR_BUF_TOO_SMALL;
        return APPEND_INVALID;
    }

    for (i = 0u; i < dir_len; i++) {
        g_candidate_buf[pos++] = g_app_dirs[dir_off + i];
    }
    if (need_sep) {
        g_candidate_buf[pos++] = (uint8_t)'\\';
    }
    for (i = 0u; i < base_len; i++) {
        g_candidate_buf[pos++] = fname[base_start + i];
    }
    g_candidate_buf[pos] = 0u;

    copy_bytes(out, g_candidate_buf, pos + 1u);
    g_last_error = APPEND_OK;
    return pos;
}

/* ---- Switch & command-line parser (appendp.inc + append.asm process_argsx) ---- */

/*
 * Parse and validate an APPEND command line.
 * Supports:
 *   - Leading '=', space, tab (Scan_For_Equal in append.asm).
 *   - /E (first pass only; sets E_ENV; duplicate rejected).
 *   - /X, /X:ON, /X:OFF (sets/clears X; duplicate rejected).
 *   - /PATH:ON, /PATH:OFF (sets/clears PATH; bare /PATH rejected; duplicate rejected).
 *   - /? (sets help_requested).
 *   - Single optional semicolon-separated dir list (or ';' to clear).
 *
 * Returns APPEND_OK (0) on success and commits state/dirlist atomically,
 * or APPEND_ERR_* on invalid input without mutating existing state.
 */
WASM_EXPORT uint32_t append16_parse_cmdline(uint32_t cmd_ptr, uint32_t cmd_len) {
    const uint8_t *cmd = (const uint8_t *)(uintptr_t)cmd_ptr;
    uint32_t i = 0u;
    uint32_t real_len = 0u;
    uint32_t new_state = g_state;
    uint32_t seen_e = 0u;
    uint32_t seen_x = 0u;
    uint32_t seen_path = 0u;
    uint32_t seen_dirs = 0u;
    uint32_t seen_any = 0u;
    uint32_t seen_help = 0u;
    uint32_t dirs_len = 0u;

    if (cmd == 0) {
        g_last_error = APPEND_ERR_NULL;
        return APPEND_ERR_NULL;
    }

    while (real_len < cmd_len && cmd[real_len] != 0u && cmd[real_len] != (uint8_t)'\r' && cmd[real_len] != (uint8_t)'\n') {
        real_len++;
    }

    /* Scan_For_Equal: skip leading '=', space, tab */
    while (i < real_len && (is_space_or_tab(cmd[i]) || cmd[i] == (uint8_t)'=')) {
        i++;
    }

    while (i < real_len) {
        uint32_t tok_start;
        uint32_t tok_len;

        while (i < real_len && is_space_or_tab(cmd[i])) {
            i++;
        }
        if (i >= real_len) {
            break;
        }

        tok_start = i;
        while (i < real_len && !is_space_or_tab(cmd[i])) {
            i++;
        }
        tok_len = i - tok_start;
        seen_any = 1u;

        if (cmd[tok_start] == (uint8_t)'/') {
            const uint8_t *sw = cmd + tok_start;
            uint32_t colon = APPEND_INVALID;
            uint32_t k;

            for (k = 1u; k < tok_len; k++) {
                if (sw[k] == (uint8_t)':') {
                    colon = k;
                    break;
                }
            }

            if (colon == APPEND_INVALID) {
                /* Switches without :value */
                if (match_ci_token(sw, tok_len, "/E")) {
                    if (g_initial_pass == 0u) {
                        g_last_error = APPEND_ERR_E_NOT_FIRST;
                        return APPEND_ERR_E_NOT_FIRST;
                    }
                    if (seen_e) {
                        g_last_error = APPEND_ERR_DUP_SWITCH;
                        return APPEND_ERR_DUP_SWITCH;
                    }
                    seen_e = 1u;
                    new_state |= APPEND_STATE_E_ENV;
                } else if (match_ci_token(sw, tok_len, "/X")) {
                    if (seen_x) {
                        g_last_error = APPEND_ERR_DUP_SWITCH;
                        return APPEND_ERR_DUP_SWITCH;
                    }
                    seen_x = 1u;
                    new_state |= APPEND_STATE_X;
                } else if (match_ci_token(sw, tok_len, "/?")) {
                    seen_help = 1u;
                } else if (match_ci_token(sw, tok_len, "/PATH")) {
                    /* appendp.inc path_switch lacks $P_Optional */
                    g_last_error = APPEND_ERR_BAD_VALUE;
                    return APPEND_ERR_BAD_VALUE;
                } else {
                    g_last_error = APPEND_ERR_BAD_SWITCH;
                    return APPEND_ERR_BAD_SWITCH;
                }
            } else {
                const uint8_t *val = sw + colon + 1u;
                uint32_t val_len = tok_len - colon - 1u;
                uint32_t is_on = match_ci_token(val, val_len, "ON");
                uint32_t is_off = match_ci_token(val, val_len, "OFF");

                if (match_ci_token(sw, colon, "/X")) {
                    if (seen_x) {
                        g_last_error = APPEND_ERR_DUP_SWITCH;
                        return APPEND_ERR_DUP_SWITCH;
                    }
                    if (!is_on && !is_off) {
                        g_last_error = APPEND_ERR_BAD_VALUE;
                        return APPEND_ERR_BAD_VALUE;
                    }
                    seen_x = 1u;
                    if (is_on) {
                        new_state |= APPEND_STATE_X;
                    } else {
                        new_state &= ~APPEND_STATE_X;
                    }
                } else if (match_ci_token(sw, colon, "/PATH")) {
                    if (seen_path) {
                        g_last_error = APPEND_ERR_DUP_SWITCH;
                        return APPEND_ERR_DUP_SWITCH;
                    }
                    if (!is_on && !is_off) {
                        g_last_error = APPEND_ERR_BAD_VALUE;
                        return APPEND_ERR_BAD_VALUE;
                    }
                    seen_path = 1u;
                    if (is_on) {
                        new_state |= APPEND_STATE_PATH;
                    } else {
                        new_state &= ~APPEND_STATE_PATH;
                    }
                } else {
                    g_last_error = APPEND_ERR_BAD_SWITCH;
                    return APPEND_ERR_BAD_SWITCH;
                }
            }
        } else {
            /* Positional operand: semicolon-separated directory list */
            if (seen_dirs) {
                g_last_error = APPEND_ERR_TOO_MANY_DIRS;
                return APPEND_ERR_TOO_MANY_DIRS;
            }
            if (tok_len > APPEND_MAX_DIRLIST) {
                g_last_error = APPEND_ERR_LIST_TOO_LONG;
                return APPEND_ERR_LIST_TOO_LONG;
            }
            seen_dirs = 1u;
            dirs_len = tok_len;
            copy_bytes(g_parse_dirs_buf, cmd + tok_start, tok_len);
            g_parse_dirs_buf[tok_len] = 0u;
        }
    }

    g_help_requested = seen_help;
    g_has_dirs_arg = seen_dirs;
    g_show_dirs = (seen_any == 0u && g_initial_pass == 0u) ? 1u : 0u;

    if (seen_help) {
        g_last_error = APPEND_OK;
        return APPEND_OK;
    }

    g_state = new_state;
    if (seen_dirs) {
        uint32_t rc = store_dirlist_internal(g_parse_dirs_buf, dirs_len);
        if (rc != APPEND_OK) {
            return rc;
        }
    }
    if (g_initial_pass) {
        g_initial_pass = 0u;
    }
    g_last_error = APPEND_OK;
    return APPEND_OK;
}

/* ---- INT 2Fh/B7h multiplexer dispatcher (append.asm do_appends, lines 1639-1778) ---- */

WASM_EXPORT uint32_t append16_int2f_dispatch(uint32_t ax, uint32_t bx) {
    uint32_t ah = (ax >> 8) & 0xFFu;
    uint32_t al = ax & 0xFFu;

    g_reg_ax = ax & 0xFFFFu;
    g_reg_bx = bx & 0xFFFFu;
    g_reg_cx = 0u;
    g_reg_dx = 0u;
    g_reg_di = 0u;

    if (ah != APPEND_INT2F_FUNC) {
        return APPEND_INT2F_PASS;
    }

    switch (al) {
    case APPEND_FN_ARE_YOU_THERE: /* B700h */
        g_reg_ax = (ax & 0xFF00u) | APPEND_INST_FLAG;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_OLD_DIR_PTR: /* B701h */
        g_last_error = APPEND_ERR_OLD_VERSION;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_GET_APP_VERSION: /* B702h */
        g_reg_ax = APPEND_VERSION_NOT_NET;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_DIR_PTR: /* B704h */
        g_reg_di = (uint32_t)(uintptr_t)g_app_dirs;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_GET_STATE: /* B706h */
        g_reg_bx = g_state & 0xFFFFu;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_SET_STATE: /* B707h */
        g_state = bx & 0xFFFFu;
        g_reg_bx = g_state;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_DOS_VERSION: /* B710h */
        g_reg_ax = g_state & 0xFFFFu;
        g_reg_bx = 0u;
        g_reg_cx = 0u;
        g_reg_dx = (APPEND_DOS_MINOR << 8) | APPEND_DOS_MAJOR;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    case APPEND_FN_TRUE_NAME: /* B711h */
        g_pdb_append |= APPEND_TRUE_NAME_FLAG;
        g_last_error = APPEND_OK;
        return APPEND_INT2F_HANDLED;

    default:
        return APPEND_INT2F_PASS;
    }
}

WASM_EXPORT uint32_t append16_reg_ax(void) {
    return g_reg_ax;
}

WASM_EXPORT uint32_t append16_reg_bx(void) {
    return g_reg_bx;
}

WASM_EXPORT uint32_t append16_reg_cx(void) {
    return g_reg_cx;
}

WASM_EXPORT uint32_t append16_reg_dx(void) {
    return g_reg_dx;
}

WASM_EXPORT uint32_t append16_reg_di(void) {
    return g_reg_di;
}
