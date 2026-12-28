/*
 * Modern Windows WebSocket Protocol Component API (websocket.dll / websocket.h)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - IETF RFC 6455 (The WebSocket Protocol):
 *       Section 1.3 (Opening Handshake, GUID 258EAFA5-E914-47DA-95CA-C5AB0DC85B11)
 *       Section 4.1 (Client Requirements, Sec-WebSocket-Key 16-byte Base64)
 *       Section 4.2 (Server Requirements, Sec-WebSocket-Version 13, Accept key)
 *       Section 5.2 (Base Framing Protocol, 2..14 byte headers, FIN/RSV/opcode/mask/len)
 *       Section 5.3 (Client-to-Server Masking, 4-byte XOR)
 *       Section 5.5 (Control Frames: close/ping/pong, FIN=1, payload <= 125)
 *       Section 7.4 (Close Status Codes: 1000..1003, 1007..1011, 3000..4999)
 *       Section 8.1 (UTF-8 handling for text frames and close reasons)
 *   - NIST FIPS 180-4 (Secure Hash Standard):
 *       Section 6.1 (SHA-1 message digest, 160-bit / 20-byte output)
 *   - IETF RFC 4648 (The Base16, Base32, and Base64 Data Encodings):
 *       Section 4 (Standard Base64 alphabet with '=' padding)
 *   - IETF RFC 3629 (UTF-8, a transformation format of ISO 10646):
 *       Strict validation rejecting overlong encodings, surrogates, and > U+10FFFF
 *   - Windows SDK websocket.h:
 *       WEB_SOCKET_HANDLE, WEB_SOCKET_PROPERTY, WEB_SOCKET_PROPERTY_TYPE,
 *       WEB_SOCKET_HTTP_HEADER, WEB_SOCKET_BUFFER_TYPE, WEB_SOCKET_CLOSE_STATUS,
 *       WEB_SOCKET_ACTION, WebSocketCreateClientHandle, WebSocketCreateServerHandle,
 *       WebSocketDeleteHandle, WebSocketBeginClientHandshake,
 *       WebSocketEndClientHandshake, WebSocketBeginServerHandshake,
 *       WebSocketEndServerHandshake, WebSocketSend, WebSocketReceive,
 *       WebSocketGetAction, WebSocketCompleteAction, WebSocketAbortHandle,
 *       WebSocketGetGlobalProperty
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef int32_t  HRESULT;
typedef char     CHAR;
typedef CHAR    *PCHAR;
typedef void    *PVOID;
typedef uint32_t WEB_SOCKET_HANDLE;

/* ---- HRESULT / error codes ---- */

#define WS_S_OK                            ((HRESULT)0x00000000)
#define WS_E_INVALIDARG                    ((HRESULT)0x80070057)
#define WS_E_OUTOFMEMORY                   ((HRESULT)0x8007000E)
#define WS_E_FAIL                          ((HRESULT)0x80004005)
#define WS_E_INVALID_STATE                 ((HRESULT)0x8007139F)
#define WS_E_NOT_FOUND                     ((HRESULT)0x80070490)
#define WS_E_INVALID_HEADER                ((HRESULT)0x83760002)
#define WS_E_INVALID_PROTOCOL_OPERATION    ((HRESULT)0x83760004)
#define WS_E_INVALID_DATA_TYPE             ((HRESULT)0x83760005)

/* ---- WebSocket constants (websocket.h & RFC 6455) ---- */

#define WS_MAX_HANDLES         16u
#define WS_HANDLE_MAGIC        0x57530000u
#define WS_SCRATCH_SIZE        16384u
#define WS_PROTOCOL_VERSION    13u
#define WS_GUID_LEN            36u
#define WS_CLIENT_KEY_RAW_LEN  16u
#define WS_CLIENT_KEY_B64_LEN  24u
#define WS_ACCEPT_KEY_B64_LEN  28u
#define WS_MAX_OUT_HEADERS     6u
#define WS_DEFAULT_BUF_SIZE    4096u
#define WS_MAX_CONTROL_LEN     125u
#define WS_DEFAULT_KEEPALIVE   30000u

/* RFC 6455 Section 1.3 GUID */
static const BYTE k_ws_guid[WS_GUID_LEN] = {
    '2','5','8','E','A','F','A','5','-','E','9','1','4','-','4','7','D','A',
    '-','9','5','C','A','-','C','5','A','B','0','D','C','8','5','B','1','1'
};

/* RFC 6455 opcodes */
enum {
    WS_OPCODE_CONTINUATION = 0x0,
    WS_OPCODE_TEXT         = 0x1,
    WS_OPCODE_BINARY       = 0x2,
    WS_OPCODE_CLOSE        = 0x8,
    WS_OPCODE_PING         = 0x9,
    WS_OPCODE_PONG         = 0xA
};

/* Frame header parse error codes */
enum {
    WS_PARSE_NEED_MORE     =  0,
    WS_PARSE_ERR_NULL      = -1,
    WS_PARSE_ERR_RSV       = -2,
    WS_PARSE_ERR_OPCODE    = -3,
    WS_PARSE_ERR_CTRL_FRAG = -4,
    WS_PARSE_ERR_CTRL_LEN  = -5,
    WS_PARSE_ERR_LEN_16    = -6,
    WS_PARSE_ERR_LEN_64    = -7,
    WS_PARSE_ERR_LEN_MSB   = -8,
    WS_PARSE_ERR_MASK      = -9
};

/* WEB_SOCKET_CLOSE_STATUS */
enum {
    WEB_SOCKET_SUCCESS_CLOSE_STATUS                = 1000,
    WEB_SOCKET_ENDPOINT_UNAVAILABLE_CLOSE_STATUS   = 1001,
    WEB_SOCKET_PROTOCOL_ERROR_CLOSE_STATUS         = 1002,
    WEB_SOCKET_INVALID_DATA_TYPE_CLOSE_STATUS      = 1003,
    WEB_SOCKET_EMPTY_CLOSE_STATUS                  = 1005,
    WEB_SOCKET_ABORTED_CLOSE_STATUS                = 1006,
    WEB_SOCKET_INVALID_PAYLOAD_CLOSE_STATUS        = 1007,
    WEB_SOCKET_POLICY_VIOLATION_CLOSE_STATUS       = 1008,
    WEB_SOCKET_MESSAGE_TOO_BIG_CLOSE_STATUS        = 1009,
    WEB_SOCKET_UNSUPPORTED_EXTENSIONS_CLOSE_STATUS = 1010,
    WEB_SOCKET_SERVER_ERROR_CLOSE_STATUS           = 1011,
    WEB_SOCKET_SECURE_HANDSHAKE_ERROR_CLOSE_STATUS = 1015
};

/* WEB_SOCKET_PROPERTY_TYPE */
enum {
    WEB_SOCKET_RECEIVE_BUFFER_SIZE_PROPERTY_TYPE        = 0,
    WEB_SOCKET_SEND_BUFFER_SIZE_PROPERTY_TYPE           = 1,
    WEB_SOCKET_DISABLE_MASKING_PROPERTY_TYPE            = 2,
    WEB_SOCKET_ALLOCATED_BUFFER_PROPERTY_TYPE           = 3,
    WEB_SOCKET_DISABLE_UTF8_VERIFICATION_PROPERTY_TYPE  = 4,
    WEB_SOCKET_KEEPALIVE_INTERVAL_PROPERTY_TYPE         = 5,
    WEB_SOCKET_SUPPORTED_VERSIONS_PROPERTY_TYPE         = 6
};

