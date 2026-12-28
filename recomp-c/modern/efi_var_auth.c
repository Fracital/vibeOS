/*
 * Standalone freestanding wasm32 UEFI 2.10 Variable Store, Authenticated
 * Variable (Auth2), and Secure Boot Signature Database (ESL/ESD) codec.
 *
 * Implements UEFI Specification 2.10 Chapters 8 and 32 structures:
 *   - EFI_GUID (16-byte mixed-endian) encode/decode/compare and well-known
 *     GUID matchers (gEfiGlobalVariableGuid, gEfiAuthenticatedVariableGuid,
 *     gEfiImageSecurityDatabaseGuid, gEfiCertSha256Guid, gEfiCertX509Guid,
 *     gEfiCertPkcs7Guid).
 *   - EFI_TIME (16-byte) encode/decode, Gregorian leap-year range validator,
 *     and chronological compare helper.
 *   - VARIABLE_STORE_HEADER (28-byte) encode/decode/validate.
 *   - AUTHENTICATED_VARIABLE_HEADER (60-byte) encode/decode and attribute
 *     validator (NV/BS/RT/HR/AUTH/TIME_BASED_AUTH/APPEND_WRITE/ENHANCED_AUTH).
 *   - 4-byte-aligned Variable Store walker (StartId validation, active vs
 *     deleted vs header-only state, name/data offsets and sizes).
 *   - EFI_SIGNATURE_LIST (28-byte) and EFI_SIGNATURE_DATA entry codec,
 *     validator, and walker (SHA-256 48-byte entries and variable X.509 DER).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + byte loops).
 *   - All exported 8-bit parameters use uint8_t to avoid signext i8 ABI issues.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define EFI_VAR_AUTH_MODULE_VERSION 0x00021000u /* UEFI 2.10 */

/* ---- Error / status codes ---- */

#define EFI_OK                      0
#define EFI_ERR_NULL                (-1)
#define EFI_ERR_SIZE                (-2)
#define EFI_ERR_SIGNATURE           (-3)
#define EFI_ERR_FORMAT              (-4)
#define EFI_ERR_STATE               (-5)
#define EFI_ERR_START_ID            (-6)
#define EFI_ERR_ATTRIBUTES          (-7)
#define EFI_ERR_TIME                (-8)
#define EFI_ERR_OVERFLOW            (-9)
#define EFI_ERR_ALIGNMENT           (-10)
#define EFI_ERR_NAME_SIZE           (-11)
#define EFI_ERR_END                 (-12)
#define EFI_ERR_INDEX               (-13)
#define EFI_ERR_SIG_SIZE            (-14)
#define EFI_ERR_SIG_HDR_SIZE        (-15)
#define EFI_ERR_SIG_TYPE            (-16)
#define EFI_ERR_DER                 (-17)
#define EFI_ERR_CAPACITY            (-18)

/* ---- Wire sizes ---- */

#define EFI_GUID_SIZE               16u
#define EFI_TIME_SIZE               16u
#define EFI_VAR_STORE_HDR_SIZE      28u
#define EFI_AUTH_VAR_HDR_SIZE       60u
#define EFI_SIG_LIST_HDR_SIZE       28u
#define EFI_SIG_OWNER_SIZE          16u
#define EFI_SHA256_SIZE             32u
#define EFI_SIG_SHA256_ENTRY_SIZE   48u /* 16 owner GUID + 32 SHA-256 digest */

/* ---- Variable Store constants (EDK2 VariableFormat.h) ---- */

#define EFI_VAR_STORE_FORMATTED     0x5Au
#define EFI_VAR_STORE_HEALTHY       0xFEu
#define EFI_VAR_START_ID            0x55AAu
#define EFI_VAR_ERASED_ID           0xFFFFu

/* Variable header State flags (active-low NOR flash transitions) */
#define EFI_VAR_IN_DELETED_TRANS    0xFEu
#define EFI_VAR_DELETED             0xFDu
#define EFI_VAR_HEADER_VALID_ONLY   0x7Fu
#define EFI_VAR_ADDED               0x3Fu

/* Decoded variable entry state classification */
#define EFI_VAR_STATE_INVALID       0u
#define EFI_VAR_STATE_ACTIVE        1u
#define EFI_VAR_STATE_DELETED       2u
#define EFI_VAR_STATE_HEADER_ONLY   3u

/* ---- Variable Attributes (UEFI 2.10 Section 8.2.1) ---- */

#define EFI_VAR_ATTR_NON_VOLATILE       0x00000001u
#define EFI_VAR_ATTR_BOOTSERVICE_ACCESS 0x00000002u
#define EFI_VAR_ATTR_RUNTIME_ACCESS     0x00000004u
#define EFI_VAR_ATTR_HW_ERROR_RECORD    0x00000008u
#define EFI_VAR_ATTR_AUTH_WRITE         0x00000010u /* deprecated */
#define EFI_VAR_ATTR_TIME_BASED_AUTH    0x00000020u
#define EFI_VAR_ATTR_APPEND_WRITE       0x00000040u
#define EFI_VAR_ATTR_ENHANCED_AUTH      0x00000080u

#define EFI_VAR_ATTR_KNOWN_MASK         0x000000FFu

/* ---- EFI_TIME constants (UEFI 2.10 Section 8.3.1) ---- */

#define EFI_TIME_UNSPECIFIED_TZ         2047
#define EFI_TIME_TZ_MIN                 (-1440)
#define EFI_TIME_TZ_MAX                 1440
#define EFI_TIME_DAYLIGHT_ADJUST        0x01u
#define EFI_TIME_DAYLIGHT_IN            0x02u
#define EFI_TIME_DAYLIGHT_MASK          0x03u
#define EFI_TIME_MAX_NANOSECOND         999999999u

/* ---- Well-known GUID IDs ---- */

#define EFI_GUID_ID_UNKNOWN             0u
#define EFI_GUID_ID_GLOBAL_VARIABLE     1u
#define EFI_GUID_ID_AUTH_VARIABLE       2u
#define EFI_GUID_ID_IMAGE_SEC_DB        3u
#define EFI_GUID_ID_CERT_SHA256         4u
#define EFI_GUID_ID_CERT_X509           5u
#define EFI_GUID_ID_CERT_PKCS7          6u

