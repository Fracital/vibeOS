/*
 * Standalone freestanding C -> WASM port of NT 5.1 Remote Boot Pin Utility (pin).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/remoteboot/pin/pin.c
 *   base/fs/rdr2/csc/inc/cscapi.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Page size constant from base/remoteboot/pin/pin.c */
#define RBPIN_PAGE_SIZE 4096u

/* Win32 attribute constant used in WalkDirectory (pin.c) */
#define FILE_ATTRIBUTE_DIRECTORY 0x00000010u

/* CSC copy status flags from base/fs/rdr2/csc/inc/cscapi.h */
#define FLAG_CSC_COPY_STATUS_DATA_LOCALLY_MODIFIED   0x00000001u
#define FLAG_CSC_COPY_STATUS_ATTRIB_LOCALLY_MODIFIED 0x00000002u
#define FLAG_CSC_COPY_STATUS_TIME_LOCALLY_MODIFIED   0x00000004u
#define FLAG_CSC_COPY_STATUS_STALE                   0x00000008u
#define FLAG_CSC_COPY_STATUS_LOCALLY_DELETED         0x00000010u
#define FLAG_CSC_COPY_STATUS_SPARSE                  0x00000020u
#define FLAG_CSC_COPY_STATUS_ORPHAN                  0x00000100u
#define FLAG_CSC_COPY_STATUS_SUSPECT                 0x00000200u
#define FLAG_CSC_COPY_STATUS_LOCALLY_CREATED         0x00000400u
#define FLAG_CSC_COPY_STATUS_IS_FILE                 0x80000000u
#define FLAG_CSC_COPY_STATUS_FILE_IN_USE             0x40000000u

/* CSC hint flags from base/fs/rdr2/csc/inc/cscapi.h */
#define FLAG_CSC_HINT_PIN_USER                0x00000001u
#define FLAG_CSC_HINT_PIN_INHERIT_USER        0x00000002u
#define FLAG_CSC_HINT_PIN_INHERIT_SYSTEM      0x00000004u
#define FLAG_CSC_HINT_CONSERVE_BANDWIDTH      0x00000008u
#define FLAG_CSC_HINT_PIN_SYSTEM              0x00000010u
#define FLAG_CSC_HINT_COMMAND_MASK            0xf0000000u
#define FLAG_CSC_HINT_COMMAND_ALTER_PIN_COUNT 0x80000000u

/* OPERATION enum from base/remoteboot/pin/pin.c */
#define OP_NONE             0u
#define OP_PIN              1u
#define OP_UNPIN            2u
#define OP_DELETE           3u
#define OP_QUERY            4u
#define OP_READ             5u
#define OP_QUERY_SPARSE     6u
#define OP_QUERY_FULL       7u
#define OP_QUERY_FREE       8u
#define OP_QUERY_NOT_IN_DB  9u
#define OP_QUERY_SYSTEM     10u
#define OP_QUERY_NOT_SYSTEM 11u

/* Action codes produced by OperateOnFile logic (pin.c) */
#define ACT_NONE          0u
#define ACT_PINNED        1u
#define ACT_SPARSE        2u
#define ACT_UNPINNED      3u
#define ACT_DELETED       4u
#define ACT_DELETE_FAILED 5u
#define ACT_READING       6u
#define ACT_PRINT         7u
#define ACT_NOT_IN_DB     8u

/* Buffer and table limits */
#define RBPIN_INPUT_CAP   512u
#define RBPIN_OUTPUT_CAP  4096u
#define RBPIN_PATH_CAP    128u
#define RBPIN_NAME_CAP    48u
#define RBPIN_MAX_ENTRIES 32u
#define RBPIN_INVALID_IDX 0xffffffffu

/* Static buffers to stay well under the 64 KiB wasm stack */
static uint8_t g_input_buf[RBPIN_INPUT_CAP];
static uint8_t g_output_buf[RBPIN_OUTPUT_CAP];
static uint8_t g_root_path[RBPIN_PATH_CAP];
static uint8_t g_prog_name[RBPIN_NAME_CAP];

/* Global options mirroring pin.c globals */
static uint32_t g_operation = OP_NONE;
static uint32_t g_recurse = 1u;       /* Recurse = TRUE */
static uint32_t g_totals_only = 0u;   /* TotalsOnly = FALSE */
static uint32_t g_skip_symbols = 1u;  /* SkipSymbols = TRUE */
static uint32_t g_skip_pagefile = 1u; /* SkipPagefile = TRUE */
static uint32_t g_debug_level = 1u;   /* DebugLevel = 1 */

