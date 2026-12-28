/*
 * Standalone freestanding C->WASM port of NT 5.1 Headless Boot.ini WMI Provider (bootprov).
 *
 * Source references (/home/dev/src/NT5.1/Source/XPSP1/NT/base/headless/bootprov/):
 *   - bootini.h: BootLoaderParams (Default[256], Delay, Redirect[32]), CBootInstPro, g_cObj, g_cLock
 *   - bootinstprov.mof: OSParameters, BootLoaderParameters, ValueMap {"com1","com2","biossettings","no"}
 *   - bootinstprov.cpp: CBootInstPro::Initialize, GetObjectAsync("BootLoaderParameters=@"), PutInstanceAsync
 *   - getparams.cpp: ParseLine, ParseBootFile, GetLoaderParameters
 *   - save.cpp: WriteDefaultParams, WriteOSLine, SaveBootFile
 *   - utils.cpp: IDS_RegBootDirKey, IDS_BootIni, IDS_CBootIni, IDS_RegCurrentNTVersionSetup, GetBootFileName
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* WBEM / COM status codes used in bootini.h and bootinstprov.cpp */
#define WBEM_S_NO_ERROR            0x00000000u
#define WBEM_S_INITIALIZED         0x00000000u
#define WBEM_E_FAILED              0x80041001u
#define WBEM_E_INVALID_PARAMETER   0x80041008u
#define WBEM_E_NOT_SUPPORTED       0x8004100Cu

/* Boot.ini sizing limits (matching bootini.h BootLoaderParams) */
#define BP_MAX_DEFAULT             256u
#define BP_MAX_REDIRECT            32u
#define BP_MAX_OS_ENTRIES          16u
#define BP_MAX_DIR                 192u
#define BP_MAX_OS_NAME             128u
#define BP_MAX_REST                192u
#define BP_MAX_PATH                260u
#define BP_IO_BUF_SIZE             4096u
#define BP_DEFAULT_DELAY           30u

/* OSParameters switch flags (getparams.cpp / bootinstprov.mof) */
#define BP_OS_FLAG_REDIRECT        0x01u
#define BP_OS_FLAG_DEBUG           0x02u
#define BP_OS_FLAG_FASTDETECT      0x04u

/* Redirect ValueMap codes (bootinstprov.mof) */
#define BP_REDIR_NO                0u
#define BP_REDIR_COM1              1u
#define BP_REDIR_COM2              2u
#define BP_REDIR_BIOSSETTINGS      3u
#define BP_REDIR_UNKNOWN           0xFFFFFFFFu

/* Provider registration capability flags (bootinstprov.mof) */
#define BP_CAP_SUPPORTS_PUT        0x01u
#define BP_CAP_SUPPORTS_GET        0x02u
#define BP_CAP_SUPPORTS_DELETE     0x00u
#define BP_CAP_SUPPORTS_ENUM       0x00u

/*
 * Static OSParameters entry (bootinstprov.mof / getparams.cpp)
 */
typedef struct {
    uint8_t  used;
    uint8_t  flags; /* BP_OS_FLAG_* */
    uint8_t  reserved[2];
    uint32_t dir_len;
    uint32_t os_len;
    uint32_t rest_len;
    uint8_t  directory[BP_MAX_DIR];
    uint8_t  operating_system[BP_MAX_OS_NAME];
    uint8_t  rest[BP_MAX_REST];
} bp_os_entry_t;

/*
 * Static BootLoaderParams state (bootini.h) plus redirectbaudrate and OS table
 */
typedef struct {
    uint8_t  default_name[BP_MAX_DEFAULT];   /* OSParameters.OperatingSystem of default */
    uint8_t  default_dir[BP_MAX_DEFAULT];    /* BootLoaderParams.Default directory path */
    uint8_t  redirect[BP_MAX_REDIRECT];      /* BootLoaderParams.Redirect */
    uint32_t delay;                          /* BootLoaderParams.Delay (timeout=) */
    uint32_t redirect_baud_rate;             /* redirectbaudrate= (0 if unset) */
    uint32_t redirect_code;                  /* BP_REDIR_* */
    uint32_t os_count;
    uint32_t default_index;                  /* index into os_entries, or 0xFFFFFFFFu */
    uint8_t  has_boot_loader_section;
    uint8_t  has_os_section;
    uint8_t  initialized;
    uint8_t  dirty;
    uint32_t obj_ref_count;                  /* g_cObj / m_cRef */
    uint32_t lock_count;                     /* g_cLock */
    uint32_t last_status;                    /* last WBEM_* status */
    uint8_t  boot_file_path[BP_MAX_PATH];    /* resolved boot.ini path */
    bp_os_entry_t os_entries[BP_MAX_OS_ENTRIES];
} bp_state_t;

