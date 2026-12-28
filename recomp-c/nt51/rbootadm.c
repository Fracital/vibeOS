/*
 * Standalone freestanding C -> WASM port of NT 5.1 Remote Installation Services
 * (RIS) SIF/admin helper engine.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/remoteboot/:
 *   admin/cenumsif.h, admin/cenumsif.cpp   - ENUM_READ/ENUM_WRITE, CEnumIMSIFs
 *   admin/ccomputr.h, admin/ccomputr.cpp   - MODE_SHELL/MODE_ADMIN, IMAO, E_INVALIDSTATE
 *   admin/addwiz.h, admin/addwiz.cpp       - CAddWiz flags, description/help limits
 *   admin/utils.h, admin/utils.cpp         - ValidateGuid, PrettyPrintGuid,
 *                                            VerifySIFText, DNtoFQDN, SIFINFO
 *   admin/pch.h                            - OSChooser SIF section/keys, DS attrs
 *   admin/newclnts.cpp                     - naming policy variables
 *   inc/remboot.h                          - REMOTE_INSTALL_MAX_* constants
 *
 * Freestanding constraints: no libc, no memcpy/memset, no 64-bit ops,
 * all large buffers static, exported params uint32_t.
 */

typedef unsigned char u8;
typedef unsigned int u32;
typedef int i32;

/* HRESULT values matching NT 5.1 */
#define RBA_S_OK           0x00000000u
#define RBA_S_FALSE        0x00000001u
#define RBA_E_FAIL         0x80004005u
#define RBA_E_POINTER      0x80004003u
#define RBA_E_INVALIDARG   0x80070057u
#define RBA_E_INVALIDSTATE 0x80028029u /* TYPE_E_INVALIDSTATE from ccomputr.h */

/* base/remoteboot/admin/cenumsif.h */
#define RBA_ENUM_READ      0x00000000u
#define RBA_ENUM_WRITE     0x00000001u

/* base/remoteboot/admin/ccomputr.h */
#define RBA_MODE_SHELL     0u
#define RBA_MODE_ADMIN     1u

/* base/remoteboot/inc/remboot.h */
#define RBA_MAX_DIRECTORY_CHARS    40u
#define RBA_MAX_DESCRIPTION_CHARS  66u
#define RBA_MAX_HELPTEXT_CHARS     261u

/* base/remoteboot/admin/utils.h */
#define RBA_MAX_INPUT_GUID_STRING  56u
#define RBA_PRETTY_GUID_LEN        38u
#define RBA_PRETTY_GUID_BUF_SIZE   39u

/* base/remoteboot/admin/addwiz.h */
#define RBA_ADDWIZ_NA_SIZE         32u
#define RBA_ADDWIZ_LOCATION_SIZE   67u
#define RBA_WIZ_ADD_SIF            (1u << 0)
#define RBA_WIZ_NEW_IMAGE          (1u << 1)
#define RBA_WIZ_COPY_FROM_SERVER   (1u << 2)
#define RBA_WIZ_COPY_FROM_SAMPLES  (1u << 3)
#define RBA_WIZ_COPY_FROM_LOCATION (1u << 4)
#define RBA_WIZ_DEST_INCLUDES_SIF  (1u << 5)
#define RBA_WIZ_SHOWED_PAGE8       (1u << 6)
#define RBA_WIZ_SIF_CAN_EXIST      (1u << 7)

/* Buffer sizes (all static so wasm stack stays well below 64 KiB) */
#define RBA_BUF_IN_A_CAP    1024u
#define RBA_BUF_IN_B_CAP    256u
#define RBA_BUF_OUT_CAP     1024u
#define RBA_BUF_SIF_CAP     8192u
#define RBA_BUF_GUID_CAP    16u
#define RBA_BUF_MAC_CAP     64u

#define RBA_ENUM_MAX_ITEMS  32u
#define RBA_ENUM_ITEM_CAP   160u
#define RBA_NETBIOS_MAX_LEN 15u

/* Static scratch buffers */
static u8 g_in_a[RBA_BUF_IN_A_CAP];
static u8 g_in_b[RBA_BUF_IN_B_CAP];
static u8 g_out[RBA_BUF_OUT_CAP];
static u8 g_sif_doc[RBA_BUF_SIF_CAP];
static u8 g_guid_bin[RBA_BUF_GUID_CAP];
static u8 g_mac_in[RBA_BUF_MAC_CAP];
static u32 g_sif_len;

