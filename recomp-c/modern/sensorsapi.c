/*
 * Modern Windows sensorsapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Sensor API SDK contracts:
 *       sensorsapi.h (SensorState, SensorConnectionType,
 *                     LOCATION_DESIRED_ACCURACY, ISensorManager, ISensor,
 *                     ISensorDataReport semantics)
 *       sensors.h    (SENSOR_CATEGORY_*, SENSOR_TYPE_*,
 *                     SENSOR_PROPERTY_*, SENSOR_DATA_TYPE_* GUID and
 *                     PROPERTYKEY definitions)
 *       winerror.h   (S_OK, S_FALSE, E_POINTER, E_INVALIDARG, E_OUTOFMEMORY,
 *                     E_FAIL, E_ACCESSDENIED, E_NOTIMPL, E_HANDLE,
 *                     HRESULT_FROM_WIN32 codes)
 *   - SI / NIST physical constants:
 *       pi = 3.14159265358979323846
 *       Standard gravity g0 = 9.80665 m/s^2 (CGPM 1901)
 *       Standard atmosphere 1 atm = 101325.0 Pa (ISO 2533)
 *       Absolute zero 0 C = 273.15 K (ITS-90)
 *       International nautical mile 1 knot = 1852.0 / 3600.0 m/s
 *
 * Zero imports, static pools, honest empty/unavailable state when no physical
 * sensor is present, no fake default sensors or stubs, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / COM types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t BOOL;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint64_t ULONGLONG;

#define SENSOR_TRUE  1u
#define SENSOR_FALSE 0u

/* ---- HRESULT / Win32 error codes (winerror.h) ---- */

#define S_OK                         ((HRESULT)0x00000000)
#define S_FALSE                      ((HRESULT)0x00000001)
#define E_NOTIMPL                    ((HRESULT)0x80004001u)
#define E_POINTER                    ((HRESULT)0x80004003u)
#define E_FAIL                       ((HRESULT)0x80004005u)
#define E_ACCESSDENIED               ((HRESULT)0x80070005u)
#define E_HANDLE                     ((HRESULT)0x80070006u)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000Eu)
#define E_NOT_READY                  ((HRESULT)0x80070015u) /* ERROR_NOT_READY */
#define E_INVALIDARG                 ((HRESULT)0x80070057u)
#define E_INSUFFICIENT_BUFFER        ((HRESULT)0x8007007Au) /* ERROR_INSUFFICIENT_BUFFER */
#define E_NO_MORE_ITEMS              ((HRESULT)0x80070103u) /* ERROR_NO_MORE_ITEMS */
#define E_ELEMENT_NOT_FOUND          ((HRESULT)0x80070490u) /* ERROR_NOT_FOUND */
#define E_INVALID_STATE              ((HRESULT)0x8007139Fu) /* ERROR_INVALID_STATE */

/* ---- SensorState (sensorsapi.h) ---- */

#define SENSOR_STATE_MIN           0u
#define SENSOR_STATE_READY         0u
#define SENSOR_STATE_NOT_AVAILABLE 1u
#define SENSOR_STATE_NO_DATA       2u
#define SENSOR_STATE_INITIALIZING  3u
#define SENSOR_STATE_ACCESS_DENIED 4u
#define SENSOR_STATE_ERROR         5u
#define SENSOR_STATE_MAX           5u

/* ---- SensorConnectionType (sensorsapi.h) ---- */

#define SENSOR_CONNECTION_TYPE_PC_INTEGRATED 0u
#define SENSOR_CONNECTION_TYPE_PC_ATTACHED   1u
#define SENSOR_CONNECTION_TYPE_PC_EXTERNAL   2u

/* ---- LOCATION_DESIRED_ACCURACY (sensorsapi.h) ---- */

#define LOCATION_DESIRED_ACCURACY_DEFAULT 0u
#define LOCATION_DESIRED_ACCURACY_HIGH    1u

/* ---- GUID entry kind flags ---- */

#define SENSOR_GUID_KIND_CATEGORY 1u
#define SENSOR_GUID_KIND_TYPE     2u

/* ---- Data field value types ---- */

#define SENSOR_FIELD_TYPE_NONE   0u
#define SENSOR_FIELD_TYPE_DOUBLE 1u
#define SENSOR_FIELD_TYPE_INT32  2u
#define SENSOR_FIELD_TYPE_BOOL   3u

/* ---- Pool limits ---- */

#define SENSOR_MAX_MANAGERS          8u
#define SENSOR_MAX_SENSORS           16u
#define SENSOR_MAX_REPORTS           32u
#define SENSOR_MAX_FIELDS_PER_REPORT 12u
#define SENSOR_MAX_PROPS_PER_SENSOR  8u
#define SENSOR_MAX_NAME_LEN          64u
#define SENSOR_GUID_STR_LEN          39u /* "{...}" + NUL */

/* ---- Handle bases ---- */

#define SENSOR_MGR_HANDLE_BASE    0x534D0000u
#define SENSOR_HANDLE_BASE        0x534E0000u
#define SENSOR_REPORT_HANDLE_BASE 0x53520000u

/* ---- Physical / SI conversion constants ---- */

#define SENSOR_PI             3.14159265358979323846
#define SENSOR_STD_GRAVITY    9.80665
#define SENSOR_STD_ATM_PA     101325.0
#define SENSOR_HPA_PA         100.0
#define SENSOR_BAR_PA         100000.0
#define SENSOR_KELVIN_OFFSET  273.15
#define SENSOR_KNOT_TO_MS     (1852.0 / 3600.0)
#define SENSOR_MG_TO_UT       0.1

/* ---- ABI structures ---- */

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} SENSOR_GUID;

typedef struct {
    SENSOR_GUID fmtid;
    DWORD       pid;
} SENSOR_PROPERTYKEY;

typedef struct {
    SENSOR_GUID id;
    SENSOR_GUID category;
    DWORD       kind;
    const char *name;
} SENSOR_GUID_ENTRY;

typedef struct {
    SENSOR_PROPERTYKEY key;
    DWORD              field_type;
    const char        *name;
} SENSOR_PKEY_ENTRY;

typedef struct {
    SENSOR_PROPERTYKEY key;
    DWORD              value_type;
    double             d_val;
    int32_t            i_val;
    BYTE               b_val;
    BYTE               reserved[3];
} SENSOR_FIELD_SLOT;

typedef struct {
    BYTE              in_use;
    BYTE              reserved[3];
    DWORD             handle;
    DWORD             ref_count;
    ULONGLONG         timestamp_100ns;
    DWORD             field_count;
    SENSOR_FIELD_SLOT fields[SENSOR_MAX_FIELDS_PER_REPORT];
} SENSOR_REPORT_SLOT;

typedef struct {
    BYTE               in_use;
    BYTE               reserved[3];
    DWORD              handle;
    SENSOR_GUID        id;
    SENSOR_GUID        category;
    SENSOR_GUID        type;
    DWORD              state;
    DWORD              connection_type;
    DWORD              report_interval_ms;
    DWORD              min_report_interval_ms;
    DWORD              accuracy;
    DWORD              last_report_handle;
    BYTE               friendly_name[SENSOR_MAX_NAME_LEN];
    BYTE               manufacturer[SENSOR_MAX_NAME_LEN];
    BYTE               model[SENSOR_MAX_NAME_LEN];
    DWORD              prop_count;
    SENSOR_FIELD_SLOT  props[SENSOR_MAX_PROPS_PER_SENSOR];
} SENSOR_SLOT;

typedef struct {
    BYTE  in_use;
    BYTE  reserved[3];
    DWORD handle;
    DWORD desired_accuracy;
    BYTE  permissions_granted;
    BYTE  pad[3];
} SENSOR_MANAGER_SLOT;

/* ---- Static state (honest empty pools, zero default physical sensors) ---- */

static SENSOR_MANAGER_SLOT g_managers[SENSOR_MAX_MANAGERS];
static SENSOR_SLOT         g_sensors[SENSOR_MAX_SENSORS];
static SENSOR_REPORT_SLOT  g_reports[SENSOR_MAX_REPORTS];
static DWORD               g_mgr_seq = 1u;
static DWORD               g_sensor_seq = 1u;
static DWORD               g_report_seq = 1u;

/* ---- Freestanding internal helpers ---- */

INTERNAL void s_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = val;
    }
}

