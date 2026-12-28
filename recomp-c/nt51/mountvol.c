/*
 * Standalone freestanding C -> WASM port of NT 5.1 mountvol.exe parser,
 * switch dispatcher, \\?\Volume{GUID}\ validator/formatter, trailing-backslash
 * path normalizer, and mount-point state table.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/mountvol/mountvol.c
 *   base/fs/utils/mountvol/msg.mc
 *   base/fs/utils/mountvol/sources
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 constants referenced in base/fs/utils/mountvol/mountvol.c */
#define MAX_PATH                        260u
#define ERROR_SUCCESS                   0u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_DIR_NOT_EMPTY             145u
#define ERROR_MORE_DATA                 234u

/* DefineDosDevice flags referenced in mountvol.c */
#define DDD_RAW_TARGET_PATH             0x00000001u
#define DDD_REMOVE_DEFINITION           0x00000002u

/* Message IDs matching base/fs/utils/mountvol/msg.mc */
#define MOUNTVOL_USAGE1                 1u
#define MOUNTVOL_USAGE1_IA64            2u
#define MOUNTVOL_USAGE2                 3u
#define MOUNTVOL_USAGE2_IA64            4u
#define MOUNTVOL_START_OF_LIST          5u
#define MOUNTVOL_MOUNT_POINT            6u
#define MOUNTVOL_VOLUME_NAME            7u
#define MOUNTVOL_NEWLINE                8u
#define MOUNTVOL_NO_MOUNT_POINTS        9u
#define MOUNTVOL_EFI                    10u

/* Switch flag bits. /D, /L, /S come directly from NT 5.1 mountvol.c lines 273-283.
 * /P, /R, /N, /E are extended mountvol switches accepted by the parser. */
#define MOUNTVOL_FLAG_DELETE            0x00000001u  /* /D (NT 5.1) */
#define MOUNTVOL_FLAG_LIST              0x00000002u  /* /L (NT 5.1) */
#define MOUNTVOL_FLAG_SYS_PARTITION     0x00000004u  /* /S (NT 5.1 IA64) */
#define MOUNTVOL_FLAG_DISMOUNT          0x00000008u  /* /P (extended) */
#define MOUNTVOL_FLAG_REMOVE_UNUSED     0x00000010u  /* /R (extended) */
#define MOUNTVOL_FLAG_DISABLE_AUTO      0x00000020u  /* /N (extended) */
#define MOUNTVOL_FLAG_ENABLE_AUTO       0x00000040u  /* /E (extended) */

/* Parsed action codes */
#define MOUNTVOL_ACTION_LIST_ALL        0u
#define MOUNTVOL_ACTION_MOUNT           1u
#define MOUNTVOL_ACTION_DELETE          2u
#define MOUNTVOL_ACTION_LIST_POINT      3u
#define MOUNTVOL_ACTION_SET_EFI         4u
#define MOUNTVOL_ACTION_DISMOUNT        5u
#define MOUNTVOL_ACTION_REMOVE_UNUSED   6u
#define MOUNTVOL_ACTION_DISABLE_AUTO    7u
#define MOUNTVOL_ACTION_ENABLE_AUTO     8u
#define MOUNTVOL_ACTION_INVALID         9u

/* Volume GUID path format: \\?\Volume{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}\ */
#define VOLUME_GUID_PREFIX_LEN          11u
#define VOLUME_GUID_BODY_LEN            36u
#define VOLUME_GUID_NO_SLASH_LEN        48u
#define VOLUME_GUID_WITH_SLASH_LEN      49u

#define MOUNTVOL_INPUT_CAP              1024u
#define MOUNTVOL_OUTPUT_CAP             2048u
#define MOUNTVOL_DIR_CAP                MAX_PATH
#define MOUNTVOL_VOL_CAP                64u
#define MOUNTVOL_GUID_RAW_CAP           16u
#define MOUNTVOL_MAX_ENTRIES            32u

struct mount_entry {
    uint8_t used;
    uint8_t is_drive_letter;
    uint8_t is_system_partition;
    uint8_t is_dismounted;
    uint32_t dir_len;
    uint32_t vol_len;
    uint8_t dir_path[MOUNTVOL_DIR_CAP];
    uint8_t vol_name[MOUNTVOL_VOL_CAP];
};

