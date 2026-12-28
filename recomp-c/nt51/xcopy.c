/*
 * Standalone freestanding C -> WASM port of the NT 5.1 xcopy.exe
 * extended-copy parser, consistency validator, exclusion-list matcher,
 * date/attribute copy filter, and exit-code/stats engine.
 *
 * Source references (Microsoft Windows XP SP1):
 *   base/fs/utils/xcopy/xcopy.hxx
 *   base/fs/utils/xcopy/argument.cxx
 *   base/fs/utils/xcopy/xcopy.cxx
 *   base/fs/utils/xcopy/support.cxx
 *   base/fs/utils/ulib/inc/system.hxx
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Exit codes from base/fs/utils/ulib/inc/system.hxx */
#define XCOPY_EXIT_NORMAL          0u
#define XCOPY_EXIT_NO_FILES        1u
#define XCOPY_EXIT_TERMINATED      2u
#define XCOPY_EXIT_MISC_ERROR      4u
#define XCOPY_EXIT_READWRITE_ERROR 5u

/* Constants from base/fs/utils/xcopy/xcopy.cxx and argument.cxx */
#define XCOPY_CTRL_C       3u
#define XCOPY_MAX_ATTEMPTS 3u

/* Switch flag bits corresponding to XCOPY member booleans in xcopy.hxx */
#define XCOPY_FLAG_ARCHIVE     (1u << 0)   /* /A  _ArchiveSwitch       */
#define XCOPY_FLAG_MODIFY      (1u << 1)   /* /M  _ModifySwitch        */
#define XCOPY_FLAG_DATE        (1u << 2)   /* /D: _Date != NULL        */
#define XCOPY_FLAG_IF_OLD      (1u << 3)   /* /D  _CopyIfOldSwitch     */
#define XCOPY_FLAG_PROMPT      (1u << 4)   /* /P  _PromptSwitch        */
#define XCOPY_FLAG_SUBDIR      (1u << 5)   /* /S  _SubdirSwitch        */
#define XCOPY_FLAG_EMPTY       (1u << 6)   /* /E  _EmptySwitch         */
#define XCOPY_FLAG_VERIFY      (1u << 7)   /* /V  _VerifySwitch        */
#define XCOPY_FLAG_WAIT        (1u << 8)   /* /W  _WaitSwitch          */
#define XCOPY_FLAG_CONTINUE    (1u << 9)   /* /C  _ContinueSwitch      */
#define XCOPY_FLAG_INTELLIGENT (1u << 10)  /* /I  _IntelligentSwitch   */
#define XCOPY_FLAG_SILENT      (1u << 11)  /* /Q  _SilentSwitch        */
#define XCOPY_FLAG_VERBOSE     (1u << 12)  /* /F  _VerboseSwitch       */
#define XCOPY_FLAG_NO_COPY     (1u << 13)  /* /L  _DontCopySwitch      */
#define XCOPY_FLAG_DECRYPT     (1u << 14)  /* /G  _DecryptSwitch       */
#define XCOPY_FLAG_HIDDEN      (1u << 15)  /* /H  _HiddenSwitch        */
#define XCOPY_FLAG_READONLY    (1u << 16)  /* /R  _ReadOnlySwitch      */
#define XCOPY_FLAG_STRUCTURE   (1u << 17)  /* /T  _StructureOnlySwitch */
#define XCOPY_FLAG_UPDATE      (1u << 18)  /* /U  _UpdateSwitch        */
#define XCOPY_FLAG_COPY_ATTR   (1u << 19)  /* /K  _CopyAttrSwitch      */
#define XCOPY_FLAG_USE_SHORT   (1u << 20)  /* /N  _UseShortSwitch      */
#define XCOPY_FLAG_OWNER       (1u << 21)  /* /O  _OwnerSwitch         */
#define XCOPY_FLAG_AUDIT       (1u << 22)  /* /X  _AuditSwitch         */
#define XCOPY_FLAG_OVERWRITE   (1u << 23)  /* /Y  _OverWriteSwitch     */
#define XCOPY_FLAG_RESTARTABLE (1u << 24)  /* /Z  _RestartableSwitch   */
#define XCOPY_FLAG_HELP        (1u << 25)  /* /?  HelpSwitch           */
#define XCOPY_FLAG_EXCLUDE     (1u << 26)  /* /EXCLUDE: list present   */

/* Copy flags derived in XCOPY::Copier (xcopy.cxx) */
#define XCOPY_COPY_OVERWRITE_RO    (1u << 0)  /* FSN_FILE_COPY_OVERWRITE_READ_ONLY         */
#define XCOPY_COPY_RESET_RO        (1u << 1)  /* FSN_FILE_COPY_RESET_READ_ONLY             */
#define XCOPY_COPY_RESTARTABLE     (1u << 2)  /* FSN_FILE_COPY_RESTARTABLE                 */
#define XCOPY_COPY_OWNER           (1u << 3)  /* FSN_FILE_COPY_COPY_OWNER                  */
#define XCOPY_COPY_ACL             (1u << 4)  /* FSN_FILE_COPY_COPY_ACL                    */
#define XCOPY_COPY_ALLOW_DECRYPTED (1u << 5)  /* FSN_FILE_COPY_ALLOW_DECRYPTED_DESTINATION */

