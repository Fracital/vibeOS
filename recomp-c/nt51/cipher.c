/*
 * NT 5.1 cipher.exe EFS encryption utility parser/engine (freestanding C -> WASM)
 *
 * Ported from real NT 5.1 XPSP1 sources:
 *   base/fs/utils/cipher/cipher.c
 *   base/fs/utils/cipher/support.c
 *   base/fs/utils/cipher/support.h
 *
 * Constants from base/fs/utils/cipher/cipher.c:
 *   FIRST_COLUMN_WIDTH  = 20
 *   ENUMPATHLENGTH      = 4096
 *   DosDriveLimitCount  = 26
 *   PASSWORDLEN         = 1024
 *   UserChooseYes       = 0
 *   UserChooseNo        = 1
 *   ChoiceNotDefined    = 3
 *   AttributesNoDisplay = FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_HIDDEN
 *   SecureInitializeRandomFill(..., 4096 * 128, ...) in main() /W handler
 *
 * Plain ASCII, no libc, no 64-bit ops, static buffers for 64 KiB wasm stack.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/cipher/cipher.c lines 56-63 */
#define FIRST_COLUMN_WIDTH      20u
#define ENUMPATHLENGTH          4096u
#define DOS_DRIVE_LIMIT_COUNT   26u
#define PASSWORDLEN             1024u
#define USER_CHOOSE_YES         0u
#define USER_CHOOSE_NO          1u
#define CHOICE_NOT_DEFINED      3u
#define CIPHER_MAX_PATH         260u

/* File attribute constants from winnt.h used in cipher.c */
#define FILE_ATTRIBUTE_READONLY   0x00000001u
#define FILE_ATTRIBUTE_HIDDEN     0x00000002u
#define FILE_ATTRIBUTE_SYSTEM     0x00000004u
#define FILE_ATTRIBUTE_DIRECTORY  0x00000010u
#define FILE_ATTRIBUTE_COMPRESSED 0x00000800u
#define FILE_ATTRIBUTE_ENCRYPTED  0x00004000u

/* AttributesNoDisplay from cipher.c line 128 */
#define ATTRIBUTES_NO_DISPLAY (FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_HIDDEN)

/* Wipe buffer size and pass count from cipher.c main() /W handler */
#define CIPHER_WIPE_BUFFER_SIZE (4096u * 128u)
#define CIPHER_WIPE_PASSES      3u

/* Switch bitmask corresponding to main() in cipher.c lines 3460-3585 */
#define CIPHER_SW_E 0x0001u /* /E encrypt directories */
#define CIPHER_SW_D 0x0002u /* /D decrypt directories */
#define CIPHER_SW_S 0x0004u /* /S:<dir> subdirectories */
#define CIPHER_SW_A 0x0008u /* /A operate on files as well */
#define CIPHER_SW_I 0x0010u /* /I ignore errors */
#define CIPHER_SW_F 0x0020u /* /F force encryption/decryption */
#define CIPHER_SW_Q 0x0040u /* /Q quiet */
#define CIPHER_SW_H 0x0080u /* /H display hidden/system files */
#define CIPHER_SW_K 0x0100u /* /K create new user key */
#define CIPHER_SW_R 0x0200u /* /R:<file> generate EFS recovery agent cert */
#define CIPHER_SW_W 0x0400u /* /W:<dir> remove data from unused disk space */
#define CIPHER_SW_U 0x0800u /* /U update user key on encrypted files */
#define CIPHER_SW_N 0x1000u /* /N do not update, display encrypted files only */

/* Effective action derived from ActionRoutine / global flags in cipher.c */
#define CIPHER_ACTION_NONE         0u
#define CIPHER_ACTION_LIST         1u /* DoListAction (default) */
#define CIPHER_ACTION_ENCRYPT      2u /* DoEncryptAction (/E) */
#define CIPHER_ACTION_DECRYPT      3u /* DoDecryptAction (/D) */
#define CIPHER_ACTION_NEW_KEY      4u /* SetUserFileEncryptionKey (/K) */
#define CIPHER_ACTION_REFRESH_KEYS 5u /* CipherTouchEncryptedFiles (/U) */
#define CIPHER_ACTION_GEN_DRA      6u /* GenerateCertFiles (/R:) */
#define CIPHER_ACTION_WIPE         7u /* SecureDeleteFreeSpace (/W:) */

