/*
 * NT 5.1 (Windows XP SP1) IAS RADIUS Protocol (net/ias/protocol/radius)
 * RFC 2865 packet/AVP codec, RFC 1321 MD5 authenticator helper (CHashMD5),
 * longest-prefix-match IPv4 CIDR client table (ClientTrie/SubNet), and
 * RADIUS attribute classifiers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/ias/protocol/radius/:
 *   - radpkt.h:
 *       PACKETTYPE: ACCESS_REQUEST (1), ACCESS_ACCEPT (2), ACCESS_REJECT (3),
 *       ACCOUNTING_REQUEST (4), ACCOUNTING_RESPONSE (5), ACCESS_CHALLENGE (11).
 *       Constants: MIN_PACKET_SIZE (20), MAX_PACKET_SIZE (4096),
 *       AUTHENTICATOR_SIZE (16), SIGNATURE_SIZE (16), MAX_PASSWORD_SIZE (253),
 *       MAX_ATTRIBUTE_LENGTH (253), MAX_VSA_ATTRIBUTE_LENGTH (247),
 *       ATTRIBUTE_HEADER_SIZE (2), PACKET_HEADER_SIZE (20).
 *       Attributes: USER_NAME_ATTRIB (1), USER_PASSWORD_ATTRIB (2),
 *       CHAP_PASSWORD_ATTRIB (3), NAS_IP_ADDRESS_ATTRIB (4), CLASS_ATTRIB (25),
 *       NAS_IDENTIFIER_ATTRIB (32), PROXY_STATE_ATTRIB (33),
 *       ACCT_STATUS_TYPE_ATTRIB (40), ACCT_SESSION_ID_ATTRIB (44),
 *       TUNNEL_PASSWORD_ATTRIB (69), EAP_MESSAGE_ATTRIB (79),
 *       SIGNATURE_ATTRIB (80).
 *   - radutil.h / radutil.cpp:
 *       RadiusUtil::decode / getEncodedSize / encode, big-endian 32-bit wire
 *       extraction (IASExtractDWORD) and IASTYPE mapping.
 *   - client.h:
 *       CClient fields: Address (ipAddress, width), m_dwSecretSize,
 *       m_bSignatureCheck, m_lVendorType, MAX_SECRET_SIZE (255).
 *   - clientstrie.h / clientstrie.cpp:
 *       SubNet mask and membership calculation (width == 0 -> mask 0,
 *       width >= 32 -> mask 0xFFFFFFFF, else 0xFFFFFFFF << (32 - width)),
 *       ClientTrie::Find longest-prefix match semantics.
 *   - hashmd5.cpp:
 *       CHashMD5::HashIt MD5 authenticator hashing over packet fields and
 *       shared secret.
 *   - packetio.h:
 *       CPacketIo enable/disable processing state model.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from radpkt.h --- */
#define RADIUS_ACCESS_REQUEST      1u
#define RADIUS_ACCESS_ACCEPT       2u
#define RADIUS_ACCESS_REJECT       3u
#define RADIUS_ACCOUNTING_REQUEST  4u
#define RADIUS_ACCOUNTING_RESPONSE 5u
#define RADIUS_ACCESS_CHALLENGE    11u

#define RADIUS_MIN_PACKET_SIZE       20u
#define RADIUS_MAX_PACKET_SIZE       4096u
#define RADIUS_PACKET_HEADER_SIZE    20u
#define RADIUS_ATTRIBUTE_HEADER_SIZE 2u
#define RADIUS_AUTHENTICATOR_SIZE    16u
#define RADIUS_SIGNATURE_SIZE        16u
#define RADIUS_MAX_ATTRIBUTE_LENGTH  253u
#define RADIUS_MAX_VSA_ATTR_LENGTH   247u
#define RADIUS_MAX_PACKET_TYPE       11u
#define RADIUS_MAX_ATTRIBUTE_TYPE    255u

/* Standard RFC 2865 / RFC 2866 / radpkt.h attribute types */
#define RADIUS_ATTR_USER_NAME          1u
#define RADIUS_ATTR_USER_PASSWORD      2u
#define RADIUS_ATTR_CHAP_PASSWORD      3u
#define RADIUS_ATTR_NAS_IP_ADDRESS     4u
#define RADIUS_ATTR_SERVICE_TYPE       6u
#define RADIUS_ATTR_FRAMED_IP_ADDRESS  8u
#define RADIUS_ATTR_CLASS              25u
#define RADIUS_ATTR_VENDOR_SPECIFIC    26u
#define RADIUS_ATTR_SESSION_TIMEOUT    27u
#define RADIUS_ATTR_CALLED_STATION_ID  30u
#define RADIUS_ATTR_CALLING_STATION_ID 31u
#define RADIUS_ATTR_NAS_IDENTIFIER     32u
#define RADIUS_ATTR_PROXY_STATE        33u
#define RADIUS_ATTR_ACCT_STATUS_TYPE   40u
#define RADIUS_ATTR_ACCT_SESSION_ID    44u
#define RADIUS_ATTR_ACCT_TERM_CAUSE    49u
#define RADIUS_ATTR_TUNNEL_PASSWORD    69u
#define RADIUS_ATTR_EAP_MESSAGE        79u
#define RADIUS_ATTR_SIGNATURE          80u

/* IASTYPE-inspired value format classes (radutil.cpp) */
#define RADIUS_VAL_FMT_UNKNOWN   0u
#define RADIUS_VAL_FMT_STRING    1u
#define RADIUS_VAL_FMT_INTEGER   2u
#define RADIUS_VAL_FMT_INET_ADDR 3u
#define RADIUS_VAL_FMT_OCTETS    4u

