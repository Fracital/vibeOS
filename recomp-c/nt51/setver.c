/*
 * Windows XP SP1 DOS SETVER core port to freestanding C -> WASM.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/dos/v86/cmd/setver/:
 *   - setver.h : MAX_NAME_LEN (13), MAX_ENTRY_SIZE (17), MAX_PATH_LEN (68),
 *                MAX_VERSION (0x0a00), MIN_VERSION (0x020b), BUF_LEN (4096),
 *                VERSION_COLUMN (16), SIGNATURE_STR ("PCMN"), S_* error codes,
 *                DO_* function codes, HELP_SWITCH ("?"), DEL_SWITCH ("DELETE"),
 *                QUIET_SWITCH ("QUIET"), SWITCH_CHAR ('/').
 *   - setver.c : Binary table layout (1B len + uppercase name + 1B major + 1B minor,
 *                0x00 terminator), MatchFile, IsValidEntry, GetNextFree,
 *                DeleteEntry (always before AddEntry), AddEntry.
 *   - parse.c  : ParseVersion, IsDigitStr, SkipLeadingChr, MatchSwitch,
 *                IsValidFileName, IsReservedName, IsWildCards, IsValidFileChr,
 *                RemoveTrailing.
 *
 * ABI notes:
 *   - Exported integer params use uint8_t/uint32_t (no signed char / signext i8).
 *   - Table and scratch buffers are static (64 KiB wasm32 stack limit).
 *   - Byte loops avoid libc memcpy/memset imports.
 *   - Pure 32-bit arithmetic avoids __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* setver.h constants */
#define SETVER_MAX_NAME_LEN    13u   /* setver.h: MAX_NAME_LEN (12 chars + NUL) */
#define SETVER_MAX_FNAME_BYTES 12u   /* 8.3 name max bytes on disk */
#define SETVER_MAX_ENTRY_SIZE  17u   /* setver.h: MAX_NAME_LEN + 1 + 2 + 1 */
#define SETVER_MAX_PATH_LEN    68u   /* setver.h: MAX_PATH_LEN */
#define SETVER_VERSION_COLUMN  16u   /* setver.h: VERSION_COLUMN */
#define SETVER_BUF_LEN         4096u /* setver.h: BUF_LEN */

#define SETVER_MAX_VERSION     0x0A00u /* setver.h: MAX_VERSION (exclusive, max 9.99) */
#define SETVER_MIN_VERSION_NT  0x020Bu /* setver.h: MIN_VERSION (2.11) */
#define SETVER_MIN_MAJOR       2u
#define SETVER_MAX_MAJOR       9u
#define SETVER_MAX_MINOR       99u

#define SETVER_SWITCH_CHAR     ((uint8_t)'/')

/* setver.h return codes */
#define SETVER_S_OK              0
#define SETVER_S_ERROR          (-1)
#define SETVER_S_INVALID_SWITCH (-1)
#define SETVER_S_INVALID_FNAME  (-2)
#define SETVER_S_MEMORY_ERROR   (-3)
#define SETVER_S_BAD_VERSION    (-4)
#define SETVER_S_NOT_FOUND      (-5)
#define SETVER_S_NO_ROOM        (-13)
#define SETVER_S_CORRUPT_TABLE  (-11)

/* setver.h DO_* command codes */
#define SETVER_DO_LIST         1u
#define SETVER_DO_ADD_FILE     2u
#define SETVER_DO_DELETE       3u
#define SETVER_DO_HELP         4u
#define SETVER_DO_QUIET        5u

#define SETVER_ERR_SENTINEL    0xFFFFFFFFu

/* Static table buffer (setver.c: LieBuffer) and host I/O scratch buffer. */
static uint8_t g_table[SETVER_BUF_LEN];
static uint8_t g_io_buf[SETVER_BUF_LEN];
static uint8_t g_tmp_table[SETVER_BUF_LEN];