/* Error codes matching CIPHER_* diagnostics in cipher.c */
#define CIPHER_OK                0u
#define CIPHER_ERR_USAGE         1u /* CIPHER_USAGE */
#define CIPHER_ERR_INVALID_SW    2u /* unrecognized switch */
#define CIPHER_ERR_CONFLICT      3u /* conflicting /E and /D (or duplicate /D) */
#define CIPHER_ERR_MISSING_ARG   4u /* /S, /R, or /W missing :<arg> */
#define CIPHER_ERR_INVALID_PARAM 5u /* CIPHER_INVALID_PARAMETER */
#define CIPHER_ERR_INVALID_PATH  6u /* CIPHER_INVALID_PATH (e.g. foobie:xxx) */
#define CIPHER_ERR_OVERFLOW      7u /* path exceeds MAX_PATH */

/* Constant query ids for cipher_get_const() */
#define CIPHER_CONST_FIRST_COLUMN_WIDTH 0u
#define CIPHER_CONST_ENUMPATHLENGTH     1u
#define CIPHER_CONST_DOS_DRIVE_LIMIT    2u
#define CIPHER_CONST_PASSWORDLEN        3u
#define CIPHER_CONST_MAX_PATH           4u
#define CIPHER_CONST_ATTR_ENCRYPTED     5u
#define CIPHER_CONST_ATTR_NO_DISPLAY    6u
#define CIPHER_CONST_WIPE_BUFFER_SIZE   7u
#define CIPHER_CONST_WIPE_PASSES        8u
#define CIPHER_CONST_USER_CHOOSE_YES    9u
#define CIPHER_CONST_USER_CHOOSE_NO     10u
#define CIPHER_CONST_CHOICE_NOT_DEFINED 11u

#define IO_BUF_CAP 1024u

/* Static buffers kept off the 64 KiB wasm stack */
static uint8_t g_io_buf[IO_BUF_CAP];
static uint8_t g_scratch_buf[IO_BUF_CAP];
static uint8_t g_starting_dir[CIPHER_MAX_PATH];
static uint32_t g_starting_dir_len;

/* Parsed command-line state (mirrors globals in cipher.c lines 115-130) */
static uint32_t g_switch_mask;
static uint32_t g_action;
static uint32_t g_action_routine;
static uint32_t g_last_error;
static uint32_t g_user_specified_filespec;
static uint32_t g_filespec_count;
static uint32_t g_display_use_w;

/* Statistics (mirrors TotalDirectoryCount / TotalFileCount in cipher.c) */
static uint32_t g_total_dirs;
static uint32_t g_total_files;
static uint32_t g_encrypted_files;
static uint32_t g_unencrypted_files;
static uint32_t g_error_count;