/* Static buffers: no heap allocations, no struct copies */
static bp_state_t g_bp;
static uint8_t g_in_buf[BP_IO_BUF_SIZE];
static uint8_t g_out_buf[BP_IO_BUF_SIZE];
static uint8_t g_tmp_buf[BP_MAX_PATH];

/* Constants from utils.cpp and save.cpp */
static const uint8_t k_boot_ini[]        = "boot.ini";
static const uint8_t k_c_boot_ini[]      = "c:\\boot.ini";
static const uint8_t k_boot_bak[]        = "boot.bak";
static const uint8_t k_reg_setup_key[]   = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Setup";
static const uint8_t k_reg_boot_dir[]    = "BootDir";
static const uint8_t k_prov_clsid[]      = "{22CB8761-914A-11cf-B705-00AA0062CBB8}";
static const uint8_t k_prov_name[]       = "bootinstprov";
static const uint8_t k_obj_path[]        = "BootLoaderParameters=@";

/* Section and key literals from getparams.cpp / save.cpp */
static const uint8_t k_sec_bootloader[]  = "[boot loader]";
static const uint8_t k_sec_os[]          = "[operating systems]";
static const uint8_t k_key_default[]     = "default";
static const uint8_t k_key_redirect[]    = "redirect";
static const uint8_t k_key_baudrate[]    = "redirectbaudrate";
static const uint8_t k_key_timeout[]     = "timeout";
static const uint8_t k_sw_redirect[]     = "/redirect";
static const uint8_t k_sw_debug[]        = "/debug";
static const uint8_t k_sw_fastdetect[]   = "/fastdetect";
static const uint8_t k_redir_no[]        = "no";
static const uint8_t k_redir_com1[]      = "com1";
static const uint8_t k_redir_com2[]      = "com2";
static const uint8_t k_redir_bios[]      = "biossettings";
static const uint8_t k_redir_usebios[]   = "usebiossettings";

/* Freestanding byte/string helpers (no libc memcpy/memset) */
static void bp_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t bp_cstr_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint32_t bp_copy_bytes(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t n = src_len;
    uint32_t i;
    if (dst_cap == 0u) {
        return 0u;
    }
    if (n >= dst_cap) {
        n = dst_cap - 1u;
    }
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    return n;
}

static uint32_t bp_append_bytes(uint8_t *dst, uint32_t dst_cap, uint32_t pos, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (pos >= dst_cap) {
            break;
        }
        dst[pos++] = src[i];
    }
    return pos;
}

static uint32_t bp_append_cstr(uint8_t *dst, uint32_t dst_cap, uint32_t pos, const uint8_t *s) {
    return bp_append_bytes(dst, dst_cap, pos, s, bp_cstr_len(s));
}

static uint32_t bp_append_u32(uint8_t *dst, uint32_t dst_cap, uint32_t pos, uint32_t val) {
    uint8_t digits[12];
    uint32_t count = 0u;
    uint32_t i;
    if (val == 0u) {
        if (pos < dst_cap) {
            dst[pos++] = '0';
        }
        return pos;
    }
    while (val > 0u && count < 12u) {
        uint32_t q = val / 10u;
        uint32_t r = val - q * 10u;
        digits[count++] = (uint8_t)('0' + r);
        val = q;
    }
    for (i = 0; i < count; i++) {
        if (pos >= dst_cap) {
            break;
        }
        dst[pos++] = digits[count - 1u - i];
    }
    return pos;
}

static uint8_t bp_to_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static int32_t bp_eq_ci_n(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0; i < alen; i++) {
        if (bp_to_lower(a[i]) != bp_to_lower(b[i])) {
            return 0;
        }
    }
    return 1;
}

static int32_t bp_starts_with_ci(const uint8_t *s, uint32_t slen, const uint8_t *prefix) {
    uint32_t plen = bp_cstr_len(prefix);
    uint32_t i;
    if (slen < plen) {
        return 0;
    }
    for (i = 0; i < plen; i++) {
        if (bp_to_lower(s[i]) != bp_to_lower(prefix[i])) {
            return 0;
        }
    }
    return 1;
}

static int32_t bp_eq_cstr_ci(const uint8_t *a, uint32_t alen, const uint8_t *b) {
    return bp_eq_ci_n(a, alen, b, bp_cstr_len(b));
}

static uint32_t bp_trim_left(const uint8_t *s, uint32_t len, uint32_t pos) {
    while (pos < len && (s[pos] == ' ' || s[pos] == '\t')) {
        pos++;
    }
    return pos;
}

