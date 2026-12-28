/*
 * Standalone freestanding C -> WASM port of NT 5.1 sort.exe option parser,
 * memory/two-pass planner, record splitter, key comparator, and in-memory sort.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/sort/sort.c
 *   base/fs/utils/sort/resource.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/sort/sort.c */
#define CTRL_Z                  0x1Au
#define MAX_IO                  2u
#define N_RUN_BUFS              2u
#define MAX_XFR_SIZE            (1u << 18)       /* 256 KiB */
#define MIN_MEMORY_SIZE         (160u * 1024u)   /* 160 KiB */
#define DEFAULT_MAX_REC_LENGTH  4096u
#define MIN_REC_LENGTH          128u
#define MAX_REC_LENGTH_LIMIT    65536u
#define TEMP_LENGTH             1000u
#define PAGE_SIZE               4096u
#define DEFAULT_SECTOR_SIZE     512u
#define PTR_SIZE                4u               /* 32-bit NT x86 pointer */
#define WCHAR_SIZE              2u               /* UTF-16LE wchar_t */
#define RUN_STRUCT_SIZE         72u              /* sizeof(run_t) on 32-bit NT */

#define CHAR_SINGLE_BYTE        0u
#define CHAR_MULTI_BYTE         1u
#define CHAR_UNICODE            2u

#define PHASE_INPUT             0u
#define PHASE_OUTPUT            1u

#define ROUND_UP(a, b)          ((((a) + (b) - 1u) / (b)) * (b))
#define ROUND_DOWN(a, b)        (((a) / (b)) * (b))

/* Option flags exposed for compact inspection */
#define SORT_OPT_USAGE          0x01u
#define SORT_OPT_REVERSE        0x02u
#define SORT_OPT_CASE_SENSITIVE 0x04u
#define SORT_OPT_HAS_POSITION   0x08u
#define SORT_OPT_HAS_LOCALE     0x10u
#define SORT_OPT_HAS_MEMORY     0x20u
#define SORT_OPT_HAS_OUTPUT     0x40u
#define SORT_OPT_HAS_REC_MAX    0x80u
#define SORT_OPT_HAS_TEMP       0x100u
#define SORT_OPT_HAS_INPUT      0x200u

/* Message IDs from base/fs/utils/sort/resource.h */
#define SORT_OK                 0u
#define SORT_USAGE_FIRST        100u
#define SORT_REC_TOO_BIG        200u
#define SORT_INVALID_LOCALE     201u
#define SORT_POSITION           202u
#define SORT_INVALID_SWITCH     203u
#define SORT_MAX_TOO_LARGE      204u
#define SORT_ONE_INPUT          205u
#define SORT_CHAR_CONVERSION    206u
#define SORT_NOT_ENOUGH_MEMORY  207u
#define SORT_REDIRECT_INPUT     300u
#define SORT_REDIRECT_OUTPUT    301u
#define SORT_MEM_TOO_LOW        302u
#define SORT_MEM_GT_PAGE        303u
#define SORT_INPUT_FILE         400u
#define SORT_OUTPUT_FILE        401u

/* Static buffer capacities (kept static to respect the 64 KiB wasm stack) */
#define SORT_CMD_CAP            1024u
#define SORT_INPUT_CAP          16384u
#define SORT_OUTPUT_CAP         16384u
#define SORT_PATH_CAP           260u
#define SORT_LOCALE_CAP         32u
#define SORT_MAX_RECS           512u

/* Static working buffers */
static uint8_t g_cmd_buf[SORT_CMD_CAP];
static uint8_t g_input_buf[SORT_INPUT_CAP];
static uint8_t g_output_buf[SORT_OUTPUT_CAP];
static uint8_t g_input_name[SORT_PATH_CAP];
static uint8_t g_output_name[SORT_PATH_CAP];
static uint8_t g_temp_dir[SORT_PATH_CAP];
static uint8_t g_locale[SORT_LOCALE_CAP];

/* Record descriptors for in-memory sorting */
static uint32_t g_rec_off[SORT_MAX_RECS];
static uint32_t g_rec_len[SORT_MAX_RECS];
static uint32_t g_normal_idx[SORT_MAX_RECS];
static uint32_t g_short_idx[SORT_MAX_RECS];
static uint32_t g_merge_tmp[SORT_MAX_RECS];

