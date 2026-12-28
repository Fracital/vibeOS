/*
 * Standalone freestanding C -> WASM port of NT 5.1 compact.exe parser,
 * attribute predicates, integer compression ratio calculator, and formatter.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/compact/compact.c
 *   base/fs/utils/compact/support.c
 *   base/fs/utils/compact/support.h
 *   base/fs/utils/compact/msg.mc
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/compact/compact.c */
#define FIRST_COLUMN_WIDTH          20u

#define FILE_ATTRIBUTE_READONLY     0x00000001u
#define FILE_ATTRIBUTE_HIDDEN       0x00000002u
#define FILE_ATTRIBUTE_SYSTEM       0x00000004u
#define FILE_ATTRIBUTE_DIRECTORY    0x00000010u
#define FILE_ATTRIBUTE_COMPRESSED   0x00000800u
#define FILE_ATTRIBUTE_ENCRYPTED    0x00004000u

#define ATTRIBUTES_NO_DISPLAY       (FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_HIDDEN)

/* CTL_CODE(FILE_DEVICE_FILE_SYSTEM, 16, METHOD_BUFFERED, FILE_READ_DATA | FILE_WRITE_DATA) */
#define FSCTL_SET_COMPRESSION       0x0009C040u
#define COMPRESSION_FORMAT_NONE     0u
#define COMPRESSION_FORMAT_DEFAULT  1u

/* Action modes corresponding to ActionRoutine in compact.c */
#define ACTION_LIST                 0u
#define ACTION_COMPRESS             1u
#define ACTION_UNCOMPRESS           2u

/* Switch bitmask returned by compact_get_flags() */
#define FLAG_DO_SUBDIRECTORIES      0x00000001u
#define FLAG_IGNORE_ERRORS          0x00000002u
#define FLAG_USER_FILE_SPEC         0x00000004u
#define FLAG_FORCE_OPERATION        0x00000008u
#define FLAG_QUIET                  0x00000010u
#define FLAG_DISPLAY_ALL_FILES      0x00000020u
#define FLAG_SHOW_USAGE             0x00000040u
#define FLAG_PARSE_ERROR            0x00000080u

/* Message IDs from base/fs/utils/compact/msg.mc */
#define COMPACT_OK                              1u
#define COMPACT_ERR                             2u
#define COMPACT_LIST_CDIR                       6u
#define COMPACT_LIST_UDIR                       7u
#define COMPACT_LIST_SUMMARY                    8u
#define COMPACT_COMPRESS_DIR                    9u
#define COMPACT_COMPRESS_CDIR                   10u
#define COMPACT_COMPRESS_UDIR                   11u
#define COMPACT_COMPRESS_SUMMARY                12u
#define COMPACT_UNCOMPRESS_DIR                  13u
#define COMPACT_UNCOMPRESS_CDIR                 14u
#define COMPACT_UNCOMPRESS_UDIR                 15u
#define COMPACT_UNCOMPRESS_SUMMARY              16u
#define COMPACT_NO_MEMORY                       19u
#define COMPACT_SKIPPING                        20u
#define COMPACT_THROW                           21u
#define COMPACT_THROW_NL                        22u
#define COMPACT_WRONG_FILE_SYSTEM               23u
#define COMPACT_TO_ONE                          24u
#define COMPACT_INVALID_PATH                    25u
#define COMPACT_WRONG_FILE_SYSTEM_OR_CLUSTER    26u
#define COMPACT_USAGE                           50u

#define MAX_PATH_BUF                260u
#define SCRATCH_BUF_SIZE            1024u

/* Static state to stay well within the 64 KiB wasm stack. */
static uint32_t g_action;
static uint32_t g_action_set;
static uint32_t g_flags;
static uint32_t g_exit_code;
static uint32_t g_last_msg_id;
static uint32_t g_file_spec_count;

static uint8_t g_starting_dir[MAX_PATH_BUF];
static uint32_t g_starting_dir_len;