static uint32_t bp_trim_right(const uint8_t *s, uint32_t start, uint32_t end) {
    while (end > start && (s[end - 1u] == ' ' || s[end - 1u] == '\t')) {
        end--;
    }
    return end;
}

static int32_t bp_parse_u32(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    uint32_t saw_digit = 0u;
    while (i < len && (s[i] == ' ' || s[i] == '\t')) {
        i++;
    }
    while (i < len && s[i] >= '0' && s[i] <= '9') {
        uint32_t d = (uint32_t)(s[i] - '0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0;
        }
        val = val * 10u + d;
        saw_digit = 1u;
        i++;
    }
    if (!saw_digit) {
        return 0;
    }
    *out = val;
    return 1;
}

static uint32_t bp_classify_redirect(const uint8_t *s, uint32_t len) {
    if (bp_eq_cstr_ci(s, len, k_redir_no)) {
        return BP_REDIR_NO;
    }
    if (bp_eq_cstr_ci(s, len, k_redir_com1)) {
        return BP_REDIR_COM1;
    }
    if (bp_eq_cstr_ci(s, len, k_redir_com2)) {
        return BP_REDIR_COM2;
    }
    if (bp_eq_cstr_ci(s, len, k_redir_bios) || bp_eq_cstr_ci(s, len, k_redir_usebios)) {
        return BP_REDIR_BIOSSETTINGS;
    }
    return BP_REDIR_UNKNOWN;
}

static int32_t bp_is_valid_baud(uint32_t rate) {
    /* Standard NT headless serial console baud rates; 0 means unset */
    if (rate == 0u || rate == 9600u || rate == 19200u ||
        rate == 38400u || rate == 57600u || rate == 115200u) {
        return 1;
    }
    return 0;
}

static void bp_clear_os_entry(bp_os_entry_t *e) {
    e->used = 0u;
    e->flags = 0u;
    e->dir_len = 0u;
    e->os_len = 0u;
    e->rest_len = 0u;
    bp_zero(e->directory, BP_MAX_DIR);
    bp_zero(e->operating_system, BP_MAX_OS_NAME);
    bp_zero(e->rest, BP_MAX_REST);
}

static void bp_reset_state(void) {
    uint32_t i;
    bp_zero(g_bp.default_name, BP_MAX_DEFAULT);
    bp_zero(g_bp.default_dir, BP_MAX_DEFAULT);
    bp_copy_bytes(g_bp.redirect, BP_MAX_REDIRECT, k_redir_no, bp_cstr_len(k_redir_no));
    g_bp.delay = BP_DEFAULT_DELAY;
    g_bp.redirect_baud_rate = 0u;
    g_bp.redirect_code = BP_REDIR_NO;
    g_bp.os_count = 0u;
    g_bp.default_index = 0xFFFFFFFFu;
    g_bp.has_boot_loader_section = 0u;
    g_bp.has_os_section = 0u;
    g_bp.dirty = 0u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    bp_copy_bytes(g_bp.boot_file_path, BP_MAX_PATH, k_c_boot_ini, bp_cstr_len(k_c_boot_ini));
    for (i = 0; i < BP_MAX_OS_ENTRIES; i++) {
        bp_clear_os_entry(&g_bp.os_entries[i]);
    }
}

/*
 * ParseLine port (getparams.cpp):
 * Splits "<dir>=<options>" into Directory, OperatingSystem (quoted string),
 * /redirect, /debug, /fastdetect boolean flags, and Rest.
 * Returns WBEM_S_NO_ERROR or WBEM_E_FAILED (e.g. unclosed quote).
 */