/* Static buffers keep WASM stack usage well below 64 KiB. */
static uint8_t g_input_buf[MOUNTVOL_INPUT_CAP];
static uint8_t g_output_buf[MOUNTVOL_OUTPUT_CAP];
static uint8_t g_dir_buf[MOUNTVOL_DIR_CAP];
static uint8_t g_vol_buf[MOUNTVOL_VOL_CAP];
static uint8_t g_tmp_buf[MOUNTVOL_DIR_CAP];
static uint8_t g_guid_buf[MOUNTVOL_GUID_RAW_CAP];
static struct mount_entry g_table[MOUNTVOL_MAX_ENTRIES];

static uint32_t g_dir_len;
static uint32_t g_vol_len;
static uint32_t g_output_len;
static uint32_t g_switch_flags;
static uint32_t g_last_action;
static uint32_t g_last_error;
static uint32_t g_last_message_id;
static uint32_t g_automount_enabled = 1u;

/* Telemetry and state counters */
static uint32_t g_stat_parses;
static uint32_t g_stat_mounts;
static uint32_t g_stat_deletes;
static uint32_t g_stat_lookups;
static uint32_t g_stat_efi_sets;
static uint32_t g_stat_dismounts;
static uint32_t g_stat_valid_guids;
static uint32_t g_stat_invalid_guids;
static uint32_t g_stat_errors;

/* Manual byte loops prevent clang from emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - ('a' - 'A'));
    }
    return c;
}

static uint32_t is_alpha(uint8_t c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

static uint32_t is_hex_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

static uint32_t hex_value(uint8_t c) {
    if (c >= '0' && c <= '9') {
        return (uint32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (uint32_t)(c - 'a' + 10u);
    }
    if (c >= 'A' && c <= 'F') {
        return (uint32_t)(c - 'A' + 10u);
    }
    return 0u;
}

static uint8_t hex_char(uint32_t v, uint32_t uppercase) {
    v &= 0x0Fu;
    if (v < 10u) {
        return (uint8_t)('0' + v);
    }
    if (uppercase) {
        return (uint8_t)('A' + (v - 10u));
    }
    return (uint8_t)('a' + (v - 10u));
}

static uint32_t bytes_equal_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t is_space(uint8_t c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static uint32_t out_append_byte(uint8_t c) {
    if (g_output_len >= MOUNTVOL_OUTPUT_CAP) {
        return 0u;
    }
    g_output_buf[g_output_len++] = c;
    return 1u;
}

static uint32_t out_append_bytes(const uint8_t *s, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (!out_append_byte(s[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t out_append_cstr(const char *s) {
    uint32_t i = 0;
    while (s[i] != '\0') {
        if (!out_append_byte((uint8_t)s[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

/*
 * Check if normalized path is a drive-letter root ("X:\"), matching
 * mountvol.c line 318: dirName[1] == ':' && dirName[2] == '\\' && !dirName[3]
 */
static uint32_t is_drive_letter_root(const uint8_t *path, uint32_t len) {
    return (len == 3u && is_alpha(path[0]) && path[1] == ':' && path[2] == '\\') ? 1u : 0u;
}

/*
 * Normalize path in place by appending a trailing backslash when absent,
 * matching mountvol.c lines 295-303.
 */
static uint32_t normalize_trailing_backslash(uint8_t *buf, uint32_t len, uint32_t cap) {
    if (len == 0u || len >= cap) {
        return 0u;
    }
    if (buf[len - 1u] != '\\') {
        if (len + 1u >= cap) {
            return 0u;
        }
        buf[len++] = '\\';
    }
    buf[len] = '\0';
    return len;
}

/*
 * Validate \\?\Volume{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}[\]
 * Returns 1 if valid (48 chars without trailing backslash or 49 with it).
 */