static uint32_t g_root_len = 0u;
static uint32_t g_prog_len = 0u;
static uint32_t g_out_len = 0u;
static uint32_t g_last_count = 0u;
static uint32_t g_last_action = ACT_NONE;
static uint32_t g_last_pages_touched = 0u;

/*
 * Static container/entry table mirroring CONTAINER_ENTRY and DIRECTORY_ENTRY
 * plus CSC file state queried/modified by OperateOnFile in pin.c.
 */
static uint32_t g_entry_count = 0u;
static uint8_t  g_entry_used[RBPIN_MAX_ENTRIES];
static uint8_t  g_entry_is_dir[RBPIN_MAX_ENTRIES];
static uint8_t  g_entry_in_db[RBPIN_MAX_ENTRIES];
static uint8_t  g_entry_delete_ok[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_status[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_pin_count[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_hint_flags[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_file_size[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_parent[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_first_child[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_next_sibling[RBPIN_MAX_ENTRIES];
static uint32_t g_entry_path_len[RBPIN_MAX_ENTRIES];
static uint8_t  g_entry_path[RBPIN_MAX_ENTRIES][RBPIN_PATH_CAP];
static uint32_t g_entry_name_len[RBPIN_MAX_ENTRIES];
static uint8_t  g_entry_name[RBPIN_MAX_ENTRIES][RBPIN_NAME_CAP];

/* Freestanding byte/string helpers (no libc, no memcpy/memset builtins) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t a_len, const char *b) {
    uint32_t i = 0u;
    while (b[i] != 0) {
        if (i >= a_len) {
            return 0u;
        }
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (i == a_len) ? 1u : 0u;
}

static uint32_t str_eq_cs(const uint8_t *a, uint32_t a_len, const char *b) {
    uint32_t i = 0u;
    while (b[i] != 0) {
        if (i >= a_len) {
            return 0u;
        }
        if (a[i] != (uint8_t)b[i]) {
            return 0u;
        }
        i++;
    }
    return (i == a_len) ? 1u : 0u;
}

static uint32_t str_eq_bytes_ci(const uint8_t *a, uint32_t a_len,
                                const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0u; i < a_len; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

/* Output buffer formatting helpers */
static void out_reset(void) {
    g_out_len = 0u;
    g_output_buf[0] = 0u;
}

static void out_char(uint8_t c) {
    if (g_out_len + 1u < RBPIN_OUTPUT_CAP) {
        g_output_buf[g_out_len++] = c;
        g_output_buf[g_out_len] = 0u;
    }
}

static void out_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != 0) {
        out_char((uint8_t)s[i]);
        i++;
    }
}

static void out_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_char(s[i]);
    }
}

static void out_u32_dec(uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (v == 0u) {
        out_char((uint8_t)'0');
        return;
    }
    while (v != 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    while (n != 0u) {
        out_char(tmp[--n]);
    }
}

static void out_u32_hex(uint32_t v) {
    static const char hex[] = "0123456789abcdef";
    uint8_t tmp[8];
    uint32_t n = 0u;
    if (v == 0u) {
        out_char((uint8_t)'0');
        return;
    }
    while (v != 0u && n < 8u) {
        tmp[n++] = (uint8_t)hex[v & 0xfu];
        v >>= 4u;
    }
    while (n != 0u) {
        out_char(tmp[--n]);
    }
}

static uint32_t extract_basename(const uint8_t *path, uint32_t len, uint8_t *out_name) {
    uint32_t start = 0u;
    uint32_t i;
    uint32_t nlen = 0u;
    for (i = 0u; i < len; i++) {
        if (path[i] == (uint8_t)'\\' || path[i] == (uint8_t)'/') {
            start = i + 1u;
        }
    }
    for (i = start; i < len && nlen + 1u < RBPIN_NAME_CAP; i++) {
        out_name[nlen++] = path[i];
    }
    out_name[nlen] = 0u;
    return nlen;
}

static void strip_trailing_slash(uint8_t *path, uint32_t *len_io) {
    uint32_t len = *len_io;
    while (len > 1u && (path[len - 1u] == (uint8_t)'\\' || path[len - 1u] == (uint8_t)'/')) {
        len--;
        path[len] = 0u;
    }
    *len_io = len;
}

static uint32_t parse_operation_token(const uint8_t *tok, uint32_t len) {
    if (str_eq_ci(tok, len, "pin"))    return OP_PIN;
    if (str_eq_ci(tok, len, "unpin"))  return OP_UNPIN;
    if (str_eq_ci(tok, len, "delete")) return OP_DELETE;
    if (str_eq_ci(tok, len, "query"))  return OP_QUERY;
    if (str_eq_ci(tok, len, "sparse")) return OP_QUERY_SPARSE;
    if (str_eq_ci(tok, len, "full"))   return OP_QUERY_FULL;
    if (str_eq_ci(tok, len, "free"))   return OP_QUERY_FREE;
    if (str_eq_ci(tok, len, "read"))   return OP_READ;
    if (str_eq_ci(tok, len, "nid"))    return OP_QUERY_NOT_IN_DB;
    if (str_eq_ci(tok, len, "sys"))    return OP_QUERY_SYSTEM;
    if (str_eq_ci(tok, len, "nosys"))  return OP_QUERY_NOT_SYSTEM;
    return OP_NONE;
}

static void emit_usage(void) {
    out_reset();
    out_cstr("usage: ");
    if (g_prog_len != 0u) {
        out_bytes(g_prog_name, g_prog_len);
    } else {
        out_cstr("pin");
    }
    out_cstr(" [-d] [-t] <directory> <pin|unpin|delete|query|sparse|full|free|read|nid|sys|nosys>\n");
}

static void emit_status_line(const uint8_t *path, uint32_t path_len,
                             const char *tag, uint32_t pin_count,
                             uint32_t hint_flags, uint32_t status,
                             uint32_t hint_no_space) {
    out_bytes(path, path_len);
    out_cstr(" : ");
    if (tag != 0) {
        out_cstr(tag);
        out_cstr(" : ");
    }
    out_cstr("pin count ");
    out_u32_dec(pin_count);
    out_cstr(hint_no_space ? ", hintFlags " : ", hint flags ");
    out_u32_hex(hint_flags);
    out_cstr(", status ");
    out_u32_hex(status);
    out_char((uint8_t)'\n');
}

/*
 * Real page-stride read simulation matching OpenAndReadFile() in pin.c.
 * Touches offset 0, PAGE_SIZE, 2*PAGE_SIZE, ... while i < fileSize.
 */
static uint32_t compute_pages_touched(uint32_t file_size) {
    uint32_t i;
    uint32_t pages = 0u;
    for (i = 0u; i < file_size; i += RBPIN_PAGE_SIZE) {
        pages++;
        if (i > 0xffffffffu - RBPIN_PAGE_SIZE) {
            break;
        }
    }
    return pages;
}

/*
 * Core OperateOnFile() decision function ported from base/remoteboot/pin/pin.c.
 * Mutates *in_db_io, *status_io, *pin_count_io, *hint_flags_io and emits the
 * matching pin.c output line (respecting TotalsOnly).
 * Returns count (0 or 1).
 */
static uint32_t operate_on_state(uint32_t op,
                                 const uint8_t *path, uint32_t path_len,
                                 uint32_t *in_db_io,
                                 uint32_t *status_io,
                                 uint32_t *pin_count_io,
                                 uint32_t *hint_flags_io,
                                 uint32_t delete_ok,
                                 uint32_t file_size) {
    uint32_t in_db = *in_db_io;
    uint32_t status = *status_io;
    uint32_t pin_count = *pin_count_io;
    uint32_t hint_flags = *hint_flags_io;
    uint32_t count = 0u;
    uint32_t print_this = 0u;

    g_last_action = ACT_NONE;

    if (op == OP_PIN) {
        if (!in_db || (pin_count == 0u)) {
            in_db = 1u;
            pin_count = pin_count + 1u;
            if ((hint_flags & FLAG_CSC_HINT_PIN_USER) == 0u &&
                (hint_flags & FLAG_CSC_HINT_PIN_SYSTEM) == 0u) {
                hint_flags |= FLAG_CSC_HINT_PIN_USER;
            }
            status |= FLAG_CSC_COPY_STATUS_IS_FILE;
            status &= ~FLAG_CSC_COPY_STATUS_SPARSE;
            g_last_action = ACT_PINNED;
            if (!g_totals_only) {
                emit_status_line(path, path_len, "PINNED", pin_count, hint_flags, status, 0u);
            }
            count = 1u;
        } else if ((status & FLAG_CSC_COPY_STATUS_SPARSE) != 0u) {
            /* Note: pin.c always prints SPARSE even when TotalsOnly is TRUE. */
            g_last_action = ACT_SPARSE;
            emit_status_line(path, path_len, "SPARSE", pin_count, hint_flags, status, 0u);
        }
    } else if (op == OP_UNPIN) {
        if (in_db && (pin_count != 0u)) {
            pin_count = pin_count - 1u;
            if (pin_count == 0u) {
                hint_flags &= ~FLAG_CSC_HINT_PIN_USER;
            }
            g_last_action = ACT_UNPINNED;
            if (!g_totals_only) {
                emit_status_line(path, path_len, "UNPINNED", pin_count, hint_flags, status, 1u);
            }
            count = 1u;
        }
    } else if (op == OP_DELETE) {
        if (in_db) {
            if (delete_ok) {
                in_db = 0u;
                pin_count = 0u;
                hint_flags = 0u;
                status = 0u;
                g_last_action = ACT_DELETED;
                if (!g_totals_only) {
                    out_bytes(path, path_len);
                    out_cstr(" : DELETED\n");
                }
            } else {
                /* Note: pin.c always prints DELETE FAILED even when TotalsOnly is TRUE. */
                g_last_action = ACT_DELETE_FAILED;
                out_bytes(path, path_len);
                out_cstr(" : DELETE FAILED\n");
            }
            count = 1u;
        }
    } else if (op == OP_READ) {
        if (in_db &&
            ((hint_flags & FLAG_CSC_HINT_PIN_SYSTEM) != 0u) &&
            ((status & FLAG_CSC_COPY_STATUS_SPARSE) != 0u)) {
            uint32_t pages = compute_pages_touched(file_size);
            g_last_pages_touched += pages;
            status &= ~FLAG_CSC_COPY_STATUS_SPARSE;
            g_last_action = ACT_READING;
            if (!g_totals_only) {
                out_bytes(path, path_len);
                out_cstr(" : READING\n");
            }
            count = 1u;
        }
    } else {
        if (in_db) {
            if (op == OP_QUERY) {
                print_this = 1u;
            } else {
                if ((op == OP_QUERY_FREE) &&
                    ((hint_flags & FLAG_CSC_HINT_PIN_SYSTEM) == 0u)) {
                    print_this = 1u;
                }
                if ((op == OP_QUERY_SPARSE) &&
                    ((status & FLAG_CSC_COPY_STATUS_SPARSE) != 0u)) {
                    print_this = 1u;
                }
                if ((op == OP_QUERY_FULL) &&
                    ((status & FLAG_CSC_COPY_STATUS_SPARSE) == 0u)) {
                    print_this = 1u;
                }
                if ((op == OP_QUERY_SYSTEM) &&
                    ((hint_flags & FLAG_CSC_HINT_PIN_SYSTEM) != 0u)) {
                    print_this = 1u;
                }
                if ((op == OP_QUERY_NOT_SYSTEM) &&
                    ((hint_flags & FLAG_CSC_HINT_PIN_SYSTEM) == 0u)) {
                    print_this = 1u;
                }
            }
            if (print_this) {
                g_last_action = ACT_PRINT;
                if (!g_totals_only) {
                    emit_status_line(path, path_len, 0, pin_count, hint_flags, status, 0u);
                }
                count = 1u;
            }
        } else if ((op == OP_QUERY) || (op == OP_QUERY_NOT_IN_DB)) {
            g_last_action = ACT_NOT_IN_DB;
            if (!g_totals_only) {
                out_bytes(path, path_len);
                out_cstr(" : not in database\n");
            }
            count = 1u;
        }
    }

    *in_db_io = in_db;
    *status_io = status;
    *pin_count_io = pin_count;
    *hint_flags_io = hint_flags;
    return count;
}

/* Container list helpers mirroring CONTAINER_ENTRY macros in pin.c */
static void init_container(uint32_t idx, uint32_t parent_idx) {
    g_entry_parent[idx] = parent_idx;
    g_entry_first_child[idx] = RBPIN_INVALID_IDX;
    g_entry_next_sibling[idx] = RBPIN_INVALID_IDX;
}

static void insert_container(uint32_t parent_idx, uint32_t child_idx) {
    uint32_t cur;
    g_entry_parent[child_idx] = parent_idx;
    g_entry_next_sibling[child_idx] = RBPIN_INVALID_IDX;
    if (g_entry_first_child[parent_idx] == RBPIN_INVALID_IDX) {
        g_entry_first_child[parent_idx] = child_idx;
        return;
    }
    cur = g_entry_first_child[parent_idx];
    while (g_entry_next_sibling[cur] != RBPIN_INVALID_IDX) {
        cur = g_entry_next_sibling[cur];
    }
    g_entry_next_sibling[cur] = child_idx;
}

static uint32_t should_skip_file(const uint8_t *name, uint32_t name_len) {
    if (g_skip_pagefile && str_eq_ci(name, name_len, "pagefile.sys")) {
        return 1u;
    }
    return 0u;
}

static uint32_t should_skip_dir(const uint8_t *name, uint32_t name_len) {
    if (str_eq_cs(name, name_len, ".")) {
        return 1u;
    }
    if (str_eq_cs(name, name_len, "..")) {
        return 1u;
    }
    if (g_skip_symbols && str_eq_ci(name, name_len, "symbols")) {
        return 1u;
    }
    return 0u;
}

static uint32_t find_entry_by_path(const uint8_t *path, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < g_entry_count; i++) {
        if (g_entry_used[i] &&
            str_eq_bytes_ci(g_entry_path[i], g_entry_path_len[i], path, len)) {
            return i;
        }
    }
    return RBPIN_INVALID_IDX;
}

/* ---- Exported API ---- */

WASM_EXPORT uint8_t *rbpin_input_ptr(void) {
    return g_input_buf;
}

WASM_EXPORT uint32_t rbpin_input_cap(void) {
    return RBPIN_INPUT_CAP;
}

WASM_EXPORT uint8_t *rbpin_output_ptr(void) {
    return g_output_buf;
}

WASM_EXPORT uint32_t rbpin_output_len(void) {
    return g_out_len;
}

WASM_EXPORT void rbpin_reset(void) {
    uint32_t i;
    g_operation = OP_NONE;
    g_recurse = 1u;
    g_totals_only = 0u;
    g_skip_symbols = 1u;
    g_skip_pagefile = 1u;
    g_debug_level = 1u;
    g_root_len = 0u;
    g_prog_len = 0u;
    g_last_count = 0u;
    g_last_action = ACT_NONE;
    g_last_pages_touched = 0u;
    g_entry_count = 0u;
    zero_bytes(g_input_buf, RBPIN_INPUT_CAP);
    zero_bytes(g_root_path, RBPIN_PATH_CAP);
    zero_bytes(g_prog_name, RBPIN_NAME_CAP);
    for (i = 0u; i < RBPIN_MAX_ENTRIES; i++) {
        g_entry_used[i] = 0u;
        g_entry_is_dir[i] = 0u;
        g_entry_in_db[i] = 0u;
        g_entry_delete_ok[i] = 1u;
        g_entry_status[i] = 0u;
        g_entry_pin_count[i] = 0u;
        g_entry_hint_flags[i] = 0u;
        g_entry_file_size[i] = 0u;
        g_entry_parent[i] = RBPIN_INVALID_IDX;
        g_entry_first_child[i] = RBPIN_INVALID_IDX;
        g_entry_next_sibling[i] = RBPIN_INVALID_IDX;
        g_entry_path_len[i] = 0u;
        g_entry_name_len[i] = 0u;
    }
    out_reset();
}

WASM_EXPORT void rbpin_set_skip_options(uint32_t skip_symbols, uint32_t skip_pagefile) {
    g_skip_symbols = skip_symbols ? 1u : 0u;
    g_skip_pagefile = skip_pagefile ? 1u : 0u;
}

WASM_EXPORT void rbpin_set_flags(uint32_t recurse, uint32_t totals_only) {
    g_recurse = recurse ? 1u : 0u;
    g_totals_only = totals_only ? 1u : 0u;
}

WASM_EXPORT void rbpin_set_operation(uint32_t op) {
    g_operation = op;
}

WASM_EXPORT uint32_t rbpin_get_operation(void) {
    return g_operation;
}

WASM_EXPORT uint32_t rbpin_get_recurse(void) {
    return g_recurse;
}

WASM_EXPORT uint32_t rbpin_get_totals_only(void) {
    return g_totals_only;
}

WASM_EXPORT uint32_t rbpin_get_skip_symbols(void) {
    return g_skip_symbols;
}

WASM_EXPORT uint32_t rbpin_get_skip_pagefile(void) {
    return g_skip_pagefile;
}

WASM_EXPORT uint32_t rbpin_get_debug_level(void) {
    return g_debug_level;
}

WASM_EXPORT uint32_t rbpin_get_page_size(void) {
    return RBPIN_PAGE_SIZE;
}

WASM_EXPORT uint32_t rbpin_get_last_count(void) {
    return g_last_count;
}

WASM_EXPORT uint32_t rbpin_get_last_action(void) {
    return g_last_action;
}

WASM_EXPORT uint32_t rbpin_get_last_pages_touched(void) {
    return g_last_pages_touched;
}

WASM_EXPORT uint32_t rbpin_get_entry_count(void) {
    return g_entry_count;
}

/*
 * Parse command line stored in g_input_buf[0..len), matching wmain() in pin.c.
 * Format: "<prog> [-d] [-t] <directory> <op>"
 * Returns 0 on success, 1 on usage error (usage text written to output buffer).
 */
WASM_EXPORT uint32_t rbpin_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t argc = 0u;
    uint32_t tok_start[16];
    uint32_t tok_len[16];
    uint32_t idx;
    uint32_t c;
    uint32_t op;

    if (len > RBPIN_INPUT_CAP) {
        len = RBPIN_INPUT_CAP;
    }

    g_operation = OP_NONE;
    g_recurse = 1u;
    g_totals_only = 0u;
    g_root_len = 0u;
    g_prog_len = 0u;
    out_reset();

    while (pos < len && argc < 16u) {
        uint32_t start;
        while (pos < len &&
               (g_input_buf[pos] == (uint8_t)' ' ||
                g_input_buf[pos] == (uint8_t)'\t' ||
                g_input_buf[pos] == (uint8_t)'\r' ||
                g_input_buf[pos] == (uint8_t)'\n')) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        start = pos;
        while (pos < len &&
               g_input_buf[pos] != (uint8_t)' ' &&
               g_input_buf[pos] != (uint8_t)'\t' &&
               g_input_buf[pos] != (uint8_t)'\r' &&
               g_input_buf[pos] != (uint8_t)'\n') {
            pos++;
        }
        tok_start[argc] = start;
        tok_len[argc] = pos - start;
        argc++;
    }

    if (argc == 0u) {
        emit_usage();
        return 1u;
    }

    g_prog_len = tok_len[0];
    if (g_prog_len >= RBPIN_NAME_CAP) {
        g_prog_len = RBPIN_NAME_CAP - 1u;
    }
    copy_bytes(g_prog_name, &g_input_buf[tok_start[0]], g_prog_len);
    g_prog_name[g_prog_len] = 0u;

    idx = 1u;
    c = argc - 1u;
    while (c != 0u) {
        const uint8_t *a = &g_input_buf[tok_start[idx]];
        uint32_t alen = tok_len[idx];
        uint32_t j;
        if (alen == 0u || a[0] != (uint8_t)'-') {
            break;
        }
        for (j = 1u; j < alen; j++) {
            uint8_t ch = ascii_lower(a[j]);
            if (ch == (uint8_t)'d') {
                g_recurse = 0u;
            } else if (ch == (uint8_t)'t') {
                g_totals_only = 1u;
            } else {
                emit_usage();
                return 1u;
            }
        }
        idx++;
        c--;
    }

    if (c < 2u) {
        emit_usage();
        return 1u;
    }

    g_root_len = tok_len[idx];
    if (g_root_len >= RBPIN_PATH_CAP) {
        g_root_len = RBPIN_PATH_CAP - 1u;
    }
    copy_bytes(g_root_path, &g_input_buf[tok_start[idx]], g_root_len);
    g_root_path[g_root_len] = 0u;
    strip_trailing_slash(g_root_path, &g_root_len);

    op = parse_operation_token(&g_input_buf[tok_start[idx + 1u]], tok_len[idx + 1u]);
    if (op == OP_NONE) {
        emit_usage();
        return 1u;
    }

    g_operation = op;
    return 0u;
}

/*
 * Add an entry (directory or file) to the static CSC database/tree table.
 * Path is taken from g_input_buf[0..path_len).
 * Returns entry index (0..RBPIN_MAX_ENTRIES-1) or RBPIN_INVALID_IDX if full.
 */
WASM_EXPORT uint32_t rbpin_add_entry(uint32_t path_len,
                                     uint32_t parent_idx,
                                     uint32_t is_dir,
                                     uint32_t in_db,
                                     uint32_t status,
                                     uint32_t pin_count,
                                     uint32_t hint_flags,
                                     uint32_t file_size,
                                     uint32_t delete_ok) {
    uint32_t idx;
    if (g_entry_count >= RBPIN_MAX_ENTRIES) {
        return RBPIN_INVALID_IDX;
    }
    if (path_len >= RBPIN_PATH_CAP) {
        path_len = RBPIN_PATH_CAP - 1u;
    }
    idx = g_entry_count++;
    g_entry_used[idx] = 1u;
    g_entry_is_dir[idx] = is_dir ? 1u : 0u;
    g_entry_in_db[idx] = in_db ? 1u : 0u;
    g_entry_delete_ok[idx] = delete_ok ? 1u : 0u;
    g_entry_status[idx] = status;
    g_entry_pin_count[idx] = pin_count;
    g_entry_hint_flags[idx] = hint_flags;
    g_entry_file_size[idx] = file_size;
    copy_bytes(g_entry_path[idx], g_input_buf, path_len);
    g_entry_path[idx][path_len] = 0u;
    strip_trailing_slash(g_entry_path[idx], &path_len);
    g_entry_path_len[idx] = path_len;
    g_entry_name_len[idx] = extract_basename(g_entry_path[idx], path_len, g_entry_name[idx]);
    init_container(idx, parent_idx);
    if (parent_idx != RBPIN_INVALID_IDX && parent_idx < idx) {
        insert_container(parent_idx, idx);
    }
    return idx;
}

WASM_EXPORT uint32_t rbpin_get_entry_in_db(uint32_t idx) {
    return (idx < g_entry_count) ? (uint32_t)g_entry_in_db[idx] : 0u;
}

WASM_EXPORT uint32_t rbpin_get_entry_status(uint32_t idx) {
    return (idx < g_entry_count) ? g_entry_status[idx] : 0u;
}

WASM_EXPORT uint32_t rbpin_get_entry_pin_count(uint32_t idx) {
    return (idx < g_entry_count) ? g_entry_pin_count[idx] : 0u;
}

WASM_EXPORT uint32_t rbpin_get_entry_hint_flags(uint32_t idx) {
    return (idx < g_entry_count) ? g_entry_hint_flags[idx] : 0u;
}

/*
 * Direct OperateOnFile() invocation on a single entry by index.
 * Returns count (0 or 1).
 */
WASM_EXPORT uint32_t rbpin_operate_entry(uint32_t idx) {
    uint32_t in_db;
    uint32_t status;
    uint32_t pin_count;
    uint32_t hint_flags;
    uint32_t count;
    if (idx >= g_entry_count || !g_entry_used[idx]) {
        return 0u;
    }
    out_reset();
    g_last_pages_touched = 0u;
    in_db = (uint32_t)g_entry_in_db[idx];
    status = g_entry_status[idx];
    pin_count = g_entry_pin_count[idx];
    hint_flags = g_entry_hint_flags[idx];
    count = operate_on_state(g_operation,
                             g_entry_path[idx], g_entry_path_len[idx],
                             &in_db, &status, &pin_count, &hint_flags,
                             (uint32_t)g_entry_delete_ok[idx],
                             g_entry_file_size[idx]);
    g_entry_in_db[idx] = (uint8_t)in_db;
    g_entry_status[idx] = status;
    g_entry_pin_count[idx] = pin_count;
    g_entry_hint_flags[idx] = hint_flags;
    g_last_count = count;
    return count;
}

/*
 * WalkDirectory() implementation mirroring pin.c depth-first container traversal.
 * Starts from g_root_path (or entry 0 if g_root_len == 0).
 * Processes files first in each directory, then descends into subdirectories
 * unless Recurse == 0 or directory name is ".", "..", or "symbols" (when SkipSymbols).
 * Returns total count of files acted on / listed.
 */
WASM_EXPORT uint32_t rbpin_walk_directory(void) {
    uint32_t root_idx;
    uint32_t cur_dir;
    uint32_t count = 0u;
    uint32_t child;
    uint32_t pending_dirs[RBPIN_MAX_ENTRIES];
    uint32_t pending_top = 0u;
    uint32_t i;

    out_reset();
    g_last_pages_touched = 0u;

    if (g_root_len != 0u) {
        root_idx = find_entry_by_path(g_root_path, g_root_len);
    } else if (g_entry_count != 0u) {
        root_idx = 0u;
    } else {
        root_idx = RBPIN_INVALID_IDX;
    }

    if (root_idx == RBPIN_INVALID_IDX) {
        out_cstr("Error querying ");
        out_bytes(g_root_path, g_root_len);
        out_cstr(": 2\n");
        g_last_count = 0u;
        return 0u;
    }

    if (!g_entry_is_dir[root_idx]) {
        uint32_t in_db = (uint32_t)g_entry_in_db[root_idx];
        uint32_t status = g_entry_status[root_idx];
        uint32_t pin_count = g_entry_pin_count[root_idx];
        uint32_t hint_flags = g_entry_hint_flags[root_idx];
        count += operate_on_state(g_operation,
                                  g_entry_path[root_idx], g_entry_path_len[root_idx],
                                  &in_db, &status, &pin_count, &hint_flags,
                                  (uint32_t)g_entry_delete_ok[root_idx],
                                  g_entry_file_size[root_idx]);
        g_entry_in_db[root_idx] = (uint8_t)in_db;
        g_entry_status[root_idx] = status;
        g_entry_pin_count[root_idx] = pin_count;
        g_entry_hint_flags[root_idx] = hint_flags;
    } else {
        /* Explicit DFS stack preserving pin.c directory traversal order */
        pending_dirs[pending_top++] = root_idx;
        while (pending_top != 0u) {
            uint32_t dir_children[RBPIN_MAX_ENTRIES];
            uint32_t dir_child_count = 0u;
            cur_dir = pending_dirs[--pending_top];
            child = g_entry_first_child[cur_dir];
            while (child != RBPIN_INVALID_IDX) {
                if (!g_entry_is_dir[child]) {
                    if (!should_skip_file(g_entry_name[child], g_entry_name_len[child])) {
                        uint32_t in_db = (uint32_t)g_entry_in_db[child];
                        uint32_t status = g_entry_status[child];
                        uint32_t pin_count = g_entry_pin_count[child];
                        uint32_t hint_flags = g_entry_hint_flags[child];
                        count += operate_on_state(g_operation,
                                                  g_entry_path[child], g_entry_path_len[child],
                                                  &in_db, &status, &pin_count, &hint_flags,
                                                  (uint32_t)g_entry_delete_ok[child],
                                                  g_entry_file_size[child]);
                        g_entry_in_db[child] = (uint8_t)in_db;
                        g_entry_status[child] = status;
                        g_entry_pin_count[child] = pin_count;
                        g_entry_hint_flags[child] = hint_flags;
                    }
                } else if (g_recurse &&
                           !should_skip_dir(g_entry_name[child], g_entry_name_len[child]) &&
                           dir_child_count < RBPIN_MAX_ENTRIES) {
                    dir_children[dir_child_count++] = child;
                }
                child = g_entry_next_sibling[child];
            }
            /* Push in reverse order so first child directory is popped first */
            for (i = dir_child_count; i != 0u; i--) {
                if (pending_top < RBPIN_MAX_ENTRIES) {
                    pending_dirs[pending_top++] = dir_children[i - 1u];
                }
            }
        }
    }

    if (count != 0u) {
        out_u32_dec(count);
        out_cstr(g_totals_only ? " files\n" : " files listed\n");
    }

    g_last_count = count;
    return count;
}

/* Exposed CSC flag getters for host inspection/verification */
WASM_EXPORT uint32_t rbpin_flag_sparse(void) {
    return FLAG_CSC_COPY_STATUS_SPARSE;
}

WASM_EXPORT uint32_t rbpin_flag_pin_system(void) {
    return FLAG_CSC_HINT_PIN_SYSTEM;
}

WASM_EXPORT uint32_t rbpin_flag_pin_user(void) {
    return FLAG_CSC_HINT_PIN_USER;
}
