/*
 * Modern RFC 7252 CoAP (UDP) and RFC 8323 CoAP (TCP) message, option,
 * and framing codec ported to standalone C for wasm32-freestanding.
 *
 * Verified specifications:
 *   - IETF RFC 7252 (The Constrained Application Protocol - CoAP):
 *       Section 3: 4-byte UDP message header, token (0..8 bytes),
 *         delta-encoded options (nibble 13 = +13/1B, 14 = +269/2B, 15 reserved),
 *         payload marker 0xFF (trailing 0xFF with empty payload is a format error).
 *       Section 3.2: Option value formats (uint, string, opaque, empty).
 *       Section 5.4.1 / 5.4.2: Critical, UnSafe, NoCacheKey option bit masks.
 *       Section 5.9 / 12.1: Request/Response code classes and registries.
 *       Section 12.2: CoAP Option Numbers.
 *       Section 12.3: CoAP Content-Formats.
 *   - IETF RFC 8323 (CoAP over TCP, TLS, and WebSockets):
 *       Section 3.2: TCP framing header (len nibble 0..12/13/14/15, TKL, Code, Token).
 *       Section 5: Signaling codes 7.01 (CSM) .. 7.05 (Abort).
 *   - IETF RFC 7959 (Block-Wise Transfers in CoAP):
 *       Block2 (23) and Block1 (27) option encoding (NUM, M, SZX).
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - Exported 8-bit parameters use uint8_t / uint32_t (no signed char signext i8).
 *   - No 64-bit multiplies (__multi3).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define COAP_ABI_VERSION        0x00010000u
#define COAP_SCRATCH_SIZE       8192u
#define COAP_OPT_SCRATCH_SIZE   2048u

/* ---- Status / error codes ---- */

#define COAP_OK                  0
#define COAP_DONE                1
#define COAP_ERR_INVALID        -1
#define COAP_ERR_BUFFER_SMALL   -2
#define COAP_ERR_TRUNCATED      -3
#define COAP_ERR_BAD_VERSION    -4
#define COAP_ERR_BAD_TKL        -5
#define COAP_ERR_BAD_CODE       -6
#define COAP_ERR_BAD_OPTION     -7
#define COAP_ERR_EMPTY_PAYLOAD  -8
#define COAP_ERR_OVERFLOW       -9
#define COAP_ERR_NOT_FOUND      -10
#define COAP_ERR_BAD_TYPE       -11
#define COAP_ERR_BAD_DELTA      -12
#define COAP_ERR_BAD_OPTLEN     -13
#define COAP_ERR_BAD_EXTLEN     -14
#define COAP_ERR_BAD_SZX        -15

/* ---- RFC 7252 header constants ---- */

#define COAP_VERSION            1u
#define COAP_UDP_HEADER_LEN     4u
#define COAP_MAX_TOKEN_LEN      8u
#define COAP_PAYLOAD_MARKER     0xFFu

/* Message types (RFC 7252 Sec. 3) */
#define COAP_TYPE_CON           0u
#define COAP_TYPE_NON           1u
#define COAP_TYPE_ACK           2u
#define COAP_TYPE_RST           3u

/* Extended delta / length constants (RFC 7252 Sec. 3.1 & RFC 8323 Sec. 3.2) */
#define COAP_EXT_1B_NIBBLE      13u
#define COAP_EXT_2B_NIBBLE      14u
#define COAP_EXT_4B_NIBBLE      15u
#define COAP_EXT_1B_BASE        13u
#define COAP_EXT_2B_BASE        269u
#define COAP_EXT_4B_BASE        65805u
#define COAP_EXT_1B_MAX         268u
#define COAP_EXT_2B_MAX         65804u

/* ---- Code classes & well-known codes ---- */

#define COAP_CLASS_EMPTY        0u
#define COAP_CLASS_REQUEST      0u
#define COAP_CLASS_SUCCESS      2u
#define COAP_CLASS_CLIENT_ERR   4u
#define COAP_CLASS_SERVER_ERR   5u
#define COAP_CLASS_SIGNALING    7u

#define COAP_MAKE_CODE(cls, det) (((uint32_t)(cls) << 5) | ((uint32_t)(det) & 0x1Fu))

/* Empty & Requests */
#define COAP_CODE_EMPTY         0x00u /* 0.00 */
#define COAP_CODE_GET           0x01u /* 0.01 */
#define COAP_CODE_POST          0x02u /* 0.02 */
#define COAP_CODE_PUT           0x03u /* 0.03 */
#define COAP_CODE_DELETE        0x04u /* 0.04 */
#define COAP_CODE_FETCH         0x05u /* 0.05 RFC 8132 */
#define COAP_CODE_PATCH         0x06u /* 0.06 RFC 8132 */
#define COAP_CODE_IPATCH        0x07u /* 0.07 RFC 8132 */

/* 2.xx Success */
#define COAP_CODE_CREATED       COAP_MAKE_CODE(2u, 1u)  /* 2.01 */
#define COAP_CODE_DELETED       COAP_MAKE_CODE(2u, 2u)  /* 2.02 */
#define COAP_CODE_VALID         COAP_MAKE_CODE(2u, 3u)  /* 2.03 */
#define COAP_CODE_CHANGED       COAP_MAKE_CODE(2u, 4u)  /* 2.04 */
#define COAP_CODE_CONTENT       COAP_MAKE_CODE(2u, 5u)  /* 2.05 */
#define COAP_CODE_CONTINUE      COAP_MAKE_CODE(2u, 31u) /* 2.31 RFC 7959 */

/* 4.xx Client Error */
#define COAP_CODE_BAD_REQUEST           COAP_MAKE_CODE(4u, 0u)  /* 4.00 */
#define COAP_CODE_UNAUTHORIZED          COAP_MAKE_CODE(4u, 1u)  /* 4.01 */
#define COAP_CODE_BAD_OPTION            COAP_MAKE_CODE(4u, 2u)  /* 4.02 */
#define COAP_CODE_FORBIDDEN             COAP_MAKE_CODE(4u, 3u)  /* 4.03 */
#define COAP_CODE_NOT_FOUND             COAP_MAKE_CODE(4u, 4u)  /* 4.04 */
#define COAP_CODE_METHOD_NOT_ALLOWED    COAP_MAKE_CODE(4u, 5u)  /* 4.05 */
#define COAP_CODE_NOT_ACCEPTABLE        COAP_MAKE_CODE(4u, 6u)  /* 4.06 */
#define COAP_CODE_REQ_ENTITY_INCOMPLETE COAP_MAKE_CODE(4u, 8u)  /* 4.08 RFC 7959 */
#define COAP_CODE_CONFLICT              COAP_MAKE_CODE(4u, 9u)  /* 4.09 RFC 8132 */
#define COAP_CODE_PRECONDITION_FAILED   COAP_MAKE_CODE(4u, 12u) /* 4.12 */
#define COAP_CODE_REQ_ENTITY_TOO_LARGE  COAP_MAKE_CODE(4u, 13u) /* 4.13 */
#define COAP_CODE_UNSUPPORTED_CF        COAP_MAKE_CODE(4u, 15u) /* 4.15 */