static uint32_t validate_volume_guid_internal(const uint8_t *s, uint32_t len, uint32_t require_slash) {
    static const char prefix[] = "\\\\?\\Volume{";
    uint32_t i;

    if (require_slash) {
        if (len != VOLUME_GUID_WITH_SLASH_LEN) {
            return 0u;
        }
    } else {
        if (len != VOLUME_GUID_NO_SLASH_LEN && len != VOLUME_GUID_WITH_SLASH_LEN) {
            return 0u;
        }
    }

    for (i = 0; i < VOLUME_GUID_PREFIX_LEN; i++) {
        if (ascii_lower(s[i]) != ascii_lower((uint8_t)prefix[i])) {
            return 0u;
        }
    }

    for (i = VOLUME_GUID_PREFIX_LEN; i < VOLUME_GUID_PREFIX_LEN + VOLUME_GUID_BODY_LEN; i++) {
        uint32_t rel = i - VOLUME_GUID_PREFIX_LEN;
        if (rel == 8u || rel == 13u || rel == 18u || rel == 23u) {
            if (s[i] != '-') {
                return 0u;
            }
        } else {
            if (!is_hex_digit(s[i])) {
                return 0u;
            }
        }
    }

    if (s[47] != '}') {
        return 0u;
    }

    if (len == VOLUME_GUID_WITH_SLASH_LEN && s[48] != '\\') {
        return 0u;
    }

    return 1u;
}

static uint32_t format_volume_guid_internal(const uint8_t *raw16, uint8_t *out, uint32_t uppercase, uint32_t trailing_slash) {
    static const char prefix[] = "\\\\?\\Volume{";
    static const uint8_t byte_order[16] = {
        3, 2, 1, 0,
        5, 4,
        7, 6,
        8, 9,
        10, 11, 12, 13, 14, 15
    };
    uint32_t pos = 0u;
    uint32_t i;

    for (i = 0; i < VOLUME_GUID_PREFIX_LEN; i++) {
        out[pos++] = (uint8_t)prefix[i];
    }

    for (i = 0; i < 16u; i++) {
        uint8_t b = raw16[byte_order[i]];
        out[pos++] = hex_char(b >> 4u, uppercase);
        out[pos++] = hex_char(b & 0x0Fu, uppercase);
        if (i == 3u || i == 5u || i == 7u || i == 9u) {
            out[pos++] = '-';
        }
    }

    out[pos++] = '}';
    if (trailing_slash) {
        out[pos++] = '\\';
    }
    out[pos] = '\0';
    return pos;
}

/*
 * Parse a single switch token of the form "/X" (case-insensitive),
 * matching mountvol.c line 273: argv[2][0] == '/' && argv[2][1] != 0 && argv[2][2] == 0
 */
static uint32_t parse_switch_token(const uint8_t *tok, uint32_t len) {
    uint8_t c;
    if (len != 2u || tok[0] != '/') {
        return 0u;
    }
    c = ascii_upper(tok[1]);
    switch (c) {
        case 'D': return MOUNTVOL_FLAG_DELETE;
        case 'L': return MOUNTVOL_FLAG_LIST;
        case 'S': return MOUNTVOL_FLAG_SYS_PARTITION;
        case 'P': return MOUNTVOL_FLAG_DISMOUNT;
        case 'R': return MOUNTVOL_FLAG_REMOVE_UNUSED;
        case 'N': return MOUNTVOL_FLAG_DISABLE_AUTO;
        case 'E': return MOUNTVOL_FLAG_ENABLE_AUTO;
        default:  return 0u;
    }
}

static uint32_t find_entry_by_dir(const uint8_t *dir, uint32_t dir_len) {
    uint32_t i;
    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        if (g_table[i].used && bytes_equal_ci(g_table[i].dir_path, g_table[i].dir_len, dir, dir_len)) {
            return i;
        }
    }
    return MOUNTVOL_MAX_ENTRIES;
}

static uint32_t find_free_entry(void) {
    uint32_t i;
    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        if (!g_table[i].used) {
            return i;
        }
    }
    return MOUNTVOL_MAX_ENTRIES;
}

static void zero_entry(struct mount_entry *e) {
    e->used = 0u;
    e->is_drive_letter = 0u;
    e->is_system_partition = 0u;
    e->is_dismounted = 0u;
    e->dir_len = 0u;
    e->vol_len = 0u;
    zero_bytes(e->dir_path, MOUNTVOL_DIR_CAP);
    zero_bytes(e->vol_name, MOUNTVOL_VOL_CAP);
}

static uint32_t extract_token(const uint8_t *src, uint32_t src_len, uint32_t *pos, uint8_t *out, uint32_t out_cap) {
    uint32_t p = *pos;
    uint32_t len = 0u;
    uint32_t in_quote = 0u;

    while (p < src_len && is_space(src[p])) {
        p++;
    }
    if (p >= src_len) {
        *pos = p;
        return 0u;
    }

    if (src[p] == '"') {
        in_quote = 1u;
        p++;
    }

    while (p < src_len) {
        uint8_t c = src[p];
        if (in_quote) {
            if (c == '"') {
                p++;
                break;
            }
        } else if (is_space(c)) {
            break;
        }
        if (len + 1u < out_cap) {
            out[len++] = c;
        }
        p++;
    }

    out[len] = '\0';
    *pos = p;
    return len;
}