static uint32_t bp_parse_os_line(bp_os_entry_t *entry, const uint8_t *line, uint32_t line_len, uint32_t eq_pos) {
    uint32_t dir_end;
    uint32_t pos;
    uint32_t rest_pos = 0u;

    bp_clear_os_entry(entry);

    dir_end = bp_trim_right(line, 0u, eq_pos);
    if (dir_end == 0u) {
        return WBEM_E_FAILED;
    }
    entry->dir_len = bp_copy_bytes(entry->directory, BP_MAX_DIR, line, dir_end);

    pos = eq_pos + 1u;
    while (pos < line_len) {
        uint32_t tok_start;
        uint32_t tok_end;
        uint32_t tok_len;

        pos = bp_trim_left(line, line_len, pos);
        if (pos >= line_len) {
            break;
        }

        if (line[pos] == '"') {
            /* Quoted OS display name (getparams.cpp preserves quotes around OperatingSystem) */
            tok_start = pos;
            pos++;
            while (pos < line_len && line[pos] != '"') {
                pos++;
            }
            if (pos >= line_len) {
                /* Unclosed quote -> WBEM_E_FAILED as in getparams.cpp */
                bp_clear_os_entry(entry);
                return WBEM_E_FAILED;
            }
            pos++; /* include closing quote */
            tok_len = pos - tok_start;
            entry->os_len = bp_copy_bytes(entry->operating_system, BP_MAX_OS_NAME,
                                          line + tok_start, tok_len);
            continue;
        }

        tok_start = pos;
        if (line[pos] == '/') {
            pos++;
        }
        while (pos < line_len && line[pos] != ' ' && line[pos] != '\t' && line[pos] != '/') {
            pos++;
        }
        tok_end = pos;
        tok_len = tok_end - tok_start;

        if (bp_eq_cstr_ci(line + tok_start, tok_len, k_sw_redirect)) {
            entry->flags |= BP_OS_FLAG_REDIRECT;
            continue;
        }
        if (bp_eq_cstr_ci(line + tok_start, tok_len, k_sw_debug)) {
            entry->flags |= BP_OS_FLAG_DEBUG;
            continue;
        }
        if (bp_eq_cstr_ci(line + tok_start, tok_len, k_sw_fastdetect)) {
            entry->flags |= BP_OS_FLAG_FASTDETECT;
            continue;
        }

        /* Append remaining option to Rest, space-separated */
        if (rest_pos > 0u && rest_pos < BP_MAX_REST - 1u) {
            g_tmp_buf[rest_pos++] = ' ';
        }
        rest_pos = bp_append_bytes(g_tmp_buf, BP_MAX_REST - 1u, rest_pos, line + tok_start, tok_len);
    }

    entry->rest_len = bp_copy_bytes(entry->rest, BP_MAX_REST, g_tmp_buf, rest_pos);
    entry->used = 1u;
    return WBEM_S_NO_ERROR;
}

static uint32_t bp_resolve_default_index(void) {
    uint32_t def_len = bp_cstr_len(g_bp.default_dir);
    uint32_t i;
    g_bp.default_index = 0xFFFFFFFFu;
    bp_zero(g_bp.default_name, BP_MAX_DEFAULT);
    if (def_len == 0u) {
        return WBEM_S_NO_ERROR;
    }
    for (i = 0; i < g_bp.os_count; i++) {
        bp_os_entry_t *e = &g_bp.os_entries[i];
        if (e->used && bp_eq_ci_n(e->directory, e->dir_len, g_bp.default_dir, def_len)) {
            g_bp.default_index = i;
            bp_copy_bytes(g_bp.default_name, BP_MAX_DEFAULT, e->operating_system, e->os_len);
            return WBEM_S_NO_ERROR;
        }
    }
    return WBEM_E_FAILED;
}

/*
 * Exported buffer accessors for host/JS integration (zero imports).
 */
WASM_EXPORT uint32_t bp_get_input_buf(void) {
    return (uint32_t)(uintptr_t)&g_in_buf[0];
}