/* Freestanding byte helpers (no libc memcpy/memset emitted) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t str_eq_icase_n(const uint8_t *a, uint32_t alen, const char *lit, uint32_t llen) {
    uint32_t i;
    if (alen != llen) {
        return 0u;
    }
    for (i = 0; i < llen; i++) {
        if (to_lower(a[i]) != to_lower((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t append_str(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0;
    while (s[i] != '\0' && pos < cap) {
        dst[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t append_u32(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0;
    if (val == 0u) {
        if (pos < cap) {
            dst[pos++] = '0';
        }
        return pos;
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u && pos < cap) {
        dst[pos++] = tmp[--n];
    }
    return pos;
}

static uint32_t set_starting_dir(const uint8_t *src, uint32_t len) {
    if (len == 0u) {
        return CIPHER_ERR_MISSING_ARG;
    }
    if (len >= CIPHER_MAX_PATH) {
        return CIPHER_ERR_OVERFLOW;
    }
    copy_bytes(g_starting_dir, src, len);
    g_starting_dir[len] = 0u;
    g_starting_dir_len = len;
    return CIPHER_OK;
}

EXPORT void cipher_reset(void) {
    zero_bytes(g_io_buf, IO_BUF_CAP);
    zero_bytes(g_scratch_buf, IO_BUF_CAP);
    zero_bytes(g_starting_dir, CIPHER_MAX_PATH);
    g_starting_dir_len = 0u;
    g_switch_mask = 0u;
    g_action = CIPHER_ACTION_LIST;
    g_action_routine = CIPHER_ACTION_NONE;
    g_last_error = CIPHER_OK;
    g_user_specified_filespec = 0u;
    g_filespec_count = 0u;
    g_display_use_w = 0u;
    g_total_dirs = 0u;
    g_total_files = 0u;
    g_encrypted_files = 0u;
    g_unencrypted_files = 0u;
    g_error_count = 0u;
}

EXPORT uint32_t cipher_io_buf(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

EXPORT uint32_t cipher_io_cap(void) {
    return IO_BUF_CAP;
}

EXPORT uint32_t cipher_starting_dir_ptr(void) {
    return (uint32_t)(uintptr_t)g_starting_dir;
}

EXPORT uint32_t cipher_starting_dir_len(void) {
    return g_starting_dir_len;
}

/*
 * Parse a cipher.exe argument string stored in g_io_buf[0..len].
 * Mirrors main() in base/fs/utils/cipher/cipher.c lines 3455-3590 and
 * the colon validation at line 3774.
 *
 * Note the authentic NT 5.1 quirk from cipher.c line 3475:
 *   /E allows ActionRoutine == NULL or DoEncryptAction.
 *   /D checks ActionRoutine == NULL or DoListAction (so /D /D and /E /D
 *   both trigger CIPHER_USAGE).
 */
