/*
 * Standalone freestanding C -> WASM port of NT 5.1 Cluster Computer Object Utility
 * (compobj.exe).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/utils/compobj/compobj.cpp   (lines 1-529)
 *   public/sdk/inc/secext.h                  (EXTENDED_NAME_FORMAT, lines 36-105)
 *   public/sdk/inc/iads.h                    (ADSTYPEENUM, lines 747-777; ADS_ATTR_INFO, lines 1010-1017)
 *   public/sdk/inc/lmaccess.h                (USER_INFO_1, lines 153-162; UF_*, lines 479-510; USER_PRIV_*, lines 684-694)
 *   public/sdk/inc/lmerr.h                   (NERR_*, lines 33, 44, 176, 200, 203, 224)
 *   public/sdk/inc/objbase.h                 (COINIT_APARTMENTTHREADED, line 403)
 *   base/cluster/inc/clusrtl.h               (ClRtlExamineSD, line 1226)
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Operation codes from compobj.cpp:47-50 */
#define COMPOBJ_OP_UNKNOWN  0u
#define COMPOBJ_OP_ADD      1u  /* #define ADD   1 */
#define COMPOBJ_OP_DEL      2u  /* #define DEL   2 */
#define COMPOBJ_OP_QUERY    3u  /* #define QUERY 3 */
#define COMPOBJ_OP_GUID     4u  /* #define GUID  4 */

/* EXTENDED_NAME_FORMAT values from public/sdk/inc/secext.h:36-105 */
#define NameUnknown             0u
#define NameFullyQualifiedDN    1u
#define NameSamCompatible       2u
#define NameDisplay             3u
#define NameUniqueId            6u
#define NameCanonical           7u
#define NameUserPrincipal       8u
#define NameCanonicalEx         9u
#define NameServicePrincipal    10u
#define NameDnsDomain           12u

/* ADSTYPEENUM values from public/sdk/inc/iads.h:747-777 */
#define ADSTYPE_INVALID                 0u
#define ADSTYPE_DN_STRING               1u
#define ADSTYPE_CASE_EXACT_STRING       2u
#define ADSTYPE_CASE_IGNORE_STRING      3u
#define ADSTYPE_PRINTABLE_STRING        4u
#define ADSTYPE_NUMERIC_STRING          5u
#define ADSTYPE_BOOLEAN                 6u
#define ADSTYPE_INTEGER                 7u
#define ADSTYPE_OCTET_STRING            8u
#define ADSTYPE_UTC_TIME                9u
#define ADSTYPE_LARGE_INTEGER           10u
#define ADSTYPE_PROV_SPECIFIC           11u
#define ADSTYPE_OBJECT_CLASS            12u
#define ADSTYPE_CASEIGNORE_LIST         13u
#define ADSTYPE_OCTET_LIST              14u
#define ADSTYPE_PATH                    15u
#define ADSTYPE_POSTALADDRESS           16u
#define ADSTYPE_TIMESTAMP               17u
#define ADSTYPE_BACKLINK                18u
#define ADSTYPE_TYPEDNAME               19u
#define ADSTYPE_HOLD                    20u
#define ADSTYPE_NETADDRESS              21u
#define ADSTYPE_REPLICAPOINTER          22u
#define ADSTYPE_FAXNUMBER               23u
#define ADSTYPE_EMAIL                   24u
#define ADSTYPE_NT_SECURITY_DESCRIPTOR  25u
#define ADSTYPE_UNKNOWN                 26u
#define ADSTYPE_DN_WITH_BINARY          27u
#define ADSTYPE_DN_WITH_STRING          28u
#define ADSTYPE_COUNT                   29u

/* Attribute display kinds matching compobj.cpp:375-402 and 460-487 */
#define COMPOBJ_ATTR_KIND_OTHER         0u
#define COMPOBJ_ATTR_KIND_STRING        1u
#define COMPOBJ_ATTR_KIND_BOOLEAN       2u
#define COMPOBJ_ATTR_KIND_INTEGER       3u
#define COMPOBJ_ATTR_KIND_OBJECT_CLASS  4u
#define COMPOBJ_ATTR_KIND_SD            5u