/* Parsed command-line options mirroring globals in sort.c */
static uint32_t g_opt_flags;
static uint32_t g_max_rec_length;
static uint32_t g_max_rec_bytes_internal;
static uint32_t g_max_rec_bytes_external;
static uint32_t g_reverse;
static uint32_t g_case_sensitive;
static uint32_t g_position;
static uint32_t g_user_memory_limit;
static uint32_t g_memory_limit;
static uint32_t g_input_buf_size;
static uint32_t g_output_buf_size;
static uint32_t g_temp_buf_size;
static uint32_t g_rec_buf_size;
static uint32_t g_rec_n_ptr_size;
static uint32_t g_input_chars;
static uint32_t g_output_chars;
static uint32_t g_phase;
static uint32_t g_two_pass;
static uint32_t g_run_limit;
static uint32_t g_n_runs;

/* Path/locale lengths */
static uint32_t g_input_name_len;
static uint32_t g_output_name_len;
static uint32_t g_temp_dir_len;
static uint32_t g_locale_len;

/* Last execution state and statistics */
static uint32_t g_last_error;
static uint32_t g_last_warning;
static uint32_t g_output_len;
static uint32_t g_total_recs;
static uint32_t g_normal_recs;
static uint32_t g_short_recs;
static uint32_t g_comparisons;
static uint32_t g_swaps;
static uint32_t g_truncated;
static uint32_t g_eof_ctrl_z;

/* Freestanding byte helpers (avoid emitting memcpy/memset) */
static void byte_zero(uint8_t *dst, uint32_t count)
{
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t byte_copy_clamped(uint8_t *dst, uint32_t cap,
                                  const uint8_t *src, uint32_t len)
{
    uint32_t i;
    uint32_t n = (len < cap) ? len : cap;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    if (n < cap) {
        dst[n] = 0u;
    } else if (cap > 0u) {
        dst[cap - 1u] = 0u;
    }
    return n;
}

static uint32_t ascii_lower(uint8_t c)
{
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint32_t)(c + 32u);
    }
    return (uint32_t)c;
}