EXPORT uint32_t cipher_parse_cmdline(uint32_t len) {
    uint32_t i = 0;
    uint32_t start;
    uint32_t tlen;
    uint32_t err;

    if (len > IO_BUF_CAP) {
        g_last_error = CIPHER_ERR_OVERFLOW;
        return CIPHER_ERR_OVERFLOW;
    }

    zero_bytes(g_starting_dir, CIPHER_MAX_PATH);
    g_starting_dir_len = 0u;
    g_switch_mask = 0u;
    g_action = CIPHER_ACTION_LIST;
    g_action_routine = CIPHER_ACTION_NONE;
    g_last_error = CIPHER_OK;
    g_user_specified_filespec = 0u;
    g_filespec_count = 0u;

    while (i < len) {
        while (i < len && is_space(g_io_buf[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }

        start = i;
        while (i < len && !is_space(g_io_buf[i])) {
            i++;
        }
        tlen = i - start;

        if (g_io_buf[start] == '/') {
            const uint8_t *tok = &g_io_buf[start];

            if (tlen == 2u && to_lower(tok[1]) == 'e') {
                if (g_action_routine != CIPHER_ACTION_NONE &&
                    g_action_routine != CIPHER_ACTION_ENCRYPT) {
                    g_last_error = CIPHER_ERR_CONFLICT;
                    return CIPHER_ERR_CONFLICT;
                }
                g_switch_mask |= CIPHER_SW_E;
                g_action_routine = CIPHER_ACTION_ENCRYPT;
            } else if (tlen == 2u && to_lower(tok[1]) == 'd') {
                /* cipher.c line 3475: ActionRoutine != NULL && ActionRoutine != DoListAction */
                if (g_action_routine != CIPHER_ACTION_NONE &&
                    g_action_routine != CIPHER_ACTION_LIST) {
                    g_last_error = CIPHER_ERR_CONFLICT;
                    return CIPHER_ERR_CONFLICT;
                }
                g_switch_mask |= CIPHER_SW_D;
                g_action_routine = CIPHER_ACTION_DECRYPT;
            } else if (tlen == 2u && to_lower(tok[1]) == 'a') {
                g_switch_mask |= CIPHER_SW_A;
            } else if (tlen == 2u && to_lower(tok[1]) == 'q') {
                g_switch_mask |= CIPHER_SW_Q;
            } else if (tlen == 2u && to_lower(tok[1]) == 'k') {
                g_switch_mask |= CIPHER_SW_K;
            } else if (tlen == 2u && to_lower(tok[1]) == 'u') {
                g_switch_mask |= CIPHER_SW_U;
            } else if (tlen == 2u && to_lower(tok[1]) == 'n') {
                g_switch_mask |= CIPHER_SW_N;
            } else if (tlen == 2u && to_lower(tok[1]) == 'h') {
                g_switch_mask |= CIPHER_SW_H;
            } else if (tlen == 2u && to_lower(tok[1]) == 'i') {
                g_switch_mask |= CIPHER_SW_I;
            } else if (tlen == 2u && to_lower(tok[1]) == 'f') {
                g_switch_mask |= CIPHER_SW_F;
            } else if (tlen >= 2u && to_lower(tok[1]) == 's') {
                if (tlen < 3u || tok[2] != ':') {
                    g_last_error = CIPHER_ERR_MISSING_ARG;
                    return CIPHER_ERR_MISSING_ARG;
                }
                g_switch_mask |= CIPHER_SW_S;
                err = set_starting_dir(tok + 3u, tlen - 3u);
                if (err != CIPHER_OK) {
                    g_last_error = err;
                    return err;
                }
            } else if (tlen >= 2u && to_lower(tok[1]) == 'r') {
                if (tlen < 3u || tok[2] != ':') {
                    g_last_error = CIPHER_ERR_MISSING_ARG;
                    return CIPHER_ERR_MISSING_ARG;
                }
                g_switch_mask |= CIPHER_SW_R;
                err = set_starting_dir(tok + 3u, tlen - 3u);
                if (err != CIPHER_OK) {
                    g_last_error = err;
                    return err;
                }
            } else if (tlen >= 2u && to_lower(tok[1]) == 'w') {
                if (tlen < 3u || tok[2] != ':') {
                    g_last_error = CIPHER_ERR_MISSING_ARG;
                    return CIPHER_ERR_MISSING_ARG;
                }
                g_switch_mask |= CIPHER_SW_W;
                err = set_starting_dir(tok + 3u, tlen - 3u);
                if (err != CIPHER_OK) {
                    g_last_error = err;
                    return err;
                }
            } else if (tlen == 2u && tok[1] == '?') {
                g_last_error = CIPHER_ERR_USAGE;
                return CIPHER_ERR_USAGE;
            } else {
                g_last_error = CIPHER_ERR_INVALID_SW;
                return CIPHER_ERR_INVALID_SW;
            }
        } else {
            /*
             * cipher.c line 3774: reject "foobie:xxx" where colon is not at
             * index 1 (only single-letter drive prefix allowed).
             */
            uint32_t j;
            for (j = 0; j < tlen; j++) {
                if (g_io_buf[start + j] == ':' && j != 1u) {
                    g_last_error = CIPHER_ERR_INVALID_PATH;
                    return CIPHER_ERR_INVALID_PATH;
                }
            }
            if (tlen >= CIPHER_MAX_PATH) {
                g_last_error = CIPHER_ERR_OVERFLOW;
                return CIPHER_ERR_OVERFLOW;
            }
            g_user_specified_filespec = 1u;
            g_filespec_count++;
        }
    }

    /* Precedence matches main() in cipher.c lines 3592-3690 */
    if (g_switch_mask & CIPHER_SW_K) {
        g_action = CIPHER_ACTION_NEW_KEY;
    } else if (g_switch_mask & CIPHER_SW_U) {
        g_action = CIPHER_ACTION_REFRESH_KEYS;
    } else if (g_switch_mask & CIPHER_SW_R) {
        g_action = CIPHER_ACTION_GEN_DRA;
    } else if (g_switch_mask & CIPHER_SW_W) {
        g_action = CIPHER_ACTION_WIPE;
    } else if (g_action_routine != CIPHER_ACTION_NONE) {
        g_action = g_action_routine;
    } else {
        g_action = CIPHER_ACTION_LIST;
    }

    return CIPHER_OK;
}

EXPORT uint32_t cipher_get_action(void) {
    return g_action;
}

EXPORT uint32_t cipher_get_switch_mask(void) {
    return g_switch_mask;
}

EXPORT uint32_t cipher_get_last_error(void) {
    return g_last_error;
}

EXPORT uint32_t cipher_get_filespec_count(void) {
    return g_filespec_count;
}

EXPORT uint32_t cipher_get_user_specified_filespec(void) {
    return g_user_specified_filespec;
}

EXPORT uint32_t cipher_get_display_use_w(void) {
    return g_display_use_w;
}

/*
 * Port of IsNtldr() from base/fs/utils/cipher/support.c lines 318-364.
 * Input path sits in g_io_buf[0..len].
 */
EXPORT uint32_t cipher_is_ntldr(uint32_t len) {
    uint32_t i;
    uint32_t slash_count;

    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }

    /* Check "X:\ntldr" */
    if (len >= 2u && str_eq_icase_n(&g_io_buf[2], len - 2u, "\\ntldr", 6u)) {
        return 1u;
    }

    /* Check "\server\share\ntldr" (matches support.c line 343) */
    if (len >= 3u && g_io_buf[0] == '\\' && g_io_buf[1] != '\\') {
        slash_count = 0u;
        for (i = 2u; i < len; i++) {
            if (g_io_buf[i] == '\\') {
                slash_count++;
                if (slash_count == 2u) {
                    if (str_eq_icase_n(&g_io_buf[i], len - i, "\\ntldr", 6u)) {
                        return 1u;
                    }
                    break;
                }
            }
        }
    }

    return 0u;
}

/*
 * Port of IsUncRoot() from base/fs/utils/cipher/support.c lines 366-411.
 * Returns 1 if g_io_buf[0..len] has the form \\server\share with no trailing
 * slash and no additional path components.
 */
EXPORT uint32_t cipher_is_unc_root(uint32_t len) {
    uint32_t i;
    uint32_t sep = 0u;

    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    if (len < 5u || g_io_buf[0] != '\\' || g_io_buf[1] != '\\') {
        return 0u;
    }
    for (i = 2u; i < len; i++) {
        if (g_io_buf[i] == '\\') {
            if (sep == 0u) {
                sep = i;
            } else {
                return 0u;
            }
        }
    }
    if (sep == 0u || sep == 2u || sep + 1u >= len) {
        return 0u;
    }
    return 1u;
}

/*
 * Visibility check from DisplayFile / EncryptAFile / DecryptAFile in cipher.c:
 *   !Quiet && (DisplayAllFiles || (0 == (dwFileAttributes & AttributesNoDisplay)))
 */
EXPORT uint32_t cipher_should_display_entry(uint32_t attrs) {
    if (g_switch_mask & CIPHER_SW_Q) {
        return 0u;
    }
    if (g_switch_mask & CIPHER_SW_H) {
        return 1u;
    }
    return ((attrs & ATTRIBUTES_NO_DISPLAY) == 0u) ? 1u : 0u;
}

/*
 * Action eligibility check from EncryptAFile (cipher.c line 417) and
 * DecryptAFile (cipher.c line 778).
 */
EXPORT uint32_t cipher_should_process_entry(uint32_t action, uint32_t attrs) {
    uint32_t is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY) ? 1u : 0u;
    uint32_t is_enc = (attrs & FILE_ATTRIBUTE_ENCRYPTED) ? 1u : 0u;
    uint32_t force = (g_switch_mask & CIPHER_SW_F) ? 1u : 0u;
    uint32_t do_files = (g_switch_mask & CIPHER_SW_A) ? 1u : 0u;

    if (action == CIPHER_ACTION_LIST) {
        return 1u;
    }
    if (action == CIPHER_ACTION_ENCRYPT) {
        if (is_enc && !force) {
            return 0u;
        }
        if (!is_dir && !do_files) {
            return 0u;
        }
        return 1u;
    }
    if (action == CIPHER_ACTION_DECRYPT) {
        if (!is_enc && !force) {
            return 0u;
        }
        if (!is_dir && !do_files) {
            return 0u;
        }
        return 1u;
    }
    return 0u;
}