/* USER_INFO_1 flags and privilege constants from public/sdk/inc/lmaccess.h:479-510, 684-694 */
#define UF_SCRIPT                       0x0001u
#define UF_ACCOUNTDISABLE               0x0002u
#define UF_INTERDOMAIN_TRUST_ACCOUNT    0x0800u
#define UF_WORKSTATION_TRUST_ACCOUNT    0x1000u
#define UF_SERVER_TRUST_ACCOUNT         0x2000u
#define UF_MACHINE_ACCOUNT_MASK         (UF_INTERDOMAIN_TRUST_ACCOUNT | \
                                         UF_WORKSTATION_TRUST_ACCOUNT | \
                                         UF_SERVER_TRUST_ACCOUNT)

#define USER_PRIV_GUEST                 0u
#define USER_PRIV_USER                  1u
#define USER_PRIV_ADMIN                 2u
#define USER_PRIV_MASK                  0x3u

#define DEF_MIN_PWLEN                   6u

/* Error codes from public/sdk/inc/lmerr.h:33, 44, 176, 200, 203, 224 */
#define NERR_Success                    0u
#define NERR_BASE                       2100u
#define NERR_BadUsername                (NERR_BASE + 102u)  /* 2202 */
#define NERR_UserNotFound               (NERR_BASE + 121u)  /* 2221 */
#define NERR_UserExists                 (NERR_BASE + 124u)  /* 2224 */
#define NERR_PasswordTooShort           (NERR_BASE + 145u)  /* 2245 */

/* COM apartment threading flag from public/sdk/inc/objbase.h:403 */
#define COINIT_APARTMENTTHREADED        0x2u

/* Static buffer capacities (no heap allocation, stays well under 64 KiB wasm stack) */
#define COMPOBJ_INPUT_CAP               1024u
#define COMPOBJ_OUTPUT_CAP              1024u
#define COMPOBJ_NAME_CAP                64u
#define COMPOBJ_DC_CAP                  64u
#define COMPOBJ_PWD_CAP                 64u
#define COMPOBJ_COMMENT_CAP             48u
#define COMPOBJ_MAX_ACCOUNTS            16u
#define COMPOBJ_NAMES_COUNT             8u

/*
 * Static model of USER_INFO_1 from public/sdk/inc/lmaccess.h:153-162:
 *   LPWSTR usri1_name;
 *   LPWSTR usri1_password;
 *   DWORD  usri1_password_age;
 *   DWORD  usri1_priv;
 *   LPWSTR usri1_home_dir;
 *   LPWSTR usri1_comment;
 *   DWORD  usri1_flags;
 *   LPWSTR usri1_script_path;
 */
typedef struct {
    uint32_t in_use;
    uint8_t  dc_name[COMPOBJ_DC_CAP];
    uint32_t dc_len;
    uint8_t  usri1_name[COMPOBJ_NAME_CAP];
    uint32_t name_len;
    uint8_t  usri1_password[COMPOBJ_PWD_CAP];
    uint32_t pwd_len;
    uint32_t usri1_password_age;
    uint32_t usri1_priv;
    uint8_t  usri1_comment[COMPOBJ_COMMENT_CAP];
    uint32_t comment_len;
    uint32_t usri1_flags;
} compobj_account_t;

/* struct _NAMES entry from compobj.cpp:52-64 */
typedef struct {
    const char *title;
    uint32_t    code;
} compobj_name_entry_t;

/* Names[] table matching compobj.cpp:55-64 */
static const compobj_name_entry_t g_names[COMPOBJ_NAMES_COUNT] = {
    { "FQDN\t\t",      NameFullyQualifiedDN },
    { "SAM\t\t",       NameSamCompatible    },
    { "Display\t\t",   NameDisplay          },
    { "UID\t\t",       NameUniqueId         },
    { "Canonical\t",   NameCanonical        },
    { "UserPrin\t\t",  NameUserPrincipal    },
    { "Can EX\t\t",    NameCanonicalEx      },
    { "SPN\t\t",       NameServicePrincipal }
};