WASM_EXPORT uint32_t bp_get_input_cap(void) {
    return BP_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t bp_get_output_buf(void) {
    return (uint32_t)(uintptr_t)&g_out_buf[0];
}

WASM_EXPORT uint32_t bp_get_output_cap(void) {
    return BP_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t bp_get_path_buf(void) {
    return (uint32_t)(uintptr_t)&g_bp.boot_file_path[0];
}

WASM_EXPORT uint32_t bp_get_path_cap(void) {
    return BP_MAX_PATH;
}

/*
 * Provider lifecycle (bootinstprov.cpp: CBootInstPro::Initialize, AddRef, Release)
 */
WASM_EXPORT uint32_t bp_init(void) {
    bp_reset_state();
    g_bp.initialized = 1u;
    g_bp.obj_ref_count = 1u;
    g_bp.lock_count = 0u;
    g_bp.last_status = WBEM_S_INITIALIZED;
    return WBEM_S_INITIALIZED;
}

WASM_EXPORT uint32_t bp_add_ref(void) {
    g_bp.obj_ref_count++;
    return g_bp.obj_ref_count;
}

WASM_EXPORT uint32_t bp_release(void) {
    if (g_bp.obj_ref_count > 0u) {
        g_bp.obj_ref_count--;
    }
    return g_bp.obj_ref_count;
}

WASM_EXPORT uint32_t bp_lock_server(uint32_t lock_flag) {
    if (lock_flag) {
        g_bp.lock_count++;
    } else if (g_bp.lock_count > 0u) {
        g_bp.lock_count--;
    }
    return g_bp.lock_count;
}

WASM_EXPORT uint32_t bp_get_capabilities(void) {
    return (uint32_t)(BP_CAP_SUPPORTS_PUT | BP_CAP_SUPPORTS_GET |
                      BP_CAP_SUPPORTS_DELETE | BP_CAP_SUPPORTS_ENUM);
}

WASM_EXPORT uint32_t bp_get_last_status(void) {
    return g_bp.last_status;
}

/*
 * GetBootFileName port (utils.cpp):
 * Combines registry BootDir value (if non-empty in g_in_buf) with "boot.ini",
 * or falls back to "c:\\boot.ini".
 * Returns length written to g_bp.boot_file_path.
 */
WASM_EXPORT uint32_t bp_resolve_boot_file_name(uint32_t boot_dir_len) {
    uint32_t pos = 0u;
    uint32_t i;
    if (boot_dir_len > BP_MAX_PATH - 16u) {
        boot_dir_len = BP_MAX_PATH - 16u;
    }
    if (boot_dir_len == 0u) {
        pos = bp_copy_bytes(g_bp.boot_file_path, BP_MAX_PATH, k_c_boot_ini, bp_cstr_len(k_c_boot_ini));
        return pos;
    }
    for (i = 0; i < boot_dir_len; i++) {
        g_bp.boot_file_path[pos++] = g_in_buf[i];
    }
    if (g_bp.boot_file_path[pos - 1u] != '\\' && g_bp.boot_file_path[pos - 1u] != '/') {
        g_bp.boot_file_path[pos++] = '\\';
    }
    pos = bp_append_cstr(g_bp.boot_file_path, BP_MAX_PATH - 1u, pos, k_boot_ini);
    g_bp.boot_file_path[pos] = 0u;
    return pos;
}

/*
 * Copy provider metadata strings into g_out_buf:
 *   which=0: provider name ("bootinstprov")
 *   which=1: CLSID ("{22CB8761-914A-11cf-B705-00AA0062CBB8}")
 *   which=2: registry key (IDS_RegCurrentNTVersionSetup)
 *   which=3: registry value (IDS_RegBootDirKey)
 *   which=4: backup filename ("boot.bak")
 *   which=5: default object path ("BootLoaderParameters=@")
 */
WASM_EXPORT uint32_t bp_get_metadata_str(uint32_t which) {
    const uint8_t *s = k_prov_name;
    if (which == 1u) {
        s = k_prov_clsid;
    } else if (which == 2u) {
        s = k_reg_setup_key;
    } else if (which == 3u) {
        s = k_reg_boot_dir;
    } else if (which == 4u) {
        s = k_boot_bak;
    } else if (which == 5u) {
        s = k_obj_path;
    }
    return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, s, bp_cstr_len(s));
}

/*
 * Check object path against "BootLoaderParameters=@" (bootinstprov.cpp: GetObjectAsync).
 * Path is read from g_in_buf[0..path_len).
 */
WASM_EXPORT uint32_t bp_check_object_path(uint32_t path_len) {
    if (path_len > BP_IO_BUF_SIZE) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    if (bp_eq_cstr_ci(g_in_buf, path_len, k_obj_path)) {
        g_bp.last_status = WBEM_S_NO_ERROR;
        return WBEM_S_NO_ERROR;
    }
    g_bp.last_status = WBEM_E_INVALID_PARAMETER;
    return WBEM_E_INVALID_PARAMETER;
}

/*
 * ParseBootFile port (getparams.cpp):
 * Parses boot.ini text in g_in_buf[0..in_len).
 * Returns WBEM_S_NO_ERROR on success or WBEM_E_FAILED on error.
 */
WASM_EXPORT uint32_t bp_parse_boot_ini(uint32_t in_len) {
    uint32_t pos = 0u;
    uint32_t section = 0u; /* 0=none, 1=boot loader, 2=operating systems */

    if (in_len > BP_IO_BUF_SIZE) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }

    bp_reset_state();
    g_bp.initialized = 1u;

    while (pos < in_len) {
        uint32_t line_start = pos;
        uint32_t line_end;
        uint32_t tstart;
        uint32_t tend;
        uint32_t tlen;
        uint32_t eq;

        while (pos < in_len && g_in_buf[pos] != '\r' && g_in_buf[pos] != '\n') {
            pos++;
        }
        line_end = pos;
        while (pos < in_len && (g_in_buf[pos] == '\r' || g_in_buf[pos] == '\n')) {
            pos++;
        }

        tstart = bp_trim_left(g_in_buf, line_end, line_start);
        tend = bp_trim_right(g_in_buf, tstart, line_end);
        tlen = tend - tstart;

        if (tlen == 0u || g_in_buf[tstart] == ';') {
            continue;
        }

        if (g_in_buf[tstart] == '[') {
            if (bp_eq_cstr_ci(g_in_buf + tstart, tlen, k_sec_bootloader)) {
                section = 1u;
                g_bp.has_boot_loader_section = 1u;
            } else if (bp_eq_cstr_ci(g_in_buf + tstart, tlen, k_sec_os)) {
                section = 2u;
                g_bp.has_os_section = 1u;
            } else {
                section = 0u;
            }
            continue;
        }

        /* Find '=' separator */
        eq = tstart;
        while (eq < tend && g_in_buf[eq] != '=') {
            eq++;
        }
        if (eq >= tend) {
            continue;
        }

        if (section == 1u) {
            uint32_t key_end = bp_trim_right(g_in_buf, tstart, eq);
            uint32_t key_len = key_end - tstart;
            uint32_t val_start = bp_trim_left(g_in_buf, tend, eq + 1u);
            uint32_t val_end = bp_trim_right(g_in_buf, val_start, tend);
            uint32_t val_len = val_end - val_start;

            if (bp_eq_cstr_ci(g_in_buf + tstart, key_len, k_key_default)) {
                bp_copy_bytes(g_bp.default_dir, BP_MAX_DEFAULT, g_in_buf + val_start, val_len);
            } else if (bp_eq_cstr_ci(g_in_buf + tstart, key_len, k_key_redirect)) {
                /* Take first whitespace-delimited token as in sscanf(temp1, "%s", red) */
                uint32_t r_end = val_start;
                while (r_end < val_end && g_in_buf[r_end] != ' ' && g_in_buf[r_end] != '\t') {
                    r_end++;
                }
                bp_copy_bytes(g_bp.redirect, BP_MAX_REDIRECT, g_in_buf + val_start, r_end - val_start);
                g_bp.redirect_code = bp_classify_redirect(g_in_buf + val_start, r_end - val_start);
            } else if (bp_eq_cstr_ci(g_in_buf + tstart, key_len, k_key_baudrate)) {
                uint32_t rate = 0u;
                if (bp_parse_u32(g_in_buf + val_start, val_len, &rate)) {
                    g_bp.redirect_baud_rate = rate;
                }
            } else if (bp_eq_cstr_ci(g_in_buf + tstart, key_len, k_key_timeout)) {
                uint32_t delay = 0u;
                if (bp_parse_u32(g_in_buf + val_start, val_len, &delay)) {
                    g_bp.delay = delay;
                }
            } else if (bp_starts_with_ci(g_in_buf + tstart, key_len, k_key_timeout)) {
                uint32_t delay = 0u;
                if (bp_parse_u32(g_in_buf + val_start, val_len, &delay)) {
                    g_bp.delay = delay;
                }
            }
        } else if (section == 2u) {
            uint32_t sc;
            if (g_bp.os_count >= BP_MAX_OS_ENTRIES) {
                g_bp.last_status = WBEM_E_FAILED;
                return WBEM_E_FAILED;
            }
            sc = bp_parse_os_line(&g_bp.os_entries[g_bp.os_count],
                                  g_in_buf + tstart, tlen, eq - tstart);
            if (sc != WBEM_S_NO_ERROR) {
                g_bp.last_status = sc;
                return sc;
            }
            g_bp.os_count++;
        }
    }

    if (bp_cstr_len(g_bp.default_dir) > 0u) {
        uint32_t r = bp_resolve_default_index();
        if (r != WBEM_S_NO_ERROR) {
            g_bp.last_status = r;
            return r;
        }
    }

    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

/*
 * BootLoaderParameters getters
 */
WASM_EXPORT uint32_t bp_get_delay(void) {
    return g_bp.delay;
}

WASM_EXPORT uint32_t bp_get_redirect_code(void) {
    return g_bp.redirect_code;
}

WASM_EXPORT uint32_t bp_get_redirect_baud_rate(void) {
    return g_bp.redirect_baud_rate;
}

WASM_EXPORT uint32_t bp_get_redirect_str(void) {
    return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, g_bp.redirect, bp_cstr_len(g_bp.redirect));
}