/* WEB_SOCKET_BUFFER_TYPE */
enum {
    WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE     = (int32_t)0x80000000u,
    WEB_SOCKET_UTF8_FRAGMENT_BUFFER_TYPE    = (int32_t)0x80000001u,
    WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE   = (int32_t)0x80000002u,
    WEB_SOCKET_BINARY_FRAGMENT_BUFFER_TYPE  = (int32_t)0x80000003u,
    WEB_SOCKET_CLOSE_BUFFER_TYPE            = (int32_t)0x80000004u,
    WEB_SOCKET_PING_PONG_BUFFER_TYPE        = (int32_t)0x80000005u,
    WEB_SOCKET_UNSOLICITED_PONG_BUFFER_TYPE = (int32_t)0x80000006u
};

/* WEB_SOCKET_ACTION */
enum {
    WEB_SOCKET_NO_ACTION                        = 0,
    WEB_SOCKET_SEND_TO_NETWORK_ACTION           = 1,
    WEB_SOCKET_INDICATE_SEND_COMPLETE_ACTION    = 2,
    WEB_SOCKET_RECEIVE_FROM_NETWORK_ACTION      = 3,
    WEB_SOCKET_INDICATE_RECEIVE_COMPLETE_ACTION = 4
};

/* Handle lifecycle states */
enum {
    WS_STATE_FREE                  = 0,
    WS_STATE_INIT                  = 1,
    WS_STATE_CLIENT_HANDSHAKE_SENT = 2,
    WS_STATE_SERVER_HANDSHAKE_SENT = 3,
    WS_STATE_OPEN                  = 4,
    WS_STATE_CLOSE_SENT            = 5,
    WS_STATE_CLOSE_RECV            = 6,
    WS_STATE_CLOSED                = 7,
    WS_STATE_ABORTED               = 8
};

/* ---- Public structs (matching websocket.h layout on ILP32) ---- */

typedef struct {
    ULONG Type;
    PVOID pvValue;
    ULONG ulValueSize;
} WEB_SOCKET_PROPERTY;

typedef struct {
    PCHAR Name;
    ULONG NameLength;
    PCHAR Value;
    ULONG ValueLength;
} WEB_SOCKET_HTTP_HEADER;

typedef struct {
    PVOID pbBuffer;
    ULONG ulBufferLength;
} WEB_SOCKET_DATA_BUFFER;

typedef struct {
    BYTE     fin;
    BYTE     rsv;
    BYTE     opcode;
    BYTE     masked;
    uint32_t header_len;
    uint32_t mask_key;
    uint64_t payload_len;
} ws_frame_header_t;

/* ---- Internal handle state ---- */

typedef struct {
    uint32_t in_use;
    uint32_t is_server;
    uint32_t state;
    uint32_t recv_buf_size;
    uint32_t send_buf_size;
    uint32_t disable_masking;
    uint32_t disable_utf8;
    uint32_t keepalive_ms;
    uint32_t generation;
    uint32_t pending_action;
    int32_t  pending_buf_type;
    uint32_t pending_context;
    uint32_t pending_len;
    uint32_t send_utf8_state;
    uint32_t recv_utf8_state;
    BYTE     client_key[WS_CLIENT_KEY_B64_LEN + 1u];
    BYTE     accept_key[WS_ACCEPT_KEY_B64_LEN + 1u];
    BYTE     subprotocol[64];
    uint32_t subprotocol_len;
    WEB_SOCKET_HTTP_HEADER out_headers[WS_MAX_OUT_HEADERS];
    uint32_t out_header_count;
} ws_handle_t;

static ws_handle_t g_handles[WS_MAX_HANDLES];
static uint32_t g_next_gen = 1u;
static uint32_t g_prng_state = 0x6D2B79F5u;
static BYTE g_scratch[WS_SCRATCH_SIZE];

/* ---- Freestanding memory & string helpers ---- */

static void ws_memcpy(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static void ws_memset(BYTE *dst, BYTE val, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = val;
    }
}