/* ADSTypeNames[] table matching compobj.cpp:66-96 */
static const char *const g_ads_type_names[ADSTYPE_COUNT] = {
    "INVALID",
    "DN_STRING",
    "CASE_EXACT_STRING",
    "CASE_IGNORE_STRING",
    "PRINTABLE_STRING",
    "NUMERIC_STRING",
    "BOOLEAN",
    "INTEGER",
    "OCTET_STRING",
    "UTC_TIME",
    "LARGE_INTEGER",
    "PROV_SPECIFIC",
    "OBJECT_CLASS",
    "CASEIGNORE_LIST",
    "OCTET_LIST",
    "PATH",
    "POSTALADDRESS",
    "TIMESTAMP",
    "BACKLINK",
    "TYPEDNAME",
    "HOLD",
    "NETADDRESS",
    "REPLICAPOINTER",
    "FAXNUMBER",
    "EMAIL",
    "NT_SECURITY_DESCRIPTOR",
    "UNKNOWN",
    "DN_WITH_BINARY",
    "DN_WITH_STRING"
};

/* Default usri1_comment set by compobj.cpp:183 */
static const char g_default_comment[] = "Server cluster virtual network name";

static uint8_t g_input_buf[COMPOBJ_INPUT_CAP];
static uint8_t g_output_buf[COMPOBJ_OUTPUT_CAP];
static uint32_t g_output_len;

static compobj_account_t g_accounts[COMPOBJ_MAX_ACCOUNTS];
static uint32_t g_last_bad_param;
static uint32_t g_last_status;
static uint32_t g_coinit_flags;