/* parse.c: IsReservedName apszRes[] */
static const char *const g_reserved_names[] = {
    "AUX", "CLOCK$", "COM1", "COM2", "COM3", "COM4",
    "CON", "LPT", "LPT1", "LPT2", "LPT3", "LST", "NUL", "PRN"
};
#define SETVER_RESERVED_COUNT 14u

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void move_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (dst == src || len == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < len; i++) {
            dst[i] = src[i];
        }
    } else {
        for (i = len; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

static uint8_t ascii_upper(uint8_t ch) {
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
        return (uint8_t)(ch - 32u);
    }
    return ch;
}

static uint32_t ascii_isdigit(uint8_t ch) {
    return (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t eq_ascii_ci(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (ascii_upper(a[i]) != ascii_upper(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

/* Trim trailing '.' characters (parse.c: RemoveTrailing). */
static uint32_t trim_trailing_dots(const uint8_t *name, uint32_t len) {
    while (len > 0u && name[len - 1u] == (uint8_t)'.') {
        len--;
    }
    return len;
}

/* setver.c: IsValidEntry against a bounded buffer. */
static uint32_t is_valid_entry_at(const uint8_t *buf, uint32_t buf_len, uint32_t off) {
    uint32_t name_len;
    if (buf == (const uint8_t *)0 || off >= buf_len) {
        return 0u;
    }
    name_len = (uint32_t)buf[off];
    if (name_len == 0u || name_len >= SETVER_MAX_NAME_LEN) {
        return 0u;
    }
    /* Entry occupies [off, off + name_len + 3); keep room for at least 1 terminator byte. */
    if (off + name_len + 3u > buf_len) {
        return 0u;
    }
    return 1u;
}

/* Return offset of matching entry (case-insensitive), SETVER_BUF_LEN if not found,
 * or SETVER_ERR_SENTINEL if table is corrupt. */
static uint32_t find_entry_offset(const uint8_t *buf, uint32_t buf_len,
                                  const uint8_t *name, uint32_t name_len) {
    uint32_t off = 0u;
    while (off < buf_len && buf[off] != 0u) {
        uint32_t elen;
        if (!is_valid_entry_at(buf, buf_len, off)) {
            return SETVER_ERR_SENTINEL;
        }
        elen = (uint32_t)buf[off];
        if (elen == name_len && eq_ascii_ci(buf + off + 1u, name, elen)) {
            return off;
        }
        off += elen + 3u;
    }
    return SETVER_BUF_LEN;
}

/* Return byte offset of terminating 0x00, or SETVER_ERR_SENTINEL if corrupt/no terminator. */
static uint32_t find_table_end(const uint8_t *buf, uint32_t buf_len) {
    uint32_t off = 0u;
    while (off < buf_len) {
        if (buf[off] == 0u) {
            return off;
        }
        if (!is_valid_entry_at(buf, buf_len, off)) {
            return SETVER_ERR_SENTINEL;
        }
        off += (uint32_t)buf[off] + 3u;
    }
    return SETVER_ERR_SENTINEL;
}

/* Exported scratch buffer helpers */
WASM_EXPORT uint8_t *setver_get_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t setver_get_buf_size(void) {
    return SETVER_BUF_LEN;
}

/* parse.c: IsValidFileChr plus control-char and backslash rejection */
WASM_EXPORT uint32_t setver_is_valid_filename_char(uint32_t ch) {
    uint8_t c = (uint8_t)(ch & 0xFFu);
    if (c < 0x20u || c == 0x7Fu) {
        return 0u;
    }
    switch (c) {
        case ' ':
        case '\t':
        case '/':
        case '\\':
        case ':':
        case ';':
        case '=':
        case '<':
        case '>':
        case '|':
        case '*':
        case '?':
            return 0u;
        default:
            return 1u;
    }
}

/* parse.c: IsWildCards */
WASM_EXPORT uint32_t setver_is_wildcard(const uint8_t *name, uint32_t len) {
    uint32_t i;
    if (name == (const uint8_t *)0) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (name[i] == (uint8_t)'*' || name[i] == (uint8_t)'?') {
            return 1u;
        }
    }
    return 0u;
}

/* parse.c: IsReservedName (checks base name before first '.') */
WASM_EXPORT uint32_t setver_is_reserved_name(const uint8_t *name, uint32_t len) {
    uint32_t base_len = 0u;
    uint32_t i;
    if (name == (const uint8_t *)0 || len == 0u) {
        return 0u;
    }
    while (base_len < len && name[base_len] != (uint8_t)'.') {
        base_len++;
    }
    for (i = 0u; i < SETVER_RESERVED_COUNT; i++) {
        const char *res = g_reserved_names[i];
        uint32_t rlen = cstr_len(res);
        if (rlen == base_len && eq_ascii_ci(name, (const uint8_t *)res, rlen)) {
            return 1u;
        }
    }
    return 0u;
}

/* parse.c: IsValidFileName (8.3 executable filename validator) */
WASM_EXPORT uint32_t setver_validate_filename(const uint8_t *name, uint32_t len) {
    uint32_t i;
    uint32_t dot_pos = SETVER_ERR_SENTINEL;
    uint32_t trimmed;

    if (name == (const uint8_t *)0 || len == 0u) {
        return 0u;
    }
    trimmed = trim_trailing_dots(name, len);
    if (trimmed == 0u || trimmed > SETVER_MAX_FNAME_BYTES) {
        return 0u;
    }
    for (i = 0u; i < trimmed; i++) {
        uint8_t c = name[i];
        if (!setver_is_valid_filename_char((uint32_t)c)) {
            return 0u;
        }
        if (c == (uint8_t)'.') {
            if (dot_pos != SETVER_ERR_SENTINEL) {
                return 0u;
            }
            dot_pos = i;
        }
    }
    if (setver_is_reserved_name(name, trimmed)) {
        return 0u;
    }
    if (dot_pos != SETVER_ERR_SENTINEL) {
        uint32_t base_len = dot_pos;
        uint32_t ext_len = trimmed - dot_pos - 1u;
        if (base_len == 0u || base_len > 8u || ext_len > 3u) {
            return 0u;
        }
    } else if (trimmed > 8u) {
        return 0u;
    }
    return 1u;
}

/* Version validators */
WASM_EXPORT uint32_t setver_is_valid_version(uint32_t major, uint32_t minor) {
    if (major < SETVER_MIN_MAJOR || major > SETVER_MAX_MAJOR) {
        return 0u;
    }
    if (minor > SETVER_MAX_MINOR) {
        return 0u;
    }
    return 1u;
}

/* Enforces setver.h MIN_VERSION (0x020b, 2.11) and MAX_VERSION (0x0a00, exclusive). */
WASM_EXPORT uint32_t setver_is_valid_version_nt51(uint32_t major, uint32_t minor) {
    uint32_t packed;
    if (major > SETVER_MAX_MAJOR || minor > SETVER_MAX_MINOR) {
        return 0u;
    }
    packed = (major << 8) | minor;
    if (packed < SETVER_MIN_VERSION_NT || packed >= SETVER_MAX_VERSION) {
        return 0u;
    }
    return 1u;
}

/* parse.c: ParseVersion -> (major << 8) | minor for major 2..9, minor 0..99, else 0. */
WASM_EXPORT uint32_t setver_parse_version(const uint8_t *str, uint32_t len) {
    uint32_t i;
    uint32_t dot_pos = SETVER_ERR_SENTINEL;
    uint32_t maj_start = 0u;
    uint32_t maj_end;
    uint32_t maj_digits;
    uint32_t major = 0u;
    uint32_t minor = 0u;

    if (str == (const uint8_t *)0 || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (str[i] == (uint8_t)'.') {
            if (dot_pos != SETVER_ERR_SENTINEL) {
                return 0u;
            }
            dot_pos = i;
        }
    }
    maj_end = (dot_pos == SETVER_ERR_SENTINEL) ? len : dot_pos;
    if (maj_end == 0u) {
        return 0u;
    }
    for (i = 0u; i < maj_end; i++) {
        if (!ascii_isdigit(str[i])) {
            return 0u;
        }
    }
    /* parse.c: SkipLeadingChr(szDosVer, '0') */
    while (maj_start < maj_end && str[maj_start] == (uint8_t)'0') {
        maj_start++;
    }
    maj_digits = maj_end - maj_start;
    if (maj_digits > 2u) {
        return 0u;
    }
    for (i = maj_start; i < maj_end; i++) {
        major = major * 10u + (uint32_t)(str[i] - (uint8_t)'0');
    }

    if (dot_pos != SETVER_ERR_SENTINEL) {
        uint32_t min_start = dot_pos + 1u;
        uint32_t min_len = len - min_start;
        if (min_len > 2u) {
            return 0u;
        }
        for (i = min_start; i < len; i++) {
            if (!ascii_isdigit(str[i])) {
                return 0u;
            }
            minor = minor * 10u + (uint32_t)(str[i] - (uint8_t)'0');
        }
        /* parse.c: convert single minor digit .x to .x0 */
        if (min_len == 1u) {
            minor *= 10u;
        }
    }

    if (!setver_is_valid_version(major, minor)) {
        return 0u;
    }
    return (major << 8) | minor;
}

/* NT 5.1 strict range variant (MIN_VERSION 0x020b .. < MAX_VERSION 0x0a00). */
WASM_EXPORT uint32_t setver_parse_version_nt51(const uint8_t *str, uint32_t len) {
    uint32_t packed = setver_parse_version(str, len);
    if (packed == 0u) {
        return 0u;
    }
    if (packed < SETVER_MIN_VERSION_NT || packed >= SETVER_MAX_VERSION) {
        return 0u;
    }
    return packed;
}

/* parse.c: MatchSwitch (leading '/', at least 1 char, prefix match, case-insensitive) */
WASM_EXPORT uint32_t setver_match_switch(const uint8_t *parm, uint32_t parm_len,
                                         const uint8_t *sw, uint32_t sw_len) {
    uint32_t i;
    if (parm == (const uint8_t *)0 || sw == (const uint8_t *)0) {
        return 0u;
    }
    if (parm_len < 2u || parm[0] != SETVER_SWITCH_CHAR) {
        return 0u;
    }
    if (parm_len - 1u > sw_len) {
        return 0u;
    }
    for (i = 0u; i < parm_len - 1u; i++) {
        if (ascii_upper(parm[i + 1u]) != ascii_upper(sw[i])) {
            return 0u;
        }
    }
    return 1u;
}

/* Returns 0 if not a switch, DO_HELP/DO_DELETE/DO_QUIET if recognized, or 0xFFFFFFFFu if invalid. */
WASM_EXPORT uint32_t setver_parse_switch_code(const uint8_t *parm, uint32_t parm_len) {
    if (parm == (const uint8_t *)0 || parm_len == 0u || parm[0] != SETVER_SWITCH_CHAR) {
        return 0u;
    }
    if (setver_match_switch(parm, parm_len, (const uint8_t *)"?", 1u)) {
        return SETVER_DO_HELP;
    }
    if (setver_match_switch(parm, parm_len, (const uint8_t *)"DELETE", 6u)) {
        return SETVER_DO_DELETE;
    }
    if (setver_match_switch(parm, parm_len, (const uint8_t *)"QUIET", 5u)) {
        return SETVER_DO_QUIET;
    }
    return SETVER_ERR_SENTINEL;
}

/* Binary table entry codec: [len][UPPER_NAME...][major][minor]
 * Returns total bytes written (name_len + 3), or 0 on invalid input / insufficient capacity. */
WASM_EXPORT uint32_t setver_encode_entry(uint8_t *out, uint32_t out_cap,
                                         const uint8_t *name, uint32_t name_len,
                                         uint32_t major, uint32_t minor) {
    uint32_t trimmed;
    uint32_t total;
    uint32_t i;

    if (out == (uint8_t *)0 || name == (const uint8_t *)0) {
        return 0u;
    }
    trimmed = trim_trailing_dots(name, name_len);
    if (!setver_validate_filename(name, trimmed)) {
        return 0u;
    }
    if (!setver_is_valid_version(major, minor)) {
        return 0u;
    }
    total = trimmed + 3u;
    if (out_cap < total) {
        return 0u;
    }
    out[0] = (uint8_t)trimmed;
    for (i = 0u; i < trimmed; i++) {
        out[1u + i] = ascii_upper(name[i]);
    }
    out[1u + trimmed] = (uint8_t)major;
    out[2u + trimmed] = (uint8_t)minor;
    return total;
}

/* Decode one entry at buf[offset].
 * Returns name_len (1..12) on success, 0 on 0x00 terminator, or 0xFFFFFFFFu on error/corruption.
 * ver_out (if non-null) receives [major, minor]. */
WASM_EXPORT uint32_t setver_decode_entry(const uint8_t *buf, uint32_t buf_len, uint32_t offset,
                                         uint8_t *name_out, uint32_t name_cap,
                                         uint8_t *ver_out) {
    uint32_t name_len;
    if (buf == (const uint8_t *)0 || offset >= buf_len) {
        return SETVER_ERR_SENTINEL;
    }
    name_len = (uint32_t)buf[offset];
    if (name_len == 0u) {
        return 0u;
    }
    if (!is_valid_entry_at(buf, buf_len, offset)) {
        return SETVER_ERR_SENTINEL;
    }
    if (name_out != (uint8_t *)0) {
        if (name_cap < name_len) {
            return SETVER_ERR_SENTINEL;
        }
        copy_bytes(name_out, buf + offset + 1u, name_len);
    }
    if (ver_out != (uint8_t *)0) {
        ver_out[0] = buf[offset + 1u + name_len];
        ver_out[1] = buf[offset + 2u + name_len];
    }
    return name_len;
}

/* Walk to next entry offset.
 * Returns next offset, 0 if buf[offset] == 0x00 (end of table), or 0xFFFFFFFFu if corrupt. */
WASM_EXPORT uint32_t setver_walk_next(const uint8_t *buf, uint32_t buf_len, uint32_t offset) {
    uint32_t name_len;
    if (buf == (const uint8_t *)0 || offset >= buf_len) {
        return SETVER_ERR_SENTINEL;
    }
    name_len = (uint32_t)buf[offset];
    if (name_len == 0u) {
        return 0u;
    }
    if (!is_valid_entry_at(buf, buf_len, offset)) {
        return SETVER_ERR_SENTINEL;
    }
    return offset + name_len + 3u;
}

/* In-memory SETVER table operations (setver.c: LieBuffer). */
WASM_EXPORT void setver_table_reset(void) {
    zero_bytes(g_table, SETVER_BUF_LEN);
}

WASM_EXPORT uint32_t setver_table_capacity(void) {
    return SETVER_BUF_LEN;
}

WASM_EXPORT uint32_t setver_table_count(void) {
    uint32_t off = 0u;
    uint32_t count = 0u;
    while (off < SETVER_BUF_LEN && g_table[off] != 0u) {
        if (!is_valid_entry_at(g_table, SETVER_BUF_LEN, off)) {
            return 0u;
        }
        off += (uint32_t)g_table[off] + 3u;
        count++;
    }
    return count;
}

WASM_EXPORT uint32_t setver_table_used_bytes(void) {
    uint32_t end = find_table_end(g_table, SETVER_BUF_LEN);
    if (end == SETVER_ERR_SENTINEL) {
        return 0u;
    }
    return end;
}

/* Case-insensitive lookup -> (major << 8) | minor, or 0 if not found. */
WASM_EXPORT uint32_t setver_table_lookup(const uint8_t *name, uint32_t name_len) {
    uint32_t trimmed;
    uint32_t off;
    if (name == (const uint8_t *)0 || name_len == 0u) {
        return 0u;
    }
    trimmed = trim_trailing_dots(name, name_len);
    if (trimmed == 0u || trimmed > SETVER_MAX_FNAME_BYTES) {
        return 0u;
    }
    off = find_entry_offset(g_table, SETVER_BUF_LEN, name, trimmed);
    if (off >= SETVER_BUF_LEN) {
        return 0u;
    }
    return ((uint32_t)g_table[off + 1u + trimmed] << 8) |
           (uint32_t)g_table[off + 2u + trimmed];
}

/* setver.c: DeleteEntry (case-insensitive, removes all matching entries). */
WASM_EXPORT int32_t setver_table_delete(const uint8_t *name, uint32_t name_len) {
    uint32_t trimmed;
    uint32_t found = 0u;
    uint32_t end;

    if (name == (const uint8_t *)0 || name_len == 0u) {
        return SETVER_S_INVALID_FNAME;
    }
    trimmed = trim_trailing_dots(name, name_len);
    if (!setver_validate_filename(name, trimmed)) {
        return SETVER_S_INVALID_FNAME;
    }
    end = find_table_end(g_table, SETVER_BUF_LEN);
    if (end == SETVER_ERR_SENTINEL) {
        return SETVER_S_CORRUPT_TABLE;
    }

    for (;;) {
        uint32_t off = find_entry_offset(g_table, SETVER_BUF_LEN, name, trimmed);
        uint32_t entry_len;
        uint32_t tail_len;
        if (off == SETVER_ERR_SENTINEL) {
            return SETVER_S_CORRUPT_TABLE;
        }
        if (off == SETVER_BUF_LEN) {
            break;
        }
        entry_len = (uint32_t)g_table[off] + 3u;
        tail_len = end - (off + entry_len);
        move_bytes(g_table + off, g_table + off + entry_len, tail_len);
        end -= entry_len;
        zero_bytes(g_table + end, entry_len);
        found = 1u;
    }
    return found ? SETVER_S_OK : SETVER_S_NOT_FOUND;
}

/* setver.c: DoFunction always deletes existing entry before AddEntry.
 * Checks available space before deleting so S_NO_ROOM leaves table intact. */
WASM_EXPORT int32_t setver_table_add(const uint8_t *name, uint32_t name_len,
                                     uint32_t major, uint32_t minor) {
    uint32_t trimmed;
    uint32_t new_len;
    uint32_t end;
    uint32_t existing_off;
    uint32_t existing_len = 0u;
    uint32_t i;

    if (name == (const uint8_t *)0 || name_len == 0u) {
        return SETVER_S_INVALID_FNAME;
    }
    trimmed = trim_trailing_dots(name, name_len);
    if (!setver_validate_filename(name, trimmed)) {
        return SETVER_S_INVALID_FNAME;
    }
    if (!setver_is_valid_version(major, minor)) {
        return SETVER_S_BAD_VERSION;
    }
    end = find_table_end(g_table, SETVER_BUF_LEN);
    if (end == SETVER_ERR_SENTINEL) {
        return SETVER_S_CORRUPT_TABLE;
    }
    existing_off = find_entry_offset(g_table, SETVER_BUF_LEN, name, trimmed);
    if (existing_off == SETVER_ERR_SENTINEL) {
        return SETVER_S_CORRUPT_TABLE;
    }
    if (existing_off < SETVER_BUF_LEN) {
        existing_len = (uint32_t)g_table[existing_off] + 3u;
    }
    new_len = trimmed + 3u;
    /* Reserve 1 byte at end for the 0x00 table terminator. */
    if ((end - existing_len) + new_len + 1u > SETVER_BUF_LEN) {
        return SETVER_S_NO_ROOM;
    }
    if (existing_off < SETVER_BUF_LEN) {
        (void)setver_table_delete(name, trimmed);
        end = find_table_end(g_table, SETVER_BUF_LEN);
        if (end == SETVER_ERR_SENTINEL) {
            return SETVER_S_CORRUPT_TABLE;
        }
    }
    g_table[end] = (uint8_t)trimmed;
    for (i = 0u; i < trimmed; i++) {
        g_table[end + 1u + i] = ascii_upper(name[i]);
    }
    g_table[end + 1u + trimmed] = (uint8_t)major;
    g_table[end + 2u + trimmed] = (uint8_t)minor;
    g_table[end + new_len] = 0u;
    return SETVER_S_OK;
}

/* Enumerate entry by 0-based index. Returns name_len (1..12) or 0 if out of range. */
WASM_EXPORT uint32_t setver_table_get_entry(uint32_t index,
                                            uint8_t *name_out, uint32_t name_cap,
                                            uint8_t *ver_out) {
    uint32_t off = 0u;
    uint32_t cur = 0u;
    while (off < SETVER_BUF_LEN && g_table[off] != 0u) {
        uint32_t elen;
        if (!is_valid_entry_at(g_table, SETVER_BUF_LEN, off)) {
            return 0u;
        }
        elen = (uint32_t)g_table[off];
        if (cur == index) {
            if (name_out != (uint8_t *)0) {
                if (name_cap < elen) {
                    return 0u;
                }
                copy_bytes(name_out, g_table + off + 1u, elen);
            }
            if (ver_out != (uint8_t *)0) {
                ver_out[0] = g_table[off + 1u + elen];
                ver_out[1] = g_table[off + 2u + elen];
            }
            return elen;
        }
        off += elen + 3u;
        cur++;
    }
    return 0u;
}

/* Serialize active entries plus trailing 0x00 terminator.
 * Returns total bytes written (end + 1), or 0 on error / insufficient capacity. */
WASM_EXPORT uint32_t setver_table_serialize(uint8_t *out, uint32_t out_cap) {
    uint32_t end;
    uint32_t total;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    end = find_table_end(g_table, SETVER_BUF_LEN);
    if (end == SETVER_ERR_SENTINEL) {
        return 0u;
    }
    total = end + 1u;
    if (out_cap < total) {
        return 0u;
    }
    if (end > 0u) {
        copy_bytes(out, g_table, end);
    }
    out[end] = 0u;
    return total;
}

/* Validate and load binary table bytes atomically.
 * Requires a terminating 0x00 byte within in_len. */
WASM_EXPORT int32_t setver_table_deserialize(const uint8_t *in, uint32_t in_len) {
    uint32_t off = 0u;
    uint32_t found_end = 0u;

    if (in == (const uint8_t *)0 || in_len == 0u) {
        return SETVER_S_CORRUPT_TABLE;
    }
    if (in_len > SETVER_BUF_LEN) {
        return SETVER_S_NO_ROOM;
    }
    while (off < in_len) {
        uint32_t elen;
        uint32_t maj;
        uint32_t min;
        if (in[off] == 0u) {
            found_end = 1u;
            break;
        }
        if (!is_valid_entry_at(in, in_len, off)) {
            return SETVER_S_CORRUPT_TABLE;
        }
        elen = (uint32_t)in[off];
        if (!setver_validate_filename(in + off + 1u, elen)) {
            return SETVER_S_CORRUPT_TABLE;
        }
        maj = (uint32_t)in[off + 1u + elen];
        min = (uint32_t)in[off + 2u + elen];
        if (!setver_is_valid_version(maj, min)) {
            return SETVER_S_CORRUPT_TABLE;
        }
        off += elen + 3u;
    }
    if (!found_end) {
        return SETVER_S_CORRUPT_TABLE;
    }
    zero_bytes(g_tmp_table, SETVER_BUF_LEN);
    if (off > 0u) {
        uint32_t i;
        copy_bytes(g_tmp_table, in, off);
        /* Normalize entry names to uppercase in memory. */
        i = 0u;
        while (i < off) {
            uint32_t j;
            uint32_t elen = (uint32_t)g_tmp_table[i];
            for (j = 0u; j < elen; j++) {
                g_tmp_table[i + 1u + j] = ascii_upper(g_tmp_table[i + 1u + j]);
            }
            i += elen + 3u;
        }
    }
    copy_bytes(g_table, g_tmp_table, SETVER_BUF_LEN);
    return SETVER_S_OK;
}