/* Buffer pointer exports for host/JS interop */
WASM_EXPORT uint32_t mountvol_get_input_ptr(void) { return (uint32_t)(unsigned long)g_input_buf; }
WASM_EXPORT uint32_t mountvol_get_input_cap(void) { return MOUNTVOL_INPUT_CAP; }
WASM_EXPORT uint32_t mountvol_get_output_ptr(void) { return (uint32_t)(unsigned long)g_output_buf; }
WASM_EXPORT uint32_t mountvol_get_output_cap(void) { return MOUNTVOL_OUTPUT_CAP; }
WASM_EXPORT uint32_t mountvol_get_output_len(void) { return g_output_len; }
WASM_EXPORT uint32_t mountvol_get_dir_ptr(void) { return (uint32_t)(unsigned long)g_dir_buf; }
WASM_EXPORT uint32_t mountvol_get_dir_len(void) { return g_dir_len; }
WASM_EXPORT uint32_t mountvol_get_vol_ptr(void) { return (uint32_t)(unsigned long)g_vol_buf; }
WASM_EXPORT uint32_t mountvol_get_vol_len(void) { return g_vol_len; }
WASM_EXPORT uint32_t mountvol_get_guid_ptr(void) { return (uint32_t)(unsigned long)g_guid_buf; }

WASM_EXPORT void mountvol_reset(void) {
    uint32_t i;
    zero_bytes(g_input_buf, MOUNTVOL_INPUT_CAP);
    zero_bytes(g_output_buf, MOUNTVOL_OUTPUT_CAP);
    zero_bytes(g_dir_buf, MOUNTVOL_DIR_CAP);
    zero_bytes(g_vol_buf, MOUNTVOL_VOL_CAP);
    zero_bytes(g_tmp_buf, MOUNTVOL_DIR_CAP);
    zero_bytes(g_guid_buf, MOUNTVOL_GUID_RAW_CAP);
    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        zero_entry(&g_table[i]);
    }
    g_dir_len = 0u;
    g_vol_len = 0u;
    g_output_len = 0u;
    g_switch_flags = 0u;
    g_last_action = MOUNTVOL_ACTION_LIST_ALL;
    g_last_error = ERROR_SUCCESS;
    g_last_message_id = 0u;
    g_automount_enabled = 1u;
    g_stat_parses = 0u;
    g_stat_mounts = 0u;
    g_stat_deletes = 0u;
    g_stat_lookups = 0u;
    g_stat_efi_sets = 0u;
    g_stat_dismounts = 0u;
    g_stat_valid_guids = 0u;
    g_stat_invalid_guids = 0u;
    g_stat_errors = 0u;
}

WASM_EXPORT void mountvol_table_reset(void) {
    uint32_t i;
    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        zero_entry(&g_table[i]);
    }
}

/*
 * Parse command line arguments in g_input_buf (length len).
 * Mirrors NT 5.1 mountvol.c main() argument handling plus extended switches /P /R /N /E.
 */