INTERNAL void s_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL size_t s_cstr_len(const char *s) {
    size_t n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL BYTE s_ascii_upper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32u);
    }
    return c;
}

INTERNAL BOOL s_cstr_eq_ci(const char *a, const char *b) {
    size_t i = 0u;
    if (a == NULL || b == NULL) {
        return SENSOR_FALSE;
    }
    for (;;) {
        BYTE ca = s_ascii_upper((BYTE)a[i]);
        BYTE cb = s_ascii_upper((BYTE)b[i]);
        if (ca != cb) {
            return SENSOR_FALSE;
        }
        if (ca == 0u) {
            return SENSOR_TRUE;
        }
        i++;
    }
}

INTERNAL BOOL s_cstr_copy_to_buf(BYTE *dst, DWORD dst_cap, const char *src, DWORD *out_len) {
    size_t len = s_cstr_len(src);
    if (out_len != NULL) {
        *out_len = (DWORD)(len + 1u);
    }
    if (dst == NULL || dst_cap == 0u) {
        return SENSOR_FALSE;
    }
    if (dst_cap <= (DWORD)len) {
        s_memcpy(dst, src, (size_t)(dst_cap - 1u));
        dst[dst_cap - 1u] = 0u;
        return SENSOR_FALSE;
    }
    if (len > 0u) {
        s_memcpy(dst, src, len);
    }
    dst[len] = 0u;
    return SENSOR_TRUE;
}

INTERNAL BOOL s_guid_eq(const SENSOR_GUID *a, const SENSOR_GUID *b) {
    size_t i;
    if (a == NULL || b == NULL) {
        return SENSOR_FALSE;
    }
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) {
        return SENSOR_FALSE;
    }
    for (i = 0u; i < 8u; i++) {
        if (a->Data4[i] != b->Data4[i]) {
            return SENSOR_FALSE;
        }
    }
    return SENSOR_TRUE;
}

INTERNAL BOOL s_pkey_eq(const SENSOR_PROPERTYKEY *a, const SENSOR_PROPERTYKEY *b) {
    if (a == NULL || b == NULL) {
        return SENSOR_FALSE;
    }
    return (a->pid == b->pid && s_guid_eq(&a->fmtid, &b->fmtid))
        ? SENSOR_TRUE
        : SENSOR_FALSE;
}

INTERNAL BYTE s_hex_digit(BYTE nibble) {
    static const BYTE k_hex[16] = {
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'
    };
    return k_hex[nibble & 0x0Fu];
}

INTERNAL int32_t s_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (int32_t)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (int32_t)(c - (BYTE)'a' + 10u);
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (int32_t)(c - (BYTE)'A' + 10u);
    }
    return -1;
}

INTERNAL void s_write_hex_byte(BYTE *dst, BYTE val) {
    dst[0] = s_hex_digit((BYTE)(val >> 4));
    dst[1] = s_hex_digit((BYTE)(val & 0x0Fu));
}

INTERNAL BOOL s_parse_hex_u32(const BYTE *src, DWORD digits, DWORD *out) {
    DWORD val = 0u;
    DWORD i;
    for (i = 0u; i < digits; i++) {
        int32_t d = s_hex_val(src[i]);
        if (d < 0) {
            return SENSOR_FALSE;
        }
        val = (val << 4) | (DWORD)d;
    }
    *out = val;
    return SENSOR_TRUE;
}

INTERNAL BOOL s_is_nan(double x) {
    return (x != x) ? SENSOR_TRUE : SENSOR_FALSE;
}

INTERNAL BOOL s_is_inf(double x) {
    union {
        double   d;
        uint64_t u;
    } v;
    v.d = x;
    return (((v.u & 0x7FFFFFFFFFFFFFFFULL) == 0x7FF0000000000000ULL))
        ? SENSOR_TRUE
        : SENSOR_FALSE;
}

/* ---- Verified Windows Sensor API GUID registry (sensors.h) ---- */

#define G_ZERO { 0x00000000u, 0x0000u, 0x0000u, { 0, 0, 0, 0, 0, 0, 0, 0 } }

#define G_CAT_ALL           { 0xC317C286u, 0xC468u, 0x4288u, { 0x99u, 0x75u, 0xD4u, 0xC4u, 0x58u, 0x7Cu, 0x44u, 0x2Cu } }
#define G_CAT_MOTION        { 0xCD09DAF1u, 0x3B2Eu, 0x4C3Du, { 0xB5u, 0x98u, 0xB5u, 0xE5u, 0xFFu, 0x93u, 0xFDu, 0x46u } }
#define G_CAT_ORIENTATION   { 0x9E6C04B6u, 0x96FEu, 0x4954u, { 0xB7u, 0x26u, 0x68u, 0x68u, 0x2Au, 0x47u, 0x3Fu, 0x69u } }
#define G_CAT_ENVIRONMENTAL { 0x323439AAu, 0x7F66u, 0x492Bu, { 0xBAu, 0x0Cu, 0x73u, 0xE9u, 0xAAu, 0x0Au, 0x65u, 0xD5u } }
#define G_CAT_LIGHT         { 0x17A665C0u, 0x9063u, 0x4216u, { 0xB2u, 0x02u, 0x5Cu, 0x7Au, 0x25u, 0x5Eu, 0x18u, 0xCEu } }
#define G_CAT_LOCATION      { 0xBFA794E4u, 0xF964u, 0x4FDBu, { 0x90u, 0xF6u, 0x51u, 0x05u, 0x6Bu, 0xFEu, 0x4Bu, 0x44u } }
#define G_CAT_BIOMETRIC     { 0xCA19690Fu, 0xA2C7u, 0x477Du, { 0xA9u, 0x9Eu, 0x99u, 0xECu, 0x6Eu, 0x2Bu, 0x56u, 0x48u } }
#define G_CAT_ELECTRICAL    { 0xFB73FCD8u, 0xFC4Au, 0x483Cu, { 0xACu, 0x58u, 0x27u, 0xB6u, 0x91u, 0xC6u, 0xBEu, 0xFFu } }
#define G_CAT_MECHANICAL    { 0x8D131D68u, 0x8EF7u, 0x4656u, { 0x80u, 0xB5u, 0xCCu, 0xCBu, 0xD9u, 0x37u, 0x91u, 0xC5u } }
#define G_CAT_SCANNER       { 0xB000E77Eu, 0xF5B5u, 0x420Fu, { 0x81u, 0x5Du, 0x02u, 0x70u, 0xA7u, 0x26u, 0xF2u, 0x70u } }
#define G_CAT_OTHER         { 0x2C90E7A9u, 0xF4C9u, 0x4FA2u, { 0xAFu, 0x37u, 0x56u, 0xD4u, 0x71u, 0xFEu, 0x5Au, 0x3Du } }
#define G_CAT_UNSUPPORTED   { 0x2BEAE7FAu, 0x19B0u, 0x48C5u, { 0xA1u, 0xF6u, 0xB5u, 0x48u, 0x0Du, 0xC2u, 0x06u, 0xB0u } }

