/*
 * pppcommon.c - Windows XP SP1 PPP Common Utility Helpers
 * Freestanding C->WASM port of NT 5.1 net/rras/ras/ppp/common/ helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ras/ppp/common/hostwire.c  - HostToWireFormat16/16U/32,
 *                                         WireToHostFormat16/16U/32
 *   net/rras/ras/ppp/common/pwutil.c    - PASSWORDMAGIC (0xA5), EncodePw,
 *                                         DecodePw, ReverseString, WipePw
 *   net/rras/ras/ppp/common/parambuf.c  - ClearParamBuf, AddStringToParamBuf,
 *                                         AddFlagToParamBuf, AddLongToParamBuf,
 *                                         FindStringInParamBuf, FindFlagInParamBuf,
 *                                         FindLongInParamBuf
 *   net/rras/ras/ppp/common/attrib.c    - RasAuthAttributeCreate/Destroy/Get/
 *                                         GetFirst/GetNext/Insert/InsertVSA/
 *                                         Copy/CopyWithAlloc/GetVendorSpecific/
 *                                         ReAlloc/GetConcatString/
 *                                         GetConcatVendorSpecific
 *   net/rras/ras/ppp/common/ppputil.h   - Public declarations
 *   public/sdk/inc/raseapif.h           - RAS_AUTH_ATTRIBUTE_TYPE enum and
 *                                         RAS_AUTH_ATTRIBUTE struct
 *
 * ABI rules:
 *   - All exported parameters use uint32_t (no signext i8).
 *   - Zero libc imports: static byte loops only, no struct copy/zero idioms
 *     that emit memcpy/memset, no 64-bit multiplies (__multi3).
 *   - All pools and scratch buffers are static (64 KiB wasm stack safe).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 constants (pwutil.c, attrib.c, raseapif.h)                  */
/* ------------------------------------------------------------------ */

/* pwutil.c */
#define PASSWORDMAGIC                   0xA5u

/* attrib.c: RasAuthAttributeGetConcatString */
#define MAX_STR_LENGTH                  1500u

/* Win32 error codes used by attrib.c */
#define NO_ERROR                        0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INSUFFICIENT_BUFFER       122u

/* raseapif.h: RAS_AUTH_ATTRIBUTE_TYPE */
#define RAAT_MINIMUM                    0u
#define RAAT_USER_NAME                  1u
#define RAAT_USER_PASSWORD              2u
#define RAAT_MD5_CHAP_PASSWORD          3u
#define RAAT_NAS_IP_ADDRESS             4u
#define RAAT_NAS_PORT                   5u
#define RAAT_SERVICE_TYPE               6u
#define RAAT_FRAMED_PROTOCOL            7u
#define RAAT_FRAMED_IP_ADDRESS          8u
#define RAAT_FRAMED_IP_NETMASK          9u
#define RAAT_FRAMED_ROUTING             10u
#define RAAT_FILTER_ID                  11u
#define RAAT_FRAMED_MTU                 12u
#define RAAT_FRAMED_COMPRESSION         13u
#define RAAT_LOGIN_IP_HOST              14u
#define RAAT_LOGIN_SERVICE              15u
#define RAAT_LOGIN_TCP_PORT             16u
#define RAAT_REPLY_MESSAGE              18u
#define RAAT_CALLBACK_NUMBER            19u
#define RAAT_CALLBACK_ID                20u
#define RAAT_FRAMED_ROUTE               22u
#define RAAT_FRAMED_IPX_NETWORK         23u
#define RAAT_STATE                      24u
#define RAAT_CLASS                      25u
#define RAAT_VENDOR_SPECIFIC            26u
#define RAAT_SESSION_TIMEOUT            27u
#define RAAT_IDLE_TIMEOUT               28u
#define RAAT_TERMINATION_ACTION         29u
#define RAAT_CALLED_STATION_ID          30u
#define RAAT_CALLING_STATION_ID         31u
#define RAAT_NAS_IDENTIFIER             32u
#define RAAT_PROXY_STATE                33u
#define RAAT_LOGIN_LAT_SERVICE          34u
#define RAAT_LOGIN_LAT_NODE             35u
#define RAAT_LOGIN_LAT_GROUP            36u
#define RAAT_FRAMED_APPLETALK_LINK      37u
#define RAAT_FRAMED_APPLETALK_NETWORK   38u
#define RAAT_FRAMED_APPLETALK_ZONE      39u
#define RAAT_ACCT_STATUS_TYPE           40u
#define RAAT_ACCT_DELAY_TIME            41u
#define RAAT_ACCT_INPUT_OCTETS          42u
#define RAAT_ACCT_OUTPUT_OCTETS         43u
#define RAAT_ACCT_SESSION_ID            44u
#define RAAT_ACCT_AUTHENTIC             45u
#define RAAT_ACCT_SESSION_TIME          46u
#define RAAT_ACCT_INPUT_PACKETS         47u
#define RAAT_ACCT_OUTPUT_PACKETS        48u
#define RAAT_ACCT_TERMINATE_CAUSE       49u
#define RAAT_ACCT_MULTI_SESSION_ID      50u
#define RAAT_ACCT_LINK_COUNT            51u
#define RAAT_ACCT_EVENT_TIMESTAMP       55u
#define RAAT_MD5_CHAP_CHALLENGE         60u
#define RAAT_NAS_PORT_TYPE              61u
#define RAAT_PORT_LIMIT                 62u
#define RAAT_LOGIN_LAT_PORT             63u
#define RAAT_TUNNEL_TYPE                64u
#define RAAT_TUNNEL_MEDIUM_TYPE         65u
#define RAAT_TUNNEL_CLIENT_ENDPOINT     66u
#define RAAT_TUNNEL_SERVER_ENDPOINT     67u
#define RAAT_ARAP_PASSWORD              70u
#define RAAT_ARAP_FEATURES              71u
#define RAAT_ARAP_ZONE_ACCESS           72u
#define RAAT_ARAP_SECURITY              73u
#define RAAT_ARAP_SECURITY_DATA         74u
#define RAAT_PASSWORD_RETRY             75u
#define RAAT_PROMPT                     76u
#define RAAT_CONNECT_INFO               77u
#define RAAT_CONFIGURATION_TOKEN        78u
#define RAAT_EAP_MESSAGE                79u
#define RAAT_SIGNATURE                  80u
#define RAAT_ARAP_CHALLENGE_RESPONSE    84u
#define RAAT_ACCT_INTERIM_INTERVAL      85u
#define RAAT_ARAP_GUEST_LOGON           8096u
#define RAAT_CERTIFICATE_OID            8097u
#define RAAT_RESERVED                   0xFFFFFFFFu