/* ---- Static scratch buffer for JS interop ---- */

#define EFI_SCRATCH_SIZE                65536u
static uint8_t g_scratch[EFI_SCRATCH_SIZE];

/* ---- Freestanding byte/LE helpers (no libc imports) ---- */

INTERNAL void mem_zero(uint8_t *dst, uint32_t len) {
    volatile uint8_t *v = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        v[i] = 0u;
    }
}

INTERNAL void mem_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *vd = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        vd[i] = src[i];
    }
}

INTERNAL int32_t mem_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL uint32_t align4_u32(uint32_t val, uint32_t *out) {
    uint32_t rem = val & 3u;
    if (rem == 0u) {
        *out = val;
        return 0u;
    }
    uint32_t add = 4u - rem;
    if (val > 0xFFFFFFFFu - add) {
        return 1u;
    }
    *out = val + add;
    return 0u;
}

/* ---- Well-known UEFI GUIDs in mixed-endian wire format ---- */

/* gEfiGlobalVariableGuid: 8BE4DF61-93CA-11D2-AA0D-00E098032B8C */
static const uint8_t g_guid_global_variable[16] = {
    0x61u, 0xDFu, 0xE4u, 0x8Bu, 0xCAu, 0x93u, 0xD2u, 0x11u,
    0xAAu, 0x0Du, 0x00u, 0xE0u, 0x98u, 0x03u, 0x2Bu, 0x8Cu
};

/* gEfiAuthenticatedVariableGuid: AAF32C78-947B-439A-A180-2E144EC37792 */
static const uint8_t g_guid_auth_variable[16] = {
    0x78u, 0x2Cu, 0xF3u, 0xAAu, 0x7Bu, 0x94u, 0x9Au, 0x43u,
    0xA1u, 0x80u, 0x2Eu, 0x14u, 0x4Eu, 0xC3u, 0x77u, 0x92u
};

/* gEfiImageSecurityDatabaseGuid: D719B2CB-3D3A-4596-A3BC-DAD00E67656F */
static const uint8_t g_guid_image_sec_db[16] = {
    0xCBu, 0xB2u, 0x19u, 0xD7u, 0x3Au, 0x3Du, 0x96u, 0x45u,
    0xA3u, 0xBCu, 0xDAu, 0xD0u, 0x0Eu, 0x67u, 0x65u, 0x6Fu
};

/* gEfiCertSha256Guid: C1C41626-504C-4092-ACA9-41F936934328 */
static const uint8_t g_guid_cert_sha256[16] = {
    0x26u, 0x16u, 0xC4u, 0xC1u, 0x4Cu, 0x50u, 0x92u, 0x40u,
    0xACu, 0xA9u, 0x41u, 0xF9u, 0x36u, 0x93u, 0x43u, 0x28u
};

/* gEfiCertX509Guid: A5C059A1-94E4-4AA7-87B5-AB155C2BF072 */
static const uint8_t g_guid_cert_x509[16] = {
    0xA1u, 0x59u, 0xC0u, 0xA5u, 0xE4u, 0x94u, 0xA7u, 0x4Au,
    0x87u, 0xB5u, 0xABu, 0x15u, 0x5Cu, 0x2Bu, 0xF0u, 0x72u
};

/* gEfiCertPkcs7Guid: 4AAFD29D-68DF-49EE-8AA9-347D375665A7 */
static const uint8_t g_guid_cert_pkcs7[16] = {
    0x9Du, 0xD2u, 0xAFu, 0x4Au, 0xDFu, 0x68u, 0xEEu, 0x49u,
    0x8Au, 0xA9u, 0x34u, 0x7Du, 0x37u, 0x56u, 0x65u, 0xA7u
};

INTERNAL const uint8_t *guid_bytes_by_id(uint32_t guid_id) {
    switch (guid_id) {
    case EFI_GUID_ID_GLOBAL_VARIABLE: return g_guid_global_variable;
    case EFI_GUID_ID_AUTH_VARIABLE:   return g_guid_auth_variable;
    case EFI_GUID_ID_IMAGE_SEC_DB:    return g_guid_image_sec_db;
    case EFI_GUID_ID_CERT_SHA256:     return g_guid_cert_sha256;
    case EFI_GUID_ID_CERT_X509:       return g_guid_cert_x509;
    case EFI_GUID_ID_CERT_PKCS7:      return g_guid_cert_pkcs7;
    default:                          return NULL;
    }
}

/* ---- Decoded structs stored statically for easy JS/WASM inspection ---- */

typedef struct {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t  data4[8];
} efi_guid_t;

typedef struct {
    uint16_t year;
    uint8_t  month;
    uint8_t  day;
    uint8_t  hour;
    uint8_t  minute;
    uint8_t  second;
    uint8_t  pad1;
    uint32_t nanosecond;
    uint16_t timezone_raw; /* signed int16 stored as raw bits */
    uint8_t  daylight;
    uint8_t  pad2;
} efi_time_t;

typedef struct {
    uint8_t  signature[16];
    uint32_t size;
    uint8_t  format;
    uint8_t  state;
    uint16_t reserved;
    uint32_t reserved1;
} efi_var_store_hdr_t;

typedef struct {
    uint16_t   start_id;
    uint8_t    state;
    uint8_t    reserved;
    uint32_t   attributes;
    uint32_t   monotonic_lo;
    uint32_t   monotonic_hi;
    efi_time_t timestamp;
    uint32_t   pubkey_index;
    uint32_t   name_size;
    uint32_t   data_size;
    uint8_t    vendor_guid[16];
} efi_auth_var_hdr_t;

typedef struct {
    uint32_t header_offset;
    uint32_t next_offset;
    uint32_t name_offset;
    uint32_t name_size;
    uint32_t data_offset;
    uint32_t data_size;
    uint32_t state_class;
    uint8_t  raw_state;
    uint32_t attributes;
    uint32_t monotonic_lo;
    uint32_t monotonic_hi;
    uint32_t pubkey_index;
    efi_time_t timestamp;
    uint8_t  vendor_guid[16];
} efi_var_walk_entry_t;