static uint8_t g_scratch_in[SCRATCH_BUF_SIZE];
static uint8_t g_scratch_out[SCRATCH_BUF_SIZE];

/* Running statistics mirroring LARGE_INTEGER globals in compact.c (32-bit counters). */
static uint32_t g_total_dir_count;
static uint32_t g_total_file_count;
static uint32_t g_total_compressed_file_count;
static uint32_t g_total_uncompressed_file_count;
static uint32_t g_total_file_size;
static uint32_t g_total_compressed_size;

/* Freestanding byte/ASCII helpers (no libc memcpy/memset calls). */
static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t bytes_eq_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i += 1u) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' || c == (uint8_t)'\r' || c == (uint8_t)'\n');
}

static uint32_t append_bytes(uint8_t *out, uint32_t pos, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len && pos + 1u < cap; i += 1u) {
        out[pos] = src[i];
        pos += 1u;
    }
    if (pos < cap) {
        out[pos] = 0u;
    }
    return pos;
}

static uint32_t append_cstr(uint8_t *out, uint32_t pos, uint32_t cap, const char *s) {
    while (*s != '\0' && pos + 1u < cap) {
        out[pos] = (uint8_t)(*s);
        pos += 1u;
        s += 1;
    }
    if (pos < cap) {
        out[pos] = 0u;
    }
    return pos;
}

static uint32_t append_char(uint8_t *out, uint32_t pos, uint32_t cap, uint8_t c) {
    if (pos + 1u < cap) {
        out[pos] = c;
        pos += 1u;
    }
    if (pos < cap) {
        out[pos] = 0u;
    }
    return pos;
}

/*
 * FormatFileSize from base/fs/utils/compact/support.c (32-bit unsigned variant).
 * Formats val with optional ',' thousand separators and left-pads with spaces
 * to width. Returns the number of characters written (excluding NUL).
 */
static uint32_t format_size_internal(
    uint32_t val,
    uint32_t width,
    uint32_t commas,
    uint8_t *out,
    uint32_t out_cap
) {
    uint8_t rev[24];
    uint32_t rev_len = 0u;
    uint32_t digits = 0u;
    uint32_t pos = 0u;
    uint32_t i;

    if (out_cap == 0u) {
        return 0u;
    }

    if (val == 0u) {
        rev[rev_len] = (uint8_t)'0';
        rev_len += 1u;
    } else {
        while (val != 0u && rev_len < 24u) {
            if (commas != 0u && digits != 0u && (digits % 3u) == 0u) {
                rev[rev_len] = (uint8_t)',';
                rev_len += 1u;
            }
            rev[rev_len] = (uint8_t)((uint8_t)'0' + (uint8_t)(val % 10u));
            rev_len += 1u;
            digits += 1u;
            val = val / 10u;
        }
    }

    if (width > rev_len) {
        uint32_t pad = width - rev_len;
        for (i = 0u; i < pad && pos + 1u < out_cap; i += 1u) {
            out[pos] = (uint8_t)' ';
            pos += 1u;
        }
    }

    for (i = rev_len; i > 0u && pos + 1u < out_cap; i -= 1u) {
        out[pos] = rev[i - 1u];
        pos += 1u;
    }
    out[pos] = 0u;
    return pos;
}

static uint32_t append_size(
    uint8_t *out,
    uint32_t pos,
    uint32_t cap,
    uint32_t val,
    uint32_t width,
    uint32_t commas
) {
    uint8_t num[32];
    uint32_t n = format_size_internal(val, width, commas, num, 32u);
    return append_bytes(out, pos, cap, num, n);
}

/*
 * Integer compression ratio calculator mirroring DisplayFile/DoFinal*Action
 * in base/fs/utils/compact/compact.c.
 * Returns ratio scaled by 10 (e.g. 18 represents 1.8 to 1).
 * Avoids floating-point and 64-bit __multi3 helpers.
 */