/* Well-known Microsoft Vendor-ID used in attrib.c (RasAuthAttributesPrint) */
#define MS_VENDOR_ID                    311u

/* Static pool limits for freestanding RAS_AUTH_ATTRIBUTE lists */
#define PPPCOMMON_MAX_LISTS             4u
#define PPPCOMMON_MAX_ATTRS             64u
#define PPPCOMMON_VALUE_POOL_SIZE       8192u
#define PPPCOMMON_SCRATCH_SIZE          4096u

#define PPPCOMMON_INVALID_HANDLE        0xFFFFFFFFu

/* ------------------------------------------------------------------ */
/* Freestanding byte/string helpers (no libc imports)                 */
/* ------------------------------------------------------------------ */

static void pc_zero_bytes(uint8_t *dst, uint32_t len)
{
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void pc_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len)
{
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t pc_strlen(const uint8_t *s)
{
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint8_t pc_tolower(uint8_t c)
{
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static int32_t pc_strnicmp(const uint8_t *a, const uint8_t *b, uint32_t n)
{
    uint32_t i;
    for (i = 0u; i < n; i++) {
        uint8_t ca = pc_tolower(a[i]);
        uint8_t cb = pc_tolower(b[i]);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
        if (ca == 0u) {
            return 0;
        }
    }
    return 0;
}

static uint32_t pc_ltoa_dec(int32_t value, uint8_t *out, uint32_t out_cap)
{
    uint8_t rev[16];
    uint32_t rlen = 0u;
    uint32_t pos = 0u;
    uint32_t uval;

    if (!out || out_cap < 2u) {
        return 0u;
    }

    if (value < 0) {
        out[pos++] = (uint8_t)'-';
        uval = (uint32_t)(0u - (uint32_t)value);
    } else {
        uval = (uint32_t)value;
    }

    if (uval == 0u) {
        rev[rlen++] = (uint8_t)'0';
    } else {
        while (uval > 0u && rlen < 16u) {
            rev[rlen++] = (uint8_t)((uint8_t)'0' + (uint8_t)(uval % 10u));
            uval /= 10u;
        }
    }

    while (rlen > 0u && pos + 1u < out_cap) {
        out[pos++] = rev[--rlen];
    }
    out[pos] = 0u;
    return pos;
}

static int32_t pc_atol_dec(const uint8_t *s)
{
    uint32_t i = 0u;
    uint32_t neg = 0u;
    uint32_t acc = 0u;

    if (!s) {
        return 0;
    }

    while (s[i] == (uint8_t)' ' || s[i] == (uint8_t)'\t') {
        i++;
    }

    if (s[i] == (uint8_t)'-') {
        neg = 1u;
        i++;
    } else if (s[i] == (uint8_t)'+') {
        i++;
    }

    while (s[i] >= (uint8_t)'0' && s[i] <= (uint8_t)'9') {
        acc = (acc * 10u) + (uint32_t)(s[i] - (uint8_t)'0');
        i++;
    }

    if (neg) {
        return (int32_t)(0u - acc);
    }
    return (int32_t)acc;
}

/* ------------------------------------------------------------------ */
/* Static storage                                                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t raa_type;
    uint32_t length;
    uint32_t value_or_offset; /* raw 32-bit value, or pool offset for pointer types */
    uint32_t is_pointer;
} ppp_attr_entry_t;

typedef struct {
    uint32_t in_use;
    uint32_t capacity; /* number of entries excluding raatMinimum terminator */
    ppp_attr_entry_t attrs[PPPCOMMON_MAX_ATTRS];
} ppp_attr_list_t;

static ppp_attr_list_t g_lists[PPPCOMMON_MAX_LISTS];
static uint8_t g_value_pool[PPPCOMMON_VALUE_POOL_SIZE];
static uint32_t g_value_pool_used;
static uint8_t g_scratch[PPPCOMMON_SCRATCH_SIZE];

static void pc_init_attr_entry(ppp_attr_entry_t *e, uint32_t raa_type)
{
    e->raa_type = raa_type;
    e->length = 0u;
    e->value_or_offset = 0u;
    e->is_pointer = 0u;
}

static uint32_t pc_pool_alloc(uint32_t size, uint32_t *out_offset)
{
    uint32_t aligned = (size + 3u) & ~3u;
    if (aligned < size || g_value_pool_used + aligned > PPPCOMMON_VALUE_POOL_SIZE) {
        return 0u;
    }
    *out_offset = g_value_pool_used;
    pc_zero_bytes(&g_value_pool[g_value_pool_used], aligned);
    g_value_pool_used += aligned;
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Scratch buffer and reset exports                                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppcommon_get_scratch_ptr(void)
{
    return (uint32_t)(unsigned long)g_scratch;
}

WASM_EXPORT uint32_t pppcommon_get_scratch_size(void)
{
    return PPPCOMMON_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t pppcommon_get_password_magic(void)
{
    return PASSWORDMAGIC;
}

WASM_EXPORT uint32_t pppcommon_reset(void)
{
    uint32_t i;
    uint32_t j;
    for (i = 0u; i < PPPCOMMON_MAX_LISTS; i++) {
        g_lists[i].in_use = 0u;
        g_lists[i].capacity = 0u;
        for (j = 0u; j < PPPCOMMON_MAX_ATTRS; j++) {
            pc_init_attr_entry(&g_lists[i].attrs[j], RAAT_MINIMUM);
        }
    }
    pc_zero_bytes(g_value_pool, PPPCOMMON_VALUE_POOL_SIZE);
    g_value_pool_used = 0u;
    pc_zero_bytes(g_scratch, PPPCOMMON_SCRATCH_SIZE);
    return NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* hostwire.c: Big-endian wire <-> host conversions                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppcommon_host_to_wire16(uint32_t host_val, uint32_t wire_ptr)
{
    uint8_t *p = (uint8_t *)(unsigned long)wire_ptr;
    if (!p) {
        return ERROR_INVALID_PARAMETER;
    }
    p[0] = (uint8_t)((host_val >> 8) & 0xFFu);
    p[1] = (uint8_t)(host_val & 0xFFu);
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_host_to_wire16u(uint32_t host_val, uint32_t wire_ptr)
{
    return pppcommon_host_to_wire16(host_val, wire_ptr);
}

WASM_EXPORT uint32_t pppcommon_wire_to_host16(uint32_t wire_ptr)
{
    const uint8_t *p = (const uint8_t *)(unsigned long)wire_ptr;
    if (!p) {
        return 0u;
    }
    return ((uint32_t)p[0] << 8) + (uint32_t)p[1];
}

WASM_EXPORT uint32_t pppcommon_wire_to_host16u(uint32_t wire_ptr)
{
    return pppcommon_wire_to_host16(wire_ptr);
}

WASM_EXPORT uint32_t pppcommon_host_to_wire32(uint32_t host_val, uint32_t wire_ptr)
{
    uint8_t *p = (uint8_t *)(unsigned long)wire_ptr;
    if (!p) {
        return ERROR_INVALID_PARAMETER;
    }
    p[0] = (uint8_t)((host_val >> 24) & 0xFFu);
    p[1] = (uint8_t)((host_val >> 16) & 0xFFu);
    p[2] = (uint8_t)((host_val >> 8) & 0xFFu);
    p[3] = (uint8_t)(host_val & 0xFFu);
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_wire_to_host32(uint32_t wire_ptr)
{
    const uint8_t *p = (const uint8_t *)(unsigned long)wire_ptr;
    if (!p) {
        return 0u;
    }
    return ((uint32_t)p[0] << 24) +
           ((uint32_t)p[1] << 16) +
           ((uint32_t)p[2] << 8) +
           (uint32_t)p[3];
}

/* ------------------------------------------------------------------ */
/* pwutil.c: Password reverse + XOR obfuscation and wipe              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppcommon_reverse_string(uint32_t str_ptr)
{
    uint8_t *s = (uint8_t *)(unsigned long)str_ptr;
    uint32_t len;
    uint32_t i;
    uint32_t j;
    if (!s) {
        return 0u;
    }
    len = pc_strlen(s);
    if (len < 2u) {
        return str_ptr;
    }
    i = 0u;
    j = len - 1u;
    while (i < j) {
        uint8_t tmp = s[i];
        s[i] = s[j];
        s[j] = tmp;
        i++;
        j--;
    }
    return str_ptr;
}

WASM_EXPORT uint32_t pppcommon_encode_pw(uint32_t seed, uint32_t str_ptr)
{
    uint8_t *s = (uint8_t *)(unsigned long)str_ptr;
    uint8_t ch_seed = (uint8_t)(seed & 0xFFu);
    uint32_t i;
    if (!s) {
        return 0u;
    }
    pppcommon_reverse_string(str_ptr);
    for (i = 0u; s[i] != 0u; i++) {
        if (s[i] != ch_seed) {
            s[i] ^= ch_seed;
        }
    }
    return str_ptr;
}

WASM_EXPORT uint32_t pppcommon_decode_pw(uint32_t seed, uint32_t str_ptr)
{
    /* pwutil.c: DecodePw delegates directly to EncodePw. */
    return pppcommon_encode_pw(seed, str_ptr);
}

WASM_EXPORT uint32_t pppcommon_wipe_pw(uint32_t str_ptr)
{
    uint8_t *s = (uint8_t *)(unsigned long)str_ptr;
    uint32_t i = 0u;
    if (!s) {
        return 0u;
    }
    while (s[i] != 0u) {
        s[i] = 0u;
        i++;
    }
    return str_ptr;
}

/* ------------------------------------------------------------------ */
/* parambuf.c: Double-NUL terminated "key=value" parameter buffer     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppcommon_clear_param_buf(uint32_t buf_ptr, uint32_t buf_cap)
{
    uint8_t *buf = (uint8_t *)(unsigned long)buf_ptr;
    if (!buf || buf_cap < 2u) {
        return ERROR_INVALID_PARAMETER;
    }
    buf[0] = 0u;
    buf[1] = 0u;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_add_string_param(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t key_ptr,
    uint32_t val_ptr)
{
    uint8_t *buf = (uint8_t *)(unsigned long)buf_ptr;
    const uint8_t *key = (const uint8_t *)(unsigned long)key_ptr;
    const uint8_t *val = (const uint8_t *)(unsigned long)val_ptr;
    uint32_t pos = 0u;
    uint32_t key_len;
    uint32_t val_len;
    uint32_t needed;

    if (!buf || !key || buf_cap < 2u) {
        return ERROR_INVALID_PARAMETER;
    }

    while (pos < buf_cap) {
        uint32_t cb = pc_strlen(&buf[pos]);
        if (cb == 0u) {
            break;
        }
        pos += cb + 1u;
    }

    key_len = pc_strlen(key);
    val_len = val ? pc_strlen(val) : 0u;
    /* key + '=' + val + '\0' + trailing '\0' */
    needed = key_len + 1u + val_len + 2u;
    if (pos >= buf_cap || needed > buf_cap - pos) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    pc_copy_bytes(&buf[pos], key, key_len);
    pos += key_len;
    buf[pos++] = (uint8_t)'=';
    if (val_len > 0u) {
        pc_copy_bytes(&buf[pos], val, val_len);
        pos += val_len;
    }
    buf[pos++] = 0u;
    buf[pos] = 0u;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_add_flag_param(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t key_ptr,
    uint32_t value)
{
    uint8_t flag_str[2];
    flag_str[0] = value ? (uint8_t)'1' : (uint8_t)'0';
    flag_str[1] = 0u;
    return pppcommon_add_string_param(
        buf_ptr,
        buf_cap,
        key_ptr,
        (uint32_t)(unsigned long)flag_str);
}

WASM_EXPORT uint32_t pppcommon_add_long_param(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t key_ptr,
    uint32_t value)
{
    uint8_t num_str[34];
    pc_ltoa_dec((int32_t)value, num_str, 34u);
    return pppcommon_add_string_param(
        buf_ptr,
        buf_cap,
        key_ptr,
        (uint32_t)(unsigned long)num_str);
}

WASM_EXPORT uint32_t pppcommon_find_string_param(
    uint32_t buf_ptr,
    uint32_t key_ptr,
    uint32_t out_ptr,
    uint32_t out_cap)
{
    const uint8_t *buf = (const uint8_t *)(unsigned long)buf_ptr;
    const uint8_t *key = (const uint8_t *)(unsigned long)key_ptr;
    uint8_t *out = (uint8_t *)(unsigned long)out_ptr;
    uint32_t search_len;
    uint32_t pos = 0u;

    if (!buf || !key || !out || out_cap == 0u) {
        return 0u;
    }

    search_len = pc_strlen(key);
    while (1) {
        uint32_t cb = pc_strlen(&buf[pos]);
        uint32_t eq_pos = 0u;
        uint32_t found_eq = 0u;
        uint32_t i;

        if (cb == 0u) {
            break;
        }

        for (i = 0u; i < cb; i++) {
            if (buf[pos + i] == (uint8_t)'=') {
                eq_pos = i;
                found_eq = 1u;
                break;
            }
        }

        if (found_eq && eq_pos == search_len &&
            pc_strnicmp(&buf[pos], key, eq_pos) == 0) {
            uint32_t val_start = pos + eq_pos + 1u;
            uint32_t val_len = cb - (eq_pos + 1u);
            uint32_t copy_len = val_len;
            if (copy_len >= out_cap) {
                copy_len = out_cap - 1u;
            }
            pc_copy_bytes(out, &buf[val_start], copy_len);
            out[copy_len] = 0u;
            return 1u;
        }

        pos += cb + 1u;
    }

    return 0u;
}

WASM_EXPORT uint32_t pppcommon_find_flag_param(
    uint32_t buf_ptr,
    uint32_t key_ptr,
    uint32_t out_flag_ptr)
{
    uint8_t tmp[4];
    uint32_t *out_flag = (uint32_t *)(unsigned long)out_flag_ptr;
    if (!out_flag) {
        return 0u;
    }
    if (pppcommon_find_string_param(
            buf_ptr,
            key_ptr,
            (uint32_t)(unsigned long)tmp,
            4u)) {
        *out_flag = (tmp[0] == (uint8_t)'1') ? 1u : 0u;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t pppcommon_find_long_param(
    uint32_t buf_ptr,
    uint32_t key_ptr,
    uint32_t out_val_ptr)
{
    uint8_t tmp[34];
    int32_t *out_val = (int32_t *)(unsigned long)out_val_ptr;
    if (!out_val) {
        return 0u;
    }
    if (pppcommon_find_string_param(
            buf_ptr,
            key_ptr,
            (uint32_t)(unsigned long)tmp,
            34u)) {
        *out_val = pc_atol_dec(tmp);
        return 1u;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* attrib.c: RAS_AUTH_ATTRIBUTE list helpers                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppcommon_attr_is_pointer_type(uint32_t raa_type)
{
    /* Matches switch cases in attrib.c (RasAuthAttributeDestroy/Insert). */
    switch (raa_type) {
    case RAAT_USER_NAME:
    case RAAT_USER_PASSWORD:
    case RAAT_MD5_CHAP_PASSWORD:
    case RAAT_FILTER_ID:
    case RAAT_REPLY_MESSAGE:
    case RAAT_CALLBACK_NUMBER:
    case RAAT_CALLBACK_ID:
    case RAAT_FRAMED_ROUTE:
    case RAAT_STATE:
    case RAAT_CLASS:
    case RAAT_VENDOR_SPECIFIC:
    case RAAT_CALLED_STATION_ID:
    case RAAT_CALLING_STATION_ID:
    case RAAT_NAS_IDENTIFIER:
    case RAAT_PROXY_STATE:
    case RAAT_LOGIN_LAT_SERVICE:
    case RAAT_LOGIN_LAT_NODE:
    case RAAT_LOGIN_LAT_GROUP:
    case RAAT_FRAMED_APPLETALK_ZONE:
    case RAAT_ACCT_SESSION_ID:
    case RAAT_ACCT_MULTI_SESSION_ID:
    case RAAT_MD5_CHAP_CHALLENGE:
    case RAAT_LOGIN_LAT_PORT:
    case RAAT_TUNNEL_CLIENT_ENDPOINT:
    case RAAT_TUNNEL_SERVER_ENDPOINT:
    case RAAT_ARAP_PASSWORD:
    case RAAT_ARAP_FEATURES:
    case RAAT_ARAP_SECURITY_DATA:
    case RAAT_CONNECT_INFO:
    case RAAT_CONFIGURATION_TOKEN:
    case RAAT_EAP_MESSAGE:
    case RAAT_SIGNATURE:
    case RAAT_ARAP_CHALLENGE_RESPONSE:
    case RAAT_CERTIFICATE_OID:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t pppcommon_attr_create(uint32_t num_attrs)
{
    uint32_t h;
    uint32_t i;

    if (num_attrs >= PPPCOMMON_MAX_ATTRS) {
        return PPPCOMMON_INVALID_HANDLE;
    }

    for (h = 0u; h < PPPCOMMON_MAX_LISTS; h++) {
        if (!g_lists[h].in_use) {
            g_lists[h].in_use = 1u;
            g_lists[h].capacity = num_attrs;
            for (i = 0u; i < num_attrs; i++) {
                pc_init_attr_entry(&g_lists[h].attrs[i], RAAT_RESERVED);
            }
            pc_init_attr_entry(&g_lists[h].attrs[num_attrs], RAAT_MINIMUM);
            return h;
        }
    }

    return PPPCOMMON_INVALID_HANDLE;
}

WASM_EXPORT uint32_t pppcommon_attr_destroy(uint32_t handle)
{
    uint32_t i;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < g_lists[handle].capacity; i++) {
        ppp_attr_entry_t *e = &g_lists[handle].attrs[i];
        if (e->is_pointer && e->length > 0u &&
            e->value_or_offset + e->length <= PPPCOMMON_VALUE_POOL_SIZE) {
            /* attrib.c zeroes value memory before freeing. */
            pc_zero_bytes(&g_value_pool[e->value_or_offset], e->length);
        }
        pc_init_attr_entry(e, RAAT_MINIMUM);
    }
    pc_init_attr_entry(&g_lists[handle].attrs[g_lists[handle].capacity], RAAT_MINIMUM);
    g_lists[handle].in_use = 0u;
    g_lists[handle].capacity = 0u;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_attr_insert_value(
    uint32_t handle,
    uint32_t index,
    uint32_t raa_type,
    uint32_t length,
    uint32_t value)
{
    ppp_attr_entry_t *e;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (index >= g_lists[handle].capacity ||
        g_lists[handle].attrs[index].raa_type == RAAT_MINIMUM) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    if (pppcommon_attr_is_pointer_type(raa_type)) {
        return ERROR_INVALID_PARAMETER;
    }
    e = &g_lists[handle].attrs[index];
    e->raa_type = raa_type;
    e->length = length;
    e->value_or_offset = value;
    e->is_pointer = 0u;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_attr_insert_bytes(
    uint32_t handle,
    uint32_t index,
    uint32_t raa_type,
    uint32_t length,
    uint32_t src_ptr)
{
    ppp_attr_entry_t *e;
    uint32_t off = 0u;
    const uint8_t *src = (const uint8_t *)(unsigned long)src_ptr;

    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (index >= g_lists[handle].capacity ||
        g_lists[handle].attrs[index].raa_type == RAAT_MINIMUM) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    if (!pppcommon_attr_is_pointer_type(raa_type)) {
        return ERROR_INVALID_PARAMETER;
    }

    e = &g_lists[handle].attrs[index];
    if (src && length > 0u) {
        if (!pc_pool_alloc(length + 1u, &off)) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        pc_copy_bytes(&g_value_pool[off], src, length);
        e->value_or_offset = off;
        e->is_pointer = 1u;
    } else {
        e->value_or_offset = 0u;
        e->is_pointer = 0u;
    }
    e->raa_type = raa_type;
    e->length = length;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_attr_insert_vsa(
    uint32_t handle,
    uint32_t index,
    uint32_t vendor_id,
    uint32_t length,
    uint32_t src_ptr)
{
    ppp_attr_entry_t *e;
    uint32_t off = 0u;
    const uint8_t *src = (const uint8_t *)(unsigned long)src_ptr;

    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (index >= g_lists[handle].capacity ||
        g_lists[handle].attrs[index].raa_type == RAAT_MINIMUM) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    e = &g_lists[handle].attrs[index];
    if (src) {
        if (!pc_pool_alloc(length + 5u, &off)) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        pppcommon_host_to_wire32(vendor_id, (uint32_t)(unsigned long)&g_value_pool[off]);
        if (length > 0u) {
            pc_copy_bytes(&g_value_pool[off + 4u], src, length);
        }
        e->value_or_offset = off;
        e->length = length + 4u;
        e->is_pointer = 1u;
    } else {
        e->value_or_offset = 0u;
        e->length = 0u;
        e->is_pointer = 0u;
    }
    e->raa_type = RAAT_VENDOR_SPECIFIC;
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_attr_get_index(uint32_t handle, uint32_t raa_type)
{
    uint32_t i;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return PPPCOMMON_INVALID_HANDLE;
    }
    for (i = 0u; i < g_lists[handle].capacity; i++) {
        uint32_t t = g_lists[handle].attrs[i].raa_type;
        if (t == RAAT_MINIMUM) {
            break;
        }
        if (t == raa_type) {
            return i;
        }
    }
    return PPPCOMMON_INVALID_HANDLE;
}

WASM_EXPORT uint32_t pppcommon_attr_get_next_index(
    uint32_t handle,
    uint32_t start_after_index,
    uint32_t raa_type)
{
    uint32_t i;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return PPPCOMMON_INVALID_HANDLE;
    }
    for (i = start_after_index + 1u; i < g_lists[handle].capacity; i++) {
        uint32_t t = g_lists[handle].attrs[i].raa_type;
        if (t == RAAT_MINIMUM) {
            break;
        }
        if (t == raa_type) {
            return i;
        }
    }
    return PPPCOMMON_INVALID_HANDLE;
}

WASM_EXPORT uint32_t pppcommon_attr_get_vendor_specific(
    uint32_t handle,
    uint32_t vendor_id,
    uint32_t vendor_type)
{
    uint32_t idx;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return PPPCOMMON_INVALID_HANDLE;
    }
    idx = pppcommon_attr_get_index(handle, RAAT_VENDOR_SPECIFIC);
    while (idx != PPPCOMMON_INVALID_HANDLE) {
        const ppp_attr_entry_t *e = &g_lists[handle].attrs[idx];
        if (e->is_pointer && e->length >= 8u) {
            const uint8_t *val = &g_value_pool[e->value_or_offset];
            uint32_t vid = pppcommon_wire_to_host32((uint32_t)(unsigned long)val);
            if (vid == vendor_id && val[4] == (uint8_t)(vendor_type & 0xFFu)) {
                return idx;
            }
        }
        idx = pppcommon_attr_get_next_index(handle, idx, RAAT_VENDOR_SPECIFIC);
    }
    return PPPCOMMON_INVALID_HANDLE;
}

WASM_EXPORT uint32_t pppcommon_attr_get_type(uint32_t handle, uint32_t index)
{
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use ||
        index >= g_lists[handle].capacity) {
        return RAAT_MINIMUM;
    }
    return g_lists[handle].attrs[index].raa_type;
}

WASM_EXPORT uint32_t pppcommon_attr_get_length(uint32_t handle, uint32_t index)
{
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use ||
        index >= g_lists[handle].capacity) {
        return 0u;
    }
    return g_lists[handle].attrs[index].length;
}

WASM_EXPORT uint32_t pppcommon_attr_get_value(uint32_t handle, uint32_t index)
{
    const ppp_attr_entry_t *e;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use ||
        index >= g_lists[handle].capacity) {
        return 0u;
    }
    e = &g_lists[handle].attrs[index];
    if (e->is_pointer) {
        return (uint32_t)(unsigned long)&g_value_pool[e->value_or_offset];
    }
    return e->value_or_offset;
}

WASM_EXPORT uint32_t pppcommon_attr_copy_with_alloc(uint32_t src_handle, uint32_t extra_attrs)
{
    uint32_t dst_handle;
    uint32_t count = 0u;
    uint32_t i;

    if (src_handle == PPPCOMMON_INVALID_HANDLE) {
        return pppcommon_attr_create(extra_attrs);
    }
    if (src_handle >= PPPCOMMON_MAX_LISTS || !g_lists[src_handle].in_use) {
        return PPPCOMMON_INVALID_HANDLE;
    }

    for (i = 0u; i < g_lists[src_handle].capacity; i++) {
        if (g_lists[src_handle].attrs[i].raa_type == RAAT_MINIMUM) {
            break;
        }
        count++;
    }

    dst_handle = pppcommon_attr_create(count + extra_attrs);
    if (dst_handle == PPPCOMMON_INVALID_HANDLE) {
        return PPPCOMMON_INVALID_HANDLE;
    }

    for (i = 0u; i < count; i++) {
        const ppp_attr_entry_t *src = &g_lists[src_handle].attrs[i];
        uint32_t err;
        if (pppcommon_attr_is_pointer_type(src->raa_type)) {
            uint32_t ptr = src->is_pointer
                ? (uint32_t)(unsigned long)&g_value_pool[src->value_or_offset]
                : 0u;
            err = pppcommon_attr_insert_bytes(
                dst_handle,
                i + extra_attrs,
                src->raa_type,
                src->length,
                ptr);
        } else {
            err = pppcommon_attr_insert_value(
                dst_handle,
                i + extra_attrs,
                src->raa_type,
                src->length,
                src->value_or_offset);
        }
        if (err != NO_ERROR) {
            pppcommon_attr_destroy(dst_handle);
            return PPPCOMMON_INVALID_HANDLE;
        }
    }

    return dst_handle;
}

WASM_EXPORT uint32_t pppcommon_attr_copy(uint32_t src_handle)
{
    if (src_handle >= PPPCOMMON_MAX_LISTS || !g_lists[src_handle].in_use) {
        return PPPCOMMON_INVALID_HANDLE;
    }
    return pppcommon_attr_copy_with_alloc(src_handle, 0u);
}

WASM_EXPORT uint32_t pppcommon_attr_realloc(uint32_t handle, uint32_t new_num_attrs)
{
    uint32_t i;
    if (handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use ||
        new_num_attrs >= PPPCOMMON_MAX_ATTRS) {
        return ERROR_INVALID_PARAMETER;
    }
    if (new_num_attrs > g_lists[handle].capacity) {
        for (i = g_lists[handle].capacity; i < new_num_attrs; i++) {
            pc_init_attr_entry(&g_lists[handle].attrs[i], RAAT_RESERVED);
        }
    }
    g_lists[handle].capacity = new_num_attrs;
    pc_init_attr_entry(&g_lists[handle].attrs[new_num_attrs], RAAT_MINIMUM);
    return NO_ERROR;
}

WASM_EXPORT uint32_t pppcommon_attr_get_concat_string(
    uint32_t handle,
    uint32_t raa_type,
    uint32_t out_ptr,
    uint32_t out_cap)
{
    uint8_t *out = (uint8_t *)(unsigned long)out_ptr;
    uint32_t idx;
    uint32_t remaining;
    uint32_t written = 0u;

    if (!out || out_cap == 0u ||
        handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return 0u;
    }

    remaining = out_cap - 1u;
    if (remaining > MAX_STR_LENGTH) {
        remaining = MAX_STR_LENGTH;
    }

    idx = pppcommon_attr_get_index(handle, raa_type);
    while (idx != PPPCOMMON_INVALID_HANDLE && remaining > 0u) {
        const ppp_attr_entry_t *e = &g_lists[handle].attrs[idx];
        uint32_t to_copy = e->length;
        if (to_copy > remaining) {
            to_copy = remaining;
        }
        if (e->is_pointer && to_copy > 0u) {
            pc_copy_bytes(&out[written], &g_value_pool[e->value_or_offset], to_copy);
            written += to_copy;
            remaining -= to_copy;
        }
        idx = pppcommon_attr_get_next_index(handle, idx, raa_type);
    }

    out[written] = 0u;
    return written;
}

WASM_EXPORT uint32_t pppcommon_attr_get_concat_vendor_specific(
    uint32_t handle,
    uint32_t vendor_id,
    uint32_t vendor_type,
    uint32_t out_ptr,
    uint32_t out_cap)
{
    uint8_t *out = (uint8_t *)(unsigned long)out_ptr;
    uint32_t idx;
    uint32_t written = 0u;

    if (!out || out_cap == 0u ||
        handle >= PPPCOMMON_MAX_LISTS || !g_lists[handle].in_use) {
        return 0u;
    }

    idx = pppcommon_attr_get_index(handle, RAAT_VENDOR_SPECIFIC);
    while (idx != PPPCOMMON_INVALID_HANDLE) {
        const ppp_attr_entry_t *e = &g_lists[handle].attrs[idx];
        if (e->is_pointer && e->length >= 8u) {
            const uint8_t *val = &g_value_pool[e->value_or_offset];
            uint32_t vid = pppcommon_wire_to_host32((uint32_t)(unsigned long)val);
            if (vid == vendor_id && val[4] == (uint8_t)(vendor_type & 0xFFu)) {
                uint32_t vlen = (uint32_t)val[5];
                if (vlen >= 2u) {
                    uint32_t payload_len = vlen - 2u;
                    if (payload_len <= e->length - 6u &&
                        payload_len <= out_cap - written) {
                        pc_copy_bytes(&out[written], &val[6], payload_len);
                        written += payload_len;
                    }
                }
            }
        }
        idx = pppcommon_attr_get_next_index(handle, idx, RAAT_VENDOR_SPECIFIC);
    }

    return written;
}