/*
 * Listing prefix character from DisplayFile() in cipher.c lines 166-174.
 */
EXPORT uint32_t cipher_listing_prefix(uint32_t attrs) {
    return (attrs & FILE_ATTRIBUTE_ENCRYPTED) ? (uint32_t)'E' : (uint32_t)'U';
}

/*
 * Format "<E|U> <name>" into g_io_buf using the filename currently in
 * g_io_buf[0..name_len]. Returns formatted length in bytes.
 */
EXPORT uint32_t cipher_format_list_line(uint32_t attrs, uint32_t name_len) {
    uint32_t n = name_len;
    uint32_t i;

    if (n > IO_BUF_CAP - 3u) {
        n = IO_BUF_CAP - 3u;
    }
    for (i = 0; i < n; i++) {
        g_scratch_buf[i] = g_io_buf[i];
    }
    g_io_buf[0] = (uint8_t)cipher_listing_prefix(attrs);
    g_io_buf[1] = ' ';
    for (i = 0; i < n; i++) {
        g_io_buf[2u + i] = g_scratch_buf[i];
    }
    g_io_buf[2u + n] = 0u;
    return 2u + n;
}

/*
 * Record a processed file or directory into the summary counters.
 * Also tracks DisplayUseOptionW as in EncryptAFile() (cipher.c line 464).
 */
