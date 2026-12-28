/*
 * NT 5.1 chkntfs.exe dirty-bit & boot-execute parser (freestanding C -> WASM)
 *
 * Ported from real NT 5.1 XPSP1 sources:
 *   base/fs/utils/chkntfs/chkntfs.cxx
 *   base/fs/utils/chkntfs/chkntfs.hxx
 *   base/fs/utils/ifsutil/inc/volume.hxx
 *
 * Constants from base/fs/utils/ifsutil/inc/volume.hxx:
 *   AUTOCHK_TIMEOUT           = 10
 *   MAX_AUTOCHK_TIMEOUT_VALUE = (3*24*3600) = 259200
 *
 * Exit codes from base/fs/utils/chkntfs/chkntfs.cxx:
 *   0 = OK, dirty bit not set on drive or bit not checked
 *   1 = OK, dirty bit set on at least one drive
 *   2 = Error
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define EXPORT __attribute__((visibility("default")))

/* Constants from ifsutil/inc/volume.hxx lines 57-58 */
#define AUTOCHK_TIMEOUT           10u
#define MAX_AUTOCHK_TIMEOUT_VALUE 259200u /* 3 * 24 * 3600 */

/* Exit status codes from chkntfs.cxx header comment */
#define CHKNTFS_EXIT_OK    0u
#define CHKNTFS_EXIT_DIRTY 1u
#define CHKNTFS_EXIT_ERROR 2u

/* Operating modes derived from CHKNTFS::Initialize() */
#define CHKNTFS_MODE_QUERY           0u
#define CHKNTFS_MODE_DEFAULT         1u /* /D */
#define CHKNTFS_MODE_EXCLUDE         2u /* /X */
#define CHKNTFS_MODE_SCHEDULE        3u /* /C */
#define CHKNTFS_MODE_TIMEOUT_DISPLAY 4u /* /T */
#define CHKNTFS_MODE_TIMEOUT_SET     5u /* /T:<n> */
#define CHKNTFS_MODE_HELP            6u /* /? */

/* Error codes corresponding to MSG_CHKNTFS_* diagnostics */
#define CHKNTFS_OK                  0u
#define CHKNTFS_ERR_INVALID_FORMAT  1u /* MSG_CHKNTFS_INVALID_FORMAT */
#define CHKNTFS_ERR_INVALID_SWITCH  2u /* MSG_CHKNTFS_INVALID_SWITCH */
#define CHKNTFS_ERR_ARGS_CONFLICT   3u /* MSG_CHKNTFS_ARGS_CONFLICT */
#define CHKNTFS_ERR_REQUIRES_DRIVE  4u /* MSG_CHKNTFS_REQUIRES_DRIVE */
#define CHKNTFS_ERR_INVALID_TIMEOUT 5u /* MSG_CHKNTFS_INVALID_AUTOCHK_COUNT_DOWN_TIME */
#define CHKNTFS_ERR_BAD_ARG         6u /* MSG_CHKNTFS_BAD_ARG */
#define CHKNTFS_ERR_BUFFER_FULL     7u
#define CHKNTFS_ERR_HELP            8u /* MSG_CHKNTFS_USAGE */
#define CHKNTFS_ERR_WILDCARD        9u /* MSG_CHKNTFS_NO_WILDCARDS */
#define CHKNTFS_ERR_DRIVE_REJECTED  10u /* unknown/remote/ramdisk/floppy */

/* DRIVE_TYPE values used in chkntfs.cxx switch (drive_type) */
#define CHKNTFS_DRIVE_UNKNOWN   0u
#define CHKNTFS_DRIVE_NO_ROOT   1u
#define CHKNTFS_DRIVE_REMOVABLE 2u
#define CHKNTFS_DRIVE_FIXED     3u
#define CHKNTFS_DRIVE_REMOTE    4u
#define CHKNTFS_DRIVE_CDROM     5u
#define CHKNTFS_DRIVE_RAMDISK   6u

/* Filesystem identifiers checked in chkntfs.cxx (NTFS, FAT, FAT32) */
#define CHKNTFS_FS_OTHER 0u
#define CHKNTFS_FS_NTFS  1u
#define CHKNTFS_FS_FAT   2u
#define CHKNTFS_FS_FAT32 3u
#define CHKNTFS_FS_RAW   4u

#define MAX_DRIVES        26u
#define DRIVE_MASK_ALL    0x03FFFFFFu
#define BOOTEXEC_BUF_CAP  4096u
#define IO_BUF_CAP        1024u
#define MAX_BOOTEXEC_ENTS 32u

/* Static buffers to stay well under the 64 KiB wasm stack */
static uint8_t  g_bootexec_buf[BOOTEXEC_BUF_CAP];
static uint32_t g_bootexec_len;
static uint8_t  g_bootexec_scratch[BOOTEXEC_BUF_CAP];
static uint8_t  g_io_buf[IO_BUF_CAP];