static uint32_t is_space(uint8_t c)
{
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

/* Equivalent to _strnicmp(s, lit, len) == 0 where lit is lowercase ASCII */
static uint32_t strnicmp_lit(const uint8_t *s, uint32_t len, const char *lit)
{
    uint32_t i;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t lc = (uint8_t)lit[i];
        if (lc == 0u) {
            return 0u;
        }
        if (ascii_lower(s[i]) != (uint32_t)lc) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t streq_c(const uint8_t *s, uint32_t len)
{
    return (len == 1u && s[0] == (uint8_t)'C') ? 1u : 0u;
}

/* Parse unsigned/signed decimal integer matching atoi() prefix behavior */
static int32_t parse_atoi(const uint8_t *s, uint32_t len)
{
    uint32_t i = 0u;
    uint32_t neg = 0u;
    uint32_t val = 0u;

    while (i < len && is_space(s[i])) {
        i++;
    }
    if (i < len && (s[i] == (uint8_t)'-' || s[i] == (uint8_t)'+')) {
        if (s[i] == (uint8_t)'-') {
            neg = 1u;
        }
        i++;
    }
    while (i < len && s[i] >= (uint8_t)'0' && s[i] <= (uint8_t)'9') {
        uint32_t d = (uint32_t)(s[i] - (uint8_t)'0');
        if (val <= 214748364u) {
            val = val * 10u + d;
        }
        i++;
    }
    if (neg) {
        return -(int32_t)val;
    }
    return (int32_t)val;
}

static uint32_t next_token(const uint8_t *buf, uint32_t total,
                           uint32_t *pos, uint32_t *tok_off, uint32_t *tok_len)
{
    uint32_t p = *pos;
    uint32_t start;

    while (p < total && is_space(buf[p])) {
        p++;
    }
    if (p >= total) {
        *pos = p;
        return 0u;
    }

    if (buf[p] == (uint8_t)'"') {
        p++;
        start = p;
        while (p < total && buf[p] != (uint8_t)'"') {
            p++;
        }
        *tok_off = start;
        *tok_len = p - start;
        if (p < total && buf[p] == (uint8_t)'"') {
            p++;
        }
        *pos = p;
        return 1u;
    }

    start = p;
    while (p < total && !is_space(buf[p])) {
        p++;
    }
    *tok_off = start;
    *tok_len = p - start;
    *pos = p;
    return 1u;
}

static void reset_options_internal(void)
{
    g_opt_flags = 0u;
    g_max_rec_length = DEFAULT_MAX_REC_LENGTH;
    g_max_rec_bytes_internal = DEFAULT_MAX_REC_LENGTH * WCHAR_SIZE;
    g_max_rec_bytes_external = DEFAULT_MAX_REC_LENGTH;
    g_reverse = 0u;
    g_case_sensitive = 0u;
    g_position = 0u;
    g_user_memory_limit = 0u;
    g_memory_limit = 0u;
    g_input_buf_size = 0u;
    g_output_buf_size = 0u;
    g_temp_buf_size = 0u;
    g_rec_buf_size = 0u;
    g_rec_n_ptr_size = 0u;
    g_input_chars = CHAR_MULTI_BYTE;
    g_output_chars = CHAR_MULTI_BYTE;
    g_phase = PHASE_INPUT;
    g_two_pass = 0u;
    g_run_limit = 0u;
    g_n_runs = 0u;

    g_input_name_len = 0u;
    g_output_name_len = 0u;
    g_temp_dir_len = 0u;
    g_locale_len = 0u;
    byte_zero(g_input_name, SORT_PATH_CAP);
    byte_zero(g_output_name, SORT_PATH_CAP);
    byte_zero(g_temp_dir, SORT_PATH_CAP);
    byte_zero(g_locale, SORT_LOCALE_CAP);

    g_last_error = SORT_OK;
    g_last_warning = SORT_OK;
    g_output_len = 0u;
    g_total_recs = 0u;
    g_normal_recs = 0u;
    g_short_recs = 0u;
    g_comparisons = 0u;
    g_swaps = 0u;
    g_truncated = 0u;
    g_eof_ctrl_z = 0u;
}

WASM_EXPORT void sort_reset(void)
{
    reset_options_internal();
}

WASM_EXPORT uint32_t sort_get_cmd_ptr(void)
{
    return (uint32_t)(unsigned long)g_cmd_buf;
}

WASM_EXPORT uint32_t sort_get_cmd_cap(void)
{
    return SORT_CMD_CAP;
}

WASM_EXPORT uint32_t sort_get_input_ptr(void)
{
    return (uint32_t)(unsigned long)g_input_buf;
}

WASM_EXPORT uint32_t sort_get_input_cap(void)
{
    return SORT_INPUT_CAP;
}

WASM_EXPORT uint32_t sort_get_output_ptr(void)
{
    return (uint32_t)(unsigned long)g_output_buf;
}

WASM_EXPORT uint32_t sort_get_output_cap(void)
{
    return SORT_OUTPUT_CAP;
}

WASM_EXPORT uint32_t sort_get_output_len(void)
{
    return g_output_len;
}

WASM_EXPORT uint32_t sort_get_input_name_ptr(void)
{
    return (uint32_t)(unsigned long)g_input_name;
}

WASM_EXPORT uint32_t sort_get_input_name_len(void)
{
    return g_input_name_len;
}

WASM_EXPORT uint32_t sort_get_output_name_ptr(void)
{
    return (uint32_t)(unsigned long)g_output_name;
}

WASM_EXPORT uint32_t sort_get_output_name_len(void)
{
    return g_output_name_len;
}

WASM_EXPORT uint32_t sort_get_temp_dir_ptr(void)
{
    return (uint32_t)(unsigned long)g_temp_dir;
}

WASM_EXPORT uint32_t sort_get_temp_dir_len(void)
{
    return g_temp_dir_len;
}

WASM_EXPORT uint32_t sort_get_locale_ptr(void)
{
    return (uint32_t)(unsigned long)g_locale;
}

WASM_EXPORT uint32_t sort_get_locale_len(void)
{
    return g_locale_len;
}

/*
 * Parse command line switches matching read_args() and set_locale() in
 * base/fs/utils/sort/sort.c. Prefix matching order is preserved exactly:
 *   /?  /+n  /case_sensitive  /locale  /memory  /output
 *   /reverse  /record_maximum  /temporary
 * Note that /R and /RE match /reverse before /record_maximum, while /REC
 * matches /record_maximum.
 *
 * Returns SORT_OK (0) on success, SORT_USAGE_FIRST (100) for /?,
 * or SORT_* error code (201..205) on failure.
 */
WASM_EXPORT uint32_t sort_parse_args(uint32_t cmd_len)
{
    uint32_t total = (cmd_len < SORT_CMD_CAP) ? cmd_len : SORT_CMD_CAP;
    uint32_t pos = 0u;
    uint32_t off = 0u;
    uint32_t len = 0u;

    reset_options_internal();

    while (next_token(g_cmd_buf, total, &pos, &off, &len)) {
        const uint8_t *tok = &g_cmd_buf[off];
        if (len > 0u && tok[0] == (uint8_t)'/') {
            uint32_t slen = len - 1u;
            const uint8_t *sw = &tok[1];

            if (slen >= 1u && sw[0] == (uint8_t)'?') {
                g_opt_flags |= SORT_OPT_USAGE;
                g_last_error = SORT_USAGE_FIRST;
                return SORT_USAGE_FIRST;
            } else if (slen >= 1u && sw[0] == (uint8_t)'+') {
                int32_t p = parse_atoi(&sw[1], slen - 1u);
                if (p <= 0) {
                    g_last_error = SORT_POSITION;
                    return SORT_POSITION;
                }
                g_position = (uint32_t)(p - 1);
                g_opt_flags |= SORT_OPT_HAS_POSITION;
            } else if (strnicmp_lit(sw, slen, "case_sensitive")) {
                g_case_sensitive = 1u;
                g_opt_flags |= SORT_OPT_CASE_SENSITIVE;
            } else if (strnicmp_lit(sw, slen, "locale")) {
                uint32_t voff = 0u;
                uint32_t vlen = 0u;
                if (!next_token(g_cmd_buf, total, &pos, &voff, &vlen)) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                g_locale_len = byte_copy_clamped(g_locale, SORT_LOCALE_CAP,
                                                 &g_cmd_buf[voff], vlen);
                g_opt_flags |= SORT_OPT_HAS_LOCALE;
            } else if (strnicmp_lit(sw, slen, "memory")) {
                uint32_t voff = 0u;
                uint32_t vlen = 0u;
                int32_t m;
                if (!next_token(g_cmd_buf, total, &pos, &voff, &vlen)) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                m = parse_atoi(&g_cmd_buf[voff], vlen);
                g_user_memory_limit = (uint32_t)m;
                g_opt_flags |= SORT_OPT_HAS_MEMORY;
            } else if (strnicmp_lit(sw, slen, "output")) {
                uint32_t voff = 0u;
                uint32_t vlen = 0u;
                if ((g_opt_flags & SORT_OPT_HAS_OUTPUT) != 0u) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                if (!next_token(g_cmd_buf, total, &pos, &voff, &vlen)) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                g_output_name_len = byte_copy_clamped(g_output_name,
                                                      SORT_PATH_CAP,
                                                      &g_cmd_buf[voff], vlen);
                g_opt_flags |= SORT_OPT_HAS_OUTPUT;
            } else if (strnicmp_lit(sw, slen, "reverse")) {
                g_reverse = 1u;
                g_opt_flags |= SORT_OPT_REVERSE;
            } else if (strnicmp_lit(sw, slen, "record_maximum")) {
                uint32_t voff = 0u;
                uint32_t vlen = 0u;
                int32_t r;
                if (!next_token(g_cmd_buf, total, &pos, &voff, &vlen)) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                r = parse_atoi(&g_cmd_buf[voff], vlen);
                if (r < (int32_t)MIN_REC_LENGTH) {
                    r = (int32_t)MIN_REC_LENGTH;
                }
                if ((uint32_t)r >= MAX_REC_LENGTH_LIMIT) {
                    g_last_error = SORT_MAX_TOO_LARGE;
                    return SORT_MAX_TOO_LARGE;
                }
                g_max_rec_length = (uint32_t)r;
                g_opt_flags |= SORT_OPT_HAS_REC_MAX;
            } else if (strnicmp_lit(sw, slen, "temporary")) {
                uint32_t voff = 0u;
                uint32_t vlen = 0u;
                if ((g_opt_flags & SORT_OPT_HAS_TEMP) != 0u) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                if (!next_token(g_cmd_buf, total, &pos, &voff, &vlen)) {
                    g_last_error = SORT_INVALID_SWITCH;
                    return SORT_INVALID_SWITCH;
                }
                g_temp_dir_len = byte_copy_clamped(g_temp_dir, SORT_PATH_CAP,
                                                   &g_cmd_buf[voff], vlen);
                g_opt_flags |= SORT_OPT_HAS_TEMP;
            } else {
                g_last_error = SORT_INVALID_SWITCH;
                return SORT_INVALID_SWITCH;
            }
        } else {
            if ((g_opt_flags & SORT_OPT_HAS_INPUT) != 0u) {
                g_last_error = SORT_ONE_INPUT;
                return SORT_ONE_INPUT;
            }
            g_input_name_len = byte_copy_clamped(g_input_name, SORT_PATH_CAP,
                                                 tok, len);
            g_opt_flags |= SORT_OPT_HAS_INPUT;
        }
    }

    /* Validate locale matching set_locale() in sort.c */
    if ((g_opt_flags & SORT_OPT_HAS_LOCALE) != 0u) {
        if (!streq_c(g_locale, g_locale_len)) {
            g_last_error = SORT_INVALID_LOCALE;
            return SORT_INVALID_LOCALE;
        }
        g_input_chars = CHAR_SINGLE_BYTE;
        g_output_chars = CHAR_SINGLE_BYTE;
        g_max_rec_bytes_internal = g_max_rec_length;
        g_max_rec_bytes_external = g_max_rec_length;
    } else {
        g_input_chars = CHAR_MULTI_BYTE;
        g_output_chars = CHAR_MULTI_BYTE;
        g_max_rec_bytes_internal = g_max_rec_length * WCHAR_SIZE;
        g_max_rec_bytes_external = g_max_rec_length;
    }

    return SORT_OK;
}

/*
 * Memory limit and buffer planner matching init_mem() in sort.c.
 * Uses integer percentage scaling (90% when both input/output are disk files,
 * 45% otherwise) to avoid float/libm dependencies.
 *
 * Parameters:
 *   avail_phys_kb: available physical memory in KiB
 *   avail_page_kb: available pagefile memory in KiB
 *   both_disk:     1 if both input and output are disk files, 0 otherwise
 *   max_char_size: CPInfo.MaxCharSize (1 for SBCS, 2 for DBCS)
 *
 * Returns computed Memory_limit in bytes.
 */
WASM_EXPORT uint32_t sort_plan_memory(uint32_t avail_phys_kb,
                                      uint32_t avail_page_kb,
                                      uint32_t both_disk,
                                      uint32_t max_char_size)
{
    uint32_t mem_limit;
    uint32_t buf_size;
    uint32_t char_bytes;
    uint32_t rec_base;
    uint32_t vsize;
    uint32_t max_kb = 0xFFFFFFFFu / 1024u;

    g_last_warning = SORT_OK;

    if (g_user_memory_limit == 0u) {
        uint32_t base_kb = avail_phys_kb;
        uint32_t cap_kb = max_kb / 4u;
        uint32_t pct = both_disk ? 90u : 45u;
        uint32_t scaled_kb;

        if (base_kb > cap_kb) {
            base_kb = cap_kb;
        }
        scaled_kb = (base_kb / 100u) * pct + ((base_kb % 100u) * pct) / 100u;
        mem_limit = ROUND_UP(scaled_kb * 1024u, PAGE_SIZE);
    } else {
        if (g_user_memory_limit < (MIN_MEMORY_SIZE / 1024u)) {
            g_last_warning = SORT_MEM_TOO_LOW;
            mem_limit = MIN_MEMORY_SIZE;
        } else if (g_user_memory_limit > avail_page_kb) {
            g_last_warning = SORT_MEM_GT_PAGE;
            if (avail_page_kb > max_kb) {
                mem_limit = 0xFFFFE000u;
            } else {
                mem_limit = avail_page_kb * 1024u;
            }
        } else {
            uint32_t kb = (g_user_memory_limit > max_kb)
                          ? max_kb : g_user_memory_limit;
            mem_limit = ROUND_UP(kb * 1024u, PAGE_SIZE);
        }
    }

    if (mem_limit < MIN_MEMORY_SIZE) {
        mem_limit = MIN_MEMORY_SIZE;
    }

    /*
     * Calculate I/O buffer size: no more than 10% of memory split across
     * MAX_IO input and output buffers, rounded down to PAGE_SIZE, clamped
     * to [PAGE_SIZE, MAX_XFR_SIZE].
     */
    buf_size = (mem_limit / 10u) / (2u * MAX_IO);
    buf_size = ROUND_DOWN(buf_size, PAGE_SIZE);
    if (buf_size < PAGE_SIZE) {
        buf_size = PAGE_SIZE;
    }
    if (buf_size > MAX_XFR_SIZE) {
        buf_size = MAX_XFR_SIZE;
    }

    g_input_buf_size = buf_size;
    g_output_buf_size = buf_size;
    g_temp_buf_size = buf_size;

    char_bytes = (max_char_size > WCHAR_SIZE) ? max_char_size : WCHAR_SIZE;
    g_rec_buf_size = ROUND_UP(g_max_rec_length * char_bytes, PAGE_SIZE);

    rec_base = (g_max_rec_length > DEFAULT_MAX_REC_LENGTH)
               ? g_max_rec_length : DEFAULT_MAX_REC_LENGTH;
    g_rec_n_ptr_size = ROUND_UP(2u * rec_base * WCHAR_SIZE + 1000u * PTR_SIZE,
                                PAGE_SIZE);

    vsize = MAX_IO * (g_input_buf_size + g_temp_buf_size) +
            g_rec_buf_size + g_rec_n_ptr_size;

    if (vsize > mem_limit) {
        if (g_user_memory_limit != 0u &&
            g_user_memory_limit >= (MIN_MEMORY_SIZE / 1024u)) {
            g_last_warning = SORT_MEM_TOO_LOW;
        }
        mem_limit = vsize;
    }

    g_memory_limit = mem_limit;
    return mem_limit;
}

/*
 * Equivalent to merge_phase_runs_allowed() in sort.c.
 * overhead = MAX_IO * Out_buf + Rec_buf.
 */
WASM_EXPORT uint32_t sort_merge_runs_allowed(uint32_t mem_size,
                                             uint32_t temp_buf_sz)
{
    uint32_t overhead = MAX_IO * g_output_buf_size + g_rec_buf_size;
    uint32_t bytes_per_run = temp_buf_sz * N_RUN_BUFS +
                             g_max_rec_bytes_internal +
                             RUN_STRUCT_SIZE + PTR_SIZE;
    if (mem_size <= overhead || bytes_per_run == 0u) {
        return 0u;
    }
    return (mem_size - overhead) / bytes_per_run;
}

/*
 * Equivalent to two_pass_fit() in sort.c (32-bit internal size in bytes).
 */
WASM_EXPORT uint32_t sort_two_pass_fit(uint32_t internal_size,
                                       uint32_t mem_size,
                                       uint32_t temp_buf_sz)
{
    uint32_t sort_overhead;
    uint32_t mpra;
    uint32_t run_limit;
    uint32_t reserved;
    uint32_t temp;
    uint32_t est_runs;

    sort_overhead = MAX_IO * (g_output_buf_size + g_input_buf_size) +
                    g_rec_buf_size + g_max_rec_bytes_internal + PTR_SIZE;
    mpra = sort_merge_runs_allowed(mem_size, temp_buf_sz);
    if (mpra == 0u) {
        return 0u;
    }

    run_limit = 2u * mpra;
    reserved = sort_overhead + run_limit * (RUN_STRUCT_SIZE + PTR_SIZE);
    if (mem_size <= reserved) {
        return 0u;
    }

    temp = mem_size - reserved;
    est_runs = (internal_size / temp) + ((internal_size % temp) ? 1u : 0u);
    g_run_limit = run_limit;
    return (est_runs <= mpra) ? 1u : 0u;
}

/*
 * Equivalent to SBCS_compare / SBCS_case_compare in sort.c.
 * Compares two slices of g_input_buf starting at `position`.
 * Returns <0, 0, or >0.
 */
static int32_t compare_slices(const uint8_t *a, uint32_t len_a,
                              const uint8_t *b, uint32_t len_b,
                              uint32_t position,
                              uint32_t case_sensitive,
                              uint32_t reverse)
{
    uint32_t ia = (position < len_a) ? position : len_a;
    uint32_t ib = (position < len_b) ? position : len_b;
    int32_t cmp = 0;

    while (ia < len_a && ib < len_b) {
        uint32_t ca = case_sensitive ? (uint32_t)a[ia] : ascii_lower(a[ia]);
        uint32_t cb = case_sensitive ? (uint32_t)b[ib] : ascii_lower(b[ib]);
        if (ca != cb) {
            cmp = (ca < cb) ? -1 : 1;
            break;
        }
        ia++;
        ib++;
    }

    if (cmp == 0) {
        uint32_t rem_a = len_a - ia;
        uint32_t rem_b = len_b - ib;
        if (rem_a < rem_b) {
            cmp = -1;
        } else if (rem_a > rem_b) {
            cmp = 1;
        }
    }

    if (reverse) {
        cmp = -cmp;
    }
    return cmp;
}

WASM_EXPORT int32_t sort_compare_lines(uint32_t off_a, uint32_t len_a,
                                       uint32_t off_b, uint32_t len_b,
                                       uint32_t position,
                                       uint32_t case_sensitive,
                                       uint32_t reverse)
{
    if (off_a > SORT_INPUT_CAP || len_a > SORT_INPUT_CAP - off_a) {
        return 0;
    }
    if (off_b > SORT_INPUT_CAP || len_b > SORT_INPUT_CAP - off_b) {
        return 0;
    }
    return compare_slices(&g_input_buf[off_a], len_a,
                          &g_input_buf[off_b], len_b,
                          position, case_sensitive, reverse);
}

/* Iterative bottom-up stable merge sort over g_normal_idx[0..count) */
static void merge_sort_normal(uint32_t count)
{
    uint32_t width;
    for (width = 1u; width < count; width <<= 1) {
        uint32_t left;
        for (left = 0u; left < count; left += (width << 1)) {
            uint32_t mid = left + width;
            uint32_t right = mid + width;
            uint32_t i = left;
            uint32_t j;
            uint32_t k = left;

            if (mid > count) {
                mid = count;
            }
            if (right > count) {
                right = count;
            }
            j = mid;

            while (i < mid && j < right) {
                uint32_t ia = g_normal_idx[i];
                uint32_t ib = g_normal_idx[j];
                int32_t c;

                g_comparisons++;
                c = compare_slices(&g_input_buf[g_rec_off[ia]], g_rec_len[ia],
                                   &g_input_buf[g_rec_off[ib]], g_rec_len[ib],
                                   g_position, g_case_sensitive, g_reverse);
                if (c <= 0) {
                    g_merge_tmp[k++] = ia;
                    i++;
                } else {
                    g_merge_tmp[k++] = ib;
                    j++;
                    g_swaps++;
                }
            }
            while (i < mid) {
                g_merge_tmp[k++] = g_normal_idx[i++];
            }
            while (j < right) {
                g_merge_tmp[k++] = g_normal_idx[j++];
            }
            for (i = left; i < right; i++) {
                g_normal_idx[i] = g_merge_tmp[i];
            }
        }
    }
}

static void emit_record(uint32_t rec_id)
{
    uint32_t off = g_rec_off[rec_id];
    uint32_t len = g_rec_len[rec_id];
    uint32_t i;

    if (g_output_len + len + 2u > SORT_OUTPUT_CAP) {
        g_truncated = 1u;
        return;
    }
    for (i = 0u; i < len; i++) {
        g_output_buf[g_output_len++] = g_input_buf[off + i];
    }
    /* Match output_rec() in sort.c: records terminate with CR+LF */
    g_output_buf[g_output_len++] = (uint8_t)'\r';
    g_output_buf[g_output_len++] = (uint8_t)'\n';
}

/*
 * Run in-memory record splitting, short/normal partitioning, sorting, and
 * CRLF emission on g_input_buf[0..input_len) using the currently parsed
 * options (g_position, g_case_sensitive, g_reverse, g_max_rec_length).
 *
 * Returns SORT_OK (0) or SORT_REC_TOO_BIG (200).
 */
WASM_EXPORT uint32_t sort_run_buffer(uint32_t input_len)
{
    uint32_t total = (input_len < SORT_INPUT_CAP) ? input_len : SORT_INPUT_CAP;
    uint32_t p = 0u;

    g_phase = PHASE_INPUT;
    g_output_len = 0u;
    g_total_recs = 0u;
    g_normal_recs = 0u;
    g_short_recs = 0u;
    g_comparisons = 0u;
    g_swaps = 0u;
    g_truncated = 0u;
    g_eof_ctrl_z = 0u;
    g_last_error = SORT_OK;

    /* Scan records splitting on '\n', '\0', or CTRL_Z matching read_rec() */
    while (p < total && !g_eof_ctrl_z) {
        uint32_t start = p;
        uint32_t rec_len;
        uint32_t delim = 0u;
        uint32_t id;

        if (g_total_recs >= SORT_MAX_RECS) {
            g_truncated = 1u;
            break;
        }

        while (p < total) {
            uint8_t c = g_input_buf[p];
            if (c == (uint8_t)'\n' || c == 0u || c == CTRL_Z) {
                delim = c;
                break;
            }
            p++;
        }

        rec_len = p - start;
        if (rec_len > g_max_rec_length) {
            g_last_error = SORT_REC_TOO_BIG;
            return SORT_REC_TOO_BIG;
        }

        if (delim == CTRL_Z) {
            g_eof_ctrl_z = 1u;
            if (rec_len == 0u) {
                break; /* ignore zero-sized record at CTRL_Z */
            }
        }
        if (p < total) {
            p++; /* consume delimiter */
        }

        /* Strip trailing '\r' matching read_rec() */
        if (rec_len > 0u && g_input_buf[start + rec_len - 1u] == (uint8_t)'\r') {
            rec_len--;
        }

        id = g_total_recs++;
        g_rec_off[id] = start;
        g_rec_len[id] = rec_len;

        /* Partition short (len <= Position) vs normal (len > Position) */
        if (rec_len <= g_position) {
            g_short_idx[g_short_recs++] = id;
        } else {
            g_normal_idx[g_normal_recs++] = id;
        }
    }

    if (g_normal_recs > 1u) {
        merge_sort_normal(g_normal_recs);
    }

    g_phase = PHASE_OUTPUT;

    /* Match write_recs() in sort.c:
     *   Reverse == 1: normal records first, short records last.
     *   Reverse == 0: short records first, normal records last.
     */
    if (g_reverse) {
        uint32_t i;
        for (i = 0u; i < g_normal_recs; i++) {
            emit_record(g_normal_idx[i]);
        }
        for (i = 0u; i < g_short_recs; i++) {
            emit_record(g_short_idx[i]);
        }
    } else {
        uint32_t i;
        for (i = 0u; i < g_short_recs; i++) {
            emit_record(g_short_idx[i]);
        }
        for (i = 0u; i < g_normal_recs; i++) {
            emit_record(g_normal_idx[i]);
        }
    }

    return SORT_OK;
}

/* Option & state getters */
WASM_EXPORT uint32_t sort_get_opt_flags(void)      { return g_opt_flags; }
WASM_EXPORT uint32_t sort_get_reverse(void)        { return g_reverse; }
WASM_EXPORT uint32_t sort_get_case_sensitive(void) { return g_case_sensitive; }
WASM_EXPORT uint32_t sort_get_position(void)       { return g_position; }
WASM_EXPORT uint32_t sort_get_max_rec_length(void) { return g_max_rec_length; }
WASM_EXPORT uint32_t sort_get_memory_limit(void)   { return g_memory_limit; }
WASM_EXPORT uint32_t sort_get_user_mem_kb(void)    { return g_user_memory_limit; }
WASM_EXPORT uint32_t sort_get_io_buf_size(void)    { return g_input_buf_size; }
WASM_EXPORT uint32_t sort_get_rec_buf_size(void)   { return g_rec_buf_size; }
WASM_EXPORT uint32_t sort_get_rec_n_ptr_size(void) { return g_rec_n_ptr_size; }
WASM_EXPORT uint32_t sort_get_input_chars(void)    { return g_input_chars; }
WASM_EXPORT uint32_t sort_get_output_chars(void)   { return g_output_chars; }
WASM_EXPORT uint32_t sort_get_phase(void)          { return g_phase; }
WASM_EXPORT uint32_t sort_get_two_pass(void)       { return g_two_pass; }
WASM_EXPORT uint32_t sort_get_run_limit(void)      { return g_run_limit; }
WASM_EXPORT uint32_t sort_get_n_runs(void)         { return g_n_runs; }
WASM_EXPORT uint32_t sort_get_last_error(void)     { return g_last_error; }
WASM_EXPORT uint32_t sort_get_last_warning(void)   { return g_last_warning; }
WASM_EXPORT uint32_t sort_get_total_recs(void)     { return g_total_recs; }
WASM_EXPORT uint32_t sort_get_normal_recs(void)    { return g_normal_recs; }
WASM_EXPORT uint32_t sort_get_short_recs(void)     { return g_short_recs; }
WASM_EXPORT uint32_t sort_get_comparisons(void)    { return g_comparisons; }
WASM_EXPORT uint32_t sort_get_swaps(void)          { return g_swaps; }
WASM_EXPORT uint32_t sort_get_truncated(void)      { return g_truncated; }
WASM_EXPORT uint32_t sort_get_eof_ctrl_z(void)     { return g_eof_ctrl_z; }