WASM_EXPORT uint32_t mountvol_parse_cmdline(uint32_t len) {
    uint8_t tok1[MOUNTVOL_DIR_CAP];
    uint8_t tok2[MOUNTVOL_VOL_CAP];
    uint32_t pos = 0u;
    uint32_t len1, len2;
    uint32_t sw1, sw2;

    if (len > MOUNTVOL_INPUT_CAP) {
        len = MOUNTVOL_INPUT_CAP;
    }

    g_stat_parses++;
    g_switch_flags = 0u;
    g_dir_len = 0u;
    g_vol_len = 0u;
    g_dir_buf[0] = '\0';
    g_vol_buf[0] = '\0';
    g_last_error = ERROR_SUCCESS;
    g_last_message_id = 0u;

    len1 = extract_token(g_input_buf, len, &pos, tok1, MOUNTVOL_DIR_CAP);
    if (len1 == 0u) {
        g_last_action = MOUNTVOL_ACTION_LIST_ALL;
        g_last_message_id = MOUNTVOL_USAGE1;
        return g_last_action;
    }

    len2 = extract_token(g_input_buf, len, &pos, tok2, MOUNTVOL_VOL_CAP);

    /* Single-argument extended switches (/R, /N, /E) */
    if (len2 == 0u) {
        sw1 = parse_switch_token(tok1, len1);
        if (sw1 == MOUNTVOL_FLAG_REMOVE_UNUSED) {
            g_switch_flags = sw1;
            g_last_action = MOUNTVOL_ACTION_REMOVE_UNUSED;
            return g_last_action;
        }
        if (sw1 == MOUNTVOL_FLAG_DISABLE_AUTO) {
            g_switch_flags = sw1;
            g_automount_enabled = 0u;
            g_last_action = MOUNTVOL_ACTION_DISABLE_AUTO;
            return g_last_action;
        }
        if (sw1 == MOUNTVOL_FLAG_ENABLE_AUTO) {
            g_switch_flags = sw1;
            g_automount_enabled = 1u;
            g_last_action = MOUNTVOL_ACTION_ENABLE_AUTO;
            return g_last_action;
        }
        /* In NT 5.1 mountvol.c line 255: argc != 3 prints usage and lists volumes. */
        g_last_action = MOUNTVOL_ACTION_LIST_ALL;
        g_last_message_id = MOUNTVOL_USAGE1;
        return g_last_action;
    }

    /* Check for extra trailing argument (argc > 3 in mountvol.c) */
    {
        uint32_t probe_len = extract_token(g_input_buf, len, &pos, g_tmp_buf, MOUNTVOL_DIR_CAP);
        if (probe_len != 0u) {
            g_last_action = MOUNTVOL_ACTION_INVALID;
            g_last_error = ERROR_INVALID_PARAMETER;
            g_stat_errors++;
            return g_last_action;
        }
    }

    copy_bytes(g_dir_buf, tok1, len1);
    g_dir_len = normalize_trailing_backslash(g_dir_buf, len1, MOUNTVOL_DIR_CAP);

    sw2 = parse_switch_token(tok2, len2);
    if (sw2 != 0u) {
        g_switch_flags = sw2;
        if (sw2 == MOUNTVOL_FLAG_DELETE) {
            g_last_action = MOUNTVOL_ACTION_DELETE;
        } else if (sw2 == MOUNTVOL_FLAG_LIST) {
            g_last_action = MOUNTVOL_ACTION_LIST_POINT;
        } else if (sw2 == MOUNTVOL_FLAG_SYS_PARTITION) {
            g_last_action = MOUNTVOL_ACTION_SET_EFI;
        } else if (sw2 == MOUNTVOL_FLAG_DISMOUNT) {
            g_last_action = MOUNTVOL_ACTION_DISMOUNT;
        } else {
            g_last_action = MOUNTVOL_ACTION_INVALID;
            g_last_error = ERROR_INVALID_PARAMETER;
            g_stat_errors++;
        }
        return g_last_action;
    }

    /* Otherwise tok2 must be a volume name target (mountvol.c line 300). */
    copy_bytes(g_vol_buf, tok2, len2);
    g_vol_len = normalize_trailing_backslash(g_vol_buf, len2, MOUNTVOL_VOL_CAP);
    if (!validate_volume_guid_internal(g_vol_buf, g_vol_len, 1u)) {
        g_last_action = MOUNTVOL_ACTION_INVALID;
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_invalid_guids++;
        g_stat_errors++;
        return g_last_action;
    }

    g_stat_valid_guids++;
    g_last_action = MOUNTVOL_ACTION_MOUNT;
    return g_last_action;
}

/*
 * Validate volume GUID string stored in g_input_buf[0..len].
 * require_slash: 1 requires trailing backslash (49 chars), 0 accepts 48 or 49 chars.
 */
WASM_EXPORT uint32_t mountvol_validate_guid(uint32_t len, uint32_t require_slash) {
    uint32_t ok;
    if (len > MOUNTVOL_INPUT_CAP) {
        len = MOUNTVOL_INPUT_CAP;
    }
    ok = validate_volume_guid_internal(g_input_buf, len, require_slash);
    if (ok) {
        g_stat_valid_guids++;
        g_last_error = ERROR_SUCCESS;
    } else {
        g_stat_invalid_guids++;
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
    }
    return ok;
}