typedef struct {
    uint8_t  sig_type[16];
    uint32_t list_size;
    uint32_t header_size;
    uint32_t sig_size;
    uint32_t header_offset;
    uint32_t data_offset;
    uint32_t entry_count;
} efi_sig_list_t;

typedef struct {
    uint8_t  owner_guid[16];
    uint32_t payload_offset;
    uint32_t payload_size;
    uint32_t entry_offset;
} efi_sig_entry_t;

static efi_guid_t           g_last_guid;
static efi_time_t           g_last_time;
static efi_var_store_hdr_t  g_last_store_hdr;
static efi_auth_var_hdr_t   g_last_var_hdr;
static efi_var_walk_entry_t g_last_walk_entry;
static efi_sig_list_t       g_last_sig_list;
static efi_sig_entry_t      g_last_sig_entry;

/* ---- Module & scratch exports ---- */

WASM_EXPORT uint32_t efi_var_auth_version(void) {
    return EFI_VAR_AUTH_MODULE_VERSION;
}

WASM_EXPORT uint32_t efi_var_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t efi_var_get_scratch_size(void) {
    return EFI_SCRATCH_SIZE;
}

WASM_EXPORT void efi_var_clear_scratch(uint32_t len) {
    if (len > EFI_SCRATCH_SIZE) {
        len = EFI_SCRATCH_SIZE;
    }
    mem_zero(g_scratch, len);
}

/* ---- EFI_GUID API ---- */