/* Standard Win32 file attributes used by xcopy filters */
#define XCOPY_ATTR_READONLY  0x00000001u
#define XCOPY_ATTR_HIDDEN    0x00000002u
#define XCOPY_ATTR_SYSTEM    0x00000004u
#define XCOPY_ATTR_DIRECTORY 0x00000010u
#define XCOPY_ATTR_ARCHIVE   0x00000020u
#define XCOPY_ATTR_ENCRYPTED 0x00004000u

/* Parse and validation error codes */
#define XCOPY_ERR_NONE             0u
#define XCOPY_ERR_INVALID_SWITCH   1u
#define XCOPY_ERR_INVALID_PARAM    2u
#define XCOPY_ERR_NUM_PARAMS       3u
#define XCOPY_ERR_Z_X_CONFLICT     4u
#define XCOPY_ERR_BAD_DATE         5u
#define XCOPY_ERR_EXCLUDE_OVERFLOW 6u
#define XCOPY_ERR_PATH_TOO_LONG    7u
#define XCOPY_ERR_CYCLE            8u
#define XCOPY_ERR_SELF_COPY        9u

/* Filter decision codes returned by xcopy_filter_file */
#define XCOPY_FILTER_COPY              0u
#define XCOPY_FILTER_SKIP_EXCLUDED     1u
#define XCOPY_FILTER_SKIP_HIDDEN       2u
#define XCOPY_FILTER_SKIP_ARCHIVE      3u
#define XCOPY_FILTER_SKIP_DATE         4u
#define XCOPY_FILTER_SKIP_NOT_EXISTING 5u
#define XCOPY_FILTER_SKIP_NOT_OLDER    6u
#define XCOPY_FILTER_SKIP_STRUCTURE    7u

/* Static buffer capacities (keep wasm stack small; no malloc/libc) */
#define XCOPY_MAX_PATH         512u
#define XCOPY_MAX_EXCLUDE_BUF  8192u
#define XCOPY_MAX_EXCLUDE_ENTS 64u
#define XCOPY_IO_BUF_CAP       4096u
#define XCOPY_COPYCMD_CAP      32u

static uint8_t  s_io_buf[XCOPY_IO_BUF_CAP];
static uint8_t  s_src_path[XCOPY_MAX_PATH];
static uint32_t s_src_len;
static uint8_t  s_dst_path[XCOPY_MAX_PATH];
static uint32_t s_dst_len;
static uint8_t  s_tmp_path[XCOPY_MAX_PATH];
static uint8_t  s_exclude_buf[XCOPY_MAX_EXCLUDE_BUF];
static uint32_t s_exclude_used;
static uint32_t s_exclude_off[XCOPY_MAX_EXCLUDE_ENTS];
static uint32_t s_exclude_len[XCOPY_MAX_EXCLUDE_ENTS];
static uint32_t s_exclude_count;
static uint8_t  s_copycmd[XCOPY_COPYCMD_CAP];
static uint32_t s_copycmd_len;
static uint8_t  s_exclude_spec[XCOPY_MAX_PATH];
static uint32_t s_exclude_spec_len;

static uint32_t s_flags;
static uint32_t s_date_key;
static uint32_t s_date_set;
static uint32_t s_last_error;
static uint32_t s_last_exit;
static uint32_t s_has_source;
static uint32_t s_has_dest;

static uint32_t s_files_copied;
static uint32_t s_files_skipped;
static uint32_t s_dirs_created;
static uint32_t s_bytes_lo;
static uint32_t s_bytes_hi;
static uint32_t s_verify_failures;
static uint32_t s_errors;