WASM_EXPORT uint32_t bp_get_default_dir(void) {
    return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, g_bp.default_dir, bp_cstr_len(g_bp.default_dir));
}

WASM_EXPORT uint32_t bp_get_default_os_name(void) {
    return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, g_bp.default_name, bp_cstr_len(g_bp.default_name));
}

WASM_EXPORT uint32_t bp_get_default_index(void) {
    return g_bp.default_index;
}

WASM_EXPORT uint32_t bp_get_os_count(void) {
    return g_bp.os_count;
}

WASM_EXPORT uint32_t bp_get_os_flags(uint32_t index) {
    if (index >= g_bp.os_count) {
        return 0u;
    }
    return (uint32_t)g_bp.os_entries[index].flags;
}

WASM_EXPORT uint32_t bp_get_os_field(uint32_t index, uint32_t field) {
    bp_os_entry_t *e;
    if (index >= g_bp.os_count) {
        return 0u;
    }
    e = &g_bp.os_entries[index];
    if (field == 0u) {
        return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, e->directory, e->dir_len);
    }
    if (field == 1u) {
        return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, e->operating_system, e->os_len);
    }
    if (field == 2u) {
        return bp_copy_bytes(g_out_buf, BP_IO_BUF_SIZE, e->rest, e->rest_len);
    }
    return 0u;
}