/*
 * Parse a valid \\?\Volume{GUID}[\] from g_input_buf into g_guid_buf (16 bytes,
 * Windows little-endian GUID layout: Data1 LE32, Data2 LE16, Data3 LE16, Data4[8]).
 */
WASM_EXPORT uint32_t mountvol_parse_guid_bytes(uint32_t len) {
    static const uint8_t byte_order[16] = {
        3, 2, 1, 0,
        5, 4,
        7, 6,
        8, 9,
        10, 11, 12, 13, 14, 15
    };
    uint32_t pos = VOLUME_GUID_PREFIX_LEN;
    uint32_t i;

    if (len > MOUNTVOL_INPUT_CAP || !validate_volume_guid_internal(g_input_buf, len, 0u)) {
        g_stat_invalid_guids++;
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return 0u;
    }

    for (i = 0; i < 16u; i++) {
        uint32_t hi, lo;
        if (i == 4u || i == 6u || i == 8u || i == 10u) {
            pos++;
        }
        hi = hex_value(g_input_buf[pos++]);
        lo = hex_value(g_input_buf[pos++]);
        g_guid_buf[byte_order[i]] = (uint8_t)((hi << 4u) | lo);
    }

    g_stat_valid_guids++;
    g_last_error = ERROR_SUCCESS;
    return 1u;
}

/*
 * Format the 16-byte GUID in g_guid_buf into g_output_buf as
 * \\?\Volume{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}[\].
 */
WASM_EXPORT uint32_t mountvol_format_guid(uint32_t uppercase, uint32_t trailing_slash) {
    g_output_len = format_volume_guid_internal(g_guid_buf, g_output_buf, uppercase, trailing_slash);
    return g_output_len;
}

/*
 * Normalize path in g_input_buf[0..len] by appending a trailing backslash when absent.
 * Result written to g_output_buf.
 */
WASM_EXPORT uint32_t mountvol_normalize_path(uint32_t len) {
    uint32_t norm_len;
    if (len == 0u || len >= MOUNTVOL_DIR_CAP || len > MOUNTVOL_INPUT_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        g_output_len = 0u;
        return 0u;
    }
    copy_bytes(g_output_buf, g_input_buf, len);
    norm_len = normalize_trailing_backslash(g_output_buf, len, MOUNTVOL_OUTPUT_CAP);
    g_output_len = norm_len;
    g_last_error = norm_len ? ERROR_SUCCESS : ERROR_INVALID_PARAMETER;
    return norm_len;
}

/*
 * Check if path in g_input_buf[0..len] is a drive-letter root ("X:\") after normalization.
 */
WASM_EXPORT uint32_t mountvol_is_drive_root(uint32_t len) {
    uint32_t norm_len;
    if (len == 0u || len >= MOUNTVOL_DIR_CAP || len > MOUNTVOL_INPUT_CAP) {
        return 0u;
    }
    copy_bytes(g_tmp_buf, g_input_buf, len);
    norm_len = normalize_trailing_backslash(g_tmp_buf, len, MOUNTVOL_DIR_CAP);
    return is_drive_letter_root(g_tmp_buf, norm_len);
}

/*
 * Add a mount point mapping from g_dir_buf[0..g_dir_len] to g_vol_buf[0..g_vol_len].
 * Enforces mountvol.c drive-letter check (returns ERROR_DIR_NOT_EMPTY if occupied).
 */