/* 5.xx Server Error */
#define COAP_CODE_INTERNAL_ERR          COAP_MAKE_CODE(5u, 0u)  /* 5.00 */
#define COAP_CODE_NOT_IMPLEMENTED       COAP_MAKE_CODE(5u, 1u)  /* 5.01 */
#define COAP_CODE_BAD_GATEWAY           COAP_MAKE_CODE(5u, 2u)  /* 5.02 */
#define COAP_CODE_SERVICE_UNAVAILABLE   COAP_MAKE_CODE(5u, 3u)  /* 5.03 */
#define COAP_CODE_GATEWAY_TIMEOUT       COAP_MAKE_CODE(5u, 4u)  /* 5.04 */
#define COAP_CODE_PROXYING_NOT_SUPP     COAP_MAKE_CODE(5u, 5u)  /* 5.05 */

/* 7.xx Signaling (RFC 8323) */
#define COAP_CODE_CSM           COAP_MAKE_CODE(7u, 1u) /* 7.01 */
#define COAP_CODE_PING          COAP_MAKE_CODE(7u, 2u) /* 7.02 */
#define COAP_CODE_PONG          COAP_MAKE_CODE(7u, 3u) /* 7.03 */
#define COAP_CODE_RELEASE       COAP_MAKE_CODE(7u, 4u) /* 7.04 */
#define COAP_CODE_ABORT         COAP_MAKE_CODE(7u, 5u) /* 7.05 */

/* Code classification categories */
#define COAP_CAT_UNKNOWN        0u
#define COAP_CAT_EMPTY          1u
#define COAP_CAT_REQUEST        2u
#define COAP_CAT_SUCCESS        3u
#define COAP_CAT_CLIENT_ERR     4u
#define COAP_CAT_SERVER_ERR     5u
#define COAP_CAT_SIGNALING      6u

/* ---- Well-known Option Numbers (RFC 7252 / 7641 / 7959) ---- */

#define COAP_OPT_IF_MATCH       1u
#define COAP_OPT_URI_HOST       3u
#define COAP_OPT_ETAG           4u
#define COAP_OPT_IF_NONE_MATCH  5u
#define COAP_OPT_OBSERVE        6u
#define COAP_OPT_URI_PORT       7u
#define COAP_OPT_LOCATION_PATH  8u
#define COAP_OPT_URI_PATH       11u
#define COAP_OPT_CONTENT_FORMAT 12u
#define COAP_OPT_MAX_AGE        14u
#define COAP_OPT_URI_QUERY      15u
#define COAP_OPT_ACCEPT         17u
#define COAP_OPT_LOCATION_QUERY 20u
#define COAP_OPT_BLOCK2         23u
#define COAP_OPT_BLOCK1         27u
#define COAP_OPT_SIZE2          28u
#define COAP_OPT_PROXY_URI      35u
#define COAP_OPT_PROXY_SCHEME   39u
#define COAP_OPT_SIZE1          60u

/* ---- Content-Format registry (RFC 7252 Sec. 12.3) ---- */

#define COAP_CF_TEXT_PLAIN      0u
#define COAP_CF_LINK_FORMAT     40u
#define COAP_CF_XML             41u
#define COAP_CF_OCTET_STREAM    42u
#define COAP_CF_EXI             47u
#define COAP_CF_JSON            50u
#define COAP_CF_CBOR            60u

/* ---- Static scratch memory (zero stack bloat) ---- */

static uint8_t g_scratch[COAP_SCRATCH_SIZE];
static uint8_t g_opt_scratch[COAP_OPT_SCRATCH_SIZE];
static uint32_t g_out_u32[8];

/* ---- Internal helpers (no libc imports) ---- */