static uint32_t g_dirty_mask;
static uint32_t g_scheduled_mask;
static uint32_t g_excluded_mask;
static uint32_t g_present_mask;
static uint8_t  g_drive_types[MAX_DRIVES];
static uint8_t  g_drive_fs[MAX_DRIVES];

static uint32_t g_timeout_sec;
static uint32_t g_last_mode;
static uint32_t g_last_error;
static uint32_t g_last_exit_status;
static uint32_t g_parsed_drive_mask;
static int32_t  g_parsed_timeout;
static uint32_t g_skipped_raw_mask;
static uint32_t g_last_checked_dirty_mask;

static uint32_t g_bootexec_entry_count;
static uint32_t g_bootexec_excluded_mask;
static uint32_t g_bootexec_scheduled_mask;
static uint32_t g_bootexec_has_star;

/* Byte helpers without libc memcpy/memset */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t cstr_len(const uint8_t *s) {
    uint32_t n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t is_alpha_ascii(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t is_digit_ascii(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_sep_ascii(uint8_t c) {
    /* chkntfs.cxx: arg_lex.PutSeparators(" \"\t"); */
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' || c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t starts_with_ci(const uint8_t *s, uint32_t slen, const uint8_t *prefix, uint32_t plen) {
    uint32_t i;
    if (slen < plen) {
        return 0u;
    }
    for (i = 0; i < plen; i++) {
        if (to_upper_ascii(s[i]) != to_upper_ascii(prefix[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t popcount26(uint32_t mask) {
    uint32_t m = mask & DRIVE_MASK_ALL;
    uint32_t count = 0;
    while (m != 0u) {
        count += (m & 1u);
        m >>= 1;
    }
    return count;
}

static uint32_t append_bytes(uint8_t *dst, uint32_t *pos, uint32_t cap, const uint8_t *src, uint32_t len) {
    if (*pos + len >= cap) {
        return 0u;
    }
    copy_bytes(dst + *pos, src, len);
    *pos += len;
    return 1u;
}

static uint32_t append_byte(uint8_t *dst, uint32_t *pos, uint32_t cap, uint8_t b) {
    if (*pos + 1u >= cap) {
        return 0u;
    }
    dst[*pos] = b;
    *pos += 1u;
    return 1u;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t *pos, uint32_t cap, const char *s) {
    const uint8_t *p = (const uint8_t *)s;
    return append_bytes(dst, pos, cap, p, cstr_len(p));
}

/* Parse a single drive token: "C:", "c:\", "\??\C:", returns 0..25 or 26 on invalid */
EXPORT uint32_t chkntfs_parse_drive_letter(const uint8_t *buf, uint32_t len) {
    uint32_t i = 0;
    uint32_t start = 0;
    uint32_t rem;
    uint8_t letter;

    if (len == 0u) {
        return MAX_DRIVES;
    }

    /* Check for wildcards (* or ?) anywhere in drive spec */
    for (i = 0; i < len; i++) {
        if (buf[i] == (uint8_t)'*' || buf[i] == (uint8_t)'?') {
            /* Allow exact NT prefix "\??\" */
            if (i == 1u && len >= 6u && buf[0] == (uint8_t)'\\' && buf[1] == (uint8_t)'?' && buf[2] == (uint8_t)'?' && buf[3] == (uint8_t)'\\') {
                continue;
            }
            if (i == 2u && len >= 6u && buf[0] == (uint8_t)'\\' && buf[1] == (uint8_t)'?' && buf[2] == (uint8_t)'?' && buf[3] == (uint8_t)'\\') {
                continue;
            }
            return MAX_DRIVES;
        }
    }

    if (len >= 6u && buf[0] == (uint8_t)'\\' && buf[1] == (uint8_t)'?' && buf[2] == (uint8_t)'?' && buf[3] == (uint8_t)'\\') {
        start = 4u;
    }

    rem = len - start;
    if (rem < 2u || rem > 3u) {
        return MAX_DRIVES;
    }
    if (!is_alpha_ascii(buf[start]) || buf[start + 1u] != (uint8_t)':') {
        return MAX_DRIVES;
    }
    if (rem == 3u && buf[start + 2u] != (uint8_t)'\\') {
        return MAX_DRIVES;
    }

    letter = to_upper_ascii(buf[start]);
    return (uint32_t)(letter - (uint8_t)'A');
}

/*
 * Parse a single REG_MULTI_SZ entry from BootExecute.
 * Recognizes:
 *   "autocheck autochk *"
 *   "autocheck autochk /k:C /k:D *"
 *   "autocheck autochk /m \??\C:"
 *   "autocheck autochk \??\C:"
 */
static uint32_t parse_autochk_entry(const uint8_t *entry, uint32_t len, uint32_t *out_excl, uint32_t *out_sched, uint32_t *out_star) {
    static const uint8_t pfx[] = "autocheck autochk";
    uint32_t pfx_len = 17u;
    uint32_t pos = 0;

    if (!starts_with_ci(entry, len, pfx, pfx_len)) {
        return 0u;
    }
    pos = pfx_len;
    if (pos < len && !is_sep_ascii(entry[pos])) {
        return 0u;
    }

    while (pos < len) {
        uint32_t tok_start;
        uint32_t tok_len;
        while (pos < len && is_sep_ascii(entry[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        tok_start = pos;
        while (pos < len && !is_sep_ascii(entry[pos])) {
            pos++;
        }
        tok_len = pos - tok_start;

        if (tok_len == 1u && entry[tok_start] == (uint8_t)'*') {
            *out_star = 1u;
        } else if (tok_len >= 4u && entry[tok_start] == (uint8_t)'/' &&
                   to_upper_ascii(entry[tok_start + 1u]) == (uint8_t)'K' &&
                   entry[tok_start + 2u] == (uint8_t)':') {
            uint32_t k = tok_start + 3u;
            while (k < tok_start + tok_len) {
                if (is_alpha_ascii(entry[k])) {
                    uint32_t idx = (uint32_t)(to_upper_ascii(entry[k]) - (uint8_t)'A');
                    *out_excl |= (1u << idx);
                }
                k++;
            }
        } else if (tok_len == 2u && entry[tok_start] == (uint8_t)'/' &&
                   to_upper_ascii(entry[tok_start + 1u]) == (uint8_t)'M') {
            /* /m modifier precedes NT volume path; drive token follows */
            continue;
        } else {
            uint32_t idx = chkntfs_parse_drive_letter(entry + tok_start, tok_len);
            if (idx < MAX_DRIVES) {
                *out_sched |= (1u << idx);
            }
        }
    }

    return 1u;
}

static void refresh_bootexec_parsed(void) {
    uint32_t pos = 0;
    uint32_t count = 0;
    uint32_t excl = 0;
    uint32_t sched = 0;
    uint32_t star = 0;

    while (pos < g_bootexec_len && g_bootexec_buf[pos] != 0u) {
        uint32_t start = pos;
        while (pos < g_bootexec_len && g_bootexec_buf[pos] != 0u) {
            pos++;
        }
        if (pos > start) {
            count += parse_autochk_entry(g_bootexec_buf + start, pos - start, &excl, &sched, &star);
        }
        if (pos < g_bootexec_len && g_bootexec_buf[pos] == 0u) {
            pos++;
        }
    }

    g_bootexec_entry_count = count;
    g_bootexec_excluded_mask = excl;
    g_bootexec_scheduled_mask = sched;
    g_bootexec_has_star = star;
}

/* Rebuild g_bootexec_buf to default: "autocheck autochk *\0\0" */
EXPORT uint32_t chkntfs_bootexec_build_default(void) {
    uint32_t pos = 0;
    zero_bytes(g_bootexec_buf, BOOTEXEC_BUF_CAP);
    if (!append_cstr(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, "autocheck autochk *")) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    if (!append_byte(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, 0u)) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    if (!append_byte(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, 0u)) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    g_bootexec_len = pos;
    g_excluded_mask = 0u;
    g_scheduled_mask = 0u;
    refresh_bootexec_parsed();
    return CHKNTFS_OK;
}

/* Rebuild g_bootexec_buf with excluded drives: "autocheck autochk /k:C /k:D *\0\0" */
EXPORT uint32_t chkntfs_bootexec_build_exclude(uint32_t excl_mask) {
    uint32_t pos = 0;
    uint32_t i;
    uint32_t m = excl_mask & DRIVE_MASK_ALL;

    zero_bytes(g_bootexec_buf, BOOTEXEC_BUF_CAP);
    if (!append_cstr(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, "autocheck autochk")) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    for (i = 0; i < MAX_DRIVES; i++) {
        if ((m & (1u << i)) != 0u) {
            uint8_t opt[6];
            opt[0] = (uint8_t)' ';
            opt[1] = (uint8_t)'/';
            opt[2] = (uint8_t)'k';
            opt[3] = (uint8_t)':';
            opt[4] = (uint8_t)((uint8_t)'A' + i);
            opt[5] = 0u;
            if (!append_bytes(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, opt, 5u)) {
                return CHKNTFS_ERR_BUFFER_FULL;
            }
        }
    }
    if (!append_cstr(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, " *")) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    if (!append_byte(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, 0u)) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    if (!append_byte(g_bootexec_buf, &pos, BOOTEXEC_BUF_CAP, 0u)) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    g_bootexec_len = pos;
    g_excluded_mask = m;
    g_scheduled_mask &= ~m;
    refresh_bootexec_parsed();
    return CHKNTFS_OK;
}

/* Remove existing per-drive autochk entry matching drive_idx, preserving all others */
static void bootexec_remove_drive_entry(uint32_t drive_idx) {
    uint32_t pos = 0;
    uint32_t out = 0;
    uint32_t bit = (1u << drive_idx);

    zero_bytes(g_bootexec_scratch, BOOTEXEC_BUF_CAP);

    while (pos < g_bootexec_len && g_bootexec_buf[pos] != 0u) {
        uint32_t start = pos;
        uint32_t elen;
        uint32_t e_excl = 0;
        uint32_t e_sched = 0;
        uint32_t e_star = 0;
        uint32_t matched;

        while (pos < g_bootexec_len && g_bootexec_buf[pos] != 0u) {
            pos++;
        }
        elen = pos - start;
        matched = parse_autochk_entry(g_bootexec_buf + start, elen, &e_excl, &e_sched, &e_star);
        if (!(matched && (e_sched & bit) != 0u && e_star == 0u && e_excl == 0u)) {
            if (out + elen + 2u < BOOTEXEC_BUF_CAP) {
                copy_bytes(g_bootexec_scratch + out, g_bootexec_buf + start, elen);
                out += elen;
                g_bootexec_scratch[out++] = 0u;
            }
        }
        if (pos < g_bootexec_len && g_bootexec_buf[pos] == 0u) {
            pos++;
        }
    }

    g_bootexec_scratch[out++] = 0u;
    copy_bytes(g_bootexec_buf, g_bootexec_scratch, out);
    g_bootexec_len = out;
}

/* Push "autocheck autochk /m \??\X:" to front of BootExecute (AUTOREG::PushEntry) */
static uint32_t bootexec_push_schedule_entry(uint32_t drive_idx) {
    uint32_t out = 0;
    uint8_t line[32];
    uint32_t lpos = 0;
    uint32_t copy_len;

    bootexec_remove_drive_entry(drive_idx);

    zero_bytes(g_bootexec_scratch, BOOTEXEC_BUF_CAP);
    if (!append_cstr(line, &lpos, sizeof(line), "autocheck autochk /m \\??\\")) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    line[lpos++] = (uint8_t)((uint8_t)'A' + drive_idx);
    line[lpos++] = (uint8_t)':';

    if (lpos + 1u + g_bootexec_len >= BOOTEXEC_BUF_CAP) {
        return CHKNTFS_ERR_BUFFER_FULL;
    }
    copy_bytes(g_bootexec_scratch, line, lpos);
    out = lpos;
    g_bootexec_scratch[out++] = 0u;

    copy_len = g_bootexec_len;
    if (copy_len == 0u) {
        g_bootexec_scratch[out++] = 0u;
    } else {
        copy_bytes(g_bootexec_scratch + out, g_bootexec_buf, copy_len);
        out += copy_len;
    }

    copy_bytes(g_bootexec_buf, g_bootexec_scratch, out);
    g_bootexec_len = out;
    g_scheduled_mask |= (1u << drive_idx);
    refresh_bootexec_parsed();
    return CHKNTFS_OK;
}

EXPORT void chkntfs_reset(void) {
    uint32_t i;
    zero_bytes(g_io_buf, IO_BUF_CAP);
    zero_bytes(g_bootexec_scratch, BOOTEXEC_BUF_CAP);
    g_dirty_mask = 0u;
    g_scheduled_mask = 0u;
    g_excluded_mask = 0u;
    g_present_mask = 0u;
    for (i = 0; i < MAX_DRIVES; i++) {
        g_drive_types[i] = (uint8_t)CHKNTFS_DRIVE_UNKNOWN;
        g_drive_fs[i] = (uint8_t)CHKNTFS_FS_OTHER;
    }
    g_timeout_sec = AUTOCHK_TIMEOUT;
    g_last_mode = CHKNTFS_MODE_QUERY;
    g_last_error = CHKNTFS_OK;
    g_last_exit_status = CHKNTFS_EXIT_OK;
    g_parsed_drive_mask = 0u;
    g_parsed_timeout = -1;
    g_skipped_raw_mask = 0u;
    g_last_checked_dirty_mask = 0u;
    (void)chkntfs_bootexec_build_default();
}

EXPORT uint32_t chkntfs_io_ptr(void) {
    return (uint32_t)&g_io_buf[0];
}

EXPORT uint32_t chkntfs_io_size(void) {
    return IO_BUF_CAP;
}

EXPORT uint32_t chkntfs_bootexec_ptr(void) {
    return (uint32_t)&g_bootexec_buf[0];
}

EXPORT uint32_t chkntfs_bootexec_len(void) {
    return g_bootexec_len;
}

EXPORT uint32_t chkntfs_clamp_timeout(uint32_t raw_sec, uint32_t is_negative) {
    if (is_negative != 0u) {
        return 0u;
    }
    if (raw_sec > MAX_AUTOCHK_TIMEOUT_VALUE) {
        return MAX_AUTOCHK_TIMEOUT_VALUE;
    }
    return raw_sec;
}

EXPORT uint32_t chkntfs_validate_timeout(int32_t sec) {
    if (sec < 0 || (uint32_t)sec > MAX_AUTOCHK_TIMEOUT_VALUE) {
        return 0u;
    }
    return 1u;
}

EXPORT uint32_t chkntfs_set_timeout(int32_t sec) {
    if (!chkntfs_validate_timeout(sec)) {
        g_last_error = CHKNTFS_ERR_INVALID_TIMEOUT;
        return CHKNTFS_ERR_INVALID_TIMEOUT;
    }
    g_timeout_sec = (uint32_t)sec;
    g_last_error = CHKNTFS_OK;
    return CHKNTFS_OK;
}

EXPORT uint32_t chkntfs_get_timeout(void) {
    return g_timeout_sec;
}

EXPORT uint32_t chkntfs_set_drive_info(uint32_t drive_idx, uint32_t present, uint32_t drive_type, uint32_t fs_type, uint32_t dirty) {
    uint32_t bit;
    if (drive_idx >= MAX_DRIVES) {
        return CHKNTFS_ERR_BAD_ARG;
    }
    bit = (1u << drive_idx);
    if (present != 0u) {
        g_present_mask |= bit;
        g_drive_types[drive_idx] = (uint8_t)(drive_type & 0xFFu);
        g_drive_fs[drive_idx] = (uint8_t)(fs_type & 0xFFu);
        if (dirty != 0u) {
            g_dirty_mask |= bit;
        } else {
            g_dirty_mask &= ~bit;
        }
    } else {
        g_present_mask &= ~bit;
        g_dirty_mask &= ~bit;
        g_drive_types[drive_idx] = (uint8_t)CHKNTFS_DRIVE_UNKNOWN;
        g_drive_fs[drive_idx] = (uint8_t)CHKNTFS_FS_OTHER;
    }
    return CHKNTFS_OK;
}

EXPORT uint32_t chkntfs_get_dirty_mask(void) {
    return g_dirty_mask;
}

EXPORT uint32_t chkntfs_get_scheduled_mask(void) {
    return g_scheduled_mask;
}

EXPORT uint32_t chkntfs_get_excluded_mask(void) {
    return g_excluded_mask;
}

EXPORT uint32_t chkntfs_get_present_mask(void) {
    return g_present_mask;
}

EXPORT uint32_t chkntfs_get_skipped_raw_mask(void) {
    return g_skipped_raw_mask;
}

EXPORT uint32_t chkntfs_get_last_mode(void) {
    return g_last_mode;
}

EXPORT uint32_t chkntfs_get_last_error(void) {
    return g_last_error;
}

EXPORT uint32_t chkntfs_get_parsed_drive_mask(void) {
    return g_parsed_drive_mask;
}

EXPORT int32_t chkntfs_get_parsed_timeout(void) {
    return g_parsed_timeout;
}

EXPORT uint32_t chkntfs_get_exit_status(void) {
    return g_last_exit_status;
}

EXPORT uint32_t chkntfs_parse_bootexec(const uint8_t *buf, uint32_t len) {
    uint32_t copy_len = len;
    if (copy_len >= BOOTEXEC_BUF_CAP - 1u) {
        copy_len = BOOTEXEC_BUF_CAP - 2u;
    }
    /* Copy via scratch buffer so aliasing buf with g_bootexec_buf is safe */
    zero_bytes(g_bootexec_scratch, BOOTEXEC_BUF_CAP);
    if (copy_len > 0u) {
        copy_bytes(g_bootexec_scratch, buf, copy_len);
    }
    zero_bytes(g_bootexec_buf, BOOTEXEC_BUF_CAP);
    if (copy_len > 0u) {
        copy_bytes(g_bootexec_buf, g_bootexec_scratch, copy_len);
    }
    /* Ensure double NUL termination */
    g_bootexec_buf[copy_len] = 0u;
    g_bootexec_buf[copy_len + 1u] = 0u;
    g_bootexec_len = copy_len + 2u;
    refresh_bootexec_parsed();
    g_excluded_mask = g_bootexec_excluded_mask;
    g_scheduled_mask = g_bootexec_scheduled_mask;
    return g_bootexec_entry_count;
}

EXPORT uint32_t chkntfs_get_bootexec_excluded_mask(void) {
    return g_bootexec_excluded_mask;
}

EXPORT uint32_t chkntfs_get_bootexec_scheduled_mask(void) {
    return g_bootexec_scheduled_mask;
}

EXPORT uint32_t chkntfs_get_bootexec_has_star(void) {
    return g_bootexec_has_star;
}

EXPORT uint32_t chkntfs_popcount26(uint32_t mask) {
    return popcount26(mask);
}

/* Parse signed decimal integer (for /T:<value>) without libc strtol */
static uint32_t parse_i32_decimal(const uint8_t *s, uint32_t len, int32_t *out) {
    uint32_t i = 0;
    uint32_t neg = 0;
    uint32_t acc = 0;
    if (len == 0u) {
        return 0u;
    }
    if (s[0] == (uint8_t)'-') {
        neg = 1u;
        i = 1u;
    } else if (s[0] == (uint8_t)'+') {
        i = 1u;
    }
    if (i >= len) {
        return 0u;
    }
    for (; i < len; i++) {
        uint32_t d;
        if (!is_digit_ascii(s[i])) {
            return 0u;
        }
        d = (uint32_t)(s[i] - (uint8_t)'0');
        /* Saturate above MAX_AUTOCHK_TIMEOUT_VALUE + 1 to avoid overflow */
        if (acc < 100000000u) {
            acc = acc * 10u + d;
        } else {
            acc = 1000000000u;
        }
    }
    if (neg != 0u) {
        if (acc > 2147483647u) {
            *out = -2147483647 - 1;
        } else {
            *out = -(int32_t)acc;
        }
    } else {
        if (acc > 2147483647u) {
            *out = 2147483647;
        } else {
            *out = (int32_t)acc;
        }
    }
    return 1u;
}

/*
 * Parse chkntfs command-line arguments (excluding program name or optional argv[0]).
 * Mirrors CHKNTFS::Initialize() in base/fs/utils/chkntfs/chkntfs.cxx:
 *   /D  restore default
 *   /X  exclude drives
 *   /C  schedule autochk
 *   /T  display countdown time
 *   /T:<n>  set countdown time (0..259200)
 *   /?  display help
 */
EXPORT uint32_t chkntfs_parse_cmdline(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0;
    uint32_t flag_d = 0;
    uint32_t flag_x = 0;
    uint32_t flag_c = 0;
    uint32_t flag_t_display = 0;
    uint32_t flag_t_set = 0;
    uint32_t flag_help = 0;
    int32_t  t_val = -1;
    uint32_t drive_mask = 0;
    uint32_t drive_count = 0;
    uint32_t mode_sum;

    g_last_mode = CHKNTFS_MODE_QUERY;
    g_last_error = CHKNTFS_OK;
    g_parsed_drive_mask = 0u;
    g_parsed_timeout = -1;

    while (pos < len) {
        uint32_t tok_start;
        uint32_t tok_len;
        const uint8_t *tok;

        while (pos < len && is_sep_ascii(buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        tok_start = pos;
        if (buf[pos] == (uint8_t)'"') {
            pos++;
            tok_start = pos;
            while (pos < len && buf[pos] != (uint8_t)'"') {
                pos++;
            }
            tok_len = pos - tok_start;
            if (pos < len && buf[pos] == (uint8_t)'"') {
                pos++;
            }
        } else {
            while (pos < len && !is_sep_ascii(buf[pos])) {
                pos++;
            }
            tok_len = pos - tok_start;
        }

        if (tok_len == 0u) {
            continue;
        }
        tok = buf + tok_start;

        if (tok[0] == (uint8_t)'/') {
            if (tok_len == 2u) {
                uint8_t sw = to_upper_ascii(tok[1]);
                if (sw == (uint8_t)'D') {
                    flag_d = 1u;
                } else if (sw == (uint8_t)'X') {
                    flag_x = 1u;
                } else if (sw == (uint8_t)'C') {
                    flag_c = 1u;
                } else if (sw == (uint8_t)'T') {
                    flag_t_display = 1u;
                } else if (sw == (uint8_t)'?') {
                    flag_help = 1u;
                } else {
                    g_last_error = CHKNTFS_ERR_INVALID_SWITCH;
                    g_last_exit_status = CHKNTFS_EXIT_ERROR;
                    return CHKNTFS_ERR_INVALID_SWITCH;
                }
            } else if (tok_len >= 4u && to_upper_ascii(tok[1]) == (uint8_t)'T' && tok[2] == (uint8_t)':') {
                if (!parse_i32_decimal(tok + 3u, tok_len - 3u, &t_val)) {
                    g_last_error = CHKNTFS_ERR_INVALID_FORMAT;
                    g_last_exit_status = CHKNTFS_EXIT_ERROR;
                    return CHKNTFS_ERR_INVALID_FORMAT;
                }
                flag_t_set = 1u;
            } else {
                g_last_error = CHKNTFS_ERR_INVALID_SWITCH;
                g_last_exit_status = CHKNTFS_EXIT_ERROR;
                return CHKNTFS_ERR_INVALID_SWITCH;
            }
        } else {
            uint32_t j;
            uint32_t has_wildcard = 0u;
            uint32_t d;

            for (j = 0; j < tok_len; j++) {
                if (tok[j] == (uint8_t)'*' || tok[j] == (uint8_t)'?') {
                    has_wildcard = 1u;
                    break;
                }
            }
            if (has_wildcard != 0u) {
                /* Distinguish literal NT prefix \??\ */
                if (!(tok_len >= 6u && tok[0] == (uint8_t)'\\' && tok[1] == (uint8_t)'?' && tok[2] == (uint8_t)'?' && tok[3] == (uint8_t)'\\')) {
                    g_last_error = CHKNTFS_ERR_WILDCARD;
                    g_last_exit_status = CHKNTFS_EXIT_ERROR;
                    return CHKNTFS_ERR_WILDCARD;
                }
            }

            d = chkntfs_parse_drive_letter(tok, tok_len);
            if (d >= MAX_DRIVES) {
                g_last_error = CHKNTFS_ERR_BAD_ARG;
                g_last_exit_status = CHKNTFS_EXIT_ERROR;
                return CHKNTFS_ERR_BAD_ARG;
            }
            drive_mask |= (1u << d);
            drive_count++;
        }
    }

    if (flag_help != 0u) {
        g_last_mode = CHKNTFS_MODE_HELP;
        g_last_error = CHKNTFS_ERR_HELP;
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_ERR_HELP;
    }

    /*
     * Conflict check from chkntfs.cxx line 169:
     *   if (_restore_default + _exclude + _schedule_check + _count_down_time > 1)
     */
    mode_sum = flag_d + flag_x + flag_c + ((flag_t_display != 0u || flag_t_set != 0u) ? 1u : 0u);
    if (mode_sum > 1u) {
        g_last_error = CHKNTFS_ERR_ARGS_CONFLICT;
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_ERR_ARGS_CONFLICT;
    }

    if (drive_count == 0u && !(flag_d != 0u || flag_t_display != 0u || flag_t_set != 0u)) {
        g_last_error = CHKNTFS_ERR_REQUIRES_DRIVE;
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_ERR_REQUIRES_DRIVE;
    }

    if ((flag_d != 0u || flag_t_display != 0u || flag_t_set != 0u) && drive_count > 0u) {
        g_last_error = CHKNTFS_ERR_INVALID_FORMAT;
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_ERR_INVALID_FORMAT;
    }

    if (flag_t_set != 0u && !chkntfs_validate_timeout(t_val)) {
        g_last_error = CHKNTFS_ERR_INVALID_TIMEOUT;
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_ERR_INVALID_TIMEOUT;
    }

    if (flag_d != 0u) {
        g_last_mode = CHKNTFS_MODE_DEFAULT;
    } else if (flag_x != 0u) {
        g_last_mode = CHKNTFS_MODE_EXCLUDE;
    } else if (flag_c != 0u) {
        g_last_mode = CHKNTFS_MODE_SCHEDULE;
    } else if (flag_t_display != 0u) {
        g_last_mode = CHKNTFS_MODE_TIMEOUT_DISPLAY;
    } else if (flag_t_set != 0u) {
        g_last_mode = CHKNTFS_MODE_TIMEOUT_SET;
        g_parsed_timeout = t_val;
    } else {
        g_last_mode = CHKNTFS_MODE_QUERY;
    }

    g_parsed_drive_mask = drive_mask;
    g_last_error = CHKNTFS_OK;
    return CHKNTFS_OK;
}

static uint32_t validate_drives_for_check(uint32_t mask) {
    uint32_t i;
    for (i = 0; i < MAX_DRIVES; i++) {
        if ((mask & (1u << i)) != 0u) {
            uint8_t dt;
            if ((g_present_mask & (1u << i)) == 0u) {
                return CHKNTFS_ERR_DRIVE_REJECTED;
            }
            dt = g_drive_types[i];
            if (dt == (uint8_t)CHKNTFS_DRIVE_UNKNOWN ||
                dt == (uint8_t)CHKNTFS_DRIVE_REMOTE ||
                dt == (uint8_t)CHKNTFS_DRIVE_RAMDISK) {
                return CHKNTFS_ERR_DRIVE_REJECTED;
            }
        }
    }
    return CHKNTFS_OK;
}

/*
 * Execute the last successfully parsed command against drive state and BootExecute.
 * Mirrors CHKNTFS::CheckNtfs() in base/fs/utils/chkntfs/chkntfs.cxx.
 * Returns exit status (0 = OK, 1 = dirty, 2 = error).
 */
EXPORT uint32_t chkntfs_execute_parsed(void) {
    uint32_t i;
    uint32_t err;

    g_skipped_raw_mask = 0u;
    g_last_checked_dirty_mask = 0u;

    if (g_last_error != CHKNTFS_OK) {
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_EXIT_ERROR;
    }

    if (g_last_mode == CHKNTFS_MODE_DEFAULT) {
        err = chkntfs_bootexec_build_default();
        if (err != CHKNTFS_OK) {
            g_last_error = err;
            g_last_exit_status = CHKNTFS_EXIT_ERROR;
            return CHKNTFS_EXIT_ERROR;
        }
        g_last_exit_status = CHKNTFS_EXIT_OK;
        return CHKNTFS_EXIT_OK;
    }

    if (g_last_mode == CHKNTFS_MODE_TIMEOUT_DISPLAY) {
        g_last_exit_status = CHKNTFS_EXIT_OK;
        return CHKNTFS_EXIT_OK;
    }

    if (g_last_mode == CHKNTFS_MODE_TIMEOUT_SET) {
        err = chkntfs_set_timeout(g_parsed_timeout);
        if (err != CHKNTFS_OK) {
            g_last_exit_status = CHKNTFS_EXIT_ERROR;
            return CHKNTFS_EXIT_ERROR;
        }
        g_last_exit_status = CHKNTFS_EXIT_OK;
        return CHKNTFS_EXIT_OK;
    }

    err = validate_drives_for_check(g_parsed_drive_mask);
    if (err != CHKNTFS_OK) {
        g_last_error = err;
        g_last_exit_status = CHKNTFS_EXIT_ERROR;
        return CHKNTFS_EXIT_ERROR;
    }

    if (g_last_mode == CHKNTFS_MODE_EXCLUDE) {
        err = chkntfs_bootexec_build_exclude(g_parsed_drive_mask);
        if (err != CHKNTFS_OK) {
            g_last_error = err;
            g_last_exit_status = CHKNTFS_EXIT_ERROR;
            return CHKNTFS_EXIT_ERROR;
        }
        g_last_exit_status = CHKNTFS_EXIT_OK;
        return CHKNTFS_EXIT_OK;
    }

    if (g_last_mode == CHKNTFS_MODE_SCHEDULE) {
        for (i = 0; i < MAX_DRIVES; i++) {
            uint32_t bit = (1u << i);
            if ((g_parsed_drive_mask & bit) != 0u) {
                uint8_t fs = g_drive_fs[i];
                /* chkntfs.cxx: only NTFS, FAT, FAT32 are scheduled; others skipped */
                if (fs == (uint8_t)CHKNTFS_FS_NTFS ||
                    fs == (uint8_t)CHKNTFS_FS_FAT ||
                    fs == (uint8_t)CHKNTFS_FS_FAT32) {
                    err = bootexec_push_schedule_entry(i);
                    if (err != CHKNTFS_OK) {
                        g_last_error = err;
                        g_last_exit_status = CHKNTFS_EXIT_ERROR;
                        return CHKNTFS_EXIT_ERROR;
                    }
                } else {
                    g_skipped_raw_mask |= bit;
                }
            }
        }
        g_last_exit_status = CHKNTFS_EXIT_OK;
        return CHKNTFS_EXIT_OK;
    }

    /* Default query mode: check dirty bit on each specified drive */
    g_last_exit_status = CHKNTFS_EXIT_OK;
    for (i = 0; i < MAX_DRIVES; i++) {
        uint32_t bit = (1u << i);
        if ((g_parsed_drive_mask & bit) != 0u) {
            if ((g_dirty_mask & bit) != 0u) {
                g_last_checked_dirty_mask |= bit;
                g_last_exit_status = CHKNTFS_EXIT_DIRTY;
            }
        }
    }
    return g_last_exit_status;
}

EXPORT uint32_t chkntfs_get_stats(uint32_t which) {
    switch (which) {
        case 0u: return popcount26(g_dirty_mask);
        case 1u: return popcount26(g_scheduled_mask);
        case 2u: return popcount26(g_excluded_mask);
        case 3u: return popcount26(g_present_mask);
        case 4u: return g_bootexec_entry_count;
        case 5u: return g_timeout_sec;
        case 6u: return g_last_exit_status;
        case 7u: return g_last_error;
        case 8u: return g_last_checked_dirty_mask;
        default: return 0u;
    }
}