/* CEnumIMSIFs state (base/remoteboot/admin/cenumsif.h) */
static u8 g_enum_items[RBA_ENUM_MAX_ITEMS][RBA_ENUM_ITEM_CAP];
static u32 g_enum_item_len[RBA_ENUM_MAX_ITEMS];
static u32 g_enum_count;
static u32 g_enum_cursor;
static u32 g_enum_flags;

/* CComputer / IMAO state (base/remoteboot/admin/ccomputr.h) */
static u32 g_comp_mode;
static u32 g_comp_has_guid;
static u32 g_comp_has_scp;
static u32 g_comp_has_path;
static u32 g_comp_has_init;

/* CAddWiz state (base/remoteboot/admin/addwiz.h) */
static u32 g_addwiz_flags;

/* Telemetry counters */
static u32 g_stat_guids_valid;
static u32 g_stat_guids_invalid;
static u32 g_stat_sif_sections;
static u32 g_stat_sif_keys;
static u32 g_stat_sif_lookups;
static u32 g_stat_sif_hits;
static u32 g_stat_enum_returned;
static u32 g_stat_comp_commits;
static u32 g_stat_names_generated;

/*
 * Exact GUID parsing/formatting tables from base/remoteboot/admin/utils.cpp.
 * Values 0..31 index nibbles in the 16-byte in-memory GUID representation.
 */
#define VG_DONE   32
#define VG_NULL   33
#define VG_DASH   34
#define VG_LBRACK 35
#define VG_RBRACK 36

static const u8 g_in_mem_guid_chars[34] = {
     1,  0,  3,  2,  5,  4,  7,  6,
     9,  8, 11, 10, 13, 12, 15, 14,
    17, 16, 19, 18, 21, 20, 23, 22,
    25, 24, 27, 26, 29, 28, 31, 30,
    VG_NULL, VG_DONE
};

static const u8 g_pretty_guid_chars[40] = {
    VG_LBRACK, 7, 6, 5, 4, 3, 2, 1, 0, VG_DASH,
    11, 10, 9, 8, VG_DASH,
    15, 14, 13, 12, VG_DASH,
    17, 16, 19, 18, VG_DASH,
    21, 20, 23, 22, 25, 24, 27, 26, 29, 28, 31, 30,
    VG_RBRACK, VG_NULL, VG_DONE
};

static const u8 g_special_chars[4] = { 0, '-', '{', '}' };
static const u8 g_hex_upper[16] = "0123456789ABCDEF";
static const u8 g_hex_lower[16] = "0123456789abcdef";