static uint32_t calc_ratio_x10(uint32_t file_size, uint32_t compressed_size) {
    uint32_t q;
    uint32_t r;
    uint32_t tenths;

    if (compressed_size == 0u) {
        return 10u;
    }
    if (compressed_size > file_size) {
        /* Per compact.c DisplayFile: clamp grown file to compressed size. */
        return 10u;
    }

    q = file_size / compressed_size;
    r = file_size % compressed_size;

    if (r < 0x19999999u) {
        uint32_t half = compressed_size / 2u;
        uint32_t num = r * 10u;
        if (num <= 0xFFFFFFFFu - half) {
            tenths = (num + half) / compressed_size;
        } else {
            tenths = num / compressed_size;
        }
    } else {
        /* Scale down denominator to keep 32-bit math overflow-free. */
        uint32_t scaled_r = r / 16u;
        uint32_t scaled_c = compressed_size / 16u;
        if (scaled_c == 0u) {
            tenths = 0u;
        } else {
            tenths = (scaled_r * 10u + scaled_c / 2u) / scaled_c;
        }
    }

    if (q > 0x0CCCCCCCu) {
        return 0xFFFFFFFFu;
    }
    return q * 10u + tenths;
}

/* Static I/O buffer exports for host interop. */
WASM_EXPORT uint32_t compact_input_ptr(void) {
    return (uint32_t)(&g_scratch_in[0]);
}

WASM_EXPORT uint32_t compact_output_ptr(void) {
    return (uint32_t)(&g_scratch_out[0]);
}