/* Packet code categories */
#define RADIUS_CODE_CAT_INVALID    0u
#define RADIUS_CODE_CAT_ACCESS     1u
#define RADIUS_CODE_CAT_ACCOUNTING 2u
#define RADIUS_CODE_CAT_CHALLENGE  3u

/* Client table limits (modeled on client.h / clientstrie.h) */
#define RADIUS_MAX_CLIENTS        32u
#define RADIUS_CLIENT_SECRET_CAP  64u

/* Packet I/O processing state (modeled on packetio.h CPacketIo) */
static uint32_t g_io_enabled = 1u;

/* Static buffers to keep wasm32 stack usage minimal (64 KiB stack limit) */
static uint8_t g_pkt_buf[RADIUS_MAX_PACKET_SIZE];
static uint32_t g_pkt_len = 0u;
static uint8_t g_scratch_buf[RADIUS_MAX_PACKET_SIZE];
static uint8_t g_auth_out[RADIUS_AUTHENTICATOR_SIZE];
static uint8_t g_md5_digest[RADIUS_AUTHENTICATOR_SIZE];
static uint8_t g_md5_block[64];
static uint8_t g_md5_pad[64];

/* AVP walker state */
static uint32_t g_walk_pos = RADIUS_PACKET_HEADER_SIZE;
static uint32_t g_walk_end = RADIUS_PACKET_HEADER_SIZE;
static uint32_t g_walk_cur_type = 0u;
static uint32_t g_walk_cur_len = 0u;
static uint32_t g_walk_cur_val_off = 0u;
static uint32_t g_walk_cur_val_len = 0u;

/* Decoded header state */
static uint32_t g_hdr_code = 0u;
static uint32_t g_hdr_id = 0u;
static uint32_t g_hdr_len = 0u;
static uint8_t  g_hdr_auth[RADIUS_AUTHENTICATOR_SIZE];

/* Decoded VSA state */
static uint32_t g_vsa_vendor_id = 0u;
static uint32_t g_vsa_data_off = 0u;
static uint32_t g_vsa_data_len = 0u;
static uint32_t g_vsa_sub_type = 0u;
static uint32_t g_vsa_sub_len = 0u;

/* Client entry table (modeled on CClient + ClientTrie) */
typedef struct RadiusClientEntry {
    uint32_t in_use;
    uint32_t ip;          /* host-order IPv4, masked by subnet mask */
    uint32_t prefix_len;  /* 0..32 */
    uint32_t mask;        /* host-order subnet mask */
    uint32_t vendor;      /* CClient::m_lVendorType */
    uint32_t id;          /* caller-supplied client identifier */
    uint32_t need_sig;    /* CClient::m_bSignatureCheck */
    uint32_t secret_len;  /* CClient::m_dwSecretSize */
    uint8_t  secret[RADIUS_CLIENT_SECRET_CAP];
} RadiusClientEntry;

static RadiusClientEntry g_clients[RADIUS_MAX_CLIENTS];

/* --- Freestanding byte helpers (avoid libc memset/memcpy imports) --- */
static void rad_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void rad_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t rad_eq_ct(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t diff = 0u;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1u : 0u;
}

static uint16_t rad_read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void rad_write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t rad_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void rad_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* --- Buffer accessors for JS/WASM linear memory callers --- */
WASM_EXPORT uint32_t radius_get_pkt_buf(void) {
    return (uint32_t)(uintptr_t)g_pkt_buf;
}

WASM_EXPORT uint32_t radius_get_pkt_len(void) {
    return g_pkt_len;
}

WASM_EXPORT uint32_t radius_get_scratch_buf(void) {
    return (uint32_t)(uintptr_t)g_scratch_buf;
}

WASM_EXPORT uint32_t radius_get_auth_out_buf(void) {
    return (uint32_t)(uintptr_t)g_auth_out;
}

WASM_EXPORT uint32_t radius_get_md5_buf(void) {
    return (uint32_t)(uintptr_t)g_md5_digest;
}

WASM_EXPORT uint32_t radius_get_hdr_auth_buf(void) {
    return (uint32_t)(uintptr_t)g_hdr_auth;
}

/* --- Packet I/O state (packetio.h CPacketIo) --- */
WASM_EXPORT uint32_t radius_io_enable(void) {
    g_io_enabled = 1u;
    return 1u;
}

WASM_EXPORT uint32_t radius_io_disable(void) {
    g_io_enabled = 0u;
    return 0u;
}

WASM_EXPORT uint32_t radius_io_is_enabled(void) {
    return g_io_enabled;
}