static BYTE ws_tolower(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

static int ws_eq_ci(const BYTE *a, uint32_t a_len, const char *b) {
    uint32_t i = 0;
    while (b[i] != '\0') {
        if (i >= a_len) return 0;
        if (ws_tolower(a[i]) != ws_tolower((BYTE)b[i])) return 0;
        i++;
    }
    return (i == a_len) ? 1 : 0;
}

static uint32_t ws_cstr_len(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') n++;
    return n;
}

static uint32_t ws_trim_and_copy(const BYTE *src, uint32_t len, BYTE *dst, uint32_t cap) {
    uint32_t start = 0;
    uint32_t end = len;
    uint32_t out_len;
    while (start < end && (src[start] == ' ' || src[start] == '\t')) start++;
    while (end > start && (src[end - 1] == ' ' || src[end - 1] == '\t')) end--;
    out_len = end - start;
    if (out_len > cap) return 0xFFFFFFFFu;
    ws_memcpy(dst, src + start, out_len);
    return out_len;
}

static uint32_t ws_prng_next(void) {
    uint32_t x = g_prng_state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    g_prng_state = x;
    return x;
}

/* ---- FIPS 180-4 SHA-1 ---- */

typedef struct {
    uint32_t state[5];
    uint64_t bit_count;
    BYTE     block[64];
    uint32_t block_len;
} ws_sha1_ctx_t;

static uint32_t ws_rotl32(uint32_t v, uint32_t n) {
    return (v << n) | (v >> (32u - n));
}

static uint32_t ws_load_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void ws_store_be32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static uint64_t ws_load_be64(const BYTE *p) {
    return ((uint64_t)ws_load_be32(p) << 32) | (uint64_t)ws_load_be32(p + 4);
}

static void ws_store_be64(BYTE *p, uint64_t v) {
    ws_store_be32(p,     (uint32_t)(v >> 32));
    ws_store_be32(p + 4, (uint32_t)(v & 0xFFFFFFFFu));
}

static void ws_sha1_transform(ws_sha1_ctx_t *ctx, const BYTE *block) {
    uint32_t w[80];
    uint32_t a, b, c, d, e, f, k, tmp;
    uint32_t i;

    for (i = 0; i < 16u; i++) {
        w[i] = ws_load_be32(block + i * 4u);
    }
    for (i = 16u; i < 80u; i++) {
        w[i] = ws_rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];

    for (i = 0; i < 80u; i++) {
        if (i < 20u) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (i < 40u) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (i < 60u) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        tmp = ws_rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = ws_rotl32(b, 30u);
        b = a;
        a = tmp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

static void ws_sha1_init(ws_sha1_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->bit_count = 0u;
    ctx->block_len = 0u;
}

static void ws_sha1_update(ws_sha1_ctx_t *ctx, const BYTE *data, uint32_t len) {
    uint32_t i = 0;
    ctx->bit_count += (uint64_t)len * 8u;
    while (i < len) {
        uint32_t space = 64u - ctx->block_len;
        uint32_t take = (len - i < space) ? (len - i) : space;
        ws_memcpy(ctx->block + ctx->block_len, data + i, take);
        ctx->block_len += take;
        i += take;
        if (ctx->block_len == 64u) {
            ws_sha1_transform(ctx, ctx->block);
            ctx->block_len = 0u;
        }
    }
}

static void ws_sha1_final(ws_sha1_ctx_t *ctx, BYTE *digest20) {
    uint32_t i;
    ctx->block[ctx->block_len++] = 0x80u;
    if (ctx->block_len > 56u) {
        while (ctx->block_len < 64u) {
            ctx->block[ctx->block_len++] = 0x00u;
        }
        ws_sha1_transform(ctx, ctx->block);
        ctx->block_len = 0u;
    }
    while (ctx->block_len < 56u) {
        ctx->block[ctx->block_len++] = 0x00u;
    }
    ws_store_be64(ctx->block + 56u, ctx->bit_count);
    ws_sha1_transform(ctx, ctx->block);
    for (i = 0; i < 5u; i++) {
        ws_store_be32(digest20 + i * 4u, ctx->state[i]);
    }
}

/* ---- RFC 4648 Section 4 Base64 ---- */

static const BYTE k_b64_table[64] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static int ws_b64_decode_char(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
    if (c >= 'a' && c <= 'z') return (int)(c - 'a' + 26);
    if (c >= '0' && c <= '9') return (int)(c - '0' + 52);
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

WASM_EXPORT
uint32_t ws_base64_encode(const BYTE *in, uint32_t in_len, BYTE *out, uint32_t out_cap) {
    uint32_t out_len = ((in_len + 2u) / 3u) * 4u;
    uint32_t i = 0;
    uint32_t o = 0;
    if (!out || (in_len > 0 && !in)) return 0u;
    if (out_cap < out_len) return 0u;
    while (i + 3u <= in_len) {
        uint32_t v = ((uint32_t)in[i] << 16) |
                     ((uint32_t)in[i + 1u] << 8) |
                     ((uint32_t)in[i + 2u]);
        out[o++] = k_b64_table[(v >> 18) & 0x3Fu];
        out[o++] = k_b64_table[(v >> 12) & 0x3Fu];
        out[o++] = k_b64_table[(v >> 6)  & 0x3Fu];
        out[o++] = k_b64_table[v & 0x3Fu];
        i += 3u;
    }
    if (i < in_len) {
        uint32_t rem = in_len - i;
        uint32_t v = (uint32_t)in[i] << 16;
        if (rem == 2u) v |= (uint32_t)in[i + 1u] << 8;
        out[o++] = k_b64_table[(v >> 18) & 0x3Fu];
        out[o++] = k_b64_table[(v >> 12) & 0x3Fu];
        out[o++] = (rem == 2u) ? k_b64_table[(v >> 6) & 0x3Fu] : '=';
        out[o++] = '=';
    }
    return o;
}

WASM_EXPORT
uint32_t ws_sha1(const BYTE *data, uint32_t len, BYTE *out20) {
    ws_sha1_ctx_t ctx;
    if (!out20 || (len > 0 && !data)) return 0u;
    ws_sha1_init(&ctx);
    if (len > 0) ws_sha1_update(&ctx, data, len);
    ws_sha1_final(&ctx, out20);
    return 20u;
}

/* ---- Scratch buffer accessors (for zero-import JS testing) ---- */

WASM_EXPORT
BYTE *ws_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
uint32_t ws_scratch_size(void) {
    return WS_SCRATCH_SIZE;
}

/* ---- RFC 6455 Sec-WebSocket-Key & Sec-WebSocket-Accept ---- */

WASM_EXPORT
uint32_t ws_validate_client_key(const BYTE *client_key, uint32_t len) {
    uint32_t i;
    int last;
    if (!client_key || len != WS_CLIENT_KEY_B64_LEN) return 0u;
    if (client_key[22] != '=' || client_key[23] != '=') return 0u;
    for (i = 0; i < 22u; i++) {
        if (ws_b64_decode_char(client_key[i]) < 0) return 0u;
    }
    /* For 16 raw bytes encoded in Base64, the 22nd char has 4 zero trailing bits. */
    last = ws_b64_decode_char(client_key[21]);
    if (last < 0 || (last & 0x0Fu) != 0) return 0u;
    return 1u;
}

WASM_EXPORT
uint32_t ws_compute_accept_key(const BYTE *client_key, uint32_t client_key_len,
                               BYTE *out, uint32_t out_cap) {
    ws_sha1_ctx_t ctx;
    BYTE digest[20];
    if (!client_key || client_key_len == 0u || !out || out_cap < WS_ACCEPT_KEY_B64_LEN) {
        return 0u;
    }
    ws_sha1_init(&ctx);
    ws_sha1_update(&ctx, client_key, client_key_len);
    ws_sha1_update(&ctx, k_ws_guid, WS_GUID_LEN);
    ws_sha1_final(&ctx, digest);
    ws_base64_encode(digest, 20u, out, out_cap);
    if (out_cap > WS_ACCEPT_KEY_B64_LEN) {
        out[WS_ACCEPT_KEY_B64_LEN] = '\0';
    }
    return WS_ACCEPT_KEY_B64_LEN;
}

WASM_EXPORT
uint32_t ws_verify_accept_key(const BYTE *client_key, uint32_t client_key_len,
                              const BYTE *accept_key, uint32_t accept_key_len) {
    BYTE expected[WS_ACCEPT_KEY_B64_LEN];
    uint32_t i;
    BYTE diff = 0u;
    if (!accept_key || accept_key_len != WS_ACCEPT_KEY_B64_LEN) return 0u;
    if (ws_compute_accept_key(client_key, client_key_len, expected, sizeof(expected)) != WS_ACCEPT_KEY_B64_LEN) {
        return 0u;
    }
    for (i = 0; i < WS_ACCEPT_KEY_B64_LEN; i++) {
        diff |= (BYTE)(expected[i] ^ accept_key[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

/* ---- RFC 6455 Section 7.4 Close status code validation ---- */

WASM_EXPORT
uint32_t ws_is_valid_close_code(WORD code) {
    if (code >= 1000u && code <= 1003u) return 1u;
    if (code >= 1007u && code <= 1011u) return 1u;
    if (code >= 3000u && code <= 4999u) return 1u;
    return 0u;
}

/* ---- RFC 3629 / RFC 6455 Section 8.1 strict UTF-8 validator ---- */

/*
 * Streaming UTF-8 decoder state:
 *   bits 0..2: remaining continuation bytes expected (0..3)
 *   bits 3..3: error latch (1 = invalid)
 *   bits 4..24: accumulated code point (21 bits)
 *   bits 25..26: original sequence byte length (0 for ASCII, 2..4 for multibyte)
 */
#define WS_UTF8_ERR_BIT (1u << 3)

WASM_EXPORT
uint32_t ws_utf8_step(uint32_t *state_inout, BYTE b) {
    uint32_t st = *state_inout;
    uint32_t rem = st & 0x7u;
    uint32_t cp;
    uint32_t seq_len;

    if (st & WS_UTF8_ERR_BIT) return 0u;

    if (rem == 0u) {
        if (b < 0x80u) {
            *state_inout = 0u;
            return 1u;
        }
        if (b >= 0xC2u && b <= 0xDFu) {
            cp = (uint32_t)(b & 0x1Fu);
            *state_inout = 1u | (cp << 4) | (2u << 25);
            return 1u;
        }
        if (b >= 0xE0u && b <= 0xEFu) {
            cp = (uint32_t)(b & 0x0Fu);
            *state_inout = 2u | (cp << 4) | (3u << 25);
            return 1u;
        }
        if (b >= 0xF0u && b <= 0xF4u) {
            cp = (uint32_t)(b & 0x07u);
            *state_inout = 3u | (cp << 4) | (4u << 25);
            return 1u;
        }
        *state_inout = WS_UTF8_ERR_BIT;
        return 0u;
    }

    if ((b & 0xC0u) != 0x80u) {
        *state_inout = WS_UTF8_ERR_BIT;
        return 0u;
    }

    cp = ((st >> 4) & 0x1FFFFFu);
    seq_len = (st >> 25) & 0x3u;
    if (seq_len == 0u) seq_len = 4u;
    cp = (cp << 6) | (uint32_t)(b & 0x3Fu);
    rem--;

    if (rem == 0u) {
        /* Reject overlong, surrogate, and > U+10FFFF code points. */
        if (seq_len == 2u && cp < 0x80u) { *state_inout = WS_UTF8_ERR_BIT; return 0u; }
        if (seq_len == 3u && (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu))) {
            *state_inout = WS_UTF8_ERR_BIT;
            return 0u;
        }
        if (seq_len == 4u && (cp < 0x10000u || cp > 0x10FFFFu)) {
            *state_inout = WS_UTF8_ERR_BIT;
            return 0u;
        }
        *state_inout = 0u;
        return 1u;
    }

    *state_inout = rem | (cp << 4) | ((seq_len & 0x3u) << 25);
    return 1u;
}

WASM_EXPORT
uint32_t ws_utf8_validate(const BYTE *data, uint32_t len) {
    uint32_t state = 0u;
    uint32_t i;
    if (len > 0u && !data) return 0u;
    for (i = 0; i < len; i++) {
        if (!ws_utf8_step(&state, data[i])) return 0u;
    }
    return (state == 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ws_utf8_validate_stream(const BYTE *data, uint32_t len, uint32_t *state_inout, uint32_t is_final) {
    uint32_t i;
    if (!state_inout || (len > 0u && !data)) return 0u;
    for (i = 0; i < len; i++) {
        if (!ws_utf8_step(state_inout, data[i])) return 0u;
    }
    if (is_final && *state_inout != 0u) {
        *state_inout = WS_UTF8_ERR_BIT;
        return 0u;
    }
    return 1u;
}

/* ---- RFC 6455 Frame Header Pack / Parse / Validate & XOR Masking ---- */

WASM_EXPORT
uint32_t ws_is_valid_opcode(BYTE opcode) {
    return (opcode == WS_OPCODE_CONTINUATION ||
            opcode == WS_OPCODE_TEXT ||
            opcode == WS_OPCODE_BINARY ||
            opcode == WS_OPCODE_CLOSE ||
            opcode == WS_OPCODE_PING ||
            opcode == WS_OPCODE_PONG) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ws_is_control_opcode(BYTE opcode) {
    return ((opcode & 0x08u) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ws_frame_header_size(uint64_t payload_len, uint32_t masked) {
    uint32_t sz = 2u;
    if (payload_len > 65535u) {
        sz += 8u;
    } else if (payload_len > 125u) {
        sz += 2u;
    }
    if (masked) sz += 4u;
    return sz;
}

WASM_EXPORT
uint32_t ws_frame_header_pack(BYTE *out, uint32_t out_cap,
                              BYTE fin, BYTE rsv, BYTE opcode,
                              uint32_t masked, uint32_t mask_key,
                              uint64_t payload_len) {
    uint32_t need;
    uint32_t pos = 2u;
    if (!out) return 0u;
    if (fin > 1u || rsv > 7u) return 0u;
    if (!ws_is_valid_opcode(opcode)) return 0u;
    if ((payload_len >> 63) != 0u) return 0u;
    if (ws_is_control_opcode(opcode)) {
        if (!fin || payload_len > WS_MAX_CONTROL_LEN) return 0u;
    }
    need = ws_frame_header_size(payload_len, masked);
    if (out_cap < need) return 0u;

    out[0] = (BYTE)((fin ? 0x80u : 0x00u) | ((uint32_t)rsv << 4) | (opcode & 0x0Fu));
    if (payload_len <= 125u) {
        out[1] = (BYTE)((masked ? 0x80u : 0x00u) | (BYTE)payload_len);
    } else if (payload_len <= 65535u) {
        out[1] = (BYTE)((masked ? 0x80u : 0x00u) | 126u);
        out[pos++] = (BYTE)((payload_len >> 8) & 0xFFu);
        out[pos++] = (BYTE)(payload_len & 0xFFu);
    } else {
        out[1] = (BYTE)((masked ? 0x80u : 0x00u) | 127u);
        ws_store_be64(out + pos, payload_len);
        pos += 8u;
    }
    if (masked) {
        ws_store_be32(out + pos, mask_key);
        pos += 4u;
    }
    return pos;
}

/*
 * require_masked:
 *   0 = must be unmasked (server->client)
 *   1 = must be masked (client->server)
 *   2 = allow either
 * allow_rsv_mask: bitmask of permitted RSV bits (0x0..0x7, where bit 0=RSV3, bit 1=RSV2, bit 2=RSV1)
 */
WASM_EXPORT
int32_t ws_frame_header_parse(const BYTE *in, uint32_t in_len,
                              ws_frame_header_t *out,
                              uint32_t require_masked,
                              uint32_t allow_rsv_mask) {
    BYTE b0, b1, fin, rsv, opcode, masked, len7;
    uint32_t pos = 2u;
    uint64_t plen;
    uint32_t mkey = 0u;

    if (!in || !out) return WS_PARSE_ERR_NULL;
    if (in_len < 2u) return WS_PARSE_NEED_MORE;

    b0 = in[0];
    b1 = in[1];
    fin = (BYTE)((b0 >> 7) & 0x01u);
    rsv = (BYTE)((b0 >> 4) & 0x07u);
    opcode = (BYTE)(b0 & 0x0Fu);
    masked = (BYTE)((b1 >> 7) & 0x01u);
    len7 = (BYTE)(b1 & 0x7Fu);

    if ((rsv & (BYTE)(~allow_rsv_mask)) != 0u) return WS_PARSE_ERR_RSV;
    if (!ws_is_valid_opcode(opcode)) return WS_PARSE_ERR_OPCODE;
    if (ws_is_control_opcode(opcode)) {
        if (!fin) return WS_PARSE_ERR_CTRL_FRAG;
        if (len7 > WS_MAX_CONTROL_LEN) return WS_PARSE_ERR_CTRL_LEN;
    }
    if (require_masked == 0u && masked != 0u) return WS_PARSE_ERR_MASK;
    if (require_masked == 1u && masked == 0u) return WS_PARSE_ERR_MASK;

    if (len7 <= 125u) {
        plen = (uint64_t)len7;
    } else if (len7 == 126u) {
        if (in_len < 4u) return WS_PARSE_NEED_MORE;
        plen = ((uint64_t)in[2] << 8) | (uint64_t)in[3];
        if (plen < 126u) return WS_PARSE_ERR_LEN_16;
        pos = 4u;
    } else {
        if (in_len < 10u) return WS_PARSE_NEED_MORE;
        plen = ws_load_be64(in + 2);
        if ((plen >> 63) != 0u) return WS_PARSE_ERR_LEN_MSB;
        if (plen < 65536u) return WS_PARSE_ERR_LEN_64;
        pos = 10u;
    }

    if (masked) {
        if (in_len < pos + 4u) return WS_PARSE_NEED_MORE;
        mkey = ws_load_be32(in + pos);
        pos += 4u;
    }

    out->fin = fin;
    out->rsv = rsv;
    out->opcode = opcode;
    out->masked = masked;
    out->header_len = pos;
    out->mask_key = mkey;
    out->payload_len = plen;
    return (int32_t)pos;
}

WASM_EXPORT
uint32_t ws_frame_mask_xor(BYTE *data, uint32_t len, uint32_t mask_key, uint32_t offset) {
    BYTE k[4];
    uint32_t i;
    if (len > 0u && !data) return 0u;
    ws_store_be32(k, mask_key);
    for (i = 0; i < len; i++) {
        data[i] ^= k[(offset + i) & 3u];
    }
    return len;
}

WASM_EXPORT
uint32_t ws_frame_mask_xor_bytes(BYTE *data, uint32_t len, const BYTE *key4, uint32_t offset) {
    uint32_t i;
    if (!key4 || (len > 0u && !data)) return 0u;
    for (i = 0; i < len; i++) {
        data[i] ^= key4[(offset + i) & 3u];
    }
    return len;
}

WASM_EXPORT
uint32_t ws_frame_encode(BYTE *out, uint32_t out_cap,
                         BYTE fin, BYTE rsv, BYTE opcode,
                         uint32_t masked, uint32_t mask_key,
                         const BYTE *payload, uint32_t payload_len) {
    uint32_t hlen;
    if (payload_len > 0u && !payload) return 0u;
    hlen = ws_frame_header_pack(out, out_cap, fin, rsv, opcode, masked, mask_key, (uint64_t)payload_len);
    if (hlen == 0u) return 0u;
    if (out_cap - hlen < payload_len) return 0u;
    if (payload_len > 0u) {
        ws_memcpy(out + hlen, payload, payload_len);
        if (masked) {
            ws_frame_mask_xor(out + hlen, payload_len, mask_key, 0u);
        }
    }
    return hlen + payload_len;
}

WASM_EXPORT
int32_t ws_frame_decode(const BYTE *in, uint32_t in_len,
                        ws_frame_header_t *hdr_out,
                        BYTE *payload_out, uint32_t payload_cap,
                        uint32_t require_masked, uint32_t allow_rsv_mask) {
    ws_frame_header_t hdr;
    int32_t hres = ws_frame_header_parse(in, in_len, &hdr, require_masked, allow_rsv_mask);
    uint32_t plen;
    if (hres <= 0) return hres;
    if (hdr.payload_len > (uint64_t)(in_len - hdr.header_len)) return WS_PARSE_NEED_MORE;
    plen = (uint32_t)hdr.payload_len;
    if (payload_out && plen > 0u) {
        if (payload_cap < plen) return WS_PARSE_ERR_NULL;
        ws_memcpy(payload_out, in + hdr.header_len, plen);
        if (hdr.masked) {
            ws_frame_mask_xor(payload_out, plen, hdr.mask_key, 0u);
        }
    }
    if (hdr_out) *hdr_out = hdr;
    return (int32_t)(hdr.header_len + plen);
}

/* ---- Handle pool helpers ---- */

static ws_handle_t *ws_resolve_handle(WEB_SOCKET_HANDLE handle) {
    uint32_t idx;
    if ((handle & 0xFFFF0000u) != WS_HANDLE_MAGIC) return NULL;
    idx = handle & 0xFFFFu;
    if (idx >= WS_MAX_HANDLES) return NULL;
    if (!g_handles[idx].in_use) return NULL;
    return &g_handles[idx];
}

static HRESULT ws_apply_properties(ws_handle_t *h,
                                   const WEB_SOCKET_PROPERTY *props,
                                   ULONG prop_count) {
    ULONG i;
    if (prop_count > 0u && !props) return WS_E_INVALIDARG;
    for (i = 0; i < prop_count; i++) {
        const WEB_SOCKET_PROPERTY *p = &props[i];
        if (!p->pvValue) return WS_E_INVALIDARG;
        switch (p->Type) {
        case WEB_SOCKET_RECEIVE_BUFFER_SIZE_PROPERTY_TYPE:
            if (p->ulValueSize != sizeof(ULONG)) return WS_E_INVALIDARG;
            h->recv_buf_size = *(const ULONG *)p->pvValue;
            if (h->recv_buf_size == 0u) return WS_E_INVALIDARG;
            break;
        case WEB_SOCKET_SEND_BUFFER_SIZE_PROPERTY_TYPE:
            if (p->ulValueSize != sizeof(ULONG)) return WS_E_INVALIDARG;
            h->send_buf_size = *(const ULONG *)p->pvValue;
            if (h->send_buf_size == 0u) return WS_E_INVALIDARG;
            break;
        case WEB_SOCKET_DISABLE_MASKING_PROPERTY_TYPE:
            if (p->ulValueSize != sizeof(BOOL)) return WS_E_INVALIDARG;
            h->disable_masking = (*(const BOOL *)p->pvValue) ? 1u : 0u;
            break;
        case WEB_SOCKET_DISABLE_UTF8_VERIFICATION_PROPERTY_TYPE:
            if (p->ulValueSize != sizeof(BOOL)) return WS_E_INVALIDARG;
            h->disable_utf8 = (*(const BOOL *)p->pvValue) ? 1u : 0u;
            break;
        case WEB_SOCKET_KEEPALIVE_INTERVAL_PROPERTY_TYPE:
            if (p->ulValueSize != sizeof(ULONG)) return WS_E_INVALIDARG;
            h->keepalive_ms = *(const ULONG *)p->pvValue;
            break;
        case WEB_SOCKET_ALLOCATED_BUFFER_PROPERTY_TYPE:
            break;
        default:
            return WS_E_INVALIDARG;
        }
    }
    return WS_S_OK;
}

static HRESULT ws_create_handle(uint32_t is_server,
                                const WEB_SOCKET_PROPERTY *props,
                                ULONG prop_count,
                                WEB_SOCKET_HANDLE *out_handle) {
    uint32_t i;
    ws_handle_t *h;
    HRESULT hr;
    if (!out_handle) return WS_E_INVALIDARG;
    *out_handle = 0u;
    for (i = 0; i < WS_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) break;
    }
    if (i >= WS_MAX_HANDLES) return WS_E_OUTOFMEMORY;
    h = &g_handles[i];
    ws_memset((BYTE *)h, 0, sizeof(*h));
    h->in_use = 1u;
    h->is_server = is_server;
    h->state = WS_STATE_INIT;
    h->recv_buf_size = WS_DEFAULT_BUF_SIZE;
    h->send_buf_size = WS_DEFAULT_BUF_SIZE;
    h->keepalive_ms = WS_DEFAULT_KEEPALIVE;
    h->generation = g_next_gen++;
    hr = ws_apply_properties(h, props, prop_count);
    if (hr != WS_S_OK) {
        ws_memset((BYTE *)h, 0, sizeof(*h));
        return hr;
    }
    *out_handle = WS_HANDLE_MAGIC | i;
    return WS_S_OK;
}

static const WEB_SOCKET_HTTP_HEADER *ws_find_header(const WEB_SOCKET_HTTP_HEADER *headers,
                                                    ULONG count,
                                                    const char *name) {
    ULONG i;
    for (i = 0; i < count; i++) {
        if (headers[i].Name && ws_eq_ci((const BYTE *)headers[i].Name, headers[i].NameLength, name)) {
            return &headers[i];
        }
    }
    return NULL;
}

/* ---- Windows SDK websocket.h exported API ---- */

WASM_EXPORT
HRESULT WebSocketCreateClientHandle(const WEB_SOCKET_PROPERTY *pProperties,
                                    ULONG ulPropertyCount,
                                    WEB_SOCKET_HANDLE *phWebSocket) {
    return ws_create_handle(0u, pProperties, ulPropertyCount, phWebSocket);
}

WASM_EXPORT
HRESULT WebSocketCreateServerHandle(const WEB_SOCKET_PROPERTY *pProperties,
                                    ULONG ulPropertyCount,
                                    WEB_SOCKET_HANDLE *phWebSocket) {
    return ws_create_handle(1u, pProperties, ulPropertyCount, phWebSocket);
}

WASM_EXPORT
void WebSocketDeleteHandle(WEB_SOCKET_HANDLE hWebSocket) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (h) {
        ws_memset((BYTE *)h, 0, sizeof(*h));
    }
}

WASM_EXPORT
void WebSocketAbortHandle(WEB_SOCKET_HANDLE hWebSocket) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (h) {
        h->state = WS_STATE_ABORTED;
        h->pending_action = WEB_SOCKET_NO_ACTION;
    }
}

WASM_EXPORT
HRESULT WebSocketGetGlobalProperty(ULONG eType, PVOID pvValue, ULONG *pulSize) {
    if (!pulSize) return WS_E_INVALIDARG;
    if (eType == WEB_SOCKET_SUPPORTED_VERSIONS_PROPERTY_TYPE) {
        if (!pvValue || *pulSize < sizeof(ULONG)) {
            *pulSize = sizeof(ULONG);
            return WS_E_INVALIDARG;
        }
        *(ULONG *)pvValue = WS_PROTOCOL_VERSION;
        *pulSize = sizeof(ULONG);
        return WS_S_OK;
    }
    return WS_E_INVALIDARG;
}

WASM_EXPORT
HRESULT WebSocketBeginClientHandshake(WEB_SOCKET_HANDLE hWebSocket,
                                      const char *const *pszSubprotocols,
                                      ULONG ulSubprotocolCount,
                                      const char *const *pszExtensions,
                                      ULONG ulExtensionCount,
                                      const WEB_SOCKET_HTTP_HEADER *pInitialHeaders,
                                      ULONG ulInitialHeaderCount,
                                      WEB_SOCKET_HTTP_HEADER **pAdditionalHeaders,
                                      ULONG *pulAdditionalHeaderCount) {
    static const char k_h_upgrade[] = "Upgrade";
    static const char k_v_upgrade[] = "websocket";
    static const char k_h_conn[]    = "Connection";
    static const char k_v_conn[]    = "Upgrade";
    static const char k_h_key[]     = "Sec-WebSocket-Key";
    static const char k_h_ver[]     = "Sec-WebSocket-Version";
    static const char k_v_ver[]     = "13";
    static const char k_h_proto[]   = "Sec-WebSocket-Protocol";

    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    BYTE nonce[WS_CLIENT_KEY_RAW_LEN];
    uint32_t i;
    ULONG n = 0;

    (void)pszExtensions;
    (void)ulExtensionCount;
    (void)pInitialHeaders;
    (void)ulInitialHeaderCount;

    if (!h || h->is_server || !pAdditionalHeaders || !pulAdditionalHeaderCount) {
        return WS_E_INVALIDARG;
    }
    if (h->state != WS_STATE_INIT) return WS_E_INVALID_STATE;

    g_prng_state ^= h->generation * 0x9E3779B9u;
    for (i = 0; i < WS_CLIENT_KEY_RAW_LEN; i += 4u) {
        ws_store_be32(nonce + i, ws_prng_next());
    }
    ws_base64_encode(nonce, WS_CLIENT_KEY_RAW_LEN, h->client_key, sizeof(h->client_key));
    h->client_key[WS_CLIENT_KEY_B64_LEN] = '\0';

    ws_compute_accept_key(h->client_key, WS_CLIENT_KEY_B64_LEN, h->accept_key, sizeof(h->accept_key));

    h->out_headers[n].Name = (PCHAR)k_h_upgrade;
    h->out_headers[n].NameLength = sizeof(k_h_upgrade) - 1u;
    h->out_headers[n].Value = (PCHAR)k_v_upgrade;
    h->out_headers[n].ValueLength = sizeof(k_v_upgrade) - 1u;
    n++;

    h->out_headers[n].Name = (PCHAR)k_h_conn;
    h->out_headers[n].NameLength = sizeof(k_h_conn) - 1u;
    h->out_headers[n].Value = (PCHAR)k_v_conn;
    h->out_headers[n].ValueLength = sizeof(k_v_conn) - 1u;
    n++;

    h->out_headers[n].Name = (PCHAR)k_h_key;
    h->out_headers[n].NameLength = sizeof(k_h_key) - 1u;
    h->out_headers[n].Value = (PCHAR)h->client_key;
    h->out_headers[n].ValueLength = WS_CLIENT_KEY_B64_LEN;
    n++;

    h->out_headers[n].Name = (PCHAR)k_h_ver;
    h->out_headers[n].NameLength = sizeof(k_h_ver) - 1u;
    h->out_headers[n].Value = (PCHAR)k_v_ver;
    h->out_headers[n].ValueLength = sizeof(k_v_ver) - 1u;
    n++;

    if (pszSubprotocols && ulSubprotocolCount > 0u && pszSubprotocols[0]) {
        uint32_t plen = ws_cstr_len(pszSubprotocols[0]);
        if (plen < sizeof(h->subprotocol)) {
            ws_memcpy(h->subprotocol, (const BYTE *)pszSubprotocols[0], plen);
            h->subprotocol[plen] = '\0';
            h->subprotocol_len = plen;
            h->out_headers[n].Name = (PCHAR)k_h_proto;
            h->out_headers[n].NameLength = sizeof(k_h_proto) - 1u;
            h->out_headers[n].Value = (PCHAR)h->subprotocol;
            h->out_headers[n].ValueLength = plen;
            n++;
        }
    }

    h->out_header_count = n;
    h->state = WS_STATE_CLIENT_HANDSHAKE_SENT;
    *pAdditionalHeaders = h->out_headers;
    *pulAdditionalHeaderCount = n;
    return WS_S_OK;
}

WASM_EXPORT
HRESULT WebSocketEndClientHandshake(WEB_SOCKET_HANDLE hWebSocket,
                                    const WEB_SOCKET_HTTP_HEADER *pResponseHeaders,
                                    ULONG ulReponseHeaderCount,
                                    ULONG *pulSelectedExtensions,
                                    ULONG *pulSelectedExtensionCount,
                                    ULONG *pulSelectedSubprotocol) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    const WEB_SOCKET_HTTP_HEADER *hdr_accept;
    const WEB_SOCKET_HTTP_HEADER *hdr_upgrade;
    BYTE trimmed[64];
    uint32_t tlen;

    (void)pulSelectedExtensions;
    (void)pulSelectedSubprotocol;

    if (!h || h->is_server || !pResponseHeaders) return WS_E_INVALIDARG;
    if (h->state != WS_STATE_CLIENT_HANDSHAKE_SENT) return WS_E_INVALID_STATE;

    hdr_upgrade = ws_find_header(pResponseHeaders, ulReponseHeaderCount, "Upgrade");
    if (hdr_upgrade) {
        tlen = ws_trim_and_copy((const BYTE *)hdr_upgrade->Value, hdr_upgrade->ValueLength,
                                trimmed, sizeof(trimmed));
        if (tlen == 0xFFFFFFFFu || !ws_eq_ci(trimmed, tlen, "websocket")) {
            return WS_E_INVALID_HEADER;
        }
    }

    hdr_accept = ws_find_header(pResponseHeaders, ulReponseHeaderCount, "Sec-WebSocket-Accept");
    if (!hdr_accept || !hdr_accept->Value) return WS_E_INVALID_HEADER;

    tlen = ws_trim_and_copy((const BYTE *)hdr_accept->Value, hdr_accept->ValueLength,
                            trimmed, sizeof(trimmed));
    if (tlen != WS_ACCEPT_KEY_B64_LEN) return WS_E_INVALID_HEADER;
    if (!ws_verify_accept_key(h->client_key, WS_CLIENT_KEY_B64_LEN, trimmed, tlen)) {
        return WS_E_INVALID_HEADER;
    }

    if (pulSelectedExtensionCount) *pulSelectedExtensionCount = 0u;
    h->state = WS_STATE_OPEN;
    return WS_S_OK;
}

WASM_EXPORT
HRESULT WebSocketBeginServerHandshake(WEB_SOCKET_HANDLE hWebSocket,
                                      const char *pszSubprotocolSelected,
                                      const char *const *pszExtensionSelected,
                                      ULONG ulExtensionSelectedCount,
                                      const WEB_SOCKET_HTTP_HEADER *pRequestHeaders,
                                      ULONG ulRequestHeaderCount,
                                      WEB_SOCKET_HTTP_HEADER **pResponseHeaders,
                                      ULONG *pulResponseHeaderCount) {
    static const char k_h_upgrade[] = "Upgrade";
    static const char k_v_upgrade[] = "websocket";
    static const char k_h_conn[]    = "Connection";
    static const char k_v_conn[]    = "Upgrade";
    static const char k_h_accept[]  = "Sec-WebSocket-Accept";
    static const char k_h_proto[]   = "Sec-WebSocket-Protocol";

    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    const WEB_SOCKET_HTTP_HEADER *hdr_key;
    const WEB_SOCKET_HTTP_HEADER *hdr_ver;
    BYTE trimmed[64];
    uint32_t tlen;
    ULONG n = 0;

    (void)pszExtensionSelected;
    (void)ulExtensionSelectedCount;

    if (!h || !h->is_server || !pRequestHeaders || !pResponseHeaders || !pulResponseHeaderCount) {
        return WS_E_INVALIDARG;
    }
    if (h->state != WS_STATE_INIT) return WS_E_INVALID_STATE;

    hdr_ver = ws_find_header(pRequestHeaders, ulRequestHeaderCount, "Sec-WebSocket-Version");
    if (!hdr_ver || !hdr_ver->Value) return WS_E_INVALID_HEADER;
    tlen = ws_trim_and_copy((const BYTE *)hdr_ver->Value, hdr_ver->ValueLength,
                            trimmed, sizeof(trimmed));
    if (tlen != 2u || trimmed[0] != '1' || trimmed[1] != '3') return WS_E_INVALID_HEADER;

    hdr_key = ws_find_header(pRequestHeaders, ulRequestHeaderCount, "Sec-WebSocket-Key");
    if (!hdr_key || !hdr_key->Value) return WS_E_INVALID_HEADER;
    tlen = ws_trim_and_copy((const BYTE *)hdr_key->Value, hdr_key->ValueLength,
                            trimmed, sizeof(trimmed));
    if (!ws_validate_client_key(trimmed, tlen)) return WS_E_INVALID_HEADER;

    ws_memcpy(h->client_key, trimmed, WS_CLIENT_KEY_B64_LEN);
    h->client_key[WS_CLIENT_KEY_B64_LEN] = '\0';
    ws_compute_accept_key(h->client_key, WS_CLIENT_KEY_B64_LEN, h->accept_key, sizeof(h->accept_key));

    h->out_headers[n].Name = (PCHAR)k_h_upgrade;
    h->out_headers[n].NameLength = sizeof(k_h_upgrade) - 1u;
    h->out_headers[n].Value = (PCHAR)k_v_upgrade;
    h->out_headers[n].ValueLength = sizeof(k_v_upgrade) - 1u;
    n++;

    h->out_headers[n].Name = (PCHAR)k_h_conn;
    h->out_headers[n].NameLength = sizeof(k_h_conn) - 1u;
    h->out_headers[n].Value = (PCHAR)k_v_conn;
    h->out_headers[n].ValueLength = sizeof(k_v_conn) - 1u;
    n++;

    h->out_headers[n].Name = (PCHAR)k_h_accept;
    h->out_headers[n].NameLength = sizeof(k_h_accept) - 1u;
    h->out_headers[n].Value = (PCHAR)h->accept_key;
    h->out_headers[n].ValueLength = WS_ACCEPT_KEY_B64_LEN;
    n++;

    if (pszSubprotocolSelected && pszSubprotocolSelected[0] != '\0') {
        uint32_t plen = ws_cstr_len(pszSubprotocolSelected);
        if (plen < sizeof(h->subprotocol)) {
            ws_memcpy(h->subprotocol, (const BYTE *)pszSubprotocolSelected, plen);
            h->subprotocol[plen] = '\0';
            h->subprotocol_len = plen;
            h->out_headers[n].Name = (PCHAR)k_h_proto;
            h->out_headers[n].NameLength = sizeof(k_h_proto) - 1u;
            h->out_headers[n].Value = (PCHAR)h->subprotocol;
            h->out_headers[n].ValueLength = plen;
            n++;
        }
    }

    h->out_header_count = n;
    h->state = WS_STATE_SERVER_HANDSHAKE_SENT;
    *pResponseHeaders = h->out_headers;
    *pulResponseHeaderCount = n;
    return WS_S_OK;
}

WASM_EXPORT
HRESULT WebSocketEndServerHandshake(WEB_SOCKET_HANDLE hWebSocket) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (!h || !h->is_server) return WS_E_INVALIDARG;
    if (h->state != WS_STATE_SERVER_HANDSHAKE_SENT) return WS_E_INVALID_STATE;
    h->state = WS_STATE_OPEN;
    return WS_S_OK;
}

WASM_EXPORT
HRESULT WebSocketSend(WEB_SOCKET_HANDLE hWebSocket,
                      int32_t BufferType,
                      const WEB_SOCKET_DATA_BUFFER *pBuffer,
                      ULONG Context) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (!h) return WS_E_INVALIDARG;
    if (h->state != WS_STATE_OPEN && h->state != WS_STATE_CLOSE_RECV) {
        return WS_E_INVALID_STATE;
    }

    if (BufferType == WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE ||
        BufferType == WEB_SOCKET_UTF8_FRAGMENT_BUFFER_TYPE) {
        if (!h->disable_utf8 && pBuffer && pBuffer->pbBuffer && pBuffer->ulBufferLength > 0u) {
            uint32_t is_final = (BufferType == WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE) ? 1u : 0u;
            if (!ws_utf8_validate_stream((const BYTE *)pBuffer->pbBuffer,
                                         pBuffer->ulBufferLength,
                                         &h->send_utf8_state, is_final)) {
                return WS_E_INVALID_DATA_TYPE;
            }
        }
    } else if (BufferType == WEB_SOCKET_CLOSE_BUFFER_TYPE) {
        if (pBuffer && pBuffer->pbBuffer && pBuffer->ulBufferLength >= 2u) {
            const BYTE *b = (const BYTE *)pBuffer->pbBuffer;
            WORD code = (WORD)(((WORD)b[0] << 8) | (WORD)b[1]);
            if (!ws_is_valid_close_code(code)) return WS_E_INVALID_PROTOCOL_OPERATION;
            if (pBuffer->ulBufferLength > WS_MAX_CONTROL_LEN) {
                return WS_E_INVALID_PROTOCOL_OPERATION;
            }
            if (!h->disable_utf8 && pBuffer->ulBufferLength > 2u) {
                if (!ws_utf8_validate(b + 2, pBuffer->ulBufferLength - 2u)) {
                    return WS_E_INVALID_DATA_TYPE;
                }
            }
        }
        h->state = (h->state == WS_STATE_CLOSE_RECV) ? WS_STATE_CLOSED : WS_STATE_CLOSE_SENT;
    } else if (BufferType == WEB_SOCKET_PING_PONG_BUFFER_TYPE ||
               BufferType == WEB_SOCKET_UNSOLICITED_PONG_BUFFER_TYPE) {
        if (pBuffer && pBuffer->ulBufferLength > WS_MAX_CONTROL_LEN) {
            return WS_E_INVALID_PROTOCOL_OPERATION;
        }
    } else if (BufferType != WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE &&
               BufferType != WEB_SOCKET_BINARY_FRAGMENT_BUFFER_TYPE) {
        return WS_E_INVALIDARG;
    }

    h->pending_action = WEB_SOCKET_SEND_TO_NETWORK_ACTION;
    h->pending_buf_type = BufferType;
    h->pending_context = Context;
    h->pending_len = (pBuffer) ? pBuffer->ulBufferLength : 0u;
    return WS_S_OK;
}

WASM_EXPORT
HRESULT WebSocketReceive(WEB_SOCKET_HANDLE hWebSocket,
                         const WEB_SOCKET_DATA_BUFFER *pBuffer,
                         ULONG Context) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (!h) return WS_E_INVALIDARG;
    if (h->state != WS_STATE_OPEN && h->state != WS_STATE_CLOSE_SENT) {
        return WS_E_INVALID_STATE;
    }
    h->pending_action = WEB_SOCKET_RECEIVE_FROM_NETWORK_ACTION;
    h->pending_context = Context;
    h->pending_len = (pBuffer) ? pBuffer->ulBufferLength : 0u;
    return WS_S_OK;
}

WASM_EXPORT
HRESULT WebSocketGetAction(WEB_SOCKET_HANDLE hWebSocket,
                           ULONG eActionQueue,
                           WEB_SOCKET_DATA_BUFFER *pDataBuffers,
                           ULONG *pulDataBufferCount,
                           ULONG *pAction,
                           int32_t *pBufferType,
                           ULONG *pvApplicationContext,
                           ULONG *pvActionContext) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    (void)eActionQueue;
    (void)pDataBuffers;
    if (!h || !pulDataBufferCount || !pAction) return WS_E_INVALIDARG;
    *pAction = h->pending_action;
    if (pBufferType) *pBufferType = h->pending_buf_type;
    if (pvApplicationContext) *pvApplicationContext = h->pending_context;
    if (pvActionContext) *pvActionContext = h->pending_action;
    *pulDataBufferCount = 0u;
    return WS_S_OK;
}

WASM_EXPORT
void WebSocketCompleteAction(WEB_SOCKET_HANDLE hWebSocket,
                             ULONG pvActionContext,
                             ULONG ulBytesTransferred) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    (void)pvActionContext;
    (void)ulBytesTransferred;
    if (h) {
        h->pending_action = WEB_SOCKET_NO_ACTION;
        h->pending_len = 0u;
    }
}

/* ---- Handle inspection helpers ---- */

WASM_EXPORT
uint32_t ws_handle_get_state(WEB_SOCKET_HANDLE hWebSocket) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    return h ? h->state : WS_STATE_FREE;
}

WASM_EXPORT
uint32_t ws_handle_is_server(WEB_SOCKET_HANDLE hWebSocket) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    return h ? h->is_server : 0u;
}

WASM_EXPORT
uint32_t ws_handle_get_client_key(WEB_SOCKET_HANDLE hWebSocket, BYTE *out, uint32_t out_cap) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (!h || !out || out_cap < WS_CLIENT_KEY_B64_LEN) return 0u;
    ws_memcpy(out, h->client_key, WS_CLIENT_KEY_B64_LEN);
    return WS_CLIENT_KEY_B64_LEN;
}

WASM_EXPORT
uint32_t ws_handle_get_accept_key(WEB_SOCKET_HANDLE hWebSocket, BYTE *out, uint32_t out_cap) {
    ws_handle_t *h = ws_resolve_handle(hWebSocket);
    if (!h || !out || out_cap < WS_ACCEPT_KEY_B64_LEN) return 0u;
    ws_memcpy(out, h->accept_key, WS_ACCEPT_KEY_B64_LEN);
    return WS_ACCEPT_KEY_B64_LEN;
}

WASM_EXPORT
uint32_t ws_active_handle_count(void) {
    uint32_t i;
    uint32_t c = 0u;
    for (i = 0; i < WS_MAX_HANDLES; i++) {
        if (g_handles[i].in_use) c++;
    }
    return c;
}

WASM_EXPORT
void ws_reset_all(void) {
    ws_memset((BYTE *)g_handles, 0, sizeof(g_handles));
    g_next_gen = 1u;
    g_prng_state = 0x6D2B79F5u;
}