WASM_EXPORT uint32_t compact_buf_size(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT uint32_t compact_starting_dir_ptr(void) {
    return (uint32_t)(&g_starting_dir[0]);
}

WASM_EXPORT uint32_t compact_starting_dir_len(void) {
    return g_starting_dir_len;
}

/* Constant accessors matching compact.c and msg.mc. */
WASM_EXPORT uint32_t compact_fsctl_set_compression(void) {
    return FSCTL_SET_COMPRESSION;
}

WASM_EXPORT uint32_t compact_first_column_width(void) {
    return FIRST_COLUMN_WIDTH;
}

WASM_EXPORT uint32_t compact_attributes_no_display(void) {
    return ATTRIBUTES_NO_DISPLAY;
}

/* Reset parser state and stats. */
WASM_EXPORT void compact_reset(void) {
    uint32_t i;
    g_action = ACTION_LIST;
    g_action_set = 0u;
    g_flags = 0u;
    g_exit_code = 0u;
    g_last_msg_id = 0u;
    g_file_spec_count = 0u;
    g_starting_dir_len = 0u;
    for (i = 0u; i < MAX_PATH_BUF; i += 1u) {
        g_starting_dir[i] = 0u;
    }
    g_total_dir_count = 0u;
    g_total_file_count = 0u;
    g_total_compressed_file_count = 0u;
    g_total_uncompressed_file_count = 0u;
    g_total_file_size = 0u;
    g_total_compressed_size = 0u;
}

WASM_EXPORT void compact_reset_stats(void) {
    g_total_dir_count = 0u;
    g_total_file_count = 0u;
    g_total_compressed_file_count = 0u;
    g_total_uncompressed_file_count = 0u;
    g_total_file_size = 0u;
    g_total_compressed_size = 0u;
}

/*
 * Check boot-critical exclusions from base/fs/utils/compact/support.c:
 * ExcludeThisFile() checks "\ntldr" and "\cmldr" at X:\<file> or \\server\share\<file>.
 */
static uint32_t is_excluded_name(const uint8_t *name, uint32_t len) {
    static const uint8_t ntldr[6] = { '\\', 'n', 't', 'l', 'd', 'r' };
    static const uint8_t cmldr[6] = { '\\', 'c', 'm', 'l', 'd', 'r' };
    if (bytes_eq_ci(name, len, ntldr, 6u) != 0u) {
        return 1u;
    }
    if (bytes_eq_ci(name, len, cmldr, 6u) != 0u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t compact_exclude_file(const uint8_t *path, uint32_t len) {
    uint32_t i;
    uint32_t slash_count;

    if (len < 8u) {
        return 0u;
    }

    /* Drive-rooted form: "X:\ntldr" or "X:\cmldr" */
    if (path[1] == (uint8_t)':' && path[2] == (uint8_t)'\\') {
        if (is_excluded_name(&path[2], len - 2u) != 0u) {
            return 1u;
        }
    }

    /* UNC form: "\\server\share\ntldr" or "\\server\share\cmldr" */
    if (path[0] == (uint8_t)'\\' && path[1] == (uint8_t)'\\') {
        slash_count = 0u;
        for (i = 2u; i < len; i += 1u) {
            if (path[i] == (uint8_t)'\\') {
                slash_count += 1u;
                if (slash_count == 2u) {
                    return is_excluded_name(&path[i], len - i);
                }
            }
        }
    }

    return 0u;
}

/*
 * IsUncRoot from base/fs/utils/compact/support.c.
 * Returns 1 if path matches "\\server\share" (no third slash, no trailing slash).
 */
WASM_EXPORT uint32_t compact_is_unc_root(const uint8_t *path, uint32_t len) {
    uint32_t i;
    uint32_t sep = 0u;

    if (len < 5u) {
        return 0u;
    }
    if (path[0] != (uint8_t)'\\' || path[1] != (uint8_t)'\\') {
        return 0u;
    }
    if (path[len - 1u] == (uint8_t)'\\') {
        return 0u;
    }

    for (i = 2u; i < len; i += 1u) {
        if (path[i] == (uint8_t)'\\') {
            if (sep != 0u) {
                return 0u;
            }
            if (i == 2u) {
                return 0u;
            }
            sep = i;
        }
    }

    if (sep == 0u || sep + 1u >= len) {
        return 0u;
    }
    return 1u;
}

/*
 * Validate drive-colon rule from compact.c main():
 * "If there's a colon, there should be only a single character before it."
 */
WASM_EXPORT uint32_t compact_is_valid_arg_colon(const uint8_t *arg, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i += 1u) {
        if (arg[i] == (uint8_t)':') {
            return (i == 1u) ? 1u : 0u;
        }
    }
    return 1u;
}

/* Attribute predicates matching compact.c DisplayFile/CompressFile/UncompressFile. */
WASM_EXPORT uint32_t compact_should_display(uint32_t attrs, uint32_t quiet, uint32_t display_all) {
    if (quiet != 0u) {
        return 0u;
    }
    if (display_all != 0u) {
        return 1u;
    }
    return ((attrs & ATTRIBUTES_NO_DISPLAY) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t compact_should_compress(uint32_t attrs, uint32_t force) {
    if (force != 0u) {
        return 1u;
    }
    return ((attrs & (FILE_ATTRIBUTE_COMPRESSED | FILE_ATTRIBUTE_ENCRYPTED)) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t compact_should_uncompress(uint32_t attrs, uint32_t force) {
    if (force != 0u) {
        return 1u;
    }
    return ((attrs & FILE_ATTRIBUTE_COMPRESSED) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t compact_file_state_char(uint32_t attrs, uint32_t file_size, uint32_t compressed_size) {
    if ((attrs & FILE_ATTRIBUTE_COMPRESSED) != 0u) {
        return (uint32_t)'C';
    }
    if (compressed_size != 0u && compressed_size < file_size) {
        /* DblSpace partition file state from compact.c DisplayFile */
        return (uint32_t)'d';
    }
    return (uint32_t)' ';
}

WASM_EXPORT uint32_t compact_calc_ratio_x10(uint32_t file_size, uint32_t compressed_size) {
    return calc_ratio_x10(file_size, compressed_size);
}

/*
 * Parse command line arguments mirroring main() in base/fs/utils/compact/compact.c.
 * Supports /C, /U, /S[:dir], /A, /I, /F, /Q, /?, and filename arguments.
 * Returns exit code (0 on valid parse or /?, 1 on usage/invalid path error).
 */
WASM_EXPORT uint32_t compact_parse_cmdline(const uint8_t *cmdline, uint32_t len) {
    uint32_t i = 0u;

    compact_reset();

    while (i < len) {
        uint32_t start;
        uint32_t tok_len;
        const uint8_t *tok;

        while (i < len && is_space(cmdline[i]) != 0u) {
            i += 1u;
        }
        if (i >= len) {
            break;
        }

        start = i;
        while (i < len && is_space(cmdline[i]) == 0u) {
            i += 1u;
        }
        tok = &cmdline[start];
        tok_len = i - start;

        if (tok[0] == (uint8_t)'/') {
            if (tok_len == 2u && ascii_lower(tok[1]) == (uint8_t)'c') {
                if (g_action_set != 0u && g_action != ACTION_COMPRESS) {
                    g_flags |= (FLAG_SHOW_USAGE | FLAG_PARSE_ERROR);
                    g_last_msg_id = COMPACT_USAGE;
                    g_exit_code = 1u;
                    return 1u;
                }
                g_action = ACTION_COMPRESS;
                g_action_set = 1u;
            } else if (tok_len == 2u && ascii_lower(tok[1]) == (uint8_t)'u') {
                /*
                 * Mirrors NT 5.1 compact.c line 1428:
                 * if (ActionRoutine != NULL && ActionRoutine != DoListAction) -> usage error.
                 */
                if (g_action_set != 0u && g_action != ACTION_LIST) {
                    g_flags |= (FLAG_SHOW_USAGE | FLAG_PARSE_ERROR);
                    g_last_msg_id = COMPACT_USAGE;
                    g_exit_code = 1u;
                    return 1u;
                }
                g_action = ACTION_UNCOMPRESS;
                g_action_set = 1u;
            } else if (tok_len == 2u && ascii_lower(tok[1]) == (uint8_t)'q') {
                g_flags |= FLAG_QUIET;
            } else if (tok_len >= 2u && ascii_lower(tok[1]) == (uint8_t)'s') {
                g_flags |= FLAG_DO_SUBDIRECTORIES;
                if (tok_len == 2u) {
                    /* Default dir is current directory. */
                    g_starting_dir_len = 0u;
                    g_starting_dir[0] = 0u;
                } else if (tok[2] == (uint8_t)':') {
                    uint32_t dlen = tok_len - 3u;
                    uint32_t k;
                    if (dlen >= MAX_PATH_BUF) {
                        dlen = MAX_PATH_BUF - 1u;
                    }
                    for (k = 0u; k < dlen; k += 1u) {
                        g_starting_dir[k] = tok[3u + k];
                    }
                    g_starting_dir[dlen] = 0u;
                    g_starting_dir_len = dlen;
                } else {
                    g_flags |= (FLAG_SHOW_USAGE | FLAG_PARSE_ERROR);
                    g_last_msg_id = COMPACT_USAGE;
                    g_exit_code = 1u;
                    return 1u;
                }
            } else if (tok_len == 2u && ascii_lower(tok[1]) == (uint8_t)'i') {
                g_flags |= FLAG_IGNORE_ERRORS;
            } else if (tok_len == 2u && ascii_lower(tok[1]) == (uint8_t)'f') {
                g_flags |= FLAG_FORCE_OPERATION;
            } else if (tok_len == 2u && ascii_lower(tok[1]) == (uint8_t)'a') {
                g_flags |= FLAG_DISPLAY_ALL_FILES;
            } else if (tok_len == 2u && tok[1] == (uint8_t)'?') {
                g_flags |= FLAG_SHOW_USAGE;
                g_last_msg_id = COMPACT_USAGE;
                g_exit_code = 0u;
                return 0u;
            } else {
                g_flags |= (FLAG_SHOW_USAGE | FLAG_PARSE_ERROR);
                g_last_msg_id = COMPACT_USAGE;
                g_exit_code = 1u;
                return 1u;
            }
        } else {
            g_flags |= FLAG_USER_FILE_SPEC;
            if (compact_is_valid_arg_colon(tok, tok_len) == 0u) {
                g_flags |= FLAG_PARSE_ERROR;
                g_last_msg_id = COMPACT_INVALID_PATH;
                g_exit_code = 1u;
                return 1u;
            }
            g_file_spec_count += 1u;
        }
    }

    return 0u;
}

WASM_EXPORT uint32_t compact_get_action(void) {
    return g_action;
}

WASM_EXPORT uint32_t compact_get_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t compact_get_exit_code(void) {
    return g_exit_code;
}

WASM_EXPORT uint32_t compact_get_last_msg_id(void) {
    return g_last_msg_id;
}

WASM_EXPORT uint32_t compact_get_file_spec_count(void) {
    return g_file_spec_count;
}

/* Statistics tracking mirroring compact.c running totals. */
WASM_EXPORT void compact_record_directory(void) {
    g_total_dir_count += 1u;
}

WASM_EXPORT uint32_t compact_record_file(uint32_t attrs, uint32_t file_size, uint32_t compressed_size) {
    uint32_t state;
    uint32_t effective_comp = compressed_size;
    uint32_t effective_file = file_size;

    if ((attrs & FILE_ATTRIBUTE_COMPRESSED) != 0u) {
        state = (uint32_t)'C';
        g_total_compressed_file_count += 1u;
    } else if (compressed_size != 0u && compressed_size < file_size) {
        state = (uint32_t)'d';
        g_total_compressed_file_count += 1u;
    } else {
        state = (uint32_t)' ';
        effective_comp = file_size;
        g_total_uncompressed_file_count += 1u;
    }

    if (effective_comp > effective_file) {
        effective_file = effective_comp;
    }

    g_total_file_size += effective_file;
    g_total_compressed_size += effective_comp;
    g_total_file_count += 1u;
    return state;
}

WASM_EXPORT uint32_t compact_get_total_dirs(void) {
    return g_total_dir_count;
}

WASM_EXPORT uint32_t compact_get_total_files(void) {
    return g_total_file_count;
}

WASM_EXPORT uint32_t compact_get_total_compressed_files(void) {
    return g_total_compressed_file_count;
}

WASM_EXPORT uint32_t compact_get_total_uncompressed_files(void) {
    return g_total_uncompressed_file_count;
}

WASM_EXPORT uint32_t compact_get_total_file_size(void) {
    return g_total_file_size;
}

WASM_EXPORT uint32_t compact_get_total_compressed_size(void) {
    return g_total_compressed_size;
}

/* FormatFileSize export matching support.c signature semantics. */
WASM_EXPORT uint32_t compact_format_size(uint32_t val, uint32_t width, uint32_t commas, uint8_t *out, uint32_t out_cap) {
    return format_size_internal(val, width, commas, out, out_cap);
}

/* Append ratio formatted as "X.Y". */
static uint32_t append_ratio(uint8_t *out, uint32_t pos, uint32_t cap, uint32_t ratio_x10) {
    uint32_t whole = ratio_x10 / 10u;
    uint32_t frac = ratio_x10 % 10u;
    pos = append_size(out, pos, cap, whole, 0u, 0u);
    pos = append_char(out, pos, cap, (uint8_t)'.');
    pos = append_char(out, pos, cap, (uint8_t)((uint8_t)'0' + (uint8_t)frac));
    return pos;
}

/*
 * Format one DisplayFile line mirroring compact.c:
 *   "    12345 :      6789 = 1.8 to 1 C file.txt\n"
 */
WASM_EXPORT uint32_t compact_format_file_line(
    uint32_t attrs,
    uint32_t file_size,
    uint32_t compressed_size,
    const uint8_t *name,
    uint32_t name_len,
    uint8_t *out,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    uint32_t state = compact_file_state_char(attrs, file_size, compressed_size);
    uint32_t effective_comp = compressed_size;
    uint32_t effective_file = file_size;
    uint32_t ratio_x10;

    if (out_cap == 0u) {
        return 0u;
    }

    if (state == (uint32_t)' ') {
        effective_comp = file_size;
    }
    if (effective_comp > effective_file) {
        effective_file = effective_comp;
    }

    ratio_x10 = calc_ratio_x10(effective_file, effective_comp);

    pos = append_size(out, pos, out_cap, effective_file, 9u, 0u);
    pos = append_cstr(out, pos, out_cap, " : ");
    pos = append_size(out, pos, out_cap, effective_comp, 9u, 0u);
    pos = append_cstr(out, pos, out_cap, " = ");
    pos = append_ratio(out, pos, out_cap, ratio_x10);
    pos = append_cstr(out, pos, out_cap, " to 1 ");
    pos = append_char(out, pos, out_cap, (uint8_t)state);
    pos = append_char(out, pos, out_cap, (uint8_t)' ');
    pos = append_bytes(out, pos, out_cap, name, name_len);
    pos = append_char(out, pos, out_cap, (uint8_t)'\n');
    return pos;
}

/*
 * Format summary totals mirroring msg.mc:
 *   ACTION_LIST:       COMPACT_LIST_SUMMARY (8)
 *   ACTION_COMPRESS:   COMPACT_COMPRESS_SUMMARY (12)
 *   ACTION_UNCOMPRESS: COMPACT_UNCOMPRESS_SUMMARY (16)
 */
WASM_EXPORT uint32_t compact_format_summary(uint32_t action, uint8_t *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    uint32_t ratio_x10;

    if (out_cap == 0u) {
        return 0u;
    }

    ratio_x10 = calc_ratio_x10(g_total_file_size, g_total_compressed_size);

    if (action == ACTION_COMPRESS) {
        g_last_msg_id = COMPACT_COMPRESS_SUMMARY;
        pos = append_size(out, pos, out_cap, g_total_file_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " files within ");
        pos = append_size(out, pos, out_cap, g_total_dir_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " directories were compressed.\n");
        pos = append_size(out, pos, out_cap, g_total_file_size, 0u, 1u);
        pos = append_cstr(out, pos, out_cap, " total bytes of data are stored in ");
        pos = append_size(out, pos, out_cap, g_total_compressed_size, 0u, 1u);
        pos = append_cstr(out, pos, out_cap, " bytes.\nThe compression ratio is ");
        pos = append_ratio(out, pos, out_cap, ratio_x10);
        pos = append_cstr(out, pos, out_cap, " to 1.\n");
    } else if (action == ACTION_UNCOMPRESS) {
        g_last_msg_id = COMPACT_UNCOMPRESS_SUMMARY;
        pos = append_size(out, pos, out_cap, g_total_file_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " files within ");
        pos = append_size(out, pos, out_cap, g_total_dir_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " directories were uncompressed.\n");
    } else {
        g_last_msg_id = COMPACT_LIST_SUMMARY;
        pos = append_cstr(out, pos, out_cap, "Of ");
        pos = append_size(out, pos, out_cap, g_total_file_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " files within ");
        pos = append_size(out, pos, out_cap, g_total_dir_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " directories\n");
        pos = append_size(out, pos, out_cap, g_total_compressed_file_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " are compressed and ");
        pos = append_size(out, pos, out_cap, g_total_uncompressed_file_count, 0u, 0u);
        pos = append_cstr(out, pos, out_cap, " are not compressed.\n");
        pos = append_size(out, pos, out_cap, g_total_file_size, 0u, 1u);
        pos = append_cstr(out, pos, out_cap, " total bytes of data are stored in ");
        pos = append_size(out, pos, out_cap, g_total_compressed_size, 0u, 1u);
        pos = append_cstr(out, pos, out_cap, " bytes.\nThe compression ratio is ");
        pos = append_ratio(out, pos, out_cap, ratio_x10);
        pos = append_cstr(out, pos, out_cap, " to 1.\n");
    }

    return pos;
}