WASM_EXPORT uint32_t mountvol_table_add(uint32_t dir_len, uint32_t vol_len) {
    uint32_t norm_dir, norm_vol, idx, slot;

    if (dir_len == 0u || dir_len >= MOUNTVOL_DIR_CAP || vol_len == 0u || vol_len >= MOUNTVOL_VOL_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }

    norm_dir = normalize_trailing_backslash(g_dir_buf, dir_len, MOUNTVOL_DIR_CAP);
    norm_vol = normalize_trailing_backslash(g_vol_buf, vol_len, MOUNTVOL_VOL_CAP);
    if (!norm_dir || !norm_vol || !validate_volume_guid_internal(g_vol_buf, norm_vol, 1u)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_invalid_guids++;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }

    idx = find_entry_by_dir(g_dir_buf, norm_dir);
    if (idx != MOUNTVOL_MAX_ENTRIES) {
        if (is_drive_letter_root(g_dir_buf, norm_dir)) {
            /* Matches mountvol.c lines 318-329: ERROR_DIR_NOT_EMPTY if drive letter exists. */
            g_last_error = ERROR_DIR_NOT_EMPTY;
            g_stat_errors++;
            return ERROR_DIR_NOT_EMPTY;
        }
        slot = idx;
    } else {
        slot = find_free_entry();
        if (slot == MOUNTVOL_MAX_ENTRIES) {
            g_last_error = ERROR_NOT_ENOUGH_MEMORY;
            g_stat_errors++;
            return ERROR_NOT_ENOUGH_MEMORY;
        }
    }

    zero_entry(&g_table[slot]);
    g_table[slot].used = 1u;
    g_table[slot].is_drive_letter = (uint8_t)is_drive_letter_root(g_dir_buf, norm_dir);
    g_table[slot].dir_len = norm_dir;
    g_table[slot].vol_len = norm_vol;
    copy_bytes(g_table[slot].dir_path, g_dir_buf, norm_dir + 1u);
    copy_bytes(g_table[slot].vol_name, g_vol_buf, norm_vol + 1u);

    g_dir_len = norm_dir;
    g_vol_len = norm_vol;
    g_stat_mounts++;
    g_stat_valid_guids++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Delete a mount point matching g_dir_buf[0..dir_len].
 * Returns ERROR_SUCCESS or ERROR_INVALID_PARAMETER.
 */
WASM_EXPORT uint32_t mountvol_table_delete(uint32_t dir_len) {
    uint32_t norm_dir, idx;
    if (dir_len == 0u || dir_len >= MOUNTVOL_DIR_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }
    norm_dir = normalize_trailing_backslash(g_dir_buf, dir_len, MOUNTVOL_DIR_CAP);
    idx = find_entry_by_dir(g_dir_buf, norm_dir);
    if (idx == MOUNTVOL_MAX_ENTRIES) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }
    zero_entry(&g_table[idx]);
    g_stat_deletes++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Look up the mounted volume name for g_dir_buf[0..dir_len] (mountvol /L).
 * Writes volume name to g_output_buf and returns its length (0 if not found).
 */
WASM_EXPORT uint32_t mountvol_table_lookup(uint32_t dir_len) {
    uint32_t norm_dir, idx;
    g_stat_lookups++;
    g_output_len = 0u;
    if (dir_len == 0u || dir_len >= MOUNTVOL_DIR_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return 0u;
    }
    norm_dir = normalize_trailing_backslash(g_dir_buf, dir_len, MOUNTVOL_DIR_CAP);
    idx = find_entry_by_dir(g_dir_buf, norm_dir);
    if (idx == MOUNTVOL_MAX_ENTRIES) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return 0u;
    }
    copy_bytes(g_output_buf, g_table[idx].vol_name, g_table[idx].vol_len);
    g_output_buf[g_table[idx].vol_len] = '\0';
    g_output_len = g_table[idx].vol_len;
    g_last_message_id = MOUNTVOL_VOLUME_NAME;
    g_last_error = ERROR_SUCCESS;
    return g_output_len;
}

/*
 * Mark a drive letter in g_dir_buf[0..dir_len] as the EFI System Partition (/S).
 */