/*
 * BootLoaderParameters setters and OS entry table management
 */
WASM_EXPORT uint32_t bp_set_delay(uint32_t delay) {
    g_bp.delay = delay;
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT uint32_t bp_set_redirect(uint32_t len) {
    uint32_t code;
    if (len == 0u || len >= BP_MAX_REDIRECT) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    code = bp_classify_redirect(g_in_buf, len);
    if (code == BP_REDIR_UNKNOWN) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    bp_copy_bytes(g_bp.redirect, BP_MAX_REDIRECT, g_in_buf, len);
    g_bp.redirect_code = code;
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT uint32_t bp_set_redirect_baud_rate(uint32_t rate) {
    if (!bp_is_valid_baud(rate)) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    g_bp.redirect_baud_rate = rate;
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT uint32_t bp_set_default_index(uint32_t index) {
    bp_os_entry_t *e;
    if (index >= g_bp.os_count) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    e = &g_bp.os_entries[index];
    g_bp.default_index = index;
    bp_copy_bytes(g_bp.default_dir, BP_MAX_DEFAULT, e->directory, e->dir_len);
    bp_copy_bytes(g_bp.default_name, BP_MAX_DEFAULT, e->operating_system, e->os_len);
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT uint32_t bp_set_os_flags(uint32_t index, uint32_t flags) {
    if (index >= g_bp.os_count) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    g_bp.os_entries[index].flags = (uint8_t)(flags & 0x07u);
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

/*
 * Add an OS entry by parsing a boot.ini OS line in g_in_buf[0..line_len).
 * Returns index on success, or 0xFFFFFFFFu on failure.
 */
WASM_EXPORT uint32_t bp_add_os_entry(uint32_t line_len) {
    uint32_t eq = 0u;
    uint32_t sc;
    uint32_t idx;
    if (line_len == 0u || line_len > BP_IO_BUF_SIZE || g_bp.os_count >= BP_MAX_OS_ENTRIES) {
        g_bp.last_status = WBEM_E_FAILED;
        return 0xFFFFFFFFu;
    }
    while (eq < line_len && g_in_buf[eq] != '=') {
        eq++;
    }
    if (eq >= line_len) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
    idx = g_bp.os_count;
    sc = bp_parse_os_line(&g_bp.os_entries[idx], g_in_buf, line_len, eq);
    if (sc != WBEM_S_NO_ERROR) {
        g_bp.last_status = sc;
        return 0xFFFFFFFFu;
    }
    g_bp.os_count++;
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return idx;
}

/*
 * Remove an OS entry and shift remaining entries without struct copy.
 */
WASM_EXPORT uint32_t bp_remove_os_entry(uint32_t index) {
    uint32_t i;
    if (index >= g_bp.os_count) {
        g_bp.last_status = WBEM_E_INVALID_PARAMETER;
        return WBEM_E_INVALID_PARAMETER;
    }
    for (i = index; i + 1u < g_bp.os_count; i++) {
        bp_os_entry_t *dst = &g_bp.os_entries[i];
        bp_os_entry_t *src = &g_bp.os_entries[i + 1u];
        dst->used = src->used;
        dst->flags = src->flags;
        dst->dir_len = bp_copy_bytes(dst->directory, BP_MAX_DIR, src->directory, src->dir_len);
        dst->os_len = bp_copy_bytes(dst->operating_system, BP_MAX_OS_NAME, src->operating_system, src->os_len);
        dst->rest_len = bp_copy_bytes(dst->rest, BP_MAX_REST, src->rest, src->rest_len);
    }
    g_bp.os_count--;
    bp_clear_os_entry(&g_bp.os_entries[g_bp.os_count]);
    if (g_bp.default_index == index) {
        g_bp.default_index = 0xFFFFFFFFu;
        bp_zero(g_bp.default_dir, BP_MAX_DEFAULT);
        bp_zero(g_bp.default_name, BP_MAX_DEFAULT);
    } else if (g_bp.default_index != 0xFFFFFFFFu && g_bp.default_index > index) {
        g_bp.default_index--;
    }
    g_bp.dirty = 1u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return WBEM_S_NO_ERROR;
}

/*
 * Validate current state before saving (matches save.cpp checks).
 * Bitmask of issues (0 = valid):
 *   bit 0: no OS entries
 *   bit 1: default_dir does not match any OS entry
 *   bit 2: invalid redirect ValueMap value
 *   bit 3: invalid redirectbaudrate value
 *   bit 4: any OS entry missing Directory or OperatingSystem
 */
WASM_EXPORT uint32_t bp_validate(void) {
    uint32_t errs = 0u;
    uint32_t i;
    if (g_bp.os_count == 0u) {
        errs |= 0x01u;
    }
    if (bp_cstr_len(g_bp.default_dir) > 0u) {
        if (bp_resolve_default_index() != WBEM_S_NO_ERROR) {
            errs |= 0x02u;
        }
    }
    if (bp_classify_redirect(g_bp.redirect, bp_cstr_len(g_bp.redirect)) == BP_REDIR_UNKNOWN) {
        errs |= 0x04u;
    }
    if (!bp_is_valid_baud(g_bp.redirect_baud_rate)) {
        errs |= 0x08u;
    }
    for (i = 0; i < g_bp.os_count; i++) {
        bp_os_entry_t *e = &g_bp.os_entries[i];
        if (!e->used || e->dir_len == 0u || e->os_len == 0u) {
            errs |= 0x10u;
        }
    }
    g_bp.last_status = (errs == 0u) ? WBEM_S_NO_ERROR : WBEM_E_FAILED;
    return errs;
}

/*
 * SaveBootFile / WriteDefaultParams / WriteOSLine port (save.cpp):
 * Serializes current state into g_out_buf using CRLF line endings.
 * Per save.cpp, /redirect is emitted on OS lines only when loader Redirect != "no".
 * Returns number of bytes written to g_out_buf (0 on validation failure).
 */
WASM_EXPORT uint32_t bp_serialize_boot_ini(void) {
    uint32_t pos = 0u;
    uint32_t redir_active = (g_bp.redirect_code != BP_REDIR_NO &&
                             g_bp.redirect_code != BP_REDIR_UNKNOWN) ? 1u : 0u;
    uint32_t i;

    if (bp_validate() != 0u) {
        return 0u;
    }

    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, k_sec_bootloader);
    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");

    if (redir_active) {
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, k_key_redirect);
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"=");
        pos = bp_append_bytes(g_out_buf, BP_IO_BUF_SIZE, pos,
                              g_bp.redirect, bp_cstr_len(g_bp.redirect));
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");
    }

    if (g_bp.redirect_baud_rate > 0u) {
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, k_key_baudrate);
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"=");
        pos = bp_append_u32(g_out_buf, BP_IO_BUF_SIZE, pos, g_bp.redirect_baud_rate);
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");
    }

    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, k_key_timeout);
    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"=");
    pos = bp_append_u32(g_out_buf, BP_IO_BUF_SIZE, pos, g_bp.delay);
    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");

    if (bp_cstr_len(g_bp.default_dir) > 0u) {
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, k_key_default);
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"=");
        pos = bp_append_bytes(g_out_buf, BP_IO_BUF_SIZE, pos,
                              g_bp.default_dir, bp_cstr_len(g_bp.default_dir));
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");
    }

    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, k_sec_os);
    pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");

    for (i = 0; i < g_bp.os_count; i++) {
        bp_os_entry_t *e = &g_bp.os_entries[i];
        pos = bp_append_bytes(g_out_buf, BP_IO_BUF_SIZE, pos, e->directory, e->dir_len);
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"=");
        pos = bp_append_bytes(g_out_buf, BP_IO_BUF_SIZE, pos, e->operating_system, e->os_len);
        if (e->rest_len > 0u) {
            pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)" ");
            pos = bp_append_bytes(g_out_buf, BP_IO_BUF_SIZE, pos, e->rest, e->rest_len);
        }
        if ((e->flags & BP_OS_FLAG_REDIRECT) && redir_active) {
            pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)" /redirect");
        }
        if (e->flags & BP_OS_FLAG_FASTDETECT) {
            pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)" /fastdetect");
        }
        if (e->flags & BP_OS_FLAG_DEBUG) {
            pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)" /debug");
        }
        pos = bp_append_cstr(g_out_buf, BP_IO_BUF_SIZE, pos, (const uint8_t *)"\r\n");
    }

    if (pos < BP_IO_BUF_SIZE) {
        g_out_buf[pos] = 0u;
    }
    g_bp.dirty = 0u;
    g_bp.last_status = WBEM_S_NO_ERROR;
    return pos;
}