EXPORT uint32_t cipher_record_entry(uint32_t is_dir, uint32_t attrs, uint32_t ok) {
    if (!ok) {
        g_error_count++;
        return (g_switch_mask & CIPHER_SW_I) ? 1u : 0u;
    }
    if (is_dir) {
        g_total_dirs++;
    } else {
        g_total_files++;
        if (attrs & FILE_ATTRIBUTE_ENCRYPTED) {
            g_encrypted_files++;
        } else {
            g_unencrypted_files++;
        }
        if (g_action == CIPHER_ACTION_ENCRYPT && !g_display_use_w) {
            g_display_use_w = 1u;
        }
    }
    return 1u;
}

EXPORT uint32_t cipher_get_total_dirs(void) {
    return g_total_dirs;
}

EXPORT uint32_t cipher_get_total_files(void) {
    return g_total_files;
}

EXPORT uint32_t cipher_get_encrypted_files(void) {
    return g_encrypted_files;
}

EXPORT uint32_t cipher_get_unencrypted_files(void) {
    return g_unencrypted_files;
}

EXPORT uint32_t cipher_get_error_count(void) {
    return g_error_count;
}

/*
 * Format summary totals into g_io_buf following DoFinalEncryptAction /
 * DoFinalDecryptAction / DoFinalListAction in cipher.c.
 */
EXPORT uint32_t cipher_format_summary(void) {
    uint32_t pos = 0u;
    uint32_t cap = IO_BUF_CAP - 1u;

    pos = append_u32(g_io_buf, pos, cap, g_total_files);
    if (g_action == CIPHER_ACTION_ENCRYPT) {
        pos = append_str(g_io_buf, pos, cap, " file(s) [or directorie(s)] within ");
        pos = append_u32(g_io_buf, pos, cap, g_total_dirs);
        pos = append_str(g_io_buf, pos, cap, " directorie(s) were encrypted.");
    } else if (g_action == CIPHER_ACTION_DECRYPT) {
        pos = append_str(g_io_buf, pos, cap, " file(s) [or directorie(s)] within ");
        pos = append_u32(g_io_buf, pos, cap, g_total_dirs);
        pos = append_str(g_io_buf, pos, cap, " directorie(s) were decrypted.");
    } else {
        pos = append_str(g_io_buf, pos, cap, " file(s) within ");
        pos = append_u32(g_io_buf, pos, cap, g_total_dirs);
        pos = append_str(g_io_buf, pos, cap, " directorie(s) listed (");
        pos = append_u32(g_io_buf, pos, cap, g_encrypted_files);
        pos = append_str(g_io_buf, pos, cap, " E, ");
        pos = append_u32(g_io_buf, pos, cap, g_unencrypted_files);
        pos = append_str(g_io_buf, pos, cap, " U).");
    }
    g_io_buf[pos] = 0u;
    return pos;
}

/*
 * Port of CipherConvertHashToStr() from base/fs/utils/cipher/cipher.c
 * lines 1100-1139. Reads raw bytes from g_io_buf[0..len] and writes
 * space-separated uppercase 4-hex-digit groups back to g_io_buf.
 */