WASM_EXPORT uint32_t mountvol_table_set_efi(uint32_t dir_len) {
    uint32_t norm_dir, idx, slot, i;
    if (dir_len == 0u || dir_len >= MOUNTVOL_DIR_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }
    norm_dir = normalize_trailing_backslash(g_dir_buf, dir_len, MOUNTVOL_DIR_CAP);
    if (!is_drive_letter_root(g_dir_buf, norm_dir)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        if (g_table[i].used && g_table[i].is_system_partition) {
            g_table[i].is_system_partition = 0u;
        }
    }

    idx = find_entry_by_dir(g_dir_buf, norm_dir);
    if (idx != MOUNTVOL_MAX_ENTRIES) {
        slot = idx;
    } else {
        slot = find_free_entry();
        if (slot == MOUNTVOL_MAX_ENTRIES) {
            g_last_error = ERROR_NOT_ENOUGH_MEMORY;
            g_stat_errors++;
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        zero_entry(&g_table[slot]);
        g_table[slot].used = 1u;
        g_table[slot].is_drive_letter = 1u;
        g_table[slot].dir_len = norm_dir;
        copy_bytes(g_table[slot].dir_path, g_dir_buf, norm_dir + 1u);
    }

    g_table[slot].is_system_partition = 1u;
    g_stat_efi_sets++;
    g_last_message_id = MOUNTVOL_EFI;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Format volume listing for g_vol_buf[0..vol_len], matching PrintTargetForName
 * in base/fs/utils/mountvol/mountvol.c lines 50-108 and msg.mc strings.
 */
WASM_EXPORT uint32_t mountvol_format_volume_targets(uint32_t vol_len) {
    uint32_t norm_vol, i, found = 0u;

    g_output_len = 0u;
    if (vol_len == 0u || vol_len >= MOUNTVOL_VOL_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return 0u;
    }
    norm_vol = normalize_trailing_backslash(g_vol_buf, vol_len, MOUNTVOL_VOL_CAP);

    out_append_cstr("    ");
    out_append_bytes(g_vol_buf, norm_vol);
    out_append_byte('\n');

    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        if (g_table[i].used && bytes_equal_ci(g_table[i].vol_name, g_table[i].vol_len, g_vol_buf, norm_vol)) {
            out_append_cstr("        ");
            out_append_bytes(g_table[i].dir_path, g_table[i].dir_len);
            out_append_byte('\n');
            found++;
        }
    }

    if (!found) {
        out_append_cstr("        *** NO MOUNT POINTS ***\n\n");
        g_last_message_id = MOUNTVOL_NO_MOUNT_POINTS;
    } else {
        out_append_byte('\n');
        g_last_message_id = MOUNTVOL_MOUNT_POINT;
    }

    g_last_error = ERROR_SUCCESS;
    return g_output_len;
}

/*
 * Mark mount point matching g_dir_buf[0..dir_len] as dismounted (/P extended switch).
 */
WASM_EXPORT uint32_t mountvol_table_dismount(uint32_t dir_len) {
    uint32_t norm_dir, idx;
    if (dir_len == 0u || dir_len >= MOUNTVOL_DIR_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }
    norm_dir = normalize_trailing_backslash(g_dir_buf, dir_len, MOUNTVOL_DIR_CAP);
    idx = find_entry_by_dir(g_dir_buf, norm_dir);
    if (idx == MOUNTVOL_MAX_ENTRIES) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_stat_errors++;
        return ERROR_INVALID_PARAMETER;
    }
    g_table[idx].is_dismounted = 1u;
    g_stat_dismounts++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* State and statistics getters */
WASM_EXPORT uint32_t mountvol_get_switch_flags(void) { return g_switch_flags; }
WASM_EXPORT uint32_t mountvol_get_last_action(void) { return g_last_action; }
WASM_EXPORT uint32_t mountvol_get_last_error(void) { return g_last_error; }
WASM_EXPORT uint32_t mountvol_get_last_message_id(void) { return g_last_message_id; }
WASM_EXPORT uint32_t mountvol_get_automount(void) { return g_automount_enabled; }

WASM_EXPORT uint32_t mountvol_table_count(void) {
    uint32_t i, count = 0u;
    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        if (g_table[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t mountvol_table_drive_count(void) {
    uint32_t i, count = 0u;
    for (i = 0; i < MOUNTVOL_MAX_ENTRIES; i++) {
        if (g_table[i].used && g_table[i].is_drive_letter) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t mountvol_get_stat_parses(void) { return g_stat_parses; }
WASM_EXPORT uint32_t mountvol_get_stat_mounts(void) { return g_stat_mounts; }
WASM_EXPORT uint32_t mountvol_get_stat_deletes(void) { return g_stat_deletes; }
WASM_EXPORT uint32_t mountvol_get_stat_lookups(void) { return g_stat_lookups; }
WASM_EXPORT uint32_t mountvol_get_stat_efi_sets(void) { return g_stat_efi_sets; }
WASM_EXPORT uint32_t mountvol_get_stat_dismounts(void) { return g_stat_dismounts; }
WASM_EXPORT uint32_t mountvol_get_stat_valid_guids(void) { return g_stat_valid_guids; }
WASM_EXPORT uint32_t mountvol_get_stat_invalid_guids(void) { return g_stat_invalid_guids; }
WASM_EXPORT uint32_t mountvol_get_stat_errors(void) { return g_stat_errors; }