static const SENSOR_GUID_ENTRY k_guid_registry[] = {
    /* Categories */
    { G_CAT_ALL,           G_CAT_ALL,           SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_ALL" },
    { G_CAT_MOTION,        G_CAT_MOTION,        SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_MOTION" },
    { G_CAT_ORIENTATION,   G_CAT_ORIENTATION,   SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_ORIENTATION" },
    { G_CAT_ENVIRONMENTAL, G_CAT_ENVIRONMENTAL, SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_ENVIRONMENTAL" },
    { G_CAT_LIGHT,         G_CAT_LIGHT,         SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_LIGHT" },
    { G_CAT_LOCATION,      G_CAT_LOCATION,      SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_LOCATION" },
    { G_CAT_BIOMETRIC,     G_CAT_BIOMETRIC,     SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_BIOMETRIC" },
    { G_CAT_ELECTRICAL,    G_CAT_ELECTRICAL,    SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_ELECTRICAL" },
    { G_CAT_MECHANICAL,    G_CAT_MECHANICAL,    SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_MECHANICAL" },
    { G_CAT_SCANNER,       G_CAT_SCANNER,       SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_SCANNER" },
    { G_CAT_OTHER,         G_CAT_OTHER,         SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_OTHER" },
    { G_CAT_UNSUPPORTED,   G_CAT_UNSUPPORTED,   SENSOR_GUID_KIND_CATEGORY, "SENSOR_CATEGORY_UNSUPPORTED" },

    /* Sensor types */
    { { 0xC2FB0F5Fu, 0xE2D2u, 0x4C78u, { 0xBCu, 0xD0u, 0x35u, 0x2Au, 0x95u, 0x82u, 0x81u, 0x9Du } }, G_CAT_MOTION,        SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_ACCELEROMETER_3D" },
    { { 0x09485F5Au, 0x759Eu, 0x42C2u, { 0xBDu, 0x4Bu, 0xA3u, 0x49u, 0xB7u, 0x5Cu, 0x86u, 0x43u } }, G_CAT_MOTION,        SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_GYROMETER_3D" },
    { { 0x76B5CE0Du, 0x17DDu, 0x414Du, { 0x93u, 0xA1u, 0xE1u, 0x27u, 0xF4u, 0x0Bu, 0xDFu, 0x6Eu } }, G_CAT_ORIENTATION,   SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_COMPASS_3D" },
    { { 0xB84919FBu, 0xEA85u, 0x4976u, { 0x84u, 0x44u, 0x6Fu, 0x6Fu, 0x5Cu, 0x6Du, 0x31u, 0xDBu } }, G_CAT_ORIENTATION,   SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_INCLINOMETER_3D" },
    { { 0x97F115C8u, 0x599Au, 0x4153u, { 0x88u, 0x94u, 0xD2u, 0xD1u, 0x28u, 0x99u, 0x91u, 0x8Au } }, G_CAT_LIGHT,         SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_AMBIENT_LIGHT" },
    { { 0x0E903829u, 0xFF8Au, 0x4A93u, { 0x97u, 0xDFu, 0x3Du, 0xCBu, 0xDEu, 0x40u, 0x22u, 0x88u } }, G_CAT_ENVIRONMENTAL, SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_ENVIRONMENTAL_ATMOSPHERIC_PRESSURE" },
    { { 0x04FD0EC4u, 0xD5DAu, 0x45FAu, { 0x95u, 0xA9u, 0x5Du, 0xB3u, 0x8Eu, 0xE1u, 0x93u, 0x06u } }, G_CAT_ENVIRONMENTAL, SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_ENVIRONMENTAL_TEMPERATURE" },
    { { 0x5C72BF67u, 0xBD7Eu, 0x4257u, { 0x99u, 0x0Bu, 0x98u, 0xA3u, 0xBAu, 0x3Bu, 0x40u, 0x0Au } }, G_CAT_ENVIRONMENTAL, SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_ENVIRONMENTAL_HUMIDITY" },
    { { 0xDD50607Bu, 0xA45Fu, 0x42CDu, { 0x8Eu, 0xFDu, 0xECu, 0x61u, 0x76u, 0x1Cu, 0x42u, 0x26u } }, G_CAT_ENVIRONMENTAL, SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_ENVIRONMENTAL_WIND" },
    { { 0xED4CA589u, 0x327Au, 0x4FF9u, { 0xA5u, 0x60u, 0x91u, 0xDAu, 0x4Bu, 0x48u, 0x27u, 0x5Eu } }, G_CAT_LOCATION,      SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_LOCATION_GPS" },
    { { 0x5220DAE9u, 0x3179u, 0x4430u, { 0x9Fu, 0x90u, 0x06u, 0x26u, 0x6Du, 0x2Au, 0x34u, 0xDEu } }, G_CAT_BIOMETRIC,     SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_HUMAN_PROXIMITY" },
    { { 0xC138C12Bu, 0xAD52u, 0x451Cu, { 0x93u, 0x75u, 0x87u, 0xF5u, 0x18u, 0xFFu, 0x10u, 0xC6u } }, G_CAT_BIOMETRIC,     SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_HUMAN_PRESENCE" },
    { { 0xC5484637u, 0x4FB7u, 0x4953u, { 0x98u, 0xB8u, 0xA5u, 0x6Du, 0x8Au, 0xA1u, 0xFBu, 0x1Eu } }, G_CAT_ELECTRICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_VOLTAGE" },
    { { 0x5ADC9FCEu, 0x15A0u, 0x4BBEu, { 0xA1u, 0xADu, 0x2Du, 0x38u, 0xA9u, 0xAEu, 0x83u, 0x1Cu } }, G_CAT_ELECTRICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_CURRENT" },
    { { 0xCA2FFB1Cu, 0x2317u, 0x49C0u, { 0xA0u, 0xB4u, 0xB6u, 0x3Cu, 0xE6u, 0x34u, 0x61u, 0xA0u } }, G_CAT_ELECTRICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_CAPACITANCE" },
    { { 0x9993D2C8u, 0xC157u, 0x4A52u, { 0xA7u, 0xB5u, 0x19u, 0x5Cu, 0x76u, 0x03u, 0x72u, 0x31u } }, G_CAT_ELECTRICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_RESISTANCE" },
    { { 0xC2AB2B02u, 0x1A1Cu, 0x4778u, { 0xA8u, 0x1Bu, 0x95u, 0x4Au, 0x17u, 0x88u, 0xCCu, 0x75u } }, G_CAT_MECHANICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_FORCE" },
    { { 0x26D31F34u, 0x6352u, 0x41CFu, { 0xB7u, 0x93u, 0xEAu, 0x07u, 0x13u, 0xD5u, 0x3Du, 0x77u } }, G_CAT_MECHANICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_PRESSURE" },
    { { 0xC6D1EC0Eu, 0x6803u, 0x4361u, { 0xADu, 0x3Du, 0x85u, 0xBCu, 0xC5u, 0x8Cu, 0x6Du, 0x29u } }, G_CAT_MECHANICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_STRAIN" },
    { { 0x9C7E371Fu, 0x1041u, 0x460Bu, { 0x8Du, 0x5Cu, 0x71u, 0xE4u, 0xF5u, 0x4Au, 0x32u, 0x7Au } }, G_CAT_MECHANICAL,    SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_BOOLEAN_SWITCH" },
    { { 0x10BA83E3u, 0xEF4Fu, 0x41EDu, { 0x98u, 0x85u, 0xA8u, 0x7Du, 0x64u, 0x35u, 0xA8u, 0xE1u } }, G_CAT_OTHER,         SENSOR_GUID_KIND_TYPE, "SENSOR_TYPE_UNKNOWN" }
};

#define SENSOR_GUID_REGISTRY_COUNT \
    ((DWORD)(sizeof(k_guid_registry) / sizeof(k_guid_registry[0])))

/* ---- Verified PROPERTYKEY registry (sensors.h) ---- */

#define G_PROP_COMMON  { 0x7F8383ECu, 0xD3ECu, 0x495Cu, { 0xA8u, 0xCFu, 0xB8u, 0xBBu, 0xE8u, 0x5Cu, 0x29u, 0x20u } }
#define G_DATA_TS      { 0xDB5E0CF2u, 0xCF1Fu, 0x4C18u, { 0xB4u, 0x6Cu, 0xD8u, 0x60u, 0x11u, 0xD6u, 0x21u, 0x50u } }
#define G_DATA_MOTION  { 0x3F8A69A2u, 0x07C5u, 0x4E48u, { 0xA9u, 0x65u, 0xCDu, 0x79u, 0x7Au, 0xABu, 0x56u, 0xD5u } }
#define G_DATA_ORIENT  { 0x1637D8A2u, 0x4248u, 0x4275u, { 0x86u, 0x5Du, 0x55u, 0x8Du, 0xE8u, 0x4Au, 0xEDu, 0xFDu } }
#define G_DATA_LIGHT   { 0xE4C77CE2u, 0xDCB7u, 0x46E9u, { 0x84u, 0x39u, 0x4Fu, 0xECu, 0x54u, 0x88u, 0x33u, 0xA6u } }
#define G_DATA_ENV     { 0x8B0AA2F1u, 0x2D57u, 0x42EEu, { 0x8Cu, 0xC0u, 0x4Du, 0x27u, 0x62u, 0x2Bu, 0x46u, 0xC4u } }
#define G_DATA_LOC     { 0x055C74D8u, 0xCA6Fu, 0x47D6u, { 0x95u, 0xC6u, 0x1Eu, 0xD3u, 0x63u, 0x7Au, 0x0Fu, 0xF4u } }
#define G_DATA_BIO     { 0x2299288Au, 0x6D9Eu, 0x4B0Bu, { 0xB7u, 0xECu, 0x35u, 0x28u, 0xF8u, 0x9Eu, 0x40u, 0xAFu } }
#define G_DATA_ELEC    { 0xBBB246D1u, 0xE242u, 0x4780u, { 0xA2u, 0xD3u, 0xCDu, 0xEDu, 0x84u, 0xF3u, 0x58u, 0x42u } }
#define G_DATA_MECH    { 0x38564A7Cu, 0xF2F2u, 0x49BBu, { 0x9Bu, 0x2Bu, 0xBAu, 0x60u, 0xF6u, 0x6Au, 0x58u, 0xDFu } }

static const SENSOR_PKEY_ENTRY k_pkey_registry[] = {
    /* Common sensor properties */
    { { G_PROP_COMMON, 2u  }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_TYPE" },
    { { G_PROP_COMMON, 3u  }, SENSOR_FIELD_TYPE_INT32,  "SENSOR_PROPERTY_STATE" },
    { { G_PROP_COMMON, 4u  }, SENSOR_FIELD_TYPE_INT32,  "SENSOR_PROPERTY_MIN_REPORT_INTERVAL" },
    { { G_PROP_COMMON, 5u  }, SENSOR_FIELD_TYPE_INT32,  "SENSOR_PROPERTY_CURRENT_REPORT_INTERVAL" },
    { { G_PROP_COMMON, 6u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_PROPERTY_CHANGE_SENSITIVITY" },
    { { G_PROP_COMMON, 7u  }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_DEVICE_PATH" },
    { { G_PROP_COMMON, 9u  }, SENSOR_FIELD_TYPE_INT32,  "SENSOR_PROPERTY_ACCURACY" },
    { { G_PROP_COMMON, 10u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_PROPERTY_RESOLUTION" },
    { { G_PROP_COMMON, 11u }, SENSOR_FIELD_TYPE_INT32,  "SENSOR_PROPERTY_LOCATION_DESIRED_ACCURACY" },
    { { G_PROP_COMMON, 12u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_PROPERTY_RANGE_MINIMUM" },
    { { G_PROP_COMMON, 13u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_PROPERTY_RANGE_MAXIMUM" },
    { { G_PROP_COMMON, 14u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_UNIQUE_ID" },
    { { G_PROP_COMMON, 15u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_MANUFACTURER" },
    { { G_PROP_COMMON, 16u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_MODEL" },
    { { G_PROP_COMMON, 17u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_SERIAL_NUMBER" },
    { { G_PROP_COMMON, 18u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_FRIENDLY_NAME" },
    { { G_PROP_COMMON, 19u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_DESCRIPTION" },
    { { G_PROP_COMMON, 20u }, SENSOR_FIELD_TYPE_INT32,  "SENSOR_PROPERTY_CONNECTION_TYPE" },
    { { G_PROP_COMMON, 21u }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_PROPERTY_PERSISTENT_UNIQUE_ID" },

    /* Timestamp */
    { { G_DATA_TS,     2u  }, SENSOR_FIELD_TYPE_NONE,   "SENSOR_DATA_TYPE_TIMESTAMP" },

    /* Motion */
    { { G_DATA_MOTION, 2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ACCELERATION_X_G" },
    { { G_DATA_MOTION, 3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ACCELERATION_Y_G" },
    { { G_DATA_MOTION, 4u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ACCELERATION_Z_G" },
    { { G_DATA_MOTION, 10u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ANGULAR_VELOCITY_X_DEGREES_PER_SECOND" },
    { { G_DATA_MOTION, 11u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ANGULAR_VELOCITY_Y_DEGREES_PER_SECOND" },
    { { G_DATA_MOTION, 12u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ANGULAR_VELOCITY_Z_DEGREES_PER_SECOND" },

    /* Orientation */
    { { G_DATA_ORIENT, 2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_MAGNETIC_HEADING_MAGNETIC_NORTH_DEGREES" },
    { { G_DATA_ORIENT, 3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_MAGNETIC_HEADING_TRUE_NORTH_DEGREES" },
    { { G_DATA_ORIENT, 6u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_TILT_X_DEGREES" },
    { { G_DATA_ORIENT, 7u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_TILT_Y_DEGREES" },
    { { G_DATA_ORIENT, 8u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_TILT_Z_DEGREES" },

    /* Light */
    { { G_DATA_LIGHT,  2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_LIGHT_LEVEL_LUX" },
    { { G_DATA_LIGHT,  3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_LIGHT_CHROMATICITY_X" },
    { { G_DATA_LIGHT,  4u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_LIGHT_CHROMATICITY_Y" },
    { { G_DATA_LIGHT,  5u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_LIGHT_TEMPERATURE_KELVIN" },

    /* Environmental */
    { { G_DATA_ENV,    2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ENVIRONMENTAL_TEMPERATURE_CELSIUS" },
    { { G_DATA_ENV,    3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ATMOSPHERIC_PRESSURE_BAR" },
    { { G_DATA_ENV,    4u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_RELATIVE_HUMIDITY_PERCENT" },
    { { G_DATA_ENV,    5u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_WIND_DIRECTION_DEGREES_ANTICLOCKWISE" },
    { { G_DATA_ENV,    6u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_WIND_SPEED_METERS_PER_SECOND" },

    /* Location */
    { { G_DATA_LOC,    2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_LATITUDE_DEGREES" },
    { { G_DATA_LOC,    3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_LONGITUDE_DEGREES" },
    { { G_DATA_LOC,    4u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ALTITUDE_SEALEVEL_METERS" },
    { { G_DATA_LOC,    5u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ALTITUDE_ELLIPSOID_METERS" },
    { { G_DATA_LOC,    6u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_SPEED_KNOTS" },
    { { G_DATA_LOC,    7u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_TRUE_HEADING_DEGREES" },
    { { G_DATA_LOC,    10u }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ERROR_RADIUS_METERS" },

    /* Biometric */
    { { G_DATA_BIO,    2u  }, SENSOR_FIELD_TYPE_BOOL,   "SENSOR_DATA_TYPE_HUMAN_PRESENCE" },
    { { G_DATA_BIO,    3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_HUMAN_PROXIMITY_METERS" },

    /* Electrical */
    { { G_DATA_ELEC,   2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ELECTRICAL_VOLTAGE_VOLTS" },
    { { G_DATA_ELEC,   3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ELECTRICAL_CURRENT_AMPS" },
    { { G_DATA_ELEC,   5u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ELECTRICAL_POWER_WATTS" },

    /* Mechanical */
    { { G_DATA_MECH,   2u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_FORCE_NEWTONS" },
    { { G_DATA_MECH,   3u  }, SENSOR_FIELD_TYPE_DOUBLE, "SENSOR_DATA_TYPE_ABSOLUTE_PRESSURE_PASCAL" },
    { { G_DATA_MECH,   6u  }, SENSOR_FIELD_TYPE_BOOL,   "SENSOR_DATA_TYPE_BOOLEAN_SWITCH_STATE" }
};

#define SENSOR_PKEY_REGISTRY_COUNT \
    ((DWORD)(sizeof(k_pkey_registry) / sizeof(k_pkey_registry[0])))

static const SENSOR_GUID k_cat_all = G_CAT_ALL;

/* ---- Internal pool lookup helpers ---- */

INTERNAL SENSOR_MANAGER_SLOT *s_find_manager(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < SENSOR_MAX_MANAGERS; i++) {
        if (g_managers[i].in_use && g_managers[i].handle == handle) {
            return &g_managers[i];
        }
    }
    return NULL;
}

INTERNAL SENSOR_SLOT *s_find_sensor(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (g_sensors[i].in_use && g_sensors[i].handle == handle) {
            return &g_sensors[i];
        }
    }
    return NULL;
}

INTERNAL SENSOR_REPORT_SLOT *s_find_report(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < SENSOR_MAX_REPORTS; i++) {
        if (g_reports[i].in_use && g_reports[i].handle == handle) {
            return &g_reports[i];
        }
    }
    return NULL;
}

INTERNAL int32_t s_find_field_index(const SENSOR_FIELD_SLOT *slots, DWORD count, const SENSOR_PROPERTYKEY *key) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        if (s_pkey_eq(&slots[i].key, key)) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* ---- Exported GUID and PROPERTYKEY registry API ---- */

WASM_EXPORT DWORD SensorGuid_GetCount(void) {
    return SENSOR_GUID_REGISTRY_COUNT;
}

WASM_EXPORT HRESULT SensorGuid_LookupByIndex(
    DWORD index,
    SENSOR_GUID *out_guid,
    DWORD *out_kind,
    BYTE *name_buf,
    DWORD name_cap,
    DWORD *out_name_len
) {
    const SENSOR_GUID_ENTRY *e;
    if (index >= SENSOR_GUID_REGISTRY_COUNT) {
        return E_INVALIDARG;
    }
    e = &k_guid_registry[index];
    if (out_guid != NULL) {
        s_memcpy(out_guid, &e->id, sizeof(SENSOR_GUID));
    }
    if (out_kind != NULL) {
        *out_kind = e->kind;
    }
    if (name_buf != NULL || out_name_len != NULL) {
        if (!s_cstr_copy_to_buf(name_buf, name_cap, e->name, out_name_len) && name_buf != NULL) {
            return E_INSUFFICIENT_BUFFER;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT SensorGuid_FindByGuid(
    const SENSOR_GUID *guid,
    DWORD *out_kind,
    BYTE *name_buf,
    DWORD name_cap,
    DWORD *out_name_len
) {
    DWORD i;
    if (guid == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_GUID_REGISTRY_COUNT; i++) {
        if (s_guid_eq(&k_guid_registry[i].id, guid)) {
            if (out_kind != NULL) {
                *out_kind = k_guid_registry[i].kind;
            }
            if (name_buf != NULL || out_name_len != NULL) {
                if (!s_cstr_copy_to_buf(name_buf, name_cap, k_guid_registry[i].name, out_name_len) && name_buf != NULL) {
                    return E_INSUFFICIENT_BUFFER;
                }
            }
            return S_OK;
        }
    }
    return E_ELEMENT_NOT_FOUND;
}

WASM_EXPORT HRESULT SensorGuid_FindByName(
    const BYTE *name,
    SENSOR_GUID *out_guid,
    DWORD *out_kind
) {
    DWORD i;
    if (name == NULL || out_guid == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_GUID_REGISTRY_COUNT; i++) {
        if (s_cstr_eq_ci((const char *)name, k_guid_registry[i].name)) {
            s_memcpy(out_guid, &k_guid_registry[i].id, sizeof(SENSOR_GUID));
            if (out_kind != NULL) {
                *out_kind = k_guid_registry[i].kind;
            }
            return S_OK;
        }
    }
    return E_ELEMENT_NOT_FOUND;
}

WASM_EXPORT HRESULT SensorGuid_GetCategoryForType(
    const SENSOR_GUID *type_guid,
    SENSOR_GUID *out_category
) {
    DWORD i;
    if (type_guid == NULL || out_category == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_GUID_REGISTRY_COUNT; i++) {
        if (k_guid_registry[i].kind == SENSOR_GUID_KIND_TYPE &&
            s_guid_eq(&k_guid_registry[i].id, type_guid)) {
            s_memcpy(out_category, &k_guid_registry[i].category, sizeof(SENSOR_GUID));
            return S_OK;
        }
    }
    return E_ELEMENT_NOT_FOUND;
}

WASM_EXPORT HRESULT SensorGuid_Format(
    const SENSOR_GUID *guid,
    BYTE *out_buf,
    DWORD out_cap
) {
    DWORD d1;
    WORD d2, d3;
    DWORD i;
    if (guid == NULL || out_buf == NULL) {
        return E_POINTER;
    }
    if (out_cap < SENSOR_GUID_STR_LEN) {
        return E_INSUFFICIENT_BUFFER;
    }
    d1 = guid->Data1;
    d2 = guid->Data2;
    d3 = guid->Data3;
    out_buf[0] = (BYTE)'{';
    s_write_hex_byte(out_buf + 1,  (BYTE)((d1 >> 24) & 0xFFu));
    s_write_hex_byte(out_buf + 3,  (BYTE)((d1 >> 16) & 0xFFu));
    s_write_hex_byte(out_buf + 5,  (BYTE)((d1 >> 8)  & 0xFFu));
    s_write_hex_byte(out_buf + 7,  (BYTE)(d1 & 0xFFu));
    out_buf[9] = (BYTE)'-';
    s_write_hex_byte(out_buf + 10, (BYTE)((d2 >> 8)  & 0xFFu));
    s_write_hex_byte(out_buf + 12, (BYTE)(d2 & 0xFFu));
    out_buf[14] = (BYTE)'-';
    s_write_hex_byte(out_buf + 15, (BYTE)((d3 >> 8)  & 0xFFu));
    s_write_hex_byte(out_buf + 17, (BYTE)(d3 & 0xFFu));
    out_buf[19] = (BYTE)'-';
    s_write_hex_byte(out_buf + 20, guid->Data4[0]);
    s_write_hex_byte(out_buf + 22, guid->Data4[1]);
    out_buf[24] = (BYTE)'-';
    for (i = 0u; i < 6u; i++) {
        s_write_hex_byte(out_buf + 25 + (i * 2u), guid->Data4[2u + i]);
    }
    out_buf[37] = (BYTE)'}';
    out_buf[38] = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT SensorGuid_Parse(const BYTE *str, SENSOR_GUID *out_guid) {
    DWORD tmp = 0u;
    DWORD i;
    if (str == NULL || out_guid == NULL) {
        return E_POINTER;
    }
    if (str[0] != (BYTE)'{' || str[9] != (BYTE)'-' || str[14] != (BYTE)'-' ||
        str[19] != (BYTE)'-' || str[24] != (BYTE)'-' || str[37] != (BYTE)'}') {
        return E_INVALIDARG;
    }
    if (!s_parse_hex_u32(str + 1, 8u, &tmp)) {
        return E_INVALIDARG;
    }
    out_guid->Data1 = tmp;
    if (!s_parse_hex_u32(str + 10, 4u, &tmp)) {
        return E_INVALIDARG;
    }
    out_guid->Data2 = (WORD)tmp;
    if (!s_parse_hex_u32(str + 15, 4u, &tmp)) {
        return E_INVALIDARG;
    }
    out_guid->Data3 = (WORD)tmp;
    if (!s_parse_hex_u32(str + 20, 2u, &tmp)) {
        return E_INVALIDARG;
    }
    out_guid->Data4[0] = (BYTE)tmp;
    if (!s_parse_hex_u32(str + 22, 2u, &tmp)) {
        return E_INVALIDARG;
    }
    out_guid->Data4[1] = (BYTE)tmp;
    for (i = 0u; i < 6u; i++) {
        if (!s_parse_hex_u32(str + 25 + (i * 2u), 2u, &tmp)) {
            return E_INVALIDARG;
        }
        out_guid->Data4[2u + i] = (BYTE)tmp;
    }
    return S_OK;
}

WASM_EXPORT DWORD SensorPropertyKey_GetCount(void) {
    return SENSOR_PKEY_REGISTRY_COUNT;
}

WASM_EXPORT HRESULT SensorPropertyKey_LookupByIndex(
    DWORD index,
    SENSOR_PROPERTYKEY *out_key,
    DWORD *out_field_type,
    BYTE *name_buf,
    DWORD name_cap,
    DWORD *out_name_len
) {
    const SENSOR_PKEY_ENTRY *e;
    if (index >= SENSOR_PKEY_REGISTRY_COUNT) {
        return E_INVALIDARG;
    }
    e = &k_pkey_registry[index];
    if (out_key != NULL) {
        s_memcpy(out_key, &e->key, sizeof(SENSOR_PROPERTYKEY));
    }
    if (out_field_type != NULL) {
        *out_field_type = e->field_type;
    }
    if (name_buf != NULL || out_name_len != NULL) {
        if (!s_cstr_copy_to_buf(name_buf, name_cap, e->name, out_name_len) && name_buf != NULL) {
            return E_INSUFFICIENT_BUFFER;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT SensorPropertyKey_FindByKey(
    const SENSOR_PROPERTYKEY *key,
    DWORD *out_field_type,
    BYTE *name_buf,
    DWORD name_cap,
    DWORD *out_name_len
) {
    DWORD i;
    if (key == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_PKEY_REGISTRY_COUNT; i++) {
        if (s_pkey_eq(&k_pkey_registry[i].key, key)) {
            if (out_field_type != NULL) {
                *out_field_type = k_pkey_registry[i].field_type;
            }
            if (name_buf != NULL || out_name_len != NULL) {
                if (!s_cstr_copy_to_buf(name_buf, name_cap, k_pkey_registry[i].name, out_name_len) && name_buf != NULL) {
                    return E_INSUFFICIENT_BUFFER;
                }
            }
            return S_OK;
        }
    }
    return E_ELEMENT_NOT_FOUND;
}

/* ---- SensorState state machine ---- */

WASM_EXPORT BOOL SensorState_IsValid(DWORD state) {
    return (state <= SENSOR_STATE_MAX) ? SENSOR_TRUE : SENSOR_FALSE;
}

WASM_EXPORT HRESULT SensorState_GetName(
    DWORD state,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    const char *name;
    switch (state) {
        case SENSOR_STATE_READY:         name = "SENSOR_STATE_READY";         break;
        case SENSOR_STATE_NOT_AVAILABLE: name = "SENSOR_STATE_NOT_AVAILABLE"; break;
        case SENSOR_STATE_NO_DATA:       name = "SENSOR_STATE_NO_DATA";       break;
        case SENSOR_STATE_INITIALIZING:  name = "SENSOR_STATE_INITIALIZING";  break;
        case SENSOR_STATE_ACCESS_DENIED: name = "SENSOR_STATE_ACCESS_DENIED"; break;
        case SENSOR_STATE_ERROR:         name = "SENSOR_STATE_ERROR";         break;
        default:
            return E_INVALIDARG;
    }
    if (!s_cstr_copy_to_buf(out_buf, out_cap, name, out_len) && out_buf != NULL) {
        return E_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

WASM_EXPORT BOOL SensorState_CanTransition(DWORD from_state, DWORD to_state) {
    if (from_state > SENSOR_STATE_MAX || to_state > SENSOR_STATE_MAX) {
        return SENSOR_FALSE;
    }
    if (from_state == to_state) {
        return SENSOR_TRUE;
    }
    switch (from_state) {
        case SENSOR_STATE_NOT_AVAILABLE:
            return (to_state == SENSOR_STATE_INITIALIZING ||
                    to_state == SENSOR_STATE_ACCESS_DENIED ||
                    to_state == SENSOR_STATE_ERROR)
                ? SENSOR_TRUE : SENSOR_FALSE;
        case SENSOR_STATE_ACCESS_DENIED:
            return (to_state == SENSOR_STATE_NOT_AVAILABLE ||
                    to_state == SENSOR_STATE_INITIALIZING ||
                    to_state == SENSOR_STATE_ERROR)
                ? SENSOR_TRUE : SENSOR_FALSE;
        case SENSOR_STATE_INITIALIZING:
            return (to_state == SENSOR_STATE_READY ||
                    to_state == SENSOR_STATE_NO_DATA ||
                    to_state == SENSOR_STATE_NOT_AVAILABLE ||
                    to_state == SENSOR_STATE_ACCESS_DENIED ||
                    to_state == SENSOR_STATE_ERROR)
                ? SENSOR_TRUE : SENSOR_FALSE;
        case SENSOR_STATE_READY:
            return (to_state == SENSOR_STATE_NO_DATA ||
                    to_state == SENSOR_STATE_INITIALIZING ||
                    to_state == SENSOR_STATE_NOT_AVAILABLE ||
                    to_state == SENSOR_STATE_ACCESS_DENIED ||
                    to_state == SENSOR_STATE_ERROR)
                ? SENSOR_TRUE : SENSOR_FALSE;
        case SENSOR_STATE_NO_DATA:
            return (to_state == SENSOR_STATE_READY ||
                    to_state == SENSOR_STATE_INITIALIZING ||
                    to_state == SENSOR_STATE_NOT_AVAILABLE ||
                    to_state == SENSOR_STATE_ACCESS_DENIED ||
                    to_state == SENSOR_STATE_ERROR)
                ? SENSOR_TRUE : SENSOR_FALSE;
        case SENSOR_STATE_ERROR:
            return (to_state == SENSOR_STATE_INITIALIZING ||
                    to_state == SENSOR_STATE_NOT_AVAILABLE ||
                    to_state == SENSOR_STATE_ACCESS_DENIED)
                ? SENSOR_TRUE : SENSOR_FALSE;
        default:
            return SENSOR_FALSE;
    }
}

WASM_EXPORT BOOL SensorState_IsReadable(DWORD state) {
    return (state == SENSOR_STATE_READY) ? SENSOR_TRUE : SENSOR_FALSE;
}

WASM_EXPORT BOOL SensorState_IsErrorOrDenied(DWORD state) {
    return (state == SENSOR_STATE_ERROR || state == SENSOR_STATE_ACCESS_DENIED)
        ? SENSOR_TRUE : SENSOR_FALSE;
}

/* ---- Pool reset (honest empty state) ---- */

WASM_EXPORT void SensorManager_ResetPool(void) {
    s_memset(g_managers, 0, sizeof(g_managers));
    s_memset(g_sensors, 0, sizeof(g_sensors));
    s_memset(g_reports, 0, sizeof(g_reports));
    g_mgr_seq = 1u;
    g_sensor_seq = 1u;
    g_report_seq = 1u;
}

/* ---- SensorManager API ---- */

WASM_EXPORT HRESULT SensorManager_Open(DWORD *out_handle) {
    DWORD i;
    if (out_handle == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_MAX_MANAGERS; i++) {
        if (!g_managers[i].in_use) {
            SENSOR_MANAGER_SLOT *m = &g_managers[i];
            s_memset(m, 0, sizeof(*m));
            m->in_use = 1u;
            m->handle = SENSOR_MGR_HANDLE_BASE | (g_mgr_seq++ & 0xFFFFu);
            m->desired_accuracy = LOCATION_DESIRED_ACCURACY_DEFAULT;
            m->permissions_granted = 0u;
            *out_handle = m->handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT SensorManager_Close(DWORD mgr_handle) {
    SENSOR_MANAGER_SLOT *m = s_find_manager(mgr_handle);
    if (m == NULL) {
        return E_HANDLE;
    }
    s_memset(m, 0, sizeof(*m));
    return S_OK;
}

WASM_EXPORT DWORD SensorManager_GetSensorCount(DWORD mgr_handle) {
    DWORD i, count = 0u;
    if (s_find_manager(mgr_handle) == NULL) {
        return 0u;
    }
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (g_sensors[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT SensorManager_GetSensorsByCategory(
    DWORD mgr_handle,
    const SENSOR_GUID *category,
    DWORD *out_handles,
    DWORD max_handles,
    DWORD *out_count
) {
    DWORD i, count = 0u;
    BOOL match_all;
    if (s_find_manager(mgr_handle) == NULL) {
        return E_HANDLE;
    }
    if (category == NULL || out_count == NULL) {
        return E_POINTER;
    }
    match_all = s_guid_eq(category, &k_cat_all);
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (!g_sensors[i].in_use) {
            continue;
        }
        if (match_all || s_guid_eq(&g_sensors[i].category, category)) {
            if (out_handles != NULL && count < max_handles) {
                out_handles[count] = g_sensors[i].handle;
            }
            count++;
        }
    }
    *out_count = count;
    if (count == 0u) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (out_handles != NULL && count > max_handles) {
        return E_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SensorManager_GetSensorsByType(
    DWORD mgr_handle,
    const SENSOR_GUID *type_guid,
    DWORD *out_handles,
    DWORD max_handles,
    DWORD *out_count
) {
    DWORD i, count = 0u;
    if (s_find_manager(mgr_handle) == NULL) {
        return E_HANDLE;
    }
    if (type_guid == NULL || out_count == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (!g_sensors[i].in_use) {
            continue;
        }
        if (s_guid_eq(&g_sensors[i].type, type_guid)) {
            if (out_handles != NULL && count < max_handles) {
                out_handles[count] = g_sensors[i].handle;
            }
            count++;
        }
    }
    *out_count = count;
    if (count == 0u) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (out_handles != NULL && count > max_handles) {
        return E_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SensorManager_GetSensorByID(
    DWORD mgr_handle,
    const SENSOR_GUID *sensor_id,
    DWORD *out_sensor_handle
) {
    DWORD i;
    if (s_find_manager(mgr_handle) == NULL) {
        return E_HANDLE;
    }
    if (sensor_id == NULL || out_sensor_handle == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (g_sensors[i].in_use && s_guid_eq(&g_sensors[i].id, sensor_id)) {
            *out_sensor_handle = g_sensors[i].handle;
            return S_OK;
        }
    }
    return E_ELEMENT_NOT_FOUND;
}

WASM_EXPORT HRESULT SensorManager_RequestPermissions(
    DWORD mgr_handle,
    const DWORD *sensor_handles,
    DWORD count,
    BYTE modal_flag
) {
    SENSOR_MANAGER_SLOT *m = s_find_manager(mgr_handle);
    (void)modal_flag;
    if (m == NULL) {
        return E_HANDLE;
    }
    if (count == 0u || sensor_handles == NULL) {
        return E_INVALIDARG;
    }
    /* No physical sensor hardware / user consent dialog in freestanding wasm32. */
    return E_ACCESSDENIED;
}

WASM_EXPORT HRESULT SensorManager_RegisterSensor(
    DWORD mgr_handle,
    const SENSOR_GUID *id,
    const SENSOR_GUID *category,
    const SENSOR_GUID *type_guid,
    DWORD connection_type,
    DWORD initial_state,
    const BYTE *friendly_name,
    DWORD *out_sensor_handle
) {
    DWORD i;
    if (s_find_manager(mgr_handle) == NULL) {
        return E_HANDLE;
    }
    if (id == NULL || category == NULL || type_guid == NULL || out_sensor_handle == NULL) {
        return E_POINTER;
    }
    if (connection_type > SENSOR_CONNECTION_TYPE_PC_EXTERNAL || !SensorState_IsValid(initial_state)) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (g_sensors[i].in_use && s_guid_eq(&g_sensors[i].id, id)) {
            return E_INVALID_STATE;
        }
    }
    for (i = 0u; i < SENSOR_MAX_SENSORS; i++) {
        if (!g_sensors[i].in_use) {
            SENSOR_SLOT *s = &g_sensors[i];
            s_memset(s, 0, sizeof(*s));
            s->in_use = 1u;
            s->handle = SENSOR_HANDLE_BASE | (g_sensor_seq++ & 0xFFFFu);
            s_memcpy(&s->id, id, sizeof(SENSOR_GUID));
            s_memcpy(&s->category, category, sizeof(SENSOR_GUID));
            s_memcpy(&s->type, type_guid, sizeof(SENSOR_GUID));
            s->state = initial_state;
            s->connection_type = connection_type;
            s->report_interval_ms = 100u;
            s->min_report_interval_ms = 16u;
            if (friendly_name != NULL) {
                s_cstr_copy_to_buf(s->friendly_name, SENSOR_MAX_NAME_LEN, (const char *)friendly_name, NULL);
            }
            *out_sensor_handle = s->handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT SensorManager_UnregisterSensor(DWORD mgr_handle, DWORD sensor_handle) {
    SENSOR_SLOT *s;
    if (s_find_manager(mgr_handle) == NULL) {
        return E_HANDLE;
    }
    s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    s_memset(s, 0, sizeof(*s));
    return S_OK;
}

/* ---- Sensor API ---- */

WASM_EXPORT HRESULT Sensor_GetID(DWORD sensor_handle, SENSOR_GUID *out_id) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (out_id == NULL) {
        return E_POINTER;
    }
    s_memcpy(out_id, &s->id, sizeof(SENSOR_GUID));
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetCategory(DWORD sensor_handle, SENSOR_GUID *out_category) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (out_category == NULL) {
        return E_POINTER;
    }
    s_memcpy(out_category, &s->category, sizeof(SENSOR_GUID));
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetType(DWORD sensor_handle, SENSOR_GUID *out_type) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (out_type == NULL) {
        return E_POINTER;
    }
    s_memcpy(out_type, &s->type, sizeof(SENSOR_GUID));
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetState(DWORD sensor_handle, DWORD *out_state) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (out_state == NULL) {
        return E_POINTER;
    }
    *out_state = s->state;
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_SetState(DWORD sensor_handle, DWORD new_state) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (!SensorState_IsValid(new_state)) {
        return E_INVALIDARG;
    }
    if (!SensorState_CanTransition(s->state, new_state)) {
        return E_INVALID_STATE;
    }
    s->state = new_state;
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetConnectionType(DWORD sensor_handle, DWORD *out_conn_type) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (out_conn_type == NULL) {
        return E_POINTER;
    }
    *out_conn_type = s->connection_type;
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetFriendlyName(
    DWORD sensor_handle,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (!s_cstr_copy_to_buf(out_buf, out_cap, (const char *)s->friendly_name, out_len) && out_buf != NULL) {
        return E_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_AttachDataReport(DWORD sensor_handle, DWORD report_handle) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    if (s == NULL || r == NULL) {
        return E_HANDLE;
    }
    s->last_report_handle = report_handle;
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetData(DWORD sensor_handle, DWORD *out_report_handle) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    if (s == NULL) {
        return E_HANDLE;
    }
    if (out_report_handle == NULL) {
        return E_POINTER;
    }
    if (s->state == SENSOR_STATE_ACCESS_DENIED) {
        return E_ACCESSDENIED;
    }
    if (s->state != SENSOR_STATE_READY) {
        return E_NOT_READY;
    }
    if (s->last_report_handle == 0u || s_find_report(s->last_report_handle) == NULL) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_report_handle = s->last_report_handle;
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_SetPropertyDouble(
    DWORD sensor_handle,
    const SENSOR_PROPERTYKEY *key,
    double val
) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    int32_t idx;
    if (s == NULL) {
        return E_HANDLE;
    }
    if (key == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(s->props, s->prop_count, key);
    if (idx < 0) {
        if (s->prop_count >= SENSOR_MAX_PROPS_PER_SENSOR) {
            return E_OUTOFMEMORY;
        }
        idx = (int32_t)s->prop_count++;
        s_memcpy(&s->props[idx].key, key, sizeof(SENSOR_PROPERTYKEY));
    }
    s->props[idx].value_type = SENSOR_FIELD_TYPE_DOUBLE;
    s->props[idx].d_val = val;
    return S_OK;
}

WASM_EXPORT HRESULT Sensor_GetPropertyDouble(
    DWORD sensor_handle,
    const SENSOR_PROPERTYKEY *key,
    double *out_val
) {
    SENSOR_SLOT *s = s_find_sensor(sensor_handle);
    int32_t idx;
    if (s == NULL) {
        return E_HANDLE;
    }
    if (key == NULL || out_val == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(s->props, s->prop_count, key);
    if (idx < 0) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (s->props[idx].value_type != SENSOR_FIELD_TYPE_DOUBLE) {
        return E_INVALIDARG;
    }
    *out_val = s->props[idx].d_val;
    return S_OK;
}

/* ---- SensorDataReport pool API ---- */

WASM_EXPORT HRESULT SensorDataReport_Create(ULONGLONG timestamp_100ns, DWORD *out_handle) {
    DWORD i;
    if (out_handle == NULL) {
        return E_POINTER;
    }
    for (i = 0u; i < SENSOR_MAX_REPORTS; i++) {
        if (!g_reports[i].in_use) {
            SENSOR_REPORT_SLOT *r = &g_reports[i];
            s_memset(r, 0, sizeof(*r));
            r->in_use = 1u;
            r->handle = SENSOR_REPORT_HANDLE_BASE | (g_report_seq++ & 0xFFFFu);
            r->ref_count = 1u;
            r->timestamp_100ns = timestamp_100ns;
            *out_handle = r->handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT SensorDataReport_Release(DWORD report_handle) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    if (r == NULL) {
        return E_HANDLE;
    }
    if (r->ref_count > 1u) {
        r->ref_count--;
        return S_OK;
    }
    s_memset(r, 0, sizeof(*r));
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_GetTimestamp(DWORD report_handle, ULONGLONG *out_ts) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    if (r == NULL) {
        return E_HANDLE;
    }
    if (out_ts == NULL) {
        return E_POINTER;
    }
    *out_ts = r->timestamp_100ns;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_SetTimestamp(DWORD report_handle, ULONGLONG ts) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    if (r == NULL) {
        return E_HANDLE;
    }
    r->timestamp_100ns = ts;
    return S_OK;
}

WASM_EXPORT DWORD SensorDataReport_GetFieldCount(DWORD report_handle) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    if (r == NULL) {
        return 0u;
    }
    return r->field_count;
}

WASM_EXPORT HRESULT SensorDataReport_SetFieldDouble(
    DWORD report_handle,
    const SENSOR_PROPERTYKEY *key,
    double val
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    int32_t idx;
    if (r == NULL) {
        return E_HANDLE;
    }
    if (key == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(r->fields, r->field_count, key);
    if (idx < 0) {
        if (r->field_count >= SENSOR_MAX_FIELDS_PER_REPORT) {
            return E_OUTOFMEMORY;
        }
        idx = (int32_t)r->field_count++;
        s_memcpy(&r->fields[idx].key, key, sizeof(SENSOR_PROPERTYKEY));
    }
    r->fields[idx].value_type = SENSOR_FIELD_TYPE_DOUBLE;
    r->fields[idx].d_val = val;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_SetFieldInt32(
    DWORD report_handle,
    const SENSOR_PROPERTYKEY *key,
    int32_t val
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    int32_t idx;
    if (r == NULL) {
        return E_HANDLE;
    }
    if (key == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(r->fields, r->field_count, key);
    if (idx < 0) {
        if (r->field_count >= SENSOR_MAX_FIELDS_PER_REPORT) {
            return E_OUTOFMEMORY;
        }
        idx = (int32_t)r->field_count++;
        s_memcpy(&r->fields[idx].key, key, sizeof(SENSOR_PROPERTYKEY));
    }
    r->fields[idx].value_type = SENSOR_FIELD_TYPE_INT32;
    r->fields[idx].i_val = val;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_SetFieldBool(
    DWORD report_handle,
    const SENSOR_PROPERTYKEY *key,
    BYTE val
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    int32_t idx;
    if (r == NULL) {
        return E_HANDLE;
    }
    if (key == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(r->fields, r->field_count, key);
    if (idx < 0) {
        if (r->field_count >= SENSOR_MAX_FIELDS_PER_REPORT) {
            return E_OUTOFMEMORY;
        }
        idx = (int32_t)r->field_count++;
        s_memcpy(&r->fields[idx].key, key, sizeof(SENSOR_PROPERTYKEY));
    }
    r->fields[idx].value_type = SENSOR_FIELD_TYPE_BOOL;
    r->fields[idx].b_val = (val != 0u) ? 1u : 0u;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_GetFieldDouble(
    DWORD report_handle,
    const SENSOR_PROPERTYKEY *key,
    double *out_val
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    int32_t idx;
    if (r == NULL) {
        return E_HANDLE;
    }
    if (key == NULL || out_val == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(r->fields, r->field_count, key);
    if (idx < 0) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (r->fields[idx].value_type != SENSOR_FIELD_TYPE_DOUBLE) {
        return E_INVALIDARG;
    }
    *out_val = r->fields[idx].d_val;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_GetFieldInt32(
    DWORD report_handle,
    const SENSOR_PROPERTYKEY *key,
    int32_t *out_val
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    int32_t idx;
    if (r == NULL) {
        return E_HANDLE;
    }
    if (key == NULL || out_val == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(r->fields, r->field_count, key);
    if (idx < 0) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (r->fields[idx].value_type != SENSOR_FIELD_TYPE_INT32) {
        return E_INVALIDARG;
    }
    *out_val = r->fields[idx].i_val;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_GetFieldBool(
    DWORD report_handle,
    const SENSOR_PROPERTYKEY *key,
    BYTE *out_val
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    int32_t idx;
    if (r == NULL) {
        return E_HANDLE;
    }
    if (key == NULL || out_val == NULL) {
        return E_POINTER;
    }
    idx = s_find_field_index(r->fields, r->field_count, key);
    if (idx < 0) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (r->fields[idx].value_type != SENSOR_FIELD_TYPE_BOOL) {
        return E_INVALIDARG;
    }
    *out_val = r->fields[idx].b_val;
    return S_OK;
}

WASM_EXPORT HRESULT SensorDataReport_GetFieldKeyAt(
    DWORD report_handle,
    DWORD index,
    SENSOR_PROPERTYKEY *out_key,
    DWORD *out_type
) {
    SENSOR_REPORT_SLOT *r = s_find_report(report_handle);
    if (r == NULL) {
        return E_HANDLE;
    }
    if (index >= r->field_count) {
        return E_INVALIDARG;
    }
    if (out_key != NULL) {
        s_memcpy(out_key, &r->fields[index].key, sizeof(SENSOR_PROPERTYKEY));
    }
    if (out_type != NULL) {
        *out_type = r->fields[index].value_type;
    }
    return S_OK;
}

/* ---- SI unit conversion helpers ---- */

WASM_EXPORT double Sensors_DegToRad(double deg) {
    return deg * (SENSOR_PI / 180.0);
}

WASM_EXPORT double Sensors_RadToDeg(double rad) {
    return rad * (180.0 / SENSOR_PI);
}

WASM_EXPORT double Sensors_NormalizeDegrees360(double deg) {
    if (s_is_nan(deg) || s_is_inf(deg)) {
        return deg;
    }
    double r = deg;
    while (r >= 360.0) {
        r -= 360.0;
    }
    while (r < 0.0) {
        r += 360.0;
    }
    return r;
}

WASM_EXPORT double Sensors_NormalizeDegrees180(double deg) {
    if (s_is_nan(deg) || s_is_inf(deg)) {
        return deg;
    }
    double r = Sensors_NormalizeDegrees360(deg);
    if (r >= 180.0) {
        r -= 360.0;
    }
    return r;
}

WASM_EXPORT double Sensors_CelsiusToFahrenheit(double c) {
    return (c * (9.0 / 5.0)) + 32.0;
}

WASM_EXPORT double Sensors_FahrenheitToCelsius(double f) {
    return (f - 32.0) * (5.0 / 9.0);
}

WASM_EXPORT double Sensors_CelsiusToKelvin(double c) {
    return c + SENSOR_KELVIN_OFFSET;
}

WASM_EXPORT double Sensors_KelvinToCelsius(double k) {
    return k - SENSOR_KELVIN_OFFSET;
}

WASM_EXPORT double Sensors_FahrenheitToKelvin(double f) {
    return Sensors_FahrenheitToCelsius(f) + SENSOR_KELVIN_OFFSET;
}

WASM_EXPORT double Sensors_KelvinToFahrenheit(double k) {
    return Sensors_CelsiusToFahrenheit(k - SENSOR_KELVIN_OFFSET);
}

WASM_EXPORT double Sensors_Ms2ToG(double ms2) {
    return ms2 / SENSOR_STD_GRAVITY;
}

WASM_EXPORT double Sensors_GToMs2(double g) {
    return g * SENSOR_STD_GRAVITY;
}

WASM_EXPORT double Sensors_PaToHpa(double pa) {
    return pa / SENSOR_HPA_PA;
}

WASM_EXPORT double Sensors_HpaToPa(double hpa) {
    return hpa * SENSOR_HPA_PA;
}

WASM_EXPORT double Sensors_PaToAtm(double pa) {
    return pa / SENSOR_STD_ATM_PA;
}

WASM_EXPORT double Sensors_AtmToPa(double atm) {
    return atm * SENSOR_STD_ATM_PA;
}

WASM_EXPORT double Sensors_HpaToAtm(double hpa) {
    return (hpa * SENSOR_HPA_PA) / SENSOR_STD_ATM_PA;
}

WASM_EXPORT double Sensors_AtmToHpa(double atm) {
    return (atm * SENSOR_STD_ATM_PA) / SENSOR_HPA_PA;
}

WASM_EXPORT double Sensors_PaToBar(double pa) {
    return pa / SENSOR_BAR_PA;
}

WASM_EXPORT double Sensors_BarToPa(double bar) {
    return bar * SENSOR_BAR_PA;
}

WASM_EXPORT double Sensors_KnotsToMs(double knots) {
    return knots * SENSOR_KNOT_TO_MS;
}

WASM_EXPORT double Sensors_MsToKnots(double ms) {
    return ms / SENSOR_KNOT_TO_MS;
}

WASM_EXPORT double Sensors_MilligaussToMicrotesla(double mg) {
    return mg * SENSOR_MG_TO_UT;
}

WASM_EXPORT double Sensors_MicroteslaToMilligauss(double ut) {
    return ut / SENSOR_MG_TO_UT;
}