/* --- Classifiers --- */
WASM_EXPORT uint32_t radius_is_valid_code(uint32_t code) {
    switch (code & 0xFFu) {
        case RADIUS_ACCESS_REQUEST:
        case RADIUS_ACCESS_ACCEPT:
        case RADIUS_ACCESS_REJECT:
        case RADIUS_ACCOUNTING_REQUEST:
        case RADIUS_ACCOUNTING_RESPONSE:
        case RADIUS_ACCESS_CHALLENGE:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t radius_classify_code(uint32_t code) {
    switch (code & 0xFFu) {
        case RADIUS_ACCESS_REQUEST:
        case RADIUS_ACCESS_ACCEPT:
        case RADIUS_ACCESS_REJECT:
            return RADIUS_CODE_CAT_ACCESS;
        case RADIUS_ACCOUNTING_REQUEST:
        case RADIUS_ACCOUNTING_RESPONSE:
            return RADIUS_CODE_CAT_ACCOUNTING;
        case RADIUS_ACCESS_CHALLENGE:
            return RADIUS_CODE_CAT_CHALLENGE;
        default:
            return RADIUS_CODE_CAT_INVALID;
    }
}

/*
 * RFC 2866 Accounting-Status-Type (Attribute 40 / ACCT_STATUS_TYPE_ATTRIB):
 *   1 = Start, 2 = Stop, 3 = Interim-Update, 7 = Accounting-On, 8 = Accounting-Off
 * Returns 1..5 for recognized statuses, 0 otherwise.
 */
WASM_EXPORT uint32_t radius_classify_acct_status(uint32_t status) {
    switch (status) {
        case 1u: return 1u; /* Start */
        case 2u: return 2u; /* Stop */
        case 3u: return 3u; /* Interim-Update */
        case 7u: return 4u; /* Accounting-On */
        case 8u: return 5u; /* Accounting-Off */
        default: return 0u;
    }
}

/*
 * RFC 2866 Acct-Terminate-Cause (Attribute 49):
 *   1..18 defined.
 * Returns:
 *   0 = unknown/invalid
 *   1 = user-initiated (1 User Request, 2 Lost Carrier, 18 Host Request)
 *   2 = network/service failure (3 Lost Service, 4 Idle Timeout, 8 Port Error,
 *       9 NAS Error, 10 NAS Request, 16 Callback)
 *   3 = session/limit (5 Session Timeout, 6 Admin Reset, 14 Port Suspended,
 *       15 Service Unavailable, 17 User Error)
 *   4 = nas/admin (7 Admin Reboot, 11 NAS Reboot, 12 Port Unneeded,
 *       13 Port Preempted)
 */
WASM_EXPORT uint32_t radius_classify_term_cause(uint32_t cause) {
    switch (cause) {
        case 1u:
        case 2u:
        case 18u:
            return 1u;
        case 3u:
        case 4u:
        case 8u:
        case 9u:
        case 10u:
        case 16u:
            return 2u;
        case 5u:
        case 6u:
        case 14u:
        case 15u:
        case 17u:
            return 3u;
        case 7u:
        case 11u:
        case 12u:
        case 13u:
            return 4u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t radius_is_valid_term_cause(uint32_t cause) {
    return (cause >= 1u && cause <= 18u) ? 1u : 0u;
}

/*
 * RFC 2865 Service-Type (Attribute 6):
 *   1=Login, 2=Framed, 3=Callback Login, 4=Callback Framed, 5=Outbound,
 *   6=Administrative, 7=NAS Prompt, 8=Authenticate Only,
 *   9=Callback NAS Prompt, 10=Call Check, 11=Callback Administrative.
 * Returns:
 *   0 = unknown/invalid
 *   1 = login/interactive (1, 7, 10, 11)
 *   2 = framed (2)
 *   3 = callback (3, 4, 9)
 *   4 = outbound (5)
 *   5 = admin (6)
 *   6 = authenticate-only (8)
 */
WASM_EXPORT uint32_t radius_classify_service_type(uint32_t svc) {
    switch (svc) {
        case 1u:
        case 7u:
        case 10u:
        case 11u:
            return 1u;
        case 2u:
            return 2u;
        case 3u:
        case 4u:
        case 9u:
            return 3u;
        case 5u:
            return 4u;
        case 6u:
            return 5u;
        case 8u:
            return 6u;
        default:
            return 0u;
    }
}

/* Attribute wire format classifier modeled on radutil.cpp IASTYPE */
WASM_EXPORT uint32_t radius_classify_attr_type(uint32_t attr_type) {
    switch (attr_type & 0xFFu) {
        case RADIUS_ATTR_USER_NAME:
        case RADIUS_ATTR_CALLED_STATION_ID:
        case RADIUS_ATTR_CALLING_STATION_ID:
        case RADIUS_ATTR_NAS_IDENTIFIER:
        case RADIUS_ATTR_ACCT_SESSION_ID:
            return RADIUS_VAL_FMT_STRING;
        case RADIUS_ATTR_SERVICE_TYPE:
        case RADIUS_ATTR_SESSION_TIMEOUT:
        case RADIUS_ATTR_ACCT_STATUS_TYPE:
        case RADIUS_ATTR_ACCT_TERM_CAUSE:
            return RADIUS_VAL_FMT_INTEGER;
        case RADIUS_ATTR_NAS_IP_ADDRESS:
        case RADIUS_ATTR_FRAMED_IP_ADDRESS:
            return RADIUS_VAL_FMT_INET_ADDR;
        case RADIUS_ATTR_USER_PASSWORD:
        case RADIUS_ATTR_CHAP_PASSWORD:
        case RADIUS_ATTR_CLASS:
        case RADIUS_ATTR_VENDOR_SPECIFIC:
        case RADIUS_ATTR_PROXY_STATE:
        case RADIUS_ATTR_TUNNEL_PASSWORD:
        case RADIUS_ATTR_EAP_MESSAGE:
        case RADIUS_ATTR_SIGNATURE:
            return RADIUS_VAL_FMT_OCTETS;
        default:
            return RADIUS_VAL_FMT_UNKNOWN;
    }
}

/* --- RFC 2865 20-byte RADIUS packet header encode/decode/validate --- */
WASM_EXPORT uint32_t radius_pkt_init(uint32_t code, uint32_t identifier, uint32_t auth_ptr) {
    uint32_t c = code & 0xFFu;
    if (!radius_is_valid_code(c)) {
        return 0u;
    }
    rad_zero(g_pkt_buf, RADIUS_PACKET_HEADER_SIZE);
    g_pkt_buf[0] = (uint8_t)c;
    g_pkt_buf[1] = (uint8_t)(identifier & 0xFFu);
    rad_write_be16(&g_pkt_buf[2], (uint16_t)RADIUS_PACKET_HEADER_SIZE);
    if (auth_ptr != 0u) {
        rad_copy(&g_pkt_buf[4], (const uint8_t *)(uintptr_t)auth_ptr, RADIUS_AUTHENTICATOR_SIZE);
    }
    g_pkt_len = RADIUS_PACKET_HEADER_SIZE;
    return RADIUS_PACKET_HEADER_SIZE;
}

WASM_EXPORT uint32_t radius_pkt_set_auth(uint32_t auth_ptr) {
    if (g_pkt_len < RADIUS_PACKET_HEADER_SIZE || auth_ptr == 0u) {
        return 0u;
    }
    rad_copy(&g_pkt_buf[4], (const uint8_t *)(uintptr_t)auth_ptr, RADIUS_AUTHENTICATOR_SIZE);
    return 1u;
}

WASM_EXPORT uint32_t radius_pkt_finalize(void) {
    if (g_pkt_len < RADIUS_MIN_PACKET_SIZE || g_pkt_len > RADIUS_MAX_PACKET_SIZE) {
        return 0u;
    }
    rad_write_be16(&g_pkt_buf[2], (uint16_t)g_pkt_len);
    return g_pkt_len;
}

WASM_EXPORT uint32_t radius_pkt_validate_header(uint32_t buf_ptr, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t code;
    uint32_t pkt_len;

    if (buf_ptr == 0u || buf_len < RADIUS_MIN_PACKET_SIZE) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    code = (uint32_t)p[0];
    if (!radius_is_valid_code(code)) {
        return 0u;
    }
    pkt_len = (uint32_t)rad_read_be16(&p[2]);
    if (pkt_len < RADIUS_MIN_PACKET_SIZE || pkt_len > RADIUS_MAX_PACKET_SIZE) {
        return 0u;
    }
    if (pkt_len > buf_len) {
        return 0u;
    }
    return pkt_len;
}

WASM_EXPORT uint32_t radius_pkt_decode_header(uint32_t buf_ptr, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t pkt_len = radius_pkt_validate_header(buf_ptr, buf_len);
    if (pkt_len == 0u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    g_hdr_code = (uint32_t)p[0];
    g_hdr_id = (uint32_t)p[1];
    g_hdr_len = pkt_len;
    rad_copy(g_hdr_auth, &p[4], RADIUS_AUTHENTICATOR_SIZE);
    return 1u;
}

WASM_EXPORT uint32_t radius_pkt_get_hdr_code(void) { return g_hdr_code; }
WASM_EXPORT uint32_t radius_pkt_get_hdr_id(void)   { return g_hdr_id; }
WASM_EXPORT uint32_t radius_pkt_get_hdr_len(void)  { return g_hdr_len; }

/* --- RADIUS AVP builder --- */
WASM_EXPORT uint32_t radius_avp_append(uint32_t type, uint32_t val_ptr, uint32_t val_len) {
    uint32_t attr_len;
    if (g_pkt_len < RADIUS_PACKET_HEADER_SIZE) {
        return 0u;
    }
    if (val_len > RADIUS_MAX_ATTRIBUTE_LENGTH) {
        return 0u;
    }
    attr_len = RADIUS_ATTRIBUTE_HEADER_SIZE + val_len;
    if (g_pkt_len + attr_len > RADIUS_MAX_PACKET_SIZE) {
        return 0u;
    }
    g_pkt_buf[g_pkt_len] = (uint8_t)(type & 0xFFu);
    g_pkt_buf[g_pkt_len + 1u] = (uint8_t)attr_len;
    if (val_len > 0u) {
        if (val_ptr == 0u) {
            return 0u;
        }
        rad_copy(&g_pkt_buf[g_pkt_len + 2u], (const uint8_t *)(uintptr_t)val_ptr, val_len);
    }
    g_pkt_len += attr_len;
    rad_write_be16(&g_pkt_buf[2], (uint16_t)g_pkt_len);
    return g_pkt_len;
}

WASM_EXPORT uint32_t radius_avp_append_u32(uint32_t type, uint32_t val_host) {
    uint8_t tmp[4];
    rad_write_be32(tmp, val_host);
    return radius_avp_append(type, (uint32_t)(uintptr_t)tmp, 4u);
}

/*
 * Append Vendor-Specific Attribute (Type 26):
 *   Type(1) = 26, Length(1) = 2 + 4 + data_len, Vendor-Id(4 BE), Vendor-Data(data_len).
 * RFC 2865 max Vendor-Data length when sub-AVP header (2B) is present is
 * MAX_VSA_ATTRIBUTE_LENGTH (247) in radpkt.h; raw VSA value cap is 249.
 */
WASM_EXPORT uint32_t radius_avp_append_vsa(uint32_t vendor_id, uint32_t data_ptr, uint32_t data_len) {
    uint32_t attr_len;
    if (g_pkt_len < RADIUS_PACKET_HEADER_SIZE) {
        return 0u;
    }
    if (data_len > (RADIUS_MAX_ATTRIBUTE_LENGTH - 4u)) {
        return 0u;
    }
    attr_len = RADIUS_ATTRIBUTE_HEADER_SIZE + 4u + data_len;
    if (g_pkt_len + attr_len > RADIUS_MAX_PACKET_SIZE) {
        return 0u;
    }
    g_pkt_buf[g_pkt_len] = (uint8_t)RADIUS_ATTR_VENDOR_SPECIFIC;
    g_pkt_buf[g_pkt_len + 1u] = (uint8_t)attr_len;
    rad_write_be32(&g_pkt_buf[g_pkt_len + 2u], vendor_id);
    if (data_len > 0u) {
        if (data_ptr == 0u) {
            return 0u;
        }
        rad_copy(&g_pkt_buf[g_pkt_len + 6u], (const uint8_t *)(uintptr_t)data_ptr, data_len);
    }
    g_pkt_len += attr_len;
    rad_write_be16(&g_pkt_buf[2], (uint16_t)g_pkt_len);
    return g_pkt_len;
}

/* Append RFC 2865 sub-TLV style VSA: Vendor-Id(4 BE) + VType(1) + VLen(1) + Value */
WASM_EXPORT uint32_t radius_avp_append_vsa_sub(
    uint32_t vendor_id,
    uint32_t vendor_type,
    uint32_t data_ptr,
    uint32_t data_len
) {
    uint32_t sub_len;
    uint32_t attr_len;
    if (g_pkt_len < RADIUS_PACKET_HEADER_SIZE) {
        return 0u;
    }
    if (data_len > RADIUS_MAX_VSA_ATTR_LENGTH) {
        return 0u;
    }
    sub_len = 2u + data_len;
    attr_len = RADIUS_ATTRIBUTE_HEADER_SIZE + 4u + sub_len;
    if (g_pkt_len + attr_len > RADIUS_MAX_PACKET_SIZE) {
        return 0u;
    }
    g_pkt_buf[g_pkt_len] = (uint8_t)RADIUS_ATTR_VENDOR_SPECIFIC;
    g_pkt_buf[g_pkt_len + 1u] = (uint8_t)attr_len;
    rad_write_be32(&g_pkt_buf[g_pkt_len + 2u], vendor_id);
    g_pkt_buf[g_pkt_len + 6u] = (uint8_t)(vendor_type & 0xFFu);
    g_pkt_buf[g_pkt_len + 7u] = (uint8_t)sub_len;
    if (data_len > 0u) {
        if (data_ptr == 0u) {
            return 0u;
        }
        rad_copy(&g_pkt_buf[g_pkt_len + 8u], (const uint8_t *)(uintptr_t)data_ptr, data_len);
    }
    g_pkt_len += attr_len;
    rad_write_be16(&g_pkt_buf[2], (uint16_t)g_pkt_len);
    return g_pkt_len;
}

/* --- RADIUS AVP walker & validator --- */
WASM_EXPORT uint32_t radius_avp_walk_init(uint32_t buf_ptr, uint32_t buf_len) {
    uint32_t pkt_len = radius_pkt_validate_header(buf_ptr, buf_len);
    if (pkt_len == 0u) {
        g_walk_pos = RADIUS_PACKET_HEADER_SIZE;
        g_walk_end = RADIUS_PACKET_HEADER_SIZE;
        return 0u;
    }
    g_walk_pos = RADIUS_PACKET_HEADER_SIZE;
    g_walk_end = pkt_len;
    g_walk_cur_type = 0u;
    g_walk_cur_len = 0u;
    g_walk_cur_val_off = 0u;
    g_walk_cur_val_len = 0u;
    return pkt_len;
}

WASM_EXPORT uint32_t radius_avp_walk_next(uint32_t buf_ptr) {
    const uint8_t *p;
    uint32_t alen;

    if (buf_ptr == 0u || g_walk_pos >= g_walk_end) {
        return 0u;
    }
    if (g_walk_end - g_walk_pos < RADIUS_ATTRIBUTE_HEADER_SIZE) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    alen = (uint32_t)p[g_walk_pos + 1u];
    if (alen < RADIUS_ATTRIBUTE_HEADER_SIZE || alen > (g_walk_end - g_walk_pos)) {
        return 0u;
    }
    g_walk_cur_type = (uint32_t)p[g_walk_pos];
    g_walk_cur_len = alen;
    g_walk_cur_val_off = g_walk_pos + RADIUS_ATTRIBUTE_HEADER_SIZE;
    g_walk_cur_val_len = alen - RADIUS_ATTRIBUTE_HEADER_SIZE;
    g_walk_pos += alen;
    return 1u;
}

WASM_EXPORT uint32_t radius_avp_cur_type(void)    { return g_walk_cur_type; }
WASM_EXPORT uint32_t radius_avp_cur_len(void)     { return g_walk_cur_len; }
WASM_EXPORT uint32_t radius_avp_cur_val_off(void) { return g_walk_cur_val_off; }
WASM_EXPORT uint32_t radius_avp_cur_val_len(void) { return g_walk_cur_val_len; }

WASM_EXPORT uint32_t radius_pkt_validate_full(uint32_t buf_ptr, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t pkt_len = radius_pkt_validate_header(buf_ptr, buf_len);
    uint32_t pos;
    uint32_t alen;

    if (pkt_len == 0u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    pos = RADIUS_PACKET_HEADER_SIZE;
    while (pos < pkt_len) {
        if (pkt_len - pos < RADIUS_ATTRIBUTE_HEADER_SIZE) {
            return 0u;
        }
        alen = (uint32_t)p[pos + 1u];
        if (alen < RADIUS_ATTRIBUTE_HEADER_SIZE || alen > (pkt_len - pos)) {
            return 0u;
        }
        pos += alen;
    }
    return pkt_len;
}

WASM_EXPORT uint32_t radius_avp_count(uint32_t buf_ptr, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t pkt_len = radius_pkt_validate_header(buf_ptr, buf_len);
    uint32_t pos;
    uint32_t alen;
    uint32_t count = 0u;

    if (pkt_len == 0u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    pos = RADIUS_PACKET_HEADER_SIZE;
    while (pos < pkt_len) {
        if (pkt_len - pos < RADIUS_ATTRIBUTE_HEADER_SIZE) {
            return 0u;
        }
        alen = (uint32_t)p[pos + 1u];
        if (alen < RADIUS_ATTRIBUTE_HEADER_SIZE || alen > (pkt_len - pos)) {
            return 0u;
        }
        count++;
        pos += alen;
    }
    return count;
}

/*
 * Find the first AVP of target_type in packet.
 * Returns 1 if found and updates g_walk_cur_* fields, 0 otherwise.
 */
WASM_EXPORT uint32_t radius_avp_find(uint32_t buf_ptr, uint32_t buf_len, uint32_t target_type) {
    uint32_t t = target_type & 0xFFu;
    if (radius_avp_walk_init(buf_ptr, buf_len) == 0u) {
        return 0u;
    }
    while (radius_avp_walk_next(buf_ptr) != 0u) {
        if (g_walk_cur_type == t) {
            return 1u;
        }
    }
    return 0u;
}

/* Read big-endian 32-bit integer value from a 4-byte AVP value at offset */
WASM_EXPORT uint32_t radius_avp_read_u32(uint32_t buf_ptr, uint32_t val_off, uint32_t val_len) {
    const uint8_t *p;
    if (buf_ptr == 0u || val_len != 4u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    return rad_read_be32(&p[val_off]);
}

/*
 * Decode a VSA value starting at buf_ptr + val_off of length val_len.
 * Expects at least 4 bytes for the big-endian Vendor-Id.
 * Returns 1 on success, 0 on error.
 */
WASM_EXPORT uint32_t radius_avp_decode_vsa(uint32_t buf_ptr, uint32_t val_off, uint32_t val_len) {
    const uint8_t *p;
    if (buf_ptr == 0u || val_len < 4u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)buf_ptr;
    g_vsa_vendor_id = rad_read_be32(&p[val_off]);
    g_vsa_data_off = val_off + 4u;
    g_vsa_data_len = val_len - 4u;
    g_vsa_sub_type = 0u;
    g_vsa_sub_len = 0u;
    if (g_vsa_data_len >= 2u) {
        uint32_t slen = (uint32_t)p[g_vsa_data_off + 1u];
        if (slen >= 2u && slen <= g_vsa_data_len) {
            g_vsa_sub_type = (uint32_t)p[g_vsa_data_off];
            g_vsa_sub_len = slen;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t radius_vsa_get_vendor_id(void) { return g_vsa_vendor_id; }
WASM_EXPORT uint32_t radius_vsa_get_data_off(void)  { return g_vsa_data_off; }
WASM_EXPORT uint32_t radius_vsa_get_data_len(void)  { return g_vsa_data_len; }
WASM_EXPORT uint32_t radius_vsa_get_sub_type(void)  { return g_vsa_sub_type; }
WASM_EXPORT uint32_t radius_vsa_get_sub_len(void)   { return g_vsa_sub_len; }

/* --- Freestanding RFC 1321 MD5 (models hashmd5.cpp CHashMD5) --- */
typedef struct RadMd5Ctx {
    uint32_t state[4];
    uint32_t count_lo; /* bits mod 2^32 */
    uint32_t count_hi; /* bits >> 32 */
    uint32_t buf_len;
} RadMd5Ctx;

static RadMd5Ctx g_md5_ctx;

static uint32_t md5_rotl(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

static uint32_t rad_read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void rad_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static const uint32_t g_md5_k[64] = {
    0xd76aa478u, 0xe8c7b756u, 0x242070dbu, 0xc1bdceeeu,
    0xf57c0fafu, 0x4787c62au, 0xa8304613u, 0xfd469501u,
    0x698098d8u, 0x8b44f7afu, 0xffff5bb1u, 0x895cd7beu,
    0x6b901122u, 0xfd987193u, 0xa679438eu, 0x49b40821u,
    0xf61e2562u, 0xc040b340u, 0x265e5a51u, 0xe9b6c7aau,
    0xd62f105du, 0x02441453u, 0xd8a1e681u, 0xe7d3fbc8u,
    0x21e1cde6u, 0xc33707d6u, 0xf4d50d87u, 0x455a14edu,
    0xa9e3e905u, 0xfcefa3f8u, 0x676f02d9u, 0x8d2a4c8au,
    0xfffa3942u, 0x8771f681u, 0x6d9d6122u, 0xfde5380cu,
    0xa4beea44u, 0x4bdecfa9u, 0xf6bb4b60u, 0xbebfbc70u,
    0x289b7ec6u, 0xeaa127fau, 0xd4ef3085u, 0x04881d05u,
    0xd9d4d039u, 0xe6db99e5u, 0x1fa27cf8u, 0xc4ac5665u,
    0xf4292244u, 0x432aff97u, 0xab9423a7u, 0xfc93a039u,
    0x655b59c3u, 0x8f0ccc92u, 0xffeff47du, 0x85845dd1u,
    0x6fa87e4fu, 0xfe2ce6e0u, 0xa3014314u, 0x4e0811a1u,
    0xf7537e82u, 0xbd3af235u, 0x2ad7d2bbu, 0xeb86d391u
};

static const uint8_t g_md5_s[64] = {
    7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,
    5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,
    4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,
    6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u
};

static uint32_t g_md5_m[16];

static void md5_transform(const uint8_t *block) {
    uint32_t a = g_md5_ctx.state[0];
    uint32_t b = g_md5_ctx.state[1];
    uint32_t c = g_md5_ctx.state[2];
    uint32_t d = g_md5_ctx.state[3];
    uint32_t i;

    for (i = 0u; i < 16u; i++) {
        g_md5_m[i] = rad_read_le32(&block[i * 4u]);
    }
    for (i = 0u; i < 64u; i++) {
        uint32_t f;
        uint32_t g;
        uint32_t tmp;
        if (i < 16u) {
            f = (b & c) | ((~b) & d);
            g = i;
        } else if (i < 32u) {
            f = (d & b) | ((~d) & c);
            g = (5u * i + 1u) & 15u;
        } else if (i < 48u) {
            f = b ^ c ^ d;
            g = (3u * i + 5u) & 15u;
        } else {
            f = c ^ (b | (~d));
            g = (7u * i) & 15u;
        }
        tmp = d;
        d = c;
        c = b;
        b = b + md5_rotl(a + f + g_md5_k[i] + g_md5_m[g], (uint32_t)g_md5_s[i]);
        a = tmp;
    }

    g_md5_ctx.state[0] += a;
    g_md5_ctx.state[1] += b;
    g_md5_ctx.state[2] += c;
    g_md5_ctx.state[3] += d;
}

static void md5_init(void) {
    g_md5_ctx.state[0] = 0x67452301u;
    g_md5_ctx.state[1] = 0xefcdab89u;
    g_md5_ctx.state[2] = 0x98badcfeu;
    g_md5_ctx.state[3] = 0x10325476u;
    g_md5_ctx.count_lo = 0u;
    g_md5_ctx.count_hi = 0u;
    g_md5_ctx.buf_len = 0u;
}

static void md5_update(const uint8_t *data, uint32_t len) {
    uint32_t i;
    uint32_t add_lo = len << 3;
    uint32_t add_hi = len >> 29;
    uint32_t old_lo = g_md5_ctx.count_lo;

    g_md5_ctx.count_lo = old_lo + add_lo;
    if (g_md5_ctx.count_lo < old_lo) {
        g_md5_ctx.count_hi += 1u;
    }
    g_md5_ctx.count_hi += add_hi;

    for (i = 0u; i < len; i++) {
        g_md5_block[g_md5_ctx.buf_len++] = data[i];
        if (g_md5_ctx.buf_len == 64u) {
            md5_transform(g_md5_block);
            g_md5_ctx.buf_len = 0u;
        }
    }
}

static void md5_final(uint8_t *out) {
    uint32_t lo = g_md5_ctx.count_lo;
    uint32_t hi = g_md5_ctx.count_hi;
    uint32_t idx = g_md5_ctx.buf_len;
    uint32_t pad_len = (idx < 56u) ? (56u - idx) : (120u - idx);
    uint8_t len_bytes[8];
    uint32_t i;

    rad_zero(g_md5_pad, 64u);
    g_md5_pad[0] = 0x80u;
    while (pad_len > 64u) {
        md5_update(g_md5_pad, 64u);
        g_md5_pad[0] = 0u;
        pad_len -= 64u;
    }
    /* Avoid double-counting padding bits in length field */
    md5_update(g_md5_pad, pad_len);
    rad_write_le32(&len_bytes[0], lo);
    rad_write_le32(&len_bytes[4], hi);
    md5_update(len_bytes, 8u);

    for (i = 0u; i < 4u; i++) {
        rad_write_le32(&out[i * 4u], g_md5_ctx.state[i]);
    }
}

WASM_EXPORT uint32_t radius_md5_digest(uint32_t data_ptr, uint32_t data_len) {
    if (data_len > 0u && data_ptr == 0u) {
        return 0u;
    }
    md5_init();
    if (data_len > 0u) {
        md5_update((const uint8_t *)(uintptr_t)data_ptr, data_len);
    }
    md5_final(g_md5_digest);
    return (uint32_t)(uintptr_t)g_md5_digest;
}

/*
 * RFC 2865 Response Authenticator (models CHashMD5::HashIt in hashmd5.cpp):
 *   MD5(Code || ID || Length || RequestAuth(16) || Attributes || Secret)
 */
WASM_EXPORT uint32_t radius_compute_response_auth(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t req_auth_ptr,
    uint32_t secret_ptr,
    uint32_t secret_len
) {
    const uint8_t *p;
    if (radius_pkt_validate_header(pkt_ptr, pkt_len) == 0u) {
        return 0u;
    }
    if (req_auth_ptr == 0u) {
        return 0u;
    }
    if (secret_len > 0u && secret_ptr == 0u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)pkt_ptr;
    md5_init();
    md5_update(p, 4u); /* Code, Identifier, Length */
    md5_update((const uint8_t *)(uintptr_t)req_auth_ptr, RADIUS_AUTHENTICATOR_SIZE);
    if (pkt_len > RADIUS_PACKET_HEADER_SIZE) {
        md5_update(&p[RADIUS_PACKET_HEADER_SIZE], pkt_len - RADIUS_PACKET_HEADER_SIZE);
    }
    if (secret_len > 0u) {
        md5_update((const uint8_t *)(uintptr_t)secret_ptr, secret_len);
    }
    md5_final(g_auth_out);
    return (uint32_t)(uintptr_t)g_auth_out;
}

WASM_EXPORT uint32_t radius_verify_response_auth(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t req_auth_ptr,
    uint32_t secret_ptr,
    uint32_t secret_len
) {
    const uint8_t *p;
    if (radius_compute_response_auth(pkt_ptr, pkt_len, req_auth_ptr, secret_ptr, secret_len) == 0u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)pkt_ptr;
    return rad_eq_ct(&p[4], g_auth_out, RADIUS_AUTHENTICATOR_SIZE);
}

/* --- SubNet helpers (modeled on clientstrie.cpp SubNet) --- */
WASM_EXPORT uint32_t radius_subnet_mask(uint32_t prefix_len) {
    if (prefix_len == 0u) {
        return 0u;
    }
    if (prefix_len >= 32u) {
        return 0xFFFFFFFFu;
    }
    return 0xFFFFFFFFu << (32u - prefix_len);
}

WASM_EXPORT uint32_t radius_subnet_contains(uint32_t subnet_ip, uint32_t prefix_len, uint32_t test_ip) {
    uint32_t mask = radius_subnet_mask(prefix_len);
    return ((test_ip & mask) == (subnet_ip & mask)) ? 1u : 0u;
}

/* --- Longest-prefix-match IPv4 CIDR client table (modeled on ClientTrie) --- */
WASM_EXPORT void radius_client_reset(void) {
    uint32_t i;
    for (i = 0u; i < RADIUS_MAX_CLIENTS; i++) {
        g_clients[i].in_use = 0u;
        g_clients[i].ip = 0u;
        g_clients[i].prefix_len = 0u;
        g_clients[i].mask = 0u;
        g_clients[i].vendor = 0u;
        g_clients[i].id = 0u;
        g_clients[i].need_sig = 0u;
        g_clients[i].secret_len = 0u;
        rad_zero(g_clients[i].secret, RADIUS_CLIENT_SECRET_CAP);
    }
}

WASM_EXPORT uint32_t radius_client_add_ex(
    uint32_t ip,
    uint32_t prefix_len,
    uint32_t vendor,
    uint32_t id,
    uint32_t need_sig
) {
    uint32_t eff_len = (prefix_len > 32u) ? 32u : prefix_len;
    uint32_t mask = radius_subnet_mask(eff_len);
    uint32_t masked_ip = ip & mask;
    uint32_t i;

    /* Reject duplicate (ip, prefix_len): ClientTrie::Insert keeps first entry */
    for (i = 0u; i < RADIUS_MAX_CLIENTS; i++) {
        if (g_clients[i].in_use != 0u &&
            g_clients[i].ip == masked_ip &&
            g_clients[i].prefix_len == eff_len) {
            return 0xFFFFFFFFu;
        }
    }

    for (i = 0u; i < RADIUS_MAX_CLIENTS; i++) {
        if (g_clients[i].in_use == 0u) {
            g_clients[i].in_use = 1u;
            g_clients[i].ip = masked_ip;
            g_clients[i].prefix_len = eff_len;
            g_clients[i].mask = mask;
            g_clients[i].vendor = vendor;
            g_clients[i].id = id;
            g_clients[i].need_sig = (need_sig != 0u) ? 1u : 0u;
            g_clients[i].secret_len = 0u;
            rad_zero(g_clients[i].secret, RADIUS_CLIENT_SECRET_CAP);
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t radius_client_add(uint32_t ip, uint32_t prefix_len, uint32_t vendor, uint32_t id) {
    return radius_client_add_ex(ip, prefix_len, vendor, id, 0u);
}

WASM_EXPORT uint32_t radius_client_remove(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) {
        return 0u;
    }
    g_clients[idx].in_use = 0u;
    g_clients[idx].ip = 0u;
    g_clients[idx].prefix_len = 0u;
    g_clients[idx].mask = 0u;
    g_clients[idx].vendor = 0u;
    g_clients[idx].id = 0u;
    g_clients[idx].need_sig = 0u;
    g_clients[idx].secret_len = 0u;
    rad_zero(g_clients[idx].secret, RADIUS_CLIENT_SECRET_CAP);
    return 1u;
}

WASM_EXPORT uint32_t radius_client_set_secret(uint32_t idx, uint32_t secret_ptr, uint32_t secret_len) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) {
        return 0u;
    }
    if (secret_len > RADIUS_CLIENT_SECRET_CAP) {
        return 0u;
    }
    if (secret_len > 0u && secret_ptr == 0u) {
        return 0u;
    }
    rad_zero(g_clients[idx].secret, RADIUS_CLIENT_SECRET_CAP);
    if (secret_len > 0u) {
        rad_copy(g_clients[idx].secret, (const uint8_t *)(uintptr_t)secret_ptr, secret_len);
    }
    g_clients[idx].secret_len = secret_len;
    return 1u;
}

/*
 * Longest-prefix-match lookup (models ClientTrie::Find in clientstrie.cpp).
 * Returns matching client index 0..31, or 0xFFFFFFFF (-1 as i32) if no match.
 */
WASM_EXPORT uint32_t radius_client_lookup(uint32_t ip) {
    uint32_t best_idx = 0xFFFFFFFFu;
    uint32_t best_len = 0u;
    uint32_t has_best = 0u;
    uint32_t i;

    for (i = 0u; i < RADIUS_MAX_CLIENTS; i++) {
        if (g_clients[i].in_use != 0u &&
            (ip & g_clients[i].mask) == g_clients[i].ip) {
            if (has_best == 0u || g_clients[i].prefix_len > best_len) {
                best_idx = i;
                best_len = g_clients[i].prefix_len;
                has_best = 1u;
            }
        }
    }
    return best_idx;
}

/*
 * Combined CIDR lookup + MD5 Response Authenticator verification.
 * Returns matched client index on success, 0xFFFFFFFF if no client or auth mismatch.
 */
WASM_EXPORT uint32_t radius_client_match_auth(
    uint32_t client_ip,
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t req_auth_ptr
) {
    uint32_t idx = radius_client_lookup(client_ip);
    if (idx == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    if (radius_verify_response_auth(
            pkt_ptr,
            pkt_len,
            req_auth_ptr,
            (uint32_t)(uintptr_t)g_clients[idx].secret,
            g_clients[idx].secret_len) == 0u) {
        return 0xFFFFFFFFu;
    }
    return idx;
}

WASM_EXPORT uint32_t radius_client_get_count(void) {
    uint32_t count = 0u;
    uint32_t i;
    for (i = 0u; i < RADIUS_MAX_CLIENTS; i++) {
        if (g_clients[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t radius_client_get_ip(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) { return 0u; }
    return g_clients[idx].ip;
}

WASM_EXPORT uint32_t radius_client_get_prefix_len(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) { return 0u; }
    return g_clients[idx].prefix_len;
}

WASM_EXPORT uint32_t radius_client_get_mask(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) { return 0u; }
    return g_clients[idx].mask;
}

WASM_EXPORT uint32_t radius_client_get_vendor(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) { return 0u; }
    return g_clients[idx].vendor;
}

WASM_EXPORT uint32_t radius_client_get_id(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) { return 0u; }
    return g_clients[idx].id;
}

WASM_EXPORT uint32_t radius_client_need_sig(uint32_t idx) {
    if (idx >= RADIUS_MAX_CLIENTS || g_clients[idx].in_use == 0u) { return 0u; }
    return g_clients[idx].need_sig;
}