INTERNAL void coap_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void coap_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (dst == src || len == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < len; i++) {
            dst[i] = src[i];
        }
    } else {
        for (i = len; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

INTERNAL uint32_t coap_str_len(const char *s) {
    uint32_t n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL uint16_t coap_read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL void coap_write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t coap_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

INTERNAL void coap_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL int32_t coap_decode_ext_nibble(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t pos,
    uint32_t nibble,
    uint32_t *out_val,
    uint32_t *out_next_pos,
    int32_t err_code
) {
    if (nibble < COAP_EXT_1B_NIBBLE) {
        *out_val = nibble;
        *out_next_pos = pos;
        return COAP_OK;
    }
    if (nibble == COAP_EXT_1B_NIBBLE) {
        if (pos >= buf_len) {
            return COAP_ERR_TRUNCATED;
        }
        *out_val = (uint32_t)buf[pos] + COAP_EXT_1B_BASE;
        *out_next_pos = pos + 1u;
        return COAP_OK;
    }
    if (nibble == COAP_EXT_2B_NIBBLE) {
        if (buf_len - pos < 2u || pos > buf_len) {
            return COAP_ERR_TRUNCATED;
        }
        *out_val = (uint32_t)coap_read_be16(buf + pos) + COAP_EXT_2B_BASE;
        *out_next_pos = pos + 2u;
        return COAP_OK;
    }
    return err_code;
}

INTERNAL uint32_t coap_ext_nibble_len(uint32_t val) {
    if (val < COAP_EXT_1B_BASE) {
        return 0u;
    }
    if (val <= COAP_EXT_1B_MAX) {
        return 1u;
    }
    if (val <= COAP_EXT_2B_MAX) {
        return 2u;
    }
    return 4u;
}

/* ---- Module metadata & scratch accessors ---- */

WASM_EXPORT uint32_t coap_abi_version(void) {
    return COAP_ABI_VERSION;
}

WASM_EXPORT uint8_t *coap_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t coap_scratch_size(void) {
    return COAP_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *coap_opt_scratch_ptr(void) {
    return g_opt_scratch;
}

WASM_EXPORT uint32_t coap_opt_scratch_size(void) {
    return COAP_OPT_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t *coap_out_ptr(void) {
    return g_out_u32;
}

WASM_EXPORT void coap_reset_scratch(void) {
    coap_zero_bytes(g_scratch, COAP_SCRATCH_SIZE);
    coap_zero_bytes(g_opt_scratch, COAP_OPT_SCRATCH_SIZE);
    g_out_u32[0] = 0u;
    g_out_u32[1] = 0u;
    g_out_u32[2] = 0u;
    g_out_u32[3] = 0u;
    g_out_u32[4] = 0u;
    g_out_u32[5] = 0u;
    g_out_u32[6] = 0u;
    g_out_u32[7] = 0u;
}

/* ---- CoAP code helpers & classifiers ---- */

WASM_EXPORT uint32_t coap_make_code(uint8_t cls, uint8_t detail) {
    if (cls > 7u || detail > 31u) {
        return 0xFFFFFFFFu;
    }
    return ((uint32_t)cls << 5) | (uint32_t)detail;
}

WASM_EXPORT uint32_t coap_code_class(uint8_t code) {
    return ((uint32_t)code >> 5) & 0x07u;
}

WASM_EXPORT uint32_t coap_code_detail(uint8_t code) {
    return (uint32_t)code & 0x1Fu;
}

WASM_EXPORT uint32_t coap_is_empty_code(uint8_t code) {
    return code == COAP_CODE_EMPTY ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_request_code(uint8_t code) {
    uint32_t cls = coap_code_class(code);
    uint32_t det = coap_code_detail(code);
    return (cls == COAP_CLASS_REQUEST && det >= 1u) ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_response_code(uint8_t code) {
    uint32_t cls = coap_code_class(code);
    return (cls == COAP_CLASS_SUCCESS ||
            cls == COAP_CLASS_CLIENT_ERR ||
            cls == COAP_CLASS_SERVER_ERR) ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_success_code(uint8_t code) {
    return coap_code_class(code) == COAP_CLASS_SUCCESS ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_client_error_code(uint8_t code) {
    return coap_code_class(code) == COAP_CLASS_CLIENT_ERR ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_server_error_code(uint8_t code) {
    return coap_code_class(code) == COAP_CLASS_SERVER_ERR ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_signaling_code(uint8_t code) {
    uint32_t cls = coap_code_class(code);
    uint32_t det = coap_code_detail(code);
    return (cls == COAP_CLASS_SIGNALING && det >= 1u && det <= 5u) ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_classify_code(uint8_t code) {
    uint32_t cls = coap_code_class(code);
    uint32_t det = coap_code_detail(code);
    if (code == COAP_CODE_EMPTY) {
        return COAP_CAT_EMPTY;
    }
    if (cls == COAP_CLASS_REQUEST && det >= 1u) {
        return COAP_CAT_REQUEST;
    }
    if (cls == COAP_CLASS_SUCCESS) {
        return COAP_CAT_SUCCESS;
    }
    if (cls == COAP_CLASS_CLIENT_ERR) {
        return COAP_CAT_CLIENT_ERR;
    }
    if (cls == COAP_CLASS_SERVER_ERR) {
        return COAP_CAT_SERVER_ERR;
    }
    if (cls == COAP_CLASS_SIGNALING) {
        return COAP_CAT_SIGNALING;
    }
    return COAP_CAT_UNKNOWN;
}

WASM_EXPORT uint32_t coap_is_valid_code(uint8_t code) {
    return coap_classify_code(code) != COAP_CAT_UNKNOWN ? 1u : 0u;
}

INTERNAL const char *coap_code_name_cstr(uint8_t code) {
    switch (code) {
        case COAP_CODE_EMPTY:                return "0.00 Empty";
        case COAP_CODE_GET:                  return "0.01 GET";
        case COAP_CODE_POST:                 return "0.02 POST";
        case COAP_CODE_PUT:                  return "0.03 PUT";
        case COAP_CODE_DELETE:               return "0.04 DELETE";
        case COAP_CODE_FETCH:                return "0.05 FETCH";
        case COAP_CODE_PATCH:                return "0.06 PATCH";
        case COAP_CODE_IPATCH:               return "0.07 iPATCH";
        case COAP_CODE_CREATED:              return "2.01 Created";
        case COAP_CODE_DELETED:              return "2.02 Deleted";
        case COAP_CODE_VALID:                return "2.03 Valid";
        case COAP_CODE_CHANGED:              return "2.04 Changed";
        case COAP_CODE_CONTENT:              return "2.05 Content";
        case COAP_CODE_CONTINUE:             return "2.31 Continue";
        case COAP_CODE_BAD_REQUEST:          return "4.00 Bad Request";
        case COAP_CODE_UNAUTHORIZED:         return "4.01 Unauthorized";
        case COAP_CODE_BAD_OPTION:           return "4.02 Bad Option";
        case COAP_CODE_FORBIDDEN:            return "4.03 Forbidden";
        case COAP_CODE_NOT_FOUND:            return "4.04 Not Found";
        case COAP_CODE_METHOD_NOT_ALLOWED:   return "4.05 Method Not Allowed";
        case COAP_CODE_NOT_ACCEPTABLE:       return "4.06 Not Acceptable";
        case COAP_CODE_REQ_ENTITY_INCOMPLETE:return "4.08 Request Entity Incomplete";
        case COAP_CODE_CONFLICT:             return "4.09 Conflict";
        case COAP_CODE_PRECONDITION_FAILED:  return "4.12 Precondition Failed";
        case COAP_CODE_REQ_ENTITY_TOO_LARGE: return "4.13 Request Entity Too Large";
        case COAP_CODE_UNSUPPORTED_CF:       return "4.15 Unsupported Content-Format";
        case COAP_CODE_INTERNAL_ERR:         return "5.00 Internal Server Error";
        case COAP_CODE_NOT_IMPLEMENTED:      return "5.01 Not Implemented";
        case COAP_CODE_BAD_GATEWAY:          return "5.02 Bad Gateway";
        case COAP_CODE_SERVICE_UNAVAILABLE:  return "5.03 Service Unavailable";
        case COAP_CODE_GATEWAY_TIMEOUT:      return "5.04 Gateway Timeout";
        case COAP_CODE_PROXYING_NOT_SUPP:    return "5.05 Proxying Not Supported";
        case COAP_CODE_CSM:                  return "7.01 CSM";
        case COAP_CODE_PING:                 return "7.02 Ping";
        case COAP_CODE_PONG:                 return "7.03 Pong";
        case COAP_CODE_RELEASE:              return "7.04 Release";
        case COAP_CODE_ABORT:                return "7.05 Abort";
        default:                             return "Unknown";
    }
}

WASM_EXPORT const char *coap_code_name_ptr(uint8_t code) {
    return coap_code_name_cstr(code);
}

WASM_EXPORT uint32_t coap_code_name_len(uint8_t code) {
    return coap_str_len(coap_code_name_cstr(code));
}

/* ---- Well-known Option number helpers ---- */

WASM_EXPORT uint32_t coap_is_critical_option(uint32_t opt_num) {
    return (opt_num & 1u) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_unsafe_option(uint32_t opt_num) {
    return (opt_num & 2u) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_nocachekey_option(uint32_t opt_num) {
    return (opt_num & 0x1Eu) == 0x1Cu ? 1u : 0u;
}

WASM_EXPORT uint32_t coap_is_repeatable_option(uint32_t opt_num) {
    switch (opt_num) {
        case COAP_OPT_IF_MATCH:
        case COAP_OPT_ETAG:
        case COAP_OPT_LOCATION_PATH:
        case COAP_OPT_URI_PATH:
        case COAP_OPT_URI_QUERY:
        case COAP_OPT_LOCATION_QUERY:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t coap_is_known_option(uint32_t opt_num) {
    switch (opt_num) {
        case COAP_OPT_IF_MATCH:
        case COAP_OPT_URI_HOST:
        case COAP_OPT_ETAG:
        case COAP_OPT_IF_NONE_MATCH:
        case COAP_OPT_OBSERVE:
        case COAP_OPT_URI_PORT:
        case COAP_OPT_LOCATION_PATH:
        case COAP_OPT_URI_PATH:
        case COAP_OPT_CONTENT_FORMAT:
        case COAP_OPT_MAX_AGE:
        case COAP_OPT_URI_QUERY:
        case COAP_OPT_ACCEPT:
        case COAP_OPT_LOCATION_QUERY:
        case COAP_OPT_BLOCK2:
        case COAP_OPT_BLOCK1:
        case COAP_OPT_SIZE2:
        case COAP_OPT_PROXY_URI:
        case COAP_OPT_PROXY_SCHEME:
        case COAP_OPT_SIZE1:
            return 1u;
        default:
            return 0u;
    }
}

INTERNAL const char *coap_option_name_cstr(uint32_t opt_num) {
    switch (opt_num) {
        case COAP_OPT_IF_MATCH:       return "If-Match";
        case COAP_OPT_URI_HOST:       return "Uri-Host";
        case COAP_OPT_ETAG:           return "ETag";
        case COAP_OPT_IF_NONE_MATCH:  return "If-None-Match";
        case COAP_OPT_OBSERVE:        return "Observe";
        case COAP_OPT_URI_PORT:       return "Uri-Port";
        case COAP_OPT_LOCATION_PATH:  return "Location-Path";
        case COAP_OPT_URI_PATH:       return "Uri-Path";
        case COAP_OPT_CONTENT_FORMAT: return "Content-Format";
        case COAP_OPT_MAX_AGE:        return "Max-Age";
        case COAP_OPT_URI_QUERY:      return "Uri-Query";
        case COAP_OPT_ACCEPT:         return "Accept";
        case COAP_OPT_LOCATION_QUERY: return "Location-Query";
        case COAP_OPT_BLOCK2:         return "Block2";
        case COAP_OPT_BLOCK1:         return "Block1";
        case COAP_OPT_SIZE2:          return "Size2";
        case COAP_OPT_PROXY_URI:      return "Proxy-Uri";
        case COAP_OPT_PROXY_SCHEME:   return "Proxy-Scheme";
        case COAP_OPT_SIZE1:          return "Size1";
        default:                      return "Unknown";
    }
}

WASM_EXPORT const char *coap_option_name_ptr(uint32_t opt_num) {
    return coap_option_name_cstr(opt_num);
}

WASM_EXPORT uint32_t coap_option_name_len(uint32_t opt_num) {
    return coap_str_len(coap_option_name_cstr(opt_num));
}

/* Direct well-known option number getters for JS convenience */
WASM_EXPORT uint32_t coap_opt_if_match(void)       { return COAP_OPT_IF_MATCH; }
WASM_EXPORT uint32_t coap_opt_uri_host(void)       { return COAP_OPT_URI_HOST; }
WASM_EXPORT uint32_t coap_opt_etag(void)           { return COAP_OPT_ETAG; }
WASM_EXPORT uint32_t coap_opt_if_none_match(void)  { return COAP_OPT_IF_NONE_MATCH; }
WASM_EXPORT uint32_t coap_opt_observe(void)        { return COAP_OPT_OBSERVE; }
WASM_EXPORT uint32_t coap_opt_uri_port(void)       { return COAP_OPT_URI_PORT; }
WASM_EXPORT uint32_t coap_opt_location_path(void)  { return COAP_OPT_LOCATION_PATH; }
WASM_EXPORT uint32_t coap_opt_uri_path(void)       { return COAP_OPT_URI_PATH; }
WASM_EXPORT uint32_t coap_opt_content_format(void) { return COAP_OPT_CONTENT_FORMAT; }
WASM_EXPORT uint32_t coap_opt_max_age(void)        { return COAP_OPT_MAX_AGE; }
WASM_EXPORT uint32_t coap_opt_uri_query(void)      { return COAP_OPT_URI_QUERY; }
WASM_EXPORT uint32_t coap_opt_accept(void)         { return COAP_OPT_ACCEPT; }
WASM_EXPORT uint32_t coap_opt_location_query(void) { return COAP_OPT_LOCATION_QUERY; }
WASM_EXPORT uint32_t coap_opt_block2(void)         { return COAP_OPT_BLOCK2; }
WASM_EXPORT uint32_t coap_opt_block1(void)         { return COAP_OPT_BLOCK1; }
WASM_EXPORT uint32_t coap_opt_size2(void)          { return COAP_OPT_SIZE2; }
WASM_EXPORT uint32_t coap_opt_proxy_uri(void)      { return COAP_OPT_PROXY_URI; }
WASM_EXPORT uint32_t coap_opt_proxy_scheme(void)   { return COAP_OPT_PROXY_SCHEME; }
WASM_EXPORT uint32_t coap_opt_size1(void)          { return COAP_OPT_SIZE1; }

/* ---- RFC 7252 UDP 4-byte Header Encode / Decode ---- */

/*
 * Encodes a 4-byte CoAP UDP header plus optional token (0..8 bytes).
 * Returns total header bytes written (4 + tkl), or negative error code.
 */
WASM_EXPORT int32_t coap_udp_encode_header(
    uint8_t *out,
    uint32_t out_cap,
    uint8_t type,
    uint8_t code,
    uint32_t msg_id,
    const uint8_t *token,
    uint8_t tkl
) {
    uint32_t hdr_len;
    if (out == NULL) {
        return COAP_ERR_INVALID;
    }
    if (type > COAP_TYPE_RST) {
        return COAP_ERR_BAD_TYPE;
    }
    if (tkl > COAP_MAX_TOKEN_LEN) {
        return COAP_ERR_BAD_TKL;
    }
    if (msg_id > 0xFFFFu) {
        return COAP_ERR_INVALID;
    }
    if (tkl > 0u && token == NULL) {
        return COAP_ERR_INVALID;
    }
    hdr_len = COAP_UDP_HEADER_LEN + (uint32_t)tkl;
    if (out_cap < hdr_len) {
        return COAP_ERR_BUFFER_SMALL;
    }

    out[0] = (uint8_t)((COAP_VERSION << 6) | (((uint32_t)type & 0x03u) << 4) | ((uint32_t)tkl & 0x0Fu));
    out[1] = code;
    coap_write_be16(out + 2u, msg_id);
    if (tkl > 0u) {
        coap_copy_bytes(out + COAP_UDP_HEADER_LEN, token, (uint32_t)tkl);
    }
    return (int32_t)hdr_len;
}

/*
 * Decodes a 4-byte CoAP UDP header and verifies version==1 and tkl<=8.
 * Writes decoded fields to g_out_u32 as well as any non-NULL output pointers:
 *   g_out_u32[0] = version
 *   g_out_u32[1] = type
 *   g_out_u32[2] = tkl
 *   g_out_u32[3] = code
 *   g_out_u32[4] = msg_id
 *   g_out_u32[5] = header_len (4 + tkl)
 * Returns header_len (4 + tkl) on success, or negative error code.
 */
WASM_EXPORT int32_t coap_udp_decode_header(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_type,
    uint32_t *out_code,
    uint32_t *out_msg_id,
    uint32_t *out_tkl
) {
    uint32_t ver;
    uint32_t type;
    uint32_t tkl;
    uint32_t code;
    uint32_t msg_id;
    uint32_t hdr_len;

    if (buf == NULL) {
        return COAP_ERR_INVALID;
    }
    if (buf_len < COAP_UDP_HEADER_LEN) {
        return COAP_ERR_TRUNCATED;
    }

    ver = ((uint32_t)buf[0] >> 6) & 0x03u;
    type = ((uint32_t)buf[0] >> 4) & 0x03u;
    tkl = (uint32_t)buf[0] & 0x0Fu;
    code = (uint32_t)buf[1];
    msg_id = (uint32_t)coap_read_be16(buf + 2u);

    if (ver != COAP_VERSION) {
        return COAP_ERR_BAD_VERSION;
    }
    if (tkl > COAP_MAX_TOKEN_LEN) {
        return COAP_ERR_BAD_TKL;
    }
    hdr_len = COAP_UDP_HEADER_LEN + tkl;
    if (buf_len < hdr_len) {
        return COAP_ERR_TRUNCATED;
    }

    g_out_u32[0] = ver;
    g_out_u32[1] = type;
    g_out_u32[2] = tkl;
    g_out_u32[3] = code;
    g_out_u32[4] = msg_id;
    g_out_u32[5] = hdr_len;

    if (out_type != NULL) {
        *out_type = type;
    }
    if (out_code != NULL) {
        *out_code = code;
    }
    if (out_msg_id != NULL) {
        *out_msg_id = msg_id;
    }
    if (out_tkl != NULL) {
        *out_tkl = tkl;
    }
    return (int32_t)hdr_len;
}

/* ---- RFC 7252 Option Delta Encoder / Decoder / Walker ---- */

/*
 * Encodes a single CoAP delta-encoded option.
 * Returns bytes written, or negative error code.
 */
WASM_EXPORT int32_t coap_encode_option(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t prev_opt_num,
    uint32_t opt_num,
    const uint8_t *val,
    uint32_t val_len
) {
    uint32_t delta;
    uint32_t delta_ext_len;
    uint32_t len_ext_len;
    uint32_t delta_nib;
    uint32_t len_nib;
    uint32_t pos = 0u;
    uint32_t total;

    if (out == NULL) {
        return COAP_ERR_INVALID;
    }
    if (opt_num < prev_opt_num) {
        return COAP_ERR_BAD_DELTA;
    }
    if (val_len > 0u && val == NULL) {
        return COAP_ERR_INVALID;
    }

    delta = opt_num - prev_opt_num;
    if (delta > COAP_EXT_2B_MAX) {
        return COAP_ERR_BAD_DELTA;
    }
    if (val_len > COAP_EXT_2B_MAX) {
        return COAP_ERR_BAD_OPTLEN;
    }

    delta_ext_len = coap_ext_nibble_len(delta);
    len_ext_len = coap_ext_nibble_len(val_len);
    total = 1u + delta_ext_len + len_ext_len + val_len;
    if (out_cap < total) {
        return COAP_ERR_BUFFER_SMALL;
    }

    if (delta < COAP_EXT_1B_BASE) {
        delta_nib = delta;
    } else if (delta <= COAP_EXT_1B_MAX) {
        delta_nib = COAP_EXT_1B_NIBBLE;
    } else {
        delta_nib = COAP_EXT_2B_NIBBLE;
    }

    if (val_len < COAP_EXT_1B_BASE) {
        len_nib = val_len;
    } else if (val_len <= COAP_EXT_1B_MAX) {
        len_nib = COAP_EXT_1B_NIBBLE;
    } else {
        len_nib = COAP_EXT_2B_NIBBLE;
    }

    out[pos++] = (uint8_t)((delta_nib << 4) | len_nib);

    if (delta_ext_len == 1u) {
        out[pos++] = (uint8_t)(delta - COAP_EXT_1B_BASE);
    } else if (delta_ext_len == 2u) {
        coap_write_be16(out + pos, delta - COAP_EXT_2B_BASE);
        pos += 2u;
    }

    if (len_ext_len == 1u) {
        out[pos++] = (uint8_t)(val_len - COAP_EXT_1B_BASE);
    } else if (len_ext_len == 2u) {
        coap_write_be16(out + pos, val_len - COAP_EXT_2B_BASE);
        pos += 2u;
    }

    if (val_len > 0u) {
        coap_copy_bytes(out + pos, val, val_len);
        pos += val_len;
    }
    return (int32_t)pos;
}

/*
 * Encodes a minimal big-endian uint option value (RFC 7252 Sec. 3.2).
 * Value 0 encodes as a 0-byte option value.
 */
WASM_EXPORT int32_t coap_encode_option_uint(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t prev_opt_num,
    uint32_t opt_num,
    uint32_t value
) {
    uint8_t tmp[4];
    uint32_t n = 0u;
    if (value == 0u) {
        n = 0u;
    } else if (value <= 0xFFu) {
        tmp[0] = (uint8_t)value;
        n = 1u;
    } else if (value <= 0xFFFFu) {
        coap_write_be16(tmp, value);
        n = 2u;
    } else if (value <= 0xFFFFFFu) {
        tmp[0] = (uint8_t)((value >> 16) & 0xFFu);
        tmp[1] = (uint8_t)((value >> 8) & 0xFFu);
        tmp[2] = (uint8_t)(value & 0xFFu);
        n = 3u;
    } else {
        coap_write_be32(tmp, value);
        n = 4u;
    }
    return coap_encode_option(out, out_cap, prev_opt_num, opt_num, tmp, n);
}

/*
 * Decodes a minimal big-endian uint option value (0..4 bytes).
 */
WASM_EXPORT int32_t coap_decode_uint(
    const uint8_t *val,
    uint32_t val_len,
    uint32_t *out_val
) {
    uint32_t v = 0u;
    uint32_t i;
    if (val_len > 4u) {
        return COAP_ERR_BAD_OPTLEN;
    }
    if (val_len > 0u && val == NULL) {
        return COAP_ERR_INVALID;
    }
    for (i = 0u; i < val_len; i++) {
        v = (v << 8) | (uint32_t)val[i];
    }
    g_out_u32[0] = v;
    if (out_val != NULL) {
        *out_val = v;
    }
    return COAP_OK;
}

/*
 * Decodes/walks one CoAP option starting at offset `pos`.
 * Return values:
 *   COAP_OK (0): option decoded. Outputs written to non-NULL pointers and g_out_u32:
 *     g_out_u32[0] = opt_num
 *     g_out_u32[1] = val_off
 *     g_out_u32[2] = val_len
 *     g_out_u32[3] = next_pos
 *   COAP_DONE (1): end of buffer or payload marker 0xFF encountered.
 *     g_out_u32[0] = 0 (no option)
 *     g_out_u32[1] = pos (position of 0xFF or buf_len)
 *     g_out_u32[2] = 1 if 0xFF marker present, else 0
 *     g_out_u32[3] = pos
 *   negative: format error (reserved nibble 15, truncation, overflow).
 */
WASM_EXPORT int32_t coap_walk_option(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t pos,
    uint32_t prev_opt_num,
    uint32_t *out_opt_num,
    uint32_t *out_val_off,
    uint32_t *out_val_len,
    uint32_t *out_next_pos
) {
    uint8_t byte0;
    uint32_t delta_nib;
    uint32_t len_nib;
    uint32_t delta = 0u;
    uint32_t opt_len = 0u;
    uint32_t cur;
    uint32_t opt_num;
    int32_t rc;

    if (buf == NULL) {
        return COAP_ERR_INVALID;
    }
    if (pos > buf_len) {
        return COAP_ERR_INVALID;
    }
    if (pos == buf_len) {
        g_out_u32[0] = 0u;
        g_out_u32[1] = pos;
        g_out_u32[2] = 0u;
        g_out_u32[3] = pos;
        if (out_next_pos != NULL) {
            *out_next_pos = pos;
        }
        return COAP_DONE;
    }

    byte0 = buf[pos];
    if (byte0 == COAP_PAYLOAD_MARKER) {
        g_out_u32[0] = 0u;
        g_out_u32[1] = pos;
        g_out_u32[2] = 1u;
        g_out_u32[3] = pos;
        if (out_next_pos != NULL) {
            *out_next_pos = pos;
        }
        return COAP_DONE;
    }

    delta_nib = ((uint32_t)byte0 >> 4) & 0x0Fu;
    len_nib = (uint32_t)byte0 & 0x0Fu;
    cur = pos + 1u;

    /* RFC 7252 Sec. 3.1: nibble 15 in delta or length is a message format error
     * (except 0xFF payload marker handled above). */
    rc = coap_decode_ext_nibble(buf, buf_len, cur, delta_nib, &delta, &cur, COAP_ERR_BAD_DELTA);
    if (rc != COAP_OK) {
        return rc;
    }
    rc = coap_decode_ext_nibble(buf, buf_len, cur, len_nib, &opt_len, &cur, COAP_ERR_BAD_OPTLEN);
    if (rc != COAP_OK) {
        return rc;
    }

    if (delta > (0xFFFFFFFFu - prev_opt_num)) {
        return COAP_ERR_OVERFLOW;
    }
    opt_num = prev_opt_num + delta;

    if (opt_len > (buf_len - cur)) {
        return COAP_ERR_TRUNCATED;
    }

    g_out_u32[0] = opt_num;
    g_out_u32[1] = cur;
    g_out_u32[2] = opt_len;
    g_out_u32[3] = cur + opt_len;

    if (out_opt_num != NULL) {
        *out_opt_num = opt_num;
    }
    if (out_val_off != NULL) {
        *out_val_off = cur;
    }
    if (out_val_len != NULL) {
        *out_val_len = opt_len;
    }
    if (out_next_pos != NULL) {
        *out_next_pos = cur + opt_len;
    }
    return COAP_OK;
}

/* ---- Payload marker (0xFF) split helper ---- */

/*
 * Walks options starting at `opt_start` and locates the payload marker (0xFF).
 * Per RFC 7252 Sec. 3, a trailing 0xFF with 0 payload bytes is rejected with
 * COAP_ERR_EMPTY_PAYLOAD.
 *
 * Writes to g_out_u32:
 *   g_out_u32[0] = payload_off (or buf_len if no payload)
 *   g_out_u32[1] = payload_len (0 if no payload)
 *   g_out_u32[2] = opt_count
 *   g_out_u32[3] = has_marker (1 if 0xFF found, 0 otherwise)
 * Returns COAP_OK on success, or negative error code.
 */
WASM_EXPORT int32_t coap_split_payload(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t opt_start,
    uint32_t *out_payload_off,
    uint32_t *out_payload_len
) {
    uint32_t pos = opt_start;
    uint32_t prev_opt = 0u;
    uint32_t count = 0u;
    uint32_t has_marker = 0u;
    uint32_t payload_off = buf_len;
    uint32_t payload_len = 0u;

    if (buf == NULL || opt_start > buf_len) {
        return COAP_ERR_INVALID;
    }

    for (;;) {
        uint32_t opt_num = 0u;
        uint32_t val_off = 0u;
        uint32_t val_len = 0u;
        uint32_t next_pos = pos;
        int32_t rc = coap_walk_option(buf, buf_len, pos, prev_opt,
                                      &opt_num, &val_off, &val_len, &next_pos);
        if (rc < 0) {
            return rc;
        }
        if (rc == COAP_DONE) {
            if (g_out_u32[2] == 1u) {
                /* Payload marker 0xFF encountered at `pos`. */
                has_marker = 1u;
                if (pos + 1u >= buf_len) {
                    return COAP_ERR_EMPTY_PAYLOAD;
                }
                payload_off = pos + 1u;
                payload_len = buf_len - payload_off;
            } else {
                payload_off = buf_len;
                payload_len = 0u;
            }
            break;
        }
        prev_opt = opt_num;
        pos = next_pos;
        count++;
    }

    g_out_u32[0] = payload_off;
    g_out_u32[1] = payload_len;
    g_out_u32[2] = count;
    g_out_u32[3] = has_marker;

    if (out_payload_off != NULL) {
        *out_payload_off = payload_off;
    }
    if (out_payload_len != NULL) {
        *out_payload_len = payload_len;
    }
    return COAP_OK;
}

/*
 * Counts valid options starting at `opt_start`.
 * Returns option count (>= 0) on success, or negative error code.
 */
WASM_EXPORT int32_t coap_count_options(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t opt_start
) {
    int32_t rc = coap_split_payload(buf, buf_len, opt_start, NULL, NULL);
    if (rc != COAP_OK) {
        return rc;
    }
    return (int32_t)g_out_u32[2];
}

/*
 * Finds the `occurrence`-th (0-indexed) option matching `target_opt_num`
 * starting at `opt_start`.
 * Writes val_off to g_out_u32[0] and val_len to g_out_u32[1].
 * Returns COAP_OK if found, COAP_ERR_NOT_FOUND if absent, or format error.
 */
WASM_EXPORT int32_t coap_find_option(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t opt_start,
    uint32_t target_opt_num,
    uint32_t occurrence,
    uint32_t *out_val_off,
    uint32_t *out_val_len
) {
    uint32_t pos = opt_start;
    uint32_t prev_opt = 0u;
    uint32_t seen = 0u;

    if (buf == NULL || opt_start > buf_len) {
        return COAP_ERR_INVALID;
    }

    for (;;) {
        uint32_t opt_num = 0u;
        uint32_t val_off = 0u;
        uint32_t val_len = 0u;
        uint32_t next_pos = pos;
        int32_t rc = coap_walk_option(buf, buf_len, pos, prev_opt,
                                      &opt_num, &val_off, &val_len, &next_pos);
        if (rc < 0) {
            return rc;
        }
        if (rc == COAP_DONE) {
            break;
        }
        if (opt_num == target_opt_num) {
            if (seen == occurrence) {
                g_out_u32[0] = val_off;
                g_out_u32[1] = val_len;
                if (out_val_off != NULL) {
                    *out_val_off = val_off;
                }
                if (out_val_len != NULL) {
                    *out_val_len = val_len;
                }
                return COAP_OK;
            }
            seen++;
        } else if (opt_num > target_opt_num) {
            break;
        }
        prev_opt = opt_num;
        pos = next_pos;
    }
    return COAP_ERR_NOT_FOUND;
}

/*
 * Validates a complete CoAP over UDP message (header + token + options + payload).
 * Enforces RFC 7252 Sec. 4.1: empty messages (code 0.00) must have TKL=0 and
 * no options or payload.
 * Writes summary to g_out_u32:
 *   [0] = type, [1] = code, [2] = msg_id, [3] = tkl,
 *   [4] = payload_off, [5] = payload_len, [6] = opt_count, [7] = header_len.
 */
WASM_EXPORT int32_t coap_udp_validate_message(const uint8_t *buf, uint32_t buf_len) {
    uint32_t type = 0u;
    uint32_t code = 0u;
    uint32_t msg_id = 0u;
    uint32_t tkl = 0u;
    uint32_t payload_off = 0u;
    uint32_t payload_len = 0u;
    uint32_t opt_count = 0u;
    int32_t hdr_len;
    int32_t rc;

    hdr_len = coap_udp_decode_header(buf, buf_len, &type, &code, &msg_id, &tkl);
    if (hdr_len < 0) {
        return hdr_len;
    }

    if (code == COAP_CODE_EMPTY) {
        if (tkl != 0u || buf_len != COAP_UDP_HEADER_LEN) {
            return COAP_ERR_BAD_CODE;
        }
        g_out_u32[0] = type;
        g_out_u32[1] = code;
        g_out_u32[2] = msg_id;
        g_out_u32[3] = 0u;
        g_out_u32[4] = buf_len;
        g_out_u32[5] = 0u;
        g_out_u32[6] = 0u;
        g_out_u32[7] = COAP_UDP_HEADER_LEN;
        return COAP_OK;
    }

    rc = coap_split_payload(buf, buf_len, (uint32_t)hdr_len, &payload_off, &payload_len);
    if (rc != COAP_OK) {
        return rc;
    }
    opt_count = g_out_u32[2];

    g_out_u32[0] = type;
    g_out_u32[1] = code;
    g_out_u32[2] = msg_id;
    g_out_u32[3] = tkl;
    g_out_u32[4] = payload_off;
    g_out_u32[5] = payload_len;
    g_out_u32[6] = opt_count;
    g_out_u32[7] = (uint32_t)hdr_len;
    return COAP_OK;
}

/* ---- RFC 8323 CoAP over TCP Framing Header Encode / Decode ---- */

/*
 * Computes the TCP framing header length for a given `data_len`
 * (length of Options + optional 0xFF Payload) and `tkl` (0..8).
 * Returns header bytes (2..14), or negative error code.
 */
WASM_EXPORT int32_t coap_tcp_header_size(uint32_t data_len, uint8_t tkl) {
    uint32_t ext_len;
    if (tkl > COAP_MAX_TOKEN_LEN) {
        return COAP_ERR_BAD_TKL;
    }
    ext_len = coap_ext_nibble_len(data_len);
    return (int32_t)(1u + ext_len + 1u + (uint32_t)tkl);
}

/*
 * Encodes an RFC 8323 CoAP over TCP framing header:
 *   byte 0: (len_nibble << 4) | tkl
 *   ext len: 0, 1 (+13), 2 (+269), or 4 (+65805) bytes big-endian
 *   code: 1 byte
 *   token: tkl bytes (0..8)
 * Returns bytes written, or negative error code.
 */
WASM_EXPORT int32_t coap_tcp_encode_header(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t data_len,
    uint8_t code,
    const uint8_t *token,
    uint8_t tkl
) {
    uint32_t len_nib;
    uint32_t ext_len;
    uint32_t hdr_len;
    uint32_t pos = 0u;

    if (out == NULL) {
        return COAP_ERR_INVALID;
    }
    if (tkl > COAP_MAX_TOKEN_LEN) {
        return COAP_ERR_BAD_TKL;
    }
    if (tkl > 0u && token == NULL) {
        return COAP_ERR_INVALID;
    }

    ext_len = coap_ext_nibble_len(data_len);
    hdr_len = 1u + ext_len + 1u + (uint32_t)tkl;
    if (out_cap < hdr_len) {
        return COAP_ERR_BUFFER_SMALL;
    }

    if (data_len < COAP_EXT_1B_BASE) {
        len_nib = data_len;
    } else if (data_len <= COAP_EXT_1B_MAX) {
        len_nib = COAP_EXT_1B_NIBBLE;
    } else if (data_len <= COAP_EXT_2B_MAX) {
        len_nib = COAP_EXT_2B_NIBBLE;
    } else {
        len_nib = COAP_EXT_4B_NIBBLE;
    }

    out[pos++] = (uint8_t)((len_nib << 4) | ((uint32_t)tkl & 0x0Fu));
    if (ext_len == 1u) {
        out[pos++] = (uint8_t)(data_len - COAP_EXT_1B_BASE);
    } else if (ext_len == 2u) {
        coap_write_be16(out + pos, data_len - COAP_EXT_2B_BASE);
        pos += 2u;
    } else if (ext_len == 4u) {
        coap_write_be32(out + pos, data_len - COAP_EXT_4B_BASE);
        pos += 4u;
    }

    out[pos++] = code;
    if (tkl > 0u) {
        coap_copy_bytes(out + pos, token, (uint32_t)tkl);
        pos += (uint32_t)tkl;
    }
    return (int32_t)pos;
}

/*
 * Decodes an RFC 8323 CoAP over TCP framing header.
 * Writes to g_out_u32:
 *   g_out_u32[0] = data_len (length of Options + optional 0xFF Payload)
 *   g_out_u32[1] = code
 *   g_out_u32[2] = tkl
 *   g_out_u32[3] = hdr_len (offset where Options begin)
 *   g_out_u32[4] = total_frame_len (hdr_len + data_len, or 0 on overflow)
 * Returns hdr_len on success, or negative error code.
 */
WASM_EXPORT int32_t coap_tcp_decode_header(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_data_len,
    uint32_t *out_code,
    uint32_t *out_tkl
) {
    uint32_t len_nib;
    uint32_t tkl;
    uint32_t data_len = 0u;
    uint32_t pos = 1u;
    uint32_t code;
    uint32_t hdr_len;
    uint32_t total_len;

    if (buf == NULL) {
        return COAP_ERR_INVALID;
    }
    if (buf_len < 2u) {
        return COAP_ERR_TRUNCATED;
    }

    len_nib = ((uint32_t)buf[0] >> 4) & 0x0Fu;
    tkl = (uint32_t)buf[0] & 0x0Fu;
    if (tkl > COAP_MAX_TOKEN_LEN) {
        return COAP_ERR_BAD_TKL;
    }

    if (len_nib < COAP_EXT_1B_NIBBLE) {
        data_len = len_nib;
    } else if (len_nib == COAP_EXT_1B_NIBBLE) {
        if (buf_len < 3u) {
            return COAP_ERR_TRUNCATED;
        }
        data_len = (uint32_t)buf[pos] + COAP_EXT_1B_BASE;
        pos += 1u;
    } else if (len_nib == COAP_EXT_2B_NIBBLE) {
        if (buf_len < 4u) {
            return COAP_ERR_TRUNCATED;
        }
        data_len = (uint32_t)coap_read_be16(buf + pos) + COAP_EXT_2B_BASE;
        pos += 2u;
    } else {
        uint32_t ext32;
        if (buf_len < 6u) {
            return COAP_ERR_TRUNCATED;
        }
        ext32 = coap_read_be32(buf + pos);
        if (ext32 > (0xFFFFFFFFu - COAP_EXT_4B_BASE)) {
            return COAP_ERR_OVERFLOW;
        }
        data_len = ext32 + COAP_EXT_4B_BASE;
        pos += 4u;
    }

    if (buf_len - pos < 1u + tkl) {
        return COAP_ERR_TRUNCATED;
    }
    code = (uint32_t)buf[pos++];
    hdr_len = pos + tkl;
    if (data_len > (0xFFFFFFFFu - hdr_len)) {
        return COAP_ERR_OVERFLOW;
    }
    total_len = hdr_len + data_len;

    g_out_u32[0] = data_len;
    g_out_u32[1] = code;
    g_out_u32[2] = tkl;
    g_out_u32[3] = hdr_len;
    g_out_u32[4] = total_len;

    if (out_data_len != NULL) {
        *out_data_len = data_len;
    }
    if (out_code != NULL) {
        *out_code = code;
    }
    if (out_tkl != NULL) {
        *out_tkl = tkl;
    }
    return (int32_t)hdr_len;
}

/* ---- RFC 7959 Block1 / Block2 option helpers ---- */

WASM_EXPORT int32_t coap_encode_block_value(uint32_t num, uint8_t more, uint8_t szx) {
    if (szx > 6u) {
        return COAP_ERR_BAD_SZX;
    }
    if (num > 0xFFFFFu) {
        return COAP_ERR_OVERFLOW;
    }
    return (int32_t)((num << 4) | ((more != 0u ? 1u : 0u) << 3) | ((uint32_t)szx & 0x07u));
}

WASM_EXPORT int32_t coap_decode_block_value(uint32_t raw) {
    uint32_t szx = raw & 0x07u;
    uint32_t more = (raw >> 3) & 0x01u;
    uint32_t num = raw >> 4;
    if (szx > 6u) {
        return COAP_ERR_BAD_SZX;
    }
    g_out_u32[0] = num;
    g_out_u32[1] = more;
    g_out_u32[2] = szx;
    g_out_u32[3] = 1u << (szx + 4u);
    return COAP_OK;
}