WASM_EXPORT int32_t efi_guid_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t data1,
    uint32_t data2,
    uint32_t data3,
    uint32_t d4_0,
    uint32_t d4_1,
    uint32_t d4_2,
    uint32_t d4_3,
    uint32_t d4_4,
    uint32_t d4_5,
    uint32_t d4_6,
    uint32_t d4_7
) {
    if (!out) {
        return EFI_ERR_NULL;
    }
    if (out_len < EFI_GUID_SIZE) {
        return EFI_ERR_SIZE;
    }
    write_u32_le(out + 0, data1);
    write_u16_le(out + 4, (uint16_t)(data2 & 0xFFFFu));
    write_u16_le(out + 6, (uint16_t)(data3 & 0xFFFFu));
    out[8]  = (uint8_t)(d4_0 & 0xFFu);
    out[9]  = (uint8_t)(d4_1 & 0xFFu);
    out[10] = (uint8_t)(d4_2 & 0xFFu);
    out[11] = (uint8_t)(d4_3 & 0xFFu);
    out[12] = (uint8_t)(d4_4 & 0xFFu);
    out[13] = (uint8_t)(d4_5 & 0xFFu);
    out[14] = (uint8_t)(d4_6 & 0xFFu);
    out[15] = (uint8_t)(d4_7 & 0xFFu);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_guid_decode(const uint8_t *in, uint32_t in_len) {
    uint32_t i;
    if (!in) {
        return EFI_ERR_NULL;
    }
    if (in_len < EFI_GUID_SIZE) {
        return EFI_ERR_SIZE;
    }
    g_last_guid.data1 = read_u32_le(in + 0);
    g_last_guid.data2 = read_u16_le(in + 4);
    g_last_guid.data3 = read_u16_le(in + 6);
    for (i = 0u; i < 8u; i++) {
        g_last_guid.data4[i] = in[8u + i];
    }
    return EFI_OK;
}

WASM_EXPORT uint32_t efi_guid_last_data1(void) { return g_last_guid.data1; }
WASM_EXPORT uint32_t efi_guid_last_data2(void) { return (uint32_t)g_last_guid.data2; }
WASM_EXPORT uint32_t efi_guid_last_data3(void) { return (uint32_t)g_last_guid.data3; }
WASM_EXPORT uint32_t efi_guid_last_data4_byte(uint32_t idx) {
    if (idx >= 8u) {
        return 0u;
    }
    return (uint32_t)g_last_guid.data4[idx];
}

WASM_EXPORT int32_t efi_guid_compare(const uint8_t *a, const uint8_t *b) {
    if (!a || !b) {
        return EFI_ERR_NULL;
    }
    return mem_equal(a, b, EFI_GUID_SIZE) ? 1 : 0;
}

WASM_EXPORT uint32_t efi_guid_identify(const uint8_t *guid, uint32_t len) {
    uint32_t id;
    if (!guid || len < EFI_GUID_SIZE) {
        return EFI_GUID_ID_UNKNOWN;
    }
    for (id = 1u; id <= 6u; id++) {
        const uint8_t *known = guid_bytes_by_id(id);
        if (known && mem_equal(guid, known, EFI_GUID_SIZE)) {
            return id;
        }
    }
    return EFI_GUID_ID_UNKNOWN;
}

WASM_EXPORT int32_t efi_guid_write_known(uint8_t *out, uint32_t out_len, uint32_t guid_id) {
    const uint8_t *known;
    if (!out) {
        return EFI_ERR_NULL;
    }
    if (out_len < EFI_GUID_SIZE) {
        return EFI_ERR_SIZE;
    }
    known = guid_bytes_by_id(guid_id);
    if (!known) {
        return EFI_ERR_INDEX;
    }
    mem_copy(out, known, EFI_GUID_SIZE);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_guid_is_global_variable(const uint8_t *g, uint32_t len) {
    return (g && len >= EFI_GUID_SIZE && mem_equal(g, g_guid_global_variable, EFI_GUID_SIZE)) ? 1 : 0;
}

WASM_EXPORT int32_t efi_guid_is_authenticated_variable(const uint8_t *g, uint32_t len) {
    return (g && len >= EFI_GUID_SIZE && mem_equal(g, g_guid_auth_variable, EFI_GUID_SIZE)) ? 1 : 0;
}

WASM_EXPORT int32_t efi_guid_is_image_security_database(const uint8_t *g, uint32_t len) {
    return (g && len >= EFI_GUID_SIZE && mem_equal(g, g_guid_image_sec_db, EFI_GUID_SIZE)) ? 1 : 0;
}

WASM_EXPORT int32_t efi_guid_is_cert_sha256(const uint8_t *g, uint32_t len) {
    return (g && len >= EFI_GUID_SIZE && mem_equal(g, g_guid_cert_sha256, EFI_GUID_SIZE)) ? 1 : 0;
}

WASM_EXPORT int32_t efi_guid_is_cert_x509(const uint8_t *g, uint32_t len) {
    return (g && len >= EFI_GUID_SIZE && mem_equal(g, g_guid_cert_x509, EFI_GUID_SIZE)) ? 1 : 0;
}

WASM_EXPORT int32_t efi_guid_is_cert_pkcs7(const uint8_t *g, uint32_t len) {
    return (g && len >= EFI_GUID_SIZE && mem_equal(g, g_guid_cert_pkcs7, EFI_GUID_SIZE)) ? 1 : 0;
}

/* ---- EFI_TIME API ---- */

INTERNAL int32_t is_leap_year(uint32_t year) {
    if ((year % 400u) == 0u) {
        return 1;
    }
    if ((year % 100u) == 0u) {
        return 0;
    }
    return ((year % 4u) == 0u) ? 1 : 0;
}

INTERNAL uint32_t days_in_month(uint32_t year, uint32_t month) {
    switch (month) {
    case 1u: case 3u: case 5u: case 7u: case 8u: case 10u: case 12u:
        return 31u;
    case 4u: case 6u: case 9u: case 11u:
        return 30u;
    case 2u:
        return is_leap_year(year) ? 29u : 28u;
    default:
        return 0u;
    }
}

INTERNAL int32_t decode_time_into(const uint8_t *in, efi_time_t *out) {
    out->year         = read_u16_le(in + 0);
    out->month        = in[2];
    out->day          = in[3];
    out->hour         = in[4];
    out->minute       = in[5];
    out->second       = in[6];
    out->pad1         = in[7];
    out->nanosecond   = read_u32_le(in + 8);
    out->timezone_raw = read_u16_le(in + 12);
    out->daylight     = in[14];
    out->pad2         = in[15];
    return EFI_OK;
}

INTERNAL int32_t validate_time_struct(const efi_time_t *t, uint32_t allow_zero_date) {
    int32_t tz;
    uint32_t max_day;

    if (allow_zero_date &&
        t->year == 0u && t->month == 0u && t->day == 0u &&
        t->hour == 0u && t->minute == 0u && t->second == 0u &&
        t->nanosecond == 0u && t->timezone_raw == 0u &&
        t->daylight == 0u && t->pad1 == 0u && t->pad2 == 0u) {
        return EFI_OK;
    }

    if (t->year < 1900u || t->year > 9999u) {
        return EFI_ERR_TIME;
    }
    if (t->month < 1u || t->month > 12u) {
        return EFI_ERR_TIME;
    }
    max_day = days_in_month((uint32_t)t->year, (uint32_t)t->month);
    if (t->day < 1u || (uint32_t)t->day > max_day) {
        return EFI_ERR_TIME;
    }
    if (t->hour > 23u || t->minute > 59u || t->second > 59u) {
        return EFI_ERR_TIME;
    }
    if (t->pad1 != 0u || t->pad2 != 0u) {
        return EFI_ERR_TIME;
    }
    if (t->nanosecond > EFI_TIME_MAX_NANOSECOND) {
        return EFI_ERR_TIME;
    }
    tz = (int32_t)(int16_t)t->timezone_raw;
    if (tz != EFI_TIME_UNSPECIFIED_TZ && (tz < EFI_TIME_TZ_MIN || tz > EFI_TIME_TZ_MAX)) {
        return EFI_ERR_TIME;
    }
    if ((t->daylight & (uint8_t)(~EFI_TIME_DAYLIGHT_MASK)) != 0u) {
        return EFI_ERR_TIME;
    }
    return EFI_OK;
}

WASM_EXPORT int32_t efi_time_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t year,
    uint8_t  month,
    uint8_t  day,
    uint8_t  hour,
    uint8_t  minute,
    uint8_t  second,
    uint32_t nanosecond,
    uint32_t timezone_raw,
    uint8_t  daylight
) {
    efi_time_t t;
    if (!out) {
        return EFI_ERR_NULL;
    }
    if (out_len < EFI_TIME_SIZE) {
        return EFI_ERR_SIZE;
    }
    t.year         = (uint16_t)(year & 0xFFFFu);
    t.month        = month;
    t.day          = day;
    t.hour         = hour;
    t.minute       = minute;
    t.second       = second;
    t.pad1         = 0u;
    t.nanosecond   = nanosecond;
    t.timezone_raw = (uint16_t)(timezone_raw & 0xFFFFu);
    t.daylight     = daylight;
    t.pad2         = 0u;

    if (validate_time_struct(&t, 0u) != EFI_OK) {
        return EFI_ERR_TIME;
    }

    write_u16_le(out + 0, t.year);
    out[2] = t.month;
    out[3] = t.day;
    out[4] = t.hour;
    out[5] = t.minute;
    out[6] = t.second;
    out[7] = 0u;
    write_u32_le(out + 8, t.nanosecond);
    write_u16_le(out + 12, t.timezone_raw);
    out[14] = t.daylight;
    out[15] = 0u;
    return EFI_OK;
}

WASM_EXPORT int32_t efi_time_decode(const uint8_t *in, uint32_t in_len) {
    if (!in) {
        return EFI_ERR_NULL;
    }
    if (in_len < EFI_TIME_SIZE) {
        return EFI_ERR_SIZE;
    }
    decode_time_into(in, &g_last_time);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_time_validate(const uint8_t *in, uint32_t in_len, uint32_t allow_zero_date) {
    efi_time_t t;
    if (!in) {
        return EFI_ERR_NULL;
    }
    if (in_len < EFI_TIME_SIZE) {
        return EFI_ERR_SIZE;
    }
    decode_time_into(in, &t);
    return validate_time_struct(&t, allow_zero_date);
}

WASM_EXPORT int32_t efi_time_compare(
    const uint8_t *a,
    uint32_t a_len,
    const uint8_t *b,
    uint32_t b_len
) {
    efi_time_t ta;
    efi_time_t tb;
    if (!a || !b) {
        return EFI_ERR_NULL;
    }
    if (a_len < EFI_TIME_SIZE || b_len < EFI_TIME_SIZE) {
        return EFI_ERR_SIZE;
    }
    decode_time_into(a, &ta);
    decode_time_into(b, &tb);

    if (ta.year != tb.year)             return (ta.year < tb.year) ? -1 : 1;
    if (ta.month != tb.month)           return (ta.month < tb.month) ? -1 : 1;
    if (ta.day != tb.day)               return (ta.day < tb.day) ? -1 : 1;
    if (ta.hour != tb.hour)             return (ta.hour < tb.hour) ? -1 : 1;
    if (ta.minute != tb.minute)         return (ta.minute < tb.minute) ? -1 : 1;
    if (ta.second != tb.second)         return (ta.second < tb.second) ? -1 : 1;
    if (ta.nanosecond != tb.nanosecond) return (ta.nanosecond < tb.nanosecond) ? -1 : 1;
    return 0;
}

WASM_EXPORT uint32_t efi_time_last_year(void)       { return (uint32_t)g_last_time.year; }
WASM_EXPORT uint32_t efi_time_last_month(void)      { return (uint32_t)g_last_time.month; }
WASM_EXPORT uint32_t efi_time_last_day(void)        { return (uint32_t)g_last_time.day; }
WASM_EXPORT uint32_t efi_time_last_hour(void)       { return (uint32_t)g_last_time.hour; }
WASM_EXPORT uint32_t efi_time_last_minute(void)     { return (uint32_t)g_last_time.minute; }
WASM_EXPORT uint32_t efi_time_last_second(void)     { return (uint32_t)g_last_time.second; }
WASM_EXPORT uint32_t efi_time_last_nanosecond(void) { return g_last_time.nanosecond; }
WASM_EXPORT uint32_t efi_time_last_timezone(void)   { return (uint32_t)g_last_time.timezone_raw; }
WASM_EXPORT uint32_t efi_time_last_daylight(void)   { return (uint32_t)g_last_time.daylight; }

/* ---- VARIABLE_STORE_HEADER (28 bytes) API ---- */

WASM_EXPORT int32_t efi_var_store_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *sig_guid,
    uint32_t store_size,
    uint8_t  format,
    uint8_t  state
) {
    if (!out) {
        return EFI_ERR_NULL;
    }
    if (out_len < EFI_VAR_STORE_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    if (store_size < EFI_VAR_STORE_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    if (sig_guid) {
        mem_copy(out, sig_guid, EFI_GUID_SIZE);
    } else {
        mem_copy(out, g_guid_auth_variable, EFI_GUID_SIZE);
    }
    write_u32_le(out + 16, store_size);
    out[20] = format;
    out[21] = state;
    write_u16_le(out + 22, 0u);
    write_u32_le(out + 24, 0u);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_var_store_hdr_decode(const uint8_t *in, uint32_t in_len) {
    if (!in) {
        return EFI_ERR_NULL;
    }
    if (in_len < EFI_VAR_STORE_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    mem_copy(g_last_store_hdr.signature, in, EFI_GUID_SIZE);
    g_last_store_hdr.size      = read_u32_le(in + 16);
    g_last_store_hdr.format    = in[20];
    g_last_store_hdr.state     = in[21];
    g_last_store_hdr.reserved  = read_u16_le(in + 22);
    g_last_store_hdr.reserved1 = read_u32_le(in + 24);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_var_store_hdr_validate(const uint8_t *in, uint32_t in_len) {
    int32_t rc = efi_var_store_hdr_decode(in, in_len);
    if (rc != EFI_OK) {
        return rc;
    }
    if (!mem_equal(g_last_store_hdr.signature, g_guid_auth_variable, EFI_GUID_SIZE)) {
        return EFI_ERR_SIGNATURE;
    }
    if (g_last_store_hdr.size < EFI_VAR_STORE_HDR_SIZE || g_last_store_hdr.size > in_len) {
        return EFI_ERR_SIZE;
    }
    if (g_last_store_hdr.format != EFI_VAR_STORE_FORMATTED) {
        return EFI_ERR_FORMAT;
    }
    if (g_last_store_hdr.state != EFI_VAR_STORE_HEALTHY) {
        return EFI_ERR_STATE;
    }
    return EFI_OK;
}

WASM_EXPORT uint32_t efi_var_store_hdr_last_size(void)      { return g_last_store_hdr.size; }
WASM_EXPORT uint32_t efi_var_store_hdr_last_format(void)    { return (uint32_t)g_last_store_hdr.format; }
WASM_EXPORT uint32_t efi_var_store_hdr_last_state(void)     { return (uint32_t)g_last_store_hdr.state; }
WASM_EXPORT uint32_t efi_var_store_hdr_last_reserved(void)  { return (uint32_t)g_last_store_hdr.reserved; }
WASM_EXPORT uint32_t efi_var_store_hdr_last_reserved1(void) { return g_last_store_hdr.reserved1; }
WASM_EXPORT uint32_t efi_var_store_hdr_last_sig_ptr(void)   { return (uint32_t)(uintptr_t)g_last_store_hdr.signature; }

/* ---- AUTHENTICATED_VARIABLE_HEADER (60 bytes) API ---- */

WASM_EXPORT int32_t efi_var_validate_attributes(uint32_t attrs, uint32_t allow_deprecated_auth) {
    uint32_t has_nv   = (attrs & EFI_VAR_ATTR_NON_VOLATILE) != 0u;
    uint32_t has_bs   = (attrs & EFI_VAR_ATTR_BOOTSERVICE_ACCESS) != 0u;
    uint32_t has_rt   = (attrs & EFI_VAR_ATTR_RUNTIME_ACCESS) != 0u;
    uint32_t has_hr   = (attrs & EFI_VAR_ATTR_HW_ERROR_RECORD) != 0u;
    uint32_t has_auth = (attrs & EFI_VAR_ATTR_AUTH_WRITE) != 0u;
    uint32_t has_tba  = (attrs & EFI_VAR_ATTR_TIME_BASED_AUTH) != 0u;

    if ((attrs & ~EFI_VAR_ATTR_KNOWN_MASK) != 0u) {
        return EFI_ERR_ATTRIBUTES;
    }
    if (attrs == 0u) {
        return EFI_ERR_ATTRIBUTES;
    }
    if (has_rt && !has_bs) {
        return EFI_ERR_ATTRIBUTES;
    }
    if (has_hr && (!has_nv || !has_bs)) {
        return EFI_ERR_ATTRIBUTES;
    }
    if (has_auth && has_tba) {
        return EFI_ERR_ATTRIBUTES;
    }
    if (has_auth && !allow_deprecated_auth) {
        return EFI_ERR_ATTRIBUTES;
    }
    return EFI_OK;
}

INTERNAL uint32_t classify_var_state(uint8_t state) {
    if (state == EFI_VAR_ADDED || state == (uint8_t)(EFI_VAR_ADDED & EFI_VAR_IN_DELETED_TRANS)) {
        return EFI_VAR_STATE_ACTIVE;
    }
    if (state == EFI_VAR_HEADER_VALID_ONLY) {
        return EFI_VAR_STATE_HEADER_ONLY;
    }
    if (state == EFI_VAR_DELETED ||
        state == (uint8_t)(EFI_VAR_ADDED & EFI_VAR_DELETED) ||
        state == (uint8_t)(EFI_VAR_ADDED & EFI_VAR_DELETED & EFI_VAR_IN_DELETED_TRANS)) {
        return EFI_VAR_STATE_DELETED;
    }
    return EFI_VAR_STATE_INVALID;
}

WASM_EXPORT int32_t efi_auth_var_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t  state,
    uint32_t attributes,
    uint32_t monotonic_lo,
    uint32_t monotonic_hi,
    const uint8_t *timestamp_16,
    uint32_t pubkey_index,
    uint32_t name_size,
    uint32_t data_size,
    const uint8_t *vendor_guid_16
) {
    if (!out || !vendor_guid_16) {
        return EFI_ERR_NULL;
    }
    if (out_len < EFI_AUTH_VAR_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    if (efi_var_validate_attributes(attributes, 1u) != EFI_OK) {
        return EFI_ERR_ATTRIBUTES;
    }
    if (name_size < 2u || (name_size & 1u) != 0u) {
        return EFI_ERR_NAME_SIZE;
    }

    write_u16_le(out + 0, EFI_VAR_START_ID);
    out[2] = state;
    out[3] = 0u;
    write_u32_le(out + 4, attributes);
    write_u32_le(out + 8, monotonic_lo);
    write_u32_le(out + 12, monotonic_hi);
    if (timestamp_16) {
        mem_copy(out + 16, timestamp_16, EFI_TIME_SIZE);
    } else {
        mem_zero(out + 16, EFI_TIME_SIZE);
    }
    write_u32_le(out + 32, pubkey_index);
    write_u32_le(out + 36, name_size);
    write_u32_le(out + 40, data_size);
    mem_copy(out + 44, vendor_guid_16, EFI_GUID_SIZE);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_auth_var_hdr_decode(const uint8_t *in, uint32_t in_len) {
    if (!in) {
        return EFI_ERR_NULL;
    }
    if (in_len < EFI_AUTH_VAR_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    g_last_var_hdr.start_id     = read_u16_le(in + 0);
    g_last_var_hdr.state        = in[2];
    g_last_var_hdr.reserved     = in[3];
    g_last_var_hdr.attributes   = read_u32_le(in + 4);
    g_last_var_hdr.monotonic_lo = read_u32_le(in + 8);
    g_last_var_hdr.monotonic_hi = read_u32_le(in + 12);
    decode_time_into(in + 16, &g_last_var_hdr.timestamp);
    g_last_var_hdr.pubkey_index = read_u32_le(in + 32);
    g_last_var_hdr.name_size    = read_u32_le(in + 36);
    g_last_var_hdr.data_size    = read_u32_le(in + 40);
    mem_copy(g_last_var_hdr.vendor_guid, in + 44, EFI_GUID_SIZE);
    return EFI_OK;
}

WASM_EXPORT uint32_t efi_auth_var_hdr_last_start_id(void)     { return (uint32_t)g_last_var_hdr.start_id; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_state(void)        { return (uint32_t)g_last_var_hdr.state; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_state_class(void)  { return classify_var_state(g_last_var_hdr.state); }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_attributes(void)   { return g_last_var_hdr.attributes; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_monotonic_lo(void) { return g_last_var_hdr.monotonic_lo; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_monotonic_hi(void) { return g_last_var_hdr.monotonic_hi; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_pubkey_index(void) { return g_last_var_hdr.pubkey_index; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_name_size(void)    { return g_last_var_hdr.name_size; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_data_size(void)    { return g_last_var_hdr.data_size; }
WASM_EXPORT uint32_t efi_auth_var_hdr_last_vendor_guid_ptr(void) {
    return (uint32_t)(uintptr_t)g_last_var_hdr.vendor_guid;
}

/* ---- Variable Store Walker (4-byte aligned) ---- */

WASM_EXPORT int32_t efi_var_walk_next(
    const uint8_t *store,
    uint32_t store_len,
    uint32_t offset
) {
    uint32_t store_end;
    uint16_t start_id;
    uint8_t  raw_state;
    uint32_t attrs;
    uint32_t name_size;
    uint32_t data_size;
    uint32_t name_offset;
    uint32_t data_offset;
    uint32_t raw_end;
    uint32_t next_offset;

    if (!store) {
        return EFI_ERR_NULL;
    }
    if (store_len < EFI_VAR_STORE_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    if ((offset & 3u) != 0u) {
        return EFI_ERR_ALIGNMENT;
    }
    if (offset < EFI_VAR_STORE_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }

    store_end = read_u32_le(store + 16);
    if (store_end < EFI_VAR_STORE_HDR_SIZE || store_end > store_len) {
        store_end = store_len;
    }

    if (offset >= store_end) {
        return EFI_ERR_END;
    }
    if (store_end - offset < 2u) {
        return EFI_ERR_END;
    }

    start_id = read_u16_le(store + offset);
    if (start_id == EFI_VAR_ERASED_ID) {
        return EFI_ERR_END;
    }
    if (start_id != EFI_VAR_START_ID) {
        return EFI_ERR_START_ID;
    }
    if (store_end - offset < EFI_AUTH_VAR_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }

    raw_state = store[offset + 2u];
    attrs     = read_u32_le(store + offset + 4u);
    name_size = read_u32_le(store + offset + 36u);
    data_size = read_u32_le(store + offset + 40u);

    if (name_size < 2u || (name_size & 1u) != 0u) {
        return EFI_ERR_NAME_SIZE;
    }
    name_offset = offset + EFI_AUTH_VAR_HDR_SIZE;
    if (name_size > store_end - name_offset) {
        return EFI_ERR_OVERFLOW;
    }
    data_offset = name_offset + name_size;
    if (data_size > store_end - data_offset) {
        return EFI_ERR_OVERFLOW;
    }
    raw_end = data_offset + data_size;
    if (align4_u32(raw_end, &next_offset) != 0u || next_offset > store_end) {
        next_offset = raw_end;
    }

    g_last_walk_entry.header_offset = offset;
    g_last_walk_entry.next_offset   = next_offset;
    g_last_walk_entry.name_offset   = name_offset;
    g_last_walk_entry.name_size     = name_size;
    g_last_walk_entry.data_offset   = data_offset;
    g_last_walk_entry.data_size     = data_size;
    g_last_walk_entry.raw_state     = raw_state;
    g_last_walk_entry.state_class   = classify_var_state(raw_state);
    g_last_walk_entry.attributes    = attrs;
    g_last_walk_entry.monotonic_lo  = read_u32_le(store + offset + 8u);
    g_last_walk_entry.monotonic_hi  = read_u32_le(store + offset + 12u);
    g_last_walk_entry.pubkey_index  = read_u32_le(store + offset + 32u);
    decode_time_into(store + offset + 16u, &g_last_walk_entry.timestamp);
    mem_copy(g_last_walk_entry.vendor_guid, store + offset + 44u, EFI_GUID_SIZE);

    return EFI_OK;
}

WASM_EXPORT int32_t efi_var_store_count(const uint8_t *store, uint32_t store_len, uint32_t active_only) {
    int32_t rc;
    uint32_t offset = EFI_VAR_STORE_HDR_SIZE;
    int32_t count = 0;

    rc = efi_var_store_hdr_validate(store, store_len);
    if (rc != EFI_OK) {
        return rc;
    }

    while (1) {
        rc = efi_var_walk_next(store, store_len, offset);
        if (rc == EFI_ERR_END) {
            break;
        }
        if (rc != EFI_OK) {
            return rc;
        }
        if (!active_only || g_last_walk_entry.state_class == EFI_VAR_STATE_ACTIVE) {
            count++;
        }
        if (g_last_walk_entry.next_offset <= offset) {
            return EFI_ERR_OVERFLOW;
        }
        offset = g_last_walk_entry.next_offset;
    }

    return count;
}

WASM_EXPORT uint32_t efi_var_walk_last_header_offset(void) { return g_last_walk_entry.header_offset; }
WASM_EXPORT uint32_t efi_var_walk_last_next_offset(void)   { return g_last_walk_entry.next_offset; }
WASM_EXPORT uint32_t efi_var_walk_last_name_offset(void)   { return g_last_walk_entry.name_offset; }
WASM_EXPORT uint32_t efi_var_walk_last_name_size(void)     { return g_last_walk_entry.name_size; }
WASM_EXPORT uint32_t efi_var_walk_last_data_offset(void)   { return g_last_walk_entry.data_offset; }
WASM_EXPORT uint32_t efi_var_walk_last_data_size(void)     { return g_last_walk_entry.data_size; }
WASM_EXPORT uint32_t efi_var_walk_last_state_class(void)   { return g_last_walk_entry.state_class; }
WASM_EXPORT uint32_t efi_var_walk_last_raw_state(void)     { return (uint32_t)g_last_walk_entry.raw_state; }
WASM_EXPORT uint32_t efi_var_walk_last_attributes(void)    { return g_last_walk_entry.attributes; }
WASM_EXPORT uint32_t efi_var_walk_last_vendor_guid_ptr(void) {
    return (uint32_t)(uintptr_t)g_last_walk_entry.vendor_guid;
}

/* ---- EFI_SIGNATURE_LIST (28 bytes) & EFI_SIGNATURE_DATA API ---- */

WASM_EXPORT int32_t efi_sig_list_encode_hdr(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *sig_type_guid_16,
    uint32_t list_size,
    uint32_t sig_header_size,
    uint32_t sig_size
) {
    uint32_t payload;
    if (!out || !sig_type_guid_16) {
        return EFI_ERR_NULL;
    }
    if (out_len < EFI_SIG_LIST_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    if (list_size < EFI_SIG_LIST_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }
    if (sig_header_size > list_size - EFI_SIG_LIST_HDR_SIZE) {
        return EFI_ERR_SIG_HDR_SIZE;
    }
    payload = list_size - EFI_SIG_LIST_HDR_SIZE - sig_header_size;
    if (sig_size < EFI_SIG_OWNER_SIZE) {
        return EFI_ERR_SIG_SIZE;
    }
    if ((payload % sig_size) != 0u) {
        return EFI_ERR_SIG_SIZE;
    }
    if (mem_equal(sig_type_guid_16, g_guid_cert_sha256, EFI_GUID_SIZE) &&
        sig_size != EFI_SIG_SHA256_ENTRY_SIZE) {
        return EFI_ERR_SIG_SIZE;
    }
    if (mem_equal(sig_type_guid_16, g_guid_cert_x509, EFI_GUID_SIZE) &&
        sig_size <= EFI_SIG_OWNER_SIZE) {
        return EFI_ERR_SIG_SIZE;
    }

    mem_copy(out, sig_type_guid_16, EFI_GUID_SIZE);
    write_u32_le(out + 16, list_size);
    write_u32_le(out + 20, sig_header_size);
    write_u32_le(out + 24, sig_size);
    return EFI_OK;
}

WASM_EXPORT int32_t efi_sig_list_decode(const uint8_t *buf, uint32_t buf_len, uint32_t offset) {
    uint32_t avail;
    uint32_t list_size;
    uint32_t hdr_size;
    uint32_t sig_size;
    uint32_t payload;
    uint32_t data_off;

    if (!buf) {
        return EFI_ERR_NULL;
    }
    if (offset >= buf_len) {
        return EFI_ERR_END;
    }
    avail = buf_len - offset;
    if (avail < EFI_SIG_LIST_HDR_SIZE) {
        return EFI_ERR_SIZE;
    }

    list_size = read_u32_le(buf + offset + 16u);
    hdr_size  = read_u32_le(buf + offset + 20u);
    sig_size  = read_u32_le(buf + offset + 24u);

    if (list_size < EFI_SIG_LIST_HDR_SIZE || list_size > avail) {
        return EFI_ERR_SIZE;
    }
    if (hdr_size > list_size - EFI_SIG_LIST_HDR_SIZE) {
        return EFI_ERR_SIG_HDR_SIZE;
    }
    payload = list_size - EFI_SIG_LIST_HDR_SIZE - hdr_size;
    if (sig_size < EFI_SIG_OWNER_SIZE) {
        return EFI_ERR_SIG_SIZE;
    }
    if ((payload % sig_size) != 0u) {
        return EFI_ERR_SIG_SIZE;
    }
    if (mem_equal(buf + offset, g_guid_cert_sha256, EFI_GUID_SIZE) &&
        sig_size != EFI_SIG_SHA256_ENTRY_SIZE) {
        return EFI_ERR_SIG_SIZE;
    }
    if (mem_equal(buf + offset, g_guid_cert_x509, EFI_GUID_SIZE) &&
        sig_size <= EFI_SIG_OWNER_SIZE) {
        return EFI_ERR_SIG_SIZE;
    }

    data_off = offset + EFI_SIG_LIST_HDR_SIZE + hdr_size;
    mem_copy(g_last_sig_list.sig_type, buf + offset, EFI_GUID_SIZE);
    g_last_sig_list.list_size     = list_size;
    g_last_sig_list.header_size   = hdr_size;
    g_last_sig_list.sig_size      = sig_size;
    g_last_sig_list.header_offset = offset + EFI_SIG_LIST_HDR_SIZE;
    g_last_sig_list.data_offset   = data_off;
    g_last_sig_list.entry_count   = payload / sig_size;
    return EFI_OK;
}

WASM_EXPORT int32_t efi_sig_list_get_entry(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t list_offset,
    uint32_t entry_index
) {
    int32_t rc = efi_sig_list_decode(buf, buf_len, list_offset);
    uint32_t entry_off;
    uint32_t payload_off;
    uint32_t payload_size;

    if (rc != EFI_OK) {
        return rc;
    }
    if (entry_index >= g_last_sig_list.entry_count) {
        return EFI_ERR_INDEX;
    }

    entry_off    = g_last_sig_list.data_offset + entry_index * g_last_sig_list.sig_size;
    payload_off  = entry_off + EFI_SIG_OWNER_SIZE;
    payload_size = g_last_sig_list.sig_size - EFI_SIG_OWNER_SIZE;

    /* For X.509 DER certificates, verify leading ASN.1 SEQUENCE tag (0x30). */
    if (mem_equal(g_last_sig_list.sig_type, g_guid_cert_x509, EFI_GUID_SIZE)) {
        if (payload_size < 2u || buf[payload_off] != 0x30u) {
            return EFI_ERR_DER;
        }
    }

    mem_copy(g_last_sig_entry.owner_guid, buf + entry_off, EFI_GUID_SIZE);
    g_last_sig_entry.entry_offset   = entry_off;
    g_last_sig_entry.payload_offset = payload_off;
    g_last_sig_entry.payload_size   = payload_size;
    return EFI_OK;
}

WASM_EXPORT int32_t efi_sig_db_count_lists(const uint8_t *buf, uint32_t buf_len) {
    uint32_t offset = 0u;
    int32_t count = 0;
    if (!buf) {
        return EFI_ERR_NULL;
    }
    while (offset < buf_len) {
        int32_t rc = efi_sig_list_decode(buf, buf_len, offset);
        if (rc != EFI_OK) {
            return rc;
        }
        count++;
        offset += g_last_sig_list.list_size;
    }
    return count;
}

WASM_EXPORT uint32_t efi_sig_list_last_size(void)          { return g_last_sig_list.list_size; }
WASM_EXPORT uint32_t efi_sig_list_last_header_size(void)   { return g_last_sig_list.header_size; }
WASM_EXPORT uint32_t efi_sig_list_last_sig_size(void)      { return g_last_sig_list.sig_size; }
WASM_EXPORT uint32_t efi_sig_list_last_data_offset(void)   { return g_last_sig_list.data_offset; }
WASM_EXPORT uint32_t efi_sig_list_last_entry_count(void)   { return g_last_sig_list.entry_count; }
WASM_EXPORT uint32_t efi_sig_list_last_type_guid_ptr(void) {
    return (uint32_t)(uintptr_t)g_last_sig_list.sig_type;
}
WASM_EXPORT uint32_t efi_sig_list_last_type_id(void) {
    return efi_guid_identify(g_last_sig_list.sig_type, EFI_GUID_SIZE);
}

WASM_EXPORT uint32_t efi_sig_entry_last_owner_guid_ptr(void) {
    return (uint32_t)(uintptr_t)g_last_sig_entry.owner_guid;
}
WASM_EXPORT uint32_t efi_sig_entry_last_entry_offset(void)   { return g_last_sig_entry.entry_offset; }
WASM_EXPORT uint32_t efi_sig_entry_last_payload_offset(void) { return g_last_sig_entry.payload_offset; }
WASM_EXPORT uint32_t efi_sig_entry_last_payload_size(void)   { return g_last_sig_entry.payload_size; }