/* Manual byte helpers to prevent clang from emitting memset/memcpy imports */
static void zero_bytes(u8 *dst, u32 n) {
    u32 i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(u8 *dst, const u8 *src, u32 n) {
    u32 i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static u32 is_space(u8 c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f');
}

static u8 to_lower_ascii(u8 c) {
    if (c >= 'A' && c <= 'Z') {
        return (u8)(c + ('a' - 'A'));
    }
    return c;
}

static u8 to_upper_ascii(u8 c) {
    if (c >= 'a' && c <= 'z') {
        return (u8)(c - ('a' - 'A'));
    }
    return c;
}

static i32 hex_val(u8 c) {
    if (c >= '0' && c <= '9') return (i32)(c - '0');
    if (c >= 'a' && c <= 'f') return (i32)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (i32)(c - 'A' + 10);
    return -1;
}

static u32 cstr_len(const u8 *s, u32 max_len) {
    u32 i = 0;
    while (i < max_len && s[i] != 0) {
        i++;
    }
    return i;
}

static u32 str_eq_ci_range(const u8 *a, u32 a_len, const u8 *b, u32 b_len) {
    u32 i;
    if (a_len != b_len) return 0;
    for (i = 0; i < a_len; i++) {
        if (to_lower_ascii(a[i]) != to_lower_ascii(b[i])) return 0;
    }
    return 1;
}

static u32 is_netbios_char(u8 c) {
    if (c >= 'A' && c <= 'Z') return 1;
    if (c >= 'a' && c <= 'z') return 1;
    if (c >= '0' && c <= '9') return 1;
    if (c == '-') return 1;
    return 0;
}

static u32 trim_right(const u8 *s, u32 len) {
    while (len > 0 && is_space(s[len - 1])) {
        len--;
    }
    return len;
}

#define WASM_EXPORT __attribute__((visibility("default")))

/* Public API */

WASM_EXPORT void rba_reset(void) {
    zero_bytes(g_in_a, RBA_BUF_IN_A_CAP);
    zero_bytes(g_in_b, RBA_BUF_IN_B_CAP);
    zero_bytes(g_out, RBA_BUF_OUT_CAP);
    zero_bytes(g_guid_bin, RBA_BUF_GUID_CAP);
    zero_bytes(g_mac_in, RBA_BUF_MAC_CAP);
    g_sif_len = 0;
    g_enum_count = 0;
    g_enum_cursor = 0;
    g_enum_flags = RBA_ENUM_READ;
    g_comp_mode = RBA_MODE_SHELL;
    g_comp_has_guid = 0;
    g_comp_has_scp = 0;
    g_comp_has_path = 0;
    g_comp_has_init = 0;
    g_addwiz_flags = 0;
    g_stat_guids_valid = 0;
    g_stat_guids_invalid = 0;
    g_stat_sif_sections = 0;
    g_stat_sif_keys = 0;
    g_stat_sif_lookups = 0;
    g_stat_sif_hits = 0;
    g_stat_enum_returned = 0;
    g_stat_comp_commits = 0;
    g_stat_names_generated = 0;
}

WASM_EXPORT u32 rba_get_buf(u32 which) {
    switch (which) {
    case 0: return (u32)(unsigned long)g_in_a;
    case 1: return (u32)(unsigned long)g_in_b;
    case 2: return (u32)(unsigned long)g_out;
    case 3: return (u32)(unsigned long)g_sif_doc;
    case 4: return (u32)(unsigned long)g_guid_bin;
    case 5: return (u32)(unsigned long)g_mac_in;
    default: return 0;
    }
}

WASM_EXPORT u32 rba_get_buf_cap(u32 which) {
    switch (which) {
    case 0: return RBA_BUF_IN_A_CAP;
    case 1: return RBA_BUF_IN_B_CAP;
    case 2: return RBA_BUF_OUT_CAP;
    case 3: return RBA_BUF_SIF_CAP;
    case 4: return RBA_BUF_GUID_CAP;
    case 5: return RBA_BUF_MAC_CAP;
    default: return 0;
    }
}

WASM_EXPORT u32 rba_get_const(u32 id) {
    switch (id) {
    case 0: return RBA_ENUM_READ;
    case 1: return RBA_ENUM_WRITE;
    case 2: return RBA_MODE_SHELL;
    case 3: return RBA_MODE_ADMIN;
    case 4: return RBA_MAX_DIRECTORY_CHARS;
    case 5: return RBA_MAX_DESCRIPTION_CHARS;
    case 6: return RBA_MAX_HELPTEXT_CHARS;
    case 7: return RBA_MAX_INPUT_GUID_STRING;
    case 8: return RBA_PRETTY_GUID_LEN;
    case 9: return RBA_ADDWIZ_NA_SIZE;
    case 10: return RBA_ADDWIZ_LOCATION_SIZE;
    default: return 0;
    }
}

/*
 * Port of base/remoteboot/admin/utils.cpp!ValidateGuid().
 * Reads input string from g_in_a (length in_len).
 * Returns RBA_S_OK, RBA_S_FALSE (valid incomplete), or RBA_E_FAIL.
 */
WASM_EXPORT u32 rba_validate_guid(u32 in_len, u32 out_guid_ptr, u32 out_len_ptr) {
    const u8 *expected;
    u32 parsing_pretty;
    u32 hex_parsed = 0;
    u32 pos = 0;
    u32 idx = 0;
    u32 hr = RBA_E_FAIL;
    u8 *out_guid = (u8 *)(unsigned long)out_guid_ptr;
    u32 *out_len = (u32 *)(unsigned long)out_len_ptr;

    if (in_len > RBA_BUF_IN_A_CAP) {
        in_len = RBA_BUF_IN_A_CAP;
    }
    if (out_guid != (u8 *)0) {
        zero_bytes(out_guid, 16u);
    }

    /* Skip leading whitespace matching utils.cpp iswspace loop */
    while (pos < in_len && is_space(g_in_a[pos])) {
        pos++;
    }
    if (pos < in_len && g_in_a[pos] == '{') {
        expected = g_pretty_guid_chars;
        parsing_pretty = 1u;
    } else {
        expected = g_in_mem_guid_chars;
        parsing_pretty = 0u;
    }

    while (expected[idx] != VG_DONE) {
        u8 e = expected[idx++];
        u8 g;

        while (pos < in_len && is_space(g_in_a[pos])) {
            pos++;
        }
        g = (pos < in_len) ? g_in_a[pos++] : 0;

        if (e >= VG_NULL) {
            if (g != g_special_chars[e - VG_NULL]) {
                if (g == 0) {
                    hr = RBA_S_FALSE;
                } else {
                    hr = RBA_E_FAIL;
                }
                goto done;
            }
        } else {
            i32 n = hex_val(g);
            if (n >= 0) {
                if (out_guid != (u8 *)0) {
                    if (e & 1u) {
                        out_guid[e >> 1] = (u8)(n << 4);
                    } else {
                        out_guid[e >> 1] = (u8)(out_guid[e >> 1] + (u8)n);
                    }
                }
                hex_parsed++;
            } else {
                if (g == 0 && (!parsing_pretty || hex_parsed >= 16u)) {
                    hr = RBA_S_FALSE;
                } else {
                    hr = RBA_E_FAIL;
                }
                goto done;
            }
        }
    }

    hr = RBA_S_OK;

done:
    if (out_len != (u32 *)0) {
        *out_len = hex_parsed >> 1;
    }
    if (hr == RBA_S_OK) {
        g_stat_guids_valid++;
    } else if (hr == RBA_E_FAIL) {
        g_stat_guids_invalid++;
    }
    return hr;
}

/*
 * Port of base/remoteboot/admin/utils.cpp!PrettyPrintGuid().
 * Formats 16-byte GUID at guid_ptr into out_ptr as
 * "{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}\0". Returns 38.
 */
WASM_EXPORT u32 rba_pretty_print_guid(u32 guid_ptr, u32 out_ptr) {
    const u8 *g = (const u8 *)(unsigned long)guid_ptr;
    u8 *dst = (u8 *)(unsigned long)out_ptr;
    u32 idx = 0;
    u32 out_i = 0;

    if (g == (const u8 *)0 || dst == (u8 *)0) {
        return 0;
    }
    while (g_pretty_guid_chars[idx] != VG_DONE) {
        u8 ct = g_pretty_guid_chars[idx++];
        if (ct >= VG_NULL) {
            dst[out_i++] = g_special_chars[ct - VG_NULL];
        } else {
            u8 byte = g[ct >> 1];
            u8 n = (ct & 1u) ? (u8)(byte >> 4) : (u8)(byte & 0x0Fu);
            dst[out_i++] = g_hex_upper[n];
        }
    }
    return RBA_PRETTY_GUID_LEN;
}

/*
 * Validates and formats a 12-hex-digit MAC address from g_in_a into g_out.
 * Allows ':', '-', '.', and ASCII spaces as input separators.
 * If sep_char != 0, emits pairs separated by sep_char (e.g. ':' or '-').
 * Returns output length, or 0xFFFFFFFF on invalid MAC.
 */
WASM_EXPORT u32 rba_format_mac(u32 in_len, u32 sep_char, u32 uppercase) {
    u8 nibs[12];
    u32 ncount = 0;
    u32 i;
    u32 out_i = 0;
    const u8 *table = uppercase ? g_hex_upper : g_hex_lower;

    if (in_len > RBA_BUF_IN_A_CAP) {
        in_len = RBA_BUF_IN_A_CAP;
    }
    for (i = 0; i < in_len; i++) {
        u8 c = g_in_a[i];
        i32 v;
        if (c == ':' || c == '-' || c == '.' || is_space(c)) {
            continue;
        }
        v = hex_val(c);
        if (v < 0 || ncount >= 12u) {
            return 0xFFFFFFFFu;
        }
        nibs[ncount++] = (u8)v;
    }
    if (ncount != 12u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < 12u; i++) {
        if (sep_char != 0 && i > 0 && (i & 1u) == 0) {
            g_out[out_i++] = (u8)sep_char;
        }
        g_out[out_i++] = table[nibs[i]];
    }
    g_out[out_i] = 0;
    return out_i;
}

/*
 * Encodes a MAC address from g_in_a as the last 6 bytes of a 16-byte
 * zero-padded netbootGUID (PXE/RIS MAC-based GUID convention).
 */
WASM_EXPORT u32 rba_mac_to_guid_tail(u32 in_len, u32 out_guid_ptr) {
    u8 *dst = (u8 *)(unsigned long)out_guid_ptr;
    u8 nibs[12];
    u32 ncount = 0;
    u32 i;

    if (dst == (u8 *)0) {
        return RBA_E_POINTER;
    }
    if (in_len > RBA_BUF_IN_A_CAP) {
        in_len = RBA_BUF_IN_A_CAP;
    }
    for (i = 0; i < in_len; i++) {
        u8 c = g_in_a[i];
        i32 v;
        if (c == ':' || c == '-' || c == '.' || is_space(c)) {
            continue;
        }
        v = hex_val(c);
        if (v < 0 || ncount >= 12u) {
            return RBA_E_FAIL;
        }
        nibs[ncount++] = (u8)v;
    }
    if (ncount != 12u) {
        return RBA_E_FAIL;
    }
    zero_bytes(dst, 16u);
    for (i = 0; i < 6u; i++) {
        dst[10u + i] = (u8)((nibs[i * 2u] << 4) | nibs[i * 2u + 1u]);
    }
    return RBA_S_OK;
}

/*
 * Port of base/remoteboot/admin/utils.cpp!VerifySIFText().
 * Every byte must be printable ASCII in [32, 127].
 */
WASM_EXPORT u32 rba_verify_sif_text(u32 len) {
    u32 i;
    if (len > RBA_BUF_IN_A_CAP) {
        return 0;
    }
    for (i = 0; i < len; i++) {
        u8 c = g_in_a[i];
        if (c < 32u || c >= 128u) {
            return 0;
        }
    }
    return 1u;
}

/*
 * Port of base/remoteboot/admin/utils.cpp!DNtoFQDN().
 * Converts "cn=HOST,cn=computers,dc=DOMAIN,dc=COM" (or ",dc=...") in g_in_a
 * to "HOST.DOMAIN.COM" in g_out. Returns output length, or 0 on error.
 */
WASM_EXPORT u32 rba_dn_to_fqdn(u32 len) {
    u32 pos = 0;
    u32 out_i = 0;
    u32 first = 1u;

    if (len > RBA_BUF_IN_A_CAP) {
        len = RBA_BUF_IN_A_CAP;
    }
    if (len < 4u) {
        return 0;
    }
    if (to_lower_ascii(g_in_a[0]) != 'c' ||
        to_lower_ascii(g_in_a[1]) != 'n' ||
        g_in_a[2] != '=') {
        return 0;
    }
    pos = 3u;
    while (pos < len) {
        u32 start;
        u32 tok_len;
        while (pos < len && is_space(g_in_a[pos])) pos++;
        start = pos;
        while (pos < len && g_in_a[pos] != ',') pos++;
        tok_len = trim_right(&g_in_a[start], pos - start);
        if (pos < len && g_in_a[pos] == ',') pos++;

        if (first) {
            if (out_i + tok_len >= RBA_BUF_OUT_CAP) return 0;
            copy_bytes(&g_out[out_i], &g_in_a[start], tok_len);
            out_i += tok_len;
            first = 0;
        } else if (tok_len > 3u &&
                   to_lower_ascii(g_in_a[start]) == 'd' &&
                   to_lower_ascii(g_in_a[start + 1u]) == 'c' &&
                   g_in_a[start + 2u] == '=') {
            u32 dc_len = tok_len - 3u;
            if (out_i + 1u + dc_len >= RBA_BUF_OUT_CAP) return 0;
            g_out[out_i++] = '.';
            copy_bytes(&g_out[out_i], &g_in_a[start + 3u], dc_len);
            out_i += dc_len;
        }
    }
    g_out[out_i] = 0;
    return out_i;
}

/*
 * Loads a SIF document from g_sif_doc (len bytes) and counts sections and keys.
 */
WASM_EXPORT u32 rba_sif_load(u32 len) {
    u32 pos = 0;
    u32 sections = 0;
    u32 keys = 0;

    if (len > RBA_BUF_SIF_CAP) {
        len = RBA_BUF_SIF_CAP;
    }
    g_sif_len = len;

    while (pos < g_sif_len) {
        u32 line_start = pos;
        u32 line_end;
        u32 s, e;

        while (pos < g_sif_len && g_sif_doc[pos] != '\n' && g_sif_doc[pos] != '\r') {
            pos++;
        }
        line_end = pos;
        while (pos < g_sif_len && (g_sif_doc[pos] == '\n' || g_sif_doc[pos] == '\r')) {
            pos++;
        }

        s = line_start;
        while (s < line_end && is_space(g_sif_doc[s])) s++;
        e = line_end;
        while (e > s && is_space(g_sif_doc[e - 1u])) e--;
        if (s >= e || g_sif_doc[s] == ';') {
            continue;
        }
        if (g_sif_doc[s] == '[' && g_sif_doc[e - 1u] == ']') {
            sections++;
        } else {
            u32 k;
            for (k = s; k < e; k++) {
                if (g_sif_doc[k] == '=') {
                    keys++;
                    break;
                }
            }
        }
    }

    g_stat_sif_sections = sections;
    g_stat_sif_keys = keys;
    return sections;
}

/*
 * Case-insensitive INI/SIF lookup over g_sif_doc.
 * sec_ptr points to section name (e.g. "OSChooser" from pch.h),
 * key_ptr points to key name (e.g. "Description" or "Help").
 * Strips surrounding double quotes when present.
 * Writes value to g_out and returns value length, or 0xFFFFFFFF if not found.
 */
WASM_EXPORT u32 rba_sif_get_value(u32 sec_ptr, u32 key_ptr) {
    const u8 *want_sec = (const u8 *)(unsigned long)sec_ptr;
    const u8 *want_key = (const u8 *)(unsigned long)key_ptr;
    u32 want_sec_len;
    u32 want_key_len;
    u32 in_sec = 0;
    u32 pos = 0;

    g_stat_sif_lookups++;
    if (want_sec == (const u8 *)0 || want_key == (const u8 *)0) {
        return 0xFFFFFFFFu;
    }
    want_sec_len = cstr_len(want_sec, 128u);
    want_key_len = cstr_len(want_key, 128u);

    while (pos < g_sif_len) {
        u32 line_start = pos;
        u32 line_end;
        u32 s, e;

        while (pos < g_sif_len && g_sif_doc[pos] != '\n' && g_sif_doc[pos] != '\r') {
            pos++;
        }
        line_end = pos;
        while (pos < g_sif_len && (g_sif_doc[pos] == '\n' || g_sif_doc[pos] == '\r')) {
            pos++;
        }

        s = line_start;
        while (s < line_end && is_space(g_sif_doc[s])) s++;
        e = line_end;
        while (e > s && is_space(g_sif_doc[e - 1u])) e--;
        if (s >= e || g_sif_doc[s] == ';') {
            continue;
        }
        if (g_sif_doc[s] == '[' && g_sif_doc[e - 1u] == ']') {
            u32 ns = s + 1u;
            u32 ne = e - 1u;
            while (ns < ne && is_space(g_sif_doc[ns])) ns++;
            while (ne > ns && is_space(g_sif_doc[ne - 1u])) ne--;
            in_sec = str_eq_ci_range(&g_sif_doc[ns], ne - ns, want_sec, want_sec_len);
            continue;
        }
        if (!in_sec) {
            continue;
        }
        {
            u32 eq = s;
            while (eq < e && g_sif_doc[eq] != '=') eq++;
            if (eq < e) {
                u32 ke = eq;
                u32 vs = eq + 1u;
                u32 ve = e;
                while (ke > s && is_space(g_sif_doc[ke - 1u])) ke--;
                if (str_eq_ci_range(&g_sif_doc[s], ke - s, want_key, want_key_len)) {
                    u32 vlen;
                    while (vs < ve && is_space(g_sif_doc[vs])) vs++;
                    if (ve - vs >= 2u && g_sif_doc[vs] == '"' && g_sif_doc[ve - 1u] == '"') {
                        vs++;
                        ve--;
                    }
                    vlen = ve - vs;
                    if (vlen >= RBA_BUF_OUT_CAP) {
                        vlen = RBA_BUF_OUT_CAP - 1u;
                    }
                    copy_bytes(g_out, &g_sif_doc[vs], vlen);
                    g_out[vlen] = 0;
                    g_stat_sif_hits++;
                    return vlen;
                }
            }
        }
    }

    g_out[0] = 0;
    return 0xFFFFFFFFu;
}

/*
 * Extracts language, image directory, architecture, and filename from a
 * RIS path matching base/remoteboot/admin/utils.cpp:
 *   \\machine\REMINST\Setup\<lang>\Images\<dir>\<arch>\templates\<file>.sif
 * Writes "<lang>\n<dir>\n<arch>\n<file>" into g_out.
 * Returns RBA_S_OK or RBA_E_FAIL.
 */
WASM_EXPORT u32 rba_sif_parse_path(u32 len) {
    u32 seg_start[12];
    u32 seg_len[12];
    u32 seg_count = 0;
    u32 pos = 0;
    u32 out_i = 0;
    u32 picks[4];
    u32 p;

    if (len > RBA_BUF_IN_A_CAP) {
        len = RBA_BUF_IN_A_CAP;
    }
    while (pos < len && seg_count < 12u) {
        u32 s;
        while (pos < len && (g_in_a[pos] == '\\' || g_in_a[pos] == '/')) pos++;
        if (pos >= len) break;
        s = pos;
        while (pos < len && g_in_a[pos] != '\\' && g_in_a[pos] != '/') pos++;
        seg_start[seg_count] = s;
        seg_len[seg_count] = pos - s;
        seg_count++;
    }
    /* Expect at least server, share, Setup, lang, Images, dir, arch, templates, file */
    if (seg_count < 9u) {
        return RBA_E_FAIL;
    }
    picks[0] = 3u; /* language */
    picks[1] = 5u; /* image directory */
    picks[2] = 6u; /* architecture */
    picks[3] = seg_count - 1u; /* sif file */

    for (p = 0; p < 4u; p++) {
        u32 idx = picks[p];
        u32 sl = seg_len[idx];
        if (p > 0) {
            if (out_i + 1u >= RBA_BUF_OUT_CAP) return RBA_E_FAIL;
            g_out[out_i++] = '\n';
        }
        if (out_i + sl >= RBA_BUF_OUT_CAP) return RBA_E_FAIL;
        copy_bytes(&g_out[out_i], &g_in_a[seg_start[idx]], sl);
        out_i += sl;
    }
    g_out[out_i] = 0;
    return RBA_S_OK;
}

/* CEnumIMSIFs pool helpers (base/remoteboot/admin/cenumsif.h) */

WASM_EXPORT void rba_sif_enum_reset(u32 flags) {
    g_enum_cursor = 0;
    g_enum_flags = flags & RBA_ENUM_WRITE;
}

WASM_EXPORT u32 rba_sif_enum_add(u32 len) {
    u32 idx;
    if (g_enum_count >= RBA_ENUM_MAX_ITEMS) {
        return 0;
    }
    if (len >= RBA_ENUM_ITEM_CAP) {
        len = RBA_ENUM_ITEM_CAP - 1u;
    }
    idx = g_enum_count++;
    copy_bytes(g_enum_items[idx], g_in_a, len);
    g_enum_items[idx][len] = 0;
    g_enum_item_len[idx] = len;
    return g_enum_count;
}

WASM_EXPORT u32 rba_sif_enum_next(u32 skip_count) {
    u32 len;
    g_enum_cursor += skip_count;
    if (g_enum_cursor >= g_enum_count) {
        g_enum_cursor = g_enum_count;
        g_out[0] = 0;
        return 0;
    }
    len = g_enum_item_len[g_enum_cursor];
    copy_bytes(g_out, g_enum_items[g_enum_cursor], len);
    g_out[len] = 0;
    g_enum_cursor++;
    g_stat_enum_returned++;
    return len;
}

/* CComputer / IMAO helpers (base/remoteboot/admin/ccomputr.h) */

WASM_EXPORT void rba_computer_set_state(u32 mode, u32 has_guid, u32 has_scp, u32 has_path, u32 has_init) {
    g_comp_mode = mode ? RBA_MODE_ADMIN : RBA_MODE_SHELL;
    g_comp_has_guid = has_guid ? 1u : 0u;
    g_comp_has_scp = has_scp ? 1u : 0u;
    g_comp_has_path = has_path ? 1u : 0u;
    g_comp_has_init = has_init ? 1u : 0u;
}

WASM_EXPORT u32 rba_computer_commit(void) {
    if (!g_comp_has_guid || !g_comp_has_scp || !g_comp_has_path || !g_comp_has_init) {
        return RBA_E_INVALIDSTATE;
    }
    g_stat_comp_commits++;
    return RBA_S_OK;
}

/* CAddWiz flag helpers (base/remoteboot/admin/addwiz.h) */

WASM_EXPORT void rba_addwiz_set_flags(u32 flags) {
    g_addwiz_flags = flags & 0xFFu;
}

WASM_EXPORT u32 rba_addwiz_get_flags(void) {
    return g_addwiz_flags;
}

/*
 * Expands NT 5.1 RIS computer naming policy (base/remoteboot/admin/newclnts.cpp).
 * Inputs:
 *   g_in_a   (policy_len) - e.g. "%Username%%#" or "PC-%MAC%"
 *   g_in_b   (user_len)   - username
 *   g_mac_in (mac_len)    - MAC string (hex digits, optional separators)
 *   seq_num               - counter value for %# token
 * Writes NetBIOS-sanitized uppercase name (max 15 chars) to g_out.
 * Returns output length.
 */
WASM_EXPORT u32 rba_format_machine_name(u32 policy_len, u32 user_len, u32 mac_len, u32 seq_num) {
    u32 i = 0;
    u32 out_i = 0;

    if (policy_len > RBA_BUF_IN_A_CAP) policy_len = RBA_BUF_IN_A_CAP;
    if (user_len > RBA_BUF_IN_B_CAP) user_len = RBA_BUF_IN_B_CAP;
    if (mac_len > RBA_BUF_MAC_CAP) mac_len = RBA_BUF_MAC_CAP;

    while (i < policy_len && out_i < RBA_NETBIOS_MAX_LEN) {
        if (g_in_a[i] == '%') {
            u32 j = i + 1u;
            while (j < policy_len && g_in_a[j] != '%') j++;
            if (j < policy_len) {
                const u8 *tok = &g_in_a[i + 1u];
                u32 tlen = j - (i + 1u);
                if (str_eq_ci_range(tok, tlen, (const u8 *)"Username", 8u) ||
                    str_eq_ci_range(tok, tlen, (const u8 *)"First", 5u) ||
                    str_eq_ci_range(tok, tlen, (const u8 *)"Last", 4u)) {
                    u32 k;
                    for (k = 0; k < user_len && out_i < RBA_NETBIOS_MAX_LEN; k++) {
                        u8 c = to_upper_ascii(g_in_b[k]);
                        if (is_netbios_char(c)) {
                            g_out[out_i++] = c;
                        }
                    }
                } else if (str_eq_ci_range(tok, tlen, (const u8 *)"MAC", 3u)) {
                    u32 k;
                    for (k = 0; k < mac_len && out_i < RBA_NETBIOS_MAX_LEN; k++) {
                        i32 v = hex_val(g_mac_in[k]);
                        if (v >= 0) {
                            g_out[out_i++] = g_hex_upper[v];
                        }
                    }
                } else if (tlen == 1u && tok[0] == '#') {
                    u8 digits[10];
                    u32 d = 0;
                    u32 n = seq_num;
                    if (n == 0) {
                        digits[d++] = '0';
                    } else {
                        while (n > 0 && d < 10u) {
                            digits[d++] = (u8)('0' + (n % 10u));
                            n /= 10u;
                        }
                    }
                    while (d > 0 && out_i < RBA_NETBIOS_MAX_LEN) {
                        g_out[out_i++] = digits[--d];
                    }
                }
                i = j + 1u;
                continue;
            }
        }
        {
            u8 c = to_upper_ascii(g_in_a[i++]);
            if (is_netbios_char(c)) {
                g_out[out_i++] = c;
            }
        }
    }

    g_out[out_i] = 0;
    g_stat_names_generated++;
    return out_i;
}

WASM_EXPORT u32 rba_get_stats(u32 which) {
    switch (which) {
    case 0: return g_stat_guids_valid;
    case 1: return g_stat_guids_invalid;
    case 2: return g_stat_sif_sections;
    case 3: return g_stat_sif_keys;
    case 4: return g_stat_sif_lookups;
    case 5: return g_stat_sif_hits;
    case 6: return g_stat_enum_returned;
    case 7: return g_stat_comp_commits;
    case 8: return g_stat_names_generated;
    default: return 0;
    }
}