/* Manual byte helpers to prevent compiler-emitted memcpy/memset imports. */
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

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t strnicmp_ascii(const uint8_t *a, const char *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (to_lower_ascii(a[i]) != to_lower_ascii((uint8_t)b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t bytes_eq_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0; i < alen; i++) {
        if (to_lower_ascii(a[i]) != to_lower_ascii(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t out_append_bytes(uint32_t pos, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n && pos < COMPOBJ_OUTPUT_CAP; i++) {
        g_output_buf[pos++] = src[i];
    }
    return pos;
}

static uint32_t out_append_cstr(uint32_t pos, const char *s) {
    return out_append_bytes(pos, (const uint8_t *)s, cstr_len(s));
}

static uint32_t out_append_char(uint32_t pos, uint8_t c) {
    if (pos < COMPOBJ_OUTPUT_CAP) {
        g_output_buf[pos++] = c;
    }
    return pos;
}

static uint32_t out_append_u32_dec(uint32_t pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        return out_append_char(pos, (uint8_t)'0');
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        pos = out_append_char(pos, tmp[--n]);
    }
    return pos;
}

static uint32_t is_hex_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ||
           (c >= (uint8_t)'a' && c <= (uint8_t)'f') ||
           (c >= (uint8_t)'A' && c <= (uint8_t)'F');
}

static uint32_t is_valid_name_char(uint8_t c) {
    if (c < 0x20u) {
        return 0u;
    }
    if (c == (uint8_t)'"' || c == (uint8_t)'/' || c == (uint8_t)'\\' ||
        c == (uint8_t)'[' || c == (uint8_t)']' || c == (uint8_t)':' ||
        c == (uint8_t)';' || c == (uint8_t)'|' || c == (uint8_t)'=' ||
        c == (uint8_t)',' || c == (uint8_t)'+' || c == (uint8_t)'*' ||
        c == (uint8_t)'?' || c == (uint8_t)'<' || c == (uint8_t)'>') {
        return 0u;
    }
    return 1u;
}

static uint32_t find_account_slot(const uint8_t *dc, uint32_t dc_len,
                                  const uint8_t *name, uint32_t name_len) {
    uint32_t i;
    for (i = 0; i < COMPOBJ_MAX_ACCOUNTS; i++) {
        if (g_accounts[i].in_use &&
            bytes_eq_ci(g_accounts[i].dc_name, g_accounts[i].dc_len, dc, dc_len) &&
            bytes_eq_ci(g_accounts[i].usri1_name, g_accounts[i].name_len, name, name_len)) {
            return i;
        }
    }
    return COMPOBJ_MAX_ACCOUNTS;
}

WASM_EXPORT uint32_t compobj_input_ptr(void) {
    return (uint32_t)(uintptr_t)g_input_buf;
}

WASM_EXPORT uint32_t compobj_input_cap(void) {
    return COMPOBJ_INPUT_CAP;
}

WASM_EXPORT uint32_t compobj_output_ptr(void) {
    return (uint32_t)(uintptr_t)g_output_buf;
}

WASM_EXPORT uint32_t compobj_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t compobj_output_cap(void) {
    return COMPOBJ_OUTPUT_CAP;
}

WASM_EXPORT void compobj_reset(void) {
    uint32_t i;
    zero_bytes(g_input_buf, COMPOBJ_INPUT_CAP);
    zero_bytes(g_output_buf, COMPOBJ_OUTPUT_CAP);
    g_output_len = 0u;
    for (i = 0; i < COMPOBJ_MAX_ACCOUNTS; i++) {
        zero_bytes((uint8_t *)&g_accounts[i], (uint32_t)sizeof(compobj_account_t));
    }
    g_last_bad_param = 0u;
    g_last_status = NERR_Success;
    g_coinit_flags = COINIT_APARTMENTTHREADED;
}

/*
 * Parse command-line switch matching _wcsnicmp checks in compobj.cpp:133-163.
 * Input buffer holds argv[1].
 */
WASM_EXPORT uint32_t compobj_parse_opcode(uint32_t len) {
    if (len > COMPOBJ_INPUT_CAP) {
        len = COMPOBJ_INPUT_CAP;
    }
    if (len >= 4u && strnicmp_ascii(g_input_buf, "-add", 4u)) {
        return COMPOBJ_OP_ADD;
    }
    if (len >= 4u && strnicmp_ascii(g_input_buf, "-del", 4u)) {
        return COMPOBJ_OP_DEL;
    }
    if (len >= 6u && strnicmp_ascii(g_input_buf, "-query", 6u)) {
        return COMPOBJ_OP_QUERY;
    }
    if (len >= 5u && strnicmp_ascii(g_input_buf, "-guid", 5u)) {
        return COMPOBJ_OP_GUID;
    }
    return COMPOBJ_OP_UNKNOWN;
}

/* Return Names[index].Code from compobj.cpp:55-64. */
WASM_EXPORT uint32_t compobj_name_code(uint32_t index) {
    if (index >= COMPOBJ_NAMES_COUNT) {
        return NameUnknown;
    }
    return g_names[index].code;
}

/* Write Names[index].Title into output buffer (compobj.cpp:55-64). */
WASM_EXPORT uint32_t compobj_name_title(uint32_t index) {
    if (index >= COMPOBJ_NAMES_COUNT) {
        g_output_len = 0u;
        return 0u;
    }
    g_output_len = out_append_cstr(0u, g_names[index].title);
    return g_output_len;
}

/* Write ADSTypeNames[ads_type] into output buffer (compobj.cpp:66-96). */
WASM_EXPORT uint32_t compobj_ads_type_name(uint32_t ads_type) {
    if (ads_type >= ADSTYPE_COUNT) {
        g_output_len = 0u;
        return 0u;
    }
    g_output_len = out_append_cstr(0u, g_ads_type_names[ads_type]);
    return g_output_len;
}

/*
 * Classify an ADSTYPEENUM value using the exact display branches in
 * compobj.cpp:375-402 (QUERY) and compobj.cpp:460-487 (GUID).
 */
WASM_EXPORT uint32_t compobj_ads_type_kind(uint32_t ads_type) {
    if (ads_type == ADSTYPE_CASE_EXACT_STRING ||
        ads_type == ADSTYPE_DN_STRING ||
        ads_type == ADSTYPE_CASE_IGNORE_STRING ||
        ads_type == ADSTYPE_PRINTABLE_STRING ||
        ads_type == ADSTYPE_NUMERIC_STRING) {
        return COMPOBJ_ATTR_KIND_STRING;
    }
    if (ads_type == ADSTYPE_BOOLEAN) {
        return COMPOBJ_ATTR_KIND_BOOLEAN;
    }
    if (ads_type == ADSTYPE_INTEGER) {
        return COMPOBJ_ATTR_KIND_INTEGER;
    }
    if (ads_type == ADSTYPE_OBJECT_CLASS) {
        return COMPOBJ_ATTR_KIND_OBJECT_CLASS;
    }
    if (ads_type == ADSTYPE_NT_SECURITY_DESCRIPTOR) {
        return COMPOBJ_ATTR_KIND_SD;
    }
    return COMPOBJ_ATTR_KIND_OTHER;
}

/*
 * Format WinNT binding string matching compobj.cpp:251:
 *   wsprintf(bindingString, L"WinNT://%ws/%ws,computer", dcName, machineName);
 * Input buffer layout: dcName[0..dc_len-1], machineName[dc_len..dc_len+machine_len-1].
 */
WASM_EXPORT uint32_t compobj_format_winnt_binding(uint32_t dc_len, uint32_t machine_len) {
    uint32_t pos = 0u;
    if (dc_len + machine_len > COMPOBJ_INPUT_CAP) {
        g_output_len = 0u;
        return 0u;
    }
    pos = out_append_cstr(pos, "WinNT://");
    pos = out_append_bytes(pos, g_input_buf, dc_len);
    pos = out_append_char(pos, (uint8_t)'/');
    pos = out_append_bytes(pos, g_input_buf + dc_len, machine_len);
    pos = out_append_cstr(pos, ",computer");
    g_output_len = pos;
    return pos;
}

/*
 * Format LDAP DN binding string matching compobj.cpp:355:
 *   wsprintf(bindingString, L"LDAP://%ws", buffer);
 */
WASM_EXPORT uint32_t compobj_format_ldap_dn_binding(uint32_t dn_len) {
    uint32_t pos = 0u;
    if (dn_len > COMPOBJ_INPUT_CAP) {
        dn_len = COMPOBJ_INPUT_CAP;
    }
    pos = out_append_cstr(pos, "LDAP://");
    pos = out_append_bytes(pos, g_input_buf, dn_len);
    g_output_len = pos;
    return pos;
}

/*
 * Format LDAP GUID binding string matching compobj.cpp:443:
 *   wsprintf(bindingString, L"LDAP://<GUID=%ws>", objectGuid);
 */
WASM_EXPORT uint32_t compobj_format_ldap_guid_binding(uint32_t guid_len) {
    uint32_t pos = 0u;
    if (guid_len > COMPOBJ_INPUT_CAP) {
        guid_len = COMPOBJ_INPUT_CAP;
    }
    pos = out_append_cstr(pos, "LDAP://<GUID=");
    pos = out_append_bytes(pos, g_input_buf, guid_len);
    pos = out_append_char(pos, (uint8_t)'>');
    g_output_len = pos;
    return pos;
}

/*
 * Convert between hyphenated GUID notation and raw byte-stream hex notation
 * as documented in compobj.cpp:433-442:
 *   Without hyphens: 2deb53aa57a6d211bbcd00105a24d6db (32 hex chars)
 *   With hyphens:    aa53eb2d-a657-11d2-bbcd-00105a24d6db (36 chars)
 *
 * Returns output length (36 when expanding raw->hyphenated, 32 when packing
 * hyphenated->raw), or 0 on invalid GUID input.
 */
WASM_EXPORT uint32_t compobj_guid_swap_bytes(uint32_t len) {
    uint8_t raw[32];
    uint32_t i;
    uint32_t pos = 0u;

    if (len == 32u) {
        for (i = 0; i < 32u; i++) {
            if (!is_hex_digit(g_input_buf[i])) {
                g_output_len = 0u;
                return 0u;
            }
            raw[i] = to_lower_ascii(g_input_buf[i]);
        }
        /* Data1 (4 bytes reversed) */
        pos = out_append_bytes(pos, raw + 6, 2u);
        pos = out_append_bytes(pos, raw + 4, 2u);
        pos = out_append_bytes(pos, raw + 2, 2u);
        pos = out_append_bytes(pos, raw + 0, 2u);
        pos = out_append_char(pos, (uint8_t)'-');
        /* Data2 (2 bytes reversed) */
        pos = out_append_bytes(pos, raw + 10, 2u);
        pos = out_append_bytes(pos, raw + 8, 2u);
        pos = out_append_char(pos, (uint8_t)'-');
        /* Data3 (2 bytes reversed) */
        pos = out_append_bytes(pos, raw + 14, 2u);
        pos = out_append_bytes(pos, raw + 12, 2u);
        pos = out_append_char(pos, (uint8_t)'-');
        /* Data4 (2 bytes + 6 bytes, big-endian order preserved) */
        pos = out_append_bytes(pos, raw + 16, 4u);
        pos = out_append_char(pos, (uint8_t)'-');
        pos = out_append_bytes(pos, raw + 20, 12u);
        g_output_len = pos;
        return pos;
    }

    if (len == 36u &&
        g_input_buf[8] == (uint8_t)'-' &&
        g_input_buf[13] == (uint8_t)'-' &&
        g_input_buf[18] == (uint8_t)'-' &&
        g_input_buf[23] == (uint8_t)'-') {
        for (i = 0; i < 36u; i++) {
            if (i == 8u || i == 13u || i == 18u || i == 23u) {
                continue;
            }
            if (!is_hex_digit(g_input_buf[i])) {
                g_output_len = 0u;
                return 0u;
            }
        }
        /* Data1 (4 bytes reversed into raw stream) */
        raw[0] = to_lower_ascii(g_input_buf[6]);
        raw[1] = to_lower_ascii(g_input_buf[7]);
        raw[2] = to_lower_ascii(g_input_buf[4]);
        raw[3] = to_lower_ascii(g_input_buf[5]);
        raw[4] = to_lower_ascii(g_input_buf[2]);
        raw[5] = to_lower_ascii(g_input_buf[3]);
        raw[6] = to_lower_ascii(g_input_buf[0]);
        raw[7] = to_lower_ascii(g_input_buf[1]);
        /* Data2 (2 bytes reversed) */
        raw[8]  = to_lower_ascii(g_input_buf[11]);
        raw[9]  = to_lower_ascii(g_input_buf[12]);
        raw[10] = to_lower_ascii(g_input_buf[9]);
        raw[11] = to_lower_ascii(g_input_buf[10]);
        /* Data3 (2 bytes reversed) */
        raw[12] = to_lower_ascii(g_input_buf[16]);
        raw[13] = to_lower_ascii(g_input_buf[17]);
        raw[14] = to_lower_ascii(g_input_buf[14]);
        raw[15] = to_lower_ascii(g_input_buf[15]);
        /* Data4 (big-endian preserved) */
        for (i = 0; i < 4u; i++) {
            raw[16u + i] = to_lower_ascii(g_input_buf[19u + i]);
        }
        for (i = 0; i < 12u; i++) {
            raw[20u + i] = to_lower_ascii(g_input_buf[24u + i]);
        }
        g_output_len = out_append_bytes(0u, raw, 32u);
        return g_output_len;
    }

    g_output_len = 0u;
    return 0u;
}

/*
 * Format computer object name variants matching EXTENDED_NAME_FORMAT in
 * public/sdk/inc/secext.h:36-105.
 * Input buffer layout: domain[0..domain_len-1], node[domain_len..domain_len+node_len-1].
 */
WASM_EXPORT uint32_t compobj_format_name(uint32_t format_code,
                                         uint32_t domain_len,
                                         uint32_t node_len) {
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t start;

    if (domain_len == 0u || node_len == 0u || domain_len + node_len > COMPOBJ_INPUT_CAP) {
        g_output_len = 0u;
        return 0u;
    }

    if (format_code == NameFullyQualifiedDN) {
        /* CN=<node>,CN=Computers,DC=<label1>,DC=<label2>... */
        pos = out_append_cstr(pos, "CN=");
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
        pos = out_append_cstr(pos, ",CN=Computers");
        start = 0u;
        for (i = 0; i <= domain_len; i++) {
            if (i == domain_len || g_input_buf[i] == (uint8_t)'.') {
                if (i > start) {
                    pos = out_append_cstr(pos, ",DC=");
                    pos = out_append_bytes(pos, g_input_buf + start, i - start);
                }
                start = i + 1u;
            }
        }
    } else if (format_code == NameSamCompatible) {
        /* <NetBIOSDomain>\<node>$ */
        uint32_t nb_len = domain_len;
        for (i = 0; i < domain_len; i++) {
            if (g_input_buf[i] == (uint8_t)'.') {
                nb_len = i;
                break;
            }
        }
        pos = out_append_bytes(pos, g_input_buf, nb_len);
        pos = out_append_char(pos, (uint8_t)'\\');
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
        pos = out_append_char(pos, (uint8_t)'$');
    } else if (format_code == NameDisplay) {
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
    } else if (format_code == NameCanonical) {
        /* <domain>/Computers/<node> */
        pos = out_append_bytes(pos, g_input_buf, domain_len);
        pos = out_append_cstr(pos, "/Computers/");
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
    } else if (format_code == NameUserPrincipal) {
        /* <node>$@<domain> */
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
        pos = out_append_cstr(pos, "$@");
        pos = out_append_bytes(pos, g_input_buf, domain_len);
    } else if (format_code == NameCanonicalEx) {
        /* Same as NameCanonical except rightmost '/' is '\n' (secext.h:90-93). */
        pos = out_append_bytes(pos, g_input_buf, domain_len);
        pos = out_append_cstr(pos, "/Computers\n");
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
    } else if (format_code == NameServicePrincipal) {
        /* HOST/<node>.<domain>/<domain> */
        pos = out_append_cstr(pos, "HOST/");
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
        pos = out_append_char(pos, (uint8_t)'.');
        pos = out_append_bytes(pos, g_input_buf, domain_len);
        pos = out_append_char(pos, (uint8_t)'/');
        pos = out_append_bytes(pos, g_input_buf, domain_len);
    } else if (format_code == NameDnsDomain) {
        /* <domain>\<node>$ (secext.h:99-101) */
        pos = out_append_bytes(pos, g_input_buf, domain_len);
        pos = out_append_char(pos, (uint8_t)'\\');
        pos = out_append_bytes(pos, g_input_buf + domain_len, node_len);
        pos = out_append_char(pos, (uint8_t)'$');
    } else {
        g_output_len = 0u;
        return 0u;
    }

    g_output_len = pos;
    return pos;
}

/*
 * Model NetUserAdd(..., 1, (PBYTE)&netUI1, &badParam) from compobj.cpp:173-194.
 * Input buffer layout: dcName[0..dc_len-1], machineName[dc_len..], pwd[dc_len+name_len..].
 * Returns NERR_Success (0) or exact NERR_* code from lmerr.h.
 */
WASM_EXPORT uint32_t compobj_add_account(uint32_t dc_len,
                                         uint32_t name_len,
                                         uint32_t pwd_len) {
    uint32_t i;
    uint32_t slot = COMPOBJ_MAX_ACCOUNTS;
    uint32_t c_len;

    if (dc_len == 0u || dc_len >= COMPOBJ_DC_CAP ||
        name_len == 0u || name_len >= COMPOBJ_NAME_CAP ||
        pwd_len >= COMPOBJ_PWD_CAP ||
        dc_len + name_len + pwd_len > COMPOBJ_INPUT_CAP) {
        g_last_bad_param = 1u;
        g_last_status = NERR_BadUsername;
        return NERR_BadUsername;
    }

    for (i = 0; i < name_len; i++) {
        if (!is_valid_name_char(g_input_buf[dc_len + i])) {
            g_last_bad_param = 1u;
            g_last_status = NERR_BadUsername;
            return NERR_BadUsername;
        }
    }

    if (pwd_len < DEF_MIN_PWLEN) {
        g_last_bad_param = 2u;
        g_last_status = NERR_PasswordTooShort;
        return NERR_PasswordTooShort;
    }

    if (find_account_slot(g_input_buf, dc_len, g_input_buf + dc_len, name_len) < COMPOBJ_MAX_ACCOUNTS) {
        g_last_bad_param = 1u;
        g_last_status = NERR_UserExists;
        return NERR_UserExists;
    }

    for (i = 0; i < COMPOBJ_MAX_ACCOUNTS; i++) {
        if (!g_accounts[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == COMPOBJ_MAX_ACCOUNTS) {
        g_last_bad_param = 0u;
        g_last_status = NERR_BASE + 19u; /* NERR_NoRoom */
        return g_last_status;
    }

    zero_bytes((uint8_t *)&g_accounts[slot], (uint32_t)sizeof(compobj_account_t));
    g_accounts[slot].in_use = 1u;
    copy_bytes(g_accounts[slot].dc_name, g_input_buf, dc_len);
    g_accounts[slot].dc_len = dc_len;
    copy_bytes(g_accounts[slot].usri1_name, g_input_buf + dc_len, name_len);
    g_accounts[slot].name_len = name_len;
    copy_bytes(g_accounts[slot].usri1_password, g_input_buf + dc_len + name_len, pwd_len);
    g_accounts[slot].pwd_len = pwd_len;
    g_accounts[slot].usri1_password_age = 0u;
    g_accounts[slot].usri1_flags = UF_WORKSTATION_TRUST_ACCOUNT | UF_SCRIPT;
    g_accounts[slot].usri1_priv = USER_PRIV_USER;
    c_len = cstr_len(g_default_comment);
    copy_bytes(g_accounts[slot].usri1_comment, (const uint8_t *)g_default_comment, c_len);
    g_accounts[slot].comment_len = c_len;

    g_last_bad_param = 0u;
    g_last_status = NERR_Success;
    return NERR_Success;
}

/*
 * Model NetUserDel(dcName, machineName) from compobj.cpp:195-204.
 * Input buffer layout: dcName[0..dc_len-1], machineName[dc_len..dc_len+name_len-1].
 */
WASM_EXPORT uint32_t compobj_del_account(uint32_t dc_len, uint32_t name_len) {
    uint32_t slot;
    if (dc_len == 0u || name_len == 0u || dc_len + name_len > COMPOBJ_INPUT_CAP) {
        g_last_status = NERR_BadUsername;
        return NERR_BadUsername;
    }
    slot = find_account_slot(g_input_buf, dc_len, g_input_buf + dc_len, name_len);
    if (slot >= COMPOBJ_MAX_ACCOUNTS) {
        g_last_status = NERR_UserNotFound;
        return NERR_UserNotFound;
    }
    zero_bytes((uint8_t *)&g_accounts[slot], (uint32_t)sizeof(compobj_account_t));
    g_last_status = NERR_Success;
    return NERR_Success;
}

WASM_EXPORT uint32_t compobj_account_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < COMPOBJ_MAX_ACCOUNTS; i++) {
        if (g_accounts[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t compobj_account_flags(uint32_t slot) {
    if (slot >= COMPOBJ_MAX_ACCOUNTS || !g_accounts[slot].in_use) {
        return 0u;
    }
    return g_accounts[slot].usri1_flags;
}

WASM_EXPORT uint32_t compobj_account_priv(uint32_t slot) {
    if (slot >= COMPOBJ_MAX_ACCOUNTS || !g_accounts[slot].in_use) {
        return 0u;
    }
    return g_accounts[slot].usri1_priv;
}

WASM_EXPORT uint32_t compobj_last_bad_param(void) {
    return g_last_bad_param;
}

WASM_EXPORT uint32_t compobj_last_status(void) {
    return g_last_status;
}

WASM_EXPORT uint32_t compobj_coinit_flags(void) {
    return g_coinit_flags;
}

/*
 * Basic self-relative SECURITY_DESCRIPTOR header check corresponding to the
 * IsValidSecurityDescriptor guard in compobj.cpp:395 and 480.
 * Checks Revision == 1 and minimum length == 20 bytes.
 */
WASM_EXPORT uint32_t compobj_validate_sd_header(uint32_t len) {
    if (len < 20u || len > COMPOBJ_INPUT_CAP) {
        return 0u;
    }
    if (g_input_buf[0] != 1u) {
        return 0u;
    }
    return 1u;
}

/*
 * Format ADS_ATTR_INFO value output matching compobj.cpp:375-402.
 */
WASM_EXPORT uint32_t compobj_format_attr_value(uint32_t ads_type, uint32_t val_len, uint32_t num_val) {
    uint32_t pos = 0u;
    uint32_t kind = compobj_ads_type_kind(ads_type);
    if (val_len > COMPOBJ_INPUT_CAP) {
        val_len = COMPOBJ_INPUT_CAP;
    }
    if (kind == COMPOBJ_ATTR_KIND_STRING || kind == COMPOBJ_ATTR_KIND_OBJECT_CLASS) {
        pos = out_append_cstr(pos, "  ");
        pos = out_append_bytes(pos, g_input_buf, val_len);
    } else if (kind == COMPOBJ_ATTR_KIND_BOOLEAN) {
        pos = out_append_cstr(pos, num_val ? "  TRUE" : "  FALSE");
    } else if (kind == COMPOBJ_ATTR_KIND_INTEGER) {
        pos = out_append_cstr(pos, "  ");
        pos = out_append_u32_dec(pos, num_val);
    } else if (kind == COMPOBJ_ATTR_KIND_SD) {
        if (compobj_validate_sd_header(val_len)) {
            pos = out_append_cstr(pos, "    SD is valid");
        } else {
            pos = out_append_cstr(pos, "  SD is invalid");
        }
    }
    g_output_len = pos;
    return pos;
}

/* Exported constant accessors for verification without duplicating magic numbers. */
WASM_EXPORT uint32_t compobj_const_default_flags(void) {
    return UF_WORKSTATION_TRUST_ACCOUNT | UF_SCRIPT;
}

WASM_EXPORT uint32_t compobj_const_machine_account_mask(void) {
    return UF_MACHINE_ACCOUNT_MASK;
}