EXPORT uint32_t cipher_format_hash(uint32_t len) {
    uint32_t i;
    uint32_t pos = 0u;
    uint8_t hi;
    uint8_t lo;

    if (len > 256u) {
        len = 256u;
    }
    copy_bytes(g_scratch_buf, g_io_buf, len);

    for (i = 0; i < len; i += 2u) {
        hi = (uint8_t)((g_scratch_buf[i] & 0xF0u) >> 4);
        lo = (uint8_t)(g_scratch_buf[i] & 0x0Fu);
        if (pos + 2u >= IO_BUF_CAP) {
            break;
        }
        g_io_buf[pos++] = (uint8_t)(hi > 9u ? (hi - 9u + 0x40u) : (hi + 0x30u));
        g_io_buf[pos++] = (uint8_t)(lo > 9u ? (lo - 9u + 0x40u) : (lo + 0x30u));

        if (i + 1u < len) {
            if (pos + 3u >= IO_BUF_CAP) {
                break;
            }
            hi = (uint8_t)((g_scratch_buf[i + 1u] & 0xF0u) >> 4);
            lo = (uint8_t)(g_scratch_buf[i + 1u] & 0x0Fu);
            g_io_buf[pos++] = (uint8_t)(hi > 9u ? (hi - 9u + 0x40u) : (hi + 0x30u));
            g_io_buf[pos++] = (uint8_t)(lo > 9u ? (lo - 9u + 0x40u) : (lo + 0x30u));
            g_io_buf[pos++] = ' ';
        }
    }

    g_io_buf[pos] = 0u;
    return pos;
}

/*
 * Port of CheckMinVersion() from base/fs/utils/cipher/cipher.c lines 3383-3426.
 * /W requires Windows 2000 SP3 (5.0.3) or later.
 */
EXPORT uint32_t cipher_check_min_version(uint32_t major, uint32_t minor, uint32_t sp_major) {
    if (major > 5u) {
        return 1u;
    }
    if (major < 5u) {
        return 0u;
    }
    if (minor > 0u) {
        return 1u;
    }
    return (sp_major >= 3u) ? 1u : 0u;
}

/*
 * Return wipe pass fill byte from cipher.c line 3648:
 *   pass 0 -> 0x00, pass 1 -> 0xFF, pass 2 -> 0x100 (random).
 */
EXPORT uint32_t cipher_get_wipe_fill_byte(uint32_t pass) {
    if (pass == 0u) {
        return 0x00u;
    }
    if (pass == 1u) {
        return 0xFFu;
    }
    if (pass == 2u) {
        return 0x100u;
    }
    return 0xFFFFFFFFu;
}

EXPORT uint32_t cipher_get_const(uint32_t id) {
    switch (id) {
    case CIPHER_CONST_FIRST_COLUMN_WIDTH: return FIRST_COLUMN_WIDTH;
    case CIPHER_CONST_ENUMPATHLENGTH:     return ENUMPATHLENGTH;
    case CIPHER_CONST_DOS_DRIVE_LIMIT:    return DOS_DRIVE_LIMIT_COUNT;
    case CIPHER_CONST_PASSWORDLEN:        return PASSWORDLEN;
    case CIPHER_CONST_MAX_PATH:           return CIPHER_MAX_PATH;
    case CIPHER_CONST_ATTR_ENCRYPTED:     return FILE_ATTRIBUTE_ENCRYPTED;
    case CIPHER_CONST_ATTR_NO_DISPLAY:    return ATTRIBUTES_NO_DISPLAY;
    case CIPHER_CONST_WIPE_BUFFER_SIZE:   return CIPHER_WIPE_BUFFER_SIZE;
    case CIPHER_CONST_WIPE_PASSES:        return CIPHER_WIPE_PASSES;
    case CIPHER_CONST_USER_CHOOSE_YES:    return USER_CHOOSE_YES;
    case CIPHER_CONST_USER_CHOOSE_NO:     return USER_CHOOSE_NO;
    case CIPHER_CONST_CHOICE_NOT_DEFINED: return CHOICE_NOT_DEFINED;
    default:                              return 0xFFFFFFFFu;
    }
}