/* Freestanding byte helpers (avoid emitting memcpy/memset imports) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_sep(uint8_t c) {
    return (c == (uint8_t)'\\' || c == (uint8_t)'/') ? 1u : 0u;
}

static uint32_t is_dos_switch_char(uint8_t c) {
    /* SWITCH_CHARACTERS in argument.cxx: "dDaAeEmMpPsSvVwW?" */
    uint8_t u = ascii_upper(c);
    return (u == (uint8_t)'D' || u == (uint8_t)'A' || u == (uint8_t)'E' ||
            u == (uint8_t)'M' || u == (uint8_t)'P' || u == (uint8_t)'S' ||
            u == (uint8_t)'V' || u == (uint8_t)'W' || u == (uint8_t)'?') ? 1u : 0u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t a_len,
                          const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0; i < a_len; i++) {
        if (ascii_upper(a[i]) != ascii_upper(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t trim_trailing_slashes(const uint8_t *p, uint32_t len) {
    while (len > 0u && is_sep(p[len - 1u])) {
        /* Preserve drive root like "C:\" */
        if (len == 3u && p[1] == (uint8_t)':') {
            break;
        }
        len--;
    }
    return len;
}

static uint32_t is_leap_year(uint32_t y) {
    if ((y % 400u) == 0u) {
        return 1u;
    }
    if ((y % 100u) == 0u) {
        return 0u;
    }
    return ((y % 4u) == 0u) ? 1u : 0u;
}

static uint32_t days_in_month(uint32_t y, uint32_t m) {
    switch (m) {
        case 1u: case 3u: case 5u: case 7u:
        case 8u: case 10u: case 12u:
            return 31u;
        case 4u: case 6u: case 9u: case 11u:
            return 30u;
        case 2u:
            return is_leap_year(y) ? 29u : 28u;
        default:
            return 0u;
    }
}

/*
 * Parse /D: date string into packed YYYYMMDD key.
 * Accepts m-d-y, m/d/y, or y-m-d (2-digit year pivots at 80 like DOS/NT).
 */
static uint32_t parse_date_spec(const uint8_t *s, uint32_t len, uint32_t *out_key) {
    uint32_t parts[3];
    uint32_t lens[3];
    uint32_t p = 0u;
    uint32_t i = 0u;
    uint32_t y, m, d;

    parts[0] = 0u; parts[1] = 0u; parts[2] = 0u;
    lens[0] = 0u;  lens[1] = 0u;  lens[2] = 0u;

    while (i < len) {
        uint8_t c = s[i];
        if (is_digit(c)) {
            if (p >= 3u || lens[p] >= 4u) {
                return 0u;
            }
            parts[p] = parts[p] * 10u + (uint32_t)(c - (uint8_t)'0');
            lens[p]++;
        } else if (c == (uint8_t)'-' || c == (uint8_t)'/') {
            if (lens[p] == 0u || p >= 2u) {
                return 0u;
            }
            p++;
        } else {
            return 0u;
        }
        i++;
    }

    if (p != 2u || lens[0] == 0u || lens[1] == 0u || lens[2] == 0u) {
        return 0u;
    }

    if (lens[0] == 4u) {
        y = parts[0];
        m = parts[1];
        d = parts[2];
    } else {
        m = parts[0];
        d = parts[1];
        y = parts[2];
        if (lens[2] <= 2u) {
            y = (y >= 80u) ? (1900u + y) : (2000u + y);
        }
    }

    if (y < 1980u || y > 2099u || m < 1u || m > 12u) {
        return 0u;
    }
    if (d < 1u || d > days_in_month(y, m)) {
        return 0u;
    }

    *out_key = y * 10000u + m * 100u + d;
    return 1u;
}

static uint32_t copycmd_default_overwrite(void) {
    /* QueryOverWriteSwitch in argument.cxx checks getenv("COPYCMD") == "/Y" */
    if (s_copycmd_len == 2u &&
        s_copycmd[0] == (uint8_t)'/' &&
        ascii_upper(s_copycmd[1]) == (uint8_t)'Y') {
        return 1u;
    }
    return 0u;
}

static uint32_t set_path_slot(uint8_t *dst, uint32_t *dst_len,
                              const uint8_t *src, uint32_t len) {
    if (len >= XCOPY_MAX_PATH) {
        s_last_error = XCOPY_ERR_PATH_TOO_LONG;
        s_last_exit = XCOPY_EXIT_MISC_ERROR;
        return 0u;
    }
    copy_bytes(dst, src, len);
    dst[len] = 0u;
    *dst_len = len;
    return 1u;
}

/*
 * Apply single-character switch from /<ch> or glommed switches.
 * Matches PutMultipleSwitch("/?ABMDPSEVWCIFHRQLKTUNZOXY") in argument.cxx.
 */
static uint32_t apply_switch_char(uint8_t ch, int32_t pos,
                                  int32_t *y_pos, int32_t *ny_pos) {
    uint8_t u = ascii_upper(ch);
    switch (u) {
        case (uint8_t)'A': s_flags |= XCOPY_FLAG_ARCHIVE;     return 1u;
        case (uint8_t)'M': s_flags |= XCOPY_FLAG_MODIFY;      return 1u;
        case (uint8_t)'D': s_flags |= XCOPY_FLAG_IF_OLD;      return 1u;
        case (uint8_t)'P': s_flags |= XCOPY_FLAG_PROMPT;      return 1u;
        case (uint8_t)'S': s_flags |= XCOPY_FLAG_SUBDIR;      return 1u;
        case (uint8_t)'E': s_flags |= XCOPY_FLAG_EMPTY;       return 1u;
        case (uint8_t)'V': s_flags |= XCOPY_FLAG_VERIFY;      return 1u;
        case (uint8_t)'W': s_flags |= XCOPY_FLAG_WAIT;        return 1u;
        case (uint8_t)'C': s_flags |= XCOPY_FLAG_CONTINUE;    return 1u;
        case (uint8_t)'I': s_flags |= XCOPY_FLAG_INTELLIGENT; return 1u;
        case (uint8_t)'Q': s_flags |= XCOPY_FLAG_SILENT;      return 1u;
        case (uint8_t)'F': s_flags |= XCOPY_FLAG_VERBOSE;     return 1u;
        case (uint8_t)'L': s_flags |= XCOPY_FLAG_NO_COPY;     return 1u;
        case (uint8_t)'G': s_flags |= XCOPY_FLAG_DECRYPT;     return 1u;
        case (uint8_t)'H': s_flags |= XCOPY_FLAG_HIDDEN;      return 1u;
        case (uint8_t)'R': s_flags |= XCOPY_FLAG_READONLY;    return 1u;
        case (uint8_t)'T': s_flags |= XCOPY_FLAG_STRUCTURE;   return 1u;
        case (uint8_t)'U': s_flags |= XCOPY_FLAG_UPDATE;      return 1u;
        case (uint8_t)'K': s_flags |= XCOPY_FLAG_COPY_ATTR;   return 1u;
        case (uint8_t)'N': s_flags |= XCOPY_FLAG_USE_SHORT;   return 1u;
        case (uint8_t)'O': s_flags |= XCOPY_FLAG_OWNER;       return 1u;
        case (uint8_t)'X': s_flags |= XCOPY_FLAG_AUDIT;       return 1u;
        case (uint8_t)'Z': s_flags |= XCOPY_FLAG_RESTARTABLE; return 1u;
        case (uint8_t)'?': s_flags |= XCOPY_FLAG_HELP;        return 1u;
        case (uint8_t)'Y':
            *y_pos = pos;
            return 1u;
        case (uint8_t)'B':
            /* Accepted by PutMultipleSwitch in argument.cxx; no-op in NT 5.1 */
            return 1u;
        default:
            (void)ny_pos;
            return 0u;
    }
}

static uint32_t starts_with_exclude_ci(const uint8_t *tok, uint32_t len) {
    static const uint8_t k_excl[8] = { 'E','X','C','L','U','D','E',':' };
    uint32_t i;
    if (len < 8u) {
        return 0u;
    }
    for (i = 0u; i < 8u; i++) {
        if (ascii_upper(tok[i]) != k_excl[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t parse_switch_token(const uint8_t *tok, uint32_t len,
                                   int32_t pos, int32_t *y_pos, int32_t *ny_pos) {
    uint32_t i;

    if (len == 0u) {
        s_last_error = XCOPY_ERR_INVALID_SWITCH;
        s_last_exit = XCOPY_EXIT_MISC_ERROR;
        return 0u;
    }

    /* /-Y explicit disable overwrite */
    if (len == 2u && tok[0] == (uint8_t)'-' && ascii_upper(tok[1]) == (uint8_t)'Y') {
        *ny_pos = pos;
        return 1u;
    }

    /* /EXCLUDE:file1+file2... */
    if (starts_with_exclude_ci(tok, len)) {
        if (len == 8u) {
            s_last_error = XCOPY_ERR_INVALID_SWITCH;
            s_last_exit = XCOPY_EXIT_MISC_ERROR;
            return 0u;
        }
        if (!set_path_slot(s_exclude_spec, &s_exclude_spec_len, tok + 8u, len - 8u)) {
            return 0u;
        }
        s_flags |= XCOPY_FLAG_EXCLUDE;
        return 1u;
    }

    /* /D:m-d-y */
    if (len >= 2u && ascii_upper(tok[0]) == (uint8_t)'D' && tok[1] == (uint8_t)':') {
        uint32_t key = 0u;
        if (len == 2u) {
            s_last_error = XCOPY_ERR_INVALID_SWITCH;
            s_last_exit = XCOPY_EXIT_MISC_ERROR;
            return 0u;
        }
        if (!parse_date_spec(tok + 2u, len - 2u, &key)) {
            s_last_error = XCOPY_ERR_BAD_DATE;
            s_last_exit = XCOPY_EXIT_MISC_ERROR;
            return 0u;
        }
        s_date_key = key;
        s_date_set = 1u;
        s_flags |= XCOPY_FLAG_DATE;
        return 1u;
    }

    /* Single or glommed switches (SetAllowSwitchGlomming(TRUE) in argument.cxx) */
    for (i = 0u; i < len; i++) {
        uint8_t ch = tok[i];
        if (!apply_switch_char(ch, pos + (int32_t)i, y_pos, ny_pos)) {
            s_last_error = is_dos_switch_char(ch)
                ? XCOPY_ERR_INVALID_PARAM
                : XCOPY_ERR_INVALID_SWITCH;
            s_last_exit = XCOPY_EXIT_MISC_ERROR;
            return 0u;
        }
    }
    return 1u;
}

/* --- Exported API --- */

WASM_EXPORT uint32_t xcopy_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)s_io_buf;
}

WASM_EXPORT uint32_t xcopy_io_buf_cap(void) {
    return XCOPY_IO_BUF_CAP;
}

WASM_EXPORT void xcopy_exclude_clear(void) {
    s_exclude_used = 0u;
    s_exclude_count = 0u;
}

WASM_EXPORT void xcopy_reset(void) {
    zero_bytes(s_src_path, XCOPY_MAX_PATH);
    zero_bytes(s_dst_path, XCOPY_MAX_PATH);
    zero_bytes(s_exclude_spec, XCOPY_MAX_PATH);
    s_src_len = 0u;
    s_dst_len = 0u;
    s_exclude_spec_len = 0u;
    s_flags = 0u;
    s_date_key = 0u;
    s_date_set = 0u;
    s_last_error = XCOPY_ERR_NONE;
    s_last_exit = XCOPY_EXIT_NORMAL;
    s_has_source = 0u;
    s_has_dest = 0u;
    s_files_copied = 0u;
    s_files_skipped = 0u;
    s_dirs_created = 0u;
    s_bytes_lo = 0u;
    s_bytes_hi = 0u;
    s_verify_failures = 0u;
    s_errors = 0u;
    xcopy_exclude_clear();
}

WASM_EXPORT void xcopy_set_copycmd(const uint8_t *buf, uint32_t len) {
    uint32_t n = len;
    if (n >= XCOPY_COPYCMD_CAP) {
        n = XCOPY_COPYCMD_CAP - 1u;
    }
    copy_bytes(s_copycmd, buf, n);
    s_copycmd[n] = 0u;
    s_copycmd_len = n;
}

/*
 * Parse an xcopy command line (arguments after "xcopy").
 * Mirrors GetArgumentsCmd + CheckArgumentConsistency in argument.cxx.
 * Returns XCOPY_EXIT_NORMAL (0) on valid parse, or XCOPY_EXIT_MISC_ERROR (4).
 */
WASM_EXPORT uint32_t xcopy_parse_cmdline(const uint8_t *cmd, uint32_t len) {
    uint32_t i = 0u;
    uint32_t path_count = 0u;
    int32_t  y_pos = -1;
    int32_t  ny_pos = -1;
    int32_t  arg_pos = 0;

    xcopy_reset();

    while (i < len) {
        uint8_t tok[XCOPY_MAX_PATH];
        uint32_t tok_len = 0u;
        uint32_t in_quote = 0u;

        while (i < len && is_space(cmd[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }

        if (cmd[i] == (uint8_t)'/') {
            i++;
            while (i < len && !is_space(cmd[i])) {
                if (cmd[i] == (uint8_t)'/' && tok_len > 0u) {
                    /* Support SetNoSpcBetweenDstAndSwitch / adjacent switches */
                    if (tok_len >= 8u && starts_with_exclude_ci(tok, tok_len)) {
                        break;
                    }
                    if (tok_len >= 2u && ascii_upper(tok[0]) == (uint8_t)'D' &&
                        tok[1] == (uint8_t)':') {
                        /* Allow slash-separated date like /D:12/28/2026 */
                        if (i + 1u < len && is_digit(cmd[i + 1u])) {
                            if (tok_len + 1u >= XCOPY_MAX_PATH) {
                                s_last_error = XCOPY_ERR_PATH_TOO_LONG;
                                s_last_exit = XCOPY_EXIT_MISC_ERROR;
                                return s_last_exit;
                            }
                            tok[tok_len++] = cmd[i++];
                            continue;
                        }
                    }
                    break;
                }
                if (tok_len + 1u >= XCOPY_MAX_PATH) {
                    s_last_error = XCOPY_ERR_PATH_TOO_LONG;
                    s_last_exit = XCOPY_EXIT_MISC_ERROR;
                    return s_last_exit;
                }
                tok[tok_len++] = cmd[i++];
            }
            if (!parse_switch_token(tok, tok_len, arg_pos, &y_pos, &ny_pos)) {
                return s_last_exit;
            }
            arg_pos += (int32_t)(tok_len + 1u);
        } else {
            if (cmd[i] == (uint8_t)'"') {
                in_quote = 1u;
                i++;
            }
            while (i < len) {
                uint8_t c = cmd[i];
                if (in_quote) {
                    if (c == (uint8_t)'"') {
                        i++;
                        break;
                    }
                } else {
                    if (is_space(c) || c == (uint8_t)'/') {
                        break;
                    }
                }
                if (tok_len + 1u >= XCOPY_MAX_PATH) {
                    s_last_error = XCOPY_ERR_PATH_TOO_LONG;
                    s_last_exit = XCOPY_EXIT_MISC_ERROR;
                    return s_last_exit;
                }
                tok[tok_len++] = c;
                i++;
            }
            if (path_count == 0u) {
                if (!set_path_slot(s_src_path, &s_src_len, tok, tok_len)) {
                    return s_last_exit;
                }
                s_has_source = 1u;
            } else if (path_count == 1u) {
                if (!set_path_slot(s_dst_path, &s_dst_len, tok, tok_len)) {
                    return s_last_exit;
                }
                s_has_dest = 1u;
            } else {
                s_last_error = XCOPY_ERR_NUM_PARAMS;
                s_last_exit = XCOPY_EXIT_MISC_ERROR;
                return s_last_exit;
            }
            path_count++;
            arg_pos++;
        }
    }

    /* /? prints usage and exits EXIT_NORMAL */
    if ((s_flags & XCOPY_FLAG_HELP) != 0u) {
        s_last_error = XCOPY_ERR_NONE;
        s_last_exit = XCOPY_EXIT_NORMAL;
        return s_last_exit;
    }

    /* Source path is required (CheckArgumentConsistency) */
    if (!s_has_source) {
        s_last_error = XCOPY_ERR_NUM_PARAMS;
        s_last_exit = XCOPY_EXIT_MISC_ERROR;
        return s_last_exit;
    }

    /* Default destination is "." (CheckArgumentConsistency) */
    if (!s_has_dest) {
        s_dst_path[0] = (uint8_t)'.';
        s_dst_path[1] = 0u;
        s_dst_len = 1u;
        s_has_dest = 1u;
    }

    /* Switch implications from argument.cxx */
    if ((s_flags & XCOPY_FLAG_MODIFY) != 0u) {
        s_flags |= XCOPY_FLAG_ARCHIVE;
    }
    if ((s_flags & XCOPY_FLAG_EMPTY) != 0u) {
        s_flags |= XCOPY_FLAG_SUBDIR;
    }
    if ((s_flags & XCOPY_FLAG_STRUCTURE) != 0u) {
        s_flags |= XCOPY_FLAG_SUBDIR;
    }
    if ((s_flags & XCOPY_FLAG_AUDIT) != 0u) {
        s_flags |= XCOPY_FLAG_OWNER;
    }

    /* QueryOverWriteSwitch: last of /Y or /-Y wins; else COPYCMD */
    if (y_pos >= 0 && ny_pos >= 0) {
        if (y_pos > ny_pos) {
            s_flags |= XCOPY_FLAG_OVERWRITE;
        }
    } else if (y_pos >= 0) {
        s_flags |= XCOPY_FLAG_OVERWRITE;
    } else if (ny_pos >= 0) {
        s_flags &= ~XCOPY_FLAG_OVERWRITE;
    } else if (copycmd_default_overwrite()) {
        s_flags |= XCOPY_FLAG_OVERWRITE;
    }

    /* /Z conflicts with /O or /X (XCOPY_ERROR_Z_X_CONFLICT) */
    if ((s_flags & XCOPY_FLAG_OWNER) != 0u &&
        (s_flags & XCOPY_FLAG_RESTARTABLE) != 0u) {
        s_last_error = XCOPY_ERR_Z_X_CONFLICT;
        s_last_exit = XCOPY_EXIT_MISC_ERROR;
        return s_last_exit;
    }

    s_last_error = XCOPY_ERR_NONE;
    s_last_exit = XCOPY_EXIT_NORMAL;
    return XCOPY_EXIT_NORMAL;
}

WASM_EXPORT uint32_t xcopy_get_flags(void) {
    return s_flags;
}

WASM_EXPORT uint32_t xcopy_get_last_error(void) {
    return s_last_error;
}

WASM_EXPORT uint32_t xcopy_get_last_exit(void) {
    return s_last_exit;
}

WASM_EXPORT uint32_t xcopy_has_date(void) {
    return s_date_set;
}

WASM_EXPORT uint32_t xcopy_get_date_key(void) {
    return s_date_key;
}

WASM_EXPORT uint32_t xcopy_get_source_len(void) {
    return s_src_len;
}

WASM_EXPORT uint32_t xcopy_get_dest_len(void) {
    return s_dst_len;
}

WASM_EXPORT uint32_t xcopy_copy_source(uint8_t *out, uint32_t cap) {
    uint32_t n = (s_src_len < cap) ? s_src_len : cap;
    copy_bytes(out, s_src_path, n);
    return n;
}

WASM_EXPORT uint32_t xcopy_copy_dest(uint8_t *out, uint32_t cap) {
    uint32_t n = (s_dst_len < cap) ? s_dst_len : cap;
    copy_bytes(out, s_dst_path, n);
    return n;
}

WASM_EXPORT uint32_t xcopy_get_exclude_spec_len(void) {
    return s_exclude_spec_len;
}

WASM_EXPORT uint32_t xcopy_copy_exclude_spec(uint8_t *out, uint32_t cap) {
    uint32_t n = (s_exclude_spec_len < cap) ? s_exclude_spec_len : cap;
    copy_bytes(out, s_exclude_spec, n);
    return n;
}

/*
 * Add one exclusion pattern, uppercasing and trimming trailing spaces/tabs.
 * Matches XCOPY::AddToExclusionList in argument.cxx.
 */
WASM_EXPORT uint32_t xcopy_exclude_add(const uint8_t *pat, uint32_t len) {
    uint32_t n = len;
    uint32_t i;

    while (n > 0u && (pat[n - 1u] == (uint8_t)' ' || pat[n - 1u] == (uint8_t)'\t' ||
                      pat[n - 1u] == (uint8_t)'\r' || pat[n - 1u] == (uint8_t)'\n')) {
        n--;
    }
    if (n == 0u) {
        return 1u;
    }
    if (s_exclude_count >= XCOPY_MAX_EXCLUDE_ENTS ||
        s_exclude_used + n > XCOPY_MAX_EXCLUDE_BUF) {
        s_last_error = XCOPY_ERR_EXCLUDE_OVERFLOW;
        s_last_exit = XCOPY_EXIT_MISC_ERROR;
        return 0u;
    }

    s_exclude_off[s_exclude_count] = s_exclude_used;
    s_exclude_len[s_exclude_count] = n;
    for (i = 0u; i < n; i++) {
        uint8_t c = pat[i];
        s_exclude_buf[s_exclude_used + i] = ascii_upper(c);
    }
    s_exclude_used += n;
    s_exclude_count++;
    return 1u;
}

WASM_EXPORT uint32_t xcopy_exclude_count(void) {
    return s_exclude_count;
}

/*
 * Substring match against the exclusion list.
 * Matches XCOPY::IsExcluded in xcopy.cxx: uppercases path and appends '\'
 * if it does not already end with a delimiter.
 */
WASM_EXPORT uint32_t xcopy_is_excluded(const uint8_t *path, uint32_t len) {
    uint32_t plen = len;
    uint32_t i, e, j;

    if (s_exclude_count == 0u || len == 0u) {
        return 0u;
    }
    if (plen + 1u >= XCOPY_MAX_PATH) {
        plen = XCOPY_MAX_PATH - 2u;
    }
    for (i = 0u; i < plen; i++) {
        s_tmp_path[i] = ascii_upper(path[i]);
    }
    if (plen > 0u && !is_sep(s_tmp_path[plen - 1u])) {
        s_tmp_path[plen++] = (uint8_t)'\\';
    }

    for (e = 0u; e < s_exclude_count; e++) {
        uint32_t elen = s_exclude_len[e];
        uint32_t eoff = s_exclude_off[e];
        if (elen > plen) {
            continue;
        }
        for (i = 0u; i + elen <= plen; i++) {
            uint32_t match = 1u;
            for (j = 0u; j < elen; j++) {
                if (s_tmp_path[i + j] != s_exclude_buf[eoff + j]) {
                    match = 0u;
                    break;
                }
            }
            if (match) {
                return 1u;
            }
        }
    }
    return 0u;
}

/*
 * Check if src and dst are identical canonical paths (badCopy in Copier).
 */
WASM_EXPORT uint32_t xcopy_is_self_copy(const uint8_t *src, uint32_t src_len,
                            const uint8_t *dst, uint32_t dst_len) {
    uint32_t a = trim_trailing_slashes(src, src_len);
    uint32_t b = trim_trailing_slashes(dst, dst_len);
    uint32_t i;

    if (a != b) {
        return 0u;
    }
    for (i = 0u; i < a; i++) {
        uint8_t ca = is_sep(src[i]) ? (uint8_t)'\\' : ascii_upper(src[i]);
        uint8_t cb = is_sep(dst[i]) ? (uint8_t)'\\' : ascii_upper(dst[i]);
        if (ca != cb) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Component-wise prefix check matching XCOPY::IsCyclicalCopy in xcopy.cxx.
 * Returns 1 if dst is equal to or inside src.
 */
WASM_EXPORT uint32_t xcopy_is_cyclical_copy(const uint8_t *src, uint32_t src_len,
                                const uint8_t *dst, uint32_t dst_len) {
    uint32_t a = trim_trailing_slashes(src, src_len);
    uint32_t b = trim_trailing_slashes(dst, dst_len);
    uint32_t ia = 0u;
    uint32_t ib = 0u;

    if (a == 0u) {
        return 0u;
    }

    while (ia < a && ib < b) {
        uint32_t sa = ia;
        uint32_t sb = ib;
        while (ia < a && !is_sep(src[ia])) {
            ia++;
        }
        while (ib < b && !is_sep(dst[ib])) {
            ib++;
        }
        if (!str_eq_ci(src + sa, ia - sa, dst + sb, ib - sb)) {
            return 0u;
        }
        while (ia < a && is_sep(src[ia])) {
            ia++;
        }
        while (ib < b && is_sep(dst[ib])) {
            ib++;
        }
    }
    return (ia >= a) ? 1u : 0u;
}

/*
 * Compute FSN_FILE_COPY_* bitmask matching XCOPY::Copier in xcopy.cxx.
 */
WASM_EXPORT uint32_t xcopy_compute_copy_flags(void) {
    uint32_t out = 0u;
    if ((s_flags & XCOPY_FLAG_READONLY) != 0u) {
        out |= XCOPY_COPY_OVERWRITE_RO;
    }
    if ((s_flags & XCOPY_FLAG_COPY_ATTR) == 0u) {
        out |= XCOPY_COPY_RESET_RO;
    }
    if ((s_flags & XCOPY_FLAG_RESTARTABLE) != 0u) {
        out |= XCOPY_COPY_RESTARTABLE;
    }
    if ((s_flags & XCOPY_FLAG_OWNER) != 0u) {
        out |= XCOPY_COPY_OWNER;
    }
    if ((s_flags & XCOPY_FLAG_AUDIT) != 0u) {
        out |= XCOPY_COPY_ACL;
    }
    if ((s_flags & XCOPY_FLAG_DECRYPT) != 0u) {
        out |= XCOPY_COPY_ALLOW_DECRYPTED;
    }
    return out;
}

/*
 * Determine whether a candidate source file should be copied under the active
 * switches and exclusion list. Returns XCOPY_FILTER_COPY (0) or a skip reason.
 */
WASM_EXPORT uint32_t xcopy_filter_file(uint32_t src_attr, uint32_t src_date_key,
                           uint32_t dst_exists, uint32_t dst_date_key,
                           const uint8_t *src_path, uint32_t src_path_len) {
    if (s_exclude_count > 0u && xcopy_is_excluded(src_path, src_path_len)) {
        return XCOPY_FILTER_SKIP_EXCLUDED;
    }

    if ((s_flags & XCOPY_FLAG_STRUCTURE) != 0u) {
        return XCOPY_FILTER_SKIP_STRUCTURE;
    }

    /* /H required for hidden or system files */
    if ((src_attr & (XCOPY_ATTR_HIDDEN | XCOPY_ATTR_SYSTEM)) != 0u &&
        (s_flags & XCOPY_FLAG_HIDDEN) == 0u) {
        return XCOPY_FILTER_SKIP_HIDDEN;
    }

    /* /A or /M requires archive bit set */
    if ((s_flags & (XCOPY_FLAG_ARCHIVE | XCOPY_FLAG_MODIFY)) != 0u &&
        (src_attr & XCOPY_ATTR_ARCHIVE) == 0u) {
        return XCOPY_FILTER_SKIP_ARCHIVE;
    }

    /* /D:m-d-y copies files changed on or after the specified date */
    if (s_date_set && src_date_key < s_date_key) {
        return XCOPY_FILTER_SKIP_DATE;
    }

    /* /U copies only files that already exist at destination */
    if ((s_flags & XCOPY_FLAG_UPDATE) != 0u && !dst_exists) {
        return XCOPY_FILTER_SKIP_NOT_EXISTING;
    }

    /* /D (without date) copies only if destination is missing or older */
    if ((s_flags & XCOPY_FLAG_IF_OLD) != 0u && dst_exists &&
        src_date_key <= dst_date_key) {
        return XCOPY_FILTER_SKIP_NOT_OLDER;
    }

    return XCOPY_FILTER_COPY;
}

WASM_EXPORT uint32_t xcopy_should_prompt_overwrite(uint32_t dst_exists, uint32_t is_self_copy) {
    if (is_self_copy || !dst_exists) {
        return 0u;
    }
    return ((s_flags & XCOPY_FLAG_OVERWRITE) == 0u) ? 1u : 0u;
}

WASM_EXPORT void xcopy_record_copy(uint32_t size_lo, uint32_t size_hi) {
    uint32_t prev_lo = s_bytes_lo;
    s_files_copied++;
    s_bytes_lo += size_lo;
    s_bytes_hi += size_hi;
    if (s_bytes_lo < prev_lo) {
        s_bytes_hi++;
    }
}

WASM_EXPORT void xcopy_record_skip(void) {
    s_files_skipped++;
}

WASM_EXPORT void xcopy_record_dir(void) {
    s_dirs_created++;
}

WASM_EXPORT void xcopy_record_verify_fail(void) {
    s_verify_failures++;
    s_errors++;
}

WASM_EXPORT void xcopy_record_error(void) {
    s_errors++;
}

WASM_EXPORT uint32_t xcopy_stats_files_copied(void) {
    return s_files_copied;
}

WASM_EXPORT uint32_t xcopy_stats_files_skipped(void) {
    return s_files_skipped;
}

WASM_EXPORT uint32_t xcopy_stats_dirs_created(void) {
    return s_dirs_created;
}

WASM_EXPORT uint32_t xcopy_stats_bytes_lo(void) {
    return s_bytes_lo;
}

WASM_EXPORT uint32_t xcopy_stats_bytes_hi(void) {
    return s_bytes_hi;
}

WASM_EXPORT uint32_t xcopy_stats_verify_failures(void) {
    return s_verify_failures;
}

WASM_EXPORT uint32_t xcopy_stats_errors(void) {
    return s_errors;
}

/*
 * Return final NT 5.1 exit code (0..5) from system.hxx.
 */
WASM_EXPORT uint32_t xcopy_finalize_exit(uint32_t terminated, uint32_t rw_error) {
    if (terminated) {
        s_last_exit = XCOPY_EXIT_TERMINATED;
    } else if (rw_error) {
        s_last_exit = XCOPY_EXIT_READWRITE_ERROR;
    } else if (s_last_error != XCOPY_ERR_NONE || s_errors > 0u) {
        s_last_exit = XCOPY_EXIT_MISC_ERROR;
    } else if (s_files_copied == 0u && s_dirs_created == 0u &&
               (s_flags & XCOPY_FLAG_HELP) == 0u) {
        s_last_exit = XCOPY_EXIT_NO_FILES;
    } else {
        s_last_exit = XCOPY_EXIT_NORMAL;
    }
    return s_last_exit;
}

/*
 * Format summary message matching support.cxx DisplayMessageAndExit:
 *   /L -> "<N> File(s)\r\n"
 *   /T -> "" (structure only prints no file count)
 *   else -> "<N> File(s) copied\r\n"
 */
WASM_EXPORT uint32_t xcopy_format_summary(uint8_t *out, uint32_t cap) {
    static const uint8_t k_suffix_copied[16] = {
        ' ','F','i','l','e','(','s',')',' ','c','o','p','i','e','d','\r'
    };
    static const uint8_t k_suffix_list[9] = {
        ' ','F','i','l','e','(','s',')','\r'
    };
    uint8_t digits[12];
    uint32_t dlen = 0u;
    uint32_t v = s_files_copied;
    uint32_t pos = 0u;
    uint32_t i;

    if ((s_flags & XCOPY_FLAG_STRUCTURE) != 0u &&
        (s_flags & XCOPY_FLAG_NO_COPY) == 0u) {
        return 0u;
    }

    if (v == 0u) {
        digits[dlen++] = (uint8_t)'0';
    } else {
        while (v > 0u && dlen < 12u) {
            digits[dlen++] = (uint8_t)('0' + (v % 10u));
            v /= 10u;
        }
    }

    for (i = 0u; i < dlen && pos < cap; i++) {
        out[pos++] = digits[dlen - 1u - i];
    }

    if ((s_flags & XCOPY_FLAG_NO_COPY) != 0u) {
        for (i = 0u; i < 9u && pos < cap; i++) {
            out[pos++] = k_suffix_list[i];
        }
    } else {
        for (i = 0u; i < 16u && pos < cap; i++) {
            out[pos++] = k_suffix_copied[i];
        }
    }
    if (pos < cap) {
        out[pos++] = (uint8_t)'\n';
    }
    return pos;
}
